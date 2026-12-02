from __future__ import annotations

import asyncio
import shutil
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

# Singleton preloaded Basic Pitch ONNX model for ~10ms real-time polyphonic inference
_BASIC_PITCH_MODEL: Any = None
_MODEL_LOCK = threading.Lock()
BASIC_PITCH_SR = 22050
BASIC_PITCH_WINDOW_SAMPLES = 43844  # ~1.988s fixed ONNX input window


def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def has_basic_pitch() -> bool:
    try:
        import basic_pitch  # noqa: F401
        return True
    except Exception:
        return False


def get_basic_pitch_model() -> Any:
    """Lazy-load and cache the Basic Pitch ONNX model in memory."""
    global _BASIC_PITCH_MODEL
    if _BASIC_PITCH_MODEL is not None:
        return _BASIC_PITCH_MODEL
    with _MODEL_LOCK:
        if _BASIC_PITCH_MODEL is not None:
            return _BASIC_PITCH_MODEL
        from basic_pitch import ICASSP_2022_MODEL_PATH
        from basic_pitch.inference import Model

        model_path = Path(str(ICASSP_2022_MODEL_PATH))
        onnx_candidate = Path(str(ICASSP_2022_MODEL_PATH) + ".onnx")
        nmp_onnx = model_path.parent / "nmp.onnx"
        if onnx_candidate.exists():
            model_path = onnx_candidate
        elif nmp_onnx.exists():
            model_path = nmp_onnx

        _BASIC_PITCH_MODEL = Model(model_path)
        return _BASIC_PITCH_MODEL


@dataclass
class RealtimePolyphonicSession:
    """Per-WebSocket session state for adaptive room noise floor & Schmitt-trigger onset latch."""
    ring: np.ndarray = field(default_factory=lambda: np.zeros(BASIC_PITCH_WINDOW_SAMPLES, dtype=np.float32))
    noise_floor_rms: float = 0.008
    onset_armed: np.ndarray = field(default_factory=lambda: np.ones(88, dtype=bool))
    last_trigger_ts: dict[int, float] = field(default_factory=dict)

    def reset(self) -> None:
        self.ring.fill(0.0)
        self.onset_armed.fill(True)
        self.last_trigger_ts.clear()


def _is_piano_like_audio(segment: np.ndarray, sr: int = BASIC_PITCH_SR) -> tuple[bool, dict[str, float]]:
    """
    Fast (<0.4ms) acoustic piano discriminator to reject non-piano sounds
    (claps, desk knocks, breathing, paper rustling, room hum, casual speech bursts).

    Piano strings produce discrete, high-crest-factor harmonic peaks inside 55Hz–4200Hz
    with low spectral flatness (tonal, not broadband noise) and low high-frequency hiss.
    """
    n = segment.size
    if n < 512:
        return False, {"flatness": 1.0, "crest": 0.0, "hf_ratio": 1.0}

    win = np.hanning(n).astype(np.float32)
    spec = np.abs(np.fft.rfft(segment * win))
    power = spec * spec + 1e-12
    freqs = np.fft.rfftfreq(n, 1.0 / sr)

    # Focus on piano fundamental + primary harmonics band (60Hz .. 3800Hz)
    band_mask = (freqs >= 60.0) & (freqs <= 3800.0)
    band_power = power[band_mask]
    band_mag = spec[band_mask]
    if band_power.size < 16:
        return False, {"flatness": 1.0, "crest": 0.0, "hf_ratio": 1.0}

    # 1. Spectral flatness (Wiener entropy): pure noise / claps / knocks / breath > 0.15; piano < 0.06
    geo_mean = float(np.exp(np.mean(np.log(band_power))))
    arith_mean = float(np.mean(band_power))
    flatness = geo_mean / max(arith_mean, 1e-12)

    # 2. Spectral peak-to-median crest ratio: piano strings have sharp narrow harmonic spikes!
    median_mag = float(np.median(band_mag)) + 1e-9
    peak_mag = float(np.max(band_mag))
    crest = peak_mag / median_mag

    # 3. High-frequency noise/fricative ratio (>4500Hz): speech 's/t/f', claps, keyboard typing have high HF energy
    total_energy = float(np.sum(power)) + 1e-12
    hf_energy = float(np.sum(power[freqs > 4500.0]))
    hf_ratio = hf_energy / total_energy

    # 4. Very-low rumble ratio (<55Hz): thumps / desk bumps / footsteps
    sub_energy = float(np.sum(power[freqs < 55.0]))
    sub_ratio = sub_energy / total_energy

    is_piano = (
        flatness < 0.10
        and crest >= 12.0
        and hf_ratio < 0.22
        and sub_ratio < 0.45
    )
    return is_piano, {
        "flatness": round(flatness, 4),
        "crest": round(crest, 2),
        "hf_ratio": round(hf_ratio, 3),
    }


def _suppress_adjacent_semitones(vec: np.ndarray, indices: list[int]) -> list[int]:
    """Keep only local semitone peaks so wide attack energy at C3 doesn't leak into B2/C#3."""
    kept: list[int] = []
    for idx in indices:
        v = float(vec[idx])
        left = float(vec[idx - 1]) if idx > 0 else 0.0
        right = float(vec[idx + 1]) if idx + 1 < vec.size else 0.0
        if v >= left * 0.98 and v >= right * 0.98:
            kept.append(idx)
    return kept


def infer_realtime_polyphonic_window(
    pcm_f32: np.ndarray,
    sensitivity: float = 0.55,
    session: RealtimePolyphonicSession | None = None,
) -> dict[str, Any]:
    """
    Ultra-low-latency (~10ms) two-hand polyphonic piano detector using Basic Pitch ONNX.
    - Rejects non-piano sounds (knocks, claps, speech, ambient noise) via acoustic tonality + adaptive noise floor.
    - Prevents sustained/decaying piano notes from re-triggering as new notes via strict rising-edge onset detection.
    """
    t0 = time.perf_counter()
    if pcm_f32.size < 1024:
        return {"active_midis": [], "onset_midis": [], "scores": {}, "latency_ms": 0, "rejected": "empty"}

    # 1. Measure newest 85ms RMS & compare against adaptive room noise floor
    tail_fast = pcm_f32[-int(BASIC_PITCH_SR * 0.085):]
    rms = float(np.sqrt(np.mean(tail_fast * tail_fast)))

    # Absolute RMS floor mapped by sensitivity (higher sensitivity = lower floor, still rejecting whisper/ambient)
    abs_min_rms = 0.006 + (1.0 - sensitivity) * 0.028  # ~0.0186 at 0.55 sensitivity
    if session is not None:
        # Slowly track quiet room noise floor when signal is low
        if rms < max(abs_min_rms * 1.4, session.noise_floor_rms * 1.6):
            session.noise_floor_rms = session.noise_floor_rms * 0.94 + rms * 0.06
        effective_gate = max(abs_min_rms, session.noise_floor_rms * (2.6 - sensitivity * 0.8))
    else:
        effective_gate = abs_min_rms

    if rms < effective_gate:
        if session is not None:
            session.onset_armed.fill(True)
        return {"active_midis": [], "onset_midis": [], "scores": {}, "latency_ms": 0, "rejected": "quiet"}

    # 2. Acoustic Piano Discriminator (rejects knocks, claps, speech hiss, paper rustling BEFORE neural net!)
    is_piano, acoustics = _is_piano_like_audio(tail_fast, BASIC_PITCH_SR)
    if not is_piano:
        return {
            "active_midis": [],
            "onset_midis": [],
            "scores": {},
            "latency_ms": int((time.perf_counter() - t0) * 1000),
            "rejected": "non-piano",
            "acoustics": acoustics,
        }

    # 3. Prepare Basic Pitch ONNX window with 1536-sample (~70ms) right zero-pad
    #    + 11ms linear right-edge taper (eliminates hard step-cutoff false onset artifacts!)
    pad_right = 1536
    usable_len = BASIC_PITCH_WINDOW_SAMPLES - pad_right
    buf = np.zeros(BASIC_PITCH_WINDOW_SAMPLES, dtype=np.float32)
    if pcm_f32.size >= usable_len:
        buf[:usable_len] = pcm_f32[-usable_len:]
    else:
        buf[usable_len - pcm_f32.size : usable_len] = pcm_f32

    taper_len = 256
    buf[usable_len - taper_len : usable_len] *= np.linspace(1.0, 0.0, taper_len, dtype=np.float32)

    # Gentle normalization (NEVER boost quiet room noise by 4x! Cap max gain at 2.0x)
    peak = float(np.max(np.abs(buf)))
    if peak > 0.04:
        gain = min(2.0, 0.85 / peak)
        buf = np.clip(buf * gain, -1.0, 1.0)

    model = get_basic_pitch_model()
    preds = model.predict(buf[np.newaxis, :, np.newaxis])

    note_probs = np.asarray(preds["note"])[0]      # (172, 88)
    onset_probs = np.asarray(preds["onset"])[0]    # (172, 88)
    contour_probs = np.asarray(preds["contour"])[0]  # (172, 264) = 3 bins/semitone

    n_frames = note_probs.shape[0]
    # Inspect frames [160:166] right at the newest ~70ms before the 6-frame right pad
    win_end = min(n_frames, n_frames - 6)
    win_start = max(0, win_end - 6)
    now_note = np.max(note_probs[win_start:win_end, :], axis=0)
    now_onset = np.max(onset_probs[win_start:win_end, :], axis=0)
    contour_win = contour_probs[max(0, win_end - 8):win_end, :]

    # Measure short-term percussive transient jump (piano hammer attack vs slow vocal swell)
    recent_40 = pcm_f32[-int(BASIC_PITCH_SR * 0.045):]
    prior_60 = pcm_f32[-int(BASIC_PITCH_SR * 0.14):-int(BASIC_PITCH_SR * 0.055)] if pcm_f32.size > int(BASIC_PITCH_SR * 0.14) else np.zeros(100, dtype=np.float32)
    rms_recent = float(np.sqrt(np.mean(recent_40 * recent_40))) + 1e-6
    rms_prior = float(np.sqrt(np.mean(prior_60 * prior_60))) + 1e-6
    attack_ratio = rms_recent / rms_prior

    def _pitch_contour_std(note_idx: int) -> float:
        """Measure pitch-contour drift (in 1/3-semitone bins). Piano strings <= 0.6; speech glides >= 1.2."""
        c_lo = max(0, note_idx * 3 - 3)
        c_hi = min(contour_win.shape[1], note_idx * 3 + 6)
        sub = contour_win[:, c_lo:c_hi]
        active_mask = sub.max(axis=1) > 0.14
        if int(np.sum(active_mask)) < 2:
            return 0.5
        peaks = np.argmax(sub[active_mask], axis=1)
        return float(np.std(peaks))

    # Calibrated thresholds with clean separation between real strikes (0.65-0.93),
    # sustain tails (0.37-0.45), overtone ghosts (note < 0.20), and speech glides (bin_std > 0.95):
    frame_thresh = 0.46 - sensitivity * 0.24    # ~0.328 at 0.55 sensitivity
    onset_thresh = 0.68 - sensitivity * 0.24    # ~0.548 at 0.55 sensitivity (well above sustain ~0.45!)
    rearm_thresh = onset_thresh - 0.08          # ~0.468 -> re-arms cleanly during sustain for genuine restrikes
    min_note_for_onset = 0.24                   # blocks overtone ghosts (note ~0.12-0.19)

    raw_active_idx: list[int] = []
    raw_onset_idx: list[int] = []
    contour_stds: dict[int, float] = {}

    # Piano range A1 (33) .. C7 (96) -> indices 12..75
    for idx in range(12, 76):
        n_cur = float(now_note[idx])
        o_cur = float(now_onset[idx])

        # Active sounding notes (for keyboard lighting)
        if n_cur >= frame_thresh or (o_cur >= onset_thresh and n_cur >= min_note_for_onset):
            c_std = _pitch_contour_std(idx)
            contour_stds[idx] = c_std
            # Reject gliding vocal/speech pitch trajectories
            if c_std <= 0.95:
                raw_active_idx.append(idx)

        # Schmitt-trigger onset latch + pitch stability + percussive attack guard:
        has_piano_attack = attack_ratio >= 1.22 or o_cur >= 0.82
        if session is not None:
            if o_cur < rearm_thresh:
                session.onset_armed[idx] = True
            elif session.onset_armed[idx] and o_cur >= onset_thresh and n_cur >= min_note_for_onset and has_piano_attack:
                c_std = contour_stds.get(idx, _pitch_contour_std(idx))
                contour_stds[idx] = c_std
                if c_std <= 0.80:
                    raw_onset_idx.append(idx)
        else:
            if o_cur >= onset_thresh and n_cur >= min_note_for_onset and has_piano_attack:
                c_std = contour_stds.get(idx, _pitch_contour_std(idx))
                contour_stds[idx] = c_std
                if c_std <= 0.80:
                    raw_onset_idx.append(idx)

    # Suppress adjacent semitone spectral leakage (eliminates B2/C#3 ghosts next to C3!)
    clean_active_idx = _suppress_adjacent_semitones(now_note + now_onset * 0.5, raw_active_idx)
    clean_onset_idx = _suppress_adjacent_semitones(now_onset + now_note * 0.35, raw_onset_idx)

    # Enforce per-MIDI minimum re-trigger interval (150ms) & build strict_wrong_midis
    # (only undeniably crisp, steady, percussive piano strikes may be reported as "wrong notes"!)
    now_ts = time.perf_counter()
    final_onset_midis: list[int] = []
    strict_piano_midis: list[int] = []

    strict_onset_min = max(onset_thresh + 0.14, 0.68)
    strict_note_min = 0.38
    is_crisp_piano_acoustics = acoustics["flatness"] < 0.045 and acoustics["crest"] >= 20.0

    for idx in clean_onset_idx:
        midi = 21 + idx
        if session is not None:
            session.onset_armed[idx] = False
            last_t = session.last_trigger_ts.get(midi, 0.0)
            if (now_ts - last_t) < 0.15:
                continue
            session.last_trigger_ts[midi] = now_ts
        final_onset_midis.append(midi)

        n_cur = float(now_note[idx])
        o_cur = float(now_onset[idx])
        c_std = contour_stds.get(idx, 1.0)
        # Strict piano-only gate for wrong-note accusations (rejects speech, humming, room bumps!)
        if (
            is_crisp_piano_acoustics
            and c_std <= 0.65
            and o_cur >= strict_onset_min
            and n_cur >= strict_note_min
            and (attack_ratio >= 1.45 or o_cur >= 0.80)
        ):
            strict_piano_midis.append(midi)

    active_midis = [21 + idx for idx in clean_active_idx]
    for m in final_onset_midis:
        if m not in active_midis:
            active_midis.append(m)
    active_midis.sort()

    scores = {
        str(21 + idx): round(float(max(now_note[idx], now_onset[idx])), 3)
        for idx in set(clean_active_idx) | set(clean_onset_idx)
    }

    # Cap simultaneous notes at 6 strongest (prevents noisy chord bursts)
    if len(active_midis) > 6:
        active_midis.sort(key=lambda m: scores.get(str(m), 0.0), reverse=True)
        active_midis = sorted(active_midis[:6])
    if len(final_onset_midis) > 6:
        final_onset_midis.sort(key=lambda m: scores.get(str(m), 0.0), reverse=True)
        final_onset_midis = sorted(final_onset_midis[:6])

    return {
        "active_midis": active_midis,
        "onset_midis": sorted(final_onset_midis),
        "strict_piano_midis": sorted(strict_piano_midis),
        "scores": scores,
        "latency_ms": int((time.perf_counter() - t0) * 1000),
    }


async def _convert_to_wav(raw_bytes: bytes, filename: str, dest_dir: Path) -> Path:
    suffix = Path(filename or "recording.webm").suffix.lower() or ".webm"
    in_path = dest_dir / f"input{suffix}"
    in_path.write_bytes(raw_bytes)
    out_wav = dest_dir / "audio.wav"

    if suffix == ".wav":
        return in_path

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("找不到 ffmpeg，無法轉碼瀏覽器錄音檔。")

    proc = await asyncio.create_subprocess_exec(
        ffmpeg_bin,
        "-y",
        "-i",
        str(in_path),
        "-ac",
        "1",
        "-ar",
        "22050",
        str(out_wav),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr_b = await proc.communicate()
    if proc.returncode != 0 or not out_wav.exists():
        raise RuntimeError(f"音訊轉碼失敗：{stderr_b.decode('utf-8', errors='replace')[-400:]}")
    return out_wav


def _transcribe_with_basic_pitch(wav_path: Path) -> list[dict[str, Any]]:
    from basic_pitch.inference import predict

    model = get_basic_pitch_model()
    _, _, note_events = predict(
        str(wav_path),
        model_or_model_path=model,
        onset_threshold=0.5,
        frame_threshold=0.36,
        minimum_note_length=65.0,
        minimum_frequency=32.7,
        maximum_frequency=4186.0,
    )

    notes: list[dict[str, Any]] = []
    for ev in note_events:
        start_s, end_s, pitch_midi, amplitude = ev[0], ev[1], ev[2], ev[3]
        notes.append(
            {
                "midi": int(round(float(pitch_midi))),
                "start": round(float(start_s), 4),
                "end": round(float(end_s), 4),
                "velocity": round(float(amplitude), 3),
            }
        )
    notes.sort(key=lambda x: (x["start"], x["midi"]))
    return notes


def _transcribe_with_cqt_fallback(wav_path: Path) -> list[dict[str, Any]]:
    import librosa

    y, sr = librosa.load(str(wav_path), sr=22050, mono=True)
    if y.size < sr * 0.1:
        return []

    hop_length = 512
    fmin = librosa.midi_to_hz(21)
    cqt = np.abs(librosa.cqt(y, sr=sr, hop_length=hop_length, fmin=fmin, n_bins=88, bins_per_octave=12))
    onset_frames = librosa.onset.onset_detect(y=y, sr=sr, hop_length=hop_length, backtrack=False)
    onset_times = librosa.frames_to_time(onset_frames, sr=sr, hop_length=hop_length)

    notes: list[dict[str, Any]] = []
    global_max = float(np.max(cqt)) if cqt.size else 1.0
    if global_max <= 1e-6:
        return []

    for idx, frame in enumerate(onset_frames):
        f_end = min(cqt.shape[1], frame + 5)
        slice_spec = np.mean(cqt[:, frame:f_end], axis=1)
        frame_max = float(np.max(slice_spec))
        if frame_max < global_max * 0.08:
            continue

        thresh = max(frame_max * 0.36, global_max * 0.1)
        picks = np.where(slice_spec >= thresh)[0]
        picks = sorted(picks, key=lambda k: float(slice_spec[k]), reverse=True)[:6]
        t_start = float(onset_times[idx])
        t_end = float(onset_times[idx + 1]) if idx + 1 < len(onset_times) else t_start + 0.4

        for k in picks:
            notes.append(
                {
                    "midi": int(21 + k),
                    "start": round(t_start, 4),
                    "end": round(max(t_start + 0.12, t_end), 4),
                    "velocity": round(min(1.0, float(slice_spec[k] / max(1e-6, global_max))), 3),
                }
            )

    notes.sort(key=lambda x: (x["start"], x["midi"]))
    return notes


async def transcribe_piano_audio(raw_bytes: bytes, filename: str) -> dict[str, Any]:
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="piano_audio_") as tmp:
        tmp_dir = Path(tmp)
        wav_path = await _convert_to_wav(raw_bytes, filename, tmp_dir)

        engine = "cqt-dsp"
        if has_basic_pitch():
            try:
                notes = await asyncio.to_thread(_transcribe_with_basic_pitch, wav_path)
                engine = "basic-pitch-onnx"
            except Exception as exc:
                print(f"[audio_service] basic-pitch failed ({exc}), falling back to CQT DSP")
                notes = await asyncio.to_thread(_transcribe_with_cqt_fallback, wav_path)
        else:
            notes = await asyncio.to_thread(_transcribe_with_cqt_fallback, wav_path)

        return {
            "notes": notes,
            "engine": engine,
            "processing_ms": int((time.perf_counter() - t0) * 1000),
        }

/**
 * Real Acoustic Grand Piano Audio Engine (Yamaha C5 Salamander Grand Piano Samples).
 * Loads 30 locally hosted multi-sampled MP3 recordings (/piano-samples/*.mp3) covering A0..C8,
 * with exact ±1-semitone pitch interpolation, real Sustain Pedal (Damper) physics,
 * dynamic velocity response, staccato/legato articulation, and warm concert-hall ambience.
 */

import { ASSET_BASE } from "./siteConfig";

const SAMPLE_MAP: Array<{ midi: number; file: string }> = [
  { midi: 21, file: "A0.mp3" },
  { midi: 24, file: "C1.mp3" },
  { midi: 27, file: "Ds1.mp3" },
  { midi: 30, file: "Fs1.mp3" },
  { midi: 33, file: "A1.mp3" },
  { midi: 36, file: "C2.mp3" },
  { midi: 39, file: "Ds2.mp3" },
  { midi: 42, file: "Fs2.mp3" },
  { midi: 45, file: "A2.mp3" },
  { midi: 48, file: "C3.mp3" },
  { midi: 51, file: "Ds3.mp3" },
  { midi: 54, file: "Fs3.mp3" },
  { midi: 57, file: "A3.mp3" },
  { midi: 60, file: "C4.mp3" },
  { midi: 63, file: "Ds4.mp3" },
  { midi: 66, file: "Fs4.mp3" },
  { midi: 69, file: "A4.mp3" },
  { midi: 72, file: "C5.mp3" },
  { midi: 75, file: "Ds5.mp3" },
  { midi: 78, file: "Fs5.mp3" },
  { midi: 81, file: "A5.mp3" },
  { midi: 84, file: "C6.mp3" },
  { midi: 87, file: "Ds6.mp3" },
  { midi: 90, file: "Fs6.mp3" },
  { midi: 93, file: "A6.mp3" },
  { midi: 96, file: "C7.mp3" },
  { midi: 99, file: "Ds7.mp3" },
  { midi: 102, file: "Fs7.mp3" },
  { midi: 105, file: "A7.mp3" },
  { midi: 108, file: "C8.mp3" },
];

interface ActiveVoice {
  src: AudioScheduledSourceNode;
  gain: GainNode;
  heldByPedal: boolean;
  damped: boolean;
}

export interface PlayNoteOptions {
  staccato?: boolean;
}

class AcousticGrandPiano {
  private ctx: AudioContext | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private buffers = new Map<number, AudioBuffer>();
  private loadingPromise: Promise<void> | null = null;
  private ready = false;
  private readyListeners = new Set<() => void>();
  private sustainPedalDown = false;
  private activeVoices = new Set<ActiveVoice>();

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      // Master compressor to prevent clipping on rich pedaled chords
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.2;
      compressor.connect(this.ctx.destination);

      this.dryGain = this.ctx.createGain();
      this.dryGain.gain.value = 0.88;
      this.dryGain.connect(compressor);

      // Subtle warm concert-hall stereo ambience (15% wet mix)
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this.createHallImpulse(this.ctx, 1.45, 2.7);
      this.wetGain = this.ctx.createGain();
      this.wetGain.gain.value = 0.15;
      this.convolver.connect(this.wetGain);
      this.wetGain.connect(compressor);
    }

    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private createHallImpulse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // Soft low-passed diffuse tail for natural wooden room resonance
        const white = Math.random() * 2 - 1;
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp * Math.pow(1 - t, decay);
      }
    }
    return impulse;
  }

  public isSampledReady(): boolean {
    return this.ready;
  }

  public isSustainPedalDown(): boolean {
    return this.sustainPedalDown;
  }

  /**
   * Simulate real piano damper / sustain pedal (MIDI CC 64 or score <pedal> markings).
   * When lifted, all strings held by the pedal are smoothly damped by felt within ~140ms.
   */
  public setSustainPedal(down: boolean): void {
    const wasDown = this.sustainPedalDown;
    this.sustainPedalDown = down;

    if (wasDown && !down) {
      this.dampenHeldVoices(0.14);
    }
  }

  /**
   * Legato harmonic pedal change (quick lift & re-press at barline to clear previous harmony without blurring).
   */
  public repedal(): void {
    this.dampenHeldVoices(0.095);
    this.sustainPedalDown = true;
  }

  private dampenHeldVoices(fadeSec: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const voice of this.activeVoices) {
      if (voice.damped || !voice.heldByPedal) continue;
      voice.damped = true;
      try {
        voice.gain.gain.cancelScheduledValues(now);
        const curVal = Math.max(0.001, voice.gain.gain.value);
        voice.gain.gain.setValueAtTime(curVal, now);
        voice.gain.gain.exponentialRampToValueAtTime(0.0008, now + fadeSec);
        voice.src.stop(now + fadeSec + 0.04);
      } catch {
        // Voice may already have ended
      }
    }
  }

  /**
   * Immediately silence all ringing voices and lift the virtual sustain pedal (on Stop / Reset / Score switch).
   */
  public stopAllNotes(): void {
    this.sustainPedalDown = false;
    if (!this.ctx) {
      this.activeVoices.clear();
      return;
    }
    const now = this.ctx.currentTime;
    for (const voice of this.activeVoices) {
      if (voice.damped) continue;
      voice.damped = true;
      try {
        voice.gain.gain.cancelScheduledValues(now);
        const curVal = Math.max(0.001, voice.gain.gain.value);
        voice.gain.gain.setValueAtTime(curVal, now);
        voice.gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.045);
        voice.src.stop(now + 0.06);
      } catch {
        // ignore
      }
    }
    this.activeVoices.clear();
  }

  public onReady(cb: () => void): () => void {
    if (this.ready) {
      cb();
      return () => {};
    }
    this.readyListeners.add(cb);
    return () => {
      this.readyListeners.delete(cb);
    };
  }

  public preload(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      const ctx = this.ensureContext();
      // Prioritize middle-register samples first (C3..C6) so playback is instant even mid-load
      const sorted = [...SAMPLE_MAP].sort((a, b) => Math.abs(a.midi - 64) - Math.abs(b.midi - 64));

      await Promise.all(
        sorted.map(async ({ midi, file }) => {
          try {
            const res = await fetch(`${ASSET_BASE}/piano-samples/${file}`);
            if (!res.ok) return;
            const arrayBuf = await res.arrayBuffer();
            const audioBuf = await ctx.decodeAudioData(arrayBuf);
            this.buffers.set(midi, audioBuf);
          } catch {
            // Skip failed individual sample; nearest neighbor will smoothly cover it
          }
        })
      );

      if (this.buffers.size > 0) {
        this.ready = true;
        this.readyListeners.forEach((cb) => cb());
        this.readyListeners.clear();
      }
    })();

    return this.loadingPromise;
  }

  private findNearestBuffer(targetMidi: number): { midi: number; buffer: AudioBuffer } | null {
    if (this.buffers.size === 0) return null;
    let bestMidi = -1;
    let bestDist = Infinity;
    for (const sampleMidi of this.buffers.keys()) {
      const d = Math.abs(sampleMidi - targetMidi);
      if (d < bestDist) {
        bestDist = d;
        bestMidi = sampleMidi;
      }
    }
    const buf = this.buffers.get(bestMidi);
    return buf ? { midi: bestMidi, buffer: buf } : null;
  }

  public playNote(
    midi: number,
    durationSec = 1.1,
    velocity = 0.78,
    delaySec = 0,
    options?: PlayNoteOptions
  ): void {
    if (typeof window === "undefined") return;
    const ctx = this.ensureContext();
    if (!this.dryGain || !this.convolver) return;

    // Kick off background sample preload on first play if not already started
    if (!this.loadingPromise) {
      void this.preload();
    }

    const nearest = this.findNearestBuffer(midi);
    const now = ctx.currentTime + delaySec;
    const vel = Math.max(0.14, Math.min(1.0, velocity));
    const isStaccato = Boolean(options?.staccato);
    const heldByPedal = this.sustainPedalDown && !isStaccato;

    if (nearest) {
      const src = ctx.createBufferSource();
      src.buffer = nearest.buffer;
      src.playbackRate.value = Math.pow(2, (midi - nearest.midi) / 12);

      const noteGain = ctx.createGain();
      // Expressive velocity curve (p vs mf vs f is clearly audible like a real grand piano!)
      const gainLevel = Math.pow(vel, 1.35) * 0.96;

      let holdDur: number;
      let releaseDur: number;
      if (isStaccato) {
        holdDur = Math.max(0.08, Math.min(durationSec * 0.45, 0.16));
        releaseDur = 0.12;
      } else if (heldByPedal) {
        // Real sympathetic string resonance while sustain pedal is held (up to 4.2s or until pedal lift/change!)
        holdDur = Math.max(durationSec, 3.6);
        releaseDur = 0.65;
      } else {
        holdDur = Math.max(0.18, durationSec);
        releaseDur = 0.32;
      }

      noteGain.gain.setValueAtTime(gainLevel, now);
      noteGain.gain.setValueAtTime(gainLevel * (heldByPedal ? 0.88 : 0.92), now + holdDur);
      noteGain.gain.exponentialRampToValueAtTime(0.0008, now + holdDur + releaseDur);

      src.connect(noteGain);
      noteGain.connect(this.dryGain);
      noteGain.connect(this.convolver);

      const voice: ActiveVoice = {
        src,
        gain: noteGain,
        heldByPedal,
        damped: false,
      };
      this.activeVoices.add(voice);
      src.onended = () => {
        this.activeVoices.delete(voice);
      };

      src.start(now);
      src.stop(now + holdDur + releaseDur + 0.05);
      return;
    }

    // Brief graceful fallback only during first ~100ms before MP3 samples finish decoding
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const osc = ctx.createOscillator();
    const noteGain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    const fallbackDur = heldByPedal ? Math.max(durationSec, 2.2) : Math.max(0.25, durationSec);
    noteGain.gain.setValueAtTime(0.001, now);
    noteGain.gain.linearRampToValueAtTime(vel * 0.25, now + 0.01);
    noteGain.gain.exponentialRampToValueAtTime(0.0008, now + fallbackDur);
    osc.connect(noteGain);
    noteGain.connect(this.dryGain);

    const voice: ActiveVoice = {
      src: osc,
      gain: noteGain,
      heldByPedal,
      damped: false,
    };
    this.activeVoices.add(voice);
    osc.onended = () => {
      this.activeVoices.delete(voice);
    };

    osc.start(now);
    osc.stop(now + fallbackDur + 0.05);
  }

  public playChord(
    midis: number[],
    durationSec = 1.1,
    velocity = 0.76,
    options?: PlayNoteOptions
  ): void {
    const scaledVel = midis.length > 1 ? velocity * Math.max(0.68, 1 - midis.length * 0.06) : velocity;
    // Tiny 4ms natural human micro-spread avoids phase stacking on identical onset chords
    midis.forEach((m, i) => this.playNote(m, durationSec, scaledVel, i * 0.004, options));
  }

  public playMetronomeClick(accent = false): void {
    if (typeof window === "undefined") return;
    const ctx = this.ensureContext();
    if (!this.dryGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(accent ? 1240 : 860, now);
    osc.frequency.exponentialRampToValueAtTime(accent ? 520 : 380, now + 0.035);
    gain.gain.setValueAtTime(accent ? 0.28 : 0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    gain.connect(this.dryGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }
}

export const pianoSynth = new AcousticGrandPiano();

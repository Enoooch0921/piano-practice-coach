from __future__ import annotations

import math
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from typing import Any

NOTE_NAMES_EN = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
SOLFEGE_ZH = ["Do", "#Do", "Re", "#Re", "Mi", "Fa", "#Fa", "Sol", "#Sol", "La", "#La", "Si"]
STEP_TO_SEMITONE = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def midi_to_name(midi: int) -> str:
    octave = (midi // 12) - 1
    pc = midi % 12
    return f"{NOTE_NAMES_EN[pc]}{octave}"


def midi_to_label(midi: int) -> str:
    octave = (midi // 12) - 1
    pc = midi % 12
    return f"{NOTE_NAMES_EN[pc]}{octave} ({SOLFEGE_ZH[pc]})"


@dataclass
class ExpectedNote:
    midi: int
    staff: int  # 1 = right hand (treble), 2 = left hand (bass)
    measure: int
    beat: float
    onset_beats: float
    duration_beats: float
    voice: str = "1"


@dataclass
class ExpectedStep:
    step_index: int
    measure: int
    beat: float
    onset_beats: float
    expected_time_sec: float
    notes: list[ExpectedNote] = field(default_factory=list)


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _repeat_order(measures: list[ET.Element]) -> list[int]:
    starts: list[int] = []
    ranges: dict[int, tuple[int, int]] = {}
    endings: dict[int, tuple[list[int], int]] = {}
    implicit_start = 0
    ending_start = None

    for index, measure in enumerate(measures):
        for bar in (child for child in measure if _strip_ns(child.tag) == "barline"):
            for mark in bar:
                tag = _strip_ns(mark.tag)
                if tag == "repeat":
                    if mark.get("direction") == "forward":
                        starts.append(index)
                    elif mark.get("direction") == "backward":
                        start = starts.pop() if starts else implicit_start
                        match = re.match(r"\d+", mark.get("times", ""))
                        times = max(1, min(8, int(match[0]))) if match else 2
                        ranges[start] = (index, times)
                        implicit_start = index + 1
                if tag != "ending":
                    continue
                if mark.get("type") == "start":
                    if ending_start is not None:
                        endings[ending_start] = (endings[ending_start][0], index - 1)
                    ending_start = index
                    numbers = [int(n) for n in re.findall(r"\d+", mark.get("number", ""))]
                    endings[index] = (numbers, len(measures) - 1)
                elif ending_start is not None:
                    endings[ending_start] = (endings[ending_start][0], index)
                    ending_start = None

    ending_closes = {end for _, end in endings.values()}
    for start, (end, times) in ranges.items():
        if end in ending_closes:
            while end + 1 in endings:
                end = endings[end + 1][1]
            ranges[start] = (end, times)

    order: list[int] = []

    def visit(start: int, end: int, turn: int, depth: int = 0, skip_repeat: int | None = None) -> None:
        index = start
        while index <= end and len(order) < 20000:
            numbers, ending_end = endings.get(index, ([], index))
            repeat_end, times = ranges.get(index, (end + 1, 0))
            if numbers and turn not in numbers:
                index = ending_end
            elif index != skip_repeat and repeat_end <= end and depth < 8:
                for repeat_turn in range(1, times + 1):
                    visit(index, repeat_end, repeat_turn, depth + 1, index)
                index = repeat_end
            else:
                order.append(index)
            index += 1

    visit(0, len(measures) - 1, 1)
    return order


def parse_musicxml_steps(
    musicxml: str,
    target_bpm: float = 80.0,
    hand: str = "both",
    start_measure: int | None = None,
    end_measure: int | None = None,
) -> tuple[list[ExpectedStep], dict[str, Any]]:
    """Parse MusicXML into ordered chord steps for score following and grading."""
    root = ET.fromstring(musicxml)

    # Extract title
    title = "未命名樂譜"
    for elem in root.iter():
        tag = _strip_ns(elem.tag)
        if tag == "work-title" and elem.text and elem.text.strip():
            title = elem.text.strip()
            break
        if tag == "movement-title" and elem.text and elem.text.strip():
            title = elem.text.strip()

    parts = [el for el in root if _strip_ns(el.tag) == "part"]
    all_notes: list[ExpectedNote] = []
    detected_tempo = target_bpm
    time_sig_beats = 4
    time_sig_beat_type = 4
    total_measures = 0
    staves_seen: set[int] = set()

    first_measures = [el for el in parts[0] if _strip_ns(el.tag) == "measure"] if parts else []
    order = _repeat_order(first_measures)

    for part_idx, part in enumerate(parts):
        divisions = 1
        measure_start_beats = 0.0
        measures = [el for el in part if _strip_ns(el.tag) == "measure"]
        total_measures = max(total_measures, len(measures))

        part_order = order if len(measures) == len(first_measures) else range(len(measures))
        for m_idx in part_order:
            measure_el = measures[m_idx]
            m_num_str = measure_el.attrib.get("number", str(m_idx + 1))
            try:
                m_num = int("".join(ch for ch in m_num_str if ch.isdigit()) or (m_idx + 1))
            except ValueError:
                m_num = m_idx + 1

            cursor_div = 0
            last_note_onset_div = 0
            max_div_in_measure = 0

            for child in measure_el:
                ctag = _strip_ns(child.tag)

                if ctag == "attributes":
                    for attr in child:
                        atag = _strip_ns(attr.tag)
                        if atag == "divisions" and attr.text:
                            divisions = max(1, int(float(attr.text)))
                        elif atag == "time":
                            for tchild in attr:
                                ttag = _strip_ns(tchild.tag)
                                if ttag == "beats" and tchild.text:
                                    time_sig_beats = int(tchild.text)
                                elif ttag == "beat-type" and tchild.text:
                                    time_sig_beat_type = int(tchild.text)

                elif ctag == "direction":
                    for sub in child.iter():
                        if _strip_ns(sub.tag) == "sound" and "tempo" in sub.attrib:
                            try:
                                detected_tempo = float(sub.attrib["tempo"])
                            except ValueError:
                                pass

                elif ctag == "backup":
                    dur_el = next((c for c in child if _strip_ns(c.tag) == "duration"), None)
                    if dur_el is not None and dur_el.text:
                        cursor_div = max(0, cursor_div - int(float(dur_el.text)))

                elif ctag == "forward":
                    dur_el = next((c for c in child if _strip_ns(c.tag) == "duration"), None)
                    if dur_el is not None and dur_el.text:
                        cursor_div += int(float(dur_el.text))
                        max_div_in_measure = max(max_div_in_measure, cursor_div)

                elif ctag == "note":
                    is_grace = any(_strip_ns(c.tag) == "grace" for c in child)
                    if is_grace:
                        continue

                    is_chord = any(_strip_ns(c.tag) == "chord" for c in child)
                    is_rest = any(_strip_ns(c.tag) == "rest" for c in child)
                    dur_el = next((c for c in child if _strip_ns(c.tag) == "duration"), None)
                    dur_div = int(float(dur_el.text)) if (dur_el is not None and dur_el.text) else divisions

                    onset_div = last_note_onset_div if is_chord else cursor_div
                    if not is_chord:
                        last_note_onset_div = onset_div
                        cursor_div += dur_div
                        max_div_in_measure = max(max_div_in_measure, cursor_div)

                    # Skip tied continuations (not a new key strike)
                    tie_types = [
                        c.attrib.get("type")
                        for c in child
                        if _strip_ns(c.tag) == "tie"
                    ]
                    if "stop" in tie_types and "start" not in tie_types:
                        continue
                    if "stop" in tie_types and "start" in tie_types:
                        continue

                    if is_rest:
                        continue

                    pitch_el = next((c for c in child if _strip_ns(c.tag) == "pitch"), None)
                    if pitch_el is None:
                        continue

                    step_el = next((c for c in pitch_el if _strip_ns(c.tag) == "step"), None)
                    oct_el = next((c for c in pitch_el if _strip_ns(c.tag) == "octave"), None)
                    alt_el = next((c for c in pitch_el if _strip_ns(c.tag) == "alter"), None)
                    if step_el is None or oct_el is None or not step_el.text or not oct_el.text:
                        continue

                    step_name = step_el.text.strip().upper()
                    octave = int(oct_el.text.strip())
                    alter = int(round(float(alt_el.text.strip()))) if (alt_el is not None and alt_el.text) else 0
                    midi = (octave + 1) * 12 + STEP_TO_SEMITONE.get(step_name, 0) + alter

                    staff_el = next((c for c in child if _strip_ns(c.tag) == "staff"), None)
                    if staff_el is not None and staff_el.text:
                        staff = int(staff_el.text.strip())
                    else:
                        staff = 2 if (part_idx == 1) else 1
                    staves_seen.add(staff)

                    voice_el = next((c for c in child if _strip_ns(c.tag) == "voice"), None)
                    voice = voice_el.text.strip() if (voice_el is not None and voice_el.text) else "1"

                    onset_beats = measure_start_beats + (onset_div / divisions)
                    beat_in_measure = 1.0 + (onset_div / divisions)
                    dur_beats = dur_div / divisions

                    all_notes.append(
                        ExpectedNote(
                            midi=midi,
                            staff=staff,
                            measure=m_num,
                            beat=round(beat_in_measure, 3),
                            onset_beats=round(onset_beats, 4),
                            duration_beats=round(dur_beats, 4),
                            voice=voice,
                        )
                    )

            expected_measure_beats = time_sig_beats * (4.0 / time_sig_beat_type)
            actual_measure_beats = max_div_in_measure / divisions if max_div_in_measure > 0 else expected_measure_beats
            measure_start_beats += actual_measure_beats

    # Filter by hand and measure range
    filtered: list[ExpectedNote] = []
    for n in all_notes:
        if hand == "right" and n.staff != 1:
            continue
        if hand == "left" and n.staff != 2:
            continue
        if start_measure is not None and n.measure < start_measure:
            continue
        if end_measure is not None and n.measure > end_measure:
            continue
        filtered.append(n)

    # Group simultaneous notes (within 0.02 beats) into ExpectedSteps
    filtered.sort(key=lambda n: (n.onset_beats, n.staff, n.midi))
    steps: list[ExpectedStep] = []
    bpm = target_bpm if target_bpm > 0 else detected_tempo
    sec_per_beat = 60.0 / max(20.0, bpm)
    base_onset = filtered[0].onset_beats if filtered else 0.0

    for note in filtered:
        if steps and abs(note.onset_beats - steps[-1].onset_beats) <= 0.02:
            # Avoid duplicate identical MIDI at exact same onset
            if not any(existing.midi == note.midi for existing in steps[-1].notes):
                steps[-1].notes.append(note)
        else:
            steps.append(
                ExpectedStep(
                    step_index=len(steps),
                    measure=note.measure,
                    beat=note.beat,
                    onset_beats=note.onset_beats,
                    expected_time_sec=round((note.onset_beats - base_onset) * sec_per_beat, 4),
                    notes=[note],
                )
            )

    stats = {
        "title": title,
        "total_measures": total_measures,
        "total_steps": len(steps),
        "total_notes": sum(len(s.notes) for s in steps),
        "has_two_hands": len(staves_seen) >= 2,
        "time_signature": f"{time_sig_beats}/{time_sig_beat_type}",
        "detected_tempo": detected_tempo,
    }
    return steps, stats


def _cluster_played_notes(
    played_notes: list[dict[str, Any]],
    chord_window_sec: float = 0.09,
) -> list[dict[str, Any]]:
    """Group near-simultaneous played notes into chord clusters."""
    cleaned = [
        {
            "midi": int(round(float(n["midi"]))),
            "start": float(n.get("start", 0.0)),
            "end": float(n.get("end", float(n.get("start", 0.0)) + 0.3)),
            "velocity": float(n.get("velocity", 0.8)),
        }
        for n in played_notes
        if 21 <= int(round(float(n["midi"]))) <= 108
    ]
    cleaned.sort(key=lambda x: (x["start"], x["midi"]))

    clusters: list[dict[str, Any]] = []
    for note in cleaned:
        if clusters and (note["start"] - clusters[-1]["start"]) <= chord_window_sec:
            if not any(existing["midi"] == note["midi"] for existing in clusters[-1]["notes"]):
                clusters[-1]["notes"].append(note)
        else:
            clusters.append({"start": note["start"], "notes": [note]})
    return clusters


def _step_similarity(exp_step: ExpectedStep, play_cluster: dict[str, Any]) -> float:
    """Compute alignment score between an expected chord step and a played cluster."""
    exp_midis = {n.midi for n in exp_step.notes}
    play_midis = {n["midi"] for n in play_cluster["notes"]}

    exact = exp_midis & play_midis
    unmatched_exp = sorted(exp_midis - exact)
    unmatched_play = sorted(play_midis - exact)

    score = len(exact) * 4.0

    # Reward close wrong notes slightly less than exact match, but better than miss+extra
    used_play: set[int] = set()
    for em in unmatched_exp:
        best_dist = 999
        best_pm = None
        for pm in unmatched_play:
            if pm in used_play:
                continue
            d = abs(em - pm)
            if d < best_dist:
                best_dist = d
                best_pm = pm
        if best_pm is not None and best_dist <= 3:
            used_play.add(best_pm)
            score += 0.6  # Likely wrong-key slip on this beat
        elif best_pm is not None and best_dist == 12:
            used_play.add(best_pm)
            score += 1.0  # Octave error on same pitch class
        else:
            score -= 1.2

    extra_count = len(unmatched_play) - len(used_play)
    score -= extra_count * 0.9

    if len(exact) == 0 and len(used_play) == 0:
        return -2.2
    return score


def align_and_evaluate(
    musicxml: str,
    played_notes: list[dict[str, Any]],
    target_bpm: float = 80.0,
    hand: str = "both",
    start_measure: int | None = None,
    end_measure: int | None = None,
) -> dict[str, Any]:
    """Align played piano notes against MusicXML and build a parent-friendly evaluation report."""
    steps, stats = parse_musicxml_steps(
        musicxml,
        target_bpm=target_bpm,
        hand=hand,
        start_measure=start_measure,
        end_measure=end_measure,
    )
    clusters = _cluster_played_notes(played_notes)

    n = len(steps)
    m = len(clusters)

    if n == 0:
        return {
            "overall_score": 0,
            "pitch_accuracy": 0,
            "rhythm_score": None,
            "detected_bpm": None,
            "total_expected_notes": 0,
            "correct_notes": 0,
            "wrong_notes": 0,
            "missed_notes": 0,
            "extra_notes": len(played_notes),
            "step_results": [],
            "measure_summaries": [],
            "hotspots": [],
            "stats": stats,
            "summary_zh": "這段範圍內沒有可比對的音符，請檢查選擇的手部或小節範圍。",
        }

    # Global Needleman-Wunsch DP between ExpectedSteps (n) and PlayedClusters (m)
    gap_miss = -2.2   # Expected step skipped by student
    gap_extra = -1.6  # Extra cluster played by student

    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    bt = [[0] * (m + 1) for _ in range(n + 1)]  # 1=diag(match), 2=up(miss), 3=left(extra)

    for i in range(1, n + 1):
        dp[i][0] = i * gap_miss
        bt[i][0] = 2
    for j in range(1, m + 1):
        dp[0][j] = j * gap_extra
        bt[0][j] = 3

    for i in range(1, n + 1):
        for j in range(1, m + 1):
            sim = _step_similarity(steps[i - 1], clusters[j - 1])
            diag = dp[i - 1][j - 1] + sim
            up = dp[i - 1][j] + gap_miss
            left = dp[i][j - 1] + gap_extra

            if diag >= up and diag >= left:
                dp[i][j] = diag
                bt[i][j] = 1
            elif up >= left:
                dp[i][j] = up
                bt[i][j] = 2
            else:
                dp[i][j] = left
                bt[i][j] = 3

    # Backtrack
    aligned_pairs: list[tuple[int | None, int | None]] = []
    i, j = n, m
    while i > 0 or j > 0:
        move = bt[i][j]
        if move == 1:
            aligned_pairs.append((i - 1, j - 1))
            i -= 1
            j -= 1
        elif move == 2:
            aligned_pairs.append((i - 1, None))
            i -= 1
        else:
            aligned_pairs.append((None, j - 1))
            j -= 1
    aligned_pairs.reverse()

    # Estimate student's actual tempo from matched consecutive pairs
    tempo_ratios: list[float] = []
    matched_timing_points: list[tuple[ExpectedStep, float]] = []
    for si, cj in aligned_pairs:
        if si is not None and cj is not None:
            expected_keys = {note.midi for note in steps[si].notes}
            if any(note["midi"] in expected_keys for note in clusters[cj]["notes"]):
                matched_timing_points.append((steps[si], clusters[cj]["start"]))

    for k in range(1, len(matched_timing_points)):
        prev_step, prev_t = matched_timing_points[k - 1]
        cur_step, cur_t = matched_timing_points[k]
        d_beats = cur_step.onset_beats - prev_step.onset_beats
        d_sec = cur_t - prev_t
        if d_beats > 0.05 and d_sec > 0.05:
            sec_per_beat = d_sec / d_beats
            if 0.15 <= sec_per_beat <= 3.0:
                tempo_ratios.append(sec_per_beat)

    if len(tempo_ratios) >= 2:
        tempo_ratios.sort()
        median_spb = tempo_ratios[len(tempo_ratios) // 2]
        detected_bpm = round(60.0 / median_spb, 1)
    else:
        median_spb = 60.0 / max(20.0, target_bpm)
        detected_bpm = None

    # Evaluate each step and note
    step_results: list[dict[str, Any]] = []
    total_expected = 0
    correct_notes = 0
    wrong_notes = 0
    missed_notes = 0
    extra_notes = 0
    rhythm_errors: list[float] = []

    measure_buckets: dict[int, dict[str, Any]] = {}
    last_matched_beat: float | None = None
    last_matched_time: float | None = None

    def _ensure_measure(m_num: int) -> dict[str, Any]:
        if m_num not in measure_buckets:
            measure_buckets[m_num] = {
                "measure": m_num,
                "expected": 0,
                "correct": 0,
                "wrong": 0,
                "missed": 0,
                "extra": 0,
                "issues": [],
            }
        return measure_buckets[m_num]

    for si, cj in aligned_pairs:
        if si is None and cj is not None:
            # Extra cluster not in score
            extra_notes += len(clusters[cj]["notes"])
            # Attach to nearest previous measure if available
            ref_m = step_results[-1]["measure"] if step_results else steps[0].measure
            mb = _ensure_measure(ref_m)
            mb["extra"] += len(clusters[cj]["notes"])
            extra_labels = "、".join(midi_to_label(x["midi"]) for x in clusters[cj]["notes"][:2])
            mb["issues"].append(f"多彈了 {extra_labels}")
            continue

        assert si is not None
        exp_step = steps[si]
        mb = _ensure_measure(exp_step.measure)
        mb["expected"] += len(exp_step.notes)
        total_expected += len(exp_step.notes)

        if cj is None:
            # Missed entire step
            missed_notes += len(exp_step.notes)
            mb["missed"] += len(exp_step.notes)
            note_details = []
            for en in exp_step.notes:
                hand_str = "右手" if en.staff == 1 else "左手"
                mb["issues"].append(f"{hand_str}漏彈 {midi_to_label(en.midi)}")
                note_details.append(
                    {
                        "midi": en.midi,
                        "name": midi_to_name(en.midi),
                        "label": midi_to_label(en.midi),
                        "staff": en.staff,
                        "status": "missed",
                        "played_midi": None,
                    }
                )
            step_results.append(
                {
                    "step_index": exp_step.step_index,
                    "measure": exp_step.measure,
                    "beat": exp_step.beat,
                    "status": "missed",
                    "timing_status": "missed",
                    "notes": note_details,
                }
            )
            continue

        # Matched step against cluster
        cluster = clusters[cj]
        play_midis = [x["midi"] for x in cluster["notes"]]
        remaining_play = list(play_midis)
        note_details = []

        # Timing assessment relative to previous matched step
        timing_status = "ok"
        has_pitch_match = any(note.midi in play_midis for note in exp_step.notes)
        if has_pitch_match and last_matched_beat is not None and last_matched_time is not None:
            expected_dt = (exp_step.onset_beats - last_matched_beat) * median_spb
            actual_dt = cluster["start"] - last_matched_time
            if expected_dt > 0.08:
                rel_err = (actual_dt - expected_dt) / expected_dt
                rhythm_errors.append(abs(rel_err))
                if rel_err < -0.35:
                    timing_status = "early"
                elif rel_err > 0.45:
                    timing_status = "late"
        if has_pitch_match:
            last_matched_beat = exp_step.onset_beats
            last_matched_time = cluster["start"]

        # First pass: exact pitch matches
        unmatched_expected: list[ExpectedNote] = []
        step_correct = 0
        step_wrong = 0
        step_missed = 0

        for en in exp_step.notes:
            if en.midi in remaining_play:
                remaining_play.remove(en.midi)
                correct_notes += 1
                step_correct += 1
                mb["correct"] += 1
                note_details.append(
                    {
                        "midi": en.midi,
                        "name": midi_to_name(en.midi),
                        "label": midi_to_label(en.midi),
                        "staff": en.staff,
                        "status": "correct",
                        "played_midi": en.midi,
                    }
                )
            else:
                unmatched_expected.append(en)

        # Second pass: pair remaining expected with closest remaining played -> wrong_pitch
        for en in unmatched_expected:
            hand_str = "右手" if en.staff == 1 else "左手"
            if remaining_play:
                closest = min(remaining_play, key=lambda pm: abs(pm - en.midi))
                remaining_play.remove(closest)
                wrong_notes += 1
                step_wrong += 1
                mb["wrong"] += 1
                mb["issues"].append(f"{hand_str} {midi_to_label(en.midi)} 彈成 {midi_to_label(closest)}")
                note_details.append(
                    {
                        "midi": en.midi,
                        "name": midi_to_name(en.midi),
                        "label": midi_to_label(en.midi),
                        "staff": en.staff,
                        "status": "wrong",
                        "played_midi": closest,
                        "played_label": midi_to_label(closest),
                    }
                )
            else:
                missed_notes += 1
                step_missed += 1
                mb["missed"] += 1
                mb["issues"].append(f"{hand_str}漏彈 {midi_to_label(en.midi)}")
                note_details.append(
                    {
                        "midi": en.midi,
                        "name": midi_to_name(en.midi),
                        "label": midi_to_label(en.midi),
                        "staff": en.staff,
                        "status": "missed",
                        "played_midi": None,
                    }
                )

        if remaining_play:
            extra_notes += len(remaining_play)
            mb["extra"] += len(remaining_play)
            mb["issues"].append("多彈了 " + "、".join(midi_to_label(midi) for midi in remaining_play[:2]))

        if timing_status == "early":
            mb["issues"].append(f"第 {exp_step.beat:g} 拍有點搶拍")
        elif timing_status == "late":
            mb["issues"].append(f"第 {exp_step.beat:g} 拍有點拖拍")

        if step_wrong == 0 and step_missed == 0:
            s_status = "correct"
        elif step_correct > 0:
            s_status = "partial"
        else:
            s_status = "wrong"

        step_results.append(
            {
                "step_index": exp_step.step_index,
                "measure": exp_step.measure,
                "beat": exp_step.beat,
                "status": s_status,
                "timing_status": timing_status,
                "notes": note_details,
            }
        )

    # Aggregate metrics
    pitch_accuracy = round((correct_notes / max(1, total_expected)) * 100, 1)
    if len(rhythm_errors) >= 2 and detected_bpm is not None:
        avg_rhythm_err = sum(min(1.0, e) for e in rhythm_errors) / len(rhythm_errors)
        rhythm_score = round(max(0.0, (1.0 - avg_rhythm_err * 0.9) * 100), 1)
    else:
        rhythm_score = None

    extra_penalty = min(15.0, (extra_notes / max(1, total_expected)) * 25.0)
    combined_score = pitch_accuracy if rhythm_score is None else pitch_accuracy * 0.75 + rhythm_score * 0.25
    overall_score = round(max(0.0, min(100.0, combined_score - extra_penalty)), 1)

    measure_summaries = []
    for m_num in sorted(measure_buckets.keys()):
        mb = measure_buckets[m_num]
        acc = round((mb["correct"] / max(1, mb["expected"])) * 100, 1)
        # Deduplicate issues preserving order
        dedup_issues = list(dict.fromkeys(mb["issues"]))[:4]
        measure_summaries.append(
            {
                "measure": m_num,
                "accuracy": acc,
                "expected": mb["expected"],
                "correct": mb["correct"],
                "wrong": mb["wrong"],
                "missed": mb["missed"],
                "extra": mb["extra"],
                "issues": dedup_issues,
            }
        )

    hotspots = sorted(
        [ms for ms in measure_summaries if ms["accuracy"] < 100 or ms["issues"]],
        key=lambda x: (x["accuracy"], -(x["wrong"] + x["missed"])),
    )[:3]

    if hotspots:
        hotspot_str = "、".join(f"第 {h['measure']} 小節" for h in hotspots[:2])
        summary_zh = f"音準 {pitch_accuracy}%。建議放慢速度重練 {hotspot_str}。"
    elif rhythm_score is None:
        summary_zh = f"音準 {pitch_accuracy}%。再多彈幾拍就能評估節奏。"
    else:
        summary_zh = f"音準 {pitch_accuracy}%，實測速度約 {detected_bpm} BPM。"

    return {
        "overall_score": overall_score,
        "pitch_accuracy": pitch_accuracy,
        "rhythm_score": rhythm_score,
        "detected_bpm": detected_bpm,
        "total_expected_notes": total_expected,
        "correct_notes": correct_notes,
        "wrong_notes": wrong_notes,
        "missed_notes": missed_notes,
        "extra_notes": extra_notes,
        "step_results": step_results,
        "measure_summaries": measure_summaries,
        "hotspots": hotspots,
        "stats": stats,
        "summary_zh": summary_zh,
    }

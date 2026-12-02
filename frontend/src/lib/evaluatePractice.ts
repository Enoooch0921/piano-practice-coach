import type { MeasureSummary, NoteEvaluation, PracticeReport, StepEvaluation } from "./api";
import { midiToFriendlyLabel, midiToName, type PracticeStep } from "./musicxml";

interface PlayedNote {
  midi: number;
  start: number;
}

interface PlayedChord {
  start: number;
  pitches: Set<number>;
}

function matchValue(expected: PracticeStep, played: PlayedChord): number {
  const exact = expected.notes.filter(({ midi }) => played.pitches.has(midi)).length;
  return exact ? 4 * exact - 0.9 * (expected.notes.length + played.pitches.size - 2 * exact) : -2.2;
}

export function evaluatePractice(steps: PracticeStep[], notes: PlayedNote[], targetBpm: number): PracticeReport {
  const clusters: PlayedChord[] = [];
  for (const note of [...notes].sort((a, b) => a.start - b.start)) {
    const last = clusters.at(-1);
    if (last && note.start - last.start <= Math.min(0.09, 7.5 / targetBpm)) last.pitches.add(note.midi);
    else clusters.push({ start: note.start, pitches: new Set([note.midi]) });
  }
  const columns = clusters.length + 1;
  if ((steps.length + 1) * columns > 8_000_000) {
    throw new Error("這次演奏太長，請選幾個小節分段評測。");
  }
  const directions = new Uint8Array((steps.length + 1) * columns);
  let previous = Float64Array.from({ length: columns }, (_, j) => -1.6 * j);
  let current = new Float64Array(columns);
  for (let i = 1; i <= steps.length; i++) {
    current[0] = -2.2 * i;
    for (let j = 1; j < columns; j++) {
      const diagonal = previous[j - 1] + matchValue(steps[i - 1], clusters[j - 1]);
      const skip = previous[j] - 2.2;
      const insert = current[j - 1] - 1.6;
      current[j] = Math.max(diagonal, skip, insert);
      directions[i * columns + j] = current[j] === diagonal ? 1 : current[j] === skip ? 2 : 3;
    }
    [current, previous] = [previous, current];
  }

  const pairs: Array<{ step?: PracticeStep; chord?: PlayedChord }> = [];
  let i = steps.length;
  let j = clusters.length;
  while (i || j) {
    const move = !i ? 3 : !j ? 2 : directions[i * columns + j];
    pairs.push({ step: move !== 3 ? steps[--i] : undefined, chord: move !== 2 ? clusters[--j] : undefined });
  }
  pairs.reverse();

  const timingPoints = pairs.flatMap(({ step, chord }) =>
    step && chord && step.notes.some(({ midi }) => chord.pitches.has(midi))
      ? [{ index: step.stepIndex, beat: step.onsetBeats, time: chord.start }]
      : []
  );
  const intervals = timingPoints.slice(1).flatMap((point, k) => {
    const beats = point.beat - timingPoints[k].beat;
    const seconds = point.time - timingPoints[k].time;
    return beats > 0.05 && seconds > 0.05 ? [{ ...point, beats, seconds }] : [];
  });
  const ratios = intervals.map(({ beats, seconds }) => seconds / beats).filter((ratio) => ratio >= 0.15 && ratio <= 3).sort((a, b) => a - b);
  const typicalBeat = ratios.length >= 2 ? ratios[Math.floor(ratios.length / 2)] : undefined;
  const errors = new Map(typicalBeat === undefined ? [] : intervals.map(({ index, beats, seconds }) =>
    [index, seconds / (beats * typicalBeat) - 1] as const
  ));

  const measures = new Map<number, MeasureSummary>();
  const stepResults: StepEvaluation[] = [];
  let lastMeasure = steps[0]?.measure ?? 1;
  for (const { step, chord } of pairs) {
    lastMeasure = step?.measure ?? lastMeasure;
    let measure = measures.get(lastMeasure);
    if (!measure) {
      measure = { measure: lastMeasure, accuracy: 0, expected: 0, correct: 0, wrong: 0, missed: 0, extra: 0, issues: [] };
      measures.set(lastMeasure, measure);
    }
    const remaining = new Set(chord?.pitches);
    const expectedPitches = new Set(step?.notes.map(({ midi }) => midi));
    const noteResults: NoteEvaluation[] = [];
    const timingError = step ? errors.get(step.stepIndex) ?? 0 : 0;
    for (const note of step?.notes ?? []) {
      let actual: number | null = null;
      let status: NoteEvaluation["status"] = "missed";
      const label = midiToFriendlyLabel(note.midi);
      if (remaining.delete(note.midi)) {
        actual = note.midi;
        status = "correct";
      } else {
        const nearest = [...remaining].filter((midi) => !expectedPitches.has(midi)).sort(
          (a, b) => Math.abs(a - note.midi) - Math.abs(b - note.midi)
        )[0];
        if (nearest !== undefined && (Math.abs(nearest - note.midi) <= 3 || Math.abs(nearest - note.midi) === 12)) {
          actual = nearest;
          status = "wrong";
          remaining.delete(nearest);
        }
        const hand = note.staff === 2 ? "左手" : "右手";
        measure.issues.push(actual === null ? `${hand}漏彈 ${label}` : `${hand} ${label} 彈成 ${midiToFriendlyLabel(actual)}`);
      }
      measure.expected++;
      measure[status]++;
      noteResults.push({ midi: note.midi, name: midiToName(note.midi), label, staff: note.staff, status, played_midi: actual });
    }
    if (remaining.size) {
      measure.extra += remaining.size;
      measure.issues.push(`多彈了 ${[...remaining].slice(0, 2).map((midi) => midiToFriendlyLabel(midi)).join("、")}`);
    }
    if (!step) continue;
    const timing = !chord ? "missed" : timingError < -0.35 ? "early" : timingError > 0.45 ? "late" : "ok";
    if (timing === "early" || timing === "late") {
      measure.issues.push(`第 ${step.beat} 拍${timing === "early" ? "搶拍" : "拖拍"}`);
    }
    const hits = noteResults.filter((note) => note.status === "correct").length;
    const status = !chord ? "missed" : hits === noteResults.length ? "correct" : hits ? "partial" : "wrong";
    stepResults.push({ step_index: step.stepIndex, measure: step.measure, beat: step.beat, status, timing_status: timing, notes: noteResults });
  }
  const round = (value: number) => Math.round(value * 10) / 10;
  const summaries = [...measures.values()].sort((a, b) => a.measure - b.measure);
  for (const measure of summaries) {
    measure.accuracy = round(100 * measure.correct / Math.max(1, measure.expected));
    measure.issues = [...new Set(measure.issues)].slice(0, 4);
  }
  const total = (field: "expected" | "correct" | "missed" | "wrong" | "extra") => summaries.reduce((sum, measure) => sum + measure[field], 0);
  const accuracy = round(100 * total("correct") / Math.max(1, total("expected")));
  const averageError = [...errors.values()].reduce((sum, error) => sum + Math.min(1, Math.abs(error)), 0) / Math.max(1, errors.size);
  const rhythm = typicalBeat === undefined ? null : round(100 * (1 - averageError * 0.9));
  const combined = rhythm === null ? accuracy : accuracy * 0.75 + rhythm * 0.25;
  const hotspots = summaries.filter((measure) => measure.issues.length)
    .sort((a, b) => a.accuracy - b.accuracy || b.wrong + b.missed - a.wrong - a.missed).slice(0, 3);

  return {
    overall_score: round(Math.max(0, combined - Math.min(15, 25 * total("extra") / Math.max(1, total("expected"))))),
    pitch_accuracy: accuracy,
    rhythm_score: rhythm,
    detected_bpm: typicalBeat === undefined ? null : round(60 / typicalBeat),
    total_expected_notes: total("expected"),
    correct_notes: total("correct"),
    wrong_notes: total("wrong"),
    missed_notes: total("missed"),
    extra_notes: total("extra"),
    step_results: stepResults,
    measure_summaries: summaries,
    hotspots,
    summary_zh: hotspots.length
      ? `音準 ${accuracy}%。建議放慢速度重練第 ${hotspots[0].measure} 小節。`
      : `音準 ${accuracy}%。${rhythm === null ? "再多彈幾拍就能評估節奏。" : "可以再彈一次確認穩定度。"}`,
  };
}

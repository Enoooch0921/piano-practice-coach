import { API_BASE } from "./siteConfig";

export interface BackendHealth {
  status: string;
  homr_available: boolean;
  basic_pitch_available: boolean;
  ffmpeg_available: boolean;
}

export interface OmrResponse {
  musicxml: string;
  stats: {
    title: string;
    total_measures: number;
    total_steps: number;
    total_notes: number;
    has_two_hands: boolean;
    time_signature: string;
    detected_tempo: number;
  };
  engine: string;
  processing_ms: number;
  warnings: string[];
}

export interface NoteEvaluation {
  midi: number;
  name: string;
  label: string;
  staff: number;
  status: "correct" | "wrong" | "missed";
  played_midi: number | null;
  played_label?: string;
}

export interface StepEvaluation {
  step_index: number;
  measure: number;
  beat: number;
  status: "correct" | "partial" | "wrong" | "missed";
  timing_status: "ok" | "early" | "late" | "missed";
  notes: NoteEvaluation[];
}

export interface MeasureSummary {
  measure: number;
  accuracy: number;
  expected: number;
  correct: number;
  wrong: number;
  missed: number;
  extra: number;
  issues: string[];
}

export interface PracticeReport {
  overall_score: number;
  pitch_accuracy: number;
  rhythm_score: number | null;
  detected_bpm: number | null;
  total_expected_notes: number;
  correct_notes: number;
  wrong_notes: number;
  missed_notes: number;
  extra_notes: number;
  step_results: StepEvaluation[];
  measure_summaries: MeasureSummary[];
  hotspots: MeasureSummary[];
  summary_zh: string;
  transcription_engine?: string;
  transcription_ms?: number;
  detected_notes_count?: number;
}

export interface SavedScoreMeta {
  id: string;
  title: string;
  source: string;
  created_at: number;
  total_measures: number;
  total_notes: number;
  has_two_hands: boolean;
  time_signature: string;
}

export async function fetchHealth(): Promise<BackendHealth | null> {
  if (!API_BASE) return null;
  try {
    const res = await fetch(`${API_BASE}/api/health`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as BackendHealth;
  } catch {
    return null;
  }
}

export async function recognizeSheetFile(file: File, page = 1): Promise<OmrResponse> {
  const form = new FormData();
  form.append("file", file);
  form.append("page", String(page));

  const res = await fetch(`${API_BASE}/api/omr/recognize`, {
    method: "POST",
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "樂譜辨識失敗");
  }
  return data as OmrResponse;
}

export async function evaluateAudioRecording(params: {
  audioBlob: Blob;
  musicxml: string;
  targetBpm: number;
  hand: "both" | "right" | "left";
  startMeasure?: number;
  endMeasure?: number;
}): Promise<PracticeReport> {
  const form = new FormData();
  const extension = params.audioBlob.type.includes("mp4") ? "mp4" : params.audioBlob.type.includes("ogg") ? "ogg" : "webm";
  form.append("audio", params.audioBlob, `recording.${extension}`);
  form.append("musicxml", params.musicxml);
  form.append("target_bpm", String(params.targetBpm));
  form.append("hand", params.hand);
  if (params.startMeasure !== undefined) form.append("start_measure", String(params.startMeasure));
  if (params.endMeasure !== undefined) form.append("end_measure", String(params.endMeasure));

  const res = await fetch(`${API_BASE}/api/evaluate/audio`, {
    method: "POST",
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "錄音評測失敗");
  }
  return data as PracticeReport;
}

export async function evaluatePlayedNotes(params: {
  musicxml: string;
  playedNotes: Array<{ midi: number; start: number; end: number; velocity?: number }>;
  targetBpm: number;
  hand: "both" | "right" | "left";
  startMeasure?: number;
  endMeasure?: number;
}): Promise<PracticeReport> {
  const res = await fetch(`${API_BASE}/api/evaluate/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      musicxml: params.musicxml,
      played_notes: params.playedNotes,
      target_bpm: params.targetBpm,
      hand: params.hand,
      start_measure: params.startMeasure ?? null,
      end_measure: params.endMeasure ?? null,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "演奏比對失敗");
  }
  return data as PracticeReport;
}

export async function listSavedScores(): Promise<SavedScoreMeta[]> {
  if (!API_BASE) return [];
  try {
    const res = await fetch(`${API_BASE}/api/scores`, { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.scores || []) as SavedScoreMeta[];
  } catch {
    return [];
  }
}

export async function getSavedScore(id: string): Promise<SavedScoreMeta & { musicxml: string }> {
  const res = await fetch(`${API_BASE}/api/scores/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (!res.ok) throw new Error("無法讀取已儲存的樂譜");
  return (await res.json()) as SavedScoreMeta & { musicxml: string };
}

export async function saveScoreToLibrary(title: string, musicxml: string, source = "omr"): Promise<SavedScoreMeta> {
  const res = await fetch(`${API_BASE}/api/scores`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, musicxml, source }),
  });
  if (!res.ok) throw new Error("儲存樂譜失敗");
  return (await res.json()) as SavedScoreMeta;
}

export async function deleteSavedScore(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/scores/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("刪除樂譜失敗");
}

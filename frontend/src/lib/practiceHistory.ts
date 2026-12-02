import type { HandFilter } from "./musicxml";

export interface PracticeBookmark {
  scoreId: string;
  title: string;
  hand: HandFilter;
  bpm: number;
  measure: number;
  loopStart?: number;
  loopEnd?: number;
}

function read<T>(key: string): T | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Practice can continue when storage is unavailable.
  }
}

export function readBookmark() {
  return read<PracticeBookmark>("piano:continue");
}

export function saveBookmark(bookmark: PracticeBookmark) {
  write("piano:continue", bookmark);
}

export interface AssessmentSummary {
  pitchAccuracy: number;
  rhythmScore: number | null;
}

export function rememberAssessment(scope: string, assessment: AssessmentSummary) {
  const entries = read<Array<[string, AssessmentSummary]>>("piano:assessments") ?? [];
  write("piano:assessments", [[scope, assessment], ...entries.filter(([key]) => key !== scope)].slice(0, 24));
  return entries.find(([key]) => key === scope)?.[1];
}

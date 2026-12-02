"use client";

import React from "react";
import { Award, CheckCircle2, Flame, Music2, Repeat, X } from "lucide-react";
import type { PracticeReport } from "@/lib/api";
import type { AssessmentSummary } from "@/lib/practiceHistory";
import type { HandFilter } from "@/lib/musicxml";
import PracticeDialog from "./PracticeDialog";

interface PracticeReportModalProps {
  report: PracticeReport | null;
  scoreTitle: string;
  onClose: () => void;
  previousAssessment?: AssessmentSummary;
  canPracticeHands: boolean;
  onPracticeMeasure: (measure: number, hand?: HandFilter) => void;
}

export default function PracticeReportModal({
  report,
  scoreTitle,
  onClose,
  previousAssessment,
  canPracticeHands,
  onPracticeMeasure,
}: PracticeReportModalProps) {
  if (!report) return null;

  const gradeStyle =
    report.overall_score >= 90
      ? "text-[#2E6B54] bg-[#EEF6F1] border-[#BDD8C9]"
      : report.overall_score >= 75
      ? "text-[#8F5D28] bg-[#FAF2E3] border-[#E6CFA8]"
      : "text-[#B8423A] bg-[#FBECEB] border-[#EABFB9]";

  return (
    <PracticeDialog titleId="report-title" onClose={onClose} className="max-w-2xl overflow-hidden">
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="px-6 py-4 border-b border-[#EAE2D2] flex items-center justify-between bg-[#FAF6EE]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#A67232] text-white flex items-center justify-center">
              <Award className="w-4 h-4" />
            </div>
            <div>
              <h2 id="report-title" className="font-editorial text-base font-bold text-[#1A1816]">練琴批改報告</h2>
              <p className="text-xs text-[#6C6458]">{scoreTitle}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="關閉報告"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#7A7165] hover:text-[#1A1816] hover:bg-[#EAE2D2] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 min-h-0 overflow-y-auto overscroll-contain">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className={`sm:col-span-1 rounded-2xl border p-4 flex flex-col items-center justify-center ${gradeStyle}`}>
              <span className="text-xs font-medium opacity-80">綜合評分</span>
              <span className="text-4xl font-extrabold tabular-nums mt-0.5">{Math.round(report.overall_score)}</span>
              <span className="text-[11px] opacity-75">滿分 100</span>
            </div>

            <div className="sm:col-span-3 grid grid-cols-3 gap-2.5">
              <div className="rounded-xl bg-[#FAF6EE] border border-[#E5DDD0] p-3 text-center">
                <div className="text-xl font-bold text-[#2E6B54] tabular-nums">{report.pitch_accuracy}%</div>
                <div className="text-xs text-[#6C6458] mt-0.5">音準正確率</div>
                <div className="text-[11px] text-[#8E8477] mt-1 tabular-nums">
                  對 {report.correct_notes} / 共 {report.total_expected_notes} 音
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF6EE] border border-[#E5DDD0] p-3 text-center">
                <div className="text-xl font-bold text-[#A67232] tabular-nums">{report.rhythm_score === null ? "—" : `${report.rhythm_score}%`}</div>
                <div className="text-xs text-[#6C6458] mt-0.5">節奏穩定度</div>
                <div className="text-[11px] text-[#8E8477] mt-1 tabular-nums">{report.detected_bpm === null ? "拍點不足" : `實測 ${report.detected_bpm} BPM`}</div>
              </div>
              <div className="rounded-xl bg-[#FAF6EE] border border-[#E5DDD0] p-3 text-center">
                <div className="text-xl font-bold text-[#B8423A] tabular-nums">
                  {report.wrong_notes + report.missed_notes + report.extra_notes}
                </div>
                <div className="text-xs text-[#6C6458] mt-0.5">待修正音符</div>
                <div className="text-[11px] text-[#8E8477] mt-1 tabular-nums">
                  錯 {report.wrong_notes} · 漏 {report.missed_notes} · 多 {report.extra_notes}
                </div>
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#FAF2E3] border border-[#E6CFA8] text-[#5E3E16] text-sm flex items-start gap-2.5">
            <Music2 className="w-4 h-4 mt-0.5 text-[#A67232] shrink-0" />
            <div className="space-y-1">
              <p className="font-medium">{report.summary_zh}</p>
              {previousAssessment && (
                <p className="text-xs">
                  同條件上次音準 {previousAssessment.pitchAccuracy}%，這次 {report.pitch_accuracy}%。
                  {previousAssessment.rhythmScore !== null && report.rhythm_score !== null &&
                    ` 節奏 ${previousAssessment.rhythmScore}% → ${report.rhythm_score}%。`}
                </p>
              )}
            </div>
          </div>

          {report.hotspots.length > 0 ? (
            <div className="space-y-2.5">
              <h3 className="text-sm font-bold text-[#1A1816] flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-[#B8423A]" />
                重點加強小節
              </h3>
              <div className="space-y-2">
                {report.hotspots.map((h) => (
                  <div
                    key={h.measure}
                    className="p-3.5 rounded-xl border border-[#EABFB9] bg-[#FDF5F4] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-[#B8423A] text-white text-xs font-bold">
                          第 {h.measure} 小節
                        </span>
                        <span className="text-xs font-semibold text-[#5C544A] tabular-nums">
                          正確率 {h.accuracy}%（錯 {h.wrong} · 漏 {h.missed}）
                        </span>
                      </div>
                      <ul className="mt-1.5 text-xs text-[#4A433A] space-y-0.5">
                        {h.issues.map((issue, idx) => (
                          <li key={idx}>• {issue}</li>
                        ))}
                      </ul>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const notes = report.step_results.filter((step) => step.measure === h.measure)
                          .flatMap((step) => step.notes.filter((note) => note.status !== "correct"));
                        const staff = notes[0]?.staff;
                        const target = canPracticeHands && notes.length && notes.every((note) => note.staff === staff)
                          ? staff === 2 ? "left" : "right"
                          : undefined;
                        onPracticeMeasure(h.measure, target);
                        onClose();
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E0B1AA] text-[#B8423A] hover:bg-[#FBECEB] text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      <Repeat className="w-3.5 h-3.5" />
                      降速練這小節
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#EEF6F1] border border-[#BDD8C9] text-[#235743] text-sm flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-[#2E6B54]" />
              這次的音符都對了。
            </div>
          )}

          {report.measure_summaries.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-[#1A1816]">逐小節準確率</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {report.measure_summaries.map((m) => (
                  <button
                    key={m.measure}
                    type="button"
                    onClick={() => {
                      onPracticeMeasure(m.measure);
                      onClose();
                    }}
                    className="text-left p-2.5 rounded-xl border border-[#E2D9C8] hover:border-[#A67232] bg-[#FAF6EE] transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-[#3C362E] mb-1.5">
                      <span>第 {m.measure} 小節</span>
                      <span
                        className={`tabular-nums ${
                          m.accuracy === 100
                            ? "text-[#2E6B54]"
                            : m.accuracy >= 70
                            ? "text-[#A67232]"
                            : "text-[#B8423A]"
                        }`}
                      >
                        {m.accuracy}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#E5DDD0] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          m.accuracy === 100
                            ? "bg-[#2E6B54]"
                            : m.accuracy >= 70
                            ? "bg-[#A67232]"
                            : "bg-[#B8423A]"
                        }`}
                        style={{ width: `${Math.max(4, m.accuracy)}%` }}
                      />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 bg-[#FAF6EE] border-t border-[#EAE2D2] flex items-center justify-between">
          <span className="text-xs text-[#7A7165]">譜面會逐音標示批改結果</span>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl text-sm font-semibold bg-[#1A1816] text-[#FAF6EE] hover:bg-[#332E29] cursor-pointer"
          >
            回到樂譜檢視
          </button>
        </div>
      </div>
    </PracticeDialog>
  );
}

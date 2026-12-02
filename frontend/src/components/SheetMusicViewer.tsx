"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import type { StepEvaluation } from "@/lib/api";
import type { PracticeStep } from "@/lib/musicxml";

export type StepVisualStatus = "pending" | "active" | "correct" | "wrong" | "missed" | "partial";

interface SheetMusicViewerProps {
  musicxml: string;
  steps: PracticeStep[];
  currentStepIndex: number;
  stepStatuses: Record<number, StepVisualStatus>;
  noteEvaluations?: StepEvaluation[];
  loopStart?: number;
  loopEnd?: number;
  onSelectMeasure?: (measure: number) => void;
}

const STATUS_COLORS: Record<StepVisualStatus, string> = {
  pending: "#1a1816",
  active: "#a67232",   // Burnished Brass
  correct: "#2e6b54",  // Botanical Forest Sage
  wrong: "#b8423a",    // Terracotta Crimson
  missed: "#c4842d",   // Warm Ochre
  partial: "#c4842d",
};

export default function SheetMusicViewer({
  musicxml,
  steps,
  currentStepIndex,
  stepStatuses,
  noteEvaluations,
  loopStart,
  loopEnd,
  onSelectMeasure,
}: SheetMusicViewerProps) {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const osmdRef = useRef<any>(null);
  const [zoom, setZoom] = useState(0.95);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendered, setIsRendered] = useState(false);

  // Load & render MusicXML with proper beaming & clean disposal
  useEffect(() => {
    let cancelled = false;
    setIsRendered(false);
    setRenderError(null);

    async function loadScore() {
      if (!containerRef.current || !musicxml) return;
      try {
        const { OpenSheetMusicDisplay } = await import("opensheetmusicdisplay");
        if (cancelled || !containerRef.current) return;

        if (osmdRef.current) {
          try {
            osmdRef.current.clear();
          } catch {
            // ignore
          }
          osmdRef.current = null;
        }
        // Mount each OSMD instance inside its own fresh child div so old SVGs can never stack or corrupt OSMD internals
        containerRef.current.innerHTML = "";
        const mountNode = document.createElement("div");
        containerRef.current.appendChild(mountNode);

        // Respect explicit conservatory <beam> tags when present; auto-beam raw/OMR XMLs cleanly
        const hasExplicitBeams = musicxml.includes("<beam");

        const osmd = new OpenSheetMusicDisplay(mountNode, {
          autoResize: false,
          autoBeam: !hasExplicitBeams,
          autoBeamOptions: {
            beam_rests: false,
            beam_middle_rests_only: false,
            maintain_stem_directions: false,
          },
          drawTitle: true,
          drawSubtitle: false,
          drawComposer: false,
          drawPartNames: false,
          drawMeasureNumbers: true,
          drawingParameters: "default",
          followCursor: false, // We handle smooth container-only scrolling so the page NEVER jumps!
          cursorsOptions: [
            {
              type: 0,
              color: "#a67232",
              alpha: 0.22,
              follow: false,
            },
          ],
        });

        // Explicitly enable conservatory expression & sustain pedal engraving in OSMD 3.0
        osmd.EngravingRules.RenderPedals = true;
        osmd.EngravingRules.PedalSignMarginToBottomLine = 2.0;
        osmd.EngravingRules.RenderSlurs = true;
        osmd.EngravingRules.PlaceWordsBesideSameTimeDynamic = true;

        await osmd.load(musicxml);
        if (cancelled || !containerRef.current) {
          mountNode.remove();
          return;
        }
        osmd.zoom = zoom;
        osmd.render();
        osmd.cursor.show();
        osmdRef.current = osmd;
        setIsRendered(true);
      } catch (err) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : "無法渲染這份 MusicXML 樂譜");
        }
      }
    }

    void loadScore();
    return () => {
      cancelled = true;
      if (osmdRef.current) {
        try {
          osmdRef.current.clear();
        } catch {
          // ignore
        }
        osmdRef.current = null;
      }
    };
  }, [musicxml, zoom]);

  // Sync OSMD cursor incrementally + scroll smoothly ONLY inside the paper container
  const lastTargetRef = useRef<number | null>(null);
  useEffect(() => {
    lastTargetRef.current = null;
  }, [musicxml, zoom]);

  useEffect(() => {
    const osmd = osmdRef.current;
    if (!isRendered || !osmd || !osmd.cursor || steps.length === 0) return;

    const targetStep = steps[Math.min(Math.max(0, currentStepIndex), steps.length - 1)];
    if (!targetStep) return;

    const sourceMeasure = osmd.Sheet?.SourceMeasures?.[targetStep.measureIndex];
    const targetWhole = (sourceMeasure?.AbsoluteTimestamp?.RealValue ?? 0) + (targetStep.beat - 1) / 4;
    const prev = lastTargetRef.current;

    try {
      const cursor = osmd.cursor;
      const goingBack = prev === null || targetWhole < prev - 0.008;

      if (goingBack) {
        cursor.reset();
      }

      let safety = 0;
      while (!cursor.iterator.EndReached && safety < 2500) {
        const curWhole = cursor.iterator.currentTimeStamp?.RealValue ?? 0;
        if (curWhole >= targetWhole - 0.008) break;
        cursor.next();
        safety++;
      }
      lastTargetRef.current = targetWhole;
      cursor.show();

      // Gentle container-only scroll (never jumps the whole browser viewport!)
      const wrap = scrollWrapRef.current;
      const cursorEl = cursor.cursorElement as HTMLElement | undefined;
      if (wrap && cursorEl) {
        const wrapRect = wrap.getBoundingClientRect();
        const curRect = cursorEl.getBoundingClientRect();
        const relTop = curRect.top - wrapRect.top + wrap.scrollTop;
        const margin = 70;
        if (relTop < wrap.scrollTop + margin || relTop > wrap.scrollTop + wrap.clientHeight - margin * 1.4) {
          wrap.scrollTo({
            top: Math.max(0, relTop - wrap.clientHeight * 0.32),
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
          });
        }
      }
    } catch {
      // Non-fatal
    }
  }, [isRendered, currentStepIndex, steps]);

  // Stable per-measure + beat notehead coloring (immune to cumulative timestamp drift across 80+ measures!)
  useEffect(() => {
    const osmd = osmdRef.current;
    const measureList = osmd?.GraphicSheet?.MeasureList ?? osmd?.graphic?.MeasureList;
    if (!isRendered || !measureList) return;

    type BeatMarks = { notes: Map<string, StepVisualStatus> };
    const byMeasure = new Map<number, Map<number, BeatMarks>>();
    const severity: Partial<Record<StepVisualStatus, number>> = { correct: 1, missed: 2, wrong: 3 };
    const evaluations = new Map(noteEvaluations?.map((step) => [step.step_index, step.notes]));
    steps.forEach((step, idx) => {
      let beats = byMeasure.get(step.measureIndex);
      if (!beats) {
        beats = new Map();
        byMeasure.set(step.measureIndex, beats);
      }
      let marks = beats.get(step.beat);
      if (!marks) {
        marks = { notes: new Map() };
        beats.set(step.beat, marks);
      }
      const values = evaluations.get(idx) ?? step.notes.map((note) => ({
        midi: note.midi, staff: note.staff,
        status: noteEvaluations ? "pending" as const : stepStatuses[idx] || (idx === currentStepIndex ? "active" : "pending"),
      }));
      for (const { midi, staff, status } of values) {
        const key = `${staff}:${midi}`;
        const previous = marks.notes.get(key);
        if (!previous || status === "active" || (severity[status] ?? 0) > (severity[previous] ?? 0)) {
          marks.notes.set(key, status);
        }
      }
    });

    try {
      for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
        const measureGroup = measureList[mIdx];
        if (!measureGroup) continue;
        for (const [staffIndex, gMeasure] of measureGroup.entries()) {
          if (!gMeasure?.staffEntries) continue;
          const beats = byMeasure.get(mIdx);

          for (const gStaffEntry of gMeasure.staffEntries) {
            const localTime = gStaffEntry.relInMeasureTimestamp?.RealValue ?? gStaffEntry.sourceStaffEntry?.Timestamp?.RealValue;
            const beat = typeof localTime === "number" ? 1 + localTime * 4 : Number.NaN;
            const exactBeat = Math.round(beat * 1000) / 1000;
            const marks = beats?.get(exactBeat);

            for (const gVoiceEntry of gStaffEntry.graphicalVoiceEntries || []) {
              for (const gNote of gVoiceEntry.notes || []) {
                const pitch = gNote.sourceNote?.Pitch;
                if (!pitch || gNote.sourceNote?.IsGraceNote) continue;
                // OSMD's pitch scale puts middle C at 48 rather than MIDI 60.
                const midi = Math.round(pitch.getHalfTone() + 12);
                const status = marks?.notes.get(`${staffIndex + 1}:${midi}`) ?? "pending";
                const color = STATUS_COLORS[status];
                // A VexFlow StaveNote owns all the noteheads in its chord.
                const headEls: Element[] = gNote.getNoteheadSVGs?.() ?? [];
                const head = headEls[gNote.vfnoteIndex ?? 0];
                if (!head) continue;
                head.setAttribute("data-practice-status", status);
                head.setAttribute("data-practice-midi", String(midi));
                const shapes = head.querySelectorAll("path, use, ellipse, circle, text");
                for (const shape of shapes.length ? Array.from(shapes) : [head]) {
                  shape.setAttribute("fill", color);
                  shape.setAttribute("stroke", color);
                }
              }
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }, [isRendered, steps, stepStatuses, currentStepIndex, noteEvaluations]);

  const navMeasures = Array.from(new Set(steps.map((step) => step.measure))).sort((a, b) => a - b);
  const currentMeasure = steps[currentStepIndex]?.measure ?? navMeasures[0];
  const measureIndex = navMeasures.indexOf(currentMeasure);
  const measureProgressPct = navMeasures.length ? Math.round(((measureIndex + 1) / navMeasures.length) * 100) : 0;

  return (
    <div className="bg-[#FFFDF8] rounded-2xl border border-[#DFD6C5] shadow-[0_6px_28px_rgba(26,24,22,0.05)] overflow-hidden flex flex-col">
      {/* Clean Compact Measure Scrubber Bar (works effortlessly for 4 bars OR 120 bars!) */}
      <div className="px-3 sm:px-5 py-2.5 bg-[#FAF6EE] border-b border-[#EAE2D2] flex flex-wrap items-center justify-between gap-2">
        {/* Left: Compact Measure Stepper & Jump Selector */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="inline-flex items-center rounded-lg border border-[#DDD3C1] bg-[#FFFDF8] overflow-hidden">
            <button
              type="button"
              onClick={() => onSelectMeasure?.(navMeasures[measureIndex - 1])}
              disabled={measureIndex <= 0}
              className="px-2 py-1 text-[#5C544A] hover:bg-[#EFE9DD] disabled:opacity-35 cursor-pointer"
              aria-label="上一小節"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            <select
              value={currentMeasure}
              onChange={(e) => onSelectMeasure?.(Number(e.target.value))}
              aria-label="跳轉至指定小節"
              className="px-2 py-1 text-xs font-semibold tabular-nums text-[#1A1816] bg-transparent cursor-pointer"
            >
              {navMeasures.map((m) => (
                <option key={m} value={m}>
                  第 {m} 小節
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => onSelectMeasure?.(navMeasures[measureIndex + 1])}
              disabled={measureIndex >= navMeasures.length - 1}
              className="px-2 py-1 text-[#5C544A] hover:bg-[#EFE9DD] disabled:opacity-35 cursor-pointer"
              aria-label="下一小節"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {loopStart !== undefined && loopEnd !== undefined && (
            <span className="px-2 py-0.5 rounded-md bg-[#FAF2E3] border border-[#E6CFA8] text-[11px] font-semibold text-[#875A24] tabular-nums shrink-0">
              循環 {loopStart}–{loopEnd} 小節
            </span>
          )}
        </div>

        {/* Center: Hairline Continuous Progress Track */}
        <div className="hidden md:flex items-center gap-2.5 flex-1 max-w-xs">
          <div className="flex-1 h-1.5 rounded-full bg-[#E5DDD0] overflow-hidden">
            <div
              className="h-full origin-left rounded-full bg-[#A67232] motion-safe:transition-transform motion-safe:duration-200"
              style={{ transform: `scaleX(${measureProgressPct / 100})` }}
            />
          </div>
          <span className="text-[11px] tabular-nums text-[#7A7165] w-8 text-right">
            {measureProgressPct}%
          </span>
        </div>

        {/* Right: Color Key + Zoom */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:flex items-center gap-2.5 text-[11px] text-[#7A7165]">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#A67232]" />
              當前
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#2E6B54]" />
              對
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#B8423A]" />
              錯
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#C4842D]" />
              漏
            </span>
          </div>

          <div className="flex items-center gap-0.5 border-l border-[#E2D9C8] pl-2.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.05).toFixed(2))))}
              className="p-1 rounded-md hover:bg-[#EAE2D2] text-[#5C544A] transition cursor-pointer"
              aria-label="縮小樂譜"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] tabular-nums text-[#6C6458] w-9 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.35, Number((z + 0.05).toFixed(2))))}
              className="p-1 rounded-md hover:bg-[#EAE2D2] text-[#5C544A] transition cursor-pointer"
              aria-label="放大樂譜"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Sheet Music Paper Surface (fixed comfortable height with internal smooth scrolling) */}
      <div
        ref={scrollWrapRef}
        className="relative h-[340px] sm:h-[390px] overflow-y-auto px-5 sm:px-8 py-5 bg-[#FFFDF8]"
      >
        {renderError ? (
          <div className="p-5 rounded-xl bg-[#FBECEB] border border-[#EABFB9] text-[#B8423A] text-sm">
            樂譜渲染失敗：{renderError}
          </div>
        ) : (
          <div ref={containerRef} className="w-full" />
        )}
      </div>
    </div>
  );
}

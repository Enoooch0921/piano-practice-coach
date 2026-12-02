"use client";

import React, { useMemo } from "react";
import { isBlackKey, midiToName, midiToSolfege } from "@/lib/musicxml";

interface TargetKeyInfo {
  midi: number;
  staff: number; // 1 = right hand, 2 = left hand
  hit?: boolean;
}

interface PianoKeyboardProps {
  minMidi?: number;
  maxMidi?: number;
  targetKeys: TargetKeyInfo[];
  sustainingKeys?: number[];
  activeKeys: number[];
  wrongKeys: number[];
  correctKeys: number[];
  showSolfege: boolean;
  pedalDown?: boolean;
  scorePedalHint?: boolean;
  currentDynamic?: string;
  onTogglePedal?: () => void;
  onKeyPress: (midi: number) => void;
  onKeyRelease?: (midi: number) => void;
}

export default function PianoKeyboard({
  minMidi = 36, // C2
  maxMidi = 84, // C6
  targetKeys,
  sustainingKeys = [],
  activeKeys,
  wrongKeys,
  correctKeys,
  showSolfege,
  pedalDown = false,
  scorePedalHint = false,
  currentDynamic,
  onTogglePedal,
  onKeyPress,
  onKeyRelease,
}: PianoKeyboardProps) {
  const { whiteKeys, blackKeys } = useMemo(() => {
    const whites: Array<{ midi: number; index: number }> = [];
    const blacks: Array<{ midi: number; leftPercent: number }> = [];

    for (let m = minMidi; m <= maxMidi; m++) {
      if (!isBlackKey(m)) {
        whites.push({ midi: m, index: whites.length });
      }
    }

    const totalWhites = whites.length;
    let whiteCountSoFar = 0;
    for (let m = minMidi; m <= maxMidi; m++) {
      if (!isBlackKey(m)) {
        whiteCountSoFar++;
      } else {
        const leftPercent = (whiteCountSoFar / totalWhites) * 100;
        blacks.push({ midi: m, leftPercent });
      }
    }

    return { whiteKeys: whites, blackKeys: blacks };
  }, [minMidi, maxMidi]);

  const targetMap = useMemo(() => {
    const map = new Map<number, TargetKeyInfo>();
    targetKeys.forEach((t) => map.set(t.midi, t));
    return map;
  }, [targetKeys]);

  const sustainSet = useMemo(() => new Set(sustainingKeys), [sustainingKeys]);
  const activeSet = useMemo(() => new Set(activeKeys), [activeKeys]);
  const wrongSet = useMemo(() => new Set(wrongKeys), [wrongKeys]);
  const correctSet = useMemo(() => new Set(correctKeys), [correctKeys]);

  const blackWidthPercent = (100 / whiteKeys.length) * 0.6;

  return (
    <div className="bg-[#1F1C19] rounded-2xl p-3 sm:p-4 shadow-[0_12px_36px_rgba(26,24,22,0.18)] border border-[#332E29] select-none">
      {/* Fallboard Legend Strip */}
      <div className="flex items-center justify-between mb-2.5 px-1 text-[11px] text-[#BFB6A8] gap-2">
        <div className="flex items-center gap-3.5 flex-wrap">
          <span className="font-editorial tracking-wide text-[#EFE8DC] text-xs">
            Yamaha C5 Grand
          </span>
          {currentDynamic && (
            <span
              title="當前樂譜力度記號"
              className="px-1.5 py-0.5 rounded bg-[#2C2722] border border-[#473E34] font-editorial italic font-bold text-[#E8C58E] text-[11px] leading-none"
            >
              {currentDynamic}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#C68B3E]" />
            右手目標
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#3E8A6E]" />
            左手目標
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#C75148]" />
            錯音提示
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {onTogglePedal && (
            <button
              type="button"
              onClick={onTogglePedal}
              title="切換右腳延音踏板（支援試彈、試聽與電鋼琴 MIDI CC64 踏板）"
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] transition cursor-pointer ${
                pedalDown
                  ? "bg-[#A67232] border-[#E8C58E] text-[#FFFDF8] shadow-[0_0_12px_rgba(198,139,62,0.45)]"
                  : scorePedalHint
                  ? "bg-[#2C261F] border-[#C68B3E] text-[#E8C58E]"
                  : "bg-[#292521] border-[#3F3A34] text-[#BFB6A8] hover:border-[#8D8477]"
              }`}
            >
              <span className="font-editorial italic font-bold">Ped.</span>
              <span>{pedalDown ? "延音中" : scorePedalHint ? "建議踩踏板" : "延音踏板"}</span>
            </button>
          )}
          <span className="hidden md:inline text-[#8D8477]">
            點擊琴鍵可試彈 · 支援雙手多音
          </span>
        </div>
      </div>

      {/* Signature Grand Piano Burgundy Felt Strip */}
      <div className="h-1.5 w-full rounded-t-sm bg-gradient-to-b from-[#6B2323] to-[#8F2E2E] shadow-inner" />

      {/* Keybed */}
      <div className="relative w-full h-32 sm:h-36 flex rounded-b-xl overflow-hidden bg-[#141210] shadow-inner">
        {/* Ivory White Keys */}
        {whiteKeys.map(({ midi }) => {
          const target = targetMap.get(midi);
          const isWrong = wrongSet.has(midi);
          const isCorrect = correctSet.has(midi) || Boolean(target?.hit);
          const isActive = activeSet.has(midi);
          const isSustain = sustainSet.has(midi);
          const isMiddleC = midi === 60;

          let bgClass =
            "bg-gradient-to-b from-[#FFFEFA] via-[#FDFBF5] to-[#F2ECE0] hover:from-[#FFFFFF] hover:to-[#EFE7D8]";
          if (isWrong) {
            bgClass = "bg-gradient-to-b from-[#D25B52] to-[#B8423A] text-white";
          } else if (isCorrect) {
            bgClass = "bg-gradient-to-b from-[#3E8A6E] to-[#2E6B54] text-white";
          } else if (isActive) {
            bgClass = "bg-gradient-to-b from-[#EED9B3] to-[#DEC08D]";
          } else if (target?.staff === 1) {
            bgClass = "bg-gradient-to-b from-[#FCF3E1] to-[#F3DFB8] ring-2 ring-inset ring-[#B88038]";
          } else if (target?.staff === 2) {
            bgClass = "bg-gradient-to-b from-[#E8F4EE] to-[#CBE5D8] ring-2 ring-inset ring-[#2E6B54]";
          } else if (isSustain) {
            bgClass = "bg-gradient-to-b from-[#F4EFE4] to-[#E6DEC9]";
          }

          const showLabel =
            isMiddleC ||
            target !== undefined ||
            isWrong ||
            isCorrect ||
            isActive ||
            midi % 12 === 0;

          return (
            <button
              key={midi}
              type="button"
              aria-label={midiToName(midi)}
              onPointerDown={(event) => { if (event.button === 0) onKeyPress(midi); }}
              onPointerUp={() => onKeyRelease?.(midi)}
              onPointerLeave={() => onKeyRelease?.(midi)}
              onPointerCancel={() => onKeyRelease?.(midi)}
              onClick={(event) => {
                if (event.detail === 0) {
                  onKeyPress(midi);
                  onKeyRelease?.(midi);
                }
              }}
              className={`relative flex-1 h-full border-r border-[#CFC7B8] last:border-r-0 flex flex-col justify-end items-center pb-2 touch-manipulation cursor-pointer focus-visible:z-20 focus-visible:outline-offset-[-3px] active:brightness-95 ${bgClass}`}
            >
              {/* Target / Sustaining indicator dot */}
              {target && !isCorrect && (
                <span
                  className={`mb-auto mt-2.5 w-2.5 h-2.5 rounded-full shadow-xs ${
                    target.staff === 1 ? "bg-[#A67232]" : "bg-[#2E6B54]"
                  }`}
                />
              )}
              {!target && isSustain && (
                <span
                  title="上一拍延音中"
                  className="mb-auto mt-2.5 w-2 h-2 rounded-full border border-[#2E6B54] bg-transparent"
                />
              )}

              {showLabel && (
                <div className="flex flex-col items-center leading-tight">
                  {showSolfege && (
                    <span
                      className={`text-[10px] font-bold ${
                        isWrong || isCorrect
                          ? "text-white"
                          : target?.staff === 1
                          ? "text-[#875A24]"
                          : target?.staff === 2
                          ? "text-[#235743]"
                          : "text-[#6E655A]"
                      }`}
                    >
                      {midiToSolfege(midi)}
                    </span>
                  )}
                  <span
                    className={`text-[9px] font-medium tabular-nums ${
                      isWrong || isCorrect
                        ? "text-white/90"
                        : isMiddleC
                        ? "text-[#A67232] font-bold"
                        : "text-[#9A9082]"
                    }`}
                  >
                    {midiToName(midi)}
                  </span>
                </div>
              )}
            </button>
          );
        })}

        {/* Sculpted Ebony Black Keys */}
        {blackKeys.map(({ midi, leftPercent }) => {
          const target = targetMap.get(midi);
          const isWrong = wrongSet.has(midi);
          const isCorrect = correctSet.has(midi) || Boolean(target?.hit);
          const isActive = activeSet.has(midi);

          let bgClass =
            "bg-gradient-to-b from-[#34302C] via-[#1E1B18] to-[#110F0D] border-[#0C0A09]";
          if (isWrong) {
            bgClass = "bg-gradient-to-b from-[#CF554C] to-[#A6362E] border-[#8A2B24]";
          } else if (isCorrect) {
            bgClass = "bg-gradient-to-b from-[#3F8D70] to-[#265C47] border-[#1D4737]";
          } else if (isActive) {
            bgClass = "bg-gradient-to-b from-[#C79347] to-[#996B2B] border-[#78521E]";
          } else if (target?.staff === 1) {
            bgClass =
              "bg-gradient-to-b from-[#B9823A] to-[#875A24] border-[#E8C58E] ring-1 ring-[#E8C58E]";
          } else if (target?.staff === 2) {
            bgClass =
              "bg-gradient-to-b from-[#3A8468] to-[#265C47] border-[#A7D4C1] ring-1 ring-[#A7D4C1]";
          }

          return (
            <button
              key={midi}
              type="button"
              aria-label={midiToName(midi)}
              onPointerDown={(event) => { if (event.button === 0) onKeyPress(midi); }}
              onPointerUp={() => onKeyRelease?.(midi)}
              onPointerLeave={() => onKeyRelease?.(midi)}
              onPointerCancel={() => onKeyRelease?.(midi)}
              onClick={(event) => {
                if (event.detail === 0) {
                  onKeyPress(midi);
                  onKeyRelease?.(midi);
                }
              }}
              style={{
                left: `calc(${leftPercent}% - ${blackWidthPercent / 2}%)`,
                width: `${blackWidthPercent}%`,
              }}
              title={midiToName(midi)}
              className={`absolute top-0 h-[60%] rounded-b-md border z-10 flex flex-col justify-end items-center pb-1.5 touch-manipulation focus-visible:outline-offset-[-3px] shadow-[0_4px_8px_rgba(0,0,0,0.45)] cursor-pointer ${bgClass}`}
            >
              {(target || isWrong || isCorrect) && (
                <span className="text-[8px] font-bold text-[#FFFDF8] leading-none">
                  {midiToName(midi)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

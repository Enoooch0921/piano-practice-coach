"use client";

import React, { useMemo, useState } from "react";
import { BookOpen, Check, Music, Search, Trash2, X } from "lucide-react";
import PracticeDialog from "./PracticeDialog";
import { SAMPLE_SCORES } from "@/lib/sampleScores";
import { TEXTBOOK_BOOKS, TEXTBOOK_SCORES, type TextbookScore } from "@/lib/textbooks";
import type { SavedScoreMeta } from "@/lib/api";

interface TextbookLibraryModalProps {
  open: boolean;
  activeScoreId: string;
  savedScores: SavedScoreMeta[];
  onClose: () => void;
  onSelectTextbook: (score: TextbookScore) => void;
  onSelectSaved: (score: SavedScoreMeta) => void;
  onSelectSample: (id: string) => void;
  onDeleteSaved?: (scoreId: string) => void;
}

export default function TextbookLibraryModal({
  open,
  activeScoreId,
  savedScores,
  onClose,
  onSelectTextbook,
  onSelectSaved,
  onSelectSample,
  onDeleteSaved,
}: TextbookLibraryModalProps) {
  const [selectedBook, setSelectedBook] = useState<string>(TEXTBOOK_SCORES.length ? "all" : "saved");
  const [handFilter, setHandFilter] = useState<"all" | "single" | "two">("all");
  const [query, setQuery] = useState("");

  const filteredScores = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TEXTBOOK_SCORES.filter((s) => {
      if (selectedBook !== "all" && selectedBook !== "saved" && s.bookId !== selectedBook) return false;
      if (handFilter === "single" && s.hasTwoHands) return false;
      if (handFilter === "two" && !s.hasTwoHands) return false;
      if (q) {
        const hay = `${s.title} ${s.subtitle} ${s.bookName} ${s.level} ${s.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [selectedBook, handFilter, query]);

  if (!open) return null;

  return (
    <PracticeDialog titleId="library-title" onClose={onClose} className="max-w-4xl overflow-hidden">
      <div className="flex h-[min(82dvh,50rem)] flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EAE2D2] bg-[#FAF6EE] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#1A1816] text-[#E8C58E] flex items-center justify-center">
              <BookOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 id="library-title" className="font-editorial text-base font-bold text-[#1A1816]">
                樂譜曲庫
              </h2>
              <p className="text-xs text-[#6C6458]">
                瀏覽示範曲、教本與你匯入的樂譜。
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="關閉曲庫"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#7A7165] hover:text-[#1A1816] hover:bg-[#EAE2D2] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search & Hand Filter Bar */}
        <div className="px-6 py-3 border-b border-[#EAE2D2] bg-[#FFFDF8] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#8D8477] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              name="score-search"
              aria-label="搜尋曲目或教本"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋曲目或教本…"
              className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-[#DFD6C5] bg-[#FAF6EE] text-xs sm:text-sm text-[#1A1816] placeholder:text-[#9A9082] focus:border-[#A67232]"
            />
          </div>

          <div className="inline-flex p-0.5 rounded-xl bg-[#EFE9DD] border border-[#E2D9C8] text-xs">
            {(
              [
                { id: "all", label: "全部" },
                { id: "single", label: "單手入門" },
                { id: "two", label: "雙手合奏" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={handFilter === opt.id}
                onClick={() => setHandFilter(opt.id)}
                className={`px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                  handFilter === opt.id
                    ? "bg-[#1A1816] text-[#FAF6EE]"
                    : "text-[#6C6458] hover:text-[#1A1816]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Two-Column Bookshelf Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
          <label className="border-b border-[#EAE2D2] px-4 py-2 sm:hidden">
            <span className="sr-only">曲庫分類</span>
            <select value={selectedBook} onChange={(event) => setSelectedBook(event.target.value)} className="w-full rounded-lg border border-[#D8CEBC] bg-[#FFFDF8] p-2 text-sm">
              <option value="saved">我的樂譜</option>
              <option value="samples">示範曲</option>
              {TEXTBOOK_SCORES.length > 0 && <option value="all">全部教本曲目</option>}
              {TEXTBOOK_BOOKS.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
            </select>
          </label>
          {/* Left Bookshelf Sidebar */}
          <aside className="hidden w-56 shrink-0 space-y-1 overflow-y-auto overscroll-contain border-r border-[#EAE2D2] bg-[#FAF6EE]/70 p-3 sm:block">
            <button type="button" aria-pressed={selectedBook === "samples"} onClick={() => setSelectedBook("samples")} className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-[#EFE9DD] aria-pressed:bg-[#1A1816] aria-pressed:text-white">示範曲</button>
            {TEXTBOOK_SCORES.length > 0 && <button
              type="button"
              aria-pressed={selectedBook === "all"}
              onClick={() => setSelectedBook("all")}
              className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                selectedBook === "all"
                  ? "bg-[#1A1816] text-[#FAF6EE]"
                  : "text-[#4A433A] hover:bg-[#EFE9DD]"
              }`}
            >
              <span>全部教本曲目</span>
              <span className="tabular-nums opacity-75">{TEXTBOOK_SCORES.length}</span>
            </button>}

            {TEXTBOOK_BOOKS.map((book) => {
              const active = selectedBook === book.id;
              return (
                <button
                  key={book.id}
                  type="button"
                  onClick={() => setSelectedBook(book.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer ${
                    active
                      ? "bg-[#1A1816] text-[#FAF6EE]"
                      : "text-[#3C362E] hover:bg-[#EFE9DD]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold leading-snug">{book.name}</span>
                    <span className="text-[11px] tabular-nums opacity-70 shrink-0">{book.count}</span>
                  </div>
                  <div
                    className={`text-[10px] mt-0.5 ${
                      active ? "text-[#E8C58E]" : "text-[#8D8477]"
                    }`}
                  >
                    {book.level}
                  </div>
                </button>
              );
            })}

            <button type="button" aria-pressed={selectedBook === "saved"} onClick={() => setSelectedBook("saved")} className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-[#EFE9DD] aria-pressed:bg-[#1A1816] aria-pressed:text-white">我的樂譜</button>
          </aside>

          {/* Right Pieces Grid */}
          <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain bg-[#FFFDF8] p-4 sm:p-5">
            {selectedBook === "samples" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {SAMPLE_SCORES.filter((score) => score.title.toLowerCase().includes(query.trim().toLowerCase())).map((score) => (
                  <button key={score.id} type="button" className="rounded-xl border border-[#E5DDD0] bg-[#FAF6EE] p-4 text-left text-sm font-semibold hover:border-[#A67232]" onClick={() => { onSelectSample(score.id); onClose(); }}>
                    {score.title}
                  </button>
                ))}
              </div>
            ) : selectedBook === "saved" ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {savedScores.length === 0 && <p className="text-sm text-[#6C6458]">從首頁匯入樂譜後，就能在這裡開啟。</p>}
                {savedScores.filter((s) => s.title.toLowerCase().includes(query.trim().toLowerCase()) &&
                  (handFilter === "all" || s.has_two_hands === (handFilter === "two"))).map((s) => {
                  const isCurrent = s.id === activeScoreId;
                  return (
                    <div
                      key={s.id}
                      className={`text-left p-4 rounded-xl border transition cursor-pointer flex flex-col justify-between ${
                        isCurrent
                          ? "border-[#A67232] bg-[#FAF2E3]"
                          : "border-[#E5DDD0] bg-[#FAF6EE]/60 hover:border-[#A67232] hover:bg-[#FAF6EE]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button type="button" onClick={() => { onSelectSaved(s); onClose(); }} className="min-w-0 break-words text-left text-sm font-bold text-[#1A1816] hover:underline">{s.title}</button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isCurrent && <Check className="w-4 h-4 text-[#A67232]" />}
                          {onDeleteSaved && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (window.confirm(`要刪除「${s.title}」嗎？`)) onDeleteSaved(s.id);
                              }}
                              aria-label={`刪除 ${s.title}`}
                              className="p-1 rounded-md text-[#8D8477] hover:text-[#B8423A] hover:bg-[#FBECEB] transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-2 text-[11px] text-[#6C6458] tabular-nums">
                        <span>{s.total_measures} 小節</span>
                        <span>·</span>
                        <span>{s.total_notes} 音</span>
                        <span>·</span>
                        <span>{s.has_two_hands ? "雙手" : "單手"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : filteredScores.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-[#8D8477] text-sm gap-2">
                <Music className="w-8 h-8 opacity-40" />
                <span>找不到符合條件的曲目</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredScores.map((score) => {
                  const isCurrent = score.id === activeScoreId;
                  return (
                    <button
                      key={score.id}
                      type="button"
                      onClick={() => {
                        onSelectTextbook(score);
                        onClose();
                      }}
                      className={`text-left p-4 rounded-xl border transition cursor-pointer flex flex-col justify-between ${
                        isCurrent
                          ? "border-[#A67232] bg-[#FAF2E3]/80 shadow-xs"
                          : "border-[#E5DDD0] bg-[#FAF6EE]/55 hover:border-[#A67232] hover:bg-[#FAF6EE]"
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-bold text-[#1A1816] leading-snug">
                            {score.title}
                          </span>
                          {isCurrent ? (
                            <span className="px-2 py-0.5 rounded-md bg-[#A67232] text-white text-[10px] font-semibold shrink-0">
                              練習中
                            </span>
                          ) : (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold shrink-0 border ${
                                score.hasTwoHands
                                  ? "bg-[#EEF6F1] text-[#235743] border-[#C3DEC9]"
                                  : "bg-[#FAF2E3] text-[#875A24] border-[#E6CFA8]"
                              }`}
                            >
                              {score.hasTwoHands ? "雙手" : "單手"}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#6C6458] mt-1">{score.subtitle}</p>
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-[#EAE2D2] flex items-center justify-between text-[11px] text-[#7A7165] tabular-nums">
                        <span>{score.level}</span>
                        <span>
                          {score.totalMeasures} 小節 · {score.timeSignature} · {score.bpm} BPM
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 bg-[#FAF6EE] border-t border-[#EAE2D2] flex items-center justify-between text-[11px] text-[#7A7165] shrink-0">
          <span>來源：Mutopia Project &amp; Rexiano 開源公版鋼琴教本（全數附標準連音符槓與雙手大譜表）</span>
          <span>支援逐音等待與雙手複音即時評測</span>
        </div>
      </div>
    </PracticeDialog>
  );
}

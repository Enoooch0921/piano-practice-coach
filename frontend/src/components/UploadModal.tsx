"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileMusic, Loader2, Play, Square, Upload, X } from "lucide-react";
import { recognizeSheetFile, type OmrResponse } from "@/lib/api";
import { saveLocalScore } from "@/lib/localScores";
import { parseMusicXml } from "@/lib/musicxml";
import { importScoreFile, isMidiFile, isMusicXml } from "@/lib/scoreImport";
import { pianoSynth } from "@/lib/pianoSynth";
import PracticeDialog from "./PracticeDialog";

interface UploadModalProps {
  onClose: () => void;
  onScoreReady: (title: string, musicxml: string, savedId: string, bpm: number) => void;
  backendOnline: boolean;
}

export default function UploadModal({ onClose, onScoreReady, backendOnline }: UploadModalProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const saving = useRef(false);
  const previewTimers = useRef<number[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(1);
  const [title, setTitle] = useState("");
  const [result, setResult] = useState<OmrResponse | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => () => {
    requestId.current++;
    if (previewTimers.current.length) pianoSynth.stopAllNotes();
    previewTimers.current.forEach(window.clearTimeout);
  }, []);

  function stopPreview() {
    if (previewTimers.current.length) pianoSynth.stopAllNotes();
    previewTimers.current.forEach(window.clearTimeout);
    previewTimers.current = [];
    setPlaying(false);
  }

  function selectFile(selected: File) {
    stopPreview();
    requestId.current++;
    setFile(selected);
    setPage(1);
    setResult(null);
    setError("");
    setBusy(null);
    setTitle(selected.name.replace(/\.[^.]+$/, ""));
    if (isMidiFile(selected.name)) void readScore(selected, 1);
  }

  async function readScore(selected: File, pdfPage: number) {
    const current = ++requestId.current;
    setBusy("reading");
    setError("");
    try {
      const digitalScore = isMusicXml(selected.name) || isMidiFile(selected.name);
      const score = digitalScore
        ? await importScoreFile(selected)
        : backendOnline
          ? await recognizeSheetFile(selected, pdfPage)
          : null;
      if (current !== requestId.current) return;
      if (!score) throw new Error("請匯入 MIDI、MusicXML 或 MXL。照片與 PDF 可以用本機版辨識。");
      if (!digitalScore && !parseMusicXml(score.musicxml).steps.length) throw new Error("沒有辨識到可練習的音符，請改用清晰的單頁。");
      if (score.stats.title !== "未命名樂譜" && score.stats.title) setTitle(score.stats.title);
      setResult(score);
    } catch (cause) {
      if (current === requestId.current) setError(cause instanceof Error ? cause.message : "無法讀取樂譜，請重新匯出後再試。");
    } finally {
      if (current === requestId.current) setBusy(null);
    }
  }

  function preview() {
    if (playing) return stopPreview();
    if (!result) return;
    const steps = parseMusicXml(result.musicxml).steps.slice(0, 16);
    const beatSeconds = 60 / result.stats.detected_tempo;
    const started = steps[0].onsetBeats;
    setPlaying(true);
    for (const step of steps) {
      previewTimers.current.push(window.setTimeout(() => {
        for (const note of step.notes) {
          pianoSynth.playNote(note.midi, note.durationBeats * beatSeconds, step.velocity);
        }
      }, (step.onsetBeats - started) * beatSeconds * 1000));
    }
    const ending = Math.max(...steps.flatMap((step) => step.notes.map((note) => step.onsetBeats + note.durationBeats)));
    previewTimers.current.push(window.setTimeout(() => {
      previewTimers.current = [];
      setPlaying(false);
    }, (ending - started) * beatSeconds * 1000));
  }

  async function save() {
    if (!result || saving.current) return;
    saving.current = true;
    stopPreview();
    setBusy("saving");
    setError("");
    try {
      const score = await saveLocalScore(title.trim() || "未命名樂譜", result);
      onScoreReady(score.title, score.musicxml, score.id, score.bpm);
      onClose();
    } catch {
      setError("瀏覽器無法儲存樂譜。請確認瀏覽器允許這個網站儲存資料，再重試。");
      setBusy(null);
      saving.current = false;
    }
  }

  return (
    <PracticeDialog titleId="import-title" onClose={() => { if (!saving.current) onClose(); }} className="max-w-lg">
      <header className="flex items-start justify-between gap-4 border-b border-[#EAE2D2] px-5 py-4 sm:px-6">
        <div>
          <h2 id="import-title" className="font-editorial text-xl font-bold">匯入樂譜</h2>
          <p className="mt-1 text-sm text-[#6C6458]">儲存後可從這個瀏覽器的「我的樂譜」開啟。</p>
        </div>
        <button type="button" aria-label="關閉匯入" disabled={busy === "saving"} onClick={onClose} className="rounded-lg p-2 hover:bg-[#F1EADD]">
          <X className="size-5" aria-hidden="true" />
        </button>
      </header>
      <div className="max-h-[60dvh] space-y-4 overflow-y-auto overscroll-contain p-5 sm:px-6">
        <input
          ref={fileInput}
          type="file"
          aria-label="選擇樂譜檔案"
          accept={`.mid,.midi,.musicxml,.xml,.mxl${backendOnline ? ",.pdf,image/*" : ""}`}
          className="hidden"
          onChange={(event) => {
            const chosen = event.currentTarget.files?.[0];
            if (chosen) selectFile(chosen);
            event.currentTarget.value = "";
          }}
        />
        <button
          type="button"
          disabled={busy === "saving"}
          onClick={() => fileInput.current?.click()}
          data-dragging={dragging}
          onDragOver={(event) => {
            event.preventDefault();
            if (!saving.current && event.dataTransfer.types.includes("Files")) {
              event.dataTransfer.dropEffect = "copy";
              setDragging(true);
            }
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setDragging(false);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const dropped = event.dataTransfer.files[0];
            if (dropped && !saving.current) selectFile(dropped);
          }}
          className="piano-press group flex w-full min-w-0 flex-col items-center gap-2 rounded-xl border border-dashed border-[#A99173] bg-[#FAF6EE] px-4 py-7 text-center hover:bg-[#F1EADD] data-[dragging=true]:border-[#875A24] data-[dragging=true]:bg-[#F1EADD]"
        >
          <Upload className="pointer-events-none size-5 text-[#875A24] motion-safe:transition-transform motion-safe:group-data-[dragging=true]:-translate-y-1" aria-hidden="true" />
          <span className="pointer-events-none max-w-full break-all text-sm font-semibold">{dragging ? "放開即可匯入" : file?.name || "選擇或拖放樂譜檔案"}</span>
          <span className="pointer-events-none text-xs text-[#6C6458]">MIDI（.mid、.midi）、MusicXML、MXL{backendOnline ? "、照片、PDF" : ""}</span>
        </button>
        {file && /\.pdf$/i.test(file.name) && (
          <label className="flex items-center justify-between gap-2 text-sm">
            要辨識的 PDF 頁碼
            <input type="number" name="pdf-page" min={1} max={200} value={page} disabled={!!busy} onChange={(e) => setPage(Math.max(1, Math.min(200, Number(e.target.value))))} className="w-20 rounded-lg border border-[#CFC5B4] p-2" />
          </label>
        )}
        {error && <p role="alert" className="rounded-lg bg-[#FBECEB] p-3 text-sm text-[#8F302A]">{error}</p>}
        {busy === "reading" && <p role="status" className="flex items-center gap-2 text-sm text-[#6C6458]"><Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" /> {file && isMidiFile(file.name) ? "正在將 MIDI 轉成練習譜…" : "正在讀取樂譜…"}</p>}
        {result && (
          <div className="space-y-3 rounded-xl border border-[#C3DEC9] bg-[#EEF6F1] p-4">
            <p role="status" className="flex items-center gap-2 text-sm font-semibold text-[#235743]">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" /> {result.engine === "midi-import" ? "已轉成練習譜" : "已讀取樂譜"} · {result.stats.total_measures} 小節
            </p>
            <div>
              <label htmlFor="import-score-title" className="mb-1 block text-sm">曲名</label>
              <input id="import-score-title" name="score-title" autoComplete="off" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded-lg border border-[#CFC5B4] bg-white px-3 py-2 text-sm" />
            </div>
            {result.warnings.length > 0 && <p className="text-sm text-[#633820]">{result.warnings.join(" ")}</p>}
            <button type="button" onClick={preview} disabled={!!busy} className="inline-flex items-center gap-2 rounded-lg border border-[#CFC5B4] bg-white px-3 py-2 text-sm hover:bg-[#F4EFE6]">
              {playing ? <Square className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
              {playing ? "停止試聽" : "試聽開頭"}
            </button>
          </div>
        )}
      </div>
      <footer className="flex justify-end gap-2 border-t border-[#EAE2D2] px-5 py-4 sm:px-6">
        <button type="button" disabled={busy === "saving"} onClick={onClose} className="rounded-lg px-3 py-2 text-sm hover:bg-[#F1EADD]">取消</button>
        <button type="button" disabled={!file || !!busy} onClick={() => { if (file) void (result ? save() : readScore(file, page)); }} className="piano-press inline-flex items-center gap-2 rounded-lg bg-[#1A1816] px-4 py-2 text-sm font-semibold text-white hover:bg-[#332E29] disabled:opacity-45">
          <FileMusic className="size-4" aria-hidden="true" />
          {busy === "saving" ? "儲存中…" : result ? "儲存並開始練習" : "讀取樂譜"}
        </button>
      </footer>
    </PracticeDialog>
  );
}

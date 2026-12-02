import { parseMusicXml } from "./musicxml";
import type { OmrResponse } from "./api";

export function isMusicXml(name: string) {
  return /\.(musicxml|xml|mxl)$/i.test(name);
}

export function isMidiFile(name: string) {
  return /\.midi?$/i.test(name);
}

export async function importScoreFile(file: File): Promise<OmrResponse> {
  const startedAt = performance.now();
  const maxSize = 8 * 1024 * 1024;
  if (file.size > maxSize) throw new Error("樂譜超過 8 MB，請分段後再匯入。");

  let musicxml: string;
  let warnings: string[] = [];
  const midi = isMidiFile(file.name);
  if (midi) {
    const { convertMidiToScore } = await import("./midiScore");
    const title = file.name.replace(/\.midi?$/i, "").trim() || "MIDI 樂譜";
    ({ musicxml, warnings } = convertMidiToScore(new Uint8Array(await file.arrayBuffer()), title));
  } else if (/\.mxl$/i.test(file.name)) {
    const { default: JSZip } = await import("jszip");
    const archive = await JSZip.loadAsync(await file.arrayBuffer()).catch(() => {
      throw new Error("無法開啟這個 MXL 檔，請重新匯出樂譜。");
    });
    const container = await archive.file("META-INF/container.xml")?.async("string");
    const rootFile = container && new DOMParser().parseFromString(container, "application/xml")
      .querySelector("rootfile")?.getAttribute("full-path");
    const entry = rootFile ? archive.file(rootFile) : Object.values(archive.files).find(
      (item) => !item.dir && !item.name.startsWith("META-INF/") && /\.(musicxml|xml)$/i.test(item.name)
    );
    if (!entry) throw new Error("MXL 內找不到主樂譜，請重新匯出樂譜。");
    musicxml = await entry.async("string");
  } else {
    musicxml = await file.text();
  }
  if (musicxml.length > maxSize) throw new Error("樂譜解壓後超過 8 MB，請分段後再匯入。");

  const document = new DOMParser().parseFromString(musicxml, "application/xml");
  if (document.querySelector("parsererror") || document.documentElement.localName !== "score-partwise") {
    throw new Error("無法讀取樂譜，請從製譜軟體匯出 MusicXML（score-partwise）。");
  }
  const score = parseMusicXml(musicxml);
  if (!score.steps.length) throw new Error("樂譜裡沒有可練習的音符，請確認匯出的聲部。");

  return {
    musicxml,
    engine: midi ? "midi-import" : "direct-musicxml",
    processing_ms: Math.round(performance.now() - startedAt),
    warnings,
    stats: {
      title: score.title,
      total_measures: score.totalMeasures,
      total_steps: score.steps.length,
      total_notes: score.steps.reduce((sum, step) => sum + step.notes.length, 0),
      has_two_hands: score.hasTwoHands,
      time_signature: score.timeSignature,
      detected_tempo: score.defaultBpm,
    },
  };
}

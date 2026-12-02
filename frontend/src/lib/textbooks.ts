import manifestData from "textbook-manifest";
import { ASSET_BASE } from "./siteConfig";

export interface TextbookScore {
  id: string;
  bookId: string;
  bookName: string;
  level: string;
  title: string;
  subtitle: string;
  bpm: number;
  file: string;
  totalMeasures: number;
  totalNotes: number;
  hasTwoHands: boolean;
  timeSignature: string;
}

export interface TextbookBook {
  id: string;
  name: string;
  level: string;
  count: number;
}

export const TEXTBOOK_SCORES: TextbookScore[] = manifestData as TextbookScore[];

export const TEXTBOOK_BOOKS: TextbookBook[] = Array.from(
  TEXTBOOK_SCORES.reduce((map, score) => {
    const existing = map.get(score.bookId);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(score.bookId, {
        id: score.bookId,
        name: score.bookName,
        level: score.level,
        count: 1,
      });
    }
    return map;
  }, new Map<string, TextbookBook>()).values()
);

export async function fetchTextbookMusicXml(fileUrl: string): Promise<string> {
  const res = await fetch(ASSET_BASE + fileUrl);
  if (!res.ok) {
    throw new Error(`無法載入教本樂譜（${res.status}）`);
  }
  return await res.text();
}

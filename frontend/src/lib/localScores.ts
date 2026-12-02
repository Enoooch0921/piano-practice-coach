import type { OmrResponse, SavedScoreMeta } from "./api";

type LocalScore = SavedScoreMeta & { musicxml: string; bpm: number };

async function withScoreStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("piano-companion", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("scores", { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction("scores", mode);
      const request = operation(transaction.objectStore("scores"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("無法存取瀏覽器曲庫。"));
    });
  } finally {
    database.close();
  }
}

export function isLocalScore(id: string) {
  return id.startsWith("local-");
}

export async function listLocalScores(): Promise<SavedScoreMeta[]> {
  const rows = await withScoreStore<LocalScore[]>("readonly", (store) => store.getAll());
  return rows.sort((a, b) => b.created_at - a.created_at).map(({ musicxml: _xml, ...meta }) => meta);
}

export async function getLocalScore(id: string): Promise<LocalScore> {
  const row = await withScoreStore<LocalScore | undefined>("readonly", (store) => store.get(id));
  if (!row) throw new Error("找不到這份樂譜。");
  return row;
}

export async function saveLocalScore(title: string, result: OmrResponse): Promise<LocalScore> {
  const score: LocalScore = {
    id: `local-${crypto.randomUUID()}`,
    title,
    musicxml: result.musicxml,
    source: result.engine,
    bpm: result.stats.detected_tempo,
    created_at: Date.now() / 1000,
    total_measures: result.stats.total_measures,
    total_notes: result.stats.total_notes,
    has_two_hands: result.stats.has_two_hands,
    time_signature: result.stats.time_signature,
  };
  await withScoreStore("readwrite", (store) => store.add(score));
  return score;
}

export async function deleteLocalScore(id: string): Promise<void> {
  await withScoreStore("readwrite", (store) => store.delete(id));
}

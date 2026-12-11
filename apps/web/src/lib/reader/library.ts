// SPDX-License-Identifier: AGPL-3.0-or-later
// The Reader library lives in this browser's localStorage: documents, where you stopped,
// and bookmarks. Storage may be unavailable or full; the Reader then works for the
// current visit only.

export interface Bookmark {
  paragraph: number;
  /** Seconds into the paragraph. */
  time: number;
  /** First words of the paragraph, shown in the list. */
  label: string;
  created: number;
}

export interface ReaderDoc {
  id: string;
  title: string;
  paragraphs: string[];
  added: number;
  opened: number;
  position: { paragraph: number; time: number };
  bookmarks: Bookmark[];
  voice?: string;
  rate?: number;
}

const KEY = "swar.reader.library.v1";
export const MAX_DOCS = 30;

export function loadLibrary(): ReaderDoc[] {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const docs = raw ? (JSON.parse(raw) as ReaderDoc[]) : [];
    return Array.isArray(docs) ? docs : [];
  } catch {
    return [];
  }
}

/** Saves the library, dropping the least recently opened documents if storage is full. */
export function saveLibrary(docs: readonly ReaderDoc[]): boolean {
  let list = [...docs].sort((a, b) => b.opened - a.opened).slice(0, MAX_DOCS);
  while (list.length > 0) {
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(list));
      return true;
    } catch {
      list = list.slice(0, -1);
    }
  }
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {}
  return false;
}

export function newDoc(title: string, paragraphs: string[], now = Date.now()): ReaderDoc {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `${now.toString(36)}${Math.random().toString(36).slice(2)}`;
  return {
    id,
    title: title.trim() || paragraphs[0]?.slice(0, 60) || "Untitled",
    paragraphs,
    added: now,
    opened: now,
    position: { paragraph: 0, time: 0 },
    bookmarks: [],
  };
}

/** A title for pasted text: its first line, trimmed to a readable length. */
export function titleFrom(text: string): string {
  const first = text.trim().split("\n")[0]?.trim() ?? "";
  if (first.length <= 60) return first;
  const cut = first.lastIndexOf(" ", 60);
  return `${first.slice(0, cut > 30 ? cut : 60)}…`;
}

export function addBookmark(
  doc: ReaderDoc,
  paragraph: number,
  time: number,
  now = Date.now(),
): ReaderDoc {
  if (doc.bookmarks.some((b) => b.paragraph === paragraph && Math.abs(b.time - time) < 1))
    return doc;
  const text = doc.paragraphs[paragraph] ?? "";
  const label = text.length > 80 ? `${text.slice(0, text.lastIndexOf(" ", 80))}…` : text;
  const bookmarks = [...doc.bookmarks, { paragraph, time, label, created: now }].sort(
    (a, b) => a.paragraph - b.paragraph || a.time - b.time,
  );
  return { ...doc, bookmarks };
}

/** Fraction of the document before the given position, by characters. */
export function progress(doc: ReaderDoc): number {
  const total = doc.paragraphs.reduce((n, p) => n + p.length, 0);
  if (!total) return 0;
  const before = doc.paragraphs.slice(0, doc.position.paragraph).reduce((n, p) => n + p.length, 0);
  return Math.min(1, before / total);
}

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4] as const;
export const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60] as const;

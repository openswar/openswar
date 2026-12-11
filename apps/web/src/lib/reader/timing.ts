// SPDX-License-Identifier: AGPL-3.0-or-later
// Word timings for the Reader, built from /v1/audio/speech/with-timestamps.

export interface Timeline {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export interface SpeechWithTimestamps {
  audio_base64: string;
  content_type: string;
  duration_s: number;
  alignment: Timeline;
  words: { text: string; start: number; end: number }[];
}

/** One word of the paragraph as written: its character range and when it is spoken. */
export interface WordTiming {
  from: number;
  to: number;
  start: number;
  end: number;
}

/**
 * Times every whitespace-separated word of `text` from the character alignment (which
 * covers the input as written). When the alignment does not match the text, words are
 * spread evenly over `duration` so highlighting still advances.
 */
export function wordTimings(text: string, alignment: Timeline, duration: number): WordTiming[] {
  const words = [...text.matchAll(/\S+/g)].map((m) => ({
    from: m.index ?? 0,
    to: (m.index ?? 0) + m[0].length,
  }));
  const chars = alignment.characters;
  const starts = new Array<number>(text.length);
  const ends = new Array<number>(text.length);
  let offset = 0;
  for (let i = 0; i < chars.length && offset < text.length; i++) {
    const ch = chars[i] ?? "";
    for (let k = 0; k < Math.max(1, ch.length); k++) {
      starts[offset + k] = alignment.character_start_times_seconds[i] ?? 0;
      ends[offset + k] = alignment.character_end_times_seconds[i] ?? 0;
    }
    offset += Math.max(1, ch.length);
  }
  const matches = chars.join("") === text;
  return words.map((w, i) => {
    if (!matches) {
      return {
        ...w,
        start: (duration * i) / words.length,
        end: (duration * (i + 1)) / words.length,
      };
    }
    let start = Number.POSITIVE_INFINITY;
    let end = 0;
    for (let c = w.from; c < w.to; c++) {
      start = Math.min(start, starts[c] ?? start);
      end = Math.max(end, ends[c] ?? end);
    }
    return { ...w, start: Number.isFinite(start) ? start : end, end };
  });
}

/** Index of the word being spoken at `time` (the last word that has started), or -1. */
export function wordAt(words: readonly WordTiming[], time: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((words[mid]?.start ?? 0) <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export function decodeAudio(body: SpeechWithTimestamps): Blob {
  const bin = atob(body.audio_base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: body.content_type });
}

/** "1:05:09" / "4:07" for a number of seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Rough listening time at 1× (about 15 characters a second for English narration). */
export const estimateSeconds = (paragraphs: readonly string[]) =>
  paragraphs.reduce((n, p) => n + p.length, 0) / 15;

/** Index of the word at character `offset` of `text` (the next word when between words). */
export function wordIndexAt(text: string, offset: number): number {
  let index = 0;
  for (const m of text.matchAll(/\S+/g)) {
    const end = (m.index ?? 0) + m[0].length;
    if (offset < end) return index;
    index++;
  }
  return Math.max(0, index - 1);
}

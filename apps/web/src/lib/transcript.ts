// SPDX-License-Identifier: AGPL-3.0-or-later
// The editable transcript behind the transcript and subtitle editors: cues of timed words.
// Every operation is pure and returns new cues, so the editor gets undo/redo for free.

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface Cue {
  id: string;
  start: number;
  end: number;
  text: string;
  /** Word timings inside the cue; re-estimated when the text is edited. */
  words: TimedWord[];
  /** Who speaks this cue (a display name), when the transcript was diarized. */
  speaker?: string;
}

export interface VerboseResult {
  text: string;
  language: string;
  duration: number;
  words?: { word: string; start: number; end: number; speaker?: string }[];
  segments: { id: number; start: number; end: number; text: string; speaker?: string }[];
  speakers?: number;
  audio_events?: SoundEvent[];
}

/** A non-speech sound the API detected, e.g. laughter from 3 s to 4.5 s. */
export interface SoundEvent {
  type: string;
  start: number;
  end: number;
}

/** Shortest cue the editors allow, in seconds. */
export const MIN_CUE = 0.2;

let counter = 0;
export const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`;

const round = (s: number) => Math.round(s * 1000) / 1000;
const tokens = (text: string) => text.split(/\s+/).filter(Boolean);

/** Spreads words over [start, end] in proportion to their length. */
export function spreadWords(text: string, start: number, end: number): TimedWord[] {
  const parts = tokens(text);
  const total = parts.reduce((n, w) => n + w.length + 1, 0);
  let at = start;
  return parts.map((w) => {
    const span = ((end - start) * (w.length + 1)) / total;
    const word = { text: w, start: round(at), end: round(at + span) };
    at += span;
    return word;
  });
}

/** Keeps word timings when the edit preserved the word count, else re-estimates them. */
export function retime(cue: Cue, text: string): Cue {
  const parts = tokens(text);
  const words =
    parts.length === cue.words.length
      ? cue.words.map((w, i) => ({ ...w, text: parts[i] ?? w.text }))
      : spreadWords(text, cue.start, cue.end);
  return { ...cue, text: parts.join(" "), words };
}

/** "speaker_2" → 2; the API numbers speakers from 0 in order of first appearance. */
export function speakerIndex(label: string): number | null {
  const m = /^speaker_(\d+)$/.exec(label);
  return m ? Number(m[1]) : null;
}

/**
 * Builds cues from a verbose_json transcription, giving each segment the words it contains.
 * `name` turns the API's speaker labels into display names ("Speaker 1", …).
 */
export function fromVerbose(
  result: VerboseResult,
  name: (index: number) => string = (i) => `Speaker ${i + 1}`,
): Cue[] {
  const words = (result.words ?? []).map((w) => ({
    text: w.word.trim(),
    start: w.start,
    end: w.end,
  }));
  let w = 0;
  return result.segments
    .filter((s) => s.text.trim())
    .map((s) => {
      const own: TimedWord[] = [];
      while (w < words.length && (words[w]?.start ?? 0) < s.end - 1e-6) {
        const word = words[w++];
        if (word?.text) own.push(word);
      }
      const text = s.text.trim().replace(/\s+/g, " ");
      const index = s.speaker ? speakerIndex(s.speaker) : null;
      const cue: Cue = {
        id: newId(),
        start: s.start,
        end: s.end,
        text,
        words: own,
        ...(s.speaker ? { speaker: index === null ? s.speaker : name(index) } : {}),
      };
      return own.length === tokens(text).length ? cue : retime({ ...cue, words: [] }, text);
    });
}

export function editText(cues: Cue[], id: string, text: string): Cue[] {
  return cues.map((c) => (c.id === id ? retime(c, text) : c));
}

/** Splits a cue before word `atWord` (0 < atWord < word count). */
export function split(cues: Cue[], id: string, atWord: number): Cue[] {
  const i = cues.findIndex((c) => c.id === id);
  const cue = cues[i];
  if (!cue || atWord <= 0 || atWord >= cue.words.length) return cues;
  const first = cue.words.slice(0, atWord);
  const second = cue.words.slice(atWord);
  const boundary = round(((first.at(-1)?.end ?? cue.start) + (second[0]?.start ?? cue.end)) / 2);
  const a: Cue = {
    ...cue,
    end: boundary,
    text: first.map((w) => w.text).join(" "),
    words: first,
  };
  const b: Cue = {
    id: newId(),
    start: boundary,
    end: cue.end,
    text: second.map((w) => w.text).join(" "),
    words: second,
    ...(cue.speaker ? { speaker: cue.speaker } : {}),
  };
  return [...cues.slice(0, i), a, b, ...cues.slice(i + 1)];
}

/** Merges a cue with the one after it. */
export function mergeNext(cues: Cue[], id: string): Cue[] {
  const i = cues.findIndex((c) => c.id === id);
  const a = cues[i];
  const b = cues[i + 1];
  if (!a || !b) return cues;
  const merged: Cue = {
    ...a,
    end: b.end,
    text: `${a.text} ${b.text}`.trim(),
    words: [...a.words, ...b.words],
  };
  return [...cues.slice(0, i), merged, ...cues.slice(i + 2)];
}

export function remove(cues: Cue[], id: string): Cue[] {
  return cues.filter((c) => c.id !== id);
}

/** Inserts an empty cue in the gap after `id` (or at the start), if there is room. */
export function insertAfter(cues: Cue[], id: string | null, duration: number): Cue[] {
  const i = id === null ? -1 : cues.findIndex((c) => c.id === id);
  const start = i < 0 ? 0 : (cues[i]?.end ?? 0);
  const limit = cues[i + 1]?.start ?? duration;
  if (limit - start < MIN_CUE) return cues;
  const end = Math.min(limit, start + 2);
  const speaker = cues[i]?.speaker;
  const cue: Cue = {
    id: newId(),
    start: round(start),
    end: round(end),
    text: "",
    words: [],
    ...(speaker ? { speaker } : {}),
  };
  return [...cues.slice(0, i + 1), cue, ...cues.slice(i + 1)];
}

/**
 * Moves a cue's edges, kept inside its neighbours and the media, at least MIN_CUE long.
 * Word timings scale with the cue.
 */
export function setTiming(
  cues: Cue[],
  id: string,
  start: number,
  end: number,
  duration: number,
): Cue[] {
  const i = cues.findIndex((c) => c.id === id);
  const cue = cues[i];
  if (!cue) return cues;
  const lo = cues[i - 1]?.end ?? 0;
  const hi = cues[i + 1]?.start ?? duration;
  let s = Math.max(lo, Math.min(start, hi - MIN_CUE));
  let e = Math.min(hi, Math.max(end, s + MIN_CUE));
  if (e - s < MIN_CUE) {
    s = lo;
    e = Math.min(hi, lo + MIN_CUE);
  }
  s = round(s);
  e = round(e);
  const scale = cue.end > cue.start ? (e - s) / (cue.end - cue.start) : 1;
  const words = cue.words.map((w) => ({
    ...w,
    start: round(s + (w.start - cue.start) * scale),
    end: round(s + (w.end - cue.start) * scale),
  }));
  return cues.map((c) => (c.id === id ? { ...c, start: s, end: e, words } : c));
}

/** Moves a cue to start at `start`, keeping its length; it stops at its neighbours. */
export function moveTo(cues: Cue[], id: string, start: number, duration: number): Cue[] {
  const i = cues.findIndex((c) => c.id === id);
  const cue = cues[i];
  if (!cue) return cues;
  const length = cue.end - cue.start;
  const lo = cues[i - 1]?.end ?? 0;
  const hi = cues[i + 1]?.start ?? duration;
  if (hi - lo < length) return cues;
  const s = Math.max(lo, Math.min(start, hi - length));
  return setTiming(cues, id, s, s + length, duration);
}

/** Shifts every cue by `delta` seconds (dropping any that would start before zero). */
export function shiftAll(cues: Cue[], delta: number): Cue[] {
  const move = (t: number) => round(t + delta);
  return cues
    .filter((c) => c.end + delta > 0)
    .map((c) => ({
      ...c,
      start: Math.max(0, move(c.start)),
      end: move(c.end),
      words: c.words.map((w) => ({ ...w, start: Math.max(0, move(w.start)), end: move(w.end) })),
    }));
}

export interface ReflowOptions {
  /** Characters per line; subtitles use up to two lines. */
  maxLineChars: number;
  maxDuration: number;
}

export const SUBTITLE_DEFAULTS: ReflowOptions = { maxLineChars: 42, maxDuration: 6 };

/** Speakers in order of first appearance. */
export function speakersOf(cues: Cue[]): string[] {
  return [...new Set(cues.flatMap((c) => (c.speaker ? [c.speaker] : [])))];
}

/** Renames a speaker everywhere; renaming onto an existing name merges the two. */
export function renameSpeaker(cues: Cue[], from: string, to: string): Cue[] {
  const name = to.trim();
  if (!name || name === from) return cues;
  return cues.map((c) => (c.speaker === from ? { ...c, speaker: name } : c));
}

/** Attributes one cue to a different speaker. */
export function setSpeaker(cues: Cue[], id: string, speaker: string): Cue[] {
  const name = speaker.trim();
  if (!name) return cues;
  return cues.map((c) => (c.id === id ? { ...c, speaker: name } : c));
}

/**
 * Re-cuts the transcript into subtitle-sized cues: at most two lines of `maxLineChars` and
 * `maxDuration` seconds, ending at sentence punctuation or pauses where possible. A cue
 * never spans two speakers.
 */
export function reflow(cues: Cue[], opts: ReflowOptions = SUBTITLE_DEFAULTS): Cue[] {
  const runs: Cue[][] = [];
  for (const cue of cues) {
    const run = runs.at(-1);
    if (run && run[0]?.speaker === cue.speaker) run.push(cue);
    else runs.push([cue]);
  }
  return runs.flatMap((run) => {
    const speaker = run[0]?.speaker;
    const out = reflowRun(run, opts);
    return speaker ? out.map((c) => ({ ...c, speaker })) : out;
  });
}

function reflowRun(cues: Cue[], opts: ReflowOptions): Cue[] {
  const words = cues.flatMap((c) => c.words);
  const maxChars = opts.maxLineChars * 2;
  const out: Cue[] = [];
  let current: TimedWord[] = [];
  const emit = (group: TimedWord[]) => {
    const first = group[0];
    const last = group.at(-1);
    if (first && last) {
      out.push({
        id: newId(),
        start: first.start,
        end: last.end,
        text: group.map((w) => w.text).join(" "),
        words: group,
      });
    }
  };
  const flush = () => {
    emit(current);
    current = [];
  };
  /** On overflow, break after the last clause punctuation if there is one, else here. */
  const breakForOverflow = () => {
    let at = -1;
    for (let j = current.length - 2; j >= 0; j--) {
      if (/[,;:]["')\]]?$/.test(current[j]?.text ?? "")) {
        at = j;
        break;
      }
    }
    if (at < 0) return flush();
    emit(current.slice(0, at + 1));
    current = current.slice(at + 1);
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!word) continue;
    const length = current.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
    const startOf = current[0]?.start ?? word.start;
    if (current.length && (length > maxChars || word.end - startOf > opts.maxDuration)) {
      breakForOverflow();
    }
    current.push(word);
    // A clause break may have left words whose run now overflows on its own.
    while (current.length > 1 && current.reduce((n, w) => n + w.text.length + 1, -1) > maxChars) {
      emit(current.slice(0, -1));
      current = current.slice(-1);
    }
    const next = words[i + 1];
    const sentenceEnd = /[.!?।…]["')\]]?$/.test(word.text);
    const pause = next ? next.start - word.end > 0.6 : false;
    const filled = current.reduce((n, w) => n + w.text.length + 1, -1) > maxChars * 0.5;
    if (sentenceEnd || pause || (filled && /[,;:]$/.test(word.text))) flush();
  }
  flush();
  return out;
}

/** Breaks text into at most `maxLines` lines near `maxChars`, balancing line lengths. */
export function wrapLines(text: string, maxChars: number, maxLines = 2): string[] {
  const words = tokens(text);
  if (text.length <= maxChars || words.length < 2) return [words.join(" ")];
  if (maxLines === 2) {
    // The split that best balances the two lines while keeping each within maxChars.
    let best = 1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let k = 1; k < words.length; k++) {
      const a = words.slice(0, k).join(" ").length;
      const b = words.slice(k).join(" ").length;
      const score = Math.max(a, b) + (Math.max(a, b) > maxChars ? 1000 : 0) + Math.abs(a - b) / 4;
      if (score < bestScore) {
        bestScore = score;
        best = k;
      }
    }
    return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
  }
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && line.length + 1 + w.length > maxChars && lines.length < maxLines - 1) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  lines.push(line);
  return lines;
}

/** Index of the cue playing at `t`, or -1. */
export function cueAt(cues: Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (!c) break;
    if (t < c.start) hi = mid - 1;
    else if (t >= c.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Index of the word playing at `t` inside a cue, or -1. */
export function wordAt(cue: Cue, t: number): number {
  return cue.words.findIndex((w) => t >= w.start && t < w.end);
}

/** Cues whose timing overlaps the next cue's, or that are shorter than MIN_CUE. */
export function problems(cues: Cue[]): Map<string, "overlap" | "short" | "empty"> {
  const out = new Map<string, "overlap" | "short" | "empty">();
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    if (!c.text.trim()) out.set(c.id, "empty");
    else if (next && c.end > next.start + 1e-6) out.set(c.id, "overlap");
    else if (c.end - c.start < MIN_CUE - 1e-6) out.set(c.id, "short");
  });
  return out;
}

/** m:ss.mmm (h:mm:ss.mmm past an hour) for timing fields. */
export function formatTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const frac = String(ms % 1000).padStart(3, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}.${frac}` : `${m}:${ss}.${frac}`;
}

/** Reads "65.2", "1:05.2", "00:01:05,200" or "1:00:05"; null when it is not a time. */
export function parseTime(input: string): number | null {
  const m = input.trim().match(/^(?:(\d+):)?(?:(\d+):)?(\d+(?:[.,]\d+)?)$/);
  if (!m) return null;
  const [, a, b, c] = m;
  const secs = Number((c ?? "0").replace(",", "."));
  const parts = [a, b].filter((p): p is string => p !== undefined).map(Number);
  const [hours, minutes] = parts.length === 2 ? parts : [0, parts[0] ?? 0];
  if ((parts.length && secs >= 60) || (parts.length === 2 && (minutes ?? 0) >= 60)) return null;
  return round((hours ?? 0) * 3600 + (minutes ?? 0) * 60 + secs);
}

/** Peak amplitude (0–1) of each of `buckets` equal slices of the samples. */
export function peaks(samples: Float32Array, buckets: number): Float32Array {
  const out = new Float32Array(buckets);
  const size = samples.length / buckets;
  for (let b = 0; b < buckets; b++) {
    let max = 0;
    const end = Math.min(samples.length, Math.floor((b + 1) * size));
    for (let i = Math.floor(b * size); i < end; i++) {
      const v = Math.abs(samples[i] ?? 0);
      if (v > max) max = v;
    }
    out[b] = Math.min(1, max);
  }
  return out;
}

/** Cues back to a verbose_json transcript (for saving edits to history). */
export function toVerbose(
  cues: Cue[],
  meta: { language: string; duration: number; events?: SoundEvent[] },
): VerboseResult {
  const spokenCues = cues.filter((c) => c.text.trim());
  return {
    text: spokenCues.map((c) => c.text).join(" "),
    language: meta.language,
    duration: meta.duration,
    words: spokenCues.flatMap((c) =>
      c.words.map((w) => ({
        word: w.text,
        start: w.start,
        end: w.end,
        ...(c.speaker ? { speaker: c.speaker } : {}),
      })),
    ),
    segments: spokenCues.map((c, id) => ({
      id,
      start: c.start,
      end: c.end,
      text: c.text,
      ...(c.speaker ? { speaker: c.speaker } : {}),
    })),
    ...(meta.events?.length ? { audio_events: meta.events } : {}),
  };
}

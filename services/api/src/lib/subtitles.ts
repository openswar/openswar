// SPDX-License-Identifier: AGPL-3.0-or-later
// Build SRT/WebVTT cues from word timings.

export interface TimedWord {
  word: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface Cue {
  start: number;
  end: number;
  text: string;
  /** Set when the words were diarized; a cue never spans two speakers. */
  speaker?: string;
}

export interface CueRules {
  /** Maximum characters per cue (line wrapping is the player's job). */
  maxChars: number;
  /** Maximum cue duration in seconds. */
  maxDuration: number;
  /** A silence longer than this always starts a new cue. */
  maxGap: number;
}

export const DEFAULT_CUE_RULES: CueRules = { maxChars: 84, maxDuration: 6, maxGap: 0.8 };

const joinWords = (words: TimedWord[]) => words.map((w) => w.word.trim()).join(" ");
const CLAUSE_END = /[,;:\u2014-]$/;
const SENTENCE_END = /[.!?\u2026]["')\]]*$/;

function toCue(words: TimedWord[]): Cue {
  const first = words[0] as TimedWord;
  const last = words[words.length - 1] as TimedWord;
  return {
    start: first.start,
    end: last.end,
    text: joinWords(words),
    ...(first.speaker ? { speaker: first.speaker } : {}),
  };
}

/**
 * Group words into subtitle cues. Overflowing cues break at the last clause boundary
 * (comma, semicolon, dash) when one exists, so cues never end with a dangling fragment.
 */
export function buildCues(words: TimedWord[], rules: CueRules = DEFAULT_CUE_RULES): Cue[] {
  const cues: Cue[] = [];
  let current: TimedWord[] = [];
  for (const raw of words) {
    const w = { ...raw, word: raw.word.trim() };
    if (!w.word) continue;
    const last = current[current.length - 1];
    if (!last) {
      current = [w];
      continue;
    }
    const first = current[0] as TimedWord;
    const text = joinWords(current);
    const tooLong = text.length + 1 + w.word.length > rules.maxChars;
    const tooSlow = w.end - first.start > rules.maxDuration;
    const gap = w.start - last.end > rules.maxGap;
    const sentenceDone = SENTENCE_END.test(last.word) && text.length > rules.maxChars / 2;
    const newSpeaker = w.speaker !== first.speaker;
    if (newSpeaker) {
      cues.push(toCue(current));
      current = [w];
      continue;
    }
    if (!tooLong && !tooSlow && !gap && !sentenceDone) {
      current.push(w);
      continue;
    }
    if (tooLong && !gap && !sentenceDone) {
      // Prefer breaking after the last clause boundary inside the current cue.
      let cut = -1;
      for (let i = current.length - 2; i >= 0; i--) {
        if (CLAUSE_END.test((current[i] as TimedWord).word)) {
          cut = i;
          break;
        }
      }
      if (cut >= 0) {
        cues.push(toCue(current.slice(0, cut + 1)));
        current = [...current.slice(cut + 1), w];
        continue;
      }
    }
    cues.push(toCue(current));
    current = [w];
  }
  if (current.length) cues.push(toCue(current));
  return cues;
}

function timestamp(seconds: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}

/** SRT has no speaker markup; the common convention is a "Name: " prefix. */
export function toSrt(cues: Cue[]): string {
  return cues
    .map((c, i) => {
      const text = c.speaker ? `${c.speaker}: ${c.text}` : c.text;
      return `${i + 1}\n${timestamp(c.start, ",")} --> ${timestamp(c.end, ",")}\n${text}\n`;
    })
    .join("\n");
}

/** WebVTT marks speakers with voice spans: `<v speaker_0>text`. */
export function toVtt(cues: Cue[]): string {
  const body = cues
    .map((c) => {
      const text = c.speaker ? `<v ${c.speaker}>${c.text}` : c.text;
      return `${timestamp(c.start, ".")} --> ${timestamp(c.end, ".")}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

/**
 * Words with sound events inserted where they happen, as "(laughter)", so subtitles and
 * plain text show them. Events belong to no speaker.
 */
export function withEvents<T extends TimedWord>(
  words: readonly T[],
  events: readonly { type: string; start: number; end: number }[],
): TimedWord[] {
  const out: TimedWord[] = [...words];
  for (const e of events) {
    const marker: TimedWord = { word: ` (${e.type})`, start: e.start, end: e.end };
    const at = out.findIndex((w) => w.start > e.start);
    out.splice(at < 0 ? out.length : at, 0, marker);
  }
  return out;
}

export const joinText = (words: readonly TimedWord[]) =>
  words
    .map((w) => w.word.trim())
    .filter(Boolean)
    .join(" ");

/** Plain text with one "speaker_0: …" line per speaker turn. */
export function toSpeakerText(words: TimedWord[]): string {
  const lines: { speaker: string; words: string[] }[] = [];
  for (const w of words) {
    const word = w.word.trim();
    if (!word) continue;
    const speaker = w.speaker ?? "";
    const last = lines.at(-1);
    if (last && last.speaker === speaker) last.words.push(word);
    else lines.push({ speaker, words: [word] });
  }
  return lines
    .map((l) => (l.speaker ? `${l.speaker}: ${l.words.join(" ")}` : l.words.join(" ")))
    .join("\n");
}

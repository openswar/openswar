// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  type Cue,
  cueAt,
  editText,
  formatTime,
  fromVerbose,
  insertAfter,
  mergeNext,
  moveTo,
  parseTime,
  peaks,
  problems,
  reflow,
  renameSpeaker,
  setSpeaker,
  setTiming,
  shiftAll,
  speakersOf,
  split,
  toVerbose,
  wordAt,
  wrapLines,
} from "../src/lib/transcript";

const verbose = {
  text: "Hello there. How are you today?",
  language: "en",
  duration: 4,
  words: [
    { word: " Hello", start: 0, end: 0.4 },
    { word: " there.", start: 0.4, end: 1 },
    { word: " How", start: 1.5, end: 1.8 },
    { word: " are", start: 1.8, end: 2 },
    { word: " you", start: 2, end: 2.3 },
    { word: " today?", start: 2.3, end: 3 },
  ],
  segments: [
    { id: 0, start: 0, end: 1, text: " Hello there." },
    { id: 1, start: 1.5, end: 3, text: " How are you today?" },
  ],
};

const strip = (cues: Cue[]) => cues.map(({ id: _id, ...rest }) => rest);

describe("fromVerbose", () => {
  it("gives each segment its words", () => {
    const cues = fromVerbose(verbose);
    expect(cues).toHaveLength(2);
    expect(cues[0]?.words.map((w) => w.text)).toEqual(["Hello", "there."]);
    expect(cues[1]?.words[0]).toEqual({ text: "How", start: 1.5, end: 1.8 });
  });

  it("estimates word timings when the transcript has none", () => {
    const cues = fromVerbose({ ...verbose, words: [] });
    const words = cues[1]?.words ?? [];
    expect(words).toHaveLength(4);
    expect(words[0]?.start).toBe(1.5);
    expect(words.at(-1)?.end).toBe(3);
  });
});

describe("speakers", () => {
  const dialogue = {
    ...verbose,
    segments: [
      { id: 0, start: 0, end: 1, text: " Hello there.", speaker: "speaker_0" },
      { id: 1, start: 1.5, end: 3, text: " How are you today?", speaker: "speaker_1" },
    ],
  };

  it("names speakers from the API labels", () => {
    const cues = fromVerbose(dialogue, (i) => `S${i + 1}`);
    expect(cues.map((c) => c.speaker)).toEqual(["S1", "S2"]);
    expect(speakersOf(cues)).toEqual(["S1", "S2"]);
  });

  it("renames, merges and reassigns", () => {
    const cues = fromVerbose(dialogue);
    const renamed = renameSpeaker(cues, "Speaker 2", "Asha");
    expect(renamed.map((c) => c.speaker)).toEqual(["Speaker 1", "Asha"]);
    expect(speakersOf(renameSpeaker(renamed, "Asha", "Speaker 1"))).toEqual(["Speaker 1"]);
    const id = cues[0]?.id ?? "";
    expect(setSpeaker(cues, id, "Asha")[0]?.speaker).toBe("Asha");
    expect(renameSpeaker(cues, "Speaker 1", "  ")).toBe(cues);
  });

  it("keeps speakers through split and reflow, never mixing two in one cue", () => {
    const cues = fromVerbose(dialogue);
    const id = cues[1]?.id ?? "";
    expect(split(cues, id, 2).map((c) => c.speaker)).toEqual([
      "Speaker 1",
      "Speaker 2",
      "Speaker 2",
    ]);
    const flowed = reflow(cues, { maxLineChars: 42, maxDuration: 30 });
    expect(flowed.map((c) => [c.speaker, c.text])).toEqual([
      ["Speaker 1", "Hello there."],
      ["Speaker 2", "How are you today?"],
    ]);
  });
});

describe("toVerbose", () => {
  it("round-trips through fromVerbose, keeping edits and speakers", () => {
    const cues = renameSpeaker(
      fromVerbose({
        ...verbose,
        segments: verbose.segments.map((s, i) => ({ ...s, speaker: `speaker_${i}` })),
      }),
      "Speaker 2",
      "Asha",
    );
    const edited = editText(cues, cues[0]?.id ?? "", "Hello friend.");
    const saved = toVerbose(edited, {
      language: "en",
      duration: 4,
      events: [{ type: "laughter", start: 1, end: 1.4 }],
    });
    expect(saved.text).toBe("Hello friend. How are you today?");
    expect(saved.segments[1]).toMatchObject({ speaker: "Asha", text: "How are you today?" });
    expect(saved.audio_events).toHaveLength(1);
    expect(strip(fromVerbose(saved))).toEqual(strip(edited));
  });
});

describe("editing", () => {
  it("keeps word timings when the word count is unchanged", () => {
    const cues = editText(fromVerbose(verbose), fromVerbose(verbose)[0]?.id ?? "", "x");
    expect(cues).toHaveLength(2);
    const base = fromVerbose(verbose);
    const fixed = editText(base, base[1]?.id ?? "", "How are you, today?");
    expect(fixed[1]?.words.map((w) => [w.text, w.start])).toEqual([
      ["How", 1.5],
      ["are", 1.8],
      ["you,", 2],
      ["today?", 2.3],
    ]);
    const longer = editText(base, base[1]?.id ?? "", "How are all of you today?");
    expect(longer[1]?.words).toHaveLength(6);
    expect(longer[1]?.words[0]?.start).toBe(1.5);
    expect(longer[1]?.words.at(-1)?.end).toBe(3);
  });

  it("splits at a word and merges back", () => {
    const base = fromVerbose(verbose);
    const id = base[1]?.id ?? "";
    const parts = split(base, id, 2);
    expect(strip(parts).map((c) => [c.text, c.start, c.end])).toEqual([
      ["Hello there.", 0, 1],
      ["How are", 1.5, 2],
      ["you today?", 2, 3],
    ]);
    const merged = mergeNext(parts, id);
    expect(strip(merged)).toEqual(strip(base));
    expect(split(base, id, 0)).toBe(base);
  });

  it("clamps timing to neighbours and keeps a minimum length", () => {
    const base = fromVerbose(verbose);
    const id = base[1]?.id ?? "";
    const moved = setTiming(base, id, 0.5, 10, 4);
    expect([moved[1]?.start, moved[1]?.end]).toEqual([1, 4]);
    // Words scale with the cue.
    expect(moved[1]?.words[0]?.start).toBe(1);
    expect(moved[1]?.words.at(-1)?.end).toBe(4);
    const tiny = setTiming(base, id, 2, 2, 4);
    expect((tiny[1]?.end ?? 0) - (tiny[1]?.start ?? 0)).toBeCloseTo(0.2);
  });

  it("moves a cue keeping its length, stopping at neighbours", () => {
    const base = fromVerbose(verbose);
    const id = base[1]?.id ?? "";
    const left = moveTo(base, id, -5, 4);
    expect([left[1]?.start, left[1]?.end]).toEqual([1, 2.5]);
    expect(left[1]?.words[0]?.start).toBe(1);
    const right = moveTo(base, id, 3, 4);
    expect([right[1]?.start, right[1]?.end]).toEqual([2.5, 4]);
  });

  it("shifts everything and inserts into gaps", () => {
    const base = fromVerbose(verbose);
    const later = shiftAll(base, 0.5);
    expect([later[0]?.start, later[1]?.end]).toEqual([0.5, 3.5]);
    expect(shiftAll(base, -1.2).map((c) => c.start)).toEqual([0.3]);
    const inserted = insertAfter(base, base[0]?.id ?? null, 4);
    expect(inserted).toHaveLength(3);
    expect([inserted[1]?.start, inserted[1]?.end]).toEqual([1, 1.5]);
    expect(problems(inserted).get(inserted[1]?.id ?? "")).toBe("empty");
  });
});

describe("subtitles", () => {
  it("reflows into sentence-sized cues within limits", () => {
    const words = Array.from({ length: 30 }, (_, i) => ({
      word: i === 9 ? "end." : `word${i}`,
      start: i * 0.3,
      end: i * 0.3 + 0.25,
    }));
    const long = fromVerbose({
      text: "",
      language: "en",
      duration: 10,
      words,
      segments: [{ id: 0, start: 0, end: 9, text: words.map((w) => w.word).join(" ") }],
    });
    const cues = reflow(long, { maxLineChars: 42, maxDuration: 6 });
    expect(cues[0]?.text.endsWith("end.")).toBe(true);
    for (const c of cues) {
      expect(c.text.length).toBeLessThanOrEqual(84);
      expect(c.end - c.start).toBeLessThanOrEqual(6);
    }
    expect(cues.flatMap((c) => c.words)).toHaveLength(30);
  });

  it("breaks an overflowing sentence at its last comma, not before the final word", () => {
    const text =
      "Next quarter, we will focus on the mobile app and on making the dictation feature faster.";
    const words = text.split(" ").map((word, i) => ({ word, start: i * 0.3, end: i * 0.3 + 0.25 }));
    const cues = reflow(
      fromVerbose({
        text,
        language: "en",
        duration: 10,
        words,
        segments: [{ id: 0, start: 0, end: 6, text }],
      }),
      { maxLineChars: 42, maxDuration: 6 },
    );
    expect(cues.map((c) => c.text)).toEqual([
      "Next quarter,",
      "we will focus on the mobile app and on making the dictation feature faster.",
    ]);
  });

  it("wraps into two balanced lines", () => {
    expect(wrapLines("short", 42)).toEqual(["short"]);
    const lines = wrapLines("The quick brown fox jumps over the lazy dog near the bank", 42);
    expect(lines).toHaveLength(2);
    expect(Math.abs((lines[0]?.length ?? 0) - (lines[1]?.length ?? 0))).toBeLessThan(10);
  });

  it("finds the playing cue and word", () => {
    const cues = fromVerbose(verbose);
    expect(cueAt(cues, 0.5)).toBe(0);
    expect(cueAt(cues, 1.2)).toBe(-1);
    expect(cueAt(cues, 2.5)).toBe(1);
    expect(wordAt(cues[1] as Cue, 2.1)).toBe(2);
  });
});

describe("times and peaks", () => {
  it("formats and parses timecodes", () => {
    expect(formatTime(65.25)).toBe("1:05.250");
    expect(formatTime(3725.5)).toBe("1:02:05.500");
    expect(parseTime("65.2")).toBe(65.2);
    expect(parseTime("1:05.25")).toBe(65.25);
    expect(parseTime("00:01:05,250")).toBe(65.25);
    expect(parseTime("1:00:05")).toBe(3605);
    expect(parseTime(formatTime(3725.5))).toBe(3725.5);
    expect(parseTime("1:75")).toBeNull();
    expect(parseTime("abc")).toBeNull();
  });

  it("computes peaks per bucket", () => {
    const samples = new Float32Array([0, 0.5, -0.9, 0.1, 0, 0, 0.2, -0.3]);
    expect(Array.from(peaks(samples, 4)).map((v) => Math.round(v * 10) / 10)).toEqual([
      0.5, 0.9, 0, 0.3,
    ]);
  });
});

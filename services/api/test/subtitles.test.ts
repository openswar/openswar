// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { buildCues, toSrt, toVtt } from "../src/lib/subtitles.js";

const words = (text: string, start = 0, step = 0.3) =>
  text
    .split(" ")
    .map((word, i) => ({ word, start: start + i * step, end: start + i * step + 0.25 }));

describe("buildCues", () => {
  it("breaks overflowing cues at the last clause boundary, not mid-clause", () => {
    const cues = buildCues(
      words(
        "OpenSwar is an open source voice platform, it turns speech into text and text into speech.",
      ),
      { maxChars: 84, maxDuration: 60, maxGap: 1 },
    );
    expect(cues.map((c) => c.text)).toEqual([
      "OpenSwar is an open source voice platform,",
      "it turns speech into text and text into speech.",
    ]);
  });

  it("starts a new cue after a pause or when the duration limit is reached", () => {
    const pause = buildCues([...words("Hello there.", 0), ...words("New thought", 5)]);
    expect(pause.map((c) => c.text)).toEqual(["Hello there.", "New thought"]);
    const long = buildCues(words("a b c d e f g h", 0, 1), {
      maxChars: 100,
      maxDuration: 3,
      maxGap: 2,
    });
    expect(long.length).toBeGreaterThan(1);
    for (const c of long) expect(c.end - c.start).toBeLessThanOrEqual(3.3);
  });

  it("ignores blank words and handles empty input", () => {
    expect(buildCues([])).toEqual([]);
    expect(buildCues([{ word: " ", start: 0, end: 1 }])).toEqual([]);
  });
});

describe("formats", () => {
  const cues = [{ start: 3661.5, end: 3662.25, text: "Hi" }];
  it("formats SRT and VTT timestamps", () => {
    expect(toSrt(cues)).toBe("1\n01:01:01,500 --> 01:01:02,250\nHi\n");
    expect(toVtt(cues)).toBe("WEBVTT\n\n01:01:01.500 --> 01:01:02.250\nHi\n");
  });
});

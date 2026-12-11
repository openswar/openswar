// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { align, similarity } from "../src/lib/alignment.js";

const w = (word: string, start: number, end: number) => ({ word, start, end });

describe("align", () => {
  it("maps exact matches and builds character timings", () => {
    const out = align("Hello world.", [w(" Hello", 0.1, 0.5), w(" world.", 0.6, 1.0)], 1.2);
    expect(out.words).toEqual([
      { text: "Hello", start: 0.1, end: 0.5, loss: 0 },
      { text: "world.", start: 0.6, end: 1.0, loss: 0 },
    ]);
    expect(out.loss).toBe(0);
    expect(out.characters.map((c) => c.text).join("")).toBe("Hello world.");
    expect(out.characters[0]).toEqual({ text: "H", start: 0.1, end: 0.18 });
    expect(out.characters[5]).toEqual({ text: " ", start: 0.5, end: 0.6 });
  });

  it("joins words the recognizer split and tolerates misspellings", () => {
    const out = align(
      "Call 9876543210 now, Kokoro.",
      [
        w("Call", 0, 0.3),
        w("98", 0.3, 0.6),
        w(",765", 0.6, 0.9),
        w("-43,210", 0.9, 1.5),
        w("now,", 1.5, 1.8),
        w("Cocoro.", 1.9, 2.4),
      ],
      2.5,
    );
    expect(out.words.map((x) => [x.text, x.start, x.end])).toEqual([
      ["Call", 0, 0.3],
      ["9876543210", 0.3, 1.5],
      ["now,", 1.5, 1.8],
      ["Kokoro.", 1.9, 2.4],
    ]);
    expect(out.words[3]?.loss).toBeGreaterThan(0);
  });

  it("interpolates words that were not heard", () => {
    const out = align("one two three four", [w("one", 0, 0.5), w("four", 2.5, 3)], 3);
    expect(out.words.map((x) => [x.text, x.start, x.end, x.loss])).toEqual([
      ["one", 0, 0.5, 0],
      ["two", 0.5, 1.25, 1],
      ["three", 1.25, 2.5, 1],
      ["four", 2.5, 3, 0],
    ]);
  });

  it("ignores extra recognized words and handles empty input", () => {
    const out = align(
      "good morning",
      [w("uh", 0, 0.2), w("good", 0.3, 0.6), w("morning", 0.7, 1.1)],
      1.2,
    );
    expect(out.words.map((x) => x.start)).toEqual([0.3, 0.7]);
    expect(align("hello", [], 2).words).toEqual([{ text: "hello", start: 0, end: 2, loss: 1 }]);
  });

  it("scores similarity", () => {
    expect(similarity("kokoro", "kokoro")).toBe(1);
    expect(similarity("kokoro", "cocoro")).toBeCloseTo(2 / 3);
  });
});

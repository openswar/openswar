// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { applyPronunciation, PlsError, parsePls, toPls } from "../src/lib/pronunciation.js";

describe("applyPronunciation", () => {
  it("leaves text alone without rules", () => {
    expect(applyPronunciation("Hello", [])).toEqual({ text: "Hello", segments: null, matches: 0 });
  });

  it("applies aliases on whole words, case-insensitively by default", () => {
    const out = applyPronunciation("SQL and sql, not SQLite.", [
      { grapheme: "sql", alias: "sequel" },
    ]);
    expect(out).toEqual({ text: "sequel and sequel, not SQLite.", segments: null, matches: 2 });
  });

  it("respects case_sensitive", () => {
    const out = applyPronunciation("US us", [
      { grapheme: "US", alias: "United States", case_sensitive: true },
    ]);
    expect(out.text).toBe("United States us");
  });

  it("emits phoneme segments, merging plain text", () => {
    const out = applyPronunciation("Say tomato twice: tomato.", [
      { grapheme: "tomato", phoneme: "təˈmɑːtoʊ" },
    ]);
    expect(out.matches).toBe(2);
    expect(out.text).toBe("Say tomato twice: tomato.");
    expect(out.segments).toEqual([
      { text: "Say ", phonemes: "" },
      { text: "tomato", phonemes: "təˈmɑːtoʊ" },
      { text: " twice: ", phonemes: "" },
      { text: "tomato", phonemes: "təˈmɑːtoʊ" },
      { text: ".", phonemes: "" },
    ]);
  });

  it("gives earlier rules precedence and matches non-Latin scripts", () => {
    const out = applyPronunciation("नमस्ते Swar", [
      { grapheme: "Swar", alias: "Svar" },
      { grapheme: "swar", alias: "ignored" },
      { grapheme: "नमस्ते", alias: "namaste" },
    ]);
    expect(out.text).toBe("namaste Svar");
  });

  it("matches symbols without word boundaries", () => {
    expect(applyPronunciation("5km+", [{ grapheme: "+", alias: " plus" }]).text).toBe("5km plus");
  });
});

describe("PLS", () => {
  const pls = `<?xml version="1.0"?>
<lexicon version="1.0" xmlns="http://www.w3.org/2005/01/pronunciation-lexicon" alphabet="ipa" xml:lang="en-GB">
  <!-- comment -->
  <lexeme><grapheme>tomato</grapheme><grapheme>Tomato</grapheme><phoneme>təˈmɑːtəʊ</phoneme></lexeme>
  <lexeme><grapheme>W3C</grapheme><alias>World Wide Web Consortium</alias></lexeme>
  <lexeme><grapheme>AT&amp;T</grapheme><phoneme alphabet="x-sampa">eI ti: @n ti:</phoneme></lexeme>
  <lexeme><grapheme>GIF</grapheme><phoneme alphabet="x-sampa">dZIf</phoneme><alias>jif</alias></lexeme>
</lexicon>`;

  it("parses graphemes, IPA phonemes and aliases, skipping other alphabets", () => {
    const parsed = parsePls(pls);
    expect(parsed.language).toBe("en-GB");
    expect(parsed.skipped).toBe(1);
    expect(parsed.rules).toEqual([
      { grapheme: "tomato", phoneme: "təˈmɑːtəʊ" },
      { grapheme: "Tomato", phoneme: "təˈmɑːtəʊ" },
      { grapheme: "W3C", alias: "World Wide Web Consortium" },
      { grapheme: "GIF", alias: "jif" },
    ]);
  });

  it("round-trips through toPls", () => {
    const rules = [
      { grapheme: "AT&T", alias: "A T and T" },
      { grapheme: "tomato", phoneme: "təˈmɑːtəʊ" },
    ];
    expect(parsePls(toPls(rules, "en-US"))).toEqual({ language: "en-US", rules, skipped: 0 });
  });

  it("rejects non-PLS input and oversized lexicons", () => {
    expect(() => parsePls("<html></html>")).toThrow(PlsError);
    expect(() => parsePls(pls, 2)).toThrow(/at most 2/);
  });
});

describe("parsePls on hostile input", () => {
  // Each pattern made the old regex parser rescan to the end once per opener (seconds
  // per request near the size cap). A linear parser handles 2 MB in milliseconds.
  const SIZE = 1_990_000;
  const fill = (unit: string, prefix = "") => prefix + unit.repeat(Math.floor(SIZE / unit.length));
  const cases: [string, string][] = [
    ["unclosed comments", fill("<!--")],
    ["unclosed lexemes", fill("<lexeme>", "<lexicon>")],
    ["near-miss closing tags", fill("</lexeme ", "<lexicon><lexeme>")],
    ["unterminated root tags", fill("<lexicon ")],
    ["unterminated attributes", `<lexicon${fill(" alphabet='")}>`],
  ];
  for (const [name, xml] of cases) {
    it(`stays fast with ${name}`, () => {
      const started = performance.now();
      try {
        parsePls(xml);
      } catch {
        // Rejecting the document is fine; taking long is not.
      }
      expect(performance.now() - started).toBeLessThan(500);
    });
  }
});

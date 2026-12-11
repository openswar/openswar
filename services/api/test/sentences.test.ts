// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { MAX_SENTENCE_CHARS, SentenceBuffer } from "../src/lib/sentences.js";

describe("SentenceBuffer", () => {
  it("emits sentences as soon as they end, keeping the remainder", () => {
    const b = new SentenceBuffer();
    expect(b.push("Hello the")).toEqual([]);
    expect(b.push("re. How are")).toEqual(["Hello there."]);
    expect(b.push(" you? Fine! And")).toEqual(["How are you?", "Fine!"]);
    expect(b.flush()).toBe("And");
    expect(b.flush()).toBeNull();
  });

  it("waits for whitespace after punctuation (decimals, URLs, token boundaries)", () => {
    const b = new SentenceBuffer();
    expect(b.push("Pi is 3.")).toEqual([]);
    expect(b.push("14 roughly. Next")).toEqual(["Pi is 3.14 roughly."]);
  });

  it("does not split after common abbreviations", () => {
    const b = new SentenceBuffer();
    expect(b.push("Ask Dr. Rao about it. Then")).toEqual(["Ask Dr. Rao about it."]);
  });

  it("handles closing quotes, newlines and non-Latin terminators", () => {
    const b = new SentenceBuffer();
    expect(b.push('She said "go." Then\nNext line\n')).toEqual([
      'She said "go."',
      "Then",
      "Next line",
    ]);
    expect(b.push("नमस्ते। आप कैसे हैं? 你好。 ")).toEqual(["नमस्ते।", "आप कैसे हैं?", "你好。"]);
  });

  it("cuts very long unpunctuated text at a word break", () => {
    const b = new SentenceBuffer();
    const out = b.push("word ".repeat(200));
    expect(out.length).toBeGreaterThan(0);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS);
    expect(out.join(" ").split(" ").length + (b.flush()?.split(" ").length ?? 0)).toBe(200);
  });
});

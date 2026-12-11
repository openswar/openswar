// SPDX-License-Identifier: AGPL-3.0-or-later
// Splits incrementally arriving text (e.g. LLM tokens) into speakable sentences.

/** Sentence end: terminal punctuation (Latin, CJK, Arabic, Devanagari danda), optional
 * closing quotes/brackets, then whitespace. Newlines also end a sentence. */
const BOUNDARY = /[.!?…。！？؟।॥]+["'”’)\]]*\s+|\n+/g;
const ABBREVIATIONS = new Set([
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "prof.",
  "sr.",
  "jr.",
  "st.",
  "vs.",
  "etc.",
  "e.g.",
  "i.e.",
  "no.",
  "fig.",
  "approx.",
  "inc.",
  "ltd.",
  "co.",
]);
/** Text without a boundary is cut at a word break past this length to bound latency. */
export const MAX_SENTENCE_CHARS = 400;

export class SentenceBuffer {
  private buffer = "";

  /** Appends text and returns every sentence that is now complete. */
  push(text: string): string[] {
    this.buffer += text;
    const out: string[] = [];
    let start = 0;
    for (const match of this.buffer.matchAll(BOUNDARY)) {
      const end = match.index + match[0].length;
      const sentence = this.buffer.slice(start, end);
      const lastWord = sentence.trimEnd().split(/\s+/).at(-1)?.toLowerCase() ?? "";
      if (ABBREVIATIONS.has(lastWord) && !match[0].includes("\n")) continue;
      if (sentence.trim()) out.push(sentence.trim());
      start = end;
    }
    this.buffer = this.buffer.slice(start);
    while (this.buffer.length > MAX_SENTENCE_CHARS) {
      const cut = this.buffer.lastIndexOf(" ", MAX_SENTENCE_CHARS);
      const at = cut > 0 ? cut : MAX_SENTENCE_CHARS;
      const piece = this.buffer.slice(0, at).trim();
      if (piece) out.push(piece);
      this.buffer = this.buffer.slice(at);
    }
    return out;
  }

  /** Returns and clears whatever is buffered (for text.flush / session.close). */
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest || null;
  }

  get pending(): number {
    return this.buffer.length;
  }
}

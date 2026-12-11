// SPDX-License-Identifier: AGPL-3.0-or-later
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  chunk,
  decodeEntities,
  fromDocx,
  fromEpub,
  fromHtml,
  fromMarkdown,
  fromText,
  unzip,
} from "../src/lib/reader/import";
import { addBookmark, newDoc, progress, titleFrom } from "../src/lib/reader/library";
import { clock, wordAt, wordIndexAt, wordTimings } from "../src/lib/reader/timing";

/** A minimal ZIP writer (stored or deflated entries) for import tests. */
function zip(files: Record<string, string>, deflate = true): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(content);
    const data = deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, deflate ? 8 : 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const entry = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, deflate ? 8 : 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    locals.push(local);
    central.push(entry);
    offset += local.length;
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const part of [...locals, ...central, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe("text import", () => {
  it("splits paragraphs on blank lines and joins soft wraps", () => {
    expect(fromText("One line\nwrapped here.\n\n\nSecond.\r\n\r\nThird")).toEqual([
      "One line wrapped here.",
      "Second.",
      "Third",
    ]);
  });

  it("chunks long paragraphs at sentence ends", () => {
    const sentence = "This is a sentence of moderate length. ";
    const parts = chunk(sentence.repeat(10).trim(), 100);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(100);
      expect(p.endsWith(".")).toBe(true);
    }
    expect(parts.join(" ")).toBe(sentence.repeat(10).trim());
  });

  it("cuts a sentence with no punctuation at spaces", () => {
    const parts = chunk("word ".repeat(100).trim(), 50);
    expect(parts.every((p) => p.length <= 50 && !p.startsWith(" "))).toBe(true);
    expect(parts.join(" ").split(" ")).toHaveLength(100);
  });

  it("splits Hindi at the danda", () => {
    const parts = chunk("यह पहला वाक्य है। यह दूसरा वाक्य है।", 20);
    expect(parts).toEqual(["यह पहला वाक्य है।", "यह दूसरा वाक्य है।"]);
  });

  it("strips Markdown that should not be read aloud", () => {
    const md = [
      "# Getting started",
      "",
      "Read the **docs** at [the site](https://example.com) and run `swar`.",
      "",
      "```sh",
      "rm -rf /",
      "```",
      "",
      "- first item",
      "- second item",
      "",
      "![logo](logo.png)",
    ].join("\n");
    expect(fromMarkdown(md)).toEqual([
      "Getting started.",
      "Read the docs at the site and run swar.",
      "first item",
      "second item",
    ]);
  });

  it("reads HTML block elements and skips scripts and navigation", () => {
    const html = `<html><head><title>x</title></head><body>
      <nav>Home | About</nav><h1>Title &amp; more</h1>
      <p>First <b>para</b>graph&nbsp;here.</p><script>alert(1)</script>
      <div>Second&#8217;s line<br>continues</div></body></html>`;
    expect(fromHtml(html)).toEqual([
      "Title & more",
      "First paragraph here.",
      "Second’s line continues",
    ]);
  });

  it("decodes numeric and named entities", () => {
    expect(decodeEntities("&#x939;&#2367; &lt;b&gt; &unknown;")).toBe("हि <b> &unknown;");
  });
});

describe("archives", () => {
  it("reads stored and deflated ZIP entries", async () => {
    for (const deflate of [true, false]) {
      const files = await unzip(zip({ "a.txt": "alpha", "b/c.txt": "gamma".repeat(50) }, deflate));
      expect(new TextDecoder().decode(files.get("a.txt"))).toBe("alpha");
      expect(new TextDecoder().decode(files.get("b/c.txt"))).toBe("gamma".repeat(50));
    }
  });

  it("filters entries and rejects non-ZIP data", async () => {
    const files = await unzip(zip({ "a.txt": "a", "b.xml": "b" }), (n) => n.endsWith(".xml"));
    expect([...files.keys()]).toEqual(["b.xml"]);
    await expect(
      unzip(new TextEncoder().encode("plain text, not a zip at all........")),
    ).rejects.toThrow("not a ZIP");
  });

  it("imports DOCX paragraphs", async () => {
    const xml = `<?xml version="1.0"?><w:document><w:body>
      <w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world</w:t></w:r></w:p>
      <w:p></w:p>
      <w:p><w:r><w:t>Tea</w:t><w:tab/><w:t>&amp; cake</w:t></w:r></w:p>
      </w:body></w:document>`;
    expect(await fromDocx(zip({ "word/document.xml": xml }))).toEqual([
      "Hello world",
      "Tea & cake",
    ]);
  });

  it("imports EPUB chapters in spine order", async () => {
    const book = zip({
      "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
      "OEBPS/content.opf": `<package><metadata><dc:title>My &amp; Book</dc:title></metadata>
        <manifest><item id="c1" href="ch1.xhtml"/><item id="c2" href="text/ch%202.xhtml"/></manifest>
        <spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>`,
      "OEBPS/ch1.xhtml": "<html><body><p>Chapter one.</p></body></html>",
      "OEBPS/text/ch 2.xhtml": "<html><body><h1>Two</h1><p>Chapter two.</p></body></html>",
    });
    expect(await fromEpub(book)).toEqual({
      title: "My & Book",
      paragraphs: ["Two", "Chapter two.", "Chapter one."],
    });
  });
});

describe("word timings", () => {
  const timeline = (text: string) => ({
    characters: [...text],
    character_start_times_seconds: [...text].map((_, i) => i * 0.1),
    character_end_times_seconds: [...text].map((_, i) => i * 0.1 + 0.1),
  });

  it("times words from the character alignment", () => {
    const words = wordTimings("Hi  there", timeline("Hi  there"), 1);
    expect(words.map((w) => [w.from, w.to])).toEqual([
      [0, 2],
      [4, 9],
    ]);
    expect(words[0]?.start).toBeCloseTo(0);
    expect(words[0]?.end).toBeCloseTo(0.2);
    expect(words[1]?.start).toBeCloseTo(0.4);
    expect(words[1]?.end).toBeCloseTo(0.9);
  });

  it("spreads words evenly when the alignment does not match", () => {
    const words = wordTimings("one two", timeline("different"), 2);
    expect(words.map((w) => [w.start, w.end])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it("finds the word being spoken", () => {
    const words = wordTimings("a b c", timeline("a b c"), 1);
    expect(wordAt(words, -1)).toBe(-1);
    expect(wordAt(words, 0)).toBe(0);
    expect(wordAt(words, 0.25)).toBe(1);
    expect(wordAt(words, 10)).toBe(2);
  });

  it("formats clock times", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(247)).toBe("4:07");
    expect(clock(3909)).toBe("1:05:09");
  });
});

describe("library", () => {
  it("titles pasted text from its first line", () => {
    expect(titleFrom("  Short title\nbody")).toBe("Short title");
    expect(titleFrom("word ".repeat(30)).endsWith("…")).toBe(true);
  });

  it("tracks bookmarks and progress", () => {
    let doc = newDoc("", ["a".repeat(30), "b".repeat(70)], 1);
    expect(doc.title).toBe("a".repeat(30));
    doc = addBookmark(doc, 1, 3.2, 2);
    doc = addBookmark(doc, 0, 1, 3);
    doc = addBookmark(doc, 1, 3.5, 4); // same spot: ignored
    expect(doc.bookmarks.map((b) => [b.paragraph, b.time])).toEqual([
      [0, 1],
      [1, 3.2],
    ]);
    expect(progress(doc)).toBe(0);
    expect(progress({ ...doc, position: { paragraph: 1, time: 0 } })).toBeCloseTo(0.3);
  });
});

describe("word under the pointer", () => {
  it("maps character offsets to word indexes", () => {
    const text = "one  two three";
    expect(wordIndexAt(text, 0)).toBe(0);
    expect(wordIndexAt(text, 2)).toBe(0);
    expect(wordIndexAt(text, 4)).toBe(1); // between words: the next one
    expect(wordIndexAt(text, 9)).toBe(2);
    expect(wordIndexAt(text, 99)).toBe(2);
  });
});

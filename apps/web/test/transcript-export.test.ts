// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { fromVerbose } from "../src/lib/transcript";
import {
  crc32,
  EXPORT_DEFAULTS,
  toDocx,
  toHtml,
  toJson,
  toSrt,
  toTxt,
  toVtt,
} from "../src/lib/transcript-export";

const cues = fromVerbose({
  text: "",
  language: "hi",
  duration: 70,
  segments: [
    { id: 0, start: 0, end: 2.5, text: "नमस्ते <दुनिया> & सब" },
    { id: 1, start: 65, end: 67.25, text: "Second line" },
  ],
});
const opts = { ...EXPORT_DEFAULTS, title: "Demo", language: "hi" };

describe("text formats", () => {
  it("writes TXT with and without timestamps", () => {
    expect(toTxt(cues, opts)).toBe("नमस्ते <दुनिया> & सब Second line\n");
    expect(toTxt(cues, { ...opts, timestamps: true })).toBe(
      "[0:00] नमस्ते <दुनिया> & सब\n[1:05] Second line\n",
    );
  });

  it("writes SRT and VTT", () => {
    expect(toSrt(cues, opts)).toBe(
      "1\n00:00:00,000 --> 00:00:02,500\nनमस्ते <दुनिया> & सब\n\n2\n00:01:05,000 --> 00:01:07,250\nSecond line\n",
    );
    expect(toVtt(cues, opts).startsWith("WEBVTT\n\n00:00:00.000 --> 00:00:02.500\n")).toBe(true);
  });

  it("escapes HTML and keeps words in JSON", () => {
    const html = toHtml(cues, { ...opts, timestamps: true });
    expect(html).toContain('<html lang="hi">');
    expect(html).toContain("नमस्ते &lt;दुनिया&gt; &amp; सब");
    expect(html).toContain('<time datetime="PT65.000S">1:05</time>');
    const json = JSON.parse(toJson(cues, opts));
    expect(json.segments[1]).toMatchObject({ start: 65, end: 67.25, text: "Second line" });
    expect(json.segments[1].words).toHaveLength(2);
  });
});

describe("speakers", () => {
  const dialogue = fromVerbose({
    text: "",
    language: "en",
    duration: 6,
    segments: [
      { id: 0, start: 0, end: 1, text: "Hi.", speaker: "speaker_0" },
      { id: 1, start: 1, end: 2, text: "Again.", speaker: "speaker_0" },
      { id: 2, start: 2, end: 4, text: "Hello.", speaker: "speaker_1" },
    ],
  });

  it("groups turns in documents and marks cues in subtitles", () => {
    expect(toTxt(dialogue, opts)).toBe("Speaker 1: Hi. Again.\n\nSpeaker 2: Hello.\n");
    expect(toSrt(dialogue, opts)).toContain("Speaker 2: Hello.");
    expect(toVtt(dialogue, opts)).toContain("<v Speaker 1>Hi.");
    expect(toHtml(dialogue, opts)).toContain("<p><b>Speaker 2</b> Hello.</p>");
    expect(JSON.parse(toJson(dialogue, opts)).segments[2].speaker).toBe("Speaker 2");
  });
});

describe("docx", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("packages a WordprocessingML document", () => {
    const bytes = toDocx(cues, { ...opts, timestamps: true });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(3);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("word/document.xml");
    expect(text).toContain("नमस्ते &lt;दुनिया&gt; &amp; सब");
    expect(text).toContain('<w:lang w:val="hi"/>');
  });
});

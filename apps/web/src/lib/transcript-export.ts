// SPDX-License-Identifier: AGPL-3.0-or-later
// Transcript exports: TXT, SRT, VTT, HTML, JSON and DOCX, all generated in the browser.
// (PDF uses the browser's print-to-PDF with the editor's print layout, which renders every
// script correctly without bundling fonts.)
import { stamp } from "./subtitles";
import { type Cue, wrapLines } from "./transcript";

export interface ExportOptions {
  /** Prefix paragraphs with their start time (TXT, HTML, DOCX). */
  timestamps: boolean;
  /** Characters per subtitle line (SRT, VTT). */
  maxLineChars: number;
  title: string;
  language?: string;
}

export const EXPORT_DEFAULTS: ExportOptions = {
  timestamps: false,
  maxLineChars: 42,
  title: "Transcript",
};

const spoken = (cues: Cue[]) => cues.filter((c) => c.text.trim());

/** h:mm:ss (or m:ss under an hour) for transcript paragraphs. */
export function hms(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Consecutive cues by the same speaker, as one paragraph each. */
export interface Turn {
  speaker: string;
  start: number;
  text: string;
}

export function turns(cues: Cue[]): Turn[] {
  const out: Turn[] = [];
  for (const c of spoken(cues)) {
    const last = out.at(-1);
    if (last && last.speaker === c.speaker) last.text += ` ${c.text}`;
    else out.push({ speaker: c.speaker ?? "", start: c.start, text: c.text });
  }
  return out;
}

const diarized = (cues: Cue[]) => cues.some((c) => c.speaker);

export function toTxt(cues: Cue[], opts: ExportOptions): string {
  if (diarized(cues)) {
    const lines = turns(cues).map((p) => {
      const who = p.speaker ? `${p.speaker}: ` : "";
      return opts.timestamps ? `[${hms(p.start)}] ${who}${p.text}` : `${who}${p.text}`;
    });
    return `${lines.join("\n\n")}\n`;
  }
  const lines = spoken(cues).map((c) => (opts.timestamps ? `[${hms(c.start)}] ${c.text}` : c.text));
  return `${lines.join(opts.timestamps ? "\n" : " ")}\n`;
}

/** SRT has no speaker markup; the usual convention is a "Name: " prefix. */
export function toSrt(cues: Cue[], opts: ExportOptions): string {
  return spoken(cues)
    .map((c, i) => {
      const text = c.speaker ? `${c.speaker}: ${c.text}` : c.text;
      return `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${wrapLines(text, opts.maxLineChars).join("\n")}\n`;
    })
    .join("\n");
}

/** WebVTT voice spans: `<v Name>text`. */
export function toVtt(cues: Cue[], opts: ExportOptions): string {
  const body = spoken(cues)
    .map((c) => {
      const lines = wrapLines(c.text, opts.maxLineChars).join("\n");
      const voice = c.speaker ? `<v ${c.speaker.replace(/[<>&]/g, "")}>` : "";
      return `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${voice}${lines}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

export function toJson(cues: Cue[], opts: ExportOptions): string {
  return JSON.stringify(
    {
      title: opts.title,
      language: opts.language ?? null,
      text: spoken(cues)
        .map((c) => c.text)
        .join(" "),
      segments: spoken(cues).map((c, id) => ({
        id,
        start: c.start,
        end: c.end,
        text: c.text,
        ...(c.speaker ? { speaker: c.speaker } : {}),
        words: c.words.map((w) => ({ word: w.text, start: w.start, end: w.end })),
      })),
    },
    null,
    2,
  );
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toHtml(cues: Cue[], opts: ExportOptions): string {
  const blocks = diarized(cues) ? turns(cues) : spoken(cues);
  const paragraphs = blocks
    .map((c) => {
      const who = c.speaker ? `<b>${esc(c.speaker)}</b> ` : "";
      return opts.timestamps
        ? `<p><time datetime="PT${c.start.toFixed(3)}S">${hms(c.start)}</time> ${who}${esc(c.text)}</p>`
        : `<p>${who}${esc(c.text)}</p>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="${esc(opts.language ?? "en")}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<style>
body { font: 16px/1.6 system-ui, sans-serif; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; }
time { font: 12px ui-monospace, monospace; color: #666; margin-inline-end: .5rem; }
</style>
</head>
<body>
<h1>${esc(opts.title)}</h1>
${paragraphs}
</body>
</html>
`;
}

// --- DOCX: a minimal WordprocessingML package in a stored (uncompressed) ZIP. ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP archive with every entry stored (method 0); enough for OOXML. */
export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 1980-01-01 00:00, the earliest DOS date.
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = enc.encode(file.name);
    const crc = crc32(file.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, file.data.length, true);
    local.setUint32(22, file.data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    const header = new Uint8Array(local.buffer);
    chunks.push(header, name, file.data);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, dosTime, true);
    dir.setUint16(14, dosDate, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, file.data.length, true);
    dir.setUint32(24, file.data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += header.length + name.length + file.data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const xmlEsc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    // Control characters other than tab/newline are not allowed in XML 1.0.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

export function toDocx(cues: Cue[], opts: ExportOptions): Uint8Array {
  const lang = xmlEsc(opts.language ?? "en");
  const run = (text: string, props = "") =>
    `<w:r><w:rPr>${props}<w:lang w:val="${lang}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
  const blocks = diarized(cues) ? turns(cues) : spoken(cues);
  const paragraphs = blocks
    .map((c) => {
      const time = opts.timestamps
        ? run(`${hms(c.start)}  `, '<w:color w:val="666666"/><w:sz w:val="18"/>')
        : "";
      const who = c.speaker ? run(`${c.speaker}  `, "<w:b/>") : "";
      return `<w:p>${time}${who}${run(c.text)}</w:p>`;
    })
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:after="240"/></w:pPr>${run(opts.title, '<w:b/><w:sz w:val="32"/>')}</w:p>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const enc = new TextEncoder();
  return zip([
    { name: "[Content_Types].xml", data: enc.encode(types) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "word/document.xml", data: enc.encode(document) },
  ]);
}

export type ExportFormat = "txt" | "srt" | "vtt" | "html" | "json" | "docx";

export const FORMATS: Record<ExportFormat, { mime: string; label: string }> = {
  txt: { mime: "text/plain", label: "TXT" },
  srt: { mime: "application/x-subrip", label: "SRT" },
  vtt: { mime: "text/vtt", label: "VTT" },
  html: { mime: "text/html", label: "HTML" },
  json: { mime: "application/json", label: "JSON" },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    label: "DOCX",
  },
};

export function render(format: ExportFormat, cues: Cue[], opts: ExportOptions): BlobPart {
  switch (format) {
    case "txt":
      return toTxt(cues, opts);
    case "srt":
      return toSrt(cues, opts);
    case "vtt":
      return toVtt(cues, opts);
    case "html":
      return toHtml(cues, opts);
    case "json":
      return toJson(cues, opts);
    case "docx":
      return new Uint8Array(toDocx(cues, opts));
  }
}

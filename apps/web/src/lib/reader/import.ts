// SPDX-License-Identifier: AGPL-3.0-or-later
// Turns pasted text and imported files (TXT, Markdown, HTML, DOCX, EPUB) into paragraphs
// for the Reader. DOCX and EPUB are ZIP archives; they are unpacked with the browser's
// DecompressionStream, so no parsing library is bundled.

/** Paragraphs longer than this are split at sentence ends (one synthesis request each). */
export const MAX_PARAGRAPH = 1200;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n =
        code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Splits an over-long paragraph at sentence ends (or spaces) into readable chunks. */
export function chunk(paragraph: string, max = MAX_PARAGRAPH): string[] {
  if (paragraph.length <= max) return [paragraph];
  const sentences = paragraph.match(/[^.!?।…]+[.!?।…]+["')\]]*\s*|[^.!?।…]+$/g) ?? [paragraph];
  const out: string[] = [];
  let current = "";
  for (const s of sentences) {
    if (current && current.length + s.length > max) {
      out.push(current.trim());
      current = "";
    }
    if (s.length > max) {
      // A single huge "sentence": cut at the last space before the limit.
      let rest = s;
      while (rest.length > max) {
        const cut = rest.lastIndexOf(" ", max);
        const at = cut > max / 2 ? cut : max;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at);
      }
      current = rest;
    } else {
      current += s;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Plain text: paragraphs are separated by blank lines (single newlines are soft wraps). */
export function fromText(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map(clean)
    .filter(Boolean)
    .flatMap((p) => chunk(p));
}

/** Markdown: drops markup that should not be read aloud (links keep their text). */
export function fromMarkdown(md: string): string[] {
  const text = md
    .replace(/```[\s\S]*?```/g, "")
    .replace(/^ {0,3}(#{1,6})\s+(.*)$/gm, "\n$2.\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/^\s*[-*+]\s+/gm, "\n")
    .replace(/^\s*\d+[.)]\s+/gm, "\n")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*([-*_]\s*){3,}$/gm, "\n");
  return fromText(text).map((p) => p.replace(/\.\.$/, "."));
}

/** HTML/XHTML: block elements become paragraphs; scripts, styles and navigation are skipped. */
export function fromHtml(html: string): string[] {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const text = body
    .replace(/<(script|style|nav|header|footer|aside|noscript|svg)[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(p|div|h[1-6]|li|blockquote|section|article|tr|figcaption|pre)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return fromText(decodeEntities(text));
}

// --- ZIP (DOCX, EPUB) ---

/** Reads every entry of a ZIP archive whose name passes `want`. */
export async function unzip(
  data: Uint8Array,
  want: (name: string) => boolean = () => true,
): Promise<Map<string, Uint8Array>> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // The end-of-central-directory record is within the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a ZIP archive");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("corrupt ZIP directory");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(data.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = data.subarray(start, start + size);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, await inflate(raw));
    else throw new Error(`unsupported ZIP compression (${method})`);
  }
  return out;
}

async function inflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const text = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : "");

/** DOCX: one paragraph per <w:p>, from its <w:t> runs (tabs and breaks become spaces). */
export async function fromDocx(data: Uint8Array): Promise<string[]> {
  const files = await unzip(data, (n) => n === "word/document.xml");
  const xml = text(files.get("word/document.xml"));
  if (!xml) throw new Error("not a Word document");
  const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
  return paragraphs
    .map((p) =>
      decodeEntities(
        (p.match(/<w:t[^>]*>[^<]*<\/w:t>|<w:(tab|br)\/>/g) ?? [])
          .map((r) => (r.endsWith("</w:t>") ? r.replace(/<[^>]+>/g, "") : " "))
          .join(""),
      ),
    )
    .map(clean)
    .filter(Boolean)
    .flatMap((p) => chunk(p));
}

/** EPUB: chapters in reading (spine) order, each read as HTML. */
export async function fromEpub(
  data: Uint8Array,
): Promise<{ title: string | null; paragraphs: string[] }> {
  const files = await unzip(data, (n) => /\.(opf|x?html?|xml)$/i.test(n));
  const container = text(files.get("META-INF/container.xml"));
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1];
  const opf = opfPath ? text(files.get(opfPath)) : "";
  if (!opf) throw new Error("not an EPUB book");
  const dir = opfPath?.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map<string, string>();
  for (const item of opf.match(/<item\b[^>]*>/g) ?? []) {
    const id = /\bid="([^"]+)"/.exec(item)?.[1];
    const href = /\bhref="([^"]+)"/.exec(item)?.[1];
    if (id && href) manifest.set(id, dir + decodeURIComponent(href));
  }
  const spine = (opf.match(/<itemref\b[^>]*>/g) ?? [])
    .map((r) => /idref="([^"]+)"/.exec(r)?.[1])
    .flatMap((id) => (id && manifest.get(id) ? [manifest.get(id) as string] : []));
  const title = /<dc:title[^>]*>([^<]+)<\/dc:title>/.exec(opf)?.[1] ?? null;
  return {
    title: title ? decodeEntities(title).trim() : null,
    paragraphs: spine.flatMap((path) => fromHtml(text(files.get(path)))),
  };
}

export interface Imported {
  title: string;
  paragraphs: string[];
}

/** Imports a file by its extension. */
export async function importFile(file: File): Promise<Imported> {
  const name = file.name.replace(/\.[^.]+$/, "");
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  const bytes = () => file.arrayBuffer().then((b) => new Uint8Array(b));
  switch (ext) {
    case "docx":
      return { title: name, paragraphs: await fromDocx(await bytes()) };
    case "epub": {
      const book = await fromEpub(await bytes());
      return { title: book.title ?? name, paragraphs: book.paragraphs };
    }
    case "md":
    case "markdown":
      return { title: name, paragraphs: fromMarkdown(await file.text()) };
    case "html":
    case "htm":
    case "xhtml":
      return { title: name, paragraphs: fromHtml(await file.text()) };
    case "txt":
    case "text":
    case "":
      return { title: name, paragraphs: fromText(await file.text()) };
    default:
      throw new Error(`unsupported file type .${ext}`);
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Pronunciation dictionaries: applying rules to text, and W3C PLS import/export.
import type { PronunciationRule } from "../db/schema.js";

export type { PronunciationRule };

export interface Segment {
  text: string;
  /** IPA; empty for ordinary text. */
  phonemes: string;
}

export interface Applied {
  /** The text with every alias applied (what engines without phoneme support speak). */
  text: string;
  /** Present when at least one phoneme rule matched. */
  segments: Segment[] | null;
  /** Number of replacements made. */
  matches: number;
}

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const escapeChar = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** Regex source for one grapheme: case folded per character, bounded at word edges. */
function rulePattern(rule: PronunciationRule): string {
  const chars = [...rule.grapheme];
  const body = chars
    .map((c) => {
      if (rule.case_sensitive) return escapeChar(c);
      const lower = c.toLowerCase();
      const upper = c.toUpperCase();
      return lower === upper || lower.length !== 1 || upper.length !== 1
        ? escapeChar(c)
        : `[${escapeChar(lower)}${escapeChar(upper)}]`;
    })
    .join("");
  const start = WORD.test(chars[0] ?? "") ? "(?<![\\p{L}\\p{N}\\p{M}_])" : "";
  const end = WORD.test(chars.at(-1) ?? "") ? "(?![\\p{L}\\p{N}\\p{M}_])" : "";
  return `${start}${body}${end}`;
}

/**
 * Applies rules in order: at each position the first rule that matches wins, so earlier
 * dictionaries and earlier rules take precedence.
 */
export function applyPronunciation(input: string, rules: readonly PronunciationRule[]): Applied {
  const usable = rules.filter((r) => r.grapheme && (r.alias !== undefined || r.phoneme));
  if (usable.length === 0) return { text: input, segments: null, matches: 0 };
  const regex = new RegExp(usable.map((r) => `(${rulePattern(r)})`).join("|"), "gu");

  const segments: Segment[] = [];
  const push = (text: string, phonemes = "") => {
    const last = segments.at(-1);
    if (!phonemes && last && !last.phonemes) last.text += text;
    else if (text || phonemes) segments.push({ text, phonemes });
  };
  let at = 0;
  let matches = 0;
  for (const m of input.matchAll(regex)) {
    const rule = usable[m.slice(1).findIndex((g) => g !== undefined)];
    if (!rule || m.index === undefined) continue;
    push(input.slice(at, m.index));
    if (rule.phoneme) push(rule.alias ?? m[0], rule.phoneme);
    else push(rule.alias ?? m[0]);
    at = m.index + m[0].length;
    matches++;
  }
  push(input.slice(at));
  const text = segments.map((s) => s.text).join("");
  return { text, segments: segments.some((s) => s.phonemes) ? segments : null, matches };
}

// --- PLS (https://www.w3.org/TR/pronunciation-lexicon/) ---

export class PlsError extends Error {
  statusCode = 400;
}

export interface ParsedPls {
  language: string | null;
  rules: PronunciationRule[];
  /** Lexemes skipped because their phonemes use an alphabet other than IPA. */
  skipped: number;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(raw: string): string {
  const cdata = raw.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1] ?? "";
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code =
          name[1]?.toLowerCase() === "x"
            ? Number.parseInt(name.slice(2), 16)
            : Number(name.slice(1));
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function attr(tag: string, name: string): string | null {
  // Find `name=` followed by a quote, then the closing quote with indexOf: no backtracking.
  const opener = new RegExp(`\\s${name.replace(":", "\\:")}\\s*=\\s*(["'])`, "g");
  const m = opener.exec(tag);
  if (!m) return null;
  const quote = m[1] as string;
  const start = m.index + m[0].length;
  const end = tag.indexOf(quote, start);
  return end < 0 ? null : decode(tag.slice(start, end));
}

// Lexicons are uploaded by users, so every scan below moves forward through the text once.
// Lazy regexes such as /<!--[\s\S]*?-->/ rescan to the end for each unclosed opener, which
// let a few hundred kilobytes block the event loop for seconds.

function stripComments(xml: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = xml.indexOf("<!--", at);
    if (open < 0) return out + xml.slice(at);
    out += xml.slice(at, open);
    const close = xml.indexOf("-->", open + 4);
    if (close < 0) return out; // An unclosed comment runs to the end.
    at = close + 3;
  }
}

/** The next opening tag `<name ...>` at or after `from`, or null. */
function openTag(xml: string, name: string, from: number): { start: number; end: number } | null {
  let at = from;
  for (;;) {
    const start = xml.indexOf(`<${name}`, at);
    if (start < 0) return null;
    const next = xml[start + name.length + 1];
    if (next === ">" || (next !== undefined && /\s/.test(next))) {
      const end = xml.indexOf(">", start);
      return end < 0 ? null : { start, end: end + 1 };
    }
    at = start + 1;
  }
}

/** The next closing tag `</name>` (whitespace allowed before `>`) at or after `from`. */
function closeTag(xml: string, name: string, from: number): { start: number; end: number } | null {
  let at = from;
  for (;;) {
    const start = xml.indexOf(`</${name}`, at);
    if (start < 0) return null;
    let i = start + name.length + 2;
    while (i < xml.length && /\s/.test(xml[i] as string)) i++;
    if (xml[i] === ">") return { start, end: i + 1 };
    at = start + 1;
  }
}

function elements(xml: string, name: string): { tag: string; body: string }[] {
  const found: { tag: string; body: string }[] = [];
  let at = 0;
  for (;;) {
    const open = openTag(xml, name, at);
    if (!open) return found;
    const close = closeTag(xml, name, open.end);
    // No closing tag after this opener means none after any later opener either.
    if (!close) return found;
    found.push({ tag: xml.slice(open.start, open.end), body: xml.slice(open.end, close.start) });
    at = close.end;
  }
}

const isIpa = (alphabet: string | null) => !alphabet || alphabet.toLowerCase() === "ipa";

/** Reads a PLS lexicon: each grapheme of a lexeme becomes one rule. */
export function parsePls(xml: string, maxRules = 5000): ParsedPls {
  const clean = stripComments(xml);
  const root = openTag(clean, "lexicon", 0);
  if (!root) throw new PlsError("Not a PLS document: missing <lexicon>.");
  const rootTag = clean.slice(root.start, root.end);
  const alphabet = attr(rootTag, "alphabet");
  const rules: PronunciationRule[] = [];
  let skipped = 0;
  for (const lexeme of elements(clean, "lexeme")) {
    const graphemes = elements(lexeme.body, "grapheme")
      .map((g) => decode(g.body))
      .filter(Boolean);
    const alias = elements(lexeme.body, "alias").map((a) => decode(a.body))[0];
    const phonemeEl = elements(lexeme.body, "phoneme")[0];
    const phonemeAlphabet = phonemeEl ? (attr(phonemeEl.tag, "alphabet") ?? alphabet) : null;
    let phoneme = phonemeEl ? decode(phonemeEl.body) : undefined;
    if (phoneme && !isIpa(phonemeAlphabet)) {
      phoneme = undefined;
      if (alias === undefined) {
        skipped++;
        continue;
      }
    }
    if (alias === undefined && !phoneme) continue;
    for (const grapheme of graphemes) {
      rules.push({
        grapheme,
        ...(alias !== undefined ? { alias } : {}),
        ...(phoneme ? { phoneme } : {}),
      });
      if (rules.length > maxRules)
        throw new PlsError(`A dictionary holds at most ${maxRules} rules.`);
    }
  }
  return { language: attr(rootTag, "xml:lang"), rules, skipped };
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Writes rules as a PLS 1.0 lexicon (IPA). Case sensitivity has no PLS equivalent. */
export function toPls(rules: readonly PronunciationRule[], language: string | null): string {
  const lexemes = rules.map((r) => {
    const parts = [`<grapheme>${esc(r.grapheme)}</grapheme>`];
    if (r.phoneme) parts.push(`<phoneme>${esc(r.phoneme)}</phoneme>`);
    if (r.alias !== undefined) parts.push(`<alias>${esc(r.alias)}</alias>`);
    return `  <lexeme>\n    ${parts.join("\n    ")}\n  </lexeme>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<lexicon version="1.0" xmlns="http://www.w3.org/2005/01/pronunciation-lexicon" alphabet="ipa" xml:lang="${esc(language ?? "en-US")}">`,
    ...lexemes,
    "</lexicon>",
    "",
  ].join("\n");
}

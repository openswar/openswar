// SPDX-License-Identifier: AGPL-3.0-or-later
// Detects personal and financial identifiers in text (checksums where formats have them)
// and redacts them. Identifiers with a format are found with patterns; names and addresses
// come from the worker's entity model (GLiNER) when it has one.
import type { InferenceClient } from "../inference/client.js";

export const ENTITY_TYPES = [
  "email",
  "url",
  "upi",
  "credit_card",
  "aadhaar",
  "phone",
  "pan",
  "ifsc",
  "ip_address",
  "person",
  "address",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** Types found by the worker's model rather than by patterns. */
export const MODEL_ENTITY_TYPES: ReadonlySet<EntityType> = new Set(["person", "address"]);

export interface Entity {
  type: EntityType;
  text: string;
  /** Character offsets into the input, end exclusive. */
  start: number;
  end: number;
}

const digitsOf = (s: string) => s.replace(/\D/g, "");
// Speech recognizers often write "98765 43210" as "98,765, 43,210", so digit groups may be
// separated by spaces, hyphens or commas.
const SEP = "(?:[ -]|, ?)";

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

// Verhoeff (dihedral group D5), used by Aadhaar numbers.
const V_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const V_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeff(digits: string): boolean {
  let c = 0;
  const reversed = [...digits].reverse();
  for (let i = 0; i < reversed.length; i++) {
    c = V_D[c]?.[V_P[i % 8]?.[Number(reversed[i])] ?? 0] ?? 0;
  }
  return c === 0;
}

interface Rule {
  type: EntityType;
  pattern: RegExp;
  valid?: (match: string) => boolean;
}

// Order matters: when matches overlap, the earlier rule wins.
const RULES: Rule[] = [
  {
    type: "email",
    pattern: /(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g,
  },
  {
    // Spoken form as transcribed: "ravi at example dot com", "ravi at example.com".
    type: "email",
    pattern:
      /(?<![\w@.-])[\w.+-]+\s+at\s+[a-z0-9-]+(?:(?:\s+dot\s+|\s?\.\s?)[a-z0-9-]+)*(?:\s+dot\s+|\s?\.\s?|,\s?(?=com\b))(?:com|in|org|net|io|co|edu|gov|dev|ai|me|info)(?![\w@-]|\.\w)/gi,
  },
  { type: "url", pattern: /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g },
  { type: "upi", pattern: /(?<![\w.-])[\w.-]{2,256}@[A-Za-z]{2,64}(?![\w.@-])/g },
  {
    type: "credit_card",
    pattern: new RegExp(`(?<![\\d-])\\d{4}(?:${SEP}?\\d{3,4}){2}${SEP}?\\d{1,7}(?![\\d-])`, "g"),
    valid: (m) => {
      const d = digitsOf(m);
      return d.length >= 13 && d.length <= 19 && luhn(d);
    },
  },
  {
    type: "aadhaar",
    pattern: new RegExp(
      `(?<![\\d-])[2-9][\\d,]{3,4}${SEP}?[\\d,]{4,5}${SEP}?\\d{1,4}(?![\\d-])`,
      "g",
    ),
    valid: (m) => digitsOf(m).length === 12 && verhoeff(digitsOf(m)),
  },
  {
    type: "phone",
    pattern: new RegExp(
      `(?<![\\w+])(?:\\+\\d{1,3}[ -]?)?(?:\\(\\d{1,5}\\)[ -]?)?\\d{1,5}(?:${SEP}?\\d{2,5}){1,4}(?![\\w-])`,
      "g",
    ),
    valid: (m) => {
      const d = digitsOf(m);
      if (d.length < 8 || d.length > 15) return false;
      // Commas also separate lists of numbers: accept them only for Indian mobile numbers.
      if (m.includes(",")) return /^(?:91|0)?[6-9]\d{9}$/.test(d);
      // Indian mobile numbers, international or separated numbers; not bare digit runs like IDs.
      if (/^\+/.test(m) || /[ ()-]/.test(m)) return true;
      return /^(?:91|0)?[6-9]\d{9}$/.test(d);
    },
  },
  { type: "pan", pattern: /\b[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]\b/g },
  { type: "ifsc", pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g },
  {
    type: "ip_address",
    pattern: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    valid: (m) => m.split(".").every((o) => Number(o) <= 255 && String(Number(o)) === o),
  },
];

/** Entities of `types` (default: all), in order, never overlapping. */
export function detectEntities(text: string, types?: ReadonlySet<EntityType>): Entity[] {
  const taken: Entity[] = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (rule.valid && !rule.valid(m[0])) continue;
      if (taken.some((e) => start < e.end && e.start < end)) continue;
      taken.push({ type: rule.type, text: m[0], start, end });
    }
  }
  return taken.filter((e) => !types || types.has(e.type)).sort((a, b) => a.start - b.start);
}

export class EntityModelMissingError extends Error {
  statusCode = 422;
  constructor(types: readonly EntityType[]) {
    super(
      `Detecting ${types.join(" and ")} needs the worker's entity model, which is not installed ` +
        "(see tools/export_gliner.py).",
    );
  }
}

export interface Detection {
  entities: Entity[];
  /** Requested types that could not be looked for (no entity model). */
  skipped: EntityType[];
}

/** UTF-16 offset of every code point offset in `text` (and of its end). */
function utf16Offsets(text: string): number[] {
  const out: number[] = [];
  let at = 0;
  for (const ch of text) {
    out.push(at);
    at += ch.length;
  }
  out.push(at);
  return out;
}

/**
 * Pattern entities, plus names and addresses from the worker's model when those types are
 * wanted. Pattern matches win where they overlap a model match. With `strict`, wanting a
 * model type the worker cannot find is an error; otherwise it is reported in `skipped`.
 */
export async function findEntities(
  text: string,
  types: ReadonlySet<EntityType> | null | undefined,
  inference: Pick<InferenceClient, "recognizeEntities">,
  strict: boolean,
): Promise<Detection> {
  const want = types ?? new Set(ENTITY_TYPES);
  const found = detectEntities(text, want);
  const labels = [...MODEL_ENTITY_TYPES].filter((t) => want.has(t));
  if (!labels.length || !text.trim()) return { entities: found, skipped: [] };
  const recognized = await inference.recognizeEntities(text, labels);
  if (!recognized.available) {
    if (strict) throw new EntityModelMissingError(labels);
    return { entities: found, skipped: labels };
  }
  const offsets = utf16Offsets(text);
  for (const r of recognized.entities) {
    if (!labels.includes(r.label as EntityType)) continue;
    const start = offsets[r.start];
    const end = offsets[r.end];
    if (start === undefined || end === undefined || end <= start) continue;
    if (found.some((e) => start < e.end && e.start < end)) continue;
    found.push({ type: r.label as EntityType, text: text.slice(start, end), start, end });
  }
  return { entities: found.sort((a, b) => a.start - b.start), skipped: [] };
}

/** Whether the request named its types rather than asking for "all". */
export const namesTypes = (values: readonly string[]) =>
  !values.flatMap((v) => v.split(",")).some((v) => v.trim() === "all");

export const redactionLabel = (type: EntityType) => `[${type.toUpperCase()}]`;

/** Replaces each entity with its label, e.g. "[EMAIL]". */
export function redactText(text: string, entities: readonly Entity[]): string {
  let out = "";
  let at = 0;
  for (const e of entities) {
    out += text.slice(at, e.start) + redactionLabel(e.type);
    at = e.end;
  }
  return out + text.slice(at);
}

/** Parses "all", "email,phone" or repeated values into a set; throws on unknown types. */
export function parseEntityTypes(values: readonly string[]): Set<EntityType> | null {
  const items = values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  if (items.includes("all")) return new Set(ENTITY_TYPES);
  const unknown = items.filter((v) => !(ENTITY_TYPES as readonly string[]).includes(v));
  if (unknown.length) {
    throw new EntityTypeError(
      `Unknown entity types: ${unknown.join(", ")}. Use 'all' or: ${ENTITY_TYPES.join(", ")}.`,
    );
  }
  return new Set(items as EntityType[]);
}

export class EntityTypeError extends Error {
  statusCode = 400;
}

export interface TimedWord {
  word: string;
  start: number;
  end: number;
}

/** Character span of each word within `text` (words appear in order). */
export function wordSpans(
  text: string,
  words: readonly TimedWord[],
): ({ start: number; end: number } | null)[] {
  let cursor = 0;
  return words.map((w) => {
    const token = w.word.trim();
    if (!token) return null;
    const at = text.indexOf(token, cursor);
    if (at < 0) return null;
    cursor = at + token.length;
    return { start: at, end: cursor };
  });
}

/** Start and end times of an entity from the words it overlaps, if any. */
export function entityTimes(
  entity: Entity,
  words: readonly TimedWord[],
  spans: readonly ({ start: number; end: number } | null)[],
): { start: number; end: number } | null {
  let first: TimedWord | undefined;
  let last: TimedWord | undefined;
  words.forEach((w, i) => {
    const s = spans[i];
    if (s && s.start < entity.end && entity.start < s.end) {
      first ??= w;
      last = w;
    }
  });
  return first && last ? { start: first.start, end: last.end } : null;
}

/** Words with entity words replaced: the first word of an entity becomes its label. */
export function redactWords<T extends TimedWord>(
  words: readonly T[],
  spans: readonly ({ start: number; end: number } | null)[],
  entities: readonly Entity[],
): T[] {
  const out: T[] = [];
  const labelled = new Set<Entity>();
  words.forEach((w, i) => {
    const s = spans[i];
    const hit = s ? entities.find((e) => s.start < e.end && e.start < s.end) : undefined;
    if (!hit) {
      out.push(w);
      return;
    }
    if (labelled.has(hit)) {
      const prev = out.at(-1);
      if (prev) out[out.length - 1] = { ...prev, end: w.end };
      return;
    }
    labelled.add(hit);
    const lead = w.word.match(/^\s*/)?.[0] ?? "";
    out.push({ ...w, word: `${lead}${redactionLabel(hit.type)}` });
  });
  return out;
}

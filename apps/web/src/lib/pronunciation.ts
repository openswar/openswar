// SPDX-License-Identifier: AGPL-3.0-or-later
// Client for /v1/pronunciation-dictionaries.
export interface PronunciationRule {
  grapheme: string;
  alias?: string;
  phoneme?: string;
  case_sensitive?: boolean;
}

export interface DictionarySummary {
  id: string;
  name: string;
  description: string | null;
  language: string | null;
  version: number;
  rule_count: number;
  created_at: string;
  updated_at: string;
}

export interface Dictionary extends DictionarySummary {
  rules: PronunciationRule[];
}

export interface Preview {
  text: string;
  segments: { text: string; phonemes: string }[] | null;
  matches: number;
}

/** "local": no workspace; "disabled": no database; "forbidden": missing scope. */
export type ListResult =
  | { status: "ok"; data: DictionarySummary[] }
  | { status: "local" | "disabled" | "forbidden" | "error" };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const BASE = "/v1/pronunciation-dictionaries";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    ...(init.body ? { headers: { "content-type": "application/json" } } : {}),
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: string; title?: string };
      detail = body.detail ?? body.title ?? detail;
    } catch {}
    throw new ApiError(res.status, detail);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function listDictionaries(): Promise<ListResult> {
  try {
    return { status: "ok", data: (await call<{ data: DictionarySummary[] }>("")).data };
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0;
    if (status === 409) return { status: "local" };
    if (status === 404) return { status: "disabled" };
    if (status === 403) return { status: "forbidden" };
    return { status: "error" };
  }
}

export const getDictionary = (id: string) => call<Dictionary>(`/${encodeURIComponent(id)}`);

export const createDictionary = (body: { name: string; rules?: PronunciationRule[] }) =>
  call<Dictionary>("", { method: "POST", body: JSON.stringify(body) });

export const importDictionary = (body: { name: string; pls: string }) =>
  call<Dictionary & { skipped: number }>("/import", { method: "POST", body: JSON.stringify(body) });

export const updateDictionary = (
  id: string,
  body: { name?: string; description?: string | null; rules?: PronunciationRule[] },
) =>
  call<Dictionary>(`/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });

export const deleteDictionary = (id: string) =>
  call<void>(`/${encodeURIComponent(id)}`, { method: "DELETE" });

export const previewDictionaries = (text: string, ids: string[]) =>
  call<Preview>("/preview", {
    method: "POST",
    body: JSON.stringify({ text, pronunciation_dictionaries: ids }),
  });

export const plsUrl = (id: string) => `${BASE}/${encodeURIComponent(id)}/pls`;

/** Drops empty rows and blank fields so the API sees only meaningful rules. */
export function cleanRules(rules: PronunciationRule[]): PronunciationRule[] {
  return rules.flatMap((r) => {
    const grapheme = r.grapheme.trim();
    const phoneme = r.phoneme?.trim();
    const alias = r.alias?.trim() ? r.alias : undefined;
    if (!grapheme || (!alias && !phoneme)) return [];
    return [
      {
        grapheme,
        ...(alias !== undefined ? { alias } : {}),
        ...(phoneme ? { phoneme } : {}),
        ...(r.case_sensitive ? { case_sensitive: true } : {}),
      },
    ];
  });
}

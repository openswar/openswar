// SPDX-License-Identifier: AGPL-3.0-or-later
// Client for /v1/history (generation history).
export interface HistoryItem {
  id: string;
  kind: string;
  model: string;
  engine_id: string | null;
  voice_id: string | null;
  text: string;
  format: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
  audio_url: string;
  settings?: Record<string, unknown>;
}

export interface HistoryDetail extends HistoryItem {
  /** verbose_json transcript, for kind "stt". */
  transcript: Record<string, unknown> | null;
}

export type HistoryPage =
  | { status: "ok"; data: HistoryItem[]; nextCursor: string | null }
  | { status: "local" | "disabled" | "error" };

export async function fetchHistory(params: {
  limit?: number;
  cursor?: string | null;
  kind?: string;
}): Promise<HistoryPage> {
  const q = new URLSearchParams();
  if (params.limit) q.set("limit", String(params.limit));
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.kind) q.set("kind", params.kind);
  try {
    const res = await fetch(`/v1/history?${q}`);
    if (res.ok) {
      const body = (await res.json()) as { data: HistoryItem[]; next_cursor: string | null };
      return { status: "ok", data: body.data, nextCursor: body.next_cursor };
    }
    // 409: credential without a workspace (local mode); 404: route absent (no storage).
    if (res.status === 409) return { status: "local" };
    if (res.status === 404) return { status: "disabled" };
    return { status: "error" };
  } catch {
    return { status: "error" };
  }
}

export async function deleteHistoryItem(id: string): Promise<boolean> {
  const res = await fetch(`/v1/history/${encodeURIComponent(id)}`, { method: "DELETE" });
  return res.ok;
}

export const downloadUrl = (item: HistoryItem) => `${item.audio_url}?download=1`;

export async function fetchHistoryItem(id: string): Promise<HistoryDetail | null> {
  const res = await fetch(`/v1/history/${encodeURIComponent(id)}`);
  return res.ok ? ((await res.json()) as HistoryDetail) : null;
}

/** Replaces a transcript item's transcript with an edited one. */
export async function saveTranscript(id: string, transcript: object): Promise<boolean> {
  const res = await fetch(`/v1/history/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transcript }),
  });
  return res.ok;
}

/** The file name a transcript was made from, when known. */
export const sourceName = (item: HistoryItem) =>
  typeof item.settings?.filename === "string" && item.settings.filename
    ? item.settings.filename
    : null;

// SPDX-License-Identifier: AGPL-3.0-or-later
// Client for /v1/usage (usage metering).
export type UsageKind = "tts" | "stt" | "tts_stream" | "stt_stream" | "isolation";

export interface UsageTotals {
  requests: number;
  errors: number;
  characters: number;
  audio_seconds: number;
}

export interface UsageBucket extends UsageTotals {
  period: string;
  kind: UsageKind;
}

export interface UsageSummary {
  from: string;
  to: string;
  data: UsageBucket[];
  totals: UsageTotals;
}

export interface RequestLogEntry {
  id: string;
  created_at: string;
  kind: UsageKind;
  model: string;
  engine_id: string | null;
  api_key_id: string | null;
  user_id: string | null;
  characters: number;
  audio_seconds: number;
  status: number;
  latency_ms: number;
}

/** "local": no workspace (local mode); "disabled": metering is off; "forbidden": no scope. */
export type Result<T> =
  | { status: "ok"; value: T }
  | { status: "local" | "disabled" | "forbidden" | "error" };

async function get<T>(url: string): Promise<Result<T>> {
  try {
    const res = await fetch(url);
    if (res.ok) return { status: "ok", value: (await res.json()) as T };
    if (res.status === 409) return { status: "local" };
    if (res.status === 404) return { status: "disabled" };
    if (res.status === 403) return { status: "forbidden" };
    return { status: "error" };
  } catch {
    return { status: "error" };
  }
}

export function fetchUsage(days: number): Promise<Result<UsageSummary>> {
  const to = new Date();
  const from = startOfUtcDay(new Date(to.getTime() - (days - 1) * 86_400_000));
  const q = new URLSearchParams({
    from: from.toISOString(),
    to: to.toISOString(),
    granularity: "day",
  });
  return get(`/v1/usage?${q}`);
}

export function fetchRequestLog(params: {
  limit: number;
  cursor?: string | null;
}): Promise<Result<{ data: RequestLogEntry[]; next_cursor: string | null }>> {
  const q = new URLSearchParams({ limit: String(params.limit) });
  if (params.cursor) q.set("cursor", params.cursor);
  return get(`/v1/usage/requests?${q}`);
}

export const startOfUtcDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export type Metric = "requests" | "characters" | "audio_seconds";

export interface DayPoint {
  day: Date;
  value: number;
  errors: number;
}

/** One point per UTC day in the range, zero-filled, summed over kinds. */
export function dailySeries(summary: UsageSummary, days: number, metric: Metric): DayPoint[] {
  const end = startOfUtcDay(new Date(summary.to));
  const points = new Map<number, DayPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(end.getTime() - i * 86_400_000);
    points.set(day.getTime(), { day, value: 0, errors: 0 });
  }
  for (const b of summary.data) {
    const point = points.get(startOfUtcDay(new Date(b.period)).getTime());
    if (!point) continue;
    point.value += b[metric];
    if (metric === "requests") point.errors += b.errors;
  }
  return [...points.values()];
}

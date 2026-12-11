// SPDX-License-Identifier: AGPL-3.0-or-later
// Usage events: one row per metered request, kept in ClickHouse for dashboards and request logs.

/**
 * `stt_stream` events are written by the realtime gateway (services/realtime); `isolation`
 * is voice isolation (audio seconds in, counted against the audio-seconds quota).
 */
export type UsageKind = "tts" | "stt" | "tts_stream" | "stt_stream" | "isolation";

export interface UsageEvent {
  /** The request id (also in logs and traces). */
  id: string;
  ts: Date;
  workspaceId: string;
  apiKeyId: string | null;
  userId: string | null;
  kind: UsageKind;
  model: string;
  engineId: string | null;
  characters: number;
  audioSeconds: number;
  /** HTTP status of the request (WebSocket sessions: 200, or the status of a fatal error). */
  status: number;
  latencyMs: number;
}

export type Granularity = "hour" | "day";

export interface SummaryQuery {
  workspaceId: string;
  /** Only this API key's usage. */
  apiKeyId?: string;
  from: Date;
  to: Date;
  granularity: Granularity;
}

export interface UsageBucket {
  period: Date;
  kind: UsageKind;
  requests: number;
  errors: number;
  characters: number;
  audioSeconds: number;
}

export interface RequestsQuery {
  workspaceId: string;
  limit: number;
  kind?: UsageKind;
  /** Rows strictly older than this (ts, id) pair. */
  before?: { ts: Date; id: string };
}

export interface UsageStore {
  readonly kind: string;
  /** Queues an event; never throws and never blocks the request. */
  record(event: UsageEvent): void;
  summary(query: SummaryQuery): Promise<UsageBucket[]>;
  requests(query: RequestsQuery): Promise<UsageEvent[]>;
  /** Writes queued events now. */
  flush(): Promise<void>;
  /** Permanently deletes every event of a workspace (queued ones included). */
  erase(workspaceId: string): Promise<void>;
  close(): Promise<void>;
}

interface Logger {
  warn(obj: object, msg: string): void;
}

export interface ClickHouseOptions {
  url: string;
  user: string;
  password: string;
  database: string;
  retentionDays: number;
  /** Flush when this many events are queued (default 500). */
  batchSize?: number;
  /** Flush at least this often (default 2000 ms). */
  flushIntervalMs?: number;
  /** Events kept while ClickHouse is unreachable; the oldest are dropped beyond this. */
  maxQueued?: number;
  log?: Logger;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface Row {
  id: string;
  ts: string;
  workspace_id: string;
  api_key_id: string | null;
  user_id: string | null;
  kind: UsageKind;
  model: string;
  engine_id: string | null;
  characters: number;
  audio_seconds: number;
  status: number;
  latency_ms: number;
}

/** "2026-12-04 10:20:30.123" in UTC, the DateTime64 text form. */
const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
const fromChTime = (s: string) => new Date(`${s.replace(" ", "T")}Z`);

const toRow = (e: UsageEvent): Row => ({
  id: e.id,
  ts: chTime(e.ts),
  workspace_id: e.workspaceId,
  api_key_id: e.apiKeyId,
  user_id: e.userId,
  kind: e.kind,
  model: e.model,
  engine_id: e.engineId,
  characters: Math.max(0, Math.round(e.characters)),
  audio_seconds: Math.max(0, e.audioSeconds),
  status: e.status,
  latency_ms: Math.max(0, Math.round(e.latencyMs)),
});

const fromRow = (r: Row): UsageEvent => ({
  id: r.id,
  ts: fromChTime(r.ts),
  workspaceId: r.workspace_id,
  apiKeyId: r.api_key_id,
  userId: r.user_id,
  kind: r.kind,
  model: r.model,
  engineId: r.engine_id,
  characters: Number(r.characters),
  audioSeconds: Number(r.audio_seconds),
  status: Number(r.status),
  latencyMs: Number(r.latency_ms),
});

/** Talks to ClickHouse over its HTTP interface; values are bound as query parameters. */
export class ClickHouseUsageStore implements UsageStore {
  readonly kind = "clickhouse";
  private queue: UsageEvent[] = [];
  private flushing: Promise<void> | null = null;
  private readonly timer: NodeJS.Timeout;
  private readonly batchSize: number;
  private readonly maxQueued: number;

  private constructor(private readonly opts: ClickHouseOptions) {
    this.batchSize = opts.batchSize ?? 500;
    this.maxQueued = opts.maxQueued ?? 50_000;
    this.timer = setInterval(() => void this.flush(), opts.flushIntervalMs ?? 2000);
    this.timer.unref();
  }

  /** Creates the database and table if needed. */
  static async connect(opts: ClickHouseOptions): Promise<ClickHouseUsageStore> {
    if (!NAME.test(opts.database))
      throw new Error(`invalid ClickHouse database name '${opts.database}'`);
    const days = Math.trunc(opts.retentionDays);
    if (!(days > 0)) throw new Error("usage retention must be at least one day");
    const store = new ClickHouseUsageStore(opts);
    await store.exec(`CREATE DATABASE IF NOT EXISTS ${opts.database}`, { database: "default" });
    await store.exec(
      `CREATE TABLE IF NOT EXISTS usage_events (
        id String,
        ts DateTime64(3, 'UTC'),
        workspace_id String,
        api_key_id Nullable(String),
        user_id Nullable(String),
        kind LowCardinality(String),
        model LowCardinality(String),
        engine_id LowCardinality(Nullable(String)),
        characters UInt32,
        audio_seconds Float64,
        status UInt16,
        latency_ms UInt32
      )
      ENGINE = MergeTree
      PARTITION BY toYYYYMM(ts)
      ORDER BY (workspace_id, ts, id)
      TTL toDateTime(ts) + INTERVAL ${days} DAY`,
    );
    return store;
  }

  private async exec(
    sql: string,
    opts: { params?: Record<string, string | number>; body?: string; database?: string } = {},
  ): Promise<string> {
    const url = new URL(this.opts.url);
    url.searchParams.set("database", opts.database ?? this.opts.database);
    url.searchParams.set("output_format_json_quote_64bit_integers", "0");
    url.searchParams.set("date_time_input_format", "best_effort");
    for (const [k, v] of Object.entries(opts.params ?? {}))
      url.searchParams.set(`param_${k}`, String(v));
    const body = opts.body === undefined ? sql : `${sql}\n${opts.body}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "X-ClickHouse-User": this.opts.user,
        "X-ClickHouse-Key": this.opts.password,
        "content-type": "text/plain; charset=utf-8",
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${text.slice(0, 300)}`);
    return text;
  }

  record(event: UsageEvent): void {
    this.queue.push(event);
    if (this.queue.length > this.maxQueued)
      this.queue.splice(0, this.queue.length - this.maxQueued);
    if (this.queue.length >= this.batchSize) void this.flush();
  }

  flush(): Promise<void> {
    if (this.flushing)
      return this.flushing.then(() => (this.queue.length ? this.flush() : undefined));
    if (this.queue.length === 0) return Promise.resolve();
    const batch = this.queue;
    this.queue = [];
    this.flushing = this.exec("INSERT INTO usage_events FORMAT JSONEachRow", {
      body: batch.map((e) => JSON.stringify(toRow(e))).join("\n"),
    })
      .then(
        () => undefined,
        (error: unknown) => {
          // Keep the events for the next attempt (bounded by maxQueued).
          this.queue = [...batch, ...this.queue].slice(-this.maxQueued);
          this.opts.log?.warn({ err: error, queued: this.queue.length }, "usage flush failed");
        },
      )
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  async summary(q: SummaryQuery): Promise<UsageBucket[]> {
    const unit = q.granularity === "hour" ? "HOUR" : "DAY";
    const text = await this.exec(
      `SELECT
         formatDateTime(toStartOfInterval(ts, INTERVAL 1 ${unit}), '%Y-%m-%d %H:%i:%S') AS period,
         kind,
         count() AS requests,
         countIf(status >= 400) AS errors,
         sumIf(characters, status < 400) AS characters,
         sumIf(audio_seconds, status < 400) AS audio_seconds
       FROM usage_events
       WHERE workspace_id = {ws:String}
         ${q.apiKeyId ? "AND api_key_id = {key:String}" : ""}
         AND ts >= fromUnixTimestamp64Milli({from:Int64})
         AND ts < fromUnixTimestamp64Milli({to:Int64})
       GROUP BY period, kind
       ORDER BY period, kind
       FORMAT JSONEachRow`,
      {
        params: {
          ws: q.workspaceId,
          from: q.from.getTime(),
          to: q.to.getTime(),
          ...(q.apiKeyId ? { key: q.apiKeyId } : {}),
        },
      },
    );
    return lines(text).map((r) => ({
      period: fromChTime(String(r.period)),
      kind: r.kind as UsageKind,
      requests: Number(r.requests),
      errors: Number(r.errors),
      characters: Number(r.characters),
      audioSeconds: Number(r.audio_seconds),
    }));
  }

  async requests(q: RequestsQuery): Promise<UsageEvent[]> {
    const params: Record<string, string | number> = { ws: q.workspaceId, limit: q.limit };
    let where = "workspace_id = {ws:String}";
    if (q.kind) {
      where += " AND kind = {kind:String}";
      params.kind = q.kind;
    }
    if (q.before) {
      where += " AND (ts, id) < (fromUnixTimestamp64Milli({beforeTs:Int64}), {beforeId:String})";
      params.beforeTs = q.before.ts.getTime();
      params.beforeId = q.before.id;
    }
    const text = await this.exec(
      `SELECT id, formatDateTime(ts, '%Y-%m-%d %H:%i:%S.%f') AS at, workspace_id, api_key_id, user_id,
              kind, model, engine_id, characters, audio_seconds, status, latency_ms
       FROM usage_events WHERE ${where}
       ORDER BY ts DESC, id DESC
       LIMIT {limit:UInt32}
       FORMAT JSONEachRow`,
      { params },
    );
    return lines(text).map((r) => fromRow({ ...r, ts: r.at } as unknown as Row));
  }

  async erase(workspaceId: string): Promise<void> {
    this.queue = this.queue.filter((e) => e.workspaceId !== workspaceId);
    await this.flush();
    await this.exec(
      "ALTER TABLE usage_events DELETE WHERE workspace_id = {ws:String} SETTINGS mutations_sync = 1",
      { params: { ws: workspaceId } },
    );
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }
}

function lines(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

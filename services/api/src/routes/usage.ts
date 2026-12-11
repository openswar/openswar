// SPDX-License-Identifier: AGPL-3.0-or-later
// Usage dashboards and request logs for the caller's workspace.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";
import type { UsageEvent, UsageStore } from "../usage/store.js";

const KINDS = ["tts", "stt", "tts_stream", "stt_stream", "isolation"] as const;
const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = { day: 400, hour: 31 } as const;

const SummaryQuery = z.object({
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Start (inclusive); default 30 days ago"),
  to: z.iso.datetime({ offset: true }).optional().describe("End (exclusive); default now"),
  granularity: z.enum(["day", "hour"]).default("day"),
});

const Totals = z.object({
  requests: z.number().int(),
  errors: z.number().int(),
  characters: z.number().int(),
  audio_seconds: z.number(),
});

const Summary = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  granularity: z.enum(["day", "hour"]),
  data: z.array(Totals.extend({ period: z.iso.datetime(), kind: z.enum(KINDS) })),
  totals: Totals,
});

const RequestsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional().describe("next_cursor from the previous page"),
  kind: z.enum(KINDS).optional(),
});

const LogEntry = z.object({
  id: z.string().describe("Request id"),
  created_at: z.iso.datetime(),
  kind: z.enum(KINDS),
  model: z.string(),
  engine_id: z.string().nullable(),
  api_key_id: z.string().nullable(),
  user_id: z.string().nullable(),
  characters: z.number().int(),
  audio_seconds: z.number(),
  status: z.number().int(),
  latency_ms: z.number().int(),
});

const round3 = (n: number) => Math.round(n * 1000) / 1000;

const encodeCursor = (e: UsageEvent) =>
  Buffer.from(`${e.ts.toISOString()}|${e.id}`).toString("base64url");

function decodeCursor(cursor: string): { ts: Date; id: string } {
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const ts = new Date(at ?? "");
  if (!id || Number.isNaN(ts.getTime())) throw new HttpError(400, "Invalid cursor.");
  return { ts, id };
}

export const usageRoutes =
  (db: Db, store: UsageStore): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      "/v1/usage",
      {
        config: { scope: "usage" },
        schema: {
          tags: ["usage"],
          summary: "Usage per period and kind for the current workspace",
          security: [{ apiKey: [] }],
          querystring: SummaryQuery,
          response: { 200: Summary },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const q = request.query;
        const to = q.to ? new Date(q.to) : new Date();
        const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * DAY_MS);
        if (from >= to) throw new HttpError(400, "'from' must be before 'to'.");
        const maxDays = MAX_RANGE_DAYS[q.granularity];
        if (to.getTime() - from.getTime() > maxDays * DAY_MS) {
          throw new HttpError(
            400,
            `Ranges with ${q.granularity} granularity are limited to ${maxDays} days.`,
          );
        }
        const buckets = await store.summary({
          workspaceId: ws.id,
          from,
          to,
          granularity: q.granularity,
        });
        const totals = { requests: 0, errors: 0, characters: 0, audio_seconds: 0 };
        for (const b of buckets) {
          totals.requests += b.requests;
          totals.errors += b.errors;
          totals.characters += b.characters;
          totals.audio_seconds += b.audioSeconds;
        }
        totals.audio_seconds = round3(totals.audio_seconds);
        return {
          from: from.toISOString(),
          to: to.toISOString(),
          granularity: q.granularity,
          data: buckets.map((b) => ({
            period: b.period.toISOString(),
            kind: b.kind,
            requests: b.requests,
            errors: b.errors,
            characters: b.characters,
            audio_seconds: round3(b.audioSeconds),
          })),
          totals,
        };
      },
    );

    app.get(
      "/v1/usage/requests",
      {
        config: { scope: "usage" },
        schema: {
          tags: ["usage"],
          summary: "Request log for the current workspace, newest first",
          security: [{ apiKey: [] }],
          querystring: RequestsQuery,
          response: {
            200: z.object({ data: z.array(LogEntry), next_cursor: z.string().nullable() }),
          },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const { limit, cursor, kind } = request.query;
        const rows = await store.requests({
          workspaceId: ws.id,
          limit: limit + 1,
          ...(kind ? { kind } : {}),
          ...(cursor ? { before: decodeCursor(cursor) } : {}),
        });
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
          data: page.map((e) => ({
            id: e.id,
            created_at: e.ts.toISOString(),
            kind: e.kind,
            model: e.model,
            engine_id: e.engineId,
            api_key_id: e.apiKeyId,
            user_id: e.userId,
            characters: e.characters,
            audio_seconds: round3(e.audioSeconds),
            status: e.status,
            latency_ms: e.latencyMs,
          })),
          next_cursor: rows.length > limit && last ? encodeCursor(last) : null,
        };
      },
    );
  };

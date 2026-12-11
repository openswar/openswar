// SPDX-License-Identifier: AGPL-3.0-or-later
// History: list, inspect, fetch audio and delete saved outputs (speech) and transcripts
// (with their source media), and save edits to a transcript.

import { and, desc, eq, lt, or } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { generation } from "../db/schema.js";
import { extensionFor } from "../history/recorder.js";
import { safeMediaType } from "../lib/media-type.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";
import type { BlobStore } from "../storage/blob-store.js";

const HistoryItem = z.object({
  id: z.string(),
  kind: z.string(),
  model: z.string(),
  engine_id: z.string().nullable(),
  voice_id: z.string().nullable(),
  text: z.string(),
  settings: z.record(z.string(), z.unknown()),
  format: z.string(),
  content_type: z.string(),
  size_bytes: z.number().int(),
  sample_rate: z.number().int().nullable(),
  created_at: z.iso.datetime(),
  audio_url: z.string().describe("Relative URL of the stored audio (the source media for stt)"),
});

const Transcript = z
  .record(z.string(), z.unknown())
  .describe("verbose_json transcript: text, words, segments, speakers, audio_events");

const HistoryDetail = HistoryItem.extend({
  transcript: Transcript.nullable().describe("Set for kind 'stt'"),
});

const TranscriptEdit = z.object({
  transcript: Transcript.refine(
    (t) => Array.isArray(t.segments) && JSON.stringify(t).length <= 8 * 1024 * 1024,
    "transcript needs a segments array and must be under 8 MB",
  ),
});

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional().describe("next_cursor from the previous page"),
  kind: z.enum(["tts", "stt"]).optional(),
});

const IdParams = z.object({ id: z.string().min(1).max(64) });

type Row = typeof generation.$inferSelect;

const toItem = (r: Row) => ({
  id: r.id,
  kind: r.kind,
  model: r.model,
  engine_id: r.engineId,
  voice_id: r.voiceId,
  text: r.text,
  settings: r.settings,
  format: r.format,
  content_type: r.mimeType,
  size_bytes: r.sizeBytes,
  sample_rate: r.sampleRate,
  created_at: r.createdAt.toISOString(),
  audio_url: `/v1/history/${encodeURIComponent(r.id)}/audio`,
});

const encodeCursor = (r: Row) =>
  Buffer.from(`${r.createdAt.toISOString()}|${r.id}`).toString("base64url");

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const date = new Date(at ?? "");
  if (!id || Number.isNaN(date.getTime())) throw new HttpError(400, "Invalid cursor.");
  return { at: date, id };
}

export const historyRoutes =
  (db: Db, store: BlobStore): FastifyPluginAsyncZod =>
  async (app) => {
    async function find(workspaceId: string, id: string): Promise<Row> {
      const [row] = await db
        .select()
        .from(generation)
        .where(and(eq(generation.workspaceId, workspaceId), eq(generation.id, id)))
        .limit(1);
      if (!row) throw new HttpError(404, "History item not found.");
      return row;
    }

    app.get(
      "/v1/history",
      {
        config: { scope: "history" },
        schema: {
          tags: ["history"],
          summary: "List saved generations, newest first",
          querystring: ListQuery,
          response: {
            200: z.object({ data: z.array(HistoryItem), next_cursor: z.string().nullable() }),
          },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const { limit, cursor, kind } = request.query;
        const after = cursor ? decodeCursor(cursor) : null;
        const rows = await db
          .select()
          .from(generation)
          .where(
            and(
              eq(generation.workspaceId, ws.id),
              kind ? eq(generation.kind, kind) : undefined,
              after
                ? or(
                    lt(generation.createdAt, after.at),
                    and(eq(generation.createdAt, after.at), lt(generation.id, after.id)),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(generation.createdAt), desc(generation.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
          data: page.map(toItem),
          next_cursor: rows.length > limit && last ? encodeCursor(last) : null,
        };
      },
    );

    app.get(
      "/v1/history/:id",
      {
        config: { scope: "history" },
        schema: {
          tags: ["history"],
          summary: "A saved generation or transcript",
          params: IdParams,
          response: { 200: HistoryDetail },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        return { ...toItem(row), transcript: row.result ?? null };
      },
    );

    app.patch(
      "/v1/history/:id",
      {
        config: { scope: "history" },
        schema: {
          tags: ["history"],
          summary: "Save an edited transcript",
          description:
            "Replaces a transcript item's transcript (as edited in the transcript editor). " +
            "`text` is updated from the segments.",
          params: IdParams,
          body: TranscriptEdit,
          response: { 200: HistoryDetail },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        if (row.kind !== "stt") throw new HttpError(409, "Only transcripts can be edited.");
        const { transcript } = request.body;
        const segments = transcript.segments as { text?: unknown }[];
        const text = segments
          .map((s) => (typeof s.text === "string" ? s.text.trim() : ""))
          .filter(Boolean)
          .join(" ");
        const [updated] = await db
          .update(generation)
          .set({ result: { ...transcript, text }, text })
          .where(and(eq(generation.workspaceId, ws.id), eq(generation.id, row.id)))
          .returning();
        if (!updated) throw new HttpError(404, "History item not found.");
        await request.audit("history.transcript_updated", {
          workspaceId: updated.workspaceId,
          target: { type: "generation", id: updated.id },
        });
        return { ...toItem(updated), transcript: updated.result ?? null };
      },
    );

    app.get(
      "/v1/history/:id/audio",
      {
        config: { scope: "history" },
        schema: {
          tags: ["history"],
          summary: "Audio of a saved generation",
          params: IdParams,
          querystring: z.object({
            download: z.enum(["true", "false", "1", "0"]).optional(),
          }),
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const row = await find(ws.id, request.params.id);
        const object = await store.get(row.storageKey);
        if (!object) throw new HttpError(404, "Stored audio is missing.");
        // Rows stored before uploads' types were checked may hold any type: serve only
        // audio and video inline, and everything else as a download nothing can run.
        const type = safeMediaType(row.mimeType);
        const download =
          request.query.download === "true" ||
          request.query.download === "1" ||
          type === "application/octet-stream";
        const filename = `swar-${row.id}.${extensionFor(row.format)}`;
        return reply
          .header("content-type", type)
          .header("content-security-policy", "sandbox")
          .header("content-length", String(object.size))
          .header("cache-control", "private, max-age=31536000, immutable")
          .header(
            "content-disposition",
            `${download ? "attachment" : "inline"}; filename="${filename}"`,
          )
          .send(object.body);
      },
    );

    app.delete(
      "/v1/history/:id",
      {
        config: { scope: "history" },
        schema: {
          tags: ["history"],
          summary: "Delete a saved generation or transcript and its audio",
          params: IdParams,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const [row] = await db
          .delete(generation)
          .where(and(eq(generation.workspaceId, ws.id), eq(generation.id, request.params.id)))
          .returning({ storageKey: generation.storageKey });
        if (!row) throw new HttpError(404, "History item not found.");
        await request.audit("history.deleted", {
          workspaceId: ws.id,
          target: { type: "generation", id: request.params.id },
        });
        await store.delete(row.storageKey).catch((err) => {
          request.log.warn({ err, key: row.storageKey }, "could not delete stored audio");
        });
        return reply.status(204).send(null);
      },
    );
  };

// SPDX-License-Identifier: AGPL-3.0-or-later
// Background transcription jobs (B2.1): `async=true` on /v1/audio/transcriptions or
// /translations answers 202 with a job; these routes show, list, fetch and cancel jobs.
import { copyFile, link, rm, writeFile } from "node:fs/promises";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Principal } from "../auth/principal.js";
import { type Job, type JobStore, newJobId } from "../transcription/jobs.js";
import type { JobRunner } from "../transcription/runner.js";
import {
  renderTranscript,
  type SttOptions,
  TRANSCRIPT_FORMATS,
} from "../transcription/transcribe.js";
import { uploadOwner } from "./uploads.js";

export interface TranscriptionJobs {
  store: JobStore;
  runner: JobRunner;
  /** A job that has not finished by then is deleted. */
  queueTtlMs: number;
  /** How long results are kept once a job ends. */
  resultTtlMs: number;
}

export class JobError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** Queues a transcription of `media` (bytes, or a file to take a hard link or copy of). */
export async function enqueue(
  jobs: TranscriptionJobs,
  principal: Principal,
  options: SttOptions,
  media: { bytes: Buffer } | { path: string },
  filename: string,
  mimeType: string,
  sizeBytes: number,
): Promise<Job> {
  const id = newJobId();
  await jobs.runner.ensureDir();
  const target = jobs.runner.mediaPath(id);
  if ("bytes" in media) {
    await writeFile(target, media.bytes);
  } else {
    // A hard link costs nothing and leaves the upload usable; other filesystems get a copy.
    await link(media.path, target).catch(() => copyFile(media.path, target));
  }
  try {
    const job = await jobs.store.create({
      id,
      workspaceId: principal.workspaceId,
      owner: uploadOwner(principal),
      userId: principal.kind === "user" ? principal.userId : null,
      principal: principal as unknown as Record<string, unknown>,
      options,
      filename,
      mimeType,
      sizeBytes,
      expiresAt: new Date(Date.now() + jobs.queueTtlMs),
    });
    jobs.runner.kick();
    return job;
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function jobView(job: Job) {
  return {
    id: job.id,
    object: "transcription.job" as const,
    status: job.status,
    task: job.options.task,
    model: job.options.model,
    response_format: job.options.format,
    filename: job.filename,
    size_bytes: job.sizeBytes,
    attempts: job.attempts,
    created_at: job.createdAt.toISOString(),
    started_at: iso(job.startedAt),
    finished_at: iso(job.finishedAt),
    expires_at: job.expiresAt.toISOString(),
    // Transient errors of a job that will be retried are shown too.
    error: job.error,
    history_item_id: job.historyItemId,
    entities_skipped: job.result?.skipped.length ? job.result.skipped : null,
    result:
      job.status === "completed" && job.result
        ? renderTranscript(job.result, job.options).body
        : null,
  };
}

const JobView = z.object({
  id: z.string(),
  object: z.literal("transcription.job"),
  status: z.enum(["queued", "running", "completed", "failed", "canceled"]),
  task: z.enum(["transcribe", "translate"]),
  model: z.string(),
  response_format: z.enum(TRANSCRIPT_FORMATS),
  filename: z.string(),
  size_bytes: z.number(),
  attempts: z.number(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  expires_at: z.string(),
  error: z.string().nullable(),
  history_item_id: z.string().nullable(),
  entities_skipped: z.array(z.string()).nullable(),
  result: z
    .union([z.string(), z.record(z.string(), z.unknown())])
    .nullable()
    .describe("When completed: the transcript in the job's response_format"),
});

export { JobView };

const Params = z.object({ id: z.string().min(1).max(64) });

export const transcriptionJobRoutes =
  (jobs: TranscriptionJobs): FastifyPluginAsyncZod =>
  async (app) => {
    /** The caller's job, or 404 (someone else's job is reported as missing). */
    async function owned(principal: Principal, id: string): Promise<Job> {
      const job = await jobs.store.get(id);
      if (!job || job.owner !== uploadOwner(principal) || job.expiresAt < new Date()) {
        throw new JobError(404, "Transcription job not found.");
      }
      return job;
    }

    app.get(
      "/v1/audio/transcriptions/jobs",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["audio"],
          summary: "List your background transcription jobs, newest first",
          querystring: z.object({
            limit: z.coerce.number().int().min(1).max(100).default(20),
            status: z.enum(["queued", "running", "completed", "failed", "canceled"]).optional(),
          }),
          response: { 200: z.object({ data: z.array(JobView) }) },
          security: [{ apiKey: [] }],
        },
      },
      async (request) => {
        const { limit, status } = request.query;
        const list = await jobs.store.list(uploadOwner(request.principal), limit, status);
        const now = new Date();
        return { data: list.filter((j) => j.expiresAt >= now).map(jobView) };
      },
    );

    app.get(
      "/v1/audio/transcriptions/jobs/:id",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["audio"],
          summary: "Status of a background transcription job (with the result once completed)",
          params: Params,
          response: { 200: JobView },
          security: [{ apiKey: [] }],
        },
      },
      async (request) => jobView(await owned(request.principal, request.params.id)),
    );

    app.get(
      "/v1/audio/transcriptions/jobs/:id/result",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["audio"],
          summary: "The finished transcript, exactly as the synchronous endpoint returns it",
          description:
            "response_format (json|text|srt|vtt|verbose_json) defaults to the job's own; jobs " +
            "always record word timings, so any format can be asked for. 409 until completed.",
          params: Params,
          querystring: z.object({ response_format: z.enum(TRANSCRIPT_FORMATS).optional() }),
          security: [{ apiKey: [] }],
        },
      },
      async (request, reply) => {
        const job = await owned(request.principal, request.params.id);
        if (job.status !== "completed" || !job.result) {
          const why =
            job.status === "failed" ? `failed: ${job.error ?? "unknown error"}` : job.status;
          throw new JobError(409, `Transcription job is ${why}.`);
        }
        if (job.result.skipped.length) {
          reply.header("x-swar-entities-skipped", job.result.skipped.join(","));
        }
        if (job.historyItemId) reply.header("x-swar-history-item-id", job.historyItemId);
        const out = renderTranscript(job.result, job.options, request.query.response_format);
        if (out.type) return reply.type(out.type).send(out.body);
        return reply.send(out.body);
      },
    );

    app.delete(
      "/v1/audio/transcriptions/jobs/:id",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["audio"],
          summary: "Cancel a queued or running job, or delete a finished one and its result",
          params: Params,
          security: [{ apiKey: [] }],
        },
      },
      async (request, reply) => {
        const job = await owned(request.principal, request.params.id);
        if (job.status === "queued" || job.status === "running") {
          await jobs.store.cancel(job.id, new Date(Date.now() + jobs.resultTtlMs));
        } else {
          await jobs.store.remove(job.id);
        }
        await rm(jobs.runner.mediaPath(job.id), { force: true });
        return reply.status(204).send();
      },
    );
  };

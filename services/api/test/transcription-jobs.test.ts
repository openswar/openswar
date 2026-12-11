// SPDX-License-Identifier: AGPL-3.0-or-later
// Background transcription jobs: in memory (local mode) and in Postgres (several replicas).
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as grpc from "@grpc/grpc-js";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { generation } from "../src/db/schema.js";
import { InferenceError } from "../src/inference/client.js";
import { DIRECT_UPLOAD_BYTES } from "../src/routes/audio.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { MemoryJobStore, newJobId, PostgresJobStore } from "../src/transcription/jobs.js";
import { JobRunner } from "../src/transcription/runner.js";
import type { SttOptions } from "../src/transcription/transcribe.js";
import { encodeMetadata } from "../src/uploads/store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

type Headers = Record<string, string>;

function form(fields: Record<string, string>, file?: { name: string; data: Buffer }) {
  const b = "----swarjob";
  const parts = Object.entries(fields).map(
    ([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
  );
  const chunks: Buffer[] = [Buffer.from(parts.join(""))];
  if (file) {
    chunks.push(
      Buffer.from(
        `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
          "Content-Type: audio/wav\r\n\r\n",
      ),
      file.data,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${b}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${b}` },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls a job until it leaves queued/running. */
async function settle(app: FastifyInstance, id: string, headers: Headers = {}) {
  for (let i = 0; i < 200; i++) {
    const res = await app.inject({ url: `/v1/audio/transcriptions/jobs/${id}`, headers });
    expect(res.statusCode, res.body).toBe(200);
    const job = res.json();
    if (job.status !== "queued" && job.status !== "running") return job;
    await sleep(10);
  }
  throw new Error(`job ${id} did not finish`);
}

const OPTIONS: SttOptions = {
  task: "transcribe",
  model: "whisper-1",
  engineId: null,
  format: "json",
  granularities: [],
  diarize: false,
  numSpeakers: null,
  tagEvents: false,
  redact: false,
  store: true,
  language: null,
  keyterms: [],
  prompt: null,
  entityValues: [],
};

describe("jobs in local mode", () => {
  let app: FastifyInstance;
  let inference: FakeInference;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "swar-jobs-"));
    inference = new FakeInference();
    app = await buildApp(
      { ...loadConfig({ SWAR_UPLOAD_DIR: dir }), logLevel: "silent" },
      { inference, jobPollMs: 0 },
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("answers 202 at once and keeps the result for any format", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form(
        { async: "true", response_format: "json" },
        { name: "memo.wav", data: Buffer.from("RIFFmemo") },
      ),
    });
    expect(res.statusCode, res.body).toBe(202);
    const created = res.json();
    expect(created).toMatchObject({
      object: "transcription.job",
      filename: "memo.wav",
      size_bytes: 8,
    });
    expect(res.headers.location).toBe(`/v1/audio/transcriptions/jobs/${created.id}`);

    const job = await settle(app, created.id);
    expect(job.status).toBe("completed");
    expect(job.result).toEqual({ text: "Hello world. Second sentence." });
    expect(job.started_at).not.toBeNull();
    // Jobs always ask for word timings, so subtitles can be had later.
    expect(inference.transcribeCalls.at(-1)?.wordTimestamps).toBe(true);
    expect(inference.transcribeCalls.at(-1)?.audio.toString()).toBe("RIFFmemo");

    const srt = await app.inject({
      url: `/v1/audio/transcriptions/jobs/${created.id}/result?response_format=srt`,
    });
    expect(srt.statusCode).toBe(200);
    expect(srt.headers["content-type"]).toContain("application/x-subrip");
    expect(srt.body).toContain("00:00:00,100 --> ");
    const json = await app.inject({ url: `/v1/audio/transcriptions/jobs/${created.id}/result` });
    expect(json.json()).toEqual({ text: "Hello world. Second sentence." });

    // The media is removed right after the job is marked done.
    await vi.waitFor(async () =>
      expect((await readdir(join(dir, "jobs"))).filter((n) => n.startsWith(created.id))).toEqual(
        [],
      ),
    );

    const list = await app.inject({ url: "/v1/audio/transcriptions/jobs?status=completed" });
    expect(list.json().data.map((j: { id: string }) => j.id)).toContain(created.id);

    const del = await app.inject({
      method: "DELETE",
      url: `/v1/audio/transcriptions/jobs/${created.id}`,
    });
    expect(del.statusCode).toBe(204);
    const gone = await app.inject({ url: `/v1/audio/transcriptions/jobs/${created.id}` });
    expect(gone.statusCode).toBe(404);
  });

  it("transcribes a large resumable upload, compacted first", async () => {
    const size = DIRECT_UPLOAD_BYTES + 512;
    const up = await app.inject({
      method: "POST",
      url: "/v1/uploads",
      headers: {
        "tus-resumable": "1.0.0",
        "upload-length": String(size),
        "upload-metadata": encodeMetadata({ filename: "talk.mp4" }),
      },
    });
    const url = String(up.headers.location);
    await app.inject({
      method: "PATCH",
      url,
      headers: {
        "tus-resumable": "1.0.0",
        "upload-offset": "0",
        "content-type": "application/offset+octet-stream",
      },
      payload: Buffer.alloc(size, 3),
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/translations",
      ...form({ async: "true", upload_id: url.split("/").pop() as string, response_format: "vtt" }),
    });
    expect(res.statusCode, res.body).toBe(202);
    const job = await settle(app, res.json().id);
    expect(job).toMatchObject({ status: "completed", task: "translate", filename: "talk.mp4" });
    expect(typeof job.result).toBe("string");
    expect(job.result).toMatch(/^WEBVTT/);
    expect(inference.prepared.at(-1)?.length).toBe(size);
    const call = inference.transcribeCalls.at(-1);
    expect(call?.task).toBe("translate");
    expect(call?.timeoutMs).toBe(300_000 + 120 * 2_000);
    // The upload itself is still usable.
    const head = await app.inject({ method: "HEAD", url, headers: { "tus-resumable": "1.0.0" } });
    expect(head.statusCode).toBe(200);
  });

  it("validates before queueing, and records failures", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ async: "true", num_speakers: "2" }, { name: "a.wav", data: Buffer.from("x") }),
    });
    expect(bad.statusCode).toBe(400);

    inference.failWith = new InferenceError("unsupported audio", grpc.status.INVALID_ARGUMENT);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...form({ async: "true" }, { name: "junk.bin", data: Buffer.from("junk") }),
      });
      const job = await settle(app, res.json().id);
      expect(job).toMatchObject({ status: "failed", error: "unsupported audio", result: null });
      const result = await app.inject({ url: `/v1/audio/transcriptions/jobs/${job.id}/result` });
      expect(result.statusCode).toBe(409);
      expect(result.json().detail).toContain("failed: unsupported audio");
    } finally {
      inference.failWith = null;
    }
  });

  it("puts a job back in the queue after a transient worker error", async () => {
    inference.failWith = new InferenceError("worker restarting", grpc.status.UNAVAILABLE);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...form({ async: "true" }, { name: "b.wav", data: Buffer.from("RIFF") }),
      });
      const id = res.json().id;
      let job = res.json();
      for (let i = 0; i < 100 && !(job.status === "queued" && job.error); i++) {
        await sleep(10);
        job = (await app.inject({ url: `/v1/audio/transcriptions/jobs/${id}` })).json();
      }
      expect(job).toMatchObject({ status: "queued", attempts: 1, error: "worker restarting" });
      const cancel = await app.inject({
        method: "DELETE",
        url: `/v1/audio/transcriptions/jobs/${id}`,
      });
      expect(cancel.statusCode).toBe(204);
      const after = await app.inject({ url: `/v1/audio/transcriptions/jobs/${id}` });
      expect(after.json().status).toBe("canceled");
    } finally {
      inference.failWith = null;
    }
  });
});

describe("JobRunner", () => {
  it("fails a job interrupted too often, discards results of canceled jobs, sweeps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "swar-runner-"));
    const store = new MemoryJobStore();
    const inference = new FakeInference();
    const events: string[] = [];
    const runner = new JobRunner({
      store,
      dir,
      inference,
      log: quiet,
      concurrency: 1,
      resultTtlMs: 60_000,
      pollMs: 0,
      maxAttempts: 2,
      onEvent: (_job, type) => events.push(type),
    });
    await runner.ensureDir();
    const make = async () => {
      const id = newJobId();
      await writeFile(runner.mediaPath(id), "RIFF");
      return store.create({
        id,
        workspaceId: null,
        owner: "local",
        userId: null,
        principal: { kind: "anonymous", workspaceId: null, scopes: ["*"] },
        options: OPTIONS,
        filename: "a.wav",
        mimeType: "audio/wav",
        sizeBytes: 4,
        expiresAt: new Date(Date.now() + 60_000),
      });
    };

    // A runner that died twice mid-job (its lease ran out each time).
    const crashed = await make();
    for (let i = 0; i < 2; i++) {
      const claimed = await store.claim(-1);
      expect(claimed?.id).toBe(crashed.id);
    }
    expect(await runner.next()).toBe(true);
    expect((await store.get(crashed.id))?.status).toBe("failed");
    expect(events).toEqual(["transcription.job.failed"]);

    // Canceled while the worker was busy: the late transcript is dropped.
    const canceled = await make();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const original = inference.transcribe.bind(inference);
    inference.transcribe = async (input) => {
      await gate;
      return original(input);
    };
    const run = runner.next();
    await sleep(20);
    await store.cancel(canceled.id, new Date(Date.now() + 60_000));
    release();
    await run;
    expect(await store.get(canceled.id)).toMatchObject({ status: "canceled", result: null });
    expect(events).toEqual(["transcription.job.failed"]);

    // Expired jobs and orphaned media are swept; fresh orphans are left for a moment.
    await writeFile(join(dir, `${newJobId()}.bin`), "old");
    const fresh = `${newJobId()}.bin`;
    await writeFile(join(dir, fresh), "new");
    const names = await readdir(dir);
    for (const n of names) {
      if (n !== fresh) await utimes(join(dir, n), new Date(0), new Date(0));
    }
    expect(await runner.sweep(new Date(Date.now() + 3_600_000))).toBe(2);
    expect(await readdir(dir)).toEqual([fresh]);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("jobs in Postgres", () => {
  let testDb: TestDatabase;
  let app: FastifyInstance;
  let dir: string;
  const origin = { origin: "http://localhost:8080" };

  beforeAll(async () => {
    testDb = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), "swar-jobs-pg-"));
    app = await buildApp(
      {
        ...loadConfig({
          SWAR_DATABASE_URL: testDb.url,
          SWAR_SIGNUP: "open",
          SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
          SWAR_PUBLIC_URL: "http://localhost:8080",
          SWAR_UPLOAD_DIR: dir,
        }),
        logLevel: "silent" as const,
      },
      {
        inference: new FakeInference(),
        database: testDb.database,
        webhookPollMs: 0,
        jobPollMs: 0,
        blobStore: new FsBlobStore(join(dir, "blobs")),
      },
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await testDb.drop();
    await rm(dir, { recursive: true, force: true });
  });

  async function signUp(email: string): Promise<Headers> {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: origin,
      payload: { email, password: "correct horse battery", name: email.split("@")[0] },
    });
    expect(res.statusCode, res.body).toBe(200);
    const raw = res.headers["set-cookie"];
    const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
    return { cookie: list.map((c) => c.split(";")[0]).join("; "), ...origin };
  }

  it("runs a job for its owner, keeps it in history and hides it from others", async () => {
    const asha = await signUp("jobs-asha@example.com");
    const ravi = await signUp("jobs-ravi@example.com");
    const body = form({ async: "true" }, { name: "call.wav", data: Buffer.from("RIFFcall") });
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      payload: body.payload,
      headers: { ...asha, ...body.headers },
    });
    expect(res.statusCode, res.body).toBe(202);
    const job = await settle(app, res.json().id, asha);
    expect(job.status).toBe("completed");
    expect(job.history_item_id).toBeTruthy();
    const [kept] = await testDb.database.db.select().from(generation);
    expect(kept).toMatchObject({ id: job.history_item_id, kind: "stt", text: job.result.text });

    for (const url of [
      `/v1/audio/transcriptions/jobs/${job.id}`,
      `/v1/audio/transcriptions/jobs/${job.id}/result`,
    ]) {
      expect((await app.inject({ url, headers: ravi })).statusCode).toBe(404);
    }
    const theirs = await app.inject({ url: "/v1/audio/transcriptions/jobs", headers: ravi });
    expect(theirs.json().data).toEqual([]);
  });

  it("lets only one replica claim a job, and takes over an expired lease", async () => {
    const store = new PostgresJobStore(testDb.database.db);
    const id = newJobId();
    await store.create({
      id,
      workspaceId: null,
      owner: "local",
      userId: null,
      principal: { kind: "anonymous" },
      options: OPTIONS,
      filename: "x.wav",
      mimeType: "audio/wav",
      sizeBytes: 1,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const [a, b] = await Promise.all([store.claim(60_000), store.claim(60_000)]);
    const winner = a ?? b;
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(winner?.id).toBe(id);
    expect(await store.claim(60_000)).toBeNull();
    // The winner's lease lapses (it crashed): another replica takes the job.
    expect(await store.extend(id, winner?.claim as string, -1_000)).toBe(true);
    const again = await store.claim(60_000);
    expect(again).toMatchObject({ id, attempts: 2 });
    // The first claim no longer counts.
    expect(
      await store.finish(id, winner?.claim as string, {
        status: "failed",
        error: "x",
        expiresAt: new Date(),
      }),
    ).toBe(false);
    expect(
      await store.finish(id, again?.claim as string, {
        status: "failed",
        error: "y",
        expiresAt: new Date(0),
      }),
    ).toBe(true);
    expect(await store.prune()).toEqual([id]);
  });
});

const noop = () => {};
const quiet = {
  info: noop,
  warn: noop,
  error: noop,
  debug: noop,
  child: () => quiet,
} as unknown as FastifyBaseLogger;

describe("JobRunner access", () => {
  it("fails a queued job whose submitter lost access", async () => {
    const dir = await mkdtemp(join(tmpdir(), "swar-runner-"));
    const store = new MemoryJobStore();
    const inference = new FakeInference();
    const events: string[] = [];
    const runner = new JobRunner({
      store,
      dir,
      inference,
      log: quiet,
      concurrency: 1,
      resultTtlMs: 60_000,
      pollMs: 0,
      allowed: async (p) => p.kind !== "user",
      onEvent: (_job, type) => events.push(type),
    });
    await runner.ensureDir();
    const id = newJobId();
    await writeFile(runner.mediaPath(id), "RIFF");
    await store.create({
      id,
      workspaceId: "w",
      owner: "user:u",
      userId: "u",
      principal: { kind: "user", userId: "u", workspaceId: "w", scopes: ["*"] },
      options: OPTIONS,
      filename: "a.wav",
      mimeType: "audio/wav",
      sizeBytes: 4,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await runner.next()).toBe(true);
    const job = await store.get(id);
    expect(job).toMatchObject({ status: "failed" });
    expect(job?.error).toMatch(/no longer has access/);
    expect(inference.transcribeCalls).toHaveLength(0);
    expect(events).toEqual(["transcription.job.failed"]);
    await rm(dir, { recursive: true, force: true });
  });
});

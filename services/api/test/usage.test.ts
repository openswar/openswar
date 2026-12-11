// SPDX-License-Identifier: AGPL-3.0-or-later
// Usage metering against a real ClickHouse (compose by default) and Postgres.
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { ClickHouseUsageStore, type UsageEvent } from "../src/usage/store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference, invalidArgument } from "./fake-inference.js";

const CH_URL = process.env.SWAR_TEST_CLICKHOUSE_URL ?? "http://127.0.0.1:8123";
const CH_USER = process.env.SWAR_TEST_CLICKHOUSE_USER ?? "swar";
const CH_PASSWORD = process.env.SWAR_TEST_CLICKHOUSE_PASSWORD ?? "swar-dev-only";
const database = `swar_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

let store: ClickHouseUsageStore;
let app: FastifyInstance;
let testDb: TestDatabase;
const inference = new FakeInference();

async function dropDatabase() {
  await fetch(`${CH_URL}/?database=default`, {
    method: "POST",
    headers: { "X-ClickHouse-User": CH_USER, "X-ClickHouse-Key": CH_PASSWORD },
    body: `DROP DATABASE IF EXISTS ${database}`,
  });
}

beforeAll(async () => {
  store = await ClickHouseUsageStore.connect({
    url: CH_URL,
    user: CH_USER,
    password: CH_PASSWORD,
    database,
    retentionDays: 400,
    flushIntervalMs: 60_000,
  });
  testDb = await createTestDatabase();
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: "http://localhost:8080",
      }),
      logLevel: "silent",
    },
    { inference, database: testDb.database, usageStore: store },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await dropDatabase();
});

/** onResponse runs after inject resolves; give it a tick, then write the queue. */
async function settle() {
  await sleep(20);
  await store.flush();
}

async function signUp(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:8080" },
    payload: { email, password: "correct horse battery", name: "Tester" },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookies = res.headers["set-cookie"];
  const list = Array.isArray(cookies) ? cookies : [cookies ?? ""];
  return list.map((c) => c.split(";")[0]).join("; ");
}

function multipart(fields: Record<string, string>, file: Buffer) {
  const boundary = "----swarusage";
  const parts: Buffer[] = Object.entries(fields).map(([name, v]) =>
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${v}\r\n`),
  );
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    ),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const event = (over: Partial<UsageEvent>): UsageEvent => ({
  id: crypto.randomUUID(),
  ts: new Date(),
  workspaceId: "ws-store",
  apiKeyId: null,
  userId: "u1",
  kind: "tts",
  model: "tts-1",
  engineId: null,
  characters: 10,
  audioSeconds: 1.5,
  status: 200,
  latencyMs: 120,
  ...over,
});

describe("ClickHouseUsageStore", () => {
  it("aggregates per period and kind, counting usage only for successful requests", async () => {
    // Recent days: older rows would fall outside the table's retention TTL.
    const today = new Date();
    const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const start = (d: number) => new Date(midnight - (3 - d) * 86_400_000);
    const day = (d: number) => new Date(start(d).getTime() + 12 * 3_600_000);
    store.record(event({ ts: day(1) }));
    store.record(event({ ts: day(1), characters: 5 }));
    store.record(event({ ts: day(1), status: 500, characters: 99 }));
    store.record(event({ ts: day(1), workspaceId: "ws-keyed", apiKeyId: "k1", characters: 7 }));
    store.record(event({ ts: day(1), workspaceId: "ws-keyed", apiKeyId: "k2", characters: 40 }));
    store.record(event({ ts: day(2), kind: "stt", characters: 0, audioSeconds: 30 }));
    store.record(event({ ts: day(2), workspaceId: "other" }));
    await store.flush();

    const buckets = await store.summary({
      workspaceId: "ws-store",
      from: day(1),
      to: day(3),
      granularity: "day",
    });
    expect(buckets).toEqual([
      {
        period: start(1),
        kind: "tts",
        requests: 3,
        errors: 1,
        characters: 15,
        audioSeconds: 3,
      },
      {
        period: start(2),
        kind: "stt",
        requests: 1,
        errors: 0,
        characters: 0,
        audioSeconds: 30,
      },
    ]);

    // One key's usage, for per-key quotas.
    const keyed = await store.summary({
      workspaceId: "ws-keyed",
      apiKeyId: "k1",
      from: day(1),
      to: day(3),
      granularity: "day",
    });
    expect(keyed.map((b) => b.characters)).toEqual([7]);
  });

  it("pages the request log newest first", async () => {
    const base = Date.now() - 3_600_000;
    const ids = [0, 1, 2, 3, 4].map((i) => {
      const e = event({ workspaceId: "ws-log", ts: new Date(base + i * 1000) });
      store.record(e);
      return e.id;
    });
    await store.flush();
    const first = await store.requests({ workspaceId: "ws-log", limit: 3 });
    expect(first.map((e) => e.id)).toEqual([ids[4], ids[3], ids[2]]);
    expect(first[0]?.ts).toEqual(new Date(base + 4000));
    const last = first.at(-1);
    const rest = await store.requests({
      workspaceId: "ws-log",
      limit: 3,
      ...(last ? { before: { ts: last.ts, id: last.id } } : {}),
    });
    expect(rest.map((e) => e.id)).toEqual([ids[1], ids[0]]);
  });

  it("erases one workspace's events and nobody else's", async () => {
    const mine = Array.from({ length: 3 }, () => event({ workspaceId: "ws-erase" }));
    const theirs = event({ workspaceId: "ws-keep" });
    for (const e of [...mine, theirs]) store.record(e);
    await store.flush();
    expect(await store.requests({ workspaceId: "ws-erase", limit: 10 })).toHaveLength(3);
    // A queued, unflushed event goes too.
    store.record(event({ workspaceId: "ws-erase" }));
    await store.erase("ws-erase");
    expect(await store.requests({ workspaceId: "ws-erase", limit: 10 })).toEqual([]);
    expect((await store.requests({ workspaceId: "ws-keep", limit: 10 })).map((e) => e.id)).toEqual([
      theirs.id,
    ]);
  });

  it("keeps events queued while ClickHouse is unreachable", async () => {
    const broken = await ClickHouseUsageStore.connect({
      url: CH_URL,
      user: CH_USER,
      password: CH_PASSWORD,
      database,
      retentionDays: 400,
      flushIntervalMs: 60_000,
    });
    // Point it at a closed port after setup.
    (broken as unknown as { opts: { url: string } }).opts.url = "http://127.0.0.1:1";
    const warnings: string[] = [];
    (broken as unknown as { opts: { log: unknown } }).opts.log = {
      warn: (_: object, msg: string) => warnings.push(msg),
    };
    broken.record(event({ workspaceId: "ws-retry" }));
    await broken.flush();
    expect(warnings).toEqual(["usage flush failed"]);
    (broken as unknown as { opts: { url: string } }).opts.url = CH_URL;
    await broken.close();
    const rows = await store.requests({ workspaceId: "ws-retry", limit: 10 });
    expect(rows).toHaveLength(1);
  });
});

describe("usage API", () => {
  it("meters speech and transcription and serves the summary and request log", async () => {
    const cookie = await signUp("usage-a@example.com");
    const speech = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { cookie },
      payload: { model: "tts-1", input: "Hello usage", voice: "alloy", response_format: "wav" },
    });
    expect(speech.statusCode).toBe(200);
    const form = multipart({ model: "whisper-1" }, Buffer.from("RIFF...."));
    const stt = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      payload: form.payload,
      headers: { cookie, ...form.headers },
    });
    expect(stt.statusCode, stt.body).toBe(200);
    inference.failWith = invalidArgument("unknown voice 'nope'");
    const failed = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { cookie },
      payload: { model: "tts-1", input: "Not counted", voice: "nope" },
    });
    inference.failWith = null;
    expect(failed.statusCode).toBe(400);
    await settle();

    const summary = await app.inject({ method: "GET", url: "/v1/usage", headers: { cookie } });
    expect(summary.statusCode, summary.body).toBe(200);
    const body = summary.json();
    expect(body.granularity).toBe("day");
    expect(body.totals).toEqual({
      requests: 3,
      errors: 1,
      characters: "Hello usage".length + "Hello world. Second sentence.".length,
      audio_seconds: 0.5 + 3.2,
    });

    const log = await app.inject({
      method: "GET",
      url: "/v1/usage/requests?limit=2",
      headers: { cookie },
    });
    expect(log.statusCode).toBe(200);
    const page = log.json();
    expect(page.data).toHaveLength(2);
    expect(page.data[0]).toMatchObject({ kind: "tts", status: 400, model: "tts-1" });
    expect(page.data[1]).toMatchObject({ kind: "stt", status: 200, model: "whisper-1" });
    expect(page.next_cursor).toBeTruthy();
    const next = await app.inject({
      method: "GET",
      url: `/v1/usage/requests?limit=2&cursor=${page.next_cursor}`,
      headers: { cookie },
    });
    expect(next.json().data).toMatchObject([
      { kind: "tts", status: 200, characters: 11, audio_seconds: 0.5 },
    ]);
    expect(next.json().next_cursor).toBeNull();
  });

  it("enforces the usage scope and keeps workspaces apart", async () => {
    const cookie = await signUp("usage-b@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/v1/api-keys",
      headers: { cookie },
      payload: { name: "audio only", scopes: ["audio"] },
    });
    const key = (created.json() as { secret: string }).secret;
    const speech = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${key}` },
      payload: { model: "tts-1", input: "Key usage", voice: "alloy" },
    });
    expect(speech.statusCode).toBe(200);
    await settle();
    const denied = await app.inject({
      method: "GET",
      url: "/v1/usage",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(denied.statusCode).toBe(403);
    const log = await app.inject({ method: "GET", url: "/v1/usage/requests", headers: { cookie } });
    const data = log.json().data;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ characters: 9, user_id: null });
    expect(data[0].api_key_id).toBe((created.json() as { id: string }).id);
  });

  it("validates ranges and cursors", async () => {
    const cookie = await signUp("usage-c@example.com");
    const wide = await app.inject({
      method: "GET",
      url: "/v1/usage?granularity=hour&from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z",
      headers: { cookie },
    });
    expect(wide.statusCode).toBe(400);
    const backwards = await app.inject({
      method: "GET",
      url: "/v1/usage?from=2026-03-01T00:00:00Z&to=2026-01-01T00:00:00Z",
      headers: { cookie },
    });
    expect(backwards.statusCode).toBe(400);
    const cursor = await app.inject({
      method: "GET",
      url: "/v1/usage/requests?cursor=bogus",
      headers: { cookie },
    });
    expect(cursor.statusCode).toBe(400);
  });
});

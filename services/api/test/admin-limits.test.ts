// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator overrides of workspace limits and per-key caps, against a real Postgres.
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const OPERATOR = "operator-key-for-limit-tests-0123456789";
const origin = { origin: "http://localhost:8080" };
const operator = { authorization: `Bearer ${OPERATOR}` };

let app: FastifyInstance;
let testDb: TestDatabase;
let owner: Record<string, string>;
let workspaceId: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const config = {
    ...loadConfig({
      SWAR_DATABASE_URL: testDb.url,
      SWAR_SIGNUP: "open",
      SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
      SWAR_PUBLIC_URL: "http://localhost:8080",
      SWAR_API_KEYS: OPERATOR,
      SWAR_RATE_LIMIT_RPM: "600",
      SWAR_QUOTA_TTS_CHARACTERS: "1000",
    }),
    logLevel: "silent" as const,
  };
  app = await buildApp(config, { inference: new FakeInference(), database: testDb.database });
  await app.ready();
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: origin,
    payload: { email: "limits@example.com", password: "correct horse battery", name: "L" },
  });
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
  owner = { cookie: list.map((c) => c.split(";")[0]).join("; ") };
  workspaceId = (await app.inject({ url: "/v1/workspace", headers: owner })).json().id;
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

function call(
  headers: Record<string, string>,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) {
  return app.inject({
    method,
    url,
    headers: { ...headers, ...origin },
    ...(payload ? { payload } : {}),
  });
}

const speak = (secret: string, input: string) =>
  call({ authorization: `Bearer ${secret}` }, "POST", "/v1/audio/speech", {
    model: "tts-1",
    input,
    voice: "alloy",
    response_format: "wav",
  });

describe("workspace limit overrides", () => {
  it("are set, applied and reset by the operator", async () => {
    const before = await call(operator, "GET", `/v1/admin/workspaces/${workspaceId}/limits`);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toMatchObject({
      defaults: { requests_per_minute: 600, tts_characters: 1000, stt_seconds: 0 },
      overrides: null,
      effective: { overridden: false, quotas: { tts_characters: { limit: 1000 } } },
    });

    const set = await call(operator, "PUT", `/v1/admin/workspaces/${workspaceId}/limits`, {
      requests_per_minute: 1200,
      tts_characters: 0,
      stt_seconds: 3600,
      note: "Enterprise pilot",
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({
      overrides: { requests_per_minute: 1200, concurrency: null, note: "Enterprise pilot" },
      effective: {
        overridden: true,
        requests_per_minute: 1200,
        quotas: { tts_characters: { limit: null }, stt_seconds: { limit: 3600 } },
      },
    });

    // The workspace sees it (same replica: no wait for the cache).
    const mine = await call(owner, "GET", "/v1/limits");
    expect(mine.json()).toMatchObject({ requests_per_minute: 1200, overridden: true });

    const listed = await call(operator, "GET", "/v1/admin/workspaces?limit=200");
    const row = listed.json().data.find((w: { id: string }) => w.id === workspaceId);
    expect(row).toMatchObject({ members: 1, limits: { stt_seconds: 3600 } });
    const name = row.name as string;
    const searched = await call(
      operator,
      "GET",
      `/v1/admin/workspaces?q=${encodeURIComponent(name.slice(0, 4))}`,
    );
    expect(searched.json().data.map((w: { id: string }) => w.id)).toContain(workspaceId);

    const { data } = (
      await call(owner, "GET", "/v1/audit-log?action=workspace.limits_updated")
    ).json();
    expect(data[0]).toMatchObject({
      actor: { type: "operator" },
      metadata: { requests_per_minute: 1200, tts_characters: 0 },
    });

    expect(
      (await call(operator, "DELETE", `/v1/admin/workspaces/${workspaceId}/limits`)).statusCode,
    ).toBe(204);
    expect((await call(owner, "GET", "/v1/limits")).json()).toMatchObject({
      requests_per_minute: 600,
      overridden: false,
    });
  });

  it("cannot be changed by workspace members or their keys", async () => {
    const asOwner = await call(owner, "PUT", `/v1/admin/workspaces/${workspaceId}/limits`, {
      requests_per_minute: 0,
    });
    expect(asOwner.statusCode).toBe(403);
    const key = (await call(owner, "POST", "/v1/api-keys", { name: "full", scopes: ["*"] })).json();
    const asKey = await call(
      { authorization: `Bearer ${key.secret}` },
      "GET",
      "/v1/admin/workspaces",
    );
    expect(asKey.statusCode).toBe(403);
    expect((await call(operator, "GET", "/v1/admin/workspaces/nope/limits")).statusCode).toBe(404);
    // No SWAR_INFERENCE_CAPACITY here: the queue is off.
    expect((await call(operator, "GET", "/v1/admin/queue")).json()).toEqual({
      enabled: false,
      capacity: 0,
      running: 0,
      waiting: 0,
      workspaces: [],
    });
    expect((await call(owner, "GET", "/v1/admin/queue")).statusCode).toBe(403);
  });
});

describe("API key caps", () => {
  it("limit one key on top of the workspace, and can be changed", async () => {
    const created = await call(owner, "POST", "/v1/api-keys", {
      name: "demo",
      scopes: ["audio", "usage"],
      limits: { requests_per_minute: 30, tts_characters: 10 },
    });
    expect(created.statusCode, created.body).toBe(201);
    const key = created.json();
    expect(key.limits).toEqual({ requests_per_minute: 30, tts_characters: 10, stt_seconds: null });

    const first = await speak(key.secret, "Hello there!"); // 12 chars, 0 used before
    expect(first.statusCode).toBe(200);
    expect(first.headers["x-ratelimit-limit-requests"]).toBe("30");
    const over = await speak(key.secret, "Hi");
    expect(over.statusCode).toBe(429);
    expect(over.json().detail).toMatch(/This API key has used/);

    const limits = (
      await call({ authorization: `Bearer ${key.secret}` }, "GET", "/v1/limits")
    ).json();
    expect(limits.key).toMatchObject({
      requests_per_minute: 30,
      quotas: { tts_characters: { limit: 10, used: 12 } },
    });
    expect(limits.quotas.tts_characters).toMatchObject({ limit: 1000, used: 12 });

    // Raising the cap takes effect on the next request.
    const patched = await call(owner, "PATCH", `/v1/api-keys/${key.id}`, {
      limits: { tts_characters: null },
    });
    expect(patched.json().limits).toEqual({
      requests_per_minute: 30,
      tts_characters: null,
      stt_seconds: null,
    });
    expect((await speak(key.secret, "Hi")).statusCode).toBe(200);

    const listed = (await call(owner, "GET", "/v1/api-keys")).json();
    expect(
      listed.data.find((k: { id: string }) => k.id === key.id).limits.requests_per_minute,
    ).toBe(30);
    const bad = await call(owner, "PATCH", `/v1/api-keys/${key.id}`, {
      limits: { requests_per_minute: 0 },
    });
    expect(bad.statusCode).toBe(400);
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace policies: engine allowlist, cloud history and the client-facing switches.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };
type Headers = Record<string, string>;
let app: FastifyInstance;
let testDb: TestDatabase;
let dataDir: string;
let owner: Headers;

beforeAll(async () => {
  testDb = await createTestDatabase();
  dataDir = await mkdtemp(join(tmpdir(), "swar-policy-"));
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: "http://localhost:8080",
      }),
      logLevel: "silent" as const,
    },
    {
      inference: new FakeInference(),
      database: testDb.database,
      blobStore: new FsBlobStore(dataDir),
    },
  );
  await app.ready();
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: origin,
    payload: { email: "policy-owner@example.com", password: "correct horse battery", name: "P" },
  });
  const raw = res.headers["set-cookie"];
  owner = {
    cookie: (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(";")[0]).join("; "),
  };
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(dataDir, { recursive: true, force: true });
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, headers: { ...owner, ...origin }, ...(payload ? { payload } : {}) });
const speak = (model: string) =>
  call("POST", "/v1/audio/speech", {
    model,
    input: "Hello",
    voice: "alloy",
    response_format: "wav",
  });
const stored = async () =>
  (await readdir(dataDir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile())
    .length;

describe("workspace policy", () => {
  it("starts permissive and is readable by clients", async () => {
    const res = await call("GET", "/v1/policy");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      engine_allowlist: null,
      cloud_history: true,
      context_awareness: true,
      app_blocklist: [],
      training_lock: false,
    });
  });

  it("limits engines to the approved list", async () => {
    expect((await speak("tts-1")).statusCode).toBe(200);
    const put = await call("PUT", "/v1/workspace/policy", { engine_allowlist: ["kokoro-82m"] });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().engine_allowlist).toEqual(["kokoro-82m"]);

    const alias = await speak("tts-1");
    expect(alias.statusCode).toBe(403);
    expect(alias.json().detail).toMatch(/only allows these engines: kokoro-82m/);
    expect((await speak("other-engine")).statusCode).toBe(403);
    expect((await speak("kokoro-82m")).statusCode).toBe(200);

    // Clearing the list lifts the limit.
    await call("PUT", "/v1/workspace/policy", {});
    expect((await speak("tts-1")).statusCode).toBe(200);
  });

  it("keeps nothing in history when cloud history is off", async () => {
    await call("PUT", "/v1/workspace/policy", { cloud_history: false });
    const before = await stored();
    expect((await speak("tts-1")).statusCode).toBe(200);
    expect(await stored()).toBe(before);
    expect((await call("GET", "/v1/policy")).json().cloud_history).toBe(false);

    await call("PUT", "/v1/workspace/policy", { cloud_history: true });
    expect((await speak("tts-1")).statusCode).toBe(200);
    expect(await stored()).toBeGreaterThan(before);
  });

  it("stores client switches, records the change and rejects bad input", async () => {
    const body = {
      context_awareness: false,
      notes: false,
      app_blocklist: ["com.1password.1password"],
      training_lock: true,
    };
    const put = await call("PUT", "/v1/workspace/policy", body);
    expect(put.statusCode, put.body).toBe(200);
    const read = (await call("GET", "/v1/workspace/policy")).json();
    expect(read).toMatchObject({ ...body, transforms: true, mute: true });
    expect(read.updated_at).toBeTruthy();

    const audit = (await call("GET", "/v1/audit-log?action=workspace.policy_updated")).json();
    expect(audit.events?.length ?? audit.data?.length).toBeGreaterThan(0);

    expect((await call("PUT", "/v1/workspace/policy", { app_blocklist: [""] })).statusCode).toBe(
      400,
    );
  });
});

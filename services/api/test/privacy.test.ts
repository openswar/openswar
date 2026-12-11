// SPDX-License-Identifier: AGPL-3.0-or-later
// Retention, export and deletion of workspace data, against Postgres and a filesystem store.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { auditEvent, generation, organization } from "../src/db/schema.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };
let app: FastifyInstance;
let testDb: TestDatabase;
let dataDir: string;
let owner: Record<string, string>;
let workspaceId: string;
let slug: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  dataDir = await mkdtemp(join(tmpdir(), "swar-privacy-"));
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
    payload: { email: "privacy@example.com", password: "correct horse battery", name: "P" },
  });
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
  owner = { cookie: list.map((c) => c.split(";")[0]).join("; ") };
  const ws = (await app.inject({ url: "/v1/workspace", headers: owner })).json();
  workspaceId = ws.id;
  slug = ws.slug;
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(dataDir, { recursive: true, force: true });
});

const call = (
  headers: Record<string, string>,
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: object,
) =>
  app.inject({ method, url, headers: { ...headers, ...origin }, ...(payload ? { payload } : {}) });

const speak = () =>
  call(owner, "POST", "/v1/audio/speech", {
    model: "tts-1",
    input: "Private words",
    voice: "alloy",
    response_format: "wav",
  });

const files = async () =>
  (await readdir(dataDir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile());
const historyCount = async () => (await call(owner, "GET", "/v1/history")).json().data.length;

describe("history retention", () => {
  it("keeps nothing with zero retention and deletes what was there", async () => {
    expect((await call(owner, "GET", "/v1/workspace/privacy")).json()).toMatchObject({
      history_retention_days: null,
    });
    expect((await speak()).statusCode).toBe(200);
    expect(await historyCount()).toBe(1);

    const set = await call(owner, "PUT", "/v1/workspace/privacy", { history_retention_days: 0 });
    expect(set.statusCode, set.body).toBe(200);
    expect(await historyCount()).toBe(0);
    expect(await files()).toHaveLength(0);

    // New generations still stream to the caller but are not stored.
    const res = await speak();
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("RIFFfake-audio");
    expect(await historyCount()).toBe(0);
    expect(await files()).toHaveLength(0);
    expect(
      (await call(owner, "GET", "/v1/audit-log?action=workspace.privacy_updated")).json().data[0],
    ).toMatchObject({ metadata: { history_retention_days: 0 } });
  });

  it("deletes items older than N days, files included", async () => {
    await call(owner, "PUT", "/v1/workspace/privacy", { history_retention_days: null });
    await speak();
    await speak();
    const [old] = (await call(owner, "GET", "/v1/history")).json().data;
    await testDb.database.db
      .update(generation)
      .set({ createdAt: new Date(Date.now() - 10 * 86_400_000) })
      .where(eq(generation.id, old.id));
    expect(await files()).toHaveLength(2);

    await call(owner, "PUT", "/v1/workspace/privacy", { history_retention_days: 7 });
    const left = (await call(owner, "GET", "/v1/history")).json().data;
    expect(left).toHaveLength(1);
    expect(left[0].id).not.toBe(old.id);
    expect(await files()).toHaveLength(1);

    const bad = await call(owner, "PUT", "/v1/workspace/privacy", { history_retention_days: -1 });
    expect(bad.statusCode).toBe(400);
  });
});

describe("export and deletion", () => {
  it("exports the workspace without secrets, for the owner only", async () => {
    const key = (
      await call(owner, "POST", "/v1/api-keys", { name: "export-me", scopes: ["*"] })
    ).json();
    const res = await call(owner, "GET", "/v1/workspace/export");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-disposition"]).toContain(`workspace-${slug}`);
    const data = JSON.parse(res.body);
    expect(data.workspace).toMatchObject({ id: workspaceId, slug });
    expect(data.members).toMatchObject([{ email: "privacy@example.com", role: "owner" }]);
    expect(data.api_keys.map((k: { name: string }) => k.name)).toContain("export-me");
    expect(data.history).toHaveLength(1);
    expect(data.history[0]).toMatchObject({ text: "Private words", kind: "tts" });
    expect(data.privacy.history_retention_days).toBe(7);
    expect(res.body).not.toContain(key.secret);
    expect(res.body).not.toMatch(/"hash"|secret_ciphertext/);
    expect(
      (await call(owner, "GET", "/v1/audit-log?action=workspace.exported")).json().data,
    ).toHaveLength(1);

    const asKey = { authorization: `Bearer ${key.secret}` };
    expect((await call(asKey, "GET", "/v1/workspace/export")).statusCode).toBe(403);
    expect((await call(asKey, "DELETE", "/v1/workspace", { confirm: slug })).statusCode).toBe(403);
  });

  it("deletes the workspace, its files and its audit log after confirmation", async () => {
    const wrong = await call(owner, "DELETE", "/v1/workspace", { confirm: "nope" });
    expect(wrong.statusCode).toBe(400);
    expect(await files()).toHaveLength(1);

    const done = await call(owner, "DELETE", "/v1/workspace", { confirm: slug });
    expect(done.statusCode, done.body).toBe(204);
    expect(await files()).toHaveLength(0);
    const { db } = testDb.database;
    expect(await db.select().from(organization).where(eq(organization.id, workspaceId))).toEqual(
      [],
    );
    expect(
      await db.select().from(generation).where(eq(generation.workspaceId, workspaceId)),
    ).toEqual([]);
    // The workspace's audit log goes with it; one record of the deletion stays, with no workspace.
    const events = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.action, "workspace.deleted"));
    expect(events).toMatchObject([{ workspaceId: null, targetId: workspaceId }]);
  });
});

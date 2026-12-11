// SPDX-License-Identifier: AGPL-3.0-or-later
// Exporting and erasing one's own account, against Postgres and a filesystem store.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { apiKey, generation, organization, user } from "../src/db/schema.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };
let app: FastifyInstance;
let testDb: TestDatabase;
let dataDir: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  dataDir = await mkdtemp(join(tmpdir(), "swar-me-"));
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
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(dataDir, { recursive: true, force: true });
});

type Headers = Record<string, string>;
const call = (headers: Headers, method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { ...headers, ...origin }, ...(payload ? { payload } : {}) });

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
  return { cookie: list.map((c) => c.split(";")[0]).join("; ") };
}

const speak = (who: Headers) =>
  call(who, "POST", "/v1/audio/speech", {
    model: "tts-1",
    input: "My own words",
    voice: "alloy",
    response_format: "wav",
  });
const files = async () =>
  (await readdir(dataDir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile());
const emailOf = (e: string) => e;

describe("erasing an account", () => {
  it("deletes a workspace the person is alone in, with its files", async () => {
    const solo = await signUp("solo@example.com");
    await speak(solo);
    expect(await files()).toHaveLength(1);
    const ws = (await call(solo, "GET", "/v1/workspace")).json();

    expect(
      (await call(solo, "DELETE", "/v1/me", { confirm: "wrong@example.com" })).statusCode,
    ).toBe(400);
    const done = await call(solo, "DELETE", "/v1/me", { confirm: "Solo@Example.com" });
    expect(done.statusCode, done.body).toBe(204);

    const { db } = testDb.database;
    expect(
      await db
        .select()
        .from(user)
        .where(eq(user.email, emailOf("solo@example.com"))),
    ).toEqual([]);
    expect(await db.select().from(organization).where(eq(organization.id, ws.id))).toEqual([]);
    expect(await files()).toHaveLength(0);
    // The session died with the account.
    expect((await call(solo, "GET", "/v1/workspace")).statusCode).toBe(401);
  });

  it("will not strand a workspace, and leaves shared ones intact", async () => {
    const boss = await signUp("boss@example.com");
    const ws = (await call(boss, "GET", "/v1/workspace")).json();
    const crew = await signUp("crew@example.com");
    const invite = (
      await call(boss, "POST", "/api/auth/organization/invite-member", {
        email: "crew@example.com",
        role: "admin",
        organizationId: ws.id,
      })
    ).json();
    const { db } = testDb.database;
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, "crew@example.com"));
    expect(
      (
        await call(crew, "POST", "/api/auth/organization/accept-invitation", {
          invitationId: invite.id,
        })
      ).statusCode,
    ).toBe(200);
    await call(crew, "POST", "/api/auth/organization/set-active", { organizationId: ws.id });
    const key = (
      await call(crew, "POST", "/v1/api-keys", { name: "mine", scopes: ["audio"] })
    ).json();
    expect((await speak(crew)).statusCode).toBe(200);

    // The only owner cannot leave while others depend on the workspace.
    const stuck = await call(boss, "DELETE", "/v1/me", { confirm: "boss@example.com" });
    expect(stuck.statusCode).toBe(409);
    expect(stuck.json().detail).toMatch(/only owner/);

    // Export: profile, memberships, personal keys and history, but no secrets.
    const exp = await call(crew, "GET", "/v1/me/export");
    expect(exp.statusCode, exp.body).toBe(200);
    const data = JSON.parse(exp.body);
    expect(data.profile).toMatchObject({ email: "crew@example.com" });
    // Their own starter workspace and the shared one.
    expect(data.workspaces).toHaveLength(2);
    expect(data.workspaces).toContainEqual(expect.objectContaining({ id: ws.id, role: "admin" }));
    const ownWorkspace = data.workspaces.find((w: { role: string }) => w.role === "owner");
    expect(data.api_keys.map((k: { name: string }) => k.name)).toEqual(["mine"]);
    expect(data.history).toMatchObject([{ text: "My own words" }]);
    expect(exp.body).not.toContain(key.secret);
    expect(
      (await call({ authorization: `Bearer ${key.secret}` }, "GET", "/v1/me/export")).statusCode,
    ).toBe(403);

    // A member leaves: the workspace stays, their key stops, their items lose their name.
    expect((await call(crew, "DELETE", "/v1/me", { confirm: "crew@example.com" })).statusCode).toBe(
      204,
    );
    expect(await db.select().from(organization).where(eq(organization.id, ws.id))).toHaveLength(1);
    expect(
      await db.select().from(organization).where(eq(organization.id, ownWorkspace.id)),
    ).toEqual([]);
    const [stored] = await db.select().from(apiKey).where(eq(apiKey.id, key.id));
    expect(stored?.revokedAt).not.toBeNull();
    const [item] = await db.select().from(generation).where(eq(generation.workspaceId, ws.id));
    expect(item).toMatchObject({ createdBy: null });
    expect(
      (await call({ authorization: `Bearer ${key.secret}` }, "GET", "/v1/whoami")).statusCode,
    ).toBe(401);

    // Now the owner is alone and can go.
    expect((await call(boss, "DELETE", "/v1/me", { confirm: "boss@example.com" })).statusCode).toBe(
      204,
    );
    expect(await db.select().from(organization).where(eq(organization.id, ws.id))).toEqual([]);
    expect(await files()).toHaveLength(0);
  });
});

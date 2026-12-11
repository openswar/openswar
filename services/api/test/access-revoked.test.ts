// SPDX-License-Identifier: AGPL-3.0-or-later
// Work that outlives its request — single-use tokens, realtime leases and open speech
// streams — stops once the caller is removed from the workspace or their key is revoked.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import type { WebSocket } from "@fastify/websocket";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { user } from "../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };

let app: FastifyInstance;
let testDb: TestDatabase;
let uploadDir: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const config = {
    ...loadConfig({
      SWAR_DATABASE_URL: testDb.url,
      SWAR_SIGNUP: "open",
      SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
      SWAR_PUBLIC_URL: "http://localhost:8080",
    }),
    logLevel: "silent" as const,
  };
  uploadDir = await mkdtemp(joinPath(tmpdir(), "swar-revoked-"));
  app = await buildApp(
    { ...config, uploadDir },
    {
      inference: new FakeInference(),
      database: testDb.database,
      accessRecheckMs: 50,
    },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(uploadDir, { recursive: true, force: true });
});

async function signUp(email: string): Promise<Record<string, string>> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: origin,
    payload: { email, password: "correct horse battery", name: email.split("@")[0] },
  });
  expect(res.statusCode, res.body).toBe(200);
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
  return { cookie: list.map((c: string) => c.split(";")[0]).join("; ") };
}

async function ok<T = Record<string, unknown>>(
  headers: Record<string, string>,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
): Promise<T> {
  const res = await app.inject({
    method,
    url,
    headers: { ...headers, ...origin },
    ...(payload ? { payload } : {}),
  });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return (res.body ? res.json() : {}) as T;
}

const authorize = (key: string) =>
  app.inject({ url: "/v1/realtime/authorize", headers: { "x-api-key": key } });
const renew = (key: string) =>
  app.inject({ url: "/v1/realtime/renew", headers: { "x-api-key": key } });

describe("access after removal", () => {
  let owner: Record<string, string>;
  let workspaceId: string;

  beforeAll(async () => {
    owner = await signUp("owner@example.com");
    const me = await ok<{ workspace_id: string }>(owner, "GET", "/v1/whoami");
    workspaceId = me.workspace_id;
  });

  async function join(email: string) {
    const cookie = await signUp(email);
    const invitation = await ok<{ id: string }>(
      owner,
      "POST",
      "/api/auth/organization/invite-member",
      { email, role: "member", organizationId: workspaceId },
    );
    await testDb.database.db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    await ok(cookie, "POST", "/api/auth/organization/accept-invitation", {
      invitationId: invitation.id,
    });
    await ok(cookie, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });
    return cookie;
  }

  const remove = (email: string) =>
    ok(owner, "POST", "/api/auth/organization/remove-member", {
      memberIdOrEmail: email,
      organizationId: workspaceId,
    });

  it("refuses a token and a lease once their issuer is removed", async () => {
    const member = await join("tokens@example.com");
    const { token } = await ok<{ token: string }>(member, "POST", "/v1/single-use-tokens", {
      type: "realtime_transcription",
    });
    const opened = await app.inject({
      url: "/v1/realtime/authorize",
      headers: { ...member },
    });
    expect(opened.statusCode, opened.body).toBe(200);
    const { lease } = opened.json() as { lease: string };
    expect(lease).toMatch(/^swar_rl_/);
    // A lease is good only for renewing itself: it cannot open sessions or call the API.
    expect((await renew(lease)).statusCode).toBe(204);
    expect((await renew(lease)).body).toBe("");
    expect((await authorize(lease)).statusCode).toBe(401);
    expect(
      (await app.inject({ url: "/v1/whoami", headers: { "x-api-key": lease } })).statusCode,
    ).toBe(401);
    // And renewal takes nothing but a lease.
    expect((await renew(token)).statusCode).toBe(401);
    const byCookie = await app.inject({ url: "/v1/realtime/renew", headers: member });
    expect(byCookie.statusCode).toBe(401);

    await remove("tokens@example.com");
    expect((await authorize(token)).statusCode).toBe(401);
    expect((await renew(lease)).statusCode).toBe(401);
  });

  it("refuses a lease once its API key is revoked", async () => {
    const key = await ok<{ id: string; secret: string }>(owner, "POST", "/v1/api-keys", {
      name: "gateway",
      scopes: ["audio"],
    });
    const { lease } = (await authorize(key.secret)).json() as { lease: string };
    expect((await renew(lease)).statusCode).toBe(204);
    await ok(owner, "DELETE", `/v1/api-keys/${key.id}`);
    expect((await renew(lease)).statusCode).toBe(401);
  });

  it("refuses a lease once its service account loses the audio scope", async () => {
    const account = await ok<{ id: string }>(owner, "POST", "/v1/service-accounts", {
      name: "bot",
      scopes: ["audio", "voices"],
    });
    const key = await ok<{ secret: string }>(owner, "POST", "/v1/api-keys", {
      name: "bot key",
      scopes: ["*"],
      service_account_id: account.id,
    });
    const { lease } = (await authorize(key.secret)).json() as { lease: string };
    expect((await renew(lease)).statusCode).toBe(204);
    await ok(owner, "PATCH", `/v1/service-accounts/${account.id}`, { scopes: ["voices"] });
    expect((await renew(lease)).statusCode).toBe(401);
  });

  it("hides a removed member's uploads in the workspace", async () => {
    const member = await join("uploads@example.com");
    const tus = { ...member, "tus-resumable": "1.0.0" };
    const created = await app.inject({
      method: "POST",
      url: "/v1/uploads",
      headers: { ...tus, "upload-length": "4" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const url = String(created.headers.location);
    expect((await app.inject({ method: "HEAD", url, headers: tus })).statusCode).toBe(200);
    await remove("uploads@example.com");
    expect((await app.inject({ method: "HEAD", url, headers: tus })).statusCode).toBe(404);
  });

  it("closes an open speech stream once the caller is removed", async () => {
    const member = await join("stream@example.com");
    const ws = (await app.injectWS("/v1/audio/speech/stream", {
      headers: member,
    })) as unknown as WebSocket;
    const closed = new Promise<[number, string]>((resolve) =>
      ws.on("close", (code: number, reason: Buffer) => resolve([code, reason.toString()])),
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(ws.readyState).toBe(ws.OPEN);
    await remove("stream@example.com");
    expect(await closed).toEqual([1008, "access revoked"]);
  });
});

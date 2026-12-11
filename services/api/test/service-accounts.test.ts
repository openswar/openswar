// SPDX-License-Identifier: AGPL-3.0-or-later
// Service accounts and key ownership against a real Postgres: scope ceilings, disabling,
// deletion, and personal keys that stop working when their creator leaves.
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { effectiveScopes } from "../src/auth/api-keys.js";
import { loadConfig } from "../src/config.js";
import { member as memberTable, user } from "../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };

let app: FastifyInstance;
let testDb: TestDatabase;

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
  app = await buildApp(config, { inference: new FakeInference(), database: testDb.database });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
  return list.map((c: string) => c.split(";")[0]).join("; ");
};

async function signUp(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: origin,
    payload: { email, password: "correct horse battery", name: email.split("@")[0] },
  });
  expect(res.statusCode, res.body).toBe(200);
  return cookieOf(res);
}

function call(
  headers: Record<string, string>,
  method: "GET" | "POST" | "PATCH" | "DELETE",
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

async function ok<T = Record<string, unknown>>(
  headers: Record<string, string>,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
): Promise<T> {
  const res = await call(headers, method, url, payload);
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
const whoami = (secret: string) => call(bearer(secret), "GET", "/v1/whoami");

interface Key {
  id: string;
  secret: string;
  prefix: string;
  service_account_id: string | null;
  status: string;
}

describe("effective scopes", () => {
  it("caps a key at its account's scopes", () => {
    expect(effectiveScopes(["*"], null)).toEqual(["*"]);
    expect(effectiveScopes(["*"], ["audio", "usage"])).toEqual(["audio", "usage"]);
    expect(effectiveScopes(["audio", "voices"], ["audio"])).toEqual(["audio"]);
    expect(effectiveScopes(["audio"], ["*"])).toEqual(["audio"]);
  });
});

describe("service accounts", () => {
  let owner: Record<string, string>;
  let workspaceId: string;

  beforeAll(async () => {
    owner = { cookie: await signUp("owner@example.com") };
    workspaceId = (await ok<{ id: string }>(owner, "GET", "/v1/workspace")).id;
  });

  it("issues keys limited to the account's scopes, and narrows them later", async () => {
    const sa = await ok<{ id: string; enabled: boolean; key_count: number }>(
      owner,
      "POST",
      "/v1/service-accounts",
      { name: "CI", description: "build pipeline", scopes: ["audio", "pronunciation"] },
    );
    expect(sa).toMatchObject({ enabled: true, key_count: 0 });

    const key = await ok<Key>(owner, "POST", "/v1/api-keys", {
      name: "deploy",
      scopes: ["*"],
      service_account_id: sa.id,
    });
    expect(key).toMatchObject({ service_account_id: sa.id, status: "active" });
    expect((await whoami(key.secret)).json()).toMatchObject({
      kind: "api_key",
      workspace_id: workspaceId,
      scopes: ["audio", "pronunciation"],
      service_account_id: sa.id,
    });

    const outside = await call(owner, "POST", "/v1/api-keys", {
      name: "too much",
      scopes: ["audio", "usage"],
      service_account_id: sa.id,
    });
    expect(outside.statusCode).toBe(400);
    expect(outside.json().detail).toMatch(/cannot grant: usage/);

    expect(
      (await call(bearer(key.secret), "GET", "/v1/pronunciation-dictionaries")).statusCode,
    ).toBe(200);
    await ok(owner, "PATCH", `/v1/service-accounts/${sa.id}`, { scopes: ["audio"] });
    expect((await whoami(key.secret)).json().scopes).toEqual(["audio"]);
    expect(
      (await call(bearer(key.secret), "GET", "/v1/pronunciation-dictionaries")).statusCode,
    ).toBe(403);

    const listed = await ok<{ data: { id: string; key_count: number }[] }>(
      owner,
      "GET",
      "/v1/service-accounts",
    );
    expect(listed.data.find((a) => a.id === sa.id)?.key_count).toBe(1);
    const keys = await ok<{ data: Key[] }>(
      owner,
      "GET",
      `/v1/api-keys?service_account_id=${sa.id}`,
    );
    expect(keys.data.map((k) => k.id)).toEqual([key.id]);
  });

  it("stops every key while disabled, and attributes actions to the account", async () => {
    const sa = await ok<{ id: string }>(owner, "POST", "/v1/service-accounts", {
      name: "Billing sync",
    });
    const key = await ok<Key>(owner, "POST", "/v1/api-keys", {
      name: "sync",
      scopes: ["audio"],
      service_account_id: sa.id,
    });
    await ok(bearer(key.secret), "POST", "/v1/single-use-tokens", {
      type: "realtime_transcription",
    });

    await ok(owner, "PATCH", `/v1/service-accounts/${sa.id}`, { enabled: false });
    expect((await whoami(key.secret)).statusCode).toBe(401);
    const keys = await ok<{ data: Key[] }>(owner, "GET", "/v1/api-keys");
    expect(keys.data.find((k) => k.id === key.id)?.status).toBe("service_account_disabled");
    const blocked = await call(owner, "POST", "/v1/api-keys", {
      name: "new",
      scopes: ["audio"],
      service_account_id: sa.id,
    });
    expect(blocked.statusCode).toBe(409);

    await ok(owner, "PATCH", `/v1/service-accounts/${sa.id}`, { enabled: true });
    expect((await whoami(key.secret)).statusCode).toBe(200);

    const { data } = await ok<{ data: { action: string; actor: { label: string } }[] }>(
      owner,
      "GET",
      "/v1/audit-log",
    );
    const actions = data.map((e) => e.action);
    expect(actions).toContain("service_account.disabled");
    expect(actions).toContain("service_account.enabled");
    expect(data.find((e) => e.action === "single_use_token.created")?.actor.label).toBe(
      `Billing sync / sync (${key.prefix}…)`,
    );
  });

  it("revokes the account's keys when it is deleted", async () => {
    const sa = await ok<{ id: string }>(owner, "POST", "/v1/service-accounts", {
      name: "Temp",
      scopes: ["audio"],
    });
    const key = await ok<Key>(owner, "POST", "/v1/api-keys", {
      name: "k",
      scopes: ["audio"],
      service_account_id: sa.id,
    });
    expect((await call(owner, "DELETE", `/v1/service-accounts/${sa.id}`)).statusCode).toBe(204);
    expect((await whoami(key.secret)).statusCode).toBe(401);
    expect((await call(owner, "GET", `/v1/service-accounts/${sa.id}`)).statusCode).toBe(404);
    const { data } = await ok<{ data: { action: string; metadata: Record<string, unknown> }[] }>(
      owner,
      "GET",
      "/v1/audit-log?action=service_account.deleted",
    );
    expect(data[0]?.metadata).toMatchObject({ name: "Temp", revoked_keys: 1 });
  });

  it("keeps account keys but stops personal keys when their creator leaves", async () => {
    // A second admin who will leave.
    const admin = { cookie: await signUp("admin@example.com") };
    const invitation = await ok<{ id: string }>(
      owner,
      "POST",
      "/api/auth/organization/invite-member",
      { email: "admin@example.com", role: "admin", organizationId: workspaceId },
    );
    await testDb.database.db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, "admin@example.com"));
    await ok(admin, "POST", "/api/auth/organization/accept-invitation", {
      invitationId: invitation.id,
    });
    await ok(admin, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });

    const sa = await ok<{ id: string }>(admin, "POST", "/v1/service-accounts", {
      name: "Made by admin",
      scopes: ["audio"],
    });
    const accountKey = await ok<Key>(admin, "POST", "/v1/api-keys", {
      name: "server",
      scopes: ["audio"],
      service_account_id: sa.id,
    });
    const personal = await ok<Key>(admin, "POST", "/v1/api-keys", {
      name: "laptop",
      scopes: ["audio"],
    });
    expect((await whoami(personal.secret)).statusCode).toBe(200);

    // Leaving on their own (no Better Auth hook): verification refuses the personal key.
    await ok(admin, "POST", "/api/auth/organization/leave", { organizationId: workspaceId });
    expect((await whoami(personal.secret)).statusCode).toBe(401);
    expect((await whoami(accountKey.secret)).statusCode).toBe(200);
    const keys = await ok<{ data: (Key & { created_by: { email: string } | null })[] }>(
      owner,
      "GET",
      "/v1/api-keys",
    );
    expect(keys.data.find((k) => k.id === personal.id)).toMatchObject({
      status: "creator_left",
      created_by: { email: "admin@example.com" },
    });
    expect(keys.data.find((k) => k.id === accountKey.id)?.status).toBe("active");
  });

  it("revokes personal keys when a member is removed", async () => {
    const member = { cookie: await signUp("removed@example.com") };
    const invitation = await ok<{ id: string }>(
      owner,
      "POST",
      "/api/auth/organization/invite-member",
      { email: "removed@example.com", role: "admin", organizationId: workspaceId },
    );
    await testDb.database.db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, "removed@example.com"));
    await ok(member, "POST", "/api/auth/organization/accept-invitation", {
      invitationId: invitation.id,
    });
    await ok(member, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });
    const personal = await ok<Key>(member, "POST", "/v1/api-keys", {
      name: "theirs",
      scopes: ["audio"],
    });

    await ok(owner, "POST", "/api/auth/organization/remove-member", {
      memberIdOrEmail: "removed@example.com",
      organizationId: workspaceId,
    });
    expect((await whoami(personal.secret)).statusCode).toBe(401);
    // Their session still names the workspace as active; it must no longer act in it.
    const session = await ok<{ workspace_id: string | null }>(member, "GET", "/v1/whoami");
    expect(session.workspace_id).not.toBe(workspaceId);
    // With no workspace left at all, they can no longer run unmetered inference.
    const removedId =
      (
        await testDb.database.db
          .select({ id: user.id })
          .from(user)
          .where(eq(user.email, "removed@example.com"))
      )[0]?.id ?? "";
    await testDb.database.db.delete(memberTable).where(eq(memberTable.userId, removedId));
    const speech = await call(member, "POST", "/v1/audio/speech", {
      model: "tts-1",
      input: "Hi",
      voice: "alloy",
    });
    expect(speech.statusCode).toBe(403);
    // Nor can they give themselves a fresh workspace.
    const fresh = await call(member, "POST", "/api/auth/organization/create", {
      name: "Mine again",
      slug: "mine-again",
    });
    expect(fresh.statusCode).toBe(403);
    const keys = await ok<{ data: Key[] }>(owner, "GET", "/v1/api-keys");
    expect(keys.data.map((k) => k.id)).not.toContain(personal.id);
    const { data } = await ok<{ data: { metadata: Record<string, unknown> }[] }>(
      owner,
      "GET",
      "/v1/audit-log?action=api_key.revoked",
    );
    expect(data[0]?.metadata).toMatchObject({ name: "theirs", reason: "member_removed" });
  });

  it("is managed only by signed-in owners and admins", async () => {
    const key = await ok<Key>(owner, "POST", "/v1/api-keys", { name: "full", scopes: ["*"] });
    expect((await call(bearer(key.secret), "GET", "/v1/service-accounts")).statusCode).toBe(403);
    const stranger = { cookie: await signUp("stranger@example.com") };
    const mine = await ok<{ data: { id: string }[] }>(owner, "GET", "/v1/service-accounts");
    const id = mine.data[0]?.id ?? "";
    expect((await call(stranger, "GET", `/v1/service-accounts/${id}`)).statusCode).toBe(404);
    const cross = await call(stranger, "POST", "/v1/api-keys", {
      name: "steal",
      scopes: ["audio"],
      service_account_id: id,
    });
    expect(cross.statusCode).toBe(404);
  });
});

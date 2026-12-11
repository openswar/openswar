// SPDX-License-Identifier: AGPL-3.0-or-later
// Custom workspace roles and the permissions that gate OpenSwar's own routes, against Postgres.
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { member, user } from "../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };
type Headers = Record<string, string>;
let app: FastifyInstance;
let testDb: TestDatabase;
let owner: Headers;
let workspaceId: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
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
    { inference: new FakeInference(), database: testDb.database, webhookPollMs: 0 },
  );
  await app.ready();
  owner = await signUp("roles-owner@example.com");
  workspaceId = (await call(owner, "GET", "/v1/workspace")).json().id;
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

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

/** A new user who joins the workspace with `role`, with the workspace active. */
async function join(email: string, role: string): Promise<Headers> {
  const who = await signUp(email);
  const invite = await call(owner, "POST", "/api/auth/organization/invite-member", {
    email,
    role,
    organizationId: workspaceId,
  });
  expect(invite.statusCode, invite.body).toBe(200);
  await testDb.database.db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
  const accepted = await call(who, "POST", "/api/auth/organization/accept-invitation", {
    invitationId: invite.json().id,
  });
  expect(accepted.statusCode, accepted.body).toBe(200);
  await call(who, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });
  return who;
}

describe("custom roles", () => {
  it("grant only the permissions they list", async () => {
    const created = await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "key-manager",
      permission: { apiKey: ["manage"] },
      organizationId: workspaceId,
    });
    expect(created.statusCode, created.body).toBe(200);

    const manager = await join("keys@example.com", "key-manager");
    const key = await call(manager, "POST", "/v1/api-keys", { name: "ci", scopes: ["audio"] });
    expect(key.statusCode, key.body).toBe(201);
    expect((await call(manager, "GET", "/v1/api-keys")).statusCode).toBe(200);

    // Everything else stays closed.
    for (const url of [
      "/v1/webhooks",
      "/v1/audit-log",
      "/v1/service-accounts",
      "/v1/workspace/privacy",
    ]) {
      const res = await call(manager, "GET", url);
      expect(res.statusCode, url).toBe(403);
      expect(res.json().detail).toMatch(/does not allow this/);
    }
    // And they cannot manage members or roles.
    const role = await call(manager, "POST", "/api/auth/organization/create-role", {
      role: "sneaky",
      permission: { apiKey: ["manage"] },
      organizationId: workspaceId,
    });
    expect(role.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("can combine several permissions, and plain members have none", async () => {
    await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "auditor",
      permission: { auditLog: ["read"], webhook: ["manage"] },
      organizationId: workspaceId,
    });
    const auditor = await join("auditor@example.com", "auditor");
    expect((await call(auditor, "GET", "/v1/audit-log")).statusCode).toBe(200);
    expect((await call(auditor, "GET", "/v1/webhooks")).statusCode).toBe(200);
    expect((await call(auditor, "GET", "/v1/api-keys")).statusCode).toBe(403);

    const plain = await join("plain@example.com", "member");
    for (const url of ["/v1/api-keys", "/v1/audit-log", "/v1/webhooks"]) {
      expect((await call(plain, "GET", url)).statusCode, url).toBe(403);
    }
  });

  it("rejects unknown permissions", async () => {
    const res = await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "bogus",
      permission: { apiKey: ["delete-everything"] },
      organizationId: workspaceId,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("lists built-in and custom roles with their members", async () => {
    const res = await call(owner, "GET", "/v1/roles");
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.permissions).toContainEqual({ resource: "apiKey", actions: ["manage"] });
    const byName = Object.fromEntries(body.roles.map((r: { name: string }) => [r.name, r]));
    expect(byName.owner).toMatchObject({ builtin: true, members: 1 });
    expect(byName.owner.permissions.privacy).toEqual(["manage"]);
    expect(byName.admin.permissions.auditLog).toEqual(["read"]);
    expect(byName.member).toMatchObject({ builtin: true, permissions: {}, members: 1 });
    expect(byName["key-manager"]).toMatchObject({
      builtin: false,
      permissions: { apiKey: ["manage"] },
      members: 1,
    });
    expect(byName.auditor.permissions).toEqual({ auditLog: ["read"], webhook: ["manage"] });
    // Any member can read it.
    const plain = await signUp("roles-other@example.com");
    expect((await call(plain, "GET", "/v1/roles")).statusCode).toBe(200);
  });

  it("cannot be deleted while assigned, and grant nothing once reassigned", async () => {
    const who = await join("temp@example.com", "key-manager");
    expect((await call(who, "GET", "/v1/api-keys")).statusCode).toBe(200);
    const body = { roleName: "key-manager", organizationId: workspaceId };
    const blocked = await call(owner, "POST", "/api/auth/organization/delete-role", body);
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().code).toBe("ROLE_IS_ASSIGNED_TO_MEMBERS");

    // Moving everyone off the role (here: this member, and the earlier one) allows deletion.
    const { db } = testDb.database;
    const holders = await db.select().from(member).where(eq(member.role, "key-manager"));
    for (const h of holders) {
      const moved = await call(owner, "POST", "/api/auth/organization/update-member-role", {
        memberId: h.id,
        role: "member",
        organizationId: workspaceId,
      });
      expect(moved.statusCode, moved.body).toBe(200);
    }
    expect((await call(who, "GET", "/v1/api-keys")).statusCode).toBe(403);
    const gone = await call(owner, "POST", "/api/auth/organization/delete-role", body);
    expect(gone.statusCode, gone.body).toBe(200);
    const roles = (await call(owner, "GET", "/v1/roles")).json().roles;
    expect(roles.map((r: { name: string }) => r.name)).not.toContain("key-manager");
  });

  it("leaves owners and admins with everything", async () => {
    const admin = await join("admin2@example.com", "admin");
    for (const url of ["/v1/api-keys", "/v1/audit-log", "/v1/webhooks", "/v1/workspace/privacy"]) {
      expect((await call(admin, "GET", url)).statusCode, url).toBe(200);
    }
    // Owner-only actions stay owner-only.
    expect((await call(admin, "GET", "/v1/workspace/export")).statusCode).toBe(403);
    expect((await call(owner, "GET", "/v1/workspace/export")).statusCode).toBe(200);
  });
});

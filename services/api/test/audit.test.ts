// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit log against a real Postgres: what is recorded, who may read it, and exports.
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { AuditLog, csvRow } from "../src/audit/log.js";
import { loadConfig } from "../src/config.js";
import { user } from "../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const OPERATOR_KEY = "operator-key-for-audit-tests-0123456789";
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
      SWAR_API_KEYS: OPERATOR_KEY,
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

async function signUp(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { ...origin, "user-agent": "audit-test" },
    payload: { email, password: "correct horse battery", name },
  });
  expect(res.statusCode, res.body).toBe(200);
  return cookieOf(res);
}

async function post(cookie: string, url: string, payload: object) {
  const res = await app.inject({ method: "POST", url, headers: { cookie, ...origin }, payload });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

interface Event {
  action: string;
  workspace_id: string | null;
  actor: { type: string; id: string | null; label: string | null };
  target: { type: string; id: string } | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  user_agent: string | null;
}

async function events(headers: Record<string, string>, query = "") {
  const res = await app.inject({ method: "GET", url: `/v1/audit-log${query}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { data: Event[]; next_cursor: string | null };
}

describe("audit log", () => {
  let owner: string;
  let workspaceId: string;

  beforeAll(async () => {
    owner = await signUp("owner@example.com", "Owner");
    const ws = await app.inject({
      method: "GET",
      url: "/v1/workspace",
      headers: { cookie: owner },
    });
    workspaceId = ws.json().id;
  });

  it("records sign-up and sign-in with the user, IP and user agent", async () => {
    const { data } = await events({ cookie: owner });
    const actions = data.map((e) => e.action);
    expect(actions).toContain("auth.sign_up");
    expect(actions).toContain("auth.sign_in");
    const signUp = data.find((e) => e.action === "auth.sign_up");
    expect(signUp).toMatchObject({
      workspace_id: workspaceId,
      actor: { type: "user", label: "owner@example.com" },
    });
    expect(data.find((e) => e.action === "auth.sign_in")?.user_agent).toBe("audit-test");
  });

  it("records API keys being created and revoked, never their secret", async () => {
    const key = await post(owner, "/v1/api-keys", { name: "CI", scopes: ["audio"] });
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${key.id}`,
      headers: { cookie: owner },
    });
    expect(del.statusCode).toBe(204);
    const { data } = await events({ cookie: owner });
    const created = data.find((e) => e.action === "api_key.created");
    expect(created).toMatchObject({
      target: { type: "api_key", id: key.id },
      metadata: { name: "CI", scopes: ["audio"], prefix: key.prefix },
      actor: { type: "user", label: "owner@example.com" },
    });
    expect(JSON.stringify(data)).not.toContain(key.secret);
    expect(data[0]).toMatchObject({ action: "api_key.revoked", target: { id: key.id } });
  });

  it("attributes actions to API keys and requires the audit scope to read", async () => {
    const reader = await post(owner, "/v1/api-keys", { name: "SIEM", scopes: ["audit"] });
    const minter = await post(owner, "/v1/api-keys", { name: "Tokens", scopes: ["audio"] });
    const minted = await app.inject({
      method: "POST",
      url: "/v1/single-use-tokens",
      headers: { authorization: `Bearer ${minter.secret}` },
      payload: { type: "realtime_transcription" },
    });
    expect(minted.statusCode).toBe(201);

    const { data } = await events({ authorization: `Bearer ${reader.secret}` });
    const token = data.find((e) => e.action === "single_use_token.created");
    expect(token).toMatchObject({
      actor: { type: "api_key", id: minter.id, label: `Tokens (${minter.prefix}…)` },
      metadata: { type: "realtime_transcription" },
    });
    expect(JSON.stringify(token)).not.toContain(minted.json().token);

    const denied = await app.inject({
      method: "GET",
      url: "/v1/audit-log",
      headers: { authorization: `Bearer ${minter.secret}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("records member and invitation changes, and limits reading to owners and admins", async () => {
    const guest = await signUp("guest@example.com", "Guest");
    const invitation = await post(owner, "/api/auth/organization/invite-member", {
      email: "guest@example.com",
      role: "member",
      organizationId: workspaceId,
    });
    // Accepting needs a verified email; there is no mail server in tests.
    await testDb.database.db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, "guest@example.com"));
    await post(guest, "/api/auth/organization/accept-invitation", {
      invitationId: invitation.id,
    });
    await post(guest, "/api/auth/organization/set-active", { organizationId: workspaceId });

    const asMember = await app.inject({
      method: "GET",
      url: "/v1/audit-log",
      headers: { cookie: guest },
    });
    expect(asMember.statusCode).toBe(403);

    const members = await app.inject({
      method: "GET",
      url: `/api/auth/organization/list-members?organizationId=${workspaceId}`,
      headers: { cookie: owner },
    });
    const guestMember = (members.json().members as { id: string; user: { email: string } }[]).find(
      (m) => m.user.email === "guest@example.com",
    );
    expect(guestMember).toBeTruthy();
    await post(owner, "/api/auth/organization/update-member-role", {
      memberId: guestMember?.id,
      role: "admin",
      organizationId: workspaceId,
    });
    // Now an admin, the guest can read the log.
    expect((await events({ cookie: guest })).data.length).toBeGreaterThan(0);
    await post(owner, "/api/auth/organization/remove-member", {
      memberIdOrEmail: "guest@example.com",
      organizationId: workspaceId,
    });

    const { data } = await events({ cookie: owner });
    const byAction = new Map(data.map((e) => [e.action, e]));
    expect(byAction.get("invitation.created")).toMatchObject({
      actor: { label: "owner@example.com" },
      metadata: { email: "guest@example.com", role: "member" },
    });
    expect(byAction.get("invitation.accepted")?.actor.label).toBe("guest@example.com");
    expect(byAction.get("member.role_updated")).toMatchObject({
      actor: { label: "owner@example.com" },
      metadata: { email: "guest@example.com", previous_role: "member", role: "admin" },
    });
    expect(byAction.get("member.removed")).toMatchObject({
      actor: { label: "owner@example.com" },
      metadata: { email: "guest@example.com" },
    });
  });

  it("keeps failed sign-ins at instance level for operators", async () => {
    const failed = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: origin,
      payload: { email: "owner@example.com", password: "wrong password!!" },
    });
    expect(failed.statusCode).toBe(401);
    const own = await events({ cookie: owner });
    expect(own.data.some((e) => e.action === "auth.sign_in_failed")).toBe(false);

    const operator = { authorization: `Bearer ${OPERATOR_KEY}` };
    const instance = await events(operator, "?workspace_id=instance");
    expect(instance.data[0]).toMatchObject({
      action: "auth.sign_in_failed",
      workspace_id: null,
      actor: { type: "anonymous" },
      metadata: { email: "owner@example.com" },
    });
    // Operators can also read any one workspace, or everything.
    expect((await events(operator, `?workspace_id=${workspaceId}`)).data.length).toBeGreaterThan(5);
    const forOther = await app.inject({
      method: "GET",
      url: "/v1/audit-log?workspace_id=someone-else",
      headers: { cookie: owner },
    });
    expect(forOther.statusCode).toBe(403);
  });

  it("filters and pages", async () => {
    const first = await events({ cookie: owner }, "?limit=2");
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBeTruthy();
    const second = await events(
      { cookie: owner },
      `?limit=2&cursor=${encodeURIComponent(first.next_cursor ?? "")}`,
    );
    expect(second.data[0]?.action).toBeDefined();
    expect(second.data.map((e) => JSON.stringify(e))).not.toContain(JSON.stringify(first.data[0]));

    const created = await events({ cookie: owner }, "?action=api_key.created");
    expect(created.data.every((e) => e.action === "api_key.created")).toBe(true);
    expect(created.data.length).toBeGreaterThanOrEqual(3);
    const future = await events({ cookie: owner }, "?from=2999-01-01T00:00:00Z");
    expect(future.data).toEqual([]);
  });

  it("exports JSON Lines and CSV, and records the export", async () => {
    const jsonl = await app.inject({
      method: "GET",
      url: "/v1/audit-log/export",
      headers: { cookie: owner },
    });
    expect(jsonl.statusCode).toBe(200);
    expect(jsonl.headers["content-type"]).toBe("application/x-ndjson");
    expect(jsonl.headers["content-disposition"]).toMatch(/attachment; filename="audit-.*\.jsonl"/);
    const lines = jsonl.body
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Event);
    expect(lines[0]?.action).toBe("audit_log.exported");
    expect(lines.length).toBeGreaterThan(5);

    const csv = await app.inject({
      method: "GET",
      url: "/v1/audit-log/export?format=csv&action=api_key.created",
      headers: { cookie: owner },
    });
    const rows = csv.body.trim().split("\r\n");
    expect(rows[0]).toBe(
      "created_at,id,workspace_id,action,actor_type,actor_id,actor_label,target_type,target_id,ip,user_agent,request_id,metadata",
    );
    expect(rows.slice(1).every((r) => r.includes(",api_key.created,"))).toBe(true);
  });

  it("prunes old events", async () => {
    const log = new AuditLog(testDb.database.db);
    await log.write({
      action: "test.old",
      workspaceId: null,
      actor: { type: "system", id: null, label: null },
    });
    expect(await log.prune(new Date(Date.now() + 60_000))).toBeGreaterThan(0);
    expect(await log.list({ limit: 10 })).toEqual([]);
  });
});

describe("csv", () => {
  it("quotes and neutralises formulas", () => {
    expect(csvRow(["a", 'say "hi"', "x,y", null, "=SUM(A1)", "-1+1", "@cmd"])).toBe(
      `a,"say ""hi""","x,y",,'=SUM(A1),'-1+1,'@cmd`,
    );
  });
});

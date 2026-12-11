// SPDX-License-Identifier: AGPL-3.0-or-later
// Groups: members get the roles of their groups on top of their own, against Postgres.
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
  owner = await signUp("groups-owner@example.com");
  workspaceId = (await call(owner, "GET", "/v1/workspace")).json().id;
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

const call = (
  headers: Headers,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: object,
) =>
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

async function userId(email: string): Promise<string> {
  const [row] = await testDb.database.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  return row?.id as string;
}

describe("groups", () => {
  it("lend their role to members and stop when the group changes", async () => {
    const role = await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "auditor",
      permission: { auditLog: ["read"] },
      organizationId: workspaceId,
    });
    expect(role.statusCode, role.body).toBe(200);
    const alice = await join("alice@example.com", "member");
    const aliceId = await userId("alice@example.com");
    expect((await call(alice, "GET", "/v1/audit-log")).statusCode).toBe(403);

    const created = await call(owner, "POST", "/v1/groups", {
      name: "Compliance",
      role: "auditor",
      member_ids: [aliceId],
    });
    expect(created.statusCode, created.body).toBe(201);
    const group = created.json();
    expect(group.members).toHaveLength(1);
    expect((await call(alice, "GET", "/v1/audit-log")).statusCode).toBe(200);
    // Only what the group grants.
    expect((await call(alice, "GET", "/v1/webhooks")).statusCode).toBe(403);

    const list = await call(alice, "GET", "/v1/groups");
    expect(list.json().groups.map((g: { name: string }) => g.name)).toEqual(["Compliance"]);

    const emptied = await call(owner, "PUT", `/v1/groups/${group.id}`, {
      name: "Compliance",
      role: "auditor",
      member_ids: [],
    });
    expect(emptied.statusCode).toBe(200);
    expect((await call(alice, "GET", "/v1/audit-log")).statusCode).toBe(403);

    await call(owner, "PUT", `/v1/groups/${group.id}`, {
      name: "Compliance",
      role: "auditor",
      member_ids: [aliceId],
    });
    expect((await call(alice, "GET", "/v1/audit-log")).statusCode).toBe(200);
    expect((await call(owner, "DELETE", `/v1/groups/${group.id}`)).statusCode).toBe(204);
    expect((await call(alice, "GET", "/v1/audit-log")).statusCode).toBe(403);
  });

  it("are managed only with group:manage and reject bad input", async () => {
    const bob = await join("bob@example.com", "member");
    const denied = await call(bob, "POST", "/v1/groups", { name: "x", role: "member" });
    expect(denied.statusCode).toBe(403);

    const unknownRole = await call(owner, "POST", "/v1/groups", { name: "g1", role: "admin" });
    expect(unknownRole.statusCode).toBe(400);
    const stranger = await call(owner, "POST", "/v1/groups", {
      name: "g2",
      role: "member",
      member_ids: ["nobody"],
    });
    expect(stranger.statusCode).toBe(400);

    expect(
      (await call(owner, "POST", "/v1/groups", { name: "dup", role: "member" })).statusCode,
    ).toBe(201);
    expect(
      (await call(owner, "POST", "/v1/groups", { name: "dup", role: "member" })).statusCode,
    ).toBe(409);
    expect((await call(owner, "DELETE", "/v1/groups/missing")).statusCode).toBe(404);
  });

  it("are listed, like roles, only for credentials that may read the workspace", async () => {
    const audio = await call(owner, "POST", "/v1/api-keys", { name: "audio", scopes: ["audio"] });
    const reader = await call(owner, "POST", "/v1/api-keys", {
      name: "reader",
      scopes: ["workspace:read"],
    });
    const as = (key: { secret: string }) => ({ authorization: `Bearer ${key.secret}` });
    for (const url of ["/v1/groups", "/v1/roles"]) {
      expect((await call(as(audio.json()), "GET", url)).statusCode).toBe(403);
      expect((await call(as(reader.json()), "GET", url)).statusCode).toBe(200);
    }
  });

  it("cannot hand out permissions the caller lacks", async () => {
    for (const [role, permission] of [
      ["group-manager", { group: ["manage"], apiKey: ["manage"], serviceAccount: ["manage"] }],
      ["webhook-admin", { webhook: ["manage"], auditLog: ["read"] }],
    ] as const) {
      const made = await call(owner, "POST", "/api/auth/organization/create-role", {
        role,
        permission,
        organizationId: workspaceId,
      });
      expect(made.statusCode, made.body).toBe(200);
    }
    const carol = await join("carol@example.com", "group-manager");
    const carolId = await userId("carol@example.com");

    // A group that would lend Carol a role with more than she holds.
    const grab = await call(carol, "POST", "/v1/groups", {
      name: "Escalate",
      role: "webhook-admin",
      member_ids: [carolId],
    });
    expect(grab.statusCode, grab.body).toBe(403);
    expect((await call(carol, "GET", "/v1/webhooks")).statusCode).toBe(403);

    // Keys and service accounts whose scopes stand in for permissions she lacks.
    for (const scopes of [["*"], ["webhooks"], ["audit"]]) {
      expect((await call(carol, "POST", "/v1/api-keys", { name: "k", scopes })).statusCode).toBe(
        403,
      );
      expect(
        (await call(carol, "POST", "/v1/service-accounts", { name: `sa-${scopes[0]}`, scopes }))
          .statusCode,
      ).toBe(403);
    }
    // Scopes every member already has are fine.
    expect(
      (await call(carol, "POST", "/v1/api-keys", { name: "ok", scopes: ["audio", "history"] }))
        .statusCode,
    ).toBe(201);
    // The owner can still grant everything.
    expect(
      (await call(owner, "POST", "/v1/groups", { name: "Ops", role: "webhook-admin" })).statusCode,
    ).toBe(201);
  });

  it("cannot invite or promote past the caller's own role", async () => {
    const made = await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "inviter",
      permission: { invitation: ["create"], member: ["update"] },
      organizationId: workspaceId,
    });
    expect(made.statusCode, made.body).toBe(200);
    const dave = await join("dave@example.com", "inviter");
    const invite = (role: string, email: string) =>
      call(dave, "POST", "/api/auth/organization/invite-member", {
        email,
        role,
        organizationId: workspaceId,
      });
    expect((await invite("admin", "boss@example.com")).statusCode).toBe(403);
    expect((await invite("owner", "boss@example.com")).statusCode).toBe(403);
    // An empty organizationId falls back to the active workspace, as in Better Auth.
    const blank = await call(dave, "POST", "/api/auth/organization/invite-member", {
      email: "boss3@example.com",
      role: "admin",
      organizationId: "",
    });
    expect(blank.statusCode).not.toBe(200);
    const fine = await invite("member", "helper@example.com");
    expect(fine.statusCode, fine.body).toBe(200);

    const members = await call(
      owner,
      "GET",
      `/api/auth/organization/list-members?organizationId=${workspaceId}`,
    );
    const daveMember = (members.json().members as { id: string; user: { email: string } }[]).find(
      (m) => m.user.email === "dave@example.com",
    );
    const promote = await call(dave, "POST", "/api/auth/organization/update-member-role", {
      memberId: daveMember?.id,
      role: "admin",
      organizationId: workspaceId,
    });
    expect(promote.statusCode).toBe(403);

    // The audit log (and audit webhooks) never carry the invitation's secret ID.
    const log = await call(owner, "GET", "/v1/audit-log?action=invitation.created&limit=50");
    const targets = (log.json().data as { target: { id: string } | null }[]).map(
      (e) => e.target?.id,
    );
    expect(targets).not.toContain(fine.json().id);
    expect(targets.every((t) => t?.startsWith("inv_"))).toBe(true);
  });

  it("forget group roles when someone leaves and rejoins", async () => {
    const role = await call(owner, "POST", "/api/auth/organization/create-role", {
      role: "reader-of-logs",
      permission: { auditLog: ["read"] },
      organizationId: workspaceId,
    });
    expect(role.statusCode, role.body).toBe(200);
    const erin = await join("erin@example.com", "member");
    const erinId = await userId("erin@example.com");
    const group = await call(owner, "POST", "/v1/groups", {
      name: "Logs",
      role: "reader-of-logs",
      member_ids: [erinId],
    });
    expect(group.statusCode, group.body).toBe(201);
    expect((await call(erin, "GET", "/v1/audit-log")).statusCode).toBe(200);
    await call(erin, "POST", "/api/auth/organization/leave", { organizationId: workspaceId });
    const again = await call(owner, "POST", "/api/auth/organization/invite-member", {
      email: "erin@example.com",
      role: "member",
      organizationId: workspaceId,
    });
    expect(again.statusCode, again.body).toBe(200);
    const back = await call(erin, "POST", "/api/auth/organization/accept-invitation", {
      invitationId: again.json().id,
    });
    expect(back.statusCode, back.body).toBe(200);
    await call(erin, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });
    expect((await call(erin, "GET", "/v1/audit-log")).statusCode).toBe(403);

    // Rejoining without the member hooks (SSO provisioning adds members directly) must not
    // bring back a group membership from an earlier stay.
    await call(owner, "PUT", `/v1/groups/${group.json().id}`, {
      name: "Logs",
      role: "reader-of-logs",
      member_ids: [erinId],
    });
    expect((await call(erin, "GET", "/v1/audit-log")).statusCode).toBe(200);
    await call(erin, "POST", "/api/auth/organization/leave", { organizationId: workspaceId });
    await new Promise((r) => setTimeout(r, 20));
    await testDb.database.db.insert(member).values({
      id: crypto.randomUUID(),
      organizationId: workspaceId,
      userId: erinId,
      role: "member",
      createdAt: new Date(),
    });
    await call(erin, "POST", "/api/auth/organization/set-active", { organizationId: workspaceId });
    expect((await call(erin, "GET", "/v1/audit-log")).statusCode).toBe(403);
  });
});

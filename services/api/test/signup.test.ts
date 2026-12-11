// SPDX-License-Identifier: AGPL-3.0-or-later
// Closed sign-ups (the default): the first account, then invited emails only.
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };
let app: FastifyInstance;
let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const config = loadConfig({
    SWAR_DATABASE_URL: testDb.url,
    SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
    SWAR_PUBLIC_URL: "http://localhost:8080",
  });
  expect(config.signup).toBe("invite");
  app = await buildApp(
    { ...config, logLevel: "silent" as const },
    { inference: new FakeInference(), database: testDb.database, webhookPollMs: 0 },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

const signUp = (email: string) =>
  app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: origin,
    payload: { email, password: "correct horse battery", name: email.split("@")[0] },
  });

const cookieOf = (res: Awaited<ReturnType<typeof signUp>>) => {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [String(raw ?? "")];
  return list.map((c) => c.split(";")[0]).join("; ");
};

describe("closed sign-ups", () => {
  it("lets the first account in, then only invited emails", async () => {
    const first = await signUp("owner@example.com");
    expect(first.statusCode, first.body).toBe(200);
    const cookie = cookieOf(first);

    const stranger = await signUp("stranger@example.com");
    expect(stranger.statusCode).toBe(403);
    expect(stranger.json().message).toMatch(/Sign-ups are closed/);

    const workspace = await app.inject({
      method: "GET",
      url: "/v1/workspace",
      headers: { cookie, ...origin },
    });
    const invite = await app.inject({
      method: "POST",
      url: "/api/auth/organization/invite-member",
      headers: { cookie, ...origin },
      payload: { email: "Guest@Example.com", role: "member", organizationId: workspace.json().id },
    });
    expect(invite.statusCode, invite.body).toBe(200);

    const guest = await signUp("guest@example.com");
    expect(guest.statusCode, guest.body).toBe(200);

    // The invite link's ID lets the invited person join without email verification
    // (OpenSwar sends no email), but only with the invited address.
    const accept = (who: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/organization/accept-invitation",
        headers: { cookie: who, ...origin },
        payload: { invitationId: invite.json().id },
      });
    expect((await accept(cookie)).statusCode).not.toBe(200);
    const joined = await accept(cookieOf(guest));
    expect(joined.statusCode, joined.body).toBe(200);
    expect(joined.json().member.organizationId).toBe(workspace.json().id);

    const after = await signUp("another@example.com");
    expect(after.statusCode).toBe(403);
  });

  it("lets only the instance owner create more workspaces", async () => {
    // Each new workspace starts with the default quotas, so making another would escape
    // the current one's quota or an operator's override.
    const create = (cookie: string, slug: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/organization/create",
        headers: { cookie, ...origin },
        payload: { name: slug, slug },
      });
    const signIn = async (email: string) =>
      cookieOf(
        await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: origin,
          payload: { email, password: "correct horse battery" },
        }),
      );
    // The guest from the test above belongs to their personal workspace and the owner's.
    expect((await create(await signIn("guest@example.com"), "guest-extra")).statusCode).toBe(403);
    const made = await create(await signIn("owner@example.com"), "owner-extra");
    expect(made.statusCode, made.body).toBe(200);
  });
});

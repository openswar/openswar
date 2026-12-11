// SPDX-License-Identifier: AGPL-3.0-or-later
// Accounts, workspaces and API keys against a real Postgres.
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { session, user } from "../src/db/schema.js";
import { SIGN_IN_FAILURES } from "../src/routes/auth.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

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

async function signUp(email: string, name = "Test User"): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:8080" },
    payload: { email, password: "correct horse battery", name },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookies = res.headers["set-cookie"];
  const list = Array.isArray(cookies) ? cookies : [cookies ?? ""];
  return list.map((c) => c.split(";")[0]).join("; ");
}

async function createKey(cookie: string, payload: Record<string, unknown>) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/api-keys",
    headers: { cookie },
    payload,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; secret: string; prefix: string; scopes: string[] };
}

const speech = { model: "tts-1", input: "Hi", voice: "alloy" };

describe("accounts and workspaces", () => {
  it("rejects anonymous callers once a database is configured", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/models" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
  });

  it("gives every new user an owned personal workspace", async () => {
    const cookie = await signUp("ada@example.com", "Ada");
    const res = await app.inject({ method: "GET", url: "/v1/workspace", headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ name: "Ada's workspace", role: "owner" });
    expect(res.json().slug).toMatch(/^ada-[0-9a-f]{6}$/);
  });
});

describe("whoami", () => {
  it("describes users, keys and missing credentials", async () => {
    const cookie = await signUp("who@example.com", "Who");
    const user = await app.inject({ method: "GET", url: "/v1/whoami", headers: { cookie } });
    expect(user.statusCode, user.body).toBe(200);
    expect(user.json()).toMatchObject({ kind: "user", scopes: ["*"] });
    expect(user.json().workspace_id).toBeTruthy();
    expect(user.json().user_id).toBeTruthy();
    expect(user.json().api_key_id).toBeNull();

    const key = await createKey(cookie, { name: "rt", scopes: ["audio"] });
    const viaKey = await app.inject({
      method: "GET",
      url: "/v1/whoami",
      headers: { authorization: `Bearer ${key.secret}` },
    });
    expect(viaKey.json()).toEqual({
      kind: "api_key",
      workspace_id: user.json().workspace_id,
      scopes: ["audio"],
      api_key_id: key.id,
      user_id: null,
      service_account_id: null,
    });

    expect((await app.inject({ method: "GET", url: "/v1/whoami" })).statusCode).toBe(401);
  });
});

describe("API keys", () => {
  let cookie: string;
  beforeAll(async () => {
    cookie = await signUp("grace@example.com", "Grace");
  });

  it("issues a key whose secret is shown once and authenticates requests", async () => {
    const key = await createKey(cookie, { name: "ci" });
    expect(key.secret).toMatch(/^swar_sk_[0-9A-Za-z]{32}$/);
    expect(key.prefix).toBe(key.secret.slice(0, 12));

    const list = await app.inject({ method: "GET", url: "/v1/api-keys", headers: { cookie } });
    expect(list.json().data).toHaveLength(1);
    expect(JSON.stringify(list.json())).not.toContain(key.secret);

    const viaBearer = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${key.secret}` },
      payload: speech,
    });
    expect(viaBearer.statusCode).toBe(200);
    const viaHeader = await app.inject({
      method: "GET",
      url: "/v1/workspace",
      headers: { "x-api-key": key.secret },
    });
    expect(viaHeader.json()).toMatchObject({ role: null });
  });

  it("enforces scopes", async () => {
    const key = await createKey(cookie, { name: "read-only", scopes: ["models:read"] });
    const headers = { authorization: `Bearer ${key.secret}` };
    expect((await app.inject({ method: "GET", url: "/v1/models", headers })).statusCode).toBe(200);
    const denied = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers,
      payload: speech,
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().detail).toContain("'audio'");
  });

  it("does not let API keys manage keys", async () => {
    const key = await createKey(cookie, { name: "full" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/api-keys",
      headers: { authorization: `Bearer ${key.secret}` },
      payload: { name: "escalate" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("revokes keys and isolates workspaces", async () => {
    const key = await createKey(cookie, { name: "temp" });
    const other = await signUp("mallory@example.com", "Mallory");
    const foreign = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${key.id}`,
      headers: { cookie: other },
    });
    expect(foreign.statusCode).toBe(404);

    const revoke = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${key.id}`,
      headers: { cookie },
    });
    expect(revoke.statusCode).toBe(204);
    const after = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { "x-api-key": key.secret },
    });
    expect(after.statusCode).toBe(401);
    const again = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${key.id}`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(404);
  });

  it("rejects unknown and malformed keys", async () => {
    const bogus = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { "x-api-key": "swar_sk_nope" },
    });
    expect(bogus.statusCode).toBe(401);
    const invalid = await app.inject({
      method: "POST",
      url: "/v1/api-keys",
      headers: { cookie },
      payload: { name: "" },
    });
    expect(invalid.statusCode).toBe(400);
    const badScope = await app.inject({
      method: "POST",
      url: "/v1/api-keys",
      headers: { cookie },
      payload: { name: "x", scopes: ["root"] },
    });
    expect(badScope.statusCode).toBe(400);
  });
});

describe("sign-in throttling", () => {
  it("caps failed password sign-ins per account, whatever address they claim", async () => {
    await signUp("guess@example.com");
    const attempt = (password: string, n: number) =>
      app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: "http://localhost:8080", "x-forwarded-for": `203.0.113.${n}` },
        payload: { email: "Guess@Example.com", password },
      });
    for (let n = 0; n < SIGN_IN_FAILURES; n++) {
      expect((await attempt("wrong password!", n)).statusCode).toBe(401);
    }
    const blocked = await attempt("correct horse battery", 99);
    expect(blocked.statusCode).toBe(429);
  });

  it("hands Better Auth the resolved client address, not one the client claims", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: "http://localhost:8080", "x-forwarded-for": "203.0.113.7" },
      payload: { email: "claims@example.com", password: "correct horse battery", name: "C" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const [row] = await testDb.database.db
      .select({ ip: session.ipAddress })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(eq(user.email, "claims@example.com"));
    // Better Auth keys its rate limits on this same address.
    expect(row?.ip).toBe("127.0.0.1");
  });

  it("counts parallel guesses before checking them", async () => {
    await signUp("rush@example.com");
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: "http://localhost:8080" },
          payload: { email: "rush@example.com", password: "wrong password!" },
        }),
      ),
    );
    const checked = results.filter((r) => r.statusCode === 401).length;
    expect(checked).toBeLessThanOrEqual(SIGN_IN_FAILURES);
    expect(results.filter((r) => r.statusCode === 429).length).toBe(25 - checked);
  });
});

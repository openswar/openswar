// SPDX-License-Identifier: AGPL-3.0-or-later
// Two-factor sign-in (TOTP and backup codes) and session management, against Postgres.
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let testDb: TestDatabase;
const origin = "http://localhost:8080";
const password = "correct horse battery";

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: origin,
      }),
      logLevel: "silent" as const,
    },
    { inference: new FakeInference(), database: testDb.database, webhookPollMs: 0 },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

/** Cookies from a response, as a Cookie header (empty values are dropped). */
function cookiesOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return list
    .map((c: string) => c.split(";")[0] ?? "")
    .filter((c) => !c.endsWith("="))
    .join("; ");
}

const post = (url: string, payload: object, cookie = "") =>
  app.inject({
    method: "POST",
    url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    payload,
  });

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as authenticator apps compute it. */
function totp(secretBase32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secretBase32.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  }
  const key = Buffer.from(bits.match(/.{8}/g)?.map((b) => Number.parseInt(b, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0xf;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

describe("two-factor authentication", () => {
  it("asks for a code at sign-in once enabled, and accepts backup codes once", async () => {
    const email = "twofa@example.com";
    const signUp = await post("/api/auth/sign-up/email", { email, password, name: "Two FA" });
    expect(signUp.statusCode, signUp.body).toBe(200);
    const cookie = cookiesOf(signUp);

    const enable = await post("/api/auth/two-factor/enable", { password }, cookie);
    expect(enable.statusCode, enable.body).toBe(200);
    const { totpURI, backupCodes } = enable.json() as { totpURI: string; backupCodes: string[] };
    expect(totpURI).toMatch(/^otpauth:\/\/totp\/OpenSwar:/);
    expect(backupCodes.length).toBeGreaterThanOrEqual(8);
    const secret = new URL(totpURI).searchParams.get("secret") as string;

    // Not on until the first code from the app proves it was set up.
    const pending = await testDb.database.db.query.user.findFirst({
      where: (u, { eq }) => eq(u.email, email),
    });
    expect(pending?.twoFactorEnabled).toBe(false);
    const confirm = await post("/api/auth/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(confirm.statusCode, confirm.body).toBe(200);
    const enabled = await testDb.database.db.query.user.findFirst({
      where: (u, { eq }) => eq(u.email, email),
    });
    expect(enabled?.twoFactorEnabled).toBe(true);

    // Sign-in now stops at the second factor: no session until a code is given.
    const first = await post("/api/auth/sign-in/email", { email, password });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().twoFactorRedirect).toBe(true);
    const challenge = cookiesOf(first);
    expect(challenge).not.toMatch(/session_token=/);
    const wrong = await post("/api/auth/two-factor/verify-totp", { code: "000000" }, challenge);
    expect(wrong.statusCode).toBe(401);
    const right = await post("/api/auth/two-factor/verify-totp", { code: totp(secret) }, challenge);
    expect(right.statusCode, right.body).toBe(200);
    const session = cookiesOf(right);
    expect(session).toMatch(/session_token=/);
    const me = await app.inject({ url: "/v1/whoami", headers: { cookie: session } });
    expect(me.json().kind).toBe("user");

    // A backup code works once.
    const again = cookiesOf(await post("/api/auth/sign-in/email", { email, password }));
    const code = backupCodes[0] as string;
    const backup = await post("/api/auth/two-factor/verify-backup-code", { code }, again);
    expect(backup.statusCode, backup.body).toBe(200);
    const reuse = cookiesOf(await post("/api/auth/sign-in/email", { email, password }));
    const reused = await post("/api/auth/two-factor/verify-backup-code", { code }, reuse);
    expect(reused.statusCode).toBe(401);

    // Sessions: list them, sign the others out, and the audit log records it all.
    const list = await app.inject({ url: "/api/auth/list-sessions", headers: { cookie: session } });
    expect(list.json().length).toBeGreaterThanOrEqual(3);
    const revoke = await post("/api/auth/revoke-other-sessions", {}, session);
    expect(revoke.statusCode, revoke.body).toBe(200);
    const left = await app.inject({ url: "/api/auth/list-sessions", headers: { cookie: session } });
    expect(left.json()).toHaveLength(1);
    const oldSession = await app.inject({ url: "/v1/whoami", headers: { cookie } });
    expect(oldSession.statusCode).toBe(401);

    const disable = await post("/api/auth/two-factor/disable", { password }, session);
    expect(disable.statusCode, disable.body).toBe(200);
    // Changing the second factor rotates the session.
    const current = cookiesOf(disable) || session;

    const audit = await app.inject({ url: "/v1/audit-log?limit=50", headers: { cookie: current } });
    expect(audit.statusCode, audit.body).toBe(200);
    const actions = (audit.json().data as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "auth.two_factor_enabled",
        "auth.two_factor_disabled",
        "auth.other_sessions_revoked",
      ]),
    );
  });
});

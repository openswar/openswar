// SPDX-License-Identifier: AGPL-3.0-or-later
// Passkey registration and sign-in with a software WebAuthn authenticator, against Postgres.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let testDb: TestDatabase;
const apiOrigin = "http://localhost:8080";
// The web app runs on another port of the same host and is a trusted origin.
const webOrigin = "http://localhost:3000";
const password = "correct horse battery";

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: apiOrigin,
        SWAR_TRUSTED_ORIGINS: webOrigin,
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

function cookiesOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return list
    .map((c: string) => c.split(";")[0] ?? "")
    .filter((c) => !c.endsWith("="))
    .join("; ");
}

const join = (...cookies: string[]) => cookies.filter(Boolean).join("; ");
const b64url = (b: Buffer) => b.toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

/** The smallest CBOR encoder that covers WebAuthn attestation objects and COSE keys. */
function cbor(value: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  };
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const s = Buffer.from(value);
    return Buffer.concat([head(3, s.length), s]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (value instanceof Map) {
    const parts = [...value].flatMap(([k, v]) => [cbor(k), cbor(v)]);
    return Buffer.concat([head(5, value.size), ...parts]);
  }
  throw new Error(`cbor: unsupported ${typeof value}`);
}

/** A platform authenticator holding one ES256 credential. */
class SoftAuthenticator {
  readonly credentialId = randomBytes(16);
  private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private counter = 0;

  private authData(rpId: string, flags: number, attested?: Buffer) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter++);
    return Buffer.concat([
      sha256(rpId),
      Buffer.from([flags]),
      counter,
      attested ?? Buffer.alloc(0),
    ]);
  }

  private coseKey() {
    const jwk = (this.keys.publicKey as KeyObject).export({ format: "jwk" });
    return cbor(
      new Map<number, unknown>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(jwk.x ?? "", "base64url")],
        [-3, Buffer.from(jwk.y ?? "", "base64url")],
      ]),
    );
  }

  create(options: { challenge: string; rp: { id: string } }, origin: string) {
    const clientData = Buffer.from(
      JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin }),
    );
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.credentialId.length);
    const attested = Buffer.concat([Buffer.alloc(16), idLen, this.credentialId, this.coseKey()]);
    // Flags: user present, user verified, attested credential data.
    const authData = this.authData(options.rp.id, 0x45, attested);
    const attestationObject = cbor(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64url(clientData),
        attestationObject: b64url(attestationObject),
        transports: ["internal"],
      },
    };
  }

  get(options: { challenge: string; rpId: string }, origin: string) {
    const clientData = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin }),
    );
    const authData = this.authData(options.rpId, 0x05);
    const signature = sign(
      "sha256",
      Buffer.concat([authData, sha256(clientData)]),
      this.keys.privateKey,
    );
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
      },
    };
  }
}

const post = (url: string, payload: object, cookie = "") =>
  app.inject({
    method: "POST",
    url,
    headers: { origin: webOrigin, ...(cookie ? { cookie } : {}) },
    payload,
  });
const get = (url: string, cookie = "") =>
  app.inject({ url, headers: { origin: webOrigin, ...(cookie ? { cookie } : {}) } });

describe("passkeys", () => {
  it("registers a passkey, signs in with it, and removes it", async () => {
    const email = "passkey@example.com";
    const signUp = await post("/api/auth/sign-up/email", { email, password, name: "Pass Key" });
    expect(signUp.statusCode, signUp.body).toBe(200);
    const session = cookiesOf(signUp);
    const device = new SoftAuthenticator();

    // Registration needs a signed-in, recent session.
    const anonymous = await get("/api/auth/passkey/generate-register-options");
    expect(anonymous.statusCode).toBe(401);
    const regOptions = await get("/api/auth/passkey/generate-register-options", session);
    expect(regOptions.statusCode, regOptions.body).toBe(200);
    const reg = regOptions.json();
    expect(reg.rp.id).toBe("localhost");
    const registered = await post(
      "/api/auth/passkey/verify-registration",
      { response: device.create(reg, webOrigin), name: "Laptop" },
      join(session, cookiesOf(regOptions)),
    );
    expect(registered.statusCode, registered.body).toBe(200);
    const passkeyId = registered.json().id as string;

    const list = await get("/api/auth/passkey/list-user-passkeys", session);
    expect(list.json()).toMatchObject([{ id: passkeyId, name: "Laptop", backedUp: false }]);

    // Sign in without a password.
    const authOptions = await get("/api/auth/passkey/generate-authenticate-options");
    expect(authOptions.statusCode, authOptions.body).toBe(200);
    const challenge = authOptions.json();
    const signedIn = await post(
      "/api/auth/passkey/verify-authentication",
      { response: device.get(challenge, webOrigin) },
      cookiesOf(authOptions),
    );
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const passkeySession = cookiesOf(signedIn);
    expect(passkeySession).toMatch(/session_token=/);
    const me = await get("/api/auth/get-session", passkeySession);
    expect(me.json().user.email).toBe(email);

    // An assertion made for another site is refused.
    const again = await get("/api/auth/passkey/generate-authenticate-options");
    const forged = await post(
      "/api/auth/passkey/verify-authentication",
      { response: device.get(again.json(), "https://evil.example") },
      cookiesOf(again),
    );
    expect(forged.statusCode).toBe(400);
    expect(cookiesOf(forged)).not.toMatch(/session_token=/);

    const removed = await post("/api/auth/passkey/delete-passkey", { id: passkeyId }, session);
    expect(removed.statusCode, removed.body).toBe(200);
    const after = await get("/api/auth/passkey/list-user-passkeys", session);
    expect(after.json()).toEqual([]);

    const audit = await app.inject({ url: "/v1/audit-log?limit=50", headers: { cookie: session } });
    expect(audit.statusCode, audit.body).toBe(200);
    const events = audit.json().data as { action: string; metadata?: { name?: string } }[];
    const actions = events.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.passkey_added", "auth.passkey_removed"]));
    expect(events.find((e) => e.action === "auth.passkey_added")?.metadata?.name).toBe("Laptop");
  });
});

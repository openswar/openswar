// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace single sign-on with an OpenID Connect provider, against Postgres and a mock IdP.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { member, ssoProvider, user } from "../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let testDb: TestDatabase;
let idp: Server;
let issuer: string;
const origin = "http://localhost:8080";
const password = "correct horse battery";
const clientId = "swar-test";
const clientSecret = "idp-client-secret";

/** A minimal OpenID provider: discovery, JWKS, an authorize endpoint that signs in at once, token. */
function startIdp(): Promise<Server> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { nonce?: string; email: string }>();
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const idToken = (claims: object) => {
    const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
    const body = b64(claims);
    const sig = sign("sha256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
    return `${head}.${body}.${sig}`;
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const json = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        userinfo_endpoint: `${issuer}/userinfo`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/authorize") {
      // The "user" signs in at the IdP as whoever login_hint names.
      const code = randomBytes(12).toString("hex");
      codes.set(code, {
        email: url.searchParams.get("login_hint") ?? "nobody@corp.example",
        ...(url.searchParams.get("nonce")
          ? { nonce: url.searchParams.get("nonce") as string }
          : {}),
      });
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/token" && req.method === "POST") {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const form = new URLSearchParams(raw);
        const grant = codes.get(form.get("code") ?? "");
        if (!grant) return json(400, { error: "invalid_grant" });
        codes.delete(form.get("code") ?? "");
        const now = Math.floor(Date.now() / 1000);
        json(200, {
          access_token: `at-${grant.email}`,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken({
            iss: issuer,
            aud: clientId,
            sub: `sub-${grant.email}`,
            email: grant.email,
            email_verified: true,
            name: "Alice Corp",
            iat: now,
            exp: now + 300,
            ...(grant.nonce ? { nonce: grant.nonce } : {}),
          }),
        });
      });
      return;
    }
    if (url.pathname === "/userinfo") {
      const email = (req.headers.authorization ?? "").replace(/^Bearer at-/, "");
      return json(200, { sub: `sub-${email}`, email, email_verified: true, name: "Alice Corp" });
    }
    json(404, { error: "not_found" });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

beforeAll(async () => {
  idp = await startIdp();
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  testDb = await createTestDatabase();
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: origin,
        // An IdP on a private network must be trusted by the operator.
        SWAR_TRUSTED_ORIGINS: issuer,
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
  idp.close();
});

function cookiesOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return list
    .map((c: string) => c.split(";")[0] ?? "")
    .filter((c) => !c.endsWith("="))
    .join("; ");
}

/** The workspaces an account belongs to, with its role in each. */
async function membershipsOf(email: string) {
  return testDb.database.db
    .select({ workspaceId: member.organizationId, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(user.email, email));
}

const post = (url: string, payload: object, cookie = "") =>
  app.inject({
    method: "POST",
    url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    payload,
  });

describe("single sign-on", () => {
  it("signs people in through a workspace's verified OIDC provider", async () => {
    const signUp = await post("/api/auth/sign-up/email", {
      email: "owner@corp.example",
      password,
      name: "Owner",
    });
    expect(signUp.statusCode, signUp.body).toBe(200);
    const owner = cookiesOf(signUp);
    const [own] = await membershipsOf("owner@corp.example");
    const workspaceId = own?.workspaceId as string;
    expect(workspaceId).toBeTruthy();

    const provider = {
      providerId: "corp",
      issuer,
      domain: "corp.example",
      oidcConfig: { clientId, clientSecret, pkce: true },
    };
    // Providers always belong to a workspace.
    const personal = await post("/api/auth/sso/register", provider, owner);
    expect(personal.statusCode).toBe(400);
    const registered = await post(
      "/api/auth/sso/register",
      { ...provider, organizationId: workspaceId },
      owner,
    );
    expect(registered.statusCode, registered.body).toBe(200);
    const reg = registered.json();
    expect(reg.domainVerified).toBe(false);
    expect(reg.domainVerificationToken).toEqual(expect.any(String));
    expect(reg.redirectURI).toBe(`${origin}/api/auth/sso/callback/corp`);
    expect(reg.oidcConfig.tokenEndpoint).toBe(`${issuer}/token`);

    const start = () =>
      post("/api/auth/sign-in/sso", {
        email: "alice@corp.example",
        loginHint: "alice@corp.example",
        callbackURL: `${origin}/`,
      });
    // Until the domain is proven, the provider cannot sign anyone in.
    const early = await start();
    expect(early.statusCode).toBe(401);

    // Stand-in for the DNS TXT check at _swar-sso-corp.corp.example.
    await testDb.database.db
      .update(ssoProvider)
      .set({ domainVerified: true })
      .where(eq(ssoProvider.providerId, "corp"));

    const begin = await start();
    expect(begin.statusCode, begin.body).toBe(200);
    const { url } = begin.json() as { url: string };
    expect(url.startsWith(`${issuer}/authorize?`)).toBe(true);
    const atIdp = await fetch(url, { redirect: "manual" });
    expect(atIdp.status).toBe(302);
    const callback = new URL(atIdp.headers.get("location") ?? "");
    expect(callback.pathname).toBe("/api/auth/sso/callback/corp");

    const done = await app.inject({
      url: `${callback.pathname}${callback.search}`,
      headers: { cookie: cookiesOf(begin) },
    });
    expect(done.statusCode, done.body).toBe(302);
    expect(done.headers.location).toBe(`${origin}/`);
    const alice = cookiesOf(done);
    expect(alice).toMatch(/session_token=/);
    const me = (
      await app.inject({ url: "/api/auth/get-session", headers: { cookie: alice } })
    ).json();
    expect(me.user.email).toBe("alice@corp.example");

    // The provider cannot create accounts outside its own verified domain, not even in a
    // domain another provider has verified.
    const other = await post(
      "/api/auth/sso/register",
      {
        ...provider,
        providerId: "other",
        domain: "elsewhere.example",
        organizationId: workspaceId,
      },
      owner,
    );
    expect(other.statusCode, other.body).toBe(200);
    await testDb.database.db
      .update(ssoProvider)
      .set({ domainVerified: true })
      .where(eq(ssoProvider.providerId, "other"));
    const foreign = await post("/api/auth/sign-in/sso", {
      providerId: "corp",
      loginHint: "mallory@elsewhere.example",
      callbackURL: `${origin}/`,
    });
    expect(foreign.statusCode, foreign.body).toBe(200);
    const atIdp2 = await fetch((foreign.json() as { url: string }).url, { redirect: "manual" });
    const back = new URL(atIdp2.headers.get("location") ?? "");
    const refused = await app.inject({
      url: `${back.pathname}${back.search}`,
      headers: { cookie: cookiesOf(foreign) },
    });
    expect(String(refused.headers["set-cookie"] ?? "")).not.toMatch(/session_token=[^;]/);
    expect(await membershipsOf("mallory@elsewhere.example")).toEqual([]);
    const [mallory] = await testDb.database.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, "mallory@elsewhere.example"));
    expect(mallory).toBeUndefined();

    // Alice joined the provider's workspace as a member, and has no personal workspace.
    expect(await membershipsOf("alice@corp.example")).toEqual([{ workspaceId, role: "member" }]);
    const active = await app.inject({ url: "/v1/workspace", headers: { cookie: alice } });
    expect(active.json()).toMatchObject({ id: workspaceId, role: "member" });

    // Members cannot manage the workspace's providers.
    const sneaky = await post(
      "/api/auth/sso/register",
      { ...provider, providerId: "corp2", organizationId: workspaceId },
      alice,
    );
    expect(sneaky.statusCode).toBe(403);

    const removed = await post("/api/auth/sso/delete-provider", { providerId: "corp" }, owner);
    expect(removed.statusCode, removed.body).toBe(200);

    const audit = await app.inject({ url: "/v1/audit-log?limit=50", headers: { cookie: owner } });
    const actions = (audit.json().data as { action: string }[]).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(["sso.provider_created", "sso.provider_deleted"]),
    );
  });

  it("refuses identity providers on private addresses unless trusted", async () => {
    const signUp = await post("/api/auth/sign-up/email", {
      email: "other@else.example",
      password,
      name: "Other",
    });
    const cookie = cookiesOf(signUp);
    const [own] = await membershipsOf("other@else.example");
    const res = await post(
      "/api/auth/sso/register",
      {
        providerId: "intranet",
        issuer: "http://10.1.2.3",
        domain: "else.example",
        organizationId: own?.workspaceId,
        oidcConfig: { clientId, clientSecret },
      },
      cookie,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/discovery document/);
  });

  it("refuses SAML providers configured for SHA-1", async () => {
    const signUp = await post("/api/auth/sign-up/email", {
      email: "saml@sha1.example",
      password,
      name: "Saml",
    });
    const cookie = cookiesOf(signUp);
    const [own] = await membershipsOf("saml@sha1.example");
    const res = await post(
      "/api/auth/sso/register",
      {
        providerId: "legacy-saml",
        issuer: "https://idp.sha1.example",
        domain: "sha1.example",
        organizationId: own?.workspaceId,
        samlConfig: {
          entryPoint: "https://idp.sha1.example/sso",
          cert: "MIIB",
          signatureAlgorithm: "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
          idpMetadata: { entityID: "https://idp.sha1.example" },
          spMetadata: {},
        },
      },
      cookie,
    );
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().code).toBe("SAML_DEPRECATED_CONFIG_ALGORITHM");
  });
});

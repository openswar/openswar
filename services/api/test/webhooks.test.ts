// SPDX-License-Identifier: AGPL-3.0-or-later
// Webhooks against a real Postgres and a local receiver: signing, retries, auto-disable,
// access control, and the events that are forwarded.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { webhookDelivery, webhookEndpoint } from "../src/db/schema.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { DISABLE_AFTER, RETRY_SCHEDULE_S, subscribed } from "../src/webhooks/service.js";
import { generateSecret, SecretBox, sign, verify } from "../src/webhooks/signing.js";
import { checkUrl, isPrivateAddress } from "../src/webhooks/url-guard.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

const origin = { origin: "http://localhost:8080" };

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let app: FastifyInstance;
let testDb: TestDatabase;
let dataDir: string;
let receiver: Server;
let receiverUrl: string;
const received: Received[] = [];
/** Status codes the receiver answers with, in order, per path; then 200. */
const replies = new Map<string, number[]>();
let paths = 0;

beforeAll(async () => {
  receiver = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      const path = req.url ?? "";
      received.push({ path, headers: req.headers, body: Buffer.concat(parts).toString() });
      const status = replies.get(path)?.shift() ?? 200;
      res.writeHead(status, { "content-type": "text/plain" }).end(`reply ${status}`);
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;

  testDb = await createTestDatabase();
  dataDir = await mkdtemp(join(tmpdir(), "swar-webhooks-"));
  const config = {
    ...loadConfig({
      SWAR_DATABASE_URL: testDb.url,
      SWAR_SIGNUP: "open",
      SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
      SWAR_PUBLIC_URL: "http://localhost:8080",
      SWAR_WEBHOOK_ALLOW_PRIVATE: "true",
    }),
    logLevel: "silent" as const,
  };
  app = await buildApp(config, {
    inference: new FakeInference(),
    database: testDb.database,
    blobStore: new FsBlobStore(dataDir),
    webhookPollMs: 0,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(dataDir, { recursive: true, force: true });
  await new Promise((r) => receiver.close(r));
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
    payload: { email, password: "correct horse battery", name: "Tester" },
  });
  expect(res.statusCode, res.body).toBe(200);
  return cookieOf(res);
}

async function call(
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

/** Waits for queued deliveries to be sent. */
async function settle() {
  for (let i = 0; i < 50; i++) {
    await app.webhooks?.idle();
    await new Promise((r) => setTimeout(r, 20));
    if (!(await app.webhooks?.dispatchDue())) {
      await app.webhooks?.idle();
      return;
    }
  }
}

const signatureOk = (secret: string, r: Received) =>
  verify(
    secret,
    {
      id: String(r.headers["webhook-id"]),
      timestamp: String(r.headers["webhook-timestamp"]),
      signature: String(r.headers["webhook-signature"]),
    },
    r.body,
  );

describe("signing", () => {
  it("signs in the Standard Webhooks format and verifies", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/=]{32}$/);
    const now = Math.floor(Date.now() / 1000);
    const sig = sign(secret, "msg_1", now, '{"a":1}');
    expect(sig).toMatch(/^v1,[A-Za-z0-9+/=]{44}$/);
    const headers = { id: "msg_1", timestamp: String(now), signature: `v1,bogus ${sig}` };
    expect(verify(secret, headers, '{"a":1}')).toBe(true);
    expect(verify(secret, headers, '{"a":2}')).toBe(false);
    expect(verify(generateSecret(), headers, '{"a":1}')).toBe(false);
    // Too old to accept (replay protection).
    expect(verify(secret, headers, '{"a":1}', (now + 600) * 1000)).toBe(false);
  });

  it("matches the Standard Webhooks reference vector", () => {
    // From the standard-webhooks test suite.
    const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    expect(sign(secret, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}')).toBe(
      "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    );
  });

  it("encrypts secrets at rest", () => {
    const box = new SecretBox("test-secret-test-secret-test-secret-123");
    const sealed = box.seal("whsec_abc");
    expect(sealed).not.toContain("abc");
    expect(box.open(sealed)).toBe("whsec_abc");
    expect(() => new SecretBox("another-secret-another-secret-12345").open(sealed)).toThrow();
  });

  it("refuses private and odd URLs unless allowed", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "169.254.169.254",
      "192.168.0.1",
      "::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "100.64.0.1",
      // hex and expanded spellings of IPv4-embedding addresses (URL parsing produces these)
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:7f00:0001",
      "::ffff:0:7f00:1",
      "::7f00:1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
      "2001:0:4136:e378::1",
      "fe80::1%eth0",
      "ff02::1",
      "::",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of [
      "8.8.8.8",
      "2606:4700::1111",
      "172.32.0.1",
      "::ffff:808:808",
      "2002:808:808::1",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    expect(() => checkUrl("http://localhost:3000/x", false)).toThrow(/private/);
    expect(() => checkUrl("http://[::1]/x", false)).toThrow(/private/);
    expect(() => checkUrl("http://[::ffff:127.0.0.1]/x", false)).toThrow(/private/);
    expect(() => checkUrl("http://[::ffff:169.254.169.254]/x", false)).toThrow(/private/);
    expect(() => checkUrl("ftp://example.com/x", false)).toThrow(/https/);
    expect(() => checkUrl("https://user:pw@example.com/x", false)).toThrow(/credentials/);
    expect(checkUrl("https://example.com/x", false).hostname).toBe("example.com");
    expect(checkUrl("http://127.0.0.1:9/x", true).port).toBe("9");
  });

  it("matches subscriptions", () => {
    expect(subscribed(["audit.*"], "audit.api_key.created")).toBe(true);
    expect(subscribed(["audit.*"], "auditx")).toBe(false);
    expect(subscribed(["speech.generated"], "transcription.completed")).toBe(false);
    expect(subscribed(["*"], "anything")).toBe(true);
  });
});

describe("webhooks", () => {
  let owner: string;
  let workspaceId: string;

  beforeAll(async () => {
    owner = await signUp("hooks@example.com");
    workspaceId = (await call({ cookie: owner }, "GET", "/v1/workspace")).json().id;
  });

  /** An endpoint with its own receiver path, so tests only see their own deliveries. */
  async function addEndpoint(events: string[], statuses: number[] = []) {
    const path = `/hook/${++paths}`;
    replies.set(path, statuses);
    const res = await call({ cookie: owner }, "POST", "/v1/webhooks", {
      url: receiverUrl.replace("/hook", path),
      events,
      description: "test receiver",
    });
    expect(res.statusCode, res.body).toBe(201);
    const hook = res.json() as { id: string; secret: string; events: string[]; enabled: boolean };
    return { ...hook, path, got: () => received.filter((r) => r.path === path) };
  }

  it("creates endpoints, shows the secret once and sends a signed test event", async () => {
    const hook = await addEndpoint(["webhook.test"]);
    expect(hook.secret).toMatch(/^whsec_/);
    expect(hook.enabled).toBe(true);

    const listed = await call({ cookie: owner }, "GET", "/v1/webhooks");
    expect(listed.json().data.map((e: { id: string }) => e.id)).toContain(hook.id);
    expect(listed.body).not.toContain(hook.secret);
    expect(listed.json().event_types).toContain("speech.generated");

    const test = await call({ cookie: owner }, "POST", `/v1/webhooks/${hook.id}/test`);
    expect(test.statusCode, test.body).toBe(200);
    expect(test.json()).toMatchObject({
      status: "succeeded",
      attempts: 1,
      last_status_code: 200,
      last_response: "reply 200",
    });
    expect(hook.got()).toHaveLength(1);
    const [got] = hook.got() as [Received];
    expect(got.headers["content-type"]).toBe("application/json");
    expect(got.headers["user-agent"]).toBe("OpenSwar-Webhooks/1.0");
    expect(signatureOk(hook.secret, got)).toBe(true);
    expect(JSON.parse(got.body)).toMatchObject({
      type: "webhook.test",
      data: { endpoint_id: hook.id },
    });
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${hook.id}`);
  });

  it("forwards audit events and generations to subscribers only", async () => {
    const audits = await addEndpoint(["audit.*"]);
    const speech = await addEndpoint(["speech.generated"]);

    const key = await call({ cookie: owner }, "POST", "/v1/api-keys", {
      name: "Hooked",
      scopes: ["audio"],
    });
    expect(key.statusCode).toBe(201);
    await settle();
    const auditBodies = audits.got().map((r) => JSON.parse(r.body));
    // Its own creation and the speech endpoint's are audited too.
    expect(auditBodies.map((b) => b.type).sort()).toEqual([
      "audit.api_key.created",
      "audit.webhook.created",
      "audit.webhook.created",
    ]);
    expect(speech.got()).toHaveLength(0);
    const keyEvent = auditBodies.find((b) => b.type === "audit.api_key.created");
    expect(keyEvent.data).toMatchObject({
      action: "api_key.created",
      workspace_id: workspaceId,
      target: { type: "api_key", id: key.json().id },
      actor: { type: "user", label: "hooks@example.com" },
    });
    expect(JSON.stringify(auditBodies)).not.toContain(key.json().secret);
    expect(audits.got().every((r) => signatureOk(audits.secret, r))).toBe(true);

    const spoke = await call(
      { authorization: `Bearer ${key.json().secret}` },
      "POST",
      "/v1/audio/speech",
      {
        model: "tts-1",
        input: "Webhooks say hi",
        voice: "alloy",
        response_format: "wav",
      },
    );
    expect(spoke.statusCode, spoke.body).toBe(200);
    for (let i = 0; i < 20 && speech.got().length === 0; i++) await settle();
    expect(speech.got()).toHaveLength(1);
    const event = JSON.parse((speech.got()[0] as Received).body);
    expect(event).toMatchObject({
      type: "speech.generated",
      data: {
        id: spoke.headers["x-swar-history-item-id"],
        text: "Webhooks say hi",
        characters: 15,
        format: "wav",
        api_key_id: key.json().id,
      },
    });
    expect(signatureOk(speech.secret, speech.got()[0] as Received)).toBe(true);

    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${audits.id}`);
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${speech.id}`);
  });

  it("retries failures on a schedule and keeps the event id", async () => {
    const hook = await addEndpoint(["webhook.ping"], [500, 503]);
    await app.webhooks?.emit(workspaceId, "webhook.ping", { n: 1 });
    await settle();
    expect(hook.got()).toHaveLength(1);
    let [delivery] = (
      await call({ cookie: owner }, "GET", `/v1/webhooks/${hook.id}/deliveries`)
    ).json().data;
    expect(delivery).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status_code: 500,
      last_error: "HTTP 500",
    });
    const wait = new Date(delivery.next_attempt_at).getTime() - Date.now();
    expect(wait).toBeGreaterThan((RETRY_SCHEDULE_S[1] ?? 0) * 1000 - 2000);

    // Make it due now, twice: 503 then success.
    for (const _ of [1, 2]) {
      await testDb.database.db
        .update(webhookDelivery)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(webhookDelivery.id, delivery.id));
      await settle();
    }
    [delivery] = (
      await call({ cookie: owner }, "GET", `/v1/webhooks/${hook.id}/deliveries`)
    ).json().data;
    expect(delivery).toMatchObject({ status: "succeeded", attempts: 3, last_status_code: 200 });
    expect(hook.got()).toHaveLength(3);
    expect(new Set(hook.got().map((r) => r.headers["webhook-id"])).size).toBe(1);
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${hook.id}`);
  });

  it("gives up after the last retry and disables endpoints that keep failing", async () => {
    const hook = await addEndpoint(["webhook.ping"], [500, 500]);
    await testDb.database.db
      .update(webhookEndpoint)
      .set({ consecutiveFailures: DISABLE_AFTER - 1 })
      .where(eq(webhookEndpoint.id, hook.id));
    await app.webhooks?.emit(workspaceId, "webhook.ping", { n: 2 });
    await settle();
    let [delivery] = (
      await call({ cookie: owner }, "GET", `/v1/webhooks/${hook.id}/deliveries`)
    ).json().data;
    // Pretend every earlier retry was used up.
    await testDb.database.db
      .update(webhookDelivery)
      .set({ attempts: RETRY_SCHEDULE_S.length - 1, nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(webhookDelivery.id, delivery.id));
    await settle();
    [delivery] = (
      await call({ cookie: owner }, "GET", `/v1/webhooks/${hook.id}/deliveries`)
    ).json().data;
    expect(delivery).toMatchObject({
      status: "failed",
      attempts: RETRY_SCHEDULE_S.length,
      next_attempt_at: null,
    });

    const endpoint = (await call({ cookie: owner }, "GET", `/v1/webhooks/${hook.id}`)).json();
    expect(endpoint).toMatchObject({ enabled: false, consecutive_failures: DISABLE_AFTER });
    expect(endpoint.disabled_reason).toMatch(/in a row failed/);

    // Disabled endpoints receive nothing new.
    await app.webhooks?.emit(workspaceId, "webhook.ping", { n: 3 });
    await settle();
    expect(hook.got()).toHaveLength(2);

    // A manual resend works while disabled, and re-enabling resets the count.
    const retried = await call(
      { cookie: owner },
      "POST",
      `/v1/webhooks/${hook.id}/deliveries/${delivery.id}/retry`,
    );
    expect(retried.json()).toMatchObject({
      status: "succeeded",
      attempts: RETRY_SCHEDULE_S.length + 1,
    });
    const enabled = await call({ cookie: owner }, "PATCH", `/v1/webhooks/${hook.id}`, {
      enabled: true,
    });
    expect(enabled.json()).toMatchObject({
      enabled: true,
      consecutive_failures: 0,
      disabled_reason: null,
    });

    const { data } = (
      await call({ cookie: owner }, "GET", "/v1/audit-log?action=webhook.enabled")
    ).json();
    expect(data[0]).toMatchObject({ target: { type: "webhook", id: hook.id } });
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${hook.id}`);
  });

  it("rotates the signing secret", async () => {
    const hook = await addEndpoint(["webhook.test"]);
    const rotated = await call({ cookie: owner }, "POST", `/v1/webhooks/${hook.id}/rotate-secret`);
    const { secret } = rotated.json();
    expect(secret).not.toBe(hook.secret);
    await call({ cookie: owner }, "POST", `/v1/webhooks/${hook.id}/test`);
    expect(signatureOk(secret, hook.got()[0] as Received)).toBe(true);
    expect(signatureOk(hook.secret, hook.got()[0] as Received)).toBe(false);
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${hook.id}`);
  });

  it("validates input and limits access to admins and webhooks-scoped keys", async () => {
    const bad = await call({ cookie: owner }, "POST", "/v1/webhooks", {
      url: "https://example.com/x",
      events: ["Not An Event!"],
    });
    expect(bad.statusCode).toBe(400);

    const scoped = (
      await call({ cookie: owner }, "POST", "/v1/api-keys", { name: "Hooks", scopes: ["webhooks"] })
    ).json();
    const other = (
      await call({ cookie: owner }, "POST", "/v1/api-keys", { name: "Audio", scopes: ["audio"] })
    ).json();
    expect(
      (await call({ authorization: `Bearer ${scoped.secret}` }, "GET", "/v1/webhooks")).statusCode,
    ).toBe(200);
    expect(
      (await call({ authorization: `Bearer ${other.secret}` }, "GET", "/v1/webhooks")).statusCode,
    ).toBe(403);

    // Another workspace cannot see this one's endpoints.
    const hook = await addEndpoint(["webhook.test"]);
    const stranger = await signUp("stranger@example.com");
    expect((await call({ cookie: stranger }, "GET", `/v1/webhooks/${hook.id}`)).statusCode).toBe(
      404,
    );
    await call({ cookie: owner }, "DELETE", `/v1/webhooks/${hook.id}`);
  });
});

describe("private addresses", () => {
  it("are refused unless the instance allows them", async () => {
    const db = await createTestDatabase();
    const strict = await buildApp(
      {
        ...loadConfig({
          SWAR_DATABASE_URL: db.url,
          SWAR_SIGNUP: "open",
          SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
          SWAR_PUBLIC_URL: "http://localhost:8080",
        }),
        logLevel: "silent" as const,
      },
      { inference: new FakeInference(), database: db.database, webhookPollMs: 0 },
    );
    await strict.ready();
    try {
      const res = await strict.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: origin,
        payload: { email: "strict@example.com", password: "correct horse battery", name: "S" },
      });
      const created = await strict.inject({
        method: "POST",
        url: "/v1/webhooks",
        headers: { cookie: cookieOf(res), ...origin },
        payload: { url: "http://169.254.169.254/latest/meta-data", events: ["*"] },
      });
      expect(created.statusCode).toBe(400);
      expect(created.json().detail).toMatch(/SWAR_WEBHOOK_ALLOW_PRIVATE/);
    } finally {
      await strict.close();
      await db.drop();
    }
  });
});

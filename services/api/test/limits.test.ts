// SPDX-License-Identifier: AGPL-3.0-or-later
import Fastify, { type FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../src/auth/principal.js";
import { type LimitsOptions, limitsPlugin, tighter } from "../src/limits/plugin.js";
import { MemoryLimitStore } from "../src/limits/store.js";
import type { UsageStore } from "../src/usage/store.js";

const KEY: Principal = { kind: "api_key", keyId: "k1", workspaceId: "ws1", scopes: ["*"] };

// Stands in for the real principal plugin: the caller is chosen per request by header.
const fakePrincipal = fp(
  async (app) => {
    app.decorateRequest("principal", null as never);
    app.decorateRequest("usage", null);
    app.addHook("onRequest", async (request) => {
      const who = request.headers["x-who"];
      request.principal =
        who === "static"
          ? { kind: "static", workspaceId: null, scopes: ["*"] }
          : who === "key2"
            ? { ...KEY, keyId: "k2" }
            : who === "capped"
              ? {
                  ...KEY,
                  keyId: "k3",
                  limits: { requestsPerMinute: 2, ttsCharacters: 5, sttSeconds: null },
                }
              : who === "other-ws"
                ? { ...KEY, keyId: "k4", workspaceId: "ws2" }
                : KEY;
    });
  },
  { name: "swar-principal" },
);

let app: FastifyInstance;
afterEach(() => app?.close());

async function build(opts: Partial<LimitsOptions> = {}) {
  app = Fastify();
  await app.register(fakePrincipal);
  await app.register(limitsPlugin, {
    store: new MemoryLimitStore(),
    requestsPerMinute: 0,
    concurrency: 0,
    quotas: { ttsCharacters: 0, sttSeconds: 0 },
    ...opts,
  });
  let release: () => void = () => {};
  app.get("/plain", async () => ({ ok: true }));
  app.post("/speak", { config: { meter: "tts" } }, async (request) => {
    const text = String((request.body as { text: string }).text);
    request.usage = { model: "m", engineId: null, characters: text.length, audioSeconds: 0 };
    return { ok: true };
  });
  app.get("/authorize", { config: { inference: "stt", concurrency: false } }, async () => ({
    ok: true,
  }));
  app.post("/slow", { config: { meter: "stt" } }, async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ok: true };
  });
  await app.ready();
  return { finishSlow: () => release() };
}

describe("rate limit", () => {
  it("limits each credential per minute and reports headers", async () => {
    await build({ requestsPerMinute: 2 });
    const a = await app.inject({ url: "/plain" });
    expect(a.headers["x-ratelimit-limit-requests"]).toBe("2");
    expect(a.headers["x-ratelimit-remaining-requests"]).toBe("1");
    expect((await app.inject({ url: "/plain" })).statusCode).toBe(200);
    const blocked = await app.inject({ url: "/plain" });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().type).toBe("https://swar.dev/problems/rate_limited");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    // Another key has its own budget; static keys are never limited.
    expect((await app.inject({ url: "/plain", headers: { "x-who": "key2" } })).statusCode).toBe(
      200,
    );
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({ url: "/plain", headers: { "x-who": "static" } });
      expect(res.statusCode).toBe(200);
    }
  });
});

describe("concurrency", () => {
  it("rejects inference beyond the cap and frees the slot when done", async () => {
    const { finishSlow } = await build({ concurrency: 1 });
    const first = app.inject({ method: "POST", url: "/slow" });
    await new Promise((r) => setTimeout(r, 20));
    const second = await app.inject({ method: "POST", url: "/slow" });
    expect(second.statusCode).toBe(429);
    expect(second.json().type).toBe("https://swar.dev/problems/concurrency_limited");
    // Non-inference routes are unaffected.
    expect((await app.inject({ url: "/plain" })).statusCode).toBe(200);
    finishSlow();
    expect((await first).statusCode).toBe(200);
    const third = app.inject({ method: "POST", url: "/slow" });
    await new Promise((r) => setTimeout(r, 20));
    // Session authorization checks quotas but never takes a slot.
    expect((await app.inject({ url: "/authorize" })).statusCode).toBe(200);
    finishSlow();
    expect((await third).statusCode).toBe(200);
  });
});

describe("quotas", () => {
  const speak = (text: string) => app.inject({ method: "POST", url: "/speak", payload: { text } });

  it("counts successful usage and blocks once the month's allowance is spent", async () => {
    await build({ quotas: { ttsCharacters: 10, sttSeconds: 0 } });
    const first = await speak("hello world!"); // 12 chars: allowed, since 0 were used before
    expect(first.statusCode).toBe(200);
    expect(first.headers["x-swar-quota-remaining"]).toBe("10");
    const blocked = await speak("hi");
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().type).toBe("https://swar.dev/problems/quota_exceeded");
    const status = await app.limits?.status("ws1");
    expect(status?.quotas.tts_characters).toMatchObject({ limit: 10, used: 12 });
    expect(status?.quotas.stt_seconds).toMatchObject({ limit: null, used: 0 });
  });

  it("starts from metered usage when a usage store is present", async () => {
    const usageStore = {
      kind: "fake",
      summary: async () => [
        {
          period: new Date(),
          kind: "tts_stream" as const,
          requests: 1,
          errors: 0,
          characters: 95,
          audioSeconds: 4,
        },
        {
          period: new Date(),
          kind: "stt_stream" as const,
          requests: 1,
          errors: 0,
          characters: 0,
          audioSeconds: 30,
        },
      ],
    } as unknown as UsageStore;
    await build({ quotas: { ttsCharacters: 100, sttSeconds: 60 }, usageStore });
    expect((await speak("abcd")).statusCode).toBe(200); // 95 used before, 99 after
    expect((await speak("x")).statusCode).toBe(200); // 100 after
    expect((await speak("x")).statusCode).toBe(429);
    const status = await app.limits?.status("ws1");
    expect(status?.quotas.stt_seconds).toMatchObject({ limit: 60, used: 30 });
    expect((await app.inject({ url: "/authorize" })).statusCode).toBe(200);
  });

  it("refuses realtime sessions once the STT quota is spent", async () => {
    await build({ quotas: { ttsCharacters: 0, sttSeconds: 60 } });
    app.limits?.consume(KEY, "stt", 0, 61);
    await new Promise((r) => setTimeout(r, 5));
    const res = await app.inject({ url: "/authorize" });
    expect(res.statusCode).toBe(429);
    expect(res.json().detail).toMatch(/STT quota of 60 seconds/);
  });
});

describe("overrides and key caps", () => {
  const as = (who: string, url = "/plain") => app.inject({ url, headers: { "x-who": who } });
  const speakAs = (who: string, text: string) =>
    app.inject({ method: "POST", url: "/speak", headers: { "x-who": who }, payload: { text } });

  it("combines limits where 0 or null is unlimited", () => {
    expect(tighter(0, null)).toBe(0);
    expect(tighter(600, null)).toBe(600);
    expect(tighter(0, 5)).toBe(5);
    expect(tighter(600, 5)).toBe(5);
    expect(tighter(3, 5)).toBe(3);
  });

  it("applies a workspace's overrides instead of the defaults", async () => {
    let lookups = 0;
    await build({
      requestsPerMinute: 100,
      quotas: { ttsCharacters: 1000, sttSeconds: 0 },
      workspaceLimits: async (ws) => {
        lookups++;
        return ws === "ws1"
          ? { requestsPerMinute: 1, concurrency: null, ttsCharacters: 0, sttSeconds: 30 }
          : null;
      },
    });
    expect((await as("key1")).statusCode).toBe(200);
    expect((await as("key1")).statusCode).toBe(429);
    // Another workspace keeps the defaults.
    const other = await as("other-ws");
    expect(other.headers["x-ratelimit-limit-requests"]).toBe("100");

    const status = await app.limits?.status("ws1");
    expect(status).toMatchObject({
      requests_per_minute: 1,
      overridden: true,
      key: null,
      quotas: { tts_characters: { limit: null }, stt_seconds: { limit: 30 } },
    });
    expect((await app.limits?.status("ws2"))?.overridden).toBe(false);
    // Cached: one lookup per workspace.
    expect(lookups).toBe(2);
  });

  it("caps a key's rate and counts its own quota", async () => {
    await build({ requestsPerMinute: 100, quotas: { ttsCharacters: 100, sttSeconds: 0 } });
    expect((await speakAs("capped", "abc")).headers["x-swar-quota-remaining"]).toBe("5");
    const second = await speakAs("capped", "abc"); // 3 of 5 used before: allowed, 6 after
    expect(second.headers["x-ratelimit-limit-requests"]).toBe("2");
    expect(second.headers["x-swar-quota-remaining"]).toBe("2");
    const limited = await speakAs("capped", "a");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().type).toBe("https://swar.dev/problems/rate_limited");

    // Other keys of the workspace are unaffected by this key's caps.
    expect((await speakAs("key1", "abcdefgh")).statusCode).toBe(200);
    const status = await app.limits?.status("ws1", {
      ...KEY,
      keyId: "k3",
      limits: { requestsPerMinute: 2, ttsCharacters: 5, sttSeconds: null },
    });
    expect(status?.quotas.tts_characters).toMatchObject({ limit: 100, used: 14 });
    expect(status?.key).toMatchObject({
      requests_per_minute: 2,
      quotas: { tts_characters: { limit: 5, used: 6 }, stt_seconds: { limit: null } },
    });
  });

  it("refuses a key over its own quota with a key-specific message", async () => {
    await build({ quotas: { ttsCharacters: 0, sttSeconds: 0 } });
    expect((await speakAs("capped", "abcdef")).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    const res = await speakAs("capped", "x");
    expect(res.statusCode).toBe(429);
    expect(res.json().detail).toMatch(/This API key has used its monthly TTS quota of 5/);
  });
});

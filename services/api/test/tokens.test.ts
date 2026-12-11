// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { redeemToken } from "../src/auth/tokens.js";
import { loadConfig } from "../src/config.js";
import { MemoryLimitStore } from "../src/limits/store.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
const KEY = "static-test-key";
const auth = { authorization: `Bearer ${KEY}` };

beforeEach(async () => {
  app = await buildApp(
    { ...loadConfig({ SWAR_API_KEYS: KEY }), logLevel: "silent" },
    { inference: new FakeInference() },
  );
  await app.ready();
});
afterEach(() => app.close());

const mint = (body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/single-use-tokens", headers: auth, payload: body });

describe("single-use tokens", () => {
  it("opens its endpoint once", async () => {
    const res = await mint({ type: "realtime_transcription", ttl_seconds: 60 });
    expect(res.statusCode).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { token, expires_at } = res.json();
    expect(token).toMatch(/^swar_st_/);
    expect(Date.parse(expires_at) - Date.now()).toBeGreaterThan(55_000);

    const use = () =>
      app.inject({ url: "/v1/realtime/authorize", headers: { "x-api-key": token } });
    const first = await use();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ kind: "static", scopes: ["audio"] });
    expect((await use()).statusCode).toBe(401);
  });

  it("is rejected elsewhere without being spent", async () => {
    const { token } = (await mint({ type: "realtime_transcription" })).json();
    const other = await app.inject({ url: "/v1/whoami", headers: { "x-api-key": token } });
    expect(other.statusCode).toBe(401);
    // Another token type's endpoint must not spend it either.
    const store = new MemoryLimitStore();
    const { mintToken } = await import("../src/auth/tokens.js");
    const issuer = { kind: "static", workspaceId: null, scopes: ["*"] } as const;
    const minted = await mintToken(store, issuer, "realtime_transcription", 60);
    expect(await redeemToken(store, minted.token, "/v1/audio/speech/stream")).toBeNull();
    expect(await redeemToken(store, minted.token, "/v1/realtime/authorize")).not.toBeNull();
    const right = await app.inject({
      url: "/v1/realtime/authorize",
      headers: { "x-api-key": token },
    });
    expect(right.statusCode).toBe(200);
  });

  it("needs a credential and a known type", async () => {
    const anonymous = await app.inject({
      method: "POST",
      url: "/v1/single-use-tokens",
      payload: { type: "speech_stream" },
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await mint({ type: "admin" })).statusCode).toBe(400);
    expect((await mint({ type: "speech_stream", ttl_seconds: 3600 })).statusCode).toBe(400);
  });
});

describe("redeemToken", () => {
  it("expires and narrows the issuer's scopes", async () => {
    let now = 0;
    const store = new MemoryLimitStore(() => now);
    const issuer = { kind: "api_key", keyId: "k", workspaceId: "w", scopes: ["*"] } as const;
    await store.put("x", "y", 1000);
    now = 1000;
    expect(await store.take("x")).toBeNull();

    const { mintToken } = await import("../src/auth/tokens.js");
    const { token } = await mintToken(store, issuer, "speech_stream", 60);
    expect(await redeemToken(store, token, "/v1/audio/speech/stream")).toEqual({
      ...issuer,
      scopes: ["audio"],
    });

    const narrow = { ...issuer, scopes: ["history"] };
    const second = await mintToken(store, narrow, "speech_stream", 60);
    expect(await redeemToken(store, second.token, "/v1/audio/speech/stream")).toBeNull();
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Pronunciation dictionaries against a real Postgres.
import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let testDb: TestDatabase;
let inference: FakeInference;

beforeAll(async () => {
  testDb = await createTestDatabase();
  inference = new FakeInference();
  app = await buildApp(
    {
      ...loadConfig({
        SWAR_DATABASE_URL: testDb.url,
        SWAR_SIGNUP: "open",
        SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
        SWAR_PUBLIC_URL: "http://localhost:8080",
      }),
      logLevel: "silent",
    },
    { inference, database: testDb.database },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
});

async function signUp(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:8080" },
    payload: { email, password: "correct horse battery", name: "Tester" },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookies = res.headers["set-cookie"];
  const list = Array.isArray(cookies) ? cookies : [cookies ?? ""];
  return list.map((c) => c.split(";")[0]).join("; ");
}

async function keyFor(cookie: string, scopes: string[]): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/api-keys",
    headers: { cookie },
    payload: { name: "k", scopes },
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { secret: string }).secret;
}

const PLS = `<?xml version="1.0"?>
<lexicon version="1.0" xmlns="http://www.w3.org/2005/01/pronunciation-lexicon" alphabet="ipa" xml:lang="en-GB">
  <lexeme><grapheme>Swar</grapheme><phoneme>sʋər</phoneme></lexeme>
  <lexeme><grapheme>SQL</grapheme><alias>sequel</alias></lexeme>
  <lexeme><grapheme>GIF</grapheme><phoneme alphabet="x-sampa">dZIf</phoneme></lexeme>
</lexicon>`;

describe("pronunciation dictionaries", () => {
  it("creates, lists, updates, exports and deletes", async () => {
    const cookie = await signUp("pd-a@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/v1/pronunciation-dictionaries",
      headers: { cookie },
      payload: { name: "Brand", rules: [{ grapheme: "Swar", phoneme: "sʋər" }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const dict = created.json();
    expect(dict).toMatchObject({ name: "Brand", version: 1, rule_count: 1, language: null });

    const list = await app.inject({
      method: "GET",
      url: "/v1/pronunciation-dictionaries",
      headers: { cookie },
    });
    expect(list.json().data.map((d: { id: string }) => d.id)).toEqual([dict.id]);
    expect(list.json().data[0].rules).toBeUndefined();

    const renamed = await app.inject({
      method: "PATCH",
      url: `/v1/pronunciation-dictionaries/${dict.id}`,
      headers: { cookie },
      payload: { name: "Brand names" },
    });
    expect(renamed.json()).toMatchObject({ name: "Brand names", version: 1 });
    const rewritten = await app.inject({
      method: "PATCH",
      url: `/v1/pronunciation-dictionaries/${dict.id}`,
      headers: { cookie },
      payload: {
        rules: [
          { grapheme: "Swar", alias: "Svar" },
          { grapheme: "AT&T", alias: "A T and T" },
        ],
      },
    });
    expect(rewritten.json()).toMatchObject({ version: 2, rule_count: 2 });

    const pls = await app.inject({
      method: "GET",
      url: `/v1/pronunciation-dictionaries/${dict.id}/pls`,
      headers: { cookie },
    });
    expect(pls.statusCode).toBe(200);
    expect(pls.headers["content-type"]).toContain("application/pls+xml");
    expect(pls.headers["content-disposition"]).toBe('attachment; filename="Brand_names.pls"');
    expect(pls.body).toContain("<grapheme>AT&amp;T</grapheme>");

    const del = await app.inject({
      method: "DELETE",
      url: `/v1/pronunciation-dictionaries/${dict.id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    const gone = await app.inject({
      method: "GET",
      url: `/v1/pronunciation-dictionaries/${dict.id}`,
      headers: { cookie },
    });
    expect(gone.statusCode).toBe(404);
  });

  it("validates rules", async () => {
    const cookie = await signUp("pd-b@example.com");
    const res = await app.inject({
      method: "POST",
      url: "/v1/pronunciation-dictionaries",
      headers: { cookie },
      payload: { name: "Bad", rules: [{ grapheme: "x" }] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("imports PLS and applies it to speech with phoneme segments", async () => {
    const cookie = await signUp("pd-c@example.com");
    const imported = await app.inject({
      method: "POST",
      url: "/v1/pronunciation-dictionaries/import",
      headers: { cookie },
      payload: { name: "Imported", pls: PLS },
    });
    expect(imported.statusCode, imported.body).toBe(201);
    const dict = imported.json();
    expect(dict).toMatchObject({ language: "en-GB", rule_count: 2, skipped: 1 });

    const preview = await app.inject({
      method: "POST",
      url: "/v1/pronunciation-dictionaries/preview",
      headers: { cookie },
      payload: { text: "Swar speaks SQL.", pronunciation_dictionaries: [dict.id] },
    });
    expect(preview.json()).toEqual({
      text: "Swar speaks sequel.",
      matches: 2,
      segments: [
        { text: "Swar", phonemes: "sʋər" },
        { text: " speaks sequel.", phonemes: "" },
      ],
    });

    const key = await keyFor(cookie, ["audio"]);
    inference.synthCalls = [];
    const speech = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${key}` },
      payload: {
        model: "tts-1",
        voice: "alloy",
        input: "Swar speaks SQL.",
        response_format: "wav",
        store: false,
        pronunciation_dictionaries: [dict.id],
      },
    });
    expect(speech.statusCode, speech.body).toBe(200);
    expect(speech.headers["x-swar-pronunciation-matches"]).toBe("2");
    expect(inference.synthCalls[0]).toMatchObject({
      text: "Swar speaks sequel.",
      segments: [
        { text: "Swar", phonemes: "sʋər" },
        { text: " speaks sequel.", phonemes: "" },
      ],
    });

    // The key lacks the pronunciation scope for management, but can still use dictionaries.
    const denied = await app.inject({
      method: "GET",
      url: "/v1/pronunciation-dictionaries",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("isolates workspaces and rejects unknown ids", async () => {
    const owner = await signUp("pd-d@example.com");
    const other = await signUp("pd-e@example.com");
    const dict = (
      await app.inject({
        method: "POST",
        url: "/v1/pronunciation-dictionaries",
        headers: { cookie: owner },
        payload: { name: "Mine", rules: [{ grapheme: "a", alias: "b" }] },
      })
    ).json();
    const get = await app.inject({
      method: "GET",
      url: `/v1/pronunciation-dictionaries/${dict.id}`,
      headers: { cookie: other },
    });
    expect(get.statusCode).toBe(404);
    const speech = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { cookie: other },
      payload: {
        model: "tts-1",
        voice: "alloy",
        input: "a",
        pronunciation_dictionaries: [dict.id],
      },
    });
    expect(speech.statusCode).toBe(404);
    expect(speech.json().detail).toContain(dict.id);
  });

  it("applies dictionaries per sentence on the speech stream", async () => {
    const cookie = await signUp("pd-f@example.com");
    const dict = (
      await app.inject({
        method: "POST",
        url: "/v1/pronunciation-dictionaries",
        headers: { cookie },
        payload: { name: "S", rules: [{ grapheme: "Swar", phoneme: "sʋər" }] },
      })
    ).json();
    const key = await keyFor(cookie, ["audio"]);
    inference.synthCalls = [];
    const ws = (await app.injectWS("/v1/audio/speech/stream", {
      headers: { authorization: `Bearer ${key}` },
    })) as unknown as WebSocket;
    const events: { type: string; code?: string }[] = [];
    ws.on("message", (raw: Buffer) => events.push(JSON.parse(raw.toString())));
    const closed = new Promise<void>((resolve) => ws.on("close", () => resolve()));
    const send = (e: Record<string, unknown>) => ws.send(JSON.stringify(e));
    send({ type: "session.update", voice: "af_heart", pronunciation_dictionaries: ["nope"] });
    send({ type: "session.update", voice: "af_heart", pronunciation_dictionaries: [dict.id] });
    send({ type: "text.append", text: "Hi Swar. " });
    send({ type: "session.close" });
    await closed;
    expect(events.find((e) => e.type === "error")?.code).toBe("unknown_dictionary");
    expect(inference.synthCalls[0]?.segments).toEqual([
      { text: "Hi ", phonemes: "" },
      { text: "Swar", phonemes: "sʋər" },
      { text: ".", phonemes: "" },
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Streaming TTS over WebSocket against a fake inference backend.

import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, redactUrl } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FakeInference, invalidArgument } from "./fake-inference.js";

let app: FastifyInstance;
let inference: FakeInference;

async function start(env: NodeJS.ProcessEnv = {}) {
  inference = new FakeInference();
  app = await buildApp({ ...loadConfig(env), logLevel: "silent" }, { inference });
  await app.ready();
}

afterEach(async () => {
  await app?.close();
});

type Event = { type: string; [k: string]: unknown };

/** Collects server events; `next(type)` returns them in arrival order, one per call. */
function recorder(ws: WebSocket) {
  const events: Event[] = [];
  const consumed = new Map<string, number>();
  let wake: (() => void) | null = null;
  ws.on("message", (raw: Buffer) => {
    events.push(JSON.parse(raw.toString()) as Event);
    wake?.();
  });
  const closed = new Promise<number>((resolve) => ws.on("close", (code: number) => resolve(code)));
  return {
    events,
    closed,
    send: (event: Record<string, unknown>) => ws.send(JSON.stringify(event)),
    async next(type: string): Promise<Event> {
      for (;;) {
        const index = consumed.get(type) ?? 0;
        const match = events.filter((e) => e.type === type)[index];
        if (match) {
          consumed.set(type, index + 1);
          return match;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

const open = async (headers: Record<string, string> = {}, url = "/v1/audio/speech/stream") =>
  recorder((await app.injectWS(url, { headers })) as unknown as WebSocket);

describe("streaming speech", () => {
  it("speaks each sentence as it completes and reports usage", async () => {
    await start();
    const ws = await open();
    ws.send({ type: "session.update", voice: "alloy", sample_rate: 16000 });
    const created = await ws.next("session.created");
    expect(created).toMatchObject({ voice: "alloy", format: "pcm_s16le", sample_rate: 16000 });

    ws.send({ type: "text.append", text: "Hello there. How" });
    ws.send({ type: "text.append", text: " are you?" });
    ws.send({ type: "text.flush" });
    const done = await ws.next("audio.done");
    expect(done).toEqual({ type: "audio.done", chunks: 4, duration_s: 1 });
    expect(inference.synthCalls.map((c) => c.text)).toEqual(["Hello there.", "How are you?"]);
    expect(inference.synthCalls[0]).toMatchObject({
      voiceId: "af_alloy",
      format: "pcm",
      sampleRate: 16000,
    });

    const deltas = ws.events.filter((e) => e.type === "audio.delta");
    expect(deltas.map((d) => d.seq)).toEqual([0, 1, 2, 3]);
    expect(Buffer.from(deltas[0]?.audio as string, "base64").toString()).toBe("RIFF");

    ws.send({ type: "text.append", text: "Last words" });
    ws.send({ type: "session.close" });
    const closed = await ws.next("session.closed");
    expect(closed).toEqual({
      type: "session.closed",
      usage: { characters: 35, audio_seconds: 1.5 },
    });
    expect(await ws.closed).toBe(1000);
    expect(inference.synthCalls.at(-1)?.text).toBe("Last words");
  });

  it("requires session.update before text", async () => {
    await start();
    const ws = await open();
    ws.send({ type: "text.append", text: "Hi." });
    expect(await ws.next("error")).toMatchObject({ code: "invalid_event", fatal: false });
    expect(inference.synthCalls).toEqual([]);
  });

  it("rejects malformed and unknown events without closing", async () => {
    await start();
    const ws = await open();
    ws.send({ type: "session.update", voice: "alloy", bogus: true });
    expect(await ws.next("error")).toMatchObject({ code: "invalid_event" });
    ws.send({ type: "session.update", voice: "alloy" });
    expect(await ws.next("session.created")).toMatchObject({ sample_rate: 24000 });
  });

  it("reports engine errors and keeps the session usable", async () => {
    await start();
    const ws = await open();
    ws.send({ type: "session.update", voice: "zz" });
    await ws.next("session.created");
    inference.failWith = invalidArgument("unknown kokoro voice 'zz'");
    ws.send({ type: "text.append", text: "First. " });
    expect(await ws.next("error")).toMatchObject({ code: "unknown_voice", fatal: false });
    inference.failWith = null;
    ws.send({ type: "session.update", voice: "alloy" });
    ws.send({ type: "text.append", text: "Second." });
    ws.send({ type: "text.flush" });
    expect(await ws.next("audio.done")).toMatchObject({ chunks: 2 });
    expect(inference.synthCalls.at(-1)).toMatchObject({ text: "Second.", voiceId: "af_alloy" });
  });

  it("sends character alignment on the session timeline", async () => {
    await start();
    const ws = await open();
    ws.send({ type: "session.update", voice: "alloy", alignment: true });
    ws.send({ type: "text.append", text: "Hi there. Bye now. " });
    const first = await ws.next("audio.delta");
    const second = await ws.next("audio.delta");
    expect(second.alignment).toBeUndefined(); // only the first delta of a sentence carries it
    const a = first.alignment as { chars: string[]; start_ms: number[]; duration_ms: number[] };
    expect(a.chars.join("")).toBe("Hi there.");
    expect(a.start_ms[0]).toBe(0);
    expect(a.start_ms.at(-1)! + a.duration_ms.at(-1)!).toBe(500);
    const next = (await ws.next("audio.delta")).alignment as {
      chars: string[];
      start_ms: number[];
    };
    expect(next.chars.join("")).toBe("Bye now.");
    expect(next.start_ms[0]).toBe(500); // after the first sentence's 0.5 s
    expect(ws.events.some((e) => e.type === "error")).toBe(false);
  });
});

describe("streaming speech auth", () => {
  it("accepts a key in the query string for WebSocket upgrades only", async () => {
    await start({ SWAR_API_KEYS: "static-test-key" });
    await expect(app.injectWS("/v1/audio/speech/stream")).rejects.toThrow();
    const ws = await open({}, "/v1/audio/speech/stream?api_key=static-test-key");
    ws.send({ type: "session.update", voice: "alloy" });
    expect(await ws.next("session.created")).toBeTruthy();

    const http = await app.inject({ method: "GET", url: "/v1/models?api_key=static-test-key" });
    expect(http.statusCode).toBe(401);
  });

  it("redacts query keys from logged URLs", () => {
    expect(redactUrl("/v1/audio/speech/stream?api_key=swar_sk_abc&x=1")).toBe(
      "/v1/audio/speech/stream?api_key=[redacted]&x=1",
    );
  });
});

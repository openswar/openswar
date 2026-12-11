// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Swar, type WebSocketLike } from "../src/index.js";

type Listener = (event: never) => void;

/** In-memory WebSocket: records what the client sends and lets the test play the server. */
class FakeSocket implements WebSocketLike {
  static last: FakeSocket | null = null;
  readyState = 0;
  binaryType = "blob";
  sent: (string | ArrayBufferLike | ArrayBufferView)[] = [];
  private listeners = new Map<string, Listener[]>();

  constructor(readonly url: string) {
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit("open", {});
    });
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  private emit(type: string, event: unknown) {
    for (const l of this.listeners.get(type) ?? []) l(event as never);
  }

  send(data: string | ArrayBufferLike | ArrayBufferView) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  server(event: Record<string, unknown>) {
    this.emit("message", { data: JSON.stringify(event) });
  }

  json(): unknown[] {
    return this.sent.filter((d) => typeof d === "string").map((d) => JSON.parse(d as string));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("realtime sessions", () => {
  it("streams speech: sends session.update, decodes audio deltas, ends on close", async () => {
    const swar = new Swar({
      apiKey: "swar_sk_rt",
      baseUrl: "https://swar.example.com",
      WebSocket: FakeSocket,
    });
    const session = swar.speech.stream({ voice: "af_heart" });
    await session.ready();
    const socket = FakeSocket.last as FakeSocket;
    expect(socket.url).toBe("wss://swar.example.com/v1/audio/speech/stream?api_key=swar_sk_rt");
    session.append("Hello there. ");
    session.close();
    await tick();
    expect(socket.json()).toEqual([
      { type: "session.update", voice: "af_heart" },
      { type: "text.append", text: "Hello there. " },
      { type: "session.close" },
    ]);

    socket.server({
      type: "session.created",
      session_id: "s",
      model: "default",
      voice: "af_heart",
      format: "pcm_s16le",
      sample_rate: 24000,
    });
    socket.server({ type: "audio.delta", seq: 0, audio: btoa("\x01\x02") });
    socket.server({ type: "audio.delta", seq: 1, audio: btoa("\x03") });
    socket.server({ type: "audio.done", chunks: 2, duration_s: 0.1 });
    socket.server({ type: "session.closed", usage: { characters: 13, audio_seconds: 0.1 } });
    socket.close(1000);

    const chunks: number[][] = [];
    for await (const chunk of session.audio()) chunks.push([...chunk]);
    expect(chunks).toEqual([[1, 2], [3]]);
  });

  it("transcribes: binary PCM goes out, events come back in order", async () => {
    const swar = new Swar({
      baseUrl: "http://api:8080",
      realtimeUrl: "http://gateway:8090",
      WebSocket: FakeSocket,
    });
    const session = swar.transcriptions.stream({ sample_rate: 16_000, vad: { enabled: false } });
    await session.ready();
    const socket = FakeSocket.last as FakeSocket;
    expect(socket.url).toBe("ws://gateway:8090/v1/audio/transcriptions/stream");
    const browser = new Swar({
      realtimeUrl: "https://gw",
      token: "swar_st_t",
      WebSocket: FakeSocket,
    });
    browser.transcriptions.stream({ sample_rate: 16_000 });
    expect((FakeSocket.last as FakeSocket).url).toBe(
      "wss://gw/v1/audio/transcriptions/stream?token=swar_st_t",
    );
    FakeSocket.last = socket;
    const pcm = new Int16Array([1, -1, 2]);
    session.send(pcm);
    session.commit();
    expect(socket.sent[1]).toBeInstanceOf(Uint8Array);
    expect((socket.sent[1] as Uint8Array).byteLength).toBe(6);
    expect(socket.json()).toEqual([
      { type: "session.update", sample_rate: 16000, vad: { enabled: false } },
      { type: "audio.commit" },
    ]);

    socket.server({ type: "transcript.partial", utterance_id: "u1", text: "hel" });
    socket.server({
      type: "transcript.final",
      utterance_id: "u1",
      text: "hello",
      start: 0,
      end: 1,
    });
    expect(await session.next("transcript.final")).toMatchObject({ text: "hello" });
    socket.close(1000);
    expect(await session.next()).toBeNull();
  });

  it("surfaces abnormal closes as errors", async () => {
    const swar = new Swar({ WebSocket: FakeSocket });
    const session = swar.transcriptions.stream();
    await session.ready();
    (FakeSocket.last as FakeSocket).close(1008, "missing scope: audio");
    await expect(session.next()).rejects.toMatchObject({
      status: 1008,
      detail: "missing scope: audio",
    });
  });
});

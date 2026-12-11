// SPDX-License-Identifier: Apache-2.0
// Realtime WebSocket sessions (contract: packages/api-schema/asyncapi.yaml).
import { SwarError } from "./errors.js";
import type { WebSocketLike } from "./http.js";

export interface RealtimeError {
  type: "error";
  code: string;
  message: string;
  fatal: boolean;
}

export type SpeechServerEvent =
  | {
      type: "session.created";
      session_id: string;
      model: string;
      voice: string;
      format: string;
      sample_rate: number;
    }
  | { type: "audio.delta"; seq: number; audio: string; alignment?: unknown }
  | { type: "audio.done"; chunks: number; duration_s: number }
  | { type: "session.closed"; usage: { characters: number; audio_seconds: number } }
  | RealtimeError;

export type TranscriptionServerEvent =
  | { type: "session.created"; session_id: string; model: string; sample_rate: number }
  | { type: "vad.speech_started"; utterance_id: string; at_s: number }
  | { type: "vad.speech_stopped"; utterance_id: string; at_s: number }
  | { type: "transcript.partial"; utterance_id: string; text: string }
  | {
      type: "transcript.final";
      utterance_id: string;
      text: string;
      start: number;
      end: number;
      language?: string;
      words?: { word: string; start: number; end: number }[];
    }
  | { type: "session.closed"; usage: { audio_seconds: number } }
  | RealtimeError;

export interface SpeechSessionOptions {
  voice: string;
  model?: string;
  /** `pcm_s16le` (default, lowest latency), `mp3`, `opus` or `wav`. */
  format?: "pcm_s16le" | "mp3" | "opus" | "wav";
  /** 16000, 22050, 24000 (default), 44100 or 48000. */
  sample_rate?: 16_000 | 22_050 | 24_000 | 44_100 | 48_000;
  language?: string;
  settings?: Record<string, unknown>;
  /** Pronunciation dictionary ids (at most 3) applied to text appended afterwards. */
  pronunciation_dictionaries?: string[];
  /** Spell out currency, dates, units etc. (default "auto"). */
  apply_text_normalization?: "auto" | "on" | "off";
  /** Filter, reverb, distance and noise applied to each sentence's audio. */
  effects?: {
    filter?: "none" | "telephone" | "radio" | "muffled" | "megaphone";
    space?: "none" | "room" | "hall" | "cathedral";
    distance?: number;
    noise?: "none" | "white" | "pink" | "brown" | "hum";
    noise_level_db?: number;
  };
}

export interface TranscriptionSessionOptions {
  model?: string;
  language?: string;
  /** `pcm_s16le` (default), or 8-bit G.711 `pcm_mulaw` / `pcm_alaw` from telephony. */
  encoding?: "pcm_s16le" | "pcm_mulaw" | "pcm_alaw";
  /** Sample rate (default 16000). */
  sample_rate?: 8_000 | 16_000 | 24_000 | 48_000;
  keyterms?: string[];
  /** Send `transcript.partial` events (default true). */
  partials?: boolean;
  /** Voice activity detection; disable for push-to-talk and call `commit()`. */
  vad?: { enabled?: boolean; silence_ms?: number };
  word_timestamps?: boolean;
}

const OPEN = 1;

/**
 * A WebSocket session that yields server events in order. Iterate it with `for await`, or
 * call `next(type)` to wait for a specific event.
 */
class Session<E extends { type: string }> implements AsyncIterable<E> {
  private readonly buffer: E[] = [];
  private waiters: ((r: IteratorResult<E>) => void)[] = [];
  private ended = false;
  private failure: SwarError | null = null;
  protected readonly opened: Promise<void>;

  constructor(protected readonly socket: WebSocketLike) {
    socket.binaryType = "arraybuffer";
    this.opened = new Promise((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => {
        const error = new SwarError(0, "WebSocket error", "the connection failed");
        this.fail(error);
        reject(error);
      });
    });
    this.opened.catch(() => {});
    socket.addEventListener("message", (event: { data: unknown }) => {
      if (typeof event.data !== "string") return;
      try {
        this.push(JSON.parse(event.data) as E);
      } catch {
        // Ignore frames that are not JSON.
      }
    });
    socket.addEventListener("close", (event: { code: number; reason: string }) => {
      if (event.code !== 1000 && event.code !== 1005 && !this.failure) {
        this.fail(new SwarError(event.code, "WebSocket closed", event.reason || undefined));
      }
      this.end();
    });
  }

  private push(event: E) {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.buffer.push(event);
  }

  private fail(error: SwarError) {
    this.failure ??= error;
  }

  private end() {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  protected sendJson(event: Record<string, unknown>) {
    if (this.socket.readyState !== OPEN) throw new SwarError(0, "WebSocket is not open");
    this.socket.send(JSON.stringify(event));
  }

  /** Resolves once the connection is open. */
  ready(): Promise<void> {
    return this.opened;
  }

  /** Waits for the next event (or the next event of `type`); null when the session ended. */
  async next<T extends E["type"]>(type?: T): Promise<Extract<E, { type: T }> | null> {
    for (;;) {
      const result = await this.read();
      if (result.done) return null;
      if (!type || result.value.type === type) return result.value as Extract<E, { type: T }>;
    }
  }

  private read(): Promise<IteratorResult<E>> {
    const event = this.buffer.shift();
    if (event) return Promise.resolve({ value: event, done: false });
    if (this.ended) {
      if (this.failure) {
        const error = this.failure;
        this.failure = null;
        return Promise.reject(error);
      }
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  [Symbol.asyncIterator](): AsyncIterator<E> {
    return { next: () => this.read() };
  }

  /** Closes the connection immediately. */
  abort() {
    this.socket.close(1000, "aborted");
  }
}

/** `/v1/audio/speech/stream`: text in, audio out. */
export class SpeechStream extends Session<SpeechServerEvent> {
  constructor(socket: WebSocketLike, options: SpeechSessionOptions) {
    super(socket);
    void this.opened.then(
      () => this.sendJson({ type: "session.update", ...options }),
      () => {},
    );
  }

  /** Changes settings for text appended after this call. */
  update(options: SpeechSessionOptions) {
    this.sendJson({ type: "session.update", ...options });
  }

  /** Adds text; complete sentences are spoken as soon as they arrive. */
  append(text: string) {
    this.sendJson({ type: "text.append", text });
  }

  /** Speaks whatever is buffered now. */
  flush() {
    this.sendJson({ type: "text.flush" });
  }

  /** Finishes speaking and closes; `session.closed` reports usage. */
  close() {
    this.sendJson({ type: "session.close" });
  }

  /** Decoded audio of each `audio.delta`, in order, until the session ends. */
  async *audio(): AsyncGenerator<Uint8Array> {
    for await (const event of this) {
      if (event.type === "audio.delta") yield base64ToBytes(event.audio);
      if (event.type === "error" && event.fatal) throw new SwarError(0, event.code, event.message);
      if (event.type === "session.closed") return;
    }
  }
}

/** `/v1/audio/transcriptions/stream`: PCM in, transcripts out. */
export class TranscriptionStream extends Session<TranscriptionServerEvent> {
  constructor(socket: WebSocketLike, options: TranscriptionSessionOptions) {
    super(socket);
    void this.opened.then(
      () => this.sendJson({ type: "session.update", sample_rate: 16_000, ...options }),
      () => {},
    );
  }

  /** Sends mono 16-bit little-endian PCM (about 100 ms per call is ideal). */
  send(pcm: Int16Array | Uint8Array | ArrayBuffer) {
    if (this.socket.readyState !== OPEN) throw new SwarError(0, "WebSocket is not open");
    this.socket.send(
      pcm instanceof ArrayBuffer ? pcm : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
    );
  }

  /** Ends the current utterance now (push-to-talk release). */
  commit() {
    this.sendJson({ type: "audio.commit" });
  }

  /** Finalizes pending audio and closes; `session.closed` reports usage. */
  close() {
    this.sendJson({ type: "session.close" });
  }
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

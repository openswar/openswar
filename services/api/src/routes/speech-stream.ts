// SPDX-License-Identifier: AGPL-3.0-or-later
// Streaming text-to-speech over WebSocket (packages/api-schema/asyncapi.yaml, speechStream).
// Text arrives incrementally; each completed sentence is synthesized in order and streamed
// back as audio.delta frames, so speech can start before the whole text is known.
import type { WebSocket } from "@fastify/websocket";
import type { FastifyBaseLogger, FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { PronunciationRule } from "../db/schema.js";
import { type AudioFormat, type InferenceClient, InferenceError } from "../inference/client.js";
import { align } from "../lib/alignment.js";
import { resolveEngine, resolveVoice, TTS_MODEL_ALIASES } from "../lib/compat.js";
import { AudioEffectsSchema } from "../lib/effects.js";
import { applyPronunciation } from "../lib/pronunciation.js";
import {
  MAX_DICTIONARIES_PER_REQUEST,
  type PronunciationStore,
} from "../lib/pronunciation-store.js";
import { SentenceBuffer } from "../lib/sentences.js";
import { HttpError } from "../lib/workspace-access.js";
import type { PolicyStore } from "../policy/store.js";
import type { UsageMeter } from "../usage/meter.js";

const FORMATS = { pcm_s16le: "pcm", mp3: "mp3", opus: "opus", wav: "wav" } as const;

const SessionUpdate = z
  .object({
    type: z.literal("session.update"),
    model: z.string().min(1).max(100).optional(),
    voice: z.string().min(1).max(200),
    language: z.string().max(35).optional(),
    format: z.enum(["pcm_s16le", "mp3", "opus", "wav"]).default("pcm_s16le"),
    sample_rate: z
      .union([
        z.literal(16000),
        z.literal(22050),
        z.literal(24000),
        z.literal(44100),
        z.literal(48000),
      ])
      .default(24000),
    settings: z.record(z.string(), z.unknown()).optional(),
    alignment: z.boolean().default(false),
    effects: AudioEffectsSchema.optional(),
    apply_text_normalization: z.enum(["auto", "on", "off"]).default("auto"),
    pronunciation_dictionaries: z
      .array(z.string().min(1).max(64))
      .max(MAX_DICTIONARIES_PER_REQUEST)
      .optional(),
  })
  .strict();

const ClientEvent = z.discriminatedUnion("type", [
  SessionUpdate,
  z.object({ type: z.literal("text.append"), text: z.string().max(10_000) }).strict(),
  z.object({ type: z.literal("text.flush") }).strict(),
  z.object({ type: z.literal("session.close") }).strict(),
]);

type Session = z.infer<typeof SessionUpdate>;

type ErrorCode =
  | "invalid_event"
  | "invalid_settings"
  | "unknown_voice"
  | "unknown_model"
  | "unknown_dictionary"
  | "engine_unavailable"
  | "internal";

function errorCode(error: unknown): ErrorCode {
  if (!(error instanceof InferenceError)) return "internal";
  if (error.httpStatus === 404) return "unknown_model";
  if (error.httpStatus === 503) return "engine_unavailable";
  if (error.httpStatus === 400)
    return /voice/i.test(error.message) ? "unknown_voice" : "invalid_settings";
  return "internal";
}

/** One WebSocket connection. Work is serialized so audio is always sent in text order. */
class SpeechSession {
  private config: Session | null = null;
  private rules: PronunciationRule[] = [];
  private readonly sentences = new SentenceBuffer();
  private queue: Promise<void> = Promise.resolve();
  private seq = 0;
  private chunksSinceDone = 0;
  private secondsSinceDone = 0;
  private characters = 0;
  private audioSeconds = 0;
  private closing = false;

  constructor(
    private readonly socket: WebSocket,
    private readonly inference: InferenceClient,
    private readonly log: FastifyBaseLogger,
    private readonly workspaceId: string | null,
    private readonly pronunciation?: PronunciationStore,
    private readonly policy?: PolicyStore,
  ) {}

  private send(event: Record<string, unknown>) {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(event));
  }

  private error(code: ErrorCode, message: string, fatal = false) {
    this.send({ type: "error", code, message, fatal });
    if (fatal) this.socket.close(code === "internal" ? 1011 : 1008, message.slice(0, 120));
  }

  /** Runs after everything queued before it. */
  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue.then(task, task);
  }

  handle(raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) {
    if (this.closing) return;
    if (isBinary)
      return this.error("invalid_event", "Binary frames are not accepted on this channel.");
    let parsed: z.infer<typeof ClientEvent>;
    try {
      const result = ClientEvent.safeParse(JSON.parse(raw.toString()));
      if (!result.success) {
        return this.error("invalid_event", z.prettifyError(result.error).slice(0, 500));
      }
      parsed = result.data;
    } catch {
      return this.error("invalid_event", "Frames must be JSON objects.");
    }

    switch (parsed.type) {
      case "session.update":
        return this.update(parsed);
      case "text.append": {
        if (!this.config) return this.error("invalid_event", "Send session.update first.");
        this.characters += parsed.text.length;
        for (const sentence of this.sentences.push(parsed.text)) this.speak(sentence);
        return;
      }
      case "text.flush": {
        if (!this.config) return this.error("invalid_event", "Send session.update first.");
        const rest = this.sentences.flush();
        if (rest) this.speak(rest);
        this.enqueue(async () => this.done());
        return;
      }
      case "session.close":
        return this.close();
    }
  }

  private update(update: Session) {
    const first = this.config === null;
    // Applies to text synthesized after this point; earlier sentences keep their settings.
    this.enqueue(async () => {
      try {
        await this.policy?.assertEngine(
          this.workspaceId,
          resolveEngine(update.model ?? "tts-1", TTS_MODEL_ALIASES),
          update.model ?? "tts-1",
        );
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return this.error("invalid_settings", error.message, true);
      }
      this.config = update;
      const ids = update.pronunciation_dictionaries ?? [];
      try {
        if (ids.length && !this.pronunciation) {
          throw new HttpError(400, "Pronunciation dictionaries need a database-backed deployment.");
        }
        this.rules = this.pronunciation
          ? await this.pronunciation.rulesFor(this.workspaceId, ids)
          : [];
      } catch (error) {
        this.rules = [];
        const known = error instanceof HttpError;
        if (!known) this.log.error({ err: error }, "loading pronunciation dictionaries failed");
        const code =
          known && error.statusCode === 404
            ? "unknown_dictionary"
            : known
              ? "invalid_settings"
              : "internal";
        this.error(code, known ? error.message : "Could not load pronunciation dictionaries.");
      }
    });
    this.config ??= update;
    if (first) {
      this.send({
        type: "session.created",
        session_id: crypto.randomUUID(),
        model: update.model ?? "default",
        voice: update.voice,
        format: update.format,
        sample_rate: update.sample_rate,
      });
    }
  }

  private speak(text: string) {
    this.enqueue(async () => {
      const config = this.config;
      if (!config || this.socket.readyState !== this.socket.OPEN) return;
      const model = config.model ?? "tts-1";
      const engineId = resolveEngine(model, TTS_MODEL_ALIASES);
      try {
        const applied = applyPronunciation(text, this.rules);
        const audio = await this.inference.synthesize({
          ...(engineId ? { engineId } : {}),
          text: applied.text,
          ...(applied.segments ? { segments: applied.segments } : {}),
          textNormalization: config.apply_text_normalization,
          ...(config.effects ? { effects: config.effects } : {}),
          voiceId: resolveVoice(model, config.voice),
          ...(config.language ? { language: config.language } : {}),
          format: FORMATS[config.format] as AudioFormat,
          sampleRate: config.sample_rate,
          ...(config.settings ? { settings: config.settings } : {}),
        });
        let alignment: Record<string, number[] | string[]> | undefined;
        if (config.alignment) {
          // Character times for this sentence, on the session's audio timeline.
          const offset = this.audioSeconds;
          const chars = align(text, audio.words, audio.durationS).characters;
          alignment = {
            chars: chars.map((c) => c.text),
            start_ms: chars.map((c) => Math.round((offset + c.start) * 1000)),
            duration_ms: chars.map((c) => Math.round((c.end - c.start) * 1000)),
          };
        }
        for await (const chunk of audio.chunks) {
          this.send({
            type: "audio.delta",
            seq: this.seq++,
            audio: chunk.toString("base64"),
            ...(alignment ? { alignment } : {}),
          });
          alignment = undefined;
          this.chunksSinceDone++;
        }
        this.secondsSinceDone += audio.durationS;
        this.audioSeconds += audio.durationS;
      } catch (error) {
        const code = errorCode(error);
        if (code === "internal") this.log.error({ err: error }, "speech stream synthesis failed");
        this.error(code, error instanceof Error ? error.message : "Synthesis failed.");
      }
    });
  }

  private done() {
    this.send({
      type: "audio.done",
      chunks: this.chunksSinceDone,
      duration_s: Math.round(this.secondsSinceDone * 1000) / 1000,
    });
    this.chunksSinceDone = 0;
    this.secondsSinceDone = 0;
  }

  private close() {
    if (this.closing) return;
    if (this.config) {
      const rest = this.sentences.flush();
      if (rest) this.speak(rest);
      this.enqueue(async () => {
        if (this.chunksSinceDone > 0) this.done();
      });
    }
    this.closing = true;
    this.enqueue(async () => {
      this.send({
        type: "session.closed",
        usage: {
          characters: this.characters,
          audio_seconds: Math.round(this.audioSeconds * 1000) / 1000,
        },
      });
      this.socket.close(1000, "session closed");
    });
  }

  /** What the session consumed so far, for metering. */
  usage() {
    const model = this.config?.model ?? "tts-1";
    return {
      model,
      engineId: resolveEngine(model, TTS_MODEL_ALIASES) ?? null,
      characters: this.characters,
      audioSeconds: this.audioSeconds,
    };
  }

  /** The client went away: drop pending text. */
  abandon() {
    this.closing = true;
  }
}

export const speechStreamRoutes =
  (
    inference: InferenceClient,
    meter?: UsageMeter,
    pronunciation?: PronunciationStore,
    policy?: PolicyStore,
    recheckMs = 60_000,
  ): FastifyPluginAsync =>
  async (app) => {
    app.get(
      "/v1/audio/speech/stream",
      {
        websocket: true,
        config: { scope: "audio", inference: "tts" },
        schema: { hide: true },
      },
      (socket, request) => {
        const session = new SpeechSession(
          socket,
          inference,
          request.log,
          request.principal.workspaceId,
          pronunciation,
          policy,
        );
        socket.on("message", (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) =>
          session.handle(data, isBinary),
        );
        const started = Date.now();
        // Access was checked at the upgrade; a stream can stay open for hours, so check
        // again now and then and end it once the caller is removed or the key revoked.
        const recheck = setInterval(() => {
          void app.stillAllowed(request.principal).then(
            (ok) => {
              if (!ok && socket.readyState === socket.OPEN) socket.close(1008, "access revoked");
            },
            () => {},
          );
        }, recheckMs);
        recheck.unref();
        socket.on("close", (code: number) => {
          clearInterval(recheck);
          session.abandon();
          // 1008 = policy violation (bad input), 1011 = server error.
          const status = code === 1011 ? 500 : code === 1008 ? 400 : 200;
          const usage = session.usage();
          meter?.record(request, "tts_stream", usage, status, Date.now() - started);
          app.limits?.consume(request.principal, "tts_stream", usage.characters, 0);
        });
      },
    );
  };

// SPDX-License-Identifier: AGPL-3.0-or-later
// Typed client for the internal Inference gRPC service (proto/swar/inference/v1).

import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import type { AudioEffects } from "../lib/effects.js";

export type AudioFormat = "wav" | "pcm" | "mp3" | "flac" | "opus" | "aac" | "m4a" | "ulaw";

const FORMAT_ENUM: Record<AudioFormat, string> = {
  wav: "AUDIO_FORMAT_WAV",
  pcm: "AUDIO_FORMAT_PCM_S16LE",
  mp3: "AUDIO_FORMAT_MP3",
  flac: "AUDIO_FORMAT_FLAC",
  opus: "AUDIO_FORMAT_OPUS",
  aac: "AUDIO_FORMAT_AAC",
  m4a: "AUDIO_FORMAT_M4A",
  ulaw: "AUDIO_FORMAT_ULAW",
};

export interface EngineInfo {
  id: string;
  name: string;
  capabilities: string[];
  features: string[];
  languages: string[];
  codeLicense: string;
  weightsLicense: string;
  commerciallyUsable: boolean;
  loaded: boolean;
  settingsSchema: Record<string, unknown>;
}

export interface VoiceInfo {
  id: string;
  engineId: string;
  name: string;
  language: string | null;
  gender: string | null;
}

export interface SynthesizeInput {
  engineId?: string;
  text: string;
  voiceId?: string;
  language?: string;
  format: AudioFormat;
  settings?: Record<string, unknown>;
  /** Output sample rate; the engine's native rate when omitted. */
  sampleRate?: number;
  /** `text` split into parts, some with IPA (pronunciation dictionaries). */
  segments?: { text: string; phonemes: string }[];
  /** Spell out currency, dates, units etc.: "auto" unless the engine does it itself. */
  textNormalization?: TextNormalization;
  /** Post-processing applied by the worker (see `effects_json` in the proto). */
  effects?: AudioEffects;
}

export type TextNormalization = "auto" | "on" | "off";

export interface AudioStream {
  sampleRate: number;
  mimeType: string;
  watermarked: boolean;
  /** Length of the audio in seconds (0 when the worker does not report it). */
  durationS: number;
  /** When each spoken word is said (engines with word timings); empty otherwise. */
  words: { word: string; start: number; end: number }[];
  chunks: AsyncIterable<Buffer>;
}

export interface TranscribeInput {
  engineId?: string;
  audio: Buffer;
  language?: string;
  hotwords?: string[];
  /** Text that precedes or resembles the audio; guides spelling. */
  prompt?: string;
  /** "translate" turns speech in any language into English text. */
  task?: "transcribe" | "translate";
  wordTimestamps: boolean;
  /** Label each word with who spoke it (implies word timestamps). */
  diarize?: boolean;
  /** Known number of speakers; omitted means estimate. */
  numSpeakers?: number;
  /** Also detect non-speech sounds (laughter, applause, music, …). */
  audioEvents?: boolean;
  settings?: Record<string, unknown>;
  /** Longer deadline than the default, for long recordings. */
  timeoutMs?: number;
}

export interface Word {
  word: string;
  start: number;
  end: number;
  confidence: number;
  /** "speaker_0", "speaker_1", … when diarized. */
  speaker?: string;
}

export interface TranscribeResult {
  text: string;
  language: string;
  duration: number;
  words: Word[];
  /** Distinct speakers found; 0 unless diarized. */
  speakers?: number;
  /** Non-speech sounds, when requested. */
  events?: AudioEvent[];
}

export interface AudioEvent {
  type: string;
  start: number;
  end: number;
  confidence: number;
}

export interface MaskAudioInput {
  audio: Buffer;
  spans: { start: number; end: number }[];
  format: AudioFormat;
  mode?: "beep" | "silence";
}

export interface MaskedAudio {
  audio: Buffer;
  mimeType: string;
  sampleRate: number;
  duration: number;
}

export interface DenoiseInput {
  audio: Buffer;
  format: AudioFormat;
  engineId?: string;
  settings?: Record<string, unknown>;
}

export interface DenoisedAudio extends MaskedAudio {
  engineId: string;
}

export interface PreparedAudio {
  /** Ogg Opus, 16 kHz mono. */
  audio: Buffer;
  mimeType: string;
  duration: number;
}

/** A name, address or other free-form entity found by the worker's model. */
export interface RecognizedEntity {
  label: string;
  /** Offsets in Unicode code points, end exclusive. */
  start: number;
  end: number;
  score: number;
}

export interface EntityRecognition {
  /** False when the worker has no entity model (nothing was checked). */
  available: boolean;
  entities: RecognizedEntity[];
}

export interface WatermarkDetection {
  /** False when the worker has no watermark models (nothing was checked). */
  available: boolean;
  /** Share of the audio, 0..1, in which a watermark was found. */
  probability: number;
  detected: boolean;
  /** The 16-bit message as 4 hex digits; empty when nothing was detected. */
  message: string;
  /** The message is this instance's own. */
  ownMessage: boolean;
  duration: number;
}

/** The API depends on this interface, not on gRPC, so tests can substitute a fake. */
export interface InferenceClient {
  listEngines(): Promise<EngineInfo[]>;
  listVoices(engineId?: string): Promise<VoiceInfo[]>;
  synthesize(input: SynthesizeInput): Promise<AudioStream>;
  transcribe(input: TranscribeInput): Promise<TranscribeResult>;
  maskAudio(input: MaskAudioInput): Promise<MaskedAudio>;
  denoise(input: DenoiseInput): Promise<DenoisedAudio>;
  detectWatermark(audio: Buffer): Promise<WatermarkDetection>;
  recognizeEntities(text: string, labels: string[]): Promise<EntityRecognition>;
  /** Streams a (possibly huge) media file to the worker and gets compact speech audio back. */
  prepareAudio(source: AsyncIterable<Buffer>): Promise<PreparedAudio>;
  close(): void;
}

/** Error raised by the worker, carrying the gRPC status for HTTP mapping. */
export class InferenceError extends Error {
  constructor(
    message: string,
    readonly code: grpc.status,
  ) {
    super(message);
    this.name = "InferenceError";
  }

  get httpStatus(): number {
    switch (this.code) {
      case grpc.status.INVALID_ARGUMENT:
      case grpc.status.OUT_OF_RANGE:
        return 400;
      case grpc.status.NOT_FOUND:
        return 404;
      case grpc.status.FAILED_PRECONDITION:
        return 422;
      case grpc.status.RESOURCE_EXHAUSTED:
        return 429;
      case grpc.status.DEADLINE_EXCEEDED:
        return 504;
      case grpc.status.UNAVAILABLE:
        return 503;
      default:
        return 502;
    }
  }
}

function toInferenceError(err: unknown): InferenceError {
  if (err instanceof InferenceError) return err;
  const e = err as Partial<grpc.ServiceError>;
  return new InferenceError(
    e.details || e.message || "inference failed",
    e.code ?? grpc.status.UNKNOWN,
  );
}

// Repo layout by default (works from src/ via tsx and from dist/); containers set SWAR_PROTO_DIR.
const PROTO_ROOT =
  process.env.SWAR_PROTO_DIR ?? fileURLToPath(new URL("../../../../proto", import.meta.url));

// proto-loader produces untyped service constructors and messages.
// biome-ignore lint/suspicious/noExplicitAny: dynamic proto-loader definitions have no static types
type Untyped = any;

export function createGrpcInferenceClient(
  address: string,
  opts: { protoRoot?: string; deadlineMs?: number } = {},
): InferenceClient {
  const definition = protoLoader.loadSync("swar/inference/v1/inference.proto", {
    includeDirs: [opts.protoRoot ?? PROTO_ROOT],
    keepCase: false,
    longs: Number,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const pkg: Untyped = grpc.loadPackageDefinition(definition);
  const maxBytes = 512 * 1024 * 1024;
  const client: Untyped = new pkg.swar.inference.v1.Inference(
    address,
    grpc.credentials.createInsecure(),
    {
      "grpc.max_receive_message_length": maxBytes,
      "grpc.max_send_message_length": maxBytes,
    },
  );
  const deadlineMs = opts.deadlineMs ?? 300_000;
  const deadline = () => new Date(Date.now() + deadlineMs);

  const unary = <T>(method: string, req: object, timeoutMs?: number): Promise<T> =>
    new Promise((resolve, reject) => {
      const until = timeoutMs ? new Date(Date.now() + timeoutMs) : deadline();
      client[method](req, { deadline: until }, (err: grpc.ServiceError | null, res: T) =>
        err ? reject(toInferenceError(err)) : resolve(res),
      );
    });

  return {
    async listEngines() {
      const res = await unary<{ engines: Untyped[] }>("ListEngines", {});
      return res.engines.map((e) => ({
        id: e.id,
        name: e.name,
        capabilities: e.capabilities,
        features: e.features,
        languages: e.languages,
        codeLicense: e.codeLicense,
        weightsLicense: e.weightsLicense,
        commerciallyUsable: e.commerciallyUsable,
        loaded: e.loaded,
        settingsSchema: JSON.parse(e.settingsSchemaJson || "{}"),
      }));
    },

    async listVoices(engineId) {
      const res = await unary<{ voices: Untyped[] }>("ListVoices", { engineId: engineId ?? "" });
      return res.voices.map((v) => ({
        id: v.id,
        engineId: v.engineId,
        name: v.name,
        language: v.language || null,
        gender: v.gender || null,
      }));
    },

    synthesize(input) {
      const call: grpc.ClientReadableStream<Untyped> = client.Synthesize(
        {
          engineId: input.engineId ?? "",
          text: input.text,
          voiceId: input.voiceId ?? "",
          language: input.language ?? "",
          format: FORMAT_ENUM[input.format],
          settingsJson: input.settings ? JSON.stringify(input.settings) : "",
          sampleRate: input.sampleRate ?? 0,
          segments: input.segments ?? [],
          textNormalization: input.textNormalization ?? "auto",
          effectsJson: input.effects ? JSON.stringify(input.effects) : "",
        },
        { deadline: deadline() },
      );
      const iterator = call[Symbol.asyncIterator]();
      // The first message is always metadata; wait for it so errors surface before
      // the HTTP response starts streaming.
      return iterator.next().then(
        (first) => {
          if (first.done || !first.value.meta) {
            throw new InferenceError("worker sent no audio metadata", grpc.status.INTERNAL);
          }
          const meta = first.value.meta;
          async function* chunks(): AsyncIterable<Buffer> {
            try {
              for (;;) {
                const next = await iterator.next();
                if (next.done) return;
                if (next.value.audio) yield next.value.audio as Buffer;
              }
            } catch (err) {
              throw toInferenceError(err);
            } finally {
              call.cancel();
            }
          }
          return {
            sampleRate: meta.sampleRate,
            mimeType: meta.mimeType,
            watermarked: meta.watermarked,
            durationS: meta.durationS ?? 0,
            words: (meta.words ?? []).map((w: { word: string; startS: number; endS: number }) => ({
              word: w.word,
              start: w.startS,
              end: w.endS,
            })),
            chunks: chunks(),
          };
        },
        (err) => {
          call.cancel();
          throw toInferenceError(err);
        },
      );
    },

    async transcribe(input) {
      const res = await unary<Untyped>(
        "Transcribe",
        {
          engineId: input.engineId ?? "",
          audio: input.audio,
          language: input.language ?? "",
          hotwords: input.hotwords ?? [],
          prompt: input.prompt ?? "",
          task: input.task ?? "transcribe",
          wordTimestamps: input.wordTimestamps,
          diarize: input.diarize ?? false,
          numSpeakers: input.numSpeakers ?? 0,
          audioEvents: input.audioEvents ?? false,
          settingsJson: input.settings ? JSON.stringify(input.settings) : "",
        },
        input.timeoutMs,
      );
      return {
        text: res.text,
        language: res.language,
        duration: res.durationS,
        words: (res.words as Untyped[]).map((w) => ({
          word: w.word,
          start: w.startS,
          end: w.endS,
          confidence: w.confidence,
          ...(w.speaker ? { speaker: w.speaker as string } : {}),
        })),
        speakers: res.speakers ?? 0,
        events: ((res.events ?? []) as Untyped[]).map((e) => ({
          type: e.type,
          start: e.startS,
          end: e.endS,
          confidence: e.confidence,
        })),
      };
    },

    async maskAudio(input) {
      const res = await unary<Untyped>("MaskAudio", {
        audio: input.audio,
        spans: input.spans.map((s) => ({ startS: s.start, endS: s.end })),
        format: FORMAT_ENUM[input.format],
        mode: input.mode ?? "beep",
      });
      return {
        audio: res.audio as Buffer,
        mimeType: res.mimeType,
        sampleRate: res.sampleRate,
        duration: res.durationS,
      };
    },

    async denoise(input) {
      const res = await unary<Untyped>("Denoise", {
        audio: input.audio,
        format: FORMAT_ENUM[input.format],
        engineId: input.engineId ?? "",
        settingsJson: input.settings ? JSON.stringify(input.settings) : "",
      });
      return {
        audio: res.audio as Buffer,
        mimeType: res.mimeType,
        sampleRate: res.sampleRate,
        duration: res.durationS,
        engineId: res.engineId,
      };
    },

    async detectWatermark(audio) {
      const res = await unary<Untyped>("DetectWatermark", { audio });
      return {
        available: res.available,
        probability: res.probability,
        detected: res.detected,
        message: res.message,
        ownMessage: res.ownMessage,
        duration: res.durationS,
      };
    },

    async prepareAudio(source) {
      // Hours of video can take a while to read and re-encode.
      const until = new Date(Date.now() + Math.max(deadlineMs, 3_600_000));
      return new Promise<PreparedAudio>((resolve, reject) => {
        const call = client.PrepareAudio(
          { deadline: until },
          (err: grpc.ServiceError | null, res: Untyped) =>
            err
              ? reject(toInferenceError(err))
              : resolve({ audio: res.audio, mimeType: res.mimeType, duration: res.durationS }),
        );
        (async () => {
          for await (const piece of source) {
            // 1 MiB messages, waiting when the channel is full.
            for (let at = 0; at < piece.length; at += 1 << 20) {
              if (!call.write({ chunk: piece.subarray(at, at + (1 << 20)) })) {
                await new Promise((r) => call.once("drain", r));
              }
            }
          }
          call.end();
        })().catch((error) => {
          call.cancel();
          reject(error);
        });
      });
    },

    async recognizeEntities(text, labels) {
      const res = await unary<Untyped>("RecognizeEntities", { text, labels });
      return {
        available: res.available,
        entities: (res.entities ?? []).map((e: Untyped) => ({
          label: e.label,
          start: e.start,
          end: e.end,
          score: e.score,
        })),
      };
    },

    close() {
      client.close();
    },
  };
}

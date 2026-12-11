// SPDX-License-Identifier: Apache-2.0
// Request and response types derived from the generated OpenAPI types.
import type { paths } from "./generated/openapi.js";

type Op<P extends keyof paths, M extends string> = M extends keyof paths[P]
  ? NonNullable<paths[P][M]>
  : never;

type Json200<P extends keyof paths, M extends string> =
  Op<P, M> extends {
    responses: { 200: { content: { "application/json": infer R } } };
  }
    ? R
    : never;

type JsonBody<P extends keyof paths, M extends string> =
  Op<P, M> extends {
    requestBody?: { content: { "application/json": infer B } };
  }
    ? B
    : never;

type Query<P extends keyof paths, M extends string> =
  Op<P, M> extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;

export type WhoAmI = Json200<"/v1/whoami", "get">;
export type ModelList = Json200<"/v1/models", "get">;
export type Model = ModelList["data"][number];
export type VoiceList = Json200<"/v1/voices", "get">;
export type Voice = VoiceList["voices"][number];
export type VoiceListParams = Query<"/v1/voices", "get">;

export type SpeechParams = JsonBody<"/v1/audio/speech", "post">;
export type AudioFormat = NonNullable<SpeechParams["response_format"]>;

export type HistoryPage = Json200<"/v1/history", "get">;
/** A history entry as listed. */
export type HistoryItem = Json200<"/v1/history", "get">["data"][number];
/** One history entry with its transcript (kind "stt"). */
export type HistoryDetail = Json200<"/v1/history/{id}", "get">;
export type HistoryListParams = Query<"/v1/history", "get">;
export type AuditPage = Json200<"/v1/audit-log", "get">;
export type AuditEvent = AuditPage["data"][number];
export type AuditListParams = Query<"/v1/audit-log", "get">;
export type AuditExportParams = Query<"/v1/audit-log/export", "get">;

type Json201<P extends keyof paths, M extends string> =
  Op<P, M> extends {
    responses: { 201: { content: { "application/json": infer R } } };
  }
    ? R
    : never;

export type WebhookList = Json200<"/v1/webhooks", "get">;
export type WebhookEndpoint = WebhookList["data"][number];
/** A new endpoint, with its signing secret (shown only once). */
export type CreatedWebhookEndpoint = Json201<"/v1/webhooks", "post">;
export type CreateWebhookParams = JsonBody<"/v1/webhooks", "post">;
export type UpdateWebhookParams = JsonBody<"/v1/webhooks/{id}", "patch">;
export type WebhookDeliveryPage = Json200<"/v1/webhooks/{id}/deliveries", "get">;
export type WebhookDelivery = WebhookDeliveryPage["data"][number];
export type WebhookDeliveryParams = Query<"/v1/webhooks/{id}/deliveries", "get">;

export type UsageSummary = Json200<"/v1/usage", "get">;
export type UsageParams = Query<"/v1/usage", "get">;
export type RequestLogPage = Json200<"/v1/usage/requests", "get">;
export type RequestLogEntry = RequestLogPage["data"][number];
export type RequestLogParams = Query<"/v1/usage/requests", "get">;

export type Workspace = Json200<"/v1/workspace", "get">;

/** Transcription output formats. */
export type TranscriptFormat = "json" | "text" | "srt" | "vtt" | "verbose_json";

export interface TranscriptionParams {
  /** Audio file: a Blob/File, or raw bytes. */
  file: Blob | Uint8Array | ArrayBuffer;
  /** File name sent with the upload (helps format detection). Default "audio". */
  filename?: string;
  model?: string;
  language?: string;
  prompt?: string;
  timestampGranularities?: ("word" | "segment")[];
  /** Words to bias recognition toward (OpenSwar extension). */
  keyterms?: string[];
  /** Entity types to detect ("all", or e.g. ["email", "phone"]); adds `entities` (OpenSwar extension). */
  entityDetection?: string[];
  /** Replace detected entities with labels such as [PHONE] (OpenSwar extension). */
  redact?: boolean;
  /** Label words and segments with who spoke them (OpenSwar extension). */
  diarize?: boolean;
  /** With `diarize`: the known number of speakers, 1–32 (estimated when omitted). */
  numSpeakers?: number;
  /** Detect sounds such as laughter and applause; adds `audio_events` (OpenSwar extension). */
  tagAudioEvents?: boolean;
  /** `false` keeps the transcript and media out of the workspace history (OpenSwar extension). */
  store?: boolean;
}

export interface AudioEvent {
  /** Short sound name, e.g. "laughter", "applause", "music". */
  type: string;
  start: number;
  end: number;
}

export interface Entity {
  type: string;
  text: string;
  start_char?: number;
  end_char?: number;
  start?: number;
  end?: number;
}

export interface AlignmentParams {
  file: Blob | Uint8Array | ArrayBuffer;
  filename?: string;
  /** The exact words spoken. */
  text: string;
  language?: string;
}

export interface Alignment {
  words: { text: string; start: number; end: number; loss: number }[];
  characters: { text: string; start: number; end: number }[];
  loss: number;
}

export interface CharacterTimeline {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export interface SpeechWithTimestamps {
  audio_base64: string;
  content_type: string;
  sample_rate: number;
  duration_s: number;
  /** Timings for `input` as written. */
  alignment: CharacterTimeline;
  /** Timings for the words the engine spoke, after aliases and normalization. */
  normalized_alignment: CharacterTimeline;
  words: { text: string; start: number; end: number }[];
  /** `estimated` when the engine reports no word timings. */
  timing_source: "engine" | "estimated";
}

export interface Quota {
  /** Monthly allowance; null = unlimited. */
  limit: number | null;
  used: number;
  resets_at: string;
}

export interface Limits {
  requests_per_minute: number | null;
  concurrency: number | null;
  quotas: { tts_characters: Quota; stt_seconds: Quota };
}

export interface Word {
  word: string;
  start: number;
  end: number;
  /** "speaker_0", "speaker_1", … when diarized. */
  speaker?: string;
}

export interface VerboseTranscription {
  task: "transcribe";
  language: string;
  duration: number;
  text: string;
  words: Word[];
  entities?: Entity[];
  segments: { id: number; start: number; end: number; text: string; speaker?: string }[];
  /** Distinct speakers, when diarized. */
  speakers?: number;
  audio_events?: AudioEvent[];
}

export interface SingleUseToken {
  token: string;
  type: "realtime_transcription" | "speech_stream";
  /** ISO 8601 */
  expires_at: string;
}

export interface IsolateAudioParams {
  file: Blob | Uint8Array | ArrayBuffer;
  filename?: string;
  /** A denoise engine id (default `sherpa-denoise`). */
  model?: string;
  /** Caps how much background is removed: 0 (default) removes as much as possible; 12 keeps some room tone. */
  attenuationLimitDb?: number;
  responseFormat?: "mp3" | "wav" | "flac" | "opus" | "aac" | "m4a";
}

export interface DetectWatermarkParams {
  file: Blob | Uint8Array | ArrayBuffer;
  filename?: string;
}

/** Whether audio carries this instance's inaudible AI-speech watermark. */
export interface WatermarkDetection {
  /** False when the worker has no watermark models, so nothing was checked. */
  available: boolean;
  watermarked: boolean;
  /** Share of the audio, 0 to 1, carrying the watermark. */
  probability: number;
  /** The 16-bit tag as 4 hex digits; empty when not watermarked. */
  message: string;
  /** The tag is this instance's own. */
  own_message: boolean;
  /** Seconds of audio checked. */
  duration: number;
}

export interface RedactAudioParams {
  file: Blob | Uint8Array | ArrayBuffer;
  filename?: string;
  model?: string;
  language?: string;
  /** Entity types to mask ("all" by default), e.g. ["phone", "email"]. */
  entityDetection?: string[];
  /** "beep" (default) or "silence". */
  mode?: "beep" | "silence";
  responseFormat?: "mp3" | "wav" | "flac" | "opus" | "aac" | "m4a";
}

// SPDX-License-Identifier: Apache-2.0

import { SwarError } from "./errors.js";
import { type ClientOptions, Transport } from "./http.js";
import {
  type SpeechSessionOptions,
  SpeechStream,
  type TranscriptionSessionOptions,
  TranscriptionStream,
} from "./realtime.js";
import type {
  Alignment,
  AlignmentParams,
  AuditEvent,
  AuditExportParams,
  AuditListParams,
  AuditPage,
  CreatedWebhookEndpoint,
  CreateWebhookParams,
  DetectWatermarkParams,
  Entity,
  HistoryDetail,
  HistoryItem,
  HistoryListParams,
  HistoryPage,
  IsolateAudioParams,
  Limits,
  ModelList,
  RedactAudioParams,
  RequestLogEntry,
  RequestLogPage,
  RequestLogParams,
  SingleUseToken,
  SpeechParams,
  SpeechWithTimestamps,
  TranscriptFormat,
  TranscriptionParams,
  UpdateWebhookParams,
  UsageParams,
  UsageSummary,
  VerboseTranscription,
  VoiceList,
  VoiceListParams,
  WatermarkDetection,
  WebhookDelivery,
  WebhookDeliveryPage,
  WebhookDeliveryParams,
  WebhookEndpoint,
  WebhookList,
  WhoAmI,
  Workspace,
} from "./types.js";

/** Generated audio. Read it once: as bytes, or as a stream for playback while it generates. */
export class SpeechResponse {
  constructor(readonly response: Response) {}

  get contentType(): string {
    return this.response.headers.get("content-type") ?? "application/octet-stream";
  }

  get sampleRate(): number | null {
    const v = this.response.headers.get("x-swar-sample-rate");
    return v ? Number(v) : null;
  }

  /** Id of the saved history item, when the output was stored. */
  get historyItemId(): string | null {
    return this.response.headers.get("x-swar-history-item-id");
  }

  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await this.response.arrayBuffer());
  }

  /** Audio chunks as the server produces them. */
  async *stream(): AsyncGenerator<Uint8Array> {
    const body = this.response.body;
    if (!body) return;
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }
}

function toBlob(file: TranscriptionParams["file"]): Blob {
  if (file instanceof Blob) return file;
  return new Blob([file instanceof Uint8Array ? new Uint8Array(file) : file]);
}

function transcriptionForm(params: TranscriptionParams, format: TranscriptFormat): FormData {
  const form = new FormData();
  form.set("model", params.model ?? "whisper-1");
  form.set("response_format", format);
  if (params.language) form.set("language", params.language);
  if (params.prompt) form.set("prompt", params.prompt);
  for (const g of params.timestampGranularities ?? []) form.append("timestamp_granularities[]", g);
  for (const k of params.keyterms ?? []) form.append("keyterms[]", k);
  if (params.entityDetection?.length)
    form.append("entity_detection", params.entityDetection.join(","));
  if (params.redact !== undefined) form.append("redact", String(params.redact));
  if (params.diarize) form.append("diarize", "true");
  if (params.numSpeakers !== undefined) form.append("num_speakers", String(params.numSpeakers));
  if (params.tagAudioEvents) form.append("tag_audio_events", "true");
  if (params.store === false) form.append("store", "false");
  // The file goes last: the server reads fields that precede it.
  form.set("file", toBlob(params.file), params.filename ?? "audio");
  return form;
}

type Paged<T> = { data: T[]; next_cursor: string | null };

async function* paginate<T>(load: (cursor?: string) => Promise<Paged<T>>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const page = await load(cursor);
    yield* page.data;
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
}

/**
 * OpenSwar API client.
 *
 * ```ts
 * const swar = new Swar({ apiKey: process.env.SWAR_API_KEY, baseUrl: "https://swar.example.com" });
 * const speech = await swar.speech.create({ model: "tts-1", voice: "af_heart", input: "Namaste!" });
 * await writeFile("namaste.mp3", await speech.bytes());
 * ```
 */
export class Swar {
  readonly http: Transport;

  constructor(options: ClientOptions = {}) {
    this.http = new Transport(options);
  }

  /** The calling credential: kind, workspace and scopes. */
  whoami(): Promise<WhoAmI> {
    return this.http.json("GET", "/v1/whoami");
  }

  readonly models = {
    list: (): Promise<ModelList> => this.http.json("GET", "/v1/models"),
  };

  readonly voices = {
    list: (params: VoiceListParams = {}): Promise<VoiceList> =>
      this.http.json("GET", "/v1/voices", { query: params }),
  };

  readonly speech = {
    /** Text to speech. The response streams; nothing is buffered until you read it. */
    create: async (
      params: SpeechParams,
      opts: { signal?: AbortSignal } = {},
    ): Promise<SpeechResponse> =>
      new SpeechResponse(
        await this.http.request("POST", "/v1/audio/speech", {
          json: params,
          signal: opts.signal,
          stream: true,
        }),
      ),

    /** Text to speech plus character and word timings; the audio comes back base64-encoded. */
    withTimestamps: (
      params: SpeechParams,
      opts: { signal?: AbortSignal } = {},
    ): Promise<SpeechWithTimestamps> =>
      this.http.json("POST", "/v1/audio/speech/with-timestamps", {
        json: params,
        ...(opts.signal ? { signal: opts.signal } : {}),
      }),

    /** Opens a streaming-speech WebSocket: append text as it is produced, play audio as it arrives. */
    stream: (options: SpeechSessionOptions): SpeechStream =>
      new SpeechStream(this.socket(this.http.baseUrl, "/v1/audio/speech/stream"), options),
  };

  /** Timings for every word and character of a known transcript. */
  readonly alignment = {
    create: (params: AlignmentParams): Promise<Alignment> => {
      const form = new FormData();
      form.append("text", params.text);
      if (params.language) form.append("language", params.language);
      form.append("file", toBlob(params.file), params.filename ?? "audio");
      return this.http.json("POST", "/v1/forced-alignment", { body: form });
    },
  };

  /**
   * Returns the audio with detected personal information (phone numbers, emails, …) bleeped
   * out, or silenced with `mode: "silence"`. OpenSwar extension.
   */
  /** Voice isolation: the audio with background noise removed (48 kHz). */
  async isolateAudio(params: IsolateAudioParams): Promise<SpeechResponse> {
    const form = new FormData();
    if (params.model) form.append("model", params.model);
    if (params.attenuationLimitDb !== undefined)
      form.append("attenuation_limit_db", String(params.attenuationLimitDb));
    form.append("response_format", params.responseFormat ?? "mp3");
    form.append("file", toBlob(params.file), params.filename ?? "audio");
    return new SpeechResponse(
      await this.http.request("POST", "/v1/audio/isolation", { body: form, stream: true }),
    );
  }

  /**
   * Checks whether audio carries the inaudible watermark OpenSwar adds to every speech output,
   * even after compression or resampling. Absence proves nothing: editing can remove it.
   */
  async detect(params: DetectWatermarkParams): Promise<WatermarkDetection> {
    const form = new FormData();
    form.append("file", toBlob(params.file), params.filename ?? "audio");
    return this.http.json("POST", "/v1/detect", { body: form });
  }

  async redactAudio(params: RedactAudioParams): Promise<SpeechResponse> {
    const form = new FormData();
    if (params.model) form.append("model", params.model);
    if (params.language) form.append("language", params.language);
    if (params.entityDetection?.length)
      form.append("entity_detection", params.entityDetection.join(","));
    if (params.mode) form.append("mode", params.mode);
    form.append("response_format", params.responseFormat ?? "mp3");
    form.append("file", toBlob(params.file), params.filename ?? "audio");
    return new SpeechResponse(
      await this.http.request("POST", "/v1/audio/redact", { body: form, stream: true }),
    );
  }

  readonly transcriptions = {
    /** Speech to text; returns `{ text }`. */
    create: (params: TranscriptionParams): Promise<{ text: string; entities?: Entity[] }> =>
      this.http.json("POST", "/v1/audio/transcriptions", {
        body: transcriptionForm(params, "json"),
      }),

    /** Speech to text with language, duration, word timings and segments. */
    verbose: (params: TranscriptionParams): Promise<VerboseTranscription> =>
      this.http.json("POST", "/v1/audio/transcriptions", {
        body: transcriptionForm(params, "verbose_json"),
      }),

    /** Plain text or subtitles (`text`, `srt`, `vtt`). */
    text: async (
      params: TranscriptionParams,
      format: "text" | "srt" | "vtt" = "text",
    ): Promise<string> => {
      const res = await this.http.request("POST", "/v1/audio/transcriptions", {
        body: transcriptionForm(params, format),
      });
      return res.text();
    },

    /** Opens a realtime transcription WebSocket: send PCM, receive partial and final transcripts. */
    stream: (options: TranscriptionSessionOptions = {}): TranscriptionStream =>
      new TranscriptionStream(
        this.socket(this.http.realtimeUrl, "/v1/audio/transcriptions/stream"),
        options,
      ),
  };

  /** Speech in any language to English text (OpenAI-compatible). */
  readonly translations = {
    create: (
      params: Omit<TranscriptionParams, "language" | "timestampGranularities" | "keyterms">,
    ): Promise<{ text: string; entities?: Entity[] }> =>
      this.http.json("POST", "/v1/audio/translations", {
        body: transcriptionForm(params, "json"),
      }),

    /** English text with the detected source language, duration, word timings and segments. */
    verbose: (
      params: Omit<TranscriptionParams, "language" | "timestampGranularities" | "keyterms">,
    ): Promise<VerboseTranscription> =>
      this.http.json("POST", "/v1/audio/translations", {
        body: transcriptionForm(params, "verbose_json"),
      }),
  };

  readonly auditLog = {
    /** Audit events, newest first. */
    list: (params: AuditListParams = {}): Promise<AuditPage> =>
      this.http.json("GET", "/v1/audit-log", { query: params }),
    /** Every matching event, newest first, fetching pages as needed. */
    iterate: (params: Omit<AuditListParams, "cursor"> = {}): AsyncGenerator<AuditEvent> =>
      paginate((cursor) => this.auditLog.list({ ...params, ...(cursor ? { cursor } : {}) })),
    /** Every matching event as JSON Lines (default) or CSV, for loading into a SIEM. */
    export: async (params: AuditExportParams = {}): Promise<string> =>
      (await this.http.request("GET", "/v1/audit-log/export", { query: params })).text(),
  };

  /** Webhook endpoints: OpenSwar POSTs signed events to them (verify with `verifyWebhook`). */
  readonly webhooks = {
    list: (): Promise<WebhookList> => this.http.json("GET", "/v1/webhooks"),
    /** The returned `secret` is shown only once; keep it to verify signatures. */
    create: (params: CreateWebhookParams): Promise<CreatedWebhookEndpoint> =>
      this.http.json("POST", "/v1/webhooks", { json: params }),
    get: (id: string): Promise<WebhookEndpoint> =>
      this.http.json("GET", `/v1/webhooks/${encodeURIComponent(id)}`),
    update: (id: string, params: UpdateWebhookParams): Promise<WebhookEndpoint> =>
      this.http.json("PATCH", `/v1/webhooks/${encodeURIComponent(id)}`, { json: params }),
    delete: async (id: string): Promise<void> => {
      await this.http.request("DELETE", `/v1/webhooks/${encodeURIComponent(id)}`);
    },
    rotateSecret: (id: string): Promise<{ secret: string }> =>
      this.http.json("POST", `/v1/webhooks/${encodeURIComponent(id)}/rotate-secret`),
    /** Sends a `webhook.test` event now and returns the delivery. */
    test: (id: string): Promise<WebhookDelivery> =>
      this.http.json("POST", `/v1/webhooks/${encodeURIComponent(id)}/test`),
    deliveries: (id: string, params: WebhookDeliveryParams = {}): Promise<WebhookDeliveryPage> =>
      this.http.json("GET", `/v1/webhooks/${encodeURIComponent(id)}/deliveries`, {
        query: params,
      }),
    /** Sends a delivery again now, with the same event id. */
    retry: (id: string, deliveryId: string): Promise<WebhookDelivery> =>
      this.http.json(
        "POST",
        `/v1/webhooks/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(deliveryId)}/retry`,
      ),
  };

  readonly history = {
    list: (params: HistoryListParams = {}): Promise<HistoryPage> =>
      this.http.json("GET", "/v1/history", { query: params }),
    /** Every item, newest first, fetching pages as needed. */
    iterate: (params: Omit<HistoryListParams, "cursor"> = {}): AsyncGenerator<HistoryItem> =>
      paginate((cursor) => this.history.list({ ...params, ...(cursor ? { cursor } : {}) })),
    get: (id: string): Promise<HistoryDetail> =>
      this.http.json("GET", `/v1/history/${encodeURIComponent(id)}`),
    audio: async (id: string): Promise<SpeechResponse> =>
      new SpeechResponse(
        await this.http.request("GET", `/v1/history/${encodeURIComponent(id)}/audio`, {
          stream: true,
        }),
      ),
    delete: async (id: string): Promise<void> => {
      await this.http.request("DELETE", `/v1/history/${encodeURIComponent(id)}`);
    },
    /** Replaces a transcript item's transcript (verbose_json shape) with an edited one. */
    updateTranscript: (id: string, transcript: Record<string, unknown>): Promise<HistoryDetail> =>
      this.http.json("PATCH", `/v1/history/${encodeURIComponent(id)}`, { json: { transcript } }),
  };

  readonly usage = {
    summary: (params: UsageParams = {}): Promise<UsageSummary> =>
      this.http.json("GET", "/v1/usage", { query: params }),
    requests: (params: RequestLogParams = {}): Promise<RequestLogPage> =>
      this.http.json("GET", "/v1/usage/requests", { query: params }),
    /** Every logged request, newest first, fetching pages as needed. */
    iterateRequests: (
      params: Omit<RequestLogParams, "cursor"> = {},
    ): AsyncGenerator<RequestLogEntry> =>
      paginate((cursor) => this.usage.requests({ ...params, ...(cursor ? { cursor } : {}) })),
  };

  /**
   * Mints a single-use token that opens one realtime session (server side; hand the token to
   * a browser, which passes it as `new Swar({ token })`). Valid for `ttlSeconds` (max 900).
   */
  singleUseToken(
    type: "realtime_transcription" | "speech_stream",
    opts: { ttlSeconds?: number } = {},
  ): Promise<SingleUseToken> {
    return this.http.json("POST", "/v1/single-use-tokens", {
      json: { type, ...(opts.ttlSeconds ? { ttl_seconds: opts.ttlSeconds } : {}) },
    });
  }

  /** Rate limit, concurrency cap and this month's quotas for the calling workspace. */
  limits(): Promise<Limits> {
    return this.http.json("GET", "/v1/limits");
  }

  readonly workspace = {
    get: (): Promise<Workspace> => this.http.json("GET", "/v1/workspace"),
  };

  private socket(base: string, path: string) {
    const WebSocketImpl = this.http.WebSocket;
    if (!WebSocketImpl) {
      throw new SwarError(
        0,
        "WebSocket unavailable",
        "pass a WebSocket implementation in the client options",
      );
    }
    return new WebSocketImpl(this.http.wsUrl(base, path));
  }
}

import { Readable } from "node:stream";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { HistoryRecorder } from "../history/recorder.js";
import type { AudioFormat, InferenceClient } from "../inference/client.js";
import { type AlignedChar, align } from "../lib/alignment.js";
import {
  resolveEngine,
  resolveVoice,
  STT_MODEL_ALIASES,
  TTS_MODEL_ALIASES,
} from "../lib/compat.js";
import { AudioEffectsSchema } from "../lib/effects.js";
import {
  entityTimes,
  findEntities,
  namesTypes,
  parseEntityTypes,
  wordSpans,
} from "../lib/entities.js";
import { applyPronunciation } from "../lib/pronunciation.js";
import {
  MAX_DICTIONARIES_PER_REQUEST,
  type PronunciationStore,
} from "../lib/pronunciation-store.js";
import type { PolicyStore } from "../policy/store.js";
import {
  BadRequest,
  type Form,
  fieldValue,
  fieldValues,
  loadSource,
  parseSttOptions,
  renderTranscript,
  type SttSource,
  transcribe,
} from "../transcription/transcribe.js";
import type { UploadStore } from "../uploads/store.js";
import { enqueue, jobView, type TranscriptionJobs } from "./transcription-jobs.js";
import { uploadOwner } from "./uploads.js";

export { DIRECT_UPLOAD_BYTES } from "../transcription/transcribe.js";

const SpeechBody = z.object({
  model: z.string().min(1).describe("Engine id, or an OpenAI alias such as 'tts-1'"),
  input: z.string().min(1).max(100_000),
  voice: z.string().min(1),
  response_format: z
    .enum(["mp3", "opus", "aac", "flac", "wav", "pcm", "m4a", "ulaw"])
    .default("mp3")
    .describe("OpenAI formats plus m4a (AAC in MP4) and ulaw (8 kHz G.711 for telephony)"),
  speed: z.number().min(0.25).max(4).optional(),
  instructions: z
    .string()
    .max(4096)
    .optional()
    .describe("Accepted for compatibility; ignored by engines without instruction support"),
  language: z.string().max(35).optional().describe("OpenSwar extension: BCP-47 language tag"),
  settings: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "OpenSwar extension: engine settings, validated against the engine's settings schema",
    ),
  store: z
    .boolean()
    .default(true)
    .describe("OpenSwar extension: save the output to the workspace history (false = not kept)"),
  apply_text_normalization: z
    .enum(["auto", "on", "off"])
    .default("auto")
    .describe(
      "OpenSwar extension: spell out currency, dates, times and units before synthesis (auto: unless the engine does it itself). Audio tags such as [whispers] are removed for engines without tag support either way.",
    ),
  effects: AudioEffectsSchema.optional().describe(
    "OpenSwar extension: filter, reverb, distance and noise applied after synthesis",
  ),
  pronunciation_dictionaries: z
    .array(z.string().min(1).max(64))
    .max(MAX_DICTIONARIES_PER_REQUEST)
    .optional()
    .describe("OpenSwar extension: pronunciation dictionary ids, applied in order (earlier wins)"),
});

const REDACT_FORMATS: readonly AudioFormat[] = ["mp3", "wav", "flac", "opus", "aac", "m4a"];

/**
 * Reads a whole form: the first file (if any) and every field, before or after it. Unlike
 * `request.file()`, a form without a file still yields its fields (for `upload_id`).
 */
async function readForm(request: FastifyRequest) {
  let fields: MultipartFile["fields"] = {};
  let file: { audio: Buffer; filename: string; mimetype: string } | null = null;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      const data = await part.toBuffer();
      if (part.file.truncated) throw new BadRequest("file exceeds the upload size limit");
      file ??= { audio: data, filename: part.filename ?? "", mimetype: part.mimetype };
    }
    fields = part.fields;
  }
  return { form: { fields } as Form, file };
}

export const audioRoutes =
  (
    inference: InferenceClient,
    history?: HistoryRecorder,
    pronunciation?: PronunciationStore,
    policy?: PolicyStore,
    uploads?: UploadStore,
    jobs?: TranscriptionJobs,
  ): FastifyPluginAsyncZod =>
  async (app) => {
    /** Shared by /v1/audio/speech and /with-timestamps: synthesis, headers and history. */
    async function speak(
      request: FastifyRequest,
      reply: FastifyReply,
      body: z.infer<typeof SpeechBody>,
    ) {
      const settings: Record<string, unknown> = { ...body.settings };
      if (body.speed !== undefined) settings.speed = body.speed;
      const engineId = resolveEngine(body.model, TTS_MODEL_ALIASES);
      await policy?.assertEngine(request.principal.workspaceId, engineId, body.model);
      const voiceId = resolveVoice(body.model, body.voice);
      request.usage = {
        model: body.model,
        engineId: engineId ?? null,
        characters: body.input.length,
        audioSeconds: 0,
      };
      const dictionaries = body.pronunciation_dictionaries ?? [];
      if (dictionaries.length && !pronunciation) {
        throw new BadRequest("Pronunciation dictionaries need a database-backed deployment.");
      }
      const rules = pronunciation
        ? await pronunciation.rulesFor(request.principal.workspaceId, dictionaries)
        : [];
      const applied = applyPronunciation(body.input, rules);
      if (dictionaries.length)
        reply.header("x-swar-pronunciation-matches", String(applied.matches));
      const audio = await inference.synthesize({
        ...(engineId ? { engineId } : {}),
        text: applied.text,
        ...(applied.segments ? { segments: applied.segments } : {}),
        textNormalization: body.apply_text_normalization,
        ...(body.effects ? { effects: body.effects } : {}),
        voiceId,
        ...(body.language ? { language: body.language } : {}),
        format: body.response_format as AudioFormat,
        ...(Object.keys(settings).length ? { settings } : {}),
      });
      request.usage.audioSeconds = audio.durationS;
      reply
        .header("x-swar-sample-rate", String(audio.sampleRate))
        .header("x-swar-watermarked", String(audio.watermarked));
      const owner = HistoryRecorder.owner(request.principal);
      if (!history || !owner || !body.store) return { audio, chunks: audio.chunks, applied };
      const id = crypto.randomUUID();
      reply.header("x-swar-history-item-id", id);
      const chunks = history.tee(
        id,
        owner,
        {
          kind: "tts",
          model: body.model,
          engineId: engineId ?? null,
          voiceId,
          text: body.input,
          settings,
          format: body.response_format,
          mimeType: audio.mimeType,
          sampleRate: audio.sampleRate || null,
        },
        audio.chunks,
        request.log,
      );
      return { audio, chunks, applied };
    }

    app.post(
      "/v1/audio/speech",
      {
        config: { scope: "audio", meter: "tts" },
        schema: {
          tags: ["audio"],
          summary: "Generate speech from text (OpenAI-compatible)",
          security: [{ apiKey: [] }],
          body: SpeechBody,
        },
      },
      async (request, reply) => {
        const { audio, chunks } = await speak(request, reply, request.body);
        reply.header("content-type", audio.mimeType);
        return reply.send(ReadableFromAsync(chunks));
      },
    );

    const Timeline = z.object({
      characters: z.array(z.string()),
      character_start_times_seconds: z.array(z.number()),
      character_end_times_seconds: z.array(z.number()),
    });

    app.post(
      "/v1/audio/speech/with-timestamps",
      {
        config: { scope: "audio", meter: "tts" },
        schema: {
          tags: ["audio"],
          summary: "Generate speech with character and word timings",
          description:
            "Same body as /v1/audio/speech; returns JSON with base64 audio. `alignment` covers " +
            "`input` as written; `normalized_alignment` covers the words the engine spoke (after " +
            "pronunciation aliases and text normalization). `timing_source` is `engine` when the " +
            "engine reports word timings and `estimated` (spread evenly) otherwise.",
          security: [{ apiKey: [] }],
          body: SpeechBody,
          response: {
            200: z.object({
              audio_base64: z.string(),
              content_type: z.string(),
              sample_rate: z.number().int(),
              duration_s: z.number(),
              alignment: Timeline,
              normalized_alignment: Timeline,
              words: z.array(z.object({ text: z.string(), start: z.number(), end: z.number() })),
              timing_source: z.enum(["engine", "estimated"]),
            }),
          },
        },
      },
      async (request, reply) => {
        const { audio, chunks, applied } = await speak(request, reply, request.body);
        const parts: Buffer[] = [];
        for await (const chunk of chunks) parts.push(chunk);
        const spokenText = audio.words.length
          ? audio.words.map((w) => w.word).join(" ")
          : applied.text;
        const timeline = (chars: AlignedChar[]) => ({
          characters: chars.map((c) => c.text),
          character_start_times_seconds: chars.map((c) => c.start),
          character_end_times_seconds: chars.map((c) => c.end),
        });
        const original = align(request.body.input, audio.words, audio.durationS);
        return {
          audio_base64: Buffer.concat(parts).toString("base64"),
          content_type: audio.mimeType,
          sample_rate: audio.sampleRate,
          duration_s: audio.durationS,
          alignment: timeline(original.characters),
          normalized_alignment: timeline(
            align(spokenText, audio.words, audio.durationS).characters,
          ),
          words: original.words.map(({ text, start, end }) => ({ text, start, end })),
          timing_source: audio.words.length ? ("engine" as const) : ("estimated" as const),
        };
      },
    );

    /** Shared by transcriptions and translations (speech → English text). */
    async function speechToText(
      request: FastifyRequest,
      reply: FastifyReply,
      task: "transcribe" | "translate",
    ) {
      if (!request.isMultipart()) throw new BadRequest("expected multipart/form-data");
      const { form, file: sent } = await readForm(request);
      const uploadId = fieldValue(form, "upload_id");
      if (sent && uploadId) throw new BadRequest("send either 'file' or 'upload_id', not both");
      if (!sent && !uploadId) throw new BadRequest("missing 'file' field (or 'upload_id')");
      const opts = parseSttOptions(form, task);
      await policy?.assertEngine(
        request.principal.workspaceId,
        opts.engineId ?? undefined,
        opts.model,
      );
      const background = fieldValue(form, "async") === "true";
      if (background && !jobs) throw new BadRequest("background jobs are not enabled");
      let done: Awaited<ReturnType<UploadStore["complete"]>> | null = null;
      if (uploadId) {
        if (!uploads) throw new BadRequest("resumable uploads are not enabled");
        done = await uploads.complete(uploadId, uploadOwner(request.principal));
      }
      const filename = done ? (done.upload.metadata.filename ?? "") : (sent?.filename ?? "");
      const mimetype = done
        ? (done.upload.metadata.filetype ?? "application/octet-stream")
        : (sent?.mimetype ?? "application/octet-stream");

      if (background && jobs) {
        // Counted when the job finishes, not now.
        request.usage = {
          model: opts.model,
          engineId: opts.engineId,
          characters: 0,
          audioSeconds: 0,
          deferred: true,
        };
        const job = await enqueue(
          jobs,
          request.principal,
          opts,
          done ? { path: done.path } : { bytes: sent?.audio ?? Buffer.alloc(0) },
          filename,
          mimetype,
          done ? done.upload.length : (sent?.audio.length ?? 0),
        );
        reply.header("location", `/v1/audio/transcriptions/jobs/${job.id}`);
        return reply.status(202).send(jobView(job));
      }

      const source: SttSource = done
        ? await loadSource(inference, done.path, filename, mimetype)
        : { audio: sent?.audio ?? Buffer.alloc(0), filename, mimetype };
      request.usage = {
        model: opts.model,
        engineId: opts.engineId,
        characters: 0,
        audioSeconds: 0,
      };
      const { transcript, historyItemId } = await transcribe(
        {
          inference,
          history,
          owner: HistoryRecorder.owner(request.principal),
          log: request.log,
        },
        opts,
        source,
      );
      request.usage.audioSeconds = transcript.duration;
      request.usage.characters = transcript.text.length;
      if (transcript.skipped.length) {
        reply.header("x-swar-entities-skipped", transcript.skipped.join(","));
      }
      if (historyItemId) reply.header("x-swar-history-item-id", historyItemId);
      const out = renderTranscript(transcript, opts);
      if (out.type) return reply.type(out.type).send(out.body);
      return out.body;
    }

    app.post(
      "/v1/audio/transcriptions",
      {
        config: { scope: "audio", meter: "stt" },
        schema: {
          tags: ["audio"],
          summary: "Transcribe audio (OpenAI-compatible, multipart/form-data)",
          description:
            "Fields: file (required unless upload_id), upload_id (OpenSwar extension: a finished " +
            "resumable upload from /v1/uploads, for files of any size, video included), model, " +
            "language, prompt, response_format " +
            "(json|text|srt|vtt|verbose_json), timestamp_granularities[] (word|segment), " +
            "keyterms[] (OpenSwar extension: words to bias recognition toward), " +
            "entity_detection (OpenSwar extension: 'all' or a comma list of email, url, upi, credit_card, " +
            "aadhaar, phone, pan, ifsc, ip_address, person, address; adds `entities` to json/verbose_json), " +
            "redact (OpenSwar extension: 'true' replaces detected entities, or all if none are named, " +
            "with labels such as [PHONE] in every format), " +
            "diarize (OpenSwar extension: 'true' labels words and segments with `speaker` " +
            "(speaker_0, speaker_1, … in order of first appearance), adds `speakers`, marks " +
            "speakers in srt/vtt/text), num_speakers (with diarize: the known count, 1–32), " +
            "tag_audio_events (OpenSwar extension: 'true' detects sounds such as laughter, applause and " +
            "music; adds `audio_events` to json/verbose_json and inline (laughter) markers to " +
            "text/srt/vtt), " +
            "store (OpenSwar extension: 'false' keeps the transcript and media out of the workspace " +
            "history; redacted transcripts are never kept).",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
        },
      },
      (request, reply) => speechToText(request, reply, "transcribe"),
    );

    app.post(
      "/v1/audio/translations",
      {
        config: { scope: "audio", meter: "stt" },
        schema: {
          tags: ["audio"],
          summary: "Translate speech into English text (OpenAI-compatible, multipart/form-data)",
          description:
            "Fields: file (required), model, prompt (in English), response_format " +
            "(json|text|srt|vtt|verbose_json). OpenSwar extensions as on /v1/audio/transcriptions " +
            "(keyterms[], entity_detection, redact, diarize, num_speakers, tag_audio_events). `whisper-1` uses the first enabled engine " +
            "with the translation feature (faster-whisper-medium by default).",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
        },
      },
      (request, reply) => speechToText(request, reply, "translate"),
    );

    app.post(
      "/v1/audio/redact",
      {
        config: { scope: "audio", meter: "stt" },
        schema: {
          tags: ["audio"],
          summary: "Bleep personal information out of audio (multipart/form-data)",
          description:
            "Transcribes the file, finds the entities named in entity_detection (default: all; " +
            "see /v1/audio/transcriptions) and returns the audio with each one replaced by a " +
            "beep, or silence with mode=silence. Fields: file (required unless upload_id), " +
            "upload_id (a finished resumable upload; files over 25 MB are masked as 16 kHz mono), " +
            "model, language, " +
            "entity_detection, mode (beep|silence), response_format (mp3|wav|flac|opus|aac|m4a; " +
            "default mp3). `x-swar-redactions` reports how many stretches were masked.",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
        },
      },
      async (request, reply) => {
        if (!request.isMultipart()) throw new BadRequest("expected multipart/form-data");
        const { form: file, file: sent } = await readForm(request);
        const uploadId = fieldValue(file, "upload_id");
        if (sent && uploadId) throw new BadRequest("send either 'file' or 'upload_id', not both");
        if (!sent && !uploadId) throw new BadRequest("missing 'file' field (or 'upload_id')");
        const model = fieldValue(file, "model") ?? "whisper-1";
        const format = (fieldValue(file, "response_format") ?? "mp3") as AudioFormat;
        if (!REDACT_FORMATS.includes(format)) {
          throw new BadRequest(`response_format must be one of ${REDACT_FORMATS.join(", ")}`);
        }
        const mode = fieldValue(file, "mode") ?? "beep";
        if (mode !== "beep" && mode !== "silence") {
          throw new BadRequest("mode must be beep or silence");
        }
        const typeValues = [
          ...fieldValues(file, "entity_detection"),
          ...fieldValues(file, "entity_detection[]"),
        ];
        const types = parseEntityTypes(typeValues);
        const engineId = resolveEngine(model, STT_MODEL_ALIASES);
        await policy?.assertEngine(request.principal.workspaceId, engineId, model);
        const language = fieldValue(file, "language");
        let audio = sent?.audio ?? Buffer.alloc(0);
        let timeoutMs: number | undefined;
        if (uploadId) {
          if (!uploads) throw new BadRequest("resumable uploads are not enabled");
          const done = await uploads.complete(uploadId, uploadOwner(request.principal));
          // Large recordings (and videos) are masked in their compact 16 kHz mono form.
          const source = await loadSource(
            inference,
            done.path,
            done.upload.metadata.filename ?? "",
            done.upload.metadata.filetype ?? "application/octet-stream",
          );
          audio = source.audio;
          timeoutMs = source.timeoutMs;
        }
        request.usage = { model, engineId: engineId ?? null, characters: 0, audioSeconds: 0 };

        const result = await inference.transcribe({
          ...(engineId ? { engineId } : {}),
          audio,
          ...(language ? { language } : {}),
          wordTimestamps: true,
          ...(timeoutMs ? { timeoutMs } : {}),
        });
        request.usage.audioSeconds = result.duration;
        request.usage.characters = result.text.length;
        const spans = wordSpans(result.text, result.words);
        const detection = await findEntities(
          result.text,
          types,
          inference,
          !!types && namesTypes(typeValues),
        );
        const found = detection.entities;
        if (detection.skipped.length) {
          reply.header("x-swar-entities-skipped", detection.skipped.join(","));
        }
        const times = found.flatMap((e) => entityTimes(e, result.words, spans) ?? []);
        const masked = await inference.maskAudio({ audio, spans: times, format, mode });
        return reply
          .header("content-type", masked.mimeType)
          .header("x-swar-redactions", String(times.length))
          .header(
            "x-swar-redacted-types",
            [...new Set(found.map((e) => e.type))].sort().join(",") || "none",
          )
          .send(masked.audio);
      },
    );

    app.post(
      "/v1/detect",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["audio"],
          summary: "Check whether audio carries this instance's AI-speech watermark",
          description:
            "Every speech output carries an inaudible AudioSeal watermark (`x-swar-watermarked: " +
            "true` on the response). Upload a file (multipart/form-data, field `file`) to see " +
            "whether it is there, even after MP3 compression or resampling. `probability` is the " +
            "share of the audio carrying it; `watermarked` is true from 0.5. `message` is the " +
            "16-bit tag found, and `own_message` says it is this instance's. Absence proves " +
            "nothing: heavy editing or re-recording can remove a watermark. `available` is false " +
            "when the worker has no watermark models.",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
          response: {
            200: z.object({
              available: z.boolean(),
              watermarked: z.boolean(),
              probability: z.number(),
              message: z.string().describe("4 hex digits, empty when not watermarked"),
              own_message: z.boolean(),
              duration: z.number().describe("Seconds of audio checked"),
            }),
          },
        },
      },
      async (request) => {
        if (!request.isMultipart()) throw new BadRequest("expected multipart/form-data");
        const file = await request.file();
        if (!file) throw new BadRequest("missing 'file' field");
        const audio = await file.toBuffer();
        if (file.file.truncated) throw new BadRequest("file exceeds the upload size limit");
        if (audio.length === 0) throw new BadRequest("'file' is empty");
        const found = await inference.detectWatermark(audio);
        return {
          available: found.available,
          watermarked: found.detected,
          probability: Number(found.probability.toFixed(4)),
          message: found.message,
          own_message: found.ownMessage,
          duration: Number(found.duration.toFixed(3)),
        };
      },
    );

    app.post(
      "/v1/audio/isolation",
      {
        config: { scope: "audio", meter: "isolation" },
        schema: {
          tags: ["audio"],
          summary: "Remove background noise and keep the voice (multipart/form-data)",
          description:
            "Voice isolation: returns the file with background noise, music and room sound " +
            "suppressed. Fields: file (required), model (a denoise engine id; default " +
            "sherpa-denoise), attenuation_limit_db (0-60; 0, the default, removes as much as " +
            "possible, 12 keeps some room tone), response_format (mp3|wav|flac|opus|aac|m4a; " +
            "default mp3). Output is 48 kHz. Metered and limited as audio seconds.",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
        },
      },
      async (request, reply) => {
        if (!request.isMultipart()) throw new BadRequest("expected multipart/form-data");
        const file = await request.file();
        if (!file) throw new BadRequest("missing 'file' field");
        const audio = await file.toBuffer();
        if (file.file.truncated) throw new BadRequest("file exceeds the upload size limit");
        if (audio.length === 0) throw new BadRequest("'file' is empty");
        const format = (fieldValue(file, "response_format") ?? "mp3") as AudioFormat;
        if (!REDACT_FORMATS.includes(format)) {
          throw new BadRequest(`response_format must be one of ${REDACT_FORMATS.join(", ")}`);
        }
        const limitField = fieldValue(file, "attenuation_limit_db");
        const limit = limitField === undefined ? undefined : Number(limitField);
        if (limit !== undefined && !(Number.isFinite(limit) && limit >= 0 && limit <= 60)) {
          throw new BadRequest("attenuation_limit_db must be a number from 0 to 60");
        }
        const model = fieldValue(file, "model");
        request.usage = {
          model: model ?? "sherpa-denoise",
          engineId: model ?? null,
          characters: 0,
          audioSeconds: 0,
        };
        const clean = await inference.denoise({
          audio,
          format,
          ...(model ? { engineId: model } : {}),
          ...(limit !== undefined ? { settings: { attenuation_limit_db: limit } } : {}),
        });
        request.usage.engineId = clean.engineId;
        request.usage.audioSeconds = clean.duration;
        return reply
          .header("content-type", clean.mimeType)
          .header("x-swar-engine", clean.engineId)
          .header("x-swar-duration", clean.duration.toFixed(3))
          .send(clean.audio);
      },
    );
  };

// Fastify streams Node Readables; convert the async iterable lazily.
function ReadableFromAsync(chunks: AsyncIterable<Buffer>): Readable {
  return Readable.from(chunks, { objectMode: false });
}

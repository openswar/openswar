// SPDX-License-Identifier: AGPL-3.0-or-later
// Speech to text, shared by the synchronous endpoints (/v1/audio/transcriptions and
// /translations) and background transcription jobs: read the options from a form, load the
// media, recognise, detect/redact entities, keep it in history, and render a response format.

import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyBaseLogger } from "fastify";
import type { HistoryRecorder } from "../history/recorder.js";
import type { InferenceClient } from "../inference/client.js";
import { resolveEngine, STT_MODEL_ALIASES } from "../lib/compat.js";
import {
  entityTimes,
  findEntities,
  namesTypes,
  parseEntityTypes,
  redactionLabel,
  redactText,
  redactWords,
  wordSpans,
} from "../lib/entities.js";
import { safeMediaType } from "../lib/media-type.js";
import { buildCues, joinText, toSpeakerText, toSrt, toVtt, withEvents } from "../lib/subtitles.js";

export const TRANSCRIPT_FORMATS = ["json", "text", "srt", "vtt", "verbose_json"] as const;
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number];

/** Files up to this size are sent to the worker as they are; larger ones are compacted first. */
export const DIRECT_UPLOAD_BYTES = 25 * 1024 * 1024;

export class BadRequest extends Error {
  statusCode = 400;
}

export type Form = Pick<MultipartFile, "fields">;

export function fieldValue(file: Form, name: string): string | undefined {
  const field = file.fields[name];
  const first = Array.isArray(field) ? field[0] : field;
  return first && first.type === "field" ? String(first.value) : undefined;
}

export function fieldValues(file: Form, name: string): string[] {
  const field = file.fields[name];
  const all = Array.isArray(field) ? field : field ? [field] : [];
  return all.flatMap((f) => (f.type === "field" ? [String(f.value)] : []));
}

/** Everything a transcription request asked for (JSON-safe, so jobs can store it). */
export interface SttOptions {
  task: "transcribe" | "translate";
  model: string;
  engineId: string | null;
  format: TranscriptFormat;
  granularities: string[];
  diarize: boolean;
  numSpeakers: number | null;
  tagEvents: boolean;
  redact: boolean;
  /** false: keep the transcript and media out of history. */
  store: boolean;
  language: string | null;
  keyterms: string[];
  prompt: string | null;
  entityValues: string[];
}

export function parseSttOptions(form: Form, task: SttOptions["task"]): SttOptions {
  const model = fieldValue(form, "model") ?? "whisper-1";
  const format = (fieldValue(form, "response_format") ?? "json") as TranscriptFormat;
  if (!TRANSCRIPT_FORMATS.includes(format)) {
    throw new BadRequest(`response_format must be one of ${TRANSCRIPT_FORMATS.join(", ")}`);
  }
  const diarize = fieldValue(form, "diarize") === "true";
  const numSpeakersField = fieldValue(form, "num_speakers");
  const numSpeakers = numSpeakersField ? Number(numSpeakersField) : null;
  if (
    numSpeakers !== null &&
    (!Number.isInteger(numSpeakers) || numSpeakers < 1 || numSpeakers > 32)
  ) {
    throw new BadRequest("num_speakers must be a whole number from 1 to 32");
  }
  if (numSpeakers !== null && !diarize) throw new BadRequest("num_speakers needs diarize=true");
  const entityValues = [
    ...fieldValues(form, "entity_detection"),
    ...fieldValues(form, "entity_detection[]"),
  ];
  // Validates the list now, so a background job does not fail on it later.
  parseEntityTypes(entityValues);
  return {
    task,
    model,
    engineId: resolveEngine(model, STT_MODEL_ALIASES) ?? null,
    format,
    granularities: fieldValues(form, "timestamp_granularities[]"),
    diarize,
    numSpeakers,
    tagEvents: fieldValue(form, "tag_audio_events") === "true",
    redact: fieldValue(form, "redact") === "true",
    store: fieldValue(form, "store") !== "false",
    // Translations are always into English; the source language is detected.
    language: task === "transcribe" ? (fieldValue(form, "language") ?? null) : null,
    keyterms: fieldValues(form, "keyterms[]"),
    prompt: fieldValue(form, "prompt") ?? null,
    entityValues,
  };
}

export interface SttSource {
  audio: Buffer;
  filename: string;
  mimetype: string;
  /** Recognition deadline; long recordings need more than the default. */
  timeoutMs?: number;
}

/**
 * Loads a file from disk for recognition. Small files go as they are; larger ones (multi-GB
 * recordings, videos) become compact 16 kHz mono Opus in the worker first.
 */
export async function loadSource(
  inference: InferenceClient,
  path: string,
  filename: string,
  mimetype: string,
): Promise<SttSource> {
  const { size } = await stat(path);
  if (size <= DIRECT_UPLOAD_BYTES) {
    return { audio: await readFile(path), filename, mimetype };
  }
  const prepared = await inference.prepareAudio(createReadStream(path));
  return {
    audio: prepared.audio,
    filename: `${filename.replace(/\.[^.]*$/, "")}.ogg`,
    mimetype: prepared.mimeType,
    // Long recordings take long to recognise on CPUs: allow twice real time, at least 5 min.
    timeoutMs: 300_000 + prepared.duration * 2_000,
  };
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  speaker?: string;
}

/** A finished transcription, before it is rendered in a response format. */
export interface Transcript {
  task: SttOptions["task"];
  language: string;
  duration: number;
  /** Redacted when redaction was asked for. */
  text: string;
  words: TranscriptWord[];
  entities: Record<string, unknown>[] | null;
  events: { type: string; start: number; end: number }[];
  speakers: number;
  /** Entity types that could not be detected (no model installed). */
  skipped: string[];
}

type HistoryOwner = NonNullable<ReturnType<typeof HistoryRecorder.owner>>;

export interface SttContext {
  inference: InferenceClient;
  history?: HistoryRecorder | undefined;
  /** Who the history item belongs to; null when there is no workspace. */
  owner: HistoryOwner | null;
  log: FastifyBaseLogger;
  /** Ask the engine for word timings even if the format does not need them (jobs). */
  allWords?: boolean;
}

export async function transcribe(
  ctx: SttContext,
  opts: SttOptions,
  source: SttSource,
): Promise<{ transcript: Transcript; historyItemId: string | null }> {
  const { inference, history, owner } = ctx;
  // Transcripts are kept with their media so the editor can reopen them. Redacted
  // transcripts are not: the stored audio would still contain what was redacted.
  const keep = !!history && !!owner && !opts.redact && opts.store;
  const needWords =
    !!ctx.allWords ||
    keep ||
    opts.diarize ||
    (opts.tagEvents && opts.format !== "json" && opts.format !== "verbose_json") ||
    opts.format === "srt" ||
    opts.format === "vtt" ||
    opts.format === "verbose_json" ||
    opts.granularities.includes("word");
  const result = await inference.transcribe({
    ...(opts.engineId ? { engineId: opts.engineId } : {}),
    audio: source.audio,
    ...(opts.language ? { language: opts.language } : {}),
    hotwords: opts.keyterms,
    ...(opts.prompt ? { prompt: opts.prompt } : {}),
    ...(opts.task === "translate" ? { task: opts.task } : {}),
    wordTimestamps: needWords,
    ...(opts.diarize ? { diarize: true } : {}),
    ...(opts.numSpeakers ? { numSpeakers: opts.numSpeakers } : {}),
    ...(opts.tagEvents ? { audioEvents: true } : {}),
    ...(source.timeoutMs ? { timeoutMs: source.timeoutMs } : {}),
  });

  const entityTypes = parseEntityTypes(opts.entityValues);
  let text = result.text;
  let words = result.words;
  let entities: Record<string, unknown>[] | null = null;
  let skipped: string[] = [];
  if (entityTypes || opts.redact) {
    const detection = await findEntities(
      result.text,
      entityTypes,
      inference,
      !!entityTypes && namesTypes(opts.entityValues),
    );
    const found = detection.entities;
    skipped = detection.skipped;
    const spans = wordSpans(result.text, result.words);
    if (entityTypes) {
      entities = found.map((e) => ({
        type: e.type,
        text: opts.redact ? redactionLabel(e.type) : e.text,
        start_char: e.start,
        end_char: e.end,
        ...(entityTimes(e, result.words, spans) ?? {}),
      }));
    }
    if (opts.redact) {
      text = redactText(result.text, found);
      words = redactWords(result.words, spans, found);
      // Offsets refer to the original text; with redaction they would point at labels.
      entities = entities?.map(({ start_char: _s, end_char: _e, ...rest }) => rest) ?? null;
    }
  }

  const transcript: Transcript = {
    task: opts.task,
    language: result.language,
    duration: result.duration,
    text,
    words: words.map(({ word, start, end, speaker }) => ({
      word,
      start,
      end,
      ...(speaker ? { speaker } : {}),
    })),
    entities,
    events: (result.events ?? []).map(({ type, start, end }) => ({ type, start, end })),
    speakers: result.speakers ?? 0,
    skipped,
  };

  let historyItemId: string | null = null;
  if (keep && history && owner) {
    const id = crypto.randomUUID();
    const name = source.filename;
    const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "bin";
    const saved = await history.saveTranscript(
      id,
      owner,
      {
        kind: "stt",
        model: opts.model,
        engineId: opts.engineId,
        voiceId: null,
        text,
        settings: {
          filename: name,
          ...(opts.language ? { language: opts.language } : {}),
          ...(opts.keyterms.length ? { keyterms: opts.keyterms } : {}),
          ...(opts.diarize
            ? { diarize: true, ...(opts.numSpeakers ? { num_speakers: opts.numSpeakers } : {}) }
            : {}),
          ...(opts.tagEvents ? { tag_audio_events: true } : {}),
        },
        format: ext,
        mimeType: safeMediaType(source.mimetype),
        sampleRate: null,
      },
      source.audio,
      verboseJson(transcript, opts),
      ctx.log,
    );
    if (saved) historyItemId = id;
  }
  return { transcript, historyItemId };
}

/** The verbose_json body (also what history keeps). */
export function verboseJson(t: Transcript, opts: SttOptions): Record<string, unknown> {
  return {
    task: t.task,
    language: t.language,
    duration: t.duration,
    text: t.text,
    words: t.words,
    ...(t.entities ? { entities: t.entities } : {}),
    segments: buildCues(t.words).map((c, id) => ({
      id,
      start: c.start,
      end: c.end,
      text: c.text,
      ...(c.speaker ? { speaker: c.speaker } : {}),
    })),
    ...(opts.diarize ? { speakers: t.speakers } : {}),
    ...(opts.tagEvents ? { audio_events: t.events } : {}),
  };
}

/** The response body in `format`: a JSON object, or text with its content type. */
export function renderTranscript(
  t: Transcript,
  opts: SttOptions,
  format: TranscriptFormat = opts.format,
): { type: string | null; body: string | Record<string, unknown> } {
  // Text and subtitles show sounds inline, e.g. "(laughter)"; JSON lists them separately.
  const marked = opts.tagEvents && t.events.length ? withEvents(t.words, t.events) : t.words;
  switch (format) {
    case "text":
      return {
        type: "text/plain; charset=utf-8",
        body: opts.diarize ? toSpeakerText(marked) : marked === t.words ? t.text : joinText(marked),
      };
    case "srt":
      return { type: "application/x-subrip; charset=utf-8", body: toSrt(buildCues(marked)) };
    case "vtt":
      return { type: "text/vtt; charset=utf-8", body: toVtt(buildCues(marked)) };
    case "verbose_json":
      return { type: null, body: verboseJson(t, opts) };
    default:
      return {
        type: null,
        body: {
          text: t.text,
          ...(t.entities ? { entities: t.entities } : {}),
          ...(opts.diarize ? { speakers: t.speakers } : {}),
          ...(opts.tagEvents ? { audio_events: t.events } : {}),
        },
      };
  }
}

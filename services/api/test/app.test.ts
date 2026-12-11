// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FakeInference, invalidArgument, unavailable } from "./fake-inference.js";

let app: FastifyInstance;
let inference: FakeInference;

async function start(env: NodeJS.ProcessEnv = {}) {
  inference = new FakeInference();
  app = await buildApp({ ...loadConfig(env), logLevel: "silent" }, { inference });
  await app.ready();
}

function multipart(fields: Record<string, string | string[]>, file?: Buffer) {
  const boundary = "----swartest";
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${v}\r\n`,
        ),
      );
    }
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
      ),
      file,
      Buffer.from("\r\n"),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

beforeEach(() => start());
afterEach(() => app.close());

describe("system", () => {
  it("answers liveness", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok" });
  });

  it("returns RFC 9457 problems for unknown routes", async () => {
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("application/problem+json");
  });

  it("publishes an OpenAPI 3.1 document including every route", () => {
    const doc = app.swagger() as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        "/healthz",
        "/v1/models",
        "/v1/audio/speech",
        "/v1/audio/transcriptions",
      ]),
    );
  });

  it("rejects invalid config", () => {
    expect(() => loadConfig({ SWAR_API_PORT: "99999" })).toThrow();
  });
});

describe("auth", () => {
  it("requires a key when keys are configured, except on public paths", async () => {
    await app.close();
    await start({ SWAR_API_KEYS: "k1, k2" });
    expect((await app.inject({ method: "GET", url: "/v1/models" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    const bearer = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { authorization: "Bearer k2" },
    });
    expect(bearer.statusCode).toBe(200);
    const header = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { "x-api-key": "k1" },
    });
    expect(header.statusCode).toBe(200);
    const wrong = await app.inject({
      method: "GET",
      url: "/v1/models",
      headers: { "x-api-key": "nope" },
    });
    expect(wrong.statusCode).toBe(401);
  });
});

describe("GET /v1/models", () => {
  it("lists engines in OpenAI list shape with license info", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/models" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      object: "list",
      data: [
        {
          id: "kokoro-82m",
          object: "model",
          license: { weights: "Apache-2.0", commercial_use: true },
        },
      ],
    });
  });
});

describe("GET /v1/voices", () => {
  it("lists engine voices and filters by language prefix", async () => {
    const all = await app.inject({ method: "GET", url: "/v1/voices" });
    expect(all.statusCode).toBe(200);
    expect(all.json().voices).toHaveLength(3);
    expect(all.json().voices[0]).toEqual({
      voice_id: "af_heart",
      engine_id: "kokoro-82m",
      name: "Heart",
      language: "en-US",
      gender: "female",
      category: "premade",
    });
    const en = await app.inject({ method: "GET", url: "/v1/voices?language=en" });
    expect(en.json().voices.map((v: { voice_id: string }) => v.voice_id)).toEqual([
      "af_heart",
      "bm_george",
    ]);
    const hi = await app.inject({ method: "GET", url: "/v1/voices?language=hi" });
    expect(hi.json().voices).toHaveLength(1);
  });
});

describe("POST /v1/audio/speech", () => {
  it("streams audio and maps OpenAI aliases to the default engine and voices", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy", response_format: "wav", speed: 1.2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/wav");
    expect(res.body).toBe("RIFFfake-audio");
    expect(inference.synthCalls[0]).toEqual({
      text: "Hi",
      voiceId: "af_alloy",
      format: "wav",
      settings: { speed: 1.2 },
      textNormalization: "auto",
    });
  });

  it("forwards apply_text_normalization", async () => {
    await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "$5", voice: "alloy", apply_text_normalization: "off" },
    });
    expect(inference.synthCalls[0]).toMatchObject({ textNormalization: "off" });
  });

  it("forwards effects and rejects unknown ones", async () => {
    const effects = { filter: "telephone", space: "hall", distance: 0.3 };
    const ok = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy", effects },
    });
    expect(ok.statusCode).toBe(200);
    expect(inference.synthCalls[0]).toMatchObject({ effects });
    const bad = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy", effects: { echo: 1 } },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("passes native engine ids and voices through untouched", async () => {
    await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "kokoro-82m", input: "Hi", voice: "alloy" },
    });
    expect(inference.synthCalls[0]).toMatchObject({
      engineId: "kokoro-82m",
      voiceId: "alloy",
      format: "mp3",
    });
  });

  it("validates the body", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "x" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().title).toBe("Request validation failed");
  });

  it.each(["aac", "m4a", "ulaw"])("forwards %s to the worker", async (format) => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy", response_format: format },
    });
    expect(res.statusCode).toBe(200);
    expect(inference.synthCalls[0]).toMatchObject({ format });
  });

  it("rejects unknown formats", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy", response_format: "wma" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("maps worker errors to HTTP statuses", async () => {
    inference.failWith = invalidArgument("unknown kokoro voice 'zz'");
    const bad = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "zz" },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().detail).toContain("unknown kokoro voice");

    inference.failWith = unavailable("connect ECONNREFUSED");
    const down = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      payload: { model: "tts-1", input: "Hi", voice: "alloy" },
    });
    expect(down.statusCode).toBe(503);
  });
});

describe("POST /v1/audio/speech/with-timestamps", () => {
  it("returns base64 audio with character and word timings", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech/with-timestamps",
      payload: { model: "tts-1", input: "Hi there", voice: "alloy", response_format: "wav" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Buffer.from(body.audio_base64, "base64").toString()).toBe("RIFFfake-audio");
    expect(body).toMatchObject({
      content_type: "audio/wav",
      sample_rate: 24000,
      duration_s: 0.5,
      timing_source: "engine",
      words: [
        { text: "Hi", start: 0, end: 0.25 },
        { text: "there", start: 0.25, end: 0.5 },
      ],
    });
    const a = body.alignment;
    expect(a.characters.join("")).toBe("Hi there");
    expect(a.character_start_times_seconds).toHaveLength(8);
    expect(a.character_start_times_seconds[0]).toBe(0);
    expect(a.character_end_times_seconds.at(-1)).toBe(0.5);
    for (let i = 1; i < 8; i++)
      expect(a.character_start_times_seconds[i]).toBeGreaterThanOrEqual(
        a.character_start_times_seconds[i - 1],
      );
    expect(body.normalized_alignment.characters.join("")).toBe("Hi there");
  });
});

describe("POST /v1/audio/transcriptions", () => {
  const audio = Buffer.from("RIFF....fake");

  describe("audio redaction", () => {
    it("masks detected entities at their word times", async () => {
      inference.transcript = {
        text: "Call 98765 43210 now.",
        language: "en",
        duration: 3,
        words: [
          { word: "Call", start: 0, end: 0.3, confidence: 1 },
          { word: " 98765", start: 0.4, end: 1.0, confidence: 1 },
          { word: " 43210", start: 1.0, end: 1.7, confidence: 1 },
          { word: " now.", start: 1.8, end: 2.1, confidence: 1 },
        ],
      };
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/redact",
        ...multipart({ response_format: "wav", mode: "silence" }, audio),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-type"]).toBe("audio/wav");
      expect(res.headers["x-swar-redactions"]).toBe("1");
      expect(res.headers["x-swar-redacted-types"]).toBe("phone");
      expect(res.body).toBe("MASKED:wav");
      expect(inference.maskCalls.at(-1)).toMatchObject({
        spans: [{ start: 0.4, end: 1.7 }],
        format: "wav",
        mode: "silence",
      });
      expect(inference.transcribeCalls.at(-1)).toMatchObject({ wordTimestamps: true });
    });

    it("bleeps names found by the model", async () => {
      inference.transcript = {
        text: "This is Asha Rao speaking.",
        language: "en",
        duration: 3,
        words: [
          { word: "This", start: 0, end: 0.3, confidence: 1 },
          { word: " is", start: 0.3, end: 0.5, confidence: 1 },
          { word: " Asha", start: 0.5, end: 0.9, confidence: 1 },
          { word: " Rao", start: 0.9, end: 1.3, confidence: 1 },
          { word: " speaking.", start: 1.3, end: 2.0, confidence: 1 },
        ],
      };
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/redact",
        ...multipart({ entity_detection: "person" }, audio),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["x-swar-redacted-types"]).toBe("person");
      expect(inference.maskCalls.at(-1)).toMatchObject({ spans: [{ start: 0.5, end: 1.3 }] });
    });

    it("validates format and mode", async () => {
      for (const fields of [{ response_format: "srt" }, { mode: "scramble" }]) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/audio/redact",
          ...multipart(fields, audio),
        });
        expect(res.statusCode).toBe(400);
      }
    });
  });

  describe("watermark detection", () => {
    it("reports whether the audio carries the watermark", async () => {
      const marked = await app.inject({
        method: "POST",
        url: "/v1/detect",
        ...multipart({}, Buffer.from("WM-audio")),
      });
      expect(marked.statusCode, marked.body).toBe(200);
      expect(marked.json()).toEqual({
        available: true,
        watermarked: true,
        probability: 0.97,
        message: "5357",
        own_message: true,
        duration: 2.5,
      });
      const plain = await app.inject({
        method: "POST",
        url: "/v1/detect",
        ...multipart({}, Buffer.from("RIFFplain")),
      });
      expect(plain.json()).toMatchObject({ watermarked: false, message: "", own_message: false });
    });

    it("rejects missing or empty files and maps worker errors", async () => {
      const bad = await app.inject({
        method: "POST",
        url: "/v1/detect",
        headers: { "content-type": "application/json" },
        payload: "{}",
      });
      expect(bad.statusCode).toBe(400);
      const empty = await app.inject({
        method: "POST",
        url: "/v1/detect",
        ...multipart({}, Buffer.alloc(0)),
      });
      expect(empty.statusCode).toBe(400);
      inference.failWith = invalidArgument("could not decode audio");
      const res = await app.inject({
        method: "POST",
        url: "/v1/detect",
        ...multipart({}, Buffer.from("not audio")),
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("voice isolation", () => {
    const audio = Buffer.from("RIFFnoisy");

    it("returns the denoised audio with the engine and duration", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/isolation",
        ...multipart({ response_format: "wav", attenuation_limit_db: "12" }, audio),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-type"]).toBe("audio/wav");
      expect(res.headers["x-swar-engine"]).toBe("sherpa-denoise");
      expect(res.headers["x-swar-duration"]).toBe("3.200");
      expect(res.body).toBe("CLEAN:wav");
      expect(inference.denoiseCalls.at(-1)).toMatchObject({
        format: "wav",
        settings: { attenuation_limit_db: 12 },
      });
    });

    it("defaults to mp3 and the default engine", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/isolation",
        ...multipart({}, audio),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-type"]).toBe("audio/mpeg");
      const call = inference.denoiseCalls.at(-1);
      expect(call?.format).toBe("mp3");
      expect(call?.engineId).toBeUndefined();
      expect(call?.settings).toBeUndefined();
    });

    it("validates the file, format and limit", async () => {
      for (const [fields, file] of [
        [{ response_format: "srt" }, audio],
        [{ attenuation_limit_db: "99" }, audio],
        [{ attenuation_limit_db: "loud" }, audio],
        [{}, undefined],
      ] as const) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/audio/isolation",
          ...multipart(fields, file),
        });
        expect(res.statusCode, JSON.stringify(fields)).toBe(400);
      }
      expect(inference.denoiseCalls).toHaveLength(0);
    });

    it("maps worker errors", async () => {
      inference.failWith = invalidArgument("could not decode audio");
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/isolation",
        ...multipart({}, audio),
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("diarization", () => {
    const dialogue = () => {
      inference.transcript = {
        text: "Hi there. Hello, how are you?",
        language: "en",
        duration: 3,
        speakers: 2,
        words: [
          { word: "Hi", start: 0, end: 0.3, confidence: 1, speaker: "speaker_0" },
          { word: " there.", start: 0.3, end: 0.7, confidence: 1, speaker: "speaker_0" },
          { word: " Hello,", start: 1.0, end: 1.4, confidence: 1, speaker: "speaker_1" },
          { word: " how", start: 1.4, end: 1.6, confidence: 1, speaker: "speaker_1" },
          { word: " are", start: 1.6, end: 1.8, confidence: 1, speaker: "speaker_1" },
          { word: " you?", start: 1.8, end: 2.1, confidence: 1, speaker: "speaker_1" },
        ],
      };
    };

    it("labels words and segments and breaks at speaker changes", async () => {
      dialogue();
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...multipart(
          { diarize: "true", num_speakers: "2", response_format: "verbose_json" },
          audio,
        ),
      });
      expect(res.statusCode).toBe(200);
      const call = inference.transcribeCalls.at(-1);
      expect(call).toMatchObject({ diarize: true, numSpeakers: 2, wordTimestamps: true });
      const body = res.json();
      expect(body.speakers).toBe(2);
      expect(body.words[2]).toEqual({
        word: " Hello,",
        start: 1.0,
        end: 1.4,
        speaker: "speaker_1",
      });
      expect(
        body.segments.map((s: { speaker: string; text: string }) => [s.speaker, s.text]),
      ).toEqual([
        ["speaker_0", "Hi there."],
        ["speaker_1", "Hello, how are you?"],
      ]);
    });

    it("marks speakers in text, srt and vtt", async () => {
      dialogue();
      const send = (response_format: string) =>
        app.inject({
          method: "POST",
          url: "/v1/audio/transcriptions",
          ...multipart({ diarize: "true", response_format }, audio),
        });
      expect((await send("text")).body).toBe(
        "speaker_0: Hi there.\nspeaker_1: Hello, how are you?",
      );
      expect((await send("srt")).body).toContain("speaker_1: Hello, how are you?");
      expect((await send("vtt")).body).toContain("<v speaker_0>Hi there.");
      expect((await send("json")).json()).toEqual({
        text: "Hi there. Hello, how are you?",
        speakers: 2,
      });
    });

    it("tags sound events inline and in JSON", async () => {
      dialogue();
      if (inference.transcript) {
        inference.transcript.events = [
          { type: "laughter", start: 0.75, end: 0.95, confidence: 0.8 },
        ];
      }
      const send = (fields: Record<string, string>) =>
        app.inject({
          method: "POST",
          url: "/v1/audio/transcriptions",
          ...multipart({ tag_audio_events: "true", ...fields }, audio),
        });
      const json = (await send({ response_format: "verbose_json" })).json();
      expect(json.audio_events).toEqual([{ type: "laughter", start: 0.75, end: 0.95 }]);
      expect(inference.transcribeCalls.at(-1)).toMatchObject({ audioEvents: true });
      expect((await send({ response_format: "text" })).body).toBe(
        "Hi there. (laughter) Hello, how are you?",
      );
      expect((await send({ response_format: "text", diarize: "true" })).body).toBe(
        "speaker_0: Hi there.\n(laughter)\nspeaker_1: Hello, how are you?",
      );
      expect((await send({ response_format: "srt" })).body).toContain("(laughter)");
    });

    it("validates num_speakers", async () => {
      for (const fields of [{ diarize: "true", num_speakers: "0" }, { num_speakers: "2" }]) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/audio/transcriptions",
          ...multipart(fields, audio),
        });
        expect(res.statusCode).toBe(400);
      }
    });
  });

  describe("entities", () => {
    const pii = () => {
      inference.transcript = {
        text: "Mail me at ravi@example.com or call 98765 43210.",
        language: "en",
        duration: 4,
        words: [
          { word: "Mail", start: 0, end: 0.3, confidence: 1 },
          { word: " me", start: 0.3, end: 0.5, confidence: 1 },
          { word: " at", start: 0.5, end: 0.7, confidence: 1 },
          { word: " ravi@example.com", start: 0.7, end: 1.8, confidence: 1 },
          { word: " or", start: 1.8, end: 2.0, confidence: 1 },
          { word: " call", start: 2.0, end: 2.3, confidence: 1 },
          { word: " 98765", start: 2.3, end: 2.9, confidence: 1 },
          { word: " 43210.", start: 2.9, end: 3.6, confidence: 1 },
        ],
      };
    };

    it("detects entities with times", async () => {
      pii();
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...multipart({ entity_detection: "all" }, audio),
      });
      expect(res.json().entities).toEqual([
        {
          type: "email",
          text: "ravi@example.com",
          start_char: 11,
          end_char: 27,
          start: 0.7,
          end: 1.8,
        },
        { type: "phone", text: "98765 43210", start_char: 36, end_char: 47, start: 2.3, end: 3.6 },
      ]);
    });

    it("redacts text, words and subtitles", async () => {
      pii();
      const json = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...multipart(
          { redact: "true", entity_detection: "phone", response_format: "verbose_json" },
          audio,
        ),
      });
      const body = json.json();
      expect(body.text).toBe("Mail me at ravi@example.com or call [PHONE].");
      expect(body.words.at(-1)).toEqual({ word: " [PHONE]", start: 2.3, end: 3.6 });
      expect(body.entities).toEqual([{ type: "phone", text: "[PHONE]", start: 2.3, end: 3.6 }]);
      const srt = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...multipart({ redact: "true", response_format: "srt" }, audio),
      });
      expect(srt.body).toContain("[EMAIL]");
      expect(srt.body).not.toContain("98765");
    });

    it("rejects unknown entity types", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        ...multipart({ entity_detection: "ssn" }, audio),
      });
      expect(res.statusCode).toBe(400);
    });
  });

  it("returns json by default", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ model: "whisper-1" }, audio),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ text: "Hello world. Second sentence." });
    expect(inference.transcribeCalls[0]).toMatchObject({ wordTimestamps: false, hotwords: [] });
    expect(inference.transcribeCalls[0]?.engineId).toBeUndefined();
  });

  it("produces SRT with cues split at long pauses", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart(
        { response_format: "srt", language: "en", "keyterms[]": ["Swar", "Kokoro"] },
        audio,
      ),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(
      "1\n00:00:00,100 --> 00:00:00,900\nHello world.\n\n2\n00:00:02,000 --> 00:00:03,000\nSecond sentence.\n",
    );
    expect(inference.transcribeCalls[0]).toMatchObject({
      language: "en",
      hotwords: ["Swar", "Kokoro"],
      wordTimestamps: true,
    });
  });

  it("produces WebVTT and verbose_json", async () => {
    const vtt = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ response_format: "vtt" }, audio),
    });
    expect(vtt.body.startsWith("WEBVTT\n\n00:00:00.100 --> 00:00:00.900\nHello world.")).toBe(true);
    const verbose = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ response_format: "verbose_json" }, audio),
    });
    expect(verbose.json()).toMatchObject({
      language: "en",
      duration: 3.2,
      segments: [{ id: 0 }, { id: 1 }],
    });
    expect(verbose.json().words).toHaveLength(4);
  });

  it("rejects missing file and unknown formats", async () => {
    const noFile = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ model: "whisper-1" }),
    });
    expect(noFile.statusCode).toBe(400);
    const badFormat = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ response_format: "docx" }, audio),
    });
    expect(badFormat.statusCode).toBe(400);
  });
});

describe("POST /v1/audio/translations", () => {
  it("asks the worker to translate and ignores language", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/translations",
      ...multipart(
        { model: "whisper-1", language: "hi", response_format: "verbose_json" },
        Buffer.from("RIFF"),
      ),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().task).toBe("translate");
    const call = inference.transcribeCalls[0];
    expect(call?.task).toBe("translate");
    expect(call?.language).toBeUndefined();
    expect(call?.engineId).toBeUndefined();
  });

  it("transcriptions do not send a task", async () => {
    await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...multipart({ language: "hi" }, Buffer.from("RIFF")),
    });
    expect(inference.transcribeCalls[0]).toMatchObject({ language: "hi" });
    expect(inference.transcribeCalls[0]?.task).toBeUndefined();
  });
});

describe("POST /v1/text/entities", () => {
  it("detects and redacts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/text/entities",
      payload: { text: "PAN ABCPE1234F, mail a@b.io", redact: true, types: ["pan"] },
    });
    expect(res.json()).toEqual({
      entities: [{ type: "pan", text: "ABCPE1234F", start_char: 4, end_char: 14 }],
      redacted_text: "PAN [PAN], mail a@b.io",
      skipped: [],
    });
  });

  it("finds names and addresses with the worker's model", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/text/entities",
      payload: { text: "Asha Rao, 12 MG Road, Bengaluru. Call 98765 43210", redact: true },
    });
    expect(res.json().redacted_text).toBe("[PERSON], [ADDRESS]. Call [PHONE]");
    expect(res.json().skipped).toEqual([]);
  });

  it("skips names without the model, unless they were asked for", async () => {
    inference.nerAvailable = false;
    try {
      const loose = await app.inject({
        method: "POST",
        url: "/v1/text/entities",
        payload: { text: "Asha Rao called" },
      });
      expect(loose.json()).toMatchObject({ entities: [], skipped: ["person", "address"] });
      const strict = await app.inject({
        method: "POST",
        url: "/v1/text/entities",
        payload: { text: "Asha Rao called", types: ["person"] },
      });
      expect(strict.statusCode).toBe(422);
      expect(strict.json().detail).toMatch(/entity model/);
    } finally {
      inference.nerAvailable = true;
    }
  });
});

describe("POST /v1/forced-alignment", () => {
  it("aligns text to the transcript's word timings", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/forced-alignment",
      ...multipart({ text: "Hello world. Second sentence.", language: "en" }, Buffer.from("RIFF")),
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.words.map((w: { text: string; start: number }) => [w.text, w.start])).toEqual([
      ["Hello", 0.1],
      ["world.", 0.45],
      ["Second", 2.0],
      ["sentence.", 2.45],
    ]);
    expect(body.loss).toBe(0);
    expect(body.characters).toHaveLength("Hello world. Second sentence.".length);
    expect(inference.transcribeCalls[0]).toMatchObject({
      wordTimestamps: true,
      language: "en",
      prompt: "Hello world. Second sentence.",
    });
  });

  it("requires text", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/forced-alignment",
      ...multipart({}, Buffer.from("RIFF")),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().detail).toContain("text");
  });
});

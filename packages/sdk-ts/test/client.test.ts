// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Swar, SwarError, verifyWebhook, WebhookVerificationError } from "../src/index.js";

interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: BodyInit | null | undefined;
}

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Swar client", () => {
  it("sends the key and JSON, and exposes speech metadata and audio", async () => {
    const { impl, calls } = fakeFetch(
      () =>
        new Response("RIFFaudio", {
          headers: {
            "content-type": "audio/wav",
            "x-swar-sample-rate": "24000",
            "x-swar-history-item-id": "item-1",
          },
        }),
    );
    const swar = new Swar({
      apiKey: "swar_sk_test",
      baseUrl: "https://swar.example.com/",
      fetch: impl,
    });
    const speech = await swar.speech.create({
      model: "tts-1",
      voice: "af_heart",
      input: "Hello",
      response_format: "wav",
    });
    expect(speech.contentType).toBe("audio/wav");
    expect(speech.sampleRate).toBe(24_000);
    expect(speech.historyItemId).toBe("item-1");
    expect(new TextDecoder().decode(await speech.bytes())).toBe("RIFFaudio");

    const [call] = calls;
    expect(call?.url.toString()).toBe("https://swar.example.com/v1/audio/speech");
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("authorization")).toBe("Bearer swar_sk_test");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(call?.body))).toMatchObject({
      voice: "af_heart",
      response_format: "wav",
    });
  });

  it("streams speech chunks", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1, 2]));
        c.enqueue(new Uint8Array([3]));
        c.close();
      },
    });
    const { impl } = fakeFetch(() => new Response(body));
    const swar = new Swar({ fetch: impl });
    const speech = await swar.speech.create({ model: "tts-1", voice: "af_heart", input: "Hi" });
    const chunks: number[][] = [];
    for await (const chunk of speech.stream()) chunks.push([...chunk]);
    expect(chunks).toEqual([[1, 2], [3]]);
  });

  it("uploads transcriptions as multipart with the file last", async () => {
    const { impl, calls } = fakeFetch(() => json({ text: "hello" }));
    const swar = new Swar({ fetch: impl });
    const result = await swar.transcriptions.create({
      file: new Uint8Array([82, 73, 70, 70]),
      filename: "a.wav",
      language: "en",
      keyterms: ["Swar", "OpenSwar"],
    });
    expect(result).toEqual({ text: "hello" });
    const form = calls[0]?.body as FormData;
    expect([...form.keys()]).toEqual([
      "model",
      "response_format",
      "language",
      "keyterms[]",
      "keyterms[]",
      "file",
    ]);
    expect(form.get("response_format")).toBe("json");
    expect(form.getAll("keyterms[]")).toEqual(["Swar", "OpenSwar"]);
    expect((form.get("file") as File).name).toBe("a.wav");
  });

  it("sends entity detection and redaction", async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ text: "call [PHONE]", entities: [] }));
    const swar = new Swar({ fetch: impl });
    await swar.transcriptions.create({
      file: new Blob(["x"]),
      entityDetection: ["phone", "email"],
      redact: true,
    });
    const form = calls[0]?.body as FormData;
    expect(form.get("entity_detection")).toBe("phone,email");
    expect(form.get("redact")).toBe("true");
  });

  it("asks for speaker labels", async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ text: "hi", speakers: 2 }));
    const swar = new Swar({ fetch: impl });
    await swar.transcriptions.create({ file: new Blob(["x"]), diarize: true, numSpeakers: 2 });
    const form = calls[0]?.body as FormData;
    expect(form.get("diarize")).toBe("true");
    expect(form.get("num_speakers")).toBe("2");
    await swar.transcriptions.create({ file: new Blob(["x"]), tagAudioEvents: true });
    const second = calls[1]?.body as FormData;
    expect(second.get("tag_audio_events")).toBe("true");
  });

  it("aligns a transcript", async () => {
    const aligned = { words: [], characters: [], loss: 0 };
    const { impl, calls } = fakeFetch(() => Response.json(aligned));
    const swar = new Swar({ fetch: impl });
    expect(
      await swar.alignment.create({ file: new Blob(["x"]), text: "hi", language: "en" }),
    ).toEqual(aligned);
    expect(calls[0]?.url.pathname).toBe("/v1/forced-alignment");
    const form = calls[0]?.body as FormData;
    expect([...form.keys()]).toEqual(["text", "language", "file"]);
  });

  it("requests speech with timestamps", async () => {
    const { impl, calls } = fakeFetch(() =>
      Response.json({ audio_base64: "UklGRg==", timing_source: "engine" }),
    );
    const swar = new Swar({ fetch: impl });
    const out = await swar.speech.withTimestamps({
      model: "tts-1",
      voice: "af_heart",
      input: "Hi",
    });
    expect(out.timing_source).toBe("engine");
    expect(calls[0]?.url.pathname).toBe("/v1/audio/speech/with-timestamps");
  });

  it("redacts audio", async () => {
    const { impl, calls } = fakeFetch(
      () =>
        new Response("ID3", {
          headers: { "content-type": "audio/mpeg", "x-swar-redactions": "2" },
        }),
    );
    const out = await new Swar({ fetch: impl }).redactAudio({
      file: new Blob(["x"]),
      entityDetection: ["phone"],
      mode: "silence",
    });
    expect(out.response.headers.get("x-swar-redactions")).toBe("2");
    const form = calls[0]?.body as FormData;
    expect(calls[0]?.url.pathname).toBe("/v1/audio/redact");
    expect(form.get("entity_detection")).toBe("phone");
    expect(form.get("mode")).toBe("silence");
    expect(form.get("response_format")).toBe("mp3");
  });

  it("isolates voices", async () => {
    const { impl, calls } = fakeFetch(
      () => new Response("CLEAN", { headers: { "content-type": "audio/wav" } }),
    );
    const out = await new Swar({ fetch: impl }).isolateAudio({
      file: new Blob(["x"]),
      attenuationLimitDb: 12,
      responseFormat: "wav",
    });
    expect(out.contentType).toBe("audio/wav");
    const form = calls[0]?.body as FormData;
    expect(calls[0]?.url.pathname).toBe("/v1/audio/isolation");
    expect(form.get("attenuation_limit_db")).toBe("12");
    expect(form.get("response_format")).toBe("wav");
    expect(form.get("model")).toBeNull();
  });

  it("detects the watermark", async () => {
    const found = {
      available: true,
      watermarked: true,
      probability: 0.98,
      message: "5357",
      own_message: true,
      duration: 4.2,
    };
    const { impl, calls } = fakeFetch(() => json(found));
    const out = await new Swar({ fetch: impl }).detect({
      file: new Blob(["x"]),
      filename: "a.wav",
    });
    expect(out).toEqual(found);
    expect(calls[0]?.url.pathname).toBe("/v1/detect");
    const form = calls[0]?.body as FormData;
    expect(form.get("file")).toBeInstanceOf(Blob);
  });

  it("pages through and exports the audit log", async () => {
    const event = { id: "e1", action: "api_key.created" };
    const { impl, calls } = fakeFetch(({ url }) =>
      url.pathname.endsWith("/export")
        ? new Response('{"id":"e1"}\n', { headers: { "content-type": "application/x-ndjson" } })
        : json({ data: [event], next_cursor: url.searchParams.get("cursor") ? null : "c2" }),
    );
    const swar = new Swar({ fetch: impl });
    const seen = [];
    for await (const e of swar.auditLog.iterate({ action: "api_key.created" })) seen.push(e);
    expect(seen).toHaveLength(2);
    expect(calls[0]?.url.searchParams.get("action")).toBe("api_key.created");
    expect(calls[1]?.url.searchParams.get("cursor")).toBe("c2");
    expect(await swar.auditLog.export({ format: "csv" })).toBe('{"id":"e1"}\n');
    expect(calls[2]?.url.pathname).toBe("/v1/audit-log/export");
    expect(calls[2]?.url.searchParams.get("format")).toBe("csv");
  });

  it("mints single-use tokens", async () => {
    const minted = {
      token: "swar_st_x",
      type: "speech_stream",
      expires_at: "2026-01-01T00:00:00Z",
    };
    const { impl, calls } = fakeFetch(() => json(minted, 201));
    const out = await new Swar({ fetch: impl }).singleUseToken("speech_stream", { ttlSeconds: 60 });
    expect(out).toEqual(minted);
    expect(calls[0]?.url.pathname).toBe("/v1/single-use-tokens");
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ type: "speech_stream", ttl_seconds: 60 });
  });

  it("reads limits", async () => {
    const limits = { requests_per_minute: 600, concurrency: 8, quotas: {} };
    const { impl, calls } = fakeFetch(() => Response.json(limits));
    expect(await new Swar({ fetch: impl }).limits()).toEqual(limits);
    expect(calls[0]?.url.pathname).toBe("/v1/limits");
  });

  it("translates speech", async () => {
    const { impl, calls } = fakeFetch(() => Response.json({ text: "Hello" }));
    const swar = new Swar({ fetch: impl });
    expect((await swar.translations.create({ file: new Blob(["x"]) })).text).toBe("Hello");
    expect(calls[0]?.url.pathname).toBe("/v1/audio/translations");
  });

  it("returns subtitles as text", async () => {
    const { impl, calls } = fakeFetch(() => new Response("WEBVTT\n"));
    const swar = new Swar({ fetch: impl });
    expect(await swar.transcriptions.text({ file: new Blob(["x"]) }, "vtt")).toBe("WEBVTT\n");
    const form = calls[0]?.body as FormData;
    expect(form.get("response_format")).toBe("vtt");
  });

  it("drops empty query values and paginates", async () => {
    const pages: Record<string, unknown> = {
      "": { data: [{ id: "a" }, { id: "b" }], next_cursor: "c1" },
      c1: { data: [{ id: "c" }], next_cursor: null },
    };
    const { impl, calls } = fakeFetch((call) =>
      json(pages[call.url.searchParams.get("cursor") ?? ""]),
    );
    const swar = new Swar({ fetch: impl });
    const ids: string[] = [];
    for await (const item of swar.history.iterate({ limit: 2 })) ids.push(item.id);
    expect(ids).toEqual(["a", "b", "c"]);
    expect(calls.map((c) => c.url.search)).toEqual(["?limit=2", "?limit=2&cursor=c1"]);
  });

  it("turns problem+json responses into SwarError", async () => {
    const { impl } = fakeFetch(() =>
      json(
        { type: "about:blank", title: "Bad Request", status: 400, detail: "unknown voice 'xx'" },
        400,
      ),
    );
    const swar = new Swar({ fetch: impl });
    const error = await swar.voices.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SwarError);
    expect(error).toMatchObject({
      status: 400,
      title: "Bad Request",
      detail: "unknown voice 'xx'",
    });
    expect((error as Error).message).toBe("Bad Request: unknown voice 'xx'");
  });

  it("reports network failures as status 0", async () => {
    const impl = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const error = await new Swar({ fetch: impl }).whoami().catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 0, title: "Network error" });
  });

  it("reads defaults from the environment", () => {
    process.env.SWAR_BASE_URL = "http://env.example:9000";
    process.env.SWAR_API_KEY = "swar_sk_env";
    try {
      const swar = new Swar();
      expect(swar.http.baseUrl).toBe("http://env.example:9000");
      expect(swar.http.apiKey).toBe("swar_sk_env");
      expect(swar.http.wsUrl(swar.http.baseUrl, "/v1/x")).toBe(
        "ws://env.example:9000/v1/x?api_key=swar_sk_env",
      );
    } finally {
      delete process.env.SWAR_BASE_URL;
      delete process.env.SWAR_API_KEY;
    }
  });
});

describe("verifyWebhook", () => {
  // Reference vector from the Standard Webhooks test suite.
  const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
  const body = '{"test": 2432232314}';
  const headers = {
    "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
    "webhook-timestamp": "1614265330",
    "webhook-signature": "v1,bogus v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  };
  const now = 1614265330 * 1000;

  it("accepts a valid signature and returns the event", async () => {
    await expect(verifyWebhook(secret, headers, body, { now })).resolves.toEqual({
      test: 2432232314,
    });
    await expect(verifyWebhook(secret, new Headers(headers), body, { now })).resolves.toBeTruthy();
  });

  it("refuses tampered, stale and unsigned messages", async () => {
    await expect(verifyWebhook(secret, headers, `${body} `, { now })).rejects.toThrow(
      WebhookVerificationError,
    );
    await expect(verifyWebhook(secret, headers, body, { now: now + 600_000 })).rejects.toThrow(
      /window/,
    );
    await expect(
      verifyWebhook(secret, { ...headers, "webhook-signature": undefined }, body, { now }),
    ).rejects.toThrow(/Missing webhook-signature/);
  });
});

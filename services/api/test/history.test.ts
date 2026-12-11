// SPDX-License-Identifier: AGPL-3.0-or-later
// Generation history against a real Postgres and a filesystem blob store.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import { createTestDatabase, type TestDatabase } from "./db-helpers.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let testDb: TestDatabase;
let dataDir: string;
let store: FsBlobStore;

const config = (url: string) => ({
  ...loadConfig({
    SWAR_DATABASE_URL: url,
    SWAR_SIGNUP: "open",
    SWAR_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
    SWAR_PUBLIC_URL: "http://localhost:8080",
  }),
  logLevel: "silent" as const,
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  dataDir = await mkdtemp(join(tmpdir(), "swar-history-"));
  store = new FsBlobStore(dataDir);
  app = await buildApp(
    { ...config(testDb.url), uploadDir: join(dataDir, "uploads") },
    {
      inference: new FakeInference(),
      database: testDb.database,
      blobStore: store,
    },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await testDb.drop();
  await rm(dataDir, { recursive: true, force: true });
});

async function signUp(email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:8080" },
    payload: { email, password: "correct horse battery", name: "Tester" },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookies = res.headers["set-cookie"];
  const list = Array.isArray(cookies) ? cookies : [cookies ?? ""];
  return list.map((c) => c.split(";")[0]).join("; ");
}

async function speak(headers: Record<string, string>, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/audio/speech",
    headers,
    payload: {
      model: "tts-1",
      input: "Hello history",
      voice: "alloy",
      response_format: "wav",
      ...extra,
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res;
}

async function files(): Promise<string[]> {
  return (await readdir(dataDir, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile())
    .map((d) => d.name);
}

describe("generation history", () => {
  it("saves speech and serves, lists and deletes it", async () => {
    const cookie = await signUp("hist-a@example.com");
    const res = await speak({ cookie });
    expect(res.body).toBe("RIFFfake-audio");
    const id = res.headers["x-swar-history-item-id"] as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    const list = await app.inject({ method: "GET", url: "/v1/history", headers: { cookie } });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toMatchObject({
      next_cursor: null,
      data: [
        {
          id,
          kind: "tts",
          model: "tts-1",
          engine_id: null, // the alias defers to the worker's default engine
          voice_id: "af_alloy",
          text: "Hello history",
          format: "wav",
          content_type: "audio/wav",
          size_bytes: 14,
          sample_rate: 24_000,
          audio_url: `/v1/history/${id}/audio`,
        },
      ],
    });

    const audio = await app.inject({
      method: "GET",
      url: `/v1/history/${id}/audio`,
      headers: { cookie },
    });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers["content-type"]).toBe("audio/wav");
    expect(audio.headers["content-disposition"]).toBe(`inline; filename="swar-${id}.wav"`);
    expect(audio.body).toBe("RIFFfake-audio");

    const dl = await app.inject({
      method: "GET",
      url: `/v1/history/${id}/audio?download=1`,
      headers: { cookie },
    });
    expect(dl.headers["content-disposition"]).toMatch(/^attachment;/);

    expect(await files()).toContain(`${id}.wav`);
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/history/${id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    expect(await files()).not.toContain(`${id}.wav`);
    const gone = await app.inject({ method: "GET", url: `/v1/history/${id}`, headers: { cookie } });
    expect(gone.statusCode).toBe(404);
  });

  it("does not keep output when store is false", async () => {
    const cookie = await signUp("hist-b@example.com");
    const res = await speak({ cookie }, { store: false });
    expect(res.headers["x-swar-history-item-id"]).toBeUndefined();
    const list = await app.inject({ method: "GET", url: "/v1/history", headers: { cookie } });
    expect(list.json().data).toEqual([]);
  });

  it("paginates newest first with an opaque cursor", async () => {
    const cookie = await signUp("hist-c@example.com");
    const ids: string[] = [];
    for (const input of ["one", "two", "three"]) {
      ids.push((await speak({ cookie }, { input })).headers["x-swar-history-item-id"] as string);
    }
    const first = await app.inject({
      method: "GET",
      url: "/v1/history?limit=2",
      headers: { cookie },
    });
    const page1 = first.json() as { data: { id: string }[]; next_cursor: string };
    expect(page1.data.map((d) => d.id)).toEqual([ids[2], ids[1]]);
    expect(page1.next_cursor).toBeTruthy();
    const second = await app.inject({
      method: "GET",
      url: `/v1/history?limit=2&cursor=${page1.next_cursor}`,
      headers: { cookie },
    });
    expect(second.json()).toMatchObject({ data: [{ id: ids[0] }], next_cursor: null });

    const bad = await app.inject({
      method: "GET",
      url: "/v1/history?cursor=bm9wZQ",
      headers: { cookie },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("never serves an upload as anything but audio or video", async () => {
    const cookie = await signUp("hist-xss@example.com");
    const html = "RIFF<html><script>alert(document.cookie)</script></html>";
    const served = async (id: string) => {
      const media = await app.inject({ url: `/v1/history/${id}/audio`, headers: { cookie } });
      expect(media.statusCode).toBe(200);
      expect(media.headers["content-type"]).toBe("application/octet-stream");
      expect(String(media.headers["content-disposition"])).toMatch(/^attachment;/);
      expect(media.headers["x-content-type-options"]).toBe("nosniff");
      expect(media.headers["content-security-policy"]).toBe("sandbox");
    };

    // A multipart upload declaring text/html.
    const boundary = "----swarxss";
    const multipart = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n` +
          `Content-Type: text/html\r\n\r\n${html}\r\n--${boundary}--\r\n`,
      ),
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    });
    expect(multipart.statusCode, multipart.body).toBe(200);
    const fromMultipart = multipart.headers["x-swar-history-item-id"] as string;
    await served(fromMultipart);
    const item = await app.inject({ url: `/v1/history/${fromMultipart}`, headers: { cookie } });
    expect(item.json().content_type).toBe("application/octet-stream");

    // A resumable (tus) upload whose metadata declares image/svg+xml.
    const tus = { cookie, "tus-resumable": "1.0.0" };
    const meta = (k: string, v: string) => `${k} ${Buffer.from(v).toString("base64")}`;
    const created = await app.inject({
      method: "POST",
      url: "/v1/uploads",
      headers: {
        ...tus,
        "upload-length": String(html.length),
        "upload-metadata": `${meta("filename", "a.wav")},${meta("filetype", "image/svg+xml")}`,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const location = String(created.headers.location);
    await app.inject({
      method: "PATCH",
      url: location,
      headers: {
        ...tus,
        "upload-offset": "0",
        "content-type": "application/offset+octet-stream",
      },
      payload: Buffer.from(html),
    });
    const fromTus = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="upload_id"\r\n\r\n` +
          `${location.split("/").pop()}\r\n--${boundary}--\r\n`,
      ),
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    });
    expect(fromTus.statusCode, fromTus.body).toBe(200);
    await served(fromTus.headers["x-swar-history-item-id"] as string);

    // A row stored before uploads' types were checked is served safely too.
    await testDb.database.db.execute(
      sql`update generation set mime_type = 'text/html' where id = ${fromMultipart}`,
    );
    await served(fromMultipart);
  });

  it("keeps workspaces apart", async () => {
    const owner = await signUp("hist-d@example.com");
    const stranger = await signUp("hist-e@example.com");
    const id = (await speak({ cookie: owner })).headers["x-swar-history-item-id"] as string;
    for (const [method, url] of [
      ["GET", `/v1/history/${id}`],
      ["GET", `/v1/history/${id}/audio`],
      ["DELETE", `/v1/history/${id}`],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie: stranger } });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    const list = await app.inject({
      method: "GET",
      url: "/v1/history",
      headers: { cookie: stranger },
    });
    expect(list.json().data).toEqual([]);
  });

  it("records key-made output for the workspace and enforces the history scope", async () => {
    const cookie = await signUp("hist-f@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/v1/api-keys",
      headers: { cookie },
      payload: { name: "audio only", scopes: ["audio"] },
    });
    const key = (created.json() as { secret: string }).secret;
    const id = (await speak({ authorization: `Bearer ${key}` })).headers[
      "x-swar-history-item-id"
    ] as string;
    expect(id).toBeTruthy();
    const denied = await app.inject({
      method: "GET",
      url: "/v1/history",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(denied.statusCode).toBe(403);
    const list = await app.inject({ method: "GET", url: "/v1/history", headers: { cookie } });
    expect(list.json().data.map((d: { id: string }) => d.id)).toEqual([id]);
  });
});

describe("history storage failures", () => {
  it("still returns the audio when saving fails", async () => {
    const failing = new FsBlobStore(dataDir);
    failing.put = async () => {
      throw new Error("disk full");
    };
    const other = await buildApp(config(testDb.url), {
      inference: new FakeInference(),
      database: testDb.database,
      blobStore: failing,
    });
    await other.ready();
    const res = await other.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: "http://localhost:8080" },
      payload: { email: "hist-g@example.com", password: "correct horse battery", name: "G" },
    });
    const cookie = (res.headers["set-cookie"] as string[]).map((c) => c.split(";")[0]).join("; ");
    const speech = await other.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { cookie },
      payload: { model: "tts-1", input: "Hi", voice: "alloy" },
    });
    expect(speech.statusCode).toBe(200);
    expect(speech.body).toBe("RIFFfake-audio");
    const list = await other.inject({ method: "GET", url: "/v1/history", headers: { cookie } });
    expect(list.json().data).toEqual([]);
    await other.close();
  });

  it("keeps transcripts with their media and saves edits", async () => {
    const cookie = await signUp("hist-stt@example.com");
    const upload = (fields: Record<string, string>) => {
      const boundary = "----swarhist";
      const parts = Object.entries(fields).map(([name, v]) =>
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${v}\r\n`,
        ),
      );
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Talk.MP3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
        ),
        Buffer.from("ID3fake-mp3"),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      );
      return app.inject({
        method: "POST",
        url: "/v1/audio/transcriptions",
        payload: Buffer.concat(parts),
        headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      });
    };

    const res = await upload({ response_format: "text", language: "en" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("Hello world. Second sentence.");
    const id = res.headers["x-swar-history-item-id"] as string;
    expect(id).toBeTruthy();

    const list = await app.inject({ url: "/v1/history?kind=stt", headers: { cookie } });
    expect(list.json().data.map((i: { id: string }) => i.id)).toEqual([id]);

    const item = await app.inject({ url: `/v1/history/${id}`, headers: { cookie } });
    const body = item.json();
    expect(body).toMatchObject({
      kind: "stt",
      format: "mp3",
      content_type: "audio/mpeg",
      settings: { filename: "Talk.MP3", language: "en" },
    });
    expect(body.transcript.segments.length).toBeGreaterThan(0);
    expect(body.transcript.words[0]).toMatchObject({ word: "Hello" });

    const media = await app.inject({ url: `/v1/history/${id}/audio`, headers: { cookie } });
    expect(media.body).toBe("ID3fake-mp3");

    const edited = await app.inject({
      method: "PATCH",
      url: `/v1/history/${id}`,
      headers: { cookie },
      payload: {
        transcript: {
          ...body.transcript,
          segments: [{ id: 0, start: 0, end: 1, text: "Hello there.", speaker: "Asha" }],
        },
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      text: "Hello there.",
      transcript: { text: "Hello there." },
    });

    const speech = await speak({ cookie });
    const tts = await app.inject({
      method: "PATCH",
      url: `/v1/history/${speech.headers["x-swar-history-item-id"]}`,
      headers: { cookie },
      payload: { transcript: { segments: [] } },
    });
    expect(tts.statusCode).toBe(409);

    for (const fields of [{ store: "false" }, { redact: "true" }]) {
      const skipped = await upload(fields);
      expect(skipped.headers["x-swar-history-item-id"]).toBeUndefined();
    }
  });
});

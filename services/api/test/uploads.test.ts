// SPDX-License-Identifier: AGPL-3.0-or-later
// Resumable uploads (tus 1.0) and transcription of a finished upload.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { DIRECT_UPLOAD_BYTES } from "../src/routes/audio.js";
import { encodeMetadata, parseMetadata, UploadStore } from "../src/uploads/store.js";
import { FakeInference } from "./fake-inference.js";

let app: FastifyInstance;
let inference: FakeInference;
let dir: string;
const TUS = { "tus-resumable": "1.0.0" };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "swar-uploads-"));
  inference = new FakeInference();
  app = await buildApp(
    {
      ...loadConfig({ SWAR_UPLOAD_DIR: dir, SWAR_RESUMABLE_MAX_MB: "64" }),
      logLevel: "silent",
    },
    { inference },
  );
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

async function create(length: number, metadata: Record<string, string> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/uploads",
    headers: {
      ...TUS,
      "upload-length": String(length),
      "upload-metadata": encodeMetadata(metadata),
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return String(res.headers.location);
}

const patch = (
  url: string,
  offset: number,
  body: Buffer,
  type = "application/offset+octet-stream",
) =>
  app.inject({
    method: "PATCH",
    url,
    headers: { ...TUS, "upload-offset": String(offset), "content-type": type },
    payload: body,
  });

function form(fields: Record<string, string>) {
  const b = "----swarup";
  const body = Object.entries(fields)
    .map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join("");
  return {
    payload: Buffer.from(`${body}--${b}--\r\n`),
    headers: { "content-type": `multipart/form-data; boundary=${b}` },
  };
}

describe("tus protocol", () => {
  it("advertises its capabilities", async () => {
    const res = await app.inject({ method: "OPTIONS", url: "/v1/uploads" });
    expect(res.statusCode).toBe(204);
    expect(res.headers["tus-version"]).toBe("1.0.0");
    expect(res.headers["tus-extension"]).toBe("creation,termination,expiration");
    expect(res.headers["tus-max-size"]).toBe(String(64 * 1024 * 1024));
  });

  it("uploads in pieces and resumes from the reported offset", async () => {
    const url = await create(10, { filename: "call.wav", filetype: "audio/wav" });
    expect(url).toMatch(/^\/v1\/uploads\/up_[a-f0-9]{32}$/);

    const first = await patch(url, 0, Buffer.from("hello"));
    expect(first.statusCode, first.body).toBe(204);
    expect(first.headers["upload-offset"]).toBe("5");

    // A client that lost track asks where to continue.
    const head = await app.inject({ method: "HEAD", url, headers: TUS });
    expect(head.statusCode).toBe(200);
    expect(head.headers).toMatchObject({ "upload-offset": "5", "upload-length": "10" });
    expect(parseMetadata(String(head.headers["upload-metadata"]))).toEqual({
      filename: "call.wav",
      filetype: "audio/wav",
    });

    expect((await patch(url, 0, Buffer.from("again"))).statusCode).toBe(409);
    expect((await patch(url, 5, Buffer.from("world"), "application/octet-stream")).statusCode).toBe(
      415,
    );
    expect((await patch(url, 5, Buffer.from("world"))).headers["upload-offset"]).toBe("10");

    const status = await app.inject({ url });
    expect(status.json()).toMatchObject({
      size: 10,
      offset: 10,
      complete: true,
      filename: "call.wav",
      content_type: "audio/wav",
    });

    expect((await patch(url, 10, Buffer.from("x"))).statusCode).toBe(413);
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(204);
    expect((await app.inject({ url })).statusCode).toBe(404);
  });

  it("rejects bad requests", async () => {
    const noVersion = await app.inject({
      method: "POST",
      url: "/v1/uploads",
      headers: { "upload-length": "5" },
    });
    expect(noVersion.statusCode).toBe(412);
    expect(noVersion.headers["tus-version"]).toBe("1.0.0");
    const noLength = await app.inject({ method: "POST", url: "/v1/uploads", headers: TUS });
    expect(noLength.statusCode).toBe(400);
    const tooBig = await app.inject({
      method: "POST",
      url: "/v1/uploads",
      headers: { ...TUS, "upload-length": String(65 * 1024 * 1024) },
    });
    expect(tooBig.statusCode).toBe(413);
    const unknown = await app.inject({ method: "HEAD", url: "/v1/uploads/up_nope", headers: TUS });
    expect(unknown.statusCode).toBe(404);
  });
});

describe("transcribing an upload", () => {
  it("sends a small upload to the worker as it is", async () => {
    const url = await create(9, { filename: "memo.wav" });
    await patch(url, 0, Buffer.from("RIFFaudio"));
    const id = url.split("/").pop() as string;
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ upload_id: id, model: "whisper-1" }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(inference.transcribeCalls.at(-1)?.audio.toString()).toBe("RIFFaudio");
    expect(inference.transcribeCalls.at(-1)?.timeoutMs).toBeUndefined();
  });

  it("compacts a large upload in the worker first, with a longer deadline", async () => {
    const size = DIRECT_UPLOAD_BYTES + 1024;
    const url = await create(size, { filename: "lecture.mp4" });
    // Two pieces, as a client resuming after a drop would send.
    const half = Math.floor(size / 2);
    await patch(url, 0, Buffer.alloc(half, 1));
    await patch(url, half, Buffer.alloc(size - half, 2));
    const id = url.split("/").pop() as string;
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ upload_id: id }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(inference.prepared.at(-1)?.length).toBe(size);
    const call = inference.transcribeCalls.at(-1);
    expect(call?.audio.toString()).toBe(`OGG:${size}`);
    expect(call?.timeoutMs).toBe(300_000 + 120 * 2_000);
  });

  it("refuses unfinished, unknown or doubled sources", async () => {
    const url = await create(10);
    await patch(url, 0, Buffer.from("abc"));
    const id = url.split("/").pop() as string;
    const unfinished = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ upload_id: id }),
    });
    expect(unfinished.statusCode).toBe(409);
    expect(unfinished.json().detail).toMatch(/not finished \(3 of 10 bytes\)/);
    const unknown = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ upload_id: "up_00000000000000000000000000000000" }),
    });
    expect(unknown.statusCode).toBe(404);
    const neither = await app.inject({
      method: "POST",
      url: "/v1/audio/transcriptions",
      ...form({ model: "whisper-1" }),
    });
    expect(neither.statusCode).toBe(400);
  });

  it("bleeps an upload, compacting a large one first", async () => {
    const small = await create(9, { filename: "call.wav" });
    await patch(small, 0, Buffer.from("RIFFcall!"));
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/redact",
      ...form({ upload_id: small.split("/").pop() as string, response_format: "wav" }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toBe("MASKED:wav");
    expect(inference.maskCalls.at(-1)?.audio.toString()).toBe("RIFFcall!");

    const size = DIRECT_UPLOAD_BYTES + 10;
    const big = await create(size, { filename: "meeting.mp4" });
    await patch(big, 0, Buffer.alloc(size, 7));
    const large = await app.inject({
      method: "POST",
      url: "/v1/audio/redact",
      ...form({ upload_id: big.split("/").pop() as string }),
    });
    expect(large.statusCode, large.body).toBe(200);
    expect(inference.maskCalls.at(-1)?.audio.toString()).toBe(`OGG:${size}`);
    expect(inference.transcribeCalls.at(-1)?.timeoutMs).toBe(300_000 + 120 * 2_000);
  });
});

describe("UploadStore", () => {
  it("keeps what arrived before a dropped connection", async () => {
    const store = new UploadStore(join(dir, "store-a"), 1000, 60_000);
    const u = await store.create("me", 100, {});
    const body = new Readable({ read() {} });
    const writing = store.append(u.id, "me", 0, body);
    body.push(Buffer.alloc(40, 7));
    await new Promise((r) => setTimeout(r, 20));
    body.destroy(new Error("aborted"));
    expect((await writing).offset).toBe(40);
    expect((await store.get(u.id, "me")).offset).toBe(40);
  });

  it("hides other owners' uploads and expires idle ones", async () => {
    const store = new UploadStore(join(dir, "store-b"), 1000, 60_000);
    const u = await store.create("me", 5, {});
    await expect(store.get(u.id, "someone-else")).rejects.toMatchObject({ statusCode: 404 });
    expect(await store.prune(Date.now() + 120_000)).toBe(1);
    expect(await readdir(join(dir, "store-b"))).toEqual([]);

    const short = new UploadStore(join(dir, "store-c"), 1000, -1);
    const old = await short.create("me", 5, {});
    await expect(short.get(old.id, "me")).rejects.toMatchObject({ statusCode: 410 });
  });
});

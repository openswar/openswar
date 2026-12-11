// SPDX-License-Identifier: AGPL-3.0-or-later
import { beforeEach, describe, expect, it } from "vitest";
import { encodeMetadata, fingerprint, idOf, uploadResumable } from "../src/lib/tus";

/** An in-memory tus server, with switches to drop requests. */
function server() {
  let data = new Uint8Array(0);
  let length = 0;
  const state = { failNextPatch: 0, created: 0, patches: 0 };
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    if (method === "POST") {
      state.created++;
      length = Number(headers.get("upload-length"));
      data = new Uint8Array(0);
      return new Response(null, { status: 201, headers: { location: "/v1/uploads/up_1" } });
    }
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "upload-offset": String(data.length) } });
    }
    if (method === "PATCH" && url.endsWith("up_1")) {
      state.patches++;
      const piece = new Uint8Array(await (init.body as Blob).arrayBuffer());
      if (state.failNextPatch > 0) {
        state.failNextPatch--;
        // Half the piece arrives, then the connection drops.
        const half = piece.slice(0, piece.length >> 1);
        data = new Uint8Array([...data, ...half]);
        throw new TypeError("network error");
      }
      if (Number(headers.get("upload-offset")) !== data.length) {
        return new Response(null, { status: 409 });
      }
      data = new Uint8Array([...data, ...piece]);
      return new Response(null, { status: 204, headers: { "upload-offset": String(data.length) } });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  return { fetcher, state, data: () => data, length: () => length };
}

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => memory.set(k, v),
      removeItem: (k: string) => memory.delete(k),
    },
  });
});

const bytes = (n: number) => new Uint8Array(Array.from({ length: n }, (_, i) => i % 251));
const fileOf = (content: Uint8Array) =>
  Object.assign(new Blob([content], { type: "video/mp4" }), { name: "talk.mp4", lastModified: 1 });

describe("uploadResumable", () => {
  it("sends the file in pieces and reports progress", async () => {
    const s = server();
    const content = bytes(25);
    const progress: number[] = [];
    const id = await uploadResumable(fileOf(content), {
      fetcher: s.fetcher,
      chunkBytes: 10,
      onProgress: (sent) => progress.push(sent),
    });
    expect(id).toBe("up_1");
    expect(s.data()).toEqual(content);
    expect(progress).toEqual([0, 10, 20, 25]);
    expect(memory.size).toBe(0); // done: nothing left to resume
  });

  it("recovers from a dropped connection by asking where to continue", async () => {
    const s = server();
    s.state.failNextPatch = 1;
    const content = bytes(30);
    await uploadResumable(fileOf(content), {
      fetcher: s.fetcher,
      chunkBytes: 10,
      retryDelaysMs: [0],
    });
    expect(s.data()).toEqual(content);
  });

  it("resumes an upload of the same file after a reload", async () => {
    const s = server();
    const content = bytes(30);
    const file = fileOf(content);
    s.state.failNextPatch = 1;
    await expect(
      uploadResumable(file, { fetcher: s.fetcher, chunkBytes: 10, retryDelaysMs: [] }),
    ).rejects.toThrow(/network/);
    expect(memory.get(fingerprint(file))).toBe("/v1/uploads/up_1");
    await uploadResumable(file, { fetcher: s.fetcher, chunkBytes: 10 });
    expect(s.state.created).toBe(1);
    expect(s.data()).toEqual(content);
  });

  it("encodes metadata as tus expects", () => {
    expect(encodeMetadata({ filename: "नमस्ते.wav" })).toBe(
      `filename ${Buffer.from("नमस्ते.wav").toString("base64")}`,
    );
    expect(idOf("/v1/uploads/up_9")).toBe("up_9");
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// A small tus 1.0 client for /v1/uploads: sends a file in pieces, retries a failed piece, and
// resumes an interrupted upload of the same file (even after a reload) from where it stopped.

export const CHUNK_BYTES = 8 * 1024 * 1024;
/** Files above this go through a resumable upload rather than one multipart request. */
export const RESUMABLE_FROM_BYTES = 25 * 1024 * 1024;
const TUS = { "Tus-Resumable": "1.0.0" };
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000];

export interface FileLike {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  slice(start: number, end: number): Blob;
}

/** Remembers where each file's upload lives, so a reload can resume it. */
export const fingerprint = (f: FileLike) => `swar-upload:${f.name}:${f.size}:${f.lastModified}`;

/** tus Upload-Metadata: "key base64(value),…" (values UTF-8). */
export function encodeMetadata(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([k, v]) => {
      const bytes = new TextEncoder().encode(v);
      let binary = "";
      for (const b of bytes) binary += String.fromCharCode(b);
      return `${k} ${btoa(binary)}`;
    })
    .join(",");
}

export const idOf = (url: string) => url.split("/").pop() ?? url;

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    });
  });

/**
 * Uploads `file` and resolves with its upload id. `onProgress` gets bytes sent so far.
 * `fetcher` is injectable for tests.
 */
export async function uploadResumable(
  file: FileLike,
  opts: {
    onProgress?: (sent: number, total: number) => void;
    signal?: AbortSignal;
    fetcher?: typeof fetch;
    chunkBytes?: number;
    retryDelaysMs?: readonly number[];
  } = {},
): Promise<string> {
  const http = opts.fetcher ?? fetch;
  const chunk = opts.chunkBytes ?? CHUNK_BYTES;
  const delays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
  const store = storage();
  const key = fingerprint(file);
  const signal = opts.signal;

  let url = store?.getItem(key) ?? null;
  let offset = 0;
  if (url) {
    const head = await http(url, { method: "HEAD", headers: TUS, ...(signal ? { signal } : {}) });
    if (head.ok) offset = Number(head.headers.get("upload-offset") ?? 0);
    else url = null; // expired or deleted: start again
  }
  if (!url) {
    const res = await http("/v1/uploads", {
      method: "POST",
      headers: {
        ...TUS,
        "Upload-Length": String(file.size),
        "Upload-Metadata": encodeMetadata({
          filename: file.name,
          filetype: file.type || "application/octet-stream",
        }),
      },
      ...(signal ? { signal } : {}),
    });
    if (res.status !== 201) throw new Error(await problem(res));
    url = res.headers.get("location");
    if (!url) throw new Error("The server did not say where to upload.");
    store?.setItem(key, url);
  }
  opts.onProgress?.(offset, file.size);

  let failures = 0;
  while (offset < file.size) {
    const piece = file.slice(offset, Math.min(offset + chunk, file.size));
    try {
      const res = await http(url, {
        method: "PATCH",
        headers: {
          ...TUS,
          "Upload-Offset": String(offset),
          "Content-Type": "application/offset+octet-stream",
        },
        body: piece,
        ...(signal ? { signal } : {}),
      });
      if (res.status === 409 || !res.ok) {
        // Out of step (another tab, a lost response): ask where the server is.
        if (res.status >= 500 || res.status === 409) throw new Retry(await problem(res));
        throw new Error(await problem(res));
      }
      offset = Number(res.headers.get("upload-offset") ?? offset + piece.size);
      failures = 0;
      opts.onProgress?.(offset, file.size);
    } catch (error) {
      if (signal?.aborted) throw error;
      const retryable = error instanceof Retry || error instanceof TypeError; // TypeError: network
      const delay = delays[failures];
      if (!retryable || delay === undefined) throw error;
      failures++;
      await sleep(delay, signal);
      const head = await http(url, { method: "HEAD", headers: TUS, ...(signal ? { signal } : {}) });
      if (!head.ok) throw new Error(await problem(head));
      offset = Number(head.headers.get("upload-offset") ?? offset);
    }
  }
  store?.removeItem(key);
  return idOf(url);
}

class Retry extends Error {}

async function problem(res: Response): Promise<string> {
  const body = await res.json().catch(() => ({}));
  return body.detail ?? body.title ?? `${res.status} ${res.statusText}`;
}

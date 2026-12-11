// SPDX-License-Identifier: AGPL-3.0-or-later
// Resumable uploads (B2.1): files sent in pieces, kept on disk until they are used or expire.
// Each upload is `<id>.bin` (the bytes so far) and `<id>.json` (who owns it, how big it will
// be, when it expires). The size of `<id>.bin` is the offset, so a crash mid-write loses
// nothing that was acknowledged. Every API replica must see the same directory.
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface UploadMeta {
  id: string;
  /** Principal that created it; only it can append, read or use it. */
  owner: string;
  length: number;
  /** tus Upload-Metadata, decoded (filename, filetype, ...). */
  metadata: Record<string, string>;
  createdAt: string;
  expiresAt: string;
}

export interface Upload extends UploadMeta {
  offset: number;
}

export class UploadError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const ID = /^up_[a-f0-9]{32}$/;

export class UploadStore {
  readonly dir: string;
  /** Uploads being appended to right now; a second PATCH on the same upload gets 409. */
  private readonly busy = new Set<string>();

  constructor(
    dir: string,
    readonly maxBytes: number,
    readonly ttlMs: number,
  ) {
    this.dir = resolve(dir);
  }

  private paths(id: string) {
    if (!ID.test(id)) throw new UploadError(404, "Upload not found.");
    return { bin: join(this.dir, `${id}.bin`), meta: join(this.dir, `${id}.json`) };
  }

  async create(owner: string, length: number, metadata: Record<string, string>): Promise<Upload> {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new UploadError(400, "Upload-Length must be a non-negative integer.");
    }
    if (length > this.maxBytes) {
      throw new UploadError(413, `Uploads are limited to ${this.maxBytes} bytes.`);
    }
    await mkdir(this.dir, { recursive: true });
    const now = Date.now();
    const meta: UploadMeta = {
      id: `up_${randomBytes(16).toString("hex")}`,
      owner,
      length,
      metadata,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    };
    const p = this.paths(meta.id);
    await writeFile(p.bin, "");
    await writeFile(p.meta, JSON.stringify(meta));
    return { ...meta, offset: 0 };
  }

  /** The upload, if it exists, has not expired and belongs to `owner`. */
  async get(id: string, owner: string): Promise<Upload> {
    const p = this.paths(id);
    let meta: UploadMeta;
    let size: number;
    try {
      meta = JSON.parse(await readFile(p.meta, "utf8")) as UploadMeta;
      size = (await stat(p.bin)).size;
    } catch {
      throw new UploadError(404, "Upload not found.");
    }
    // Someone else's upload is reported as missing, not forbidden, so ids cannot be probed.
    if (meta.owner !== owner) throw new UploadError(404, "Upload not found.");
    if (Date.parse(meta.expiresAt) < Date.now()) {
      await this.remove(id);
      throw new UploadError(410, "Upload has expired.");
    }
    return { ...meta, offset: size };
  }

  /**
   * Appends `body` at `offset`, which must be where the upload ends now. Bytes past the
   * declared length are refused. Whatever arrived before a dropped connection is kept.
   */
  async append(id: string, owner: string, offset: number, body: Readable): Promise<Upload> {
    const upload = await this.get(id, owner);
    if (offset !== upload.offset) {
      throw new UploadError(
        409,
        `Upload-Offset is ${offset}, but the upload is at ${upload.offset}.`,
      );
    }
    if (this.busy.has(id)) throw new UploadError(409, "This upload is already being written.");
    this.busy.add(id);
    const room = upload.length - upload.offset;
    let written = 0;
    let overflow = false;
    try {
      const out = createWriteStream(this.paths(id).bin, { flags: "a" });
      await pipeline(
        body,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            if (written + chunk.length > room) {
              overflow = true;
              const fit = chunk.subarray(0, room - written);
              written += fit.length;
              if (fit.length) yield fit;
              return;
            }
            written += chunk.length;
            yield chunk;
          }
        },
        out,
      ).catch((error) => {
        // A client that disconnects mid-chunk is normal: keep what was written.
        if (!body.destroyed && !body.readableAborted) throw error;
      });
    } finally {
      this.busy.delete(id);
    }
    // Activity keeps an upload alive.
    await this.touch(upload);
    const now = await this.get(id, owner);
    if (overflow) throw new UploadError(413, "The data goes past Upload-Length.");
    return now;
  }

  private async touch(upload: UploadMeta) {
    const meta: UploadMeta = {
      ...upload,
      expiresAt: new Date(Date.now() + this.ttlMs).toISOString(),
    };
    const { offset: _o, ...rest } = meta as Upload;
    await writeFile(this.paths(upload.id).meta, JSON.stringify(rest));
  }

  /** The finished file, for reading. */
  async complete(id: string, owner: string): Promise<{ upload: Upload; path: string }> {
    const upload = await this.get(id, owner);
    if (upload.offset < upload.length) {
      throw new UploadError(
        409,
        `Upload ${id} is not finished (${upload.offset} of ${upload.length} bytes).`,
      );
    }
    return { upload, path: this.paths(id).bin };
  }

  read(path: string): Readable {
    return createReadStream(path);
  }

  async remove(id: string): Promise<void> {
    const p = this.paths(id);
    await rm(p.bin, { force: true });
    await rm(p.meta, { force: true });
  }

  /** Deletes expired uploads; returns how many. */
  async prune(now = Date.now()): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!ID.test(id)) continue;
      try {
        const meta = JSON.parse(await readFile(join(this.dir, name), "utf8")) as UploadMeta;
        if (Date.parse(meta.expiresAt) >= now) continue;
      } catch {
        // unreadable: treat as expired
      }
      await this.remove(id);
      removed++;
    }
    return removed;
  }
}

/** Decodes tus Upload-Metadata: "key base64value,key2 base64value2". */
export function parseMetadata(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const pair of header.split(",")) {
    const [key, value] = pair.trim().split(" ");
    if (!key || !/^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
      throw new UploadError(400, "Upload-Metadata is malformed.");
    }
    out[key] = value ? Buffer.from(value, "base64").toString("utf8").slice(0, 1024) : "";
  }
  return out;
}

export const encodeMetadata = (metadata: Record<string, string>) =>
  Object.entries(metadata)
    .map(([k, v]) => (v ? `${k} ${Buffer.from(v).toString("base64")}` : k))
    .join(",");

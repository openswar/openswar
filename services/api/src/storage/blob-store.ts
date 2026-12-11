// SPDX-License-Identifier: AGPL-3.0-or-later
// Object storage for generated media. S3-compatible in production (SeaweedFS in compose),
// a local directory for single-machine installs.
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface StoredObject {
  body: Readable;
  size: number;
}

export interface BlobStore {
  readonly kind: "fs" | "s3";
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** Null when the object does not exist. */
  get(key: string): Promise<StoredObject | null>;
  /** Idempotent. */
  delete(key: string): Promise<void>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;

function checkKey(key: string): string {
  if (!KEY.test(key) || key.includes("..")) throw new Error(`invalid object key: ${key}`);
  return key;
}

export class FsBlobStore implements BlobStore {
  readonly kind = "fs";
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    const full = resolve(join(this.root, checkKey(key)));
    if (!full.startsWith(this.root + sep)) throw new Error(`invalid object key: ${key}`);
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async get(key: string): Promise<StoredObject | null> {
    const path = this.path(key);
    try {
      const { size } = await stat(path);
      return { body: createReadStream(path), size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  /** Test helper. */
  async read(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }
}

export interface S3Options {
  endpoint?: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
}

export class S3BlobStore implements BlobStore {
  readonly kind = "s3";
  private readonly client: S3Client;

  constructor(private readonly opts: S3Options) {
    // Credentials come from the standard AWS chain (AWS_ACCESS_KEY_ID, profiles, IAM roles).
    this.client = new S3Client({
      region: opts.region,
      forcePathStyle: opts.forcePathStyle,
      ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
    });
  }

  /** Creates the bucket when it is missing (self-hosted S3 such as SeaweedFS or MinIO). */
  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.opts.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.opts.bucket }));
    }
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.opts.bucket,
        Key: checkKey(key),
        Body: data,
        ContentType: contentType,
      }),
    );
  }

  async get(key: string): Promise<StoredObject | null> {
    try {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.opts.bucket, Key: checkKey(key) }),
      );
      return { body: out.Body as Readable, size: out.ContentLength ?? 0 };
    } catch (error) {
      if (error instanceof NoSuchKey) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: checkKey(key) }),
    );
  }

  close(): void {
    this.client.destroy();
  }
}

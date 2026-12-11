// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Config } from "../config.js";
import { isNetworkError, retry } from "../lib/retry.js";
import { type BlobStore, FsBlobStore, S3BlobStore } from "./blob-store.js";

/** S3 when an endpoint or bucket is configured, otherwise a local directory. */
export async function createBlobStore(config: Config): Promise<BlobStore> {
  if (!config.s3Endpoint && !config.s3Bucket) return new FsBlobStore(config.dataDir);
  const store = new S3BlobStore({
    region: config.s3Region,
    bucket: config.s3Bucket ?? "swar",
    forcePathStyle: config.s3ForcePathStyle,
    ...(config.s3Endpoint ? { endpoint: config.s3Endpoint } : {}),
  });
  // On a fresh start the object store may still be booting next to the API: wait up to ~2 min.
  await retry(() => store.ensureBucket(), {
    attempts: 12,
    delayMs: 1000,
    maxDelayMs: 15_000,
    retryIf: isNetworkError,
  });
  return store;
}

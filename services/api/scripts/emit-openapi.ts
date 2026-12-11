// SPDX-License-Identifier: AGPL-3.0-or-later
// Writes the OpenAPI document to packages/api-schema/openapi.json (the contract source of truth).
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { connect } from "../src/db/client.js";
import type { InferenceClient } from "../src/inference/client.js";
import { FsBlobStore } from "../src/storage/blob-store.js";
import type { UsageStore } from "../src/usage/store.js";

const out = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../packages/api-schema/openapi.json",
);
// Route schemas do not depend on the backends. A stub inference client and a lazy,
// never-queried database register every route (including accounts) without services.
const stub = { close() {} } as InferenceClient;
const usageStore = { kind: "stub", async close() {} } as UsageStore;
const url = "postgres://openapi@127.0.0.1:1/openapi";
const database = connect(url, { max: 1 });
const app = await buildApp(
  {
    ...loadConfig({ SWAR_DATABASE_URL: url, SWAR_AUTH_SECRET: randomBytes(32).toString("hex") }),
    logLevel: "silent",
    exposeDocs: false,
  },
  { inference: stub, database, blobStore: new FsBlobStore("/nonexistent"), usageStore },
);
await app.ready();
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(app.swagger(), null, 2)}\n`);
await app.close();
await database.close();
console.log(`wrote ${out}`);

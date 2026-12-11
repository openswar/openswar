// SPDX-License-Identifier: AGPL-3.0-or-later
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { connect, runMigrations } from "./db/client.js";
import { createGrpcInferenceClient } from "./inference/client.js";
import { ValkeyLimitStore } from "./limits/store.js";
import { createBlobStore } from "./storage/from-config.js";
import { connectUsageStore } from "./usage/from-config.js";

const config = loadConfig();
const database = config.databaseUrl ? connect(config.databaseUrl) : undefined;
if (database && config.migrateOnStart) await runMigrations(database);
const blobStore = database ? await createBlobStore(config) : undefined;
const usageStore = database ? await connectUsageStore(config) : undefined;
const limitStore = config.valkeyUrl ? await ValkeyLimitStore.connect(config.valkeyUrl) : undefined;
const app = await buildApp(config, {
  inference: createGrpcInferenceClient(config.workerAddress),
  ...(database ? { database } : {}),
  ...(blobStore ? { blobStore } : {}),
  ...(usageStore ? { usageStore } : {}),
  ...(limitStore ? { limitStore } : {}),
});
if (blobStore) app.log.info({ storage: blobStore.kind }, "generation history enabled");
if (usageStore) app.log.info({ store: usageStore.kind }, "usage metering enabled");
app.log.info(
  {
    store: limitStore?.kind ?? "memory",
    rpm: config.rateLimitRpm,
    concurrency: config.concurrencyLimit,
  },
  "limits enabled",
);
if (database) app.addHook("onClose", () => database.close());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "shutting down");
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ host: config.host, port: config.port });

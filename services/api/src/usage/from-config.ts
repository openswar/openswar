// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Config } from "../config.js";
import { ClickHouseUsageStore, type UsageStore } from "./store.js";

const ATTEMPTS = 10;
const DELAY_MS = 3000;

/**
 * Connects the usage store when ClickHouse is configured. ClickHouse may still be starting
 * (Compose), so this retries; if it never comes up the API runs without metering.
 */
export async function connectUsageStore(
  config: Config,
  log: Pick<Console, "warn" | "error"> = console,
): Promise<UsageStore | undefined> {
  if (!config.clickhouseUrl) return undefined;
  const opts = {
    url: config.clickhouseUrl,
    user: config.clickhouseUser,
    password: config.clickhousePassword,
    database: config.clickhouseDatabase,
    retentionDays: config.usageRetentionDays,
    log: { warn: (obj: object, msg: string) => log.warn(msg, obj) },
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return await ClickHouseUsageStore.connect(opts);
    } catch (error) {
      if (attempt >= ATTEMPTS) {
        log.error("usage metering disabled: ClickHouse unreachable", error);
        return undefined;
      }
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
  }
}

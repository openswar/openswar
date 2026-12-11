// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from "node:url";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { schema } from "./schema.js";

export type Db = PostgresJsDatabase<typeof schema>;

export interface Database {
  db: Db;
  close(): Promise<void>;
}

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

export function connect(url: string, opts: { max?: number } = {}): Database {
  const sqlClient = postgres(url, { max: opts.max ?? 10, onnotice: () => {} });
  return {
    db: drizzle(sqlClient, { schema, casing: "snake_case" }),
    close: () => sqlClient.end({ timeout: 5 }),
  };
}

export async function runMigrations(
  database: Database,
  folder = process.env.SWAR_MIGRATIONS_DIR ?? MIGRATIONS,
) {
  await migrate(database.db, { migrationsFolder: folder });
}

// SPDX-License-Identifier: AGPL-3.0-or-later
import postgres from "postgres";
import { connect, type Database, runMigrations } from "../src/db/client.js";

/** Admin connection used to create throwaway databases (compose Postgres by default). */
export const ADMIN_URL =
  process.env.SWAR_TEST_DATABASE_URL ?? "postgres://swar:swar-dev-only@127.0.0.1:54329/swar";

export interface TestDatabase {
  database: Database;
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `swar_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const database = connect(url.toString(), { max: 4 });
  await runMigrations(database);
  return {
    database,
    url: url.toString(),
    async drop() {
      await database.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

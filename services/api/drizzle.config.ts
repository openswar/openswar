// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.SWAR_DATABASE_URL ?? "postgres://swar:swar-dev-only@127.0.0.1:54329/swar",
  },
});

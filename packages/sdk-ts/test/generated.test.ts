// SPDX-License-Identifier: Apache-2.0
// The generated types must match the current OpenAPI document (run `pnpm generate`).
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("src/generated/openapi.ts is up to date", async () => {
  const dir = await mkdtemp(join(tmpdir(), "swar-sdk-"));
  try {
    const out = join(dir, "openapi.ts");
    await promisify(execFile)("pnpm", [
      "exec",
      "openapi-typescript",
      "../api-schema/openapi.json",
      "-o",
      out,
    ]);
    const [fresh, committed] = await Promise.all([
      readFile(out, "utf8"),
      readFile("src/generated/openapi.ts", "utf8"),
    ]);
    expect(committed, "run `pnpm --filter @swar/sdk generate`").toBe(fresh);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

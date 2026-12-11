#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Set (or check) the release version everywhere it is written down.
//
//   node tools/release/set-version.mjs 0.1.0          # rewrite every file
//   node tools/release/set-version.mjs --check 0.1.0  # exit 1 if any file disagrees
//
// The Rust workspace keeps its own 0.x versions: its crates are not published.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const check = args[0] === "--check";
const version = check ? args[1] : args[0];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("usage: set-version.mjs [--check] <semver, e.g. 0.1.0 or 0.1.0-rc.1>");
  process.exit(2);
}

const packageJson = /("version":\s*")[^"]+(")/;
const pyproject = /^(version = ")[^"]+(")/m;
const FILES = [
  ["apps/web/package.json", packageJson],
  ["apps/desktop/package.json", packageJson],
  ["apps/desktop/src-tauri/tauri.conf.json", packageJson],
  ["apps/docs/package.json", packageJson],
  ["services/api/package.json", packageJson],
  ["packages/api-schema/package.json", packageJson],
  ["packages/cli/package.json", packageJson],
  ["packages/i18n/package.json", packageJson],
  ["packages/sdk-ts/package.json", packageJson],
  ["packages/ui/package.json", packageJson],
  ["packages/cli/src/cli.ts", /(const VERSION = ")[^"]+(")/],
  ["python/sdk/pyproject.toml", pyproject],
  ["python/sdk/src/swar/__init__.py", /(__version__ = ")[^"]+(")/],
  ["python/sdk/src/swar/_shared.py", /("swar-python\/)[^"]+(")/],
  ["python/engine-sdk/pyproject.toml", pyproject],
  ["python/engines/pyproject.toml", pyproject],
  ["python/workers/pyproject.toml", pyproject],
  ["python/evals/pyproject.toml", pyproject],
];

let mismatches = 0;
for (const [file, pattern] of FILES) {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  const match = text.match(pattern);
  if (!match) {
    console.error(`${file}: version not found`);
    process.exit(1);
  }
  const current = match[0].slice(match[1].length, match[0].length - match[2].length);
  if (check) {
    if (current !== version) {
      console.error(`${file}: ${current} (expected ${version})`);
      mismatches++;
    }
  } else if (current !== version) {
    writeFileSync(path, text.replace(pattern, `$1${version}$2`));
    console.log(`${file}: ${current} -> ${version}`);
  }
}
if (check && mismatches > 0) process.exit(1);
if (check) console.log(`all ${FILES.length} files at ${version}`);
else console.log("Now run `uv lock` so uv.lock records the new Python package versions.");

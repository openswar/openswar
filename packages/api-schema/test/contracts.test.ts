// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { Parser } from "@asyncapi/parser";
import { beforeAll, describe, expect, it } from "vitest";

const read = (name: string) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

describe("AsyncAPI realtime contract", () => {
  // The parser validates against the full AsyncAPI schema set; on a cold CI runner one parse
  // can take longer than vitest's 5 s default, so parse once and allow up to a minute.
  let parsed: Awaited<ReturnType<Parser["parse"]>>;
  beforeAll(async () => {
    parsed = await new Parser().parse(await read("asyncapi.yaml"));
  }, 60_000);

  it("is a valid AsyncAPI 3 document with no warnings or errors", () => {
    const { document, diagnostics } = parsed;
    // severity 0 = error, 1 = warning
    const problems = diagnostics
      .filter((d) => d.severity <= 1)
      .map((d) => `${d.path.join(".")}: ${d.message}`);
    expect(problems).toEqual([]);
    expect(document?.version()).toBe("3.0.0");
  });

  it("declares a type discriminator on every message", () => {
    const messages = parsed.document?.allMessages().all() ?? [];
    expect(messages.length).toBeGreaterThan(10);
    for (const m of messages) {
      const required = (m.payload()?.required() ?? []) as string[];
      expect(required, m.name() ?? m.id()).toContain("type");
    }
  });
});

describe("OpenAPI contract", () => {
  it("is OpenAPI 3.1 and documents every public route", async () => {
    const spec = JSON.parse(await read("openapi.json"));
    expect(spec.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining([
        "/v1/audio/speech",
        "/v1/audio/transcriptions",
        "/v1/models",
        "/v1/api-keys",
      ]),
    );
  });
});

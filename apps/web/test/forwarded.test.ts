// SPDX-License-Identifier: AGPL-3.0-or-later
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

createRequire(import.meta.url)("../forwarded.cjs");

async function seen(headers: Record<string, string>): Promise<string | undefined> {
  const server = createServer((req, res) => res.end(String(req.headers["x-forwarded-for"])));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    return await (await fetch(`http://127.0.0.1:${port}/`, { headers })).text();
  } finally {
    server.close();
  }
}

describe("forwarded.cjs", () => {
  it("appends the connecting address, so a forged header is never the nearest hop", async () => {
    expect(await seen({})).toBe("127.0.0.1");
    expect(await seen({ "x-forwarded-for": "203.0.113.9" })).toBe("203.0.113.9, 127.0.0.1");
  });
});

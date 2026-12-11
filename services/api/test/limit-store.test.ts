// SPDX-License-Identifier: AGPL-3.0-or-later
// The same contract for both stores; the Valkey one runs against a real server.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { type LimitStore, MemoryLimitStore, ValkeyLimitStore } from "../src/limits/store.js";

const VALKEY_URL = process.env.SWAR_TEST_VALKEY_URL ?? "redis://127.0.0.1:6379";
const stores: LimitStore[] = [];
afterAll(async () => {
  for (const s of stores) await s.close();
});

describe.each([
  ["memory", async () => new MemoryLimitStore()],
  ["valkey", async () => ValkeyLimitStore.connect(VALKEY_URL, `swar-test:${randomUUID()}:`)],
])("%s limit store", (_name, make) => {
  const store = async () => {
    const s = await make();
    stores.push(s);
    return s;
  };

  it("counts hits in a window", async () => {
    const s = await store();
    expect((await s.hit("w", 60_000)).count).toBe(1);
    const second = await s.hit("w", 60_000);
    expect(second.count).toBe(2);
    expect(second.resetMs).toBeGreaterThan(0);
    expect(second.resetMs).toBeLessThanOrEqual(60_000);
  });

  it("hands out at most `limit` slots", async () => {
    const s = await store();
    expect(await s.acquire("c", "a", 2, 60_000)).toBe(true);
    expect(await s.acquire("c", "b", 2, 60_000)).toBe(true);
    expect(await s.acquire("c", "c", 2, 60_000)).toBe(false);
    await s.release("c", "a");
    expect(await s.acquire("c", "c", 2, 60_000)).toBe(true);
  });

  it("frees expired leases", async () => {
    const s = await store();
    expect(await s.acquire("e", "a", 1, 30)).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(await s.acquire("e", "b", 1, 60_000)).toBe(true);
  });

  it("adds, seeds and respects ifExists", async () => {
    const s = await store();
    expect(await s.get("q")).toBeNull();
    expect(await s.add("q", 1.5, 60_000, true)).toBeNull();
    expect(await s.get("q")).toBeNull();
    expect(await s.seed("q", 10, 60_000)).toBe(10);
    expect(await s.seed("q", 99, 60_000)).toBe(10);
    expect(await s.add("q", 1.5, 60_000, true)).toBe(11.5);
    expect(await s.add("n", 2, 60_000)).toBe(2);
    expect(await s.get("n")).toBe(2);
  });

  it("puts values that can be taken once", async () => {
    const s = await store();
    await s.put("t", '{"a":1}', 60_000);
    const both = await Promise.all([s.take("t"), s.take("t")]);
    expect(both.filter((v) => v !== null)).toEqual(['{"a":1}']);
    await s.put("short", "x", 30);
    await new Promise((r) => setTimeout(r, 60));
    expect(await s.take("short")).toBeNull();
  });
});

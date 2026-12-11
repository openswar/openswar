// SPDX-License-Identifier: AGPL-3.0-or-later
import Fastify, { type FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { afterEach, describe, expect, it } from "vitest";
import { FairQueue, QueueRejectedError } from "../src/limits/fair-queue.js";
import { limitsPlugin } from "../src/limits/plugin.js";
import { MemoryLimitStore } from "../src/limits/store.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("FairQueue", () => {
  it("serves the least busy workspace first, round-robin on ties", async () => {
    const q = new FairQueue({ capacity: 2, maxWaitMs: 5000, maxQueuedPerGroup: 10 });
    const order: string[] = [];
    // "big" takes both slots and queues three more; "a" and "b" queue one each.
    const running = [await q.acquire("big"), await q.acquire("big")];
    const waits = ["big", "big", "big", "a", "b"].map((g, i) =>
      q.acquire(g).then((release) => {
        order.push(`${g}${i}`);
        return release;
      }),
    );
    expect(q.stats()).toMatchObject({ running: 2, waiting: 5 });

    // Each freed slot goes to whoever has the fewest running: "a" (0) before "big" (1).
    running[0]?.();
    await tick();
    expect(order).toEqual(["a3"]);
    // big and b both have 0 running now; big queued first.
    running[1]?.();
    await tick();
    expect(order).toEqual(["a3", "big0"]);
    // b (0 running) goes before big's second (1 running), then big gets the rest.
    (await waits[3])?.();
    await tick();
    expect(order).toEqual(["a3", "big0", "b4"]);
    (await waits[4])?.();
    (await waits[0])?.();
    await tick();
    expect(order).toEqual(["a3", "big0", "b4", "big1", "big2"]);
    for (const w of waits.slice(1, 3)) (await w)();
    expect(q.stats()).toMatchObject({ running: 0, waiting: 0, groups: [] });
  });

  it("is first come, first served within a workspace and lets newcomers wait their turn", async () => {
    const q = new FairQueue({ capacity: 1, maxWaitMs: 5000, maxQueuedPerGroup: 10 });
    const first = await q.acquire("a");
    const order: number[] = [];
    const served = (n: number) =>
      q.acquire("a").then((r) => {
        order.push(n);
        return r;
      });
    const later = [1, 2, 3].map(served);
    // A new arrival does not jump the queue even when it could take the slot first.
    first();
    const late = served(4);
    for (const p of [...later, late]) (await p)();
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it("turns requests away when the backlog is full, on timeout and on abort", async () => {
    const q = new FairQueue({ capacity: 1, maxWaitMs: 30, maxQueuedPerGroup: 1 });
    const hold = await q.acquire("a");
    const waiting = q.acquire("a");
    await expect(q.acquire("a")).rejects.toMatchObject({ reason: "full" });
    await expect(waiting).rejects.toMatchObject({ reason: "timeout" });

    const controller = new AbortController();
    const cancelled = q.acquire("b", controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toBeInstanceOf(QueueRejectedError);
    expect(q.stats().waiting).toBe(0);

    // Releasing twice frees one slot only.
    hold();
    hold();
    const x = await q.acquire("c");
    const y = q.acquire("c");
    let gotY = false;
    void y.then(() => {
      gotY = true;
    });
    await tick();
    expect(gotY).toBe(false);
    x();
    (await y)();
  });
});

describe("limits plugin with a queue", () => {
  let app: FastifyInstance;
  afterEach(() => app?.close());

  it("queues inference beyond capacity, then answers 503 after the wait", async () => {
    app = Fastify();
    await app.register(
      fp(
        async (a) => {
          a.decorateRequest("principal", null as never);
          a.decorateRequest("usage", null);
          a.addHook("onRequest", async (request) => {
            request.principal = {
              kind: "api_key",
              keyId: "k",
              workspaceId: String(request.headers["x-ws"] ?? "ws1"),
              scopes: ["*"],
            };
          });
        },
        { name: "swar-principal" },
      ),
    );
    const queue = new FairQueue({ capacity: 1, maxWaitMs: 200, maxQueuedPerGroup: 5 });
    await app.register(limitsPlugin, {
      store: new MemoryLimitStore(),
      requestsPerMinute: 0,
      concurrency: 0,
      quotas: { ttsCharacters: 0, sttSeconds: 0 },
      queue,
    });
    const gates: (() => void)[] = [];
    app.post("/slow", { config: { meter: "stt" } }, async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return { ok: true };
    });
    app.get("/plain", async () => ({ ok: true }));
    await app.ready();

    const first = app.inject({ method: "POST", url: "/slow" });
    await new Promise((r) => setTimeout(r, 20));
    expect(queue.hasRoom()).toBe(false);
    expect(queue.stats().running).toBe(1);
    // Non-inference routes never queue.
    expect((await app.inject({ url: "/plain" })).statusCode).toBe(200);

    const second = app.inject({ method: "POST", url: "/slow", headers: { "x-ws": "ws2" } });
    await new Promise((r) => setTimeout(r, 20));
    expect(queue.stats()).toMatchObject({ running: 1, waiting: 1 });
    gates.shift()?.();
    const firstDone = await first;
    expect(firstDone.statusCode).toBe(200);
    expect(firstDone.headers["x-swar-queue-ms"]).toBeUndefined();
    await new Promise((r) => setTimeout(r, 20));
    gates.shift()?.();
    const done = await second;
    expect(done.statusCode).toBe(200);
    expect(Number(done.headers["x-swar-queue-ms"])).toBeGreaterThan(0);

    // Held past maxWaitMs: 503 with Retry-After, and the slot is not leaked.
    const holder = app.inject({ method: "POST", url: "/slow" });
    await new Promise((r) => setTimeout(r, 20));
    const late = await app.inject({ method: "POST", url: "/slow" });
    expect(late.statusCode).toBe(503);
    expect(late.json().type).toBe("https://swar.dev/problems/overloaded");
    expect(late.headers["retry-after"]).toBe("5");
    gates.shift()?.();
    expect((await holder).statusCode).toBe(200);
    expect(queue.stats()).toMatchObject({ running: 0, waiting: 0 });
  });
});

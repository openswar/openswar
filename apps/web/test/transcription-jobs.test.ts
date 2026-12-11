// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { type JobStatus, waitForJob } from "../src/lib/transcription-jobs";

function serve(statuses: (JobStatus | "blip" | 500)[], extra: Record<string, unknown> = {}) {
  const seen: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    const next = statuses.shift() ?? "completed";
    if (next === "blip") throw new TypeError("network error");
    if (next === 500) return new Response("{}", { status: 500 });
    return Response.json({
      id: "tj_1",
      status: next,
      error: null,
      history_item_id: null,
      result: null,
      ...extra,
    });
  }) as typeof fetch;
  return { fetcher, seen };
}

describe("waitForJob", () => {
  it("polls through queued and running, riding out blips and server errors", async () => {
    const { fetcher, seen } = serve(["queued", "blip", "running", 500, "completed"], {
      result: { text: "hi" },
    });
    const statuses: string[] = [];
    const job = await waitForJob("tj_1", {
      fetcher,
      intervalMs: 1,
      maxIntervalMs: 2,
      onStatus: (s) => statuses.push(s),
    });
    expect(job.result).toEqual({ text: "hi" });
    expect(statuses).toEqual(["queued", "running", "completed"]);
    expect(seen.every((u) => u === "/v1/audio/transcriptions/jobs/tj_1")).toBe(true);
  });

  it("throws the server's reason when the job fails", async () => {
    const { fetcher } = serve(["running", "failed"], { error: "unsupported audio" });
    await expect(waitForJob("tj_1", { fetcher, intervalMs: 1 })).rejects.toThrow(
      "unsupported audio",
    );
  });

  it("stops when aborted", async () => {
    const { fetcher } = serve(Array(100).fill("running"));
    const abort = new AbortController();
    const wait = waitForJob("tj_1", { fetcher, intervalMs: 50, signal: abort.signal });
    setTimeout(() => abort.abort(new Error("left the page")), 10);
    await expect(wait).rejects.toThrow("left the page");
  });
});

describe("pending job memory", () => {
  it("remembers, validates and forgets the job being waited for", async () => {
    const store = new Map<string, string>();
    Object.assign(globalThis, {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    const { forgetJob, recallJob, rememberJob } = await import("../src/lib/transcription-jobs");
    const id = `tj_${"a".repeat(32)}`;
    expect(recallJob()).toBeNull();
    rememberJob({ id, name: "talk.mp4", size: 10, redact: false });
    expect(recallJob()).toEqual({ id, name: "talk.mp4", size: 10, redact: false });
    forgetJob("tj_other");
    expect(recallJob()?.id).toBe(id);
    forgetJob(id);
    expect(recallJob()).toBeNull();
    store.set("swar.stt.pendingJob", '{"id":"../../etc"}');
    expect(recallJob()).toBeNull();
  });
});

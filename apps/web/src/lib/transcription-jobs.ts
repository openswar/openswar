// SPDX-License-Identifier: AGPL-3.0-or-later
// Background transcription jobs: long recordings are queued (`async=true`) and polled, so
// no single request has to stay open for the whole transcription.

export type JobStatus = "queued" | "running" | "completed" | "failed" | "canceled";

export interface TranscriptionJob {
  id: string;
  status: JobStatus;
  error: string | null;
  history_item_id: string | null;
  result: unknown;
}

export interface WaitOptions {
  fetcher?: typeof fetch;
  /** First poll delay; it grows to `maxIntervalMs` for long jobs. */
  intervalMs?: number;
  maxIntervalMs?: number;
  signal?: AbortSignal;
  onStatus?: (status: JobStatus) => void;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    });
  });

/** Polls a job until it completes; throws with the server's reason if it fails. */
export async function waitForJob(id: string, opts: WaitOptions = {}): Promise<TranscriptionJob> {
  const fetcher = opts.fetcher ?? fetch;
  let delay = opts.intervalMs ?? 1_000;
  const max = opts.maxIntervalMs ?? 5_000;
  let failures = 0;
  for (;;) {
    opts.signal?.throwIfAborted();
    let job: TranscriptionJob | null = null;
    try {
      const res = await fetcher(`/v1/audio/transcriptions/jobs/${id}`, {
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (res.status === 404) throw new Error("The transcription job no longer exists.");
      if (res.ok) job = (await res.json()) as TranscriptionJob;
      else if (res.status < 500) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? res.statusText);
      }
    } catch (error) {
      // Network blips are retried; anything the server refused is not.
      if (!(error instanceof TypeError) || ++failures > 10) throw error;
    }
    if (job) {
      failures = 0;
      opts.onStatus?.(job.status);
      if (job.status === "completed") return job;
      if (job.status === "failed") throw new Error(job.error ?? "Transcription failed.");
      if (job.status === "canceled") throw new Error("The transcription was canceled.");
    }
    await sleep(delay, opts.signal);
    delay = Math.min(max, Math.round(delay * 1.5));
  }
}

/** A job this browser is waiting for, so a reload can pick it up again. */
export interface PendingJob {
  id: string;
  name: string;
  size: number;
  redact: boolean;
}

const KEY = "swar.stt.pendingJob";

export function rememberJob(job: PendingJob) {
  try {
    localStorage.setItem(KEY, JSON.stringify(job));
  } catch {
    // Storage may be unavailable (private mode); resuming is a convenience.
  }
}

export function recallJob(): PendingJob | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const job = JSON.parse(raw) as Partial<PendingJob>;
    if (typeof job.id !== "string" || !/^tj_[a-f0-9]{32}$/.test(job.id)) return null;
    return {
      id: job.id,
      name: String(job.name ?? ""),
      size: Number(job.size ?? 0),
      redact: !!job.redact,
    };
  } catch {
    return null;
  }
}

export function forgetJob(id?: string) {
  try {
    if (!id || recallJob()?.id === id) localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

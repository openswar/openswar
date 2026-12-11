// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs background transcription jobs: claims queued jobs (a few at a time per replica),
// renews their lease while the worker recognises, stores the transcript, and tells the
// workspace (webhook) and the meter. Media waits in `<dir>/<id>.bin` until the job ends.
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import type { Principal } from "../auth/principal.js";
import { HistoryRecorder } from "../history/recorder.js";
import { type InferenceClient, InferenceError } from "../inference/client.js";
import type { Job, JobStore } from "./jobs.js";
import { loadSource, type Transcript, transcribe } from "./transcribe.js";

export interface RunnerOptions {
  store: JobStore;
  /** Where queued media waits; shared by all replicas (like uploads). */
  dir: string;
  inference: InferenceClient;
  history?: HistoryRecorder | undefined;
  log: FastifyBaseLogger;
  /** Jobs run at once on this replica. */
  concurrency: number;
  /** How long results (and failed or canceled jobs) are kept. */
  resultTtlMs: number;
  /** How often to look for queued jobs; 0 = only when kicked (tests). */
  pollMs?: number;
  leaseMs?: number;
  /** A job interrupted (or failing with a transient error) this many times fails. */
  maxAttempts?: number;
  /** Counts finished work toward usage and quotas. */
  onUsage?: (job: Job, transcript: Transcript, latencyMs: number) => void;
  /** Whether the submitter still has access; a job whose submitter lost it fails. */
  allowed?: (principal: Principal) => Promise<boolean>;
  /** `transcription.job.completed` / `.failed`, for webhooks. */
  onEvent?: (job: Job, type: string, data: Record<string, unknown>) => void;
}

const ID = /^tj_[a-f0-9]{32}$/;

export class JobRunner {
  readonly dir: string;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private active = 0;
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly opts: RunnerOptions) {
    this.dir = resolve(opts.dir);
    this.leaseMs = opts.leaseMs ?? 120_000;
    this.maxAttempts = opts.maxAttempts ?? 3;
  }

  mediaPath(id: string): string {
    if (!ID.test(id)) throw new Error(`bad job id ${id}`);
    return join(this.dir, `${id}.bin`);
  }

  async ensureDir() {
    await mkdir(this.dir, { recursive: true });
  }

  start() {
    this.stopped = false;
    const poll = this.opts.pollMs ?? 2_000;
    if (poll > 0) {
      this.timer = setInterval(() => this.kick(), poll);
      this.timer.unref();
    }
    this.kick();
  }

  /**
   * Stops taking jobs and waits briefly for running ones. A job still running after that
   * is picked up again (by any replica) once its lease runs out.
   */
  async stop(graceMs = 5_000) {
    this.stopped = true;
    clearInterval(this.timer);
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...this.running]),
      new Promise((r) => {
        timeout = setTimeout(r, graceMs);
      }),
    ]);
    clearTimeout(timeout);
  }

  /** Fills free slots with due jobs. */
  kick() {
    if (this.stopped) return;
    while (this.active < this.opts.concurrency) {
      this.active++;
      const run = this.next()
        .then((more) => {
          this.active--;
          if (more) this.kick();
        })
        .catch((err) => {
          this.active--;
          this.opts.log.error({ err }, "transcription job runner failed");
        })
        .finally(() => this.running.delete(run));
      this.running.add(run);
      // One claim at a time per call; a successful run kicks again for the rest.
      break;
    }
  }

  /** Claims and runs one job; true when there was one (so there may be more). */
  async next(): Promise<boolean> {
    const job = await this.opts.store.claim(this.leaseMs);
    if (!job?.claim) return false;
    // Fill the remaining slots while this one runs.
    queueMicrotask(() => this.kick());
    await this.run(job, job.claim);
    return true;
  }

  private async run(job: Job, claim: string) {
    const { store, log } = this.opts;
    const path = this.mediaPath(job.id);
    const expiresAt = () => new Date(Date.now() + this.opts.resultTtlMs);
    if (job.attempts > this.maxAttempts) {
      await this.fail(job, claim, job.error ?? "The job was interrupted too many times.");
      return;
    }
    // Queued work runs later, possibly after the submitter was removed or the key revoked.
    if (this.opts.allowed && !(await this.opts.allowed(job.principal as unknown as Principal))) {
      await this.fail(job, claim, "The submitter no longer has access to this workspace.");
      return;
    }
    let lost = false;
    const lease = setInterval(() => {
      void store
        .extend(job.id, claim, this.leaseMs)
        .then((ok) => {
          lost ||= !ok;
        })
        .catch(() => {});
    }, this.leaseMs / 3);
    lease.unref();
    const started = Date.now();
    try {
      const source = await loadSource(this.opts.inference, path, job.filename, job.mimeType);
      const principal = job.principal as unknown as Principal;
      const { transcript, historyItemId } = await transcribe(
        {
          inference: this.opts.inference,
          history: this.opts.history,
          owner: HistoryRecorder.owner(principal),
          log,
          allWords: true,
        },
        job.options,
        source,
      );
      clearInterval(lease);
      this.opts.onUsage?.(job, transcript, Date.now() - started);
      const done = await store.finish(job.id, claim, {
        status: "completed",
        result: transcript,
        historyItemId,
        expiresAt: expiresAt(),
      });
      if (!done) {
        // Canceled (or taken over) meanwhile: the transcript is not kept.
        log.info({ job: job.id }, "transcription job finished after it was canceled");
        return;
      }
      await rm(path, { force: true });
      this.opts.onEvent?.(job, "transcription.job.completed", {
        ...summary(job),
        status: "completed",
        history_item_id: historyItemId,
        language: transcript.language,
        duration: transcript.duration,
        text: transcript.text,
      });
    } catch (error) {
      clearInterval(lease);
      const message = error instanceof Error ? error.message : String(error);
      const transient =
        error instanceof InferenceError
          ? error.httpStatus >= 500
          : !(error as { statusCode?: number }).statusCode;
      if (transient && job.attempts < this.maxAttempts && !lost) {
        log.warn({ err: error, job: job.id }, "transcription job failed; retrying");
        await store.requeue(job.id, claim, 30_000 * job.attempts, message);
        return;
      }
      log.warn({ err: error, job: job.id }, "transcription job failed");
      await this.fail(job, claim, message);
    }
  }

  private async fail(job: Job, claim: string, message: string) {
    const ok = await this.opts.store.finish(job.id, claim, {
      status: "failed",
      error: message,
      expiresAt: new Date(Date.now() + this.opts.resultTtlMs),
    });
    if (!ok) return;
    await rm(this.mediaPath(job.id), { force: true });
    this.opts.onEvent?.(job, "transcription.job.failed", {
      ...summary(job),
      status: "failed",
      error: message,
    });
  }

  /** Deletes expired jobs and media left behind by jobs that no longer exist. */
  async sweep(now = new Date()): Promise<number> {
    const gone = await this.opts.store.prune(now);
    for (const id of gone) await rm(this.mediaPath(id), { force: true });
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return gone.length;
    }
    const ids = names.filter((n) => n.endsWith(".bin")).map((n) => n.slice(0, -4));
    const known = await this.opts.store.existing(ids.filter((id) => ID.test(id)));
    for (const id of ids) {
      if (ID.test(id) && known.has(id)) continue;
      // A job being created writes its file just before its row: leave recent files alone.
      const file = join(this.dir, `${id}.bin`);
      const age = await stat(file).then(
        (s) => Date.now() - s.mtimeMs,
        () => 0,
      );
      if (age > 600_000) await rm(file, { force: true });
    }
    return gone.length;
  }
}

function summary(job: Job) {
  return {
    id: job.id,
    task: job.options.task,
    model: job.options.model,
    engine_id: job.options.engineId,
    filename: job.filename,
    created_at: job.createdAt.toISOString(),
  };
}

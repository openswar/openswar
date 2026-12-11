// SPDX-License-Identifier: AGPL-3.0-or-later
// Background transcription jobs: where they are kept. With a database every API replica
// shares one queue in Postgres (claimed with `FOR UPDATE SKIP LOCKED` and a lease, so a
// crashed replica's job is picked up again); in local mode jobs live in memory.
import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { transcriptionJob } from "../db/schema.js";
import type { SttOptions, Transcript } from "./transcribe.js";

export type JobStatus = "queued" | "running" | "completed" | "failed" | "canceled";

export interface Job {
  id: string;
  workspaceId: string | null;
  owner: string;
  userId: string | null;
  principal: Record<string, unknown>;
  status: JobStatus;
  options: SttOptions;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  attempts: number;
  lockedUntil: Date | null;
  claim: string | null;
  result: Transcript | null;
  error: string | null;
  historyItemId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  expiresAt: Date;
}

export type NewJob = Pick<
  Job,
  | "id"
  | "workspaceId"
  | "owner"
  | "userId"
  | "principal"
  | "options"
  | "filename"
  | "mimeType"
  | "sizeBytes"
  | "expiresAt"
>;

export interface Outcome {
  status: "completed" | "failed";
  result?: Transcript;
  error?: string;
  historyItemId?: string | null;
  expiresAt: Date;
}

export interface JobStore {
  create(job: NewJob): Promise<Job>;
  get(id: string): Promise<Job | null>;
  /** The owner's jobs, newest first. */
  list(owner: string, limit: number, status?: JobStatus): Promise<Job[]>;
  /** Takes the oldest job that is due (or whose runner stopped renewing its lease). */
  claim(leaseMs: number): Promise<Job | null>;
  /** Renews the lease; false when the job was canceled or claimed by someone else. */
  extend(id: string, claim: string, leaseMs: number): Promise<boolean>;
  finish(id: string, claim: string, outcome: Outcome): Promise<boolean>;
  /** Back to the queue, not before `delayMs`. */
  requeue(id: string, claim: string, delayMs: number, error: string): Promise<boolean>;
  /** Cancels a queued or running job; returns it as it was. */
  cancel(id: string, expiresAt: Date): Promise<Job | null>;
  remove(id: string): Promise<void>;
  /** Deletes expired jobs; returns their ids. */
  prune(now?: Date): Promise<string[]>;
  /** Which of `ids` still exist. */
  existing(ids: string[]): Promise<Set<string>>;
}

export const newJobId = () => `tj_${randomBytes(16).toString("hex")}`;
const newClaim = () => randomBytes(12).toString("hex");

type Row = typeof transcriptionJob.$inferSelect;
const fromRow = (r: Row): Job => ({
  ...r,
  status: r.status as JobStatus,
  options: r.options as unknown as SttOptions,
  result: (r.result as unknown as Transcript | null) ?? null,
});

export class PostgresJobStore implements JobStore {
  constructor(private readonly db: Db) {}

  async create(job: NewJob): Promise<Job> {
    const [row] = await this.db
      .insert(transcriptionJob)
      .values({
        ...job,
        options: job.options as unknown as Record<string, unknown>,
      })
      .returning();
    if (!row) throw new Error("insert returned nothing");
    return fromRow(row);
  }

  async get(id: string): Promise<Job | null> {
    const [row] = await this.db.select().from(transcriptionJob).where(eq(transcriptionJob.id, id));
    return row ? fromRow(row) : null;
  }

  async list(owner: string, limit: number, status?: JobStatus): Promise<Job[]> {
    const rows = await this.db
      .select()
      .from(transcriptionJob)
      .where(
        and(
          eq(transcriptionJob.owner, owner),
          status ? eq(transcriptionJob.status, status) : undefined,
        ),
      )
      .orderBy(desc(transcriptionJob.createdAt), desc(transcriptionJob.id))
      .limit(limit);
    return rows.map(fromRow);
  }

  async claim(leaseMs: number): Promise<Job | null> {
    const claim = newClaim();
    const rows = await this.db.execute<{ id: string }>(sql`
      update ${transcriptionJob}
      set status = 'running', attempts = attempts + 1, claim = ${claim},
          locked_until = now() + make_interval(secs => ${leaseMs / 1000}),
          started_at = coalesce(started_at, now())
      where id = (
        select id from ${transcriptionJob}
        where (status = 'queued' and (locked_until is null or locked_until < now()))
           or (status = 'running' and locked_until < now())
        order by created_at
        limit 1
        for update skip locked
      )
      returning id`);
    const id = [...rows][0]?.id;
    return id ? this.get(id) : null;
  }

  private mine(id: string, claim: string) {
    return and(
      eq(transcriptionJob.id, id),
      eq(transcriptionJob.claim, claim),
      eq(transcriptionJob.status, "running"),
    );
  }

  async extend(id: string, claim: string, leaseMs: number): Promise<boolean> {
    const rows = await this.db
      .update(transcriptionJob)
      .set({ lockedUntil: new Date(Date.now() + leaseMs) })
      .where(this.mine(id, claim))
      .returning({ id: transcriptionJob.id });
    return rows.length > 0;
  }

  async finish(id: string, claim: string, o: Outcome): Promise<boolean> {
    const rows = await this.db
      .update(transcriptionJob)
      .set({
        status: o.status,
        result: (o.result as unknown as Record<string, unknown>) ?? null,
        error: o.error ?? null,
        historyItemId: o.historyItemId ?? null,
        finishedAt: new Date(),
        expiresAt: o.expiresAt,
        lockedUntil: null,
        claim: null,
      })
      .where(this.mine(id, claim))
      .returning({ id: transcriptionJob.id });
    return rows.length > 0;
  }

  async requeue(id: string, claim: string, delayMs: number, error: string): Promise<boolean> {
    const rows = await this.db
      .update(transcriptionJob)
      .set({
        status: "queued",
        claim: null,
        error,
        lockedUntil: new Date(Date.now() + delayMs),
      })
      .where(this.mine(id, claim))
      .returning({ id: transcriptionJob.id });
    return rows.length > 0;
  }

  async cancel(id: string, expiresAt: Date): Promise<Job | null> {
    const before = await this.get(id);
    if (!before || (before.status !== "queued" && before.status !== "running")) return before;
    await this.db
      .update(transcriptionJob)
      .set({
        status: "canceled",
        claim: null,
        lockedUntil: null,
        finishedAt: new Date(),
        expiresAt,
      })
      .where(
        and(eq(transcriptionJob.id, id), inArray(transcriptionJob.status, ["queued", "running"])),
      );
    return before;
  }

  async remove(id: string): Promise<void> {
    await this.db.delete(transcriptionJob).where(eq(transcriptionJob.id, id));
  }

  async prune(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .delete(transcriptionJob)
      .where(lt(transcriptionJob.expiresAt, now))
      .returning({ id: transcriptionJob.id });
    return rows.map((r) => r.id);
  }

  async existing(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.db
      .select({ id: transcriptionJob.id })
      .from(transcriptionJob)
      .where(inArray(transcriptionJob.id, ids));
    return new Set(rows.map((r) => r.id));
  }
}

/** Single-process store for local mode (no database): jobs do not survive a restart. */
export class MemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, Job>();

  async create(job: NewJob): Promise<Job> {
    const full: Job = {
      ...job,
      status: "queued",
      attempts: 0,
      lockedUntil: null,
      claim: null,
      result: null,
      error: null,
      historyItemId: null,
      createdAt: new Date(),
      startedAt: null,
      finishedAt: null,
    };
    this.jobs.set(full.id, full);
    return { ...full };
  }

  async get(id: string): Promise<Job | null> {
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }

  async list(owner: string, limit: number, status?: JobStatus): Promise<Job[]> {
    return [...this.jobs.values()]
      .filter((j) => j.owner === owner && (!status || j.status === status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }

  async claim(leaseMs: number): Promise<Job | null> {
    const now = Date.now();
    const due = [...this.jobs.values()]
      .filter((j) =>
        j.status === "queued"
          ? !j.lockedUntil || j.lockedUntil.getTime() < now
          : j.status === "running" && (j.lockedUntil?.getTime() ?? 0) < now,
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    if (!due) return null;
    Object.assign(due, {
      status: "running",
      attempts: due.attempts + 1,
      claim: newClaim(),
      lockedUntil: new Date(now + leaseMs),
      startedAt: due.startedAt ?? new Date(now),
    });
    return { ...due };
  }

  private mine(id: string, claim: string) {
    const job = this.jobs.get(id);
    return job && job.claim === claim && job.status === "running" ? job : null;
  }

  async extend(id: string, claim: string, leaseMs: number): Promise<boolean> {
    const job = this.mine(id, claim);
    if (job) job.lockedUntil = new Date(Date.now() + leaseMs);
    return !!job;
  }

  async finish(id: string, claim: string, o: Outcome): Promise<boolean> {
    const job = this.mine(id, claim);
    if (!job) return false;
    Object.assign(job, {
      status: o.status,
      result: o.result ?? null,
      error: o.error ?? null,
      historyItemId: o.historyItemId ?? null,
      finishedAt: new Date(),
      expiresAt: o.expiresAt,
      lockedUntil: null,
      claim: null,
    });
    return true;
  }

  async requeue(id: string, claim: string, delayMs: number, error: string): Promise<boolean> {
    const job = this.mine(id, claim);
    if (!job) return false;
    Object.assign(job, {
      status: "queued",
      claim: null,
      error,
      lockedUntil: new Date(Date.now() + delayMs),
    });
    return true;
  }

  async cancel(id: string, expiresAt: Date): Promise<Job | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    const before = { ...job };
    if (job.status === "queued" || job.status === "running") {
      Object.assign(job, {
        status: "canceled",
        claim: null,
        lockedUntil: null,
        finishedAt: new Date(),
        expiresAt,
      });
    }
    return before;
  }

  async remove(id: string): Promise<void> {
    this.jobs.delete(id);
  }

  async prune(now = new Date()): Promise<string[]> {
    const gone = [...this.jobs.values()].filter((j) => j.expiresAt < now).map((j) => j.id);
    for (const id of gone) this.jobs.delete(id);
    return gone;
  }

  async existing(ids: string[]): Promise<Set<string>> {
    return new Set(ids.filter((id) => this.jobs.has(id)));
  }
}

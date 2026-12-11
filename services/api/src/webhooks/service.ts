// SPDX-License-Identifier: AGPL-3.0-or-later
// Webhooks: workspaces register HTTPS endpoints and subscribe to event types; events are
// queued in Postgres (one row per endpoint) and a dispatcher sends them, signed, with
// retries on an increasing schedule. Endpoints that keep failing are disabled.
//
// The queue is claimed with `FOR UPDATE SKIP LOCKED` and a short lease, so several API
// replicas can dispatch at once and a crashed one's deliveries are picked up again.
import http from "node:http";
import https from "node:https";
import { and, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { webhookDelivery, webhookEndpoint } from "../db/schema.js";
import { generateSecret, SecretBox, sign } from "./signing.js";
import { checkUrl, guardedLookup, UnsafeUrlError } from "./url-guard.js";

/** Delay before each attempt, in seconds: 8 attempts over about 28 hours. */
export const RETRY_SCHEDULE_S = [0, 5, 300, 1800, 7200, 18_000, 36_000, 36_000];
/** Endpoints are disabled after this many deliveries in a row ran out of retries. */
export const DISABLE_AFTER = 15;
const TIMEOUT_MS = 15_000;
const LEASE_S = 60;
const RESPONSE_SNIPPET = 1024;
/** Delivery records are kept this long once finished. */
export const DELIVERY_RETENTION_DAYS = 30;

/** Event types endpoints can subscribe to (plus "audit.*" and "*"). */
export const EVENT_TYPES = [
  "speech.generated",
  "transcription.completed",
  "transcription.job.completed",
  "transcription.job.failed",
  "webhook.test",
  "audit.*",
] as const;

/** Whether a subscription list ("speech.generated", "audit.*", "*") includes `type`. */
export function subscribed(events: readonly string[], type: string): boolean {
  return events.some(
    (e) => e === "*" || e === type || (e.endsWith(".*") && type.startsWith(e.slice(0, -1))),
  );
}

export interface Envelope {
  type: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export type Endpoint = typeof webhookEndpoint.$inferSelect;
export type Delivery = typeof webhookDelivery.$inferSelect;

export interface WebhookOptions {
  authSecret: string;
  allowPrivate: boolean;
  log: FastifyBaseLogger;
  /** How often the dispatcher looks for due deliveries. */
  pollMs?: number;
}

interface AttemptResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  response: string | null;
}

export class WebhookService {
  private readonly box: SecretBox;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly db: Db,
    private readonly opts: WebhookOptions,
  ) {
    this.box = new SecretBox(opts.authSecret);
  }

  get allowPrivate() {
    return this.opts.allowPrivate;
  }

  // ---- endpoints -------------------------------------------------------------------

  async create(input: {
    workspaceId: string;
    url: string;
    description: string | null;
    events: string[];
    createdBy: string | null;
  }): Promise<{ endpoint: Endpoint; secret: string }> {
    checkUrl(input.url, this.opts.allowPrivate);
    const secret = generateSecret();
    const [endpoint] = await this.db
      .insert(webhookEndpoint)
      .values({
        id: `wh_${crypto.randomUUID().replaceAll("-", "")}`,
        workspaceId: input.workspaceId,
        url: input.url,
        description: input.description,
        events: input.events,
        secretCiphertext: this.box.seal(secret),
        createdBy: input.createdBy,
      })
      .returning();
    if (!endpoint) throw new Error("insert returned nothing");
    return { endpoint, secret };
  }

  list(workspaceId: string): Promise<Endpoint[]> {
    return this.db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.workspaceId, workspaceId))
      .orderBy(desc(webhookEndpoint.createdAt));
  }

  async get(workspaceId: string, id: string): Promise<Endpoint | null> {
    const [row] = await this.db
      .select()
      .from(webhookEndpoint)
      .where(and(eq(webhookEndpoint.workspaceId, workspaceId), eq(webhookEndpoint.id, id)))
      .limit(1);
    return row ?? null;
  }

  async update(
    endpoint: Endpoint,
    patch: { url?: string; description?: string | null; events?: string[]; enabled?: boolean },
  ): Promise<Endpoint> {
    if (patch.url !== undefined) checkUrl(patch.url, this.opts.allowPrivate);
    const set: Partial<typeof webhookEndpoint.$inferInsert> = { updatedAt: new Date() };
    if (patch.url !== undefined) set.url = patch.url;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.events !== undefined) set.events = patch.events;
    if (patch.enabled === true) {
      Object.assign(set, { disabledAt: null, disabledReason: null, consecutiveFailures: 0 });
    } else if (patch.enabled === false && !endpoint.disabledAt) {
      Object.assign(set, { disabledAt: new Date(), disabledReason: "disabled by a user" });
    }
    const [row] = await this.db
      .update(webhookEndpoint)
      .set(set)
      .where(eq(webhookEndpoint.id, endpoint.id))
      .returning();
    return row ?? endpoint;
  }

  async remove(endpoint: Endpoint): Promise<void> {
    await this.db.delete(webhookEndpoint).where(eq(webhookEndpoint.id, endpoint.id));
  }

  /** Replaces the signing secret; the new one takes effect for the next attempt. */
  async rotateSecret(endpoint: Endpoint): Promise<string> {
    const secret = generateSecret();
    await this.db
      .update(webhookEndpoint)
      .set({ secretCiphertext: this.box.seal(secret), updatedAt: new Date() })
      .where(eq(webhookEndpoint.id, endpoint.id));
    return secret;
  }

  // ---- events ----------------------------------------------------------------------

  /**
   * Queues `type` for every enabled endpoint of the workspace that subscribes to it.
   * Never throws: a failure to queue is logged and must not break the caller.
   */
  async emit(workspaceId: string, type: string, data: Record<string, unknown>): Promise<number> {
    try {
      const endpoints = await this.db
        .select({ id: webhookEndpoint.id, events: webhookEndpoint.events })
        .from(webhookEndpoint)
        .where(
          and(eq(webhookEndpoint.workspaceId, workspaceId), isNull(webhookEndpoint.disabledAt)),
        );
      const targets = endpoints.filter((e) => subscribed(e.events, type));
      if (targets.length === 0) return 0;
      const payload: Envelope = { type, timestamp: new Date().toISOString(), data };
      const eventId = `evt_${crypto.randomUUID().replaceAll("-", "")}`;
      await this.db.insert(webhookDelivery).values(
        targets.map((t) => ({
          id: `whd_${crypto.randomUUID().replaceAll("-", "")}`,
          endpointId: t.id,
          eventId,
          eventType: type,
          payload: payload as unknown as Record<string, unknown>,
        })),
      );
      this.kick();
      return targets.length;
    } catch (error) {
      this.opts.log.error({ err: error, type }, "could not queue webhook event");
      return 0;
    }
  }

  /** Sends a `webhook.test` event to one endpoint now and returns the delivery. */
  async sendTest(endpoint: Endpoint): Promise<Delivery> {
    const payload: Envelope = {
      type: "webhook.test",
      timestamp: new Date().toISOString(),
      data: { endpoint_id: endpoint.id, message: "This is a test event from OpenSwar." },
    };
    const [row] = await this.db
      .insert(webhookDelivery)
      .values({
        id: `whd_${crypto.randomUUID().replaceAll("-", "")}`,
        endpointId: endpoint.id,
        eventId: `evt_${crypto.randomUUID().replaceAll("-", "")}`,
        eventType: payload.type,
        payload: payload as unknown as Record<string, unknown>,
        // Leased so the background dispatcher leaves it alone while we send it here.
        lockedUntil: new Date(Date.now() + LEASE_S * 1000),
      })
      .returning();
    if (!row) throw new Error("insert returned nothing");
    return this.attempt(row);
  }

  // ---- deliveries ------------------------------------------------------------------

  listDeliveries(
    endpointId: string,
    opts: { limit: number; status?: string; before?: { at: Date; id: string } | null },
  ): Promise<Delivery[]> {
    const where = [eq(webhookDelivery.endpointId, endpointId)];
    if (opts.status) where.push(eq(webhookDelivery.status, opts.status));
    if (opts.before) {
      where.push(
        sql`(${webhookDelivery.createdAt}, ${webhookDelivery.id}) < (${opts.before.at.toISOString()}::timestamptz, ${opts.before.id})`,
      );
    }
    return this.db
      .select()
      .from(webhookDelivery)
      .where(and(...where))
      .orderBy(desc(webhookDelivery.createdAt), desc(webhookDelivery.id))
      .limit(opts.limit);
  }

  async getDelivery(endpointId: string, id: string): Promise<Delivery | null> {
    const [row] = await this.db
      .select()
      .from(webhookDelivery)
      .where(and(eq(webhookDelivery.endpointId, endpointId), eq(webhookDelivery.id, id)))
      .limit(1);
    return row ?? null;
  }

  /** Sends a delivery again now (same event id), and returns the outcome. */
  async redeliver(delivery: Delivery): Promise<Delivery> {
    const [row] = await this.db
      .update(webhookDelivery)
      .set({ lockedUntil: new Date(Date.now() + LEASE_S * 1000) })
      .where(
        and(
          eq(webhookDelivery.id, delivery.id),
          sql`(${webhookDelivery.lockedUntil} is null or ${webhookDelivery.lockedUntil} < now())`,
        ),
      )
      .returning();
    if (!row) return delivery; // being sent right now
    return this.attempt(row, { manual: true });
  }

  /** Claims due deliveries and sends them; returns how many were attempted. */
  async dispatchDue(batch = 20): Promise<number> {
    const claimed = await this.db.execute<{ id: string }>(sql`
      update ${webhookDelivery}
      set locked_until = now() + make_interval(secs => ${LEASE_S})
      where id in (
        select id from ${webhookDelivery}
        where status = 'pending' and next_attempt_at <= now()
          and (locked_until is null or locked_until < now())
        order by next_attempt_at
        limit ${batch}
        for update skip locked
      )
      returning id`);
    const ids = [...claimed].map((r) => r.id);
    if (ids.length === 0) return 0;
    const rows = await this.db
      .select()
      .from(webhookDelivery)
      .where(inArray(webhookDelivery.id, ids));
    await Promise.all(rows.map((row) => this.attempt(row)));
    return rows.length;
  }

  /** Deletes finished deliveries older than `before`. */
  async prune(before: Date): Promise<number> {
    const removed = await this.db
      .delete(webhookDelivery)
      .where(and(ne(webhookDelivery.status, "pending"), lt(webhookDelivery.createdAt, before)))
      .returning({ id: webhookDelivery.id });
    return removed.length;
  }

  /** Starts the background dispatcher (and daily pruning). */
  start(): void {
    if (this.timer) return;
    const poll = this.opts.pollMs ?? 2000;
    let ticks = 0;
    const pruneEvery = Math.max(1, Math.round(86_400_000 / poll));
    this.timer = setInterval(() => {
      this.kick();
      if (ticks++ % pruneEvery === 0) {
        this.prune(new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86_400_000)).catch((error) =>
          this.opts.log.error({ err: error }, "webhook delivery pruning failed"),
        );
      }
    }, poll);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** Runs the dispatcher soon; coalesces calls made while it is already running. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          while ((await this.dispatchDue()) > 0) {}
        } while (this.again);
      } catch (error) {
        this.opts.log.error({ err: error }, "webhook dispatcher failed");
      } finally {
        this.running = null;
      }
    })();
  }

  /** Waits until queued work is done (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  // ---- sending ---------------------------------------------------------------------

  private async attempt(delivery: Delivery, opts: { manual?: boolean } = {}): Promise<Delivery> {
    const [endpoint] = await this.db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.id, delivery.endpointId))
      .limit(1);
    let result: AttemptResult;
    if (!endpoint) {
      result = { ok: false, status: null, error: "endpoint deleted", response: null };
    } else if (endpoint.disabledAt && !opts.manual && delivery.eventType !== "webhook.test") {
      result = { ok: false, status: null, error: "endpoint disabled", response: null };
    } else {
      result = await this.send(endpoint, delivery);
    }

    const attempts = delivery.attempts + 1;
    const now = new Date();
    const giveUp =
      !result.ok &&
      (opts.manual ||
        delivery.eventType === "webhook.test" ||
        result.error === "endpoint deleted" ||
        result.error === "endpoint disabled" ||
        attempts >= RETRY_SCHEDULE_S.length);
    // A manual resend that fails leaves a still-scheduled delivery on its schedule.
    let status = "pending";
    if (result.ok) status = "succeeded";
    else if (giveUp && !(opts.manual && delivery.status === "pending")) status = "failed";
    const delay = RETRY_SCHEDULE_S[attempts] ?? 0;
    const [row] = await this.db
      .update(webhookDelivery)
      .set({
        status,
        attempts,
        lockedUntil: null,
        lastStatusCode: result.status,
        lastError: result.error,
        lastResponse: result.response,
        ...(result.ok ? { deliveredAt: now } : {}),
        ...(status === "pending" && !opts.manual
          ? { nextAttemptAt: new Date(now.getTime() + delay * 1000) }
          : {}),
      })
      .where(eq(webhookDelivery.id, delivery.id))
      .returning();

    if (endpoint && delivery.eventType !== "webhook.test") {
      if (result.ok) {
        if (endpoint.consecutiveFailures > 0) {
          await this.db
            .update(webhookEndpoint)
            .set({ consecutiveFailures: 0 })
            .where(eq(webhookEndpoint.id, endpoint.id));
        }
      } else if (status === "failed" && !opts.manual && !endpoint.disabledAt) {
        await this.recordFailure(endpoint.id);
      }
    }
    return row ?? delivery;
  }

  private async recordFailure(endpointId: string): Promise<void> {
    const [row] = await this.db
      .update(webhookEndpoint)
      .set({ consecutiveFailures: sql`${webhookEndpoint.consecutiveFailures} + 1` })
      .where(eq(webhookEndpoint.id, endpointId))
      .returning({ failures: webhookEndpoint.consecutiveFailures });
    if (row && row.failures >= DISABLE_AFTER) {
      await this.db
        .update(webhookEndpoint)
        .set({
          disabledAt: new Date(),
          disabledReason: `${row.failures} deliveries in a row failed after every retry`,
        })
        .where(and(eq(webhookEndpoint.id, endpointId), isNull(webhookEndpoint.disabledAt)));
      this.opts.log.warn({ endpointId }, "webhook endpoint disabled after repeated failures");
    }
  }

  private send(endpoint: Endpoint, delivery: Delivery): Promise<AttemptResult> {
    let url: URL;
    let secret: string;
    try {
      url = checkUrl(endpoint.url, this.opts.allowPrivate);
      secret = this.box.open(endpoint.secretCiphertext);
    } catch (error) {
      const message =
        error instanceof UnsafeUrlError ? error.message : "could not read signing secret";
      return Promise.resolve({ ok: false, status: null, error: message, response: null });
    }
    const body = JSON.stringify(delivery.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const request = url.protocol === "https:" ? https.request : http.request;

    return new Promise((resolve) => {
      let settled = false;
      const done = (r: AttemptResult) => {
        if (settled) return;
        settled = true;
        resolve(r);
      };
      const req = request(
        url,
        {
          method: "POST",
          lookup: guardedLookup(this.opts.allowPrivate) as never,
          timeout: TIMEOUT_MS,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
            "user-agent": "OpenSwar-Webhooks/1.0",
            "webhook-id": delivery.eventId,
            "webhook-timestamp": String(timestamp),
            "webhook-signature": sign(secret, delivery.eventId, timestamp, body),
          },
        },
        (res) => {
          const parts: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            if (size < RESPONSE_SNIPPET) parts.push(chunk);
            size += chunk.length;
            if (size > 64 * 1024) res.destroy(); // enough; the status is what counts
          });
          const finish = () => {
            const status = res.statusCode ?? 0;
            const ok = status >= 200 && status < 300;
            done({
              ok,
              status,
              error: ok ? null : `HTTP ${status}`,
              response: Buffer.concat(parts).toString("utf8").slice(0, RESPONSE_SNIPPET) || null,
            });
          };
          res.on("end", finish);
          res.on("close", finish);
          res.on("error", finish);
        },
      );
      req.on("timeout", () => req.destroy(new Error(`timed out after ${TIMEOUT_MS / 1000}s`)));
      req.on("error", (error) =>
        done({ ok: false, status: null, error: error.message.slice(0, 300), response: null }),
      );
      req.end(body);
    });
  }
}

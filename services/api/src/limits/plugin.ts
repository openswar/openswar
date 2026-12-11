// SPDX-License-Identifier: AGPL-3.0-or-later
// Rate limits, concurrency caps and monthly quotas (E5).
//
//  * Rate limit: requests per minute per credential (API key, or signed-in user).
//  * Concurrency: inference requests in flight per workspace; the rest get 429 at once
//    rather than queueing behind a busy worker.
//  * Fair queuing: with `queue`, inference requests beyond the replica's capacity wait,
//    served workspace by workspace (see fair-queue.ts), and get 503 when the wait is too long.
//  * Quotas: monthly TTS characters and STT audio seconds per workspace. With usage metering
//    the counters are re-read from ClickHouse every minute (so realtime-gateway sessions
//    count too) and requests in between are added locally; without it they are counted here.
//
// Operators can override any of these for one workspace (`workspaceLimits`), and workspace
// admins can cap single API keys (requests per minute and monthly quotas, counted per key)
// on top of the workspace's limits.
//
// Local and static-key callers (single-user installs, break-glass) are never limited.
import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type { Problem } from "../app.js";
import type { KeyLimits } from "../auth/api-keys.js";
import type { Principal } from "../auth/principal.js";
import type { UsageKind, UsageStore } from "../usage/store.js";
import { type FairQueue, QueueRejectedError } from "./fair-queue.js";
import type { LimitStore } from "./store.js";

export type QuotaKind = "tts" | "stt";

/** Operator overrides for one workspace: null = instance default, 0 = unlimited. */
export interface LimitOverrides {
  requestsPerMinute: number | null;
  concurrency: number | null;
  ttsCharacters: number | null;
  sttSeconds: number | null;
}

export interface LimitsOptions {
  store: LimitStore;
  /** Requests per minute per credential; 0 = unlimited. */
  requestsPerMinute: number;
  /** Inference requests in flight per workspace; 0 = unlimited. */
  concurrency: number;
  /** Monthly allowance per workspace; 0 = unlimited. */
  quotas: { ttsCharacters: number; sttSeconds: number };
  /** Looks up a workspace's overrides (cached here for OVERRIDES_TTL_MS). */
  workspaceLimits?: (workspaceId: string) => Promise<LimitOverrides | null>;
  usageStore?: UsageStore;
  /** Shares this replica's inference capacity fairly between workspaces. */
  queue?: FairQueue;
  now?: () => Date;
}

export interface QuotaStatus {
  limit: number | null;
  used: number;
  resets_at: string;
}

export interface LimitsStatus {
  requests_per_minute: number | null;
  concurrency: number | null;
  quotas: { tts_characters: QuotaStatus; stt_seconds: QuotaStatus };
  /** Whether an operator changed this workspace's limits from the instance defaults. */
  overridden: boolean;
  /** Caps of the calling API key, when it has any. */
  key: {
    requests_per_minute: number | null;
    quotas: { tts_characters: QuotaStatus; stt_seconds: QuotaStatus };
  } | null;
}

export interface Limits {
  /** Counts usage toward the workspace's (and key's) quota (WebSocket sessions call this). */
  consume(principal: Principal, kind: UsageKind, characters: number, seconds: number): void;
  status(workspaceId: string, principal?: Principal): Promise<LimitsStatus>;
  /** Drops cached overrides of a workspace so changes apply at once on this replica. */
  invalidate(workspaceId: string): void;
}

declare module "fastify" {
  interface FastifyInstance {
    limits: Limits | null;
  }
  interface FastifyContextConfig {
    /** Inference kind for concurrency and quota checks; defaults to the `meter` kind. */
    inference?: QuotaKind;
    /** false: check the quota but take no concurrency slot (e.g. session authorization). */
    concurrency?: boolean;
  }
  interface FastifyRequest {
    limitLease: { key: string; id: string } | null;
    /** Frees this request's slot in the fair queue, or cancels its wait. */
    queueRelease: (() => void) | null;
  }
}

const MINUTE = 60_000;
const LEASE_MS = 30 * MINUTE;
const RESEED_MS = MINUTE;
export const OVERRIDES_TTL_MS = 30_000;

export const quotaKindOf = (kind: UsageKind): QuotaKind => (kind.startsWith("tts") ? "tts" : "stt");

/** The tighter of two limits where 0 or null means unlimited. */
export function tighter(a: number | null, b: number | null): number {
  if (!a) return b ?? 0;
  if (!b) return a;
  return Math.min(a, b);
}

function workspaceOf(p: Principal | undefined): string | null {
  if (!p) return null;
  if (p.kind === "api_key") return p.workspaceId;
  if (p.kind === "user") return p.workspaceId;
  return null;
}

function credentialOf(p: Principal): string | null {
  if (p.kind === "api_key") return `key:${p.keyId}`;
  if (p.kind === "user") return `user:${p.userId}`;
  return null;
}

const keyLimitsOf = (p: Principal | undefined): (KeyLimits & { keyId: string }) | null =>
  p?.kind === "api_key" && p.limits ? { ...p.limits, keyId: p.keyId } : null;

const keyQuota = (limits: KeyLimits | null, k: QuotaKind) =>
  (k === "tts" ? limits?.ttsCharacters : limits?.sttSeconds) ?? 0;

function monthBounds(now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const label = start.toISOString().slice(0, 7);
  return { start, end, label };
}

function tooMany(
  reply: FastifyReply,
  type: "rate_limited" | "concurrency_limited" | "quota_exceeded",
  detail: string,
  retryAfterS?: number,
) {
  const titles = {
    rate_limited: "Too many requests",
    concurrency_limited: "Too many concurrent requests",
    quota_exceeded: "Quota exceeded",
  };
  const body: Problem = {
    type: `https://swar.dev/problems/${type}`,
    title: titles[type],
    status: 429,
    detail,
  };
  if (retryAfterS !== undefined) reply.header("retry-after", String(Math.max(1, retryAfterS)));
  return reply.status(429).type("application/problem+json").send(body);
}

function overloaded(reply: FastifyReply, detail: string, retryAfterS: number) {
  const body: Problem = {
    type: "https://swar.dev/problems/overloaded",
    title: "Server busy",
    status: 503,
    detail,
  };
  reply.header("retry-after", String(retryAfterS));
  return reply.status(503).type("application/problem+json").send(body);
}

interface Effective {
  rpm: number;
  concurrency: number;
  tts: number;
  stt: number;
  overridden: boolean;
}

/** Whose quota a counter tracks: a workspace, or one API key in it. */
type Scope = { ws: string; keyId?: string };

export const limitsPlugin = fp<LimitsOptions>(
  async (app, opts) => {
    const { store } = opts;
    const now = () => opts.now?.() ?? new Date();
    const seeding = new Map<string, Promise<number>>();
    const cache = new Map<string, { value: Effective; expires: number }>();

    const defaults = (): Effective => ({
      rpm: opts.requestsPerMinute,
      concurrency: opts.concurrency,
      tts: opts.quotas.ttsCharacters,
      stt: opts.quotas.sttSeconds,
      overridden: false,
    });

    /** Instance defaults with the workspace's overrides applied. */
    async function effective(ws: string | null): Promise<Effective> {
      if (!ws || !opts.workspaceLimits) return defaults();
      const hit = cache.get(ws);
      if (hit && hit.expires > Date.now()) return hit.value;
      const base = defaults();
      let value = base;
      try {
        const o = await opts.workspaceLimits(ws);
        if (o) {
          value = {
            rpm: o.requestsPerMinute ?? base.rpm,
            concurrency: o.concurrency ?? base.concurrency,
            tts: o.ttsCharacters ?? base.tts,
            stt: o.sttSeconds ?? base.stt,
            overridden: true,
          };
        }
      } catch (err) {
        // Fall back to the defaults rather than failing every request.
        app.log.warn({ err, ws }, "could not read workspace limits");
      }
      cache.set(ws, { value, expires: Date.now() + OVERRIDES_TTL_MS });
      return value;
    }

    const allowanceOf = (e: Effective, k: QuotaKind) => (k === "tts" ? e.tts : e.stt);
    const counterKey = (scope: Scope, k: QuotaKind, label: string) =>
      scope.keyId ? `quota:key:${scope.keyId}:${label}:${k}` : `quota:${scope.ws}:${label}:${k}`;

    /** Usage so far this month, from the counter or (re)seeded from metered usage. */
    async function used(scope: Scope, k: QuotaKind): Promise<number> {
      const { start, end, label } = monthBounds(now());
      const key = counterKey(scope, k, label);
      const current = await store.get(key);
      if (current !== null) return current;
      const untilMonthEnd = end.getTime() - now().getTime() + 2 * 24 * 3_600_000;
      if (!opts.usageStore) return store.seed(key, 0, untilMonthEnd);
      const usageStore = opts.usageStore;
      let pending = seeding.get(key);
      if (!pending) {
        pending = (async () => {
          const buckets = await usageStore.summary({
            workspaceId: scope.ws,
            ...(scope.keyId ? { apiKeyId: scope.keyId } : {}),
            from: start,
            to: end,
            granularity: "day",
          });
          const total = buckets
            .filter((b) => quotaKindOf(b.kind) === k)
            .reduce((sum, b) => sum + (k === "tts" ? b.characters : b.audioSeconds), 0);
          return store.seed(key, total, RESEED_MS);
        })().finally(() => seeding.delete(key));
        seeding.set(key, pending);
      }
      return pending;
    }

    function count(scope: Scope, k: QuotaKind, amount: number) {
      const { end, label } = monthBounds(now());
      // With metering, a missing counter is re-read from ClickHouse (which has this event).
      store
        .add(
          counterKey(scope, k, label),
          amount,
          end.getTime() - now().getTime(),
          !!opts.usageStore,
        )
        .catch((err) => app.log.warn({ err }, "quota counter update failed"));
    }

    const round = (n: number) => Math.round(n * 1000) / 1000;

    const limits: Limits = {
      consume(principal, kind, characters, seconds) {
        const ws = workspaceOf(principal);
        const k = quotaKindOf(kind);
        const amount = k === "tts" ? characters : seconds;
        if (!ws || amount <= 0) return;
        const caps = keyLimitsOf(principal);
        if (caps && keyQuota(caps, k)) count({ ws, keyId: caps.keyId }, k, amount);
        void effective(ws).then((e) => {
          if (allowanceOf(e, k)) count({ ws }, k, amount);
        });
      },
      async status(ws, principal) {
        const e = await effective(ws);
        const { end } = monthBounds(now());
        const one = async (scope: Scope, limit: number, k: QuotaKind): Promise<QuotaStatus> => ({
          limit: limit || null,
          used: limit ? round(await used(scope, k)) : 0,
          resets_at: end.toISOString(),
        });
        const caps = keyLimitsOf(principal);
        return {
          requests_per_minute: e.rpm || null,
          concurrency: e.concurrency || null,
          quotas: {
            tts_characters: await one({ ws }, e.tts, "tts"),
            stt_seconds: await one({ ws }, e.stt, "stt"),
          },
          overridden: e.overridden,
          key: caps
            ? {
                requests_per_minute: caps.requestsPerMinute,
                quotas: {
                  tts_characters: await one(
                    { ws, keyId: caps.keyId },
                    keyQuota(caps, "tts"),
                    "tts",
                  ),
                  stt_seconds: await one({ ws, keyId: caps.keyId }, keyQuota(caps, "stt"), "stt"),
                },
              }
            : null,
        };
      },
      invalidate(ws) {
        cache.delete(ws);
      },
    };
    app.decorate("limits", limits);
    app.decorateRequest("limitLease", null);
    app.decorateRequest("queueRelease", null);

    const release = async (request: FastifyRequest) => {
      request.queueRelease?.();
      request.queueRelease = null;
      const lease = request.limitLease;
      if (!lease) return;
      request.limitLease = null;
      await store.release(lease.key, lease.id).catch(() => {});
    };

    app.addHook("onRequest", async (request, reply) => {
      if (reply.sent || !request.principal) return;
      const credential = credentialOf(request.principal);
      const ws = workspaceOf(request.principal);
      if (!credential) return;
      const e = await effective(ws);
      const caps = keyLimitsOf(request.principal);

      const rpm = tighter(e.rpm, caps?.requestsPerMinute ?? null);
      if (rpm) {
        const { count, resetMs } = await store.hit(`rpm:${credential}`, MINUTE);
        reply
          .header("x-ratelimit-limit-requests", String(rpm))
          .header("x-ratelimit-remaining-requests", String(Math.max(0, rpm - count)))
          .header("x-ratelimit-reset-requests", `${Math.ceil(resetMs / 1000)}s`);
        if (count > rpm) {
          return tooMany(
            reply,
            "rate_limited",
            `Rate limit of ${rpm} requests per minute reached.`,
            Math.ceil(resetMs / 1000),
          );
        }
      }

      const config = request.routeOptions.config;
      const kind = config.inference ?? (config.meter ? quotaKindOf(config.meter) : undefined);
      if (!kind || !ws) return;
      const unit = kind === "tts" ? "characters" : "seconds of audio";
      const resets = monthBounds(now()).end;
      const retry = Math.ceil((resets.getTime() - now().getTime()) / 1000);

      // The workspace's quota, then the key's own; the header shows the tighter remainder.
      let remaining: number | null = null;
      const allowance = allowanceOf(e, kind);
      if (allowance) {
        const spent = await used({ ws }, kind);
        remaining = Math.max(0, Math.floor(allowance - spent));
        if (spent >= allowance) {
          reply.header("x-swar-quota-remaining", "0");
          return tooMany(
            reply,
            "quota_exceeded",
            `This workspace has used its monthly ${kind.toUpperCase()} quota of ${allowance} ${unit}; it resets ${resets.toISOString()}.`,
            retry,
          );
        }
      }
      const keyAllowance = keyQuota(caps, kind);
      if (caps && keyAllowance) {
        const spent = await used({ ws, keyId: caps.keyId }, kind);
        const left = Math.max(0, Math.floor(keyAllowance - spent));
        remaining = remaining === null ? left : Math.min(remaining, left);
        if (spent >= keyAllowance) {
          reply.header("x-swar-quota-remaining", "0");
          return tooMany(
            reply,
            "quota_exceeded",
            `This API key has used its monthly ${kind.toUpperCase()} quota of ${keyAllowance} ${unit}; it resets ${resets.toISOString()}.`,
            retry,
          );
        }
      }
      if (remaining !== null) reply.header("x-swar-quota-remaining", String(remaining));

      // WebSocket sessions are long-lived and not counted toward concurrency here.
      if (
        e.concurrency &&
        config.concurrency !== false &&
        request.headers.upgrade?.toLowerCase() !== "websocket"
      ) {
        const key = `inflight:${ws}`;
        if (!(await store.acquire(key, request.id, e.concurrency, LEASE_MS))) {
          return tooMany(
            reply,
            "concurrency_limited",
            `This workspace already has ${e.concurrency} requests in progress.`,
            1,
          );
        }
        request.limitLease = { key, id: request.id };
      }

      // Wait for this replica's capacity, after every check that would refuse at once.
      const queue = opts.queue;
      if (
        queue &&
        config.concurrency !== false &&
        request.headers.upgrade?.toLowerCase() !== "websocket"
      ) {
        const abort = new AbortController();
        request.queueRelease = () => abort.abort();
        const started = Date.now();
        const waits = !queue.hasRoom();
        try {
          request.queueRelease = await queue.acquire(ws, abort.signal);
        } catch (error) {
          request.queueRelease = null;
          await release(request);
          if (!(error instanceof QueueRejectedError)) throw error;
          return overloaded(reply, error.message, error.reason === "timeout" ? 5 : 2);
        }
        if (abort.signal.aborted) {
          // The client left just as a slot was granted.
          await release(request);
          return;
        }
        if (waits) reply.header("x-swar-queue-ms", String(Date.now() - started));
      }
    });
    app.addHook("onResponse", async (request) => release(request));
    app.addHook("onRequestAbort", async (request) => release(request));

    // Quotas count successful usage; WebSocket routes call `consume` themselves.
    app.addHook("onResponse", async (request, reply) => {
      const kind = request.routeOptions.config.meter;
      if (!kind || reply.statusCode >= 400 || !request.usage || !request.principal) return;
      limits.consume(request.principal, kind, request.usage.characters, request.usage.audioSeconds);
    });
    app.addHook("onClose", async () => store.close());
  },
  { name: "swar-limits", dependencies: ["swar-principal"] },
);

// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit log: an append-only record of security-relevant actions in Postgres.
//
// Routes record with `request.audit(action, …)`, which fills in the actor (from the
// request's principal), IP, user agent and request id. Better Auth hooks (sign-ins, member
// and invitation changes) run inside the /api/auth/* handler, which binds the request with
// `auditContext` so those hooks can attribute their events the same way.
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, gte, isNull, lt, or, type SQL } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { Principal } from "../auth/principal.js";
import type { Db } from "../db/client.js";
import { apiKey, auditEvent, serviceAccount, user } from "../db/schema.js";

export type ActorType = "user" | "api_key" | "operator" | "system" | "anonymous";

export interface Actor {
  type: ActorType;
  id: string | null;
  label: string | null;
}

export interface AuditEntry {
  action: string;
  workspaceId: string | null;
  actor: Actor;
  target?: { type: string; id: string } | undefined;
  metadata?: Record<string, unknown> | undefined;
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
  requestId?: string | null | undefined;
}

export interface AuditRecord {
  id: string;
  created_at: string;
  workspace_id: string | null;
  action: string;
  actor: Actor;
  target: { type: string; id: string } | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

export interface AuditQuery {
  /** A workspace id, or null for instance-level events; undefined means every workspace. */
  workspaceId?: string | null;
  action?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
  after?: { at: Date; id: string } | null;
  limit: number;
}

/** The request being handled, for Better Auth hooks that run inside it. */
export const auditContext = new AsyncLocalStorage<FastifyRequest>();

export const encodeCursor = (r: { created_at: string; id: string }) =>
  Buffer.from(`${r.created_at}|${r.id}`).toString("base64url");

export function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const date = new Date(at ?? "");
  return id && !Number.isNaN(date.getTime()) ? { at: date, id } : null;
}

const userAgentOf = (request: FastifyRequest) => {
  const ua = request.headers["user-agent"];
  return typeof ua === "string" ? ua.slice(0, 512) : null;
};

export class AuditLog {
  /** Called after each event is stored (webhooks forward them as `audit.<action>`). */
  private readonly listeners: ((record: AuditRecord) => void)[] = [];

  constructor(private readonly db: Db) {}

  onWrite(listener: (record: AuditRecord) => void): void {
    this.listeners.push(listener);
  }

  async write(entry: AuditEntry): Promise<void> {
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await this.db.insert(auditEvent).values({
      id,
      createdAt,
      workspaceId: entry.workspaceId,
      actorType: entry.actor.type,
      actorId: entry.actor.id,
      actorLabel: entry.actor.label,
      action: entry.action,
      targetType: entry.target?.type ?? null,
      targetId: entry.target?.id ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
      userAgent: entry.userAgent ?? null,
      requestId: entry.requestId ?? null,
    });
    if (this.listeners.length === 0) return;
    const record: AuditRecord = {
      id,
      created_at: createdAt.toISOString(),
      workspace_id: entry.workspaceId,
      action: entry.action,
      actor: entry.actor,
      target: entry.target ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
      user_agent: entry.userAgent ?? null,
      request_id: entry.requestId ?? null,
    };
    for (const listener of this.listeners) listener(record);
  }

  /** Who is acting: a user (labelled with their email) or an API key (with its name). */
  async actorOf(principal: Principal | null | undefined): Promise<Actor> {
    if (!principal) return { type: "anonymous", id: null, label: null };
    switch (principal.kind) {
      case "user": {
        const [row] = await this.db
          .select({ email: user.email })
          .from(user)
          .where(eq(user.id, principal.userId))
          .limit(1);
        return { type: "user", id: principal.userId, label: row?.email ?? null };
      }
      case "api_key": {
        const [row] = await this.db
          .select({ name: apiKey.name, prefix: apiKey.prefix, account: serviceAccount.name })
          .from(apiKey)
          .leftJoin(serviceAccount, eq(serviceAccount.id, apiKey.serviceAccountId))
          .where(eq(apiKey.id, principal.keyId))
          .limit(1);
        const key = row ? `${row.name} (${row.prefix}…)` : null;
        return {
          type: "api_key",
          id: principal.keyId,
          label: row?.account ? `${row.account} / ${key}` : key,
        };
      }
      case "static":
        return { type: "operator", id: null, label: "instance API key" };
      default:
        return { type: "anonymous", id: null, label: null };
    }
  }

  /** Records an action taken by the request's caller. Never fails the request. */
  async fromRequest(
    request: FastifyRequest,
    action: string,
    opts: {
      target?: { type: string; id: string };
      metadata?: Record<string, unknown>;
      workspaceId?: string | null;
      actor?: Actor;
    } = {},
  ): Promise<void> {
    try {
      await this.write({
        action,
        workspaceId:
          opts.workspaceId !== undefined
            ? opts.workspaceId
            : (request.principal?.workspaceId ?? null),
        actor: opts.actor ?? (await this.actorOf(request.principal)),
        target: opts.target,
        metadata: opts.metadata,
        ip: request.ip,
        userAgent: userAgentOf(request),
        requestId: request.id,
      });
    } catch (error) {
      request.log.error({ err: error, action }, "could not write audit event");
    }
  }

  async list(q: AuditQuery): Promise<AuditRecord[]> {
    const where: SQL[] = [];
    if (q.workspaceId === null) where.push(isNull(auditEvent.workspaceId));
    else if (q.workspaceId !== undefined) where.push(eq(auditEvent.workspaceId, q.workspaceId));
    if (q.action) where.push(eq(auditEvent.action, q.action));
    if (q.actorId) where.push(eq(auditEvent.actorId, q.actorId));
    if (q.from) where.push(gte(auditEvent.createdAt, q.from));
    if (q.to) where.push(lt(auditEvent.createdAt, q.to));
    if (q.after) {
      const keyset = or(
        lt(auditEvent.createdAt, q.after.at),
        and(eq(auditEvent.createdAt, q.after.at), lt(auditEvent.id, q.after.id)),
      );
      if (keyset) where.push(keyset);
    }
    const rows = await this.db
      .select()
      .from(auditEvent)
      .where(and(...where))
      .orderBy(desc(auditEvent.createdAt), desc(auditEvent.id))
      .limit(q.limit);
    return rows.map((r) => ({
      id: r.id,
      created_at: r.createdAt.toISOString(),
      workspace_id: r.workspaceId,
      action: r.action,
      actor: { type: r.actorType as ActorType, id: r.actorId, label: r.actorLabel },
      target: r.targetType && r.targetId ? { type: r.targetType, id: r.targetId } : null,
      metadata: r.metadata,
      ip: r.ip,
      user_agent: r.userAgent,
      request_id: r.requestId,
    }));
  }

  /** Every matching event, newest first, read in pages. */
  async *all(q: Omit<AuditQuery, "after" | "limit">, page = 1000): AsyncGenerator<AuditRecord> {
    let after: { at: Date; id: string } | null = null;
    for (;;) {
      const rows = await this.list({ ...q, after, limit: page });
      yield* rows;
      const last = rows.at(-1);
      if (rows.length < page || !last) return;
      after = { at: new Date(last.created_at), id: last.id };
    }
  }

  /** Deletes events older than `before`; returns how many were removed. */
  async prune(before: Date): Promise<number> {
    const removed = await this.db
      .delete(auditEvent)
      .where(lt(auditEvent.createdAt, before))
      .returning({ id: auditEvent.id });
    return removed.length;
  }
}

/**
 * One CSV line (RFC 4180 quoting). Cells that a spreadsheet would run as a formula
 * (starting with = + - @ or a control character) are prefixed with an apostrophe.
 */
export function csvRow(values: readonly (string | null | undefined)[]): string {
  return values
    .map((v) => {
      const raw = v ?? "";
      const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    })
    .join(",");
}

export const CSV_COLUMNS = [
  "created_at",
  "id",
  "workspace_id",
  "action",
  "actor_type",
  "actor_id",
  "actor_label",
  "target_type",
  "target_id",
  "ip",
  "user_agent",
  "request_id",
  "metadata",
] as const;

export const toCsv = (r: AuditRecord) =>
  csvRow([
    r.created_at,
    r.id,
    r.workspace_id,
    r.action,
    r.actor.type,
    r.actor.id,
    r.actor.label,
    r.target?.type,
    r.target?.id,
    r.ip,
    r.user_agent,
    r.request_id,
    JSON.stringify(r.metadata),
  ]);

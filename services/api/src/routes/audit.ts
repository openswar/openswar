// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading and exporting the audit log, and `request.audit(...)` for routes that record.
import { Readable } from "node:stream";
import fp from "fastify-plugin";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  type Actor,
  type AuditLog,
  type AuditQuery,
  CSV_COLUMNS,
  decodeCursor,
  encodeCursor,
  toCsv,
} from "../audit/log.js";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Records an audit event for this request's caller (no-op without a database). */
    audit(
      action: string,
      opts?: {
        target?: { type: string; id: string };
        metadata?: Record<string, unknown>;
        workspaceId?: string | null;
        actor?: Actor;
      },
    ): Promise<void>;
  }
}

export const auditPlugin = fp<{ log?: AuditLog }>(
  async (app, { log }) => {
    app.decorateRequest("audit", async function (action, opts) {
      if (log) await log.fromRequest(this, action, opts);
    });
  },
  { name: "swar-audit" },
);

const Event = z.object({
  id: z.string(),
  created_at: z.iso.datetime(),
  workspace_id: z.string().nullable(),
  action: z.string(),
  actor: z.object({
    type: z.enum(["user", "api_key", "operator", "system", "anonymous"]),
    id: z.string().nullable(),
    label: z.string().nullable(),
  }),
  target: z.object({ type: z.string(), id: z.string() }).nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  user_agent: z.string().nullable(),
  request_id: z.string().nullable(),
});

const Filters = z.object({
  action: z.string().max(100).optional().describe("Only this action, e.g. api_key.created"),
  actor_id: z.string().max(100).optional(),
  from: z.iso.datetime({ offset: true }).optional().describe("Inclusive start time"),
  to: z.iso.datetime({ offset: true }).optional().describe("Exclusive end time"),
  workspace_id: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Instance API key only: one workspace, or 'instance' for events outside any workspace",
    ),
});

export const auditRoutes =
  (db: Db, log: AuditLog): FastifyPluginAsyncZod =>
  async (app) => {
    /** The workspace whose events the caller may read (undefined: all, for operators). */
    async function scopeOf(
      request: Parameters<typeof currentWorkspace>[1],
      requested: string | undefined,
    ): Promise<string | null | undefined> {
      const p = request.principal;
      if (p.kind === "static") {
        return requested === "instance" ? null : requested;
      }
      const ws = await currentWorkspace(db, request, { admin: false, can: NEEDS.auditLog });
      if (requested && requested !== ws.id) {
        throw new HttpError(403, "This credential can only read its own workspace's audit log.");
      }
      return ws.id;
    }

    const query = (f: z.infer<typeof Filters>, workspaceId: string | null | undefined) =>
      ({
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(f.action ? { action: f.action } : {}),
        ...(f.actor_id ? { actorId: f.actor_id } : {}),
        ...(f.from ? { from: new Date(f.from) } : {}),
        ...(f.to ? { to: new Date(f.to) } : {}),
      }) satisfies Omit<AuditQuery, "limit">;

    app.get(
      "/v1/audit-log",
      {
        config: { scope: "audit" },
        schema: {
          tags: ["audit"],
          summary: "Audit events of the workspace, newest first",
          description:
            "Sign-ins (and failed sign-ins, at instance level), API key, token, member, " +
            "invitation, history and pronunciation changes. Readable by workspace owners and " +
            "admins, API keys with the `audit` scope, and instance API keys (all workspaces).",
          querystring: Filters.extend({
            limit: z.coerce.number().int().min(1).max(200).default(50),
            cursor: z.string().max(300).optional().describe("next_cursor from the previous page"),
          }),
          response: {
            200: z.object({ data: z.array(Event), next_cursor: z.string().nullable() }),
          },
        },
      },
      async (request) => {
        const q = request.query;
        const after = q.cursor ? decodeCursor(q.cursor) : null;
        if (q.cursor && !after) throw new HttpError(400, "Invalid cursor.");
        const workspaceId = await scopeOf(request, q.workspace_id);
        const rows = await log.list({ ...query(q, workspaceId), after, limit: q.limit + 1 });
        const page = rows.slice(0, q.limit);
        const last = page.at(-1);
        return {
          data: page,
          next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null,
        };
      },
    );

    app.get(
      "/v1/audit-log/export",
      {
        config: { scope: "audit" },
        schema: {
          tags: ["audit"],
          summary: "Export audit events for a SIEM (JSON Lines or CSV)",
          description:
            "Streams every matching event, newest first: one JSON object per line " +
            "(format=jsonl, the default; same fields as /v1/audit-log) or CSV with a header row. " +
            "Exports are themselves recorded as audit_log.exported.",
          querystring: Filters.extend({ format: z.enum(["jsonl", "csv"]).default("jsonl") }),
        },
      },
      async (request, reply) => {
        const q = request.query;
        const workspaceId = await scopeOf(request, q.workspace_id);
        await request.audit("audit_log.exported", {
          metadata: {
            format: q.format,
            ...(q.from ? { from: q.from } : {}),
            ...(q.to ? { to: q.to } : {}),
            ...(q.action ? { action: q.action } : {}),
          },
          ...(workspaceId !== undefined ? { workspaceId } : {}),
        });
        const events = log.all(query(q, workspaceId));
        async function* lines() {
          if (q.format === "csv") yield `${CSV_COLUMNS.join(",")}\r\n`;
          for await (const e of events) {
            yield q.format === "csv" ? `${toCsv(e)}\r\n` : `${JSON.stringify(e)}\n`;
          }
        }
        const stamp = new Date().toISOString().slice(0, 10);
        return reply
          .header(
            "content-type",
            q.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson",
          )
          .header("content-disposition", `attachment; filename="audit-${stamp}.${q.format}"`)
          .header("cache-control", "no-store")
          .send(Readable.from(lines()));
      },
    );
  };

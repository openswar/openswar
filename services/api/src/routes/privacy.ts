// SPDX-License-Identifier: AGPL-3.0-or-later
// Data privacy for a workspace (E7): history retention, a full data export and deletion.
import { asc, eq } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import {
  apiKey,
  auditEvent,
  generation,
  invitation,
  member,
  organization,
  pronunciationDictionary,
  serviceAccount,
  user,
  webhookEndpoint,
  workspaceLimits,
} from "../db/schema.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";
import type { PrivacyStore } from "../privacy/store.js";
import type { UsageStore } from "../usage/store.js";

const Privacy = z.object({
  history_retention_days: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .nullable()
    .describe("null = keep history until deleted; 0 = keep nothing; N = delete after N days"),
  updated_at: z.iso.datetime().nullable(),
});

async function ownerWorkspace(db: Db, request: Parameters<typeof currentWorkspace>[1]) {
  const ws = await currentWorkspace(db, request, { admin: true });
  if (!(ws.role ?? "").split(",").includes("owner"))
    throw new HttpError(403, "Only the workspace owner can do this.");
  return ws;
}

export const privacyRoutes =
  (db: Db, privacy: PrivacyStore, usage?: UsageStore): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["workspace"];

    app.get(
      "/v1/workspace/privacy",
      {
        schema: {
          tags,
          summary: "Privacy settings of the workspace",
          response: { 200: Privacy },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.privacy });
        return {
          history_retention_days: await privacy.retentionDays(ws.id),
          updated_at: (await privacy.updatedAt(ws.id))?.toISOString() ?? null,
        };
      },
    );

    app.put(
      "/v1/workspace/privacy",
      {
        schema: {
          tags,
          summary: "Change the workspace's privacy settings",
          description:
            "History retention: `null` keeps generations and transcripts until deleted, `0` keeps " +
            "nothing (zero retention: nothing is stored, and existing items are deleted), and " +
            "`N` deletes items older than N days. Items past the limit are deleted at once and then daily.",
          body: z.object({ history_retention_days: Privacy.shape.history_retention_days }),
          response: { 200: Privacy },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.privacy });
        const days = request.body.history_retention_days;
        const previous = await privacy.retentionDays(ws.id);
        const at = await privacy.setRetentionDays(ws.id, days);
        if (days !== null) await privacy.prune(new Date(), ws.id);
        await request.audit("workspace.privacy_updated", {
          workspaceId: ws.id,
          target: { type: "workspace", id: ws.id },
          metadata: { history_retention_days: days, previous_history_retention_days: previous },
        });
        return { history_retention_days: days, updated_at: at.toISOString() };
      },
    );

    app.get(
      "/v1/workspace/export",
      {
        schema: {
          tags,
          summary: "Download everything the workspace holds (owner)",
          description:
            "A JSON file with the workspace, members, invitations, API keys and service accounts " +
            "(without secrets), webhooks (without signing secrets), pronunciation dictionaries, " +
            "limits, audit events, and history with transcripts. Stored audio is not included; " +
            "download it from `/v1/history/{id}/audio`. Recorded as `workspace.exported`.",
        },
      },
      async (request, reply) => {
        const ws = await ownerWorkspace(db, request);
        const [org] = await db
          .select()
          .from(organization)
          .where(eq(organization.id, ws.id))
          .limit(1);
        if (!org) throw new HttpError(404, "Workspace not found.");
        const iso = (d: Date | null) => d?.toISOString() ?? null;
        const [members, invitations, keys, accounts, hooks, dictionaries, history, audit, limits] =
          await Promise.all([
            db
              .select({
                id: user.id,
                name: user.name,
                email: user.email,
                role: member.role,
                joined: member.createdAt,
              })
              .from(member)
              .innerJoin(user, eq(user.id, member.userId))
              .where(eq(member.organizationId, ws.id)),
            db.select().from(invitation).where(eq(invitation.organizationId, ws.id)),
            db.select().from(apiKey).where(eq(apiKey.workspaceId, ws.id)),
            db.select().from(serviceAccount).where(eq(serviceAccount.workspaceId, ws.id)),
            db.select().from(webhookEndpoint).where(eq(webhookEndpoint.workspaceId, ws.id)),
            db
              .select()
              .from(pronunciationDictionary)
              .where(eq(pronunciationDictionary.workspaceId, ws.id)),
            db
              .select()
              .from(generation)
              .where(eq(generation.workspaceId, ws.id))
              .orderBy(asc(generation.createdAt)),
            db
              .select()
              .from(auditEvent)
              .where(eq(auditEvent.workspaceId, ws.id))
              .orderBy(asc(auditEvent.createdAt)),
            db.select().from(workspaceLimits).where(eq(workspaceLimits.workspaceId, ws.id)),
          ]);
        await request.audit("workspace.exported", {
          workspaceId: ws.id,
          target: { type: "workspace", id: ws.id },
          metadata: { history_items: history.length, audit_events: audit.length },
        });
        const stamp = new Date().toISOString().slice(0, 10);
        return reply
          .header("content-type", "application/json; charset=utf-8")
          .header(
            "content-disposition",
            `attachment; filename="workspace-${org.slug}-${stamp}.json"`,
          )
          .send(
            JSON.stringify(
              {
                exported_at: new Date().toISOString(),
                workspace: {
                  id: org.id,
                  name: org.name,
                  slug: org.slug,
                  created_at: iso(org.createdAt),
                },
                privacy: {
                  history_retention_days: await privacy.retentionDays(ws.id),
                },
                members: members.map((m) => ({ ...m, joined: iso(m.joined) })),
                invitations: invitations.map((i) => ({
                  email: i.email,
                  role: i.role,
                  status: i.status,
                  created_at: iso(i.createdAt),
                  expires_at: iso(i.expiresAt),
                })),
                api_keys: keys.map((k) => ({
                  id: k.id,
                  name: k.name,
                  prefix: k.prefix,
                  scopes: k.scopes,
                  created_by: k.createdBy,
                  service_account_id: k.serviceAccountId,
                  created_at: iso(k.createdAt),
                  last_used_at: iso(k.lastUsedAt),
                  expires_at: iso(k.expiresAt),
                  revoked_at: iso(k.revokedAt),
                })),
                service_accounts: accounts.map((a) => ({
                  id: a.id,
                  name: a.name,
                  description: a.description,
                  scopes: a.scopes,
                  created_at: iso(a.createdAt),
                  disabled_at: iso(a.disabledAt),
                })),
                webhooks: hooks.map((h) => ({
                  id: h.id,
                  url: h.url,
                  description: h.description,
                  events: h.events,
                  created_at: iso(h.createdAt),
                  disabled_at: iso(h.disabledAt),
                })),
                pronunciation_dictionaries: dictionaries.map((d) => ({
                  id: d.id,
                  name: d.name,
                  description: d.description,
                  language: d.language,
                  version: d.version,
                  rules: d.rules,
                })),
                limits: limits[0] ?? null,
                history: history.map((h) => ({
                  id: h.id,
                  kind: h.kind,
                  model: h.model,
                  engine_id: h.engineId,
                  voice_id: h.voiceId,
                  text: h.text,
                  settings: h.settings,
                  format: h.format,
                  size_bytes: h.sizeBytes,
                  result: h.result,
                  created_by: h.createdBy,
                  api_key_id: h.apiKeyId,
                  created_at: iso(h.createdAt),
                })),
                audit_events: audit.map((e) => ({
                  id: e.id,
                  at: iso(e.createdAt),
                  actor_type: e.actorType,
                  actor_label: e.actorLabel,
                  action: e.action,
                  target_type: e.targetType,
                  target_id: e.targetId,
                  metadata: e.metadata,
                  ip: e.ip,
                })),
              },
              null,
              2,
            ),
          );
      },
    );

    app.delete(
      "/v1/workspace",
      {
        schema: {
          tags,
          summary: "Delete the workspace and everything in it (owner)",
          description:
            "Permanently deletes members' access, API keys, history with its stored audio, " +
            "dictionaries, webhooks and the audit log. `confirm` must be the workspace slug. " +
            "A record that it happened is kept without a workspace id.",
          body: z.object({ confirm: z.string().max(200) }),
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const ws = await ownerWorkspace(db, request);
        const [org] = await db
          .select({ id: organization.id, name: organization.name, slug: organization.slug })
          .from(organization)
          .where(eq(organization.id, ws.id))
          .limit(1);
        if (!org) throw new HttpError(404, "Workspace not found.");
        if (request.body.confirm !== org.slug) {
          throw new HttpError(400, `Type the workspace slug (${org.slug}) to confirm.`);
        }
        // Usage events live in ClickHouse; if that fails the deletion still goes ahead and the
        // record says so, so an operator can finish it.
        let usageErased = !usage;
        if (usage) {
          usageErased = await usage.erase(org.id).then(
            () => true,
            (error) => {
              request.log.error({ err: error, workspace: org.id }, "could not erase usage events");
              return false;
            },
          );
        }
        await request.audit("workspace.deleted", {
          workspaceId: null,
          target: { type: "workspace", id: org.id },
          metadata: {
            workspace_id: org.id,
            name: org.name,
            slug: org.slug,
            usage_events_erased: usageErased,
          },
        });
        await privacy.deleteWorkspace(org.id);
        return reply.status(204).send(null);
      },
    );
  };

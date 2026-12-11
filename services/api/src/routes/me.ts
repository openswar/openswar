// SPDX-License-Identifier: AGPL-3.0-or-later
// A person's own data (E7): export everything held about them, or erase their account.
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { apiKey, auditEvent, generation, member, organization, user } from "../db/schema.js";
import { HttpError } from "../lib/workspace-access.js";
import type { PrivacyStore } from "../privacy/store.js";
import type { UsageStore } from "../usage/store.js";

function signedIn(request: FastifyRequest): string {
  const p = request.principal;
  if (p.kind !== "user") throw new HttpError(403, "Only a signed-in user can do this.");
  return p.userId;
}

export const meRoutes =
  (db: Db, privacy: PrivacyStore, usage?: UsageStore): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["account"];

    app.get(
      "/v1/me/export",
      {
        schema: {
          tags,
          summary: "Download everything held about you",
          description:
            "A JSON file with your profile, workspace memberships, personal API keys (no secrets), " +
            "the history items you created (with text and transcripts) and the audit events you caused. " +
            "Stored audio is not included; download it from `/v1/history/{id}/audio`.",
        },
      },
      async (request, reply) => {
        const userId = signedIn(request);
        const [me] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
        if (!me) throw new HttpError(404, "Account not found.");
        const iso = (d: Date | null) => d?.toISOString() ?? null;
        const [memberships, keys, items, events] = await Promise.all([
          db
            .select({
              id: organization.id,
              name: organization.name,
              slug: organization.slug,
              role: member.role,
              joined: member.createdAt,
            })
            .from(member)
            .innerJoin(organization, eq(organization.id, member.organizationId))
            .where(eq(member.userId, userId)),
          db
            .select()
            .from(apiKey)
            .where(and(eq(apiKey.createdBy, userId), isNull(apiKey.serviceAccountId))),
          db
            .select()
            .from(generation)
            .where(eq(generation.createdBy, userId))
            .orderBy(asc(generation.createdAt)),
          db
            .select()
            .from(auditEvent)
            .where(and(eq(auditEvent.actorType, "user"), eq(auditEvent.actorId, userId)))
            .orderBy(asc(auditEvent.createdAt)),
        ]);
        await request.audit("user.exported", { target: { type: "user", id: userId } });
        const stamp = new Date().toISOString().slice(0, 10);
        return reply
          .header("content-type", "application/json; charset=utf-8")
          .header("content-disposition", `attachment; filename="swar-account-${stamp}.json"`)
          .send(
            JSON.stringify(
              {
                exported_at: new Date().toISOString(),
                profile: {
                  id: me.id,
                  name: me.name,
                  email: me.email,
                  email_verified: me.emailVerified,
                  created_at: iso(me.createdAt),
                },
                workspaces: memberships.map((m) => ({ ...m, joined: iso(m.joined) })),
                api_keys: keys.map((k) => ({
                  id: k.id,
                  name: k.name,
                  prefix: k.prefix,
                  workspace_id: k.workspaceId,
                  scopes: k.scopes,
                  created_at: iso(k.createdAt),
                  last_used_at: iso(k.lastUsedAt),
                  revoked_at: iso(k.revokedAt),
                })),
                history: items.map((h) => ({
                  id: h.id,
                  workspace_id: h.workspaceId,
                  kind: h.kind,
                  model: h.model,
                  voice_id: h.voiceId,
                  text: h.text,
                  format: h.format,
                  result: h.result,
                  created_at: iso(h.createdAt),
                })),
                audit_events: events.map((e) => ({
                  id: e.id,
                  at: iso(e.createdAt),
                  workspace_id: e.workspaceId,
                  action: e.action,
                  target_type: e.targetType,
                  target_id: e.targetId,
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
      "/v1/me",
      {
        schema: {
          tags,
          summary: "Erase your account",
          description:
            "Deletes your account, sessions and personal API keys, and removes you from every " +
            "workspace. A workspace where you are the only member is deleted with everything in it. " +
            "If you are the only owner of a workspace that has other members, nothing is deleted " +
            "(409): make someone else an owner or remove the members first. Items you created in " +
            "shared workspaces stay there without your name. `confirm` must be your email address.",
          body: z.object({ confirm: z.string().max(320) }),
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const userId = signedIn(request);
        const [me] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
        if (!me) throw new HttpError(404, "Account not found.");
        if (request.body.confirm.trim().toLowerCase() !== me.email.toLowerCase()) {
          throw new HttpError(400, "Type your email address to confirm.");
        }

        const mine = await db
          .select({ id: organization.id, name: organization.name, role: member.role })
          .from(member)
          .innerJoin(organization, eq(organization.id, member.organizationId))
          .where(eq(member.userId, userId));
        const alone: string[] = [];
        const stuck: string[] = [];
        for (const ws of mine) {
          const [{ others = 0 } = {}] = await db
            .select({ others: sql<number>`count(*)::int` })
            .from(member)
            .where(and(eq(member.organizationId, ws.id), ne(member.userId, userId)));
          if (others === 0) {
            alone.push(ws.id);
            continue;
          }
          if (ws.role !== "owner") continue;
          const [{ owners = 0 } = {}] = await db
            .select({ owners: sql<number>`count(*)::int` })
            .from(member)
            .where(
              and(
                eq(member.organizationId, ws.id),
                eq(member.role, "owner"),
                ne(member.userId, userId),
              ),
            );
          if (owners === 0) stuck.push(ws.name);
        }
        if (stuck.length) {
          throw new HttpError(
            409,
            `You are the only owner of ${stuck.map((n) => `"${n}"`).join(", ")}, which ` +
              "still has other members. Make someone else an owner or remove the members first.",
          );
        }

        for (const id of alone) {
          await usage?.erase(id).catch((error) => {
            request.log.error({ err: error, workspace: id }, "could not erase usage events");
          });
          await privacy.deleteWorkspace(id);
        }
        // Personal keys stop working; service account keys belong to the workspace and stay.
        await db
          .update(apiKey)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(apiKey.createdBy, userId),
              isNull(apiKey.serviceAccountId),
              isNull(apiKey.revokedAt),
            ),
          );
        await request.audit("user.deleted", {
          workspaceId: null,
          target: { type: "user", id: userId },
          actor: { type: "user", id: userId, label: null },
          metadata: { workspaces_deleted: alone.length },
        });
        await db.delete(user).where(eq(user.id, userId));
        return reply.status(204).send(null);
      },
    );
  };

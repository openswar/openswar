// SPDX-License-Identifier: AGPL-3.0-or-later
// Service accounts: workspace-owned identities for servers and CI. Their API keys are
// created with `POST /v1/api-keys` and `service_account_id`.
import { and, count, desc, eq, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { SCOPES } from "../auth/api-keys.js";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { apiKey, serviceAccount } from "../db/schema.js";
import { assertCanGrantScopes, currentWorkspace, HttpError } from "../lib/workspace-access.js";

const ServiceAccount = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  scopes: z.array(z.string()).describe("The most its keys may do"),
  enabled: z.boolean(),
  key_count: z.number().int().describe("Active (unrevoked) keys"),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

const Scopes = z.array(z.enum(SCOPES)).min(1);
const Id = z.object({ id: z.string().max(100) });

type Row = typeof serviceAccount.$inferSelect;

const out = (r: Row, keyCount: number) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  scopes: r.scopes,
  enabled: !r.disabledAt,
  key_count: keyCount,
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

export const serviceAccountRoutes =
  (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["workspace"];
    // Managed like API keys: by signed-in owners and admins only.
    const workspaceOf = async (request: FastifyRequest) =>
      (await currentWorkspace(db, request, { admin: true, can: NEEDS.serviceAccounts })).id;

    async function accountOf(request: FastifyRequest, id: string) {
      const workspaceId = await workspaceOf(request);
      const [row] = await db
        .select()
        .from(serviceAccount)
        .where(and(eq(serviceAccount.id, id), eq(serviceAccount.workspaceId, workspaceId)))
        .limit(1);
      if (!row) throw new HttpError(404, "Service account not found.");
      return { workspaceId, row };
    }

    const keyCount = async (id: string) =>
      (
        await db
          .select({ n: count() })
          .from(apiKey)
          .where(and(eq(apiKey.serviceAccountId, id), isNull(apiKey.revokedAt)))
      )[0]?.n ?? 0;

    app.get(
      "/v1/service-accounts",
      {
        schema: {
          tags,
          summary: "List the workspace's service accounts",
          response: { 200: z.object({ data: z.array(ServiceAccount) }) },
        },
      },
      async (request) => {
        const workspaceId = await workspaceOf(request);
        const rows = await db
          .select({ account: serviceAccount, keys: count(apiKey.id) })
          .from(serviceAccount)
          .leftJoin(
            apiKey,
            and(eq(apiKey.serviceAccountId, serviceAccount.id), isNull(apiKey.revokedAt)),
          )
          .where(eq(serviceAccount.workspaceId, workspaceId))
          .groupBy(serviceAccount.id)
          .orderBy(desc(serviceAccount.createdAt));
        return { data: rows.map((r) => out(r.account, r.keys)) };
      },
    );

    app.post(
      "/v1/service-accounts",
      {
        schema: {
          tags,
          summary: "Create a service account",
          description:
            "A workspace-owned identity for servers and CI. Its keys keep working when " +
            "members leave, are limited to its scopes, and stop together when it is disabled.",
          body: z.object({
            name: z.string().trim().min(1).max(100),
            description: z.string().trim().max(300).optional(),
            scopes: Scopes.default(["*"]),
          }),
          response: { 201: ServiceAccount },
        },
      },
      async (request, reply) => {
        const workspaceId = await workspaceOf(request);
        const p = request.principal;
        await assertCanGrantScopes(db, request, workspaceId, request.body.scopes);
        const [row] = await db
          .insert(serviceAccount)
          .values({
            id: `sa_${crypto.randomUUID().replaceAll("-", "")}`,
            workspaceId,
            name: request.body.name,
            description: request.body.description || null,
            scopes: [...new Set(request.body.scopes)],
            createdBy: p.kind === "user" ? p.userId : null,
          })
          .returning();
        if (!row) throw new Error("insert returned nothing");
        await request.audit("service_account.created", {
          workspaceId,
          target: { type: "service_account", id: row.id },
          metadata: { name: row.name, scopes: row.scopes },
        });
        return reply.status(201).send(out(row, 0));
      },
    );

    app.get(
      "/v1/service-accounts/:id",
      {
        schema: {
          tags,
          summary: "Get a service account",
          params: Id,
          response: { 200: ServiceAccount },
        },
      },
      async (request) => {
        const { row } = await accountOf(request, request.params.id);
        return out(row, await keyCount(row.id));
      },
    );

    app.patch(
      "/v1/service-accounts/:id",
      {
        schema: {
          tags,
          summary: "Rename, change scopes, or disable or enable a service account",
          description:
            "Narrowing scopes applies to existing keys at once. Disabling stops every key " +
            "of the account until it is enabled again.",
          params: Id,
          body: z.object({
            name: z.string().trim().min(1).max(100).optional(),
            description: z.string().trim().max(300).nullable().optional(),
            scopes: Scopes.optional(),
            enabled: z.boolean().optional(),
          }),
          response: { 200: ServiceAccount },
        },
      },
      async (request) => {
        const { workspaceId, row } = await accountOf(request, request.params.id);
        const b = request.body;
        const set: Partial<typeof serviceAccount.$inferInsert> = { updatedAt: new Date() };
        if (b.name !== undefined) set.name = b.name;
        if (b.description !== undefined) set.description = b.description || null;
        if (b.scopes !== undefined) {
          await assertCanGrantScopes(db, request, workspaceId, b.scopes);
          set.scopes = [...new Set(b.scopes)];
        }
        if (b.enabled === true) set.disabledAt = null;
        if (b.enabled === false && !row.disabledAt) set.disabledAt = new Date();
        const [updated] = await db
          .update(serviceAccount)
          .set(set)
          .where(eq(serviceAccount.id, row.id))
          .returning();
        if (!updated) throw new HttpError(404, "Service account not found.");
        const action =
          b.enabled === false && !row.disabledAt
            ? "service_account.disabled"
            : b.enabled === true && row.disabledAt
              ? "service_account.enabled"
              : "service_account.updated";
        await request.audit(action, {
          workspaceId,
          target: { type: "service_account", id: row.id },
          metadata: {
            name: updated.name,
            scopes: updated.scopes,
            ...(b.scopes ? { previous_scopes: row.scopes } : {}),
          },
        });
        return out(updated, await keyCount(row.id));
      },
    );

    app.delete(
      "/v1/service-accounts/:id",
      {
        schema: {
          tags,
          summary: "Delete a service account and revoke its keys",
          params: Id,
        },
      },
      async (request, reply) => {
        const { workspaceId, row } = await accountOf(request, request.params.id);
        const revoked = await db.transaction(async (tx) => {
          const keys = await tx
            .update(apiKey)
            .set({ revokedAt: new Date() })
            .where(and(eq(apiKey.serviceAccountId, row.id), isNull(apiKey.revokedAt)))
            .returning({ id: apiKey.id });
          await tx.delete(serviceAccount).where(eq(serviceAccount.id, row.id));
          return keys.length;
        });
        await request.audit("service_account.deleted", {
          workspaceId,
          target: { type: "service_account", id: row.id },
          metadata: { name: row.name, revoked_keys: revoked },
        });
        return reply.status(204).send();
      },
    );
  };

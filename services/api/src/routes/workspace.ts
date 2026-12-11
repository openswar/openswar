// SPDX-License-Identifier: AGPL-3.0-or-later
// Current workspace and its API keys.
import { and, desc, eq, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { effectiveScopes, generateSecret, hashKey, KEY_PREFIX, SCOPES } from "../auth/api-keys.js";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { apiKey, member, organization, serviceAccount, user } from "../db/schema.js";
import {
  assertCanGrantScopes,
  currentWorkspace as currentWorkspaceOf,
  HttpError,
} from "../lib/workspace-access.js";

const Workspace = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  role: z.string().nullable(),
});

const ApiKey = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(z.string()),
  created_at: z.iso.datetime(),
  last_used_at: z.iso.datetime().nullable(),
  expires_at: z.iso.datetime().nullable(),
  service_account_id: z
    .string()
    .nullable()
    .describe("The owning service account; null for a personal key of `created_by`"),
  created_by: z.object({ id: z.string(), email: z.string() }).nullable(),
  status: z
    .enum(["active", "creator_left", "service_account_disabled"])
    .describe("Personal keys stop working when their creator leaves the workspace"),
  limits: z
    .object({
      requests_per_minute: z.number().int().nullable(),
      tts_characters: z.number().int().nullable(),
      stt_seconds: z.number().int().nullable(),
    })
    .describe("Caps on this key, on top of the workspace's limits; null = no cap"),
});

const Cap = (what: string) =>
  z
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable()
    .optional()
    .describe(`${what}; null removes the cap`);

const KeyLimitsIn = z
  .object({
    requests_per_minute: Cap("Requests per minute"),
    tts_characters: Cap("Monthly TTS characters, counted for this key"),
    stt_seconds: Cap("Monthly STT seconds, counted for this key"),
  })
  .describe("Caps on top of the workspace's limits (they can only make the key stricter)");

const limitsOut = (r: {
  rateLimitRpm: number | null;
  quotaTtsCharacters: number | null;
  quotaSttSeconds: number | null;
}) => ({
  requests_per_minute: r.rateLimitRpm,
  tts_characters: r.quotaTtsCharacters,
  stt_seconds: r.quotaSttSeconds,
});

const CreateKey = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(SCOPES)).min(1).default(["*"]),
  expires_in_days: z.number().int().min(1).max(3650).optional(),
  service_account_id: z
    .string()
    .max(100)
    .optional()
    .describe("Create the key for this service account instead of yourself"),
  limits: KeyLimitsIn.optional(),
});

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const workspaceRoutes =
  (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    const currentWorkspace = (
      request: FastifyRequest,
      opts: Parameters<typeof currentWorkspaceOf>[2],
    ) => currentWorkspaceOf(db, request, opts);
    const emailOf = async (id: string) =>
      (await db.select({ email: user.email }).from(user).where(eq(user.id, id)).limit(1))[0]
        ?.email ?? "";

    app.get(
      "/v1/workspace",
      {
        config: { scope: "workspace:read" },
        schema: {
          tags: ["workspace"],
          summary: "The caller's active workspace",
          response: { 200: Workspace },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(request, { admin: false });
        const [row] = await db
          .select()
          .from(organization)
          .where(eq(organization.id, ws.id))
          .limit(1);
        if (!row) throw new HttpError(404, "Workspace not found.");
        return { id: row.id, name: row.name, slug: row.slug, role: ws.role };
      },
    );

    app.get(
      "/v1/api-keys",
      {
        schema: {
          tags: ["workspace"],
          summary: "List active API keys of the workspace",
          querystring: z.object({
            service_account_id: z.string().max(100).optional().describe("Only this account's keys"),
          }),
          response: { 200: z.object({ data: z.array(ApiKey) }) },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(request, { admin: true, can: NEEDS.apiKeys });
        const where = [eq(apiKey.workspaceId, ws.id), isNull(apiKey.revokedAt)];
        if (request.query.service_account_id) {
          where.push(eq(apiKey.serviceAccountId, request.query.service_account_id));
        }
        const rows = await db
          .select({
            key: apiKey,
            creatorEmail: user.email,
            creatorMembership: member.id,
            accountDisabledAt: serviceAccount.disabledAt,
          })
          .from(apiKey)
          .leftJoin(user, eq(user.id, apiKey.createdBy))
          .leftJoin(
            member,
            and(eq(member.organizationId, apiKey.workspaceId), eq(member.userId, apiKey.createdBy)),
          )
          .leftJoin(serviceAccount, eq(serviceAccount.id, apiKey.serviceAccountId))
          .where(and(...where))
          .orderBy(desc(apiKey.createdAt));
        return {
          data: rows.map(({ key: r, ...x }) => ({
            id: r.id,
            name: r.name,
            prefix: r.prefix,
            scopes: r.scopes,
            created_at: r.createdAt.toISOString(),
            last_used_at: iso(r.lastUsedAt),
            expires_at: iso(r.expiresAt),
            service_account_id: r.serviceAccountId,
            created_by:
              r.createdBy && x.creatorEmail ? { id: r.createdBy, email: x.creatorEmail } : null,
            status: r.serviceAccountId
              ? x.accountDisabledAt
                ? ("service_account_disabled" as const)
                : ("active" as const)
              : x.creatorMembership
                ? ("active" as const)
                : ("creator_left" as const),
            limits: limitsOut(r),
          })),
        };
      },
    );

    app.post(
      "/v1/api-keys",
      {
        schema: {
          tags: ["workspace"],
          summary: "Create an API key (the secret is returned only once)",
          body: CreateKey,
          response: { 201: ApiKey.extend({ secret: z.string() }) },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(request, { admin: true, can: NEEDS.apiKeys });
        const accountId = request.body.service_account_id ?? null;
        const scopes = [...new Set(request.body.scopes)];
        let accountScopes: string[] | null = null;
        if (accountId) {
          const [account] = await db
            .select()
            .from(serviceAccount)
            .where(and(eq(serviceAccount.id, accountId), eq(serviceAccount.workspaceId, ws.id)))
            .limit(1);
          if (!account) throw new HttpError(404, "Service account not found.");
          if (account.disabledAt) {
            throw new HttpError(409, "This service account is disabled; enable it first.");
          }
          const outside = account.scopes.includes("*")
            ? []
            : scopes.filter((s) => s !== "*" && !account.scopes.includes(s));
          if (outside.length > 0) {
            throw new HttpError(
              400,
              `The service account cannot grant: ${outside.join(", ")}. Its scopes are ${account.scopes.join(", ")}.`,
            );
          }
          accountScopes = account.scopes;
        }
        await assertCanGrantScopes(db, request, ws.id, effectiveScopes(scopes, accountScopes));
        const secret = generateSecret();
        const now = new Date();
        const expiresAt = request.body.expires_in_days
          ? new Date(now.getTime() + request.body.expires_in_days * 86_400_000)
          : null;
        const row = {
          id: crypto.randomUUID(),
          workspaceId: ws.id,
          name: request.body.name,
          prefix: secret.slice(0, KEY_PREFIX.length + 4),
          hash: hashKey(secret),
          scopes,
          createdBy: request.principal.kind === "user" ? request.principal.userId : null,
          serviceAccountId: accountId,
          createdAt: now,
          expiresAt,
          rateLimitRpm: request.body.limits?.requests_per_minute ?? null,
          quotaTtsCharacters: request.body.limits?.tts_characters ?? null,
          quotaSttSeconds: request.body.limits?.stt_seconds ?? null,
        };
        await db.insert(apiKey).values(row);
        await request.audit("api_key.created", {
          workspaceId: ws.id,
          target: { type: "api_key", id: row.id },
          metadata: {
            name: row.name,
            prefix: row.prefix,
            scopes: row.scopes,
            expires_at: iso(expiresAt),
            ...(accountId ? { service_account_id: accountId } : {}),
            limits: limitsOut(row),
          },
        });
        return reply.status(201).send({
          id: row.id,
          name: row.name,
          prefix: row.prefix,
          scopes: row.scopes,
          created_at: now.toISOString(),
          last_used_at: null,
          expires_at: iso(expiresAt),
          service_account_id: accountId,
          created_by: row.createdBy
            ? { id: row.createdBy, email: await emailOf(row.createdBy) }
            : null,
          status: "active",
          limits: limitsOut(row),
          secret,
        });
      },
    );

    app.patch(
      "/v1/api-keys/:id",
      {
        schema: {
          tags: ["workspace"],
          summary: "Rename an API key or change its caps",
          params: z.object({ id: z.string() }),
          body: z.object({
            name: z.string().trim().min(1).max(100).optional(),
            limits: KeyLimitsIn.optional().describe(
              "Fields given replace the current caps; null removes one",
            ),
          }),
          response: {
            200: z.object({ id: z.string(), name: z.string(), limits: ApiKey.shape.limits }),
          },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(request, { admin: true, can: NEEDS.apiKeys });
        const b = request.body;
        const set: Partial<typeof apiKey.$inferInsert> = {};
        if (b.name !== undefined) set.name = b.name;
        if (b.limits?.requests_per_minute !== undefined) {
          set.rateLimitRpm = b.limits.requests_per_minute;
        }
        if (b.limits?.tts_characters !== undefined)
          set.quotaTtsCharacters = b.limits.tts_characters;
        if (b.limits?.stt_seconds !== undefined) set.quotaSttSeconds = b.limits.stt_seconds;
        const where = and(
          eq(apiKey.id, request.params.id),
          eq(apiKey.workspaceId, ws.id),
          isNull(apiKey.revokedAt),
        );
        const [row] =
          Object.keys(set).length > 0
            ? await db.update(apiKey).set(set).where(where).returning()
            : await db.select().from(apiKey).where(where).limit(1);
        if (!row) throw new HttpError(404, "API key not found.");
        await request.audit("api_key.updated", {
          workspaceId: ws.id,
          target: { type: "api_key", id: row.id },
          metadata: { name: row.name, prefix: row.prefix, limits: limitsOut(row) },
        });
        return { id: row.id, name: row.name, limits: limitsOut(row) };
      },
    );

    app.delete(
      "/v1/api-keys/:id",
      {
        schema: {
          tags: ["workspace"],
          summary: "Revoke an API key",
          params: z.object({ id: z.string() }),
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(request, { admin: true, can: NEEDS.apiKeys });
        const revoked = await db
          .update(apiKey)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(apiKey.id, request.params.id),
              eq(apiKey.workspaceId, ws.id),
              isNull(apiKey.revokedAt),
            ),
          )
          .returning({ id: apiKey.id, name: apiKey.name, prefix: apiKey.prefix });
        const key = revoked[0];
        if (!key) throw new HttpError(404, "API key not found.");
        await request.audit("api_key.revoked", {
          workspaceId: ws.id,
          target: { type: "api_key", id: key.id },
          metadata: { name: key.name, prefix: key.prefix },
        });
        return reply.status(204).send();
      },
    );
  };

// SPDX-License-Identifier: AGPL-3.0-or-later
// Instance administration with the operator's static key (SWAR_API_KEYS): workspaces and
// their limit overrides. Workspace members can never change their own limits.
import { asc, count, eq, ilike, or } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { member, organization, workspaceLimits } from "../db/schema.js";
import { HttpError } from "../lib/workspace-access.js";
import type { FairQueue } from "../limits/fair-queue.js";
import type { WorkspaceLimitStore } from "../limits/overrides.js";
import type { LimitOverrides } from "../limits/plugin.js";
import { LimitsResponse } from "./limits.js";

const Limit = (what: string) =>
  z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable()
    .describe(`${what}; null = instance default, 0 = unlimited`);

const Overrides = z.object({
  requests_per_minute: Limit("Requests per minute per credential"),
  concurrency: Limit("Inference requests in flight"),
  tts_characters: Limit("Monthly TTS characters"),
  stt_seconds: Limit("Monthly STT seconds"),
});

const OverridesOut = Overrides.extend({
  note: z.string().nullable(),
  updated_at: z.iso.datetime(),
});

const Id = z.object({ id: z.string().max(100) });

export interface InstanceDefaults {
  requestsPerMinute: number;
  concurrency: number;
  ttsCharacters: number;
  sttSeconds: number;
}

export const adminRoutes =
  (
    db: Db,
    overrides: WorkspaceLimitStore,
    queue: FairQueue | null,
    defaults: InstanceDefaults,
  ): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["admin"];
    const operatorOnly = async (request: FastifyRequest) => {
      if (request.principal.kind !== "static") {
        throw new HttpError(403, "Only the instance operator key (SWAR_API_KEYS) can do this.");
      }
    };
    app.addHook("onRequest", async (request) => {
      // Authentication ran in the principal plugin's onRequest hook (registered earlier).
      if (request.principal) await operatorOnly(request);
    });

    const workspaceExists = async (id: string) => {
      const [row] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, id))
        .limit(1);
      if (!row) throw new HttpError(404, "Workspace not found.");
    };

    const overridesOut = (o: Awaited<ReturnType<WorkspaceLimitStore["get"]>>) =>
      o
        ? {
            requests_per_minute: o.requestsPerMinute,
            concurrency: o.concurrency,
            tts_characters: o.ttsCharacters,
            stt_seconds: o.sttSeconds,
            note: o.note,
            updated_at: o.updatedAt.toISOString(),
          }
        : null;

    app.get(
      "/v1/admin/workspaces",
      {
        schema: {
          tags,
          summary: "List workspaces (operator)",
          querystring: z.object({
            q: z.string().max(100).optional().describe("Matches name or slug"),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).default(0),
          }),
          response: {
            200: z.object({
              data: z.array(
                z.object({
                  id: z.string(),
                  name: z.string(),
                  slug: z.string(),
                  created_at: z.iso.datetime(),
                  members: z.number().int(),
                  limits: OverridesOut.nullable(),
                }),
              ),
            }),
          },
        },
      },
      async (request) => {
        const q = request.query;
        const pattern = q.q ? `%${q.q.replace(/[%_\\]/g, "\\$&")}%` : null;
        const rows = await db
          .select({ ws: organization, members: count(member.id), limits: workspaceLimits })
          .from(organization)
          .leftJoin(member, eq(member.organizationId, organization.id))
          .leftJoin(workspaceLimits, eq(workspaceLimits.workspaceId, organization.id))
          .where(
            pattern
              ? or(ilike(organization.name, pattern), ilike(organization.slug, pattern))
              : undefined,
          )
          .groupBy(organization.id, workspaceLimits.workspaceId)
          .orderBy(asc(organization.createdAt), asc(organization.id))
          .limit(q.limit)
          .offset(q.offset);
        return {
          data: rows.map((r) => ({
            id: r.ws.id,
            name: r.ws.name,
            slug: r.ws.slug,
            created_at: r.ws.createdAt.toISOString(),
            members: r.members,
            limits: r.limits
              ? overridesOut({
                  requestsPerMinute: r.limits.requestsPerMinute,
                  concurrency: r.limits.concurrency,
                  ttsCharacters: r.limits.ttsCharacters,
                  sttSeconds: r.limits.sttSeconds,
                  note: r.limits.note,
                  updatedAt: r.limits.updatedAt,
                })
              : null,
          })),
        };
      },
    );

    app.get(
      "/v1/admin/queue",
      {
        schema: {
          tags,
          summary: "Inference queue on this replica (operator)",
          description:
            "Requests running and waiting for capacity, by workspace. Each replica has its own " +
            "queue (SWAR_INFERENCE_CAPACITY); enabled is false without one.",
          response: {
            200: z.object({
              enabled: z.boolean(),
              capacity: z.number().int(),
              running: z.number().int(),
              waiting: z.number().int(),
              workspaces: z.array(
                z.object({
                  workspace_id: z.string(),
                  running: z.number().int(),
                  waiting: z.number().int(),
                }),
              ),
            }),
          },
        },
      },
      async () => {
        if (!queue) return { enabled: false, capacity: 0, running: 0, waiting: 0, workspaces: [] };
        const s = queue.stats();
        return {
          enabled: true,
          capacity: s.capacity,
          running: s.running,
          waiting: s.waiting,
          workspaces: s.groups.map((g) => ({
            workspace_id: g.group,
            running: g.running,
            waiting: g.waiting,
          })),
        };
      },
    );

    const Detail = z.object({
      defaults: Overrides.extend({
        requests_per_minute: z.number().int(),
        concurrency: z.number().int(),
        tts_characters: z.number().int(),
        stt_seconds: z.number().int(),
      }).describe("Instance defaults (0 = unlimited)"),
      overrides: OverridesOut.nullable(),
      effective: LimitsResponse.describe("What applies now, with this month's usage"),
    });

    const detail = async (id: string) => ({
      defaults: {
        requests_per_minute: defaults.requestsPerMinute,
        concurrency: defaults.concurrency,
        tts_characters: defaults.ttsCharacters,
        stt_seconds: defaults.sttSeconds,
      },
      overrides: overridesOut(await overrides.get(id)),
      effective: await (
        app.limits ?? {
          status: async () => {
            throw new HttpError(409, "Limits are not enabled.");
          },
        }
      ).status(id),
    });

    app.get(
      "/v1/admin/workspaces/:id/limits",
      {
        schema: {
          tags,
          summary: "A workspace's limit overrides and effective limits (operator)",
          params: Id,
          response: { 200: Detail },
        },
      },
      async (request) => {
        await workspaceExists(request.params.id);
        return detail(request.params.id);
      },
    );

    app.put(
      "/v1/admin/workspaces/:id/limits",
      {
        schema: {
          tags,
          summary: "Set a workspace's limit overrides (operator)",
          description:
            "Replaces every override. Omitted or null fields use the instance default; 0 " +
            "means unlimited. Takes effect at once on this replica and within 30 seconds on others.",
          params: Id,
          body: Overrides.partial().extend({
            note: z.string().trim().max(300).nullable().optional().describe("Why, for operators"),
          }),
          response: { 200: Detail },
        },
      },
      async (request) => {
        const id = request.params.id;
        await workspaceExists(id);
        const b = request.body;
        const values: LimitOverrides = {
          requestsPerMinute: b.requests_per_minute ?? null,
          concurrency: b.concurrency ?? null,
          ttsCharacters: b.tts_characters ?? null,
          sttSeconds: b.stt_seconds ?? null,
        };
        const previous = overridesOut(await overrides.get(id));
        await overrides.set(id, { ...values, note: b.note || null });
        app.limits?.invalidate(id);
        await request.audit("workspace.limits_updated", {
          workspaceId: id,
          target: { type: "workspace", id },
          metadata: {
            requests_per_minute: values.requestsPerMinute,
            concurrency: values.concurrency,
            tts_characters: values.ttsCharacters,
            stt_seconds: values.sttSeconds,
            ...(previous ? { previous } : {}),
          },
        });
        return detail(id);
      },
    );

    app.delete(
      "/v1/admin/workspaces/:id/limits",
      {
        schema: {
          tags,
          summary: "Remove a workspace's overrides, returning it to the defaults (operator)",
          params: Id,
        },
      },
      async (request, reply) => {
        const id = request.params.id;
        await workspaceExists(id);
        if (await overrides.clear(id)) {
          app.limits?.invalidate(id);
          await request.audit("workspace.limits_reset", {
            workspaceId: id,
            target: { type: "workspace", id },
          });
        }
        return reply.status(204).send();
      },
    );
  };

// SPDX-License-Identifier: AGPL-3.0-or-later
// The calling workspace's rate limit, concurrency cap and monthly quotas.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const Quota = z.object({
  limit: z.number().nullable().describe("Monthly allowance; null = unlimited"),
  used: z.number(),
  resets_at: z.string().describe("Start of next month (UTC)"),
});

const Quotas = z.object({ tts_characters: Quota, stt_seconds: Quota });

export const LimitsResponse = z.object({
  requests_per_minute: z.number().nullable(),
  concurrency: z.number().nullable(),
  quotas: Quotas,
  overridden: z
    .boolean()
    .describe("Whether the operator set limits for this workspace instead of the defaults"),
  key: z
    .object({ requests_per_minute: z.number().nullable(), quotas: Quotas })
    .nullable()
    .describe("Caps of the calling API key, counted per key, when it has any"),
});

class BadRequest extends Error {
  statusCode = 400;
}

export const limitsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/v1/limits",
    {
      config: { scope: "usage" },
      schema: {
        tags: ["usage"],
        summary: "Rate limit, concurrency cap and monthly quotas of the calling workspace",
        security: [{ apiKey: [] }],
        response: { 200: LimitsResponse },
      },
    },
    async (request) => {
      const ws = request.principal.workspaceId;
      if (!ws || !app.limits) throw new BadRequest("Limits apply to workspace credentials.");
      return app.limits.status(ws, request.principal);
    },
  );
};

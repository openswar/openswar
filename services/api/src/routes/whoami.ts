// SPDX-License-Identifier: AGPL-3.0-or-later
// Credential introspection. Other OpenSwar services (the realtime gateway) call this with the
// client's own credentials instead of re-implementing API-key and session checks.
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { extractKey } from "../auth/principal.js";
import { looksLikeLease, mintLease } from "../auth/tokens.js";
import type { LimitStore } from "../limits/store.js";

const WhoAmI = z.object({
  kind: z.enum(["anonymous", "static", "api_key", "user"]),
  workspace_id: z.string().nullable(),
  scopes: z.array(z.string()),
  api_key_id: z.string().nullable().describe("Set when the credential is a workspace API key"),
  user_id: z.string().nullable().describe("Set when the credential is a signed-in user"),
  service_account_id: z
    .string()
    .nullable()
    .describe("Set when the API key belongs to a service account"),
});

const Authorized = WhoAmI.extend({
  lease: z
    .string()
    .nullable()
    .describe(
      "Present it as the API key to /v1/realtime/renew about once a minute while the " +
        "session is open; a 401 or 403 there means the caller lost access.",
    ),
});

export const whoamiRoutes =
  (leases?: LimitStore): FastifyPluginAsyncZod =>
  async (app) => {
    const describe = (request: FastifyRequest) => {
      const p = request.principal;
      return {
        kind: p.kind,
        workspace_id: p.workspaceId,
        scopes: [...p.scopes],
        api_key_id: p.kind === "api_key" ? p.keyId : null,
        user_id: p.kind === "user" ? p.userId : null,
        service_account_id: p.kind === "api_key" ? (p.serviceAccountId ?? null) : null,
      };
    };

    app.get(
      "/v1/whoami",
      {
        schema: {
          tags: ["system"],
          summary: "Describe the calling credential (kind, workspace and scopes)",
          response: { 200: WhoAmI },
        },
      },
      async (request) => describe(request),
    );

    // Called by the realtime gateway before it accepts a transcription session, so the
    // session is subject to the same rate limit and STT quota as HTTP transcription.
    app.get(
      "/v1/realtime/authorize",
      {
        config: { scope: "audio", inference: "stt", concurrency: false },
        schema: {
          tags: ["system"],
          summary: "Authorize a realtime transcription session (used by the realtime gateway)",
          description:
            "Like /v1/whoami, but also enforces the 'audio' scope, the rate limit and the " +
            "workspace's STT quota (429 when exhausted).",
          response: { 200: Authorized },
        },
      },
      async (request) => {
        const lease =
          leases && request.principal.kind !== "anonymous"
            ? await mintLease(leases, request.principal)
            : null;
        return { ...describe(request), lease };
      },
    );

    // The gateway renews an open session's lease here, about once a minute. Only leases are
    // accepted, and nothing about the caller is returned.
    app.get(
      "/v1/realtime/renew",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["system"],
          summary: "Renew a realtime session lease (used by the realtime gateway)",
          description: "204 while the caller behind the lease still has access; 401 once not.",
          response: {
            204: z.null(),
            401: z.object({
              type: z.string(),
              title: z.string(),
              status: z.number(),
              detail: z.string(),
            }),
          },
        },
      },
      async (request, reply) => {
        if (!looksLikeLease(extractKey(request) ?? "")) {
          return reply.status(401).type("application/problem+json").send({
            type: "https://swar.dev/problems/unauthorized",
            title: "Unauthorized",
            status: 401,
            detail: "Present a realtime session lease.",
          });
        }
        return reply.status(204).send(null);
      },
    );
  };

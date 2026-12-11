// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { MAX_TOKEN_TTL_S, mintToken, TOKEN_TYPES, type TokenType } from "../auth/tokens.js";
import type { LimitStore } from "../limits/store.js";

const types = Object.keys(TOKEN_TYPES) as [TokenType, ...TokenType[]];

export const tokenRoutes =
  (store: LimitStore): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      "/v1/single-use-tokens",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["auth"],
          summary: "Mint a single-use token for a browser realtime session",
          description:
            "Call this from your backend with your API key, then give the token to the browser. " +
            "It opens one WebSocket session, `realtime_transcription` " +
            "(wss://…/v1/audio/transcriptions/stream?token=…) or `speech_stream` " +
            "(/v1/audio/speech/stream?token=…), within `ttl_seconds` (default and maximum 900). " +
            "It acts as the caller, with only the 'audio' scope, and usage counts against the " +
            "caller's workspace.",
          security: [{ apiKey: [] }],
          body: z.object({
            type: z.enum(types),
            ttl_seconds: z.number().int().min(10).max(MAX_TOKEN_TTL_S).optional(),
          }),
          response: {
            201: z.object({
              token: z.string(),
              type: z.enum(types),
              expires_at: z.string().describe("ISO 8601"),
            }),
          },
        },
      },
      async (request, reply) => {
        const { type, ttl_seconds } = request.body;
        const minted = await mintToken(
          store,
          request.principal,
          type,
          ttl_seconds ?? MAX_TOKEN_TTL_S,
        );
        // Never the token itself: only that one was issued, for what, and until when.
        await request.audit("single_use_token.created", {
          metadata: { type, expires_at: minted.expiresAt.toISOString() },
        });
        return reply
          .status(201)
          .header("cache-control", "no-store")
          .send({ token: minted.token, type, expires_at: minted.expiresAt.toISOString() });
      },
    );
  };

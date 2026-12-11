// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { InferenceClient } from "../inference/client.js";

const Model = z.object({
  id: z.string(),
  object: z.literal("model"),
  owned_by: z.string(),
  name: z.string(),
  capabilities: z.array(z.string()),
  features: z.array(z.string()),
  languages: z.array(z.string()),
  license: z.object({
    code: z.string(),
    weights: z.string(),
    commercial_use: z.boolean(),
  }),
  loaded: z.boolean(),
  settings_schema: z.record(z.string(), z.unknown()),
});

export const modelRoutes =
  (inference: InferenceClient): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      "/v1/models",
      {
        config: { scope: "models:read" },
        schema: {
          tags: ["models"],
          summary: "List available engines (OpenAI-compatible list shape)",
          security: [{ apiKey: [] }],
          response: { 200: z.object({ object: z.literal("list"), data: z.array(Model) }) },
        },
      },
      async () => {
        const engines = await inference.listEngines();
        return {
          object: "list" as const,
          data: engines.map((e) => ({
            id: e.id,
            object: "model" as const,
            owned_by: "swar",
            name: e.name,
            capabilities: e.capabilities,
            features: e.features,
            languages: e.languages,
            license: {
              code: e.codeLicense,
              weights: e.weightsLicense,
              commercial_use: e.commerciallyUsable,
            },
            loaded: e.loaded,
            settings_schema: e.settingsSchema,
          })),
        };
      },
    );
  };

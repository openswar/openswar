// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { InferenceClient } from "../inference/client.js";

const Voice = z.object({
  voice_id: z.string(),
  engine_id: z.string(),
  name: z.string(),
  language: z.string().nullable(),
  gender: z.enum(["female", "male"]).nullable(),
  category: z.literal("premade"),
});

function toGender(value: string | null): "female" | "male" | null {
  return value === "female" || value === "male" ? value : null;
}

export const voiceRoutes =
  (inference: InferenceClient): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      "/v1/voices",
      {
        config: { scope: "voices" },
        schema: {
          tags: ["voices"],
          summary: "List voices available to this workspace",
          description:
            "Built-in voices of the enabled TTS engines. Custom and cloned voices are added in later releases.",
          security: [{ apiKey: [] }],
          querystring: z.object({
            engine_id: z.string().optional(),
            language: z
              .string()
              .optional()
              .describe("BCP 47 prefix filter, e.g. `en` matches en-US and en-GB"),
          }),
          response: { 200: z.object({ voices: z.array(Voice) }) },
        },
      },
      async (request) => {
        const { engine_id, language } = request.query;
        const prefix = language?.toLowerCase();
        const voices = (await inference.listVoices(engine_id))
          .filter(
            (v) =>
              !prefix ||
              v.language?.toLowerCase() === prefix ||
              v.language?.toLowerCase().startsWith(`${prefix}-`),
          )
          .map((v) => ({
            voice_id: v.id,
            engine_id: v.engineId,
            name: v.name,
            language: v.language,
            gender: toGender(v.gender),
            category: "premade" as const,
          }));
        return { voices };
      },
    );
  };

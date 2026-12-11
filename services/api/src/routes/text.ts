// SPDX-License-Identifier: AGPL-3.0-or-later
// Text utilities shared with transcription: entity detection and redaction.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { InferenceClient } from "../inference/client.js";
import { ENTITY_TYPES, findEntities, redactText } from "../lib/entities.js";

const Body = z.object({
  text: z.string().min(1).max(200_000),
  types: z
    .array(z.enum(ENTITY_TYPES))
    .min(1)
    .optional()
    .describe(
      "Default: every type. `person` and `address` need the worker's entity model: asked for " +
        "by name without it, the request fails with 422; by default they are skipped.",
    ),
  redact: z.boolean().default(false).describe("Also return the text with entities replaced"),
});

const EntitySchema = z.object({
  type: z.enum(ENTITY_TYPES),
  text: z.string(),
  start_char: z.number().int(),
  end_char: z.number().int(),
});

export const textRoutes =
  (inference: InferenceClient): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      "/v1/text/entities",
      {
        config: { scope: "audio" },
        schema: {
          tags: ["text"],
          summary: "Detect (and optionally redact) personal and financial identifiers",
          description:
            "Identifiers with a format are found with patterns, with checksums where formats have " +
            "them (Luhn for cards, Verhoeff for Aadhaar). Names (`person`) and addresses come from " +
            "the worker's GLiNER model; when it is not installed they are listed in `skipped`.",
          security: [{ apiKey: [] }],
          body: Body,
          response: {
            200: z.object({
              entities: z.array(EntitySchema),
              redacted_text: z.string().optional(),
              skipped: z
                .array(z.enum(ENTITY_TYPES))
                .describe("Types that were not looked for because the entity model is missing"),
            }),
          },
        },
      },
      async (request) => {
        const { text, types, redact } = request.body;
        const { entities: found, skipped } = await findEntities(
          text,
          types ? new Set(types) : null,
          inference,
          types !== undefined,
        );
        return {
          skipped,
          entities: found.map((e) => ({
            type: e.type,
            text: e.text,
            start_char: e.start,
            end_char: e.end,
          })),
          ...(redact ? { redacted_text: redactText(text, found) } : {}),
        };
      },
    );
  };

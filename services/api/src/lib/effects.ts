// SPDX-License-Identifier: AGPL-3.0-or-later
// Request schema for post-synthesis audio effects (applied by the worker).
import { z } from "zod";

export const AudioEffectsSchema = z
  .object({
    filter: z
      .enum(["none", "telephone", "radio", "muffled", "megaphone"])
      .optional()
      .describe("Character filter"),
    space: z.enum(["none", "room", "hall", "cathedral"]).optional().describe("Reverb"),
    distance: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("0 = close to the mic, 1 = across the room"),
    noise: z
      .enum(["none", "white", "pink", "brown", "hum"])
      .optional()
      .describe("Background noise bed"),
    noise_level_db: z
      .number()
      .min(-60)
      .max(-10)
      .optional()
      .describe("Noise level (default -35 dBFS)"),
  })
  .strict();

export type AudioEffects = z.infer<typeof AudioEffectsSchema>;

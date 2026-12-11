// SPDX-License-Identifier: AGPL-3.0-or-later
// Forced alignment: timings for every word and character of a known transcript.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { InferenceClient } from "../inference/client.js";
import { align } from "../lib/alignment.js";
import { resolveEngine, STT_MODEL_ALIASES } from "../lib/compat.js";
import { HttpError } from "../lib/workspace-access.js";
import type { PolicyStore } from "../policy/store.js";

const MAX_TEXT = 50_000;
// Recognizers treat the prompt as preceding context and read its last ~224 tokens.
const PROMPT_CHARS = 800;

export const alignmentRoutes =
  (inference: InferenceClient, policy?: PolicyStore): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      "/v1/forced-alignment",
      {
        config: { scope: "audio", meter: "stt" },
        schema: {
          tags: ["audio"],
          summary: "Align a known transcript to audio (multipart/form-data)",
          description:
            "Fields: file (required), text (required, the exact words spoken), language, model. " +
            "Returns start/end times in seconds for every word and character, and a loss per " +
            "word (0 = heard as written, 1 = not heard; its time is interpolated).",
          security: [{ apiKey: [] }],
          consumes: ["multipart/form-data"],
        },
      },
      async (request) => {
        if (!request.isMultipart()) throw new HttpError(400, "expected multipart/form-data");
        const fields = new Map<string, string>();
        let audio: Buffer | undefined;
        for await (const part of request.parts()) {
          if (part.type === "file") {
            if (part.fieldname !== "file" || audio) {
              await part.toBuffer();
              continue;
            }
            audio = await part.toBuffer();
            if (part.file.truncated) throw new HttpError(400, "file exceeds the upload size limit");
          } else {
            fields.set(part.fieldname, String(part.value));
          }
        }
        if (!audio) throw new HttpError(400, "missing 'file' field");
        const text = fields.get("text")?.trim();
        if (!text) throw new HttpError(400, "missing 'text' field");
        if (text.length > MAX_TEXT) throw new HttpError(400, `text exceeds ${MAX_TEXT} characters`);
        const model = fields.get("model") ?? "whisper-1";
        const engineId = resolveEngine(model, STT_MODEL_ALIASES);
        await policy?.assertEngine(request.principal.workspaceId, engineId, model);
        const language = fields.get("language");
        request.usage = { model, engineId: engineId ?? null, characters: 0, audioSeconds: 0 };

        const result = await inference.transcribe({
          ...(engineId ? { engineId } : {}),
          audio,
          ...(language ? { language } : {}),
          prompt: text.slice(0, PROMPT_CHARS),
          wordTimestamps: true,
        });
        request.usage.audioSeconds = result.duration;
        request.usage.characters = text.length;
        return align(text, result.words, result.duration);
      },
    );
  };

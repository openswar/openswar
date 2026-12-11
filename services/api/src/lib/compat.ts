// SPDX-License-Identifier: AGPL-3.0-or-later
// OpenAI-compatibility aliases (ADR-0005). Clients written for OpenAI's audio API
// work unchanged; aliases resolve to the instance's default engines.

/** OpenAI model names that mean "the default engine for this capability". */
export const TTS_MODEL_ALIASES = new Set(["tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gpt-4o-tts"]);
export const STT_MODEL_ALIASES = new Set([
  "whisper-1",
  "gpt-4o-transcribe",
  "gpt-4o-mini-transcribe",
]);

/**
 * OpenAI voice names mapped to similar Kokoro presets. Only applied when the request
 * uses an OpenAI model alias, so native OpenSwar voice ids are never rewritten.
 */
export const OPENAI_VOICE_ALIASES: Readonly<Record<string, string>> = {
  alloy: "af_alloy",
  ash: "am_adam",
  ballad: "bm_george",
  coral: "af_bella",
  echo: "am_echo",
  fable: "bm_fable",
  nova: "af_nova",
  onyx: "am_onyx",
  sage: "af_sarah",
  shimmer: "af_sky",
  verse: "am_michael",
};

export function resolveEngine(model: string, aliases: Set<string>): string | undefined {
  return aliases.has(model) ? undefined : model;
}

export function resolveVoice(model: string, voice: string): string {
  return TTS_MODEL_ALIASES.has(model) ? (OPENAI_VOICE_ALIASES[voice] ?? voice) : voice;
}

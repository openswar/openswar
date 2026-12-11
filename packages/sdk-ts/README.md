# @swar/sdk

TypeScript client for the OpenSwar API (Apache-2.0): speech, transcription, realtime WebSockets, voices, history and usage. Node 22+, Deno, Bun and browsers.

```ts
import { OpenSwar } from "@swar/sdk";

const swar = new OpenSwar(); // SWAR_API_KEY, SWAR_BASE_URL
const speech = await swar.speech.create({ model: "tts-1", voice: "af_heart", input: "Namaste!" });
const audio = await speech.bytes();
```

Docs: `apps/docs/src/content/docs/api/sdks.md`. Types in `src/generated` come from `packages/api-schema/openapi.json`; run `pnpm generate` after the API changes (a test fails when they drift).

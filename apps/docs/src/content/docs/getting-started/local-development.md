---

title: Local development
description: Toolchains, repository layout and the everyday commands.
sidebar: { order: 2 }
---

## Toolchains

| Language       | Version | Used for                                        |
| -------------- | ------- | ----------------------------------------------- |
| Node.js + pnpm | 24 + 11 | API, web, desktop UI, SDKs                      |
| Python + uv    | 3.12    | Inference worker, engines, evals                |
| Rust           | stable  | Desktop shell, realtime gateway, dictation core |

## Layout

```
apps/        web (Next.js) · desktop (Tauri) · docs (this site)
services/    api (Fastify)
packages/    ui (design system) · i18n · api-schema (OpenAPI + AsyncAPI)
python/      engine-sdk · engines · workers · evals
proto/       internal gRPC contracts
models/      engine manifests and the defaults policy
deploy/      compose stack
```

## Everyday commands

```sh
pnpm install && uv sync           # dependencies
docker compose -f deploy/compose/compose.yaml up -d   # infrastructure only
uv run swar-worker                # inference worker on :50051
pnpm --filter @swar/api dev       # API on :8080
pnpm --filter @swar/web dev       # web app on :3000
pnpm --filter @swar/desktop tauri dev   # desktop app

pnpm lint && pnpm typecheck && pnpm test           # TypeScript
uv run ruff check python tools && uv run pytest -q python tools/tests   # Python
cargo clippy --workspace -- -D warnings            # Rust
```

API tests need Postgres; they use the compose instance on port 54329 or `SWAR_TEST_DATABASE_URL`.

## Evals

```sh
SWAR_FASTER_WHISPER_MODEL=base.en uv run swar-eval roundtrip --max-wer 0.15
```

Synthesizes a sentence set with the TTS engine, transcribes it back and reports WER, CER, latency and real-time factor. CI runs it nightly.

It also reports speaker similarity, the cosine similarity of CAM++ embeddings from the `sherpa-diarization` engine:

- With `--reference clip.wav`, each sentence is compared with the reference voice, which measures cloning fidelity.
- Without a reference, each sentence is compared with the first sentence, which measures voice consistency.

Kokoro scores about 0.7 against a clip of the same voice and close to 0 against a different voice. `--min-similarity 0.5` fails the run below that score, and the nightly job uses this gate. Pass `--speaker-engine ''` to skip the similarity check.

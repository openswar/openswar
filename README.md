<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/wordmark-dark.png">
    <img alt="OpenSwar" src="docs/assets/brand/wordmark-light.png" width="360">
  </picture>
</h1>

**Self-hosted voice AI: text to speech, transcription and a voice studio, on your own machine.**

OpenSwar is an open-source alternative to hosted voice platforms. It runs open models (Kokoro for
speech, Whisper for transcription) behind an OpenAI-compatible API and a web studio, so your
audio and text never leave your server. Built by Vumble Studios, with English and Hindi from
day one.

![The OpenSwar studio: quick actions and recent work](docs/assets/screenshots/home.png)

## Status

OpenSwar **0.1** is the server and the web studio. It is young: expect rough edges and breaking
changes before 1.0. What works today and what does not:

| Works in 0.1                                                           | Not yet (marked "Soon" in the app) |
| ---------------------------------------------------------------------- | ---------------------------------- |
| Text to speech with timestamps, effects and pronunciation dictionaries | Voice cloning and voice design     |
| Transcription with speakers, sound tags, subtitles and redaction       | Dubbing, Studio, audiobooks        |
| Realtime transcription over WebSocket, including phone audio           | Voice agents                       |
| Voice isolation, the Reader for articles and books                     | Sound effects and music            |
| Workspaces, roles, SSO, passkeys, audit log, webhooks, quotas          | Desktop dictation app, mobile apps |
| TypeScript and Python SDKs, a CLI, OpenAI-compatible endpoints         | Helm chart                         |

The full plan is in [docs/PLAN.md](docs/PLAN.md) and progress in [docs/ROADMAP.md](docs/ROADMAP.md).

## Install

You need Docker with Compose v2 and about 8 GB of memory for Docker. No GPU needed.

```sh
curl -fsSL https://raw.githubusercontent.com/openswar/openswar/main/deploy/install.sh | bash
```

The script installs to `~/swar`, generates secrets into `~/swar/.env` without printing them,
starts the stack and downloads the models once (a few GB). Open http://localhost:3000 and
create the first account. Read [the script](deploy/install.sh) before running it if you prefer;
the [quickstart](apps/docs/src/content/docs/getting-started/quickstart.md) covers building
from source and every setting.

## Use the API

OpenSwar speaks the OpenAI audio API, so existing clients work by changing the base URL:

```sh
curl http://localhost:8080/v1/audio/speech \
  -H "authorization: Bearer $SWAR_API_KEY" -H "content-type: application/json" \
  -d '{"model":"kokoro-82m","voice":"af_heart","input":"Hello from my own server."}' \
  -o hello.mp3

curl http://localhost:8080/v1/audio/transcriptions \
  -H "authorization: Bearer $SWAR_API_KEY" \
  -F file=@hello.mp3 -F model=faster-whisper-large-v3-turbo
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="swar_sk_...")
client.audio.speech.create(model="kokoro-82m", voice="af_heart", input="Namaste!")
```

Or use the [TypeScript SDK](packages/sdk-ts), the [Python SDK](python/sdk) or the
[`swar` CLI](packages/cli). Create API keys on the Developers page.

## Screenshots

| Text to speech                                             | Speech to text                                     |
| ---------------------------------------------------------- | -------------------------------------------------- |
| ![Text to speech](docs/assets/screenshots/tts.png)         | ![Speech to text](docs/assets/screenshots/stt.png) |
| **Developers**                                             | **Reader**                                         |
| ![Developers page](docs/assets/screenshots/developers.png) | ![Reader](docs/assets/screenshots/reader.png)      |

## Why OpenSwar

- **Private by default.** Audio is processed on your hardware; nothing is sent to a third party.
- **Open models, swappable.** Engines are plugins with manifests and verified licenses
  ([models/registry](models/registry)); add or replace them without touching the API.
- **Built for teams.** Workspaces, custom roles, SSO, audit logs, quotas and data retention
  controls are in the open-source core, not an enterprise tier.
- **Watermarking.** Generated speech can carry an AudioSeal watermark that `POST /v1/detect`
  finds again (an optional model install today; on by default soon).
- **India-ready.** Hindi interface, Hindi text normalization, Aadhaar/PAN/UPI redaction, and
  G.711 audio for telephony.

## Documentation

- [Self-host quickstart](apps/docs/src/content/docs/getting-started/quickstart.md) and
  [local development](apps/docs/src/content/docs/getting-started/local-development.md)
- [API guides](apps/docs/src/content/docs/api/) and [architecture](apps/docs/src/content/docs/architecture/)
- [Master plan](docs/PLAN.md), [roadmap](docs/ROADMAP.md), [decisions](docs/adr/README.md)
- [Changelog](CHANGELOG.md)

## Repository layout

```
apps/      web (Next.js studio), desktop (Tauri, in progress), docs (Starlight)
services/  api (TypeScript, Fastify), realtime (Rust gateway)
crates/    Rust core for dictation and voice activity detection
packages/  ui, i18n, api-schema, sdk-ts, cli
python/    engine-sdk, engines, workers, sdk, evals
models/    engine manifests (weights are downloaded, never committed)
deploy/    Docker Compose stack and installer
```

## Development

Requirements: Node 24 and pnpm, Rust (stable), Python 3.12 and uv, Docker.

```bash
pnpm install && pnpm typecheck && pnpm test             # TypeScript
uv sync && uv run pytest                                # Python
cargo test                                              # Rust
docker compose -f deploy/compose/compose.yaml up -d     # infrastructure
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Contributions are accepted under the DCO
(`git commit -s`); there is no CLA.

## License

The product (apps, services, workers) is licensed under **AGPL-3.0-or-later**. SDKs, the
engine SDK, engine adapters, Rust crates and the UI kit are licensed under **Apache-2.0**.
Each package declares its own license. See [ADR-0001](docs/adr/0001-licensing.md) and
`LICENSES/`. Model weights carry their own licenses, recorded in each engine manifest under
`models/registry/`.

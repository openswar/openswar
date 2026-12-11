# Changelog

All notable changes to OpenSwar are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, minor versions may change the API.

The release workflow copies the section for a tag into the GitHub Release notes, so every
release needs a `## [x.y.z]` heading here.

## [0.1.0-rc.1] - 2026-12-11

Release candidate for 0.1.0, for testing the images and the installer before the stable
release. Everything in the 0.1.0 section below applies. Images are built for amd64 and
arm64.

## [0.1.0] - Unreleased

The first public release: a self-hosted voice server with a web studio, an OpenAI-compatible
API and SDKs. Desktop dictation and mobile apps are not part of this release.

### Speech (text to speech)

- Kokoro 82M voices, served by a Python worker over gRPC; MP3, WAV, Opus, FLAC, AAC, M4A,
  PCM and mu-law output.
- OpenAI-compatible `POST /v1/audio/speech`, plus streaming over WebSocket.
- Word and character timestamps, forced alignment of existing audio.
- Text normalization for English and Hindi (numbers, dates, currency, abbreviations) and
  inline audio tags.
- Pronunciation dictionaries with PLS import and export, editable in the studio.
- An audio effects chain for generated speech.
- Optional AudioSeal watermark on generated speech (install its models with
  `deploy/compose/install-watermark.sh` from a source checkout), and `POST /v1/detect`.

### Transcription (speech to text)

- faster-whisper (large-v3-turbo and medium) behind OpenAI-compatible
  `POST /v1/audio/transcriptions` and `/translations`.
- Speaker diarization, sound event tags, subtitle export (SRT and VTT) and a transcript editor.
- Detection and redaction of personal information in transcripts (rules plus GLiNER for
  names and addresses, with an optional model installed by
  `deploy/compose/install-ner.sh`), and bleeping it out of the audio.
- Resumable multi-GB uploads and long transcriptions as background jobs.
- A realtime transcription gateway in Rust with Silero VAD, single-use browser tokens and
  G.711 mu-law and A-law input for telephony.

### Studio (web app)

- Text to Speech playground, Speech to Text workspace, Voice Isolator, Reader for articles,
  documents and books, Pronunciation editor, generation History and a Developers page.
- Features that are planned but not built yet are marked "Soon" in the sidebar.
- English and Hindi interface.

### Platform

- Accounts, workspaces, custom roles, groups, service accounts and scoped API keys.
- Closed sign-ups by default: after the first account, only invited people and SSO members
  can join (`SWAR_SIGNUP=open` allows anyone).
- Two-step sign-in (TOTP and backup codes), passkeys, session management and workspace
  single sign-on over OIDC with DNS domain verification.
- Audit log with JSONL and CSV export, and signed webhooks with retries for SIEMs.
- Rate limits, concurrency caps, monthly quotas, per-workspace overrides and fair queuing.
- Usage metering in ClickHouse and request logs.
- Workspace policies (engine allowlist, cloud history), history retention, workspace and
  account export and erasure.
- OpenTelemetry traces and a bundled Grafana.

### Developers

- TypeScript SDK (`@swar/sdk`), Python SDK (`swar-sdk`) and the `swar` CLI.
- OpenAPI 3.1 and AsyncAPI 3.0 contracts (`@swar/api-schema`).

### Security

- Realtime tokens, speech streams, gateway sessions and queued jobs stop once the user's
  workspace access or key scopes are revoked.
- Uploads are served only as audio or video, never with a type the uploader chose.
- PLS lexicons parse in linear time and are limited to 2 MB.
- The worker caps the length of audio it decodes and the memory decoded audio uses across
  requests (`SWAR_MAX_AUDIO_SECONDS`, `SWAR_WORKER_AUDIO_MEMORY_MB`).
- Audit logs record the real client address behind the bundled web server and a reverse
  proxy (`SWAR_TRUST_PROXY`).
- Bundled object storage requires keys, and Grafana requires a sign-in.
- Resumable uploads belong to one workspace. Groups and roles need `workspace:read`.
- Only the first account may create a workspace.
- SAML refuses SHA-1 and requires timestamps. SSO redirects stay on the web origin.

### Install

- `deploy/install.sh`: one command that checks Docker, generates secrets, starts the stack
  from released images and downloads model weights up front.
- Docker Compose stack with Postgres, Valkey, SeaweedFS, Temporal, ClickHouse and Grafana;
  every host port can be overridden.

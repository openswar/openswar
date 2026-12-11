# OpenSwar Roadmap — milestones per track

Source of truth for scope: `PLAN.md` §3 (parity matrix). Every `- [ ]` below becomes one GitHub issue under the milestone named in its heading. Tracks run in parallel after Phase 0 (ADR-0003). IDs are stable, so reference them in commits and PRs (e.g. `A1.3`).

---

## Phase 0 — Foundations (blocks all tracks)

- [x] P0.1 Monorepo: pnpm + Turborepo, Cargo workspace, uv workspace, shared configs
- [x] P0.2 Community & legal: LICENSE/LICENSES (REUSE), NOTICE, CONTRIBUTING (DCO), CODE_OF_CONDUCT, SECURITY, GOVERNANCE, MAINTAINERS, templates
- [x] P0.3 CI: lint/format/test for TS, Rust, Python; license gate (code + model weights); affected-only builds; SBOM
- [x] P0.4 Contracts v0: OpenAPI 3.1 (`packages/api-schema`), protobuf (`proto/`), AsyncAPI for WebSockets
- [x] P0.5 `engine-sdk` interfaces + manifest schema + registry loader + two reference engines (Kokoro TTS, faster-whisper STT)
- [ ] P0.6 Eval harness: WER/CER, speaker similarity, MOS predictor, latency/RTF; nightly report (done: `swar-eval` with WER/CER, latency, RTF, TTS→STT round trip, nightly job summary + WER gate, speaker similarity via the `sherpa-diarization` CAM++ embeddings, against a reference clip or the first sentence, with a nightly `--min-similarity` gate; pending: a license-verified MOS predictor)
- [x] P0.7 API skeleton: Fastify, health, auth (Better Auth), workspaces, members, API keys, problem+json, OTel
- [x] P0.8 Inference worker skeleton (Python) + gRPC from API → worker; first end-to-end `/v1/audio/speech`
- [x] P0.9 Design system `packages/ui` (tokens, light/dark, Radix primitives, i18n scaffold, a11y lint)
- [x] P0.10 Web app shell (Next.js) with sidebar IA from §4.1, empty states
- [x] P0.11 Desktop shell (Tauri v2) with tray, settings window, and the shared UI
- [x] P0.12 Compose stack: postgres+pgvector, valkey, S3 (SeaweedFS), temporal, clickhouse, otel/grafana
- [x] P0.13 Docs site (Starlight): architecture, self-host quickstart, contributing

## Launch — v0.1 (Server + Studio)

- [ ] L1 Fresh install in one command: `deploy/install.sh`, released image names in compose, overridable ports, object-store healthcheck and bucket retry, `swar-worker prefetch` so the first transcription is not a model download (done); "Soon" markers on unbuilt studio features and a home page that shows only working features and recent work (done); closed sign-ups by default (`SWAR_SIGNUP=invite`: first account, invited emails, SSO members) so an exposed instance is not open to strangers (done). Pending: a verified run on a clean Linux VM
- [ ] L2 Release pipeline: tagged multi-arch images on GHCR, draft GitHub Release with notes and the installer, npm/PyPI trusted publishing behind a switch, CHANGELOG (done: `.github/workflows/release.yml`, `tools/release/set-version.mjs`, CHANGELOG 0.1.0 section; pending: a first run on GitHub with an rc tag)
- [ ] L3 Launch kit: README, positioning, comparison, screenshots, demo script, post drafts, press kit, name decision (done)

## Track A — Dictate (desktop)

**A1 Core dictation**

- [ ] A1.1 audio-core: capture, resample, pre-roll, AGC, device selection, mic test
- [ ] A1.2 Silero VAD + trimming (started: `crates/vad` runs Silero VAD v5 (embedded, MIT) with ONNX Runtime at 8–48 kHz with hysteresis start/stop events, plus the energy detector as fallback; used by the realtime gateway; desktop trimming pending)
- [ ] A1.3 Global hotkeys: PTT, hands-free, double-tap, cancel, dismiss, paste/copy last; Fn/CapsLock/mouse buttons; ≤4 bindings; reserved-combo validation; reset
- [ ] A1.4 Local STT (Parakeet v3 via sherpa-onnx; Whisper-turbo via whisper.cpp) + model download manager
- [ ] A1.5 Remote STT (OpenSwar server / BYO provider)
- [ ] A1.6 Text insertion: macOS AX + paste, Windows UIA + SendInput, Linux IBus/Fcitx + portal fallback; clipboard restore
- [ ] A1.7 Flow Bar overlay: states, waveform, drag/dock, multi-display, hide 1h, click-through
- [ ] A1.8 Languages: multi-select, auto-detect, variants
      **A2 Smart text**
- [ ] A2.1 Deterministic pass: spoken punctuation, numbers, lists, verbatim spans (started: `crates/dictation` `Formatter` with English + Hindi punctuation/layout commands incl. ambiguous "period", `literal` escape, bullets, quotes/parens; number words → digits (years, decimals, percent, ordinals, digit strings; small numbers stay words); spoken emails/domains; protected URLs/emails/paths/identifiers; replacements, term casing, snippets; JSON config; numbered lists and FFI binding pending)
- [ ] A2.2 Local cleanup LLM (llama.cpp): fillers, backtrack, grammar; levels None/Light/Medium; edit-distance guardrail
- [ ] A2.3 Undo/Redo AI edit (raw always kept, diff view)
- [ ] A2.4 Dictionary: manual, misspelling→correction, import/export, STT hotword biasing, auto-learn from corrections
- [ ] A2.5 Snippets: triggers, rich-text expansion, import (plain-text trigger expansion in `crates/dictation`)
- [ ] A2.6 Styles per app category (Personal/Work/Email/AI/Document/Other) × Formal/Casual/Very casual/Excited
      **A3 Hub**
- [ ] A3.1 Home/history (by date, copy, retry, play, delete, flag) + retention keep/24h/never + encryption at rest
- [ ] A3.2 Insights: WPM, words, fixes, categories, heatmap, streaks
- [ ] A3.3 Settings: General, System (launch at login, bar, notifications, dock, mute/pause media), Engines, Account, Data & Privacy
- [ ] A3.4 Onboarding wizard: permissions, mic test, shortcut test, languages, practice
- [ ] A3.5 Auto-update (signed) + crash reporting (opt-in)
      **A4 Pro**
- [ ] A4.1 Command Mode (selection → instruction → replace; draft; wake prefix; web search handoff)
- [ ] A4.2 Transforms: Polish (rules, samples), Prompt Engineer, custom (≤8) with shortcuts, diff toolbar, auto-apply
- [ ] A4.3 Context awareness (AX/UIA text, URL, optional OCR; exclusions: password fields, banking apps)
- [ ] A4.4 Vibe coding: identifier casing, workspace lexicon, file tagging; VS Code/Cursor extension
- [ ] A4.5 Scratchpad: TipTap notes, tabs, versions, pin, images, search, dictate-into, transforms
- [ ] A4.6 Device sync (SQLite ↔ server; Yjs for notes)
- [ ] A4.7 MCP server (notes, history, meetings)
      **A5 Notetaker**
- [ ] A5.1 System audio + mic capture (ScreenCaptureKit, WASAPI loopback, PipeWire)
- [ ] A5.2 Meeting detection + calendar (ICS/Google/Microsoft) + reminders + auto-start/stop + max length
- [ ] A5.3 Live transcript + diarization + notepad (hidden/open/side-by-side), hide from screen capture
- [ ] A5.4 Summaries + Ask across meetings (RAG with citations)
- [ ] A5.5 Sharing (private/team/link, auto-share), consent notice, folders, import (Otter/Zoom/Granola exports)

## Track B — Voice core & API

**B1 TTS**

- [ ] B1.1 TTS playground: voice/model pickers, capability-driven settings, generate/regenerate, history, downloads (MP3/WAV/FLAC/M4A/Opus/PCM/μ-law) (started: web playground with voice/model pickers, JSON-Schema-driven settings, MP3/WAV/Opus/FLAC/M4A, session history + download; `/v1/voices`; API also serves AAC (ADTS), M4A and 8 kHz μ-law; persistent history (B4.6) pending)
- [x] B1.2 Streaming TTS (HTTP chunked + WebSocket input streaming) with timestamps (HTTP chunked output; `/v1/audio/speech/stream` WebSocket per the AsyncAPI contract with sentence-level incremental synthesis, PCM/MP3/Opus/WAV, resampling, usage, query-key auth for browsers; engine word timings (Kokoro) aligned to characters: `/v1/audio/speech/with-timestamps` and per-sentence `alignment` on the stream)
- [ ] B1.3 Engines: Kokoro, Qwen3-TTS, VoxCPM2, CosyVoice 3 (after license check)
- [ ] B1.4 Audio-tag normaliser; text normalisation (started: `swar_engine_sdk.text` in the worker: canonical audio tags (kept for `audio_tags` engines, removed otherwise), English normalization of currency incl. lakh/crore, times, ISO dates, ordinals, temperatures, units, fractions, phone numbers, abbreviations; Hindi (rupees, percent, साढ़े/सवा/पौने times, units, dates); `apply_text_normalization` auto/on/off on speech + stream; per-engine tag dialects pending until an `audio_tags` engine lands)
- [x] B1.5 Audio effects chain: filter, noise bed, space, distance (worker `effects.py`: FFmpeg filter presets, convolution reverb, distance, generated noise beds; `effects` on speech + stream; playground controls)
- [x] B1.6 Pronunciation dictionaries (alias + phoneme, PLS import/export) + UI (started: `/v1/pronunciation-dictionaries` CRUD, PLS import/export, preview; `pronunciation_dictionaries` on `/v1/audio/speech` and the speech stream; IPA phoneme segments passed to engines with the `phonemes` feature (Kokoro); SDKs; web editor with rule table, PLS import/export, preview and listen, and a dictionary picker in the TTS playground)
      **B2 STT**
- [x] B2.1 Batch STT: upload (multi-GB, resumable), detect language, keyterms, audio events, diarization, word timestamps (started: web upload/drag-drop, auto/explicit language, keyterms, timestamped segments with click-to-seek, TXT/SRT/VTT/JSON export; diarization: `diarize`/`num_speakers` on transcriptions and translations via sherpa-onnx pyannote segmentation + CAM++ on CPU, run alongside STT, speaker on words/segments, speaker-aware SRT/VTT/text, editor speaker rename/reassign and speaker-aware exports; audio events: `tag_audio_events` via sherpa-onnx CED-mini windows → `audio_events` + inline (laughter) markers, STT page switch and seekable sound chips; resumable multi-GB upload: tus 1.0 `/v1/uploads` (creation, termination, expiration; owner-scoped, expiring files on disk), `upload_id` on transcriptions/translations, worker `PrepareAudio` streaming RPC that re-encodes any audio/video to 16 kHz mono Opus, STT page tus client with resume and progress; background jobs: `async=true` → 202 + `/v1/audio/transcriptions/jobs` (status, result in any format, list, cancel), Postgres queue with leases shared by API replicas (memory in local mode), retries on worker outages, usage/quota counted on completion, `transcription.job.completed`/`.failed` webhooks; the STT page runs large files as jobs and resumes waiting after a reload; `upload_id` on `/v1/audio/redact`)
- [ ] B2.2 Realtime STT WebSocket (Rust gateway): partials, VAD/manual commit, PCM/μ-law (started: `services/realtime` axum gateway per the AsyncAPI contract: PCM 8–48 kHz, energy VAD with pre-roll and manual commit, adaptive partials, ordered finals with word timings, auth via API `/v1/whoami`; G.711 μ-law/A-law input (`encoding`); Silero VAD via `crates/vad` (`SWAR_REALTIME_VAD=energy` to opt out); a streaming-native engine pending)
- [x] B2.3 Transcript editor + subtitle editor (shared timeline component); exports TXT/JSON/HTML/SRT/VTT/DOCX/PDF (web STT page: word-highlighted transcript with click-to-seek and in-place edits, subtitle table with timecode fields, reading-speed and overlap checks, split at cursor/merge/insert/delete, re-cut into subtitle-sized cues, shift all, live caption preview over video; waveform timeline with drag to move/retime; undo/redo; per-browser drafts; exports generated client-side, DOCX without dependencies, PDF via the browser's print-to-PDF; speaker labels, rename and reassign since B2.1)
- [x] B2.4 Forced alignment API (`/v1/forced-alignment`: prompted Whisper word timings + banded sequence alignment with multi-word joins and interpolation; word/character timings with loss; SDKs; also forwards the transcription `prompt` field to the engine)
- [x] B2.5 Entity detection + redaction (pattern + checksum detection of email (incl. spoken), URL, UPI, card (Luhn), Aadhaar (Verhoeff), phone, PAN, IFSC, IPv4; `entity_detection`/`redact` on transcription with word times; `/v1/text/entities`; STT page switch; audio bleeping: `/v1/audio/redact` (worker `MaskAudio` RPC, beep or silence at the source rate) + STT page download; names and addresses (`person`, `address`) from GLiNER PII run as ONNX (int8 embeddings) in the worker (`RecognizeEntities` RPC, `tools/export_gliner.py`, `install-ner.sh`), merged with pattern matches, skipped or 422 without the model)
      **B3 Voices**
- [ ] B3.1 My Voices, collections, sharing (user/group/link), history, consent record
- [ ] B3.2 Instant clone with consent verification (phrase + speaker match)
- [ ] B3.3 Voice Design (prompt → 3 previews → save)
- [ ] B3.4 Voice Library/Explore: search, audio-similarity search (pgvector), filters, sort, collections, previews
- [ ] B3.5 Voice Changer (upload/record, denoise option) — OpenVoice v2, RVC
- [ ] B3.6 Voice Isolator — Demucs fork + DeepFilterNet (started: `POST /v1/audio/isolation` on the `sherpa-denoise` engine — DPDFNet2 48 kHz via sherpa-onnx, Apache-2.0 weights, chunked with crossfades, `attenuation_limit_db`; worker `Denoise` RPC and `DenoiseEngine` SDK protocol; `isolation` usage kind; SDKs; web Voice Isolator page with strength presets and A/B players. Pending: music/stem separation (Demucs), video re-mux, history)
      **B4 Platform API**
- [ ] B4.1 OpenAI-compatible endpoints (started: /v1/audio/speech, /v1/audio/transcriptions incl. srt/vtt/verbose_json, /v1/audio/translations (Whisper medium, `translation` feature), /v1/models; realtime pending)
- [x] B4.2 API keys (scopes, quotas), service accounts, webhooks (signed, retried), single-use tokens (started: scoped, expiring keys with create/list/revoke API and web Developers page with OpenAI-SDK quickstart; single-use tokens (`/v1/single-use-tokens`: one realtime session per token, ≤15 min, issuer identity narrowed to `audio`, atomic GETDEL redemption in the limit store, accepted by the Rust gateway via `?token=`); quotas live since E5; webhooks done: Standard Webhooks signatures, Postgres queue with SKIP LOCKED leases, 8 attempts over ~28 h, auto-disable after 15 exhausted deliveries, SSRF guard checked after DNS, `speech.generated` / `transcription.completed` / `audit.*` events for SIEM streaming, SDK `verifyWebhook` helpers; service accounts done: workspace-owned keys with a scope ceiling applied at verification, disable/delete stop all their keys, personal keys refused once their creator leaves and revoked on removal; per-key quota overrides tracked under E5)
- [ ] B4.3 Usage metering → ClickHouse; usage dashboards; request logs (started: per-request events for speech, transcription, streaming speech and realtime-gateway transcription sessions in ClickHouse with retention TTL; `/v1/usage` summaries and `/v1/usage/requests` log with `usage` scope; Developers page usage chart, totals and request log; quotas and Grafana dashboards pending)
- [ ] B4.4 SDKs TS + Python (generated + ergonomic layer), CLI `swar` (started: `@swar/sdk` with OpenAPI-generated types (drift-tested), streaming speech, multipart transcription, pagination helpers and both realtime WebSocket sessions; `swar-sdk` Python (sync + async HTTP, realtime over websockets); `@swar/cli` with speak/transcribe/voices/models/history/usage/whoami; package publishing, Schemathesis contract tests and agent/voice endpoints pending)
- [x] B4.5 AudioSeal watermark on all outputs + `/v1/detect` (done: AudioSeal (MIT code and weights) exported to ONNX by `tools/export_audioseal.py` (5 s windows, cross-faded), applied by the worker to every Synthesize output before resampling/encoding with a 16-bit instance tag (`SWAR_WATERMARK` auto/on/off, `SWAR_WATERMARK_MESSAGE`), `x-swar-watermarked`, worker RPC `DetectWatermark`, `POST /v1/detect` with TS/Python SDK `detect`, `deploy/compose/install-watermark.sh`; verified live with Kokoro MP3 (probability 0.999, transcript unchanged); per-workspace watermark policy pending with Dubbing)
- [ ] B4.6 Unified history + assets library (started: TTS output saved per workspace to S3 or local disk with `/v1/history` list/get/audio/delete, `store: false` opt-out, History page and playground recents; transcripts (`stt`) kept with source media and verbose transcript, `PATCH` saves editor edits, History → Open in transcript editor, editor Save; other kinds and the assets library pending)

## Track C — Production tools

- [ ] C1 Sound effects: prompt/duration/loop/influence, 4 variants, history/favorites/explore (opt-in Stable Audio Open; track permissive model)
- [ ] C2 Music: prompt, lyrics, sections, include/exclude styles, reference audio, inpaint/extend, variants, share (ACE-Step 1.5, DiffRhythm)
- [ ] C3 Dubbing pipeline (Temporal): separate → transcribe → diarize → translate → clone-TTS → time-fit → mix → optional lip-sync (LatentSync); URL import; manual CSV mode
- [ ] C4 Dubbing Studio editor: speaker cards, translation edits, clips, split/merge, regenerate stale, per-clip/track voices, exports (AAC/MP3/WAV/ZIP/AAF/SRT/CSV)
- [ ] C5 Studio audio projects: chapters, paragraphs, overrides, breaks, lock, generation history, play-ahead, music/SFX tracks, comments, share links, export metadata/loudness
- [ ] C6 Audiobooks: EPUB/PDF import, section picker, multi-cast character detection, pronunciation auto-detect, publish targets (RSS/podcast feed, Reader, file)
- [ ] C7 Text-to-dialogue (Dia/Qwen3) + dialogue playground
- [ ] C8 Voice Remix
- [ ] C9 Podcast generator (doc → 2-host script → dialogue audio)
- [ ] C10 Studio video projects: library, script, captions + styles, multi-track, aspect ratios, FFmpeg render
- [ ] C11 Studio Agent (plan/create)
- [ ] C12 Professional voice clone: dataset prep, verification, fine-tune workflow, per-engine status
- [ ] C13 Realtime speech translation

## Track D — Agents

- [ ] D1 Agent service + editor tabs: Agent, Voice, Knowledge, Tools, Workflow, Analysis, Tests, Security, Advanced, Widget, Privacy, Channels
- [ ] D2 Realtime runtime: LiveKit Agents, Silero VAD, Smart Turn, interruptions, timeouts, noise filter; local/BYO LLM
- [ ] D3 Knowledge base: files/URLs/text, auto/prompt mode, RAG (hybrid), folders, sync
- [ ] D4 Tools: client, webhook (secrets), code (sandbox), MCP, system tools (end, transfers, language, DTMF, voicemail, state, flag)
- [ ] D5 Workflows + procedures (React Flow editor; runtime state machine)
- [ ] D6 Dynamic variables, overrides, auth (signed URLs, allowlists)
- [ ] D7 Analysis: success criteria, data collection, sentiment, topics, smart search
- [ ] D8 Tests: simulation, next-reply, tool-call, mocking, repeat runs; CLI agents-as-code
- [ ] D9 Conversations + analytics dashboard + alerts + OTel export + post-call webhooks
- [ ] D10 Widget web component + shareable page
- [ ] D11 Telephony: SIP trunk, provider adapters (Twilio, Telnyx, Plivo, Vonage), inbound/outbound, campaigns, SMS/WhatsApp
- [ ] D12 Versioning: branches, drafts, deployments, traffic split, experiments
- [ ] D13 Privacy: retention, audio saving, redaction, zero-retention
- [ ] D14 SDKs: React, React Native, Swift, Kotlin

## Track E — Platform, teams, admin

- [ ] E1 Workspaces, seats, roles & custom permissions, groups, resource sharing (started: custom roles with a permission catalogue (API keys, service accounts, webhooks, audit log, privacy) via Better Auth dynamic access control, `GET /v1/roles`, groups that lend a role to their members, Members and roles panel on the Workspace page. Pending: resource sharing, seats)
- [ ] E2 SSO (SAML/OIDC via SAML Jackson), SCIM, domain verification & capture, 2FA/passkeys, session management (started: TOTP two-step sign-in with backup codes and trusted devices (Better Auth two-factor plugin, `two_factor` table), sign-in code step, session list and revoke in Settings → Security, audited enable/disable and revocations; passkeys (WebAuthn via `@better-auth/passkey`, `SWAR_PASSKEY_RP_ID`, Settings list, "Sign in with a passkey"); workspace OIDC SSO via `@better-auth/sso` instead of SAML Jackson (no extra service): DNS TXT domain verification, members provisioned into the workspace without a personal one, guarded discovery for public IdPs, Workspace → Single sign-on panel, "Sign in with SSO". Pending: SAML UI, SCIM, enforcing SSO per domain)
- [ ] E3 Audit log + SIEM export (started: append-only `audit_event` table; sign-up/sign-in/failed sign-in, API keys, single-use tokens, members and invitations via Better Auth hooks, history and pronunciation changes, exports; `GET /v1/audit-log` for owners/admins, `audit`-scoped keys and instance keys; JSONL/CSV export; retention; `SWAR_TRUST_PROXY`; SDKs; Workspace page view. Pending: push delivery to SIEM endpoints (webhook/syslog), tamper-evidence hash chain)
- [ ] E4 Org policies: context awareness, notes, transforms, cloud history, mute, app blocklist, training lock, engine allowlist (model approvals) (started: `workspace_policy` with all eight fields, `GET /v1/policy` for clients, `GET/PUT /v1/workspace/policy` for admins with audit, Workspace page panel; server enforces engine allowlist (HTTP and websocket TTS) and cloud history. Pending: desktop honouring the client fields (A track), policy-level enforcement of training opt-in once it exists)
- [x] E5 Quotas, rate limits, concurrency, fair queuing (done: per-credential requests/min, per-workspace inference concurrency and monthly TTS-character/STT-second quotas in Valkey (in-memory fallback), re-seeded from ClickHouse usage; OpenAI-style headers, 429 problem types, `GET /v1/limits`, realtime gateway checks via `/v1/realtime/authorize`; per-workspace overrides (operator admin API `/v1/admin/workspaces/{id}/limits`, `workspace_limits` table, 30 s cache) and per-key caps (rpm + monthly quotas counted per key, seeded from ClickHouse by key) done; fair queuing per replica (`SWAR_INFERENCE_CAPACITY`, least-busy workspace first, FIFO within one, 503 `overloaded` after `SWAR_QUEUE_TIMEOUT_S`, `GET /v1/admin/queue`) done)
- [ ] E6 Optional billing module (Stripe / Lago), credits, invoices
- [ ] E7 Data residency (per-region stacks), zero-retention mode, GDPR export/delete (started: per-workspace history retention (`workspace_privacy`; keep / N days / 0 = zero retention that stores nothing and clears existing items; daily prune), owner-only JSON export `GET /v1/workspace/export` without secrets, owner-only `DELETE /v1/workspace` with slug confirmation that removes stored audio, Workspace page section, audited; ClickHouse usage events erased with the workspace; per-user export `GET /v1/me/export` and account erasure `DELETE /v1/me` (sole-member workspaces deleted, sole owners of shared workspaces blocked) with a Settings section; pending: per-region stacks)
- [ ] E8 Instance admin: engines/GPU pools, queues, tenants, health
- [ ] E9 Helm chart + KEDA autoscaling + backup/DR runbooks
- [ ] E10 MDM config profiles for desktop

## Track F — Mobile

- [ ] F1 Rust core via UniFFI (Swift/Kotlin bindings)
- [ ] F2 iOS app (history, dictionary, snippets, notes, settings) + keyboard extension (mic, insert, 123/ABC) + Action Button + App Intents
- [ ] F3 Android app + IME + overlay bubble (tap/hold, drag, size) + accessibility insertion; banking-app exclusion; work profile
- [ ] F4 On-device STT (Moonshine / Parakeet via sherpa-onnx) + server mode
- [ ] F5 Mobile reader & TTS
- [ ] F6 Store/F-Droid release pipeline

## Track G — Ecosystem

- [ ] G1 Flows canvas: nodes for every engine, run, templates (just me/workspace/link/explore), Flows Agent, live collaboration
- [ ] G2 Reader: import (PDF/EPUB/DOCX/MD/TXT/URL/scan), word highlighting, speed ≤4×, sleep timer, bookmarks, offline, sync, character voices; browser extension
  - Web reader done: paste or import TXT/MD/HTML/DOCX/EPUB (parsed in the browser), word highlighting from `/v1/audio/speech/with-timestamps` alignment, click-to-read, speed 0.75–4×, sleep timer, bookmarks, resume position, media keys, library in localStorage. Remaining: PDF/scan/URL import, offline, sync, character voices, browser extension
- [ ] G3 Audio Native embed: player web component, allowlist, analytics, CMS guides
- [ ] G4 Community voice library sharing (notice periods, moderation, licensing metadata)
- [ ] G5 More SDKs (Go, Swift, Kotlin), hosted MCP
- [ ] G6 BYO image/video engines + open video models (optional)
- [ ] G7 ElevenLabs-shaped compat adapter (ADR-0005, after legal review)

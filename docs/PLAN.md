# Master Plan — Open-Source Voice Platform (ElevenLabs + Wispr Flow in one product)

Status: **v1.1 — AGREED** · Date: 2026-12-04
Name: **OpenSwar** by Vumble Studios (ADR-0002; renamed from the provisional "Swar" on 2026-12-11). Research inputs: `docs/research/01..03`.

---

## 0. What we are building

One open-source product with two halves that share one voice engine layer:

| Half               | Equivalent                                    | What it does                                                                                                                           |
| ------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Dictate**        | Wispr Flow (+ Notetaker)                      | System-wide voice typing in any app, with AI cleanup, commands, styles, dictionary, snippets, notes and meeting notes                  |
| **Create / Build** | ElevenLabs (Creative + API + Agents + Reader) | TTS, STT, voice cloning/design, voice changer, isolator, SFX, music, dubbing, studio, audiobooks, conversational agents, developer API |

### Principles (non-negotiable)

1. **Local-first, cloud-optional.** Every feature that can run on a laptop does, offline. The same features scale out on a self-hosted server or a hosted cloud. One codebase, three deployment modes (§5.1).
2. **Truly open.** OSI-licensed code. **Bundled default models must have commercially usable weights** (MIT/Apache/BSD/CC-BY). Non-commercial models can be installed only as opt-in "community engines" with a visible license badge (research file 03).
3. **Engine-agnostic.** Every capability sits behind a stable engine interface. Models are swappable plugins, and the UI adapts to each engine's declared capabilities. Bring-your-own-key cloud providers are just more engines.
4. **API-first.** Every UI action is a public, documented API call (OpenAPI 3.1 + AsyncAPI). The UI has no private backdoors.
5. **Responsible by default.** Consent-verified cloning, AudioSeal watermarking on generated audio, a detector endpoint, and an audit trail.
6. **Boring, proven infrastructure.** Postgres, S3, Temporal, LiveKit, OpenTelemetry. No exotic dependencies.

### Honest scope notes (things we will _not_ copy 1:1)

- **Productions** (human transcription/dubbing marketplace), **Payouts** (paying voice owners), the **Music Marketplace** and the **audiobook store** are businesses, not software. We ship the software hooks (sharing, licensing metadata, publish targets) and leave the paid business layer to operators.
- **Image & Video generation** is out of our core (it's not voice). It's delivered through the Flows engine with bring-your-own providers and open video models as optional engines.
- **Model quality:** at launch, open models trail the best proprietary voices in some languages and in SFX. The plan closes the gap through engine swaps, without rewrites.

---

## 1. Decisions (locked — see `docs/adr/`)

| #   | Decision     | Outcome                                                                                                                    |
| --- | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| D1  | Code license | AGPL-3.0-or-later for apps/services; Apache-2.0 for SDKs, engines, crates, UI kit; DCO ([ADR-0001](adr/0001-licensing.md)) |
| D2  | Name         | **OpenSwar** by Vumble Studios ([ADR-0002](adr/0002-name.md))                                                              |
| D3  | Delivery     | Phase 0 first, then **all tracks in parallel** ([ADR-0003](adr/0003-delivery-all-tracks-in-parallel.md))                   |
| D4  | Languages    | TypeScript + Rust + Python ([ADR-0004](adr/0004-languages.md))                                                             |
| D5  | Compat APIs  | OpenAI-compatible now; ElevenLabs-shaped adapter later ([ADR-0005](adr/0005-compat-apis.md))                               |
| D6  | Hosting      | Local + self-host first, hosted-ready ([ADR-0006](adr/0006-hosting.md))                                                    |
| D7  | Mobile       | Native Swift/Kotlin + shared Rust core ([ADR-0007](adr/0007-mobile.md))                                                    |
| D8  | Governance   | Project lead decides ([ADR-0008](adr/0008-governance.md))                                                                  |

## 2. Product surfaces

| Surface                                 | Tech                                                                                                      | Contents                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Desktop app** (macOS, Windows, Linux) | Tauri v2 + Rust core + shared React UI                                                                    | Dictation (Flow Bar, hotkeys, insertion), Hub, Scratchpad, Notetaker, **plus the full Create UI** running against local engines or a server |
| **Web app**                             | Next.js + shared React UI                                                                                 | All Create/Build features, team admin, agents, API keys, usage                                                                              |
| **Mobile**                              | iOS keyboard extension + app; Android IME + floating bubble + app                                         | Dictation, notes, history, TTS reader                                                                                                       |
| **Server**                              | Docker Compose (single box, CPU or GPU) / Helm (Kubernetes)                                               | API, realtime gateway, workers, agent runtime                                                                                               |
| **Developer**                           | REST + WebSocket + WebRTC API, SDKs (TS, Python → Go, Swift, Kotlin), CLI, MCP server, embeddable widgets | Everything the UI can do                                                                                                                    |
| **Reader**                              | Web + mobile + browser extension                                                                          | Listen to any doc/article/ebook with highlighting                                                                                           |

---

## 3. Feature parity matrix

Legend: Phase = delivery phase (§9). Engine = default open engine (alternatives in research 03).

### 3.1 Dictation (Wispr Flow parity)

| Feature                                                                                                                                    | Our implementation                                                                                   | Engine / mechanism                           | Phase |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------- | ----- |
| System-wide dictation in any text field                                                                                                    | Rust core: capture → STT → post-process → insert                                                     | —                                            | 1     |
| Push-to-talk, hands-free toggle, double-tap, cancel, dismiss                                                                               | Global hotkeys incl. Fn/CapsLock/mouse buttons, ≤4 bindings/action, reserved-combo validation, reset | `rdev`/CGEventTap, Win32 hooks, evdev/portal | 1     |
| Paste last / copy last transcript                                                                                                          | Hotkeys + tray menu                                                                                  | —                                            | 1     |
| Local or remote STT                                                                                                                        | Local: Parakeet v3 / Whisper-turbo; remote: our server or BYO provider                               | sherpa-onnx, whisper.cpp                     | 1     |
| 100+ languages, auto-detect, variants                                                                                                      | Language picker, multi-select, auto-detect                                                           | Whisper LID + per-engine                     | 1     |
| Filler removal, backtrack, punctuation, lists, smart format                                                                                | Post-processing pipeline: rules + small local LLM                                                    | Qwen3-1.7B/4B via llama.cpp                  | 1     |
| Auto cleanup levels None / Light / Medium + Undo/Redo AI edit                                                                              | Raw transcript always kept; each edit is a reversible diff                                           | same                                         | 1     |
| Whisper-quiet speech                                                                                                                       | Input gain/AGC + model choice                                                                        | audio-core                                   | 1     |
| Personal dictionary (manual + auto-learn from corrections)                                                                                 | Bias STT via hotwords/keyterms + replacement rules; correction watcher                               | sherpa hotwords / Whisper prompt             | 1     |
| Snippets (voice trigger → rich text)                                                                                                       | Trigger match post-STT; rich-text paste                                                              | —                                            | 1     |
| Styles per app category (Formal/Casual/Very casual/Excited)                                                                                | Active-app detection → category → style prompt                                                       | LLM                                          | 1     |
| Flow Bar (states, drag/dock, hide 1h, multi-display)                                                                                       | Tauri transparent always-on-top window                                                               | —                                            | 1     |
| History (by date, copy, retry, play, delete, flag) + retention (keep/24h/never)                                                            | Local SQLite, encrypted at rest                                                                      | —                                            | 1     |
| Insights (WPM, words, fixes, category usage, heatmap, streaks)                                                                             | Local analytics                                                                                      | —                                            | 1     |
| Mute/pause media while dictating                                                                                                           | OS media APIs                                                                                        | —                                            | 1     |
| Onboarding (permissions, mic test, shortcut test, languages, practice)                                                                     | Guided wizard                                                                                        | —                                            | 1     |
| Command Mode (voice-edit selection, draft, "hey <name>")                                                                                   | Selection capture → LLM instruction → replace                                                        | local LLM or BYO                             | 3     |
| Transforms (Polish, Prompt Engineer, ≤N custom, rules, writing samples, diff view)                                                         | Prompt templates + shortcuts + diff UI                                                               | LLM                                          | 3     |
| Context awareness (read nearby text, site recognition; skip passwords/banking)                                                             | AX/UIA text read, opt-in screenshot OCR                                                              | —                                            | 3     |
| Vibe coding (variable casing, file tagging in IDEs)                                                                                        | Identifier lexicon from open workspace + IDE extension (VS Code/Cursor)                              | —                                            | 3     |
| Scratchpad notes (rich text, tabs, versions, pin, images, transforms)                                                                      | TipTap editor, local-first sync                                                                      | —                                            | 3     |
| Notetaker (bot-free capture, detection, calendar, live transcript, notepad, summaries, Ask across meetings, share, consent notice, import) | System-audio + mic capture, diarization, RAG over meetings                                           | STT + pyannote + LLM                         | 3     |
| MCP server / connectors                                                                                                                    | Expose notes, history and meetings as MCP tools                                                      | —                                            | 3     |
| Team shared dictionary/snippets, admin policies, SSO, SCIM, MDM, audit                                                                     | Workspace features (§3.4)                                                                            | —                                            | 6     |
| iOS keyboard, Action Button, Shortcuts; Android bubble + IME                                                                               | Native shells + Rust core via UniFFI                                                                 | Moonshine / Parakeet on-device               | 6     |

### 3.2 Create (ElevenLabs Creative parity)

| Feature                                                                                                                                                                                            | Our implementation                                                                                                                | Default engine(s)                                                | Phase |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----- |
| TTS playground (voice/model pickers, stability/similarity/style/speed/boost — shown per engine capability, generate/regenerate, history, downloads MP3/WAV/FLAC/M4A/Opus)                          | Capability-driven settings panel                                                                                                  | Kokoro (fast), Qwen3-TTS / VoxCPM2 (expressive + clone)          | 2     |
| Audio tags / emotion, dialogue mode (multi-speaker)                                                                                                                                                | Tag normaliser maps `[whispers]` etc. to each engine's dialect                                                                    | Qwen3-TTS instruct, Dia (dialogue)                               | 2 / 4 |
| Audio effects (filter, noise bed, space, distance)                                                                                                                                                 | DSP chain (Rust or FFmpeg filters)                                                                                                | —                                                                | 2     |
| Text normalisation, pronunciation dictionaries (alias + IPA/CMU phoneme rules, PLS import/export)                                                                                                  | Shared normaliser service                                                                                                         | —                                                                | 2     |
| Speech to Text (upload ≤ multi-GB, language detect, audio-event tags, keyterms, diarization, timestamps)                                                                                           | Batch pipeline on workers                                                                                                         | WhisperX + Parakeet/Canary + pyannote                            | 2     |
| Realtime STT (WebSocket, VAD/manual commit, partials)                                                                                                                                              | Rust realtime gateway                                                                                                             | Parakeet streaming / Kyutai STT                                  | 2     |
| Transcript editor (WYSIWYG, click-to-seek, split/merge/add, align words, speakers, export TXT/JSON/HTML/SRT/VTT/DOCX/PDF)                                                                          | Shared timeline editor component                                                                                                  | forced alignment (sherpa/WhisperX)                               | 2     |
| Subtitle editor (rules: chars/line, lines, duration; cues)                                                                                                                                         | Same editor, subtitle mode                                                                                                        | —                                                                | 2     |
| Voice Changer (upload/record, settings, remove background noise)                                                                                                                                   | Speech-to-speech                                                                                                                  | OpenVoice v2 (zero-shot), RVC (trained)                          | 2     |
| Voice Isolator (≤1h)                                                                                                                                                                               | Separation + denoise                                                                                                              | Demucs fork + DeepFilterNet 3                                    | 2     |
| Voices: My Voices, collections, tags, sharing, history                                                                                                                                             | Voice entity + collections                                                                                                        | —                                                                | 2     |
| Voice Library / Explore (search incl. audio-similarity search, filters, sort, previews)                                                                                                            | Speaker embeddings in pgvector                                                                                                    | ECAPA/WavLM embeddings                                           | 2     |
| Instant clone (≥10s, consent)                                                                                                                                                                      | Zero-shot reference voices                                                                                                        | Qwen3-TTS / VoxCPM2 / CosyVoice                                  | 2     |
| Voice Design (prompt → 3 previews → save)                                                                                                                                                          | Text-to-voice                                                                                                                     | Qwen3-TTS VoiceDesign / VoxCPM2                                  | 2     |
| Voice Remix (gender/accent/style/pacing, prompt strength)                                                                                                                                          | Design model conditioned on reference                                                                                             | Qwen3-TTS design+clone                                           | 4     |
| Professional clone (30min+ data, cleaning, verification, fine-tune per model, status)                                                                                                              | Temporal workflow → LoRA/full fine-tune on GPU                                                                                    | per-engine trainers                                              | 7     |
| Sound Effects (prompt, duration, loop, influence, 4 variants, history/favorites/explore)                                                                                                           | SFX engine                                                                                                                        | ⚠️ Stable Audio Open (opt-in); permissive model = gap            | 4     |
| Music (prompt, lyrics, sections, styles include/exclude, reference audio, inpaint/extend, variants, share)                                                                                         | Song editor                                                                                                                       | ACE-Step 1.5, DiffRhythm                                         | 4     |
| Dubbing (upload/URL, languages, auto pipeline, watermark policy)                                                                                                                                   | Temporal pipeline: separate → transcribe → diarize → translate (LLM) → clone-TTS per speaker → time-fit → mix → optional lip-sync | Demucs, WhisperX, LLM, Qwen3/CosyVoice cross-lingual, LatentSync | 4     |
| Dubbing Studio (speaker cards, translation edit, clip timeline, split/merge, regenerate stale, voice per clip/track, export AAC/MP3/WAV/ZIP/AAF/SRT/CSV, manual CSV mode)                          | Shared timeline editor                                                                                                            | same                                                             | 4     |
| Studio — audio projects (chapters, paragraphs, per-paragraph voice/settings, breaks, lock, generation history, play-ahead, music/SFX tracks, comments, share links, export with metadata/loudness) | Studio service + editor                                                                                                           | TTS engines                                                      | 4     |
| Studio — video projects (library, script, captions with styles, multi-track, aspect ratios)                                                                                                        | Timeline + FFmpeg render                                                                                                          | —                                                                | 5     |
| Studio Agent (plan/create co-editor)                                                                                                                                                               | LLM tool-calling over the Studio API                                                                                              | LLM                                                              | 5     |
| Audiobooks (EPUB/PDF import, section picker, multi-cast character detection, pronunciation auto-detect, publish targets)                                                                           | Import pipeline + LLM character attribution                                                                                       | LLM + TTS                                                        | 4     |
| Podcast generation (GenFM-style: doc → 2-host script → dialogue audio)                                                                                                                             | Template over LLM + dialogue TTS                                                                                                  | LLM + Dia/Qwen3                                                  | 5     |
| Forced alignment API                                                                                                                                                                               | Aligner engine                                                                                                                    | sherpa-onnx / WhisperX                                           | 2     |
| Text-to-dialogue API                                                                                                                                                                               | Dialogue orchestration                                                                                                            | Dia / Qwen3                                                      | 4     |
| Speech translation (realtime)                                                                                                                                                                      | STT → MT → TTS streaming                                                                                                          | Canary + LLM + TTS                                               | 5     |
| Audio Native (embeddable article player, allowlist, analytics)                                                                                                                                     | Web component + page → TTS project                                                                                                | —                                                                | 7     |
| Flows (node canvas, run nodes, templates, Flows Agent, collaboration)                                                                                                                              | React Flow canvas; nodes = API calls; Temporal execution                                                                          | all engines + BYO image/video                                    | 7     |
| AI-audio detector + watermark                                                                                                                                                                      | AudioSeal embed on every output; `/detect` endpoint                                                                               | AudioSeal                                                        | 2     |
| Reader (docs/links/scans, highlight, speed ≤4×, sleep timer, bookmarks, offline, sync, character voices)                                                                                           | Reader app + TTS with word timestamps                                                                                             | Kokoro / Qwen3                                                   | 7     |

### 3.3 Build (ElevenAgents + API parity)

| Feature                                                                                                                                                                                 | Our implementation                                                                                                                     | Phase |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Agent CRUD, templates, first message, system prompt, LLM choice (local vLLM/llama.cpp or BYO), language(s), turn eagerness                                                              | Agent service + editor tabs (Agent, Voice, Knowledge, Tools, Workflow, Analysis, Tests, Security, Advanced, Widget, Privacy, Channels) | 5     |
| Realtime voice loop (VAD, semantic turn detection, interruptions, soft timeout, silence timeout, background-speech filter)                                                              | LiveKit Agents runtime + Smart Turn + Silero VAD                                                                                       | 5     |
| Knowledge base (files/URLs/text, auto vs prompt mode, RAG, folders, sync)                                                                                                               | Ingestion workers → pgvector; hybrid search                                                                                            | 5     |
| Tools: client, webhook (with secrets), code (sandboxed JS/Python), MCP, system tools (end call, transfer agent/number/SIP, language switch, DTMF, voicemail detect, update state, flag) | Tool registry + gVisor/Firecracker sandbox for code tools                                                                              | 5     |
| Workflows (graph: subagent, say, tool, update state, transfer, end; edges LLM/expression/none) + procedures                                                                             | React Flow editor; state machine executed in runtime                                                                                   | 5     |
| Dynamic variables, overrides, auth (signed URLs, allowlist)                                                                                                                             | —                                                                                                                                      | 5     |
| Analysis: success criteria, data collection, sentiment, topics, smart search                                                                                                            | Post-call LLM jobs                                                                                                                     | 5     |
| Tests: simulation, next-reply, tool-call (mocking, repeat runs, pass-rate) + CLI                                                                                                        | Simulator using an LLM "caller"                                                                                                        | 5     |
| Versioning: branches, drafts, deployments, traffic split, A/B experiments                                                                                                               | Agent config as versioned documents                                                                                                    | 6     |
| Conversations/call history (audio, transcript, eval, filters), analytics dashboard (latency p50/90/99, cost, errors, 11 filters), alerts, OpenTelemetry export, post-call webhooks      | ClickHouse events + Grafana-grade charts                                                                                               | 5–6   |
| Widget (`<x-agent>` web component: voice/voice+text/chat, avatar orb, theming, terms, quick replies, carousels) + shareable page                                                        | Web component package                                                                                                                  | 5     |
| Telephony: SIP trunk, Twilio/Telnyx/etc. numbers, inbound/outbound, campaigns (CSV, schedule, retries, windows), SMS/WhatsApp                                                           | LiveKit SIP + provider adapters                                                                                                        | 6     |
| SDKs (JS, React, Python, Swift, Kotlin, React Native), CLI (agents as code), hosted MCP                                                                                                 | Generated + hand-written                                                                                                               | 5–7   |
| Privacy: retention, audio saving, redaction (PII entities), zero-retention mode                                                                                                         | Policy engine                                                                                                                          | 5     |

### 3.4 Platform, teams & admin (both halves)

Workspaces; members with seat types; roles and custom permissions; groups; resource sharing (user/group/link/workspace); API keys (scoped, rotatable, per-key quotas) and service accounts; webhooks (signed, retried); usage analytics per product/key/member; quotas, rate limits and concurrency per workspace (operators can attach billing via Stripe/Lago, optional); SSO (SAML/OIDC), SCIM, domain verification and capture; 2FA/passkeys; audit logs + SIEM export; data residency (per-region deployments); zero-retention mode; model approvals (admin allowlist of engines); MDM config profiles for desktop; org policies (disable context awareness, notes, transforms, cloud history; force mute). Phases 2 (basics) → 6 (enterprise).

---

## 4. Information architecture (every screen)

### 4.1 Web app / desktop "Create" window

```
/ Home (recent work, quick actions, getting started)
/tts                Text to Speech  [Settings | History tabs]
/dialogue           Dialogue (multi-speaker script)
/stt                Speech to Text  → /stt/:id Transcript & Subtitle editor
/voice-changer      Voice Changer   [Settings | History]
/isolator           Voice Isolator
/sfx                Sound Effects   [History | Favorites | Explore]
/music              Music           → /music/:id Song editor
/voices             My Voices       [All | Collections]  → /voices/:id detail (samples, settings, sharing, usage, consent record)
/voices/explore     Voice Library   (search, audio-search, filters, collections)
/voices/new         Create voice: Instant clone | Design | Remix | Professional clone (wizard + status)
/studio             Projects home (prompt bar, upload, new audio/video project, templates)
/studio/:id         Studio editor (audio | video)
/audiobooks/new     Audiobook import wizard
/dubbing            Dubs list → /dubbing/new wizard → /dubbing/:id Dubbing editor
/pronunciation      Pronunciation dictionaries → /:id rule editor
/flows              Flows list → /flows/:id canvas; /templates
/reader             Library → /reader/:id player
/agents             Agents list → /agents/:id editor [12 tabs]
/agents/conversations, /agents/analytics, /agents/tests, /agents/phone-numbers, /agents/campaigns, /agents/knowledge, /agents/tools
/history            Unified generation history (filters by product)
/assets             File library (uploads, generations, folders)
/developers         API keys, webhooks, usage, request logs, playground, SDK snippets
/settings           Profile, security (2FA, passkeys, sessions), preferences, notifications, data & privacy, engines (local/remote, downloads, licenses)
/workspace          General, members, groups, roles, sharing, SSO/SCIM/domains, policies, model approvals, audit log, usage & quotas, billing (if enabled)
/admin              Instance admin (self-host operators): engines/GPU pools, queues, tenants, health
```

### 4.2 Desktop "Dictate" hub

```
Flow Bar (overlay) · Tray/menu-bar menu · Onboarding wizard
Hub: Home (history + stats) · Insights · Dictionary · Snippets · Style (+ Auto cleanup) · Transforms · Scratchpad · Notetaker (hub, meeting view, Ask) · Help
Settings: General (shortcuts, microphone, languages, theme) · System (launch at login, Flow Bar, notifications, dock, sound/mute, scratchpad behaviour) · Engines (local models, download manager, server connection, BYO keys) · Vibe coding · Experimental · Notetaker · Account · Data & Privacy · Team
```

### 4.3 Mobile

iOS: app (Home/history, Dictionary, Snippets, Notes, Reader, Settings) + keyboard extension + Action Button + Shortcuts. Android: same app + IME + floating bubble.

A screen-by-screen spec (states, empty/error/loading states, controls, keyboard shortcuts) goes in `docs/specs/screens/*.md`, one file per route, written at the start of the phase that builds it.

---

## 5. Architecture

### 5.1 Deployment modes (same code)

| Mode            | Who                              | How                                                                                                                                                                                                                                 |
| --------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local**       | Individuals, privacy-first       | Desktop app only. Rust core + bundled ONNX/GGML models; optional "Local Engine Pack" (Python sidecar, auto-installed via `uv`) for heavy engines (cloning, music, dubbing) on GPU/Apple Silicon. SQLite storage. No account needed. |
| **Self-hosted** | Teams, companies                 | `docker compose up` (single node, CPU or GPU) or Helm chart (Kubernetes, multi-GPU autoscaling). Desktop/mobile clients connect to it.                                                                                              |
| **Hosted**      | Anyone running a public instance | Same Helm chart + multi-tenant config + metering/billing plugin.                                                                                                                                                                    |

### 5.2 System diagram

```
 Clients: Desktop (Tauri) · Web (Next.js) · Mobile · SDKs/CLI · Widget · SIP/PSTN
        │ HTTPS (REST)            │ WS / WebRTC (streams)            │ SIP
        ▼                          ▼                                  ▼
 ┌──────────────┐        ┌───────────────────┐               ┌──────────────┐
 │  API (TS)    │◄──────►│ Realtime gateway  │◄─────────────►│ LiveKit SFU  │
 │ Fastify+zod  │  gRPC  │ (Rust, axum/tokio)│   WebRTC      │ + SIP bridge │
 │ auth, CRUD,  │        │ TTS/STT streaming,│               └──────┬───────┘
 │ quotas, keys │        │ backpressure      │                      │
 └──┬───┬───┬───┘        └────────┬──────────┘               ┌──────▼───────┐
    │   │   │                     │ gRPC (streaming)         │ Agent runtime│
    │   │   └──► Temporal ◄───────┼──────────────────────────│ (Python,     │
    │   │      (long workflows:   │                          │ LiveKit Agts)│
    │   │       dubbing, studio   ▼                          └──────┬───────┘
    │   │       render, PVC, KB   ┌─────────────────────────────────▼──────┐
    │   │       ingest)           │ Inference plane (Python workers)       │
    │   │                         │ engine adapters: tts/stt/vc/sep/sfx/   │
    │   │                         │ music/align/diarize/lipsync/embed      │
    │   │                         │ Ray Serve on GPU/CPU pools, KEDA       │
    │   │                         │ autoscale, dynamic batching, model     │
    │   │                         │ cache; LLMs via vLLM / llama.cpp       │
    │   │                         └────────────────────────────────────────┘
    ▼   ▼
 Postgres 17 (+pgvector) · Valkey (cache, rate limits, pub/sub) · S3-compatible object store
 ClickHouse (usage, conversation & request analytics) · OpenTelemetry → Prometheus/Grafana/Loki/Tempo
```

### 5.3 Components & technology choices

| Concern       | Choice                                                                                                                                                                                                                                                                                                                        | Why                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Desktop shell | **Tauri v2**                                                                                                                                                                                                                                                                                                                  | Small binaries, Rust native access; proven by Handy and Voicebox |
| Desktop core  | **Rust** crates: `audio-core` (cpal capture, resample, ring buffer, AGC), `vad` (Silero ONNX), `hotkeys`, `insert` (macOS AX + paste, Windows UIA + SendInput, Linux X11/Wayland via IBus/Fcitx input-method + portals), `context` (active app/URL, AX text), `local-stt` (sherpa-onnx, whisper.cpp), `local-llm` (llama.cpp) | Latency, OS integration, reusable on mobile via UniFFI           |
| UI            | React 19 + TypeScript, Tailwind v4, Radix/shadcn-style design system in `packages/ui`, TanStack Query, Zustand; timeline/waveform editor shared by STT/Dubbing/Studio                                                                                                                                                         | One UI for web + desktop                                         |
| Rich text     | TipTap (ProseMirror)                                                                                                                                                                                                                                                                                                          | Scratchpad, Studio script, KB                                    |
| Node canvas   | React Flow (xyflow)                                                                                                                                                                                                                                                                                                           | Flows, agent workflows                                           |
| API           | TypeScript, Fastify, zod schemas → OpenAPI 3.1, Drizzle ORM                                                                                                                                                                                                                                                                   | Types shared with clients                                        |
| Realtime      | Rust (axum, tokio, tonic) gateway                                                                                                                                                                                                                                                                                             | Many concurrent streams, low latency, backpressure               |
| Inference     | Python 3.12, `uv`, PyTorch / ONNX Runtime / MLX; Ray Serve; vLLM / llama.cpp for LLMs                                                                                                                                                                                                                                         | Where the models live                                            |
| Workflows     | Temporal                                                                                                                                                                                                                                                                                                                      | Durable, resumable long jobs with retries and visibility         |
| Agents        | LiveKit (server + SIP) + LiveKit Agents; Smart Turn; Silero VAD                                                                                                                                                                                                                                                               | Open WebRTC/SIP stack                                            |
| Data          | Postgres (OLTP + pgvector + FTS), ClickHouse (events), S3 (media; MinIO/Garage/SeaweedFS/any cloud), Valkey                                                                                                                                                                                                                   | Proven, scalable                                                 |
| Auth          | Better Auth (sessions, OAuth, passkeys, 2FA) + BoxyHQ SAML Jackson (SAML/OIDC SSO, SCIM)                                                                                                                                                                                                                                      | Open, enterprise-ready                                           |
| Media         | FFmpeg, libopus, EBU R128 loudness                                                                                                                                                                                                                                                                                            | —                                                                |
| Local sync    | SQLite on device ↔ server via a sync protocol (per-record versions + tombstones; CRDT for notes via Yjs)                                                                                                                                                                                                                      | Offline-first notes, dictionary, snippets                        |
| Observability | OpenTelemetry everywhere; Prometheus, Grafana, Loki, Tempo; Sentry-compatible (GlitchTip)                                                                                                                                                                                                                                     | —                                                                |
| Packaging     | Docker images (multi-arch, CPU/CUDA/ROCm variants), Helm chart, signed desktop builds (notarised mac, signed Windows MSI/MSIX, AppImage/Flatpak/deb/rpm)                                                                                                                                                                      | —                                                                |

### 5.4 Engine layer (the core abstraction)

- `engine-sdk` (Python, Apache-2.0) defines interfaces: `TTS`, `StreamingTTS`, `STT`, `StreamingSTT`, `VoiceClone`, `VoiceDesign`, `VoiceConversion`, `Separation`, `Denoise`, `SFX`, `Music`, `Align`, `Diarize`, `LipSync`, `SpeakerEmbed`, `LLM` (OpenAI-compatible).
- Each engine ships a **manifest** in `models/registry/<engine>.yaml`: id, version, code and weights licenses, commercial flag, languages, capabilities (`supports_tags`, `supports_clone`, `settings_schema` as JSON Schema), hardware needs (VRAM, CPU-ok, Apple Silicon), streaming latency, checksums and download URLs.
- The UI renders sliders and toggles from `settings_schema`, so a new model never needs UI code.
- **Routing:** each request picks engine by explicit `model_id` or by policy (quality/latency/cost/locality). Fallback chains handle outages.
- **BYO providers** (OpenAI, Deepgram, Azure, ElevenLabs itself, etc.) are engines too, configured with the user's own key, and are off by default.
- **Eval harness** (`python/eval`): WER/CER (FLEURS, LibriSpeech, Common Voice), speaker similarity, UTMOS/MOS predictor, latency, RTF. It runs nightly on the registry and publishes results to the docs site. An engine can become a default only if it passes these thresholds.

### 5.5 Dictation pipeline (latency budget: ≤ 400 ms from key-release to text for a 10 s utterance on an M-series Mac / RTX-class PC)

```
hotkey down → capture (16 kHz mono, pre-roll 300 ms) → VAD trims
  → streaming STT (partials shown in Flow Bar)  [dictionary hotwords biasing]
hotkey up → final STT
  → deterministic pass: spoken punctuation, numbers, snippets, dictionary replacements, verbatim spans (URLs/emails/paths)
  → LLM pass (if cleanup ≠ None): backtrack, fillers, grammar, lists, style-for-app-category, vibe-coding casing
    (local 1.7–4B model; streamed; guardrail: edit-distance cap + keep raw)
  → insert: AX setValue / UIA / IME commit → fallback clipboard paste with restore → fallback keystrokes
  → history record (raw, final, diff, app, timing) → correction watcher (auto-learn dictionary)
```

### 5.6 Core data model (abridged)

`Workspace, User, Membership(seat, role), Group, Permission, ApiKey, ServiceAccount, Webhook, Delivery, AuditEvent, UsageEvent, Quota`
`Voice(kind: preset|instant|pro|designed|remix, owner, visibility, engine_refs[]), VoiceSample, ConsentRecord(verification audio, match score), Collection`
`Generation(kind, engine, params, input_hash, output_asset, watermark_id), Asset(blob, mime, duration, folder)`
`PronunciationDictionary, PronunciationRule(alias|phoneme)`
`Transcript, Speaker, Segment, Word, SubtitleTrack, Cue`
`Project(audio|video), Chapter, Block(paragraph|break), Track, Clip, Snapshot, Comment, ShareLink`
`DubbingJob, DubSpeaker, DubSegment(source, translation, clip refs), Song, SongSection`
`Agent, AgentVersion(branch, config JSON), Tool, KnowledgeDoc, Chunk(vector), Workflow, Test, TestRun, Conversation, Turn, Evaluation, PhoneNumber, Campaign, CampaignRecipient`
`Flow, FlowRun, Template`
Device-local (synced optionally): `DictationEntry, DictionaryTerm, Snippet, StyleProfile, Transform, Note, NoteVersion, Meeting, MeetingSegment, MeetingSummary`.

### 5.7 API design

- REST under `/v1`, resource-oriented, cursor pagination, idempotency keys, problem+json errors, ETags. Streaming via chunked HTTP, WebSocket (TTS input streaming, realtime STT, agent sockets) and WebRTC (agents).
- Async jobs return `202` plus a job resource. Progress is reported through SSE, webhooks or polling.
- OpenAPI 3.1 and AsyncAPI 3 specs are the source of truth. SDKs are generated (TS, Python first) and contract-tested with Schemathesis.
- **OpenAI-compatible** endpoints: `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/audio/translations`, realtime. An optional compat adapter package is subject to D5.
- MCP server exposes TTS, STT, voices, notes and agents to AI assistants.

### 5.8 Scalability & reliability

- Stateless API and gateway scale horizontally behind a load balancer. Workers scale per engine pool with KEDA on queue depth and GPU utilisation, and scale to zero for rare engines.
- GPU efficiency comes from dynamic batching, model warm pools, LRU model cache per node, fractional GPU via MIG/MPS and priority queues (realtime > interactive > batch).
- Multi-tenant fairness uses per-workspace concurrency limits (token bucket in Valkey) and weighted fair queuing.
- Long jobs run as Temporal workflows that are checkpointed and resumable. Each step (separate, transcribe, translate, synthesise, mix) is idempotent and cached by content hash.
- Targets (self-host reference cluster): API p99 < 150 ms; TTS time-to-first-audio < 250 ms (streaming engines); realtime STT partial < 300 ms; 99.9% availability; zero-downtime migrations (expand/contract); multi-region via per-region stacks with data residency.
- Backups: Postgres PITR, S3 versioning, documented DR runbooks.

### 5.9 Security, privacy & safety

- **Security:** OWASP ASVS L2 target. Secrets in KMS/Vault. Per-tenant row-level security in Postgres. Signed webhooks. Sandboxed code tools (gVisor). SBOM + Sigstore-signed releases. Dependency and model-checksum pinning. Security.md with private disclosure.
- **Privacy:** local mode never phones home. Telemetry is off by default and opt-in. Retention controls (history keep/24h/never, zero-retention mode, per-agent retention). PII redaction (entity detection). Encryption at rest on device (OS keychain-wrapped key) and on server. GDPR export/delete endpoints.
- **Voice-cloning safety:**
  - Consent flow: the speaker reads a random verification phrase. STT checks the words, and a speaker-embedding match against the samples must pass.
  - Consent records are stored and auditable.
  - Optional blocklist of protected voices.
  - AudioSeal watermark on by default for all generated audio, plus a public detector API.
  - Rate limits on cloning.
  - Self-hosters can turn these off. That's the reality of open source, and the docs say so.

---

## 6. Repository layout (monorepo)

```
apps/        desktop/ (Tauri)  web/ (Next.js)  docs/ (Starlight)  ios/  android/  reader-extension/
services/    api/ (TS)  realtime/ (Rust)  orchestrator/ (Temporal workers, TS)  agent-runtime/ (Python)
crates/      audio-core  vad  hotkeys  insert  context  local-stt  local-llm  dictation  ffi (UniFFI)
packages/    ui  editor-timeline  api-schema  sdk-ts  widget  i18n  config
python/      engine-sdk  engines/<engine>/  workers/  eval/  sdk-py/
models/      registry/*.yaml   (manifests only; weights downloaded, never committed)
deploy/      compose/  helm/  terraform-examples/
docs/        research/  PLAN.md  adr/  specs/screens/  rfcs/
```
Tooling: pnpm + Turborepo (TS), Cargo workspace (Rust), uv workspace (Python), Nx-style affected-only CI.

## 7. Engineering standards

- **Process:** RFCs for big changes, ADRs for decisions, Conventional Commits, SemVer + Changesets, release trains (desktop monthly, server bi-weekly), DCO sign-off, CODEOWNERS.
- **Community files:** LICENSE(s), NOTICE (model attributions), CONTRIBUTING, CODE_OF_CONDUCT (Contributor Covenant 2.1), GOVERNANCE, SECURITY, SUPPORT, MAINTAINERS, issue/PR templates, good-first-issue labels.
- **Quality gates:**
  - Lint/format: Biome, rustfmt + clippy, ruff + mypy.
  - Unit tests (vitest, cargo test, pytest).
  - API contract tests (Schemathesis).
  - E2E (Playwright for web; WebDriver for Tauri).
  - Audio regression evals: the §5.4 harness, with golden audio and WER thresholds.
  - Load tests (k6).
  - Coverage floors.
  - Required reviews.
- **Supply chain:** Renovate, OpenSSF Scorecard ≥ 8, SBOM (CycloneDX), Sigstore signing, reproducible builds, license scanner for both code _and_ model weights (CI fails on non-commercial defaults).
- **UX standards:**
  - WCAG 2.2 AA, full keyboard navigation, screen-reader labels.
  - i18n from day one (ICU messages, RTL support).
  - Light/dark/system themes.
  - Design tokens.
  - Every screen has empty, loading, error and offline states.
- **Docs:** user guide, self-hosting guide, API reference (generated), engine authoring guide, architecture docs; versioned.

---

## 8. Team-of-agents build approach

Each phase starts with screen specs and API contracts (OpenAPI first). Then backend, UI and engine work proceed in parallel against the contract. A phase is "done" only when its exit criteria pass in CI on a clean `docker compose up` and on a fresh desktop install.

## 9. Roadmap — Phase 0, then seven parallel tracks (ADR-0003)

**Phase 0 — Foundations (blocks everything):** monorepo, CI/CD, licenses & community files, design system, docs site, engine-sdk + registry + eval harness, API skeleton + auth + workspaces, OpenAPI/AsyncAPI/proto contracts v0, compose stack.
_Exit:_ `docker compose up` gives login and an empty app; the desktop shell builds on 3 OSes; the eval harness runs on 2 engines; contracts are frozen at v0.

Then all tracks start at once. Milestones inside each track are listed in `docs/ROADMAP.md`. The phase numbers in the §3 matrix now mean the **milestone order within a track**.

| Track                  | Scope (matrix rows)                                                                 | Track exit criteria                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **A Dictate**          | §3.1 (desktop)                                                                      | Dictates into 20 reference apps on mac/Win/Linux; ≤400 ms budget; fully offline; notetaker handles a 1h meeting |
| **B Voice core & API** | §3.2 TTS/STT/voices/changer/isolator/alignment/watermark + API, SDKs, OpenAI-compat | All endpoints contract-tested; UI parity checklist signed off                                                   |
| **C Production tools** | §3.2 SFX, music, dubbing, Studio, audiobooks, dialogue, remix, podcasts, PVC        | 10-min video dubbed EN→ES/HI; 3h EPUB → chaptered audiobook                                                     |
| **D Agents**           | §3.3                                                                                | Widget agent ≤800 ms p50 round trip; tests/CLI green; SIP calls                                                 |
| **E Platform/teams**   | §3.4                                                                                | Enterprise checklist (SSO, SCIM, audit, policies, residency)                                                    |
| **F Mobile**           | §3.1 mobile rows                                                                    | iOS keyboard + Android IME/bubble on TestFlight / Play internal / F-Droid                                       |
| **G Ecosystem**        | Flows, Reader, Audio Native, community library, more SDKs, BYO image/video          | Parity matrix 100% green or explicitly out of scope                                                             |

## 10. Top risks & mitigations

| Risk                                                           | Mitigation                                                                                                  |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Open model quality below commercial (esp. SFX, some languages) | Engine abstraction + eval harness; adopt new models quickly; BYO-provider escape hatch                      |
| Weights licenses change / unclear (several "verify" items)     | License gate in CI; manifest records license version + checksum; legal review before making a model default |
| Linux Wayland text insertion fragmentation                     | Input-method (IBus/Fcitx) path + portal-based fallbacks; documented support matrix                          |
| macOS permission/notarisation friction                         | Guided onboarding, re-verify after updates (as Wispr does)                                                  |
| Scope size                                                     | Strict phase gates; dictation wedge ships first; contributors can own engines/modules independently         |
| Misuse of cloning                                              | Consent verification, watermarking, detector, rate limits, clear policy                                     |
| GPU cost for self-hosters                                      | CPU-capable defaults (Kokoro, Parakeet ONNX, Whisper int8), scale-to-zero pools, quantised models           |

---

## 11. Next steps

1. ✅ Decisions recorded (ADR-0001…0008).
2. ✅ Parity matrix → `docs/ROADMAP.md` milestones.
3. ▶ Phase 0 scaffold in progress.

# ElevenLabs — Feature & UI Inventory (research, Dec 2026)

Source: official docs indexes (`elevenlabs.io/docs/llms.txt`, `/eleven-creative/llms.txt`, `/eleven-agents/llms.txt`, `/overview/models.md`), ~40 individual docs pages, `elevenlabs.io/pricing`, `elevenreader.io`.
Caveat: the docs describe UI in prose; where a screen is not documented it is marked _(undocumented)_. Some long pages were read through a summarizer (TTS, Studio, Image & Video tail, Agents API tail).

Product families: **ElevenCreative** (app), **ElevenAPI** (developer), **ElevenAgents** (conversational), **ElevenReader** (consumer reader), **Productions** (human services), plus workspace/admin.

---

## 1. Models

| Family | Model IDs | Notes |
|---|---|---|
| TTS | `eleven_v4`, `eleven_v4_turbo`, `eleven_v3`, `eleven_v3_conversational`, `eleven_multilingual_v2`, `eleven_flash_v2_5`, `eleven_flash_v2` | v4: 90+ langs, 100k chars/request, dialogue, audio tags. v4 Turbo ~100ms. v3 70+ langs, 5k chars. Multilingual v2: 29 langs, 10k chars, most stable long-form. Flash v2.5: 32 langs, ~100ms, 40k chars. Turbo v2/v2.5 deprecated. |
| Voice design | `eleven_ttv_v3`, `eleven_multilingual_ttv_v2` | Text-to-voice |
| Voice changer (STS) | `eleven_multilingual_sts_v2`, `eleven_english_sts_v2` | |
| STT | `scribe_v3`, `scribe_v3_live`, `scribe_v2`, `scribe_v2_realtime`, `scribe_v2_medical`, `scribe_v3_live_medical` | 90+ langs; diarization up to 32 speakers; speaker-name inference; keyterms (1k batch / 10k live); entity detection (65 types) + redaction; word/char timestamps; audio-event tags; turn prediction; multilingual mode; PCM 8–48kHz + μ-law; VAD or manual commit; export SRT/DOCX/PDF; webhooks |
| SFX | `eleven_text_to_sound_v3` | looping, multi-instruction, ≤30s |
| Music | `music_v2_5`, `music_v2` | composition plans, audio reference, inpainting, section edit, vocals/instrumental, 3s–10min |
| Realtime S2S agent | `eleven_realtime_v1_mini`, `eleven_realtime_v1_max` | integrated STT+turn+LLM+TTS, OpenAI-Realtime-compatible WS |

Concurrency is tiered per plan and per model family (Free 2 → Business 15 for Multilingual v2, etc.).

---

## 2. Global app shell (`/app`)
- Left sidebar (order undocumented): Home, Text to Speech, Voice Changer, Sound Effects, Speech to Text, Image & Video (Playground group); Voices (My Voices / Explore / +); Studio; Audiobooks; Dubbing; Music; Flows; Templates; Productions; Audio Tools (Voice Isolator, Audio Native, Voiceover Studio — sunset May 2026); Agents (separate product area).
- Top-right profile menu: Workspace settings, Subscription, Payouts, workspace switcher, Settings (API keys, Webhooks), sign out.
- ElevenCreative MCP server; Studio Agent / Flows Agent / Agents "Architect" = in-product AI assistants.

## 3. Text to Speech playground (`/app/speech-synthesis/text-to-speech`)
- Text input; voice picker (bottom-left; default, library, designed, IVC, PVC voices); model picker.
- **Generate speech** / **Regenerate speech** (2 free regenerations within 2h if unchanged).
- Settings panel: Speed (0.7–1.2), Stability, Similarity, Style exaggeration, Speaker boost, Clone strength (PVC on v4). Availability varies by model.
- **Audio effects**: Add effect → Filter (phone/radio/robot), Noise (background bed), Space (reverb), Distance (near/med/far); Preview; remove.
- Dialogue mode (multi-speaker, v3/v4); audio tags `[whispers]`, `[laughs]`, etc.
- Right panel tabs: Settings / History. Download (MP3 128k, WAV; advanced: MP3 192/256, M4A, FLAC).
- Text normalization on by default.

## 4. Voice Changer
- Upload (drag/drop, ≤50MB, ≤5 min) or **Record Audio** → Microphone → Stop.
- Voice + settings (as TTS) + **Remove background noise**. Cost estimate bottom-left. Generate, Download, History tab.

## 5. Speech to Text (`/app/speech-to-text`)
- **Transcribe files** modal: Language (Detect), Tag audio events, Keyterms, Upload files (≤3GB audio/video), include subtitles toggle.
- File list → **Transcript Editor**: transcription/subtitle mode tabs; WYSIWYG edit; click-word-to-seek; timeline handles; Enter to split; merge segments; add segment; **align words**; speaker orb → reassign; bulk "Move Segments To"; add/delete/reorder/recolor speakers; playback speed; rename.
- **Subtitle editor**: rules (chars/line, lines on screen, cue duration) with red/green feedback; Add cue; merge cues; delete.
- Export: TXT, JSON, HTML, SRT, VTT (+ DOCX/PDF via API). "Get human review" → Productions.

## 6. Voice Isolator (`/app/voice-isolator`)
- Upload/record (≤500MB, ≤1h) → **Isolate voice** → play / download.

## 7. Sound Effects (`/app/sound-effects`)
- Prompt (≤450 chars), Duration (auto or ≤30s), Looping toggle, Prompt influence (default 30%), Generate → 4 variants.
- Tabs: History (MP3/WAV download, star), Favorites, Explore (community library, search, sort).

## 8. Music
- Prompt, model dropdown, **Audio reference** upload (~30s), Finetune selection (curated / custom finetunes), variants count, duration (fixed/auto).
- Editor: section/timeline view, + Add Section, per-section lyrics & prompt, "Edit styles of this section" (include/exclude), chat box "Continue the conversation…", "Song composition has changed" → Generate.
- Download MP3; Share link with visualizer. Music Marketplace (licensing).

## 9. Dubbing (`/app/dubbing`) + Dubbing Studio
- New dub: upload audio/video or URL (YouTube, TikTok…), source/target languages, (watermark on free), ≤2GB/180min.
- Dubbing Studio: speaker cards (transcript + translation, Transcribe Audio, re-translate), timeline clips (resize, regenerate, split, merge, drag between tracks), right-click (Clip History, Create Voice from Selection, Dynamic generation), **Generate Stale Audio**, timecode input, add tracks (Voiceover, SFX, Upload audio), track settings cog (clip clone / track clone / library voice; inherit track settings), mic → voice-changer your own take.
- Export: AAC, MP3, WAV, ZIP tracks, ZIP clips, AAF, SRT, CSV. Manual mode: video + bg/fg audio + CSV.

## 10. Studio (`/app/studio`)
- Home: "What would you like to create?" prompt bar; Upload (EPUB, PDF, DOCX, TXT, HTML, URL); + New blank project (Video project, Audio project); Inspirations (trailer, explainer, product video, documentary, tutorial, podcast, captions).
- Limits: 500 chapters/project, 400 paragraphs/chapter, 5k chars/paragraph.
- **Audio editor**: chapters sidebar (add/rename/remove/reorder); paragraph status bar; Generate/Regenerate; Play (generate ahead / one at a time); undo/redo; insert break (≤3s); lock paragraph; generation history (restore); per-paragraph voice/model/override settings (alias, volume −30..+5dB, speed, stability, similarity, style, boost); replace voice across project; AI tools (Enhance text, Remove background audio, Voice changer, Actor Mode "direct speech with your voice"); Files panel (upload, record, project/workspace); music & SFX panels (trim, duplicate, volume, fade); keyboard shortcuts.
- **Video editor**: Library (project/workspace, filters; Create + Video, Lip sync, Image, Speech, SFX, Music, Upload, Text); Script panel; Captions panel (transcript + style: font/color/size/placement); multi-track timeline; aspect ratios 16:9/9:16/4:5/1:1; Studio Agent (Plan/Create).
- Pronunciations editor (dictionaries: alias + phoneme rules; connect; first-match-wins).
- Export: chapter/project/ZIP, MP3/WAV, video; export settings (title, author, ISBN, description, loudness normalization); export history; Publish (ElevenReader, Spotify, InAudio, Audio Native).
- Share read-only link; timeline comments (threaded, resolve, anonymous). GenFM podcast creation.

## 11. Audiobooks
- Create: upload EPUB/PDF → single-cast / multi-cast → model → formatting (cover, section checkboxes) → characters (auto-detected, ≤150 voices) → pronunciations (auto-detected terms, alias/output rules, preview) → Create.
- Editor as Studio + fade in/out; Dynamic narration (listener picks voice).
- Publish: Export (scope, audio/AAF/subtitles, single file / chapter ZIP, MP3/WAV) and Publish (ElevenReader with author profile, metadata, distribution, payouts; series via Bookshelf).

## 12. Voices
- **My Voices** (`/app/voice-lab`): list (language, category, notice period); type icons (PVC, studio-quality PVC, IVC, designed); per-voice: use in TTS, view, verify, fine-tune per model; ⋯ menu: copy ID, edit, share, view history, delete, publish to library, edit in library, add to collection; Collections (name + icon), shift-multiselect, drag to collection/trash.
- **Explore / Voice Library**: search (name, keyword, ID, or audio file similarity), sort (trending, latest, most users, usage), handpicked collections, filters (language→accent, category, gender, age, notice period, live moderation, quality), card preview per language, Use voice, + add, licensed-voice badge, credit multiplier tag.
- **Voice Design**: prompt, preview text + Auto-generate, Loudness, Guidance scale → 3 options → save.
- **Instant Voice Clone**: upload/record ≥10s (1–2 min recommended), name/labels, consent checkbox, save.
- **Professional Voice Clone**: upload/record (≥30 min, 2–3h recommended; sample scripts), per-clip audio settings (denoise, speaker separation), voice verification (read lines; 24h lockout), fine-tune status pipeline, per-model fine-tuning.
- **Voice Remix**: modify gender/accent/style/pacing/quality; prompt strength Low→Max.
- **Sharing**: publish to library (notice period 30d–2y, live moderation, preview text, exclude free users, naming rules), private share to users/groups/link.
- **Payouts** (`/app/payouts`): Stripe Connect, tax forms, metrics, earnings, thresholds.

## 13. Image & Video
- Image/Video toggle, prompt, model menu (Veo, Kling, Seedance, FLUX, Runway, MiniMax, Wan, LTX…), aspect ratio, resolution, duration, # generations (≤4), audio toggle, negative prompt; references (start/end frame, image refs); cost indicator.
- Explore (community, trending/newest), History (recreate, share, edit in Studio, download); Topaz upscale; lip-sync (OmniHuman, Veed). Avatars. Ads Engine.

## 14. Flows (`/app/flows`) & Templates
- Node canvas: + / right-click to add, port wiring, per-node Run; Flows Agent chat (approve each / auto-run / auto under threshold).
- Nodes: image gen/edit/upscale/remove bg; video gen/edit/upscale/lip-sync/dubbing/composition; TTS, SFX, music, voice changer, isolator, audio effects; text, LLM, upload, avatar, STT.
- Templates: Create Template (input/output/publish, access: just me / workspace / link / explore), live cursors, comments, send to Studio.

## 15. Other Creative tools
- **Audio Native**: embeddable article-reader player (colors, URL allowlist, embed code, voice/model, pronunciation dictionaries, listener analytics; React/WordPress/Ghost/Webflow/Wix/Framer/Squarespace guides).
- **Audio detector**: AI-generated audio detection.
- **Forced alignment** (API): audio+text → timestamps (≤10h, 675k chars).
- **Text to Dialogue** (API): multi-voice turns, audio tags, audio_effects scenes.
- **Productions**: human transcripts/subtitles/dubbing orders, quotes, checkout, folders.

## 16. ElevenAgents (`/app/agents`)
- Create: blank/template, CLI (`elevenlabs agents init/add/push/test`), API, MCP.
- Editor tabs: **Agent** (first message, system prompt, LLM, language(s), turn eagerness), **Voice** (voice, multi-voice, speed, expressive mode, pronunciation dicts, audio environment), **Knowledge Base** (files/URLs/text, PDF/DOCX/TXT/MD/HTML/EPUB ≤20MB, auto/prompt usage mode, RAG, folders, Drive sync), **Tools** (client, webhook, code (JS sandbox), MCP, system tools: end call, language detection, agent transfer, transfer to number/SIP, skip turn, DTMF, voicemail detection, update state, flag issue; tool call sounds, interruptions), **Workflow** (graph: start, subagent, say, dispatch tool, update state, start procedure, agent transfer, transfer to number, end; edges: LLM condition / expression / none), **Procedures**, **Analysis** (success evaluation criteria, data collection items), **Tests** (simulation, next-reply, tool-call; tool mocking; repeat runs, pass-rate badges), **Security** (auth, allowlist, overrides permissions), **Advanced** (call limits, soft timeout, silence timeout, client events, ASR settings, noisy environment detection, background speech filter), **Widget** (modality voice/voice+text/chat; appearance, avatar orb/image, display text, terms, language, mute, shareable page, rich content: quick replies, carousels), **Privacy** (retention, audio saving, redaction, zero retention), **Channels**.
- Operate: Call history/conversations (transcripts, audio, analysis, smart search), Users, Experiments (A/B), Versioning (branches, drafts, merge proposals, deployments, traffic split), Issues/triage tickets, Alerts (Slack, PagerDuty, webhook), Analytics (calls, duration, cost, latency percentiles, error breakdown, success rates, language, active calls, 11 filters, workflow node analytics), Spotlight (sentiment, topic discovery), real-time monitoring, OpenTelemetry export, post-call webhooks.
- Telephony: phone numbers (Twilio native, SIP trunk; Vonage, Telnyx, Plivo, Exotel, Bandwidth, Sinch…), batch calls / Campaigns (CSV, schedule, retries, windows), SMS, WhatsApp, MS Teams, CCaaS (Amazon Connect, Genesys, Five9).
- Integrations: Cal.com, Calendly, Gmail, Google Calendar/Drive, HubSpot, Salesforce, Zendesk, Intercom, Freshdesk, Jira, ServiceNow, Slack, Telegram, Exa, Tavily, Perplexity…
- SDKs: Python, JS, React, React Native, Kotlin, Swift, Unity, WebSocket; widget `<elevenlabs-convai>`.
- Cost: custom LLM, LLM cascading fallback, burst pricing, call queueing.
- Legal: HIPAA, TCPA, disclosure.

## 17. Workspace / admin
- Workspace settings: General (seats, 2FA required), Members (Full/Basic seats, invites, roles User Manager / Resource Manager), Groups, Security & SSO (allowed IdPs, domain verification, SAML/OIDC, SCIM), Service Accounts, Resources (share/copy across workspaces), Billing groups, Model approvals, Audit logs, Data residency, Zero Retention Mode, IP allowlisting.
- Settings: API keys (create/rotate/scope), Webhooks.
- Subscription: plans, invoices, payment methods, credit balance, rollover, top-ups (PAYG), usage analytics (API requests, credit usage per product).

## 18. API surface (groups)
TTS (+stream, +websocket, +timestamps), STT (+realtime WS), Text to Dialogue, Voice Changer, Sound Effects, Audio Isolation, Audio Effects, Music, Dubbing, Forced Alignment, Realtime Translation, Speech Engine, Voice Design/Remix, Voices, Pronunciation Dictionaries, Audio Native, Studio (projects, chapters, snapshots, stream, podcast), Flows, Assets, Models, History, Tokens (single-use), User, API Keys, Service Accounts, Webhooks, Workspace (members, invites, groups, resources, auth connections, audit logs, analytics), Agents (CRUD, branches, drafts, deployments, merge proposals, procedures, simulate, tests, conversations, analysis, tags, triage, users, tools, knowledge base, phone numbers, batch calls). OpenAPI 3.1 + AsyncAPI 2.6 specs published.

## 19. ElevenReader
Reader for pasted text, PDF, DOCX, EPUB, MD, TXT, links, camera scans; word-by-word highlighting; speed up to 4×; sleep timer; bookmarks; offline downloads; cross-device sync; smart import (strip headers/footers); 1000+ voices; Character Voices (per-character); custom voices; audiobook store; Chrome extension; iOS/Android/web.

## 20. Pricing reference
Free 10k credits → Starter $6 (30k) → Creator $22 (121k) → Pro $99 (600k) → Scale $299 (1.8M) → Business $990 (6M) → Enterprise. Credits: TTS 1/char, STT 330/min, voice changer & isolator 1000/min, SFX 200/gen, music ~900/min, dubbing 2k–13.5k/min.

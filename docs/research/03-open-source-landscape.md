# Open-Source Model & Project Landscape (research, Dec 2026)

Rule for this project: **default-bundled engines must have OSI-approved code AND commercially usable weights** (MIT / Apache-2.0 / BSD; CC-BY-4.0 accepted with attribution). Non-commercial engines may be installed by users as opt-in "community engines" and are clearly flagged in the UI.
Legend: ✅ default-eligible · ⚠️ verify/caveat · ❌ non-commercial (opt-in only)

## Speech-to-text
| Engine | Code / Weights | Langs | Use | Status |
|---|---|---|---|---|
| Whisper large-v3-turbo (via faster-whisper / whisper.cpp) | MIT / MIT | 99 | batch + local dictation; CPU/Metal/CUDA/Vulkan | ✅ |
| NVIDIA Parakeet TDT 0.6B v3 | Apache(NeMo) / CC-BY-4.0 | 25 EU | very fast dictation, timestamps; ONNX via sherpa-onnx | ✅ (attribution) |
| NVIDIA Canary 1B v2 | / CC-BY-4.0 | 25 + X↔En translation | STT + speech translation (dubbing) | ✅ |
| Kyutai STT 1B/2.6B | MIT+Apache / CC-BY-4.0 | en, fr | native streaming, semantic VAD | ✅ |
| Moonshine | MIT / MIT (some legacy non-commercial) | 10 | tiny on-device streaming (mobile) | ✅ ⚠️ per-model |
| Voxtral Mini 3B | / Apache-2.0 | 8 | STT + audio understanding | ✅ |
| sherpa-onnx (runtime) | Apache-2.0 | — | on-device runtime incl. iOS/Android/WASM, VAD, diarization, alignment | ✅ |
| WhisperX | BSD-2 | — | batch alignment + diarization pipeline | ✅ |
| pyannote.audio community-1 | MIT / CC-BY-4.0 (gated) | any | diarization | ✅ ⚠️ gated download |

## Text-to-speech / cloning / voice design
| Engine | Code / Weights | Langs | Clone | Tags/emotion | Dialogue | Voice design | Stream | Status |
|---|---|---|---|---|---|---|---|---|
| Qwen3-TTS (0.6B/1.7B) | Apache / ⚠️ verify (likely Apache) | 10 | 3s | instruct | — | ✅ text prompt | ✅ ~97ms | ✅ flagship candidate |
| VoxCPM2 | Apache / Apache | 30 | ✅ | control text | — | ✅ | ✅ | ✅ flagship candidate |
| CosyVoice 3 | Apache / ⚠️ verify | 9 + dialects | ✅ cross-lingual | instruct | — | — | ✅ 150ms | ✅ ⚠️ |
| Kokoro-82M | Apache / Apache | 8 | ✗ | — | — | — | ✅ | ✅ CPU/fast default |
| Chatterbox (multilingual/turbo) | MIT / ⚠️ | 23 | ✅ | `[laugh]` etc, exaggeration | — | — | ✅ | ⚠️ retired Aug 2026 (frozen) |
| Dia 1.6B | Apache / ⚠️ verify | en | ✅ | (laughs) | ✅ [S1]/[S2] | — | — | ✅ ⚠️ dialogue |
| Orpheus | Apache / ⚠️ verify (Llama-based) | en+ | ✅ | `<laugh>`… | — | — | ✅ | ⚠️ |
| Kyutai TTS | MIT+Apache / ⚠️ | en/fr | ✅ | — | — | — | ✅ | ⚠️ |
| Piper | GPL-3.0 / per-voice | many | ✗ | — | — | — | ✅ | ⚠️ GPL, tiny/offline fallback |
| Sesame CSM-1B | Apache / ⚠️ gated Llama | en | context | — | ✅ | — | — | ⚠️ |
| F5-TTS | MIT / CC-BY-NC | | ✅ | | | | | ❌ |
| Higgs Audio v3 | Apache / research NC | 100+ | ✅ | ✅ | | | ✅ | ❌ |
| IndexTTS 2.5 | bilibili license | 5 | ✅ | emotion vectors | | | | ❌ |
| Fish Speech S2 / Drama 3 | community / research license | ~100 | ✅ | ✅ tags | ✅ | | ✅ | ❌ (until verified) |
| XTTS-v2 | / CPML NC | | | | | | | ❌ |

## Voice conversion (Voice Changer)
| Engine | Code / Weights | Notes | Status |
|---|---|---|---|
| OpenVoice v2 | MIT / MIT | tone-colour transfer, 6 langs | ✅ |
| RVC | MIT / ⚠️ base model | trained per voice, realtime ~170ms | ✅ ⚠️ |
| Seed-VC | GPL-3.0 | zero-shot, singing, realtime; **archived** | ⚠️ |

## Isolation / denoise / separation
| Engine | License | Use | Status |
|---|---|---|---|
| DeepFilterNet 3 | MIT/Apache incl. weights | realtime 48kHz speech denoise | ✅ |
| Demucs v4 (htdemucs) | MIT | stem separation (dubbing background track) | ✅ archived; use maintained fork |
| Resemble Enhance | MIT / ⚠️ | denoise + bandwidth extension | ✅ ⚠️ |
| UVR/MDX-Net models (via sherpa-onnx / audio-separator) | MIT tooling / per-model | vocal separation | ⚠️ per model |

## Sound effects
| Engine | License | Status |
|---|---|---|
| Stable Audio Open 1.0 / Small | Stability Community License (revenue-capped commercial) | ⚠️ not OSI → opt-in |
| MMAudio (video→audio) | MIT / CC-BY-NC | ❌ |
| TangoFlux | research NC | ❌ |
| AudioLDM2 / AudioGen (AudioCraft) | check: AudioCraft weights CC-BY-NC | ❌ |
→ **Gap**: no fully permissive high-quality SFX model today. Plan: ship pluggable engine + opt-in Stable Audio Open; track/fund a permissive model (train on CC0/Freesound-CC0 data) as a stretch goal.

## Music
| Engine | License | Status |
|---|---|---|
| ACE-Step v1 / v1.5 | Apache code; weights ⚠️ verify (v1 Apache) | ✅ flagship candidate (vocals, lyrics, repaint, extend, edit) |
| DiffRhythm v1.2 | Apache incl. DiT weights | ✅ full songs ≤285s |
| YuE2 | Apache code / CC-BY-NC+creator permission | ❌ for orgs |
| MusicGen | MIT code / CC-BY-NC weights | ❌ |

## Lip-sync (video dubbing)
| Engine | License | Status |
|---|---|---|
| LatentSync 1.6 | Apache / ⚠️ verify | ✅ ⚠️ |
| MuseTalk 1.5 | MIT / mixed (HDTF data) | ⚠️ |
| Wav2Lip | non-commercial | ❌ |

## Realtime agents
| Project | License | Role |
|---|---|---|
| LiveKit server (SFU, SIP) | Apache-2.0 | WebRTC media + SIP telephony bridge |
| LiveKit Agents | Apache-2.0 (turn model: LiveKit Model License ⚠️) | agent runtime |
| Pipecat | BSD-2 | alternative agent pipeline framework |
| Smart Turn v3 | BSD-2 incl. weights | semantic end-of-turn, 23 langs |
| Silero VAD | MIT (⚠️ badge conflict – verify) | VAD |
| vLLM / llama.cpp / Ollama | Apache / MIT / MIT | LLM serving (Qwen3, Llama, Mistral, gpt-oss…) |

## Safety
| Project | License | Role |
|---|---|---|
| AudioSeal | MIT incl. weights | watermark every generation + detector |

## Existing OSS apps (prior art — learn from, don't duplicate)
| App | Stack | License | Scope |
|---|---|---|---|
| Handy | Tauri v2 (Rust) | MIT | offline dictation, Whisper/Parakeet, VAD |
| OpenWhispr | Electron + React | MIT | dictation, notes, meetings, BYOK, MCP |
| VoiceInk | Swift (macOS) | GPL-3.0 | dictation, per-app modes, dictionary |
| Whispering (Epicenter) | Tauri + Svelte | AGPL-3.0 | dictation |
| Voicebox | Tauri + React + FastAPI | MIT (binaries GPL) | local TTS cloning, voice design, dictation, OpenAI-compatible API |

**Takeaway:** no existing project covers more than ~10% of the combined surface. Tauri v2 + Rust audio core + Python inference is the proven stack (Handy, Voicebox).

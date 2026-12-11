# Rust crates (Apache-2.0)

Desktop and mobile core, per PLAN.md §5.3: `audio-core`, `vad`, `hotkeys`, `insert`, `context`, `local-stt`, `local-llm`, `dictation`, `ffi`.

| Crate       | Status                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `dictation` | Deterministic formatting pass (A2.1): spoken punctuation, numbers, dictionary, snippets, verbatim spans |

The rest are added with track A (A1.x). Server-side Rust (the realtime gateway) lives in `services/realtime`.

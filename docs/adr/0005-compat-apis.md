# ADR-0005: Compatibility APIs

- Status: accepted · Date: 2026-12-04

## Decision

Ship OpenAI-compatible audio endpoints in core: `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/audio/translations` and realtime. An ElevenLabs-shaped compatibility adapter comes later as a separate optional package (`services/compat-11`), after legal review. It must use no ElevenLabs trademarks in product UI.

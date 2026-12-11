---

title: OpenAI-compatible API
description: Use the OpenAI SDKs against your OpenSwar server for speech and transcription.
sidebar: { order: 1 }
---

OpenSwar implements the OpenAI audio endpoints, so existing code only needs a new base URL and key.

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="swar_sk_...")

speech = client.audio.speech.create(model="tts-1", voice="nova", input="Namaste!")
speech.write_to_file("namaste.mp3")

with open("namaste.mp3", "rb") as f:
    text = client.audio.transcriptions.create(model="whisper-1", file=f)
print(text.text)
```

```ts
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "http://localhost:8080/v1", apiKey: "swar_sk_..." });
const speech = await client.audio.speech.create({ model: "tts-1", voice: "alloy", input: "Hello" });
```

## Endpoints

| Endpoint                        | Notes                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /v1/audio/speech`         | Formats `mp3`, `wav`, `opus`, `flac`, `pcm`, `aac`, plus `m4a` and `ulaw` (8 kHz, for telephony). `speed` 0.25 to 4. Extra: `language`, `settings` (validated against the engine's settings schema), `store` (default `true`; `false` keeps nothing). Audio streams as it is generated; saved output returns its id in `x-swar-history-item-id`. |
| `POST /v1/audio/transcriptions` | `response_format` `json`, `text`, `srt`, `vtt`, `verbose_json` (with word timestamps). Extra: `keyterms[]` biases recognition toward names and jargon.                                                                                                                                                                                           |
| `POST /v1/audio/translations`   | Speech in any language to English text; same formats and extras as transcriptions. `whisper-1` uses the first enabled engine with the `translation` feature (`faster-whisper-medium` by default; large-v3-turbo was not trained to translate).                                                                                                   |
| `GET /v1/models`                | Lists engines with capabilities, languages, settings schema and licenses.                                                                                                                                                                                                                                                                        |

### History

Output made with a workspace credential is saved unless the request sets `store: false`. Audio goes to the configured object storage: S3-compatible, or `SWAR_DATA_DIR` on a single machine.

There are two kinds of item:

- Speech (`tts`) saves the generated audio.
- Transcriptions (`stt`) save the uploaded media and the full verbose transcript, so you can reopen and edit the transcript later. Transcription responses return the item id in `x-swar-history-item-id`.

Transcriptions with `redact=true` are never kept, because the stored media would still contain what was redacted.

| Endpoint                     | Notes                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/history`            | Newest first. `limit` (1 to 100), `kind` (`tts` or `stt`), and `cursor` from `next_cursor`.                                                                         |
| `GET /v1/history/{id}`       | One item: text, model, format, size and creation time. Speech items also have the voice. Transcripts also have `transcript` (verbose_json) and `settings.filename`. |
| `PATCH /v1/history/{id}`     | Saves an edited transcript: `{ "transcript": { "segments": [...], ... } }`. `text` is rebuilt from the segments.                                                    |
| `GET /v1/history/{id}/audio` | The stored audio or source media. Add `?download=1` to download it as a file.                                                                                       |
| `DELETE /v1/history/{id}`    | Deletes the item and its audio.                                                                                                                                     |

On the History page, a transcript has an **Open in transcript editor** button. The editor's **Save** button writes your edits back to the item.

### Usage

Every speech, transcription, streaming-speech and realtime-transcription request made with a workspace credential is metered: kind, model, characters, seconds of audio, status and latency, keyed by the request id that also appears in logs. Events are written in batches to ClickHouse (`SWAR_CLICKHOUSE_URL`, `SWAR_CLICKHOUSE_USER`, `SWAR_CLICKHOUSE_PASSWORD`, `SWAR_CLICKHOUSE_DATABASE`) and kept for `SWAR_USAGE_RETENTION_DAYS` (default 400). Without ClickHouse, metering is off and these endpoints return 404. Characters and audio of failed requests are not counted.

| Endpoint                 | Notes                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `GET /v1/usage`          | Totals per period and kind. `from`, `to` (ISO 8601, default the last 30 days), `granularity` `day` or `hour`. |
| `GET /v1/usage/requests` | Request log, newest first. `limit` (1 to 100), `kind`, and `cursor` from `next_cursor`.                       |

The realtime gateway meters each transcription session (kind `stt_stream`) when it has the same `SWAR_CLICKHOUSE_*` settings.

Model aliases: `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` map to the default TTS engine; `whisper-1`, `gpt-4o-transcribe` map to the default STT engine. Any engine id from `/v1/models` also works. OpenAI voice names map to similar built-in voices.

## Authentication and scopes

Send `Authorization: Bearer <key>` or `x-api-key: <key>`. Keys belong to a workspace and carry scopes:

| Scope            | Allows                       |
| ---------------- | ---------------------------- |
| `audio`          | Speech and transcription     |
| `history`        | Reading and deleting history |
| `models:read`    | Listing models               |
| `usage`          | Usage and request logs       |
| `voices`         | Voice management             |
| `workspace:read` | Reading workspace details    |
| `*`              | Everything a key can do      |

Keys cannot create other keys; that requires a signed-in owner or admin.

## Errors

Errors use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "unknown voice 'xx' for kokoro-82m"
}
```

| Status    | Meaning                                                   |
| --------- | --------------------------------------------------------- |
| 400       | Invalid input or settings                                 |
| 401 / 403 | Missing or invalid key / missing scope                    |
| 422       | The engine cannot do this (for example, it is not loaded) |
| 429       | Rate limited                                              |
| 503 / 504 | Worker unavailable / timed out                            |

The full contract is the OpenAPI document served at `/docs/json` and published in `packages/api-schema/openapi.json`.

---

title: Entity detection and redaction
description: Find and redact personal and financial identifiers in transcripts and text.
sidebar: { order: 7 }
---

OpenSwar detects these identifiers with patterns, and uses checksums where the format has one:

| Type          | Matches                                                                |
| ------------- | ---------------------------------------------------------------------- |
| `email`       | `ravi@example.com`, and spoken forms such as "ravi at example dot com" |
| `url`         | `http(s)://…`                                                          |
| `upi`         | UPI ids such as `ravi@okaxis`                                          |
| `credit_card` | 13–19 digits passing the Luhn check                                    |
| `aadhaar`     | 12 digits passing the Verhoeff check                                   |
| `phone`       | International (`+91 …`), separated, and bare Indian mobile numbers     |
| `pan`         | `ABCPE1234F`                                                           |
| `ifsc`        | `HDFC0001234`                                                          |
| `ip_address`  | IPv4                                                                   |
| `person`      | Names, from the entity model                                           |
| `address`     | Postal addresses, from the entity model                                |

Speech recognizers often write digits with thousands separators ("98,765, 43,210"). Comma-separated digits are accepted for phone numbers only when they form an Indian mobile number, and for cards and Aadhaar only when they pass the checksum.

## Names and addresses

`person` and `address` come from an entity model in the worker: [GLiNER PII](https://huggingface.co/urchade/gliner_multi_pii-v1) (Apache-2.0), a multilingual model trained mainly on English, French, German, Spanish, Portuguese and Italian. It runs on the CPU (about 15–50 ms per sentence, 580 MB) and is not installed by default:

```bash
deploy/compose/install-ner.sh            # Docker Compose
uv run tools/export_gliner.py --out ~/.cache/swar/models/gliner-pii   # local worker
```

The worker loads it from `$SWAR_MODELS_DIR/gliner-pii` at start-up (`SWAR_NER=auto`, the default; `on` makes a missing model an error, `off` disables it).

Without the model, requests for `all` types (or none named) still run and leave names and addresses out: `/v1/text/entities` lists them in `skipped`, and transcription and `/v1/audio/redact` send `x-swar-entities-skipped: person,address`. Naming `person` or `address` explicitly fails with `422` instead, so you never get an unredacted name you asked to hide.

Where a pattern match and a model match overlap, the pattern match wins (an email address is reported as `email`, not as a name). The model is tuned for recall, because a missed name is worse than an extra label: it sometimes labels ordinary phrases as names ("Two customers", a product name), mostly in long or repetitive text, and can still miss rare names or names in languages it was not trained on. Review redacted output where it matters.

## In transcription

`POST /v1/audio/transcriptions` accepts two extra form fields, placed before `file`:

- `entity_detection`: `all`, or a comma-separated list of types. `json` and `verbose_json` responses gain `entities`, each with `type`, `text`, `start_char`/`end_char` (offsets into `text`), and `start`/`end` in seconds when word timings are available.
- `redact=true`: replaces detected entities with labels such as `[PHONE]` in every format, including `text`, `srt` and `vtt`. It covers the types named in `entity_detection`, or all types if none are named. Entities then report the label, and no character offsets.

```bash
curl -s http://localhost:8080/v1/audio/transcriptions -H "Authorization: Bearer $SWAR_API_KEY" \
  -F model=whisper-1 -F redact=true -F file=@call.wav
# {"text":"Call me on [PHONE] or email [EMAIL]."}
```

The Speech to Text page has a **Redact personal information** switch.

## Bleeping audio

`POST /v1/audio/redact` returns the audio itself with the detected entities beeped out. It works by transcribing the file, finding the entities, and masking the words where each one is spoken, plus about 50 ms either side.

```bash
curl http://localhost:8080/v1/audio/redact \
  -H "Authorization: Bearer $SWAR_API_KEY" \
  -F entity_detection=phone,email -F response_format=wav \
  -F file=@call.wav -o call-redacted.wav
```

Fields:

- `file` (required).
- `model` and `language`.
- `entity_detection`: default all types.
- `mode`: `beep` (default, a 1 kHz tone at about −12 dBFS) or `silence`.
- `response_format`: `mp3` (default), `wav`, `flac`, `opus`, `aac` or `m4a`.

The output keeps the source sample rate, up to 48 kHz. The `x-swar-redactions` header gives the number of masked stretches, and `x-swar-redacted-types` the entity types found. SDKs: `swar.redactAudio({ file })` (TypeScript) and `swar.audio.redact(file=…)` (Python).

On the Speech to Text page, when redaction is on, **Download bleeped audio** saves an MP3 that matches the redacted transcript.

## For any text

`POST /v1/text/entities` takes `{"text": "...", "types": ["phone"], "redact": true}` and returns `entities` (with character offsets) and, if asked, `redacted_text`.

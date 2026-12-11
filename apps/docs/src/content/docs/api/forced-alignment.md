---

title: Forced alignment
description: Word and character timings for a transcript you already have.
sidebar: { order: 8 }
---

`POST /v1/forced-alignment` takes audio and the exact text spoken, and returns when each word and character is said. Use it for karaoke-style highlighting, subtitles from a script, or audiobook read-along.

Form fields (any order): `file` (required), `text` (required, up to 50,000 characters), `language`, `model`.

```bash
curl -s http://localhost:8080/v1/forced-alignment -H "Authorization: Bearer $SWAR_API_KEY" \
  -F file=@chapter.mp3 --form-string "text=$(cat chapter.txt)"
```

```json
{
  "words": [{ "text": "OpenSwar", "start": 0.0, "end": 0.4, "loss": 0 }, ...],
  "characters": [{ "text": "S", "start": 0.0, "end": 0.1 }, ...],
  "loss": 0.02
}
```

## How it works

The audio is transcribed with word timings, using the text as a prompt so names are spelled the way you wrote them. Your words are then matched to the recognized words with a sequence alignment that tolerates misspellings. One of your words may match several recognized pieces (for example, "9876543210" heard as "98,765-43,210"). Words that were not heard get times interpolated between their neighbours, proportional to length.

Each word's `loss` is 0 when it was heard as written, and grows with the difference; 1 means it was not heard and its time is an estimate. The top-level `loss` is the mean, so a high value means the text and audio do not match. Characters within a word share the word's span evenly, and spaces span the gap between words.

The SDKs expose it as `swar.alignment.create({ file, text })` (TypeScript) and `swar.alignment.create(file=..., text=...)` (Python).

## Timestamps for generated speech

When you generate the audio yourself, there is no need to transcribe it: `POST /v1/audio/speech/with-timestamps` takes the same body as `/v1/audio/speech` and returns JSON:

```json
{
  "audio_base64": "SUQzBAAAAAAA…",
  "content_type": "audio/mpeg",
  "sample_rate": 24000,
  "duration_s": 1.85,
  "alignment": {
    "characters": ["H", "e", "l", "l", "o", …],
    "character_start_times_seconds": [0.0, 0.07, …],
    "character_end_times_seconds": [0.07, 0.14, …]
  },
  "normalized_alignment": { … },
  "words": [{ "text": "Hello", "start": 0.0, "end": 0.35 }, …],
  "timing_source": "engine"
}
```

`alignment` covers your `input` exactly as written; `normalized_alignment` covers what the engine actually spoke after pronunciation aliases and [text normalization](../text-normalization/) (so "$5" becomes "five dollars"). `timing_source` is `engine` when the engine reports word timings (Kokoro does) and `estimated` when they are spread evenly across the clip. The SDKs expose it as `swar.speech.withTimestamps(params)` and `swar.speech.with_timestamps(...)`.

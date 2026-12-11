---

title: Sound events
description: Tag laughter, applause, music and other sounds in a transcript.
sidebar: { order: 12 }
---

Add `tag_audio_events=true` to `/v1/audio/transcriptions` or `/v1/audio/translations` to also detect non-speech sounds.

```bash
curl http://localhost:8080/v1/audio/transcriptions \
  -H "Authorization: Bearer $SWAR_API_KEY" \
  -F model=whisper-1 -F response_format=verbose_json \
  -F tag_audio_events=true -F file=@show.wav
```

- `json` and `verbose_json` gain `audio_events`, for example `[{ "type": "laughter", "start": 6.75, "end": 9.25 }]`.
- `text`, `srt` and `vtt` show each sound inline where it happens, as `(laughter)`. With `diarize=true`, a sound gets its own line or cue, and no speaker.
- Types are short, lower-case [AudioSet](https://research.google.com/audioset/) names. Related labels are grouped: chuckles and giggles are `laughter`, clapping and cheering are `applause`, and barks are `dog`. Other examples are `music`, `cough`, `beep`, `siren` and `crying`.
- Times are about half a second precise.

SDKs take `tagAudioEvents: true` (TypeScript) or `tag_audio_events=True` (Python). On the Speech to Text page, turn on **Tag sounds**. The editor then lists the sounds, and clicking one plays from that point.

## How it works

The `sherpa-audio-events` engine runs [CED-mini](https://huggingface.co/mispeech/ced-mini) (Apache-2.0), an AudioSet classifier, on CPU with sherpa-onnx. It works like this:

1. It scores 2-second windows every half second.
2. It keeps each window's strongest label that is not speech or room acoustics.
3. It joins runs of matching windows into events.

The engine's `threshold` setting (default 0.4) controls sensitivity. A lower threshold reports fainter or less certain sounds.

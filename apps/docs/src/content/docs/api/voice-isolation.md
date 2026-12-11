---

title: Voice isolation
description: Remove background noise and room sound from speech with POST /v1/audio/isolation.
---

`POST /v1/audio/isolation` returns your audio with background noise and room sound suppressed and the voice kept. It is served by the `sherpa-denoise` engine: [DPDFNet](https://github.com/ceva-ip/DPDFNet) 2 (48 kHz) running on CPU through sherpa-onnx. Code and weights are Apache-2.0.

The request is `multipart/form-data`. Send the fields before `file`.

| Field                  | Default          | Notes                                                                                                   |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------- |
| `file`                 | required         | Any audio or video FFmpeg can decode (WAV, MP3, M4A, FLAC, OGG, WebM, MP4, …)                           |
| `model`                | `sherpa-denoise` | Another engine with the `denoise` capability                                                            |
| `attenuation_limit_db` | `0`              | Caps how much background is removed. `0` removes as much as possible; `12` to `24` keeps some room tone |
| `response_format`      | `mp3`            | `mp3`, `wav`, `flac`, `opus`, `aac` or `m4a`                                                            |

The response is the audio at 48 kHz mono. Headers:

- `x-swar-engine`: the engine that processed the request.
- `x-swar-duration`: the length of the audio in seconds.

```sh
curl http://localhost:8080/v1/audio/isolation \
  -H "Authorization: Bearer $SWAR_API_KEY" \
  -F attenuation_limit_db=12 \
  -F file=@interview.m4a \
  -o interview-clean.mp3
```

```ts
const clean = await swar.isolateAudio({ file, attenuationLimitDb: 12 });
await writeFile("clean.mp3", await clean.bytes());
```

```python
clean = swar.audio.isolate(file="interview.m4a", attenuation_limit_db=12)
open("clean.mp3", "wb").write(clean.content)
```

## Choosing a strength

At the default (no limit), the noise floor of a typical noisy recording drops by more than 50 dB. With very loud noise (signal-to-noise below about 10 dB), removing everything can blur some consonants. A limit of 12 to 24 dB keeps speech clearer and sounds more natural. The web Voice Isolator offers these as Maximum, Strong (24 dB) and Gentle (12 dB).

This is a speech enhancement model, not a music separator: steady noise, hum, chatter and reverb are reduced well, while loud music under speech is only partly removed.

## Limits and metering

Long files are processed in 30-second chunks joined with a short crossfade, so memory use stays flat. Requests are metered as `isolation` with the audio duration. They count against the workspace's monthly audio-seconds quota and inference concurrency, like transcription.

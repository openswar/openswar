---

title: Audio effects
description: Filter, reverb, distance and background noise applied after synthesis.
sidebar: { order: 6 }
---

`POST /v1/audio/speech` and the speech stream's `session.update` accept an `effects` object. The worker applies it to the engine's output before encoding, so it works with every engine and format.

| Field            | Values                                               | Effect                                                       |
| ---------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| `filter`         | `none`, `telephone`, `radio`, `muffled`, `megaphone` | Band-limiting and saturation presets (FFmpeg filters)        |
| `space`          | `none`, `room`, `hall`, `cathedral`                  | Convolution reverb with a synthetic impulse response         |
| `distance`       | `0` (at the mic) to `1` (across the room)            | Quieter, darker and more reverberant as it grows             |
| `noise`          | `none`, `white`, `pink`, `brown`, `hum`              | Generated background noise for the whole clip (hum is 50 Hz) |
| `noise_level_db` | `-60` to `-10` (default `-35`)                       | Noise level relative to full scale                           |

The chain runs filter → distance → space → noise, and the result is peak-limited so it never clips. Reverb lengthens the clip by its tail, and the reported duration includes it. Unknown fields or values return 400.

```bash
curl -s http://localhost:8080/v1/audio/speech -H "Authorization: Bearer $SWAR_API_KEY" \
  -H 'content-type: application/json' -o call.mp3 \
  -d '{"model":"tts-1","voice":"af_heart","input":"Hello, can you hear me?","effects":{"filter":"telephone","noise":"pink","noise_level_db":-30}}'
```

The TTS playground has the same controls under **Effects**.

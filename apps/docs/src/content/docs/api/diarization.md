---

title: Speaker diarization
description: Label who said what in a transcript.
sidebar: { order: 11 }
---

Add `diarize=true` to `/v1/audio/transcriptions` or `/v1/audio/translations`. OpenSwar then labels every word and segment with the speaker who said it.

```bash
curl http://localhost:8080/v1/audio/transcriptions \
  -H "Authorization: Bearer $SWAR_API_KEY" \
  -F model=whisper-1 -F response_format=verbose_json \
  -F diarize=true -F num_speakers=2 -F file=@interview.wav
```

- Speakers are named `speaker_0`, `speaker_1`, and so on, in the order they first speak.
- `num_speakers` (1–32) is optional. Set it when you know the count, because a known count is more reliable than an estimate.
- Diarization turns on word timestamps.

## Output by format

| Format         | Speakers appear as                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| `verbose_json` | `speaker` on each word and segment, plus `speakers` (the count). A segment never spans two speakers. |
| `json`         | `speakers` (the count)                                                                               |
| `text`         | One `speaker_0: …` line per turn                                                                     |
| `srt`          | A `speaker_0: ` prefix on each cue                                                                   |
| `vtt`          | WebVTT voice spans, `<v speaker_0>`                                                                  |

```json
{
  "text": "Hi there. Hello, how are you?",
  "speakers": 2,
  "words": [
    { "word": " Hi", "start": 0.0, "end": 0.3, "speaker": "speaker_0" },
    { "word": " Hello,", "start": 1.0, "end": 1.4, "speaker": "speaker_1" }
  ],
  "segments": [
    { "id": 0, "start": 0.0, "end": 0.7, "text": "Hi there.", "speaker": "speaker_0" },
    { "id": 1, "start": 1.0, "end": 2.1, "text": "Hello, how are you?", "speaker": "speaker_1" }
  ]
}
```

## SDKs

```ts
const result = await swar.transcriptions.verbose({ file, diarize: true, numSpeakers: 2 });
```

```python
result = swar.transcriptions.verbose(file=open("interview.wav", "rb"), diarize=True, num_speakers=2)
```

## In the app

On the Speech to Text page, turn on **Identify speakers** and choose a speaker count. You can also leave the count on **Detect automatically**. In the transcript editor:

- Each speaker turn starts with the speaker's name.
- Click the name to rename that speaker everywhere, such as "Speaker 1" to "Asha".
- You can also move one paragraph to another speaker or to a new speaker.
- Re-cutting subtitles never puts two speakers in one cue.
- Exports carry the names: speaker paragraphs in TXT, DOCX, HTML and PDF, `Name:` prefixes in SRT, and voice spans in VTT.

## How it works

The `sherpa-diarization` engine runs on CPU with ONNX Runtime and needs no PyTorch. It has three stages:

1. [pyannote segmentation-3.0](https://huggingface.co/pyannote/segmentation-3.0) (MIT) finds who is speaking in short sliding windows.
2. [3D-Speaker CAM++](https://modelscope.cn/models/iic/speech_campplus_sv_en_voxceleb_16k) (Apache-2.0) embeds each stretch of speech.
3. Clustering groups those embeddings into speakers.

The worker runs diarization at the same time as transcription. It then gives each word the speaker turn that overlaps it most. If no turn overlaps a word, the word gets the nearest turn.

Two voices that sound very alike can merge into one speaker when the count is estimated. To fix this, pass `num_speakers` or lower the engine's `threshold` setting (default 0.7). A lower threshold finds more speakers.

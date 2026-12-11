---

title: SDKs and CLI
description: Official TypeScript and Python clients and the swar command-line tool.
sidebar: { order: 3 }
---

The SDKs and CLI are Apache-2.0. All of them read `SWAR_API_KEY` and `SWAR_BASE_URL` (default `http://localhost:8080`) from the environment, and turn RFC 9457 errors into a `SwarError` with `status`, `title` and `detail` (status 0 means the server could not be reached). The OpenAI SDKs also work for speech and transcription; see [OpenAI-compatible API](/api/openai-compatible/).

## TypeScript: `@swar/sdk`

Works in Node 22+, Deno, Bun and browsers. Types are generated from the OpenAPI document, so request and response shapes match the server.

```ts
import { writeFile } from "node:fs/promises";
import { OpenSwar } from "@swar/sdk";

const swar = new OpenSwar({ baseUrl: "https://swar.example.com" }); // apiKey defaults to SWAR_API_KEY

const speech = await swar.speech.create({ model: "tts-1", voice: "af_heart", input: "Namaste!" });
await writeFile("namaste.mp3", await speech.bytes()); // or: for await (const chunk of speech.stream())

const { text } = await swar.transcriptions.create({ file: await openAsBlob("call.wav") });
const subtitles = await swar.transcriptions.text({ file: audioBytes }, "srt");

for await (const item of swar.history.iterate()) console.log(item.id, item.text);
const usage = await swar.usage.summary({ granularity: "day" });
```

Realtime sessions follow the [WebSocket contract](/api/realtime/). Iterate a session with `for await`, or wait for one event type with `next(type)`:

```ts
const tts = swar.speech.stream({ voice: "af_heart" }); // 24 kHz PCM by default
tts.append("Hello! This plays while the rest is still being written. ");
tts.close();
for await (const pcm of tts.audio()) play(pcm);

const stt = swar.transcriptions.stream({ sample_rate: 16000 });
await stt.ready();
mic.on("data", (pcm: Int16Array) => stt.send(pcm));
for await (const event of stt) if (event.type === "transcript.final") console.log(event.text);
```

In browsers, WebSockets cannot send headers, so the key goes in the query string: use a short-lived key with only the `audio` scope. If realtime transcription is served by the gateway on its own address, pass `realtimeUrl`.

## Python: `swar-sdk`

```sh
pip install swar-sdk
```

```python
from swar import OpenSwar

swar = OpenSwar()  # SWAR_API_KEY, SWAR_BASE_URL
swar.speech.create(input="Namaste!", voice="af_heart").write_to("namaste.mp3")
print(swar.transcriptions.create(file="namaste.mp3")["text"])
print(swar.transcriptions.text(file="talk.wav", response_format="vtt"))

with swar.transcriptions.stream(sample_rate=16000) as session:
    for chunk in microphone_chunks():  # 16-bit mono PCM
        session.send(chunk)
    session.close()
    for event in session.events():
        if event["type"] == "transcript.final":
            print(event["text"])
```

`AsyncSwar` offers the same HTTP methods as coroutines; realtime sessions are on `OpenSwar` and send the key in the `Authorization` header.

## CLI: `swar`

```sh
npm install -g @swar/cli
export SWAR_API_KEY=swar_sk_...

swar speak "Hello from the terminal" -v af_heart -o hello.mp3
echo "Piped text" | swar speak - -f wav > piped.wav
swar transcribe meeting.m4a -f srt -o meeting.srt -k OpenSwar -k Kubernetes
swar voices --language hi
swar models
swar history
swar history download <id> -o take2.mp3
swar usage --days 7
swar usage requests --limit 20
swar whoami
```

Add `--json` to any listing for raw output, and `--base-url` to target another server. Exit codes: 0 success, 1 API or network error, 2 usage error.

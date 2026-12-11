---

title: Realtime WebSockets
description: Stream text in and audio out, or audio in and transcripts out.
sidebar: { order: 2 }
---

:::caution[Contract v0]
The contract is `packages/api-schema/asyncapi.yaml` (AsyncAPI 3.0). Both channels are available. Streaming speech is served by the API; realtime transcription by the realtime gateway (`services/realtime`, port 8090 in Docker Compose). Put a reverse proxy in front of both and route `/v1/audio/transcriptions/stream` to the gateway.
:::

Every frame is JSON with a `type` field. Authenticate with the `x-api-key` or `Authorization: Bearer` header. Browsers cannot set WebSocket headers, so they pass a credential in the query string instead, which works only on WebSocket upgrades. The credential is redacted from server logs.

## Single-use tokens for browsers

Don't ship an API key to a browser. Instead, your backend mints a single-use token with its own key and passes it to the page:

```bash
curl -X POST https://swar.example.com/v1/single-use-tokens \
  -H "Authorization: Bearer $SWAR_API_KEY" -H "content-type: application/json" \
  -d '{"type": "realtime_transcription", "ttl_seconds": 300}'
# {"token": "swar_st_…", "type": "realtime_transcription", "expires_at": "…"}
```

The browser then opens the WebSocket with `?token=swar_st_…`:

- `realtime_transcription` opens `/v1/audio/transcriptions/stream`.
- `speech_stream` opens `/v1/audio/speech/stream`.

A token works for one session only, within `ttl_seconds`. The default and maximum is 900 seconds. It acts as the key that minted it, limited to the `audio` scope, so usage, rate limits and quotas count against that workspace. A token is rejected on any other endpoint, and it is not used up when it is rejected.

Tokens live in the limit store. With several API replicas, set `SWAR_VALKEY_URL` so every replica sees the same tokens.

In the SDKs, mint with `swar.singleUseToken("realtime_transcription")` (TypeScript) or `swar.single_use_token("realtime_transcription")` (Python). The browser then creates its client with `new OpenSwar({ token })`.

You can also pass `api_key` in the query string. If you do, use a short-lived key with only the `audio` scope.

### When access ends mid-session

Access is checked when a session opens and again about once a minute while it stays open. If the caller is removed from the workspace, or the key is revoked or loses the `audio` scope, open sessions close with code `1008` and reason `access revoked`. A token that hasn't been used yet stops working at the same moment. On the transcription gateway, `SWAR_REALTIME_RECHECK_S` sets the interval in seconds (default 60, at most 240).

## Streaming speech: `/v1/audio/speech/stream`

Feed text as it is produced (for example, by an LLM) and play audio as soon as each sentence is ready.

| Direction | Event             | Purpose                                                                      |
| --------- | ----------------- | ---------------------------------------------------------------------------- |
| →         | `session.update`  | Voice, model, format (`pcm_s16le` for lowest latency), sample rate, settings |
| →         | `text.append`     | More text                                                                    |
| →         | `text.flush`      | Speak what is buffered now                                                   |
| →         | `session.close`   | Finish and close                                                             |
| ←         | `session.created` | Session id and audio format                                                  |
| ←         | `audio.delta`     | Base64 audio, sequence number, optional character alignment                  |
| ←         | `audio.done`      | Everything up to the last flush was sent                                     |
| ←         | `session.closed`  | Usage: characters received and seconds of audio sent                         |
| ←         | `error`           | `code`, `message`, `fatal`                                                   |

Text is split into sentences as it arrives (terminal punctuation followed by a space, or a newline; common abbreviations such as "Dr." do not end a sentence). Each sentence is synthesized as soon as it is complete, in order, so audio for the first sentence plays while later text is still arriving. Text without punctuation is spoken on `text.flush`, on `session.close`, or once it passes 400 characters. A `session.update` sent mid-stream applies to text appended after it. `session.update` also accepts `pronunciation_dictionaries` (see [Pronunciation dictionaries](/api/pronunciation/)).

`pcm_s16le` deltas can be played or concatenated directly. For `mp3`, `opus` and `wav`, each sentence arrives as its own complete segment. With `alignment: true` in the session config, the first `audio.delta` of each sentence carries `alignment: { chars, start_ms, duration_ms }` on the session timeline (milliseconds from the start of the session's audio), so you can highlight text as it plays. Timings come from the engine where it reports them (Kokoro) and are spread evenly otherwise. Streaming sessions are not saved to history.

```js
const ws = new WebSocket("wss://swar.example.com/v1/audio/speech/stream?token=" + token);
ws.onopen = () => ws.send(JSON.stringify({ type: "session.update", voice: "af_heart" }));
ws.onmessage = ({ data }) => {
  const event = JSON.parse(data);
  if (event.type === "session.created") {
    ws.send(JSON.stringify({ type: "text.append", text: "Hello! This plays right away. " }));
    ws.send(JSON.stringify({ type: "session.close" }));
  }
  if (event.type === "audio.delta") play(event.audio); // base64 PCM, 24 kHz mono
};
```

## Realtime transcription: `/v1/audio/transcriptions/stream`

| Direction | Event                                       | Purpose                                                |
| --------- | ------------------------------------------- | ------------------------------------------------------ |
| →         | `session.update`                            | Model, language, sample rate, `keyterms`, VAD settings |
| →         | `audio.append`                              | Base64 PCM (or send raw binary frames)                 |
| →         | `audio.commit`                              | End the utterance now (push-to-talk release)           |
| ←         | `vad.speech_started` / `vad.speech_stopped` | Voice activity                                         |
| ←         | `transcript.partial`                        | Unstable hypothesis, replaced by the next one          |
| ←         | `transcript.final`                          | Final text with optional word timings                  |
| ←         | `session.closed`                            | Usage: seconds of audio received                       |
| ←         | `error`                                     | `code`, `message`, `fatal`                             |

Audio is mono `pcm_s16le` (or, with `encoding`, 8-bit G.711 `pcm_mulaw` or `pcm_alaw` as phone systems such as Twilio Media Streams send it) at 8, 16, 24 or 48 kHz, sent as binary frames (recommended, about 100 ms each) or base64 `audio.append` events. `session.update` comes first and cannot be changed later.

With VAD on (the default), speech is split into utterances: each starts with `vad.speech_started`, ends after `vad.silence_ms` of silence (default 600) with `vad.speech_stopped`, and gets one `transcript.final`. Speech is detected with [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), which ignores steady background noise such as fans and hiss; set `SWAR_REALTIME_VAD=energy` on the gateway for the simpler loudness-based detector. About 300 ms of audio before the detected onset is included so first syllables are not clipped, and utterances longer than 30 seconds are finalized in parts. For push-to-talk, turn VAD off and send `audio.commit` when the key is released. `start`, `end` and word timings are seconds since the session's first sample.

While an utterance is open, its audio so far is re-transcribed for `transcript.partial`, at most once a second and spaced further apart when transcription is slow. A partial never arrives after its utterance's final.

The gateway checks credentials with the API (`GET /v1/whoami`), so API keys, browser sessions and scopes behave exactly as on the HTTP API; the key needs the `audio` scope.

:::note[Latency]
Each partial and final is a full transcription of the utterance, so latency follows the speech-to-text engine. Whisper models process a 30-second window per call: on a GPU that takes well under a second; on CPU, `large-v3-turbo` takes several seconds, and partials may not arrive before an utterance ends. For responsive realtime on CPU, set `SWAR_FASTER_WHISPER_MODEL=small` (or `base`) on the worker and give it more cores (`SWAR_FASTER_WHISPER_CPU_THREADS`, default: all cores up to 16). Streaming-native engines are on the roadmap.
:::

```js
const ws = new WebSocket("wss://swar.example.com/v1/audio/transcriptions/stream?token=" + token);
ws.onopen = () => ws.send(JSON.stringify({ type: "session.update", sample_rate: 16000 }));
// For each ~100 ms of microphone audio (Int16Array, mono, 16 kHz):
//   ws.send(pcm16.buffer);
ws.onmessage = ({ data }) => {
  const event = JSON.parse(data);
  if (event.type === "transcript.partial") showDraft(event.utterance_id, event.text);
  if (event.type === "transcript.final") commit(event.utterance_id, event.text);
};
```

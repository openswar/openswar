# SPDX-License-Identifier: AGPL-3.0-or-later
"""gRPC Inference service (proto/swar/inference/v1/inference.proto)."""

from __future__ import annotations

import asyncio
import json
import logging
import tempfile
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import grpc
import numpy as np
from swar_engine_sdk import (
    AudioChunk,
    AudioEvent,
    Capability,
    DiarizationRequest,
    Feature,
    SpeakerTurn,
    SynthesisRequest,
    TextSegment,
    Transcript,
    TranscriptionRequest,
    VoiceCatalog,
    VoiceRef,
)
from swar_engine_sdk.text import prepare as prepare_text

from ._proto import inference_pb2 as pb
from ._proto import inference_pb2_grpc as pb_grpc
from .audio_io import (
    AUDIO_BUDGET,
    ULAW_RATE,
    AudioDecodeError,
    AudioLease,
    Format,
    WorkerBusyError,
    compact_for_speech,
    decode_native,
    decode_to_mono,
    encode,
    pcm_bytes,
    resample,
)
from .effects import apply_effects, parse_effects
from .engines import EngineManager, EngineUnavailable, InvalidSettings
from .masking import mask
from .ner import EntityRecognizer
from .speakers import assign_speakers
from .watermark import Watermarker

log = logging.getLogger("swar.worker")

STREAM_CHUNK_BYTES = 32 * 1024
MAX_TEXT_CHARS = 100_000
MIN_RATE, MAX_RATE = 8_000, 48_000
MAX_MESSAGE_BYTES = 512 * 1024 * 1024

_FORMATS = {
    pb.AUDIO_FORMAT_UNSPECIFIED: Format.MP3,
    pb.AUDIO_FORMAT_WAV: Format.WAV,
    pb.AUDIO_FORMAT_PCM_S16LE: Format.PCM,
    pb.AUDIO_FORMAT_MP3: Format.MP3,
    pb.AUDIO_FORMAT_FLAC: Format.FLAC,
    pb.AUDIO_FORMAT_OPUS: Format.OPUS,
    pb.AUDIO_FORMAT_AAC: Format.AAC,
    pb.AUDIO_FORMAT_M4A: Format.M4A,
    pb.AUDIO_FORMAT_ULAW: Format.ULAW,
}

# Request/response types are erased by the generated stubs.
Ctx = grpc.aio.ServicerContext[Any, Any]


async def _guard[T](context: Ctx, call: Callable[[], Awaitable[T]]) -> T:
    """Map domain errors onto gRPC status codes."""
    try:
        return await call()
    except EngineUnavailable as exc:
        await context.abort(grpc.StatusCode.FAILED_PRECONDITION, str(exc))
    except WorkerBusyError as exc:
        await context.abort(grpc.StatusCode.UNAVAILABLE, str(exc))
    except (InvalidSettings, AudioDecodeError, ValueError) as exc:
        await context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
    raise AssertionError("unreachable")  # context.abort always raises


class InferenceService(pb_grpc.InferenceServicer):  # type: ignore[misc]
    def __init__(
        self,
        engines: EngineManager,
        watermarker: Watermarker | None = None,
        recognizer: EntityRecognizer | None = None,
    ) -> None:
        self._engines = engines
        self._watermarker = watermarker
        self._recognizer = recognizer

    async def ListEngines(
        self, request: pb.ListEnginesRequest, context: Ctx
    ) -> pb.ListEnginesResponse:
        infos = []
        for m, loaded in self._engines.manifests():
            infos.append(
                pb.EngineInfo(
                    id=m.id,
                    name=m.name,
                    capabilities=[c.value for c in m.capabilities],
                    features=[f.value for f in m.features],
                    languages=m.languages,
                    code_license=m.licensing.code.spdx,
                    weights_license=m.licensing.weights.spdx if m.licensing.weights else "",
                    commercially_usable=m.commercially_usable,
                    loaded=loaded,
                    settings_schema_json=json.dumps(m.settings_schema),
                )
            )
        return pb.ListEnginesResponse(engines=infos)

    async def Synthesize(
        self, request: pb.SynthesizeRequest, context: Ctx
    ) -> AsyncIterator[pb.SynthesizeResponse]:
        text = request.text.strip()
        if not text:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "text is empty")
        if len(text) > MAX_TEXT_CHARS:
            await context.abort(
                grpc.StatusCode.INVALID_ARGUMENT, f"text exceeds {MAX_TEXT_CHARS} characters"
            )

        async def run() -> tuple[AudioChunk, Format]:
            engine_id = request.engine_id or self._engines.default_for(Capability.TTS)
            settings = self._engines.validate_settings(engine_id, request.settings_json)
            engine, sem = await self._engines.acquire(engine_id, Capability.TTS)
            features = engine.manifest.features
            mode = request.text_normalization or "auto"
            normalize = mode == "on" or (
                mode == "auto" and Feature.TEXT_NORMALIZATION not in features
            )

            def prep(value: str) -> str:
                return prepare_text(
                    value,
                    language=request.language or None,
                    audio_tags=Feature.AUDIO_TAGS in features,
                    normalize=normalize,
                )

            spoken = prep(text)
            if not spoken.strip():
                raise InvalidSettings("text is empty once audio tags are removed")
            segments = (
                tuple(
                    TextSegment(s.text, s.phonemes) if s.phonemes else TextSegment(prep(s.text))
                    for s in request.segments
                )
                if Feature.PHONEMES in features and any(s.phonemes for s in request.segments)
                else ()
            )
            req = SynthesisRequest(
                text=spoken,
                voice=VoiceRef(preset_id=request.voice_id or None),
                language=request.language or None,
                settings=settings,
                segments=segments,
            )
            fx = parse_effects(request.effects_json)
            async with sem:
                chunk: AudioChunk = await engine.synthesize(req)
            if not fx.empty:
                pcm = np.frombuffer(chunk.pcm, dtype="<f4")
                out = await asyncio.to_thread(apply_effects, pcm, chunk.sample_rate, fx)
                chunk = AudioChunk(
                    pcm=out.astype("<f4").tobytes(),
                    sample_rate=chunk.sample_rate,
                    words=chunk.words,
                )
            return chunk, _FORMATS.get(request.format, Format.MP3)

        chunk, fmt = await _guard(context, run)
        samples = np.frombuffer(chunk.pcm, dtype="<f4")
        rate = chunk.sample_rate
        # Every generated output carries the watermark, added before any resampling or encoding.
        marked = self._watermarker is not None
        if self._watermarker is not None:
            samples = await asyncio.to_thread(self._watermarker.embed, samples, rate)
        if request.sample_rate and request.sample_rate != rate:
            if not MIN_RATE <= request.sample_rate <= MAX_RATE:
                await context.abort(
                    grpc.StatusCode.INVALID_ARGUMENT,
                    f"sample_rate must be between {MIN_RATE} and {MAX_RATE}",
                )
            samples, rate = resample(samples, rate, request.sample_rate), request.sample_rate
        encoded = encode(samples, rate, fmt)
        yield pb.SynthesizeResponse(
            meta=pb.AudioMeta(
                sample_rate=ULAW_RATE if fmt is Format.ULAW else rate,
                mime_type=encoded.mime_type,
                watermarked=marked,
                duration_s=len(samples) / rate,
                words=[pb.Word(word=w.word, start_s=w.start_s, end_s=w.end_s) for w in chunk.words],
            )
        )
        for i in range(0, len(encoded.data), STREAM_CHUNK_BYTES):
            yield pb.SynthesizeResponse(audio=encoded.data[i : i + STREAM_CHUNK_BYTES])

    async def MaskAudio(self, request: pb.MaskAudioRequest, context: Ctx) -> pb.MaskAudioResponse:
        mode = request.mode or "beep"
        if mode not in ("beep", "silence"):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "mode must be beep or silence")
        with AUDIO_BUDGET.lease() as lease:
            try:
                samples, rate = await asyncio.to_thread(decode_native, request.audio, 48_000, lease)
            except AudioDecodeError as exc:
                await context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
            except WorkerBusyError as exc:
                await context.abort(grpc.StatusCode.UNAVAILABLE, str(exc))
            spans = [(s.start_s, s.end_s) for s in request.spans]
            masked = await asyncio.to_thread(
                mask, samples, rate, spans, "silence" if mode == "silence" else "beep"
            )
            fmt = _FORMATS.get(request.format, Format.MP3)
            encoded = await asyncio.to_thread(encode, masked, rate, fmt)
        return pb.MaskAudioResponse(
            audio=encoded.data,
            mime_type=encoded.mime_type,
            sample_rate=rate,
            duration_s=len(masked) / rate,
        )

    async def DetectWatermark(
        self, request: pb.DetectWatermarkRequest, context: Ctx
    ) -> pb.DetectWatermarkResponse:
        if not request.audio:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "audio is empty")
        marker = self._watermarker
        if marker is None:
            return pb.DetectWatermarkResponse(available=False)

        async def run() -> pb.DetectWatermarkResponse:
            with AUDIO_BUDGET.lease() as lease:
                samples, rate = await asyncio.to_thread(decode_native, request.audio, 48_000, lease)
                found = await asyncio.to_thread(marker.detect, samples, rate)
            return pb.DetectWatermarkResponse(
                available=True,
                probability=found.probability,
                detected=found.detected,
                message=f"{found.message:04x}" if found.detected else "",
                own_message=found.detected and found.message == marker.message,
                duration_s=found.duration_s,
            )

        return await _guard(context, run)

    async def PrepareAudio(
        self, requests: AsyncIterator[pb.PrepareAudioRequest], context: Ctx
    ) -> pb.PrepareAudioResponse:
        with tempfile.TemporaryDirectory(prefix="swar-prepare-") as tmp:
            source = Path(tmp) / "source"
            target = Path(tmp) / "speech.ogg"
            size = 0
            with source.open("wb") as f:
                async for request in requests:
                    size += len(request.chunk)
                    f.write(request.chunk)
            if size == 0:
                await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "audio is empty")

            async def run() -> pb.PrepareAudioResponse:
                duration = await asyncio.to_thread(compact_for_speech, source, target)
                return pb.PrepareAudioResponse(
                    audio=target.read_bytes(),
                    mime_type="audio/ogg; codecs=opus",
                    duration_s=duration,
                )

            return await _guard(context, run)

    async def RecognizeEntities(
        self, request: pb.RecognizeEntitiesRequest, context: Ctx
    ) -> pb.RecognizeEntitiesResponse:
        recognizer = self._recognizer
        if recognizer is None:
            return pb.RecognizeEntitiesResponse(available=False)
        if len(request.text) > 200_000:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "text exceeds 200000 characters")
        threshold = request.threshold or 0.5

        async def run() -> pb.RecognizeEntitiesResponse:
            found = await asyncio.to_thread(
                recognizer.detect, request.text, list(request.labels), threshold
            )
            return pb.RecognizeEntitiesResponse(
                available=True,
                entities=[
                    pb.RecognizedEntity(label=f.label, start=f.start, end=f.end, score=f.score)
                    for f in found
                ],
            )

        return await _guard(context, run)

    async def Denoise(self, request: pb.DenoiseRequest, context: Ctx) -> pb.DenoiseResponse:
        if not request.audio:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "audio is empty")

        async def run() -> pb.DenoiseResponse:
            engine_id = request.engine_id or self._engines.default_for(Capability.DENOISE)
            settings = self._engines.validate_settings(engine_id, request.settings_json)
            with AUDIO_BUDGET.lease() as lease:
                samples, rate = await asyncio.to_thread(decode_native, request.audio, 48_000, lease)
                audio = AudioChunk(pcm=pcm_bytes(samples), sample_rate=rate)
                engine, sem = await self._engines.acquire(engine_id, Capability.DENOISE)
                async with sem:
                    clean: AudioChunk = await engine.denoise(audio, settings)
                del samples, audio
            out = np.frombuffer(clean.pcm, dtype="<f4")
            fmt = _FORMATS.get(request.format, Format.MP3)
            encoded = await asyncio.to_thread(encode, out, clean.sample_rate, fmt)
            return pb.DenoiseResponse(
                audio=encoded.data,
                mime_type=encoded.mime_type,
                sample_rate=clean.sample_rate,
                duration_s=clean.duration_s,
                engine_id=engine_id,
            )

        return await _guard(context, run)

    async def Transcribe(
        self, request: pb.TranscribeRequest, context: Ctx
    ) -> pb.TranscribeResponse:
        if not request.audio:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "audio is empty")

        async def run() -> pb.TranscribeResponse:
            with AUDIO_BUDGET.lease() as lease:
                return await transcribe_with(lease)

        async def transcribe_with(lease: AudioLease) -> pb.TranscribeResponse:
            task = request.task or "transcribe"
            if task not in ("transcribe", "translate"):
                raise InvalidSettings("task must be transcribe or translate")
            translate = task == "translate"
            engine_id = request.engine_id or self._engines.default_for(
                Capability.STT, Feature.TRANSLATION if translate else None
            )
            if translate and not self._engines.supports(engine_id, Feature.TRANSLATION):
                raise InvalidSettings(f"engine '{engine_id}' cannot translate")
            settings = self._engines.validate_settings(engine_id, request.settings_json)
            # Speakers are assigned per word, so diarization needs word timings.
            settings["word_timestamps"] = request.word_timestamps or request.diarize
            if request.num_speakers < 0 or request.num_speakers > 32:
                raise InvalidSettings("num_speakers must be from 1 to 32")
            diarizer_id = self._engines.default_for(Capability.DIARIZE) if request.diarize else None
            tagger_id = (
                self._engines.default_for(Capability.AUDIO_EVENTS) if request.audio_events else None
            )
            # Decoding is CPU-bound: keep it off the event loop that serves every request.
            samples = await asyncio.to_thread(decode_to_mono, request.audio, 16_000, None, lease)
            audio = AudioChunk(pcm=pcm_bytes(samples), sample_rate=16_000)

            async def transcribe() -> Transcript:
                engine, sem = await self._engines.acquire(engine_id, Capability.STT)
                async with sem:
                    result: Transcript = await engine.transcribe(
                        TranscriptionRequest(
                            audio=audio,
                            language=request.language or None,
                            hotwords=list(request.hotwords),
                            settings=settings,
                            prompt=request.prompt or None,
                            task="translate" if translate else "transcribe",
                        )
                    )
                    return result

            async def diarize() -> list[SpeakerTurn]:
                if diarizer_id is None:
                    return []
                engine, sem = await self._engines.acquire(diarizer_id, Capability.DIARIZE)
                async with sem:
                    turns: list[SpeakerTurn] = await engine.diarize(
                        DiarizationRequest(audio=audio, num_speakers=request.num_speakers or None)
                    )
                    return turns

            async def detect_events() -> list[AudioEvent]:
                if tagger_id is None:
                    return []
                engine, sem = await self._engines.acquire(tagger_id, Capability.AUDIO_EVENTS)
                async with sem:
                    found: list[AudioEvent] = await engine.detect_events(audio)
                    return found

            result, turns, events = await asyncio.gather(transcribe(), diarize(), detect_events())
            words = assign_speakers(result.words, turns) if request.diarize else result.words
            return pb.TranscribeResponse(
                text=result.text,
                language=result.language or "",
                duration_s=audio.duration_s,
                words=[
                    pb.Word(
                        word=w.word,
                        start_s=w.start_s,
                        end_s=w.end_s,
                        confidence=w.confidence or 0,
                        speaker=w.speaker or "",
                    )
                    for w in words
                ],
                speakers=len({w.speaker for w in words if w.speaker}),
                events=[
                    pb.AudioEvent(
                        type=e.type, start_s=e.start_s, end_s=e.end_s, confidence=e.confidence
                    )
                    for e in events
                ],
            )

        return await _guard(context, run)

    async def ListVoices(
        self, request: pb.ListVoicesRequest, context: Ctx
    ) -> pb.ListVoicesResponse:
        async def run() -> pb.ListVoicesResponse:
            if request.engine_id:
                ids = [request.engine_id]
            else:
                ids = [
                    m.id for m, _ in self._engines.manifests() if Capability.TTS in m.capabilities
                ]
            voices: list[pb.Voice] = []
            for engine_id in ids:
                engine, _ = await self._engines.acquire(engine_id, Capability.TTS)
                if not isinstance(engine, VoiceCatalog):
                    continue
                for v in await engine.list_voices():
                    voices.append(
                        pb.Voice(
                            id=v.id,
                            engine_id=engine_id,
                            name=v.name,
                            language=v.language or "",
                            gender=v.gender or "",
                        )
                    )
            return pb.ListVoicesResponse(voices=voices)

        return await _guard(context, run)


def build_server(
    engines: EngineManager,
    listen: str,
    watermarker: Watermarker | None = None,
    recognizer: EntityRecognizer | None = None,
) -> tuple[grpc.aio.Server, int]:
    """Create the server bound to ``listen``; returns it with the bound port."""
    server = grpc.aio.server(
        options=[
            ("grpc.max_receive_message_length", MAX_MESSAGE_BYTES),
            ("grpc.max_send_message_length", MAX_MESSAGE_BYTES),
        ]
    )
    pb_grpc.add_InferenceServicer_to_server(
        InferenceService(engines, watermarker, recognizer), server
    )
    port = server.add_insecure_port(listen)
    if port == 0:
        raise OSError(f"could not bind {listen}")
    return server, port

# SPDX-License-Identifier: Apache-2.0
"""Engine interfaces.

An engine adapter implements one or more of these protocols and declares them in
its manifest's ``capabilities``. Audio crosses the boundary as ``AudioChunk``
(PCM float32 mono, explicit sample rate) so adapters never guess formats.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

from .manifest import EngineManifest


@dataclass(frozen=True, slots=True)
class AudioChunk:
    pcm: bytes | memoryview  # little-endian float32 mono (a byte view avoids copying long audio)
    sample_rate: int
    # TTS engines with the "word_timestamps" feature: when each spoken word is said.
    words: tuple[WordTiming, ...] = ()

    @property
    def duration_s(self) -> float:
        return len(self.pcm) / 4 / self.sample_rate


@dataclass(frozen=True, slots=True)
class VoicePreset:
    """A built-in voice an engine ships with."""

    id: str
    name: str
    language: str | None = None  # BCP 47
    gender: str | None = None  # "female" | "male" | None when unknown


@dataclass(frozen=True, slots=True)
class VoiceRef:
    """A voice the engine should speak with: preset id or reference audio."""

    preset_id: str | None = None
    reference_audio: AudioChunk | None = None
    reference_text: str | None = None
    description: str | None = None  # for voice-design capable engines


@dataclass(frozen=True, slots=True)
class WordTiming:
    word: str
    start_s: float
    end_s: float
    confidence: float | None = None
    speaker: str | None = None


@dataclass(slots=True)
class Transcript:
    text: str
    language: str | None = None
    words: list[WordTiming] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class TextSegment:
    """Part of the input; ``phonemes`` (IPA) overrides how ``text`` is pronounced."""

    text: str
    phonemes: str | None = None


@dataclass(frozen=True, slots=True)
class SynthesisRequest:
    text: str
    voice: VoiceRef
    language: str | None = None
    settings: Mapping[str, Any] = field(default_factory=dict)
    # Set only for engines with the "phonemes" feature when the text has explicit pronunciations.
    segments: Sequence[TextSegment] = ()


@dataclass(frozen=True, slots=True)
class TranscriptionRequest:
    audio: AudioChunk
    language: str | None = None  # None = auto-detect
    hotwords: Sequence[str] = ()
    settings: Mapping[str, Any] = field(default_factory=dict)
    prompt: str | None = None  # preceding or expected text, to guide spelling
    task: Literal["transcribe", "translate"] = "transcribe"  # translate = into English


@dataclass(frozen=True, slots=True)
class SpeakerTurn:
    """A stretch of audio attributed to one speaker; speakers are numbered from 0."""

    start_s: float
    end_s: float
    speaker: int


@dataclass(frozen=True, slots=True)
class DiarizationRequest:
    audio: AudioChunk
    num_speakers: int | None = None  # None = estimate
    settings: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class AudioEvent:
    """A non-speech sound, e.g. type "laughter" from 3.0 s to 4.5 s."""

    type: str
    start_s: float
    end_s: float
    confidence: float


class Engine(Protocol):
    manifest: EngineManifest

    async def load(self) -> None:
        """Download/verify artifacts and load weights. Must be idempotent."""

    async def unload(self) -> None: ...


@runtime_checkable
class TTSEngine(Engine, Protocol):
    async def synthesize(self, req: SynthesisRequest) -> AudioChunk: ...


@runtime_checkable
class VoiceCatalog(Protocol):
    """Engines with built-in voices list them (the engine must be loaded)."""

    async def list_voices(self) -> list[VoicePreset]: ...


@runtime_checkable
class StreamingTTSEngine(Engine, Protocol):
    def synthesize_stream(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]: ...


@runtime_checkable
class STTEngine(Engine, Protocol):
    async def transcribe(self, req: TranscriptionRequest) -> Transcript: ...


@runtime_checkable
class StreamingSTTEngine(Engine, Protocol):
    def transcribe_stream(
        self, audio: AsyncIterator[AudioChunk], language: str | None = None
    ) -> AsyncIterator[Transcript]:
        """Yields partial transcripts; the last item is final."""
        ...


@runtime_checkable
class VoiceConversionEngine(Engine, Protocol):
    async def convert(self, audio: AudioChunk, target: VoiceRef) -> AudioChunk: ...


@runtime_checkable
class SeparationEngine(Engine, Protocol):
    async def separate(self, audio: AudioChunk) -> Mapping[str, AudioChunk]:
        """Returns stems, at least 'vocals' and 'background'."""
        ...


@runtime_checkable
class DiarizationEngine(Engine, Protocol):
    async def diarize(self, req: DiarizationRequest) -> list[SpeakerTurn]: ...


@runtime_checkable
class AudioEventEngine(Engine, Protocol):
    async def detect_events(
        self, audio: AudioChunk, settings: Mapping[str, Any] | None = None
    ) -> list[AudioEvent]: ...


@runtime_checkable
class DenoiseEngine(Engine, Protocol):
    """Removes background noise, keeping the voice. Returns audio at the engine's own rate."""

    async def denoise(
        self, audio: AudioChunk, settings: Mapping[str, Any] | None = None
    ) -> AudioChunk: ...


@runtime_checkable
class SpeakerEmbedEngine(Engine, Protocol):
    async def embed(self, audio: AudioChunk) -> list[float]: ...

# SPDX-License-Identifier: AGPL-3.0-or-later
# Round trip with fake engines: checks scoring, timing fields and the report shape
# without downloading models.
from typing import Any

import numpy as np
import pytest
from swar_engine_sdk import AudioChunk, Capability, Transcript
from swar_evals.roundtrip import run_roundtrip, to_markdown


class FakeTTS:
    async def synthesize(self, req: Any) -> AudioChunk:
        samples = np.zeros(24_000, dtype="<f4")  # one second at 24 kHz
        return AudioChunk(pcm=samples.tobytes(), sample_rate=24_000)


class FakeSTT:
    def __init__(self) -> None:
        self.rates: list[int] = []

    async def transcribe(self, req: Any) -> Transcript:
        self.rates.append(req.audio.sample_rate)
        return Transcript(text="the quick brown fox")


class FakeManager:
    def __init__(self) -> None:
        self.stt = FakeSTT()

    async def acquire(self, engine_id: str, capability: Capability) -> tuple[Any, None]:
        return (FakeTTS() if capability is Capability.TTS else self.stt), None


async def test_roundtrip_scores_and_resamples_for_stt() -> None:
    manager = FakeManager()
    report = await run_roundtrip(
        manager,  # type: ignore[arg-type]
        ["The quick brown fox.", "The quick red fox jumps."],
        tts_engine="tts",
        stt_engine="stt",
        voice="v",
    )
    assert manager.stt.rates == [16_000, 16_000]
    assert [i.wer for i in report.items] == [
        0.0,
        pytest.approx(0.4),
    ]  # red->brown, drop "jumps": 2 edits / 5 words
    summary = report.summary()
    assert summary["items"] == 2
    assert summary["wer"] == pytest.approx(0.2)
    assert summary["speaker_similarity"] is None
    assert all(i.audio_s == 1.0 and i.tts_rtf >= 0 for i in report.items)
    md = to_markdown(report)
    assert "| WER | 0.200 |" in md
    assert "The quick red fox jumps." in md


class FakeEmbedder:
    def __init__(self) -> None:
        self.rates: list[int] = []

    async def embed(self, audio: AudioChunk) -> list[float]:
        self.rates.append(audio.sample_rate)
        # Second and later calls drift a little from the first.
        return [1.0, 0.0] if len(self.rates) == 1 else [0.8, 0.6]


class EmbeddingManager(FakeManager):
    def __init__(self) -> None:
        super().__init__()
        self.embedder = FakeEmbedder()

    async def acquire(self, engine_id: str, capability: Capability) -> tuple[Any, None]:
        if capability is Capability.SPEAKER_EMBED:
            return self.embedder, None
        return await super().acquire(engine_id, capability)


async def test_speaker_similarity_to_first_sentence_without_reference() -> None:
    manager = EmbeddingManager()
    report = await run_roundtrip(
        manager,  # type: ignore[arg-type]
        ["One.", "Two.", "Three."],
        tts_engine="tts",
        stt_engine="stt",
        voice="v",
        speaker_engine="spk",
    )
    assert manager.embedder.rates == [16_000] * 3
    assert [i.speaker_similarity for i in report.items] == [None, 0.8, 0.8]
    assert report.summary()["speaker_similarity"] == pytest.approx(0.8)


async def test_speaker_similarity_to_reference() -> None:
    manager = EmbeddingManager()
    reference = AudioChunk(pcm=np.zeros(48_000, dtype="<f4").tobytes(), sample_rate=48_000)
    report = await run_roundtrip(
        manager,  # type: ignore[arg-type]
        ["One.", "Two."],
        tts_engine="tts",
        stt_engine="stt",
        voice="v",
        speaker_engine="spk",
        reference=reference,
    )
    assert manager.embedder.rates == [16_000] * 3
    assert [i.speaker_similarity for i in report.items] == [0.8, 0.8]

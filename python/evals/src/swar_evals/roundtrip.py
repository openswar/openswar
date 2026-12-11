# SPDX-License-Identifier: AGPL-3.0-or-later
"""TTS -> STT round trip: synthesize each sentence, transcribe it back and score.

Measures intelligibility of a TTS engine (judged by an STT engine, or the STT engine
judged by a reference TTS), plus latency and real-time factor for both. With a
speaker-embedding engine it also scores speaker similarity: against a reference clip
(cloning fidelity) or, without one, against the first sentence (voice consistency).
"""

from __future__ import annotations

import statistics
import time
from dataclasses import asdict, dataclass, field
from typing import Any

import numpy as np
from swar_engine_sdk import (
    AudioChunk,
    Capability,
    SynthesisRequest,
    TranscriptionRequest,
    VoiceRef,
)
from swar_worker.audio_io import resample
from swar_worker.engines import EngineManager

from .metrics import cer, cosine_similarity, wer

STT_RATE = 16_000


@dataclass(slots=True)
class ItemResult:
    text: str
    hypothesis: str
    wer: float
    cer: float
    audio_s: float
    tts_s: float
    stt_s: float
    tts_rtf: float
    stt_rtf: float
    speaker_similarity: float | None = None


@dataclass(slots=True)
class RoundTripReport:
    tts_engine: str
    stt_engine: str
    voice: str
    language: str | None
    items: list[ItemResult] = field(default_factory=list)

    def summary(self) -> dict[str, Any]:
        def mean(key: str) -> float | None:
            values = [getattr(i, key) for i in self.items if getattr(i, key) is not None]
            return round(statistics.fmean(values), 4) if values else None

        def p95(key: str) -> float | None:
            values = sorted(getattr(i, key) for i in self.items)
            return (
                round(values[min(len(values) - 1, int(0.95 * len(values)))], 4) if values else None
            )

        return {
            "items": len(self.items),
            "wer": mean("wer"),
            "cer": mean("cer"),
            "tts_rtf": mean("tts_rtf"),
            "stt_rtf": mean("stt_rtf"),
            "tts_latency_p95_s": p95("tts_s"),
            "stt_latency_p95_s": p95("stt_s"),
            "speaker_similarity": mean("speaker_similarity"),
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "tts_engine": self.tts_engine,
            "stt_engine": self.stt_engine,
            "voice": self.voice,
            "language": self.language,
            "summary": self.summary(),
            "items": [asdict(i) for i in self.items],
        }


def _pcm(chunk: AudioChunk) -> np.ndarray:
    return np.frombuffer(chunk.pcm, dtype="<f4")


def to_stt_rate(chunk: AudioChunk) -> AudioChunk:
    if chunk.sample_rate == STT_RATE:
        return chunk
    samples = resample(_pcm(chunk), chunk.sample_rate, STT_RATE)
    return AudioChunk(pcm=samples.astype("<f4").tobytes(), sample_rate=STT_RATE)


async def run_roundtrip(
    engines: EngineManager,
    sentences: list[str],
    *,
    tts_engine: str,
    stt_engine: str,
    voice: str,
    language: str | None = None,
    speaker_engine: str | None = None,
    reference: AudioChunk | None = None,
) -> RoundTripReport:
    tts, _ = await engines.acquire(tts_engine, Capability.TTS)
    stt, _ = await engines.acquire(stt_engine, Capability.STT)
    embedder = None
    ref_embedding: list[float] | None = None
    if speaker_engine:
        embedder, _ = await engines.acquire(speaker_engine, Capability.SPEAKER_EMBED)
        if reference is not None:
            ref_embedding = await embedder.embed(to_stt_rate(reference))

    report = RoundTripReport(tts_engine, stt_engine, voice, language)
    for text in sentences:
        t0 = time.perf_counter()
        audio: AudioChunk = await tts.synthesize(
            SynthesisRequest(text=text, voice=VoiceRef(preset_id=voice), language=language)
        )
        tts_s = time.perf_counter() - t0
        chunk = to_stt_rate(audio)
        t1 = time.perf_counter()
        transcript = await stt.transcribe(
            TranscriptionRequest(audio=chunk, language=(language or "")[:2] or None)
        )
        stt_s = time.perf_counter() - t1
        similarity = None
        if embedder is not None:
            # Speaker embedders take 16 kHz audio, like the STT engines.
            embedding = await embedder.embed(chunk)
            if ref_embedding is None:
                ref_embedding = embedding  # no reference: consistency with sentence one
            else:
                similarity = cosine_similarity(ref_embedding, embedding)
        dur = max(audio.duration_s, 1e-6)
        report.items.append(
            ItemResult(
                text=text,
                hypothesis=transcript.text.strip(),
                wer=round(wer(text, transcript.text), 4),
                cer=round(cer(text, transcript.text), 4),
                audio_s=round(audio.duration_s, 3),
                tts_s=round(tts_s, 4),
                stt_s=round(stt_s, 4),
                tts_rtf=round(tts_s / dur, 4),
                stt_rtf=round(stt_s / dur, 4),
                speaker_similarity=None if similarity is None else round(similarity, 4),
            )
        )
    return report


def _fmt(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.3f}"


def to_markdown(report: RoundTripReport) -> str:
    s = report.summary()
    lines = [
        f"## Round trip: {report.tts_engine} → {report.stt_engine} (voice `{report.voice}`)",
        "",
        "| metric | value |",
        "|---|---|",
        f"| items | {s['items']} |",
        f"| WER | {_fmt(s['wer'])} |",
        f"| CER | {_fmt(s['cer'])} |",
        f"| TTS real-time factor | {_fmt(s['tts_rtf'])} |",
        f"| STT real-time factor | {_fmt(s['stt_rtf'])} |",
        f"| TTS latency p95 (s) | {_fmt(s['tts_latency_p95_s'])} |",
        f"| STT latency p95 (s) | {_fmt(s['stt_latency_p95_s'])} |",
        f"| Speaker similarity | {_fmt(s['speaker_similarity'])} |",
        "",
        "<details><summary>Worst items</summary>",
        "",
        "| WER | reference | hypothesis |",
        "|---|---|---|",
    ]
    for item in sorted(report.items, key=lambda i: i.wer, reverse=True)[:5]:
        lines.append(f"| {item.wer:.2f} | {item.text} | {item.hypothesis} |")
    lines += ["", "</details>", ""]
    return "\n".join(lines)

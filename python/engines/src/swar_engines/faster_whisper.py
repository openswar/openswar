# SPDX-License-Identifier: Apache-2.0
"""Whisper speech-to-text via faster-whisper (CTranslate2)."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import TYPE_CHECKING, Any

from swar_engine_sdk import (
    EngineManifest,
    Transcript,
    TranscriptionRequest,
    WordTiming,
)

from ._audio import to_array

if TYPE_CHECKING:
    from faster_whisper import WhisperModel

WHISPER_SAMPLE_RATE = 16_000
DEFAULT_MODEL = "large-v3-turbo"


def cpu_threads() -> int:
    """CTranslate2 uses 4 threads unless told otherwise; use the machine's cores (max 16)."""
    configured = os.environ.get("SWAR_FASTER_WHISPER_CPU_THREADS", "")
    if configured.isdigit() and int(configured) > 0:
        return int(configured)
    return max(1, min(os.cpu_count() or 4, 16))


def model_for(engine_id: str) -> str:
    """``faster-whisper-medium`` → ``medium``; ``SWAR_FASTER_WHISPER_MODEL`` overrides it."""
    override = os.environ.get("SWAR_FASTER_WHISPER_MODEL", "").strip()
    if override:
        return override
    prefix = "faster-whisper-"
    return engine_id[len(prefix) :] if engine_id.startswith(prefix) else DEFAULT_MODEL


class FasterWhisperEngine:
    """The Whisper model comes from the engine id (``faster-whisper-<model>``);
    ``SWAR_FASTER_WHISPER_MODEL`` overrides it (e.g. ``tiny`` in tests) and
    ``SWAR_FASTER_WHISPER_CPU_THREADS`` sets the CPU threads used on CPU."""

    def __init__(self, manifest: EngineManifest, cache_dir: Path) -> None:
        self.manifest = manifest
        self._cache_dir = cache_dir
        self._model_ref = model_for(manifest.id)
        self._model: WhisperModel | None = None

    async def load(self) -> None:
        if self._model is not None:
            return
        from faster_whisper import WhisperModel

        self._model = await asyncio.to_thread(
            WhisperModel,
            self._model_ref,
            device="auto",
            compute_type="int8",
            cpu_threads=cpu_threads(),
            download_root=str(self._cache_dir / self.manifest.id),
        )

    async def unload(self) -> None:
        self._model = None

    async def transcribe(self, req: TranscriptionRequest) -> Transcript:
        if self._model is None:
            raise RuntimeError("engine not loaded")
        if req.audio.sample_rate != WHISPER_SAMPLE_RATE:
            raise ValueError("faster-whisper expects 16 kHz audio; resample before calling")
        model = self._model
        settings: dict[str, Any] = dict(req.settings)
        word_timestamps = bool(settings.get("word_timestamps", True))

        def run() -> Transcript:
            segments, info = model.transcribe(
                to_array(req.audio),
                language=req.language or None,
                beam_size=int(settings.get("beam_size", 5)),
                vad_filter=bool(settings.get("vad_filter", True)),
                word_timestamps=word_timestamps,
                hotwords=" ".join(req.hotwords) or None,
                initial_prompt=req.prompt or None,
                task=req.task,
            )
            texts: list[str] = []
            words: list[WordTiming] = []
            for seg in segments:
                texts.append(seg.text)
                for w in seg.words or []:
                    words.append(
                        WordTiming(
                            word=w.word.strip(),
                            start_s=float(w.start),
                            end_s=float(w.end),
                            confidence=float(w.probability),
                        )
                    )
            return Transcript(text="".join(texts).strip(), language=info.language, words=words)

        return await asyncio.to_thread(run)

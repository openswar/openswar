# SPDX-License-Identifier: Apache-2.0
"""Voice isolation (speech enhancement) via sherpa-onnx with DPDFNet.

DPDFNet2 48 kHz HR removes background noise from full-band audio and keeps the voice.
Input at any rate is resampled by sherpa-onnx; output is 48 kHz. Long recordings are
processed in overlapping chunks joined with a short crossfade, so memory stays bounded.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from swar_engine_sdk import AudioChunk, EngineManifest, ensure_artifacts

from ._audio import Float32Array, to_array, to_chunk

if TYPE_CHECKING:
    import sherpa_onnx

MODEL = "dpdfnet2_48khz_hr.onnx"
OUTPUT_RATE = 48_000
CHUNK_S = 30.0
OVERLAP_S = 0.5
MAX_LIMIT_DB = 60.0


def windows(n: int, size: int, overlap: int) -> Iterator[tuple[int, int]]:
    """[start, end) ranges of at most `size` samples, each overlapping the previous one."""
    if n <= size:
        yield 0, n
        return
    step = size - overlap
    start = 0
    while True:
        end = min(n, start + size)
        yield start, end
        if end == n:
            return
        start += step


def stitch(parts: list[Float32Array], overlap: int) -> Float32Array:
    """Joins chunks that share `overlap` samples, crossfading linearly across each seam."""
    if not parts:
        return np.zeros(0, dtype=np.float32)
    out = parts[0].astype(np.float32, copy=True)
    for part in parts[1:]:
        n = min(overlap, len(out), len(part))
        if n:
            fade = np.linspace(0.0, 1.0, n, dtype=np.float32)
            out[-n:] = out[-n:] * (1 - fade) + part[:n] * fade
        out = np.concatenate([out, part[n:]])
    return out


def limit_of(settings: Mapping[str, Any] | None) -> float:
    value = float((settings or {}).get("attenuation_limit_db", 0) or 0)
    if not 0 <= value <= MAX_LIMIT_DB:
        raise ValueError(f"attenuation_limit_db must be from 0 to {MAX_LIMIT_DB:g}")
    return value


class SherpaDenoiseEngine:
    def __init__(self, manifest: EngineManifest, cache_dir: Path) -> None:
        self.manifest = manifest
        self._cache_dir = cache_dir
        self._model: Path | None = None
        # One denoiser per attenuation limit (the limit is fixed when it is built).
        self._denoisers: dict[float, sherpa_onnx.OfflineSpeechDenoiser] = {}
        self._lock = threading.Lock()

    async def load(self) -> None:
        if self._model is not None:
            return
        engine_dir = await asyncio.to_thread(ensure_artifacts, self.manifest, self._cache_dir)
        self._model = engine_dir / MODEL
        await asyncio.to_thread(self._denoiser, 0.0)

    def _denoiser(self, limit: float) -> sherpa_onnx.OfflineSpeechDenoiser:
        import os

        import sherpa_onnx as so

        with self._lock:
            found = self._denoisers.get(limit)
            if found is not None:
                return found
            if self._model is None:
                raise RuntimeError("engine not loaded")
            model = so.OfflineSpeechDenoiserDpdfNetModelConfig(model=str(self._model))
            model.attenuation_limit_db = limit
            built = so.OfflineSpeechDenoiser(
                so.OfflineSpeechDenoiserConfig(
                    model=so.OfflineSpeechDenoiserModelConfig(
                        dpdfnet=model, num_threads=max(1, min(os.cpu_count() or 4, 4))
                    )
                )
            )
            self._denoisers[limit] = built
            return built

    async def unload(self) -> None:
        self._denoisers.clear()
        self._model = None

    async def denoise(
        self, audio: AudioChunk, settings: Mapping[str, Any] | None = None
    ) -> AudioChunk:
        if self._model is None:
            raise RuntimeError("engine not loaded")
        limit = limit_of(settings)
        samples = to_array(audio)
        rate = audio.sample_rate

        def run() -> Float32Array:
            denoiser = self._denoiser(limit)
            if len(samples) == 0:
                return np.zeros(0, dtype=np.float32)
            size, overlap = int(CHUNK_S * rate), int(OVERLAP_S * rate)
            parts = [
                np.asarray(denoiser(samples[a:b], rate).samples, dtype=np.float32)
                for a, b in windows(len(samples), size, overlap)
            ]
            return stitch(parts, round(overlap * OUTPUT_RATE / rate))

        return to_chunk(await asyncio.to_thread(run), OUTPUT_RATE)

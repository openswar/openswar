# SPDX-License-Identifier: Apache-2.0
"""Speaker diarization and speaker embeddings via sherpa-onnx (CPU, no PyTorch).

Segmentation: pyannote segmentation-3.0 (local speaker activity in sliding windows).
Embeddings: 3D-Speaker CAM++ trained on VoxCeleb; windows are clustered into speakers.
"""

from __future__ import annotations

import asyncio
import tarfile
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from swar_engine_sdk import (
    AudioChunk,
    DiarizationRequest,
    EngineManifest,
    SpeakerTurn,
    ensure_artifacts,
)

from ._audio import to_array

if TYPE_CHECKING:
    import sherpa_onnx

SAMPLE_RATE = 16_000
SEGMENTATION_ARCHIVE = "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
SEGMENTATION_MODEL = "sherpa-onnx-pyannote-segmentation-3-0/model.onnx"
EMBEDDING_MODEL = "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx"
# Clustering distance threshold when the speaker count is unknown. sherpa-onnx's examples
# use 0.5, which over-splits real meetings; 0.7 found the right count in our checks.
DEFAULT_THRESHOLD = 0.7


def extract_segmentation(engine_dir: Path) -> Path:
    """Unpacks the segmentation model from its release archive (once)."""
    model = engine_dir / SEGMENTATION_MODEL
    if not model.is_file():
        with tarfile.open(engine_dir / SEGMENTATION_ARCHIVE, "r:bz2") as tar:
            member = tar.getmember(SEGMENTATION_MODEL)
            tar.extractall(engine_dir, members=[member], filter="data")
    return model


def threads() -> int:
    import os

    return max(1, min(os.cpu_count() or 4, 8))


class SherpaDiarizationEngine:
    def __init__(self, manifest: EngineManifest, cache_dir: Path) -> None:
        self.manifest = manifest
        self._cache_dir = cache_dir
        self._segmentation: Path | None = None
        self._embedding: Path | None = None
        self._extractor: sherpa_onnx.SpeakerEmbeddingExtractor | None = None
        # Diarizers are cheap to build but fixed to one cluster setting; keep a few.
        self._diarizers: dict[tuple[int, float], sherpa_onnx.OfflineSpeakerDiarization] = {}

    async def load(self) -> None:
        if self._segmentation is not None:
            return
        engine_dir = await asyncio.to_thread(ensure_artifacts, self.manifest, self._cache_dir)
        self._segmentation = await asyncio.to_thread(extract_segmentation, engine_dir)
        self._embedding = engine_dir / EMBEDDING_MODEL

    async def unload(self) -> None:
        self._segmentation = self._embedding = self._extractor = None
        self._diarizers.clear()

    def _diarizer(
        self, num_speakers: int, threshold: float
    ) -> sherpa_onnx.OfflineSpeakerDiarization:
        import sherpa_onnx as so

        key = (num_speakers, threshold)
        if key not in self._diarizers:
            if self._segmentation is None or self._embedding is None:
                raise RuntimeError("engine not loaded")
            config = so.OfflineSpeakerDiarizationConfig(
                segmentation=so.OfflineSpeakerSegmentationModelConfig(
                    pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(
                        model=str(self._segmentation)
                    ),
                    num_threads=threads(),
                ),
                embedding=so.SpeakerEmbeddingExtractorConfig(
                    model=str(self._embedding), num_threads=threads()
                ),
                clustering=so.FastClusteringConfig(num_clusters=num_speakers, threshold=threshold),
                min_duration_on=0.3,
                min_duration_off=0.5,
            )
            if not config.validate():
                raise RuntimeError("invalid diarization configuration")
            if len(self._diarizers) >= 8:
                self._diarizers.pop(next(iter(self._diarizers)))
            self._diarizers[key] = so.OfflineSpeakerDiarization(config)
        return self._diarizers[key]

    async def diarize(self, req: DiarizationRequest) -> list[SpeakerTurn]:
        if req.audio.sample_rate != SAMPLE_RATE:
            raise ValueError("diarization expects 16 kHz audio; resample before calling")
        settings: dict[str, Any] = dict(req.settings)
        threshold = float(settings.get("threshold", DEFAULT_THRESHOLD))
        diarizer = self._diarizer(req.num_speakers or -1, threshold)
        samples = to_array(req.audio)

        def run() -> list[SpeakerTurn]:
            result = diarizer.process(samples).sort_by_start_time()
            return renumber(
                [SpeakerTurn(float(s.start), float(s.end), int(s.speaker)) for s in result]
            )

        return await asyncio.to_thread(run)

    async def embed(self, audio: AudioChunk) -> list[float]:
        """A speaker embedding (unit length) for the whole clip."""
        import sherpa_onnx as so

        if audio.sample_rate != SAMPLE_RATE:
            raise ValueError("speaker embeddings expect 16 kHz audio; resample before calling")
        if self._embedding is None:
            raise RuntimeError("engine not loaded")
        if self._extractor is None:
            self._extractor = so.SpeakerEmbeddingExtractor(
                so.SpeakerEmbeddingExtractorConfig(
                    model=str(self._embedding), num_threads=threads()
                )
            )
        extractor = self._extractor
        samples = to_array(audio)

        def run() -> list[float]:
            stream = extractor.create_stream()
            stream.accept_waveform(SAMPLE_RATE, samples)
            stream.input_finished()
            vector = np.asarray(extractor.compute(stream), dtype=np.float32)
            norm = float(np.linalg.norm(vector)) or 1.0
            return [float(x) for x in vector / norm]

        return await asyncio.to_thread(run)


def renumber(turns: list[SpeakerTurn]) -> list[SpeakerTurn]:
    """Numbers speakers in order of first appearance, so the first voice is speaker 0."""
    order: dict[int, int] = {}
    for t in turns:
        order.setdefault(t.speaker, len(order))
    return [SpeakerTurn(t.start_s, t.end_s, order[t.speaker]) for t in turns]

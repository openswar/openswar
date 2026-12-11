# SPDX-License-Identifier: Apache-2.0
"""Conversions between numpy arrays and the SDK's float32 PCM ``AudioChunk``."""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
from swar_engine_sdk import AudioChunk, WordTiming

Float32Array = npt.NDArray[np.float32]


def to_chunk(
    samples: npt.ArrayLike, sample_rate: int, words: tuple[WordTiming, ...] = ()
) -> AudioChunk:
    arr = np.asarray(samples, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=-1, dtype=np.float32)
    return AudioChunk(
        pcm=arr.astype("<f4", copy=False).tobytes(), sample_rate=sample_rate, words=words
    )


def to_array(chunk: AudioChunk) -> Float32Array:
    return np.frombuffer(chunk.pcm, dtype="<f4").astype(np.float32, copy=False)

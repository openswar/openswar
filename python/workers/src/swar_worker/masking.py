# SPDX-License-Identifier: AGPL-3.0-or-later
"""Masks stretches of audio with a beep or silence, e.g. to redact spoken phone numbers."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Literal

import numpy as np

from .audio_io import Float32Array

BEEP_HZ = 1000.0
BEEP_LEVEL = 0.25  # about -12 dBFS: clearly audible, not painful
FADE_S = 0.01
PAD_S = 0.05  # word timings are approximate; cover a little either side


def merge_spans(
    spans: Iterable[tuple[float, float]], duration: float, pad: float = PAD_S
) -> list[tuple[float, float]]:
    """Pads, clamps to the audio, drops empty spans and merges overlaps."""
    out: list[tuple[float, float]] = []
    for start, end in sorted((max(0.0, s - pad), min(duration, e + pad)) for s, e in spans):
        if end <= start:
            continue
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def mask(
    samples: Float32Array,
    sample_rate: int,
    spans: Iterable[tuple[float, float]],
    mode: Literal["beep", "silence"] = "beep",
) -> Float32Array:
    out = samples.copy()
    duration = len(samples) / sample_rate
    fade = max(1, int(FADE_S * sample_rate))
    for start, end in merge_spans(spans, duration):
        a, b = int(start * sample_rate), int(end * sample_rate)
        n = b - a
        if n <= 0:
            continue
        if mode == "beep":
            t = np.arange(n, dtype=np.float32) / sample_rate
            fill = (BEEP_LEVEL * np.sin(2 * np.pi * BEEP_HZ * t)).astype(np.float32)
        else:
            fill = np.zeros(n, dtype=np.float32)
        # Short ramps avoid clicks where the original audio meets the mask.
        k = min(fade, n // 2)
        if k:
            ramp = np.linspace(0.0, 1.0, k, dtype=np.float32)
            fill[:k] *= ramp
            fill[n - k :] *= ramp[::-1]
            out[a : a + k] *= ramp[::-1]
            out[b - k : b] *= ramp
            out[a + k : b - k] = fill[k : n - k]
            out[a : a + k] += fill[:k]
            out[b - k : b] += fill[n - k :]
        else:
            out[a:b] = fill
    return out

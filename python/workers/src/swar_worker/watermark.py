# SPDX-License-Identifier: AGPL-3.0-or-later
"""AudioSeal watermarking of generated speech, and detection of it (B4.5).

Meta's AudioSeal (MIT code and weights) adds an imperceptible 16-bit message to audio and
finds it again, even after compression and mild editing. The two networks run as ONNX
(`tools/export_audioseal.py` makes the files), each on a fixed 5 second window of 16 kHz
mono audio; longer audio is processed in overlapping windows whose watermark signals are
cross-faded, and the watermark is added to the audio at its own sample rate.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import onnxruntime as ort

from .audio_io import resample

Float32Array = npt.NDArray[np.float32]
log = logging.getLogger("swar.worker.watermark")

RATE = 16_000
WINDOW = 5 * RATE
OVERLAP = RATE // 10  # 0.1 s cross-fade between generator windows
NBITS = 16
DETECTED_AT = 0.5  # share of the audio carrying the mark above which we call it watermarked
DEFAULT_MESSAGE = 0x5357  # "SW"


@dataclass(frozen=True)
class Detection:
    """`probability`: share of the audio carrying a watermark (0..1). `message`: the 16 bits
    decoded from it, meaningful only when a watermark was found."""

    probability: float
    message: int
    duration_s: float

    @property
    def detected(self) -> bool:
        return self.probability >= DETECTED_AT


def message_bits(message: int) -> npt.NDArray[np.int64]:
    return np.array([[(message >> (NBITS - 1 - i)) & 1 for i in range(NBITS)]], dtype=np.int64)


def bits_message(bits: npt.NDArray[Any]) -> int:
    return sum(int(b) << (NBITS - 1 - i) for i, b in enumerate(bits.reshape(-1)[:NBITS]))


class Watermarker:
    def __init__(self, directory: Path, message: int = DEFAULT_MESSAGE) -> None:
        if not 0 <= message < 1 << NBITS:
            raise ValueError("watermark message must fit in 16 bits")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        providers = ["CPUExecutionProvider"]
        self._generator = ort.InferenceSession(
            str(directory / "generator.onnx"), opts, providers=providers
        )
        self._detector = ort.InferenceSession(
            str(directory / "detector.onnx"), opts, providers=providers
        )
        self.message = message
        self._bits = message_bits(message)

    @staticmethod
    def available(directory: Path) -> bool:
        return (directory / "generator.onnx").is_file() and (directory / "detector.onnx").is_file()

    # -- embedding ---------------------------------------------------------------------

    def _residual(self, x: Float32Array) -> Float32Array:
        """The watermark signal for 16 kHz audio of any length."""
        n = len(x)
        acc = np.zeros(n, dtype=np.float32)
        step = WINDOW - OVERLAP
        start = 0
        while True:
            chunk = x[start : start + WINDOW]
            valid = len(chunk)
            if valid < WINDOW:
                chunk = np.pad(chunk, (0, WINDOW - valid))
            out = self._generator.run(
                None, {"wav": chunk.reshape(1, 1, WINDOW), "message": self._bits}
            )[0]
            piece = out.reshape(-1)[:valid].astype(np.float32)
            weight = np.ones(valid, dtype=np.float32)
            last = start + WINDOW >= n
            if start > 0:
                ramp = min(OVERLAP, valid)
                weight[:ramp] = np.linspace(0.0, 1.0, ramp, endpoint=False, dtype=np.float32)
            if not last:
                weight[-OVERLAP:] = np.linspace(1.0, 0.0, OVERLAP, endpoint=False, dtype=np.float32)
            acc[start : start + valid] += piece * weight
            if last:
                return acc
            start += step

    def embed(self, samples: Float32Array, rate: int) -> Float32Array:
        """`samples` with the watermark added, at the same sample rate and length."""
        if len(samples) == 0:
            return samples
        samples = np.ascontiguousarray(samples, dtype=np.float32)
        x = samples if rate == RATE else resample(samples, rate, RATE)
        mark = self._residual(np.ascontiguousarray(x, dtype=np.float32))
        if rate != RATE:
            mark = resample(mark, RATE, rate)
        if len(mark) < len(samples):
            mark = np.pad(mark, (0, len(samples) - len(mark)))
        out = samples + mark[: len(samples)]
        clipped: Float32Array = np.clip(out, -1.0, 1.0).astype(np.float32)
        return clipped

    # -- detection ---------------------------------------------------------------------

    def detect(self, samples: Float32Array, rate: int) -> Detection:
        """How much of `samples` carries a watermark, and the message in it."""
        duration = len(samples) / rate if rate else 0.0
        samples = np.ascontiguousarray(samples, dtype=np.float32)
        x = samples if rate == RATE else resample(samples, rate, RATE)
        n = len(x)
        if n < RATE // 4:  # under a quarter second there is too little to judge
            return Detection(0.0, 0, duration)
        found = 0.0
        counted = 0
        bits = np.zeros(NBITS, dtype=np.float64)
        for start in range(0, n, WINDOW):
            chunk = np.ascontiguousarray(x[start : start + WINDOW], dtype=np.float32)
            valid = len(chunk)
            if valid < RATE // 4 and start > 0:
                break  # a sliver at the end adds noise, not information
            if valid < WINDOW:  # fill the window by repeating the audio
                chunk = np.tile(chunk, WINDOW // valid + 1)[:WINDOW]
            result, message = self._detector.run(None, {"wav": chunk.reshape(1, 1, WINDOW)})
            found += float((result[0, 1, :valid] > 0.5).mean()) * valid
            bits += message.reshape(-1).astype(np.float64) * valid
            counted += valid
        # Each window counts in proportion to the audio it held.
        return Detection(found / counted, bits_message(bits / counted > 0.5), duration)


def load(directory: Path, mode: str, message: int = DEFAULT_MESSAGE) -> Watermarker | None:
    """`mode`: "auto" (use the models when present), "on" (they must be) or "off"."""
    if mode == "off":
        return None
    if not Watermarker.available(directory):
        if mode == "on":
            raise RuntimeError(
                f"SWAR_WATERMARK=on but no AudioSeal models in {directory}; "
                "run `uv run tools/export_audioseal.py --out <dir>`"
            )
        log.warning(
            "AudioSeal models not found in %s: generated audio is NOT watermarked", directory
        )
        return None
    return Watermarker(directory, message)

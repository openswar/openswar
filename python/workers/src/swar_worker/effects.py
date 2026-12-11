# SPDX-License-Identifier: AGPL-3.0-or-later
"""Post-synthesis effects: character filters, room/hall reverb, distance and noise beds.

Filters run as FFmpeg filter graphs (through PyAV); reverb is FFT convolution with a
synthetic impulse response; noise beds are generated, so no assets ship with the worker.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from fractions import Fraction
from typing import Any

import av
import numpy as np
import numpy.typing as npt

from .engines import InvalidSettings

Float32Array = npt.NDArray[np.float32]

# name → FFmpeg filter chain, plus soft-clip drive (1 = none)
FILTERS: dict[str, tuple[str, float]] = {
    "telephone": (
        "highpass=f=300:p=2,highpass=f=300:p=2,lowpass=f=3400:p=2,lowpass=f=3400:p=2",
        2.0,
    ),
    "radio": ("highpass=f=400:p=2,lowpass=f=5000:p=2,equalizer=f=1800:t=q:w=1:g=6", 2.5),
    "muffled": ("lowpass=f=700:p=2,lowpass=f=700:p=2", 1.0),
    "megaphone": ("highpass=f=600:p=2,lowpass=f=4000:p=2,equalizer=f=2000:t=q:w=1.4:g=10", 5.0),
}
# name → (RT60 seconds, pre-delay seconds, wet mix)
SPACES: dict[str, tuple[float, float, float]] = {
    "room": (0.45, 0.008, 0.18),
    "hall": (1.8, 0.025, 0.28),
    "cathedral": (4.0, 0.045, 0.35),
}
NOISES = ("white", "pink", "brown", "hum")
MAX_TAIL_S = 4.0


@dataclass(frozen=True)
class Effects:
    filter: str | None = None
    space: str | None = None
    distance: float = 0.0  # 0 = close to the mic, 1 = across the room
    noise: str | None = None
    noise_level_db: float = -35.0  # noise RMS relative to full scale

    @property
    def empty(self) -> bool:
        return not (self.filter or self.space or self.distance or self.noise)


def parse_effects(raw: str) -> Effects:
    """Validates ``effects_json`` from the request; raises InvalidSettings."""
    if not raw:
        return Effects()
    try:
        data: Any = json.loads(raw)
    except ValueError as exc:
        raise InvalidSettings("effects must be a JSON object") from exc
    if not isinstance(data, dict):
        raise InvalidSettings("effects must be a JSON object")
    unknown = set(data) - {"filter", "space", "distance", "noise", "noise_level_db"}
    if unknown:
        raise InvalidSettings(f"unknown effects: {', '.join(sorted(unknown))}")

    def choice(key: str, options: tuple[str, ...] | dict[str, Any]) -> str | None:
        value = data.get(key)
        if value in (None, "none"):
            return None
        if value not in options:
            raise InvalidSettings(f"effects.{key} must be one of: none, {', '.join(options)}")
        return str(value)

    def number(key: str, low: float, high: float, default: float) -> float:
        value = data.get(key, default)
        if (
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not low <= value <= high
        ):
            raise InvalidSettings(f"effects.{key} must be a number from {low} to {high}")
        return float(value)

    return Effects(
        filter=choice("filter", FILTERS),
        space=choice("space", SPACES),
        distance=number("distance", 0, 1, 0.0),
        noise=choice("noise", NOISES),
        noise_level_db=number("noise_level_db", -60, -10, -35.0),
    )


def _ffmpeg(samples: Float32Array, rate: int, chain: str) -> Float32Array:
    graph = av.filter.Graph()
    node = graph.add_abuffer(format="flt", sample_rate=rate, layout="mono")
    source = node
    for part in chain.split(","):
        name, _, args = part.partition("=")
        nxt = graph.add(name, args)
        node.link_to(nxt)
        node = nxt
    sink = graph.add("abuffersink")
    node.link_to(sink)
    graph.configure()
    frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="flt", layout="mono")
    frame.sample_rate = rate
    frame.pts = 0
    frame.time_base = Fraction(1, rate)
    source.push(frame)
    source.push(None)
    out: list[Float32Array] = []
    while True:
        try:
            out.append(sink.pull().to_ndarray().reshape(-1).astype(np.float32))
        except (EOFError, av.error.EOFError, BlockingIOError):
            break
    return np.concatenate(out) if out else np.zeros(0, np.float32)


def _impulse(rate: int, rt60: float, predelay: float, seed: int) -> Float32Array:
    """Exponentially decaying noise, darker as it decays; a cheap but smooth late reverb."""
    rng = np.random.default_rng(seed)
    n = int(rate * min(rt60, MAX_TAIL_S))
    t = np.arange(n) / rate
    raw = rng.standard_normal(n) * np.exp(-6.91 * t / rt60)  # -60 dB at rt60
    tail = _ffmpeg(raw.astype(np.float32), rate, "lowpass=f=6000:p=1")
    ir = np.concatenate([np.zeros(int(rate * predelay), np.float32), tail])
    out: Float32Array = (ir / (np.sqrt(np.sum(ir**2)) + 1e-9)).astype(np.float32)
    return out


def _convolve(x: Float32Array, ir: Float32Array) -> Float32Array:
    n = len(x) + len(ir) - 1
    size = 1 << (n - 1).bit_length()
    y = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:n]
    return y.astype(np.float32)


def _noise(kind: str, n: int, rate: int, seed: int) -> Float32Array:
    if kind == "hum":
        t = np.arange(n) / rate
        wave = sum(np.sin(2 * np.pi * 50 * k * t) / k for k in (1, 2, 3, 5))
        out = np.asarray(wave, dtype=np.float64)
    else:
        rng = np.random.default_rng(seed)
        spectrum = np.fft.rfft(rng.standard_normal(n))
        freqs = np.fft.rfftfreq(n, 1 / rate)
        freqs[0] = freqs[1] if len(freqs) > 1 else 1.0
        if kind == "pink":
            spectrum /= np.sqrt(freqs)
        elif kind == "brown":
            spectrum /= freqs
        out = np.fft.irfft(spectrum, n)
    rms = np.sqrt(np.mean(out**2)) + 1e-12
    result: Float32Array = (out / rms).astype(np.float32)
    return result


def apply_effects(samples: Float32Array, rate: int, fx: Effects) -> Float32Array:
    """Filter → distance → space → noise, then peak-limit to avoid clipping."""
    if fx.empty or len(samples) == 0:
        return samples
    x = samples.astype(np.float32)
    if fx.filter:
        chain, drive = FILTERS[fx.filter]
        x = _ffmpeg(x, rate, chain)
        if drive > 1:
            x = (np.tanh(x * drive) / np.tanh(drive)).astype(np.float32)
    rt60, predelay, wet = SPACES.get(fx.space or "", (0.0, 0.0, 0.0))
    if fx.distance:
        cutoff = max(rate / 2 - 1, 1) if fx.distance < 0.05 else 16000 - 12500 * fx.distance
        x = _ffmpeg(x, rate, f"lowpass=f={min(cutoff, rate / 2 - 1):.0f}:p=1")
        x = (x / (1 + 2.5 * fx.distance)).astype(np.float32)
        if not fx.space:
            rt60, predelay, wet = SPACES["room"]
            wet = 0.0
        wet = min(0.6, wet + 0.3 * fx.distance)
    if wet:
        dry_rms = np.sqrt(np.mean(x**2)) + 1e-12
        reverb = _convolve(x, _impulse(rate, rt60, predelay, seed=len(x)))
        reverb *= dry_rms / (np.sqrt(np.mean(reverb[: len(x)] ** 2)) + 1e-12)
        padded = np.concatenate([x, np.zeros(len(reverb) - len(x), np.float32)])
        x = ((1 - wet) * padded + wet * reverb).astype(np.float32)
        # Drop the inaudible end of the tail (never the original audio).
        loud = np.flatnonzero(np.abs(x[len(samples) :]) > 1e-3)
        x = x[: len(samples) + (int(loud[-1]) + 1 if len(loud) else 0)]
    if fx.noise:
        x = x + _noise(fx.noise, len(x), rate, seed=len(x)) * np.float32(
            10 ** (fx.noise_level_db / 20)
        )
    peak = float(np.max(np.abs(x))) if len(x) else 0.0
    if peak > 0.98:
        x = x * np.float32(0.98 / peak)
    return x.astype(np.float32)

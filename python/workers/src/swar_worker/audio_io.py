# SPDX-License-Identifier: AGPL-3.0-or-later
"""Encode synthesized audio into delivery formats and decode uploads for STT."""

from __future__ import annotations

import io
import os
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

import av
import numpy as np
import numpy.typing as npt
import soundfile as sf

Float32Array = npt.NDArray[np.float32]


class Format(StrEnum):
    WAV = "wav"
    PCM = "pcm"  # raw little-endian signed 16-bit
    MP3 = "mp3"
    FLAC = "flac"
    OPUS = "opus"
    AAC = "aac"  # ADTS
    M4A = "m4a"  # AAC in MP4
    ULAW = "ulaw"  # raw G.711 mu-law, 8 kHz


MIME = {
    Format.WAV: "audio/wav",
    Format.PCM: "audio/L16",
    Format.MP3: "audio/mpeg",
    Format.FLAC: "audio/flac",
    Format.OPUS: "audio/ogg; codecs=opus",
    Format.AAC: "audio/aac",
    Format.M4A: "audio/mp4",
    Format.ULAW: "audio/basic",
}

# Opus only supports these rates natively.
_OPUS_RATES = (8_000, 12_000, 16_000, 24_000, 48_000)
# FFmpeg's native AAC encoder sample rates.
_AAC_RATES = (8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000)
ULAW_RATE = 8_000


class AudioDecodeError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Encoded:
    data: bytes
    mime_type: str


def to_pcm16(samples: Float32Array) -> bytes:
    clipped = np.clip(samples, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def encode(samples: Float32Array, sample_rate: int, fmt: Format) -> Encoded:
    if fmt is Format.PCM:
        return Encoded(to_pcm16(samples), f"{MIME[fmt]}; rate={sample_rate}")
    if fmt is Format.OPUS and sample_rate not in _OPUS_RATES:
        samples, sample_rate = resample(samples, sample_rate, 48_000), 48_000
    if fmt in (Format.AAC, Format.M4A):
        if sample_rate not in _AAC_RATES:
            samples, sample_rate = resample(samples, sample_rate, 48_000), 48_000
        return Encoded(_encode_aac(samples, sample_rate, fmt), MIME[fmt])
    if fmt is Format.ULAW:
        samples = resample(samples, sample_rate, ULAW_RATE)
        raw = io.BytesIO()
        sf.write(raw, samples, ULAW_RATE, format="RAW", subtype="ULAW")
        return Encoded(raw.getvalue(), f"{MIME[fmt]}; rate={ULAW_RATE}")
    buf = io.BytesIO()
    if fmt is Format.WAV:
        sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    elif fmt is Format.FLAC:
        sf.write(buf, samples, sample_rate, format="FLAC", subtype="PCM_16")
    elif fmt is Format.MP3:
        sf.write(buf, samples, sample_rate, format="MP3", subtype="MPEG_LAYER_III")
    elif fmt is Format.OPUS:
        sf.write(buf, samples, sample_rate, format="OGG", subtype="OPUS")
    return Encoded(buf.getvalue(), MIME[fmt])


def _encode_aac(samples: Float32Array, sample_rate: int, fmt: Format) -> bytes:
    """AAC-LC via FFmpeg's native encoder: ADTS for streaming, MP4 (faststart) for files."""
    if fmt is Format.AAC:
        buf = io.BytesIO()
        _mux_aac(buf, "adts", {}, samples, sample_rate)
        return buf.getvalue()
    # faststart rewrites the file to put the index first, which needs a real file.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "out.m4a"
        _mux_aac(str(path), "ipod", {"movflags": "faststart"}, samples, sample_rate)
        return path.read_bytes()


def _mux_aac(
    target: io.BytesIO | str,
    container_format: str,
    options: dict[str, str],
    samples: Float32Array,
    sample_rate: int,
) -> None:
    with av.open(target, mode="w", format=container_format, options=options) as out:
        stream = out.add_stream("aac", rate=sample_rate)
        stream.layout = "mono"
        stream.bit_rate = 96_000
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="flt", layout="mono")
        frame.sample_rate = sample_rate
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)


def resample(samples: Float32Array, src_rate: int, dst_rate: int) -> Float32Array:
    """Linear-phase resampling via libswresample (through PyAV)."""
    if src_rate == dst_rate:
        return samples
    resampler = av.AudioResampler(format="flt", layout="mono", rate=dst_rate)
    frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="flt", layout="mono")
    frame.sample_rate = src_rate
    out = [f.to_ndarray().reshape(-1) for f in resampler.resample(frame)]
    out += [f.to_ndarray().reshape(-1) for f in resampler.resample(None)]
    return np.concatenate(out).astype(np.float32) if out else np.zeros(0, np.float32)


# A few kilobytes of compressed silence can decode to hours of samples, so every decode
# stops once it passes a length limit instead of filling memory.
MAX_AUDIO_SECONDS = float(os.environ.get("SWAR_MAX_AUDIO_SECONDS") or 4 * 3600)
# Editing paths (isolation, masking, watermarks) decode at up to 48 kHz, three times the
# memory of speech recognition's 16 kHz, so they take less.
MAX_NATIVE_SECONDS = min(MAX_AUDIO_SECONDS, 3600.0)


class WorkerBusyError(Exception):
    """Decoded audio held by other requests fills the worker's audio memory budget."""


class AudioBudget:
    """Caps the decoded audio all requests hold at once, so a few long files arriving
    together are turned away (to be retried) instead of running the worker out of memory."""

    def __init__(self, max_bytes: int) -> None:
        self._max = max_bytes
        self._used = 0
        self._lock = threading.Lock()

    @property
    def used(self) -> int:
        return self._used

    @contextmanager
    def lease(self) -> Iterator[AudioLease]:
        held = AudioLease(self)
        try:
            yield held
        finally:
            held.release()

    def _take(self, lease: AudioLease, nbytes: int) -> None:
        with self._lock:
            if lease.closed:
                # The request ended (cancelled or timed out) while its decode thread ran on.
                raise WorkerBusyError("the request ended before its audio was decoded")
            # A request alone always fits, so a budget below one long file still makes progress.
            alone = self._used == lease.held
            if not alone and self._used + nbytes > self._max:
                raise WorkerBusyError("the worker is busy with other long audio; try again shortly")
            self._used += nbytes
            lease.held += nbytes

    def _close(self, lease: AudioLease) -> None:
        with self._lock:
            lease.closed = True
            self._used -= lease.held
            lease.held = 0


class AudioLease:
    """One request's share of an AudioBudget; reserved in steps as audio decodes."""

    STEP = 8 * 1024 * 1024

    def __init__(self, budget: AudioBudget) -> None:
        self._budget = budget
        self.held = 0
        self.closed = False

    def need(self, nbytes: int) -> None:
        """Make sure at least ``nbytes`` in total are reserved for this request."""
        while self.held < nbytes:
            self._budget._take(self, max(self.STEP, nbytes - self.held))

    def release(self) -> None:
        """Return this request's share; later reservations fail, stopping a leftover decode."""
        self._budget._close(self)


# Decoded audio is 4 bytes a sample: 2 GB holds about 9 hours at 16 kHz.
_BUDGET_MB = float(os.environ.get("SWAR_WORKER_AUDIO_MEMORY_MB") or 2048)
AUDIO_BUDGET = AudioBudget(int(_BUDGET_MB * 2**20))


class AudioTooLongError(AudioDecodeError):
    """The audio is longer than this worker accepts."""

    def __init__(self, max_seconds: float) -> None:
        super().__init__(f"audio is longer than {max_seconds:g} seconds")


def decode_to_mono(
    data: bytes,
    sample_rate: int = 16_000,
    max_seconds: float | None = None,
    lease: AudioLease | None = None,
) -> Float32Array:
    """Decode any container/codec FFmpeg understands into mono float32 at ``sample_rate``.

    Raises AudioTooLongError past ``max_seconds`` (default ``SWAR_MAX_AUDIO_SECONDS``)."""
    limit_s = MAX_AUDIO_SECONDS if max_seconds is None else max_seconds
    limit = int(limit_s * sample_rate)
    # One buffer the size of the limit, filled in place: the OS commits only the pages that
    # are written, so memory follows the audio's real length, and no list of frames or
    # concatenated copy ever exists beside it.
    buffer = np.empty(limit, np.float32)
    total = 0

    def keep(frames: list[av.AudioFrame]) -> None:
        nonlocal total
        for f in frames:
            part = f.to_ndarray().reshape(-1)
            if total + part.size > limit:
                raise AudioTooLongError(limit_s)
            if lease is not None:
                lease.need((total + part.size) * 4)
            buffer[total : total + part.size] = part
            total += part.size

    try:
        with av.open(io.BytesIO(data), mode="r") as container:
            if not container.streams.audio:
                raise AudioDecodeError("no audio stream found")
            resampler = av.AudioResampler(format="flt", layout="mono", rate=sample_rate)
            for frame in container.decode(audio=0):
                keep(resampler.resample(frame))
            keep(resampler.resample(None))
    except av.error.FFmpegError as exc:
        raise AudioDecodeError(f"could not decode audio: {exc}") from exc
    if total == 0:
        raise AudioDecodeError("audio stream is empty")
    return buffer[:total]


def pcm_bytes(samples: Float32Array) -> memoryview:
    """Little-endian float32 bytes of ``samples`` without copying them (on little-endian hosts)."""
    data = samples if samples.dtype == np.dtype("<f4") else samples.astype("<f4")
    return memoryview(np.ascontiguousarray(data)).cast("B")


def decode_native(
    data: bytes, max_rate: int = 48_000, lease: AudioLease | None = None
) -> tuple[Float32Array, int]:
    """Decode to mono float32 at the source's own sample rate (capped at ``max_rate``)."""
    try:
        with av.open(io.BytesIO(data), mode="r") as container:
            if not container.streams.audio:
                raise AudioDecodeError("no audio stream found")
            rate = container.streams.audio[0].sample_rate or max_rate
    except av.error.FFmpegError as exc:
        raise AudioDecodeError(f"could not decode audio: {exc}") from exc
    rate = min(rate, max_rate)
    return decode_to_mono(data, rate, MAX_NATIVE_SECONDS, lease), rate


SPEECH_RATE = 16_000
SPEECH_BITRATE = 32_000


def compact_for_speech(source: str | Path, target: str | Path) -> float:
    """Re-encodes the first audio stream of any file FFmpeg reads (video included) as 16 kHz
    mono Ogg Opus at 32 kb/s, frame by frame so hours of audio never sit in memory. Returns
    the duration in seconds. Recognition engines work at 16 kHz mono, so nothing they use is
    lost, and an hour becomes about 14 MB."""
    try:
        with av.open(str(source), mode="r") as src:
            if not src.streams.audio:
                raise AudioDecodeError("no audio stream found")
            with av.open(str(target), mode="w", format="ogg") as dst:
                out = dst.add_stream("libopus", rate=SPEECH_RATE, layout="mono")
                out.bit_rate = SPEECH_BITRATE
                resampler = av.AudioResampler(format="s16", layout="mono", rate=SPEECH_RATE)
                samples = 0
                limit = int(MAX_AUDIO_SECONDS * SPEECH_RATE)
                for frame in src.decode(audio=0):
                    for f in resampler.resample(frame):
                        samples += f.samples
                        if samples > limit:
                            raise AudioTooLongError(MAX_AUDIO_SECONDS)
                        dst.mux(out.encode(f))
                for f in resampler.resample(None):
                    samples += f.samples
                    dst.mux(out.encode(f))
                dst.mux(out.encode(None))
    except av.error.FFmpegError as exc:
        raise AudioDecodeError(f"could not decode audio: {exc}") from exc
    if samples == 0:
        raise AudioDecodeError("audio stream is empty")
    return samples / SPEECH_RATE

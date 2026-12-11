# SPDX-License-Identifier: AGPL-3.0-or-later
"""AudioSeal watermarking. The model tests need the ONNX files from tools/export_audioseal.py
(in $SWAR_MODELS_DIR/audioseal or ~/.cache/swar/models/audioseal) and are skipped without them."""

import io
import os
from collections.abc import AsyncIterator
from pathlib import Path

import grpc
import numpy as np
import pytest
import soundfile as sf
from swar_engine_sdk import Registry
from swar_worker._proto import inference_pb2 as pb
from swar_worker._proto import inference_pb2_grpc as pb_grpc
from swar_worker.audio_io import Format, decode_native, encode
from swar_worker.engines import EngineManager
from swar_worker.server import build_server
from swar_worker.watermark import (
    DEFAULT_MESSAGE,
    Watermarker,
    bits_message,
    load,
    message_bits,
)

REPO = Path(__file__).resolve().parents[3]
MODELS = Path(os.environ.get("SWAR_MODELS_DIR", Path.home() / ".cache" / "swar" / "models")) / (
    "audioseal"
)
needs_models = pytest.mark.skipif(
    not Watermarker.available(MODELS), reason="AudioSeal ONNX models not exported"
)


def speechlike(seconds: float, rate: int, seed: int = 0) -> np.ndarray:
    """Voiced harmonics with a syllable-rate envelope and a little noise."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * rate)) / rate
    f0 = 120 + 20 * np.sin(2 * np.pi * 0.7 * t)
    phase = 2 * np.pi * np.cumsum(f0) / rate
    voice = sum(np.sin(k * phase) / k for k in range(1, 12))
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * 3 * t) ** 2
    out = 0.25 * envelope * voice / 3 + 0.005 * rng.standard_normal(len(t))
    return out.astype(np.float32)


def test_message_bits_round_trip() -> None:
    for message in (0, 1, 0x5357, 0xFFFF):
        assert bits_message(message_bits(message)) == message
    assert message_bits(0x8001).tolist() == [[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]]


def test_load_modes(tmp_path: Path) -> None:
    assert load(tmp_path, "off") is None
    assert load(tmp_path, "auto") is None  # warns that output is not watermarked
    with pytest.raises(RuntimeError, match="export_audioseal"):
        load(tmp_path, "on")


@needs_models
def test_embeds_inaudibly_and_is_found_again() -> None:
    marker = Watermarker(MODELS)
    for rate, seconds in ((24_000, 12.0), (16_000, 3.0), (44_100, 6.2)):
        x = speechlike(seconds, rate)
        y = marker.embed(x, rate)
        assert y.shape == x.shape and y.dtype == np.float32
        # Quiet: the change sits far below the signal (SNR well above 20 dB).
        noise = float(np.sqrt(np.mean((y - x) ** 2)))
        signal = float(np.sqrt(np.mean(x**2)))
        assert 20 * np.log10(signal / noise) > 20, (rate, noise, signal)
        found = marker.detect(y, rate)
        assert found.detected and found.probability > 0.9, (rate, found)
        assert found.message == DEFAULT_MESSAGE
        assert found.duration_s == pytest.approx(seconds, abs=0.01)
        clean = marker.detect(x, rate)
        assert not clean.detected and clean.probability < 0.2, (rate, clean)


@needs_models
def test_survives_mp3_and_a_different_sample_rate() -> None:
    marker = Watermarker(MODELS)
    y = marker.embed(speechlike(8.0, 24_000, seed=1), 24_000)
    mp3 = encode(y, 24_000, Format.MP3).data
    decoded, rate = decode_native(mp3)
    found = marker.detect(decoded, rate)
    assert found.detected and found.message == DEFAULT_MESSAGE, found
    # And after the audio is resampled to 8 kHz telephone quality and back to 16 kHz.
    found = marker.detect(y[::3], 8_000)
    assert found.probability > 0.5, found


@needs_models
def test_very_short_audio_is_not_judged() -> None:
    marker = Watermarker(MODELS)
    assert marker.detect(speechlike(0.1, 16_000), 16_000).probability == 0.0
    assert len(marker.embed(speechlike(0.3, 16_000), 16_000)) == 4800


@pytest.fixture
async def stub(tmp_path: Path) -> AsyncIterator[tuple[pb_grpc.InferenceStub, Watermarker | None]]:
    marker = Watermarker(MODELS) if Watermarker.available(MODELS) else None
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0", marker)
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        yield pb_grpc.InferenceStub(channel), marker
    await server.stop(None)


def wav(samples: np.ndarray, rate: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, samples, rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


async def test_detect_rpc_without_models_says_so(tmp_path: Path) -> None:
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0", None)
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        res = await pb_grpc.InferenceStub(channel).DetectWatermark(
            pb.DetectWatermarkRequest(audio=wav(speechlike(1, 16_000), 16_000))
        )
        assert res.available is False and res.detected is False
        with pytest.raises(grpc.aio.AioRpcError) as err:
            await pb_grpc.InferenceStub(channel).DetectWatermark(pb.DetectWatermarkRequest())
        assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT
    await server.stop(None)


@needs_models
async def test_detect_rpc_finds_the_workers_own_mark(
    stub: tuple[pb_grpc.InferenceStub, Watermarker | None],
) -> None:
    client, marker = stub
    assert marker is not None
    x = speechlike(6.0, 24_000, seed=2)
    marked = await client.DetectWatermark(
        pb.DetectWatermarkRequest(audio=wav(marker.embed(x, 24_000), 24_000))
    )
    assert marked.available and marked.detected and marked.own_message
    assert marked.message == f"{DEFAULT_MESSAGE:04x}" and marked.probability > 0.9
    plain = await client.DetectWatermark(pb.DetectWatermarkRequest(audio=wav(x, 24_000)))
    assert plain.available and not plain.detected and plain.message == ""
    assert not plain.own_message
    with pytest.raises(grpc.aio.AioRpcError) as err:
        await client.DetectWatermark(pb.DetectWatermarkRequest(audio=b"not audio"))
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT

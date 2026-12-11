# SPDX-License-Identifier: AGPL-3.0-or-later
"""MaskAudio over real gRPC; needs no model weights."""

import io
from collections.abc import AsyncIterator
from pathlib import Path

import grpc
import numpy as np
import pytest
import soundfile as sf
from swar_engine_sdk import Registry
from swar_worker._proto import inference_pb2 as pb
from swar_worker._proto import inference_pb2_grpc as pb_grpc
from swar_worker.engines import EngineManager
from swar_worker.server import build_server

REPO = Path(__file__).resolve().parents[3]


@pytest.fixture
async def stub(tmp_path: Path) -> AsyncIterator[pb_grpc.InferenceStub]:
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0")
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        yield pb_grpc.InferenceStub(channel)
    await server.stop(None)


def wav(samples: np.ndarray, rate: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, samples, rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


async def test_mask_audio_keeps_rate_and_length(stub: pb_grpc.InferenceStub) -> None:
    rate = 44_100
    audio = np.full(rate * 2, 0.5, dtype=np.float32)
    res = await stub.MaskAudio(
        pb.MaskAudioRequest(
            audio=wav(audio, rate),
            spans=[pb.TimeSpan(start_s=0.5, end_s=1.0)],
            format=pb.AUDIO_FORMAT_WAV,
        )
    )
    assert res.sample_rate == rate and res.mime_type == "audio/wav"
    assert res.duration_s == pytest.approx(2.0, abs=0.01)
    out, out_rate = sf.read(io.BytesIO(res.audio), dtype="float32")
    assert out_rate == rate
    assert np.allclose(out[: int(0.4 * rate)], 0.5, atol=1e-3)
    assert abs(out[int(0.6 * rate) : int(0.9 * rate)].mean()) < 0.01


async def test_mask_audio_rejects_bad_input(stub: pb_grpc.InferenceStub) -> None:
    for request in (
        pb.MaskAudioRequest(audio=b"not audio"),
        pb.MaskAudioRequest(audio=wav(np.zeros(800, np.float32), 8000), mode="scramble"),
    ):
        with pytest.raises(grpc.aio.AioRpcError) as err:
            await stub.MaskAudio(request)
        assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT


async def test_busy_worker_answers_unavailable(stub: pb_grpc.InferenceStub) -> None:
    from swar_worker.audio_io import AUDIO_BUDGET

    request = pb.MaskAudioRequest(audio=wav(np.zeros(8000, np.float32), 8000))
    with AUDIO_BUDGET.lease() as other:
        other.need(AUDIO_BUDGET._max)
        with pytest.raises(grpc.aio.AioRpcError) as err:
            await stub.MaskAudio(request)
        assert err.value.code() == grpc.StatusCode.UNAVAILABLE
    assert AUDIO_BUDGET.used == 0
    assert (await stub.MaskAudio(request)).duration_s == pytest.approx(1.0, abs=0.01)


async def test_cancelled_request_frees_its_budget(stub: pb_grpc.InferenceStub) -> None:
    import asyncio

    from swar_worker.audio_io import AUDIO_BUDGET

    long = wav(np.zeros(48_000 * 600, np.float32), 48_000)
    for _ in range(2):
        with pytest.raises(grpc.aio.AioRpcError) as err:
            await stub.MaskAudio(pb.MaskAudioRequest(audio=long), timeout=0.05)
        assert err.value.code() == grpc.StatusCode.DEADLINE_EXCEEDED
    # Let the leftover decode threads run into their closed leases.
    for _ in range(100):
        if AUDIO_BUDGET.used == 0:
            break
        await asyncio.sleep(0.05)
    await asyncio.sleep(0.5)
    assert AUDIO_BUDGET.used == 0

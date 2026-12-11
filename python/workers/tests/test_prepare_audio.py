# SPDX-License-Identifier: AGPL-3.0-or-later
"""Large uploads are re-encoded as compact 16 kHz mono Opus before recognition (B2.1)."""

import io
from pathlib import Path

import av
import grpc
import numpy as np
import pytest
import soundfile as sf
from swar_engine_sdk import Registry
from swar_worker._proto import inference_pb2 as pb
from swar_worker._proto import inference_pb2_grpc as pb_grpc
from swar_worker.audio_io import AudioDecodeError, compact_for_speech, decode_to_mono
from swar_worker.engines import EngineManager
from swar_worker.server import build_server

REPO = Path(__file__).resolve().parents[3]


def tone_wav(seconds: float, rate: int = 48_000, channels: int = 2) -> bytes:
    t = np.arange(int(seconds * rate)) / rate
    x = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    buf = io.BytesIO()
    sf.write(buf, np.stack([x] * channels, axis=-1), rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def video_with_audio(path: Path, seconds: float) -> None:
    """A tiny MP4 with an H.264-free video track (MPEG-4 part 2) and AAC audio."""
    with av.open(str(path), mode="w") as out:
        video = out.add_stream("mpeg4", rate=10)
        video.width, video.height, video.pix_fmt = 64, 48, "yuv420p"
        audio = out.add_stream("aac", rate=44_100, layout="stereo")
        frames = int(seconds * 10)
        for i in range(frames):
            img = np.full((48, 64, 3), i % 255, dtype=np.uint8)
            for packet in video.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                out.mux(packet)
        for packet in video.encode(None):
            out.mux(packet)
        t = np.arange(int(seconds * 44_100)) / 44_100
        x = (0.3 * np.sin(2 * np.pi * 330 * t)).astype(np.float32)
        step = 1024
        for start in range(0, len(x), step):
            piece = np.stack([x[start : start + step]] * 2)
            frame = av.AudioFrame.from_ndarray(
                np.ascontiguousarray(piece), format="fltp", layout="stereo"
            )
            frame.sample_rate = 44_100
            frame.pts = start
            for packet in audio.encode(frame):
                out.mux(packet)
        for packet in audio.encode(None):
            out.mux(packet)


def test_compacts_stereo_wav(tmp_path: Path) -> None:
    src = tmp_path / "in.wav"
    src.write_bytes(tone_wav(3.0))
    dst = tmp_path / "out.ogg"
    duration = compact_for_speech(src, dst)
    assert duration == pytest.approx(3.0, abs=0.05)
    data = dst.read_bytes()
    assert data[:4] == b"OggS" and len(data) < src.stat().st_size / 20
    decoded = decode_to_mono(data)
    assert len(decoded) / 16_000 == pytest.approx(3.0, abs=0.1)
    assert np.abs(decoded).max() > 0.1


def test_takes_the_audio_of_a_video(tmp_path: Path) -> None:
    src = tmp_path / "clip.mp4"
    video_with_audio(src, 2.0)
    duration = compact_for_speech(src, tmp_path / "out.ogg")
    assert duration == pytest.approx(2.0, abs=0.1)


def test_rejects_files_without_audio(tmp_path: Path) -> None:
    src = tmp_path / "junk.bin"
    src.write_bytes(b"not media at all" * 100)
    with pytest.raises(AudioDecodeError):
        compact_for_speech(src, tmp_path / "out.ogg")


async def test_rpc_streams_chunks(tmp_path: Path) -> None:
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0", None)
    await server.start()
    data = tone_wav(4.0)

    async def chunks():  # type: ignore[no-untyped-def]
        for i in range(0, len(data), 100_000):
            yield pb.PrepareAudioRequest(chunk=data[i : i + 100_000])

    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        stub = pb_grpc.InferenceStub(channel)
        res = await stub.PrepareAudio(chunks())
        assert res.mime_type.startswith("audio/ogg") and res.duration_s == pytest.approx(
            4.0, abs=0.05
        )
        assert res.audio[:4] == b"OggS"

        async def junk():  # type: ignore[no-untyped-def]
            yield pb.PrepareAudioRequest(chunk=b"nope" * 50)

        with pytest.raises(grpc.aio.AioRpcError) as err:
            await stub.PrepareAudio(junk())
        assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT

        async def empty():  # type: ignore[no-untyped-def]
            return
            yield

        with pytest.raises(grpc.aio.AioRpcError) as err:
            await stub.PrepareAudio(empty())
        assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT
    await server.stop(None)

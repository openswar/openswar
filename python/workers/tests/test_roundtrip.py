# SPDX-License-Identifier: AGPL-3.0-or-later
"""End-to-end over real gRPC: Kokoro speaks, Whisper listens.

Needs model weights (Kokoro ~140 MB, Whisper tiny ~75 MB) on first run.
Skipped unless SWAR_RUN_MODEL_TESTS=1.
"""

import os
from collections.abc import AsyncIterator
from pathlib import Path

import grpc
import pytest
from swar_engine_sdk import Registry
from swar_worker._proto import inference_pb2 as pb
from swar_worker._proto import inference_pb2_grpc as pb_grpc
from swar_worker.engines import EngineManager
from swar_worker.server import build_server

pytestmark = pytest.mark.skipif(
    os.environ.get("SWAR_RUN_MODEL_TESTS") != "1", reason="set SWAR_RUN_MODEL_TESTS=1"
)
REPO = Path(__file__).resolve().parents[3]


@pytest.fixture
async def stub() -> AsyncIterator[pb_grpc.InferenceStub]:
    os.environ.setdefault("SWAR_FASTER_WHISPER_MODEL", "tiny.en")
    engines = EngineManager(
        Registry.from_dir(REPO / "models" / "registry"),
        Path(os.environ.get("SWAR_MODELS_DIR", Path.home() / ".cache" / "swar" / "models")),
        [
            "kokoro-82m",
            "faster-whisper-large-v3-turbo",
            "sherpa-diarization",
            "sherpa-audio-events",
            "sherpa-denoise",
        ],
    )
    server, port = build_server(engines, "127.0.0.1:0")
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        yield pb_grpc.InferenceStub(channel)
    await server.stop(None)


async def test_speech_round_trip(stub: pb_grpc.InferenceStub) -> None:
    listed = await stub.ListEngines(pb.ListEnginesRequest())
    assert {e.id for e in listed.engines} == {
        "kokoro-82m",
        "faster-whisper-large-v3-turbo",
        "sherpa-diarization",
        "sherpa-audio-events",
        "sherpa-denoise",
    }

    audio = b""
    meta = None
    async for msg in stub.Synthesize(
        pb.SynthesizeRequest(
            text="The quick brown fox jumps over the lazy dog.",
            voice_id="af_heart",
            format=pb.AUDIO_FORMAT_WAV,
        )
    ):
        if msg.HasField("meta"):
            meta = msg.meta
        else:
            audio += msg.audio
    assert meta is not None and meta.sample_rate == 24_000 and meta.mime_type == "audio/wav"
    assert audio.startswith(b"RIFF")

    result = await stub.Transcribe(
        pb.TranscribeRequest(audio=audio, language="en", word_timestamps=True)
    )
    text = result.text.lower()
    for word in ("quick", "brown", "fox", "lazy", "dog"):
        assert word in text, result.text
    assert result.words and result.words[0].start_s < result.words[-1].end_s
    assert result.duration_s > 1.0


async def test_resampled_pcm_reports_rate_and_duration(stub: pb_grpc.InferenceStub) -> None:
    audio = b""
    meta = None
    async for msg in stub.Synthesize(
        pb.SynthesizeRequest(
            text="Hello there.",
            voice_id="af_heart",
            format=pb.AUDIO_FORMAT_PCM_S16LE,
            sample_rate=16_000,
        )
    ):
        if msg.HasField("meta"):
            meta = msg.meta
        else:
            audio += msg.audio
    assert meta is not None and meta.sample_rate == 16_000
    assert "rate=16000" in meta.mime_type
    # PCM s16le: 2 bytes per sample; the reported duration matches the bytes sent.
    assert abs(len(audio) / 2 / 16_000 - meta.duration_s) < 0.01
    assert meta.duration_s > 0.3

    with pytest.raises(grpc.aio.AioRpcError) as err:
        async for _ in stub.Synthesize(
            pb.SynthesizeRequest(text="Hi.", voice_id="af_heart", sample_rate=96_000)
        ):
            pass
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT


async def test_list_voices(stub: pb_grpc.InferenceStub) -> None:
    res = await stub.ListVoices(pb.ListVoicesRequest())
    heart = next(v for v in res.voices if v.id == "af_heart")
    assert (heart.engine_id, heart.name, heart.language, heart.gender) == (
        "kokoro-82m",
        "Heart",
        "en-US",
        "female",
    )
    assert len(res.voices) > 20


async def test_bad_requests_map_to_grpc_codes(stub: pb_grpc.InferenceStub) -> None:
    with pytest.raises(grpc.aio.AioRpcError) as err:
        async for _ in stub.Synthesize(pb.SynthesizeRequest(text="  ")):
            pass
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT

    with pytest.raises(grpc.aio.AioRpcError) as err:
        async for _ in stub.Synthesize(
            pb.SynthesizeRequest(text="hi", settings_json='{"speed": 99}')
        ):
            pass
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT

    with pytest.raises(grpc.aio.AioRpcError) as err:
        await stub.Transcribe(pb.TranscribeRequest(audio=b"not audio"))
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT


async def test_tags_and_normalization(stub: pb_grpc.InferenceStub) -> None:
    with pytest.raises(grpc.aio.AioRpcError) as info:
        async for _ in stub.Synthesize(pb.SynthesizeRequest(text="[sighs]", voice_id="af_heart")):
            pass
    assert info.value.code() == grpc.StatusCode.INVALID_ARGUMENT

    async def transcript(text: str, mode: str) -> str:
        audio = b""
        async for msg in stub.Synthesize(
            pb.SynthesizeRequest(
                text=text,
                voice_id="af_heart",
                format=pb.AUDIO_FORMAT_WAV,
                text_normalization=mode,
            )
        ):
            if not msg.HasField("meta"):
                audio += msg.audio
        result = await stub.Transcribe(pb.TranscribeRequest(audio=audio, language="en"))
        return result.text.lower()

    spoken = await transcript("[whispers] Meet me at 25°C.", "auto")
    assert "whisper" not in spoken and "celsius" in spoken, spoken


async def speak(stub: pb_grpc.InferenceStub, text: str, voice: str) -> bytes:
    pcm = b""
    async for msg in stub.Synthesize(
        pb.SynthesizeRequest(
            text=text, voice_id=voice, format=pb.AUDIO_FORMAT_PCM_S16LE, sample_rate=16_000
        )
    ):
        if not msg.HasField("meta"):
            pcm += msg.audio
    return pcm


async def test_diarized_transcript_labels_each_voice(stub: pb_grpc.InferenceStub) -> None:
    import io
    import wave

    first = await speak(stub, "Good morning, how was the trip to the mountains?", "am_michael")
    second = await speak(stub, "It was lovely, the weather stayed clear all week.", "bf_emma")
    gap = b"\0\0" * 16_000
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes(first + gap + second)

    result = await stub.Transcribe(
        pb.TranscribeRequest(audio=buf.getvalue(), language="en", diarize=True, num_speakers=2)
    )
    assert result.speakers == 2
    by_word = {w.word.strip(" ,.?").lower(): w.speaker for w in result.words}
    assert by_word["morning"] == "speaker_0"
    assert by_word["weather"] == "speaker_1"

    with pytest.raises(grpc.aio.AioRpcError) as err:
        await stub.Transcribe(pb.TranscribeRequest(audio=buf.getvalue(), num_speakers=99))
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT


async def test_audio_events_find_a_beep_after_speech(stub: pb_grpc.InferenceStub) -> None:
    import io
    import wave

    import numpy as np

    speech = await speak(stub, "Please leave a message after the tone.", "af_heart")
    t = np.arange(2 * 16_000) / 16_000
    tone = (0.3 * np.sin(2 * np.pi * 1000 * t) * 32767).astype("<i2").tobytes()
    gap = b"\0\0" * 8_000
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes(speech + gap + tone)
    speech_s = len(speech) / 2 / 16_000

    result = await stub.Transcribe(
        pb.TranscribeRequest(audio=buf.getvalue(), language="en", audio_events=True)
    )
    assert "message" in result.text.lower()
    beeps = [e for e in result.events if e.type == "beep"]
    assert beeps, result.events
    assert beeps[0].start_s > speech_s - 0.5 and beeps[0].end_s > speech_s + 1.5


async def test_denoise_keeps_speech_and_removes_noise(stub: pb_grpc.InferenceStub) -> None:
    import io
    import wave

    import numpy as np

    speech = (
        np.frombuffer(
            await speak(stub, "The weather will be sunny tomorrow.", "af_heart"), dtype="<i2"
        ).astype(np.float32)
        / 32768
    )
    rng = np.random.default_rng(0)
    pad = np.zeros(16_000, dtype=np.float32)
    clean = np.concatenate([pad, speech, pad])
    # About 13 dB SNR: noisy, but not so loud that enhancement starts to cost words.
    noisy = clean + 0.02 * rng.standard_normal(len(clean)).astype(np.float32)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes((np.clip(noisy, -1, 1) * 32767).astype("<i2").tobytes())

    result = await stub.Denoise(pb.DenoiseRequest(audio=buf.getvalue(), format=pb.AUDIO_FORMAT_WAV))
    assert result.engine_id == "sherpa-denoise"
    assert result.sample_rate == 48_000
    assert abs(result.duration_s - len(clean) / 16_000) < 0.05
    with wave.open(io.BytesIO(result.audio)) as w:
        out = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768

    # The leading second is noise only: it should be far quieter after isolation.
    def rms(x: np.ndarray) -> float:
        return float(np.sqrt(np.mean(x**2)))

    assert rms(out[:40_000]) < rms(noisy[:13_000]) / 10
    # The speech survives: Whisper still hears it.
    # Judge the whole sentence, not one word: Whisper's guess at a single word after
    # enhancement varies by CPU ("sunny" came back as "spent" on a CI runner).
    heard = await stub.Transcribe(pb.TranscribeRequest(audio=result.audio, language="en"))
    said = {"the", "weather", "will", "be", "sunny", "tomorrow"}
    got = {w.strip(".,!?") for w in heard.text.lower().split()}
    assert len(said & got) >= 4, heard.text

    with pytest.raises(grpc.aio.AioRpcError) as err:
        await stub.Denoise(
            pb.DenoiseRequest(audio=buf.getvalue(), settings_json='{"attenuation_limit_db": 99}')
        )
    assert err.value.code() == grpc.StatusCode.INVALID_ARGUMENT

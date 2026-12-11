# SPDX-License-Identifier: AGPL-3.0-or-later
import numpy as np
import pytest
from swar_worker.audio_io import (
    AudioDecodeError,
    AudioTooLongError,
    Format,
    decode_to_mono,
    encode,
    resample,
)


def tone(seconds: float = 0.5, rate: int = 24_000, freq: float = 440.0) -> np.ndarray:
    t = np.arange(int(seconds * rate)) / rate
    return (0.5 * np.sin(2 * np.pi * freq * t)).astype(np.float32)


@pytest.mark.parametrize(
    "fmt", [Format.WAV, Format.FLAC, Format.MP3, Format.OPUS, Format.AAC, Format.M4A]
)
def test_encoded_formats_decode_back(fmt: Format) -> None:
    encoded = encode(tone(), 24_000, fmt)
    assert encoded.data
    decoded = decode_to_mono(encoded.data, 16_000)
    # Codecs pad/trim slightly; duration must stay within 60 ms.
    assert abs(len(decoded) / 16_000 - 0.5) < 0.06
    assert np.abs(decoded).max() > 0.2


def test_pcm_is_raw_int16() -> None:
    encoded = encode(np.array([0.0, 1.0, -1.0, 2.0], np.float32), 24_000, Format.PCM)
    assert np.frombuffer(encoded.data, "<i2").tolist() == [0, 32767, -32767, 32767]
    assert "rate=24000" in encoded.mime_type


def test_m4a_is_an_mp4_container() -> None:
    data = encode(tone(), 24_000, Format.M4A).data
    assert data[4:8] == b"ftyp"


def test_aac_is_adts() -> None:
    data = encode(tone(), 24_000, Format.AAC).data
    assert data[0] == 0xFF and data[1] & 0xF0 == 0xF0  # ADTS sync word


def test_ulaw_is_raw_8khz_one_byte_per_sample() -> None:
    encoded = encode(tone(0.5, 24_000), 24_000, Format.ULAW)
    assert abs(len(encoded.data) - 4_000) < 100
    assert encoded.mime_type == "audio/basic; rate=8000"
    pcm = np.frombuffer(audioop_ulaw_decode(encoded.data), "<i2")
    assert np.abs(pcm).max() > 0.3 * 32767


def audioop_ulaw_decode(data: bytes) -> bytes:
    """Reference G.711 mu-law decoder (audioop was removed in Python 3.13)."""
    u = ~np.frombuffer(data, np.uint8)
    sign, exponent, mantissa = u & 0x80, (u >> 4) & 0x07, u & 0x0F
    magnitude = ((mantissa.astype(np.int32) << 3) + 0x84) << exponent
    return np.where(sign, 0x84 - magnitude, magnitude - 0x84).astype("<i2").tobytes()


def test_resample_changes_length() -> None:
    out = resample(tone(1.0, 24_000), 24_000, 16_000)
    assert abs(len(out) - 16_000) < 200


def test_decode_rejects_garbage() -> None:
    with pytest.raises(AudioDecodeError):
        decode_to_mono(b"definitely not audio")


def test_decode_stops_at_the_length_limit() -> None:
    # Ten minutes of silence compresses to a few kilobytes but decodes to ~38 MB of
    # samples: the decoder must give up at the limit instead of collecting it all.
    silence = encode(np.zeros(600 * 8_000, np.float32), 8_000, Format.FLAC).data
    assert len(silence) < 200_000
    with pytest.raises(AudioTooLongError, match="longer than 60 seconds"):
        decode_to_mono(silence, 16_000, max_seconds=60)
    assert len(decode_to_mono(silence, 16_000, max_seconds=601)) > 0


def test_compact_stops_at_the_length_limit(tmp_path, monkeypatch) -> None:
    import swar_worker.audio_io as audio_io

    source = tmp_path / "long.flac"
    source.write_bytes(encode(np.zeros(120 * 8_000, np.float32), 8_000, Format.FLAC).data)
    monkeypatch.setattr(audio_io, "MAX_AUDIO_SECONDS", 60.0)
    with pytest.raises(AudioTooLongError):
        audio_io.compact_for_speech(source, tmp_path / "out.ogg")


def test_audio_budget_turns_away_a_second_request_past_the_limit() -> None:
    from swar_worker.audio_io import AudioBudget, WorkerBusyError

    budget = AudioBudget(20 * 2**20)
    with budget.lease() as first:
        first.need(16 * 2**20)
        # A lone request always fits, even past the budget.
        first.need(40 * 2**20)
        with budget.lease() as second, pytest.raises(WorkerBusyError):
            second.need(1)
        assert budget.used == first.held
    assert budget.used == 0
    with budget.lease() as third:
        third.need(10 * 2**20)
        assert budget.used >= 10 * 2**20
    assert budget.used == 0


def test_decode_reserves_budget_as_it_goes() -> None:
    from swar_worker.audio_io import AudioBudget, WorkerBusyError

    wav = encode(np.zeros(16_000 * 120, np.float32), 16_000, Format.FLAC).data
    budget = AudioBudget(4 * 2**20)
    with budget.lease() as other:
        other.need(4 * 2**20)
        with budget.lease() as lease, pytest.raises(WorkerBusyError):
            decode_to_mono(wav, 16_000, None, lease)
    with budget.lease() as lease:
        out = decode_to_mono(wav, 16_000, None, lease)
        assert lease.held >= out.nbytes
    assert budget.used == 0


def test_a_released_lease_cannot_reserve_again() -> None:
    from swar_worker.audio_io import AudioBudget, WorkerBusyError

    budget = AudioBudget(20 * 2**20)
    with budget.lease() as lease:
        lease.need(1)
    # A decode thread outliving its cancelled request must not reserve bytes nobody frees.
    with pytest.raises(WorkerBusyError):
        lease.need(4 * 2**20)
    wav = encode(np.zeros(16_000 * 120, np.float32), 16_000, Format.FLAC).data
    with pytest.raises(WorkerBusyError):
        decode_to_mono(wav, 16_000, None, lease)
    assert budget.used == 0 and lease.held == 0

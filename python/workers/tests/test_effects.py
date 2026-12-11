# SPDX-License-Identifier: AGPL-3.0-or-later
from __future__ import annotations

import numpy as np
import pytest
from swar_worker.effects import Effects, apply_effects, parse_effects
from swar_worker.engines import InvalidSettings

RATE = 24_000


def tone(freq: float, seconds: float = 1.0, amp: float = 0.5) -> np.ndarray:
    t = np.arange(int(RATE * seconds)) / RATE
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x.astype(np.float64) ** 2)))


def test_parse_validates() -> None:
    assert parse_effects("").empty
    assert parse_effects('{"filter": "none", "distance": 0}').empty
    fx = parse_effects('{"filter": "radio", "space": "hall", "distance": 0.5, "noise": "pink"}')
    assert fx == Effects(filter="radio", space="hall", distance=0.5, noise="pink")
    for bad in (
        '{"filter": "x"}',
        '{"distance": 2}',
        '{"distance": true}',
        '{"echo": 1}',
        "[1]",
        "{",
    ):
        with pytest.raises(InvalidSettings):
            parse_effects(bad)


def test_no_effects_is_identity() -> None:
    x = tone(440)
    assert apply_effects(x, RATE, Effects()) is x


def test_telephone_removes_lows_and_highs() -> None:
    fx = Effects(filter="telephone")
    assert rms(apply_effects(tone(100), RATE, fx)) < 0.2 * rms(tone(100))
    assert rms(apply_effects(tone(8000), RATE, fx)) < 0.1 * rms(tone(8000))
    assert rms(apply_effects(tone(1000), RATE, fx)) > 0.5 * rms(tone(1000))


def test_space_adds_a_tail_without_cutting_original_silence() -> None:
    x = np.concatenate([tone(440, 0.5), np.zeros(RATE // 2, np.float32)])
    out = apply_effects(x, RATE, Effects(space="hall"))
    assert len(out) > len(x)
    assert rms(out[RATE // 2 + 2400 : RATE]) > 0.01  # reverb fills the silence


def test_distance_is_quieter_and_noise_is_added() -> None:
    x = tone(440)
    assert rms(apply_effects(x, RATE, Effects(distance=1.0))[: len(x)]) < 0.5 * rms(x)
    silent = np.zeros(RATE, np.float32)
    noisy = apply_effects(silent, RATE, Effects(noise="brown", noise_level_db=-20))
    assert abs(rms(noisy) - 0.1) < 0.01


def test_output_never_clips() -> None:
    loud = tone(1000, amp=0.99)
    out = apply_effects(loud, RATE, Effects(filter="megaphone", noise="white", noise_level_db=-10))
    assert float(np.max(np.abs(out))) <= 0.98 + 1e-6

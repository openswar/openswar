# SPDX-License-Identifier: AGPL-3.0-or-later
import numpy as np
import pytest
from swar_worker.masking import BEEP_LEVEL, mask, merge_spans


def test_merge_spans_pads_clamps_and_merges() -> None:
    assert merge_spans([(1.0, 1.5), (1.55, 2.0), (-1, 0.02), (9.9, 20)], 10.0) == [
        (0.0, pytest.approx(0.07)),
        (pytest.approx(0.95), pytest.approx(2.05)),
        (pytest.approx(9.85), 10.0),
    ]
    assert merge_spans([(3, 2)], 10.0, pad=0) == []


def test_mask_beeps_inside_and_keeps_the_rest() -> None:
    rate = 16_000
    audio = np.full(rate * 3, 0.5, dtype=np.float32)  # 3 s of DC
    out = mask(audio, rate, [(1.0, 2.0)])
    assert out.shape == audio.shape
    assert np.allclose(out[: int(0.9 * rate)], 0.5)
    assert np.allclose(out[int(2.1 * rate) :], 0.5)
    middle = out[int(1.2 * rate) : int(1.8 * rate)]
    assert abs(middle.mean()) < 0.01  # the original DC is gone
    assert np.abs(middle).max() == pytest.approx(BEEP_LEVEL, rel=0.01)


def test_mask_silence() -> None:
    rate = 8_000
    audio = np.ones(rate * 2, dtype=np.float32)
    out = mask(audio, rate, [(0.5, 1.0)], mode="silence")
    assert np.all(out[int(0.6 * rate) : int(0.9 * rate)] == 0)
    assert audio[int(0.7 * rate)] == 1  # input untouched

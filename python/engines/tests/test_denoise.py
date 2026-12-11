# SPDX-License-Identifier: Apache-2.0
import itertools

import numpy as np
import pytest
from swar_engines.sherpa_denoise import limit_of, stitch, windows


def test_windows_cover_everything_with_overlap() -> None:
    assert list(windows(10, 20, 2)) == [(0, 10)]
    ranges = list(windows(100, 30, 5))
    assert ranges[0] == (0, 30)
    assert ranges[-1][1] == 100
    for (_, prev_end), (start, _) in itertools.pairwise(ranges):
        assert prev_end - start == 5


def test_stitch_crossfades_and_keeps_length() -> None:
    a = np.ones(10, dtype=np.float32)
    b = np.zeros(10, dtype=np.float32)
    out = stitch([a, b], 4)
    assert len(out) == 16
    assert out[5] == 1 and out[-1] == 0
    assert np.all(np.diff(out[6:10]) <= 0)  # fades from a to b


def test_stitch_of_windows_reassembles_a_signal() -> None:
    signal = np.sin(np.linspace(0, 20, 1000)).astype(np.float32)
    parts = [signal[a:b] for a, b in windows(len(signal), 300, 50)]
    np.testing.assert_allclose(stitch(parts, 50), signal, atol=1e-6)


def test_limit_is_validated() -> None:
    assert limit_of(None) == 0
    assert limit_of({"attenuation_limit_db": 12}) == 12
    with pytest.raises(ValueError):
        limit_of({"attenuation_limit_db": 99})

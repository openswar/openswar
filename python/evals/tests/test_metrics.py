# SPDX-License-Identifier: AGPL-3.0-or-later
import pytest
from swar_evals import cer, cosine_similarity, normalize, wer
from swar_evals.metrics import edit_distance


def test_normalize_drops_punctuation_and_case_but_keeps_scripts() -> None:
    assert normalize("Hello,  World!  It\u2019s FINE.") == "hello world it's fine"
    assert normalize("नमस्ते, दुनिया!") == "नमस्ते दुनिया"


@pytest.mark.parametrize(
    ("ref", "hyp", "expected"),
    [
        ("the cat sat", "the cat sat", 0.0),
        ("the cat sat", "the bat sat", 1 / 3),  # substitution
        ("the cat sat", "the cat", 1 / 3),  # deletion
        ("the cat sat", "the cat sat down", 1 / 3),  # insertion
        ("OpenSwar is great.", "swore is great", 1 / 3),
        ("", "", 0.0),
        ("", "noise", 1.0),
    ],
)
def test_wer(ref: str, hyp: str, expected: float) -> None:
    assert wer(ref, hyp) == pytest.approx(expected)


def test_cer_ignores_spaces() -> None:
    assert cer("ab cd", "abcd") == 0.0
    assert cer("abcd", "abce") == pytest.approx(0.25)


def test_edit_distance_classic() -> None:
    assert edit_distance(list("kitten"), list("sitting")) == 3


def test_cosine_similarity() -> None:
    assert cosine_similarity([1, 0], [1, 0]) == pytest.approx(1.0)
    assert cosine_similarity([1, 0], [0, 1]) == pytest.approx(0.0)
    assert cosine_similarity([0, 0], [1, 1]) == 0.0

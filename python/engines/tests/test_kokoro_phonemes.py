# SPDX-License-Identifier: Apache-2.0
# ruff: noqa: RUF001  (IPA symbols are intentional)
from swar_engine_sdk import TextSegment
from swar_engines.kokoro import compose_phonemes

VOCAB = set("abcdefghijklmnopqrstuvwxyzəɪˈˌtəmɑːoʊ ,.")


def fake_phonemize(text: str) -> str:
    return text.strip().upper().lower()  # stands in for espeak; returns "phonemes" as-is


def test_splices_explicit_ipa_between_phonemized_text() -> None:
    segments = [
        TextSegment("I like "),
        TextSegment("tomato", "təˈmɑːtoʊ"),
        TextSegment(" soup."),
    ]
    assert compose_phonemes(segments, fake_phonemize, VOCAB) == "i like təˈmɑːtoʊ soup."


def test_drops_unknown_symbols_and_keeps_adjacent_words_joined() -> None:
    segments = [TextSegment("re"), TextSegment("X", "ʒ%"), TextSegment("ed")]
    # "ʒ" and "%" are not in the vocabulary; no whitespace around the segment, so no spaces.
    assert compose_phonemes(segments, fake_phonemize, VOCAB) == "reed"


def test_whitespace_only_segments_add_nothing() -> None:
    segments = [TextSegment("a", "ə"), TextSegment(" "), TextSegment("b", "b")]
    assert compose_phonemes(segments, fake_phonemize, VOCAB) == "ə b"


def test_words_from_phonemes_matches_words() -> None:
    from swar_engines.kokoro import words_from_phonemes

    spans = [("h", 0.1, 0.2), ("i", 0.2, 0.3), (" ", 0.3, 0.35), ("j", 0.35, 0.5), ("o", 0.5, 0.6)]
    words = words_from_phonemes("Hi Jo.", spans)
    assert [(w.word, w.start_s, w.end_s) for w in words] == [("Hi", 0.1, 0.3), ("Jo.", 0.35, 0.6)]


def test_words_from_phonemes_spreads_when_counts_differ() -> None:
    from swar_engines.kokoro import words_from_phonemes

    spans = [("a", 0.0, 1.0), (" ", 1.0, 2.0), ("b", 2.0, 3.0)]
    words = words_from_phonemes("aa bb cc dd", spans)
    assert [w.word for w in words] == ["aa", "bb", "cc", "dd"]
    assert [(w.start_s, w.end_s) for w in words] == [(0.0, 0.5), (0.5, 1.0), (2.0, 2.5), (2.5, 3.0)]
    assert words_from_phonemes("", spans) == ()

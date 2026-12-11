# SPDX-License-Identifier: AGPL-3.0-or-later
from swar_engine_sdk import SpeakerTurn, WordTiming
from swar_worker.speakers import assign_speakers


def w(text: str, start: float, end: float) -> WordTiming:
    return WordTiming(word=text, start_s=start, end_s=end)


def test_words_take_the_speaker_they_overlap_most() -> None:
    turns = [SpeakerTurn(0.0, 2.0, 0), SpeakerTurn(2.1, 4.0, 1), SpeakerTurn(4.2, 5.0, 0)]
    words = [
        w("hello", 0.1, 0.5),
        w("there", 1.8, 2.3),  # 0.2 s in turn 0, 0.2 s in turn 1: the first wins ties
        w("hi", 2.4, 2.8),
        w("again", 4.25, 4.6),
    ]
    assert [x.speaker for x in assign_speakers(words, turns)] == [
        "speaker_0",
        "speaker_0",
        "speaker_1",
        "speaker_0",
    ]


def test_words_outside_turns_take_the_nearest() -> None:
    turns = [SpeakerTurn(1.0, 2.0, 0), SpeakerTurn(5.0, 6.0, 1)]
    words = [
        w("early", 0.2, 0.6),
        w("gap-left", 2.3, 2.6),
        w("gap-right", 4.5, 4.8),
        w("late", 7, 7.5),
    ]
    assert [x.speaker for x in assign_speakers(words, turns)] == [
        "speaker_0",
        "speaker_0",
        "speaker_1",
        "speaker_1",
    ]


def test_no_turns_leaves_words_alone() -> None:
    words = [w("a", 0, 1)]
    assert assign_speakers(words, []) == words

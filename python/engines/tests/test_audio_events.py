# SPDX-License-Identifier: Apache-2.0
from swar_engine_sdk import AudioEvent
from swar_engines.sherpa_audio_events import WindowLabel, event_type, merge_windows


def test_event_type_shortens_and_groups_labels() -> None:
    assert event_type("Chuckle, chortle") == "laughter"
    assert event_type("Bark") == "dog"
    assert event_type("Applause") == "applause"
    assert event_type("Speech synthesizer, voice") == "speech synthesizer"


def test_merge_windows_joins_runs_of_one_label() -> None:
    labels = [
        WindowLabel(0.0, "laughter", 0.5),
        WindowLabel(0.5, "laughter", 0.8),
        WindowLabel(1.0, "music", 0.6),
        WindowLabel(3.0, "laughter", 0.45),
    ]
    # Window i covers [start + 0.75, start + 1.25] with 2 s windows and a 0.5 s hop.
    assert merge_windows(labels) == [
        AudioEvent("laughter", 0.75, 1.75, 0.8),
        AudioEvent("music", 1.75, 2.25, 0.6),
        AudioEvent("laughter", 3.75, 4.25, 0.45),
    ]


def test_merge_windows_handles_nothing() -> None:
    assert merge_windows([]) == []

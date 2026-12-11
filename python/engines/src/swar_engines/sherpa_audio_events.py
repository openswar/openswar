# SPDX-License-Identifier: Apache-2.0
"""Audio event detection (laughter, applause, music, …) via sherpa-onnx audio tagging.

CED-mini (an AudioSet classifier) scores overlapping windows; consecutive windows whose
strongest non-speech label agrees become one event.
"""

from __future__ import annotations

import asyncio
import tarfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from swar_engine_sdk import AudioChunk, AudioEvent, EngineManifest, ensure_artifacts

from ._audio import to_array

if TYPE_CHECKING:
    import sherpa_onnx

SAMPLE_RATE = 16_000
ARCHIVE = "sherpa-onnx-ced-mini-audio-tagging-2024-04-19.tar.bz2"
ROOT = "sherpa-onnx-ced-mini-audio-tagging-2024-04-19"
FILES = ("model.int8.onnx", "class_labels_indices.csv")
WINDOW_S = 2.0
HOP_S = 0.5
DEFAULT_THRESHOLD = 0.4

# Speech itself and the acoustic setting are not events; broad parents ("Animal") lose to
# the specific label that usually scores alongside them.
IGNORED = frozenset(
    {
        "speech",
        "male speech, man speaking",
        "female speech, woman speaking",
        "child speech, kid speaking",
        "conversation",
        "narration, monologue",
        "babbling",
        "speech synthesizer",
        "silence",
        "inside, small room",
        "inside, large room or hall",
        "inside, public space",
        "outside, urban or manmade",
        "outside, rural or natural",
        "echo",
        "reverberation",
        "noise",
        "environmental noise",
        "static",
        "hum",
        "mains hum",
        "animal",
        "domestic animals, pets",
        "livestock, farm animals, working animals",
        "wild animals",
        "sound effect",
        "vehicle",
    }
)

# AudioSet is finer-grained than most transcripts need.
ALIASES = {
    "snicker": "laughter",
    "giggle": "laughter",
    "belly laugh": "laughter",
    "chuckle, chortle": "laughter",
    "baby laughter": "laughter",
    "clapping": "applause",
    "cheering": "applause",
    "crying, sobbing": "crying",
    "baby cry, infant cry": "crying",
    "throat clearing": "cough",
    "civil defense siren": "siren",
    "smoke detector, smoke alarm": "alarm",
    "fire alarm": "alarm",
    "bark": "dog",
    "yip": "dog",
    "bow-wow": "dog",
    "growling": "dog",
    "howl": "dog",
    "whimper (dog)": "dog",
    "meow": "cat",
    "purr": "cat",
    "caterwaul": "cat",
}


def event_type(display_name: str) -> str:
    """AudioSet display name → short lower-case event type ("Chuckle, chortle" → "laughter")."""
    name = display_name.strip().lower()
    return ALIASES.get(name, name.split(",")[0].strip())


@dataclass(frozen=True, slots=True)
class WindowLabel:
    start_s: float
    type: str
    confidence: float


def merge_windows(
    labels: list[WindowLabel], window_s: float = WINDOW_S, hop_s: float = HOP_S
) -> list[AudioEvent]:
    """Joins runs of windows with the same label. Each window stands for the hop around its
    centre, so events are about one hop precise."""
    events: list[AudioEvent] = []
    for w in sorted(labels, key=lambda x: x.start_s):
        centre = w.start_s + window_s / 2
        start, end = max(0.0, centre - hop_s / 2), centre + hop_s / 2
        last = events[-1] if events else None
        if last and last.type == w.type and start - last.end_s < hop_s / 2 + 1e-6:
            events[-1] = AudioEvent(
                last.type, last.start_s, end, max(last.confidence, round(w.confidence, 3))
            )
        else:
            events.append(AudioEvent(w.type, round(start, 3), end, round(w.confidence, 3)))
    return [AudioEvent(e.type, e.start_s, round(e.end_s, 3), e.confidence) for e in events]


class SherpaAudioEventsEngine:
    def __init__(self, manifest: EngineManifest, cache_dir: Path) -> None:
        self.manifest = manifest
        self._cache_dir = cache_dir
        self._tagger: sherpa_onnx.AudioTagging | None = None

    async def load(self) -> None:
        if self._tagger is not None:
            return
        engine_dir = await asyncio.to_thread(ensure_artifacts, self.manifest, self._cache_dir)
        self._tagger = await asyncio.to_thread(self._build, engine_dir)

    @staticmethod
    def _build(engine_dir: Path) -> sherpa_onnx.AudioTagging:
        import os

        import sherpa_onnx as so

        root = engine_dir / ROOT
        if not all((root / f).is_file() for f in FILES):
            with tarfile.open(engine_dir / ARCHIVE, "r:bz2") as tar:
                members = [tar.getmember(f"{ROOT}/{f}") for f in FILES]
                tar.extractall(engine_dir, members=members, filter="data")
        return so.AudioTagging(
            so.AudioTaggingConfig(
                model=so.AudioTaggingModelConfig(
                    ced=str(root / "model.int8.onnx"),
                    num_threads=max(1, min(os.cpu_count() or 4, 4)),
                ),
                labels=str(root / "class_labels_indices.csv"),
                top_k=10,
            )
        )

    async def unload(self) -> None:
        self._tagger = None

    async def detect_events(
        self, audio: AudioChunk, settings: Mapping[str, Any] | None = None
    ) -> list[AudioEvent]:
        if audio.sample_rate != SAMPLE_RATE:
            raise ValueError("audio event detection expects 16 kHz audio; resample first")
        if self._tagger is None:
            raise RuntimeError("engine not loaded")
        threshold = float((settings or {}).get("threshold", DEFAULT_THRESHOLD))
        tagger = self._tagger
        samples = to_array(audio)

        def run() -> list[AudioEvent]:
            window = int(WINDOW_S * SAMPLE_RATE)
            hop = int(HOP_S * SAMPLE_RATE)
            labels: list[WindowLabel] = []
            last_start = max(0, len(samples) - window)
            starts = list(range(0, last_start + 1, hop))
            if starts[-1] != last_start:
                starts.append(last_start)
            for start in starts:
                stream = tagger.create_stream()
                stream.accept_waveform(SAMPLE_RATE, samples[start : start + window])
                for e in tagger.compute(stream):
                    if e.prob < threshold:
                        break  # sorted by probability
                    if e.name.strip().lower() in IGNORED:
                        continue
                    labels.append(WindowLabel(start / SAMPLE_RATE, event_type(e.name), e.prob))
                    break
            return merge_windows(labels)

        return await asyncio.to_thread(run)

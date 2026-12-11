# SPDX-License-Identifier: AGPL-3.0-or-later
"""Joins diarization turns with transcript words: each word gets the speaker it overlaps most."""

from __future__ import annotations

from bisect import bisect_right
from dataclasses import replace

from swar_engine_sdk import SpeakerTurn, WordTiming


def label(speaker: int) -> str:
    return f"speaker_{speaker}"


def assign_speakers(words: list[WordTiming], turns: list[SpeakerTurn]) -> list[WordTiming]:
    """Words outside every turn (diarization trims silence) take the nearest turn's speaker."""
    if not turns:
        return words
    turns = sorted(turns, key=lambda t: t.start_s)
    starts = [t.start_s for t in turns]
    out: list[WordTiming] = []
    for w in words:
        # Candidates: turns that could overlap the word, plus the neighbours either side.
        i = bisect_right(starts, w.end_s)
        lo = max(0, i - 8)
        best, best_overlap, best_gap = None, 0.0, float("inf")
        for t in turns[lo : i + 1]:
            overlap = min(w.end_s, t.end_s) - max(w.start_s, t.start_s)
            gap = max(t.start_s - w.end_s, w.start_s - t.end_s, 0.0)
            if overlap > best_overlap or (best_overlap == 0 and gap < best_gap):
                best, best_overlap, best_gap = t, max(overlap, 0.0), gap
        out.append(replace(w, speaker=label(best.speaker)) if best else w)
    return out

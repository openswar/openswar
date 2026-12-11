# SPDX-License-Identifier: Apache-2.0
"""Text preparation shared by every TTS engine: audio tags and normalization."""

from __future__ import annotations

from .normalize import is_english, normalize_english
from .normalize_hi import normalize_hindi
from .numbers import cardinal, decimal, indian, ordinal, year
from .tags import TAGS, TaggedText, process_tags


def prepare(text: str, *, language: str | None, audio_tags: bool, normalize: bool) -> str:
    """Tags first (so bracketed directions are never spelled out), then normalization."""
    out = process_tags(text, supported=audio_tags).text
    if not normalize:
        return out
    if is_english(out, language):
        return normalize_english(out)
    if is_hindi(out, language):
        return normalize_hindi(out)
    return out


def is_hindi(text: str, language: str | None) -> bool:
    if language:
        return language.lower().split("-")[0] == "hi"
    return not is_english(text, None)


__all__ = [
    "TAGS",
    "TaggedText",
    "cardinal",
    "decimal",
    "indian",
    "is_english",
    "is_hindi",
    "normalize_english",
    "normalize_hindi",
    "ordinal",
    "prepare",
    "process_tags",
    "year",
]

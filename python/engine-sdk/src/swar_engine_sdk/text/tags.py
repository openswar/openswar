# SPDX-License-Identifier: Apache-2.0
"""Audio tags such as ``[whispers]``: canonical names, and removal for engines without them."""

from __future__ import annotations

import re
from dataclasses import dataclass

# Canonical tag → accepted spellings (lower-case). Engines with the "audio_tags" feature get the
# canonical form; their adapters map it to their own dialect.
TAGS: dict[str, tuple[str, ...]] = {
    "whispers": ("whisper", "whispering", "whispered"),
    "laughs": ("laugh", "laughing", "laughter"),
    "chuckles": ("chuckle", "chuckling"),
    "sighs": ("sigh", "sighing"),
    "gasps": ("gasp", "gasping"),
    "coughs": ("cough", "coughing"),
    "clears throat": ("clearing throat",),
    "crying": ("cries", "sobs", "sobbing"),
    "shouting": ("shouts", "yelling", "yells"),
    "excited": ("excitedly",),
    "sad": ("sadly",),
    "angry": ("angrily",),
    "happy": ("happily",),
    "calm": ("calmly",),
    "nervous": ("nervously",),
    "curious": ("curiously",),
    "sarcastic": ("sarcastically",),
    "pause": (),
    "short pause": (),
    "long pause": (),
}
# What engines without tag support say instead of a pause tag.
_PAUSES = {"pause": ",", "short pause": ",", "long pause": "..."}

_ALIASES = {alias: tag for tag, aliases in TAGS.items() for alias in (tag, *aliases)}
_BRACKET = re.compile(r"\[([^\[\]\n]{1,40})\]")
# Unknown bracketed words that still look like a direction ("[softly]", "[in awe]").
_TAG_LIKE = re.compile(r"[^\W\d_]+(?:[ '-][^\W\d_]+){0,3}")


@dataclass(frozen=True)
class TaggedText:
    text: str
    tags: tuple[str, ...]


def _tidy(text: str) -> str:
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r" +([,.;:!?…])", r"\1", text)
    # A pause right after punctuation adds nothing: "end. ..." → "end."
    text = re.sub(r"([,.;:!?…])(?:\s*(?:,|\.\.\.))+", r"\1", text)
    text = re.sub(r"^\s*[,;]\s*", "", text)
    return text.strip()


def process_tags(text: str, *, supported: bool) -> TaggedText:
    """Canonicalizes tags for engines that speak them; otherwise removes them (pauses become
    punctuation). Bracketed text that does not look like a direction is left alone."""
    found: list[str] = []

    def replace(m: re.Match[str]) -> str:
        raw = " ".join(m.group(1).split())
        key = raw.lower()
        tag = _ALIASES.get(key)
        if tag is None and not _TAG_LIKE.fullmatch(raw):
            return m.group(0)
        name = tag or key
        found.append(name)
        if supported:
            return f"[{name}]"
        pause = _PAUSES.get(name)
        return f"{pause} " if pause else " "

    out = _BRACKET.sub(replace, text)
    return TaggedText(out if supported else _tidy(out), tuple(found))

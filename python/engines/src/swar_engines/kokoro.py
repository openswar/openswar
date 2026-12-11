# SPDX-License-Identifier: Apache-2.0
"""Kokoro-82M text-to-speech via kokoro-onnx (CPU-friendly)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Container, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from swar_engine_sdk import (
    AudioChunk,
    EngineManifest,
    SynthesisRequest,
    TextSegment,
    VoicePreset,
    WordTiming,
    ensure_artifacts,
)

from ._audio import to_chunk

if TYPE_CHECKING:
    from kokoro_onnx import Kokoro

DEFAULT_VOICE = "af_heart"

# BCP-47 -> kokoro/espeak language codes.
_LANGS = {
    "en": "en-us",
    "en-us": "en-us",
    "en-gb": "en-gb",
    "es": "es",
    "fr": "fr-fr",
    "hi": "hi",
    "it": "it",
    "ja": "ja",
    "pt": "pt-br",
    "pt-br": "pt-br",
    "zh": "cmn",
}
# Kokoro voice ids start with a language letter: a=US English, b=UK English, e=Spanish, ...
_VOICE_PREFIX_LANG = {
    "a": "en-us",
    "b": "en-gb",
    "e": "es",
    "f": "fr-fr",
    "h": "hi",
    "i": "it",
    "j": "ja",
    "p": "pt-br",
    "z": "cmn",
}

# Voice id prefix -> BCP 47 tag, for listing voices.
_VOICE_PREFIX_BCP47 = {
    "a": "en-US",
    "b": "en-GB",
    "e": "es",
    "f": "fr",
    "h": "hi",
    "i": "it",
    "j": "ja",
    "p": "pt-BR",
    "z": "zh",
}
_GENDER = {"f": "female", "m": "male"}


def describe_voice(voice_id: str) -> VoicePreset:
    """Kokoro ids look like ``af_heart``: language letter, gender letter, name."""
    prefix, _, name = voice_id.partition("_")
    return VoicePreset(
        id=voice_id,
        name=name.replace("_", " ").title() if name else voice_id,
        language=_VOICE_PREFIX_BCP47.get(prefix[:1]),
        gender=_GENDER.get(prefix[1:2]),
    )


def resolve_language(language: str | None, voice: str) -> str:
    if language:
        key = language.lower()
        if key in _LANGS:
            return _LANGS[key]
        base = key.split("-")[0]
        if base in _LANGS:
            return _LANGS[base]
        raise ValueError(f"kokoro-82m does not support language '{language}'")
    return _VOICE_PREFIX_LANG.get(voice[:1], "en-us")


def compose_phonemes(
    segments: Sequence[TextSegment], phonemize: Callable[[str], str], vocab: Container[str]
) -> str:
    """One phoneme string for mixed input: plain segments are phonemized, explicit IPA is kept.

    Characters outside the model vocabulary are dropped; word boundaries in the original text
    become spaces.
    """
    out: list[str] = []
    for seg in segments:
        if seg.phonemes:
            piece = "".join(c for c in seg.phonemes.strip() if c in vocab)
        else:
            piece = phonemize(seg.text) if seg.text.strip() else ""
        if seg.text[:1].isspace():
            out.append(" ")
        out.append(piece)
        if seg.text[-1:].isspace():
            out.append(" ")
    return " ".join("".join(out).split())


def words_from_phonemes(
    text: str, spans: Sequence[tuple[str, float, float]]
) -> tuple[WordTiming, ...]:
    """Word timings from per-phoneme spans: phoneme words are separated by spaces. When the
    phonemizer split or merged words, words are spread over the speech in proportion."""
    groups: list[tuple[float, float]] = []
    current: list[tuple[float, float]] = []
    for phoneme, start, end in [*spans, (" ", 0.0, 0.0)]:
        if phoneme.isspace():
            if current:
                groups.append((current[0][0], current[-1][1]))
                current = []
        else:
            current.append((start, end))
    words = text.split()
    if not words or not groups:
        return ()
    if len(words) == len(groups):
        return tuple(
            WordTiming(word=w, start_s=round(s, 3), end_s=round(e, 3))
            for w, (s, e) in zip(words, groups, strict=True)
        )
    # Lay the groups end to end (dropping pauses), place words by character share, then map
    # each position back to the real timeline.
    lengths = [e - s for s, e in groups]
    total = sum(lengths) or 1.0

    def at(t: float, *, start: bool) -> float:
        # A start on a group boundary belongs to the next group, an end to the previous one.
        for (s, e), length in zip(groups, lengths, strict=True):
            if t < length or (not start and t <= length):
                return s + min(t, e - s)
            t -= length
        return groups[-1][1]

    chars = sum(len(w) for w in words)
    out: list[WordTiming] = []
    pos = 0
    for w in words:
        a = total * pos / chars
        pos += len(w)
        b = total * pos / chars
        out.append(
            WordTiming(
                word=w, start_s=round(at(a, start=True), 3), end_s=round(at(b, start=False), 3)
            )
        )
    return tuple(out)


class KokoroEngine:
    def __init__(self, manifest: EngineManifest, cache_dir: Path) -> None:
        self.manifest = manifest
        self._cache_dir = cache_dir
        self._model: Kokoro | None = None

    async def load(self) -> None:
        if self._model is not None:
            return
        engine_dir = await asyncio.to_thread(ensure_artifacts, self.manifest, self._cache_dir)
        from kokoro_onnx import Kokoro

        self._model = await asyncio.to_thread(
            Kokoro,
            str(engine_dir / "kokoro-v1.0.int8.onnx"),
            str(engine_dir / "voices-v1.0.bin"),
        )

    async def unload(self) -> None:
        self._model = None

    def voices(self) -> list[str]:
        if self._model is None:
            raise RuntimeError("engine not loaded")
        return sorted(self._model.get_voices())

    async def list_voices(self) -> list[VoicePreset]:
        return [describe_voice(v) for v in self.voices()]

    async def synthesize(self, req: SynthesisRequest) -> AudioChunk:
        if self._model is None:
            raise RuntimeError("engine not loaded")
        model = self._model
        voice = req.voice.preset_id or DEFAULT_VOICE
        if voice not in model.get_voices():
            raise ValueError(f"unknown kokoro voice '{voice}'")
        settings: dict[str, Any] = dict(req.settings)
        speed = float(settings.get("speed", 1.0))
        lang = resolve_language(req.language, voice)
        if req.segments:
            tokenizer = model.tokenizer
            text = await asyncio.to_thread(
                compose_phonemes,
                req.segments,
                lambda t: tokenizer.phonemize(t, lang),
                tokenizer.vocab,
            )
            samples, sample_rate, timed = await asyncio.to_thread(
                model.create_timed, text, voice=voice, speed=speed, lang=lang, is_phonemes=True
            )
        else:
            samples, sample_rate, timed = await asyncio.to_thread(
                model.create_timed, req.text, voice=voice, speed=speed, lang=lang
            )
        spans = [(t.phoneme, t.start, t.end) for t in timed]
        return to_chunk(samples, int(sample_rate), words_from_phonemes(req.text, spans))

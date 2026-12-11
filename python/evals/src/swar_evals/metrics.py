# SPDX-License-Identifier: AGPL-3.0-or-later
"""Text and embedding metrics. Pure Python/NumPy so they are fast and dependency-free."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence

import numpy as np

_SPACE = re.compile(r"\s+")


def normalize(text: str) -> str:
    """Lowercase, Unicode-normalize (NFKC), replace punctuation and symbols with spaces
    (keeping apostrophes), collapse whitespace. Letters, digits and combining marks of
    every script survive, so Devanagari vowel signs are kept."""
    text = unicodedata.normalize("NFKC", text).lower().replace("\u2019", "'")
    text = "".join(" " if c != "'" and unicodedata.category(c)[0] in "PS" else c for c in text)
    return _SPACE.sub(" ", text).strip()


def edit_distance(ref: Sequence[str], hyp: Sequence[str]) -> int:
    """Levenshtein distance (substitutions, insertions and deletions all cost 1)."""
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, start=1):
        cur = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, start=1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r != h))
        prev = cur
    return prev[-1]


def wer(reference: str, hypothesis: str) -> float:
    """Word error rate after normalization. An empty reference scores 0 only if the
    hypothesis is empty too."""
    ref, hyp = normalize(reference).split(), normalize(hypothesis).split()
    if not ref:
        return 0.0 if not hyp else 1.0
    return edit_distance(ref, hyp) / len(ref)


def cer(reference: str, hypothesis: str) -> float:
    """Character error rate after normalization, ignoring spaces."""
    ref = list(normalize(reference).replace(" ", ""))
    hyp = list(normalize(hypothesis).replace(" ", ""))
    if not ref:
        return 0.0 if not hyp else 1.0
    return edit_distance(ref, hyp) / len(ref)


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    """Speaker similarity between two embeddings, in [-1, 1]."""
    va, vb = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    denom = float(np.linalg.norm(va) * np.linalg.norm(vb))
    return float(va @ vb / denom) if denom else 0.0

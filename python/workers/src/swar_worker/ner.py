# SPDX-License-Identifier: AGPL-3.0-or-later
"""Names, addresses and other free-form personal data in text (B2.5).

Runs GLiNER PII (`urchade/gliner_multi_pii-v1`, Apache-2.0, multilingual mDeBERTa-v3
backbone) as ONNX with the Hugging Face `tokenizers` library, no PyTorch needed.
`tools/export_gliner.py` makes the files. GLiNER is zero-shot: it scores every span of up
to 12 words against labels given as plain words ("person", "address"), so the same model
covers new labels without retraining.

Text is split into words, prefixed with a prompt of the labels (`<<ENT>> person <<ENT>>
address <<SEP>>`), and scored; spans above the threshold are kept greedily, best first,
without overlaps. Long text is handled in windows of words that overlap, so an entity cut
by one window is seen whole in the next.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import onnxruntime as ort
from tokenizers import Tokenizer

log = logging.getLogger("swar.worker.ner")

WORD = re.compile(r"\w+(?:[-_]\w+)*|\S")
ENT_TOKEN = "<<ENT>>"
SEP_TOKEN = "<<SEP>>"
MAX_WIDTH = 12
WINDOW_WORDS = 200  # well under the model's 384-word / 512-subword limit with the prompt
OVERLAP_WORDS = 30
MODEL_FILES = ("model_quantized.onnx", "model.onnx")
# The model sometimes scores a lone pronoun as a person in repetitive text; a pronoun is
# never a name worth redacting.
PRONOUNS = frozenset(
    {
        "i",
        "me",
        "my",
        "mine",
        "we",
        "us",
        "our",
        "ours",
        "you",
        "your",
        "yours",
        "he",
        "him",
        "his",
        "she",
        "her",
        "hers",
        "they",
        "them",
        "their",
        "theirs",
        "it",
        "its",
    }
)


@dataclass(frozen=True)
class Found:
    label: str
    start: int  # character offsets into the text, end exclusive
    end: int
    score: float


def _sigmoid(x: npt.NDArray[np.float32]) -> npt.NDArray[np.float32]:
    out: npt.NDArray[np.float32] = (1.0 / (1.0 + np.exp(-x))).astype(np.float32)
    return out


class EntityRecognizer:
    def __init__(self, directory: Path, threads: int = 2) -> None:
        model = next((directory / f for f in MODEL_FILES if (directory / f).is_file()), None)
        if model is None:
            raise FileNotFoundError(f"no GLiNER model in {directory}")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        self._session = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
        self._tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self._tokenizer.no_padding()
        self._tokenizer.no_truncation()
        self._inputs = {i.name for i in self._session.get_inputs()}
        log.info("entity recognizer loaded from %s", model.name)

    @staticmethod
    def available(directory: Path) -> bool:
        return (directory / "tokenizer.json").is_file() and any(
            (directory / f).is_file() for f in MODEL_FILES
        )

    def detect(self, text: str, labels: list[str], threshold: float = 0.5) -> list[Found]:
        """Entities of `labels` in `text`, in order, never overlapping."""
        labels = list(dict.fromkeys(label.strip() for label in labels if label.strip()))
        words = [(m.group(), m.start(), m.end()) for m in WORD.finditer(text)]
        if not words or not labels:
            return []
        candidates: list[tuple[float, int, int, str]] = []  # score, first word, last word, label
        start = 0
        while True:
            chunk = words[start : start + WINDOW_WORDS]
            for score, s, e, label in self._score([w for w, _, _ in chunk], labels, threshold):
                candidates.append((score, start + s, start + e, label))
            if start + WINDOW_WORDS >= len(words):
                break
            start += WINDOW_WORDS - OVERLAP_WORDS
        # Best first, no overlaps; the same span seen in two windows is kept once.
        taken: list[tuple[int, int, str, float]] = []
        for score, s, e, label in sorted(candidates, key=lambda c: -c[0]):
            if label == "person" and s == e and words[s][0].lower() in PRONOUNS:
                continue
            if any(s <= te and ts <= e for ts, te, _, _ in taken):
                continue
            taken.append((s, e, label, score))
        return [
            Found(label=label, start=words[s][1], end=words[e][2], score=round(score, 4))
            for s, e, label, score in sorted(taken)
        ]

    def _score(
        self, words: list[str], labels: list[str], threshold: float
    ) -> list[tuple[float, int, int, str]]:
        prompt: list[str] = []
        for label in labels:
            prompt += [ENT_TOKEN, label]
        prompt.append(SEP_TOKEN)
        encoding = self._tokenizer.encode(prompt + words, is_pretokenized=True)
        word_ids = encoding.word_ids
        skip = len(prompt)
        mask: list[int] = []
        previous: int | None = None
        for wid in word_ids:
            first = wid is not None and wid != previous
            mask.append(wid - skip + 1 if first and wid is not None and wid >= skip else 0)
            previous = wid
        n = len(words)
        starts = np.repeat(np.arange(n), MAX_WIDTH)
        ends = starts + np.tile(np.arange(MAX_WIDTH), n)
        feeds: dict[str, Any] = {
            "input_ids": np.array([encoding.ids], dtype=np.int64),
            "attention_mask": np.array([encoding.attention_mask], dtype=np.int64),
            "words_mask": np.array([mask], dtype=np.int64),
            "text_lengths": np.array([[n]], dtype=np.int64),
            "span_idx": np.stack([starts, ends], axis=-1)[None].astype(np.int64),
            "span_mask": (ends < n)[None],
        }
        logits = self._session.run(None, {k: v for k, v in feeds.items() if k in self._inputs})[0]
        probs = _sigmoid(np.asarray(logits[0], dtype=np.float32))  # words x width x labels
        out: list[tuple[float, int, int, str]] = []
        for s, w, c in zip(*np.nonzero(probs > threshold), strict=True):
            e = int(s) + int(w)
            if e < n and int(c) < len(labels):
                out.append((float(probs[s, w, c]), int(s), e, labels[int(c)]))
        return out


def load(directory: Path, mode: str) -> EntityRecognizer | None:
    """`mode`: auto (use the model when it is installed), on (it must be), or off."""
    mode = mode.strip().lower() or "auto"
    if mode == "off":
        return None
    if not EntityRecognizer.available(directory):
        if mode == "on":
            raise SystemExit(f"SWAR_NER=on but no entity model in {directory}")
        log.info("no entity model in %s; names and addresses will not be detected", directory)
        return None
    return EntityRecognizer(directory)

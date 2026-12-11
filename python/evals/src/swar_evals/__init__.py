# SPDX-License-Identifier: AGPL-3.0-or-later
"""Evaluation harness for OpenSwar engines."""

from .metrics import cer, cosine_similarity, normalize, wer

__all__ = ["cer", "cosine_similarity", "normalize", "wer"]

# SPDX-License-Identifier: AGPL-3.0-or-later
import os

import pytest
from swar_engines.faster_whisper import cpu_threads


def test_defaults_to_the_machine_cores_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SWAR_FASTER_WHISPER_CPU_THREADS", raising=False)
    monkeypatch.setattr(os, "cpu_count", lambda: 64)
    assert cpu_threads() == 16
    monkeypatch.setattr(os, "cpu_count", lambda: None)
    assert cpu_threads() == 4


def test_env_override(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SWAR_FASTER_WHISPER_CPU_THREADS", "6")
    assert cpu_threads() == 6
    monkeypatch.setenv("SWAR_FASTER_WHISPER_CPU_THREADS", "zero")
    monkeypatch.setattr(os, "cpu_count", lambda: 2)
    assert cpu_threads() == 2

# SPDX-License-Identifier: Apache-2.0
import pytest
from swar_engines.faster_whisper import model_for


def test_model_comes_from_engine_id(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SWAR_FASTER_WHISPER_MODEL", raising=False)
    assert model_for("faster-whisper-large-v3-turbo") == "large-v3-turbo"
    assert model_for("faster-whisper-medium") == "medium"
    assert model_for("custom") == "large-v3-turbo"
    monkeypatch.setenv("SWAR_FASTER_WHISPER_MODEL", "tiny")
    assert model_for("faster-whisper-medium") == "tiny"

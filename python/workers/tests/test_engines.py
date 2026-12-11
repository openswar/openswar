# SPDX-License-Identifier: AGPL-3.0-or-later
from pathlib import Path

import pytest
from swar_engine_sdk import Capability, Feature, Registry
from swar_worker.engines import EngineManager, EngineUnavailable, InvalidSettings

REGISTRY = Registry.from_dir(Path(__file__).resolve().parents[3] / "models" / "registry")


def manager() -> EngineManager:
    return EngineManager(REGISTRY, Path("/nonexistent"), ["kokoro-82m"])


def test_settings_validated_against_manifest_schema() -> None:
    assert manager().validate_settings("kokoro-82m", '{"speed": 1.5}') == {"speed": 1.5}
    with pytest.raises(InvalidSettings, match="invalid settings"):
        manager().validate_settings("kokoro-82m", '{"speed": 9}')
    with pytest.raises(InvalidSettings):
        manager().validate_settings("kokoro-82m", '{"unknown": 1}')
    with pytest.raises(InvalidSettings):
        manager().validate_settings("kokoro-82m", "[1]")


def test_capability_and_enablement_checks() -> None:
    m = manager()
    assert m.default_for(Capability.TTS) == "kokoro-82m"
    with pytest.raises(EngineUnavailable):
        m.default_for(Capability.STT)
    with pytest.raises(EngineUnavailable):
        EngineManager(REGISTRY, Path("/x"), ["no-such-engine"])


def test_default_for_a_feature() -> None:
    m = EngineManager(
        REGISTRY, Path("/x"), ["faster-whisper-large-v3-turbo", "faster-whisper-medium"]
    )
    assert m.default_for(Capability.STT) == "faster-whisper-large-v3-turbo"
    assert m.default_for(Capability.STT, Feature.TRANSLATION) == "faster-whisper-medium"
    assert not m.supports("faster-whisper-large-v3-turbo", Feature.TRANSLATION)
    only_turbo = EngineManager(REGISTRY, Path("/x"), ["faster-whisper-large-v3-turbo"])
    with pytest.raises(EngineUnavailable, match="stt with translation"):
        only_turbo.default_for(Capability.STT, Feature.TRANSLATION)


async def test_prefetch_loads_then_unloads_each_engine(tmp_path: Path, monkeypatch) -> None:
    from swar_worker import engines as engines_mod

    events: list[str] = []

    class Fake:
        def __init__(self, manifest, cache_dir):
            self.manifest = manifest

        async def load(self):
            events.append(f"load {self.manifest.id}")

        async def unload(self):
            events.append(f"unload {self.manifest.id}")

    monkeypatch.setattr(engines_mod, "load_adapter", lambda manifest: Fake)
    engines = EngineManager(REGISTRY, tmp_path, ["kokoro-82m", "faster-whisper-medium"])
    seen: list[str] = []
    await engines.prefetch(seen.append)
    assert seen == ["kokoro-82m", "faster-whisper-medium"]
    assert events == [
        "load kokoro-82m",
        "unload kokoro-82m",
        "load faster-whisper-medium",
        "unload faster-whisper-medium",
    ]
    assert all(not loaded for _, loaded in engines.manifests())

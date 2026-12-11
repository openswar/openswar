# SPDX-License-Identifier: Apache-2.0
from pathlib import Path

import pytest
from pydantic import ValidationError
from swar_engine_sdk import AudioChunk, Capability, EngineManifest, Registry, RegistryError

REPO_REGISTRY = Path(__file__).resolve().parents[3] / "models" / "registry"
VERIFIED = {
    "verified": True,
    "verified_on": "2026-12-04",
    "evidence": [
        {"applies_to": "code", "source": "github", "repo": "acme/engine"},
        {"applies_to": "weights", "source": "huggingface", "repo": "acme/weights"},
    ],
}


def manifest(**overrides: object) -> EngineManifest:
    data: dict[str, object] = {
        "id": "test-engine",
        "name": "Test",
        "version": "1",
        "capabilities": ["tts"],
        "runtime": "onnx",
        "adapter": "pkg.mod:Cls",
        "licensing": {
            "code": {"spdx": "MIT", "commercial_use": True},
            "weights": {"spdx": "Apache-2.0", "commercial_use": True},
            **VERIFIED,
        },
    }
    data.update(overrides)
    return EngineManifest.model_validate(data)


def test_repo_manifests_are_valid() -> None:
    registry = Registry.from_dir(REPO_REGISTRY)
    assert registry.with_capability(Capability.TTS)
    assert registry.with_capability(Capability.STT)


def test_non_commercial_weights_fail_default_policy() -> None:
    m = manifest(
        licensing={
            "code": {"spdx": "MIT", "commercial_use": True},
            "weights": {"spdx": "CC-BY-NC-4.0", "commercial_use": False},
            **VERIFIED,
        }
    )
    violations = Registry([m]).check_default_policy(["test-engine"])
    assert [v.reason for v in violations] == ["weights or code not commercial"]


def test_unverified_license_fails_default_policy() -> None:
    m = manifest(licensing={"code": {"spdx": "MIT", "commercial_use": True}, "verified": False})
    violations = Registry([m]).check_default_policy(["test-engine"])
    assert [v.reason for v in violations] == ["license not verified by maintainer"]


def test_remote_engine_without_weights_is_commercial() -> None:
    m = manifest(runtime="remote", licensing={"code": {"spdx": "MIT", "commercial_use": True}})
    assert m.commercially_usable


def test_rejects_unknown_fields_and_bad_settings_schema() -> None:
    with pytest.raises(ValidationError):
        manifest(unexpected=True)
    with pytest.raises(ValidationError):
        manifest(settings_schema={"type": "array"})


def test_duplicate_ids_rejected() -> None:
    with pytest.raises(RegistryError):
        Registry([manifest(), manifest()])


def test_manifest_id_must_match_filename(tmp_path: Path) -> None:
    (tmp_path / "other-name.yaml").write_text(
        (REPO_REGISTRY / "kokoro-82m.yaml").read_text(), encoding="utf-8"
    )
    with pytest.raises(RegistryError, match="must match file name"):
        Registry.from_dir(tmp_path)


def test_audio_chunk_duration() -> None:
    one_second = AudioChunk(pcm=b"\x00" * 4 * 16000, sample_rate=16000)
    assert one_second.duration_s == 1.0

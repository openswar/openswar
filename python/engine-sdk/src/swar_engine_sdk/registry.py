# SPDX-License-Identifier: Apache-2.0
"""Load and validate engine manifests; enforce the default-engine license policy."""

from __future__ import annotations

import importlib
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import yaml
from pydantic import ValidationError

from .manifest import Capability, EngineManifest


class RegistryError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class PolicyViolation:
    engine_id: str
    reason: str


class Registry:
    def __init__(self, manifests: Iterable[EngineManifest]) -> None:
        self._by_id: dict[str, EngineManifest] = {}
        for m in manifests:
            if m.id in self._by_id:
                raise RegistryError(f"duplicate engine id: {m.id}")
            self._by_id[m.id] = m

    @classmethod
    def from_dir(cls, path: Path) -> Registry:
        manifests: list[EngineManifest] = []
        errors: list[str] = []
        for file in sorted(path.glob("*.yaml")):
            try:
                data = yaml.safe_load(file.read_text(encoding="utf-8"))
                manifest = EngineManifest.model_validate(data)
            except (yaml.YAMLError, ValidationError) as exc:
                errors.append(f"{file.name}: {exc}")
                continue
            if manifest.id != file.stem:
                errors.append(f"{file.name}: id '{manifest.id}' must match file name")
                continue
            manifests.append(manifest)
        if errors:
            raise RegistryError("invalid manifests:\n" + "\n".join(errors))
        return cls(manifests)

    def get(self, engine_id: str) -> EngineManifest:
        try:
            return self._by_id[engine_id]
        except KeyError:
            raise RegistryError(f"unknown engine: {engine_id}") from None

    def all(self) -> list[EngineManifest]:
        return list(self._by_id.values())

    def with_capability(self, cap: Capability) -> list[EngineManifest]:
        return [m for m in self._by_id.values() if cap in m.capabilities]

    def check_default_policy(self, default_ids: Iterable[str]) -> list[PolicyViolation]:
        """Defaults must be commercially usable and have verified licenses (ADR-0001)."""
        violations: list[PolicyViolation] = []
        for engine_id in default_ids:
            m = self.get(engine_id)
            if not m.commercially_usable:
                violations.append(PolicyViolation(engine_id, "weights or code not commercial"))
            if not m.licensing.verified:
                violations.append(PolicyViolation(engine_id, "license not verified by maintainer"))
        return violations


def load_adapter(manifest: EngineManifest) -> type:
    """Import the adapter class declared as 'module:Class'."""
    module_name, _, class_name = manifest.adapter.partition(":")
    if not class_name:
        raise RegistryError(f"{manifest.id}: adapter must be 'module:Class'")
    module = importlib.import_module(module_name)
    adapter = getattr(module, class_name, None)
    if not isinstance(adapter, type):
        raise RegistryError(f"{manifest.id}: {manifest.adapter} is not a class")
    return adapter

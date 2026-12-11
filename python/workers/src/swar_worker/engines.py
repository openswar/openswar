# SPDX-License-Identifier: AGPL-3.0-or-later
"""Engine lifecycle: lazy loading, per-engine concurrency limits, settings validation."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import jsonschema
from swar_engine_sdk import (
    Capability,
    EngineManifest,
    Feature,
    Registry,
    RegistryError,
    load_adapter,
)


class EngineUnavailable(Exception):
    pass


class InvalidSettings(ValueError):
    pass


@dataclass
class _Slot:
    manifest: EngineManifest
    instance: Any = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    semaphore: asyncio.Semaphore = field(default_factory=lambda: asyncio.Semaphore(1))


class EngineManager:
    def __init__(
        self, registry: Registry, cache_dir: Path, enabled: list[str], concurrency: int = 1
    ) -> None:
        self._cache_dir = cache_dir
        self._slots: dict[str, _Slot] = {}
        for engine_id in enabled:
            try:
                manifest = registry.get(engine_id)
            except RegistryError as exc:
                raise EngineUnavailable(str(exc)) from exc
            self._slots[engine_id] = _Slot(manifest, semaphore=asyncio.Semaphore(concurrency))

    def manifests(self) -> list[tuple[EngineManifest, bool]]:
        return [(s.manifest, s.instance is not None) for s in self._slots.values()]

    def _slot(self, engine_id: str, capability: Capability) -> _Slot:
        slot = self._slots.get(engine_id)
        if slot is None:
            raise EngineUnavailable(f"engine '{engine_id}' is not enabled on this worker")
        if capability not in slot.manifest.capabilities:
            raise EngineUnavailable(f"engine '{engine_id}' does not support {capability.value}")
        return slot

    def default_for(self, capability: Capability, feature: Feature | None = None) -> str:
        for engine_id, slot in self._slots.items():
            if capability in slot.manifest.capabilities and (
                feature is None or feature in slot.manifest.features
            ):
                return engine_id
        wanted = f"{capability.value} with {feature.value}" if feature else capability.value
        raise EngineUnavailable(f"no enabled engine supports {wanted}")

    def supports(self, engine_id: str, feature: Feature) -> bool:
        slot = self._slots.get(engine_id)
        return slot is not None and feature in slot.manifest.features

    def validate_settings(self, engine_id: str, settings_json: str) -> dict[str, Any]:
        slot = self._slots.get(engine_id)
        if slot is None:
            raise EngineUnavailable(f"engine '{engine_id}' is not enabled on this worker")
        try:
            settings = json.loads(settings_json) if settings_json else {}
        except json.JSONDecodeError as exc:
            raise InvalidSettings(f"settings must be a JSON object: {exc}") from exc
        if not isinstance(settings, dict):
            raise InvalidSettings("settings must be a JSON object")
        try:
            jsonschema.validate(settings, slot.manifest.settings_schema)
        except jsonschema.ValidationError as exc:
            raise InvalidSettings(f"invalid settings: {exc.message}") from exc
        return settings

    async def acquire(
        self, engine_id: str, capability: Capability
    ) -> tuple[Any, asyncio.Semaphore]:
        """Return the loaded engine instance and the semaphore guarding it."""
        slot = self._slot(engine_id, capability)
        if slot.instance is None:
            async with slot.lock:
                if slot.instance is None:
                    adapter = load_adapter(slot.manifest)
                    instance = adapter(slot.manifest, self._cache_dir)
                    await instance.load()
                    slot.instance = instance
        return slot.instance, slot.semaphore

    async def warm(self) -> None:
        for engine_id, slot in self._slots.items():
            await self.acquire(engine_id, slot.manifest.capabilities[0])

    async def prefetch(self, on_engine: Callable[[str], None] | None = None) -> None:
        """Download every engine's weights, loading one engine at a time and unloading it
        again, so peak memory stays at the largest single engine."""
        for engine_id, slot in self._slots.items():
            if on_engine:
                on_engine(engine_id)
            loaded = slot.instance is not None
            await self.acquire(engine_id, slot.manifest.capabilities[0])
            if not loaded and slot.instance is not None:
                async with slot.lock:
                    await slot.instance.unload()
                    slot.instance = None

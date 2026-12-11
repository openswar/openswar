# SPDX-License-Identifier: Apache-2.0
"""CI gate: every manifest must be valid, and every default engine must be commercially usable
with a verified license (ADR-0001). Exit code 1 on any violation."""

import sys
from pathlib import Path

import yaml
from swar_engine_sdk import Registry, RegistryError

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    try:
        registry = Registry.from_dir(ROOT / "models" / "registry")
    except RegistryError as exc:
        print(exc, file=sys.stderr)
        return 1
    config = yaml.safe_load((ROOT / "models" / "defaults.yaml").read_text()) or {}
    ids = list(config.get("defaults") or []) + list(config.get("candidates") or [])
    try:
        for engine_id in ids:
            registry.get(engine_id)
    except RegistryError as exc:
        print(exc, file=sys.stderr)
        return 1
    violations = registry.check_default_policy(config.get("defaults") or [])
    for v in violations:
        print(f"POLICY: {v.engine_id}: {v.reason}", file=sys.stderr)
    n_defaults = len(config.get("defaults") or [])
    print(f"{len(registry.all())} manifests valid; {n_defaults} defaults checked")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())

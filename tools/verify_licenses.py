# SPDX-License-Identifier: Apache-2.0
"""Re-check every manifest's declared licenses against upstream metadata.

GitHub: the repository license detected by GitHub (SPDX id).
Hugging Face: the ``license`` field of the model card.
ModelScope: the model's ``License`` field (a name such as "Apache License 2.0").

Run weekly in CI (network required). Exit 1 when an upstream license no longer matches
what the manifest declares, so a relicensed model can never silently stay a default.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from collections.abc import Callable
from pathlib import Path

from swar_engine_sdk import Registry
from swar_engine_sdk.manifest import EngineManifest, LicenseEvidence

ROOT = Path(__file__).resolve().parents[1]
Fetch = Callable[[str], dict[str, object]]


def _http_json(url: str) -> dict[str, object]:
    headers = {"User-Agent": "swar-license-check"}
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {token}"  # avoids anonymous rate limits in CI
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.load(resp)
    return data if isinstance(data, dict) else {}


# ModelScope reports license names rather than SPDX ids.
MODELSCOPE_NAMES = {
    "apache license 2.0": "Apache-2.0",
    "apache-2.0": "Apache-2.0",
    "mit": "MIT",
    "mit license": "MIT",
    "cc-by-4.0": "CC-BY-4.0",
    "cc-by-nc-4.0": "CC-BY-NC-4.0",
}


def upstream_license(evidence: LicenseEvidence, fetch: Fetch = _http_json) -> str | None:
    if evidence.source == "modelscope":
        data = fetch(f"https://modelscope.cn/api/v1/models/{evidence.repo}")
        info = data.get("Data")
        name = info.get("License") if isinstance(info, dict) else None
        return MODELSCOPE_NAMES.get(str(name).strip().lower(), str(name)) if name else None
    if evidence.source == "github":
        data = fetch(f"https://api.github.com/repos/{evidence.repo}/license")
        lic = data.get("license")
        return str(lic.get("spdx_id")) if isinstance(lic, dict) and lic.get("spdx_id") else None
    data = fetch(f"https://huggingface.co/api/models/{evidence.repo}")
    card = data.get("cardData")
    value = card.get("license") if isinstance(card, dict) else None
    return str(value) if value else None


def check(manifest: EngineManifest, fetch: Fetch = _http_json) -> list[str]:
    problems: list[str] = []
    lic = manifest.licensing
    for ev in lic.evidence:
        declared_license = lic.code if ev.applies_to == "code" else lic.weights
        if declared_license is None:
            problems.append(f"{manifest.id}: evidence for {ev.applies_to} but none declared")
            continue
        declared = ev.spdx or declared_license.spdx
        if ev.spdx and ev.spdx not in declared_license.spdx:
            problems.append(
                f"{manifest.id}: evidence names {ev.spdx}, not part of {declared_license.spdx}"
            )
            continue
        try:
            found = upstream_license(ev, fetch)
        except Exception as exc:  # network errors are reported, not fatal per item
            problems.append(f"{manifest.id}: {ev.source}:{ev.repo}: lookup failed ({exc})")
            continue
        if found is None or found.lower() != declared.lower():
            problems.append(
                f"{manifest.id}: {ev.applies_to} declared {declared}, "
                f"{ev.source}:{ev.repo} says {found or 'nothing'}"
            )
    return problems


def main() -> int:
    registry = Registry.from_dir(ROOT / "models" / "registry")
    problems = [p for m in registry.all() for p in check(m)]
    for p in problems:
        print(f"LICENSE: {p}", file=sys.stderr)
    checked = sum(len(m.licensing.evidence) for m in registry.all())
    print(f"{checked} license sources checked, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())

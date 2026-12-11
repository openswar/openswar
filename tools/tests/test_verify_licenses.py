# SPDX-License-Identifier: Apache-2.0
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from swar_engine_sdk.manifest import EngineManifest, Licensing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_licenses import check


def manifest(**licensing: Any) -> EngineManifest:
    return EngineManifest.model_validate(
        {
            "schema_version": 1,
            "id": "demo",
            "name": "Demo",
            "version": "1",
            "capabilities": ["tts"],
            "runtime": "onnx",
            "licensing": {
                "code": {"spdx": "MIT", "commercial_use": True},
                "weights": {"spdx": "Apache-2.0", "commercial_use": True},
                **licensing,
            },
            "settings_schema": {"type": "object"},
            "adapter": "x:Y",
        }
    )


EVIDENCE = [
    {"applies_to": "code", "source": "github", "repo": "acme/demo"},
    {"applies_to": "weights", "source": "huggingface", "repo": "acme/demo-weights"},
]


def fake_fetch(github: str | None, hf: str | None) -> Callable[[str], dict[str, object]]:
    def fetch(url: str) -> dict[str, object]:
        if "api.github.com" in url:
            return {"license": {"spdx_id": github}} if github else {}
        return {"cardData": {"license": hf}} if hf else {}

    return fetch


def test_matching_upstream_licenses_pass() -> None:
    m = manifest(verified=True, verified_on="2026-12-04", evidence=EVIDENCE)
    assert check(m, fake_fetch("MIT", "apache-2.0")) == []


def test_relicensed_weights_are_reported() -> None:
    m = manifest(verified=True, verified_on="2026-12-04", evidence=EVIDENCE)
    problems = check(m, fake_fetch("MIT", "cc-by-nc-4.0"))
    assert problems == [
        "demo: weights declared Apache-2.0, huggingface:acme/demo-weights says cc-by-nc-4.0"
    ]


def test_missing_upstream_license_is_reported() -> None:
    m = manifest(evidence=EVIDENCE)
    assert any("says nothing" in p for p in check(m, fake_fetch(None, "apache-2.0")))


@pytest.mark.parametrize(
    "licensing",
    [
        {"verified": True, "evidence": EVIDENCE},  # no date
        {"verified": True, "verified_on": "2026-12-04", "evidence": EVIDENCE[:1]},  # no weights
    ],
)
def test_verified_requires_date_and_full_evidence(licensing: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Licensing.model_validate(
            {
                "code": {"spdx": "MIT", "commercial_use": True},
                "weights": {"spdx": "Apache-2.0", "commercial_use": True},
                **licensing,
            }
        )


def test_modelscope_and_per_source_licenses() -> None:
    m = manifest(
        weights={"spdx": "MIT AND Apache-2.0", "commercial_use": True},
        verified=True,
        verified_on="2026-12-05",
        evidence=[
            {"applies_to": "code", "source": "github", "repo": "acme/demo"},
            {"applies_to": "weights", "source": "huggingface", "repo": "acme/seg", "spdx": "MIT"},
            {
                "applies_to": "weights",
                "source": "modelscope",
                "repo": "acme/embed",
                "spdx": "Apache-2.0",
            },
        ],
    )

    def fetch(url: str) -> dict[str, object]:
        if "api.github.com" in url:
            return {"license": {"spdx_id": "MIT"}}
        if "modelscope.cn" in url:
            return {"Data": {"License": "Apache License 2.0"}}
        return {"cardData": {"license": "mit"}}

    assert check(m, fetch) == []

    def relicensed(url: str) -> dict[str, object]:
        if "modelscope.cn" in url:
            return {"Data": {"License": "CC-BY-NC-4.0"}}
        return fetch(url)

    assert check(m, relicensed) == [
        "demo: weights declared Apache-2.0, modelscope:acme/embed says CC-BY-NC-4.0"
    ]


def test_evidence_license_must_be_part_of_declared() -> None:
    m = manifest(
        evidence=[
            {"applies_to": "code", "source": "github", "repo": "acme/demo"},
            {"applies_to": "weights", "source": "huggingface", "repo": "acme/w", "spdx": "GPL-3.0"},
        ]
    )
    assert check(m, fake_fetch("MIT", "apache-2.0")) == [
        "demo: evidence names GPL-3.0, not part of Apache-2.0"
    ]

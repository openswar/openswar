# SPDX-License-Identifier: Apache-2.0
"""Download and verify engine artifacts (model weights, voice packs).

Files land in ``<cache_dir>/<engine_id>/<artifact name>``. Downloads go to a
temporary file and are renamed only after the SHA-256 matches, so a partial or
tampered file is never used.
"""

from __future__ import annotations

import hashlib
import os
import tempfile
import urllib.request
from pathlib import Path

from .manifest import Artifact, EngineManifest

_CHUNK = 1 << 20


class ArtifactError(Exception):
    pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(_CHUNK):
            h.update(block)
    return h.hexdigest()


def _verified(path: Path, artifact: Artifact) -> bool:
    if not path.is_file():
        return False
    return artifact.sha256 is None or sha256_file(path) == artifact.sha256


def _download(artifact: Artifact, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=dest.parent, prefix=f".{dest.name}.")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as out, urllib.request.urlopen(str(artifact.url)) as resp:
            while block := resp.read(_CHUNK):
                out.write(block)
        if artifact.sha256 is not None and sha256_file(tmp) != artifact.sha256:
            raise ArtifactError(f"checksum mismatch for {artifact.name} from {artifact.url}")
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def ensure_artifacts(manifest: EngineManifest, cache_dir: Path, *, offline: bool = False) -> Path:
    """Make sure every artifact of ``manifest`` is present and verified; return its directory."""
    engine_dir = cache_dir / manifest.id
    for artifact in manifest.artifacts:
        path = engine_dir / artifact.name
        if _verified(path, artifact):
            continue
        if offline:
            raise ArtifactError(f"{manifest.id}: {artifact.name} missing and offline mode is on")
        _download(artifact, path)
    return engine_dir

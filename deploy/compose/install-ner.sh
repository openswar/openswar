#!/usr/bin/env bash
# Exports the GLiNER PII entity model (Apache-2.0) to ONNX and installs it into the worker's
# models volume, then restarts the worker so names and addresses are detected and redacted.
# Needs `uv` and a running stack (`docker compose --profile app up -d`).
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
uv run ../../tools/export_gliner.py --out "$tmp/gliner-pii"
docker compose --profile app cp "$tmp/gliner-pii" worker:/models/
docker compose --profile app restart worker
echo "Entity model installed. Names and addresses are now detected (person, address)."

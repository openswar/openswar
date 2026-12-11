#!/usr/bin/env bash
# Exports the AudioSeal watermark models (MIT) to ONNX and installs them into the worker's
# models volume, then restarts the worker so generated speech carries the watermark.
# Needs `uv` and a running stack (`docker compose --profile app up -d`).
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
uv run ../../tools/export_audioseal.py --out "$tmp/audioseal"
docker compose --profile app cp "$tmp/audioseal" worker:/models/
docker compose --profile app restart worker
echo "Watermark models installed. Speech responses now carry x-swar-watermarked: true."

#!/usr/bin/env bash
# Regenerates Python gRPC stubs from proto/. CI fails if the output drifts.
set -euo pipefail
cd "$(dirname "$0")/.."
out=python/workers/src/swar_worker/_proto
uv run python -m grpc_tools.protoc -I proto/swar/inference/v1 \
  --python_out="$out" --pyi_out="$out" --grpc_python_out="$out" \
  proto/swar/inference/v1/inference.proto
# grpc_tools emits absolute imports; make them package-relative.
sed -i.bak 's/^import inference_pb2 as/from . import inference_pb2 as/' "$out/inference_pb2_grpc.py"
rm -f "$out"/*.bak

# SPDX-License-Identifier: AGPL-3.0-or-later
# CPU inference worker. GPU variants (CUDA/ROCm) are separate targets (track E9).
FROM python:3.12-slim-bookworm AS build
COPY --from=ghcr.io/astral-sh/uv:0.11.23 /uv /usr/local/bin/uv
# Build the venv at its final path: console-script shebangs embed it.
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /repo
COPY pyproject.toml uv.lock .python-version ./
COPY python python
RUN uv sync --locked --no-dev --no-editable --package swar-worker

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng libsndfile1 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 swar
COPY --from=build /opt/venv /opt/venv
COPY models/registry /app/models/registry
ENV PATH=/opt/venv/bin:$PATH \
    SWAR_REGISTRY_DIR=/app/models/registry \
    SWAR_MODELS_DIR=/models \
    SWAR_WORKER_LISTEN=0.0.0.0:50051 \
    HF_HOME=/models/hf
RUN mkdir -p /models && chown swar:swar /models
USER swar
VOLUME /models
EXPOSE 50051
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import socket; socket.create_connection(('127.0.0.1', 50051), 2)"]
CMD ["swar-worker"]

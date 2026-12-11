# SPDX-License-Identifier: AGPL-3.0-or-later
"""Run an inference worker.

Environment:
  SWAR_WORKER_LISTEN   address to bind (default 127.0.0.1:50051)
  SWAR_REGISTRY_DIR    engine manifests (default ./models/registry)
  SWAR_MODELS_DIR      weights cache (default ~/.cache/swar/models)
  SWAR_WATERMARK       auto (default: watermark generated speech when the AudioSeal models
                       in $SWAR_MODELS_DIR/audioseal exist), on (they must), or off
  SWAR_WATERMARK_MESSAGE  16-bit message as 4 hex digits (default 5357)
  SWAR_NER             auto (default: detect names and addresses when the GLiNER model in
                       $SWAR_MODELS_DIR/gliner-pii exists), on (it must), or off
  SWAR_ENGINES         comma-separated engine ids to serve
  SWAR_ENGINE_CONCURRENCY  concurrent requests per engine (default 1)
  SWAR_WARM            "1" to load every engine at startup

`swar-worker prefetch` downloads every enabled engine's weights into the cache and exits,
so the first request does not wait on a download.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import sys
import time
from pathlib import Path

from swar_engine_sdk import Registry

from .engines import EngineManager
from .ner import load as load_ner
from .server import build_server
from .watermark import DEFAULT_MESSAGE, load

DEFAULT_ENGINES = (
    "kokoro-82m,faster-whisper-large-v3-turbo,faster-whisper-medium,sherpa-diarization,"
    "sherpa-audio-events,sherpa-denoise"
)


def _cache() -> Path:
    return Path(os.environ.get("SWAR_MODELS_DIR", Path.home() / ".cache" / "swar" / "models"))


def _engines() -> tuple[EngineManager, list[str]]:
    registry = Registry.from_dir(Path(os.environ.get("SWAR_REGISTRY_DIR", "models/registry")))
    enabled = [e.strip() for e in os.environ.get("SWAR_ENGINES", DEFAULT_ENGINES).split(",")]
    enabled = [e for e in enabled if e]
    concurrency = int(os.environ.get("SWAR_ENGINE_CONCURRENCY", "1"))
    return EngineManager(registry, _cache(), enabled, concurrency), enabled


async def prefetch() -> None:
    engines, enabled = _engines()
    started = time.monotonic()
    count = len(enabled)

    def report(engine_id: str) -> None:
        index = enabled.index(engine_id) + 1
        print(f"[{index}/{count}] {engine_id}", flush=True)

    await engines.prefetch(report)
    print(f"models ready in {time.monotonic() - started:.0f}s", flush=True)


async def serve() -> None:
    engines, enabled = _engines()
    cache = _cache()
    if os.environ.get("SWAR_WARM") == "1":
        await engines.warm()

    listen = os.environ.get("SWAR_WORKER_LISTEN", "127.0.0.1:50051")
    message = int(os.environ.get("SWAR_WATERMARK_MESSAGE") or f"{DEFAULT_MESSAGE:04x}", 16)
    watermarker = load(cache / "audioseal", os.environ.get("SWAR_WATERMARK", "auto"), message)
    recognizer = load_ner(cache / "gliner-pii", os.environ.get("SWAR_NER", "auto"))
    server, _port = build_server(engines, listen, watermarker, recognizer)
    await server.start()
    logging.getLogger("swar.worker").info("listening on %s, engines=%s", listen, enabled)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    await server.stop(grace=5)


def main() -> None:
    logging.basicConfig(level=os.environ.get("SWAR_LOG_LEVEL", "INFO").upper())
    if sys.argv[1:] == ["prefetch"]:
        asyncio.run(prefetch())
    else:
        asyncio.run(serve())


if __name__ == "__main__":
    main()

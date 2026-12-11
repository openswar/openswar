# SPDX-License-Identifier: AGPL-3.0-or-later
"""``swar-eval roundtrip``: run the TTS -> STT round trip and write JSON + Markdown reports.

Exit code 2 when a quality gate (``--max-wer``, ``--max-rtf``) fails, so CI can track
regressions nightly.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

from swar_engine_sdk import AudioChunk, Registry
from swar_worker.audio_io import decode_to_mono
from swar_worker.engines import EngineManager

from .roundtrip import run_roundtrip, to_markdown

REPO = Path(__file__).resolve().parents[4]
DATA = Path(__file__).resolve().parents[2] / "data"


def _sentences(path: Path) -> list[str]:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="swar-eval")
    sub = p.add_subparsers(dest="command", required=True)
    rt = sub.add_parser("roundtrip", help="TTS -> STT intelligibility, latency and RTF")
    rt.add_argument("--tts", default="kokoro-82m")
    rt.add_argument("--stt", default="faster-whisper-large-v3-turbo")
    rt.add_argument("--voice", default="af_heart")
    rt.add_argument("--language", default="en-US")
    rt.add_argument("--sentences", type=Path, default=DATA / "smoke-en.txt")
    rt.add_argument("--limit", type=int, default=0, help="Only the first N sentences")
    rt.add_argument("--out", type=Path, default=Path("eval-reports"))
    rt.add_argument("--max-wer", type=float, default=None)
    rt.add_argument("--max-rtf", type=float, default=None, help="Gate on the TTS RTF")
    rt.add_argument(
        "--speaker-engine",
        default="sherpa-diarization",
        help="Speaker-embedding engine for similarity ('' to skip)",
    )
    rt.add_argument(
        "--reference",
        type=Path,
        default=None,
        help="Reference voice clip; without one, similarity is to the first sentence",
    )
    rt.add_argument("--min-similarity", type=float, default=None)
    rt.add_argument(
        "--registry",
        type=Path,
        default=Path(os.environ.get("SWAR_REGISTRY_DIR", REPO / "models" / "registry")),
    )
    rt.add_argument(
        "--models",
        type=Path,
        default=Path(os.environ.get("SWAR_MODELS_DIR", Path.home() / ".cache" / "swar" / "models")),
    )
    args = p.parse_args(argv)

    sentences = _sentences(args.sentences)
    if args.limit:
        sentences = sentences[: args.limit]
    enabled = [args.tts, args.stt] + ([args.speaker_engine] if args.speaker_engine else [])
    engines = EngineManager(Registry.from_dir(args.registry), args.models, enabled)
    reference = None
    if args.reference:
        samples = decode_to_mono(args.reference.read_bytes(), 16_000)
        reference = AudioChunk(pcm=samples.astype("<f4").tobytes(), sample_rate=16_000)
    report = asyncio.run(
        run_roundtrip(
            engines,
            sentences,
            tts_engine=args.tts,
            stt_engine=args.stt,
            voice=args.voice,
            language=args.language,
            speaker_engine=args.speaker_engine or None,
            reference=reference,
        )
    )

    args.out.mkdir(parents=True, exist_ok=True)
    stem = f"roundtrip-{args.tts}-{args.stt}"
    (args.out / f"{stem}.json").write_text(
        json.dumps(report.to_dict(), indent=2, ensure_ascii=False)
    )
    markdown = to_markdown(report)
    (args.out / f"{stem}.md").write_text(markdown, encoding="utf-8")
    print(markdown)

    summary = report.summary()
    failures = []
    if args.max_wer is not None and (summary["wer"] or 0) > args.max_wer:
        failures.append(f"WER {summary['wer']} > {args.max_wer}")
    if args.max_rtf is not None and (summary["tts_rtf"] or 0) > args.max_rtf:
        failures.append(f"TTS RTF {summary['tts_rtf']} > {args.max_rtf}")
    similarity = summary["speaker_similarity"]
    if args.min_similarity is not None and (similarity is None or similarity < args.min_similarity):
        failures.append(f"speaker similarity {similarity} < {args.min_similarity}")
    for f in failures:
        print(f"GATE FAILED: {f}", file=sys.stderr)
    return 2 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

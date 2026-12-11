# SPDX-License-Identifier: Apache-2.0
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["gliner>=0.2.20", "onnx>=1.16", "onnxruntime>=1.18", "numpy"]
# ///
"""Exports GLiNER PII (urchade/gliner_multi_pii-v1, Apache-2.0) to ONNX for the worker.

    uv run tools/export_gliner.py --out ~/.cache/swar/models/gliner-pii

Writes model_quantized.onnx (about 580 MB), tokenizer.json and gliner_config.json, and
checks that the worker's own torch-free recognizer finds the same entities as GLiNER.
Only the embedding table (a third of the weights) is stored as int8. Integer matrix
multiplication is not safe for this model: ONNX Runtime's default dynamic quantization stops
it finding anything, and even per-channel MatMul quantization, fine on macOS, loses most
entities on Linux arm64. Embedding lookups dequantize exactly, so results match float32 on
every platform.
torch is only needed here, not in the worker.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("NO_TORCH_COMPILE", "1")

from gliner import GLiNER
from onnxruntime.quantization import QuantType, quantize_dynamic

MODEL = "urchade/gliner_multi_pii-v1"
LABELS = ["person", "address"]
SAMPLES = [
    "Hi, this is Priya Sharma calling from 221B Baker Street, London.",
    "my name is ankit gupta and I live at flat 4 b, sector 21, gurgaon, haryana 122001.",
    "Bonjour, je m'appelle Marie Dubois et j'habite 12 rue de la Paix, Paris.",
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    out: Path = parser.parse_args().out.expanduser()
    out.mkdir(parents=True, exist_ok=True)

    model = GLiNER.from_pretrained(MODEL)
    with tempfile.TemporaryDirectory() as tmp:
        model.export_to_onnx(tmp, quantize=False)
        for name in ("tokenizer.json", "gliner_config.json"):
            (out / name).write_bytes((Path(tmp) / name).read_bytes())
        quantize_dynamic(
            str(Path(tmp) / "model.onnx"),
            str(out / "model_quantized.onnx"),
            weight_type=QuantType.QInt8,
            op_types_to_quantize=["Gather"],
        )

    # The worker's recognizer must agree with GLiNER on what it finds.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python/workers/src"))
    from swar_worker.ner import EntityRecognizer

    ours = EntityRecognizer(out)
    for text in SAMPLES:
        want = {
            (e["label"], e["text"]) for e in model.predict_entities(text, LABELS, threshold=0.5)
        }
        got = {(f.label, text[f.start : f.end]) for f in ours.detect(text, LABELS)}
        if want != got:
            raise SystemExit(f"mismatch on {text!r}: GLiNER {sorted(want)}, worker {sorted(got)}")

    sums = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(out.iterdir())
        if p.suffix in {".onnx", ".json"} and p.name != "checksums.json"
    }
    (out / "checksums.json").write_text(json.dumps(sums, indent=2) + "\n")
    print(f"wrote {out}; worker matches GLiNER on {len(SAMPLES)} samples")


if __name__ == "__main__":
    main()

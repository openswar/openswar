# SPDX-License-Identifier: Apache-2.0
# /// script
# requires-python = ">=3.11"
# dependencies = ["torch>=2.4", "audioseal>=0.2", "onnx>=1.16", "onnxruntime>=1.18", "numpy"]
# ///
"""Exports Meta's AudioSeal watermark models (MIT code and weights) to ONNX for the worker.

    uv run tools/export_audioseal.py --out ~/.cache/swar/models/audioseal

Writes generator.onnx and detector.onnx, each fixed at a 5 second window of 16 kHz mono audio
(tracing bakes the length in; the worker slides the window over longer audio), and checks both
against the PyTorch models before finishing. torch is only needed here, not in the worker.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

# Must be set before audioseal is imported: its SEANet layers otherwise wrap forward() in
# torch.compile, which torch.onnx cannot trace.
os.environ["NO_TORCH_COMPILE"] = "1"

import numpy as np
import onnxruntime as ort
import torch
from audioseal import AudioSeal

RATE = 16_000
WINDOW = 5 * RATE
NBITS = 16


class Generator(torch.nn.Module):  # type: ignore[misc]
    def __init__(self, gen: torch.nn.Module) -> None:
        super().__init__()
        self.gen = gen

    def forward(self, wav: torch.Tensor, message: torch.Tensor) -> torch.Tensor:
        hidden = self.gen.encoder(wav)
        hidden = self.gen.msg_processor(hidden, message)
        return self.gen.decoder(hidden)[..., : wav.shape[-1]]


class Detector(torch.nn.Module):  # type: ignore[misc]
    def __init__(self, det: torch.nn.Module) -> None:
        super().__init__()
        self.det = det

    def forward(self, wav: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        result, message = self.det(wav, RATE)
        return result, message


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True)
    out: Path = parser.parse_args().out.expanduser()
    out.mkdir(parents=True, exist_ok=True)

    gen = AudioSeal.load_generator("audioseal_wm_16bits").eval()
    det = AudioSeal.load_detector("audioseal_detector_16bits").eval()
    wav = torch.randn(1, 1, WINDOW) * 0.1
    message = torch.tensor([[1, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1, 0, 0]], dtype=torch.int64)

    torch.onnx.export(
        Generator(gen),
        (wav, message),
        out / "generator.onnx",
        input_names=["wav", "message"],
        output_names=["watermark"],
        opset_version=17,
        dynamo=False,
    )
    torch.onnx.export(
        Detector(det),
        (wav,),
        out / "detector.onnx",
        input_names=["wav"],
        output_names=["result", "message"],
        opset_version=17,
        dynamo=False,
    )

    # Parity with PyTorch, and the full embed → detect loop.
    probe = torch.randn(1, 1, WINDOW) * 0.1
    with torch.no_grad():
        expected = gen.get_watermark(probe, RATE, message)
    got = ort.InferenceSession(str(out / "generator.onnx")).run(
        None, {"wav": probe.numpy(), "message": message.numpy()}
    )[0]
    diff = float(np.abs(got - expected.numpy()).max())
    assert diff < 1e-4, f"generator differs from PyTorch by {diff}"
    result, bits = ort.InferenceSession(str(out / "detector.onnx")).run(
        None, {"wav": (probe.numpy() + got).astype("float32")}
    )
    found = float((result[:, 1, :] > 0.5).mean())
    assert found > 0.9, f"detector found the watermark in only {found:.0%} of the audio"
    wrong = int(((bits > 0.5).astype(int) != message.numpy()).sum())
    assert wrong <= 1, f"decoded message has {wrong} wrong bits of {NBITS}"

    sums = {
        name: hashlib.sha256((out / name).read_bytes()).hexdigest()
        for name in ("generator.onnx", "detector.onnx")
    }
    (out / "checksums.json").write_text(json.dumps(sums, indent=2) + "\n")
    print(f"wrote {out} (max diff {diff:.1e}, detected {found:.0%})")
    for name, digest in sums.items():
        print(f"  {name} sha256 {digest}")


if __name__ == "__main__":
    main()

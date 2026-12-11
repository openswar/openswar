---

title: Engines and licensing
description: How models plug in, and the license policy every default must pass.
sidebar: { order: 2 }
---

Every model is an **engine**: a Python adapter that implements one or more interfaces from `swar-engine-sdk` (TTS, STT, voice conversion, separation, speaker embedding and more), plus a YAML **manifest** in `models/registry/`.

## The manifest

```yaml
id: kokoro-82m
capabilities: [tts]
languages: [en-US, en-GB, es, fr, hi, it, ja, pt-BR, zh]
runtime: onnx
licensing:
  code: { spdx: MIT, url: https://github.com/thewh1teagle/kokoro-onnx, commercial_use: true }
  weights:
    { spdx: Apache-2.0, url: https://huggingface.co/hexgrad/Kokoro-82M, commercial_use: true }
  verified: true
  verified_on: 2026-12-04
  evidence:
    - { applies_to: code, source: github, repo: thewh1teagle/kokoro-onnx }
    - { applies_to: weights, source: huggingface, repo: hexgrad/Kokoro-82M }
settings_schema: # JSON Schema; the UI renders controls from it
  type: object
  properties:
    speed: { type: number, minimum: 0.5, maximum: 2.0, default: 1.0 }
artifacts: # downloaded on first use and verified by SHA-256
  - name: kokoro-v1.0.int8.onnx
    url: https://github.com/.../kokoro-v1.0.int8.onnx
    sha256: ae315a79...
adapter: swar_engines.kokoro:KokoroEngine
```

## License policy

An engine can be a **default** (listed in `models/defaults.yaml`) only if:

1. Both code and weights allow commercial use.
2. A maintainer read the license files and set `verified: true` with a date.
3. Every claim has evidence (a GitHub repository or a Hugging Face model card) that a tool can re-check.

CI enforces the first two on every change. A weekly job compares each evidence source with the declared SPDX id, so an upstream relicense can't go unnoticed.

Engines with non-commercial weights can still be installed by users who accept their terms. They are never enabled by default.

## Adding an engine

1. Write an adapter class in `python/engines` that implements the interface and an idempotent `load()`.
2. Add a manifest with artifacts and checksums.
3. Run the eval harness (`swar-eval roundtrip`) and include the numbers in your pull request.

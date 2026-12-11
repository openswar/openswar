# ADR-0007: Mobile architecture

- Status: accepted · Date: 2026-12-04

## Decision

Native apps: Swift/SwiftUI (iOS app + keyboard extension + App Intents) and Kotlin/Compose (Android app + IME + overlay bubble). Both share the Rust dictation core through UniFFI bindings. On-device STT uses sherpa-onnx (Moonshine/Parakeet), and the apps can optionally use a server.

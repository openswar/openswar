# SPDX-License-Identifier: AGPL-3.0-or-later
FROM rust:1.92-slim-trixie AS build
# ONNX Runtime (Silero VAD) is linked statically; its prebuilt library needs the C++
# standard library of GCC 14 and glibc 2.38+ (Debian 13), at build and run time.
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY Cargo.toml Cargo.lock ./
COPY proto proto
COPY crates/vad crates/vad
COPY services/realtime services/realtime
# Build only the gateway (and its VAD crate): narrow the workspace so the desktop app's
# manifest is not needed.
# Versions still come from Cargo.lock (unused entries are pruned, nothing is upgraded).
RUN sed -i 's|^members = .*|members = ["crates/vad", "services/realtime"]|' Cargo.toml \
  && cargo build --release -p swar-realtime \
  && cp target/release/swar-realtime /swar-realtime

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=build /swar-realtime /usr/local/bin/swar-realtime
EXPOSE 8090
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/swar-realtime", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/swar-realtime"]

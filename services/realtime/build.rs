// SPDX-License-Identifier: AGPL-3.0-or-later
// Generates the gRPC client for the inference workers from proto/ with a pure-Rust
// protobuf compiler, so building needs no protoc install.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto = "../../proto/swar/inference/v1/inference.proto";
    println!("cargo:rerun-if-changed={proto}");
    let fds = protox::compile([proto], ["../../proto"])?;
    tonic_prost_build::configure()
        .build_server(false)
        .compile_fds(fds)?;
    Ok(())
}

// SPDX-License-Identifier: AGPL-3.0-or-later
//! OpenSwar realtime gateway: low-latency WebSocket streams in front of the inference workers.
//!
//! Serves `/v1/audio/transcriptions/stream` (packages/api-schema/asyncapi.yaml). Credentials
//! are checked by the API; audio is transcribed by the workers over gRPC.

pub mod auth;
pub mod g711;
pub mod protocol;
pub mod server;
pub mod session;
pub mod transcriber;
pub mod usage;

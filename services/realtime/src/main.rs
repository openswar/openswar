// SPDX-License-Identifier: AGPL-3.0-or-later
use std::sync::Arc;

use swar_realtime::auth::ApiAuth;
use swar_realtime::server::{AppState, router};
use swar_realtime::session::Limits;
use swar_realtime::transcriber::GrpcTranscriber;
use swar_realtime::usage::{ClickHouseUsage, UsageSink};
use tracing_subscriber::EnvFilter;

fn env(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// Silero VAD unless `energy` is asked for (or the model cannot be loaded).
fn load_vad(choice: &str) -> Option<Arc<swar_vad::SileroModel>> {
    if choice == "energy" {
        tracing::info!("voice activity detection: energy");
        return None;
    }
    match swar_vad::SileroModel::load() {
        Ok(model) => {
            tracing::info!("voice activity detection: silero");
            Some(model)
        }
        Err(error) => {
            tracing::warn!(%error, "could not load Silero VAD; using the energy detector");
            None
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // `swar-realtime healthcheck`: for container probes in images without curl.
    if std::env::args().nth(1).as_deref() == Some("healthcheck") {
        let port = env("SWAR_REALTIME_PORT", "8090");
        let res = reqwest::get(format!("http://127.0.0.1:{port}/healthz")).await?;
        std::process::exit(if res.status().is_success() { 0 } else { 1 });
    }

    tracing_subscriber::fmt()
        .json()
        .with_env_filter(EnvFilter::try_from_env("SWAR_LOG").unwrap_or_else(|_| "info".into()))
        .init();

    let port: u16 = env("SWAR_REALTIME_PORT", "8090").parse()?;
    let worker = env("SWAR_WORKER_ADDRESS", "http://127.0.0.1:50051");
    let worker = if worker.contains("://") {
        worker
    } else {
        format!("http://{worker}")
    };
    let clickhouse = env("SWAR_CLICKHOUSE_URL", "");
    let usage: Option<Arc<dyn UsageSink>> = if clickhouse.is_empty() {
        None
    } else {
        Some(Arc::new(ClickHouseUsage::new(
            &clickhouse,
            &env("SWAR_CLICKHOUSE_USER", "default"),
            &env("SWAR_CLICKHOUSE_PASSWORD", ""),
            &env("SWAR_CLICKHOUSE_DATABASE", "swar"),
        )?))
    };
    if usage.is_some() {
        tracing::info!("usage metering enabled");
    }
    let state = Arc::new(AppState {
        auth: ApiAuth::new(&env("SWAR_API_URL", "http://127.0.0.1:8080")),
        transcriber: Arc::new(GrpcTranscriber::new(&worker)?),
        limits: Limits {
            vad_model: load_vad(&env("SWAR_REALTIME_VAD", "silero")),
            ..Limits::default()
        },
        usage,
        recheck_every: std::time::Duration::from_secs(
            // The API's lease lasts five minutes, so renew well within it.
            env("SWAR_REALTIME_RECHECK_S", "60")
                .parse::<u64>()?
                .clamp(1, 240),
        ),
    });

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, worker = %worker, "realtime gateway listening");
    axum::serve(listener, router(state))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

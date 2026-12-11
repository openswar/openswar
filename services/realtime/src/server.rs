// SPDX-License-Identifier: AGPL-3.0-or-later
//! HTTP surface: health probe and the WebSocket upgrade.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

use crate::auth::{ApiAuth, AuthError, Principal};
use crate::session::{Incoming, Limits, Outgoing, Session};
use crate::transcriber::Transcriber;
use crate::usage::{UsageEvent, UsageSink, unix_ts};

pub struct AppState {
    pub auth: ApiAuth,
    pub transcriber: Arc<dyn Transcriber>,
    pub limits: Limits,
    /// Usage metering; off when None.
    pub usage: Option<Arc<dyn UsageSink>>,
    /// How often an open session re-checks that its caller still has access.
    pub recheck_every: std::time::Duration,
}

/// Largest client frame (base64 audio for ~10 s at 48 kHz fits comfortably).
const MAX_MESSAGE_BYTES: usize = 2 * 1024 * 1024;

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route(
            "/healthz",
            get(|| async { axum::Json(serde_json::json!({"status": "ok"})) }),
        )
        .route("/v1/audio/transcriptions/stream", get(transcription_stream))
        .with_state(state)
}

fn problem(status: StatusCode, detail: String) -> Response {
    let body = serde_json::json!({
        "type": "about:blank",
        "title": status.canonical_reason().unwrap_or("Error"),
        "status": status.as_u16(),
        "detail": detail,
    });
    (
        status,
        [("content-type", "application/problem+json")],
        body.to_string(),
    )
        .into_response()
}

async fn transcription_stream(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    let principal = match state
        .auth
        .authenticate(
            &headers,
            query
                .get("api_key")
                .or_else(|| query.get("token"))
                .map(String::as_str),
        )
        .await
    {
        Ok(p) => p,
        Err(e) => {
            if e.status() == StatusCode::SERVICE_UNAVAILABLE {
                tracing::warn!(error = %e, "credential check failed");
            }
            return problem(e.status(), e.to_string());
        }
    };
    tracing::info!(kind = %principal.kind, workspace = ?principal.workspace_id, "transcription stream opened");
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| serve(socket, state, principal))
}

async fn serve(socket: WebSocket, state: Arc<AppState>, principal: Principal) {
    let started = std::time::SystemTime::now();
    let clock = std::time::Instant::now();
    let (mut sink, mut stream) = socket.split();
    let (in_tx, in_rx) = mpsc::channel::<Incoming>(64);
    let (out_tx, mut out_rx) = mpsc::channel::<Outgoing>(256);

    let revoked = Arc::new(tokio::sync::Notify::new());
    let watchdog = principal.lease.clone().map(|lease| {
        let (state, out_tx, revoked) = (state.clone(), out_tx.clone(), revoked.clone());
        tokio::spawn(async move {
            let mut every = tokio::time::interval(state.recheck_every);
            every.tick().await;
            loop {
                every.tick().await;
                match state.auth.recheck(&lease).await {
                    Err(AuthError::Unauthorized | AuthError::Forbidden) => {
                        tracing::info!("transcription stream closed: access revoked");
                        // Stop reading first; a client that stops reading must not be able
                        // to keep its session open by filling the outgoing queue.
                        revoked.notify_one();
                        let _ = out_tx.try_send(Outgoing::Close {
                            code: 1008,
                            reason: "access revoked".into(),
                        });
                        return;
                    }
                    // A rate limit or an unreachable API is no reason to cut a live session.
                    Err(e) => tracing::warn!(error = %e, "access re-check failed"),
                    Ok(()) => {}
                }
            }
        })
    });

    let session = tokio::spawn(Session::run(
        state.transcriber.clone(),
        state.limits.clone(),
        in_rx,
        out_tx,
    ));

    let writer = tokio::spawn(async move {
        while let Some(message) = out_rx.recv().await {
            let result = match message {
                Outgoing::Event(event) => match serde_json::to_string(&event) {
                    Ok(json) => sink.send(Message::Text(json.into())).await,
                    Err(_) => continue,
                },
                Outgoing::Close { code, reason } => {
                    let _ = sink
                        .send(Message::Close(Some(CloseFrame {
                            code,
                            reason: reason.into(),
                        })))
                        .await;
                    break;
                }
            };
            if result.is_err() {
                break;
            }
        }
    });

    loop {
        let message = tokio::select! {
            next = stream.next() => match next {
                Some(Ok(message)) => message,
                _ => break,
            },
            () = revoked.notified() => break,
        };
        let incoming = match message {
            Message::Text(text) => Incoming::Text(text.to_string()),
            Message::Binary(bytes) => Incoming::Binary(bytes.to_vec()),
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) => continue,
        };
        if in_tx.send(incoming).await.is_err() {
            break; // session finished (closed by the client's session.close)
        }
    }
    drop(in_tx);
    if let Some(watchdog) = watchdog {
        watchdog.abort();
    }
    let summary = session.await;
    let _ = writer.await;

    let (Some(usage), Some(workspace_id), Ok(summary)) =
        (&state.usage, principal.workspace_id, summary)
    else {
        return;
    };
    usage.record(UsageEvent {
        id: uuid::Uuid::new_v4().to_string(),
        ts: unix_ts(started),
        workspace_id,
        api_key_id: principal.api_key_id,
        user_id: principal.user_id,
        kind: "stt_stream",
        model: summary.model,
        engine_id: summary.engine_id,
        characters: 0,
        audio_seconds: summary.audio_seconds,
        status: 200,
        latency_ms: clock.elapsed().as_millis() as u64,
    });
}

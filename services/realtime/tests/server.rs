// SPDX-License-Identifier: AGPL-3.0-or-later
//! The real gateway over TCP, with a stand-in API answering /v1/realtime/authorize.
mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use common::{fake, pcm};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use swar_realtime::auth::ApiAuth;
use swar_realtime::server::{AppState, router};
use swar_realtime::session::Limits;
use swar_realtime::usage::{UsageEvent, UsageSink};
use tokio_tungstenite::tungstenite::{self, Message};

async fn serve(app: axum::Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("127.0.0.1:{}", addr.port())
}

/// Flipped by the revocation test: the lease `swar_rl_x` stops being accepted.
static REVOKED: AtomicBool = AtomicBool::new(false);

async fn renew(headers: HeaderMap) -> StatusCode {
    let lease = headers.get("x-api-key").and_then(|v| v.to_str().ok());
    if lease == Some("swar_rl_x") && !REVOKED.load(Ordering::SeqCst) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::UNAUTHORIZED
    }
}

async fn whoami(headers: HeaderMap) -> Result<axum::Json<Value>, (StatusCode, axum::Json<Value>)> {
    let denied =
        |status: StatusCode, detail: &str| (status, axum::Json(json!({ "detail": detail })));
    let key = headers.get("x-api-key").and_then(|v| v.to_str().ok());
    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok());
    match (key, bearer) {
        (Some("revocable"), _) => Ok(axum::Json(
            json!({"kind": "user", "workspace_id": "ws1", "scopes": ["*"], "user_id": "u1", "lease": "swar_rl_x"}),
        )),
        (Some("good"), _) | (_, Some("Bearer good")) => Ok(axum::Json(
            json!({"kind": "api_key", "workspace_id": "ws1", "scopes": ["audio"], "api_key_id": "key1", "user_id": null}),
        )),
        (Some("noscope"), _) => Ok(axum::Json(
            json!({"kind": "api_key", "workspace_id": "ws1", "scopes": ["voices"]}),
        )),
        (Some("spent"), _) => Err(denied(
            StatusCode::TOO_MANY_REQUESTS,
            "This workspace has used its monthly STT quota.",
        )),
        _ => Err(denied(StatusCode::UNAUTHORIZED, "no")),
    }
}

#[derive(Default)]
struct Recorded(Mutex<Vec<UsageEvent>>);

impl UsageSink for Recorded {
    fn record(&self, event: UsageEvent) {
        self.0.lock().unwrap().push(event);
    }
}

impl Recorded {
    /// The session is metered after the socket closes; wait for it briefly.
    async fn wait_for(&self, n: usize) -> Vec<UsageEvent> {
        for _ in 0..100 {
            let events = self.0.lock().unwrap().clone();
            if events.len() >= n {
                return events;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("expected {n} usage events");
    }
}

async fn gateway_with(usage: Option<Arc<Recorded>>) -> String {
    let api = serve(
        axum::Router::new()
            .route("/v1/realtime/authorize", get(whoami))
            .route("/v1/realtime/renew", get(renew)),
    )
    .await;
    let state = Arc::new(AppState {
        auth: ApiAuth::new(&format!("http://{api}")),
        transcriber: fake(),
        limits: Limits::default(),
        usage: usage.map(|u| u as Arc<dyn UsageSink>),
        recheck_every: Duration::from_millis(50),
    });
    serve(router(state)).await
}

async fn gateway() -> String {
    gateway_with(None).await
}

fn status_of(err: tungstenite::Error) -> u16 {
    match err {
        tungstenite::Error::Http(res) => res.status().as_u16(),
        other => panic!("expected an HTTP rejection, got {other}"),
    }
}

#[tokio::test]
async fn rejects_missing_or_insufficient_credentials() {
    let gw = gateway().await;
    let url = format!("ws://{gw}/v1/audio/transcriptions/stream");
    assert_eq!(
        status_of(tokio_tungstenite::connect_async(&url).await.unwrap_err()),
        401
    );
    let err = tokio_tungstenite::connect_async(format!("{url}?api_key=noscope"))
        .await
        .unwrap_err();
    assert_eq!(status_of(err), 403);
    let err = tokio_tungstenite::connect_async(format!("{url}?api_key=spent"))
        .await
        .unwrap_err();
    assert_eq!(status_of(err), 429);
}

#[tokio::test]
async fn transcribes_over_a_real_websocket() {
    let gw = gateway().await;
    let health = reqwest::get(format!("http://{gw}/healthz")).await.unwrap();
    assert_eq!(health.status(), 200);

    let url = format!("ws://{gw}/v1/audio/transcriptions/stream?api_key=good");
    let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let update = json!({"type": "session.update", "partials": false, "vad": {"enabled": false}});
    ws.send(Message::Text(update.to_string().into()))
        .await
        .unwrap();
    ws.send(Message::Binary(pcm(700, 16_000, 0.2).into()))
        .await
        .unwrap();
    ws.send(Message::Text(
        json!({"type": "audio.commit"}).to_string().into(),
    ))
    .await
    .unwrap();
    ws.send(Message::Text(
        json!({"type": "session.close"}).to_string().into(),
    ))
    .await
    .unwrap();

    let mut events = Vec::new();
    let mut close_code = None;
    while let Some(message) = ws.next().await {
        match message.unwrap() {
            Message::Text(t) => events.push(serde_json::from_str::<Value>(&t).unwrap()),
            Message::Close(frame) => {
                close_code = frame.map(|f| u16::from(f.code));
                break;
            }
            _ => {}
        }
    }
    let kinds: Vec<_> = events.iter().map(|e| e["type"].as_str().unwrap()).collect();
    assert_eq!(
        kinds,
        ["session.created", "transcript.final", "session.closed"]
    );
    assert_eq!(events[1]["text"], "700 ms");
    assert_eq!(close_code, Some(1000));
}

#[tokio::test]
async fn meters_each_session_for_its_workspace() {
    let recorded = Arc::new(Recorded::default());
    let gw = gateway_with(Some(recorded.clone())).await;
    let url = format!("ws://{gw}/v1/audio/transcriptions/stream");
    let mut request = tungstenite::client::IntoClientRequest::into_client_request(url).unwrap();
    request
        .headers_mut()
        .insert("authorization", "Bearer good".parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    // 48 kHz: usage must be computed at the session's own rate.
    let update = json!({"type": "session.update", "model": "whisper-1", "sample_rate": 48000, "partials": false, "vad": {"enabled": false}});
    ws.send(Message::Text(update.to_string().into()))
        .await
        .unwrap();
    ws.send(Message::Binary(pcm(500, 48_000, 0.2).into()))
        .await
        .unwrap();
    ws.send(Message::Text(
        json!({"type": "session.close"}).to_string().into(),
    ))
    .await
    .unwrap();
    let mut closed = None;
    while let Some(Ok(message)) = ws.next().await {
        if let Message::Text(t) = message {
            let event: Value = serde_json::from_str(&t).unwrap();
            if event["type"] == "session.closed" {
                closed = Some(event);
            }
        }
    }
    assert_eq!(closed.unwrap()["usage"]["audio_seconds"], 0.5);

    let events = recorded.wait_for(1).await;
    let event = &events[0];
    assert_eq!(event.workspace_id, "ws1");
    assert_eq!(event.api_key_id.as_deref(), Some("key1"));
    assert_eq!(event.user_id, None);
    assert_eq!(event.kind, "stt_stream");
    assert_eq!(event.model, "whisper-1");
    assert_eq!(event.audio_seconds, 0.5);
    assert_eq!(event.status, 200);
}

#[tokio::test]
async fn closes_a_session_once_access_is_revoked() {
    let gw = gateway().await;
    let (mut ws, _) = tokio_tungstenite::connect_async(format!(
        "ws://{gw}/v1/audio/transcriptions/stream?api_key=revocable"
    ))
    .await
    .unwrap();
    // Several re-checks pass while access lasts.
    tokio::time::sleep(Duration::from_millis(200)).await;
    ws.send(Message::Text(
        json!({"type": "session.update"}).to_string().into(),
    ))
    .await
    .unwrap();
    REVOKED.store(true, Ordering::SeqCst);
    let close = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(Ok(message)) = ws.next().await {
            if let Message::Close(frame) = message {
                return frame;
            }
        }
        None
    })
    .await
    .expect("the gateway should close the session");
    let frame = close.expect("a close frame");
    assert_eq!(u16::from(frame.code), 1008);
    assert_eq!(frame.reason.as_str(), "access revoked");
}

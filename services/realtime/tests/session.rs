// SPDX-License-Identifier: AGPL-3.0-or-later
mod common;

use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use common::{fake, pcm};
use serde_json::{Value, json};
use swar_realtime::session::{Incoming, Limits, Outgoing, Session};
use swar_realtime::transcriber::Transcriber;
use tokio::sync::mpsc;

struct Client {
    tx: mpsc::Sender<Incoming>,
    rx: mpsc::Receiver<Outgoing>,
}

impl Client {
    fn start(transcriber: Arc<dyn Transcriber>) -> Self {
        Self::start_with(transcriber, Limits::default())
    }

    fn start_with(transcriber: Arc<dyn Transcriber>, limits: Limits) -> Self {
        let (tx, in_rx) = mpsc::channel(64);
        let (out_tx, rx) = mpsc::channel(256);
        tokio::spawn(Session::run(transcriber, limits, in_rx, out_tx));
        Self { tx, rx }
    }

    async fn send(&self, event: Value) {
        self.tx
            .send(Incoming::Text(event.to_string()))
            .await
            .unwrap();
    }

    async fn audio(&self, bytes: Vec<u8>) {
        // 100 ms frames, like a microphone.
        for chunk in bytes.chunks(3_200) {
            self.tx
                .send(Incoming::Binary(chunk.to_vec()))
                .await
                .unwrap();
        }
    }

    /// Like `audio`, but with a short pause per 100 ms frame so in-flight partials can return.
    async fn paced(&self, bytes: Vec<u8>) {
        for chunk in bytes.chunks(3_200) {
            self.tx
                .send(Incoming::Binary(chunk.to_vec()))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn next(&mut self) -> Outgoing {
        tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
            .await
            .expect("timed out waiting for the server")
            .expect("session ended")
    }

    async fn event(&mut self) -> Value {
        match self.next().await {
            Outgoing::Event(e) => serde_json::to_value(e).unwrap(),
            other => panic!("expected an event, got {other:?}"),
        }
    }

    /// Events until (and including) the first of `kind`.
    async fn until(&mut self, kind: &str) -> Vec<Value> {
        let mut seen = Vec::new();
        loop {
            let e = self.event().await;
            let done = e["type"] == kind;
            seen.push(e);
            if done {
                return seen;
            }
        }
    }
}

fn types(events: &[Value]) -> Vec<&str> {
    events.iter().map(|e| e["type"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn vad_splits_speech_into_utterances_with_partials_and_finals() {
    let transcriber = fake();
    let mut c = Client::start(transcriber.clone());
    c.send(json!({"type": "session.update", "vad": {"silence_ms": 300}, "word_timestamps": true}))
        .await;
    let created = c.event().await;
    assert_eq!(created["type"], "session.created");
    assert_eq!(created["sample_rate"], 16000);

    c.paced(pcm(500, 16_000, 0.0)).await;
    c.paced(pcm(2_500, 16_000, 0.3)).await;
    c.paced(pcm(600, 16_000, 0.0)).await;
    let events = c.until("transcript.final").await;
    let t = types(&events);
    assert_eq!(t[0], "vad.speech_started");
    assert!(t.contains(&"transcript.partial"), "{t:?}");
    let stopped = t.iter().position(|x| *x == "vad.speech_stopped").unwrap();
    assert!(
        t[stopped + 1..].iter().all(|x| *x != "transcript.partial"),
        "partial after stop: {t:?}"
    );

    let started = &events[0];
    let fin = events.last().unwrap();
    assert_eq!(fin["utterance_id"], started["utterance_id"]);
    // Pre-roll reaches back before the detected onset (0.5 s + 3 frames).
    let start = fin["start"].as_f64().unwrap();
    assert!(start > 0.2 && start < 0.5, "start {start}");
    assert!(fin["end"].as_f64().unwrap() > 3.0);
    assert_eq!(fin["language"], "en");
    // Word timings are moved from utterance time to session time.
    let w = &fin["words"][0];
    assert!((w["start"].as_f64().unwrap() - (start + 0.1)).abs() < 1e-6);

    c.send(json!({"type": "session.close"})).await;
    let closed = c.event().await;
    assert_eq!(
        closed,
        json!({"type": "session.closed", "usage": {"audio_seconds": 3.6}})
    );
    assert_eq!(
        c.next().await,
        Outgoing::Close {
            code: 1000,
            reason: "session closed".into()
        }
    );
}

#[tokio::test]
async fn manual_commit_without_vad() {
    let transcriber = fake();
    let mut c = Client::start(transcriber.clone());
    c.send(json!({"type": "session.update", "sample_rate": 8000, "partials": false, "vad": {"enabled": false}})).await;
    c.event().await;
    let audio = pcm(1_200, 8_000, 0.2);
    // base64 audio.append, split at an odd byte boundary to exercise carry-over.
    let b64 = base64::engine::general_purpose::STANDARD;
    c.send(json!({"type": "audio.append", "audio": b64.encode(&audio[..1001])}))
        .await;
    c.send(json!({"type": "audio.append", "audio": b64.encode(&audio[1001..])}))
        .await;
    c.send(json!({"type": "audio.commit"})).await;
    let fin = c.event().await;
    assert_eq!(fin["type"], "transcript.final");
    assert_eq!(fin["text"], "1200 ms");
    assert_eq!(fin["start"], 0.0);
    assert_eq!(fin["end"], 1.2);
    assert!(fin.get("words").is_none());

    // A second utterance starts after the first.
    c.audio(pcm(500, 8_000, 0.2)).await;
    c.send(json!({"type": "session.close"})).await;
    let fin2 = c.event().await;
    assert_eq!(fin2["text"], "500 ms");
    assert_eq!(fin2["start"], 1.2);
    assert_ne!(fin2["utterance_id"], fin["utterance_id"]);
    assert_eq!(c.event().await["type"], "session.closed");
    let jobs = transcriber.jobs.lock().unwrap();
    assert_eq!(jobs.len(), 2);
    assert_eq!(jobs[0].sample_rate, 8_000);
}

#[tokio::test]
async fn protocol_errors_are_reported_without_closing() {
    let mut c = Client::start(fake());
    c.audio(pcm(100, 16_000, 0.1)).await;
    assert_eq!(c.event().await["code"], "invalid_event");
    c.send(json!({"type": "nope"})).await;
    assert_eq!(c.event().await["code"], "invalid_event");
    c.tx.send(Incoming::Text("not json".into())).await.unwrap();
    assert_eq!(c.event().await["code"], "invalid_event");
    c.send(json!({"type": "session.update", "sample_rate": 44100}))
        .await;
    let e = c.event().await;
    assert_eq!(
        (e["code"].as_str(), e["fatal"].as_bool()),
        (Some("invalid_settings"), Some(false))
    );
    c.send(json!({"type": "session.update"})).await;
    assert_eq!(c.event().await["type"], "session.created");
    c.send(json!({"type": "session.update"})).await;
    assert_eq!(c.event().await["code"], "invalid_event");
}

#[tokio::test]
async fn engine_failures_become_error_events() {
    let transcriber = fake();
    *transcriber.fail.lock().unwrap() = true;
    let mut c = Client::start(transcriber.clone());
    c.send(json!({"type": "session.update", "partials": false, "vad": {"enabled": false}}))
        .await;
    c.event().await;
    c.audio(pcm(500, 16_000, 0.2)).await;
    c.send(json!({"type": "audio.commit"})).await;
    let e = c.event().await;
    assert_eq!(e["code"], "engine_unavailable");
    *transcriber.fail.lock().unwrap() = false;
    c.audio(pcm(500, 16_000, 0.2)).await;
    c.send(json!({"type": "audio.commit"})).await;
    assert_eq!(c.event().await["type"], "transcript.final");
}

#[tokio::test]
async fn long_speech_is_split_at_the_utterance_limit() {
    let transcriber = fake();
    let mut c = Client::start(transcriber.clone());
    c.send(json!({"type": "session.update", "partials": false}))
        .await;
    c.event().await;
    c.audio(pcm(31_000, 16_000, 0.3)).await;
    let events = c.until("transcript.final").await;
    let fin = events.last().unwrap();
    assert_eq!(fin["text"], "30000 ms");
}

#[tokio::test]
async fn telephony_mulaw_and_alaw_are_decoded() {
    for (encoding, loud, quiet) in [
        ("pcm_mulaw", [0x80u8, 0x00], 0xffu8),
        ("pcm_alaw", [0xaa, 0x2a], 0xd5),
    ] {
        let transcriber = fake();
        let mut c = Client::start(transcriber.clone());
        c.send(
            json!({"type": "session.update", "encoding": encoding, "sample_rate": 8000,
            "partials": false, "vad": {"enabled": false}}),
        )
        .await;
        assert_eq!(c.event().await["type"], "session.created");
        // One byte per sample: 900 ms of a loud square wave, then 300 ms of near-silence.
        let mut audio: Vec<u8> = loud.iter().copied().cycle().take(7_200).collect();
        audio.extend(std::iter::repeat_n(quiet, 2_400));
        c.audio(audio).await;
        c.send(json!({"type": "audio.commit"})).await;
        let fin = c.event().await;
        assert_eq!(fin["text"], "1200 ms", "{encoding}");
        let jobs = transcriber.jobs.lock().unwrap();
        let samples = &jobs[0].samples;
        assert!(
            samples[0].abs() > 0.9 && samples[0] * samples[1] < 0.0,
            "{encoding}"
        );
        assert!(samples[7_500].abs() < 0.001, "{encoding}");
    }
}

#[tokio::test]
async fn unknown_encodings_are_refused() {
    let mut c = Client::start(fake());
    c.send(json!({"type": "session.update", "encoding": "opus"}))
        .await;
    let e = c.event().await;
    assert_eq!(e["code"], "invalid_settings");
    assert!(e["message"].as_str().unwrap().contains("pcm_mulaw"));
}

#[tokio::test]
async fn silero_vad_finds_the_utterance_in_real_speech() {
    let speech: Vec<u8> = include_bytes!("../../../crates/vad/tests/data/speech-16k.raw").to_vec();
    let transcriber = fake();
    let limits = Limits {
        vad_model: Some(swar_vad::SileroModel::load().unwrap()),
        ..Limits::default()
    };
    let mut c = Client::start_with(transcriber.clone(), limits);
    c.send(json!({"type": "session.update", "partials": false, "vad": {"silence_ms": 500}}))
        .await;
    assert_eq!(c.event().await["type"], "session.created");
    let mut audio = pcm(800, 16_000, 0.0);
    audio.extend(speech);
    audio.extend(pcm(1_000, 16_000, 0.0));
    c.audio(audio).await;
    let started = c.event().await;
    assert_eq!(started["type"], "vad.speech_started");
    // Reported from the start of the pre-roll (300 ms before detection).
    assert!(
        (0.4..1.2).contains(&started["at_s"].as_f64().unwrap()),
        "{started}"
    );
    assert_eq!(c.event().await["type"], "vad.speech_stopped");
    let fin = c.event().await;
    assert_eq!(fin["type"], "transcript.final");
    // Pre-roll included: the utterance starts up to 300 ms before speech was detected.
    let len = transcriber.jobs.lock().unwrap()[0].samples.len() as f64 / 16_000.0;
    assert!((3.0..4.2).contains(&len), "utterance of {len} s");
}

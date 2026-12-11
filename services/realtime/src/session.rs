// SPDX-License-Identifier: AGPL-3.0-or-later
//! One realtime transcription session, independent of the transport.
//!
//! Audio is split into utterances by VAD (or by `audio.commit` when VAD is off). While an
//! utterance is open, its audio so far is re-transcribed about once a second for
//! `transcript.partial`; when it ends, a `transcript.final` follows. Finals are produced in
//! utterance order by a single worker task. Partial results return through the main loop and
//! are dropped unless their utterance is still open, so a partial never follows its final.

use std::collections::VecDeque;
use std::sync::Arc;

use base64::Engine as _;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::g711;
use crate::protocol::{ClientEvent, ErrorCode, ServerEvent, SessionUpdate, Usage, Word};
use crate::transcriber::{TranscribeError, TranscribeJob, Transcriber, resolve_engine};
use swar_vad::{EnergyVad, SileroModel, SileroVad, SileroVadOptions, Vad, VadEvent};

/// What the transport delivers.
#[derive(Debug)]
pub enum Incoming {
    Text(String),
    Binary(Vec<u8>),
}

/// What the transport sends.
#[derive(Debug, PartialEq)]
pub enum Outgoing {
    Event(ServerEvent),
    Close { code: u16, reason: String },
}

#[derive(Debug, Clone)]
pub struct Limits {
    /// Audio kept from before speech starts, so the first syllable is not clipped.
    pub preroll_ms: u32,
    /// Longest utterance before it is finalized regardless of VAD.
    pub max_utterance_s: u32,
    /// New audio needed between partials.
    pub partial_interval_ms: u32,
    /// Silero VAD, shared by all sessions; the energy detector is used without it.
    pub vad_model: Option<Arc<SileroModel>>,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            preroll_ms: 300,
            max_utterance_s: 30,
            partial_interval_ms: 1_000,
            vad_model: None,
        }
    }
}

/// What a finished session consumed, for usage metering.
#[derive(Debug, Clone, PartialEq)]
pub struct Summary {
    /// Model the client asked for ("" if the session was never configured).
    pub model: String,
    pub engine_id: Option<String>,
    pub audio_seconds: f64,
}

struct Utterance {
    seq: u64,
    id: String,
    start_sample: u64,
    samples: Vec<f32>,
    partial_at_len: usize,
}

struct FinalJob {
    id: String,
    start_s: f64,
    end_s: f64,
    job: TranscribeJob,
}

struct PartialResult {
    seq: u64,
    elapsed: std::time::Duration,
    text: Result<String, TranscribeError>,
}

fn error(code: ErrorCode, message: impl Into<String>) -> Outgoing {
    Outgoing::Event(ServerEvent::Error {
        code,
        message: message.into(),
        fatal: false,
    })
}

fn error_code(e: &TranscribeError) -> ErrorCode {
    match e {
        TranscribeError::InvalidArgument(_) => ErrorCode::InvalidSettings,
        TranscribeError::NotFound(_) => ErrorCode::UnknownModel,
        TranscribeError::Unavailable(_) => ErrorCode::EngineUnavailable,
        TranscribeError::Internal(_) => ErrorCode::Internal,
    }
}

struct Configured {
    update: SessionUpdate,
    engine_id: String,
    vad: Option<Vad>,
    finals: mpsc::UnboundedSender<FinalJob>,
    final_worker: JoinHandle<()>,
}

pub struct Session {
    transcriber: Arc<dyn Transcriber>,
    out: mpsc::Sender<Outgoing>,
    limits: Limits,
    config: Option<Configured>,
    preroll: VecDeque<f32>,
    total_samples: u64,
    odd_byte: Option<u8>,
    current: Option<Utterance>,
    next_seq: u64,
    partial_in_flight: bool,
    /// How long the last partial took; partials are spaced further apart on slow hardware
    /// so they do not queue up in front of finals.
    partial_latency: std::time::Duration,
    partial_tx: mpsc::UnboundedSender<PartialResult>,
    /// Kept outside `config`, which is consumed when the session closes.
    sample_rate: u32,
    model: String,
    engine_id: Option<String>,
}

impl Session {
    /// Runs until the client closes the session or disconnects.
    pub async fn run(
        transcriber: Arc<dyn Transcriber>,
        limits: Limits,
        mut incoming: mpsc::Receiver<Incoming>,
        out: mpsc::Sender<Outgoing>,
    ) -> Summary {
        let (partial_tx, mut partial_rx) = mpsc::unbounded_channel();
        let mut session = Session {
            transcriber,
            out,
            limits,
            config: None,
            preroll: VecDeque::new(),
            total_samples: 0,
            odd_byte: None,
            current: None,
            next_seq: 0,
            partial_in_flight: false,
            partial_latency: std::time::Duration::ZERO,
            partial_tx,
            sample_rate: 16_000,
            model: String::new(),
            engine_id: None,
        };
        loop {
            tokio::select! {
                message = incoming.recv() => match message {
                    Some(m) => {
                        if session.handle(m).await.is_break() {
                            return session.summary();
                        }
                    }
                    None => {
                        // Client disconnected: drop pending work.
                        if let Some(c) = session.config.take() {
                            c.final_worker.abort();
                        }
                        return session.summary();
                    }
                },
                Some(result) = partial_rx.recv() => session.on_partial(result).await,
            }
        }
    }

    async fn send(&self, message: Outgoing) {
        let _ = self.out.send(message).await;
    }

    fn rate(&self) -> u32 {
        self.sample_rate
    }

    fn summary(&self) -> Summary {
        Summary {
            model: self.model.clone(),
            engine_id: self.engine_id.clone(),
            audio_seconds: self.seconds(self.total_samples),
        }
    }

    fn seconds(&self, sample: u64) -> f64 {
        (sample as f64 / self.rate() as f64 * 1000.0).round() / 1000.0
    }

    async fn handle(&mut self, message: Incoming) -> std::ops::ControlFlow<()> {
        use std::ops::ControlFlow::{Break, Continue};
        let event = match message {
            Incoming::Binary(bytes) => {
                self.audio(&bytes).await;
                return Continue(());
            }
            Incoming::Text(text) => match serde_json::from_str::<ClientEvent>(&text) {
                Ok(event) => event,
                Err(e) => {
                    self.send(error(
                        ErrorCode::InvalidEvent,
                        format!("invalid event: {e}"),
                    ))
                    .await;
                    return Continue(());
                }
            },
        };
        match event {
            ClientEvent::SessionUpdate(update) => self.configure(update).await,
            ClientEvent::AudioAppend { audio } => {
                match base64::engine::general_purpose::STANDARD.decode(audio.as_bytes()) {
                    Ok(bytes) => self.audio(&bytes).await,
                    Err(_) => {
                        self.send(error(ErrorCode::InvalidEvent, "audio must be base64"))
                            .await
                    }
                }
            }
            ClientEvent::AudioCommit => {
                if self.config.is_none() {
                    self.send(error(ErrorCode::InvalidEvent, "send session.update first"))
                        .await;
                } else {
                    self.finish_utterance(true).await;
                    if let Some(vad) = self.config.as_mut().and_then(|c| c.vad.as_mut()) {
                        vad.reset();
                    }
                }
            }
            ClientEvent::SessionClose => {
                self.close().await;
                return Break(());
            }
        }
        Continue(())
    }

    async fn configure(&mut self, update: SessionUpdate) {
        if self.config.is_some() {
            self.send(error(
                ErrorCode::InvalidEvent,
                "the session is already configured",
            ))
            .await;
            return;
        }
        if let Err(message) = update.validate() {
            self.send(error(ErrorCode::InvalidSettings, message)).await;
            return;
        }
        let (finals, rx) = mpsc::unbounded_channel();
        let final_worker =
            tokio::spawn(final_worker(self.transcriber.clone(), rx, self.out.clone()));
        let vad = update.vad.enabled.then(|| {
            let silero = self.limits.vad_model.clone().and_then(|model| {
                let opts = SileroVadOptions {
                    silence_ms: update.vad.silence_ms,
                    ..SileroVadOptions::default()
                };
                SileroVad::new(model, update.sample_rate, opts).ok()
            });
            match silero {
                Some(v) => Vad::Silero(Box::new(v)),
                None => Vad::Energy(EnergyVad::new(update.sample_rate, update.vad.silence_ms)),
            }
        });
        self.send(Outgoing::Event(ServerEvent::SessionCreated {
            session_id: uuid::Uuid::new_v4().to_string(),
            model: update.model.clone().unwrap_or_else(|| "default".into()),
            sample_rate: update.sample_rate,
        }))
        .await;
        self.sample_rate = update.sample_rate;
        self.model = update.model.clone().unwrap_or_else(|| "default".into());
        self.engine_id = Some(resolve_engine(update.model.as_deref())).filter(|e| !e.is_empty());
        self.config = Some(Configured {
            engine_id: resolve_engine(update.model.as_deref()),
            update,
            vad,
            finals,
            final_worker,
        });
    }

    async fn audio(&mut self, bytes: &[u8]) {
        if self.config.is_none() {
            self.send(error(ErrorCode::InvalidEvent, "send session.update first"))
                .await;
            return;
        }
        let encoding = self
            .config
            .as_ref()
            .map_or("pcm_s16le", |c| c.update.encoding.as_str());
        let samples: Vec<f32> = match encoding {
            "pcm_mulaw" => bytes.iter().map(|&b| g711::mulaw(b)).collect(),
            "pcm_alaw" => bytes.iter().map(|&b| g711::alaw(b)).collect(),
            _ => {
                let mut data = Vec::with_capacity(bytes.len() + 1);
                data.extend(self.odd_byte.take());
                data.extend_from_slice(bytes);
                if data.len() % 2 == 1 {
                    self.odd_byte = data.pop();
                }
                data.as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| i16::from_le_bytes(*pair) as f32 / 32768.0)
                    .collect()
            }
        };
        if samples.is_empty() {
            return;
        }

        let events = match self.config.as_mut().and_then(|c| c.vad.as_mut()) {
            Some(vad) => vad.push(&samples),
            None => Vec::new(),
        };
        let vad_enabled = self.config.as_ref().is_some_and(|c| c.vad.is_some());
        let mut pos = 0;
        for (offset, event) in events {
            self.take(&samples[pos..offset], vad_enabled).await;
            pos = offset;
            match event {
                VadEvent::SpeechStarted => self.start_utterance().await,
                VadEvent::SpeechStopped => {
                    if let Some(u) = &self.current {
                        let at_s = self.seconds(self.total_samples);
                        let id = u.id.clone();
                        self.send(Outgoing::Event(ServerEvent::SpeechStopped {
                            utterance_id: id,
                            at_s,
                        }))
                        .await;
                    }
                    self.finish_utterance(false).await;
                }
            }
        }
        self.take(&samples[pos..], vad_enabled).await;
        self.maybe_partial();
    }

    /// Appends samples to the open utterance (or the pre-roll when idle).
    async fn take(&mut self, samples: &[f32], vad_enabled: bool) {
        if samples.is_empty() {
            return;
        }
        self.total_samples += samples.len() as u64;
        if self.current.is_none() && !vad_enabled {
            self.open_utterance(self.total_samples - samples.len() as u64, Vec::new());
        }
        match &mut self.current {
            Some(u) => u.samples.extend_from_slice(samples),
            None => {
                self.preroll.extend(samples);
                let keep = (self.rate() * self.limits.preroll_ms / 1000) as usize;
                let excess = self.preroll.len().saturating_sub(keep);
                self.preroll.drain(..excess);
            }
        }
        let max = (self.rate() * self.limits.max_utterance_s) as usize;
        if self
            .current
            .as_ref()
            .is_some_and(|u| u.samples.len() >= max)
        {
            // Very long speech: finalize this part and keep listening in a new utterance.
            self.finish_utterance(false).await;
            if vad_enabled {
                self.open_utterance(self.total_samples, Vec::new());
            }
        }
    }

    fn open_utterance(&mut self, start_sample: u64, samples: Vec<f32>) {
        self.current = Some(Utterance {
            seq: self.next_seq,
            id: format!("utt_{}", uuid::Uuid::new_v4().simple()),
            start_sample,
            samples,
            partial_at_len: 0,
        });
        self.next_seq += 1;
    }

    async fn start_utterance(&mut self) {
        let preroll: Vec<f32> = self.preroll.drain(..).collect();
        let start = self.total_samples - preroll.len() as u64;
        self.open_utterance(start, preroll);
        if let Some(u) = &self.current {
            let event = ServerEvent::SpeechStarted {
                utterance_id: u.id.clone(),
                at_s: self.seconds(start),
            };
            self.send(Outgoing::Event(event)).await;
        }
    }

    /// Queues the open utterance for its final transcript.
    async fn finish_utterance(&mut self, manual: bool) {
        let Some(u) = self.current.take() else { return };
        let min = (self.rate() / 10) as usize; // 100 ms
        if u.samples.len() < min && manual {
            return;
        }
        let Some(config) = &self.config else { return };
        let job = FinalJob {
            id: u.id,
            start_s: self.seconds(u.start_sample),
            end_s: self.seconds(u.start_sample + u.samples.len() as u64),
            job: TranscribeJob {
                samples: u.samples,
                sample_rate: config.update.sample_rate,
                engine_id: config.engine_id.clone(),
                language: config.update.language.clone(),
                keyterms: config.update.keyterms.clone(),
                word_timestamps: config.update.word_timestamps,
            },
        };
        let _ = config.finals.send(job);
    }

    fn maybe_partial(&mut self) {
        let Some(config) = &self.config else { return };
        if !config.update.partials || self.partial_in_flight {
            return;
        }
        let rate = config.update.sample_rate as usize;
        let interval_ms = (self.limits.partial_interval_ms as u128)
            .max(self.partial_latency.as_millis() * 3 / 2) as usize;
        let interval = rate * interval_ms / 1000;
        let Some(u) = &mut self.current else { return };
        if u.samples.len() < rate / 2 || u.samples.len() - u.partial_at_len < interval {
            return;
        }
        u.partial_at_len = u.samples.len();
        self.partial_in_flight = true;
        let job = TranscribeJob {
            samples: u.samples.clone(),
            sample_rate: config.update.sample_rate,
            engine_id: config.engine_id.clone(),
            language: config.update.language.clone(),
            keyterms: config.update.keyterms.clone(),
            word_timestamps: false,
        };
        let seq = u.seq;
        let transcriber = self.transcriber.clone();
        let tx = self.partial_tx.clone();
        tokio::spawn(async move {
            let started = std::time::Instant::now();
            let text = transcriber.transcribe(job).await.map(|t| t.text);
            let _ = tx.send(PartialResult {
                seq,
                elapsed: started.elapsed(),
                text,
            });
        });
    }

    async fn on_partial(&mut self, result: PartialResult) {
        self.partial_in_flight = false;
        self.partial_latency = result.elapsed;
        let Some(u) = &self.current else { return };
        if u.seq != result.seq {
            return; // the utterance ended; its final supersedes this partial
        }
        match result.text {
            Ok(text) if !text.is_empty() => {
                let id = u.id.clone();
                self.send(Outgoing::Event(ServerEvent::TranscriptPartial {
                    utterance_id: id,
                    text,
                }))
                .await;
            }
            Ok(_) => {}
            Err(e) => self.send(error(error_code(&e), e.to_string())).await,
        }
        self.maybe_partial();
    }

    async fn close(&mut self) {
        // With VAD only an utterance in progress is open; without VAD, any buffered audio is.
        self.finish_utterance(true).await;
        if let Some(c) = self.config.take() {
            drop(c.finals);
            let _ = c.final_worker.await;
        }
        let audio_seconds = self.seconds(self.total_samples);
        self.send(Outgoing::Event(ServerEvent::SessionClosed {
            usage: Usage { audio_seconds },
        }))
        .await;
        self.send(Outgoing::Close {
            code: 1000,
            reason: "session closed".into(),
        })
        .await;
    }
}

async fn final_worker(
    transcriber: Arc<dyn Transcriber>,
    mut jobs: mpsc::UnboundedReceiver<FinalJob>,
    out: mpsc::Sender<Outgoing>,
) {
    while let Some(job) = jobs.recv().await {
        let word_timestamps = job.job.word_timestamps;
        let message = match transcriber.transcribe(job.job).await {
            Ok(t) => Outgoing::Event(ServerEvent::TranscriptFinal {
                utterance_id: job.id,
                text: t.text,
                language: t.language,
                start: job.start_s,
                end: job.end_s,
                words: word_timestamps.then(|| {
                    t.words
                        .into_iter()
                        .map(|w| Word {
                            start: round_ms(job.start_s + w.start),
                            end: round_ms(job.start_s + w.end),
                            ..w
                        })
                        .collect()
                }),
            }),
            Err(e) => error(error_code(&e), e.to_string()),
        };
        if out.send(message).await.is_err() {
            return;
        }
    }
}

fn round_ms(s: f64) -> f64 {
    (s * 1000.0).round() / 1000.0
}

// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(dead_code)]
use std::sync::{Arc, Mutex};

use swar_realtime::protocol::Word;
use swar_realtime::transcriber::{
    BoxFuture, TranscribeError, TranscribeJob, Transcriber, Transcript,
};

/// Answers "<n> ms" for each job (n = audio length) and records every job.
#[derive(Default)]
pub struct FakeTranscriber {
    pub jobs: Mutex<Vec<TranscribeJob>>,
    pub fail: Mutex<bool>,
}

impl Transcriber for FakeTranscriber {
    fn transcribe(&self, job: TranscribeJob) -> BoxFuture<'_, Result<Transcript, TranscribeError>> {
        Box::pin(async move {
            if *self.fail.lock().unwrap() {
                return Err(TranscribeError::Unavailable("worker down".into()));
            }
            let ms = job.samples.len() as u64 * 1000 / job.sample_rate as u64;
            self.jobs.lock().unwrap().push(job);
            Ok(Transcript {
                text: format!("{ms} ms"),
                language: Some("en".into()),
                words: vec![Word {
                    word: "hello".into(),
                    start: 0.1,
                    end: 0.4,
                    confidence: Some(0.9),
                }],
            })
        })
    }
}

pub fn fake() -> Arc<FakeTranscriber> {
    Arc::new(FakeTranscriber::default())
}

/// 16-bit PCM bytes: a 440 Hz tone (amp > 0) or silence.
pub fn pcm(ms: u32, rate: u32, amp: f32) -> Vec<u8> {
    (0..rate * ms / 1000)
        .flat_map(|i| {
            let v = amp * (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin();
            ((v * 32767.0) as i16).to_le_bytes()
        })
        .collect()
}

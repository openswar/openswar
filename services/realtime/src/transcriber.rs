// SPDX-License-Identifier: AGPL-3.0-or-later
//! Speech-to-text backend: the inference workers over gRPC (or a fake in tests).

use std::future::Future;
use std::pin::Pin;

use crate::protocol::Word;

pub mod pb {
    tonic::include_proto!("swar.inference.v1");
}

#[derive(Debug, Clone)]
pub struct TranscribeJob {
    /// Mono PCM samples in [-1, 1].
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    /// Engine id; empty selects the worker's default STT engine.
    pub engine_id: String,
    pub language: Option<String>,
    pub keyterms: Vec<String>,
    pub word_timestamps: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Transcript {
    pub text: String,
    pub language: Option<String>,
    /// Word timings relative to the start of the submitted audio.
    pub words: Vec<Word>,
}

#[derive(Debug, thiserror::Error)]
pub enum TranscribeError {
    #[error("{0}")]
    InvalidArgument(String),
    #[error("{0}")]
    NotFound(String),
    #[error("speech-to-text engine unavailable: {0}")]
    Unavailable(String),
    #[error("transcription failed: {0}")]
    Internal(String),
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Transcriber: Send + Sync + 'static {
    fn transcribe(&self, job: TranscribeJob) -> BoxFuture<'_, Result<Transcript, TranscribeError>>;
}

/// OpenAI aliases resolve to the worker's default speech-to-text engine.
pub fn resolve_engine(model: Option<&str>) -> String {
    match model {
        None | Some("whisper-1" | "gpt-4o-transcribe" | "gpt-4o-mini-transcribe") => String::new(),
        Some(id) => id.to_string(),
    }
}

/// 16-bit PCM WAV; the worker decodes any container through FFmpeg.
pub fn wav_bytes(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub struct GrpcTranscriber {
    client: pb::inference_client::InferenceClient<tonic::transport::Channel>,
}

impl GrpcTranscriber {
    /// Connects lazily, so the gateway starts even while workers are still loading.
    pub fn new(address: &str) -> anyhow::Result<Self> {
        let endpoint = tonic::transport::Endpoint::from_shared(address.to_string())?
            .connect_timeout(std::time::Duration::from_secs(5));
        Ok(Self {
            client: pb::inference_client::InferenceClient::new(endpoint.connect_lazy())
                .max_decoding_message_size(64 * 1024 * 1024),
        })
    }
}

impl Transcriber for GrpcTranscriber {
    fn transcribe(&self, job: TranscribeJob) -> BoxFuture<'_, Result<Transcript, TranscribeError>> {
        let mut client = self.client.clone();
        Box::pin(async move {
            let request = pb::TranscribeRequest {
                engine_id: job.engine_id,
                audio: wav_bytes(&job.samples, job.sample_rate),
                language: job.language.unwrap_or_default(),
                hotwords: job.keyterms,
                word_timestamps: job.word_timestamps,
                // New proto fields (prompt, task) keep their defaults: plain transcription.
                ..Default::default()
            };
            let mut req = tonic::Request::new(request);
            req.set_timeout(std::time::Duration::from_secs(60));
            let res = client.transcribe(req).await.map_err(|status| {
                let msg = status.message().to_string();
                match status.code() {
                    tonic::Code::InvalidArgument => TranscribeError::InvalidArgument(msg),
                    tonic::Code::NotFound => TranscribeError::NotFound(msg),
                    tonic::Code::Unavailable | tonic::Code::ResourceExhausted => {
                        TranscribeError::Unavailable(msg)
                    }
                    _ => TranscribeError::Internal(msg),
                }
            })?;
            let res = res.into_inner();
            Ok(Transcript {
                text: res.text.trim().to_string(),
                language: (!res.language.is_empty()).then_some(res.language),
                words: res
                    .words
                    .into_iter()
                    .map(|w| Word {
                        word: w.word.trim().to_string(),
                        start: w.start_s,
                        end: w.end_s,
                        confidence: (w.confidence > 0.0).then_some(w.confidence),
                    })
                    .collect(),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_and_samples() {
        let wav = wav_bytes(&[0.0, 1.0, -1.0, 2.0], 16_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(wav.len(), 44 + 8);
        let samples: Vec<i16> = wav[44..]
            .chunks(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        assert_eq!(samples, [0, 32767, -32767, 32767]);
    }

    #[test]
    fn aliases_use_the_default_engine() {
        assert_eq!(resolve_engine(None), "");
        assert_eq!(resolve_engine(Some("whisper-1")), "");
        assert_eq!(
            resolve_engine(Some("faster-whisper-large-v3-turbo")),
            "faster-whisper-large-v3-turbo"
        );
    }
}

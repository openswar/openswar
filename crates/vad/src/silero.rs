// SPDX-License-Identifier: Apache-2.0
//! Silero VAD v5 (snakers4/silero-vad v5.1.2, MIT; `models/LICENSE-silero-vad`).
//!
//! The model scores 32 ms frames (512 samples at 16 kHz, 256 at 8 kHz) with a recurrent state
//! and a short context of the previous frame. 24 and 48 kHz input is resampled to 16 kHz.

use std::sync::{Arc, Mutex};

use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;

use crate::{VadError, VadEvent};

/// The embedded model (2.3 MB).
pub const MODEL: &[u8] = include_bytes!("../models/silero_vad.onnx");
const STATE_LEN: usize = 2 * 128;

/// The loaded model: one ONNX Runtime session shared by every stream (inference on a 32 ms
/// frame takes well under a millisecond, so a lock is cheaper than a session per stream).
pub struct SileroModel {
    session: Mutex<Session>,
    _env: Environment,
}

impl std::fmt::Debug for SileroModel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SileroModel")
    }
}

impl SileroModel {
    pub fn load() -> Result<Arc<Self>, VadError> {
        let env = ort::init().with_name("swar-vad").build()?;
        let builder_error = |e: ort::Error<_>| VadError::Model(e.to_string());
        let session = Session::builder(&env)?
            .with_intra_threads(1)
            .map_err(builder_error)?
            .with_inter_threads(1)
            .map_err(builder_error)?
            .commit_from_memory(MODEL)?;
        Ok(Arc::new(Self {
            session: Mutex::new(session),
            _env: env,
        }))
    }

    /// Speech probability of one frame (`input` = context + frame); updates `state`.
    fn score(
        &self,
        input: Vec<f32>,
        state: &mut [f32; STATE_LEN],
        rate: i64,
    ) -> Result<f32, VadError> {
        let len = input.len();
        let x = Tensor::from_array(([1usize, len], input))?;
        let h = Tensor::from_array(([2usize, 1, 128], state.to_vec()))?;
        let sr = Tensor::from_array(((), vec![rate]))?;
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let out = session.run(ort::inputs!["input" => x, "state" => h, "sr" => sr])?;
        let (_, prob) = out["output"].try_extract_tensor::<f32>()?;
        let (_, next) = out["stateN"].try_extract_tensor::<f32>()?;
        if next.len() != STATE_LEN || prob.is_empty() {
            return Err(VadError::Model(format!(
                "output {} / state {}",
                prob.len(),
                next.len()
            )));
        }
        state.copy_from_slice(next);
        Ok(prob[0])
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SileroVadOptions {
    /// Probability at or above which a frame is speech.
    pub threshold: f32,
    /// Silence needed to end speech.
    pub silence_ms: u32,
}

impl Default for SileroVadOptions {
    fn default() -> Self {
        Self {
            threshold: 0.5,
            silence_ms: 600,
        }
    }
}

/// One audio stream's detector.
pub struct SileroVad {
    model: Arc<SileroModel>,
    opts: SileroVadOptions,
    /// Rate the model runs at (8000 or 16000).
    model_rate: u32,
    /// Input samples per model frame.
    frame_in: usize,
    /// Model samples per frame (512 or 256) and context length (64 or 32).
    frame_model: usize,
    context_len: usize,
    context: Vec<f32>,
    state: [f32; STATE_LEN],
    pending: Vec<f32>,
    in_speech: bool,
    /// Input samples seen so far (at frame ends).
    position: u64,
    /// Where the current run of silence started, while in speech.
    silence_from: Option<u64>,
    min_silence: u64,
    /// Frames whose inference failed (they count as silence).
    pub errors: u64,
    /// Probability of the last frame, for diagnostics.
    pub last_probability: f32,
}

impl SileroVad {
    pub fn new(
        model: Arc<SileroModel>,
        sample_rate: u32,
        opts: SileroVadOptions,
    ) -> Result<Self, VadError> {
        let model_rate = match sample_rate {
            8_000 => 8_000,
            16_000 | 24_000 | 32_000 | 48_000 => 16_000,
            other => return Err(VadError::SampleRate(other)),
        };
        let frame_model = if model_rate == 8_000 { 256 } else { 512 };
        let context_len = if model_rate == 8_000 { 32 } else { 64 };
        Ok(Self {
            model,
            opts,
            model_rate,
            frame_in: frame_model * sample_rate as usize / model_rate as usize,
            frame_model,
            context_len,
            context: vec![0.0; context_len],
            state: [0.0; STATE_LEN],
            pending: Vec::new(),
            in_speech: false,
            position: 0,
            silence_from: None,
            min_silence: u64::from(opts.silence_ms) * u64::from(sample_rate) / 1000,
            errors: 0,
            last_probability: 0.0,
        })
    }

    pub fn in_speech(&self) -> bool {
        self.in_speech
    }

    /// Feeds samples; returns events with the offset within `samples` of the end of the
    /// frame that triggered each one.
    pub fn push(&mut self, samples: &[f32]) -> Vec<(usize, VadEvent)> {
        let mut events = Vec::new();
        let carried = self.pending.len();
        self.pending.extend_from_slice(samples);
        let mut consumed = 0;
        while self.pending.len() - consumed >= self.frame_in {
            let frame = resample(
                &self.pending[consumed..consumed + self.frame_in],
                self.frame_model,
            );
            consumed += self.frame_in;
            self.position += self.frame_in as u64;
            let prob = self.score(frame);
            self.last_probability = prob;
            let end = consumed.saturating_sub(carried);
            let threshold = self.opts.threshold;
            // Hysteresis, as in Silero's VADIterator: speech ends only below threshold - 0.15.
            if prob >= threshold {
                self.silence_from = None;
                if !self.in_speech {
                    self.in_speech = true;
                    events.push((end, VadEvent::SpeechStarted));
                }
            } else if self.in_speech && prob < threshold - 0.15 {
                let from = *self
                    .silence_from
                    .get_or_insert(self.position - self.frame_in as u64);
                if self.position - from >= self.min_silence {
                    self.in_speech = false;
                    self.silence_from = None;
                    events.push((end, VadEvent::SpeechStopped));
                }
            }
        }
        self.pending.drain(..consumed);
        events
    }

    fn score(&mut self, frame: Vec<f32>) -> f32 {
        let mut input = Vec::with_capacity(self.context_len + frame.len());
        input.extend_from_slice(&self.context);
        input.extend_from_slice(&frame);
        self.context
            .copy_from_slice(&input[input.len() - self.context_len..]);
        match self
            .model
            .score(input, &mut self.state, i64::from(self.model_rate))
        {
            Ok(p) => p,
            Err(_) => {
                self.errors += 1;
                0.0
            }
        }
    }

    /// Forgets the current utterance (after a manual commit); keeps the model state.
    pub fn reset(&mut self) {
        self.in_speech = false;
        self.silence_from = None;
    }
}

/// Linear resampling of one frame to `len` samples (identity when the lengths match).
fn resample(input: &[f32], len: usize) -> Vec<f32> {
    if input.len() == len {
        return input.to_vec();
    }
    let step = input.len() as f32 / len as f32;
    (0..len)
        .map(|i| {
            // Average the input samples this output sample covers (a crude low-pass filter).
            let from = i as f32 * step;
            let to = ((i + 1) as f32 * step).min(input.len() as f32);
            let (a, b) = (from as usize, (to.ceil() as usize).max(from as usize + 1));
            let slice = &input[a..b.min(input.len())];
            slice.iter().sum::<f32>() / slice.len() as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_keeps_length_and_level() {
        let input = vec![0.5f32; 1536];
        let out = resample(&input, 512);
        assert_eq!(out.len(), 512);
        assert!(out.iter().all(|v| (v - 0.5).abs() < 1e-6));
        assert_eq!(resample(&input[..512], 512), input[..512].to_vec());
    }
}

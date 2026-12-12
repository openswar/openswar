// SPDX-License-Identifier: Apache-2.0
//! On-device dictation: record from the default microphone, transcribe with Whisper
//! (whisper.cpp) and format the result. No server and no network.

use std::path::Path;
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use swar_dictation::{Config, Formatter};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

/// Whisper wants 16 kHz mono f32.
pub const SAMPLE_RATE: u32 = 16_000;
/// Hard cap so a stuck key cannot fill memory: 10 minutes of audio.
const MAX_SAMPLES: usize = SAMPLE_RATE as usize * 600;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no microphone found")]
    NoMicrophone,
    #[error("microphone: {0}")]
    Audio(String),
    #[error("model: {0}")]
    Model(String),
    #[error("transcription: {0}")]
    Transcribe(String),
}

/// A running microphone capture. Drop or call [`Recording::finish`] to stop.
pub struct Recording {
    stream: cpal::Stream,
    samples: Arc<Mutex<Vec<f32>>>,
}

impl Recording {
    /// Starts capturing from the default input device.
    pub fn start() -> Result<Self, Error> {
        let device = cpal::default_host()
            .default_input_device()
            .ok_or(Error::NoMicrophone)?;
        let config = device
            .default_input_config()
            .map_err(|e| Error::Audio(e.to_string()))?;
        let channels = config.channels() as usize;
        let rate = config.sample_rate() as f64;
        let samples = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&samples);
        let mut resampler = Resampler::new(rate, f64::from(SAMPLE_RATE));
        let on_error = |e| tracing::warn!("microphone stream error: {e}");

        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => device.build_input_stream(
                config.config(),
                move |data: &[f32], _| push(&sink, &mut resampler, data, channels, |s| s),
                on_error,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                config.config(),
                move |data: &[i16], _| {
                    push(&sink, &mut resampler, data, channels, |s| {
                        f32::from(s) / 32768.0
                    })
                },
                on_error,
                None,
            ),
            other => return Err(Error::Audio(format!("unsupported sample format {other:?}"))),
        }
        .map_err(|e| Error::Audio(e.to_string()))?;
        stream.play().map_err(|e| Error::Audio(e.to_string()))?;
        Ok(Self { stream, samples })
    }

    /// Stops capturing and returns 16 kHz mono samples.
    pub fn finish(self) -> Vec<f32> {
        drop(self.stream);
        std::mem::take(&mut *self.samples.lock().unwrap_or_else(|p| p.into_inner()))
    }
}

fn push<T: Copy>(
    sink: &Mutex<Vec<f32>>,
    resampler: &mut Resampler,
    data: &[T],
    channels: usize,
    to_f32: impl Fn(T) -> f32,
) {
    let mut out = sink.lock().unwrap_or_else(|p| p.into_inner());
    for frame in data.chunks(channels.max(1)) {
        let mono = frame.iter().map(|&s| to_f32(s)).sum::<f32>() / frame.len() as f32;
        if let Some(s) = resampler.next(mono)
            && out.len() < MAX_SAMPLES
        {
            out.push(s);
        }
    }
}

/// Linear-interpolation resampler, enough for speech recognition input.
struct Resampler {
    step: f64,
    pos: f64,
    prev: f32,
}

impl Resampler {
    fn new(from: f64, to: f64) -> Self {
        Self {
            step: from / to,
            pos: 0.0,
            prev: 0.0,
        }
    }

    /// Feed one input sample; returns an output sample when one falls due.
    fn next(&mut self, sample: f32) -> Option<f32> {
        let out = if self.pos < 1.0 {
            let frac = self.pos as f32;
            let v = self.prev + (sample - self.prev) * frac;
            self.pos += self.step;
            Some(v)
        } else {
            None
        };
        self.pos -= 1.0;
        self.prev = sample;
        out
    }
}

/// A loaded Whisper model plus the text formatter.
pub struct Dictator {
    ctx: WhisperContext,
    formatter: Formatter,
    /// ISO language code, or `None` to auto-detect.
    pub language: Option<String>,
}

impl Dictator {
    pub fn load(model: &Path) -> Result<Self, Error> {
        let path = model
            .to_str()
            .ok_or_else(|| Error::Model("bad path".into()))?;
        let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
            .map_err(|e| Error::Model(e.to_string()))?;
        let formatter =
            Formatter::new(Config::default()).map_err(|e| Error::Model(e.to_string()))?;
        Ok(Self {
            ctx,
            formatter,
            language: None,
        })
    }

    /// Transcribes 16 kHz mono samples and applies the deterministic formatter.
    pub fn transcribe(&self, samples: &[f32]) -> Result<String, Error> {
        if samples.len() < SAMPLE_RATE as usize / 4 {
            return Ok(String::new());
        }
        let mut state = self
            .ctx
            .create_state()
            .map_err(|e| Error::Transcribe(e.to_string()))?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(self.language.as_deref());
        params.set_translate(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_special(false);
        params.set_print_timestamps(false);
        params.set_no_context(true);
        state
            .full(params, samples)
            .map_err(|e| Error::Transcribe(e.to_string()))?;
        let mut raw = String::new();
        for segment in state.as_iter() {
            raw.push_str(&segment.to_string());
        }
        Ok(self.formatter.format(raw.trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampler_halves_the_rate() {
        let mut r = Resampler::new(32_000.0, 16_000.0);
        let out: Vec<f32> = (0..100).filter_map(|i| r.next(i as f32)).collect();
        assert!((49..=51).contains(&out.len()), "got {}", out.len());
    }

    #[test]
    fn resampler_keeps_the_rate_when_equal() {
        let mut r = Resampler::new(16_000.0, 16_000.0);
        let out: Vec<f32> = (0..100).filter_map(|i| r.next(i as f32)).collect();
        assert_eq!(out.len(), 100);
    }
}

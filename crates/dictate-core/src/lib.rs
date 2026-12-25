// SPDX-License-Identifier: Apache-2.0
//! On-device dictation: record from the default microphone, transcribe with Whisper
//! (whisper.cpp) and format the result. No server and no network.

use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use swar_dictation::{Config, Formatter};
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

/// Whisper wants 16 kHz mono f32.
pub const SAMPLE_RATE: u32 = 16_000;
/// Longest recording kept, so that a stuck key cannot fill memory.
pub const MAX_SECONDS: u32 = 600;
const MAX_SAMPLES: usize = SAMPLE_RATE as usize * MAX_SECONDS as usize;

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

/// Names of the connected microphones, for [`Recording::start`].
pub fn microphones() -> Vec<String> {
    let Ok(devices) = cpal::default_host().input_devices() else {
        return Vec::new();
    };
    devices.filter_map(|d| device_name(&d)).collect()
}

fn device_name(device: &cpal::Device) -> Option<String> {
    Some(device.description().ok()?.name().to_owned())
}

/// The named microphone, or the system default if it is not connected.
fn find_device(name: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    name.and_then(|name| {
        host.input_devices()
            .ok()?
            .find(|d| device_name(d).as_deref() == Some(name))
    })
    .or_else(|| host.default_input_device())
}

/// A running microphone capture. Drop or call [`Recording::finish`] to stop.
pub struct Recording {
    stream: cpal::Stream,
    channels: Arc<Mutex<Vec<Channel>>>,
    /// Loudest sample since [`Recording::level`] was last called, as `f32` bits.
    level: Arc<AtomicU32>,
}

impl Recording {
    /// Starts capturing from the named microphone. Uses the system default for `None`, or if
    /// that microphone is not connected.
    pub fn start(microphone: Option<&str>) -> Result<Self, Error> {
        let device = find_device(microphone).ok_or(Error::NoMicrophone)?;
        let config = device
            .default_input_config()
            .map_err(|e| Error::Audio(e.to_string()))?;
        let count = usize::from(config.channels()).max(1);
        let step = f64::from(config.sample_rate()) / f64::from(SAMPLE_RATE);
        let channels = Arc::new(Mutex::new(vec![Channel::new(step); count]));
        let sink = Arc::clone(&channels);
        let level = Arc::new(AtomicU32::new(0));
        let meter = Arc::clone(&level);
        let on_error = |e| tracing::warn!("microphone stream error: {e}");

        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => device.build_input_stream(
                config.config(),
                move |data: &[f32], _| push(&sink, &meter, data, |s| s),
                on_error,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                config.config(),
                move |data: &[i16], _| push(&sink, &meter, data, |s| f32::from(s) / 32768.0),
                on_error,
                None,
            ),
            other => return Err(Error::Audio(format!("unsupported sample format {other:?}"))),
        }
        .map_err(|e| Error::Audio(e.to_string()))?;
        stream.play().map_err(|e| Error::Audio(e.to_string()))?;
        Ok(Self {
            stream,
            channels,
            level,
        })
    }

    /// Largest absolute sample since the last call, for a level meter.
    pub fn level(&self) -> f32 {
        f32::from_bits(self.level.swap(0, Ordering::Relaxed))
    }

    /// Stops capturing and returns 16 kHz mono samples at the level the device delivered:
    /// the loudest channel. Mixing would be worse, because the microphones of an array hear
    /// the voice slightly apart and partly cancel, and some interfaces leave channels empty.
    pub fn finish(self) -> Vec<f32> {
        drop(self.stream);
        let channels =
            std::mem::take(&mut *self.channels.lock().unwrap_or_else(|p| p.into_inner()));
        loudest(channels)
    }
}

fn loudest(channels: Vec<Channel>) -> Vec<f32> {
    let energy = |c: &Channel| c.samples.iter().map(|s| f64::from(s * s)).sum::<f64>();
    channels
        .into_iter()
        .max_by(|a, b| energy(a).total_cmp(&energy(b)))
        .map(|c| c.samples)
        .unwrap_or_default()
}

fn push<T: Copy>(
    sink: &Mutex<Vec<Channel>>,
    meter: &AtomicU32,
    data: &[T],
    to_f32: impl Fn(T) -> f32,
) {
    let loudest = data.iter().fold(0.0f32, |max, &s| max.max(to_f32(s).abs()));
    // The bits of non-negative floats sort like the floats themselves.
    meter.fetch_max(loudest.to_bits(), Ordering::Relaxed);
    let mut channels = sink.lock().unwrap_or_else(|p| p.into_inner());
    for frame in data.chunks(channels.len().max(1)) {
        for (channel, &sample) in channels.iter_mut().zip(frame) {
            channel.push(to_f32(sample));
        }
    }
}

/// One input channel, converted to 16 kHz. Each output sample is the average of the input
/// it covers, which also filters out most of what 16 kHz cannot represent.
#[derive(Clone)]
struct Channel {
    /// Input samples per output sample.
    step: f64,
    /// Input still needed for the next output sample.
    left: f64,
    sum: f64,
    samples: Vec<f32>,
}

impl Channel {
    fn new(step: f64) -> Self {
        Self {
            step,
            left: step,
            sum: 0.0,
            samples: Vec::new(),
        }
    }

    fn push(&mut self, sample: f32) {
        let sample = f64::from(sample);
        let mut width = 1.0;
        while width >= self.left {
            self.sum += sample * self.left;
            width -= self.left;
            if self.samples.len() < MAX_SAMPLES {
                self.samples.push((self.sum / self.step) as f32);
            }
            self.sum = 0.0;
            self.left = self.step;
        }
        self.sum += sample * width;
        self.left -= width;
    }
}

/// Largest absolute sample.
pub fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |max, s| max.max(s.abs()))
}

/// Raises quiet recordings to a normal level. MacBook microphones deliver raw audio where
/// ordinary speech can peak below 0.01.
fn normalize(samples: &[f32]) -> Vec<f32> {
    const TARGET: f32 = 0.5;
    const MAX_GAIN: f32 = 300.0;
    let peak = peak(samples);
    let gain = if peak > 0.0 {
        (TARGET / peak).clamp(1.0, MAX_GAIN)
    } else {
        1.0
    };
    samples.iter().map(|s| s * gain).collect()
}

#[derive(Debug, Default)]
pub struct Transcript {
    /// Empty if no words were heard.
    pub text: String,
    /// ISO code of the language Whisper used, if the model ran.
    pub language: Option<&'static str>,
}

/// How much of Whisper's 30-second window to compute, in its units of 20 ms; 0 is all of it.
/// Most dictations are far shorter, and on a processor the window is nearly all of the work.
/// With a GPU the full window is fast enough and slightly more accurate.
fn audio_window(samples: usize) -> i32 {
    const FULL: usize = 1500;
    /// Below this, tests started to repeat or misspell words.
    const SHORTEST: usize = 512;
    if cfg!(feature = "metal") {
        return 0;
    }
    let speech = samples / (SAMPLE_RATE as usize / 50);
    // Speech that fills the window to the end can come back garbled, so leave room.
    let window = (speech + speech / 4 + 64).max(SHORTEST);
    if window >= FULL { 0 } else { window as i32 }
}

/// One thread per physical core, assuming two logical ones each; more only get in the way.
fn threads() -> i32 {
    let logical = std::thread::available_parallelism().map_or(4, usize::from);
    (logical / 2).clamp(logical.min(4), 8) as i32
}

/// A loaded Whisper model plus the text formatter.
pub struct Dictator {
    /// Kept between dictations. That saves allocating it, and language detection uses the
    /// audio window of the previous run, which for a new state would be the slow full one.
    state: WhisperState,
    formatter: Formatter,
}

impl Dictator {
    pub fn load(model: &Path) -> Result<Self, Error> {
        let path = model
            .to_str()
            .ok_or_else(|| Error::Model("bad path".into()))?;
        let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
            .map_err(|e| Error::Model(e.to_string()))?;
        let state = ctx
            .create_state()
            .map_err(|e| Error::Model(e.to_string()))?;
        let formatter =
            Formatter::new(Config::default()).map_err(|e| Error::Model(e.to_string()))?;
        Ok(Self { state, formatter })
    }

    /// Transcribes 16 kHz mono samples and applies the deterministic formatter.
    /// `language` is an ISO code, or `None` to detect it.
    pub fn transcribe(
        &mut self,
        samples: &[f32],
        language: Option<&str>,
    ) -> Result<Transcript, Error> {
        // Given digital silence, Whisper answers "Thank you."
        if samples.len() < SAMPLE_RATE as usize / 4 || peak(samples) < 1e-5 {
            return Ok(Transcript::default());
        }
        let state = &mut self.state;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(language);
        params.set_translate(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_special(false);
        params.set_print_timestamps(false);
        params.set_no_context(true);
        params.set_audio_ctx(audio_window(samples.len()));
        params.set_n_threads(threads());
        state
            .full(params, &normalize(samples))
            .map_err(|e| Error::Transcribe(e.to_string()))?;
        let language = whisper_rs::get_lang_str(state.full_lang_id_from_state());
        let mut raw = String::new();
        for segment in state.as_iter() {
            // Whisper invents text for background noise but reports that it heard no speech.
            if segment.no_speech_probability() > 0.6 {
                continue;
            }
            raw.push_str(&segment.to_string());
        }
        // Background noise can come back as lone punctuation.
        if !raw.chars().any(char::is_alphanumeric) {
            raw.clear();
        }
        Ok(Transcript {
            text: self.formatter.format(raw.trim()),
            language,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(rate: u32, input: impl Iterator<Item = f32>) -> Vec<f32> {
        let mut channel = Channel::new(f64::from(rate) / f64::from(SAMPLE_RATE));
        input.for_each(|s| channel.push(s));
        channel.samples
    }

    #[test]
    fn converts_common_rates_to_16_khz() {
        for rate in [8_000, 16_000, 44_100, 48_000, 96_000] {
            let out = convert(rate, (0..rate).map(|_| 0.25));
            assert!(out.len().abs_diff(16_000) <= 1, "{rate}: {}", out.len());
            assert!(out.iter().all(|s| (s - 0.25).abs() < 1e-4), "{rate}");
        }
    }

    #[test]
    fn keeps_samples_when_the_rate_matches() {
        assert_eq!(
            convert(16_000, [0.1, -0.2, 0.3].into_iter()),
            [0.1, -0.2, 0.3]
        );
    }

    #[cfg(not(feature = "metal"))]
    #[test]
    fn short_dictations_use_a_short_window() {
        let window = |seconds: usize| audio_window(seconds * SAMPLE_RATE as usize);
        assert_eq!(window(2), 512);
        assert!(window(15) > 15 * 50 && window(15) < 1500);
        assert_eq!(window(28), 0);
        assert_eq!(window(90), 0);
    }

    #[test]
    fn uses_the_loudest_channel() {
        let sink = Mutex::new(vec![Channel::new(1.0); 3]);
        let meter = AtomicU32::new(0);
        push(&sink, &meter, &[0.0f32, 0.1, 0.5, 0.0, 0.1, -0.5], |s| s);
        assert_eq!(f32::from_bits(meter.into_inner()), 0.5);
        assert_eq!(loudest(sink.into_inner().unwrap()), [0.5, -0.5]);
    }

    #[test]
    fn raises_quiet_speech_but_leaves_loud_speech_alone() {
        assert!((peak(&normalize(&[0.003, -0.001])) - 0.5).abs() < 1e-6);
        assert_eq!(normalize(&[0.9, -0.8]), [0.9, -0.8]);
        assert_eq!(normalize(&[0.0; 3]), [0.0; 3]);
    }
}

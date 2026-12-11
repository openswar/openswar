// SPDX-License-Identifier: Apache-2.0
//! Voice activity detection for dictation (desktop) and realtime transcription (gateway).
//!
//! [`SileroVad`] runs the Silero VAD v5 model (MIT, embedded) with ONNX Runtime and turns its
//! per-frame speech probability into start/stop events with hysteresis, as Silero's own
//! `VADIterator` does. [`EnergyVad`] is a dependency-free fallback for clean microphones.
//! [`Vad`] wraps either behind one interface.

mod energy;
mod silero;

pub use energy::EnergyVad;
pub use silero::{SileroModel, SileroVad, SileroVadOptions};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadEvent {
    SpeechStarted,
    SpeechStopped,
}

#[derive(Debug, thiserror::Error)]
pub enum VadError {
    #[error("onnx runtime: {0}")]
    Ort(#[from] ort::Error),
    #[error("sample rate {0} is not supported")]
    SampleRate(u32),
    #[error("unexpected model output: {0}")]
    Model(String),
}

/// Either detector, behind one interface.
pub enum Vad {
    Energy(EnergyVad),
    Silero(Box<SileroVad>),
}

impl Vad {
    /// Feeds samples (mono, [-1, 1]); returns events in order with the sample offset within
    /// `samples` at which the frame that triggered each one ends.
    pub fn push(&mut self, samples: &[f32]) -> Vec<(usize, VadEvent)> {
        match self {
            Vad::Energy(v) => v.push(samples),
            Vad::Silero(v) => v.push(samples),
        }
    }

    /// Forgets the current utterance (after a manual commit).
    pub fn reset(&mut self) {
        match self {
            Vad::Energy(v) => v.reset(),
            Vad::Silero(v) => v.reset(),
        }
    }

    pub fn in_speech(&self) -> bool {
        match self {
            Vad::Energy(v) => v.in_speech(),
            Vad::Silero(v) => v.in_speech(),
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Vad::Energy(_) => "energy",
            Vad::Silero(_) => "silero",
        }
    }
}

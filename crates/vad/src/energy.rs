// SPDX-License-Identifier: Apache-2.0
//! Energy-based voice activity detection over 20 ms frames: adequate for clean microphone
//! input and push-to-talk, with no model to load.

use crate::VadEvent;

pub struct EnergyVad {
    frame_len: usize,
    pending: Vec<f32>,
    noise_floor: f32,
    in_speech: bool,
    speech_run: u32,
    silence_run: u32,
    silence_frames_to_stop: u32,
}

/// Frames of consecutive speech needed to start (debounces clicks).
const START_FRAMES: u32 = 3;
/// Absolute minimum RMS treated as speech (about -40 dBFS).
const MIN_THRESHOLD: f32 = 0.01;
const FRAME_MS: u32 = 20;

impl EnergyVad {
    pub fn new(sample_rate: u32, silence_ms: u32) -> Self {
        Self {
            frame_len: (sample_rate * FRAME_MS / 1000) as usize,
            pending: Vec::new(),
            noise_floor: MIN_THRESHOLD / 3.0,
            in_speech: false,
            speech_run: 0,
            silence_run: 0,
            silence_frames_to_stop: silence_ms.div_ceil(FRAME_MS),
        }
    }

    pub fn in_speech(&self) -> bool {
        self.in_speech
    }

    /// Feeds samples; returns events in order with the sample offset (within `samples`)
    /// at which each frame that triggered them ends.
    pub fn push(&mut self, samples: &[f32]) -> Vec<(usize, VadEvent)> {
        let mut events = Vec::new();
        let carried = self.pending.len();
        self.pending.extend_from_slice(samples);
        let mut consumed = 0;
        while self.pending.len() - consumed >= self.frame_len {
            let frame = &self.pending[consumed..consumed + self.frame_len];
            consumed += self.frame_len;
            let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
            let threshold = (self.noise_floor * 3.0).max(MIN_THRESHOLD);
            let speech = rms > threshold;
            if !speech && !self.in_speech {
                // Track background noise slowly while idle.
                self.noise_floor = 0.95 * self.noise_floor + 0.05 * rms;
            }
            let end_offset = consumed.saturating_sub(carried);
            if self.in_speech {
                if speech {
                    self.silence_run = 0;
                } else {
                    self.silence_run += 1;
                    if self.silence_run >= self.silence_frames_to_stop {
                        self.in_speech = false;
                        self.speech_run = 0;
                        self.silence_run = 0;
                        events.push((end_offset, VadEvent::SpeechStopped));
                    }
                }
            } else if speech {
                self.speech_run += 1;
                if self.speech_run >= START_FRAMES {
                    self.in_speech = true;
                    self.silence_run = 0;
                    events.push((end_offset, VadEvent::SpeechStarted));
                }
            } else {
                self.speech_run = 0;
            }
        }
        self.pending.drain(..consumed);
        events
    }

    /// Forgets the current utterance (after a manual commit).
    pub fn reset(&mut self) {
        self.in_speech = false;
        self.speech_run = 0;
        self.silence_run = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(ms: u32, rate: u32, amp: f32) -> Vec<f32> {
        (0..rate * ms / 1000)
            .map(|i| amp * (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin())
            .collect()
    }

    #[test]
    fn detects_speech_then_silence() {
        let mut vad = EnergyVad::new(16_000, 300);
        assert!(vad.push(&tone(500, 16_000, 0.0)).is_empty());
        let started = vad.push(&tone(400, 16_000, 0.3));
        assert_eq!(started.len(), 1);
        assert_eq!(started[0].1, VadEvent::SpeechStarted);
        // Third 20 ms frame: 3 * 320 samples.
        assert_eq!(started[0].0, 960);
        assert!(vad.in_speech());
        // Silence shorter than the hangover keeps the utterance open.
        assert!(vad.push(&tone(200, 16_000, 0.0)).is_empty());
        let stopped = vad.push(&tone(200, 16_000, 0.0));
        assert_eq!(
            stopped.iter().map(|e| e.1).collect::<Vec<_>>(),
            [VadEvent::SpeechStopped]
        );
        assert!(!vad.in_speech());
    }

    #[test]
    fn ignores_short_clicks_and_quiet_noise() {
        let mut vad = EnergyVad::new(16_000, 300);
        let mut audio = tone(40, 16_000, 0.5);
        audio.extend(tone(500, 16_000, 0.002));
        assert!(vad.push(&audio).is_empty());
    }

    #[test]
    fn handles_frames_split_across_pushes() {
        let mut vad = EnergyVad::new(16_000, 300);
        let audio = tone(200, 16_000, 0.3);
        let mut events = Vec::new();
        for chunk in audio.chunks(77) {
            events.extend(vad.push(chunk));
        }
        assert_eq!(events.len(), 1);
    }
}

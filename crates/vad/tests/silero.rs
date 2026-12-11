// SPDX-License-Identifier: Apache-2.0
use swar_vad::{EnergyVad, SileroModel, SileroVad, SileroVadOptions, Vad, VadEvent};

fn speech() -> Vec<f32> {
    include_bytes!("data/speech-16k.raw")
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect()
}

fn silence(ms: usize, rate: usize) -> Vec<f32> {
    vec![0.0; rate * ms / 1000]
}

/// Deterministic white noise at roughly `amp` RMS.
fn noise(ms: usize, rate: usize, amp: f32) -> Vec<f32> {
    let mut x: u32 = 0x1234_5678;
    (0..rate * ms / 1000)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            (x as f32 / u32::MAX as f32 * 2.0 - 1.0) * amp * 1.7
        })
        .collect()
}

/// Simple rate change for tests (linear interpolation).
fn to_rate(samples: &[f32], rate: usize) -> Vec<f32> {
    let n = samples.len() * rate / 16_000;
    (0..n)
        .map(|i| {
            let pos = i as f32 * 16_000.0 / rate as f32;
            let a = pos as usize;
            let t = pos - a as f32;
            let s0 = samples[a.min(samples.len() - 1)];
            let s1 = samples[(a + 1).min(samples.len() - 1)];
            s0 + (s1 - s0) * t
        })
        .collect()
}

/// Events with their position in seconds, feeding `audio` in 100 ms pieces.
fn run(vad: &mut Vad, audio: &[f32], rate: usize) -> Vec<(f32, VadEvent)> {
    let mut at = 0;
    let mut out = Vec::new();
    for chunk in audio.chunks(rate / 10) {
        for (offset, event) in vad.push(chunk) {
            out.push(((at + offset) as f32 / rate as f32, event));
        }
        at += chunk.len();
    }
    out
}

#[test]
fn finds_speech_at_every_rate_and_ignores_noise() {
    let model = SileroModel::load().unwrap();
    for rate in [8_000, 16_000, 24_000, 48_000] {
        let mut audio = silence(1_000, rate);
        audio.extend(to_rate(&speech(), rate));
        audio.extend(silence(1_500, rate));
        let opts = SileroVadOptions {
            threshold: 0.5,
            silence_ms: 500,
        };
        let mut vad = Vad::Silero(Box::new(
            SileroVad::new(model.clone(), rate as u32, opts).unwrap(),
        ));
        let events = run(&mut vad, &audio, rate);
        assert_eq!(
            events.iter().map(|e| e.1).collect::<Vec<_>>(),
            [VadEvent::SpeechStarted, VadEvent::SpeechStopped],
            "{rate} Hz: {events:?}"
        );
        // Speech begins at 1.0 s (plus the voice's own lead-in) and lasts about 3 s.
        assert!(
            (1.0..1.6).contains(&events[0].0),
            "{rate} Hz start {events:?}"
        );
        assert!(
            (3.5..4.8).contains(&events[1].0),
            "{rate} Hz stop {events:?}"
        );
    }

    // Steady noise loud enough to fool an energy detector is not speech to Silero.
    let hiss = noise(3_000, 16_000, 0.05);
    let mut silero = Vad::Silero(Box::new(
        SileroVad::new(model.clone(), 16_000, SileroVadOptions::default()).unwrap(),
    ));
    assert!(run(&mut silero, &hiss, 16_000).is_empty());
    let mut energy = Vad::Energy(EnergyVad::new(16_000, 600));
    assert!(!run(&mut energy, &hiss, 16_000).is_empty());
}

#[test]
fn refuses_unsupported_rates() {
    let model = SileroModel::load().unwrap();
    assert!(SileroVad::new(model, 44_100, SileroVadOptions::default()).is_err());
}

// SPDX-License-Identifier: Apache-2.0
//! `transcribe_raw MODEL.bin AUDIO.f32 [lang]`: AUDIO is 16 kHz mono little-endian f32,
//! for example `ffmpeg -i in.wav -ar 16000 -ac 1 -f f32le out.f32`.

use std::{env, fs, path::PathBuf};
use swar_dictate_core::Dictator;

fn main() {
    let mut args = env::args().skip(1);
    let model = PathBuf::from(args.next().expect("model path"));
    let audio = fs::read(args.next().expect("audio path")).expect("read audio");
    let samples: Vec<f32> = audio
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let mut d = Dictator::load(&model).expect("load model");
    let language = args.next();
    // Like the app: a first run on a second of faint noise prepares everything.
    let noise: Vec<f32> = (0..16_000).map(|i| (i % 7) as f32 * 1e-5).collect();
    d.transcribe(&noise, None).expect("warm up");
    let started = std::time::Instant::now();
    let result = d
        .transcribe(&samples, language.as_deref())
        .expect("transcribe");
    eprintln!("took {:.1}s", started.elapsed().as_secs_f32());
    println!("[{}] {}", result.language.unwrap_or("?"), result.text);
}

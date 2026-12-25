// SPDX-License-Identifier: Apache-2.0
//! `cargo run -p swar-dictate-core --example dictate_once -- MODEL.bin [seconds] [lang]`
//! Records from the microphone, then prints the formatted transcript.

use std::{env, path::PathBuf, thread, time::Duration};
use swar_dictate_core::{Dictator, Recording};

fn main() {
    let mut args = env::args().skip(1);
    let model = PathBuf::from(args.next().expect("model path"));
    let secs: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(5);
    let mut dictator = Dictator::load(&model).expect("load model");
    let language = args.next();
    eprintln!("Speak now ({secs}s)...");
    let rec = Recording::start(None).expect("microphone");
    thread::sleep(Duration::from_secs(secs));
    let samples = rec.finish();
    eprintln!("Captured {} samples, transcribing...", samples.len());
    let result = dictator
        .transcribe(&samples, language.as_deref())
        .expect("transcribe");
    println!("[{}] {}", result.language.unwrap_or("?"), result.text);
}

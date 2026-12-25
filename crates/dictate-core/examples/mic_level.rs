// SPDX-License-Identifier: Apache-2.0
//! Records two seconds and prints how much sound arrived, without keeping any of it.

use std::{thread, time::Duration};
use swar_dictate_core::{Recording, peak};

fn main() {
    let rec = Recording::start(None).expect("microphone");
    thread::sleep(Duration::from_secs(2));
    let samples = rec.finish();
    println!("{} samples, peak {:.5}", samples.len(), peak(&samples));
}

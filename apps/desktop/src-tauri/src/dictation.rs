// SPDX-License-Identifier: AGPL-3.0-or-later
//! Hold-to-talk dictation: a global hotkey starts the microphone, releasing it transcribes
//! on the device and pastes the text at the cursor. All audio work runs on one worker
//! thread because microphone streams are not `Send` on every platform.

use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use arboard::Clipboard;
use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use swar_dictate_core::{Dictator, Recording};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Hold this to dictate.
pub const HOTKEY: &str = "CmdOrCtrl+Shift+Space";

/// A short system sound so you know the microphone is live and when text is on its way.
fn chirp(_name: &str) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("afplay")
        .arg(format!("/System/Library/Sounds/{_name}.aiff"))
        .spawn();
}

enum Command {
    Start,
    Stop,
}

/// Handle used by the hotkey callback to talk to the worker thread.
pub struct Dictation(Sender<Command>);

/// Where the Whisper model lives: `SWAR_MODEL` if set, else `<app data>/models/ggml-base.bin`.
fn model_path(app: &AppHandle) -> PathBuf {
    if let Ok(p) = std::env::var("SWAR_MODEL") {
        return PathBuf::from(p);
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("models")
        .join("ggml-base.bin")
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let (tx, rx) = mpsc::channel::<Command>();
    let model = model_path(app);
    std::thread::Builder::new()
        .name("dictation".into())
        .spawn(move || {
            let dictator = match Dictator::load(&model) {
                Ok(d) => Some(d),
                Err(e) => {
                    eprintln!("dictation disabled: cannot load {}: {e}", model.display());
                    None
                }
            };
            let mut recording: Option<Recording> = None;
            while let Ok(cmd) = rx.recv() {
                match cmd {
                    Command::Start if recording.is_none() => match Recording::start() {
                        Ok(r) => {
                            chirp("Tink");
                            recording = Some(r);
                        }
                        Err(e) => eprintln!("microphone: {e}"),
                    },
                    Command::Start => {}
                    Command::Stop => {
                        let Some(rec) = recording.take() else {
                            continue;
                        };
                        let samples = rec.finish();
                        chirp("Pop");
                        let Some(d) = dictator.as_ref() else { continue };
                        match d.transcribe(&samples) {
                            Ok(text) if !text.is_empty() => {
                                if let Err(e) = paste(&text) {
                                    eprintln!("paste: {e}");
                                }
                            }
                            Ok(_) => {}
                            Err(e) => eprintln!("transcribe: {e}"),
                        }
                    }
                }
            }
        })?;
    #[cfg(target_os = "macos")]
    {
        let fn_tx = tx.clone();
        std::thread::Builder::new()
            .name("fn-key".into())
            .spawn(move || {
                let result = crate::fn_key::listen(move |down| {
                    let _ = fn_tx.send(if down { Command::Start } else { Command::Stop });
                });
                if let Err(e) = result {
                    eprintln!("{e}");
                }
            })?;
    }
    app.manage(Dictation(tx));

    let shortcut: Shortcut = HOTKEY.parse()?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if let Some(state) = app.try_state::<Dictation>() {
                let cmd = match event.state() {
                    ShortcutState::Pressed => Command::Start,
                    ShortcutState::Released => Command::Stop,
                };
                let _ = state.0.send(cmd);
            }
        })?;
    Ok(())
}

/// Puts `text` on the clipboard, presses paste, then restores the previous clipboard text.
fn paste(text: &str) -> Result<(), Box<dyn std::error::Error>> {
    let mut clipboard = Clipboard::new()?;
    let previous = clipboard.get_text().ok();
    clipboard.set_text(text)?;
    std::thread::sleep(Duration::from_millis(60));

    let mut keys = Enigo::new(&Settings::default())?;
    #[cfg(target_os = "macos")]
    let modifier = Key::Meta;
    #[cfg(not(target_os = "macos"))]
    let modifier = Key::Control;
    keys.key(modifier, Direction::Press)?;
    keys.key(Key::Unicode('v'), Direction::Click)?;
    keys.key(modifier, Direction::Release)?;

    // Give the target app time to read the clipboard before putting the old text back.
    std::thread::sleep(Duration::from_millis(400));
    if let Some(previous) = previous {
        let _ = clipboard.set_text(previous);
    }
    Ok(())
}

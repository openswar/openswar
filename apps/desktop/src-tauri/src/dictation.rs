// SPDX-License-Identifier: AGPL-3.0-or-later
//! Hold-to-talk dictation: a global hotkey starts the microphone, releasing it transcribes
//! on the device and pastes the text at the cursor. All audio work runs on one worker
//! thread because microphone streams are not `Send` on every platform.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use arboard::Clipboard;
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
    /// Free the model, then answer.
    Quit(Sender<()>),
}

/// Handle used by the hotkey callback to talk to the worker thread.
pub struct Dictation(Sender<Command>);

/// Best first. Both are multilingual whisper.cpp models.
const MODELS: [&str; 2] = ["ggml-large-v3-turbo-q5_0.bin", "ggml-base.bin"];

/// `SWAR_MODEL` if set, else the best model present in `<app data>/models`.
pub fn model_path(app: &AppHandle) -> PathBuf {
    if let Ok(p) = std::env::var("SWAR_MODEL") {
        return PathBuf::from(p);
    }
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("models");
    MODELS
        .iter()
        .map(|name| dir.join(name))
        .find(|p| p.exists())
        .unwrap_or_else(|| dir.join(MODELS[0]))
}

static LOG: OnceLock<PathBuf> = OnceLock::new();

/// Apps opened from Finder have no terminal, so problems also go to a small log file that
/// is reset at each start. Never log what the user said.
fn log(message: &str) {
    eprintln!("{message}");
    if let Some(path) = LOG.get()
        && let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
    {
        let _ = writeln!(file, "{message}");
    }
}

fn open_log(dir: &Path) {
    let path = dir.join("dictation.log");
    if std::fs::create_dir_all(dir).is_ok() && std::fs::write(&path, "").is_ok() {
        let _ = LOG.set(path);
    }
}

/// No signal at all, which is what macOS delivers when microphone access is denied.
/// Whisper invents text for silence, so do not send it any.
fn is_silent(samples: &[f32]) -> bool {
    samples.iter().all(|s| s.abs() < 0.001)
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if let Ok(dir) = app.path().app_log_dir() {
        open_log(&dir);
    }
    let (tx, rx) = mpsc::channel::<Command>();
    let model = model_path(app);
    std::thread::Builder::new()
        .name("dictation".into())
        .spawn(move || {
            let dictator = match Dictator::load(&model) {
                Ok(d) => {
                    log(&format!("model ready: {}", model.display()));
                    Some(d)
                }
                Err(e) => {
                    log(&format!(
                        "dictation disabled: cannot load {}: {e}",
                        model.display()
                    ));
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
                    Command::Quit(done) => {
                        drop(recording.take());
                        drop(dictator);
                        let _ = done.send(());
                        return;
                    }
                    Command::Stop => {
                        let Some(rec) = recording.take() else {
                            continue;
                        };
                        let samples = rec.finish();
                        chirp("Pop");
                        if is_silent(&samples) {
                            log("no sound recorded: check the microphone permission");
                            continue;
                        }
                        let Some(d) = dictator.as_ref() else { continue };
                        match d.transcribe(&samples) {
                            Ok(text) if !text.is_empty() => {
                                if let Err(e) = paste(&text) {
                                    log(&format!("paste: {e}"));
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
                // Permissions can be granted while we run, so keep trying.
                // The setup screen asks for them; see setup.rs.
                if !crate::macos::can_paste(false) {
                    log("waiting for the Accessibility permission");
                }
                if !crate::macos::can_listen() {
                    log("waiting for the Input Monitoring permission");
                }
                loop {
                    if crate::macos::can_listen() {
                        log("listening for the Fn key");
                        let tx = fn_tx.clone();
                        let result = crate::fn_key::listen(move |down| {
                            let _ = tx.send(if down { Command::Start } else { Command::Stop });
                        });
                        if let Err(e) = result {
                            log(&e);
                        }
                    }
                    std::thread::sleep(Duration::from_secs(2));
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

/// Frees the speech model before the process exits. whisper.cpp aborts in its exit handlers
/// if a model still holds GPU memory. Waits for a transcription in progress.
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<Dictation>() else {
        return;
    };
    let (done, finished) = mpsc::channel();
    if state.0.send(Command::Quit(done)).is_ok()
        && finished.recv_timeout(Duration::from_secs(10)).is_err()
    {
        log("the speech model was not released before exit");
    }
}

/// Puts `text` on the clipboard, presses paste, then restores the previous clipboard text.
fn paste(text: &str) -> Result<(), Box<dyn std::error::Error>> {
    let mut clipboard = Clipboard::new()?;
    let previous = clipboard.get_text().ok();
    clipboard.set_text(text)?;
    #[cfg(target_os = "macos")]
    if !crate::macos::can_paste(false) {
        return Err("Accessibility permission is missing; the text is on the clipboard".into());
    }
    std::thread::sleep(Duration::from_millis(60));
    press_paste()?;

    // Give the target app time to read the clipboard before putting the old text back.
    std::thread::sleep(Duration::from_millis(400));
    if let Some(previous) = previous {
        let _ = clipboard.set_text(previous);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
use crate::macos::press_paste;

#[cfg(not(target_os = "macos"))]
fn press_paste() -> Result<(), Box<dyn std::error::Error>> {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    let mut keys = Enigo::new(&Settings::default())?;
    keys.key(Key::Control, Direction::Press)?;
    let pressed = keys.key(Key::Unicode('v'), Direction::Click);
    // Always let go of Ctrl, even if the V press failed.
    keys.key(Key::Control, Direction::Release)?;
    pressed?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_silent;

    #[test]
    fn silence_is_skipped_but_quiet_speech_is_not() {
        assert!(is_silent(&[]));
        assert!(is_silent(&[0.0; 100]));
        assert!(!is_silent(&[0.0, 0.01, 0.0]));
    }
}

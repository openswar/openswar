// SPDX-License-Identifier: AGPL-3.0-or-later
//! Hold-to-talk dictation: a global hotkey starts the microphone, releasing it transcribes
//! on the device and pastes the text at the cursor. One thread owns the microphone, because
//! its streams are not `Send` on every platform, and another owns the speech model.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::Duration;

use arboard::Clipboard;
use swar_dictate_core::{Dictator, Recording, SAMPLE_RATE, peak};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::model::{self, ModelState};

/// Hold this to dictate.
pub const HOTKEY: &str = "CmdOrCtrl+Shift+Space";

/// A short system sound so you know the microphone is live and when text is on its way.
fn chirp(_name: &str) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("afplay")
        .arg(format!("/System/Library/Sounds/{_name}.aiff"))
        .spawn();
}

/// For the recorder thread.
enum Command {
    Start,
    Stop,
}

/// For the transcriber thread.
enum Job {
    Load(PathBuf),
    Type(Vec<f32>),
    /// Free the model, then answer.
    Quit(Sender<()>),
}

/// Handle used by the hotkey callback to talk to the worker thread.
pub struct Dictation {
    keys: Sender<Command>,
    jobs: Sender<Job>,
}

/// Why the last dictation typed nothing, shown on the Home page. `None` after a success.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Issue {
    /// The microphone could not be opened.
    Microphone,
    /// The microphone delivered no signal at all.
    Silent,
    /// There was sound but no words.
    NoWords,
    /// Not allowed to paste; the text is on the clipboard.
    Paste,
    /// Dictated before the model was ready.
    Model,
    Failed,
}

static ISSUE: Mutex<Option<Issue>> = Mutex::new(None);

pub fn issue() -> Option<Issue> {
    *ISSUE.lock().unwrap_or_else(PoisonError::into_inner)
}

fn set_issue(issue: Option<Issue>) {
    *ISSUE.lock().unwrap_or_else(PoisonError::into_inner) = issue;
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

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if let Ok(dir) = app.path().app_log_dir() {
        open_log(&dir);
    }
    let (keys, key_events) = mpsc::channel::<Command>();
    let (jobs, job_queue) = mpsc::channel::<Job>();
    let recordings = jobs.clone();
    std::thread::Builder::new()
        .name("recorder".into())
        .spawn(move || record(&key_events, &recordings))?;
    std::thread::Builder::new()
        .name("transcriber".into())
        .spawn(move || transcribe(&job_queue))?;
    let path = model::path(app);
    if path.exists() {
        jobs.send(Job::Load(path))?;
    } else {
        model::set_state(model::missing());
    }
    #[cfg(target_os = "macos")]
    {
        let fn_tx = keys.clone();
        std::thread::Builder::new()
            .name("fn-key".into())
            .spawn(move || watch_fn_key(&fn_tx))?;
    }
    app.manage(Dictation { keys, jobs });

    let shortcut: Shortcut = HOTKEY.parse()?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if let Some(state) = app.try_state::<Dictation>() {
                let cmd = match event.state() {
                    ShortcutState::Pressed => Command::Start,
                    ShortcutState::Released => Command::Stop,
                };
                let _ = state.keys.send(cmd);
            }
        })?;
    Ok(())
}

/// Downloads the model if it is missing, then loads it.
pub fn download_model(app: &AppHandle) {
    let Some(state) = app.try_state::<Dictation>() else {
        return;
    };
    let jobs = state.jobs.clone();
    let path = model::path(app);
    model::download(path.clone(), move || {
        let _ = jobs.send(Job::Load(path));
    });
}

/// Permission can be granted, or taken away, while we run, so keep trying.
#[cfg(target_os = "macos")]
fn watch_fn_key(tx: &Sender<Command>) {
    let mut waiting = false;
    loop {
        if crate::macos::can_paste(false) {
            waiting = false;
            log("listening for the Fn key");
            let tx = tx.clone();
            let result = crate::fn_key::listen(move |down| {
                let _ = tx.send(if down { Command::Start } else { Command::Stop });
            });
            if let Err(e) = result {
                log(&e);
            }
        } else if !waiting {
            waiting = true;
            log("waiting for the Accessibility permission");
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Owns the microphone. Separate from transcription so that the next dictation can start
/// while the last one is still being worked on.
fn record(keys: &Receiver<Command>, jobs: &Sender<Job>) {
    let mut recording: Option<Recording> = None;
    while let Ok(command) = keys.recv() {
        match command {
            Command::Start if recording.is_some() => {}
            Command::Start => match Recording::start() {
                Ok(r) => {
                    chirp("Tink");
                    recording = Some(r);
                }
                Err(e) => {
                    log(&format!("microphone: {e}"));
                    set_issue(Some(Issue::Microphone));
                }
            },
            Command::Stop => {
                if let Some(rec) = recording.take() {
                    let samples = rec.finish();
                    chirp("Pop");
                    let _ = jobs.send(Job::Type(samples));
                }
            }
        }
    }
}

/// Owns the speech model. Handles recordings in the order they were made.
fn transcribe(jobs: &Receiver<Job>) {
    let mut dictator: Option<Dictator> = None;
    while let Ok(job) = jobs.recv() {
        match job {
            Job::Load(path) => {
                model::set_state(ModelState::Loading);
                match Dictator::load(&path) {
                    Ok(d) => {
                        // The first run prepares the GPU and is slow; do it before the user waits.
                        let _ = d.transcribe(&warm_up_noise());
                        dictator = Some(d);
                        model::set_state(ModelState::Ready);
                        log("model ready");
                    }
                    Err(e) => {
                        log(&format!("cannot load {}: {e}", path.display()));
                        model::set_state(ModelState::Failed {
                            message: e.to_string(),
                        });
                    }
                }
            }
            Job::Type(samples) => {
                let started = std::time::Instant::now();
                let issue = finish(dictator.as_ref(), &samples).err();
                // Levels only, never words: enough to tell a muted microphone from a bug.
                log(&format!(
                    "recorded {:.1}s, peak {:.5}: {} after {:.1}s",
                    samples.len() as f32 / SAMPLE_RATE as f32,
                    peak(&samples),
                    issue.map_or("typed".into(), |i| format!("{i:?}")),
                    started.elapsed().as_secs_f32(),
                ));
                set_issue(issue);
            }
            Job::Quit(done) => {
                drop(dictator);
                let _ = done.send(());
                return;
            }
        }
    }
}

/// One second of quiet noise: digital silence would be skipped without running the model.
fn warm_up_noise() -> Vec<f32> {
    let mut seed = 1u32;
    (0..SAMPLE_RATE)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as f32 / 65_536.0 * 0.0002 - 0.0001
        })
        .collect()
}

/// Transcribes and pastes one recording.
fn finish(dictator: Option<&Dictator>, samples: &[f32]) -> Result<(), Issue> {
    let dictator = dictator.ok_or(Issue::Model)?;
    // A quick tap of the key, for example to press Fn with an arrow.
    if samples.len() < SAMPLE_RATE as usize / 4 {
        return Err(Issue::NoWords);
    }
    if peak(samples) == 0.0 {
        return Err(Issue::Silent);
    }
    let text = dictator.transcribe(samples).map_err(|e| {
        log(&format!("transcribe: {e}"));
        Issue::Failed
    })?;
    if text.is_empty() {
        return Err(Issue::NoWords);
    }
    paste(&text).map_err(|e| {
        log(&format!("paste: {e}"));
        Issue::Paste
    })
}

/// Frees the speech model before the process exits. whisper.cpp aborts in its exit handlers
/// if a model still holds GPU memory. Waits for a transcription in progress.
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<Dictation>() else {
        return;
    };
    let (done, finished) = mpsc::channel();
    if state.jobs.send(Job::Quit(done)).is_ok()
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

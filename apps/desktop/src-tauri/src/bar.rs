// SPDX-License-Identifier: AGPL-3.0-or-later
//! The dictation bar: a small pill at the bottom of the screen that shows when we listen.
//! It floats above every app, never takes the keyboard focus and lets clicks through.

use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::dictation::Issue;
use crate::model::{self, ModelState};
use crate::settings;

const BAR: &str = "bar";
/// The window is larger than the resting pill, so that the pill can grow without the window
/// having to resize. The rest is transparent.
const WIDTH: f64 = 320.0;
const HEIGHT: f64 = 56.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Phase {
    Idle,
    Listening { hands_free: bool },
    Working,
    Problem { issue: Issue },
}

/// A new dictation can start while earlier ones are still being transcribed.
#[derive(Debug, Default)]
struct Activity {
    recording: bool,
    /// Recording goes on without the key.
    hands_free: bool,
    transcribing: u32,
}

impl Activity {
    const fn new() -> Self {
        Self {
            recording: false,
            hands_free: false,
            transcribing: 0,
        }
    }

    /// Listening matters most, then work in progress, then how the last one ended.
    fn phase(&self, issue: Option<Issue>) -> Phase {
        match issue {
            _ if self.recording => Phase::Listening {
                hands_free: self.hands_free,
            },
            _ if self.transcribing > 0 => Phase::Working,
            Some(issue) => Phase::Problem { issue },
            None => Phase::Idle,
        }
    }
}

static ACTIVITY: Mutex<Activity> = Mutex::new(Activity::new());

fn change(app: &AppHandle, issue: Option<Issue>, apply: impl FnOnce(&mut Activity)) {
    let mut activity = ACTIVITY.lock().unwrap_or_else(PoisonError::into_inner);
    apply(&mut activity);
    // Emitted under the lock, so that two threads cannot deliver their phases out of order.
    let _ = app.emit_to(BAR, "bar:phase", activity.phase(issue));
}

/// Also called again when a recording becomes hands-free.
pub fn listening(app: &AppHandle, hands_free: bool) {
    if let Some(window) = app.get_webview_window(BAR) {
        place(&window);
    }
    change(app, None, |a| {
        a.recording = true;
        a.hands_free = hands_free;
    });
}

/// The key was released too soon for a dictation.
pub fn cancelled(app: &AppHandle) {
    change(app, None, |a| a.recording = false);
}

pub fn working(app: &AppHandle) {
    change(app, None, |a| {
        a.recording = false;
        a.transcribing += 1;
    });
}

pub fn finished(app: &AppHandle, issue: Option<Issue>) {
    change(app, issue, |a| {
        a.transcribing = a.transcribing.saturating_sub(1);
    });
}

/// Dictation could not even start.
pub fn problem(app: &AppHandle, issue: Issue) {
    change(app, Some(issue), |_| {});
}

/// `level` is 0 to 1, from [`Meter::read`].
pub fn level(app: &AppHandle, level: f32) {
    let _ = app.emit_to(BAR, "bar:level", level);
}

/// Turns microphone peaks into 0 to 1 for the bar. Microphones differ by a factor of several
/// hundred, so levels are relative to the loudest sound of recent dictations.
pub struct Meter {
    loudest: f32,
}

impl Default for Meter {
    fn default() -> Self {
        Self { loudest: 0.001 }
    }
}

impl Meter {
    /// Quieter than this below the loudest sound shows as silence.
    const RANGE_DB: f32 = 35.0;

    pub fn read(&mut self, peak: f32) -> f32 {
        // Forget slowly (by half in about a minute of listening), for when the microphone changes.
        self.loudest = (self.loudest * 0.9994).max(peak).max(0.0005);
        let db = 20.0 * (peak / self.loudest).max(1e-6).log10();
        (1.0 + db / Self::RANGE_DB).clamp(0.0, 1.0)
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    // Wayland does not let an app place its own windows or keep them on top.
    if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("index.html?view=bar".into()))
        .title("OpenSwar")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()?;
    window.set_ignore_cursor_events(true)?;
    #[cfg(target_os = "macos")]
    crate::macos::float_over_everything(&window)?;
    refresh(app);
    Ok(())
}

/// Shows or hides the bar: it appears once dictation can work, unless it is turned off.
pub fn refresh(app: &AppHandle) {
    let Some(window) = app.get_webview_window(BAR) else {
        return;
    };
    let result = if settings::current().show_bar && model::state() == ModelState::Ready {
        place(&window);
        window.show()
    } else {
        window.hide()
    };
    if let Err(e) = result {
        eprintln!("dictation bar: {e}");
    }
}

/// Bottom centre of the screen with the mouse pointer, above the Dock or taskbar.
fn place(window: &WebviewWindow) {
    let under_pointer = window
        .cursor_position()
        .and_then(|p| window.monitor_from_point(p.x, p.y))
        .ok()
        .flatten();
    let Some(monitor) = under_pointer.or_else(|| window.primary_monitor().ok().flatten()) else {
        return;
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (left, top) = (f64::from(area.position.x), f64::from(area.position.y));
    let (width, height) = (f64::from(area.size.width), f64::from(area.size.height));
    let x = left + (width - WIDTH * scale) / 2.0;
    let y = top + height - HEIGHT * scale;
    // macOS places windows in points and Windows in pixels, across screens of any scale.
    let position: tauri::Position = if cfg!(target_os = "macos") {
        tauri::LogicalPosition::new(x / scale, y / scale).into()
    } else {
        tauri::PhysicalPosition::new(x as i32, y as i32).into()
    };
    let _ = window.set_position(position);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_dictation_wins_over_one_being_transcribed() {
        let mut activity = Activity {
            recording: true,
            hands_free: false,
            transcribing: 1,
        };
        let listening = Phase::Listening { hands_free: false };
        assert_eq!(activity.phase(None), listening);
        assert_eq!(activity.phase(Some(Issue::NoWords)), listening);
        activity.recording = false;
        assert_eq!(activity.phase(None), Phase::Working);
        activity.transcribing = 0;
        assert_eq!(activity.phase(None), Phase::Idle);
        assert_eq!(
            activity.phase(Some(Issue::Paste)),
            Phase::Problem {
                issue: Issue::Paste
            }
        );
    }

    #[test]
    fn the_meter_works_for_quiet_and_loud_microphones() {
        for speech in [0.002, 0.4] {
            let mut meter = Meter::default();
            assert!(meter.read(speech) > 0.95, "{speech}");
            assert!(meter.read(speech / 4.0) > 0.4, "{speech}");
            assert!(meter.read(speech / 100.0) < 0.05, "{speech}");
        }
        assert_eq!(Meter::default().read(0.0), 0.0);
    }

    #[test]
    fn phases_have_the_shape_the_window_expects() {
        let phase = Phase::Problem {
            issue: Issue::NoWords,
        };
        assert_eq!(
            serde_json::to_value(phase).unwrap(),
            serde_json::json!({ "phase": "problem", "issue": "noWords" })
        );
        assert_eq!(
            serde_json::to_value(Phase::Listening { hands_free: true }).unwrap(),
            serde_json::json!({ "phase": "listening", "handsFree": true })
        );
    }
}

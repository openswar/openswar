// SPDX-License-Identifier: AGPL-3.0-or-later
//! What the user can change in the Settings window, kept in a small JSON file.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// ISO code of the spoken language, or `None` to detect it each time.
    pub language: Option<String>,
    /// Microphone name, or `None` for the system default.
    pub microphone: Option<String>,
    pub show_bar: bool,
    pub sounds: bool,
}

const DEFAULTS: Settings = Settings {
    language: None,
    microphone: None,
    show_bar: true,
    sounds: true,
};

impl Default for Settings {
    fn default() -> Self {
        DEFAULTS
    }
}

static CURRENT: Mutex<Settings> = Mutex::new(DEFAULTS);

pub fn current() -> Settings {
    CURRENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

fn set_current(settings: Settings) {
    *CURRENT.lock().unwrap_or_else(PoisonError::into_inner) = settings;
}

fn file(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("settings.json"))
}

/// Reads the saved settings. Without a readable file the defaults stay.
pub fn load(app: &AppHandle) {
    let Some(text) = file(app).ok().and_then(|f| std::fs::read_to_string(f).ok()) else {
        return;
    };
    match serde_json::from_str(&text) {
        Ok(settings) => set_current(settings),
        Err(e) => eprintln!("ignoring settings.json: {e}"),
    }
}

fn save(app: &AppHandle, settings: &Settings) -> Result<(), Box<dyn std::error::Error>> {
    let file = file(app)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(file, serde_json::to_string_pretty(settings)?)?;
    Ok(())
}

/// The settings as the window sees them. The system, not our file, knows about login items.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    settings: Settings,
    start_at_login: bool,
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> View {
    View {
        settings: current(),
        start_at_login: crate::starts_at_login(&app),
    }
}

/// Applies and saves the settings, and returns what is now in force.
#[tauri::command]
pub fn update_settings(app: AppHandle, settings: View) -> Result<View, String> {
    save(&app, &settings.settings).map_err(|e| e.to_string())?;
    set_current(settings.settings);
    crate::set_start_at_login(&app, settings.start_at_login);
    crate::bar::refresh(&app);
    Ok(get_settings(app))
}

/// Async, because asking the audio system can take a moment.
#[tauri::command]
pub async fn microphones() -> Vec<String> {
    swar_dictate_core::microphones()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_use_the_defaults() {
        let settings: Settings = serde_json::from_str(r#"{"language":"hi"}"#).unwrap();
        assert_eq!(settings.language.as_deref(), Some("hi"));
        assert!(settings.show_bar && settings.sounds);
    }

    #[test]
    fn the_window_sees_one_flat_object() {
        let view = View {
            settings: Settings::default(),
            start_at_login: true,
        };
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["showBar"], true);
        assert_eq!(json["startAtLogin"], true);
        let back: View = serde_json::from_value(json).unwrap();
        assert_eq!(back.settings, view.settings);
    }
}

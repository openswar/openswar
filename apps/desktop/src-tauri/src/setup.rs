// SPDX-License-Identifier: AGPL-3.0-or-later
//! Guided first-run setup: what dictation still needs, and one action per missing item.

use serde::Serialize;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    /// Only macOS has permissions to walk through.
    needs_permissions: bool,
    microphone: bool,
    accessibility: bool,
    input_monitoring: bool,
    /// The Fn key does not also open the emoji picker or Apple's dictation.
    fn_key: bool,
    model: bool,
    /// Where the speech model is expected, to help when it is missing.
    model_path: String,
}

impl SetupStatus {
    /// Everything dictation cannot work without. A busy Fn key is only a nuisance.
    pub fn is_ready(&self) -> bool {
        self.microphone && self.accessibility && self.input_monitoring && self.model
    }
}

pub fn status(app: &AppHandle) -> SetupStatus {
    let model = crate::dictation::model_path(app);
    #[cfg(target_os = "macos")]
    let (microphone, accessibility, input_monitoring, fn_key) = (
        crate::macos::microphone() == crate::macos::Microphone::Granted,
        crate::macos::can_paste(false),
        crate::macos::can_listen(),
        crate::macos::fn_key_is_free(),
    );
    #[cfg(not(target_os = "macos"))]
    let (microphone, accessibility, input_monitoring, fn_key) = (true, true, true, true);
    SetupStatus {
        needs_permissions: cfg!(target_os = "macos"),
        microphone,
        accessibility,
        input_monitoring,
        fn_key,
        model: model.exists(),
        model_path: model.display().to_string(),
    }
}

#[tauri::command]
pub fn setup_status(app: AppHandle) -> SetupStatus {
    status(&app)
}

/// Asks for one item: the system dialog where macOS has one, then the settings page.
#[tauri::command]
pub fn setup_fix(step: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use crate::macos;
        const PRIVACY: &str = "x-apple.systempreferences:com.apple.preference.security?";
        let page = match step {
            "microphone" => {
                if macos::microphone() == macos::Microphone::NotAsked {
                    macos::request_microphone();
                    return Ok(());
                }
                format!("{PRIVACY}Privacy_Microphone")
            }
            // Asking also adds the app to the list, so there is a switch to turn on.
            "accessibility" => {
                macos::can_paste(true);
                format!("{PRIVACY}Privacy_Accessibility")
            }
            "inputMonitoring" => {
                macos::request_listen();
                format!("{PRIVACY}Privacy_ListenEvent")
            }
            "fnKey" => {
                "x-apple.systempreferences:com.apple.Keyboard-Settings.extension".to_string()
            }
            _ => return Err(format!("unknown setup step {step}")),
        };
        crate::open_in_browser(&page).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Err(format!("nothing to set up for {step} on this system"))
}

/// Some permissions only take effect in a fresh process.
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.request_restart();
}

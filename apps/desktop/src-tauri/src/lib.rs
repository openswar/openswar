// SPDX-License-Identifier: AGPL-3.0-or-later
//! OpenSwar desktop shell: the Dictate hub window, a settings window and a tray menu.
//! Closing a window hides it; the app keeps running in the tray (dictation is
//! always-on). Quit from the tray menu.

mod bar;
mod dictation;
#[cfg(target_os = "macos")]
mod fn_key;
mod gesture;
#[cfg(target_os = "macos")]
mod macos;
mod model;
mod settings;
mod setup;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const MAIN: &str = "main";
const SETTINGS: &str = "settings";
/// Passed when started at login: stay in the tray instead of opening the window.
const HIDDEN: &str = "--hidden";

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        window.show()?;
        return window.set_focus();
    }
    WebviewWindowBuilder::new(
        app,
        SETTINGS,
        WebviewUrl::App("index.html?view=settings".into()),
    )
    .title("OpenSwar Settings")
    .inner_size(720.0, 560.0)
    .min_inner_size(600.0, 460.0)
    .resizable(true)
    .build()?;
    Ok(())
}

#[tauri::command]
fn open_settings(app: AppHandle) -> Result<(), String> {
    show_settings(&app).map_err(|e| e.to_string())
}

/// Opens the Create (web) app in the user's browser. Only http(s) URLs are allowed.
#[tauri::command]
fn open_create(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("only http(s) URLs can be opened".into());
    }
    open_in_browser(&url).map_err(|e| e.to_string())
}

fn open_in_browser(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(url).spawn().map(|_| ())
}

/// The tray's "Start at Login" item, kept in step with the Settings window.
struct LoginItem(CheckMenuItem<Wry>);

fn starts_at_login(app: &AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

fn set_start_at_login(app: &AppHandle, on: bool) {
    let auto = app.autolaunch();
    // Turning it off twice is an error, so only act on a change.
    if on != starts_at_login(app)
        && let Err(e) = if on { auto.enable() } else { auto.disable() }
    {
        eprintln!("start at login: {e}");
    }
    if let Some(item) = app.try_state::<LoginItem>() {
        let _ = item.0.set_checked(starts_at_login(app));
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open OpenSwar", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let login = CheckMenuItem::with_id(
        app,
        "login",
        "Start at Login",
        true,
        starts_at_login(app),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit OpenSwar", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &settings,
            &login,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut tray = TrayIconBuilder::with_id("swar")
        .tooltip("OpenSwar")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "settings" => {
                let _ = show_settings(app);
            }
            "login" => set_start_at_login(app, !starts_at_login(app)),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(LoginItem(login));
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        // A second launch focuses the running instance instead of starting another.
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![HIDDEN]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .invoke_handler(tauri::generate_handler![
            open_settings,
            open_create,
            settings::get_settings,
            settings::update_settings,
            settings::microphones,
            setup::setup_status,
            setup::setup_fix,
            setup::download_model,
            setup::restart_app
        ])
        .setup(|app| {
            settings::load(app.handle());
            build_tray(app.handle())?;
            if let Err(e) = bar::create(app.handle()) {
                eprintln!("dictation bar unavailable: {e}");
            }
            if let Err(e) = dictation::setup(app.handle()) {
                eprintln!("dictation hotkey unavailable: {e}");
            }
            if std::env::args().any(|a| a == HIDDEN)
                && setup::status().is_ready()
                && let Some(window) = app.get_webview_window(MAIN)
            {
                let _ = window.hide();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|err| {
            eprintln!("swar-desktop failed to start: {err}");
            std::process::exit(1);
        })
        .run(|app, event| {
            if let RunEvent::Exit = event {
                dictation::shutdown(app);
            }
        });
}

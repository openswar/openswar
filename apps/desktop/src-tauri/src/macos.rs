// SPDX-License-Identifier: AGPL-3.0-or-later
//! macOS permission checks and the paste keystroke.

use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::CFString;
use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
}

/// Whether we may send keystrokes (Accessibility). `prompt` shows the system dialog if not.
pub fn can_paste(prompt: bool) -> bool {
    let key = CFString::from_static_string("AXTrustedCheckOptionPrompt");
    let options = CFDictionary::from_CFType_pairs(&[(key, CFBoolean::from(prompt))]);
    // SAFETY: `options` is a valid CFDictionary that outlives the call.
    unsafe { AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef()) }
}

/// Whether we may watch the Fn key (Input Monitoring).
pub fn can_listen() -> bool {
    // SAFETY: no arguments, no preconditions.
    unsafe { CGPreflightListenEventAccess() }
}

/// Asks for Input Monitoring; macOS shows the dialog at most once.
pub fn request_listen() -> bool {
    // SAFETY: no arguments, no preconditions.
    unsafe { CGRequestListenEventAccess() }
}

/// Presses Cmd+V. Uses the V key position directly: looking a character up in the keyboard
/// layout is only allowed on the main thread, and dictation runs on a worker.
pub fn press_paste() -> Result<(), String> {
    const KEY_V: u16 = 9;
    let source = CGEventSource::new(CGEventSourceStateID::Private)
        .map_err(|()| "cannot create an event source")?;
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source.clone(), KEY_V, down)
            .map_err(|()| "cannot create a key event")?;
        event.set_flags(CGEventFlags::CGEventFlagCommand);
        event.post(CGEventTapLocation::HID);
    }
    Ok(())
}

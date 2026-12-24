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

#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Microphone {
    NotAsked,
    Denied,
    Granted,
}

/// `AVMediaTypeAudio`.
fn audio_media_type() -> objc2::rc::Retained<objc2_foundation::NSString> {
    objc2_foundation::NSString::from_str("soun")
}

pub fn microphone() -> Microphone {
    let media = audio_media_type();
    // SAFETY: AVCaptureDevice is linked above; the selector takes an NSString and returns
    // an NSInteger enum.
    let status: isize = unsafe {
        objc2::msg_send![objc2::class!(AVCaptureDevice), authorizationStatusForMediaType: &*media]
    };
    match status {
        3 => Microphone::Granted,
        0 => Microphone::NotAsked,
        _ => Microphone::Denied,
    }
}

/// Shows the microphone dialog. Only works while the status is [`Microphone::NotAsked`].
pub fn request_microphone() {
    let media = audio_media_type();
    let done = block2::RcBlock::new(|_granted: objc2::runtime::Bool| {});
    // SAFETY: the selector takes an NSString and a `void (^)(BOOL)` block, which it copies.
    unsafe {
        let _: () = objc2::msg_send![
            objc2::class!(AVCaptureDevice),
            requestAccessForMediaType: &*media,
            completionHandler: &*done
        ];
    }
}

/// Whether "Press Globe key to" is set to "Do Nothing", so Fn is free for dictation.
pub fn fn_key_is_free() -> bool {
    use core_foundation::base::CFType;
    use core_foundation::number::CFNumber;
    use core_foundation_sys::preferences::{
        CFPreferencesAppSynchronize, CFPreferencesCopyAppValue,
    };
    let key = CFString::from_static_string("AppleFnUsageType");
    let app = CFString::from_static_string("com.apple.HIToolbox");
    // SAFETY: valid strings; the copied value is owned by us and may be null.
    let value = unsafe {
        CFPreferencesAppSynchronize(app.as_concrete_TypeRef());
        let raw = CFPreferencesCopyAppValue(key.as_concrete_TypeRef(), app.as_concrete_TypeRef());
        if raw.is_null() {
            return false;
        }
        CFType::wrap_under_create_rule(raw)
    };
    value.downcast::<CFNumber>().and_then(|n| n.to_i32()) == Some(0)
}

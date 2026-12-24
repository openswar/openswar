// SPDX-License-Identifier: AGPL-3.0-or-later
//! Listens for the Fn (Globe) key on macOS. The normal global-shortcut API cannot see Fn,
//! because it is a modifier flag rather than a key, so we watch modifier changes through a
//! event tap. The tap is a filtering one, although it changes nothing: those come with the
//! Accessibility permission we need for pasting anyway, while a listen-only tap would need a
//! third permission, Input Monitoring.

use std::sync::atomic::{AtomicBool, Ordering};

use core_foundation::runloop::CFRunLoop;
use core_graphics::event::{
    CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
    CGEventType, CallbackResult,
};

/// Calls `on_change(true)` when Fn goes down and `on_change(false)` when it comes up.
/// Blocks the calling thread until macOS turns the tap off; call it again to continue.
pub fn listen(on_change: impl Fn(bool) + 'static) -> Result<(), String> {
    let down = AtomicBool::new(false);
    CGEventTap::with_enabled(
        CGEventTapLocation::Session,
        CGEventTapPlacement::HeadInsertEventTap,
        CGEventTapOptions::Default,
        vec![CGEventType::FlagsChanged],
        |_, kind, event| {
            if matches!(
                kind,
                CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput
            ) {
                if down.swap(false, Ordering::SeqCst) {
                    on_change(false);
                }
                CFRunLoop::get_current().stop();
                return CallbackResult::Keep;
            }
            let fn_down = event
                .get_flags()
                .contains(CGEventFlags::CGEventFlagSecondaryFn);
            if down.swap(fn_down, Ordering::SeqCst) != fn_down {
                on_change(fn_down);
            }
            CallbackResult::Keep
        },
        CFRunLoop::run_current,
    )
    .map_err(|()| "cannot watch the Fn key".to_string())
}

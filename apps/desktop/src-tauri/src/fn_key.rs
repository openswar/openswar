// SPDX-License-Identifier: AGPL-3.0-or-later
//! Listens for the Fn (Globe) key on macOS. The normal global-shortcut API cannot see Fn,
//! because it is a modifier flag rather than a key, so we watch modifier changes through a
//! listen-only event tap. macOS asks for the Input Monitoring permission the first time.

use std::sync::atomic::{AtomicBool, Ordering};

use core_foundation::runloop::CFRunLoop;
use core_graphics::event::{
    CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
    CGEventType, CallbackResult,
};

/// Calls `on_change(true)` when Fn goes down and `on_change(false)` when it comes up.
/// Blocks the calling thread, so run it on a dedicated thread.
pub fn listen(on_change: impl Fn(bool) + 'static) -> Result<(), String> {
    let down = AtomicBool::new(false);
    CGEventTap::with_enabled(
        CGEventTapLocation::Session,
        CGEventTapPlacement::HeadInsertEventTap,
        CGEventTapOptions::ListenOnly,
        vec![CGEventType::FlagsChanged],
        |_, _, event| {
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
    .map_err(|()| {
        "cannot watch the Fn key: allow this app (or Terminal) under System Settings > \
         Privacy & Security > Input Monitoring, then start it again"
            .to_string()
    })
}

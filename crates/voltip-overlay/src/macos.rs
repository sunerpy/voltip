//! macOS (docs/dictation.md §32). tao puts an always-on-top window at the floating level, the
//! level of every other application's floating window (a pinned note, a player kept on top), so
//! one of those brought to the front while the pill shows covers it. [`raise`] moves the pill to
//! the status window level (above floating windows and the Dock, below menus) and orders it to
//! the front without activating Voltip.
//!
//! An application in full screen has a Space of its own, and macOS does not put tao's window
//! there, whatever its collection behaviour (`FullScreenAuxiliary` included) and whether Voltip
//! has a Dock icon or runs in the menu bar; a non-activating panel (`NSPanel`) it does. Making the
//! pill one is a change to how the window is built, not a raise (docs/dictation.md §32.3).

#![allow(unsafe_code)]

use std::ffi::c_void;

use objc2::MainThreadMarker;
use objc2_app_kit::{NSScreen, NSStatusWindowLevel, NSWindow};
use objc2_foundation::{NSPoint, NSRect, NSSize};

/// Put the pill window at the front of the status level, without activating the application.
/// Main thread only (AppKit); `ns_window` is the pill's `NSWindow` (tauri's `ns_window()`), a null
/// pointer does nothing.
pub fn raise(ns_window: *mut c_void) {
    if ns_window.is_null() {
        return;
    }
    // SAFETY: the caller hands over the pill's NSWindow, which lives as long as the pill window,
    // on the main thread.
    let window = unsafe { &*ns_window.cast::<NSWindow>() };
    if window.level() < NSStatusWindowLevel {
        window.setLevel(NSStatusWindowLevel);
    }
    window.orderFrontRegardless();
}

/// The frame of a window whose top-left corner is `origin` from the top-left of the primary screen,
/// `primary` points high: AppKit counts from that screen's bottom-left, up to the window's bottom.
fn frame(origin: (f64, f64), size: (f64, f64), primary: f64) -> NSRect {
    NSRect::new(NSPoint::new(origin.0, primary - origin.1 - size.1), NSSize::new(size.0, size.1))
}

/// Move and size the pill window in one step (docs/dictation.md §39.10): `origin` is its top-left
/// corner from the top-left of the primary screen, in points. `setFrame:display:` is the one way
/// that the limits given to the window do not hold back, and it activates nothing. Main thread only
/// (AppKit), elsewhere it does nothing; so does a null pointer.
pub fn place(ns_window: *mut c_void, origin: (f64, f64), size: (f64, f64)) {
    let Some(main_thread) = MainThreadMarker::new() else { return };
    // The first screen is the one with the menu bar, whose bottom-left is AppKit's origin.
    let Some(primary) = NSScreen::screens(main_thread).firstObject() else { return };
    if ns_window.is_null() {
        return;
    }
    // SAFETY: as in `raise`.
    let window = unsafe { &*ns_window.cast::<NSWindow>() };
    window.setFrame_display(frame(origin, size, primary.frame().size.height), true);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 1440 × 900 screen: a pill 24 points above the bottom edge, alone and grown up, has the
    /// same bottom in AppKit's count.
    #[test]
    fn a_frame_counts_from_the_bottom_of_the_primary_screen() {
        let pill = frame((480.0, 812.0), (480.0, 64.0), 900.0);
        assert_eq!((pill.origin.x, pill.origin.y, pill.size.height), (480.0, 24.0, 64.0));
        let grown = frame((480.0, 812.0 + 64.0 - 300.0), (480.0, 300.0), 900.0);
        assert_eq!((grown.origin.y, grown.size.height), (24.0, 300.0));
    }
}

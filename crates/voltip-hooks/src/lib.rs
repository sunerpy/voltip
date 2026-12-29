//! The lone-key trigger's low-level input hooks (docs/dictation.md §13.1). [`start`] watches one
//! [`SoloKey`] and the second keys ([`SoloCombo`]) that may join it, and sends what it sees as
//! [`SoloEdge`]s (press / joined / release / chorded, from a `SoloTracker`); [`record`] runs the
//! same hook for the settings page's recorder and sends [`CapturedKeys`]; [`Backend::stop`]
//! removes the hook. One backend per platform:
//!
//! - Windows: `WH_KEYBOARD_LL` and `WH_MOUSE_LL` on a thread of their own (`windows.rs`).
//! - macOS: an active `CGEventTap` on the session, which needs the Accessibility permission
//!   (`macos.rs`).
//! - Linux: XInput 2 raw events on the root window and a passive grab for a mouse trigger
//!   (`x11.rs`); a pure Wayland session has no hook. Raw events only observe: a second key reaches
//!   the application in front as well, so the shell offers none there.
//!
//! A trigger that is down when its hook starts (the settings page has just recorded it) counts as
//! held across a gap: it starts no take until it has gone up.
//!
//! Voltip's own paste and copy chords do not count, so they never look like a chord. What other
//! programs type does on Windows and macOS, since a remote desktop types for the finger at its other
//! end; X11 cannot tell the two apart and leaves both out. `synthetic` is for the tests, whose input
//! then stands for a keyboard's. The desktop shell decides which keys a session offers and forwards
//! the edges; this crate only installs, reports and removes.
//!
//! Keeping the hook (docs/dictation.md §29): each backend notices when the system took its hook
//! away and puts it back (Windows: Raw Input against the hooks, waking and unlocking; macOS: a
//! disabled tap; X11: a lost connection), reporting [`SoloEdge::Recovered`], or
//! [`SoloEdge::Lost`] while it cannot. [`is_down`] reads a trigger's physical state, which the
//! shell checks a hold-to-talk take against when a release may have been missed. [`altgr`] says
//! whether a keyboard layout of the user's types with the right Alt key.
//!
//! Each backend has `#[ignore]`d tests that install the real hook and feed it synthetic input;
//! CI runs them on a Windows Server desktop, a macOS session and Xvfb.

#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::time::Duration;

pub use voltip_platform::held_key::HeldKey;
pub use voltip_platform::key_recorder::CapturedKeys;
pub use voltip_platform::solo_key::{SoloCombo, SoloEdge, SoloKey, SoloLoss};

pub mod watch;

#[cfg(any(target_os = "windows", test))]
mod alt_menu;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod backend;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod backend;
#[cfg(target_os = "linux")]
#[path = "x11.rs"]
mod backend;

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub use backend::{Backend, altgr, is_down, record, start};

#[cfg(target_os = "windows")]
pub use backend::protect_alt_menu;

/// Whether `key` is physically down: without a backend, nobody knows.
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn is_down(_key: &HeldKey) -> Option<bool> {
    None
}

/// Whether a keyboard layout types characters with the right Alt key: without a backend, nobody asks.
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn altgr() -> bool {
    false
}

/// Whether this build has a hook backend at all.
pub const HAS_BACKEND: bool = cfg!(any(target_os = "macos", target_os = "windows", target_os = "linux"));

/// How long a hook may take to install before the attempt counts as failed.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const START_TIMEOUT: Duration = Duration::from_secs(5);

//! Which system-menu request belongs to a lone Right Alt in a Voltip window.

use std::time::{Duration, Instant};

use crate::SoloEdge;

pub(super) const SC_KEYMENU: usize = 0xf100;

// The command normally follows key-up in the same dispatch. Never save a release for some
// later menu request if Windows or the webview already consumed it.
const RELEASE_LIMIT: Duration = Duration::from_millis(350);

#[derive(Default)]
pub(super) enum AltMenu {
    #[default]
    Idle,
    Held(usize),
    Released(usize, Instant),
}

impl AltMenu {
    pub(super) fn edge(&mut self, edge: SoloEdge, window: Option<usize>, now: Instant) {
        *self = match (edge, window) {
            (SoloEdge::Press, Some(window)) => Self::Held(window),
            (SoloEdge::Release, Some(window)) if matches!(*self, Self::Held(start) if start == window) => Self::Released(window, now),
            _ => Self::Idle,
        };
    }

    pub(super) fn leave(&mut self, window: usize) {
        if matches!(*self, Self::Held(owner) | Self::Released(owner, _) if owner == window) {
            *self = Self::Idle;
        }
    }

    pub(super) fn consume(&mut self, window: usize, command: usize, character: isize, now: Instant) -> bool {
        let Self::Released(owner, at) = *self else { return false };
        if owner != window {
            return false;
        }
        *self = Self::Idle;
        // Win32 reserves the low four bits. A non-zero character names a mnemonic (or Space).
        command & 0xfff0 == SC_KEYMENU && character == 0 && now.saturating_duration_since(at) <= RELEASE_LIMIT
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SoloCombo;

    const MAIN: usize = 11;
    const SETTINGS: usize = 12;

    // 2026-12-28: GUI_SYSTEMMENUMODE started 34 ms after release. The first transcript was
    // ready at 1.36 s, yet the main window did not subscribe until the menu ended at 10.87 s.
    #[test]
    fn regression_only_the_releasing_windows_next_bare_alt_menu_is_consumed() {
        let mut menu = AltMenu::default();
        let at = Instant::now();
        let sent = at + Duration::from_millis(34);
        assert!(!menu.consume(MAIN, SC_KEYMENU, 0, at));
        menu.edge(SoloEdge::Press, Some(MAIN), at);
        menu.edge(SoloEdge::Release, Some(MAIN), at);
        assert!(!menu.consume(SETTINGS, SC_KEYMENU, 0, sent));
        assert!(menu.consume(MAIN, SC_KEYMENU | 2, 0, sent));
        assert!(!menu.consume(MAIN, SC_KEYMENU, 0, sent));
    }

    #[test]
    fn a_combo_focus_change_or_an_external_window_cannot_arm_our_menu() {
        let at = Instant::now();
        for other in [SoloEdge::Joined(SoloCombo::Space), SoloEdge::Chorded, SoloEdge::MissedRelease, SoloEdge::Recovered] {
            let mut menu = AltMenu::default();
            menu.edge(SoloEdge::Press, Some(MAIN), at);
            menu.edge(other, Some(MAIN), at);
            menu.edge(SoloEdge::Release, Some(MAIN), at);
            assert!(!menu.consume(MAIN, SC_KEYMENU, 0, at));
        }
        for (start, end) in [(None, Some(MAIN)), (Some(SETTINGS), Some(MAIN)), (Some(MAIN), None), (None, None)] {
            let mut menu = AltMenu::default();
            menu.edge(SoloEdge::Press, start, at);
            menu.edge(SoloEdge::Release, end, at);
            assert!(!menu.consume(MAIN, SC_KEYMENU, 0, at));
        }
    }

    #[test]
    fn a_new_menu_request_never_inherits_an_unused_release() {
        let at = Instant::now();
        let armed = || {
            let mut menu = AltMenu::default();
            menu.edge(SoloEdge::Press, Some(MAIN), at);
            menu.edge(SoloEdge::Release, Some(MAIN), at);
            menu
        };
        for (command, character) in [(SC_KEYMENU, b'F' as isize), (SC_KEYMENU, b' ' as isize), (0xf060, 0)] {
            let mut menu = armed();
            assert!(!menu.consume(MAIN, command, character, at));
            assert!(!menu.consume(MAIN, SC_KEYMENU, 0, at));
        }
        let mut menu = armed();
        menu.leave(MAIN);
        assert!(!menu.consume(MAIN, SC_KEYMENU, 0, at));
        assert!(!armed().consume(MAIN, SC_KEYMENU, 0, at + Duration::from_secs(1)));
    }
}

//! Closing the main window into the tray and opening it from there (docs/dictation.md §15.4).

/// The main window as the shell can move it. Every call but [`MainWindow::state`] goes through the
/// windowing library, which keeps its own record of the window and leaves out a call that changes
/// nothing in that record.
pub trait MainWindow {
    /// What the system says of the window now; `None` when it does not answer.
    fn state(&self) -> Option<WindowState>;
    /// Put into the library's record that the window is minimised, which it is. Nothing moves.
    fn record_minimized(&self);
    /// Show it.
    fn show(&self);
    /// Hide it.
    fn hide(&self);
    /// Take it out of the taskbar, back to where it was.
    fn unminimize(&self);
    /// Put it on a screen, at the size it opens with.
    fn place(&self);
    /// Give it the keyboard.
    fn focus(&self);
    /// Put it above the other applications' windows, without the keyboard.
    fn raise(&self);
}

/// A window as the system has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WindowState {
    /// It is shown (a minimised window is, too).
    pub visible: bool,
    /// It is minimised.
    pub minimized: bool,
    /// The user can see and reach it at its place: false for a window left off every screen.
    pub on_screen: bool,
    /// It is the window in front.
    pub in_front: bool,
}

/// What [`open`] had to put right before the user could see the window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Repairs {
    /// It was hidden although the library had shown it.
    pub shown_again: bool,
    /// It was outside every screen.
    pub placed: bool,
    /// The system refused it the front, which left it behind other windows.
    pub raised: bool,
}

/// A rectangle on the desktop, in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    /// Left edge.
    pub x: i32,
    /// Top edge.
    pub y: i32,
    /// Width.
    pub width: u32,
    /// Height.
    pub height: u32,
}

/// The part of the window's top edge that has to be on a screen for the user to see the window and
/// take hold of it, in logical pixels: a piece of its title bar.
const HOLD: (f64, f64) = (120.0, 24.0);

/// Whether the user can see and reach a window at `window` with `screens` (their work areas and
/// scales), in physical pixels. Windows keeps a minimised window at -32000, -32000, 160 × 28 large.
pub fn reachable(window: Area, screens: &[(Area, f64)]) -> bool {
    let overlap = |from: i32, size: u32, area_from: i32, area_size: u32| {
        let end = (i64::from(from) + i64::from(size)).min(i64::from(area_from) + i64::from(area_size));
        end - i64::from(from.max(area_from))
    };
    screens.iter().any(|(area, scale)| {
        // Rounded down: a screen's pixels are whole.
        #[allow(clippy::cast_possible_truncation)]
        let (width, height) = ((HOLD.0 * scale) as i64, (HOLD.1 * scale) as i64);
        // Twice the piece: less is a minimised window's place, not a window.
        i64::from(window.height) >= 2 * height
            && overlap(window.x, window.width, area.x, area.width) >= width
            && overlap(window.y, window.height.min(u32::try_from(2 * height).unwrap_or(u32::MAX)), area.y, area.height) >= height
    })
}

/// Close the window into the tray. On Windows a window minimised without the library's knowledge
/// (Voltip stepping aside for a paste, another program) would lose its place here: the library
/// writes the window's styles from its record, and the window stays where the system keeps
/// minimised ones, outside the screen.
pub fn close(window: &impl MainWindow) {
    record(window);
    window.hide();
}

/// Bring the window to the front, from wherever it is, and make sure that it got there.
pub fn open(window: &impl MainWindow) -> Repairs {
    let mut repairs = Repairs::default();
    record(window);
    window.show();
    window.unminimize();
    if window.state().is_some_and(|now| !now.visible) {
        // The record says shown: only a hide makes the library show it.
        window.hide();
        window.show();
        repairs.shown_again = true;
    }
    if window.state().is_some_and(|now| !now.on_screen) {
        window.place();
        repairs.placed = true;
    }
    window.focus();
    if window.state().is_some_and(|now| !now.in_front) {
        window.raise();
        repairs.raised = true;
    }
    repairs
}

fn record(window: &impl MainWindow) {
    if window.state().is_some_and(|now| now.minimized) {
        window.record_minimized();
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    /// Voltip's window without a system frame on Windows, as tao 0.37.2 and the system answered on
    /// 2026-12-23 (IsWindowVisible, IsIconic, GetWindowRect and GetWindowPlacement after each step):
    /// - tao leaves out a `show` or `hide` its record already has;
    /// - a `show` or `hide` it does make writes the window's styles from its record, so a window
    ///   minimised without tao is no longer minimised for the system, but stays where the system
    ///   had put it, outside the screen, and that place becomes its own (`rcNormalPosition`);
    /// - `unminimize` asks the system first and moves nothing when the window is not minimised.
    #[derive(Debug)]
    struct Windows {
        recorded_visible: Cell<bool>,
        recorded_minimized: Cell<bool>,
        visible: Cell<bool>,
        minimized: Cell<bool>,
        /// Its own place is on a screen.
        own_place: Cell<bool>,
        /// Another application's window lies over it.
        covered: Cell<bool>,
        in_front: Cell<bool>,
        /// The system lets Voltip take the front.
        front_granted: Cell<bool>,
    }

    impl Windows {
        fn shown() -> Self {
            Self {
                recorded_visible: Cell::new(true),
                recorded_minimized: Cell::new(false),
                visible: Cell::new(true),
                minimized: Cell::new(false),
                own_place: Cell::new(true),
                covered: Cell::new(false),
                in_front: Cell::new(true),
                front_granted: Cell::new(true),
            }
        }

        /// `ShowWindowAsync(SW_SHOWMINNOACTIVE)`: how Voltip steps aside for a paste from the
        /// history, and what another program can do to any window. It also shows a hidden one.
        fn minimized_without_tao(&self) {
            self.visible.set(true);
            self.minimized.set(true);
        }

        /// A click on the taskbar button or on the window's own minimise button: tao knows.
        fn minimized_by_the_user(&self) {
            self.minimized.set(true);
            self.recorded_minimized.set(true);
        }

        /// `ShowWindowAsync(SW_HIDE)` from outside.
        fn hidden_without_tao(&self) {
            self.visible.set(false);
        }

        fn write_styles(&self) {
            if self.minimized.get() && !self.recorded_minimized.get() {
                self.minimized.set(false);
                self.own_place.set(false);
            }
        }

        fn in_front_of_the_user(&self) -> bool {
            let state = self.state().unwrap();
            state.visible && !state.minimized && state.on_screen && !self.covered.get()
        }
    }

    impl MainWindow for Windows {
        fn state(&self) -> Option<WindowState> {
            Some(WindowState { visible: self.visible.get(), minimized: self.minimized.get(), on_screen: self.own_place.get(), in_front: self.in_front.get() })
        }

        fn record_minimized(&self) {
            assert!(self.minimized.get(), "tao would minimise the window");
            self.recorded_minimized.set(true);
        }

        fn show(&self) {
            if !self.recorded_visible.replace(true) {
                self.write_styles();
                self.visible.set(true);
            }
        }

        fn hide(&self) {
            if self.recorded_visible.replace(false) {
                self.write_styles();
                self.visible.set(false);
            }
        }

        fn unminimize(&self) {
            self.recorded_minimized.set(false);
            if self.minimized.replace(false) {
                self.visible.set(self.recorded_visible.get());
            }
        }

        fn place(&self) {
            assert!(!self.minimized.get(), "a minimised window has no place on the screen");
            self.own_place.set(true);
        }

        fn focus(&self) {
            assert!(self.visible.get() && !self.minimized.get(), "tao gives the keyboard to a window that is up only");
            if self.front_granted.get() {
                self.in_front.set(true);
                self.covered.set(false);
            }
        }

        fn raise(&self) {
            self.covered.set(false);
        }
    }

    /// Where a window can be got at, on a 1920 × 1080 screen with a taskbar at the bottom and one of
    /// 150 % to its left.
    #[test]
    fn a_window_outside_the_screens_is_told_from_one_on_them() {
        let hd = (Area { x: 0, y: 0, width: 1920, height: 1040 }, 1.0);
        let left = (Area { x: -2560, y: 0, width: 2560, height: 1392 }, 1.5);
        let at = |x, y, width, height| Area { x, y, width, height };
        for window in [at(320, 70, 1280, 900), at(-8, -8, 1936, 1056), at(-1100, 40, 1280, 900), at(1780, 900, 1280, 900)] {
            assert!(reachable(window, &[hd]), "{window:?}");
        }
        assert!(reachable(at(-2000, 100, 1920, 1350), &[hd, left]));
        for window in [
            // A minimised window's place, with a taskbar and without one (2026-12-23).
            at(-32000, -32000, 160, 28),
            at(160, 1012, 160, 28),
            // On the left screen, which is gone.
            at(-2000, 100, 1920, 1350),
            // A strip too narrow, a title bar above the screen, and one behind the taskbar.
            at(1880, 100, 1280, 900),
            at(100, -500, 1280, 900),
            at(100, 1030, 1280, 900),
        ] {
            assert!(!reachable(window, &[hd]), "{window:?}");
        }
        assert!(!reachable(at(100, 100, 1280, 900), &[]));
    }

    #[test]
    fn a_closed_window_opens_again() {
        let window = Windows::shown();
        close(&window);
        assert!(!window.visible.get());
        assert_eq!(open(&window), Repairs::default());
        assert!(window.in_front_of_the_user(), "{window:?}");
    }

    #[test]
    fn a_window_the_user_minimized_and_closed_opens_again() {
        let window = Windows::shown();
        window.minimized_by_the_user();
        close(&window);
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }

    /// Reported: some time after Voltip was closed its tray icon no longer opened it, while the
    /// other entries of the menu worked. Pasting a history entry minimises the window without tao;
    /// closed after that, it came back outside the screen (160 × 28 at the place of a minimised
    /// window), and stayed there at every further click.
    #[test]
    fn regression_a_window_closed_after_a_history_paste_opens_from_the_tray() {
        let window = Windows::shown();
        window.minimized_without_tao();
        close(&window);
        assert!(!window.visible.get());
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }

    /// The same, minimised after it was closed: measured with the same result.
    #[test]
    fn regression_a_window_minimized_while_it_was_closed_opens_from_the_tray() {
        let window = Windows::shown();
        close(&window);
        window.minimized_without_tao();
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }

    /// Hidden by another program, the window is shown in tao's record: `show` was left out.
    #[test]
    fn regression_a_window_hidden_by_another_program_opens_from_the_tray() {
        let window = Windows::shown();
        window.hidden_without_tao();
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }

    /// A window that is already outside every screen, whatever put it there (a screen unplugged,
    /// an earlier version), comes back on one.
    #[test]
    fn regression_a_window_left_outside_every_screen_opens_on_one() {
        let window = Windows::shown();
        close(&window);
        window.own_place.set(false);
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }
    /// Windows may refuse the front to an application (SetForegroundWindow), and the window then
    /// opens behind the one in front, "as if nothing happened" (tauri issue #14795, with the
    /// tray set up as Voltip's is).
    #[test]
    fn regression_a_window_refused_the_front_opens_above_the_others() {
        let window = Windows::shown();
        close(&window);
        window.in_front.set(false);
        window.covered.set(true);
        window.front_granted.set(false);
        open(&window);
        assert!(window.in_front_of_the_user(), "{window:?}");
    }
}

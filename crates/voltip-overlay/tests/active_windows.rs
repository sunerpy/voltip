//! The pill shown while Voltip's own window is the active one (docs/dictation.md §32.5), on real
//! windows made by tao as Tauri makes Voltip's. Which window of its thread is active, and which has
//! the keyboard focus, is what Windows says.
//!
//! It shows windows, so it is ignored: CI runs it on the windows-2025 desktop (`hooks-windows`),
//! never on the desktop someone is using:
//! `cargo test -p voltip-overlay --test active_windows -- --ignored --test-threads=1 --nocapture`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used)]

use std::time::{Duration, Instant};

use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoop, EventLoopBuilder};
use tao::platform::windows::{EventLoopBuilderExtWindows as _, WindowBuilderExtWindows as _, WindowExtWindows as _};
use tao::window::{Window, WindowBuilder};
use voltip_overlay::windows::show_unactivated;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetActiveWindow, GetFocus, SetActiveWindow};
use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, IsWindowVisible, MSG, PM_REMOVE, PeekMessageW, TranslateMessage};

/// How long the windows have for the messages of one step.
const STEP: Duration = Duration::from_millis(150);

/// Voltip's two windows on this thread: the main window, on screen and active, and the hidden pill.
struct Shell {
    main: Window,
    pill: Window,
    _events: EventLoop<()>,
}

/// The active window of this thread and the one with the keyboard focus.
#[derive(Debug, PartialEq, Eq)]
struct Active {
    active: &'static str,
    focus: &'static str,
}

const MAIN: Active = Active { active: "main", focus: "main" };

impl Shell {
    fn new() -> Self {
        let events = EventLoopBuilder::new().with_any_thread(true).build();
        let main = WindowBuilder::new()
            .with_title("Voltip active window test")
            .with_decorations(false)
            .with_visible(false)
            .with_position(PhysicalPosition::new(100, 80))
            .with_inner_size(PhysicalSize::new(640, 420))
            .build(&events)
            .unwrap();
        // As the desktop shell's `overlay::prewarm` asks Tauri for it.
        let pill = WindowBuilder::new()
            .with_title("Voltip active window test: pill")
            .with_position(PhysicalPosition::new(400, 600))
            .with_inner_size(PhysicalSize::new(480, 64))
            .with_decorations(false)
            .with_transparent(true)
            .with_undecorated_shadow(false)
            .with_always_on_top(true)
            .with_skip_taskbar(true)
            .with_resizable(false)
            .with_focused(false)
            .with_focusable(false)
            .with_visible(false)
            .build(&events)
            .unwrap();
        let shell = Self { main, pill, _events: events };
        pump();
        shell.main.set_visible(true);
        pump();
        shell
    }

    /// The user is in the main window: it is active and has the focus.
    fn work_in_main(&self) {
        // SAFETY: a plain call on this thread's own window.
        unsafe { SetActiveWindow(self.main.hwnd() as HWND) };
        pump();
        assert_eq!(self.active(), MAIN, "the main window is not the active one to begin with");
    }

    fn active(&self) -> Active {
        let name = |hwnd: HWND| match hwnd as isize {
            0 => "none",
            hwnd if hwnd == self.main.hwnd() => "main",
            hwnd if hwnd == self.pill.hwnd() => "pill",
            _ => "another",
        };
        // SAFETY: plain queries about this thread.
        let (active, focus) = unsafe { (GetActiveWindow(), GetFocus()) };
        Active { active: name(active), focus: name(focus) }
    }

    fn pill_visible(&self) -> bool {
        // SAFETY: a plain query on this thread's own window.
        unsafe { IsWindowVisible(self.pill.hwnd() as HWND) != 0 }
    }
}

/// Deliver this thread's messages for [`STEP`].
fn pump() {
    let until = Instant::now() + STEP;
    while Instant::now() < until {
        // SAFETY: `msg` is a valid, writable MSG; a null window takes every message of this thread,
        // and what is dispatched was filled in by PeekMessageW.
        unsafe {
            let mut msg: MSG = std::mem::zeroed();
            while PeekMessageW(&raw mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&raw const msg);
                DispatchMessageW(&raw const msg);
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The log of a Windows machine, 2026-12-26: three takes started in Voltip's own window had their
/// pill on screen about six seconds before its page asked for the level meter (13–34 ms in every
/// other take), and no live text showed until then. tao shows a window with `ShowWindow(SW_SHOW)` once it has been
/// made, which activates the pill (`WS_EX_NOACTIVATE` only keeps a click from it), and the webview in it
/// takes the keyboard focus from the main window's.
#[test]
#[ignore = "shows windows: CI's windows-2025 desktop, or a desktop of its own"]
fn regression_the_pill_leaves_voltips_own_window_active() {
    let shell = Shell::new();
    let mut wrong = Vec::new();
    for take in 1..=3 {
        shell.work_in_main();
        let mut check = |step: &str, visible: bool| {
            pump();
            let active = shell.active();
            println!("take {take}, {step}: {active:?}, pill visible {}", shell.pill_visible());
            assert_eq!(shell.pill_visible(), visible, "take {take}, {step}");
            if active != MAIN {
                wrong.push(format!("take {take}, {step}: {active:?}"));
            }
        };
        show_unactivated(shell.pill.hwnd(), || shell.pill.set_visible(true));
        check("pill shown", true);
        // What the shell does with the pill on screen: clicks around it go to the window behind.
        shell.pill.set_ignore_cursor_events(true).unwrap();
        check("clicks go through", true);
        shell.pill.set_ignore_cursor_events(false).unwrap();
        check("clicks do not", true);
        shell.pill.set_visible(false);
        check("pill hidden", false);
    }
    assert!(wrong.is_empty(), "the pill took the active window's place: {wrong:#?}");
}

/// Only the pill, and only while it is being shown: another window shown in the same moment is
/// activated as ever, and so is the pill itself when it is asked for later.
#[test]
#[ignore = "shows windows: CI's windows-2025 desktop, or a desktop of its own"]
fn only_the_pill_is_held_back_and_only_while_it_is_shown() {
    let shell = Shell::new();
    shell.main.set_visible(false);
    pump();
    show_unactivated(shell.pill.hwnd(), || shell.main.set_visible(true));
    pump();
    assert_eq!(shell.active().active, "main", "the main window was held back too");
    show_unactivated(shell.pill.hwnd(), || shell.pill.set_visible(true));
    pump();
    assert_eq!(shell.active().active, "main");
    // SAFETY: a plain call on this thread's own window.
    unsafe { SetActiveWindow(shell.pill.hwnd() as HWND) };
    pump();
    assert_eq!(shell.active().active, "pill", "the pill is still held back after its show");
}

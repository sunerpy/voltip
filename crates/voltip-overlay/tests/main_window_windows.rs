//! The main window closed into the tray and opened again, on real windows (docs/dictation.md
//! §15.4): made by tao without a system frame, as Tauri makes Voltip's, and moved by the calls
//! Tauri turns the shell's steps into. What counts is what Windows says of the window.
//!
//! One test, because the event loop belongs to one thread. It shows windows, so it is ignored: CI
//! runs it on the windows-2025 desktop (`hooks-windows`), never on the desktop someone is using:
//! `cargo test -p voltip-overlay --test main_window_windows -- --ignored --nocapture`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used)]

use std::time::{Duration, Instant};

use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event_loop::{ControlFlow, EventLoop, EventLoopBuilder};
use tao::platform::run_return::EventLoopExtRunReturn as _;
use tao::platform::windows::{EventLoopBuilderExtWindows as _, WindowExtWindows as _};
use tao::window::{Window, WindowBuilder};
use voltip_platform::main_window::{Area, MainWindow, WindowState, close, open, reachable};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, IsIconic, IsWindowVisible, PostMessageW, SC_MINIMIZE, SW_FORCEMINIMIZE, SW_HIDE, SW_SHOWMINNOACTIVE, SWP_NOACTIVATE,
    SWP_NOSIZE, SWP_NOZORDER, SetWindowPos, ShowWindowAsync, WM_SYSCOMMAND,
};

/// How long the window has for the messages of one step.
const STEP: Duration = Duration::from_millis(150);

struct Real(Window);

impl Real {
    fn new(events: &EventLoop<()>) -> Self {
        let window = WindowBuilder::new()
            .with_title("Voltip main window test")
            .with_decorations(false)
            .with_visible(false)
            .with_position(PhysicalPosition::new(100, 80))
            .with_inner_size(PhysicalSize::new(640, 420))
            .build(events)
            .unwrap();
        Self(window)
    }

    fn hwnd(&self) -> HWND {
        self.0.hwnd() as HWND
    }

    fn at(&self) -> Area {
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        // SAFETY: a plain call on the window's handle with a valid out-pointer.
        unsafe { GetWindowRect(self.hwnd(), &raw mut rect) };
        let side = |from: i32, to: i32| u32::try_from(to - from).unwrap_or(0);
        Area { x: rect.left, y: rect.top, width: side(rect.left, rect.right), height: side(rect.top, rect.bottom) }
    }

    fn command(&self, command: i32) {
        // SAFETY: a plain call on the window's handle.
        unsafe { ShowWindowAsync(self.hwnd(), command) };
    }
}

impl MainWindow for Real {
    fn state(&self) -> Option<WindowState> {
        // SAFETY: plain calls on the window's handle.
        let (visible, minimized, front) = unsafe { (IsWindowVisible(self.hwnd()) != 0, IsIconic(self.hwnd()) != 0, GetForegroundWindow()) };
        let screens: Vec<(Area, f64)> = self
            .0
            .available_monitors()
            .map(|monitor| {
                let (at, size) = (monitor.position(), monitor.size());
                (Area { x: at.x, y: at.y, width: size.width, height: size.height }, monitor.scale_factor())
            })
            .collect();
        Some(WindowState { visible, minimized, on_screen: minimized || reachable(self.at(), &screens), in_front: front == self.hwnd() })
    }

    fn record_minimized(&self) {
        self.0.set_minimized(true);
    }

    fn show(&self) {
        self.0.set_visible(true);
    }

    fn hide(&self) {
        self.0.set_visible(false);
    }

    fn unminimize(&self) {
        self.0.set_minimized(false);
    }

    fn place(&self) {
        self.0.set_outer_position(PhysicalPosition::new(100, 80));
        self.0.set_inner_size(PhysicalSize::new(640, 420));
    }

    fn focus(&self) {
        self.0.set_focus();
    }

    fn raise(&self) {
        self.0.set_always_on_top(true);
        self.0.set_always_on_top(false);
    }
}

/// Let the window take its messages.
fn pump(events: &mut EventLoop<()>) {
    let until = Instant::now() + STEP;
    events.run_return(|_, _, flow| {
        *flow = if Instant::now() >= until { ControlFlow::Exit } else { ControlFlow::WaitUntil(until) };
    });
}

type Step = fn(&Real);

/// Pasting from the history leaves the window minimised like this.
const STEP_ASIDE: Step = |window| window.command(SW_SHOWMINNOACTIVE);
const CLOSE: Step = |window| close(window);
const MAXIMIZE: Step = |window| window.0.set_maximized(true);

/// What happens to the window between the time it is up and the click on the tray icon; with the
/// steps of 0.3.3 (show, unminimize, focus) all but the first two left it where nobody sees it.
const CASES: &[(&str, &[Step])] = &[
    ("closed", &[CLOSE]),
    (
        "minimised from the title bar, closed",
        // SAFETY: a plain call on the window's handle.
        &[|window| unsafe { _ = PostMessageW(window.hwnd(), WM_SYSCOMMAND, SC_MINIMIZE as usize, 0) }, CLOSE],
    ),
    ("minimised for a paste, closed", &[STEP_ASIDE, CLOSE]),
    ("maximised, minimised for a paste, closed", &[MAXIMIZE, STEP_ASIDE, CLOSE]),
    ("minimised by another program, closed", &[|window| window.command(SW_FORCEMINIMIZE), CLOSE]),
    ("closed, then minimised", &[CLOSE, STEP_ASIDE]),
    ("hidden by another program", &[|window| window.command(SW_HIDE)]),
    (
        "closed, its screen gone",
        &[
            CLOSE,
            // SAFETY: a plain call on the window's handle.
            |window| unsafe { _ = SetWindowPos(window.hwnd(), std::ptr::null_mut(), 30_000, 30_000, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) },
        ],
    ),
];

#[test]
#[ignore = "shows windows: needs a Windows desktop nobody is using"]
fn regression_a_real_window_opens_from_the_tray_whatever_happened_to_it() {
    let mut events = EventLoopBuilder::new().with_any_thread(true).build();
    let mut lost = Vec::new();
    for (case, steps) in CASES {
        let window = Real::new(&events);
        open(&window);
        pump(&mut events);
        let first = window.at();
        for step in *steps {
            step(&window);
            pump(&mut events);
        }
        let repairs = open(&window);
        pump(&mut events);
        let (now, at) = (window.state().unwrap(), window.at());
        println!("{case}: {now:?} at {at:?} (was {first:?}), {repairs:?}");
        let where_it_was = at == first || window.0.is_maximized();
        if !(now.visible && !now.minimized && now.on_screen && where_it_was) {
            lost.push(*case);
        }
    }
    assert!(lost.is_empty(), "the window did not come back to the user: {lost:?}");
}

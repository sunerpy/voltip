//! The real app's pill on a real Windows desktop (docs/dictation.md §32): Voltip is started, a
//! window of this test is brought to the front the way a user would (a click), a take is started
//! with `voltip-desktop --toggle`, and the pill must be what the screen shows at its centre, by the
//! Z order and by the pixels, while the window in front stays in front. The windows are a topmost
//! one (a pinned window or a player), a topmost one over the whole monitor (a game or a player in
//! full screen), the same activated while the pill shows, the window in front pinned on top (then
//! unpinned and pinned again at once) and a topmost window coming up while the pill shows, and an ordinary
//! one and an ordinary full-screen one (a browser after F11).
//!
//! A runner has no microphone: the take fails at once and its pill shows for the 2.5 s dwell,
//! which every check fits into.
//!
//! The pill's window is larger than the pill: a click beside the capsule goes to the window behind
//! (docs/dictation.md §39.10).
//!
//! The pill can also be dragged (docs/dictation.md §38): a drag with the mouse moves it, the
//! window in front keeps the focus, the pill stays in the hand past its dwell, and the place is kept
//! for the next take and saved.
//!
//! It starts the app and clicks windows, so it is ignored: CI runs it on windows-2025
//! (`windows-native`) against the portable build, never on a computer someone is using:
//! `VOLTIP_DESKTOP_EXE=<voltip-desktop.exe> cargo test -p voltip-overlay --test app_windows -- --ignored --test-threads=1 --nocapture`.
//! The app's log goes to `VOLTIP_OVERLAY_APP_LOG`, or else `%TEMP%\voltip-overlay-app.log`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]

mod support;

use std::time::{Duration, Instant};

use support::app::{App, CHECK, PILL, SettingsBackup, visible};
use support::{Spec, TestWindow, describe, foreground, mouse_down, move_mouse_to, rect_of, root_at, wait_until, work_area};
use voltip_overlay::contest::AGAIN_AFTER;
use windows_sys::Win32::Foundation::{POINT, RECT};

/// A take in front of `cover`, which the user clicked first.
fn take_in_front_of(app: &App, cover: &TestWindow, what: &str) {
    cover.activate(what);
    app.take();
    app.assert_on_top(what);
    assert_eq!(foreground(), cover.hwnd, "{what}: the take took the window in front's place");
    app.end();
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn regression_the_real_pill_shows_above_a_topmost_window_in_front() {
    let app = App::start("regression_the_real_pill_shows_above_a_topmost_window_in_front");
    let cover = TestWindow::open(Spec::ordinary().topmost());
    take_in_front_of(&app, &cover, "a topmost window in front");
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn regression_the_real_pill_shows_above_a_topmost_full_screen_window_in_front() {
    let app = App::start("regression_the_real_pill_shows_above_a_topmost_full_screen_window_in_front");
    let cover = TestWindow::open(Spec::full_screen().topmost());
    take_in_front_of(&app, &cover, "a topmost full-screen window in front");
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn regression_the_real_pill_goes_back_above_a_topmost_window_activated_while_it_shows() {
    let app = App::start("regression_the_real_pill_goes_back_above_a_topmost_window_activated_while_it_shows");
    let first = TestWindow::open(Spec::ordinary());
    first.activate("an ordinary window in front");
    // Made now and shown later, so that bringing it up fits in the pill's dwell.
    let cover = TestWindow::open(Spec { rect: work_area(), shown: false, ..Spec::full_screen().topmost() });
    app.take();
    app.assert_on_top("before the topmost window came to the front");
    cover.show_inactive();
    cover.activate("the topmost window");
    app.assert_on_top("a topmost window activated while the pill shows");
    assert_eq!(foreground(), cover.hwnd, "the pill took the window in front's place");
    app.end();
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn regression_the_real_pill_goes_back_above_windows_pinned_or_shown_while_it_shows() {
    let app = App::start("regression_the_real_pill_goes_back_above_windows_pinned_or_shown_while_it_shows");
    let front = TestWindow::open(Spec::ordinary());
    front.activate("an ordinary window in front");
    app.take();
    app.assert_on_top("before the window in front was pinned on top");
    // No window comes to the front: the one in front is pinned on top where it is.
    let first_pin = Instant::now();
    front.pin();
    app.assert_on_top("the window in front pinned on top while the pill shows");
    // Unpinned and pinned again at once, within `AGAIN_AFTER` of the raise over it: the keeper
    // looks again once that has passed (docs/dictation.md §32.2).
    front.unpin();
    front.pin();
    println!("pinned again {} ms after the first pin (AGAIN_AFTER is {} ms)", first_pin.elapsed().as_millis(), AGAIN_AFTER.as_millis());
    app.assert_on_top("the same window pinned on top again at once while the pill shows");
    assert_eq!(foreground(), front.hwnd, "the pill took the window in front's place");
    app.end();
    app.take();
    app.assert_on_top("before a topmost window came up");
    // A topmost window that comes up without being activated.
    let shown = TestWindow::open(Spec { rect: work_area(), ..Spec::full_screen().topmost() });
    app.assert_on_top("a topmost window shown while the pill shows");
    assert_eq!(foreground(), front.hwnd, "the pill took the window in front's place");
    app.end();
    drop(shown);
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn the_real_pill_shows_above_ordinary_and_full_screen_windows_in_front() {
    let app = App::start("the_real_pill_shows_above_ordinary_and_full_screen_windows_in_front");
    let ordinary = TestWindow::open(Spec::ordinary());
    take_in_front_of(&app, &ordinary, "an ordinary window in front");
    drop(ordinary);
    let full_screen = TestWindow::open(Spec::full_screen());
    take_in_front_of(&app, &full_screen, "an ordinary full-screen window in front");
}

/// Left, top, width and height of the pill's window, on screen or not.
fn placed(app: &App) -> (i32, i32, i32, i32) {
    let rect = rect_of(app.pill);
    (rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
}

/// Wait until the hidden window has the height of a take with a text box, 480 × 280 in the scale of
/// its monitor, for a moment on end: hiding gives it the capsule's height, and the page asks again at
/// once.
fn waits_for_the_next_take(app: &App) -> bool {
    let tall = |(.., width, height): (i32, i32, i32, i32)| (height * 480 - width * 280).abs() <= 480;
    let mut since: Option<Instant> = None;
    wait_until(PILL, || {
        since = tall(placed(app)).then(|| since.unwrap_or_else(Instant::now));
        since.is_some_and(|since| since.elapsed() > Duration::from_millis(300))
    })
}

/// The hidden window was 64 px high, and a show made it 280 in the same moment: WebView2 still had
/// the capsule drawn for 64 px, at the top of the taller window, and the pill dropped to its place
/// once the page was laid out again. The window has the take's height before the take
/// (docs/dictation.md §39.10), so that a show changes nothing.
#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn regression_the_real_pill_has_its_height_before_it_shows() {
    let app = App::start("regression_the_real_pill_has_its_height_before_it_shows");
    for take in 1..=2 {
        assert!(!visible(app.pill), "take {take}: the pill is hidden before it");
        assert!(waits_for_the_next_take(&app), "take {take}: the hidden window is {:?}, not a take's 480 × 280", placed(&app));
        let before = placed(&app);
        app.take();
        let shown = Instant::now();
        while shown.elapsed() < Duration::from_millis(500) {
            assert_eq!(placed(&app), before, "take {take}: the window changed {} ms after it came up", shown.elapsed().as_millis());
            std::thread::sleep(Duration::from_millis(10));
        }
        app.end();
    }
}

#[test]
#[ignore = "starts the app and clicks windows: CI's windows-2025 desktop only"]
fn a_click_beside_the_real_pill_goes_to_the_window_behind() {
    let app = App::start("a_click_beside_the_real_pill_goes_to_the_window_behind");
    let front = TestWindow::open(Spec::full_screen());
    front.activate("a full-screen window in front");
    app.take();
    app.assert_on_top("before the pointer came to the pill's window");
    let rect = rect_of(app.pill);
    let capsule = app.capsule();
    // Inside the pill's window, level with the capsule, where there is nothing to see.
    let beside = POINT { x: rect.left + 4, y: capsule.y };
    move_mouse_to(beside);
    assert!(wait_until(CHECK, || root_at(beside) == front.hwnd), "a click beside the capsule goes to {}", describe(root_at(beside)));
    move_mouse_to(capsule);
    assert!(wait_until(CHECK, || root_at(capsule) == app.pill), "a click on the capsule goes to {}", describe(root_at(capsule)));
    app.assert_on_top("after the pointer went over it");
    assert_eq!(foreground(), front.hwnd, "the pill took the window in front's place");
    app.end();
}

/// Drag the pill from where it is by (`dx`, `dy`), holding it at the end for `hold`: the mouse goes
/// down on the capsule's middle (no button), moves in steps at a hand's pace, and lets go.
fn drag_pill(app: &App, dx: i32, dy: i32, hold: Duration) {
    let grip = app.capsule();
    assert!(visible(app.pill), "the pill went before the drag began");
    move_mouse_to(grip);
    // The window takes the mouse once the pointer is on the pill (docs/dictation.md §39.10).
    assert!(wait_until(CHECK, || root_at(grip) == app.pill), "a click on the capsule goes to {}", describe(root_at(grip)));
    // Let go when this goes: at the end, or when an assertion below fails.
    let button = mouse_down();
    const STEPS: i32 = 20;
    for step in 1..=STEPS {
        move_mouse_to(POINT { x: grip.x + dx * step / STEPS, y: grip.y + dy * step / STEPS });
        // A hand's pace, about a frame between moves: the pill's page sends one move a frame.
        std::thread::sleep(Duration::from_millis(16));
    }
    let held = Instant::now();
    while held.elapsed() < hold {
        assert!(visible(app.pill), "the pill went while it was held ({} ms)", held.elapsed().as_millis());
        // Looked at every 100 ms while it is held: the pill must stay all along.
        std::thread::sleep(Duration::from_millis(100));
    }
    drop(button);
}

fn near(a: i32, b: i32) -> bool {
    (a - b).abs() <= 2
}

/// User report 2026-11-19 (Paseo agent smart-cougar): the pill sat at the bottom centre over the
/// text just written and could not be moved. docs/dictation.md §38: it can be dragged.
#[test]
#[ignore = "starts the app and drags the pill: CI's windows-2025 desktop only"]
fn the_real_pill_can_be_dragged_and_stays_where_it_was_let_go() {
    // Before the app: the settings come back after it has quit.
    let settings = SettingsBackup::take();
    let app = App::start("the_real_pill_can_be_dragged_and_stays_where_it_was_let_go");
    let front = TestWindow::open(Spec::ordinary());
    front.activate("an ordinary window in front");
    app.take();
    app.assert_on_top("before the drag");
    let before = rect_of(app.pill);
    let area: RECT = work_area();
    let dx = -(300.min(before.left - area.left - 16)).max(0);
    let dy = -(200.min(before.top - area.top - 16)).max(0);
    // Held past the 2.5 s the failed take's pill shows (a runner has no microphone): the pill stays
    // in the hand and goes when it is let go.
    drag_pill(&app, dx, dy, Duration::from_secs(3));
    let moved = wait_until(CHECK, || {
        let now = rect_of(app.pill);
        near(now.left, before.left + dx) && near(now.top, before.top + dy)
    });
    let now = rect_of(app.pill);
    assert!(moved, "the pill should be at {},{}, is at {},{} (it was at {},{})", before.left + dx, before.top + dy, now.left, now.top, before.left, before.top);
    assert_eq!(foreground(), front.hwnd, "the drag took the window in front's place");
    assert!(wait_until(PILL, || !visible(app.pill)), "the pill stayed after it was let go, its take over");
    assert!(wait_until(Duration::from_secs(10), || settings.current().contains("overlay_position")), "the place was not saved: {}", settings.current());
    // Its top depends on its height, which changes twice as it goes.
    assert!(waits_for_the_next_take(&app), "the hidden window is {:?}, not a take's 480 × 280", placed(&app));
    let dropped = rect_of(app.pill);
    app.take();
    let shown = rect_of(app.pill);
    assert!(
        near(shown.left, dropped.left) && near(shown.top, dropped.top),
        "the next take's pill is at {},{}, not where it was let go ({},{})",
        shown.left,
        shown.top,
        dropped.left,
        dropped.top
    );
    // Past the left edge of the screen: it comes back inside, the whole window.
    drag_pill(&app, area.left - shown.left - 200, 0, Duration::from_millis(200));
    assert!(
        wait_until(CHECK, || rect_of(app.pill).left == area.left),
        "the pill let go past the left edge is at {}, not inside from {}",
        rect_of(app.pill).left,
        area.left
    );
    assert_eq!(foreground(), front.hwnd, "the drag took the window in front's place");
    app.end();
}

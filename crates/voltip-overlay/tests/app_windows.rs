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
//! It starts the app and clicks windows, so it is ignored: CI runs it on windows-2025
//! (`windows-native`) against the portable build, never on a computer someone is using:
//! `VOLTIP_DESKTOP_EXE=<voltip-desktop.exe> cargo test -p voltip-overlay --test app_windows -- --ignored --test-threads=1 --nocapture`.
//! The app's log goes to `VOLTIP_OVERLAY_APP_LOG`, or else `%TEMP%\voltip-overlay-app.log`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]

mod support;

use std::time::Instant;

use support::app::App;
use support::{Spec, TestWindow, foreground, work_area};
use voltip_overlay::contest::AGAIN_AFTER;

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
    cover.show_like_tao();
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

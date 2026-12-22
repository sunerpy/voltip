//! The pill's place in the Z order on a real Windows desktop (docs/dictation.md §32). The pill is a
//! window of the test's own made the way tao makes Voltip's (topmost, never activated, hidden),
//! shown the way tao shows it (`ShowWindow(SW_SHOWNOACTIVATE)`) and then raised as the shell
//! raises it ([`raise`]); the windows in front of it are activated with a click, as the user
//! would, pinned on top where they are, or shown without activation. The pill must be what the
//! screen shows at its centre, by the Z order and by the pixels, and the window in front must stay
//! in front. While it shows, [`Keeper`] keeps it there; without one, each of those windows ends up
//! over it.
//!
//! Reported 2026-11-01 on the 0.3.0 candidate: with many windows open, after clicking one of them,
//! or with a program in full screen, the pill was nowhere to be seen during the whole take and the
//! user thought it had failed. Showing a hidden window keeps its old place among the topmost
//! windows, tao's `set_always_on_top(true)` does nothing while the window already is, and nothing
//! raised the pill while it showed.
//!
//! The click that brings a window to the front is checked on its own too: it must reach that
//! window when another window in front covers the point it aims at
//! (`regression_a_window_under_…_comes_to_the_front_when_activated`).
//!
//! It opens windows and clicks them, so it is ignored: CI runs it on the windows-2025 desktop
//! (`hooks-windows`), never on a computer someone is using:
//! `cargo test -p voltip-overlay --test stacking_windows -- --ignored --test-threads=1 --nocapture`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]

mod support;

use support::{Spec, TestWindow, assert_pill_on_top, center, dpi_aware, foreground, is_topmost, pill_rect, root_at, top_at, wait_until, work_area};
use voltip_overlay::contest::AGAIN_AFTER;
use voltip_overlay::windows::{Keeper, place, raise};
use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::{HWND_NOTOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos};

/// Show the pill as the shell does: tao's show, then the raise.
fn show(pill: &TestWindow) {
    pill.show_like_tao();
    assert!(raise(pill.hwnd), "SetWindowPos refused to raise the pill");
}

/// The pill came up with the window in front still in front.
fn assert_focus_kept(cover: &TestWindow) {
    assert_eq!(foreground(), cover.hwnd, "the pill took the window in front's place");
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_shows_above_a_topmost_window_activated_while_it_was_hidden() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    let cover = TestWindow::open(Spec::ordinary().topmost());
    cover.activate("the topmost window");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "a topmost window activated while the pill was hidden");
    assert_focus_kept(&cover);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_shows_above_a_topmost_full_screen_window() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    let cover = TestWindow::open(Spec::full_screen().topmost());
    cover.activate("the topmost full-screen window");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "a full-screen window on top of the others");
    assert_focus_kept(&cover);
}

/// The lower half of the work area, where the pill is.
fn lower_half() -> RECT {
    let area = work_area();
    RECT { top: (area.top + area.bottom) / 2, ..area }
}

/// The upper half of the work area, over the point where a click activates a window over the
/// whole work area ([`TestWindow::grip`]).
fn upper_half() -> RECT {
    let area = work_area();
    RECT { bottom: (area.top + area.bottom) / 2, ..area }
}

/// The pill shown over `front` (activated first) and kept on top: what a take under way looks like.
fn showing_over(front: &TestWindow) -> (TestWindow, Keeper) {
    let pill = TestWindow::open(Spec::pill());
    front.activate("the window in front");
    show(&pill);
    let keeper = Keeper::start(pill.hwnd).expect("the keeper");
    assert_pill_on_top(pill.hwnd, "before anything happened while the pill shows");
    (pill, keeper)
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_goes_back_above_a_topmost_window_activated_while_it_shows() {
    dpi_aware();
    // A pinned player under the pill when the take starts, brought to the front during it (over
    // the lower half of the screen, so that the window in front can still be clicked).
    let cover = TestWindow::open(Spec { rect: lower_half(), ..Spec::full_screen().topmost() });
    let first = TestWindow::open(Spec::ordinary());
    let (pill, keeper) = showing_over(&first);
    cover.activate("the topmost window");
    assert_pill_on_top(pill.hwnd, "a topmost window activated while the pill shows");
    assert_focus_kept(&cover);
    drop(keeper);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_goes_back_above_a_window_pinned_on_top_while_it_shows() {
    dpi_aware();
    let front = TestWindow::open(Spec::ordinary());
    let (pill, keeper) = showing_over(&front);
    // No window comes to the front: the one in front is pinned on top where it is.
    front.pin();
    assert_pill_on_top(pill.hwnd, "the window in front pinned on top while the pill shows");
    assert_focus_kept(&front);
    drop(keeper);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_goes_back_above_the_same_window_pinned_on_top_again_while_it_shows() {
    dpi_aware();
    let front = TestWindow::open(Spec::ordinary());
    let (pill, keeper) = showing_over(&front);
    let first_pin = std::time::Instant::now();
    front.pin();
    assert_pill_on_top(pill.hwnd, "the window in front pinned on top while the pill shows");
    // Unpinned and, with no other window coming to the front, pinned again at once: back over the
    // pill within `AGAIN_AFTER` of the raise over it, so the keeper looks again once that has
    // passed (docs/dictation.md §32.2), and the pill must be back on top then.
    front.unpin();
    front.pin();
    println!("pinned again {} ms after the first pin (AGAIN_AFTER is {} ms)", first_pin.elapsed().as_millis(), AGAIN_AFTER.as_millis());
    assert_pill_on_top(pill.hwnd, "the same window pinned on top again at once while the pill shows");
    assert_focus_kept(&front);
    drop(keeper);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_the_pill_goes_back_above_a_topmost_window_shown_while_it_shows() {
    dpi_aware();
    let front = TestWindow::open(Spec::ordinary());
    let (pill, keeper) = showing_over(&front);
    // A topmost window that comes up without being activated: a player's mini window, another
    // program's overlay.
    let cover = TestWindow::open(Spec { rect: work_area(), ..Spec::full_screen().topmost() });
    assert_pill_on_top(pill.hwnd, "a topmost window shown while the pill shows");
    assert_focus_kept(&front);
    drop((keeper, cover));
}

/// What the regressions above guard against: with nothing raising the pill while it shows, a
/// topmost window activated, the window in front pinned on top and a topmost window shown each
/// end up over it.
#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn without_a_keeper_windows_activated_pinned_or_shown_cover_the_pill() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    let topmost = TestWindow::open(Spec { rect: lower_half(), ..Spec::full_screen().topmost() });
    let front = TestWindow::open(Spec::ordinary());
    front.activate("the window in front");
    let at = center(&pill_rect());
    show(&pill);
    assert_pill_on_top(pill.hwnd, "shown");
    topmost.activate("the topmost window");
    assert!(wait_until(support::WAIT, || top_at(at) == topmost.hwnd), "a topmost window activated should cover a pill nothing raises");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "raised again");
    front.activate("the window in front");
    front.pin();
    assert!(wait_until(support::WAIT, || top_at(at) == front.hwnd), "a window pinned on top should cover a pill nothing raises");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "raised once more");
    let shown = TestWindow::open(Spec { rect: work_area(), ..Spec::full_screen().topmost() });
    assert!(wait_until(support::WAIT, || top_at(at) == shown.hwnd), "a topmost window shown should cover a pill nothing raises");
}

/// A program's own popup over its window (a dropdown, a menu, a dialog) opened while the pill
/// shows is what the user works in: the pill stays under it until a window comes to the front or
/// the take's next phase raises it.
#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn a_popup_the_window_in_front_opens_over_the_pill_stays_over_it() {
    dpi_aware();
    let front = TestWindow::open(Spec::ordinary());
    let (pill, keeper) = showing_over(&front);
    let popup = TestWindow::open(Spec::popup_of(&front));
    let at = center(&pill.rect());
    assert!(wait_until(support::WAIT, || top_at(at) == popup.hwnd), "the popup did not come up over the pill");
    // The keeper answers a window shown within milliseconds: a second is ample.
    std::thread::sleep(std::time::Duration::from_secs(1));
    assert_eq!(top_at(at), popup.hwnd, "the pill was raised over the popup of the window in front: {}", support::describe(top_at(at)));
    assert_focus_kept(&front);
    drop(keeper);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_a_pill_put_among_the_ordinary_windows_is_made_topmost_again() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    // What another program can do to it: place it after an ordinary window, or say HWND_NOTOPMOST.
    // SAFETY: a live window handle of this test.
    unsafe { SetWindowPos(pill.hwnd as _, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
    assert!(wait_until(support::WAIT, || !is_topmost(pill.hwnd)), "the pill could not be taken out of the topmost windows");
    let cover = TestWindow::open(Spec::ordinary());
    cover.activate("the ordinary window");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "an ordinary window over a pill that had lost its topmost place");
    assert!(is_topmost(pill.hwnd), "the pill is on top but not among the topmost windows");
    assert_focus_kept(&cover);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn the_pill_shows_above_ordinary_windows_activated_over_it() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    // Many windows over the pill's place, each 50 px right of the last so that a click can reach
    // any of them, and the one clicked first over the lower half of the screen.
    let area = work_area();
    let others: Vec<TestWindow> = (0..6).map(|i| TestWindow::open(Spec { rect: RECT { left: area.left + 50 * i, ..area }, ..Spec::ordinary() })).collect();
    let cover = TestWindow::open(Spec { rect: lower_half(), ..Spec::ordinary() });
    cover.activate("the ordinary window");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "an ordinary window activated over the pill's place");
    assert_focus_kept(&cover);
    // A take under way, another ordinary window clicked: it stays under the pill.
    let keeper = Keeper::start(pill.hwnd).expect("the keeper");
    let last = others.last().expect("the other windows");
    last.activate("another ordinary window");
    assert_pill_on_top(pill.hwnd, "an ordinary window activated while the pill shows");
    assert_focus_kept(last);
    drop(keeper);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn the_pill_shows_above_an_ordinary_full_screen_window() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    // A borderless window over the whole monitor in front: Windows treats it as full screen
    // (the taskbar steps back), a browser after F11 or a video player.
    let cover = TestWindow::open(Spec::full_screen());
    cover.activate("the full-screen window");
    show(&pill);
    assert_pill_on_top(pill.hwnd, "an ordinary full-screen window");
    assert_focus_kept(&cover);
}

#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn a_dropped_keeper_raises_nothing_more() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    let first = TestWindow::open(Spec::ordinary());
    first.activate("the window in front");
    show(&pill);
    drop(Keeper::start(pill.hwnd).expect("the keeper"));
    // With the pill hidden and its keeper gone, a topmost window activated stays over its place.
    pill.hide();
    let cover = TestWindow::open(Spec::ordinary().topmost());
    cover.activate("the topmost window");
    pill.show_like_tao();
    let at = center(&pill.rect());
    assert!(wait_until(support::WAIT, || top_at(at) == cover.hwnd), "the topmost window should be on top while nothing raised the pill");
}

/// docs/dictation.md §39.10: the pill's window grows over the pill, moves and shrinks back. Each
/// step ends exactly where it was asked to; the window in front stays in front, the pill on top of
/// it, and a popup of the window in front that is over the pill stays over it.
#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn the_pills_window_changes_size_without_taking_the_focus_or_another_place_in_the_order() {
    dpi_aware();
    let pill = TestWindow::open(Spec::pill());
    let front = TestWindow::open(Spec::ordinary());
    front.activate("the window in front");
    show(&pill);
    let base = pill.rect();
    let (width, height) = (base.right - base.left, base.bottom - base.top);
    // SAFETY: a live window handle of this test.
    let scale = f64::from(unsafe { GetDpiForWindow(pill.hwnd as _) }) / 96.0;
    let put = |x: i32, y: i32, height: i32, scale: f64, what: &str| {
        assert!(place(pill.hwnd, (x, y), (width.unsigned_abs(), height.unsigned_abs()), scale), "{what}: SetWindowPos refused");
        let now = pill.rect();
        assert_eq!((now.left, now.top, now.right, now.bottom), (x, y, x + width, y + height), "{what}");
    };
    put(base.left, base.bottom - 5 * height, 5 * height, scale, "a panel over the pill");
    assert_pill_on_top(pill.hwnd, "with a panel over the pill");
    assert_focus_kept(&front);
    put(base.left - 100, base.top - 6 * height, 3 * height, scale, "elsewhere, with a lower panel");
    // As from a monitor of another scale: moved, then sized.
    put(base.left, base.top - height, 2 * height, scale + 0.5, "as if from another monitor");
    put(base.left, base.top, height, scale, "the pill alone again");
    assert_pill_on_top(pill.hwnd, "the pill alone again");
    assert_focus_kept(&front);
    let popup = TestWindow::open(Spec::popup_of(&front));
    let at = center(&base);
    assert!(wait_until(support::WAIT, || top_at(at) == popup.hwnd), "the popup did not come up over the pill");
    put(base.left, base.bottom - 5 * height, 5 * height, scale, "a panel under a popup");
    assert_eq!(top_at(at), popup.hwnd, "the window changed its place in the order: {}", support::describe(top_at(at)));
    assert_focus_kept(&front);
}

/// A click brings a window to the front only where that window is what the click reaches. Seen on
/// windows-2025 (CI, 2026-11-07/08): the runner's Windows Terminal in front over the point the
/// click aimed at took the click, and the window being activated never came to the front ("… did
/// not come to the front (in front: CASCADIA_HOSTING_WINDOW_CLASS …)"). Here the window in front is
/// another ordinary window of the test's own, over the target's click point.
#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_a_window_under_the_one_in_front_comes_to_the_front_when_activated() {
    dpi_aware();
    let target = TestWindow::open(Spec::ordinary());
    // Brought to the front while topmost, which a click reaches whatever else is in front, then put
    // back among the ordinary windows: an ordinary window in front, over the target's click point.
    let front = TestWindow::open(Spec { rect: upper_half(), ..Spec::ordinary().topmost() });
    front.activate("the other window");
    front.unpin();
    assert_eq!(root_at(target.grip()), front.hwnd, "the other window is not what a click at the target's grip reaches");
    target.activate("the window under the one in front");
}

/// The same under a topmost window in front, which no raise among the ordinary windows puts the
/// target over: the click must go to a point of the target that nothing covers.
#[test]
#[ignore = "opens windows and clicks them: CI's windows-2025 desktop only"]
fn regression_a_window_under_a_topmost_one_in_front_comes_to_the_front_when_activated() {
    dpi_aware();
    let target = TestWindow::open(Spec::ordinary());
    let front = TestWindow::open(Spec { rect: upper_half(), ..Spec::ordinary().topmost() });
    front.activate("the topmost window");
    assert_eq!(root_at(target.grip()), front.hwnd, "the topmost window is not what a click at the target's grip reaches");
    target.activate("the window under a topmost one in front");
}

//! Issue #287 on a real Windows desktop (docs/dictation.md §37): the pill keeps its transparency
//! after dwm.exe restarts. Voltip is started, a magenta window of the test's own covers the work
//! area, a take shows the pill, and the screen is read at four points of the pill window's
//! transparent margin: magenta shows through. Then the session's dwm.exe is ended (Windows starts a
//! new one at once), a take shows the pill again, and the same points must still show magenta, not
//! black. tao applies the blur-behind of a transparent window once, when it makes it; a new dwm.exe
//! knows nothing of it, and before the fix it composed the margin black on every later show until
//! Voltip restarted (kirocodex's isolated run of 0.3.1, 2026-12-01: rounds 33–132 of
//! `overlay-repro-product-isolation.log` in evidence.zip 36b8b032…).
//!
//! It ends the desktop window manager of the session it runs in, and the screen goes black for a
//! moment, so it runs only where `VOLTIP_TEST_RESTART_DWM=1` says the machine is nobody's: CI's
//! windows-2025 desktop (`windows-native`, the job's last test step), never a computer someone is
//! using:
//! `VOLTIP_TEST_RESTART_DWM=1 VOLTIP_DESKTOP_EXE=<voltip-desktop.exe> cargo test -p voltip-overlay --test dwm_windows -- --ignored --nocapture`.
//! `VOLTIP_TEST_DWM_EXPECT=black` turns the last check around for a build from before the fix (the
//! official 0.3.2 in ci.yml's on-demand `dwm_control`): its pill must come back with a black
//! margin, which shows that this desktop reproduces #287 at all. The app's log goes to
//! `VOLTIP_OVERLAY_APP_LOG`, or else `%TEMP%\voltip-overlay-app.log`.

#![cfg(windows)]
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]

mod support;

use std::process::Command;
use std::time::{Duration, Instant};

use support::app::{App, processes, session_of};
use support::watch::{system_messages, system_messages_between};
use support::{COVER_COLOR, Spec, TestWindow, center, describe_for, pixel, rect_of, same_color, save_screen, wait_until, windows_at};
use windows_sys::Win32::Foundation::{POINT, RECT};

/// How long Windows may take to have a new dwm.exe composing the screen again.
const RESTART: Duration = Duration::from_secs(60);
/// Readings of the margin per check, and the time between them: about half a second in all, so that
/// a frame composed late cannot pass for the steady state.
const SAMPLES: usize = 5;
const SAMPLE_EVERY: Duration = Duration::from_millis(100);
/// How long another window at the margin, over the pill or between it and the cover, is waited
/// out: a notification of the system or a tooltip goes after a few seconds.
const COVERED: Duration = Duration::from_secs(15);

/// What a point of the pill window's transparent margin shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Margin {
    /// The window under it (the magenta cover), darkened at most by the pill's shadow: in the
    /// evidence a healthy margin read 255,0,255 beside the pill and 238 and 219 in red and blue
    /// where the shadow falls.
    Through,
    /// #287: black, every channel at most 24 (the evidence read 0,0,0).
    Black,
    /// Neither: a reading this test does not expect.
    Other,
}

fn margin(color: u32) -> Margin {
    let (r, g, b) = (color & 0xff, (color >> 8) & 0xff, (color >> 16) & 0xff);
    if r.max(g).max(b) <= 24 {
        Margin::Black
    } else if r >= 160 && b >= 160 && g <= 60 {
        Margin::Through
    } else {
        Margin::Other
    }
}

/// Four points of the transparent margin around the pill (Overlay.tsx centres the pill and puts it
/// 8 px from the window's top, at most 464 of the window's 480 px wide): the top row, above the
/// shadow, 10 px in from each side (outside any rounding of the window's corners), and each side
/// half-way down.
fn margin_points(rect: &RECT) -> [POINT; 4] {
    let middle = (rect.top + rect.bottom) / 2;
    [
        POINT { x: rect.left + 10, y: rect.top + 1 },
        POINT { x: rect.right - 11, y: rect.top + 1 },
        POINT { x: rect.left + 2, y: middle },
        POINT { x: rect.right - 3, y: middle },
    ]
}

fn rgb(color: u32) -> String {
    format!("{},{},{}", color & 0xff, (color >> 8) & 0xff, (color >> 16) & 0xff)
}

/// The windows at `at` from the top down to the cover, for a message: the pill and the cover named.
fn windows_there(pill: isize, cover: isize, at: POINT) -> String {
    let list: Vec<String> = windows_at(at, cover)
        .into_iter()
        .map(|hwnd| if hwnd == cover { format!("the cover {}", describe_for(hwnd, pill)) } else { describe_for(hwnd, pill) })
        .collect();
    format!("({},{}): {}", at.x, at.y, list.join(" > "))
}

/// Whether a window other than the pill and the cover shows at `at` above the cover: then what is
/// read there is that window, not the pill's margin over the cover.
fn other_window_at(pill: isize, cover: isize, at: POINT) -> bool {
    windows_at(at, cover).into_iter().any(|hwnd| hwnd != pill && hwnd != cover)
}

/// [`SAMPLES`] readings of the four points, half a second in all.
fn read_margin(points: &[POINT; 4]) -> Vec<[u32; 4]> {
    let mut readings = Vec::with_capacity(SAMPLES);
    for sample in 0..SAMPLES {
        if sample > 0 {
            // A pause between readings, not a wait for an event: the readings span half a second.
            std::thread::sleep(SAMPLE_EVERY);
        }
        readings.push(points.map(pixel));
    }
    readings
}

/// The points that read other than `want` in any of `readings`.
fn wrong_points(readings: &[[u32; 4]], want: Margin) -> Vec<usize> {
    (0..4).filter(|&i| readings.iter().any(|colors| margin(colors[i]) != want)).collect()
}

fn readings_text(readings: &[[u32; 4]]) -> String {
    readings.iter().map(|colors| colors.map(rgb).join(" ")).collect::<Vec<_>>().join(" | ")
}

/// Where a failed check's copy of the screen goes: beside the app's log, which the job uploads.
fn shot_path(what: &str) -> std::path::PathBuf {
    let log = std::env::var_os("VOLTIP_OVERLAY_APP_LOG").map(std::path::PathBuf::from);
    let dir = log.as_deref().and_then(std::path::Path::parent).map_or_else(std::env::temp_dir, std::path::Path::to_path_buf);
    let name: String = what.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    dir.join(format!("dwm-{name}.bmp"))
}

/// Read the margin [`SAMPLES`] times; every reading of every point must be `want`. A point that
/// reads wrong with another window there, over the pill or between it and the cover, reads that
/// window: such windows are waited out ([`COVERED`]) and the margin read again. CI runs 46973626519
/// and 46981681237 (2026-12-03) read 246,160,246 at the right point before any restart: the copy of
/// the screen showed a light window with rounded corners under the pill there, above the cover,
/// while every other run read magenta. A wrong reading names the windows at each point that read
/// wrong, from the top down to the cover, and saves the screen around the pill.
fn assert_margin(pill: isize, cover: isize, want: Margin, what: &str) {
    let points = margin_points(&rect_of(pill));
    let mut readings = read_margin(&points);
    let mut wrong = wrong_points(&readings, want);
    if wrong.iter().any(|&i| other_window_at(pill, cover, points[i])) {
        let there: Vec<String> = wrong.iter().map(|&i| windows_there(pill, cover, points[i])).collect();
        println!("{what}: margin {}, with other windows at the points that read wrong: {}", readings_text(&readings), there.join("; "));
        let gone = wait_until(COVERED, || wrong.iter().all(|&i| !other_window_at(pill, cover, points[i])));
        println!("{what}: {}", if gone { "the other windows went" } else { "the other windows stayed" });
        readings = read_margin(&points);
        wrong = wrong_points(&readings, want);
    }
    let text = readings_text(&readings);
    println!("{what}: margin {text}");
    if !wrong.is_empty() {
        let there: Vec<String> = wrong.iter().map(|&i| windows_there(pill, cover, points[i])).collect();
        let rect = rect_of(pill);
        let around = RECT { left: rect.left - 16, top: rect.top - 16, right: rect.right + 16, bottom: rect.bottom + 16 };
        let path = shot_path(what);
        let shot = match save_screen(around, &path) {
            Ok(()) => format!("the screen around the pill is in {}", path.display()),
            Err(e) => format!("the screen around the pill was not saved: {e}"),
        };
        panic!(
            "{what}: the pill window's margin should read {want:?} at every point, read {text} (points {:?}; issue #287 is a black margin). The windows at the points that read wrong, top first: {}. {shot}",
            points.map(|p| (p.x, p.y)),
            there.join("; ")
        );
    }
}

/// What the control asks for: `transparent` (this build) or `black` (a build from before the fix).
fn expected_after_restart() -> Margin {
    match std::env::var("VOLTIP_TEST_DWM_EXPECT").as_deref() {
        Err(_) | Ok("transparent") => Margin::Through,
        Ok("black") => Margin::Black,
        Ok(other) => panic!("VOLTIP_TEST_DWM_EXPECT={other}: say transparent or black"),
    }
}

/// End the dwm.exe of `session` and wait until a new one composes the screen: its process is there
/// and the cover's centre reads magenta three times in a row.
fn restart_window_manager(session: u32, cover: &TestWindow) {
    let before = processes("dwm.exe", Some(session));
    assert!(!before.is_empty(), "no dwm.exe in session {session}");
    let status = Command::new("taskkill").args(["/F", "/FI", &format!("SESSION eq {session}"), "/IM", "dwm.exe"]).status().expect("taskkill");
    if !status.success() {
        let groups = Command::new("whoami").arg("/groups").output().map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default();
        let level = groups.lines().filter(|line| line.contains("Mandatory")).collect::<Vec<_>>().join("\n");
        panic!("taskkill could not end dwm.exe {before:?} in session {session} ({status}); this process runs at:\n{level}");
    }
    let started = Instant::now();
    let back = wait_until(RESTART, || {
        let now = processes("dwm.exe", Some(session));
        !now.is_empty() && now.iter().all(|pid| !before.contains(pid))
    });
    assert!(back, "no new dwm.exe in session {session} {} s after ending {before:?}", RESTART.as_secs());
    let at = center(&cover.rect());
    let mut in_a_row = 0;
    let composing = wait_until(RESTART, || {
        in_a_row = if same_color(pixel(at), COVER_COLOR) { in_a_row + 1 } else { 0 };
        if in_a_row < 3 {
            // A pause between readings, not a wait for an event: three readings 100 ms apart.
            std::thread::sleep(Duration::from_millis(80));
        }
        in_a_row >= 3
    });
    assert!(composing, "the new dwm.exe did not compose the screen within {} s (the cover's centre reads {})", RESTART.as_secs(), rgb(pixel(at)));
    println!("dwm.exe {before:?} ended; a new one ({:?}) composes the screen after {} ms", processes("dwm.exe", Some(session)), started.elapsed().as_millis());
}

#[test]
#[ignore = "restarts the desktop window manager: CI's windows-2025 desktop only (VOLTIP_TEST_RESTART_DWM=1)"]
fn regression_the_pill_keeps_its_transparency_after_the_window_manager_restarts() {
    assert_eq!(
        std::env::var("VOLTIP_TEST_RESTART_DWM").as_deref(),
        Ok("1"),
        "this test ends dwm.exe, and the screen goes black for a moment: set VOLTIP_TEST_RESTART_DWM=1 only on a machine nobody is using (CI's windows-2025)"
    );
    let after = expected_after_restart();
    let session = session_of(std::process::id());
    let app = App::start("regression_the_pill_keeps_its_transparency_after_the_window_manager_restarts");
    // A topmost cover, raised before each take: a pop-up of the system near the tray (CI runs
    // 46973626519 and 46981681237: a light window with rounded corners at the bottom right, above
    // an ordinary cover) would otherwise be what the margin shows there. The pill still comes
    // above it: a show puts the pill at the top of the topmost windows.
    let cover = TestWindow::open(Spec::ordinary().topmost());
    cover.activate("the cover in front");

    cover.raise();
    app.take();
    app.assert_on_top("before the restart");
    assert_margin(app.pill, cover.hwnd, Margin::Through, "before the restart");
    app.end();

    let messages = system_messages();
    restart_window_manager(session, &cover);
    println!("the test's windows received during the restart: {}", system_messages_between(messages, system_messages()));
    let pill = app.pill;
    assert_eq!(support::app::find_pill(app.pid()), pill, "the app made its pill window again");

    cover.raise();
    app.take();
    app.assert_on_top("after the restart");
    assert_margin(app.pill, cover.hwnd, after, "after the restart");
    app.end();
    cover.raise();
    app.take();
    app.assert_on_top("the next show after the restart");
    assert_margin(app.pill, cover.hwnd, after, "the next show after the restart");
    app.end();
}

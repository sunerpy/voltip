//! 设置 in a window of its own (docs/frontend.md §6.4). User request 2026-12-02: 「让设置框可以拖拽移动，
//! 不能再与主窗口一起移动。」 Settings were a dialog in the main window: its header dragged the main
//! window along (the report of 2026-11-19), and in a window of the default size the dialog had
//! about 24 px to move in. On Windows and Linux they now open in a frameless window that drags by
//! the page's drag regions (its title row and header), while the main window stays where it is and
//! stays usable. On Windows the main window owns it: it stays above the main window and goes with it
//! when that is minimised, but moves on its own; on Linux it is transient for the main window. On
//! macOS 设置 stays the dialog this round, as the pill's drag does (docs/dictation.md §38).
//!
//! The window is made hidden, centred over the main window on that window's screen, and shown once
//! its page has painted its state (`settings_window_ready`), or after [`SHOW_AFTER`] if the page
//! never says so. Asked again while it is open, it is brought forward and told to show the group
//! asked for ([`SECTION_EVENT`]).

use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter as _, Manager as _, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::pill_drag::{Rect, clamp_origin};

/// The window's label.
pub const SETTINGS_WINDOW: &str = "settings";
/// Sent to an open settings window for another group (`apps/desktop/src/app/settings-window.ts`).
pub const SECTION_EVENT: &str = "voltip://settings-section";
/// The groups the page has (`SETTINGS_SECTIONS` in apps/desktop/src/app/router.tsx).
pub const SECTIONS: [&str; 12] =
    ["general", "hotkey", "dictation", "microphone", "scene", "privacy", "service", "mcp", "smart_home", "network", "appearance", "about"];
/// Its size in logical pixels: the dialog's (SettingsDialog.tsx, at most 1120 × 660).
pub const SIZE: (f64, f64) = (1120.0, 660.0);
/// The smallest it can be made: the 200 px groups beside a form that still reads.
pub const MIN_SIZE: (f64, f64) = (760.0, 480.0);
/// The room it leaves to the edges of a screen smaller than it, in logical pixels (the dialog's).
const MARGIN: f64 = 24.0;
/// How long a new window waits for its page to say it has painted before it shows anyway.
pub const SHOW_AFTER: Duration = Duration::from_secs(2);
/// The longest title taken from the page.
const TITLE_MAX: usize = 80;
/// The longest path of the main window a settings window hands over.
const PATH_MAX: usize = 256;

/// Whether 设置 opens in a window of its own here: Windows and Linux.
pub fn supported() -> bool {
    cfg!(any(target_os = "windows", target_os = "linux"))
}

/// The page the window loads for `section`.
pub fn route_for(section: &str) -> String {
    format!("index.html#/settings-window/{section}")
}

/// The window's title: the page's, in the UI language, without control characters and at most
/// [`TITLE_MAX`] characters; the app's name when nothing is left.
pub fn title_of(title: &str) -> String {
    let title: String = title.trim().chars().filter(|c| !c.is_control()).take(TITLE_MAX).collect();
    if title.is_empty() { "Voltip".to_owned() } else { title }
}

/// A path of the main window's router that a settings window may hand over: `/` and more, at most
/// [`PATH_MAX`] bytes, no control characters.
pub fn main_path(path: &str) -> Result<&str, String> {
    if path.starts_with('/') && path.len() <= PATH_MAX && !path.chars().any(char::is_control) {
        Ok(path)
    } else {
        Err(format!("main_window_navigate: not a page of the main window: {path:?}"))
    }
}

fn pixels(logical: f64, scale: f64, room: u32, margin: f64) -> u32 {
    let room = (f64::from(room) - 2.0 * margin * scale).max(0.0);
    // Window sizes are far inside u32; the clamp keeps the conversion defined.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let px = (logical * scale).min(room).round().clamp(0.0, f64::from(u32::MAX)) as u32;
    px
}

/// Where the window goes on a screen of `scale` whose work area is `work_area`, in physical pixels:
/// [`SIZE`] (smaller where the work area less [`MARGIN`] is smaller), centred over `over` (the main
/// window), or over the work area when there is none, and held inside the work area.
pub fn placement(over: Option<Rect>, work_area: Rect, scale: f64) -> Rect {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let size = (pixels(SIZE.0, scale, work_area.width, MARGIN), pixels(SIZE.1, scale, work_area.height, MARGIN));
    let centre = |r: Rect| (i64::from(r.x) + i64::from(r.width) / 2, i64::from(r.y) + i64::from(r.height) / 2);
    let (cx, cy) = centre(over.unwrap_or(work_area));
    let origin = |c: i64, size: u32| i32::try_from(c - i64::from(size) / 2).unwrap_or(if c < 0 { i32::MIN } else { i32::MAX });
    let (x, y) = clamp_origin((origin(cx, size.0), origin(cy, size.1)), size, work_area);
    Rect { x, y, width: size.0, height: size.1 }
}

/// Bring `window` up and give it the keyboard.
fn reveal<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.unminimize();
    if let Err(e) = window.show() {
        tracing::warn!(error = %e, "settings window show failed");
    }
    let _ = window.set_focus();
}

/// Size and place `window` over `main` on its screen. Nothing where the screen is unknown (Wayland
/// places windows itself; the mock runtime has no screen): the builder's size stands.
fn place<R: Runtime>(window: &WebviewWindow<R>, main: Option<&WebviewWindow<R>>) {
    let over = main.filter(|m| m.is_visible().unwrap_or(false) && !m.is_minimized().unwrap_or(false)).and_then(|m| {
        let at = m.outer_position().ok()?;
        let size = m.outer_size().ok()?;
        Some(Rect { x: at.x, y: at.y, width: size.width, height: size.height })
    });
    let monitor = main.and_then(|m| m.current_monitor().ok().flatten()).or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let work = monitor.work_area();
    let area = Rect { x: work.position.x, y: work.position.y, width: work.size.width, height: work.size.height };
    let to = placement(over, area, monitor.scale_factor());
    // Position first: a move to a screen of another scale makes the system resize the window to
    // that scale, and the size set after it is the one that stays.
    if let Err(e) = window.set_position(PhysicalPosition::new(to.x, to.y)) {
        tracing::warn!(error = %e, "settings window position failed");
    }
    if let Err(e) = window.set_size(PhysicalSize::new(to.width, to.height)) {
        tracing::warn!(error = %e, "settings window size failed");
    }
}

/// Open 设置 on `section` in its window, or bring the open one forward on it. `Ok(false)` where 设置
/// stays the dialog ([`supported`]); an error for a group the page does not have, or a window that
/// could not be made (the page then opens the dialog). `owned`: make the main window its owner
/// (Windows) or what it is transient for (Linux); off on the mock runtime, whose windows have no
/// native handle.
pub fn open<R: Runtime>(app: &AppHandle<R>, section: &str, title: &str, owned: bool) -> Result<bool, String> {
    if !supported() {
        return Ok(false);
    }
    if !SECTIONS.contains(&section) {
        return Err(format!("settings_window_open: no such group: {section:?}"));
    }
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        window.emit_to(SETTINGS_WINDOW, SECTION_EVENT, json!({ "section": section })).map_err(|e| e.to_string())?;
        reveal(&window);
        return Ok(true);
    }
    let main = app.get_webview_window(crate::MAIN_WINDOW);
    let make = || {
        WebviewWindowBuilder::new(app, SETTINGS_WINDOW, WebviewUrl::App(route_for(section).into()))
            .title(title_of(title))
            .inner_size(SIZE.0, SIZE.1)
            .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
            .decorations(false)
            .shadow(true)
            .resizable(true)
            .skip_taskbar(true)
            .visible(false)
    };
    let builder = match main.as_ref().filter(|_| owned) {
        Some(main) => make().parent(main).unwrap_or_else(|e| {
            tracing::warn!(error = %e, "settings window: the main window cannot own it");
            make()
        }),
        None => make(),
    };
    let window = builder.build().map_err(|e| format!("settings_window_open: {e}"))?;
    place(&window, main.as_ref());
    tracing::info!(section, "settings window opened");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SHOW_AFTER).await;
        if let Some(window) = app.get_webview_window(SETTINGS_WINDOW)
            && !window.is_visible().unwrap_or(true)
        {
            tracing::warn!("the settings page did not say it had painted; showing its window");
            reveal(&window);
        }
    });
    Ok(true)
}

/// The settings page has painted its state: show its window.
pub fn ready<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        reveal(&window);
    }
}

/// A page of the main window the settings window hands over (反馈 from 关于, the setup guide from
/// 通用): the main window comes up and is asked for `path` (`{ "action": "navigate" }` on
/// [`crate::MAIN_REQUEST_EVENT`]).
pub fn hand_over<R: Runtime>(app: &AppHandle<R>, path: &str) -> Result<(), String> {
    let path = main_path(path)?;
    crate::show_main_window(app);
    app.emit_to(crate::MAIN_WINDOW, crate::MAIN_REQUEST_EVENT, json!({ "action": "navigate", "path": path })).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };

    /// The groups are the page's, each a route of its own.
    #[test]
    fn every_group_has_its_route() {
        assert_eq!(route_for("dictation"), "index.html#/settings-window/dictation");
        assert!(SECTIONS.contains(&"general") && SECTIONS.contains(&"about"));
        assert!(!SECTIONS.contains(&"engines"), "a former group is not one");
    }

    /// The window opens at the dialog's size, centred over the main window, inside the work area.
    #[test]
    fn it_opens_centred_over_the_main_window_inside_the_screen() {
        let main = Rect { x: 384, y: 160, width: 1152, height: 720 };
        assert_eq!(placement(Some(main), HD, 1.0), Rect { x: 400, y: 190, width: 1120, height: 660 });
        // A main window at the right edge: the settings stay on the screen.
        let right = Rect { x: 1500, y: 100, width: 960, height: 600 };
        assert_eq!(placement(Some(right), HD, 1.0), Rect { x: 800, y: 70, width: 1120, height: 660 });
        // No main window to centre over (hidden to the tray): the middle of the screen.
        assert_eq!(placement(None, HD, 1.0), Rect { x: 400, y: 190, width: 1120, height: 660 });
    }

    /// On a screen of another scale the size is that screen's pixels; on a small one the window
    /// keeps the dialog's margin; on a screen left of the primary one, its negative coordinates.
    #[test]
    fn it_takes_the_screens_scale_and_fits_a_small_screen() {
        let uhd = Rect { x: 1920, y: 0, width: 3840, height: 2080 };
        assert_eq!(placement(None, uhd, 2.0), Rect { x: 1920 + 800, y: 380, width: 2240, height: 1320 });
        let small = Rect { x: 0, y: 0, width: 1366, height: 728 };
        let fitted = placement(None, small, 1.25);
        assert_eq!((fitted.width, fitted.height), (1306, 668), "1366 − 2 × 24 × 1.25 by 728 − 60");
        assert_eq!((fitted.x, fitted.y), (30, 30));
        let left = Rect { x: -1920, y: 0, width: 1920, height: 1040 };
        assert_eq!(placement(None, left, 1.0).x, -1920 + 400);
        assert_eq!(placement(None, HD, f64::NAN), placement(None, HD, 1.0), "an unknown scale is 1");
    }

    /// The page names the window; nothing it sends becomes a control character in a title, and an
    /// empty one is the app's name.
    #[test]
    fn the_title_is_the_pages_without_control_characters() {
        assert_eq!(title_of("设置 - Voltip"), "设置 - Voltip");
        assert_eq!(title_of("  \n"), "Voltip");
        assert_eq!(title_of("a\u{7}b"), "ab");
        assert_eq!(title_of(&"长".repeat(200)).chars().count(), 80);
    }

    /// Only a path of the main window's router is handed over.
    #[test]
    fn only_a_path_of_the_main_window_is_handed_over() {
        assert_eq!(main_path("/feedback"), Ok("/feedback"));
        assert_eq!(main_path("/onboarding?step=1"), Ok("/onboarding?step=1"));
        for path in ["feedback", "", "/a\nb", &format!("/{}", "x".repeat(300))] {
            assert!(main_path(path).is_err(), "{path:?}");
        }
    }
}

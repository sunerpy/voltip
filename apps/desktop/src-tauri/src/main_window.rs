//! The main window: its size, and closing it into the tray and opening it again
//! (docs/dictation.md §15.4), whose steps are `voltip_platform::main_window`'s.
//!
//! The size (docs/frontend.md §4): it opens at the size `tauri.conf.json` declares, which holds the
//! whole home page, or at the size the user last gave it; on a smaller screen it is as large as the
//! work area (the screen without the taskbar), in the middle of it. The window is made hidden, so
//! it has its size before it shows.
//!
//! The size is kept in `window.json` in the data folder, in logical pixels, and only once the user
//! has changed it: a window made smaller for a small screen opens at its full size on a large one.
//! It is written when the window loses the focus, is closed and when the app exits, never while the
//! window is maximized, in full screen or minimized. Where the window was is not kept.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter as _, Manager as _, PhysicalPosition, Runtime, WebviewWindow};
use voltip_platform::main_window as steps;

use crate::pill_drag::Rect;
use crate::settings_window::{place_in, size_request};

/// The file with the size, in the data folder.
pub const FILE: &str = "window.json";
/// A size that differs by less than this many logical pixels is the same one: sizes are rounded to
/// the screen's pixels.
const SAME: f64 = 2.0;
/// The largest side taken from the file, in logical pixels.
const SIDE_MAX: f64 = 16_384.0;

/// The size of a window in logical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Size {
    /// Its width.
    pub width: f64,
    /// Its height.
    pub height: f64,
}

impl Size {
    pub(crate) fn near(self, other: Self) -> bool {
        (self.width - other.width).abs() < SAME && (self.height - other.height).abs() < SAME
    }

    pub(crate) fn sound(self) -> bool {
        [self.width, self.height].iter().all(|side| side.is_finite() && *side >= 1.0 && *side <= SIDE_MAX)
    }
}

/// The size kept in `file`; none when there is no such file or it does not hold a size.
pub fn read(file: &Path) -> Option<Size> {
    read_kept::<Size>(file).filter(|size| {
        if !size.sound() {
            tracing::warn!(?size, "the kept window size is not one; opening at the default size");
        }
        size.sound()
    })
}

/// Keep `size` in `file`, through a temporary file renamed into place.
pub fn write(file: &Path, size: Size) -> std::io::Result<()> {
    write_kept(file, &size)
}

/// What a window's file holds; none when there is no such file or it holds something else.
pub(crate) fn read_kept<T: DeserializeOwned>(file: &Path) -> Option<T> {
    let bytes = std::fs::read(file).ok()?;
    match serde_json::from_slice(&bytes) {
        Ok(kept) => Some(kept),
        Err(e) => {
            tracing::warn!(error = %e, ?file, "what was kept of a window is unreadable; opening it as if nothing was");
            None
        }
    }
}

/// Write what is kept of a window to its file, through a temporary file renamed into place.
pub(crate) fn write_kept<T: Serialize>(file: &Path, kept: &T) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let bytes = serde_json::to_vec(kept).map_err(std::io::Error::other)?;
    let tmp = file.with_extension("json.tmp");
    let written = std::fs::File::create(&tmp).and_then(|mut out| out.write_all(&bytes));
    if let Err(e) = written.and_then(|()| std::fs::rename(&tmp, file)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// Where the window opens on a screen of `scale` whose work area is `work_area`, in physical
/// pixels: at `kept`, else at `default`, never smaller than `least` unless the work area is, never
/// larger than the work area, and in its middle.
pub fn opening(kept: Option<Size>, default: Size, least: Size, work_area: Rect, scale: f64) -> Rect {
    let size = kept.unwrap_or(default);
    place_in((size.width.max(least.width), size.height.max(least.height)), 0.0, None, work_area, scale)
}

/// What a run knows of the window's size, to tell the user's change from its own.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Sizes {
    /// The size asked for at the start.
    pub asked: Option<Size>,
    /// The size the window said it had when it first had the focus: some window managers add to
    /// the one asked for.
    pub first: Option<Size>,
    /// The size last kept in this run.
    pub saved: Option<Size>,
}

impl Sizes {
    /// Voltip gave the window `size` itself, on another screen than the one it opened on.
    pub const fn placed(&mut self, size: Size) {
        *self = Self { asked: Some(size), first: None, saved: None };
    }

    /// Whether `now` is a size the user gave the window since the last one kept.
    pub fn changed(&self, now: Size) -> bool {
        if !now.sound() {
            return false;
        }
        match self.saved {
            Some(saved) => !saved.near(now),
            None => ![self.asked, self.first].into_iter().flatten().any(|own| own.near(now)),
        }
    }
}

/// The main window's size during a run (managed state).
#[derive(Debug)]
pub struct MainWindowSize {
    file: PathBuf,
    sizes: parking_lot::Mutex<Sizes>,
}

/// `window`'s own size, unless it is maximized, in full screen, minimized or outside the screens.
pub(crate) fn own_size<R: Runtime>(window: &WebviewWindow<R>) -> Option<Size> {
    if window.is_maximized().ok()? || window.is_fullscreen().ok()? || window.is_minimized().ok()? || !on_screen(window) {
        return None;
    }
    #[cfg(target_os = "linux")]
    if full_screen_by_the_window_manager(window) {
        return None;
    }
    let size = window.inner_size().ok()?.to_logical::<f64>(window.scale_factor().ok()?);
    Some(Size { width: size.width, height: size.height })
}

/// Whether the window manager has the window in full screen: tao knows only what the app itself asked for.
#[cfg(target_os = "linux")]
fn full_screen_by_the_window_manager<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    use gtk::prelude::WidgetExt as _;
    let native = window.gtk_window().ok().and_then(|window| window.window());
    native.is_some_and(|native| native.state().contains(gtk::gdk::WindowState::FULLSCREEN))
}

/// Give the main window its size before it shows. Nothing without a window, its configuration or a
/// screen (the mock runtime): the configured size stands. On Wayland the system places the window
/// and ignores the position; the size still applies.
pub fn open<R: Runtime>(app: &AppHandle<R>, data_dir: &Path) {
    let file = data_dir.join(FILE);
    let asked = app.get_webview_window(crate::MAIN_WINDOW).and_then(|window| put(app, &window, &file));
    app.manage(MainWindowSize { file, sizes: parking_lot::Mutex::new(Sizes { asked, ..Sizes::default() }) });
}

/// Put `window` in the middle of its screen at the size it opens with, the one kept in `file` or the
/// configured one, and return that size.
fn put<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>, file: &Path) -> Option<Size> {
    let config = app.config().app.windows.iter().find(|w| w.label == crate::MAIN_WINDOW)?;
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let default = Size { width: config.width, height: config.height };
    let least = Size { width: config.min_width.unwrap_or(1.0), height: config.min_height.unwrap_or(1.0) };
    let to = opening(read(file), default, least, work_area(&monitor), scale);
    // Position first, as for the settings window: a move to a screen of another scale resizes.
    if let Err(e) = window.set_position(PhysicalPosition::new(to.x, to.y)) {
        tracing::warn!(error = %e, "main window position failed");
    }
    if let Err(e) = window.set_size(size_request(to, scale)) {
        tracing::warn!(error = %e, "main window size failed");
    }
    tracing::info!(width = to.width, height = to.height, scale, "main window size");
    Some(Size { width: f64::from(to.width) / scale, height: f64::from(to.height) / scale })
}

fn work_area(monitor: &tauri::Monitor) -> Rect {
    let work = monitor.work_area();
    Rect { x: work.position.x, y: work.position.y, width: work.size.width, height: work.size.height }
}

/// `steps::reachable` for the window as it is. Only Windows leaves windows outside the screens; a
/// place that cannot be read is taken for a good one.
fn on_screen<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    if !cfg!(target_os = "windows") {
        return true;
    }
    let (Ok(at), Ok(size), Ok(monitors)) = (window.outer_position(), window.outer_size(), window.available_monitors()) else { return true };
    let screens: Vec<(steps::Area, f64)> = monitors
        .iter()
        .map(|monitor| {
            let Rect { x, y, width, height } = work_area(monitor);
            (steps::Area { x, y, width, height }, monitor.scale_factor())
        })
        .collect();
    screens.is_empty() || steps::reachable(steps::Area { x: at.x, y: at.y, width: size.width, height: size.height }, &screens)
}

/// Whether the window is the one in front; asked on Windows alone.
#[cfg_attr(not(target_os = "windows"), allow(clippy::missing_const_for_fn, unused_variables))]
fn in_front<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    #[cfg(target_os = "windows")]
    {
        window.hwnd().map_or(true, |hwnd| crate::platform::windows::is_in_front(hwnd.0 as isize))
    }
    #[cfg(not(target_os = "windows"))]
    {
        true
    }
}

/// The main window for `voltip_platform::main_window`.
struct Shell<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    window: &'a WebviewWindow<R>,
}

/// Log what the system refused; the steps go on, and [`steps::open`] looks at the result.
fn note(step: &str, result: tauri::Result<()>) {
    if let Err(e) = result {
        tracing::warn!(error = %e, step, "main window step failed");
    }
}

impl<R: Runtime> steps::MainWindow for Shell<'_, R> {
    /// Only Windows is asked: its answer is there when a call returns, and only there does the
    /// record part from the system. GTK shows a window after the call, so its answer right after
    /// `show` would still be "hidden".
    fn state(&self) -> Option<steps::WindowState> {
        if !cfg!(target_os = "windows") {
            return None;
        }
        let (visible, minimized) = (self.window.is_visible().ok()?, self.window.is_minimized().ok()?);
        Some(steps::WindowState { visible, minimized, on_screen: minimized || on_screen(self.window), in_front: in_front(self.window) })
    }

    fn record_minimized(&self) {
        // tao asks the system first, so this only corrects its record.
        note("record_minimized", self.window.minimize());
    }

    fn show(&self) {
        // A paste hides the whole application (`crate::paste`), and its windows with it.
        #[cfg(target_os = "macos")]
        note("show the application", self.app.show());
        note("show", self.window.show());
    }

    fn hide(&self) {
        note("hide", self.window.hide());
    }

    fn unminimize(&self) {
        note("unminimize", self.window.unminimize());
    }

    fn place(&self) {
        if let Some(slot) = self.app.try_state::<MainWindowSize>()
            && let Some(size) = put(self.app, self.window, &slot.file)
        {
            slot.sizes.lock().placed(size);
        }
    }

    fn focus(&self) {
        note("focus", self.window.set_focus());
    }

    fn raise(&self) {
        // Over the topmost windows and back: the way up that needs no activation.
        note("raise", self.window.set_always_on_top(true).and_then(|()| self.window.set_always_on_top(false)));
    }
}

/// Tells the main window's page that the window was closed into the tray or opened: a page that
/// nobody sees stops what moves without end (`apps/desktop/src/app/window-seen.ts`). The window's own
/// events do not tell it all: one that is closed while another window is in front loses no focus and
/// keeps its size.
pub const SEEN_EVENT: &str = "voltip://window-seen";

fn tell_the_page<R: Runtime>(app: &AppHandle<R>) {
    if let Err(e) = app.emit_to(crate::MAIN_WINDOW, SEEN_EVENT, ()) {
        tracing::warn!(error = %e, "the page was not told about its window");
    }
}

/// Close the main window into the tray.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) {
        steps::close(&Shell { app, window: &window });
        tell_the_page(app);
    }
}

/// Bring the main window to the front. On Windows on the main thread: the steps look at the window
/// in between, which waits for the main thread from any other one. Elsewhere each step is a request
/// of its own to the event loop: GTK has to show the window before it takes the one for the focus.
pub fn bring_up<R: Runtime>(app: &AppHandle<R>) {
    if !cfg!(target_os = "windows") {
        open_now(app);
        return;
    }
    let on_main = app.clone();
    if let Err(e) = app.run_on_main_thread(move || open_now(&on_main)) {
        tracing::warn!(error = %e, "main window open failed");
    }
}

fn open_now<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) else {
        tracing::warn!("the main window is gone; nothing to open");
        return;
    };
    let shell = Shell { app, window: &window };
    let repairs = steps::open(&shell);
    let now = steps::MainWindow::state(&shell);
    tell_the_page(app);
    if repairs == steps::Repairs::default() {
        tracing::debug!(?now, "main window opened");
    } else {
        tracing::warn!(?repairs, ?now, "main window opened after a repair");
    }
}

/// Keep the size the user gave the main window, if it is a new one.
pub fn keep<R: Runtime>(app: &AppHandle<R>) {
    let (Some(slot), Some(window)) = (app.try_state::<MainWindowSize>(), app.get_webview_window(crate::MAIN_WINDOW)) else { return };
    let Some(now) = own_size(&window) else { return };
    let mut sizes = slot.sizes.lock();
    if !sizes.changed(now) {
        return;
    }
    match write(&slot.file, now) {
        Ok(()) => sizes.saved = Some(now),
        Err(e) => tracing::warn!(error = %e, "the window size was not kept"),
    }
}

/// The main window's events that have to do with its size.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    if window.label() != crate::MAIN_WINDOW {
        return;
    }
    let app = window.app_handle();
    match event {
        tauri::WindowEvent::Focused(true) => {
            if let (Some(slot), Some(window)) = (app.try_state::<MainWindowSize>(), app.get_webview_window(crate::MAIN_WINDOW)) {
                let now = own_size(&window);
                let mut sizes = slot.sizes.lock();
                sizes.first = sizes.first.or(now);
            }
        }
        tauri::WindowEvent::Focused(false) | tauri::WindowEvent::CloseRequested { .. } => keep(app),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const fn size(width: f64, height: f64) -> Size {
        Size { width, height }
    }

    /// `(width, height, minimum width, minimum height)` of the main window in `tauri.conf.json`.
    fn configured() -> (Size, Size) {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let window = &config["app"]["windows"][0];
        let side = |name: &str| window[name].as_f64().unwrap();
        (size(side("width"), side("height")), size(side("minWidth"), side("minHeight")))
    }

    fn inside(window: Rect, area: Rect) -> bool {
        window.x >= area.x
            && window.y >= area.y
            && i64::from(window.x) + i64::from(window.width) <= i64::from(area.x) + i64::from(area.width)
            && i64::from(window.y) + i64::from(window.height) <= i64::from(area.y) + i64::from(area.height)
    }

    /// The window was closed on a large screen that is then unplugged: opened from the tray it is
    /// put on the small one, no larger than that screen. The size is Voltip's, not the user's, and
    /// must not replace the one the user chose.
    #[test]
    fn regression_the_size_of_a_window_put_on_a_smaller_screen_is_not_kept() {
        let mut sizes = Sizes { asked: Some(size(1800.0, 1100.0)), first: Some(size(1800.0, 1100.0)), saved: None };
        sizes.placed(size(1280.0, 672.0));
        assert!(!sizes.changed(size(1280.0, 672.0)));
        assert!(sizes.changed(size(1100.0, 640.0)), "a change of the user's after it is kept");
        let mut kept = Sizes { saved: Some(size(1700.0, 1000.0)), ..sizes };
        kept.placed(size(1280.0, 672.0));
        assert!(!kept.changed(size(1280.0, 672.0)));
    }

    /// The first start: the configured size in the middle of a large screen, and no larger than the
    /// work area of a small one. 1366 × 768 less a taskbar of 40 (48 on Windows 11), 1440 × 900 less
    /// a menu bar, and 1920 × 1080 at 125 % and 150 %.
    #[test]
    fn it_opens_at_the_configured_size_and_never_past_the_work_area() {
        let (default, least) = configured();
        let hd = Rect { x: 0, y: 0, width: 1920, height: 1040 };
        assert_eq!(opening(None, default, least, hd, 1.0), Rect { x: 320, y: 70, width: 1280, height: 900 });
        for (area, scale) in [
            (Rect { x: 0, y: 0, width: 1366, height: 728 }, 1.0),
            (Rect { x: 0, y: 0, width: 1366, height: 720 }, 1.0),
            (Rect { x: 0, y: 25, width: 1440, height: 875 }, 1.0),
            (Rect { x: 0, y: 0, width: 1920, height: 1032 }, 1.25),
            (Rect { x: 0, y: 0, width: 1920, height: 1032 }, 1.5),
            // A taskbar on the left, and a screen left of the primary one.
            (Rect { x: 60, y: 0, width: 1306, height: 768 }, 1.0),
            (Rect { x: -1366, y: 0, width: 1366, height: 728 }, 1.0),
        ] {
            let at = opening(None, default, least, area, scale);
            assert!(inside(at, area), "{at:?} in {area:?} at {scale}");
        }
        assert_eq!(opening(None, default, least, Rect { x: 0, y: 0, width: 1366, height: 728 }, 1.0), Rect { x: 43, y: 0, width: 1280, height: 728 });
    }

    /// The size the user gave it comes back, on this screen's pixels, and is still held inside the
    /// work area and over the least size.
    #[test]
    fn it_opens_at_the_size_the_user_gave_it() {
        let (default, least) = configured();
        let uhd = Rect { x: 0, y: 0, width: 3840, height: 2080 };
        let at = opening(Some(size(1000.0, 640.0)), default, least, uhd, 2.0);
        assert_eq!((at.width, at.height), (2000, 1280));
        let hd = Rect { x: 0, y: 0, width: 1920, height: 1040 };
        assert_eq!(opening(Some(size(2400.0, 1300.0)), default, least, hd, 1.0), hd);
        let small = opening(Some(size(300.0, 200.0)), default, least, hd, 1.0);
        assert_eq!((small.width, small.height), (960, 600));
    }

    /// Only the user's own size is kept: not the one asked for, nor the one a window manager made of
    /// it; after that every new one, the first size included.
    #[test]
    fn only_a_size_the_user_gave_it_is_new() {
        let mut sizes = Sizes { asked: Some(size(1280.0, 728.0)), first: Some(size(1290.0, 738.0)), saved: None };
        assert!(!sizes.changed(size(1280.4, 727.6)));
        assert!(!sizes.changed(size(1290.0, 738.0)));
        assert!(!sizes.changed(size(0.0, 0.0)), "a minimized window");
        assert!(!sizes.changed(size(f64::NAN, 728.0)));
        assert!(sizes.changed(size(1100.0, 728.0)));
        sizes.saved = Some(size(1100.0, 728.0));
        assert!(!sizes.changed(size(1100.0, 728.0)));
        assert!(sizes.changed(size(1280.0, 728.0)), "back to the size it opened with");
        assert!(Sizes::default().changed(size(1100.0, 728.0)));
    }

    /// The file: what is written is read, and what is not a size is none.
    #[test]
    fn the_size_is_kept_in_the_data_folder() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data").join(FILE);
        assert_eq!(read(&file), None);
        write(&file, size(1410.5, 820.0)).unwrap();
        assert_eq!(read(&file), Some(size(1410.5, 820.0)));
        assert!(!file.with_extension("json.tmp").exists());
        for broken in ["", "[]", r#"{"width":1200}"#, r#"{"width":0,"height":700}"#, r#"{"width":1e9,"height":700}"#] {
            std::fs::write(&file, broken).unwrap();
            assert_eq!(read(&file), None, "{broken:?}");
        }
    }
}

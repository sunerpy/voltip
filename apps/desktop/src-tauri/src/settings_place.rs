//! The size and the place 设置's own window opens with (docs/frontend.md §4, `settings_window.rs`).
//!
//! Until the user has moved or resized it, it opens at its own size in the middle of the main
//! window. From then on it opens as the user left it, also after a restart: that is kept in
//! `settings-window.json` in the data folder, the size in logical pixels and the place in physical
//! ones, with the screen it was on. When that screen has changed since (another resolution, scale
//! or taskbar), the window is moved and made smaller as little as it takes to be inside the work
//! area; when the screen is gone, it opens in the middle of the main window at the size kept. Made
//! smaller to fit and then only moved, it is as large as before again where there is room.
//!
//! What is kept is written when the window loses the focus, is closed and when the app exits, never
//! while it is maximized, in full screen or minimized, nor before it has shown. A Wayland compositor
//! places the windows and does not say where: only the size is kept there.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _, PhysicalPosition, Runtime, WebviewWindow};
use voltip_platform::main_window::{Area, reachable};

use crate::main_window::{Size, own_size, read_kept, write_kept};
use crate::pill_drag::{Rect, clamp_origin};
use crate::settings_window::{MIN_SIZE, SETTINGS_WINDOW, SIZE, pixels, place_in, placement, size_request};

/// The file, in the data folder.
pub const FILE: &str = "settings-window.json";
/// A window manager has a say in where a window is and how large: everywhere but on Windows.
const MANAGED: bool = !cfg!(windows);
/// A place that differs by less than this many pixels is the same one.
const SAME: u32 = 2;

/// A screen: its work area (without the taskbar), in physical pixels, and its scale.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Screen {
    /// The work area.
    #[serde(flatten)]
    pub work_area: Rect,
    /// Physical pixels per logical pixel.
    pub scale: f64,
}

impl Screen {
    fn of(monitor: &tauri::Monitor) -> Self {
        let work = monitor.work_area();
        let work_area = Rect { x: work.position.x, y: work.position.y, width: work.size.width, height: work.size.height };
        Self { work_area, scale: monitor.scale_factor() }
    }

    fn is(&self, other: &Self) -> bool {
        self.work_area == other.work_area && (self.scale - other.scale).abs() < 0.001
    }

    fn area(&self) -> (Area, f64) {
        let Rect { x, y, width, height } = self.work_area;
        (Area { x, y, width, height }, self.scale)
    }
}

/// Where the window was, in physical pixels, and the screen it was on.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// Its left edge.
    pub x: i32,
    /// Its top edge.
    pub y: i32,
    /// The screen most of it was on.
    pub screen: Screen,
}

impl Place {
    const fn near(&self, other: &Self) -> bool {
        self.x.abs_diff(other.x) < SAME && self.y.abs_diff(other.y) < SAME
    }
}

/// The window as it was left.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Kept {
    /// Its size.
    #[serde(flatten)]
    pub size: Size,
    /// Its place; none where the system does not say it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
    /// How large it was on that screen, where there was no room for `size`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fitted: Option<Size>,
}

/// Where the window opens and the screen that is on: as it was `kept`, or in the middle of `over`
/// (the main window) on `home`, that window's screen. `screens` are all of them.
pub fn opening(kept: Option<Kept>, over: Option<Rect>, home: Screen, screens: &[Screen]) -> (Rect, Screen) {
    let Some(Kept { place, fitted, .. }) = kept else { return (placement(over, home.work_area, home.scale), home) };
    let size = wanted(kept);
    if let Some(Place { x, y, screen: was }) = place {
        let left_at = |size: Size, scale: f64| {
            let side = |logical: f64| pixels(logical, scale, u32::MAX, 0.0);
            Area { x, y, width: side(size.width), height: side(size.height) }
        };
        if let Some(screen) = screens.iter().find(|screen| screen.is(&was)) {
            // The same screen: where it was, even if a part of it was past the edge.
            let at = left_at(fitted.map_or(size, at_least), screen.scale);
            if reachable(at, &screens.iter().map(Screen::area).collect::<Vec<_>>()) {
                return (Rect { x, y, width: at.width, height: at.height }, *screen);
            }
        } else {
            // Another one now: the one that has most of it.
            let shares = screens.iter().filter_map(|screen| {
                let at = left_at(size, screen.scale);
                reachable(at, &[screen.area()]).then(|| (share_on(at, screen.work_area), screen))
            });
            if let Some((_, screen)) = shares.max_by(|(a, _), (b, _)| a.total_cmp(b)) {
                let Rect { width, height, .. } = place_in((size.width, size.height), 0.0, None, screen.work_area, screen.scale);
                let (x, y) = clamp_origin((x, y), (width, height), screen.work_area);
                return (Rect { x, y, width, height }, *screen);
            }
        }
    }
    (place_in((size.width, size.height), 0.0, over, home.work_area, home.scale), home)
}

/// The size to open with where there is room for it.
fn wanted(kept: Option<Kept>) -> Size {
    kept.map_or(Size { width: SIZE.0, height: SIZE.1 }, |kept| at_least(kept.size))
}

fn at_least(size: Size) -> Size {
    Size { width: size.width.max(MIN_SIZE.0), height: size.height.max(MIN_SIZE.1) }
}

/// How much of `window` is on a screen with this `work_area`: 0 to 1.
fn share_on(window: Area, work_area: Rect) -> f64 {
    let overlap = |at: i32, side: u32, from: i32, room: u32| {
        let (at, from) = (i64::from(at), i64::from(from));
        let end = (at + i64::from(side)).min(from + i64::from(room));
        f64::from(u32::try_from(end - at.max(from)).unwrap_or(0)) / f64::from(side.max(1))
    };
    overlap(window.x, window.width, work_area.x, work_area.width) * overlap(window.y, window.height, work_area.y, work_area.height)
}

/// What the shell knows of the open window, to tell the user's changes from its own.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Watch {
    /// As the shell made it.
    pub asked: Option<Kept>,
    /// As it said it was when it first had the focus: some window managers move it or add to its size.
    pub first: Option<Kept>,
    /// As it was last written to the file.
    pub saved: Option<Kept>,
    /// What it says of its size and place is true. Where a window manager has a say in them, only
    /// from its first focus on.
    pub seen: bool,
}

impl Watch {
    /// The shell has put the window at `to` on `screen`, as it was `kept` or for the first time;
    /// `placed` where the system lets it say where, `managed` where a window manager has a say in it.
    pub fn opened(kept: Option<Kept>, to: Rect, screen: Screen, placed: bool, managed: bool) -> Self {
        let size = wanted(kept);
        let opened = Size { width: f64::from(to.width) / screen.scale, height: f64::from(to.height) / screen.scale };
        let place = placed.then_some(Place { x: to.x, y: to.y, screen });
        Self { asked: Some(Kept { size, place, fitted: (!opened.near(size)).then_some(opened) }), seen: !managed, ..Self::default() }
    }

    /// It has the focus, and is as it is `now`. Without a window manager that says nothing new: Windows
    /// tells it of a new window while that is being made, before the shell has put it anywhere, and
    /// again whenever the user comes back to it.
    pub fn focused(&mut self, now: Option<Kept>, managed: bool) {
        if managed {
            self.first = self.first.or(now);
            self.seen = true;
        }
    }

    /// What to keep of the window as it is `now`; none when the user has changed nothing since it was
    /// opened or last kept. A side the user left alone is kept as it was asked for: what a window
    /// manager adds to it must not add up from one opening to the next.
    pub fn to_keep(&self, now: Kept) -> Option<Kept> {
        let asked = self.asked?;
        let opened = [Some(asked), self.first];
        let mut sizes = opened.iter().flatten().flat_map(|own| [Some(own.size), own.fitted]).flatten();
        let mut places = opened.iter().flatten().filter_map(|own| own.place);
        let (size, fitted) = if sizes.any(|own| own.near(now.size)) { (asked.size, asked.fitted) } else { (now.size, None) };
        let place = match now.place {
            Some(at) if places.any(|own| own.near(&at)) => asked.place,
            other => other,
        };
        let last = self.saved.unwrap_or(asked);
        let unmoved = match (last.place, place) {
            (Some(last), Some(now)) => last.near(&now),
            (last, now) => last.is_none() == now.is_none(),
        };
        (!(unmoved && last.size.near(size))).then_some(Kept { size, place, fitted })
    }
}

/// The settings window's size and place during a run (managed state).
#[derive(Debug)]
pub struct SettingsPlace {
    file: PathBuf,
    watch: parking_lot::Mutex<Watch>,
}

impl SettingsPlace {
    /// Kept in `data_dir`.
    pub fn new(data_dir: &Path) -> Self {
        Self { file: data_dir.join(FILE), watch: parking_lot::Mutex::new(Watch::default()) }
    }
}

/// The window's place on the desktop, where the system says it.
fn own_place<R: Runtime>(window: &WebviewWindow<R>) -> Option<Place> {
    if !crate::overlay::shell_places_windows() {
        return None;
    }
    let at = window.outer_position().ok()?;
    let monitor = window.current_monitor().ok().flatten()?;
    Some(Place { x: at.x, y: at.y, screen: Screen::of(&monitor) })
}

fn as_it_is<R: Runtime>(window: &WebviewWindow<R>) -> Option<Kept> {
    Some(Kept { size: own_size(window)?, place: own_place(window), fitted: None })
}

/// Size and place the new, hidden `window`. Nothing where no screen is known (the mock runtime): the
/// builder's size stands. On Wayland the system places the window and ignores the position; the
/// size still applies.
pub fn put<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>, main: Option<&WebviewWindow<R>>) {
    let over = main.filter(|m| m.is_visible().unwrap_or(false) && !m.is_minimized().unwrap_or(false)).and_then(|m| {
        let at = m.outer_position().ok()?;
        let size = m.outer_size().ok()?;
        Some(Rect { x: at.x, y: at.y, width: size.width, height: size.height })
    });
    let monitor = main.and_then(|m| m.current_monitor().ok().flatten()).or_else(|| window.primary_monitor().ok().flatten());
    let Some(home) = monitor.as_ref().map(Screen::of) else { return };
    let screens: Vec<Screen> = window.available_monitors().unwrap_or_default().iter().map(Screen::of).collect();
    let slot = app.try_state::<SettingsPlace>();
    let kept = slot.as_ref().and_then(|slot| read_kept::<Kept>(&slot.file)).filter(|kept| kept.size.sound());
    let (to, screen) = opening(kept, over, home, &screens);
    // Position first: a move to a screen of another scale makes the system resize the window to
    // that scale, and the size set after it is the one that stays. Windows takes the window for the
    // other screen's once most of it is there, which may only be with that size, and then resizes it
    // again: the second time, it is on its screen from the start.
    for _ in 0..if cfg!(windows) { 2 } else { 1 } {
        if let Err(e) = window.set_position(PhysicalPosition::new(to.x, to.y)) {
            tracing::warn!(error = %e, "settings window position failed");
        }
        if let Err(e) = window.set_size(size_request(to, screen.scale)) {
            tracing::warn!(error = %e, "settings window size failed");
        }
    }
    tracing::info!(x = to.x, y = to.y, width = to.width, height = to.height, scale = screen.scale, kept = kept.is_some(), "settings window place");
    if let Some(slot) = slot {
        *slot.watch.lock() = Watch::opened(kept, to, screen, crate::overlay::shell_places_windows(), MANAGED);
    }
}

/// Keep how the user left the window, if that is new.
pub fn keep<R: Runtime>(app: &AppHandle<R>) {
    let (Some(slot), Some(window)) = (app.try_state::<SettingsPlace>(), app.get_webview_window(SETTINGS_WINDOW)) else { return };
    if !window.is_visible().unwrap_or(false) || !slot.watch.lock().seen {
        return;
    }
    let Some(now) = as_it_is(&window) else { return };
    let mut watch = slot.watch.lock();
    let Some(kept) = watch.to_keep(now) else { return };
    match write_kept(&slot.file, &kept) {
        Ok(()) => watch.saved = Some(kept),
        Err(e) => tracing::warn!(error = %e, "the settings window's place was not kept"),
    }
}

/// The settings window's events that have to do with its size and place.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    if window.label() != SETTINGS_WINDOW {
        return;
    }
    let app = window.app_handle();
    match event {
        tauri::WindowEvent::Focused(true) => {
            if let (Some(slot), Some(window)) = (app.try_state::<SettingsPlace>(), app.get_webview_window(SETTINGS_WINDOW)) {
                let now = as_it_is(&window);
                slot.watch.lock().focused(now, MANAGED);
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

    const fn screen(x: i32, y: i32, width: u32, height: u32, scale: f64) -> Screen {
        Screen { work_area: Rect { x, y, width, height }, scale }
    }

    const HD: Screen = screen(0, 0, 1920, 1040, 1.0);
    /// A screen at 200 % on the right of [`HD`].
    const UHD: Screen = screen(1920, 0, 3840, 2080, 2.0);
    const MAIN: Rect = Rect { x: 320, y: 70, width: 1280, height: 900 };

    const fn kept(width: f64, height: f64, x: i32, y: i32, screen: Screen) -> Kept {
        Kept { size: Size { width, height }, place: Some(Place { x, y, screen }), fitted: None }
    }

    const fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect { x, y, width, height }
    }

    /// A user moved and resized the settings window; every opening put it back in the middle of the
    /// main window at 1120 × 660.
    #[test]
    fn regression_it_opens_where_and_as_large_as_the_user_left_it() {
        let left = kept(900.0, 560.0, 100, 420, HD);
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD]), (rect(100, 420, 900, 560), HD));
        // On the other screen, at its scale, while the main window is on this one.
        let left = kept(900.0, 560.0, 2400, 300, UHD);
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD, UHD]), (rect(2400, 300, 1800, 1120), UHD));
        // A part of it past the edge, as the user had it.
        let left = kept(900.0, 560.0, 1500, 700, HD);
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD]), (rect(1500, 700, 900, 560), HD));
    }

    #[test]
    fn it_opens_over_the_main_window_until_the_user_changed_it() {
        assert_eq!(opening(None, Some(MAIN), HD, &[HD]), (rect(400, 190, 1120, 660), HD));
    }

    /// The screen has another resolution or scale, or its taskbar moved: the whole window is inside
    /// the work area, and no smaller than it has to be.
    #[test]
    fn on_a_screen_that_changed_it_is_brought_inside() {
        let small = screen(0, 0, 1366, 728, 1.0);
        let left = kept(900.0, 560.0, 800, 400, HD);
        assert_eq!(opening(Some(left), Some(MAIN), small, &[small]), (rect(466, 168, 900, 560), small));
        let large = kept(1700.0, 1000.0, 100, 20, HD);
        assert_eq!(opening(Some(large), Some(MAIN), small, &[small]), (rect(0, 0, 1366, 728), small));
        // 100 % became 150 %: as large to the eye.
        let scaled = screen(0, 0, 1920, 1032, 1.5);
        assert_eq!(opening(Some(left), Some(MAIN), scaled, &[scaled]), (rect(570, 192, 1350, 840), scaled));
    }

    /// The window was on the right screen, a little of it on the left one, and the right one has
    /// another resolution now: it was put on the left one, the first that shows a part of it.
    #[test]
    fn regression_it_stays_on_the_screen_most_of_it_was_on() {
        let (right, smaller) = (screen(1920, 0, 1920, 1080, 1.0), screen(1920, 0, 1600, 900, 1.0));
        let left = kept(900.0, 560.0, 1700, 200, right);
        for screens in [[HD, smaller], [smaller, HD]] {
            assert_eq!(opening(Some(left), Some(MAIN), HD, &screens), (rect(1920, 200, 900, 560), smaller));
        }
        // Most of it on the left one, which has changed: there.
        let shorter = screen(0, 0, 1920, 1000, 1.0);
        let left = kept(900.0, 560.0, 1300, 200, HD);
        assert_eq!(opening(Some(left), Some(MAIN), smaller, &[smaller, shorter]), (rect(1020, 200, 900, 560), shorter));
    }

    /// A window as large as a big screen allows, opened smaller on a small one and moved there: the
    /// small size was kept for the user's, and it stayed small on the big screen.
    #[test]
    fn regression_a_size_the_screen_had_no_room_for_is_still_the_users_after_a_move() {
        let small = screen(0, 0, 1366, 728, 1.0);
        let large = kept(1200.0, 900.0, 40, 30, HD);
        let (to, on) = opening(Some(large), Some(MAIN), small, &[small]);
        assert_eq!((to, on), (rect(40, 0, 1200, 728), small));
        let mut watch = Watch::opened(Some(large), to, on, true, true);
        assert_eq!(watch.to_keep(kept(1200.0, 728.0, 40, 0, small)), None, "nothing changed");
        let moved = watch.to_keep(kept(1200.0, 728.0, 100, 0, small)).unwrap();
        assert_eq!(moved.size, large.size, "only moved");
        watch.saved = Some(moved);
        assert_eq!(watch.to_keep(kept(1200.0, 728.0, 100, 0, small)), None, "kept already");
        // As it was on the small screen, and as large as before on the big one.
        assert_eq!(opening(Some(moved), Some(MAIN), small, &[small]).0, rect(100, 0, 1200, 728));
        assert_eq!(opening(Some(moved), Some(MAIN), HD, &[HD]).0, rect(100, 0, 1200, 900));
        // The same for the size it opens with the first time.
        let laptop = screen(0, 0, 1024, 600, 1.0);
        let (to, on) = opening(None, None, laptop, &[laptop]);
        let moved = Watch::opened(None, to, on, true, true).to_keep(kept(976.0, 552.0, 0, 0, laptop)).unwrap();
        assert_eq!(moved.size, Size { width: 1120.0, height: 660.0 });
        assert_eq!(opening(Some(moved), None, laptop, &[laptop]).0, rect(0, 0, 976, 552));
        // Made smaller by the user on the small screen: that is the size.
        let resized = kept(800.0, 600.0, 40, 0, small);
        assert_eq!(Watch::opened(Some(large), rect(40, 0, 1200, 728), small, true, true).to_keep(resized), Some(resized));
    }

    /// The screen it was on was unplugged: over the main window, at the size the user gave it.
    #[test]
    fn without_its_screen_it_opens_over_the_main_window() {
        let left = kept(900.0, 560.0, 2400, 300, UHD);
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD]), (rect(510, 240, 900, 560), HD));
        // Nor where nobody can take hold of it, whatever the file says.
        for (x, y) in [(-32_000, -32_000), (1900, 100), (100, 1035), (i32::MAX, i32::MAX)] {
            let lost = kept(900.0, 560.0, x, y, HD);
            assert_eq!(opening(Some(lost), Some(MAIN), HD, &[HD]).0, rect(510, 240, 900, 560), "{x}, {y}");
        }
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[]).0, rect(510, 240, 900, 560), "no screen is listed");
    }

    /// Wayland says no place: the size alone comes back.
    #[test]
    fn the_size_alone_is_kept_where_the_system_places_the_windows() {
        let left = Kept { size: Size { width: 900.0, height: 560.0 }, place: None, fitted: None };
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD]).0, rect(510, 240, 900, 560));
        let asked = Kept { size: Size { width: 1120.0, height: 660.0 }, place: None, fitted: None };
        let watch = Watch { asked: Some(asked), ..Watch::default() };
        assert_eq!(watch.to_keep(asked), None);
        assert_eq!(watch.to_keep(left), Some(left));
    }

    #[test]
    fn a_size_under_the_least_one_is_not_opened() {
        let left = kept(300.0, 200.0, 100, 100, HD);
        assert_eq!(opening(Some(left), Some(MAIN), HD, &[HD]).0, rect(100, 100, 760, 480));
    }

    /// Opening the window is not a change of the user's, nor is what the window manager made of it.
    #[test]
    fn only_a_change_of_the_users_is_kept() {
        let asked = kept(1120.0, 660.0, 400, 190, HD);
        let mut watch = Watch { asked: Some(asked), ..Watch::default() };
        assert_eq!(watch.to_keep(asked), None, "nothing changed");
        assert_eq!(watch.to_keep(kept(1121.0, 660.4, 401, 190, HD)), None, "rounded");
        watch.first = Some(kept(1130.0, 690.0, 405, 220, HD));
        assert_eq!(watch.to_keep(kept(1130.0, 690.0, 405, 220, HD)), None, "as the window manager made it");
        // Moved only: the size is the one asked for, so that the frame does not grow with every opening.
        assert_eq!(watch.to_keep(kept(1130.0, 690.0, 60, 40, HD)), Some(kept(1120.0, 660.0, 60, 40, HD)));
        // Resized only.
        assert_eq!(watch.to_keep(kept(900.0, 560.0, 405, 220, HD)), Some(kept(900.0, 560.0, 400, 190, HD)));
        assert_eq!(Watch::default().to_keep(asked), None, "no screen was known when it opened");
    }

    /// CI's Windows of 2026-12-25: moved and closed, the settings opened where they had been before. The
    /// only word of the focus had come before the window was put in its place, and it was waited for.
    #[test]
    fn regression_windows_says_where_the_window_is_from_the_start() {
        let mut watch = Watch::default();
        watch.focused(None, false);
        watch = Watch::opened(None, rect(32, 34, 976, 660), HD, true, false);
        assert!(watch.seen, "nothing more is waited for");
        let moved = kept(976.0, 660.0, 62, 54, HD);
        let left = watch.to_keep(moved).unwrap();
        assert_eq!(left.place, moved.place);
        watch.saved = Some(left);
        // Away to another window and back: where it is now is still the user's place.
        watch.focused(Some(moved), false);
        assert_eq!(watch.to_keep(moved), None);
        // A window manager's say: what it made of the window by the first focus is not the user's.
        let mut watch = Watch::opened(None, rect(32, 34, 976, 660), HD, true, true);
        assert!(!watch.seen);
        watch.focused(Some(moved), true);
        assert!(watch.seen && watch.to_keep(moved).is_none());
    }

    /// Written once per change, and once more when the user puts it back where it opened.
    #[test]
    fn it_is_written_again_only_after_another_change() {
        let asked = kept(1120.0, 660.0, 400, 190, HD);
        let moved = kept(1120.0, 660.0, 60, 40, HD);
        let mut watch = Watch { asked: Some(asked), ..Watch::default() };
        watch.saved = watch.to_keep(moved);
        assert_eq!(watch.saved, Some(moved));
        assert_eq!(watch.to_keep(moved), None);
        assert_eq!(watch.to_keep(asked), Some(asked));
    }

    /// The file holds what was written, and a file that is no such thing is taken for none.
    #[test]
    fn the_file_holds_the_size_and_the_place() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("new").join(FILE);
        assert_eq!(read_kept::<Kept>(&file), None);
        let left = kept(900.5, 560.0, -1200, 40, screen(-1920, 0, 1920, 1040, 1.1));
        write_kept(&file, &left).unwrap();
        let back = read_kept::<Kept>(&file).unwrap();
        assert_eq!(back.size, left.size);
        assert!(back.place.unwrap().near(&left.place.unwrap()) && back.place.unwrap().screen.is(&left.place.unwrap().screen));
        let size_alone = Kept { place: None, ..left };
        write_kept(&file, &size_alone).unwrap();
        assert_eq!(read_kept::<Kept>(&file), Some(size_alone));
        for text in ["", "{}", "[]", r#"{"width":900}"#, r#"{"width":900,"height":560,"place":{"x":1}}"#] {
            std::fs::write(&file, text).unwrap();
            assert_eq!(read_kept::<Kept>(&file), None, "{text}");
        }
    }
}

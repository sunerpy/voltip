//! 设置 in a window of its own (docs/frontend.md §4). User request 2026-12-02: 「让设置框可以拖拽移动，
//! 不能再与主窗口一起移动。」 Settings were a dialog in the main window: its header dragged the main
//! window along (the report of 2026-11-19), and in a window of 1152 × 720, its size then, the dialog had
//! about 24 px to move in. On Windows and Linux they now open in a frameless window that drags by
//! the page's drag regions (its title row and header), while the main window stays where it is and
//! stays usable. On Windows the main window owns it: it stays above the main window and goes with it
//! when that is minimised, but moves on its own; on Linux it is transient for the main window. On
//! macOS 设置 stays the dialog this round, as the pill's drag does (docs/dictation.md §38).
//!
//! While the main window is up, one hidden WebView can load the app ahead of time. It waits at
//! `settings_window_start` before mounting React, subscribing or requesting any user data. A click
//! supplies the first route, even if it beats the page to the rendezvous. Closing still destroys
//! the window and any drafts. Placement and the fallback clock both belong to the actual request.
//! The window opens where the user last left it, or over the main window until they have moved or
//! resized it (`settings_place.rs`). It is shown once its page has painted its state
//! (`settings_window_ready`). After [`SHOW_AFTER`] a direct open shows its window anyway. A
//! prepared document could still be waiting for its first route, so it falls back to the dialog
//! instead of exposing an empty window. The page says it is ready
//! only once it listens for [`SECTION_EVENT`]. Asked again while it is open, it is brought forward
//! and told to show the group asked for ([`SECTION_EVENT`]). Asked while its page has not painted,
//! it stays hidden (unless the fallback has shown it) and the group is kept: `settings_window_ready`
//! answers it. One open at a time makes a window ([`SettingsWindowSlot`]). When the window goes, the
//! shell drops the level meters its page started and ends a chord recording it started
//! (`window_gone` in lib.rs).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter as _, Manager as _, PhysicalSize, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::watch;

use crate::pill_drag::{Rect, clamp_origin};

/// The window's label.
pub const SETTINGS_WINDOW: &str = "settings";
/// Sent to an open settings window for another group (`apps/desktop/src/app/settings-window.ts`).
pub const SECTION_EVENT: &str = "voltip://settings-section";
/// The settings' pages (`SETTINGS_SECTION_IDS` in packages/shared/src/settings-catalog.ts): the
/// groups, then 关于与更新.
pub const SECTIONS: [&str; 6] = ["speak", "ai", "general", "data", "connect", "about"];
/// The longest place in the settings taken from the page: a group, a page inside it and the setting
/// to show (`connect/service?focus=service.port`).
const PLACE_MAX: usize = 96;
/// Its size in logical pixels: the dialog's (SettingsDialog.tsx, at most 1120 × 660).
pub const SIZE: (f64, f64) = (1120.0, 660.0);
/// The smallest it can be made: the 200 px groups beside a form that still reads.
pub const MIN_SIZE: (f64, f64) = (760.0, 480.0);
/// The room it leaves to the edges of a screen smaller than it, in logical pixels (the dialog's).
const MARGIN: f64 = 24.0;
/// How long a new window waits for its page to say it has painted before it shows anyway.
pub const SHOW_AFTER: Duration = Duration::from_secs(2);
/// Let the main window draw or settle after it changes visibility.
const PREPARE_AFTER: Duration = Duration::from_millis(600);
/// The longest title taken from the page.
const TITLE_MAX: usize = 80;
/// The longest path of the main window a settings window hands over.
const PATH_MAX: usize = 256;

/// Whether 设置 opens in a window of its own here: Windows and Linux.
pub fn supported() -> bool {
    cfg!(any(target_os = "windows", target_os = "linux"))
}

/// Whether `place` is one of the settings': a group of [`SECTIONS`], with a page inside it and the
/// setting to show if any, at most [`PLACE_MAX`] bytes, in the characters such a place is made of.
pub fn is_place(place: &str) -> bool {
    let group = place.split(['/', '?']).next().unwrap_or_default();
    SECTIONS.contains(&group)
        && place.len() <= PLACE_MAX
        && place.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-' | b'.' | b'/' | b'?' | b'='))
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

pub(crate) fn pixels(logical: f64, scale: f64, room: u32, margin: f64) -> u32 {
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
    place_in(SIZE, MARGIN, over, work_area, scale)
}

/// [`placement`] for a window of `size` that leaves `margin` to the edges, both in logical pixels.
pub(crate) fn place_in(size: (f64, f64), margin: f64, over: Option<Rect>, work_area: Rect, scale: f64) -> Rect {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let size = (pixels(size.0, scale, work_area.width, margin), pixels(size.1, scale, work_area.height, margin));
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

/// The size to ask for: in physical pixels on Windows, where the move to the screen comes first and
/// the window then has that screen's scale; in that screen's logical pixels on Linux, where tao
/// turns a physical size into logical pixels with the window's own scale, which a hidden window
/// took from the first screen (review of 2026-12-03: too small or too large on a Wayland session
/// whose screens have different scales).
pub fn size_request(to: Rect, scale: f64) -> tauri::Size {
    if cfg!(target_os = "linux") && scale.is_finite() && scale > 0.0 {
        tauri::LogicalSize::new(f64::from(to.width) / scale, f64::from(to.height) / scale).into()
    } else {
        PhysicalSize::new(to.width, to.height).into()
    }
}

/// What opening the settings asks of the app: the Tauri app in production ([`AppHost`]), a fake in
/// the tests, so that the order of finding, making, asking and showing is tested without a screen.
pub trait Host {
    /// A window handle.
    type Window: Clone + Send + 'static;
    /// The settings window, when one is open.
    fn find(&self) -> Option<Self::Window>;
    /// Load the document without showing or focusing the window.
    fn make(&self, route: &str, title: &str) -> Result<Self::Window, String>;
    /// Take the main window's current screen and the user's last placement at the time of the click.
    fn place(&self, window: &Self::Window, title: &str);
    /// Tell the window's page to show `section` ([`SECTION_EVENT`]).
    fn ask(&self, window: &Self::Window, section: &str) -> Result<(), String>;
    /// Bring the window up and give it the keyboard.
    fn reveal(&self, window: &Self::Window);
    /// Whether the window is on screen; true when that cannot be told (a window that is gone).
    fn visible(&self, window: &Self::Window) -> bool;
}

/// What the shell keeps about the settings window between calls (managed state).
#[derive(Default)]
pub struct SettingsWindowSlot {
    /// Held by [`open_with`] from looking for the window to the end of making it: a second open waits
    /// and finds the window the first one made (review of 2026-12-03: a double click on 设置 made
    /// two, or had the second build refused and the page fall back to the dialog). Preparation
    /// shares this lock. Never take it on the main thread, which the build waits for.
    opening: parking_lot::Mutex<()>,
    state: parking_lot::Mutex<PageState>,
    /// Ready and Destroyed are both delivered on the event loop. Only workers wait for them.
    changed: parking_lot::Condvar,
    scheduled: AtomicBool,
}

#[derive(Default)]
struct PageState {
    /// First user request, excluding any work done in advance. Take it only on its first ready.
    requested: Option<Instant>,
    /// Only for a document loaded ahead of time. A watch keeps the first route even if its
    /// script is still loading. Dropping it on destruction releases outstanding readers.
    start: Option<watch::Sender<Option<String>>>,
    /// The window's page has painted its state (`settings_window_ready`).
    ready: bool,
    /// A queued destroy still leaves a window under its label until Destroyed is delivered.
    closing: bool,
    /// The main page has fallen back to its dialog. Do not replace the failed document
    /// before the calling worker can observe the failure, or keep an unused one in memory.
    failed: bool,
    /// The group asked for while the page had not painted: handed to it when it has.
    pending: Option<String>,
    /// How many settings windows were made: the fallback of one is not the next one's.
    made: u64,
    /// The fallback showed the window before its page said it had painted.
    shown: bool,
}

/// What [`open_with`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Opened<W> {
    /// It made a window, hidden until its page says it has painted.
    Made {
        /// The new window.
        window: W,
        /// Its number among the settings windows made, for its fallback ([`fallback_with`]).
        made: u64,
    },
    /// This click used the window prepared in advance. Wait for its first paint.
    Prepared {
        /// The previously idle window.
        window: W,
        /// Its number, kept from preparation through first paint.
        made: u64,
    },
    /// The window was open already.
    Found,
}

/// Called on a worker. A real open always wins over speculative work.
fn prepare_with<H: Host>(host: &H, slot: &SettingsWindowSlot) -> Result<(), String> {
    let Some(_opening) = slot.opening.try_lock() else { return Ok(()) };
    if host.find().is_some() {
        return Ok(());
    }
    let made = {
        let mut state = slot.state.lock();
        if state.closing || state.failed {
            return Ok(());
        }
        *state = PageState { made: state.made + 1, start: Some(watch::channel(None).0), ..PageState::default() };
        state.made
    };
    let build = Instant::now();
    if let Err(error) = host.make(&format!("index.html#/settings-start/{made}"), "") {
        closed(slot);
        return Err(error);
    }
    tracing::info!(window = made, build_ms = build.elapsed().as_millis(), "settings window prepared");
    Ok(())
}

/// One document can only collect its own first request. No lock is held during the wait.
pub(crate) async fn start(slot: &SettingsWindowSlot, ticket: u64) -> Result<String, &'static str> {
    let mut route = {
        let state = slot.state.lock();
        if state.made != ticket {
            return Err("settings_window_stale");
        }
        state.start.as_ref().ok_or("settings_window_inactive")?.subscribe()
    };
    let place = route.wait_for(Option::is_some).await.map_err(|_| "settings_window_closed")?;
    place.clone().ok_or("settings_window_closed")
}

/// Open the settings on `section`: bring the open window forward on it, or make one. A window whose
/// page has not painted yet is not shown early; its page is handed the group when it has
/// ([`ready_with`]).
pub fn open_with<H: Host>(host: &H, slot: &SettingsWindowSlot, section: &str, title: &str) -> Result<Opened<H::Window>, String> {
    let requested = Instant::now();
    let _opening = slot.opening.lock();
    // destroy() only queues the close. Do not hand the next click to the outgoing window
    // or try to reuse its label while the previous page's cleanup is still running.
    {
        let mut state = slot.state.lock();
        if slot.changed.wait_while_for(&mut state, |s| s.closing, SHOW_AFTER).timed_out() {
            return Err("settings_window_closing".into());
        }
    }
    if let Some(window) = host.find() {
        let (painted, shown, prepared) = {
            let mut state = slot.state.lock();
            let prepared = if state.requested.is_none() { state.start.clone() } else { None };
            if prepared.is_some() {
                state.requested = Some(requested);
            } else if !state.ready {
                state.pending = Some(section.to_owned());
            }
            (state.ready, state.shown, prepared.map(|start| (state.made, start)))
        };
        if let Some((made, start)) = prepared {
            host.place(&window, title);
            start.send_replace(Some(section.to_owned()));
            tracing::info!(window = made, prewarmed = true, "settings window opened");
            return Ok(Opened::Prepared { window, made });
        }
        if painted {
            host.ask(&window, section)?;
            host.reveal(&window);
        } else if shown {
            // The fallback showed it and its page has not said it painted (it broke, or its call
            // failed): it still comes forward. The group stays kept for a page that paints late.
            let _ = host.ask(&window, section);
            host.reveal(&window);
        }
        return Ok(Opened::Found);
    }
    let made = {
        let mut state = slot.state.lock();
        *state = PageState { made: state.made + 1, requested: Some(requested), ..PageState::default() };
        state.made
    };
    let build = Instant::now();
    let window = host.make(&route_for(section), title)?;
    host.place(&window, title);
    tracing::info!(window = made, prewarmed = false, build_ms = build.elapsed().as_millis(), "settings window opened");
    Ok(Opened::Made { window, made })
}

/// The settings page has painted its state: its window shows. The group asked for while it had not
/// painted, for the page to show.
pub fn ready_with<H: Host>(host: &H, slot: &SettingsWindowSlot) -> Option<String> {
    let ready = Instant::now();
    let (pending, start, made, fallback, prewarmed) = {
        let mut state = slot.state.lock();
        if state.closing {
            return None;
        }
        let start = state.requested.take()?;
        state.ready = true;
        slot.changed.notify_all();
        (state.pending.take(), start, state.made, state.shown, state.start.take().is_some())
    };
    if let Some(window) = host.find() {
        host.reveal(&window);
        tracing::info!(
            window = made,
            ready_ms = ready.duration_since(start).as_millis(),
            reveal_ms = ready.elapsed().as_millis(),
            fallback,
            prewarmed,
            "settings window ready"
        );
    }
    pending
}

/// [`SHOW_AFTER`] after window number `made` was made: show that window if its page has not said it
/// painted. A later window is not this one's to show. Whether it showed it.
pub fn fallback_with<H: Host>(host: &H, slot: &SettingsWindowSlot, window: &H::Window, made: u64) -> bool {
    let due = {
        let state = slot.state.lock();
        state.made == made && state.start.is_none() && state.requested.is_some() && !state.shown && !state.closing
    };
    if due && !host.visible(window) {
        host.reveal(window);
        let mut state = slot.state.lock();
        if state.made == made {
            state.shown = true;
        }
        return true;
    }
    false
}

/// A prepared page has no content before its first query returns. If startup fails or stalls,
/// let the original open command request the main window's dialog. Reject a late ready as well.
fn painted(slot: &SettingsWindowSlot, made: u64, limit: Duration, discard: impl FnOnce()) -> bool {
    let mut state = slot.state.lock();
    slot.changed.wait_while_for(&mut state, |s| s.made == made && s.requested.is_some() && !s.closing, limit);
    if state.made != made || state.ready {
        return true;
    }
    if state.requested.is_some() && !state.closing {
        state.closing = true;
        state.failed = true;
        state.requested = None;
        state.start = None;
        drop(state);
        discard();
    }
    false
}

/// Mark the document as outgoing before asking the event loop to destroy it. A failure to
/// queue the destroy leaves a usable, idle document behind. Never discard an actual request.
fn discard_idle(slot: &SettingsWindowSlot, destroy: impl FnOnce() -> bool) {
    let mut state = slot.state.lock();
    if state.closing || state.start.is_none() || state.requested.is_some() {
        return;
    }
    state.closing = true;
    drop(state);
    if !destroy() {
        slot.state.lock().closing = false;
        slot.changed.notify_all();
    }
}

/// The user or the page has asked to close this window.
pub(crate) fn closing(slot: &SettingsWindowSlot) {
    slot.state.lock().closing = true;
    slot.changed.notify_all();
}

/// The settings window is gone. Keep its paint result until the next build, so a user who
/// immediately closes a working window does not also get the dialog.
pub fn closed(slot: &SettingsWindowSlot) -> bool {
    let mut state = slot.state.lock();
    let used = state.ready || state.shown;
    let failed = state.failed || (state.start.is_some() && state.requested.is_some());
    *state = PageState { made: state.made, ready: state.ready, failed, ..PageState::default() };
    slot.changed.notify_all();
    used
}

/// The Tauri app as [`Host`].
struct AppHost<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    owned: bool,
}

fn main_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(crate::MAIN_WINDOW).is_some_and(|main| main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(true))
}

impl<R: Runtime> Host for AppHost<'_, R> {
    type Window = WebviewWindow<R>;

    fn find(&self) -> Option<WebviewWindow<R>> {
        self.app.get_webview_window(SETTINGS_WINDOW)
    }

    fn make(&self, route: &str, title: &str) -> Result<WebviewWindow<R>, String> {
        let main = self.app.get_webview_window(crate::MAIN_WINDOW);
        let make = || {
            WebviewWindowBuilder::new(self.app, SETTINGS_WINDOW, WebviewUrl::App(route.into()))
                .title(if title.is_empty() { String::new() } else { title_of(title) })
                .inner_size(SIZE.0, SIZE.1)
                .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
                .decorations(false)
                .shadow(true)
                .resizable(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                // The system's title follows the page's, which follows the UI language.
                .on_document_title_changed(|window, title| {
                    // index.html initially says "Voltip", also the main window's title.
                    if title == "Voltip" {
                        return;
                    }
                    if let Err(e) = window.set_title(&title_of(&title)) {
                        tracing::debug!(error = %e, "settings window title not set");
                    }
                })
        };
        let builder = match main.as_ref().filter(|_| self.owned) {
            Some(main) => make().parent(main).unwrap_or_else(|e| {
                tracing::warn!(error = %e, "settings window: the main window cannot own it");
                make()
            }),
            None => make(),
        };
        builder.build().map_err(|e| format!("settings_window_open: {e}"))
    }

    fn place(&self, window: &WebviewWindow<R>, title: &str) {
        let _ = window.set_title(&title_of(title));
        let main = self.app.get_webview_window(crate::MAIN_WINDOW);
        crate::settings_place::put(self.app, window, main.as_ref());
    }

    fn ask(&self, window: &WebviewWindow<R>, section: &str) -> Result<(), String> {
        window.emit_to(SETTINGS_WINDOW, SECTION_EVENT, json!({ "section": section })).map_err(|e| e.to_string())
    }

    fn reveal(&self, window: &WebviewWindow<R>) {
        // The user can put the main window away while the document is loading, before
        // the deferred visibility check runs. Neither ready nor the fallback may take
        // the focus back then. Leave an already visible, independent window alone.
        if can_prepare(self.app) && !main_visible(self.app) {
            if !self.visible(window) {
                tracing::info!("settings open cancelled while the main window is in the background");
                if let Some(slot) = self.app.try_state::<SettingsWindowSlot>() {
                    closing(&slot);
                    if window.destroy().is_err() {
                        slot.state.lock().closing = false;
                        slot.changed.notify_all();
                    }
                }
            }
            return;
        }
        reveal(window);
    }

    fn visible(&self, window: &WebviewWindow<R>) -> bool {
        window.is_visible().unwrap_or(true)
    }
}

/// Never prepare windows on the mock runtime or where the app uses only the dialog.
fn can_prepare<R: Runtime>(app: &AppHandle<R>) -> bool {
    supported() && app.try_state::<crate::ShellOptions>().is_some_and(|options| options.owns_windows)
}

/// On GTK, minimising an already unfocused window produces neither focus nor resize events.
/// Watch both edges of ICONIFIED on the main thread. Windows delivers WM_SIZE as Resized.
#[cfg(target_os = "linux")]
pub(crate) fn watch_minimise<R: Runtime>(app: &AppHandle<R>) {
    use gtk::prelude::WidgetExt as _;
    if can_prepare(app)
        && let Some(main) = app.get_webview_window(crate::MAIN_WINDOW)
        && let Ok(window) = main.gtk_window()
    {
        let app = app.clone();
        window.connect_window_state_event(move |_, event| {
            if event.changed_mask().contains(gtk::gdk::WindowState::ICONIFIED) {
                schedule(&app);
            }
            gtk::glib::Propagation::Proceed
        });
    }
}

/// Recheck visibility after the focus/close events have settled. No work on a hidden start,
/// no timer running continuously, and no attempt to keep an edited page alive.
pub(crate) fn schedule<R: Runtime>(app: &AppHandle<R>) {
    let Some(slot) = app.try_state::<SettingsWindowSlot>() else { return };
    if !can_prepare(app) || slot.scheduled.swap(true, Ordering::Relaxed) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PREPARE_AFTER).await;
        if let Some(slot) = app.try_state::<SettingsWindowSlot>() {
            slot.scheduled.store(false, Ordering::Relaxed);
            refresh(&app);
        }
    });
}

/// A close also calls this directly, so even a quick reopen can use the next document.
pub(crate) fn refresh<R: Runtime>(app: &AppHandle<R>) {
    if !can_prepare(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(slot) = app.try_state::<SettingsWindowSlot>() else { return };
        let host = AppHost { app: &app, owned: true };
        if main_visible(&app) {
            if let Err(e) = prepare_with(&host, &slot) {
                tracing::warn!(error = %e, "settings window preparation failed; will open on demand");
            }
        } else {
            let _opening = slot.opening.lock();
            if let Some(window) = host.find() {
                discard_idle(&slot, || window.destroy().is_ok());
            }
        }
    });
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
    if !is_place(section) {
        return Err(format!("settings_window_open: no such group: {section:?}"));
    }
    let Some(slot) = app.try_state::<SettingsWindowSlot>() else {
        return Err("settings_window_open: the shell is still starting".into());
    };
    let host = AppHost { app, owned };
    let opened = open_with(&host, &slot, section, title)?;
    if let Opened::Prepared { window, made } = opened {
        let ready = painted(&slot, made, SHOW_AFTER, || {
            let _ = window.destroy();
        });
        if !ready {
            tracing::warn!(window = made, "prepared settings page unavailable; using the dialog");
        }
        return Ok(ready);
    }
    if let Opened::Made { window, made } = opened {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SHOW_AFTER).await;
            let Some(slot) = app.try_state::<SettingsWindowSlot>() else { return };
            if fallback_with(&AppHost { app: &app, owned: false }, &slot, &window, made) {
                tracing::warn!("the settings page did not say it had painted; showing its window");
            }
        });
    }
    Ok(true)
}

/// The settings page has painted its state: its window shows. The group asked for meanwhile, if any.
pub fn ready<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let slot = app.try_state::<SettingsWindowSlot>()?;
    ready_with(&AppHost { app, owned: false }, &slot)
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
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    const HD: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };

    /// The groups are the page's, each a route of its own.
    #[test]
    fn every_group_has_its_route() {
        assert_eq!(route_for("speak"), "index.html#/settings-window/speak");
        assert_eq!(route_for("connect/service?focus=service.port"), "index.html#/settings-window/connect/service?focus=service.port");
        assert!(SECTIONS.contains(&"general") && SECTIONS.contains(&"about"));
        assert!(!SECTIONS.contains(&"engines"), "a former group is not one");
    }

    /// A place is a group, with a page inside it and the setting to show when there are any; the
    /// page maps the names of former groups before it asks, so the shell refuses those too.
    #[test]
    fn only_a_place_in_the_settings_is_opened() {
        for place in SECTIONS.into_iter().chain(["connect/service", "speak?focus=echo", "connect?focus=proxy.mode"]) {
            assert!(is_place(place), "{place:?}");
        }
        let long = format!("general?focus={}", "x".repeat(PLACE_MAX));
        for place in [
            "",
            "engines",
            "hotkey",
            "recording",
            "network/service",
            "service",
            "/general",
            "connect/../x y",
            "general#x",
            "general?focus=<b>",
            "general?focus=a&b=c",
            &long,
        ] {
            assert!(!is_place(place), "{place:?}");
        }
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

    /// On Linux the size goes in the screen's logical pixels; elsewhere in physical ones.
    #[test]
    fn the_size_is_asked_in_the_units_the_platform_keeps() {
        let to = Rect { x: 0, y: 0, width: 2240, height: 1320 };
        let asked = size_request(to, 2.0);
        if cfg!(target_os = "linux") {
            assert_eq!(asked, tauri::LogicalSize::new(1120.0, 660.0).into());
        } else {
            assert_eq!(asked, PhysicalSize::new(2240_u32, 1320_u32).into());
        }
        assert_eq!(size_request(to, f64::NAN), PhysicalSize::new(2240_u32, 1320_u32).into(), "an unknown scale");
    }

    /// The pages are the catalogue's: `SETTINGS_SECTION_IDS` there, in its order. A group added
    /// there and not here would be refused, and 设置 would be the dialog for the rest of the run
    /// (review of 2026-12-03).
    #[test]
    fn the_groups_are_the_pages() {
        let catalog = include_str!("../../../../packages/shared/src/settings-catalog.ts");
        let start = catalog.find("export const SETTINGS_SECTION_IDS").expect("the catalogue lists SETTINGS_SECTION_IDS");
        let list = &catalog[start..];
        let list = &list[..list.find("]").expect("the list closes")];
        let groups: Vec<&str> = list.split('"').skip(1).step_by(2).collect();
        assert_eq!(groups, SECTIONS);
    }

    /// A fake app with at most one settings window. Making one takes `make_time`, as WebView2 does,
    /// and the window counts as open only once it is made, as Tauri registers it after the build.
    struct FakeHost {
        window: parking_lot::Mutex<Option<u32>>,
        routes: parking_lot::Mutex<Vec<String>>,
        made: std::sync::atomic::AtomicU32,
        make_time: Duration,
        asked: parking_lot::Mutex<Vec<(u32, String)>>,
        placed: parking_lot::Mutex<Vec<u32>>,
        revealed: parking_lot::Mutex<Vec<u32>>,
    }

    impl FakeHost {
        fn new(make_time: Duration) -> Self {
            Self {
                window: parking_lot::Mutex::new(None),
                routes: parking_lot::Mutex::new(Vec::new()),
                made: std::sync::atomic::AtomicU32::new(0),
                make_time,
                asked: parking_lot::Mutex::new(Vec::new()),
                placed: parking_lot::Mutex::new(Vec::new()),
                revealed: parking_lot::Mutex::new(Vec::new()),
            }
        }

        fn makes(&self) -> u32 {
            self.made.load(std::sync::atomic::Ordering::SeqCst)
        }

        /// The window closes (its ×), as the shell hears it.
        fn close(&self, slot: &SettingsWindowSlot) {
            *self.window.lock() = None;
            closed(slot);
        }
    }

    impl Host for FakeHost {
        type Window = u32;

        fn find(&self) -> Option<u32> {
            *self.window.lock()
        }

        fn make(&self, route: &str, _title: &str) -> Result<u32, String> {
            self.routes.lock().push(route.to_owned());
            let id = self.made.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            // The build itself: the fake's own pause, the time the real one takes.
            std::thread::sleep(self.make_time);
            *self.window.lock() = Some(id);
            Ok(id)
        }

        fn place(&self, window: &u32, _title: &str) {
            self.placed.lock().push(*window);
        }

        fn ask(&self, window: &u32, section: &str) -> Result<(), String> {
            self.asked.lock().push((*window, section.to_owned()));
            Ok(())
        }

        fn reveal(&self, window: &u32) {
            self.revealed.lock().push(*window);
        }

        fn visible(&self, window: &u32) -> bool {
            self.revealed.lock().contains(window)
        }
    }

    /// 2026-12-26, Windows: 311–458 ms between opening the settings and the interface check.
    /// That interval missed both WebView creation and the wait until the page was ready.
    #[test]
    fn regression_settings_timing_belongs_to_the_first_open_until_ready_or_close() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        open_with(&host, &slot, "general", "t").unwrap();
        let first = slot.state.lock().requested.expect("first request");
        open_with(&host, &slot, "speak", "t").unwrap();
        assert_eq!(slot.state.lock().requested, Some(first));
        assert_eq!(ready_with(&host, &slot).as_deref(), Some("speak"));
        assert!(slot.state.lock().requested.is_none());
        host.close(&slot);
        open_with(&host, &slot, "general", "t").unwrap();
        assert!(slot.state.lock().requested.is_some());
        host.close(&slot);
        assert!(slot.state.lock().requested.is_none());
    }

    // 2026-12-28, Windows: three clicks took 661–677 ms to ready, including 149–152 ms
    // making a new window each time. A window made ahead of the click must remain hidden.
    #[test]
    fn regression_an_unrequested_settings_window_never_shows_or_uses_the_fallback() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        let window = host.make("general", "").unwrap();
        assert!(!fallback_with(&host, &slot, &window, 0));
        assert_eq!(ready_with(&host, &slot), None);
        assert!(host.revealed.lock().is_empty());
        assert!(!slot.state.lock().ready);
    }

    /// Windows 2026-12-28: even the second and third requests made a WebView. Pay that cost
    /// before each click, without starting the clock, picking a page or taking the focus.
    #[tokio::test]
    async fn regression_preparation_removes_window_creation_from_the_click_and_preserves_the_last_request() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        for made in 1..=3 {
            prepare_with(&host, &slot).unwrap();
            prepare_with(&host, &slot).unwrap();
            assert_eq!(u64::from(host.makes()), made);
            assert_eq!(host.routes.lock().last(), Some(&format!("index.html#/settings-start/{made}")));
            assert!(slot.state.lock().requested.is_none());
            assert!(!fallback_with(&host, &slot, &host.makes(), made));
            assert_eq!(ready_with(&host, &slot), None);
            let previous = usize::try_from(made - 1).unwrap();
            assert_eq!(host.placed.lock().len(), previous);
            assert_eq!(host.revealed.lock().len(), 2 * previous);

            let mut waiting = std::pin::pin!(start(&slot, made));
            // Exercise both arrival orders without sleeping or depending on another task.
            if made % 2 == 1 {
                assert!(waiting.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())).is_pending());
            }
            let first = "connect/service?focus=service_port";
            let id = host.makes();
            assert_eq!(open_with(&host, &slot, first, "t"), Ok(Opened::Prepared { window: id, made }));
            assert_eq!(host.makes(), id);
            assert_eq!(host.placed.lock().last(), Some(&id));
            assert!(!host.visible(&id));
            assert_eq!(open_with(&host, &slot, "speak", "t"), Ok(Opened::Found));
            assert_eq!(tokio::time::timeout(Duration::from_secs(1), waiting).await.unwrap().as_deref(), Ok(first));
            assert_eq!(ready_with(&host, &slot).as_deref(), Some("speak"));
            assert!(host.visible(&id));
            assert!(painted(&slot, made, Duration::ZERO, || panic!("discarded a painted document")));
            assert!(!fallback_with(&host, &slot, &id, made));
            assert_eq!(open_with(&host, &slot, "ai", "t"), Ok(Opened::Found));
            assert_eq!(host.asked.lock().last(), Some(&(id, String::from("ai"))));
            host.close(&slot);
        }
    }

    #[tokio::test]
    async fn a_discarded_document_cannot_receive_the_next_windows_first_route() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        prepare_with(&host, &slot).unwrap();
        let mut first = std::pin::pin!(start(&slot, 1));
        assert!(first.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())).is_pending());
        host.close(&slot);
        prepare_with(&host, &slot).unwrap();
        assert_eq!(tokio::time::timeout(Duration::from_secs(1), first).await.unwrap(), Err("settings_window_closed"));
        assert_eq!(start(&slot, 1).await, Err("settings_window_stale"));
        assert_eq!(open_with(&host, &slot, "about", "t"), Ok(Opened::Prepared { window: 2, made: 2 }));
        assert!(!fallback_with(&host, &slot, &1, 1));
        // Until the startup query returns there is no page to show, even on timeout.
        assert!(!fallback_with(&host, &slot, &2, 2));
        assert_eq!(start(&slot, 2).await.as_deref(), Ok("about"));
        assert_eq!(ready_with(&host, &slot), None);
        assert_eq!(start(&slot, 2).await, Err("settings_window_inactive"));
    }

    /// With the 2026-12-28 prepared route, the script waits before mounting the page. A stalled
    /// settings_window_start must send the caller to the dialog, never reveal a blank document.
    #[test]
    fn regression_a_stalled_startup_query_never_shows_an_empty_window() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        prepare_with(&host, &slot).unwrap();
        assert_eq!(open_with(&host, &slot, "about", "t"), Ok(Opened::Prepared { window: 1, made: 1 }));
        assert!(!fallback_with(&host, &slot, &1, 1));
        discard_idle(&slot, || panic!("this window has already been requested"));
        assert!(!painted(&slot, 1, Duration::ZERO, || {
            assert!(slot.state.lock().closing);
            assert_eq!(ready_with(&host, &slot), None, "the document finally returned");
            host.close(&slot);
        }));
        assert_eq!(host.find(), None);
        assert!(host.revealed.lock().is_empty());
    }

    /// 2026-12-28: destroy() returns while the label can still be found. Simulate the gap
    /// between a tray hide and Destroyed: the next click must reach a fresh document.
    #[test]
    fn regression_a_click_during_idle_teardown_opens_a_fresh_window() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        prepare_with(&host, &slot).unwrap();
        discard_idle(&slot, || false);
        assert!(!slot.state.lock().closing, "failed to enqueue the close");
        discard_idle(&slot, || true);
        assert!(slot.state.lock().closing);
        std::thread::scope(|scope| {
            let next = scope.spawn(|| open_with(&host, &slot, "speak", "t"));
            let deadline = Instant::now() + SHOW_AFTER;
            while slot.opening.try_lock().is_some() && !next.is_finished() && Instant::now() < deadline {
                std::thread::yield_now();
            }
            host.close(&slot);
            assert_eq!(next.join().unwrap(), Ok(Opened::Made { window: 2, made: 2 }));
        });
        assert_eq!(ready_with(&host, &slot), None);
        assert_eq!(*host.revealed.lock(), vec![2]);
    }

    #[test]
    fn closing_a_prepared_window_falls_back_only_if_it_never_painted() {
        for ready in [false, true] {
            let host = FakeHost::new(Duration::ZERO);
            let slot = SettingsWindowSlot::default();
            prepare_with(&host, &slot).unwrap();
            open_with(&host, &slot, "general", "t").unwrap();
            if ready {
                ready_with(&host, &slot);
            }
            closing(&slot);
            host.close(&slot);
            assert_eq!(painted(&slot, 1, Duration::ZERO, || panic!("already closed")), ready);
        }
    }

    /// 2026-12-28: a failed startup query closes its WebView. An already scheduled refresh
    /// before the calling worker wakes must not make that unsuccessful open look successful.
    #[test]
    fn regression_preparing_again_cannot_mask_a_failed_first_open() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        prepare_with(&host, &slot).unwrap();
        open_with(&host, &slot, "general", "t").unwrap();
        closing(&slot);
        host.close(&slot);
        prepare_with(&host, &slot).unwrap();
        assert!(!painted(&slot, 1, Duration::ZERO, || panic!("the page closed itself")));
        assert!(host.revealed.lock().is_empty());
    }

    /// Review of 2026-12-03: a double click on 设置 (or Ctrl+, held down) opened twice while
    /// WebView2 was still making the first window. Neither call found a window, so both made one:
    /// two native windows, or a refused second build that sent the page back to the dialog for the
    /// rest of the run. The second open waits for the first and finds its window.
    #[test]
    fn regression_two_opens_at_once_make_one_window() {
        let host = std::sync::Arc::new(FakeHost::new(Duration::from_millis(200)));
        let slot = std::sync::Arc::new(SettingsWindowSlot::default());
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));
        let opens: Vec<_> = ["general", "recording"]
            .into_iter()
            .map(|section| {
                let (host, slot, start) = (host.clone(), slot.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    open_with(host.as_ref(), &slot, section, "设置 - Voltip")
                })
            })
            .collect();
        let results: Vec<_> = opens.into_iter().map(|open| open.join().expect("no panic")).collect();
        assert_eq!(host.makes(), 1, "{results:?}");
        assert!(results.iter().all(Result::is_ok), "{results:?}");
        assert!(host.revealed.lock().is_empty(), "nothing shows before the page has painted");
    }

    /// Review of 2026-12-03: 设置 opened again while the new window's page had not painted showed
    /// the window at once (white in a dark theme), and the group it asked for went to a page that
    /// was not listening yet. The window shows when the page says it has painted, and the page is
    /// handed the group asked for meanwhile.
    #[test]
    fn regression_an_open_while_the_page_loads_waits_for_it_and_keeps_the_group() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        assert_eq!(open_with(&host, &slot, "general", "t"), Ok(Opened::Made { window: 1, made: 1 }));
        assert_eq!(open_with(&host, &slot, "recording", "t"), Ok(Opened::Found));
        assert!(host.revealed.lock().is_empty(), "shown before the page painted");
        assert!(host.asked.lock().is_empty(), "asked a page that is not listening yet");
        assert_eq!(ready_with(&host, &slot), Some("recording".to_owned()));
        assert_eq!(*host.revealed.lock(), vec![1]);
        // Painted: an open asks the page and brings the window forward.
        assert_eq!(open_with(&host, &slot, "network", "t"), Ok(Opened::Found));
        assert_eq!(*host.asked.lock(), vec![(1, "network".to_owned())]);
        assert_eq!(*host.revealed.lock(), vec![1, 1]);
        assert_eq!(ready_with(&host, &slot), None, "nothing waits any more");
    }

    /// Review of 2026-12-03: the fallback of a window that was closed within two seconds took the
    /// window opened after it by its label and showed it before its page had painted. A fallback
    /// is for its own window only, and only while that window's page has not painted.
    #[test]
    fn regression_a_fallback_shows_only_its_own_window() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        let Ok(Opened::Made { window: first, made: first_made }) = open_with(&host, &slot, "general", "t") else { panic!("made") };
        host.close(&slot);
        let Ok(Opened::Made { window: second, made: second_made }) = open_with(&host, &slot, "general", "t") else { panic!("made") };
        assert!(!fallback_with(&host, &slot, &first, first_made), "the first window's fallback showed the second");
        assert!(host.revealed.lock().is_empty());
        // Its own fallback shows a window whose page never painted, and nothing once it has.
        assert!(fallback_with(&host, &slot, &second, second_made));
        assert_eq!(*host.revealed.lock(), vec![second]);
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        let Ok(Opened::Made { window, made }) = open_with(&host, &slot, "general", "t") else { panic!("made") };
        assert_eq!(ready_with(&host, &slot), None);
        assert!(!fallback_with(&host, &slot, &window, made), "a painted page");
    }

    /// Review of 2026-12-03 (of 5bc7848a): a window the fallback had shown, whose page never said
    /// it had painted (it broke, or its call failed), was never brought forward again: every later
    /// open only noted the group for a page that would not ask for it. A window on the screen is
    /// brought forward and asked for the group; the group is still kept for a page that paints late.
    #[test]
    fn regression_a_window_the_fallback_showed_comes_forward_when_opened_again() {
        let host = FakeHost::new(Duration::ZERO);
        let slot = SettingsWindowSlot::default();
        let Ok(Opened::Made { window, made }) = open_with(&host, &slot, "general", "t") else { panic!("made") };
        assert!(fallback_with(&host, &slot, &window, made));
        assert_eq!(open_with(&host, &slot, "network", "t"), Ok(Opened::Found));
        assert_eq!(*host.revealed.lock(), vec![window, window], "brought forward again");
        assert_eq!(*host.asked.lock(), vec![(window, "network".to_owned())]);
        assert_eq!(ready_with(&host, &slot), Some("network".to_owned()), "a page that paints late still gets it");
    }
}

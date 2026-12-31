//! The floating pill window: a transparent, always-on-top window, by default at the bottom centre
//! of the primary monitor, that shows one pill state. It follows the core's dictation phase
//! ([`follow_dictation`]): `listening` while the microphone is open and it is known what the take is
//! for ([`shown_for`]), `processing`, then `inserted` / `error` / `cancelled` for the dwell, and
//! hidden again on `Idle`. A take that went in hides it at once when 写入后保留提示 is off
//! (`Done.closes`, docs/dictation.md §2): the window goes the way it goes on `Idle`.
//!
//! Lifecycle: the window is **prewarmed** hidden at startup and then
//! only shown / hidden, never created per use, so the first press does not pay for a webview and
//! does not flash a default state. State changes travel as a window-scoped event
//! ([`OVERLAY_EVENT`]) instead of a navigation, so the document is never reloaded; hiding first
//! paints [`BLANK_STATE`] (nothing) and hides a frame later, so the next show never starts from a
//! stale pill.
//!
//! Stacking (docs/dictation.md §32): showing the window does not move it up the stacking order,
//! so every show and every phase of a take puts it back on top ([`keep_on_top`], through
//! `voltip-overlay`), and on Windows and X11 a keeper does it again while the pill shows, when
//! another window comes to the front or over it. None of it takes the focus: the result card's 粘贴
//! still goes to the window in front. Nor does showing the window, with Voltip's own window in
//! front either (§32.5, `show_unactivated`).
//!
//! Place (docs/dictation.md §38): `Settings.overlay` puts the pill at the bottom or the top; on
//! Windows and X11 the user can drag it anywhere ([`drag`], through `overlay_drag`), and the place
//! it was let go is kept per monitor (`Settings.overlay_position`) until a placement is chosen
//! again. While it is held, the pill is neither moved back nor hidden. `off` shows nothing of a take
//! but the answer to a question, and for a moment a question or a translation that failed
//! (docs/dictation.md §39.3, [`shown_at`]).
//!
//! Height (docs/dictation.md §39.10): the window has the pill's own height until the page asks for
//! more ([`resize`], through `overlay_resize`), hidden or not; it then grows away from the pill,
//! which stays where it is. Place and height are set in one step ([`put_window`]), and hiding gives
//! the window its own height back. Only the pill in it takes clicks ([`take_clicks`]): what is
//! around and between its parts leaves them to the application behind.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter as _, Manager as _, Runtime, WebviewUrl, WebviewWindowBuilder};
use voltip_core::ui::UiEvent;
use voltip_core::{DictationPhase, DictationStatus, OverlayPlacement, OverlayPosition, Settings, TakeKind};
use voltip_tauri_bridge::Bridge;

use crate::pill_clicks::ClickArea;
use crate::pill_drag::{self, Drag, Dropped, Rect, Screen};
use crate::pill_extent::{self, Extent, Grows, OVERLAY_MAX_HEIGHT, PillExtent, Spot};

/// Window label.
pub const OVERLAY_LABEL: &str = "overlay";
/// Pill window size: the widest state is 420 px, plus the shadow margin.
pub const OVERLAY_WIDTH: f64 = 480.0;
/// Pill window height (40 px pill plus shadow margin; the extra slack survives Windows text scaling).
pub const OVERLAY_HEIGHT: f64 = 64.0;
/// Distance from the work area's edge, bottom or top: 24 px.
pub const OVERLAY_EDGE_MARGIN: f64 = 24.0;
/// Event carrying the pill state to the overlay webview (`{ "state": "listening" }`).
pub const OVERLAY_EVENT: &str = "voltip://overlay";
/// Event telling the overlay webview the height of its window and the side it grew on
/// ([`PillExtent`]), when that is not what its last `overlay_resize` was answered: the pill was
/// dragged or placed where there is less room, or the window was hidden.
pub const OVERLAY_EXTENT_EVENT: &str = "voltip://overlay-extent";
/// The state that paints nothing: what the prewarmed window shows, and what is painted before hiding.
pub const BLANK_STATE: &str = "blank";
/// The route state in which the pill follows `UiState.dictation` on its own (the webview maps the
/// phase to a pill state and reads the live meter); the shell then only shows / hides the window.
pub const LIVE_STATE: &str = "live";
/// Delay between painting `blank` and hiding the window: long enough for one webview frame.
pub const HIDE_AFTER_BLANK: Duration = Duration::from_millis(80);
/// The pill's flash after 复制上一条结果 (docs/dictation.md §28): `已复制上一条结果`, between takes.
pub const COPIED_STATE: &str = "copied";
/// How long the hint of a failed question or translation stays with the pill off
/// (docs/dictation.md §39.3): long enough to read one line.
pub const HINT_FOR: Duration = Duration::from_secs(4);
/// The pill's notice after 从选中文字学习 (docs/dictation.md §35): the webview renders
/// `UiState.learn_notice`; the core times it.
pub const LEARNED_STATE: &str = "learned";
/// Debug-build knob: `=1` draws the pill window opaque. X11 without a compositor (Xvfb smoke
/// tests) renders an RGBA window as a black rectangle, so the headless run cannot prove the pill
/// paints unless transparency is off. Release builds ignore it.
pub const DEV_OPAQUE_OVERLAY_ENV: &str = "VOLTIP_DEV_OPAQUE_OVERLAY";

/// `true` only when a debug build was explicitly asked for an opaque pill window.
pub fn dev_opaque_overlay_requested(value: Option<&str>, debug_build: bool) -> bool {
    debug_build && value == Some("1")
}

/// Payload of [`OVERLAY_EVENT`].
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct OverlayState<'a> {
    /// Pill state name (`listening`, `processing`, …) or [`BLANK_STATE`].
    pub state: &'a str,
}

/// The state the pill window should currently show (managed Tauri state). The webview pulls it
/// through `overlay_state` once its listener is attached, because a window that was prewarmed
/// hidden may only finish loading after the first `show()`: an event emitted before the page ran
/// would otherwise be lost and the pill would stay blank.
#[derive(Debug)]
pub struct OverlaySlot {
    state: Mutex<String>,
    /// How many times the pill was shown: a hide waits a frame, and a show in that frame (the next
    /// take's first phase) cancels it.
    shows: AtomicU64,
    /// The pill state the window shows since it was last revealed ([`reveal`]); `None` while it is
    /// hidden.
    revealed: Mutex<Option<String>>,
    /// The drag under way (docs/dictation.md §38), if any.
    drag: Mutex<Option<Drag>>,
    /// A hide that came during the drag: done when the drag ends.
    pending_hide: AtomicBool,
    /// The place the last drag ended at, until the core's settings carry it.
    dropped: Mutex<Option<Dropped>>,
    /// The height the page asked for and where the window goes for it (docs/dictation.md §39.10).
    extent: Mutex<Extent>,
    /// The rectangle the window was given last ([`settle`]), in physical pixels.
    placed: Mutex<Option<Rect>>,
    /// The place the pill was shown at last.
    place: Mutex<PillPlace>,
    /// The take (`DictationStatus.session`) whose hint was shown last ([`hint_wanted`]).
    hinted: Mutex<Option<u64>>,
    /// The parts of the page that take clicks ([`take_clicks`]); `None` until the page says.
    clicks: Mutex<Option<Vec<ClickArea>>>,
    /// A thread follows the pointer ([`watch_pointer`]). Read and written under `revealed`'s lock
    /// when it ends.
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    watching: AtomicBool,
}

impl Default for OverlaySlot {
    fn default() -> Self {
        Self {
            state: Mutex::new(LIVE_STATE.to_owned()),
            shows: AtomicU64::new(0),
            revealed: Mutex::new(None),
            drag: Mutex::new(None),
            pending_hide: AtomicBool::new(false),
            dropped: Mutex::new(None),
            extent: Mutex::new(Extent::default()),
            placed: Mutex::new(None),
            place: Mutex::new(PillPlace::default()),
            hinted: Mutex::new(None),
            clicks: Mutex::new(None),
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            watching: AtomicBool::new(false),
        }
    }
}

impl OverlaySlot {
    /// Current desired state.
    pub fn current(&self) -> String {
        self.state.lock().clone()
    }

    fn set(&self, state: &str) {
        *self.state.lock() = state.to_owned();
    }

    /// A show of the pill (every phase of a take, and the copied flash). It also cancels a hide that
    /// waits for a drag's end (docs/dictation.md §38): a take started while the pill is held keeps
    /// its pill when it is let go.
    pub fn shown(&self) {
        self.shows.fetch_add(1, Ordering::SeqCst);
        let _held = self.drag.lock();
        self.pending_hide.store(false, Ordering::SeqCst);
    }

    /// Taken when a hide starts: [`OverlaySlot::may_hide`] answers whether no show came since.
    pub fn hide_ticket(&self) -> u64 {
        self.shows.load(Ordering::SeqCst)
    }

    /// Whether the hide that took `ticket` may still hide the window: not when the pill was shown
    /// since (it would hide the pill of a take that has just started).
    pub fn may_hide(&self, ticket: u64) -> bool {
        self.shows.load(Ordering::SeqCst) == ticket
    }

    /// Whether the hint of take `session` has not been up yet; from now on it counts as shown. The
    /// status of a failure can come more than once, and its hint only goes by.
    pub fn first_hint(&self, session: u64) -> bool {
        self.hinted.lock().replace(session) != Some(session)
    }

    /// The window was hidden: the next [`reveal`] shows it anew.
    pub fn hidden(&self) {
        *self.revealed.lock() = None;
    }

    /// Whether the window is on screen.
    fn on_screen(&self) -> bool {
        self.revealed.lock().is_some()
    }

    /// The rectangle the window was given last, on screen or not; a drag moves it from there.
    pub fn placed(&self) -> Option<Rect> {
        *self.placed.lock()
    }

    /// Whether the pill can be dragged in this session (docs/dictation.md §38): the session's
    /// answer ([`movable_here`]). Before 2026-12-01 a flag stored while the window was prewarmed,
    /// before the slot was managed, so it stayed false.
    pub fn movable(&self) -> bool {
        movable_here().0
    }

    /// Whether a drag of the pill is under way.
    pub fn dragging(&self) -> bool {
        self.drag.lock().is_some()
    }

    /// A hide while the pill is held waits for the drag's end (docs/dictation.md §38): `true` when
    /// it was put off.
    pub fn put_off_hide(&self) -> bool {
        // Under the drag's lock, so that a drag ending at the same moment sees the hide.
        let drag = self.drag.lock();
        if drag.is_some() {
            self.pending_hide.store(true, Ordering::SeqCst);
        }
        drag.is_some()
    }

    /// End the drag (`id`'s, or whichever runs): its session, and whether a hide waited for it,
    /// taken under one lock with [`OverlaySlot::put_off_hide`].
    pub fn end_drag(&self, id: Option<u64>) -> Option<(Drag, bool)> {
        let mut drag = self.drag.lock();
        if id.is_some_and(|id| drag.as_ref().is_some_and(|drag| drag.id != id)) {
            return None;
        }
        let session = drag.take()?;
        Some((session, self.pending_hide.swap(false, Ordering::SeqCst)))
    }

    /// The place to put the pill at with `saved` in the settings: the place the last drag ended
    /// at, until the settings carry it (docs/dictation.md §38).
    pub fn position_with(&self, saved: Option<&OverlayPosition>) -> Option<OverlayPosition> {
        let mut dropped = self.dropped.lock();
        let Some(pending) = dropped.as_ref() else { return saved.cloned() };
        let (position, done) = pending.resolve(saved, Instant::now());
        if done {
            *dropped = None;
        }
        position
    }
}

/// Where the pill goes (docs/dictation.md §38): the placement, and where the user dragged it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PillPlace {
    /// `Settings.overlay`.
    pub placement: OverlayPlacement,
    /// `Settings.overlay_position`.
    pub position: Option<OverlayPosition>,
}

impl PillPlace {
    /// The place `settings` say.
    pub fn of(settings: &Settings) -> Self {
        Self { placement: settings.overlay, position: settings.overlay_position.clone() }
    }

    /// Where the pill comes up, if it does: with the pill off, what shows all the same ([`shown_at`])
    /// has the spot of a pill at the bottom, or the one the user drags it to.
    fn in_force(&self) -> Self {
        let placement = if self.placement == OverlayPlacement::Off { OverlayPlacement::Bottom } else { self.placement };
        Self { placement, position: self.position.clone() }
    }
}

/// The pill window as the show path sees it ([`reveal`]); a fake in the tests.
pub trait PillSurface {
    /// Give the window its transparency again (docs/dictation.md §37); `false` when the system
    /// refused.
    fn restore_transparency(&self) -> bool;
    /// Whether the window is on screen.
    fn is_visible(&self) -> bool;
    /// Put the window on screen, without activating it (docs/dictation.md §32.5).
    fn show(&self) -> tauri::Result<()>;
}

impl<R: Runtime> PillSurface for tauri::WebviewWindow<R> {
    fn restore_transparency(&self) -> bool {
        #[cfg(target_os = "windows")]
        let restored = self.hwnd().is_ok_and(|hwnd| voltip_overlay::windows::restore_transparency(hwnd.0 as isize));
        // macOS and X11 keep a window's transparency themselves: nothing to give back.
        #[cfg(not(target_os = "windows"))]
        let restored = true;
        restored
    }

    fn is_visible(&self) -> bool {
        tauri::WebviewWindow::is_visible(self).unwrap_or(false)
    }

    fn show(&self) -> tauri::Result<()> {
        #[cfg(target_os = "windows")]
        {
            // Windows asks the thread the window belongs to; tauri's own `show()` goes there too.
            let window = self.clone();
            self.run_on_main_thread(move || show_unactivated(&window))
        }
        #[cfg(not(target_os = "windows"))]
        tauri::WebviewWindow::show(self)
    }
}

/// Show the pill's window and leave Voltip's own window the active one, if it is
/// (docs/dictation.md §32.5). Main thread.
#[cfg(target_os = "windows")]
fn show_unactivated<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use voltip_overlay::windows;
    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as isize,
        Err(e) => {
            tracing::warn!(error = %e, "overlay window handle unavailable");
            return;
        }
    };
    let started = Instant::now();
    if let Err(e) = windows::show_unactivated(hwnd, || window.show()) {
        tracing::warn!(error = %e, "overlay window not shown");
    }
    tracing::debug!(took_ms = started.elapsed().as_millis(), active = windows::is_active(hwnd), "overlay window on screen");
}

/// Show the pill window for pill state `kind` when it is hidden. A window made transparent (all but
/// the debug opaque one, [`DEV_OPAQUE_OVERLAY_ENV`]) gets its transparency again first, on a show
/// and when the state changes on screen: a restart of dwm.exe took it, and the transparent area
/// was black from then on (docs/dictation.md §37, issue #287). The live preview's updates of one
/// state (every 80 ms at most) leave it alone. `true` when the window was hidden until now.
pub fn reveal<S: PillSurface>(surface: &S, slot: &OverlaySlot, kind: &str, transparent: bool) -> tauri::Result<bool> {
    let visible = surface.is_visible();
    let fresh = {
        let mut revealed = slot.revealed.lock();
        let fresh = !visible || revealed.as_deref() != Some(kind);
        if fresh {
            *revealed = Some(kind.to_owned());
        }
        fresh
    };
    if transparent && fresh && !surface.restore_transparency() {
        tracing::debug!(kind, "overlay transparency not applied again");
    }
    if !visible {
        surface.show()?;
    }
    Ok(!visible)
}

/// Whether the pill window is made transparent: always, but for the debug opaque one.
fn transparent_window() -> bool {
    !dev_opaque_overlay_requested(std::env::var(DEV_OPAQUE_OVERLAY_ENV).ok().as_deref(), cfg!(debug_assertions))
}

/// [`reveal`] the managed pill window.
fn reveal_window<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>, kind: &str) -> tauri::Result<()> {
    let slot = app.try_state::<OverlaySlot>();
    let shown = match &slot {
        Some(slot) => reveal(window, slot, kind, transparent_window()),
        None => reveal(window, &OverlaySlot::default(), kind, transparent_window()),
    }?;
    if shown {
        tracing::debug!(kind, rect = ?slot.and_then(|slot| slot.placed()), "overlay window shown");
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    watch_pointer(app);
    Ok(())
}

/// The page says where the pill is in its window (docs/dictation.md §39.10): a click anywhere else
/// goes to the window behind. `None`: it does not know yet, and the whole window takes them. Main
/// thread, where the page's commands run.
pub fn take_clicks<R: Runtime>(app: &AppHandle<R>, areas: Option<Vec<ClickArea>>) {
    let Some(slot) = app.try_state::<OverlaySlot>() else { return };
    let mut clicks = slot.clicks.lock();
    if *clicks == areas {
        return;
    }
    *clicks = areas;
    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL)
        && let Err(e) = shape_clicks(&window, clicks.as_deref())
    {
        tracing::warn!(error = %e, "overlay click areas not set");
    }
}

/// The window's input region: X11 and Wayland ask the window for it once and keep it, on screen or
/// not. GTK gives it to the surface again when it makes one.
#[cfg(target_os = "linux")]
fn shape_clicks<R: Runtime>(window: &tauri::WebviewWindow<R>, areas: Option<&[ClickArea]>) -> tauri::Result<()> {
    use gtk::cairo::{RectangleInt, Region};
    use gtk::prelude::WidgetExt as _;
    let window = window.gtk_window()?;
    let factor = window.scale_factor();
    let region = areas.map(|areas| {
        let rectangles: Vec<RectangleInt> = areas.iter().map(|area| area.in_units(factor)).map(|(x, y, w, h)| RectangleInt::new(x, y, w, h)).collect();
        Region::create_rectangles(&rectangles)
    });
    window.input_shape_combine_region(region.as_ref());
    Ok(())
}

/// Windows and macOS let a window take clicks or not, as a whole: while the pill shows, follow the
/// pointer, and let the window take them only when it is on the pill. Never during a drag, whose
/// pointer the page must keep hearing. The thread ends with the pill.
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn watch_pointer<R: Runtime>(app: &AppHandle<R>) {
    let watching = app.try_state::<OverlaySlot>().is_none_or(|slot| slot.watching.swap(true, Ordering::SeqCst));
    if watching {
        return;
    }
    let handle = app.clone();
    let watcher = std::thread::Builder::new().name("voltip-overlay-pointer".into()).spawn(move || {
        // What the window was told last. Unknown at first: the pill's window lives longer than this.
        let mut through = None;
        while let Some(wait) = follow_pointer(&handle, &mut through) {
            std::thread::sleep(wait);
        }
    });
    if let Err(e) = watcher {
        tracing::warn!(error = %e, "overlay pointer not followed: the whole window takes clicks");
        if let Some(slot) = app.try_state::<OverlaySlot>() {
            slot.watching.store(false, Ordering::SeqCst);
        }
    }
}

/// One look of [`watch_pointer`]: how long until the next, or `None` once the pill is hidden.
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn follow_pointer<R: Runtime>(app: &AppHandle<R>, through: &mut Option<bool>) -> Option<Duration> {
    use crate::pill_clicks::{look_again_in, pointer_in, takes_click};
    let slot = app.try_state::<OverlaySlot>()?;
    {
        // Under the lock: a show that comes now either is seen here or starts a watcher of its own.
        let revealed = slot.revealed.lock();
        if revealed.is_none() {
            slot.watching.store(false, Ordering::SeqCst);
            return None;
        }
    }
    const RETRY: Duration = Duration::from_millis(100);
    if slot.dragging() {
        return Some(RETRY);
    }
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return Some(RETRY) };
    let (Ok(cursor), Ok(origin), Ok(size), Ok(scale)) = (window.cursor_position(), window.inner_position(), window.inner_size(), window.scale_factor()) else {
        return Some(RETRY);
    };
    let primary = if cfg!(target_os = "macos") { primary_screen(app).map_or(scale, |screen| screen.scale) } else { scale };
    let pointer = pointer_in((cursor.x, cursor.y), (origin.x.into(), origin.y.into()), cfg!(target_os = "macos"), primary, scale);
    let pass = !takes_click(slot.clicks.lock().as_deref(), pointer);
    if *through != Some(pass) {
        match window.set_ignore_cursor_events(pass) {
            Ok(()) => *through = Some(pass),
            Err(e) => tracing::debug!(error = %e, pass, "overlay click-through not changed"),
        }
    }
    Some(look_again_in(pointer, (size.width.into(), size.height.into())))
}

fn remember<R: Runtime>(app: &AppHandle<R>, state: &str) {
    if let Some(slot) = app.try_state::<OverlaySlot>() {
        slot.set(state);
    }
}

/// Route the pill window loads for a given state.
pub fn route_for(state: &str) -> String {
    format!("index.html#/overlay?state={state}")
}

/// Create the hidden pill window at startup so the first hotkey press only has to show it.
pub fn prewarm<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return Ok(());
    }
    // Placed for the default; every show re-anchors for the saved place.
    let (x, y) = placement_origin(app, OverlayPlacement::Bottom).unwrap_or((0.0, 0.0));
    let opaque = dev_opaque_overlay_requested(std::env::var(DEV_OPAQUE_OVERLAY_ENV).ok().as_deref(), cfg!(debug_assertions));
    if opaque {
        tracing::warn!("{DEV_OPAQUE_OVERLAY_ENV}=1: pill window drawn opaque (debug smoke test)");
    }
    let (movable, reason) = movable_here();
    // The smoke tests read this line (scripts/smoke-desktop-linux.sh, smoke-wayland-linux.sh).
    tracing::info!(movable, reason, "overlay drag availability");
    // How far the window may grow. On Linux [`put_window`] gives each height limits of its own: a
    // window whose smallest and largest size are the same floats under a tiling window manager.
    let tallest = if cfg!(target_os = "linux") { OVERLAY_HEIGHT } else { OVERLAY_MAX_HEIGHT };
    WebviewWindowBuilder::new(app, OVERLAY_LABEL, WebviewUrl::App(route_for(LIVE_STATE).into()))
        .title("Voltip Overlay")
        .inner_size(OVERLAY_WIDTH, OVERLAY_HEIGHT)
        .min_inner_size(OVERLAY_WIDTH, OVERLAY_HEIGHT)
        .max_inner_size(OVERLAY_WIDTH, tallest)
        .position(x, y)
        .decorations(false)
        .transparent(!opaque)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(false)
        .visible_on_all_workspaces(true)
        .on_page_load(|window, load| {
            // A page that starts over starts with the pill alone. Before its scripts run, so that
            // what it asks for itself comes after.
            if load.event() == PageLoadEvent::Started {
                take_clicks(window.app_handle(), None);
                resize(window.app_handle(), OVERLAY_HEIGHT);
            }
        })
        .build()?;
    tracing::info!("overlay window prewarmed");
    Ok(())
}

/// Paint nothing, then hide the window one frame later (kept alive for the next press). A window
/// that is hidden already gets its own height back all the same, for the place in force.
pub fn hide<R: Runtime>(app: &AppHandle<R>) {
    hide_window(app, false);
}

/// [`hide`], for a press that has not said what it is for (docs/dictation.md §13.1): only what is on
/// screen. The pill comes any moment now, about a frame after a short press, and a hidden window has
/// the height it comes up with.
fn hide_shown<R: Runtime>(app: &AppHandle<R>) {
    hide_window(app, true);
}

fn hide_window<R: Runtime>(app: &AppHandle<R>, only_shown: bool) {
    let left_alone = move |app: &AppHandle<R>| only_shown && app.try_state::<OverlaySlot>().is_some_and(|slot| !slot.on_screen());
    if left_alone(app) {
        return;
    }
    // docs/dictation.md §38: the pill in the user's hand stays until it is let go.
    if app.try_state::<OverlaySlot>().is_some_and(|slot| slot.put_off_hide()) {
        return;
    }
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return };
    // A live window paints nothing on `Idle` by itself; a fixed-state window is told to go blank.
    let live = app.try_state::<OverlaySlot>().is_some_and(|s| s.current() == LIVE_STATE);
    if !live {
        remember(app, BLANK_STATE);
    }
    if !live && let Err(e) = window.emit_to(OVERLAY_LABEL, OVERLAY_EVENT, OverlayState { state: BLANK_STATE }) {
        tracing::warn!(error = %e, "overlay blank failed");
    }
    let ticket = app.try_state::<OverlaySlot>().map(|slot| slot.hide_ticket());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(HIDE_AFTER_BLANK).await;
        // A take that showed the pill in the meantime keeps it: before 2026-11-01 this hid the pill
        // of a take started within the frame, until its next phase showed it again.
        if let Some(ticket) = ticket
            && app.try_state::<OverlaySlot>().is_some_and(|slot| !slot.may_hide(ticket))
        {
            return;
        }
        // An earlier hide got there first.
        if left_alone(&app) {
            return;
        }
        // A drag that began within the frame keeps the pill until it is let go (docs/dictation.md §38).
        if app.try_state::<OverlaySlot>().is_some_and(|slot| slot.put_off_hide()) {
            return;
        }
        if let Err(e) = window.hide() {
            tracing::warn!(error = %e, "overlay hide failed");
        }
        if let Some(slot) = app.try_state::<OverlaySlot>() {
            slot.hidden();
            // The next show starts with the pill alone. A page that needs more asks again as soon as
            // it hears of it, and the hidden window has that height before the next take ([`resize`]).
            slot.extent.lock().ask(OVERLAY_HEIGHT);
            let place = slot.place.lock().clone();
            if let Some(spot) = spot(&app, &place) {
                settle(&app, &window, &spot);
            }
        }
        let_go(&app);
    });
}

/// Pill state for a dictation phase; `None` hides the pill (docs/dictation.md, shell paragraph).
pub fn pill_for(phase: &DictationPhase) -> Option<&'static str> {
    match phase {
        DictationPhase::Idle => None,
        DictationPhase::Listening { .. } => Some("listening"),
        DictationPhase::Processing { .. } => Some("processing"),
        // docs/dictation.md §2: 写入后保留提示 is off, the pill closes as the take went in.
        DictationPhase::Done { closes: true, .. } => None,
        DictationPhase::Done { .. } => Some("inserted"),
        // A home take's answer card (docs/dictation.md §36): nothing was inserted.
        DictationPhase::Answered { .. } => Some("answered"),
        // A question's answer (§39.3), on screen until it is closed.
        DictationPhase::Replied { .. } => Some("replied"),
        DictationPhase::Failed { .. } => Some("error"),
        DictationPhase::Cancelled { .. } => Some("cancelled"),
    }
}

/// Where the pill shows for a take of `kind` in `phase` with `place` in the settings; `None` when it
/// does not. With the pill off that is nowhere, but for a question's answer (docs/dictation.md
/// §39.3), which goes into no application, and for the hint that a question or a translation came to
/// nothing ([`hint_wanted`]): without them nothing would say so.
pub fn shown_at(phase: &DictationPhase, kind: TakeKind, place: &PillPlace) -> Option<PillPlace> {
    pill_for(phase)?;
    let shows = place.placement != OverlayPlacement::Off || matches!(phase, DictationPhase::Replied { .. }) || hint_wanted(phase, kind, place.placement);
    shows.then(|| place.in_force())
}

/// [`shown_at`] for a take's `status`. While it is not known what the take is for (docs/
/// dictation.md §13.1), the pill waits: it would name a dictation that a second key turns into a
/// question a moment later, or one nobody asked for, when the key belongs to another application's
/// shortcut.
pub fn shown_for(status: &DictationStatus, place: &PillPlace) -> Option<PillPlace> {
    if status.undecided { None } else { shown_at(&status.phase, status.kind, place) }
}

/// Whether the pill, which is off, says in one line that a question or a translation failed
/// (docs/dictation.md §39.3), and goes by itself after [`HINT_FOR`].
pub fn hint_wanted(phase: &DictationPhase, kind: TakeKind, placement: OverlayPlacement) -> bool {
    placement == OverlayPlacement::Off
        && matches!(phase, DictationPhase::Failed { .. })
        && matches!(kind, TakeKind::Translate | TakeKind::Ask | TakeKind::TranslateSelection)
}

/// Apply one dictation phase to the pill window: the webview (route `state=live`) renders the phase
/// itself from `UiState.dictation`, so the shell only decides visibility and place ([`shown_for`],
/// from `Settings.overlay` and `overlay_position`). A `Failed` that carries text stays until the
/// user dismisses or the core returns to `Idle`; with the pill off, a take's hint ([`hint_wanted`])
/// comes once and goes after [`HINT_FOR`], or with the core's dwell when there is a button to press.
pub fn apply_phase<R: Runtime>(app: &AppHandle<R>, status: &DictationStatus, place: &PillPlace) {
    let (Some(pill), Some(at)) = (pill_for(&status.phase), shown_for(status, place)) else {
        if status.undecided {
            hide_shown(app)
        } else {
            hide(app)
        }
        return;
    };
    let hint = hint_wanted(&status.phase, status.kind, place.placement);
    if hint && app.try_state::<OverlaySlot>().is_some_and(|slot| !slot.first_hint(status.session)) {
        return;
    }
    if let Err(e) = show_live(app, &at, pill) {
        tracing::warn!(error = %e, "overlay show failed");
        return;
    }
    if hint && !has_a_button(&status.phase) {
        hide_hint_later(app);
    }
}

/// Whether the hint of a pill that is off is the card of a take that needs an AI service
/// (docs/dictation.md §28.4): its button opens the page to set one up, so it stays the core's whole
/// dwell.
fn has_a_button(phase: &DictationPhase) -> bool {
    matches!(phase, DictationPhase::Failed { code, .. } if code.needs_ai())
}

/// Hide the hint once it was there for [`HINT_FOR`], unless something else has the pill by then.
fn hide_hint_later<R: Runtime>(app: &AppHandle<R>) {
    let Some(ticket) = app.try_state::<OverlaySlot>().map(|slot| slot.hide_ticket()) else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(HINT_FOR).await;
        if app.try_state::<OverlaySlot>().is_some_and(|slot| slot.may_hide(ticket)) {
            hide(&app);
        }
    });
}

/// The settings changed and the pill is off: hide it now, not at the next phase, and let go of a
/// pill in the user's hand. A question's answer stays: the settings also change when it is dragged,
/// which saves its place. So does a hint that is up; the card of a failure that was up when the pill
/// was switched off goes, and leaves no hint.
fn switched_off<R: Runtime>(app: &AppHandle<R>, status: &DictationStatus, place: &PillPlace) {
    let hint = hint_wanted(&status.phase, status.kind, place.placement);
    if hint && !app.try_state::<OverlaySlot>().is_some_and(|slot| slot.first_hint(status.session)) {
        return;
    }
    if hint || shown_for(status, place).is_none() {
        cancel_drag(app);
    }
    if hint { hide(app) } else { apply_phase(app, status, place) }
}

/// Show the prewarmed live window (re-anchored for `place`) without changing its route; a window
/// that last showed a fixed state (the [`COPIED_STATE`] flash) is told to follow the take again.
/// `kind` is the pill state of the phase ([`pill_for`]).
pub fn show_live<R: Runtime>(app: &AppHandle<R>, place: &PillPlace, kind: &str) -> tauri::Result<()> {
    prewarm(app)?;
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return Ok(()) };
    if !put_pill(app, &window, place) {
        return Ok(());
    }
    let was_live = app.try_state::<OverlaySlot>().is_none_or(|s| s.current() == LIVE_STATE);
    remember(app, LIVE_STATE);
    if let Some(slot) = app.try_state::<OverlaySlot>() {
        slot.shown();
    }
    if !was_live {
        window.emit_to(OVERLAY_LABEL, OVERLAY_EVENT, OverlayState { state: LIVE_STATE })?;
    }
    reveal_window(app, &window, kind)?;
    keep_on_top(app, &window);
    Ok(())
}

/// Whether 复制上一条结果 may flash the pill now (docs/dictation.md §28): only between takes — a
/// take under way or a finished one still on screen keeps the pill — and never with the pill off.
pub fn copied_flash_wanted(phase: &DictationPhase, placement: OverlayPlacement) -> bool {
    placement != OverlayPlacement::Off && *phase == DictationPhase::Idle
}

/// Show `已复制上一条结果` for `voltip_core::dictation::DWELL`, then hide the pill, unless a take
/// has taken it over by then.
pub fn flash_copied<R: Runtime>(app: &AppHandle<R>, phase: &DictationPhase, place: &PillPlace) {
    if !copied_flash_wanted(phase, place.placement) {
        return;
    }
    if let Err(e) = show_fixed(app, COPIED_STATE, place) {
        tracing::warn!(error = %e, "overlay flash failed");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(voltip_core::dictation::DWELL).await;
        if app.try_state::<OverlaySlot>().is_some_and(|slot| slot.current() == COPIED_STATE) {
            hide(&app);
        }
    });
}

/// Show the window with the fixed `state`, re-anchored for `place`.
fn show_fixed<R: Runtime>(app: &AppHandle<R>, state: &'static str, place: &PillPlace) -> tauri::Result<()> {
    prewarm(app)?;
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return Ok(()) };
    if !put_pill(app, &window, place) {
        return Ok(());
    }
    remember(app, state);
    if let Some(slot) = app.try_state::<OverlaySlot>() {
        slot.shown();
    }
    window.emit_to(OVERLAY_LABEL, OVERLAY_EVENT, OverlayState { state })?;
    reveal_window(app, &window, state)?;
    keep_on_top(app, &window);
    Ok(())
}

/// What keeps the pill above the other windows (docs/dictation.md §32; managed state): on Windows
/// the keeper of the pill on screen; on Linux the X11 connection the restacking goes through and
/// the keeper of the pill on screen.
#[derive(Debug, Default)]
pub struct PillStacking {
    #[cfg(target_os = "windows")]
    keeper: Mutex<Option<voltip_overlay::windows::Keeper>>,
    #[cfg(target_os = "linux")]
    x11: voltip_overlay::x11::Stacker,
    #[cfg(target_os = "linux")]
    x11_keeper: Mutex<Option<voltip_overlay::x11::Keeper>>,
}

/// Put the pill on screen back above the other windows, on every show and every phase of a take,
/// without taking the focus. Windows: the top of the topmost windows, kept there while it shows.
/// macOS: the status window level, ordered to the front without activating the app (another
/// application's full-screen Space takes only a non-activating panel, docs/dictation.md §32.3).
/// Linux: on top of the X11 stacking order, kept there while it shows (pure Wayland: the
/// compositor's choice). A failure is logged and the pill shows wherever it is.
fn keep_on_top<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    let Some(stacking) = app.try_state::<PillStacking>() else { return };
    #[cfg(target_os = "windows")]
    {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as isize;
        if !voltip_overlay::windows::raise(hwnd) {
            tracing::warn!("overlay raise refused");
        }
        let mut keeper = stacking.keeper.lock();
        if keeper.is_none() {
            match voltip_overlay::windows::Keeper::start(hwnd) {
                Ok(started) => *keeper = Some(started),
                Err(e) => tracing::warn!(error = %e, "overlay keeper not started"),
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = &stacking;
        let target = window.clone();
        if let Err(e) = window.run_on_main_thread(move || match target.ns_window() {
            Ok(ns_window) => voltip_overlay::macos::raise(ns_window),
            Err(e) => tracing::warn!(error = %e, "overlay window handle unavailable"),
        }) {
            tracing::warn!(error = %e, "overlay raise not scheduled");
        }
    }
    #[cfg(target_os = "linux")]
    {
        use raw_window_handle::{HasWindowHandle as _, RawWindowHandle};
        // tao's keep-above request again (`_NET_WM_STATE_ABOVE`), for a window manager that let it go.
        if let Err(e) = window.set_always_on_top(true) {
            tracing::debug!(error = %e, "overlay keep-above request failed");
        }
        let xid = window.window_handle().ok().and_then(|handle| match handle.as_raw() {
            RawWindowHandle::Xlib(xlib) => u32::try_from(xlib.window).ok(),
            _ => None,
        });
        if let Some(xid) = xid {
            if let Err(e) = stacking.x11.raise(xid) {
                tracing::debug!(error = %e, "overlay restack failed");
            }
            let mut keeper = stacking.x11_keeper.lock();
            if keeper.is_none() {
                match voltip_overlay::x11::Keeper::start(xid) {
                    Ok(started) => *keeper = started,
                    Err(e) => tracing::debug!(error = %e, "overlay keeper not started"),
                }
            }
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let _ = (stacking, window);
}

/// The pill is hidden: nothing keeps it on top any more (the Windows keeper's hooks and the X11
/// keeper's connection go).
fn let_go<R: Runtime>(app: &AppHandle<R>) {
    let Some(stacking) = app.try_state::<PillStacking>() else { return };
    #[cfg(target_os = "windows")]
    drop(stacking.keeper.lock().take());
    #[cfg(target_os = "linux")]
    drop(stacking.x11_keeper.lock().take());
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let _ = stacking;
}

/// Whether the pill shows the learn notice (docs/dictation.md §35): the core says it is on the
/// pill (`shown`, so never over a take or its result), and the pill is not off.
pub fn learned_wanted(phase: &DictationPhase, notice: Option<&voltip_core::LearnNotice>, placement: OverlayPlacement) -> bool {
    placement != OverlayPlacement::Off && *phase == DictationPhase::Idle && notice.is_some_and(|n| n.shown)
}

/// Show or take away the learn notice after its state changed.
fn apply_learned<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge) {
    let state = bridge.state();
    let place = PillPlace::of(&state.settings);
    if learned_wanted(&state.dictation.phase, state.learn_notice.as_ref(), place.placement) {
        if let Err(e) = show_fixed(app, LEARNED_STATE, &place) {
            tracing::warn!(error = %e, "overlay learn notice failed");
        }
    } else if app.try_state::<OverlaySlot>().is_some_and(|slot| slot.current() == LEARNED_STATE) {
        hide(app);
    }
}

/// Keep the pill in step with `UiEvent::Dictation` for as long as the bridge lives.
pub fn follow_dictation<R: Runtime>(app: AppHandle<R>, bridge: Bridge) {
    let mut events = bridge.events();
    tauri::async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(UiEvent::Dictation(status)) => apply_phase(&app, &status, &PillPlace::of(&bridge.state().settings)),
                Ok(UiEvent::LearnNotice { .. }) => apply_learned(&app, &bridge),
                Ok(UiEvent::Settings(settings)) if settings.overlay == OverlayPlacement::Off => {
                    switched_off(&app, &bridge.state().dictation, &PillPlace::of(&settings));
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // Catch up from the cached state rather than replaying stale phases.
                    let state = bridge.state();
                    apply_phase(&app, &state.dictation, &PillPlace::of(&state.settings));
                    apply_learned(&app, &bridge);
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

/// A work area in logical pixels: left, top, width, height.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WorkArea {
    /// Left edge.
    pub left: f64,
    /// Top edge.
    pub top: f64,
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
}

/// Where the pill window goes in `area` for `placement`: centred, [`OVERLAY_EDGE_MARGIN`] from the
/// bottom or the top edge; `None` for `off`.
pub fn pill_origin(area: WorkArea, placement: OverlayPlacement) -> Option<(f64, f64)> {
    let x = area.left + (area.width - OVERLAY_WIDTH) / 2.0;
    match placement {
        OverlayPlacement::Bottom => Some((x, area.top + area.height - OVERLAY_HEIGHT - OVERLAY_EDGE_MARGIN)),
        OverlayPlacement::Top => Some((x, area.top + OVERLAY_EDGE_MARGIN)),
        OverlayPlacement::Off => None,
    }
}

/// Where the pill goes for `place` (docs/dictation.md §38), and the room around it: where it was
/// dragged to, in physical pixels on its monitor (the primary one when that is not connected), else
/// the placement's spot on the primary monitor; `None` for `off`.
fn spot<R: Runtime>(app: &AppHandle<R>, place: &PillPlace) -> Option<Spot> {
    if place.placement == OverlayPlacement::Off {
        return None;
    }
    let prefers = Grows::of(place.placement);
    let on = |screen: &Screen, (x, y): (i32, i32)| {
        let (width, height) = pill_size_at(screen.scale);
        let area = shell_places_windows().then_some(screen.work_area);
        Spot { base: Rect { x, y, width, height }, area, scale: screen.scale, prefers }
    };
    let position = match app.try_state::<OverlaySlot>() {
        Some(slot) => slot.position_with(place.position.as_ref()),
        None => place.position.clone(),
    };
    if let Some(position) = position {
        let (screens, primary) = (screens(app), primary_screen(app));
        if let Some(screen) = pill_drag::screen_named(position.monitor.as_deref(), &screens, primary.as_ref()) {
            // The window's size on that monitor, not on the one it is on now: 480×64 at 100 % is
            // 720×96 at 150 %.
            return Some(on(screen, pill_drag::origin_for(&position, pill_size_at(screen.scale), screen.work_area)));
        }
    }
    let Some(screen) = primary_screen(app) else {
        // No monitor reported (headless X server without RandR): the screen's origin.
        let scale = app.get_webview_window(OVERLAY_LABEL).and_then(|window| window.scale_factor().ok()).unwrap_or(1.0);
        let (width, height) = pill_size_at(scale);
        return Some(Spot { base: Rect { x: 0, y: 0, width, height }, area: None, scale, prefers });
    };
    placement_point(screen.work_area, screen.scale, place.placement).map(|at| on(&screen, at))
}

/// Put the pill at `place`, its window as tall as the page asked for; `false` for `off`. A pill in
/// the user's hand is not moved back (docs/dictation.md §38).
fn put_pill<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>, place: &PillPlace) -> bool {
    let Some(spot) = spot(app, place) else { return false };
    if let Some(slot) = app.try_state::<OverlaySlot>() {
        *slot.place.lock() = place.clone();
        if slot.dragging() {
            return true;
        }
    }
    settle(app, window, &spot);
    true
}

/// The pill goes to `spot`: move and size its window for the height the page asked for, and tell
/// the page when it ends up with another extent than the one it knows. The window is set on the
/// main thread, from the newest target there is by then: a request of the page and a show that
/// cross each other end with the later one's.
fn settle<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>, spot: &Spot) {
    let Some(slot) = app.try_state::<OverlaySlot>() else { return };
    let news = slot.extent.lock().settle(spot);
    let (handle, target) = (app.clone(), window.clone());
    if let Err(e) = window.run_on_main_thread(move || {
        let Some(slot) = handle.try_state::<OverlaySlot>() else { return };
        let to = slot.extent.lock().target();
        let Some((rect, scale)) = to else { return };
        if let Err(e) = put_window(&target, rect, scale) {
            tracing::warn!(error = %e, ?rect, "overlay window not placed");
            return;
        }
        // Every status of a take comes through here; only a new rectangle is written down.
        let before = slot.placed.lock().replace(rect);
        if before != Some(rect) {
            tracing::debug!(?rect, scale, visible = PillSurface::is_visible(&target), "overlay window placed");
        }
    }) {
        tracing::warn!(error = %e, "overlay placement not scheduled");
    }
    if let Some(extent) = news {
        tracing::debug!(?extent, "overlay extent");
        if let Err(e) = window.emit_to(OVERLAY_LABEL, OVERLAY_EXTENT_EVENT, extent) {
            tracing::warn!(error = %e, "overlay extent not sent");
        }
    }
}

/// Give the pill's window its rectangle (physical pixels, on a monitor of `scale`) in one step, so
/// that a window growing over the pill never shows with one edge moved and not the other. Main
/// thread. It does not activate the window or change what it is above.
#[cfg(target_os = "windows")]
fn put_window<R: Runtime>(window: &tauri::WebviewWindow<R>, rect: Rect, scale: f64) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    if voltip_overlay::windows::place(hwnd.0 as isize, (rect.x, rect.y), (rect.width, rect.height), scale) { Ok(()) } else { Err("refused".into()) }
}

/// [`put_window`]: AppKit counts in points.
#[cfg(target_os = "macos")]
fn put_window<R: Runtime>(window: &tauri::WebviewWindow<R>, rect: Rect, scale: f64) -> Result<(), String> {
    let points = |v: f64| v / scale;
    let (origin, size) = ((points(rect.x.into()), points(rect.y.into())), (points(rect.width.into()), points(rect.height.into())));
    voltip_overlay::macos::place(window.ns_window().map_err(|e| e.to_string())?, origin, size);
    Ok(())
}

/// [`put_window`]: GTK counts in units of its own whole-number scale. The window's limits are its
/// size, which the user cannot change; a window on screen gets its place and its size in one
/// request to the X server. Without the direct request GTK moves it first and sizes it with the
/// next frame.
#[cfg(target_os = "linux")]
fn put_window<R: Runtime>(window: &tauri::WebviewWindow<R>, rect: Rect, _scale: f64) -> Result<(), String> {
    use gtk::gdk;
    use gtk::prelude::{BinExt as _, GtkWindowExt as _, WidgetExt as _};
    let window = window.gtk_window().map_err(|e| e.to_string())?;
    let factor = window.scale_factor().max(1);
    let (x, y) = (rect.x / factor, rect.y / factor);
    let units = |v: u32| i32::try_from(v).unwrap_or(i32::MAX) / factor;
    let (width, height) = (units(rect.width), units(rect.height));
    // The page asks for no size, and GTK makes a fixed window with nothing to size it by 200 high.
    if let Some(content) = window.child() {
        content.set_size_request(width, height);
    }
    let fixed = gdk::Geometry::new(width, height, width, height, 0, 0, 0, 0, 0.0, 0.0, gdk::Gravity::NorthWest);
    let limits = gdk::WindowHints::MIN_SIZE | gdk::WindowHints::MAX_SIZE;
    window.set_geometry_hints(None::<&gtk::Window>, Some(&fixed), limits);
    window.resize(width, height);
    match window.window() {
        Some(surface) if window.is_mapped() => {
            // GTK sends the limits with its next frame: until then a window manager would hold the
            // request to the old size.
            surface.set_geometry_hints(&fixed, limits);
            surface.move_resize(x, y, width, height);
        }
        _ => window.move_(x, y),
    }
    Ok(())
}

/// [`put_window`] elsewhere: the two steps the window has.
#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn put_window<R: Runtime>(window: &tauri::WebviewWindow<R>, rect: Rect, _scale: f64) -> Result<(), String> {
    window
        .set_size(tauri::PhysicalSize::new(rect.width, rect.height))
        .and_then(|()| window.set_position(tauri::PhysicalPosition::new(rect.x, rect.y)))
        .map_err(|e| e.to_string())
}

/// The place where the pill comes up next, by the settings; the one it was shown at last while there
/// are none.
fn place_in_force<R: Runtime>(app: &AppHandle<R>, slot: &OverlaySlot) -> PillPlace {
    app.try_state::<Bridge>().map_or_else(|| slot.place.lock().clone(), |bridge| PillPlace::of(&bridge.state().settings).in_force())
}

/// The page needs a window of `height` logical pixels (docs/dictation.md §39.10): the pill stays
/// where it is and the window grows away from it. The answer is what the window has from now on, on
/// screen or not: a show that changed its height would come up with what the page had drawn for the
/// old one, at the top of a window that grew upwards, and the pill would drop to its place a moment
/// later. A pill in the user's hand keeps its window, and the page hears of the new one once it is
/// let go ([`OVERLAY_EXTENT_EVENT`]).
pub fn resize<R: Runtime>(app: &AppHandle<R>, height: f64) -> PillExtent {
    let Some(slot) = app.try_state::<OverlaySlot>() else { return Extent::default().told() };
    slot.extent.lock().ask(height);
    if slot.dragging() {
        return slot.extent.lock().told();
    }
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return slot.extent.lock().expect(None) };
    let Some(spot) = spot(app, &place_in_force(app, &slot)) else { return slot.extent.lock().expect(None) };
    // The answer tells the page; no event has to.
    let told = slot.extent.lock().expect(Some(&spot));
    settle(app, &window, &spot);
    told
}

/// The size of the pill's window in physical pixels on a monitor of `scale`, with the pill alone.
pub fn pill_size_at(scale: f64) -> (u32, u32) {
    (pill_extent::physical(OVERLAY_WIDTH, scale), pill_extent::physical(OVERLAY_HEIGHT, scale))
}

/// Where the pill window goes for `placement` on a work area (physical pixels) of a monitor of
/// `scale`, in physical pixels: the spot [`pill_origin`] gives in logical pixels, converted with
/// that monitor's own scale. Before 2026-12-01 the logical spot was handed to the window, which
/// converts with the scale of the monitor it is on: after a drag to a monitor of another scale,
/// 底部 put the pill off every screen (review of 2026-12-01).
pub fn placement_point(area: Rect, scale: f64, placement: OverlayPlacement) -> Option<(i32, i32)> {
    let logical = WorkArea {
        left: f64::from(area.x) / scale,
        top: f64::from(area.y) / scale,
        width: f64::from(area.width) / scale,
        height: f64::from(area.height) / scale,
    };
    let (x, y) = pill_origin(logical, placement)?;
    // Screen coordinates are far inside i32.
    #[allow(clippy::cast_possible_truncation)]
    let physical = |v: f64| (v * scale).round() as i32;
    Some((physical(x), physical(y)))
}

/// The pill's position on the primary monitor's work area for `placement`, in logical pixels: where
/// the prewarmed window is first made.
fn placement_origin<R: Runtime>(app: &AppHandle<R>, placement: OverlayPlacement) -> Option<(f64, f64)> {
    let Ok(Some(monitor)) = app.primary_monitor() else {
        // No monitor reported (headless X server without RandR): the window's own origin.
        return (placement != OverlayPlacement::Off).then_some((0.0, 0.0));
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    pill_origin(
        WorkArea {
            left: f64::from(area.position.x) / scale,
            top: f64::from(area.position.y) / scale,
            width: f64::from(area.size.width) / scale,
            height: f64::from(area.size.height) / scale,
        },
        placement,
    )
}

/// The monitors as the drag sees them (docs/dictation.md §38).
fn screens<R: Runtime>(app: &AppHandle<R>) -> Vec<Screen> {
    app.available_monitors().unwrap_or_default().iter().map(screen_of).collect()
}

fn primary_screen<R: Runtime>(app: &AppHandle<R>) -> Option<Screen> {
    app.primary_monitor().ok().flatten().as_ref().map(screen_of)
}

fn screen_of(monitor: &tauri::Monitor) -> Screen {
    let area = monitor.work_area();
    let (at, size) = (monitor.position(), monitor.size());
    Screen {
        name: monitor.name().cloned(),
        bounds: Rect { x: at.x, y: at.y, width: size.width, height: size.height },
        work_area: Rect { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height },
        scale: monitor.scale_factor(),
    }
}

/// Whether the pill can be dragged in this session, and why (docs/dictation.md §38): on Windows,
/// and on Linux when GTK draws on X11; a pure Wayland session cannot place its windows, and on
/// macOS a press on the pill would bring Voltip to the front (user decision 2026-12-01: not this
/// round).
pub fn movable_here() -> (bool, &'static str) {
    static HERE: std::sync::OnceLock<(bool, &'static str)> = std::sync::OnceLock::new();
    *HERE.get_or_init(session_can_place_the_pill)
}

/// [`movable_here`], worked out once from the platform and, on Linux, the display GTK opens.
fn session_can_place_the_pill() -> (bool, &'static str) {
    #[cfg(target_os = "windows")]
    let here = (true, "windows");
    #[cfg(target_os = "linux")]
    let here = if voltip_platform::linux::gtk_opens_wayland(std::env::var_os("WAYLAND_DISPLAY").as_deref(), std::env::var_os("GDK_BACKEND").as_deref()) {
        (false, "wayland")
    } else {
        (true, "x11")
    };
    #[cfg(target_os = "macos")]
    let here = (false, "macos");
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let here = (false, "unsupported");
    here
}

/// Whether the shell decides where its windows are: a Wayland compositor places them itself.
pub(crate) fn shell_places_windows() -> bool {
    movable_here() != (false, "wayland")
}

/// The phases of one drag of the pill (`overlay_drag`, docs/dictation.md §38).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DragPhase {
    /// The pointer moved 4 px on the pill: the point under it is held.
    Start,
    /// The pointer moved (at most once a frame): the held point goes under it.
    Move,
    /// The pointer was let go: the window goes inside its monitor's work area, and the place is saved.
    End,
}

/// One message of a drag of the pill (docs/dictation.md §38). The `overlay_drag` command is not
/// async, so its messages run on the main thread in the order they come and the window moves at
/// once. The shell reads the cursor itself (physical pixels) for each move and the end; the
/// webview says only, at the start, where on its page the pointer was pressed (`pressed`, device
/// pixels), so the point held does not depend on how far the pointer had gone by the time the
/// shell heard of the drag (the X11 smoke on CI, 2026-12-03).
pub fn drag<R: Runtime>(app: &AppHandle<R>, phase: DragPhase, id: u64, seq: u64, pressed: Option<(f64, f64)>) {
    let Some(slot) = app.try_state::<OverlaySlot>() else { return };
    if !slot.movable() {
        tracing::debug!(?phase, id, seq, "overlay drag: not movable in this session");
        return;
    }
    let Some(window) = app.get_webview_window(OVERLAY_LABEL) else { return };
    let now = Instant::now();
    let (cursor, size) = match (window.cursor_position(), window.outer_size()) {
        (Ok(cursor), Ok(size)) => ((cursor.x, cursor.y), (size.width, size.height)),
        (cursor, size) => {
            tracing::debug!(?phase, cursor = ?cursor.err(), size = ?size.err(), "overlay drag: no cursor or window size");
            return;
        }
    };
    tracing::debug!(?phase, id, seq, ?cursor, ?size, "overlay drag");
    match phase {
        DragPhase::Start => {
            // A pill already gone (it went blank before the drag began) is not dragged.
            if !window.is_visible().unwrap_or(false) {
                tracing::debug!(id, "overlay drag: the pill is not on screen");
                return;
            }
            let Ok(origin) = window.outer_position() else { return };
            let page = window.inner_position().unwrap_or(origin);
            let pressed = pill_drag::pressed_on_page(pressed, (page.x, page.y), cursor);
            let started = Drag::start(id, seq, pressed, (page.x, page.y), (origin.x, origin.y), size, now);
            let watching = slot.drag.lock().replace(started).is_some();
            if !watching {
                watch_drag(app.clone());
            }
        }
        DragPhase::Move | DragPhase::End => {
            let moved = slot.drag.lock().as_mut().filter(|drag| drag.id == id).and_then(|drag| drag.follow(seq, cursor, size, now));
            if let Some((x, y)) = moved
                && let Err(e) = move_held(&window, (x, y))
            {
                tracing::debug!(error = %e, "overlay drag: the window did not move");
            }
            if phase == DragPhase::End {
                finish_drag(app, Some(id));
            }
        }
    }
}

/// Move the window under the pointer, its size as it is. GTK is asked directly: tao hands a move to
/// a queue, and one from the drag's end would undo where the pill settles.
fn move_held<R: Runtime>(window: &tauri::WebviewWindow<R>, (x, y): (i32, i32)) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{GtkWindowExt as _, WidgetExt as _};
        let window = window.gtk_window()?;
        let factor = window.scale_factor().max(1);
        window.move_(x / factor, y / factor);
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    window.set_position(tauri::PhysicalPosition::new(x, y))
}

/// End the drag (`id`'s, or whichever runs): the pill goes inside the work area of the monitor
/// under its centre, its place is saved, the window takes the height the page asked for there, and
/// a hide that waited for the drag happens.
fn finish_drag<R: Runtime>(app: &AppHandle<R>, id: Option<u64>) {
    let Some(slot) = app.try_state::<OverlaySlot>() else { return };
    let Some((session, pending_hide)) = slot.end_drag(id) else { return };
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL)
        && let Ok(size) = window.outer_size()
    {
        let size = (size.width, size.height);
        let (screens, primary) = (screens(app), primary_screen(app));
        // The pill in the window: what is kept is its place, whatever the window's height.
        let grew = slot.extent.lock().told().grows;
        let held = (size.0, pill_size_at(window.scale_factor().unwrap_or(1.0)).1.min(size.1));
        let pill = pill_extent::pill_in(session.origin, size, grew, held);
        if let Some(screen) = pill_drag::screen_under(pill, held, &screens, primary.as_ref()) {
            let (width, height) = pill_size_at(screen.scale);
            let (x, y) = pill_drag::clamp_origin(pill, (width, height), screen.work_area);
            let position = pill_drag::position_of((x, y), (width, height), screen.work_area, screen.name.clone());
            *slot.dropped.lock() = Some(Dropped::new(position.clone(), Instant::now()));
            let place = place_in_force(app, &slot);
            *slot.place.lock() = PillPlace { position: Some(position.clone()), ..place.clone() };
            let base = Rect { x, y, width, height };
            settle(app, &window, &Spot { base, area: Some(screen.work_area), scale: screen.scale, prefers: Grows::of(place.placement) });
            if let Some(bridge) = app.try_state::<Bridge>().map(|bridge| bridge.inner().clone()) {
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = bridge.set_overlay_position(Some(position)).await {
                        tracing::warn!(error = %e, "the place the pill was dragged to was not saved");
                    }
                });
            }
        }
    }
    if pending_hide {
        hide(app);
    }
}

/// Let go of a drag without keeping its place: the pill was switched off.
fn cancel_drag<R: Runtime>(app: &AppHandle<R>) {
    if let Some(slot) = app.try_state::<OverlaySlot>() {
        slot.drag.lock().take();
        slot.pending_hide.store(false, Ordering::SeqCst);
    }
}

/// The pill's page loaded (again): a drag it was in the middle of is over.
pub fn page_loaded<R: Runtime>(app: &AppHandle<R>) {
    finish_drag(app, None);
}

/// End a drag that hears nothing ([`pill_drag::DRAG_IDLE_LIMIT`], [`pill_drag::DRAG_LIMIT`]): its
/// `end` was lost, and the pill must not stay up for good.
fn watch_drag<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let Some((id, deadline)) = app.try_state::<OverlaySlot>().and_then(|slot| slot.drag.lock().as_ref().map(|drag| (drag.id, drag.deadline()))) else {
                return;
            };
            tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
            let expired =
                app.try_state::<OverlaySlot>().is_some_and(|slot| slot.drag.lock().as_ref().is_some_and(|drag| drag.id == id && drag.expired(Instant::now())));
            if expired {
                tracing::info!("overlay drag: nothing heard, the drag ends where the pill is");
                finish_drag(&app, Some(id));
                return;
            }
        }
    });
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use std::cell::Cell;

    use super::*;

    /// The pill window as Windows treated it in issue #287 (kirocodex's isolated run of the official
    /// 0.3.1 on Windows Server 2025, 2026-12-01, `overlay-repro-product-isolation.log` and
    /// `dwm-no-invalidate.result` in evidence.zip 36b8b032…): the window keeps its transparency
    /// through any number of shows and hides; once dwm.exe restarted, its transparent area is black
    /// on every later show (rounds 33–132), a repaint does not help, and the blur-behind applied again
    /// to the same window brings the transparency back (round 133 on).
    struct FakePill {
        visible: Cell<bool>,
        transparent: Cell<bool>,
        restores: Cell<u32>,
    }

    impl FakePill {
        fn new() -> Self {
            Self { visible: Cell::new(false), transparent: Cell::new(true), restores: Cell::new(0) }
        }

        /// dwm.exe restarted: the new one composes the window's transparent area black.
        fn window_manager_restarted(&self) {
            self.transparent.set(false);
        }

        /// The shell hid the window ([`hide`]).
        fn hide(&self, slot: &OverlaySlot) {
            self.visible.set(false);
            slot.hidden();
        }
    }

    impl PillSurface for FakePill {
        fn restore_transparency(&self) -> bool {
            self.restores.set(self.restores.get() + 1);
            self.transparent.set(true);
            true
        }

        fn is_visible(&self) -> bool {
            self.visible.get()
        }

        fn show(&self) -> tauri::Result<()> {
            self.visible.set(true);
            Ok(())
        }
    }

    /// Issue #287: after dwm.exe restarted, every later show of the pill drew a black 480×64 frame
    /// around it until Voltip restarted. A show gives the window its transparency again.
    #[test]
    fn regression_a_show_after_a_window_manager_restart_restores_the_transparency() {
        let (slot, pill) = (OverlaySlot::default(), FakePill::new());
        reveal(&pill, &slot, "listening", true).unwrap();
        pill.hide(&slot);
        pill.window_manager_restarted();
        reveal(&pill, &slot, "listening", true).unwrap();
        assert!(pill.visible.get());
        assert!(pill.transparent.get(), "the pill shown after dwm.exe restarted has a black frame (#287)");
        pill.hide(&slot);
        reveal(&pill, &slot, "inserted", true).unwrap();
        assert!(pill.transparent.get(), "and so does every later show");
    }

    /// Issue #287, dwm.exe restarting while the pill shows: the take's next state gives the window
    /// its transparency again, without waiting for the next take.
    #[test]
    fn regression_a_new_state_on_a_visible_pill_restores_the_transparency() {
        let (slot, pill) = (OverlaySlot::default(), FakePill::new());
        reveal(&pill, &slot, "listening", true).unwrap();
        pill.window_manager_restarted();
        reveal(&pill, &slot, "processing", true).unwrap();
        assert!(pill.transparent.get(), "the take's next state still has the black frame (#287)");
    }

    /// The live preview updates the listening pill up to every 80 ms (`PARTIAL_THROTTLE`): those
    /// updates leave the window's transparency alone; each show and each new state applies it once.
    #[test]
    fn updates_within_one_state_do_not_apply_the_transparency_again() {
        let (slot, pill) = (OverlaySlot::default(), FakePill::new());
        for _ in 0..5 {
            reveal(&pill, &slot, "listening", true).unwrap();
        }
        assert_eq!(pill.restores.get(), 1, "the show applies it, the updates of the same state do not");
        reveal(&pill, &slot, "processing", true).unwrap();
        reveal(&pill, &slot, "processing", true).unwrap();
        assert_eq!(pill.restores.get(), 2);
        pill.hide(&slot);
        reveal(&pill, &slot, "processing", true).unwrap();
        assert_eq!(pill.restores.get(), 3, "a show after a hide applies it again, in the same state too");
    }

    /// `VOLTIP_DEV_OPAQUE_OVERLAY=1` (debug builds): the window was made opaque, so it is left alone.
    #[test]
    fn the_opaque_debug_window_never_gets_the_transparency() {
        let (slot, pill) = (OverlaySlot::default(), FakePill::new());
        reveal(&pill, &slot, "listening", false).unwrap();
        reveal(&pill, &slot, "processing", false).unwrap();
        assert_eq!(pill.restores.get(), 0);
        assert!(pill.visible.get());
    }

    /// A `Done` of `text` pasted at the cursor; `closes` as 写入后保留提示 says (docs/dictation.md §2).
    fn pasted(closes: bool) -> DictationPhase {
        DictationPhase::Done {
            text: "你好".into(),
            raw_text: "你好".into(),
            chars: 2,
            via: voltip_core::dictation::Via::Paste,
            refined: false,
            duration_ms: 900,
            asr_ms: 300,
            refine_ms: None,
            refine_error: None,
            refine_failure: None,
            mode: voltip_core::dictation::OutputMode::WholeTake,
            segments: None,
            live_error: None,
            clipboard_code: None,
            check: None,
            timing: None,
            rest: None,
            closes,
        }
    }

    /// docs/dictation.md §2: with 写入后保留提示 off the pill closes as the take went in: the shell
    /// hides it on that `Done`, as on `Idle`, the pill off or not. Kept, it shows 已写入.
    #[test]
    fn a_done_the_pill_closes_at_once_hides_it() {
        let place = PillPlace { placement: OverlayPlacement::Bottom, position: None };
        assert_eq!(pill_for(&pasted(true)), None);
        assert_eq!(shown_at(&pasted(true), TakeKind::Dictation, &place), None);
        assert_eq!(shown_at(&pasted(true), TakeKind::Edit, &place), None, "a voice edit that went in");
        assert_eq!(pill_for(&pasted(false)), Some("inserted"));
        assert_eq!(shown_at(&pasted(false), TakeKind::Dictation, &place), Some(place.in_force()));
        assert_eq!(pill_for(&DictationPhase::Idle), None);
        // §28.5, §35.6: until the core is idle, 1.5 s on (`CLOSED_DONE_DWELL`), 复制上一条结果
        // copies without its flash and a learn notice waits, as they did behind the 已写入 of the
        // default 1.5 s before.
        let notice = voltip_core::LearnNotice { id: 1, outcome: voltip_core::LearnOutcome::NoSelection, shown: true, accepted: None, undone: None };
        for closes in [true, false] {
            assert!(!copied_flash_wanted(&pasted(closes), OverlayPlacement::Bottom), "closes: {closes}");
            assert!(!learned_wanted(&pasted(closes), Some(&notice), OverlayPlacement::Bottom), "closes: {closes}");
        }
    }

    /// docs/dictation.md §28: 复制上一条结果 flashes the pill only between takes, never over a take
    /// under way or a card still on screen, and never with the pill off.
    #[test]
    fn the_copied_flash_shows_only_between_takes() {
        assert!(copied_flash_wanted(&DictationPhase::Idle, OverlayPlacement::Bottom));
        assert!(copied_flash_wanted(&DictationPhase::Idle, OverlayPlacement::Top));
        assert!(!copied_flash_wanted(&DictationPhase::Idle, OverlayPlacement::Off));
        assert!(!copied_flash_wanted(&DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false }, OverlayPlacement::Bottom));
        assert!(!copied_flash_wanted(&DictationPhase::CANCELLED, OverlayPlacement::Bottom), "a finished take is still on screen");
    }

    /// docs/dictation.md §35: the learn notice is on the pill only once the core shows it (never
    /// over a take or its result) and with the pill on.
    #[test]
    fn the_learn_notice_shows_only_when_the_core_shows_it_between_takes() {
        let notice =
            |shown| voltip_core::LearnNotice { id: 1, outcome: voltip_core::LearnOutcome::NoMatch { context: true }, shown, accepted: None, undone: None };
        let shown = notice(true);
        assert!(learned_wanted(&DictationPhase::Idle, Some(&shown), OverlayPlacement::Bottom));
        assert!(!learned_wanted(&DictationPhase::Idle, Some(&notice(false)), OverlayPlacement::Bottom), "waiting behind a result");
        assert!(!learned_wanted(&DictationPhase::Idle, None, OverlayPlacement::Bottom));
        assert!(!learned_wanted(&DictationPhase::Idle, Some(&shown), OverlayPlacement::Off));
        assert!(!learned_wanted(&DictationPhase::CANCELLED, Some(&shown), OverlayPlacement::Top), "a take's result has the pill");
    }

    /// 2026-11-01: hiding waits a frame; a take that showed the pill in that frame (its first phase
    /// right after the previous take's idle) must keep it, and a hide with no show since still hides.
    #[test]
    fn regression_a_show_after_a_hide_began_keeps_the_pill() {
        let slot = OverlaySlot::default();
        let ticket = slot.hide_ticket();
        assert!(slot.may_hide(ticket), "nothing was shown since the hide began");
        let ticket = slot.hide_ticket();
        slot.shown();
        assert!(!slot.may_hide(ticket), "the next take showed the pill while the hide waited");
        assert!(slot.may_hide(slot.hide_ticket()), "a later hide, with no show after it, hides");
    }

    /// docs/dictation.md §38: the pill must not vanish in the user's hand. A hide while a drag runs
    /// is put off and done when it ends; with no drag, a hide goes ahead.
    #[test]
    fn a_hide_while_the_pill_is_held_waits_for_the_end_of_the_drag() {
        let slot = OverlaySlot::default();
        assert!(!slot.put_off_hide(), "no drag: the hide goes ahead");
        let now = std::time::Instant::now();
        *slot.drag.lock() = Some(pill_drag::Drag::start(1, 0, (10.0, 10.0), (0, 0), (0, 0), (480, 64), now));
        assert!(slot.dragging());
        assert!(slot.put_off_hide(), "held: the hide waits");
        assert!(slot.pending_hide.load(Ordering::SeqCst));
        slot.drag.lock().take();
        assert!(!slot.put_off_hide(), "let go: hides go ahead again");
    }

    /// Review of 2026-12-01: a hide put off by a drag must not hide the pill of a take started while
    /// the pill was held (it showed since), and the end of the drag takes the put-off hide with it.
    #[test]
    fn regression_a_show_while_the_pill_is_held_cancels_the_hide_it_put_off() {
        let slot = OverlaySlot::default();
        let now = std::time::Instant::now();
        *slot.drag.lock() = Some(pill_drag::Drag::start(4, 0, (10.0, 10.0), (0, 0), (0, 0), (480, 64), now));
        assert!(slot.put_off_hide(), "the take went idle while the pill was held");
        slot.shown();
        let (session, pending) = slot.end_drag(Some(4)).expect("the drag");
        assert_eq!(session.id, 4);
        assert!(!pending, "the new take's pill would be hidden when it is let go");
        assert!(slot.end_drag(None).is_none(), "ended once");
        *slot.drag.lock() = Some(pill_drag::Drag::start(5, 0, (10.0, 10.0), (0, 0), (0, 0), (480, 64), now));
        assert!(slot.put_off_hide());
        assert!(slot.end_drag(Some(9)).is_none(), "another drag's end leaves this one");
        assert_eq!(slot.end_drag(Some(5)).map(|(_, pending)| pending), Some(true), "nothing showed since: the hide happens");
    }

    /// Review of 2026-12-01: after a drag to a monitor of another scale, 顶部 / 底部 handed the window
    /// a logical spot worked out with the primary monitor's scale, and the window converted it with
    /// its own: at 150 % on the other monitor, 底部 put the pill off every screen. The spot is
    /// converted with the primary monitor's own scale.
    #[test]
    fn regression_the_placement_spot_is_in_the_primary_monitors_own_pixels() {
        let hd = Rect { x: 0, y: 0, width: 1920, height: 1040 };
        assert_eq!(placement_point(hd, 1.0, OverlayPlacement::Bottom), Some((720, 952)));
        let at_150 = Rect { x: 0, y: 0, width: 2880, height: 1560 };
        assert_eq!(placement_point(at_150, 1.5, OverlayPlacement::Bottom), Some((1080, 1428)), "720,952 logical at 150 %");
        assert_eq!(placement_point(at_150, 1.5, OverlayPlacement::Top), Some((1080, 36)));
        assert_eq!(placement_point(hd, 1.0, OverlayPlacement::Off), None);
        assert_eq!(pill_size_at(1.0), (480, 64));
        assert_eq!(pill_size_at(1.5), (720, 96));
        assert_eq!(pill_size_at(1.25), (600, 80));
    }

    /// docs/dictation.md §38: the next phase after a drag comes before the core saved the place, and
    /// must not put the pill back; once the settings carry the place, they decide again.
    #[test]
    fn the_place_a_drag_ended_at_wins_until_the_settings_carry_it() {
        let slot = OverlaySlot::default();
        let saved = OverlayPosition { monitor: None, x: 1, y: 1 };
        assert_eq!(slot.position_with(Some(&saved)), Some(saved.clone()), "no drag: the settings");
        let dropped = OverlayPosition { monitor: Some("DELL U2720Q".into()), x: 2_500, y: 9_000 };
        *slot.dropped.lock() = Some(Dropped::new(dropped.clone(), std::time::Instant::now()));
        assert_eq!(slot.position_with(None), Some(dropped.clone()), "the core has not saved it yet");
        assert_eq!(slot.position_with(Some(&saved)), Some(dropped.clone()), "an older place");
        assert_eq!(slot.position_with(Some(&dropped)), Some(dropped.clone()), "saved");
        assert_eq!(slot.position_with(None), None, "from then on the settings decide: a placement chosen since");
    }

    /// The place comes from the settings: the placement, and where the pill was dragged.
    #[test]
    fn the_pill_place_is_the_settings_placement_and_dragged_place() {
        let position = OverlayPosition { monitor: None, x: 3, y: 4 };
        let settings = Settings { overlay: OverlayPlacement::Top, overlay_position: Some(position.clone()), ..Settings::default() };
        assert_eq!(PillPlace::of(&settings), PillPlace { placement: OverlayPlacement::Top, position: Some(position) });
        assert_eq!(PillPlace::of(&Settings::default()), PillPlace::default());
    }

    /// With the pill off nothing of a take is shown but the answer to a question: that is what the
    /// question was asked for, and it used to go to the history alone. It goes where the user dragged
    /// the pill, or to the bottom; the take after it, and closing it, leave nothing on screen again.
    /// A dictation that failed is one of the things not shown: only a question or a translation
    /// leaves a hint (the next test).
    #[test]
    fn regression_a_pill_that_is_off_shows_a_questions_answer_and_nothing_else() {
        use voltip_core::dictation::ProcessingStage;
        let replied =
            DictationPhase::Replied { question: "几点开会".into(), text: "十点。".into(), truncated: false, replacement: false, language: None };
        let phases = [
            DictationPhase::Idle,
            DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false },
            DictationPhase::Processing { stage: ProcessingStage::Refining, started_at: 1, stage_started_at: 1, preview: None },
            DictationPhase::Failed { code: voltip_core::FailureCode::Refine, message: "x".into(), text: Some("几点开会".into()) },
            DictationPhase::CANCELLED,
        ];
        let position = OverlayPosition { monitor: None, x: 3, y: 4 };
        for position in [None, Some(position)] {
            let off = PillPlace { placement: OverlayPlacement::Off, position: position.clone() };
            for phase in &phases {
                assert_eq!(shown_at(phase, TakeKind::Dictation, &off), None, "{phase:?}");
            }
            assert_eq!(shown_at(&replied, TakeKind::Ask, &off), Some(PillPlace { placement: OverlayPlacement::Bottom, position: position.clone() }));
            for placement in [OverlayPlacement::Bottom, OverlayPlacement::Top] {
                let on = PillPlace { placement, position: position.clone() };
                assert_eq!(shown_at(&DictationPhase::Idle, TakeKind::Ask, &on), None);
                for phase in phases.iter().skip(1).chain([&replied]) {
                    assert_eq!(shown_at(phase, TakeKind::Dictation, &on), Some(on.clone()), "{phase:?}");
                }
            }
        }
    }

    /// docs/dictation.md §39.10: with the pill off only an answer and a hint come up, at the bottom or
    /// where the user dragged the pill. The hidden window waited at the place of the last pill, for
    /// one at the top at the wrong end: the first answer was drawn there and then jumped.
    #[test]
    fn regression_a_pill_that_is_off_waits_where_an_answer_comes_up() {
        let replied =
            DictationPhase::Replied { question: "几点开会".into(), text: "十点。".into(), truncated: false, replacement: false, language: None };
        for position in [None, Some(OverlayPosition { monitor: None, x: 3, y: 4 })] {
            let at = |placement| PillPlace { placement, position: position.clone() };
            assert_eq!(at(OverlayPlacement::Off).in_force(), at(OverlayPlacement::Bottom));
            for placement in [OverlayPlacement::Off, OverlayPlacement::Bottom, OverlayPlacement::Top] {
                assert_eq!(shown_at(&replied, TakeKind::Ask, &at(placement)), Some(at(placement).in_force()), "{placement:?}");
            }
        }
    }

    /// Right Alt held on the way to a second key, or as part of another application's shortcut,
    /// brought up the pill of a dictation (docs/dictation.md §13.1). It waits until the press says
    /// what it is for; whatever comes next shows as it always did.
    #[test]
    fn regression_the_pill_stays_away_until_the_press_says_what_it_is_for() {
        let place = PillPlace { placement: OverlayPlacement::Bottom, position: None };
        let listening = DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false };
        let known = DictationStatus::dictation(listening, 3);
        let undecided = DictationStatus { undecided: true, ..known.clone() };
        assert_eq!(shown_for(&undecided, &place), None);
        assert_eq!(shown_for(&known, &place), Some(place.clone()));
        assert_eq!(shown_for(&DictationStatus { kind: TakeKind::Ask, ..known }, &place), Some(place));
    }

    /// With the pill off, a question or a translation that came to nothing left no sign at all: the
    /// text the user waited for never came, and nothing said why. One line says so, once for a take,
    /// where the answer would be; what else happens in such a take stays out of sight.
    #[test]
    fn regression_a_pill_that_is_off_says_that_a_question_or_a_translation_failed() {
        let failed = DictationPhase::Failed { code: voltip_core::FailureCode::Translate, message: "x".into(), text: Some("几点开会".into()) };
        let off = PillPlace { placement: OverlayPlacement::Off, position: Some(OverlayPosition { monitor: None, x: 3, y: 4 }) };
        let at = PillPlace { placement: OverlayPlacement::Bottom, position: off.position.clone() };
        for kind in TakeKind::ALL {
            let told = matches!(kind, TakeKind::Translate | TakeKind::Ask | TakeKind::TranslateSelection);
            assert_eq!(hint_wanted(&failed, kind, OverlayPlacement::Off), told, "{kind:?}");
            assert_eq!(shown_at(&failed, kind, &off), told.then(|| at.clone()), "{kind:?}");
            assert_eq!(shown_at(&DictationPhase::CANCELLED, kind, &off), None, "{kind:?}: the user cancelled it");
            assert!(!hint_wanted(&failed, kind, OverlayPlacement::Bottom), "{kind:?}: a pill that is on has the card");
        }
        // The line goes after its own time; the card that leads to an AI service stays the core's.
        assert!(!has_a_button(&failed));
        for code in [voltip_core::FailureCode::AskUnavailable, voltip_core::FailureCode::TranslateUnavailable] {
            assert!(has_a_button(&DictationPhase::Failed { code, message: "x".into(), text: None }), "{code:?}");
        }
        let slot = OverlaySlot::default();
        assert!(slot.first_hint(7));
        assert!(!slot.first_hint(7), "the same failure again");
        assert!(slot.first_hint(8), "the next take's");
    }

    /// Settings › 外观 › 悬浮胶囊 (2026-09-27): the saved placement decides where the shell puts
    /// the pill window, and `off` shows none (it used to live in the webview's localStorage only).
    #[test]
    fn the_pill_goes_where_the_placement_says() {
        let area = WorkArea { left: 100.0, top: 30.0, width: 1280.0, height: 770.0 };
        let x = 100.0 + (1280.0 - OVERLAY_WIDTH) / 2.0;
        assert_eq!(pill_origin(area, OverlayPlacement::Bottom), Some((x, 30.0 + 770.0 - OVERLAY_HEIGHT - OVERLAY_EDGE_MARGIN)));
        assert_eq!(pill_origin(area, OverlayPlacement::Top), Some((x, 30.0 + OVERLAY_EDGE_MARGIN)));
        assert_eq!(pill_origin(area, OverlayPlacement::Off), None);
        assert_eq!(OverlayPlacement::default(), OverlayPlacement::Bottom);
    }
}

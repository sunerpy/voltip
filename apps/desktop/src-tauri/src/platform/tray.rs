//! The tray icon (macOS menu bar / Windows notification area, docs/dictation.md §15.4): the app
//! mark with a badge that follows the dictation phase (drawn by `voltip_platform::tray`), and a
//! menu in the UI's language: 打开 Voltip, 复制上一条结果 (docs/dictation.md §28; greyed out until
//! there is a result, and it never opens the main window), the AI 润色 submenu (the switch and every
//! preset, docs/dictation.md §21), 设置…, 检查更新… (only when the build has an update source) and
//! 退出 Voltip. On Windows a left click (or a double click) shows the main window and a right click
//! opens the menu. On macOS a click opens the menu once the system's double-click interval has
//! passed, and a double click shows the main window instead (user request 2026-09-30,
//! `voltip_platform::tray::ClickSeries`); a right click, or a press through accessibility
//! (VoiceOver, the keyboard's way into the menu bar), opens the menu at once. The menu is rebuilt
//! when the language, the engine settings or the custom presets change.

use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter as _, Manager as _, Runtime};
use voltip_core::EngineSettingsPatch;
use voltip_core::ui::UiEvent;
use voltip_platform::HostOs;
use voltip_platform::tray::{
    MenuSync, TRAY_POLISH_ID, TRAY_POLISH_TOGGLE_ID, TrayAction, TrayGlyph, TrayLocale, TrayPolish, TrayPolishAction, TrayStyle, polish_menu_label,
    polish_toggle_label, render_tray_icon, tray_icon_size, tray_preset_id, tray_tooltip,
};
use voltip_tauri_bridge::{Bridge, UiCommand};

use super::glyph_for;

/// Tray icon id (one per process).
pub const TRAY_ID: &str = "voltip-tray";
/// Event to the main window for a menu entry the webview completes once the window is up
/// (`{ "action": "settings" | "update" | "feedback" }`, `TrayAction::webview_action`).
pub const TRAY_EVENT: &str = crate::MAIN_REQUEST_EVENT;

#[derive(Clone, Copy, Debug, Serialize)]
struct TrayRequest {
    action: &'static str,
}

/// What the icon and the menu show. Managed as Tauri state once the tray is up.
pub struct TrayState {
    shown: Mutex<Shown>,
    /// The menu shown, rebuilt in the order the rebuilds read the state (`MenuSync`).
    menu: MenuSync<MenuModel>,
    /// macOS: a left click waiting to become a double click.
    clicks: Mutex<voltip_platform::tray::ClickSeries>,
    /// The clock of `clicks`.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    started: std::time::Instant,
    /// The changes made while the menu is open.
    #[cfg(target_os = "macos")]
    held: voltip_platform::tray::HeldChanges<Box<dyn FnOnce() + Send>>,
    /// A take has left a result for 复制上一条结果 since the app started (the core keeps it until
    /// the app quits).
    has_last: AtomicBool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Shown {
    glyph: TrayGlyph,
    locale: TrayLocale,
}

/// What the menu lists; a change rebuilds it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct MenuModel {
    locale: TrayLocale,
    updater: bool,
    polish: TrayPolish,
    /// 复制上一条结果 has something to copy.
    has_last: bool,
}

/// The menu for `model`: the entries in `TrayAction` order with the AI 润色 submenu after
/// 复制上一条结果, and a separator before 退出 Voltip. The presets are check items of which the
/// current one is checked (menus have no radio items). 复制上一条结果 is greyed out without a result.
fn build_menu<R: Runtime>(app: &AppHandle<R>, model: &MenuModel) -> tauri::Result<Menu<R>> {
    let locale = model.locale;
    let toggle = CheckMenuItem::with_id(app, TRAY_POLISH_TOGGLE_ID, polish_toggle_label(locale), true, model.polish.enabled, None::<&str>)?;
    let rule = PredefinedMenuItem::separator(app)?;
    let presets = model
        .polish
        .presets
        .iter()
        .map(|preset| CheckMenuItem::with_id(app, tray_preset_id(&preset.id), &preset.label, true, preset.checked, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let mut polish_items: Vec<&dyn IsMenuItem<R>> = vec![&toggle, &rule];
    polish_items.extend(presets.iter().map(|item| item as &dyn IsMenuItem<R>));
    let polish = Submenu::with_id_and_items(app, TRAY_POLISH_ID, polish_menu_label(locale), true, &polish_items)?;
    let items = TrayAction::ALL
        .into_iter()
        .filter(|a| a.shown(model.updater))
        .map(|action| {
            let enabled = action != TrayAction::CopyLast || model.has_last;
            Ok((action, MenuItem::with_id(app, action.id(), action.label(locale), enabled, None::<&str>)?))
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let separator = PredefinedMenuItem::separator(app)?;
    let mut entries: Vec<&dyn IsMenuItem<R>> = Vec::new();
    for (action, item) in &items {
        if *action == TrayAction::Quit {
            entries.push(&separator);
        }
        entries.push(item);
        if *action == TrayAction::CopyLast {
            entries.push(&polish);
        }
    }
    Menu::with_items(app, &entries)
}

fn image(glyph: TrayGlyph) -> Image<'static> {
    let os = HostOs::current();
    let size = tray_icon_size(os, super::small_icon_size());
    Image::new_owned(render_tray_icon(glyph, size, TrayStyle::for_host(os)), size, size)
}

/// Create the tray icon and its menu in `locale` with the AI 润色 submenu `polish`; `updater`
/// adds 检查更新….
pub fn install<R: Runtime>(app: &AppHandle<R>, locale: TrayLocale, updater: bool, polish: TrayPolish) -> tauri::Result<()> {
    let model = MenuModel { locale, updater, polish, has_last: false };
    let menu = build_menu(app, &model)?;
    let macos = cfg!(target_os = "macos");
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(image(TrayGlyph::Idle))
        .icon_as_template(macos)
        .tooltip(tray_tooltip(TrayGlyph::Idle, locale))
        .menu(&menu)
        // The left button is ours everywhere (macOS: `left_click` opens the menu itself after the
        // double-click interval); a right click opens the menu at once.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event: MenuEvent| {
            let id = event.id().as_ref();
            if let Some(action) = TrayAction::from_id(id) {
                run(app, action);
            } else if let Some(action) = TrayPolishAction::from_id(id) {
                run_polish(app, action);
            } else {
                tracing::warn!(id, "tray menu event for no entry");
            }
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => left_click(tray),
            // The menu opens at once: a left click waiting to open it opens nothing.
            TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Down, .. } => {
                if let Some(state) = tray.app_handle().try_state::<TrayState>() {
                    state.clicks.lock().cancel();
                }
            }
            // Windows only (tray-icon); the first click of it has already shown the window.
            TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                tracing::info!("tray double click: main window");
                crate::show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;
    #[cfg(target_os = "macos")]
    open_menu_on_press(&tray);
    #[cfg(not(target_os = "macos"))]
    let _ = tray;
    app.manage(TrayState {
        shown: Mutex::new(Shown { glyph: TrayGlyph::Idle, locale }),
        menu: MenuSync::new(model),
        clicks: Mutex::new(voltip_platform::tray::ClickSeries::default()),
        started: std::time::Instant::now(),
        #[cfg(target_os = "macos")]
        held: voltip_platform::tray::HeldChanges::default(),
        has_last: AtomicBool::new(false),
    });
    tracing::info!(?locale, updater, "tray icon installed");
    Ok(())
}

/// A left click on the icon. Windows: the main window comes up. macOS: the click waits for the
/// system's double-click interval (`ClickSeries`); a second click within it shows the main window,
/// otherwise the menu opens when the wait ends.
fn left_click<R: Runtime>(tray: &TrayIcon<R>) {
    #[cfg(target_os = "macos")]
    {
        use voltip_platform::tray::ClickStep;
        let app = tray.app_handle();
        let Some(state) = app.try_state::<TrayState>() else { return };
        let interval = double_click_interval_ms();
        let now = u64::try_from(state.started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let step = state.clicks.lock().click(now, interval);
        match step {
            ClickStep::OpenWindow => {
                tracing::info!("tray double click: main window");
                crate::show_main_window(app);
            }
            ClickStep::Wait { generation, after_ms } => {
                let app = app.clone();
                let tray = tray.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(after_ms)).await;
                    let open = app.try_state::<TrayState>().is_some_and(|state| state.clicks.lock().expire(generation));
                    if !open {
                        return;
                    }
                    tracing::info!(after_ms, "tray click: menu");
                    // On the main thread, so no runtime worker waits for the user.
                    if let Err(e) = app.run_on_main_thread(move || open_menu(&tray)) {
                        tracing::warn!(error = %e, "tray menu did not open after a click");
                    }
                });
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        tracing::info!("tray click: main window");
        crate::show_main_window(tray.app_handle());
    }
}

/// Open the menu and return when it closes (AppKit tracks it in a loop of its own, in which the rest
/// of the app goes on). On the main thread, where `with_inner_tray_icon` runs inline. The changes of
/// the tray made meanwhile come after it (`HeldChanges`).
#[cfg(target_os = "macos")]
fn open_menu<R: Runtime>(tray: &TrayIcon<R>) {
    let state = tray.app_handle().try_state::<TrayState>();
    if let Some(state) = &state {
        state.held.opened();
    }
    if let Err(e) = tray.with_inner_tray_icon(|inner| inner.show_menu()) {
        tracing::warn!(error = %e, "tray menu did not open");
    }
    for change in state.iter().flat_map(|state| state.held.closed()) {
        change();
    }
}

/// Change the tray: at once, or on macOS on the main thread and once its menu is closed (`open_menu`),
/// where a failure is logged only.
fn change<R: Runtime>(tray: &TrayIcon<R>, what: &'static str, apply: impl FnOnce(&TrayIcon<R>) -> tauri::Result<()> + Send + 'static) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let changed = {
        let tray = tray.clone();
        let app = tray.app_handle().clone();
        app.clone().run_on_main_thread(move || {
            let apply: Box<dyn FnOnce() + Send> = Box::new(move || {
                if let Err(e) = apply(&tray) {
                    tracing::warn!(error = %e, what, "tray change failed");
                }
            });
            let now = match app.try_state::<TrayState>() {
                Some(state) => state.held.offer(apply),
                None => Some(apply),
            };
            if let Some(apply) = now {
                apply();
            }
        })
    };
    #[cfg(not(target_os = "macos"))]
    let changed = apply(tray);
    changed.inspect_err(|e| tracing::warn!(error = %e, what, "tray change failed"))
}

/// The user's double-click interval (System Settings › Mouse / Trackpad), in milliseconds, kept to
/// a sane range.
#[cfg(target_os = "macos")]
fn double_click_interval_ms() -> u64 {
    std::time::Duration::try_from_secs_f64(objc2_app_kit::NSEvent::doubleClickInterval())
        .ok()
        .and_then(|interval| u64::try_from(interval.as_millis()).ok())
        .unwrap_or(500)
        .clamp(150, 2000)
}

/// macOS: a press of the status item through accessibility opens the menu, as it did before
/// tray-icon 0.25.1. That version attaches the menu to the status item only while it shows it
/// (tauri-apps/tray-icon#365, against clicks macOS 27 swallowed), so the press, which AppKit turns
/// into the button's action, found neither a menu nor an action: VoiceOver and the keyboard opened
/// nothing, and CI's tray smoke timed out waiting for the menu (2026-11-07). The button's action
/// now opens it. Clicks never reach the action: tray-icon's view over the button takes them.
#[cfg(target_os = "macos")]
fn open_menu_on_press<R: Runtime>(tray: &TrayIcon<R>) {
    // The app, not the tray: the target outlives a tray that goes away, and must not keep it.
    let app = tray.app_handle().clone();
    let attached = tray.with_inner_tray_icon(move |inner| {
        let (Some(mtm), Some(item)) = (objc2::MainThreadMarker::new(), inner.ns_status_item()) else { return false };
        press::attach(&item, mtm, move || open_menu_now(&app))
    });
    match attached {
        Ok(true) => {}
        Ok(false) => tracing::warn!("tray: the status item has no button to press"),
        Err(e) => tracing::warn!(error = %e, "tray: the status item's press is not wired"),
    }
}

/// The status item was pressed: the menu opens, unless it is showing already (AppKit presses the
/// button itself to show it, and tray-icon attaches the menu for exactly that time).
#[cfg(target_os = "macos")]
fn open_menu_now<R: Runtime>(app: &AppHandle<R>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    // A click waiting to open the menu opens nothing.
    if let Some(state) = app.try_state::<TrayState>() {
        state.clicks.lock().cancel();
    }
    // On the main thread (the button's action), where `with_inner_tray_icon` runs inline.
    let closed = tray.with_inner_tray_icon(|inner| {
        let (Some(mtm), Some(item)) = (objc2::MainThreadMarker::new(), inner.ns_status_item()) else { return false };
        !press::showing(&item, mtm)
    });
    match closed {
        Ok(true) => {
            tracing::info!("tray press: menu");
            open_menu(&tray);
        }
        Ok(false) => {}
        Err(e) => tracing::warn!(error = %e, "tray menu did not open after a press"),
    }
}

/// The target of the status item's button (`open_menu_on_press`).
#[cfg(target_os = "macos")]
mod press {
    #![allow(unsafe_code)]

    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject};
    use objc2::{DefinedClass as _, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::NSStatusItem;

    pub struct Ivars {
        open: Box<dyn Fn()>,
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements, and `Press` does not implement Drop.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "VoltipTrayPress"]
        #[ivars = Ivars]
        pub struct Press;

        impl Press {
            #[unsafe(method(press:))]
            fn press(&self, _sender: Option<&AnyObject>) {
                (self.ivars().open)();
            }
        }
    );

    thread_local! {
        /// The buttons' targets, which AppKit does not retain: kept for the life of the process, so
        /// a button can never call a released one (one per tray installed). Main thread only.
        static TARGETS: RefCell<Vec<Retained<Press>>> = const { RefCell::new(Vec::new()) };
    }

    /// Make the button of `item` call `open` when pressed; false when the item has no button.
    pub fn attach(item: &NSStatusItem, mtm: MainThreadMarker, open: impl Fn() + 'static) -> bool {
        let Some(button) = item.button(mtm) else { return false };
        let target = Press::alloc(mtm).set_ivars(Ivars { open: Box::new(open) });
        // SAFETY: NSObject's `init`, on an allocated instance whose ivars are set.
        let target: Retained<Press> = unsafe { msg_send![super(target), init] };
        let object: &AnyObject = &target;
        // SAFETY: `TARGETS` keeps the target alive for as long as the button can call it, and
        // `press:` takes the sender and returns nothing, as an action does.
        unsafe {
            button.setTarget(Some(object));
            button.setAction(Some(sel!(press:)));
        }
        TARGETS.with(|targets| targets.borrow_mut().push(target));
        true
    }

    /// The status item shows its menu now.
    pub fn showing(item: &NSStatusItem, mtm: MainThreadMarker) -> bool {
        item.menu(mtm).is_some()
    }
}

/// An AI 润色 entry: the switch flipped or the preset chosen and nothing else, through the
/// bridge like the webview's own `settings_patch_engines`; the core's `settings` event redraws the
/// menu. The OS flips a check item on its own when clicked, so the menu is also redrawn from the
/// settings as they are (choosing the preset in use changes nothing, and nothing else redraws it).
fn run_polish<R: Runtime>(app: &AppHandle<R>, action: TrayPolishAction<'_>) {
    let Some(bridge) = app.try_state::<Bridge>() else { return };
    let bridge = bridge.inner().clone();
    let state = bridge.state();
    let engines = &state.settings.engines;
    match super::tray_polish_engines(engines, action) {
        Some(next) => {
            tracing::info!(?action, "tray menu polish");
            let sent = EngineSettingsPatch::between(engines, &next)
                .and_then(|patch| bridge.dispatch(UiCommand::SettingsPatchEngines { patch }).map_err(|e| e.to_string()));
            if let Err(e) = sent {
                tracing::warn!(error = %e, ?action, "tray polish entry not applied");
            }
        }
        None => tracing::warn!(?action, "tray polish entry names no preset"),
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { sync(&app, &bridge, true) });
}

/// A menu entry: every one but 复制上一条结果 and 退出 brings the main window up first; the webview
/// finishes the ones that open a dialog.
pub fn run<R: Runtime>(app: &AppHandle<R>, action: TrayAction) {
    tracing::info!(?action, "tray menu");
    if action == TrayAction::Quit {
        app.exit(0);
        return;
    }
    if !action.opens_window() {
        crate::copy_last::run(app, "tray");
        return;
    }
    crate::show_main_window(app);
    if let Some(action) = action.webview_action()
        && let Err(e) = app.emit_to(crate::MAIN_WINDOW, TRAY_EVENT, TrayRequest { action })
    {
        tracing::warn!(error = %e, action, "tray request not delivered");
    }
}

/// `RunEvent::Reopen` (macOS Dock click / `open -a`): put the tray back when it is missing (the
/// install failed at launch) and wire it to the running core again. Nothing to do before the core
/// is up or when the tray exists.
pub fn ensure_installed<R: Runtime>(app: &AppHandle<R>) {
    if app.tray_by_id(TRAY_ID).is_some() {
        return;
    }
    let Some(bridge) = app.try_state::<Bridge>() else { return };
    let bridge = bridge.inner().clone();
    let updater = app.try_state::<std::sync::Arc<crate::update::UpdateSlot>>().is_some_and(|slot| slot.enabled());
    let state = bridge.state();
    let locale = super::tray_locale(state.settings.locale);
    match install(app, locale, updater, super::tray_polish(&state, locale)) {
        Ok(()) => follow_dictation(app.clone(), bridge),
        Err(e) => tracing::warn!(error = %e, "tray icon reinstall failed"),
    }
}

/// Redraw what changed: the badge for `glyph`, the tooltip for `locale`. A missing tray (install
/// failed) is not an error worth more than a debug line.
fn show<R: Runtime>(app: &AppHandle<R>, next: Shown) {
    let (Some(tray), Some(state)) = (app.tray_by_id(TRAY_ID), app.try_state::<TrayState>()) else {
        tracing::debug!(?next, "no tray icon to update");
        return;
    };
    let previous = std::mem::replace(&mut *state.shown.lock(), next);
    if previous.glyph != next.glyph {
        // `set_icon` alone would drop the template flag on macOS (the mark turns black on a dark
        // menu bar); the combined call keeps it and falls back to `set_icon` elsewhere.
        let _ = change(&tray, "icon", move |tray| tray.set_icon_with_as_template(Some(image(next.glyph)), cfg!(target_os = "macos")));
    }
    if previous != next {
        let _ = change(&tray, "tooltip", move |tray| tray.set_tooltip(Some(tray_tooltip(next.glyph, next.locale))));
    }
}

/// The badge for `glyph`.
pub fn set_glyph<R: Runtime>(app: &AppHandle<R>, glyph: TrayGlyph) {
    let Some(state) = app.try_state::<TrayState>() else { return };
    let current = *state.shown.lock();
    show(app, Shown { glyph, ..current });
}

/// The menu for the bridge's state (its language, the AI 润色 switch and the presets) and the
/// tooltip's language: rebuilt when it changed, or always with `force`. The state is read,
/// compared and installed under the menu's lock, so a rebuild that read an older state never
/// installs its menu after a newer one (`MenuSync`).
fn sync<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, force: bool) {
    let (Some(tray), Some(tray_state)) = (app.tray_by_id(TRAY_ID), app.try_state::<TrayState>()) else { return };
    // A failure is logged where it happens; the menu shown stays as it was and the next change
    // tries again.
    let _ = tray_state.menu.sync(
        force,
        |shown| {
            let state = bridge.state();
            let locale = super::tray_locale(state.settings.locale);
            let has_last = tray_state.has_last.load(Ordering::Relaxed);
            MenuModel { locale, updater: shown.updater, polish: super::tray_polish(&state, locale), has_last }
        },
        |next| {
            let current = *tray_state.shown.lock();
            show(app, Shown { locale: next.locale, ..current });
            let menu = build_menu(app, next).inspect_err(|e| tracing::warn!(error = %e, "tray menu rebuild failed"))?;
            let (locale, polish) = (next.locale, next.polish.enabled);
            change(&tray, "menu", move |tray| {
                tray.set_menu(Some(menu))?;
                tracing::info!(?locale, polish, "tray menu rebuilt");
                Ok(())
            })
        },
    );
}

/// Keep the badge in step with `UiEvent::Dictation` for as long as the bridge lives (the same
/// subscription shape as `overlay::follow_dictation`), and the menu with the language, the engine
/// settings and the custom presets.
pub fn follow_dictation<R: Runtime>(app: AppHandle<R>, bridge: Bridge) {
    let mut events = bridge.events();
    tauri::async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(UiEvent::Dictation(status)) => {
                    set_glyph(&app, glyph_for(&status.phase));
                    // docs/dictation.md §28: the first result makes 复制上一条结果 usable.
                    if voltip_core::last_result::result_text(&status.phase).is_some()
                        && app.try_state::<TrayState>().is_some_and(|state| !state.has_last.swap(true, Ordering::Relaxed))
                    {
                        sync(&app, &bridge, false);
                    }
                }
                Ok(UiEvent::Settings(_) | UiEvent::State(_) | UiEvent::Presets { .. }) => sync(&app, &bridge, false),
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    set_glyph(&app, glyph_for(&bridge.state().dictation.phase));
                    sync(&app, &bridge, false);
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

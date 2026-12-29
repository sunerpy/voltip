//! Platform facts for the shell (docs/dictation.md §15, §18): the three query commands
//! `permissions_status` / `permissions_request` / `inject_preflight`, the tray, the
//! foreground-application probe the core asks when a take starts ([`PlatformProbe`]), and on Linux
//! the graphics environment set before the first window (`graphics`, §14.8).
//!
//! The decisions live in `voltip-platform` (pure tables, tested on every host); this module only
//! collects the facts the OS hands out. Each `#[cfg]` branch answers with the same wire types, so
//! the webview and `tests/ipc.rs` see one contract on Linux, macOS and Windows.

pub mod focus;
#[cfg(target_os = "linux")]
pub mod graphics;
#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod tray;
#[cfg(target_os = "windows")]
pub mod windows;

use tauri::{AppHandle, Manager as _, Runtime};
use voltip_core::ui::UiState;
use voltip_core::{BuiltinPreset, DictationPhase, EngineSettings, ForegroundApp, ForegroundProbe, Locale, PresetId};
use voltip_platform::keychain::posix_message_language;
use voltip_platform::tray::{CloseAction, TrayGlyph, TrayLocale, TrayPolish, TrayPolishAction, TrayPreset, builtin_preset_label};
use voltip_tauri_bridge::Bridge;

use crate::app_names::AppNames;

pub use voltip_platform::{HostOs, InjectDecision, InjectPreflight, Permission, PermissionReport, PermissionState};

/// The tray glyph for a dictation phase (docs/dictation.md §15.4): the disc while the microphone is
/// open, the dotted ring while the pipeline runs, the plain ring otherwise (including the `done` /
/// `answered` / `failed` / `cancelled` dwell and a question's answer on screen). Compiled on every
/// host so the match is checked against the core's enum even where no tray exists.
pub const fn glyph_for(phase: &DictationPhase) -> TrayGlyph {
    match phase {
        DictationPhase::Listening { .. } => TrayGlyph::Listening,
        DictationPhase::Processing { .. } => TrayGlyph::Processing,
        DictationPhase::Idle
        | DictationPhase::Done { .. }
        | DictationPhase::Answered { .. }
        | DictationPhase::Replied { .. }
        | DictationPhase::Failed { .. }
        | DictationPhase::Cancelled { .. } => TrayGlyph::Idle,
    }
}

/// Whether the shell uses Tauri’s native tray. Linux registers an SNI separately.
pub const TRAY_AVAILABLE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

/// The tray menu's language: `settings.locale`, with `system` resolved the way the webview
/// resolves `navigator.language` (the OS display language: `GetUserDefaultUILanguage` on Windows,
/// the first preferred language on macOS). Chinese when the OS cannot say.
pub fn tray_locale(locale: Locale) -> TrayLocale {
    locale.explicit().or_else(system_tray_locale).unwrap_or_default()
}

/// The OS display language for what the shell shows before the core has read the settings (the
/// keychain notice, docs/dictation.md §34): Windows' and macOS' as for the tray, elsewhere the
/// environment's message locale as gettext reads it ([`posix_message_language`]); English when the
/// OS names none, as in the C locale.
pub fn system_locale() -> TrayLocale {
    system_language().unwrap_or(TrayLocale::En)
}

/// The same, also for what a new install starts with (docs/dictation.md §39.5); `None` when the OS
/// names no language.
pub fn system_language() -> Option<TrayLocale> {
    system_tray_locale().or_else(|| posix_message_language(|name| std::env::var(name).ok()).map(|language| TrayLocale::for_language(&language)))
}

fn system_tray_locale() -> Option<TrayLocale> {
    #[cfg(target_os = "windows")]
    {
        Some(TrayLocale::for_windows_language_id(windows::ui_language_id()))
    }
    #[cfg(target_os = "macos")]
    {
        macos::preferred_language().map(|language| TrayLocale::for_language(&language))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

/// The tray's AI 润色 submenu for `state` (docs/dictation.md §21): the settings' switch and the
/// presets, the built-in ones ([`BuiltinPreset::listed`]) in the menu's language, then the custom
/// ones by their names.
pub fn tray_polish(state: &UiState, locale: TrayLocale) -> TrayPolish {
    let engines = &state.settings.engines;
    let current = engines.refine_preset;
    let builtin = BuiltinPreset::listed(current).into_iter().map(|preset| TrayPreset {
        id: preset.as_str().to_owned(),
        label: builtin_preset_label(preset.as_str(), locale).unwrap_or(preset.display_name()).to_owned(),
        checked: current == PresetId::Builtin(preset),
    });
    let custom = state.presets.iter().map(|preset| TrayPreset {
        id: preset.id.to_string(),
        label: preset.name.clone(),
        checked: current == PresetId::Custom(preset.id),
    });
    TrayPolish { enabled: engines.refine_enabled, presets: builtin.chain(custom).collect() }
}

/// The engine settings an AI 润色 entry asks for: the switch flipped, or the preset it names; the
/// rest as they are. `None` when the entry names no preset.
pub fn tray_polish_engines(engines: &EngineSettings, action: TrayPolishAction<'_>) -> Option<EngineSettings> {
    let mut next = engines.clone();
    match action {
        TrayPolishAction::Toggle => next.refine_enabled = !next.refine_enabled,
        TrayPolishAction::Preset(id) => next.refine_preset = PresetId::parse(id)?,
    }
    Some(next)
}

/// The notification area's small-icon size at the system DPI (Windows); `None` elsewhere.
pub fn small_icon_size() -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        windows::small_icon_size()
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// The main window's close button (the title bar's ×, Alt+F4, the red traffic light): hidden
/// when a recovery path is available, or minimised if the chosen background mode has none.
/// An explicit quit always exits. Without it the prewarmed pill
/// window would keep the process alive with no window left to show (user report 2026-09-28).
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::CloseRequested { api, .. } = event else { return };
    if window.label() != crate::MAIN_WINDOW {
        return;
    }
    let app = window.app_handle();
    match crate::startup::close_action(app) {
        CloseAction::Hide => {
            api.prevent_close();
            crate::main_window::close(app);
        }
        CloseAction::Quit => app.exit(0),
        CloseAction::Minimize => {
            api.prevent_close();
            if window.minimize().is_err() {
                let _ = window.show();
            }
        }
    }
}

pub(crate) fn tray_installed<R: Runtime>(app: &AppHandle<R>) -> bool {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        app.tray_by_id(tray::TRAY_ID).is_some()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        false
    }
}

/// One state per permission for the compiled host. Linux / other: everything `not_applicable`.
/// macOS: TCC through `tauri-plugin-macos-permissions`. Windows: the microphone consent store; the
/// two macOS-only permissions read `not_applicable`.
pub async fn permissions_status() -> PermissionReport {
    #[cfg(target_os = "macos")]
    {
        macos::permissions_status().await
    }
    #[cfg(target_os = "windows")]
    {
        windows::permissions_status()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        PermissionReport::not_applicable(HostOs::current())
    }
}

/// Ask the OS for `permission`: on macOS the system prompt (microphone; its settings page after a
/// refusal) or the Accessibility prompt that opens System Settings; on Windows the microphone privacy page
/// of Settings (Windows never prompts a desktop app). Everything else is an accepted no-op, so the
/// webview needs no platform branch.
pub async fn permissions_request(permission: Permission) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::permissions_request(permission).await
    }
    #[cfg(target_os = "windows")]
    {
        windows::permissions_request(permission)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        tracing::debug!(permission = permission.as_str(), "permissions_request is a no-op on this platform");
        Ok(())
    }
}

/// Whether an injection into the current foreground window would land (docs/dictation.md §15.3).
/// Windows compares token integrity levels and checks the input desktop; other hosts have no
/// UIPI and answer `proceed` with `checked: false`.
pub fn inject_preflight() -> InjectPreflight {
    #[cfg(target_os = "windows")]
    {
        windows::inject_preflight()
    }
    #[cfg(not(target_os = "windows"))]
    {
        InjectPreflight::not_applicable(HostOs::current())
    }
}

/// The desktop's foreground probe (docs/dictation.md §18.2): Win32 on Windows, AppKit on macOS,
/// X11 / XWayland on Linux (pure Wayland answers `None`); other hosts never answer. The core calls
/// it on a blocking thread when a take starts and waits at most `PROBE_DEADLINE`: a name the system
/// takes longer to tell ([`AppNames`]) leaves the answer with the probe's own.
pub struct PlatformProbe {
    names: AppNames,
    #[cfg(target_os = "linux")]
    x11: linux::X11Probe,
}

impl PlatformProbe {
    /// A probe for this host (nothing is opened until the first take) that calls the applications
    /// as `names` does.
    pub fn new(names: AppNames) -> Self {
        Self {
            names,
            #[cfg(target_os = "linux")]
            x11: linux::X11Probe::default(),
        }
    }
}

impl ForegroundProbe for PlatformProbe {
    fn foreground(&self) -> Result<Option<ForegroundApp>, String> {
        let asked = std::time::Instant::now();
        #[cfg(target_os = "windows")]
        let (app, image) = windows::foreground_app()?.unzip();
        #[cfg(target_os = "macos")]
        let (app, image) = (macos::foreground_app()?, None::<String>);
        #[cfg(target_os = "linux")]
        let (app, image) = (self.x11.foreground()?, None::<String>);
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        let (app, image) = (None, None::<String>);
        Ok(app.map(|app| self.names.name(app, image.as_deref(), asked.elapsed())))
    }
}

/// Call `wake` when the computer wakes from sleep and when the user's session becomes active again
/// (macOS; docs/dictation.md §29: the lone-key tap checks itself then). Windows hears both on the
/// hook thread itself; Linux needs neither.
pub fn on_wake(wake: impl Fn() + Send + Sync + 'static) {
    #[cfg(target_os = "macos")]
    macos::on_wake(wake);
    #[cfg(not(target_os = "macos"))]
    let _ = wake;
}

/// Build the native menu from the bridge's snapshot and hand its event stream to the tray.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn install_tray_menu(
    bridge: &Bridge,
    install: impl FnOnce(TrayLocale, TrayPolish) -> tauri::Result<()>,
) -> tauri::Result<tokio::sync::broadcast::Receiver<voltip_core::ui::UiEvent>> {
    // The bridge broadcasts the saved settings and presets once. Subscribe before reading
    // the snapshot so an update during native menu creation stays in the queue.
    let events = bridge.events();
    let state = bridge.state();
    let locale = tray_locale(state.settings.locale);
    install(locale, tray_polish(&state, locale))?;
    Ok(events)
}

/// The tray where this build has one (macOS / Windows, docs/dictation.md §15.4). A failed install
/// with `--start-hidden` would leave the user without any way back to the window (on macOS the
/// Dock icon is gone too under the `Accessory` policy, applied before the event loop started), so
/// that case restores the `Regular` policy and shows the window instead.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn install_tray<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, start_hidden: bool, updater: bool) {
    if let Err(e) = tray::install(app, bridge, updater) {
        tracing::warn!(error = %e, "tray icon not installed");
        if start_hidden {
            #[cfg(target_os = "macos")]
            if let Err(e) = app.set_activation_policy(tauri::ActivationPolicy::Regular) {
                tracing::warn!(error = %e, "activation policy fallback failed");
            }
            crate::show_main_window(app);
        }
    }
}

/// A menu entry: every one but 复制上一条结果 and 退出 brings the main window up first; the webview
/// finishes the ones that open a dialog.
pub fn run_tray_action<R: Runtime>(app: &AppHandle<R>, action: voltip_platform::tray::TrayAction) {
    use tauri::Emitter as _;
    use voltip_platform::tray::TrayAction;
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
        && let Err(e) = app.emit_to(crate::MAIN_WINDOW, crate::MAIN_REQUEST_EVENT, serde_json::json!({"action":action}))
    {
        tracing::warn!(error = %e, action, "tray request not delivered");
    }
}

/// Linux starts its StatusNotifierItem while checking login recovery.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn install_tray<R: Runtime>(_app: &AppHandle<R>, _bridge: &Bridge, _start_hidden: bool, _updater: bool) {}

/// Between `Builder::build` and `App::run` (docs/dictation.md §15.2): on macOS apply
/// `activation_policy_plan(start_hidden, TRAY_AVAILABLE)`; only a menu-bar launch drops the Dock
/// icon. The `setup` hook (tray install and its fallback) runs later, on the event loop's `Ready`.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn before_run<R: Runtime>(app: &mut tauri::App<R>, start_hidden: bool) {
    #[cfg(target_os = "macos")]
    {
        use voltip_platform::macos::{ActivationPolicy, PolicyTiming, activation_policy_plan};
        let plan = activation_policy_plan(start_hidden, TRAY_AVAILABLE);
        if plan.timing == PolicyTiming::BetweenBuildAndRun {
            app.set_activation_policy(match plan.policy {
                ActivationPolicy::Accessory => tauri::ActivationPolicy::Accessory,
                ActivationPolicy::Regular => tauri::ActivationPolicy::Regular,
            });
            tracing::info!(?plan, "activation policy applied");
        }
    }
}

/// The event-loop callback. On the way out the main window's size is kept (`main_window`), and the
/// size and place of an open settings window (`settings_place`). macOS `Reopen` (Dock click /
/// `open -a Voltip` while running): show the main window (it may be hidden or on another Space) and
/// put the tray back if it went missing; other hosts never emit it.
pub fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: &tauri::RunEvent) {
    match event {
        tauri::RunEvent::ExitRequested { .. } => {
            crate::main_window::keep(app);
            crate::settings_place::keep(app);
        }
        // The process ends right after this event, on Windows and macOS inside Tauri.
        tauri::RunEvent::Exit => {
            // Windows signs the user out or shuts down without the request before it.
            #[cfg(windows)]
            {
                crate::main_window::keep(app);
                crate::settings_place::keep(app);
            }
            tracing::info!("voltip ends");
            voltip_logs::flush();
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            crate::show_main_window(app);
            tray::ensure_installed(app);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn phase(json: serde_json::Value) -> DictationPhase {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn tray_glyph_follows_the_dictation_phase() {
        let table = [
            (serde_json::json!({ "phase": "idle" }), TrayGlyph::Idle),
            (serde_json::json!({ "phase": "listening", "started_at": 1 }), TrayGlyph::Listening),
            (serde_json::json!({ "phase": "listening", "started_at": 1, "locked": true }), TrayGlyph::Listening),
            (serde_json::json!({ "phase": "processing", "stage": "transcribing", "started_at": 1 }), TrayGlyph::Processing),
            (serde_json::json!({ "phase": "processing", "stage": "inserting", "started_at": 1 }), TrayGlyph::Processing),
            (
                serde_json::json!({ "phase": "done", "text": "x", "raw_text": "x", "chars": 1, "via": "paste", "refined": false, "duration_ms": 1, "asr_ms": 1 }),
                TrayGlyph::Idle,
            ),
            (serde_json::json!({ "phase": "processing", "stage": "commanding", "started_at": 1 }), TrayGlyph::Processing),
            (
                serde_json::json!({ "phase": "answered", "text": "x", "raw_text": "x", "duration_ms": 1, "asr_ms": 1, "answer": { "kind": { "type": "action_done" } } }),
                TrayGlyph::Idle,
            ),
            (serde_json::json!({ "phase": "failed", "code": "asr", "message": "x" }), TrayGlyph::Idle),
            (serde_json::json!({ "phase": "cancelled" }), TrayGlyph::Idle),
        ];
        for (json, glyph) in table {
            assert_eq!(glyph_for(&phase(json.clone())), glyph, "{json}");
        }
        assert_eq!(TRAY_AVAILABLE, cfg!(any(target_os = "macos", target_os = "windows")));
    }

    /// Intel Mac tray smoke, 2026-12-29: settings in force logged polish=false but the menu
    /// still checked Enable AI Polish. Run the core only while the native menu is being built.
    #[test]
    fn regression_tray_keeps_settings_that_arrive_during_install() {
        use voltip_core::ui::UiEvent;

        let dir = tempfile::tempdir().unwrap();
        let mut settings = voltip_core::Settings { relay_enabled: false, ..Default::default() };
        settings.engines.refine_enabled = false;
        voltip_core::SettingsStore::new(dir.path()).save(&settings).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let (bridge, mut first) = {
            let _guard = runtime.enter();
            let config = voltip_core::CoreConfig::new(dir.path().to_path_buf());
            Bridge::start_subscribed(config, std::sync::Arc::new(voltip_identity::MemorySecretStore::new()), voltip_core::dictation::fakes::ports()).unwrap()
        };
        let mut events = install_tray_menu(&bridge, |_, initial| {
            assert!(initial.enabled, "the menu starts with the default");
            runtime.block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(10), async { while !matches!(first.recv().await.unwrap(), UiEvent::Presets { .. }) {} })
                    .await
                    .unwrap();
            });
            assert!(!bridge.state().settings.engines.refine_enabled);
            Ok(())
        })
        .unwrap();
        bridge.shutdown();
        let mut queued = std::iter::from_fn(|| events.try_recv().ok());
        assert!(queued.any(|event| matches!(event, UiEvent::State(state) if !state.settings.engines.refine_enabled)), "the tray missed the saved setting");
        assert!(queued.any(|event| matches!(event, UiEvent::Presets { .. })));
    }

    /// docs/dictation.md §21: the tray's AI 润色 submenu lists every preset with the one in use
    /// checked, and its entries ask for the engine settings with only that one field changed.
    #[test]
    fn the_tray_polish_submenu_follows_the_settings_and_the_presets() {
        let weekly = voltip_core::CustomPreset {
            id: uuid::Uuid::parse_str("7e57ab1e-0b0e-4c0d-9e5e-7e57ab1e0b0e").unwrap(),
            name: "周报".into(),
            prompt: "整理成周报".into(),
            created_at_ms: 1,
            updated_at_ms: 1,
        };
        let mut state = UiState { presets: vec![weekly.clone()], ..UiState::default() };
        state.settings.engines.refine_preset = PresetId::Builtin(BuiltinPreset::Notes);
        let menu = tray_polish(&state, TrayLocale::ZhCn);
        assert!(menu.enabled);
        let labels: Vec<&str> = menu.presets.iter().map(|p| p.label.as_str()).collect();
        assert_eq!(labels, ["校对", "提示词优化", "要点整理", "书面语", "周报"]);
        let checked: Vec<&str> = menu.presets.iter().filter(|p| p.checked).map(|p| p.id.as_str()).collect();
        assert_eq!(checked, ["notes"]);
        // The built-in names in the menu's language are the core's names in Chinese.
        for preset in BuiltinPreset::ALL {
            assert_eq!(builtin_preset_label(preset.as_str(), TrayLocale::ZhCn), Some(preset.display_name()));
        }
        let traditional = tray_polish(&state, TrayLocale::ZhTw);
        let names: Vec<_> = traditional.presets.iter().map(|p| p.label.as_str()).collect();
        assert_eq!(names, ["校對", "提示詞最佳化", "重點整理", "書面語", "周报"]);
        assert_eq!(tray_polish(&state, TrayLocale::En).presets[0].label, "Proofread");
        state.settings.engines.refine_preset = PresetId::Custom(weekly.id);
        state.settings.engines.refine_enabled = false;
        let menu = tray_polish(&state, TrayLocale::En);
        assert!(!menu.enabled);
        assert_eq!(menu.presets.iter().filter(|p| p.checked).map(|p| p.label.as_str()).collect::<Vec<_>>(), ["周报"]);

        let engines = state.settings.engines.clone();
        let toggled = tray_polish_engines(&engines, TrayPolishAction::Toggle).unwrap();
        assert_eq!(toggled, EngineSettings { refine_enabled: true, ..engines.clone() });
        let chosen = tray_polish_engines(&engines, TrayPolishAction::Preset("translate")).unwrap();
        assert_eq!(chosen, EngineSettings { refine_preset: PresetId::Builtin(BuiltinPreset::Translate), ..engines.clone() });
        // One that is no longer offered stays in the menu while it is the settings' preset.
        state.settings.engines = chosen;
        let kept = tray_polish(&state, TrayLocale::ZhCn);
        assert_eq!(kept.presets.iter().map(|p| (p.label.as_str(), p.checked)).collect::<Vec<_>>()[4..], [("中英互译", true), ("周报", false)]);
        assert_eq!(tray_polish_engines(&engines, TrayPolishAction::Preset("casual")), None);
    }

    #[test]
    fn the_tray_menu_follows_the_locale_setting() {
        assert_eq!(tray_locale(Locale::ZhCn), TrayLocale::ZhCn);
        assert_eq!(tray_locale(Locale::ZhTw), TrayLocale::ZhTw);
        assert_eq!(tray_locale(Locale::En), TrayLocale::En);
        // `system`: the OS display language where the shell can read it; hosts without a tray
        // (Linux) fall back to Chinese.
        if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
            assert_eq!(tray_locale(Locale::System), TrayLocale::ZhCn);
            assert_eq!(small_icon_size(), None);
        }
    }

    #[tokio::test]
    async fn host_answers_match_the_leaf_crate_skeletons() {
        let report = permissions_status().await;
        assert_eq!(report.platform, HostOs::current());
        let preflight = inject_preflight();
        assert_eq!(preflight.platform, HostOs::current());
        if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
            assert_eq!(report, PermissionReport::not_applicable(HostOs::current()));
            assert_eq!(preflight, InjectPreflight::not_applicable(HostOs::current()));
            assert_eq!(permissions_request(Permission::Accessibility).await, Ok(()));
        }
    }
}

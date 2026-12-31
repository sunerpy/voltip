//! Voltip desktop shell: Tauri commands → [`voltip_tauri_bridge::Bridge`] → `voltip-core`.
//!
//! The shell owns nothing but wiring: identity, pairing and transport live in `voltip-core`;
//! the private key lives in the OS keychain via `KeyringSecretStore`. Everything except
//! [`run`] is generic over the Tauri runtime so `tests/ipc.rs` drives the real command layer on
//! `tauri::test::MockRuntime` without a window.

// `unsafe` is forbidden everywhere except `platform/windows.rs` (Win32 FFI for the injection
// preflight and the microphone consent store), `solo_key/windows.rs` (the low-level input hooks of
// the lone-key trigger), `exit.rs` (`_exit` on Linux), `platform/graphics.rs` (`set_var` on Linux,
// only while the process runs one thread), `keychain_handoff.rs` (Security.framework calls on
// macOS), `process_usage.rs` (this process's resource counters) and `platform/tray.rs`'s `press`
// (the target of the menu bar item's button on macOS). On those platforms the crate-level lint
// is `deny`, relaxed only where needed with `allow(unsafe_code)` and a SAFETY comment on every block.
#![cfg_attr(not(any(target_os = "windows", target_os = "linux", target_os = "macos")), forbid(unsafe_code))]
#![cfg_attr(any(target_os = "windows", target_os = "linux", target_os = "macos"), deny(unsafe_code))]
#![warn(missing_docs)]

use std::sync::Arc;

pub mod app_icons;
pub mod app_names;
pub mod audio;
pub mod backup;
pub mod cli;
pub mod copy_last;
pub mod dictation;
pub mod exit;
pub mod export;
pub mod imports;
/// In-app feedback (docs/feedback.md): the client lives in `voltip-cloud`, shared with the phone.
pub use voltip_cloud::feedback;
pub mod held;
pub mod hotkey;
#[cfg(target_os = "macos")]
pub mod keychain_handoff;
pub mod keychain_notice;
pub mod main_thread;
pub mod main_window;
pub mod overlay;
pub mod paste;
pub mod pill_clicks;
pub mod pill_drag;
pub mod pill_extent;
pub mod platform;
mod process_usage;
pub mod restart;
pub mod settings_place;
pub mod settings_window;
pub mod solo_key;
mod startup;
pub mod ui_guard;
pub mod update;

use tauri::{Emitter as _, Manager as _, Runtime};
use voltip_core::prompts::{PromptKind, StarMoment};
use voltip_core::ui::{GuidePage, ProjectLink, UI_EVENT_NAME, UiEvent, UiState, UpdateStatus};
use voltip_core::{
    Activation, AppRef, ConsolePage, CoreConfig, DictionaryDraft, EdgeSource, EngineSettings, EngineSettingsPatch, ImportMode, Locale, OverlayPlacement,
    PhoneTalkMode, PresetDraft, PreviewDraft, ProviderId, RefineReminder, RuleDraft, SceneDraft, ServiceKind, SiteId, SystemThemePair, TakeKind, ThemeId,
    VocabularyPreview,
};
use voltip_identity::{KeyringSecretStore, SecretStore};
use voltip_tauri_bridge::{Bridge, BridgeError, UiCommand};

/// Keychain service id.
pub const KEYCHAIN_SERVICE: &str = "dev.voltip.desktop";
/// Debug-only override for the application data directory (native smoke tests that must leave the
/// developer's settings and history untouched). Release builds ignore it.
pub const DEV_DATA_DIR_ENV: &str = "VOLTIP_DEV_DATA_DIR";

/// Every command the webview may invoke, in registration order. The TypeScript side
/// (`packages/shared/src/schema.ts` `CommandArgs`) and the IPC fixtures
/// (`packages/shared/src/fixtures/ipc/commands.json`) must name exactly this set; `tests/ipc.rs`
/// checks all three against each other.
pub const COMMANDS: [&str; 212] = [
    "core_state",
    "pairing_start",
    "pairing_join_code",
    "pairing_join_ticket",
    "pairing_confirm",
    "pairing_reject",
    "pairing_cancel",
    "pairing_reset",
    "device_forget",
    "device_sync_set",
    "device_rename",
    "send_text",
    "phone_take_start",
    "phone_take_stop",
    "phone_take_cancel",
    "phone_text_send",
    "sent_texts_clear",
    "phone_clipboard_read",
    "settings_set_pairing_always_on",
    "relay_reconnect",
    "settings_set_relay",
    "settings_set_theme",
    "settings_set_system_theme_pair",
    "settings_set_hotkey",
    "settings_set_edit_hotkey",
    "settings_set_copy_last_hotkey",
    "settings_set_learn_hotkey",
    "settings_set_home_hotkey",
    "settings_set_solo_key",
    "settings_set_mode_keys",
    "settings_apply_recommended_keys",
    "settings_set_translate_targets",
    "translate_target_set",
    "take_switch_kind",
    "settings_set_overlay_style",
    "settings_set_microphone",
    "settings_set_recording",
    "hotkey_capture",
    "devices_refresh",
    "connectivity_check",
    "audio_devices",
    "audio_outputs",
    "audio_meter_start",
    "audio_meter_stop",
    "overlay_state",
    "dictation_start",
    "dictation_stop",
    "dictation_cancel",
    "dictation_dismiss",
    "learn_notice_accept",
    "learn_notice_undo",
    "learn_notice_dismiss",
    "learn_notice_keep",
    "hotkey_edge",
    "settings_set_activation",
    "settings_set_engines",
    "settings_patch_engines",
    "provider_key_set",
    "core_commit",
    "engines_quota_reset",
    "provider_probe",
    "provider_models_refresh",
    "chat_thinking_options",
    "provider_console_open",
    "project_link_open",
    "release_page_open",
    "guide_open",
    "feedback_diagnostics",
    "feedback_log",
    "feedback_submit",
    "feedback_attachment_add",
    "feedback_attachment_remove",
    "feedback_attachments_clear",
    "logs_open",
    "history_delete",
    "history_clear",
    "history_star",
    "history_clear_corrected",
    "history_process",
    "history_process_cancel",
    "audio_cache_clear",
    "audio_cache_delete",
    "audio_retake",
    "recognition_trial",
    "import_add",
    "import_cancel",
    "import_retry",
    "import_remove",
    "imports_state",
    "import_pick",
    "history_export",
    "backup_export",
    "backup_open",
    "backup_import",
    "backup_discard",
    "settings_set_backup",
    "backup_folder_choose",
    "backup_folder_reset",
    "backup_folder_open",
    "backup_notice_dismiss",
    "settings_set_locale",
    "settings_set_auto_update",
    "settings_set_history",
    "settings_set_audio_cache",
    "settings_set_overlay",
    "update_check",
    "update_install",
    "update_status",
    "model_download",
    "model_cancel",
    "model_remove",
    "model_import",
    "model_folder_open",
    "model_link_open",
    "model_terms_accept",
    "model_terms_open",
    "models_location_choose",
    "models_location_reset",
    "models_location_cancel",
    "dictionary_add",
    "dictionary_update",
    "dictionary_remove",
    "dictionary_reorder",
    "dictionary_manage",
    "dictionary_entries",
    "rules_add",
    "rules_update",
    "rules_remove",
    "rules_reorder",
    "rules_import",
    "rules_export",
    "rules_warnings",
    "vocabulary_preview",
    "vocabulary_backtest",
    "vocabulary_suggestions",
    "vocabulary_suggestion_accept",
    "vocabulary_suggestion_undo",
    "vocabulary_suggestion_ignore",
    "vocabulary_suggestion_unignore",
    "vocabulary_suggestions_accept",
    "vocabulary_suggestions_ignore",
    "vocabulary_suggestions_undo",
    "scenes_add",
    "scenes_update",
    "scenes_remove",
    "scenes_reorder",
    "scenes_restore",
    "scenes_builtin",
    "presets_add",
    "presets_update",
    "presets_remove",
    "presets_try",
    "presets_builtin",
    "settings_set_context_sharing",
    "settings_set_pinned_scene",
    "settings_set_phone_talk",
    "settings_set_serve",
    "serve_copy_token",
    "serve_rotate_token",
    "settings_set_mcp",
    "mcp_copy_token",
    "mcp_rotate_token",
    "mcp_copy_setup",
    "mcp_undo",
    "settings_set_proxy",
    "network_refresh",
    "settings_set_home",
    "home_probe",
    "home_sync_names",
    "refine_notice_close",
    "refine_retired_close",
    "refine_reminder",
    "setup_guide_close",
    "prompt_shown",
    "star_opened",
    "wechat_followed",
    "keys_notice_dismiss",
    "usage_refresh",
    "usage_notice_dismiss",
    "recent_apps",
    "app_icons",
    "history_query",
    "history_entry",
    "history_edits",
    "history_edit",
    "history_stats",
    "history_hits",
    "mirror_history_query",
    "mirror_history_entry",
    "mirror_profile",
    "permissions_status",
    "permissions_request",
    "inject_preflight",
    "paste_text",
    "overlay_copy",
    "overlay_paste",
    "ask_insert",
    "overlay_drag",
    "overlay_movable",
    "overlay_resize",
    "open_history",
    "open_suggestions",
    "open_privacy",
    "settings_window_supported",
    "desktop_startup",
    "settings_window_open",
    "settings_window_start",
    "settings_window_ready",
    "main_window_navigate",
    "link_open",
    "page_error",
    "phone_share_text",
];

/// The app version: `package.json`'s, which release-please bumps and `tauri.conf.json` names
/// (build.rs). Not `CARGO_PKG_VERSION`: the Cargo version is static (`0.0.0`).
pub const APP_VERSION: &str = env!("VOLTIP_APP_VERSION");

/// App data directory (`ProjectDirs` → per-OS conventional location).
pub fn data_dir() -> std::path::PathBuf {
    if cfg!(debug_assertions)
        && let Some(path) = std::env::var_os(DEV_DATA_DIR_ENV).filter(|path| !path.is_empty())
    {
        return path.into();
    }
    directories::ProjectDirs::from("dev", "voltip", "Voltip").map(|d| d.data_dir().to_path_buf()).unwrap_or_else(|| std::env::temp_dir().join("voltip"))
}

/// Where the log's files are, in [`data_dir`].
pub const LOGS_DIR: &str = "logs";

/// The user's Home Assistant as the core reaches it (docs/dictation.md §36): `voltip-home`'s
/// WebSocket client over the shell's `network` (`CoreConfig::network`), so an address on the local
/// network is reached directly and any other through the proxy plan.
pub fn home_client(network: &Arc<voltip_net::Network>) -> Arc<dyn voltip_core::home::HomeAssistant> {
    Arc::new(voltip_home::HomeClient::new(Arc::clone(network)))
}

/// OS keychain store scoped to the current user (nothing is touched until the first read). A macOS
/// release keeps its items in ones it created itself, starting from what the build before it
/// handed over (`keychain_handoff`; docs/runbook.md 发布 · macOS 签名与钥匙串).
pub fn secret_store() -> Arc<dyn SecretStore> {
    let user = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "default".into());
    if dev_memory_store_requested(std::env::var(DEV_SECRET_STORE_ENV).ok().as_deref(), cfg!(debug_assertions)) {
        tracing::warn!("{DEV_SECRET_STORE_ENV}=memory: identity lives in memory for this run only (debug build smoke test)");
        return Arc::new(voltip_identity::MemorySecretStore::new());
    }
    #[cfg(target_os = "macos")]
    if voltip_identity::signed_with_a_certificate() {
        match (keychain_handoff::cdhash(), voltip_identity::SecurityKeychain::login()) {
            (Some(build), Ok(keychain)) => {
                return Arc::new(voltip_identity::PerBuildStore::new(keychain, KEYCHAIN_SERVICE, user, build, keychain_handoff::take_received()));
            }
            (build, keychain) => {
                tracing::warn!(cdhash = build.is_some(), keychain = keychain.is_ok(), "per-build keychain items unavailable; using the shared ones")
            }
        }
    }
    Arc::new(KeyringSecretStore::new(KEYCHAIN_SERVICE, user))
}

/// Environment variable that lets a **debug** build run without an OS keychain (headless smoke
/// tests under Xvfb, CI runners without Secret Service). Ignored by release builds, which always
/// use the platform store and refuse to fall back to anything weaker.
pub const DEV_SECRET_STORE_ENV: &str = "VOLTIP_DEV_SECRET_STORE";

/// `true` only when a debug build was explicitly asked for the in-memory store.
pub fn dev_memory_store_requested(value: Option<&str>, debug_build: bool) -> bool {
    debug_build && value == Some("memory")
}

#[tauri::command]
fn core_state(bridge: tauri::State<'_, Bridge>) -> UiState {
    bridge.state()
}

#[tauri::command]
fn pairing_start(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingStart)?)
}

#[tauri::command]
fn pairing_join_code(bridge: tauri::State<'_, Bridge>, code: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingJoinCode { code })?)
}

#[tauri::command]
fn pairing_join_ticket(bridge: tauri::State<'_, Bridge>, uri: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingJoinTicket { uri })?)
}

#[tauri::command]
fn pairing_confirm(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingConfirm)?)
}

#[tauri::command]
fn pairing_reject(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingReject)?)
}

#[tauri::command]
fn pairing_cancel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingCancel)?)
}

#[tauri::command]
fn pairing_reset(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PairingReset)?)
}

#[tauri::command]
fn device_forget(bridge: tauri::State<'_, Bridge>, public_key: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DeviceForget { public_key })?)
}

/// Sync this computer's history and settings with a phone, or stop (docs/dictation.md §20.8).
#[tauri::command]
fn device_sync_set(bridge: tauri::State<'_, Bridge>, public_key: String, on: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DeviceSyncSet { public_key, on })?)
}

#[tauri::command]
fn device_rename(bridge: tauri::State<'_, Bridge>, name: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DeviceRename { name })?)
}

#[tauri::command]
fn send_text(bridge: tauri::State<'_, Bridge>, public_key: String, body: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SendText { public_key, body })?)
}

/// Why the desktop streams no take: it is the one that records a phone's takes
/// (docs/dictation.md §20), not a phone.
pub const PHONE_TAKE_UNAVAILABLE: &str = "phone_take: 电脑接收手机的录音，不向其他设备推送";

#[tauri::command]
fn phone_take_start(_public_key: String) -> Result<(), String> {
    Err(PHONE_TAKE_UNAVAILABLE.into())
}

#[tauri::command]
fn phone_take_stop() -> Result<(), String> {
    Err(PHONE_TAKE_UNAVAILABLE.into())
}

#[tauri::command]
fn phone_take_cancel() -> Result<(), String> {
    Err(PHONE_TAKE_UNAVAILABLE.into())
}

/// The desktop inserts a phone's text (docs/dictation.md §20.6); it has no phone side of its own.
pub const PHONE_TEXT_UNAVAILABLE: &str = "phone_text: 电脑接收手机发来的文字，不向其他设备发送";

#[tauri::command]
fn phone_text_send(_public_key: String, _body: String, _source: voltip_core::phone::PhoneTextSource) -> Result<(), String> {
    Err(PHONE_TEXT_UNAVAILABLE.into())
}

/// Always-on pairing (docs/pairing.md 「常开配对」): keep a session waiting for a phone until
/// turned off. The phone's core refuses it.
#[tauri::command]
fn settings_set_pairing_always_on(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPairingAlwaysOn { enabled })?)
}

/// The network came back or the window came to the front (docs/pairing.md 「重连」): the relay
/// link checks its socket now.
#[tauri::command]
fn relay_reconnect(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RelayReconnect)?)
}

#[tauri::command]
fn sent_texts_clear() -> Result<(), String> {
    Err(PHONE_TEXT_UNAVAILABLE.into())
}

#[tauri::command]
fn phone_clipboard_read() -> Result<serde_json::Value, String> {
    Err(PHONE_TEXT_UNAVAILABLE.into())
}

/// Why the desktop refuses `phone_share_text`: 「分享」 is the phone's system share sheet
/// (docs/dictation.md §20.7); here a result is pasted or copied.
pub const SHARE_UNAVAILABLE: &str = "share: 电脑端没有系统分享";

#[tauri::command]
fn phone_share_text(text: String) -> Result<(), String> {
    tracing::debug!(chars = text.chars().count(), "phone_share_text refused on the desktop");
    Err(SHARE_UNAVAILABLE.into())
}

#[tauri::command]
fn settings_set_relay(bridge: tauri::State<'_, Bridge>, url: Option<String>, enabled: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetRelay { url, enabled })?)
}

#[tauri::command]
fn settings_set_theme(bridge: tauri::State<'_, Bridge>, theme: ThemeId, follow_system: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetTheme { theme, follow_system })?)
}

#[tauri::command]
fn settings_set_system_theme_pair(bridge: tauri::State<'_, Bridge>, pair: SystemThemePair) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetSystemThemePair { pair })?)
}

#[tauri::command]
fn settings_set_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetHotkey { hotkey })?)
}

/// The voice-edit hotkey (docs/dictation.md §19): a chord, or `null` to unregister it (the
/// `--edit-toggle` remote keeps working). The core validates it like the dictation hotkey,
/// refuses the dictation chord, persists and re-emits `settings`; the hotkey module re-registers.
#[tauri::command]
fn settings_set_edit_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetEditHotkey { hotkey })?)
}

/// 从选中文字学习's chord (docs/dictation.md §35): a chord, or `null` for none (`--learn-selection`
/// keeps working). The core validates it like the dictation hotkey, refuses every other chord,
/// persists and re-emits `settings`; the hotkey module re-registers.
#[tauri::command]
fn settings_set_learn_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetLearnHotkey { hotkey })?)
}

/// The home key's chord (docs/dictation.md §36): a chord, or `null` for none (`--home-toggle` keeps
/// working). The core validates it like the dictation hotkey, refuses every other chord,
/// persists and re-emits `settings`; the hotkey module re-registers.
#[tauri::command]
fn settings_set_home_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetHomeHotkey { hotkey })?)
}

/// The learn notice's 加入词典 (docs/dictation.md §35).
#[tauri::command]
fn learn_notice_accept(bridge: tauri::State<'_, Bridge>, id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::LearnNoticeAccept { id })?)
}

/// The learn notice's 撤销.
#[tauri::command]
fn learn_notice_undo(bridge: tauri::State<'_, Bridge>, id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::LearnNoticeUndo { id })?)
}

/// The learn notice's ×.
#[tauri::command]
fn learn_notice_dismiss(bridge: tauri::State<'_, Bridge>, id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::LearnNoticeDismiss { id })?)
}

/// The learn notice's 查看 and 打开设置 (docs/dictation.md §35): the notice stays its whole time
/// again while the main window opens the page.
#[tauri::command]
fn learn_notice_keep(bridge: tauri::State<'_, Bridge>, id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::LearnNoticeKeep { id })?)
}

/// The history detail's 移除 (docs/dictation.md §35): the user's correction of the entry is forgotten.
#[tauri::command]
fn history_clear_corrected(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryClearCorrected { id })?)
}

/// 复制上一条结果's chord (docs/dictation.md §28): a chord, or `null` for none (`--copy-last` and
/// the tray's entry keep working). The core validates it like the dictation hotkey, refuses the
/// other two chords, persists and re-emits `settings`; the hotkey module re-registers.
#[tauri::command]
fn settings_set_copy_last_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetCopyLastHotkey { hotkey })?)
}

/// The lone-key trigger (docs/dictation.md §13.1): a key, or `null` to switch it off. The core
/// persists it; `hotkey::follow_settings` (un)installs the input hook when `settings` arrives.
#[tauri::command]
fn settings_set_solo_key(bridge: tauri::State<'_, Bridge>, key: Option<voltip_core::SoloKey>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetSoloKey { key })?)
}

/// The keys of the translation, the question and a selection's translation (docs/dictation.md §39.4,
/// §39.11): the second key next to the lone key and a chord of its own for each, `null` for none. The
/// core checks them as a whole, persists and re-emits `settings`.
#[tauri::command]
fn settings_set_mode_keys(
    bridge: tauri::State<'_, Bridge>,
    translate_combo: Option<voltip_core::SoloCombo>,
    ask_combo: Option<voltip_core::SoloCombo>,
    translate_selection_combo: Option<voltip_core::SoloCombo>,
    translate_hotkey: Option<String>,
    ask_hotkey: Option<String>,
    translate_selection_hotkey: Option<String>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetModeKeys {
        translate_combo,
        ask_combo,
        translate_selection_combo,
        translate_hotkey,
        ask_hotkey,
        translate_selection_hotkey,
    })?)
}

/// The keys recommended for this computer (docs/dictation.md §39.5); every other setting stays.
#[tauri::command]
fn settings_apply_recommended_keys(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsApplyRecommendedKeys)?)
}

/// The languages a translation can be written in and the one in use (docs/dictation.md §39.2).
#[tauri::command]
fn settings_set_translate_targets(bridge: tauri::State<'_, Bridge>, targets: Vec<String>, current: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetTranslateTargets { targets, current })?)
}

/// The language of the list translations are written in from now on, the one still recording
/// included (docs/dictation.md §39.2).
#[tauri::command]
fn translate_target_set(bridge: tauri::State<'_, Bridge>, target: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::TranslateTargetSet { target })?)
}

/// Turn the take that is recording into a dictation, a translation or a question (docs/dictation.md
/// §39.4); the core says why when it cannot.
#[tauri::command]
fn take_switch_kind(bridge: tauri::State<'_, Bridge>, kind: TakeKind) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::TakeSwitchKind { kind })?)
}

/// What the pill looks like (docs/dictation.md §39.6), sent whole.
#[tauri::command]
fn settings_set_overlay_style(bridge: tauri::State<'_, Bridge>, style: voltip_core::OverlayStyle) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetOverlayStyle { style })?)
}

/// The microphone takes record from: a device id of `audio_devices`, or `null` for the system
/// default. The core validates and persists it.
#[tauri::command]
fn settings_set_microphone(bridge: tauri::State<'_, Bridge>, device: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetMicrophone { device })?)
}

/// `settings_set_recording { recording }` (docs/dictation.md §22): a dictation take's source, the
/// output device and the longest length. The core validates and persists it.
#[tauri::command]
fn settings_set_recording(bridge: tauri::State<'_, Bridge>, recording: voltip_core::RecordingSettings) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetRecording { recording })?)
}

/// The settings page is recording a chord (`active = true`): suspend the OS registration so the
/// keys reach the webview; `false` registers the saved chord again. Without the plugin (headless
/// tests) this only records the flag.
#[tauri::command]
fn hotkey_capture<R: Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
    bridge: tauri::State<'_, Bridge>,
    registry: tauri::State<'_, Arc<hotkey::HotkeyRegistry>>,
    options: tauri::State<'_, ShellOptions>,
    active: bool,
) -> Result<(), String> {
    if options.global_hotkey {
        hotkey::set_capture(&app, &bridge, &registry, active);
    } else {
        registry.set_capturing_flag(active);
    }
    // The window recording: should it go before the recording ends, the hotkeys come back.
    registry.set_capture_owner(active.then(|| webview.label().to_owned()));
    Ok(())
}

#[tauri::command]
fn devices_refresh(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DevicesRefresh)?)
}

/// Start the connectivity self-check; the report arrives as a `connectivity` event.
#[tauri::command]
fn connectivity_check(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ConnectivityCheck)?)
}

/// Open the microphone ("开始听写" / hotkey pressed).
#[tauri::command]
fn dictation_start(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationStart)?)
}

/// Close the microphone and run ASR → refine → inject ("停止" / hotkey released).
#[tauri::command]
fn dictation_stop(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationStop)?)
}

/// Discard the recording or the pending result.
#[tauri::command]
fn dictation_cancel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationCancel)?)
}

/// The result card's 关闭, or its 粘贴 that went in (docs/dictation.md §28): the card of the take
/// `session` goes at once; a take under way, or a card of another take, is not touched.
#[tauri::command]
fn dictation_dismiss(bridge: tauri::State<'_, Bridge>, session: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationDismiss { session })?)
}

/// A key transition for the core's activation machine (docs/dictation.md §13). The OS hotkey
/// handler dispatches the same command itself; this entry exists for the webview (a `ui` edge
/// from a test or a remote page) and stamps the core's clock when `at_ms` is absent. `purpose`
/// picks the key (`dictation`, the default; `edit`, docs/dictation.md §19; `home`, §36; `translate`,
/// `ask`, §39), `joined` the kind of the second key that joined it (§39.4).
#[tauri::command]
fn hotkey_edge(
    bridge: tauri::State<'_, Bridge>,
    pressed: bool,
    at_ms: Option<u64>,
    source: Option<EdgeSource>,
    purpose: Option<TakeKind>,
    chorded: Option<bool>,
    joined: Option<TakeKind>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HotkeyEdge {
        pressed,
        at_ms: at_ms.unwrap_or_else(voltip_core::now_ms),
        source: source.unwrap_or(EdgeSource::Ui),
        purpose: purpose.unwrap_or_default(),
        chorded: chorded.unwrap_or(false),
        joined,
    })?)
}

/// How the hotkey drives a dictation (`hold` | `toggle` | `hold_or_toggle`) and its timings; the
/// core validates, persists and re-emits `settings`.
#[tauri::command]
fn settings_set_activation(bridge: tauri::State<'_, Bridge>, activation: Activation, hold_threshold_ms: u32, extra_recording_ms: u32) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetActivation { activation, hold_threshold_ms, extra_recording_ms })?)
}

/// Replace `Settings.engines`; the core validates, persists, rebuilds its clients and emits `engines`.
#[tauri::command]
fn settings_set_engines(bridge: tauri::State<'_, Bridge>, engines: EngineSettings) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetEngines { engines })?)
}

/// Change some fields of `Settings.engines` and leave the others as the core holds them: one
/// setting of a window whose copy of the rest may be older than the other window's change.
#[tauri::command]
fn settings_patch_engines(bridge: tauri::State<'_, Bridge>, patch: EngineSettingsPatch) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsPatchEngines { patch })?)
}

/// Store (`value`) or delete (`null`) the user's key for a provider's service. Only `set` /
/// `source` ever come back.
#[tauri::command]
fn provider_key_set(bridge: tauri::State<'_, Bridge>, provider: ProviderId, kind: ServiceKind, value: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ProviderKeySet { provider, kind, value })?)
}

/// `settings_patch_engines` or `provider_key_set` for a form that has to know how it ended
/// (docs/dictation.md §3.19): an error is why nothing was saved, and no `error` event follows.
#[tauri::command]
async fn core_commit(bridge: tauri::State<'_, Bridge>, command: UiCommand) -> Result<(), String> {
    Ok(bridge.commit(command, voltip_tauri_bridge::COMMIT_WAIT).await?)
}

/// 重新检查 (docs/dictation.md §3.5): forget which models of `kind` ran out of quota; the core
/// answers with an `engines` event.
#[tauri::command]
fn engines_quota_reset(bridge: tauri::State<'_, Bridge>, kind: ServiceKind) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::EnginesQuotaReset { kind })?)
}

/// List a provider's models with the form's values; answered by a `provider_probe` event.
#[tauri::command]
fn provider_probe(
    bridge: tauri::State<'_, Bridge>,
    provider: ProviderId,
    kind: ServiceKind,
    base_url: Option<String>,
    key: Option<String>,
    model: Option<String>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ProviderProbe { provider, kind, base_url, key, model })?)
}

/// List a provider's models with the saved endpoint and key as a model list opens; the list
/// arrives in an `engines` event.
#[tauri::command]
fn provider_models_refresh(bridge: tauri::State<'_, Bridge>, provider: ProviderId, kind: ServiceKind) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ProviderModelsRefresh { provider, kind })?)
}

/// Local lookup for a draft. No credentials or HTTP calls.
#[tauri::command]
fn chat_thinking_options(base_url: String, model: String) -> Vec<voltip_core::ChatThinking> {
    voltip_cloud::chat_thinking_options(&base_url, &model)
}

/// Open the vendor's API-key page (the given site's, docs/dictation.md §3.2), its page of free
/// quota and usage, or the page where its service is activated (§3.16), in the browser. Only catalogue URLs can be opened: the webview names a
/// provider, a page and a site, never a URL.
#[tauri::command]
fn provider_console_open(provider: ProviderId, page: Option<ConsolePage>, site: Option<SiteId>) -> Result<(), String> {
    let url = provider.console_page(page.unwrap_or_default(), site)?;
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// The repository this build comes from (`Cargo.toml` `repository`): what 反馈 and 关于 open.
pub const REPOSITORY: &str = env!("CARGO_PKG_REPOSITORY");

/// Open a project page (the repository, its new-issue page) in the browser. Like the key pages,
/// the webview names the page and the shell builds the URL.
#[tauri::command]
fn project_link_open(link: ProjectLink) -> Result<(), String> {
    tauri_plugin_opener::open_url(link.url(REPOSITORY), None::<&str>).map_err(|e| e.to_string())
}

/// Open a version's release page in the browser (docs/dictation.md §40, 完整更新说明): the webview
/// names the version, which must read as one, and the shell builds the URL.
#[tauri::command]
fn release_page_open(version: String) -> Result<(), String> {
    tauri_plugin_opener::open_url(voltip_core::ui::release_page_url(REPOSITORY, &version)?, None::<&str>).map_err(|e| e.to_string())
}

/// Open a page of the user guide in the browser, in the language the webview resolved, at the
/// section of `provider` on the providers page; the webview names the page and the shell builds
/// the URL.
#[tauri::command]
fn guide_open(page: GuidePage, locale: String, provider: Option<ProviderId>) -> Result<(), String> {
    tauri_plugin_opener::open_url(page.url_for(&locale, provider), None::<&str>).map_err(|e| e.to_string())
}

/// A link of an answer (docs/dictation.md §39.3) as the browser gets it: the address in full, http or
/// https only. The text comes from an AI service, so nothing else is handed to the system: a `file:`
/// or an application's own scheme would open more than a page.
pub fn web_link(url: &str) -> Result<tauri::Url, String> {
    let link = tauri::Url::parse(url).map_err(|e| format!("link_open: {e}"))?;
    if matches!(link.scheme(), "http" | "https") { Ok(link) } else { Err(format!("link_open: {}: is not a web address", link.scheme())) }
}

/// Open a link the user clicked in an answer in the system's browser ([`web_link`]).
#[tauri::command]
fn link_open(url: String) -> Result<(), String> {
    tauri_plugin_opener::open_url(web_link(&url)?.as_str(), None::<&str>).map_err(|e| e.to_string())
}

/// A page could not draw a part of itself and shows something simpler in its place
/// (docs/frontend.md §4), or nobody caught an error of its own: the webview has no log of its own, so the shell writes down what was thrown.
#[tauri::command]
fn page_error<R: Runtime>(window: tauri::WebviewWindow<R>, message: String) {
    tracing::error!(window = window.label(), error = %voltip_logs::page_error_line(&message), "an error in a page");
}

/// What a 反馈 report would carry, and whether this build can send one (docs/feedback.md).
/// `locale` is the language the webview resolved.
#[tauri::command]
fn feedback_diagnostics(bridge: tauri::State<'_, Bridge>, locale: String) -> feedback::FeedbackInfo {
    let session = hotkey::linux_session().map(|s| s.kind.to_string());
    feedback::FeedbackInfo {
        configured: feedback::feedback_url().is_some(),
        diagnostics: feedback::diagnostics(&bridge.state(), &locale, session, APP_VERSION),
    }
}

/// The end of the app's log as the next report would carry it (docs/feedback.md 「运行日志」); none
/// while nothing was logged. Off the main thread: it reads the files.
#[tauri::command(async)]
fn feedback_log(staged: tauri::State<'_, feedback::Attachments>) -> Option<feedback::FeedbackLog> {
    process_usage::preview(&staged, voltip_logs::logs())
}

/// Open the folder the app keeps its log in.
#[tauri::command]
fn logs_open() -> Result<(), String> {
    let dir = voltip_logs::logs().and_then(voltip_logs::Logs::dir).ok_or_else(|| "no log is kept".to_owned())?;
    tauri_plugin_opener::open_path(dir, None::<&str>).map_err(|e| e.to_string())
}

/// Post the 反馈 page's report with the diagnostics it showed, the attachments it staged and, with
/// `log`, the log it showed; the error is the reason's wire name (`not_configured`, `invalid`,
/// `rate_limited`, …), never the endpoint. The staged files are forgotten once the report went out
/// (`attachments`: it did, but a file's bytes did not all follow).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn feedback_submit(
    bridge: tauri::State<'_, Bridge>,
    staged: tauri::State<'_, feedback::Attachments>,
    network: tauri::State<'_, Arc<voltip_net::Network>>,
    kind: feedback::FeedbackKind,
    message: String,
    contact: Option<String>,
    locale: String,
    attachments: Option<Vec<String>>,
    log: Option<bool>,
) -> Result<feedback::Receipt, String> {
    let url = feedback::feedback_url().ok_or_else(|| feedback::SendError::NotConfigured.as_str().to_owned())?;
    let (message, contact) = feedback::check(&message, contact.as_deref()).map_err(|e| e.as_str().to_owned())?;
    let ids = attachments.unwrap_or_default();
    let files = staged.pick(&ids).map_err(|e| e.as_str().to_owned())?;
    let session = hotkey::linux_session().map(|s| s.kind.to_string());
    let diagnostics = feedback::diagnostics(&bridge.state(), &locale, session, APP_VERSION);
    let agent = concat!("voltip-desktop/", env!("VOLTIP_APP_VERSION"));
    let log = staged.log().filter(|_| log.unwrap_or_default());
    let report = feedback::Report { kind, message: &message, contact: contact.as_deref(), diagnostics: &diagnostics, attachments: &files, log: log.as_deref() };
    let sent = feedback::send(url, feedback::feedback_token(), agent, report, &network).await;
    // `Attachments`: the report itself went out, so its files are done with too.
    if matches!(sent, Ok(_) | Err(feedback::SendError::Attachments)) {
        staged.forget(&ids);
    }
    sent.map_err(|e| e.as_str().to_owned())
}

/// Stage a screenshot or a screen recording for the next report (docs/feedback.md): the raw bytes
/// as the IPC body, the file name (`x-voltip-name`, percent-encoded) and the MIME type
/// (`x-voltip-type`) as headers. The error is the refusal's wire name (`attachment_type`,
/// `attachment_too_large`, …).
#[tauri::command]
fn feedback_attachment_add(request: tauri::ipc::Request<'_>, staged: tauri::State<'_, feedback::Attachments>) -> Result<feedback::StagedAttachment, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(feedback::AttachError::Type.as_str().to_owned());
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let name = feedback::percent_decode(header("x-voltip-name"));
    staged.add(&name, header("x-voltip-type"), bytes.clone()).map_err(|e| e.as_str().to_owned())
}

/// Drop a staged attachment (the page's ×).
#[tauri::command]
fn feedback_attachment_remove(staged: tauri::State<'_, feedback::Attachments>, id: String) {
    staged.remove(&id);
}

/// Drop every staged attachment: the 反馈 page opens with none and takes its files along when
/// it is left, so a reloaded page cannot leave files behind that count against the limits.
#[tauri::command]
fn feedback_attachments_clear(staged: tauri::State<'_, feedback::Attachments>) {
    staged.clear();
}

#[tauri::command]
fn history_delete(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryDelete { id })?)
}

#[tauri::command]
fn history_clear(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryClear)?)
}

#[tauri::command]
fn history_star(bridge: tauri::State<'_, Bridge>, id: String, starred: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryStar { id, starred })?)
}

/// 用 AI 预设处理 (docs/dictation.md §22): progress and the end arrive as `history_process` events
/// with `request_id`.
#[tauri::command]
fn history_process(bridge: tauri::State<'_, Bridge>, request_id: u64, id: String, preset: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryProcess { request_id, id, preset })?)
}

/// Stop a `history_process`; nothing is stored.
#[tauri::command]
fn history_process_cancel(bridge: tauri::State<'_, Bridge>, request_id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryProcessCancel { request_id })?)
}

/// 清理录音 (docs/dictation.md §26): every kept recording is deleted.
#[tauri::command]
fn audio_cache_clear(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::AudioCacheClear)?)
}

/// Delete one kept recording.
#[tauri::command]
fn audio_cache_delete(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::AudioCacheDelete { id })?)
}

/// 重新识别 (docs/dictation.md §26): the take follows as `dictation` events, its text lands on
/// the clipboard and in the history. `vad_trim: false` keeps the silence (§30.4).
#[tauri::command]
fn audio_retake(
    bridge: tauri::State<'_, Bridge>,
    id: String,
    asr: Option<voltip_core::audio_cache::RecognitionChoice>,
    refine: Option<voltip_core::audio_cache::PolishChoice>,
    vad_trim: Option<bool>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::AudioRetake { id, asr, refine, vad_trim })?)
}

/// 用最近一条录音试一下 (docs/dictation.md §30.5): `recognition_trial` events follow; nothing is
/// pasted, copied or written to the history.
#[tauri::command]
fn recognition_trial(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RecognitionTrial)?)
}

/// 导入音频或视频 (docs/dictation.md §31): the files join the import queue with the same models and
/// language; the queue follows as `imports` events.
#[tauri::command]
fn import_add(
    bridge: tauri::State<'_, Bridge>,
    paths: Vec<String>,
    asr: voltip_core::audio_cache::RecognitionChoice,
    refine: Option<voltip_core::import::PolishModel>,
    language: Option<String>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ImportAdd { paths, asr, refine, language })?)
}

/// 取消 on an import that runs or waits: nothing goes into the history.
#[tauri::command]
fn import_cancel(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ImportCancel { id })?)
}

/// 重试 on a failed import.
#[tauri::command]
fn import_retry(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ImportRetry { id })?)
}

/// 移除: a finished or failed import leaves the queue.
#[tauri::command]
fn import_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ImportRemove { id })?)
}

/// The import queue (query; the history page pulls it on mount, then follows `imports` events).
#[tauri::command]
fn imports_state(bridge: tauri::State<'_, Bridge>) -> voltip_core::import::ImportsView {
    bridge.state().imports
}

/// 导入音频或视频…: the open dialog, titled `title`, for several files at once (`media` names the
/// filter of the files the import reads, `all` the one of any file); the paths chosen, none when it
/// was closed.
#[tauri::command]
async fn import_pick<R: Runtime>(app: tauri::AppHandle<R>, title: String, media: String, all: String) -> Vec<String> {
    imports::pick(&app, &title, &media, &all).await
}

/// 导出字幕 / 导出文本 (docs/dictation.md §22): the save dialog offers `file_name`, and the file is
/// written here. `subtitles` picks the text of an imported file's polished subtitles (§31); absent:
/// the polished one.
#[tauri::command]
async fn history_export<R: Runtime>(
    app: tauri::AppHandle<R>,
    bridge: tauri::State<'_, Bridge>,
    id: uuid::Uuid,
    format: voltip_core::history::export::ExportFormat,
    file_name: String,
    subtitles: Option<voltip_core::history::export::SegmentText>,
) -> Result<export::ExportOutcome, String> {
    let entry = history_read(&bridge, move |b| b.history_entry(id)).await?;
    Ok(match export::content(entry.as_ref(), format, subtitles.unwrap_or_default()) {
        Ok(content) => export::save(&app, content, format, &file_name).await,
        Err(outcome) => outcome,
    })
}

/// 导出备份 (docs/dictation.md §4.6): the save dialog offers `file_name`; the history, the dictionary,
/// the rules, the scenes and the presets are written here, never by the webview.
#[tauri::command]
async fn backup_export<R: Runtime>(
    app: tauri::AppHandle<R>,
    bridge: tauri::State<'_, Bridge>,
    file_name: String,
) -> Result<voltip_core::backup::ExportOutcome, String> {
    Ok(backup::export(&app, bridge.inner().clone(), &file_name).await)
}

/// 导入备份, first step: the open dialog (titled `title`), then the file read and checked whole; the
/// answer is the preview, and nothing has changed yet.
#[tauri::command]
async fn backup_open<R: Runtime>(
    app: tauri::AppHandle<R>,
    bridge: tauri::State<'_, Bridge>,
    title: String,
) -> Result<voltip_core::backup::OpenOutcome, String> {
    Ok(backup::open(&app, bridge.inner().clone(), &title).await)
}

/// 导入备份, second step: restore `parts` of the backup the preview's `token` names, merged with what
/// is here or in its place; answers with what each part restored.
#[tauri::command]
async fn backup_import(
    bridge: tauri::State<'_, Bridge>,
    token: uuid::Uuid,
    parts: voltip_core::backup::BackupParts,
    mode: ImportMode,
) -> Result<voltip_core::backup::ImportOutcome, String> {
    Ok(bridge.backup_import(token, parts, mode, backup::IMPORT_WAIT).await)
}

/// The preview was closed without importing: the shell lets go of the backup.
#[tauri::command]
fn backup_discard(bridge: tauri::State<'_, Bridge>, token: uuid::Uuid) {
    bridge.backup_discard(token);
}

/// 每周自动备份 (docs/dictation.md §4.6.1): on / off; the backups before an update and before a
/// replacing import are made either way.
#[tauri::command]
fn settings_set_backup(bridge: tauri::State<'_, Bridge>, weekly: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetBackup { weekly })?)
}

/// 自动备份位置 · 更改… (docs/dictation.md §4.6.1): the folder dialog titled `title`, then a trial
/// file in the folder chosen; `auto_backup` events follow. The webview never names the folder.
#[tauri::command]
async fn backup_folder_choose<R: Runtime>(app: tauri::AppHandle<R>, bridge: tauri::State<'_, Bridge>, title: String) -> Result<backup::FolderOutcome, String> {
    Ok(backup::choose_folder(&app, bridge.inner().clone(), &title).await)
}

/// 恢复默认位置: the automatic backups go to `<data dir>/backups` again.
#[tauri::command]
fn backup_folder_reset(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::BackupFolderReset)?)
}

/// 打开文件夹: the automatic backups' folder (made when it is not there yet) in the file manager.
/// The folder comes from the core, never from the webview.
#[tauri::command]
fn backup_folder_open(bridge: tauri::State<'_, Bridge>, options: tauri::State<'_, ShellOptions>) -> Result<(), String> {
    let folder = bridge.backup_folder();
    std::fs::create_dir_all(&folder).map_err(|e| format!("backup_folder_open: {e}"))?;
    if !options.opens_folders {
        return Ok(());
    }
    tauri_plugin_opener::open_path(folder, None::<&str>).map_err(|e| e.to_string())
}

/// Close home's notice that the automatic backup before the update failed.
#[tauri::command]
fn backup_notice_dismiss(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::BackupNoticeDismiss)?)
}

/// UI language (`system` | `zh-cn` | `en`); persisted by the core, every window follows `settings`.
#[tauri::command]
fn settings_set_locale(bridge: tauri::State<'_, Bridge>, locale: Locale) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetLocale { locale })?)
}

/// Automatic update check on launch; persisted by the core, [`update::follow_settings`] reacts.
#[tauri::command]
fn settings_set_auto_update(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetAutoUpdate { enabled })?)
}

#[tauri::command]
fn settings_set_history(bridge: tauri::State<'_, Bridge>, enabled: bool, keep: u32) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetHistory { enabled, keep })?)
}

/// 录音缓存 (docs/dictation.md §26): on / off, how many, how much space.
#[tauri::command]
fn settings_set_audio_cache(bridge: tauri::State<'_, Bridge>, enabled: bool, keep: u32, max_mb: u32) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetAudioCache { enabled, keep, max_mb })?)
}

#[tauri::command]
fn settings_set_overlay(bridge: tauri::State<'_, Bridge>, placement: OverlayPlacement, position: Option<voltip_core::OverlayPosition>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetOverlay { placement, position })?)
}

/// Ask the update manifest now; progress arrives as `update` events (`checking` → `up_to_date` /
/// `available` / `failed`). Refused when this build has no update source or a run is in flight.
#[tauri::command]
fn update_check<R: Runtime>(app: tauri::AppHandle<R>, bridge: tauri::State<'_, Bridge>, slot: tauri::State<'_, Arc<update::UpdateSlot>>) -> Result<(), String> {
    update::request(&app, &bridge, &slot, update::Intent::Check)
}

/// Download (if not yet), install and relaunch: `downloading` → `ready` → `installing`. Checks
/// first when nothing is pending. Same refusals as `update_check`.
#[tauri::command]
fn update_install<R: Runtime>(
    app: tauri::AppHandle<R>,
    bridge: tauri::State<'_, Bridge>,
    slot: tauri::State<'_, Arc<update::UpdateSlot>>,
) -> Result<(), String> {
    update::request(&app, &bridge, &slot, update::Intent::Install)
}

/// The updater's current status (query; the webview pulls it on mount, then follows `update` events).
#[tauri::command]
fn update_status(slot: tauri::State<'_, Arc<update::UpdateSlot>>) -> UpdateStatus {
    slot.status()
}

/// Fetch and verify a local model (docs/dictation.md §10); progress arrives as `models` events.
#[tauri::command]
fn model_download(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelDownload { id })?)
}

/// Stop a running model download; the partial files stay for a resume.
#[tauri::command]
fn model_cancel(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelCancel { id })?)
}

/// Delete a model directory.
#[tauri::command]
fn model_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelRemove { id })?)
}

/// Install a model from files a person downloaded into its directory (docs/dictation.md §10); the
/// result arrives as `models` events.
#[tauri::command]
fn model_import(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelImport { id })?)
}

/// Open the directory a manual download of model `id` goes into (created when missing).
#[tauri::command]
fn model_folder_open(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    let dir = bridge.model_folder(&id)?;
    tauri_plugin_opener::open_path(dir, None::<&str>).map_err(|e| e.to_string())
}

/// Open one file's download address in the browser. The webview names the model, the file and the
/// source; the address comes from the core's catalogue.
#[tauri::command]
fn model_link_open(bridge: tauri::State<'_, Bridge>, id: String, file: String, source: usize) -> Result<(), String> {
    let url = bridge.model_link(&id, &file, source)?;
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Agree, on this computer, to the terms model `id` comes under (docs/dictation.md §10.10); the
/// library and the engines arrive again as events.
#[tauri::command]
fn model_terms_accept(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelTermsAccept { id })?)
}

/// Open the terms model `id` comes under, or what they prohibit, in the browser. The webview names
/// the model and the page; the address comes from the core's catalogue.
#[tauri::command]
fn model_terms_open(bridge: tauri::State<'_, Bridge>, id: String, link: voltip_tauri_bridge::TermsLink) -> Result<(), String> {
    let url = bridge.model_terms_link(&id, link)?;
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// 更改位置 (docs/dictation.md §10.9): the folder dialog, titled `title` and opening where the
/// library is, then the move into the folder chosen; `false` when the dialog was closed. Progress
/// and the end arrive as `models_location` events. The webview never names the folder.
#[tauri::command]
async fn models_location_choose<R: Runtime>(app: tauri::AppHandle<R>, bridge: tauri::State<'_, Bridge>, title: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt as _;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title(title);
    let current = std::path::PathBuf::from(bridge.models_location().dir);
    if current.is_dir() {
        dialog = dialog.set_directory(current);
    }
    dialog.pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let Ok(Some(folder)) = rx.await else { return Ok(false) };
    let folder = folder.into_path().map_err(|e| e.to_string())?;
    bridge.models_relocate(folder)?;
    Ok(true)
}

/// 恢复默认位置: the library moves back to `<data_dir>/models`.
#[tauri::command]
fn models_location_reset(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelsLocationReset)?)
}

/// Stop a move of the library before it switches; everything stays where it was.
#[tauri::command]
fn models_location_cancel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ModelsLocationCancel)?)
}

/// Append a personal dictionary entry (docs/dictation.md §16.4); `history_id` marks one added from
/// a history entry. A draft that is wrong on its own is refused here; list conflicts come back as
/// an `error` event.
#[tauri::command]
fn dictionary_add(bridge: tauri::State<'_, Bridge>, entry: DictionaryDraft, history_id: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryAdd { entry, history_id })?)
}

/// Replace an entry's term, mis-hearings and flag.
#[tauri::command]
fn dictionary_update(bridge: tauri::State<'_, Bridge>, id: String, entry: DictionaryDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryUpdate { id, entry })?)
}

/// Delete a dictionary entry.
#[tauri::command]
fn dictionary_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryRemove { id })?)
}

/// Read one book for a suggestion or entry preview without selecting it for dictation.
#[tauri::command]
async fn dictionary_entries(
    bridge: tauri::State<'_, Bridge>,
    target: voltip_core::vocabulary::DictionaryTarget,
    entry_ids: Option<Vec<uuid::Uuid>>,
) -> Result<Vec<voltip_core::DictionaryEntry>, String> {
    bridge.dictionary_entries(target, entry_ids).await.map_err(String::from)
}

/// Commit one guarded change to the dictionary library.
#[tauri::command]
async fn dictionary_manage(
    bridge: tauri::State<'_, Bridge>,
    target: Option<voltip_core::vocabulary::DictionaryTarget>,
    action: voltip_core::vocabulary::ProfileAction,
) -> Result<(), String> {
    bridge.dictionary_manage(target, action).await.map_err(String::from)
}

/// Reorder the dictionary (every id, new order; order = glossary priority).
#[tauri::command]
fn dictionary_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryReorder { ids })?)
}

/// Append a replacement rule; an invalid regex is refused here with the compiler's message.
#[tauri::command]
fn rules_add(bridge: tauri::State<'_, Bridge>, rule: RuleDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesAdd { rule })?)
}

/// Replace a rule (id and position stay).
#[tauri::command]
fn rules_update(bridge: tauri::State<'_, Bridge>, id: String, rule: RuleDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesUpdate { id, rule })?)
}

/// Delete a rule.
#[tauri::command]
fn rules_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesRemove { id })?)
}

/// Reorder the rules (every id, new order; order = execution order).
#[tauri::command]
fn rules_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesReorder { ids })?)
}

/// Import rules from pasted TOML (`replace` | `merge`, docs/dictation.md §16.5): a file that does
/// not parse or validate is refused here, with its position, and nothing changes.
#[tauri::command]
fn rules_import(bridge: tauri::State<'_, Bridge>, toml: String, mode: ImportMode) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesImport { toml, mode })?)
}

/// Query: the rules as TOML text (the export dialog shows it for copying).
#[tauri::command]
fn rules_export(bridge: tauri::State<'_, Bridge>) -> Result<String, String> {
    Ok(bridge.rules_export()?)
}

/// Query: `text` through the dictionary and the rules with the pipeline's own code, optionally with
/// an unsaved rule `draft` in place (docs/dictation.md §16.4).
#[tauri::command]
async fn vocabulary_preview(
    bridge: tauri::State<'_, Bridge>,
    text: String,
    draft: Option<PreviewDraft>,
    dictionary_ids: Option<Vec<uuid::Uuid>>,
) -> Result<VocabularyPreview, String> {
    Ok(bridge.vocabulary_preview(text, draft, dictionary_ids.unwrap_or_default()).await?)
}

/// Query (docs/dictation.md §16.9): what an unsaved dictionary entry or rule `draft` would change
/// in the newest `limit` recognised takes (500 unless given, at most 2000), leaving out entry
/// `history_id`: the history page's quick-fix card shows it before anything is saved. Reads the
/// database, so it runs off the main thread.
#[tauri::command]
async fn vocabulary_backtest(
    bridge: tauri::State<'_, Bridge>,
    draft: voltip_core::vocabulary::BacktestDraft,
    history_id: Option<uuid::Uuid>,
    limit: Option<usize>,
) -> Result<voltip_core::vocabulary::Backtest, String> {
    history_read(&bridge, move |b| b.vocabulary_backtest(&draft, history_id, limit)).await
}

/// Query (docs/dictation.md §16.10): the dictionary's learning suggestions over the newest
/// recognised takes, at most `limit` (200 unless given), or `history_off` while history recording
/// is off. Reads the database and compares the texts, so it runs off the main thread.
#[tauri::command]
async fn vocabulary_suggestions(bridge: tauri::State<'_, Bridge>, limit: Option<usize>) -> Result<voltip_core::vocabulary::SuggestionsAnswer, String> {
    history_read(&bridge, move |b| b.vocabulary_suggestions(limit)).await
}

/// How long 加入词典 and 撤销 on a learning suggestion wait for the core's answer.
const SUGGESTION_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// 加入词典 on a learning suggestion (docs/dictation.md §16.10): a new entry from history entry
/// `history_id`, or `heard` added to the entry with that spelling. Answers with what 撤销 needs, or
/// why nothing changed; a pair that is not one is refused here.
#[tauri::command]
async fn vocabulary_suggestion_accept(
    bridge: tauri::State<'_, Bridge>,
    heard: String,
    polished: String,
    history_id: uuid::Uuid,
    destination: Option<voltip_core::vocabulary::DictionaryTarget>,
) -> Result<voltip_core::vocabulary::AcceptOutcome, String> {
    Ok(bridge.vocabulary_suggestion_accept(heard, polished, history_id, destination, SUGGESTION_WAIT).await?)
}

/// 撤销 of an accepted suggestion, while the entry is still as the accept left it.
#[tauri::command]
async fn vocabulary_suggestion_undo(bridge: tauri::State<'_, Bridge>, id: uuid::Uuid) -> Result<voltip_core::vocabulary::UndoOutcome, String> {
    Ok(bridge.vocabulary_suggestion_undo(id, SUGGESTION_WAIT).await?)
}

/// 加入词典 for several learning suggestions at once (docs/dictation.md §16.10): in order, with one
/// write; answers what became of each pair and what 撤销 sends back. A batch with a pair that is not
/// one is refused here, whole.
#[tauri::command]
async fn vocabulary_suggestions_accept(
    bridge: tauri::State<'_, Bridge>,
    pairs: Vec<voltip_core::vocabulary::SuggestionPick>,
    destination: Option<voltip_core::vocabulary::DictionaryTarget>,
) -> Result<voltip_core::vocabulary::BatchAcceptOutcome, String> {
    Ok(bridge.vocabulary_suggestions_accept(pairs, destination, SUGGESTION_WAIT).await?)
}

/// 忽略 for several learning suggestions at once, with one write; answers what 撤销 sends back.
#[tauri::command]
async fn vocabulary_suggestions_ignore(
    bridge: tauri::State<'_, Bridge>,
    target: Option<voltip_core::vocabulary::DictionaryTarget>,
    pairs: Vec<voltip_core::vocabulary::SuggestionPair>,
) -> Result<voltip_core::vocabulary::BatchIgnoreOutcome, String> {
    Ok(bridge.vocabulary_suggestions_ignore(target, pairs, SUGGESTION_WAIT).await?)
}

/// 撤销 of a batch: the entries it made or added to, while they are as it left them, or the pairs
/// it ignored.
#[tauri::command]
async fn vocabulary_suggestions_undo(bridge: tauri::State<'_, Bridge>, id: uuid::Uuid) -> Result<voltip_core::vocabulary::BatchUndoOutcome, String> {
    Ok(bridge.vocabulary_suggestions_undo(id, SUGGESTION_WAIT).await?)
}

/// 忽略 on a learning suggestion: the pair is left out from now on.
#[tauri::command]
fn vocabulary_suggestion_ignore(
    bridge: tauri::State<'_, Bridge>,
    target: Option<voltip_core::vocabulary::DictionaryTarget>,
    heard: String,
    polished: String,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::VocabularySuggestionIgnore { heard, polished, target })?)
}

/// 撤销 of an 忽略: the pair is suggested again.
#[tauri::command]
fn vocabulary_suggestion_unignore(
    bridge: tauri::State<'_, Bridge>,
    target: Option<voltip_core::vocabulary::DictionaryTarget>,
    heard: String,
    polished: String,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::VocabularySuggestionUnignore { heard, polished, target })?)
}

/// Query (docs/dictation.md §16.10): the rules page's hints — duplicate rules, rules that turn each
/// other back, and rules that undo a dictionary entry.
#[tauri::command]
fn rules_warnings(bridge: tauri::State<'_, Bridge>) -> Vec<voltip_core::vocabulary::RuleWarning> {
    bridge.rules_warnings()
}

/// Append a scene (docs/dictation.md §18.6). A draft that is wrong on its own (no app, a bad
/// language code, over a limit) is refused here; a clash with the list comes back as an `error` event.
#[tauri::command]
fn scenes_add(bridge: tauri::State<'_, Bridge>, scene: SceneDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesAdd { scene })?)
}

/// Replace a scene's name, flag, match and overrides (id and position stay).
#[tauri::command]
fn scenes_update(bridge: tauri::State<'_, Bridge>, id: String, scene: SceneDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesUpdate { id, scene })?)
}

/// Delete a scene.
#[tauri::command]
fn scenes_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesRemove { id })?)
}

/// Reorder the scenes (every id, new order; order = matching order).
#[tauri::command]
fn scenes_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesReorder { ids })?)
}

/// 恢复默认 on a built-in scene (docs/dictation.md §18.10): its applications and overrides back to
/// the defaults; the core re-emits `scenes` (a scene of the user's is refused).
#[tauri::command]
fn scenes_restore(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesRestore { id })?)
}

/// One built-in scene's term pack, what 查看术语 lists.
#[derive(serde::Serialize)]
struct BuiltinSceneTerms {
    id: voltip_core::BuiltinScene,
    terms: &'static [&'static str],
}

/// Query: every built-in scene's term pack (§18.10), in the order the scene list appends them.
#[tauri::command]
fn scenes_builtin() -> Vec<BuiltinSceneTerms> {
    voltip_core::BuiltinScene::ALL.into_iter().map(|id| BuiltinSceneTerms { id, terms: voltip_core::vocabulary::packs::terms(id) }).collect()
}

/// Append a custom preset (docs/dictation.md §21). A draft that is wrong on its own is refused
/// here; a clash with the list (a duplicate name, the cap) comes back as an `error` event.
#[tauri::command]
fn presets_add(bridge: tauri::State<'_, Bridge>, preset: PresetDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsAdd { preset })?)
}

/// Replace a custom preset's name and instruction.
#[tauri::command]
fn presets_update(bridge: tauri::State<'_, Bridge>, id: String, preset: PresetDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsUpdate { id, preset })?)
}

/// Delete a custom preset.
#[tauri::command]
fn presets_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsRemove { id })?)
}

/// 试运行: `text` through the current clean-up with a saved preset or the instruction being
/// edited; the answer arrives as a `preset_try` event carrying `id`.
#[tauri::command]
fn presets_try(bridge: tauri::State<'_, Bridge>, id: u64, preset: Option<String>, prompt: Option<String>, text: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsTry { id, preset, prompt, text })?)
}

/// Query: every built-in preset's text (task, rules, examples; the output contract is added to
/// every preset and is not part of it), in the order the interface lists them: what 复制为自定义
/// starts from.
#[tauri::command]
fn presets_builtin() -> Vec<dictation::BuiltinPresetText> {
    dictation::builtin_preset_texts()
}

/// What of a take's context may go to the LLM (§18.5); the core persists and re-emits `settings`.
#[tauri::command]
fn settings_set_context_sharing(bridge: tauri::State<'_, Bridge>, app_name: bool, window_title: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetContextSharing { app_name, window_title })?)
}

/// The scene a take runs with where no foreground probe picks one: the phone's talk card. The
/// desktop has a probe, so it never uses it; the command is shared state like every setting.
#[tauri::command]
fn settings_set_pinned_scene(bridge: tauri::State<'_, Bridge>, id: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPinnedScene { id })?)
}

/// How the phone's talk button records (docs/dictation.md §20.11): the desktop has no talk button
/// and only stores it.
#[tauri::command]
fn settings_set_phone_talk(bridge: tauri::State<'_, Bridge>, mode: PhoneTalkMode) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPhoneTalk { mode })?)
}

/// The local speech service (docs/dictation.md §23.6): on / off, its port, the preset and scene of
/// its `voltip` requests. The core applies it at once and re-emits `settings` and `serve`.
#[tauri::command]
fn settings_set_serve(bridge: tauri::State<'_, Bridge>, enabled: bool, port: u16, preset: Option<String>, scene: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetServe { enabled, port, preset, scene })?)
}

/// The service's token goes to the clipboard; it never reaches the webview.
#[tauri::command]
fn serve_copy_token(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ServeCopyToken)?)
}

/// A new token for the service; clients need it from now on.
#[tauri::command]
fn serve_rotate_token(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ServeRotateToken)?)
}

/// The local MCP service (docs/dictation.md §25): on / off, its port, what the AI tools on this
/// computer may read and change. The core applies it at once and re-emits `settings` and `mcp`.
#[tauri::command]
fn settings_set_mcp(
    bridge: tauri::State<'_, Bridge>,
    enabled: bool,
    port: u16,
    read: voltip_core::mcp::McpRead,
    history_range: voltip_core::mcp::HistoryRange,
    write: voltip_core::mcp::McpWrite,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetMcp { enabled, port, read, history_range, write })?)
}

/// The MCP service's token goes to the clipboard; it never reaches the webview.
#[tauri::command]
fn mcp_copy_token(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::McpCopyToken)?)
}

/// A new token for the MCP service; the AI tools need it from now on.
#[tauri::command]
fn mcp_rotate_token(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::McpRotateToken)?)
}

/// The command that connects an AI tool, with the real token, goes to the clipboard.
#[tauri::command]
fn mcp_copy_setup(bridge: tauri::State<'_, Bridge>, client: voltip_core::mcp::SetupClient) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::McpCopySetup { client })?)
}

/// Undo an AI tool's write from the recent activity.
#[tauri::command]
fn mcp_undo(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::McpUndo { id })?)
}

/// The proxy every connection goes through (docs/dictation.md §24): the mode, the manual proxy's
/// fields, and its password for the keychain (`null` keeps the saved one, `""` removes it). The
/// core re-emits `settings` and `network`.
#[tauri::command]
fn settings_set_proxy(
    bridge: tauri::State<'_, Bridge>,
    mode: voltip_core::ProxyMode,
    server: Option<String>,
    username: Option<String>,
    no_proxy: String,
    password: Option<String>,
) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetProxy { mode, server, username, no_proxy, password })?)
}

/// Read the system's proxy again (the 网络 pane opened); answered by a `network` event.
#[tauri::command]
fn network_refresh(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::NetworkRefresh)?)
}

/// The user's Home Assistant (docs/dictation.md §36): its address and Assist pipeline, and the
/// token for the keychain (`null` keeps the saved one, `""` removes it). The core checks and
/// persists them, re-emits `settings` and `home`, and syncs the names again; a refusal arrives as
/// an `error` event.
#[tauri::command]
fn settings_set_home(bridge: tauri::State<'_, Bridge>, url: Option<String>, pipeline: Option<String>, token: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetHome { url, pipeline, token })?)
}

/// 测试连接 (docs/dictation.md §36): sign in to Home Assistant with the form's values (absent or
/// blank: the saved ones; the token is never stored by it); answered by a `home_probe` event.
#[tauri::command]
fn home_probe(bridge: tauri::State<'_, Bridge>, url: Option<String>, token: Option<String>, pipeline: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HomeProbe { url, token, pipeline })?)
}

/// Read the names of Home Assistant's areas, devices and entities again now (docs/dictation.md
/// §36); a `home` event says how it went.
#[tauri::command]
fn home_sync_names(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HomeSyncNames)?)
}

/// Close the built-in AI polish service's notice (docs/dictation.md §3.6); it stays away a day.
#[tauri::command]
fn refine_notice_close(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RefineNoticeClose)?)
}

/// Close the notice that the built-in clean-up stopped (docs/dictation.md §3.19); the core answers
/// with a `refine_retired` event.
#[tauri::command]
fn refine_retired_close(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RefineRetiredClose)?)
}

/// The user saw, or closed, the reminder that the built-in clean-up closes (docs/dictation.md
/// §3.19); the core answers with a `refine_closing` event.
#[tauri::command]
fn refine_reminder(bridge: tauri::State<'_, Bridge>, reminder: RefineReminder) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RefineReminder { reminder })?)
}

/// The setup guide was left (docs/dictation.md §15.1): it does not open by itself again.
#[tauri::command]
fn setup_guide_close(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SetupGuideClose)?)
}

/// An automatic prompt was closed, or was on screen for three seconds (docs/dictation.md §40); the
/// core answers with a `prompts` event.
#[tauri::command]
fn prompt_shown(bridge: tauri::State<'_, Bridge>, kind: PromptKind, moment: Option<StarMoment>, silent: Option<bool>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PromptShown { kind, moment, silent: silent.unwrap_or(false) })?)
}

/// The browser opened the project's page for a Star (docs/dictation.md §40).
#[tauri::command]
fn star_opened(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::StarOpened)?)
}

/// The user says they follow the official account (docs/dictation.md §40).
#[tauri::command]
fn wechat_followed(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::WechatFollowed)?)
}

/// Close the notice of the keys an update gave (docs/dictation.md §39.5) for good.
#[tauri::command]
fn keys_notice_dismiss(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::KeysNoticeDismiss)?)
}

/// Ask the built-in service for this device's usage now (docs/dictation.md §27).
#[tauri::command]
fn usage_refresh(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::UsageRefresh)?)
}

/// Close a usage notice for the rest of the day (docs/dictation.md §27).
#[tauri::command]
fn usage_notice_dismiss(bridge: tauri::State<'_, Bridge>, notice: voltip_core::usage::UsageNotice) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::UsageNoticeDismiss { notice })?)
}

/// Query: the applications the history saw, newest first (the scene editor's picker, §18.6).
/// Run a history read off the main thread: SQLite blocks (docs/dictation.md §4.4).
async fn history_read<T: Send + 'static>(
    bridge: &Bridge,
    read: impl FnOnce(&Bridge) -> Result<T, voltip_tauri_bridge::BridgeError> + Send + 'static,
) -> Result<T, String> {
    let bridge = bridge.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || read(&bridge)).await.map_err(|e| e.to_string())??)
}

/// The applications the history saw, newest first (docs/dictation.md §18.6): what the scene
/// editor offers to pick from.
#[tauri::command]
async fn recent_apps(bridge: tauri::State<'_, Bridge>) -> Result<Vec<AppRef>, String> {
    history_read(&bridge, Bridge::recent_apps).await
}

/// The icons of the applications `ids` as data URLs (docs/dictation.md §18.12), for the ones the
/// history names that have one: at most 100, within a second and a half.
#[tauri::command]
async fn app_icons(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<std::collections::BTreeMap<String, Option<String>>, String> {
    history_read(&bridge, move |b| b.app_icons(&ids)).await
}

/// A page of the history (docs/dictation.md §4.4), filtered, searched and paged in the database:
/// the entries at or after `since_ms` (a local midnight), starred ones, ones not inserted, ones of
/// one `kind`, ones containing `query`; `limit` ≤ 200.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn history_query(
    bridge: tauri::State<'_, Bridge>,
    since_ms: Option<u64>,
    starred: Option<bool>,
    failed: Option<bool>,
    kind: Option<voltip_core::TakeKind>,
    query: Option<String>,
    offset: Option<u32>,
    limit: u32,
) -> Result<voltip_core::HistoryPage, String> {
    let query = voltip_core::HistoryQuery {
        since_ms,
        starred: starred.unwrap_or(false),
        failed: failed.unwrap_or(false),
        kind,
        query: query.unwrap_or_default(),
        offset: offset.unwrap_or(0),
        limit,
    };
    history_read(&bridge, move |b| b.history_query(&query)).await
}

/// One history entry by id; `null` once it is gone.
#[tauri::command]
async fn history_entry(bridge: tauri::State<'_, Bridge>, id: uuid::Uuid) -> Result<Option<voltip_core::HistoryEntry>, String> {
    history_read(&bridge, move |b| b.history_entry(id)).await
}

#[tauri::command]
async fn history_edits(
    bridge: tauri::State<'_, Bridge>,
    ids: Vec<uuid::Uuid>,
) -> Result<std::collections::BTreeMap<uuid::Uuid, voltip_core::history::EntryEdits>, String> {
    history_read(&bridge, move |b| b.history_edits(&ids)).await
}

#[tauri::command]
async fn history_edit(
    bridge: tauri::State<'_, Bridge>,
    id: uuid::Uuid,
    expected: Option<uuid::Uuid>,
    change: voltip_core::history::EditChange,
) -> Result<voltip_core::history::EntryEdits, String> {
    bridge.history_edit(id, expected, change).await.map_err(String::from)
}

/// The home page's statistics (docs/dictation.md §4.5): the dictations between each two of the
/// local midnights in `boundaries`, and over the whole history.
#[tauri::command]
async fn history_stats(bridge: tauri::State<'_, Bridge>, boundaries: Vec<u64>) -> Result<voltip_core::HistoryStats, String> {
    history_read(&bridge, move |b| b.history_stats(&boundaries)).await
}

/// How often each dictionary entry and rule fired in the history (docs/dictation.md §16.3).
#[tauri::command]
async fn history_hits(bridge: tauri::State<'_, Bridge>) -> Result<voltip_core::HistoryHits, String> {
    history_read(&bridge, Bridge::history_hits).await
}

/// A phone's copy of a computer's history (docs/dictation.md §20.8): the same command surface as
/// the phone, empty on the desktop, which keeps no copies.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn mirror_history_query(
    bridge: tauri::State<'_, Bridge>,
    desktop: String,
    since_ms: Option<u64>,
    starred: Option<bool>,
    failed: Option<bool>,
    kind: Option<voltip_core::TakeKind>,
    query: Option<String>,
    offset: Option<u32>,
    limit: u32,
) -> Result<voltip_core::HistoryPage, String> {
    let query = voltip_core::HistoryQuery {
        since_ms,
        starred: starred.unwrap_or(false),
        failed: failed.unwrap_or(false),
        kind,
        query: query.unwrap_or_default(),
        offset: offset.unwrap_or(0),
        limit,
    };
    history_read(&bridge, move |b| b.mirror_history_query(&desktop, &query)).await
}

/// One entry of a copy (none on the desktop).
#[tauri::command]
async fn mirror_history_entry(bridge: tauri::State<'_, Bridge>, desktop: String, id: uuid::Uuid) -> Result<Option<voltip_tauri_bridge::MirrorEntry>, String> {
    history_read(&bridge, move |b| b.mirror_history_entry(&desktop, id)).await
}

/// A copied computer's settings (none on the desktop).
#[tauri::command]
async fn mirror_profile(bridge: tauri::State<'_, Bridge>, desktop: String) -> Result<Option<voltip_core::sync::Profile>, String> {
    history_read(&bridge, move |b| b.mirror_profile(&desktop)).await
}

/// Microphones the native audio backend can open (`voltip-audio`), default first.
#[tauri::command]
async fn audio_devices() -> Result<Vec<audio::Device>, String> {
    audio::devices().await
}

/// The output devices a take can record the computer's sound from, default first, and whether that
/// works here (docs/dictation.md §22).
#[tauri::command]
async fn audio_outputs() -> Result<audio::Outputs, String> {
    audio::outputs().await
}

/// Subscribe to the input level stream for `device_id` (default device when `None`); frames arrive
/// on `on_frame`. Returns the subscription id for `audio_meter_stop`. The hub owns the microphone:
/// while a dictation records, frames come from the recorder instead of a second device open.
#[tauri::command]
async fn audio_meter_start<R: Runtime>(
    webview: tauri::Webview<R>,
    hub: tauri::State<'_, Arc<audio::AudioHub>>,
    device_id: Option<String>,
    takes_only: Option<bool>,
    on_frame: tauri::ipc::Channel<audio::Frame>,
) -> Result<u64, String> {
    // Owned by the calling window: when it goes, so does the subscription (`window_gone`).
    audio::start(hub.inner().clone(), Some(webview.label().to_owned()), device_id, takes_only.unwrap_or(false), on_frame).await
}

/// Remove one level subscriber; the device meter closes with the last one.
#[tauri::command]
fn audio_meter_stop(hub: tauri::State<'_, Arc<audio::AudioHub>>, id: u64) -> Result<(), String> {
    hub.unsubscribe(id);
    Ok(())
}

/// The state the pill window should show right now (pulled by the overlay webview on mount). A
/// drag the page was in the middle of before it loaded again is over.
#[tauri::command]
fn overlay_state<R: Runtime>(app: tauri::AppHandle<R>, slot: tauri::State<'_, overlay::OverlaySlot>) -> String {
    overlay::page_loaded(&app);
    slot.current()
}

/// One message of a drag of the pill (docs/dictation.md §38). Not async: the messages of a drag run
/// on the main thread in the order they come, and the window moves at once. `x`, `y`: at the start,
/// where on the pill's page the pointer was pressed, from its top-left, in device pixels.
#[tauri::command]
fn overlay_drag<R: Runtime>(app: tauri::AppHandle<R>, phase: overlay::DragPhase, id: u64, seq: u64, x: Option<f64>, y: Option<f64>) {
    overlay::drag(&app, phase, id, seq, x.zip(y));
}

/// Whether the pill can be dragged in this session (docs/dictation.md §38).
#[tauri::command]
fn overlay_movable(slot: tauri::State<'_, overlay::OverlaySlot>) -> bool {
    slot.movable()
}

/// The pill's page needs a window of `height` logical pixels (docs/dictation.md §39.10), and the pill
/// is in `areas` of it; without them it is where it was. Not async: it runs on the main thread, in
/// order with the messages of a drag. Answers the height the window has and the side it grew on.
#[tauri::command]
fn overlay_resize<R: Runtime>(app: tauri::AppHandle<R>, height: f64, areas: Option<Vec<pill_clicks::ClickArea>>) -> pill_extent::PillExtent {
    if areas.is_some() {
        overlay::take_clicks(&app, areas);
    }
    overlay::resize(&app, height)
}

/// Whether 设置 opens in a window of its own (docs/frontend.md §4): on Windows and Linux.
#[tauri::command]
fn settings_window_supported() -> bool {
    settings_window::supported()
}

/// Open 设置 on `section` in its own window, or bring the open one forward on it (docs/frontend.md
/// §4); false where 设置 stays the dialog. Async: on Windows, a window made from a synchronous
/// command deadlocks the event loop.
#[tauri::command]
async fn settings_window_open<R: Runtime>(app: tauri::AppHandle<R>, section: String, title: String) -> Result<bool, String> {
    let owned = app.try_state::<ShellOptions>().is_some_and(|o| o.owns_windows);
    // Building a window and waiting for the previous one's Destroyed must leave both
    // the event loop and the async workers free to answer the page's commands.
    tauri::async_runtime::spawn_blocking(move || settings_window::open(&app, &section, &title, owned)).await.map_err(|e| e.to_string())?
}

/// The prepared document waits here until the underlying window is actually requested.
#[tauri::command]
async fn settings_window_start<R: Runtime>(window: tauri::WebviewWindow<R>, ticket: u64) -> Result<String, &'static str> {
    if window.label() != settings_window::SETTINGS_WINDOW {
        return Err("settings_window_only");
    }
    let slot = window.try_state::<settings_window::SettingsWindowSlot>().ok_or("settings_window_inactive")?;
    settings_window::start(&slot, ticket).await
}

/// The settings window's page has painted its state: the window shows. Answers the group asked for
/// while the page was loading (`null` when none), for the page to show.
#[tauri::command]
fn settings_window_ready<R: Runtime>(app: tauri::AppHandle<R>) -> Option<String> {
    settings_window::ready(&app)
}

/// A page of the main window that the settings window hands over (docs/frontend.md §4): 反馈
/// from 关于, the setup guide from 通用.
#[tauri::command]
fn main_window_navigate<R: Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<(), String> {
    settings_window::hand_over(&app, &path)
}

/// Query (docs/dictation.md §15.1): what the OS currently grants. The onboarding step and the home
/// page's notice poll it every second while on screen. Linux answers `not_applicable` for
/// everything. A newly granted Accessibility also brings a lone-key trigger that failed without
/// it back (`hotkey::after_permission_read`): granting needs no restart.
#[tauri::command]
async fn permissions_status<R: Runtime>(app: tauri::AppHandle<R>) -> platform::PermissionReport {
    let report = platform::permissions_status().await;
    if let (Some(bridge), Some(registry)) = (app.try_state::<Bridge>(), app.try_state::<Arc<hotkey::HotkeyRegistry>>()) {
        hotkey::after_permission_read(bridge.inner(), registry.inner(), report.accessibility);
    }
    report
}

/// Ask the OS for one permission (macOS: the system prompt / System Settings pane). A no-op that
/// still succeeds where nothing needs asking, so the webview has no platform branch.
#[tauri::command]
async fn permissions_request(permission: platform::Permission) -> Result<(), String> {
    platform::permissions_request(permission).await
}

/// Query (§15.3): would an injection into the current foreground window land? Windows compares
/// integrity levels and checks for the secure desktop; other hosts answer `proceed`, unchecked.
#[tauri::command]
fn inject_preflight() -> platform::InjectPreflight {
    platform::inject_preflight()
}

/// 「粘贴到上一个窗口」 on the home and history pages (`paste::paste_text`): refused while a take
/// runs; otherwise Voltip gets out of the way and the core pastes into the window that came to the
/// front, or copies. Answers what became of the text; the main window comes back unless it went
/// into the other window.
#[tauri::command]
async fn paste_text<R: Runtime>(app: tauri::AppHandle<R>, text: String) -> voltip_core::paste::PasteOutcome {
    paste::paste_text(&app, text).await
}

/// The result card's 复制 (docs/dictation.md §28, `paste::overlay_copy`): the text onto the native
/// clipboard through the core; refused for an empty or too long text, or when it cannot be written.
#[tauri::command]
async fn overlay_copy<R: Runtime>(app: tauri::AppHandle<R>, text: String) -> Result<(), String> {
    paste::overlay_copy(&app, text).await.map_err(|reason| format!("overlay_copy: {reason:?}"))
}

/// The result card's 粘贴 (docs/dictation.md §28, `paste::overlay_paste`): into the window in front,
/// or — Voltip in front — the history's way; answered like `paste_text`.
#[tauri::command]
async fn overlay_paste<R: Runtime>(app: tauri::AppHandle<R>, text: String) -> voltip_core::paste::PasteOutcome {
    paste::overlay_paste(&app, text).await
}

/// The answer card's 插入 (docs/dictation.md §39.3, `paste::ask_insert`): the answer on screen goes
/// the way of the result card's 粘贴; answered like `paste_text`.
#[tauri::command]
async fn ask_insert<R: Runtime>(app: tauri::AppHandle<R>) -> voltip_core::paste::PasteOutcome {
    paste::ask_insert(&app).await
}

/// The result card's 打开历史 (docs/dictation.md §28): the main window comes up on its history page.
#[tauri::command]
fn open_history<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    show_main_window(&app);
    app.emit_to(MAIN_WINDOW, MAIN_REQUEST_EVENT, serde_json::json!({ "action": "history" })).map_err(|e| e.to_string())
}

/// The learn notice's 查看 (docs/dictation.md §35): the main window comes up on the dictionary's
/// learning suggestions.
#[tauri::command]
fn open_suggestions<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    show_main_window(&app);
    app.emit_to(MAIN_WINDOW, MAIN_REQUEST_EVENT, serde_json::json!({ "action": "suggestions" })).map_err(|e| e.to_string())
}

/// The learn notice's 打开设置 while the history is off (docs/dictation.md §35): the main window
/// comes up on 设置 › 隐私与数据.
#[tauri::command]
fn open_privacy<R: Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    show_main_window(&app);
    app.emit_to(MAIN_WINDOW, MAIN_REQUEST_EVENT, serde_json::json!({ "action": "privacy" })).map_err(|e| e.to_string())
}

/// 从选中文字学习 (docs/dictation.md §35) from the hotkey or `--learn-selection`: the core copies the
/// selection in front and learns from it; the pill shows the notice.
pub fn learn_selection<R: Runtime>(app: &tauri::AppHandle<R>, source: voltip_core::EdgeSource) {
    let Some(bridge) = app.try_state::<Bridge>() else {
        tracing::warn!(?source, "learn selection before the core is up; dropped");
        return;
    };
    if let Err(e) = bridge.learn_selection(source) {
        tracing::warn!(error = %e, ?source, "learn selection not accepted");
    }
}

/// What the shell wires besides the core.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShellOptions {
    /// Register `Settings.hotkey` with the OS through the global-shortcut plugin (and the
    /// single-instance plugin that forwards `voltip --toggle` / `--cancel`). Needs a real window
    /// system; the mock runtime used by tests turns it off.
    pub global_hotkey: bool,
    /// `voltip --start-hidden`: leave the main window hidden (tray and hotkey only). The window is
    /// declared invisible in `tauri.conf.json` and shown from the setup hook otherwise.
    pub start_hidden: bool,
    /// Opened by the current user’s login registration.
    pub login_start: bool,
    /// Show a folder in the system's file manager (`backup_folder_open`). Off on the mock runtime:
    /// the tests call every command, and a test run must open no window on the desktop it runs on
    /// (a developer's, or the Windows build machine's).
    pub opens_folders: bool,
    /// Show the keychain notice as a native dialog and quit once it is closed (docs/dictation.md
    /// §34). Off on the mock runtime: a test run opens no window and keeps its process; the
    /// notice is then only logged and managed as [`keychain_notice::KeychainUnavailable`].
    pub shows_notices: bool,
    /// Make the main window the owner of 设置's own window (Windows), or what it is transient for
    /// (Linux; docs/frontend.md §4). Off on the mock runtime, whose windows have no native handle.
    pub owns_windows: bool,
}

impl ShellOptions {
    /// Production wiring.
    pub const PRODUCTION: Self =
        Self { global_hotkey: true, start_hidden: false, login_start: false, opens_folders: true, shows_notices: true, owns_windows: true };
    /// Headless / mock-runtime wiring.
    pub const HEADLESS: Self =
        Self { global_hotkey: false, start_hidden: false, login_start: false, opens_folders: false, shows_notices: false, owns_windows: false };

    /// Production wiring with `--start-hidden`.
    pub const fn hidden(self, start_hidden: bool) -> Self {
        Self { start_hidden, ..self }
    }
}

/// Label of the main window in `tauri.conf.json`.
pub const MAIN_WINDOW: &str = "main";

/// Window `label` is gone (its ×, Esc, the window manager). What its page started and could no
/// longer end ends here: 设置 in a window of its own (docs/frontend.md §4) closes without its page
/// running its clean-up (review of 2026-12-03). A level meter it subscribed goes, so a microphone
/// test running when it closed does not keep the device open; a chord recording it started ends, so
/// the global hotkeys it suspended come back.
pub fn window_gone<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    if let Some(hub) = app.try_state::<Arc<audio::AudioHub>>() {
        hub.unsubscribe_owner(label);
    }
    if let Some(registry) = app.try_state::<Arc<hotkey::HotkeyRegistry>>()
        && registry.capture_owner_is(label)
    {
        tracing::info!(window = label, "the window recording a chord is gone; the hotkeys come back");
        registry.set_capture_owner(None);
        match (app.try_state::<ShellOptions>(), app.try_state::<Bridge>()) {
            (Some(options), Some(bridge)) if options.global_hotkey => hotkey::set_capture(app, &bridge, &registry, false),
            _ => registry.set_capturing_flag(false),
        }
    }
    if label == settings_window::SETTINGS_WINDOW
        && let Some(slot) = app.try_state::<settings_window::SettingsWindowSlot>()
        && settings_window::closed(&slot)
    {
        settings_window::refresh(app);
    }
}

/// What the shell does with a window's events. Closing the main window hides it where the tray or
/// the Dock brings it back and quits elsewhere (`platform::on_window_event`); a window that is
/// destroyed takes along what its page started ([`window_gone`]).
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    main_window::on_window_event(window, event);
    settings_place::on_window_event(window, event);
    platform::on_window_event(window, event);
    if window.label() == MAIN_WINDOW
        && (matches!(event, tauri::WindowEvent::Focused(true) | tauri::WindowEvent::CloseRequested { .. })
            || (cfg!(windows) && matches!(event, tauri::WindowEvent::Resized(_))))
    {
        settings_window::schedule(window.app_handle());
    }
    if window.label() == settings_window::SETTINGS_WINDOW
        && matches!(event, tauri::WindowEvent::CloseRequested { .. })
        && let Some(slot) = window.try_state::<settings_window::SettingsWindowSlot>()
    {
        settings_window::closing(&slot);
    }
    if matches!(event, tauri::WindowEvent::Destroyed) {
        window_gone(window.app_handle(), window.label());
    }
}

/// Event to the main window for something its webview finishes once the window is up: the tray's
/// 设置… and 检查更新… (`platform::tray`), the result card's 打开历史 (`{ "action": "history" }`,
/// docs/dictation.md §28), and a page 设置's own window hands over (`{ "action": "navigate", "path" }`,
/// docs/frontend.md §4).
pub const MAIN_REQUEST_EVENT: &str = "voltip://tray";

/// Bring the main window to the front: a second launch without arguments, a tray click, and the
/// macOS Dock / `open -a` reopen all end here (`main_window::bring_up`).
pub fn show_main_window<R: Runtime>(app: &tauri::AppHandle<R>) {
    // The keychain notice is up (docs/dictation.md §34): the core never started, the window is empty.
    if app.try_state::<keychain_notice::KeychainUnavailable>().is_some() {
        tracing::info!("the keychain notice is up; the main window stays hidden");
        return;
    }
    startup::showing(app);
    main_window::bring_up(app);
    settings_window::schedule(app);
}

/// Apply a second invocation's arguments to this (running) instance: `--quit` exits, `--toggle` /
/// `--edit-toggle` / `--home-toggle` / `--translate-toggle` / `--ask-toggle` /
/// `--translate-selection` / `--cancel` reach the core as a CLI edge of the key they name / a cancel; anything else brings the main window to the front.
pub fn on_second_instance<R: Runtime>(app: &tauri::AppHandle<R>, args: &[String]) {
    if cli::Cli::parse_args(args).is_ok_and(|cli| cli.login_start) {
        return;
    }
    #[cfg(any(target_os = "macos", test))]
    if let Some(id) = cli::Cli::parse_args(args).ok().and_then(|cli| cli.apply_staged_update) {
        update::local::receive(app, &id);
        return;
    }
    if cli::quit_from_args(args) {
        tracing::info!("quit requested by a second invocation");
        app.exit(0);
        return;
    }
    if cli::copy_last_from_args(args) {
        copy_last::run(app, "cli");
        return;
    }
    if cli::learn_selection_from_args(args) {
        learn_selection(app, voltip_core::EdgeSource::Cli);
        return;
    }
    match cli::remote_from_args(args) {
        Some(remote) => match app.try_state::<Bridge>() {
            Some(bridge) => {
                if let Err(e) = bridge.dispatch(remote.command()) {
                    tracing::warn!(error = %e, ?remote, "remote control not accepted");
                } else {
                    tracing::info!(?remote, "remote control applied");
                }
            }
            None => tracing::warn!(?remote, "remote control before the core is up; dropped"),
        },
        None => show_main_window(app),
    }
}

/// Start the core with the shell's dictation `ports`, forward every [`voltip_core::ui::UiEvent`]
/// onto the webview event bus and manage the [`Bridge`] as Tauri state so the commands above can
/// reach it.
pub fn attach_bridge<R: Runtime>(
    app: &tauri::AppHandle<R>,
    config: CoreConfig,
    store: Arc<dyn SecretStore>,
    options: ShellOptions,
    ports: dictation::ShellPorts,
) -> Result<(), BridgeError> {
    let dictation::ShellPorts { dictation: ports, hub, names } = ports;
    let mut config = config;
    // docs/dictation.md §28: the desktop's pill shows the result cards.
    config.result_cards = true;
    // docs/dictation.md §15.1: a new install's first start opens the setup guide.
    config.opens_setup_guide = true;
    let data_dir = config.data_dir.clone();
    let quiet = options.start_hidden && (!options.login_start || startup::login_can_start_hidden(&data_dir));
    app.manage(startup::Startup::new(&data_dir, options.global_hotkey));
    // The paste button asks the same probe the core does (`paste::PasteProbe`).
    let paste_probe = paste::PasteProbe(ports.probe.clone());
    // The updater exists only in the production wiring and only when the build carries a source; a
    // config managed on the builder before `setup` wins (tests point it at a local manifest server
    // and register the plugin themselves).
    let updater_config = app
        .try_state::<update::UpdaterConfig>()
        .map(|c| c.inner().clone())
        .or_else(|| if options.global_hotkey { update::UpdaterConfig::from_build() } else { None });
    let updater = Arc::new(update::UpdateSlot::new(updater_config, &config.data_dir).with_network(&config.network));
    app.manage(restart::Restart::new(store.clone()));
    // docs/dictation.md §24: feedback goes through the same proxy as everything else.
    app.manage(Arc::clone(&config.network));
    // Tauri runs `setup` on the UI thread, outside any Tokio context; the core spawns its tasks
    // with `tokio::spawn`, so it has to be started from Tauri's own runtime.
    // Subscribed before the core starts: the first `state` event must reach the webview bus even
    // when the core is ready before this thread gets to subscribe (broadcast drops earlier events).
    let (bridge, events) = tauri::async_runtime::block_on(async { Bridge::start_subscribed(config, store, ports) })?;
    let handle = app.clone();
    let forwarding = bridge.clone();
    // A window that missed events gets the whole state (docs/dictation.md §33.2).
    tauri::async_runtime::spawn(async move { forwarding.forward(events, |ev| handle.emit(UI_EVENT_NAME, ev)).await });
    // What the local models can run on (docs/dictation.md §10.6), off the UI thread: the first
    // enumeration initialises the build's GPU backends.
    {
        let bridge = bridge.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let machine = voltip_asr_local::hardware();
            tracing::info!(cpu_threads = machine.cpu_threads, gpus = ?machine.gpus.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), "compute devices");
            bridge.publish(UiEvent::Hardware(dictation::hardware_status(&machine)));
        });
    }
    // docs/dictation.md §18.2: the applications are named in the interface's language.
    names.follow_settings(&bridge);
    // The global hotkey follows `Settings.hotkey`: registered now, re-registered on every change,
    // and reported back into the same state the webview reads.
    let registry = Arc::new(hotkey::HotkeyRegistry::default());
    // A hold-to-talk take whose key-up got lost ends once the key reads as up (docs/dictation.md §29).
    held::follow(bridge.clone(), registry.clone());
    if options.global_hotkey {
        // What the first take's lookup of an application would wait for (docs/dictation.md §18.2).
        tauri::async_runtime::spawn_blocking(voltip_apps::prepare);
        // The pill window is prewarmed hidden so the first press only has to show it.
        if let Err(e) = overlay::prewarm(app) {
            tracing::warn!(error = %e, "overlay prewarm failed; it will be created on first use");
        }
        overlay::follow_dictation(app.clone(), bridge.clone());
        main_thread::follow_takes(app.clone(), bridge.clone());
        hotkey::follow_settings(app.clone(), bridge.clone(), registry.clone());
        // After a wake the lone-key hook checks itself (macOS; docs/dictation.md §29).
        let woken = Arc::downgrade(&registry);
        platform::on_wake(move || {
            if let Some(registry) = woken.upgrade() {
                hotkey::refresh_solo(&registry);
            }
        });
        audio::follow_phone_takes(bridge.clone(), hub.clone());
        platform::install_tray(app, &bridge, quiet, updater.enabled());
    }
    // The main window is declared invisible so `--start-hidden` never flashes it; every other start
    // shows it now that the core is up, at its size.
    main_window::open(app, &data_dir);
    #[cfg(target_os = "linux")]
    if options.global_hotkey {
        startup::install(app.clone(), bridge.clone(), quiet && options.login_start);
    }
    if !quiet
        && let Some(window) = app.get_webview_window(MAIN_WINDOW)
        && let Err(e) = window.show()
    {
        tracing::warn!(error = %e, "main window show failed");
    }
    // `core_state().update` and the stream agree from the first frame: `disabled` or `idle`.
    bridge.publish(UiEvent::Update(updater.status()));
    if updater.enabled() {
        update::follow_settings(app.clone(), bridge.clone(), updater.clone());
    }
    app.manage(updater);
    app.manage(registry);
    app.manage(bridge);
    app.manage(options);
    app.manage(hub);
    app.manage(overlay::OverlaySlot::default());
    app.manage(settings_window::SettingsWindowSlot::default());
    app.manage(settings_place::SettingsPlace::new(&data_dir));
    #[cfg(target_os = "linux")]
    settings_window::watch_minimise(app);
    if !quiet {
        settings_window::schedule(app);
    }
    app.manage(overlay::PillStacking::default());
    app.manage(feedback::Attachments::default());
    app.manage(paste_probe);
    Ok(())
}

/// Register the plugins, the command handlers and the setup hook that attaches the bridge.
/// [`run`] feeds it `tauri::Builder::default()` and [`dictation::production_ports`]; tests feed it
/// `tauri::test::mock_builder()` and `voltip_core::dictation::fakes::ports()`.
pub fn build_app<R: Runtime>(
    builder: tauri::Builder<R>,
    config: CoreConfig,
    store: Arc<dyn SecretStore>,
    options: ShellOptions,
    ports: dictation::ShellPorts,
) -> tauri::Builder<R> {
    // Single instance first (the plugin's own requirement): a second `voltip` hands its arguments
    // to this process and exits, so `--toggle` / `--cancel` are remote controls.
    let builder =
        if options.global_hotkey { builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| on_second_instance(app, &args))) } else { builder };
    let builder = builder.plugin(tauri_plugin_opener::init()).plugin(tauri_plugin_dialog::init());
    let builder = if options.global_hotkey { builder.plugin(tauri_plugin_global_shortcut::Builder::new().build()) } else { builder };
    // Window subclasses must be installed on the owner thread, also when settings is recreated.
    #[cfg(target_os = "windows")]
    let builder = if options.global_hotkey && options.owns_windows {
        let menu = tauri::plugin::Builder::<R>::new("voltip-alt-menu")
            .on_window_ready(|window| {
                if matches!(window.label(), MAIN_WINDOW | settings_window::SETTINGS_WINDOW)
                    && !window.hwnd().is_ok_and(|hwnd| voltip_hooks::protect_alt_menu(hwnd.0 as isize))
                {
                    tracing::warn!("could not guard the window menu after a lone dictation trigger");
                }
            })
            .build();
        builder.plugin(menu)
    } else {
        builder
    };
    // The updater plugin reads `plugins.updater` from the context (`run` injects it from the build
    // environment); without a source it is not registered at all.
    let builder = if options.global_hotkey && update::UpdaterConfig::from_build().is_some() {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    let builder = builder.on_window_event(on_window_event);
    builder
        .setup(move |app| match attach_bridge(app.handle(), config, store, options, ports) {
            Ok(()) => Ok(()),
            // docs/dictation.md §34: without the system keychain the core has no identity. The
            // notice says what Voltip needs and quits, where Tauri would panic on a failed setup.
            Err(e) => match keychain_notice::KeychainUnavailable::for_error(&e, platform::system_locale()) {
                Some(blocked) => {
                    tracing::error!(error = %e, "the system keychain is unavailable; showing the notice");
                    keychain_notice::show(app.handle(), blocked, options.shows_notices);
                    Ok(())
                }
                None => Err(std::io::Error::other(e.to_string()).into()),
            },
        })
        .invoke_handler(tauri::generate_handler![
            core_state,
            pairing_start,
            pairing_join_code,
            pairing_join_ticket,
            pairing_confirm,
            pairing_reject,
            pairing_cancel,
            pairing_reset,
            device_forget,
            device_sync_set,
            device_rename,
            send_text,
            phone_take_start,
            phone_take_stop,
            phone_take_cancel,
            phone_text_send,
            sent_texts_clear,
            phone_clipboard_read,
            settings_set_pairing_always_on,
            relay_reconnect,
            settings_set_relay,
            settings_set_theme,
            settings_set_system_theme_pair,
            settings_set_hotkey,
            settings_set_edit_hotkey,
            settings_set_copy_last_hotkey,
            settings_set_learn_hotkey,
            settings_set_home_hotkey,
            settings_set_solo_key,
            settings_set_mode_keys,
            settings_apply_recommended_keys,
            settings_set_translate_targets,
            translate_target_set,
            take_switch_kind,
            settings_set_overlay_style,
            settings_set_microphone,
            settings_set_recording,
            hotkey_capture,
            devices_refresh,
            connectivity_check,
            audio_devices,
            audio_outputs,
            audio_meter_start,
            audio_meter_stop,
            overlay_state,
            dictation_start,
            dictation_stop,
            dictation_cancel,
            dictation_dismiss,
            learn_notice_accept,
            learn_notice_undo,
            learn_notice_dismiss,
            learn_notice_keep,
            hotkey_edge,
            settings_set_activation,
            settings_set_engines,
            settings_patch_engines,
            provider_key_set,
            core_commit,
            engines_quota_reset,
            provider_probe,
            provider_models_refresh,
            chat_thinking_options,
            provider_console_open,
            project_link_open,
            release_page_open,
            guide_open,
            feedback_diagnostics,
            feedback_log,
            feedback_submit,
            feedback_attachment_add,
            feedback_attachment_remove,
            feedback_attachments_clear,
            logs_open,
            history_delete,
            history_clear,
            history_star,
            history_clear_corrected,
            history_process,
            history_process_cancel,
            audio_cache_clear,
            audio_cache_delete,
            audio_retake,
            recognition_trial,
            import_add,
            import_cancel,
            import_retry,
            import_remove,
            imports_state,
            import_pick,
            history_export,
            backup_export,
            backup_open,
            backup_import,
            backup_discard,
            settings_set_backup,
            backup_folder_choose,
            backup_folder_reset,
            backup_folder_open,
            backup_notice_dismiss,
            settings_set_locale,
            settings_set_auto_update,
            settings_set_history,
            settings_set_audio_cache,
            settings_set_overlay,
            update_check,
            update_install,
            update_status,
            model_download,
            model_cancel,
            model_remove,
            model_import,
            model_folder_open,
            model_link_open,
            model_terms_accept,
            model_terms_open,
            models_location_choose,
            models_location_reset,
            models_location_cancel,
            dictionary_add,
            dictionary_update,
            dictionary_remove,
            dictionary_reorder,
            dictionary_manage,
            dictionary_entries,
            rules_add,
            rules_update,
            rules_remove,
            rules_reorder,
            rules_import,
            rules_export,
            vocabulary_preview,
            vocabulary_backtest,
            vocabulary_suggestions,
            vocabulary_suggestion_accept,
            vocabulary_suggestion_undo,
            vocabulary_suggestion_ignore,
            vocabulary_suggestion_unignore,
            vocabulary_suggestions_accept,
            vocabulary_suggestions_ignore,
            vocabulary_suggestions_undo,
            rules_warnings,
            scenes_add,
            scenes_update,
            scenes_remove,
            scenes_reorder,
            scenes_restore,
            scenes_builtin,
            presets_add,
            presets_update,
            presets_remove,
            presets_try,
            presets_builtin,
            settings_set_context_sharing,
            settings_set_pinned_scene,
            settings_set_phone_talk,
            settings_set_serve,
            serve_copy_token,
            serve_rotate_token,
            settings_set_mcp,
            mcp_copy_token,
            mcp_rotate_token,
            mcp_copy_setup,
            mcp_undo,
            settings_set_proxy,
            network_refresh,
            settings_set_home,
            home_probe,
            home_sync_names,
            refine_notice_close,
            refine_retired_close,
            refine_reminder,
            setup_guide_close,
            prompt_shown,
            star_opened,
            wechat_followed,
            keys_notice_dismiss,
            usage_refresh,
            usage_notice_dismiss,
            recent_apps,
            app_icons,
            history_query,
            history_entry,
            history_edits,
            history_edit,
            history_stats,
            history_hits,
            mirror_history_query,
            mirror_history_entry,
            mirror_profile,
            permissions_status,
            permissions_request,
            inject_preflight,
            paste_text,
            overlay_copy,
            overlay_paste,
            ask_insert,
            overlay_drag,
            overlay_movable,
            overlay_resize,
            open_history,
            open_suggestions,
            open_privacy,
            settings_window_supported,
            startup::desktop_startup,
            settings_window_open,
            settings_window_start,
            settings_window_ready,
            main_window_navigate,
            link_open,
            page_error,
            phone_share_text
        ])
}

/// Keep the log in the data folder from now on (docs/feedback.md 「运行日志」), beginning with what
/// was logged since the start. A folder that cannot be made leaves the app without a log.
fn open_logs() {
    let Some(logs) = voltip_logs::logs() else { return };
    let home = directories::BaseDirs::new().map(|dirs| dirs.home_dir().to_path_buf());
    let scrubber = voltip_logs::Scrubber::new(home.as_deref(), &voltip_logs::computer_names());
    match logs.open(&data_dir().join(LOGS_DIR), &voltip_logs::about(APP_VERSION), scrubber) {
        Ok(()) => tracing::info!(version = APP_VERSION, debug = cfg!(debug_assertions), "voltip started"),
        Err(e) => tracing::warn!(error = %e, "no log file can be written"),
    }
}

/// Build and run the Tauri application with the production data dir and keychain. Parses the
/// command line first (docs/dictation.md §13): the headless flags run and exit here without a
/// window, tray, hotkey or microphone; `--toggle` / `--cancel` reach a running instance through
/// the single-instance plugin (with no instance running they start the GUI and are dropped). On
/// Linux the graphics environment comes before all of that, while the process still runs one
/// thread (`platform::graphics`, docs/dictation.md §14.8).
pub fn run() {
    process_usage::mark_start();
    // First, before any thread starts: GTK and WebKitGTK read these variables when they open the
    // first window, and they can only be set safely while this is the only thread (#228).
    #[cfg(target_os = "linux")]
    let graphics = platform::graphics::prepare();
    // Logs go to stderr in every mode: stdout carries only headless command output (`--json` must
    // stay parseable), and a writer on stdout would contend with the CLI's own writes. The one
    // running instance keeps them in a file as well, from `open_logs` on.
    voltip_logs::install("info,voltip=debug");
    #[cfg(target_os = "linux")]
    graphics.log();
    // Before anything else: a macOS update that started this build hands the keychain over here.
    #[cfg(target_os = "macos")]
    keychain_handoff::receive_at_startup();

    let args = match cli::Cli::parse_args(std::env::args_os()) {
        Ok(cli) => cli,
        // `--help` / `--version` and usage errors: clap prints and picks the exit code.
        Err(e) => e.exit(),
    };
    let action = args.action();
    // `--quit` and `--copy-last` only reach a running instance; they never start one.
    let forward_only = matches!(action, cli::Action::Quit | cli::Action::CopyLast | cli::Action::LearnSelection);
    let start_hidden = match &action {
        cli::Action::Gui { start_hidden, remote } => {
            if let Some(remote) = remote {
                tracing::info!(?remote, "no running instance to control; starting the GUI");
            }
            *start_hidden
        }
        // Built like the GUI below so the single-instance plugin can hand `--quit` / `--copy-last`
        // to a running instance (and end this process); getting past `build` means there is none.
        cli::Action::Quit | cli::Action::CopyLast | cli::Action::LearnSelection => true,
        #[cfg(any(target_os = "macos", test))]
        cli::Action::ApplyStagedUpdate => true,
        headless => {
            tracing::debug!(action = headless.name(), "headless action");
            // Unlocked handles: each write takes the lock briefly. Holding `stdout().lock()` across
            // the call deadlocked `--transcribe-file` as soon as a worker thread logged, and holding
            // `stderr().lock()` would do the same now that the subscriber writes there.
            let code = cli::run_headless(headless, &data_dir(), &mut std::io::stdout(), &mut std::io::stderr());
            exit::exit_process(code.code());
        }
    };

    let mut context = tauri::generate_context!();
    // Only the already running app has the active keychain store. The single-instance
    // plugin exits after forwarding. Reaching the end here means there was no receiver.
    #[cfg(any(target_os = "macos", test))]
    if matches!(action, cli::Action::ApplyStagedUpdate) {
        let _forward = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|_, _, _| {})).build(context);
        exit::exit_process(1);
    }
    if let Some(updater) = update::UpdaterConfig::from_build() {
        // The manifest URL and public key come from the build environment, never from tauri.conf.json.
        context.config_mut().plugins.0.insert("updater".to_owned(), updater.plugin_config());
    }
    let mut config = CoreConfig::new(data_dir());
    config.client_version = format!("voltip/{APP_VERSION}");
    config.app_version = APP_VERSION.to_owned();
    // docs/dictation.md §27: the usage card asks the built-in service for this device's day.
    config.usage_probe = Some(Arc::new(voltip_cloud::HttpUsageProbe::new(&config.network)));
    // docs/dictation.md §36: the home takes, 测试连接 and the name sync reach the user's Home
    // Assistant, directly on the local network and through the proxy plan elsewhere.
    config.home = Some(home_client(&config.network));
    // docs/dictation.md §18.12: the history shows the applications by their icons.
    config.app_icons = Some(app_icons::kept_in(&config.data_dir));
    // The phones get this computer's history and settings and upload their own records
    // (docs/dictation.md §20.8).
    config.sync_role = voltip_core::sync::SyncRole::Computer;
    // docs/dictation.md §39.5: what a new install translates into follows the system's language.
    config.system_language = platform::system_language();
    // docs/dictation.md §39.5: the keys of a new install, and the recommended ones, follow the
    // desktop and its keyboard layout.
    config.host_keys = hotkey::host_keys();
    // docs/dictation.md §23.6: the local speech service listens through the HTTP layer when it is
    // switched on in the settings.
    config.serve_host = Some(std::sync::Arc::new(voltip_serve::HttpHost));
    // docs/dictation.md §25: the MCP service for the AI tools on this computer, likewise.
    config.mcp_host = Some(std::sync::Arc::new(voltip_mcp::HttpHost));
    // docs/dictation.md §31: the history imports audio and video files.
    config.media_decoder = Some(Arc::new(voltip_media::Decoder));
    // docs/dictation.md §4.6.1: the weekly automatic backup, and the backups' state in the settings.
    config.auto_backup = true;
    let secrets = secret_store();
    let ports = dictation::production_ports(config.models_root.clone(), &config.network, secrets.clone());
    // docs/pairing.md 「设备票据」: an official build shows its relay and the built-in service a
    // ticket for this device.
    config.tickets = voltip_cloud::access::device_tickets(&config.data_dir, secrets.clone(), &config.network, std::env::consts::OS);
    // docs/dictation.md §33.4: a window running interface code this program does not carry reloads.
    let guard = ui_guard::init(context.assets());
    let builder = build_app(
        tauri::Builder::default(),
        config,
        secrets,
        ShellOptions { login_start: args.login_start, ..ShellOptions::PRODUCTION.hidden(start_hidden) },
        ports,
    );
    let mut app = match builder.plugin(guard).build(context) {
        Ok(app) => app,
        Err(e) => {
            open_logs();
            tracing::error!(error = %e, "tauri failed to build");
            exit::exit_process(1);
        }
    };
    if forward_only {
        tracing::info!(action = action.name(), "no running instance");
        exit::exit_process(0);
    }
    // Past `build` this is the one running instance: a second launch handed its arguments over and
    // ended in there.
    open_logs();
    // macOS: the activation policy goes in between `build` and `run` (docs/dictation.md §15.2).
    platform::before_run(&mut app, start_hidden);
    // Linux leaves through `exit::exit_process` once Tauri has cleaned up (a restart after an
    // update still goes through Tauri's own exit); elsewhere `run` exits as usual.
    #[cfg(target_os = "linux")]
    {
        let code = app.run_return(|app, event| platform::on_run_event(app, &event));
        exit::exit_process(code);
    }
    #[cfg(not(target_os = "linux"))]
    app.run(|app, event| platform::on_run_event(app, &event));
}

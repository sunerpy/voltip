//! Voltip mobile shell: the same command surface as the desktop, with the Android Keystore as
//! the secret store, the barcode-scanner plugin for QR pairing, and the phone's microphone for the
//! takes it streams to a paired desktop (docs/dictation.md §20, [`microphone`]) — or, with no
//! paired desktop online, recognises itself through the built-in cloud services, the result
//! landing on the phone's clipboard and in its own history (§20.7, [`phone_ports`]).
//!
//! Everything except [`run`] is generic over the Tauri runtime so `tests/ipc.rs` drives the real
//! command layer on `tauri::test::MockRuntime` (desktop host, no keystore, no window).

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod back;
pub mod clipboard;
pub mod meter;
pub mod microphone;
pub mod share;
pub mod update;

use std::sync::Arc;

use tauri::{AppHandle, Emitter as _, Manager as _, Runtime};
use voltip_cloud::feedback;
use voltip_core::prompts::{PromptKind, StarMoment};
use voltip_core::ui::{GuidePage, ProjectLink, UI_EVENT_NAME, UiState, UpdateStatus};
use voltip_core::{
    Activation, AppRef, ConsolePage, CoreConfig, DictionaryDraft, EdgeSource, EngineSettings, EngineSettingsPatch, ImportMode, Locale, OverlayPlacement,
    PhoneTalkMode, PresetDraft, PreviewDraft, ProviderId, RefineReminder, RuleDraft, SceneDraft, ServiceKind, SiteId, SystemThemePair, TakeKind, ThemeId,
    VocabularyPreview,
};
use voltip_identity::SecretStore;
use voltip_tauri_bridge::{Bridge, BridgeError, UiCommand};

/// Keystore service id.
pub const KEYSTORE_SERVICE: &str = "dev.voltip.mobile";

/// Every command the webview may invoke, in registration order. Must equal the desktop shell's
/// list, `packages/shared/src/schema.ts` (`CommandArgs`) and `fixtures/ipc/commands.json`, less the
/// desktop-only commands (the local speech service's, the MCP service's, the recording cache's and
/// the automatic backups', docs/dictation.md §23.6, §25, §26, §4.6.1) that `tests/ipc.rs` lists as
/// `DESKTOP_ONLY`.
pub const COMMANDS: [&str; 141] = [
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
    "settings_set_solo_key",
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
    "page_error",
    "history_delete",
    "history_clear",
    "history_star",
    "history_process",
    "history_process_cancel",
    "history_export",
    "backup_export",
    "backup_open",
    "backup_import",
    "backup_discard",
    "settings_set_locale",
    "settings_set_auto_update",
    "settings_set_history",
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
    "rules_add",
    "rules_update",
    "rules_remove",
    "rules_reorder",
    "rules_import",
    "rules_export",
    "vocabulary_preview",
    "vocabulary_backtest",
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
    "settings_set_proxy",
    "network_refresh",
    "refine_notice_close",
    "refine_retired_close",
    "refine_reminder",
    "prompt_shown",
    "star_opened",
    "wechat_followed",
    "usage_refresh",
    "usage_notice_dismiss",
    "recent_apps",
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
    "phone_share_text",
];

/// App data directory.
pub fn data_dir<R: Runtime>(app: &AppHandle<R>) -> std::path::PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("voltip-mobile"))
}

/// Keep the log in the app's own files from now on (docs/feedback.md 「运行日志」).
fn open_logs<R: Runtime>(app: &AppHandle<R>) {
    let Some(logs) = voltip_logs::logs() else { return };
    let about = voltip_logs::about(&app.package_info().version.to_string());
    if let Err(e) = logs.open(&data_dir(app).join("logs"), &about, voltip_logs::Scrubber::new(None, &[])) {
        tracing::warn!(error = %e, "no log file can be written");
    }
}

/// Core configuration for a real device: platform data dir, `<platform> 手机` as the first name.
pub fn production_config<R: Runtime>(app: &AppHandle<R>) -> CoreConfig {
    let mut config = CoreConfig::new(data_dir(app));
    config.default_device_name = format!("{} 手机", platform_label());
    // The app version (tauri.conf.json → package.json); the Cargo version is static.
    config.client_version = format!("voltip/{}", app.package_info().version);
    config.app_version = app.package_info().version.to_string();
    // docs/dictation.md §27: the usage card asks the built-in service for this device's day.
    config.usage_probe = Some(Arc::new(voltip_cloud::HttpUsageProbe::new(&config.network)));
    // The phone is the microphone; a desktop records its takes, never the other way round.
    config.accepts_phone_takes = false;
    // The phone keeps no recordings: its interface offers no 重新识别 (docs/dictation.md §26).
    config.keeps_audio = false;
    // The phone shows no live preview: the built-in service sends none (docs/dictation.md §11.8).
    config.shows_live_preview = false;
    // The user picks a take's scene on the talk card (no foreground probe on a phone).
    config.manual_scenes = true;
    // Copies of the computers' histories and settings, read-only; the phone's own records go to
    // the computer as copies (docs/dictation.md §20.8).
    config.sync_role = voltip_core::sync::SyncRole::Phone;
    config
}

/// Platform secret store. Android: the Keystore, and nothing less secure; desktop hosts (dev
/// runs, CI): the OS keychain. Nothing is touched until the first read.
pub fn secret_store() -> Arc<dyn SecretStore> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        match voltip_identity::AndroidKeystoreSecretStore::new(KEYSTORE_SERVICE, "voltip") {
            Ok(store) => Arc::new(store),
            Err(e) => {
                tracing::error!(error = %e, "Android Keystore unavailable; refusing to fall back to an insecure store");
                std::process::exit(1);
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let user = std::env::var("USER").unwrap_or_else(|_| "default".into());
        Arc::new(voltip_identity::KeyringSecretStore::new(KEYSTORE_SERVICE, user))
    }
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

/// The sync switch is the computer's (docs/dictation.md §20.8): the phone's core refuses it.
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

/// Stream a take to the paired desktop `public_key` (docs/dictation.md §20); on Android the
/// microphone permission is asked for first.
#[tauri::command]
async fn phone_take_start<R: Runtime>(app: AppHandle<R>, public_key: String) -> Result<(), String> {
    microphone::ensure_permission(&app).await?;
    let bridge = app.state::<Bridge>();
    Ok(bridge.dispatch(UiCommand::PhoneTakeStart { public_key })?)
}

#[tauri::command]
fn phone_take_stop(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PhoneTakeStop)?)
}

#[tauri::command]
fn phone_take_cancel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PhoneTakeCancel)?)
}

/// Send text for the paired desktop `public_key` to insert at its cursor (docs/dictation.md §20.6).
#[tauri::command]
fn phone_text_send(bridge: tauri::State<'_, Bridge>, public_key: String, body: String, source: voltip_core::phone::PhoneTextSource) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PhoneTextSend { public_key, body, source })?)
}

/// Always-on pairing (docs/pairing.md 「常开配对」): keep a session waiting for a phone until
/// turned off. The phone's core refuses it.
#[tauri::command]
fn settings_set_pairing_always_on(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPairingAlwaysOn { enabled })?)
}

/// The network came back or the app came to the front (docs/pairing.md 「重连」): the relay link
/// checks its socket now.
#[tauri::command]
fn relay_reconnect(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RelayReconnect)?)
}

/// Forget the list of sent texts.
#[tauri::command]
fn sent_texts_clear(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SentTextsClear)?)
}

/// The phone's clipboard text, `null` when it holds none (`PhoneClipboardPlugin.kt` on Android).
#[tauri::command]
async fn phone_clipboard_read<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value, String> {
    let text = clipboard::read_text(&app).await?;
    Ok(serde_json::json!({ "text": text }))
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

/// The voice-edit hotkey is a shared setting (docs/dictation.md §19): the phone edits it like the
/// desktop does; only the desktop registers it.
#[tauri::command]
fn settings_set_edit_hotkey(bridge: tauri::State<'_, Bridge>, hotkey: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetEditHotkey { hotkey })?)
}

/// The lone-key trigger (docs/dictation.md §13.1) is a shared setting: the phone stores it like
/// the desktop does; only the desktop's input hook watches the key.
#[tauri::command]
fn settings_set_solo_key(bridge: tauri::State<'_, Bridge>, key: Option<voltip_core::SoloKey>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetSoloKey { key })?)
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

/// Phones register no OS hotkey; the recorder's suspend request is accepted and ignored so the
/// shared webview code needs no platform branch.
#[tauri::command]
fn hotkey_capture(active: bool) -> Result<(), String> {
    tracing::debug!(active, "hotkey_capture ignored on mobile");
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

/// Nothing to pick: a take records from the system's default input, which AAudio routes (the
/// headset or Bluetooth microphone when one is connected), so the list is empty.
#[tauri::command]
fn audio_devices() -> Result<Vec<serde_json::Value>, String> {
    Ok(Vec::new())
}

/// The phone records its own microphone (docs/dictation.md §22): the computer's sound is a desktop
/// source.
#[tauri::command]
fn audio_outputs() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "system_audio": { "state": "unsupported" }, "devices": [] }))
}

/// Stream the level of the phone's own takes to `on_frame` ([`meter::Meters`]): frames arrive
/// while a take records and the meter opens no microphone of its own. `device_id` has no effect
/// (see [`audio_devices`]).
#[tauri::command]
fn audio_meter_start(
    bridge: tauri::State<'_, Bridge>,
    meters: tauri::State<'_, meter::Meters>,
    device_id: Option<String>,
    on_frame: tauri::ipc::Channel<voltip_core::dictation::LevelFrame>,
) -> Result<u64, String> {
    if device_id.is_some() {
        tracing::debug!(?device_id, "audio_meter_start: the phone records from its default input");
    }
    Ok(meters.start(bridge.levels(), move |frame| on_frame.send(frame).is_ok()))
}

/// End one meter subscription.
#[tauri::command]
fn audio_meter_stop(meters: tauri::State<'_, meter::Meters>, id: u64) -> Result<(), String> {
    meters.stop(id);
    Ok(())
}

/// The phone has no pill window; the query answers `blank` so shared code needs no branch.
#[tauri::command]
fn overlay_state() -> String {
    "blank".to_owned()
}

/// A take the phone recognises itself (docs/dictation.md §20.7): 「按住说话」 with no paired
/// desktop online. On Android the microphone permission is asked for first, as for a phone take.
#[tauri::command]
async fn dictation_start<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    microphone::ensure_permission(&app).await?;
    let bridge = app.state::<Bridge>();
    Ok(bridge.dispatch(UiCommand::DictationStart)?)
}

/// Close the microphone and run ASR → refine → the phone's clipboard.
#[tauri::command]
fn dictation_stop(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationStop)?)
}

/// Discard the recording or the pending result (the finger slid off the button).
#[tauri::command]
fn dictation_cancel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictationCancel)?)
}

/// Why the phone refuses a key edge: it has no hotkey (and no voice edit); its takes start from
/// the button. Honest error, not a silent no-op.
pub const HOTKEY_UNAVAILABLE: &str = "hotkey: 手机端没有快捷键";

/// No hotkey on the phone: a key edge of any kind is refused.
#[tauri::command]
fn hotkey_edge(
    pressed: bool,
    at_ms: Option<u64>,
    source: Option<EdgeSource>,
    purpose: Option<TakeKind>,
    chorded: Option<bool>,
    joined: Option<TakeKind>,
) -> Result<(), String> {
    tracing::debug!(pressed, ?at_ms, ?source, ?purpose, ?chorded, ?joined, "hotkey_edge refused on mobile");
    Err(HOTKEY_UNAVAILABLE.to_owned())
}

/// The activation mode is a shared setting (docs/dictation.md §13): the phone edits it like the
/// desktop does; only the desktop's key acts on it.
#[tauri::command]
fn settings_set_activation(bridge: tauri::State<'_, Bridge>, activation: Activation, hold_threshold_ms: u32, extra_recording_ms: u32) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetActivation { activation, hold_threshold_ms, extra_recording_ms })?)
}

/// Engine settings are shared state: the phone edits them like the desktop does.
#[tauri::command]
fn settings_set_engines(bridge: tauri::State<'_, Bridge>, engines: EngineSettings) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetEngines { engines })?)
}

/// Change some fields of `Settings.engines` and leave the others as the core holds them.
#[tauri::command]
fn settings_patch_engines(bridge: tauri::State<'_, Bridge>, patch: EngineSettingsPatch) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsPatchEngines { patch })?)
}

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

/// 测试连接 (docs/dictation.md §3.3): the core lists the provider's models through the phone's
/// HTTP probe (`voltip_cloud::HttpServiceProbe`) and answers with a `provider_probe` event.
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

/// List a provider's models with the saved endpoint and key as a model list opens (as on the
/// desktop); the list arrives in an `engines` event.
#[tauri::command]
fn provider_models_refresh(bridge: tauri::State<'_, Bridge>, provider: ProviderId, kind: ServiceKind) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ProviderModelsRefresh { provider, kind })?)
}

/// Local lookup for a draft. No credentials or HTTP calls.
#[tauri::command]
fn chat_thinking_options(base_url: String, model: String) -> Vec<voltip_core::ChatThinking> {
    voltip_cloud::chat_thinking_options(&base_url, &model)
}

/// Open the vendor's API-key page (the given site's), its page of free quota and usage, or the page
/// where its service is activated, in the phone's browser. Only catalogue URLs can be opened: the webview names a provider, a page and a
/// site, never a URL (as on the desktop).
#[tauri::command]
fn provider_console_open<R: Runtime>(app: AppHandle<R>, provider: ProviderId, page: Option<ConsolePage>, site: Option<SiteId>) -> Result<(), String> {
    let url = provider.console_page(page.unwrap_or_default(), site)?;
    open_in_browser(&app, url)
}

/// The repository this build comes from (`Cargo.toml` `repository`): what 关于 opens.
pub const REPOSITORY: &str = env!("CARGO_PKG_REPOSITORY");

/// Open a project page (the repository, its releases) in the phone's browser; the webview names
/// the page and the shell builds the URL.
#[tauri::command]
fn project_link_open<R: Runtime>(app: AppHandle<R>, link: ProjectLink) -> Result<(), String> {
    open_in_browser(&app, &link.url(REPOSITORY))
}

/// `url` in the browser: Android's `ACTION_VIEW` through the opener plugin. The desktop-hosted
/// builds of this crate (tests) have no browser to hand it to.
/// Open a version's release page in the phone's browser (docs/dictation.md §40, 完整更新说明): the
/// webview names the version, which must read as one, and the shell builds the URL.
#[tauri::command]
fn release_page_open<R: Runtime>(app: AppHandle<R>, version: String) -> Result<(), String> {
    open_in_browser(&app, &voltip_core::ui::release_page_url(REPOSITORY, &version)?)
}

/// Open a page of the user guide in the phone's browser (as on the desktop).
#[tauri::command]
fn guide_open<R: Runtime>(app: AppHandle<R>, page: GuidePage, locale: String, provider: Option<ProviderId>) -> Result<(), String> {
    open_in_browser(&app, &page.url_for(&locale, provider))
}

fn open_in_browser<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    #[cfg(mobile)]
    {
        use tauri_plugin_opener::OpenerExt as _;
        app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, url);
        Err(BROWSER_UNAVAILABLE.into())
    }
}

/// Why a desktop-hosted build of the phone shell (tests) opens nothing.
pub const BROWSER_UNAVAILABLE: &str = "opener: 这个平台没有手机浏览器";

/// What a 反馈 report would carry, and whether this build can send one (docs/feedback.md; user
/// decision 2026-10-01: the phone sends its own, as the desktop does). `locale` is the language the
/// webview resolved; the phone has no graphical session to name.
#[tauri::command]
fn feedback_diagnostics(bridge: tauri::State<'_, Bridge>, locale: String) -> feedback::FeedbackInfo {
    let state = bridge.state();
    feedback::FeedbackInfo { configured: feedback::feedback_url().is_some(), diagnostics: feedback::diagnostics(&state, &locale, None, &state.app_version) }
}

/// The end of the app's log as the next report would carry it (docs/feedback.md 「运行日志」).
#[tauri::command(async)]
fn feedback_log(staged: tauri::State<'_, feedback::Attachments>) -> Option<feedback::FeedbackLog> {
    staged.show_log(voltip_logs::logs())
}

/// The folder of the log is closed to every other app on a phone, and this shell has no file to
/// hand to the share sheet.
#[tauri::command]
fn logs_open() -> Result<(), String> {
    Err("the log is in the app's own files".to_owned())
}

/// An error in the page: the webview has no log of its own.
#[tauri::command]
fn page_error(message: String) {
    tracing::error!(error = %voltip_logs::page_error_line(&message), "an error in a page");
}

/// Post the 反馈 page's report with the diagnostics it showed, the attachments it staged and, with
/// `log`, the log it showed, as the desktop does: the error is the reason's wire name, never the
/// endpoint, and the staged files are forgotten once the report went out.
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
    let state = bridge.state();
    let diagnostics = feedback::diagnostics(&state, &locale, None, &state.app_version);
    let agent = format!("voltip-mobile/{}", state.app_version);
    let log = staged.log().filter(|_| log.unwrap_or_default());
    let report = feedback::Report { kind, message: &message, contact: contact.as_deref(), diagnostics: &diagnostics, attachments: &files, log: log.as_deref() };
    let sent = feedback::send(url, feedback::feedback_token(), &agent, report, &network).await;
    if matches!(sent, Ok(_) | Err(feedback::SendError::Attachments)) {
        staged.forget(&ids);
    }
    sent.map_err(|e| e.as_str().to_owned())
}

/// Stage a screenshot or a screen recording the page read from the photo picker: the raw bytes as
/// the body, the name (percent-encoded, `x-voltip-name`) and the type (`x-voltip-type`) as headers.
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

/// Drop every staged attachment: the 反馈 page opens with none.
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

/// 用 AI 预设处理 (docs/dictation.md §22), as on the desktop; the phone's page does not offer it.
#[tauri::command]
fn history_process(bridge: tauri::State<'_, Bridge>, request_id: u64, id: String, preset: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryProcess { request_id, id, preset })?)
}

/// Stop a `history_process`.
#[tauri::command]
fn history_process_cancel(bridge: tauri::State<'_, Bridge>, request_id: u64) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::HistoryProcessCancel { request_id })?)
}

/// 分享字幕 / 分享文本 (docs/dictation.md §20.7, §22): the phone has no file dialog, so an export
/// goes to the system share sheet as a file (`SharePlugin.kt` `shareFile`), named as the desktop's
/// save dialog would offer it. Answers like the desktop's `history_export`, with `shared` for a
/// sheet that opened and `failed { share }` for one that did not.
#[tauri::command]
async fn history_export<R: Runtime>(
    app: AppHandle<R>,
    bridge: tauri::State<'_, Bridge>,
    id: uuid::Uuid,
    format: voltip_core::history::export::ExportFormat,
    text_version: Option<voltip_core::history::export::TextVersion>,
    file_name: String,
) -> Result<serde_json::Value, String> {
    use voltip_core::history::export;
    let export = history_read(&bridge, move |b| b.phone_export(id, format, text_version)).await?;
    let failed = |code: &str, detail: &str| serde_json::json!({ "kind": "failed", "code": code, "detail": detail });
    let content = match export {
        export::PhoneExport::Gone => return Ok(failed("gone", "the entry is not in the history")),
        export::PhoneExport::Empty => return Ok(failed("empty", "the requested version is empty")),
        export::PhoneExport::File(content) => content,
    };
    let mime = match format {
        export::ExportFormat::Srt => "application/x-subrip",
        export::ExportFormat::Txt => "text/plain",
    };
    Ok(match share::share_file(&app, export::file_name(&file_name, format), content, mime).await {
        Ok(()) => serde_json::json!({ "kind": "shared" }),
        Err(e) => {
            tracing::warn!(error = %e, "sharing an export failed");
            failed("share", &e)
        }
    })
}

/// 导出备份 / 导入备份 (docs/dictation.md §4.6) are the computer's: the phone registers the commands
/// of the shared contract and answers `unsupported`.
#[tauri::command]
fn backup_export() -> voltip_core::backup::ExportOutcome {
    voltip_core::backup::ExportOutcome::unsupported()
}

/// See [`backup_export`].
#[tauri::command]
fn backup_open() -> voltip_core::backup::OpenOutcome {
    voltip_core::backup::OpenOutcome::unsupported()
}

/// See [`backup_export`].
#[tauri::command]
fn backup_import() -> voltip_core::backup::ImportOutcome {
    voltip_core::backup::ImportOutcome::failed(voltip_core::backup::ImportFailure::Unsupported)
}

/// See [`backup_export`]: nothing is held, so there is nothing to let go of.
#[tauri::command]
fn backup_discard() {}

/// UI language is shared state: the phone edits it like the desktop does.
#[tauri::command]
fn settings_set_locale(bridge: tauri::State<'_, Bridge>, locale: Locale) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetLocale { locale })?)
}

/// The toggle persists on the phone too (it is one settings file per device, so this only matters
/// for parity of the settings page); the phone itself never runs an updater — the store does.
#[tauri::command]
fn settings_set_auto_update(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetAutoUpdate { enabled })?)
}

#[tauri::command]
fn settings_set_history(bridge: tauri::State<'_, Bridge>, enabled: bool, keep: u32) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetHistory { enabled, keep })?)
}

#[tauri::command]
fn settings_set_overlay(bridge: tauri::State<'_, Bridge>, placement: OverlayPlacement) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetOverlay { placement, position: None })?)
}

/// Phones carry no local speech models (docs/dictation.md §10): the library verbs refuse honestly
/// and `UiState.models` stays empty.
pub const MODELS_UNAVAILABLE: &str = "models: 手机端不支持本地模型";

#[tauri::command]
fn model_download(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_cancel(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_remove(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_import(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_folder_open(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_link_open(_id: String, _file: String, _source: usize) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_terms_accept(_id: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn model_terms_open(_id: String, _link: String) -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

// The model library's folder (docs/dictation.md §10.9): the phone has no library to move.
#[tauri::command]
fn models_location_choose(_title: String) -> Result<bool, String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn models_location_reset() -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

#[tauri::command]
fn models_location_cancel() -> Result<(), String> {
    Err(MODELS_UNAVAILABLE.to_owned())
}

// The phone's own dictionary, rules and scenes (user decision 2026-10-01: the phone has every
// setting but the local models), handed to the core like the desktop's (docs/dictation.md §16, §18).
// A phone has no foreground probe: the user picks a take's scene (`settings_set_pinned_scene`).

#[tauri::command]
fn dictionary_add(bridge: tauri::State<'_, Bridge>, entry: DictionaryDraft, history_id: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryAdd { entry, history_id })?)
}

#[tauri::command]
fn dictionary_update(bridge: tauri::State<'_, Bridge>, id: String, entry: DictionaryDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryUpdate { id, entry })?)
}

#[tauri::command]
fn dictionary_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryRemove { id })?)
}

#[tauri::command]
async fn dictionary_manage(
    bridge: tauri::State<'_, Bridge>,
    target: Option<voltip_core::vocabulary::DictionaryTarget>,
    action: voltip_core::vocabulary::ProfileAction,
) -> Result<(), String> {
    bridge.dictionary_manage(target, action).await.map_err(String::from)
}

#[tauri::command]
fn dictionary_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::DictionaryReorder { ids })?)
}

#[tauri::command]
fn rules_add(bridge: tauri::State<'_, Bridge>, rule: RuleDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesAdd { rule })?)
}

#[tauri::command]
fn rules_update(bridge: tauri::State<'_, Bridge>, id: String, rule: RuleDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesUpdate { id, rule })?)
}

#[tauri::command]
fn rules_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesRemove { id })?)
}

#[tauri::command]
fn rules_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesReorder { ids })?)
}

/// Import rules from pasted TOML (`replace` | `merge`, docs/dictation.md §16.5).
#[tauri::command]
fn rules_import(bridge: tauri::State<'_, Bridge>, toml: String, mode: ImportMode) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::RulesImport { toml, mode })?)
}

/// Query: the rules as TOML text (the phone hands it to the share sheet).
#[tauri::command]
fn rules_export(bridge: tauri::State<'_, Bridge>) -> Result<String, String> {
    Ok(bridge.rules_export()?)
}

/// Query: `text` through the dictionary and the rules with the pipeline's own code.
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
/// in the newest `limit` takes the phone recognised itself (500 unless given, at most 2000),
/// leaving out entry `history_id`: the entry page's correction sheet shows it before saving. Reads
/// the database, so it runs off the main thread.
#[tauri::command]
async fn vocabulary_backtest(
    bridge: tauri::State<'_, Bridge>,
    draft: voltip_core::vocabulary::BacktestDraft,
    history_id: Option<uuid::Uuid>,
    limit: Option<usize>,
) -> Result<voltip_core::vocabulary::Backtest, String> {
    history_read(&bridge, move |b| b.vocabulary_backtest(&draft, history_id, limit)).await
}

#[tauri::command]
fn scenes_add(bridge: tauri::State<'_, Bridge>, scene: SceneDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesAdd { scene })?)
}

#[tauri::command]
fn scenes_update(bridge: tauri::State<'_, Bridge>, id: String, scene: SceneDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesUpdate { id, scene })?)
}

#[tauri::command]
fn scenes_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesRemove { id })?)
}

#[tauri::command]
fn scenes_reorder(bridge: tauri::State<'_, Bridge>, ids: Vec<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::ScenesReorder { ids })?)
}

/// 恢复默认 on a built-in scene (docs/dictation.md §18.10).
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

/// What of a take's context may go to the LLM (§18.5); the phone names no application, but the
/// setting is shared state like the desktop's.
#[tauri::command]
fn settings_set_context_sharing(bridge: tauri::State<'_, Bridge>, app_name: bool, window_title: bool) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetContextSharing { app_name, window_title })?)
}

/// The scene the phone's takes run with (the talk card's choice); `None` = no scene.
#[tauri::command]
fn settings_set_pinned_scene(bridge: tauri::State<'_, Bridge>, id: Option<String>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPinnedScene { id })?)
}

/// How the phone's talk button records (docs/dictation.md §20.11). The talk card that offers the
/// choice is the React Native app's; this shell keeps the command so the contract stays whole.
#[tauri::command]
fn settings_set_phone_talk(bridge: tauri::State<'_, Bridge>, mode: PhoneTalkMode) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::SettingsSetPhoneTalk { mode })?)
}

/// Query: the applications the history saw, newest first: none on a phone, which names no
/// application (the scene editor's picker on the desktop, §18.6).
#[tauri::command]
async fn recent_apps(bridge: tauri::State<'_, Bridge>) -> Result<Vec<AppRef>, String> {
    history_read(&bridge, Bridge::recent_apps).await
}

/// A history read on a blocking thread (it opens the database).
async fn history_read<T: Send + 'static>(
    bridge: &Bridge,
    read: impl FnOnce(&Bridge) -> Result<T, voltip_tauri_bridge::BridgeError> + Send + 'static,
) -> Result<T, String> {
    let bridge = bridge.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || read(&bridge)).await.map_err(|e| e.to_string())??)
}

/// The phone's own history (docs/dictation.md §20.7): the takes it recognised itself — a take
/// streamed to a desktop is that desktop's. Read as on the desktop (§4.4): filtered, searched and
/// paged in the database.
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
    history_read(&bridge, move |b| b.local_history_query(&query)).await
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

/// A page of the phone's copy of a computer's history (docs/dictation.md §20.8), read like the
/// phone's own; `desktop` is the computer's key in hex.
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

/// One entry of the copy, and whether it arrived shortened; `null` once it is gone.
#[tauri::command]
async fn mirror_history_entry(bridge: tauri::State<'_, Bridge>, desktop: String, id: uuid::Uuid) -> Result<Option<voltip_tauri_bridge::MirrorEntry>, String> {
    history_read(&bridge, move |b| b.mirror_history_entry(&desktop, id)).await
}

/// The computer's settings as the copy holds them (设置 › 电脑).
#[tauri::command]
async fn mirror_profile(bridge: tauri::State<'_, Bridge>, desktop: String) -> Result<Option<voltip_core::sync::Profile>, String> {
    history_read(&bridge, move |b| b.mirror_profile(&desktop)).await
}

/// The dictations between each two of the local midnights in `boundaries`, and over the whole
/// history (docs/dictation.md §4.5).
#[tauri::command]
async fn history_stats(bridge: tauri::State<'_, Bridge>, boundaries: Vec<u64>) -> Result<voltip_core::HistoryStats, String> {
    history_read(&bridge, move |b| b.history_stats(&boundaries)).await
}

/// How often each dictionary entry and rule fired in the history: none on the phone, which has
/// no vocabulary (docs/dictation.md §16.4); the same read as the desktop's.
#[tauri::command]
async fn history_hits(bridge: tauri::State<'_, Bridge>) -> Result<voltip_core::HistoryHits, String> {
    history_read(&bridge, Bridge::history_hits).await
}

/// The phone's own AI presets (docs/dictation.md §21, §20.7): the phone cleans up what it
/// recognises itself, so its presets are edited here like the desktop's.
#[tauri::command]
fn presets_add(bridge: tauri::State<'_, Bridge>, preset: PresetDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsAdd { preset })?)
}

#[tauri::command]
fn presets_update(bridge: tauri::State<'_, Bridge>, id: String, preset: PresetDraft) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsUpdate { id, preset })?)
}

#[tauri::command]
fn presets_remove(bridge: tauri::State<'_, Bridge>, id: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsRemove { id })?)
}

/// 试运行: the answer arrives as a `preset_try` event carrying `id`.
#[tauri::command]
fn presets_try(bridge: tauri::State<'_, Bridge>, id: u64, preset: Option<String>, prompt: Option<String>, text: String) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::PresetsTry { id, preset, prompt, text })?)
}

/// The proxy every connection goes through (docs/dictation.md §24), and its password for the
/// keychain (`null` keeps the saved one, `""` removes it).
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

/// Read the system's proxy again; answered by a `network` event.
#[tauri::command]
fn network_refresh(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    Ok(bridge.dispatch(UiCommand::NetworkRefresh)?)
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

/// Query: every built-in preset's text, what 复制为自定义 starts from.
#[tauri::command]
fn presets_builtin() -> Vec<voltip_cloud::BuiltinPresetText> {
    voltip_cloud::builtin_preset_texts()
}

/// 检查更新 (docs/dictation.md §20.9): an install from Google Play is Play's to update, so nothing
/// happens; otherwise GitHub's latest release is asked in the background (`update` event).
#[tauri::command]
fn update_check(bridge: tauri::State<'_, Bridge>, updater: tauri::State<'_, Arc<update::PhoneUpdater>>) -> Result<(), String> {
    updater.check(&bridge)
}

/// The page that installs the update, in the browser: the Play listing, or the newer release's APK.
#[tauri::command]
fn update_install<R: Runtime>(app: AppHandle<R>, updater: tauri::State<'_, Arc<update::PhoneUpdater>>) -> Result<(), String> {
    open_in_browser(&app, &updater.install_url()?)
}

#[tauri::command]
fn update_status(updater: tauri::State<'_, Arc<update::PhoneUpdater>>) -> UpdateStatus {
    updater.status()
}

/// The phone asks for its permissions through the Android runtime-permission flow, not through
/// this query (docs/dictation.md §15.1): everything `not_applicable`, so the shared onboarding
/// code sees "nothing to grant here".
#[tauri::command]
fn permissions_status() -> voltip_platform::PermissionReport {
    voltip_platform::PermissionReport::not_applicable(voltip_platform::HostOs::current())
}

/// Accepted no-op (see `permissions_status`).
#[tauri::command]
fn permissions_request(permission: voltip_platform::Permission) -> Result<(), String> {
    tracing::debug!(permission = permission.as_str(), "permissions_request ignored on mobile");
    Ok(())
}

/// The phone injects nothing: `proceed`, unchecked.
#[tauri::command]
fn inject_preflight() -> voltip_platform::InjectPreflight {
    voltip_platform::InjectPreflight::not_applicable(voltip_platform::HostOs::current())
}

/// The history's paste button (`voltip_core::paste`): the phone has no window to paste into, so
/// the text goes onto its clipboard (`copied { clipboard_only }`, as with `EngineSettings.inject =
/// clipboard_only` on the desktop); `failed { inject }` when the clipboard refuses it.
#[tauri::command]
async fn paste_text<R: Runtime>(app: AppHandle<R>, text: String) -> Result<voltip_core::paste::PasteOutcome, String> {
    use voltip_core::paste::{CopyReason, PasteFailure, PasteOutcome};
    if !voltip_core::paste::valid_paste_text(&text) {
        return Ok(PasteOutcome::Failed { reason: PasteFailure::Invalid });
    }
    let written = tauri::async_runtime::spawn_blocking(move || clipboard::write_text(&app, &text)).await.map_err(|e| e.to_string())?;
    Ok(match written {
        Ok(()) => PasteOutcome::Copied { reason: CopyReason::ClipboardOnly },
        Err(e) => {
            tracing::warn!(error = %e, "copy to the phone clipboard failed");
            PasteOutcome::Failed { reason: PasteFailure::Inject }
        }
    })
}

/// 「分享」 (docs/dictation.md §20.7): `text` through the system share sheet (`SharePlugin.kt`).
#[tauri::command]
async fn phone_share_text<R: Runtime>(app: AppHandle<R>, text: String) -> Result<(), String> {
    share::share_text(&app, text).await
}

/// The phone's dictation ports: its microphone (the takes it streams, docs/dictation.md §20, and
/// the ones it recognises itself, §20.7), the cloud clients of the resolved engines — the built-in
/// services unless the settings name others; the phone has no local models — and its clipboard
/// for the result, and the HTTP provider probe (测试连接), the clients through the process's
/// network (`CoreConfig::network`, managed before the ports are built). No live preview, no
/// foreground probe, no VAD: the core's fallbacks apply.
pub fn phone_ports<R: Runtime>(app: &AppHandle<R>) -> voltip_core::dictation::DictationPorts {
    let network = app.try_state::<Arc<voltip_net::Network>>().map_or_else(voltip_net::Network::new, |n| Arc::clone(n.inner()));
    let clients = Arc::clone(&network);
    voltip_core::dictation::DictationPorts {
        audio: Arc::new(microphone::PhoneMicrophone::cpal()),
        injector: Arc::new(clipboard::PhoneClipboardInjector(app.clone())),
        factory: Arc::new(move |engines: &voltip_core::ResolvedEngines| {
            (voltip_cloud::remote_transcriber(engines, &clients), voltip_cloud::refiner(engines, &clients))
        }),
        models: None,
        streaming: None,
        probe: None,
        service_probe: Some(Arc::new(voltip_cloud::HttpServiceProbe::new(&network))),
        segmenter: None,
    }
}

/// Start the core, forward every [`voltip_core::ui::UiEvent`] onto the webview event bus and
/// manage the [`Bridge`] as Tauri state so the commands above can reach it.
pub fn attach_bridge<R: Runtime>(
    app: &AppHandle<R>,
    config: CoreConfig,
    store: Arc<dyn SecretStore>,
    ports: voltip_core::dictation::DictationPorts,
) -> Result<(), BridgeError> {
    // Tauri runs `setup` on the UI thread, outside any Tokio context; the core spawns its tasks
    // with `tokio::spawn`, so it has to be started from Tauri's own runtime.
    // Subscribed before the core starts so the first `state` event reaches the webview bus.
    let (bridge, events) = tauri::async_runtime::block_on(async { Bridge::start_subscribed(config, store, ports) })?;
    let handle = app.clone();
    let forwarding = bridge.clone();
    // A webview that missed events gets the whole state (docs/dictation.md §33.2).
    tauri::async_runtime::spawn(async move { forwarding.forward(events, |ev| handle.emit(UI_EVENT_NAME, ev)).await });
    app.manage(bridge);
    app.manage(feedback::Attachments::default());
    Ok(())
}

/// Register the plugins, the command handlers and the setup hook that attaches the bridge.
/// `config`, `ports` and `updates` run inside `setup`: the platform data dir, the clipboard
/// injector and the install source need a live [`AppHandle`]. [`run`] feeds it
/// `tauri::Builder::default()`, [`phone_ports`] and [`update::UpdateConfig::production`]; tests
/// feed it `tauri::test::mock_builder()`, the in-memory fakes and a release endpoint of their own.
pub fn build_app<R: Runtime>(
    builder: tauri::Builder<R>,
    config: impl FnOnce(&AppHandle<R>) -> CoreConfig + Send + 'static,
    store: Arc<dyn SecretStore>,
    ports: impl FnOnce(&AppHandle<R>) -> voltip_core::dictation::DictationPorts + Send + 'static,
    updates: impl FnOnce(&AppHandle<R>) -> update::UpdateConfig + Send + 'static,
) -> tauri::Builder<R> {
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init()).plugin(tauri_plugin_opener::init());
    builder
        .plugin(back::init())
        .plugin(microphone::init())
        .plugin(clipboard::init())
        .plugin(share::init())
        .plugin(update::init())
        .manage(meter::Meters::default())
        .setup(move |app| {
            let config = config(app.handle());
            // docs/dictation.md §24: the ports, feedback and the updater share the core's network.
            let network = Arc::clone(&config.network);
            app.manage(Arc::clone(&network));
            let ports = ports(app.handle());
            attach_bridge(app.handle(), config, store, ports).map_err(|e| std::io::Error::other(e.to_string()))?;
            // docs/dictation.md §20.9: Play installs are Play's to update, others ask GitHub.
            let updater = Arc::new(update::PhoneUpdater::new(updates(app.handle()), &app.package_info().version.to_string()).with_network(&network));
            let bridge = app.state::<Bridge>().inner().clone();
            bridge.publish(voltip_core::ui::UiEvent::Update(updater.status()));
            app.manage(updater.clone());
            update::start(app.handle(), bridge, updater);
            Ok(())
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
            settings_set_solo_key,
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
            page_error,
            history_delete,
            history_clear,
            history_star,
            history_process,
            history_process_cancel,
            history_export,
            backup_export,
            backup_open,
            backup_import,
            backup_discard,
            settings_set_locale,
            settings_set_auto_update,
            settings_set_history,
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
            rules_add,
            rules_update,
            rules_remove,
            rules_reorder,
            rules_import,
            rules_export,
            vocabulary_preview,
            vocabulary_backtest,
            presets_add,
            presets_update,
            presets_remove,
            presets_try,
            presets_builtin,
            refine_notice_close,
            refine_retired_close,
            refine_reminder,
            prompt_shown,
            star_opened,
            wechat_followed,
            usage_refresh,
            usage_notice_dismiss,
            scenes_add,
            scenes_update,
            scenes_remove,
            scenes_reorder,
            scenes_restore,
            scenes_builtin,
            settings_set_context_sharing,
            settings_set_pinned_scene,
            settings_set_phone_talk,
            settings_set_proxy,
            network_refresh,
            recent_apps,
            history_query,
            history_entry,
            history_edits,
            history_edit,
            mirror_history_query,
            mirror_history_entry,
            mirror_profile,
            history_stats,
            history_hits,
            permissions_status,
            permissions_request,
            inject_preflight,
            paste_text,
            phone_share_text
        ])
}

/// Build and run with the platform data dir and secret store.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    voltip_logs::install("info,voltip=debug");

    let config = |app: &AppHandle<_>| {
        open_logs(app);
        production_config(app)
    };
    let outcome = build_app(tauri::Builder::default(), config, secret_store(), phone_ports, update::UpdateConfig::production).run(tauri::generate_context!());
    if let Err(e) = outcome {
        tracing::error!(error = %e, "tauri exited with error");
        std::process::exit(1);
    }
}

/// Human-readable platform for the default device name.
pub fn platform_label() -> &'static str {
    if cfg!(target_os = "android") {
        "Android"
    } else if cfg!(target_os = "ios") {
        "iOS"
    } else {
        "Voltip"
    }
}

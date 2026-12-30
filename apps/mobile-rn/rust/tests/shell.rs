#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The React Native shell's command surface on the build host (docs/mobile-rn.md §7): the real
//! [`Shell`] on the in-memory dictation fakes and secret store, with a [`RecordingHost`] standing in
//! for the Kotlin side. Every command the app may send is answered as the Tauri phone shell answers
//! it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use voltip_core::dictation::DictationPorts;
use voltip_core::dictation::fakes::{self, FakeAudio, FakeInjector, FakeTranscriber};
use voltip_core::{CoreConfig, EngineSettings, ProviderId, ProviderSettings, Settings, SettingsStore};
use voltip_identity::MemorySecretStore;
use voltip_rn::Shell;
use voltip_rn::commands::{CHANNEL_KEY, COMMANDS, HOTKEY_UNAVAILABLE, MODELS_UNAVAILABLE};
use voltip_rn::host::{HostCall, RecordingHost};
use voltip_rn::update::{InstallSource, NOTHING_TO_INSTALL, PACKAGE, UpdateConfig, store_listing};

const STEP_TIMEOUT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(20);
/// Commands of the shared contract that only the desktop registers (docs/dictation.md §4.6.1,
/// §16.10, §23.6, §25, §26, §28, §31, §35, §36, §39).
const DESKTOP_ONLY: &[&str] = &[
    "settings_set_serve",
    "serve_copy_token",
    "serve_rotate_token",
    "settings_set_mcp",
    "mcp_copy_token",
    "mcp_rotate_token",
    "mcp_copy_setup",
    "mcp_undo",
    "settings_set_audio_cache",
    "audio_cache_clear",
    "audio_cache_delete",
    "audio_retake",
    // 试识别 recognises the recording cache's newest recording (docs/dictation.md §30.5).
    "recognition_trial",
    // The result cards and 复制上一条结果 (docs/dictation.md §28) live in the desktop's pill, tray
    // and global hotkeys; a phone has none of them.
    "dictation_dismiss",
    "settings_set_copy_last_hotkey",
    "overlay_copy",
    "overlay_paste",
    "overlay_drag",
    "overlay_movable",
    "overlay_resize",
    "open_history",
    // Importing audio and video files (docs/dictation.md §31) is the desktop's.
    "import_add",
    "import_cancel",
    "import_retry",
    "import_remove",
    "imports_state",
    "import_pick",
    // The dictionary's learning suggestions (docs/dictation.md §16.10) are the desktop's.
    "vocabulary_suggestion_ignore",
    "vocabulary_suggestion_unignore",
    // 从选中文字学习 (docs/dictation.md §35): the desktop's hotkey, pill and history detail.
    "settings_set_learn_hotkey",
    "learn_notice_accept",
    "learn_notice_undo",
    "learn_notice_dismiss",
    "learn_notice_keep",
    "history_clear_corrected",
    "open_suggestions",
    "open_privacy",
    // 设置's own window (docs/frontend.md §4).
    "settings_window_supported",
    "settings_window_open",
    "settings_window_start",
    "settings_window_ready",
    "main_window_navigate",
    // A link of an answer (docs/dictation.md §39.3): the desktop's cards and history detail.
    "link_open",
    // The automatic backups (docs/dictation.md §4.6.1) are the desktop's.
    "settings_set_backup",
    "backup_folder_choose",
    "backup_folder_reset",
    "backup_folder_open",
    "backup_notice_dismiss",
    // The home take (docs/dictation.md §36): the desktop's hotkey and its Home Assistant client.
    "settings_set_home_hotkey",
    "settings_set_home",
    "home_probe",
    "home_sync_names",
    // Translation and assistant (docs/dictation.md §39): the desktop's keys, pill and answer card.
    "settings_set_mode_keys",
    "settings_apply_recommended_keys",
    "settings_set_translate_targets",
    "translate_target_set",
    "take_switch_kind",
    "settings_set_overlay_style",
    "ask_insert",
    // The setup guide (docs/dictation.md §15.1) is the desktop's.
    "setup_guide_close",
    // So is the notice of new keys (docs/dictation.md §39.5).
    "keys_notice_dismiss",
];

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// An offline phone with `settings`: `phone_config` with no relay.
fn offline_config(dir: &Path, settings: Settings) -> CoreConfig {
    SettingsStore::new(dir).save(&Settings { relay_enabled: false, ..settings }).unwrap();
    voltip_rn::shell::phone_config(dir.to_path_buf(), "0.0.44")
}

struct Running {
    shell: Shell,
    host: Arc<RecordingHost>,
    runtime: Option<tokio::runtime::Runtime>,
    _dir: tempfile::TempDir,
}

impl Running {
    fn start(host: RecordingHost) -> Self {
        Self::start_with(host, Settings::default(), |_| fakes::ports())
    }

    /// The shell with `settings`, on the ports `ports` builds for the host.
    fn start_with(host: RecordingHost, settings: Settings, ports: impl FnOnce(Arc<RecordingHost>) -> DictationPorts) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().worker_threads(2).build().unwrap();
        let host = Arc::new(host);
        let shell = Shell::start_with_updates(
            runtime.handle().clone(),
            offline_config(dir.path(), settings),
            Arc::new(MemorySecretStore::new()),
            ports(host.clone()),
            host.clone(),
            offline_updates(),
        )
        .unwrap();
        let running = Self { shell, host, runtime: Some(runtime), _dir: dir };
        running.wait(|s| s["identity"].is_object());
        running
    }

    fn invoke(&self, command: &str, args: Value) -> Result<Value, String> {
        self.shell.invoke_blocking(command, args)
    }

    fn state(&self) -> Value {
        self.invoke("core_state", Value::Null).unwrap()
    }

    /// Wait until `core_state` satisfies `done`.
    fn wait(&self, done: impl Fn(&Value) -> bool) -> Value {
        wait_for(|| Some(self.state()).filter(|s| done(s)))
    }

    /// Wait for the take's phase to be one of `phases`; the state then.
    fn wait_phase(&self, phases: &[&str]) -> Value {
        let deadline = Instant::now() + STEP_TIMEOUT;
        loop {
            let state = self.state();
            if state["dictation"]["phase"]["phase"].as_str().is_some_and(|p| phases.contains(&p)) {
                return state;
            }
            assert!(Instant::now() < deadline, "no {phases:?} within {STEP_TIMEOUT:?}: {}", state["dictation"]);
            std::thread::sleep(POLL);
        }
    }
}

/// An install from a release whose update source answers nothing: a closed local port, so no test
/// asks GitHub.
fn offline_updates() -> UpdateConfig {
    UpdateConfig {
        source: Some(InstallSource::Direct),
        sources: vec!["http://127.0.0.1:9/releases/latest".into()],
        listing: store_listing(PACKAGE),
        auto_check_delay: Duration::ZERO,
    }
}

/// A recogniser the engine counts as ready (a custom endpoint, no clean-up); the fake recogniser of
/// [`phone_ports_recognising`] answers in its place.
fn ready_settings() -> Settings {
    let custom = ProviderSettings { asr_url: Some("http://127.0.0.1:9".into()), asr_model: Some("asr".into()), ..ProviderSettings::default() };
    let engines = EngineSettings {
        asr_provider: ProviderId::Custom,
        providers: [(ProviderId::Custom, custom)].into(),
        refine_enabled: false,
        ..EngineSettings::default()
    };
    Settings { engines, ..Settings::default() }
}

/// The phone's own ports (`phone_ports`: its clipboard through the host) with a fake microphone and
/// recogniser in place of the device's and the cloud's.
fn phone_ports_recognising(host: Arc<RecordingHost>, transcriber: FakeTranscriber) -> DictationPorts {
    let fake = fakes::ports_with(Arc::new(FakeAudio::speech()), Arc::new(transcriber), None, Arc::new(FakeInjector::paste()));
    DictationPorts { audio: fake.audio, factory: fake.factory, ..voltip_rn::shell::phone_ports(host, &voltip_net::Network::new()) }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.shell.shutdown();
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_timeout(Duration::from_secs(2));
        }
    }
}

fn wait_for<T>(mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + STEP_TIMEOUT;
    loop {
        if let Some(v) = probe() {
            return v;
        }
        assert!(Instant::now() < deadline, "condition not met within {STEP_TIMEOUT:?}");
        std::thread::sleep(POLL);
    }
}

/// The `COMMANDS` block of `apps/mobile/src-tauri/src/lib.rs`, in order.
fn tauri_phone_commands() -> Vec<String> {
    let src = std::fs::read_to_string(repo_root().join("apps/mobile/src-tauri/src/lib.rs")).unwrap();
    let start = src.find("pub const COMMANDS").unwrap();
    let block = &src[start..];
    let block = &block[block.find("= [").unwrap() + 3..block.find("];").unwrap()];
    block.split(',').map(|s| s.trim().trim_matches('"').to_owned()).filter(|s| !s.is_empty()).collect()
}

fn fixture_commands() -> Vec<(String, Value)> {
    let text = std::fs::read_to_string(repo_root().join("packages/shared/src/fixtures/ipc/commands.json")).unwrap();
    let entries: Vec<Value> = serde_json::from_str(&text).unwrap();
    entries.into_iter().map(|e| (e["name"].as_str().unwrap().to_owned(), e["args"].clone())).collect()
}

#[test]
fn the_command_list_is_the_tauri_phone_shells() {
    assert_eq!(COMMANDS.to_vec(), tauri_phone_commands());
    let mut unique = COMMANDS.to_vec();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), COMMANDS.len(), "COMMANDS has duplicates");
}

/// Every command of the shared fixture reaches its handler with the arguments `TauriBackend`
/// sends: no "unknown command", no argument error. The desktop's own commands are unknown here.
#[test]
fn every_fixture_command_is_answered() {
    let running = Running::start(RecordingHost::default());
    for (name, args) in fixture_commands() {
        let answer = running.invoke(&name, args.clone());
        if DESKTOP_ONLY.contains(&name.as_str()) {
            assert_eq!(answer, Err(format!("unknown command {name}")));
            continue;
        }
        match name.as_str() {
            "update_check" => assert_eq!(answer, Ok(Value::Null), "{name}"),
            "update_install" => assert_eq!(answer, Err(NOTHING_TO_INSTALL.to_owned()), "{name}"),
            "hotkey_edge" => assert_eq!(answer, Err(HOTKEY_UNAVAILABLE.to_owned())),
            n if n.starts_with("model_") || n.starts_with("models_location_") => assert_eq!(answer, Err(MODELS_UNAVAILABLE.to_owned()), "{name}"),
            _ => {
                if let Err(e) = &answer {
                    assert!(!e.starts_with("unknown command") && !e.starts_with("invalid args"), "{name}({args}): {e}");
                }
            }
        }
        if name == "settings_set_auto_update" {
            // Turned on, 自动检查更新 checks at once, and the closed port fails that check. Wait for
            // it to end: while it runs, the list's own update_check is refused as busy.
            wait_for(|| (running.invoke("update_status", Value::Null).unwrap()["state"] == "failed").then_some(()));
        }
    }
    assert!(running.host.calls().contains(&HostCall::ShareText("今天下午三点开会。".into())), "phone_share_text reached the share sheet");
}

#[test]
fn unknown_commands_and_malformed_arguments_are_refused() {
    let running = Running::start(RecordingHost::default());
    assert_eq!(running.invoke("core_state_v2", Value::Null), Err("unknown command core_state_v2".into()));
    let err = running.invoke("device_rename", json!(["Studio"])).unwrap_err();
    assert!(err.starts_with("invalid args for device_rename"), "{err}");
    let err = running.invoke("device_rename", json!({})).unwrap_err();
    assert!(err.starts_with("invalid args for device_rename"), "{err}");
    let err = running.invoke("history_query", json!({ "limit": "ten" })).unwrap_err();
    assert!(err.starts_with("invalid args `limit` for command `history_query`"), "{err}");
}

/// The state the app reads first: the phone's identity and the default name, every event handed to
/// the host as JSON, and the update status `idle` (an install from a release, nothing checked yet).
#[test]
fn the_shell_starts_the_phone_core_and_forwards_its_events() {
    let running = Running::start(RecordingHost::default());
    let state = running.state();
    assert_eq!(state["identity"]["name"], "Voltip 手机");
    assert_eq!(state["update"]["state"], "idle");
    assert_eq!(running.invoke("update_status", Value::Null).unwrap(), json!({ "state": "idle" }));
    wait_for(|| running.host.events().iter().any(|e| e["type"] == "state").then_some(()));
    assert!(running.host.events().iter().any(|e| e["type"] == "update" && e["state"] == "idle"), "the shell's own status went out");
    running.invoke("device_rename", json!({ "name": "Pixel" })).unwrap();
    running.wait(|s| s["identity"]["name"] == "Pixel");
    wait_for(|| running.host.events().iter().any(|e| e["type"] == "identity" || e["identity"]["name"] == "Pixel").then_some(()));
}

/// docs/pairing.md 「重连」: the app tells the shell that the network changed, as a command and
/// straight from the platform; with the relay off there is no link to check, and nothing goes
/// wrong. The LAN commands are gone (docs/pairing.md 「只走中继」).
#[test]
fn relay_reconnect_reaches_the_core_and_the_lan_commands_are_gone() {
    let running = Running::start(RecordingHost::default());
    assert_eq!(running.invoke("relay_reconnect", Value::Null).unwrap(), Value::Null);
    running.shell.reconnect_relay();
    for gone in ["settings_set_lan_discovery", "pairing_join_nearby"] {
        assert!(running.invoke(gone, json!({ "enabled": false, "fingerprint": "0000000000000000" })).is_err(), "{gone}");
    }
    running.invoke("device_rename", json!({ "name": "Still here" })).unwrap();
    running.wait(|s| s["identity"]["name"] == "Still here");
}

/// 发送剪贴板, the history's copy button and 分享 go through the host; the clipboard's empty text is
/// no text, a refused clipboard is `failed { inject }`, an over-long paste is `invalid`.
#[test]
fn the_clipboard_and_the_share_sheet_go_through_the_host() {
    let running = Running::start(RecordingHost::default());
    assert_eq!(running.invoke("phone_clipboard_read", Value::Null).unwrap(), json!({ "text": null }));
    running.host.set_clipboard(Some(""));
    assert_eq!(running.invoke("phone_clipboard_read", Value::Null).unwrap(), json!({ "text": null }));
    running.host.set_clipboard(Some("会议改到三点"));
    assert_eq!(running.invoke("phone_clipboard_read", Value::Null).unwrap(), json!({ "text": "会议改到三点" }));
    assert_eq!(running.invoke("paste_text", json!({ "text": "你好" })).unwrap(), json!({ "kind": "copied", "reason": "clipboard_only" }));
    assert_eq!(running.host.clipboard().as_deref(), Some("你好"));
    assert_eq!(running.invoke("paste_text", json!({ "text": "" })).unwrap(), json!({ "kind": "failed", "reason": "invalid" }));
    running.invoke("phone_share_text", json!({ "text": "分享这句" })).unwrap();
    assert!(running.host.calls().contains(&HostCall::ShareText("分享这句".into())));
    assert!(running.invoke("phone_share_text", json!({ "text": "" })).unwrap_err().starts_with("share: "));

    let refusing = Running::start(RecordingHost::refusing("clipboard: busy"));
    assert_eq!(refusing.invoke("paste_text", json!({ "text": "你好" })).unwrap(), json!({ "kind": "failed", "reason": "inject" }));
    assert_eq!(refusing.invoke("phone_clipboard_read", Value::Null), Err("clipboard: busy".into()));
    assert_eq!(refusing.invoke("phone_share_text", json!({ "text": "分享这句" })), Err("clipboard: busy".into()));
}

#[test]
fn chat_options_resolve_before_the_user_saves_a_model() {
    let running = Running::start(RecordingHost::default());
    let controls = running.invoke("chat_thinking_options", json!({ "baseUrl":"https://api.deepseek.com","model":"deepseek-flash" })).unwrap();
    assert!(controls.as_array().unwrap().contains(&json!("off")));
}

/// docs/dictation.md §40: the prompts' commands take the generic path to the core, which checks
/// what they name, and the state says what became of them.
#[test]
fn the_prompts_commands_reach_the_core() {
    let running = Running::start(RecordingHost::default());
    running.wait(|s| s["prompts"].is_object());
    running.invoke("prompt_shown", json!({ "kind": "wechat" })).unwrap();
    running.invoke("prompt_shown", json!({ "kind": "whats_new", "silent": true })).unwrap();
    running.invoke("star_opened", Value::Null).unwrap();
    running.invoke("wechat_followed", Value::Null).unwrap();
    assert!(running.invoke("prompt_shown", json!({ "kind": "star" })).unwrap_err().contains("moment"));
    let state = running.wait(|s| s["prompts"]["star_opened"] == json!(true) && s["prompts"]["wechat_followed"] == json!(true));
    assert_eq!(state["prompts"]["stats"]["takes"], json!(0), "{state}");
}

/// The app names a provider, a page or a link; the shell builds the URL (as the desktop does).
#[test]
fn pages_open_from_urls_the_shell_builds() {
    let running = Running::start(RecordingHost::default());
    running.invoke("project_link_open", json!({ "link": "releases" })).unwrap();
    running.invoke("guide_open", json!({ "page": "service", "locale": "zh-CN" })).unwrap();
    running.invoke("provider_console_open", json!({ "provider": "groq" })).unwrap();
    // docs/dictation.md §3.5: Model Studio's page of free quota and usage.
    running.invoke("provider_console_open", json!({ "provider": "aliyun", "page": "quota" })).unwrap();
    // §3.16: where Tencent Cloud's speech recognition is activated, and its section of the guide.
    running.invoke("provider_console_open", json!({ "provider": "tencent", "page": "setup" })).unwrap();
    running.invoke("guide_open", json!({ "page": "providers", "locale": "en", "provider": "volcengine_speech" })).unwrap();
    // docs/dictation.md §40: one version's release page, and nothing but a version reaches it.
    running.invoke("release_page_open", json!({ "version": "0.4.1" })).unwrap();
    assert!(running.invoke("release_page_open", json!({ "version": "0.4.1/../../x" })).unwrap_err().starts_with("release_page_open: "));
    assert!(running.invoke("release_page_open", Value::Null).unwrap_err().contains("version"));
    let opened: Vec<String> = running
        .host
        .calls()
        .into_iter()
        .filter_map(|c| match c {
            HostCall::OpenUrl(url) => Some(url),
            _ => None,
        })
        .collect();
    assert_eq!(opened.len(), 7, "{opened:?}");
    assert_eq!(opened[0], "https://github.com/sunerpy/voltip/releases");
    assert!(opened[1].starts_with("https://"), "{}", opened[1]);
    assert!(opened[2].starts_with("https://") && opened[2].contains("groq"), "{}", opened[2]);
    assert_eq!(opened[3], voltip_core::ProviderId::Aliyun.spec().quota_url.unwrap());
    assert_eq!(opened[4], voltip_core::ProviderId::Tencent.spec().setup_url.unwrap());
    assert_eq!(opened[5], "https://voltip.firlab.app/recognition/providers#volcengine-speech");
    assert_eq!(opened[6], "https://github.com/sunerpy/voltip/releases/tag/v0.4.1");
    assert!(running.invoke("provider_console_open", json!({ "provider": "groq", "page": "setup" })).unwrap_err().contains("no setup page"));
    assert!(running.invoke("provider_console_open", json!({ "provider": "custom" })).unwrap_err().contains("no key page"));
    assert!(running.invoke("provider_console_open", json!({ "provider": "groq", "page": "quota" })).unwrap_err().contains("no quota page"));
    // A model list opening: the generic path takes it to the core.
    running.invoke("provider_models_refresh", json!({ "provider": "groq", "kind": "llm" })).unwrap();
}

/// A history export goes to the share sheet as a file, or says why it cannot.
#[test]
fn a_history_export_of_a_missing_entry_says_it_is_gone() {
    let running = Running::start(RecordingHost::default());
    let answer = running.invoke("history_export", json!({ "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "format": "txt", "fileName": "a" })).unwrap();
    assert_eq!(answer["kind"], "failed");
    assert_eq!(answer["code"], "gone");
}

/// docs/dictation.md §4.6: backups are the computer's; the phone answers `unsupported`, as the
/// Tauri phone shell does.
#[test]
fn backups_are_the_computers() {
    let running = Running::start(RecordingHost::default());
    let unsupported = json!({ "kind": "failed", "code": "unsupported", "detail": "" });
    assert_eq!(running.invoke("backup_export", json!({ "fileName": "Voltip 备份" })).unwrap(), unsupported);
    assert_eq!(running.invoke("backup_open", json!({ "title": "导入备份" })).unwrap(), unsupported);
    let parts = json!({ "history": true, "dictionary": true, "rules": true, "scenes": true, "presets": true });
    let token = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
    let import = running.invoke("backup_import", json!({ "token": token, "parts": parts, "mode": "merge" })).unwrap();
    assert_eq!(import, json!({ "kind": "failed", "code": "unsupported" }));
    assert_eq!(running.invoke("backup_discard", json!({ "token": token })).unwrap(), Value::Null);
}

/// The level meter subscribes to the core's stream and names the app's channel; stopping twice is
/// fine, and `onFrame` must be a channel.
#[test]
fn the_level_meter_subscribes_by_channel() {
    let running = Running::start(RecordingHost::default());
    let id = running.invoke("audio_meter_start", json!({ "deviceId": null, "onFrame": { CHANNEL_KEY: 7 } })).unwrap();
    let id = id.as_u64().unwrap();
    assert!(id > 0);
    running.invoke("audio_meter_stop", json!({ "id": id })).unwrap();
    running.invoke("audio_meter_stop", json!({ "id": id })).unwrap();
    let err = running.invoke("audio_meter_start", json!({ "deviceId": null, "onFrame": {} })).unwrap_err();
    assert!(err.contains("onFrame must be a channel"), "{err}");
}

/// What the phone answers itself: no devices to pick, no system audio, no pill, no permissions to
/// grant, nothing to inject.
#[test]
fn the_fixed_answers_match_the_tauri_phone_shell() {
    let running = Running::start(RecordingHost::default());
    assert_eq!(running.invoke("audio_devices", Value::Null).unwrap(), json!([]));
    assert_eq!(running.invoke("audio_outputs", Value::Null).unwrap(), json!({ "system_audio": { "state": "unsupported" }, "devices": [] }));
    assert_eq!(running.invoke("overlay_state", Value::Null).unwrap(), json!("blank"));
    assert_eq!(running.invoke("hotkey_capture", json!({ "active": true })).unwrap(), Value::Null);
    assert!(running.invoke("permissions_status", Value::Null).unwrap().is_object());
    assert_eq!(running.invoke("permissions_request", json!({ "permission": "microphone" })).unwrap(), Value::Null);
    assert!(running.invoke("inject_preflight", Value::Null).unwrap().is_object());
    let packs = running.invoke("scenes_builtin", Value::Null).unwrap();
    assert!(packs.as_array().is_some_and(|p| !p.is_empty() && p[0]["terms"].is_array()), "{packs}");
    assert!(running.invoke("presets_builtin", Value::Null).unwrap().as_array().is_some_and(|p| !p.is_empty()));
    assert!(running.invoke("rules_export", Value::Null).unwrap().is_string());
    let preview = running.invoke("vocabulary_preview", json!({ "text": "你好", "draft": null })).unwrap();
    assert!(preview.is_object(), "{preview}");
    // docs/dictation.md §16.9: the correction sheet's effect line, on the phone's own takes (none).
    let draft = json!({ "kind": "rule", "rule": { "name": "非书 → 飞书", "pattern": "非书", "replacement": "飞书" } });
    let backtest = running.invoke("vocabulary_backtest", json!({ "draft": draft, "historyId": null, "limit": 500 })).unwrap();
    assert_eq!(backtest, json!({ "scanned": 0, "matched": 0, "kept": 0, "examples": [] }));
    let err = running.invoke("vocabulary_backtest", json!({ "draft": draft, "historyId": "nope" })).unwrap_err();
    assert!(err.starts_with("invalid args `historyId`"), "{err}");
    let err = running.invoke("vocabulary_backtest", json!({ "draft": draft, "limit": 0 })).unwrap_err();
    assert!(err.starts_with("vocabulary_backtest: limit"), "{err}");
    let page = running.invoke("history_query", json!({ "limit": 20 })).unwrap();
    assert_eq!(page["entries"], json!([]), "{page}");
    assert_eq!(running.invoke("history_entry", json!({ "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" })).unwrap(), Value::Null);
    assert!(running.invoke("history_stats", json!({ "boundaries": [0, 86_400_000] })).unwrap().is_object());
    assert!(running.invoke("history_hits", Value::Null).unwrap().is_object());
    assert_eq!(running.invoke("recent_apps", Value::Null).unwrap(), json!([]));
    let desktop = "1".repeat(64);
    assert!(running.invoke("mirror_history_query", json!({ "desktop": desktop, "limit": 20 })).unwrap().is_object());
    assert_eq!(running.invoke("mirror_profile", json!({ "desktop": desktop })).unwrap(), Value::Null);
}

/// 反馈: the diagnostics the page shows, and attachments staged from base64 (the app's `invokeRaw`).
#[test]
fn feedback_attachments_arrive_as_base64() {
    let running = Running::start(RecordingHost::default());
    let info = running.invoke("feedback_diagnostics", json!({ "locale": "zh-CN" })).unwrap();
    assert!(info["configured"].is_boolean() && info["diagnostics"].is_object(), "{info}");
    // A 1×1 PNG.
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    let staged = running.invoke("feedback_attachment_add", json!({ "data": png, "name": "截图.png", "type": "image/png" })).unwrap();
    let id = staged["id"].as_str().unwrap().to_owned();
    assert_eq!(staged["name"], "截图.png");
    running.invoke("feedback_attachment_remove", json!({ "id": id })).unwrap();
    running.invoke("feedback_attachments_clear", Value::Null).unwrap();
    assert!(running.invoke("feedback_attachment_add", json!({ "data": "not base64!", "name": "a.png", "type": "image/png" })).is_err());
    assert!(running.invoke("feedback_attachment_add", json!({ "data": png, "name": "a.txt", "type": "text/plain" })).is_err());
}

/// docs/dictation.md §20.7 on this shell: with no computer the phone recognises a take itself. The
/// level meter forwards the take's frames to the app's channel, the result goes onto the clipboard
/// through the host, the take is in the phone's history, and 分享文本 hands the export to the
/// share sheet as a file (or says why it could not).
#[test]
fn a_take_on_the_phone_meters_lands_on_the_clipboard_and_shares_its_export() {
    let running =
        Running::start_with(RecordingHost::default(), ready_settings(), |host| phone_ports_recognising(host, FakeTranscriber::ok("今天下午三点开会")));
    let meter = running.invoke("audio_meter_start", json!({ "deviceId": null, "onFrame": { CHANNEL_KEY: 7 } })).unwrap();
    assert_eq!(running.invoke("dictation_start", json!({})), Ok(Value::Null));
    running.wait_phase(&["listening"]);
    let frame = wait_for(|| {
        running.host.calls().into_iter().find_map(|c| match c {
            HostCall::Channel(7, json) => Some(json),
            _ => None,
        })
    });
    let frame: Value = serde_json::from_str(&frame).unwrap();
    assert!(frame["rms_dbfs"].is_number() && frame["seq"].is_number(), "{frame}");
    running.invoke("audio_meter_stop", json!({ "id": meter })).unwrap();
    assert_eq!(running.invoke("dictation_stop", json!({})), Ok(Value::Null));
    let state = running.wait_phase(&["done", "failed"]);
    let phase = &state["dictation"]["phase"];
    assert_eq!((phase["phase"].as_str(), phase["via"].as_str()), (Some("done"), Some("clipboard")), "{phase}");
    let text = phase["text"].as_str().unwrap().to_owned();
    assert!(text.contains("今天下午三点开会"), "{phase}");
    assert_eq!(running.host.clipboard().as_deref(), Some(text.as_str()), "the result is on the phone's clipboard");
    assert!(running.host.calls().contains(&HostCall::ClipboardWrite(text.clone())));

    // The core says `done` before it writes the entry.
    running.wait(|s| s["history_recent"].as_array().is_some_and(|recent| !recent.is_empty()));
    let page = running.invoke("history_query", json!({ "limit": 10 })).unwrap();
    assert_eq!((page["total"].as_u64(), page["entries"][0]["text"].as_str()), (Some(1), Some(text.as_str())), "{page}");
    let id = page["entries"][0]["id"].clone();
    let shared = running.invoke("history_export", json!({ "id": id, "format": "txt", "fileName": "Voltip 2026-10-07 10.00" })).unwrap();
    assert_eq!(shared, json!({ "kind": "shared" }));
    let file = running.host.calls().into_iter().find_map(|c| match c {
        HostCall::ShareFile { name, text, mime } => Some((name, text, mime)),
        _ => None,
    });
    let (name, content, mime) = file.expect("the export reached the share sheet");
    assert_eq!((name.as_str(), mime.as_str()), ("Voltip 2026-10-07 10.00.txt", "text/plain"));
    assert!(content.contains(&text), "{content}");

    // 4a3a5032: a phone edit is a new local version. It neither repeats the original
    // clipboard write nor changes what a later reader sees as the recorded outcome.
    // Saving refreshes history asynchronously. Counting all callbacks raced that refresh
    // (34 vs 33 in the coverage run). Wait for each history event, and compare every host
    // capability call separately so even a second write of the same text is detected.
    let published = || running.host.events().into_iter().filter(|e| e["type"] == "history" && e["recent"][0]["id"] == id).collect::<Vec<_>>();
    wait_for(|| published().into_iter().next());
    let before = published().len();
    let side_effects = || running.host.calls().into_iter().filter(|c| !matches!(c, HostCall::Event(_) | HostCall::Channel(..))).collect::<Vec<_>>();
    let calls = side_effects();
    let edit = running.invoke("history_edit", json!({"id":id,"expected":null,"change":{"kind":"save","source":"result","text":"会议改在 A310"}})).unwrap();
    assert_eq!(edit["saved"]["text"], "会议改在 A310");
    assert_eq!(running.host.clipboard().as_deref(), Some(text.as_str()));
    let refreshed = wait_for(|| published().into_iter().nth(before));
    assert_eq!(refreshed["recent"][0]["text"], text);
    assert!(!refreshed.to_string().contains("A310"));
    assert_eq!(side_effects(), calls);
    let edits = running.invoke("history_edits", json!({"ids":[id]})).unwrap();
    assert_eq!(edits[id.as_str().unwrap()], edit);
    assert_eq!(running.invoke("history_entry", json!({"id":id})).unwrap()["text"], text);
    assert_eq!(running.invoke("history_query", json!({"query":"A310","limit":20})).unwrap()["matching"], 1);
    assert!(running.invoke("history_edit", json!({"id":id,"expected":null,"change":{"kind":"remove"}})).is_err());
    running.invoke("history_export", json!({"id":id,"format":"txt","fileName":"edited","textVersion":"edited"})).unwrap();
    assert!(running.host.calls().iter().any(|c| matches!(c,HostCall::ShareFile{text,..} if text=="会议改在 A310\n")));
    running.invoke("history_edit", json!({"id":id,"expected":edit["revision"],"change":{"kind":"remove"}})).unwrap();
    assert_eq!(running.invoke("history_query", json!({"query":"A310","limit":20})).unwrap()["matching"], 0);
    // A whole take has no subtitles; a share sheet that fails is the answer's reason.
    let subtitles = running.invoke("history_export", json!({ "id": id, "format": "srt", "fileName": "x" })).unwrap();
    assert_eq!(subtitles["code"], "empty", "{subtitles}");
    running.host.refuse(Some("share: no app takes the file"));
    let refused = running.invoke("history_export", json!({ "id": id, "format": "txt", "fileName": "x" })).unwrap();
    assert_eq!(refused, json!({ "kind": "failed", "code": "share", "detail": "share: no app takes the file" }));
}

/// A take that ends without text reaches the app as its failed phase (the shell logs the code).
#[test]
fn a_failed_take_reaches_the_app_with_its_code() {
    let running = Running::start_with(RecordingHost::default(), ready_settings(), |host| {
        phone_ports_recognising(host, FakeTranscriber::err("fake: the service is down"))
    });
    assert_eq!(running.invoke("dictation_start", json!({})), Ok(Value::Null));
    running.wait_phase(&["listening"]);
    assert_eq!(running.invoke("dictation_stop", json!({})), Ok(Value::Null));
    let state = running.wait_phase(&["done", "failed"]);
    let phase = &state["dictation"]["phase"];
    assert_eq!(phase["phase"], "failed", "{phase}");
    let code = phase["code"].clone();
    assert!(code.is_string(), "{phase}");
    let seen = wait_for(|| running.host.events().into_iter().find(|e| e["type"] == "dictation" && e["phase"]["phase"] == "failed"));
    assert_eq!(seen["phase"]["code"], code, "{seen}");
    assert_eq!(running.host.clipboard(), None, "nothing reached the clipboard");
}

/// 反馈 in a build without the endpoint says so, as the Tauri shells do; a computer's history the
/// phone has no copy of has no entries; the shell's handle names itself.
#[test]
fn feedback_without_an_endpoint_and_an_unknown_mirror_entry() {
    let running = Running::start(RecordingHost::default());
    let report = json!({ "kind": "bug", "message": "按住说话没有反应", "contact": null, "locale": "zh-CN", "attachments": [] });
    assert_eq!(running.invoke("feedback_submit", report), Err("not_configured".to_owned()));
    let desktop = "1".repeat(64);
    let entry = running.invoke("mirror_history_entry", json!({ "desktop": desktop, "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" }));
    assert_eq!(entry, Ok(Value::Null));
    assert!(format!("{:?}", running.shell).starts_with("Shell"));
    assert!(running.shell.bridge().state().identity.is_some());
}

/// docs/dictation.md §24.4: the network's proxy the Kotlin side hands in is what following the
/// system means on the phone: the state shows it, an unreadable exclusion is left out, and a
/// network without a proxy leaves what the host says (nothing on a phone; this build host's
/// environment here).
#[test]
fn the_networks_proxy_is_what_following_the_system_means_on_the_phone() {
    let running = Running::start(RecordingHost::default());
    let host = running.state()["network"]["system_proxy"].clone();
    running.shell.set_platform_proxy("10.0.2.2", 8080, "corp.test,*bad*");
    running.wait(|s| s["network"]["system_proxy"] == "http://10.0.2.2:8080");
    running.shell.set_platform_proxy("10.0.2.3", 3128, "");
    running.wait(|s| s["network"]["system_proxy"] == "http://10.0.2.3:3128");
    running.shell.set_platform_proxy("", 0, "");
    running.wait(|s| s["network"]["system_proxy"] == host);
}

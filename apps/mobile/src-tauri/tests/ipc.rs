#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Command-layer tests for the mobile shell on Tauri's mock runtime (desktop host build): the real
//! `#[tauri::command]`s, setup hook and event forwarding, without a window, a keystore or a keychain.

use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, Listener as _, Manager as _, WebviewWindow};
use voltip_core::dictation::DictationPorts;
use voltip_core::ui::{UI_EVENT_NAME, UiState};
use voltip_core::{CoreConfig, Settings, SettingsStore, ThemeId};
use voltip_identity::MemorySecretStore;
use voltip_mobile_lib::update::{InstallSource, NOTHING_TO_INSTALL, UpdateConfig};
use voltip_mobile_lib::{
    BROWSER_UNAVAILABLE, COMMANDS, HOTKEY_UNAVAILABLE, KEYSTORE_SERVICE, MODELS_UNAVAILABLE, build_app, data_dir, platform_label, production_config,
    secret_store,
};
use voltip_pairing::PairingState;
use voltip_tauri_bridge::Bridge;

const STEP_TIMEOUT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(20);
const DEVICE_NAME: &str = "Phone Test";
const NOT_FOUND: &str = "not found";

/// Offline core with `settings` written first, a phone as in `production_config` (the callers turn
/// the relay off in `settings`).
fn offline_config(dir: &Path, settings: Settings) -> CoreConfig {
    SettingsStore::new(dir).save(&settings).unwrap();
    let mut cfg = CoreConfig::new(dir.to_path_buf());
    cfg.default_device_name = DEVICE_NAME.into();
    cfg.accepts_phone_takes = false;
    cfg.shows_live_preview = false;
    cfg.manual_scenes = true;
    cfg.sync_role = voltip_core::sync::SyncRole::Phone;
    cfg
}

fn request(cmd: &str, args: Value) -> InvokeRequest {
    InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: if cfg!(any(windows, target_os = "android")) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
        body: InvokeBody::Json(args),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    }
}

/// Invoke a command exactly as `@tauri-apps/api` would: JSON body, command name, IPC key.
fn invoke(webview: &WebviewWindow<MockRuntime>, cmd: &str, args: Value) -> Result<Value, Value> {
    get_ipc_response(webview, request(cmd, args)).map(|body| body.deserialize::<Value>().unwrap())
}

fn core_state(webview: &WebviewWindow<MockRuntime>) -> UiState {
    serde_json::from_value(invoke(webview, "core_state", json!({})).unwrap()).unwrap()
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

fn wait_state(webview: &WebviewWindow<MockRuntime>, mut pred: impl FnMut(&UiState) -> bool) -> UiState {
    wait_for(|| {
        let st = core_state(webview);
        pred(&st).then_some(st)
    })
}

/// Wait for a forwarded `voltip://event` whose JSON satisfies `pred`; `what` names it on failure.
fn wait_event(rx: &mpsc::Receiver<String>, what: &str, mut pred: impl FnMut(&Value) -> bool) -> Value {
    let deadline = Instant::now() + STEP_TIMEOUT;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let raw = rx.recv_timeout(left).unwrap_or_else(|e| panic!("no `{what}` event on the webview bus within {STEP_TIMEOUT:?}: {e}"));
        let json: Value = serde_json::from_str(&raw).expect("events are JSON");
        if pred(&json) {
            return json;
        }
    }
}

/// Build the app on the mock runtime, run its event loop on this thread (which is where Tauri
/// executes the `setup` hook) and drive it from `body` on a helper thread.
fn with_running_app(body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static) {
    with_app(Settings { relay_enabled: false, ..Settings::default() }, |_| voltip_core::dictation::fakes::ports(), body);
}

/// A relay on an ephemeral loopback port for as long as it lives: pairing runs only on a relay
/// (docs/pairing.md 「只走中继」).
struct TestRelay {
    url: String,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    runtime: Option<tokio::runtime::Runtime>,
}

impl TestRelay {
    fn start() -> Self {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let relay = voltip_relay::server::RelayHandle::new(voltip_relay::RelayConfig::default());
        let (addr, _task) = runtime
            .block_on(relay.serve("127.0.0.1:0".parse().unwrap(), async move {
                let _ = stopped.await;
            }))
            .unwrap();
        Self { url: format!("ws://{addr}/ws"), stop: Some(stop), runtime: Some(runtime) }
    }
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

/// An install from outside Google Play whose release endpoint is `latest_release`; the automatic
/// check, when `Settings.auto_update` turns it on, runs at once.
fn direct_updates(latest_release: &str) -> UpdateConfig {
    UpdateConfig {
        source: Some(InstallSource::Direct),
        latest_release: latest_release.to_owned(),
        listing: voltip_mobile_lib::update::store_listing("dev.voltip.mobile"),
        auto_check_delay: Duration::ZERO,
    }
}

/// [`with_running_app`] with `settings` and the dictation `ports`.
fn with_app(
    settings: Settings,
    ports: impl FnOnce(&AppHandle<MockRuntime>) -> DictationPorts + Send + 'static,
    body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static,
) {
    // No release endpoint answers: no test reaches GitHub.
    with_app_updating(settings, ports, direct_updates("http://127.0.0.1:9/releases/latest"), body);
}

/// [`with_app`] with where updates come from.
fn with_app_updating(
    settings: Settings,
    ports: impl FnOnce(&AppHandle<MockRuntime>) -> DictationPorts + Send + 'static,
    updates: UpdateConfig,
    body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static,
) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().to_path_buf();
    let app = build_app(mock_builder(), move |_| offline_config(&data, settings), Arc::new(MemorySecretStore::new()), ports, move |_| updates)
        .build(mock_context(noop_assets()))
        .unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let (tx, rx) = mpsc::channel::<String>();
    app.listen_any(UI_EVENT_NAME, move |ev| {
        let _ = tx.send(ev.payload().to_owned());
    });
    let handle = app.handle().clone();
    let driver = std::thread::spawn(move || {
        let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| {
            wait_for(|| handle.try_state::<Bridge>().map(|_| ()));
            // `setup` manages the updater after the bridge, which publishes its first status: a
            // command that needs it, such as `update_status`, fails until then (2026-10-24, CI).
            wait_for(|| handle.try_state::<Arc<voltip_mobile_lib::update::PhoneUpdater>>().map(|_| ()));
            body(&handle, &webview, &rx);
        }));
        // Closing the only window ends the mock event loop, so `app.run` below returns.
        webview.close().unwrap();
        outcome
    });
    app.run(|_, _| {});
    if let Err(panic) = driver.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}

#[test]
fn core_state_reports_identity_and_the_setup_hook_forwards_events() {
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.identity.unwrap().name, DEVICE_NAME);
        assert_eq!(st.secret_backend, "memory");
        assert!(!st.settings.relay_enabled);
        assert_eq!(st.pairing.state, PairingState::Idle);
        let ev = wait_event(rx, "state", |e| e["type"] == "state");
        assert_eq!(ev["identity"]["name"], DEVICE_NAME);
        assert!(ev["identity"]["public_key"].as_str().unwrap().len() == 64, "keys are hex on the wire");
    });
}

#[test]
fn pairing_start_leaves_idle_and_cancel_reset_returns_to_it() {
    let relay = TestRelay::start();
    let settings = Settings { relay_enabled: true, relay_url: Some(relay.url.clone()), ..Settings::default() };
    with_app(
        settings,
        |_| voltip_core::dictation::fakes::ports(),
        |_, webview, rx| {
            wait_state(webview, |s| s.identity.is_some() && s.relay.state.is_connected());
            assert_eq!(invoke(webview, "pairing_start", json!({})), Ok(Value::Null));
            let st = wait_state(webview, |s| s.pairing.state != PairingState::Idle);
            assert!(matches!(st.pairing.state, PairingState::CreatingSession | PairingState::WaitingForPeer), "{:?}", st.pairing.state);
            let waiting = wait_state(webview, |s| s.pairing.state == PairingState::WaitingForPeer);
            assert!(waiting.pairing.code.is_some(), "the pairing shows a code");
            assert!(waiting.pairing.ticket_uri.as_deref().unwrap_or_default().starts_with("voltip://pair?"));
            wait_event(rx, "pairing/waiting_for_peer", |e| e["type"] == "pairing" && e["state"]["state"] == "waiting_for_peer");
            assert_eq!(invoke(webview, "pairing_cancel", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.pairing.state.is_terminal());
            assert_eq!(invoke(webview, "pairing_reset", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.pairing.state == PairingState::Idle);
            // A code nobody waits for: the command is accepted, the relay answers, the pairing fails.
            assert_eq!(invoke(webview, "pairing_join_code", json!({ "code": "483 921" })), Ok(Value::Null));
            wait_state(webview, |s| matches!(s.pairing.state, PairingState::Failed { .. }));
            // A ticket is accepted by the IPC layer too; a malformed one is reported by the core.
            assert_eq!(invoke(webview, "pairing_join_ticket", json!({ "uri": "voltip://pair?v=1&t=AA" })), Ok(Value::Null));
            wait_event(rx, "error (bad ticket)", |e| e["type"] == "error");
        },
    );
}

#[test]
fn argument_validation_errors_come_back_as_strings() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let err = invoke(webview, "device_forget", json!({ "publicKey": "not-hex" })).unwrap_err();
        assert!(err.as_str().unwrap().contains("64 hex"), "{err}");
        let err = invoke(webview, "send_text", json!({ "publicKey": "zz", "body": "hi" })).unwrap_err();
        assert!(err.as_str().unwrap().contains("64 hex"), "{err}");
        // A missing argument is rejected by Tauri before the command runs.
        let err = invoke(webview, "pairing_join_ticket", json!({})).unwrap_err();
        assert!(err.as_str().unwrap().contains("uri"), "{err}");
        // Unknown command names are refused, which is what the list test below relies on.
        let err = invoke(webview, "no_such_command", json!({})).unwrap_err();
        assert!(err.as_str().unwrap().contains(NOT_FOUND), "{err}");
    });
}

#[test]
fn settings_and_identity_commands_change_state() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "settings_set_theme", json!({ "theme": "dark", "followSystem": true })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.theme == ThemeId::Dark);
        assert!(st.settings.follow_system_theme);
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["theme"] == "dark");
        assert_eq!(invoke(webview, "settings_set_relay", json!({ "url": null, "enabled": false })), Ok(Value::Null));
        assert_eq!(invoke(webview, "device_rename", json!({ "name": "Studio" })), Ok(Value::Null));
        wait_state(webview, |s| s.identity.as_ref().is_some_and(|i| i.name == "Studio"));
        assert_eq!(invoke(webview, "devices_refresh", json!({})), Ok(Value::Null));
        // The pairing verbs are accepted by the IPC layer even when nothing is pairing.
        for cmd in ["pairing_confirm", "pairing_reject"] {
            assert_eq!(invoke(webview, cmd, json!({})), Ok(Value::Null), "{cmd}");
        }
    });
}

/// docs/pairing.md 「常开配对」: only a desktop keeps a pairing open; the phone's core says so.
#[test]
fn always_on_pairing_is_refused_on_the_phone() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "settings_set_pairing_always_on", json!({ "enabled": true })), Ok(Value::Null));
        wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("常开配对只在电脑上可用")));
        assert!(!core_state(webview).settings.pairing_always_on);
    });
}

/// docs/pairing.md 「重连」: `relay_reconnect` reaches the core (with the relay off there is no link
/// to check, and nothing goes wrong); the LAN commands are gone (docs/pairing.md 「只走中继」).
#[test]
fn relay_reconnect_reaches_the_core_and_the_lan_commands_are_gone() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        // Without a relay there is no pairing, and the core says why.
        assert_eq!(invoke(webview, "pairing_join_code", json!({ "code": "483 921" })), Ok(Value::Null));
        let err = wait_event(rx, "error", |e| e["type"] == "error");
        assert!(err["message"].as_str().unwrap().contains("配对需要中继"), "{err}");
        assert_eq!(invoke(webview, "relay_reconnect", json!({})), Ok(Value::Null));
        assert!(core_state(webview).identity.is_some(), "the core still answers");
        for gone in ["settings_set_lan_discovery", "pairing_join_nearby"] {
            assert!(invoke(webview, gone, json!({ "enabled": false, "fingerprint": "0000000000000000" })).is_err(), "{gone}");
        }
    });
}

/// `UiEvent::Devices` must be a struct variant (`{ "type": "devices", "devices": [...] }`): serde
/// refuses to internally tag a newtype variant holding a list, `emit` fails, and the webview never
/// sees a device list. `packages/shared/src/schema.ts` already expects the wrapped form.
#[test]
fn regression_devices_event_reaches_the_webview_bus() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "devices_refresh", json!({})), Ok(Value::Null));
        let ev = wait_event(rx, "devices", |e| e["type"] == "devices");
        assert!(ev["devices"].is_array(), "{ev}");
    });
}

/// No local pipeline on the phone: the dictation verbs are refused with an honest reason, while
/// the shared engine / secret / history commands work through the bridge like on the desktop.
/// docs/dictation.md §20: the phone streams takes to a paired desktop through the core. A key that
/// is not a paired desktop, or a stop / cancel with no take running, is the core's error; a
/// malformed key is an argument error.
#[test]
fn phone_take_commands_reach_the_core() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert!(invoke(webview, "phone_take_start", json!({ "publicKey": "zz" })).is_err());
        assert!(invoke(webview, "phone_take_start", json!({})).is_err(), "publicKey is required");
        assert_eq!(invoke(webview, "phone_take_start", json!({ "publicKey": "11".repeat(32) })), Ok(Value::Null));
        wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("未知设备")));
        for cmd in ["phone_take_stop", "phone_take_cancel"] {
            assert_eq!(invoke(webview, cmd, json!({})), Ok(Value::Null), "{cmd}");
            wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("没有进行中的录音")));
        }
        assert!(core_state(webview).phone_take.is_none());
    });
}

/// docs/dictation.md §20.6: the phone's texts go through the core (an unknown desktop is the
/// docs/dictation.md §20.7 (user request 2026-09-30): with no paired desktop online the phone
/// recognises a take itself. `dictation_start` / `dictation_stop` reach the core, the real cloud
/// clients the phone's factory builds (`voltip-cloud`) post the take to the recogniser and the
/// clean-up — local fake servers here, the built-in services in a release — and the result goes
/// to the phone's injector (its clipboard) and into its own history; `dictation_cancel` discards.
#[test]
fn a_take_on_the_phone_runs_through_the_cloud_clients_onto_its_clipboard() {
    use voltip_core::dictation::fakes::{FakeAudio, FakeInjector};
    use voltip_core::{EngineSettings, ProviderId, ProviderSettings};
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let rt = tokio::runtime::Runtime::new().unwrap();
    let server = rt.block_on(async {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/audio/transcriptions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": "今天下午三点开会" })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "model": "clean-up",
                "choices": [{ "message": { "role": "assistant", "content": "今天下午三点开会。" } }]
            })))
            .mount(&server)
            .await;
        server
    });
    let engines = EngineSettings {
        asr_provider: ProviderId::Custom,
        llm_provider: ProviderId::Custom,
        providers: [(
            ProviderId::Custom,
            ProviderSettings {
                asr_url: Some(server.uri()),
                asr_model: Some("asr".into()),
                llm_url: Some(format!("{}/v1", server.uri())),
                llm_model: Some("clean-up".into()),
                ..ProviderSettings::default()
            },
        )]
        .into(),
        refine_enabled: true,
        ..EngineSettings::default()
    };
    let injector = Arc::new(FakeInjector::clipboard(None));
    let delivered = injector.clone();
    let ports = move |_: &AppHandle<MockRuntime>| DictationPorts {
        audio: Arc::new(FakeAudio::speech()),
        injector,
        factory: Arc::new(|engines: &voltip_core::ResolvedEngines| {
            let network = voltip_net::Network::new();
            (voltip_cloud::remote_transcriber(engines, &network), voltip_cloud::refiner(engines, &network))
        }),
        ..voltip_core::dictation::fakes::ports()
    };
    with_app(Settings { relay_enabled: false, engines, ..Settings::default() }, ports, move |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, voltip_core::DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, voltip_core::DictationPhase::Done { .. } | voltip_core::DictationPhase::Failed { .. }));
        let phase = serde_json::to_value(&st.dictation.phase).unwrap();
        assert_eq!(phase["phase"], "done", "{phase}");
        assert_eq!((phase["text"].as_str(), phase["raw_text"].as_str()), (Some("今天下午三点开会。"), Some("今天下午三点开会")), "{phase}");
        assert_eq!(phase["via"], "clipboard", "the phone's result is on its clipboard: {phase}");
        assert_eq!(delivered.injected(), vec!["今天下午三点开会。".to_owned()]);
        // The take is in the phone's own history, as the state and the queries show it.
        let st = wait_state(webview, |s| !s.history_recent.is_empty());
        assert_eq!(st.history_recent[0].text, "今天下午三点开会。");
        let page = invoke(webview, "history_query", json!({ "limit": 10 })).unwrap();
        assert_eq!((page["total"].as_u64(), page["entries"][0]["text"].as_str()), (Some(1), Some("今天下午三点开会。")), "{page}");
        let id = page["entries"][0]["id"].clone();
        assert_eq!(invoke(webview, "history_entry", json!({ "id": id })).unwrap()["refined"], true);
        // 分享文本 / 分享字幕 (§22, user decision 2026-10-01: the phone has the desktop's history): an
        // export goes to the share sheet, which this host build does not have; a whole take has no
        // subtitles, and a deleted entry has nothing to export.
        let shared = invoke(webview, "history_export", json!({ "id": id, "format": "txt", "fileName": "Voltip 2026-10-02 10.00" })).unwrap();
        assert_eq!((shared["kind"].as_str(), shared["code"].as_str()), (Some("failed"), Some("share")), "{shared}");
        assert!(shared["detail"].as_str().is_some_and(|d| d.starts_with("share: ")), "{shared}");
        let subtitles = invoke(webview, "history_export", json!({ "id": id, "format": "srt", "fileName": "x" })).unwrap();
        assert_eq!(subtitles["code"], "empty", "{subtitles}");
        let gone = invoke(webview, "history_export", json!({ "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "format": "txt", "fileName": "x" })).unwrap();
        assert_eq!(gone["code"], "gone", "{gone}");
        // One request to each service.
        let requests = rt.block_on(server.received_requests()).unwrap();
        let paths: Vec<&str> = requests.iter().map(|r| r.url.path()).collect();
        assert_eq!(paths, ["/v1/audio/transcriptions", "/v1/chat/completions"]);
        // A take discarded before it is recognised reaches no service.
        wait_state(webview, |s| matches!(s.dictation.phase, voltip_core::DictationPhase::Idle));
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, voltip_core::DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, voltip_core::DictationPhase::Cancelled { .. } | voltip_core::DictationPhase::Idle));
        assert_eq!(rt.block_on(server.received_requests()).unwrap().len(), 2);
        assert_eq!(delivered.injected().len(), 1);
    });
}

/// core's error), the list can be cleared, and a build without a phone clipboard says so.
#[test]
fn phone_text_commands_reach_the_core() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert!(invoke(webview, "phone_text_send", json!({ "publicKey": "11".repeat(32), "body": "x", "source": "voice" })).is_err(), "unknown source");
        assert_eq!(invoke(webview, "phone_text_send", json!({ "publicKey": "11".repeat(32), "body": "会议改到三点", "source": "typed" })), Ok(Value::Null));
        wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("未知设备")));
        assert_eq!(invoke(webview, "sent_texts_clear", json!({})), Ok(Value::Null));
        wait_event(rx, "sent_texts", |e| e["type"] == "sent_texts" && e["texts"].as_array().is_some_and(Vec::is_empty));
        assert_eq!(invoke(webview, "phone_clipboard_read", json!({})), Err(Value::String(voltip_mobile_lib::clipboard::CLIPBOARD_UNAVAILABLE.into())));
    });
}

#[test]
fn hotkeys_are_refused_but_engines_secrets_and_history_work() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        // No hotkey on the phone: a key edge is refused (its takes start from the button, see
        // `a_take_on_the_phone_runs_through_the_cloud_clients_onto_its_clipboard`); the activation
        // mode is a shared setting and persists through the core like the desktop's (§13).
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "atMs": 1, "source": "ui" })), Err(Value::String(HOTKEY_UNAVAILABLE.into())));
        assert!(invoke(webview, "hotkey_edge", json!({})).is_err(), "pressed is required");
        // Voice edit (docs/dictation.md §19): the edit key's edge is refused the same way, its
        // chord is a shared setting the phone edits through the core like the desktop does.
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "purpose": "edit" })), Err(Value::String(HOTKEY_UNAVAILABLE.into())));
        // The home take (docs/dictation.md §36) is the desktop's: its key's edge is refused the same
        // way, and its commands are not registered here (`DESKTOP_ONLY`).
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "purpose": "home" })), Err(Value::String(HOTKEY_UNAVAILABLE.into())));
        // Nor a translation's, a question's or a second key (docs/dictation.md §39).
        for edge in
            [json!({ "pressed": true, "purpose": "translate" }), json!({ "pressed": true, "purpose": "ask" }), json!({ "pressed": true, "joined": "ask" })]
        {
            assert_eq!(invoke(webview, "hotkey_edge", edge.clone()), Err(Value::String(HOTKEY_UNAVAILABLE.into())), "{edge}");
        }
        assert_eq!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": "ctrl+alt+shift+e" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.edit_hotkey.as_deref() == Some("Ctrl+Alt+Shift+E"));
        assert_eq!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": null })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.edit_hotkey.is_none());
        // The lone-key trigger (§13.1) is a shared setting too; only the desktop watches the key.
        assert_eq!(invoke(webview, "settings_set_solo_key", json!({ "key": "mouse_back" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.solo_key == Some(voltip_core::SoloKey::MouseBack));
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": false, "chorded": true })), Err(Value::String(HOTKEY_UNAVAILABLE.into())));
        assert_eq!(
            invoke(webview, "settings_set_activation", json!({ "activation": "toggle", "holdThresholdMs": 300, "extraRecordingMs": 0 })),
            Ok(Value::Null)
        );
        wait_state(webview, |s| s.settings.activation == voltip_core::Activation::Toggle);
        assert!(invoke(webview, "settings_set_activation", json!({ "activation": "press", "holdThresholdMs": 300, "extraRecordingMs": 0 })).is_err());
        // User request 2026-10-02 (docs/dictation.md §20.9): an install from outside Google Play
        // looks for releases on GitHub, so the updater starts `idle` (it was `disabled` with every
        // update verb refused); installing before a check found a newer release is refused.
        // `updates_come_from_github_outside_play_and_from_the_listing_with_play` has the rest.
        assert_eq!(invoke(webview, "update_status", json!({})), Ok(json!({ "state": "idle" })));
        assert_eq!(core_state(webview).update, voltip_core::ui::UpdateStatus::Idle);
        // docs/dictation.md §23.6: the local speech service runs on a computer only.
        assert!(!core_state(webview).serve.available, "the phone hosts no local speech service");
        assert_eq!(invoke(webview, "update_install", json!({})), Err(Value::String(NOTHING_TO_INSTALL.into())));
        // docs/dictation.md §15: the phone gates nothing through these queries.
        let report = invoke(webview, "permissions_status", json!({})).unwrap();
        for key in ["microphone", "accessibility"] {
            assert_eq!(report[key], "not_applicable", "{key}");
        }
        assert_eq!(invoke(webview, "permissions_request", json!({ "permission": "microphone" })), Ok(Value::Null));
        assert!(invoke(webview, "permissions_request", json!({ "permission": "camera" })).is_err());
        let preflight = invoke(webview, "inject_preflight", json!({})).unwrap();
        assert_eq!((preflight["checked"].as_bool(), preflight["decision"].as_str()), (Some(false), Some("proceed")));
        // The history's paste button copies on the phone (user request 2026-09-30, docs/dictation.md
        // §20.7): this desktop-hosted build has no phone clipboard, so the copy fails honestly;
        // nothing to copy is `invalid` before any clipboard is asked. Sharing needs the Android
        // share sheet the same way.
        assert_eq!(invoke(webview, "paste_text", json!({ "text": "你好" })), Ok(json!({ "kind": "failed", "reason": "inject" })));
        assert_eq!(invoke(webview, "paste_text", json!({ "text": "  " })), Ok(json!({ "kind": "failed", "reason": "invalid" })));
        assert_eq!(invoke(webview, "phone_share_text", json!({ "text": "你好" })), Err(Value::String(voltip_mobile_lib::share::SHARE_UNAVAILABLE.into())));
        assert!(invoke(webview, "phone_share_text", json!({ "text": " " })).unwrap_err().as_str().unwrap().starts_with("share: 文字为空"));
        // `idle`, not `disabled`, since the phone looks for updates itself (user request 2026-10-02,
        // docs/dictation.md §20.9).
        assert_eq!(wait_state(webview, |_| true).update, voltip_core::ui::UpdateStatus::Idle);
        // No local models on a phone: the library verbs refuse and the state carries an empty list.
        for cmd in ["model_download", "model_cancel", "model_remove", "model_import", "model_folder_open", "model_terms_accept"] {
            assert_eq!(invoke(webview, cmd, json!({ "id": "sense-voice-small" })), Err(Value::String(MODELS_UNAVAILABLE.into())), "{cmd}");
        }
        assert_eq!(
            invoke(webview, "model_link_open", json!({ "id": "sense-voice-small", "file": "tokens.txt", "source": 0 })),
            Err(Value::String(MODELS_UNAVAILABLE.into()))
        );
        assert_eq!(invoke(webview, "model_terms_open", json!({ "id": "medasr", "link": "terms" })), Err(Value::String(MODELS_UNAVAILABLE.into())));
        // …and there is no library folder to move (docs/dictation.md §10.9).
        assert_eq!(invoke(webview, "models_location_choose", json!({ "title": "x" })), Err(Value::String(MODELS_UNAVAILABLE.into())));
        for cmd in ["models_location_reset", "models_location_cancel"] {
            assert_eq!(invoke(webview, cmd, json!({})), Err(Value::String(MODELS_UNAVAILABLE.into())), "{cmd}");
        }
        assert!(wait_state(webview, |_| true).models.is_empty());
        assert!(!wait_state(webview, |_| true).models_location.available);
        // The phone's own dictionary, rules and scenes (user decision 2026-10-01: the phone has every
        // setting but the local models; every one of these was refused before).
        assert_eq!(invoke(webview, "dictionary_add", json!({ "entry": { "term": "Voltip", "heard_as": ["沃尔提普"] }, "historyId": null })), Ok(Value::Null));
        let term = wait_state(webview, |s| s.dictionary.len() == 1).dictionary[0].id.to_string();
        assert_eq!(invoke(webview, "rules_add", json!({ "rule": { "name": "句号", "pattern": "。。", "replacement": "。" } })), Ok(Value::Null));
        wait_state(webview, |s| s.rules.len() == 1);
        let preview = invoke(webview, "vocabulary_preview", json!({ "text": "沃尔提普。。", "draft": null })).unwrap();
        assert_eq!(preview["output"], "Voltip。");
        assert!(invoke(webview, "rules_export", json!({})).unwrap().as_str().is_some_and(|t| t.contains("句号")));
        // docs/dictation.md §16.9: the correction sheet's effect line reads the takes the phone
        // recognised itself (none here), with the desktop's checks.
        let draft = json!({ "kind": "dictionary", "entry": { "term": "Voltip", "heard_as": ["维他命"] } });
        assert_eq!(
            invoke(webview, "vocabulary_backtest", json!({ "draft": draft, "historyId": null })),
            Ok(json!({ "scanned": 0, "matched": 0, "kept": 0, "examples": [] }))
        );
        assert!(invoke(webview, "vocabulary_backtest", json!({ "draft": draft, "limit": 2001 })).unwrap_err().as_str().unwrap().contains("limit"));
        assert_eq!(invoke(webview, "dictionary_remove", json!({ "id": term })), Ok(Value::Null));
        wait_state(webview, |s| s.dictionary.is_empty());
        // Scenes: the built-in ones without applications, the phone's own without one either, and
        // the one its takes run with (`pinned_scene`, the talk card's choice).
        let st = wait_state(webview, |s| !s.scenes.is_empty());
        assert!(st.scenes.iter().all(|s| s.builtin.is_some() && s.matching.apps.is_empty()), "{:?}", st.scenes);
        let builtins = invoke(webview, "scenes_builtin", json!({})).unwrap();
        assert_eq!(builtins.as_array().map(Vec::len), Some(st.scenes.len()));
        assert_eq!(invoke(webview, "scenes_add", json!({ "scene": { "name": "会议", "match": { "apps": [] } } })), Ok(Value::Null));
        let meeting = wait_state(webview, |s| s.scenes.iter().any(|x| x.name == "会议")).scenes.into_iter().find(|x| x.name == "会议").unwrap();
        assert!(meeting.matching.apps.is_empty());
        assert_eq!(invoke(webview, "settings_set_pinned_scene", json!({ "id": meeting.id.to_string() })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.pinned_scene == Some(meeting.id));
        assert!(invoke(webview, "settings_set_pinned_scene", json!({ "id": "nope" })).unwrap_err().as_str().unwrap().contains("UUID"));
        assert_eq!(invoke(webview, "settings_set_pinned_scene", json!({ "id": null })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.pinned_scene.is_none());
        assert_eq!(invoke(webview, "recent_apps", json!({})), Ok(json!([])), "a phone names no application");
        assert_eq!(invoke(webview, "settings_set_context_sharing", json!({ "appName": true, "windowTitle": false })), Ok(Value::Null));
        // The phone cleans up what it recognises itself, with its own presets (user decision
        // 2026-10-01: the phone has every setting but the local models; they were refused before).
        let builtin = invoke(webview, "presets_builtin", json!({})).unwrap();
        assert!(builtin.as_array().is_some_and(|list| !list.is_empty() && list.iter().all(|p| p["prompt"].as_str().is_some_and(|t| !t.is_empty()))));
        assert_eq!(invoke(webview, "presets_add", json!({ "preset": { "name": "周报", "prompt": "整理成周报" } })), Ok(Value::Null));
        let added = wait_state(webview, |s| s.presets.len() == 1).presets[0].id.to_string();
        assert_eq!(invoke(webview, "presets_update", json!({ "id": added, "preset": { "name": "日报", "prompt": "整理成日报" } })), Ok(Value::Null));
        wait_state(webview, |s| s.presets.first().is_some_and(|p| p.name == "日报"));
        assert_eq!(invoke(webview, "presets_try", json!({ "id": 7, "preset": null, "prompt": "整理成日报", "text": "你好" })), Ok(Value::Null));
        wait_event(rx, "preset_try", |e| e["type"] == "preset_try" && e["id"] == 7);
        assert_eq!(invoke(webview, "presets_remove", json!({ "id": added })), Ok(Value::Null));
        wait_state(webview, |s| s.presets.is_empty());
        assert_eq!(invoke(webview, "settings_set_locale", json!({ "locale": "en" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.locale == voltip_core::Locale::En);
        assert!(invoke(webview, "settings_set_locale", json!({ "locale": "fr" })).is_err());
        assert_eq!(invoke(webview, "settings_set_auto_update", json!({ "enabled": true })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.auto_update);
        assert_eq!(invoke(webview, "provider_key_set", json!({ "provider": "groq", "kind": "llm", "value": "gsk_x" })), Ok(Value::Null));
        let groq_key =
            |s: &UiState| s.engines.providers.iter().find(|p| p.id == voltip_core::ProviderId::Groq).and_then(|p| p.llm.as_ref()).is_some_and(|l| l.key.set);
        let st = wait_state(webview, groq_key);
        assert!(!serde_json::to_string(&st).unwrap().contains("gsk_x"));
        // These ports are the fakes, without an HTTP probe: the core answers `unsupported`, it does
        // not hang (the phone's own probe: `provider_probe_lists_the_models_through_the_http_probe`).
        let controls = invoke(webview, "chat_thinking_options", json!({ "baseUrl": "https://api.deepseek.com", "model": "deepseek-flash" })).unwrap();
        assert!(controls.as_array().unwrap().contains(&json!("off")));
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "groq", "kind": "llm" })), Ok(Value::Null));
        wait_event(rx, "provider_probe", |e| e["type"] == "provider_probe" && e["reason"] == "unsupported");
        // Key pages and the repository open in the phone's browser (user decision 2026-10-01; they
        // were refused before). This desktop-hosted build has none and says so; a provider without
        // a key page is refused before any browser is asked.
        assert_eq!(invoke(webview, "provider_console_open", json!({ "provider": "groq" })), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        assert!(invoke(webview, "provider_console_open", json!({ "provider": "local" })).unwrap_err().as_str().unwrap().contains("no key page"));
        // docs/dictation.md §3.5: Model Studio's page of free quota and usage, nobody else's.
        assert_eq!(invoke(webview, "provider_console_open", json!({ "provider": "aliyun", "page": "quota" })), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        assert!(
            invoke(webview, "provider_console_open", json!({ "provider": "groq", "page": "quota" })).unwrap_err().as_str().unwrap().contains("no quota page")
        );
        assert_eq!(invoke(webview, "provider_models_refresh", json!({ "provider": "groq", "kind": "llm" })), Ok(Value::Null));
        assert_eq!(invoke(webview, "guide_open", json!({ "page": "service", "locale": "zh-CN" })), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        assert_eq!(invoke(webview, "project_link_open", json!({ "link": "source" })), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        // docs/dictation.md §40: a version is checked before any browser is asked.
        assert_eq!(invoke(webview, "release_page_open", json!({ "version": "0.4.1" })), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        assert!(invoke(webview, "release_page_open", json!({ "version": "../x" })).unwrap_err().as_str().unwrap().starts_with("release_page_open: "));
        // Feedback goes from the phone too (docs/feedback.md; user decision 2026-10-01, it was
        // refused before): what a report would carry names no host and no graphical session, and
        // a build without the endpoint refuses to send.
        let info = invoke(webview, "feedback_diagnostics", json!({ "locale": "zh-CN" })).unwrap();
        assert_eq!(info["configured"], voltip_cloud::feedback::feedback_url().is_some(), "{info}");
        assert_eq!(info["diagnostics"]["os"], std::env::consts::OS, "{info}");
        assert_eq!(info["diagnostics"]["locale"], "zh-CN", "{info}");
        assert!(info["diagnostics"].get("session").is_none(), "{info}");
        assert_eq!(info["diagnostics"]["app_version"], core_state(webview).app_version, "{info}");
        let report = json!({ "kind": "bug", "message": "x", "contact": null, "locale": "zh-CN" });
        if voltip_cloud::feedback::feedback_url().is_none() {
            assert_eq!(invoke(webview, "feedback_submit", report), Err(Value::String("not_configured".into())));
        }
        assert_eq!(invoke(webview, "feedback_attachment_remove", json!({ "id": "nope" })), Ok(Value::Null));
        assert_eq!(invoke(webview, "feedback_attachments_clear", json!({})), Ok(Value::Null));
        // docs/feedback.md 「运行日志」: no log was opened in this process.
        assert_eq!(invoke(webview, "feedback_log", json!({})), Ok(Value::Null));
        assert!(invoke(webview, "logs_open", json!({})).is_err());
        assert_eq!(invoke(webview, "page_error", json!({ "message": "TypeError: x" })), Ok(Value::Null));
        let engines = json!({ "refine_enabled": false, "inject": "clipboard_only" });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        wait_state(webview, |s| !s.engines.refine_enabled);
        wait_event(rx, "engines", |e| e["type"] == "engines" && e["refine_enabled"] == false);
        // One setting: the others stay as the core holds them (docs/frontend.md §3).
        assert_eq!(invoke(webview, "settings_patch_engines", json!({ "patch": { "language": "en" } })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.engines.language.is_some());
        assert_eq!((st.settings.engines.refine_enabled, st.settings.engines.inject), (false, voltip_core::InjectMode::ClipboardOnly));
        assert!(invoke(webview, "settings_patch_engines", json!({ "patch": { "nope": 1 } })).is_err());
        assert_eq!(invoke(webview, "history_clear", json!({})), Ok(Value::Null));
        wait_event(rx, "history", |e| e["type"] == "history");
        assert!(invoke(webview, "history_delete", json!({ "id": "nope" })).unwrap_err().as_str().unwrap().contains("UUID"));
        assert_eq!(invoke(webview, "history_star", json!({ "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "starred": true })), Ok(Value::Null));
        assert!(wait_state(webview, |_| true).history_recent.is_empty());
        // The phone's own history (§20.7): empty after the clear, read with the desktop's checks.
        assert_eq!(invoke(webview, "history_query", json!({ "limit": 50 })), Ok(json!({ "entries": [], "matching": 0, "total": 0 })));
        assert!(invoke(webview, "history_query", json!({ "limit": 0 })).is_err());
        assert_eq!(invoke(webview, "history_entry", json!({ "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" })), Ok(Value::Null));
        let stats = invoke(webview, "history_stats", json!({ "boundaries": [0, 10, 20] })).unwrap();
        assert_eq!((stats["buckets"].as_array().map(Vec::len), stats["total"]["count"].as_u64()), (Some(2), Some(0)));
        assert!(invoke(webview, "history_stats", json!({ "boundaries": [5, 5] })).is_err());
        assert_eq!(invoke(webview, "history_hits", json!({})), Ok(json!({ "dictionary": {}, "rules": {} })));
    });
}

/// docs/dictation.md §20.8: the copies of the computers' histories through the command layer:
/// nothing before a computer synced, only a key names a copy, a page is checked like the phone's
/// own; the sync switch is the computer's and the phone's core refuses it.
#[test]
fn copies_of_computers_answer_empty_and_the_switch_is_refused() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let desktop = "ab".repeat(32);
        assert_eq!(
            invoke(webview, "mirror_history_query", json!({ "desktop": desktop, "limit": 50 })),
            Ok(json!({ "entries": [], "matching": 0, "total": 0 }))
        );
        assert!(invoke(webview, "mirror_history_query", json!({ "desktop": desktop, "limit": 0 })).is_err());
        assert_eq!(invoke(webview, "mirror_history_entry", json!({ "desktop": desktop, "id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" })), Ok(Value::Null));
        assert_eq!(invoke(webview, "mirror_profile", json!({ "desktop": desktop })), Ok(Value::Null));
        assert!(invoke(webview, "mirror_profile", json!({ "desktop": "../history" })).is_err(), "only a key names a copy");
        assert_eq!(invoke(webview, "device_sync_set", json!({ "publicKey": "11".repeat(32), "on": false })), Ok(Value::Null));
        wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("只有电脑")));
        assert!(core_state(webview).mirrors.is_empty());
    });
}

/// docs/dictation.md §4.6: backups are the computer's; the phone registers the shared commands and
/// answers `unsupported`.
#[test]
fn backups_are_the_computers() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let unsupported = json!({ "kind": "failed", "code": "unsupported", "detail": "" });
        assert_eq!(invoke(webview, "backup_export", json!({ "fileName": "Voltip 备份" })), Ok(unsupported.clone()));
        assert_eq!(invoke(webview, "backup_open", json!({ "title": "导入备份" })), Ok(unsupported));
        let parts = json!({ "history": true, "dictionary": true, "rules": true, "scenes": true, "presets": true });
        let token = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
        assert_eq!(
            invoke(webview, "backup_import", json!({ "token": token, "parts": parts, "mode": "merge" })),
            Ok(json!({ "kind": "failed", "code": "unsupported" }))
        );
        assert_eq!(invoke(webview, "backup_discard", json!({ "token": token })), Ok(Value::Null));
    });
}

/// 测试连接 on the phone (user decision 2026-10-01: it configures its own providers): the phone's
/// HTTP probe lists a provider's models, with the key typed in the draft (docs/dictation.md §3.3).
/// 重新检查 (docs/dictation.md §3.5) reaches the phone's core: the command is wired, the fallback
/// settings come back resolved, an unknown service is refused at the boundary.
#[test]
fn engines_quota_reset_is_wired_on_the_phone() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let engines = json!({ "asr_fallback": { "enabled": true, "models": [{ "provider": "groq", "model": "whisper-large-v3" }] } });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.engines.asr_fallback.enabled);
        let row = &st.engines.asr_fallback.models[0];
        assert_eq!((row.provider, row.issue), (voltip_core::ProviderId::Groq, Some(voltip_core::EngineIssue::KeyMissing)));
        assert_eq!(invoke(webview, "engines_quota_reset", json!({ "kind": "llm" })), Ok(Value::Null));
        assert!(invoke(webview, "engines_quota_reset", json!({})).is_err());
    });
}

#[test]
fn provider_probe_lists_the_models_through_the_http_probe() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let rt = tokio::runtime::Runtime::new().unwrap();
    let server = rt.block_on(async {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "id": "whisper-b" }, { "id": "whisper-a" }] })))
            .mount(&server)
            .await;
        server
    });
    let base = format!("{}/v1", server.uri());
    let ports = |_: &AppHandle<MockRuntime>| DictationPorts {
        service_probe: Some(Arc::new(voltip_cloud::HttpServiceProbe::new(&voltip_net::Network::new()))),
        ..voltip_core::dictation::fakes::ports()
    };
    with_app(Settings { relay_enabled: false, ..Settings::default() }, ports, move |_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "custom", "kind": "asr", "baseUrl": base, "key": "k" })), Ok(Value::Null));
        let ev = wait_event(rx, "provider_probe", |e| e["type"] == "provider_probe" && e["result"] == "ok");
        assert_eq!(ev["models"], json!(["whisper-a", "whisper-b"]));
    });
    let seen = rt.block_on(server.received_requests()).unwrap();
    assert_eq!(seen[0].headers.get("authorization").unwrap(), "Bearer k", "the draft key is used for the request");
}

// ---------------- command list parity ----------------

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Keys of the `CommandArgs` interface in `packages/shared/src/schema.ts`.
fn typescript_command_names() -> Vec<String> {
    let src = std::fs::read_to_string(repo_root().join("packages/shared/src/schema.ts")).unwrap();
    let start = src.find("interface CommandArgs {").expect("schema.ts declares CommandArgs");
    let body = &src[start..];
    let end = body.find("\n}").expect("CommandArgs closes");
    // Only the interface's own members: a formatter may break an args object over several lines.
    let mut depth = 0_i32;
    let mut names = Vec::new();
    for line in body[..end].lines().skip(1) {
        let line = line.trim();
        if depth == 0
            && let Some((name, _)) = line.split_once(':')
            && !name.is_empty()
            && name.chars().all(|c| c.is_ascii_lowercase() || c == '_')
        {
            names.push(name.to_owned());
        }
        let opened = i32::try_from(line.matches('{').count()).unwrap_or(0);
        let closed = i32::try_from(line.matches('}').count()).unwrap_or(0);
        depth += opened - closed;
    }
    names
}

/// String literals passed to `invoke(...)` in `packages/shared/src/tauri-backend.ts`.
fn typescript_literal_invokes() -> Vec<String> {
    let src = std::fs::read_to_string(repo_root().join("packages/shared/src/tauri-backend.ts")).unwrap();
    src.match_indices("invoke(\"").map(|(i, pat)| src[i + pat.len()..].split('"').next().unwrap().to_owned()).collect()
}

/// `name` fields of `packages/shared/src/fixtures/ipc/commands.json`.
fn fixture_command_names() -> Vec<String> {
    let text = std::fs::read_to_string(repo_root().join("packages/shared/src/fixtures/ipc/commands.json")).unwrap();
    let entries: Vec<Value> = serde_json::from_str(&text).unwrap();
    entries.iter().map(|e| e["name"].as_str().unwrap().to_owned()).collect()
}

fn sorted(mut names: Vec<String>) -> Vec<String> {
    names.sort();
    names.dedup();
    names
}

/// Commands the Rust side and the fixtures already carry while their `CommandArgs` entry in
/// `packages/shared/src/schema.ts` is still to land (increment B4 shipped Rust + fixtures first).
/// Two-sided like the desktop's: a name here that `schema.ts` now declares fails too.
const PENDING_TYPESCRIPT: &[&str] = &[];

/// Commands of the shared contract (schema.ts, the fixtures) that only the desktop shell registers:
/// the local speech service, the MCP service, the recording cache, the result cards, the import of
/// audio and video files, the dictionary's learning suggestions and the automatic backups run on a
/// computer only (docs/dictation.md §4.6.1, §16.10, §23.6, §25, §26, §28, §31), so the phone offers
/// no command for them and an invoke is "not found".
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
    // The dictionary's learning suggestions and the rules' hints (docs/dictation.md §16.10).
    "dictionary_entries",
    "vocabulary_suggestions",
    "vocabulary_suggestion_accept",
    "vocabulary_suggestion_undo",
    "vocabulary_suggestion_ignore",
    "vocabulary_suggestion_unignore",
    "vocabulary_suggestions_accept",
    "vocabulary_suggestions_ignore",
    "vocabulary_suggestions_undo",
    "rules_warnings",
    // The icons of the applications in the history (docs/dictation.md §18.12): a phone's takes
    // name none.
    "app_icons",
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
    "desktop_startup",
    "settings_window_open",
    "settings_window_start",
    "settings_window_ready",
    "main_window_navigate",
    // A link of an answer (docs/dictation.md §39.3): the desktop's cards and history detail.
    "link_open",
    // The automatic backups (docs/dictation.md §4.6.1).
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

#[test]
fn command_list_matches_the_handlers_the_typescript_contract_and_the_fixtures() {
    let rust = sorted(COMMANDS.iter().map(|s| (*s).to_owned()).collect());
    assert_eq!(rust.len(), COMMANDS.len(), "COMMANDS has duplicates");
    let typescript: Vec<String> = sorted(typescript_command_names()).into_iter().filter(|n| !DESKTOP_ONLY.contains(&n.as_str())).collect();
    for name in DESKTOP_ONLY {
        assert!(!rust.contains(&(*name).to_owned()), "{name} is desktop-only, yet the phone registers it");
    }
    for name in &typescript {
        assert!(rust.contains(name), "schema.ts CommandArgs declares {name}, which Rust COMMANDS lacks");
    }
    let not_in_typescript: Vec<String> = rust.iter().filter(|n| !typescript.contains(n)).cloned().collect();
    assert_eq!(
        not_in_typescript,
        sorted(PENDING_TYPESCRIPT.iter().map(|s| (*s).to_owned()).collect()),
        "schema.ts CommandArgs keys != Rust COMMANDS (beyond the declared PENDING_TYPESCRIPT set)"
    );
    // The desktop's own queries (the result card's, docs/dictation.md §28; `imports_state` and
    // `import_pick`, §31; the learning suggestions' and `rules_warnings`, §16.10; the automatic
    // backups' folder queries, §4.6.1; the applications' icons, §18.12) are "not found" here; the
    // desktop's test checks them.
    for name in typescript_literal_invokes().into_iter().filter(|n| !DESKTOP_ONLY.contains(&n.as_str())) {
        assert!(rust.contains(&name), "tauri-backend.ts invokes unknown command {name}");
    }
    // Queries and streams (`QUERY_COMMANDS` in schema.ts) are not `UiCommand`s and have no fixture entry.
    let mut fixture: Vec<String> = fixture_command_names().into_iter().filter(|n| !DESKTOP_ONLY.contains(&n.as_str())).collect();
    fixture.extend(
        [
            "core_state",
            "audio_devices",
            "audio_outputs",
            "history_export",
            "backup_export",
            "backup_open",
            "backup_import",
            "backup_discard",
            "audio_meter_start",
            "audio_meter_stop",
            "overlay_state",
            "update_status",
            "rules_export",
            "vocabulary_preview",
            "vocabulary_backtest",
            "recent_apps",
            "history_query",
            "history_entry",
            "history_edits",
            "history_edit",
            "dictionary_manage",
            "history_stats",
            "history_hits",
            "mirror_history_query",
            "mirror_history_entry",
            "mirror_profile",
            "permissions_status",
            "permissions_request",
            "inject_preflight",
            "paste_text",
            "chat_thinking_options",
            "provider_console_open",
            "project_link_open",
            "release_page_open",
            "guide_open",
            "model_folder_open",
            "model_link_open",
            "model_terms_open",
            "models_location_choose",
            "feedback_diagnostics",
            "feedback_log",
            "feedback_submit",
            "feedback_attachment_add",
            "feedback_attachment_remove",
            "feedback_attachments_clear",
            "logs_open",
            "page_error",
            "phone_clipboard_read",
            "presets_builtin",
            "scenes_builtin",
        ]
        .map(String::from),
    );
    assert_eq!(sorted(fixture), rust, "fixtures/ipc/commands.json != Rust COMMANDS (minus the query commands)");

    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        for cmd in COMMANDS {
            // Empty args: either Ok or an argument error, never "not found".
            if let Err(e) = invoke(webview, cmd, json!({})) {
                assert!(!e.as_str().unwrap_or_default().contains(NOT_FOUND), "{cmd} is listed but not registered: {e}");
            }
        }
        let err = invoke(webview, "core_state_v2", json!({})).unwrap_err();
        assert!(err.as_str().unwrap().contains(NOT_FOUND));
        for cmd in DESKTOP_ONLY {
            let err = invoke(webview, cmd, json!({ "enabled": true, "port": 47840, "preset": null, "scene": null })).unwrap_err();
            assert!(err.as_str().unwrap().contains(NOT_FOUND), "{cmd}: {err}");
        }
    });
}

#[test]
fn production_wiring_helpers_are_well_formed() {
    assert!(!secret_store().backend_name().is_empty());
    assert!(KEYSTORE_SERVICE.starts_with("dev.voltip."));
    assert_eq!(platform_label(), "Voltip", "desktop host build of the mobile shell");
    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    let dir = data_dir(app.handle());
    assert!(dir.is_absolute(), "{dir:?}");
    let config = production_config(app.handle());
    assert_eq!(config.data_dir, dir);
    assert_eq!(config.default_device_name, "Voltip 手机");
}

/// docs/dictation.md §20.9 (user request 2026-10-02): an install from outside Google Play asks
/// GitHub for the latest release. A newer one is `available`, and the install opens its APK in the
/// browser (a desktop-hosted build has none: the command gets as far as the opener). Turning
/// `Settings.auto_update` on checks at once; the same version is `up_to_date`, after which there
/// is nothing to install; a refused query is `failed`, saying why.
#[test]
fn updates_outside_play_come_from_github_releases() {
    use wiremock::matchers::{header_exists, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let rt = tokio::runtime::Runtime::new().unwrap();
    let server = rt.block_on(async {
        let server = MockServer::start().await;
        let release = |tag: &str, apk: &str| {
            json!({
                "tag_name": tag,
                "body": "## 0.2.0\n\n* 修复",
                "published_at": "2026-10-03T08:00:00Z",
                "assets": [
                    { "name": apk.replace(".apk", ".aab"), "browser_download_url": format!("{}/download/{}", server.uri(), apk.replace(".apk", ".aab")) },
                    { "name": apk, "browser_download_url": format!("{}/download/{apk}", server.uri()) },
                ],
            })
        };
        let latest = || Mock::given(method("GET")).and(path("/repos/sunerpy/voltip/releases/latest")).and(header_exists("user-agent"));
        // One answer each, in order: newer, the same version, then refused.
        latest()
            .respond_with(ResponseTemplate::new(200).set_body_json(release("v0.2.0", "Voltip_0.2.0_android_arm64.apk")))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        latest()
            .respond_with(ResponseTemplate::new(200).set_body_json(release("v0.1.0", "Voltip_0.1.0_android_arm64.apk")))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        latest().respond_with(ResponseTemplate::new(403)).mount(&server).await;
        server
    });
    let updates = direct_updates(&format!("{}/repos/sunerpy/voltip/releases/latest", server.uri()));
    with_app_updating(
        Settings { relay_enabled: false, ..Settings::default() },
        |_| voltip_core::dictation::fakes::ports(),
        updates,
        move |_, webview, rx| {
            wait_state(webview, |s| s.identity.is_some());
            assert_eq!(invoke(webview, "update_status", json!({})), Ok(json!({ "state": "idle" })));
            assert_eq!(invoke(webview, "update_check", json!({})), Ok(Value::Null));
            let available = wait_event(rx, "update available", |e| e["type"] == "update" && e["state"] == "available");
            assert_eq!((available["version"].as_str(), available["current"].as_str()), (Some("0.2.0"), Some("0.1.0")), "{available}");
            assert_eq!(available["notes"], "## 0.2.0\n\n* 修复");
            assert_eq!(available["date"], "2026-10-03T08:00:00Z");
            assert_eq!(invoke(webview, "update_status", json!({})).unwrap()["state"], "available");
            assert!(matches!(core_state(webview).update, voltip_core::ui::UpdateStatus::Available { .. }));
            // The APK of 0.2.0 goes to the browser.
            assert_eq!(invoke(webview, "update_install", json!({})), Err(Value::String(BROWSER_UNAVAILABLE.into())));
            // 自动检查更新 turned on: a check at once, which finds nothing newer.
            assert_eq!(invoke(webview, "settings_set_auto_update", json!({ "enabled": true })), Ok(Value::Null));
            let current = wait_event(rx, "update up_to_date", |e| e["type"] == "update" && e["state"] == "up_to_date");
            assert_eq!(current["version"], "0.1.0");
            assert_eq!(invoke(webview, "update_install", json!({})), Err(Value::String(NOTHING_TO_INSTALL.into())));
            assert_eq!(invoke(webview, "update_check", json!({})), Ok(Value::Null));
            let failed = wait_event(rx, "update failed", |e| e["type"] == "update" && e["state"] == "failed");
            assert!(failed["message"].as_str().is_some_and(|m| m.contains("每小时的查询次数有限")), "{failed}");
            assert_eq!(rt.block_on(server.received_requests()).unwrap().len(), 3);
        },
    );
}

/// docs/dictation.md §20.9: Google Play updates what it installed. The status is `store` from the
/// first frame, a check asks nobody (and `Settings.auto_update` starts none), and the install
/// opens the Play listing in the browser.
#[test]
fn an_install_from_play_is_updated_by_play_and_points_to_its_listing() {
    let updates = UpdateConfig { source: Some(InstallSource::Store), ..direct_updates("http://127.0.0.1:9/releases/latest") };
    let settings = Settings { relay_enabled: false, auto_update: true, ..Settings::default() };
    with_app_updating(
        settings,
        |_| voltip_core::dictation::fakes::ports(),
        updates,
        |_, webview, _| {
            let store = json!({ "state": "store", "version": "0.1.0" });
            assert_eq!(invoke(webview, "update_status", json!({})), Ok(store.clone()));
            assert_eq!(wait_state(webview, |s| s.identity.is_some()).update, voltip_core::ui::UpdateStatus::Store { version: "0.1.0".into() });
            assert_eq!(invoke(webview, "update_check", json!({})), Ok(Value::Null));
            assert_eq!(invoke(webview, "update_status", json!({})), Ok(store));
            assert_eq!(invoke(webview, "update_install", json!({})), Err(Value::String(BROWSER_UNAVAILABLE.into())));
        },
    );
}

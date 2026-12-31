#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Command-layer tests on Tauri's mock runtime: the real `#[tauri::command]`s, the real setup
//! hook and the real event forwarding, without a window, a webview process or a keychain.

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
use voltip_core::dictation::fakes::fake_engines;
use voltip_core::dictation::{DictationPorts, fakes};
use voltip_core::import::{ImportState, ImportsView};
use voltip_core::ui::{UI_EVENT_NAME, UiState, UpdateStatus};
use voltip_core::{
    Activation, ContextSharing, CoreConfig, DictationPhase, EdgeSource, FailureCode, ForegroundApp, InjectMode, LiveSource, Locale, ModelInstallState,
    SecretSource, Settings, SettingsStore, TakeKind, ThemeId,
};
use voltip_desktop_lib::app_names::AppNames;
use voltip_desktop_lib::dictation::ShellPorts;
use voltip_desktop_lib::keychain_notice::{self, KeychainUnavailable, MainWindow};
use voltip_desktop_lib::update::{NOT_CONFIGURED, UpdateSlot};
use voltip_desktop_lib::{
    COMMANDS, DEV_SECRET_STORE_ENV, KEYCHAIN_SERVICE, MAIN_WINDOW, ShellOptions, build_app, data_dir, dev_memory_store_requested, secret_store, web_link,
};
use voltip_identity::{IdentityError, MemorySecretStore, SecretStore};
use voltip_pairing::PairingState;
use voltip_platform::HostOs;
use voltip_platform::keychain::KeychainNotice;
use voltip_platform::tray::TrayLocale;
use voltip_tauri_bridge::Bridge;
use zeroize::Zeroizing;

/// Per-step wait. 15 s was enough for a plain `cargo test`, but under `cargo llvm-cov` with all 17
/// tests booting a core each in parallel the first `state` event once took longer (make verify,
/// 2026-09-25); the assertions are unchanged, only the patience is.
const STEP_TIMEOUT: Duration = Duration::from_secs(45);
const POLL: Duration = Duration::from_millis(20);
const DEVICE_NAME: &str = "Desk Test";
const NOT_FOUND: &str = "not found";

/// Offline core: relay disabled, recognition on the fakes' custom endpoint (a test build has no
/// built-in service).
fn offline_config(dir: &Path) -> CoreConfig {
    core_config(dir, None)
}

/// [`offline_config`], on the relay `relay_url` when there is one.
fn core_config(dir: &Path, relay_url: Option<&str>) -> CoreConfig {
    let settings = Settings { relay_enabled: relay_url.is_some(), relay_url: relay_url.map(str::to_owned), engines: fake_engines(), ..Settings::default() };
    SettingsStore::new(dir).save(&settings).unwrap();
    let mut cfg = CoreConfig::new(dir.to_path_buf());
    cfg.default_device_name = DEVICE_NAME.into();
    // As in the shell's own configuration (docs/dictation.md §4.6.1, §20.8, §31).
    cfg.sync_role = voltip_core::sync::SyncRole::Computer;
    cfg.media_decoder = Some(Arc::new(voltip_media::Decoder));
    cfg.auto_backup = true;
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

/// Build the app on the mock runtime, run its event loop on this thread (which is where Tauri
/// executes the `setup` hook) and drive it from `body` on a helper thread.
fn with_running_app(body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static) {
    with_running_app_on(fakes::ports(), body);
}

/// [`with_running_app`] on explicit dictation ports (a probe, a refiner).
fn with_running_app_on(
    ports: DictationPorts,
    body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static,
) {
    run_app(None, ports, |_| {}, body);
}

/// [`with_running_app`] on a relay of the test's own, connected before `body` runs.
fn with_running_app_on_a_relay(body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static) {
    let relay = TestRelay::start();
    run_app(
        Some(&relay.url),
        fakes::ports(),
        |_| {},
        |handle, webview, rx| {
            wait_state(webview, |s| s.identity.is_some() && s.relay.state.is_connected());
            body(handle, webview, rx);
        },
    );
}

fn run_app(
    relay_url: Option<&str>,
    ports: DictationPorts,
    configure: impl FnOnce(&mut CoreConfig),
    body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static,
) {
    run_shell(relay_url, ShellPorts::headless(ports), configure, body);
}

/// [`run_app`] on the shell's own ports: a level-meter hub of the test's choosing.
fn run_shell(
    relay_url: Option<&str>,
    ports: ShellPorts,
    configure: impl FnOnce(&mut CoreConfig),
    body: impl FnOnce(&AppHandle<MockRuntime>, &WebviewWindow<MockRuntime>, &mpsc::Receiver<String>) + Send + 'static,
) {
    let dir = tempfile::tempdir().unwrap();
    let mut config = core_config(dir.path(), relay_url);
    configure(&mut config);
    let app = build_app(mock_builder(), config, Arc::new(MemorySecretStore::new()), ShellOptions::HEADLESS, ports).build(mock_context(noop_assets())).unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let (tx, rx) = mpsc::channel::<String>();
    app.listen_any(UI_EVENT_NAME, move |ev| {
        let _ = tx.send(ev.payload().to_owned());
    });
    let handle = app.handle().clone();
    let driver = std::thread::spawn(move || {
        let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| {
            wait_for(|| handle.try_state::<Bridge>().map(|_| ()));
            body(&handle, &webview, &rx);
        }));
        // Closing every window ends the mock event loop, so `app.run` below returns: a test that
        // opened another one (the settings window) and failed before closing it must not hang.
        for (label, window) in handle.webview_windows() {
            if label != webview.label() {
                let _ = window.close();
            }
        }
        webview.close().unwrap();
        outcome
    });
    app.run(|_, _| {});
    if let Err(panic) = driver.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}

/// A system keychain that cannot be opened: every call answers `StoreUnavailable` with `reason`.
struct UnavailableStore(&'static str);

impl SecretStore for UnavailableStore {
    fn get(&self, _entry: &str) -> Result<Option<Zeroizing<Vec<u8>>>, IdentityError> {
        Err(IdentityError::StoreUnavailable(self.0.into()))
    }
    fn set(&self, _entry: &str, _value: &[u8]) -> Result<(), IdentityError> {
        Err(IdentityError::StoreUnavailable(self.0.into()))
    }
    fn delete(&self, _entry: &str) -> Result<(), IdentityError> {
        Err(IdentityError::StoreUnavailable(self.0.into()))
    }
    fn backend_name(&self) -> &'static str {
        "secret-service"
    }
}

/// Regression (AppImage/appimage.github.io#10813, 2026-10-29): on a Linux session without the
/// Secret Service the core cannot read or create the device identity, the setup hook returned the
/// error and Tauri panicked (exit code 101, no window). Now the start shows the keychain notice
/// (docs/dictation.md §34) for this host in the system language, the code it quits with is not 0,
/// the core is not started, and nothing panics. The reasons are what `keyring` reports on Linux:
/// no Secret Service on the session bus, a dismissed unlock prompt, an item still locked.
#[test]
fn regression_an_unavailable_keychain_shows_the_notice_instead_of_panicking() {
    for reason in [
        "No default store has been set, so cannot search or create entries",
        "Couldn't access platform storage: SS error: prompt dismissed",
        "Couldn't access platform storage: SS Error: object locked",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let app = build_app(
            mock_builder(),
            offline_config(dir.path()),
            Arc::new(UnavailableStore(reason)),
            ShellOptions::HEADLESS,
            ShellPorts::headless(fakes::ports()),
        )
        .build(mock_context(noop_assets()))
        .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let handle = app.handle().clone();
        let driver = std::thread::spawn(move || {
            let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| {
                let shown = wait_for(|| handle.try_state::<KeychainUnavailable>().map(|state| *state.inner()));
                assert_eq!(shown.notice, KeychainNotice::new(HostOs::current(), voltip_desktop_lib::platform::system_locale()), "{reason}");
                assert_ne!(shown.exit_code, 0, "{reason}");
                assert!(handle.try_state::<Bridge>().is_none(), "{reason}: the core did not start");
            }));
            webview.close().unwrap();
            outcome
        });
        // Before the fix this panicked: "Failed to setup app: secret store unavailable: …".
        app.run(|_, _| {});
        if let Err(panic) = driver.join().unwrap() {
            std::panic::resume_unwind(panic);
        }
    }
}

/// Regression (goal gate 2026-11-04, macOS): Linux and Windows create the main window invisible,
/// but `tauri.macos.conf.json` replaces the window list without `"visible": false`, so on a Mac the
/// main window is up before the setup hook runs. The notice path only kept it from being shown
/// again, and an empty main window stayed behind the notice. Showing the notice now hides it.
/// Tauri's mock runtime does not model visibility (`is_visible` always answers true), so the test
/// reads what the notice path reports it did with the window; on a real Mac the user's checklist
/// looks at the screen (docs/dictation.md §34).
#[test]
fn regression_the_main_window_does_not_stay_behind_the_keychain_notice() {
    let blocked = KeychainUnavailable { notice: KeychainNotice::new(HostOs::current(), TrayLocale::En), exit_code: keychain_notice::EXIT_CODE };
    {
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        // As on a Mac: the window is created visible, before the setup hook.
        tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW, Default::default()).visible(true).build().unwrap();
        assert_eq!(keychain_notice::show(app.handle(), blocked, false), MainWindow::Hidden);
        assert_eq!(app.try_state::<KeychainUnavailable>().map(|state| *state.inner()), Some(blocked));
    }
    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    assert_eq!(keychain_notice::show(app.handle(), blocked, false), MainWindow::Missing, "no main window, nothing to hide");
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

/// docs/dictation.md §15.1: the desktop shell asks the core for the setup guide of a new install, so
/// a start on a directory nobody used says so with the first state, and the command the page sends
/// when the guide is left clears it, on the disk too. Someone who used the app before never sees it.
#[test]
fn a_new_install_opens_the_setup_guide_until_the_page_says_it_was_left() {
    let fresh = |config: &mut CoreConfig| std::fs::remove_file(config.data_dir.join(voltip_core::SETTINGS_FILE_NAME)).unwrap();
    run_app(None, fakes::ports(), fresh, |_, webview, rx| {
        let state = wait_event(rx, "state", |e| e["type"] == "state");
        assert_eq!(state["settings"]["setup_guide_pending"], true);
        assert!(wait_state(webview, |s| s.identity.is_some()).settings.setup_guide_pending);
        assert_eq!(invoke(webview, "setup_guide_close", json!({})), Ok(Value::Null));
        let settings = wait_event(rx, "settings", |e| e["type"] == "settings");
        assert_eq!(settings.get("setup_guide_pending"), None);
        assert!(!wait_state(webview, |s| !s.settings.setup_guide_pending).settings.setup_guide_pending);
    });
    with_running_app(|_, webview, _| {
        assert!(!wait_state(webview, |s| s.identity.is_some()).settings.setup_guide_pending);
    });
}

#[test]
fn pairing_start_leaves_idle_and_cancel_reset_returns_to_it() {
    with_running_app_on_a_relay(|_, webview, rx| {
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
    });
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

/// docs/pairing.md 「常开配对」: the switch persists, a session opens on its own (on the LAN host
/// here, there is no relay), and switching it off closes the waiting one.
#[test]
fn always_on_pairing_opens_a_session_and_closes_it_when_off() {
    with_running_app_on_a_relay(|_, webview, rx| {
        assert!(invoke(webview, "settings_set_pairing_always_on", json!({})).is_err(), "enabled is required");
        assert_eq!(invoke(webview, "settings_set_pairing_always_on", json!({ "enabled": true })), Ok(Value::Null));
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["pairing_always_on"] == true);
        let waiting = wait_state(webview, |s| s.pairing.state == PairingState::WaitingForPeer);
        assert!(waiting.settings.pairing_always_on && waiting.pairing.code.is_some());
        assert_eq!(invoke(webview, "settings_set_pairing_always_on", json!({ "enabled": false })), Ok(Value::Null));
        wait_state(webview, |s| s.pairing.state == PairingState::Idle && !s.settings.pairing_always_on);
    });
}

/// docs/pairing.md 「重连」: `relay_reconnect` reaches the core, which asks the relay link to check
/// its socket (with the relay off there is none, and nothing goes wrong); the LAN commands are
/// gone (docs/pairing.md 「只走中继」).
#[test]
fn relay_reconnect_reaches_the_core_and_the_lan_commands_are_gone() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        // Without a relay there is no pairing, and the core says why.
        assert_eq!(invoke(webview, "pairing_start", json!({})), Ok(Value::Null));
        let err = wait_event(rx, "error", |e| e["type"] == "error");
        assert!(err["message"].as_str().unwrap().contains("配对需要中继"), "{err}");
        assert_eq!(invoke(webview, "relay_reconnect", json!({})), Ok(Value::Null));
        assert!(core_state(webview).identity.is_some(), "the core still answers");
        for gone in ["settings_set_lan_discovery", "pairing_join_nearby"] {
            assert!(invoke(webview, gone, json!({ "enabled": false, "fingerprint": "0000000000000000" })).is_err(), "{gone}");
        }
    });
}

/// 「需要支持完整的中英文语言切换」: the locale is one persisted setting every window reads. The
/// command takes the kebab-case wire form, the core echoes it as `settings`, an unknown locale is
/// refused before the core sees it, and the other settings are untouched.
#[test]
fn settings_set_locale_persists_and_refuses_unknown_locales() {
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.settings.locale, Locale::System, "default follows the OS");
        assert_eq!(invoke(webview, "settings_set_locale", json!({ "locale": "en" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.locale == Locale::En);
        let ev = wait_event(rx, "settings (locale)", |e| e["type"] == "settings" && e["locale"] == "en");
        assert_eq!(ev["hotkey"], voltip_core::DEFAULT_HOTKEY, "other settings survive");
        assert_eq!(invoke(webview, "settings_set_locale", json!({ "locale": "zh-cn" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.locale == Locale::ZhCn);
        for bad in [json!({ "locale": "fr" }), json!({ "locale": "zh_cn" }), json!({ "locale": "ZH-CN" }), json!({})] {
            assert!(invoke(webview, "settings_set_locale", bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(wait_state(webview, |_| true).settings.locale, Locale::ZhCn);
    });
}

/// docs/dictation.md §18.2: the probe names the applications in the interface's language, from the
/// first take on and after every change of it.
#[test]
fn applications_are_named_in_the_language_of_the_interface() {
    let names = AppNames::with(|_, hint| Some(hint.language.unwrap_or("system").to_owned()));
    let ports = ShellPorts { names: names.clone(), ..ShellPorts::headless(fakes::ports()) };
    let english = |config: &mut CoreConfig| {
        let store = SettingsStore::new(&config.data_dir);
        store.save(&Settings { locale: Locale::En, ..store.load().unwrap() }).unwrap();
    };
    run_shell(None, ports, english, move |_, webview, _| {
        let app = ForegroundApp { app_id: "winword".into(), name: "WINWORD".into(), title: None, window: None };
        let named = |want: &str| wait_for(|| (names.name(app.clone(), None, Duration::ZERO).name == want).then_some(()));
        named("en");
        assert_eq!(invoke(webview, "settings_set_locale", json!({ "locale": "zh-tw" })), Ok(Value::Null));
        named("zh-TW");
        assert_eq!(invoke(webview, "settings_set_locale", json!({ "locale": "system" })), Ok(Value::Null));
        named("system");
    });
}

/// 「加入自动更新开关…默认关闭」: the toggle is off by default, persists through the core and
/// echoes as `settings`. This test build has no update source (the mock runtime never registers
/// the plugin), so `update_status` answers `disabled`, `core_state().update` agrees from the first
/// frame, and the two update verbs return the not-configured error instead of pretending.
#[test]
fn auto_update_toggle_persists_and_the_updater_is_honest_about_being_unconfigured() {
    with_running_app(|app, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert!(!st.settings.auto_update, "opt-in");
        assert_eq!(st.update, UpdateStatus::Disabled);
        assert_eq!(invoke(webview, "update_status", json!({})), Ok(json!({ "state": "disabled" })));
        for cmd in ["update_check", "update_install"] {
            assert_eq!(invoke(webview, cmd, json!({})), Err(Value::String(NOT_CONFIGURED.into())), "{cmd}");
        }
        let slot = app.state::<Arc<UpdateSlot>>();
        assert!(!slot.enabled());
        assert_eq!(invoke(webview, "settings_set_auto_update", json!({ "enabled": true })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.auto_update);
        assert_eq!(st.settings.locale, Locale::System, "other settings survive");
        wait_event(rx, "settings (auto_update)", |e| e["type"] == "settings" && e["auto_update"] == true);
        // Turning it on without an update source changes nothing about the updater.
        assert_eq!(invoke(webview, "update_status", json!({})), Ok(json!({ "state": "disabled" })));
        assert_eq!(invoke(webview, "settings_set_auto_update", json!({ "enabled": false })), Ok(Value::Null));
        wait_state(webview, |s| !s.settings.auto_update);
        assert!(invoke(webview, "settings_set_auto_update", json!({})).is_err(), "missing argument is refused");
        assert!(invoke(webview, "settings_set_auto_update", json!({ "enabled": "yes" })).is_err());
    });
}

/// Windows report (2026-09-24): "配置绑定快捷键无效" — the recorder kept the chord in React state and
/// nothing reached the core. The IPC command must persist the normalised chord into
/// `Settings.hotkey` and echo it as a `settings` event, and a chord without a modifier or with
/// two keys must be refused with the core's error rather than silently accepted.
#[test]
fn regression_settings_set_hotkey_persists_and_validates() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(wait_state(webview, |s| s.identity.is_some()).settings.hotkey, voltip_core::DEFAULT_HOTKEY);
        assert_eq!(invoke(webview, "settings_set_hotkey", json!({ "hotkey": "control + shift + d" })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.hotkey == "Ctrl+Shift+D");
        assert_eq!(st.settings.hotkey, "Ctrl+Shift+D");
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["hotkey"] == "Ctrl+Shift+D");
        // The core validates asynchronously: a refused chord comes back as an `error` event (the
        // webview toasts it) and the saved chord stays untouched.
        for bad in ["D", "Ctrl+", "Ctrl+A+B", "Shift+Alt"] {
            assert_eq!(invoke(webview, "settings_set_hotkey", json!({ "hotkey": bad })), Ok(Value::Null), "{bad}");
            let ev = wait_event(rx, "error", |e| e["type"] == "error");
            assert!(ev["message"].as_str().is_some_and(|m| !m.is_empty()), "{bad}: {ev}");
            assert_eq!(wait_state(webview, |_| true).settings.hotkey, "Ctrl+Shift+D", "{bad}");
        }
    });
}

/// The voice-edit hotkey (docs/dictation.md §19) through the command layer: the default is
/// `Ctrl+Alt+E`, a chord is canonicalised, persisted and echoed as `settings`, a chord without a
/// modifier or the dictation chord comes back as an `error` event and changes nothing, `null`
/// switches it off (and the file keeps the `null`), and a non-string is refused at the IPC layer.
#[test]
fn settings_set_edit_hotkey_persists_validates_and_switches_off() {
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.settings.edit_hotkey.as_deref(), Some(voltip_core::DEFAULT_EDIT_HOTKEY));
        assert_eq!(voltip_core::DEFAULT_EDIT_HOTKEY, "Ctrl+Alt+E");
        assert_eq!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": "control + alt + shift + e" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.edit_hotkey.as_deref() == Some("Ctrl+Alt+Shift+E"));
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["edit_hotkey"] == "Ctrl+Alt+Shift+E");
        for (bad, needle) in [("E", "至少需要一个修饰键"), ("Ctrl+Alt+Space", "已用作听写快捷键")] {
            assert_eq!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": bad })), Ok(Value::Null), "{bad}");
            let ev = wait_event(rx, "error", |e| e["type"] == "error");
            assert!(ev["message"].as_str().is_some_and(|m| m.contains(needle)), "{bad}: {ev}");
            assert_eq!(wait_state(webview, |_| true).settings.edit_hotkey.as_deref(), Some("Ctrl+Alt+Shift+E"), "{bad}");
        }
        // The dictation hotkey may not take the edit chord either.
        assert_eq!(invoke(webview, "settings_set_hotkey", json!({ "hotkey": "Ctrl+Shift+Alt+E" })), Ok(Value::Null));
        let ev = wait_event(rx, "error (dictation = edit)", |e| e["type"] == "error");
        assert!(ev["message"].as_str().is_some_and(|m| m.contains("已用作「语音编辑」的快捷键")), "{ev}");
        assert_eq!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": null })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.edit_hotkey.is_none());
        assert_eq!(st.settings.hotkey, voltip_core::DEFAULT_HOTKEY, "the refused dictation change did not land");
        wait_event(rx, "settings (off)", |e| e["type"] == "settings" && e["edit_hotkey"].is_null());
        assert!(invoke(webview, "settings_set_edit_hotkey", json!({ "hotkey": 5 })).is_err());
    });
}

/// The lone-key trigger (docs/dictation.md §13.1) through the command layer: off by default, a
/// key persists under its wire name and comes back as `settings`, `null` switches it off, an
/// unknown key is refused at the IPC layer. `hotkey_edge` takes the `chorded` flag: a chorded
/// edge after a press ends that press's take, and the interface is idle again at once.
#[test]
fn settings_set_solo_key_persists_and_a_chorded_edge_cancels_its_take() {
    // However late a busy machine sends the edge.
    let at_once = |cfg: &mut CoreConfig| cfg.lone_key_times.shortcut = Duration::from_secs(600);
    run_app(None, fakes::ports(), at_once, |_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.settings.solo_key, None);
        assert_eq!(invoke(webview, "settings_set_solo_key", json!({ "key": "right_ctrl" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.solo_key == Some(voltip_core::SoloKey::RightCtrl));
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["solo_key"] == "right_ctrl");
        assert!(invoke(webview, "settings_set_solo_key", json!({ "key": "caps_lock" })).is_err());
        assert_eq!(invoke(webview, "settings_set_solo_key", json!({ "key": null })), Ok(Value::Null));
        wait_event(rx, "settings (off)", |e| e["type"] == "settings" && e["solo_key"].is_null());

        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "source": "hotkey" })), Ok(Value::Null));
        wait_event(rx, "listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": false, "source": "hotkey", "chorded": true })), Ok(Value::Null));
        wait_event(rx, "idle", |e| {
            assert_ne!(e["phase"]["phase"], "cancelled", "nobody asked for a take");
            e["type"] == "dictation" && e["phase"]["phase"] == "idle"
        });
    });
}

/// docs/dictation.md §29: a hold-to-talk take whose key-up never arrived (the hook was gone at
/// the release, the window system kept it) ends once the key reads as up: the shell sends the
/// release itself, and not while the key is still held.
#[test]
fn regression_a_missed_release_stops_a_hold_take() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use voltip_desktop_lib::held::{KeyReader, Source};
    use voltip_hooks::HeldKey;

    with_running_app(|app, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.settings.activation, Activation::Hold);
        let registry = app.state::<Arc<voltip_desktop_lib::hotkey::HotkeyRegistry>>();
        let down = Arc::new(AtomicBool::new(true));
        let reads = Arc::new(AtomicUsize::new(0));
        let (keyboard, counter) = (down.clone(), reads.clone());
        registry.set_key_reader(KeyReader::new(move |key| {
            assert_eq!(key, &HeldKey::Solo(voltip_core::SoloKey::RightCtrl));
            counter.fetch_add(1, Ordering::SeqCst);
            Some(keyboard.load(Ordering::SeqCst))
        }));
        // The lone key went down: the shell remembers the press, the core starts the take.
        registry.held_pressed(Source::Solo, HeldKey::Solo(voltip_core::SoloKey::RightCtrl), TakeKind::Dictation);
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "source": "hotkey" })), Ok(Value::Null));
        wait_event(rx, "listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        // Held: readings come and the take listens on.
        let before = reads.load(Ordering::SeqCst);
        wait_for(|| (reads.load(Ordering::SeqCst) >= before + 4).then_some(()));
        assert!(matches!(core_state(webview).dictation.phase, DictationPhase::Listening { .. }), "a held key ends nothing");
        // Up, and its release never comes: two readings later the take stops.
        down.store(false, Ordering::SeqCst);
        wait_event(rx, "processing", |e| e["type"] == "dictation" && e["phase"]["phase"] == "processing");
        wait_for(|| registry.held_is_empty().then_some(()));
    });
}

/// Regression (0.3.0 on macOS 27, 2026-11-10): the key-state query read Right Option, held as the
/// lone key, as up, so the shell sent the release itself two readings after the press: every
/// take stopped 504 ms after the press and went on to recognition and clean-up. A key the query
/// never finds down keeps its take until the hook's own release.
#[test]
fn regression_a_key_that_never_reads_as_down_does_not_stop_a_hold_take() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use voltip_desktop_lib::held::{KeyReader, Source};
    use voltip_hooks::HeldKey;

    with_running_app(|app, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.settings.activation, Activation::Hold);
        let registry = app.state::<Arc<voltip_desktop_lib::hotkey::HotkeyRegistry>>();
        let reads = Arc::new(AtomicUsize::new(0));
        let counter = reads.clone();
        let key = HeldKey::Solo(voltip_core::SoloKey::RightAlt);
        let expected = key.clone();
        registry.set_key_reader(KeyReader::new(move |read| {
            assert_eq!(read, &expected);
            counter.fetch_add(1, Ordering::SeqCst);
            Some(false)
        }));
        registry.held_pressed(Source::Solo, key, TakeKind::Dictation);
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "source": "hotkey" })), Ok(Value::Null));
        wait_event(rx, "listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        // Readings that say up come, and the take listens on (the probe stops waiting as soon as
        // the take leaves listening, so a stopped take fails here at once).
        let before = reads.load(Ordering::SeqCst);
        let phase = wait_for(|| {
            let phase = core_state(webview).dictation.phase;
            (reads.load(Ordering::SeqCst) >= before + 4 || !matches!(phase, DictationPhase::Listening { .. })).then_some(phase)
        });
        assert!(matches!(phase, DictationPhase::Listening { .. }), "the key never read as down, yet its take stopped: {phase:?}");
        assert!(!registry.held_is_empty(), "the press waits for the hook's release");
        // The hook's release ends it.
        registry.held_released(Source::Solo);
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": false, "source": "hotkey" })), Ok(Value::Null));
        wait_event(rx, "processing", |e| e["type"] == "dictation" && e["phase"]["phase"] == "processing");
    });
}

/// Review of 2026-12-03: 设置 in a window of its own (docs/frontend.md §4) closes without its page
/// running its clean-up, so a window closed while it recorded a chord never ended the recording:
/// every global hotkey stayed unregistered until Voltip restarted. When the window that suspended
/// the hotkeys goes, they come back; another window going changes nothing.
#[test]
fn regression_a_window_closed_while_recording_a_chord_gives_the_hotkeys_back() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let registry = app.state::<Arc<voltip_desktop_lib::hotkey::HotkeyRegistry>>();
        assert_eq!(invoke(webview, "hotkey_capture", json!({ "active": true })), Ok(Value::Null));
        assert!(registry.capturing());
        voltip_desktop_lib::window_gone(app, "settings");
        assert!(registry.capturing(), "another window went: the recording goes on");
        voltip_desktop_lib::window_gone(app, webview.label());
        assert!(!registry.capturing(), "the window that recorded is gone, and the hotkeys stayed suspended");
        // A recording that ended by itself is not ended again.
        assert_eq!(invoke(webview, "hotkey_capture", json!({ "active": true })), Ok(Value::Null));
        assert_eq!(invoke(webview, "hotkey_capture", json!({ "active": false })), Ok(Value::Null));
        voltip_desktop_lib::window_gone(app, webview.label());
        assert!(!registry.capturing());
    });
}

/// Review of 2026-12-03 (of 5bc7848a): the clean-up above was reached only by calling
/// `window_gone` itself, so a shell that never ran it when a window is destroyed, or that started a
/// page's level meter without naming its window, still passed. The mock runtime sends no
/// `Destroyed` (its windows keep no listeners), so the test hands the shell's window-event hook
/// the event a real runtime sends when a window goes. A second window starts a level meter, on a
/// hub that opens a fake device, and records a chord; once it is destroyed its meter is gone and
/// the hotkeys are back, and the main window's meter goes on.
#[test]
fn regression_a_destroyed_window_takes_its_level_meter_and_its_chord_recording_along() {
    let hub = Arc::new(voltip_desktop_lib::audio::AudioHub::with_opener(Box::new(|_, sink| {
        let backend = voltip_audio::FakeBackend::new();
        voltip_audio::Meter::start_with(&backend, voltip_audio::MeterConfig::default(), move |f| sink(f)).map_err(|e| e.to_string())
    })));
    let ports = ShellPorts { hub: hub.clone(), ..ShellPorts::headless(fakes::ports()) };
    run_shell(
        None,
        ports,
        |_| {},
        move |app, webview, _| {
            wait_state(webview, |s| s.identity.is_some());
            let other = tauri::WebviewWindowBuilder::new(app, "settings", Default::default()).build().unwrap();
            let meter = |window: &WebviewWindow<MockRuntime>, channel: u32| {
                invoke(window, "audio_meter_start", json!({ "deviceId": null, "onFrame": format!("__CHANNEL__:{channel}") }))
            };
            let kept = meter(webview, 1).expect("the main window's meter");
            meter(&other, 2).expect("the second window's meter");
            assert_eq!(hub.subscriber_count(), 2);
            let registry = app.state::<Arc<voltip_desktop_lib::hotkey::HotkeyRegistry>>();
            assert_eq!(invoke(&other, "hotkey_capture", json!({ "active": true })), Ok(Value::Null));
            assert!(registry.capturing());
            voltip_desktop_lib::on_window_event(&other.as_ref().window(), &tauri::WindowEvent::Destroyed);
            assert_eq!(hub.subscriber_count(), 1, "the destroyed window's meter is gone");
            assert!(hub.is_running(), "the main window's meter goes on");
            assert!(!registry.capturing(), "the destroyed window had suspended the hotkeys");
            assert_eq!(invoke(webview, "audio_meter_stop", json!({ "id": kept })), Ok(Value::Null));
            assert!(!hub.is_running());
        },
    );
}

/// docs/dictation.md §22: while a take of the computer's sound alone ended, the pill's meter was still
/// subscribed for a moment, and the hub opened the microphone for it; the home page showed no loudness
/// at all rather than do that. A meter that asks for takes only gets every take's frames, whatever it
/// records, and never has the microphone opened for it: not before the take, not after it.
#[test]
fn regression_a_meter_for_takes_never_opens_the_microphone() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let opened = Arc::new(AtomicUsize::new(0));
    let count = opened.clone();
    let hub = Arc::new(voltip_desktop_lib::audio::AudioHub::with_opener(Box::new(move |_, sink| {
        count.fetch_add(1, Ordering::SeqCst);
        let backend = voltip_audio::FakeBackend::new();
        voltip_audio::Meter::start_with(&backend, voltip_audio::MeterConfig::default(), move |f| sink(f)).map_err(|e| e.to_string())
    })));
    let ports = ShellPorts { hub: hub.clone(), ..ShellPorts::headless(fakes::ports()) };
    run_shell(
        None,
        ports,
        |_| {},
        move |_, webview, _| {
            wait_state(webview, |s| s.identity.is_some());
            let id =
                invoke(webview, "audio_meter_start", json!({ "deviceId": null, "onFrame": "__CHANNEL__:1", "takesOnly": true })).expect("a meter for takes");
            assert_eq!(hub.subscriber_count(), 1);
            assert_eq!(opened.load(Ordering::SeqCst), 0, "no take records: nothing to meter");
            hub.enter_capture();
            assert!(hub.following_capture());
            hub.leave_capture();
            assert!(!hub.is_running(), "the take is over and nothing else listens");
            assert_eq!(opened.load(Ordering::SeqCst), 0, "the microphone was opened for a meter of takes");
            assert_eq!(invoke(webview, "audio_meter_stop", json!({ "id": id })), Ok(Value::Null));
            assert_eq!(hub.subscriber_count(), 0);
        },
    );
}

/// The settings page suspends the OS registration while it records (otherwise the bound chord is
/// swallowed by `RegisterHotKey` and never reaches the webview). Headless shells only track the
/// flag, but the command must exist, accept both edges and reject a missing argument.
#[test]
fn regression_hotkey_capture_toggles_the_recorder_flag() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let registry = app.state::<Arc<voltip_desktop_lib::hotkey::HotkeyRegistry>>();
        assert!(!registry.capturing());
        assert_eq!(invoke(webview, "hotkey_capture", json!({ "active": true })), Ok(Value::Null));
        assert!(registry.capturing());
        assert_eq!(invoke(webview, "hotkey_capture", json!({ "active": false })), Ok(Value::Null));
        assert!(!registry.capturing());
        assert!(invoke(webview, "hotkey_capture", json!({})).is_err());
    });
}

/// docs/dictation.md §10.6: the shell reports what the local models can run on — the CPU's
/// threads and the GPUs this build drives — into the same state the engines pane reads.
#[test]
fn the_shell_reports_the_machine_the_local_models_run_on() {
    with_running_app(|_, webview, _| {
        let state = wait_state(webview, |s| s.hardware.cpu_threads > 0);
        let machine = voltip_asr_local::hardware();
        assert_eq!(state.hardware.cpu_threads as usize, machine.cpu_threads);
        assert_eq!(state.hardware.gpus.iter().map(|g| g.name.clone()).collect::<Vec<_>>(), machine.gpus.iter().map(|g| g.name.clone()).collect::<Vec<_>>());
    });
}

/// docs/dictation.md §20.8: the sync switch reaches the core, which names a device it does not
/// know; the desktop keeps no copies, so their queries answer empty.
#[test]
fn the_sync_switch_reaches_the_core_and_copies_are_empty_here() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert!(invoke(webview, "device_sync_set", json!({ "publicKey": "nope", "on": true })).is_err(), "a key");
        assert_eq!(invoke(webview, "device_sync_set", json!({ "publicKey": "11".repeat(32), "on": false })), Ok(Value::Null));
        wait_event(rx, "error", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("未知设备")));
        let desktop = "ab".repeat(32);
        assert_eq!(
            invoke(webview, "mirror_history_query", json!({ "desktop": desktop, "limit": 20 })).unwrap(),
            json!({ "entries": [], "matching": 0, "total": 0 })
        );
        assert_eq!(invoke(webview, "mirror_profile", json!({ "desktop": desktop })).unwrap(), Value::Null);
    });
}

/// docs/dictation.md §20: the desktop records a phone's takes; it streams none itself.
#[test]
fn phone_take_commands_are_refused_on_the_desktop() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        for (cmd, args) in [("phone_take_start", json!({ "publicKey": "11".repeat(32) })), ("phone_take_stop", json!({})), ("phone_take_cancel", json!({}))] {
            assert_eq!(invoke(webview, cmd, args), Err(Value::String(voltip_desktop_lib::PHONE_TAKE_UNAVAILABLE.into())), "{cmd}");
        }
        assert!(core_state(webview).phone_take.is_none());
        // docs/dictation.md §20.6: the desktop inserts phones' texts; it sends none itself.
        for (cmd, args) in [
            ("phone_text_send", json!({ "publicKey": "11".repeat(32), "body": "x", "source": "typed" })),
            ("sent_texts_clear", json!({})),
            ("phone_clipboard_read", json!({})),
        ] {
            assert_eq!(invoke(webview, cmd, args), Err(Value::String(voltip_desktop_lib::PHONE_TEXT_UNAVAILABLE.into())), "{cmd}");
        }
        assert!(core_state(webview).sent_texts.is_empty());
        // §20.7: 「分享」 is the phone's share sheet; the desktop pastes or copies instead.
        assert_eq!(invoke(webview, "phone_share_text", json!({ "text": "x" })), Err(Value::String(voltip_desktop_lib::SHARE_UNAVAILABLE.into())));
    });
}

/// Settings › 外观 (2026-09-27): the pill's placement is a core setting the shell reads when it
/// shows the window; the webview only names `bottom` / `top` / `off`.
#[test]
fn settings_set_overlay_persists_the_pill_placement() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(core_state(webview).settings.overlay, voltip_core::OverlayPlacement::Bottom);
        assert_eq!(invoke(webview, "settings_set_overlay", json!({ "placement": "off" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.overlay == voltip_core::OverlayPlacement::Off);
        assert!(invoke(webview, "settings_set_overlay", json!({ "placement": "left" })).is_err());
        assert_eq!(core_state(webview).settings.overlay, voltip_core::OverlayPlacement::Off);
    });
}

/// docs/dictation.md §38: choosing a placement clears the place the pill was dragged to.
#[test]
fn settings_set_overlay_clears_the_place_the_pill_was_dragged_to() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let bridge = app.state::<voltip_tauri_bridge::Bridge>().inner().clone();
        let dragged = voltip_core::OverlayPosition { monitor: None, x: 100, y: 200 };
        tauri::async_runtime::block_on(bridge.set_overlay_position(Some(dragged.clone()))).unwrap();
        wait_state(webview, |s| s.settings.overlay_position.as_ref() == Some(&dragged));
        assert_eq!(invoke(webview, "settings_set_overlay", json!({ "placement": "bottom" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.overlay_position.is_none());
        // Unless the command names the place: the appearance put back as it was.
        let back = json!({ "placement": "top", "position": { "x": 100, "y": 200 } });
        assert_eq!(invoke(webview, "settings_set_overlay", back), Ok(Value::Null));
        wait_state(webview, |s| s.settings.overlay == voltip_core::OverlayPlacement::Top && s.settings.overlay_position.as_ref() == Some(&dragged));
    });
}

/// docs/dictation.md §38, the X11 smoke of 2026-12-01: the log said `overlay drag availability
/// movable=true reason="x11"`, yet the pill could not be dragged (「the dragged pill is at 400,712;
/// it was at 400,712」) and a probe in the page read `overlay_movable` as false. The flag was stored
/// on the `OverlaySlot` while the window was prewarmed, before the slot was managed. The answer is
/// the session's, whatever the order of the setup.
#[test]
fn regression_the_pill_is_movable_where_the_session_can_place_it() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let (here, reason) = voltip_desktop_lib::overlay::movable_here();
        assert_eq!(invoke(webview, "overlay_movable", json!({})), Ok(Value::Bool(here)), "the session says {reason}");
    });
}

/// docs/frontend.md §4, user request 2026-12-02 (「让设置框可以拖拽移动，不能再与主窗口一起移动」):
/// on Windows and Linux 设置 opens in a window of its own. Asked again while its page loads, the
/// group waits for the page, which `settings_window_ready` hands it; asked again once it has
/// painted, the window is told to show the other group. A group the page does not have is refused.
/// macOS answers that 设置 stays the dialog, and makes no window. (Two opens at once make one
/// window: `settings_window::tests::regression_two_opens_at_once_make_one_window`.)
#[test]
fn settings_open_in_a_window_of_their_own_once_where_the_shell_has_one() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let supported = voltip_desktop_lib::settings_window::supported();
        assert_eq!(invoke(webview, "settings_window_supported", json!({})), Ok(Value::Bool(supported)));
        assert_eq!(invoke(webview, "settings_window_start", json!({"ticket":1})), Err(json!("settings_window_only")));
        let opened = invoke(webview, "settings_window_open", json!({ "section": "speak", "title": "设置 - Voltip" }));
        assert_eq!(opened, Ok(Value::Bool(supported)));
        if !supported {
            assert!(app.get_webview_window("settings").is_none(), "no window where 设置 is the dialog");
            return;
        }
        let window = app.get_webview_window("settings").expect("the settings window");
        assert_eq!(invoke(&window, "settings_window_start", json!({"ticket":1})), Err(json!("settings_window_inactive")));
        let url = window.url().unwrap();
        assert!(url.as_str().ends_with("#/settings-window/speak"), "{url}");

        let (tx, sections) = mpsc::channel::<String>();
        app.listen_any("voltip://settings-section", move |ev| {
            let _ = tx.send(ev.payload().to_owned());
        });
        // Asked again while its page is loading: the group waits for the page, which gets it once
        // it has painted.
        assert_eq!(invoke(webview, "settings_window_open", json!({ "section": "connect", "title": "设置 - Voltip" })), Ok(Value::Bool(true)));
        assert_eq!(invoke(webview, "settings_window_ready", json!({})), Ok(json!("connect")));
        assert_eq!(invoke(webview, "settings_window_ready", json!({})), Ok(Value::Null), "handed over once");
        // Painted: the open window is asked for the group.
        assert_eq!(invoke(webview, "settings_window_open", json!({ "section": "about", "title": "设置 - Voltip" })), Ok(Value::Bool(true)));
        let request: Value = serde_json::from_str(&sections.recv_timeout(STEP_TIMEOUT).expect("the open window is asked")).unwrap();
        assert_eq!(request, json!({ "section": "about" }));
        // A page inside a group, and the setting to show on it.
        let place = "connect/service?focus=service.port";
        assert_eq!(invoke(webview, "settings_window_open", json!({ "section": place, "title": "设置 - Voltip" })), Ok(Value::Bool(true)));
        let request: Value = serde_json::from_str(&sections.recv_timeout(STEP_TIMEOUT).expect("the open window is asked")).unwrap();
        assert_eq!(request, json!({ "section": place }));
        let refused = invoke(webview, "settings_window_open", json!({ "section": "engines", "title": "x" }));
        assert!(refused.as_ref().is_err_and(|e| e.to_string().contains("engines")), "{refused:?}");
        // The mock event loop ends when its last window closes (`run_app`): this one goes first.
        window.close().unwrap();
    });
}

/// docs/frontend.md §4: a page of the main window the settings window hands over (反馈 from 关于)
/// reaches the main window as `{ "action": "navigate" }`; anything that is not a path of its router
/// is refused.
#[test]
fn the_settings_window_hands_a_page_over_to_the_main_window() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let (tx, requests) = mpsc::channel::<String>();
        app.listen_any("voltip://tray", move |ev| {
            let _ = tx.send(ev.payload().to_owned());
        });
        assert_eq!(invoke(webview, "main_window_navigate", json!({ "path": "/feedback" })), Ok(Value::Null));
        let request: Value = serde_json::from_str(&requests.recv_timeout(STEP_TIMEOUT).expect("the main window is asked")).unwrap();
        assert_eq!(request, json!({ "action": "navigate", "path": "/feedback" }));
        for path in ["feedback", "/a\nb"] {
            assert!(invoke(webview, "main_window_navigate", json!({ "path": path })).is_err(), "{path:?}");
        }
    });
}

/// docs/frontend.md §4: a window that is closed into the tray while another one is in front loses no
/// focus and keeps its size, so its page heard nothing and went on drawing. The page is told whenever
/// the window was closed or opened.
#[test]
fn regression_the_page_hears_that_its_window_was_closed_and_opened() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let (tx, told) = mpsc::channel::<()>();
        app.listen_any("voltip://window-seen", move |_| {
            let _ = tx.send(());
        });
        voltip_desktop_lib::main_window::close(app);
        told.recv_timeout(STEP_TIMEOUT).expect("told that it was closed");
        voltip_desktop_lib::main_window::bring_up(app);
        told.recv_timeout(STEP_TIMEOUT).expect("told that it was opened");
    });
}

/// docs/dictation.md §39.3: a link of an answer opens in the browser, and nothing but a web address
/// does: the text comes from an AI service.
#[test]
fn a_link_of_an_answer_is_a_web_address_or_it_is_refused() {
    for url in ["https://docs.example.com/a?b=c#d", "http://127.0.0.1:8080/", "HTTPS://example.com"] {
        assert!(web_link(url).is_ok(), "{url}");
    }
    let refused = [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ms-settings:privacy",
        "data:text/html,x",
        "smb://host/share",
        "example.com",
        "/usr/bin/env",
        "https://",
        "",
    ];
    for url in refused {
        assert!(web_link(url).is_err(), "{url}");
    }
    with_running_app(move |_, webview, _| {
        for url in refused {
            assert!(invoke(webview, "link_open", json!({ "url": url })).is_err(), "{url}");
        }
    });
}

/// docs/frontend.md §4: what a page could not draw reaches the log (`voltip_logs::page_error_line`).
#[test]
fn a_page_that_failed_to_draw_says_so_in_the_log() {
    with_running_app(|_, webview, _| {
        assert_eq!(invoke(webview, "page_error", json!({ "message": "TypeError: x is undefined" })), Ok(Value::Null));
    });
}

/// docs/dictation.md §38: the drag's three messages on the command layer, where the mock runtime
/// has no monitor and no cursor: nothing breaks, and nothing is saved.
#[test]
fn overlay_drag_without_a_monitor_or_a_cursor_does_nothing() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "overlay_drag", json!({ "phase": "start", "id": 1, "seq": 0, "x": 240.0, "y": 28.5 })), Ok(Value::Null), "start");
        for (phase, seq) in [("move", 1), ("move", 1), ("end", 2)] {
            assert_eq!(invoke(webview, "overlay_drag", json!({ "phase": phase, "id": 1, "seq": seq })), Ok(Value::Null), "{phase}");
        }
        assert!(invoke(webview, "overlay_drag", json!({ "phase": "fly", "id": 1, "seq": 3 })).is_err(), "an unknown phase");
        assert!(!app.state::<voltip_desktop_lib::overlay::OverlaySlot>().dragging());
        assert_eq!(core_state(webview).settings.overlay_position, None);
    });
}

/// docs/dictation.md §39.10: the page's request for a height on the command layer. Without the
/// pill's window it is answered all the same, inside the limits; what the window does is in
/// tests/pill_window.rs.
#[test]
fn overlay_resize_answers_with_a_height_inside_the_limits() {
    with_running_app(|_, webview, _| {
        for (asked, height) in [(212.4, 213), (64.0, 64), (0.0, 64), (-20.0, 64), (4_000.0, 460)] {
            assert_eq!(invoke(webview, "overlay_resize", json!({ "height": asked })), Ok(json!({ "height": height, "grows": "up" })), "{asked}");
        }
        // Where the pill is in the window goes with it.
        let area = json!({ "x": 136.0, "y": 226.0, "width": 208.0, "height": 44.0 });
        for areas in [json!([area]), json!([]), Value::Null] {
            assert_eq!(invoke(webview, "overlay_resize", json!({ "height": 280, "areas": areas })), Ok(json!({ "height": 280, "grows": "up" })), "{areas}");
        }
        assert!(invoke(webview, "overlay_resize", json!({ "height": 280, "areas": [{ "x": 1 }] })).is_err(), "half an area");
        assert!(invoke(webview, "overlay_resize", json!({})).is_err(), "no height");
        assert!(invoke(webview, "overlay_resize", json!({ "height": "300" })).is_err(), "a height that is no number");
    });
}

/// The prewarmed pill window runs on the `live` route and renders `UiState.dictation` itself; the
/// query exists for a window that finished loading after an explicit fixed-state show.
#[test]
fn overlay_state_query_answers_live_for_the_prewarmed_pill() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "overlay_state", json!({})), Ok(Value::String("live".into())));
        assert_eq!(app.state::<voltip_desktop_lib::overlay::OverlaySlot>().current(), voltip_desktop_lib::overlay::LIVE_STATE);
        assert_eq!(voltip_desktop_lib::overlay::route_for(voltip_desktop_lib::overlay::LIVE_STATE), "index.html#/overlay?state=live");
    });
}

/// Windows report (2026-09-24): "windows平台显示为 linux x11". The shell must name the platform it was
/// compiled for; the webview shows this string verbatim.
#[test]
fn regression_hotkey_backend_names_the_compiled_platform() {
    let name = voltip_desktop_lib::hotkey::backend_name();
    let expected = if cfg!(target_os = "windows") {
        "Windows · RegisterHotKey"
    } else if cfg!(target_os = "macos") {
        "macOS · Carbon"
    } else {
        "Linux · X11"
    };
    if cfg!(target_os = "linux") {
        // Linux names the session it runs in (docs/dictation.md §14.4): X11 / XWayland / Wayland; a
        // headless run without a session keeps the X11 name the plugin uses.
        assert!(name.starts_with("global-shortcut · Linux · "), "{name}");
        assert_eq!(voltip_desktop_lib::hotkey::backend_name_for("linux", None), format!("global-shortcut · {expected}"));
    } else {
        assert_eq!(name, format!("global-shortcut · {expected}"));
    }
    // Exactly one platform is named; a Windows build can never say X11.
    assert_eq!(["Windows", "macOS", "Linux"].iter().filter(|p| name.contains(*p)).count(), 1, "{name}");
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

/// The dictation pipeline from the webview's side, on the fake ports: `dictation_start` opens the
/// (fake) microphone, `dictation_stop` runs ASR → inject and the finished text lands in the
/// history; every phase reaches the event bus as a `dictation` event.
#[test]
fn dictation_start_stop_runs_the_pipeline_and_records_history() {
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(st.dictation.phase, DictationPhase::Idle);
        assert!(st.history_recent.is_empty());
        // Stop with nothing running is refused by the core, as an `error` event, not a panic.
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        wait_event(rx, "error (idle stop)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("没有进行中的听写")));
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(st.dictation.session, 1);
        wait_event(rx, "dictation/listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == fakes::FAKE_TRANSCRIPT), "{:?}", st.dictation.phase);
        let ev = wait_event(rx, "dictation/done", |e| e["type"] == "dictation" && e["phase"]["phase"] == "done");
        assert_eq!(ev["phase"]["via"], "paste");
        assert_eq!(ev["session"], 1);
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        assert_eq!(st.history_recent[0].text, fakes::FAKE_TRANSCRIPT);
        let ev = wait_event(rx, "history", |e| e["type"] == "history" && e["recent"].as_array().is_some_and(|a| a.len() == 1));
        assert_eq!((ev["recent"][0]["outcome"]["kind"].as_str(), ev["total"].as_u64()), (Some("inserted"), Some(1)));
        // The same take through the history queries (docs/dictation.md §4.4).
        let page = invoke(webview, "history_query", json!({ "limit": 10, "query": "  " })).unwrap();
        assert_eq!((page["matching"].as_u64(), page["total"].as_u64()), (Some(1), Some(1)));
        let id = page["entries"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(invoke(webview, "history_entry", json!({ "id": id })).unwrap()["text"], fakes::FAKE_TRANSCRIPT);
        assert_eq!(invoke(webview, "history_entry", json!({ "id": "00000000-0000-4000-8000-000000000000" })), Ok(Value::Null));
        let at = page["entries"][0]["at_ms"].as_u64().unwrap();
        let stats = invoke(webview, "history_stats", json!({ "boundaries": [at, at + 1] })).unwrap();
        assert_eq!((stats["buckets"][0]["count"].as_u64(), stats["total"]["count"].as_u64()), (Some(1), Some(1)));
        assert!(invoke(webview, "history_stats", json!({ "boundaries": [at] })).is_err(), "one boundary is no span");
        assert!(invoke(webview, "history_query", json!({ "limit": 0 })).is_err(), "a page needs a size");
        assert_eq!(invoke(webview, "history_hits", json!({})).unwrap(), json!({ "dictionary": {}, "rules": {} }));
        // Cancel in the terminal dwell dismisses the pill state straight away.
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);
    });
}

/// A provider key is stored and reported as set-by-user; its value never appears in the state,
/// the events or the settings file. `null` deletes it; a provider that takes no key refuses one.
#[test]
fn provider_key_set_flips_presence_without_exposing_the_value() {
    fn groq_key(s: &UiState) -> Option<voltip_core::SecretState> {
        s.engines.providers.iter().find(|p| p.id == voltip_core::ProviderId::Groq).and_then(|p| p.asr.as_ref()).map(|a| a.key.clone())
    }
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some() && !s.engines.providers.is_empty());
        assert_eq!(groq_key(&st).map(|k| k.set), Some(false), "no user key yet");
        assert_eq!(invoke(webview, "provider_key_set", json!({ "provider": "groq", "kind": "asr", "value": "tok_secret_value_123" })), Ok(Value::Null));
        let st = wait_state(webview, |s| groq_key(s).is_some_and(|k| k.source == SecretSource::User));
        let llm = st.engines.providers.iter().find(|p| p.id == voltip_core::ProviderId::Groq).and_then(|p| p.llm.as_ref()).unwrap();
        assert!(llm.key.set, "a vendor's two services share the key");
        let ev = wait_event(rx, "engines", |e| e["type"] == "engines" && e.to_string().contains(r#""source":"user""#));
        assert!(!ev.to_string().contains("tok_secret_value_123"));
        assert!(!serde_json::to_string(&st).unwrap().contains("tok_secret_value_123"));
        // Unknown providers are rejected by the IPC layer, key-less ones by the core.
        assert!(invoke(webview, "provider_key_set", json!({ "provider": "ssh", "kind": "asr", "value": "x" })).is_err());
        assert_eq!(invoke(webview, "provider_key_set", json!({ "provider": "local", "kind": "asr", "value": "x" })), Ok(Value::Null));
        wait_event(rx, "error (key-less provider)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("local")));
        assert_eq!(invoke(webview, "provider_key_set", json!({ "provider": "groq", "kind": "llm", "value": null })), Ok(Value::Null));
        wait_state(webview, |s| groq_key(s).is_some_and(|k| !k.set));
    });
}

/// 重新检查 from the webview (docs/dictation.md §3.5): a take whose selected model ran out of quota is
/// the fallback model's, the state says when the selected one is tried again, `engines_quota_reset`
/// forgets it; an unknown service is refused at the boundary.
#[test]
fn engines_quota_reset_forgets_a_model_that_ran_out() {
    let selected = Arc::new(fakes::FakeTranscriber::quota());
    let fallback = Arc::new(fakes::FakeTranscriber::ok("候补识别的文字"));
    let factory = fakes::factory_by_model(&[(voltip_core::engines::DEFAULT_ASR_MODEL, selected), ("fallback-asr", fallback)], &[]);
    let ports = DictationPorts { factory, ..fakes::ports() };
    with_running_app_on(ports, |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let engines = voltip_core::EngineSettings {
            asr_fallback: voltip_core::FallbackSettings {
                enabled: true,
                on_outage: false,
                models: vec![voltip_core::FallbackModel { provider: voltip_core::ProviderId::Custom, model: "fallback-asr".into() }],
            },
            ..fake_engines()
        };
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        wait_state(webview, |s| s.engines.asr_fallback.in_use);
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == "候补识别的文字"), "{:?}", st.dictation.phase);
        wait_state(webview, |s| s.engines.asr_fallback.selected_retry_at_ms.is_some());
        assert_eq!(invoke(webview, "engines_quota_reset", json!({ "kind": "asr" })), Ok(Value::Null));
        wait_state(webview, |s| s.engines.asr_fallback.selected_retry_at_ms.is_none());
        assert!(invoke(webview, "engines_quota_reset", json!({ "kind": "tts" })).is_err());
    });
}

/// 测试连接 before anything is sent: a vendor without a key and a custom endpoint without a URL are
/// answered at once; a URL that answers is listed (docs/dictation.md §3.3).
#[test]
fn provider_probe_answers_with_a_reason_or_the_model_list() {
    let ports =
        DictationPorts { service_probe: Some(Arc::new(voltip_desktop_lib::dictation::HttpServiceProbe::new(&voltip_net::Network::new()))), ..fakes::ports() };
    with_running_app_on(ports, |_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let controls = invoke(webview, "chat_thinking_options", json!({ "baseUrl": "https://api.deepseek.com", "model": "deepseek-flash" })).unwrap();
        assert!(controls.as_array().unwrap().contains(&json!("off")));
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "openai", "kind": "asr" })), Ok(Value::Null));
        wait_event(rx, "probe (no key)", |e| e["type"] == "provider_probe" && e["provider"] == "openai" && e["reason"] == "key_missing");
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "custom", "kind": "llm" })), Ok(Value::Null));
        wait_event(rx, "probe (no url)", |e| e["type"] == "provider_probe" && e["provider"] == "custom" && e["reason"] == "invalid_url");
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "local", "kind": "asr" })), Ok(Value::Null));
        wait_event(rx, "probe (on-device)", |e| e["type"] == "provider_probe" && e["provider"] == "local" && e["reason"] == "unsupported");
        // A listening server: the model ids come back sorted.
        let rt = tokio::runtime::Runtime::new().unwrap();
        let server = rt.block_on(wiremock::MockServer::start());
        rt.block_on(
            wiremock::Mock::given(wiremock::matchers::method("GET"))
                .and(wiremock::matchers::path("/v1/models"))
                .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "id": "b-model" }, { "id": "a-model" }] })))
                .mount(&server),
        );
        let base = format!("{}/v1", server.uri());
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "custom", "kind": "asr", "baseUrl": base, "key": "k" })), Ok(Value::Null));
        let ev = wait_event(rx, "probe (ok)", |e| e["type"] == "provider_probe" && e["result"] == "ok");
        assert_eq!(ev["models"], json!(["a-model", "b-model"]));
        let seen = rt.block_on(server.received_requests()).unwrap();
        assert_eq!(seen[0].headers.get("authorization").unwrap(), "Bearer k", "the draft key is used for the request");
        // Google AI Studio names its models `models/…` and lists embedding and video models too: the
        // card is offered the text models under the names its chat completions take.
        rt.block_on(
            wiremock::Mock::given(wiremock::matchers::method("GET"))
                .and(wiremock::matchers::path("/google/v1/models"))
                .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(json!({ "data": [
                    { "id": "models/gemini-3.8-flash" }, { "id": "models/gemini-embedding-001" },
                    { "id": "models/gemini-2.5-pro" }, { "id": "models/veo-3.1-generate-preview" },
                ] })))
                .mount(&server),
        );
        let google = format!("{}/google", server.uri());
        assert_eq!(invoke(webview, "provider_probe", json!({ "provider": "google", "kind": "llm", "baseUrl": google, "key": "k" })), Ok(Value::Null));
        let ev = wait_event(rx, "probe (google)", |e| e["type"] == "provider_probe" && e["provider"] == "google" && e["result"] == "ok");
        assert_eq!(ev["models"], json!(["gemini-2.5-pro", "gemini-3.8-flash"]));
        // A probe saves nothing: the settings are the seeded ones and the draft key was not stored.
        let st = wait_state(webview, |_| true);
        assert_eq!(st.settings.engines, fake_engines());
        let custom = st.engines.providers.iter().find(|p| p.id == voltip_core::ProviderId::Custom).and_then(|p| p.asr.clone()).unwrap();
        assert!(!custom.key.set, "the draft key is not stored");
    });
}

/// A model list opening (docs/dictation.md §3.3): with a saved endpoint and key, the provider's
/// models reach the engines state for every select, asked with the saved key.
#[test]
fn provider_models_refresh_brings_the_saved_endpoints_models_to_the_state() {
    let ports =
        DictationPorts { service_probe: Some(Arc::new(voltip_desktop_lib::dictation::HttpServiceProbe::new(&voltip_net::Network::new()))), ..fakes::ports() };
    with_running_app_on(ports, |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let rt = tokio::runtime::Runtime::new().unwrap();
        let server = rt.block_on(wiremock::MockServer::start());
        rt.block_on(
            wiremock::Mock::given(wiremock::matchers::method("GET"))
                .and(wiremock::matchers::path("/v1/models"))
                .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(json!({ "data": [{ "id": "b-model" }, { "id": "a-model" }] })))
                .mount(&server),
        );
        let mut engines = serde_json::to_value(fake_engines()).unwrap();
        engines["providers"]["custom"] = json!({ "llm_url": format!("{}/v1", server.uri()), "llm_model": "a-model" });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        assert_eq!(invoke(webview, "provider_key_set", json!({ "provider": "custom", "kind": "llm", "value": "k-saved" })), Ok(Value::Null));
        assert_eq!(invoke(webview, "provider_models_refresh", json!({ "provider": "custom", "kind": "llm" })), Ok(Value::Null));
        let listed = |s: &UiState| {
            s.engines.providers.iter().find(|p| p.id == voltip_core::ProviderId::Custom).and_then(|p| p.llm.clone()).map(|l| l.listed).unwrap_or_default()
        };
        let st = wait_state(webview, |s| !listed(s).is_empty());
        assert_eq!(listed(&st), ["a-model", "b-model"]);
        let seen = rt.block_on(server.received_requests()).unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].headers.get("authorization").unwrap(), "Bearer k-saved", "the saved key is used");
        // Unknown providers and services are refused at the IPC layer.
        assert!(invoke(webview, "provider_models_refresh", json!({ "provider": "azure", "kind": "llm" })).is_err());
    });
}

/// Engine settings round-trip through `settings` + `engines`; history verbs mutate the list.
#[test]
fn engine_settings_and_history_commands_change_state() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        // The `engines` object is a serde struct: snake_case keys inside (as `engineSettingsSchema`).
        let engines = json!({
            "asr_provider": "custom",
            "providers": { "custom": { "asr_url": "https://asr.example.test", "asr_model": "whisper" } },
            "language": "zh",
            "refine_enabled": false,
            "inject": "clipboard_only"
        });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.engines.asr_host == "asr.example.test");
        assert_eq!(st.settings.engines.inject, InjectMode::ClipboardOnly);
        assert_eq!(st.settings.engines.language.as_deref(), Some("zh"));
        assert!(!st.engines.refine_enabled);
        wait_event(rx, "engines", |e| e["type"] == "engines" && e["asr_host"] == "asr.example.test");
        // A bad URL is reported by the core.
        let bad = json!({ "asr_provider": "custom", "providers": { "custom": { "asr_url": "ftp://nope" } } });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": bad })), Ok(Value::Null));
        wait_event(rx, "error (bad asr_url)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("custom.asr_url")));
        // One setting of a window that holds an older copy: the others stay as the core holds them.
        assert_eq!(invoke(webview, "settings_patch_engines", json!({ "patch": { "refine_enabled": true, "language": null } })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.engines.refine_enabled);
        assert_eq!((st.settings.engines.language.as_deref(), st.settings.engines.inject), (None, InjectMode::ClipboardOnly));
        assert_eq!(st.engines.asr_host, "asr.example.test");
        assert_eq!(invoke(webview, "settings_patch_engines", json!({ "patch": { "local_threads": 0 } })), Ok(Value::Null));
        wait_event(rx, "error (bad local_threads)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("local_threads")));
        // Missing / malformed arguments are refused before the core sees them.
        assert!(invoke(webview, "settings_set_engines", json!({})).is_err());
        assert!(invoke(webview, "settings_patch_engines", json!({})).is_err());
        assert!(invoke(webview, "settings_patch_engines", json!({ "patch": { "refine": false } })).unwrap_err().as_str().unwrap().contains("refine"));
        assert!(invoke(webview, "history_star", json!({ "id": "not-a-uuid", "starred": true })).unwrap_err().as_str().unwrap().contains("UUID"));
        assert!(invoke(webview, "history_delete", json!({ "id": "nope" })).is_err());

        // Produce one entry, then star / delete / clear it.
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        let id = st.history_recent[0].id.to_string();
        assert_eq!(invoke(webview, "history_star", json!({ "id": id, "starred": true })), Ok(Value::Null));
        wait_state(webview, |s| s.history_recent.first().is_some_and(|h| h.starred));
        assert_eq!(invoke(webview, "history_delete", json!({ "id": id })), Ok(Value::Null));
        wait_state(webview, |s| s.history_recent.is_empty());
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.history_recent.len() == 1);
        assert_eq!(invoke(webview, "history_clear", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.history_recent.is_empty());
        wait_event(rx, "history (cleared)", |e| e["type"] == "history" && e["recent"].as_array().is_some_and(Vec::is_empty));
    });
}

/// The personal dictionary and the replacement rules (docs/dictation.md §16.4) through the command
/// layer: a draft that is wrong on its own is refused as the command's error, a list conflict comes
/// back as an `error` event, the lists ride on `dictionary` / `rules` events and `core_state`, the
/// two queries answer with the core's own semantics, and a take on the fakes is rewritten and
/// records what fired.
#[test]
fn vocabulary_commands_and_queries_run_through_the_command_layer() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let err = invoke(webview, "dictionary_add", json!({ "entry": { "term": " " } })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("dictionary: ") && err.as_str().unwrap().contains("不能为空"), "{err}");
        assert!(invoke(webview, "dictionary_add", json!({ "entry": { "term": "x", "weight": 2 } })).is_err(), "unknown draft fields");
        assert_eq!(invoke(webview, "dictionary_add", json!({ "entry": { "term": "World", "heard_as": ["世界"] }, "historyId": null })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictionary.len() == 1);
        assert_eq!(st.dictionary[0].source, voltip_core::EntrySource::Manual);
        wait_event(rx, "dictionary", |e| e["type"] == "dictionary" && e["entries"][0]["term"] == "World");
        assert_eq!(invoke(webview, "dictionary_add", json!({ "entry": { "term": "世界" } })), Ok(Value::Null));
        wait_event(rx, "error (conflict)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.starts_with("dictionary:")));
        assert_eq!(core_state(webview).dictionary.len(), 1, "the conflicting entry was not added");

        let err = invoke(webview, "rules_add", json!({ "rule": { "name": "bad", "kind": "regex", "pattern": "(" } })).unwrap_err();
        assert!(err.as_str().unwrap().contains("正则无法编译"), "{err}");
        assert_eq!(invoke(webview, "rules_add", json!({ "rule": { "name": "hello", "pattern": "你好", "replacement": "您好" } })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.rules.len() == 1);
        wait_event(rx, "rules", |e| e["type"] == "rules" && e["rules"][0]["name"] == "hello");
        let preview = invoke(webview, "vocabulary_preview", json!({ "text": "你好，世界" })).unwrap();
        assert_eq!((preview["corrected"].as_str(), preview["output"].as_str()), (Some("你好，World"), Some("您好，World")), "{preview}");
        assert_eq!(preview["rules"][0]["id"], st.rules[0].id.to_string());
        let draft = json!({ "id": st.rules[0].id, "rule": { "name": "hello", "pattern": "你好", "replacement": "你好呀" } });
        assert_eq!(invoke(webview, "vocabulary_preview", json!({ "text": "你好", "draft": draft })).unwrap()["output"], "你好呀");
        let bad = json!({ "id": null, "rule": { "name": "x", "kind": "regex", "pattern": "(" } });
        assert!(invoke(webview, "vocabulary_preview", json!({ "text": "你好", "draft": bad })).unwrap_err().as_str().unwrap().contains("正则无法编译"));
        let toml = invoke(webview, "rules_export", json!({})).unwrap();
        assert!(toml.as_str().unwrap().contains("name = \"hello\""), "{toml}");
        let err = invoke(webview, "rules_import", json!({ "toml": "version = 1\n[[rule]]\n", "mode": "merge" })).unwrap_err();
        assert!(err.as_str().unwrap().contains("TOML 无法解析"), "{err}");
        let import = "version = 1\n[[rule]]\nname = \"bang\"\nkind = \"regex\"\npattern = \"World$\"\nreplacement = \"World!\"\n";
        assert_eq!(invoke(webview, "rules_import", json!({ "toml": import, "mode": "merge" })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.rules.len() == 2);
        let ids: Vec<String> = st.rules.iter().rev().map(|r| r.id.to_string()).collect();
        assert_eq!(invoke(webview, "rules_reorder", json!({ "ids": ids })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.rules.first().is_some_and(|r| r.name == "bang"));
        let hello = st.rules[1].id.to_string();
        assert_eq!(
            invoke(webview, "rules_update", json!({ "id": hello, "rule": { "name": "hello", "pattern": "你好", "replacement": "您好", "enabled": true } })),
            Ok(Value::Null)
        );
        let world = st.dictionary[0].id.to_string();
        assert_eq!(
            invoke(webview, "dictionary_update", json!({ "id": world, "entry": { "term": "World", "heard_as": ["世界"], "enabled": true } })),
            Ok(Value::Null)
        );
        assert_eq!(invoke(webview, "dictionary_reorder", json!({ "ids": [world] })), Ok(Value::Null));
        assert!(invoke(webview, "dictionary_remove", json!({ "id": "nope" })).unwrap_err().as_str().unwrap().contains("UUID"));

        // A take on the fakes (`你好，世界`): dictionary, then `bang`, then `hello`.
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        assert_eq!(st.history_recent[0].text, "您好，World!");
        assert_eq!(st.history_recent[0].raw_text, fakes::FAKE_TRANSCRIPT);
        let hits = st.history_recent[0].vocabulary.clone().expect("the history records what fired");
        assert_eq!((hits.corrections.len(), hits.rules.len()), (1, 2));

        assert_eq!(invoke(webview, "rules_remove", json!({ "id": st.rules[0].id })), Ok(Value::Null));
        wait_state(webview, |s| s.rules.len() == 1);
        assert_eq!(invoke(webview, "dictionary_remove", json!({ "id": st.dictionary[0].id })), Ok(Value::Null));
        wait_state(webview, |s| s.dictionary.is_empty());
    });
}

/// The quick-fix card's effect line (docs/dictation.md §16.9) through the command layer: after a
/// take on the fakes, a dictionary draft for one of its words counts that take and says its final
/// text kept the word, the card's own take (`historyId`) is left out, a rule draft rewrites the
/// final text, and a bad limit, draft or id is the command's error.
#[test]
fn vocabulary_backtest_reads_the_recent_takes_through_the_command_layer() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        let take = st.history_recent[0].clone();
        assert_eq!((take.raw_text.as_str(), take.text.as_str()), (fakes::FAKE_TRANSCRIPT, fakes::FAKE_TRANSCRIPT));
        let draft = json!({ "kind": "dictionary", "id": null, "entry": { "term": "World", "heard_as": ["世界"], "enabled": true } });
        let all = invoke(webview, "vocabulary_backtest", json!({ "draft": draft })).unwrap();
        assert_eq!((all["scanned"].as_u64(), all["matched"].as_u64(), all["kept"].as_u64()), (Some(1), Some(1), Some(1)), "{all}");
        assert_eq!(all["examples"][0]["history_id"], take.id.to_string());
        assert_eq!((all["examples"][0]["before"].as_str(), all["examples"][0]["after"].as_str()), (Some("你好，世界"), Some("你好，World")));
        let others = invoke(webview, "vocabulary_backtest", json!({ "draft": draft, "historyId": take.id, "limit": 500 })).unwrap();
        assert_eq!(others, json!({ "scanned": 0, "matched": 0, "kept": 0, "examples": [] }));
        let rule = json!({ "kind": "rule", "id": null, "rule": { "name": "hello", "pattern": "你好", "replacement": "您好" } });
        let ruled = invoke(webview, "vocabulary_backtest", json!({ "draft": rule, "historyId": null, "limit": null })).unwrap();
        assert_eq!((ruled["matched"].as_u64(), ruled["examples"][0]["after"].as_str()), (Some(1), Some("您好，世界")), "{ruled}");
        let err = invoke(webview, "vocabulary_backtest", json!({ "draft": draft, "limit": 0 })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("vocabulary_backtest: limit"), "{err}");
        let bad = json!({ "kind": "rule", "rule": { "name": "x", "kind": "regex", "pattern": "(" } });
        let err = invoke(webview, "vocabulary_backtest", json!({ "draft": bad })).unwrap_err();
        assert!(err.as_str().unwrap().contains("正则无法编译"), "{err}");
        assert!(invoke(webview, "vocabulary_backtest", json!({ "draft": draft, "historyId": "nope" })).is_err(), "the id is a UUID");
        assert!(invoke(webview, "vocabulary_backtest", json!({ "draft": { "kind": "scene" } })).is_err(), "an unknown draft kind");
    });
}

/// docs/dictation.md §16.10 through the command layer: a take the fake clean-up rewrote gives a
/// suggestion; 加入词典 answers with what 撤销 needs and the entry arrives in the state; 撤销 puts
/// it back; 忽略 and 取消忽略 ride on the ignored list; the rules page's hints come from the
/// lists; wrong arguments are the command's error.
#[test]
fn learning_suggestions_run_through_the_command_layer() {
    let refiner = Arc::new(fakes::FakeRefiner::ok("你好，World"));
    let ports = fakes::ports_with(
        Arc::new(fakes::FakeAudio::speech()),
        Arc::new(fakes::FakeTranscriber::ok(fakes::FAKE_TRANSCRIPT)),
        Some(refiner),
        Arc::new(fakes::FakeInjector::paste()),
    );
    with_running_app_on(ports, |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let take = wait_state(webview, |s| s.history_recent.len() == 1).history_recent[0].clone();
        assert!(take.refined && take.text == "你好，World", "{take:?}");

        let answer = invoke(webview, "vocabulary_suggestions", json!({})).unwrap();
        assert_eq!(
            (answer["status"].as_str(), answer["scanned"].as_u64(), answer["refined"].as_u64(), answer["total"].as_u64()),
            (Some("ready"), Some(1), Some(1), Some(1)),
            "{answer}"
        );
        assert_eq!((answer["pairs"][0]["heard"].as_str(), answer["pairs"][0]["polished"].as_str()), (Some("世界"), Some("World")));
        assert_eq!(answer["pairs"][0]["examples"][0]["history_id"], take.id.to_string());
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({ "limit": 1 })).unwrap()["pairs"].as_array().map(Vec::len), Some(1));
        let err = invoke(webview, "vocabulary_suggestions", json!({ "limit": 0 })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("vocabulary_suggestions: limit"), "{err}");

        let pair = json!({ "heard": "世界", "polished": "World", "historyId": take.id });
        let accepted = invoke(webview, "vocabulary_suggestion_accept", pair.clone()).unwrap();
        assert_eq!(
            (accepted["kind"].as_str(), accepted["undo"]["term"].as_str(), accepted["undo"]["created"].as_bool()),
            (Some("accepted"), Some("World"), Some(true)),
            "{accepted}"
        );
        let st = wait_state(webview, |s| s.dictionary.len() == 1);
        assert_eq!((st.dictionary[0].term.as_str(), st.dictionary[0].heard_as.clone()), ("World", vec!["世界".to_owned()]));
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({})).unwrap()["total"], 0, "the dictionary corrects it now");
        let again = invoke(webview, "vocabulary_suggestion_accept", pair.clone()).unwrap();
        assert_eq!(
            (again["kind"].as_str(), again["refusal"]["kind"].as_str(), again["refusal"]["clash"].as_str()),
            (Some("refused"), Some("entry"), Some("heard_taken")),
            "{again}"
        );
        assert_eq!(invoke(webview, "vocabulary_suggestion_undo", json!({ "id": accepted["undo"]["id"] })), Ok(json!({ "kind": "undone" })));
        wait_state(webview, |s| s.dictionary.is_empty());
        assert_eq!(invoke(webview, "vocabulary_suggestion_undo", json!({ "id": accepted["undo"]["id"] })), Ok(json!({ "kind": "expired" })));
        assert!(invoke(webview, "vocabulary_suggestion_undo", json!({ "id": "nope" })).is_err(), "the id is a UUID");
        let err = invoke(webview, "vocabulary_suggestion_accept", json!({ "heard": " ", "polished": "World", "historyId": take.id })).unwrap_err();
        assert!(err.as_str().unwrap().contains("不能为空"), "{err}");
        assert!(invoke(webview, "vocabulary_suggestion_accept", json!({ "heard": "世界", "polished": "World", "historyId": "nope" })).is_err());

        let ignore = json!({ "heard": "世界", "polished": "World" });
        let before = voltip_core::now_ms();
        assert_eq!(invoke(webview, "vocabulary_suggestion_ignore", ignore.clone()), Ok(Value::Null));
        wait_state(webview, |s| s.vocabulary_ignored.len() == 1);
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({})).unwrap()["total"], 0, "ignored");
        // 已忽略 reads the pairs and when each was ignored from the state a page mounts with; 取消忽略
        // works for a pair no take has.
        let other = json!({ "heard": "集成", "polished": "继承" });
        assert_eq!(invoke(webview, "vocabulary_suggestion_ignore", other.clone()), Ok(Value::Null));
        wait_state(webview, |s| s.vocabulary_ignored.len() == 2);
        let state = invoke(webview, "core_state", json!({})).unwrap();
        let listed = state["vocabulary_ignored"].as_array().cloned().unwrap_or_default();
        assert_eq!(
            listed.iter().map(|p| (p["heard"].as_str().unwrap_or_default(), p["polished"].as_str().unwrap_or_default())).collect::<Vec<_>>(),
            [("世界", "World"), ("集成", "继承")],
            "{state}"
        );
        let after = voltip_core::now_ms();
        assert!(listed.iter().all(|p| p["at_ms"].as_u64().is_some_and(|at| (before..=after).contains(&at))), "{listed:?}");
        assert_eq!(invoke(webview, "vocabulary_suggestion_unignore", other), Ok(Value::Null));
        wait_state(webview, |s| s.vocabulary_ignored.len() == 1);
        assert_eq!(invoke(webview, "vocabulary_suggestion_unignore", ignore), Ok(Value::Null));
        wait_state(webview, |s| s.vocabulary_ignored.is_empty());
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({})).unwrap()["total"], 1);
        assert!(invoke(webview, "vocabulary_suggestion_ignore", json!({ "heard": "同", "polished": "同" })).is_err(), "refused here");

        assert_eq!(invoke(webview, "rules_warnings", json!({})), Ok(json!([])));
        for name in ["一", "二"] {
            let rule = json!({ "rule": { "name": name, "pattern": "世界", "replacement": "World" } });
            assert_eq!(invoke(webview, "rules_add", rule), Ok(Value::Null));
        }
        wait_state(webview, |s| s.rules.len() == 2);
        let warnings = invoke(webview, "rules_warnings", json!({})).unwrap();
        assert_eq!(
            warnings.as_array().map(|w| w.iter().map(|w| w["kind"].as_str().unwrap_or_default().to_owned()).collect::<Vec<_>>()),
            Some(vec!["duplicate".to_owned(), "duplicate".to_owned()]),
            "{warnings}"
        );
    });
}

/// docs/dictation.md §16.10, batches through the command layer: the answer counts the suggestions
/// seen twice or more; a batch 加入词典 answers for each pair in order and with what 撤销 sends
/// back; a batch 忽略 likewise; 撤销 of each puts the lists back, once; an empty batch, a pair that
/// is not one and an id that is not a UUID are the command's error.
#[test]
fn batches_of_suggestions_run_through_the_command_layer() {
    let refiner = Arc::new(fakes::FakeRefiner::ok("你好，World"));
    let ports = fakes::ports_with(
        Arc::new(fakes::FakeAudio::speech()),
        Arc::new(fakes::FakeTranscriber::ok(fakes::FAKE_TRANSCRIPT)),
        Some(refiner),
        Arc::new(fakes::FakeInjector::paste()),
    );
    with_running_app_on(ports, |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let take = wait_state(webview, |s| s.history_recent.len() == 1).history_recent[0].clone();
        let answer = invoke(webview, "vocabulary_suggestions", json!({})).unwrap();
        assert_eq!((answer["total"].as_u64(), answer["repeated"].as_u64()), (Some(1), Some(0)), "seen once: {answer}");

        let pair = json!({ "heard": "世界", "polished": "World", "history_id": take.id });
        let accepted = invoke(webview, "vocabulary_suggestions_accept", json!({ "pairs": [pair, pair] })).unwrap();
        let items = accepted["items"].as_array().cloned().unwrap_or_default();
        assert_eq!(
            items.iter().map(|i| i["kind"].as_str().unwrap_or_default()).collect::<Vec<_>>(),
            ["accepted", "refused"],
            "the second finds the pair there: {accepted}"
        );
        assert_eq!((items[0]["term"].as_str(), items[0]["created"].as_bool()), (Some("World"), Some(true)));
        assert_eq!(items[1]["refusal"]["clash"].as_str(), Some("heard_taken"));
        let st = wait_state(webview, |s| s.dictionary.len() == 1);
        assert_eq!(items[0]["entry_id"], st.dictionary[0].id.to_string());
        let undo = accepted["undo"].clone();
        assert_eq!(invoke(webview, "vocabulary_suggestions_undo", json!({ "id": undo })), Ok(json!({ "kind": "undone" })));
        wait_state(webview, |s| s.dictionary.is_empty());
        assert_eq!(invoke(webview, "vocabulary_suggestions_undo", json!({ "id": undo })), Ok(json!({ "kind": "expired" })));

        let ignored = invoke(webview, "vocabulary_suggestions_ignore", json!({ "pairs": [{ "heard": "世界", "polished": "World" }] })).unwrap();
        assert_eq!(ignored["kind"].as_str(), Some("ignored"), "{ignored}");
        wait_state(webview, |s| s.vocabulary_ignored.len() == 1);
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({})).unwrap()["total"], 0);
        assert_eq!(invoke(webview, "vocabulary_suggestions_undo", json!({ "id": ignored["undo"] })), Ok(json!({ "kind": "undone" })));
        wait_state(webview, |s| s.vocabulary_ignored.is_empty());
        assert_eq!(invoke(webview, "vocabulary_suggestions", json!({})).unwrap()["total"], 1);

        let err = invoke(webview, "vocabulary_suggestions_accept", json!({ "pairs": [] })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("vocabulary_suggestions_accept: pairs 1–200"), "{err}");
        let err = invoke(webview, "vocabulary_suggestions_ignore", json!({ "pairs": [] })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("vocabulary_suggestions_ignore: pairs 1–200"), "{err}");
        let err = invoke(webview, "vocabulary_suggestions_ignore", json!({ "pairs": [{ "heard": "同", "polished": "同" }] })).unwrap_err();
        assert!(err.as_str().unwrap().contains("前后相同"), "{err}");
        assert!(
            invoke(webview, "vocabulary_suggestions_accept", json!({ "pairs": [{ "heard": "世界", "polished": "World", "history_id": "nope" }] })).is_err()
        );
        assert!(invoke(webview, "vocabulary_suggestions_undo", json!({ "id": "nope" })).is_err(), "the id is a UUID");
    });
}

/// Scenes and context (docs/dictation.md §18) through the command layer: a draft wrong on its own
/// is the command's error, a name clash an `error` event; the list rides on `scenes` events and
/// `core_state`; the context switch persists; a take on the fakes with a probe carries the scene on
/// the `dictation` events and into the history, and `recent_apps` names the app afterwards.
#[test]
fn scene_commands_context_sharing_and_recent_apps_run_through_the_command_layer() {
    let probe = Arc::new(fakes::FakeProbe::app("Code.exe", "Code", Some("main.rs")));
    let ports = DictationPorts { probe: Some(probe), ..fakes::ports() };
    with_running_app_on(ports, |_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let err = invoke(webview, "scenes_add", json!({ "scene": { "name": "代码", "match": { "apps": [] } } })).unwrap_err();
        assert!(err.as_str().unwrap().starts_with("scenes: ") && err.as_str().unwrap().contains("至少要有一个应用"), "{err}");
        assert!(invoke(webview, "scenes_add", json!({ "scene": { "name": "x", "match": { "apps": ["a"], "urls": [] } } })).is_err(), "unknown fields");
        let code = json!({ "name": "代码", "match": { "apps": ["Code.exe"], "title_contains": [] }, "overrides": { "refine_enabled": false, "prompt": "保留标识符" } });
        assert_eq!(invoke(webview, "scenes_add", json!({ "scene": code })), Ok(Value::Null));
        // The list also holds the seven built-in scenes (docs/dictation.md §18.10), after the user's.
        let user = |s: &voltip_core::ui::UiState| s.scenes.iter().filter(|x| x.builtin.is_none()).count();
        let st = wait_state(webview, |s| user(s) == 1);
        assert_eq!(st.scenes.iter().filter(|x| x.builtin.is_some()).count(), voltip_core::BuiltinScene::ALL.len());
        assert_eq!(st.scenes[0].matching.apps, ["code"], "stored normalised");
        wait_event(rx, "scenes", |e| e["type"] == "scenes" && e["scenes"][0]["name"] == "代码" && e["scenes"][0]["match"]["apps"][0] == "code");
        assert_eq!(invoke(webview, "scenes_add", json!({ "scene": { "name": "代码", "match": { "apps": ["slack"] } } })), Ok(Value::Null));
        wait_event(rx, "error (duplicate name)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.starts_with("scenes: 已有名为")));
        assert_eq!(invoke(webview, "scenes_add", json!({ "scene": { "name": "聊天", "match": { "apps": ["slack"] } } })), Ok(Value::Null));
        let st = wait_state(webview, |s| user(s) == 2);
        // The user's two scenes come before the built-in ones; swap them.
        let mut ids: Vec<String> = st.scenes.iter().map(|s| s.id.to_string()).collect();
        ids.swap(0, 1);
        assert_eq!(invoke(webview, "scenes_reorder", json!({ "ids": ids })), Ok(Value::Null));
        wait_state(webview, |s| s.scenes.first().is_some_and(|x| x.name == "聊天"));
        let chat = st.scenes.iter().find(|s| s.name == "聊天").unwrap().id.to_string();
        assert_eq!(
            invoke(webview, "scenes_update", json!({ "id": chat, "scene": { "name": "聊天", "enabled": false, "match": { "apps": ["slack"] } } })),
            Ok(Value::Null)
        );
        wait_state(webview, |s| s.scenes.iter().any(|x| x.name == "聊天" && !x.enabled));
        assert!(invoke(webview, "scenes_remove", json!({ "id": "nope" })).unwrap_err().as_str().unwrap().contains("UUID"));
        assert_eq!(invoke(webview, "settings_set_context_sharing", json!({ "appName": false, "windowTitle": true })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.context_sharing == ContextSharing { app_name: false, window_title: true });
        wait_event(rx, "settings", |e| e["type"] == "settings" && e["context_sharing"]["window_title"] == true);
        assert!(invoke(webview, "settings_set_context_sharing", json!({ "appName": true })).is_err(), "both switches are required");

        // A take in Code: the scene applies, the events carry it, the history records it.
        assert_eq!(invoke(webview, "recent_apps", json!({})).unwrap(), json!([]));
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_event(rx, "dictation with the context", |e| {
            e["type"] == "dictation" && e["context"]["scene"]["name"] == "代码" && e["context"]["app"]["id"] == "code"
        });
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        assert_eq!(st.history_recent[0].scene.as_ref().map(|s| s.name.as_str()), Some("代码"));
        assert!(
            matches!(st.dictation.phase, DictationPhase::Done { refined: false, refine_error: None, .. }),
            "the scene switched refining off: {:?}",
            st.dictation.phase
        );
        assert_eq!(invoke(webview, "recent_apps", json!({})).unwrap(), json!([{ "id": "code", "name": "Code" }]));
        let removed = st.scenes.iter().find(|s| s.name == "代码").unwrap().id.to_string();
        assert_eq!(invoke(webview, "scenes_remove", json!({ "id": removed })), Ok(Value::Null));
        wait_state(webview, |s| user(s) == 1);
        // A built-in scene: its update may list no application; it is not deleted; 恢复默认
        // puts its defaults back; the pack answers `scenes_builtin`.
        let legal = st.scenes.iter().find(|s| s.builtin == Some(voltip_core::BuiltinScene::Legal)).unwrap().clone();
        assert_eq!(
            invoke(webview, "scenes_update", json!({ "id": legal.id.to_string(), "scene": { "name": "legal", "enabled": true, "match": { "apps": [] } } })),
            Ok(Value::Null)
        );
        wait_state(webview, |s| s.scenes.iter().any(|x| x.id == legal.id && x.enabled && x.overrides.prompt.is_none()));
        assert_eq!(invoke(webview, "scenes_remove", json!({ "id": legal.id.to_string() })), Ok(Value::Null));
        wait_event(rx, "error (built-in scene)", |e| e["type"] == "error" && e["message"] == "scenes: 内置场景不能删除，可以关闭");
        assert_eq!(invoke(webview, "scenes_restore", json!({ "id": legal.id.to_string() })), Ok(Value::Null));
        wait_state(webview, |s| s.scenes.iter().any(|x| x.id == legal.id && x.enabled && x.overrides == legal.overrides));
        let packs = invoke(webview, "scenes_builtin", json!({})).unwrap();
        assert_eq!(packs[0]["id"], "coding");
        assert_eq!(packs[0]["terms"][0], "API");
        assert_eq!(packs[2], json!({ "id": "chat", "terms": [] }));
    });
}

/// In-app feedback (docs/feedback.md) through the command layer: the diagnostics name the
/// version, the platform and the provider kinds, never a host; a report is checked before anything
/// is sent, and a build without an endpoint refuses it as `not_configured`.
#[test]
fn feedback_commands_show_what_goes_along_and_refuse_without_an_endpoint() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        wait_event(rx, "engines", |e| e["type"] == "engines");
        let info = invoke(webview, "feedback_diagnostics", json!({ "locale": "zh-CN" })).unwrap();
        assert_eq!(info["configured"], voltip_desktop_lib::feedback::feedback_url().is_some());
        assert_eq!(info["diagnostics"]["app_version"], voltip_desktop_lib::APP_VERSION);
        assert_eq!(info["diagnostics"]["os"], std::env::consts::OS);
        assert_eq!(info["diagnostics"]["locale"], "zh-CN");
        assert_eq!(info["diagnostics"]["asr_provider"], "custom");
        assert!(!info.to_string().contains("127.0.0.1"), "{info}");
        assert!(invoke(webview, "feedback_diagnostics", json!({})).is_err(), "the locale is required");
        let report = |message: &str| json!({ "kind": "idea", "message": message, "contact": null, "locale": "en" });
        if voltip_desktop_lib::feedback::feedback_url().is_none() {
            assert_eq!(invoke(webview, "feedback_submit", report("hi")), Err(Value::String("not_configured".into())));
        } else {
            assert_eq!(invoke(webview, "feedback_submit", report("   ")), Err(Value::String("invalid".into())));
        }
        assert!(invoke(webview, "feedback_submit", json!({ "kind": "praise", "message": "x", "locale": "en" })).is_err());
    });
}

/// The 反馈 page's screenshots and recordings (docs/feedback.md) through the command layer: the
/// bytes are the raw IPC body with the name (percent-encoded) and the type in headers, the shell's
/// limits refuse by wire name, remove and clear drop what was staged, and a report naming a file
/// that is not staged goes nowhere.
#[test]
fn feedback_attachments_are_staged_from_a_raw_body_and_refused_by_name() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let add = |name: &str, mime: &str, bytes: Vec<u8>| {
            let mut req = request("feedback_attachment_add", json!({}));
            req.body = InvokeBody::Raw(bytes);
            req.headers.insert("x-voltip-name", name.parse().unwrap());
            req.headers.insert("x-voltip-type", mime.parse().unwrap());
            get_ipc_response(webview, req).map(|body| body.deserialize::<Value>().unwrap())
        };
        let refused = |reason: &str| Err(Value::String(reason.into()));
        let shot = add("C%3A%5Cshots%5C%E6%88%AA%E5%9B%BE.png", "image/png", vec![1, 2, 3]).unwrap();
        assert_eq!((&shot["name"], &shot["type"], &shot["size"]), (&json!("截图.png"), &json!("image/png"), &json!(3)));
        assert_eq!(add("notes.txt", "text/plain", vec![1]), refused("attachment_type"));
        assert_eq!(add("big.png", "image/png", vec![0; 5 * 1024 * 1024 + 1]), refused("attachment_too_large"));
        assert_eq!(add("empty.mp4", "video/mp4", Vec::new()), refused("attachment_too_large"));
        assert_eq!(add("%20", "image/png", vec![1]), refused("attachment_name"));
        // A JSON body carries no file.
        assert_eq!(invoke(webview, "feedback_attachment_add", json!({})), refused("attachment_type"));
        assert_eq!(invoke(webview, "feedback_attachment_remove", json!({ "id": shot["id"] })), Ok(Value::Null));
        for i in 0..3 {
            add(&format!("{i}.png"), "image/png", vec![1]).unwrap();
        }
        assert_eq!(add("3.png", "image/png", vec![1]), refused("attachment_too_many"), "the removed one no longer counts");
        assert_eq!(invoke(webview, "feedback_attachments_clear", json!({})), Ok(Value::Null));
        // docs/feedback.md 「运行日志」: no log was opened in this process, so there is none to
        // send along and no folder to show.
        assert_eq!(invoke(webview, "feedback_log", json!({})), Ok(Value::Null));
        assert_eq!(invoke(webview, "logs_open", json!({})), Err(json!("no log is kept")));
        add("again.png", "image/png", vec![1]).unwrap();
        let report = json!({ "kind": "bug", "message": "hi", "contact": null, "locale": "en", "attachments": ["not-staged"] });
        let expected = if voltip_desktop_lib::feedback::feedback_url().is_none() { "not_configured" } else { "invalid" };
        assert_eq!(invoke(webview, "feedback_submit", report), refused(expected));
    });
}

/// Local models (docs/dictation.md §10) through the command layer. The headless app is built on
/// the core's fakes, which carry no model library: the list is empty, local mode is refused, and the
/// three model verbs come back as honest `error` events (never "not found", never a panic). The
/// wiring with a real library is `with_model_library` below.
#[test]
fn model_commands_are_registered_and_refused_without_a_library() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        // The core announces itself (`ready`, with the identity) before the engine status, so read
        // the state only once that `engines` event is in: it was flaky under coverage.
        wait_event(rx, "engines", |e| e["type"] == "engines");
        let st = wait_state(webview, |_| true);
        assert!(st.models.is_empty());
        assert_eq!(st.engines.asr_provider, voltip_core::ProviderId::Custom);
        assert!(!st.engines.local_ready);
        for cmd in ["model_download", "model_cancel", "model_remove", "model_import", "model_terms_accept"] {
            assert_eq!(invoke(webview, cmd, json!({ "id": "sense-voice-small" })), Ok(Value::Null), "{cmd}");
            let ev = wait_event(rx, "error (no library)", |e| e["type"] == "error");
            assert!(ev["message"].as_str().unwrap().contains("本地模型不可用"), "{cmd}: {ev}");
            assert!(invoke(webview, cmd, json!({})).is_err(), "{cmd}: the id is required");
        }
        let local = json!({ "asr_provider": "local", "local_model": "sense-voice-small", "refine_enabled": true, "inject": "paste" });
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": local })), Ok(Value::Null));
        wait_event(rx, "error (local without library)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("本地模型不可用")));
        assert_eq!(wait_state(webview, |_| true).engines.asr_provider, voltip_core::ProviderId::Custom, "the refused settings did not stick");
    });
}

/// The same command layer over the desktop's real wiring (`ports_with_backend` with a temp models
/// root): the catalogue is listed, selecting a local model persists and reports `local_ready = false`
/// with no host, `dictation_start` is refused with「本地模型未下载」, `model_remove` of an
/// absent model is fine, and `model_cancel` of nothing is an error event. No network: nothing is
/// downloaded here.
#[test]
fn with_model_library_the_catalogue_is_listed_and_local_mode_reports_readiness() {
    let dir = tempfile::tempdir().unwrap();
    let models_root = dir.path().join("models");
    let hub = Arc::new(voltip_desktop_lib::audio::AudioHub::with_opener(Box::new(|_, _| Err("no audio device on this runtime".into()))));
    let ports =
        voltip_desktop_lib::dictation::ports_with_backend(Arc::new(voltip_audio::FakeBackend::new()), hub, models_root.clone(), &voltip_net::Network::new());
    let app = build_app(mock_builder(), offline_config(dir.path()), Arc::new(MemorySecretStore::new()), ShellOptions::HEADLESS, ports)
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
            let st = wait_state(&webview, |s| s.identity.is_some() && !s.models.is_empty());
            assert_eq!(
                st.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
                ["qwen3-asr-0.6b", "qwen3-asr-1.7b", "sense-voice-small", "paraformer-zh", "zipformer-stream-zh-en", "medasr"]
            );
            assert!(st.models.iter().all(|m| m.state == ModelInstallState::NotInstalled && !m.active));
            assert!(st.models[0].recommended);
            assert_eq!(st.models[0].tier, "balanced");
            assert!(st.models[4].is_streaming());
            assert!(!st.engines.live_ready, "the streaming model is not installed");
            assert!(st.settings.engines.provider_preview && st.settings.engines.local_preview, "both switches default to on");
            let ev = wait_event(&rx, "models", |e| e["type"] == "models");
            assert_eq!(ev["models"][0]["state"], json!({ "kind": "not_installed" }));
            assert_eq!(ev["models"][0]["capabilities"], json!(["offline"]));
            assert_eq!(ev["models"][4]["capabilities"], json!(["streaming"]));
            let local = json!({ "asr_provider": "local", "local_model": "paraformer-zh", "refine_enabled": false, "inject": "paste" });
            assert_eq!(invoke(&webview, "settings_set_engines", json!({ "engines": local })), Ok(Value::Null));
            let st = wait_state(&webview, |s| s.engines.asr_provider == voltip_core::ProviderId::Local);
            assert_eq!(st.engines.asr_host, "");
            assert_eq!(st.engines.local_model.as_deref(), Some("paraformer-zh"));
            assert!(!st.engines.local_ready);
            assert_eq!(st.engines.asr_model, "轻量 · 中文");
            assert_eq!(st.engines.asr_issue, Some(voltip_core::EngineIssue::ModelNotInstalled));
            let ev = wait_event(&rx, "engines (local)", |e| e["type"] == "engines" && e["asr_provider"] == "local");
            assert_eq!(ev["local_ready"], false);
            let st = wait_state(&webview, |s| s.models.iter().any(|m| m.active));
            assert!(st.models[3].active && !st.models[0].active);
            assert_eq!(invoke(&webview, "dictation_start", json!({})), Ok(Value::Null));
            wait_event(&rx, "error (model not downloaded)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("本地模型未下载")));
            assert_eq!(wait_state(&webview, |_| true).dictation.phase, DictationPhase::Idle);
            assert_eq!(invoke(&webview, "model_cancel", json!({ "id": "paraformer-zh" })), Ok(Value::Null));
            wait_event(&rx, "error (nothing to cancel)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("没有在下载")));
            assert_eq!(invoke(&webview, "model_remove", json!({ "id": "paraformer-zh" })), Ok(Value::Null));
            wait_event(&rx, "models (after remove)", |e| e["type"] == "models");
            assert_eq!(invoke(&webview, "model_download", json!({ "id": "ghost" })), Ok(Value::Null));
            wait_event(&rx, "error (unknown id)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("目录中没有 ghost")));
            assert!(!models_root.join("paraformer-zh").exists(), "nothing was downloaded");
            // The manual download (docs/dictation.md §10): a card names its folder and the public
            // addresses of its files; an import of an empty folder names every file as missing.
            let st = wait_state(&webview, |_| true);
            let sense = st.models.iter().find(|m| m.id == "sense-voice-small").unwrap();
            assert_eq!(std::path::Path::new(&sense.dir), models_root.join("sense-voice-small"));
            assert_eq!(sense.files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["model.int8.onnx", "tokens.txt"]);
            assert!(
                sense
                    .files
                    .iter()
                    .all(|f| f.urls.len() == 2 && f.urls[0].starts_with("https://huggingface.co/") && f.urls[1].starts_with("https://hf-mirror.com/")),
                "{:?}",
                sense.files
            );
            assert_eq!(invoke(&webview, "model_import", json!({ "id": "sense-voice-small" })), Ok(Value::Null));
            let ev = wait_event(&rx, "models (import incomplete)", |e| e["type"] == "models" && e["models"][2]["state"]["kind"] == "import_incomplete");
            assert_eq!(ev["models"][2]["state"]["missing"], json!(["model.int8.onnx", "tokens.txt"]));
            assert_eq!(ev["models"][2]["state"]["mismatched"], json!([]));
            assert!(!models_root.join("sense-voice-small").exists(), "an import only reads");
            // Back to the remote endpoint: the selection is gone from the status, nothing active.
            assert_eq!(invoke(&webview, "settings_set_engines", json!({ "engines": fake_engines() })), Ok(Value::Null));
            let st = wait_state(&webview, |s| s.engines.asr_provider == voltip_core::ProviderId::Custom);
            assert_eq!(st.engines.local_model, None);
            wait_state(&webview, |s| s.models.iter().all(|m| !m.active));
        }));
        webview.close().unwrap();
        outcome
    });
    app.run(|_, _| {});
    if let Err(panic) = driver.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}

/// The live preview (docs/dictation.md §11) through the command layer on the mock runtime: the
/// core's fakes plus a scripted streaming session and a library whose streaming model is
/// installed. `engines.live_ready` is true, `dictation_start` produces `listening` events whose
/// `phase.live` carries partials and a committed segment, tagged with the local model as their
/// source (§11.10), `dictation_stop` produces a `processing` event with `preview`, and the final
/// text is still the whole-take transcript. Turning off 服务商的实时文字 leaves the local model's
/// preview; turning off 本地模型预览 ends it.
#[test]
fn live_preview_events_carry_partials_and_the_processing_preview() {
    let dir = tempfile::tempdir().unwrap();
    let streaming = Arc::new(fakes::FakeStreaming::script());
    let ports = ShellPorts::headless(fakes::ports_live(streaming.clone()));
    let app = build_app(mock_builder(), offline_config(dir.path()), Arc::new(MemorySecretStore::new()), ShellOptions::HEADLESS, ports)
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
            let st = wait_state(&webview, |s| s.identity.is_some() && !s.models.is_empty());
            assert!(st.engines.live_ready, "streaming model installed + setting on");
            assert_eq!(
                (st.engines.live_source, st.engines.preview_source, st.engines.preview_provider),
                (Some(LiveSource::Local), Some(LiveSource::Local), None)
            );
            assert!(st.models.iter().any(|m| m.is_streaming() && m.state.is_installed()));
            assert_eq!(invoke(&webview, "dictation_start", json!({})), Ok(Value::Null));
            let ev = wait_event(&rx, "dictation/listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
            assert_eq!(ev["phase"]["ready"], false, "the first listening event precedes the device's audio");
            assert!(ev["phase"].get("live").is_none(), "no preview yet: {ev}");
            let ev = wait_event(&rx, "dictation/listening+live", |e| {
                e["type"] == "dictation" && e["phase"]["phase"] == "listening" && e["phase"].get("live").is_some()
            });
            assert_eq!(ev["phase"]["ready"], true);
            assert_eq!(ev["phase"]["live"]["current"], "你好", "the first word shows at once: {ev}");
            assert_eq!(ev["phase"]["live"]["source"], "local", "the pill names the local model: {ev}");
            assert!(ev["phase"]["live"].get("provider").is_none(), "no provider for the local model: {ev}");
            assert_eq!(ev["phase"]["live"]["committed"], json!([]));
            assert!(ev["phase"]["live"].get("degraded").is_none());
            let ev = wait_event(&rx, "dictation/listening+segment", |e| {
                e["type"] == "dictation" && e["phase"]["phase"] == "listening" && e["phase"]["live"]["committed"].as_array().is_some_and(|c| !c.is_empty())
            });
            assert_eq!(ev["phase"]["live"]["committed"][0]["text"], "你好，世界。");
            assert_eq!(ev["phase"]["live"]["committed"][0]["start_ms"], 0);
            assert_eq!(ev["phase"]["live"]["committed"][0]["end_ms"], 400);
            // The script's last word: held back at first, it goes out once its time comes, and nothing follows it.
            let st = wait_state(&webview, |s| matches!(&s.dictation.phase, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天天气"));
            assert!(matches!(&st.dictation.phase, DictationPhase::Listening { ready: true, .. }));
            assert_eq!(invoke(&webview, "dictation_stop", json!({})), Ok(Value::Null));
            let ev = wait_event(&rx, "dictation/processing", |e| e["type"] == "dictation" && e["phase"]["phase"] == "processing");
            assert_eq!(ev["phase"]["stage"], "transcribing");
            assert_eq!(ev["phase"]["preview"], "你好，世界。今天天气", "committed + current carried into processing: {ev}");
            let st = wait_state(&webview, |s| s.dictation.phase.is_terminal());
            assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == fakes::FAKE_TRANSCRIPT), "{:?}", st.dictation.phase);
            assert_eq!(streaming.opens(), 1);
            assert!(streaming.warms() >= 1);
            // §11.10: the provider's words off leave the local model's preview as it was.
            let mut off = serde_json::to_value(fake_engines()).unwrap();
            off["provider_preview"] = false.into();
            off["refine_enabled"] = false.into();
            assert_eq!(invoke(&webview, "settings_set_engines", json!({ "engines": off.clone() })), Ok(Value::Null));
            let st = wait_state(&webview, |s| !s.settings.engines.provider_preview);
            assert!(st.settings.engines.local_preview);
            assert_eq!((st.engines.live_ready, st.engines.preview_source), (true, Some(LiveSource::Local)), "the local model still previews");
            // Switching 本地模型预览 off: readiness drops, the next run has no `live`.
            off["local_preview"] = false.into();
            assert_eq!(invoke(&webview, "settings_set_engines", json!({ "engines": off })), Ok(Value::Null));
            let st = wait_state(&webview, |s| !s.engines.live_ready);
            assert!(!st.settings.engines.local_preview);
            assert_eq!(st.engines.preview_source, None);
            assert_eq!(invoke(&webview, "dictation_cancel", json!({})), Ok(Value::Null));
            wait_state(&webview, |s| s.dictation.phase == DictationPhase::Idle);
            assert_eq!(invoke(&webview, "dictation_start", json!({})), Ok(Value::Null));
            wait_event(&rx, "dictation/listening (off)", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening" && e["phase"]["ready"] == true);
            assert_eq!(invoke(&webview, "dictation_stop", json!({})), Ok(Value::Null));
            let ev = wait_event(&rx, "dictation/processing (off)", |e| e["type"] == "dictation" && e["phase"]["phase"] == "processing");
            assert!(ev["phase"].get("preview").is_none(), "no preview without live preview: {ev}");
            wait_state(&webview, |s| s.dictation.phase.is_terminal());
            assert_eq!(streaming.opens(), 1, "no second session");
        }));
        webview.close().unwrap();
        outcome
    });
    app.run(|_, _| {});
    if let Err(panic) = driver.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}

/// The pill follows the dictation phase, not the key: every phase maps to one of the pill's states and
/// `Idle` hides it. Every hotkey edge is one `HotkeyEdge` for the core's activation machine
/// (docs/dictation.md §13), stamped with the core's clock.
#[test]
fn overlay_pill_and_hotkey_edges_follow_the_dictation_contract() {
    use voltip_desktop_lib::overlay::pill_for;
    assert_eq!(pill_for(&DictationPhase::Idle), None);
    assert_eq!(pill_for(&DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false }), Some("listening"));
    assert_eq!(pill_for(&DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: true }), Some("listening"), "locked is still listening");
    assert_eq!(
        pill_for(&DictationPhase::Processing { stage: voltip_core::ProcessingStage::Refining, started_at: 1, stage_started_at: 1, preview: None }),
        Some("processing")
    );
    assert_eq!(pill_for(&DictationPhase::CANCELLED), Some("cancelled"));
    assert_eq!(pill_for(&DictationPhase::Failed { code: FailureCode::Unknown, message: "x".into(), text: None }), Some("error"));
    let done = DictationPhase::Done {
        text: "a".into(),
        raw_text: "a".into(),
        chars: 1,
        via: voltip_core::dictation::Via::Paste,
        refined: false,
        duration_ms: 1,
        asr_ms: 1,
        refine_ms: None,
        refine_failure: None,
        refine_error: None,
        mode: voltip_core::OutputMode::WholeTake,
        segments: None,
        live_error: None,
        clipboard_code: None,
        check: None,
        timing: None,
        rest: None,
    };
    assert_eq!(pill_for(&done), Some("inserted"));
    // docs/dictation.md §36: a home take's answer is a card of its own, nothing inserted.
    assert_eq!(pill_for(&voltip_core::dictation::fakes::answered(voltip_core::home::HomeAnswerKind::ActionDone)), Some("answered"));
    // docs/dictation.md §39.3: a question's answer, likewise.
    let replied = DictationPhase::Replied { question: "几点开会".into(), text: "十点。".into(), truncated: false, replacement: false, language: None };
    assert_eq!(pill_for(&replied), Some("replied"));
    let before = voltip_core::now_ms();
    for (pressed, purpose) in [(true, TakeKind::Dictation), (false, TakeKind::Edit)] {
        match voltip_desktop_lib::hotkey::edge_command(pressed, EdgeSource::Hotkey, purpose) {
            voltip_tauri_bridge::UiCommand::HotkeyEdge { pressed: p, at_ms, source: EdgeSource::Hotkey, purpose: q, chorded: false, joined: None } => {
                assert_eq!((p, q), (pressed, purpose));
                assert!(at_ms >= before && at_ms <= voltip_core::now_ms(), "stamped with the core's clock: {at_ms}");
            }
            other => panic!("{other:?}"),
        }
    }
    assert!(matches!(
        voltip_desktop_lib::cli::Remote::Toggle.command(),
        voltip_tauri_bridge::UiCommand::HotkeyEdge { pressed: true, source: EdgeSource::Cli, .. }
    ));
    assert!(matches!(voltip_desktop_lib::cli::Remote::Cancel.command(), voltip_tauri_bridge::UiCommand::DictationCancel));
}

/// Activation through the command layer (docs/dictation.md §13): `hotkey_edge` carries the key,
/// `settings_set_activation` the mode. Hold: press → `listening`, release → `processing` → `done`.
/// Toggle: the release is ignored, the next press stops. Hold-or-toggle: a short press locks and
/// `phase.locked` is on the bus, the next press stops. Bad arguments are refused at the IPC layer
/// and an out-of-range timing by the core.
#[test]
fn hotkey_edges_run_hold_toggle_and_lock_flows_through_the_command_layer() {
    with_running_app(|_, webview, rx| {
        let st = wait_state(webview, |s| s.identity.is_some());
        assert_eq!(
            (st.settings.activation, st.settings.hold_threshold_ms, st.settings.extra_recording_ms),
            (Activation::Hold, 300, voltip_core::DEFAULT_EXTRA_RECORDING_MS)
        );
        let edge = |pressed: bool, source: &str| json!({ "pressed": pressed, "atMs": voltip_core::now_ms(), "source": source });

        // hold
        assert_eq!(invoke(webview, "hotkey_edge", edge(true, "hotkey")), Ok(Value::Null));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert!(matches!(st.dictation.phase, DictationPhase::Listening { locked: false, .. }));
        let ev = wait_event(rx, "dictation/listening", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        assert_eq!(ev["phase"]["locked"], false, "the lock flag is on the wire: {ev}");
        assert_eq!(invoke(webview, "hotkey_edge", edge(false, "hotkey")), Ok(Value::Null));
        wait_event(rx, "dictation/processing", |e| e["type"] == "dictation" && e["phase"]["phase"] == "processing");
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == fakes::FAKE_TRANSCRIPT), "{:?}", st.dictation.phase);
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        // toggle
        assert_eq!(
            invoke(webview, "settings_set_activation", json!({ "activation": "toggle", "holdThresholdMs": 300, "extraRecordingMs": 0 })),
            Ok(Value::Null)
        );
        wait_state(webview, |s| s.settings.activation == Activation::Toggle);
        wait_event(rx, "settings (toggle)", |e| e["type"] == "settings" && e["activation"] == "toggle");
        assert_eq!(invoke(webview, "hotkey_edge", edge(true, "hotkey")), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "hotkey_edge", edge(false, "hotkey")), Ok(Value::Null));
        std::thread::sleep(Duration::from_millis(200));
        assert!(matches!(core_state(webview).dictation.phase, DictationPhase::Listening { .. }), "a release does not stop a toggle run");
        assert_eq!(invoke(webview, "hotkey_edge", edge(true, "hotkey")), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        // hold_or_toggle: tap → locked, next press → stop; `at_ms` defaults to now, `source` to `ui`.
        // The threshold is the maximum so a slow test runner cannot turn the tap into a long press.
        assert_eq!(
            invoke(webview, "settings_set_activation", json!({ "activation": "hold_or_toggle", "holdThresholdMs": 5000, "extraRecordingMs": 0 })),
            Ok(Value::Null)
        );
        let st = wait_state(webview, |s| s.settings.activation == Activation::HoldOrToggle);
        assert_eq!(st.settings.hold_threshold_ms, 5000);
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true })), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": false })), Ok(Value::Null));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { locked: true, .. }));
        assert_eq!(st.dictation.session, 3);
        let ev =
            wait_event(rx, "dictation/listening+locked", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening" && e["phase"]["locked"] == true);
        assert_eq!(ev["session"], 3);
        assert_eq!(invoke(webview, "hotkey_edge", edge(true, "cli")), Ok(Value::Null), "a CLI press stops the locked run");
        wait_state(webview, |s| s.dictation.phase.is_terminal());
        wait_state(webview, |s| s.history_recent.len() == 3);

        // Refusals: IPC-level for shapes, core-level for ranges (and the saved mode is untouched).
        for bad in [json!({}), json!({ "pressed": "yes" }), json!({ "pressed": true, "source": "mouse" })] {
            assert!(invoke(webview, "hotkey_edge", bad.clone()).is_err(), "{bad}");
        }
        for bad in [json!({}), json!({ "activation": "press", "holdThresholdMs": 300, "extraRecordingMs": 0 }), json!({ "activation": "hold" })] {
            assert!(invoke(webview, "settings_set_activation", bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(
            invoke(webview, "settings_set_activation", json!({ "activation": "hold", "holdThresholdMs": 300, "extraRecordingMs": 5001 })),
            Ok(Value::Null)
        );
        let ev = wait_event(rx, "error (range)", |e| e["type"] == "error");
        assert!(ev["message"].as_str().unwrap().contains("activation"), "{ev}");
        assert_eq!(core_state(webview).settings.activation, Activation::HoldOrToggle);
    });
}

/// A voice edit (docs/dictation.md §19) through the command layer, on fakes whose foreground
/// application has a selection and whose LLM rewrites it: `hotkey_edge` with `purpose: edit`
/// starts an edit take (`kind: edit` on the bus, the selection copied at the press), the release
/// runs ASR → edit → paste, and the history entry carries the instruction and the original. A
/// second `voltip --edit-toggle` pair runs another one; an unknown purpose is an IPC error and an
/// edge without one is still a dictation.
#[test]
fn an_edit_edge_rewrites_the_selection_through_the_command_layer() {
    const SELECTION: &str = "大家好，会议改到周四十点哈";
    const INSTRUCTION: &str = "改得更正式";
    const REWRITE: &str = "各位同事：会议改至周四上午十点。";
    let injector = Arc::new(fakes::FakeInjector::paste().with_selection(SELECTION));
    let refiner = Arc::new(fakes::FakeRefiner::ok(REWRITE));
    let ports =
        fakes::ports_with(Arc::new(fakes::FakeAudio::speech()), Arc::new(fakes::FakeTranscriber::ok(INSTRUCTION)), Some(refiner.clone()), injector.clone());
    with_running_app_on(ports, move |app, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let edge = |pressed: bool| json!({ "pressed": pressed, "source": "hotkey", "purpose": "edit" });
        assert_eq!(invoke(webview, "hotkey_edge", edge(true)), Ok(Value::Null));
        let ev = wait_event(rx, "dictation/listening (edit)", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
        assert_eq!(ev["kind"], "edit", "{ev}");
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.kind == TakeKind::Edit);
        assert_eq!(invoke(webview, "hotkey_edge", edge(false)), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == REWRITE), "{:?}", st.dictation.phase);
        assert_eq!(st.dictation.kind, TakeKind::Edit);
        let ev = wait_event(rx, "history (edit)", |e| e["type"] == "history" && e["recent"].as_array().is_some_and(|a| a.len() == 1));
        assert_eq!(ev["recent"][0]["kind"], "edit");
        assert_eq!(ev["recent"][0]["edit"], json!({ "instruction": INSTRUCTION, "selection": SELECTION }));
        assert_eq!(ev["recent"][0]["text"], REWRITE);
        assert_eq!(injector.copies(), vec![vec![voltip_core::Modifier::Ctrl, voltip_core::Modifier::Alt]], "Ctrl+Alt+E's held modifiers");
        assert_eq!(injector.injected(), vec![REWRITE.to_owned()]);
        assert_eq!(refiner.edits(), vec![(SELECTION.to_owned(), INSTRUCTION.to_owned(), Vec::new())]);
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        // `voltip --edit-toggle` twice: a CLI edge copies at once (no key, no modifiers) and toggles.
        let argv = |a: &[&str]| std::iter::once("voltip").chain(a.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
        voltip_desktop_lib::on_second_instance(app, &argv(&["--edit-toggle"]));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.session == 2);
        assert_eq!(core_state(webview).dictation.kind, TakeKind::Edit);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--edit-toggle"]));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal() && s.history_recent.len() == 2);
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { text, .. } if text == REWRITE), "{:?}", st.dictation.phase);
        assert_eq!(injector.copies().last(), Some(&Vec::new()));
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        // Shapes: an unknown purpose is refused before the core; no purpose is a dictation.
        assert!(invoke(webview, "hotkey_edge", json!({ "pressed": true, "purpose": "rewrite" })).is_err());
        assert_eq!(invoke(webview, "hotkey_edge", json!({ "pressed": true })), Ok(Value::Null));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }) && s.dictation.session == 3);
        assert_eq!(st.dictation.kind, TakeKind::Dictation);
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert_eq!(injector.copies().len(), 2, "no copy for a dictation");
    });
}

/// What the running instance does with a second `voltip` invocation's arguments (the
/// single-instance plugin hands them over): `--toggle` is a CLI key edge (start; stop), `--cancel`
/// discards, anything else only brings the main window forward.
#[test]
fn a_second_instance_forwards_toggle_and_cancel_to_the_running_core() {
    with_running_app(|app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let argv = |a: &[&str]| std::iter::once("voltip").chain(a.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
        voltip_desktop_lib::on_second_instance(app, &argv(&["--toggle"]));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(st.dictation.session, 1);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--cancel"]));
        assert!(matches!(wait_state(webview, |s| s.dictation.phase.is_terminal()).dictation.phase, DictationPhase::Cancelled { .. }));
        voltip_desktop_lib::on_second_instance(app, &argv(&["--toggle"]));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }) && s.dictation.session == 2);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--toggle"]));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(st.dictation.phase, DictationPhase::Done { .. }), "{:?}", st.dictation.phase);
        // A plain relaunch (or garbage) touches the window only; the core sees nothing.
        voltip_desktop_lib::on_second_instance(app, &argv(&[]));
        voltip_desktop_lib::on_second_instance(app, &argv(&["--bogus"]));
        std::thread::sleep(Duration::from_millis(100));
        assert!(core_state(webview).dictation.phase.is_terminal(), "still in the dwell: nothing was dispatched");
        assert_eq!(voltip_desktop_lib::MAIN_WINDOW, "main");
        assert_eq!(
            ShellOptions::PRODUCTION.hidden(true),
            ShellOptions { global_hotkey: true, start_hidden: true, login_start: false, opens_folders: true, shows_notices: true, owns_windows: true }
        );
        const { assert!(!ShellOptions::HEADLESS.start_hidden && !ShellOptions::PRODUCTION.start_hidden) };
        // The tests call every command: on the mock runtime no folder opens on the desktop.
        const { assert!(!ShellOptions::HEADLESS.opens_folders) };
        // Nor does the keychain notice (docs/dictation.md §34): a test run keeps its process.
        const { assert!(!ShellOptions::HEADLESS.shows_notices) };
    });
}

// ---------------- the home take (docs/dictation.md §36) ----------------

/// The user's Home Assistant: a placeholder address on the local network, and a token.
const HOME_URL: &str = "http://192.168.1.20:8123";
const HOME_TOKEN: &str = "example-home-token";
/// Two presses of a real key are never closer than the activation machine's debounce and release
/// grace (`voltip_core::dictation::activation`, 30 ms and 50 ms), as in `voltip-core`'s tests.
const EDGE_GAP: Duration = Duration::from_millis(60);

/// A home with a living room, a lamp called by an alias, and a sensor nobody named.
fn home_names() -> voltip_core::home::HomeNames {
    use voltip_core::home::{HomeArea, HomeEntity, HomeNames};
    HomeNames {
        areas: vec![HomeArea { name: "客厅".into(), aliases: vec!["起居室".into()] }],
        devices: Vec::new(),
        entities: vec![
            HomeEntity { domain: "light".into(), original_name: Some("Ceiling Light".into()), aliases: vec!["猪灯".into()], ..HomeEntity::default() },
            HomeEntity { domain: "sensor".into(), original_name: Some("Temperature".into()), ..HomeEntity::default() },
        ],
    }
}

/// docs/dictation.md §36: the home chord is saved through its own command — none by default, a
/// chord canonicalised and echoed as `settings`, refused when it is one of the other chords (which
/// refuse it in turn), `null` assigns none, a non-string is refused at the IPC layer.
#[test]
fn settings_set_home_hotkey_persists_and_the_five_chords_stay_apart() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(core_state(webview).settings.home_hotkey, None, "none by default");
        assert_eq!(invoke(webview, "settings_set_home_hotkey", json!({ "hotkey": "control + alt + h" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.home_hotkey.as_deref() == Some("Ctrl+Alt+H"));
        wait_event(rx, "settings (home chord)", |e| e["type"] == "settings" && e["home_hotkey"] == "Ctrl+Alt+H");
        for (bad, needle) in [("H", "至少需要一个修饰键"), ("Ctrl+Alt+Space", "已用作听写快捷键"), ("Ctrl+Alt+E", "已用作「语音编辑」的快捷键")]
        {
            assert_eq!(invoke(webview, "settings_set_home_hotkey", json!({ "hotkey": bad })), Ok(Value::Null), "{bad}");
            let ev = wait_event(rx, "error (home chord)", |e| e["type"] == "error");
            assert!(ev["message"].as_str().is_some_and(|m| m.contains(needle)), "{bad}: {ev}");
            assert_eq!(core_state(webview).settings.home_hotkey.as_deref(), Some("Ctrl+Alt+H"), "{bad}");
        }
        assert_eq!(invoke(webview, "settings_set_copy_last_hotkey", json!({ "hotkey": "Ctrl+Alt+H" })), Ok(Value::Null));
        let ev = wait_event(rx, "error (copy-last chord = home chord)", |e| e["type"] == "error");
        assert!(ev["message"].as_str().is_some_and(|m| m.contains("已用作「家居」的快捷键")), "{ev}");
        assert_eq!(invoke(webview, "settings_set_home_hotkey", json!({ "hotkey": null })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.home_hotkey.is_none());
        assert_eq!(st.settings.copy_last_hotkey, None, "the refused change did not land");
        assert!(invoke(webview, "settings_set_home_hotkey", json!({ "hotkey": 5 })).is_err());
    });
}

/// docs/dictation.md §36, through the command layer on a fake Home Assistant: 测试连接 answers with
/// a reason before any request (no address, plain http off the local network, no token) and with
/// Home Assistant's version once it signs in with the form's token, which it never stores.
/// `settings_set_home` saves the address tidy with the pipeline and the token for the keychain,
/// and the names are read with them; `home_sync_names` reads them again, and is refused while
/// nothing is set up. An address off the local network over plain http saves nothing, `null`
/// keeps the token, `""` removes it. The token never reaches the state.
#[test]
fn home_settings_the_token_probe_and_name_sync_run_through_the_command_layer() {
    let home = Arc::new(fakes::FakeHome::action_done("好的").with_names(home_names()));
    let port = home.clone();
    run_app(
        None,
        fakes::ports(),
        move |cfg| cfg.home = Some(port),
        move |_, webview, rx| {
            let st = wait_state(webview, |s| s.identity.is_some());
            assert_eq!((&st.settings.home, &st.home), (&voltip_core::HomeSettings::default(), &voltip_core::ui::HomeStatus::default()));
            let probe = |args: Value| {
                assert_eq!(invoke(webview, "home_probe", args), Ok(Value::Null));
                wait_event(rx, "home_probe", |e| e["type"] == "home_probe")
            };
            assert_eq!(probe(json!({}))["reason"], "url_missing");
            assert_eq!(probe(json!({ "url": "http://203.0.113.7:8123", "token": HOME_TOKEN }))["reason"], "plain_http");
            assert_eq!(probe(json!({ "url": HOME_URL, "token": null, "pipeline": null }))["reason"], "token_missing");
            let ok = probe(json!({ "url": HOME_URL, "token": HOME_TOKEN }));
            assert_eq!((ok["result"].as_str(), ok["version"].as_str()), (Some("ok"), Some(fakes::FAKE_HOME_VERSION)), "{ok}");
            assert_eq!(home.probes().iter().map(|c| (c.url.clone(), c.token.clone())).collect::<Vec<_>>(), [(HOME_URL.to_owned(), HOME_TOKEN.to_owned())]);
            assert!(!core_state(webview).home.token_saved, "a probe stores no token");

            assert_eq!(invoke(webview, "home_sync_names", json!({})), Ok(Value::Null));
            let ev = wait_event(rx, "error (nothing set up)", |e| e["type"] == "error");
            assert!(ev["message"].as_str().is_some_and(|m| m.contains("没有设置 Home Assistant")), "{ev}");

            assert_eq!(
                invoke(webview, "settings_set_home", json!({ "url": format!(" {HOME_URL}/ "), "pipeline": " 01hx3k9 ", "token": HOME_TOKEN })),
                Ok(Value::Null)
            );
            let st = wait_state(webview, |s| s.home.token_saved && s.home.synced_at_ms.is_some());
            assert_eq!(st.settings.home, voltip_core::HomeSettings { url: Some(HOME_URL.into()), pipeline: Some("01hx3k9".into()) }, "saved tidy");
            let terms = u32::try_from(voltip_core::home::term_pack(&home_names()).len()).unwrap();
            assert_eq!((st.home.names_count, st.home.error), (terms, None));
            assert!(terms > 0);
            wait_event(rx, "settings (home)", |e| e["type"] == "settings" && e["home"]["url"] == HOME_URL);
            wait_event(rx, "home (synced)", |e| e["type"] == "home" && e["token_saved"] == true && e["names_count"] == terms);
            let read = |n: usize| home.name_reads().get(n).map(|c| (c.url.clone(), c.token.clone(), c.pipeline.clone()));
            assert_eq!(read(0), Some((HOME_URL.to_owned(), HOME_TOKEN.to_owned(), Some("01hx3k9".to_owned()))), "the token went to the keychain and came back");
            assert_eq!(invoke(webview, "home_sync_names", json!({})), Ok(Value::Null));
            wait_for(|| read(1).map(|_| ()));

            assert_eq!(invoke(webview, "settings_set_home", json!({ "url": "http://ha.example.com:8123", "pipeline": null, "token": null })), Ok(Value::Null));
            let ev = wait_event(rx, "error (plain http)", |e| e["type"] == "error");
            assert!(ev["message"].as_str().is_some_and(|m| m.starts_with("home.url:")), "{ev}");
            assert_eq!(core_state(webview).settings.home.url.as_deref(), Some(HOME_URL), "nothing saved");
            assert_eq!(invoke(webview, "settings_set_home", json!({ "url": HOME_URL, "pipeline": null, "token": null })), Ok(Value::Null));
            let st = wait_state(webview, |s| s.settings.home.pipeline.is_none());
            assert!(st.home.token_saved, "null keeps the saved token");
            assert!(!serde_json::to_string(&st).unwrap().contains(HOME_TOKEN), "the token never reaches the state");
            assert_eq!(invoke(webview, "settings_set_home", json!({ "url": HOME_URL, "pipeline": null, "token": "" })), Ok(Value::Null));
            let st = wait_state(webview, |s| !s.home.token_saved);
            assert_eq!(st.home, voltip_core::ui::HomeStatus::default(), "no token, no names");
            assert!(invoke(webview, "settings_set_home", json!({ "url": 8123, "pipeline": null, "token": null })).is_err(), "an address is text");
        },
    );
}

/// docs/dictation.md §36, through the command layer: without a Home Assistant the home key's press
/// is refused at once (`home_unavailable`) and no microphone opens. Once one is set up through
/// `settings_set_home`, the press (`purpose: home`) records a take (`kind: home` on the bus) and
/// the release hands the command to Home Assistant — `commanding`, then `answered` with its
/// answer — with nothing typed and nothing written to the history. `voltip --home-toggle` twice
/// runs another one.
#[test]
fn a_home_edge_hands_the_command_to_home_assistant_through_the_command_layer() {
    const COMMAND: &str = "打开客厅灯";
    let home = Arc::new(fakes::FakeHome::action_done("已打开客厅灯"));
    let audio = Arc::new(fakes::FakeAudio::speech());
    let injector = Arc::new(fakes::FakeInjector::paste());
    let ports = fakes::ports_with(audio.clone(), Arc::new(fakes::FakeTranscriber::ok(COMMAND)), None, injector.clone());
    let port = home.clone();
    run_app(
        None,
        ports,
        move |cfg| cfg.home = Some(port),
        move |app, webview, rx| {
            wait_state(webview, |s| s.identity.is_some());
            let edge = |pressed: bool| json!({ "pressed": pressed, "source": "hotkey", "purpose": "home" });
            let refused_at = Instant::now();
            assert_eq!(invoke(webview, "hotkey_edge", edge(true)), Ok(Value::Null));
            let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
            assert!(matches!(&st.dictation.phase, DictationPhase::Failed { code: FailureCode::HomeUnavailable, .. }), "{:?}", st.dictation.phase);
            assert_eq!((st.dictation.kind, audio.starts()), (TakeKind::Home, 0), "refused before the microphone opened");
            assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

            assert_eq!(invoke(webview, "settings_set_home", json!({ "url": HOME_URL, "pipeline": null, "token": HOME_TOKEN })), Ok(Value::Null));
            wait_state(webview, |s| s.home.token_saved);
            // The key's next press comes no sooner than a real key's could: the activation machine
            // drops a press within its debounce of the one before.
            std::thread::sleep(EDGE_GAP.saturating_sub(refused_at.elapsed()));
            assert_eq!(invoke(webview, "hotkey_edge", edge(true)), Ok(Value::Null));
            let ev = wait_event(rx, "dictation/listening (home)", |e| e["type"] == "dictation" && e["phase"]["phase"] == "listening");
            assert_eq!(ev["kind"], "home", "{ev}");
            wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.kind == TakeKind::Home);
            assert_eq!(invoke(webview, "hotkey_edge", edge(false)), Ok(Value::Null));
            wait_event(rx, "dictation/commanding", |e| e["type"] == "dictation" && e["phase"]["stage"] == "commanding");
            let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
            let DictationPhase::Answered { text, answer, .. } = &st.dictation.phase else { panic!("{:?}", st.dictation.phase) };
            assert_eq!((text.as_str(), answer.speech.as_deref()), (COMMAND, Some("已打开客厅灯")));
            assert_eq!(home.requests().iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), [COMMAND]);
            assert_eq!(home.connections()[0].url, HOME_URL);
            assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

            // `voltip --home-toggle` twice: a CLI press starts the take, the next one hands it over.
            let argv = |a: &[&str]| std::iter::once("voltip").chain(a.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
            voltip_desktop_lib::on_second_instance(app, &argv(&["--home-toggle"]));
            wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.kind == TakeKind::Home);
            voltip_desktop_lib::on_second_instance(app, &argv(&["--home-toggle"]));
            let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Answered { .. }));
            assert_eq!(home.requests().len(), 2);
            assert!(injector.injected().is_empty(), "nothing is typed");
            assert!(st.history_recent.is_empty() && st.history_total == 0, "nothing is written to the history");
        },
    );
}

/// The settings of the translation, the question and the pill (docs/dictation.md §39) through the
/// command layer: named arguments arrive as the page sends them, each lands in `settings`, an
/// unknown name is refused at the IPC layer, and a refusal of the core is an `error` event.
#[test]
fn the_translation_question_and_pill_settings_persist_through_the_command_layer() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "settings_set_solo_key", json!({ "key": "right_ctrl" })), Ok(Value::Null));
        let keys = json!({ "translateCombo": "right_shift", "askCombo": null, "translateHotkey": "alt+control+t", "askHotkey": "Ctrl+Alt+A" });
        assert_eq!(invoke(webview, "settings_set_mode_keys", keys), Ok(Value::Null));
        let st = wait_state(webview, |s| s.settings.translate_combo.is_some());
        assert_eq!((st.settings.translate_combo, st.settings.ask_combo), (Some(voltip_core::SoloCombo::RightShift), None));
        assert_eq!((st.settings.translate_hotkey.as_deref(), st.settings.ask_hotkey.as_deref()), (Some("Ctrl+Alt+T"), Some("Ctrl+Alt+A")));
        assert!(invoke(webview, "settings_set_mode_keys", json!({ "translateCombo": "caps_lock" })).is_err());

        assert_eq!(invoke(webview, "settings_set_translate_targets", json!({ "targets": ["en", "ja"], "current": "en" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.translate_targets == ["en", "ja"] && s.settings.translate_target == "en");
        assert_eq!(invoke(webview, "translate_target_set", json!({ "target": "ja" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.translate_target == "ja");
        wait_event(rx, "settings (target)", |e| e["type"] == "settings" && e["translate_target"] == "ja");

        for (wave, surface) in [("dots", "dark"), ("prism", "ink")] {
            let style = json!({ "layout": "minimal", "wave": wave, "color": "#12ab34", "surface": surface, "size": "large", "text": "off" });
            assert_eq!(invoke(webview, "settings_set_overlay_style", json!({ "style": style })), Ok(Value::Null));
            wait_state(webview, |s| serde_json::to_value(s.settings.overlay_style).unwrap() == style);
        }

        // This shell has named no keys to recommend, and nothing is recording: both are said.
        assert_eq!(invoke(webview, "settings_apply_recommended_keys", json!({})), Ok(Value::Null));
        wait_event(rx, "error (no recommended keys)", |e| e["type"] == "error");
        assert_eq!(invoke(webview, "take_switch_kind", json!({ "kind": "ask" })), Ok(Value::Null));
        wait_event(rx, "error (nothing recording)", |e| e["type"] == "error");
        assert!(invoke(webview, "take_switch_kind", json!({ "kind": "sing" })).is_err());
    });
}

/// docs/dictation.md §39: `voltip --translate-toggle` twice records and inserts a translation; a
/// recording the pill turns into a question keeps going, and its answer stays on screen as
/// `replied` until it is closed. 插入 pastes that answer and nothing else, and without an answer
/// it is refused.
#[test]
fn a_translation_and_a_question_run_through_the_command_layer() {
    const ANSWER: &str = "十点开会。";
    let audio = Arc::new(fakes::FakeAudio::speech());
    let injector = Arc::new(fakes::FakeInjector::paste());
    let refiner = Arc::new(fakes::FakeRefiner::ok(ANSWER));
    let ports = fakes::ports_with(audio.clone(), Arc::new(fakes::FakeTranscriber::ok("几点开会")), Some(refiner), injector.clone());
    with_running_app_on(ports, move |app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let argv = |a: &[&str]| std::iter::once("voltip").chain(a.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
        let recording = |kind: TakeKind| {
            wait_state(webview, move |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.kind == kind)
        };
        assert_eq!(invoke(webview, "ask_insert", json!({})), Ok(json!({ "kind": "failed", "reason": "invalid" })), "no answer on screen");
        voltip_desktop_lib::on_second_instance(app, &argv(&["--translate-toggle"]));
        recording(TakeKind::Translate);
        std::thread::sleep(EDGE_GAP);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--translate-toggle"]));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Done { .. }));
        assert_eq!(st.dictation.kind, TakeKind::Translate);
        assert_eq!(injector.injected().len(), 1, "the translation is inserted");
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        std::thread::sleep(EDGE_GAP);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--toggle"]));
        let session = recording(TakeKind::Dictation).dictation.session;
        assert_eq!(invoke(webview, "take_switch_kind", json!({ "kind": "ask" })), Ok(Value::Null));
        assert_eq!(recording(TakeKind::Ask).dictation.session, session, "the same take");
        assert_eq!(audio.starts(), 2, "one microphone per take");
        std::thread::sleep(EDGE_GAP);
        voltip_desktop_lib::on_second_instance(app, &argv(&["--ask-toggle"]));
        let st = wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Replied { .. }));
        let DictationPhase::Replied { question, text, .. } = &st.dictation.phase else { unreachable!() };
        assert_eq!((question.as_str(), text.as_str()), ("几点开会", ANSWER));
        assert_eq!(injector.injected().len(), 1, "an answer is not inserted by itself");
        let outcome = invoke(webview, "ask_insert", json!({})).unwrap();
        assert_ne!(outcome, json!({ "kind": "failed", "reason": "invalid" }), "the answer is what goes to the paste path");

        // The history lists each kind on its own.
        wait_state(webview, |s| s.history_total == 2);
        for (kind, raw) in [("translate", "几点开会"), ("ask", "几点开会")] {
            let page = invoke(webview, "history_query", json!({ "kind": kind, "limit": 10 })).unwrap();
            assert_eq!((&page["matching"], &page["total"]), (&json!(1), &json!(2)), "{page}");
            assert_eq!((&page["entries"][0]["kind"], &page["entries"][0]["raw_text"]), (&json!(kind), &json!(raw)));
        }
    });
}

/// 「替换原文」 was pressed after another application had come to the front: the rewrite was pasted
/// there, and the card closed as if the original had been replaced. It goes into the application
/// the text was selected in and nowhere else; an ordinary answer still goes into the window in front.
#[test]
fn regression_a_held_rewrite_goes_only_into_the_application_it_came_from() {
    const REWRITE: &str = "劳驾，下周一给我回复。";
    let injector = Arc::new(fakes::FakeInjector::paste().with_selection("下周一给我回复"));
    let refiner = Arc::new(fakes::FakeRefiner::ok(REWRITE).replacing());
    let probe = Arc::new(fakes::FakeProbe::app("winword", "Word", None));
    let mut ports =
        fakes::ports_with(Arc::new(fakes::FakeAudio::speech()), Arc::new(fakes::FakeTranscriber::ok("语气会不会太重")), Some(refiner), injector.clone());
    ports.probe = Some(probe.clone());
    with_running_app_on(ports, move |app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let ask = |app: &AppHandle<MockRuntime>| {
            voltip_desktop_lib::on_second_instance(app, &["voltip".to_owned(), "--ask-toggle".to_owned()]);
        };
        ask(app);
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }) && s.dictation.context.is_some());
        std::thread::sleep(EDGE_GAP);
        ask(app);
        wait_state(webview, |s| matches!(&s.dictation.phase, DictationPhase::Replied { text, replacement: true, .. } if text == REWRITE));
        assert!(injector.injected().is_empty(), "the rewrite waits for the user");

        probe.set_app("slack", "Slack", None);
        assert_eq!(invoke(webview, "ask_insert", json!({})), Ok(json!({ "kind": "copied", "reason": "target_changed" })));
        assert!(injector.injected().is_empty(), "nothing is written into the other application");
        assert_eq!(injector.clipboard_copies().last().map(String::as_str), Some(REWRITE));

        probe.set_app("winword", "Word", None);
        assert_eq!(invoke(webview, "ask_insert", json!({})), Ok(json!({ "kind": "pasted" })));
        assert_eq!(injector.injected(), [REWRITE]);
    });
}

/// The icons of the applications in the history (docs/dictation.md §18.12) through the command
/// layer: a take in Code has the icon asked for, `app_icons` answers it as a data URL for the ids
/// the history names, and clearing the history takes it away.
#[test]
fn app_icons_answers_for_the_applications_of_the_history() {
    let source = fakes::FakeIcons::new();
    for id in ["code", "bank"] {
        source.set(id, fakes::png_icon([255, 0, 0, 255]));
    }
    let probe = Arc::new(fakes::FakeProbe::app("Code.exe", "Code", None));
    probe.set_window(Some(42));
    let port = source.clone();
    run_app(
        None,
        DictationPorts { probe: Some(probe), ..fakes::ports() },
        move |cfg| cfg.app_icons = Some(voltip_core::app_icons::AppIcons::new(&cfg.data_dir, port)),
        move |_, webview, _| {
            wait_state(webview, |s| s.identity.is_some());
            let ask = || invoke(webview, "app_icons", json!({ "ids": ["code", "bank", ""] })).unwrap();
            assert_eq!(ask(), json!({}), "the history names none of them");
            assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
            wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
            assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.history_recent.len() == 1);
            let answer = ask();
            assert_eq!(answer.as_object().map(|icons| icons.len()), Some(1), "{answer}");
            assert!(answer["code"].as_str().is_some_and(|url| url.starts_with("data:image/png;base64,iVBOR")), "{answer}");
            assert_eq!(source.asked(), [("code".to_owned(), Some(42))]);
            assert_eq!(invoke(webview, "history_clear", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.history_total == 0);
            assert_eq!(ask(), json!({}));
            assert!(invoke(webview, "app_icons", json!({})).is_err(), "the ids are required");
        },
    );
}

/// The shell's own lookup answers through the same command: an application it finds no icon of is
/// left out.
#[test]
fn an_application_without_an_icon_is_left_out() {
    use voltip_core::app_icons::AppIconSource as _;
    assert_eq!(voltip_desktop_lib::app_icons::SystemIcons.icon("dev.voltip.no-such-app", None), Ok(None));
    let probe = Arc::new(fakes::FakeProbe::app("dev.voltip.no-such-app", "Nothing", None));
    run_app(
        None,
        DictationPorts { probe: Some(probe), ..fakes::ports() },
        |cfg| cfg.app_icons = Some(voltip_desktop_lib::app_icons::kept_in(&cfg.data_dir)),
        |_, webview, _| {
            wait_state(webview, |s| s.identity.is_some());
            assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
            wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
            assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
            wait_state(webview, |s| s.history_recent.len() == 1);
            let ask = || invoke(webview, "app_icons", json!({ "ids": ["dev.voltip.no-such-app"] })).unwrap();
            // `null` until this computer has answered.
            let answer = wait_for(|| Some(ask()).filter(|answer| *answer != json!({ "dev.voltip.no-such-app": null })));
            assert_eq!(answer, json!({}));
        },
    );
}

/// docs/dictation.md §36: the shell's own client (`home_client`: voltip-home over the shell's
/// network) answers 测试连接 through the command layer. An address on this computer where nothing
/// listens is reached directly and refuses: unreachable, by kind, with neither the address nor the
/// token in the answer.
#[test]
fn the_shells_home_client_answers_a_probe_without_a_home_assistant() {
    // Nobody listening: bound without `listen`, so no other test's server takes the port.
    let refusing = tokio::net::TcpSocket::new_v4().unwrap();
    refusing.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let url = format!("http://127.0.0.1:{}", refusing.local_addr().unwrap().port());
    run_app(
        None,
        fakes::ports(),
        |cfg| cfg.home = Some(voltip_desktop_lib::home_client(&cfg.network)),
        move |_, webview, rx| {
            wait_state(webview, |s| s.identity.is_some());
            assert_eq!(invoke(webview, "home_probe", json!({ "url": url, "token": HOME_TOKEN })), Ok(Value::Null));
            let ev = wait_event(rx, "home_probe", |e| e["type"] == "home_probe");
            assert_eq!((ev["result"].as_str(), ev["reason"].as_str()), (Some("failed"), Some("unreachable")), "{ev}");
            let text = ev.to_string();
            assert!(!text.contains("127.0.0.1") && !text.contains(HOME_TOKEN), "{text}");
        },
    );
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

/// The preview (`@voltip/shared/mock`) serves the built-in presets' texts from
/// `fixtures/ipc/presets-builtin.json`; this keeps that file equal to what `presets_builtin`
/// answers.
#[test]
fn builtin_preset_texts_match_the_fixture_the_preview_serves() {
    let path = repo_root().join("packages/shared/src/fixtures/ipc/presets-builtin.json");
    let expected = format!("{}\n", serde_json::to_string_pretty(&voltip_desktop_lib::dictation::builtin_preset_texts()).unwrap());
    if std::env::var_os("UPDATE_IPC_FIXTURES").is_some() {
        std::fs::write(&path, &expected).unwrap();
        return;
    }
    let actual = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    assert!(
        actual.replace("\r\n", "\n") == expected,
        "{} is stale: run UPDATE_IPC_FIXTURES=1 cargo test -p voltip-desktop --test ipc and commit the result",
        path.display()
    );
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
/// The check below is two-sided: a name here that `schema.ts` now declares fails too, so the list
/// empties itself as the TypeScript side catches up.
const PENDING_TYPESCRIPT: &[&str] = &[];

#[test]
fn command_list_matches_the_handlers_the_typescript_contract_and_the_fixtures() {
    let rust = sorted(COMMANDS.iter().map(|s| (*s).to_owned()).collect());
    assert_eq!(rust.len(), COMMANDS.len(), "COMMANDS has duplicates");
    let typescript = sorted(typescript_command_names());
    for name in &typescript {
        assert!(rust.contains(name), "schema.ts CommandArgs declares {name}, which Rust COMMANDS lacks");
    }
    let not_in_typescript: Vec<String> = rust.iter().filter(|n| !typescript.contains(n)).cloned().collect();
    assert_eq!(
        not_in_typescript,
        sorted(PENDING_TYPESCRIPT.iter().map(|s| (*s).to_owned()).collect()),
        "schema.ts CommandArgs keys != Rust COMMANDS (beyond the declared PENDING_TYPESCRIPT set)"
    );
    for name in typescript_literal_invokes() {
        assert!(rust.contains(&name), "tauri-backend.ts invokes unknown command {name}");
    }
    // Queries and streams (`QUERY_COMMANDS` in schema.ts) are not `UiCommand`s and have no fixture
    // entry: `core_state` returns the state, the audio commands enumerate / stream through a Channel.
    let mut fixture = fixture_command_names();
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
            "backup_folder_choose",
            "backup_folder_open",
            "audio_meter_start",
            "audio_meter_stop",
            "imports_state",
            "import_pick",
            "overlay_state",
            "update_status",
            "rules_export",
            "vocabulary_preview",
            "vocabulary_backtest",
            "vocabulary_suggestions",
            "vocabulary_suggestion_accept",
            "vocabulary_suggestion_undo",
            "vocabulary_suggestions_accept",
            "vocabulary_suggestions_ignore",
            "vocabulary_suggestions_undo",
            "rules_warnings",
            "recent_apps",
            "app_icons",
            "history_query",
            "history_entry",
            "history_edits",
            "history_edit",
            "dictionary_manage",
            "dictionary_entries",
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
    });
}

/// docs/dictation.md §31: the import commands reach the core. A file joins the queue, is decoded by
/// voltip-media and recognised, and its entry lands in the history; `imports_state` answers the
/// queue the `imports` events carry, with the extensions a drop takes. A missing argument or a
/// malformed id is an argument error; the built-in service, and a cloud provider without the
/// user's key (§31.4), are the core's refusals. The custom endpoint imports without a key (D20).
#[test]
fn an_import_goes_from_the_webview_into_the_history() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("讲话.wav");
        std::fs::write(&file, fakes::speech_recording(5_000).wav).unwrap();
        let queue: ImportsView = serde_json::from_value(invoke(webview, "imports_state", json!({})).unwrap()).unwrap();
        assert!(queue.available && queue.jobs.is_empty(), "{queue:?}");
        assert_eq!(queue.extensions, voltip_media::EXTENSIONS);

        let openai = json!({ "kind": "remote", "provider": "openai", "model": "whisper-1" });
        invoke(webview, "import_add", json!({ "paths": [file.to_string_lossy()], "asr": openai })).unwrap();
        let no_key = voltip_core::import::ImportError::NoOwnKey.to_string();
        wait_event(rx, "the refusal without the user's key", |e| e["type"] == "error" && e["message"] == no_key.as_str());
        assert!(core_state(webview).imports.jobs.is_empty());
        let asr = json!({ "kind": "remote", "provider": "custom", "model": voltip_core::engines::DEFAULT_ASR_MODEL });
        invoke(webview, "import_add", json!({ "paths": [file.to_string_lossy()], "asr": asr, "language": "zh" })).unwrap();
        let done = wait_state(webview, |s| s.imports.jobs.iter().any(|j| matches!(j.state, ImportState::Done { .. })));
        let job = done.imports.jobs[0].clone();
        let ImportState::Done { entry, .. } = job.state else { unreachable!() };
        assert_eq!((job.name.as_str(), job.duration_ms), ("讲话.wav", Some(5_000)));
        let entry = wait_state(webview, |s| s.history_recent.iter().any(|e| e.id == entry)).history_recent.into_iter().find(|e| e.id == entry).unwrap();
        assert_eq!(entry.file.as_ref().map(|f| f.name.as_str()), Some("讲话.wav"));
        let queue: ImportsView = serde_json::from_value(invoke(webview, "imports_state", json!({})).unwrap()).unwrap();
        assert_eq!(queue, done.imports, "the query answers what the events said");

        invoke(webview, "import_remove", json!({ "id": job.id })).unwrap();
        wait_state(webview, |s| s.imports.jobs.is_empty());
        assert!(invoke(webview, "import_cancel", json!({ "id": "not-a-uuid" })).is_err());
        assert!(invoke(webview, "import_retry", json!({})).is_err(), "the id is required");
        assert!(invoke(webview, "import_add", json!({ "paths": [] })).is_err(), "the recognition is required");
        let builtin = json!({ "kind": "remote", "provider": "builtin", "model": "" });
        invoke(webview, "import_add", json!({ "paths": [file.to_string_lossy()], "asr": builtin })).unwrap();
        let refusal = voltip_core::import::ImportError::BuiltinNotAllowed.to_string();
        wait_event(rx, "the refusal", |e| e["type"] == "error" && e["message"] == refusal.as_str());
        assert!(core_state(webview).imports.jobs.is_empty());
    });
}

/// docs/dictation.md §4.6: an import needs the token of a backup the shell opened (`expired`
/// otherwise), a malformed token or part list is an argument error, and closing a preview is always
/// accepted. The dialogs have no mock; `voltip-tauri-bridge`'s tests drive the bridge behind them.
#[test]
fn a_backup_import_needs_a_backup_the_shell_opened() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let token = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
        let parts = json!({ "history": true, "dictionary": true, "rules": true, "scenes": true, "presets": true });
        assert_eq!(
            invoke(webview, "backup_import", json!({ "token": token, "parts": parts, "mode": "merge" })),
            Ok(json!({ "kind": "failed", "code": "expired" }))
        );
        assert_eq!(invoke(webview, "backup_discard", json!({ "token": token })), Ok(Value::Null));
        assert!(invoke(webview, "backup_import", json!({ "token": "x", "parts": parts, "mode": "merge" })).is_err());
        assert!(invoke(webview, "backup_import", json!({ "token": token, "parts": parts, "mode": "append" })).is_err());
        assert!(invoke(webview, "backup_export", json!({})).is_err(), "the file name is required");
    });
}

/// docs/dictation.md §4.6.1: the automatic backups through the shell's commands. `auto_backup`
/// names the default folder; the weekly switch is saved; 打开文件夹 makes the folder (the mock
/// runtime opens no window); 恢复默认 and closing home's notice are accepted; the folder dialog
/// needs its title and the switch its value.
#[test]
fn the_automatic_backups_go_through_the_shells_commands() {
    with_running_app(|_, webview, _| {
        let st = wait_state(webview, |s| s.auto_backup.available);
        assert!(!st.auto_backup.custom && st.settings.backup.weekly);
        assert_eq!(st.auto_backup.folder, st.auto_backup.default_folder);
        assert!(st.auto_backup.folder.ends_with("backups"), "{}", st.auto_backup.folder);
        assert_eq!(invoke(webview, "settings_set_backup", json!({ "weekly": false })), Ok(Value::Null));
        wait_state(webview, |s| !s.settings.backup.weekly);
        assert_eq!(invoke(webview, "backup_folder_open", json!({})), Ok(Value::Null));
        assert!(Path::new(&st.auto_backup.folder).is_dir(), "made on the way");
        assert_eq!(invoke(webview, "backup_folder_reset", json!({})), Ok(Value::Null));
        assert_eq!(invoke(webview, "backup_notice_dismiss", json!({})), Ok(Value::Null));
        assert!(invoke(webview, "backup_folder_choose", json!({})).is_err(), "the dialog's title is required");
        assert!(invoke(webview, "settings_set_backup", json!({})).is_err());
    });
}

/// docs/dictation.md §15: the three platform queries answer on every host. On the Linux test host
/// nothing is gated (`not_applicable` throughout, `nothing_to_grant`), a request is an accepted
/// no-op, and the injection preflight is `proceed` with `checked: false`; the wire is the
/// 「粘贴到上一个窗口」 through the command layer (`paste_text`): with a probe the text goes into
/// the window that came up, an empty text and a running take are refused, and none of it writes
/// the history; without a probe (the headless wiring) the text is only copied.
#[test]
fn paste_text_pastes_into_the_window_in_front_and_refuses_while_a_take_runs() {
    let probe = Arc::new(fakes::FakeProbe::app("notepad.exe", "Notepad", None));
    let injector = Arc::new(fakes::FakeInjector::paste());
    let ports = DictationPorts { probe: Some(probe), injector: injector.clone(), ..fakes::ports() };
    // A pure Wayland session cannot name the window in front: the shell copies without waiting.
    let pure_wayland = voltip_desktop_lib::hotkey::linux_session().is_some_and(|s| s.kind == voltip_inject::SessionKind::Wayland);
    with_running_app_on(ports, move |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let answer = invoke(webview, "paste_text", json!({ "text": "你好" }));
        if pure_wayland {
            assert_eq!(answer, Ok(json!({ "kind": "copied", "reason": "no_probe" })));
        } else {
            assert_eq!(answer, Ok(json!({ "kind": "pasted" })));
            assert_eq!(injector.injected(), vec!["你好".to_owned()]);
        }
        assert_eq!(invoke(webview, "paste_text", json!({ "text": " \n" })), Ok(json!({ "kind": "failed", "reason": "invalid" })));
        assert!(invoke(webview, "paste_text", json!({})).is_err(), "text is required");
        assert!(core_state(webview).history_recent.is_empty(), "a paste writes no history");
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { .. }));
        assert_eq!(invoke(webview, "paste_text", json!({ "text": "你好" })), Ok(json!({ "kind": "failed", "reason": "busy" })));
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        assert!(injector.injected().len() <= 1, "nothing more was pasted: {:?}", injector.injected());
    });
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "paste_text", json!({ "text": "你好" })), Ok(json!({ "kind": "copied", "reason": "no_probe" })));
    });
}

/// docs/dictation.md §28, through the command layer: the result card's 复制 (`overlay_copy`) writes
/// the core's clipboard, never `navigator.clipboard`; 粘贴 (`overlay_paste`) pastes into the window
/// in front — the pill never takes the focus — and takes the history's way out of the way only
/// when Voltip itself is in front; 打开历史 (`open_history`) asks the main window for its history
/// page; none of them writes the history.
#[test]
fn the_result_card_copies_pastes_into_the_window_in_front_and_opens_the_history() {
    let probe = Arc::new(fakes::FakeProbe::app("notepad.exe", "Notepad", None));
    let injector = Arc::new(fakes::FakeInjector::paste());
    let ports = DictationPorts { probe: Some(probe.clone()), injector: injector.clone(), ..fakes::ports() };
    let pure_wayland = voltip_desktop_lib::hotkey::linux_session().is_some_and(|s| s.kind == voltip_inject::SessionKind::Wayland);
    with_running_app_on(ports, move |app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "overlay_copy", json!({ "text": "留下的文字" })), Ok(Value::Null));
        assert_eq!(injector.clipboard_copies(), vec!["留下的文字".to_owned()]);
        assert!(invoke(webview, "overlay_copy", json!({ "text": " \n" })).is_err(), "nothing to copy");
        assert!(invoke(webview, "overlay_copy", json!({})).is_err(), "text is required");
        let answer = invoke(webview, "overlay_paste", json!({ "text": "你好" }));
        if pure_wayland {
            assert_eq!(answer, Ok(json!({ "kind": "copied", "reason": "no_probe" })));
        } else {
            assert_eq!(answer, Ok(json!({ "kind": "pasted" })));
            assert_eq!(injector.injected(), vec!["你好".to_owned()]);
            // Voltip in front (macOS activates it when the pill is clicked): the history's way, which
            // waits for another window and copies when none comes up.
            probe.set_nothing();
            assert_eq!(invoke(webview, "overlay_paste", json!({ "text": "你好" })), Ok(json!({ "kind": "copied", "reason": "timeout" })));
            assert_eq!(injector.injected().len(), 1, "nothing more was pasted");
        }
        assert_eq!(invoke(webview, "overlay_paste", json!({ "text": " " })), Ok(json!({ "kind": "failed", "reason": "invalid" })));
        let (tx, requests) = mpsc::channel::<String>();
        app.listen_any("voltip://tray", move |ev| {
            let _ = tx.send(ev.payload().to_owned());
        });
        assert_eq!(invoke(webview, "open_history", json!({})), Ok(Value::Null));
        let request: Value = serde_json::from_str(&requests.recv_timeout(STEP_TIMEOUT).expect("the main window is asked")).unwrap();
        assert_eq!(request, json!({ "action": "history" }));
        assert!(core_state(webview).history_recent.is_empty(), "the card's buttons write no history");
    });
}

/// docs/dictation.md §28 (D8), through the command layer: the desktop shows result cards, so a
/// failure that kept its text stays past its dwell until 关闭 (`dictation_dismiss` for its take); a
/// dismiss with nothing on screen, or for another take, changes nothing. `voltip --copy-last` (and
/// the tray's entry and the hotkey) put the newest result on the clipboard.
#[test]
fn a_result_card_stays_until_it_is_dismissed_and_the_last_result_is_copied() {
    let injector = Arc::new(fakes::FakeInjector::err("denied"));
    let ports = DictationPorts { injector: injector.clone(), ..fakes::ports() };
    with_running_app_on(ports, move |app, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(invoke(webview, "dictation_dismiss", json!({ "session": 0 })), Ok(Value::Null), "nothing to dismiss is no error");
        assert!(invoke(webview, "dictation_dismiss", json!({})).is_err(), "the take is named");
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Failed { text: Some(text), .. } if text == fakes::FAKE_TRANSCRIPT), "{:?}", st.dictation.phase);
        // A dismiss for another take (a 粘贴 that answered late) leaves this card.
        let session = st.dictation.session;
        assert_eq!(invoke(webview, "dictation_dismiss", json!({ "session": session + 1 })), Ok(Value::Null));
        // Past the dwell it would have had: still there (a check that nothing happens, not a wait).
        std::thread::sleep(voltip_core::dictation::DWELL_WITH_TEXT + Duration::from_millis(500));
        assert!(matches!(core_state(webview).dictation.phase, DictationPhase::Failed { .. }), "the card stays");
        let argv = |a: &[&str]| std::iter::once("voltip").chain(a.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
        voltip_desktop_lib::on_second_instance(app, &argv(&["--copy-last"]));
        wait_for(|| injector.clipboard_copies().contains(&fakes::FAKE_TRANSCRIPT.to_owned()).then_some(()));
        assert_eq!(invoke(webview, "dictation_dismiss", json!({ "session": session })), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);
    });
}

/// docs/dictation.md §28 (D12): the 复制上一条结果 chord is saved through its own command, refuses
/// the dictation chord, and `null` assigns none.
#[test]
fn the_copy_last_chord_is_saved_through_its_own_command() {
    with_running_app(|_, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(core_state(webview).settings.copy_last_hotkey, None, "none by default");
        assert_eq!(invoke(webview, "settings_set_copy_last_hotkey", json!({ "hotkey": "Ctrl+Shift+V" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.copy_last_hotkey.as_deref() == Some("Ctrl+Shift+V"));
        assert_eq!(invoke(webview, "settings_set_copy_last_hotkey", json!({ "hotkey": "Ctrl+Alt+Space" })), Ok(Value::Null));
        wait_event(rx, "error (copy_last_hotkey)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("已用作听写快捷键")));
        assert_eq!(core_state(webview).settings.copy_last_hotkey.as_deref(), Some("Ctrl+Shift+V"));
        assert_eq!(invoke(webview, "settings_set_copy_last_hotkey", json!({ "hotkey": null })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.copy_last_hotkey.is_none());
        assert!(invoke(webview, "settings_set_copy_last_hotkey", json!({ "hotkey": 5 })).is_err());
    });
}

/// docs/dictation.md §35, through the command layer: 从选中文字学习's chord has its own command
/// (none by default, refused when the dictation uses it); `voltip --learn-selection` copies the
/// selection with no key held, the correction is kept with the take and shown by `history_entry`,
/// the notice offers the pair, 加入词典 and 撤销 change the dictionary, × closes it, the history
/// detail's 移除 forgets the correction, and the notice's 查看 and 打开设置 ask the main window for
/// the learning suggestions and the privacy settings.
#[test]
fn learning_from_the_selection_runs_through_the_command_layer() {
    const HEARD: &str = "我在用 Quinn for max 做测试";
    const FIXED: &str = "我在用 Qwen 4 max 做测试";
    let injector = Arc::new(fakes::FakeInjector::paste().with_selection(FIXED));
    let ports = fakes::ports_with(Arc::new(fakes::FakeAudio::speech()), Arc::new(fakes::FakeTranscriber::ok(HEARD)), None, injector.clone());
    // The notice stays until the test closes it, however slow the machine.
    let long_stay = |cfg: &mut CoreConfig| cfg.learn_notice_dwell = Duration::from_secs(600);
    run_app(None, ports, long_stay, move |app, webview, rx| {
        wait_state(webview, |s| s.identity.is_some());
        assert_eq!(core_state(webview).settings.learn_hotkey, None, "none by default");
        assert_eq!(invoke(webview, "settings_set_learn_hotkey", json!({ "hotkey": "Ctrl+Alt+L" })), Ok(Value::Null));
        wait_state(webview, |s| s.settings.learn_hotkey.as_deref() == Some("Ctrl+Alt+L"));
        assert_eq!(invoke(webview, "settings_set_learn_hotkey", json!({ "hotkey": "Ctrl+Alt+Space" })), Ok(Value::Null));
        wait_event(rx, "error (learn_hotkey)", |e| e["type"] == "error" && e["message"].as_str().is_some_and(|m| m.contains("已用作听写快捷键")));
        assert_eq!(core_state(webview).settings.learn_hotkey.as_deref(), Some("Ctrl+Alt+L"));
        assert!(invoke(webview, "settings_set_learn_hotkey", json!({ "hotkey": 5 })).is_err());

        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase.is_terminal());
        let id = wait_state(webview, |s| s.history_recent.len() == 1).history_recent[0].id.to_string();
        assert_eq!(invoke(webview, "dictation_cancel", json!({})), Ok(Value::Null));
        wait_state(webview, |s| s.dictation.phase == DictationPhase::Idle);

        voltip_desktop_lib::learn_selection(app, EdgeSource::Cli);
        let notice = wait_state(webview, |s| s.learn_notice.as_ref().is_some_and(|n| n.shown)).learn_notice.unwrap();
        let voltip_core::LearnOutcome::Learned { pairs, safe } = &notice.outcome else { panic!("{notice:?}") };
        assert_eq!(pairs.iter().map(|p| (p.heard.as_str(), p.polished.as_str())).collect::<Vec<_>>(), [("Quinn for", "Qwen 4")]);
        assert!(safe);
        assert_eq!(injector.copies(), [Vec::<voltip_core::Modifier>::new()], "nothing is held from the command line");
        let entry = invoke(webview, "history_entry", json!({ "id": id })).unwrap();
        assert_eq!(
            (entry["text"].as_str(), entry["corrected"]["text"].as_str(), entry["corrected"]["via"].as_str()),
            (Some(HEARD), Some(FIXED), Some("selection"))
        );

        assert_eq!(invoke(webview, "learn_notice_accept", json!({ "id": notice.id })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.learn_notice.as_ref().is_some_and(|n| n.accepted.is_some()));
        assert_eq!(st.dictionary.iter().map(|e| (e.term.as_str(), e.heard_as.clone())).collect::<Vec<_>>(), [("Qwen 4", vec!["Quinn for".to_owned()])]);
        assert_eq!(invoke(webview, "learn_notice_undo", json!({ "id": notice.id })), Ok(Value::Null));
        let st = wait_state(webview, |s| s.learn_notice.as_ref().is_some_and(|n| n.undone.is_some()));
        assert!(st.dictionary.is_empty(), "{:?}", st.dictionary);
        // 查看 / 打开设置 keep the notice (its stay starts again); the notice is named.
        assert_eq!(invoke(webview, "learn_notice_keep", json!({ "id": notice.id })), Ok(Value::Null));
        assert!(invoke(webview, "learn_notice_keep", json!({})).is_err());
        wait_state(webview, |s| s.learn_notice.as_ref().is_some_and(|n| n.id == notice.id && n.shown));
        assert_eq!(invoke(webview, "learn_notice_dismiss", json!({ "id": notice.id + 1 })), Ok(Value::Null), "another notice: nothing changes");
        assert!(invoke(webview, "learn_notice_dismiss", json!({})).is_err(), "the notice is named");
        assert_eq!(invoke(webview, "learn_notice_dismiss", json!({ "id": notice.id })), Ok(Value::Null));
        wait_state(webview, |s| s.learn_notice.is_none());

        assert_eq!(invoke(webview, "history_clear_corrected", json!({ "id": id })), Ok(Value::Null));
        wait_for(|| invoke(webview, "history_entry", json!({ "id": id })).unwrap().get("corrected").is_none_or(Value::is_null).then_some(()));
        assert!(invoke(webview, "history_clear_corrected", json!({ "id": "not-an-id" })).is_err());

        let (tx, requests) = mpsc::channel::<String>();
        app.listen_any("voltip://tray", move |ev| {
            let _ = tx.send(ev.payload().to_owned());
        });
        for (command, action) in [("open_suggestions", "suggestions"), ("open_privacy", "privacy")] {
            assert_eq!(invoke(webview, command, json!({})), Ok(Value::Null));
            let request: Value = serde_json::from_str(&requests.recv_timeout(STEP_TIMEOUT).expect("the main window is asked")).unwrap();
            assert_eq!(request, json!({ "action": action }));
        }
    });
}

/// Regression (2026-10-29 goal review), through the command layer: with 仅复制到剪贴板 a window
/// switch while the take was processing was reported as 窗口已切换. A take that only copies says
/// nothing about the window (docs/dictation.md §14.3): `Done` via the clipboard without a code, and
/// the history says inserted.
#[test]
fn regression_a_clipboard_only_take_says_nothing_about_a_window_switch() {
    use voltip_core::dictation::Via;
    let probe = Arc::new(fakes::FakeProbe::app("notepad.exe", "Notepad", None));
    probe.set_window(Some(7));
    let ports = DictationPorts { probe: Some(probe.clone()), injector: Arc::new(fakes::FakeInjector::clipboard(None)), ..fakes::ports() };
    with_running_app_on(ports, move |_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let engines = voltip_core::EngineSettings { inject: InjectMode::ClipboardOnly, ..fake_engines() };
        assert_eq!(invoke(webview, "settings_set_engines", json!({ "engines": engines })), Ok(Value::Null));
        wait_state(webview, |s| s.engines.inject == InjectMode::ClipboardOnly);
        assert_eq!(invoke(webview, "dictation_start", json!({})), Ok(Value::Null));
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        probe.set_window(Some(8));
        assert_eq!(invoke(webview, "dictation_stop", json!({})), Ok(Value::Null));
        let st = wait_state(webview, |s| s.dictation.phase.is_terminal());
        assert!(matches!(&st.dictation.phase, DictationPhase::Done { via: Via::Clipboard, clipboard_code: None, .. }), "{:?}", st.dictation.phase);
        let st = wait_state(webview, |s| s.history_recent.len() == 1);
        assert!(
            matches!(st.history_recent[0].outcome, voltip_core::history::Outcome::Inserted { via: Via::Clipboard, check: None }),
            "{:?}",
            st.history_recent[0].outcome
        );
    });
}

/// `voltip_platform` snake_case contract the TypeScript schema mirrors.
#[test]
fn platform_queries_answer_not_applicable_on_a_host_without_gates() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        let report = invoke(webview, "permissions_status", json!({})).unwrap();
        let expected_platform = if cfg!(target_os = "linux") { "linux" } else { "other" };
        if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
            assert_eq!(report, json!({ "platform": expected_platform, "microphone": "not_applicable", "accessibility": "not_applicable" }));
            let parsed: voltip_desktop_lib::platform::PermissionReport = serde_json::from_value(report).unwrap();
            assert!(parsed.nothing_to_grant());
            assert!(voltip_platform::onboarding_gate(&parsed).is_empty());
        } else {
            for key in ["microphone", "accessibility"] {
                assert!(report[key].is_string(), "{key} missing in {report}");
            }
        }
        // Regression (public release, 2026-09-27): no Input Monitoring — no trigger needs it.
        assert!(invoke(webview, "permissions_request", json!({ "permission": "input_monitoring" })).is_err());
        for kind in ["microphone", "accessibility"] {
            // Accepted everywhere; only macOS (system prompts) and Windows (the Settings page for the
            // microphone) act on it, so the test host must not be one of them for this loop.
            if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
                assert_eq!(invoke(webview, "permissions_request", json!({ "permission": kind })).unwrap(), Value::Null);
            }
        }
        let err = invoke(webview, "permissions_request", json!({ "permission": "camera" })).unwrap_err();
        assert!(err.as_str().unwrap().contains("permission"), "{err}");
        let preflight = invoke(webview, "inject_preflight", json!({})).unwrap();
        if cfg!(not(target_os = "windows")) {
            assert_eq!(preflight["checked"], false);
            assert_eq!(preflight["decision"], "proceed");
            assert_eq!(preflight["target_process"], Value::Null);
        } else {
            assert_eq!(preflight["checked"], true);
            assert!(["proceed", "elevated_target", "secure_desktop", "unknown"].contains(&preflight["decision"].as_str().unwrap()));
        }
        assert_eq!(preflight["platform"], expected_platform_for_preflight());
    });
}

fn expected_platform_for_preflight() -> &'static str {
    if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "other"
    }
}

#[test]
fn production_wiring_helpers_are_well_formed() {
    assert!(!secret_store().backend_name().is_empty());
    // The in-memory store is a debug-build, opt-in affordance only; release builds never take it.
    assert!(dev_memory_store_requested(Some("memory"), true));
    assert!(!dev_memory_store_requested(Some("memory"), false));
    assert!(!dev_memory_store_requested(Some("keyring"), true));
    assert!(!dev_memory_store_requested(None, true));
    assert_eq!(DEV_SECRET_STORE_ENV, "VOLTIP_DEV_SECRET_STORE");
    const { assert!(ShellOptions::PRODUCTION.global_hotkey && !ShellOptions::HEADLESS.global_hotkey) };
    assert!(voltip_desktop_lib::hotkey::backend_name().starts_with("global-shortcut · "));
    assert_eq!(voltip_desktop_lib::overlay::route_for("listening"), "index.html#/overlay?state=listening");
    assert_eq!(voltip_desktop_lib::overlay::route_for(voltip_desktop_lib::overlay::BLANK_STATE), "index.html#/overlay?state=blank");
    // The opaque pill is a debug smoke-test knob only; release builds always draw it transparent.
    assert!(voltip_desktop_lib::overlay::dev_opaque_overlay_requested(Some("1"), true));
    assert!(!voltip_desktop_lib::overlay::dev_opaque_overlay_requested(Some("1"), false));
    assert!(!voltip_desktop_lib::overlay::dev_opaque_overlay_requested(Some("yes"), true));
    assert!(!voltip_desktop_lib::overlay::dev_opaque_overlay_requested(None, true));
    assert!(KEYCHAIN_SERVICE.starts_with("dev.voltip."));
    let dir = data_dir();
    assert!(dir.is_absolute(), "{dir:?}");
    // The update source is a build-time affair: the variable names are the documented ones and a
    // build without them has no updater.
    assert_eq!(voltip_desktop_lib::update::UPDATE_URL_ENV, "VOLTIP_UPDATE_URL");
    assert_eq!(voltip_desktop_lib::update::UPDATE_MIRROR_ENV, "VOLTIP_UPDATE_MIRROR");
    assert_eq!(voltip_desktop_lib::update::UPDATE_PUBKEY_ENV, "VOLTIP_UPDATE_PUBKEY");
    assert!(voltip_desktop_lib::update::UpdaterConfig::from_values(None, None, Some("key")).is_none());
    assert!(voltip_desktop_lib::update::AUTO_CHECK_DELAY >= Duration::from_secs(5), "the window settles before the automatic check");
}

/// Feedback 4398c645: routing this through a normal settings patch would silently copy a login
/// preference to another installation. The headless shell must never register a real startup item.
#[test]
fn regression_desktop_startup_is_local_and_never_hides_a_window_we_cannot_recover() {
    with_running_app(|_, webview, _| {
        let initial = wait_state(webview, |s| s.identity.is_some());
        let read = || invoke(webview, "desktop_startup", json!({})).unwrap();
        if !cfg!(any(windows, target_os = "linux")) {
            assert_eq!(read(), Value::Null);
            return;
        }
        assert_eq!(read()["login"], "unavailable");
        assert!(invoke(webview, "desktop_startup", json!({"change":{"kind":"login","enabled":true,"hidden":true}})).is_err());
        for value in [true, false] {
            let changed = invoke(webview, "desktop_startup", json!({"change":{"kind":"close","background":value,"confirm":false}})).unwrap();
            assert_eq!(changed["background"], value);
            assert_eq!(read(), changed);
            assert_eq!(changed["recovery"], "none");
        }
        assert_eq!(core_state(webview).settings, initial.settings);
    });
}

/// The desktop's explicit destination used to be silently ignored: a suggestion from the
/// personal dictionary would be added there even when a different target was requested.
#[test]
fn regression_learning_writes_only_the_requested_dictionary() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        invoke(webview, "dictation_start", json!({})).unwrap();
        wait_state(webview, |s| matches!(s.dictation.phase, DictationPhase::Listening { ready: true, .. }));
        invoke(webview, "dictation_stop", json!({})).unwrap();
        let take = wait_state(webview, |s| s.history_recent.len() == 1).history_recent[0].clone();
        let mut pair = json!({ "heard": "世界", "polished": "World", "historyId": take.id,
            "destination":{"id":uuid::Uuid::new_v4(),"revision":uuid::Uuid::new_v4()} });
        let stale = invoke(webview, "vocabulary_suggestion_accept", pair.clone()).unwrap();
        assert_eq!(stale["kind"], "refused", "never fall back to the active list when an explicit destination disappeared");
        invoke(webview, "dictionary_manage", json!({"target":null,"action":{"kind":"create_inactive","name":"Work"}})).unwrap();
        let catalog = wait_state(webview, |s| s.dictionary_profiles.is_some()).dictionary_profiles.unwrap();
        assert!(catalog.target.id.is_nil());
        let other = catalog.profiles[1].id;
        let destination = |revision| json!({"id": other,"revision":revision});
        pair["destination"] = destination(catalog.target.revision);
        let accepted = invoke(webview, "vocabulary_suggestion_accept", pair.clone()).unwrap();
        assert_eq!(accepted["kind"], "accepted");
        let updated = wait_state(webview, |s| s.dictionary_profiles.as_ref().is_some_and(|c| c.profiles[1].count == 1));
        assert!(updated.dictionary.is_empty());
        let revision = updated.dictionary_profiles.unwrap().target.revision;
        let entries = invoke(webview, "dictionary_entries", json!({"target":destination(revision)})).unwrap();
        assert_eq!(entries[0]["id"], accepted["undo"]["entry_id"]);
        let primary = json!({"id": catalog.target.id, "revision": revision});
        let requested = json!([entries[0]["id"], uuid::Uuid::new_v4(), entries[0]["id"]]);
        let matches = invoke(webview, "dictionary_entries", json!({"target":primary,"entryIds":requested})).unwrap();
        assert_eq!(matches, entries, "resolve only historical hits, across dictionaries and once per id");
        assert_eq!(invoke(webview, "dictionary_entries", json!({"target":primary,"entryIds":[]})).unwrap(), json!([]));
        assert!(invoke(webview, "dictionary_entries", json!({"target":catalog.target,"entryIds":requested})).is_err());

        assert_eq!(entries[0]["source"]["history_id"], take.id.to_string());
        assert!(invoke(webview, "dictionary_entries", json!({"target":pair["destination"]})).is_err());
        assert_eq!(invoke(webview, "vocabulary_suggestion_accept", pair).unwrap()["refusal"]["message"], "profile_stale");
        let batch = invoke(
            webview,
            "vocabulary_suggestions_accept",
            json!({"pairs":[
            {"heard":"沃尔德","polished":"World","history_id":take.id},
            {"heard":"世界","polished":"Earth","history_id":take.id}
        ],"destination":destination(revision)}),
        )
        .unwrap();
        assert_eq!(batch["items"][0]["created"], false);
        assert_eq!(batch["items"][1]["refusal"]["clash"], "heard_taken");
        assert_eq!(invoke(webview, "vocabulary_suggestions_undo", json!({"id":batch["undo"]})).unwrap()["kind"], "undone");
        assert_eq!(invoke(webview, "vocabulary_suggestion_undo", json!({"id":accepted["undo"]["id"]})).unwrap()["kind"], "undone");
        let empty = wait_state(webview, |s| s.dictionary_profiles.as_ref().is_some_and(|c| c.profiles[1].count == 0));
        assert!(empty.dictionary_profiles.unwrap().target.id.is_nil());
        assert!(empty.dictionary.is_empty());
    });
}

/// The preview used the entry table even when multiple books were enabled or a scene named a different one.
#[test]
fn regression_vocabulary_preview_respects_the_complete_dictionary_selection() {
    with_running_app(|_, webview, _| {
        wait_state(webview, |s| s.identity.is_some());
        invoke(webview, "dictionary_manage", json!({"target":null,"action":{"kind":"create_inactive","name":"Work"}})).unwrap();
        let c = wait_state(webview, |s| s.dictionary_profiles.is_some()).dictionary_profiles.unwrap();
        let work = c.profiles[1].id;
        invoke(
            webview,
            "dictionary_manage",
            json!({"target":c.target,"action":{"kind":"add_to","id":work,"entry":{"term":"Work","heard_as":["世界"],"enabled":true}}}),
        )
        .unwrap();
        let c = wait_state(webview, |s| s.dictionary_profiles.as_ref().is_some_and(|c| c.profiles[1].count == 1)).dictionary_profiles.unwrap();
        let preview = |args| invoke(webview, "vocabulary_preview", args).unwrap()["corrected"].clone();
        assert_eq!(preview(json!({"text":"世界"})), "世界");
        assert_eq!(preview(json!({"text":"世界","dictionaryIds":[work]})), "Work");
        let selected = invoke(webview, "vocabulary_preview", json!({"text":"世界", "dictionaryIds":[work]})).unwrap();
        let hit = selected["corrections"][0]["id"].as_str().unwrap();
        assert_eq!(selected["correction_terms"], json!({(hit): "Work"}));
        invoke(webview, "dictionary_manage", json!({"target":c.target,"action":{"kind":"set_enabled","ids":[c.target.id,work]}})).unwrap();
        assert_eq!(preview(json!({"text":"世界"})), "Work");
        assert_eq!(invoke(webview, "vocabulary_preview", json!({"text":"世界"})).unwrap()["correction_terms"][hit], "Work");
        assert_eq!(preview(json!({"text":"世界","dictionaryIds":[uuid::Uuid::new_v4()]})), "世界");
    });
}

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The home take (docs/dictation.md §36) through the real core task: `SetHome` with the token in
//! the keychain, read at every start; `SetHomeHotkey` and the five distinct chords; the home key's
//! take from the press to Home Assistant's answer, with no history entry; the refusals; `voltip
//! --home-toggle`; the settings' 测试连接 and the name sync — on the dictation fakes and a fake
//! Home Assistant. Every address is a placeholder.

use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use voltip_core::dictation::fakes::{FAKE_CONVERSATION_ID, FAKE_HOME_VERSION, FakeAudio, FakeHome, FakeInjector, FakeRefiner, FakeTranscriber};
use voltip_core::dictation::{DictationPorts, Refiner, Transcriber};
use voltip_core::home::{
    HomeArea, HomeAssistant, HomeConnection, HomeEntity, HomeError, HomeFailure, HomeNames, HomeProbeFailure, HomeProbeOutcome, HomeRequest, term_pack,
};
use voltip_core::ui::HomeStatus;
use voltip_core::{
    Activation, AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, DictationStatus, EdgeSource, FailureCode, HOME_TOKEN_ENTRY,
    HOME_UNAVAILABLE, HomeSettings, ResolvedEngines, SETTINGS_FILE_NAME, Settings, SettingsStore, TakeKind, now_ms,
};
use voltip_identity::{MemorySecretStore, SecretStore};

const STEP: Duration = Duration::from_secs(10);
/// See `tests/activation.rs`: edges of a real key are never closer than the debounce / grace.
const EDGE_GAP: Duration = Duration::from_millis(60);
/// What the recogniser hears.
const COMMAND: &str = "打开客厅灯";
/// The user's Home Assistant: a placeholder address on the local network.
const HOME_URL: &str = "http://192.168.1.20:8123";
const TOKEN: &str = "eyJ.test-token";
const PIPELINE: &str = "01hx3k9";

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    audio: Arc<FakeAudio>,
    transcriber: Arc<FakeTranscriber>,
    injector: Arc<FakeInjector>,
    refiner: Arc<FakeRefiner>,
    /// The keychain the core was started with.
    secrets: Arc<MemorySecretStore>,
    _dir: Option<tempfile::TempDir>,
}

impl Node {
    /// The core's directory: a node started in a fresh one ([`start`], [`start_set_up`]).
    fn dir(&self) -> &std::path::Path {
        self._dir.as_ref().expect("a node in a fresh directory").path()
    }
}

/// A home with a living room, a lamp called by an alias, and a sensor nobody named.
fn names() -> HomeNames {
    HomeNames {
        areas: vec![HomeArea { name: "客厅".into(), aliases: vec!["起居室".into()] }],
        devices: Vec::new(),
        entities: vec![
            HomeEntity { domain: "light".into(), original_name: Some("Ceiling Light".into()), aliases: vec!["猪灯".into()], ..HomeEntity::default() },
            HomeEntity { domain: "sensor".into(), original_name: Some("Temperature".into()), ..HomeEntity::default() },
        ],
    }
}

/// The connection the saved settings and the token make.
fn saved() -> HomeConnection {
    HomeConnection { url: HOME_URL.into(), token: TOKEN.into(), pipeline: Some(PIPELINE.into()) }
}

/// A core in `dir` whose recogniser hears [`COMMAND`], whose LLM answers (and must never be asked
/// by a home take), with `home` as the shell's Home Assistant client and `secrets` as the keychain.
fn start_in(dir: &std::path::Path, home: Option<Arc<FakeHome>>, secrets: Arc<MemorySecretStore>) -> Node {
    if !dir.join(SETTINGS_FILE_NAME).exists() {
        SettingsStore::new(dir)
            .save(&Settings { relay_enabled: false, engines: voltip_core::dictation::fakes::fake_engines(), ..Settings::default() })
            .unwrap();
    }
    let audio = Arc::new(FakeAudio::speech());
    let injector = Arc::new(FakeInjector::paste());
    let refiner = Arc::new(FakeRefiner::ok("润色后的文字"));
    let transcriber = Arc::new(FakeTranscriber::ok(COMMAND));
    let (factory_refiner, factory_transcriber) = (refiner.clone(), transcriber.clone());
    let ports = DictationPorts {
        audio: audio.clone(),
        injector: injector.clone(),
        factory: Arc::new(move |_: &ResolvedEngines| (factory_transcriber.clone() as Arc<dyn Transcriber>, Some(factory_refiner.clone() as Arc<dyn Refiner>))),
        models: None,
        streaming: None,
        probe: None,
        service_probe: None,
        segmenter: None,
    };
    let mut config = CoreConfig::new(dir.to_path_buf());
    config.default_device_name = "Home Test".into();
    config.home = home.map(|home| home as Arc<dyn HomeAssistant>);
    let (handle, events) = AppCore::start_with(config, secrets.clone(), ports).unwrap();
    Node { handle, events, audio, transcriber, injector, refiner, secrets, _dir: None }
}

/// [`start_in`] a fresh directory.
fn start(home: Option<Arc<FakeHome>>, secrets: Arc<MemorySecretStore>) -> Node {
    let dir = tempfile::tempdir().unwrap();
    let node = start_in(dir.path(), home, secrets);
    Node { _dir: Some(dir), ..node }
}

/// A fresh core whose Home Assistant is set up before it starts: the address and the pipeline in
/// the settings, the token in the keychain.
fn start_set_up(home: Arc<FakeHome>) -> Node {
    let dir = tempfile::tempdir().unwrap();
    SettingsStore::new(dir.path())
        .save(&Settings {
            relay_enabled: false,
            engines: voltip_core::dictation::fakes::fake_engines(),
            home: HomeSettings { url: Some(HOME_URL.into()), pipeline: Some(PIPELINE.into()) },
            ..Settings::default()
        })
        .unwrap();
    let secrets = Arc::new(MemorySecretStore::new());
    secrets.set(HOME_TOKEN_ENTRY, TOKEN.as_bytes()).unwrap();
    let node = start_in(dir.path(), Some(home), secrets);
    Node { _dir: Some(dir), ..node }
}

async fn wait<T>(node: &mut Node, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
    loop {
        let ev = tokio::time::timeout(STEP, node.events.recv()).await.expect("event within 10 s").expect("core alive");
        if let Some(v) = pick(&ev) {
            return v;
        }
    }
}

async fn wait_status(node: &mut Node, mut pred: impl FnMut(&DictationStatus) -> bool) -> DictationStatus {
    wait(node, |e| match e {
        CoreEvent::Dictation(s) if pred(s) => Some(s.clone()),
        _ => None,
    })
    .await
}

async fn wait_home(node: &mut Node, mut pred: impl FnMut(&HomeStatus) -> bool) -> HomeStatus {
    wait(node, |e| match e {
        CoreEvent::Home(s) if pred(s) => Some(s.clone()),
        _ => None,
    })
    .await
}

async fn wait_error(node: &mut Node) -> String {
    wait(node, |e| if let CoreEvent::Error(m) = e { Some(m.clone()) } else { None }).await
}

async fn wait_probe(node: &mut Node) -> HomeProbeOutcome {
    wait(node, |e| if let CoreEvent::HomeProbe(outcome) = e { Some(outcome.clone()) } else { None }).await
}

/// [`wait_probe`], with no `Settings` and no `Home` event on the way: a probe changes no setting
/// and nothing of the home's status.
async fn wait_probe_storing_nothing(node: &mut Node) -> HomeProbeOutcome {
    wait(node, |e| match e {
        CoreEvent::HomeProbe(outcome) => Some(outcome.clone()),
        CoreEvent::Settings(_) | CoreEvent::Home(_) => panic!("a probe stored something: {e:?}"),
        _ => None,
    })
    .await
}

async fn settings_event(node: &mut Node) -> Settings {
    wait(node, |e| if let CoreEvent::Settings(s) = e { Some(s.clone()) } else { None }).await
}

/// No event `pred` picks arrives within `within` (the others are drained).
async fn assert_none(node: &mut Node, within: Duration, what: &str, mut pred: impl FnMut(&CoreEvent) -> bool) {
    let deadline = Instant::now() + within;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match tokio::time::timeout(left, node.events.recv()).await {
            Ok(Some(ev)) if pred(&ev) => panic!("{what}: {ev:?}"),
            Ok(Some(_)) => {}
            Ok(None) => panic!("core stopped"),
            Err(_) => return,
        }
    }
}

/// Poll a fake's record (bounded): its calls run on the core's tasks.
async fn wait_for(what: &str, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + STEP;
    while !cond() {
        assert!(Instant::now() < deadline, "{what} within {STEP:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn send_edge(node: &Node, pressed: bool, source: EdgeSource, purpose: TakeKind) {
    node.handle.send(CoreCommand::HotkeyEdge { pressed, at_ms: now_ms(), source, purpose, chorded: false, joined: None }).await.unwrap();
}

async fn edge(node: &Node, pressed: bool, purpose: TakeKind) {
    tokio::time::sleep(EDGE_GAP).await;
    send_edge(node, pressed, EdgeSource::Hotkey, purpose).await;
}

async fn ready(node: &mut Node) -> Settings {
    wait(node, |e| if let CoreEvent::Ready { settings, .. } = e { Some(settings.clone()) } else { None }).await
}

/// `SetHome` with the address, the pipeline and `token`.
async fn set_home(node: &Node, url: &str, pipeline: Option<&str>, token: Option<&str>) {
    let home = HomeSettings { url: Some(url.into()), pipeline: pipeline.map(str::to_owned) };
    node.handle.send(CoreCommand::SetHome { home, token: token.map(str::to_owned) }).await.unwrap();
}

/// docs/dictation.md §36 end to end: the token is read from the keychain at start and the names
/// are synced; the home key (hold, the default) records the command, the recogniser hears it with
/// the home term pack in front of its glossary, and Home Assistant gets it over the saved
/// connection. Its answer ends the take — nothing typed, nothing cleaned up, no history entry, and
/// nothing for 复制上一条结果 — and the next take within five minutes carries the conversation on.
#[tokio::test]
async fn the_home_key_runs_a_home_take_through_the_core_and_writes_no_history() {
    let home = Arc::new(FakeHome::action_done("已打开客厅灯").with_names(names()));
    let mut node = start_set_up(home.clone());
    let settings = ready(&mut node).await;
    assert_eq!(settings.home.url.as_deref(), Some(HOME_URL));
    let synced = wait_home(&mut node, |s| s.synced_at_ms.is_some()).await;
    let pack = term_pack(&names());
    assert_eq!((synced.token_saved, synced.names_count, synced.error), (true, u32::try_from(pack.len()).unwrap(), None));
    assert_eq!(home.name_reads(), vec![saved()], "the names are read with the saved connection at start");
    node.handle.send(CoreCommand::SetHomeHotkey(Some("Ctrl+Alt+H".into()))).await.unwrap();
    assert_eq!(settings_event(&mut node).await.home_hotkey.as_deref(), Some("Ctrl+Alt+H"));

    edge(&node, true, TakeKind::Home).await;
    let listening = wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    assert_eq!(listening.kind, TakeKind::Home);
    edge(&node, false, TakeKind::Home).await;
    let done = wait_status(&mut node, |s| s.phase.is_terminal()).await;
    assert_eq!(done.kind, TakeKind::Home);
    match &done.phase {
        DictationPhase::Answered { text, answer, .. } => {
            assert_eq!(text, COMMAND);
            assert_eq!(answer.speech.as_deref(), Some("已打开客厅灯"));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(home.requests(), vec![HomeRequest { text: COMMAND.into(), conversation_id: None, pipeline: Some(PIPELINE.into()) }]);
    assert_eq!(home.connections(), vec![saved()]);
    assert_eq!(node.transcriber.glossaries(), vec![pack.clone()], "the home term pack, the dictionary being empty");
    assert!(node.injector.injected().is_empty() && node.injector.clipboard_copies().is_empty(), "nothing typed, nothing copied");
    assert_eq!(node.refiner.calls(), 0, "never cleaned up");
    let (reply, answer) = voltip_core::last_result::CopyLastReply::channel();
    node.handle.send(CoreCommand::CopyLastResult(reply)).await.unwrap();
    assert_eq!(tokio::time::timeout(STEP, answer).await.unwrap().unwrap(), voltip_core::last_result::CopyLastOutcome::Nothing, "an answer is no result");
    assert_none(
        &mut node,
        Duration::from_millis(300),
        "a home take writes no history",
        |e| matches!(e, CoreEvent::History { recent, .. } if !recent.is_empty()),
    )
    .await;

    // The next press carries the conversation on.
    edge(&node, true, TakeKind::Home).await;
    wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    edge(&node, false, TakeKind::Home).await;
    wait_status(&mut node, |s| s.phase.is_terminal()).await;
    assert_eq!(home.requests()[1].conversation_id.as_deref(), Some(FAKE_CONVERSATION_ID));
    assert_eq!(node.audio.starts(), 2);
}

/// docs/dictation.md §36: with no Home Assistant set up — no address, no token, or a core whose
/// shell reaches none — the home key ends its take at once as `home_unavailable`, before the
/// microphone opens, and the release that follows does nothing. The home commands are refused
/// where the shell reaches none.
#[tokio::test]
async fn without_home_assistant_the_home_key_opens_no_microphone() {
    let home = Arc::new(FakeHome::action_done("好"));
    for port in [Some(home.clone()), None] {
        let mut node = start(port.clone(), Arc::new(MemorySecretStore::new()));
        ready(&mut node).await;
        edge(&node, true, TakeKind::Home).await;
        let failed = wait_status(&mut node, |s| s.phase.is_terminal()).await;
        assert!(matches!(failed.phase, DictationPhase::Failed { code: FailureCode::HomeUnavailable, .. }), "{failed:?}");
        edge(&node, false, TakeKind::Home).await;
        assert_none(
            &mut node,
            Duration::from_millis(200),
            "the release after a refused press",
            |e| matches!(e, CoreEvent::Dictation(s) if !matches!(s.phase, DictationPhase::Failed { .. } | DictationPhase::Idle)),
        )
        .await;
        assert_eq!(node.audio.starts(), 0, "the microphone never opened");
        if port.is_none() {
            for cmd in [
                CoreCommand::SetHome { home: HomeSettings { url: Some(HOME_URL.into()), pipeline: None }, token: Some(TOKEN.into()) },
                CoreCommand::HomeSyncNames,
            ] {
                node.handle.send(cmd).await.unwrap();
                assert_eq!(wait_error(&mut node).await, HOME_UNAVAILABLE);
            }
        }
    }
    assert!(home.requests().is_empty() && home.name_reads().is_empty(), "nothing set up, nothing asked");
}

/// docs/dictation.md §36: `SetHome` checks the address (plain http only on the local network),
/// the pipeline and the token before anything is saved; then keeps the token in the keychain —
/// never in the settings — hands the next take the new connection and syncs the names. `None`
/// keeps the token, an empty one removes it, and with it the names and the home take.
#[tokio::test]
async fn set_home_checks_everything_keeps_the_token_in_the_keychain_and_syncs_the_names() {
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::new());
    let home = Arc::new(FakeHome::action_done("好").with_names(names()));
    let mut node = start_in(dir.path(), Some(home.clone()), secrets.clone());
    ready(&mut node).await;
    assert_eq!(wait_home(&mut node, |_| true).await, HomeStatus::default(), "nothing set up yet");
    for (url, pipeline, token, error) in [
        ("http://ha.example.com:8123", None, Some(TOKEN), "home.url: 只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https"),
        ("192.168.1.20:8123", None, Some(TOKEN), "home.url: 地址无效"),
        ("ws://192.168.1.20:8123", None, Some(TOKEN), "home.url: 只支持 http 和 https 地址"),
        (HOME_URL, Some("Home Assistant"), Some(TOKEN), "home.pipeline: 管线 ID 无效：最多 64 个字符，不含空格"),
        (HOME_URL, None, Some("eyJ token"), "home.token: 令牌无效：请粘贴 Home Assistant 中创建的长期访问令牌"),
    ] {
        set_home(&node, url, pipeline, token).await;
        assert_eq!(wait_error(&mut node).await, error);
    }
    assert!(secrets.get(HOME_TOKEN_ENTRY).unwrap().is_none(), "nothing stored");
    assert_eq!(SettingsStore::new(dir.path()).load().unwrap().home, HomeSettings::default(), "nothing saved");

    set_home(&node, " http://192.168.1.20:8123/ ", Some(PIPELINE), Some(&format!("{TOKEN}\n"))).await;
    let s = settings_event(&mut node).await;
    assert_eq!(s.home, HomeSettings { url: Some(HOME_URL.into()), pipeline: Some(PIPELINE.into()) }, "tidied");
    let synced = wait_home(&mut node, |s| s.synced_at_ms.is_some()).await;
    assert!(synced.token_saved && synced.names_count > 0, "{synced:?}");
    assert_eq!(secrets.get(HOME_TOKEN_ENTRY).unwrap().as_deref().map(Vec::as_slice), Some(TOKEN.as_bytes()), "trimmed into the keychain");
    let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
    assert!(text.contains(HOME_URL) && !text.contains(TOKEN), "the token is not in the settings: {text}");
    assert_eq!(home.name_reads(), vec![saved()]);

    // `None` keeps the token: the take goes out with it.
    set_home(&node, HOME_URL, None, None).await;
    assert_eq!(settings_event(&mut node).await.home.pipeline, None);
    wait_for("the sync after the change", || home.name_reads().len() == 2).await;
    assert_eq!(home.name_reads()[1], HomeConnection { pipeline: None, ..saved() });
    edge(&node, true, TakeKind::Home).await;
    wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    edge(&node, false, TakeKind::Home).await;
    assert!(matches!(wait_status(&mut node, |s| s.phase.is_terminal()).await.phase, DictationPhase::Answered { .. }));
    assert_eq!(home.connections(), vec![HomeConnection { pipeline: None, ..saved() }]);

    // An empty token removes it: no names, no home take.
    set_home(&node, HOME_URL, None, Some("")).await;
    let cleared = wait_home(&mut node, |s| !s.token_saved).await;
    assert_eq!(cleared, HomeStatus::default());
    assert!(secrets.get(HOME_TOKEN_ENTRY).unwrap().is_none());
    edge(&node, true, TakeKind::Home).await;
    let failed = wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Failed { .. })).await;
    assert!(matches!(failed.phase, DictationPhase::Failed { code: FailureCode::HomeUnavailable, .. }), "{failed:?}");
    edge(&node, false, TakeKind::Home).await;
    node.handle.send(CoreCommand::HomeSyncNames).await.unwrap();
    assert_eq!(wait_error(&mut node).await, "home: 没有设置 Home Assistant");
    assert_eq!(home.connections().len(), 1, "no command without a token");
}

/// docs/dictation.md §36: a sync that fails says why by kind and keeps the names of the last one
/// that worked; 同步名称 reads them again; a sync of a connection the settings replaced meanwhile
/// is dropped.
#[tokio::test]
async fn a_failed_name_sync_keeps_the_last_names_and_says_why() {
    let home = Arc::new(FakeHome::action_done("好").with_names(names()));
    let mut node = start_set_up(home.clone());
    ready(&mut node).await;
    let first = wait_home(&mut node, |s| s.synced_at_ms.is_some()).await;
    home.set_names(Err(HomeError::new(HomeFailure::Unreachable)));
    node.handle.send(CoreCommand::HomeSyncNames).await.unwrap();
    let failed = wait_home(&mut node, |s| s.error.is_some()).await;
    assert_eq!(failed, HomeStatus { error: Some(HomeFailure::Unreachable), ..first.clone() }, "the names stay");
    assert_eq!(home.name_reads().len(), 2);
    edge(&node, true, TakeKind::Home).await;
    wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    edge(&node, false, TakeKind::Home).await;
    wait_status(&mut node, |s| s.phase.is_terminal()).await;
    assert_eq!(node.transcriber.glossaries(), vec![term_pack(&names())], "the take uses the names that were synced");
    home.set_names(Ok(HomeNames::default()));
    node.handle.send(CoreCommand::HomeSyncNames).await.unwrap();
    let emptied = wait_home(&mut node, |s| s.error.is_none()).await;
    assert_eq!(emptied.names_count, 0, "a home without names");
}

/// A sync that comes back after the settings changed reports for the connection before: it is
/// dropped, and the sync of the new one counts. Both are held until the change is in, so the
/// order cannot depend on how fast the machine is.
#[tokio::test]
async fn a_name_sync_of_a_replaced_connection_is_dropped() {
    let home = Arc::new(FakeHome::action_done("好").with_names(names()).holding_names());
    let mut node = start_set_up(home.clone());
    ready(&mut node).await;
    wait_for("the sync at start", || home.names_waiting() == 1).await;
    // 同步名称 while the same connection's sync runs: that one answers for both. The core handles
    // its commands in order, so the network's status that follows says the request was handled.
    node.handle.send(CoreCommand::HomeSyncNames).await.unwrap();
    node.handle.send(CoreCommand::RefreshNetwork).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Network(_)).then_some(())).await;
    assert_eq!(home.name_reads().len(), 1, "no second sync of the same connection");
    home.set_names(Ok(HomeNames::default()));
    set_home(&node, HOME_URL, Some(PIPELINE), Some("eyJ.another-token")).await;
    settings_event(&mut node).await;
    wait_for("the sync of the new connection", || home.names_waiting() == 2).await;
    home.release_names(2);
    let synced = wait_home(&mut node, |s| s.synced_at_ms.is_some()).await;
    assert_eq!(synced.names_count, 0, "the new connection's names, not the first sync's: {synced:?}");
    assert_eq!(home.name_reads().iter().map(|c| c.token.as_str()).collect::<Vec<_>>(), [TOKEN, "eyJ.another-token"]);
    assert_none(&mut node, Duration::from_millis(400), "the first sync reports nothing", |e| matches!(e, CoreEvent::Home(_))).await;
}

/// docs/dictation.md §36: 测试连接 signs in with the form's values over the saved ones and stores
/// none of them — the next probe without them signs in with the saved connection, the keychain and
/// the settings file still hold the saved values, and no probe changes a setting or the home's
/// status; what can be told before a request is answered at once, by a reason that names no host
/// and carries no token; a refused token says so by kind.
#[tokio::test]
async fn the_home_probe_uses_the_form_over_the_saved_values_and_stores_nothing() {
    let home = Arc::new(FakeHome::action_done("好"));
    let mut node = start_set_up(home.clone());
    ready(&mut node).await;
    // The sync at start reports first; from here on no event may say that something changed.
    wait_home(&mut node, |s| s.synced_at_ms.is_some()).await;
    let probe = |url: Option<&str>, token: Option<&str>, pipeline: Option<&str>| CoreCommand::HomeProbe {
        url: url.map(str::to_owned),
        token: token.map(str::to_owned),
        pipeline: pipeline.map(str::to_owned),
    };
    node.handle.send(probe(None, Some("  "), None)).await.unwrap();
    let ok = wait_probe_storing_nothing(&mut node).await;
    assert!(matches!(&ok, HomeProbeOutcome::Ok { version: Some(v), .. } if v == FAKE_HOME_VERSION), "{ok:?}");
    node.handle.send(probe(Some("https://ha.example.com/"), Some("eyJ.typed"), Some("01hz"))).await.unwrap();
    assert!(matches!(wait_probe_storing_nothing(&mut node).await, HomeProbeOutcome::Ok { .. }));
    assert_eq!(home.probes(), vec![saved(), HomeConnection { url: "https://ha.example.com".into(), token: "eyJ.typed".into(), pipeline: Some("01hz".into()) }]);
    // The form's values were for that probe only: the keychain and the settings file still hold
    // the saved ones, and the next probe without them uses those.
    let holds_the_saved_values = |node: &Node| {
        let token = node.secrets.get(HOME_TOKEN_ENTRY).unwrap();
        assert_eq!(token.as_deref().map(Vec::as_slice), Some(TOKEN.as_bytes()), "the keychain holds the saved token");
        let home = SettingsStore::new(node.dir()).load().unwrap().home;
        assert_eq!(
            home,
            HomeSettings { url: Some(HOME_URL.into()), pipeline: Some(PIPELINE.into()) },
            "the settings file holds the saved address and pipeline"
        );
    };
    holds_the_saved_values(&node);
    node.handle.send(probe(None, None, None)).await.unwrap();
    assert!(matches!(wait_probe_storing_nothing(&mut node).await, HomeProbeOutcome::Ok { .. }));
    assert_eq!(home.probes().last(), Some(&saved()), "the saved connection, not the form's");
    for (cmd, reason) in [
        (probe(Some("http://ha.example.com"), None, None), HomeProbeFailure::PlainHttp),
        (probe(Some("ws://192.168.1.20:8123"), None, None), HomeProbeFailure::InvalidUrl),
        (probe(None, Some("eyJ token"), None), HomeProbeFailure::InvalidToken),
        (probe(None, None, Some("Home Assistant")), HomeProbeFailure::InvalidPipeline),
    ] {
        node.handle.send(cmd).await.unwrap();
        assert_eq!(wait_probe_storing_nothing(&mut node).await, HomeProbeOutcome::refused(reason));
    }
    assert_eq!(home.probes().len(), 3, "nothing left for a form that cannot be used");
    holds_the_saved_values(&node);
    assert_none(&mut node, Duration::from_millis(400), "a probe stored something", |e| matches!(e, CoreEvent::Settings(_) | CoreEvent::Home(_))).await;

    // Nothing saved: no address, then no token; a shell without a client cannot probe at all.
    let mut bare = start(Some(home.clone()), Arc::new(MemorySecretStore::new()));
    ready(&mut bare).await;
    bare.handle.send(probe(None, None, None)).await.unwrap();
    assert_eq!(wait_probe(&mut bare).await, HomeProbeOutcome::refused(HomeProbeFailure::UrlMissing));
    bare.handle.send(probe(Some(HOME_URL), None, None)).await.unwrap();
    assert_eq!(wait_probe(&mut bare).await, HomeProbeOutcome::refused(HomeProbeFailure::TokenMissing));
    let mut portless = start(None, Arc::new(MemorySecretStore::new()));
    ready(&mut portless).await;
    portless.handle.send(probe(Some(HOME_URL), Some(TOKEN), None)).await.unwrap();
    assert_eq!(wait_probe(&mut portless).await, HomeProbeOutcome::refused(HomeProbeFailure::Unsupported));
    // A refused token.
    let refusing = Arc::new(FakeHome::failing(HomeError::new(HomeFailure::Auth).with_detail("auth_invalid")));
    let mut node = start_set_up(refusing);
    ready(&mut node).await;
    node.handle.send(probe(None, None, None)).await.unwrap();
    assert_eq!(wait_probe(&mut node).await, HomeProbeOutcome::Failed { reason: HomeProbeFailure::Auth, detail: Some("auth_invalid".into()) });
}

/// docs/dictation.md §36: the home hotkey is unassigned by default, validated and canonicalised
/// like the others, never one of the four other chords — and they are never it — cleared with
/// `None` and persisted.
#[tokio::test]
async fn the_home_hotkey_is_one_of_five_distinct_chords() {
    let dir = tempfile::tempdir().unwrap();
    let mut node = start_in(dir.path(), Some(Arc::new(FakeHome::action_done("好"))), Arc::new(MemorySecretStore::new()));
    let settings = ready(&mut node).await;
    assert_eq!(settings.home_hotkey, None, "unassigned by default");
    node.handle.send(CoreCommand::SetCopyLastHotkey(Some("Ctrl+Shift+V".into()))).await.unwrap();
    settings_event(&mut node).await;
    node.handle.send(CoreCommand::SetLearnHotkey(Some("Ctrl+Alt+L".into()))).await.unwrap();
    settings_event(&mut node).await;
    node.handle.send(CoreCommand::SetHomeHotkey(Some("shift + control + h".into()))).await.unwrap();
    assert_eq!(settings_event(&mut node).await.home_hotkey.as_deref(), Some("Ctrl+Shift+H"), "canonical form");
    for (cmd, needle) in [
        (CoreCommand::SetHomeHotkey(Some("Space+Alt+Ctrl".into())), "home_hotkey: Ctrl+Alt+Space 已用作听写快捷键"),
        (CoreCommand::SetHomeHotkey(Some("Ctrl+Alt+E".into())), "home_hotkey: Ctrl+Alt+E 已用作「编辑选中文本」的快捷键"),
        (CoreCommand::SetHomeHotkey(Some("Ctrl+Shift+V".into())), "home_hotkey: Ctrl+Shift+V 已用作「复制上一条结果」的快捷键"),
        (CoreCommand::SetHomeHotkey(Some("Ctrl+Alt+L".into())), "home_hotkey: Ctrl+Alt+L 已用作「从选中文字学习」的快捷键"),
        (CoreCommand::SetHomeHotkey(Some("H".into())), "至少需要一个修饰键"),
        (CoreCommand::SetHotkey("Ctrl+Shift+H".into()), "hotkey: Ctrl+Shift+H 已用作「家居」的快捷键"),
        (CoreCommand::SetEditHotkey(Some("Ctrl+Shift+H".into())), "edit_hotkey: Ctrl+Shift+H 已用作「家居」的快捷键"),
        (CoreCommand::SetCopyLastHotkey(Some("Ctrl+Shift+H".into())), "copy_last_hotkey: Ctrl+Shift+H 已用作「家居」的快捷键"),
        (CoreCommand::SetLearnHotkey(Some("Ctrl+Shift+H".into())), "learn_hotkey: Ctrl+Shift+H 已用作「家居」的快捷键"),
    ] {
        node.handle.send(cmd).await.unwrap();
        let message = wait_error(&mut node).await;
        assert!(message.contains(needle), "{message}");
    }
    let saved = SettingsStore::new(dir.path()).load().unwrap();
    assert_eq!(
        (saved.hotkey.as_str(), saved.edit_hotkey.as_deref(), saved.copy_last_hotkey.as_deref(), saved.learn_hotkey.as_deref(), saved.home_hotkey.as_deref()),
        ("Ctrl+Alt+Space", Some("Ctrl+Alt+E"), Some("Ctrl+Shift+V"), Some("Ctrl+Alt+L"), Some("Ctrl+Shift+H")),
        "every refusal left the chords as they were"
    );
    node.handle.send(CoreCommand::SetHomeHotkey(None)).await.unwrap();
    assert_eq!(settings_event(&mut node).await.home_hotkey, None);
    let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
    assert!(!text.contains("home_hotkey"), "unassigned is not written: {text}");
}

/// `voltip --home-toggle` (a CLI edge) starts a home take and a second one stops it, whatever the
/// activation; under `toggle` the key's own release does not stop it either, and a press while
/// Home Assistant still answers starts the next take once the answer is in.
#[tokio::test]
async fn the_home_key_follows_the_activation_and_the_cli_toggles_it() {
    let home = Arc::new(FakeHome::query_answer("客厅 23 度").held());
    let mut node = start_set_up(home.clone());
    ready(&mut node).await;
    let commanding = |s: &DictationStatus| matches!(s.phase, DictationPhase::Processing { stage: voltip_core::ProcessingStage::Commanding, .. });
    send_edge(&node, true, EdgeSource::Cli, TakeKind::Home).await;
    let listening = wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    assert_eq!(listening.kind, TakeKind::Home);
    tokio::time::sleep(EDGE_GAP).await;
    send_edge(&node, true, EdgeSource::Cli, TakeKind::Home).await;
    assert_eq!(wait_status(&mut node, commanding).await.kind, TakeKind::Home);
    home.release(1);
    assert!(matches!(wait_status(&mut node, |s| s.phase.is_terminal()).await.phase, DictationPhase::Answered { .. }));

    node.handle.send(CoreCommand::SetActivation { activation: Activation::Toggle, hold_threshold_ms: 300, extra_recording_ms: 0 }).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Settings(s) if s.activation == Activation::Toggle).then_some(())).await;
    edge(&node, true, TakeKind::Home).await;
    wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    edge(&node, false, TakeKind::Home).await;
    assert_none(
        &mut node,
        Duration::from_millis(200),
        "toggle: the release keeps listening",
        |e| matches!(e, CoreEvent::Dictation(s) if !matches!(s.phase, DictationPhase::Listening { .. })),
    )
    .await;
    edge(&node, true, TakeKind::Home).await;
    wait_status(&mut node, commanding).await;
    wait_for("the command held at Home Assistant", || home.waiting() == 1).await;
    // Pressed while Home Assistant answers: remembered. The core handles its commands in order, so
    // once the network's status that follows is out, the press was folded while the answer is held.
    edge(&node, false, TakeKind::Home).await;
    edge(&node, true, TakeKind::Home).await;
    node.handle.send(CoreCommand::RefreshNetwork).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Network(_)).then_some(())).await;
    home.release(1);
    assert!(matches!(wait_status(&mut node, |s| s.phase.is_terminal()).await.phase, DictationPhase::Answered { .. }));
    let next = wait_status(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    assert_eq!(next.kind, TakeKind::Home, "the press remembered while Home Assistant answered");
    assert_eq!(home.requests().len(), 2);
    node.handle.send(CoreCommand::DictationCancel).await.unwrap();
    wait_status(&mut node, |s| s.phase.is_terminal()).await;
}

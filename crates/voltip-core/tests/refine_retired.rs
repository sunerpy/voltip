#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Without the built-in clean-up (docs/dictation.md §3.19), through the real core task: a build that
//! carries the built-in recognition alone. One that carries both runs the same way once the
//! clean-up has closed (`refine_closing.rs`). A new install starts with the clean-up off and a
//! saved settings file, an existing one keeps what it had and gets the notice, which goes with a
//! provider of the user's own, with nothing asking for a clean-up any more, or when it is closed.
//! And the answered commands a provider's form saves with: each says whether it was saved.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;
use voltip_core::audio_cache::RetakeModels;
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeAudio, FakeInjector, FakeRefiner, FakeTranscriber, history_entry};
use voltip_core::dictation::steps::REFINE_UNCONFIGURED;
use voltip_core::dictation::{DictationPorts, Refiner, SegmentProgress, Transcriber, long};
use voltip_core::history::HistoryStore;
use voltip_core::ui::RefineRetired;
use voltip_core::usage::LEDGER_FILE_NAME;
use voltip_core::vocabulary::Reply;
use voltip_core::{
    AppCore, BuiltIn, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, EngineIssue, EngineSettings, EngineStatus, ProviderId, RefineFailure,
    ResolvedEngines, SETTINGS_FILE_NAME, Scene, SceneDraft, SceneMatch, SceneOverrides, ServiceKind, Settings, SettingsStore,
};
use voltip_identity::{MemorySecretStore, SecretStore as _};

/// How long one step may take: a debug build on a busy machine writes, compresses and reads back a
/// long take's recording in one of them.
const STEP: Duration = Duration::from_secs(60);
/// A build without the clean-up.
const RETIRED: BuiltIn = BuiltIn { asr_url: Some("https://asr.test"), asr_token: Some("t"), ..BuiltIn::EMPTY };
/// A build with both services.
const BOTH: BuiltIn = BuiltIn { refine_url: Some("https://llm.test/v1"), refine_api_key: Some("k"), ..RETIRED };

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    store: Arc<MemorySecretStore>,
    /// `UiState.refine_retired` as the events so far leave it.
    notice: Option<RefineRetired>,
    settings: Settings,
    engines: Option<EngineStatus>,
    scenes: Vec<Scene>,
}

impl Node {
    /// A core of `build` over `dir`, read up to its import queue (sent after the notice).
    async fn start(dir: &Path, build: BuiltIn) -> Self {
        Self::start_on(dir, build, FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT)).await
    }

    /// [`Node::start`] recording `audio`, recognised by `transcriber`.
    async fn start_on(dir: &Path, build: BuiltIn, audio: FakeAudio, transcriber: FakeTranscriber) -> Self {
        let mut config = CoreConfig::new(dir.to_path_buf());
        config.default_device_name = "Retired Test".into();
        config.builtin_scenes = false;
        config.test_hooks.built_in = Some(build);
        // Before the closing day, whatever day it is.
        config.test_hooks.clock = Some(Arc::new(|| 1_798_000_000_000));
        let transcriber = Arc::new(transcriber);
        let ports = DictationPorts {
            audio: Arc::new(audio),
            injector: Arc::new(FakeInjector::paste()),
            factory: Arc::new(move |engines: &ResolvedEngines| {
                let refiner = engines.refine.as_ref().map(|_| Arc::new(FakeRefiner::ok("你好，世界。")) as Arc<dyn Refiner>);
                (transcriber.clone() as Arc<dyn Transcriber>, refiner)
            }),
            models: None,
            streaming: None,
            probe: None,
            service_probe: None,
            segmenter: None,
        };
        let store = Arc::new(MemorySecretStore::new());
        let (handle, events) = AppCore::start_with(config, store.clone(), ports).unwrap();
        let mut node = Self { handle, events, store, notice: None, settings: Settings::default(), engines: None, scenes: Vec::new() };
        node.wait(|e| matches!(e, CoreEvent::Imports(_)).then_some(())).await;
        node
    }

    async fn wait<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let ev = tokio::time::timeout(STEP, self.events.recv()).await.expect("event in time").expect("core alive");
            match &ev {
                CoreEvent::Ready { settings, .. } | CoreEvent::Settings(settings) => self.settings = settings.clone(),
                CoreEvent::Engines(status) => self.engines = Some(status.clone()),
                CoreEvent::Scenes(scenes) => self.scenes = scenes.clone(),
                CoreEvent::RefineRetired(notice) => self.notice = *notice,
                _ => {}
            }
            if let Some(v) = pick(&ev) {
                return v;
            }
        }
    }

    async fn send(&self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
    }

    /// `command`, and every event until its answer: how it ended, and the errors told meanwhile.
    async fn answered(&mut self, command: CoreCommand) -> (Result<(), String>, Vec<String>) {
        let (reply, answer) = Reply::channel();
        self.send(CoreCommand::Answered { command: Box::new(command), reply }).await;
        let result = tokio::time::timeout(STEP, answer).await.expect("an answer").expect("core alive");
        // The answer comes after the command's events: a marker behind it closes the list.
        self.send(CoreCommand::RefreshDevices).await;
        let mut errors = Vec::new();
        self.wait(|e| {
            if let CoreEvent::Error(message) = e {
                errors.push(message.clone());
            }
            matches!(e, CoreEvent::Devices(_)).then_some(())
        })
        .await;
        (result, errors)
    }

    /// Stop the running take; the phase it ends in.
    async fn stop_take(&mut self) -> DictationPhase {
        self.send(CoreCommand::DictationStop).await;
        self.wait(|e| if let CoreEvent::Dictation(s) = e { s.phase.is_terminal().then(|| s.phase.clone()) } else { None }).await
    }

    async fn stop(self) {
        self.handle.send(CoreCommand::Shutdown).await.unwrap();
        // The next core over the same directory opens its files.
        let mut events = self.events;
        while tokio::time::timeout(STEP, events.recv()).await.expect("the core ends").is_some() {}
    }
}

/// A user from before: the settings file of an app that carried the clean-up.
fn existing(dir: &Path, engines: EngineSettings) {
    SettingsStore::new(dir).save(&Settings { relay_enabled: false, engines, ..Settings::default() }).unwrap();
}

fn scene(name: &str, enabled: bool, refine_enabled: Option<bool>) -> CoreCommand {
    CoreCommand::SceneAdd(SceneDraft {
        name: name.into(),
        enabled,
        matching: SceneMatch { apps: vec![format!("{name}.app")], title_contains: Vec::new() },
        overrides: SceneOverrides { refine_enabled, ..SceneOverrides::default() },
    })
}

/// A new install of a build without the built-in clean-up starts with the clean-up off, says so in
/// a settings file at once, and is still a new install's file at the next start: no notice.
#[tokio::test]
async fn a_new_install_starts_with_the_clean_up_off_and_saves_that_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let node = Node::start(dir.path(), RETIRED).await;
    assert!(!node.settings.engines.refine_enabled);
    assert_eq!(node.settings.engines.llm_provider, ProviderId::Builtin, "nothing else is chosen for the user");
    assert_eq!(node.notice, None, "a new user never had the built-in clean-up");
    let saved = SettingsStore::new(dir.path()).load().unwrap();
    assert!(dir.path().join(SETTINGS_FILE_NAME).is_file() && !saved.engines.refine_enabled);
    assert_eq!(saved, Settings { engines: EngineSettings { refine_enabled: false, ..EngineSettings::default() }, ..Settings::default() });
    assert!(!dir.path().join(LEDGER_FILE_NAME).exists(), "a start alone uses nothing");
    node.stop().await;

    let node = Node::start(dir.path(), RETIRED).await;
    assert!(!node.settings.engines.refine_enabled, "the second start is not an existing user's");
    assert_eq!(node.notice, None);
    node.stop().await;

    // A source build without any built-in service: the same, nothing can clean up.
    let source = tempfile::tempdir().unwrap();
    let node = Node::start(source.path(), BuiltIn::EMPTY).await;
    assert!(!node.settings.engines.refine_enabled && source.path().join(SETTINGS_FILE_NAME).is_file());
    node.stop().await;

    // A build that carries the clean-up starts with it on: the defaults, saved as well.
    let own = tempfile::tempdir().unwrap();
    let node = Node::start(own.path(), BOTH).await;
    assert!(node.settings.engines.refine_enabled);
    assert_eq!(SettingsStore::new(own.path()).load().unwrap(), Settings::default());
    assert_eq!(node.notice, None);
    node.stop().await;
}

/// An existing user is told by what is on the disk: a settings file, a history from an app whose
/// settings were never changed, a corrupt settings file set aside. Their switch stays on.
#[tokio::test]
async fn an_existing_install_keeps_its_switch_and_gets_the_notice() {
    // A settings file, whatever it says about the clean-up (one from before the switch says nothing).
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":false}"#).unwrap();
    let node = Node::start(dir.path(), RETIRED).await;
    assert!(node.settings.engines.refine_enabled);
    assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }));
    assert_eq!(node.engines.as_ref().unwrap().refine_issue, Some(EngineIssue::BuiltinRetired));
    assert!(node.engines.as_ref().unwrap().asr_ready, "recognition goes on");
    let kept = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
    assert!(!kept.contains("refine_enabled"), "nothing was rewritten: {kept}");
    node.stop().await;

    // No settings file, but takes in the history.
    let dir = tempfile::tempdir().unwrap();
    HistoryStore::open(dir.path()).push(history_entry("以前的听写"), 100).unwrap();
    let node = Node::start(dir.path(), RETIRED).await;
    assert!(node.settings.engines.refine_enabled && !dir.path().join(SETTINGS_FILE_NAME).exists());
    assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }));
    node.stop().await;

    // A corrupt settings file: set aside at this start, and still there at the next.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(SETTINGS_FILE_NAME), b"{").unwrap();
    for start in ["the start that sets it aside", "the next one"] {
        let node = Node::start(dir.path(), RETIRED).await;
        assert!(node.settings.engines.refine_enabled, "{start}");
        assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }), "{start}");
        node.stop().await;
    }
}

/// A user who dictated without ever changing a setting and then cleared the history left neither a
/// settings file nor an entry, and the start that no longer had the built-in clean-up took them for
/// a new one: the switch went off without a word. Clearing the history leaves the usage record,
/// which every recognition writes; one that could not be read and was set aside says the same.
#[tokio::test]
async fn regression_a_cleared_history_does_not_make_a_new_install() {
    let dir = tempfile::tempdir().unwrap();
    let usage = dir.path().join(LEDGER_FILE_NAME);
    let mut node = Node::start(dir.path(), BOTH).await;
    assert!(!usage.exists(), "a start alone uses nothing");
    node.send(CoreCommand::DictationStart).await;
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
    assert!(matches!(node.stop_take().await, DictationPhase::Done { refined: true, .. }));
    node.wait(|e| matches!(e, CoreEvent::History { total: 1, .. }).then_some(())).await;
    node.send(CoreCommand::HistoryClear).await;
    node.wait(|e| matches!(e, CoreEvent::History { total: 0, .. }).then_some(())).await;
    // What the take used reaches the core on a queue of its own.
    let recorded = async {
        while !usage.is_file() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(STEP, recorded).await.expect("the use is recorded");
    node.stop().await;
    // The app of that user saved no settings until one was changed.
    std::fs::remove_file(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
    assert!(usage.is_file());

    let kept_on = |node: &Node, start: &str| {
        assert!(node.settings.engines.refine_enabled, "{start}");
        assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }), "{start}");
        assert!(!dir.path().join(SETTINGS_FILE_NAME).exists(), "{start}: nothing is written for the user");
    };
    let node = Node::start(dir.path(), RETIRED).await;
    kept_on(&node, "after the history was cleared");
    node.stop().await;

    std::fs::write(&usage, "{ not json").unwrap();
    for start in ["the start that sets the record aside", "the next one"] {
        let node = Node::start(dir.path(), RETIRED).await;
        kept_on(&node, start);
        assert!(!usage.exists(), "{start}");
        node.stop().await;
    }
}

/// The takes of an existing user: recognised and inserted as before, not cleaned up, with the
/// reason; a voice edit is refused before the microphone opens, and says where to go.
#[tokio::test]
async fn takes_are_recognised_without_the_clean_up_and_a_voice_edit_says_where_to_set_one_up() {
    let dir = tempfile::tempdir().unwrap();
    existing(dir.path(), EngineSettings::default());
    let mut node = Node::start(dir.path(), RETIRED).await;
    node.send(CoreCommand::DictationStart).await;
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
    let done = node.stop_take().await;
    let DictationPhase::Done { text, refined, refine_failure, refine_error, .. } = done else { panic!("{done:?}") };
    assert_eq!((text.as_str(), refined, refine_failure), (FAKE_TRANSCRIPT, false, Some(RefineFailure::Unconfigured)));
    assert!(refine_error.unwrap().contains("请在「AI 与模型」的「润色与问答模型」页添加并设为当前"));
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if s.phase == DictationPhase::Idle).then_some(())).await;

    node.send(CoreCommand::HotkeyEdge {
        pressed: true,
        at_ms: voltip_core::now_ms(),
        source: voltip_core::EdgeSource::Cli,
        purpose: voltip_core::TakeKind::Edit,
        chorded: false,
        joined: None,
    })
    .await;
    let mut listened = false;
    let failed = node
        .wait(|e| {
            let CoreEvent::Dictation(s) = e else { return None };
            listened |= matches!(s.phase, DictationPhase::Listening { .. });
            if let DictationPhase::Failed { code, message, .. } = &s.phase { Some((*code, message.clone())) } else { None }
        })
        .await;
    assert_eq!(failed.0, voltip_core::FailureCode::EditUnavailable);
    assert!(failed.1.contains("请在「AI 与模型」的「润色与问答模型」页添加并设为当前"), "{}", failed.1);
    assert!(!listened, "the microphone never opened");
    node.stop().await;
}

/// A recording past two minutes with more than 2000 characters, and no service to clean it up: it
/// was reported as over the built-in service's limit, a service this build does not have, so
/// nothing said that one has to be set up. The kept recording recognised again says the same.
#[tokio::test]
async fn regression_a_long_take_without_a_service_says_none_is_set_up() {
    let dir = tempfile::tempdir().unwrap();
    existing(dir.path(), EngineSettings::default());
    let mut node = Node::start_on(dir.path(), RETIRED, FakeAudio::speech().long(150), FakeTranscriber::numbered(500, &[], Duration::ZERO)).await;
    node.send(CoreCommand::DictationStart).await;
    let recognised = SegmentProgress { done: 5, total: 5 };
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if s.segments == Some(recognised)).then_some(())).await;
    let unconfigured = |phase: DictationPhase| {
        let DictationPhase::Done { text, raw_text, refined, refine_failure, refine_error, .. } = phase else { panic!("{phase:?}") };
        assert!(raw_text.chars().count() > long::REFINE_MAX_CHARS && text == raw_text);
        assert_eq!((refined, refine_failure, refine_error.as_deref()), (false, Some(RefineFailure::Unconfigured), Some(REFINE_UNCONFIGURED)));
    };
    unconfigured(node.stop_take().await);
    let entry = node.wait(|e| if let CoreEvent::History { recent, .. } = e { recent.first().cloned() } else { None }).await;
    assert_eq!(entry.refine_failure, Some(RefineFailure::Unconfigured));

    let kept =
        |e: &CoreEvent| if let CoreEvent::AudioCache(v) = e { v.recordings.first().filter(|r| r.status.entry() == Some(entry.id)).map(|r| r.id) } else { None };
    let id = node.wait(kept).await;
    node.send(CoreCommand::AudioRetake { id, models: RetakeModels::default() }).await;
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Processing { .. })).then_some(())).await;
    let again = node.wait(|e| if let CoreEvent::Dictation(s) = e { s.phase.is_terminal().then(|| s.phase.clone()) } else { None }).await;
    unconfigured(again);
    node.stop().await;
}

/// The notice counts the enabled scenes that ask for a clean-up by themselves, follows them and the
/// global switch, and goes once nothing asks.
#[tokio::test]
async fn the_notice_follows_the_switch_and_the_scenes() {
    let dir = tempfile::tempdir().unwrap();
    existing(dir.path(), EngineSettings::default());
    let mut node = Node::start(dir.path(), RETIRED).await;
    assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }));

    node.send(scene("邮件", true, Some(true))).await;
    let counted = |scenes: u32| move |e: &CoreEvent| matches!(e, CoreEvent::RefineRetired(Some(n)) if n.scenes == scenes).then_some(());
    node.wait(counted(1)).await;
    // A scene that is off, one that switches the clean-up off, one that says nothing: not counted.
    for (name, enabled, refine) in [("停用", false, Some(true)), ("关闭", true, Some(false)), ("无关", true, None)] {
        let (result, errors) = node.answered(scene(name, enabled, refine)).await;
        assert!(result.is_ok() && errors.is_empty());
        assert_eq!(node.notice, Some(RefineRetired { scenes: 1 }), "{name}");
    }

    // 仅使用语音识别: the global switch off. The scene still asks, so the notice stays.
    let off = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
    let (result, _) = node.answered(CoreCommand::SetEngines(off)).await;
    assert!(result.is_ok());
    assert_eq!(node.notice, Some(RefineRetired { scenes: 1 }));
    let mail = node.scenes.iter().find(|s| s.name == "邮件").unwrap().id;
    let (result, _) = node.answered(CoreCommand::SceneRemove(mail)).await;
    assert!(result.is_ok());
    assert_eq!(node.notice, None, "nothing asks for a clean-up");

    // On again: it is back, and a provider of the user's own ends it, with or without a key.
    let (_, _) = node.answered(CoreCommand::SetEngines(EngineSettings::default())).await;
    assert_eq!(node.notice, Some(RefineRetired { scenes: 0 }));
    let (_, _) = node.answered(CoreCommand::SetEngines(EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() })).await;
    assert_eq!(node.notice, None);
    node.stop().await;
}

/// Closed, it is gone for good; closing one that is not shown marks nothing as read.
#[tokio::test]
async fn a_closed_notice_stays_away_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let off = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
    existing(dir.path(), off.clone());
    let mut node = Node::start(dir.path(), RETIRED).await;
    assert_eq!(node.notice, None, "the user switched the clean-up off");
    let (result, _) = node.answered(CoreCommand::RefineRetiredClose).await;
    assert!(result.is_ok() && !node.settings.refine_retired_seen);

    let (_, _) = node.answered(CoreCommand::SetEngines(EngineSettings::default())).await;
    assert!(node.notice.is_some());
    let (result, _) = node.answered(CoreCommand::RefineRetiredClose).await;
    assert!(result.is_ok());
    assert_eq!((node.notice, node.settings.refine_retired_seen), (None, true));
    node.stop().await;

    let mut node = Node::start(dir.path(), RETIRED).await;
    assert_eq!(node.notice, None);
    assert!(node.settings.refine_retired_seen && node.settings.engines.refine_enabled, "the settings keep the user's choices");
    let (_, _) = node.answered(CoreCommand::SetEngines(EngineSettings { output_language: Some("en".into()), ..EngineSettings::default() })).await;
    assert_eq!(node.notice, None, "a later change does not bring it back");
    node.stop().await;
}

/// A build that still carries the clean-up, and one that never had a built-in service, show no
/// notice and keep their own reasons.
#[tokio::test]
async fn builds_that_retired_nothing_have_no_notice() {
    for (build, issue) in [(BOTH, None), (BuiltIn::EMPTY, Some(EngineIssue::NoProvider))] {
        let dir = tempfile::tempdir().unwrap();
        existing(dir.path(), EngineSettings::default());
        let mut node = Node::start(dir.path(), build).await;
        assert_eq!((node.notice, node.engines.as_ref().unwrap().refine_issue), (None, issue));
        let (_, _) = node.answered(scene("邮件", true, Some(true))).await;
        assert_eq!(node.notice, None);
        node.stop().await;
    }
}

/// A form that saves a provider learns how each step ended: the key first, then the settings. A
/// refusal goes to it alone, in the words the interface would have shown.
#[tokio::test]
async fn an_answered_command_says_whether_it_was_saved_and_tells_nobody_else() {
    let dir = tempfile::tempdir().unwrap();
    existing(dir.path(), EngineSettings::default());
    let mut node = Node::start(dir.path(), RETIRED).await;
    let key = |value: &str| CoreCommand::SetProviderKey { provider: ProviderId::Groq, kind: ServiceKind::Llm, value: Some(value.into()) };

    node.store.set_unavailable(true);
    let (refused, errors) = node.answered(key("gsk_example")).await;
    assert!(refused.unwrap_err().contains("secret store unavailable"));
    assert!(errors.is_empty(), "{errors:?}");
    let groq = |status: &EngineStatus| status.providers.iter().find(|p| p.id == ProviderId::Groq).unwrap().llm.clone().unwrap().key.set;
    assert!(!groq(node.engines.as_ref().unwrap()));

    node.store.set_unavailable(false);
    let (saved, errors) = node.answered(key("gsk_example")).await;
    assert_eq!((saved, errors.len()), (Ok(()), 0));
    assert!(groq(node.engines.as_ref().unwrap()));
    assert!(node.store.get("provider-key.groq").unwrap().is_some());

    // A refused engine block changes nothing and says why.
    let bad = EngineSettings { llm_provider: ProviderId::Local, ..EngineSettings::default() };
    let (refused, errors) = node.answered(CoreCommand::SetEngines(bad)).await;
    assert_eq!(refused.unwrap_err(), "llm_provider: local 不提供 AI 润色");
    assert!(errors.is_empty(), "{errors:?}");
    let (saved, _) = node.answered(CoreCommand::SetEngines(EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() })).await;
    assert_eq!(saved, Ok(()));
    let status = node.engines.clone().unwrap();
    assert_eq!((status.llm_provider, status.refine_ready), (Some(ProviderId::Groq), true));
    // The same commands without a caller waiting tell the interface, as before.
    node.send(CoreCommand::SetEngines(EngineSettings { llm_provider: ProviderId::Local, ..EngineSettings::default() })).await;
    let told = node.wait(|e| if let CoreEvent::Error(message) = e { Some(message.clone()) } else { None }).await;
    assert_eq!(told, "llm_provider: local 不提供 AI 润色");
    node.stop().await;
}

/// The core took the new engine block over before it was written, so a full disk left a provider
/// the user was told was not saved in use from the next change on, and the next save of anything
/// else wrote it.
#[tokio::test]
async fn regression_engines_that_could_not_be_written_are_not_used() {
    let dir = tempfile::tempdir().unwrap();
    existing(dir.path(), EngineSettings::default());
    let mut node = Node::start(dir.path(), RETIRED).await;
    // The settings are written to `settings.json.tmp` first: a directory of that name fails them.
    let blocked = dir.path().join("settings.json.tmp");
    std::fs::create_dir(&blocked).unwrap();
    let (refused, _) = node.answered(CoreCommand::SetEngines(EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() })).await;
    assert!(refused.unwrap_err().starts_with("settings: "));
    std::fs::remove_dir(&blocked).unwrap();

    // Anything else saved afterwards: the provider is still the one from before.
    let (saved, _) = node.answered(CoreCommand::SetPhoneTalk(voltip_core::PhoneTalkMode::Tap)).await;
    assert_eq!(saved, Ok(()));
    assert_eq!(node.settings.engines.llm_provider, ProviderId::Builtin);
    assert_eq!(SettingsStore::new(dir.path()).load().unwrap().engines.llm_provider, ProviderId::Builtin);
    node.stop().await;
}

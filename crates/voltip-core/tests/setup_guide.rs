#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The setup guide opens by itself on a new install (docs/dictation.md §15.1), through the real core
//! task: the desktop shell's switch marks a directory nobody used before, at once and whatever else
//! a new install writes; the mark stays through changes and restarts until the guide is left; and
//! nobody who used the app before gets it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;
use voltip_core::dictation::fakes::history_entry;
use voltip_core::history::HistoryStore;
use voltip_core::presets::PresetStore;
use voltip_core::scenes::SceneStore;
use voltip_core::usage::LEDGER_FILE_NAME;
use voltip_core::vocabulary::{DictionaryStore, Reply, RuleStore};
use voltip_core::{
    AppCore, BuiltIn, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictionaryDraft, EntrySource, HostKeys, KeyHost, Language, PresetDraft, RuleDraft,
    RuleKind, SETTINGS_FILE_NAME, SceneDraft, SceneMatch, SceneOverrides, Settings, SettingsStore, SoloKey,
};
use voltip_crypto::PublicKey;
use voltip_identity::{MemorySecretStore, TrustedDeviceStore};
use voltip_protocol::{DeviceId, DeviceInfo, Platform};

const STEP: Duration = Duration::from_secs(20);
/// Both built-in services: nothing a new install writes on their account.
const BUILT: BuiltIn =
    BuiltIn { asr_url: Some("https://asr.test"), asr_token: Some("t"), refine_url: Some("https://llm.test/v1"), refine_api_key: Some("k"), ..BuiltIn::EMPTY };

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    settings: Settings,
    /// Every `settings` event so far.
    told: usize,
}

/// The configuration of a shell with a setup guide, whose new install differs from the defaults in
/// nothing else: both built-in services, on a day the clean-up is open (docs/dictation.md §3.19), and
/// no word of the keyboard or the language.
fn with_guide(dir: &Path) -> CoreConfig {
    let mut config = CoreConfig::new(dir.to_path_buf());
    config.default_device_name = "Setup Guide Test".into();
    config.test_hooks.built_in = Some(BUILT);
    config.test_hooks.clock = Some(Arc::new(|| 1_798_000_000_000));
    config.opens_setup_guide = true;
    config
}

fn saved(dir: &Path) -> Settings {
    SettingsStore::new(dir).load().unwrap()
}

impl Node {
    /// A core of `config`, read up to its import queue (sent after its own devices).
    async fn start(config: CoreConfig) -> Self {
        let (handle, events) = AppCore::start(config, Arc::new(MemorySecretStore::new())).unwrap();
        let mut node = Self { handle, events, settings: Settings::default(), told: 0 };
        node.until(|e| matches!(e, CoreEvent::Imports(_))).await;
        node
    }

    async fn until(&mut self, mut done: impl FnMut(&CoreEvent) -> bool) {
        loop {
            let event = tokio::time::timeout(STEP, self.events.recv()).await.expect("event in time").expect("core alive");
            match &event {
                CoreEvent::Ready { settings, .. } => self.settings = settings.clone(),
                CoreEvent::Settings(settings) => {
                    self.settings = settings.clone();
                    self.told += 1;
                }
                _ => {}
            }
            if done(&event) {
                return;
            }
        }
    }

    /// `command`, and every event it caused.
    async fn run(&mut self, command: CoreCommand) {
        let (reply, answer) = Reply::channel();
        self.handle.send(CoreCommand::Answered { command: Box::new(command), reply }).await.unwrap();
        tokio::time::timeout(STEP, answer).await.expect("an answer").expect("core alive").unwrap();
        // The answer comes after the command's events: a marker behind it closes the list.
        self.handle.send(CoreCommand::RefreshDevices).await.unwrap();
        self.until(|e| matches!(e, CoreEvent::Devices(_))).await;
    }

    async fn stop(mut self) {
        self.handle.send(CoreCommand::Shutdown).await.unwrap();
        while tokio::time::timeout(STEP, self.events.recv()).await.expect("the core ends").is_some() {}
    }
}

/// Written before the first start does anything else, even where nothing else of a new install has
/// to be: a start that dies later leaves it, and the next start, which has a settings file, still
/// opens the guide. It outlives every other change, and leaving the guide clears it for good.
#[tokio::test]
async fn a_new_install_opens_the_setup_guide_until_it_is_left() {
    let dir = tempfile::tempdir().unwrap();
    // The core is up, and its task has not run yet (this runtime has one thread).
    let started = AppCore::start(with_guide(dir.path()), Arc::new(MemorySecretStore::new())).unwrap();
    assert_eq!(saved(dir.path()), Settings { setup_guide_pending: true, ..Settings::default() }, "saved at once, and nothing else differs");
    drop(started);

    let mut node = Node::start(with_guide(dir.path())).await;
    assert!(node.settings.setup_guide_pending, "the start before never got to the guide");
    node.run(CoreCommand::SetSoloKey(Some(SoloKey::RightCtrl))).await;
    assert!(node.settings.setup_guide_pending && saved(dir.path()).setup_guide_pending, "a setting changed in the guide");
    node.stop().await;

    let mut node = Node::start(with_guide(dir.path())).await;
    assert!(node.settings.setup_guide_pending, "closed without leaving the guide");
    node.run(CoreCommand::SetupGuideClose).await;
    assert_eq!((node.settings.setup_guide_pending, node.told), (false, 1));
    assert_eq!(saved(dir.path()), Settings { solo_key: Some(SoloKey::RightCtrl), ..Settings::default() }, "nothing but the flag changed");
    let file = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
    assert!(!file.contains("setup_guide_pending"), "{file}");
    node.run(CoreCommand::SetupGuideClose).await;
    assert_eq!(node.told, 1, "left once more: nothing to clear, nothing told");
    node.stop().await;

    let node = Node::start(with_guide(dir.path())).await;
    assert!(!node.settings.setup_guide_pending);
    node.stop().await;
}

/// The first save writes `settings.json.tmp` and renames it. A start that ended in between left
/// only that, which read as a settings file set aside: the guide never opened.
#[tokio::test]
async fn regression_a_first_save_that_was_cut_short_still_opens_the_guide() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(format!("{SETTINGS_FILE_NAME}.tmp")), "{\"schema\"").unwrap();
    let node = Node::start(with_guide(dir.path())).await;
    assert!(node.settings.setup_guide_pending && saved(dir.path()).setup_guide_pending);
    node.stop().await;
}

/// Beside what else a new install starts with.
#[tokio::test]
async fn the_guide_joins_what_else_a_new_install_starts_with() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = with_guide(dir.path());
    config.test_hooks.built_in = Some(BuiltIn::EMPTY);
    config.host_keys = Some(HostKeys { host: KeyHost::Windows, solo_combos: true, altgr: false, ctrl_alt_types: false });
    config.system_language = Some(Language::En);
    let node = Node::start(config).await;
    let settings = saved(dir.path());
    assert_eq!(settings, node.settings);
    assert!(settings.setup_guide_pending && !settings.engines.refine_enabled);
    assert_eq!((settings.solo_key, settings.translate_target.as_str()), (Some(SoloKey::RightAlt), "zh"));
    node.stop().await;
}

/// A shell without such a guide (the phone, the local speech service) marks nothing. Its new install
/// writes the defaults: without a file a later start would take it for one from before them.
#[tokio::test]
async fn a_shell_without_a_setup_guide_marks_nothing() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!CoreConfig::new(dir.path().to_path_buf()).opens_setup_guide, "a shell has to ask for it");
    let node = Node::start(CoreConfig { opens_setup_guide: false, ..with_guide(dir.path()) }).await;
    assert_eq!(node.settings, Settings::default());
    assert_eq!(saved(dir.path()), Settings::default());
    node.stop().await;
}

/// Everyone who used the app before starts on the home page: with a settings file (kept by an
/// update, or copied from another computer), with takes in the history, with the usage record a
/// cleared history leaves, with a settings file that could not be read and was set aside. Nothing
/// is written for them.
#[tokio::test]
async fn an_existing_install_never_opens_the_guide_by_itself() {
    let old = r#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":false}"#;
    for (case, file, text) in [
        ("a settings file", SETTINGS_FILE_NAME, old),
        ("the usage record", LEDGER_FILE_NAME, r#"{"days":{}}"#),
        ("an unreadable usage record", LEDGER_FILE_NAME, "{ not json"),
        ("an unreadable settings file", SETTINGS_FILE_NAME, "{"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(file), text).unwrap();
        for start in ["the first start", "the next one"] {
            let node = Node::start(with_guide(dir.path())).await;
            assert!(!node.settings.setup_guide_pending, "{case}, {start}");
            node.stop().await;
        }
        let settings = dir.path().join(SETTINGS_FILE_NAME);
        assert_eq!(std::fs::read_to_string(settings).ok().as_deref(), (case == "a settings file").then_some(old), "{case}");
    }

    let dir = tempfile::tempdir().unwrap();
    HistoryStore::open(dir.path()).push(history_entry("以前的听写"), 100).unwrap();
    let node = Node::start(with_guide(dir.path())).await;
    assert!(!node.settings.setup_guide_pending && !dir.path().join(SETTINGS_FILE_NAME).exists());
    node.stop().await;
}

/// An update of an app whose settings nobody ever changed and that nobody dictated with: the lists
/// the user filled, and a paired phone, say that it was used. The built-in scenes, which every start
/// writes, do not.
#[tokio::test]
async fn regression_an_install_with_something_of_the_users_in_it_never_opens_the_guide_by_itself() {
    let add = |what: &str, dir: &Path| match what {
        "a dictionary entry" => {
            let draft = DictionaryDraft { term: "Voltip".into(), heard_as: Vec::new(), enabled: true };
            DictionaryStore::open(dir).0.add(&draft, EntrySource::Manual, 1).map(drop).unwrap();
        }
        "a rule" => {
            let draft = RuleDraft {
                name: "句号".into(),
                kind: RuleKind::Literal,
                pattern: "句号".into(),
                replacement: "。".into(),
                case_sensitive: true,
                enabled: true,
            };
            RuleStore::open(dir).0.add(&draft, 1).map(drop).unwrap();
        }
        "a scene" => {
            let matching = SceneMatch { apps: vec!["code".into()], title_contains: Vec::new() };
            let draft = SceneDraft { name: "代码".into(), enabled: true, matching, overrides: SceneOverrides::default() };
            SceneStore::open_on(dir, Platform::current(), 1).0.add(&draft, 1).map(drop).unwrap();
        }
        "a preset" => PresetStore::open(dir).0.add(&PresetDraft { name: "周报".into(), prompt: "整理成周报".into() }, 1).map(drop).unwrap(),
        "a paired phone" => {
            let info = DeviceInfo { device_id: DeviceId::random(), name: "手机".into(), platform: Platform::Android };
            TrustedDeviceStore::open(dir).unwrap().trust(&info, PublicKey([7; 32]), 1).map(drop).unwrap();
        }
        _ => drop(SceneStore::open_on(dir, Platform::current(), 1)),
    };
    for (what, opens) in
        [("a dictionary entry", false), ("a rule", false), ("a scene", false), ("a preset", false), ("a paired phone", false), ("the built-in scenes", true)]
    {
        let dir = tempfile::tempdir().unwrap();
        add(what, dir.path());
        for start in ["the first start", "the next one"] {
            let node = Node::start(CoreConfig { builtin_scenes: true, ..with_guide(dir.path()) }).await;
            assert_eq!(node.settings.setup_guide_pending, opens, "{what}, {start}");
            node.stop().await;
        }
    }
}

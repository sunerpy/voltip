#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The automatic prompts (docs/dictation.md §40) through the real core task, on the dictation fakes
//! and a clock of the test's own: a new install is introduced to nothing and its third successful
//! take invites a Star; an upgrade is introduced once and a downgrade never; only successful takes
//! count, whatever the history keeps, and a recording recognised again does not; the setup guide
//! and the closing dialog take the day, and the next day is free again.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc;
use voltip_core::audio_cache::{KeptStatus, RetakeModels};
use voltip_core::dictation::fakes::{FakeAudio, FakeInjector, FakeRefiner, FakeTranscriber};
use voltip_core::dictation::{DictationPorts, Refiner, Transcriber};
use voltip_core::prompts::{PROMPTS_FILE_NAME, PromptRecord, PromptShown, PromptsView, StarMoment, WHATS_NEW_BASELINE, WhatsNewDue};
use voltip_core::{
    AppCore, BuiltIn, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, HistorySettings, RefineReminder, ResolvedEngines, Settings, SettingsStore,
};
use voltip_identity::MemorySecretStore;

const STEP: Duration = Duration::from_secs(20);
const DAY: u64 = 24 * 60 * 60 * 1000;
/// Both built-in services, so that a new install's first take needs nothing set up.
const BUILT: BuiltIn =
    BuiltIn { asr_url: Some("https://asr.test"), asr_token: Some("t"), refine_url: Some("https://llm.test/v1"), refine_api_key: Some("k"), ..BuiltIn::EMPTY };
/// 2027-01-04 09:00 in Beijing; the built-in clean-up's closing is announced, not due.
const MONDAY: u64 = 1_799_024_400_000;
/// Beijing.
const OFFSET: i32 = 8 * 3600;

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    /// `UiState.prompts` as last told.
    prompts: Option<PromptsView>,
}

/// The test's clock for the prompts, which it moves by hand.
fn clock(at: u64) -> Arc<AtomicU64> {
    Arc::new(AtomicU64::new(at))
}

fn config(dir: &Path, version: &str, clock: &Arc<AtomicU64>) -> CoreConfig {
    let mut config = CoreConfig::new(dir.to_path_buf());
    config.default_device_name = "Prompts Test".into();
    config.app_version = version.into();
    config.tick = Duration::from_millis(20);
    config.test_hooks.built_in = Some(BUILT);
    config.test_hooks.clock = Some(Arc::new(|| MONDAY));
    let at = clock.clone();
    config.test_hooks.prompts_clock = Some(Arc::new(move || at.load(Ordering::SeqCst)));
    config.test_hooks.prompts_offset = Some(Arc::new(|_| OFFSET));
    config
}

/// A directory an earlier version used: settings saved, relay off.
fn upgraded() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, ..Settings::default() }).unwrap();
    dir
}

fn record(dir: &Path) -> PromptRecord {
    serde_json::from_slice(&std::fs::read(dir.join(PROMPTS_FILE_NAME)).unwrap()).unwrap()
}

impl Node {
    /// A core of `config` whose recogniser is `transcriber`, read up to its first word of the prompts.
    async fn start(config: CoreConfig, transcriber: Arc<FakeTranscriber>) -> Self {
        let refiner = Arc::new(FakeRefiner::ok("你好。"));
        let ports = DictationPorts {
            audio: Arc::new(FakeAudio::speech()),
            injector: Arc::new(FakeInjector::paste()),
            factory: Arc::new(move |_: &ResolvedEngines| (transcriber.clone() as Arc<dyn Transcriber>, Some(refiner.clone() as Arc<dyn Refiner>))),
            models: None,
            streaming: None,
            probe: None,
            service_probe: None,
            segmenter: None,
        };
        let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
        let mut node = Self { handle, events, prompts: None };
        node.prompts_until(|_| true).await;
        node
    }

    async fn next(&mut self) -> CoreEvent {
        let event = tokio::time::timeout(STEP, self.events.recv()).await.expect("event in time").expect("core alive");
        if let CoreEvent::Prompts(view) = &event {
            self.prompts = Some(view.clone());
        }
        event
    }

    async fn until<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let event = self.next().await;
            if let Some(value) = pick(&event) {
                return value;
            }
        }
    }

    /// The prompts as they are once `done` says so; the ones told last when they say so already.
    async fn prompts_until(&mut self, mut done: impl FnMut(&PromptsView) -> bool) -> PromptsView {
        if let Some(view) = self.prompts.clone().filter(|v| done(v)) {
            return view;
        }
        self.until(|e| match e {
            CoreEvent::Prompts(view) if done(view) => Some(view.clone()),
            _ => None,
        })
        .await
    }

    /// `command`, and every event it caused: the marker behind it closes the list.
    async fn run(&mut self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
        self.handle.send(CoreCommand::RefreshDevices).await.unwrap();
        self.until(|e| matches!(e, CoreEvent::Devices(_)).then_some(())).await;
    }

    /// One take, start to its end.
    async fn take(&mut self) -> DictationPhase {
        self.handle.send(CoreCommand::DictationStart).await.unwrap();
        self.until(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
        self.handle.send(CoreCommand::DictationStop).await.unwrap();
        self.until(|e| match e {
            CoreEvent::Dictation(s) if s.phase.is_terminal() => Some(s.phase.clone()),
            _ => None,
        })
        .await
    }

    /// One successful take, counted.
    async fn counted_take(&mut self) -> PromptsView {
        let before = self.prompts.as_ref().map_or(0, |v| v.stats.takes);
        assert!(matches!(self.take().await, DictationPhase::Done { .. }));
        self.prompts_until(|v| v.stats.takes == before + 1).await
    }

    async fn stop(mut self) {
        self.handle.send(CoreCommand::Shutdown).await.unwrap();
        while tokio::time::timeout(STEP, self.events.recv()).await.expect("the core ends").is_some() {}
    }
}

#[tokio::test]
async fn a_new_install_is_introduced_to_nothing_and_its_third_take_invites_a_star() {
    let dir = tempfile::tempdir().unwrap();
    let time = clock(MONDAY);
    let mut node = Node::start(config(dir.path(), "0.4.1", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    let first = node.prompts.clone().unwrap();
    assert_eq!(first, PromptsView::default(), "nothing due, nothing counted");
    let saved = record(dir.path());
    assert_eq!((saved.install, saved.last_seen_version.as_deref()), (voltip_core::prompts::Install::Fresh, Some("0.4.1")));

    node.counted_take().await;
    assert_eq!(node.counted_take().await.star, None);
    let third = node.counted_take().await;
    assert_eq!(third.star, Some(StarMoment::FirstSuccess));
    assert_eq!((third.stats.takes, third.stats.days, third.stats.saved_ms), (3, 1, 3 * 2_850), "three takes of 1.5 s, × 1.9");

    node.run(CoreCommand::PromptShown(PromptShown::Star(StarMoment::FirstSuccess))).await;
    assert_eq!(node.prompts.clone().unwrap().star, None);
    node.run(CoreCommand::StarOpened).await;
    node.run(CoreCommand::WechatFollowed).await;
    let view = node.prompts.clone().unwrap();
    assert!(view.star_opened && view.wechat_followed, "{view:?}");
    node.stop().await;

    // The next start knows all of it.
    let node = Node::start(config(dir.path(), "0.4.1", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    let again = node.prompts.clone().unwrap();
    assert!(again.star_opened && again.wechat_followed && again.stats.takes == 3 && again.whats_new.is_none(), "{again:?}");
    node.stop().await;
}

#[tokio::test]
async fn an_upgrade_is_introduced_once_and_a_downgrade_to_nothing() {
    let dir = upgraded();
    let time = clock(MONDAY);
    let mut node = Node::start(config(dir.path(), "0.4.2", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    let due = WhatsNewDue { since: WHATS_NEW_BASELINE.into(), running: "0.4.2".into() };
    assert_eq!(node.prompts.clone().unwrap().whats_new, Some(due));
    assert_eq!(record(dir.path()).install, voltip_core::prompts::Install::Upgrade);
    node.run(CoreCommand::PromptShown(PromptShown::WhatsNew { silent: false })).await;
    assert_eq!(node.prompts.clone().unwrap().whats_new, None);
    let saved = record(dir.path());
    assert_eq!((saved.last_seen_version.as_deref(), saved.day_slot.as_deref()), (Some("0.4.2"), Some("2027-01-04")));
    node.stop().await;

    // An older version: nothing, and the version seen stays.
    let mut node = Node::start(config(dir.path(), "0.4.1", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    node.run(CoreCommand::PromptShown(PromptShown::WhatsNew { silent: false })).await;
    assert_eq!(node.prompts.clone().unwrap().whats_new, None);
    node.stop().await;
    assert_eq!(record(dir.path()).last_seen_version.as_deref(), Some("0.4.2"));

    // A newer one, the next day: since the one seen. With nothing for this platform it is passed
    // over, and the day stays free.
    time.store(MONDAY + DAY, Ordering::SeqCst);
    let mut node = Node::start(config(dir.path(), "0.4.3", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    assert_eq!(node.prompts.clone().unwrap().whats_new, Some(WhatsNewDue { since: "0.4.2".into(), running: "0.4.3".into() }));
    node.run(CoreCommand::PromptShown(PromptShown::WhatsNew { silent: true })).await;
    assert_eq!(node.prompts.clone().unwrap().whats_new, None);
    let saved = record(dir.path());
    assert_eq!((saved.last_seen_version.as_deref(), saved.day_slot.as_deref()), (Some("0.4.3"), Some("2027-01-04")));
    node.stop().await;
}

#[tokio::test]
async fn only_successful_takes_count_and_neither_the_history_nor_a_second_recognition_changes_that() {
    let dir = upgraded();
    // 23:58 in Beijing.
    let time = clock(MONDAY + 14 * 60 * 60 * 1000 + 58 * 60 * 1000);
    // The first request fails, the others answer.
    let transcriber = Arc::new(FakeTranscriber::numbered(0, &[1], Duration::ZERO));
    let mut node = Node::start(config(dir.path(), "0.4.1", &time), transcriber).await;
    assert!(matches!(node.take().await, DictationPhase::Failed { .. }));
    let one = node.counted_take().await;
    assert_eq!((one.stats.takes, one.stats.days), (1, 1), "the failed take is not counted");

    // The kept recording of the counted take, recognised again onto the clipboard: no take of the user's.
    let id = node
        .until(|e| match e {
            CoreEvent::AudioCache(v) => v.recordings.iter().find(|r| matches!(r.status, KeptStatus::Recognized { .. })).map(|r| r.id),
            _ => None,
        })
        .await;
    node.handle.send(CoreCommand::AudioRetake { id, models: RetakeModels::default() }).await.unwrap();
    node.until(|e| matches!(e, CoreEvent::History { recent, .. } if recent.len() == 2).then_some(())).await;
    assert_eq!(node.prompts.clone().unwrap().stats.takes, 1);

    // With the history off, past local midnight: counted, on a day of its own.
    node.run(CoreCommand::SetHistory(HistorySettings { enabled: false, ..HistorySettings::default() })).await;
    time.store(MONDAY + 15 * 60 * 60 * 1000 + 1_000, Ordering::SeqCst);
    let two = node.counted_take().await;
    assert_eq!((two.stats.takes, two.stats.days), (2, 2));
    node.stop().await;
    assert_eq!(record(dir.path()).last_day.as_deref(), Some("2027-01-05"));
}

#[tokio::test]
async fn regression_the_first_success_outlasts_the_day_the_setup_guide_took() {
    // The guide takes a new install's first day, and its three takes that day make the first
    // success due. Gone after 24 h, it was gone by the time the next free day came round.
    let dir = tempfile::tempdir().unwrap();
    let time = clock(MONDAY);
    let mut guided = config(dir.path(), "0.4.1", &time);
    guided.opens_setup_guide = true;
    let mut node = Node::start(guided, Arc::new(FakeTranscriber::ok("你好"))).await;
    node.run(CoreCommand::SetupGuideClose).await;
    for _ in 0..3 {
        node.counted_take().await;
    }
    assert_eq!(node.prompts.clone().unwrap().star, None, "the guide had the day");
    // Two days later: the core's own tick tells it. Its other events go on meanwhile, so the wait
    // has a bound of its own.
    time.store(MONDAY + 2 * DAY, Ordering::SeqCst);
    let later = tokio::time::timeout(STEP, node.prompts_until(|v| v.star.is_some())).await.expect("the first success two days later");
    assert_eq!(later.star, Some(StarMoment::FirstSuccess));
    node.stop().await;
}

#[tokio::test]
async fn the_setup_guide_and_the_closing_dialog_take_the_day_and_the_next_day_is_free() {
    // A new install's guide.
    let dir = tempfile::tempdir().unwrap();
    let time = clock(MONDAY);
    let mut guided = config(dir.path(), "0.4.1", &time);
    guided.opens_setup_guide = true;
    let mut node = Node::start(guided, Arc::new(FakeTranscriber::ok("你好"))).await;
    assert_eq!(record(dir.path()).day_slot, None);
    node.run(CoreCommand::SetupGuideClose).await;
    assert_eq!(record(dir.path()).day_slot.as_deref(), Some("2027-01-04"));
    node.stop().await;

    // An upgrade whose closing dialog is answered: what's new waits for the next day.
    let dir = upgraded();
    let mut node = Node::start(config(dir.path(), "0.4.2", &time), Arc::new(FakeTranscriber::ok("你好"))).await;
    assert!(node.prompts.clone().unwrap().whats_new.is_some());
    node.run(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
    assert_eq!(node.prompts.clone().unwrap().whats_new, None);
    assert_eq!(record(dir.path()).day_slot.as_deref(), Some("2027-01-04"));
    // Midnight in Beijing: the core's own tick tells it.
    time.store(MONDAY + 15 * 60 * 60 * 1000, Ordering::SeqCst);
    let next = node.prompts_until(|v| v.whats_new.is_some()).await;
    assert_eq!(next.whats_new, Some(WhatsNewDue { since: WHATS_NEW_BASELINE.into(), running: "0.4.2".into() }));
    node.stop().await;
}

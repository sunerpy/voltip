#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The icons of the applications in front (docs/dictation.md §18.12) through the real core task: a
//! take on the fakes has the application's icon fetched, a system that never answers holds up
//! nothing — not the take, not the history, not a query beyond its bound, not the shutdown —, a
//! clear and a switch-off of the history drop what is on its way, and a start deletes the icons of
//! applications the history no longer names.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use voltip_core::app_icons::{APP_ICONS_DIR, AppIcons, QUERY_WAIT};
use voltip_core::dictation::DictationPorts;
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeIcons, FakeInjector, FakeProbe, fake_engines, png_icon, ports};
use voltip_core::{AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, HistoryReader, HistorySettings, Settings, SettingsStore};
use voltip_identity::MemorySecretStore;

const STEP: Duration = Duration::from_secs(10);
/// Far less than a held icon takes (30 s), and more than a busy machine needs for a take on the
/// fakes.
const PROMPT: Duration = Duration::from_secs(8);
const RED: [u8; 4] = [255, 0, 0, 255];

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    icons: Arc<AppIcons>,
    source: Arc<FakeIcons>,
    probe: Arc<FakeProbe>,
    injector: Arc<FakeInjector>,
}

/// A core whose probe names 「Code」 with its window.
fn start(dir: &Path, source: Arc<FakeIcons>) -> Node {
    if !dir.join(voltip_core::SETTINGS_FILE_NAME).exists() {
        SettingsStore::new(dir).save(&Settings { relay_enabled: false, engines: fake_engines(), ..Settings::default() }).unwrap();
    }
    let probe = Arc::new(FakeProbe::app("Code.exe", "Code", None));
    probe.set_window(Some(42));
    let injector = Arc::new(FakeInjector::paste());
    let mut cfg = CoreConfig::new(dir.to_path_buf());
    let icons = AppIcons::new(dir, source.clone());
    cfg.app_icons = Some(icons.clone());
    let ports = DictationPorts { probe: Some(probe.clone()), injector: injector.clone(), ..ports() };
    let (handle, events) = AppCore::start_with(cfg, Arc::new(MemorySecretStore::new()), ports).unwrap();
    Node { handle, events, icons, source, probe, injector }
}

impl Node {
    async fn wait<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let event = tokio::time::timeout(STEP, self.events.recv()).await.expect("event within 10 s").expect("core alive");
            if let Some(value) = pick(&event) {
                return value;
            }
        }
    }

    async fn send(&self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
    }

    /// Start a take and wait until it records and knows the application.
    async fn begin(&mut self) {
        self.send(CoreCommand::DictationStart).await;
        self.wait(|e| {
            matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { ready: true, .. }) && s.context.is_some()).then_some(())
        })
        .await;
    }

    /// Stop it and wait for its history entry (when one is `expected`), then for the idle phase.
    async fn finish(&mut self, expected: bool) {
        self.send(CoreCommand::DictationStop).await;
        self.wait(|e| matches!(e, CoreEvent::Dictation(s) if s.phase.is_terminal()).then_some(())).await;
        if expected {
            self.wait(|e| matches!(e, CoreEvent::History { recent, .. } if !recent.is_empty()).then_some(())).await;
        }
        self.send(CoreCommand::DictationCancel).await;
        self.wait(|e| matches!(e, CoreEvent::Dictation(s) if s.phase == DictationPhase::Idle).then_some(())).await;
    }

    async fn take(&mut self) {
        self.begin().await;
        self.finish(true).await;
    }

    /// The ids of `ids` the interface gets an icon for, asked as the bridge asks: on a blocking
    /// thread.
    async fn ask(&self, dir: &Path, ids: &[&str]) -> Vec<String> {
        let (icons, history) = (self.icons.clone(), HistoryReader::new(dir));
        let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        tokio::task::spawn_blocking(move || icons.query(&history, &ids)).await.unwrap().unwrap().into_keys().collect()
    }

    /// Wait until the system was asked `asked` times and gave `answered` answers.
    async fn until(&self, asked: usize, answered: usize) {
        until(|| self.source.asked().len() == asked && self.source.answered() == answered).await;
    }

    /// Ask for the icon of another application and wait until it is kept: what the system answered
    /// before that has been dealt with too.
    async fn another(&mut self, dir: &Path, app: &str, before: usize) {
        self.source.set(app, png_icon(RED));
        self.probe.set_app(app, app, None);
        self.probe.set_window(Some(43));
        self.take().await;
        until(|| files(dir) == before + 1).await;
    }
}

async fn until(done: impl Fn() -> bool) {
    tokio::time::timeout(STEP, async {
        while !done() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("within 10 s");
}

fn files(dir: &Path) -> usize {
    std::fs::read_dir(dir.join(APP_ICONS_DIR)).map_or(0, Iterator::count)
}

#[tokio::test]
async fn a_take_has_the_icon_of_the_application_in_front_kept() {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    source.set("code", png_icon(RED));
    let mut node = start(dir.path(), source);
    node.take().await;
    assert_eq!(node.ask(dir.path(), &["code", "slack"]).await, ["code"]);
    // Asked once, with the window the probe named; the second take asks nothing.
    node.take().await;
    assert_eq!(node.source.asked(), [("code".to_owned(), Some(42))]);
    node.send(CoreCommand::Shutdown).await;
}

#[tokio::test]
async fn a_system_that_never_gives_an_icon_holds_up_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    source.hold();
    let mut node = start(dir.path(), source);
    let started = Instant::now();
    node.begin().await;
    node.until(1, 0).await;
    let asked = Instant::now();
    node.finish(true).await;
    assert!(asked.elapsed() < PROMPT, "the take waited for the icon: {:?}", asked.elapsed());
    assert_eq!(node.injector.injected(), [FAKE_TRANSCRIPT.to_string()]);
    // The next take in the same application goes on as well.
    node.take().await;
    assert!(started.elapsed() < 2 * PROMPT);
    let queried = Instant::now();
    assert!(node.ask(dir.path(), &["code"]).await.is_empty());
    assert!(queried.elapsed() < QUERY_WAIT + PROMPT, "the query outlasted its bound: {:?}", queried.elapsed());
    let stopped = Instant::now();
    node.send(CoreCommand::Shutdown).await;
    while tokio::time::timeout(STEP, node.events.recv()).await.expect("the core stops").is_some() {}
    assert!(stopped.elapsed() < PROMPT, "the shutdown waited for the icon: {:?}", stopped.elapsed());
    assert_eq!((node.source.asked().len(), node.source.answered()), (1, 0), "the system was still not answering");
    node.source.release();
}

#[tokio::test]
async fn a_cleared_history_leaves_no_icon_behind() {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    source.set("code", png_icon(RED));
    let mut node = start(dir.path(), source);
    node.take().await;
    until(|| files(dir.path()) == 1).await;
    // One is kept, another on its way.
    node.source.hold();
    node.source.set("slack", png_icon(RED));
    node.probe.set_app("slack", "Slack", None);
    node.probe.set_window(Some(7));
    node.take().await;
    node.until(2, 1).await;
    node.send(CoreCommand::HistoryClear).await;
    node.wait(|e| matches!(e, CoreEvent::History { total: 0, .. }).then_some(())).await;
    until(|| files(dir.path()) == 0).await;
    node.source.release();
    node.until(2, 2).await;
    node.another(dir.path(), "word", 0).await;
    assert_eq!(files(dir.path()), 1, "the icon asked for before the clear came back");
    node.send(CoreCommand::Shutdown).await;
}

#[tokio::test]
async fn a_history_switched_off_keeps_no_icon() {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    source.set("code", png_icon(RED));
    source.hold();
    let mut node = start(dir.path(), source);
    let keep = HistorySettings::default().keep;
    let switch = |enabled| CoreCommand::SetHistory(HistorySettings { enabled, keep });
    node.take().await;
    node.until(1, 0).await;
    node.send(switch(false)).await;
    node.wait(|e| matches!(e, CoreEvent::Settings(s) if !s.history.enabled).then_some(())).await;
    node.source.release();
    node.until(1, 1).await;
    // A take while it is off asks for nothing.
    node.source.set("slack", png_icon(RED));
    node.probe.set_app("slack", "Slack", None);
    node.probe.set_window(Some(7));
    node.begin().await;
    node.finish(false).await;
    assert_eq!(node.source.asked().len(), 1);
    node.send(switch(true)).await;
    node.wait(|e| matches!(e, CoreEvent::Settings(s) if s.history.enabled).then_some(())).await;
    node.another(dir.path(), "word", 0).await;
    assert_eq!(files(dir.path()), 1, "the icon that came while the history was off was kept");
    node.send(CoreCommand::Shutdown).await;
}

#[tokio::test]
async fn a_start_deletes_the_icons_of_applications_the_history_no_longer_names() {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    source.set("code", png_icon(RED));
    source.set("slack", png_icon(RED));
    let mut node = start(dir.path(), source.clone());
    node.take().await;
    node.probe.set_app("slack", "Slack", None);
    node.probe.set_window(Some(7));
    // Cancelled: its icon is kept, no entry names it.
    node.begin().await;
    node.send(CoreCommand::DictationCancel).await;
    until(|| files(dir.path()) == 2).await;
    node.send(CoreCommand::Shutdown).await;
    while node.events.recv().await.is_some() {}

    let node = start(dir.path(), source);
    until(|| files(dir.path()) == 1).await;
    assert_eq!(node.ask(dir.path(), &["code", "slack"]).await, ["code"]);
    node.send(CoreCommand::Shutdown).await;
}

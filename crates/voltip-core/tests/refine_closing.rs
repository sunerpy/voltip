#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The built-in clean-up closes on a day that is known (docs/dictation.md §3.19), through the real
//! core task on a clock of the test's own: announced it works as ever and the user is reminded,
//! past the day it works for as long as the service answers, and once the service has closed the
//! core runs as a build without it, with every setting as it was.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use parking_lot::Mutex;
use tokio::sync::mpsc;
use voltip_core::closing::{CLOSED_FILE_NAME, CLOSED_FOR_MS, OPEN_FOR_MS, REFINE_CLOSES_ON};
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeAudio, FakeInjector, FakeTranscriber};
use voltip_core::dictation::{Asked, DictationPorts, Outage, RefineHints, Refined, Refiner, Transcriber, TranslateInto, Translated};
use voltip_core::sync::SyncRole;
use voltip_core::ui::{ClosingReminder, RefineClosing, RefineNotice, RefineRetired};
use voltip_core::usage::{Metering, QuotaReport, UsageProbe, UsageView};
use voltip_core::{
    AppCore, BuiltIn, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationError, DictationPhase, EngineIssue, EngineSettings, EngineStatus, FailureCode,
    FallbackModel, FallbackSettings, ProviderId, RefineFailure, RefineReminder, ResolvedEngines, SETTINGS_FILE_NAME, ServiceKind, Settings, SettingsStore,
    TakeKind,
};
use voltip_identity::{MemorySecretStore, SecretStore as _};

const STEP: Duration = Duration::from_secs(60);
const DAY: u64 = 24 * 60 * 60 * 1000;
/// 2027-01-14 23:59:59 in Beijing, a second before the clean-up closes.
const EVE: u64 = 1_799_942_399_000;
const BOTH: BuiltIn =
    BuiltIn { asr_url: Some("https://asr.test"), asr_token: Some("t"), refine_url: Some("https://llm.test/v1"), refine_api_key: Some("k"), ..BuiltIn::EMPTY };
const POLISHED: &str = "你好，世界。";

/// The clean-up services: what each answers now, and how often each was asked.
#[derive(Default)]
struct Services {
    builtin: Mutex<Option<DictationError>>,
    builtin_calls: AtomicUsize,
    own: Mutex<Option<DictationError>>,
    own_calls: AtomicUsize,
}

impl Services {
    fn calls(&self) -> usize {
        self.builtin_calls.load(Ordering::SeqCst)
    }

    fn answer(&self, error: Option<DictationError>) {
        *self.builtin.lock() = error;
    }
}

/// One provider's client.
struct Client {
    services: Arc<Services>,
    builtin: bool,
}

impl Client {
    fn answer(&self) -> Result<Refined, DictationError> {
        let (reply, calls) = if self.builtin { (&self.services.builtin, &self.services.builtin_calls) } else { (&self.services.own, &self.services.own_calls) };
        calls.fetch_add(1, Ordering::SeqCst);
        match reply.lock().clone() {
            Some(error) => Err(error),
            None => Ok(Refined { text: POLISHED.into(), latency_ms: 1, model: "m".into(), provider: None, fallback: None }),
        }
    }
}

#[async_trait]
impl Refiner for Client {
    async fn refine(&self, _: &str, _: &RefineHints) -> Result<Refined, DictationError> {
        self.answer()
    }
    async fn edit(&self, _: &str, _: &str, _: &RefineHints) -> Result<Refined, DictationError> {
        self.answer()
    }
    async fn ask(&self, _: &str, _: Option<&str>, _: &RefineHints) -> Result<Asked, DictationError> {
        self.answer().map(|answer| Asked { route: voltip_core::dictation::AskRoute::Answer, truncated: false, answer })
    }
    async fn translate(&self, _: &str, _: &TranslateInto, _: &RefineHints) -> Result<Translated, DictationError> {
        self.answer().map(|answer| Translated { language: None, truncated: false, answer })
    }
}

/// The quota query's answer now; without one the service cannot be reached.
#[derive(Debug, Default)]
struct Probe {
    closed: Mutex<Option<Option<bool>>>,
    asked: Mutex<Vec<String>>,
}

#[async_trait]
impl UsageProbe for Probe {
    async fn quota(&self, base_url: &str, _: Option<&str>, _: &[(String, String)]) -> Result<QuotaReport, String> {
        self.asked.lock().push(base_url.to_owned());
        let closed = (*self.closed.lock()).ok_or("offline")?;
        let mut report = QuotaReport { day: "2027-01-14".into(), reset_at: u64::MAX / 2000, ..QuotaReport::default() };
        report.refine.closed = closed;
        Ok(report)
    }
}

/// What a run of the core is started over, kept from one run to the next.
struct World {
    dir: tempfile::TempDir,
    clock: Arc<AtomicU64>,
    services: Arc<Services>,
    probe: Arc<Probe>,
    build: BuiltIn,
    role: SyncRole,
    /// The shell has a setup guide a new install opens (docs/dictation.md §15.1): the computer's.
    guide: bool,
}

impl World {
    fn at(now_ms: u64) -> Self {
        let clock = Arc::new(AtomicU64::new(now_ms));
        Self { dir: tempfile::tempdir().unwrap(), clock, services: Arc::default(), probe: Arc::default(), build: BOTH, role: SyncRole::default(), guide: false }
    }

    /// A user from before: a settings file with `engines`.
    fn with(self, engines: EngineSettings) -> Self {
        SettingsStore::new(self.dir.path()).save(&Settings { relay_enabled: false, engines, ..Settings::default() }).unwrap();
        self
    }

    /// The desktop app, which opens the setup guide on a new install.
    fn on_a_computer(self) -> Self {
        Self { guide: true, role: SyncRole::Computer, ..self }
    }

    fn now(&self) -> u64 {
        self.clock.load(Ordering::SeqCst)
    }

    fn set_time(&self, now_ms: u64) {
        self.clock.store(now_ms, Ordering::SeqCst);
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    async fn start(&self) -> Node {
        let mut config = CoreConfig::new(self.dir.path().to_path_buf());
        config.default_device_name = "Closing Test".into();
        config.builtin_scenes = false;
        config.tick = Duration::from_millis(20);
        config.usage_probe = Some(self.probe.clone());
        config.sync_role = self.role;
        config.opens_setup_guide = self.guide;
        config.test_hooks.built_in = Some(self.build);
        let clock = self.clock.clone();
        config.test_hooks.clock = Some(Arc::new(move || clock.load(Ordering::SeqCst)));
        let metering = Arc::new(Mutex::new(None));
        let (services, seen) = (self.services.clone(), metering.clone());
        let ports = DictationPorts {
            audio: Arc::new(FakeAudio::speech()),
            injector: Arc::new(FakeInjector::paste().with_selection("选中的文字")),
            factory: Arc::new(move |engines: &ResolvedEngines| {
                *seen.lock() = engines.metering.clone();
                let builtin = engines.llm_provider == Some(ProviderId::Builtin);
                let refiner = engines.refine.as_ref().map(|_| Arc::new(Client { services: services.clone(), builtin }) as Arc<dyn Refiner>);
                (Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)) as Arc<dyn Transcriber>, refiner)
            }),
            models: None,
            streaming: None,
            probe: None,
            service_probe: None,
            segmenter: None,
        };
        let secrets = MemorySecretStore::new();
        secrets.set("provider-key.groq", b"gsk_example").unwrap();
        let (handle, events) = AppCore::start_with(config, Arc::new(secrets), ports).unwrap();
        let mut node = Node {
            handle,
            events,
            metering,
            closing: None,
            retired: None,
            busy: None,
            settings: Settings::default(),
            engines: None,
            usage: UsageView::default(),
        };
        node.wait(|e| matches!(e, CoreEvent::Imports(_)).then_some(())).await;
        node
    }
}

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    /// What the built-in service's clients report to.
    metering: Arc<Mutex<Option<Metering>>>,
    closing: Option<RefineClosing>,
    retired: Option<RefineRetired>,
    /// The notice of a busy service.
    busy: Option<RefineNotice>,
    settings: Settings,
    engines: Option<EngineStatus>,
    usage: UsageView,
}

impl Node {
    async fn wait<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let ev = tokio::time::timeout(STEP, self.events.recv()).await.expect("event in time").expect("core alive");
            match &ev {
                CoreEvent::Ready { settings, .. } | CoreEvent::Settings(settings) => self.settings = settings.clone(),
                CoreEvent::Engines(status) => self.engines = Some(status.clone()),
                CoreEvent::RefineClosing(closing) => self.closing.clone_from(closing),
                CoreEvent::RefineRetired(notice) => self.retired = *notice,
                CoreEvent::RefineNotice(notice) => self.busy = *notice,
                CoreEvent::Usage(view) => self.usage = view.clone(),
                _ => {}
            }
            if let Some(v) = pick(&ev) {
                return v;
            }
        }
    }

    /// Read events until the state they leave satisfies `ready`.
    async fn until(&mut self, what: &str, ready: impl Fn(&Self) -> bool) {
        let started = tokio::time::Instant::now();
        while !ready(self) {
            assert!(started.elapsed() < STEP, "{what}");
            self.wait(|_| Some(())).await;
        }
    }

    async fn send(&self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
    }

    /// `command`, and every event it led to.
    async fn done(&mut self, command: CoreCommand) {
        self.send(command).await;
        self.send(CoreCommand::RefreshDevices).await;
        self.wait(|e| matches!(e, CoreEvent::Devices(_)).then_some(())).await;
    }

    /// Two ticks have passed: whatever a tick changes is there.
    async fn ticked(&mut self) {
        tokio::time::sleep(Duration::from_millis(80)).await;
        self.done(CoreCommand::RefreshDevices).await;
    }

    /// The key of a take of `kind`.
    async fn press(&self, kind: TakeKind) {
        self.send(CoreCommand::HotkeyEdge {
            pressed: true,
            at_ms: voltip_core::now_ms(),
            source: voltip_core::EdgeSource::Cli,
            purpose: kind,
            chorded: false,
            joined: None,
        })
        .await;
    }

    /// Start a dictation and wait until it is being recorded.
    async fn listen(&mut self) {
        self.send(CoreCommand::DictationStart).await;
        self.wait(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
    }

    /// End the take that is being recorded: the phase it ends in.
    async fn finish(&mut self) -> DictationPhase {
        self.send(CoreCommand::DictationStop).await;
        self.wait(|e| if let CoreEvent::Dictation(s) = e { s.phase.is_terminal().then(|| s.phase.clone()) } else { None }).await
    }

    /// One take of `kind`; the phase it ends in, and whether the microphone was opened for it.
    async fn take(&mut self, kind: TakeKind) -> (DictationPhase, bool) {
        let mut listened = false;
        if kind == TakeKind::Dictation {
            self.send(CoreCommand::DictationStart).await;
        } else {
            self.press(kind).await;
        }
        let refused = self
            .wait(|e| {
                let CoreEvent::Dictation(s) = e else { return None };
                match &s.phase {
                    DictationPhase::Listening { .. } => Some(None),
                    phase if phase.is_terminal() => Some(Some(phase.clone())),
                    _ => None,
                }
            })
            .await;
        let phase = match refused {
            Some(phase) => phase,
            None => {
                listened = true;
                self.finish().await
            }
        };
        (phase, listened)
    }

    /// A dictation: its text, whether it was cleaned up, why not.
    async fn dictate(&mut self) -> (String, bool, Option<RefineFailure>) {
        match self.take(TakeKind::Dictation).await.0 {
            DictationPhase::Done { text, refined, refine_failure, .. } => (text, refined, refine_failure),
            other => panic!("{other:?}"),
        }
    }

    /// Everything as in a build without the clean-up.
    fn assert_closed(&self) {
        assert_eq!(self.closing, None, "nothing is announced any more");
        let engines = self.engines.as_ref().unwrap();
        assert_eq!((engines.refine_ready, engines.refine_issue), (false, Some(EngineIssue::BuiltinRetired)));
        assert!(engines.asr_ready, "recognition goes on");
        assert!(self.usage.builtin && !self.usage.builtin_refine);
    }

    async fn stop(self) {
        self.handle.send(CoreCommand::Shutdown).await.unwrap();
        let mut events = self.events;
        while tokio::time::timeout(STEP, events.recv()).await.expect("the core ends").is_some() {}
    }
}

fn polished() -> (String, bool, Option<RefineFailure>) {
    (POLISHED.into(), true, None)
}

fn raw(failure: RefineFailure) -> (String, bool, Option<RefineFailure>) {
    (FAKE_TRANSCRIPT.into(), false, Some(failure))
}

fn announced(due: bool, reminder: Option<ClosingReminder>) -> Option<RefineClosing> {
    Some(RefineClosing { closes_on: REFINE_CLOSES_ON.into(), due, reminder })
}

fn gone() -> DictationError {
    DictationError::RefineClosed { detail: "refine service closed: gone".into() }
}

/// Announced, the clean-up works as it did: takes are cleaned up, and a failure is an ordinary one
/// that says nothing about the closing, whatever the service answers.
#[tokio::test]
async fn before_the_day_nothing_changes_for_the_takes() {
    let world = World::at(EVE - 9 * DAY).with(EngineSettings::default());
    let mut node = world.start().await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    assert_eq!(node.retired, None);
    assert!(node.engines.as_ref().unwrap().refine_ready && node.usage.builtin_refine);
    assert_eq!(node.dictate().await, polished());
    let failures = [
        (DictationError::RefineRefused { status: 404, detail: "x".into() }, RefineFailure::Failed),
        (DictationError::RefineRefused { status: 401, detail: "x".into() }, RefineFailure::Failed),
        (DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None }, RefineFailure::RateLimited),
        (DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Server(502), detail: "x".into() }, RefineFailure::Failed),
    ];
    for (error, failure) in failures {
        world.services.answer(Some(error));
        let asked = world.services.calls();
        assert_eq!(node.dictate().await, raw(failure));
        assert_eq!(world.services.calls(), asked + 1, "and the next take asks again");
    }
    world.services.answer(None);
    assert_eq!(node.dictate().await, polished());
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    assert!(!world.path().join(CLOSED_FILE_NAME).exists());
    node.stop().await;
}

/// The reminder goes from the dialog to the card to nothing, and never back; it is for whoever uses
/// the built-in clean-up, and what is said beside it is there for everybody.
#[tokio::test]
async fn the_reminder_moves_on_and_is_only_for_who_uses_the_built_in_clean_up() {
    let world = World::at(EVE - DAY).with(EngineSettings::default());
    let mut node = world.start().await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)));
    node.stop().await;

    let mut node = world.start().await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)), "one dialog, also after a restart");
    let own = EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() };
    node.done(CoreCommand::SetEngines(own.clone())).await;
    assert_eq!(node.closing, announced(false, None), "a service of the user's own");
    node.done(CoreCommand::SetEngines(EngineSettings::default())).await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)));
    node.done(CoreCommand::RefineReminder(RefineReminder::Dismissed)).await;
    assert_eq!(node.closing, announced(false, None));
    node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
    assert_eq!((node.closing.clone(), node.settings.refine_reminder), (announced(false, None), RefineReminder::Dismissed), "a closed card stays closed");
    node.stop().await;

    let world = World::at(EVE - DAY).with(own);
    let node = world.start().await;
    assert_eq!(node.closing, announced(false, None), "who never used it is not reminded");
    node.stop().await;

    // A build without the clean-up announces nothing, and marks nothing as read.
    let mut world = World::at(EVE - DAY).with(EngineSettings::default());
    world.build = BOTH.without_refine();
    let mut node = world.start().await;
    node.done(CoreCommand::RefineReminder(RefineReminder::Dismissed)).await;
    assert_eq!((node.closing.clone(), node.settings.refine_reminder), (None, RefineReminder::Unseen));
    node.stop().await;
}

/// The day begins while the application runs: what is said changes, the clean-up goes on for as
/// long as the service answers.
#[tokio::test]
async fn on_the_day_an_open_service_is_still_used() {
    let world = World::at(EVE).with(EngineSettings::default());
    let mut node = world.start().await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    world.set_time(EVE + 1_000);
    node.until("the day begins", |n| n.closing.as_ref().is_some_and(|c| c.due)).await;
    assert_eq!(node.closing, announced(true, Some(ClosingReminder::Dialog)));
    assert_eq!(node.dictate().await, polished());
    assert_eq!(node.retired, None);
    node.stop().await;
}

/// The service says that it has closed, before its day or after: the take that hears it keeps the
/// raw text and says so, the next one asks nobody, and everything is as in a build without the
/// clean-up. The next start knows it without asking; a week later the service is asked once more.
#[tokio::test]
async fn a_take_that_finds_it_closed_is_the_last_to_ask() {
    for start in [EVE - 3 * DAY, EVE + 3 * DAY] {
        let world = World::at(start).with(EngineSettings::default());
        let mut node = world.start().await;
        node.done(CoreCommand::RefineReminder(RefineReminder::Dismissed)).await;
        let before = node.settings.clone();
        world.services.answer(Some(gone()));
        let (phase, _) = node.take(TakeKind::Dictation).await;
        let DictationPhase::Done { text, refined, refine_failure, refine_error, .. } = phase else { panic!("{phase:?}") };
        assert_eq!((text.as_str(), refined, refine_failure), (FAKE_TRANSCRIPT, false, Some(RefineFailure::Closed)));
        assert!(refine_error.as_deref().unwrap().starts_with("内置 AI 润色已关闭"), "{refine_error:?}");
        node.until("it has closed", |n| n.closing.is_none()).await;
        node.assert_closed();
        assert_eq!(node.retired, Some(RefineRetired { scenes: 0 }), "told once more, although the card was closed");
        assert_eq!(node.settings, before, "no setting changed");

        assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured));
        assert_eq!(world.services.calls(), 1, "nobody was asked");
        node.stop().await;

        world.set_time(start + CLOSED_FOR_MS - 1);
        let mut node = world.start().await;
        node.assert_closed();
        assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured));
        assert_eq!(world.services.calls(), 1);

        // The week is over while it runs: one more try, which closes it again.
        world.set_time(start + CLOSED_FOR_MS);
        node.until("the word has lapsed", |n| n.closing.is_some()).await;
        assert!(node.engines.as_ref().unwrap().refine_ready);
        assert_eq!(node.dictate().await, raw(RefineFailure::Closed));
        node.until("it has closed again", |n| n.closing.is_none()).await;
        assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured));
        assert_eq!(world.services.calls(), 2);
        node.stop().await;
    }
}

/// The built-in recognition's answers name the closing too, and its live preview is answered while the
/// take is still being recorded: seen in the desktop app with the gateway's switch turned on during a
/// take, whose entry read 「未配置 AI 服务」 although nobody was asked. The take the closing came during
/// says that it has closed; it has no words of the service to add, since no request went out. The one
/// after it was started without the clean-up.
#[tokio::test]
async fn regression_a_take_the_closing_came_during_says_that_it_has_closed() {
    let report = |closed: u8| format!("mode=count; basis=device; day=2027-01-14; reset=4102444800; asr=1/-; refine=1/-; refine-closed={closed}");
    let world = World::at(EVE - DAY).with(EngineSettings::default());
    let mut node = world.start().await;
    let metering = node.metering.lock().clone().expect("the clients are metered");

    node.listen().await;
    metering.report(&report(1));
    node.until("a preview's answer said so", |n| n.closing.is_none()).await;
    let phase = node.finish().await;
    let DictationPhase::Done { text, refined, refine_failure, refine_error, .. } = phase else { panic!("{phase:?}") };
    assert_eq!((text.as_str(), refined, refine_failure, refine_error), (FAKE_TRANSCRIPT, false, Some(RefineFailure::Closed), None));
    let entry = voltip_core::HistoryStore::open(world.path()).recent(1).remove(0);
    assert_eq!((entry.refine_failure, entry.refine_error), (Some(RefineFailure::Closed), None));
    assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured));

    // A translation ends the way one that is told by its own request does.
    metering.report(&report(0));
    node.until("it is open again", |n| n.closing.is_some()).await;
    node.press(TakeKind::Translate).await;
    node.wait(|e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
    metering.report(&report(1));
    node.until("it closed again", |n| n.closing.is_none()).await;
    let phase = node.finish().await;
    let DictationPhase::Failed { code: FailureCode::Translate, message, .. } = &phase else { panic!("{phase:?}") };
    assert!(message.contains("请在「AI 与模型」的「润色与问答模型」页添加并设为当前"), "{message}");

    // Closed and open again within one take: it is cleaned up.
    metering.report(&report(0));
    node.until("it is open again", |n| n.closing.is_some()).await;
    node.listen().await;
    for closed in [1, 0] {
        metering.report(&report(closed));
        node.until("the service's word", |n| n.closing.is_none() == (closed == 1)).await;
    }
    assert!(matches!(node.finish().await, DictationPhase::Done { refined: true, refine_failure: None, .. }));
    assert_eq!(world.services.calls(), 1, "asked for that one take alone");
    node.stop().await;
}

/// Past the day, a refusal or a server error is how a service that was taken down answers; being
/// offline, slow, busy or over the quota is not.
#[tokio::test]
async fn past_the_day_a_service_that_was_taken_down_has_closed() {
    let refused = |status| DictationError::RefineRefused { status, detail: "x".into() };
    let server = |status| DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Server(status), detail: "x".into() };
    let busy = DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None };
    for down in [refused(401), refused(404), refused(410), server(500), server(502), busy] {
        let world = World::at(EVE + DAY).with(EngineSettings::default());
        let mut node = world.start().await;
        world.services.answer(Some(down.clone()));
        assert_eq!(node.dictate().await, raw(RefineFailure::Closed), "{down:?}");
        node.until("it has closed", |n| n.closing.is_none()).await;
        node.assert_closed();
        assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured), "{down:?}");
        assert_eq!(world.services.calls(), 1, "{down:?}");
        node.stop().await;
    }

    let world = World::at(EVE + DAY).with(EngineSettings::default());
    let mut node = world.start().await;
    let service = ServiceKind::Llm;
    for (error, failure) in [
        (DictationError::Unreachable { service, cause: Outage::Network, detail: "offline".into() }, RefineFailure::Failed),
        (DictationError::Unreachable { service, cause: Outage::Timeout, detail: "slow".into() }, RefineFailure::Failed),
        (DictationError::RateLimited { service, detail: "429".into(), retry_after_ms: None }, RefineFailure::RateLimited),
        (DictationError::QuotaExhausted { service, detail: "used up".into(), retry_at_ms: None }, RefineFailure::Quota),
        (DictationError::Refine("an unexpected answer".into()), RefineFailure::Failed),
    ] {
        world.services.answer(Some(error.clone()));
        assert_eq!(node.dictate().await, raw(failure), "{error:?}");
        node.ticked().await;
        assert_eq!(node.closing, announced(true, Some(ClosingReminder::Dialog)), "{error:?}");
    }
    world.services.answer(None);
    assert_eq!(node.dictate().await, polished(), "back in reach, it is used");
    assert!(!world.path().join(CLOSED_FILE_NAME).exists());
    node.stop().await;
}

/// The other ways the built-in clean-up is asked: a translation, a question and a voice edit that
/// find it closed end as one started without an AI service does, and the next one is refused before
/// the microphone opens.
#[tokio::test]
async fn a_translation_a_question_and_a_voice_edit_end_as_without_a_service() {
    for (kind, found, refused) in [
        (TakeKind::Translate, FailureCode::Translate, FailureCode::TranslateUnavailable),
        (TakeKind::Ask, FailureCode::AskUnavailable, FailureCode::AskUnavailable),
        (TakeKind::Edit, FailureCode::EditUnavailable, FailureCode::EditUnavailable),
    ] {
        let world = World::at(EVE - DAY).with(EngineSettings::default());
        let mut node = world.start().await;
        world.services.answer(Some(gone()));
        let (phase, listened) = node.take(kind).await;
        let DictationPhase::Failed { code, message, .. } = &phase else { panic!("{kind:?}: {phase:?}") };
        assert_eq!((*code, listened), (found, true), "{kind:?}");
        assert!(message.contains("请在「AI 与模型」的「润色与问答模型」页添加并设为当前"), "{kind:?}: {message}");
        node.until("it has closed", |n| n.closing.is_none()).await;
        let (phase, listened) = node.take(kind).await;
        assert!(matches!(&phase, DictationPhase::Failed { code, .. } if *code == refused), "{kind:?}: {phase:?}");
        assert!(!listened, "{kind:?}: the microphone never opened");
        assert_eq!(world.services.calls(), 1, "{kind:?}");
        node.stop().await;
    }
}

/// The quota query says it too, and an answer that carries the usage report: closed, open again (an
/// earlier word is forgotten and everything is as before), and nothing from a service that does not
/// know the field.
#[tokio::test]
async fn the_services_report_closes_it_and_opens_it_again() {
    let engines = EngineSettings { output_language: Some("en".into()), ..EngineSettings::default() };
    let world = World::at(EVE - DAY).with(engines);
    *world.probe.closed.lock() = Some(Some(true));
    let mut node = world.start().await;
    let before = node.settings.clone();
    node.until("the query says so", |n| n.closing.is_none()).await;
    node.assert_closed();
    assert_eq!(node.dictate().await, raw(RefineFailure::Unconfigured));
    assert_eq!(world.services.calls(), 0);
    assert!(world.path().join(CLOSED_FILE_NAME).is_file());

    // A service from before the field, asked now, leaves it as it was.
    *world.probe.closed.lock() = Some(None);
    node.done(CoreCommand::UsageRefresh).await;
    node.ticked().await;
    node.assert_closed();

    *world.probe.closed.lock() = Some(Some(false));
    node.done(CoreCommand::UsageRefresh).await;
    node.until("it is open again", |n| n.closing.is_some()).await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    assert_eq!((node.retired, node.usage.builtin_refine), (None, true));
    assert!(node.engines.as_ref().unwrap().refine_ready && !world.path().join(CLOSED_FILE_NAME).exists());
    assert_eq!(node.settings, before, "no setting changed on the way");
    assert_eq!(node.dictate().await, polished());

    // The header of any answer, a recognition's too.
    let metering = node.metering.lock().clone().expect("the clients are metered");
    metering.report("mode=count; basis=device; day=2027-01-14; reset=4102444800; asr=1/-; refine=1/-; refine-closed=1");
    node.until("the answer said so", |n| n.closing.is_none()).await;
    node.assert_closed();
    node.stop().await;
}

/// With a recognition service of the user's own nothing else speaks for the built-in service: once
/// the clean-up has closed its endpoint is not asked about the quota either.
#[tokio::test]
async fn a_closed_service_is_not_asked_about_the_quota() {
    let world = World::at(EVE + DAY).with(EngineSettings { asr_provider: ProviderId::Groq, ..EngineSettings::default() });
    *world.probe.closed.lock() = Some(Some(true));
    let mut node = world.start().await;
    node.until("the query says so", |n| n.closing.is_none()).await;
    let asked = world.probe.asked.lock().clone();
    assert!(!asked.is_empty() && asked.iter().all(|url| url == "https://llm.test/v1"), "{asked:?}");
    node.done(CoreCommand::UsageRefresh).await;
    node.ticked().await;
    assert_eq!(world.probe.asked.lock().len(), asked.len());
    node.stop().await;
}

/// On January 2 the operator had not closed the service yet and one model behind it was busy: a
/// single 502 or 503, or a 403 of a proxy on the way, and the clean-up was off although the service
/// said that it was open, for a week where nothing asked it again. Its word stands over a failure
/// that only looks like a closing: the take fails as the day before, a fallback model takes over as
/// it did, and the next take asks again.
#[tokio::test]
async fn regression_a_failure_past_the_day_does_not_outweigh_the_services_word_that_it_is_open() {
    let server = |status| DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Server(status), detail: "x".into() };
    let busy = DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None };
    for asr_provider in [ProviderId::Builtin, ProviderId::Groq] {
        let world = World::at(EVE + 2 * DAY).with(EngineSettings { asr_provider, ..EngineSettings::default() });
        *world.probe.closed.lock() = Some(Some(false));
        let mut node = world.start().await;
        node.until("the service says that it is open", |n| n.usage.reported_at.is_some()).await;
        for (error, failure) in [
            (server(502), RefineFailure::Failed),
            (busy.clone(), RefineFailure::RateLimited),
            (DictationError::RefineRefused { status: 403, detail: "x".into() }, RefineFailure::Failed),
        ] {
            world.services.answer(Some(error.clone()));
            assert_eq!(node.dictate().await, raw(failure), "{asr_provider:?} {error:?}");
        }
        world.services.answer(None);
        assert_eq!(node.dictate().await, polished(), "{asr_provider:?}");
        assert_eq!(node.closing, announced(true, Some(ClosingReminder::Dialog)));
        assert!(!world.path().join(CLOSED_FILE_NAME).exists());
        node.stop().await;
    }

    let engines = EngineSettings {
        llm_fallback: FallbackSettings {
            enabled: true,
            on_outage: true,
            models: vec![FallbackModel { provider: ProviderId::Groq, model: "openai/gpt-oss-120b".into() }],
        },
        ..EngineSettings::default()
    };
    let world = World::at(EVE + 2 * DAY).with(engines);
    *world.probe.closed.lock() = Some(Some(false));
    let mut node = world.start().await;
    node.until("the service says that it is open", |n| n.usage.reported_at.is_some()).await;
    world.services.answer(Some(server(502)));
    assert_eq!(node.dictate().await, polished(), "the fallback model stands in");
    assert_eq!(node.dictate().await, polished());
    node.stop().await;
}

/// The word is an hour old at most: a service that was taken down after it is still found out.
#[tokio::test]
async fn an_old_word_that_it_is_open_no_longer_counts() {
    let world = World::at(EVE + 2 * DAY).with(EngineSettings::default());
    *world.probe.closed.lock() = Some(Some(false));
    let mut node = world.start().await;
    node.until("the service says that it is open", |n| n.usage.reported_at.is_some()).await;
    *world.probe.closed.lock() = None;
    world.set_time(EVE + 2 * DAY + OPEN_FOR_MS);
    world.services.answer(Some(DictationError::RefineRefused { status: 404, detail: "x".into() }));
    assert_eq!(node.dictate().await, raw(RefineFailure::Closed));
    node.until("it has closed", |n| n.closing.is_none()).await;
    node.stop().await;
}

/// A closing that was only concluded from a failure is asked about, at once and where the build says
/// the service is: its word that it is open takes it back. (A recognition service of the user's own
/// left no address to ask, so one 503 kept the clean-up off for a week, over restarts as well.)
#[tokio::test]
async fn regression_a_closing_concluded_from_a_failure_is_asked_about_and_taken_back() {
    for (asr_provider, asked_at) in [(ProviderId::Builtin, "https://asr.test"), (ProviderId::Groq, "https://llm.test/v1")] {
        let world = World::at(EVE + 2 * DAY).with(EngineSettings { asr_provider, ..EngineSettings::default() });
        let mut node = world.start().await;
        let down = DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None };
        // Out of reach a moment ago, the service answers again when the take's request has failed.
        node.ticked().await;
        *world.probe.closed.lock() = Some(Some(false));
        world.services.answer(Some(down.clone()));
        assert_eq!(node.dictate().await, raw(RefineFailure::Closed), "{asr_provider:?}");
        node.until("the service says that it is open", |n| n.usage.reported_at.is_some() && n.closing.is_some()).await;
        assert!(world.probe.asked.lock().iter().all(|url| url == asked_at), "{asr_provider:?}");
        world.services.answer(None);
        assert_eq!(node.dictate().await, polished(), "{asr_provider:?}");
        assert!(!world.path().join(CLOSED_FILE_NAME).exists());
        node.stop().await;

        // Left before an answer came: the next start asks.
        *world.probe.closed.lock() = None;
        let mut node = world.start().await;
        node.ticked().await;
        world.services.answer(Some(down));
        assert_eq!(node.dictate().await, raw(RefineFailure::Closed), "{asr_provider:?}");
        node.until("it has closed", |n| n.closing.is_none()).await;
        node.stop().await;
        *world.probe.closed.lock() = Some(Some(false));
        let mut node = world.start().await;
        node.until("it is open again", |n| n.closing.is_some()).await;
        node.stop().await;
    }
}

/// Further down a fallback list nothing else of the build's service is in use, and it is asked all the
/// same.
#[tokio::test]
async fn a_fallback_taken_to_have_closed_is_asked_about_too() {
    let builtin = FallbackModel { provider: ProviderId::Builtin, model: String::new() };
    let engines = EngineSettings {
        asr_provider: ProviderId::Groq,
        llm_provider: ProviderId::Groq,
        llm_fallback: FallbackSettings { enabled: true, models: vec![builtin], ..FallbackSettings::default() },
        ..EngineSettings::default()
    };
    let world = World::at(EVE + 2 * DAY).with(engines);
    let mut node = world.start().await;
    *world.services.own.lock() = Some(DictationError::QuotaExhausted { service: ServiceKind::Llm, detail: "used up".into(), retry_at_ms: None });
    world.services.answer(Some(DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None }));
    assert_eq!(node.dictate().await, raw(RefineFailure::Quota));
    node.until("it has closed", |n| n.closing.is_none()).await;
    *world.probe.closed.lock() = Some(Some(false));
    node.done(CoreCommand::UsageRefresh).await;
    node.until("it is open again", |n| n.closing.is_some()).await;
    // Theirs is another service: from here on it is not asked about any more.
    let asked = world.probe.asked.lock().len();
    node.done(CoreCommand::UsageRefresh).await;
    node.ticked().await;
    assert_eq!(world.probe.asked.lock().len(), asked);
    world.services.answer(None);
    assert_eq!(node.dictate().await, polished());
    node.stop().await;
}

/// The notice that the clean-up stopped, closed once, stayed away for good: after a closing that was
/// taken back, the real one was never told. The service's word that it is open starts over.
#[tokio::test]
async fn regression_a_closing_after_the_service_was_open_again_is_told_again() {
    let world = World::at(EVE + 2 * DAY).with(EngineSettings::default());
    *world.probe.closed.lock() = Some(Some(true));
    let mut node = world.start().await;
    node.until("the query says so", |n| n.retired.is_some()).await;
    node.done(CoreCommand::RefineRetiredClose).await;
    assert_eq!((node.retired, node.settings.refine_retired_seen), (None, true));
    // The same word again is no news.
    node.done(CoreCommand::UsageRefresh).await;
    node.ticked().await;
    assert_eq!(node.retired, None);

    *world.probe.closed.lock() = Some(Some(false));
    node.done(CoreCommand::UsageRefresh).await;
    node.until("it is open again", |n| n.closing.is_some()).await;
    node.ticked().await;
    assert_eq!(node.closing, announced(true, Some(ClosingReminder::Dialog)), "reminded as before");
    world.services.answer(Some(gone()));
    assert_eq!(node.dictate().await, raw(RefineFailure::Closed));
    node.until("it has closed", |n| n.closing.is_none()).await;
    assert_eq!(node.retired, Some(RefineRetired { scenes: 0 }));
    node.stop().await;

    // A build that carries the recognition alone: what its service says of the clean-up is not for it.
    let mut world = World::at(EVE - DAY).with(EngineSettings::default());
    world.build = BOTH.without_refine();
    *world.probe.closed.lock() = Some(Some(false));
    let mut node = world.start().await;
    node.until("the service has answered", |n| n.usage.reported_at.is_some()).await;
    node.done(CoreCommand::RefineRetiredClose).await;
    node.done(CoreCommand::UsageRefresh).await;
    node.ticked().await;
    assert_eq!((node.retired, node.settings.refine_retired_seen), (None, true));
    node.stop().await;
}

/// Home said 「内置润色服务繁忙」 beside 「内置 AI 润色已停止」: a service that has closed is not busy.
#[tokio::test]
async fn regression_the_notice_of_a_busy_service_goes_when_the_service_closes() {
    let world = World::at(EVE - DAY).with(EngineSettings::default());
    let mut node = world.start().await;
    world.services.answer(Some(DictationError::RateLimited { service: ServiceKind::Llm, detail: "429".into(), retry_after_ms: None }));
    assert_eq!(node.dictate().await, raw(RefineFailure::RateLimited));
    node.ticked().await;
    assert_eq!(node.busy.map(|n| n.failure), Some(RefineFailure::RateLimited));
    world.services.answer(Some(gone()));
    assert_eq!(node.dictate().await, raw(RefineFailure::Closed));
    node.until("it has closed", |n| n.retired.is_some()).await;
    node.ticked().await;
    assert_eq!(node.busy, None);
    node.stop().await;
}

/// A phone cleans up its own takes with the service and nothing else: with the clean-up off it asks
/// the service for nothing, and its closing is no news there. (The sheet came to phones that had
/// switched it off long before.) A computer translates, answers and edits with it all the same.
#[tokio::test]
async fn regression_a_phone_with_the_clean_up_off_is_not_reminded() {
    let off = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
    for (role, expected) in [(SyncRole::Phone, None), (SyncRole::Computer, Some(ClosingReminder::Dialog))] {
        let mut world = World::at(EVE - DAY).with(off.clone());
        world.role = role;
        let mut node = world.start().await;
        assert_eq!(node.closing, announced(false, expected), "{role:?}");
        // Switched on, it is one of those who use it.
        node.done(CoreCommand::SetEngines(EngineSettings::default())).await;
        assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)), "{role:?}");
        node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
        assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)), "{role:?}");
        node.done(CoreCommand::SetEngines(off.clone())).await;
        assert_eq!(node.closing, announced(false, expected.and(Some(ClosingReminder::Card))), "{role:?}");
        node.stop().await;
    }
}

/// In a fallback list the closed clean-up is passed over: the take that finds it goes on to the
/// next model, and the next take does not try it.
#[tokio::test]
async fn a_closed_fallback_is_passed_over() {
    let engines = EngineSettings {
        llm_provider: ProviderId::Groq,
        llm_fallback: FallbackSettings {
            enabled: true,
            models: vec![FallbackModel { provider: ProviderId::Builtin, model: String::new() }],
            ..FallbackSettings::default()
        },
        ..EngineSettings::default()
    };
    let world = World::at(EVE - DAY).with(engines);
    let mut node = world.start().await;
    assert_eq!(node.closing, announced(false, None));
    *world.services.own.lock() = Some(DictationError::QuotaExhausted { service: ServiceKind::Llm, detail: "used up".into(), retry_at_ms: None });
    world.services.answer(Some(gone()));
    assert_eq!(node.dictate().await, raw(RefineFailure::Quota), "the selected service's own reason");
    assert_eq!(world.services.calls(), 1);
    node.until("it has closed", |n| n.closing.is_none()).await;
    assert_eq!(node.retired, None, "their clean-up is another service's");
    assert_eq!(node.dictate().await, raw(RefineFailure::Quota));
    assert_eq!(world.services.calls(), 1);
    node.stop().await;
}

/// A new install: until the day it starts with the clean-up on and is told when it closes; from the
/// day on it starts with it off, and is reminded of nothing it never had.
#[tokio::test]
async fn a_new_install_from_the_day_on_starts_with_the_clean_up_off() {
    let world = World::at(EVE);
    let node = world.start().await;
    assert!(node.settings.engines.refine_enabled);
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    node.stop().await;

    let world = World::at(EVE + 1_000);
    for start in ["the first start", "the second"] {
        let node = world.start().await;
        assert!(!node.settings.engines.refine_enabled, "{start}");
        assert_eq!(node.settings.engines.llm_provider, ProviderId::Builtin, "{start}: nothing else is chosen for the user");
        assert_eq!((node.closing.clone(), node.retired), (announced(true, None), None), "{start}");
        node.stop().await;
    }
    assert!(world.path().join(SETTINGS_FILE_NAME).is_file());

    // An existing user whose switch is on keeps it.
    let world = World::at(EVE + 1_000).with(EngineSettings::default());
    let node = world.start().await;
    assert!(node.settings.engines.refine_enabled);
    assert_eq!(world.now(), EVE + 1_000);
    node.stop().await;
}

/// A new install's first start opens the setup guide (docs/dictation.md §15.1), whose third step says
/// when the clean-up closes. Whoever read it there has the card alone once the guide is left; whoever
/// left before it is still to be told, once. Neither mark touches the other.
#[tokio::test]
async fn a_new_install_is_told_by_the_setup_guide_or_after_it() {
    for read_in_the_guide in [true, false] {
        let world = World::at(EVE - 9 * DAY).on_a_computer();
        let mut node = world.start().await;
        assert!(node.settings.setup_guide_pending && node.settings.engines.refine_enabled);
        assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
        if read_in_the_guide {
            node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
            assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)));
            assert!(node.settings.setup_guide_pending, "read, not left");
        }
        node.done(CoreCommand::SetupGuideClose).await;
        let left = if read_in_the_guide { ClosingReminder::Card } else { ClosingReminder::Dialog };
        assert_eq!((node.settings.setup_guide_pending, &node.closing), (false, &announced(false, Some(left))));
        if !read_in_the_guide {
            node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
        }
        node.stop().await;

        let node = world.start().await;
        assert!(!node.settings.setup_guide_pending, "{read_in_the_guide}: no guide at the next start");
        assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)), "{read_in_the_guide}: nor a dialog");
        node.stop().await;
    }

    // From the closing day on the guide opens over an install that never had the clean-up.
    let world = World::at(EVE + 1_000).on_a_computer();
    let mut node = world.start().await;
    assert!(node.settings.setup_guide_pending && !node.settings.engines.refine_enabled);
    assert_eq!(node.closing, announced(true, None));
    node.done(CoreCommand::SetupGuideClose).await;
    assert!(!node.settings.engines.refine_enabled);
    assert_eq!(node.closing, announced(true, None), "and there is nothing to remind of after it");
    node.stop().await;
}

/// What Voltip 0.3.3 wrote for somebody who changed little: the built-in services by their names, and
/// neither of the fields the setup guide and the reminder came with.
const SETTINGS_0_3_3: &str = r#"{
  "schema": 1,
  "theme": "glass",
  "follow_system_theme": true,
  "relay_enabled": false,
  "hotkey": "Ctrl+Alt+Space",
  "engines": {
    "asr_provider": "builtin",
    "llm_provider": "builtin",
    "refine_enabled": true,
    "refine_preset": "proofread",
    "language": "zh",
    "output_mode": "whole_take",
    "inject": "paste",
    "clipboard_after": "keep"
  },
  "locale": "zh-cn",
  "auto_update": true,
  "activation": "hold_or_toggle",
  "hold_threshold_ms": 300,
  "edit_hotkey": "Ctrl+Alt+E",
  "solo_key": "right_ctrl",
  "history": { "enabled": true, "keep": 20000 },
  "microphone": null
}"#;

/// An update from 0.3.3, with takes in the history: no setup guide, the dialog once, then the card;
/// the settings say what they said, before and after.
#[tokio::test]
async fn an_update_from_a_version_without_the_reminder_is_told_once_and_opens_no_guide() {
    let world = World::at(EVE - 9 * DAY).on_a_computer();
    let file = world.path().join(SETTINGS_FILE_NAME);
    std::fs::write(&file, SETTINGS_0_3_3).unwrap();
    voltip_core::HistoryStore::open(world.path()).push(voltip_core::dictation::fakes::history_entry("以前的听写"), 20_000).unwrap();
    let before = SettingsStore::new(world.path()).load().unwrap();

    let mut node = world.start().await;
    assert!(!node.settings.setup_guide_pending);
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Dialog)));
    assert_eq!((&node.settings, std::fs::read_to_string(&file).unwrap().as_str()), (&before, SETTINGS_0_3_3), "an update changes nothing");
    assert_eq!(node.dictate().await, polished());
    node.done(CoreCommand::RefineReminder(RefineReminder::Reminded)).await;
    node.stop().await;

    let node = world.start().await;
    assert_eq!(node.closing, announced(false, Some(ClosingReminder::Card)));
    assert_eq!(node.settings, Settings { refine_reminder: RefineReminder::Reminded, ..before });
    node.stop().await;
}

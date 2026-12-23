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
use voltip_core::closing::{CLOSED_FILE_NAME, CLOSED_FOR_MS, REFINE_CLOSES_ON};
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeAudio, FakeInjector, FakeTranscriber};
use voltip_core::dictation::{Asked, DictationPorts, Outage, RefineHints, Refined, Refiner, Transcriber};
use voltip_core::ui::{ClosingReminder, RefineClosing, RefineRetired};
use voltip_core::usage::{Metering, QuotaReport, UsageProbe, UsageView};
use voltip_core::{
    AppCore, BuiltIn, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationError, DictationPhase, EngineIssue, EngineSettings, EngineStatus, FailureCode,
    FallbackModel, FallbackSettings, ProviderId, RefineFailure, RefineReminder, ResolvedEngines, SETTINGS_FILE_NAME, ServiceKind, Settings, SettingsStore,
    TakeKind,
};
use voltip_identity::{MemorySecretStore, SecretStore as _};

const STEP: Duration = Duration::from_secs(60);
const DAY: u64 = 24 * 60 * 60 * 1000;
/// 2026-12-31 23:59:59 in Beijing, a second before the clean-up closes.
const EVE: u64 = 1_798_732_799_000;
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
        let mut report = QuotaReport { day: "2026-12-31".into(), reset_at: u64::MAX / 2000, ..QuotaReport::default() };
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
}

impl World {
    fn at(now_ms: u64) -> Self {
        Self { dir: tempfile::tempdir().unwrap(), clock: Arc::new(AtomicU64::new(now_ms)), services: Arc::default(), probe: Arc::default(), build: BOTH }
    }

    /// A user from before: a settings file with `engines`.
    fn with(self, engines: EngineSettings) -> Self {
        SettingsStore::new(self.dir.path()).save(&Settings { relay_enabled: false, engines, ..Settings::default() }).unwrap();
        self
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
        let mut node =
            Node { handle, events, metering, closing: None, retired: None, settings: Settings::default(), engines: None, usage: UsageView::default() };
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

    /// One take of `kind`; the phase it ends in, and whether the microphone was opened for it.
    async fn take(&mut self, kind: TakeKind) -> (DictationPhase, bool) {
        let mut listened = false;
        if kind == TakeKind::Dictation {
            self.send(CoreCommand::DictationStart).await;
        } else {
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
                self.send(CoreCommand::DictationStop).await;
                self.wait(|e| if let CoreEvent::Dictation(s) = e { s.phase.is_terminal().then(|| s.phase.clone()) } else { None }).await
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
    metering.report("mode=count; basis=device; day=2026-12-31; reset=4102444800; asr=1/-; refine=1/-; refine-closed=1");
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

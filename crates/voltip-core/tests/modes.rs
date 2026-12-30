#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Dictation, translation and question on one key (docs/dictation.md §39) through the real core
//! task: a second key that turns the take the main key started, in every activation mode; the main
//! key that ends whatever records; the switch in the interface; the target languages; the keys a
//! new install starts with and the command that puts them back — on the dictation fakes. That the
//! recording goes on sample by sample is the engine's own test (`dictation::engine::tests::modes`).

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeAudio, FakeInjector, FakeRefiner, FakeTranscriber, history_entry};
use voltip_core::dictation::{DictationPorts, Refiner, Transcriber};
use voltip_core::history::{HistoryStore, Outcome};
use voltip_core::ui::UiState;
use voltip_core::usage::LEDGER_FILE_NAME;
use voltip_core::vocabulary::Reply;
use voltip_core::{
    Activation, AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, DictationStatus, EdgeSource, FailureCode, HistoryEntry, HostKeys,
    KeyHost, Language, LoneKeyTimes, ModeKeys, Modifier, ProcessingStage, ResolvedEngines, SETTINGS_FILE_NAME, Settings, SettingsStore, SoloCombo, SoloKey,
    SwitchRefusal, SystemThemePair, TakeKind, ThemeId, now_ms,
};
use voltip_identity::MemorySecretStore;

const STEP: Duration = Duration::from_secs(10);
/// See `tests/activation.rs`: edges of a real key are never closer than the debounce / grace.
const EDGE_GAP: Duration = Duration::from_millis(60);
/// What the AI service answers, whatever it was asked for.
const WRITTEN: &str = "Hello, world.";
const SELECTION: &str = "大家好，会议改到周四十点哈";
const DICTATE: TakeKind = TakeKind::Dictation;
const TRANSLATE: TakeKind = TakeKind::Translate;
const ASK: TakeKind = TakeKind::Ask;

const WINDOWS: HostKeys = HostKeys { host: KeyHost::Windows, solo_combos: true, altgr: false };

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    audio: Arc<FakeAudio>,
    injector: Arc<FakeInjector>,
    refiner: Arc<FakeRefiner>,
    /// What the interface shows, folded from the events so far.
    ui: UiState,
    /// Every status so far.
    seen: Vec<DictationStatus>,
    history: Vec<HistoryEntry>,
    _dir: Option<tempfile::TempDir>,
}

/// What a core runs with; [`Start::default`] is a machine with a second key, an AI service and
/// nothing selected.
struct Start {
    injector: FakeInjector,
    transcriber: FakeTranscriber,
    refiner: FakeRefiner,
    llm: bool,
    host: Option<HostKeys>,
    language: Option<Language>,
    lone_key: LoneKeyTimes,
}

/// A held key that says nothing by itself: what the press is for comes from the edges a test sends,
/// however late a busy machine sends them.
const UNTIMED: LoneKeyTimes = LoneKeyTimes { toggle: LONG, hold: LONG, shortcut: LONG };
const LONG: Duration = Duration::from_secs(600);

impl Default for Start {
    fn default() -> Self {
        Self {
            injector: FakeInjector::paste(),
            transcriber: FakeTranscriber::ok(FAKE_TRANSCRIPT),
            refiner: FakeRefiner::ok(WRITTEN),
            llm: true,
            host: Some(WINDOWS),
            language: None,
            lone_key: LoneKeyTimes::default(),
        }
    }
}

impl Start {
    /// A core over `dir`, read up to its first import list (sent last).
    async fn over(self, dir: &Path) -> Node {
        let (audio, injector) = (Arc::new(FakeAudio::speech()), Arc::new(self.injector));
        let (refiner, transcriber) = (Arc::new(self.refiner), Arc::new(self.transcriber));
        let (factory_refiner, llm) = (refiner.clone(), self.llm);
        let ports = DictationPorts {
            audio: audio.clone(),
            injector: injector.clone(),
            factory: Arc::new(move |_: &ResolvedEngines| {
                (transcriber.clone() as Arc<dyn Transcriber>, llm.then(|| factory_refiner.clone() as Arc<dyn Refiner>))
            }),
            models: None,
            streaming: None,
            probe: None,
            service_probe: None,
            segmenter: None,
        };
        let mut config = CoreConfig::new(dir.to_path_buf());
        config.default_device_name = "Modes Test".into();
        config.host_keys = self.host;
        config.system_language = self.language;
        config.lone_key_times = self.lone_key;
        let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
        let (ui, seen, history) = (UiState::default(), Vec::new(), Vec::new());
        let mut node = Node { handle, events, audio, injector, refiner, ui, seen, history, _dir: None };
        node.wait(|e| matches!(e, CoreEvent::Imports(_)).then_some(())).await;
        node
    }

    /// A core of someone who used the app before, in `activation`.
    async fn existing(self, activation: Activation) -> Node {
        let dir = tempfile::tempdir().unwrap();
        SettingsStore::new(dir.path()).save(&existing(activation)).unwrap();
        let node = self.over(dir.path()).await;
        Node { _dir: Some(dir), ..node }
    }
}

/// The settings of someone who used the app before, with the keys the tests press.
fn existing(activation: Activation) -> Settings {
    Settings {
        relay_enabled: false,
        engines: voltip_core::dictation::fakes::fake_engines(),
        activation,
        extra_recording_ms: 0,
        solo_key: Some(SoloKey::RightAlt),
        translate_combo: Some(SoloCombo::RightShift),
        ask_combo: Some(SoloCombo::Space),
        ..Settings::default()
    }
}

impl Node {
    async fn wait<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let event = tokio::time::timeout(STEP, self.events.recv()).await.expect("event within 10 s").expect("core alive");
            if let Some(picked) = self.fold(event, &mut pick) {
                return picked;
            }
        }
    }

    fn fold<T>(&mut self, event: CoreEvent, pick: &mut impl FnMut(&CoreEvent) -> Option<T>) -> Option<T> {
        match &event {
            CoreEvent::Dictation(status) => self.seen.push(status.clone()),
            CoreEvent::History { recent, .. } => self.history = recent.clone(),
            _ => {}
        }
        let picked = pick(&event);
        self.ui.apply(event);
        picked
    }

    async fn status(&mut self, mut pred: impl FnMut(&DictationStatus) -> bool) -> DictationStatus {
        self.wait(|e| if let CoreEvent::Dictation(s) = e { pred(s).then(|| s.clone()) } else { None }).await
    }

    /// The microphone delivers for a take of `kind`.
    async fn recording(&mut self, kind: TakeKind) -> DictationStatus {
        self.status(|s| s.kind == kind && matches!(s.phase, DictationPhase::Listening { ready: true, .. })).await
    }

    async fn ended(&mut self) -> DictationStatus {
        self.status(|s| s.phase.is_terminal()).await
    }

    /// The reason the interface is given for what a key asked and did not get, which leaves the
    /// take as it is: the code it explains in its language, and the words of the log.
    async fn refused(&mut self) -> (SwitchRefusal, String) {
        self.wait(|e| match e {
            CoreEvent::SwitchRefused { reason, message } => Some(Ok((*reason, message.clone()))),
            CoreEvent::Dictation(s) if s.phase.is_terminal() => Some(Err(s.clone())),
            _ => None,
        })
        .await
        .expect("a reason, and no take that ends")
    }

    /// No status arrives for `within`.
    async fn quiet(&mut self, within: Duration, what: &str) {
        let deadline = Instant::now() + within;
        while let Ok(event) = tokio::time::timeout(deadline.saturating_duration_since(Instant::now()), self.events.recv()).await {
            let status = self.fold(event.expect("core alive"), &mut |e| if let CoreEvent::Dictation(s) = e { Some(s.clone()) } else { None });
            assert!(status.is_none(), "{what}: {status:?}");
        }
    }

    async fn send(&self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
    }

    async fn key(&self, pressed: bool, source: EdgeSource, purpose: TakeKind, chorded: bool, joined: Option<TakeKind>) {
        tokio::time::sleep(EDGE_GAP).await;
        self.send(CoreCommand::HotkeyEdge { pressed, at_ms: now_ms(), source, purpose, chorded, joined }).await;
    }

    async fn press(&self, purpose: TakeKind) {
        self.key(true, EdgeSource::Hotkey, purpose, false, None).await;
    }

    async fn release(&self, purpose: TakeKind) {
        self.key(false, EdgeSource::Hotkey, purpose, false, None).await;
    }

    /// A physical press of the lone Right Alt, as distinct from the regular dictation chord.
    async fn right_alt(&self, pressed: bool) {
        tokio::time::sleep(EDGE_GAP).await;
        self.send(CoreCommand::SoloKeyEdge { key: SoloKey::RightAlt, pressed, at_ms: now_ms() }).await;
    }

    /// The second key of `kind` goes down while the main key is held.
    async fn join(&self, kind: TakeKind) {
        self.key(true, EdgeSource::Hotkey, DICTATE, false, Some(kind)).await;
    }

    /// Another key goes down while the main key is held: a shortcut of the application in front.
    async fn shortcut(&self) {
        self.key(false, EdgeSource::Hotkey, DICTATE, true, None).await;
    }

    /// `command` answered: how it ended.
    async fn answered(&mut self, command: CoreCommand) -> Result<(), String> {
        let (reply, answer) = Reply::channel();
        self.send(CoreCommand::Answered { command: Box::new(command), reply }).await;
        let result = tokio::time::timeout(STEP, answer).await.expect("an answer").expect("core alive");
        // The answer comes after the command's events.
        self.settled().await;
        result
    }

    /// Everything sent so far is done, and its events are folded: a marker behind it came back.
    async fn settled(&mut self) {
        self.send(CoreCommand::RefreshDevices).await;
        self.wait(|e| matches!(e, CoreEvent::Devices(_)).then_some(())).await;
    }

    /// The core has ended, and let go of its files.
    async fn stop(mut self) {
        self.send(CoreCommand::Shutdown).await;
        while tokio::time::timeout(STEP, self.events.recv()).await.expect("the core ends").is_some() {}
    }

    /// The newest entry of `kind`; it may come after the status that ended the take.
    async fn entry(&mut self, kind: TakeKind) -> HistoryEntry {
        let of = |entries: &[HistoryEntry]| entries.iter().find(|e| e.kind == kind).cloned();
        match of(&self.history) {
            Some(entry) => entry,
            None => self.wait(|e| if let CoreEvent::History { recent, .. } = e { of(recent) } else { None }).await,
        }
    }

    /// The card is closed, and the next take has its own statuses.
    async fn dismiss(&mut self) {
        if self.ui.dictation.phase != DictationPhase::Idle {
            self.send(CoreCommand::DictationCancel).await;
            self.status(|s| s.phase == DictationPhase::Idle).await;
        }
        self.seen.clear();
    }

    /// Nobody was told of a cancel, and every status since the last [`Node::dismiss`] is of one
    /// session.
    fn went_on(&self, what: &str) {
        assert!(!self.seen.iter().any(|s| matches!(s.phase, DictationPhase::Cancelled { .. })), "{what}: {:?}", self.seen);
        let session = self.seen[0].session;
        assert!(self.seen.iter().all(|s| s.session == session), "{what}: one session: {:?}", self.seen);
    }

    /// The press has said what it is for: a take of `kind`, which the pill shows from here on.
    async fn decided(&mut self, kind: TakeKind) {
        let shown = self.status(|s| !s.undecided).await;
        assert_eq!(shown.kind, kind, "the first take the pill shows: {shown:?}");
        assert!(matches!(shown.phase, DictationPhase::Listening { .. }), "{shown:?}");
    }

    /// `end` is how a take of `kind` ends: written into the application, or shown.
    fn check_end(&self, kind: TakeKind, end: &DictationStatus, what: &str) {
        assert_eq!(end.kind, kind, "{what}");
        match (kind, &end.phase) {
            (TakeKind::Dictation, DictationPhase::Done { text, .. }) => assert_eq!(text, WRITTEN, "{what}"),
            (TakeKind::Translate, DictationPhase::Done { text, raw_text, .. }) => {
                assert_eq!((text.as_str(), raw_text.as_str()), (WRITTEN, FAKE_TRANSCRIPT), "{what}")
            }
            (TakeKind::Ask, DictationPhase::Replied { question, text, .. }) => {
                assert_eq!((question.as_str(), text.as_str()), (FAKE_TRANSCRIPT, WRITTEN), "{what}")
            }
            other => panic!("{what}: {other:?}"),
        }
    }
}

// ---------------- the second key (§39.4) ----------------

/// Windows, 2026-12-26: the press while reaching for a second key started dictation. A tap
/// in toggle mode starts at the release, with no decision timer or held key left behind.
#[tokio::test]
async fn regression_toggle_right_alt_starts_on_release_and_stops_on_press() {
    let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Toggle).await;
    node.right_alt(true).await;
    node.settled().await;
    assert!(node.seen.is_empty());
    node.right_alt(false).await;
    assert!(!node.recording(DICTATE).await.undecided);
    assert!(node.seen.iter().all(|s| !s.undecided));
    node.answered(CoreCommand::SwitchTakeKind(ASK)).await.unwrap();
    if !node.ui.dictation.has_selection {
        node.status(|s| s.has_selection).await;
    }
    assert_eq!(node.injector.copies(), [Vec::<Modifier>::new()], "no modifier is still held");
    node.right_alt(true).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.join(TRANSLATE).await;
    node.right_alt(false).await;
    let end = node.ended().await;
    node.check_end(ASK, &end, "the press that stopped it starts nothing");
    assert_eq!((node.audio.starts(), node.audio.stops()), (1, 1));
    node.dismiss().await;
    // A regular dictation chord still starts on the press.
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.answered(CoreCommand::DictationCancel).await.unwrap();
}

#[tokio::test]
async fn a_second_key_with_right_alt_in_toggle_starts_only_the_chosen_take() {
    for (first, next) in [(ASK, TRANSLATE), (TRANSLATE, ASK)] {
        let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Toggle).await;
        node.right_alt(true).await;
        node.join(first).await;
        node.recording(first).await;
        assert!(node.seen.iter().all(|s| s.kind == first && !s.undecided));
        if first == ASK && !node.ui.dictation.has_selection {
            node.status(|s| s.has_selection).await;
        }
        node.join(next).await;
        node.recording(next).await;
        if next == ASK && !node.ui.dictation.has_selection {
            node.status(|s| s.has_selection).await;
        }
        assert_eq!(node.injector.copies(), [vec![Modifier::Alt]]);
        node.right_alt(false).await;
        node.right_alt(true).await;
        node.right_alt(false).await;
        let end = node.ended().await;
        node.check_end(next, &end, "the second choice wins");
        node.went_on("the same press");
        assert_eq!((node.audio.starts(), node.audio.stops()), (1, 1));
    }
}

#[tokio::test]
async fn a_second_key_with_right_alt_in_toggle_without_ai_starts_no_recording() {
    for kind in [ASK, TRANSLATE, SELECTED] {
        let mut node = Start { llm: false, ..Start::default() }.existing(Activation::Toggle).await;
        node.right_alt(true).await;
        node.join(kind).await;
        node.right_alt(false).await;
        let end = node.ended().await;
        assert_eq!(end.kind, kind);
        assert!(matches!(end.phase, DictationPhase::Failed { .. }));
        assert_eq!(node.audio.starts(), 0);
    }
}

#[tokio::test]
async fn right_alt_and_period_show_and_replace_the_translation_without_any_recording() {
    let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Toggle).await;
    node.right_alt(true).await;
    node.join(SELECTED).await;
    node.right_alt(false).await;
    node.status(|s| matches!(s.phase, DictationPhase::Replied { .. })).await;
    node.right_alt(true).await;
    node.join(SELECTED).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. })).await;
    assert!(node.injector.injected().is_empty(), "the replacement waits for Alt to go up");
    node.right_alt(false).await;
    assert!(matches!(node.ended().await.phase, DictationPhase::Done { .. }));
    assert_eq!(node.injector.injected(), [WRITTEN]);
    assert_eq!((node.audio.starts(), node.refiner.translations().len()), (0, 1));
    assert!(node.seen.iter().all(|s| s.kind == SELECTED));
}

/// The hook reports Alt + Esc as a chord. A second cancellation used to report that
/// nothing was being dictated when the first event discarded the waiting press.
#[tokio::test]
async fn regression_a_cancelled_right_alt_press_never_starts_on_release() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    for cancel in [
        CoreCommand::ForgetSoloPress,
        CoreCommand::DictationCancel,
        CoreCommand::DictationStop,
        CoreCommand::SetModeKeys(combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)),
    ] {
        node.right_alt(true).await;
        node.answered(cancel).await.unwrap();
        node.right_alt(false).await;
    }
    node.right_alt(true).await;
    node.shortcut().await;
    // Alt + Escape can also deliver the cancel bound to that chord.
    node.answered(CoreCommand::DictationCancel).await.unwrap();
    node.settled().await;
    assert!(node.seen.is_empty());
    assert_eq!(node.audio.starts(), 0);
    node.right_alt(true).await;
    node.right_alt(false).await;
    node.recording(DICTATE).await;
}

#[tokio::test]
async fn right_alt_still_records_on_press_when_held_to_speak() {
    for mode in [Activation::Hold, Activation::HoldOrToggle] {
        let mut node = Start { lone_key: UNTIMED, ..Start::default() }.existing(mode).await;
        node.right_alt(true).await;
        assert!(node.recording(DICTATE).await.undecided);
        node.join(TRANSLATE).await;
        node.recording(TRANSLATE).await;
        node.right_alt(false).await;
        node.answered(CoreCommand::DictationCancel).await.unwrap();
        assert_eq!(node.audio.starts(), 1);
    }
}

#[tokio::test]
async fn a_right_alt_press_while_processing_waits_for_the_previous_take_and_for_its_choice() {
    for next in [DICTATE, ASK, SELECTED] {
        let mut node = processing(DICTATE, FakeInjector::paste(), Activation::Toggle).await;
        node.right_alt(true).await;
        if next != DICTATE {
            node.join(next).await;
        }
        node.right_alt(false).await;
        node.settled().await;
        node.refiner.release(2);
        let previous = node.ended().await;
        node.check_end(DICTATE, &previous, "the previous dictation");
        let started = node.status(|s| s.session > previous.session).await;
        assert_eq!(started.kind, next);
        assert!(!started.undecided);
        if next == SELECTED {
            assert!(matches!(node.ended().await.phase, DictationPhase::Replied { .. }));
            assert_eq!(node.audio.starts(), 1);
        } else {
            node.recording(next).await;
            assert_eq!(node.audio.starts(), 2);
            node.answered(CoreCommand::DictationCancel).await.unwrap();
        }
    }
}

/// An ignored second press in the debounce window used to consume the wait before the
/// period arrived. The native hook can report consecutive presses after a lost release.
#[tokio::test]
async fn regression_a_bounced_right_alt_press_does_not_drop_the_choice() {
    let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Toggle).await;
    for at_ms in [1_000, 1_010] {
        node.send(CoreCommand::SoloKeyEdge { key: SoloKey::RightAlt, pressed: true, at_ms }).await;
    }
    node.join(SELECTED).await;
    node.settled().await;
    assert!(node.seen.iter().any(|s| s.kind == SELECTED));
    node.right_alt(false).await;
    assert!(matches!(node.ended().await.phase, DictationPhase::Replied { .. }));
    assert_eq!(node.audio.starts(), 0);
}

/// A refused AI key when waiting for another take started a dictation nobody asked for.
#[tokio::test]
async fn regression_a_refused_right_alt_choice_while_processing_queues_no_dictation() {
    let mut node = Start { llm: false, injector: FakeInjector::paste().gated(), ..Start::default() }.existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    let first = node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.right_alt(true).await;
    node.join(ASK).await;
    node.right_alt(false).await;
    node.settled().await;
    node.injector.release(1);
    let end = node.ended().await;
    assert!(matches!(end.phase, DictationPhase::Done { .. }));
    node.settled().await;
    assert_eq!(node.ui.dictation.session, first.session, "no dictation follows the refusal");
    assert_eq!(node.audio.starts(), 1);
}

/// The three kinds in the three activation modes: the main key starts the take, a second key makes
/// it a translation or a question while it records, and the main key ends it as the mode has it.
/// One device open, one session, no cancel.
#[tokio::test]
async fn the_main_key_and_a_second_key_drive_all_three_kinds_in_every_mode() {
    for activation in [Activation::Hold, Activation::Toggle, Activation::HoldOrToggle] {
        let mut node = Start::default().existing(activation).await;
        for (round, kind) in [DICTATE, TRANSLATE, ASK].into_iter().enumerate() {
            let what = format!("{activation:?} × {kind:?}");
            node.press(DICTATE).await;
            node.recording(DICTATE).await;
            if kind != DICTATE {
                node.join(kind).await;
                node.recording(kind).await;
            }
            node.release(DICTATE).await;
            match activation {
                Activation::Hold => {}
                Activation::Toggle => {
                    if kind == DICTATE {
                        node.decided(DICTATE).await;
                    }
                    node.quiet(Duration::from_millis(150), &what).await;
                    node.press(DICTATE).await;
                    node.release(DICTATE).await;
                }
                Activation::HoldOrToggle => {
                    let locked = node.status(|s| matches!(s.phase, DictationPhase::Listening { locked: true, .. })).await;
                    assert_eq!(locked.kind, kind, "{what}: locked as what it became");
                    node.press(DICTATE).await;
                    node.release(DICTATE).await;
                }
            }
            let end = node.ended().await;
            node.check_end(kind, &end, &what);
            node.went_on(&what);
            assert_eq!((node.audio.starts(), node.audio.stops()), (round + 1, round + 1), "{what}: the device opened once per take");
            node.dismiss().await;
        }
        // hold_or_toggle held for longer than the threshold ends with the key; the second key does
        // not start the hold again.
        if activation == Activation::HoldOrToggle {
            node.press(DICTATE).await;
            node.recording(DICTATE).await;
            node.join(TRANSLATE).await;
            node.recording(TRANSLATE).await;
            tokio::time::sleep(Duration::from_millis(250)).await;
            node.release(DICTATE).await;
            let end = node.ended().await;
            node.check_end(TRANSLATE, &end, "a long hold");
            assert!(!node.seen.iter().any(|s| matches!(s.phase, DictationPhase::Listening { locked: true, .. })), "{:?}", node.seen);
        }
        for kind in [DICTATE, TRANSLATE, ASK] {
            node.entry(kind).await;
        }
    }
}

/// Within one hold a second key after another switches again; the same one again says nothing.
#[tokio::test]
async fn another_second_key_within_the_hold_switches_again() {
    let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Hold).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.join(TRANSLATE).await;
    node.recording(TRANSLATE).await;
    assert!(node.injector.copies().is_empty());
    node.join(ASK).await;
    node.status(|s| s.kind == ASK && s.has_selection).await;
    assert_eq!(node.injector.copies(), [vec![Modifier::Alt]], "the keys that are down: the main key; the space bar is no modifier");
    node.join(ASK).await;
    node.quiet(Duration::from_millis(150), "the same kind again").await;
    node.join(TRANSLATE).await;
    let back = node.recording(TRANSLATE).await;
    assert!(!back.has_selection);
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(TRANSLATE, &end, "the last one pressed counts");
    node.went_on("two switches");
    assert_eq!((node.audio.starts(), node.injector.copies().len()), (1, 1));
}

/// A second key says something about the press it joins only: a press that ended a take, and one of
/// a released key, change nothing — and start nothing afterwards.
#[tokio::test]
async fn a_second_key_next_to_a_press_that_ended_the_take_is_ignored() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.decided(DICTATE).await;
    node.join(TRANSLATE).await;
    node.quiet(Duration::from_millis(150), "no press is held").await;
    node.press(DICTATE).await;
    node.join(TRANSLATE).await;
    // The key goes up again. Held, the text would wait for it as long as the engine's END_KEY_WAIT,
    // 10 s, the same as one step of this test: the done status came 9.94 s after the event before
    // it on an idle machine, and later than the step under the coverage run.
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the take that ended");
    node.dismiss().await;
    node.quiet(Duration::from_millis(150), "nothing was waiting").await;
    assert_eq!(node.audio.starts(), 1);
}

/// Any other key still makes a shortcut of the press, also after a second key.
#[tokio::test]
async fn another_key_after_the_second_one_cancels_the_take() {
    let mut node = Start::default().existing(Activation::Hold).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.join(TRANSLATE).await;
    node.recording(TRANSLATE).await;
    node.key(false, EdgeSource::Hotkey, DICTATE, true, None).await;
    let end = node.ended().await;
    assert!(matches!(end.phase, DictationPhase::Cancelled { .. }), "{end:?}");
    assert!(node.history.is_empty() && node.injector.injected().is_empty());
}

/// Right Alt held next to another key is a shortcut of the application in front, and nobody asked for
/// a take. On 2026-12-25 four presses out of five on one Windows computer had another key 208 to
/// 283 ms after them; each showed the pill as a dictation and then 「已取消录音」 for 2.5 s. The pill
/// waits, and the take goes without a word.
#[tokio::test]
async fn regression_a_press_that_becomes_a_shortcut_shows_nothing() {
    for activation in [Activation::Toggle, Activation::Hold, Activation::HoldOrToggle] {
        let mut node = Start { lone_key: UNTIMED, ..Start::default() }.existing(activation).await;
        node.press(DICTATE).await;
        node.recording(DICTATE).await;
        node.shortcut().await;
        node.status(|s| s.phase == DictationPhase::Idle).await;
        let (idle, before) = node.seen.split_last().unwrap();
        assert!(before.iter().all(|s| s.undecided && matches!(s.phase, DictationPhase::Listening { .. })), "{activation:?}: {before:?}");
        assert!(!idle.undecided, "{activation:?}");
        node.quiet(Duration::from_millis(600), "nothing comes after it").await;
        assert!(node.history.is_empty() && node.injector.injected().is_empty(), "{activation:?}");
        // The next press is a take like any other.
        node.seen.clear();
        node.press(DICTATE).await;
        node.recording(DICTATE).await;
        node.release(DICTATE).await;
        node.decided(DICTATE).await;
    }
}

/// The same press shows as what it turns out to be for: a second key's kind from the first moment,
/// a dictation once the key is up or was down for a while. Nothing of it costs a recorded word: the
/// microphone is open before the pill is.
#[tokio::test]
async fn regression_the_pill_waits_until_the_press_says_what_it_is_for() {
    let mut node = Start { lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    let end = async |node: &mut Node| {
        node.press(DICTATE).await;
        node.release(DICTATE).await;
        node.ended().await;
        node.dismiss().await;
    };
    for kind in [TRANSLATE, ASK] {
        node.press(DICTATE).await;
        assert!(node.recording(DICTATE).await.undecided, "{kind:?}");
        node.join(kind).await;
        node.decided(kind).await;
        node.release(DICTATE).await;
        end(&mut node).await;
    }
    node.press(DICTATE).await;
    assert!(node.recording(DICTATE).await.undecided);
    node.release(DICTATE).await;
    node.decided(DICTATE).await;
    end(&mut node).await;

    // Held on: a dictation, sooner where the key is held for as long as one speaks.
    for (activation, at_least, at_most) in [(Activation::Toggle, 400, 2_000), (Activation::Hold, 200, 2_000)] {
        let mut node = Start::default().existing(activation).await;
        let pressed = Instant::now();
        node.press(DICTATE).await;
        node.decided(DICTATE).await;
        let waited = pressed.elapsed().saturating_sub(EDGE_GAP);
        assert!((at_least..at_most).contains(&u64::try_from(waited.as_millis()).unwrap()), "{activation:?}: {waited:?}");
        // The second key still counts.
        node.join(ASK).await;
        node.recording(ASK).await;
    }

    // A press that waited for the last take is as undecided as any other when its take starts. (In
    // `toggle` the last text waits for that key to go up, so no take starts while it is down.)
    let slow = FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_millis(400));
    let mut node = Start { transcriber: slow, lone_key: UNTIMED, ..Start::default() }.existing(Activation::Hold).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.press(DICTATE).await;
    node.ended().await;
    assert!(node.recording(DICTATE).await.undecided, "its key is still down");
    node.release(DICTATE).await;
    node.decided(DICTATE).await;

    // A chord is typed as a whole, and the interface and the command line hold no key.
    let mut node = Start::default().existing(Activation::Toggle).await;
    for source in [EdgeSource::Cli, EdgeSource::Ui] {
        node.key(true, source, DICTATE, false, None).await;
        assert!(!node.recording(DICTATE).await.undecided, "{source:?}");
        node.answered(CoreCommand::DictationCancel).await.unwrap();
        node.dismiss().await;
    }
    node.answered(CoreCommand::SetSoloKey(None)).await.unwrap();
    node.press(DICTATE).await;
    assert!(!node.recording(DICTATE).await.undecided, "no lone key is set");
}

/// A second key without an AI service leaves a dictation: the pill shows it at once.
#[tokio::test]
async fn a_second_key_that_is_refused_leaves_the_dictation_on_screen() {
    let mut node = Start { llm: false, lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    assert!(node.recording(DICTATE).await.undecided);
    node.join(ASK).await;
    node.decided(DICTATE).await;
}

/// Someone who holds the key and has been speaking for a while touches another key: what was said is
/// lost, and that is said.
#[tokio::test]
async fn a_shortcut_after_some_speech_says_that_the_take_was_cancelled() {
    let mut node = Start::default().existing(Activation::Hold).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    tokio::time::sleep(LoneKeyTimes::default().shortcut).await;
    node.shortcut().await;
    let end = node.ended().await;
    assert_eq!(end.phase, DictationPhase::CANCELLED);
}

/// Esc next to the held key arrives twice: the keyboard hook reports it as the other key of a
/// shortcut, and the chord registered for a held modifier, `Alt+Escape`, asks for the cancel. The
/// first ends the take, and the second was answered 「当前没有进行中的听写」, which the main window
/// shows as an error.
#[tokio::test]
async fn regression_escape_next_to_the_held_key_is_no_error() {
    let mut node = Start { lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    assert!(node.answered(CoreCommand::DictationCancel).await.is_err(), "nothing was recorded so far");
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.shortcut().await;
    node.status(|s| s.phase == DictationPhase::Idle).await;
    assert_eq!(node.answered(CoreCommand::DictationCancel).await, Ok(()));
    assert_eq!(node.ui.dictation.phase, DictationPhase::Idle);
    // A take after it is cancelled as ever, and there is nothing to cancel once it is gone.
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    assert_eq!(node.answered(CoreCommand::DictationCancel).await, Ok(()));
    node.dismiss().await;
    assert!(node.answered(CoreCommand::DictationCancel).await.is_err());
}

/// The assistant's second key is the one that suits the lone key (docs/dictation.md §39.5): with Right
/// Ctrl, `/` is an editor's shortcut for a comment. A key the user chose stays, and so does one the
/// translation has.
#[tokio::test]
async fn the_assistant_key_follows_the_lone_key_until_the_user_chose_one() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    let ask = async |node: &mut Node, solo, ask, translate| {
        let keys = ModeKeys { translate_combo: Some(translate), ask_combo: ask, ..ModeKeys::default() };
        node.answered(CoreCommand::SetModeKeys(keys)).await.unwrap();
        node.answered(CoreCommand::SetSoloKey(solo)).await.unwrap();
        assert_eq!(node.ui.settings.translate_combo, Some(translate));
        node.ui.settings.ask_combo
    };
    let (space, slash) = (Some(SoloCombo::Space), Some(SoloCombo::Slash));
    assert_eq!(ask(&mut node, Some(SoloKey::RightCtrl), slash, SoloCombo::RightShift).await, space);
    assert_eq!(ask(&mut node, Some(SoloKey::RightAlt), space, SoloCombo::RightShift).await, slash);
    assert_eq!(ask(&mut node, Some(SoloKey::Fn), slash, SoloCombo::RightShift).await, slash);
    // The user's own.
    assert_eq!(ask(&mut node, Some(SoloKey::RightCtrl), space, SoloCombo::RightShift).await, space);
    assert_eq!(ask(&mut node, Some(SoloKey::RightAlt), Some(SoloCombo::Comma), SoloCombo::RightShift).await, Some(SoloCombo::Comma));
    assert_eq!(ask(&mut node, Some(SoloKey::RightCtrl), None, SoloCombo::RightShift).await, None);
    assert_eq!(ask(&mut node, Some(SoloKey::RightAlt), slash, SoloCombo::Space).await, slash);
    assert_eq!(ask(&mut node, Some(SoloKey::RightCtrl), slash, SoloCombo::Space).await, slash, "Space is the translation's");
    // Without a lone key no second key is in use, and it stays for the next one.
    assert_eq!(ask(&mut node, None, slash, SoloCombo::RightShift).await, slash);
}

/// So does the second key that translates the selected text (docs/dictation.md §39.11): the full stop next
/// to most keys, a modifier that is free next to Ctrl and Shift, where the full stop means something.
#[tokio::test]
async fn the_key_of_a_selections_translation_follows_the_lone_key_too() {
    use SoloCombo::{Comma, LeftShift, Period, RightCtrl, RightShift, Slash, Space};
    let mut node = Start::default().existing(Activation::Toggle).await;
    let mut follows = async |from, to, translate, ask, selection| {
        node.answered(CoreCommand::SetModeKeys(ModeKeys::default())).await.unwrap();
        node.answered(CoreCommand::SetSoloKey(Some(from))).await.unwrap();
        node.answered(CoreCommand::SetModeKeys(combos(translate, ask, selection))).await.unwrap();
        node.answered(CoreCommand::SetSoloKey(Some(to))).await.unwrap();
        node.ui.settings.translate_selection_combo
    };
    assert_eq!(follows(SoloKey::RightAlt, SoloKey::RightCtrl, RightShift, Slash, Period).await, Some(LeftShift));
    assert_eq!(follows(SoloKey::RightCtrl, SoloKey::RightAlt, RightShift, Space, LeftShift).await, Some(Period));
    assert_eq!(follows(SoloKey::RightAlt, SoloKey::RightShift, LeftShift, Slash, Period).await, Some(RightCtrl));
    assert_eq!(follows(SoloKey::RightShift, SoloKey::RightCtrl, LeftShift, Space, RightCtrl).await, Some(RightShift), "the left Shift is the translation's");
    assert_eq!(follows(SoloKey::RightCtrl, SoloKey::Fn, LeftShift, Space, RightShift).await, Some(Period), "and it was the recommended one there");
    assert_eq!(follows(SoloKey::RightAlt, SoloKey::RightMeta, RightShift, Slash, Period).await, Some(Period));
    // The user's own, and a key another function has.
    assert_eq!(follows(SoloKey::RightAlt, SoloKey::RightCtrl, RightShift, Slash, Comma).await, Some(Comma));
    assert_eq!(follows(SoloKey::RightCtrl, SoloKey::RightAlt, RightShift, Period, LeftShift).await, Some(LeftShift), "the full stop is the assistant's");
}

/// The second keys that translate the selected text and the ones of the other takes are never the same.
#[tokio::test]
async fn the_key_of_a_selections_translation_is_no_other_function_s() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    let before = node.ui.settings.clone();
    for (keys, field, other) in [
        (combos(SoloCombo::Period, SoloCombo::Slash, SoloCombo::Period), "第二键", "「翻译」"),
        (combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Slash), "第二键", "「AI 助手」"),
        (chords(None, None, Some("Ctrl+Alt+E")), "translate_selection_hotkey", "语音编辑"),
        (chords(None, Some("Ctrl+Alt+U"), Some("Ctrl+Alt+U")), "ask_hotkey", "「翻译选中文字」"),
    ] {
        let refused = node.answered(CoreCommand::SetModeKeys(keys)).await.unwrap_err();
        assert!(refused.contains(field) && refused.contains(other), "{refused}");
        assert_eq!(node.ui.settings, before);
    }
}

/// A press while the last take is processed waits, and a second key gives what waits its kind.
/// Between two keys that both wait, the last one pressed starts.
#[tokio::test]
async fn a_press_that_waits_becomes_what_the_second_key_says() {
    let slow = || FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_millis(700));
    let mut node = Start { transcriber: slow(), ..Start::default() }.existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.press(DICTATE).await;
    node.join(TRANSLATE).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the take being processed stays what it is");
    let next = node.recording(TRANSLATE).await;
    assert_eq!(next.session, end.session + 1);
    // The main key ends it, and while it is processed the question's own key waits, then the main
    // key: one take follows, a dictation.
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(TRANSLATE, &end, "the translation that waited");
    node.recording(DICTATE).await;
    assert_eq!(node.audio.starts(), 3);
}

/// A take of `kind` is being processed until the AI service is let go on; the next press of its
/// key waits for it.
async fn processing(kind: TakeKind, injector: FakeInjector, activation: Activation) -> Node {
    let start = Start { injector: injector.with_selection(SELECTION), refiner: FakeRefiner::held(WRITTEN), ..Start::default() };
    let mut node = start.existing(activation).await;
    node.press(kind).await;
    node.recording(kind).await;
    node.release(kind).await;
    if activation == Activation::HoldOrToggle {
        node.status(|s| matches!(s.phase, DictationPhase::Listening { locked: true, .. })).await;
    }
    node.press(kind).await;
    node.release(kind).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node
}

/// docs/dictation.md §14.3: in `toggle` a press while a take is processed starts the next one, and
/// its key is down when this one's text is ready: the text waits for it, and the next take follows.
#[tokio::test]
async fn regression_in_toggle_the_press_for_the_next_take_holds_back_this_ones_text() {
    let mut node = processing(DICTATE, FakeInjector::paste(), Activation::Toggle).await;
    node.press(DICTATE).await;
    node.settled().await;
    node.refiner.release(1);
    node.status(|s| matches!(s.phase, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. })).await;
    node.quiet(Duration::from_millis(250), "the key is still down").await;
    assert!(node.injector.injected().is_empty(), "{:?}", node.injector.injected());
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the take being processed");
    assert_eq!(node.injector.injected().len(), 1);
    node.recording(DICTATE).await;
}

/// A press that waited and became a question copies the selection with the keys of that press let
/// go of first, as a question made of a recording take does: with the lone key still down, the
/// copy would go out as another shortcut and the question would lose what it is about. (In `toggle`
/// the take before it waits for those keys, docs/dictation.md §14.3.)
#[tokio::test]
async fn regression_a_question_that_waited_copies_with_the_held_keys_released() {
    let mut node = processing(DICTATE, FakeInjector::paste(), Activation::HoldOrToggle).await;
    node.press(DICTATE).await;
    node.join(ASK).await;
    node.settled().await;
    node.refiner.release(1);
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the take being processed stays what it is");
    node.status(|s| s.kind == ASK && s.has_selection).await;
    assert_eq!(node.injector.copies(), [vec![Modifier::Alt]]);
}

/// Where the copy waits for the key to come up (X11), a question whose key is up again before it
/// starts has nothing to wait for: the selection is copied as the recording starts, not when it
/// ends.
#[tokio::test]
async fn regression_a_question_that_waited_copies_at_once_when_its_key_is_up() {
    let mut node = processing(ASK, FakeInjector::paste().after_key_up(), Activation::Toggle).await;
    node.press(ASK).await;
    node.release(ASK).await;
    node.settled().await;
    node.refiner.release(1);
    let end = node.ended().await;
    node.check_end(ASK, &end, "the question being processed");
    let asking = node.status(|s| s.session > end.session && s.has_selection).await;
    assert!(matches!(asking.phase, DictationPhase::Listening { .. }), "{asking:?}");
}

// ---------------- the selected text, translated (§39.11) ----------------

const SELECTED: TakeKind = TakeKind::TranslateSelection;

impl Node {
    /// The main key and the second key of a selection's translation, pressed and let go of.
    async fn translate_selection(&mut self) {
        self.press(DICTATE).await;
        self.recording(DICTATE).await;
        self.join(SELECTED).await;
        self.release(DICTATE).await;
    }
}

/// Select, press, read: nothing is said, so the recording the main key started is dropped without a
/// word, in every mode, and nothing records when the key goes up. The same keys once more put the
/// translation in the text's place. The recogniser is never asked.
#[tokio::test]
async fn the_main_key_and_a_second_key_translate_the_selected_text() {
    for activation in [Activation::Toggle, Activation::Hold, Activation::HoldOrToggle] {
        let injector = FakeInjector::paste().with_selection(SELECTION);
        let mut node = Start { injector, lone_key: UNTIMED, ..Start::default() }.existing(activation).await;
        node.translate_selection().await;
        let shown = node.status(|s| s.kind == SELECTED && s.phase.is_terminal()).await;
        let DictationPhase::Replied { question, text, language, replacement: true, .. } = &shown.phase else { panic!("{activation:?}: {shown:?}") };
        assert_eq!((question.as_str(), text.as_str(), language.as_deref()), (SELECTION, WRITTEN, Some("en")), "{activation:?}");
        assert!(node.seen.iter().filter(|s| s.kind == DICTATE).all(|s| s.undecided || s.phase == DictationPhase::Idle), "{activation:?}: no pill for it");
        assert!(!node.seen.iter().any(|s| matches!(s.phase, DictationPhase::Cancelled { .. })), "{activation:?}");
        assert_eq!(node.injector.copies(), [vec![Modifier::Alt]], "{activation:?}: the held key is let go of for the copy");
        node.quiet(Duration::from_millis(400), "the card stays, and the key ended nothing").await;
        assert!(node.injector.injected().is_empty());
        let entry = node.entry(SELECTED).await;
        assert_eq!((entry.raw_text.as_str(), entry.text.as_str(), entry.outcome.clone()), (SELECTION, WRITTEN, Outcome::Answered), "{activation:?}");

        node.translate_selection().await;
        let end = node.status(|s| s.kind == SELECTED && s.phase.is_terminal()).await;
        assert!(matches!(end.phase, DictationPhase::Done { .. }), "{activation:?}: {end:?}");
        assert_eq!(node.injector.injected(), [WRITTEN], "{activation:?}");
        node.settled().await;
        assert_eq!((node.history.len(), node.refiner.translations().len()), (1, 1), "{activation:?}: one translation, one entry");
        // And the main key is what it was.
        node.dismiss().await;
        node.press(DICTATE).await;
        node.recording(DICTATE).await;
    }
}

/// The paste waits for the main key to be up: with Alt down it would be another shortcut.
#[tokio::test]
async fn the_translation_goes_out_once_the_key_is_up() {
    let injector = FakeInjector::paste().with_selection(SELECTION);
    let mut node = Start { injector, lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    node.translate_selection().await;
    node.status(|s| matches!(s.phase, DictationPhase::Replied { .. })).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.join(SELECTED).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. })).await;
    node.quiet(Duration::from_millis(250), "the key is still down").await;
    assert!(node.injector.injected().is_empty());
    node.release(DICTATE).await;
    node.ended().await;
    assert_eq!(node.injector.injected(), [WRITTEN]);
}

/// Where the copy waits for the key to be up (X11), it goes out then; the chord of its own, the
/// command line and a press that waited for the last take start it as well.
#[tokio::test]
async fn every_way_to_ask_for_it_translates_the_selected_text() {
    let selected = || FakeInjector::paste().with_selection(SELECTION);
    let mut node = Start { injector: selected().after_key_up(), lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.join(SELECTED).await;
    node.settled().await;
    assert!(node.injector.copies().is_empty(), "the key is down");
    node.release(DICTATE).await;
    node.status(|s| matches!(s.phase, DictationPhase::Replied { .. })).await;

    for (injector, source) in [
        (selected(), EdgeSource::Hotkey),
        (selected().after_key_up(), EdgeSource::Hotkey),
        (selected(), EdgeSource::Cli),
        (selected().after_key_up(), EdgeSource::Cli),
    ] {
        let mut node = Start { injector, ..Start::default() }.existing(Activation::Hold).await;
        node.key(true, source, SELECTED, false, None).await;
        if source == EdgeSource::Hotkey {
            node.release(SELECTED).await;
        }
        let shown = node.ended().await;
        assert!(matches!(shown.phase, DictationPhase::Replied { .. }), "{source:?}: {shown:?}");
        assert_eq!(node.audio.starts(), 0, "{source:?}: no microphone");
    }

    // Asked for while a dictation is processed: it follows.
    let mut node = processing(DICTATE, FakeInjector::paste(), Activation::HoldOrToggle).await;
    node.press(DICTATE).await;
    node.join(SELECTED).await;
    node.release(DICTATE).await;
    node.settled().await;
    node.refiner.release(1);
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the take being processed stays what it is");
    node.status(|s| s.kind == SELECTED).await;
}

/// Someone who has held the key for a while may be speaking, and a take that became a question is
/// one: the second key changes nothing, and what was said is kept.
#[tokio::test]
async fn the_second_key_of_a_selections_translation_never_drops_spoken_words() {
    let injector = FakeInjector::paste().with_selection(SELECTION);
    let mut node = Start { injector, ..Start::default() }.existing(Activation::Hold).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    tokio::time::sleep(LoneKeyTimes::default().shortcut).await;
    node.join(SELECTED).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "a dictation after all");
    node.dismiss().await;

    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.join(ASK).await;
    node.recording(ASK).await;
    node.join(SELECTED).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(ASK, &end, "the question");
    assert!(node.refiner.translations().is_empty());
}

/// Without an AI service it says so, and records nothing.
#[tokio::test]
async fn a_selection_is_not_translated_without_an_ai_service() {
    let injector = FakeInjector::paste().with_selection(SELECTION);
    let mut node = Start { injector, llm: false, lone_key: UNTIMED, ..Start::default() }.existing(Activation::Toggle).await;
    node.translate_selection().await;
    let end = node.ended().await;
    assert_eq!(end.kind, SELECTED);
    assert!(matches!(end.phase, DictationPhase::Failed { code: FailureCode::TranslateUnavailable, .. }), "{end:?}");
    assert!(node.injector.copies().is_empty());
}

/// A text in the target language goes into the other one of the list, and the interface's language
/// counts where the list has no other.
#[tokio::test]
async fn a_text_in_the_target_language_is_translated_into_the_other() {
    use voltip_core::Locale;
    use voltip_core::dictation::TranslateInto;
    let injector = FakeInjector::paste().with_selection(SELECTION);
    let mut node = Start { injector, ..Start::default() }.existing(Activation::Toggle).await;
    let mut into = async |targets: &[&str], current: &str, locale| {
        node.answered(CoreCommand::SetTranslateTargets { targets: targets.iter().map(|code| (*code).to_owned()).collect(), current: current.into() })
            .await
            .unwrap();
        node.answered(CoreCommand::SetLocale(locale)).await.unwrap();
        node.key(true, EdgeSource::Cli, SELECTED, false, None).await;
        node.ended().await;
        node.dismiss().await;
        node.refiner.translations().last().unwrap().1.clone()
    };
    let language = |code: &str| TranslateInto::Language(code.into());
    assert_eq!(into(&["en", "zh"], "en", Locale::System).await, language("en"));
    assert_eq!(into(&["ja", "zh", "de"], "zh", Locale::System).await, language("de"));
    assert_eq!(into(&["zh"], "zh", Locale::ZhCn).await, language("en"));
}

// ---------------- the main key ends everything (§39.4) ----------------

/// In `toggle`, and in `hold_or_toggle` once a short press locked the take, the main key ends
/// whatever is recording, whichever key started it; in `hold`, whatever no key is holding. It starts
/// nothing.
#[tokio::test]
async fn the_main_key_ends_a_take_of_any_kind() {
    for activation in [Activation::Toggle, Activation::HoldOrToggle] {
        let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(activation).await;
        for (round, kind) in [TRANSLATE, ASK, TakeKind::Edit].into_iter().enumerate() {
            let what = format!("{activation:?} × {kind:?}");
            node.press(kind).await;
            node.recording(kind).await;
            node.release(kind).await;
            if activation == Activation::HoldOrToggle {
                node.status(|s| matches!(s.phase, DictationPhase::Listening { locked: true, .. })).await;
            }
            node.press(DICTATE).await;
            node.release(DICTATE).await;
            let end = node.ended().await;
            assert_eq!(end.kind, kind, "{what}");
            assert!(matches!(end.phase, DictationPhase::Done { .. } | DictationPhase::Replied { .. }), "{what}: {end:?}");
            node.dismiss().await;
            node.quiet(Duration::from_millis(150), "the press ended a take, so it starts none").await;
            assert_eq!(node.audio.starts(), round + 1, "{what}");
        }
    }
    // A translation toggled from the command line has no key: the main key ends it too, and in
    // `hold` letting go of it does nothing more.
    for activation in [Activation::HoldOrToggle, Activation::Hold] {
        let mut node = Start::default().existing(activation).await;
        node.key(true, EdgeSource::Cli, TRANSLATE, false, None).await;
        node.recording(TRANSLATE).await;
        node.press(DICTATE).await;
        node.release(DICTATE).await;
        let end = node.ended().await;
        node.check_end(TRANSLATE, &end, &format!("{activation:?}, from the command line"));
        node.dismiss().await;
        node.quiet(Duration::from_millis(150), "the press ended a take, so it starts none").await;
        assert_eq!(node.audio.starts(), 1, "{activation:?}");
    }
}

/// A key that is let go of while another key's take is recording is up all the same: a take that
/// starts from the command line afterwards has no key held, so the main key ends it.
#[tokio::test]
async fn regression_a_release_during_another_take_is_remembered() {
    let mut node = Start::default().existing(Activation::HoldOrToggle).await;
    node.press(TRANSLATE).await;
    node.recording(TRANSLATE).await;
    node.send(CoreCommand::DictationStop).await;
    node.ended().await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(TRANSLATE).await;
    // Held for longer than the threshold: the dictation ends with its key.
    tokio::time::sleep(Duration::from_millis(300)).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the dictation in between");
    node.key(true, EdgeSource::Cli, TRANSLATE, false, None).await;
    node.recording(TRANSLATE).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(TRANSLATE, &end, "no key holds it");
}

/// The other chords say nothing about a take they did not start; and while a key is held, the take
/// is that key's.
#[tokio::test]
async fn the_other_chords_leave_a_running_take_alone() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.decided(DICTATE).await;
    for other in [TRANSLATE, ASK, TakeKind::Edit] {
        node.press(other).await;
        node.release(other).await;
    }
    node.quiet(Duration::from_millis(200), "a dictation is running").await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(DICTATE, &end, "the dictation");
    node.dismiss().await;
    node.quiet(Duration::from_millis(150), "none of them was waiting").await;

    let mut node = Start::default().existing(Activation::Hold).await;
    node.press(TRANSLATE).await;
    node.recording(TRANSLATE).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    node.quiet(Duration::from_millis(200), "the translation's key is held").await;
    node.release(TRANSLATE).await;
    let end = node.ended().await;
    node.check_end(TRANSLATE, &end, "its own key ends it");
}

/// The key of the kind a take turned into ends that take, too.
#[tokio::test]
async fn the_key_of_what_the_take_became_ends_it() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    node.key(true, EdgeSource::Cli, DICTATE, false, None).await;
    node.recording(DICTATE).await;
    node.answered(CoreCommand::SwitchTakeKind(ASK)).await.unwrap();
    node.key(true, EdgeSource::Cli, ASK, false, None).await;
    let end = node.ended().await;
    node.check_end(ASK, &end, "voltip --ask-toggle");
    assert_eq!(node.audio.starts(), 1);
}

// ---------------- the switch in the interface (§39.4) ----------------

/// The interface switches a recording take whenever it wants, also long after the press and for a
/// take no key started; outside a recording it says why not. The main key goes on driving it.
#[tokio::test]
async fn the_interface_switches_a_recording_take() {
    let mut node = Start { injector: FakeInjector::paste().with_selection(SELECTION), ..Start::default() }.existing(Activation::Toggle).await;
    let refused = node.answered(CoreCommand::SwitchTakeKind(TRANSLATE)).await.unwrap_err();
    assert!(refused.contains("没有正在进行的录音") || refused.contains("录音"), "{refused}");
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.answered(CoreCommand::SwitchTakeKind(ASK)).await.unwrap();
    if !node.ui.dictation.has_selection {
        node.status(|s| s.has_selection).await;
    }
    assert_eq!(node.injector.copies(), [Vec::<Modifier>::new()], "no key is down");
    node.answered(CoreCommand::SwitchTakeKind(TRANSLATE)).await.unwrap();
    assert!(node.ui.dictation.kind == TRANSLATE && !node.ui.dictation.has_selection);
    for kind in [TakeKind::Edit, TakeKind::Home] {
        assert!(node.answered(CoreCommand::SwitchTakeKind(kind)).await.is_err(), "{kind:?}");
    }
    assert_eq!(node.ui.dictation.kind, TRANSLATE, "a refusal changes nothing");
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    let end = node.ended().await;
    node.check_end(TRANSLATE, &end, "switched twice");
    node.went_on("switched twice");
    assert_eq!(node.audio.starts(), 1);
}

/// With no AI service a translation and a question started by a key of their own end before the
/// microphone opens and say what is missing. A dictation that is recording goes on: the switch is
/// refused, from the interface and from the second key alike.
#[tokio::test]
async fn without_an_ai_service_the_take_says_what_is_missing() {
    let mut node = Start { llm: false, ..Start::default() }.existing(Activation::Toggle).await;
    for (kind, code) in [(TRANSLATE, FailureCode::TranslateUnavailable), (ASK, FailureCode::AskUnavailable)] {
        node.press(kind).await;
        let end = node.ended().await;
        assert!(matches!(&end.phase, DictationPhase::Failed { code: c, text: None, .. } if *c == code), "{end:?}");
        node.release(kind).await;
        assert_eq!(node.audio.starts(), 0, "{kind:?}: the microphone stays closed");
        node.dismiss().await;
    }
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    let why = node.answered(CoreCommand::SwitchTakeKind(TRANSLATE)).await.unwrap_err();
    assert!(why.contains("「润色与问答模型」"), "{why}");
    assert!(matches!(node.ui.dictation.phase, DictationPhase::Listening { .. }) && node.ui.dictation.kind == DICTATE);
    node.join(TRANSLATE).await;
    assert_eq!(node.refused().await, (SwitchRefusal::TranslateUnavailable, why), "the second key says the same");
    assert!(matches!(node.ui.dictation.phase, DictationPhase::Listening { .. }) && node.ui.dictation.kind == DICTATE);
    assert!(node.history.is_empty() && node.injector.injected().is_empty() && node.refiner.calls() == 0);
}

/// The second key pressed without an AI service used to end the recording as
/// `translate_unavailable` or `ask_unavailable`, and what had been said was gone. The switch is
/// refused with the reason, and the dictation goes on to its text: one device open, one session.
#[tokio::test]
async fn regression_a_second_key_without_an_ai_service_keeps_the_recording() {
    for mode in [Activation::Hold, Activation::Toggle, Activation::HoldOrToggle] {
        for (kind, names, code) in [(TRANSLATE, "翻译", SwitchRefusal::TranslateUnavailable), (ASK, "AI 助手", SwitchRefusal::AskUnavailable)] {
            let what = format!("{mode:?} {kind:?}");
            let mut node = Start { llm: false, ..Start::default() }.existing(mode).await;
            node.press(DICTATE).await;
            node.recording(DICTATE).await;
            node.join(kind).await;
            let (reason, why) = node.refused().await;
            assert_eq!(reason, code, "{what}");
            assert!(why.contains(names) && why.contains("「润色与问答模型」"), "{what}: {why}");
            // Long enough for a press of `hold_or_toggle` to count as held.
            tokio::time::sleep(Duration::from_millis(500)).await;
            node.release(DICTATE).await;
            if mode == Activation::Toggle {
                node.press(DICTATE).await;
                node.release(DICTATE).await;
            }
            let end = node.ended().await;
            assert!(matches!(&end.phase, DictationPhase::Done { text, refined: false, .. } if text == FAKE_TRANSCRIPT), "{what}: {end:?}");
            assert_eq!(end.kind, DICTATE, "{what}");
            node.went_on(&what);
            assert_eq!((node.audio.starts(), node.injector.injected().len()), (1, 1), "{what}");
        }
    }
}

/// The same for a press that waits for the last take: refused, it starts the dictation it was
/// pressed for, instead of a take that ends before the microphone opens.
#[tokio::test]
async fn regression_a_second_key_without_an_ai_service_leaves_the_waiting_start_a_dictation() {
    let transcriber = FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_secs(2));
    let mut node = Start { llm: false, transcriber, ..Start::default() }.existing(Activation::Toggle).await;
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    node.status(|s| matches!(s.phase, DictationPhase::Processing { .. })).await;
    node.press(DICTATE).await;
    node.join(ASK).await;
    let (reason, why) = node.refused().await;
    assert_eq!(reason, SwitchRefusal::AskUnavailable);
    assert!(why.contains("AI 助手") && why.contains("「润色与问答模型」"), "{why}");
    node.release(DICTATE).await;
    let end = node.ended().await;
    assert!(matches!(end.phase, DictationPhase::Done { .. }), "{end:?}");
    let next = node.status(|s| s.session > end.session).await;
    assert!(next.kind == DICTATE && matches!(next.phase, DictationPhase::Listening { .. }), "{next:?}");
}

/// The switch in the interface answers no one: the reason of a refusal arrives as one event with
/// its code, and no second event says it again.
#[tokio::test]
async fn a_refused_switch_is_told_once_with_its_code() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    node.send(CoreCommand::SwitchTakeKind(TRANSLATE)).await;
    assert_eq!(node.refused().await, (SwitchRefusal::NotListening, SwitchRefusal::NotListening.text().to_owned()));
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.send(CoreCommand::SwitchTakeKind(TakeKind::Edit)).await;
    let mut told = Vec::new();
    node.send(CoreCommand::RefreshDevices).await;
    node.wait(|e| {
        match e {
            CoreEvent::SwitchRefused { reason, .. } => told.push(Ok(*reason)),
            CoreEvent::Error(message) => told.push(Err(message.clone())),
            _ => {}
        }
        matches!(e, CoreEvent::Devices(_)).then_some(())
    })
    .await;
    assert_eq!(told, [Ok(SwitchRefusal::OtherKind)]);
    assert_eq!(node.ui.dictation.kind, DICTATE);
}

// ---------------- what is kept (§39.2, §39.3) ----------------

/// The entries of a translation and of a question.
#[tokio::test]
async fn the_history_keeps_what_each_take_was() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    for kind in [TRANSLATE, ASK] {
        node.press(kind).await;
        node.recording(kind).await;
        node.release(kind).await;
        node.press(kind).await;
        node.release(kind).await;
        node.ended().await;
        node.entry(kind).await;
        node.dismiss().await;
    }
    let translated = node.entry(TRANSLATE).await;
    assert_eq!((translated.raw_text.as_str(), translated.text.as_str(), translated.output_language.as_deref()), (FAKE_TRANSCRIPT, WRITTEN, Some("en")));
    let asked = node.entry(ASK).await;
    assert_eq!((asked.raw_text.as_str(), asked.text.as_str(), asked.outcome.clone()), (FAKE_TRANSCRIPT, WRITTEN, Outcome::Answered));
}

/// The list of target languages is checked and saved with the current one, and the target chosen
/// while a translation records is that translation's and the next one's.
#[tokio::test]
async fn the_target_language_is_checked_saved_and_applies_to_the_recording_take() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    assert_eq!((node.ui.settings.translate_targets.clone(), node.ui.settings.translate_target.as_str()), (vec!["en".to_owned(), "zh".to_owned()], "en"));
    let set = |targets: &[&str], current: &str| CoreCommand::SetTranslateTargets {
        targets: targets.iter().map(|t| (*t).to_owned()).collect(),
        current: current.to_owned(),
    };
    for (targets, current) in [(vec![], "en"), (vec!["en"], "ja"), (vec!["en", "source"], "en"), (vec!["en", "英语"], "en")] {
        assert!(node.answered(set(&targets, current)).await.is_err(), "{targets:?}");
    }
    assert!(node.answered(CoreCommand::SetTranslateTarget("ja".into())).await.is_err(), "not in the list");
    assert_eq!(node.ui.settings.translate_target, "en");
    node.answered(set(&["ja", "en", "fr"], "ja")).await.unwrap();
    node.press(TRANSLATE).await;
    node.recording(TRANSLATE).await;
    node.release(TRANSLATE).await;
    node.answered(CoreCommand::SetTranslateTarget("fr".into())).await.unwrap();
    node.press(TRANSLATE).await;
    node.release(TRANSLATE).await;
    node.ended().await;
    assert_eq!(node.refiner.hints()[0].output_language.as_deref(), Some("fr"));
    let saved = SettingsStore::new(node._dir.as_ref().unwrap().path()).load().unwrap();
    assert_eq!((saved.translate_targets, saved.translate_target.as_str()), (vec!["ja".to_owned(), "en".to_owned(), "fr".to_owned()], "fr"));
}

// ---------------- the keys (§39.4, §39.5) ----------------

/// A chord, a second key and the lone key are each refused for a second purpose, from both sides,
/// and nothing of a refused set is kept.
#[tokio::test]
async fn no_two_functions_share_a_key() {
    let mut node = Start::default().existing(Activation::Toggle).await;
    let before = node.ui.settings.clone();
    let keys = |translate: Option<&str>, ask: Option<&str>| {
        CoreCommand::SetModeKeys(ModeKeys {
            translate_combo: Some(SoloCombo::LeftShift),
            ask_combo: Some(SoloCombo::Slash),
            translate_hotkey: translate.map(str::to_owned),
            ask_hotkey: ask.map(str::to_owned),
            ..ModeKeys::default()
        })
    };
    let refused = node.answered(keys(Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+E"))).await.unwrap_err();
    assert!(refused.contains("ask_hotkey") && refused.contains("语音编辑"), "{refused}");
    assert_eq!(node.ui.settings, before, "the translation's keys of the refused set are not kept either");
    node.answered(keys(Some("alt+ctrl+y"), Some("Ctrl+Alt+Q"))).await.unwrap();
    assert_eq!((node.ui.settings.translate_combo, node.ui.settings.translate_hotkey.as_deref()), (Some(SoloCombo::LeftShift), Some("Ctrl+Alt+Y")));
    for taken in [
        CoreCommand::SetHotkey("Ctrl+Alt+Y".into()),
        CoreCommand::SetEditHotkey(Some("Ctrl+Alt+Q".into())),
        CoreCommand::SetHomeHotkey(Some("Ctrl+Alt+Y".into())),
        CoreCommand::SetCopyLastHotkey(Some("Ctrl+Alt+Q".into())),
        CoreCommand::SetLearnHotkey(Some("Ctrl+Alt+Y".into())),
    ] {
        let refused = node.answered(taken.clone()).await.unwrap_err();
        assert!(refused.contains("翻译") || refused.contains("AI 助手"), "{taken:?}: {refused}");
    }
    let mut keys = ModeKeys::of(&node.ui.settings);
    keys.ask_combo = Some(SoloCombo::RightCtrl);
    node.answered(CoreCommand::SetModeKeys(keys)).await.unwrap();
    let refused = node.answered(CoreCommand::SetSoloKey(Some(SoloKey::RightCtrl))).await.unwrap_err();
    assert!(refused.contains("solo_key") && refused.contains("AI 助手"), "{refused}");
    assert_eq!(node.ui.settings.solo_key, Some(SoloKey::RightAlt));
}

/// The settings of a new install on `host`, whose interface language is `language`.
async fn new_install(host: Option<HostKeys>, language: Option<Language>) -> (Settings, bool) {
    let dir = tempfile::tempdir().unwrap();
    let node = Start { host, language, ..Start::default() }.over(dir.path()).await;
    assert_eq!(SettingsStore::new(dir.path()).load().unwrap(), node.ui.settings, "saved at once, or nothing differs from the defaults");
    (node.ui.settings.clone(), node.ui.recommended_keys)
}

/// A new install starts with the keys recommended for its computer; everything else is the default,
/// the chord of the dictation among it. The voice edit has no key of its own: the assistant changes a
/// selection as well. Without word of the computer (a phone) no key is chosen.
#[tokio::test]
async fn a_new_install_starts_with_the_keys_for_its_computer() {
    let chords = chords(Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q"), Some("Ctrl+Alt+U"));
    let x11 = HostKeys { host: KeyHost::X11, solo_combos: false, altgr: false };
    let table = [
        (WINDOWS, Some(SoloKey::RightAlt), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)),
        (HostKeys { altgr: true, ..WINDOWS }, Some(SoloKey::RightCtrl), combos(SoloCombo::RightShift, SoloCombo::Space, SoloCombo::LeftShift)),
        (HostKeys { host: KeyHost::Macos, ..WINDOWS }, Some(SoloKey::RightAlt), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)),
        (x11, Some(SoloKey::RightAlt), chords.clone()),
        (HostKeys { altgr: true, ..x11 }, Some(SoloKey::RightCtrl), chords),
        (HostKeys { host: KeyHost::Wayland, ..x11 }, None, ModeKeys::default()),
    ];
    for (host, solo_key, modes) in table {
        let (settings, recommended) = new_install(Some(host), None).await;
        assert_eq!((settings.activation, settings.solo_key, ModeKeys::of(&settings)), (Activation::Toggle, solo_key, modes), "{host:?}");
        assert!(recommended, "{host:?}");
        assert_eq!((settings.hotkey.as_str(), settings.edit_hotkey.as_deref()), ("Ctrl+Alt+Space", None), "{host:?}: the assistant edits too");
        assert!(!settings.keys_notice, "{host:?}: no key it did not have at the first start");
        let edit_hotkey = Settings::default().edit_hotkey;
        let rest = Settings { activation: Settings::default().activation, solo_key: None, edit_hotkey, ..settings.clone() };
        assert_eq!(settings.mode_keys_given, ModeKeys::of(&settings) != ModeKeys::default(), "{host:?}");
        let rest = Settings {
            translate_combo: None,
            ask_combo: None,
            translate_selection_combo: None,
            translate_hotkey: None,
            ask_hotkey: None,
            translate_selection_hotkey: None,
            mode_keys_given: false,
            ..rest
        };
        let engines = settings.engines.clone();
        assert_eq!(rest, Settings { engines, ..Settings::default() }, "{host:?}: nothing else");
    }
    let (settings, recommended) = new_install(None, None).await;
    assert_eq!((settings.activation, settings.solo_key, ModeKeys::of(&settings)), (Settings::default().activation, None, ModeKeys::default()));
    assert!(recommended, "nothing is recommended, so nothing differs");
}

/// A new install with an English interface translates into Chinese first; with any other language,
/// or none known, into English.
#[tokio::test]
async fn a_new_install_translates_into_the_other_language() {
    for (language, targets, current) in [
        (Some(Language::En), ["zh", "en"], "zh"),
        (Some(Language::ZhCn), ["en", "zh"], "en"),
        (Some(Language::ZhTw), ["en", "zh"], "en"),
        (None, ["en", "zh"], "en"),
    ] {
        let (settings, _) = new_install(Some(WINDOWS), language).await;
        assert_eq!((settings.translate_targets, settings.translate_target.as_str()), (targets.map(str::to_owned).to_vec(), current), "{language:?}");
    }
}

/// Someone who dictated without ever changing a setting and then cleared the history has neither a
/// settings file nor an entry. The usage record every recognition writes is what tells them from a
/// new install, one that could not be read and was set aside too: the keys and the target languages
/// stay what they were, and the lone key and its second keys are added and pressed once to start and
/// once to end, as in every install from before them (docs/dictation.md §39.5). Where the shell reports no keyboard nothing is
/// written for them.
#[tokio::test]
async fn regression_a_cleared_history_keeps_the_keys_and_the_target_languages() {
    for record in [LEDGER_FILE_NAME.to_owned(), format!("{LEDGER_FILE_NAME}.corrupt-1")] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(&record), r#"{"days":{}}"#).unwrap();
        let before = with_the_earlier_look(Settings::default());
        for start in ["the first start", "the next one"] {
            let node = Start { language: Some(Language::En), host: None, ..Start::default() }.over(dir.path()).await;
            assert_eq!(node.ui.settings, before, "{record}, {start}, no keyboard");
            node.stop().await;
            assert!(!dir.path().join(SETTINGS_FILE_NAME).exists(), "{record}, {start}");
        }
        let pressed = Settings { activation: Activation::Toggle, ..before };
        let kept = given(&with_solo(&pressed, SoloKey::RightAlt), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period));
        for start in ["the first start", "the next one"] {
            let node = Start { language: Some(Language::En), ..Start::default() }.over(dir.path()).await;
            assert_eq!(node.ui.settings, kept, "{record}, {start}");
            assert!(node.ui.recommended_keys, "{record}, {start}");
            node.stop().await;
        }
    }
}

/// `settings` with the look every install had until its user chose another, from before 明亮 was a new
/// install's.
fn with_the_earlier_look(settings: Settings) -> Settings {
    Settings { theme: ThemeId::Glass, system_theme_pair: SystemThemePair::Glass, ..settings }
}

/// The app writes its settings when the user changes one, so whoever never did has no file that
/// names a theme. An update turned their 澄空 into 明亮 and, on a computer, saved it. What they had in
/// the app says that it is no new install: they keep the look they know, also once a setting is saved.
#[tokio::test]
async fn regression_someone_who_never_changed_a_setting_keeps_the_look_they_know() {
    for host in [Some(WINDOWS), Some(WAYLAND), None] {
        let dir = tempfile::tempdir().unwrap();
        HistoryStore::open(dir.path()).push(history_entry("以前的听写"), 100).unwrap();
        let start = || Start { host, ..Start::default() };
        let look = |settings: &Settings| (settings.theme, settings.follow_system_theme, settings.system_theme_pair);
        let glass = (ThemeId::Glass, false, SystemThemePair::Glass);
        for run in ["the first start", "the next one"] {
            let node = start().over(dir.path()).await;
            assert_eq!(look(&node.ui.settings), glass, "{host:?}, {run}");
            node.stop().await;
        }
        let mut node = start().over(dir.path()).await;
        node.answered(CoreCommand::SetCopyLastHotkey(Some("Ctrl+Alt+C".into()))).await.unwrap();
        node.stop().await;
        assert_eq!(look(&saved(dir.path())), glass, "{host:?}: with the setting they changed");
    }
}

/// A new install keeps 明亮 once it has takes, on a phone as well, where nothing else is written at
/// the first start.
#[tokio::test]
async fn a_new_install_keeps_its_look_once_it_was_used() {
    for host in [Some(WINDOWS), None] {
        let dir = tempfile::tempdir().unwrap();
        for run in ["the first start", "with takes"] {
            let node = Start { host, ..Start::default() }.over(dir.path()).await;
            assert_eq!((node.ui.settings.theme, node.ui.settings.system_theme_pair), (ThemeId::Light, SystemThemePair::Light), "{host:?}, {run}");
            node.stop().await;
            HistoryStore::open(dir.path()).push(history_entry("第一次听写"), 100).unwrap();
        }
    }
}

/// Someone who used the app before keeps every key and language, and a way of driving a take they chose,
/// whatever is recommended; the lone key and its second keys come on top. Asking for the recommended keys
/// changes the keys alone, and the interface is told both ways.
#[tokio::test]
async fn an_existing_install_keeps_its_keys_until_it_asks_for_the_recommended_ones() {
    let dir = tempfile::tempdir().unwrap();
    // A settings file from before any of these settings existed.
    let old = Settings { hotkey: "Ctrl+Shift+D".into(), solo_key: None, translate_combo: None, ask_combo: None, ..existing(Activation::HoldOrToggle) };
    let mut file = serde_json::to_value(&old).unwrap();
    file.as_object_mut().unwrap().retain(|key, _| !key.starts_with("translate_"));
    std::fs::write(dir.path().join(SETTINGS_FILE_NAME), file.to_string()).unwrap();
    let mut node = Start { language: Some(Language::En), ..Start::default() }.over(dir.path()).await;
    let before = node.ui.settings.clone();
    let with_keys = given(&with_solo(&old, SoloKey::RightAlt), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period));
    assert_eq!(before, with_keys, "every other key as it was, and English first whatever the interface speaks");
    assert!(!node.ui.recommended_keys);

    node.answered(CoreCommand::ApplyRecommendedKeys).await.unwrap();
    let after = node.ui.settings.clone();
    assert!(node.ui.recommended_keys);
    assert_eq!((after.activation, after.solo_key), (Activation::Toggle, Some(SoloKey::RightAlt)));
    assert_eq!(ModeKeys::of(&after), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period));
    assert_eq!(Settings { activation: before.activation, ..after }, before, "nothing but how a key drives a take was left to change");
    // The mode is in force at once: a press toggles.
    node.press(DICTATE).await;
    node.recording(DICTATE).await;
    node.release(DICTATE).await;
    node.decided(DICTATE).await;
    node.quiet(Duration::from_millis(150), "toggle").await;
    node.press(DICTATE).await;
    node.release(DICTATE).await;
    node.ended().await;

    node.answered(CoreCommand::SetSoloKey(None)).await.unwrap();
    assert!(!node.ui.recommended_keys, "a key of the user's own choice");

    let mut node = Start { host: None, ..Start::default() }.existing(Activation::Hold).await;
    assert!(node.answered(CoreCommand::ApplyRecommendedKeys).await.is_err(), "no computer to recommend keys for");
}

// ---------------- the keys of an install from before these takes (§39.5) ----------------

const X11: HostKeys = HostKeys { host: KeyHost::X11, solo_combos: false, altgr: false };
const WAYLAND: HostKeys = HostKeys { host: KeyHost::Wayland, ..X11 };

fn combos(translate: SoloCombo, ask: SoloCombo, selection: SoloCombo) -> ModeKeys {
    ModeKeys { translate_combo: Some(translate), ask_combo: Some(ask), translate_selection_combo: Some(selection), ..ModeKeys::default() }
}

fn chords(translate: Option<&str>, ask: Option<&str>, selection: Option<&str>) -> ModeKeys {
    let [translate_hotkey, ask_hotkey, translate_selection_hotkey] = [translate, ask, selection].map(|chord| chord.map(str::to_owned));
    ModeKeys { translate_hotkey, ask_hotkey, translate_selection_hotkey, ..ModeKeys::default() }
}

/// The settings of someone who used the app before it could translate and answer, with `solo_key`
/// as the main key and keys of their own for the other functions.
fn before_these_takes(solo_key: Option<SoloKey>) -> Settings {
    let old = existing(Activation::HoldOrToggle);
    Settings { solo_key, translate_combo: None, ask_combo: None, learn_hotkey: Some("Ctrl+Alt+L".into()), edit_hotkey: Some("Ctrl+Alt+M".into()), ..old }
}

fn save(dir: &Path, settings: &Settings) {
    SettingsStore::new(dir).save(settings).unwrap();
}

fn saved(dir: &Path) -> Settings {
    SettingsStore::new(dir).load().unwrap()
}

/// `settings` with `keys` for the translation and the assistant, noted as given, and the notice of it
/// waiting on the home page.
fn given(settings: &Settings, keys: ModeKeys) -> Settings {
    let ModeKeys { translate_combo, ask_combo, translate_selection_combo, translate_hotkey, ask_hotkey, translate_selection_hotkey } = keys;
    Settings {
        translate_combo,
        ask_combo,
        translate_selection_combo,
        translate_hotkey,
        ask_hotkey,
        translate_selection_hotkey,
        mode_keys_given: true,
        keys_notice: true,
        ..settings.clone()
    }
}

/// `settings` with `key` as the lone key.
fn with_solo(settings: &Settings, key: SoloKey) -> Settings {
    Settings { solo_key: Some(key), ..settings.clone() }
}

/// One start of the app on `host` over `dir`: the settings it runs with, which are the saved ones.
async fn started(host: impl Into<Option<HostKeys>>, dir: &Path) -> Settings {
    let node = Start { host: host.into(), ..Start::default() }.over(dir).await;
    let settings = node.ui.settings.clone();
    node.stop().await;
    assert_eq!(saved(dir), settings, "what the app runs with is saved");
    settings
}

/// The user takes the lone key and every key of the translation and the assistant away, on `host`.
async fn cleared(host: HostKeys, dir: &Path) -> Settings {
    let mut node = Start { host: Some(host), ..Start::default() }.over(dir).await;
    node.answered(CoreCommand::SetModeKeys(ModeKeys::default())).await.unwrap();
    node.answered(CoreCommand::SetSoloKey(None)).await.unwrap();
    let settings = node.ui.settings.clone();
    node.stop().await;
    assert_eq!((settings.solo_key, ModeKeys::of(&settings)), (None, ModeKeys::default()));
    settings
}

/// After an update the home page said 「未设置按键」 under 翻译 and the question: the settings file,
/// written before there were such takes, has no key for them, and only a new install was given any.
/// Someone without a lone key got chords of three keys, unlike everyone who installed the app since.
/// The first start gives each of them the lone key recommended for the computer, unless they have one,
/// and the second keys that join it; it saves them at once and changes nothing else. No later start
/// touches them, cleared ones included.
#[tokio::test]
async fn regression_an_update_gives_the_lone_key_and_its_second_keys_once() {
    use SoloCombo::{LeftShift, Period, RightCtrl, RightShift, Slash, Space};
    let macos = HostKeys { host: KeyHost::Macos, ..WINDOWS };
    let both = || chords(Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q"), Some("Ctrl+Alt+U"));
    let table = [
        // The key a user has stays the main key. `/` next to Ctrl or Shift means something in most
        // applications, so those two have the space bar for the assistant.
        (WINDOWS, Some(SoloKey::RightCtrl), SoloKey::RightCtrl, combos(RightShift, Space, LeftShift)),
        (WINDOWS, Some(SoloKey::MouseBack), SoloKey::MouseBack, combos(RightShift, Slash, Period)),
        (macos, Some(SoloKey::Fn), SoloKey::Fn, combos(RightShift, Slash, Period)),
        // A key cannot join itself.
        (WINDOWS, Some(SoloKey::RightShift), SoloKey::RightShift, combos(LeftShift, Space, RightCtrl)),
        // Whoever has none gets the one a new install starts with.
        (WINDOWS, None, SoloKey::RightAlt, combos(RightShift, Slash, Period)),
        (HostKeys { altgr: true, ..WINDOWS }, None, SoloKey::RightCtrl, combos(RightShift, Space, LeftShift)),
        (macos, None, SoloKey::RightAlt, combos(RightShift, Slash, Period)),
        // No second key can join the lone key here.
        (X11, Some(SoloKey::RightAlt), SoloKey::RightAlt, both()),
        (X11, None, SoloKey::RightAlt, both()),
        (HostKeys { altgr: true, ..X11 }, None, SoloKey::RightCtrl, both()),
    ];
    for (host, had, solo_key, keys) in table {
        let what = format!("{host:?} with {had:?}");
        let dir = tempfile::tempdir().unwrap();
        let old = before_these_takes(had);
        save(dir.path(), &old);
        for start in ["the first start", "the next one"] {
            let settings = started(host, dir.path()).await;
            assert_eq!((settings.solo_key, ModeKeys::of(&settings)), (Some(solo_key), keys.clone()), "{what}, {start}");
            assert_eq!(settings, given(&with_solo(&old, solo_key), keys.clone()), "{what}, {start}: nothing but these keys");
        }
        let without = cleared(host, dir.path()).await;
        assert_eq!(started(host, dir.path()).await, without, "{what}: keys the user took away stay away");
    }
}

/// The home page went on saying 「按住 右 Alt 说话」 after an update: holding was the default of the
/// earlier versions, so it is what nearly every settings file says. With the keys of a new install
/// comes its way of driving a take, one press to start and one to end. Whoever chose 「按住或按一下」
/// can press already and keeps it, and holding chosen after the update stays. No chord changes.
#[tokio::test]
async fn regression_an_update_starts_and_ends_a_take_with_a_press() {
    for (before, after) in
        [(Activation::Hold, Activation::Toggle), (Activation::HoldOrToggle, Activation::HoldOrToggle), (Activation::Toggle, Activation::Toggle)]
    {
        for solo_key in [None, Some(SoloKey::RightAlt)] {
            let what = format!("{before:?} with {solo_key:?}");
            let dir = tempfile::tempdir().unwrap();
            let old = Settings { solo_key, translate_combo: None, ask_combo: None, ..existing(before) };
            save(dir.path(), &old);
            let settings = started(WINDOWS, dir.path()).await;
            assert_eq!(settings.activation, after, "{what}");
            assert_eq!((settings.hotkey.as_str(), settings.edit_hotkey.as_deref()), (old.hotkey.as_str(), old.edit_hotkey.as_deref()), "{what}");
            assert_eq!(settings.solo_key, Some(SoloKey::RightAlt), "{what}");
            let chosen = Settings { activation: Activation::Hold, ..settings };
            save(dir.path(), &chosen);
            assert_eq!(started(WINDOWS, dir.path()).await, chosen, "{what}: holding the key again is the user's choice");
        }
    }
    // Where no key can be given, a take is not driven by one: a phone, a Wayland session.
    for host in [None, Some(WAYLAND)] {
        let dir = tempfile::tempdir().unwrap();
        let old = Settings { solo_key: None, translate_combo: None, ask_combo: None, ..existing(Activation::Hold) };
        save(dir.path(), &old);
        assert_eq!(started(host, dir.path()).await, old, "{host:?}");
    }
}

/// The home page tells whoever was given keys which ones they are, until they close it: a key that
/// starts to record where it did nothing the day before needs a word. Closing it is remembered, and
/// so is an answer given before: nobody without new keys has anything to close.
#[tokio::test]
async fn the_notice_of_new_keys_stays_until_it_is_closed() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), &before_these_takes(None));
    let mut node = Start::default().over(dir.path()).await;
    assert!(node.ui.settings.keys_notice);
    node.answered(CoreCommand::KeysNoticeDismiss).await.unwrap();
    assert!(!node.ui.settings.keys_notice);
    let closed = node.ui.settings.clone();
    node.answered(CoreCommand::KeysNoticeDismiss).await.unwrap();
    node.stop().await;
    assert_eq!(started(WINDOWS, dir.path()).await, closed, "closed for good");
}

/// Where no key could be used — a phone or the speech service, a Wayland session — nothing is
/// written, and nothing noted either: a later start under other circumstances still gives the keys.
#[tokio::test]
async fn keys_that_could_not_be_used_wait_for_a_start_where_they_can() {
    let both = chords(Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q"), Some("Ctrl+Alt+U"));
    for (host, had, later, keys) in [
        (None, Some(SoloKey::RightAlt), WINDOWS, combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)),
        (None, None, WINDOWS, combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)),
        (Some(WAYLAND), None, X11, both.clone()),
        (Some(WAYLAND), Some(SoloKey::RightAlt), X11, both),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let old = before_these_takes(had);
        save(dir.path(), &old);
        let file = std::fs::read(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert_eq!(started(host, dir.path()).await, old, "{host:?}");
        assert_eq!(std::fs::read(dir.path().join(SETTINGS_FILE_NAME)).unwrap(), file, "{host:?}: nothing is written");
        assert_eq!(started(later, dir.path()).await, given(&with_solo(&old, SoloKey::RightAlt), keys), "{host:?}, then {later:?}");
    }
}

/// A key the user chose for one of these takes, whichever it is, says that they know about
/// them: nothing is added, and nothing comes back once they clear it.
#[tokio::test]
async fn a_key_of_the_users_own_is_left_alone() {
    let own = [
        ModeKeys { translate_combo: Some(SoloCombo::Comma), ..ModeKeys::default() },
        ModeKeys { ask_combo: Some(SoloCombo::Slash), ..ModeKeys::default() },
        ModeKeys { translate_selection_combo: Some(SoloCombo::Period), ..ModeKeys::default() },
        chords(Some("Ctrl+Alt+T"), None, None),
        chords(None, Some("Ctrl+Alt+A"), None),
        chords(None, None, Some("Ctrl+Alt+S")),
    ];
    for keys in own {
        let dir = tempfile::tempdir().unwrap();
        let theirs = Settings { mode_keys_given: false, keys_notice: false, ..given(&before_these_takes(Some(SoloKey::RightAlt)), keys) };
        save(dir.path(), &theirs);
        assert_eq!(started(WINDOWS, dir.path()).await, theirs);
        let without = cleared(WINDOWS, dir.path()).await;
        assert_eq!(started(WINDOWS, dir.path()).await, without, "{theirs:?}");
    }
}

/// Where these takes have chords (X11), one that another function of the app has stays that function's;
/// the other takes get their own. The one left out is not made up for later, and
/// the lone key is given whatever is taken.
#[tokio::test]
async fn a_chord_another_function_has_is_left_out() {
    let dir = tempfile::tempdir().unwrap();
    let old = Settings { edit_hotkey: Some("Ctrl+Alt+Y".into()), ..before_these_takes(None) };
    save(dir.path(), &old);
    let settings = started(X11, dir.path()).await;
    assert_eq!(settings, given(&with_solo(&old, SoloKey::RightAlt), chords(None, Some("Ctrl+Alt+Q"), Some("Ctrl+Alt+U"))));
    let freed = Settings { edit_hotkey: None, ..settings };
    save(dir.path(), &freed);
    assert_eq!(started(X11, dir.path()).await, freed);

    let old = Settings { hotkey: "Ctrl+Alt+Q".into(), ..before_these_takes(None) };
    save(dir.path(), &old);
    assert_eq!(started(X11, dir.path()).await, given(&with_solo(&old, SoloKey::RightAlt), chords(Some("Ctrl+Alt+Y"), None, Some("Ctrl+Alt+U"))));

    let taken = (Some("Ctrl+Alt+Y".into()), Some("Ctrl+Alt+U".into()));
    let old = Settings { hotkey: "Ctrl+Alt+Q".into(), home_hotkey: taken.0, learn_hotkey: taken.1, ..before_these_takes(None) };
    save(dir.path(), &old);
    assert_eq!(started(X11, dir.path()).await, given(&with_solo(&old, SoloKey::RightAlt), ModeKeys::default()));

    // With a lone key of their own there is nothing left to give, and nothing to tell.
    let old = Settings { solo_key: Some(SoloKey::RightCtrl), ..old };
    save(dir.path(), &old);
    assert_eq!(started(X11, dir.path()).await, old);

    // Unless they still hold the key: from now on one press starts and one ends, which is news.
    let old = Settings { activation: Activation::Hold, ..old };
    save(dir.path(), &old);
    assert_eq!(started(X11, dir.path()).await, given(&Settings { activation: Activation::Toggle, ..old }, ModeKeys::default()));
}

/// A new install was given its keys, and so was whoever asked for the recommended ones: cleared,
/// they do not come back at the next start. A new install in a Wayland session has none, and gets
/// them in the first session that has a keyboard for them.
#[tokio::test]
async fn cleared_keys_of_a_new_install_do_not_come_back() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(ModeKeys::of(&started(WINDOWS, dir.path()).await), combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period));
    let without = cleared(WINDOWS, dir.path()).await;
    assert_eq!(started(WINDOWS, dir.path()).await, without);

    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), &before_these_takes(Some(SoloKey::RightAlt)));
    let mut node = Start { host: Some(WINDOWS), ..Start::default() }.over(dir.path()).await;
    node.answered(CoreCommand::ApplyRecommendedKeys).await.unwrap();
    node.stop().await;
    let without = cleared(WINDOWS, dir.path()).await;
    assert_eq!(started(WINDOWS, dir.path()).await, without);

    let dir = tempfile::tempdir().unwrap();
    let fresh = started(WAYLAND, dir.path()).await;
    assert_eq!((ModeKeys::of(&fresh), fresh.mode_keys_given), (ModeKeys::default(), false));
    let mut node = Start { host: Some(WAYLAND), ..Start::default() }.over(dir.path()).await;
    node.answered(CoreCommand::ApplyRecommendedKeys).await.unwrap();
    node.stop().await;
    let settings = started(X11, dir.path()).await;
    assert_eq!(settings, given(&with_solo(&fresh, SoloKey::RightAlt), chords(Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q"), Some("Ctrl+Alt+U"))));
}

/// The settings file cannot be written at that start: the app starts all the same and has the keys
/// for this run, the file is as it was, and the next start saves them.
#[tokio::test]
async fn keys_that_could_not_be_saved_do_not_stop_the_start() {
    let dir = tempfile::tempdir().unwrap();
    let old = before_these_takes(Some(SoloKey::RightAlt));
    save(dir.path(), &old);
    // A directory where the file is written before it takes the settings' name.
    let blocker = dir.path().join(format!("{SETTINGS_FILE_NAME}.tmp"));
    std::fs::create_dir(&blocker).unwrap();
    let node = Start::default().over(dir.path()).await;
    let with_keys = given(&old, combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period));
    assert_eq!((&node.ui.settings, saved(dir.path())), (&with_keys, old));
    node.stop().await;
    std::fs::remove_dir(&blocker).unwrap();
    assert_eq!(started(WINDOWS, dir.path()).await, with_keys);
}

/// A settings file put back from a copy is read like any other: one from before these takes gets
/// their keys again, whatever was in its place, and one whose user had cleared them stays without.
#[tokio::test]
async fn a_settings_file_put_back_follows_the_same_rule() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(SETTINGS_FILE_NAME);
    let old = before_these_takes(Some(SoloKey::RightAlt));
    save(dir.path(), &old);
    let copy = std::fs::read(&path).unwrap();
    started(WINDOWS, dir.path()).await;
    let without = cleared(WINDOWS, dir.path()).await;
    let copy_without = std::fs::read(&path).unwrap();
    std::fs::write(&path, copy).unwrap();
    assert_eq!(started(WINDOWS, dir.path()).await, given(&old, combos(SoloCombo::RightShift, SoloCombo::Slash, SoloCombo::Period)));
    std::fs::write(&path, copy_without).unwrap();
    assert_eq!(started(WINDOWS, dir.path()).await, without);
}

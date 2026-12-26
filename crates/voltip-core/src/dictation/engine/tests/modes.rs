//! Translations, questions and the take that turns from one kind into another while it records
//! (docs/dictation.md §39), on the fakes.

use super::*;
use crate::dictation::fakes::{FakeStreaming, NumberedAudio, SAMPLE_RATE_HZ};
use crate::dictation::ports::Transcript;
use crate::scenes::SceneOverrides;

const TRANSLATION: &str = "Hello, world.";
const ANSWER: &str = "三点整。";
const DICTATE: TakeKind = TakeKind::Dictation;
const TRANSLATE: TakeKind = TakeKind::Translate;
const ASK: TakeKind = TakeKind::Ask;

/// A recogniser that keeps every recording it was given.
#[derive(Default)]
struct WavKeeper(Mutex<Vec<Vec<u8>>>);

#[async_trait::async_trait]
impl Transcriber for WavKeeper {
    async fn transcribe(&self, wav: &[u8], _: Option<&str>, _: &[String]) -> Result<Transcript, DictationError> {
        self.0.lock().push(wav.to_vec());
        Ok(Transcript {
            text: FAKE_TRANSCRIPT.into(),
            latency_ms: FAKE_LATENCY_MS,
            model: None,
            backend_note: None,
            provider: None,
            fallback: None,
            glossary_sent: false,
        })
    }
}

/// An engine that hears a microphone which numbers its samples.
struct Numbered {
    rig: Rig,
    mic: NumberedAudio,
    heard: Arc<WavKeeper>,
}

fn numbered(refiner: FakeRefiner, injector: FakeInjector) -> Numbered {
    let (mic, heard, refiner, injector) = (NumberedAudio::default(), Arc::new(WavKeeper::default()), Arc::new(refiner), Arc::new(injector));
    let (levels_tx, levels) = broadcast::channel(64);
    let (audio, transcriber) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok("never")));
    let (recogniser, llm): (Arc<dyn Transcriber>, Arc<dyn Refiner>) = (heard.clone(), refiner.clone());
    let ports = DictationPorts {
        audio: Arc::new(mic.clone()),
        factory: Arc::new(move |_| (recogniser.clone(), Some(llm.clone()))),
        ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone())
    };
    let (engine, rx) = DictationEngine::new(ports, &resolved(true, None), levels_tx);
    Numbered { rig: Rig { engine, rx, audio, transcriber, refiner: Some(refiner), injector, levels }, mic, heard }
}

/// Every status among `effects`.
fn all_statuses(effects: &[Effect]) -> impl Iterator<Item = &DictationStatus> {
    effects.iter().filter_map(|e| if let Effect::Status(s) = e { Some(s.as_ref()) } else { None })
}

fn ai_rig(refiner: FakeRefiner, injector: FakeInjector) -> Rig {
    rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(refiner), injector, false)
}

impl Rig {
    fn llm(&self) -> &FakeRefiner {
        self.refiner.as_deref().expect("a rig with an LLM")
    }

    /// Start a take of `kind`, as the runtime does (a question copies the selection at the press),
    /// and fold until the microphone is open, the probe answered and the copy is back (they come in
    /// any order); every effect.
    async fn open(&mut self, kind: TakeKind) -> Vec<Effect> {
        let mut all = match kind {
            TakeKind::Translate => self.engine.start_translate().unwrap(),
            TakeKind::Ask => self.engine.start_ask(Vec::new()).unwrap(),
            TakeKind::TranslateSelection => self.engine.start_translate_selection(Vec::new()).unwrap(),
            _ => self.engine.start().unwrap(),
        };
        self.engine.capture_selection();
        self.until_open(&mut all).await;
        all
    }

    async fn until_open(&mut self, all: &mut Vec<Effect>) {
        while matches!(self.engine.status().phase, DictationPhase::Listening { .. })
            && !(self.mic_open() && self.engine.take.probe.is_none() && self.selection_back())
        {
            all.extend(self.next().await);
        }
    }

    /// Turn the take into one of `kind`, as the runtime does; every effect until the copy a
    /// question asks for is back.
    async fn turn(&mut self, kind: TakeKind) -> Vec<Effect> {
        let mut all = self.engine.retarget(kind, Vec::new()).unwrap();
        self.engine.capture_selection();
        while matches!(self.engine.status().phase, DictationPhase::Listening { .. }) && !self.selection_back() {
            all.extend(self.next().await);
        }
        all
    }

    /// Stop the take and fold to its end; every effect.
    async fn finish(&mut self) -> Vec<Effect> {
        let mut all = self.engine.stop().unwrap();
        if !phase(&all).is_terminal() {
            all.extend(self.run_to_terminal().await);
        }
        all
    }
}

// ---------------- one recording, another purpose (§39.4) ----------------

/// A take that turns into another kind while it records goes on with the capture it has: whatever
/// it turned into and back, before or after the device opened, the recogniser gets one recording
/// with every sample spoken since the press, in order. The device was opened once and closed once,
/// no capture was thrown away, the session is the same all along, and no status said `cancelled`.
#[tokio::test(start_paused = true)]
async fn a_take_that_turns_into_another_kind_keeps_every_sample_of_its_one_recording() {
    let paths: [&[TakeKind]; 8] = [
        &[TRANSLATE],
        &[ASK],
        &[TRANSLATE, ASK],
        &[ASK, TRANSLATE],
        &[TRANSLATE, DICTATE],
        &[ASK, DICTATE],
        &[ASK, DICTATE, ASK],
        &[TRANSLATE, TRANSLATE, ASK, DICTATE, TRANSLATE],
    ];
    for path in paths {
        for before_the_device_opens in [true, false] {
            let label = format!("{path:?}, before the device opens: {before_the_device_opens}");
            let mut n = numbered(FakeRefiner::ok(TRANSLATION), FakeInjector::paste());
            let mut all = n.rig.engine.start().unwrap();
            if !before_the_device_opens {
                n.rig.until_open(&mut all).await;
                n.mic.speak(700);
            }
            for (step, kind) in path.iter().enumerate() {
                all.extend(n.rig.turn(*kind).await);
                assert_eq!(n.rig.engine.status().kind, *kind, "{label}");
                if n.rig.mic_open() {
                    n.mic.speak(100 + 10 * step as u64);
                }
            }
            n.rig.until_open(&mut all).await;
            n.mic.speak(900);
            all.extend(n.rig.finish().await);

            let statuses: Vec<&DictationStatus> = all_statuses(&all).collect();
            assert!(statuses.iter().all(|s| s.session == 1), "{label}: one session: {statuses:?}");
            assert!(!statuses.iter().any(|s| matches!(s.phase, DictationPhase::Cancelled { .. } | DictationPhase::Idle)), "{label}: {statuses:?}");
            assert_eq!(n.mic.captures(), (1, 1, 0), "{label}: opened once, closed once, nothing thrown away");
            let heard = n.heard.0.lock().clone();
            assert_eq!(heard.len(), 1, "{label}: one recording is recognised");
            let (frames, _) = wav::pcm_data(&heard[0]).unwrap().as_chunks::<2>();
            let samples: Vec<i16> = frames.iter().map(|b| i16::from_le_bytes(*b)).collect();
            let spoken: Vec<i16> = (0..samples.len() as u64).map(NumberedAudio::sample).collect();
            assert!(samples.len() as u64 >= 900 * u64::from(SAMPLE_RATE_HZ) / 1000, "{label}: {} samples", samples.len());
            assert_eq!(samples, spoken, "{label}: every sample since the press, in order");

            let last = *path.last().unwrap();
            let entry = record(&all).unwrap();
            assert_eq!(entry.kind, last, "{label}: the entry is of the kind the take ended as");
            assert_eq!(entry.duration_ms, samples.len() as u64 * 1000 / u64::from(SAMPLE_RATE_HZ), "{label}");
            match last {
                TakeKind::Ask => assert!(matches!(phase(&all), DictationPhase::Replied { .. }), "{label}: {:?}", phase(&all)),
                _ => assert!(matches!(phase(&all), DictationPhase::Done { via: Via::Paste, .. }), "{label}: {:?}", phase(&all)),
            }
        }
    }
}

/// What the pill shows of a take survives the turn: when it began, that the device delivers, the
/// lock and the words recognised so far. The same kind again changes nothing and says nothing.
#[tokio::test(start_paused = true)]
async fn turning_a_take_keeps_its_clock_and_the_same_kind_again_says_nothing() {
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste());
    r.start_open().await;
    let before = r.engine.status().clone();
    let fx = r.engine.retarget(TRANSLATE, Vec::new()).unwrap();
    assert_eq!(fx.len(), 1, "one status: {fx:?}");
    assert_eq!(status_of(&fx), &DictationStatus { kind: TRANSLATE, ..before });
    assert!(r.engine.retarget(TRANSLATE, Vec::new()).unwrap().is_empty());
}

/// Outside `Listening` there is nothing to turn; a voice edit and a home command stay what they
/// are, and nothing turns into one.
#[tokio::test(start_paused = true)]
async fn only_a_recording_dictation_translation_or_question_turns() {
    let refused = |r: Result<Vec<Effect>, DictationError>| match r {
        Err(DictationError::Switch(why)) => why,
        other => panic!("{other:?}"),
    };
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection(SELECTION));
    assert_eq!(refused(r.engine.retarget(TRANSLATE, Vec::new())), SwitchRefusal::NotListening);
    r.start_open().await;
    for kind in [TakeKind::Edit, TakeKind::Home] {
        assert_eq!(refused(r.engine.retarget(kind, Vec::new())), SwitchRefusal::OtherKind);
    }
    assert_eq!(r.engine.status().kind, DICTATE);
    r.engine.stop().unwrap();
    assert_eq!(refused(r.engine.retarget(TRANSLATE, Vec::new())), SwitchRefusal::NotListening, "the recording is over");
    r.run_to_terminal().await;

    let mut r = ai_rig(FakeRefiner::ok(REWRITE), FakeInjector::paste().with_selection(SELECTION));
    r.start_edit_open(Vec::new()).await;
    assert_eq!(refused(r.engine.retarget(DICTATE, Vec::new())), SwitchRefusal::OtherKind);
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "the voice edit went on: {fx:?}");

    // A paired phone's take records elsewhere, for its own page.
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste());
    r.engine.start_from(r.audio.clone()).unwrap();
    assert_eq!(refused(r.engine.retarget(TRANSLATE, Vec::new())), SwitchRefusal::Phone);
}

/// Once 边说边输入 typed a sentence, that part of the take is in the application: the take stays a
/// dictation and ends as one. Before the first sentence it can still turn, and types nothing then.
#[tokio::test(start_paused = true)]
async fn a_take_that_typed_a_sentence_stays_a_dictation() {
    let live = |injector| {
        rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok(FAKE_TRANSCRIPT),
            Some(FakeRefiner::ok(TRANSLATION)),
            injector,
            Arc::new(FakeStreaming::script()),
            OutputMode::LiveInject,
        )
    };
    let mut r = live(FakeInjector::paste());
    r.start_open().await;
    r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
    for kind in [TRANSLATE, ASK] {
        assert_eq!(r.engine.retarget(kind, Vec::new()), Err(DictationError::Switch(SwitchRefusal::Typed)));
    }
    assert_eq!((r.engine.status().kind, r.engine.current_mode()), (DICTATE, OutputMode::LiveInject));
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::LiveInject, .. }), "{fx:?}");
    assert_eq!(r.injector.injected().concat(), "你好，世界。今天天气");

    // Nothing typed yet: the sentence being pasted counts as typed, one still spoken does not.
    let mut r = live(FakeInjector::paste());
    let mut all = r.engine.start().unwrap();
    all.extend(r.engine.retarget(TRANSLATE, Vec::new()).unwrap());
    r.until_open(&mut all).await;
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, .. }), "{:?}", phase(&fx));
    assert_eq!(r.injector.injected(), [TRANSLATION], "the translation of the whole take, and nothing before it");
}

/// The scene follows the kind: a translation runs with the scene its application matches, a
/// question with none, and a take that turns back into a dictation has its scene again.
#[tokio::test(start_paused = true)]
async fn the_scene_follows_what_the_take_turned_into() {
    let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
    let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok(TRANSLATION)), None, &resolved(true, None));
    let chat = scene_with("聊天", &["slack"], &[], SceneOverrides { prompt: Some("口语化".into()), ..Default::default() });
    r.engine.set_scenes(Arc::new(vec![chat.clone()]));
    r.start_probed().await;
    let scene = |r: &Rig| r.engine.status().context.as_ref().and_then(|c| c.scene.clone());
    assert_eq!(scene(&r), Some(chat.to_ref()));
    r.turn(ASK).await;
    assert_eq!(scene(&r), None, "a question runs with no scene");
    assert!(r.engine.status().context.is_some(), "the application in front is still known");
    r.turn(TRANSLATE).await;
    assert_eq!(scene(&r), Some(chat.to_ref()));
    let fx = r.finish().await;
    let entry = record(&fx).unwrap();
    assert_eq!((entry.kind, entry.scene.clone(), entry.app.clone()), (TRANSLATE, Some(chat.to_ref()), Some(app_ref("slack", "Slack"))));
    assert_eq!(r.llm().hints()[0].context.instruction.as_deref(), Some("口语化"));
}

/// The selection is copied only when the take turns into a question, and is forgotten when it
/// turns away from one: the dictation it became again sends none of it anywhere.
#[tokio::test(start_paused = true)]
async fn the_selection_is_copied_for_a_question_and_forgotten_after_it() {
    let mut r = ai_rig(FakeRefiner::ok(ANSWER), FakeInjector::paste().with_selection(SELECTION));
    r.open(DICTATE).await;
    r.turn(TRANSLATE).await;
    assert!(r.injector.copies().is_empty(), "nobody asked for it");
    let fx = r.turn(ASK).await;
    assert_eq!(r.injector.copies().len(), 1);
    assert!(status_of(&fx).has_selection, "the pill can say what the question is about");
    let fx = r.turn(DICTATE).await;
    assert!(!status_of(&fx).has_selection);
    assert!(r.engine.take.edit.is_none(), "forgotten");
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT));
    assert!(r.llm().asks().is_empty() && record(&fx).unwrap().edit.is_none());
}

/// A copy that comes back after the take turned away from the question is dropped, and does not
/// become the selection of the question the take turns into after that before its own copy.
#[tokio::test(start_paused = true)]
async fn a_copy_that_comes_back_after_the_turn_is_dropped() {
    let mut r = ai_rig(FakeRefiner::ok(ANSWER), FakeInjector::paste().with_selection(SELECTION).copy_gated());
    r.open(DICTATE).await;
    r.engine.retarget(ASK, Vec::new()).unwrap();
    r.engine.capture_selection();
    wait_until(|| r.injector.copies_waiting() == 1).await;
    r.engine.retarget(DICTATE, Vec::new()).unwrap();
    r.injector.release_copies(1);
    let fx = r.next().await;
    assert!(all_statuses(&fx).all(|s| !s.has_selection), "{fx:?}");
    assert!(r.engine.take.edit.is_none());
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT), "{fx:?}");
}

/// Without an AI service a take cannot turn into a translation or a question; it goes on as it was.
#[tokio::test(start_paused = true)]
async fn without_an_ai_service_the_take_goes_on_as_it_was() {
    let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), false);
    r.start_open().await;
    assert_eq!(r.engine.retarget(TRANSLATE, Vec::new()), Err(DictationError::TranslateUnavailable(TRANSLATE_NEEDS_AI.into())));
    assert_eq!(r.engine.retarget(ASK, Vec::new()), Err(DictationError::AskUnavailable(ASK_NEEDS_AI.into())));
    assert_eq!(r.engine.status().kind, DICTATE);
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT));
}

// ---------------- translation (§39.2) ----------------

/// A translation always goes through the AI service — with AI 润色 off, and off in the scene too —
/// and is written in the target language, whatever the scene and the settings say. The entry keeps
/// the original, the translation and the language.
#[tokio::test(start_paused = true)]
async fn a_translation_is_written_in_the_target_language_whatever_the_scene_says() {
    let settings = EngineSettings { refine_enabled: false, output_language: Some("ja".into()), ..EngineSettings::default() };
    let engines = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN);
    let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
    let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok(TRANSLATION)), None, &engines);
    let chat = scene_with("聊天", &["slack"], &[], SceneOverrides { refine_enabled: Some(false), output_language: Some("ko".into()), ..Default::default() });
    r.engine.set_scenes(Arc::new(vec![chat.clone()]));
    r.engine.set_translate_target("fr".into());
    let mut all = r.open(TRANSLATE).await;
    all.extend(r.finish().await);
    match phase(&all) {
        DictationPhase::Done { text, raw_text, refined, via, mode, .. } => {
            assert_eq!((text.as_str(), raw_text.as_str()), (TRANSLATION, FAKE_TRANSCRIPT));
            assert_eq!((*refined, *via, *mode), (true, Via::Paste, OutputMode::WholeTake));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(r.engine.status().kind, TRANSLATE);
    assert_eq!(r.llm().hints().iter().map(|h| h.output_language.clone()).collect::<Vec<_>>(), [Some("fr".to_owned())]);
    let entry = record(&all).unwrap();
    assert_eq!((entry.kind, entry.raw_text.as_str(), entry.text.as_str()), (TRANSLATE, FAKE_TRANSCRIPT, TRANSLATION));
    assert_eq!((entry.output_language.as_deref(), entry.scene.clone()), (Some("fr"), Some(chat.to_ref())));
    assert_eq!(r.injector.injected(), [TRANSLATION]);
}

/// The target can change until the recording ends: the translation under way takes it. After that
/// the next one does.
#[tokio::test(start_paused = true)]
async fn the_target_language_can_change_while_the_take_records() {
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste());
    r.open(TRANSLATE).await;
    r.engine.set_translate_target("ja".into());
    r.engine.stop().unwrap();
    r.engine.set_translate_target("ko".into());
    let fx = r.run_to_terminal().await;
    assert_eq!(record(&fx).unwrap().output_language.as_deref(), Some("ja"));
    r.open(TRANSLATE).await;
    let fx = r.finish().await;
    assert_eq!(record(&fx).unwrap().output_language.as_deref(), Some("ko"));
    let languages: Vec<_> = r.llm().hints().iter().map(|h| h.output_language.clone()).collect();
    assert_eq!(languages, [Some("ja".to_owned()), Some("ko".to_owned())]);
}

/// Whatever keeps the translation from coming — an error, a refusal, an empty answer, one that was
/// cut off — the original is never typed or copied in its place: the take fails as `translate` and
/// carries the original for the card. The history keeps it as failed, and the recording is kept.
#[tokio::test(start_paused = true)]
async fn regression_a_translation_that_failed_never_types_the_original() {
    let table = [
        (FakeRefiner::err("the service is down"), "translate: the service is down"),
        (FakeRefiner::ok("  \n"), "没有得到译文"),
        (FakeRefiner::truncated(), "translate: "),
        (FakeRefiner::quota(), FAKE_QUOTA_WORDS),
    ];
    for (refiner, words) in table {
        let mut r = ai_rig(refiner, FakeInjector::paste());
        r.engine.set_keep_audio(true);
        r.open(TRANSLATE).await;
        let fx = r.finish().await;
        match phase(&fx) {
            DictationPhase::Failed { code: FailureCode::Translate, message, text } => {
                assert_eq!(text.as_deref(), Some(FAKE_TRANSCRIPT), "the original, for 粘贴原文 and 复制");
                assert!(message.starts_with("translate: ") && message.contains(words), "{message}");
            }
            other => panic!("{other:?}"),
        }
        assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty(), "nothing typed, nothing copied");
        let entry = record(&fx).expect("the original is not lost");
        assert_eq!((entry.kind, entry.raw_text.as_str()), (TRANSLATE, FAKE_TRANSCRIPT));
        assert!(matches!(entry.outcome, Outcome::Failed { .. }), "{:?}", entry.outcome);
        assert_eq!(kept_new(&fx).map(|new| new.kind), Some(TRANSLATE), "it can be translated again");
    }
}

const FAKE_QUOTA_WORDS: &str = crate::dictation::fakes::FAKE_QUOTA_DETAIL;

/// Without an AI service there is no translation and no question: the microphone stays closed and
/// the take says where to go. An empty recording is no speech for either.
#[tokio::test(start_paused = true)]
async fn without_an_ai_service_neither_opens_the_microphone() {
    for (kind, code) in [(TRANSLATE, FailureCode::TranslateUnavailable), (ASK, FailureCode::AskUnavailable)] {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste().with_selection(SELECTION), false);
        let fx = if kind == ASK { r.engine.start_ask(Vec::new()).unwrap() } else { r.engine.start_translate().unwrap() };
        r.engine.capture_selection();
        r.settle().await;
        match phase(&fx) {
            DictationPhase::Failed { code: c, message, text: None } => assert!(*c == code && message.contains("「润色与问答模型」"), "{message}"),
            other => panic!("{other:?}"),
        }
        assert_eq!((r.audio.starts(), r.injector.copies().len()), (0, 0), "{kind:?}");
        assert!(record(&fx).is_none());

        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("  "), Some(FakeRefiner::ok("never")), FakeInjector::paste(), false);
        r.open(kind).await;
        let fx = r.finish().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::NoSpeech, .. }), "{kind:?}: {fx:?}");
        assert!(r.llm().asks().is_empty() && r.llm().calls() == 0, "{kind:?}: nothing is sent");
    }
}

/// What needs an AI service that is not configured has a button on the pill (docs/dictation.md §28):
/// it stays as long as a failure with a text, not the 2.5 s of one with nothing to press.
#[tokio::test(start_paused = true)]
async fn regression_a_missing_ai_service_stays_long_enough_to_press_its_button() {
    for kind in [TRANSLATE, ASK] {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), false);
        let fx = if kind == ASK { r.engine.start_ask(Vec::new()).unwrap() } else { r.engine.start_translate().unwrap() };
        assert!(matches!(phase(&fx), DictationPhase::Failed { text: None, .. }), "{fx:?}");
        leaves_after(&mut r, DWELL_WITH_TEXT, "no AI service").await;
    }
}

/// A kept translation is translated again, onto the clipboard, into the target of now; a dictation
/// recognised again is still a dictation.
#[tokio::test(start_paused = true)]
async fn a_kept_translation_is_translated_again() {
    for (kind, text) in [(TRANSLATE, TRANSLATION), (DICTATE, FAKE_TRANSCRIPT)] {
        let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste());
        r.engine.set_translate_target("de".into());
        let wav = crate::dictation::fakes::speech_recording(1500).wav;
        let retake = Retake { recording: Uuid::new_v4(), kind, audio: RetakeAudio::Wav(wav), duration_ms: 1500, app: None, clients: None };
        let mut all = r.engine.retake(retake).unwrap();
        all.extend(r.run_to_terminal().await);
        assert!(matches!(phase(&all), DictationPhase::Done { text: t, via: Via::Clipboard, .. } if t == text), "{kind:?}: {all:?}");
        let entry = record(&all).unwrap();
        assert_eq!((entry.kind, entry.output_language.as_deref()), (kind, (kind == TRANSLATE).then_some("de")));
    }
}

/// A long recording is translated like a short one: in segments, and the whole text goes out once.
#[tokio::test(start_paused = true)]
async fn a_translation_streams_nothing_and_types_nothing_while_it_records() {
    let mut r = rig_mode(
        FakeAudio::speech(),
        FakeTranscriber::ok(FAKE_TRANSCRIPT),
        Some(FakeRefiner::ok(TRANSLATION)),
        FakeInjector::paste(),
        Arc::new(FakeStreaming::script()),
        OutputMode::LiveInject,
    );
    r.open(TRANSLATE).await;
    assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
    r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty() && !l.current.is_empty())).await;
    r.settle().await;
    assert!(r.injector.injected().is_empty(), "边说边输入 is a dictation's");
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, .. }));
    assert_eq!(r.injector.injected(), [TRANSLATION]);
}

// ---------------- question (§39.3) ----------------

/// A question with nothing selected is no failure: it is asked alone, and the answer is shown with
/// nothing typed and the clipboard as it was. It stays, whatever time passes, until the card is
/// closed; the entry keeps the question and the answer.
#[tokio::test(start_paused = true)]
async fn a_question_about_nothing_selected_is_answered_and_the_answer_stays() {
    for selection in [FakeInjector::paste(), FakeInjector::paste().with_selection("  \n ")] {
        let mut r = ai_rig(FakeRefiner::ok(ANSWER).replacing(), selection);
        let mut all = r.open(ASK).await;
        assert!(all_statuses(&all).all(|s| !s.has_selection), "{all:?}");
        all.extend(r.finish().await);
        assert_eq!(
            phase(&all),
            &DictationPhase::Replied { question: FAKE_TRANSCRIPT.into(), text: ANSWER.into(), truncated: false, replacement: false, language: None }
        );
        assert_eq!(r.llm().asks().iter().map(|a| (a.0.clone(), a.1.clone())).collect::<Vec<_>>(), [(FAKE_TRANSCRIPT.to_owned(), None)]);
        assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty());
        let entry = record(&all).unwrap();
        assert_eq!((entry.kind, entry.raw_text.as_str(), entry.text.as_str()), (ASK, FAKE_TRANSCRIPT, ANSWER));
        assert_eq!((entry.outcome.clone(), entry.edit.clone(), entry.output_language.clone()), (Outcome::Answered, None, None));

        tokio::time::advance(Duration::from_secs(3600)).await;
        r.settle().await;
        assert!(r.nothing_pending(), "no timer closes it");
        assert!(matches!(r.engine.status().phase, DictationPhase::Replied { .. }));
        let session = r.engine.status().session;
        assert!(r.engine.dismiss(session + 1).is_empty(), "another take's card");
        assert_eq!(phase(&r.engine.dismiss(session)), &DictationPhase::Idle);
    }
    // The next take takes its place without a word about a cancel.
    let mut r = ai_rig(FakeRefiner::ok(ANSWER), FakeInjector::paste());
    r.open(ASK).await;
    r.finish().await;
    let fx = r.open(DICTATE).await;
    assert!(all_statuses(&fx).all(|s| matches!(s.phase, DictationPhase::Listening { .. })), "{fx:?}");
}

/// The answer the user asked to have in place of the selection goes the way of a voice edit's
/// rewrite; the entry keeps what was replaced. Any other answer about a selection is shown.
#[tokio::test(start_paused = true)]
async fn an_answer_that_replaces_the_selection_is_pasted_over_it() {
    let mut r = ai_rig(FakeRefiner::ok(REWRITE).replacing(), FakeInjector::paste().with_selection(SELECTION));
    let mut all = r.open(ASK).await;
    assert!(status_of(&all).has_selection);
    all.extend(r.finish().await);
    assert!(matches!(phase(&all), DictationPhase::Done { text, via: Via::Paste, refined: true, .. } if text == REWRITE), "{all:?}");
    assert_eq!(r.injector.injected(), [REWRITE]);
    assert_eq!(r.llm().asks()[0].1.as_deref(), Some(SELECTION));
    let entry = record(&all).unwrap();
    assert_eq!(entry.edit, Some(EditRecord { instruction: FAKE_TRANSCRIPT.into(), selection: SELECTION.into() }));
    assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Paste, check: None });

    let mut r = ai_rig(FakeRefiner::ok(ANSWER).cutting_answers(), FakeInjector::paste().with_selection(SELECTION));
    r.open(ASK).await;
    let fx = r.finish().await;
    assert_eq!(
        phase(&fx),
        &DictationPhase::Replied { question: FAKE_TRANSCRIPT.into(), text: ANSWER.into(), truncated: true, replacement: false, language: None }
    );
    assert!(r.injector.injected().is_empty());
    assert!(record(&fx).unwrap().edit.is_none(), "the text it was about is not kept");
}

/// Asked 「有没有错别字」 about a selection, a model sometimes answered with the text corrected and had
/// it take the selection's place: the user's text was gone for a question about it. Such a rewrite
/// is shown, with a word of what it is, and the model hears beforehand that this is a question. Words
/// that ask for a change still have their way at once.
#[tokio::test(start_paused = true)]
async fn regression_a_question_about_the_selection_never_writes_over_it() {
    for (spoken, asks) in [("有没有错别字", true), ("語氣會不會太重？", true), ("帮我写一个回复", true), ("把错别字改一下", false), ("能不能改短一点？", false)]
    {
        let injector = FakeInjector::paste().with_selection(SELECTION);
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(spoken), Some(FakeRefiner::ok(REWRITE).replacing()), injector, false);
        r.open(ASK).await;
        let fx = r.finish().await;
        assert_eq!(r.llm().asks()[0].2.reads_as_question, asks, "{spoken}");
        if asks {
            assert!(matches!(phase(&fx), DictationPhase::Replied { text, replacement: true, .. } if text == REWRITE), "{spoken}: {fx:?}");
            assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty(), "{spoken}");
            let entry = record(&fx).unwrap();
            assert_eq!((entry.outcome.clone(), entry.edit.clone()), (Outcome::Answered, None), "{spoken}: nothing was changed");
        } else {
            assert_eq!(r.injector.injected(), [REWRITE], "{spoken}");
        }
    }
    // An answer is one, whatever it is about; without a selection there is nothing to spare.
    for (injector, selected) in [(FakeInjector::paste().with_selection(SELECTION), true), (FakeInjector::paste(), false)] {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("这是什么意思"), Some(FakeRefiner::ok(ANSWER)), injector, false);
        r.open(ASK).await;
        let fx = r.finish().await;
        assert!(matches!(phase(&fx), DictationPhase::Replied { replacement: false, .. }), "{fx:?}");
        assert_eq!(r.llm().asks()[0].2.reads_as_question, selected);
    }
}

/// Half a rewrite never replaces a whole selection, and neither does an error or an empty answer.
#[tokio::test(start_paused = true)]
async fn regression_a_cut_off_replacement_leaves_the_selection_alone() {
    for refiner in [FakeRefiner::ok(REWRITE).cutting_answers(), FakeRefiner::truncated(), FakeRefiner::err("the service is down"), FakeRefiner::ok(" \n")] {
        let mut r = ai_rig(refiner.replacing(), FakeInjector::paste().with_selection(SELECTION));
        r.open(ASK).await;
        let fx = r.finish().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Refine, .. }), "{fx:?}");
        assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty());
        assert!(record(&fx).is_none());
    }
}

/// A window the user switched to meanwhile gets no paste: the answer is only copied, as a voice
/// edit's is.
#[tokio::test(start_paused = true)]
async fn an_answer_is_only_copied_once_the_window_changed() {
    let probe = Arc::new(FakeProbe::app("notepad", "记事本", None));
    let injector = FakeInjector::paste().with_selection(SELECTION);
    let mut r =
        rig_probed_with(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok(REWRITE).replacing()), None, &resolved(true, None), injector);
    r.open(ASK).await;
    probe.set_app("slack", "Slack", None);
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), .. }), "{:?}", phase(&fx));
    assert!(r.injector.injected().is_empty());
    assert_eq!(r.injector.clipboard_copies(), [REWRITE]);
}

/// In a terminal no copy chord is sent (it would interrupt the program), and the question goes on
/// about nothing selected — whether the take began as a question or turned into one.
#[tokio::test(start_paused = true)]
async fn a_question_in_a_terminal_copies_nothing_and_goes_on() {
    for turned in [false, true] {
        let probe = Arc::new(FakeProbe::app("windowsterminal", "Terminal", None));
        let injector = FakeInjector::paste().with_selection(SELECTION).with_terminals(|app| app == "windowsterminal");
        let mut r = rig_probed_with(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok(ANSWER)), None, &resolved(true, None), injector);
        if turned {
            r.start_probed().await;
            r.turn(ASK).await;
        } else {
            r.open(ASK).await;
        }
        let fx = r.finish().await;
        assert!(matches!(phase(&fx), DictationPhase::Replied { .. }), "turned {turned}: {fx:?}");
        assert!(r.injector.copies().is_empty(), "turned {turned}");
        assert_eq!(r.llm().asks()[0].1, None);
    }
}

/// A selection over the limit ends the question like a voice edit where the limit applies; with the
/// user's own service it is asked about, and its replacement is copied, not pasted.
#[tokio::test(start_paused = true)]
async fn a_selection_over_the_limit_follows_the_voice_edits_rule() {
    let long = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
    let shared = BuiltIn { refine_url: Some("https://llm.test/v1"), ..TEST_BUILT_IN };
    let mut r = ai_rig(FakeRefiner::ok(ANSWER), FakeInjector::paste().with_selection(&long));
    r.engine.configure(&ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &shared));
    let mut all = r.open(ASK).await;
    if !phase(&all).is_terminal() {
        all.extend(r.finish().await);
    }
    assert!(matches!(phase(&all), DictationPhase::Failed { code: FailureCode::SelectionTooLong, .. }), "{all:?}");
    assert!(r.llm().asks().is_empty(), "nothing is sent");

    let mut r = ai_rig(FakeRefiner::ok(REWRITE).replacing(), FakeInjector::paste().with_selection(&long));
    r.engine.configure(&personal_llm());
    r.open(ASK).await;
    let fx = r.finish().await;
    assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, .. }), "{fx:?}");
    assert_eq!((r.injector.injected().len(), r.injector.clipboard_copies()), (0, vec![REWRITE.to_owned()]));
}

/// Of what surrounds the question only the application goes out, as the privacy switches allow: no
/// scene, no preset instruction, no output language.
#[tokio::test(start_paused = true)]
async fn a_question_tells_the_application_as_the_privacy_switches_allow() {
    for (sharing, app, title) in [
        (ContextSharing { app_name: true, window_title: true }, Some("Slack"), Some("#general")),
        (ContextSharing { app_name: true, window_title: false }, Some("Slack"), None),
        (ContextSharing { app_name: false, window_title: false }, None, None),
    ] {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", Some("#general")));
        let mut r =
            rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok(ANSWER)), None, &with_output(ChineseScript::default(), Some("en")));
        r.engine.set_context_sharing(sharing);
        r.engine.set_scenes(Arc::new(vec![scene_with("聊天", &["slack"], &[], SceneOverrides { prompt: Some("口语化".into()), ..Default::default() })]));
        r.open(ASK).await;
        r.finish().await;
        let hints = r.llm().asks()[0].2.clone();
        assert_eq!(hints.context, RefineContext { app_name: app.map(str::to_owned), window_title: title.map(str::to_owned), instruction: None });
        assert_eq!(hints.output_language, None, "the question's own language, or the one it names");
    }
}

/// Where the copy waits for the key to be up (X11), a stop before that copies first and the
/// question waits for it.
#[tokio::test(start_paused = true)]
async fn a_stop_before_the_key_is_up_copies_first() {
    let mut r = ai_rig(FakeRefiner::ok(ANSWER), FakeInjector::paste().with_selection(SELECTION).after_key_up());
    let mut all = r.engine.start_ask(vec![Modifier::Ctrl, Modifier::Alt]).unwrap();
    while !r.mic_open() {
        all.extend(r.next().await);
    }
    assert!(r.injector.copies().is_empty(), "the key is down");
    all.extend(r.finish().await);
    assert!(matches!(phase(&all), DictationPhase::Replied { .. }), "{all:?}");
    assert_eq!(r.injector.copies(), [vec![Modifier::Ctrl, Modifier::Alt]]);
    assert_eq!(r.llm().asks()[0].1.as_deref(), Some(SELECTION));
}

/// The question goes through the dictionary and the script like a dictation; the answer goes
/// through no replacement rule.
#[tokio::test(start_paused = true)]
async fn the_dictionary_corrects_the_question_and_no_rule_touches_the_answer() {
    let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("沃尔提普是什麼"), Some(FakeRefiner::ok("一個听写应用。")), FakeInjector::paste(), false);
    let rule = vocab_rule("应用", crate::vocabulary::RuleKind::Literal, "应用", "软件");
    r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &["沃尔提普"])], &[rule])));
    r.open(ASK).await;
    let fx = r.finish().await;
    let DictationPhase::Replied { question, text, .. } = phase(&fx) else { panic!("{fx:?}") };
    assert!(question.contains("Voltip") && question.contains("什么"), "{question}");
    assert!(text.contains("应用"), "{text}");
    assert_eq!(&record(&fx).unwrap().raw_text, question, "the entry holds the question as it was asked");
}

/// A cancel while the question is answered ends it: nothing is shown, typed or recorded.
#[tokio::test(start_paused = true)]
async fn a_cancelled_question_shows_nothing() {
    let mut r = ai_rig(FakeRefiner::never(), FakeInjector::paste().with_selection(SELECTION));
    r.open(ASK).await;
    r.engine.stop().unwrap();
    r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })).await;
    let fx = r.engine.cancel().unwrap();
    assert!(matches!(phase(&fx), DictationPhase::Cancelled { .. }));
    assert!(record(&fx).is_none() && r.injector.injected().is_empty());
}

// ---------------- the selected text, translated (§39.11) ----------------

const SELECTED: TakeKind = TakeKind::TranslateSelection;

impl Rig {
    /// The selected text is translated as the runtime asks for it; every effect to the end.
    async fn translate_selected(&mut self) -> Vec<Effect> {
        let mut all = self.open(SELECTED).await;
        if !phase(&all).is_terminal() {
            all.extend(self.run_to_terminal().await);
        }
        all
    }
}

/// The translation is read, not written: no microphone, nothing recognised, nothing typed, the
/// clipboard as it was. The entry keeps both texts and the language, names no recogniser, and says
/// that it was shown.
#[tokio::test(start_paused = true)]
async fn the_selected_text_is_translated_and_shown() {
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection(SELECTION));
    let all = r.translate_selected().await;
    let stages: Vec<_> = all_statuses(&all).map(|s| (s.kind, s.phase.clone())).collect();
    assert!(matches!(stages[0], (SELECTED, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })), "{stages:?}");
    let shown =
        DictationPhase::Replied { question: SELECTION.into(), text: TRANSLATION.into(), truncated: false, replacement: true, language: Some("en".into()) };
    assert_eq!(phase(&all), &shown);
    assert_eq!((r.audio.starts(), r.transcriber.calls()), (0, 0));
    assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty());
    let sent = r.llm().translations();
    assert_eq!(sent.iter().map(|(text, into, _)| (text.as_str(), into.clone())).collect::<Vec<_>>(), [(SELECTION, TranslateInto::Language("en".into()))]);
    let entry = record(&all).unwrap();
    assert_eq!((entry.kind, entry.raw_text.as_str(), entry.text.as_str()), (SELECTED, SELECTION, TRANSLATION));
    assert_eq!((entry.outcome.clone(), entry.output_language.as_deref(), entry.edit.clone()), (Outcome::Answered, Some("en"), None));
    assert_eq!((entry.asr_model.as_str(), entry.asr_provider, entry.duration_ms, entry.asr_ms), ("", None, 0, 0), "nothing was said");
    assert!(entry.refined && entry.refine_model.is_some() && entry.refine_ms.is_some());
}

/// The same text selected again is replaced by the translation that is shown, without another request
/// or another entry. A recording that was dropped in between (the main key of the keys that ask for
/// it) changes nothing.
#[tokio::test(start_paused = true)]
async fn the_translation_shown_takes_the_texts_place_when_asked_again() {
    for dropped in [false, true] {
        let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection(SELECTION));
        r.translate_selected().await;
        if dropped {
            r.open(DICTATE).await;
            assert_eq!(phase(&r.engine.discard().unwrap()), &DictationPhase::Idle);
        }
        let all = r.translate_selected().await;
        assert!(matches!(phase(&all), DictationPhase::Done { text, raw_text, via: Via::Paste, .. } if text == TRANSLATION && raw_text == SELECTION), "{all:?}");
        assert_eq!(r.injector.injected(), [TRANSLATION]);
        assert!(record(&all).is_none(), "in the history since it was shown");
        assert_eq!(r.llm().translations().len(), 1);

        // Once: the next time it is a text like any other.
        let again = r.translate_selected().await;
        assert!(matches!(phase(&again), DictationPhase::Replied { .. }), "{again:?}");
        assert_eq!((r.llm().translations().len(), r.injector.injected().len()), (2, 1));
    }
}

/// Only what the user is looking at takes a text's place: not once the card was closed, not after
/// another take, and not for another text.
#[tokio::test(start_paused = true)]
async fn a_translation_no_longer_shown_replaces_nothing() {
    for what in ["closed", "cancelled", "another take", "another text"] {
        let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection(SELECTION));
        r.translate_selected().await;
        match what {
            "closed" => {
                let session = r.engine.status().session;
                r.engine.dismiss(session);
            }
            "cancelled" => {
                r.engine.cancel().unwrap();
            }
            "another take" => {
                r.open(DICTATE).await;
                r.finish().await;
            }
            _ => r.injector.select("另一段文字"),
        }
        let before = r.injector.injected().len();
        let all = r.translate_selected().await;
        assert!(matches!(phase(&all), DictationPhase::Replied { .. }), "{what}: {all:?}");
        assert_eq!((r.llm().translations().len(), r.injector.injected().len()), (2, before), "{what}");
    }
}

/// A window the user switched to gets no paste, as with a voice edit.
#[tokio::test(start_paused = true)]
async fn a_translation_is_only_copied_once_the_window_changed() {
    let probe = Arc::new(FakeProbe::app("notepad", "记事本", None));
    let injector = FakeInjector::paste().with_selection(SELECTION).copy_gated();
    let mut r = rig_probed_with(probe.clone(), FakeTranscriber::ok("never"), Some(FakeRefiner::ok(TRANSLATION)), None, &resolved(true, None), injector);
    r.injector.release_copies(1);
    let shown = r.translate_selected().await;
    assert_eq!(record(&shown).unwrap().app.as_ref().map(|app| app.id.as_str()), Some("notepad"));
    let mut all = r.open(SELECTED).await;
    while r.engine.take.probe.is_some() {
        all.extend(r.next().await);
    }
    probe.set_app("slack", "Slack", None);
    r.injector.release_copies(1);
    all.extend(r.run_to_terminal().await);
    assert!(matches!(phase(&all), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), .. }), "{all:?}");
    assert!(r.injector.injected().is_empty());
    assert_eq!(r.injector.clipboard_copies(), [TRANSLATION]);
}

/// What ends it: nothing selected, a terminal in front, no AI service, a service that fails or
/// answers nothing. Nothing is typed, copied or kept, and the user's text stays.
#[tokio::test(start_paused = true)]
async fn a_selection_that_cannot_be_translated_says_why() {
    let selected = || FakeInjector::paste().with_selection(SELECTION);
    for (refiner, injector, code) in [
        (FakeRefiner::ok(TRANSLATION), FakeInjector::paste(), FailureCode::NoSelection),
        (FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection("  \n "), FailureCode::NoSelection),
        (FakeRefiner::err("the service is down"), selected(), FailureCode::Translate),
        (FakeRefiner::ok(" \n"), selected(), FailureCode::Translate),
    ] {
        let mut r = ai_rig(refiner, injector);
        let all = r.translate_selected().await;
        assert!(matches!(phase(&all), DictationPhase::Failed { code: failed, text: None, .. } if *failed == code), "{code:?}: {all:?}");
        assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty(), "{code:?}");
        assert!(record(&all).is_none(), "{code:?}");
    }

    let terminal = Arc::new(FakeProbe::app("windowsterminal", "Terminal", None));
    let injector = selected().with_terminals(|app| app == "windowsterminal");
    let mut r = rig_probed_with(terminal, FakeTranscriber::ok("never"), Some(FakeRefiner::ok(TRANSLATION)), None, &resolved(true, None), injector);
    let all = r.translate_selected().await;
    assert!(matches!(phase(&all), DictationPhase::Failed { code: FailureCode::EditInTerminal, .. }), "{all:?}");
    assert!(r.injector.copies().is_empty(), "the copy chord would interrupt the program");

    let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("never"), None, selected(), false);
    let all = r.engine.start_translate_selection(Vec::new()).unwrap();
    assert!(matches!(phase(&all), DictationPhase::Failed { code: FailureCode::TranslateUnavailable, .. }), "{all:?}");
    assert!(r.injector.copies().is_empty());
}

/// Half a translation is shown as such; it never takes the whole text's place, by the card or by the
/// keys.
#[tokio::test(start_paused = true)]
async fn a_translation_that_was_cut_off_replaces_nothing() {
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION).cutting_answers(), FakeInjector::paste().with_selection(SELECTION));
    for round in 1..=2 {
        let all = r.translate_selected().await;
        assert!(matches!(phase(&all), DictationPhase::Replied { truncated: true, replacement: false, .. }), "{all:?}");
        assert_eq!((r.llm().translations().len(), r.injector.injected().len()), (round, 0));
    }
}

/// Over the limit of the built-in service nothing is sent; with the user's own it is translated.
#[tokio::test(start_paused = true)]
async fn a_long_selection_is_translated_by_the_users_own_service() {
    let long = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
    let shared = BuiltIn { refine_url: Some("https://llm.test/v1"), ..TEST_BUILT_IN };
    let mut r = ai_rig(FakeRefiner::ok(TRANSLATION), FakeInjector::paste().with_selection(&long));
    r.engine.configure(&ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &shared));
    let all = r.translate_selected().await;
    assert!(matches!(phase(&all), DictationPhase::Failed { code: FailureCode::SelectionTooLong, .. }), "{all:?}");
    assert!(r.llm().translations().is_empty(), "nothing is sent");

    r.engine.configure(&personal_llm());
    assert!(matches!(phase(&r.translate_selected().await), DictationPhase::Replied { .. }));
    let all = r.translate_selected().await;
    assert!(matches!(phase(&all), DictationPhase::Done { .. }), "{all:?}");
    assert_eq!(r.injector.injected(), [TRANSLATION]);
}

/// English into Chinese and Chinese into English without a setting being touched; the Chinese comes
/// in the script the user reads.
#[tokio::test(start_paused = true)]
async fn the_language_of_the_text_decides_the_direction() {
    let english = "Ship it once the test is fixed.";
    let mut r = ai_rig(FakeRefiner::ok("測試修好後再發布。").naming("zh"), FakeInjector::paste().with_selection(english));
    let all = r.translate_selected().await;
    assert_eq!(r.llm().translations()[0].1, TranslateInto::OtherThan { target: "en".into(), other: "zh".into() });
    assert!(
        matches!(phase(&all), DictationPhase::Replied { text, language: Some(language), .. } if text == "测试修好后再发布。" && language == "zh"),
        "{all:?}"
    );
    assert_eq!(record(&all).unwrap().output_language.as_deref(), Some("zh"));

    r.engine.set_translate_target("ja".into());
    r.injector.select(SELECTION);
    r.translate_selected().await;
    assert_eq!(r.llm().translations()[1].1, TranslateInto::Language("ja".into()));
}

/// Of what surrounds the text only the application goes out, as the privacy switches allow.
#[tokio::test(start_paused = true)]
async fn a_translated_selection_tells_the_application_as_the_privacy_switches_allow() {
    for (sharing, app) in
        [(ContextSharing { app_name: true, window_title: false }, Some("Slack")), (ContextSharing { app_name: false, window_title: false }, None)]
    {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", Some("#general")));
        let injector = FakeInjector::paste().with_selection(SELECTION);
        let mut r = rig_probed_with(probe, FakeTranscriber::ok("never"), Some(FakeRefiner::ok(TRANSLATION)), None, &resolved(true, None), injector);
        r.engine.set_context_sharing(sharing);
        r.engine.set_scenes(Arc::new(vec![scene_with("聊天", &["slack"], &[], SceneOverrides { prompt: Some("口语化".into()), ..Default::default() })]));
        r.translate_selected().await;
        let hints = r.llm().translations()[0].2.clone();
        assert_eq!(hints.context, RefineContext { app_name: app.map(str::to_owned), window_title: None, instruction: None });
    }
}

/// A cancel while it is translated ends it: nothing is shown, typed or recorded, and the answer that
/// comes later changes nothing.
#[tokio::test(start_paused = true)]
async fn a_cancelled_translation_shows_nothing() {
    let mut r = ai_rig(FakeRefiner::never(), FakeInjector::paste().with_selection(SELECTION));
    r.open(SELECTED).await;
    while r.engine.take.edit.is_some() {
        r.next().await;
    }
    wait_until(|| !r.llm().translations().is_empty()).await;
    let fx = r.engine.cancel().unwrap();
    assert!(matches!(phase(&fx), DictationPhase::Cancelled { .. }), "{fx:?}");
    assert!(record(&fx).is_none() && r.injector.injected().is_empty());
}

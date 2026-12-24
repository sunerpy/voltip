#![allow(clippy::unwrap_used, clippy::expect_used)]
//! What the core's log says and what it never says. The lines name what started, how it ended, the
//! kind of a failure, the models, the counts and the times; never what was said, recognised,
//! polished, sent or selected, a service's own words, an address or a folder the user chose, or a
//! name the user gave a device, a word, a rule or a scene. Every line of the process is captured
//! over takes that work and takes that fail, files that cannot be read, a pairing and what a phone
//! sends afterwards, with [`MARK`] in every private value. Its own test binary: the subscriber is
//! the process's.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use async_trait::async_trait;
use parking_lot::Mutex;
use tokio::sync::mpsc;
use voltip_core::dictation::fakes::{
    FAKE_STREAMING_MODEL_ID, FakeAudio, FakeInjector, FakeModels, FakeRefiner, FakeRelocation, FakeStreaming, FakeTranscriber, ports_with,
};
use voltip_core::dictation::{ClipboardCode, DictationError, DictationPorts, InjectNote, Outage, ServiceProbe};
use voltip_core::history::HistoryReader;
use voltip_core::history::process::ProcessState;
use voltip_core::phone::{PhoneTakeState, PhoneTextSource};
use voltip_core::presets::{PresetId, PresetTrial};
use voltip_core::vocabulary::{RuleDraft, RuleKind};
use voltip_core::{
    Activation, AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DeviceConnection, DictationPhase, EdgeSource, EngineSettings, FailureCode, OutputMode,
    ProbeError, ProbeFailure, ProviderId, ProviderSettings, ServiceKind, Settings, SettingsStore, TakeKind,
};
use voltip_identity::MemorySecretStore;
use voltip_pairing::PairingState;
use voltip_relay::RelayConfig;
use voltip_relay::server::RelayHandle;

/// In every private value below.
const MARK: &str = "Zq7标记";
/// The host of the recognition service the user typed in: a plain word, as no general rule about
/// addresses would know it.
const HOST: &str = "zq7-asr-host";
const STEP: Duration = Duration::from_secs(15);

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// The log of one test: the process has a single one, so the tests take turns with it.
struct Log {
    captured: Captured,
    /// Where this test's lines begin.
    from: usize,
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

/// Wait for this test's turn; the log is installed by whichever test runs first.
async fn log() -> Log {
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static LOG: OnceLock<Captured> = OnceLock::new();
    let turn = TURN.lock().await;
    let captured = LOG.get_or_init(|| {
        let captured = Captured::default();
        let filter = tracing_subscriber::EnvFilter::new("info,voltip=trace,voltip_core=trace");
        // Without the time: its digits could be a pairing code's.
        tracing_subscriber::fmt().without_time().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();
        captured
    });
    let from = captured.0.lock().len();
    Log { captured: captured.clone(), from, _turn: turn }
}

impl Log {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.captured.0.lock()[self.from..]).into_owned()
    }

    /// A line with every one of `parts` is there.
    fn says(&self, parts: &[&str]) -> bool {
        self.text().lines().any(|line| parts.iter().all(|part| line.contains(part)))
    }

    /// Wait for a line with every one of `parts`: the core writes some of them after the event the
    /// interface gets.
    async fn wait_for(&self, parts: &[&str]) {
        let deadline = tokio::time::Instant::now() + STEP;
        while !self.says(parts) {
            assert!(tokio::time::Instant::now() < deadline, "no line has {parts:?}:\n{}", self.text());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// No line holds any of `private`.
    fn keeps_out(&self, private: &[&str]) {
        let text = self.text();
        for line in text.lines() {
            for secret in private {
                assert!(!line.contains(secret), "{secret} is in the log: {line}");
            }
        }
    }
}

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    /// Events read past while waiting for another one.
    seen: VecDeque<CoreEvent>,
    clock_ms: u64,
    _dir: tempfile::TempDir,
}

impl Node {
    fn start(dir: tempfile::TempDir, name: &str, ports: DictationPorts) -> Self {
        let mut config = CoreConfig::new(dir.path().to_path_buf());
        config.default_device_name = name.into();
        config.tick = Duration::from_millis(50);
        config.peer_handshake_timeout = Duration::from_millis(600);
        let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
        Self { handle, events, seen: VecDeque::new(), clock_ms: 1_000, _dir: dir }
    }

    async fn send(&self, command: CoreCommand) {
        self.handle.send(command).await.unwrap();
    }

    async fn wait<T>(&mut self, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
        loop {
            let event = tokio::time::timeout(STEP, self.events.recv()).await.expect("event within 15 s").expect("core alive");
            let picked = pick(&event);
            self.seen.push_back(event);
            if let Some(v) = picked {
                return v;
            }
        }
    }

    async fn wait_phase(&mut self, mut pred: impl FnMut(&DictationPhase) -> bool) -> DictationPhase {
        self.wait(|e| match e {
            CoreEvent::Dictation(s) if pred(&s.phase) => Some(s.phase.clone()),
            _ => None,
        })
        .await
    }

    async fn wait_pairing(&mut self, state: PairingState) -> voltip_pairing::Snapshot {
        self.wait(|e| match e {
            CoreEvent::Pairing(s) if s.state == state => Some(s.clone()),
            _ => None,
        })
        .await
    }

    /// Press the dictation key (`toggle`: the first press starts a take, the next one ends it).
    async fn press(&mut self) {
        for pressed in [true, false] {
            self.clock_ms += 200;
            let edge = CoreCommand::HotkeyEdge {
                pressed,
                at_ms: self.clock_ms,
                source: EdgeSource::Hotkey,
                purpose: TakeKind::Dictation,
                chorded: false,
                joined: None,
            };
            self.send(edge).await;
        }
    }

    /// One take by the key, to its end; the next one can start.
    async fn take(&mut self) -> DictationPhase {
        self.press().await;
        self.wait_phase(|p| matches!(p, DictationPhase::Listening { ready: true, .. })).await;
        self.press().await;
        let end = self.wait_phase(DictationPhase::is_terminal).await;
        self.send(CoreCommand::DictationCancel).await;
        self.wait_phase(|p| *p == DictationPhase::Idle).await;
        end
    }

    /// The history entry of the take before.
    fn recorded(&self) -> uuid::Uuid {
        let entry = self.seen.iter().rev().find_map(|e| if let CoreEvent::History { recent, .. } = e { recent.first().map(|h| h.id) } else { None });
        entry.expect("the take is in the history")
    }

    async fn shut_down(self) {
        self.handle.send(CoreCommand::Shutdown).await.unwrap();
        drop(self.events);
    }
}

/// Recognition at an address of the user's, polish at Groq; the key alternates.
fn settings() -> Settings {
    let mut settings = Settings { relay_enabled: false, activation: Activation::Toggle, ..Settings::default() };
    settings.engines = EngineSettings {
        asr_provider: ProviderId::Custom,
        llm_provider: ProviderId::Groq,
        providers: [(
            ProviderId::Custom,
            ProviderSettings { asr_url: Some(format!("http://{HOST}:9000/v1")), asr_model: Some("whisper-large".into()), ..Default::default() },
        )]
        .into(),
        ..EngineSettings::default()
    };
    settings
}

fn dir_with(settings: &Settings) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    SettingsStore::new(dir.path()).save(settings).unwrap();
    dir
}

fn words(before: &str, after: &str) -> String {
    format!("{before}{MARK}{after}")
}

/// A recogniser that answers `text` and a polish that answers `polished`.
fn working(text: &str, polished: &str, injector: FakeInjector) -> DictationPorts {
    ports_with(Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(text)), Some(Arc::new(FakeRefiner::ok(polished))), Arc::new(injector))
}

/// A connection test whose service answers with its own words.
#[derive(Debug)]
struct RefusingProbe;

#[async_trait]
impl ServiceProbe for RefusingProbe {
    async fn list_models(&self, _base_url: &str, _key: Option<&str>) -> Result<Vec<String>, ProbeError> {
        Err(ProbeError { reason: ProbeFailure::Unauthorized, status: Some(401), detail: Some(words("bad key of ", " at the vendor")) })
    }
}

#[tokio::test]
async fn a_delivered_take_says_how_it_ran_and_none_of_its_words() {
    let log = log().await;
    let mut node = Node::start(
        dir_with(&settings()),
        &words("", "的电脑"),
        DictationPorts {
            service_probe: Some(Arc::new(RefusingProbe)), ..working(&words("今天", "开会"), &words("今天，", "开会。"), FakeInjector::paste())
        },
    );
    node.wait(|e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
    log.wait_for(&[
        "INFO",
        "settings in force",
        "activation=\"toggle\"",
        "asr_provider=\"custom\"",
        "asr_model=\"whisper-large\"",
        "proxy=system",
        "history=true",
    ])
    .await;

    let end = node.take().await;
    assert!(matches!(&end, DictationPhase::Done { refined: true, .. }), "{end:?}");
    log.wait_for(&["INFO", "take started", "kind=\"dictation\"", "source=\"hotkey\"", "activation=\"toggle\""]).await;
    log.wait_for(&["INFO", "take stopped", "kind=\"dictation\"", "source=\"hotkey\""]).await;
    log.wait_for(&["INFO", "take timing", "kind=\"dictation\"", "outcome=\"delivered\"", "via=\"paste\"", "recorded_ms=", "asr_ms=", "refine_ms=", "done_ms="])
        .await;

    // A take called off, by the interface.
    node.press().await;
    node.wait_phase(|p| matches!(p, DictationPhase::Listening { ready: true, .. })).await;
    node.send(CoreCommand::DictationCancel).await;
    node.wait_phase(|p| matches!(p, DictationPhase::Cancelled { .. })).await;
    log.wait_for(&["INFO", "take cancelled", "source=\"command\""]).await;
    log.wait_for(&["INFO", "take timing", "outcome=\"cancelled\"", "recorded_ms="]).await;
    node.send(CoreCommand::DictationCancel).await;

    // The connection test, and a trial of a preset.
    node.send(CoreCommand::ProbeProvider {
        provider: ProviderId::Custom,
        kind: ServiceKind::Asr,
        base_url: Some(format!("http://{HOST}:9000/v1")),
        key: Some(words("sk-", "")),
        model: None,
    })
    .await;
    node.wait(|e| matches!(e, CoreEvent::ProviderProbe(_)).then_some(())).await;
    log.wait_for(&["connection test failed", "provider=\"custom\"", "reason=unauthorized", "status=401"]).await;
    node.send(CoreCommand::PresetTry { id: 7, trial: PresetTrial::Prompt(words("写成", "的口吻")), text: words("试", "一试") }).await;
    node.wait(|e| matches!(e, CoreEvent::PresetTry { id: 7, .. }).then_some(())).await;
    log.wait_for(&["INFO", "preset trial answered", "latency_ms="]).await;

    // A setting changes: one more line, with the new value.
    node.send(CoreCommand::SetActivation { activation: Activation::Hold, hold_threshold_ms: 300, extra_recording_ms: 0 }).await;
    log.wait_for(&["INFO", "settings in force", "activation=\"hold\"", "asr_provider=\"custom\"", "asr_model=\"whisper-large\""]).await;
    let in_force = || log.text().matches("settings in force").count();
    assert_eq!(in_force(), 2, "one at the start, one for the change");
    // Nothing in the line changes with this one.
    node.send(CoreCommand::SetAutoUpdate(true)).await;
    node.wait(|e| matches!(e, CoreEvent::Settings(s) if s.auto_update).then_some(())).await;
    // A command that is refused: its name and the kind of refusal, not what was typed.
    node.send(CoreCommand::RuleAdd(RuleDraft {
        name: words("规则", ""),
        kind: RuleKind::Regex,
        pattern: words("(", ""),
        replacement: String::new(),
        case_sensitive: true,
        enabled: true,
    }))
    .await;
    node.wait(|e| matches!(e, CoreEvent::Error(_)).then_some(())).await;
    log.wait_for(&["WARN", "command failed", "command=\"RuleAdd\"", "error=vocabulary/rules"]).await;
    assert_eq!(in_force(), 2, "nothing in it changed since");

    node.shut_down().await;
    log.keeps_out(&[MARK, HOST]);
}

#[tokio::test]
async fn a_failed_take_says_what_kind_of_failure_it_was_and_nothing_a_service_wrote() {
    let log = log().await;
    // A recogniser that quotes its answer, for a take and for the entry's record.
    let quoting = DictationError::Asr(words("HTTP 200: {\"text\":\"", "\"}"));
    let refused = |error: DictationError| {
        ports_with(
            Arc::new(FakeAudio::speech()),
            Arc::new(FakeTranscriber::failing(error)),
            Some(Arc::new(FakeRefiner::ok("x"))),
            Arc::new(FakeInjector::paste()),
        )
    };
    let mut node = Node::start(dir_with(&settings()), "Failures A", refused(quoting));
    let end = node.take().await;
    assert!(
        matches!(&end, DictationPhase::Failed { code: FailureCode::Asr, message, .. } if message.contains(MARK)),
        "the interface still gets the words: {end:?}"
    );
    log.wait_for(&["WARN", "recognition failed", "provider=\"custom\"", "model=\"whisper-large\"", "purpose=\"take\"", "failure=asr"]).await;
    log.wait_for(&["INFO", "take timing", "outcome=\"failed\"", "failure=\"asr\""]).await;
    node.shut_down().await;

    let unreachable = DictationError::Unreachable { service: ServiceKind::Asr, cause: Outage::Server(502), detail: words("bad gateway at ", "") };
    let mut node = Node::start(dir_with(&settings()), "Failures B", refused(unreachable));
    node.take().await;
    log.wait_for(&["WARN", "recognition failed", "failure=asr/http_502"]).await;
    log.wait_for(&["INFO", "take timing", "outcome=\"failed\"", "failure=\"asr/http_502\""]).await;
    node.shut_down().await;

    // A polish that fails keeps the take: what was said goes in, and the line says why it was not
    // polished.
    let polish = DictationError::RefineRefused { status: 422, detail: words("unprocessable: ", "") };
    let ports = ports_with(
        Arc::new(FakeAudio::speech()),
        Arc::new(FakeTranscriber::ok(&words("原文", ""))),
        Some(Arc::new(FakeRefiner::failing(polish))),
        Arc::new(FakeInjector::clipboard_with(InjectNote::new(ClipboardCode::TargetChanged, words("窗口", "变了")))),
    );
    let mut node = Node::start(dir_with(&settings()), "Failures C", ports);
    let end = node.take().await;
    assert!(matches!(&end, DictationPhase::Done { refined: false, .. }), "{end:?}");
    log.wait_for(&["WARN", "the AI service failed", "provider=\"groq\"", "purpose=\"refine\"", "failure=refine/http_422"]).await;
    log.wait_for(&["INFO", "take timing", "outcome=\"copied\"", "via=\"clipboard\"", "clipboard_code=\"target_changed\"", "unpolished=\"failed\""]).await;
    // The same polish asked for again: a history entry and a preset's trial.
    let entry = node.recorded();
    node.send(CoreCommand::HistoryProcess { request_id: 3, id: entry, preset: PresetId::default() }).await;
    node.wait(|e| matches!(e, CoreEvent::HistoryProcess { request_id: 3, state: ProcessState::Failed { .. }, .. }).then_some(())).await;
    log.wait_for(&["processing a history entry failed", "request_id=3", "failure=refine/http_422"]).await;
    node.send(CoreCommand::PresetTry { id: 4, trial: PresetTrial::Preset(PresetId::default()), text: words("试", "一试") }).await;
    node.wait(|e| matches!(e, CoreEvent::PresetTry { id: 4, .. }).then_some(())).await;
    log.wait_for(&["preset trial failed", "failure=refine/http_422"]).await;
    node.shut_down().await;

    // An insertion whose tool quotes the text it was given.
    let tool = words("keystroke: kwtype: exited with exit status: 1: cannot type ", "");
    let mut node = Node::start(dir_with(&settings()), "Failures D", working(&words("说了", ""), &words("说了", "。"), FakeInjector::err(&tool)));
    let end = node.take().await;
    assert!(matches!(&end, DictationPhase::Failed { code: FailureCode::Inject, text: Some(_), .. }), "{end:?}");
    log.wait_for(&["INFO", "take timing", "outcome=\"failed\"", "failure=\"inject/keystroke/kwtype/exit_1\""]).await;
    node.shut_down().await;

    // A microphone whose driver names it.
    let audio = FakeAudio::failing_start(&words("audio input device not found: ", "的耳机"));
    let ports = ports_with(Arc::new(audio), Arc::new(FakeTranscriber::ok("x")), None, Arc::new(FakeInjector::paste()));
    let mut node = Node::start(dir_with(&settings()), "Failures E", ports);
    node.press().await;
    node.wait_phase(|p| matches!(p, DictationPhase::Failed { code: FailureCode::Audio, .. })).await;
    log.wait_for(&["INFO", "take timing", "outcome=\"failed\"", "failure=\"audio/device_not_found\"", "recorded_ms=0"]).await;
    node.shut_down().await;

    // A take nobody spoke in.
    let ports = ports_with(Arc::new(FakeAudio::silence()), Arc::new(FakeTranscriber::ok("x")), None, Arc::new(FakeInjector::paste()));
    let mut node = Node::start(dir_with(&settings()), "Failures F", ports);
    node.take().await;
    log.wait_for(&["INFO", "take timing", "outcome=\"nothing_said\""]).await;
    node.shut_down().await;

    log.keeps_out(&[MARK, HOST]);
}

/// The live text of a take whose recogniser quotes what it heard, and a sentence that could not be
/// typed: each says which step failed, and the take goes on to its own end.
#[tokio::test]
async fn a_live_text_that_fails_says_the_step_and_not_what_was_heard() {
    let log = log().await;
    let live = |mode| {
        let mut settings = settings();
        settings.engines.output_mode = mode;
        settings.engines.provider_preview = true;
        settings.engines.local_preview = true;
        settings
    };
    let ports = |streaming: FakeStreaming, injector: FakeInjector| DictationPorts {
        models: Some(Arc::new(FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID))),
        streaming: Some(Arc::new(streaming)),
        ..working(&words("整段", ""), "x", injector)
    };

    let heard = words("HTTP 200: {\"text\":\"", "\"}");
    let mut node = Node::start(dir_with(&live(OutputMode::StreamingFinal)), "Live A", ports(FakeStreaming::failing_open(&heard), FakeInjector::paste()));
    node.press().await;
    log.wait_for(&["WARN", "live preview degraded", "reason=open: asr", "provider=", "model="]).await;
    node.press().await;
    let end = node.wait_phase(DictationPhase::is_terminal).await;
    assert!(matches!(&end, DictationPhase::Done { .. }), "{end:?}");
    node.shut_down().await;

    let tool = words("keystroke: kwtype: exited with exit status: 1: cannot type ", "");
    let sentences = FakeStreaming::words(vec![words("第一句", "。"), words("第二句", "。")], 1);
    let mut node = Node::start(dir_with(&live(OutputMode::LiveInject)), "Live B", ports(sentences, FakeInjector::err(&tool)));
    node.press().await;
    log.wait_for(&["WARN", "live injection failed; accumulating the rest", "failure=inject/keystroke/kwtype/exit_1"]).await;
    node.press().await;
    node.wait_phase(DictationPhase::is_terminal).await;
    log.wait_for(&["INFO", "take timing", "mode=\"live_inject\""]).await;
    node.shut_down().await;

    log.keeps_out(&[MARK, HOST]);
}

/// The models go to a folder of the user's: whether it is the default one is all that is said.
#[tokio::test]
async fn moving_the_models_does_not_name_the_folder() {
    let log = log().await;
    let chosen = tempfile::tempdir().unwrap();
    let to = chosen.path().join(words("", " 模型"));
    let dir = dir_with(&settings());
    let models = Arc::new(FakeModels::new(1).with_root(dir.path().join("models")));
    models
        .set_relocation(FakeRelocation {
            fail_with: Some(format!("无法创建文件夹 {}：Permission denied (os error 13)", to.display())), ..Default::default()
        });
    let mut node = Node::start(dir, "Models", DictationPorts { models: Some(models.clone()), ..working("x", "x", FakeInjector::paste()) });
    let moved = |e: &CoreEvent| matches!(e, CoreEvent::ModelsLocation(view) if view.moving.is_none() && view.last.is_some()).then_some(());
    node.send(CoreCommand::ModelsRelocate(Some(to.clone()))).await;
    node.wait(moved).await;
    log.wait_for(&["INFO", "moving the models", "from=\"default\"", "to=\"custom\""]).await;
    log.wait_for(&["WARN", "moving the models failed", "error=create_folder/os_error_13"]).await;
    models.set_relocation(FakeRelocation::default());
    node.send(CoreCommand::ModelsRelocate(Some(to))).await;
    log.wait_for(&["INFO", "the models moved", "to=\"custom\"", "deferred=0"]).await;
    // A place that is not a full path is refused, and not repeated.
    node.send(CoreCommand::ModelsRelocate(Some(words("models-", "").into()))).await;
    log.wait_for(&["WARN", "command failed", "command=\"ModelsRelocate\"", "error=invalid/models"]).await;
    node.shut_down().await;
    log.keeps_out(&[MARK, HOST]);
}

/// A rule that makes the text too long falls back to the text without the rules: the line says
/// which rule by its id.
#[tokio::test]
async fn a_rule_that_falls_back_is_named_by_its_id() {
    let log = log().await;
    let text = MARK.repeat(100);
    let mut node = Node::start(dir_with(&settings()), "Rules", working(&text, &text, FakeInjector::paste()));
    node.send(CoreCommand::RuleAdd(RuleDraft {
        name: words("展开", ""),
        kind: RuleKind::Literal,
        pattern: MARK.into(),
        replacement: "字".repeat(256),
        case_sensitive: true,
        enabled: true,
    }))
    .await;
    let rule = node.wait(|e| if let CoreEvent::Rules(rules) = e { rules.first().map(|r| r.id) } else { None }).await;
    let end = node.take().await;
    assert!(matches!(&end, DictationPhase::Done { .. }), "{end:?}");
    log.wait_for(&["WARN", "vocabulary step fell back to the unmodified text", "step=\"rules\"", &format!("rule={rule}"), "reason=\"text too long\""]).await;
    node.shut_down().await;
    log.keeps_out(&[MARK, HOST]);
}

/// Files of the data directory whose reader quotes what it does not understand.
#[tokio::test]
async fn an_unusable_file_is_named_with_the_place_of_the_problem_and_none_of_its_content() {
    let log = log().await;
    let dir = dir_with(&settings());
    let write = |name: &str, content: String| std::fs::write(dir.path().join(name), content).unwrap();
    write("dictionary.json", format!(r#"{{"schema":1,"entries":"{MARK}"}}"#));
    write("rules.json", format!(r#"["{MARK}"]"#));
    write("scenes.json", format!(r#"{{"schema":"{MARK}"}}"#));
    write("presets.json", format!(r#"{{"schema":1,"presets":["{MARK}"]}}"#));
    write("sent-texts.json", format!(r#"{{"texts":["{MARK}"]}}"#));
    write("usage.json", format!(r#"{{"schema":"{MARK}"}}"#));
    write("models-location.json", format!(r#"{{"dir":{{"{MARK}":1}}}}"#));
    write("model-terms.json", format!(r#"["{MARK}",1]"#));
    write("history.json", format!(r#"[{{"text":"{MARK}","at_ms":"{MARK}"}}]"#));
    let mut node = Node::start(dir, "Files", working("x", "x", FakeInjector::paste()));
    node.wait(|e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
    for name in ["dictionary.json", "rules.json", "scenes.json", "presets.json"] {
        log.wait_for(&["WARN", "list file is unusable; moved aside, starting empty", &format!("file=\"{name}\""), "why=data at line 1 column"]).await;
    }
    log.wait_for(&["WARN", "history.json not imported; moved aside", "why=data at line 1 column"]).await;
    node.shut_down().await;

    // The settings: an activation nobody knows.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("settings.json"), format!(r#"{{"schema":1,"activation":"{MARK}"}}"#)).unwrap();
    let mut node = Node::start(dir, "Settings", working("x", "x", FakeInjector::paste()));
    node.wait(|e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
    log.wait_for(&["WARN", "settings.json could not be read; starting with the defaults", "why=data at line 1 column"]).await;
    node.shut_down().await;

    // A proxy the settings file has wrong.
    let mut broken = settings();
    broken.proxy.mode = voltip_core::ProxyMode::Manual;
    broken.proxy.server = Some(format!("{HOST} {MARK}"));
    let mut node = Node::start(dir_with(&broken), "Proxy", working("x", "x", FakeInjector::paste()));
    node.wait(|e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
    log.wait_for(&["WARN", "the proxy settings cannot be used; following the system's proxy", "field=\"proxy.server\""]).await;
    node.shut_down().await;

    log.keeps_out(&[MARK, HOST]);
}

/// An entry of the history that no longer parses is left out of what is shown.
#[tokio::test]
async fn a_broken_history_entry_is_left_out_without_its_text() {
    let log = log().await;
    let dir = dir_with(&settings());
    let path = dir.path().to_path_buf();
    let mut node = Node::start(dir, "History", working(&words("记下", ""), &words("记下", "。"), FakeInjector::paste()));
    node.take().await;
    let id = node.recorded();
    break_entries(&path);
    assert_eq!(HistoryReader::new(&path).entry(id).unwrap(), None, "the broken entry is not shown");
    log.wait_for(&["WARN", "history entry unreadable; left out", "error=data at line 1 column"]).await;
    node.shut_down().await;
    log.keeps_out(&[MARK, HOST]);
}

/// Make the mode of every stored entry one nobody knows.
fn break_entries(dir: &Path) {
    let db = rusqlite::Connection::open(dir.join("history.sqlite3")).unwrap();
    db.busy_timeout(STEP).unwrap();
    let changed = db.execute("UPDATE entries SET json = json_set(json, '$.outcome', ?1)", [MARK]).unwrap();
    assert_eq!(changed, 1);
}

/// Two devices over a relay: a pairing by code, a take and a text of the phone, a broken pairing.
#[tokio::test]
async fn a_pairing_and_what_the_phone_sends_name_the_devices_by_their_keys_only() {
    let log = log().await;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let (addr, _task) = RelayHandle::new(RelayConfig::default())
        .serve("127.0.0.1:0".parse().unwrap(), async move {
            let _ = stopped.await;
        })
        .await
        .unwrap();
    let over_relay = || Settings { relay_url: Some(format!("ws://{addr}/ws")), relay_enabled: true, ..settings() };
    let (desk_name, phone_name) = (words("", "的电脑"), words("", "的手机"));
    let mut desk = Node::start(dir_with(&over_relay()), &desk_name, working(&words("手机说", ""), &words("手机说", "。"), FakeInjector::paste()));
    let mut phone = Node::start(dir_with(&over_relay()), &phone_name, working("x", "x", FakeInjector::paste()));
    for node in [&mut desk, &mut phone] {
        node.wait(|e| matches!(e, CoreEvent::Relay(r) if r.state == voltip_transport::ConnectionState::Connected).then_some(())).await;
    }
    log.wait_for(&["INFO", "relay link up", "attempts=0"]).await;

    desk.send(CoreCommand::StartPairing).await;
    let shown = desk.wait_pairing(PairingState::WaitingForPeer).await;
    let code = shown.code.unwrap();
    phone.send(CoreCommand::JoinWithCode(code.clone())).await;
    desk.wait_pairing(PairingState::AwaitingVerification).await;
    phone.wait_pairing(PairingState::AwaitingVerification).await;
    desk.send(CoreCommand::ConfirmPairing).await;
    phone.send(CoreCommand::ConfirmPairing).await;
    desk.wait(|e| matches!(e, CoreEvent::Trusted(_)).then_some(())).await;
    let desktop = phone.wait(|e| if let CoreEvent::Trusted(d) = e { Some(d.clone()) } else { None }).await;
    log.wait_for(&["INFO", "pairing started", "way=\"show\""]).await;
    log.wait_for(&["INFO", "pairing started", "way=\"code\""]).await;
    log.wait_for(&["INFO", "device trusted", &format!("peer={}", desktop.public_key.fingerprint())]).await;
    log.wait_for(&["INFO", "settings in force", "paired=1"]).await;
    for node in [&mut desk, &mut phone] {
        node.wait(|e| match e {
            CoreEvent::Devices(list) if list.iter().any(|d| matches!(d.connection, DeviceConnection::Online)) => Some(()),
            _ => None,
        })
        .await;
    }

    phone.send(CoreCommand::PhoneTextSend { to: desktop.public_key, body: words("会议改到", ""), source: PhoneTextSource::Typed }).await;
    phone.wait(|e| matches!(e, CoreEvent::SentTexts(t) if t.first().is_some_and(|t| t.state.is_final())).then_some(())).await;
    log.wait_for(&["INFO", "text from the phone", "phone=", "chars="]).await;
    log.wait_for(&["INFO", "text from the phone handled", "phone=", "via=paste"]).await;
    log.wait_for(&["INFO", "text sent to the computer", "computer=", "chars="]).await;
    log.wait_for(&["INFO", "the computer answered a sent text", "state=delivered"]).await;

    phone.send(CoreCommand::PhoneTakeStart { to: desktop.public_key }).await;
    desk.wait_phase(|p| matches!(p, DictationPhase::Listening { ready: true, .. })).await;
    phone.send(CoreCommand::PhoneTakeStop).await;
    phone.wait(|e| matches!(e, CoreEvent::PhoneTake(Some(t)) if matches!(t.state, PhoneTakeState::Done { .. })).then_some(())).await;
    log.wait_for(&["INFO", "phone take started", "phone="]).await;
    log.wait_for(&["INFO", "take stopped", "source=\"phone\""]).await;
    log.wait_for(&["INFO", "phone take over", "outcome=done", "pasted=true", "sent_ms="]).await;

    // A pairing nobody finishes.
    desk.send(CoreCommand::StartPairing).await;
    let second = desk.wait_pairing(PairingState::WaitingForPeer).await.code.unwrap();
    desk.send(CoreCommand::CancelPairing).await;
    desk.wait(|e| matches!(e, CoreEvent::Pairing(s) if s.state.is_terminal()).then_some(())).await;
    log.wait_for(&["INFO", "pairing ended", "outcome=\"cancelled\""]).await;

    phone.shut_down().await;
    desk.shut_down().await;
    let _ = stop.send(());
    log.keeps_out(&[MARK, HOST, &digits(&code), &code.to_string(), &digits(&second), &second.to_string()]);
}

fn digits(code: &impl std::fmt::Display) -> String {
    code.to_string().chars().filter(char::is_ascii_digit).collect()
}

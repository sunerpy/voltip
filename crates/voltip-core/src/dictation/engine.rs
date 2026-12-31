//! The dictation state machine (docs/dictation.md §2, §11, §12).
//!
//! Single-threaded by construction: every transition happens on the core task, either from a
//! command (`start` / `stop` / `cancel`) or from an [`Internal`] notification that a spawned
//! task — the device open / close (blocking), the live decode worker, the pipeline, the live
//! injections, the auto-stop timer, the dwell timer — sends back tagged with the session it belongs
//! to. A notification for an older session is dropped, which is all the cancellation the pipeline
//! needs.
//!
//! The live preview (§11) is a second, optional path next to the recording: when something
//! recognises the take while it is spoken (the built-in service, a realtime model, the library's
//! streaming model), the capture's 16 kHz tap is decoded on a blocking thread ([`run_live`]) and
//! its partials land in `Listening.live`; on stop the text moves to `Processing.preview`. A
//! realtime model, or the built-in service in a streaming mode, whose words are not shown (§11.10)
//! still recognises the take, and the local model may show its own words from a second copy of the
//! tap ([`tee`]).
//!
//! Every recogniser's text is first brought to the configured Chinese script (§17): whole takes,
//! the live worker's partials / sentences / flush, and the `live_inject` remainder.
//!
//! The vocabulary (§16) wraps the text on its way: dictionary corrections right after the
//! recogniser (and for every `live_inject` sentence), the glossary for the recogniser and the
//! refiner, the replacement rules right before injection. Every run takes the snapshot current at
//! its `start`, and a vocabulary problem only ever falls back to the unmodified text.
//!
//! Scenes (§18): with a [`ForegroundProbe`] plugged in, `start` asks it (on a blocking thread, at
//! most [`ForegroundProbe::deadline`]) which application is in front before the device opens; the first
//! enabled scene matching it overrides the take's output mode, refine switch and style, language
//! and Chinese script, and gives the refiner an instruction. The take's context (app + scene)
//! rides on `DictationStatus.context` and into the history. No answer, no match: the globals.
//! A voice edit (§19) is a take of its own kind ([`TakeKind::Edit`]): the microphone records the
//! spoken instruction while the injector copies the foreground application's selection; once both
//! are here the instruction is recognised (script, dictionary — no rules), the refiner rewrites the
//! selection by it, and the injector pastes the result over the selection. Edit takes ignore the
//! output mode (always a whole take) and refuse to start without a refiner.
//!
//! A translation (§39.2, [`TakeKind::Translate`]) is a dictation whose clean-up always runs and
//! writes in the target language; a question (§39.3, [`TakeKind::Ask`]) reads the selection like a
//! voice edit when there is one, and its answer is shown or replaces the selection. While a take
//! records it can turn from one of the three into another ([`DictationEngine::retarget`], §39.4):
//! the capture, the recording and the timeline go on, only what happens to the text changes.
//!
//! The output mode (§12) decides where the final text comes from. `whole_take` (the default):
//! every failure on the live path degrades the preview and nothing else, the text comes from the
//! whole take. `streaming_final`: the flushed stream (committed sentences + tail) *is* the text and
//! the whole-take transcriber is skipped. `live_inject`: every committed sentence is pasted at once,
//! the flushed tail last. Both streaming modes fall back to the whole take — kept in full — when
//! the stream fails before the first sentence, and `live_inject` transcribes only the audio after
//! the last pasted sentence when it fails later, never pasting anything twice.

use std::collections::VecDeque;
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::JoinHandle;
use uuid::Uuid;

use super::archive::{self, ArchiveReport, ArchiveWriter, KeptLong};
use super::fallback::{ChainPolicy, FallbackRefiner, FallbackTranscriber, Link, QuotaLedger};
use super::insert_check::Expected;
use super::long::{self, EnergySegmenter};
use super::ports::{
    AskRoute, Asked, AsrNote, AudioSource, CLOSED_DONE_DWELL, CONFIRM_WITHIN, Capture, CaptureOptions, ClipboardCode, DWELL, DWELL_WITH_TEXT, DictationError,
    FocusFollow, FocusReader, FocusWatch, ForegroundApp, ForegroundProbe, GateCancel, InjectNote, Injection, Injector, InsertCheck, InsertGate, InsertSession,
    Inserted, LevelFrame, LivePcm, MAX_EDIT_SELECTION_CHARS, MAX_RECORDING, MIN_RECORDING, PARTIAL_THROTTLE, PCM_SAMPLE_RATE_HZ, PcmStream, Receipt, Recording,
    RefineContext, RefineHints, Refined, Refiner, Segment, Segmenter, SegmenterFactory, SelectionTiming, ServiceProbe, Settled, StreamEvent, StreamFinal,
    StreamingSession, StreamingTranscriber, SwitchReason, Transcriber, Transcript, TranslateInto, Translated, UnconfirmedWhy, Via, done_dwell, max_recording,
};
use super::redecode::RedecodeStreaming;
use super::tee;
use super::{
    DictationPhase, DictationStatus, FailureCode, LiveText, OutputMode, ProcessingStage, RefineFailure, SegmentProgress, SwitchRefusal, TakeKind, TakeTiming,
    inject_prefix, join_text,
};
use super::{steps, wav};
use crate::audio_cache::{KeptAudio, KeptStatus, NewRecording, RecordedDictionaries};
use crate::engines::{ChineseScript, EngineIssue, FallbackTarget, InjectMode, LivePlan, LiveSource, LiveSources, ResolvedEngines, SwitchedWindow};
use crate::history::{EditRecord, HistoryEntry, Outcome};
use crate::home::{HOME_CONVERSATION_KEEP, HOME_DEADLINE, HomeError, HomeFailure, HomeLink, HomeOutcome, HomeRequest, HomeRun};
use crate::hotkey::Modifier;
use crate::logged::{self, Told};
use crate::models::ModelManager;
use crate::presets::{CustomPreset, PresetId, TakePreset, resolve};
use crate::providers::{ProviderId, ServiceKind};
use crate::scenes::{AppRef, ContextSharing, LANGUAGE_AUTO, Scene, TakeContext, match_scene};
use crate::script::normalized;
use crate::settings::{RecordingSettings, RecordingSource};
use crate::usage::{AsrCall, MeteredRefiner, MeteredTranscriber, Metering, UsageOrigin};
use crate::vocabulary::{Vocabulary, VocabularyHits};

/// Builds the network clients for a resolved configuration. Called at startup and again whenever
/// the engine settings or a secret change.
pub type EngineFactory = Arc<dyn Fn(&ResolvedEngines) -> (Arc<dyn Transcriber>, Option<Arc<dyn Refiner>>) + Send + Sync>;

/// Everything the shell plugs into the core.
#[derive(Clone)]
pub struct DictationPorts {
    /// Microphone.
    pub audio: Arc<dyn AudioSource>,
    /// Text delivery.
    pub injector: Arc<dyn Injector>,
    /// ASR / refine client factory.
    pub factory: EngineFactory,
    /// Local model library (docs/dictation.md §10); `None` on shells without local models, which
    /// then report an empty library and refuse the model commands.
    pub models: Option<Arc<dyn ModelManager>>,
    /// Streaming recogniser for the live preview (docs/dictation.md §11); `None` on shells without
    /// one (the phone). Used only while `EngineSettings.local_preview` is on and the streaming model
    /// is installed (§11.10).
    pub streaming: Option<Arc<dyn StreamingTranscriber>>,
    /// Names the application in front when a take starts (docs/dictation.md §18.2); `None` on
    /// shells without one (the phone, the fakes): takes then run without a scene, as before.
    pub probe: Option<Arc<dyn ForegroundProbe>>,
    /// Lists a provider's models for the engines pane's 测试连接 (docs/dictation.md §3.3); `None`
    /// on shells without HTTP (the phone, the fakes): the probe then answers `unsupported`.
    pub service_probe: Option<Arc<dyn ServiceProbe>>,
    /// Cuts a long take into segments where the speech pauses (docs/dictation.md §22); `None`, or
    /// one that cannot run now, leaves it to the core's fallback ([`EnergySegmenter`]).
    pub segmenter: Option<Arc<dyn SegmenterFactory>>,
}

impl std::fmt::Debug for DictationPorts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DictationPorts").finish_non_exhaustive()
    }
}

/// What became of one `live_inject` piece (docs/dictation.md §12, §14.3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LivePiece {
    /// Pasted, or left on the clipboard ([`Injection::via`]).
    Delivered(Injection),
    /// Another window was in front: not pasted.
    Switched,
    /// The take was cancelled before the paste: not pasted.
    CalledOff,
}

impl LivePiece {
    /// How it was delivered, when it was.
    pub fn via(&self) -> Option<Via> {
        match self {
            Self::Delivered(injection) => Some(injection.via),
            Self::Switched | Self::CalledOff => None,
        }
    }
}

/// What the local model's session next to a hidden realtime stream or built-in service reports
/// (docs/dictation.md §11.10): only the pill uses it.
pub enum ShownEvent {
    /// The current sentence changed.
    Partial(String),
    /// A sentence was committed.
    Segment(Segment),
    /// It stopped following the audio.
    Degraded(Told),
    /// It flushed: the whole text it heard.
    Finished(String),
}

/// Notifications from spawned work back to the state machine.
pub enum Internal {
    /// The foreground probe answered, failed or ran out of time (docs/dictation.md §18.4): the
    /// take's scene is decided and the device opens next.
    Context {
        /// Session the probe was for.
        session: u64,
        /// The application in front, or `None` (no answer in time, an error, nothing nameable).
        app: Option<ForegroundApp>,
    },
    /// The device open finished (on a blocking thread).
    CaptureStarted {
        /// Session the open was for.
        session: u64,
        /// The running capture, or why it did not start.
        result: Result<Box<dyn Capture>, DictationError>,
        /// When the open returned: the take's timeline counts from it, not from when the core
        /// got to the message (docs/dictation.md §30.1).
        at: tokio::time::Instant,
    },
    /// The device close + PCM conversion finished (on a blocking thread).
    Stopped {
        /// Session.
        session: u64,
        /// The recording, or why the stop failed.
        result: Result<Recording, DictationError>,
    },
    /// The device delivered its first samples (from the audio thread).
    CaptureReady {
        /// Session.
        session: u64,
        /// When they arrived: a full queue delays the message, not the mark (docs/dictation.md
        /// §30.1). Samples that came while the device opened arrived when the open returned.
        at: tokio::time::Instant,
    },
    /// The streaming recogniser's current sentence changed (throttled to [`PARTIAL_THROTTLE`]).
    Partial {
        /// Session.
        session: u64,
        /// The current sentence so far.
        current: String,
    },
    /// The streaming recogniser committed a sentence at an endpoint.
    Segment {
        /// Session.
        session: u64,
        /// The sentence.
        segment: Segment,
    },
    /// The live preview stopped following the audio (open failed, tap overrun, decoder error,
    /// panic); the recording is unaffected. In a streaming output mode this is the signal to fall
    /// back to the whole take (docs/dictation.md §12).
    StreamDegraded {
        /// Session.
        session: u64,
        /// Why.
        reason: Told,
        /// Who wrote the stream's text so far (docs/dictation.md §3.5, §3.14): `live_inject` may
        /// have pasted some of it.
        served: Receipt,
    },
    /// The live worker finished (the capture closed): the flushed committed sentences and tail.
    StreamFinished {
        /// Session.
        session: u64,
        /// The flushed result, or why the flush failed.
        result: Result<StreamFinal, DictationError>,
        /// Who wrote the stream's text before the flush: the receipt when the flush failed after
        /// `live_inject` pasted sentences (docs/dictation.md §3.5).
        before: Receipt,
    },
    /// The take's live session says whose model its words come from (docs/dictation.md §11.10): a
    /// fallback model's stream standing in for the selected one (§3.5) names its own provider.
    LiveServed {
        /// Session.
        session: u64,
        /// The provider.
        provider: ProviderId,
    },
    /// The local model's session next to a realtime model or built-in service whose words are not
    /// shown
    /// (docs/dictation.md §11.10): what the pill shows, and nothing else.
    Shown {
        /// Session.
        session: u64,
        /// What it reports.
        event: ShownEvent,
    },
    /// `live_inject` (docs/dictation.md §12): one sentence's injection came back.
    LiveInjected {
        /// Session.
        session: u64,
        /// Which piece (in queue order).
        idx: usize,
        /// The outcome.
        result: Result<LivePiece, DictationError>,
    },
    /// `live_inject` degraded after some sentences were pasted: the whole-take transcriber's answer
    /// for the audio after the last of them.
    Remainder {
        /// Session.
        session: u64,
        /// The transcript, or why it failed.
        result: Result<Transcript, DictationError>,
    },
    /// Voice edit (docs/dictation.md §19): the selection copy finished (on a blocking thread).
    SelectionCopied {
        /// Session.
        session: u64,
        /// The selected text (`None`: nothing selected), or why it could not be read.
        result: Result<Option<String>, DictationError>,
    },
    /// A long take's recording thread cut a segment ending at sample `end` (docs/dictation.md §22).
    LongSegment {
        /// Session.
        session: u64,
        /// Where the segment ends, in samples from the start of the take.
        end: u64,
    },
    /// A long take's stream closed: how long the take is, the spans filled with silence because
    /// samples went missing, and a write error that left the file incomplete.
    LongClosed {
        /// Session.
        session: u64,
        /// The recording file.
        path: PathBuf,
        /// Samples recorded.
        total: u64,
        /// `[start, end)` spans of silence standing in for lost samples.
        gaps: Vec<(u64, u64)>,
        /// Why the file could not be written, if it could not.
        error: Option<String>,
        /// What the take's kept copy holds (docs/dictation.md §26.2), when it kept one.
        archive: Option<ArchiveReport>,
    },
    /// A kept long recording to be recognised again was cut into segments (docs/dictation.md
    /// §26.4): where they end, and the spans with no audio.
    RetakeCut {
        /// Session.
        session: u64,
        /// Where each segment ends.
        cuts: Vec<u64>,
        /// `[start, end)` spans with no audio.
        gaps: Vec<(u64, u64)>,
    },
    /// One segment of a long take came back from the recogniser.
    LongRecognized {
        /// Session.
        session: u64,
        /// Which segment.
        idx: usize,
        /// The transcript, or why it failed.
        result: Result<Transcript, DictationError>,
    },
    /// The recording reached its maximum length ([`max_recording`]).
    AutoStop {
        /// Session the timer was armed for.
        session: u64,
    },
    /// The pipeline moved to its next step.
    Stage {
        /// Session.
        session: u64,
        /// Step.
        stage: ProcessingStage,
        /// What the pill shows from here on in place of the preview (docs/dictation.md §11): what
        /// was recognised, then the text that goes out. `None` keeps what it shows.
        text: Option<String>,
    },
    /// The pipeline finished (ASR failure, or a result with the injection outcome).
    Finished {
        /// Session.
        session: u64,
        /// Result.
        result: Result<PipelineOutcome, DictationError>,
    },
    /// A home take's command came back from Home Assistant (docs/dictation.md §36), or the take
    /// failed before or while it was sent.
    HomeAnswered {
        /// Session.
        session: u64,
        /// The command and Home Assistant's answer, or why there is none. Boxed: the answer would
        /// make every notification this much larger.
        result: Result<Box<HomeTakeOutcome>, DictationError>,
    },
    /// A terminal state has been shown long enough.
    DwellOver {
        /// Session.
        session: u64,
    },
}

impl std::fmt::Debug for Internal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Context { session, app } => {
                f.debug_struct("Context").field("session", session).field("app", &app.as_ref().map(|a| a.app_id.as_str())).finish()
            }
            Self::CaptureStarted { session, result, .. } => f.debug_struct("CaptureStarted").field("session", session).field("ok", &result.is_ok()).finish(),
            Self::Stopped { session, result } => {
                f.debug_struct("Stopped").field("session", session).field("result", &result.as_ref().map(|r| r.duration_ms)).finish()
            }
            Self::CaptureReady { session, .. } => f.debug_struct("CaptureReady").field("session", session).finish(),
            // Preview text never reaches the log, like transcripts.
            Self::Partial { session, current } => f.debug_struct("Partial").field("session", session).field("chars", &current.chars().count()).finish(),
            Self::Segment { session, segment } => f.debug_struct("Segment").field("session", session).field("end_ms", &segment.end_ms).finish(),
            Self::StreamDegraded { session, reason, .. } => f.debug_struct("StreamDegraded").field("session", session).field("reason", &reason.logged).finish(),
            Self::StreamFinished { session, result, .. } => {
                f.debug_struct("StreamFinished").field("session", session).field("segments", &result.as_ref().map(|r| r.committed.len())).finish()
            }
            Self::LiveServed { session, provider } => f.debug_struct("LiveServed").field("session", session).field("provider", provider).finish(),
            // The local model's words never reach the log either.
            Self::Shown { session, event } => {
                let event = match event {
                    ShownEvent::Partial(_) => "partial",
                    ShownEvent::Segment(_) => "segment",
                    ShownEvent::Degraded(_) => "degraded",
                    ShownEvent::Finished(_) => "finished",
                };
                f.debug_struct("Shown").field("session", session).field("event", &event).finish()
            }
            Self::LiveInjected { session, idx, result } => {
                f.debug_struct("LiveInjected").field("session", session).field("idx", idx).field("result", &result.as_ref().map(LivePiece::via)).finish()
            }
            Self::Remainder { session, result } => {
                f.debug_struct("Remainder").field("session", session).field("result", &result.as_ref().map(|t| t.text.chars().count())).finish()
            }
            // The selection never reaches the log either: its length only.
            Self::SelectionCopied { session, result } => f
                .debug_struct("SelectionCopied")
                .field("session", session)
                .field("chars", &result.as_ref().map(|s| s.as_ref().map(|t| t.chars().count())).map_err(FailureCode::from))
                .finish(),
            Self::LongSegment { session, end } => f.debug_struct("LongSegment").field("session", session).field("end", end).finish(),
            Self::LongClosed { session, total, gaps, error, archive, .. } => f
                .debug_struct("LongClosed")
                .field("session", session)
                .field("total", total)
                .field("gaps", &gaps.len())
                .field("error", error)
                .field("kept_parts", &archive.as_ref().map(|a| a.manifest.parts))
                .finish(),
            Self::RetakeCut { session, cuts, gaps } => {
                f.debug_struct("RetakeCut").field("session", session).field("cuts", &cuts.len()).field("gaps", &gaps.len()).finish()
            }
            // Transcripts never reach the log: their length only.
            Self::LongRecognized { session, idx, result } => f
                .debug_struct("LongRecognized")
                .field("session", session)
                .field("idx", idx)
                .field("chars", &result.as_ref().map(|t| t.text.chars().count()))
                .finish(),
            Self::AutoStop { session } => f.debug_struct("AutoStop").field("session", session).finish(),
            Self::Stage { session, stage, .. } => f.debug_struct("Stage").field("session", session).field("stage", stage).finish_non_exhaustive(),
            // An edit result can contain the whole selection, and a provider error can echo it.
            Self::Finished { session, result } => f.debug_struct("Finished").field("session", session).field("ok", &result.is_ok()).finish(),
            // The command and Home Assistant's words never reach the log: lengths and the kind only.
            Self::HomeAnswered { session, result } => f.debug_struct("HomeAnswered").field("session", session).field("result", result).finish(),
            Self::DwellOver { session } => f.debug_struct("DwellOver").field("session", session).finish(),
        }
    }
}

/// What the pipeline produced once ASR succeeded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipelineOutcome {
    /// ASR text.
    pub raw_text: String,
    /// Text handed to the injector.
    pub text: String,
    /// The refiner ran and its output was used.
    pub refined: bool,
    /// ASR latency.
    pub asr_ms: u64,
    /// The model that recognised `raw_text`, when the pipeline recognised it itself (a whole take,
    /// an edit's instruction) and the client said (docs/dictation.md §3.5).
    pub asr_model: Option<String>,
    /// How the local engine recognised it, when worth telling (docs/dictation.md §29).
    pub asr_note: Option<AsrNote>,
    /// Whose model recognised `raw_text`, with `asr_model` (docs/dictation.md §3.14).
    pub asr_provider: Option<ProviderId>,
    /// Why a fallback model recognised it, with `asr_model`.
    pub asr_fallback: Option<SwitchReason>,
    /// Whether the pipeline's own recognition carried the glossary (docs/dictation.md §30.6);
    /// `None` when the pipeline recognised nothing itself.
    pub asr_glossary_sent: Option<bool>,
    /// Refine latency.
    pub refine_ms: Option<u64>,
    /// Refine skip / failure reason.
    pub refine_error: Option<String>,
    /// Its kind (docs/dictation.md §3.6).
    pub refine_failure: Option<RefineFailure>,
    /// Model the refiner reported.
    pub refine_model: Option<String>,
    /// Whose model wrote the clean-up, when a chain says (docs/dictation.md §3.14).
    pub refine_provider: Option<ProviderId>,
    /// Why a fallback model wrote it.
    pub refine_fallback: Option<SwitchReason>,
    /// Which dictionary entries and rules fired (docs/dictation.md §16.3).
    pub vocabulary: VocabularyHits,
    /// What became of the text.
    pub delivered: Delivered,
    /// What the insert check found after the paste (docs/dictation.md §28); `None` when none ran.
    pub check: Option<InsertCheck>,
    /// The spoken instruction and the selection a rewrite replaced: a voice edit's (docs/dictation.md
    /// §19), or a question's that asked for one (§39.3); `None` otherwise.
    /// Boxed: two strings would make every `Internal` notification this much larger.
    pub edit: Option<Box<EditRecord>>,
}

impl PipelineOutcome {
    /// The outcome of a take nobody spoke for (docs/dictation.md §39.11): `source`, translated into
    /// `text`. Nothing was recognised.
    fn unspoken(source: String, text: String, delivered: Delivered) -> Self {
        Self {
            raw_text: source,
            text,
            refined: true,
            asr_ms: 0,
            asr_model: None,
            asr_note: None,
            asr_provider: None,
            asr_fallback: None,
            asr_glossary_sent: None,
            refine_ms: None,
            refine_error: None,
            refine_failure: None,
            refine_model: None,
            refine_provider: None,
            refine_fallback: None,
            vocabulary: VocabularyHits::default(),
            delivered,
            check: None,
            edit: None,
        }
    }
}

/// What became of a pipeline's text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delivered {
    /// It went to the injector, or was kept from it: the injection outcome.
    Sent(Result<Injection, DictationError>),
    /// A question's answer (docs/dictation.md §39.3) or a selection's translation (§39.11): shown,
    /// neither typed nor copied.
    Shown {
        /// The question as it was asked (the dictionary's corrections applied); the selected text.
        question: String,
        /// The answer stopped at the model's output limit.
        truncated: bool,
        /// It is the selected text rewritten or translated, for the user to put in its place.
        replacement: bool,
        /// The language the selection was translated into.
        language: Option<String>,
    },
}

/// What a home take's run produced once Home Assistant answered (docs/dictation.md §36). `Debug`
/// shows the lengths and the kind of the answer, never the command or Home Assistant's words.
#[derive(Clone, PartialEq, Eq)]
pub struct HomeTakeOutcome {
    /// ASR text.
    pub raw_text: String,
    /// The command as it went to Home Assistant (the dictionary's corrections applied).
    pub text: String,
    /// ASR latency.
    pub asr_ms: u64,
    /// The recognition request carried the glossary (docs/dictation.md §30.6): never with an
    /// on-device model, whatever the home term pack holds.
    pub glossary_sent: bool,
    /// Home Assistant's answer and the conversation it belongs to.
    pub outcome: HomeOutcome,
}

impl std::fmt::Debug for HomeTakeOutcome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HomeTakeOutcome")
            .field("raw_chars", &self.raw_text.chars().count())
            .field("chars", &self.text.chars().count())
            .field("asr_ms", &self.asr_ms)
            .field("glossary_sent", &self.glossary_sent)
            .field("outcome", &self.outcome)
            .finish()
    }
}

/// What the runtime has to do after a transition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    /// Publish the new status. Boxed, like the entry: the effects stay small.
    Status(Box<DictationStatus>),
    /// Append to the history. Boxed: the entry is by far the largest effect.
    Record(Box<HistoryEntry>),
    /// Keep the take's recording in the audio cache (docs/dictation.md §26), before it is
    /// recognised. Boxed: it carries the whole WAV.
    Keep(Box<NewRecording>),
    /// What became of a kept recording's take: the entry made from it, or why there is none.
    Kept {
        /// The recording.
        recording: Uuid,
        /// Its status now.
        status: KeptStatus,
    },
}

/// A kept recording to recognise again ([`DictationEngine::retake`], docs/dictation.md §26).
pub struct Retake {
    /// Its id in the audio cache.
    pub recording: Uuid,
    /// Its audio.
    pub audio: RetakeAudio,
    /// Its length.
    pub duration_ms: u64,
    /// The application it was recorded in, when known.
    pub app: Option<AppRef>,
    /// What it was recorded for: a translation is translated again (docs/dictation.md §39.2),
    /// anything else is recognised as a dictation.
    pub kind: TakeKind,
    /// Other models than the settings', for this take only (§26.4; [`DictationEngine::clients_for`]).
    pub clients: Option<TakeClients>,
}

/// The recogniser and clean-up one take runs with instead of the engine's: a 重新识别 on other
/// models (docs/dictation.md §26.4). The settings and the engine's own clients stay as they are.
#[derive(Clone)]
pub struct TakeClients {
    /// The recogniser, behind its fallback chain.
    pub transcriber: Arc<dyn Transcriber>,
    /// The clean-up, when one is set up.
    pub refiner: Option<Arc<dyn Refiner>>,
    /// Whether the take cleans up, whatever its scene says; `None` follows the usual rules.
    pub refine: Option<bool>,
    /// The recognition model the history names when the client reports none.
    pub asr_model: String,
    /// The clean-up model the history names when the client reports none.
    pub refine_model: String,
    /// Whose recognition model `asr_model` is.
    pub asr_provider: ProviderId,
    /// Whose clean-up model `refine_model` is, when a clean-up is set up.
    pub refine_provider: Option<ProviderId>,
}

impl std::fmt::Debug for TakeClients {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TakeClients")
            .field("asr_model", &self.asr_model)
            .field("refine_model", &self.refine_model)
            .field("refiner", &self.refiner.is_some())
            .field("refine", &self.refine)
            .finish()
    }
}

/// The audio of a [`Retake`].
pub enum RetakeAudio {
    /// A take of up to two minutes: its WAV, recognised as a whole take.
    Wav(Vec<u8>),
    /// A long take's kept copy (§26.2): recognised in segments, as a long take is.
    Long(KeptLong),
}

impl std::fmt::Debug for Retake {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let audio = match &self.audio {
            RetakeAudio::Wav(wav) => format!("wav: {} bytes", wav.len()),
            RetakeAudio::Long(kept) => format!("long: {} parts", kept.manifest.parts),
        };
        f.debug_struct("Retake")
            .field("recording", &self.recording)
            .field("audio", &audio)
            .field("duration_ms", &self.duration_ms)
            .field("clients", &self.clients)
            .finish()
    }
}

/// The foreground probe asked at a take's start, until it answers (docs/dictation.md §18.4, §30.2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProbeWait {
    /// The device opens once it answered: a scene may change the output mode, or the take is a
    /// voice edit.
    First,
    /// The device opened at the press; the answer applies the scene and starts the live preview.
    Alongside,
}

/// When the steps of a take happened (docs/dictation.md §30.1), on the core's clock; made into a
/// [`TakeTiming`] when the take ends.
#[derive(Clone, Debug)]
struct TimingMarks {
    /// The start, on the core's clock and as Unix milliseconds.
    pressed: tokio::time::Instant,
    pressed_at: u64,
    device_open: Option<tokio::time::Instant>,
    first_audio: Option<tokio::time::Instant>,
    first_text: Option<tokio::time::Instant>,
    released: Option<tokio::time::Instant>,
    /// When the device was asked to stop: the end of the recording.
    stopped: Option<tokio::time::Instant>,
    /// The processing stages in order, each with when it began.
    stages: Vec<(ProcessingStage, tokio::time::Instant)>,
}

impl TimingMarks {
    fn new() -> Self {
        Self {
            pressed: tokio::time::Instant::now(),
            pressed_at: now_ms(),
            device_open: None,
            first_audio: None,
            first_text: None,
            released: None,
            stopped: None,
            stages: Vec::new(),
        }
    }

    /// Mark `slot` now, once.
    fn mark(slot: &mut Option<tokio::time::Instant>) {
        if slot.is_none() {
            *slot = Some(tokio::time::Instant::now());
        }
    }

    /// A processing stage began.
    fn stage(&mut self, stage: ProcessingStage) {
        if self.stages.last().is_none_or(|(last, _)| *last != stage) {
            self.stages.push((stage, tokio::time::Instant::now()));
        }
    }

    fn ms(from: tokio::time::Instant, to: tokio::time::Instant) -> u64 {
        u64::try_from(to.saturating_duration_since(from).as_millis()).unwrap_or(u64::MAX)
    }

    /// The timeline of a take that ends now: recognition is every stage up to the clean-up, the
    /// clean-up its stage, the insert its stage until now; a home take's wait for Home Assistant
    /// its stage (docs/dictation.md §36).
    fn finish(&self) -> TakeTiming {
        let now = tokio::time::Instant::now();
        let since = |at: Option<tokio::time::Instant>| at.map(|at| Self::ms(self.pressed, at));
        let (mut asr_ms, mut refine_ms, mut insert_ms, mut home_ms) = (0, None, 0, None);
        for (i, (stage, began)) in self.stages.iter().enumerate() {
            let ended = self.stages.get(i + 1).map_or(now, |(_, next)| *next);
            let ms = Self::ms(*began, ended);
            match stage {
                ProcessingStage::Transcribing | ProcessingStage::Finalizing => asr_ms += ms,
                ProcessingStage::Refining => *refine_ms.get_or_insert(0) += ms,
                ProcessingStage::Inserting => insert_ms += ms,
                ProcessingStage::Commanding => *home_ms.get_or_insert(0) += ms,
            }
        }
        // A device that delivered while it opened counts as open by its first samples: the steps of
        // the timeline never overlap.
        let device_open = match (self.device_open, self.first_audio) {
            (Some(open), Some(audio)) => Some(open.min(audio)),
            (open, _) => open,
        };
        TakeTiming {
            pressed_at: self.pressed_at,
            device_open_ms: since(device_open),
            first_audio_ms: since(self.first_audio),
            first_text_ms: since(self.first_text),
            released_ms: since(self.released),
            tail_ms: match (self.released, self.stopped) {
                (Some(released), Some(stopped)) => Self::ms(released, stopped),
                _ => 0,
            },
            asr_ms,
            refine_ms,
            insert_ms,
            home_ms,
            done_ms: Self::ms(self.pressed, now),
        }
    }
}

/// What the user asked for while the device was still opening.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Then {
    Stop,
    Cancel,
}

/// Where the microphone is. `Capture` is `Send` but not `Sync`, hence the mutex around it in the
/// engine (never contended: only the core task touches it).
enum Mic {
    Closed,
    /// `AudioSource::start` is running on a blocking thread.
    Opening {
        then: Option<Then>,
    },
    Open(Box<dyn Capture>),
    /// `Capture::stop` is running on a blocking thread.
    Stopping,
}

/// One text handed to the injector in `live_inject`: a committed sentence with its separator, the
/// flushed tail, the transcribed remainder, or the accumulated rest after a clipboard fallback.
#[derive(Clone, Debug)]
struct Piece {
    /// Queue position, `0`-based per run.
    idx: usize,
    /// What the injector gets (sentence + separator).
    text: String,
    /// Characters of the sentence itself (`Cancelled.injected_chars` counts these).
    chars: usize,
    /// Whether it still goes out (docs/dictation.md §14.3); a cancel decides it here.
    gate: InsertGate,
}

/// `live_inject` bookkeeping (docs/dictation.md §12): sentences go to the injector one at a time,
/// in order; a clipboard fallback or an injection error switches to accumulating the rest for one
/// final write.
#[derive(Default)]
struct LiveInject {
    /// Every sentence in order, as the recogniser wrote it: committed ones, then the tail or the
    /// remainder.
    segments: Vec<Segment>,
    /// The sentences as recognised, joined like a preview (`Done.raw_text`).
    raw_text: String,
    /// The sentences as pasted (after the dictionary and the rules), joined (`Done.text`).
    text: String,
    /// What the dictionary and the rules did to the sentences so far (docs/dictation.md §16.3).
    hits: VocabularyHits,
    /// Pieces waiting for the injector.
    queue: VecDeque<Piece>,
    /// The piece the injector has now.
    in_flight: Option<Piece>,
    next_idx: usize,
    /// Sentences pasted so far (`LiveText.injected`).
    pasted: usize,
    /// Characters pasted so far (`Cancelled.injected_chars`).
    pasted_chars: usize,
    /// The text copied at the end after sentences were typed ([`DictationPhase::Done`]'s `rest`).
    copied: Option<String>,
    /// Once a paste fell back to the clipboard (or failed): the text not pasted yet, written in
    /// one go at the end; `Some` from the fallback on.
    rest: Option<String>,
    /// The note the fallback came with (the history's clipboard reason).
    note: Option<InjectNote>,
    /// The final write of `rest` is with the injector.
    writing_rest: bool,
    /// The run's insert session (docs/dictation.md §14.3), from its first sentence on: one
    /// clipboard snapshot for the whole run, put back once at its end.
    session: Option<Arc<Mutex<Box<dyn InsertSession>>>>,
    /// A sentence found another window in front: no more pasting, the rest is copied at the end.
    switched: bool,
    /// The last sentence (tail / remainder) has been queued: when the queue drains the run is done.
    closing: bool,
    /// End of the last committed sentence, where the remainder starts.
    last_end_ms: u64,
    /// Committed sentences the worker reported (`Segment`), pasted or not: the flush repeats them
    /// and this index keeps them from being queued twice.
    seen: usize,
}

/// Where the selection of a voice edit (docs/dictation.md §19) or a question (§39.3) is.
enum SelectionState {
    /// Not copied yet: the copy waits for the hotkey's key to come up ([`SelectionTiming::AfterKeyUp`]).
    Pending,
    /// The injector is copying on a blocking thread.
    Copying,
    /// The original text and its length in Unicode scalar values.
    Ready { text: String, chars: usize },
    /// A question about nothing selected: no selection, one that could not be read, or a terminal
    /// in front, whose selection is not copied. A voice edit ends there instead.
    Absent,
}

/// The selection of a take that works on one: a voice edit's (docs/dictation.md §19) or a
/// question's (§39.3).
struct EditTake {
    /// The hotkey's modifiers the user may still hold when the copy chord goes out.
    held: Vec<Modifier>,
    selection: SelectionState,
    /// The foreground probe answered (or there is none): the terminal guard (§19.2) has had its
    /// say, so the copy chord may go out.
    app_known: bool,
    /// A copy was asked for before the probe answered; it goes out with the answer.
    copy_wanted: bool,
}

/// The message of an edit take refused for want of an LLM.
pub const EDIT_NEEDS_REFINE: &str = concat!("语音编辑需要 AI 服务，目前尚未配置。请在", crate::engines::models_page!("润色与问答模型"), "添加并设为当前");

/// The message of a translation refused for want of an LLM (docs/dictation.md §39.2).
pub const TRANSLATE_NEEDS_AI: &str = concat!("翻译需要 AI 服务，目前尚未配置。请在", crate::engines::models_page!("润色与问答模型"), "添加并设为当前");

/// The message of a selection the service translated into nothing (docs/dictation.md §39.11).
const SELECTION_TRANSLATION_EMPTY: &str = "没有得到译文，选中的文字未改动";

/// The message of a question refused for want of an LLM (docs/dictation.md §39.3).
pub const ASK_NEEDS_AI: &str = concat!("AI 助手需要 AI 服务，目前尚未配置。请在", crate::engines::models_page!("润色与问答模型"), "添加并设为当前");

/// The message of a translation the service answered with nothing (docs/dictation.md §39.2).
const TRANSLATION_EMPTY: &str = "没有得到译文";

/// The message of a translation over the built-in service's limit (docs/dictation.md §22, §39.2).
const TRANSLATION_TOO_LONG: &str = "文字过长，内置服务无法翻译";

/// Where one segment of a long take is (docs/dictation.md §22).
#[derive(Clone, Debug, PartialEq, Eq)]
enum SegmentText {
    /// Waiting for (another) try; `attempts` failed so far.
    Pending { attempts: u8 },
    /// Recognised (possibly nothing: silence).
    Done(String),
    /// Failed twice: the text says so.
    Failed,
}

/// One segment of a long take: `[start, end)` in samples, and its text.
#[derive(Clone, Debug)]
struct LongSegment {
    start: u64,
    end: u64,
    text: SegmentText,
}

/// Where a long take's audio is read from (docs/dictation.md §22, §26.4).
#[derive(Clone, Debug)]
enum LongSource {
    /// The take's recording file, as it is written; removed when the take ends.
    File(PathBuf),
    /// A kept recording in the audio cache, recognised again; the cache keeps it.
    Kept(Arc<KeptLong>),
}

/// A long take (docs/dictation.md §22): its recording file, the segments the recording thread cut
/// and their recognition.
struct LongTake {
    path: PathBuf,
    /// Where segments are read from: `path`, or a kept recording.
    source: LongSource,
    /// When the take started, Unix milliseconds.
    at_ms: u64,
    /// The take keeps a copy (docs/dictation.md §26.2): its recording thread writes one.
    archiving: bool,
    /// What the copy holds, once the recording thread finished.
    archive: Option<ArchiveReport>,
    /// The copy went to the audio cache ([`Effect::Keep`]).
    archive_kept: bool,
    /// Set when the take is over: a cut of a kept recording in progress stops.
    stop: Arc<AtomicBool>,
    segments: Vec<LongSegment>,
    /// The recording thread finished: the take's length and the spans filled with silence.
    closed: Option<(u64, Vec<(u64, u64)>)>,
    /// The file could not be written completely.
    error: Option<String>,
    /// The segment with the recogniser, and its task.
    in_flight: Option<(usize, JoinHandle<()>)>,
    /// Segments are recognised: from the start in a whole take; in a streaming take only once it
    /// fell back (its text comes from the stream otherwise).
    recognizing: bool,
    /// Where the text starts (samples): `0`, or where a `live_inject` take's pasted sentences
    /// ended when it fell back after pasting some.
    from: u64,
    /// The take was routed to its file at the stop: the text is put together once the last
    /// segment is back.
    finishing: bool,
    asr_ms: u64,
    /// Why the last failed try failed: the take's error when no segment was recognised.
    last_error: Option<DictationError>,
}

impl LongTake {
    /// Segments done / cut so far.
    fn progress(&self) -> SegmentProgress {
        let done = self.segments.iter().filter(|s| !matches!(s.text, SegmentText::Pending { .. })).count();
        SegmentProgress { done: u32::try_from(done).unwrap_or(u32::MAX), total: u32::try_from(self.segments.len()).unwrap_or(u32::MAX) }
    }

    /// The take ran past its in-memory part (known once the recording thread closed).
    fn is_long(&self) -> bool {
        self.closed.as_ref().is_some_and(|(total, _)| *total > long::IN_MEMORY)
    }

    /// The take is past its in-memory part already: a cut beyond it arrived, or it closed long.
    /// Before that nothing is recognised — a take that stops within two minutes is a short take,
    /// and its segments would have been recognised for nothing. A kept recording is recognised
    /// whatever its length.
    fn past_in_memory(&self) -> bool {
        matches!(self.source, LongSource::Kept(_)) || self.is_long() || self.segments.last().is_some_and(|s| s.end > long::IN_MEMORY)
    }
}

/// One run's output-mode state (docs/dictation.md §12), reset by `start`.
struct Take {
    /// The mode resolved at `start`.
    requested: OutputMode,
    /// The mode the run is on now: `requested`, or `WholeTake` after the stream failed before its
    /// first sentence.
    mode: OutputMode,
    /// Why the streaming path was abandoned or cut short (`Done.live_error`); only recorded when a
    /// streaming mode was requested.
    live_error: Option<String>,
    /// Why the take failed, for its last line in the log: the kind, never the words.
    failure: Option<String>,
    /// The live worker will report (`StreamFinished` / `StreamDegraded`) — it was spawned and has
    /// not reported yet.
    worker_pending: bool,
    /// The take's live sources, decided when the device opened (docs/dictation.md §11.10): what
    /// recognises the take while it is spoken and whose words the pill shows.
    live_plan: LivePlan,
    /// The provider whose words the pill shows when they are the service's, as its session says
    /// (`Internal::LiveServed`): the selected one until a fallback model's stream says otherwise.
    live_provider: Option<ProviderId>,
    /// Set when the take is cancelled while listening: the live worker then ends without its flush,
    /// so nothing more of a take the person abandoned reaches a recogniser (docs/dictation.md §11.8).
    live_cancelled: Arc<AtomicBool>,
    /// The recording, once `Stopped` arrived (the streaming modes hold it until the flush).
    recording: Option<Recording>,
    /// The flushed stream, once `StreamFinished` arrived (held until the recording).
    flushed: Option<StreamFinal>,
    /// When `stop` was called (`asr_ms` of the streaming modes = finalisation time).
    finalize_started: Option<Instant>,
    /// `asr_ms` once the streaming text is complete.
    asr_ms: u64,
    inject: LiveInject,
    /// The dictionary / rules snapshot this run uses from start to finish (docs/dictation.md §16.3),
    /// with the scene's terms.
    vocabulary: Arc<Vocabulary>,
    /// The snapshot without a scene's terms: what the take goes back to when it turns into another
    /// kind (docs/dictation.md §39.4).
    base_vocabulary: Arc<Vocabulary>,
    /// The device was asked to open: what the take records and how it is recognised is settled, a
    /// scene's or another kind's output mode no longer changes it.
    opened: bool,
    /// A translation's target language, as it stood when the recording ended (docs/dictation.md
    /// §39.2); `None` while it may still change.
    translate_target: Option<String>,
    /// The scene list this run matches against (docs/dictation.md §18), taken at `start`.
    scenes: Arc<Vec<Scene>>,
    /// The engines' preset and the custom presets (docs/dictation.md §21), taken at `start`: a
    /// preset switched or edited mid-take applies from the next one.
    preset: PresetId,
    presets: Arc<Vec<CustomPreset>>,
    /// The engines' output language (docs/dictation.md §21.7), taken at `start` like the preset.
    output_language: Option<String>,
    /// What of the context may go to the refiner, taken at `start`.
    sharing: ContextSharing,
    /// The application in front when the run started, once the probe answered.
    app: Option<ForegroundApp>,
    /// The scene the run matched; its overrides apply to this run only.
    scene: Option<Scene>,
    /// The selection of a voice edit (docs/dictation.md §19) or a question (§39.3); `None` for the
    /// other takes.
    edit: Option<EditTake>,
    /// The injector is copying a selection for this take. A question that turned into something
    /// else and back takes that copy instead of asking for another.
    copying: bool,
    /// A question's recording or text, until its selection is settled too (docs/dictation.md §39.3).
    question: Option<PipelineInput>,
    /// A home take's Home Assistant, taken at `start` (docs/dictation.md §36): the command goes
    /// there; `None` for the other takes.
    home: Option<HomeLink>,
    /// Where this take's audio comes from instead of the microphone: a paired phone
    /// (docs/dictation.md §20, [`super::remote::RemoteFeed`]).
    source: Option<Arc<dyn AudioSource>>,
    /// The capture was asked for a long take's stream (docs/dictation.md §22).
    long_requested: bool,
    /// The long take's file and segments, once its recording thread runs.
    long: Option<LongTake>,
    /// Who wrote the take's latest text, as the client that produced it reported it
    /// (docs/dictation.md §3.5, §3.14): the stream that pasted or flushed sentences, the remainder,
    /// the last recognised segment of a long take. The history records it.
    served_asr: Receipt,
    /// The weightiest backend note of the text the pipeline did not recognise itself (a long
    /// take's segments, the remainder; docs/dictation.md §29). The history records it.
    served_asr_note: Option<AsrNote>,
    /// The take's recording in the audio cache (docs/dictation.md §26) until the take ends: what
    /// became of it is reported then ([`Effect::Kept`]).
    kept: Option<Uuid>,
    /// The take recognises a kept recording again ([`DictationEngine::retake`]).
    retake: bool,
    /// The clients it runs with instead of the engine's (a 重新识别 on other models, §26.4).
    clients: Option<TakeClients>,
    /// The built-in clean-up closed while the take was recorded (docs/dictation.md §3.19), so there
    /// is no refiner any more: the take says that, not that none was set up.
    refine_closed: bool,
    /// Where the take comes from, for the usage record (docs/dictation.md §27): this device, a
    /// paired phone, a kept recording.
    origin: UsageOrigin,
    /// What the take does when the window in front changed (docs/dictation.md §14.3), taken at
    /// `start`.
    switched_window: SwitchedWindow,
    /// How the take's text goes out (`EngineSettings.inject`), taken at `start`: a take that only
    /// copies has no window to check.
    inject_mode: InjectMode,
    /// The gate of the take's text while a pipeline delivers it (a whole take, a long take, a
    /// voice edit): a cancel decides there whether it still goes out.
    gate: Option<InsertGate>,
    /// The foreground probe asked at the start, until it answered (docs/dictation.md §30.2).
    probe: Option<ProbeWait>,
    /// The capture's live tap while the live preview waits for the probe's answer (§30.2): the
    /// preview runs with the take's scene, whose language and terms only the answer tells. A tap is
    /// `Send` but not `Sync`, hence the mutex (never contended: only the core task touches it).
    live_tap: Mutex<Option<Box<dyn LivePcm>>>,
    /// When the take's steps happened (docs/dictation.md §30.1).
    timing: TimingMarks,
}

impl Take {
    fn new(requested: OutputMode, vocabulary: Arc<Vocabulary>, scenes: Arc<Vec<Scene>>, sharing: ContextSharing) -> Self {
        Self::with_presets(requested, vocabulary, scenes, (PresetId::default(), Arc::new(Vec::new())), sharing)
    }

    fn with_presets(
        requested: OutputMode,
        vocabulary: Arc<Vocabulary>,
        scenes: Arc<Vec<Scene>>,
        (preset, presets): (PresetId, Arc<Vec<CustomPreset>>),
        sharing: ContextSharing,
    ) -> Self {
        Self {
            requested,
            mode: requested,
            live_error: None,
            failure: None,
            worker_pending: false,
            live_plan: LivePlan::default(),
            live_provider: None,
            live_cancelled: Arc::new(AtomicBool::new(false)),
            recording: None,
            flushed: None,
            finalize_started: None,
            asr_ms: 0,
            inject: LiveInject::default(),
            base_vocabulary: vocabulary.clone(),
            vocabulary,
            opened: false,
            translate_target: None,
            scenes,
            preset,
            presets,
            output_language: None,
            sharing,
            app: None,
            scene: None,
            edit: None,
            copying: false,
            question: None,
            home: None,
            source: None,
            long_requested: false,
            long: None,
            served_asr: Receipt::default(),
            served_asr_note: None,
            kept: None,
            retake: false,
            clients: None,
            refine_closed: false,
            origin: UsageOrigin::ThisDevice,
            switched_window: SwitchedWindow::default(),
            inject_mode: InjectMode::default(),
            gate: None,
            probe: None,
            live_tap: Mutex::new(None),
            timing: TimingMarks::new(),
        }
    }

    /// Milliseconds since `stop`.
    fn finalize_ms(&self) -> u64 {
        self.finalize_started.map_or(0, |t| u64::try_from(t.elapsed().as_millis()).unwrap_or(u64::MAX))
    }
}

/// The state machine plus the ports it drives.
pub struct DictationEngine {
    audio: Arc<dyn AudioSource>,
    /// The configuration [`DictationEngine::transcriber`] and [`DictationEngine::refiner`] were
    /// built from ([`DictationEngine::configure`]).
    engines: ResolvedEngines,
    transcriber: Arc<dyn Transcriber>,
    refiner: Option<Arc<dyn Refiner>>,
    injector: Arc<dyn Injector>,
    /// The dictation hotkey is down, as the runtime says at its edges ([`DictationEngine::set_key_held`]):
    /// on X11 its grab takes every key event, so 边说边输入 holds its sentences until it is up.
    key_held: bool,
    /// The key whose press ended the take is still down, as the runtime says at its edges
    /// ([`DictationEngine::set_end_key_down`]): the take's text waits for it.
    end_key: watch::Sender<bool>,
    factory: EngineFactory,
    streaming: Option<Arc<dyn StreamingTranscriber>>,
    /// `ResolvedEngines::live_sources()` of the last configuration (docs/dictation.md §11.10): what
    /// the next start can recognise the take with while it is spoken, and what the pill shows.
    live: LiveSources,
    /// `EngineSettings.output_mode` of the last configuration; resolved per run at `start`.
    output_mode: OutputMode,
    /// The last configuration recognises on a local model that takes whole recordings only
    /// ([`ResolvedEngines::whole_take_model`], docs/dictation.md §10.10): every run is a whole take.
    whole_take_model: bool,
    /// `EngineSettings.switched_window` of the last configuration (docs/dictation.md §14.3).
    switched_window: SwitchedWindow,
    /// `EngineSettings.inject` of the last configuration.
    inject_mode: InjectMode,
    /// `EngineSettings.insert_check` of the last configuration (docs/dictation.md §28).
    insert_check: bool,
    /// The shell shows result cards (docs/dictation.md §28; set by the runtime).
    result_cards: bool,
    /// `EngineSettings.result_cards_stay` of the last configuration (§28).
    result_cards_stay: bool,
    /// `EngineSettings.follow_edits` of the last configuration (docs/dictation.md §35.10).
    follow_edits: bool,
    /// The control of the last written paste, kept for 自动跟踪输入框里的修改 until the runtime takes
    /// it or the engine drops it, and the generation deliveries keep under: every configuration
    /// and every new take starts a new one ([`DictationEngine::drop_follow`]).
    follow_slot: Arc<FollowSlot>,
    /// `EngineSettings.done_dwell_ms` of the last configuration (docs/dictation.md §2).
    done_dwell_ms: u32,
    /// The dwell of the result card on screen while it stays (§28): armed when the setting is
    /// switched off; `None` when no card stays.
    pinned: Option<Duration>,
    levels: broadcast::Sender<LevelFrame>,
    internal: mpsc::Sender<Internal>,
    status: DictationStatus,
    mic: Mutex<Mic>,
    /// The one armed timer: auto-stop while listening, dwell in a terminal state.
    timer: Option<JoinHandle<()>>,
    /// The pipeline task while `Processing`; aborted on cancel so a cancelled run never injects.
    pipeline: Option<JoinHandle<()>>,
    language: Option<String>,
    /// `EngineSettings.chinese_script` of the last configuration (docs/dictation.md §17).
    chinese_script: ChineseScript,
    /// `EngineSettings.output_language` of the last configuration (docs/dictation.md §21.7).
    output_language: Option<String>,
    /// `Settings.translate_target` (docs/dictation.md §39.2; set by the runtime): the language of
    /// the translations whose recording has not ended yet.
    translate_target: String,
    /// What a selected text in that language already is translated into (§39.11).
    translate_other: String,
    /// The translation of a selection the last take showed (§39.11), until another take ended or the
    /// user closed it: the same text selected again is replaced by it.
    translation: Option<ShownTranslation>,
    refine_enabled: bool,
    /// `EngineSettings.refine_preset` of the last configuration (docs/dictation.md §21).
    refine_preset: PresetId,
    asr_model: String,
    refine_model: String,
    /// The selected providers of the last configuration: whose models the history names when the
    /// clients report none (docs/dictation.md §3.14).
    asr_provider: ProviderId,
    refine_provider: Option<ProviderId>,
    recording_ms: u64,
    take: Take,
    /// The compiled dictionary and rules the next run takes (replaced by the runtime on every change).
    vocabulary: Arc<Vocabulary>,
    /// The foreground probe (docs/dictation.md §18.2), when the shell has one.
    probe: Option<Arc<dyn ForegroundProbe>>,
    /// The scenes the next run matches against (replaced by the runtime on every change).
    scenes: Arc<Vec<Scene>>,
    /// The custom presets the next run resolves its preset against (replaced by the runtime on
    /// every change).
    presets: Arc<Vec<CustomPreset>>,
    /// `Settings.context_sharing` for the next run.
    context_sharing: ContextSharing,
    /// `Settings.pinned_scene`: the scene a take runs with where no foreground probe picks one.
    pinned_scene: Option<Uuid>,
    /// `Settings.microphone`: the device the microphone port opens (`None` = the default).
    microphone: Option<String>,
    /// `Settings.recording` (docs/dictation.md §22): a dictation take's source and length.
    recording: RecordingSettings,
    /// Cuts long takes where the speech pauses (the shell's), when there is one.
    segmenter: Option<Arc<dyn SegmenterFactory>>,
    /// Where long takes' recording files go (`<data_dir>/recordings`, set by the runtime); `None`:
    /// a long take ends at its in-memory part.
    recordings: Option<PathBuf>,
    /// Which models ran out of quota (docs/dictation.md §3.5): shared by every client built, so it
    /// outlives a configuration change.
    quota: QuotaLedger,
    /// Who this device is to the built-in service and where the usage goes (docs/dictation.md
    /// §27; set by the runtime): every client built is metered with it.
    metering: Option<Metering>,
    /// Keep the recordings of the takes that start from now on in the audio cache
    /// (docs/dictation.md §26; set by the runtime).
    keep_audio: bool,
    /// Long takes that ended before their recording thread did, by their recording file: what
    /// becomes of their copy once it reports (docs/dictation.md §26.3).
    orphans: Vec<Orphan>,
    /// The user's Home Assistant for the home takes that start from now on (docs/dictation.md
    /// §36; set by the runtime); `None` refuses them.
    home: Option<HomeLink>,
    /// The home term pack (§36; set by the runtime after each name sync): in front of the
    /// dictionary's terms in a home take's glossary.
    home_terms: Arc<Vec<String>>,
    /// The conversation Home Assistant's last answer belongs to, and when it came (the tokio
    /// clock): a home take carries it on within [`HOME_CONVERSATION_KEEP`].
    home_conversation: Option<(String, tokio::time::Instant)>,
}

/// The message of a home take refused for want of a Home Assistant (docs/dictation.md §36): no
/// address or no token is saved, or the shell reaches none.
pub const HOME_NEEDS_SETUP: &str = "没有设置 Home Assistant";

/// A long take that ended while its recording thread still ran.
struct Orphan {
    path: PathBuf,
    /// Keep its copy (a long take cancelled or failed): under this id, with this status.
    keep: Option<OrphanKeep>,
}

struct OrphanKeep {
    id: Uuid,
    at_ms: u64,
    app: Option<AppRef>,
    kind: TakeKind,
    status: KeptStatus,
}

/// Why a scene's streaming output mode could not be honoured (docs/dictation.md §18.4); the take
/// runs as a whole take and `Done.live_error` says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SceneFallback {
    /// Nothing recognises the take while it is spoken: the live switches are off or the local model
    /// is not downloaded.
    NotReady,
    /// A fallback model taking whole recordings stands in for the realtime model (§3.5).
    StandIn,
    /// A fallback model, of any kind, stands in for the built-in service (§3.5, 2026-11-24).
    BuiltInStandIn,
    /// This shell has no streaming recogniser.
    NoStreaming,
    /// The local model in use takes whole recordings only (MedASR, docs/dictation.md §10.10).
    WholeTakeModel,
}

/// The history's note for [`SceneFallback`], naming the mode the scene asks for.
fn scene_mode_fallback(requested: OutputMode, why: SceneFallback) -> String {
    let mode = if requested == OutputMode::LiveInject { "「边说边输入」" } else { "「边说边识别」" };
    let reason = match why {
        SceneFallback::NotReady => "说话时没有识别结果（实时预览已关闭或「实时预览」模型未下载）",
        SceneFallback::StandIn => "当前使用的备用模型只能整段识别",
        SceneFallback::BuiltInStandIn => "当前由备用模型代替内置服务",
        SceneFallback::NoStreaming => "此设备不支持实时识别",
        SceneFallback::WholeTakeModel => "当前的本地模型只能整段识别",
    };
    format!("场景要求{mode}，但{reason}，本次按整段输出处理")
}
/// The same, on a shell without a streaming recogniser.
/// `Done.live_error` of a stream that ended without any text (docs/dictation.md §12).
const EMPTY_STREAM: &str = "实时识别未得到文本";

impl std::fmt::Debug for DictationEngine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mic = match &*self.mic.lock() {
            Mic::Closed => "closed",
            Mic::Opening { .. } => "opening",
            Mic::Open(_) => "open",
            Mic::Stopping => "stopping",
        };
        f.debug_struct("DictationEngine")
            .field("status", &self.status)
            .field("mic", &mic)
            .field("live", &self.live_enabled())
            .field("mode", &self.take.mode)
            .field("scene", &self.take.scene.as_ref().map(|s| s.id))
            .finish_non_exhaustive()
    }
}

/// Capacity of the internal notification queue.
const INTERNAL_QUEUE: usize = 32;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)).unwrap_or(0)
}

/// The clients for `engines` (docs/dictation.md §3.5): the factory's for the selected services,
/// behind a fallback chain when fallback models run — the factory builds each fallback model's
/// client from the configuration as if that model were selected
/// ([`ResolvedEngines::with_candidate`]). Every chain shares `quota`.
/// With `meter` (docs/dictation.md §27) the factory finds it in [`ResolvedEngines::metering`] (the
/// built-in service's clients send its headers), and each client of a chain is wrapped as its own
/// provider's ([`MeteredTranscriber`], [`MeteredRefiner`]): the model that answered is the one
/// recorded. The local speech service builds its clients the same way (docs/dictation.md §23).
pub fn engine_clients(
    factory: &EngineFactory,
    engines: &ResolvedEngines,
    quota: &QuotaLedger,
    meter: Option<&Metering>,
) -> (Arc<dyn Transcriber>, Option<Arc<dyn Refiner>>) {
    let metered;
    let engines = match meter {
        Some(meter) => {
            let mut view = engines.clone();
            view.metering = Some(meter.clone());
            metered = view;
            &metered
        }
        None => engines,
    };
    let asr_port = |port: Arc<dyn Transcriber>, provider: ProviderId, model: &str| -> Arc<dyn Transcriber> {
        match meter {
            Some(meter) => Arc::new(MeteredTranscriber::new(port, provider, meter.clone()).with_model(model)),
            None => port,
        }
    };
    let llm_port = |port: Arc<dyn Refiner>, provider: ProviderId, model: &str| -> Arc<dyn Refiner> {
        match meter {
            Some(meter) => Arc::new(MeteredRefiner::new(port, provider, meter.clone()).with_model(model)),
            None => port,
        }
    };
    let (transcriber, refiner) = factory(engines);
    let transcriber = asr_port(transcriber, engines.asr_provider, &engines.asr_model);
    let refiner = refiner.map(|port| llm_port(port, engines.llm_provider.unwrap_or_default(), &engines.refine_model));
    let asr: Vec<&FallbackTarget> = engines.asr_fallback.targets().collect();
    let transcriber = match &engines.asr_fallback.selected {
        Some(selected) if !asr.is_empty() => {
            let mut links = vec![Link { key: selected.clone(), port: transcriber }];
            links.extend(asr.into_iter().map(|target| Link {
                key: target.key.clone(),
                port: asr_port(factory(&engines.with_candidate(ServiceKind::Asr, target)).0, target.provider, &target.key.model),
            }));
            Arc::new(FallbackTranscriber::new(links, quota.clone(), ChainPolicy::asr(engines.asr_fallback.on_outage))) as Arc<dyn Transcriber>
        }
        _ => transcriber,
    };
    let llm: Vec<&FallbackTarget> = engines.refine_fallback.targets().collect();
    let refiner = match (refiner, &engines.refine_fallback.selected) {
        (Some(refiner), Some(selected)) if !llm.is_empty() => {
            let mut links = vec![Link { key: selected.clone(), port: refiner }];
            links.extend(llm.into_iter().filter_map(|target| {
                factory(&engines.with_candidate(ServiceKind::Llm, target))
                    .1
                    .map(|port| Link { key: target.key.clone(), port: llm_port(port, target.provider, &target.key.model) })
            }));
            Some(Arc::new(FallbackRefiner::new(links, quota.clone(), ChainPolicy::refine(engines.refine_fallback.on_outage))) as Arc<dyn Refiner>)
        }
        (refiner, _) => refiner,
    };
    (transcriber, refiner)
}

/// Whether a take of `kind` records the same whatever scene the application in front matches
/// (docs/dictation.md §30.2), so its device may open while the foreground probe still runs: a
/// dictation, while no enabled scene may change the output mode (which decides the capture of a
/// phone's take and the streaming path of every take). An explicit glossary selection waits for
/// the probe on both dictation and translation: a short release must not leak the defaults to the
/// service while a matching scene is still being resolved. A question may turn into either before
/// the probe answers (§39.4). A voice edit waits for its terminal check (§19.2).
pub fn capture_independent_of_scene(scenes: &[Scene], kind: TakeKind) -> bool {
    match kind {
        TakeKind::Dictation | TakeKind::Translate | TakeKind::Ask => !scenes.iter().any(|scene| {
            scene.enabled && (!scene.overrides.dictionary_ids.is_empty() || (kind == TakeKind::Dictation && scene.overrides.output_mode.is_some()))
        }),
        TakeKind::Edit | TakeKind::Home | TakeKind::TranslateSelection => false,
    }
}

/// Stop a capture nobody wants any more (device release), off the core task.
fn release(capture: Box<dyn Capture>) {
    tokio::task::spawn_blocking(move || {
        if let Err(e) = capture.stop() {
            tracing::debug!(failure = %logged::failure(&e), "discarded capture did not stop cleanly");
        }
    });
}

impl DictationEngine {
    /// The injector the takes deliver through; a phone's text uses it too (docs/dictation.md §20.6).
    pub fn injector(&self) -> Arc<dyn Injector> {
        self.injector.clone()
    }

    /// The foreground probe the shell plugged in, if any (a paste from the history checks the
    /// front window with it, `crate::paste`).
    pub fn probe(&self) -> Option<Arc<dyn ForegroundProbe>> {
        self.probe.clone()
    }

    /// Build the engine; `levels` receives every level frame while a capture runs. The returned
    /// receiver must be polled by the owner and fed back through [`DictationEngine::on_internal`].
    pub fn new(ports: DictationPorts, engines: &ResolvedEngines, levels: broadcast::Sender<LevelFrame>) -> (Self, mpsc::Receiver<Internal>) {
        Self::metered(ports, engines, levels, None)
    }

    /// [`DictationEngine::new`] whose clients are metered with `metering` (docs/dictation.md §27),
    /// from the first take on and after every configuration change.
    pub fn metered(
        ports: DictationPorts,
        engines: &ResolvedEngines,
        levels: broadcast::Sender<LevelFrame>,
        metering: Option<Metering>,
    ) -> (Self, mpsc::Receiver<Internal>) {
        let (tx, rx) = mpsc::channel(INTERNAL_QUEUE);
        let quota = QuotaLedger::default();
        let (transcriber, refiner) = engine_clients(&ports.factory, engines, &quota, metering.as_ref());
        let engine = Self {
            audio: ports.audio,
            engines: engines.clone(),
            transcriber,
            refiner,
            injector: ports.injector,
            factory: ports.factory,
            streaming: ports.streaming,
            live: engines.live_sources(),
            output_mode: engines.output_mode,
            whole_take_model: engines.whole_take_model(),
            switched_window: engines.switched_window,
            inject_mode: engines.inject,
            insert_check: engines.insert_check,
            result_cards: false,
            result_cards_stay: engines.result_cards_stay,
            follow_edits: engines.follow_edits,
            follow_slot: Arc::default(),
            done_dwell_ms: engines.done_dwell_ms,
            pinned: None,
            levels,
            internal: tx,
            status: DictationStatus::default(),
            mic: Mutex::new(Mic::Closed),
            timer: None,
            pipeline: None,
            language: engines.language.clone(),
            chinese_script: engines.chinese_script,
            output_language: engines.output_language.clone(),
            translate_target: crate::settings::DEFAULT_TRANSLATE_TARGET.to_owned(),
            translate_other: "zh".to_owned(),
            translation: None,
            refine_enabled: engines.refine_enabled,
            refine_preset: engines.refine_preset,
            asr_model: engines.asr_model.clone(),
            refine_model: engines.refine_model.clone(),
            asr_provider: engines.asr_provider,
            refine_provider: engines.llm_provider,
            recording_ms: 0,
            take: Take::new(OutputMode::WholeTake, Arc::new(Vocabulary::empty()), Arc::new(Vec::new()), ContextSharing::default()),
            vocabulary: Arc::new(Vocabulary::empty()),
            probe: ports.probe,
            scenes: Arc::new(Vec::new()),
            presets: Arc::new(Vec::new()),
            context_sharing: ContextSharing::default(),
            pinned_scene: None,
            microphone: None,
            recording: RecordingSettings::default(),
            segmenter: ports.segmenter,
            recordings: None,
            quota,
            metering,
            keep_audio: false,
            orphans: Vec::new(),
            key_held: false,
            end_key: watch::Sender::new(false),
            home: None,
            home_terms: Arc::new(Vec::new()),
            home_conversation: None,
        };
        engine.warm_streaming(engine.output_mode);
        engine.warm_transcriber();
        (engine, rx)
    }

    /// The compiled dictionary and rules for the runs that start from now on (docs/dictation.md
    /// §16); a run already going keeps the snapshot it started with.
    pub fn set_vocabulary(&mut self, vocabulary: Arc<Vocabulary>) {
        self.vocabulary = vocabulary;
    }

    /// The immutable dictionary that this take actually started with.
    pub(crate) fn take_dictionary_id(&self) -> Option<uuid::Uuid> {
        self.take.vocabulary.dictionary_id
    }

    pub(crate) fn vocabulary(&self) -> Arc<Vocabulary> {
        self.vocabulary.clone()
    }

    pub(crate) fn take_additional_ids(&self) -> &[uuid::Uuid] {
        &self.take.vocabulary.additional_ids
    }

    pub(crate) fn take_linked_dictionaries(&self) -> Option<RecordedDictionaries> {
        let scene = self.take.scene.as_ref().filter(|s| !s.overrides.dictionary_ids.is_empty())?;
        let ids = self.take_dictionary_id().into_iter().chain(self.take_additional_ids().iter().copied()).collect();
        Some(RecordedDictionaries { scene: scene.id, ids })
    }

    /// The scenes the runs that start from now on match against (docs/dictation.md §18); a run
    /// already going keeps the list it started with.
    pub fn set_scenes(&mut self, scenes: Arc<Vec<Scene>>) {
        self.scenes = scenes;
    }

    /// `Settings.translate_target` (docs/dictation.md §39.2): the language translations are written
    /// in, the running one included as long as its recording has not ended.
    pub fn set_translate_target(&mut self, target: String) {
        self.translate_target = target;
    }

    /// What a selected text in the target language already is translated into (docs/dictation.md
    /// §39.11).
    pub fn set_translate_other(&mut self, other: String) {
        self.translate_other = other;
    }

    /// The custom presets the runs that start from now on resolve against (docs/dictation.md §21);
    /// a run already going keeps the list it started with.
    pub fn set_presets(&mut self, presets: Arc<Vec<CustomPreset>>) {
        self.presets = presets;
    }

    /// The user's Home Assistant for the home takes that start from now on (docs/dictation.md
    /// §36): the shell's port and the connection the settings and the keychain make, `None` while
    /// either is missing (the takes are refused). Another address, token or pipeline starts a new
    /// conversation; a take already going keeps the link it started with.
    pub fn set_home(&mut self, link: Option<HomeLink>) {
        let same = match (&self.home, &link) {
            (Some(now), Some(next)) => now.connection == next.connection,
            (None, None) => true,
            _ => false,
        };
        if !same && self.home_conversation.take().is_some() {
            tracing::debug!("the Home Assistant connection changed; the conversation starts afresh");
        }
        self.home = link;
    }

    /// The home term pack (docs/dictation.md §36) for the home takes that start from now on: in
    /// front of the dictionary's terms in their glossary.
    pub fn set_home_terms(&mut self, terms: Arc<Vec<String>>) {
        self.home_terms = terms;
    }

    /// The clean-up the current configuration builds, if any: 试运行 on a preset runs through it
    /// (docs/dictation.md §21).
    pub fn refiner(&self) -> Option<Arc<dyn Refiner>> {
        self.refiner.clone()
    }

    /// The recogniser the current configuration builds (behind its fallback chain): the local
    /// speech service hosted by the app recognises with it (docs/dictation.md §23).
    pub fn transcriber(&self) -> Arc<dyn Transcriber> {
        self.transcriber.clone()
    }

    /// The configuration the clients were built from: what the local speech service checks a
    /// request against (docs/dictation.md §23.6), so the check and the clients always agree, also
    /// while the settings have changed and the clients are not built again yet (§10.10).
    pub fn engines(&self) -> &ResolvedEngines {
        &self.engines
    }

    /// The clients `engines` builds, for one take on other models than the settings' (a 重新识别,
    /// docs/dictation.md §26.4): its recogniser and clean-up behind their fallback chains, on the
    /// engine's quota ledger; `refine` turns its clean-up on or off whatever its scene says.
    pub fn clients_for(&self, engines: &ResolvedEngines, refine: Option<bool>) -> TakeClients {
        let (transcriber, refiner) = engine_clients(&self.factory, engines, &self.quota, self.metering.as_ref());
        TakeClients {
            transcriber,
            refiner,
            refine,
            asr_model: engines.asr_model.clone(),
            refine_model: engines.refine_model.clone(),
            asr_provider: engines.asr_provider,
            refine_provider: engines.llm_provider,
        }
    }

    /// The shell's segmenter for long takes (docs/dictation.md §22), when it plugged one in.
    pub fn segmenter(&self) -> Option<Arc<dyn SegmenterFactory>> {
        self.segmenter.clone()
    }

    /// Which models ran out of quota (docs/dictation.md §3.5): the runtime shows it and clears it.
    pub fn quota(&self) -> &QuotaLedger {
        &self.quota
    }

    /// `Settings.context_sharing` for the runs that start from now on (docs/dictation.md §18.5).
    pub fn set_context_sharing(&mut self, sharing: ContextSharing) {
        self.context_sharing = sharing;
    }

    /// `Settings.pinned_scene` for the takes that start from now on (the phone, docs/dictation.md
    /// §18): with no foreground probe, a take runs with this scene when the list still has it.
    pub fn set_pinned_scene(&mut self, id: Option<Uuid>) {
        self.pinned_scene = id;
    }

    /// `Settings.microphone` for the takes that start from now on: the device id handed to the
    /// microphone port (`None` = the system default).
    pub fn set_microphone(&mut self, device: Option<String>) {
        self.microphone = device;
    }

    /// `Settings.recording` for the takes that start from now on (docs/dictation.md §22): the
    /// source and the longest length of a dictation take on this computer.
    pub fn set_recording(&mut self, recording: RecordingSettings) {
        self.recording = recording;
    }

    /// Where long takes' recording files go (docs/dictation.md §22): the runtime's
    /// `<data_dir>/recordings`, cleared of an earlier run's files before the first take.
    pub fn set_recordings_dir(&mut self, dir: PathBuf) {
        self.recordings = Some(dir);
    }

    /// Whether the takes that start from now on keep their recording in the audio cache
    /// (docs/dictation.md §26): the runtime's `Settings.audio_cache` and history switches.
    pub fn set_keep_audio(&mut self, keep: bool) {
        self.keep_audio = keep;
    }

    /// Whether the shell shows result cards (docs/dictation.md §28; `CoreConfig.result_cards`): the
    /// desktop does; the phone and the local speech service have no card to show, and their
    /// terminal states go after their dwell whatever the settings say.
    pub fn set_result_cards(&mut self, on: bool) {
        self.result_cards = on;
    }

    /// `DictationDismiss` (docs/dictation.md §28): the card's 关闭, or its 粘贴 that went in, for the
    /// take `session` — that take's terminal state to `Idle` now (the recording it named
    /// forgotten). Any other take stays as it is: one started meanwhile, or finished since, is not
    /// dismissed by a click on the card it replaced, nor by that card's paste answering late.
    pub fn dismiss(&mut self, session: u64) -> Vec<Effect> {
        if session != self.status.session {
            tracing::debug!(session, current = self.status.session, "a dismiss for an earlier take; the current one stays");
            return Vec::new();
        }
        self.dismiss_now()
    }

    /// The terminal state to `Idle` now, whichever take it is (Esc on a finished take); any other
    /// phase stays as it is.
    fn dismiss_now(&mut self) -> Vec<Effect> {
        if !self.status.phase.is_terminal() {
            return Vec::new();
        }
        self.disarm();
        self.pinned = None;
        self.translation = None;
        vec![self.set_phase(DictationPhase::Idle)]
    }

    /// The terminal states that are result cards (docs/dictation.md §28, D11): 没有写进去, 窗口已切换,
    /// 未获准远程交互, a failure that kept its text, a failure without text (but speech) whose
    /// recording is kept, and of a home take (§36) an answer that Home Assistant did not carry out
    /// and a request that failed (an answer it carried out dwells like a text).
    fn is_card(&self, phase: &DictationPhase) -> bool {
        match phase {
            DictationPhase::Done { check, clipboard_code, .. } => *check == Some(InsertCheck::NotWritten) || carded(*clipboard_code),
            DictationPhase::Answered { answer, .. } => matches!(answer.kind, crate::home::HomeAnswerKind::Error { .. }),
            DictationPhase::Failed { text: Some(_), .. } | DictationPhase::Failed { code: FailureCode::Home, .. } => true,
            // No speech is no card (the table of §28), even with its recording kept.
            DictationPhase::Failed { text: None, code, .. } => *code != FailureCode::NoSpeech && self.status.recording.is_some(),
            // A question's answer stays by itself (docs/dictation.md §39.3), whatever 识别结果卡片
            // 常驻 says.
            DictationPhase::Replied { .. } => false,
            DictationPhase::Idle | DictationPhase::Listening { .. } | DictationPhase::Processing { .. } | DictationPhase::Cancelled { .. } => false,
        }
    }

    /// Rebuild the clients for a changed configuration. A pipeline already running keeps the
    /// clients it started with; a live preview already running keeps its session; a run already
    /// started keeps its output mode.
    pub fn configure(&mut self, engines: &ResolvedEngines) {
        let (transcriber, refiner) = engine_clients(&self.factory, engines, &self.quota, self.metering.as_ref());
        self.take.refine_closed = engines.refine_issue == Some(EngineIssue::BuiltinRetired) && (self.refiner.is_some() || self.take.refine_closed);
        self.engines = engines.clone();
        self.transcriber = transcriber;
        self.refiner = refiner;
        self.language = engines.language.clone();
        self.chinese_script = engines.chinese_script;
        self.output_language = engines.output_language.clone();
        self.refine_enabled = engines.refine_enabled;
        self.refine_preset = engines.refine_preset;
        self.asr_model = engines.asr_model.clone();
        self.refine_model = engines.refine_model.clone();
        self.asr_provider = engines.asr_provider;
        self.refine_provider = engines.llm_provider;
        self.live = engines.live_sources();
        self.output_mode = engines.output_mode;
        self.whole_take_model = engines.whole_take_model();
        self.switched_window = engines.switched_window;
        self.inject_mode = engines.inject;
        self.insert_check = engines.insert_check;
        self.result_cards_stay = engines.result_cards_stay;
        self.follow_edits = engines.follow_edits;
        // docs/dictation.md §35.10: a control kept under the old configuration is not followed.
        self.drop_follow();
        self.done_dwell_ms = engines.done_dwell_ms;
        // docs/dictation.md §28: switched off while a card stays, it goes after its dwell from now.
        if !self.result_cards_stay
            && let Some(dwell) = self.pinned.take()
            && self.status.phase.is_terminal()
        {
            self.arm(dwell, |session| Internal::DwellOver { session });
        }
        self.warm_streaming(self.output_mode);
        self.warm_transcriber();
    }

    /// The live sources of a take in `mode` (docs/dictation.md §11.10): the configuration's, as the
    /// ports here allow — a realtime model streams when its client streams now (a fallback model
    /// taking whole recordings may stand in for it, §3.5), the library's model needs a streaming
    /// port, and the built-in service writes a streaming take's text whatever its words switch says.
    fn live_plan(&self, mode: OutputMode) -> LivePlan {
        let stream_now = self.live.stream && self.transcriber.streaming(&[]).is_some();
        let selected_now = !self.transcriber.stands_in();
        LiveSources { local: self.live.local && self.streaming.is_some(), ..self.live }.plan(stream_now, selected_now, mode.is_streaming())
    }

    /// Whether a streaming take would be recognised while it is spoken — the streaming output
    /// modes take effect then (`EngineStatus.live_ready`), unless the local model takes whole
    /// recordings only (§10.10, `resolve_output_mode`): the built-in service, a realtime model whose
    /// client streams, or the library's model with a streaming port plugged in (docs/dictation.md
    /// §11.10) — shown on the pill or not.
    pub fn live_enabled(&self) -> bool {
        self.live_plan(OutputMode::StreamingFinal).text.is_some()
    }

    /// The streaming port `source` runs on in this take (docs/dictation.md §11.8, §11.9): the
    /// take's transcriber deciding the sentence again as it grows, hinted with the take's glossary;
    /// the realtime model's own stream, hinted the same way; or the library's streaming model.
    fn live_port(&self, source: LiveSource) -> Option<Arc<dyn StreamingTranscriber>> {
        match source {
            // The streaming modes take their text from the flush; a whole take decodes it itself.
            // §11.10: the growing sentence goes out again only for a pill that shows its words.
            LiveSource::Cloud => Some(Arc::new(
                RedecodeStreaming::new(self.transcriber.clone(), self.take.vocabulary.glossary().to_vec())
                    .flushing(self.take.mode.is_streaming())
                    .previewing(self.take.live_plan.shown == Some(LiveSource::Cloud))
                    .with_origin(self.take.origin.clone()),
            )),
            LiveSource::Stream => self.transcriber.streaming(self.take.vocabulary.glossary()),
            LiveSource::Local => self.streaming.clone(),
        }
    }

    /// The output mode the next start runs with (docs/dictation.md §12): the configured one, or
    /// `whole_take` when a streaming mode was asked for without the live preview being usable.
    /// The second value says why it fell back.
    pub fn effective_output_mode(&self) -> (OutputMode, Option<&'static str>) {
        self.resolve_output_mode(self.output_mode)
    }

    /// The output mode a take on this computer runs with: its scene's when the scene asks for one
    /// (docs/dictation.md §18.4), else the settings'; the streaming modes need the live preview.
    pub fn take_output_mode(&self, scene: Option<OutputMode>) -> OutputMode {
        scene.map_or_else(|| self.effective_output_mode(), |mode| self.resolve_output_mode(mode)).0
    }

    /// The mode a run asking for `mode` gets: the streaming modes need the live preview, the rest
    /// is `whole_take`, with the reason (docs/dictation.md §12; the same rule for a scene, §18.4).
    /// A realtime model streaming the take turns `whole_take` into `streaming_final` (§11.9): its
    /// sentences are the take's text, and sending the whole take once more would recognise (and
    /// bill) it twice, and may take as long as the take played.
    fn resolve_output_mode(&self, mode: OutputMode) -> (OutputMode, Option<&'static str>) {
        // docs/dictation.md §10.10: MedASR's dictation marks are read over the whole take.
        if self.whole_take_model {
            return (OutputMode::WholeTake, (mode != OutputMode::WholeTake).then_some("the local model takes whole recordings only"));
        }
        let text = self.live_plan(mode).text;
        match mode {
            OutputMode::WholeTake if text == Some(LiveSource::Stream) => (OutputMode::StreamingFinal, None),
            OutputMode::WholeTake => (OutputMode::WholeTake, None),
            mode if text.is_some() => (mode, None),
            _ if !self.live.any() => (OutputMode::WholeTake, Some("live preview is not ready (switched off or streaming model not installed)")),
            _ if self.live.stream || self.live.cloud => (OutputMode::WholeTake, Some("the fallback model standing in takes whole recordings only")),
            _ => (OutputMode::WholeTake, Some("this shell has no streaming recogniser")),
        }
    }

    /// The mode the current (or last) run is on.
    pub fn current_mode(&self) -> OutputMode {
        self.take.mode
    }

    /// Preload the streaming model (2.6 s measured) so the first partial is not late. No-op when
    /// a take in `mode` does not use it; the port itself makes it idempotent.
    fn warm_streaming(&self, mode: OutputMode) {
        // The built-in service and a realtime model have nothing to load.
        let plan = self.live_plan(mode);
        if (plan.text == Some(LiveSource::Local) || plan.shown == Some(LiveSource::Local))
            && let Some(streaming) = &self.streaming
        {
            streaming.warm();
        }
    }

    /// Preload the recogniser the next take uses (docs/dictation.md §10.7: a local model takes
    /// 0.6–2 s to load on a CPU, over 10 s the first time on a GPU), at construction and after every
    /// configuration change. Not at a key press: a scene may ask for another language, and the take
    /// loads what it needs itself.
    fn warm_transcriber(&self) {
        self.transcriber.warm(self.language.as_deref());
    }

    /// Current status.
    pub fn status(&self) -> &DictationStatus {
        &self.status
    }

    /// `DictationStart`: open the microphone. `Listening` is reported at once (the pill must
    /// follow the key press); the device opens on a blocking thread and a failure turns the
    /// session into `Failed`. Interrupts a terminal dwell; refused while a recording or a pipeline
    /// run is in progress.
    pub fn start(&mut self) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Dictation, Vec::new(), None, UsageOrigin::ThisDevice)
    }

    /// A dictation take whose audio comes from `source` instead of the microphone — a paired
    /// phone's stream (docs/dictation.md §20). Everything else is an ordinary take: the scene of
    /// the application in front, the output mode, the pipeline, the delivery, the history.
    pub fn start_from(&mut self, source: Arc<dyn AudioSource>) -> Result<Vec<Effect>, DictationError> {
        self.start_from_origin(source, UsageOrigin::ThisDevice)
    }

    /// [`DictationEngine::start_from`] for a take from `origin` (a paired phone's, by its name),
    /// which the usage record names (docs/dictation.md §27).
    pub fn start_from_origin(&mut self, source: Arc<dyn AudioSource>, origin: UsageOrigin) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Dictation, Vec::new(), Some(source), origin)
    }

    /// The microphone port (the phone streams its takes from it, docs/dictation.md §20).
    pub fn microphone(&self) -> Arc<dyn AudioSource> {
        self.audio.clone()
    }

    /// The level stream `CoreHandle::levels` subscribes to: a capture the runtime opens itself (a
    /// phone's take, docs/dictation.md §20) reports its frames here too.
    pub fn levels(&self) -> broadcast::Sender<LevelFrame> {
        self.levels.clone()
    }

    /// A voice edit take (docs/dictation.md §19): like [`DictationEngine::start`] — the microphone
    /// opens for the spoken instruction — for a take that rewrites the foreground application's
    /// selection. Without a refiner (no LLM configured) the take fails at once with
    /// `edit_unavailable` and the microphone stays closed. `held`: the edit hotkey's modifiers the
    /// user may still hold when the copy chord goes out. The copy itself is
    /// [`DictationEngine::capture_selection`] — the runtime calls it at the press or after the
    /// key-up ([`DictationEngine::selection_timing`]); a stop that finds it not done yet copies
    /// first. The output mode does not apply: an edit take is always a whole take.
    pub fn start_edit(&mut self, held: Vec<Modifier>) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Edit, held, None, UsageOrigin::ThisDevice)
    }

    /// A home take (docs/dictation.md §36): like [`DictationEngine::start`] — the microphone opens
    /// for the spoken command — for a command that goes to the user's Home Assistant
    /// ([`DictationEngine::set_home`]). Without one the take fails at once with `home_unavailable`
    /// and the microphone stays closed. The application in front is not asked and no scene
    /// applies; the output mode does not apply either (always a whole take, with a voice edit's
    /// cap). The command is recognised with the home term pack in front of the dictionary's terms
    /// and corrected by the dictionary, never cleaned up, never typed, never recorded in the
    /// history: Home Assistant's answer is the result ([`DictationPhase::Answered`]).
    pub fn start_home(&mut self) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Home, Vec::new(), None, UsageOrigin::ThisDevice)
    }

    /// A translation (docs/dictation.md §39.2): [`DictationEngine::start`] for a dictation inserted
    /// in the target language ([`DictationEngine::set_translate_target`]). The AI service writes it
    /// whatever the clean-up switches say, over the whole take; when it cannot, nothing is inserted
    /// and the take fails with what was said. Without a refiner the take fails at once with
    /// `translate_unavailable` and the microphone stays closed.
    pub fn start_translate(&mut self) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Translate, Vec::new(), None, UsageOrigin::ThisDevice)
    }

    /// A question (docs/dictation.md §39.3): the microphone opens for it, and the foreground
    /// application's selection is copied as for a voice edit ([`DictationEngine::start_edit`], the
    /// same `held` and [`DictationEngine::capture_selection`]) — nothing selected, or a terminal in
    /// front, makes it a question about nothing selected. Without a refiner the take fails at once
    /// with `ask_unavailable` and the microphone stays closed.
    pub fn start_ask(&mut self, held: Vec<Modifier>) -> Result<Vec<Effect>, DictationError> {
        self.begin(TakeKind::Ask, held, None, UsageOrigin::ThisDevice)
    }

    /// The selected text translated without a word being said (docs/dictation.md §39.11): no
    /// microphone opens. The selection is copied as for a voice edit (the same `held` and
    /// [`DictationEngine::capture_selection`]) and translated into the target language
    /// ([`DictationEngine::set_translate_target`]), or into the other one when it is in that already
    /// ([`crate::translation::direction`]); the translation is shown ([`DictationPhase::Replied`]).
    /// While it was the last thing shown, the same text selected again is replaced by it. Without
    /// a refiner it fails at once with `translate_unavailable`; nothing selected, a terminal in
    /// front and a selection too long for the built-in service end it as they end a voice edit.
    pub fn start_translate_selection(&mut self, held: Vec<Modifier>) -> Result<Vec<Effect>, DictationError> {
        if matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) {
            return Err(DictationError::Busy);
        }
        self.disarm();
        self.pinned = None;
        self.abort_pipeline();
        // docs/dictation.md §35.10: a new take is under way; the last one's field is not followed.
        self.drop_follow();
        self.status.session += 1;
        self.status.kind = TakeKind::TranslateSelection;
        self.recording_ms = 0;
        let session = self.status.session;
        self.take = Take::with_presets(
            OutputMode::WholeTake,
            self.vocabulary.clone(),
            self.scenes.clone(),
            (self.refine_preset, self.presets.clone()),
            self.context_sharing,
        );
        self.status.context = None;
        self.status.preset = None;
        self.status.segments = None;
        self.status.source = None;
        self.status.recording = None;
        self.status.retake = false;
        self.status.has_selection = false;
        // A previous session's capture still open (its stop never came back) is released now.
        if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Closed) {
            release(capture);
        }
        if let Err(e) = self.check_ai(TakeKind::TranslateSelection) {
            tracing::warn!(session, "the selection is not translated: no LLM is configured");
            return Ok(self.fail(&e, None));
        }
        self.take.edit = Some(EditTake { held, selection: SelectionState::Pending, app_known: self.probe.is_none(), copy_wanted: false });
        let now = now_ms();
        let started = self.set_phase(DictationPhase::Processing { stage: ProcessingStage::Refining, started_at: now, stage_started_at: now, preview: None });
        if let Some(probe) = self.probe.clone() {
            self.take.probe = Some(ProbeWait::Alongside);
            self.spawn_probe(probe);
        }
        Ok(vec![started])
    }

    /// Turn the take that is recording into one of `kind` (docs/dictation.md §39.4): the same
    /// session goes on with the same capture, so not a sample is lost; the application in front,
    /// the timeline and the lock stay. What changes is what happens to the text, for which the
    /// scene is matched again. A question copies the selection once the runtime asks
    /// ([`DictationEngine::capture_selection`], with `held` as in [`DictationEngine::start_ask`]);
    /// turning away from one forgets it. The same kind again changes nothing.
    ///
    /// Refused, with the take going on as it was: outside `Listening`; for a voice edit, a home
    /// command and a paired phone's take; past the first two minutes of a long recording; once
    /// 边说边输入 typed something; and without the AI service `kind` needs
    /// ([`DictationError::TranslateUnavailable`], [`DictationError::AskUnavailable`]).
    pub fn retarget(&mut self, kind: TakeKind, held: Vec<Modifier>) -> Result<Vec<Effect>, DictationError> {
        self.check_switch(kind)?;
        let from = self.status.kind;
        if from == kind {
            return Ok(Vec::new());
        }
        let session = self.status.session;
        self.status.kind = kind;
        self.take.edit = None;
        self.status.has_selection = false;
        self.take.scene = None;
        self.take.vocabulary = self.take.base_vocabulary.clone();
        let effects = self.switch_mode(kind);
        if kind == TakeKind::Ask {
            self.take.edit = Some(EditTake { held, selection: SelectionState::Pending, app_known: false, copy_wanted: false });
            if self.take.probe.is_none() {
                // The probe answered before (or there is none): what is in front is known.
                let app = self.take.app.clone();
                let _ = self.guard_selection(app.as_ref());
            }
        } else if let Some(scene) = self.matched_scene() {
            self.apply_scene(scene);
        }
        if let Some(context) = &mut self.status.context {
            context.scene = self.take.scene.as_ref().map(Scene::to_ref);
        }
        // The words on the pill are the take's text only while its stream writes it.
        let streaming = self.take.mode.is_streaming() && !self.text_hidden();
        if let DictationPhase::Listening { live: Some(live), .. } = &mut self.status.phase {
            (live.streaming, live.injected, live.switched) = (streaming, 0, false);
        }
        tracing::info!(session, from = from.as_str(), to = kind.as_str(), mode = self.take.mode.as_str(), "the take goes on for another purpose");
        let mut out = vec![Effect::Status(Box::new(self.status.clone()))];
        out.extend(effects);
        Ok(out)
    }

    /// The take that is recording can turn into one of `kind`, or is one already; otherwise why not
    /// ([`Self::retarget`]).
    pub(crate) fn check_switch(&self, kind: TakeKind) -> Result<(), DictationError> {
        let refused = |why| Err(DictationError::Switch(why));
        if !matches!(self.status.phase, DictationPhase::Listening { .. }) {
            return refused(SwitchRefusal::NotListening);
        }
        let from = self.status.kind;
        if from == kind {
            return Ok(());
        }
        if !from.is_switchable() || !kind.is_switchable() {
            return refused(SwitchRefusal::OtherKind);
        }
        if self.take.source.is_some() {
            return refused(SwitchRefusal::Phone);
        }
        if self.take.long.as_ref().is_some_and(LongTake::past_in_memory) {
            return refused(SwitchRefusal::Long);
        }
        if self.typed_live() {
            return refused(SwitchRefusal::Typed);
        }
        self.check_ai(kind)
    }

    /// 边说边输入 typed a sentence, is typing one, or lost its stream after some: the text of this
    /// take is spoken for.
    fn typed_live(&self) -> bool {
        let li = &self.take.inject;
        self.take.mode == OutputMode::LiveInject && (li.pasted > 0 || li.in_flight.is_some() || (self.take.live_error.is_some() && !li.segments.is_empty()))
    }

    /// The LLM `kind` cannot do without is configured.
    pub(crate) fn check_ai(&self, kind: TakeKind) -> Result<(), DictationError> {
        if self.refiner.is_some() {
            return Ok(());
        }
        match kind {
            TakeKind::Dictation | TakeKind::Home => Ok(()),
            TakeKind::Edit => Err(DictationError::EditUnavailable(EDIT_NEEDS_REFINE.to_owned())),
            TakeKind::Translate | TakeKind::TranslateSelection => Err(DictationError::TranslateUnavailable(TRANSLATE_NEEDS_AI.to_owned())),
            TakeKind::Ask => Err(DictationError::AskUnavailable(ASK_NEEDS_AI.to_owned())),
        }
    }

    /// The output mode of a take that turns into `kind` while it records. Before the device opens it
    /// is `kind`'s own. After that a translation and a question take their text from the whole
    /// recording, which is complete whatever was streamed so far (a realtime model's stream is its
    /// text either way, as for a whole take, §11.9); a take that turns back into a dictation keeps
    /// that and never begins to type.
    fn switch_mode(&mut self, kind: TakeKind) -> Vec<Effect> {
        if !self.take.opened {
            let mode = if kind == TakeKind::Dictation { self.effective_output_mode().0 } else { self.whole_mode() };
            (self.take.requested, self.take.mode, self.take.live_error) = (mode, mode, None);
            return Vec::new();
        }
        if kind == TakeKind::Dictation || !self.take.mode.is_streaming() {
            return Vec::new();
        }
        if self.take.mode == OutputMode::LiveInject {
            // Nothing was typed: sentences that waited for the key are dropped with the mode.
            self.end_live_session(true);
            self.take.inject = LiveInject::default();
        }
        let mode = self.whole_mode();
        (self.take.requested, self.take.mode, self.take.live_error) = (mode, mode, None);
        if mode == OutputMode::WholeTake && self.take.long.is_some() { self.long_fallback(0) } else { Vec::new() }
    }

    /// What `whole_take` runs as now (docs/dictation.md §11.9).
    fn whole_mode(&self) -> OutputMode {
        self.resolve_output_mode(OutputMode::WholeTake).0
    }

    /// The scene the take runs with, as far as its application is known: the one it matches, or on a
    /// shell without a probe the one the user picked. A question matches none (docs/dictation.md
    /// §39.3).
    fn matched_scene(&self) -> Option<Scene> {
        if !self.status.kind.is_dictated() {
            return None;
        }
        match (&self.take.app, &self.probe) {
            (Some(app), _) => match_scene(&self.take.scenes, app).cloned(),
            (None, None) => self.pinned_scene.and_then(|id| self.take.scenes.iter().find(|s| s.id == id)).cloned(),
            (None, Some(_)) => None,
        }
    }

    /// `app` is in front, as the probe answered (`None`: nothing it can name): a take that works on
    /// a selection may copy it from now on — but not from a terminal, whose selection is program
    /// output (docs/dictation.md §19.2). A voice edit and the translation of a selection cannot run
    /// there; a question goes on without a selection (§39.3).
    fn guard_selection(&mut self, app: Option<&ForegroundApp>) -> Result<(), DictationError> {
        let session = self.status.session;
        let terminal = app.filter(|a| self.injector.is_terminal_app(&a.app_id)).map(|a| a.app_id.clone());
        let Some(edit) = self.take.edit.as_mut() else { return Ok(()) };
        if let Some(terminal) = terminal {
            if self.status.kind != TakeKind::Ask {
                tracing::warn!(session, app = %terminal, kind = self.status.kind.as_str(), "take refused: a terminal is in front");
                return Err(DictationError::EditInTerminal);
            }
            tracing::info!(session, app = %terminal, "a terminal is in front: the question goes without a selection");
            edit.selection = SelectionState::Absent;
        }
        edit.app_known = true;
        Ok(())
    }

    /// Recognise a kept recording again (docs/dictation.md §26): a dictation take without a
    /// capture that starts in `Processing`. It runs with the scene of the application the
    /// recording was made in (its output mode aside: the recording is whole), and its text goes to
    /// the clipboard instead of the application in front — Voltip's own window, as a rule — and
    /// into the history as a new entry. Refused while a take runs.
    pub fn retake(&mut self, retake: Retake) -> Result<Vec<Effect>, DictationError> {
        self.retake_with_dictionaries(retake, None)
    }

    pub(crate) fn retake_with_dictionaries(&mut self, retake: Retake, original: Option<&RecordedDictionaries>) -> Result<Vec<Effect>, DictationError> {
        if matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) {
            return Err(DictationError::Busy);
        }
        self.disarm();
        self.pinned = None;
        self.abort_pipeline();
        // docs/dictation.md §35.10: a new take is under way; the last one's field is not followed.
        self.drop_follow();
        self.status.session += 1;
        // §39.2: a translation is translated again, unless this retake was asked for without the
        // AI service: then it is what was said.
        let translate = retake.kind == TakeKind::Translate && retake.clients.as_ref().and_then(|c| c.refine) != Some(false);
        self.status.kind = if translate { TakeKind::Translate } else { TakeKind::Dictation };
        self.status.has_selection = false;
        let session = self.status.session;
        self.take = Take::with_presets(
            OutputMode::WholeTake,
            self.vocabulary.clone(),
            self.scenes.clone(),
            (self.refine_preset, self.presets.clone()),
            self.context_sharing,
        );
        self.take.output_language = self.output_language.clone();
        self.take.translate_target = Some(self.translate_target.clone());
        self.take.kept = Some(retake.recording);
        self.take.retake = true;
        self.take.clients = retake.clients;
        self.take.origin = UsageOrigin::Retake;
        self.status.context = None;
        self.status.preset = None;
        self.status.segments = None;
        self.status.source = None;
        self.status.recording = Some(retake.recording);
        self.status.retake = true;
        // A previous session's capture still open (its stop never came back) is released now.
        if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Closed) {
            release(capture);
        }
        tracing::info!(session, recording = %retake.recording, "recognising a kept recording again");
        // The processing status below carries the context; the one `apply_context` makes would
        // still show the last take's phase.
        let app = retake.app.map(|a| ForegroundApp { app_id: a.id, name: a.name, title: None, window: None });
        if let Some(original) = original {
            // Never reconstruct or store a title to re-match a browser scene.
            let scene = original.scene(&self.take.scenes);
            self.take.vocabulary = self.take.base_vocabulary.for_recording(original, scene);
            self.take.scene = scene.cloned();
            self.take.app = app;
            self.status.context =
                self.take.app.as_ref().map(|a| TakeContext { app: AppRef { id: a.app_id.clone(), name: a.name.clone() }, scene: scene.map(Scene::to_ref) });
        } else {
            let _ = self.apply_context(app);
        }
        self.take.requested = OutputMode::WholeTake;
        self.take.mode = OutputMode::WholeTake;
        self.take.live_error = None;
        self.recording_ms = retake.duration_ms;
        let now = now_ms();
        let mut effects =
            vec![self.set_phase(DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: now, stage_started_at: now, preview: None })];
        match retake.audio {
            RetakeAudio::Wav(wav) => {
                effects.extend(self.run_whole_take(Recording { wav, duration_ms: retake.duration_ms, sample_rate_hz: PCM_SAMPLE_RATE_HZ }))
            }
            RetakeAudio::Long(kept) => self.retake_long(kept),
        }
        Ok(effects)
    }

    /// A long take's kept copy recognised again (docs/dictation.md §26.4), in segments as a long
    /// take is: the ones its recording thread cut, or — for a take an earlier run left behind —
    /// cut again now on a blocking thread ([`Internal::RetakeCut`]), then read back from its parts.
    fn retake_long(&mut self, kept: KeptLong) {
        let session = self.status.session;
        let kept = Arc::new(kept);
        let stop = Arc::new(AtomicBool::new(false));
        self.take.long = Some(LongTake {
            path: kept.dir.clone(),
            source: LongSource::Kept(kept.clone()),
            at_ms: now_ms(),
            archiving: false,
            archive: None,
            archive_kept: false,
            stop: stop.clone(),
            segments: Vec::new(),
            closed: None,
            error: None,
            in_flight: None,
            // Recognition starts once the segments are known.
            recognizing: false,
            from: 0,
            finishing: false,
            asr_ms: 0,
            last_error: None,
        });
        let (factory, tx) = (self.segmenter.clone(), self.internal.clone());
        tokio::task::spawn_blocking(move || {
            let gaps = kept.gaps();
            let cuts = if kept.manifest.cuts.is_empty() { cut_kept(&kept, factory.as_deref(), &stop) } else { kept.manifest.cuts.clone() };
            let _ = tx.blocking_send(Internal::RetakeCut { session, cuts, gaps });
        });
    }

    /// A kept long recording's segments are known: they are recognised, and the text put together
    /// once they are back.
    fn on_retake_cut(&mut self, session: u64, cuts: Vec<u64>, gaps: Vec<(u64, u64)>) -> Vec<Effect> {
        if session != self.status.session || !matches!(self.status.phase, DictationPhase::Processing { .. }) {
            return Vec::new();
        }
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        let LongSource::Kept(kept) = &l.source else { return Vec::new() };
        let total = kept.manifest.total;
        let mut start = 0;
        for end in cuts {
            let end = end.min(total);
            if end > start {
                l.segments.push(LongSegment { start, end, text: SegmentText::Pending { attempts: 0 } });
                start = end;
            }
        }
        if start < total {
            l.segments.push(LongSegment { start, end: total, text: SegmentText::Pending { attempts: 0 } });
        }
        l.closed = Some((total, gaps));
        self.run_long_take()
    }

    /// When the injector can send the copy chord (docs/dictation.md §19).
    pub fn selection_timing(&self) -> SelectionTiming {
        self.injector.selection_timing()
    }

    /// The dictation hotkey went down or up (docs/dictation.md §12): where its grab takes every key
    /// event while it is down (X11, [`SelectionTiming::AfterKeyUp`]), 边说边输入 types nothing then,
    /// and the sentences that waited go out in order once it is up. A take's stop counts as up.
    pub fn set_key_held(&mut self, held: bool) {
        self.key_held = held;
        if !held {
            self.resume_live_inject();
        }
    }

    /// The key whose press ended the take is `down` still, or up again (docs/dictation.md §14.3). A
    /// take that a press ends is often done before the finger is off the key, and next to a held key
    /// the paste is another shortcut (Ctrl+V with Right Alt is Ctrl+Alt+V) or goes to whoever grabs
    /// the keys (an X11 shortcut), so the text goes out once the key is up.
    pub fn set_end_key_down(&mut self, down: bool) {
        self.end_key.send_replace(down);
    }

    /// 边说边输入 must not paste now: the hotkey is down and grabs the keyboard.
    fn paste_waits_for_key(&self) -> bool {
        self.key_held && self.injector.selection_timing() == SelectionTiming::AfterKeyUp
    }

    /// The hotkey is up: the first sentence that waited goes out (the rest follow it in turn).
    fn resume_live_inject(&mut self) {
        let li = &mut self.take.inject;
        let next = if self.take.mode == OutputMode::LiveInject && li.in_flight.is_none() && li.rest.is_none() && !li.writing_rest {
            li.queue.pop_front()
        } else {
            None
        };
        if let Some(piece) = next {
            self.dispatch(piece);
        }
    }

    /// Copy the selection of the current edit take or question now (docs/dictation.md §19, §39.3);
    /// the result arrives as [`Internal::SelectionCopied`]. A no-op unless the take is one that is still
    /// listening or processing and has not copied yet — the runtime may call it at the press,
    /// after the key-up and before a stop without keeping count.
    pub fn capture_selection(&mut self) {
        if !matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) {
            return;
        }
        let Some(edit) = self.take.edit.as_mut() else { return };
        if !matches!(edit.selection, SelectionState::Pending) {
            return;
        }
        if !edit.app_known {
            // §19.2: no key is pressed before the probe said which application is in front (at most
            // `PROBE_DEADLINE`) — a terminal is refused without one.
            edit.copy_wanted = true;
            return;
        }
        edit.selection = SelectionState::Copying;
        if std::mem::replace(&mut self.take.copying, true) {
            // The copy an earlier turn of this take asked for is still out: its answer serves.
            return;
        }
        let held = edit.held.clone();
        let (session, injector, tx) = (self.status.session, self.injector.clone(), self.internal.clone());
        tracing::debug!(session, ?held, "copying the selection");
        tokio::spawn(async move {
            let result = match tokio::task::spawn_blocking(move || injector.copy_selection(&held)).await {
                Ok(result) => result,
                Err(e) => Err(DictationError::Selection(format!("copy task failed: {e}"))),
            };
            let _ = tx.send(Internal::SelectionCopied { session, result }).await;
        });
    }

    fn begin(&mut self, kind: TakeKind, held: Vec<Modifier>, source: Option<Arc<dyn AudioSource>>, origin: UsageOrigin) -> Result<Vec<Effect>, DictationError> {
        match self.status.phase {
            DictationPhase::Listening { .. } | DictationPhase::Processing { .. } => return Err(DictationError::Busy),
            _ => {}
        }
        self.disarm();
        self.pinned = None;
        self.abort_pipeline();
        // docs/dictation.md §35.10: a new take is under way; the last one's field is not followed.
        self.drop_follow();
        self.status.session += 1;
        self.status.kind = kind;
        self.recording_ms = 0;
        let session = self.status.session;
        let mode = match kind {
            TakeKind::Dictation => {
                let (mode, reason) = self.effective_output_mode();
                match reason {
                    Some(reason) => tracing::info!(session, requested = self.output_mode.as_str(), effective = mode.as_str(), reason, "output mode fell back"),
                    None => tracing::info!(session, mode = mode.as_str(), "output mode"),
                }
                mode
            }
            // A voice edit's instruction and a home take's command (docs/dictation.md §36).
            TakeKind::Edit | TakeKind::Home | TakeKind::TranslateSelection => {
                tracing::info!(session, kind = kind.as_str(), "a whole take whatever the output mode");
                OutputMode::WholeTake
            }
            // §39: a whole take as a dictation has it, so a realtime model's stream is the text.
            TakeKind::Translate | TakeKind::Ask => {
                let mode = self.whole_mode();
                tracing::info!(session, kind = kind.as_str(), mode = mode.as_str(), "a whole take whatever the output mode");
                mode
            }
        };
        self.take = Take::with_presets(mode, self.vocabulary.clone(), self.scenes.clone(), (self.refine_preset, self.presets.clone()), self.context_sharing);
        self.take.output_language = self.output_language.clone();
        self.take.switched_window = self.switched_window;
        self.take.inject_mode = self.inject_mode;
        let local = source.is_none();
        self.take.source = source;
        self.take.origin = origin;
        self.status.context = None;
        self.status.preset = None;
        self.status.segments = None;
        self.status.recording = None;
        self.status.retake = false;
        self.status.has_selection = false;
        // docs/dictation.md §22: the pill names where the take records from.
        let recorded = if kind.is_dictated() { self.recording.source } else { RecordingSource::Microphone };
        self.status.source = local.then_some(recorded);
        if let Err(e) = self.check_ai(kind) {
            tracing::warn!(session, kind = kind.as_str(), "take refused: no LLM is configured");
            if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Closed) {
                release(capture);
            }
            return Ok(self.fail(&e, None));
        }
        if kind.reads_selection() {
            self.take.edit = Some(EditTake { held, selection: SelectionState::Pending, app_known: self.probe.is_none(), copy_wanted: false });
        }
        if kind == TakeKind::Home {
            let Some(link) = self.home.clone() else {
                tracing::warn!(session, "home take refused: no Home Assistant is set up");
                if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Closed) {
                    release(capture);
                }
                return Ok(self.fail(&DictationError::HomeUnavailable(HOME_NEEDS_SETUP.to_owned()), None));
            };
            self.take.home = Some(link);
            // docs/dictation.md §36: the names of the user's home in front of the dictionary's terms,
            // for the recogniser and the live preview alike. A recogniser that takes no glossary
            // (an on-device model) is not sent one either way.
            if !self.home_terms.is_empty() {
                self.take.vocabulary = Arc::new(self.take.vocabulary.with_leading_terms(self.home_terms.as_slice()));
            }
        }
        // A previous session's capture still open (its stop never came back) is released now.
        if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Opening { then: None }) {
            release(capture);
        }
        self.warm_streaming(self.take.mode);
        if self.live_plan(self.take.mode).text == Some(LiveSource::Cloud) {
            // docs/dictation.md §11.8: the first words need not wait for the connection. It opens
            // with the key, before the device does.
            let transcriber = self.transcriber.clone();
            tokio::spawn(async move { transcriber.connect().await });
        }
        let listening = self.set_phase(DictationPhase::Listening { started_at: now_ms(), ready: false, live: None, locked: false });
        // With a probe the scene is known once it answered (`Internal::Context`, docs/dictation.md
        // §18.4). The device opens at once when no scene can change what the take records, and
        // otherwise once the probe answered; the live worker starts after the answer either way
        // (§30.2). A home take's command goes to Home Assistant whatever is in front (§36): it asks
        // no probe, and no scene applies.
        match self.probe.clone().filter(|_| kind != TakeKind::Home) {
            Some(probe) => {
                let alongside = capture_independent_of_scene(&self.take.scenes, kind);
                self.take.probe = Some(if alongside { ProbeWait::Alongside } else { ProbeWait::First });
                self.spawn_probe(probe);
                if alongside {
                    self.open_capture();
                }
            }
            None => {
                // No probe (the phone): the scene the user picked, chosen before the capture opens
                // like a matched one. A dictation's only, translated or not: a home take opens the
                // device at once, without a scene.
                if let Some(scene) = self.matched_scene() {
                    tracing::info!(session, scene = %scene.id, "pinned scene");
                    self.apply_scene(scene);
                }
                self.open_capture();
            }
        }
        Ok(vec![listening])
    }

    /// Ask the probe which application is in front, on a blocking thread and for at most
    /// [`ForegroundProbe::deadline`]; [`Internal::Context`] follows in every case (no answer = `None`).
    fn spawn_probe(&self, probe: Arc<dyn ForegroundProbe>) {
        let session = self.status.session;
        let tx = self.internal.clone();
        tokio::spawn(async move {
            let deadline = probe.deadline();
            let app = match tokio::time::timeout(deadline, tokio::task::spawn_blocking(move || probe.foreground())).await {
                Ok(Ok(Ok(app))) => app,
                Ok(Ok(Err(e))) => {
                    tracing::debug!(session, error = %e, "foreground probe failed; no scene");
                    None
                }
                Ok(Err(e)) => {
                    tracing::warn!(session, error = %e, "foreground probe task failed; no scene");
                    None
                }
                Err(_) => {
                    tracing::info!(session, deadline_ms = deadline.as_millis(), "foreground probe did not answer in time; no scene");
                    None
                }
            };
            let _ = tx.send(Internal::Context { session, app }).await;
        });
    }

    /// What the current take records and for how long: a dictation take on this computer follows
    /// `Settings.recording` (docs/dictation.md §22); a voice edit's instruction is spoken into the
    /// microphone and short; a phone's take keeps the cap of its output mode (§20).
    fn capture_options(&self) -> CaptureOptions {
        // The take's own mode: a whole take with the built-in service's words off has no built-in
        // session (the local model may still be its source).
        let live = self.live_plan(self.take.mode).text.is_some();
        match (self.status.kind, self.take.source.is_some()) {
            (_, true) => CaptureOptions { live, max_duration: max_recording(self.take.mode), ..CaptureOptions::default() },
            // §30.3: a voice edit's instruction is spoken into the microphone too, and so is a home
            // take's command, with the same cap (§36), and a question (§39.3).
            (TakeKind::Edit | TakeKind::Home | TakeKind::Ask | TakeKind::TranslateSelection, false) => {
                CaptureOptions { live, ready_cue: self.recording.ready_sound, ..CaptureOptions::default() }
            }
            (TakeKind::Dictation | TakeKind::Translate, false) => CaptureOptions::dictation(&self.recording, live),
        }
    }

    /// Open the device for the current session on a blocking thread ([`Internal::CaptureStarted`]
    /// follows), with the take's capture options, and arm the auto-stop while listening.
    fn open_capture(&mut self) {
        self.take.opened = true;
        let session = self.status.session;
        let levels = self.levels.clone();
        let on_level: Box<dyn Fn(LevelFrame) + Send> = Box::new(move |frame| {
            let _ = levels.send(frame);
        });
        // From the audio thread: a oneshot's send never blocks and never finds a full queue
        // (docs/dictation.md §2, §30.4); the task below forwards the mark to the core.
        let (ready_tx, mut ready_rx) = tokio::sync::oneshot::channel::<()>();
        let on_ready: Box<dyn FnOnce() + Send> = Box::new(move || {
            let _ = ready_tx.send(());
        });
        let options = self.capture_options();
        let max_duration = options.max_duration;
        self.take.long_requested = options.long;
        tracing::info!(session, source = options.source.as_str(), max_s = max_duration.as_secs(), long = options.long, "capture options");
        // A phone's take streams from its own source; the microphone port records from the
        // device the settings name (the system default without one).
        let (audio, device) = match self.take.source.clone() {
            Some(source) => (source, None),
            None => (self.audio.clone(), self.microphone.clone()),
        };
        let tx = self.internal.clone();
        tokio::spawn(async move {
            let result = match tokio::task::spawn_blocking(move || audio.start(device.as_deref(), on_level, on_ready, options)).await {
                Ok(result) => result,
                Err(e) => Err(DictationError::Audio(format!("capture task failed: {e}"))),
            };
            let opened_at = tokio::time::Instant::now();
            // A device that delivered while it opened is ready before it is open, as it always
            // read, and both happened when the open returned; one that delivers later is
            // forwarded once it does — or never, when its capture is dropped first.
            let ready_now = ready_rx.try_recv().is_ok();
            if ready_now {
                let _ = tx.send(Internal::CaptureReady { session, at: opened_at }).await;
            }
            let opened = result.is_ok();
            let _ = tx.send(Internal::CaptureStarted { session, result, at: opened_at }).await;
            if !ready_now && opened && ready_rx.await.is_ok() {
                let at = tokio::time::Instant::now();
                let _ = tx.send(Internal::CaptureReady { session, at }).await;
            }
        });
        if matches!(self.status.phase, DictationPhase::Listening { .. }) {
            self.arm(max_duration, |session| Internal::AutoStop { session });
        }
    }

    /// The probe's answer (docs/dictation.md §18.4). Still listening: match the scenes and apply
    /// the scene to this take. Then the device opens — unless the take was cancelled meanwhile, or
    /// it opened at the press (§30.2), when the live preview that waited for the answer starts.
    fn on_context(&mut self, session: u64, app: Option<ForegroundApp>) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        match self.take.probe.take() {
            // Not waiting for a probe (a duplicate answer): nothing to do.
            None => return Vec::new(),
            Some(ProbeWait::Alongside) => {
                if !matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) {
                    return self.start_waiting_preview();
                }
                if let Err(e) = self.guard_selection(app.clone().and_then(ForegroundApp::sanitized).as_ref()) {
                    return self.abort_take(&e);
                }
                // A release that came before the answer runs without a scene, as below. A selection to
                // translate has no scene and is never listening: the application is its context.
                let applies = self.scene_still_open() || self.status.kind == TakeKind::TranslateSelection;
                let mut effects = if applies { self.apply_context(app) } else { Vec::new() };
                effects.extend(self.start_waiting_preview());
                effects.extend(self.selection_guarded());
                return effects;
            }
            Some(ProbeWait::First) => {}
        }
        let then = match &*self.mic.lock() {
            Mic::Opening { then } => *then,
            // Not waiting for a probe (a duplicate answer): nothing to do.
            _ => return Vec::new(),
        };
        if then == Some(Then::Cancel) || self.status.phase.is_terminal() {
            // Cancelled while the probe ran: the device never has to open.
            *self.mic.lock() = Mic::Closed;
            return Vec::new();
        }
        // §19.2: a terminal's selection is program output, nothing a rewrite can replace. In a
        // terminal a voice edit ends here — no key pressed, the device never opened — whether it is
        // still listening or a quick stop came first.
        if let Err(e) = self.guard_selection(app.clone().and_then(ForegroundApp::sanitized).as_ref()) {
            *self.mic.lock() = Mic::Closed;
            return self.fail(&e, None);
        }
        // A short tap normally keeps the defaults. When an app explicitly restricts the
        // dictionaries, observe that boundary even when the key went up before the answer.
        let linked = || {
            self.status.kind.is_dictated()
                && app
                    .clone()
                    .and_then(ForegroundApp::sanitized)
                    .as_ref()
                    .and_then(|app| match_scene(&self.take.scenes, app))
                    .is_some_and(|s| !s.overrides.dictionary_ids.is_empty())
        };
        let mut effects = if self.scene_still_open() || linked() { self.apply_context(app) } else { Vec::new() };
        self.open_capture();
        effects.extend(self.selection_guarded());
        effects
    }

    /// The probe answered ([`DictationEngine::guard_selection`]): the copy asked for while it ran
    /// goes out now, and a question that needs none and has its text goes on.
    fn selection_guarded(&mut self) -> Vec<Effect> {
        if self.take.edit.as_ref().is_some_and(|e| e.copy_wanted) {
            self.capture_selection();
        }
        self.try_run_ask()
    }

    /// Whether the probe's answer may still pick this take's scene: it is listening and the key was
    /// not released yet. The release settles the take (docs/dictation.md §30.2), also while
    /// 停止后继续录音 keeps the microphone open after it.
    fn scene_still_open(&self) -> bool {
        matches!(self.status.phase, DictationPhase::Listening { .. }) && self.take.timing.released.is_none()
    }

    /// The live preview that waited for the probe's answer (docs/dictation.md §30.2) starts now,
    /// with the take's scene as it stands: the answer's, or none when the take stopped first.
    fn start_waiting_preview(&mut self) -> Vec<Effect> {
        let Some(pcm) = self.take.live_tap.get_mut().take() else { return Vec::new() };
        if !matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) {
            return Vec::new();
        }
        self.start_live(self.status.session, pcm);
        Vec::new()
    }

    /// Start the take's live sessions on `pcm` (docs/dictation.md §11, §11.10): the one that
    /// recognises the take and, next to a realtime model or built-in service whose words are not
    /// shown, the local
    /// model's, which only shows its own — each reading its own copy of the tap.
    fn start_live(&mut self, session: u64, pcm: Box<dyn LivePcm>) {
        let plan = self.take.live_plan;
        let Some(text) = plan.text else { return };
        let Some(streaming) = self.live_port(text) else { return };
        // The service's words are the selected provider's until its session names another.
        self.take.live_provider = (text != LiveSource::Local).then_some(self.asr_provider);
        let local = match plan.shown {
            Some(LiveSource::Local) if text != LiveSource::Local => self.live_port(LiveSource::Local),
            _ => None,
        };
        match local {
            Some(local) => {
                let (text_pcm, shown_pcm) = tee::tee(pcm);
                self.spawn_live(session, text_pcm, streaming, LiveRole::Text);
                self.spawn_live(session, shown_pcm, local, LiveRole::Shown);
            }
            None => self.spawn_live(session, pcm, streaming, LiveRole::Text),
        }
    }

    /// The application the take was started in, once the probe has named it.
    pub(crate) fn take_app(&self) -> Option<&ForegroundApp> {
        self.take.app.as_ref()
    }

    /// Match `app` against the take's scenes and apply the first match to this take: the output
    /// mode now (it decides the capture), the rest where it is used. The status gains the context.
    /// A voice edit (docs/dictation.md §19) keeps the app — reference context for the rewrite and
    /// the history — but matches no scene: the scene overrides are dictation settings, the spoken
    /// instruction decides how the selection changes.
    fn apply_context(&mut self, app: Option<ForegroundApp>) -> Vec<Effect> {
        let session = self.status.session;
        let Some(app) = app.and_then(ForegroundApp::sanitized) else {
            tracing::debug!(session, "no foreground application; the take runs with the global settings");
            return Vec::new();
        };
        self.take.app = Some(app.clone());
        // A home take's command goes to Home Assistant whatever is in front (§36), a question's
        // answer is no dictated text (§39.3).
        let scene = self.matched_scene();
        tracing::info!(session, app = %app.app_id, scene = ?scene.as_ref().map(|s| s.id), "take context");
        self.status.context = Some(TakeContext { app: AppRef { id: app.app_id.clone(), name: app.name.clone() }, scene: scene.as_ref().map(Scene::to_ref) });
        if let Some(scene) = scene {
            self.apply_scene(scene);
        }
        vec![Effect::Status(Box::new(self.status.clone()))]
    }

    /// Apply `scene` to this take: the output mode now (it decides the capture), the built-in
    /// scene's term pack, the rest where it is used. The mode is a dictation's (a translation is a
    /// whole take, docs/dictation.md §39.2), and only before the device opened: one that turned back
    /// into a dictation while it records keeps what it records with (§39.4).
    fn apply_scene(&mut self, scene: Scene) {
        let session = self.status.session;
        let takes_mode = self.status.kind == TakeKind::Dictation && !self.take.opened;
        if takes_mode && let Some(requested) = scene.overrides.output_mode {
            let (mode, reason) = self.resolve_output_mode(requested);
            self.take.requested = requested;
            self.take.mode = mode;
            // The globals' fallback is visible on the settings page; a scene's is not: say it in `live_error`.
            let why = if self.whole_take_model {
                SceneFallback::WholeTakeModel
            } else if !self.live.any() {
                SceneFallback::NotReady
            } else if self.live.stream {
                SceneFallback::StandIn
            } else if self.live.cloud {
                SceneFallback::BuiltInStandIn
            } else {
                SceneFallback::NoStreaming
            };
            self.take.live_error = reason.map(|_| scene_mode_fallback(requested, why));
            tracing::info!(session, requested = requested.as_str(), mode = mode.as_str(), "scene output mode");
        }
        // Both the dictionary selection and any built-in pack belong to this take's original
        // snapshot. Switching mode or editing the defaults cannot fold in a newer glossary.
        self.take.vocabulary = self.take.base_vocabulary.for_scene(&scene);
        self.take.scene = Some(scene);
    }

    /// The window this take's text must still go to (docs/dictation.md §14.3): the one in front
    /// at its start, checked for a rewrite of the selection always and for a dictation that pastes unless the
    /// take runs with `switched_window = paste_here`. A dictation with `inject = clipboard_only`
    /// only copies, whatever window is in front.
    fn target(&self) -> Target {
        let pastes = self.take.inject_mode == InjectMode::Paste && self.take.switched_window == SwitchedWindow::CopyOnly;
        let check = self.status.kind.reads_selection() || pastes;
        match (&self.take.app, &self.probe) {
            (Some(app), Some(probe)) if check => Target { expected: Some(app.clone()), probe: Some(probe.clone()) },
            _ => Target::none(),
        }
    }

    /// The way out for the text of a pipeline about to start, with a fresh gate the take keeps
    /// for a cancel.
    fn delivery(&mut self) -> Delivery {
        let gate = InsertGate::new();
        self.take.gate = Some(gate.clone());
        // docs/dictation.md §28: a take that only copies has no paste to check.
        let check = (self.insert_check && self.take.inject_mode == InjectMode::Paste).then(|| self.injector.focus_reader()).flatten();
        // §35.10: a dictation's written paste keeps its control for the runtime, under this take
        // and generation.
        let follow = (self.follow_edits && check.is_some() && self.status.kind.is_dictated()).then(|| FollowKeep {
            slot: self.follow_slot.clone(),
            session: self.status.session,
            generation: self.follow_slot.generation(),
        });
        let end_key = (self.take.inject_mode == InjectMode::Paste).then(|| self.end_key.subscribe());
        Delivery { injector: self.injector.clone(), gate, target: self.target(), check, probe: self.probe.clone(), follow, end_key }
    }

    /// The control of the take of `session` the last paste was written to, for 自动跟踪输入框里的
    /// 修改 (docs/dictation.md §35.10): only when it was kept for that take under the current
    /// configuration, the experiment and the insert check are on, and the take is a dictation.
    /// Either way nothing stays kept here: what does not qualify is released.
    pub fn take_follow(&mut self, session: u64) -> Option<Box<dyn FocusFollow>> {
        let pending = self.follow_slot.take()?;
        let wanted = pending.session == session
            && pending.generation == self.follow_slot.generation()
            && self.follow_edits
            && self.insert_check
            && self.status.session == session
            && self.status.kind.is_dictated();
        wanted.then_some(pending.follow)
    }

    /// Release a kept control nobody took yet, and leave none for deliveries already under way
    /// (docs/dictation.md §35.10): before a phone's text or a history paste goes into the field,
    /// and whenever the configuration or the take changes.
    pub fn drop_follow(&mut self) {
        self.follow_slot.renew();
    }

    /// The take's language hint: the scene's (`auto` = none), else the engines'.
    fn take_language(&self) -> Option<String> {
        match self.take.scene.as_ref().and_then(|s| s.overrides.language.as_deref()) {
            Some(LANGUAGE_AUTO) => None,
            Some(code) => Some(code.to_owned()),
            None => self.language.clone(),
        }
    }

    /// The take's Chinese script: the scene's, else the engines'.
    fn take_script(&self) -> ChineseScript {
        self.take.scene.as_ref().and_then(|s| s.overrides.chinese_script).unwrap_or(self.chinese_script)
    }

    /// The language the take's clean-up writes in (docs/dictation.md §21.7): the scene's
    /// (`source` = the speaker's own), else the engines' as of `start`; a translation's target
    /// language before either (§39.2). A question is answered in its own language, or the one it
    /// names (§39.3).
    fn take_output_language(&self) -> Option<String> {
        match self.status.kind {
            TakeKind::Translate => return Some(self.take.translate_target.clone().unwrap_or_else(|| self.translate_target.clone())),
            TakeKind::Ask | TakeKind::TranslateSelection => return None,
            TakeKind::Dictation | TakeKind::Edit | TakeKind::Home => {}
        }
        match self.take.scene.as_ref().and_then(|s| s.overrides.output_language.as_deref()) {
            Some(code) => crate::engines::output_language_code(Some(code)),
            None => self.take.output_language.clone(),
        }
    }

    /// Whether the take refines: the choice made for it (a 重新识别 on other models), else the
    /// scene's switch, else the engines'. A translation always does (docs/dictation.md §39.2).
    fn take_refine_enabled(&self) -> bool {
        if self.status.kind == TakeKind::Translate {
            return true;
        }
        if let Some(refine) = self.take.clients.as_ref().and_then(|c| c.refine) {
            return refine;
        }
        self.take.scene.as_ref().and_then(|s| s.overrides.refine_enabled).unwrap_or(self.refine_enabled)
    }

    /// The take's recogniser: its own (§26.4), else the engine's.
    fn take_transcriber(&self) -> Arc<dyn Transcriber> {
        self.take.clients.as_ref().map_or_else(|| self.transcriber.clone(), |c| c.transcriber.clone())
    }

    /// Capture the LLM and its provider together. A retake (§26.4) may have its own choices.
    fn take_refiner(&self, enabled: bool) -> (Option<Arc<dyn Refiner>>, Option<ProviderId>) {
        let (refiner, provider) = match &self.take.clients {
            Some(clients) => (&clients.refiner, clients.refine_provider),
            None => (&self.refiner, self.refine_provider),
        };
        (if enabled { refiner.clone() } else { None }, provider)
    }

    /// The models the take's entry names when its clients report none, and whose they are.
    fn take_models(&self) -> ((String, ProviderId), (String, Option<ProviderId>)) {
        match &self.take.clients {
            Some(c) => ((c.asr_model.clone(), c.asr_provider), (c.refine_model.clone(), c.refine_provider)),
            None => ((self.asr_model.clone(), self.asr_provider), (self.refine_model.clone(), self.refine_provider)),
        }
    }

    /// The take's preset (docs/dictation.md §21): the scene's, else the engines' as of `start`,
    /// resolved against the custom presets of `start`; a custom preset that is gone is 校对.
    fn take_preset(&self) -> TakePreset {
        let id = self.take.scene.as_ref().and_then(|s| s.overrides.refine_preset).unwrap_or(self.take.preset);
        let (preset, missing) = resolve(id, &self.take.presets);
        if missing {
            tracing::info!(session = self.status.session, "the take's custom preset no longer exists; refining with 校对");
        }
        preset
    }

    /// Before a clean-up starts: the status names its preset, so the pill can show it while refining.
    fn announce_preset(&mut self, refine: bool) {
        self.status.preset = refine.then(|| self.take_preset().to_ref());
    }

    /// What the refiner is told besides the text (docs/dictation.md §18.5, §21): the glossary, the
    /// take's language, preset and output language, and the context the privacy switches allow.
    fn refine_hints(&self) -> RefineHints {
        let overrides = self.take.scene.as_ref().map(|s| &s.overrides);
        let (sharing, app) = (self.take.sharing, self.take.app.as_ref());
        RefineHints {
            glossary: self.take.vocabulary.glossary().to_vec(),
            language: self.take_language(),
            preset: self.take_preset(),
            context: RefineContext {
                app_name: app.filter(|_| sharing.app_name).map(|a| a.name.clone()),
                window_title: app.filter(|_| sharing.window_title).and_then(|a| a.title.clone()),
                instruction: overrides.and_then(|o| o.prompt.clone()),
            },
            output_language: self.take_output_language(),
            origin: Some(self.take.origin.clone()),
            reads_as_question: false,
        }
    }

    /// The key was released (docs/dictation.md §30.1): the runtime says so before it waits out
    /// `Settings.extra_recording_ms`, so the take's timeline shows how long the microphone stayed
    /// open after the release. Only while listening, once.
    pub fn note_release(&mut self) {
        if matches!(self.status.phase, DictationPhase::Listening { .. }) {
            TimingMarks::mark(&mut self.take.timing.released);
        }
    }

    /// `DictationStop`: close the microphone and run the pipeline. Ignored (no-op) while
    /// processing or in a terminal state — the hotkey release always follows a press, and the
    /// press may already have failed.
    pub fn stop(&mut self) -> Result<Vec<Effect>, DictationError> {
        let preview = match &self.status.phase {
            // The preview text follows the run into `Processing` (docs/dictation.md §11).
            DictationPhase::Listening { live, .. } => live.as_ref().map(LiveText::preview).filter(|p| !p.is_empty()),
            DictationPhase::Idle => return Err(DictationError::Idle),
            _ => return Ok(Vec::new()),
        };
        // A voice edit still waiting for its copy (the key is up by now): copy before the device
        // closes (docs/dictation.md §19).
        self.capture_selection();
        self.disarm();
        // §12: the key is up by now too; 边说边输入's waiting sentences go out.
        self.set_key_held(false);
        // §39.2: the recording ends: what it is translated into is settled.
        self.take.translate_target = Some(self.translate_target.clone());
        // docs/dictation.md §30.1: the release, when the runtime did not say first; the recording
        // ends now.
        TimingMarks::mark(&mut self.take.timing.released);
        TimingMarks::mark(&mut self.take.timing.stopped);
        // §30.2: a stop before the probe answered runs without a scene, its live preview too.
        if self.take.live_tap.get_mut().is_some() {
            self.start_waiting_preview();
        }
        let mut mic = self.mic.lock();
        match std::mem::replace(&mut *mic, Mic::Stopping) {
            Mic::Open(capture) => {
                drop(mic);
                self.begin_stop(capture);
            }
            Mic::Opening { .. } => {
                // The device is still opening: stop as soon as it is there.
                *mic = Mic::Opening { then: Some(Then::Stop) };
                drop(mic);
            }
            Mic::Closed | Mic::Stopping => {
                *mic = Mic::Closed;
                drop(mic);
                return Ok(self.fail(&DictationError::Audio("capture handle is gone".to_owned()), None));
            }
        }
        self.take.finalize_started = Some(Instant::now());
        // The streaming modes wait for the flush first (§12); the whole take goes to the transcriber.
        let stage = if self.take.mode.is_streaming() { ProcessingStage::Finalizing } else { ProcessingStage::Transcribing };
        let started_at = now_ms();
        Ok(vec![self.set_phase(DictationPhase::Processing { stage, started_at, stage_started_at: started_at, preview })])
    }

    /// Start a live decode worker for this session on a blocking thread (docs/dictation.md §11).
    /// It ends by itself when the tap closes (the capture stopped or was released). Only the text
    /// session's report is waited for.
    fn spawn_live(&mut self, session: u64, pcm: Box<dyn LivePcm>, streaming: Arc<dyn StreamingTranscriber>, role: LiveRole) {
        let job = LiveJob {
            session,
            pcm,
            streaming,
            role,
            language: self.take_language(),
            script: self.take_script(),
            cancelled: self.take.live_cancelled.clone(),
            tx: self.internal.clone(),
        };
        if role == LiveRole::Text {
            self.take.worker_pending = true;
        }
        tokio::task::spawn_blocking(move || run_live(job));
    }

    /// Close the device and convert the audio on a blocking thread; [`Internal::Stopped`] follows.
    fn begin_stop(&self, capture: Box<dyn Capture>) {
        let session = self.status.session;
        let tx = self.internal.clone();
        tokio::spawn(async move {
            let result = match tokio::task::spawn_blocking(move || capture.stop()).await {
                Ok(result) => result,
                Err(e) => Err(DictationError::Audio(format!("capture stop task failed: {e}"))),
            };
            let _ = tx.send(Internal::Stopped { session, result }).await;
        });
    }

    /// `DictationCancel`: discard the recording or the pending result. In a terminal state this
    /// dismisses it straight to `Idle`. `live_inject` does not take back what it already pasted;
    /// `Cancelled.injected_chars` says how much that was (docs/dictation.md §12).
    pub fn cancel(&mut self) -> Result<Vec<Effect>, DictationError> {
        match self.status.phase {
            DictationPhase::Idle => Err(DictationError::Idle),
            DictationPhase::Listening { .. } => {
                // Before the tap closes: the live worker must see it when its loop ends.
                self.take.live_cancelled.store(true, Ordering::SeqCst);
                // A preview that waited for the probe's answer never starts (§30.2).
                *self.take.live_tap.get_mut() = None;
                let mut mic = self.mic.lock();
                match std::mem::replace(&mut *mic, Mic::Closed) {
                    Mic::Open(capture) => release(capture),
                    Mic::Opening { .. } => *mic = Mic::Opening { then: Some(Then::Cancel) },
                    Mic::Closed | Mic::Stopping => {}
                }
                drop(mic);
                let cancelled = self.cancel_live_inject();
                Ok(self.terminal(cancelled, DWELL))
            }
            DictationPhase::Processing { .. } => {
                // docs/dictation.md §14.3: the gate decides. Once the text began to go out the
                // take finishes as usual — the same `Done`, the same history.
                if let Some(gate) = &self.take.gate
                    && gate.cancel() == GateCancel::TooLate
                {
                    tracing::info!(session = self.status.session, "the cancel came after the text began to go out; the take finishes as usual");
                    return Ok(Vec::new());
                }
                // A stop still finalising releases the device by itself; its result is dropped.
                // A delivery on its blocking thread sees the gate closed and puts the clipboard back.
                self.abort_pipeline();
                let cancelled = self.cancel_live_inject();
                Ok(self.terminal(cancelled, DWELL))
            }
            DictationPhase::Done { .. }
            | DictationPhase::Answered { .. }
            | DictationPhase::Replied { .. }
            | DictationPhase::Failed { .. }
            | DictationPhase::Cancelled { .. } => Ok(self.dismiss_now()),
        }
    }

    /// The press that started the recording belonged to a shortcut of another application
    /// (docs/dictation.md §13.1): the recording is discarded as [`Self::cancel`] does it, and the
    /// phase goes back to `Idle` at once. Text that is already in the application is still reported:
    /// it stays there.
    pub fn discard(&mut self) -> Result<Vec<Effect>, DictationError> {
        // §39.11: a press that comes to nothing ends no take. It may be the main key of the keys that
        // put the translation shown before it in its text's place.
        let translation = self.translation.take();
        let effects = self.discard_take();
        self.translation = translation;
        effects
    }

    fn discard_take(&mut self) -> Result<Vec<Effect>, DictationError> {
        let mut effects = self.cancel()?;
        if self.status.phase == DictationPhase::CANCELLED {
            effects.retain(|effect| !matches!(effect, Effect::Status(_)));
            effects.extend(self.dismiss_now());
        }
        Ok(effects)
    }

    /// `live_inject` (docs/dictation.md §12, §14.3) is cancelled: the queued sentences are dropped;
    /// the one with the injector goes out only if its paste had begun — then it counts. The
    /// session ends aborted on a blocking thread, after that sentence. The `Cancelled` phase.
    fn cancel_live_inject(&mut self) -> DictationPhase {
        let li = &mut self.take.inject;
        li.queue.clear();
        let mut injected_chars = li.pasted_chars;
        if let Some(piece) = &li.in_flight
            && piece.gate.cancel() == GateCancel::TooLate
        {
            injected_chars += piece.chars;
        }
        self.end_live_session(true);
        DictationPhase::Cancelled { injected_chars }
    }

    /// End the `live_inject` run's insert session (`abort` for a cancel), on a blocking thread:
    /// it waits there for a sentence still with the injector.
    fn end_live_session(&mut self, abort: bool) {
        let Some(session) = self.take.inject.session.take() else { return };
        tokio::task::spawn_blocking(move || {
            let mut session = session.lock();
            if abort { session.abort() } else { session.finish() }
        });
    }

    /// Fold a notification from spawned work. Stale sessions are ignored.
    pub fn on_internal(&mut self, event: Internal) -> Vec<Effect> {
        match event {
            Internal::Context { session, app } => self.on_context(session, app),
            Internal::CaptureStarted { session, result, at } => self.on_capture_started(session, result, at),
            Internal::Stopped { session, result } => self.on_stopped(session, result),
            Internal::AutoStop { session } => {
                if session == self.status.session && matches!(self.status.phase, DictationPhase::Listening { .. }) {
                    tracing::info!("recording reached the maximum length; stopping");
                    return self.stop().unwrap_or_default();
                }
                Vec::new()
            }
            Internal::Stage { session, stage, text } => {
                if session == self.status.session {
                    return self.stage(stage, text);
                }
                Vec::new()
            }
            Internal::CaptureReady { session, at } => match &self.status.phase {
                DictationPhase::Listening { ready: false, live, locked, .. } if session == self.status.session => {
                    let (live, locked) = (live.clone(), *locked);
                    self.take.timing.first_audio.get_or_insert(at);
                    vec![self.set_phase(DictationPhase::Listening { started_at: now_ms(), ready: true, live, locked })]
                }
                _ => Vec::new(),
            },
            // `first_text_ms` is the pill's first word (docs/dictation.md §30.1): the text session's
            // while its words show, else the local model's next to it (`Internal::Shown`).
            Internal::Partial { session, current } if session == self.status.session && !current.trim().is_empty() && !self.text_hidden() => {
                TimingMarks::mark(&mut self.take.timing.first_text);
                self.on_partial(session, current)
            }
            Internal::Partial { session, current } => self.on_partial(session, current),
            Internal::Segment { session, segment } => {
                if session == self.status.session && !segment.text.trim().is_empty() && !self.text_hidden() {
                    TimingMarks::mark(&mut self.take.timing.first_text);
                }
                self.on_segment(session, segment)
            }
            Internal::StreamDegraded { session, reason, served } => self.on_stream_degraded(session, reason, served),
            Internal::LiveServed { session, provider } => self.on_live_served(session, provider),
            Internal::Shown { session, event } => self.on_shown(session, event),
            Internal::StreamFinished { session, result, before } => self.on_stream_finished(session, result, before),
            Internal::LiveInjected { session, idx, result } => self.on_live_injected(session, idx, result),
            Internal::Remainder { session, result } => self.on_remainder(session, result),
            Internal::SelectionCopied { session, result } => self.on_selection_copied(session, result),
            Internal::LongSegment { session, end } => self.on_long_segment(session, end),
            Internal::LongClosed { session, path, total, gaps, error, archive } => self.on_long_closed(session, path, total, gaps, error, archive),
            Internal::RetakeCut { session, cuts, gaps } => self.on_retake_cut(session, cuts, gaps),
            Internal::LongRecognized { session, idx, result } => self.on_long_recognized(session, idx, result),
            Internal::Finished { session, result } => {
                if session != self.status.session || !matches!(self.status.phase, DictationPhase::Processing { .. }) {
                    tracing::debug!(session, "pipeline result for a finished session dropped");
                    return Vec::new();
                }
                self.pipeline = None;
                match result {
                    Ok(outcome) => self.finish(outcome),
                    Err(e) => self.fail(&e, None),
                }
            }
            Internal::HomeAnswered { session, result } => {
                if session != self.status.session || !matches!(self.status.phase, DictationPhase::Processing { .. }) {
                    tracing::debug!(session, "home answer for a finished session dropped");
                    return Vec::new();
                }
                self.pipeline = None;
                match result {
                    Ok(outcome) => self.finish_home(*outcome),
                    Err(e) => self.fail_home(&e),
                }
            }
            Internal::DwellOver { session } => {
                if session == self.status.session && self.status.phase.is_terminal() {
                    return vec![self.set_phase(DictationPhase::Idle)];
                }
                Vec::new()
            }
        }
    }

    /// Move `Processing` to `stage` (nothing outside `Processing`); the stage clock restarts. `text`
    /// takes the preview's place on a pill that shows words, whoever's preview they were
    /// (docs/dictation.md §11).
    fn stage(&mut self, stage: ProcessingStage, text: Option<String>) -> Vec<Effect> {
        let shows = self.take.live_plan.shown.is_some();
        match &self.status.phase {
            DictationPhase::Processing { stage: current, started_at, preview, .. } if *current != stage => {
                let (started_at, preview) = (*started_at, text.filter(|t| shows && !t.trim().is_empty()).or_else(|| preview.clone()));
                vec![self.set_phase(DictationPhase::Processing { stage, started_at, stage_started_at: now_ms(), preview })]
            }
            _ => Vec::new(),
        }
    }

    /// The streaming recogniser's current sentence changed: it replaces `Listening.live.current`
    /// (nothing while its words are not shown, docs/dictation.md §11.10).
    fn on_partial(&mut self, session: u64, current: String) -> Vec<Effect> {
        if self.text_hidden() {
            return Vec::new();
        }
        self.on_live(session, |live| {
            if live.current == current {
                return false;
            }
            live.current = current;
            true
        })
    }

    /// Fold a live-preview notification into `Listening.live` (created on the first one). `update`
    /// returns whether anything changed; a degraded preview ignores further partials. Nothing
    /// happens outside `Listening` or for another session.
    fn on_live(&mut self, session: u64, update: impl FnOnce(&mut LiveText) -> bool) -> Vec<Effect> {
        let (source, provider) = self.shown_label();
        match &self.status.phase {
            DictationPhase::Listening { started_at, ready, live, locked } if session == self.status.session => {
                let (started_at, ready, locked) = (*started_at, *ready, *locked);
                let mut live = live.clone().unwrap_or_default();
                if live.degraded.is_some() {
                    return Vec::new();
                }
                if !update(&mut live) {
                    return Vec::new();
                }
                // docs/dictation.md §11.10: the pill's 预览 tag names whose words these are.
                (live.source, live.provider) = (source, provider);
                // The pill's words are the take's text: a streaming take whose words show. Next to
                // a hidden text session they are the local model's preview, whose failure changes
                // nothing about the text (2026-11-24).
                live.streaming = self.take.mode.is_streaming() && !self.text_hidden();
                vec![self.set_phase(DictationPhase::Listening { started_at, ready, live: Some(live), locked })]
            }
            _ => Vec::new(),
        }
    }

    /// The take's text session runs while its words are not shown (docs/dictation.md §11.10): a
    /// realtime model, or the built-in service in a streaming mode, with 服务商的实时文字 off. Its
    /// words then reach neither `Listening.live` nor `Processing.preview` until the take is
    /// recognised ([`Self::stage`]); the pill shows the local model's, or none.
    fn text_hidden(&self) -> bool {
        matches!(self.take.live_plan, LivePlan { text: Some(text), shown } if shown != Some(text))
    }

    /// Whose words the pill shows this take (docs/dictation.md §11.10): the local model's, or the
    /// service's with the provider whose model gives them.
    fn shown_label(&self) -> (Option<LiveSource>, Option<ProviderId>) {
        match self.take.live_plan.shown {
            Some(LiveSource::Local) => (Some(LiveSource::Local), None),
            Some(source) => (Some(source), self.take.live_provider),
            None => (None, None),
        }
    }

    /// The take's live session says its words come from `provider`'s model (docs/dictation.md
    /// §11.10): the 预览 tag follows, at once when the pill shows them already.
    fn on_live_served(&mut self, session: u64, provider: ProviderId) -> Vec<Effect> {
        if session != self.status.session || self.take.live_provider == Some(provider) {
            return Vec::new();
        }
        self.take.live_provider = Some(provider);
        let shown = matches!(self.take.live_plan.shown, Some(LiveSource::Cloud | LiveSource::Stream));
        if shown && matches!(self.status.phase, DictationPhase::Listening { live: Some(_), .. }) {
            return self.on_live(session, |_| true);
        }
        Vec::new()
    }

    /// The local model's session next to a hidden realtime stream or built-in service
    /// (docs/dictation.md §11.10): its
    /// words are what the pill shows while listening and, after the flush, while processing. The
    /// take's text and output mode never depend on them.
    fn on_shown(&mut self, session: u64, event: ShownEvent) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        if let ShownEvent::Partial(text) | ShownEvent::Segment(Segment { text, .. }) = &event
            && !text.trim().is_empty()
        {
            TimingMarks::mark(&mut self.take.timing.first_text);
        }
        match event {
            ShownEvent::Partial(current) => self.on_live(session, |live| {
                if live.current == current {
                    return false;
                }
                live.current = current;
                true
            }),
            ShownEvent::Segment(segment) => self.on_live(session, |live| {
                live.committed.push(segment);
                live.current.clear();
                true
            }),
            ShownEvent::Degraded(reason) => {
                tracing::warn!(session, reason = %reason.logged, "the local model's preview degraded; the take goes on without it");
                self.on_live(session, |live| {
                    live.degraded = Some(reason.shown);
                    true
                })
            }
            ShownEvent::Finished(text) => match &self.status.phase {
                DictationPhase::Processing { stage, started_at, stage_started_at, preview }
                    if is_recognising(*stage) && !text.is_empty() && preview.as_deref() != Some(text.as_str()) =>
                {
                    let (stage, started_at, stage_started_at) = (*stage, *started_at, *stage_started_at);
                    vec![self.set_phase(DictationPhase::Processing { stage, started_at, stage_started_at, preview: Some(text) })]
                }
                _ => Vec::new(),
            },
        }
    }

    /// A committed sentence: it joins the preview while listening; in `live_inject` it also goes
    /// to the injector at once (also after the stop, while the worker drains the tap — the flush
    /// repeats it and the index keeps it from being pasted twice).
    fn on_segment(&mut self, session: u64, segment: Segment) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        if self.take.mode == OutputMode::LiveInject
            && !self.take.inject.closing
            && matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. })
        {
            self.take.inject.seen += 1;
            self.queue_sentence(segment.clone());
        }
        if self.text_hidden() {
            return Vec::new();
        }
        let pasted = self.take.inject.pasted;
        self.on_live(session, |live| {
            live.committed.push(segment);
            live.current.clear();
            live.injected = pasted;
            true
        })
    }

    /// The take's latest text came from `receipt` (docs/dictation.md §3.5); one without a model (a
    /// client that cannot say) keeps the receipt it had. The glossary went out (§30.6) when any
    /// request whose text the take used carried it.
    fn served_by(&mut self, receipt: Receipt) {
        let glossary_sent = match (self.take.served_asr.glossary_sent, receipt.glossary_sent) {
            (Some(before), Some(now)) => Some(before || now),
            (before, now) => now.or(before),
        };
        if receipt.model.is_some() {
            self.take.served_asr = receipt;
        }
        self.take.served_asr.glossary_sent = glossary_sent;
    }

    /// Whose recogniser the live text comes from, for the log: the one that `served` it, else the
    /// take's.
    fn stream_model(&self, served: &Receipt) -> (&'static str, String) {
        let ((model, provider), _) = self.take_models();
        (served.provider.unwrap_or(provider).as_str(), served.model.clone().unwrap_or(model))
    }

    /// The live worker gave up (docs/dictation.md §11 / §12). Whole take: the preview is marked
    /// degraded, nothing else. Streaming modes: before the first sentence the run becomes a whole
    /// take; `live_inject` after a sentence keeps what it pasted and later transcribes only the
    /// remainder. `Done.live_error` carries the reason either way.
    fn on_stream_degraded(&mut self, session: u64, reason: Told, served: Receipt) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        let Told { shown: reason, logged } = reason;
        let (provider, model) = self.stream_model(&served);
        tracing::warn!(session, reason = %logged, provider, model, mode = self.take.mode.as_str(), "live preview degraded; the recording continues without it");
        self.take.worker_pending = false;
        if self.take.mode == OutputMode::LiveInject && !self.take.inject.segments.is_empty() {
            // Sentences of the stream were taken: they came from its model.
            self.served_by(served);
        }
        // A hidden stream's failure is not the pill's words', but in a streaming mode it is the
        // take's text: the rest is recognised whole after the release, and the pill says so.
        let mut effects = if !self.text_hidden() {
            self.on_live(session, |live| {
                live.degraded = Some(reason.clone());
                true
            })
        } else if self.take.mode.is_streaming() {
            self.on_hidden_degraded(session, &reason)
        } else {
            Vec::new()
        };
        effects.extend(self.degrade(reason));
        effects
    }

    /// The hidden text session of a streaming take failed (docs/dictation.md §11.10, §12): the pill
    /// shows its notice in place of the local model's words, which no longer matter.
    fn on_hidden_degraded(&mut self, session: u64, reason: &str) -> Vec<Effect> {
        match &self.status.phase {
            DictationPhase::Listening { started_at, ready, live, locked } if session == self.status.session => {
                let (started_at, ready, locked) = (*started_at, *ready, *locked);
                let mut live = live.clone().unwrap_or_default();
                live.degraded = Some(reason.to_owned());
                live.streaming = true;
                vec![self.set_phase(DictationPhase::Listening { started_at, ready, live: Some(live), locked })]
            }
            _ => Vec::new(),
        }
    }

    /// Apply the §12 fallback for the current mode after the stream failed (`reason`).
    fn degrade(&mut self, reason: String) -> Vec<Effect> {
        match self.take.mode {
            OutputMode::WholeTake => Vec::new(),
            OutputMode::StreamingFinal => {
                self.take.live_error = Some(reason);
                self.take.mode = OutputMode::WholeTake;
                self.take.flushed = None;
                if self.take.long.is_some() {
                    return self.long_fallback(0);
                }
                // Already stopped and the recording is here: the whole take goes to the transcriber now.
                match self.take.recording.take() {
                    Some(recording) if matches!(self.status.phase, DictationPhase::Processing { .. }) => self.run_whole_take(recording),
                    other => {
                        self.take.recording = other;
                        Vec::new()
                    }
                }
            }
            OutputMode::LiveInject => {
                self.take.live_error = Some(reason);
                if self.take.inject.segments.is_empty() {
                    // Nothing pasted yet: a plain whole take from here.
                    self.take.mode = OutputMode::WholeTake;
                    if self.take.long.is_some() {
                        return self.long_fallback(0);
                    }
                    return match self.take.recording.take() {
                        Some(recording) if matches!(self.status.phase, DictationPhase::Processing { .. }) => self.run_whole_take(recording),
                        other => {
                            self.take.recording = other;
                            Vec::new()
                        }
                    };
                }
                if self.take.long.is_some() {
                    // What came after the last pasted sentence comes from the file (docs/dictation.md §22).
                    let from = self.take.inject.last_end_ms * long::RATE / 1000;
                    let mut effects = self.long_fallback(from);
                    effects.extend(self.try_close_live_inject());
                    return effects;
                }
                self.try_close_live_inject()
            }
        }
    }

    /// The live worker flushed. Whole take: while the run is still `Processing`, its complete text
    /// (committed sentences + tail) replaces the preview taken at stop time, which may have missed
    /// the last partial; a failed flush keeps the earlier preview. Streaming modes: the flush is
    /// the text (or, failing, the reason to fall back).
    fn on_stream_finished(&mut self, session: u64, result: Result<StreamFinal, DictationError>, before: Receipt) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        self.take.worker_pending = false;
        let fin = match result {
            Ok(fin) => fin,
            Err(e) => {
                let (provider, model) = self.stream_model(&before);
                tracing::warn!(session, failure = %logged::failure(&e), provider, model, mode = self.take.mode.as_str(), "live preview flush failed");
                if self.take.mode == OutputMode::LiveInject && !self.take.inject.segments.is_empty() {
                    self.served_by(before);
                }
                return self.degrade(format!("flush: {e}"));
            }
        };
        let receipt = if fin.model.is_some() { fin.receipt() } else { Receipt { glossary_sent: fin.glossary_sent.or(before.glossary_sent), ..before } };
        let has_text = !fin.tail.trim().is_empty() || fin.committed.iter().any(|s| !s.text.trim().is_empty());
        if self.take.mode.is_streaming() && has_text {
            // The flush is the take's text (or its last sentences): its model is the receipt.
            self.served_by(receipt);
        }
        let final_text = LiveText { committed: fin.committed.clone(), current: fin.tail.clone(), ..LiveText::default() }.preview();
        let hidden = self.text_hidden();
        let mut effects = match &self.status.phase {
            DictationPhase::Processing { stage, started_at, stage_started_at, preview }
                if !hidden && is_recognising(*stage) && !final_text.is_empty() && preview.as_deref() != Some(final_text.as_str()) =>
            {
                let (stage, started_at, stage_started_at) = (*stage, *started_at, *stage_started_at);
                vec![self.set_phase(DictationPhase::Processing { stage, started_at, stage_started_at, preview: Some(final_text) })]
            }
            _ => Vec::new(),
        };
        match self.take.mode {
            OutputMode::WholeTake => {}
            OutputMode::StreamingFinal => {
                self.take.flushed = Some(fin);
                effects.extend(self.try_finalize_streaming());
            }
            OutputMode::LiveInject => {
                self.take.flushed = Some(fin);
                effects.extend(self.try_close_live_inject());
            }
        }
        effects
    }

    /// `streaming_final`: once both the recording and the flush are here, the flushed text goes
    /// straight to refine / inject; an empty flush falls back to the whole take.
    fn try_finalize_streaming(&mut self) -> Vec<Effect> {
        if !matches!(self.status.phase, DictationPhase::Processing { .. }) || self.take.recording.is_none() || self.take.flushed.is_none() {
            return Vec::new();
        }
        let Some(fin) = self.take.flushed.take() else { return Vec::new() };
        let raw_text = LiveText { committed: fin.committed.clone(), current: fin.tail.clone(), ..LiveText::default() }.preview();
        if raw_text.is_empty() {
            return self.degrade(empty_stream_reason(fin.note.as_deref()));
        }
        let mut segments = fin.committed;
        let tail = fin.tail.trim();
        if !tail.is_empty() {
            let start_ms = segments.last().map_or(0, |s| s.end_ms);
            segments.push(Segment { text: tail.to_owned(), refined: None, start_ms, end_ms: self.recording_ms.max(start_ms) });
        }
        self.take.inject.segments = segments;
        self.take.asr_ms = self.take.finalize_ms();
        self.take.recording = None;
        let long = self.take.long.as_ref().is_some_and(LongTake::is_long);
        self.run_text(PipelineInput::Text { raw_text, asr_ms: self.take.asr_ms }, long)
    }

    /// The take's text, or the recording it is recognised from, is here: it goes through the
    /// pipeline (docs/dictation.md §2, [`run_pipeline`]) — a question once its selection is settled
    /// (§39.3). `long`: the text of a long take (§22).
    fn run_text(&mut self, input: PipelineInput, long: bool) -> Vec<Effect> {
        if self.status.kind == TakeKind::Ask {
            self.take.question = Some(input);
            return self.try_run_ask();
        }
        let refine = self.take_refine_enabled();
        self.announce_preset(refine);
        let (refiner, refine_provider) = self.take_refiner(refine);
        let job = PipelineJob {
            session: self.status.session,
            input,
            language: self.take_language(),
            transcriber: self.take_transcriber(),
            refiner,
            refine_provider,
            refine_requested: refine,
            refine_closed: self.take.refine_closed && self.take.clients.is_none(),
            translate: self.status.kind == TakeKind::Translate,
            hints: self.refine_hints(),
            delivery: self.delivery(),
            vocabulary: self.take.vocabulary.clone(),
            script: self.take_script(),
            long,
            copy: self.take.retake,
            tx: self.internal.clone(),
        };
        self.abort_pipeline();
        self.pipeline = Some(tokio::spawn(run_pipeline(job)));
        Vec::new()
    }

    /// `live_inject`: once the recording is here and the worker has reported, queue the last piece
    /// — the flushed tail, or (after a degradation) the transcribed remainder — and close when the
    /// injector has caught up.
    fn try_close_live_inject(&mut self) -> Vec<Effect> {
        if !matches!(self.status.phase, DictationPhase::Processing { .. }) || self.take.inject.closing || self.take.recording.is_none() {
            return Vec::new();
        }
        if self.take.worker_pending {
            return Vec::new();
        }
        let duration_ms = self.recording_ms;
        if let Some(fin) = self.take.flushed.take() {
            // Sentences the flush knows and we never saw as `Segment` (should not happen; cheap to honour).
            let seen = self.take.inject.seen;
            for segment in fin.committed.into_iter().skip(seen) {
                self.take.inject.seen += 1;
                self.queue_sentence(segment);
            }
            let tail = fin.tail.trim();
            if !tail.is_empty() {
                let start_ms = self.take.inject.last_end_ms;
                self.queue_sentence(Segment { text: tail.to_owned(), refined: None, start_ms, end_ms: duration_ms.max(start_ms) });
            }
            if self.take.inject.segments.is_empty() {
                // The stream produced no text at all: the whole take is the safety net.
                return self.degrade(empty_stream_reason(fin.note.as_deref()));
            }
            return self.close_live_inject();
        }
        // Degraded after at least one sentence: transcribe what came after the last one — from the
        // file for a long take (docs/dictation.md §22).
        if self.take.long.as_ref().is_some_and(LongTake::is_long) {
            return self.run_long_take();
        }
        let Some(recording) = self.take.recording.as_ref() else { return Vec::new() };
        let remainder = recording.slice_from_ms(self.take.inject.last_end_ms);
        if remainder.duration_ms < u64::try_from(MIN_RECORDING.as_millis()).unwrap_or(u64::MAX) || wav::is_silent(&remainder.wav) {
            tracing::info!(remainder_ms = remainder.duration_ms, "nothing after the last pasted sentence; closing");
            return self.close_live_inject();
        }
        let effects = self.stage(ProcessingStage::Transcribing, None);
        let (session, language, transcriber, tx) = (self.status.session, self.take_language(), self.take_transcriber(), self.internal.clone());
        let (vocabulary, script, call) = (self.take.vocabulary.clone(), self.take_script(), AsrCall::take(Some(self.take.origin.clone())));
        self.abort_pipeline();
        self.pipeline = Some(tokio::spawn(async move {
            let result = transcriber
                .transcribe_as(&remainder.wav, language.as_deref(), vocabulary.glossary(), &call)
                .await
                .map(|t| Transcript { text: normalized(script, &t.text), ..t });
            let _ = tx.send(Internal::Remainder { session, result }).await;
        }));
        effects
    }

    /// The remainder's transcript (`live_inject` after a degradation): queued as the last piece.
    fn on_remainder(&mut self, session: u64, result: Result<Transcript, DictationError>) -> Vec<Effect> {
        if session != self.status.session || !matches!(self.status.phase, DictationPhase::Processing { .. }) || self.take.mode != OutputMode::LiveInject {
            return Vec::new();
        }
        self.pipeline = None;
        match result {
            Ok(t) if !t.text.trim().is_empty() => {
                let start_ms = self.take.inject.last_end_ms;
                self.queue_sentence(Segment { text: t.text.trim().to_owned(), refined: None, start_ms, end_ms: self.recording_ms.max(start_ms) });
                self.served_by(t.receipt());
                self.take.served_asr_note = self.take.served_asr_note.max(t.backend_note);
            }
            Ok(_) => tracing::info!(session, "the remainder transcribed to nothing"),
            Err(e) => {
                tracing::warn!(session, failure = %logged::failure(&e), "the remainder's transcription failed; closing with what was pasted");
                let reason = self.take.live_error.take().unwrap_or_default();
                self.take.live_error = Some(format!("{reason}; 补齐失败：{e}"));
            }
        }
        self.close_live_inject()
    }

    /// The last piece is queued: `Inserting` until the injector has taken everything, then `Done`.
    fn close_live_inject(&mut self) -> Vec<Effect> {
        self.take.inject.closing = true;
        self.take.asr_ms = self.take.finalize_ms();
        let written = self.take.inject.text.clone();
        let mut effects = self.stage(ProcessingStage::Inserting, Some(written));
        effects.extend(self.drain_or_finish_live_inject());
        effects
    }

    /// Add one sentence to the run's text and hand it to the injector (or queue it behind the one
    /// in flight; or accumulate it once a paste fell back to the clipboard). The sentence goes
    /// through the dictionary and the rules first (docs/dictation.md §16.3); one they empty is
    /// recorded but not pasted.
    fn queue_sentence(&mut self, segment: Segment) {
        let raw = segment.text.trim().to_owned();
        if raw.is_empty() {
            return;
        }
        let vocabulary = self.take.vocabulary.clone();
        let (processed, hits) = process_final_text(&vocabulary, &raw);
        let waits = self.paste_waits_for_key();
        let li = &mut self.take.inject;
        li.hits.merge(hits);
        join_text(&mut li.raw_text, &raw);
        li.last_end_ms = li.last_end_ms.max(segment.end_ms);
        li.segments.push(segment);
        let sentence = processed.trim();
        if sentence.is_empty() {
            tracing::info!(session = self.status.session, "the vocabulary emptied a sentence; nothing to paste");
            return;
        }
        let prefix = inject_prefix(&li.text, sentence);
        let piece = Piece { idx: li.next_idx, text: format!("{prefix}{sentence}"), chars: sentence.chars().count(), gate: InsertGate::new() };
        li.next_idx += 1;
        join_text(&mut li.text, sentence);
        match &mut li.rest {
            Some(rest) => rest.push_str(&piece.text),
            None if li.in_flight.is_none() && !waits => self.dispatch(piece),
            None => li.queue.push_back(piece),
        }
    }

    /// Hand `piece` to the run's insert session on a blocking thread (docs/dictation.md §14.3):
    /// pasted while the window the take started in is in front and the piece's gate opens; once
    /// another window was found in front, the final write only copies. [`Internal::LiveInjected`]
    /// follows.
    fn dispatch(&mut self, piece: Piece) {
        let (session, idx, text, gate) = (self.status.session, piece.idx, piece.text.clone(), piece.gate.clone());
        let target = self.target();
        let (injector, tx) = (self.injector.clone(), self.internal.clone());
        let li = &mut self.take.inject;
        let copy_only = li.switched && li.writing_rest;
        // While the recording goes on the key says nothing here: [`Self::paste_waits_for_key`].
        let ended = matches!(self.status.phase, DictationPhase::Processing { .. });
        let mut end_key = (ended && !copy_only).then(|| self.end_key.subscribe());
        li.in_flight = Some(piece);
        let insert = li.session.get_or_insert_with(|| Arc::new(Mutex::new(Arc::clone(&injector).begin_insert()))).clone();
        tokio::spawn(async move {
            let blocking = move || -> Result<LivePiece, DictationError> {
                if copy_only {
                    if !gate.begin_delivery() {
                        return Ok(LivePiece::CalledOff);
                    }
                    let note = Some(InjectNote::new(ClipboardCode::TargetChanged, WINDOW_CHANGED));
                    // Copied for another place: without the separator in front of it.
                    let out = injector.copy(text.trim_start()).map(|()| LivePiece::Delivered(Injection { via: Via::Clipboard, note }));
                    gate.delivered();
                    return out;
                }
                let mut insert = insert.lock();
                let switched = std::cell::Cell::new(false);
                let may_deliver = || {
                    if !target.still_there() {
                        switched.set(true);
                        return false;
                    }
                    gate.begin_delivery()
                };
                match insert.piece(&text, &may_deliver) {
                    Ok(Inserted::Delivered(injection)) => {
                        gate.delivered();
                        Ok(LivePiece::Delivered(injection))
                    }
                    Ok(Inserted::Cancelled) if switched.get() => Ok(LivePiece::Switched),
                    Ok(Inserted::Cancelled) => Ok(LivePiece::CalledOff),
                    Err(e) => {
                        gate.delivered();
                        Err(e)
                    }
                }
            };
            end_key_up(end_key.as_mut()).await;
            let result = match tokio::task::spawn_blocking(blocking).await {
                Ok(result) => result,
                Err(e) => Err(DictationError::Inject(format!("injector task failed: {e}"))),
            };
            let _ = tx.send(Internal::LiveInjected { session, idx, result }).await;
        });
    }

    /// One injection came back: count it, or switch to accumulating the rest; then the next one.
    fn on_live_injected(&mut self, session: u64, idx: usize, result: Result<LivePiece, DictationError>) -> Vec<Effect> {
        if session != self.status.session || self.take.mode != OutputMode::LiveInject || self.status.phase.is_terminal() {
            tracing::debug!(session, idx, "live injection for a finished run dropped");
            return Vec::new();
        }
        let li = &mut self.take.inject;
        let Some(piece) = li.in_flight.take_if(|p| p.idx == idx) else {
            tracing::debug!(session, idx, "live injection does not match the piece in flight");
            return Vec::new();
        };
        if li.writing_rest {
            // The final write of everything not pasted: the run's outcome.
            li.writing_rest = false;
            let text = li.rest.take().unwrap_or_default();
            return match result {
                Ok(LivePiece::Delivered(injection)) => self.finish_live_inject(Ok((injection, text))),
                // §14.3: another window is in front now; the rest is copied instead.
                Ok(LivePiece::Switched | LivePiece::CalledOff) => {
                    tracing::info!(session, "the final paste found another window in front; copying the rest");
                    li.switched = true;
                    li.note = Some(InjectNote::new(ClipboardCode::TargetChanged, WINDOW_CHANGED));
                    li.rest = Some(text);
                    self.drain_or_finish_live_inject()
                }
                Err(e) => self.finish_live_inject(Err((e, text))),
            };
        }
        match result {
            Ok(LivePiece::Delivered(Injection { via: Via::Paste, .. })) => {
                li.pasted += 1;
                li.pasted_chars += piece.chars;
            }
            Ok(LivePiece::Delivered(Injection { via: Via::Clipboard, note })) => {
                tracing::info!(session, idx, note = note.as_ref().map(logged::note), "paste fell back to the clipboard; accumulating the rest");
                li.note = note;
                let mut rest = piece.text;
                rest.extend(li.queue.drain(..).map(|p| p.text));
                li.rest = Some(rest);
            }
            Ok(LivePiece::Switched | LivePiece::CalledOff) => {
                // §14.3: another window is in front; this sentence and the rest wait for one copy
                // at the end.
                tracing::info!(session, idx, "another window is in front; no more pasting, the rest is copied at the end");
                li.switched = true;
                li.note = Some(InjectNote::new(ClipboardCode::TargetChanged, WINDOW_CHANGED));
                let mut rest = piece.text;
                rest.extend(li.queue.drain(..).map(|p| p.text));
                li.rest = Some(rest);
            }
            Err(e) => {
                tracing::warn!(session, idx, failure = %logged::failure(&e), "live injection failed; accumulating the rest");
                li.note = Some(InjectNote::other(e.to_string()));
                let mut rest = piece.text;
                rest.extend(li.queue.drain(..).map(|p| p.text));
                li.rest = Some(rest);
            }
        }
        let (pasted, switched) = (li.pasted, li.switched);
        let hidden = self.text_hidden();
        let mut effects = match &self.status.phase {
            // The pill shows the local model's words next to a hidden stream: no pasted marks there.
            // A window switch shows either way (§14.3, 2026-11-23): the text stops arriving.
            DictationPhase::Listening { started_at, ready, live, locked }
                if (!hidden && live.as_ref().is_some_and(|l| l.injected != pasted)) || live.as_ref().is_some_and(|l| l.switched) != switched =>
            {
                let (started_at, ready, locked) = (*started_at, *ready, *locked);
                let mut live = live.clone().unwrap_or_default();
                if !hidden {
                    live.injected = pasted;
                }
                live.switched = switched;
                live.streaming = !hidden;
                vec![self.set_phase(DictationPhase::Listening { started_at, ready, live: Some(live), locked })]
            }
            _ => Vec::new(),
        };
        let waits = self.paste_waits_for_key();
        let li = &mut self.take.inject;
        if li.rest.is_none()
            && !waits
            && let Some(next) = li.queue.pop_front()
        {
            self.dispatch(next);
        }
        effects.extend(self.drain_or_finish_live_inject());
        effects
    }

    /// Closing and the injector is idle: write the accumulated rest, or finish.
    fn drain_or_finish_live_inject(&mut self) -> Vec<Effect> {
        let li = &mut self.take.inject;
        if !li.closing || li.in_flight.is_some() || !li.queue.is_empty() || li.writing_rest {
            return Vec::new();
        }
        match li.rest.clone() {
            Some(rest) if !rest.trim().is_empty() => {
                li.writing_rest = true;
                let piece = Piece { idx: li.next_idx, text: rest, chars: 0, gate: InsertGate::new() };
                li.next_idx += 1;
                self.dispatch(piece);
                Vec::new()
            }
            _ => self.finish_live_inject(Ok((Injection { via: Via::Paste, note: None }, String::new()))),
        }
    }

    /// `Done` (or `Failed` when the final write failed) for a `live_inject` run. `last` is the
    /// outcome of the final delivery with the text it carried (the accumulated rest, or nothing).
    fn finish_live_inject(&mut self, last: Result<(Injection, String), (DictationError, String)>) -> Vec<Effect> {
        self.end_live_session(false);
        let text = self.take.inject.text.clone();
        let raw_text = self.take.inject.raw_text.clone();
        let vocabulary = std::mem::take(&mut self.take.inject.hits);
        let fallback_note = self.take.inject.note.take();
        let (injection, undelivered) = match last {
            Ok((Injection { via: Via::Paste, note }, _)) => (Ok(Injection { via: Via::Paste, note }), None),
            Ok((Injection { via: Via::Clipboard, note }, copied)) => {
                // What the result card offers: only the copied part when sentences were typed —
                // without the separator in front only when it goes to another window.
                let copied = if self.take.inject.switched { copied.trim() } else { copied.trim_end() };
                self.take.inject.copied = (self.take.inject.pasted > 0 && !copied.is_empty()).then(|| copied.to_owned());
                (Ok(Injection { via: Via::Clipboard, note: note.or(fallback_note) }), None)
            }
            Err((e, rest)) => (Err(e), Some(rest)),
        };
        let outcome = PipelineOutcome {
            raw_text,
            text,
            refined: false,
            asr_ms: self.take.asr_ms,
            asr_model: None,
            asr_note: None,
            asr_provider: None,
            asr_fallback: None,
            asr_glossary_sent: None,
            refine_ms: None,
            refine_error: None,
            refine_failure: None,
            refine_model: None,
            refine_provider: None,
            refine_fallback: None,
            vocabulary,
            delivered: Delivered::Sent(injection),
            // docs/dictation.md §28: the user watches live_inject's sentences arrive; no check.
            check: None,
            edit: None,
        };
        self.finish_with(outcome, undelivered)
    }

    /// The copy of a voice edit's or a question's selection came back (§19, §39.3). An empty
    /// selection or a failed copy ends a voice edit before the instruction's final ASR, and makes a
    /// question one about nothing selected; a selection too long for the built-in service ends both.
    fn on_selection_copied(&mut self, session: u64, result: Result<Option<String>, DictationError>) -> Vec<Effect> {
        let running = matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. });
        if session == self.status.session {
            self.take.copying = false;
        }
        let copying = self.take.edit.as_ref().is_some_and(|e| matches!(e.selection, SelectionState::Copying));
        if session != self.status.session || !running || !copying {
            tracing::debug!(session, "selection for a finished take dropped");
            return Vec::new();
        }
        let ask = self.status.kind == TakeKind::Ask;
        let text = match result {
            Ok(Some(text)) if !text.trim().is_empty() => text,
            Ok(_) | Err(_) if ask => {
                tracing::info!(session, read = result.is_ok(), "no selection for the question");
                if let Some(edit) = self.take.edit.as_mut() {
                    edit.selection = SelectionState::Absent;
                }
                return self.try_run_ask();
            }
            Ok(_) => {
                tracing::info!(session, "nothing is selected; the edit take ends");
                return self.abort_take(&DictationError::NoSelection);
            }
            Err(e) => {
                tracing::warn!(session, "the selection could not be read");
                return self.abort_take(&e);
            }
        };
        let chars = text.chars().count();
        if chars > MAX_EDIT_SELECTION_CHARS && !steps::personal_llm(self.refine_provider) {
            tracing::info!(session, chars, "the selection is too long for an edit");
            return self.abort_take(&DictationError::SelectionTooLong(chars));
        }
        tracing::info!(session, chars, "selection copied");
        if let Some(edit) = self.take.edit.as_mut() {
            edit.selection = SelectionState::Ready { text, chars };
        }
        if self.status.kind == TakeKind::TranslateSelection {
            return self.translate_copied();
        }
        if ask {
            self.status.has_selection = true;
            let mut effects = vec![Effect::Status(Box::new(self.status.clone()))];
            effects.extend(self.try_run_ask());
            return effects;
        }
        self.try_run_edit()
    }

    /// The selection to translate is here (docs/dictation.md §39.11). It is the text whose translation
    /// was shown last: that translation takes its place. Otherwise it is translated and shown
    /// ([`run_translation`]).
    fn translate_copied(&mut self) -> Vec<Effect> {
        let Some(EditTake { selection: SelectionState::Ready { text: selection, chars }, .. }) = self.take.edit.take() else { return Vec::new() };
        let session = self.status.session;
        if let Some(shown) = self.translation.take().filter(|shown| shown.source == selection) {
            tracing::info!(session, chars, "the translation shown takes the selection's place");
            let effects = self.stage(ProcessingStage::Inserting, None);
            let rewrite = Rewrite { text: shown.text, selection, long_selection: false, stopped: tokio::time::Instant::now() };
            let (delivery, tx) = (self.delivery(), self.internal.clone());
            self.pipeline = Some(tokio::spawn(async move {
                let (raw_text, text) = (rewrite.selection.clone(), rewrite.text.clone());
                let Insertion::Done { injection, check } = rewrite.deliver(delivery).await else {
                    tracing::debug!(session, "the cancel came before the translation went out");
                    return;
                };
                let outcome = PipelineOutcome { check, ..PipelineOutcome::unspoken(raw_text, text, Delivered::Sent(injection)) };
                let _ = tx.send(Internal::Finished { session, result: Ok(outcome) }).await;
            }));
            return effects;
        }
        let Some(refiner) = self.refiner.clone() else {
            // The key was removed while the text was copied.
            return self.abort_take(&DictationError::TranslateUnavailable(TRANSLATE_NEEDS_AI.to_owned()));
        };
        let into = crate::translation::direction(&selection, &self.translate_target, &self.translate_other);
        let job = TranslationJob {
            session,
            selection,
            into,
            refiner,
            refine_provider: self.refine_provider,
            hints: self.refine_hints(),
            script: self.take_script(),
            tx: self.internal.clone(),
        };
        self.pipeline = Some(tokio::spawn(run_translation(job)));
        Vec::new()
    }

    /// End the current take with `error` before it produced anything: the microphone is released
    /// (a stop already in flight drops its recording when it lands), nothing was uploaded.
    fn abort_take(&mut self, error: &DictationError) -> Vec<Effect> {
        if matches!(self.status.phase, DictationPhase::Listening { .. }) {
            let mut mic = self.mic.lock();
            match std::mem::replace(&mut *mic, Mic::Closed) {
                Mic::Open(capture) => release(capture),
                Mic::Opening { .. } => *mic = Mic::Opening { then: Some(Then::Cancel) },
                Mic::Closed | Mic::Stopping => {}
            }
        }
        self.abort_pipeline();
        self.fail(error, None)
    }

    /// A voice edit whose recording and selection are both here (in either order): the instruction
    /// goes through recognition, the script and the dictionary, the refiner rewrites the selection,
    /// the injector pastes the result ([`run_edit`], docs/dictation.md §19).
    fn try_run_edit(&mut self) -> Vec<Effect> {
        if !matches!(self.status.phase, DictationPhase::Processing { .. }) || self.take.recording.is_none() {
            return Vec::new();
        }
        let Some(SelectionState::Ready { text, chars }) = self.take.edit.as_mut().map(|edit| &mut edit.selection) else { return Vec::new() };
        let (selection, chars) = (std::mem::take(text), *chars);
        self.take.edit = None;
        let Some(refiner) = self.refiner.clone() else {
            // The key was removed while the take ran.
            return self.abort_take(&DictationError::EditUnavailable(EDIT_NEEDS_REFINE.to_owned()));
        };
        // The LLM can change while the user is speaking, after the copy was accepted.
        let long_selection = chars > MAX_EDIT_SELECTION_CHARS;
        if long_selection && !steps::personal_llm(self.refine_provider) {
            return self.abort_take(&DictationError::SelectionTooLong(chars));
        }
        let Some(recording) = self.take.recording.take() else { return Vec::new() };
        let effects = self.stage(ProcessingStage::Transcribing, None);
        let job = EditJob {
            session: self.status.session,
            wav: recording.wav,
            selection,
            long_selection,
            stopped: self.take.timing.stopped.unwrap_or(self.take.timing.pressed),
            language: self.take_language(),
            transcriber: self.transcriber.clone(),
            refiner,
            refine_provider: self.refine_provider,
            hints: self.refine_hints(),
            delivery: self.delivery(),
            vocabulary: self.take.vocabulary.clone(),
            script: self.take_script(),
            tx: self.internal.clone(),
        };
        self.abort_pipeline();
        self.pipeline = Some(tokio::spawn(run_edit(job)));
        effects
    }

    /// A question whose text (or the recording it is recognised from) is here and whose selection
    /// is settled, in either order: it is recognised, brought to the script, corrected by the
    /// dictionary and asked; the answer is shown, or replaces the selection ([`run_ask`],
    /// docs/dictation.md §39.3).
    fn try_run_ask(&mut self) -> Vec<Effect> {
        if !matches!(self.status.phase, DictationPhase::Processing { .. }) || self.take.question.is_none() {
            return Vec::new();
        }
        let selection = match self.take.edit.as_mut().map(|edit| &mut edit.selection) {
            Some(SelectionState::Ready { text, chars }) => Some((std::mem::take(text), *chars)),
            Some(SelectionState::Absent) => None,
            Some(SelectionState::Pending | SelectionState::Copying) | None => return Vec::new(),
        };
        self.take.edit = None;
        let Some(refiner) = self.refiner.clone() else {
            // The key was removed while the take ran.
            return self.abort_take(&DictationError::AskUnavailable(ASK_NEEDS_AI.to_owned()));
        };
        // The LLM can change while the user is speaking, after the copy was accepted.
        let long_selection = selection.as_ref().is_some_and(|(_, chars)| *chars > MAX_EDIT_SELECTION_CHARS);
        if let Some((_, chars)) = selection.as_ref().filter(|_| long_selection && !steps::personal_llm(self.refine_provider)) {
            return self.abort_take(&DictationError::SelectionTooLong(*chars));
        }
        let Some(input) = self.take.question.take() else { return Vec::new() };
        let job = AskJob {
            session: self.status.session,
            input,
            selection: selection.map(|(text, _)| text),
            long_selection,
            stopped: self.take.timing.stopped.unwrap_or(self.take.timing.pressed),
            language: self.take_language(),
            transcriber: self.take_transcriber(),
            refiner,
            refine_provider: self.refine_provider,
            hints: self.refine_hints(),
            delivery: self.delivery(),
            vocabulary: self.take.vocabulary.clone(),
            script: self.take_script(),
            tx: self.internal.clone(),
        };
        self.abort_pipeline();
        self.pipeline = Some(tokio::spawn(run_ask(job)));
        Vec::new()
    }

    /// A home take whose recording is here (docs/dictation.md §36): the command goes through
    /// recognition, the script and the dictionary, then to `link`'s Home Assistant with the
    /// conversation of its last answer while that may still be carried on ([`run_home`]). The take's
    /// gate decides whether a cancel still keeps the command from going out.
    fn run_home(&mut self, recording: Recording, link: HomeLink) -> Vec<Effect> {
        let effects = self.stage(ProcessingStage::Transcribing, None);
        let gate = InsertGate::new();
        self.take.gate = Some(gate.clone());
        let conversation_id = self.home_conversation.as_ref().filter(|(_, at)| at.elapsed() < HOME_CONVERSATION_KEEP).map(|(id, _)| id.clone());
        let job = HomeJob {
            session: self.status.session,
            wav: recording.wav,
            language: self.take_language(),
            transcriber: self.take_transcriber(),
            vocabulary: self.take.vocabulary.clone(),
            script: self.take_script(),
            origin: self.take.origin.clone(),
            link,
            conversation_id,
            gate,
            tx: self.internal.clone(),
        };
        self.abort_pipeline();
        self.pipeline = Some(tokio::spawn(run_home(job)));
        effects
    }

    fn on_capture_started(&mut self, session: u64, result: Result<Box<dyn Capture>, DictationError>, at: tokio::time::Instant) -> Vec<Effect> {
        if session != self.status.session {
            // Opened for a session that is over: release it, nothing to report.
            if let Ok(capture) = result {
                release(capture);
            }
            return Vec::new();
        }
        let mut mic = self.mic.lock();
        let then = match &*mic {
            Mic::Opening { then } => *then,
            // Not opening any more (cancelled and restarted quickly, or a stale duplicate).
            _ => {
                drop(mic);
                if let Ok(capture) = result {
                    release(capture);
                }
                return Vec::new();
            }
        };
        match result {
            Err(e) => {
                *mic = Mic::Closed;
                drop(mic);
                tracing::warn!(failure = %logged::failure(&e), "capture did not start");
                match self.status.phase {
                    // Listening (with or without a stop already requested): the run failed.
                    DictationPhase::Listening { .. } | DictationPhase::Processing { .. } => self.fail(&e, None),
                    _ => Vec::new(),
                }
            }
            Ok(mut capture) => match then {
                None => {
                    self.take.timing.device_open.get_or_insert(at);
                    let (mut tap, mut no_tap) = (None, false);
                    let mut plan = self.live_plan(self.take.mode);
                    // docs/dictation.md §3.5, §12: a fallback model began to stand in after the take
                    // started (the ledger changed while the device opened), so nothing recognises a
                    // streaming take any more: it runs whole, as the next start would. Otherwise it
                    // waited for a flush that never came (the review of 2026-11-24).
                    if plan.text.is_none() && self.take.mode.is_streaming() {
                        tracing::info!(session, mode = self.take.mode.as_str(), "no live source when the device opened: a whole take");
                        self.take.mode = OutputMode::WholeTake;
                        plan = self.live_plan(OutputMode::WholeTake);
                    }
                    if plan.text.is_some() {
                        // docs/dictation.md §11.10: decided once, for both of the take's sessions.
                        self.take.live_plan = plan;
                        match capture.live_pcm() {
                            // §30.2: the scene's language and terms are known once the probe answered.
                            Some(pcm) if self.take.probe == Some(ProbeWait::Alongside) => *self.take.live_tap.get_mut() = Some(pcm),
                            Some(pcm) => tap = Some(pcm),
                            None => no_tap = true,
                        }
                    }
                    let stream = if self.take.long_requested { capture.pcm_stream() } else { None };
                    *mic = Mic::Open(capture);
                    drop(mic);
                    if self.take.long_requested {
                        self.start_long(session, stream);
                    }
                    if let Some(pcm) = tap {
                        self.start_live(session, pcm);
                    }
                    if no_tap {
                        tracing::debug!(session, "capture has no live tap; no preview this run");
                        return self.degrade("capture has no live tap".to_owned());
                    }
                    Vec::new()
                }
                Some(Then::Stop) => {
                    *mic = Mic::Stopping;
                    drop(mic);
                    self.take.timing.device_open.get_or_insert(at);
                    self.begin_stop(capture);
                    // No worker was ever started for this take: nothing will flush.
                    self.degrade("the take ended while the device was opening".to_owned())
                }
                Some(Then::Cancel) => {
                    *mic = Mic::Closed;
                    drop(mic);
                    release(capture);
                    Vec::new()
                }
            },
        }
    }

    fn on_stopped(&mut self, session: u64, result: Result<Recording, DictationError>) -> Vec<Effect> {
        if session != self.status.session || !matches!(self.status.phase, DictationPhase::Processing { .. }) {
            tracing::debug!(session, "recording for a finished session dropped");
            return Vec::new();
        }
        *self.mic.lock() = Mic::Closed;
        let recording = match result {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(failure = %logged::failure(&e), "capture did not stop cleanly");
                return self.fail(&e, None);
            }
        };
        if self.take.long.as_ref().is_some_and(|l| l.closed.is_none()) {
            // docs/dictation.md §22: whether this was a long take is known once the recording
            // thread reports the length.
            self.take.recording = Some(recording);
            return Vec::new();
        }
        self.route_stopped(recording)
    }

    /// The take stopped and (for a long one) its recording thread finished: a take no longer than
    /// its in-memory part goes on as it always did, its file removed; a longer one takes its text
    /// from the file (docs/dictation.md §22).
    fn route_stopped(&mut self, recording: Recording) -> Vec<Effect> {
        if let Some(l) = &self.take.long
            && !l.is_long()
        {
            long::remove(&l.path);
            // A short take is kept as its WAV (below); the copy its first two minutes started goes.
            if let Some(report) = &l.archive {
                remove_dir(&report.dir);
            }
            if let Some((_, task)) = &l.in_flight {
                task.abort();
            }
            self.take.long = None;
        }
        if let Some(l) = &self.take.long {
            let total = l.closed.as_ref().map_or(0, |c| c.0);
            self.recording_ms = total * 1000 / long::RATE;
            // docs/dictation.md §26.3: the copy goes to the cache before the take's text is put
            // together, so what becomes of the take is reported for it.
            let mut effects = self.keep_long();
            if let Some(error) = &self.take.long.as_ref().and_then(|l| l.error.clone()) {
                let error = DictationError::Audio(format!("录音文件未能完整写入：{error}"));
                effects.extend(self.fail(&error, None));
                return effects;
            }
            effects.extend(match self.take.mode {
                // The streaming modes keep their own text; the file serves if they fall back.
                OutputMode::StreamingFinal | OutputMode::LiveInject => {
                    self.take.recording = Some(recording);
                    if self.take.mode == OutputMode::StreamingFinal { self.try_finalize_streaming() } else { self.try_close_live_inject() }
                }
                OutputMode::WholeTake => self.run_long_take(),
            });
            return effects;
        }
        self.recording_ms = recording.duration_ms;
        // `live_inject` with sentences already pasted cannot be an empty take.
        let pasted_something = self.take.mode == OutputMode::LiveInject && !self.take.inject.segments.is_empty();
        if !pasted_something && (recording.duration_ms < u64::try_from(MIN_RECORDING.as_millis()).unwrap_or(u64::MAX) || wav::is_silent(&recording.wav)) {
            tracing::info!(duration_ms = recording.duration_ms, "recording empty or silent; not uploaded");
            return self.fail(&DictationError::NoSpeech, None);
        }
        if self.status.kind == TakeKind::Edit {
            // The instruction waits for the selection when the copy is still out (§19).
            self.take.recording = Some(recording);
            return self.try_run_edit();
        }
        // A home take's command goes to Home Assistant (§36): no recording is kept, nothing goes
        // out to the application in front.
        if let Some(link) = self.take.home.clone() {
            return self.run_home(recording, link);
        }
        let mut effects = self.keep_recording(&recording);
        effects.extend(match self.take.mode {
            OutputMode::WholeTake => self.run_whole_take(recording),
            OutputMode::StreamingFinal => {
                self.take.recording = Some(recording);
                self.try_finalize_streaming()
            }
            OutputMode::LiveInject => {
                self.take.recording = Some(recording);
                self.try_close_live_inject()
            }
        });
        effects
    }

    /// Keep the take's recording in the audio cache (docs/dictation.md §26) when the runtime
    /// asks for it: a dictation take about to be recognised, translated or not — not a voice edit, a
    /// question, or a long take
    /// (its file is its own), not a recording recognised again — under a new id the status names.
    /// What became of it follows when the take ends.
    fn keep_recording(&mut self, recording: &Recording) -> Vec<Effect> {
        if !self.keep_audio || !self.status.kind.is_dictated() || self.take.retake || self.take.long.is_some() {
            return Vec::new();
        }
        let id = Uuid::new_v4();
        self.take.kept = Some(id);
        self.status.recording = Some(id);
        let app = self.take.app.as_ref().map(|a| AppRef { id: a.app_id.clone(), name: a.name.clone() });
        tracing::debug!(session = self.status.session, recording = %id, "keeping the take's recording");
        let at_ms = now_ms().saturating_sub(recording.duration_ms);
        let audio = KeptAudio::Wav(recording.wav.clone());
        vec![Effect::Keep(Box::new(NewRecording { id, at_ms, duration_ms: recording.duration_ms, audio, app, kind: self.status.kind }))]
    }

    /// Hand a long take's copy to the audio cache (docs/dictation.md §26.3), once its recording
    /// thread finished: under a new id the status names. What became of it follows when the take
    /// ends. Nothing for a take without a copy, or one recognised again.
    fn keep_long(&mut self) -> Vec<Effect> {
        if self.take.retake || !self.status.kind.is_dictated() {
            return Vec::new();
        }
        let kind = self.status.kind;
        let app = self.take.app.as_ref().map(|a| AppRef { id: a.app_id.clone(), name: a.name.clone() });
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        let Some(report) = l.archive.as_ref().filter(|r| !l.archive_kept && r.manifest.parts > 0) else { return Vec::new() };
        let id = Uuid::new_v4();
        let new = NewRecording {
            id,
            at_ms: l.at_ms,
            duration_ms: report.manifest.total * 1000 / long::RATE,
            audio: KeptAudio::Parts { dir: report.dir.clone(), bytes: report.bytes },
            app,
            kind,
        };
        l.archive_kept = true;
        self.take.kept = Some(id);
        self.status.recording = Some(id);
        tracing::debug!(session = self.status.session, recording = %id, parts = report.manifest.parts, "keeping the long take's copy");
        vec![Effect::Keep(Box::new(new))]
    }

    /// A long take's capture is open (docs/dictation.md §22): its stream goes to a recording
    /// thread writing `<recordings>/take-….pcm` and cutting segments. A capture without a stream
    /// keeps the whole take in memory, as before. Without a directory or a file the shell's
    /// in-memory part is all there is: the auto-stop moves to its end.
    fn start_long(&mut self, session: u64, stream: Option<Box<dyn PcmStream>>) {
        let Some(stream) = stream else {
            tracing::info!(session, "the capture has no long take's stream; the take stays in memory");
            return;
        };
        let file = match &self.recordings {
            Some(dir) => match long::create_file(dir, session, now_ms()) {
                Ok((file, path)) => Some((stream, file, path)),
                Err(e) => {
                    tracing::warn!(session, error = %e, "the recording file could not be created; the take ends at two minutes");
                    None
                }
            },
            None => {
                tracing::warn!(session, "no recordings directory; the take ends at two minutes");
                None
            }
        };
        let Some((stream, file, path)) = file else {
            if matches!(self.status.phase, DictationPhase::Listening { .. }) {
                self.arm(MAX_RECORDING, |session| Internal::AutoStop { session });
            }
            return;
        };
        let segmenter: Box<dyn Segmenter> = match self.segmenter.as_ref().map(|f| f.create()) {
            Some(Ok(segmenter)) => segmenter,
            Some(Err(why)) => {
                tracing::info!(session, %why, "segmenting the long take with the core's fallback");
                Box::new(EnergySegmenter::new())
            }
            None => Box::new(EnergySegmenter::new()),
        };
        // docs/dictation.md §26.2: a dictation take the cache keeps writes its copy as it records.
        let archive = (self.keep_audio && self.status.kind.is_dictated())
            .then(|| match ArchiveWriter::create(&archive::parts_dir(&path)) {
                Ok(writer) => Some(writer),
                Err(e) => {
                    tracing::warn!(session, error = %e, "the long take's copy could not be started; it is recorded without one");
                    None
                }
            })
            .flatten();
        tracing::info!(session, path = %path.display(), kept = archive.is_some(), "long take: recording to a file");
        self.take.long = Some(LongTake {
            path: path.clone(),
            source: LongSource::File(path.clone()),
            at_ms: now_ms(),
            archiving: archive.is_some(),
            archive: None,
            archive_kept: false,
            stop: Arc::new(AtomicBool::new(false)),
            segments: Vec::new(),
            closed: None,
            error: None,
            in_flight: None,
            recognizing: self.take.mode == OutputMode::WholeTake,
            from: 0,
            finishing: false,
            asr_ms: 0,
            last_error: None,
        });
        let job = long::WriterJob { session, stream, file, path, segmenter, archive, tx: self.internal.clone() };
        tokio::task::spawn_blocking(move || long::run_writer(job));
    }

    /// The recording thread cut a segment: it joins the queue.
    fn on_long_segment(&mut self, session: u64, end: u64) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        let start = l.segments.last().map_or(0, |s| s.end);
        if end <= start {
            return Vec::new();
        }
        l.segments.push(LongSegment { start, end, text: SegmentText::Pending { attempts: 0 } });
        self.recognize_next()
    }

    /// Hand the next segment waiting for its text to the recogniser: one at a time, in order,
    /// from the file. Segments before `from` need none. With nothing left to do, the take may be
    /// finished.
    fn recognize_next(&mut self) -> Vec<Effect> {
        let session = self.status.session;
        let (language, script, transcriber, tx) = (self.take_language(), self.take_script(), self.take_transcriber(), self.internal.clone());
        let glossary = self.take.vocabulary.glossary().to_vec();
        let call = AsrCall::take(Some(self.take.origin.clone()));
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        if !l.recognizing || l.in_flight.is_some() || !l.past_in_memory() {
            return self.long_progress();
        }
        let from = l.from;
        for segment in &mut l.segments {
            if segment.end <= from && matches!(segment.text, SegmentText::Pending { .. }) {
                segment.text = SegmentText::Done(String::new());
            }
        }
        let Some(idx) = l.segments.iter().position(|s| matches!(s.text, SegmentText::Pending { .. })) else {
            let mut effects = self.long_progress();
            effects.extend(self.finish_long());
            return effects;
        };
        let (start, end, source) = (l.segments[idx].start.max(from), l.segments[idx].end, l.source.clone());
        let task = tokio::spawn(async move {
            let wav = tokio::task::spawn_blocking(move || match source {
                LongSource::File(path) => long::read_segment(&path, start, end),
                LongSource::Kept(kept) => Ok(kept.read_segment(start, end)),
            })
            .await;
            let result = match wav {
                Ok(Ok(wav)) => long::recognize_segment(transcriber.as_ref(), &wav, language.as_deref(), &glossary, script, &call).await,
                Ok(Err(e)) => Err(DictationError::Audio(format!("the recording file could not be read: {e}"))),
                Err(e) => Err(DictationError::Audio(format!("segment read task failed: {e}"))),
            };
            let _ = tx.send(Internal::LongRecognized { session, idx, result }).await;
        });
        l.in_flight = Some((idx, task));
        self.long_progress()
    }

    /// A segment came back: its text, or one more failed try (twice, and the text says the span
    /// was not recognised).
    fn on_long_recognized(&mut self, session: u64, idx: usize, result: Result<Transcript, DictationError>) -> Vec<Effect> {
        if session != self.status.session {
            return Vec::new();
        }
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        if l.in_flight.as_ref().map(|(i, _)| *i) != Some(idx) {
            return Vec::new();
        }
        l.in_flight = None;
        let segment = &mut l.segments[idx];
        let mut served = None;
        match result {
            Ok(t) => {
                l.asr_ms += t.latency_ms;
                self.take.served_asr_note = self.take.served_asr_note.max(t.backend_note);
                if !t.text.trim().is_empty() {
                    served = Some(t.receipt());
                }
                segment.text = SegmentText::Done(t.text);
            }
            Err(e) => {
                let attempts = match segment.text {
                    SegmentText::Pending { attempts } => attempts + 1,
                    _ => 1,
                };
                tracing::warn!(session, idx, attempts, failure = %logged::failure(&e), "a segment of the long take was not recognised");
                segment.text = if attempts >= long::SEGMENT_ATTEMPTS { SegmentText::Failed } else { SegmentText::Pending { attempts } };
                l.last_error = Some(e);
            }
        }
        if let Some(receipt) = served {
            self.served_by(receipt);
        }
        self.recognize_next()
    }

    /// The recording thread finished. For the current take: its length, gaps and copy are kept, and
    /// a stop that is already here is routed. A file nobody follows any more is removed, and its
    /// copy goes to the audio cache when its take was long and cancelled or failed (§26.3).
    fn on_long_closed(
        &mut self,
        session: u64,
        path: PathBuf,
        total: u64,
        gaps: Vec<(u64, u64)>,
        error: Option<String>,
        archive: Option<ArchiveReport>,
    ) -> Vec<Effect> {
        let current = session == self.status.session && self.take.long.as_ref().is_some_and(|l| l.path == path);
        if !current {
            long::remove(&path);
            let orphan = self.orphans.iter().position(|o| o.path == path).map(|i| self.orphans.swap_remove(i));
            return match (orphan.and_then(|o| o.keep), archive) {
                (Some(keep), Some(report)) if report.manifest.total > long::IN_MEMORY && report.manifest.parts > 0 => {
                    tracing::info!(session, recording = %keep.id, "the ended long take's copy is kept");
                    let new = NewRecording {
                        id: keep.id,
                        at_ms: keep.at_ms,
                        duration_ms: report.manifest.total * 1000 / long::RATE,
                        audio: KeptAudio::Parts { dir: report.dir, bytes: report.bytes },
                        app: keep.app,
                        kind: keep.kind,
                    };
                    vec![Effect::Keep(Box::new(new)), Effect::Kept { recording: keep.id, status: keep.status }]
                }
                (_, Some(report)) => {
                    remove_dir(&report.dir);
                    Vec::new()
                }
                _ => Vec::new(),
            };
        }
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        l.closed = Some((total, gaps));
        l.error = error;
        l.archive = archive;
        match (&self.status.phase, self.take.recording.take()) {
            (DictationPhase::Processing { .. }, Some(recording)) => self.route_stopped(recording),
            (_, recording) => {
                self.take.recording = recording;
                // The stream closed without a stop (the device went away): the stop that follows
                // routes; recognition may already have finished its queue.
                self.recognize_next()
            }
        }
    }

    /// Take the text from the file: recognise what is left, then put it together
    /// (docs/dictation.md §22).
    fn run_long_take(&mut self) -> Vec<Effect> {
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        l.recognizing = true;
        l.finishing = true;
        let refine = self.status.kind.is_dictated() && self.take_refine_enabled() && self.take.mode == OutputMode::WholeTake;
        self.announce_preset(refine);
        let mut effects = self.stage(ProcessingStage::Transcribing, None);
        effects.extend(self.recognize_next());
        effects
    }

    /// A streaming take fell back while long (docs/dictation.md §22): its text comes from the file
    /// from `from` on; recognition starts now, the stop routes the rest.
    fn long_fallback(&mut self, from: u64) -> Vec<Effect> {
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        l.recognizing = true;
        l.from = from;
        if matches!(self.status.phase, DictationPhase::Processing { .. }) && l.is_long() {
            return self.run_long_take();
        }
        self.recognize_next()
    }

    /// Every segment is back and the take was routed to its file: the text is put together (the
    /// file is removed), then it goes on as a whole take's text — or, in `live_inject`, as the
    /// remainder after the pasted sentences.
    fn finish_long(&mut self) -> Vec<Effect> {
        let ready = self
            .take
            .long
            .as_ref()
            .is_some_and(|l| l.finishing && l.closed.is_some() && l.in_flight.is_none() && matches!(self.status.phase, DictationPhase::Processing { .. }));
        if !ready {
            return Vec::new();
        }
        let Some(l) = self.take.long.as_mut() else { return Vec::new() };
        l.finishing = false;
        let from = l.from;
        let pieces: Vec<(u64, u64, Option<String>)> = l
            .segments
            .iter()
            .filter(|s| s.end > from)
            .map(|s| {
                let text = match &s.text {
                    SegmentText::Done(t) => Some(t.clone()),
                    SegmentText::Failed | SegmentText::Pending { .. } => None,
                };
                (s.start.max(from), s.end, text)
            })
            .collect();
        let gaps: Vec<(u64, u64)> = l.closed.as_ref().map_or_else(Vec::new, |c| c.1.iter().filter(|g| g.1 > from).map(|g| (g.0.max(from), g.1)).collect());
        let recognised = pieces.iter().any(|p| p.2.as_deref().is_some_and(|t| !t.trim().is_empty()));
        let text = long::assemble(&pieces, &gaps);
        let (asr_ms, error) = (l.asr_ms, l.last_error.take());
        if let LongSource::File(path) = &l.source {
            long::remove(path);
        }
        if !recognised {
            // Placeholders alone are no text: the take failed like a whole take whose recognition
            // failed (silence: nothing was said); `live_inject` closes with what it pasted.
            if self.take.mode == OutputMode::LiveInject {
                if let Some(e) = error {
                    let reason = self.take.live_error.take().unwrap_or_default();
                    self.take.live_error = Some(format!("{reason}; 补齐失败：{e}"));
                }
                return self.close_live_inject();
            }
            return self.fail(&error.unwrap_or(DictationError::NoSpeech), None);
        }
        if self.take.mode == OutputMode::LiveInject {
            let start_ms = self.take.inject.last_end_ms;
            if !text.trim().is_empty() {
                self.queue_sentence(Segment { text, refined: None, start_ms, end_ms: self.recording_ms.max(start_ms) });
            }
            return self.close_live_inject();
        }
        self.run_text(PipelineInput::Text { raw_text: text, asr_ms }, true)
    }

    /// The status's segment count (docs/dictation.md §22): while the take's segments are
    /// recognised, once it is past its first two minutes — listening, and processing until the
    /// take ends (`terminal` clears it).
    fn long_progress(&mut self) -> Vec<Effect> {
        let Some(l) = &self.take.long else { return Vec::new() };
        let progress = l.progress();
        let shown = matches!(self.status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. }) && l.recognizing && l.past_in_memory();
        let segments = shown.then_some(progress);
        if self.status.segments == segments {
            return Vec::new();
        }
        self.status.segments = segments;
        vec![Effect::Status(Box::new(self.status.clone()))]
    }

    /// The take is over (done, failed, cancelled): its recognition stops and its file goes — now
    /// if the recording thread is done, when it reports otherwise. Its copy went to the cache, or
    /// goes now; a take that ends in `phase` before its recording thread did is kept when it was
    /// long and was cancelled or failed (docs/dictation.md §26.3), which is known once the thread
    /// reports. A kept recording recognised again stays the cache's.
    fn discard_long(&mut self, phase: &DictationPhase) {
        let Some(l) = self.take.long.take() else { return };
        l.stop.store(true, Ordering::SeqCst);
        if let Some((_, task)) = &l.in_flight {
            task.abort();
        }
        let LongSource::File(path) = &l.source else { return };
        if l.closed.is_some() {
            long::remove(path);
            if let Some(report) = l.archive.as_ref().filter(|_| !l.archive_kept) {
                remove_dir(&report.dir);
            }
            return;
        }
        let ended = matches!(phase, DictationPhase::Cancelled { .. } | DictationPhase::Failed { .. });
        // A question's recording is not kept, whatever the take was when it began (§39.3).
        let keep = (l.archiving && ended && self.keep_audio && self.status.kind.is_dictated()).then(|| {
            let id = Uuid::new_v4();
            self.status.recording = Some(id);
            let app = self.take.app.as_ref().map(|a| AppRef { id: a.app_id.clone(), name: a.name.clone() });
            OrphanKeep { id, at_ms: l.at_ms, app, kind: self.status.kind, status: unrecognised(phase) }
        });
        self.orphans.push(Orphan { path: path.clone(), keep });
    }

    /// The whole take goes to the transcriber (docs/dictation.md §2).
    fn run_whole_take(&mut self, recording: Recording) -> Vec<Effect> {
        let refine = self.status.kind.is_dictated() && self.take_refine_enabled();
        self.announce_preset(refine);
        let mut effects = self.stage(ProcessingStage::Transcribing, None);
        effects.extend(self.run_text(PipelineInput::Wav(recording.wav), false));
        effects
    }

    fn finish(&mut self, outcome: PipelineOutcome) -> Vec<Effect> {
        let text = outcome.text.clone();
        self.finish_with(outcome, Some(text))
    }

    /// Enter `Done` (or `Failed` with `undelivered` when the injection failed) and record the run.
    fn finish_with(&mut self, outcome: PipelineOutcome, undelivered: Option<String>) -> Vec<Effect> {
        let PipelineOutcome {
            raw_text,
            text,
            refined,
            asr_ms,
            asr_model,
            asr_note,
            asr_provider,
            asr_fallback,
            asr_glossary_sent,
            refine_ms,
            refine_error,
            refine_failure,
            refine_model,
            refine_provider,
            refine_fallback,
            vocabulary,
            delivered,
            check,
            edit,
        } = outcome;
        // The entry is what became of a kept recording (docs/dictation.md §26), whether the text
        // reached the application or not: the take's end must not report it unrecognised.
        let kept = self.take.kept.take();
        let mode = self.take.mode;
        // A long take's recording file goes with the take (`terminal`), whichever text it took.
        let segments =
            if mode.is_streaming() { Some(std::mem::take(&mut self.take.inject.segments)) } else { self.take.long.as_ref().map(long_history_segments) };
        let live_error = if self.take.requested.is_streaming() { self.take.live_error.clone() } else { None };
        let ((take_asr_model, take_asr_provider), (take_refine_model, take_refine_provider)) = self.take_models();
        // docs/dictation.md §30.6: whether the recognition the text came from got the glossary.
        let glossary_sent = asr_glossary_sent.or(self.take.served_asr.glossary_sent);
        // docs/dictation.md §3.5, §3.14: who wrote the text, from one answer — the pipeline's own
        // recognition, else the stream's or the segments' receipt, else the take's selected model.
        let recognised = match asr_model {
            Some(model) => Receipt { model: Some(model), provider: asr_provider, fallback: asr_fallback, glossary_sent: asr_glossary_sent },
            None => self.take.served_asr.clone(),
        };
        let cleaned = match refine_model.filter(|m| !m.is_empty()) {
            Some(model) => Receipt { model: Some(model), provider: refine_provider, fallback: refine_fallback, glossary_sent: None },
            None => Receipt::default(),
        };
        // docs/dictation.md §30.1: the timeline as the take ends.
        let timing = self.take.timing.finish();
        let translates_selection = self.status.kind == TakeKind::TranslateSelection;
        let mut entry = HistoryEntry {
            id: Uuid::new_v4(),
            at_ms: now_ms(),
            raw_text: raw_text.clone(),
            text: text.clone(),
            refined,
            // §39.11: nothing was said, so nothing was recognised.
            asr_model: if translates_selection { String::new() } else { recognised.model.unwrap_or(take_asr_model) },
            asr_note: asr_note.max(self.take.served_asr_note),
            asr_provider: (!translates_selection).then(|| recognised.provider.unwrap_or(take_asr_provider)),
            asr_fallback: recognised.fallback,
            refine_model: if refined { Some(cleaned.model.unwrap_or(take_refine_model)) } else { None },
            refine_provider: if refined { cleaned.provider.or(take_refine_provider) } else { None },
            refine_fallback: if refined { cleaned.fallback } else { None },
            duration_ms: self.recording_ms,
            asr_ms,
            refine_ms,
            refine_failure,
            // The fixed sentences of a clean-up that never ran (unconfigured, too long) and of an
            // empty answer say no more than their kind; a failed request carries the service's words.
            refine_error: refine_failure.filter(|f| f.has_service_words()).and(refine_error.clone()),
            outcome: Outcome::Failed { reason: String::new() },
            starred: false,
            mode,
            segments: segments.clone(),
            live_error: live_error.clone(),
            vocabulary: vocabulary.into_option(),
            dictionary_id: self.take_dictionary_id(),
            kind: self.status.kind,
            edit: edit.map(|e| *e),
            app: self.take.app.as_ref().map(|a| AppRef { id: a.app_id.clone(), name: a.name.clone() }),
            scene: self.take.scene.as_ref().map(Scene::to_ref),
            // A voice edit rewrites with its own instruction (§19), never a preset; a question's
            // answer has none either.
            preset: (refined && self.status.kind.is_dictated()).then(|| self.take_preset().to_ref()),
            // §21.7: a translation's differences from the recognised text teach the dictionary
            // nothing; a take already in the output language was not translated and still does.
            // §39.2: what the user asked to translate always says into what.
            output_language: if self.status.kind == TakeKind::Translate {
                self.take_output_language()
            } else if refined && self.status.kind == TakeKind::Dictation {
                let spoken = self.take_language();
                self.take_output_language().filter(|code| crate::script::translates(&raw_text, spoken.as_deref(), code))
            } else {
                None
            },
            origin: None,
            processed: None,
            corrected: None,
            file: None,
            timing: Some(timing),
            glossary_sent,
        };
        let linked = kept.map(|recording| Effect::Kept { recording, status: KeptStatus::Recognized { entry: entry.id } });
        let injection = match delivered {
            Delivered::Sent(injection) => injection,
            Delivered::Shown { question, truncated, replacement, language } => {
                // docs/dictation.md §39.3, §39.11: the answer is read, not inserted.
                entry.outcome = Outcome::Answered;
                let translation = (translates_selection && replacement).then(|| ShownTranslation { source: question.clone(), text: text.clone() });
                if translates_selection {
                    entry.output_language.clone_from(&language);
                }
                let mut effects = self.terminal(DictationPhase::Replied { question, text, truncated, replacement, language }, DWELL);
                self.translation = translation;
                effects.push(Effect::Record(Box::new(entry)));
                effects.extend(linked);
                return effects;
            }
        };
        match injection {
            Ok(Injection { via, note }) => {
                let clipboard_code = note.as_ref().filter(|_| via == Via::Clipboard).map(|n| n.code);
                // §28: only a paste is checked.
                let check = check.filter(|_| via == Via::Paste);
                entry.outcome = match (via, note) {
                    (Via::Paste, _) => Outcome::Inserted { via: Via::Paste, check },
                    (Via::Clipboard, Some(note)) => Outcome::clipboard(note),
                    (Via::Clipboard, None) => Outcome::Inserted { via: Via::Clipboard, check: None },
                };
                // §14.3: the window changed and the text waits on the clipboard; §14.9: so it does
                // when the system did not allow the paste; §28: the text did not reach the field.
                // The pill says so a little longer, like a failure that kept its text (or until it
                // is closed, `terminal`). Another clipboard fallback (no permission, an elevated
                // window, secure input, no paste tool, …) keeps the usual dwell: its 「已复制」 is
                // what says the text was not pasted. A paste, and a copy on purpose (仅复制到剪贴板,
                // 重新识别), stay as long as 设置 › 说话「写入后保留提示」 says (§2, `done_dwell_ms`),
                // also when the text was not polished: the main window and the history say why
                // (§3.6). Switched off, the pill closes at once (`closes`) and the phase stays
                // `CLOSED_DONE_DWELL` for the main window's and the phone's line about the take.
                let chosen = done_dwell(self.done_dwell_ms);
                let (dwell, closes) = if carded(clipboard_code) || check == Some(InsertCheck::NotWritten) {
                    (DWELL_WITH_TEXT, false)
                } else if clipboard_code.is_some() {
                    (DWELL, false)
                } else if chosen.is_zero() {
                    (CLOSED_DONE_DWELL, true)
                } else {
                    (chosen, false)
                };
                let phase = DictationPhase::Done {
                    chars: text.chars().count(),
                    text,
                    raw_text,
                    via,
                    refined,
                    duration_ms: self.recording_ms,
                    asr_ms,
                    refine_ms,
                    refine_error,
                    refine_failure,
                    mode,
                    segments,
                    live_error,
                    clipboard_code,
                    check,
                    timing: Some(Box::new(timing)),
                    rest: self.take.inject.copied.take(),
                    closes,
                };
                let mut effects = self.terminal(phase, dwell);
                // §39.11: a translation that takes its text's place is in the history since it was shown.
                effects.extend((!translates_selection).then(|| Effect::Record(Box::new(entry))));
                effects.extend(linked);
                effects
            }
            Err(e) => {
                entry.outcome = Outcome::Failed { reason: e.to_string() };
                let mut effects = self.fail(&e, undelivered);
                effects.extend((!translates_selection).then(|| Effect::Record(Box::new(entry))));
                effects.extend(linked);
                effects
            }
        }
    }

    /// Enter `Failed` with the error's stage code; the dwell is longer when there is text the user
    /// may still want to copy, and when the pill offers to set up the missing AI service (§28).
    fn fail(&mut self, error: &DictationError, text: Option<String>) -> Vec<Effect> {
        let code = FailureCode::from(error);
        self.take.failure = Some(logged::failure(error));
        let dwell = if text.is_some() || code.needs_ai() { DWELL_WITH_TEXT } else { DWELL };
        self.terminal(DictationPhase::Failed { code, message: error.to_string(), text }, dwell)
    }

    /// Enter `Answered` with Home Assistant's answer (docs/dictation.md §36) and keep the
    /// conversation it belongs to for the next home take — unless the settings name another
    /// Home Assistant by now. Nothing is recorded, kept or typed: a home take writes no history
    /// entry. An answer Home Assistant did not carry out is a result card (`is_card`); the others
    /// dwell like a text.
    fn finish_home(&mut self, outcome: HomeTakeOutcome) -> Vec<Effect> {
        let HomeTakeOutcome { raw_text, text, asr_ms, glossary_sent, outcome: HomeOutcome { answer, conversation_id, latency_ms } } = outcome;
        if matches!((&self.home, &self.take.home), (Some(now), Some(then)) if now.connection == then.connection) {
            self.home_conversation = conversation_id.map(|id| (id, tokio::time::Instant::now()));
        }
        let timing = self.take.timing.finish();
        // What only a home take has to say (no command, no answer), next to the line every take
        // ends with.
        tracing::info!(
            session = self.status.session,
            kind = answer.kind.as_str(),
            asr_ms,
            glossary_sent,
            latency_ms,
            home_ms = ?timing.home_ms,
            done_ms = timing.done_ms,
            "home take answered"
        );
        let phase =
            DictationPhase::Answered { text, raw_text, duration_ms: self.recording_ms, asr_ms, answer: Box::new(answer), timing: Some(Box::new(timing)) };
        self.terminal(phase, DWELL_WITH_TEXT)
    }

    /// A home take that ended without an answer (docs/dictation.md §36): a request to Home
    /// Assistant that failed is a result card (`is_card`) that dwells like a text; a failure before
    /// it (the recognition, no speech) ends as any take's does.
    fn fail_home(&mut self, error: &DictationError) -> Vec<Effect> {
        if !matches!(error, DictationError::Home(_)) {
            return self.fail(error, None);
        }
        tracing::warn!(session = self.status.session, error = %error, "the home take's request failed");
        self.take.failure = Some(logged::failure(error));
        self.terminal(DictationPhase::Failed { code: FailureCode::from(error), message: error.to_string(), text: None }, DWELL_WITH_TEXT)
    }

    /// Enter a terminal phase and arm its dwell timer. A kept recording no entry was made from
    /// (docs/dictation.md §26) is reported with why: the failure, or the cancel.
    fn terminal(&mut self, phase: DictationPhase, dwell: Duration) -> Vec<Effect> {
        // A cancellation or failure before an EditJob or an AskJob took ownership must also drop the
        // selection and any instruction or question waiting for its copy.
        if self.status.kind.reads_selection() {
            self.take.edit = None;
            self.take.recording = None;
            self.take.question = None;
        }
        // §39.11: the translation shown before this take is not what the user looks at any more.
        self.translation = None;
        self.log_end(&phase);
        self.end_live_session(false);
        self.discard_long(&phase);
        self.status.segments = None;
        self.disarm();
        // docs/dictation.md §28: a result card stays until it is closed or the next take starts,
        // when the shell shows cards and 识别结果卡片常驻 is on; the dwell is kept for the moment
        // the setting is switched off.
        if matches!(phase, DictationPhase::Replied { .. }) {
            // docs/dictation.md §39.3: an answer is read at the user's pace. It stays until it is
            // closed or the next take starts, whatever the settings say.
            self.pinned = None;
        } else if self.result_cards && self.is_card(&phase) && self.result_cards_stay {
            self.pinned = Some(dwell);
        } else {
            self.pinned = None;
            self.arm(dwell, |session| Internal::DwellOver { session });
        }
        let unrecognised = self.take.kept.take().map(|recording| Effect::Kept { recording, status: unrecognised(&phase) });
        let mut effects = vec![self.set_phase(phase)];
        effects.extend(unrecognised);
        effects
    }

    /// The line every take ends with: how it ended, how its text went out, the length of the
    /// recording and the timeline (docs/dictation.md §30.1). No text, no name.
    fn log_end(&mut self, phase: &DictationPhase) {
        let failure = self.take.failure.take();
        let measured = match phase {
            DictationPhase::Done { timing, .. } | DictationPhase::Answered { timing, .. } => timing.as_deref().copied(),
            _ => None,
        };
        let timing = measured.unwrap_or_else(|| self.take.timing.finish());
        let (mut via, mut clipboard_code, mut check, mut refined, mut unpolished, mut chars) = (None, None, None, None, None, None);
        let outcome = match phase {
            DictationPhase::Done { via: how, clipboard_code: code, check: read, refined: polished, refine_failure, chars: count, .. } => {
                via = Some(if *how == Via::Paste { "paste" } else { "clipboard" });
                clipboard_code = code.as_ref().map(logged::kind);
                check = read.map(InsertCheck::as_str);
                refined = Some(*polished);
                unpolished = refine_failure.as_ref().map(logged::kind);
                chars = Some(*count);
                if *how == Via::Paste { "delivered" } else { "copied" }
            }
            DictationPhase::Answered { .. } | DictationPhase::Replied { .. } => "answered",
            DictationPhase::Failed { code: FailureCode::NoSpeech, .. } => "nothing_said",
            DictationPhase::Failed { .. } => "failed",
            DictationPhase::Cancelled { injected_chars } => {
                chars = (*injected_chars > 0).then_some(*injected_chars);
                "cancelled"
            }
            DictationPhase::Idle | DictationPhase::Listening { .. } | DictationPhase::Processing { .. } => return,
        };
        tracing::info!(
            session = self.status.session,
            kind = self.status.kind.as_str(),
            outcome,
            failure,
            mode = self.take.mode.as_str(),
            via,
            clipboard_code,
            check,
            chars,
            refined,
            unpolished,
            recorded_ms = self.recorded_ms(),
            device_open_ms = timing.device_open_ms,
            first_audio_ms = timing.first_audio_ms,
            first_text_ms = timing.first_text_ms,
            released_ms = timing.released_ms,
            tail_ms = timing.tail_ms,
            asr_ms = timing.asr_ms,
            refine_ms = timing.refine_ms,
            insert_ms = timing.insert_ms,
            home_ms = timing.home_ms,
            done_ms = timing.done_ms,
            "take timing"
        );
    }

    /// How long the take recorded: the recording's length, or, for a take that ended before there
    /// was one, how long the microphone was open.
    fn recorded_ms(&self) -> u64 {
        if self.recording_ms > 0 {
            return self.recording_ms;
        }
        let timing = &self.take.timing;
        let ended = timing.stopped.unwrap_or_else(tokio::time::Instant::now);
        timing.first_audio.or(timing.device_open).map_or(0, |open| TimingMarks::ms(open, ended))
    }

    fn set_phase(&mut self, phase: DictationPhase) -> Effect {
        // Phase names only: transcripts never reach the log.
        let name = match &phase {
            DictationPhase::Idle => "idle",
            DictationPhase::Listening { .. } => "listening",
            DictationPhase::Processing { .. } => "processing",
            DictationPhase::Done { .. } => "done",
            DictationPhase::Answered { .. } => "answered",
            DictationPhase::Replied { .. } => "replied",
            DictationPhase::Failed { .. } => "failed",
            DictationPhase::Cancelled { .. } => "cancelled",
        };
        tracing::info!(session = self.status.session, phase = name, kind = self.status.kind.as_str(), "dictation phase");
        if let DictationPhase::Processing { stage, .. } = &phase {
            self.take.timing.stage(*stage);
        }
        if phase == DictationPhase::Idle {
            // The take is over: its context and preset go with it (the next start probes afresh).
            self.status.context = None;
            self.status.preset = None;
            self.status.source = None;
            self.status.segments = None;
            self.status.recording = None;
            self.status.retake = false;
            self.status.has_selection = false;
        }
        self.status.phase = phase;
        Effect::Status(Box::new(self.status.clone()))
    }

    /// Replace the armed timer with one that fires `make(session)` after `after`. The deadline is
    /// fixed here, not when the task first runs, so it measures from the transition itself.
    fn arm(&mut self, after: Duration, make: fn(u64) -> Internal) {
        self.disarm();
        let session = self.status.session;
        let tx = self.internal.clone();
        let deadline = tokio::time::Instant::now() + after;
        self.timer = Some(tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            let _ = tx.send(make(session)).await;
        }));
    }

    fn disarm(&mut self) {
        if let Some(t) = self.timer.take() {
            t.abort();
        }
    }

    fn abort_pipeline(&mut self) {
        if let Some(p) = self.pipeline.take() {
            p.abort();
        }
    }
}

impl Drop for DictationEngine {
    fn drop(&mut self) {
        self.disarm();
        self.abort_pipeline();
        if let Mic::Open(capture) = std::mem::replace(&mut *self.mic.lock(), Mic::Closed)
            && let Err(e) = capture.stop()
        {
            tracing::debug!(failure = %logged::failure(&e), "capture stop on shutdown failed");
        }
    }
}

/// A clipboard fallback whose text waits for the user and whose reason is a result card
/// (docs/dictation.md §28.4): another window came to the front (§14.3), or the system did not allow
/// the paste or GNOME's remote interaction could not be used for it (§14.9). The other fallbacks
/// keep the short dwell.
fn carded(code: Option<ClipboardCode>) -> bool {
    matches!(code, Some(ClipboardCode::TargetChanged | ClipboardCode::RemoteDenied | ClipboardCode::RemoteUnavailable))
}

/// What became of a kept recording whose take ended in `phase` without an entry
/// (docs/dictation.md §26).
fn unrecognised(phase: &DictationPhase) -> KeptStatus {
    match phase {
        DictationPhase::Failed { code, message, .. } => KeptStatus::Failed { code: *code, message: message.clone() },
        DictationPhase::Cancelled { .. } => KeptStatus::Cancelled,
        // Not reached: a take that ends in `Done` made an entry, and neither a home take that ends in
        // `Answered` (§36) nor a question that ends in `Replied` (§39.3) keeps a recording.
        DictationPhase::Idle
        | DictationPhase::Listening { .. }
        | DictationPhase::Processing { .. }
        | DictationPhase::Done { .. }
        | DictationPhase::Answered { .. }
        | DictationPhase::Replied { .. } => KeptStatus::Interrupted,
    }
}

/// Cut a kept recording into segments as its recording thread would have (docs/dictation.md §22):
/// with the shell's segmenter when it has one, the core's otherwise; `stop` ends it early.
fn cut_kept(kept: &KeptLong, factory: Option<&dyn SegmenterFactory>, stop: &AtomicBool) -> Vec<u64> {
    let mut segmenter: Box<dyn Segmenter> = match factory.map(SegmenterFactory::create) {
        Some(Ok(segmenter)) => segmenter,
        Some(Err(why)) => {
            tracing::info!(%why, "cutting the kept recording with the core's fallback");
            Box::new(EnergySegmenter::new())
        }
        None => Box::new(EnergySegmenter::new()),
    };
    let mut cuts = Vec::new();
    let mut samples = Vec::new();
    kept.for_each_part(stop, |part| {
        samples.clear();
        samples.extend(part.iter().map(|&s| f32::from(s) / 32_768.0));
        cuts.extend(segmenter.push(&samples));
    });
    cuts.extend(segmenter.finish());
    cuts
}

/// Remove a long take's copy the audio cache does not keep; one that is gone is not an error.
fn remove_dir(dir: &Path) {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => tracing::debug!(dir = %dir.display(), "the long take's copy was removed"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(dir = %dir.display(), error = %e, "the long take's copy could not be removed"),
    }
}

/// A long take's segments as the history keeps them (docs/dictation.md §22): each segment's time
/// and text, one that was not recognised as the placeholder; silent ones carry nothing and are left
/// out.
fn long_history_segments(l: &LongTake) -> Vec<Segment> {
    let ms = |sample: u64| sample * 1000 / long::RATE;
    l.segments
        .iter()
        .filter(|s| s.end > l.from && !matches!(&s.text, SegmentText::Done(t) if t.trim().is_empty()))
        .map(|s| Segment {
            text: match &s.text {
                SegmentText::Done(t) => t.clone(),
                SegmentText::Failed | SegmentText::Pending { .. } => long::unrecognised(s.start, s.end),
            },
            refined: None,
            start_ms: ms(s.start.max(l.from)),
            end_ms: ms(s.end),
        })
        .collect()
}

/// Which of a take's live sessions a worker runs (docs/dictation.md §11.10).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LiveRole {
    /// The session that recognises the take: its sentences are the streaming modes' text, and
    /// the pill shows them unless they are hidden.
    Text,
    /// The local model's next to a hidden realtime stream or built-in service: only the pill uses
    /// its words.
    Shown,
}

struct LiveJob {
    session: u64,
    pcm: Box<dyn LivePcm>,
    streaming: Arc<dyn StreamingTranscriber>,
    role: LiveRole,
    language: Option<String>,
    /// The script partials, sentences and the flush are normalised to (docs/dictation.md §17).
    script: ChineseScript,
    /// The take was cancelled while listening: end without the flush.
    cancelled: Arc<AtomicBool>,
    tx: mpsc::Sender<Internal>,
}

/// The live decode loop (docs/dictation.md §11), on a blocking thread: open the streaming
/// session, then read the tap in the recogniser's steps, `feed`, `poll` until `Idle`,
/// forwarding partials at most every [`PARTIAL_THROTTLE`] and every endpoint at once. When the
/// tap closes the session is flushed and [`Internal::StreamFinished`] carries the result. Every
/// failure — open, tap overrun, decoder error, a panic in the recogniser — becomes one
/// [`Internal::StreamDegraded`] and ends the worker; the recording never notices.
fn run_live(job: LiveJob) {
    let LiveJob { session, mut pcm, streaming, role, language, script, cancelled, tx } = job;
    let failed = |step: &str, e: &DictationError| Told { shown: format!("{step}: {e}"), logged: format!("{step}: {}", logged::failure(e)) };
    let degrade = |reason: Told, served: Receipt| {
        let event = match role {
            LiveRole::Text => Internal::StreamDegraded { session, reason, served },
            LiveRole::Shown => Internal::Shown { session, event: ShownEvent::Degraded(reason) },
        };
        let _ = tx.blocking_send(event);
    };
    let mut stream = match std::panic::catch_unwind(AssertUnwindSafe(|| streaming.open(language.as_deref()))) {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return degrade(failed("open", &e), Receipt::default()),
        Err(_) => return degrade("open: recogniser panicked".into(), Receipt::default()),
    };
    // docs/dictation.md §11.10: whose model the text session's words come from, for the pill's tag
    // — known at the open for a fallback chain's stream, after the first answer for a preview
    // decoded again.
    let mut served: Option<ProviderId> = None;
    let mut report_served = |stream: &dyn StreamingSession| {
        if role == LiveRole::Text
            && let (Some(provider), _) = stream.served()
            && served != Some(provider)
        {
            served = Some(provider);
            let _ = tx.blocking_send(Internal::LiveServed { session, provider });
        }
    };
    report_served(stream.as_ref());
    let step = streaming.chunk_samples();
    let mut buf = vec![0.0_f32; step];
    let mut pending: Vec<f32> = Vec::with_capacity(step * 2);
    let mut throttle = PartialThrottle::default();
    let partial = |current: &str| {
        let current = normalized(script, current);
        let event = match role {
            LiveRole::Text => Internal::Partial { session, current },
            LiveRole::Shown => Internal::Shown { session, event: ShownEvent::Partial(current) },
        };
        let _ = tx.blocking_send(event);
    };
    let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| -> Result<(), Told> {
        loop {
            // Cancelled while listening: nothing more of the take goes to the recogniser.
            if cancelled.load(Ordering::SeqCst) {
                return Ok(());
            }
            // Closed before the read: the samples pushed until it closed are all in the ring then,
            // so an empty read after it is the end. Asked after the read, a chunk pushed in between
            // (the recorder's last callback, then its stop) was left unread (2026-11-23).
            let was_closed = pcm.is_closed();
            let n = pcm.read(&mut buf);
            pending.extend_from_slice(&buf[..n]);
            if pcm.overrun() {
                return Err("live tap overrun: the decoder fell behind the microphone".into());
            }
            let closed = was_closed && n == 0;
            // Everything the session has to say, sent on: after a feed, and while no audio comes,
            // since a remote recogniser's answer arrives whenever it does (docs/dictation.md §11.8).
            let mut drain = |stream: &mut Box<dyn StreamingSession>| -> Result<(), Told> {
                loop {
                    match stream.poll() {
                        StreamEvent::Idle => {
                            report_served(stream.as_ref());
                            if let Some(current) = throttle.due(Instant::now()) {
                                partial(&current);
                            }
                            return Ok(());
                        }
                        // The recogniser's words, which can quote what it heard.
                        StreamEvent::Error(e) => return Err(Told { logged: format!("stream: {}", logged::words(&e)), shown: e }),
                        StreamEvent::Endpoint { text, start_ms, end_ms } => {
                            throttle.reset();
                            let segment = Segment { text: normalized(script, &text), refined: None, start_ms, end_ms };
                            let event = match role {
                                LiveRole::Text => Internal::Segment { session, segment },
                                LiveRole::Shown => Internal::Shown { session, event: ShownEvent::Segment(segment) },
                            };
                            let _ = tx.blocking_send(event);
                        }
                        StreamEvent::Partial { current } => {
                            // The throttle compares the recogniser's text; only what goes out is converted.
                            if throttle.admit(&current, Instant::now()) {
                                partial(&current);
                            }
                        }
                    }
                }
            };
            if pending.len() >= step || (closed && !pending.is_empty()) {
                stream.feed(&pending);
                pending.clear();
                drain(&mut stream)?;
            } else if closed {
                return Ok(());
            } else if n == 0 {
                drain(&mut stream)?;
                // Nothing buffered yet: a short back-off, not a wait for anything in particular.
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }));
    match outcome {
        Ok(Ok(())) => {}
        // The text the stream gave so far came from its model (docs/dictation.md §3.5).
        Ok(Err(reason)) => return degrade(reason, Receipt::of_session(stream.as_ref())),
        Err(_) => return degrade("decoder panicked".into(), Receipt::default()),
    }
    // A cancelled take ends here, without the flush: with the built-in service's preview the
    // flush would upload the rest of a take the person abandoned (docs/dictation.md §11.8). The
    // engine has left the session; nothing is reported.
    if cancelled.load(Ordering::SeqCst) {
        tracing::debug!(session, "live preview: take cancelled; no flush");
        return;
    }
    // The flush consumes the session and may itself send its last requests: its own receipt comes
    // back in `StreamFinal.model`; this one is for a flush that fails (docs/dictation.md §3.5).
    let before = Receipt::of_session(stream.as_ref());
    let result = match std::panic::catch_unwind(AssertUnwindSafe(move || stream.finish())) {
        Ok(r) => r,
        Err(_) => Err(DictationError::Asr("flush: recogniser panicked".to_owned())),
    };
    let result = result.map(|fin| StreamFinal {
        committed: fin.committed.into_iter().map(|s| Segment { text: normalized(script, &s.text), ..s }).collect(),
        tail: normalized(script, &fin.tail),
        model: fin.model,
        provider: fin.provider,
        fallback: fin.fallback,
        glossary_sent: fin.glossary_sent,
        note: fin.note,
    });
    let event = match (role, result) {
        (LiveRole::Text, result) => Internal::StreamFinished { session, result, before },
        (LiveRole::Shown, Ok(fin)) => {
            let text = LiveText { committed: fin.committed, current: fin.tail, ..LiveText::default() }.preview();
            Internal::Shown { session, event: ShownEvent::Finished(text) }
        }
        (LiveRole::Shown, Err(e)) => Internal::Shown { session, event: ShownEvent::Degraded(failed("flush", &e)) },
    };
    let _ = tx.blocking_send(event);
}

/// The text of the take is not known yet: past these steps a preview's flush that comes late says
/// less than what the pill shows.
fn is_recognising(stage: ProcessingStage) -> bool {
    matches!(stage, ProcessingStage::Transcribing | ProcessingStage::Finalizing)
}

/// Why a take fell back to the whole recording after its stream ended without text
/// (docs/dictation.md §12), with what the session knows about it.
fn empty_stream_reason(note: Option<&str>) -> String {
    match note.map(str::trim).filter(|note| !note.is_empty()) {
        Some(note) => format!("{EMPTY_STREAM}（{note}）"),
        None => EMPTY_STREAM.to_owned(),
    }
}

/// Rate limit for partial results: one every [`PARTIAL_THROTTLE`] at most, only when the text
/// changed; the latest one held back goes out when its time comes ([`PartialThrottle::due`]). An
/// endpoint resets it so the next sentence's first word shows at once.
#[derive(Debug, Default)]
struct PartialThrottle {
    last_at: Option<Instant>,
    last: String,
    held: Option<String>,
}

impl PartialThrottle {
    fn is_open(&self, now: Instant) -> bool {
        self.last_at.is_none_or(|t| now.duration_since(t) >= PARTIAL_THROTTLE)
    }

    /// Whether `current` (seen at `now`) should be forwarded.
    fn admit(&mut self, current: &str, now: Instant) -> bool {
        self.held = None;
        if current == self.last {
            return false;
        }
        if !self.is_open(now) {
            self.held = Some(current.to_owned());
            return false;
        }
        self.last.clear();
        self.last.push_str(current);
        self.last_at = Some(now);
        true
    }

    /// The partial held back, once it may go out: nothing newer may follow it for a while, when
    /// the speaker stops.
    fn due(&mut self, now: Instant) -> Option<String> {
        if self.held.is_none() || !self.is_open(now) {
            return None;
        }
        let current = self.held.take()?;
        self.admit(&current, now).then_some(current)
    }

    fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Where the pipeline's raw text comes from.
enum PipelineInput {
    /// The whole take: transcribe it.
    Wav(Vec<u8>),
    /// `streaming_final`: the flushed stream is the text; `asr_ms` is the finalisation time.
    Text { raw_text: String, asr_ms: u64 },
}

/// What was said, as a pipeline starts from it.
struct Heard {
    text: String,
    asr_ms: u64,
    /// Who recognised it; nothing for a text that came with its own receipt.
    by: Receipt,
    note: Option<AsrNote>,
}

impl PipelineInput {
    /// The raw text: the recording recognised (with the glossary as the hint) and brought to the
    /// chosen script first (docs/dictation.md §17). A streaming final text was normalised by the
    /// live worker already, and its model came with it.
    async fn hear(
        self,
        transcriber: &dyn Transcriber,
        language: Option<&str>,
        vocabulary: &Vocabulary,
        script: ChineseScript,
        origin: Option<UsageOrigin>,
    ) -> Result<Heard, DictationError> {
        match self {
            Self::Wav(wav) => {
                let r = steps::recognize(transcriber, &wav, language, vocabulary.glossary(), script, &AsrCall::take(origin)).await?;
                let by = Receipt { model: r.model, provider: r.provider, fallback: r.fallback, glossary_sent: Some(r.glossary_sent) };
                Ok(Heard { text: r.text, asr_ms: r.asr_ms, by, note: r.note })
            }
            Self::Text { raw_text, asr_ms } => Ok(Heard { text: raw_text.trim().to_owned(), asr_ms, by: Receipt::default(), note: None }),
        }
    }
}

struct PipelineJob {
    session: u64,
    input: PipelineInput,
    language: Option<String>,
    transcriber: Arc<dyn Transcriber>,
    refiner: Option<Arc<dyn Refiner>>,
    refine_provider: Option<ProviderId>,
    refine_requested: bool,
    /// The refiner is missing because the built-in clean-up closed during the take ([`Take::refine_closed`]).
    refine_closed: bool,
    /// The clean-up writes the text in the language the user asked for (docs/dictation.md §39.2):
    /// without it there is nothing to insert, what was said never goes out instead.
    translate: bool,
    /// What the refiner is told besides the text (glossary, language, style, context; §18.5).
    hints: RefineHints,
    /// How the text goes out: the injector, the take's gate, the window it must still go to.
    delivery: Delivery,
    vocabulary: Arc<Vocabulary>,
    /// The script the transcript is normalised to before anything else (docs/dictation.md §17).
    script: ChineseScript,
    /// A long take's text (§22): the shared service has a size limit, and past
    /// [`long::PASTE_MAX_CHARS`] every service's result stays on the clipboard.
    long: bool,
    /// A kept recording recognised again (docs/dictation.md §26): the text goes to the clipboard,
    /// never into the application in front.
    copy: bool,
    tx: mpsc::Sender<Internal>,
}

/// Why a take's text was copied instead of pasted when its window was no longer in front
/// (docs/dictation.md §14.3); the history keeps it under the technical details.
pub const WINDOW_CHANGED: &str = "开始听写时的窗口已不在前台，文字只复制到剪贴板";

/// The window a take's text must still go to (docs/dictation.md §14.3): the one in front when the
/// take started. No expectation — the probe named nothing then, or `switched_window = paste_here`
/// — means no check.
#[derive(Clone)]
struct Target {
    expected: Option<ForegroundApp>,
    probe: Option<Arc<dyn ForegroundProbe>>,
}

impl Target {
    /// No check.
    fn none() -> Self {
        Self { expected: None, probe: None }
    }

    /// Whether the window in front now is still the expected one, asked right before the paste.
    /// A probe that names nothing, fails or does not answer within [`ForegroundProbe::deadline`] counts as
    /// another window: the text is copied, never pasted blind.
    fn still_there(&self) -> bool {
        let (Some(expected), Some(probe)) = (&self.expected, &self.probe) else { return true };
        let same = probe_now(probe, probe.deadline()).and_then(ForegroundApp::sanitized).is_some_and(|now| crate::paste::same_target(expected, &now));
        if !same {
            tracing::info!(app = %expected.app_id, "another window is in front now; the text is copied instead of pasted");
        }
        same
    }
}

/// The application in front now, asked on a thread of its own for at most `deadline` — a stuck
/// window system must not hold the paste: `None` when the probe names nothing, fails, panics or
/// does not answer in time.
fn probe_now(probe: &Arc<dyn ForegroundProbe>, deadline: Duration) -> Option<ForegroundApp> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let probe = Arc::clone(probe);
    let spawned = std::thread::Builder::new().name("voltip-target-probe".into()).spawn(move || {
        let _ = tx.send(probe.foreground());
    });
    if let Err(e) = spawned {
        tracing::warn!(error = %e, "could not start the foreground probe before the paste");
        return None;
    }
    match rx.recv_timeout(deadline) {
        Ok(Ok(app)) => app,
        Ok(Err(e)) => {
            tracing::debug!(error = %e, "foreground probe failed before the paste");
            None
        }
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            tracing::info!(deadline_ms = deadline.as_millis(), "foreground probe did not answer before the paste");
            None
        }
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            tracing::warn!("foreground probe panicked before the paste");
            None
        }
    }
}

/// How a take's text goes out (docs/dictation.md §14.3): through one insert session of the
/// injector, behind the take's gate, to the window the take started in; a paste is then checked
/// with the injector's focus reader (§28) when the check is on.
#[derive(Clone)]
struct Delivery {
    injector: Arc<dyn Injector>,
    gate: InsertGate,
    target: Target,
    /// The insert check's reader; `None` when the check is off or the shell has none.
    check: Option<Arc<dyn FocusReader>>,
    /// The foreground probe, to name the window a paste goes to when the take does not wait for
    /// its own (`switched_window = paste_here`, docs/dictation.md §28.2).
    probe: Option<Arc<dyn ForegroundProbe>>,
    /// Where a written paste's control is kept (docs/dictation.md §35.10); `None` when edits are
    /// not followed.
    follow: Option<FollowKeep>,
    /// Whether the key whose press ended the take is still down ([`DictationEngine::set_end_key_down`]);
    /// `None` for a take that only copies.
    end_key: Option<watch::Receiver<bool>>,
}

/// How long a take's text waits for the key whose press ended it. Someone used to holding the key
/// may keep it down while speaking on; a release that never comes must not keep the text.
const END_KEY_WAIT: Duration = Duration::from_secs(10);

/// The key whose press ended the take is up, or was down for all of [`END_KEY_WAIT`].
async fn end_key_up(end_key: Option<&mut watch::Receiver<bool>>) {
    let Some(end_key) = end_key else { return };
    if !*end_key.borrow() {
        return;
    }
    tracing::debug!("the key that ended the take is still down; its text waits");
    if tokio::time::timeout(END_KEY_WAIT, end_key.wait_for(|down| !down)).await.is_err() {
        tracing::warn!("the key that ended the take has not come up; its text goes out now");
    }
}

/// Where a delivery keeps a written paste's control for 自动跟踪输入框里的修改, and under which
/// take and generation of the engine it was started (docs/dictation.md §35.10).
#[derive(Clone)]
struct FollowKeep {
    slot: Arc<FollowSlot>,
    session: u64,
    generation: u64,
}

/// Where a written paste's control is kept for 自动跟踪输入框里的修改 (docs/dictation.md §35.10):
/// one at most, waiting for the runtime ([`DictationEngine::take_follow`]), and the generation the
/// deliveries keep under. A new generation releases what is kept, and a delivery that started
/// under an older one keeps nothing: the switch turned off while a take was recognised.
#[derive(Default)]
pub(crate) struct FollowSlot {
    generation: AtomicU64,
    pending: parking_lot::Mutex<Option<PendingFollow>>,
}

struct PendingFollow {
    session: u64,
    generation: u64,
    follow: Box<dyn FocusFollow>,
}

impl FollowSlot {
    fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// A delivery that started under `generation` may keep its control.
    fn wants(&self, generation: u64) -> bool {
        self.generation() == generation
    }

    /// Keep `pending`, releasing an older one; released at once instead when a new generation
    /// started since its delivery did.
    fn put(&self, pending: PendingFollow) {
        let mut slot = self.pending.lock();
        let released = if self.wants(pending.generation) { slot.replace(pending) } else { Some(pending) };
        drop(slot);
        drop(released);
    }

    fn take(&self) -> Option<PendingFollow> {
        self.pending.lock().take()
    }

    /// A new generation: what is kept is released, and the deliveries under way keep nothing.
    fn renew(&self) {
        let released = {
            let mut slot = self.pending.lock();
            self.generation.fetch_add(1, Ordering::SeqCst);
            slot.take()
        };
        drop(released);
    }
}

/// What became of a take's text on its blocking thread.
enum Insertion {
    /// It went out (pasted, or copied when the window changed), or the delivery failed; `check` is
    /// what the insert check found after a paste (docs/dictation.md §28).
    Done { injection: Result<Injection, DictationError>, check: Option<InsertCheck> },
    /// The take was cancelled before anything went out.
    Cancelled,
}

const EDIT_PASTE_WINDOW: Duration = Duration::from_secs(30);
const EDIT_WAIT_EXPIRED: &str = "语音编辑耗时超过 30 秒，改写结果已复制，请手动粘贴。";
const LONG_SELECTION_COPIED: &str = "原选区超过 2000 字，改写结果已复制，请手动粘贴。";
/// A question the service answered with nothing (docs/dictation.md §39.3).
const ANSWER_EMPTY: &str = "没有得到回答";
/// A rewrite that stopped at the output limit.
const ANSWER_CUT: &str = "refine answer was cut off at the output limit";

impl Delivery {
    /// The text as one piece of a session of its own: the target still in front and the gate
    /// open → pasted; the window changed → copied (`target_changed`); cancelled → nothing, and
    /// the session puts the clipboard back. Blocking.
    fn insert(&self, text: &str, edit_deadline: Option<tokio::time::Instant>) -> Insertion {
        // docs/dictation.md §28.2: the focused field is read before the clipboard is touched, and
        // judged by the application the paste goes to. Without one the check cannot tell a
        // terminal or a remote desktop from an ordinary window, so it reads nothing.
        let watch = self.check.as_ref().map(|reader| {
            let app = self.paste_app();
            let watch = match &app {
                Some(app) => reader.watch(app, &Expected::of(text)),
                None => Err(UnconfirmedWhy::UnknownApp),
            };
            (app, watch)
        });
        let mut session = Arc::clone(&self.injector).begin_insert();
        let copy_only = std::cell::Cell::new(None);
        let may_deliver = || {
            if !self.target.still_there() {
                copy_only.set(Some(InjectNote::new(ClipboardCode::TargetChanged, WINDOW_CHANGED)));
                return false;
            }
            // Time spent waiting for a clipboard or foreground probe counts, too.
            if edit_deadline.is_some_and(|deadline| tokio::time::Instant::now() > deadline) {
                copy_only.set(Some(InjectNote::other(EDIT_WAIT_EXPIRED)));
                return false;
            }
            self.gate.begin_delivery()
        };
        match session.piece(text, &may_deliver) {
            Ok(Inserted::Delivered(injection)) => {
                self.gate.delivered();
                session.finish();
                // Only a paste reached a field: a clipboard fallback has nothing to check.
                let check = watch.filter(|_| injection.via == Via::Paste).map(|(app, watch)| self.settle(app.as_ref(), watch));
                Insertion::Done { injection: Ok(injection), check }
            }
            Ok(Inserted::Cancelled) => match copy_only.take() {
                Some(note) => {
                    session.finish();
                    self.copy(text, Some(note))
                }
                None => {
                    session.abort();
                    Insertion::Cancelled
                }
            },
            Err(e) => {
                self.gate.delivered();
                session.finish();
                Insertion::Done { injection: Err(e), check: None }
            }
        }
    }

    /// This delivery without the insert check.
    fn unchecked(self) -> Self {
        Self { check: None, follow: None, ..self }
    }

    /// The application a paste goes to, by which the check knows a terminal or a remote desktop
    /// (docs/dictation.md §28.2): the take's own when the paste waits for it to be in front
    /// ([`Target::still_there`]), else the one in front right now. `None` when no probe names one
    /// (a pure Wayland session, a probe that does not answer).
    fn paste_app(&self) -> Option<ForegroundApp> {
        if let Some(expected) = &self.target.expected {
            return Some(expected.clone());
        }
        let probe = self.probe.as_ref()?;
        probe_now(probe, probe.deadline()).and_then(ForegroundApp::sanitized)
    }

    /// Settle the check of a paste into `app` that went out (docs/dictation.md §28) and log the
    /// verdict, the time it took and the application — never the text. Blocking, for at most
    /// [`CONFIRM_WITHIN`] after the reads.
    fn settle(&self, app: Option<&ForegroundApp>, watch: Result<Box<dyn FocusWatch>, UnconfirmedWhy>) -> InsertCheck {
        let started = Instant::now();
        let settled = match (watch, &self.follow) {
            // docs/dictation.md §35.10: a written paste's control stays kept for the runtime, unless
            // the engine moved on (configured again, a new take) since this delivery started.
            (Ok(watch), Some(keep)) if keep.slot.wants(keep.generation) => {
                let (settled, follow) = watch.settle_and_keep(CONFIRM_WITHIN);
                if let Some(follow) = follow {
                    keep.slot.put(PendingFollow { session: keep.session, generation: keep.generation, follow });
                }
                settled
            }
            (Ok(watch), _) => watch.settle(CONFIRM_WITHIN),
            (Err(why), _) => Settled::unconfirmed(why),
        };
        let app = app.map_or("-", |a| a.app_id.as_str());
        let after_ms = started.elapsed().as_millis();
        match settled.why {
            Some(why) => tracing::info!("insert check: {} after {after_ms} ms app={app} why={why:?}", settled.check.as_str()),
            None => tracing::info!("insert check: {} after {after_ms} ms app={app}", settled.check.as_str()),
        }
        settled.check
    }

    /// The text on the clipboard only, once the gate lets it out; `note` says why. Blocking.
    fn copy(&self, text: &str, note: Option<InjectNote>) -> Insertion {
        if !self.gate.begin_delivery() {
            return Insertion::Cancelled;
        }
        let out = self.injector.copy(text).map(|()| Injection { via: Via::Clipboard, note });
        self.gate.delivered();
        Insertion::Done { injection: out, check: None }
    }

    /// [`Self::insert`] on a blocking thread, once the key whose press ended the take is up.
    async fn insert_when_key_up(mut self, text: String, edit_deadline: Option<tokio::time::Instant>) -> Insertion {
        end_key_up(self.end_key.as_mut()).await;
        self.on_blocking(move |d| d.insert(&text, edit_deadline)).await
    }

    /// `run` on a blocking thread; a task that failed is a failed delivery.
    async fn on_blocking(self, run: impl FnOnce(&Self) -> Insertion + Send + 'static) -> Insertion {
        match tokio::task::spawn_blocking(move || run(&self)).await {
            Ok(insertion) => insertion,
            Err(e) => Insertion::Done { injection: Err(DictationError::Inject(format!("injector task failed: {e}"))), check: None },
        }
    }
}

/// The dictionary then the rules on a text nothing else will touch (a `live_inject` sentence).
fn process_final_text(vocabulary: &Vocabulary, text: &str) -> (String, VocabularyHits) {
    let corrected = steps::correct(vocabulary, text);
    let ruled = steps::apply_rules(vocabulary, &corrected.text);
    (ruled.text, VocabularyHits { corrections: corrected.hits, rules: ruled.hits })
}

/// (ASR →) dictionary → (refine, its Chinese in the take's script) → rules → inject, off the core
/// task (docs/dictation.md §16.3, §21.7). Every step reports back with the session id.
async fn run_pipeline(job: PipelineJob) {
    let PipelineJob {
        session,
        input,
        language,
        transcriber,
        refiner,
        refine_provider,
        refine_requested,
        refine_closed,
        translate,
        hints,
        delivery,
        vocabulary,
        script,
        long,
        copy,
        tx,
    } = job;
    let heard = match input.hear(transcriber.as_ref(), language.as_deref(), &vocabulary, script, hints.origin.clone()).await {
        Ok(heard) => heard,
        Err(e) => {
            let _ = tx.send(Internal::Finished { session, result: Err(e) }).await;
            return;
        }
    };
    let Heard { text: raw_text, asr_ms, by: recognised_by, note: asr_note } = heard;
    if raw_text.is_empty() {
        let _ = tx.send(Internal::Finished { session, result: Err(DictationError::NoSpeech) }).await;
        return;
    }
    let corrected = steps::correct(&vocabulary, &raw_text);
    let plan = steps::plan_refine_for(refine_provider, refiner.is_some(), refine_requested, long, &corrected.text);
    let cleaned = match (plan, refiner) {
        (steps::RefinePlan::Run, Some(refiner)) => {
            let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Refining, text: Some(corrected.text.clone()) }).await;
            steps::run_refine(refiner.as_ref(), &corrected.text, &hints, script).await
        }
        (steps::RefinePlan::Skip { failure: Some(RefineFailure::Unconfigured) }, _) if refine_closed => steps::CleanUp::closed(&corrected.text),
        (steps::RefinePlan::Skip { failure }, _) => steps::CleanUp::skipped(&corrected.text, failure),
        (steps::RefinePlan::Run, None) => steps::CleanUp::skipped(&corrected.text, None),
    };
    let steps::CleanUp { text, refined, refine_ms, refine_error, refine_failure, refine_model, refine_provider: served, refine_fallback } = cleaned;
    let ruled = steps::apply_rules(&vocabulary, &text);
    let text = ruled.text;
    let hits = VocabularyHits { corrections: corrected.hits, rules: ruled.hits };
    if text.trim().is_empty() {
        // The dictionary / rules emptied the text (a filler-only take): nothing to insert.
        tracing::info!(session, "the vocabulary emptied the text; nothing to insert");
        let _ = tx.send(Internal::Finished { session, result: Err(DictationError::NoSpeech) }).await;
        return;
    }
    let (injection, check) = if translate && !refined {
        // docs/dictation.md §39.2: a text in the wrong language is not what was asked for. It is
        // shown to be pasted or copied by hand; nothing goes out by itself.
        tracing::warn!(session, failure = ?refine_failure, "the translation came to nothing; nothing is inserted");
        (Err(DictationError::Translate(translation_failure(refine_failure, refine_error.as_deref()))), None)
    } else {
        let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Inserting, text: Some(text.clone()) }).await;
        let to_inject = text.clone();
        let too_long_to_paste = long && text.chars().count() > long::PASTE_MAX_CHARS;
        let insertion = if copy {
            // docs/dictation.md §26: the window in front is Voltip's own; the text waits on the
            // clipboard for wherever the user takes it.
            delivery.on_blocking(move |d| d.copy(&to_inject, None)).await
        } else if too_long_to_paste {
            // docs/dictation.md §22: a text this long waits on the clipboard.
            delivery.on_blocking(move |d| d.copy(&to_inject, Some(InjectNote::new(ClipboardCode::TooLong, long::TOO_LONG_TO_PASTE)))).await
        } else {
            delivery.insert_when_key_up(to_inject, None).await
        };
        let Insertion::Done { injection, check } = insertion else {
            // Cancelled before anything went out (docs/dictation.md §14.3): the engine has moved on.
            tracing::debug!(session, "the cancel came before the text went out");
            return;
        };
        (injection, check)
    };
    let outcome = PipelineOutcome {
        raw_text,
        text,
        refined,
        asr_ms,
        asr_model: recognised_by.model,
        asr_note,
        asr_provider: recognised_by.provider,
        asr_fallback: recognised_by.fallback,
        asr_glossary_sent: recognised_by.glossary_sent,
        refine_ms,
        refine_error,
        refine_failure,
        refine_model,
        refine_provider: served.or(refine_provider),
        refine_fallback,
        vocabulary: hits,
        delivered: Delivered::Sent(injection),
        check,
        edit: None,
    };
    let _ = tx.send(Internal::Finished { session, result: Ok(outcome) }).await;
}

/// Why there is no translation to insert (docs/dictation.md §39.2). The clean-up's own sentences
/// say the original was used, which it was not: only a service's words are passed on.
fn translation_failure(failure: Option<RefineFailure>, error: Option<&str>) -> String {
    match failure {
        Some(RefineFailure::Unconfigured | RefineFailure::Closed) => TRANSLATE_NEEDS_AI.to_owned(),
        Some(RefineFailure::TooLong) => TRANSLATION_TOO_LONG.to_owned(),
        Some(failure) if failure.has_service_words() => match error {
            // The error names its stage already; the failure is the translation's.
            Some(words) => words.strip_prefix("refine: ").unwrap_or(words).to_owned(),
            None => TRANSLATION_EMPTY.to_owned(),
        },
        _ => TRANSLATION_EMPTY.to_owned(),
    }
}

struct EditJob {
    session: u64,
    /// The spoken instruction.
    wav: Vec<u8>,
    /// The text to rewrite, as copied.
    selection: String,
    /// A large selection or a long wait makes automatic replacement unsafe.
    long_selection: bool,
    stopped: tokio::time::Instant,
    language: Option<String>,
    transcriber: Arc<dyn Transcriber>,
    refiner: Arc<dyn Refiner>,
    refine_provider: Option<ProviderId>,
    /// The take's hints (glossary, the app in front as the privacy switches allow; no scene).
    hints: RefineHints,
    /// The rewrite's way out; a paste checks its target (docs/dictation.md §14.3).
    delivery: Delivery,
    vocabulary: Arc<Vocabulary>,
    script: ChineseScript,
    tx: mpsc::Sender<Internal>,
}

/// The voice edit pipeline (docs/dictation.md §19), off the core task: recognise the instruction
/// (glossary as the hint), bring it to the configured script (§17), correct it with the dictionary
/// (§16) — then `Refiner::edit(selection, instruction, hints)` and paste the answer over the
/// selection. The replacement rules do not run: they are for dictated text, not for the LLM's
/// rewrite. Any failure before the paste leaves the selection untouched.
async fn run_edit(job: EditJob) {
    let EditJob { session, wav, selection, long_selection, stopped, language, transcriber, refiner, refine_provider, hints, delivery, vocabulary, script, tx } =
        job;
    let finish = |result: Result<PipelineOutcome, DictationError>| {
        let tx = tx.clone();
        async move {
            let _ = tx.send(Internal::Finished { session, result }).await;
        }
    };
    let input = PipelineInput::Wav(wav);
    let heard = match input.hear(transcriber.as_ref(), language.as_deref(), &vocabulary, script, hints.origin.clone()).await {
        Ok(heard) => heard,
        Err(e) => return finish(Err(e)).await,
    };
    let corrected = steps::correct(&vocabulary, &heard.text);
    let instruction = corrected.text.trim().to_owned();
    if instruction.is_empty() {
        return finish(Err(DictationError::NoSpeech)).await;
    }
    let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Refining, text: Some(instruction.clone()) }).await;
    let out = match refiner.edit(&selection, &instruction, &hints).await {
        Ok(out) => out,
        Err(e) => {
            tracing::warn!(session, failure = ?RefineFailure::of(&e), "the edit failed; the selection is left as it was");
            // docs/dictation.md §3.19: as the next one is refused, before it is recorded.
            return finish(Err(if e.is_closed() { DictationError::EditUnavailable(EDIT_NEEDS_REFINE.to_owned()) } else { e })).await;
        }
    };
    if out.text.trim().is_empty() {
        return finish(Err(DictationError::Refine("改写结果为空，选中文本未改动".to_owned()))).await;
    }
    let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Inserting, text: Some(out.text.clone()) }).await;
    let rewrite = Rewrite { text: out.text.clone(), selection: selection.clone(), long_selection, stopped };
    let Insertion::Done { injection, check } = rewrite.deliver(delivery).await else {
        tracing::debug!(session, "the cancel came before the rewrite went out");
        return;
    };
    let edit = Some(Box::new(EditRecord { instruction, selection }));
    // The dictionary corrected the instruction; the rules never run on an edit.
    let vocabulary = VocabularyHits { corrections: corrected.hits, rules: Vec::new() };
    let raw_text = heard.text.clone();
    finish(Ok(answered(heard, raw_text, out, refine_provider, vocabulary, Delivered::Sent(injection), check, edit))).await;
}

/// A rewrite on its way over the selection it was made from (docs/dictation.md §19, §39.3).
struct Rewrite {
    text: String,
    selection: String,
    /// A large selection makes automatic replacement unsafe.
    long_selection: bool,
    /// When the recording ended: so does a long wait.
    stopped: tokio::time::Instant,
}

impl Rewrite {
    /// Paste the rewrite over the selection, or copy it where that is not safe any more. The window
    /// check cannot verify that the original selection is still highlighted; never simulate a second
    /// copy to find out. The same cancellation gate holds for what is pasted by hand.
    async fn deliver(self, delivery: Delivery) -> Insertion {
        let Self { text, selection, long_selection, stopped } = self;
        let deadline = stopped + EDIT_PASTE_WINDOW;
        let copy_reason = if long_selection {
            Some(LONG_SELECTION_COPIED)
        } else if tokio::time::Instant::now() > deadline {
            Some(EDIT_WAIT_EXPIRED)
        } else {
            None
        };
        if let Some(reason) = copy_reason {
            return delivery.on_blocking(move |d| d.copy(&text, Some(InjectNote::other(reason)))).await;
        }
        // docs/dictation.md §28: a rewrite equal to the selection leaves the field as it was either way.
        let delivery = if Expected::of(&text).whole() == Expected::of(&selection).whole() { delivery.unchecked() } else { delivery };
        delivery.insert_when_key_up(text, Some(deadline)).await
    }
}

/// The outcome of a request whose answer is the take's text: a voice edit's rewrite or the answer
/// to a question.
#[allow(clippy::too_many_arguments)]
fn answered(
    heard: Heard,
    raw_text: String,
    answer: Refined,
    provider: Option<ProviderId>,
    vocabulary: VocabularyHits,
    delivered: Delivered,
    check: Option<InsertCheck>,
    edit: Option<Box<EditRecord>>,
) -> PipelineOutcome {
    PipelineOutcome {
        raw_text,
        text: answer.text,
        refined: true,
        asr_ms: heard.asr_ms,
        asr_model: heard.by.model,
        asr_note: heard.note,
        asr_provider: heard.by.provider,
        asr_fallback: heard.by.fallback,
        asr_glossary_sent: heard.by.glossary_sent,
        refine_ms: Some(answer.latency_ms),
        refine_error: None,
        refine_failure: None,
        refine_model: Some(answer.model),
        refine_provider: answer.provider.or(provider),
        refine_fallback: answer.fallback,
        vocabulary,
        delivered,
        check,
        edit,
    }
}

struct AskJob {
    session: u64,
    /// The spoken question.
    input: PipelineInput,
    /// The text it may be about, as copied.
    selection: Option<String>,
    long_selection: bool,
    stopped: tokio::time::Instant,
    language: Option<String>,
    transcriber: Arc<dyn Transcriber>,
    refiner: Arc<dyn Refiner>,
    refine_provider: Option<ProviderId>,
    /// Of the take's hints only the app in front goes out, as the privacy switches allow.
    hints: RefineHints,
    /// The way out of an answer that replaces the selection.
    delivery: Delivery,
    vocabulary: Arc<Vocabulary>,
    script: ChineseScript,
    tx: mpsc::Sender<Internal>,
}

/// The question's pipeline (docs/dictation.md §39.3), off the core task: recognise it (glossary as
/// the hint), bring it to the configured script (§17), correct it with the dictionary (§16), then
/// ask. An answer that replaces the selection goes the way of a voice edit's rewrite, unless the words
/// asked something rather than for a change ([`super::asking`]); every other answer is shown, with
/// nothing typed and the clipboard untouched. The replacement rules do not run: they are for dictated
/// text. A failure leaves the selection as it was.
async fn run_ask(job: AskJob) {
    let AskJob {
        session,
        input,
        selection,
        long_selection,
        stopped,
        language,
        transcriber,
        refiner,
        refine_provider,
        mut hints,
        delivery,
        vocabulary,
        script,
        tx,
    } = job;
    let finish = |result: Result<PipelineOutcome, DictationError>| {
        let tx = tx.clone();
        async move {
            let _ = tx.send(Internal::Finished { session, result }).await;
        }
    };
    let heard = match input.hear(transcriber.as_ref(), language.as_deref(), &vocabulary, script, hints.origin.clone()).await {
        Ok(heard) => heard,
        Err(e) => return finish(Err(e)).await,
    };
    let corrected = steps::correct(&vocabulary, &heard.text);
    let question = corrected.text.trim().to_owned();
    if question.is_empty() {
        return finish(Err(DictationError::NoSpeech)).await;
    }
    let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Refining, text: Some(question.clone()) }).await;
    // The model hears of it, so that the question gets an answer and no rewrite.
    hints.reads_as_question = selection.is_some() && super::asking::leaves_the_selection(&question);
    let Asked { route, truncated, answer } = match refiner.ask(&question, selection.as_deref(), &hints).await {
        Ok(asked) => asked,
        Err(e) => {
            tracing::warn!(session, failure = ?RefineFailure::of(&e), "the question got no answer; nothing changed");
            return finish(Err(if e.is_closed() { DictationError::AskUnavailable(ASK_NEEDS_AI.to_owned()) } else { e })).await;
        }
    };
    if answer.text.trim().is_empty() {
        return finish(Err(DictationError::Refine(ANSWER_EMPTY.to_owned()))).await;
    }
    let vocabulary = VocabularyHits { corrections: corrected.hits, rules: Vec::new() };
    let (delivered, check, edit) = match (route, selection) {
        (AskRoute::Replace, Some(_)) if truncated => {
            // The adapter refuses these itself; half a rewrite never replaces a whole selection.
            return finish(Err(DictationError::RefineTruncated { detail: ANSWER_CUT.to_owned() })).await;
        }
        (AskRoute::Replace, Some(_)) if hints.reads_as_question => {
            tracing::info!(session, "a rewrite of the selection waits for the user: the words did not ask for a change");
            (Delivered::Shown { question: question.clone(), truncated, replacement: true, language: None }, None, None)
        }
        (AskRoute::Replace, Some(selection)) => {
            let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Inserting, text: Some(answer.text.clone()) }).await;
            let rewrite = Rewrite { text: answer.text.clone(), selection: selection.clone(), long_selection, stopped };
            let Insertion::Done { injection, check } = rewrite.deliver(delivery).await else {
                tracing::debug!(session, "the cancel came before the answer went out");
                return;
            };
            // The text that was replaced stays with the entry, as a voice edit's does.
            (Delivered::Sent(injection), check, Some(Box::new(EditRecord { instruction: question.clone(), selection })))
        }
        _ => (Delivered::Shown { question: question.clone(), truncated, replacement: false, language: None }, None, None),
    };
    finish(Ok(answered(heard, question, answer, refine_provider, vocabulary, delivered, check, edit))).await;
}

/// A selection's translation as it was shown (docs/dictation.md §39.11).
struct ShownTranslation {
    /// The text it was made from, as it was copied.
    source: String,
    text: String,
}

struct TranslationJob {
    session: u64,
    /// The selected text, as copied.
    selection: String,
    into: TranslateInto,
    refiner: Arc<dyn Refiner>,
    refine_provider: Option<ProviderId>,
    /// Of the take's hints only the app in front goes out, as the privacy switches allow.
    hints: RefineHints,
    script: ChineseScript,
    tx: mpsc::Sender<Internal>,
}

/// The translation of a selection (docs/dictation.md §39.11), off the core task: one request, its
/// Chinese in the configured script (§17). It is shown, with nothing typed and the clipboard
/// untouched; one that was cut off is shown as far as it goes and never replaces the whole text.
async fn run_translation(job: TranslationJob) {
    let TranslationJob { session, selection, into, refiner, refine_provider, mut hints, script, tx } = job;
    let result = match refiner.translate(&selection, &into, &hints).await {
        Ok(Translated { answer, .. }) if answer.text.trim().is_empty() => Err(DictationError::Translate(SELECTION_TRANSLATION_EMPTY.to_owned())),
        Ok(Translated { language, truncated, answer }) => {
            let language = crate::translation::written_in(&into, language, &answer.text);
            hints.output_language = Some(language.clone());
            let text = steps::refined_in_script(script, &hints, &answer.text);
            let delivered = Delivered::Shown { question: selection.clone(), truncated, replacement: !truncated, language: Some(language) };
            Ok(PipelineOutcome {
                refine_ms: Some(answer.latency_ms),
                refine_model: Some(answer.model),
                refine_provider: answer.provider.or(refine_provider),
                refine_fallback: answer.fallback,
                ..PipelineOutcome::unspoken(selection, text, delivered)
            })
        }
        Err(e) => {
            tracing::warn!(session, failure = ?RefineFailure::of(&e), "the selection was not translated; nothing changed");
            // docs/dictation.md §3.19: as the next one is refused.
            Err(if e.is_closed() {
                DictationError::TranslateUnavailable(TRANSLATE_NEEDS_AI.to_owned())
            } else {
                DictationError::Translate(translation_failure(Some(RefineFailure::of(&e)), Some(&e.to_string())))
            })
        }
    };
    let _ = tx.send(Internal::Finished { session, result }).await;
}

struct HomeJob {
    session: u64,
    /// The spoken command.
    wav: Vec<u8>,
    language: Option<String>,
    transcriber: Arc<dyn Transcriber>,
    /// The take's vocabulary: the home term pack in front of the dictionary's terms (§36).
    vocabulary: Arc<Vocabulary>,
    script: ChineseScript,
    /// Where the take came from, for the usage record (docs/dictation.md §27).
    origin: UsageOrigin,
    /// Where the command goes.
    link: HomeLink,
    /// The conversation it carries on, if any.
    conversation_id: Option<String>,
    /// The take's gate: a cancel that came before the command went out keeps it in.
    gate: InsertGate,
    tx: mpsc::Sender<Internal>,
}

/// The home take's pipeline (docs/dictation.md §36), off the core task: recognise the command
/// (the glossary, the home term pack first, as the hint), bring it to the configured script (§17),
/// correct it with the dictionary (§16) — then hand it to Home Assistant for at most
/// [`HOME_DEADLINE`], whatever the port does inside. The gate opens only when the port asks right
/// before the command goes out, once it has connected and signed in (§36.2): a cancel until then
/// keeps the command in. No clean-up, no replacement rules, nothing typed or copied. Every answer
/// Home Assistant gives is the result.
async fn run_home(job: HomeJob) {
    let HomeJob { session, wav, language, transcriber, vocabulary, script, origin, link, conversation_id, gate, tx } = job;
    let finish = |result: Result<Box<HomeTakeOutcome>, DictationError>| {
        let tx = tx.clone();
        async move {
            let _ = tx.send(Internal::HomeAnswered { session, result }).await;
        }
    };
    let call = AsrCall::take(Some(origin));
    let recognised = match steps::recognize(transcriber.as_ref(), &wav, language.as_deref(), vocabulary.glossary(), script, &call).await {
        Ok(recognised) => recognised,
        Err(e) => return finish(Err(e)).await,
    };
    let command = steps::correct(&vocabulary, &recognised.text).text.trim().to_owned();
    if command.is_empty() {
        return finish(Err(DictationError::NoSpeech)).await;
    }
    let _ = tx.send(Internal::Stage { session, stage: ProcessingStage::Commanding, text: Some(command.clone()) }).await;
    let request = HomeRequest { text: command.clone(), conversation_id, pipeline: link.connection.pipeline.clone() };
    // The port asks right before the command goes out: a cancel while it connects and signs in
    // still keeps the command in.
    let may_send = || gate.begin_delivery();
    let answered = match tokio::time::timeout(HOME_DEADLINE, link.port.run_intent(&link.connection, &request, &may_send)).await {
        Ok(answered) => answered,
        Err(_) => {
            tracing::warn!(session, deadline_s = HOME_DEADLINE.as_secs(), "Home Assistant's client ran past the home take's deadline");
            Err(HomeError::new(HomeFailure::Timeout))
        }
    };
    gate.delivered();
    let outcome = match answered {
        Ok(HomeRun::Answered(outcome)) => outcome,
        Ok(HomeRun::Cancelled) => {
            tracing::debug!(session, "the cancel came before the command went out");
            return;
        }
        Err(e) => return finish(Err(DictationError::Home(e))).await,
    };
    let outcome =
        Box::new(HomeTakeOutcome { raw_text: recognised.text, text: command, asr_ms: recognised.asr_ms, glossary_sent: recognised.glossary_sent, outcome });
    finish(Ok(outcome)).await;
}

#[cfg(test)]
mod tests {
    use super::super::ports::{MAX_RECORDING, MAX_RECORDING_STREAMING, PROBE_DEADLINE};
    use super::*;
    use crate::dictation::ClipboardCode;
    use crate::dictation::fakes::{
        FAKE_LATENCY_MS, FAKE_LIVE_WORDS, FAKE_MEDICAL_MODEL_ID, FAKE_REFINE_MODEL, FAKE_STREAMING_MODEL_ID, FAKE_TRANSCRIPT, FakeAudio, FakeInjector,
        FakeModels, FakeProbe, FakeRefiner, FakeStreaming, FakeTranscriber, ports_with,
    };
    use crate::engines::{BuiltIn, EngineSettings, ProviderId, ProviderSettings, ServiceKind, UserSecrets};
    use crate::history::EditRecord;
    use crate::settings::RecordingSource;
    use std::sync::atomic::{AtomicUsize, Ordering};

    mod modes;

    struct Rig {
        engine: DictationEngine,
        rx: mpsc::Receiver<Internal>,
        audio: Arc<FakeAudio>,
        transcriber: Arc<FakeTranscriber>,
        refiner: Option<Arc<FakeRefiner>>,
        injector: Arc<FakeInjector>,
        levels: broadcast::Receiver<LevelFrame>,
    }

    /// A build with the built-in recognition service (its model is what history records); the
    /// fakes stand in for the clients, so no request is ever made.
    const TEST_BUILT_IN: BuiltIn = BuiltIn { asr_url: Some("https://asr.test"), ..BuiltIn::EMPTY };

    fn resolved(refine_enabled: bool, language: Option<&str>) -> ResolvedEngines {
        let settings = EngineSettings { refine_enabled, language: language.map(str::to_owned), ..EngineSettings::default() };
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    /// A configuration whose library has the streaming model installed: live preview is ready
    /// (unless `live_preview` is false, which switches off both of its switches).
    fn resolved_live(live_preview: bool) -> ResolvedEngines {
        let settings = EngineSettings { refine_enabled: false, provider_preview: live_preview, local_preview: live_preview, ..EngineSettings::default() };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &TEST_BUILT_IN, &library)
    }

    fn rig(audio: FakeAudio, transcriber: FakeTranscriber, refiner: Option<FakeRefiner>, injector: FakeInjector, refine_enabled: bool) -> Rig {
        let audio = Arc::new(audio);
        let transcriber = Arc::new(transcriber);
        let refiner = refiner.map(Arc::new);
        let injector = Arc::new(injector);
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) =
            DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), refiner.clone(), injector.clone()), &resolved(refine_enabled, None), levels_tx);
        Rig { engine, rx, audio, transcriber, refiner, injector, levels }
    }

    /// A rig with a streaming recogniser plugged in and live preview configured on (or off).
    fn rig_live(audio: FakeAudio, streaming: Arc<FakeStreaming>, live_preview: bool) -> Rig {
        rig_live_with(audio, FakeTranscriber::ok(FAKE_TRANSCRIPT), streaming, live_preview)
    }

    fn rig_live_with(audio: FakeAudio, transcriber: FakeTranscriber, streaming: Arc<FakeStreaming>, live_preview: bool) -> Rig {
        let audio = Arc::new(audio);
        let transcriber = Arc::new(transcriber);
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(streaming), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &resolved_live(live_preview), levels_tx);
        Rig { engine, rx, audio, transcriber, refiner: None, injector, levels }
    }

    fn happy() -> Rig {
        rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("你好，世界。")), FakeInjector::paste(), true)
    }

    fn phase(effects: &[Effect]) -> &DictationPhase {
        match phase_opt(effects) {
            Some(p) => p,
            None => panic!("no status effect in {effects:?}"),
        }
    }

    fn phase_opt(effects: &[Effect]) -> Option<&DictationPhase> {
        effects.iter().rev().find_map(|e| if let Effect::Status(s) = e { Some(&s.phase) } else { None })
    }

    fn record(effects: &[Effect]) -> Option<&HistoryEntry> {
        effects.iter().find_map(|e| if let Effect::Record(r) = e { Some(r.as_ref()) } else { None })
    }

    /// Poll `cond` for up to two real seconds, yielding to the runtime in between.
    async fn wait_until(cond: impl Fn() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !cond() && std::time::Instant::now() < deadline {
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    impl Rig {
        /// Fold the next internal notification.
        async fn next(&mut self) -> Vec<Effect> {
            let ev = tokio::time::timeout(Duration::from_secs(30), self.rx.recv()).await.expect("internal event within 30 s (virtual)").expect("engine alive");
            self.engine.on_internal(ev)
        }

        /// `start()` and fold the two open notifications — `CaptureReady` (the fake device delivers
        /// at once: `Listening.ready` flips) then `CaptureStarted` (silent): the microphone is open
        /// afterwards.
        async fn start_open(&mut self) -> Vec<Effect> {
            let fx = self.engine.start().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, live: None, .. }), "{fx:?}");
            let ready = self.next().await;
            assert!(matches!(phase(&ready), DictationPhase::Listening { ready: true, .. }), "the device's first samples mark it ready: {ready:?}");
            assert!(self.next().await.is_empty(), "a successful open reports no new status");
            fx
        }

        /// Fold notifications until `pred` holds for a reported phase (or a terminal phase arrives);
        /// returns every phase seen, in order.
        async fn phases_until(&mut self, mut pred: impl FnMut(&DictationPhase) -> bool) -> Vec<DictationPhase> {
            let mut seen = Vec::new();
            loop {
                let fx = self.next().await;
                for e in fx {
                    if let Effect::Status(st) = e {
                        let done = pred(&st.phase) || st.phase.is_terminal();
                        seen.push(st.phase.clone());
                        if done {
                            return seen;
                        }
                    }
                }
            }
        }

        /// Fold notifications until a terminal phase (or Idle) is reached; returns every effect.
        async fn run_to_terminal(&mut self) -> Vec<Effect> {
            let mut all = Vec::new();
            loop {
                let fx = self.next().await;
                let done = matches!(phase_opt(&fx), Some(p) if p.is_terminal() || *p == DictationPhase::Idle);
                all.extend(fx);
                if done {
                    return all;
                }
            }
        }

        async fn settle(&mut self) {
            for _ in 0..8 {
                tokio::task::yield_now().await;
            }
        }

        fn nothing_pending(&mut self) -> bool {
            matches!(self.rx.try_recv(), Err(mpsc::error::TryRecvError::Empty))
        }

        /// Background device releases run on the blocking pool (real threads): wait for them.
        async fn wait_stops(&self, n: usize) {
            wait_until(|| self.audio.stops() == n).await;
            assert_eq!(self.audio.stops(), n);
        }

        /// Drain and drop whatever is queued (device releases from discarded captures).
        async fn drain(&mut self) {
            self.settle().await;
            while let Ok(ev) = self.rx.try_recv() {
                self.engine.on_internal(ev);
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn stage_change_restarts_the_stage_clock() {
        // User feedback 2026-09-29: the pill's timer stood at 0.0 s while transcribing and
        // polishing. The first step starts with the run; every new step restarts the step clock.
        let mut r = happy();
        r.engine.start().unwrap();
        r.next().await;
        let fx = r.engine.stop().unwrap();
        let DictationPhase::Processing { started_at, stage_started_at, .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert_eq!(stage_started_at, started_at, "the first step starts with the run");
        // Let the first step have begun a second ago, then move on.
        if let DictationPhase::Processing { started_at, stage_started_at, .. } = &mut r.engine.status.phase {
            *started_at -= 1000;
            *stage_started_at -= 1000;
        }
        let fx = r.engine.stage(ProcessingStage::Refining, None);
        let DictationPhase::Processing { stage, started_at: run, stage_started_at: step, .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert_eq!(stage, ProcessingStage::Refining);
        assert_eq!(run, started_at - 1000, "the run keeps its start");
        assert!(step >= started_at, "the new step's clock restarted: {step} < {started_at}");
        assert!(r.engine.stage(ProcessingStage::Refining, None).is_empty(), "the same step changes nothing");
    }

    #[tokio::test(start_paused = true)]
    async fn happy_path_records_refined_text_and_dwells_then_idles() {
        let mut r = happy();
        assert_eq!(r.engine.status(), &DictationStatus::default());
        assert!(format!("{:?}", r.engine).contains("mic: \"closed\""));
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { started_at, ready: false, live: None, .. } if *started_at > 0));
        assert_eq!(r.engine.status().session, 1);
        assert!(format!("{:?}", r.engine).contains("opening"));
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: true, live: None, .. }), "ready: {fx:?}");
        assert!(r.next().await.is_empty(), "device opened; still Listening");
        assert!(format!("{:?}", r.engine).contains("mic: \"open\""));
        assert!(format!("{:?}", r.engine).contains("live: false"));
        assert_eq!(r.audio.starts(), 1);
        let mut frames = 0;
        while r.levels.try_recv().is_ok() {
            frames += 1;
        }
        assert_eq!(frames, 3, "level frames reach the broadcast");

        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, preview: None, .. }));
        assert!(format!("{:?}", r.engine).contains("stopping"));
        assert!(r.next().await.is_empty(), "the recording came back and the pipeline started");
        assert_eq!(r.audio.stops(), 1);
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Refining, .. }));
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Inserting, .. }));
        let fx = r.next().await;
        match phase(&fx) {
            DictationPhase::Done {
                text,
                raw_text,
                chars,
                via,
                refined,
                duration_ms,
                asr_ms,
                refine_ms,
                refine_error,
                refine_failure,
                mode,
                segments,
                live_error,
                clipboard_code,
                check: None,
                timing: Some(_),
                rest: None,
                closes,
            } => {
                assert_eq!(text, "你好，世界。");
                assert!(*closes, "the pill closes at once after a paste by default");
                assert_eq!(*clipboard_code, None, "a paste names no clipboard reason");
                assert_eq!(*refine_failure, None, "a clean-up that ran names no failure");
                assert_eq!(raw_text, FAKE_TRANSCRIPT);
                assert_eq!(*chars, 6);
                assert_eq!(*via, Via::Paste);
                assert!(*refined);
                assert_eq!(*duration_ms, 1500);
                assert_eq!(*asr_ms, FAKE_LATENCY_MS);
                assert_eq!(*refine_ms, Some(FAKE_LATENCY_MS));
                assert!(refine_error.is_none());
                assert_eq!(*mode, OutputMode::WholeTake);
                assert!(segments.is_none() && live_error.is_none(), "a whole take carries no stream data");
            }
            other => panic!("{other:?}"),
        }
        let entry = record(&fx).expect("Done appends to history");
        assert_eq!(entry.mode, OutputMode::WholeTake);
        assert!(entry.segments.is_none() && entry.live_error.is_none());
        assert_eq!(entry.text, "你好，世界。");
        assert_eq!(entry.raw_text, FAKE_TRANSCRIPT);
        assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Paste, check: None });
        assert_eq!(entry.refine_model.as_deref(), Some(FAKE_REFINE_MODEL));
        assert_eq!(entry.asr_model, crate::engines::DEFAULT_ASR_MODEL);
        // docs/dictation.md §3.14: no chain, the selected provider's model.
        assert_eq!((entry.asr_provider, entry.asr_fallback, entry.refine_fallback), (Some(ProviderId::Builtin), None, None));
        assert!(!entry.starred && entry.refined && entry.at_ms > 0);
        assert_eq!(r.injector.injected(), vec!["你好，世界。".to_owned()]);
        assert_eq!(r.transcriber.languages(), vec![None]);

        // Dwell: the pill closes at once, the phase stays 1.5 s, Idle right after.
        tokio::time::advance(CLOSED_DONE_DWELL - Duration::from_millis(1)).await;
        r.settle().await;
        assert!(r.nothing_pending());
        tokio::time::advance(Duration::from_millis(1)).await;
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Idle);
        assert_eq!(r.engine.status().session, 1, "session is only bumped by start");
    }

    /// docs/dictation.md §2: the terminal phase on screen leaves exactly `dwell` after it was
    /// shown. The clock moves by hand only: `next()` would let the paused clock jump to whatever
    /// timer comes next, and a pill that stayed the usual 2.5 s would pass for one that left at
    /// 500 ms.
    async fn leaves_after(r: &mut Rig, dwell: Duration, what: &str) {
        tokio::time::advance(dwell - Duration::from_millis(1)).await;
        r.settle().await;
        assert!(r.nothing_pending(), "{what}: still on screen 1 ms before {dwell:?}");
        tokio::time::advance(Duration::from_millis(1)).await;
        r.settle().await;
        let ev = r.rx.try_recv().unwrap_or_else(|e| panic!("{what}: nothing at {dwell:?} ({e:?})"));
        assert_eq!(phase(&r.engine.on_internal(ev)), &DictationPhase::Idle, "{what}");
    }

    /// Whether the terminal phase in `effects` is a `Done` the pill closes at once.
    fn closes(effects: &[Effect]) -> bool {
        matches!(phase(effects), DictationPhase::Done { closes: true, .. })
    }

    /// docs/dictation.md §2: 写入后保留提示, configured after the engine was built, is how long a
    /// paste stays; a cancel keeps the usual dwell.
    #[tokio::test(start_paused = true)]
    async fn a_paste_leaves_after_the_chosen_dwell_and_a_cancel_after_the_usual_one() {
        let mut r = happy();
        let custom = EngineSettings { refine_enabled: true, done_dwell_ms: 500, ..EngineSettings::default() };
        r.engine.configure(&ResolvedEngines::resolve(&custom, &UserSecrets::default(), &TEST_BUILT_IN));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { check: None, clipboard_code: None, closes: false, .. }), "{fx:?}");
        leaves_after(&mut r, Duration::from_millis(500), "a paste").await;

        r.start_open().await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        leaves_after(&mut r, DWELL, "a cancel").await;
        r.wait_stops(2).await;
    }

    /// docs/dictation.md §2, §3.6: a paste that also says why it was not polished carries the
    /// reason on its `Done` and in the history, and stays as long as the user chose: it closes at
    /// once with the switch off, and a saved time out of the range (10 s) is held to 2 s.
    #[tokio::test(start_paused = true)]
    async fn regression_a_paste_that_says_why_it_was_not_polished_stays_the_chosen_time() {
        for (chosen, stays, closed) in [
            (0, CLOSED_DONE_DWELL, true),
            (500, Duration::from_millis(500), false),
            (2_000, Duration::from_secs(2), false),
            (10_000, Duration::from_secs(2), false),
        ] {
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), Some(FakeRefiner::quota()), FakeInjector::paste(), true);
            let custom = EngineSettings { refine_enabled: true, done_dwell_ms: chosen, ..EngineSettings::default() };
            r.engine.configure(&ResolvedEngines::resolve(&custom, &UserSecrets::default(), &TEST_BUILT_IN));
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { refine_failure: Some(RefineFailure::Quota), refine_error: Some(_), .. }), "{chosen}: {fx:?}");
            assert_eq!(closes(&fx), closed, "{chosen}: {fx:?}");
            let entry = record(&fx).expect("the take is in the history");
            assert_eq!((entry.refine_failure, entry.refine_error.is_some()), (Some(RefineFailure::Quota), true), "{chosen}: the history says why");
            leaves_after(&mut r, stays, &format!("not polished, {chosen} ms chosen")).await;
        }
    }

    /// docs/dictation.md §3.19: with no AI service set up every take of a run says so on its `Done`
    /// (the pill says it once, the history every time), and each leaves like a plain paste: the
    /// first as well, with the pill closing at once.
    #[tokio::test(start_paused = true)]
    async fn without_an_ai_service_every_take_leaves_like_a_paste() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), None, FakeInjector::paste(), true);
        for take in 1..=3 {
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { refine_failure: Some(RefineFailure::Unconfigured), .. }), "{take}: {fx:?}");
            assert_eq!(record(&fx).and_then(|e| e.refine_failure), Some(RefineFailure::Unconfigured), "{take}: the history says why");
            assert!(closes(&fx), "{take}: {fx:?}");
            leaves_after(&mut r, CLOSED_DONE_DWELL, &format!("no AI service, take {take}")).await;
        }
        r.wait_stops(3).await;
    }

    /// docs/dictation.md §2, §3.6: a take that went in without its polish leaves like any paste:
    /// at once with 写入后保留提示 off, after the chosen time with it on. The reason stays on the
    /// take for the main window and the history. Evidence: a pasted take on Windows logged
    /// `take timing … outcome="delivered" via="paste" … refined=false unpolished="rate_limited"`
    /// (the built-in polish service had answered rate_limited) with the switch off, and its phase
    /// went from done at 23:40:47.497 to idle at 23:40:50.005: the pill stayed 2.5 s.
    #[tokio::test(start_paused = true)]
    async fn regression_an_inserted_take_that_was_not_polished_leaves_like_any_paste() {
        for failure in [RefineFailure::RateLimited, RefineFailure::Quota, RefineFailure::Unconfigured] {
            for (chosen, stays, closed) in [(0, CLOSED_DONE_DWELL, true), (500, Duration::from_millis(500), false), (2_000, Duration::from_secs(2), false)] {
                let refiner = match failure {
                    RefineFailure::RateLimited => Some(FakeRefiner::rate_limited()),
                    RefineFailure::Quota => Some(FakeRefiner::quota()),
                    // No AI service is available.
                    _ => None,
                };
                let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), refiner, FakeInjector::paste(), true);
                let custom = EngineSettings { refine_enabled: true, done_dwell_ms: chosen, ..EngineSettings::default() };
                r.engine.configure(&ResolvedEngines::resolve(&custom, &UserSecrets::default(), &TEST_BUILT_IN));
                r.start_open().await;
                r.engine.stop().unwrap();
                let fx = r.run_to_terminal().await;
                let what = format!("{failure:?}, {chosen} ms chosen");
                assert!(
                    matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, refined: false, refine_failure: Some(f), check: None, clipboard_code: None, .. } if *f == failure),
                    "{what}: {fx:?}"
                );
                assert_eq!(closes(&fx), closed, "{what}: {fx:?}");
                assert_eq!(record(&fx).and_then(|e| e.refine_failure), Some(failure), "{what}: the history says why");
                leaves_after(&mut r, stays, &what).await;
                r.wait_stops(1).await;
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn silence_short_and_empty_transcripts_fail_without_uploading() {
        for audio in [FakeAudio::silence(), FakeAudio::short()] {
            let mut r = rig(audio, FakeTranscriber::ok("x"), None, FakeInjector::paste(), false);
            r.start_open().await;
            let fx = r.engine.stop().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Processing { .. }));
            let fx = r.run_to_terminal().await;
            assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None });
            assert!(record(&fx).is_none());
            assert_eq!(r.transcriber.calls(), 0, "silence is not uploaded");
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        }
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("   "), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None });
        assert_eq!(r.transcriber.calls(), 1);
        assert!(r.injector.injected().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn asr_failure_is_failed_without_text_or_history() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::err("401 unauthorized"), Some(FakeRefiner::ok("never")), FakeInjector::paste(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Asr, message: "asr: 401 unauthorized".into(), text: None });
        assert!(record(&fx).is_none());
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 0);
        assert!(r.injector.injected().is_empty());
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
    }

    /// docs/dictation.md §21: a take refines with the engines' preset as of its start (switching it
    /// mid-take applies to the next take), and a custom preset that is gone refines with 校对. The
    /// status names the preset while the take is processed, the history records it, and a take the
    /// clean-up skipped names none.
    #[tokio::test(start_paused = true)]
    async fn the_take_refines_with_the_preset_of_its_start_and_records_it() {
        use crate::presets::{BuiltinPreset, PresetRef};
        let engines = |preset: PresetId, refine_enabled: bool| {
            ResolvedEngines::resolve(
                &EngineSettings { refine_preset: preset, refine_enabled, ..EngineSettings::default() },
                &UserSecrets::default(),
                &TEST_BUILT_IN,
            )
        };
        let weekly = CustomPreset { id: Uuid::new_v4(), name: "周报".into(), prompt: "整理成周报".into(), created_at_ms: 1, updated_at_ms: 1 };
        let mut r = happy();
        r.engine.set_presets(Arc::new(vec![weekly.clone()]));
        r.engine.configure(&engines(PresetId::Custom(weekly.id), true));
        let take = |r: &mut Rig| r.engine.start().map(drop);
        take(&mut r).unwrap();
        r.engine.configure(&engines(PresetId::Builtin(BuiltinPreset::Notes), true));
        r.engine.set_presets(Arc::new(Vec::new()));
        assert!(r.next().await.iter().any(|e| matches!(e, Effect::Status(_))));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let weekly_ref = PresetRef { id: PresetId::Custom(weekly.id), name: "周报".into() };
        assert_eq!(status_of(&fx).preset.as_ref(), Some(&weekly_ref), "done still names the preset");
        assert_eq!(record(&fx).unwrap().preset.as_ref(), Some(&weekly_ref));
        let refiner = r.refiner.clone().unwrap();
        assert_eq!(
            refiner.hints()[0].preset,
            TakePreset::Custom { id: weekly.id, name: "周报".into(), prompt: "整理成周报".into() },
            "the preset of the start"
        );
        tokio::time::advance(DWELL).await;
        let fx = r.next().await;
        assert!(status_of(&fx).preset.is_none(), "idle clears it");
        // The next take: the preset switched mid-take.
        take(&mut r).unwrap();
        assert!(r.engine.status().preset.is_none(), "a new take starts without one");
        assert!(r.next().await.iter().any(|e| matches!(e, Effect::Status(_))));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().preset, Some(PresetRef { id: PresetId::Builtin(BuiltinPreset::Notes), name: "要点整理".into() }));
        assert_eq!(refiner.hints()[1].preset, TakePreset::Builtin(BuiltinPreset::Notes));
        tokio::time::advance(DWELL).await;
        r.next().await;
        // A custom preset that is gone: 校对, and the history says 校对.
        r.engine.configure(&engines(PresetId::Custom(weekly.id), true));
        take(&mut r).unwrap();
        assert!(r.next().await.iter().any(|e| matches!(e, Effect::Status(_))));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().preset, Some(PresetRef { id: PresetId::Builtin(BuiltinPreset::Proofread), name: "校对".into() }));
        assert_eq!(refiner.hints()[2].preset, TakePreset::default());
        tokio::time::advance(DWELL).await;
        r.next().await;
        // The clean-up switched off: no preset anywhere.
        r.engine.configure(&engines(PresetId::Builtin(BuiltinPreset::Chat), false));
        take(&mut r).unwrap();
        assert!(r.next().await.iter().any(|e| matches!(e, Effect::Status(_))));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(status_of(&fx).preset.is_none() && record(&fx).unwrap().preset.is_none(), "{fx:?}");
        assert_eq!(refiner.hints().len(), 3, "no clean-up ran");
    }

    #[tokio::test(start_paused = true)]
    async fn refine_failure_does_not_block_and_is_reported() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), Some(FakeRefiner::err("429 rate limited")), FakeInjector::paste(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, refined, refine_ms, refine_error, .. } => {
                assert_eq!(text, "原文");
                assert_eq!(raw_text, "原文");
                assert!(!refined);
                assert_eq!(*refine_ms, None);
                assert_eq!(refine_error.as_deref(), Some("refine: 429 rate limited"));
            }
            other => panic!("{other:?}"),
        }
        let entry = record(&fx).unwrap();
        assert!(!entry.refined && entry.refine_model.is_none() && entry.refine_ms.is_none());
        assert_eq!(r.injector.injected(), vec!["原文".to_owned()]);
    }

    /// Regression (2026-10-24, Google AI Studio): a clean-up the service refused left only its kind
    /// in the history (「未润色 · 请求失败」), and the desktop writes no log file, so nothing said
    /// why. The entry keeps the service's explanation for a failed request; a clean-up that never
    /// ran or came back empty has nothing to add to its kind.
    #[tokio::test(start_paused = true)]
    async fn regression_the_history_keeps_why_the_clean_up_failed() {
        for (refiner, kind, reason) in [
            (Some(FakeRefiner::overloaded()), Some(RefineFailure::RateLimited), Some("服务繁忙：fake: more demand than the model can serve")),
            (
                Some(FakeRefiner::err("refine server error 404: no longer available")),
                Some(RefineFailure::Failed),
                Some("refine: refine server error 404: no longer available"),
            ),
            (Some(FakeRefiner::quota()), Some(RefineFailure::Quota), Some("额度已用完：fake: the model's quota is used up")),
            (Some(FakeRefiner::truncated()), Some(RefineFailure::Truncated), Some("refine: fake: the answer stopped at the output limit")),
            (Some(FakeRefiner::ok("  ")), Some(RefineFailure::Empty), None),
            (None, Some(RefineFailure::Unconfigured), None),
            (Some(FakeRefiner::ok("整理过。")), None, None),
        ] {
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), refiner, FakeInjector::paste(), true);
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            let entry = record(&fx).unwrap();
            assert_eq!((entry.refine_failure, entry.refine_error.as_deref()), (kind, reason), "{fx:?}");
        }
    }

    /// docs/dictation.md §3.6: the take says why its clean-up's text was not used by kind, on the
    /// phase and in the history; a take that asked for none names nothing.
    #[tokio::test(start_paused = true)]
    async fn the_kind_of_a_failed_clean_up_reaches_the_phase_and_the_history() {
        for (refiner, refine, kind) in [
            (Some(FakeRefiner::rate_limited()), true, Some(RefineFailure::RateLimited)),
            (Some(FakeRefiner::quota()), true, Some(RefineFailure::Quota)),
            (Some(FakeRefiner::err("down")), true, Some(RefineFailure::Failed)),
            (Some(FakeRefiner::truncated()), true, Some(RefineFailure::Truncated)),
            (Some(FakeRefiner::ok("  ")), true, Some(RefineFailure::Empty)),
            (None, true, Some(RefineFailure::Unconfigured)),
            (Some(FakeRefiner::ok("b")), false, None),
            (Some(FakeRefiner::ok("整理过。")), true, None),
        ] {
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), refiner, FakeInjector::paste(), refine);
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { refine_failure, .. } if *refine_failure == kind), "{kind:?}: {fx:?}");
            assert_eq!(record(&fx).unwrap().refine_failure, kind);
            if kind.is_some() {
                // §3.12 among them: the text the take delivered is the recognition's.
                assert!(matches!(phase(&fx), DictationPhase::Done { text, refined: false, .. } if text == "原文"), "{kind:?}: {fx:?}");
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn refine_is_skipped_when_disabled_missing_or_empty() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("a"), Some(FakeRefiner::ok("b")), FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, refined: false, refine_error: None, .. } if text == "a"));
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 0);
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("a"), None, FakeInjector::paste(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: false, refine_error: Some(e), .. } if e.contains("未配置")));
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("a"), Some(FakeRefiner::ok("  ")), FakeInjector::paste(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, refined: false, refine_ms: Some(_), refine_error: Some(e), .. } if text == "a" && e.contains("空文本"))
        );
    }

    #[tokio::test(start_paused = true)]
    async fn clipboard_outcomes_are_recorded_by_reason() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("a"), None, FakeInjector::clipboard(Some("no focused window")), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, .. }));
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Clipboard { reason: "no focused window".into(), code: Some(ClipboardCode::Other) });
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("a"), None, FakeInjector::clipboard(None), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Clipboard, check: None });
    }

    #[tokio::test(start_paused = true)]
    async fn inject_failure_keeps_the_text_records_it_and_dwells_longer() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("重要的话"), None, FakeInjector::err("denied"), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Inject, message: "inject: denied".into(), text: Some("重要的话".into()) });
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Failed { reason: "inject: denied".into() });
        tokio::time::advance(DWELL).await;
        r.settle().await;
        assert!(r.nothing_pending(), "text is still on screen after the short dwell");
        tokio::time::advance(DWELL_WITH_TEXT - DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
    }

    #[tokio::test(start_paused = true)]
    async fn command_guards_busy_idle_and_noop_stop() {
        let mut r = happy();
        assert_eq!(r.engine.stop().unwrap_err(), DictationError::Idle);
        assert_eq!(r.engine.cancel().unwrap_err(), DictationError::Idle);
        r.start_open().await;
        assert_eq!(r.engine.start().unwrap_err(), DictationError::Busy);
        assert_eq!(r.audio.starts(), 1);
        r.engine.stop().unwrap();
        assert_eq!(r.engine.start().unwrap_err(), DictationError::Busy);
        assert!(r.engine.stop().unwrap().is_empty(), "stop while processing is a no-op");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        assert!(r.engine.stop().unwrap().is_empty(), "stop in a terminal state is a no-op");
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::Idle);
        tokio::time::advance(DWELL_WITH_TEXT).await;
        r.settle().await;
        assert!(r.nothing_pending());
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_while_listening_releases_the_device_and_uploads_nothing() {
        let mut r = happy();
        r.start_open().await;
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::CANCELLED);
        r.wait_stops(1).await;
        assert_eq!(r.transcriber.calls(), 0);
        assert!(record(&fx).is_none());
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        let mut r = rig(FakeAudio::failing_stop("xrun"), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        r.start_open().await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        r.wait_stops(1).await;
    }

    #[tokio::test(start_paused = true)]
    async fn stop_or_cancel_while_the_device_is_still_opening() {
        // Quick tap: release before the device is open → stop once it is, then the (short) run fails.
        let mut r = rig(FakeAudio::short(), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        r.engine.start().unwrap();
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { .. }));
        assert!(r.next().await.is_empty(), "CaptureReady once already Processing changes nothing");
        assert!(r.next().await.is_empty(), "CaptureStarted with a pending stop");
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None });
        assert_eq!((r.audio.starts(), r.audio.stops()), (1, 1));
        // Cancel before the device is open → released when it arrives.
        let mut r = happy();
        r.engine.start().unwrap();
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        assert!(r.next().await.is_empty(), "CaptureReady after a cancel changes nothing");
        assert!(r.next().await.is_empty());
        r.wait_stops(1).await;
        assert_eq!(r.audio.starts(), 1);
        assert_eq!(r.transcriber.calls(), 0);
        // Open fails after a stop was already requested: the run fails, no upload.
        let mut r = rig(FakeAudio::failing_start("busy"), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        r.engine.start().unwrap();
        r.engine.stop().unwrap();
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Audio, message: "audio: busy".into(), text: None });
        assert_eq!(r.transcriber.calls(), 0);
        // Open fails after a cancel: already Cancelled, nothing more to say.
        let mut r = rig(FakeAudio::failing_start("busy"), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        r.engine.start().unwrap();
        r.engine.cancel().unwrap();
        assert!(r.next().await.is_empty());
        assert_eq!(r.engine.status().phase, DictationPhase::CANCELLED);
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_while_processing_aborts_the_pipeline_and_never_injects() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::slow("late", Duration::from_secs(5)), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        assert!(r.next().await.is_empty(), "Stopped → pipeline spawned");
        r.settle().await;
        assert_eq!(r.transcriber.calls(), 1, "the upload is in flight");
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::CANCELLED);
        tokio::time::advance(Duration::from_secs(10)).await;
        r.settle().await;
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Idle);
        assert!(r.nothing_pending());
        assert!(r.injector.injected().is_empty(), "a cancelled run must not paste");
        let stale = Internal::Finished {
            session: 1,
            result: Ok(PipelineOutcome {
                raw_text: "x".into(),
                text: "x".into(),
                refined: false,
                asr_ms: 1,
                asr_model: None,
                asr_note: None,
                asr_provider: None,
                asr_fallback: None,
                refine_ms: None,
                refine_error: None,
                refine_failure: None,
                refine_model: None,
                refine_provider: None,
                refine_fallback: None,
                vocabulary: VocabularyHits::default(),
                delivered: Delivered::Sent(Ok(Injection { via: Via::Paste, note: None })),
                check: None,
                edit: None,
                asr_glossary_sent: None,
            }),
        };
        assert!(format!("{stale:?}").contains("Finished"));
        assert!(
            format!("{:?}", Internal::LiveInjected { session: 1, idx: 0, result: Ok(LivePiece::Delivered(Injection { via: Via::Paste, note: None })) })
                .contains("idx: 0")
        );
        assert!(
            format!(
                "{:?}",
                Internal::Remainder {
                    session: 1,
                    result: Ok(Transcript {
                        text: "秘密".into(),
                        latency_ms: 1,
                        model: None,
                        backend_note: None,
                        provider: None,
                        fallback: None,
                        glossary_sent: false
                    })
                }
            )
            .contains("Ok(2)")
        );
        assert!(
            r.engine
                .on_internal(Internal::LiveInjected { session: 1, idx: 0, result: Ok(LivePiece::Delivered(Injection { via: Via::Paste, note: None })) })
                .is_empty()
        );
        assert!(r.engine.on_internal(Internal::Remainder { session: 1, result: Err(DictationError::Asr("late".into())) }).is_empty());
        assert!(r.engine.on_internal(stale).is_empty());
        assert!(r.engine.on_internal(Internal::Stage { session: 1, stage: ProcessingStage::Refining, text: None }).is_empty());
        assert!(r.engine.on_internal(Internal::DwellOver { session: 1 }).is_empty());
        assert!(r.engine.on_internal(Internal::AutoStop { session: 1 }).is_empty());
        assert!(r.engine.on_internal(Internal::Stopped { session: 1, result: Err(DictationError::Audio("late".into())) }).is_empty());
        assert_eq!(r.engine.status().phase, DictationPhase::Idle);
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_while_the_recording_is_finalising_drops_it() {
        let mut r = happy();
        r.start_open().await;
        r.engine.stop().unwrap();
        // Cancel before `Stopped` arrives: the recording is dropped, nothing is uploaded.
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        assert!(r.next().await.is_empty(), "Stopped for a cancelled run");
        r.wait_stops(1).await;
        assert_eq!(r.transcriber.calls(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn late_result_after_a_new_start_belongs_to_the_old_session() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::slow("late", Duration::from_secs(5)), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        assert!(r.next().await.is_empty());
        r.engine.cancel().unwrap();
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }));
        assert_eq!(r.engine.status().session, 2);
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }), "session 2 ready");
        assert!(r.next().await.is_empty(), "session 2 opened");
        tokio::time::advance(Duration::from_secs(10)).await;
        r.settle().await;
        assert!(r.nothing_pending(), "neither the aborted pipeline nor the old dwell reports");
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
        let stale = Internal::Finished { session: 1, result: Err(DictationError::Asr("old".into())) };
        assert!(r.engine.on_internal(stale).is_empty());
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
        // A capture that opened for an older session is released, not adopted.
        let stray = FakeAudio::speech();
        let capture = stray.start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::default()).unwrap();
        assert!(r.engine.on_internal(Internal::CaptureStarted { session: 1, result: Ok(capture), at: tokio::time::Instant::now() }).is_empty());
        wait_until(|| stray.stops() == 1).await;
        assert_eq!(stray.stops(), 1);
        // …and so is one that arrives when the mic is no longer opening (duplicate).
        let capture = stray.start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::default()).unwrap();
        assert!(r.engine.on_internal(Internal::CaptureStarted { session: 2, result: Ok(capture), at: tokio::time::Instant::now() }).is_empty());
        wait_until(|| stray.stops() == 2).await;
        assert_eq!(stray.stops(), 2);
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
    }

    #[tokio::test(start_paused = true)]
    async fn recording_auto_stops_at_the_maximum_length() {
        // docs/dictation.md §22: the length is `Settings.recording.max_minutes`.
        let mut r = happy();
        r.engine.set_recording(RecordingSettings { max_minutes: 1, ..RecordingSettings::default() });
        r.start_open().await;
        tokio::time::advance(Duration::from_secs(60) - Duration::from_millis(1)).await;
        r.settle().await;
        assert!(r.nothing_pending());
        tokio::time::advance(Duration::from_millis(1)).await;
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }));
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        assert_eq!(r.audio.stops(), 1);
        assert_eq!(r.transcriber.calls(), 1);
        // The default, 10 minutes: past the whole take's former 120 s the take keeps listening.
        r.engine.set_recording(RecordingSettings::default());
        r.start_open().await;
        tokio::time::advance(MAX_RECORDING).await;
        r.settle().await;
        assert!(r.nothing_pending(), "still listening at 120 s");
        tokio::time::advance(Duration::from_secs(600) - MAX_RECORDING).await;
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Processing { .. }), "{fx:?}");
        assert_eq!(r.audio.max_durations(), vec![Duration::from_secs(60), Duration::from_secs(600)]);
    }

    /// docs/dictation.md §22: a take on this computer records from the settings' source; a voice
    /// edit's instruction is spoken into the microphone and lasts at most 120 s, whatever the source.
    #[tokio::test(start_paused = true)]
    async fn a_take_records_from_the_settings_source_and_a_voice_edit_from_the_microphone() {
        let mut r = happy();
        let system = RecordingSettings {
            source: RecordingSource::System,
            output_device: Some("wasapi:out".into()),
            max_minutes: 30,
            echo_cancel: true,
            ready_sound: crate::ReadySound::Off,
        };
        r.engine.set_recording(system);
        r.start_open().await;
        r.engine.stop().unwrap();
        r.run_to_terminal().await;
        let options = r.audio.options();
        assert_eq!(
            options[0],
            CaptureOptions {
                live: false,
                max_duration: Duration::from_secs(1800),
                long: true,
                source: RecordingSource::System,
                output_device: Some("wasapi:out".into()),
                echo_cancel: false,
                ready_cue: crate::ReadySound::Off,
            }
        );
        let mut edit = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        edit.engine.set_recording(RecordingSettings {
            source: RecordingSource::Mixed,
            output_device: None,
            max_minutes: 120,
            echo_cancel: true,
            ready_sound: crate::ReadySound::Off,
        });
        edit.start_edit_open(Vec::new()).await;
        assert_eq!(edit.audio.options(), vec![CaptureOptions::default()], "the microphone, 120 s, no recording file");
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_start_interrupts_the_dwell() {
        let mut r = happy();
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        tokio::time::advance(Duration::from_secs(1)).await;
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }));
        assert_eq!(r.engine.status().session, 2);
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty());
        tokio::time::advance(DWELL).await;
        r.settle().await;
        assert!(r.nothing_pending(), "the old dwell timer was disarmed");
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
        // Starting while a previous capture is still open (its stop never returned) releases it.
        let mut r = happy();
        r.start_open().await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        r.drain().await;
        r.wait_stops(1).await;
        r.engine.start().unwrap();
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty());
        assert_eq!(r.audio.starts(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn capture_failures_become_failed_and_the_release_is_harmless() {
        let mut r = rig(FakeAudio::failing_start("no input device"), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }), "optimistic: the pill follows the key");
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Audio, message: "audio: no input device".into(), text: None });
        assert_eq!(r.engine.status().session, 1);
        assert!(r.engine.stop().unwrap().is_empty(), "hotkey release after a failed press is silent");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        let mut r = rig(FakeAudio::failing_stop("stream xrun"), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Audio, message: "audio: stream xrun".into(), text: None });
        assert_eq!(r.transcriber.calls(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn configure_rebuilds_clients_and_passes_the_language() {
        let calls = Arc::new(AtomicUsize::new(0));
        let transcriber = Arc::new(FakeTranscriber::ok("a"));
        let (levels_tx, levels) = broadcast::channel(8);
        let factory_calls = calls.clone();
        let t = transcriber.clone();
        let ports = DictationPorts {
            audio: Arc::new(FakeAudio::speech()),
            injector: Arc::new(FakeInjector::paste()),
            factory: Arc::new(move |engines: &ResolvedEngines| {
                factory_calls.fetch_add(1, Ordering::SeqCst);
                let refiner: Option<Arc<dyn Refiner>> = engines.refine_enabled.then(|| Arc::new(FakeRefiner::ok("b")) as Arc<dyn Refiner>);
                (t.clone() as Arc<dyn Transcriber>, refiner)
            }),
            models: None,
            streaming: None,
            probe: None,
            service_probe: None,
            segmenter: None,
        };
        let (mut engine, mut rx) = DictationEngine::new(ports, &resolved(false, None), levels_tx);
        assert_eq!(calls.load(Ordering::SeqCst), 1, "clients are built once at construction");
        assert_eq!(transcriber.warms(), vec![None], "the recogniser is warmed at construction (§10.7)");
        engine.configure(&resolved(true, Some("zh")));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(transcriber.warms(), vec![None, Some("zh".to_owned())], "and again, with the new language, after a change");
        drop(levels);
        engine.start().unwrap();
        assert!(!engine.on_internal(rx.recv().await.unwrap()).is_empty(), "ready");
        assert!(engine.on_internal(rx.recv().await.unwrap()).is_empty());
        engine.stop().unwrap();
        let last = loop {
            let ev = rx.recv().await.unwrap();
            let fx = engine.on_internal(ev);
            if phase_opt(&fx).is_some_and(DictationPhase::is_terminal) {
                break fx;
            }
        };
        assert!(matches!(phase(&last), DictationPhase::Done { text, refined: true, .. } if text == "b"), "{last:?}");
        assert_eq!(transcriber.languages(), vec![Some("zh".to_owned())]);
        assert_eq!(transcriber.warms().len(), 2, "a take does not warm: it loads what it needs itself");
        assert_eq!(record(&last).unwrap().refine_model.as_deref(), Some(FAKE_REFINE_MODEL));
        engine.cancel().unwrap();
        assert!(matches!(engine.status().phase, DictationPhase::Idle));
        // Dropping the engine with an open capture stops it.
        engine.start().unwrap();
        assert!(!engine.on_internal(rx.recv().await.unwrap()).is_empty(), "ready");
        assert!(engine.on_internal(rx.recv().await.unwrap()).is_empty());
        drop(engine);
    }

    /// `CaptureReady` (docs/dictation.md §11): the device's first samples flip `Listening.ready`
    /// and re-take `started_at`; a device that never delivers leaves `ready = false`; a late or
    /// stale `CaptureReady` changes nothing.
    #[tokio::test(start_paused = true)]
    async fn capture_ready_marks_listening_once_and_ignores_stale_or_late_marks() {
        let mut r = happy();
        let fx = r.engine.start().unwrap();
        let DictationPhase::Listening { started_at: at_start, ready: false, live: None, .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        std::thread::sleep(Duration::from_millis(3));
        let fx = r.next().await;
        let DictationPhase::Listening { started_at, ready: true, live: None, .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert!(started_at > at_start, "started_at is re-taken when the audio arrives ({started_at} > {at_start})");
        assert!(r.next().await.is_empty());
        assert!(r.engine.on_internal(Internal::CaptureReady { session: 1, at: tokio::time::Instant::now() }).is_empty(), "already ready: nothing to report");
        assert!(r.engine.on_internal(Internal::CaptureReady { session: 7, at: tokio::time::Instant::now() }).is_empty(), "stale session");
        r.engine.stop().unwrap();
        assert!(r.engine.on_internal(Internal::CaptureReady { session: 1, at: tokio::time::Instant::now() }).is_empty(), "late mark while processing");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        // A device that opens but never delivers: `ready` stays false until the stop.
        let mut r = rig(FakeAudio::speech().never_ready(), FakeTranscriber::ok("a"), None, FakeInjector::paste(), false);
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }));
        assert!(r.next().await.is_empty(), "CaptureStarted only");
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { ready: false, .. }));
        assert!(format!("{:?}", Internal::CaptureReady { session: 1, at: tokio::time::Instant::now() }).contains("CaptureReady"));
        r.engine.cancel().unwrap();
        r.wait_stops(1).await;
    }

    /// Regression (docs/dictation.md §2, §30.4): the audio thread used to `try_send` the ready mark
    /// into the internal queue, and a full queue lost it — the take never became ready and the
    /// pill's timer counted the device's start-up. The mark now waits for room.
    #[tokio::test(start_paused = true)]
    async fn regression_capture_ready_survives_a_full_queue() {
        let (audio, ready) = FakeAudio::speech().ready_by_hand();
        let mut r = rig(audio, FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), false);
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }), "{fx:?}");
        assert!(r.next().await.is_empty(), "the open reports nothing; the samples are still to come");
        assert!(ready.is_waiting());
        let tx = r.engine.internal.clone();
        for _ in 0..INTERNAL_QUEUE {
            tx.try_send(Internal::DwellOver { session: 0 }).expect("room in the queue");
        }
        assert!(ready.fire(), "the device delivers its first samples while the queue is full");
        for _ in 0..INTERNAL_QUEUE {
            assert!(r.next().await.is_empty(), "a stale notification changes nothing");
        }
        let marked = tokio::time::timeout(Duration::from_secs(5), r.rx.recv()).await.expect("the ready mark was lost in the full queue").expect("engine alive");
        let fx = r.engine.on_internal(marked);
        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: true, .. }), "{fx:?}");
        r.engine.cancel().unwrap();
        r.wait_stops(1).await;
    }

    /// regression (docs/dictation.md §30.1, completion review 2026-11-01): the first samples count
    /// from when they arrived, not from when a full queue let their mark through.
    #[tokio::test(start_paused = true)]
    async fn regression_the_first_samples_count_from_their_arrival_not_from_the_queue() {
        let (audio, ready) = FakeAudio::speech().ready_by_hand();
        let mut r = rig(audio, FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), false);
        r.engine.start().unwrap();
        assert!(r.next().await.is_empty(), "the open reports nothing; the samples are still to come");
        let tx = r.engine.internal.clone();
        for _ in 0..INTERNAL_QUEUE {
            tx.try_send(Internal::DwellOver { session: 0 }).expect("room in the queue");
        }
        assert!(ready.fire(), "the first samples arrive while the queue is full");
        // Their mark waits for room; the core gets to it 700 ms later.
        r.settle().await;
        tokio::time::advance(Duration::from_millis(700)).await;
        for _ in 0..INTERNAL_QUEUE {
            assert!(r.next().await.is_empty(), "a stale notification changes nothing");
        }
        let marked = tokio::time::timeout(Duration::from_secs(5), r.rx.recv()).await.expect("the ready mark").expect("engine alive");
        r.engine.on_internal(marked);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let DictationPhase::Done { timing: Some(t), .. } = phase(&fx) else { panic!("{fx:?}") };
        assert!(t.first_audio_ms.is_some_and(|ms| ms < 700), "counted from the arrival: {t:?}");
        assert!(t.device_open_ms <= t.first_audio_ms, "{t:?}");
    }

    /// docs/dictation.md §30.1: a device that delivered while it opened counts as open by its
    /// first samples, so the steps of the timeline never overlap.
    #[test]
    fn the_device_counts_as_open_by_its_first_samples() {
        let mut marks = TimingMarks::new();
        let at = |ms| marks.pressed + Duration::from_millis(ms);
        let (open, audio, released) = (at(100), at(50), at(1_000));
        marks.device_open = Some(open);
        marks.first_audio = Some(audio);
        marks.released = Some(released);
        let t = marks.finish();
        assert_eq!((t.device_open_ms, t.first_audio_ms, t.released_ms), (Some(50), Some(50), Some(1_000)), "{t:?}");
    }

    /// docs/dictation.md §36: a home take's wait for Home Assistant is a step of its own on the
    /// timeline (`home_ms`), after the recognition; a take without that step has none.
    #[tokio::test(start_paused = true)]
    async fn a_home_take_times_its_wait_for_home_assistant() {
        let mut marks = TimingMarks::new();
        tokio::time::advance(Duration::from_millis(1_000)).await;
        marks.stage(ProcessingStage::Transcribing);
        tokio::time::advance(Duration::from_millis(400)).await;
        assert_eq!(marks.finish().home_ms, None, "no home step yet, no home time");
        marks.stage(ProcessingStage::Commanding);
        tokio::time::advance(Duration::from_millis(250)).await;
        let t = marks.finish();
        assert_eq!((t.asr_ms, t.refine_ms, t.insert_ms, t.home_ms, t.done_ms), (400, None, 0, Some(250), 1_650), "{t:?}");
    }

    /// docs/dictation.md §36: a home take's answer that Home Assistant did not carry out is a result
    /// card, which stays while 识别结果卡片常驻 is on; one it carried out dwells like a text. A cancel
    /// dismisses an answer like any terminal phase.
    #[tokio::test(start_paused = true)]
    async fn a_home_answer_is_a_card_only_when_home_assistant_did_not_carry_it_out() {
        use crate::dictation::fakes::answered;
        use crate::home::HomeAnswerKind;
        let mut r = happy();
        r.engine.set_result_cards(true);
        let refused = answered(HomeAnswerKind::Error { code: "no_intent_match".into() });
        assert!(r.engine.is_card(&refused));
        for kind in [HomeAnswerKind::ActionDone, HomeAnswerKind::QueryAnswer, HomeAnswerKind::Unknown] {
            assert!(!r.engine.is_card(&answered(kind.clone())), "{kind:?}");
        }
        assert_eq!(unrecognised(&refused), KeptStatus::Interrupted, "a home take never recognises a kept recording");
        assert_eq!(phase(&r.engine.terminal(refused.clone(), DWELL_WITH_TEXT)), &refused);
        wait_virtual(&mut r, DWELL_WITH_TEXT + Duration::from_secs(60)).await;
        assert!(r.nothing_pending() && r.engine.status().phase == refused, "the card stays");
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::Idle, "a cancel dismisses it");
        r.engine.terminal(answered(HomeAnswerKind::ActionDone), DWELL_WITH_TEXT);
        tokio::time::advance(DWELL_WITH_TEXT).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "an answer carried out dwells like a text");
    }

    /// docs/dictation.md §30.3: 开始录音时播放提示音 asks the capture for the ready cue — a take on
    /// this computer that records the microphone alone, a voice edit too; never a take of the
    /// computer's sound (the cue would be in it) and never a phone's take.
    #[tokio::test(start_paused = true)]
    async fn the_ready_sound_setting_asks_the_capture_for_the_cue() {
        use crate::ReadySound;
        let mut r = happy();
        let on = RecordingSettings { ready_sound: ReadySound::On, ..RecordingSettings::default() };
        let silent = RecordingSettings { ready_sound: ReadySound::Silent, ..RecordingSettings::default() };
        for recording in [
            RecordingSettings::default(),
            on.clone(),
            silent.clone(),
            RecordingSettings { source: RecordingSource::Mixed, ..on.clone() },
            RecordingSettings { source: RecordingSource::Mixed, ..silent.clone() },
        ] {
            r.engine.set_recording(recording);
            r.start_open().await;
            r.engine.cancel().unwrap();
            r.drain().await;
        }
        let cues: Vec<ReadySound> = r.audio.options().iter().map(|o| o.ready_cue).collect();
        assert_eq!(
            cues,
            [ReadySound::Off, ReadySound::On, ReadySound::Silent, ReadySound::Off, ReadySound::Off],
            "off, on, silent, and off whenever the computer's sound is mixed in"
        );
        // A phone's take records on the phone: no cue here, whatever the setting.
        let phone = Arc::new(FakeAudio::speech());
        r.engine.start_from(phone.clone()).unwrap();
        r.next().await;
        r.next().await;
        r.engine.cancel().unwrap();
        r.drain().await;
        assert_eq!(phone.options().iter().map(|o| o.ready_cue).collect::<Vec<_>>(), [ReadySound::Off]);
        // A voice edit records its instruction from the microphone: the cue mode is forwarded.
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        for recording in [on, silent] {
            r.engine.set_recording(recording);
            r.start_edit_open(Vec::new()).await;
            r.engine.cancel().unwrap();
            r.drain().await;
        }
        assert_eq!(r.audio.options().iter().map(|o| o.ready_cue).collect::<Vec<_>>(), [ReadySound::On, ReadySound::Silent]);
    }

    /// docs/dictation.md §30.1: a take keeps when each step happened, in milliseconds from the
    /// press — the device open and its first samples, the release and the extra recording after it,
    /// recognition, the clean-up and the paste — in order, on `Done` and in the history.
    #[tokio::test(start_paused = true)]
    async fn a_take_keeps_when_each_step_happened() {
        let mut r = rig(
            FakeAudio::speech(),
            FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_millis(300)),
            Some(FakeRefiner::slow("你好，世界。", Duration::from_millis(200))),
            FakeInjector::paste(),
            true,
        );
        r.start_open().await;
        tokio::time::sleep(Duration::from_millis(1_000)).await;
        r.engine.note_release();
        tokio::time::sleep(Duration::from_millis(150)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let DictationPhase::Done { timing: Some(t), .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert_eq!(record(&fx).expect("history").timing, Some(*t), "the history keeps the same timeline");
        let released = t.released_ms.expect("released");
        assert!(t.device_open_ms.is_some_and(|ms| ms <= released) && t.first_audio_ms.is_some_and(|ms| ms <= released), "{t:?}");
        assert!((1_000..1_050).contains(&released), "{t:?}");
        assert!((150..200).contains(&t.tail_ms), "{t:?}");
        assert!(t.asr_ms >= 300 && t.refine_ms.is_some_and(|ms| ms >= 200), "{t:?}");
        assert!(released + t.tail_ms + t.asr_ms + t.refine_ms.unwrap_or(0) + t.insert_ms <= t.done_ms, "{t:?}");
        assert_eq!(t.first_text_ms, None, "no live preview");
        assert!(t.pressed_at > 0);
        // Without a release noted first, the stop is the release and nothing was recorded after it.
        tokio::time::advance(DWELL).await;
        r.next().await;
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let DictationPhase::Done { timing: Some(t), .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert_eq!(t.tail_ms, 0, "{t:?}");
        assert!(t.released_ms.is_some(), "{t:?}");
    }

    /// The live preview (docs/dictation.md §11) end to end on the fakes: the tap is requested,
    /// the streaming session opened and warmed, partials land in `Listening.live` (throttled: the
    /// scripted words arrive within one throttle window, so not every one is shown), an endpoint
    /// commits a segment and clears `current`, stop carries `committed + current` into
    /// `Processing.preview`, the flushed result refines it, and the final text still comes from
    /// the whole-take transcriber.
    #[tokio::test(start_paused = true)]
    async fn live_preview_streams_partials_and_carries_the_preview_into_processing() {
        let streaming = Arc::new(FakeStreaming::script());
        // A slow (virtual-time) transcriber keeps the pipeline open until the flush has landed.
        let mut r = rig_live_with(FakeAudio::speech(), FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_secs(5)), streaming.clone(), true);
        assert!(r.engine.live_enabled());
        assert_eq!(streaming.warms(), 1, "warmed at construction because live preview is ready");
        assert!(format!("{:?}", r.engine).contains("live: true"));
        r.start_open().await;
        assert_eq!(streaming.warms(), 2, "warmed again on the hotkey press");
        assert_eq!(r.audio.live_requests(), 1, "the capture was asked for a tap");
        // Fold live notifications until the second sentence shows.
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        let lives: Vec<LiveText> =
            phases.iter().filter_map(|p| if let DictationPhase::Listening { live: Some(l), .. } = p { Some(l.clone()) } else { None }).collect();
        assert!(!lives.is_empty(), "{phases:?}");
        assert_eq!(lives[0].current, "你好", "the first word shows at once: {lives:?}");
        assert!(lives.iter().all(|l| l.degraded.is_none()));
        let committed: Vec<&LiveText> = lives.iter().filter(|l| !l.committed.is_empty()).collect();
        assert_eq!(committed[0].committed, vec![Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 }]);
        assert_eq!(committed[0].current, "", "an endpoint clears the current sentence");
        assert!(
            lives.len() < FAKE_LIVE_WORDS_PARTIALS,
            "at least one partial was throttled: {} updates for {} partials",
            lives.len(),
            FAKE_LIVE_WORDS_PARTIALS
        );
        assert!(phases.iter().all(|p| matches!(p, DictationPhase::Listening { ready: true, .. })));
        assert_eq!(streaming.opens(), 1);
        // Stop: the preview travels into Processing; the worker flushes and refines it.
        let fx = r.engine.stop().unwrap();
        assert!(
            matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, preview: Some(p), .. } if p == "你好，世界。今天"),
            "{fx:?}"
        );
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Processing { preview: Some(p), .. } if p == "你好，世界。今天天气")).await;
        assert!(
            phases.iter().any(|p| matches!(p, DictationPhase::Processing { preview: Some(p), .. } if p == "你好，世界。今天天气")),
            "the flushed tail refines the preview: {phases:?}"
        );
        assert_eq!(streaming.finishes(), 1);
        tokio::time::advance(Duration::from_secs(5)).await;
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, .. } => {
                assert_eq!(text, FAKE_TRANSCRIPT, "the final text is the whole take's, not the preview");
                assert_eq!(raw_text, FAKE_TRANSCRIPT);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.injector.injected(), vec![FAKE_TRANSCRIPT.to_owned()]);
        assert_eq!(r.transcriber.calls(), 1);
        // The stages keep the preview.
        let entry = record(&fx).unwrap();
        assert_eq!(entry.text, FAKE_TRANSCRIPT);
    }

    /// A rig with the preview of the local streaming model and a clean-up.
    fn rig_live_refined(refiner: FakeRefiner, injector: FakeInjector, live_preview: bool) -> Rig {
        let settings = EngineSettings { provider_preview: live_preview, local_preview: live_preview, ..EngineSettings::default() };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &TEST_BUILT_IN, &library);
        let (audio, transcriber) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)));
        let (refiner, injector) = (Arc::new(refiner), Arc::new(injector));
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = ports_with(audio.clone(), transcriber.clone(), Some(refiner.clone()), injector.clone());
        let ports = DictationPorts { streaming: Some(Arc::new(FakeStreaming::script())), ..ports };
        let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
        Rig { engine, rx, audio, transcriber, refiner: Some(refiner), injector, levels }
    }

    /// docs/dictation.md §11: the text of the whole take replaces the preview once it is recognised,
    /// and the text that goes out replaces that. The stages carried no text: the pill kept the last
    /// preview, words the recogniser had long corrected, until it left. With nothing shown while
    /// recording, nothing shows now.
    #[tokio::test(start_paused = true)]
    async fn regression_the_recognised_and_then_the_final_text_replace_the_preview() {
        const FINAL: &str = "你好，世界！";
        for live_preview in [true, false] {
            let mut r = rig_live_refined(FakeRefiner::ok(FINAL), FakeInjector::paste(), live_preview);
            r.start_open().await;
            if live_preview {
                r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
            }
            r.engine.stop().unwrap();
            let phases = r.phases_until(DictationPhase::is_terminal).await;
            let shown = |at: ProcessingStage| {
                phases.iter().rev().find_map(|p| match p {
                    DictationPhase::Processing { stage, preview, .. } if *stage == at => Some(preview.clone()),
                    _ => None,
                })
            };
            let text = |text: &str| Some(live_preview.then(|| text.to_owned()));
            assert_eq!(shown(ProcessingStage::Refining), text(FAKE_TRANSCRIPT), "live {live_preview}: what was recognised: {phases:?}");
            assert_eq!(shown(ProcessingStage::Inserting), text(FINAL), "live {live_preview}: what goes out: {phases:?}");
            assert_eq!(r.injector.injected(), [FINAL]);
        }
    }

    /// docs/dictation.md §11, §19: over the selection the words on the pill are the instruction until
    /// the rewrite goes out, which then takes their place. It came with `Done` alone, where a screen
    /// reader hears only what became of it, so nobody using one ever heard the new text.
    #[tokio::test(start_paused = true)]
    async fn regression_the_rewrite_of_a_selection_shows_as_it_goes_out() {
        for ask in [false, true] {
            let refiner = FakeRefiner::ok(REWRITE);
            let mut r = rig_live_refined(if ask { refiner.replacing() } else { refiner }, FakeInjector::paste().with_selection(SELECTION), true);
            if ask {
                r.engine.start_ask(Vec::new()).unwrap();
                r.engine.capture_selection();
            } else {
                r.engine.start_edit(Vec::new()).unwrap();
                r.engine.capture_selection();
            }
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == REWRITE), "ask {ask}: {fx:?}");
            assert_eq!(written(&fx), [Some(REWRITE.to_owned())], "ask {ask}: {fx:?}");
        }
    }

    /// docs/dictation.md §11.8 (user request 2026-09-30, M8 2026-10-02): with the built-in service
    /// the preview comes from the take's own transcriber, the sentence decoded again as it grows,
    /// with the take's glossary. No local streaming port is needed, nothing is warmed, and the
    /// final text is still the whole take's.
    #[tokio::test(start_paused = true)]
    async fn the_built_in_service_previews_with_the_takes_transcriber() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let settings = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
        let engines = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &PREVIEWING);
        assert_eq!(engines.live_source(), Some(LiveSource::Cloud));
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        assert!(r.engine.live_enabled(), "no streaming port, and still a preview");
        r.start_open().await;
        assert_eq!(r.audio.live_requests(), 1, "the capture was asked for a tap");
        // The 1.5 s take's first second went out for a preview, and the answer shows, tagged as the
        // built-in service's (docs/dictation.md §11.10).
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == FAKE_TRANSCRIPT)).await;
        assert!(captions(&phases).iter().all(|l| (l.source, l.provider) == (Some(LiveSource::Cloud), Some(ProviderId::Builtin))), "{phases:?}");
        assert!(captions(&phases).iter().all(|l| !l.streaming), "a whole take's preview: {phases:?}");
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT), "{fx:?}");
        assert_eq!(r.injector.injected(), vec![FAKE_TRANSCRIPT.to_owned()]);
        // Previews from the first 0.2 s on, then the whole take; a whole take sends no flush.
        previews_and_one_take(&r.transcriber);
    }

    /// The connection opens with the key, before the device does and without a request: after a
    /// while without takes the first words waited up to half a second for it.
    #[tokio::test(start_paused = true)]
    async fn the_connection_for_the_preview_opens_with_the_key() {
        for previews in [true, false] {
            let built_in = BuiltIn { asr_live_preview: previews, ..TEST_BUILT_IN };
            let engines = ResolvedEngines::resolve(&EngineSettings { refine_enabled: false, ..EngineSettings::default() }, &UserSecrets::default(), &built_in);
            let (audio, transcriber, injector) =
                (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
            let (levels_tx, levels) = broadcast::channel(64);
            let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
            let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
            assert_eq!(r.transcriber.connects(), 0, "not before a take");
            r.start_open().await;
            let transcriber = r.transcriber.clone();
            wait_until(|| transcriber.connects() == usize::from(previews)).await;
            r.engine.cancel().unwrap();
            r.wait_stops(1).await;
            assert_eq!(r.transcriber.connects(), usize::from(previews), "once a take");
        }
    }

    /// Every request of `transcriber` was a preview but one, the 1.5 s take. How many previews a
    /// take has time for, and whether one still on its way arrives after it, depends on the threads.
    fn previews_and_one_take(transcriber: &FakeTranscriber) {
        let (sent, calls) = (transcriber.durations_ms(), transcriber.usage_calls());
        let takes: Vec<u64> = sent.iter().zip(&calls).filter(|(_, c)| c.purpose == crate::usage::UsagePurpose::Take).map(|(&ms, _)| ms).collect();
        assert_eq!((sent.iter().min(), takes.as_slice()), (Some(&200), [1500].as_slice()), "{sent:?} {calls:?}");
        assert!(calls.iter().all(|c| matches!(c.purpose, crate::usage::UsagePurpose::Take | crate::usage::UsagePurpose::Preview)), "{calls:?}");
    }

    /// With the built-in preview a streaming output mode needs no local model (docs/dictation.md
    /// §11.8, §12): `streaming_final` takes its text from the flush, and no whole take is sent.
    #[tokio::test(start_paused = true)]
    async fn streaming_final_on_the_built_in_service_takes_the_flushed_sentence() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let settings = EngineSettings { refine_enabled: false, output_mode: OutputMode::StreamingFinal, ..EngineSettings::default() };
        let engines = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &PREVIEWING);
        assert_eq!(engines.effective_output_mode(), OutputMode::StreamingFinal, "no local model, and still a streaming mode");
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == FAKE_TRANSCRIPT)).await;
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, .. } if text == FAKE_TRANSCRIPT), "{fx:?}");
        // The previews, then the flush of the whole sentence, which is the text.
        previews_and_one_take(&r.transcriber);
    }

    /// docs/dictation.md §30.6: a take whose text is the preview's flush says whether those requests
    /// carried the glossary.
    #[tokio::test(start_paused = true)]
    async fn a_streamed_take_says_whether_its_requests_carried_the_glossary() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let settings = EngineSettings { refine_enabled: false, output_mode: OutputMode::StreamingFinal, ..EngineSettings::default() };
        let engines = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &PREVIEWING);
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &[])], &[])));
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == FAKE_TRANSCRIPT)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::StreamingFinal, .. }), "{fx:?}");
        assert_eq!(record(&fx).unwrap().glossary_sent, Some(true));

        // A realtime model's own session says so too.
        for sent in [true, false] {
            let stream = Arc::new(FakeStreaming::script().with_glossary_sent(sent));
            let mut r = rig_stream(FakeTranscriber::ok("整段").with_stream(stream), true, OutputMode::StreamingFinal);
            r.start_open().await;
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert_eq!(record(&fx).unwrap().glossary_sent, Some(sent), "{fx:?}");
        }
    }

    /// A configuration on a Model Studio realtime model (docs/dictation.md §11.9); the fakes stand
    /// in for the clients, so only the live source and the output mode it resolves to matter.
    fn resolved_stream(live_preview: bool, output_mode: OutputMode) -> ResolvedEngines {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let choice = ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), ..Default::default() };
        let settings = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: [(ProviderId::Aliyun, choice)].into(),
            refine_enabled: false,
            provider_preview: live_preview,
            local_preview: live_preview,
            output_mode,
            ..EngineSettings::default()
        };
        ResolvedEngines::resolve(&settings, &secrets, &TEST_BUILT_IN)
    }

    /// A rig on a realtime model: no streaming port of the shell's, the transcriber streams.
    fn rig_stream(transcriber: FakeTranscriber, live_preview: bool, output_mode: OutputMode) -> Rig {
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(transcriber), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(
            ports_with(audio.clone(), transcriber.clone(), None, injector.clone()),
            &resolved_stream(live_preview, output_mode),
            levels_tx,
        );
        Rig { engine, rx, audio, transcriber, refiner: None, injector, levels }
    }

    /// Regression (goal 2026-10-03: Model Studio's `qwen-audio-3.1-asr-flash-streaming` and
    /// `-message` failed): a realtime model streams the take while it is spoken, with the take's
    /// glossary, and its sentences are the take's text — in `whole_take` too, as `streaming_final`:
    /// the whole take is not sent a second time (it would be recognised and billed twice, and may
    /// take as long as it played).
    #[tokio::test(start_paused = true)]
    async fn regression_a_realtime_model_streams_the_take_and_its_sentences_are_the_text() {
        for configured in [OutputMode::WholeTake, OutputMode::StreamingFinal] {
            let stream = Arc::new(FakeStreaming::script());
            let mut r = rig_stream(FakeTranscriber::ok("整段识别的结果").with_stream(stream.clone()), true, configured);
            r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &[])], &[])));
            assert_eq!(r.engine.effective_output_mode(), (OutputMode::StreamingFinal, None), "{configured:?}");
            r.start_open().await;
            assert_eq!(r.engine.current_mode(), OutputMode::StreamingFinal);
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, live_error: None, .. } if text == "你好，世界。今天天气"),
                "{configured:?}: {fx:?}"
            );
            assert_eq!(r.transcriber.calls(), 0, "{configured:?}: the take is not recognised a second time");
            assert_eq!((stream.opens(), stream.finishes()), (1, 1));
            assert_eq!(r.transcriber.stream_glossaries().last(), Some(&vec!["Voltip".to_owned()]), "the stream is hinted like a take");
            assert_eq!(record(&fx).map(|e| e.mode), Some(OutputMode::StreamingFinal));
        }
    }

    /// docs/dictation.md §11.9: a realtime model whose stream fails still recognises the take — the
    /// whole take goes to the service after the take; a client that cannot stream leaves
    /// `whole_take` alone. (With 服务商的实时文字 off it still streams, §11.10:
    /// [`regression_with_the_providers_words_off_a_realtime_model_still_streams_unseen`].)
    #[tokio::test(start_paused = true)]
    async fn a_realtime_model_without_its_stream_recognises_the_whole_take() {
        // The stream fails before its first sentence: the take falls back to the whole take.
        let stream = Arc::new(FakeStreaming::failing_open("WebSocket: connection refused"));
        let mut r = rig_stream(FakeTranscriber::ok(FAKE_TRANSCRIPT).with_stream(stream.clone()), true, OutputMode::WholeTake);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, live_error, .. } => {
                assert_eq!(text, FAKE_TRANSCRIPT, "{fx:?}");
                assert!(live_error.as_deref().is_some_and(|e| e.contains("connection refused")), "the reason is kept: {live_error:?}");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!((r.transcriber.calls(), stream.opens()), (1, 1));
        // A client that cannot stream (the engines say realtime, the client says no): whole take.
        let mut r = rig_stream(FakeTranscriber::ok(FAKE_TRANSCRIPT), true, OutputMode::WholeTake);
        assert!(!r.engine.live_enabled());
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::WholeTake, None));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, .. }), "{fx:?}");
        assert_eq!(r.transcriber.calls(), 1);
    }

    /// Regression (D39, 2026-11-06): with 服务商的实时文字 off a realtime model recognised the whole
    /// recording after the take. It recognises the take while it is spoken as before — the same
    /// text, no second recognition — and only its words stay off the pill (docs/dictation.md §11.10).
    #[tokio::test(start_paused = true)]
    async fn regression_with_the_providers_words_off_a_realtime_model_still_streams_unseen() {
        for configured in [OutputMode::WholeTake, OutputMode::StreamingFinal] {
            let stream = Arc::new(FakeStreaming::script());
            let mut r = rig_stream(FakeTranscriber::ok("整段识别的结果").with_stream(stream.clone()), false, configured);
            assert_eq!(r.engine.effective_output_mode(), (OutputMode::StreamingFinal, None), "{configured:?}");
            let mut fx = r.start_open().await;
            assert_eq!(r.audio.live_requests(), 1, "the capture was asked for a tap");
            // Every word went out while listening; fold what the session reported.
            wait_until(|| stream.feeds() >= FAKE_LIVE_WORDS.len() + 2).await;
            r.settle().await;
            while let Ok(ev) = r.rx.try_recv() {
                fx.extend(r.engine.on_internal(ev));
            }
            assert!(matches!(r.engine.status().phase, DictationPhase::Listening { live: None, .. }), "{:?}", r.engine.status());
            fx.extend(r.engine.stop().unwrap());
            fx.extend(r.run_to_terminal().await);
            let shown = fx.iter().any(|e| {
                matches!(e, Effect::Status(st) if matches!(&st.phase, DictationPhase::Listening { live: Some(_), .. } | DictationPhase::Processing { preview: Some(_), .. }))
            });
            assert!(!shown, "{configured:?}: no words on the pill: {fx:?}");
            assert!(
                matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, live_error: None, .. } if text == "你好，世界。今天天气"),
                "{configured:?}: {fx:?}"
            );
            assert_eq!(r.transcriber.calls(), 0, "{configured:?}: the take is not recognised a second time");
            assert_eq!((stream.opens(), stream.finishes()), (1, 1));
        }
    }

    /// A realtime model's configuration with the library's streaming model installed and plugged
    /// in, with each switch as given (docs/dictation.md §11.10).
    fn rig_stream_local(transcriber: FakeTranscriber, local: Arc<FakeStreaming>, provider_preview: bool, local_preview: bool, mode: OutputMode) -> Rig {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let choice = ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), ..Default::default() };
        let settings = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: [(ProviderId::Aliyun, choice)].into(),
            refine_enabled: false,
            provider_preview,
            local_preview,
            output_mode: mode,
            ..EngineSettings::default()
        };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        let engines = ResolvedEngines::resolve_with_models(&settings, &secrets, &TEST_BUILT_IN, &library);
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(transcriber), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(local), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
        Rig { engine, rx, audio, transcriber, refiner: None, injector, levels }
    }

    /// The local model's words, unlike [`FakeStreaming::script`]'s: `本地预览。` is committed.
    fn local_words() -> Arc<FakeStreaming> {
        Arc::new(FakeStreaming::words(vec!["本地".into(), "本地预览".into(), "本地预览。".into()], 3))
    }

    /// The live captions of `phases`, in order.
    fn captions(phases: &[DictationPhase]) -> Vec<LiveText> {
        phases.iter().filter_map(|p| if let DictationPhase::Listening { live: Some(l), .. } = p { Some(l.clone()) } else { None }).collect()
    }

    /// The text on the pill each time a take of `fx` began to be written.
    fn written(fx: &[Effect]) -> Vec<Option<String>> {
        fx.iter()
            .filter_map(|e| match e {
                Effect::Status(s) => match &s.phase {
                    DictationPhase::Processing { stage: ProcessingStage::Inserting, preview, .. } => Some(preview.clone()),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    /// docs/dictation.md §11.10 (D37–D39): next to a realtime model whose words are not shown, the
    /// local model shows its own on the same audio — tagged as the local model's — while the
    /// realtime model's sentences are the take's text. Switched on, the realtime model's words win
    /// over the local model's, tagged with its provider.
    #[tokio::test(start_paused = true)]
    async fn the_local_model_shows_its_words_next_to_a_realtime_model_whose_words_are_hidden() {
        let stream = Arc::new(FakeStreaming::script());
        let local = local_words();
        let mut r = rig_stream_local(FakeTranscriber::ok("整段").with_stream(stream.clone()), local.clone(), false, true, OutputMode::WholeTake);
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::StreamingFinal, None));
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
        let lives = captions(&phases);
        assert!(!lives.is_empty(), "{phases:?}");
        assert!(lives.iter().all(|l| (l.source, l.provider) == (Some(LiveSource::Local), None)), "{lives:?}");
        assert_eq!(lives.last().map(|l| l.committed[0].text.as_str()), Some("本地预览。"));
        let fx = {
            let mut fx = r.engine.stop().unwrap();
            fx.extend(r.run_to_terminal().await);
            fx
        };
        let realtime_words_shown = fx.iter().any(|e| match e {
            Effect::Status(st) => match &st.phase {
                DictationPhase::Listening { live: Some(l), .. } => l.preview().contains("你好"),
                DictationPhase::Processing { stage, preview: Some(p), .. } => is_recognising(*stage) && p.contains("你好"),
                _ => false,
            },
            _ => false,
        });
        assert!(!realtime_words_shown && lives.iter().all(|l| !l.preview().contains("你好")), "{fx:?}");
        // What is written takes the place of the local model's words, whoever recognised it.
        assert_eq!(written(&fx), [Some("你好，世界。今天天气".to_owned())], "{fx:?}");
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, .. } if text == "你好，世界。今天天气"),
            "the realtime model's sentences are the take's text: {fx:?}"
        );
        assert_eq!(r.transcriber.calls(), 0);
        // The take waits for the text session only: the local model's session ends on its own
        // thread once the tap closes, which can come after `Done`.
        wait_until(|| local.finishes() == 1).await;
        assert_eq!((stream.opens(), stream.finishes(), local.opens(), local.finishes()), (1, 1, 1, 1));

        // Both switches on: the realtime model's words, its provider on the tag; the local model
        // opens no session.
        let (stream, local) = (Arc::new(FakeStreaming::script()), local_words());
        let mut r = rig_stream_local(FakeTranscriber::ok("整段").with_stream(stream.clone()), local.clone(), true, true, OutputMode::WholeTake);
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        assert!(captions(&phases).iter().all(|l| (l.source, l.provider) == (Some(LiveSource::Stream), Some(ProviderId::Aliyun))), "{phases:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "你好，世界。今天天气"), "{fx:?}");
        assert_eq!((stream.opens(), local.opens()), (1, 0));
    }

    /// docs/dictation.md §11.10 (D39): with 服务商的实时文字 off the built-in service sends no
    /// preview requests: the local model shows the words when its switch is on, and with both off
    /// the capture is not even asked for a tap. The whole take is recognised as before.
    #[tokio::test(start_paused = true)]
    async fn with_the_providers_words_off_the_built_in_service_sends_no_preview_requests() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        for local_preview in [true, false] {
            let settings = EngineSettings { refine_enabled: false, provider_preview: false, local_preview, ..EngineSettings::default() };
            let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
            let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &library);
            let local = local_words();
            let (audio, transcriber, injector) =
                (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
            let (levels_tx, levels) = broadcast::channel(64);
            let ports = DictationPorts { streaming: Some(local.clone()), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
            let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
            let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
            r.start_open().await;
            if local_preview {
                let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
                assert!(captions(&phases).iter().all(|l| l.source == Some(LiveSource::Local)), "{phases:?}");
            }
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT), "{fx:?}");
            assert_eq!(r.transcriber.durations_ms(), [1500], "local {local_preview}: only the whole take, no preview of the first second");
            assert_eq!((r.audio.live_requests(), local.opens()), (usize::from(local_preview), usize::from(local_preview)));
        }
    }

    /// docs/dictation.md §18.4: why a scene's streaming mode ran as a whole take names the mode the
    /// scene asks for, and the fallback model that can only take whole recordings. Regression,
    /// 2026-11-23 (the review of 边说边输入): every case said 「场景要求边说边识别」, also for 边说边输入,
    /// and a fallback model standing in read 「此设备不支持实时识别」.
    #[test]
    fn regression_a_scenes_fallback_names_its_mode_and_the_stand_in() {
        assert_eq!(
            scene_mode_fallback(OutputMode::LiveInject, SceneFallback::StandIn),
            "场景要求「边说边输入」，但当前使用的备用模型只能整段识别，本次按整段输出处理"
        );
        assert_eq!(
            scene_mode_fallback(OutputMode::StreamingFinal, SceneFallback::NotReady),
            "场景要求「边说边识别」，但说话时没有识别结果（实时预览已关闭或「实时预览」模型未下载），本次按整段输出处理"
        );
        assert_eq!(
            scene_mode_fallback(OutputMode::LiveInject, SceneFallback::NoStreaming),
            "场景要求「边说边输入」，但此设备不支持实时识别，本次按整段输出处理"
        );
        assert_eq!(
            scene_mode_fallback(OutputMode::StreamingFinal, SceneFallback::BuiltInStandIn),
            "场景要求「边说边识别」，但当前由备用模型代替内置服务，本次按整段输出处理"
        );
    }

    /// docs/dictation.md §11.10 (2026-11-23, the user's request 「请优化这个边说边识别，能否也使用内置服务
    /// 来实现？」): with 服务商的实时文字 off the built-in service still writes the text of a 边说边识别
    /// or 边说边输入 take, sentence by sentence and without a preview request; the pill shows the
    /// local model's words when its switch is on, none otherwise, and the local model writes
    /// nothing. Regression: the take's text came from the local streaming model then (2026-11-23 on
    /// windows-local: `asr_ms=36` after the release, poor accuracy, the last words lost).
    #[tokio::test(start_paused = true)]
    async fn regression_with_its_words_off_the_built_in_service_still_writes_the_streaming_text() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            for local_preview in [true, false] {
                let at = format!("{mode:?} local {local_preview}");
                let settings = EngineSettings { refine_enabled: false, provider_preview: false, local_preview, output_mode: mode, ..EngineSettings::default() };
                let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
                let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &library);
                let local = local_words();
                let (audio, transcriber, injector) =
                    (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
                let (levels_tx, levels) = broadcast::channel(64);
                let ports = DictationPorts { streaming: Some(local.clone()), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
                let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
                assert_eq!(engine.effective_output_mode(), (mode, None), "{at}");
                let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
                r.start_open().await;
                if local_preview {
                    let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
                    assert!(captions(&phases).iter().all(|l| l.source == Some(LiveSource::Local)), "{at}: {phases:?}");
                    // The local model's words are a preview next to the hidden text session: not
                    // the take's text, so a failure of theirs is no 「实时识别中断」 (2026-11-24).
                    assert!(captions(&phases).iter().all(|l| !l.streaming), "{at}: {phases:?}");
                }
                r.engine.stop().unwrap();
                let fx = r.run_to_terminal().await;
                assert!(
                    matches!(phase(&fx), DictationPhase::Done { text, mode: done, .. } if text == FAKE_TRANSCRIPT && *done == mode),
                    "{at}: the built-in service's sentence is the text: {fx:?}"
                );
                // The pill never shows the built-in service's words as a preview, not even its last
                // sentence while the take is finished: the local model's, or none. What is written
                // then takes the place of the local model's.
                let previews: Vec<&str> = fx
                    .iter()
                    .filter_map(|e| {
                        if let Effect::Status(s) = e {
                            if let DictationPhase::Processing { stage, preview: Some(p), .. } = &s.phase {
                                (is_recognising(*stage) || !local_preview).then_some(p.as_str())
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    })
                    .collect();
                assert!(previews.iter().all(|p| *p != FAKE_TRANSCRIPT), "{at}: {previews:?}");
                if !local_preview {
                    assert!(previews.is_empty(), "{at}: {previews:?}");
                }
                assert_eq!(written(&fx), [local_preview.then(|| FAKE_TRANSCRIPT.to_owned())], "{at}: {fx:?}");
                // The first word on the pill is the local model's; with nothing shown there is none.
                let DictationPhase::Done { timing: Some(t), .. } = phase(&fx).clone() else { panic!("{at}: {fx:?}") };
                assert_eq!(t.first_text_ms.is_some(), local_preview, "{at}: {t:?}");
                // The take once, whole, as its text: no preview of the first second.
                assert_eq!(r.transcriber.durations_ms(), [1500], "{at}");
                assert!(r.transcriber.usage_calls().iter().all(|c| c.purpose == crate::usage::UsagePurpose::Take), "{at}: {:?}", r.transcriber.usage_calls());
                assert_eq!((r.audio.live_requests(), local.opens()), (1, usize::from(local_preview)), "{at}");
            }
        }
        // A sentence the built-in service closes while the take is still spoken (a pause of 1.5 s,
        // past its 1.2 s) is pasted in 边说边输入 and never shown: with both switches off the pill
        // has no words.
        let pcm: Vec<i16> = (0..56_000)
            .map(|i| if (16_000..40_000).contains(&i) { 0 } else { ((i as f32 / 16_000.0 * 440.0 * std::f32::consts::TAU).sin() * 16_000.0) as i16 })
            .collect();
        let recording =
            crate::dictation::ports::Recording { wav: crate::dictation::wav::encode_pcm16(&pcm, 16_000), duration_ms: 3500, sample_rate_hz: 16_000 };
        let settings = EngineSettings {
            refine_enabled: false,
            provider_preview: false,
            local_preview: false,
            output_mode: OutputMode::LiveInject,
            ..EngineSettings::default()
        };
        let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &FakeModels::new(1).scan());
        let (audio, transcriber, injector) =
            (Arc::new(FakeAudio::recording(recording)), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        r.start_open().await;
        let mut fx = Vec::new();
        // Fold what the live thread sends without waiting on it: the virtual clock stands still
        // while it runs, so only a real deadline ends a wait for a sentence that never closes.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while r.engine.take.inject.seen == 0 {
            assert!(std::time::Instant::now() < deadline, "the first sentence never closed: {fx:?}");
            while let Ok(ev) = r.rx.try_recv() {
                fx.extend(r.engine.on_internal(ev));
            }
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(2));
        }
        // The first sentence's paste comes back while the take is still spoken: nothing on the pill.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while r.engine.take.inject.pasted == 0 {
            assert!(std::time::Instant::now() < deadline, "the first paste never came back: {fx:?}");
            while let Ok(ev) = r.rx.try_recv() {
                fx.extend(r.engine.on_internal(ev));
            }
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(2));
        }
        assert!(matches!(r.engine.status.phase, DictationPhase::Listening { live: None, .. }), "still spoken, nothing shown: {:?}", r.engine.status.phase);
        r.engine.stop().unwrap();
        fx.extend(r.run_to_terminal().await);
        assert!(
            fx.iter().all(|e| !matches!(e, Effect::Status(s) if matches!(&s.phase, DictationPhase::Listening { live: Some(_), .. } | DictationPhase::Processing { preview: Some(_), .. }))),
            "no words on the pill: {fx:?}"
        );
        assert_eq!(r.injector.injected(), vec![FAKE_TRANSCRIPT.to_owned(), FAKE_TRANSCRIPT.to_owned()], "both sentences pasted");
        // Regression, 2026-11-24 (the review of the round): a plain paste with nothing on the pill
        // made an empty live text (`is_none_or` read no live text as a window switch).
        assert!(r.engine.take.inject.pasted == 2 && !r.engine.take.inject.switched);
        let DictationPhase::Done { timing: Some(t), .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        assert_eq!(t.first_text_ms, None, "nothing was shown: {t:?}");
    }

    /// The hidden text session of a 边说边识别 take failing is the take's: the pill says the rest is
    /// recognised whole after the release, also with no words on it before. Regression, 2026-11-24
    /// (the review of the round): a hidden session's failure reached nothing on the pill.
    #[tokio::test(start_paused = true)]
    async fn regression_a_hidden_text_sessions_failure_shows_the_streaming_notice() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        // 1 s of a tone, a 1.5 s pause (the sentence closes, its decode fails), 1 s more.
        let pcm: Vec<i16> = (0..56_000)
            .map(|i| if (16_000..40_000).contains(&i) { 0 } else { ((i as f32 / 16_000.0 * 440.0 * std::f32::consts::TAU).sin() * 16_000.0) as i16 })
            .collect();
        let recording =
            crate::dictation::ports::Recording { wav: crate::dictation::wav::encode_pcm16(&pcm, 16_000), duration_ms: 3500, sample_rate_hz: 16_000 };
        let settings = EngineSettings {
            refine_enabled: false,
            provider_preview: false,
            local_preview: false,
            output_mode: OutputMode::StreamingFinal,
            ..EngineSettings::default()
        };
        let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &FakeModels::new(1).scan());
        let transcriber = Arc::new(FakeTranscriber::numbered_failing(0, &[1], DictationError::Asr("busy".into())));
        let (audio, injector) = (Arc::new(FakeAudio::recording(recording)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let (engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), None, injector.clone()), &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let Some(DictationPhase::Listening { live: Some(live), .. }) = phases.last() else { panic!("{phases:?}") };
        assert!(live.streaming && live.committed.is_empty() && live.current.is_empty(), "the notice alone: {live:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: Some(_), .. }), "recognised whole: {fx:?}");
    }

    /// 边说边输入 in one window whose paste fell back to the clipboard after a typed sentence: the
    /// card offers the rest with the separator in front, so its Paste continues the typed text;
    /// only a copy for another window (a switch) goes without it. Regression, 2026-11-24 (the review
    /// of the round): the rest lost its separator either way, and the card's Paste ran the next
    /// sentence into the typed one.
    #[tokio::test(start_paused = true)]
    async fn regression_a_rest_copied_in_the_same_window_keeps_its_separator() {
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            None,
            FakeInjector::clipboard(Some("no focused window")).paste_once(),
            english_script(),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, via, rest, .. } => {
                assert_eq!((text.as_str(), *via), ("Hello world. How are you. Fine", Via::Clipboard));
                assert_eq!(rest.as_deref(), Some(" How are you. Fine"), "the separator stays in front");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.injector.injected()[0], "Hello world.", "the first sentence was typed");
    }

    /// Two sessions (the built-in service writes a 边说边识别 take unseen, the local model shows its
    /// words): the local model failing says nothing about the take's text, so the pill gives no
    /// 「实时识别中断」 notice — only the preview stopped. Regression, 2026-11-24 (the review of the
    /// round): the shown session's failure set `streaming` and the notice, while the text session
    /// went on.
    #[tokio::test(start_paused = true)]
    async fn regression_the_local_previews_failure_next_to_a_hidden_text_session_is_no_streaming_notice() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let settings = EngineSettings {
            refine_enabled: false,
            provider_preview: false,
            local_preview: true,
            output_mode: OutputMode::StreamingFinal,
            ..EngineSettings::default()
        };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &library);
        let local = Arc::new(FakeStreaming::erroring_after(1));
        let (audio, transcriber, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(local.clone()), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let Some(DictationPhase::Listening { live: Some(live), .. }) = phases.last() else { panic!("{phases:?}") };
        assert!(!live.streaming, "the shown session's failure is a preview's: {live:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, .. } if text == FAKE_TRANSCRIPT),
            "the text session went on: {fx:?}"
        );
    }

    /// docs/dictation.md §3.5, §11.10: the 预览 tag names the provider whose model gives the words —
    /// a realtime fallback model of another vendor standing in for the selected one names that
    /// vendor, as its stream says; a fallback model taking whole recordings has no words, and the
    /// local model shows its own and is what the take recognises with while it is spoken.
    #[tokio::test(start_paused = true)]
    async fn the_preview_tag_names_the_model_that_stands_in() {
        use crate::engines::{FallbackModel, FallbackSettings};
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        secrets.set(ProviderId::Stepfun, ServiceKind::Asr, Some("sk-step".into()));
        for (fallback, streams) in [("step-asr-1-stream", true), ("step-asr", false)] {
            let settings = EngineSettings {
                asr_provider: ProviderId::Aliyun,
                providers: [(ProviderId::Aliyun, ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), ..Default::default() })]
                    .into(),
                refine_enabled: false,
                asr_fallback: FallbackSettings {
                    enabled: true,
                    on_outage: false,
                    models: vec![FallbackModel { provider: ProviderId::Stepfun, model: fallback.into() }],
                },
                ..EngineSettings::default()
            };
            let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
            let engines = ResolvedEngines::resolve_with_models(&settings, &secrets, &TEST_BUILT_IN, &library);
            let selected = Arc::new(FakeTranscriber::quota().with_stream(Arc::new(FakeStreaming::script())));
            let stepfun = FakeTranscriber::ok("阶跃整段");
            let stepfun = Arc::new(if streams { stepfun.with_stream(Arc::new(FakeStreaming::script())) } else { stepfun });
            let (audio, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeInjector::paste()));
            let (levels_tx, levels) = broadcast::channel(64);
            let factory = crate::dictation::fakes::factory_by_model(&[("qwen-audio-3.1-asr-flash-streaming", selected), (fallback, stepfun)], &[]);
            let local = local_words();
            let unused = Arc::new(FakeTranscriber::ok("unused"));
            let ports = DictationPorts { factory, streaming: Some(local.clone()), ..ports_with(audio.clone(), unused.clone(), None, injector.clone()) };
            let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
            let mut r = Rig { engine, rx, audio, transcriber: unused, refiner: None, injector, levels };
            r.engine.quota().mark(&asr_key(&engines, "qwen-audio-3.1-asr-flash-streaming"), crate::dictation::SwitchReason::Quota);
            let status = engines.status_with(r.engine.quota());
            r.start_open().await;
            let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
            let last = captions(&phases).pop().unwrap();
            if streams {
                assert_eq!((last.source, last.provider), (Some(LiveSource::Stream), Some(ProviderId::Stepfun)), "{phases:?}");
                assert_eq!(last.committed[0].text, "你好，世界。");
            } else {
                assert_eq!((last.source, last.provider), (Some(LiveSource::Local), None), "{phases:?}");
                assert_eq!(last.committed[0].text, "本地预览。");
            }
            // The settings page says the same before the take.
            assert_eq!((status.preview_source, status.preview_provider), (last.source, last.provider), "{fallback}");
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            let text = if streams { "你好，世界。今天天气" } else { "阶跃整段" };
            assert!(matches!(phase(&fx), DictationPhase::Done { text: t, .. } if t == text), "{fallback}: {fx:?}");
        }
    }

    /// Partials the script produces in the default session (before and after the endpoint).
    const FAKE_LIVE_WORDS_PARTIALS: usize = 5;

    /// The throttle admits one partial per 80 ms and only when the text changed; an endpoint resets
    /// it so the next sentence's first word is not held back.
    #[test]
    fn partial_throttle_admits_one_per_window_and_resets_at_endpoints() {
        let mut t = PartialThrottle::default();
        let t0 = Instant::now();
        assert!(t.admit("你", t0));
        assert!(!t.admit("你好", t0 + Duration::from_millis(40)), "inside the window");
        assert!(!t.admit("你", t0 + Duration::from_millis(200)), "unchanged text is never re-sent");
        assert!(t.admit("你好，", t0 + PARTIAL_THROTTLE), "exactly one window later");
        assert!(!t.admit("你好，世", t0 + PARTIAL_THROTTLE + Duration::from_millis(79)));
        t.reset();
        assert!(t.admit("今", t0 + PARTIAL_THROTTLE + Duration::from_millis(80)), "an endpoint resets the window");
        assert!(t.admit("", t0 + Duration::from_secs(10)), "clearing the sentence is a change");
        t.reset();
        assert!(!t.admit("", t0 + Duration::from_secs(20)), "an empty partial right after a reset is not news");
        // The last words before a silence are not lost: what was held back goes out in its time,
        // once, unless the sentence went back to what shows or ended meanwhile.
        let t1 = t0 + Duration::from_secs(30);
        let (inside, after) = (t1 + Duration::from_millis(40), t1 + PARTIAL_THROTTLE);
        assert!(t.admit("天气", t1) && !t.admit("天气很", inside) && !t.admit("天气很好", inside));
        assert_eq!((t.due(inside), t.due(after).as_deref(), t.due(after + PARTIAL_THROTTLE)), (None, Some("天气很好"), None));
        assert!(!t.admit("天气很", after) && !t.admit("天气很好", after));
        assert_eq!(t.due(after + PARTIAL_THROTTLE), None, "it says what shows already");
        assert!(!t.admit("天气", after));
        t.reset();
        assert_eq!(t.due(after + PARTIAL_THROTTLE), None, "its sentence is closed");
        assert!(format!("{t:?}").contains("PartialThrottle"));
    }

    /// Every failure on the live path only degrades the preview (docs/dictation.md §11): the
    /// streaming model failing to open, the decoder erroring mid-sentence, a tap overrun. The
    /// recording, the pipeline and the final text are untouched.
    #[tokio::test(start_paused = true)]
    async fn streaming_failures_degrade_the_preview_and_leave_the_pipeline_alone() {
        // Open fails: one degraded `live`, no partials, the run completes normally.
        let streaming = Arc::new(FakeStreaming::failing_open("模型未下载"));
        let mut r = rig_live(FakeAudio::speech(), streaming.clone(), true);
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let DictationPhase::Listening { live: Some(live), .. } = phases.last().unwrap() else { panic!("{phases:?}") };
        assert_eq!(live.degraded.as_deref(), Some("open: asr: 模型未下载"));
        assert!(live.committed.is_empty() && live.current.is_empty());
        assert_eq!(streaming.opens(), 1);
        assert!(r.engine.on_internal(Internal::Partial { session: 1, current: "late".into() }).is_empty(), "a degraded preview ignores partials");
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { preview: None, .. }), "nothing to preview: {fx:?}");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT));
        assert_eq!(streaming.finishes(), 0);

        // Decoder error after the first word: the word stays, `degraded` is set, stop previews it.
        let streaming = Arc::new(FakeStreaming::erroring_after(1));
        let mut r = rig_live(FakeAudio::speech(), streaming.clone(), true);
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let DictationPhase::Listening { live: Some(live), .. } = phases.last().unwrap() else { panic!("{phases:?}") };
        assert_eq!(live.current, "你好");
        assert_eq!(live.degraded.as_deref(), Some("fake decoder failed"));
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { preview: Some(p), .. } if p == "你好"), "{fx:?}");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == FAKE_TRANSCRIPT));
        assert_eq!(streaming.finishes(), 0, "an errored session is not flushed");

        // Tap overrun: reported as degraded before any word.
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_live(FakeAudio::speech().overrunning(), streaming.clone(), true);
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let DictationPhase::Listening { live: Some(live), .. } = phases.last().unwrap() else { panic!("{phases:?}") };
        assert!(live.degraded.as_deref().unwrap().contains("overrun"), "{live:?}");
        r.engine.cancel().unwrap();
        r.wait_stops(1).await;

        // A failed flush keeps the stop-time preview; a stale flush is dropped.
        let mut r = happy();
        r.start_open().await;
        r.engine.stop().unwrap();
        assert!(
            r.engine
                .on_internal(Internal::StreamFinished { session: 1, result: Err(DictationError::Asr("flush".into())), before: Receipt::default() })
                .is_empty()
        );
        assert!(r.engine.on_internal(Internal::StreamFinished { session: 9, result: Ok(StreamFinal::default()), before: Receipt::default() }).is_empty());
        let fin = StreamFinal {
            committed: vec![Segment { text: "迟到的".into(), refined: None, start_ms: 0, end_ms: 1 }],
            tail: String::new(),
            model: None,
            provider: None,
            fallback: None,
            glossary_sent: None,
            note: None,
        };
        let fx = r.engine.on_internal(Internal::StreamFinished { session: 1, result: Ok(fin.clone()), before: Receipt::default() });
        assert!(matches!(phase(&fx), DictationPhase::Processing { preview: Some(p), .. } if p == "迟到的"), "a good flush fills an empty preview: {fx:?}");
        assert!(r.engine.on_internal(Internal::StreamFinished { session: 1, result: Ok(fin), before: Receipt::default() }).is_empty(), "same text: no update");
        assert!(
            r.engine.on_internal(Internal::StreamDegraded { session: 1, reason: "late".into(), served: Receipt::default() }).is_empty(),
            "degraded while processing: ignored"
        );
        assert!(
            r.engine.on_internal(Internal::Segment { session: 1, segment: Segment { text: "x".into(), refined: None, start_ms: 0, end_ms: 1 } }).is_empty()
        );
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        assert!(format!("{:?}", Internal::StreamDegraded { session: 1, reason: "r".into(), served: Receipt::default() }).contains("StreamDegraded"));
        assert!(format!("{:?}", Internal::Partial { session: 1, current: "秘密".into() }).contains("chars: 2"));
        assert!(!format!("{:?}", Internal::Partial { session: 1, current: "秘密".into() }).contains("秘密"), "preview text stays out of the log");
        assert!(
            format!("{:?}", Internal::Segment { session: 1, segment: Segment { text: "s".into(), refined: None, start_ms: 0, end_ms: 5 } })
                .contains("end_ms: 5")
        );
        assert!(
            format!("{:?}", Internal::StreamFinished { session: 1, result: Ok(StreamFinal::default()), before: Receipt::default() })
                .contains("segments: Ok(0)")
        );
    }

    /// Live preview is gated twice: by the configuration (`live_ready`) and by the port
    /// being there. Either missing → no tap, no session, no `live`; switching the setting on via
    /// `configure` enables the next run.
    #[tokio::test(start_paused = true)]
    async fn live_preview_is_off_without_readiness_or_a_streaming_port() {
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_live(FakeAudio::speech(), streaming.clone(), false);
        assert!(!r.engine.live_enabled());
        assert_eq!(streaming.warms(), 0, "not warmed while off");
        r.start_open().await;
        assert_eq!(r.audio.live_requests(), 0);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }));
        assert_eq!(streaming.opens(), 0);
        // Switch it on: the next run previews.
        r.engine.configure(&resolved_live(true));
        assert!(r.engine.live_enabled());
        assert_eq!(streaming.warms(), 1);
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        assert_eq!(r.audio.live_requests(), 1);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(_), .. })).await;
        assert_eq!(streaming.opens(), 1);
        r.engine.cancel().unwrap();
        r.wait_stops(2).await;
        // Ready by configuration but no port (the phone): nothing happens either.
        let mut r = happy();
        r.engine.configure(&resolved_live(true));
        assert!(!r.engine.live_enabled());
        r.start_open().await;
        assert_eq!(r.audio.live_requests(), 0);
        r.engine.cancel().unwrap();
        r.wait_stops(1).await;
    }

    /// Cancelling while previewing releases the device, which closes the tap, and the worker ends
    /// without its flush. Changed 2026-10-03 (the goal gate on docs/dictation.md §11.8): the worker
    /// used to flush and the engine dropped the result, but with the built-in service's preview the
    /// flush is a request that would upload the rest of a take the person abandoned.
    #[tokio::test(start_paused = true)]
    async fn cancel_while_previewing_closes_the_tap_and_ends_the_worker_without_its_flush() {
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_live(FakeAudio::speech(), streaming.clone(), true);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(_), .. })).await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        r.wait_stops(1).await;
        wait_until(|| streaming.sessions_ended() == 1).await;
        assert_eq!(streaming.finishes(), 0, "a cancelled take is not flushed");
        r.drain().await;
        assert_eq!(r.engine.status().phase, DictationPhase::CANCELLED);
        assert_eq!(r.transcriber.calls(), 0);
    }

    /// Regression (2026-10-03, main's CI after M8): the decode loop polled the session only after a
    /// feed, so a remote recogniser's answer that came back once the tap had nothing new to hand
    /// over was never read. On a slow machine the preview of a take whose audio had all arrived
    /// stayed empty (`the_built_in_service_previews_with_the_takes_transcriber` hung in CI's
    /// coverage run). The loop polls while no audio comes too.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_an_answer_after_the_last_feed_still_reaches_the_preview() {
        use crate::dictation::fakes::FakeLivePcm;
        // Two requests carry it: what is left after them is less than a step.
        let tone: Vec<f32> = (0..9_600).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / 16_000.0).sin() / 3.0).collect();
        // The answer comes back well after the tap, still open, has handed over all of its audio.
        let transcriber = Arc::new(FakeTranscriber::slow(FAKE_TRANSCRIPT, Duration::from_millis(300)));
        let closed = Arc::new(AtomicBool::new(false));
        let (tx, mut rx) = mpsc::channel(64);
        let job = LiveJob {
            session: 1,
            pcm: Box::new(FakeLivePcm::new(tone, closed.clone())),
            streaming: Arc::new(RedecodeStreaming::new(transcriber.clone(), Vec::new()).flushing(false)),
            role: LiveRole::Text,
            language: None,
            script: ChineseScript::AsIs,
            cancelled: Arc::new(AtomicBool::new(false)),
            tx,
        };
        let worker = tokio::task::spawn_blocking(move || run_live(job));
        let preview = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                match rx.recv().await {
                    Some(Internal::Partial { current, .. }) => break Some(current),
                    Some(_) => {}
                    None => break None,
                }
            }
        })
        .await;
        // The tap closes whatever happened: a failed assertion behind a running worker would hold
        // the runtime's drop, and the test would hang instead of failing.
        closed.store(true, Ordering::SeqCst);
        worker.await.unwrap();
        assert_eq!(preview, Ok(Some(FAKE_TRANSCRIPT.to_owned())), "the preview arrives while the tap stays open");
        // Both are out at once, and which of the two threads writes its own down first is open.
        let mut sent = transcriber.durations_ms();
        sent.sort_unstable();
        assert_eq!(sent, [200, 440], "sent as soon as there was enough of it: the loop takes the recogniser's own steps");
    }

    /// Regression (2026-10-03, the goal gate): a take cancelled while listening still sent the rest
    /// of itself to the built-in service, because the live worker flushed when the tap closed and
    /// the cloud preview's flush is a request (docs/dictation.md §11.8). Cancelled, the worker sends
    /// nothing more and reports nothing; otherwise it sends the flush, after a preview it may still
    /// call off, and reports.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_cancelled_take_sends_nothing_more_to_the_recogniser() {
        use crate::dictation::fakes::FakeLivePcm;
        // A second of a tone, all in the tap, which is closed: what a released capture leaves behind.
        let tone: Vec<f32> = (0..16_000).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / 16_000.0).sin() / 3.0).collect();
        for cancelled in [true, false] {
            let transcriber = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
            let (tx, mut rx) = mpsc::channel(64);
            let job = LiveJob {
                session: 1,
                pcm: Box::new(FakeLivePcm::new(tone.clone(), Arc::new(AtomicBool::new(true)))),
                streaming: Arc::new(RedecodeStreaming::new(transcriber.clone(), Vec::new())),
                role: LiveRole::Text,
                language: None,
                script: ChineseScript::AsIs,
                cancelled: Arc::new(AtomicBool::new(cancelled)),
                tx,
            };
            tokio::task::spawn_blocking(move || run_live(job)).await.unwrap();
            let takes = transcriber.usage_calls().iter().filter(|c| c.purpose == crate::usage::UsagePurpose::Take).count();
            assert_eq!((takes, cancelled && transcriber.calls() > 0), (usize::from(!cancelled), false), "cancelled: {cancelled}");
            let mut finished = false;
            while let Ok(event) = rx.try_recv() {
                finished |= matches!(event, Internal::StreamFinished { .. });
            }
            assert_eq!(finished, !cancelled, "cancelled: {cancelled}");
        }
    }

    /// The last chunk the audio thread pushes while the tap closes still reaches the session.
    /// Regression, 2026-11-23 (the 边说边识别 takes on windows-local lost their last words; the
    /// investigation of the tail found this besides the streaming model's own padding): the loop
    /// read the tap and asked whether it was closed afterwards, so a chunk pushed in between — the
    /// recorder's last callback, then its stop — was never fed when nothing else was pending.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_the_last_chunk_that_lands_while_the_tap_closes_is_fed() {
        /// Two chunks waiting; the first `is_closed` after an empty read pushes 800 samples more and
        /// closes, as the audio thread's last callback and the recorder's stop would in between.
        struct ClosingTap {
            queue: std::collections::VecDeque<f32>,
            emptied: std::sync::atomic::AtomicBool,
            closed: AtomicBool,
            last: Mutex<Option<Vec<f32>>>,
        }
        impl crate::dictation::LivePcm for ClosingTap {
            fn read(&mut self, out: &mut [f32]) -> usize {
                if let Some(last) = self.last.lock().take() {
                    self.queue.extend(last);
                }
                let n = out.len().min(self.queue.len());
                for (slot, sample) in out.iter_mut().zip(self.queue.drain(..n)) {
                    *slot = sample;
                }
                self.emptied.store(n == 0, Ordering::SeqCst);
                n
            }
            fn overrun(&self) -> bool {
                false
            }
            fn is_closed(&self) -> bool {
                if self.emptied.load(Ordering::SeqCst) && !self.closed.swap(true, Ordering::SeqCst) {
                    *self.last.lock() = Some(vec![0.1; 800]);
                }
                self.closed.load(Ordering::SeqCst)
            }
        }
        let tap = ClosingTap {
            queue: vec![0.1; 2 * crate::dictation::LIVE_CHUNK_SAMPLES].into(),
            emptied: std::sync::atomic::AtomicBool::new(false),
            closed: AtomicBool::new(false),
            last: Mutex::new(None),
        };
        let streaming = Arc::new(FakeStreaming::script());
        let (tx, mut rx) = mpsc::channel(64);
        // Kept to stop the worker: a loop that never ends would otherwise hold the runtime's drop.
        let stop = Arc::new(AtomicBool::new(false));
        let job = LiveJob {
            session: 1,
            pcm: Box::new(tap),
            streaming: streaming.clone(),
            role: LiveRole::Text,
            language: None,
            script: ChineseScript::AsIs,
            cancelled: stop.clone(),
            tx,
        };
        let ended = tokio::time::timeout(Duration::from_secs(30), tokio::task::spawn_blocking(move || run_live(job))).await;
        stop.store(true, Ordering::SeqCst);
        ended.expect("the worker ends").unwrap();
        let mut tail = None;
        while let Ok(event) = rx.try_recv() {
            if let Internal::StreamFinished { result: Ok(fin), .. } = event {
                tail = Some(fin.tail);
            }
        }
        assert_eq!(streaming.feeds(), 3, "the chunk pushed while the tap closed was fed");
        assert_eq!(tail.as_deref(), Some("你好，世界"));
    }

    // ---------------- output modes (docs/dictation.md §12) ----------------

    /// A configuration with the streaming model installed and `output_mode` set.
    fn resolved_mode(mode: OutputMode, live_preview: bool, refine_enabled: bool) -> ResolvedEngines {
        let settings =
            EngineSettings { refine_enabled, provider_preview: live_preview, local_preview: live_preview, output_mode: mode, ..EngineSettings::default() };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &TEST_BUILT_IN, &library)
    }

    /// A rig on `mode` with every port explicit; live preview on and its model installed.
    fn rig_mode(
        audio: FakeAudio,
        transcriber: FakeTranscriber,
        refiner: Option<FakeRefiner>,
        injector: FakeInjector,
        streaming: Arc<FakeStreaming>,
        mode: OutputMode,
    ) -> Rig {
        let audio = Arc::new(audio);
        let transcriber = Arc::new(transcriber);
        let refiner = refiner.map(Arc::new);
        let injector = Arc::new(injector);
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(streaming), ..ports_with(audio.clone(), transcriber.clone(), refiner.clone(), injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &resolved_mode(mode, true, refiner.is_some()), levels_tx);
        Rig { engine, rx, audio, transcriber, refiner, injector, levels }
    }

    /// Two English sentences and a tail: `Hello world.` (0–200 ms), `How are you.` (200–400 ms), `Fine`.
    fn english_script() -> Arc<FakeStreaming> {
        Arc::new(english_words())
    }

    fn english_words() -> FakeStreaming {
        FakeStreaming::words(["Hello", "Hello world.", "How", "How are you.", "Fine"].map(String::from).to_vec(), 2)
    }

    fn statuses(effects: &[Effect]) -> Vec<&DictationPhase> {
        effects.iter().filter_map(|e| if let Effect::Status(s) = e { Some(&s.phase) } else { None }).collect()
    }

    /// `streaming_final` (docs/dictation.md §12): the flushed stream is the text — committed
    /// sentences joined with the tail by the preview rules — the whole-take transcriber is never
    /// called, `Processing` goes `finalizing → refining → inserting`, refinement still applies,
    /// `asr_ms` is the finalisation time and `Done` / the history carry the mode and the segments.
    #[tokio::test(start_paused = true)]
    async fn streaming_final_skips_the_transcriber_and_joins_committed_and_tail() {
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("整段识别的结果"),
            Some(FakeRefiner::ok("润色后的终稿")),
            FakeInjector::paste(),
            streaming.clone(),
            OutputMode::StreamingFinal,
        );
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::StreamingFinal, None));
        r.start_open().await;
        assert_eq!(r.engine.current_mode(), OutputMode::StreamingFinal);
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING_STREAMING], "a streaming take may run ten minutes");
        assert!(format!("{:?}", r.engine).contains("mode: StreamingFinal"));
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        let fx = r.engine.stop().unwrap();
        assert!(
            matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, preview: Some(p), .. } if p.starts_with("你好，世界。今天")),
            "the stop-time preview may miss the last (throttled) partial: {fx:?}"
        );
        let fx = r.run_to_terminal().await;
        let stages: Vec<ProcessingStage> =
            statuses(&fx).iter().filter_map(|p| if let DictationPhase::Processing { stage, .. } = p { Some(*stage) } else { None }).collect();
        assert!(!stages.contains(&ProcessingStage::Transcribing), "no transcribing stage: {fx:?}");
        assert!(stages.ends_with(&[ProcessingStage::Refining, ProcessingStage::Inserting]), "{stages:?}");
        assert!(
            statuses(&fx).iter().any(|p| matches!(p, DictationPhase::Processing { preview: Some(p), .. } if p == "你好，世界。今天天气")),
            "the flush refines the preview before the text is final: {fx:?}"
        );
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, refined, mode, segments, live_error, asr_ms, duration_ms, via, refine_ms, .. } => {
                assert_eq!(raw_text, "你好，世界。今天天气", "committed + tail, joined like the preview");
                assert_eq!(text, "润色后的终稿");
                assert!(*refined);
                assert_eq!(*mode, OutputMode::StreamingFinal);
                assert_eq!(
                    segments.as_deref(),
                    Some(
                        &[
                            Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 },
                            Segment { text: "今天天气".into(), refined: None, start_ms: 400, end_ms: 1500 }
                        ][..]
                    )
                );
                assert!(live_error.is_none());
                assert_eq!(*duration_ms, 1500);
                assert!(*asr_ms < 10_000, "asr_ms is the (real-time) finalisation duration: {asr_ms}");
                assert_eq!(*via, Via::Paste);
                assert_eq!(*refine_ms, Some(FAKE_LATENCY_MS));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.transcriber.calls(), 0, "the whole-take transcriber is skipped");
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 1);
        assert_eq!(r.injector.injected(), vec!["润色后的终稿".to_owned()]);
        assert_eq!(streaming.finishes(), 1);
        let entry = record(&fx).unwrap();
        assert_eq!(entry.mode, OutputMode::StreamingFinal);
        assert_eq!(entry.raw_text, "你好，世界。今天天气");
        assert_eq!(entry.segments.as_ref().map(Vec::len), Some(2));
        assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Paste, check: None });
        // Refinement off: the joined text is injected as is.
        let mut r =
            rig_mode(FakeAudio::speech(), FakeTranscriber::ok("x"), None, FakeInjector::paste(), Arc::new(FakeStreaming::script()), OutputMode::StreamingFinal);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, refined: false, mode: OutputMode::StreamingFinal, .. } if text == "你好，世界。今天天气"),
            "{fx:?}"
        );
        assert_eq!(r.transcriber.calls(), 0);
    }

    /// `live_inject` (docs/dictation.md §12): every committed sentence goes to the injector with its
    /// separator as soon as the endpoint fires, one at a time — the second sentence waits in the
    /// queue while the first is with the injector — `Listening.live.injected` counts the pasted
    /// ones, the flushed tail is the last piece (`finalizing → inserting`), no refinement, and the
    /// whole-take transcriber is never called.
    #[tokio::test(start_paused = true)]
    async fn live_inject_injects_segments_in_order_and_queues_while_one_is_in_flight() {
        let streaming = english_script();
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            Some(FakeRefiner::ok("never")),
            FakeInjector::paste().gated(),
            streaming.clone(),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING_STREAMING]);
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        let DictationPhase::Listening { live: Some(live), .. } = phases.last().unwrap() else { panic!("{phases:?}") };
        assert_eq!(live.committed.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["Hello world.", "How are you."]);
        assert_eq!(live.injected, 0, "nothing came back from the injector yet");
        wait_until(|| r.injector.waiting() == 1).await;
        r.settle().await;
        assert_eq!(r.injector.waiting(), 1, "the second sentence is queued, not handed over while the first is in flight");
        assert!(r.injector.injected().is_empty(), "the gated injector recorded nothing yet");
        // Let the first one through: it is counted, the second one is dispatched. The decode thread
        // sends the tail's partial before or after that count comes back, and the preview at the
        // stop below includes it: wait for both.
        r.injector.release(1);
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1 && l.current == "Fine")).await;
        assert!(matches!(phases.last().unwrap(), DictationPhase::Listening { live: Some(l), .. } if l.injected == 1 && l.committed.len() == 2), "{phases:?}");
        assert_eq!(r.injector.injected(), vec!["Hello world.".to_owned()], "the first sentence, nothing in front of it");
        wait_until(|| r.injector.waiting() == 1).await;
        assert_eq!(r.injector.waiting(), 1, "the queued sentence follows at once");
        let fx = r.engine.stop().unwrap();
        assert!(
            matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, preview: Some(p), .. } if p == "Hello world. How are you. Fine"),
            "{fx:?}"
        );
        // Permits for the second sentence and the tail, whenever they arrive.
        r.injector.release(2);
        let fx = r.run_to_terminal().await;
        let stages: Vec<ProcessingStage> =
            statuses(&fx).iter().filter_map(|p| if let DictationPhase::Processing { stage, .. } = p { Some(*stage) } else { None }).collect();
        assert_eq!(stages, vec![ProcessingStage::Inserting], "finalizing → inserting (the tail), never transcribing / refining: {fx:?}");
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, chars, via, refined, mode, segments, live_error, refine_error, duration_ms, .. } => {
                assert_eq!(text, "Hello world. How are you. Fine");
                assert_eq!(raw_text, text);
                assert_eq!(*chars, text.chars().count());
                assert_eq!(*via, Via::Paste);
                assert!(!*refined && refine_error.is_none(), "no refinement in live_inject");
                assert_eq!(*mode, OutputMode::LiveInject);
                assert_eq!(
                    segments.as_deref(),
                    Some(
                        &[
                            Segment { text: "Hello world.".into(), refined: None, start_ms: 0, end_ms: 200 },
                            Segment { text: "How are you.".into(), refined: None, start_ms: 200, end_ms: 400 },
                            Segment { text: "Fine".into(), refined: None, start_ms: 400, end_ms: 1500 },
                        ][..]
                    )
                );
                assert!(live_error.is_none());
                assert_eq!(*duration_ms, 1500);
            }
            other => panic!("{other:?}"),
        }
        // Regression, 2026-11-23 (the review of 边说边输入): each sentence carried its separator
        // after it, so English text ended in a space and the typed text was not the history's.
        // The separator goes in front of the next sentence now (rule changed on purpose).
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you.", " Fine"].map(String::from), "in order, each after its separator");
        assert_eq!(r.injector.injected().concat(), "Hello world. How are you. Fine", "what was typed is the take's text");
        assert_eq!(r.transcriber.calls(), 0);
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 0);
        assert_eq!(streaming.finishes(), 1);
        let entry = record(&fx).unwrap();
        assert_eq!((entry.mode, entry.refined, entry.segments.as_ref().map(Vec::len)), (OutputMode::LiveInject, false, Some(3)));
        assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Paste, check: None });
        // CJK sentences take no separator.
        let mut r =
            rig_mode(FakeAudio::speech(), FakeTranscriber::ok("x"), None, FakeInjector::paste(), Arc::new(FakeStreaming::script()), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::LiveInject, .. } if text == "你好，世界。今天天气"), "{fx:?}");
        assert_eq!(r.injector.injected(), ["你好，世界。", "今天天气"].map(String::from));
    }

    /// Regression (CI, 2026-09-30): the decode thread sent the tail's partial only after the first
    /// sentence's paste had been counted, the test above stopped before it came, and the failed
    /// assertion hung the run. Held here until after that count, the tail still reaches the
    /// preview the stop carries into `Processing`, and the text.
    #[tokio::test(start_paused = true)]
    async fn regression_live_inject_a_tail_after_the_first_paste_reaches_the_stop_preview() {
        let streaming = Arc::new(english_words().holding(4));
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste().gated(), streaming.clone(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        wait_until(|| r.injector.waiting() == 1).await;
        r.injector.release(1);
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
        assert!(matches!(phases.last().unwrap(), DictationPhase::Listening { live: Some(l), .. } if l.current.is_empty()), "the tail is held: {phases:?}");
        streaming.release_hold();
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1 && l.current == "Fine")).await;
        let fx = r.engine.stop().unwrap();
        assert!(
            matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, preview: Some(p), .. } if p == "Hello world. How are you. Fine"),
            "{fx:?}"
        );
        r.injector.release(2);
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "Hello world. How are you. Fine"), "{fx:?}");
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you.", " Fine"].map(String::from));
    }

    /// `live_inject` when a paste falls back to the clipboard (docs/dictation.md §12): the pasting
    /// stops there, every later sentence (and the tail) is accumulated and written to the clipboard
    /// in one go at the end, and `Done` / the history say so. When that final write does paste
    /// after all, the run is `Done` via paste.
    #[tokio::test(start_paused = true)]
    async fn live_inject_clipboard_fallback_accumulates_the_rest() {
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            None,
            FakeInjector::clipboard(Some("no focused window")),
            english_script(),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, via, mode, segments, .. } => {
                assert_eq!(text, "Hello world. How are you. Fine");
                assert_eq!(*via, Via::Clipboard);
                assert_eq!(*mode, OutputMode::LiveInject);
                assert_eq!(segments.as_ref().map(Vec::len), Some(3));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            r.injector.injected(),
            ["Hello world.", "Hello world. How are you. Fine"].map(String::from),
            "the first attempt, then everything not pasted in one clipboard write"
        );
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Clipboard { reason: "no focused window".into(), code: Some(ClipboardCode::Other) });
        assert_eq!(r.transcriber.calls(), 0);
        // Only the first paste fails over; the final write pastes: `Done` via paste, all text delivered.
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            None,
            FakeInjector::paste().clipboard_once(Some("busy")),
            english_script(),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, text, .. } if text == "Hello world. How are you. Fine"), "{fx:?}");
        assert_eq!(r.injector.injected(), ["Hello world.", "Hello world. How are you. Fine"].map(String::from));
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: None });
        // An injection error works the same way; when the final write fails too the run is `Failed`
        // with the undelivered text, and what was pasted before stays pasted.
        let mut r =
            rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::err("denied").gated(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.engine.stop().unwrap();
        r.injector.release(2);
        let fx = r.run_to_terminal().await;
        assert_eq!(
            phase(&fx),
            &DictationPhase::Failed { code: FailureCode::Inject, message: "inject: denied".into(), text: Some("Hello world. How are you. Fine".into()) }
        );
        assert_eq!(r.injector.injected(), ["Hello world.", "Hello world. How are you. Fine"].map(String::from));
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Failed { reason: "inject: denied".into() });
        assert_eq!(record(&fx).unwrap().mode, OutputMode::LiveInject);
    }

    /// Cancelling a `live_inject` run does not take back what was pasted (docs/dictation.md §12):
    /// `Cancelled.injected_chars` counts the characters of the sentences that reached the
    /// application; a sentence still queued is never injected and nothing is transcribed. A
    /// sentence handed to the injector whose paste had not begun is called off at its gate
    /// (§14.3; before the gate it was pasted after the cancel and not counted), and the run's
    /// session ends aborted.
    #[tokio::test(start_paused = true)]
    async fn live_inject_cancel_keeps_injected_text_and_reports_injected_chars() {
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste().gated(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        wait_until(|| r.injector.waiting() == 1).await;
        r.injector.release(1);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
        wait_until(|| r.injector.waiting() == 1).await;
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::Cancelled { injected_chars: "Hello world.".chars().count() });
        assert!(record(&fx).is_none(), "a cancelled run is not history");
        // The second sentence, held before its paste, finds its gate closed and comes back to a
        // finished run.
        r.injector.release(1);
        r.wait_stops(1).await;
        wait_until(|| r.injector.events().contains(&InsertEvent::Abort)).await;
        r.drain().await;
        assert_eq!(r.engine.status().phase, DictationPhase::Cancelled { injected_chars: 12 }, "the late result changes nothing");
        assert_eq!(r.injector.injected(), ["Hello world."].map(String::from), "the held sentence never reached the application");
        assert_eq!(
            r.injector.events(),
            [InsertEvent::Begin, InsertEvent::Piece("Hello world.".into()), InsertEvent::CalledOff(" How are you.".into()), InsertEvent::Abort]
        );
        assert_eq!(r.transcriber.calls(), 0);
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // Cancelling while `Processing` (the tail pending) reports the same count; other modes report 0.
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 2)).await;
        r.engine.stop().unwrap();
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::Cancelled { injected_chars: 24 });
        r.wait_stops(1).await;
        let mut r = happy();
        r.start_open().await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        r.wait_stops(1).await;
    }

    /// regression: a stream that ended without any text fell back to the whole take with "实时识别
    /// 未得到文本" alone; the reason now carries what the session said about it (docs/dictation.md
    /// §12), in both streaming modes, and the take still gets the whole recording's text.
    #[tokio::test(start_paused = true)]
    async fn regression_an_empty_stream_says_why_in_its_reason() {
        let note = "豆包语音返回了 3 次结果，均不含文字；已发送 1.0 秒音频，最大音量 -20 dB";
        let want = format!("实时识别未得到文本（{note}）");
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            let streaming = Arc::new(FakeStreaming::words(Vec::new(), 4).with_finish_note(note));
            let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), streaming.clone(), mode);
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, live_error: Some(e), .. } if text == FAKE_TRANSCRIPT && *e == want),
                "{mode:?}: {fx:?}"
            );
            assert_eq!(record(&fx).unwrap().live_error.as_deref(), Some(want.as_str()), "{mode:?}");
            assert_eq!((streaming.finishes(), r.transcriber.calls()), (1, 1), "{mode:?}: flushed once, then the whole take");
        }
        assert_eq!(empty_stream_reason(None), "实时识别未得到文本");
        assert_eq!(empty_stream_reason(Some("  ")), "实时识别未得到文本");
    }

    /// Degradation before the first sentence (docs/dictation.md §12): the run becomes a plain whole
    /// take — same transcriber, same refinement, same injected text as `whole_take` — in both
    /// streaming modes, with `Done.mode = whole_take` and the reason in `Done.live_error`. A flush
    /// that fails after the stop falls back the same way.
    #[tokio::test(start_paused = true)]
    async fn regression_degrading_before_the_first_segment_equals_whole_take() {
        // The reference: the same ports in whole_take mode.
        let mut reference = happy();
        reference.start_open().await;
        reference.engine.stop().unwrap();
        let fx = reference.run_to_terminal().await;
        let DictationPhase::Done { text: ref_text, raw_text: ref_raw, refined: ref_refined, via: ref_via, .. } = phase(&fx).clone() else { panic!("{fx:?}") };
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            for (streaming, reason) in
                [(FakeStreaming::failing_open("模型未下载"), "open: asr: 模型未下载"), (FakeStreaming::erroring_after(1), "fake decoder failed")]
            {
                let mut r = rig_mode(
                    FakeAudio::speech(),
                    FakeTranscriber::ok(FAKE_TRANSCRIPT),
                    Some(FakeRefiner::ok("你好，世界。")),
                    FakeInjector::paste(),
                    Arc::new(streaming),
                    mode,
                );
                r.start_open().await;
                assert_eq!(r.engine.current_mode(), mode);
                let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
                assert!(matches!(phases.last().unwrap(), DictationPhase::Listening { live: Some(l), .. } if l.committed.is_empty()), "{phases:?}");
                assert_eq!(r.engine.current_mode(), OutputMode::WholeTake, "{mode:?}: fell back before the first sentence");
                let fx = r.engine.stop().unwrap();
                assert!(
                    matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }),
                    "{mode:?}: a whole take from here: {fx:?}"
                );
                let fx = r.run_to_terminal().await;
                match phase(&fx) {
                    DictationPhase::Done { text, raw_text, refined, via, mode: done_mode, segments, live_error, .. } => {
                        assert_eq!((text, raw_text, refined, via), (&ref_text, &ref_raw, &ref_refined, &ref_via), "{mode:?} / {reason}: same as whole_take");
                        assert_eq!(*done_mode, OutputMode::WholeTake);
                        assert!(segments.is_none());
                        assert_eq!(live_error.as_deref(), Some(reason), "{mode:?}");
                    }
                    other => panic!("{mode:?}: {other:?}"),
                }
                assert_eq!(r.transcriber.calls(), 1, "{mode:?}: the whole take was transcribed once");
                assert_eq!(r.injector.injected(), vec![ref_text.clone()], "{mode:?}: injected once, the whole-take text");
                let entry = record(&fx).unwrap();
                assert_eq!((entry.mode, entry.live_error.as_deref()), (OutputMode::WholeTake, Some(reason)));
            }
        }
        // The flush fails after the stop (`streaming_final`): the recording is still there and goes
        // to the transcriber; the worker's own late flush changes nothing.
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok(FAKE_TRANSCRIPT),
            None,
            FakeInjector::paste(),
            Arc::new(FakeStreaming::script()),
            OutputMode::StreamingFinal,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, .. }));
        assert!(
            r.engine
                .on_internal(Internal::StreamFinished { session: 1, result: Err(DictationError::Asr("flush".into())), before: Receipt::default() })
                .is_empty()
        );
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        let fx = r.run_to_terminal().await;
        assert!(statuses(&fx).iter().any(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. })), "{fx:?}");
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, live_error: Some(e), .. } if text == FAKE_TRANSCRIPT && e == "flush: asr: flush"),
            "{fx:?}"
        );
        assert_eq!(r.transcriber.calls(), 1);
        // A whole take never reports a live error, degraded preview or not.
        let mut r = rig_live(FakeAudio::speech(), Arc::new(FakeStreaming::failing_open("x")), true);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: None, segments: None, .. }), "{fx:?}");
    }

    /// `live_inject` degrading after a sentence was pasted (docs/dictation.md §12): the pasted text
    /// stays, only the audio after the last committed `Segment.end_ms` goes to the whole-take
    /// transcriber, its text is pasted as the last piece, nothing is pasted twice, and `Done`
    /// carries both the mode and the reason. A failing remainder closes with what was pasted.
    #[tokio::test(start_paused = true)]
    async fn regression_degrading_after_a_segment_transcribes_only_the_remainder_and_never_reinjects() {
        // The default script commits `你好，世界。` at 400 ms; the decoder fails on the sixth chunk.
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("剩下的话"),
            Some(FakeRefiner::ok("never")),
            FakeInjector::paste(),
            Arc::new(FakeStreaming::erroring_after(5)),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        let DictationPhase::Listening { live: Some(live), .. } = phases.last().unwrap() else { panic!("{phases:?}") };
        assert_eq!(live.committed, vec![Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 }]);
        assert_eq!(live.degraded.as_deref(), Some("fake decoder failed"));
        assert_eq!(r.engine.current_mode(), OutputMode::LiveInject, "after a sentence the mode is kept");
        wait_until(|| r.injector.injected().len() == 1).await;
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        let stages: Vec<ProcessingStage> =
            statuses(&fx).iter().filter_map(|p| if let DictationPhase::Processing { stage, .. } = p { Some(*stage) } else { None }).collect();
        assert_eq!(stages, vec![ProcessingStage::Transcribing, ProcessingStage::Inserting], "{fx:?}");
        match phase(&fx) {
            DictationPhase::Done { text, via, refined, mode, segments, live_error, .. } => {
                assert_eq!(text, "你好，世界。剩下的话");
                assert_eq!(*via, Via::Paste);
                assert!(!*refined);
                assert_eq!(*mode, OutputMode::LiveInject);
                assert_eq!(
                    segments.as_deref(),
                    Some(
                        &[
                            Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 },
                            Segment { text: "剩下的话".into(), refined: None, start_ms: 400, end_ms: 1500 }
                        ][..]
                    )
                );
                assert_eq!(live_error.as_deref(), Some("fake decoder failed"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.transcriber.calls(), 1);
        assert_eq!(r.transcriber.durations_ms(), vec![1100], "only the audio after 400 ms was transcribed");
        assert_eq!(r.injector.injected(), ["你好，世界。", "剩下的话"].map(String::from), "the first sentence is not pasted again");
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 0);
        let entry = record(&fx).unwrap();
        assert_eq!(
            (entry.mode, entry.live_error.as_deref(), entry.segments.as_ref().map(Vec::len)),
            (OutputMode::LiveInject, Some("fake decoder failed"), Some(2))
        );
        // The remainder's transcription fails: the run closes with what was pasted and says why.
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::err("500"),
            None,
            FakeInjector::paste(),
            Arc::new(FakeStreaming::erroring_after(5)),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::LiveInject, live_error: Some(e), .. } if text == "你好，世界。" && e == "fake decoder failed; 补齐失败：asr: 500"),
            "{fx:?}"
        );
        assert_eq!(r.injector.injected(), vec!["你好，世界。".to_owned()]);
        // A silent remainder is not transcribed at all: the pasted text is the whole result.
        let mut samples: Vec<i16> =
            wav::pcm_data(&crate::dictation::fakes::speech_recording(400).wav).unwrap().as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
        samples.resize(1500 * 16, 0);
        let recording = Recording { wav: wav::encode_pcm16(&samples, 16_000), duration_ms: 1500, sample_rate_hz: 16_000 };
        let mut r = rig_mode(
            FakeAudio::recording(recording),
            FakeTranscriber::ok("never"),
            None,
            FakeInjector::paste(),
            Arc::new(FakeStreaming::erroring_after(5)),
            OutputMode::LiveInject,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::LiveInject, .. } if text == "你好，世界。"), "{fx:?}");
        assert_eq!(r.transcriber.calls(), 0, "silence after the last sentence is not uploaded");
    }

    /// A streaming mode is only effective with the live preview ready (docs/dictation.md §12):
    /// with the preview switched off, the streaming model missing, or no streaming port at all the
    /// run is a whole take (120 s cap, transcriber called, `Done.mode = whole_take`, no live error);
    /// `configure` to a ready configuration makes the next run streaming.
    #[tokio::test(start_paused = true)]
    async fn streaming_modes_fall_back_to_whole_take_when_live_preview_is_not_ready() {
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            // Preview switched off.
            let streaming = Arc::new(FakeStreaming::script());
            let audio = Arc::new(FakeAudio::speech());
            let transcriber = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
            let injector = Arc::new(FakeInjector::paste());
            let (levels_tx, levels) = broadcast::channel(64);
            let ports = DictationPorts { streaming: Some(streaming.clone()), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
            let (engine, rx) = DictationEngine::new(ports, &resolved_mode(mode, false, false), levels_tx);
            let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
            assert_eq!(
                r.engine.effective_output_mode(),
                (OutputMode::WholeTake, Some("live preview is not ready (switched off or streaming model not installed)"))
            );
            r.start_open().await;
            assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
            // docs/dictation.md §22: the length is the settings' (10 minutes by default), in every mode.
            assert_eq!(r.audio.max_durations(), vec![RecordingSettings::default().max_duration()]);
            assert_eq!(r.audio.live_requests(), 0);
            let fx = r.engine.stop().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }));
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, live_error: None, segments: None, .. } if text == FAKE_TRANSCRIPT),
                "{fx:?}"
            );
            assert_eq!(r.transcriber.calls(), 1);
            assert_eq!(streaming.opens(), 0);
            // Switched on and installed: the next run streams.
            r.engine.configure(&resolved_mode(mode, true, false));
            assert_eq!(r.engine.effective_output_mode(), (mode, None));
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
            r.start_open().await;
            assert_eq!(r.engine.current_mode(), mode);
            // docs/dictation.md §22: whole take or streaming, the settings' length.
            let ten_minutes = RecordingSettings::default().max_duration();
            assert_eq!(r.audio.max_durations(), vec![ten_minutes, ten_minutes]);
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(_), .. })).await;
            r.engine.cancel().unwrap();
            r.wait_stops(2).await;
            r.drain().await;
            // Ready by configuration but no streaming port (the phone): whole take too.
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), false);
            r.engine.configure(&resolved_mode(mode, true, false));
            assert_eq!(r.engine.effective_output_mode(), (OutputMode::WholeTake, Some("this shell has no streaming recogniser")));
            r.start_open().await;
            assert_eq!(r.audio.max_durations(), vec![RecordingSettings::default().max_duration()], "the settings' length (§22)");
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: None, .. }), "{fx:?}");
            assert_eq!(r.transcriber.calls(), 1);
        }
        assert_eq!(happy().engine.effective_output_mode(), (OutputMode::WholeTake, None));
    }

    /// docs/dictation.md §30.5: a 试识别 cleans up as the take it stands for would, so it asks for
    /// that take's mode: its scene's where the live preview can serve it (§18.4), else the
    /// settings' effective one.
    #[tokio::test]
    async fn a_takes_output_mode_is_its_scenes_where_it_can_be_served() {
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, _levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(Arc::new(FakeStreaming::script())), ..ports_with(audio, transcriber, None, injector) };
        let (mut engine, _rx) = DictationEngine::new(ports, &resolved_mode(OutputMode::WholeTake, true, false), levels_tx);
        assert_eq!(engine.take_output_mode(None), OutputMode::WholeTake);
        assert_eq!(engine.take_output_mode(Some(OutputMode::LiveInject)), OutputMode::LiveInject);
        engine.configure(&resolved_mode(OutputMode::LiveInject, true, false));
        assert_eq!(engine.take_output_mode(None), OutputMode::LiveInject);
        assert_eq!(engine.take_output_mode(Some(OutputMode::WholeTake)), OutputMode::WholeTake, "the scene's mode wins");
        // The live preview off: neither the settings' streaming mode nor the scene's can run.
        engine.configure(&resolved_mode(OutputMode::LiveInject, false, false));
        assert_eq!(engine.take_output_mode(None), OutputMode::WholeTake);
        assert_eq!(engine.take_output_mode(Some(OutputMode::LiveInject)), OutputMode::WholeTake);
    }

    /// docs/dictation.md §10.10, §12, §18.4: a local model that takes whole recordings only (MedASR)
    /// runs every take whole, in the settings' mode and in a scene's, and says why; the live preview
    /// stays ready for the other models.
    #[tokio::test]
    async fn a_whole_take_only_model_takes_every_mode_whole() {
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).with_medasr().with_installed(FAKE_MEDICAL_MODEL_ID).scan();
        let on = |mode: OutputMode, model: &str| {
            let settings = EngineSettings {
                asr_provider: ProviderId::Local,
                local_model: Some(model.into()),
                local_preview: true,
                output_mode: mode,
                refine_enabled: false,
                ..EngineSettings::default()
            };
            ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &TEST_BUILT_IN, &library)
        };
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, _levels) = broadcast::channel(64);
        let ports = DictationPorts { streaming: Some(Arc::new(FakeStreaming::script())), ..ports_with(audio, transcriber, None, injector) };
        let (mut engine, _rx) = DictationEngine::new(ports, &on(OutputMode::WholeTake, FAKE_MEDICAL_MODEL_ID), levels_tx);
        const WHY: &str = "the local model takes whole recordings only";
        for mode in [OutputMode::WholeTake, OutputMode::StreamingFinal, OutputMode::LiveInject] {
            engine.configure(&on(mode, FAKE_MEDICAL_MODEL_ID));
            let reason = (mode != OutputMode::WholeTake).then_some(WHY);
            assert_eq!(engine.effective_output_mode(), (OutputMode::WholeTake, reason), "{mode:?}");
            for scene in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
                assert_eq!(engine.take_output_mode(Some(scene)), OutputMode::WholeTake, "{mode:?} with a scene's {scene:?}");
            }
        }
        // Another local model streams as asked.
        engine.configure(&on(OutputMode::LiveInject, crate::models::DEFAULT_LOCAL_MODEL_ID));
        assert_eq!(engine.effective_output_mode(), (OutputMode::LiveInject, None));
        assert_eq!(engine.take_output_mode(Some(OutputMode::StreamingFinal)), OutputMode::StreamingFinal);
    }

    // ---------------- vocabulary (docs/dictation.md §16) and script (§17) ----------------

    fn dict_entry(term: &str, heard: &[&str]) -> crate::vocabulary::DictionaryEntry {
        crate::vocabulary::DictionaryEntry {
            id: Uuid::new_v4(),
            term: term.into(),
            heard_as: heard.iter().map(|h| (*h).to_owned()).collect(),
            enabled: true,
            source: crate::vocabulary::EntrySource::Manual,
            created_at_ms: 1,
            updated_at_ms: 1,
        }
    }

    fn vocab_rule(name: &str, kind: crate::vocabulary::RuleKind, pattern: &str, replacement: &str) -> crate::vocabulary::ReplacementRule {
        crate::vocabulary::ReplacementRule {
            id: Uuid::new_v4(),
            name: name.into(),
            kind,
            pattern: pattern.into(),
            replacement: replacement.into(),
            case_sensitive: true,
            enabled: true,
            created_at_ms: 1,
            updated_at_ms: 1,
            source: crate::vocabulary::EntrySource::Manual,
            pending: false,
        }
    }

    fn with_script(script: ChineseScript, refine_enabled: bool) -> ResolvedEngines {
        let settings = EngineSettings { refine_enabled, chinese_script: script, ..EngineSettings::default() };
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    /// docs/dictation.md §30.6: the history says whether the take's recognition got the glossary:
    /// a service that takes it, with enabled terms in the dictionary, does; one that ignores it and
    /// an empty dictionary do not.
    #[tokio::test(start_paused = true)]
    async fn the_history_says_whether_the_glossary_went_to_the_recogniser() {
        for (transcriber, terms, sent) in [
            (FakeTranscriber::ok("原文"), true, true),
            (FakeTranscriber::ok("原文").ignoring_glossary(), true, false),
            (FakeTranscriber::ok("原文"), false, false),
        ] {
            let mut r = rig(FakeAudio::speech(), transcriber, None, FakeInjector::paste(), false);
            if terms {
                r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &[])], &[])));
            }
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert_eq!(record(&fx).unwrap().glossary_sent, Some(sent), "terms {terms}: {fx:?}");
        }
    }

    /// docs/dictation.md §16.3, whole take: the recogniser gets the glossary, the dictionary corrects
    /// the transcript before the refiner (which also gets the glossary), the rules rewrite the
    /// refined text, `raw_text` stays the recogniser's, and the history records what fired.
    #[tokio::test(start_paused = true)]
    async fn vocabulary_runs_dictionary_before_refine_and_rules_after_it() {
        let mut r = rig(
            FakeAudio::speech(),
            FakeTranscriber::ok("我想创建一个谷歌IDR吧"),
            Some(FakeRefiner::ok("我想创建一个 good idea 吧。")),
            FakeInjector::paste(),
            true,
        );
        let good = dict_entry("good idea", &["谷歌IDR"]);
        let rule = vocab_rule("吧", crate::vocabulary::RuleKind::Regex, r"\s*吧。$", "。");
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[good.clone(), dict_entry("Teams", &[])], std::slice::from_ref(&rule))));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, refined, .. } => {
                assert_eq!(text, "我想创建一个 good idea。", "the rule rewrote the refined text");
                assert_eq!(raw_text, "我想创建一个谷歌IDR吧", "raw_text stays what the recogniser said");
                assert!(*refined);
            }
            other => panic!("{other:?}"),
        }
        let glossary = vec!["good idea".to_owned(), "Teams".to_owned()];
        assert_eq!(r.transcriber.glossaries(), vec![glossary.clone()], "the recogniser got the glossary");
        assert_eq!(r.refiner.as_ref().unwrap().inputs(), vec![("我想创建一个good idea吧".to_owned(), glossary)], "the refiner got the corrected text");
        assert_eq!(r.injector.injected(), vec!["我想创建一个 good idea。".to_owned()]);
        let entry = record(&fx).unwrap();
        assert_eq!(
            entry.vocabulary,
            Some(VocabularyHits {
                corrections: vec![crate::vocabulary::VocabularyHit { id: good.id, count: 1 }],
                rules: vec![crate::vocabulary::VocabularyHit { id: rule.id, count: 1 }]
            })
        );
        // Without a refiner the rules work on the corrected text; nothing fired, nothing recorded.
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("谷歌IDR"), None, FakeInjector::paste(), false);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(
            std::slice::from_ref(&good),
            &[vocab_rule("gi", crate::vocabulary::RuleKind::Literal, "good idea", "Good Idea")],
        )));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "Good Idea"), "{fx:?}");
        let mut r = happy();
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().vocabulary, None, "an empty vocabulary records nothing");
        assert_eq!(r.transcriber.glossaries(), vec![Vec::<String>::new()]);
    }

    /// A vocabulary step that fails never costs the take (docs/dictation.md §16.3): a rule that
    /// would blow the text up is skipped with the text as it was; a rule set that empties the text
    /// ends the take as `no_speech`, injecting nothing.
    #[tokio::test(start_paused = true)]
    async fn vocabulary_failures_fall_back_and_an_emptied_text_is_no_speech() {
        let explode = vocab_rule("explode", crate::vocabulary::RuleKind::Literal, "好", &"好".repeat(crate::vocabulary::MAX_REPLACEMENT_CHARS));
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(&"你好".repeat(200)), None, FakeInjector::paste(), false);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[], &[explode])));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if *text == "你好".repeat(200)), "the unmodified text went out");
        assert_eq!(record(&fx).unwrap().vocabulary, None);
        let wipe = vocab_rule("wipe", crate::vocabulary::RuleKind::Regex, "(?s).+", "");
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("嗯"), None, FakeInjector::paste(), false);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[], &[wipe])));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None });
        assert!(r.injector.injected().is_empty() && record(&fx).is_none());
    }

    /// A run keeps the vocabulary it started with (docs/dictation.md §16.3): a change made while it
    /// records applies from the next run on.
    #[tokio::test(start_paused = true)]
    async fn a_run_keeps_the_vocabulary_snapshot_it_started_with() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("沃提普"), None, FakeInjector::paste(), false);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &["沃提普"])], &[])));
        r.start_open().await;
        r.engine.set_vocabulary(Arc::new(Vocabulary::empty()));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "Voltip"), "{fx:?}");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "沃提普"), "{fx:?}");
    }

    /// `live_inject` (docs/dictation.md §16.3): every sentence is corrected and rewritten before it
    /// is pasted; the recogniser's sentences stay in `segments` and `raw_text`, the pasted ones make
    /// `text`, and the hits of all sentences add up in the history.
    #[tokio::test(start_paused = true)]
    async fn live_inject_corrects_and_rewrites_each_sentence_before_pasting_it() {
        let world = dict_entry("World", &["world"]);
        let fine = vocab_rule("fine", crate::vocabulary::RuleKind::Literal, "Fine", "Fine!");
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), english_script(), OutputMode::LiveInject);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(std::slice::from_ref(&world), std::slice::from_ref(&fine))));
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 2)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, segments, mode, .. } => {
                assert_eq!(text, "Hello World. How are you. Fine!");
                assert_eq!(raw_text, "Hello world. How are you. Fine");
                assert_eq!(*mode, OutputMode::LiveInject);
                assert_eq!(segments.as_ref().unwrap().iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["Hello world.", "How are you.", "Fine"]);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.injector.injected(), ["Hello World.", " How are you.", " Fine!"].map(String::from), "each sentence pasted already corrected");
        assert_eq!(written(&fx), [Some("Hello World. How are you. Fine!".to_owned())], "the pill shows them as they were pasted");
        let entry = record(&fx).unwrap();
        assert_eq!(
            entry.vocabulary,
            Some(VocabularyHits {
                corrections: vec![crate::vocabulary::VocabularyHit { id: world.id, count: 1 }],
                rules: vec![crate::vocabulary::VocabularyHit { id: fine.id, count: 1 }]
            })
        );
        // A sentence the rules empty is recorded but not pasted.
        let drop_how = vocab_rule("drop", crate::vocabulary::RuleKind::Literal, "How are you.", "");
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), english_script(), OutputMode::LiveInject);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[], &[drop_how])));
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, segments: Some(s), .. } if text == "Hello world. Fine" && s.len() == 3), "{fx:?}");
        assert_eq!(r.injector.injected(), ["Hello world.", " Fine"].map(String::from));
    }

    /// `streaming_final` (docs/dictation.md §16.3): the joined stream text is corrected before the
    /// refiner and the rules run after it, like a whole take.
    #[tokio::test(start_paused = true)]
    async fn streaming_final_runs_the_vocabulary_on_the_joined_text() {
        let weather = dict_entry("天氣預報", &["天气"]);
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            Some(FakeRefiner::ok("润色后")),
            FakeInjector::paste(),
            Arc::new(FakeStreaming::script()),
            OutputMode::StreamingFinal,
        );
        r.engine.configure(&resolved_mode(OutputMode::StreamingFinal, true, true));
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[weather], &[vocab_rule("r", crate::vocabulary::RuleKind::Literal, "润色后", "终稿")])));
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, raw_text, .. } if text == "终稿" && raw_text == "你好，世界。今天天气"), "{fx:?}");
        let inputs = r.refiner.as_ref().unwrap().inputs();
        assert_eq!(inputs[0].0, "你好，世界。今天天氣預報", "the refiner got the corrected text");
        assert_eq!(inputs[0].1, vec!["天氣預報".to_owned()]);
    }

    /// docs/dictation.md §17: the default local model answers the public zh.wav sample in
    /// Traditional; with the default `simplified` the text that reaches the application (and the
    /// history, raw text included) is Simplified. `as_is` keeps it, `traditional` converts the other
    /// way, and the dictionary matches the chosen script.
    #[tokio::test(start_paused = true)]
    async fn regression_a_traditional_transcript_is_injected_in_simplified_by_default() {
        const TRADITIONAL: &str = "開放時間：早上九點至下午五點。";
        const SIMPLIFIED: &str = "开放时间：早上九点至下午五点。";
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(TRADITIONAL), None, FakeInjector::paste(), false);
        assert_eq!(r.engine.chinese_script, ChineseScript::Simplified, "the default");
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, raw_text, .. } if text == SIMPLIFIED && raw_text == SIMPLIFIED), "{fx:?}");
        assert_eq!(r.injector.injected(), vec![SIMPLIFIED.to_owned()]);
        for (script, heard, expect) in [(ChineseScript::AsIs, TRADITIONAL, TRADITIONAL), (ChineseScript::Traditional, SIMPLIFIED, TRADITIONAL)] {
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(heard), None, FakeInjector::paste(), false);
            r.engine.configure(&with_script(script, false));
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == expect), "{script:?}: {fx:?}");
        }
        // The dictionary is written in Simplified and still matches the Traditional recognition.
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(TRADITIONAL), None, FakeInjector::paste(), false);
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("营业时间", &["开放时间"])], &[])));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "营业时间：早上九点至下午五点。"), "{fx:?}");
    }

    fn with_output(script: ChineseScript, output_language: Option<&str>) -> ResolvedEngines {
        let settings = EngineSettings { chinese_script: script, output_language: output_language.map(str::to_owned), ..EngineSettings::default() };
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    /// regression (docs/dictation.md §17, §21.7): the script was only applied to the recogniser's
    /// text, before the clean-up, so a take the clean-up translated into Chinese (中英互译 of
    /// English speech, or an output language of 中文) reached a Traditional user in Simplified,
    /// the way models write Chinese by default (the research of 2026-12-22 found it in
    /// `run_pipeline`). The clean-up's Chinese now gets the take's script when it was asked to
    /// write Chinese, the dictionary's own spelling of a term excepted; a clean-up following the
    /// speaker keeps what the model wrote (a scene may ask for the other script), and a take
    /// written in another language, or in Japanese, is left as it came.
    #[tokio::test(start_paused = true)]
    async fn regression_a_take_translated_into_chinese_comes_out_in_the_chosen_script() {
        let cases = [
            ("translated into Chinese", ChineseScript::Traditional, Some("zh"), "明天下午三点开会，讨论接口设计。", "明天下午三點開會，討論接口設計。"),
            ("following the speaker, as the model wrote it", ChineseScript::Traditional, None, "我们开会。", "我们开会。"),
            ("into Simplified", ChineseScript::Simplified, Some("zh-tw"), "我們開會。", "我们开会。"),
            ("kept as it is", ChineseScript::AsIs, Some("zh"), "我们開會。", "我们開會。"),
            ("written in English", ChineseScript::Traditional, Some("en"), "Meet at 3 pm in 会议室 2.", "Meet at 3 pm in 会议室 2."),
            ("written in Japanese", ChineseScript::Simplified, None, "明日の会議を開きます。", "明日の会議を開きます。"),
        ];
        for (case, script, output, answer, expect) in cases {
            let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("let's meet"), Some(FakeRefiner::ok(answer)), FakeInjector::paste(), true);
            r.engine.configure(&with_output(script, output));
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { text, refined: true, .. } if text == expect), "{case}: {fx:?}");
            assert_eq!(r.injector.injected(), vec![expect.to_owned()], "{case}");
            assert_eq!(record(&fx).unwrap().raw_text, "let's meet", "{case}: the recognised text is kept");
        }
        // A dictionary term keeps the spelling the user gave it, in the other script too.
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("taipei"), Some(FakeRefiner::ok("我在臺北開會。")), FakeInjector::paste(), true);
        r.engine.configure(&with_output(ChineseScript::Simplified, Some("zh")));
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("臺北", &[])], &[])));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "我在臺北开会。"), "{fx:?}");
    }

    /// docs/dictation.md §21.7 (review 2026-12-22): the output language is the one of the take's
    /// start, like the preset: switched while the take is refined, the history still names the
    /// language the request asked for.
    #[tokio::test]
    async fn the_output_language_of_a_take_is_the_one_it_started_with() {
        let refiner = FakeRefiner::held("We meet tomorrow.");
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("我们明天开会"), Some(refiner), FakeInjector::paste(), true);
        r.engine.configure(&with_output(ChineseScript::Simplified, Some("en")));
        r.start_open().await;
        r.engine.stop().unwrap();
        let held = r.refiner.clone().unwrap();
        wait_until(|| held.waiting() == 1).await;
        r.engine.configure(&with_output(ChineseScript::Simplified, None));
        held.release(1);
        let fx = r.run_to_terminal().await;
        assert_eq!(held.hints()[0].output_language.as_deref(), Some("en"));
        assert_eq!(record(&fx).unwrap().output_language.as_deref(), Some("en"));
    }

    /// docs/dictation.md §21.7: the take's output language goes to the clean-up with its other
    /// hints: the engines' setting, a scene's code instead, or none for a scene that keeps the
    /// speaker's language (`source`). Without a clean-up nothing is translated.
    #[tokio::test(start_paused = true)]
    async fn the_take_asks_the_clean_up_for_its_output_language() {
        use crate::scenes::{OUTPUT_LANGUAGE_SOURCE, SceneOverrides};
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("好"), Some(FakeRefiner::ok("Good.")), FakeInjector::paste(), true);
        r.engine.configure(&with_output(ChineseScript::Simplified, Some("en")));
        let mut asked = Vec::new();
        for overrides in [
            None,
            Some(SceneOverrides { output_language: Some(OUTPUT_LANGUAGE_SOURCE.into()), ..SceneOverrides::default() }),
            Some(SceneOverrides { output_language: Some("ja".into()), ..SceneOverrides::default() }),
            Some(SceneOverrides { refine_preset: Some(PresetId::Builtin(crate::presets::BuiltinPreset::Chat)), ..SceneOverrides::default() }),
        ] {
            let pinned = overrides.map(|o| {
                let scene = scene_with("场景", &["x"], &[], o);
                r.engine.set_scenes(Arc::new(vec![scene.clone()]));
                scene.id
            });
            r.engine.set_pinned_scene(pinned);
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { refined: true, .. }));
            let output = r.refiner.as_ref().unwrap().hints().last().unwrap().output_language.clone();
            assert_eq!(record(&fx).unwrap().output_language, output, "「好」 written in another language: a translation");
            asked.push(output);
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        }
        assert_eq!(asked, [Some("en".to_owned()), None, Some("ja".to_owned()), Some("en".to_owned())]);
        // A take already in the output language was not translated: the history does not say so,
        // and its polish still teaches the dictionary (review 2026-12-22).
        let mut zh = rig(FakeAudio::speech(), FakeTranscriber::ok("发到非书群"), Some(FakeRefiner::ok("发到飞书群。")), FakeInjector::paste(), true);
        zh.engine.configure(&with_output(ChineseScript::Simplified, Some("zh")));
        zh.start_open().await;
        zh.engine.stop().unwrap();
        let fx = zh.run_to_terminal().await;
        assert_eq!(zh.refiner.as_ref().unwrap().hints()[0].output_language.as_deref(), Some("zh"));
        assert_eq!(record(&fx).unwrap().output_language, None, "Chinese written in Chinese");
        // The clean-up off: no request, and the text stays as recognised.
        let mut off = rig(FakeAudio::speech(), FakeTranscriber::ok("好"), Some(FakeRefiner::ok("Good.")), FakeInjector::paste(), false);
        let settings = EngineSettings { refine_enabled: false, output_language: Some("en".into()), ..EngineSettings::default() };
        off.engine.configure(&ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN));
        off.start_open().await;
        off.engine.stop().unwrap();
        let fx = off.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, refined: false, .. } if text == "好"));
        assert_eq!(off.refiner.as_ref().unwrap().calls(), 0);
        assert_eq!(record(&fx).unwrap().output_language, None, "nothing was translated");
    }

    /// docs/dictation.md §17 on the live path: partials, committed sentences and the flush are
    /// converted on the decode thread, so the pill, `live_inject` and `streaming_final` all see the
    /// chosen script.
    #[tokio::test(start_paused = true)]
    async fn streaming_partials_sentences_and_the_flush_come_out_in_the_chosen_script() {
        let traditional = Arc::new(FakeStreaming::words(["開放", "開放時間。", "早上", "早上九點"].map(String::from).to_vec(), 2));
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), traditional, OutputMode::LiveInject);
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        let lives: Vec<LiveText> =
            phases.iter().filter_map(|p| if let DictationPhase::Listening { live: Some(l), .. } = p { Some(l.clone()) } else { None }).collect();
        assert_eq!(lives[0].current, "开放", "the first partial is converted");
        let last = lives.last().unwrap();
        assert_eq!(last.committed.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["开放时间。", "早上九点"]);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "开放时间。早上九点"), "{fx:?}");
        assert_eq!(r.injector.injected(), ["开放时间。", "早上九点"].map(String::from));
    }

    // ---------------- voice edit (docs/dictation.md §19) ----------------

    const SELECTION: &str = "大家好，会议改到周四十点哈";
    const INSTRUCTION: &str = "改的更正式";
    const REWRITE: &str = "各位同事：会议改至周四上午十点。";

    /// A rig whose recogniser hears the instruction, with `injector` playing the foreground
    /// application and `refiner` the LLM; refinement is switched **off** (an edit does not need it).
    fn edit_rig(injector: FakeInjector, refiner: Option<FakeRefiner>) -> Rig {
        rig(FakeAudio::speech(), FakeTranscriber::ok(INSTRUCTION), refiner, injector, false)
    }

    fn personal_llm() -> ResolvedEngines {
        let settings = EngineSettings {
            llm_provider: ProviderId::Custom,
            providers: [(
                ProviderId::Custom,
                ProviderSettings { llm_url: Some("https://llm.test/v1".into()), llm_model: Some("personal".into()), ..Default::default() },
            )]
            .into(),
            ..EngineSettings::default()
        };
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    // Issue #299: even with a personal API, a 2,001-character selection failed before the edit.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_a_personal_long_edit_is_one_request_and_one_copy() {
        let text = format!("{}😀", "字".repeat(MAX_EDIT_SELECTION_CHARS));
        let mut r = edit_rig(FakeInjector::paste().with_selection(&text), Some(FakeRefiner::ok(REWRITE)));
        r.engine.configure(&personal_llm());
        let start = r.start_edit_open(Vec::new()).await;
        assert!(matches!(phase(&start), DictationPhase::Listening { .. }), "{start:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::Other), .. }));
        assert_eq!(r.copies_and_edits(), (1, vec![(text.clone(), INSTRUCTION.into(), Vec::new())]));
        assert_eq!(record(&fx).unwrap().edit.as_ref().unwrap().selection, text);
        assert_eq!(r.injector.clipboard_copies(), [REWRITE]);
        assert!(r.injector.injected().is_empty() && r.engine.take.edit.is_none());
    }

    // Issue #299: a slow rewrite could replace a different selection in the same application.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_a_short_edit_past_thirty_seconds_is_copied() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::slow(REWRITE, Duration::from_secs(31))));
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })).await;
        tokio::time::advance(Duration::from_secs(31)).await;
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, .. }));
        assert!(r.injector.injected().is_empty());
        assert_eq!(r.injector.clipboard_copies(), [REWRITE]);
    }

    // #299: a quick rewrite may cross the 30 s cutoff while a clipboard session waits
    // to paste. The original selection is no longer safe to replace at that point.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_check_the_edit_deadline_again_at_the_paste() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION).gated(), Some(FakeRefiner::ok(REWRITE)));
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        r.until_inserting().await;
        wait_until(|| r.injector.waiting() == 1).await;
        let waiting = r.injector.waiting();
        tokio::time::advance(Duration::from_secs(31)).await;
        r.injector.release(2);
        assert_eq!(waiting, 1, "the session was waiting for the clipboard");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, .. }));
        assert!(r.injector.injected().is_empty());
        assert_eq!(r.injector.clipboard_copies(), [REWRITE]);
    }

    // Issue #299: a cancelled take kept a copy of its selection until the next take.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_cancel_drops_the_pending_selection() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        r.start_edit_open(Vec::new()).await;
        r.engine.cancel().unwrap();
        assert!(r.engine.take.edit.is_none());
        assert!(r.injector.clipboard_copies().is_empty() && r.injector.injected().is_empty());
    }

    // Issue #299: the active LLM can change between the copy at the press and the stop.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_switching_to_builtin_cannot_upload_a_long_selection() {
        let text = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
        let mut r = edit_rig(FakeInjector::paste().with_selection(&text), Some(FakeRefiner::ok(REWRITE)));
        r.engine.configure(&personal_llm());
        let start = r.start_edit_open(Vec::new()).await;
        assert!(matches!(phase(&start), DictationPhase::Listening { .. }));
        let shared = BuiltIn { refine_url: Some("https://llm.test/v1"), ..TEST_BUILT_IN };
        let builtin = ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &shared);
        assert_eq!(builtin.llm_provider, Some(ProviderId::Builtin));
        r.engine.configure(&builtin);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::SelectionTooLong, .. }));
        assert_eq!(r.transcriber.calls(), 0);
        assert!(r.refiner.unwrap().edits().is_empty() && record(&fx).is_none());
        assert!(r.engine.take.edit.is_none() && r.engine.take.recording.is_none());
    }

    // Issue #299: changing the selected service while a long request runs does not reroute it
    // and must not attribute a personal edit to the built-in service in the history.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_an_inflight_edit_keeps_the_provider_that_accepted_it() {
        let text = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
        let mut r = edit_rig(FakeInjector::paste().with_selection(&text), Some(FakeRefiner::slow(REWRITE, Duration::from_secs(1))));
        r.engine.configure(&personal_llm());
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })).await;
        let shared = BuiltIn { refine_url: Some("https://llm.test/v1"), ..TEST_BUILT_IN };
        r.engine.configure(&ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &shared));
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().refine_provider, Some(ProviderId::Custom));
        assert_eq!(r.injector.clipboard_copies(), [REWRITE]);
    }

    // Issue #299: neither a partial edit nor one cancelled during processing may replace the
    // selection or overwrite the clipboard, even when the answer would be copy-only.
    #[tokio::test(start_paused = true)]
    async fn regression_issue_299_a_failed_or_cancelled_long_edit_delivers_nothing() {
        let text = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
        for cancel in [false, true] {
            let client = if cancel { FakeRefiner::slow(REWRITE, Duration::from_secs(5)) } else { FakeRefiner::truncated() };
            let mut r = edit_rig(FakeInjector::paste().with_selection(&text), Some(client));
            r.engine.configure(&personal_llm());
            r.start_edit_open(Vec::new()).await;
            r.engine.stop().unwrap();
            if cancel {
                r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })).await;
                assert!(r.engine.take.edit.is_none(), "the selection belongs only to the pending job");
                let fx = r.engine.cancel().unwrap();
                assert_eq!(phase(&fx), &DictationPhase::CANCELLED);
                tokio::time::advance(Duration::from_secs(6)).await;
                r.drain().await;
            } else {
                let fx = r.run_to_terminal().await;
                assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Refine, .. }));
                assert!(record(&fx).is_none());
            }
            assert_eq!(r.refiner.unwrap().edits().len(), 1);
            assert!(r.injector.clipboard_copies().is_empty() && r.injector.injected().is_empty());
        }
    }

    #[test]
    fn regression_issue_299_debug_output_does_not_echo_selection_or_provider_errors() {
        let copied = Internal::SelectionCopied { session: 1, result: Err(DictationError::Selection("private selection".into())) };
        let failed = Internal::Finished { session: 1, result: Err(DictationError::Refine("private reply".into())) };
        assert!(!format!("{copied:?} {failed:?}").contains("private"));
    }

    impl Rig {
        fn mic_open(&self) -> bool {
            matches!(*self.engine.mic.lock(), Mic::Open(_))
        }

        /// Fold whatever arrives until `cond` holds (bounded by two real seconds): the late device
        /// notifications of a take that already ended (a refused edit releases the device only
        /// once its open came back).
        async fn fold_until(&mut self, cond: impl Fn(&Self) -> bool) {
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while !cond(self) && std::time::Instant::now() < deadline {
                self.settle().await;
                while let Ok(ev) = self.rx.try_recv() {
                    self.engine.on_internal(ev);
                }
                std::thread::sleep(Duration::from_millis(2));
            }
            assert!(cond(self), "condition not reached within two seconds");
        }

        /// The copy is not pending and not in flight any more (or the take has no edit state).
        fn selection_back(&self) -> bool {
            !matches!(self.engine.take.edit.as_ref().map(|e| &e.selection), Some(SelectionState::Pending | SelectionState::Copying))
        }

        /// The edit key's press: `start_edit`, the copy at once (what the runtime does for
        /// `AtPress`), then fold until the microphone is open and the copy is back (the three
        /// notifications arrive in any order) — or the take ended.
        async fn start_edit_open(&mut self, held: Vec<Modifier>) -> Vec<Effect> {
            let fx = self.engine.start_edit(held).unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { .. }), "{fx:?}");
            assert_eq!(self.engine.status().kind, TakeKind::Edit);
            self.engine.capture_selection();
            let mut all = fx;
            while !(self.mic_open() && self.selection_back()) {
                let more = self.next().await;
                let ended = phase_opt(&more).is_some_and(DictationPhase::is_terminal);
                all.extend(more);
                if ended {
                    break;
                }
            }
            all
        }
    }

    /// docs/dictation.md §19 end to end on the fakes: the edit key opens the microphone and copies
    /// the selection with the hotkey's modifiers; the instruction goes through the recogniser (with
    /// the glossary), the script and the dictionary; `Refiner::edit` gets the selection and the
    /// corrected instruction; the injector pastes the rewrite exactly as returned (the replacement
    /// rules never run on it), even with refinement switched off; the history records the kind,
    /// the instruction and the selection.
    #[tokio::test(start_paused = true)]
    async fn edit_take_rewrites_the_selection_by_the_spoken_instruction_and_pastes_the_result() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        let fix = dict_entry("改得", &["改的"]);
        let rule = vocab_rule("周四", crate::vocabulary::RuleKind::Literal, "周四", "星期四");
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[fix.clone(), dict_entry("Voltip", &[])], std::slice::from_ref(&rule))));
        let fx = r.start_edit_open(vec![Modifier::Ctrl, Modifier::Alt]).await;
        assert!(statuses(&fx).iter().all(|p| matches!(p, DictationPhase::Listening { .. })), "{fx:?}");
        assert_eq!(r.injector.copies(), vec![vec![Modifier::Ctrl, Modifier::Alt]], "one copy, with the edit chord's modifiers");
        assert_eq!(r.engine.status().kind, TakeKind::Edit);
        // A second capture is a no-op: the runtime may call it at the press, the key-up and the stop.
        r.engine.capture_selection();
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        let stages: Vec<ProcessingStage> =
            statuses(&fx).iter().filter_map(|p| if let DictationPhase::Processing { stage, .. } = p { Some(*stage) } else { None }).collect();
        assert_eq!(stages, [ProcessingStage::Refining, ProcessingStage::Inserting], "{fx:?}");
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, via, refined, refine_ms, mode, chars, .. } => {
                assert_eq!(text, REWRITE, "the rule for 周四 did not run on the rewrite");
                assert_eq!(raw_text, INSTRUCTION, "raw_text is what the recogniser heard");
                assert_eq!((*via, *refined, *refine_ms, *mode), (Via::Paste, true, Some(FAKE_LATENCY_MS), OutputMode::WholeTake));
                assert_eq!(*chars, REWRITE.chars().count());
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.engine.status().kind, TakeKind::Edit, "the status says which kind of take this was");
        assert_eq!(r.copies_and_edits(), (1, vec![(SELECTION.to_owned(), "改得更正式".to_owned(), vec!["改得".to_owned(), "Voltip".to_owned()])]));
        assert_eq!(r.transcriber.glossaries(), vec![vec!["改得".to_owned(), "Voltip".to_owned()]], "the recogniser got the glossary");
        assert_eq!(r.injector.injected(), vec![REWRITE.to_owned()]);
        assert_eq!(r.refiner.as_ref().unwrap().calls(), 0, "no refine pass on top of the edit");
        let entry = record(&fx).expect("an edit is recorded");
        assert_eq!(entry.kind, TakeKind::Edit);
        assert_eq!(entry.edit, Some(EditRecord { instruction: "改得更正式".into(), selection: SELECTION.into() }));
        assert_eq!((entry.text.as_str(), entry.raw_text.as_str()), (REWRITE, INSTRUCTION));
        assert!(entry.refined && entry.refine_model.as_deref() == Some(FAKE_REFINE_MODEL));
        assert_eq!(entry.preset, None, "an edit runs its instruction, not a preset (§21)");
        assert_eq!(r.engine.status().preset, None);
        assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Paste, check: None });
        assert_eq!(
            entry.vocabulary,
            Some(VocabularyHits { corrections: vec![crate::vocabulary::VocabularyHit { id: fix.id, count: 1 }], rules: Vec::new() }),
            "the dictionary corrected the instruction; no rule fired"
        );
        // The next dictation take is a dictation again.
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        assert_eq!(r.engine.status().kind, TakeKind::Dictation);
        assert!(format!("{:?}", Internal::SelectionCopied { session: 1, result: Ok(Some("秘密".into())) }).contains("chars: Ok(Some(2))"));
        assert!(
            !format!("{:?}", Internal::SelectionCopied { session: 1, result: Ok(Some("秘密".into())) }).contains("秘密"),
            "the selection stays out of the log"
        );
    }

    impl Rig {
        fn copies_and_edits(&self) -> (usize, Vec<(String, String, Vec<String>)>) {
            (self.injector.copies().len(), self.refiner.as_ref().map(|r| r.edits()).unwrap_or_default())
        }
    }

    /// Nothing selected: the take ends as `no_selection` while still listening, before anything is
    /// recognised or sent — the microphone is released, the recogniser and the LLM never run,
    /// nothing is pasted, nothing is recorded.
    #[tokio::test(start_paused = true)]
    async fn regression_no_selection_refuses_the_edit_before_the_recording_is_uploaded() {
        for selection in [None, Some("  \n ")] {
            let injector = match selection {
                Some(blank) => FakeInjector::paste().with_selection(blank),
                None => FakeInjector::paste(),
            };
            let mut r = edit_rig(injector, Some(FakeRefiner::ok(REWRITE)));
            let fx = r.start_edit_open(Vec::new()).await;
            assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::NoSelection, message: "没有选中文本".into(), text: None }, "{selection:?}");
            r.fold_until(|r| r.audio.stops() == 1).await;
            assert_eq!(r.transcriber.calls(), 0, "the instruction is never uploaded");
            assert_eq!(r.copies_and_edits(), (1, Vec::new()));
            assert!(r.injector.injected().is_empty() && record(&fx).is_none());
            assert!(r.engine.stop().unwrap().is_empty(), "the release after the refusal is silent");
            tokio::time::advance(DWELL).await;
            r.drain().await;
            assert_eq!(r.engine.status().phase, DictationPhase::Idle);
        }
    }

    /// No LLM configured: the edit key fails at once (`edit_unavailable`) without opening the
    /// microphone or copying anything.
    #[tokio::test(start_paused = true)]
    async fn an_edit_without_an_llm_fails_at_once_and_never_opens_the_microphone() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), None);
        let fx = r.engine.start_edit(vec![Modifier::Alt]).unwrap();
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::EditUnavailable, message: format!("edit: {EDIT_NEEDS_REFINE}"), text: None });
        assert_eq!((r.engine.status().kind, r.engine.status().session), (TakeKind::Edit, 1));
        r.engine.capture_selection();
        r.settle().await;
        assert!(r.nothing_pending());
        assert_eq!((r.audio.starts(), r.injector.copies().len()), (0, 0));
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // Busy guard: an edit cannot start over a running take either.
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        r.start_edit_open(Vec::new()).await;
        assert_eq!(r.engine.start_edit(Vec::new()).unwrap_err(), DictationError::Busy);
        assert_eq!(r.engine.start().unwrap_err(), DictationError::Busy);
    }

    /// A selection past the limit, or a copy that failed, end the take with their own codes.
    #[tokio::test(start_paused = true)]
    async fn selection_problems_end_the_take_with_their_own_code() {
        let long = "字".repeat(MAX_EDIT_SELECTION_CHARS + 1);
        let mut r = edit_rig(FakeInjector::paste().with_selection(&long), Some(FakeRefiner::ok(REWRITE)));
        let fx = r.start_edit_open(Vec::new()).await;
        assert_eq!(
            phase(&fx),
            &DictationPhase::Failed {
                code: FailureCode::SelectionTooLong,
                message: format!("选中文本过长：{} 字（上限 2000 字）", MAX_EDIT_SELECTION_CHARS + 1),
                text: None
            }
        );
        r.fold_until(|r| r.audio.stops() == 1).await;
        // Exactly at the limit is fine.
        let mut r = edit_rig(FakeInjector::paste().with_selection(&"字".repeat(MAX_EDIT_SELECTION_CHARS)), Some(FakeRefiner::ok(REWRITE)));
        let fx = r.start_edit_open(Vec::new()).await;
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }), "{fx:?}");
        let error = DictationError::Selection("no copy tool on Wayland · GNOME".into());
        let mut r = edit_rig(FakeInjector::paste().with_selection_error(error.clone()), Some(FakeRefiner::ok(REWRITE)));
        let fx = r.start_edit_open(Vec::new()).await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Selection, message: error.to_string(), text: None });
        assert_eq!(r.transcriber.calls(), 0);
    }

    /// `AfterKeyUp` (an X11 session): nothing is copied at the press; a stop that finds the copy not
    /// done yet copies first, and the pipeline waits for it — however long the copy takes.
    #[tokio::test(start_paused = true)]
    async fn after_key_up_the_stop_copies_first_and_the_pipeline_waits_for_the_copy() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION).after_key_up().copy_gated(), Some(FakeRefiner::ok(REWRITE)));
        assert_eq!(r.engine.selection_timing(), SelectionTiming::AfterKeyUp);
        let fx = r.engine.start_edit(vec![Modifier::Alt]).unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }));
        // The runtime does not call capture_selection for AfterKeyUp until the key is up.
        assert!(!r.engine.on_internal(r.rx.recv().await.unwrap()).is_empty(), "ready");
        assert!(r.engine.on_internal(r.rx.recv().await.unwrap()).is_empty(), "the device opened");
        assert!(r.injector.copies().is_empty() && r.injector.copies_waiting() == 0, "no copy at the press");
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { .. }));
        wait_until(|| r.injector.copies_waiting() == 1).await;
        assert!(r.next().await.is_empty(), "the recording is here, the pipeline waits for the selection");
        r.settle().await;
        assert_eq!(r.transcriber.calls(), 0, "nothing is recognised before the selection is known");
        r.injector.release_copies(1);
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == REWRITE), "{fx:?}");
        assert_eq!(r.injector.copies(), vec![vec![Modifier::Alt]]);
    }

    /// Cancel at any point leaves the selection alone: while the copy is in flight (its late answer
    /// is dropped), and while the LLM is working (the pipeline is aborted, nothing is pasted).
    #[tokio::test(start_paused = true)]
    async fn cancel_during_an_edit_never_pastes() {
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION).copy_gated(), Some(FakeRefiner::ok(REWRITE)));
        r.engine.start_edit(Vec::new()).unwrap();
        r.engine.capture_selection();
        wait_until(|| r.injector.copies_waiting() == 1).await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        r.injector.release_copies(1);
        r.drain().await;
        wait_until(|| r.injector.copies().len() == 1).await;
        r.drain().await;
        assert_eq!(r.engine.status().phase, DictationPhase::CANCELLED, "the late copy changes nothing");
        assert!(r.injector.injected().is_empty() && r.transcriber.calls() == 0);
        // While the LLM is rewriting.
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::slow(REWRITE, Duration::from_secs(5))));
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Refining, .. })).await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        tokio::time::advance(Duration::from_secs(10)).await;
        r.drain().await;
        assert!(r.injector.injected().is_empty(), "a cancelled edit never pastes");
        assert_eq!(r.copies_and_edits().1.len(), 1, "the request had gone out");
    }

    /// Everything that goes wrong after the copy leaves the selection untouched: an LLM error, an
    /// empty rewrite, a silent instruction; a failed paste keeps the rewrite for copying and records it.
    #[tokio::test(start_paused = true)]
    async fn edit_failures_leave_the_selection_alone() {
        let cases: Vec<(FakeAudio, FakeRefiner, FakeInjector, DictationPhase)> = vec![
            (
                FakeAudio::speech(),
                FakeRefiner::err("refine answer was cut off at the output limit"),
                FakeInjector::paste(),
                DictationPhase::Failed { code: FailureCode::Refine, message: "refine: refine answer was cut off at the output limit".into(), text: None },
            ),
            (
                FakeAudio::speech(),
                FakeRefiner::ok("  \n"),
                FakeInjector::paste(),
                DictationPhase::Failed { code: FailureCode::Refine, message: "refine: 改写结果为空，选中文本未改动".into(), text: None },
            ),
            (
                FakeAudio::silence(),
                FakeRefiner::ok(REWRITE),
                FakeInjector::paste(),
                DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None },
            ),
            (
                FakeAudio::speech(),
                FakeRefiner::ok(REWRITE),
                FakeInjector::err("denied"),
                DictationPhase::Failed { code: FailureCode::Inject, message: "inject: denied".into(), text: Some(REWRITE.into()) },
            ),
        ];
        for (audio, refiner, injector, expected) in cases {
            let mut r = rig(audio, FakeTranscriber::ok(INSTRUCTION), Some(refiner), injector.with_selection(SELECTION), false);
            r.start_edit_open(Vec::new()).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert_eq!(phase(&fx), &expected);
            let pasted = r.injector.injected();
            match &expected {
                DictationPhase::Failed { code: FailureCode::Inject, .. } => {
                    assert_eq!(pasted, vec![REWRITE.to_owned()], "the paste was attempted");
                    assert!(matches!(record(&fx), Some(HistoryEntry { kind: TakeKind::Edit, outcome: Outcome::Failed { .. }, .. })));
                }
                _ => {
                    assert!(pasted.is_empty(), "{expected:?}: nothing pasted");
                    assert!(record(&fx).is_none(), "{expected:?}: nothing recorded");
                }
            }
        }
        // An empty instruction after the dictionary (a filler the dictionary cannot touch is still
        // text, so only a transcript that is blank reaches here).
        let mut r =
            rig(FakeAudio::speech(), FakeTranscriber::ok("   "), Some(FakeRefiner::ok(REWRITE)), FakeInjector::paste().with_selection(SELECTION), false);
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::NoSpeech, .. }), "{fx:?}");
        assert!(r.refiner.as_ref().unwrap().edits().is_empty());
    }

    /// An edit take is a whole take whatever the output mode, but the live preview still shows the
    /// spoken instruction while listening (docs/dictation.md §19).
    #[tokio::test(start_paused = true)]
    async fn edit_takes_ignore_the_output_mode_and_preview_the_instruction() {
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(INSTRUCTION));
        let refiner = Arc::new(FakeRefiner::ok(REWRITE));
        let injector = Arc::new(FakeInjector::paste().with_selection(SELECTION));
        let (levels_tx, levels) = broadcast::channel(64);
        let streaming = Arc::new(FakeStreaming::script());
        let ports =
            DictationPorts { streaming: Some(streaming.clone()), ..ports_with(audio.clone(), transcriber.clone(), Some(refiner.clone()), injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &resolved_mode(OutputMode::LiveInject, true, false), levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: Some(refiner), injector, levels };
        assert_eq!(r.engine.effective_output_mode().0, OutputMode::LiveInject, "dictation would inject live");
        r.start_edit_open(Vec::new()).await;
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING], "a whole take's cap");
        preview_sentence(&mut r).await;
        assert!(r.injector.injected().is_empty(), "nothing is pasted while listening");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, segments: None, .. } if text == REWRITE), "{fx:?}");
        assert_eq!(r.injector.injected(), vec![REWRITE.to_owned()]);
    }

    /// Wait until the live preview shows its first sentence, unless it already does: it may come
    /// in while the selection is still being copied, and then `start_edit_open` has folded it and
    /// the decode thread has nothing more to send.
    async fn preview_sentence(r: &mut Rig) {
        let sentence = |p: &DictationPhase| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty());
        if !sentence(&r.engine.status().phase) {
            r.phases_until(sentence).await;
        }
    }

    /// Regression (CI, 2026-09-30): the preview's first sentence came in while the selection was
    /// still being copied, `start_edit_open` folded it, and the test then waited for a status the
    /// decode thread would never send; the paused clock stands still while that thread runs, so the
    /// wait did not time out and the run hung. Here the copy is held until the decoder is past the
    /// sentence, the order CI hit.
    #[tokio::test(start_paused = true)]
    async fn regression_an_edit_takes_preview_sentence_before_the_selection_is_back() {
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(INSTRUCTION));
        let refiner = Arc::new(FakeRefiner::ok(REWRITE));
        let injector = Arc::new(FakeInjector::paste().with_selection(SELECTION).copy_gated());
        let (levels_tx, levels) = broadcast::channel(64);
        let streaming = Arc::new(FakeStreaming::script());
        let ports =
            DictationPorts { streaming: Some(streaming.clone()), ..ports_with(audio.clone(), transcriber.clone(), Some(refiner.clone()), injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &resolved_mode(OutputMode::LiveInject, true, false), levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: Some(refiner), injector, levels };
        // The first sentence ends with the fourth word (100 ms of audio each): release the copy
        // once the decoder has had six.
        let (copies, decoder) = (r.injector.clone(), streaming.clone());
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while decoder.feeds() < 6 && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(1));
            }
            copies.release_copies(1);
        });
        r.start_edit_open(Vec::new()).await;
        assert!(
            matches!(&r.engine.status().phase, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty()),
            "the sentence came before the selection: {:?}",
            r.engine.status().phase
        );
        preview_sentence(&mut r).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, segments: None, .. } if text == REWRITE), "{fx:?}");
        assert_eq!(r.injector.injected(), vec![REWRITE.to_owned()]);
    }

    /// A streaming take runs up to ten minutes (docs/dictation.md §12), even when it fell back to
    /// the whole take after starting; a stop that arrives while the device is still opening leaves
    /// no live worker behind, so a streaming mode falls back at once instead of waiting for a flush
    /// that never comes.
    #[tokio::test(start_paused = true)]
    async fn streaming_takes_auto_stop_at_ten_minutes_and_a_workerless_take_falls_back() {
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok(FAKE_TRANSCRIPT),
            None,
            FakeInjector::paste(),
            Arc::new(FakeStreaming::failing_open("x")),
            OutputMode::StreamingFinal,
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        tokio::time::advance(MAX_RECORDING).await;
        r.settle().await;
        assert!(r.nothing_pending(), "no auto-stop at the whole-take cap");
        tokio::time::advance(MAX_RECORDING_STREAMING - MAX_RECORDING).await;
        let fx = r.next().await;
        assert!(matches!(phase(&fx), DictationPhase::Processing { .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, .. }));
        // Quick tap in a streaming mode: stop before the device opened.
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            let streaming = Arc::new(FakeStreaming::script());
            let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste(), streaming.clone(), mode);
            r.engine.start().unwrap();
            let fx = r.engine.stop().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Finalizing, .. }), "{fx:?}");
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, live_error: Some(e), .. } if text == FAKE_TRANSCRIPT && e.contains("device was opening")),
                "{mode:?}: {fx:?}"
            );
            assert_eq!(streaming.opens(), 0, "{mode:?}: no session was ever opened");
            assert_eq!(r.transcriber.calls(), 1);
        }
    }

    // ---------------- home take (docs/dictation.md §36) ----------------

    /// What the recogniser hears in the home tests; the dictionary corrects it to [`COMMAND`].
    const HEARD: &str = "打开朱灯";
    /// The command as it goes to Home Assistant.
    const COMMAND: &str = "打开猪灯";

    /// The user's Home Assistant in the home tests: a placeholder address on the local network.
    fn home_connection() -> crate::home::HomeConnection {
        crate::home::HomeConnection { url: "http://192.168.1.20:8123".into(), token: "eyJ.test-token".into(), pipeline: Some("01hx".into()) }
    }

    fn home_link(home: &Arc<crate::dictation::fakes::FakeHome>) -> HomeLink {
        HomeLink { port: home.clone(), connection: home_connection() }
    }

    /// A rig on `engines` whose microphone plays `audio` and whose recogniser is `transcriber`,
    /// with `home` as the user's Home Assistant and a refiner present: a home take that cleaned up
    /// its command would show in the refiner's calls.
    fn home_rig_with(engines: &ResolvedEngines, audio: FakeAudio, transcriber: FakeTranscriber, home: &Arc<crate::dictation::fakes::FakeHome>) -> Rig {
        let audio = Arc::new(audio);
        let transcriber = Arc::new(transcriber);
        let refiner = Some(Arc::new(FakeRefiner::ok("润色")));
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, levels) = broadcast::channel(64);
        let (mut engine, rx) = DictationEngine::new(ports_with(audio.clone(), transcriber.clone(), refiner.clone(), injector.clone()), engines, levels_tx);
        engine.set_home(Some(home_link(home)));
        Rig { engine, rx, audio, transcriber, refiner, injector, levels }
    }

    /// [`home_rig_with`] on the default engines with clean-up switched on.
    fn home_rig(transcriber: FakeTranscriber, home: &Arc<crate::dictation::fakes::FakeHome>) -> Rig {
        home_rig_with(&resolved(true, None), FakeAudio::speech(), transcriber, home)
    }

    /// The dictionary corrects 朱灯 to 猪灯, a rule would turn 打开 into 开启 (it never runs on a
    /// command), and the dictionary's own term is 猪灯.
    fn home_vocabulary() -> (Vocabulary, crate::vocabulary::DictionaryEntry) {
        let fix = dict_entry("猪灯", &["朱灯"]);
        let rule = vocab_rule("打开", crate::vocabulary::RuleKind::Literal, "打开", "开启");
        (Vocabulary::compile(std::slice::from_ref(&fix), std::slice::from_ref(&rule)), fix)
    }

    impl Rig {
        /// The home key's press: `start_home`, then fold until the microphone is open.
        async fn start_home_open(&mut self) -> Vec<Effect> {
            let fx = self.engine.start_home().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }), "{fx:?}");
            assert_eq!(self.engine.status().kind, TakeKind::Home);
            let mut all = fx;
            while !self.mic_open() {
                all.extend(self.next().await);
            }
            all
        }

        /// One home take from the press to its terminal phase.
        async fn home_take(&mut self) -> Vec<Effect> {
            self.start_home_open().await;
            self.engine.stop().unwrap();
            self.run_to_terminal().await
        }
    }

    /// docs/dictation.md §36 end to end on the fakes: the home key opens the microphone, the
    /// command is recognised with the home term pack in front of the dictionary's terms, corrected by
    /// the dictionary and handed to Home Assistant over the take's connection — no clean-up, no rule,
    /// nothing typed or copied, no history entry, no kept recording, even with the audio cache on —
    /// and Home Assistant's answer ends the take, timed, dwelling like a text.
    #[tokio::test(start_paused = true)]
    async fn a_home_take_hands_the_corrected_command_to_home_assistant_and_records_nothing() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("已打开猪灯").slow(Duration::from_millis(250)));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        let (vocabulary, fix) = home_vocabulary();
        r.engine.set_vocabulary(Arc::new(vocabulary));
        r.engine.set_home_terms(Arc::new(vec!["客厅".into(), "书房灯".into()]));
        r.engine.set_keep_audio(true);
        let fx = r.start_home_open().await;
        assert!(statuses(&fx).iter().all(|p| matches!(p, DictationPhase::Listening { .. })), "{fx:?}");
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, .. }), "{fx:?}");
        let fx = r.run_to_terminal().await;
        let stages: Vec<ProcessingStage> =
            statuses(&fx).iter().filter_map(|p| if let DictationPhase::Processing { stage, .. } = p { Some(*stage) } else { None }).collect();
        assert_eq!(stages, [ProcessingStage::Commanding], "{fx:?}");
        match phase(&fx) {
            DictationPhase::Answered { text, raw_text, duration_ms, asr_ms, answer, timing } => {
                assert_eq!((text.as_str(), raw_text.as_str()), (COMMAND, HEARD), "the dictionary corrected it, the rule did not run");
                assert_eq!((*duration_ms, *asr_ms), (1500, FAKE_LATENCY_MS));
                assert_eq!((&answer.kind, answer.speech.as_deref()), (&crate::home::HomeAnswerKind::ActionDone, Some("已打开猪灯")));
                let timing = timing.as_ref().expect("timed");
                assert_eq!((timing.home_ms, timing.refine_ms, timing.insert_ms), (Some(250), None, 0), "{timing:?}");
            }
            other => panic!("{other:?}"),
        }
        assert!(fx.iter().all(|e| matches!(e, Effect::Status(_))), "no history entry, no kept recording: {fx:?}");
        assert_eq!(r.engine.status().recording, None);
        assert_eq!(r.engine.status().kind, TakeKind::Home);
        assert_eq!(home.requests(), vec![HomeRequest { text: COMMAND.into(), conversation_id: None, pipeline: Some("01hx".into()) }]);
        assert_eq!(home.connections(), vec![home_connection()]);
        assert_eq!(
            r.transcriber.glossaries(),
            vec![vec!["客厅".to_owned(), "书房灯".to_owned(), fix.term.clone()]],
            "the home terms first, the dictionary's after them"
        );
        assert_eq!(r.transcriber.usage_calls(), vec![AsrCall::take(Some(UsageOrigin::ThisDevice))], "billed as a take");
        let refiner = r.refiner.as_ref().unwrap();
        assert_eq!((refiner.calls(), refiner.edits().len()), (0, 0), "never cleaned up");
        assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty(), "nothing typed, nothing copied");
        wait_virtual(&mut r, DWELL_WITH_TEXT - Duration::from_millis(1)).await;
        assert!(r.nothing_pending(), "an answer carried out dwells like a text");
        tokio::time::advance(Duration::from_millis(1)).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // The next dictation is a dictation again, with the dictionary's glossary alone.
        r.start_open().await;
        assert_eq!(r.engine.status().kind, TakeKind::Dictation);
        r.engine.stop().unwrap();
        r.run_to_terminal().await;
        assert_eq!(r.transcriber.glossaries()[1], vec![fix.term.clone()], "the home terms are a home take's only");
        assert_eq!(home.requests().len(), 1, "a dictation goes nowhere near Home Assistant");
    }

    /// The command and Home Assistant's words never reach a log line: the notification and the
    /// outcome show lengths and the kind of the answer.
    #[test]
    fn a_home_answer_reaches_the_log_by_length_and_kind() {
        let answer = crate::home::HomeAnswer {
            kind: crate::home::HomeAnswerKind::QueryAnswer,
            speech: Some("客厅温度 23 度".into()),
            success: Vec::new(),
            failed: Vec::new(),
            continue_conversation: false,
        };
        let outcome = HomeTakeOutcome {
            raw_text: "客厅温度是多少".into(),
            text: "客厅温度是多少".into(),
            asr_ms: 40,
            glossary_sent: true,
            outcome: HomeOutcome { answer, conversation_id: Some("01j0".into()), latency_ms: 300 },
        };
        let shown = format!("{:?}", Internal::HomeAnswered { session: 4, result: Ok(Box::new(outcome)) });
        assert!(!shown.contains("客厅") && !shown.contains("23") && !shown.contains("01j0"), "{shown}");
        assert!(shown.contains("chars: 7") && shown.contains("\"query_answer\"") && shown.contains("glossary_sent: true"), "{shown}");
    }

    /// No Home Assistant set up: the home key fails at once (`home_unavailable`) without opening
    /// the microphone or asking anything; a link removed again refuses the same way, and a home
    /// take cannot start over a running take.
    #[tokio::test(start_paused = true)]
    async fn a_home_take_without_home_assistant_fails_at_once_and_never_opens_the_microphone() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(HEARD), None, FakeInjector::paste(), false);
        let refused = DictationPhase::Failed { code: FailureCode::HomeUnavailable, message: format!("home: {HOME_NEEDS_SETUP}"), text: None };
        assert_eq!(phase(&r.engine.start_home().unwrap()), &refused);
        assert_eq!((r.engine.status().kind, r.engine.status().session), (TakeKind::Home, 1));
        r.settle().await;
        assert!(r.nothing_pending());
        assert_eq!((r.audio.starts(), r.transcriber.calls()), (0, 0));
        assert!(r.engine.stop().unwrap().is_empty(), "the release after the refusal is silent");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "it dwells like a failure without text");
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("好"));
        r.engine.set_home(Some(home_link(&home)));
        r.engine.set_home(None);
        assert_eq!(phase(&r.engine.start_home().unwrap()), &refused, "a link removed again refuses too");
        assert_eq!(r.audio.starts(), 0);
        // Busy guard: a home take cannot start over a running take, nor anything over it.
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        r.start_open().await;
        assert_eq!(r.engine.start_home().unwrap_err(), DictationError::Busy);
        r.engine.cancel().unwrap();
        r.drain().await;
        r.start_home_open().await;
        assert_eq!(r.engine.start().unwrap_err(), DictationError::Busy);
        assert_eq!(r.engine.start_edit(Vec::new()).unwrap_err(), DictationError::Busy);
        assert_eq!(r.engine.start_home().unwrap_err(), DictationError::Busy);
        // An answer for a take that is over, or for one that is still listening, changes nothing.
        let late = |session| Internal::HomeAnswered { session, result: Err(DictationError::Home(HomeError::new(HomeFailure::Unreachable))) };
        let session = r.engine.status().session;
        assert!(r.engine.on_internal(late(session - 1)).is_empty(), "an earlier take's");
        assert!(r.engine.on_internal(late(session)).is_empty(), "this take is still listening");
        assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
    }

    /// docs/dictation.md §36: a home take asks no foreground probe and runs with no scene — not the
    /// one the application in front would match, not the pinned one — and its device opens at
    /// once.
    #[tokio::test(start_paused = true)]
    async fn a_home_take_asks_no_probe_and_runs_with_no_scene() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("好"));
        let english = crate::scenes::SceneOverrides { language: Some("en".into()), refine_enabled: Some(true), ..Default::default() };
        let scene = scene_with("英文", &["notepad"], &[], english);
        let probe = notepad();
        let mut r = rig_probed_with(probe.clone(), FakeTranscriber::ok(HEARD), None, None, &resolved(false, Some("zh")), FakeInjector::paste());
        r.engine.set_home(Some(home_link(&home)));
        r.engine.set_scenes(Arc::new(vec![scene.clone()]));
        let fx = r.home_take().await;
        assert!(matches!(phase(&fx), DictationPhase::Answered { .. }), "{fx:?}");
        assert_eq!(probe.calls(), 0, "the application in front is not asked");
        assert_eq!(r.engine.status().context, None);
        assert_eq!(r.transcriber.languages(), vec![Some("zh".to_owned())], "the settings' language, not the scene's");
        // Without a probe the pinned scene applies to a dictation only.
        let mut r = home_rig_with(&resolved(false, Some("zh")), FakeAudio::speech(), FakeTranscriber::ok(HEARD), &home);
        r.engine.set_scenes(Arc::new(vec![scene.clone()]));
        r.engine.set_pinned_scene(Some(scene.id));
        r.home_take().await;
        assert_eq!(r.transcriber.languages(), vec![Some("zh".to_owned())], "no pinned scene for a home take");
        assert!(r.refiner.as_ref().unwrap().inputs().is_empty(), "the scene's clean-up does not apply either");
    }

    /// docs/dictation.md §36 (14a): the home terms go where the dictionary's go — in front of them
    /// in the glossary a recogniser that takes one is sent (`glossary_sent`); an on-device model
    /// takes none, and its command is corrected by the dictionary as before.
    #[tokio::test(start_paused = true)]
    async fn the_home_terms_lead_the_glossary_of_a_recogniser_that_takes_one() {
        let (vocabulary, fix) = home_vocabulary();
        for (transcriber, sent) in [(FakeTranscriber::ok(HEARD), true), (FakeTranscriber::ok(HEARD).ignoring_glossary(), false)] {
            let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("好"));
            let mut r = home_rig(transcriber, &home);
            r.engine.set_vocabulary(Arc::new(vocabulary.clone()));
            r.engine.set_home_terms(Arc::new(vec!["猪灯".into(), "客厅".into()]));
            r.start_home_open().await;
            r.engine.stop().unwrap();
            let answered = loop {
                let ev = tokio::time::timeout(Duration::from_secs(30), r.rx.recv()).await.unwrap().unwrap();
                if let Internal::HomeAnswered { result: Ok(outcome), .. } = &ev {
                    break (outcome.glossary_sent, outcome.text.clone());
                }
                r.engine.on_internal(ev);
            };
            assert_eq!(answered, (sent, COMMAND.to_owned()), "sent: {sent}");
            assert_eq!(r.transcriber.glossaries(), vec![vec!["猪灯".to_owned(), "客厅".to_owned()]], "the dictionary's 猪灯 once, in front");
            assert_eq!(home.requests()[0].text, COMMAND);
            assert_eq!(fix.term, "猪灯");
        }
        // Without names synced, the glossary is the dictionary's.
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("好"));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        r.engine.set_vocabulary(Arc::new(vocabulary));
        r.home_take().await;
        assert_eq!(r.transcriber.glossaries(), vec![vec!["猪灯".to_owned()]]);
    }

    /// A home take is a whole take whatever the output mode, with a voice edit's cap, and the live
    /// preview still shows the spoken command while listening; nothing is typed.
    #[tokio::test(start_paused = true)]
    async fn home_takes_ignore_the_output_mode_and_preview_the_command() {
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(HEARD));
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, levels) = broadcast::channel(64);
        let streaming = Arc::new(FakeStreaming::script());
        let ports = DictationPorts { streaming: Some(streaming.clone()), ..ports_with(audio.clone(), transcriber.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &resolved_mode(OutputMode::LiveInject, true, false), levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber, refiner: None, injector, levels };
        let home = Arc::new(crate::dictation::fakes::FakeHome::query_answer("客厅 23 度"));
        r.engine.set_home(Some(home_link(&home)));
        assert_eq!(r.engine.effective_output_mode().0, OutputMode::LiveInject, "a dictation would type as it is spoken");
        r.start_home_open().await;
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING], "a voice edit's cap");
        preview_sentence(&mut r).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Answered { answer, .. } if answer.kind == crate::home::HomeAnswerKind::QueryAnswer), "{fx:?}");
        assert!(r.injector.injected().is_empty(), "nothing typed");
        assert_eq!(home.requests().len(), 1);
    }

    /// docs/dictation.md §36 (9): a cancel before the command goes out ends the take and sends
    /// nothing; once it went out the cancel is too late — the device may have acted — and Home
    /// Assistant's answer shows as usual.
    #[tokio::test(start_paused = true)]
    async fn a_cancel_before_the_command_goes_out_sends_nothing_and_one_after_it_shows_the_answer() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("已打开猪灯"));
        let mut r = home_rig(FakeTranscriber::slow(HEARD, Duration::from_secs(5)), &home);
        r.start_home_open().await;
        r.engine.stop().unwrap();
        assert!(r.next().await.is_empty(), "the recording is here and goes to the recogniser");
        wait_until(|| r.transcriber.calls() == 1).await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED, "still recognising");
        tokio::time::advance(Duration::from_secs(10)).await;
        r.settle().await;
        let mut after = Vec::new();
        while let Ok(ev) = r.rx.try_recv() {
            after.extend(r.engine.on_internal(ev));
        }
        assert_eq!(statuses(&after), [&DictationPhase::Idle], "only the cancel's dwell ends: no answer, no failure");
        assert!(home.requests().is_empty(), "nothing went out");

        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("已打开猪灯").slow(Duration::from_secs(5)));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        r.start_home_open().await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Commanding, .. })).await;
        wait_until(|| home.requests().len() == 1).await;
        assert!(r.engine.cancel().unwrap().is_empty(), "too late: the command is with Home Assistant");
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Answered { text, .. } if text == HEARD), "the answer shows: {fx:?}");
        assert_eq!(home.requests().len(), 1);
    }

    /// regression: a cancel while Home Assistant's client connected and signed in — the command not
    /// yet sent — was too late. The take claimed its gate before `run_intent`, and the client opens
    /// TCP, TLS and the WebSocket and signs in (up to 5 s + 5 s) before it sends
    /// `assist_pipeline/run`: Esc in that window left 「正在交给 Home Assistant…」 on screen, then the
    /// command went out and the device acted (code review of the home take, 2026-11-29). Until the
    /// command is sent the cancel wins: `Cancelled`, nothing sent, no answer.
    #[tokio::test(start_paused = true)]
    async fn regression_a_cancel_while_home_assistant_is_being_connected_to_sends_nothing() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("已打开猪灯").slow_to_connect(Duration::from_secs(5)));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        r.start_home_open().await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Commanding, .. })).await;
        wait_until(|| home.connecting() == 1).await;
        assert_eq!(home.connecting(), 1, "the client is connecting and signing in");
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase_opt(&fx), Some(&DictationPhase::CANCELLED), "nothing has gone out yet: the cancel wins, it is not too late");
        r.settle().await;
        assert_eq!(home.connecting(), 0, "the cancel ended the job at once: the connection went with it before it could finish");
        assert_eq!(home.called_off(), 0, "the client was never asked: the job was gone before it signed in");
        tokio::time::advance(Duration::from_secs(10)).await;
        r.settle().await;
        let mut after = Vec::new();
        while let Ok(ev) = r.rx.try_recv() {
            after.extend(r.engine.on_internal(ev));
        }
        assert_eq!(statuses(&after), [&DictationPhase::Idle], "only the cancel's dwell ends: no answer, no failure");
        assert!(home.requests().is_empty(), "the command never went out");
        assert_eq!(home.connecting(), 0, "the connection went with the take");
    }

    /// The gate closed by a cancel keeps the command in: the client, connected and signed in, asks
    /// whether it may send it and is told no; the job sends nothing and reports nothing after the
    /// stage (the engine has moved on).
    #[tokio::test(start_paused = true)]
    async fn a_command_whose_cancel_came_first_never_goes_out() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::action_done("好"));
        let (tx, mut rx) = mpsc::channel(8);
        let gate = InsertGate::new();
        assert_eq!(gate.cancel(), GateCancel::Cancelled);
        let job = HomeJob {
            session: 3,
            wav: crate::dictation::fakes::speech_recording(1500).wav,
            language: None,
            transcriber: Arc::new(FakeTranscriber::ok(HEARD)),
            vocabulary: Arc::new(Vocabulary::empty()),
            script: ChineseScript::default(),
            origin: UsageOrigin::ThisDevice,
            link: home_link(&home),
            conversation_id: None,
            gate,
            tx,
        };
        run_home(job).await;
        assert!(matches!(rx.recv().await, Some(Internal::Stage { session: 3, stage: ProcessingStage::Commanding, .. })));
        assert!(rx.recv().await.is_none(), "no answer follows");
        assert!(home.requests().is_empty(), "nothing went out");
        assert_eq!(home.called_off(), 1, "the client asked right before sending, and the gate said no");
    }

    /// A failed request is `home` by its kind, a failure before it ends as any take's does — the
    /// recognition, no speech, a blank command — and none of them types, copies or records
    /// anything; Home Assistant's own 「没听懂」 is an answer, not a failure.
    #[tokio::test(start_paused = true)]
    async fn home_failures_end_the_take_by_kind_and_type_nothing() {
        use crate::dictation::fakes::FakeHome;
        let failed = |error: HomeError| {
            let message = DictationError::Home(error).to_string();
            DictationPhase::Failed { code: FailureCode::Home, message, text: None }
        };
        let cases: Vec<(FakeAudio, FakeTranscriber, FakeHome, DictationPhase, usize)> = vec![
            (
                FakeAudio::speech(),
                FakeTranscriber::ok(HEARD),
                FakeHome::failing(HomeError::new(HomeFailure::Unreachable)),
                DictationPhase::Failed { code: FailureCode::Home, message: "home: 连不上 Home Assistant".into(), text: None },
                1,
            ),
            (
                FakeAudio::speech(),
                FakeTranscriber::ok(HEARD),
                FakeHome::failing(HomeError::new(HomeFailure::Auth).with_detail("auth_invalid")),
                DictationPhase::Failed { code: FailureCode::Home, message: "home: Home Assistant 拒绝了令牌：auth_invalid".into(), text: None },
                1,
            ),
            (
                FakeAudio::speech(),
                FakeTranscriber::ok(HEARD),
                FakeHome::failing(HomeError::new(HomeFailure::Timeout)),
                failed(HomeError::new(HomeFailure::Timeout)),
                1,
            ),
            (
                FakeAudio::speech(),
                FakeTranscriber::err("503 service unavailable"),
                FakeHome::action_done("好"),
                DictationPhase::Failed { code: FailureCode::Asr, message: "asr: 503 service unavailable".into(), text: None },
                0,
            ),
            (
                FakeAudio::silence(),
                FakeTranscriber::ok(HEARD),
                FakeHome::action_done("好"),
                DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None },
                0,
            ),
            (
                FakeAudio::speech(),
                FakeTranscriber::ok("  \n"),
                FakeHome::action_done("好"),
                DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None },
                0,
            ),
        ];
        for (audio, transcriber, home, expected, sent) in cases {
            let home = Arc::new(home);
            let mut r = home_rig_with(&resolved(true, None), audio, transcriber, &home);
            let fx = r.home_take().await;
            assert_eq!(phase(&fx), &expected);
            assert_eq!(home.requests().len(), sent, "{expected:?}");
            assert!(record(&fx).is_none(), "{expected:?}: nothing recorded");
            assert!(r.injector.injected().is_empty() && r.injector.clipboard_copies().is_empty(), "{expected:?}");
        }
        let home = Arc::new(FakeHome::error_answer("no_intent_match", "抱歉，我不明白"));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        let fx = r.home_take().await;
        match phase(&fx) {
            DictationPhase::Answered { answer, .. } => {
                assert_eq!(answer.kind, crate::home::HomeAnswerKind::Error { code: "no_intent_match".into() });
                assert_eq!(answer.speech.as_deref(), Some("抱歉，我不明白"));
            }
            other => panic!("{other:?}"),
        }
    }

    /// docs/dictation.md §36 (10b): whatever Home Assistant's client does, the engine gives up on the
    /// command after [`HOME_DEADLINE`]: a timeout, the same failure as the client's own.
    #[tokio::test(start_paused = true)]
    async fn a_home_take_gives_up_on_home_assistant_after_its_deadline() {
        let home = Arc::new(crate::dictation::fakes::FakeHome::never());
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        r.start_home_open().await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Commanding, .. })).await;
        wait_until(|| home.requests().len() == 1).await;
        tokio::time::advance(HOME_DEADLINE - Duration::from_millis(1)).await;
        r.settle().await;
        assert!(r.nothing_pending(), "not before the deadline");
        tokio::time::advance(Duration::from_millis(1)).await;
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Failed { code: FailureCode::Home, message: "home: Home Assistant 没有及时回应".into(), text: None });
    }

    /// docs/dictation.md §36 (8): the conversation of Home Assistant's last answer goes with the
    /// next home take for five minutes, and no longer; an answer without one ends it, and another
    /// connection starts afresh — even when it changed while the command was out. The same
    /// connection handed in again keeps it.
    #[tokio::test(start_paused = true)]
    async fn the_conversation_is_carried_on_for_five_minutes_and_starts_afresh_on_another_connection() {
        use crate::dictation::fakes::{FAKE_CONVERSATION_ID, FakeHome};
        let carried = |home: &FakeHome| home.requests().iter().map(|r| r.conversation_id.clone()).collect::<Vec<_>>();
        let home = Arc::new(FakeHome::query_answer("要打开哪个灯？"));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &home);
        let ongoing = Some(FAKE_CONVERSATION_ID.to_owned());
        r.home_take().await;
        tokio::time::advance(HOME_CONVERSATION_KEEP - Duration::from_secs(10)).await;
        r.home_take().await;
        assert_eq!(carried(&home), [None, ongoing.clone()], "within five minutes");
        tokio::time::advance(HOME_CONVERSATION_KEEP + Duration::from_secs(1)).await;
        r.home_take().await;
        assert_eq!(carried(&home)[2], None, "five minutes after the last answer");
        r.engine.set_home(Some(home_link(&home)));
        r.home_take().await;
        assert_eq!(carried(&home)[3], ongoing, "the same connection keeps the conversation");
        let other = crate::home::HomeConnection { token: "eyJ.another-token".into(), ..home_connection() };
        r.engine.set_home(Some(HomeLink { port: home.clone(), connection: other.clone() }));
        r.home_take().await;
        assert_eq!(carried(&home)[4], None, "another token, another conversation");
        assert_eq!(home.connections()[4], other);

        // An answer that belongs to no conversation ends it.
        let quiet = Arc::new(FakeHome::action_done("好").with_conversation(None));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &quiet);
        r.engine.home_conversation = Some(("01j0".into(), tokio::time::Instant::now()));
        r.home_take().await;
        r.home_take().await;
        assert_eq!(carried(&quiet), [Some("01j0".to_owned()), None]);

        // The connection changed while the command was out: its answer starts nothing on the new one.
        let slow = Arc::new(FakeHome::query_answer("要打开哪个灯？").slow(Duration::from_secs(2)));
        let mut r = home_rig(FakeTranscriber::ok(HEARD), &slow);
        r.start_home_open().await;
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Commanding, .. })).await;
        r.engine.set_home(Some(HomeLink { port: slow.clone(), connection: other.clone() }));
        assert!(matches!(phase(&r.run_to_terminal().await), DictationPhase::Answered { .. }));
        r.home_take().await;
        assert_eq!(carried(&slow), [None, None]);
        assert_eq!(slow.connections(), [home_connection(), other], "a take keeps the link it started with");
    }

    // ---------------- scenes and context (docs/dictation.md §18) ----------------

    fn scene_with(name: &str, apps: &[&str], keywords: &[&str], overrides: crate::scenes::SceneOverrides) -> Scene {
        let draft = crate::scenes::SceneDraft {
            name: name.into(),
            enabled: true,
            matching: crate::scenes::SceneMatch {
                apps: apps.iter().map(|a| (*a).to_owned()).collect(),
                title_contains: keywords.iter().map(|k| (*k).to_owned()).collect(),
            },
            overrides,
        };
        let d = crate::scenes::validate_scene_draft(&draft).unwrap();
        Scene {
            id: Uuid::new_v4(),
            name: d.name,
            enabled: d.enabled,
            matching: d.matching,
            overrides: d.overrides,
            created_at_ms: 1,
            updated_at_ms: 1,
            builtin: None,
        }
    }

    /// A rig with `probe` plugged in (and optionally a streaming recogniser), on `engines`.
    fn rig_probed(
        probe: Arc<FakeProbe>,
        transcriber: FakeTranscriber,
        refiner: Option<FakeRefiner>,
        streaming: Option<Arc<FakeStreaming>>,
        engines: &ResolvedEngines,
    ) -> Rig {
        rig_probed_with(probe, transcriber, refiner, streaming, engines, FakeInjector::paste())
    }

    /// [`rig_probed`] over an explicit injector (a voice edit's foreground selection, §19).
    fn rig_probed_with(
        probe: Arc<FakeProbe>,
        transcriber: FakeTranscriber,
        refiner: Option<FakeRefiner>,
        streaming: Option<Arc<FakeStreaming>>,
        engines: &ResolvedEngines,
        injector: FakeInjector,
    ) -> Rig {
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(transcriber);
        let refiner = refiner.map(Arc::new);
        let injector = Arc::new(injector);
        let (levels_tx, levels) = broadcast::channel(64);
        let streaming = streaming.map(|s| s as Arc<dyn StreamingTranscriber>);
        let ports = DictationPorts { streaming, probe: Some(probe), ..ports_with(audio.clone(), transcriber.clone(), refiner.clone(), injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, engines, levels_tx);
        Rig { engine, rx, audio, transcriber, refiner, injector, levels }
    }

    fn status_of(effects: &[Effect]) -> &DictationStatus {
        match effects.iter().rev().find_map(|e| if let Effect::Status(s) = e { Some(s.as_ref()) } else { None }) {
            Some(s) => s,
            None => panic!("no status effect in {effects:?}"),
        }
    }

    fn app_ref(id: &str, name: &str) -> AppRef {
        AppRef { id: id.into(), name: name.into() }
    }

    impl Rig {
        /// `start()` with a probe: `Listening` at once without a context, then the probe's answer
        /// (returned: a status with the context when it named an app, nothing otherwise) and the
        /// device (`ready`, then the silent open) in whichever order they come — the device opens
        /// while the probe runs unless a scene may change the output mode (docs/dictation.md §30.2;
        /// the order itself is pinned by the tests of §30.2).
        async fn start_probed(&mut self) -> Vec<Effect> {
            let fx = self.engine.start().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }), "{fx:?}");
            assert!(status_of(&fx).context.is_none(), "no context before the probe answered");
            let (mut context, mut ready, mut opened) = (None, false, false);
            while context.is_none() || !ready || !opened {
                let ev =
                    tokio::time::timeout(Duration::from_secs(30), self.rx.recv()).await.expect("internal event within 30 s (virtual)").expect("engine alive");
                match ev {
                    Internal::Context { .. } => context = Some(self.engine.on_internal(ev)),
                    Internal::CaptureReady { .. } => {
                        let fx = self.engine.on_internal(ev);
                        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: true, .. }), "{fx:?}");
                        ready = true;
                    }
                    Internal::CaptureStarted { .. } => {
                        assert!(self.engine.on_internal(ev).is_empty(), "a successful open reports no new status");
                        opened = true;
                    }
                    other => panic!("unexpected notification while starting: {other:?}"),
                }
            }
            context.unwrap_or_default()
        }
    }

    /// docs/dictation.md §19.2: a terminal's selection is program output, nothing a rewrite can
    /// replace. The copy waits for the probe; when the probe names a terminal of the host's table
    /// the take fails as `edit_in_terminal` with no copy chord sent,
    /// the microphone never opened and nothing recorded — `windowsterminal` under the Windows
    /// table, `gnome-terminal-server` under the Linux one. The same take in an editor copies right
    /// after the answer, and a probe that names nothing lets the copy through as before.
    #[tokio::test(start_paused = true)]
    async fn regression_an_edit_in_a_terminal_is_refused_before_any_key_or_microphone() {
        use voltip_platform::{HostOs, foreground::is_terminal};
        let table = |os: HostOs| move |id: &str| is_terminal(os, id);
        let rig = |os: HostOs, probe: &Arc<FakeProbe>| {
            rig_probed_with(
                probe.clone(),
                FakeTranscriber::ok(INSTRUCTION),
                Some(FakeRefiner::ok(REWRITE)),
                None,
                &resolved(true, None),
                FakeInjector::paste().with_selection(SELECTION).with_terminals(table(os)),
            )
        };
        for (os, id, name) in [(HostOs::Windows, "WindowsTerminal.exe", "WindowsTerminal"), (HostOs::Linux, "gnome-terminal-server", "Gnome-terminal")] {
            let probe = Arc::new(FakeProbe::app(id, name, Some("~/src — cargo build")));
            let mut r = rig(os, &probe);
            let fx = r.engine.start_edit(vec![Modifier::Ctrl, Modifier::Alt]).unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }), "{fx:?}");
            // The runtime asks for the copy at the press; it waits for the probe.
            r.engine.capture_selection();
            assert!(r.injector.copies().is_empty(), "{id}: no copy chord before the probe answered");
            let fx = r.next().await;
            match phase(&fx) {
                DictationPhase::Failed { code: FailureCode::EditInTerminal, message, text: None } => {
                    assert_eq!(message, "终端里不支持语音编辑：终端里的选区不能被替换");
                }
                other => panic!("{id}: {other:?}"),
            }
            assert_eq!(r.engine.status().kind, TakeKind::Edit);
            assert!(record(&fx).is_none(), "{id}: nothing recorded");
            // Nothing follows: no capture, no copy, no late notification.
            r.settle().await;
            assert!(r.rx.try_recv().is_err(), "{id}: the take is over");
            assert!(r.injector.copies().is_empty(), "{id}: no copy chord was sent");
            assert_eq!(r.audio.starts(), 0, "{id}: the microphone never opened");
            assert!(r.refiner.as_ref().unwrap().edits().is_empty() && r.transcriber.calls() == 0);
            assert_eq!(probe.calls(), 1);
            // A stop that came before the answer is refused the same way.
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
            r.engine.start_edit(Vec::new()).unwrap();
            r.engine.capture_selection();
            r.engine.stop().unwrap();
            let fx = r.next().await;
            assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::EditInTerminal, .. }), "{id}: {fx:?}");
            r.settle().await;
            assert!(r.injector.copies().is_empty() && r.audio.starts() == 0, "{id}: still no key and no microphone");
        }
        // An editor: the copy goes out once the probe answered, then the take runs as usual.
        let probe = Arc::new(FakeProbe::app("Code.exe", "Code", None));
        let mut r = rig(HostOs::Windows, &probe);
        let fx = r.start_edit_open(vec![Modifier::Ctrl, Modifier::Alt]).await;
        assert!(statuses(&fx).iter().all(|p| matches!(p, DictationPhase::Listening { .. })), "{fx:?}");
        assert_eq!(r.injector.copies(), vec![vec![Modifier::Ctrl, Modifier::Alt]]);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == REWRITE), "{fx:?}");
        // No answer (pure Wayland, the desktop): the guard cannot see a terminal; the copy goes out.
        let probe = Arc::new(FakeProbe::nothing());
        let mut r = rig(HostOs::Linux, &probe);
        r.start_edit_open(Vec::new()).await;
        assert_eq!(r.injector.copies().len(), 1);
    }

    /// docs/dictation.md §19 with §18: an edit take probes the app in front like a dictation — the
    /// app is reference context for the rewrite (the title only when allowed) and goes into the
    /// status and the history — but matches no scene: a matching scene's output mode, style,
    /// language and instruction stay out of the edit.
    #[tokio::test(start_paused = true)]
    async fn an_edit_take_tells_the_refiner_the_app_but_applies_no_scene() {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", Some("#dev")));
        let mut r = rig_probed_with(
            probe.clone(),
            FakeTranscriber::ok(INSTRUCTION),
            Some(FakeRefiner::ok(REWRITE)),
            Some(Arc::new(FakeStreaming::script())),
            &resolved_mode(OutputMode::WholeTake, true, true),
            FakeInjector::paste().with_selection(SELECTION),
        );
        let chat = scene_with(
            "聊天",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides {
                output_mode: Some(OutputMode::StreamingFinal),
                refine_preset: Some(crate::presets::PresetId::Builtin(crate::presets::BuiltinPreset::Formal)),
                language: Some("en".into()),
                prompt: Some("口语化".into()),
                ..Default::default()
            },
        );
        r.engine.set_scenes(Arc::new(vec![chat]));
        let fx = r.start_edit_open(vec![Modifier::Ctrl, Modifier::Alt]).await;
        assert!(statuses(&fx).iter().all(|p| matches!(p, DictationPhase::Listening { .. })), "{fx:?}");
        let context = TakeContext { app: app_ref("slack", "Slack"), scene: None };
        assert_eq!(r.engine.status().context.as_ref(), Some(&context), "the app, no scene");
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake, "the scene's streaming mode does not apply");
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING]);
        assert_eq!(probe.calls(), 1);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, .. } if text == REWRITE), "{fx:?}");
        let entry = record(&fx).expect("history");
        assert_eq!((entry.kind, entry.app.clone(), entry.scene.clone()), (TakeKind::Edit, Some(app_ref("slack", "Slack")), None));
        assert_eq!(r.transcriber.languages(), vec![None], "the instruction is recognised with the global language hint");
        let refiner = r.refiner.clone().unwrap();
        let hints = refiner.edit_hints();
        assert_eq!(hints.len(), 1);
        assert_eq!((hints[0].preset.clone(), hints[0].language.as_deref()), (TakePreset::default(), None));
        assert_eq!(
            hints[0].context,
            RefineContext { app_name: Some("Slack".into()), window_title: None, instruction: None },
            "the title stays home by default"
        );
        assert_eq!(refiner.calls(), 0, "no refine pass");
    }

    /// docs/dictation.md §18.4: the probe names the app before the device opens; the first
    /// matching scene switches this take's output mode (and with it the recording cap), its refine
    /// style, language and instruction; the status and the history carry the context. The next take
    /// in an app no scene names runs with the globals — still telling the refiner which app it is.
    #[tokio::test(start_paused = true)]
    async fn a_matching_scene_overrides_one_take_and_the_next_take_uses_the_globals() {
        let probe = Arc::new(FakeProbe::app("Code.exe", "Code", Some("main.rs — voltip")));
        let mut r = rig_probed(
            probe.clone(),
            FakeTranscriber::ok(FAKE_TRANSCRIPT),
            Some(FakeRefiner::ok("润色后")),
            Some(Arc::new(FakeStreaming::script())),
            &resolved_mode(OutputMode::WholeTake, true, true),
        );
        let code = scene_with(
            "代码",
            &["code"],
            &[],
            crate::scenes::SceneOverrides {
                output_mode: Some(OutputMode::StreamingFinal),
                refine_preset: Some(crate::presets::PresetId::Builtin(crate::presets::BuiltinPreset::Formal)),
                language: Some("en".into()),
                prompt: Some("保留代码标识符原样".into()),
                ..Default::default()
            },
        );
        let chat = scene_with("聊天", &["slack"], &[], crate::scenes::SceneOverrides { refine_enabled: Some(false), ..Default::default() });
        r.engine.set_scenes(Arc::new(vec![chat, code.clone()]));
        let fx = r.start_probed().await;
        let context = TakeContext { app: app_ref("code", "Code"), scene: Some(code.to_ref()) };
        assert_eq!(status_of(&fx).context.as_ref(), Some(&context), "the listening status gains the context");
        assert!(matches!(phase(&fx), DictationPhase::Listening { .. }));
        assert_eq!(r.engine.current_mode(), OutputMode::StreamingFinal);
        assert_eq!(r.audio.max_durations(), vec![MAX_RECORDING_STREAMING], "the scene's mode decided the recording cap");
        assert_eq!(probe.calls(), 1);
        let seen = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
        assert!(!seen.is_empty());
        assert_eq!(r.engine.status().context.as_ref(), Some(&context), "the context stays while listening");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::StreamingFinal, refined: true, live_error: None, .. }), "{fx:?}");
        assert_eq!(status_of(&fx).context.as_ref(), Some(&context), "done still names the scene");
        let entry = record(&fx).expect("history");
        assert_eq!((entry.app.clone(), entry.scene.clone()), (Some(app_ref("code", "Code")), Some(code.to_ref())));
        assert_eq!(r.transcriber.calls(), 0, "streaming_final never runs the whole-take pass");
        let refiner = r.refiner.clone().unwrap();
        let hints = refiner.hints();
        assert_eq!(hints.len(), 1);
        assert_eq!((hints[0].preset.clone(), hints[0].language.as_deref()), (TakePreset::Builtin(crate::presets::BuiltinPreset::Formal), Some("en")));
        assert_eq!(
            hints[0].context,
            RefineContext { app_name: Some("Code".into()), window_title: None, instruction: Some("保留代码标识符原样".into()) },
            "the window title stays home by default"
        );
        tokio::time::advance(DWELL).await;
        let fx = r.next().await;
        assert_eq!(phase(&fx), &DictationPhase::Idle);
        assert!(status_of(&fx).context.is_none(), "idle clears the context");
        // The next take: an app no scene names — the globals, the app still told to the refiner.
        probe.set_app("WINWORD", "WINWORD", Some("报告.docx"));
        let fx = r.start_probed().await;
        assert_eq!(status_of(&fx).context, Some(TakeContext { app: app_ref("winword", "WINWORD"), scene: None }));
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        // docs/dictation.md §22: both takes record for the settings' length, whatever their mode.
        let ten_minutes = RecordingSettings::default().max_duration();
        assert_eq!(r.audio.max_durations(), vec![ten_minutes, ten_minutes]);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, refined: true, .. }), "{fx:?}");
        let entry = record(&fx).unwrap();
        assert_eq!((entry.app.clone(), entry.scene.clone()), (Some(app_ref("winword", "WINWORD")), None));
        assert_eq!(r.transcriber.languages(), vec![None], "the global language hint (none)");
        let hints = refiner.hints();
        assert_eq!((hints[1].preset.clone(), hints[1].language.as_deref()), (TakePreset::default(), None));
        assert_eq!(hints[1].context, RefineContext { app_name: Some("WINWORD".into()), window_title: None, instruction: None });
    }

    /// §18.4: a scene's language reaches the recogniser (`auto` = no hint) and its script the
    /// normaliser; outside the scene the engines' language and script apply.
    #[tokio::test(start_paused = true)]
    async fn scene_language_and_script_reach_the_recogniser_and_the_normaliser() {
        let probe = Arc::new(FakeProbe::app("notes", "Notes", None));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok("開放時間：早上九點。"), None, None, &resolved(false, Some("zh")));
        r.engine.set_scenes(Arc::new(vec![
            scene_with(
                "粤语笔记",
                &["notes"],
                &[],
                crate::scenes::SceneOverrides { language: Some("yue".into()), chinese_script: Some(ChineseScript::AsIs), ..Default::default() },
            ),
            scene_with("自动", &["terminal"], &[], crate::scenes::SceneOverrides { language: Some("auto".into()), ..Default::default() }),
        ]));
        for (app, raw) in [("notes", "開放時間：早上九點。"), ("terminal", "开放时间：早上九点。"), ("mail", "开放时间：早上九点。")]
        {
            probe.set_app(app, app, None);
            r.start_probed().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { raw_text, .. } if raw_text == raw), "{app}: {fx:?}");
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        }
        assert_eq!(r.transcriber.languages(), vec![Some("yue".to_owned()), None, Some("zh".to_owned())]);
    }

    /// §18.10: a take in a built-in scene gives the recogniser the dictionary's terms, then the
    /// scene's pack; the next take in an application no scene names gets the dictionary's alone.
    #[tokio::test(start_paused = true)]
    async fn a_builtin_scene_adds_its_term_pack_after_the_dictionary() {
        use crate::scenes::BuiltinScene;
        let probe = Arc::new(FakeProbe::app("code", "Code", None));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok("好"), None, None, &resolved(false, None));
        r.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Voltip", &[]), dict_entry("docker", &[])], &[])));
        let template = BuiltinScene::Coding.template(voltip_protocol::Platform::Windows);
        let coding = Scene {
            id: Uuid::new_v4(),
            name: template.name,
            enabled: true,
            matching: template.matching,
            overrides: template.overrides,
            created_at_ms: 1,
            updated_at_ms: 1,
            builtin: Some(BuiltinScene::Coding),
        };
        r.engine.set_scenes(Arc::new(vec![coding]));
        for app in ["code", "mail"] {
            probe.set_app(app, app, None);
            r.start_probed().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{app}: {fx:?}");
            tokio::time::advance(DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        }
        let glossaries = r.transcriber.glossaries();
        let pack = crate::vocabulary::packs::terms(BuiltinScene::Coding);
        assert_eq!(&glossaries[0][..3], ["Voltip", "docker", "API"], "the dictionary first, then the pack");
        assert!(!glossaries[0].iter().any(|t| t == "Docker"), "a term already there is not repeated");
        assert_eq!(glossaries[0].len(), 2 + pack.len() - 1);
        assert_eq!(glossaries[1], ["Voltip", "docker"], "no scene, no pack");
    }

    /// The phone (user decision 2026-10-01): with no foreground probe, a take runs with the scene the
    /// user picked (`Settings.pinned_scene`), even one that names no application or is switched
    /// off for matching; a pinned id the list no longer has means no scene, and a shell with a
    /// probe goes by the application in front.
    #[tokio::test(start_paused = true)]
    async fn without_a_probe_a_take_runs_with_the_pinned_scene() {
        use crate::scenes::BuiltinScene;
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("好"), Some(FakeRefiner::ok("好。")), FakeInjector::paste(), true);
        let template = BuiltinScene::Legal.template(voltip_protocol::Platform::Android);
        assert!(template.matching.apps.is_empty(), "a phone's built-in scenes name no application");
        let legal = Scene {
            id: Uuid::new_v4(),
            name: template.name,
            enabled: false,
            matching: template.matching,
            overrides: crate::scenes::SceneOverrides { language: Some("en".into()), ..template.overrides },
            created_at_ms: 1,
            updated_at_ms: 1,
            builtin: Some(BuiltinScene::Legal),
        };
        r.engine.set_scenes(Arc::new(vec![legal.clone()]));
        r.engine.set_pinned_scene(Some(legal.id));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let entry = record(&fx).expect("history");
        assert_eq!((entry.app.clone(), entry.scene.clone()), (None, Some(legal.to_ref())), "no application, the pinned scene");
        assert!(status_of(&fx).context.is_none(), "there is no application to name");
        assert_eq!(r.transcriber.languages(), vec![Some("en".to_owned())], "the scene's language");
        let pack = crate::vocabulary::packs::terms(BuiltinScene::Legal);
        assert_eq!(r.transcriber.glossaries()[0].len(), pack.len(), "the built-in scene's term pack");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // A scene that is gone: the globals.
        r.engine.set_pinned_scene(Some(Uuid::new_v4()));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).expect("history").scene, None);
        assert_eq!(r.transcriber.languages()[1], None);
        // A shell with a probe goes by the application in front, whatever is pinned.
        let probe = Arc::new(FakeProbe::app("mail", "Mail", None));
        let mut r = rig_probed(probe, FakeTranscriber::ok("好"), None, None, &resolved(false, None));
        r.engine.set_scenes(Arc::new(vec![legal.clone()]));
        r.engine.set_pinned_scene(Some(legal.id));
        r.start_probed().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).expect("history").scene, None, "the pinned scene is the phone's");
    }

    /// §18.4: no answer means no scene — the probe failing, finding nothing, panicking or not
    /// answering within `PROBE_DEADLINE`; the take runs with the globals and nothing names an app.
    #[tokio::test(start_paused = true)]
    async fn a_probe_that_fails_or_times_out_means_no_scene() {
        let every = crate::scenes::SceneOverrides { refine_enabled: Some(false), ..Default::default() };
        for probe in [FakeProbe::failing("cannot open display"), FakeProbe::nothing(), FakeProbe::panicking()] {
            let probe = Arc::new(probe);
            let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("润色")), None, &resolved(true, None));
            r.engine.set_scenes(Arc::new(vec![scene_with("全部", &["slack"], &[], every.clone())]));
            let fx = r.start_probed().await;
            assert!(fx.is_empty(), "no context, no new status: {fx:?}");
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { refined: true, .. }), "the globals refine: {fx:?}");
            assert!(status_of(&fx).context.is_none());
            let entry = record(&fx).unwrap();
            assert_eq!((entry.app.clone(), entry.scene.clone()), (None, None));
            assert!(r.refiner.as_ref().unwrap().hints()[0].context.is_empty(), "nothing about an app reaches the refiner");
            assert_eq!(probe.calls(), 1);
        }
        // A hung window system while a scene may change the output mode (§30.2): the device opens
        // once the deadline passed, without a scene.
        let probe = Arc::new(FakeProbe::hanging());
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &resolved(false, None));
        let live = crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() };
        r.engine.set_scenes(Arc::new(vec![scene_with("全部", &["slack"], &[], every.clone()), scene_with("实时", &["code"], &[], live)]));
        r.engine.start().unwrap();
        wait_until(|| probe.calls() == 1).await;
        r.settle().await;
        assert!(r.nothing_pending(), "nothing before the deadline");
        assert_eq!(r.audio.starts(), 0);
        tokio::time::advance(PROBE_DEADLINE).await;
        assert!(r.next().await.is_empty(), "the deadline answers `no app`");
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty());
        assert_eq!(r.audio.starts(), 1);
        probe.release();
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        assert_eq!(record(&fx).unwrap().app, None);
        assert!(format!("{:?}", Internal::Context { session: 1, app: None }).contains("Context"));
        // Without such a scene the device opens at once; the deadline still means no scene.
        let probe = Arc::new(FakeProbe::hanging());
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &resolved(false, None));
        r.engine.set_scenes(Arc::new(vec![scene_with("全部", &["slack"], &[], every)]));
        r.engine.start().unwrap();
        wait_until(|| r.audio.starts() == 1).await;
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty(), "the open");
        tokio::time::advance(PROBE_DEADLINE).await;
        assert!(r.next().await.is_empty(), "the deadline answers `no app`");
        probe.release();
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        assert_eq!((record(&fx).unwrap().app.clone(), r.audio.starts()), (None, 1));
    }

    /// §18.4: a take cancelled before the probe answered never opens the device when it waits for
    /// the answer (a scene may change the output mode, §30.2), and releases the one it opened at the
    /// press otherwise — nothing is recorded or sent either way; one stopped before the answer (a
    /// tap quicker than the probe) runs without a scene.
    #[tokio::test(start_paused = true)]
    async fn cancel_or_stop_before_the_probe_answered() {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
        let quiet = crate::scenes::SceneOverrides { refine_enabled: Some(false), ..Default::default() };
        let live = crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() };
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("润色")), None, &resolved(true, None));
        r.engine.set_scenes(Arc::new(vec![scene_with("聊天", &["slack"], &[], quiet.clone()), scene_with("实时", &["code"], &[], live)]));
        r.engine.start().unwrap();
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        assert!(r.next().await.is_empty(), "the late answer changes nothing");
        r.settle().await;
        assert!(r.nothing_pending());
        assert_eq!(r.audio.starts(), 0, "the device never opened");
        assert!(format!("{:?}", r.engine).contains("mic: \"closed\""));
        // Without a scene that may change the mode the device opened at the press: the cancel
        // releases it, and the answer that comes after changes nothing.
        r.engine.set_scenes(Arc::new(vec![scene_with("聊天", &["slack"], &[], quiet)]));
        r.engine.start().unwrap();
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        for _ in 0..3 {
            assert!(r.next().await.is_empty(), "the device's notifications and the late answer change nothing");
        }
        r.wait_stops(1).await;
        assert_eq!((r.audio.starts(), r.transcriber.calls()), (1, 0), "opened, released, nothing sent");
        // Stop first, answer second: the take runs, without the scene (it would have switched refine off).
        r.engine.start().unwrap();
        let fx = r.engine.stop().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { .. }));
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: true, .. }), "{fx:?}");
        let entry = record(&fx).unwrap();
        assert_eq!((entry.app.clone(), entry.scene.clone()), (None, None));
        assert_eq!(r.audio.starts(), 2, "the cancelled take's and this one's");
    }

    /// A short tap in an unrelated application used to inherit its late scene whenever
    /// another application had dictionary links. Only the matched book may override a release.
    #[tokio::test(start_paused = true)]
    async fn regression_a_linked_dictionary_never_sends_the_defaults_on_an_early_release() {
        use crate::scenes::SceneOverrides;
        use crate::vocabulary::{DictionaryLibrary, DictionaryProfile};
        let work = Uuid::new_v4();
        let mut books = DictionaryLibrary::personal(vec![dict_entry("Personal", &[])]);
        books.profiles.push(DictionaryProfile { id: work, name: Some("Work".into()), entries: vec![dict_entry("Team", &[])] });
        let linked = SceneOverrides { dictionary_ids: vec![work], ..Default::default() };
        let other = SceneOverrides { language: Some("en".into()), ..Default::default() };
        let scenes = Arc::new(vec![scene_with("工作", &["slack"], &[], linked), scene_with("笔记", &["notes"], &[], other)]);
        for (app, word, first) in [("notes", "Personal", Uuid::nil()), ("slack", "Team", work)] {
            let probe = Arc::new(FakeProbe::app_when_released(app, "App"));
            let mut rig = rig_probed(probe.clone(), FakeTranscriber::ok("hi"), None, None, &resolved(false, None));
            rig.engine.set_vocabulary(Arc::new(Vocabulary::from_library(&books, &[])));
            rig.engine.set_scenes(scenes.clone());
            rig.engine.start().unwrap();
            rig.engine.set_vocabulary(Arc::new(Vocabulary::compile(&[dict_entry("Next", &[])], &[])));
            rig.engine.stop().unwrap();
            probe.release();
            let fx = rig.run_to_terminal().await;
            assert_eq!(rig.transcriber.glossaries(), [vec![word]]);
            assert_eq!(rig.transcriber.languages(), vec![None]);
            assert_eq!(record(&fx).unwrap().dictionary_id, Some(first));
        }
    }

    /// The actual realtime request must contain only the scene's remaining books. Missing
    /// books (e.g. a scenes-only restore) never fall back to the default dictionary.
    #[tokio::test(start_paused = true)]
    async fn a_realtime_stream_takes_the_selected_scene_dictionaries_once() {
        use crate::scenes::SceneOverrides;
        use crate::vocabulary::{DictionaryLibrary, DictionaryProfile};
        let (work, missing) = (Uuid::new_v4(), Uuid::new_v4());
        let mut books = DictionaryLibrary::personal(vec![dict_entry("Personal", &[])]);
        books.profiles.push(DictionaryProfile { id: work, name: Some("Work".into()), entries: vec![dict_entry("Team", &["世界"])] });
        for (ids, words, first) in [(vec![missing, work], vec!["Team"], work), (vec![missing], vec![], missing)] {
            let linked = SceneOverrides { dictionary_ids: ids, ..Default::default() };
            let probe = Arc::new(FakeProbe::app("slack", "App", None));
            let transcriber = FakeTranscriber::ok("x").with_stream(Arc::new(FakeStreaming::script()));
            let mut rig = rig_probed(probe, transcriber, None, None, &resolved_stream(true, OutputMode::WholeTake));
            rig.engine.set_vocabulary(Arc::new(Vocabulary::from_library(&books, &[])));
            rig.engine.set_scenes(Arc::new(vec![scene_with("工作", &["slack"], &[], linked)]));
            rig.start_probed().await;
            rig.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
            rig.engine.stop().unwrap();
            let fx = rig.run_to_terminal().await;
            // live_plan also asks whether a streaming port exists, without any words.
            let requests = rig.transcriber.stream_glossaries();
            let (request, probes) = requests.split_last().unwrap();
            assert!(probes.iter().all(Vec::is_empty));
            assert_eq!(request, &words);
            let entry = record(&fx).unwrap();
            assert_eq!(entry.dictionary_id, Some(first));
            assert_eq!(entry.text.contains("Team"), first == work);
        }
    }

    /// docs/dictation.md §30.2: what a take records depends on its scene only when an enabled scene
    /// may change the output mode; a voice edit must hear about a terminal before the device opens.
    #[test]
    fn the_capture_waits_for_the_probe_only_when_a_scene_may_change_the_mode() {
        use crate::scenes::SceneOverrides;
        let mode = SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() };
        let rest =
            SceneOverrides { language: Some("en".into()), refine_enabled: Some(false), chinese_script: Some(ChineseScript::Traditional), ..Default::default() };
        let mut off = scene_with("关", &["slack"], &[], mode.clone());
        off.enabled = false;
        let english = scene_with("英文", &["slack"], &[], rest);
        let live = scene_with("实时", &["code"], &[], mode);
        let linked = scene_with("工作", &["code"], &[], SceneOverrides { dictionary_ids: vec![Uuid::nil()], ..Default::default() });
        let mut unlinked = linked.clone();
        unlinked.enabled = false;
        let cases = [
            ("enabled dictionary override", vec![linked.clone()], TakeKind::Dictation, false),
            ("translation with dictionaries", vec![linked.clone()], TakeKind::Translate, false),
            ("switchable question with dictionaries", vec![linked], TakeKind::Ask, false),
            ("disabled dictionary override", vec![unlinked], TakeKind::Dictation, true),
            ("no scenes", Vec::new(), TakeKind::Dictation, true),
            ("a scene that leaves the mode alone", vec![english.clone()], TakeKind::Dictation, true),
            ("a switched-off scene with a mode", vec![off], TakeKind::Dictation, true),
            ("a scene with a mode", vec![live.clone()], TakeKind::Dictation, false),
            ("one of several", vec![english, live], TakeKind::Dictation, false),
            ("a voice edit", Vec::new(), TakeKind::Edit, false),
        ];
        for (case, scenes, kind, independent) in cases {
            assert_eq!(capture_independent_of_scene(&scenes, kind), independent, "{case}");
        }
    }

    /// docs/dictation.md §30.2: without a scene that may change the output mode the device opens at
    /// the press while the probe asks which application is in front; its answer still applies the
    /// scene to the take (here its language and its clean-up switch).
    #[tokio::test(start_paused = true)]
    async fn without_a_scene_that_changes_the_mode_the_device_opens_while_the_probe_runs() {
        let probe = Arc::new(FakeProbe::app_when_released("slack", "Slack"));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok("hi"), Some(FakeRefiner::ok("润色")), None, &resolved(true, None));
        let english = crate::scenes::SceneOverrides { language: Some("en".into()), refine_enabled: Some(false), ..Default::default() };
        r.engine.set_scenes(Arc::new(vec![scene_with("英文", &["slack"], &[], english)]));
        r.engine.start().unwrap();
        wait_until(|| r.audio.starts() == 1).await;
        assert_eq!(r.audio.starts(), 1, "the device opened before the probe answered");
        assert_eq!(probe.calls(), 1, "the probe is still asking");
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty(), "the open reports nothing");
        assert!(r.engine.status().context.is_none(), "no context before the answer");
        probe.release();
        let fx = r.next().await;
        assert_eq!(status_of(&fx).context.as_ref().map(|c| c.app.id.as_str()), Some("slack"), "{fx:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: false, .. }), "the scene switched the clean-up off: {fx:?}");
        assert_eq!(r.transcriber.languages(), vec![Some("en".to_owned())], "the scene's language");
        assert_eq!(record(&fx).unwrap().scene.as_ref().map(|s| s.name.as_str()), Some("英文"));
        assert_eq!(r.audio.starts(), 1);
    }

    /// regression (docs/dictation.md §30.2, completion review 2026-11-01): the release settles the
    /// take's scene where the device waits for the probe too. A release noted before the answer
    /// (停止后继续录音 keeps the take listening) leaves the take on the global settings.
    #[tokio::test(start_paused = true)]
    async fn regression_an_answer_after_the_release_applies_no_scene_where_the_device_waited() {
        let probe = Arc::new(FakeProbe::app_when_released("slack", "Slack"));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok("hi"), Some(FakeRefiner::ok("润色")), None, &resolved(true, None));
        let english = crate::scenes::SceneOverrides {
            language: Some("en".into()),
            refine_enabled: Some(false),
            output_mode: Some(OutputMode::WholeTake),
            ..Default::default()
        };
        r.engine.set_scenes(Arc::new(vec![scene_with("英文", &["slack"], &[], english)]));
        r.engine.start().unwrap();
        wait_until(|| probe.calls() == 1).await;
        r.settle().await;
        assert_eq!(r.audio.starts(), 0, "the device waits for the answer");
        r.engine.note_release();
        probe.release();
        let fx = r.next().await;
        assert!(fx.iter().all(|e| !matches!(e, Effect::Status(s) if s.context.is_some())), "no context after the release: {fx:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: true, .. }), "the global clean-up ran: {fx:?}");
        assert_eq!(r.transcriber.languages(), vec![None], "the global language");
        assert_eq!(record(&fx).unwrap().scene, None);
    }

    /// docs/dictation.md §30.2: a scene that may change the output mode, or a voice edit, keeps the
    /// order of §18.4 — the device opens once the probe answered.
    #[tokio::test(start_paused = true)]
    async fn a_scene_that_may_change_the_mode_or_a_voice_edit_waits_for_the_probe() {
        let probe = Arc::new(FakeProbe::app_when_released("code", "Code"));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &resolved(false, None));
        let live = crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() };
        r.engine.set_scenes(Arc::new(vec![scene_with("实时", &["slack"], &[], live)]));
        r.engine.start().unwrap();
        wait_until(|| probe.calls() == 1).await;
        r.settle().await;
        assert!(r.nothing_pending(), "nothing before the answer");
        assert_eq!(r.audio.starts(), 0, "the device waits for the answer");
        probe.release();
        let context = r.next().await;
        assert_eq!(status_of(&context).context.as_ref().map(|c| c.app.id.as_str()), Some("code"));
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty());
        assert_eq!(r.audio.starts(), 1);
        r.engine.cancel().unwrap();
        r.wait_stops(1).await;
        // A voice edit, without any scene: the same.
        let probe = Arc::new(FakeProbe::app_when_released("code", "Code"));
        let mut r = rig_probed_with(
            probe.clone(),
            FakeTranscriber::ok(INSTRUCTION),
            Some(FakeRefiner::ok(REWRITE)),
            None,
            &resolved(true, None),
            FakeInjector::paste().with_selection(SELECTION),
        );
        r.engine.start_edit(Vec::new()).unwrap();
        wait_until(|| probe.calls() == 1).await;
        r.settle().await;
        assert_eq!(r.audio.starts(), 0, "a voice edit's device waits for the answer");
        probe.release();
        r.next().await;
        wait_until(|| r.audio.starts() == 1).await;
        assert_eq!(r.audio.starts(), 1, "the answer opens the device");
        r.engine.cancel().unwrap();
        r.drain().await;
    }

    /// docs/dictation.md §30.2: the live preview starts once the probe answered, so the scene's
    /// language reaches it although the device opened before the answer; a stop before the answer
    /// starts it with the global settings, like the rest of that take.
    #[tokio::test(start_paused = true)]
    async fn the_live_preview_waits_for_the_answer_while_the_device_opens_at_once() {
        let english = crate::scenes::SceneOverrides { language: Some("en".into()), ..Default::default() };
        let probe = Arc::new(FakeProbe::app_when_released("slack", "Slack"));
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, Some(streaming.clone()), &resolved_live(true));
        r.engine.set_scenes(Arc::new(vec![scene_with("英文", &["slack"], &[], english.clone())]));
        r.engine.start().unwrap();
        wait_until(|| r.audio.starts() == 1).await;
        assert_eq!(r.audio.starts(), 1, "the device opened before the probe answered");
        assert!(matches!(phase(&r.next().await), DictationPhase::Listening { ready: true, .. }));
        assert!(r.next().await.is_empty(), "the open reports nothing");
        r.settle().await;
        assert_eq!(streaming.opens(), 0, "the preview waits for the answer");
        probe.release();
        r.next().await;
        wait_until(|| streaming.opens() == 1).await;
        assert_eq!(streaming.languages(), vec![Some("en".to_owned())], "the scene's language reaches the preview");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        r.drain().await;
        // Stopped before the answer: the preview runs with the globals and the take ends as usual.
        let probe = Arc::new(FakeProbe::app_when_released("slack", "Slack"));
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, Some(streaming.clone()), &resolved_live(true));
        r.engine.set_scenes(Arc::new(vec![scene_with("英文", &["slack"], &[], english)]));
        r.engine.start().unwrap();
        wait_until(|| r.audio.starts() == 1).await;
        r.next().await;
        r.next().await;
        r.engine.stop().unwrap();
        wait_until(|| streaming.opens() == 1).await;
        assert_eq!(streaming.languages(), vec![None], "the globals' language");
        probe.release();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        assert_eq!(record(&fx).unwrap().scene, None, "a stop before the answer runs without a scene");
        assert_eq!(r.transcriber.languages(), vec![None]);
    }

    /// §18.4: a scene asking for a streaming mode while the live preview is not ready runs the take
    /// as a whole take (the whole-take cap), and says why in `live_error` and the history.
    #[tokio::test(start_paused = true)]
    async fn a_streaming_scene_without_the_live_preview_runs_a_whole_take_and_says_why() {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
        let streaming = Arc::new(FakeStreaming::script());
        let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), None, Some(streaming.clone()), &resolved_mode(OutputMode::WholeTake, false, false));
        r.engine.set_scenes(Arc::new(vec![scene_with(
            "实时",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() },
        )]));
        r.start_probed().await;
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        assert_eq!(r.audio.max_durations(), vec![RecordingSettings::default().max_duration()], "the settings' length (§22)");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: Some(e), text, .. } if e == &scene_mode_fallback(OutputMode::LiveInject, SceneFallback::NotReady) && text == FAKE_TRANSCRIPT),
            "{fx:?}"
        );
        assert_eq!(
            record(&fx).unwrap().live_error,
            Some(scene_mode_fallback(OutputMode::LiveInject, SceneFallback::NotReady)),
            "the history names the mode the scene asks for"
        );
        assert_eq!(streaming.opens(), 0);
        assert_eq!(r.transcriber.calls(), 1);
        // Ready by configuration but no streaming port: the other reason.
        let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
        let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &resolved_mode(OutputMode::WholeTake, true, false));
        r.engine.set_scenes(Arc::new(vec![scene_with(
            "实时",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides { output_mode: Some(OutputMode::StreamingFinal), ..Default::default() },
        )]));
        r.start_probed().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { live_error: Some(e), .. } if e == &scene_mode_fallback(OutputMode::StreamingFinal, SceneFallback::NoStreaming)),
            "{fx:?}"
        );
    }

    /// Regression (the branch review of 2026-11-30): on MedASR, which takes whole recordings only
    /// (§10.10), a scene asking for 边说边输入 ran as a whole take, as it must, but the history said
    /// 「此设备不支持实时识别」: the live preview model was ready, so the reason fell through to
    /// the shell's. It now names the model.
    #[tokio::test(start_paused = true)]
    async fn regression_a_streaming_scene_on_a_whole_take_only_model_says_the_model_is_why() {
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).with_medasr().with_installed(FAKE_MEDICAL_MODEL_ID).scan();
        let settings = EngineSettings {
            asr_provider: ProviderId::Local,
            local_model: Some(FAKE_MEDICAL_MODEL_ID.into()),
            local_preview: true,
            refine_enabled: false,
            ..EngineSettings::default()
        };
        let engines = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &TEST_BUILT_IN, &library);
        let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
        let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), None, Some(Arc::new(FakeStreaming::script())), &engines);
        r.engine.set_scenes(Arc::new(vec![scene_with(
            "实时",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() },
        )]));
        r.start_probed().await;
        assert_eq!(r.engine.current_mode(), OutputMode::WholeTake);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let note = "场景要求「边说边输入」，但当前的本地模型只能整段识别，本次按整段输出处理";
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: Some(e), .. } if e == note), "{fx:?}");
        assert_eq!(record(&fx).unwrap().live_error.as_deref(), Some(note));
    }

    /// §18.5: the switches decide what of the context reaches the refiner (the title only when
    /// allowed); a scene's refine switch works both ways, and a take that does not refine sends
    /// nothing at all.
    #[tokio::test(start_paused = true)]
    async fn the_privacy_switches_and_the_scene_refine_switch_decide_what_is_sent() {
        let probe = Arc::new(FakeProbe::app("slack", "Slack", Some("#dev · Voltip")));
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("润色")), None, &resolved(true, None));
        let chat = scene_with("聊天", &["slack"], &[], crate::scenes::SceneOverrides { prompt: Some("口语化".into()), ..Default::default() });
        let silent =
            scene_with("不润色", &["code"], &[], crate::scenes::SceneOverrides { refine_enabled: Some(false), prompt: Some("x".into()), ..Default::default() });
        r.engine.set_scenes(Arc::new(vec![chat, silent]));
        r.engine.set_context_sharing(ContextSharing { app_name: false, window_title: true });
        let refiner = r.refiner.clone().unwrap();
        r.start_probed().await;
        r.engine.stop().unwrap();
        r.run_to_terminal().await;
        assert_eq!(
            refiner.hints()[0].context,
            RefineContext { app_name: None, window_title: Some("#dev · Voltip".into()), instruction: Some("口语化".into()) }
        );
        // A scene that switches refining off: no request, so nothing about the take leaves.
        tokio::time::advance(DWELL).await;
        r.next().await;
        probe.set_app("code", "Code", Some("secret.rs"));
        r.start_probed().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: false, refine_error: None, .. }), "{fx:?}");
        assert_eq!(refiner.calls(), 1, "no second refine request");
        // Globals off, the scene on: the scene refines (with the switches as they were at start).
        let probe = Arc::new(FakeProbe::app("slack", "Slack", Some("#dev")));
        let mut r = rig_probed(probe, FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("润色")), None, &resolved(false, None));
        r.engine.set_scenes(Arc::new(vec![scene_with(
            "聊天",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides { refine_enabled: Some(true), ..Default::default() },
        )]));
        r.start_probed().await;
        r.engine.set_context_sharing(ContextSharing { app_name: false, window_title: true });
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { refined: true, .. }), "{fx:?}");
        let hints = r.refiner.as_ref().unwrap().hints();
        assert_eq!(hints[0].context, RefineContext { app_name: Some("Slack".into()), window_title: None, instruction: None }, "the take's snapshot");
    }

    // ---------------- fallback models (docs/dictation.md §3.5) ----------------

    /// Model Studio selected for both services with fallback models; `asr` and `llm` in chain order
    /// (the first of each is the selected one; no `llm` = no clean-up).
    fn resolved_fallback(asr: &[&str], llm: &[&str], live_preview: bool, output_mode: OutputMode) -> ResolvedEngines {
        resolved_fallback_with(&TEST_BUILT_IN, ProviderId::Aliyun, asr, llm, live_preview, output_mode)
    }

    fn resolved_fallback_with(
        built_in: &BuiltIn,
        asr_provider: ProviderId,
        asr: &[&str],
        llm: &[&str],
        live_preview: bool,
        output_mode: OutputMode,
    ) -> ResolvedEngines {
        use crate::engines::{FallbackModel, FallbackSettings};
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let selected_asr = (asr_provider == ProviderId::Aliyun).then(|| asr[0].to_owned());
        let choice = ProviderSettings { asr_model: selected_asr, llm_model: llm.first().map(|m| (*m).to_owned()), ..Default::default() };
        let skip = usize::from(asr_provider == ProviderId::Aliyun);
        let entries =
            |list: &[&str], skip: usize| list.iter().skip(skip).map(|m| FallbackModel { provider: ProviderId::Aliyun, model: (*m).to_owned() }).collect();
        let settings = EngineSettings {
            asr_provider,
            llm_provider: ProviderId::Aliyun,
            providers: [(ProviderId::Aliyun, choice)].into(),
            refine_enabled: !llm.is_empty(),
            provider_preview: live_preview,
            local_preview: live_preview,
            output_mode,
            asr_fallback: FallbackSettings { enabled: true, on_outage: false, models: entries(asr, skip) },
            llm_fallback: FallbackSettings { enabled: true, on_outage: false, models: entries(llm, 1) },
            ..EngineSettings::default()
        };
        ResolvedEngines::resolve(&settings, &secrets, built_in)
    }

    /// A rig whose factory hands every model its own fake ([`crate::dictation::fakes::factory_by_model`]).
    fn rig_fallback(
        engines: &ResolvedEngines,
        transcribers: &[(&str, Arc<FakeTranscriber>)],
        refiners: &[(&str, Arc<FakeRefiner>)],
        injector: FakeInjector,
    ) -> Rig {
        let (audio, injector) = (Arc::new(FakeAudio::speech()), Arc::new(injector));
        let (levels_tx, levels) = broadcast::channel(64);
        let unused = Arc::new(FakeTranscriber::ok("unused"));
        let factory = crate::dictation::fakes::factory_by_model(transcribers, refiners);
        let ports = DictationPorts { factory, ..ports_with(audio.clone(), unused.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, engines, levels_tx);
        Rig { engine, rx, audio, transcriber: unused, refiner: None, injector, levels }
    }

    /// The ledger key of `model` in `engines`' recognition chain.
    fn asr_key(engines: &ResolvedEngines, model: &str) -> crate::dictation::QuotaKey {
        let plan = &engines.asr_fallback;
        plan.selected.iter().chain(plan.targets().map(|t| &t.key)).find(|k| k.model == model).cloned().unwrap()
    }

    /// The selected model refuses for want of quota: the take is recognised and cleaned up by the
    /// next models, the history names them, the used-up models are skipped by the next take.
    #[tokio::test(start_paused = true)]
    async fn a_used_up_model_hands_the_take_to_the_next_and_the_history_names_it() {
        let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"], &["qwen3.8-flash", "qwen3.8-max"], false, OutputMode::WholeTake);
        let (selected, fallback) = (Arc::new(FakeTranscriber::quota()), Arc::new(FakeTranscriber::ok("候补识别的文字")));
        let (polish, polish_fallback) = (Arc::new(FakeRefiner::quota()), Arc::new(FakeRefiner::ok("候补润色的文字。").with_model("qwen3.8-max")));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash", selected.clone()), ("qwen3-asr-flash", fallback.clone())],
            &[("qwen3.8-flash", polish.clone()), ("qwen3.8-max", polish_fallback.clone())],
            FakeInjector::paste(),
        );
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, raw_text, refined: true, .. } if text == "候补润色的文字。" && raw_text == "候补识别的文字"),
            "{fx:?}"
        );
        let entry = record(&fx).unwrap();
        assert_eq!((entry.asr_model.as_str(), entry.refine_model.as_deref()), ("qwen3-asr-flash", Some("qwen3.8-max")));
        // docs/dictation.md §3.14: whose models wrote it and why.
        assert_eq!(
            (entry.asr_provider, entry.asr_fallback, entry.refine_provider, entry.refine_fallback),
            (Some(ProviderId::Aliyun), Some(SwitchReason::Quota), Some(ProviderId::Aliyun), Some(SwitchReason::Quota))
        );
        assert_eq!((selected.calls(), fallback.calls(), polish.calls(), polish_fallback.calls()), (1, 1, 1, 1));
        assert!(r.engine.quota().retry_at(&asr_key(&engines, "qwen-audio-3.1-asr-flash")).is_some());
        // The next take goes straight to the models with quota left: no second refusal.
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        assert_eq!((selected.calls(), fallback.calls(), polish.calls(), polish_fallback.calls()), (1, 2, 1, 2));
        let entry = record(&fx).unwrap();
        assert_eq!((entry.asr_fallback, entry.refine_fallback), (Some(SwitchReason::Quota), Some(SwitchReason::Quota)), "skipped for its quota");
    }

    /// `engines` with 服务出错时也改用候补 on for both chains (docs/dictation.md §3.14).
    fn on_outage(mut engines: ResolvedEngines) -> ResolvedEngines {
        engines.asr_fallback.on_outage = true;
        engines.refine_fallback.on_outage = true;
        engines
    }

    fn server_error(status: u16) -> DictationError {
        DictationError::Unreachable { service: ServiceKind::Asr, cause: super::super::Outage::Server(status), detail: format!("HTTP {status}") }
    }

    /// docs/dictation.md §3.14: with 服务出错时也改用候补 on, a service that fails hands the take to
    /// the next models, and the history says whose they are and why. A failed model is skipped for
    /// a minute, then asked again.
    #[tokio::test(start_paused = true)]
    async fn with_the_switch_on_a_failing_service_hands_the_take_to_the_next_and_the_history_says_why() {
        let engines =
            on_outage(resolved_fallback(&["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"], &["qwen3.8-flash", "qwen3.8-max"], false, OutputMode::WholeTake));
        // The selected recogniser fails its first call only; the selected clean-up times out every time.
        let selected = Arc::new(FakeTranscriber::numbered_failing(0, &[1], server_error(502)));
        let fallback = Arc::new(FakeTranscriber::ok("候补识别的文字"));
        let timed_out = DictationError::Unreachable { service: ServiceKind::Llm, cause: super::super::Outage::Timeout, detail: "timed out".into() };
        let (polish, polish_fallback) = (Arc::new(FakeRefiner::failing(timed_out)), Arc::new(FakeRefiner::ok("候补润色的文字。").with_model("qwen3.8-max")));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash", selected.clone()), ("qwen3-asr-flash", fallback.clone())],
            &[("qwen3.8-flash", polish.clone()), ("qwen3.8-max", polish_fallback.clone())],
            FakeInjector::paste(),
        );
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, raw_text, refined: true, .. } if text == "候补润色的文字。" && raw_text == "候补识别的文字"),
            "{fx:?}"
        );
        let entry = record(&fx).unwrap();
        assert_eq!(
            (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
            ("qwen3-asr-flash", Some(ProviderId::Aliyun), Some(SwitchReason::Outage))
        );
        assert_eq!(
            (entry.refine_model.as_deref(), entry.refine_provider, entry.refine_fallback),
            (Some("qwen3.8-max"), Some(ProviderId::Aliyun), Some(SwitchReason::Outage))
        );
        let key = asr_key(&engines, "qwen-audio-3.1-asr-flash");
        let (mark, now) = (r.engine.quota().retry_at(&key).expect("skipped for now"), r.engine.quota().now_ms());
        assert!(mark.reason == SwitchReason::Outage && mark.until_ms > now && mark.until_ms <= now + 60_000, "a minute: {mark:?}");

        // While it is skipped the next take goes straight to the next model.
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().asr_fallback, Some(SwitchReason::Outage));
        assert_eq!((selected.calls(), fallback.calls(), polish.calls(), polish_fallback.calls()), (1, 2, 1, 2));

        // Its minute over, it is asked again and answers: the take is its own.
        r.engine.quota().mark_until(&key, now, SwitchReason::Outage);
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let entry = record(&fx).unwrap();
        assert_eq!((entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback), ("qwen-audio-3.1-asr-flash", Some(ProviderId::Aliyun), None));
        assert_eq!(entry.raw_text, "第2段。");
        assert_eq!((selected.calls(), fallback.calls()), (2, 2));
    }

    /// docs/dictation.md §3.14: the switch off (the default), a failing service is the take's answer
    /// as before: the next model is not asked and nothing is skipped. A refused request (a key the
    /// service does not accept) never moves on, the switch on or off.
    #[tokio::test(start_paused = true)]
    async fn a_failure_moves_on_only_with_the_switch_on_and_never_for_a_refused_request() {
        let busy = DictationError::Overloaded { service: ServiceKind::Asr, detail: "HTTP 503".into(), retry_after_ms: None };
        let refused = DictationError::Asr("HTTP 401: invalid api key".into());
        for (switch, error) in [(false, busy), (false, refused.clone()), (true, refused)] {
            let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"], &[], false, OutputMode::WholeTake);
            let engines = if switch { on_outage(engines) } else { engines };
            let (selected, fallback) = (Arc::new(FakeTranscriber::failing(error.clone())), Arc::new(FakeTranscriber::ok("候补识别的文字")));
            let mut r =
                rig_fallback(&engines, &[("qwen-audio-3.1-asr-flash", selected.clone()), ("qwen3-asr-flash", fallback.clone())], &[], FakeInjector::paste());
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Failed { message, .. } if *message == error.to_string()), "{switch} {error}: {fx:?}");
            assert_eq!((selected.calls(), fallback.calls()), (1, 0), "{switch} {error}");
            assert_eq!(r.engine.quota().retry_at(&asr_key(&engines, "qwen-audio-3.1-asr-flash")), None, "{switch} {error}");
        }
    }

    /// With every model out of quota the take fails with its own code (the switch off too); the
    /// clean-up's models running out still inserts the recognised text, and says why.
    #[tokio::test(start_paused = true)]
    async fn with_every_model_out_of_quota_the_take_fails_with_quota_and_a_clean_up_keeps_the_raw_text() {
        let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"], &[], false, OutputMode::WholeTake);
        let (a, b) = (Arc::new(FakeTranscriber::quota()), Arc::new(FakeTranscriber::quota()));
        let mut r = rig_fallback(&engines, &[("qwen-audio-3.1-asr-flash", a.clone()), ("qwen3-asr-flash", b.clone())], &[], FakeInjector::paste());
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Quota, message, .. } if message.starts_with("额度已用完")), "{fx:?}");
        assert!(r.injector.injected().is_empty());
        assert_eq!((a.calls(), b.calls()), (1, 1));

        let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash"], &["qwen3.8-flash", "qwen3.8-max"], false, OutputMode::WholeTake);
        let (p, q) = (Arc::new(FakeRefiner::quota()), Arc::new(FakeRefiner::quota()));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash", Arc::new(FakeTranscriber::ok("识别出的原文")))],
            &[("qwen3.8-flash", p.clone()), ("qwen3.8-max", q.clone())],
            FakeInjector::paste(),
        );
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { text, refined: false, refine_error: Some(e), .. } if text == "识别出的原文" && e.starts_with("额度已用完")),
            "{fx:?}"
        );
        assert_eq!((p.calls(), q.calls()), (1, 1));

        // No fallback models: a used-up model fails the take with the same code.
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::quota(), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Quota, .. }), "{fx:?}");
    }

    /// A voice edit goes along both chains: its instruction is recognised and its rewrite written by
    /// the next models (docs/dictation.md §19).
    #[tokio::test(start_paused = true)]
    async fn a_voice_edit_goes_along_both_chains() {
        let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"], &["qwen3.8-flash", "qwen3.8-max"], false, OutputMode::WholeTake);
        let rewrite = Arc::new(FakeRefiner::ok(REWRITE).with_model("qwen3.8-max"));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash", Arc::new(FakeTranscriber::quota())), ("qwen3-asr-flash", Arc::new(FakeTranscriber::ok(INSTRUCTION)))],
            &[("qwen3.8-flash", Arc::new(FakeRefiner::quota())), ("qwen3.8-max", rewrite.clone())],
            FakeInjector::paste().with_selection(SELECTION),
        );
        r.start_edit_open(vec![Modifier::Alt]).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, raw_text, .. } if text == REWRITE && raw_text == INSTRUCTION), "{fx:?}");
        assert_eq!(rewrite.edits().len(), 1);
        let entry = record(&fx).unwrap();
        assert_eq!((entry.asr_model.as_str(), entry.refine_model.as_deref()), ("qwen3-asr-flash", Some("qwen3.8-max")));
        assert_eq!(r.injector.injected(), vec![REWRITE.to_owned()]);
    }

    /// 边说边输入 on a realtime model whose day is used up, the local streaming model installed and
    /// shown: once a model taking whole recordings stands in, the take runs whole through the chain
    /// and the stand-in writes its text; the local model only shows its words. Regression,
    /// 2026-11-23 (the user's decision after the review of 边说边输入 on realtime models): the local
    /// model's sentences were the take's text then, and were typed sentence by sentence.
    #[tokio::test(start_paused = true)]
    async fn regression_a_whole_take_stand_in_runs_a_streaming_take_whole_not_on_the_local_model() {
        use crate::engines::{FallbackModel, FallbackSettings};
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let settings = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: [(ProviderId::Aliyun, ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), ..Default::default() })].into(),
            refine_enabled: false,
            output_mode: OutputMode::LiveInject,
            asr_fallback: FallbackSettings {
                enabled: true,
                on_outage: false,
                models: vec![FallbackModel { provider: ProviderId::Aliyun, model: "qwen-audio-3.1-asr-flash".into() }],
            },
            ..EngineSettings::default()
        };
        let library = FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID).scan();
        let engines = ResolvedEngines::resolve_with_models(&settings, &secrets, &TEST_BUILT_IN, &library);
        let refused_stream = Arc::new(FakeStreaming::failing_open("task-failed: AllocationQuota.FreeTierOnly"));
        let realtime = Arc::new(FakeTranscriber::quota().with_stream(refused_stream.clone()));
        let whole = Arc::new(FakeTranscriber::ok("整段识别的文字"));
        let local = local_words();
        let (audio, injector) = (Arc::new(FakeAudio::speech()), Arc::new(FakeInjector::paste()));
        let (levels_tx, levels) = broadcast::channel(64);
        let unused = Arc::new(FakeTranscriber::ok("unused"));
        let factory = crate::dictation::fakes::factory_by_model(
            &[("qwen-audio-3.1-asr-flash-streaming", realtime.clone()), ("qwen-audio-3.1-asr-flash", whole.clone())],
            &[],
        );
        let ports = DictationPorts { factory, streaming: Some(local.clone()), ..ports_with(audio.clone(), unused.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber: unused, refiner: None, injector, levels };
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::LiveInject, None), "the realtime model streams");
        // The first take finds the realtime model out of quota: recognised whole by the next model.
        r.start_open().await;
        r.engine.stop().unwrap();
        r.run_to_terminal().await;
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // From now on the model taking whole recordings stands in: the streaming mode runs whole.
        assert!(!r.engine.live_enabled(), "no source writes a streaming take now");
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::WholeTake, Some("the fallback model standing in takes whole recordings only")));
        let pasted_before = r.injector.injected().len();
        r.start_open().await;
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
        assert!(captions(&phases).iter().all(|l| l.source == Some(LiveSource::Local)), "the local model still shows its words: {phases:?}");
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, .. } if text == "整段识别的文字"), "{fx:?}");
        assert_eq!(r.injector.injected()[pasted_before..].to_vec(), vec!["整段识别的文字".to_owned()], "typed once, the stand-in's text");
        assert_eq!(record(&fx).unwrap().asr_model, "qwen-audio-3.1-asr-flash");
    }

    /// A realtime selected model that ran out: its stream fails, the take is recognised whole by the
    /// next model (one more refusal, which marks it), and the next take does not stream at all —
    /// the next model takes whole recordings. With quota, the stream's model is the receipt.
    #[tokio::test(start_paused = true)]
    async fn a_used_up_realtime_model_degrades_to_the_next_models_whole_take() {
        let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash-streaming", "qwen-audio-3.1-asr-flash"], &[], true, OutputMode::WholeTake);
        let refused_stream = Arc::new(FakeStreaming::failing_open("task-failed: AllocationQuota.FreeTierOnly"));
        let realtime = Arc::new(FakeTranscriber::quota().with_stream(refused_stream.clone()));
        let whole = Arc::new(FakeTranscriber::ok("整段识别的文字"));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash-streaming", realtime.clone()), ("qwen-audio-3.1-asr-flash", whole.clone())],
            &[],
            FakeInjector::paste(),
        );
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::StreamingFinal, None));
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, .. } if text == "整段识别的文字"), "{fx:?}");
        assert_eq!(record(&fx).unwrap().asr_model, "qwen-audio-3.1-asr-flash");
        assert_eq!((refused_stream.opens(), realtime.calls(), whole.calls()), (1, 1, 1));
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        assert!(!r.engine.live_enabled(), "the model with quota left takes whole recordings only");
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::WholeTake, None));
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, .. }), "{fx:?}");
        assert_eq!((refused_stream.opens(), realtime.calls(), whole.calls()), (1, 1, 2));

        // With quota, the take is the stream's text, and its model the receipt.
        let stream = Arc::new(FakeStreaming::script());
        let realtime = Arc::new(FakeTranscriber::ok("unused").with_stream(stream.clone()));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash-streaming", realtime.clone()), ("qwen-audio-3.1-asr-flash", whole.clone())],
            &[],
            FakeInjector::paste(),
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.current == "今天")).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::StreamingFinal, .. }), "{fx:?}");
        let entry = record(&fx).unwrap();
        assert_eq!(
            (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
            ("qwen-audio-3.1-asr-flash-streaming", Some(ProviderId::Aliyun), None),
            "the selected model's own stream"
        );
        assert_eq!(realtime.calls(), 0);
    }

    /// Regression (goal review 2026-10-04): the pages showed 边说边识别 in effect after a realtime
    /// selected model ran out and a model taking whole recordings only stood in, while the takes
    /// ran whole. The status projected through the engine's ledger says what the next take runs
    /// with — the stand-in's mode, a realtime stand-in's stream, the selected model again after
    /// 重新检查 — and keeps the realtime model as the live source.
    #[tokio::test(start_paused = true)]
    async fn regression_the_status_shows_the_mode_the_next_take_runs_with() {
        for (stand_in, streams) in [("qwen-audio-3.1-asr-flash", false), ("qwen-audio-3.1-asr-flash-message", true)] {
            let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash-streaming", stand_in], &[], true, OutputMode::WholeTake);
            let realtime = Arc::new(FakeTranscriber::quota().with_stream(Arc::new(FakeStreaming::failing_open("task-failed: AllocationQuota.FreeTierOnly"))));
            let next = FakeTranscriber::ok("候补模型的文字");
            let next = Arc::new(if streams { next.with_stream(Arc::new(FakeStreaming::script())) } else { next });
            let mut r = rig_fallback(&engines, &[("qwen-audio-3.1-asr-flash-streaming", realtime), (stand_in, next)], &[], FakeInjector::paste());
            let agrees = |r: &Rig, mode: OutputMode| {
                let status = engines.status_with(r.engine.quota());
                assert_eq!((status.effective_output_mode, status.live_ready), (r.engine.effective_output_mode().0, r.engine.live_enabled()), "{stand_in}");
                assert_eq!((status.effective_output_mode, status.live_source), (mode, Some(LiveSource::Stream)), "{stand_in}");
            };
            agrees(&r, OutputMode::StreamingFinal);
            r.start_open().await;
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.degraded.is_some())).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "候补模型的文字"), "{fx:?}");
            agrees(&r, if streams { OutputMode::StreamingFinal } else { OutputMode::WholeTake });
            r.engine.quota().clear(ServiceKind::Asr);
            agrees(&r, OutputMode::StreamingFinal);
        }
    }

    /// Regression (plan review 2026-10-04): a fallback model's stream pastes a sentence in
    /// `live_inject`, then fails, and the remainder finds every model out of quota. The take ends
    /// with what was pasted and says why — and the history names the fallback stream's model, not
    /// the selected one; a flush that fails after a pasted sentence keeps that model too.
    #[tokio::test(start_paused = true)]
    async fn regression_pasted_sentences_of_a_fallback_stream_keep_its_model_in_the_history() {
        for failing_finish in [false, true] {
            let engines = resolved_fallback(&["qwen-audio-3.1-asr-flash-streaming", "qwen-audio-3.1-asr-flash-message"], &[], true, OutputMode::LiveInject);
            let fallback_stream = if failing_finish { FakeStreaming::script().failing_finish() } else { FakeStreaming::erroring_after(5) };
            let selected = Arc::new(FakeTranscriber::quota().with_stream(Arc::new(FakeStreaming::script())));
            let fallback = Arc::new(FakeTranscriber::quota().with_stream(Arc::new(fallback_stream)));
            let mut r = rig_fallback(
                &engines,
                &[("qwen-audio-3.1-asr-flash-streaming", selected.clone()), ("qwen-audio-3.1-asr-flash-message", fallback.clone())],
                &[],
                FakeInjector::paste(),
            );
            // The selected model ran out before this take.
            r.engine.quota().mark(&asr_key(&engines, "qwen-audio-3.1-asr-flash-streaming"), crate::dictation::SwitchReason::Quota);
            r.start_open().await;
            r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
            wait_until(|| r.injector.injected().len() == 1).await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            match phase(&fx) {
                DictationPhase::Done { text, mode: OutputMode::LiveInject, live_error: Some(e), .. } => {
                    assert!(text.starts_with("你好，世界。"), "{failing_finish}: {text}");
                    assert!(e.contains("额度已用完") || e.contains("fake flush failed"), "{failing_finish}: {e}");
                }
                other => panic!("{failing_finish}: {other:?}"),
            }
            let entry = record(&fx).unwrap();
            assert_eq!(
                (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
                ("qwen-audio-3.1-asr-flash-message", Some(ProviderId::Aliyun), Some(SwitchReason::Quota)),
                "{failing_finish}"
            );
            assert_eq!(selected.calls(), 0, "{failing_finish}: the used-up model is not asked");
        }
    }

    /// docs/dictation.md §3.14: with 服务出错时也改用候补 on, a realtime model's stream that fails
    /// mid-take is not switched to another model's stream — what it pasted stays pasted, once — and
    /// the take degrades as before: the rest is recognised whole along the chain, where the failing
    /// selected model hands it to the next. The history names who wrote the last text, and why.
    #[tokio::test(start_paused = true)]
    async fn with_the_switch_on_a_stream_failing_mid_take_degrades_and_its_remainder_moves_on() {
        let engines =
            on_outage(resolved_fallback(&["qwen-audio-3.1-asr-flash-streaming", "qwen-audio-3.1-asr-flash-message"], &[], true, OutputMode::LiveInject));
        let (stream, other_stream) = (Arc::new(FakeStreaming::erroring_after(5)), Arc::new(FakeStreaming::script()));
        let selected = Arc::new(FakeTranscriber::failing(server_error(500)).with_stream(stream.clone()));
        let fallback = Arc::new(FakeTranscriber::ok("补齐的句子。").with_stream(other_stream.clone()));
        let mut r = rig_fallback(
            &engines,
            &[("qwen-audio-3.1-asr-flash-streaming", selected.clone()), ("qwen-audio-3.1-asr-flash-message", fallback.clone())],
            &[],
            FakeInjector::paste(),
        );
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
        wait_until(|| r.injector.injected().len() == 1).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::LiveInject, live_error: Some(_), .. }), "{fx:?}");
        let injected = r.injector.injected();
        assert_eq!(injected.len(), 2, "{injected:?}");
        assert!(injected[0].starts_with("你好，世界。") && injected[1].starts_with("补齐的句子。"), "{injected:?}");
        assert_eq!((stream.opens(), other_stream.opens()), (1, 0), "no other stream mid-take");
        assert_eq!((selected.calls(), fallback.calls()), (1, 1));
        let entry = record(&fx).unwrap();
        assert_eq!(
            (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
            ("qwen-audio-3.1-asr-flash-message", Some(ProviderId::Aliyun), Some(SwitchReason::Outage))
        );
    }

    /// The built-in service's day used up and a fallback model standing in for it: 边说边输入 and
    /// 边说边识别 run as a whole take through the chain — one request for the take, not one a
    /// sentence. Regression, 2026-11-24 (the user's decision 「候补模型顶替时可以修改为整段识别」): the
    /// built-in service's sentence-by-sentence recognition went on through the chain, each sentence
    /// a request to the user's own fallback service.
    #[tokio::test(start_paused = true)]
    async fn regression_a_fallback_standing_in_for_the_built_in_service_runs_a_streaming_take_whole() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let engines = resolved_fallback_with(&PREVIEWING, ProviderId::Builtin, &["qwen-audio-3.1-asr-flash"], &[], true, OutputMode::LiveInject);
        let builtin = Arc::new(FakeTranscriber::quota());
        let fallback = Arc::new(FakeTranscriber::ok("候补模型识别的整段。"));
        let mut r = rig_fallback(
            &engines,
            &[(crate::engines::DEFAULT_ASR_MODEL, builtin.clone()), ("qwen-audio-3.1-asr-flash", fallback.clone())],
            &[],
            FakeInjector::paste(),
        );
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::LiveInject, None), "the built-in service has its day");
        // The first take finds the built-in service's day used up: the fallback model answers.
        r.start_open().await;
        r.engine.stop().unwrap();
        r.run_to_terminal().await;
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        // From now on the fallback model stands in: the streaming mode runs whole.
        assert!(!r.engine.live_enabled(), "no source writes a streaming take now");
        assert_eq!(r.engine.effective_output_mode(), (OutputMode::WholeTake, Some("the fallback model standing in takes whole recordings only")));
        let (asked_before, pasted_before) = (fallback.calls(), r.injector.injected().len());
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, .. } if text == "候补模型识别的整段。"), "{fx:?}");
        assert_eq!(fallback.calls() - asked_before, 1, "one request for the take");
        assert_eq!(r.injector.injected()[pasted_before..].to_vec(), vec!["候补模型识别的整段。".to_owned()]);
    }

    /// docs/dictation.md §3.5, §18.4: a scene asking for 边说边输入 while a fallback model stands in
    /// for the built-in service runs whole, and its note says that a fallback model stands in for
    /// the built-in service. Regression, the review of 2026-11-24: the note said
    /// 「当前使用的备用模型只能整段识别」, untrue when the fallback model is a realtime one.
    #[tokio::test(start_paused = true)]
    async fn regression_a_streaming_scene_while_a_fallback_stands_in_for_the_built_in_service_says_so() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let engines = resolved_fallback_with(&PREVIEWING, ProviderId::Builtin, &["qwen-audio-3.1-asr-flash"], &[], true, OutputMode::WholeTake);
        let builtin = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
        let fallback = Arc::new(FakeTranscriber::ok("候补模型识别的整段。"));
        let (audio, injector, unused) = (Arc::new(FakeAudio::speech()), Arc::new(FakeInjector::paste()), Arc::new(FakeTranscriber::ok("unused")));
        let (levels_tx, levels) = broadcast::channel(64);
        let factory = crate::dictation::fakes::factory_by_model(
            &[(crate::engines::DEFAULT_ASR_MODEL, builtin.clone()), ("qwen-audio-3.1-asr-flash", fallback.clone())],
            &[],
        );
        let probe = Arc::new(FakeProbe::app("slack", "Slack", None));
        let ports = DictationPorts { factory, probe: Some(probe), ..ports_with(audio.clone(), unused.clone(), None, injector.clone()) };
        let (engine, rx) = DictationEngine::new(ports, &engines, levels_tx);
        let mut r = Rig { engine, rx, audio, transcriber: unused, refiner: None, injector, levels };
        r.engine.set_scenes(Arc::new(vec![scene_with(
            "实时",
            &["slack"],
            &[],
            crate::scenes::SceneOverrides { output_mode: Some(OutputMode::LiveInject), ..Default::default() },
        )]));
        r.engine.quota().mark(&asr_key(&engines, crate::engines::DEFAULT_ASR_MODEL), SwitchReason::Quota);
        r.start_probed().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        let note = "场景要求「边说边输入」，但当前由备用模型代替内置服务，本次按整段输出处理";
        assert!(
            matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::WholeTake, live_error: Some(e), text, .. } if e == note && text == "候补模型识别的整段。"),
            "{fx:?}"
        );
        assert_eq!((builtin.calls(), fallback.calls()), (0, 1));
    }

    /// docs/dictation.md §3.5, §12: whether a fallback model stands in is read when the take starts
    /// (its output mode) and again when the device opens (its live plan). Regression, the review of
    /// 2026-11-24: when the built-in service ran out in between (another request on the same chain,
    /// such as 试识别 or the hosted speech service), a 边说边识别 take kept its streaming mode with
    /// nothing recognising it: no worker, nothing flushed, and after the release it waited in
    /// Processing until cancelled. Now it runs as a whole take through the chain.
    #[tokio::test(start_paused = true)]
    async fn regression_a_stand_in_that_begins_while_the_device_opens_runs_the_streaming_take_whole() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let engines = resolved_fallback_with(&PREVIEWING, ProviderId::Builtin, &["qwen-audio-3.1-asr-flash"], &[], true, OutputMode::StreamingFinal);
        let builtin = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
        let fallback = Arc::new(FakeTranscriber::ok("候补模型识别的整段。"));
        let mut r = rig_fallback(
            &engines,
            &[(crate::engines::DEFAULT_ASR_MODEL, builtin.clone()), ("qwen-audio-3.1-asr-flash", fallback.clone())],
            &[],
            FakeInjector::paste(),
        );
        let fx = r.engine.start().unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Listening { ready: false, .. }), "{fx:?}");
        assert_eq!(r.engine.take.mode, OutputMode::StreamingFinal, "the built-in service had its day when the key went down");
        // The built-in service runs out before the device has opened.
        r.engine.quota().mark(&asr_key(&engines, crate::engines::DEFAULT_ASR_MODEL), SwitchReason::Quota);
        r.next().await;
        r.next().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::WholeTake, .. } if text == "候补模型识别的整段。"), "{fx:?}");
        assert_eq!((builtin.calls(), fallback.calls()), (0, 1), "one whole-take request, to the fallback model");
    }

    /// The built-in preview decodes the sentence again through the take's chain (docs/dictation.md
    /// §11.8): when the built-in service runs out mid-take, the fallback model answers the flush's
    /// last request, and the history names it.
    #[tokio::test(start_paused = true)]
    async fn a_built_in_preview_whose_flush_the_fallback_answers_records_the_fallback() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..TEST_BUILT_IN };
        let engines = resolved_fallback_with(&PREVIEWING, ProviderId::Builtin, &["qwen-audio-3.1-asr-flash"], &[], true, OutputMode::StreamingFinal);
        assert_eq!(engines.live_source(), Some(LiveSource::Cloud));
        // The preview's first request is the built-in service's; then it runs out.
        let builtin = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT).quota_after(1));
        let fallback = Arc::new(FakeTranscriber::ok("候补模型识别的句子。"));
        let mut r = rig_fallback(
            &engines,
            &[(crate::engines::DEFAULT_ASR_MODEL, builtin.clone()), ("qwen-audio-3.1-asr-flash", fallback.clone())],
            &[],
            FakeInjector::paste(),
        );
        r.start_open().await;
        // Two previews may be out at once: the words shown are the built-in service's, or already
        // those of the fallback model, whose answer is the newer one.
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.current.is_empty())).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, mode: OutputMode::StreamingFinal, .. } if text == "候补模型识别的句子。"), "{fx:?}");
        let entry = record(&fx).unwrap();
        assert_eq!(
            (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
            ("qwen-audio-3.1-asr-flash", Some(ProviderId::Aliyun), Some(SwitchReason::Quota)),
            "the flush's last request was the fallback's"
        );
        // The second request met the used-up quota, a preview or the flush; nothing is asked of the
        // built-in service after that.
        assert_eq!(builtin.calls(), 2);
        assert_eq!(fallback.usage_calls().last().map(|c| c.purpose), Some(crate::usage::UsagePurpose::Take));
    }

    /// docs/dictation.md §29: what the local engine says about how it recognised (the GPU failed,
    /// the CPU did it) reaches the history; a take without a note records none.
    #[tokio::test(start_paused = true)]
    async fn the_recogniser_s_backend_note_reaches_the_history() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("原文").with_note(AsrNote::GpuFailedRanOnCpu), None, FakeInjector::paste(), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().asr_note, Some(AsrNote::GpuFailedRanOnCpu), "{fx:?}");
        let mut plain = rig(FakeAudio::speech(), FakeTranscriber::ok("原文"), None, FakeInjector::paste(), false);
        plain.start_open().await;
        plain.engine.stop().unwrap();
        let fx = plain.run_to_terminal().await;
        assert_eq!(record(&fx).unwrap().asr_note, None);
    }

    /// A configuration changed while recording: the stop recognises with the new client, and the
    /// history names the model that did (docs/dictation.md §3.5).
    #[tokio::test(start_paused = true)]
    async fn a_mid_take_configuration_change_records_the_model_that_recognised() {
        let before = resolved_fallback(&["qwen-audio-3.1-asr-flash"], &[], false, OutputMode::WholeTake);
        let after = resolved_fallback(&["qwen3-asr-flash"], &[], false, OutputMode::WholeTake);
        let first = Arc::new(FakeTranscriber::ok("旧客户端").with_model("qwen-audio-3.1-asr-flash"));
        let second = Arc::new(FakeTranscriber::ok("新客户端").with_model("qwen3-asr-flash-2026-09-08"));
        let mut r = rig_fallback(&before, &[("qwen-audio-3.1-asr-flash", first.clone()), ("qwen3-asr-flash", second.clone())], &[], FakeInjector::paste());
        r.start_open().await;
        r.engine.configure(&after);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "新客户端"), "{fx:?}");
        assert_eq!(record(&fx).unwrap().asr_model, "qwen3-asr-flash-2026-09-08", "the client's own receipt");
        assert_eq!((first.calls(), second.calls()), (0, 1));
    }

    // ---- usage (docs/dictation.md §27) --------------------------------------------------------

    /// A metering whose notes the test reads.
    fn usage_metering() -> (Metering, Arc<Mutex<Vec<crate::usage::UsageNote>>>) {
        let notes = Arc::new(Mutex::new(Vec::new()));
        let sink = notes.clone();
        (Metering::new("6f1c2d3e-0000-4000-8000-000000000001", "voltip/test (linux)", UsageOrigin::ThisDevice, move |n| sink.lock().push(n)), notes)
    }

    fn used(notes: &Mutex<Vec<crate::usage::UsageNote>>) -> Vec<(ServiceKind, ProviderId, crate::usage::UsagePurpose)> {
        notes
            .lock()
            .iter()
            .filter_map(|n| match n {
                crate::usage::UsageNote::Used(e) => Some((e.service, e.provider, e.purpose)),
                crate::usage::UsageNote::Quota(_) | crate::usage::UsageNote::Refine(_) => None,
            })
            .collect()
    }

    /// docs/dictation.md §27: every client of a chain is metered as its own provider's, so the
    /// record names the one that answered; the factory gets the metering with every configuration
    /// it builds (its built-in clients send the headers). Without a metering nothing is wrapped.
    #[tokio::test]
    async fn every_link_of_a_chain_is_metered_as_its_own_provider() {
        let engines = resolved_fallback_with(
            &TEST_BUILT_IN,
            ProviderId::Builtin,
            &["qwen-audio-3.1-asr-flash"],
            &["qwen3.8-flash", "qwen3.8-plus"],
            false,
            OutputMode::WholeTake,
        );
        let (builtin, fallback) = (Arc::new(FakeTranscriber::quota()), Arc::new(FakeTranscriber::ok("候补模型识别的句子。")));
        let refiner = Arc::new(FakeRefiner::ok("润色后。"));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let factory: EngineFactory = {
            let (seen, builtin, fallback, refiner) = (seen.clone(), builtin.clone(), fallback.clone(), refiner.clone());
            Arc::new(move |e: &ResolvedEngines| {
                seen.lock().push((e.asr_provider, e.metering.is_some()));
                let t: Arc<dyn Transcriber> = if e.asr_model == crate::engines::DEFAULT_ASR_MODEL { builtin.clone() } else { fallback.clone() };
                (t, Some(refiner.clone() as Arc<dyn Refiner>))
            })
        };
        let (metering, notes) = usage_metering();
        let (t, r) = engine_clients(&factory, &engines, &QuotaLedger::default(), Some(&metering));
        let wav = wav::encode_pcm16(&[100; 1600], 16_000);
        t.transcribe_as(&wav, None, &[], &AsrCall::take(None)).await.unwrap();
        r.unwrap().refine("原文", &RefineHints::default()).await.unwrap();
        assert_eq!(builtin.calls(), 1, "the built-in service was asked first");
        assert_eq!(
            used(&notes),
            [
                (ServiceKind::Asr, ProviderId::Aliyun, crate::usage::UsagePurpose::Take),
                (ServiceKind::Llm, ProviderId::Aliyun, crate::usage::UsagePurpose::Refine)
            ],
            "the fallback that answered, not the selected built-in service"
        );
        assert!(!seen.lock().is_empty() && seen.lock().iter().all(|(_, metered)| *metered), "{:?}", seen.lock());
        assert!(seen.lock().iter().any(|(p, _)| *p == ProviderId::Builtin) && seen.lock().iter().any(|(p, _)| *p == ProviderId::Aliyun));

        seen.lock().clear();
        let (plain, _) = engine_clients(&factory, &engines, &QuotaLedger::default(), None);
        plain.transcribe(&wav, None, &[]).await.unwrap();
        assert!(seen.lock().iter().all(|(_, metered)| !*metered));
        assert_eq!(used(&notes).len(), 2, "nothing more recorded");
    }

    /// docs/dictation.md §10.10: a model under terms gets no client in a fallback chain, so a request
    /// whose service ran out of quota is never answered by it, in the app as in the speech service
    /// (both build their clients here); the next model of this device answers instead.
    #[tokio::test]
    async fn a_chain_builds_no_client_for_a_model_under_terms() {
        let mut library = FakeModels::new(1).with_installed(crate::models::DEFAULT_LOCAL_MODEL_ID).with_medasr().with_installed(FAKE_MEDICAL_MODEL_ID).scan();
        for m in &mut library {
            if let Some(terms) = &mut m.terms {
                terms.accepted = true;
            }
        }
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let settings = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: [(ProviderId::Aliyun, ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash".into()), ..Default::default() })].into(),
            asr_fallback: crate::engines::FallbackSettings {
                enabled: true,
                on_outage: false,
                models: vec![
                    crate::engines::FallbackModel { provider: ProviderId::Local, model: FAKE_MEDICAL_MODEL_ID.into() },
                    crate::engines::FallbackModel { provider: ProviderId::Local, model: crate::models::DEFAULT_LOCAL_MODEL_ID.into() },
                ],
            },
            refine_enabled: false,
            ..EngineSettings::default()
        };
        let engines = ResolvedEngines::resolve_with_models(&settings, &secrets, &TEST_BUILT_IN, &library);
        let (remote, local) = (Arc::new(FakeTranscriber::quota()), Arc::new(FakeTranscriber::ok("本机模型识别的句子。")));
        let built = Arc::new(Mutex::new(Vec::new()));
        let factory: EngineFactory = {
            let (built, remote, local) = (built.clone(), remote.clone(), local.clone());
            Arc::new(move |e: &ResolvedEngines| {
                built.lock().push(e.local_model.as_ref().map_or_else(|| format!("{:?}", e.asr_provider), |m| m.id.clone()));
                let t: Arc<dyn Transcriber> = if e.is_local() { local.clone() } else { remote.clone() };
                (t, None)
            })
        };
        let (t, _) = engine_clients(&factory, &engines, &QuotaLedger::default(), None);
        let out = t.transcribe(&wav::encode_pcm16(&[100; 1600], 16_000), None, &[]).await.unwrap();
        assert_eq!(out.text, "本机模型识别的句子。");
        assert_eq!((remote.calls(), local.calls()), (1, 1));
        assert_eq!(*built.lock(), ["Aliyun".to_owned(), crate::models::DEFAULT_LOCAL_MODEL_ID.to_owned()], "no client for MedASR");
    }

    /// The engine meters its clients from the start, after a configuration change, and those of a
    /// 重新识别 on other models (docs/dictation.md §26.4, §27).
    #[tokio::test]
    async fn the_engines_clients_are_metered_from_the_start_and_after_every_rebuild() {
        let engines = resolved(false, None);
        let (metering, notes) = usage_metering();
        let (levels_tx, _levels) = broadcast::channel(8);
        let ports = ports_with(Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok("好")), None, Arc::new(FakeInjector::paste()));
        let (mut engine, _rx) = DictationEngine::metered(ports, &engines, levels_tx, Some(metering));
        let wav = wav::encode_pcm16(&[100; 1600], 16_000);
        engine.transcriber().transcribe(&wav, None, &[]).await.unwrap();
        engine.configure(&engines);
        engine.transcriber().transcribe(&wav, None, &[]).await.unwrap();
        engine.clients_for(&engines, None).transcriber.transcribe_as(&wav, None, &[], &AsrCall::take(Some(UsageOrigin::Retake))).await.unwrap();
        assert_eq!(used(&notes).len(), 3);
        assert!(matches!(notes.lock().last(), Some(crate::usage::UsageNote::Used(e)) if e.origin == UsageOrigin::Retake && e.amount == 100));
    }

    /// docs/dictation.md §27: a take's usage names where it came from — this device, a paired
    /// phone by its name, a kept recording recognised again — for its recognition and its clean-up.
    #[tokio::test(start_paused = true)]
    async fn every_take_is_recorded_with_its_origin() {
        let (metering, notes) = usage_metering();
        let audio = Arc::new(FakeAudio::speech());
        let transcriber = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
        let refiner = Some(Arc::new(FakeRefiner::ok("你好，世界。")));
        let injector = Arc::new(FakeInjector::paste());
        let (levels_tx, levels) = broadcast::channel(64);
        let ports = ports_with(audio.clone(), transcriber.clone(), refiner.clone(), injector.clone());
        let (engine, rx) = DictationEngine::metered(ports, &resolved(true, None), levels_tx, Some(metering));
        let mut r = Rig { engine, rx, audio, transcriber, refiner, injector, levels };

        r.start_open().await;
        r.engine.stop().unwrap();
        assert!(matches!(phase(&r.run_to_terminal().await), DictationPhase::Done { .. }));
        tokio::time::advance(DWELL).await;
        r.drain().await;

        let phone = UsageOrigin::Phone { name: "Pixel 9".into() };
        r.engine.start_from_origin(Arc::new(FakeAudio::speech()), phone.clone()).unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Listening { ready: true, .. })).await;
        r.engine.stop().unwrap();
        assert!(matches!(phase(&r.run_to_terminal().await), DictationPhase::Done { .. }));
        tokio::time::advance(DWELL).await;
        r.drain().await;

        let wav = crate::dictation::fakes::speech_recording(1500).wav;
        r.engine
            .retake(Retake { recording: Uuid::new_v4(), kind: TakeKind::Dictation, audio: RetakeAudio::Wav(wav), duration_ms: 1500, app: None, clients: None })
            .unwrap();
        assert!(matches!(phase(&r.run_to_terminal().await), DictationPhase::Done { .. }));

        let origins: Vec<_> = notes
            .lock()
            .iter()
            .filter_map(|n| match n {
                crate::usage::UsageNote::Used(e) => Some((e.service, e.origin.clone())),
                crate::usage::UsageNote::Quota(_) | crate::usage::UsageNote::Refine(_) => None,
            })
            .collect();
        assert_eq!(
            origins,
            [
                (ServiceKind::Asr, UsageOrigin::ThisDevice),
                (ServiceKind::Llm, UsageOrigin::ThisDevice),
                (ServiceKind::Asr, phone.clone()),
                (ServiceKind::Llm, phone),
                (ServiceKind::Asr, UsageOrigin::Retake),
                (ServiceKind::Llm, UsageOrigin::Retake),
            ]
        );
    }

    // ---- the audio cache (docs/dictation.md §26) ----------------------------------------------

    fn kept_new(effects: &[Effect]) -> Option<&NewRecording> {
        effects.iter().find_map(|e| if let Effect::Keep(k) = e { Some(k.as_ref()) } else { None })
    }

    fn kept_statuses(effects: &[Effect]) -> Vec<(Uuid, KeptStatus)> {
        effects.iter().filter_map(|e| if let Effect::Kept { recording, status } = e { Some((*recording, status.clone())) } else { None }).collect()
    }

    fn slack() -> AppRef {
        AppRef { id: "slack".into(), name: "Slack".into() }
    }

    /// A take the runtime keeps: its recording before it is recognised, under the id the status
    /// names, then linked to the entry made from it (after the entry, so the runtime finds it).
    #[tokio::test(start_paused = true)]
    async fn a_kept_take_keeps_its_recording_and_links_it_to_its_entry() {
        let mut r = happy();
        r.engine.set_keep_audio(true);
        r.start_open().await;
        let fx = r.engine.stop().unwrap();
        assert!(kept_new(&fx).is_none(), "nothing is kept before the recording came back");
        let fx = r.next().await;
        let new = kept_new(&fx).expect("the stopped take keeps its recording");
        assert_eq!(new.duration_ms, 1500);
        assert!(matches!(&new.audio, KeptAudio::Wav(wav) if wav.starts_with(b"RIFF")), "the WAV the recogniser is given");
        assert!(new.at_ms > 0 && new.app.is_none());
        assert!(!format!("{new:?}").contains("RIFF"), "the debug form names the size only");
        let id = new.id;
        assert_eq!(r.engine.status().recording, Some(id));
        assert!(!r.engine.status().retake);
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, .. }), "{fx:?}");
        let entry = record(&fx).expect("an entry").id;
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Recognized { entry })]);
        let recorded = fx.iter().position(|e| matches!(e, Effect::Record(_)));
        let linked = fx.iter().position(|e| matches!(e, Effect::Kept { .. }));
        assert!(recorded < linked, "the entry is recorded before the recording points at it: {fx:?}");
        assert_eq!(r.engine.status().recording, Some(id), "the done pill still names it");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        assert_eq!(r.engine.status().recording, None, "idle forgets it");
    }

    /// A take that gives no text keeps its recording with why; a take whose paste failed made an
    /// entry, and its recording points at it.
    #[tokio::test(start_paused = true)]
    async fn a_failed_take_reports_its_kept_recording_with_why() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::err("401 unauthorized"), None, FakeInjector::paste(), false);
        r.engine.set_keep_audio(true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.next().await;
        let id = kept_new(&fx).expect("kept").id;
        let fx = r.run_to_terminal().await;
        assert!(record(&fx).is_none());
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Failed { code: FailureCode::Asr, message: "asr: 401 unauthorized".into() })]);

        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::err("denied"), false);
        r.engine.set_keep_audio(true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.next().await;
        let id = kept_new(&fx).expect("kept").id;
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Inject, text: Some(_), .. }), "{fx:?}");
        let entry = record(&fx).expect("an undelivered text is recorded").id;
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Recognized { entry })], "the entry holds the text");
    }

    #[tokio::test(start_paused = true)]
    async fn a_take_cancelled_while_processing_keeps_its_recording_as_cancelled() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::slow("late", Duration::from_secs(5)), None, FakeInjector::paste(), false);
        r.engine.set_keep_audio(true);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.next().await;
        let id = kept_new(&fx).expect("kept").id;
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::CANCELLED);
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Cancelled)]);
        assert_eq!(r.engine.status().recording, Some(id), "the cancelled pill names it");
    }

    /// Nothing is kept unless the runtime asks; never a voice edit, a silent or too short take,
    /// or a take cancelled while listening (it has no recording yet).
    #[tokio::test(start_paused = true)]
    async fn only_the_takes_the_runtime_asks_for_keep_a_recording() {
        let mut r = happy();
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(kept_new(&fx).is_none() && kept_statuses(&fx).is_empty(), "off by default: {fx:?}");
        assert_eq!(r.engine.status().recording, None);

        for audio in [FakeAudio::silence(), FakeAudio::short()] {
            let mut r = rig(audio, FakeTranscriber::ok("x"), None, FakeInjector::paste(), false);
            r.engine.set_keep_audio(true);
            r.start_open().await;
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::NoSpeech, .. }));
            assert!(kept_new(&fx).is_none() && kept_statuses(&fx).is_empty(), "nothing worth recognising again: {fx:?}");
        }

        let mut r = happy();
        r.engine.set_keep_audio(true);
        r.start_open().await;
        let fx = r.engine.cancel().unwrap();
        assert!(kept_statuses(&fx).is_empty(), "{fx:?}");

        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION), Some(FakeRefiner::ok(REWRITE)));
        r.engine.set_keep_audio(true);
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { .. }), "{fx:?}");
        assert!(kept_new(&fx).is_none() && kept_statuses(&fx).is_empty(), "a voice edit keeps nothing: {fx:?}");
    }

    /// 重新识别: a take without a capture that starts in processing, under the recording's
    /// application and scene, whose text goes to the clipboard — never pasted into whatever is in
    /// front now — and into a new entry the recording then points at.
    #[tokio::test(start_paused = true)]
    async fn a_retake_recognises_a_kept_recording_onto_the_clipboard() {
        let mut r = happy();
        r.engine.set_keep_audio(true);
        let id = Uuid::new_v4();
        let recording = crate::dictation::fakes::speech_recording(2400);
        let retake =
            Retake { recording: id, kind: TakeKind::Dictation, audio: RetakeAudio::Wav(recording.wav), duration_ms: 2400, app: Some(slack()), clients: None };
        assert!(!format!("{retake:?}").contains("RIFF"), "the debug form names the size only");
        let fx = r.engine.retake(retake).unwrap();
        assert!(matches!(phase(&fx), DictationPhase::Processing { stage: ProcessingStage::Transcribing, preview: None, .. }), "{fx:?}");
        let status = r.engine.status().clone();
        assert_eq!((status.session, status.kind, status.recording, status.retake), (1, TakeKind::Dictation, Some(id), true));
        assert_eq!(status.context.map(|c| c.app), Some(slack()));
        // A second take is refused while it runs.
        assert!(matches!(r.engine.start(), Err(DictationError::Busy)));
        let again = Retake { recording: id, kind: TakeKind::Dictation, audio: RetakeAudio::Wav(Vec::new()), duration_ms: 1, app: None, clients: None };
        assert!(matches!(r.engine.retake(again), Err(DictationError::Busy)));
        let fx = r.run_to_terminal().await;
        assert_eq!(r.audio.starts(), 0, "no capture");
        assert!(kept_new(&fx).is_none(), "the recording is not kept twice");
        match phase(&fx) {
            DictationPhase::Done { text, via, refined, duration_ms, mode, closes, .. } => {
                assert_eq!(text, "你好，世界。");
                assert_eq!(*via, Via::Clipboard);
                assert!(*refined);
                assert_eq!(*duration_ms, 2400);
                assert_eq!(*mode, OutputMode::WholeTake);
                // docs/dictation.md §2: a copy on purpose, which the pill does not keep by default.
                assert!(*closes);
            }
            other => panic!("{other:?}"),
        }
        assert!(r.injector.injected().is_empty(), "never pasted");
        assert_eq!(r.injector.clipboard_copies(), vec!["你好，世界。".to_owned()]);
        let entry = record(&fx).expect("a new entry");
        assert_eq!(entry.outcome, Outcome::Inserted { via: Via::Clipboard, check: None });
        assert_eq!(entry.duration_ms, 2400);
        assert_eq!(entry.app, Some(slack()));
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Recognized { entry: entry.id })]);
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        let status = r.engine.status();
        assert!(status.recording.is_none() && !status.retake && status.context.is_none());
        // The next take is an ordinary one again.
        r.start_open().await;
        assert!(!r.engine.status().retake);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, .. }), "{fx:?}");
        assert!(kept_new(&fx).is_some(), "an ordinary take is kept again");
    }

    /// 重新识别 on other models (docs/dictation.md §26.4): the take runs on the clients it was
    /// given — the engine's own recogniser and clean-up are not asked — cleans up or not as chosen,
    /// whatever the engine says, and its entry names the models it ran on. The next take is the
    /// engine's again.
    #[tokio::test(start_paused = true)]
    async fn a_retake_runs_on_the_clients_it_was_given() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok("引擎的识别"), Some(FakeRefiner::ok("引擎的润色")), FakeInjector::paste(), true);
        let other = Arc::new(FakeTranscriber::ok("其他模型的识别"));
        let polish = Arc::new(FakeRefiner::ok("其他模型的润色。"));
        let clients = |refine: Option<bool>| TakeClients {
            transcriber: other.clone(),
            refiner: Some(polish.clone() as Arc<dyn Refiner>),
            refine,
            asr_model: "other-asr".into(),
            refine_model: "other-llm".into(),
            asr_provider: ProviderId::Groq,
            refine_provider: Some(ProviderId::Deepseek),
        };
        let wav = crate::dictation::fakes::speech_recording(1500).wav;
        let retake = |clients: Option<TakeClients>| Retake {
            recording: Uuid::new_v4(),
            kind: TakeKind::Dictation,
            audio: RetakeAudio::Wav(wav.clone()),
            duration_ms: 1500,
            app: None,
            clients,
        };
        assert!(format!("{:?}", retake(Some(clients(None)))).contains("other-asr"), "the debug form names the models");
        r.engine.retake(retake(Some(clients(Some(true))))).unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, raw_text, refined, .. } => {
                assert_eq!((text.as_str(), raw_text.as_str(), *refined), ("其他模型的润色。", "其他模型的识别", true));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!((r.transcriber.calls(), other.calls(), polish.calls()), (0, 1, 1), "the engine's clients are not asked");
        assert_eq!(r.refiner.as_ref().map(|f| f.calls()), Some(0));
        let entry = record(&fx).expect("an entry");
        assert_eq!(entry.asr_model, "other-asr");
        assert!(entry.refine_model.is_some(), "{entry:?}");
        tokio::time::advance(DWELL).await;
        r.drain().await;

        // No clean-up when chosen so, although the engine cleans up.
        r.engine.retake(retake(Some(clients(Some(false))))).unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, refined: false, .. } if text.starts_with("其他模型的识别")), "{fx:?}");
        assert_eq!(polish.calls(), 1, "not asked again");
        assert_eq!(record(&fx).unwrap().refine_model, None);
        tokio::time::advance(DWELL).await;
        r.drain().await;

        // The next ordinary take is the engine's.
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, .. } if text == "引擎的润色"), "{fx:?}");
        assert_eq!((r.transcriber.calls(), other.calls()), (1, 2));
    }

    /// A retake that fails again, or is cancelled, reports the recording with why.
    #[tokio::test(start_paused = true)]
    async fn a_retake_that_gives_no_text_reports_its_recording_again() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::err("503 service unavailable"), None, FakeInjector::paste(), false);
        let id = Uuid::new_v4();
        let wav = crate::dictation::fakes::speech_recording(1500).wav;
        r.engine
            .retake(Retake { recording: id, kind: TakeKind::Dictation, audio: RetakeAudio::Wav(wav.clone()), duration_ms: 1500, app: None, clients: None })
            .unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Failed { code: FailureCode::Asr, text: None, .. }), "{fx:?}");
        assert!(record(&fx).is_none());
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Failed { code: FailureCode::Asr, message: "asr: 503 service unavailable".into() })]);
        assert!(r.engine.status().retake, "the failed pill still belongs to the retake");

        let mut r = rig(FakeAudio::speech(), FakeTranscriber::slow("late", Duration::from_secs(5)), None, FakeInjector::paste(), false);
        r.engine
            .retake(Retake { recording: id, kind: TakeKind::Dictation, audio: RetakeAudio::Wav(wav), duration_ms: 1500, app: None, clients: None })
            .unwrap();
        let fx = r.engine.cancel().unwrap();
        assert_eq!(kept_statuses(&fx), vec![(id, KeptStatus::Cancelled)]);
        tokio::time::advance(Duration::from_secs(10)).await;
        r.drain().await;
        assert!(r.injector.clipboard_copies().is_empty() && r.injector.injected().is_empty());
    }

    // ---------------- insert sessions, the gate and the target window (docs/dictation.md §14.3) ----------------

    use crate::dictation::fakes::InsertEvent;
    use crate::engines::SwitchedWindow;

    fn resolved_switch(switched_window: SwitchedWindow) -> ResolvedEngines {
        let settings = EngineSettings { switched_window, ..EngineSettings::default() };
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    /// Notepad, window 7, as the probe names it when the take starts.
    fn notepad() -> Arc<FakeProbe> {
        let probe = Arc::new(FakeProbe::app("notepad", "Notepad", None));
        probe.set_window(Some(7));
        probe
    }

    impl Rig {
        /// Fold notifications until the take is inserting.
        async fn until_inserting(&mut self) {
            self.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. })).await;
        }
    }

    /// Regression (R02, 2026-10-28 review): a cancel while the take was inserting aborted the
    /// task, but the paste already running on its blocking thread went ahead — text in the window,
    /// no history entry. The gate decides now: cancelled before the delivery began, nothing goes out
    /// and the session puts the clipboard back.
    #[tokio::test(start_paused = true)]
    async fn regression_a_cancel_before_the_paste_delivers_nothing_and_writes_no_history() {
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("你好，世界。")), FakeInjector::paste().gated(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        r.until_inserting().await;
        wait_until(|| r.injector.waiting() == 1).await;
        assert_eq!(r.injector.waiting(), 1, "the piece is held before it asks the gate");
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::CANCELLED);
        r.injector.release(1);
        wait_until(|| r.injector.events().contains(&InsertEvent::Abort)).await;
        r.drain().await;
        assert!(r.injector.injected().is_empty(), "nothing was delivered after the cancel");
        assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::CalledOff("你好，世界。".into()), InsertEvent::Abort]);
        assert_eq!(r.engine.status().phase, DictationPhase::CANCELLED, "no late Done, no history");
    }

    /// The other side of the gate: once the delivery began, a cancel is too late and the take
    /// finishes as if there had been none — the same `Done`, the same history entry.
    #[tokio::test(start_paused = true)]
    async fn regression_a_cancel_once_the_paste_has_begun_finishes_the_take_as_usual() {
        let mut reference = happy();
        reference.start_open().await;
        reference.engine.stop().unwrap();
        let fx = reference.run_to_terminal().await;
        let (done, entry) = (phase(&fx).clone(), record(&fx).unwrap().clone());
        assert_eq!(reference.injector.events(), [InsertEvent::Begin, InsertEvent::Piece("你好，世界。".into()), InsertEvent::Finish], "one session per take");

        let mut r =
            rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("你好，世界。")), FakeInjector::paste().delivery_gated(), true);
        r.start_open().await;
        r.engine.stop().unwrap();
        r.until_inserting().await;
        wait_until(|| r.injector.deliveries_waiting() == 1).await;
        assert_eq!(r.injector.deliveries_waiting(), 1, "the paste is being delivered");
        let fx = r.engine.cancel().unwrap();
        assert!(fx.is_empty(), "too late: nothing changes now: {fx:?}");
        assert!(matches!(r.engine.status().phase, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. }));
        r.injector.release_deliveries(1);
        let fx = r.run_to_terminal().await;
        // The same result; when its steps happened is this take's own (§30.1), like its time.
        let untimed = |phase: &DictationPhase| {
            let mut phase = phase.clone();
            if let DictationPhase::Done { timing, .. } = &mut phase {
                *timing = None;
            }
            phase
        };
        assert_eq!(untimed(phase(&fx)), untimed(&done));
        let got = record(&fx).expect("the take is history like any other");
        assert_eq!(HistoryEntry { id: entry.id, at_ms: entry.at_ms, timing: entry.timing, ..got.clone() }, entry);
        assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::Piece("你好，世界。".into()), InsertEvent::Finish]);
    }

    /// Regression (R02): the text went to whatever window was in front when the take was done
    /// processing. Another window in front now — another app, or another window of the same app —
    /// means copy only (the setting's default), said in the pill and the history, with the longer
    /// dwell; the same window still gets the paste.
    #[tokio::test(start_paused = true)]
    async fn regression_a_window_switch_during_processing_copies_instead_of_pasting() {
        for switch_to in [Some(8), None] {
            let probe = notepad();
            let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("你好，世界。")), None, &resolved(true, None));
            r.start_probed().await;
            match switch_to {
                Some(window) => probe.set_window(Some(window)),
                None => probe.set_app("code", "Code", None),
            }
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), text, .. } if text == "你好，世界。"),
                "{switch_to:?}: {fx:?}"
            );
            assert!(matches!(&record(&fx).unwrap().outcome, Outcome::Clipboard { code: Some(ClipboardCode::TargetChanged), .. }));
            assert!(r.injector.injected().is_empty(), "nothing was pasted into the other window");
            assert_eq!(r.injector.clipboard_copies(), vec!["你好，世界。".to_owned()]);
            assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::CalledOff("你好，世界。".into()), InsertEvent::Finish]);
            tokio::time::advance(DWELL).await;
            r.settle().await;
            assert!(r.engine.status().phase.is_terminal(), "the window-changed pill stays like a failure with text");
            tokio::time::advance(DWELL_WITH_TEXT - DWELL).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle);
        }
        // Still the same window: pasted.
        let mut r = rig_probed(notepad(), FakeTranscriber::ok(FAKE_TRANSCRIPT), Some(FakeRefiner::ok("你好，世界。")), None, &resolved(true, None));
        r.start_probed().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, clipboard_code: None, .. }), "{fx:?}");
        assert_eq!(r.injector.injected(), vec!["你好，世界。".to_owned()]);
    }

    /// 粘贴到当前窗口 (`switched_window = paste_here`): the text goes into the window in front
    /// whatever it is.
    #[tokio::test(start_paused = true)]
    async fn paste_here_pastes_into_the_window_now_in_front() {
        let probe = notepad();
        let mut engines = resolved_switch(SwitchedWindow::PasteHere);
        engines.refine_enabled = false;
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &engines);
        r.start_probed().await;
        probe.set_window(Some(8));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, .. }), "{fx:?}");
        assert_eq!(r.injector.injected(), vec![FAKE_TRANSCRIPT.to_owned()]);
        assert!(r.injector.clipboard_copies().is_empty());
    }

    /// Regression (2026-10-29 goal review): with 仅复制到剪贴板 (`inject = clipboard_only`) a
    /// window switch during processing still went through the target check, and the copy was
    /// reported as 窗口已切换. A dictation that only copies has no window to check; a voice edit
    /// still checks, whatever the inject mode.
    #[tokio::test(start_paused = true)]
    async fn regression_a_clipboard_only_dictation_says_nothing_about_a_window_switch() {
        let clipboard_only = |refine_enabled| {
            let settings = EngineSettings { inject: crate::InjectMode::ClipboardOnly, refine_enabled, ..EngineSettings::default() };
            ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
        };
        let probe = notepad();
        let mut r = rig_probed_with(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &clipboard_only(false), FakeInjector::clipboard(None));
        r.start_probed().await;
        probe.set_window(Some(8));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: None, .. }), "{fx:?}");
        assert!(matches!(&record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Clipboard, check: None }), "{fx:?}");
        assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::Piece(FAKE_TRANSCRIPT.into()), InsertEvent::Finish]);
        assert!(r.injector.clipboard_copies().is_empty(), "no second copy for a changed window");

        let probe = notepad();
        let mut r = rig_probed_with(
            probe.clone(),
            FakeTranscriber::ok(INSTRUCTION),
            Some(FakeRefiner::ok(REWRITE)),
            None,
            &clipboard_only(true),
            FakeInjector::clipboard(None).with_selection(SELECTION),
        );
        r.start_edit_open(Vec::new()).await;
        probe.set_window(Some(8));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(
            matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), text, .. } if text == REWRITE),
            "a voice edit still checks: {fx:?}"
        );
    }

    /// Regression (R02, §19): a voice edit whose window changed replaced the selection of whatever
    /// window was in front. It copies the rewrite instead — whatever the setting says.
    #[tokio::test(start_paused = true)]
    async fn regression_a_voice_edit_whose_window_changed_only_copies_the_rewrite() {
        for setting in [SwitchedWindow::CopyOnly, SwitchedWindow::PasteHere] {
            let probe = notepad();
            let mut r = rig_probed_with(
                probe.clone(),
                FakeTranscriber::ok(INSTRUCTION),
                Some(FakeRefiner::ok(REWRITE)),
                None,
                &resolved_switch(setting),
                FakeInjector::paste().with_selection(SELECTION),
            );
            r.start_edit_open(Vec::new()).await;
            probe.set_window(Some(8));
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(
                matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), text, .. } if text == REWRITE),
                "{setting:?}: {fx:?}"
            );
            assert!(r.injector.injected().is_empty(), "{setting:?}: no selection was replaced elsewhere");
            assert_eq!(r.injector.clipboard_copies(), vec![REWRITE.to_owned()]);
        }
    }

    /// 边说边输入 on X11 (`SelectionTiming::AfterKeyUp`): while the hotkey is held its grab takes
    /// every key event, the paste's Ctrl+V included, so the sentences wait and go out in order once
    /// the key is up. Regression, 2026-11-23: they were pasted while the key was held and never
    /// reached the field, though the take said 已输入 (voltip-inject's real_display
    /// regression_x11_hotkey_grab_swallows_a_paste_until_the_key_is_up shows the server side).
    #[tokio::test(start_paused = true)]
    async fn regression_on_x11_live_inject_waits_for_the_hotkey_to_be_up_before_pasting() {
        let mut r = rig_mode(
            FakeAudio::speech(),
            FakeTranscriber::ok("never"),
            None,
            FakeInjector::paste().with_selection("").after_key_up(),
            english_script(),
            OutputMode::LiveInject,
        );
        assert_eq!(r.engine.selection_timing(), SelectionTiming::AfterKeyUp);
        r.start_open().await;
        r.engine.set_key_held(true);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        r.drain().await;
        assert!(r.injector.injected().is_empty(), "nothing goes out while the key is held: {:?}", r.injector.injected());
        // The key comes up: the waiting sentences go out, in order.
        r.engine.set_key_held(false);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 2)).await;
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you."].map(String::from));
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { text, via: Via::Paste, .. } if text == "Hello world. How are you. Fine"), "{fx:?}");
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you.", " Fine"].map(String::from));
        // Where the hotkey grabs nothing (Windows, macOS) the key does not hold the sentences back.
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.engine.set_key_held(true);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
        assert_eq!(r.injector.injected(), ["Hello world."].map(String::from));
    }

    /// docs/dictation.md §14.3: the text of a take that a press ended waits for the key, but not for
    /// good: a release that never comes (the system kept it) must not keep the text. One that only
    /// goes to the clipboard has nothing to wait for.
    #[tokio::test(start_paused = true)]
    async fn a_key_that_never_comes_up_keeps_the_text_for_ten_seconds_at_most() {
        for (inject, via, waited) in [(InjectMode::Paste, Via::Paste, true), (InjectMode::ClipboardOnly, Via::Clipboard, false)] {
            let mut r = rig_probed_with(
                notepad(),
                FakeTranscriber::ok(FAKE_TRANSCRIPT),
                None,
                None,
                &engines_with(|s| {
                    s.inject = inject;
                    s.refine_enabled = false;
                }),
                if inject == InjectMode::Paste { FakeInjector::paste() } else { FakeInjector::clipboard(None) },
            );
            r.start_probed().await;
            r.engine.set_end_key_down(true);
            let stopped = tokio::time::Instant::now();
            r.engine.stop().unwrap();
            let fx = r.run_to_terminal().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { via: out, .. } if *out == via), "{inject:?}: {fx:?}");
            assert_eq!(stopped.elapsed() >= END_KEY_WAIT, waited, "{inject:?}: {:?}", stopped.elapsed());
            assert!(stopped.elapsed() < END_KEY_WAIT + Duration::from_secs(2), "{inject:?}: {:?}", stopped.elapsed());
        }
    }

    /// docs/dictation.md §12, §14.3: what 边说边输入 still has to write when a press ends the take
    /// waits for that key too, on every system; what it wrote while the recording went on did not.
    #[tokio::test(start_paused = true)]
    async fn regression_the_end_of_live_inject_waits_for_the_key_that_ended_the_take() {
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 2)).await;
        r.engine.set_end_key_down(true);
        r.engine.stop().unwrap();
        r.phases_until(|p| matches!(p, DictationPhase::Processing { stage: ProcessingStage::Inserting, .. })).await;
        r.drain().await;
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you."].map(String::from), "the key is still down");
        r.engine.set_end_key_down(false);
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, .. }), "{fx:?}");
        assert_eq!(r.injector.injected(), ["Hello world.", " How are you.", " Fine"].map(String::from));
    }

    /// Regression (R02, §12): `live_inject` went on pasting sentence after sentence into whatever
    /// window was in front. At the first sentence whose window changed it stops pasting; that
    /// sentence, the rest and the tail are copied in one go at the end.
    #[tokio::test(start_paused = true)]
    async fn regression_live_inject_stops_pasting_after_a_window_switch_and_copies_the_rest() {
        let probe = notepad();
        let mut r = rig_probed_with(
            probe.clone(),
            FakeTranscriber::ok("never"),
            None,
            Some(english_script()),
            &resolved_mode(OutputMode::LiveInject, true, false),
            FakeInjector::paste().gated(),
        );
        r.start_probed().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.committed.len() == 2)).await;
        wait_until(|| r.injector.waiting() == 1).await;
        r.injector.release(1);
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.injected == 1)).await;
        probe.set_window(Some(8));
        // The second sentence finds another window in front: the pill says so while the take goes on
        // (regression, 2026-11-23, the review of 边说边输入: it said nothing, and the text stopped
        // arriving without a word).
        r.injector.release(1);
        let phases = r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if l.switched)).await;
        assert!(matches!(phases.last(), Some(DictationPhase::Listening { live: Some(l), .. }) if l.switched && l.streaming && l.injected == 1), "{phases:?}");
        // The final copy.
        r.injector.release(1);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        match phase(&fx) {
            DictationPhase::Done { text, via, clipboard_code, mode, rest, .. } => {
                assert_eq!(text, "Hello world. How are you. Fine");
                assert_eq!((*via, *clipboard_code, *mode), (Via::Clipboard, Some(ClipboardCode::TargetChanged), OutputMode::LiveInject));
                // Regression, 2026-11-23 (the review of 边说边输入): the result card pasted and
                // copied `text`, typing the sentence before the switch a second time. It offers
                // what went to the clipboard.
                assert_eq!(rest.as_deref(), Some("How are you. Fine"), "the card offers the copied rest");
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(r.injector.injected(), vec!["Hello world.".to_owned()], "only the sentence before the switch was pasted");
        assert_eq!(r.injector.clipboard_copies(), vec!["How are you. Fine".to_owned()], "without the separator in front, nor a space after");
        // The session ends on a blocking thread of its own once the take is over.
        wait_until(|| r.injector.events().contains(&InsertEvent::Finish)).await;
        assert_eq!(
            r.injector.events(),
            [InsertEvent::Begin, InsertEvent::Piece("Hello world.".into()), InsertEvent::CalledOff(" How are you.".into()), InsertEvent::Finish]
        );
        assert!(matches!(&record(&fx).unwrap().outcome, Outcome::Clipboard { code: Some(ClipboardCode::TargetChanged), .. }));
    }

    /// Regression (§12 with the gate): a sentence whose paste had begun when the take was cancelled
    /// reaches the application — `Cancelled.injected_chars` counts it — and the session ends
    /// aborted once it is back.
    #[tokio::test(start_paused = true)]
    async fn regression_a_cancel_counts_the_sentence_being_pasted() {
        let mut r =
            rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, FakeInjector::paste().delivery_gated(), english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.phases_until(|p| matches!(p, DictationPhase::Listening { live: Some(l), .. } if !l.committed.is_empty())).await;
        wait_until(|| r.injector.deliveries_waiting() == 1).await;
        let fx = r.engine.cancel().unwrap();
        assert_eq!(phase(&fx), &DictationPhase::Cancelled { injected_chars: "Hello world.".chars().count() }, "the sentence being pasted counts");
        r.injector.release_deliveries(1);
        wait_until(|| r.injector.events().contains(&InsertEvent::Abort)).await;
        assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::Piece("Hello world.".into()), InsertEvent::Abort]);
        r.wait_stops(1).await;
    }

    /// A probe that does not answer at the paste (a hung window system) counts as a switch: the
    /// text is copied, never pasted blind.
    #[tokio::test(start_paused = true)]
    async fn regression_a_probe_that_does_not_answer_at_the_paste_counts_as_a_switch() {
        let probe = notepad();
        let mut r = rig_probed(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &resolved(false, None));
        r.start_probed().await;
        probe.set_hanging();
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        probe.release();
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::TargetChanged), .. }), "{fx:?}");
        assert!(r.injector.injected().is_empty());
        assert_eq!(r.injector.clipboard_copies(), vec![FAKE_TRANSCRIPT.to_owned()]);
    }

    // ---------------- the insert check and the result cards (docs/dictation.md §28) ----------------

    use crate::dictation::fakes::{FakeFocusReader, FocusCalls, caret_reading, selection_reading};
    use crate::dictation::insert_check::{Expected, Sample};
    use crate::dictation::{CONFIRM_WITHIN, InsertCheck, UnconfirmedWhy};

    /// Engine settings with refinement off (the pasted text is the transcript), edited by `edit`.
    fn engines_with(edit: impl FnOnce(&mut EngineSettings)) -> ResolvedEngines {
        let mut settings = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
        edit(&mut settings);
        ResolvedEngines::resolve(&settings, &UserSecrets::default(), &TEST_BUILT_IN)
    }

    /// A rig on `engines` with `transcriber` and `injector` and no refiner. Its probe names an
    /// ordinary application (Notepad), as on a desktop: the check knows where a paste goes
    /// (docs/dictation.md §28.2).
    fn rig_with(engines: &ResolvedEngines, transcriber: FakeTranscriber, injector: FakeInjector) -> Rig {
        rig_probed_with(notepad(), transcriber, None, None, engines, injector)
    }

    /// A rig whose injector pastes and reads the focused field through `reader`; the pasted text is
    /// `transcript`.
    fn checked_rig(transcript: &str, reader: &Arc<FakeFocusReader>) -> Rig {
        rig_with(&engines_with(|_| {}), FakeTranscriber::ok(transcript), FakeInjector::paste().with_focus_reader(reader.clone()))
    }

    impl Rig {
        /// One take from the press to its terminal phase, the probe's answer included.
        async fn take(&mut self) -> Vec<Effect> {
            self.start_probed().await;
            self.engine.stop().unwrap();
            self.run_to_terminal().await
        }
    }

    /// What the insert check found, from a `Done` phase.
    fn done_check(effects: &[Effect]) -> Option<InsertCheck> {
        match phase(effects) {
            DictationPhase::Done { check, .. } => *check,
            other => panic!("not done: {other:?}"),
        }
    }

    /// Regression (R02, docs/dictation.md §28): a paste the focused field never received (a
    /// read-only field, an application that ignored the chord) was reported as inserted. Read
    /// before the paste and every time after it, the field is unchanged: `not_written`, in the
    /// phase and in the history; the text is pasted once and never again.
    #[tokio::test(start_paused = true)]
    async fn regression_a_paste_the_field_never_received_reports_not_written() {
        let reader = Arc::new(FakeFocusReader::unchanged("前文"));
        let mut r = checked_rig(FAKE_TRANSCRIPT, &reader);
        let fx = r.take().await;
        assert_eq!(done_check(&fx), Some(InsertCheck::NotWritten), "{fx:?}");
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::NotWritten) });
        assert_eq!(
            reader.calls(),
            FocusCalls {
                watched: vec![("notepad".to_owned(), FAKE_TRANSCRIPT.to_owned())],
                settled: vec![CONFIRM_WITHIN],
                order: vec!["watch"],
                ..FocusCalls::default()
            }
        );
        assert_eq!(r.injector.injected(), [FAKE_TRANSCRIPT.to_owned()], "no second paste");
        assert_eq!(r.injector.events(), [InsertEvent::Begin, InsertEvent::Piece(FAKE_TRANSCRIPT.into()), InsertEvent::Finish]);
    }

    /// The take's text right before the caret of the same field: `written`.
    #[tokio::test(start_paused = true)]
    async fn a_paste_whose_text_shows_at_the_caret_is_written() {
        let reader = Arc::new(FakeFocusReader::showing("前文", &format!("前文{FAKE_TRANSCRIPT}")));
        let mut r = checked_rig(FAKE_TRANSCRIPT, &reader);
        let fx = r.take().await;
        assert_eq!(done_check(&fx), Some(InsertCheck::Written), "{fx:?}");
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::Written) });
    }

    /// Regression (docs/dictation.md §28): the same text pasted over the same selection leaves the
    /// field as it was; that is no proof of a paste that went nowhere, so no card.
    #[tokio::test(start_paused = true)]
    async fn regression_same_text_over_the_same_selection_is_unconfirmed() {
        let selected = selection_reading("前文", FAKE_TRANSCRIPT);
        let reader = Arc::new(FakeFocusReader::reading(selected.clone(), vec![Sample::Text(selected.clone()), Sample::Text(selected)]));
        let mut r = checked_rig(FAKE_TRANSCRIPT, &reader);
        assert_eq!(done_check(&r.take().await), Some(InsertCheck::Unconfirmed));
    }

    /// A change that is not this take's text (an autocompletion), another control after the paste,
    /// a field that cannot be read: `unconfirmed`, counted as inserted.
    #[tokio::test(start_paused = true)]
    async fn a_change_that_is_not_the_text_another_control_or_no_reading_is_unconfirmed() {
        let cases = [
            ("an autocompletion", FakeFocusReader::showing("前文", "前文你好，世"), 1),
            ("another control", FakeFocusReader::reading(caret_reading("前文"), vec![Sample::OtherControl]), 1),
            ("an unreadable field", FakeFocusReader::refusing(UnconfirmedWhy::Unreadable), 0),
        ];
        for (name, reader, settles) in cases {
            let reader = Arc::new(reader);
            let mut r = checked_rig(FAKE_TRANSCRIPT, &reader);
            let fx = r.take().await;
            assert_eq!(done_check(&fx), Some(InsertCheck::Unconfirmed), "{name}: {fx:?}");
            assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::Unconfirmed) }, "{name}");
            assert_eq!((reader.calls().watched.len(), reader.calls().settled.len()), (1, settles), "{name}");
        }
    }

    /// The reader is given what the check compares: the text with its line breaks and no-break
    /// spaces normalised and its ends trimmed, the last 64 characters of it.
    #[tokio::test(start_paused = true)]
    async fn the_reader_gets_the_normalised_last_64_characters() {
        let transcript = format!("{}\r\n{}\u{a0}结尾", "长".repeat(80), "句".repeat(10));
        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let mut r = checked_rig(&transcript, &reader);
        r.take().await;
        let pasted = r.injector.injected().pop().expect("pasted");
        let (app, tail) = reader.calls().watched.pop().expect("watched");
        assert_eq!(app, "notepad", "the application the paste goes to");
        assert_eq!(tail, Expected::of(&pasted).tail());
        assert_eq!(tail.chars().count(), 64);
        assert!(!tail.contains('\r') && !tail.contains('\u{a0}'), "{tail}");
        assert!(tail.ends_with("结尾"), "{tail}");
    }

    /// The take's application, as the probe named it when the take started, goes to the reader
    /// (its table of applications it leaves alone, docs/dictation.md §28).
    #[tokio::test(start_paused = true)]
    async fn the_reader_is_told_the_takes_application() {
        let reader = Arc::new(FakeFocusReader::showing("", FAKE_TRANSCRIPT));
        let injector = FakeInjector::paste().with_focus_reader(reader.clone());
        let mut r = rig_probed_with(notepad(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &engines_with(|_| {}), injector);
        r.start_probed().await;
        r.engine.stop().unwrap();
        assert_eq!(done_check(&r.run_to_terminal().await), Some(InsertCheck::Written));
        assert_eq!(reader.calls().watched, [("notepad".to_owned(), FAKE_TRANSCRIPT.to_owned())]);
    }

    /// Regression (goal review 2026-10-30, R02): the check took the application from the take's
    /// start, and read the field even when no probe named one — on a pure Wayland session a
    /// terminal could be read, and an unchanged one reported 没有写进去. Without an application
    /// for the window the paste went to, the check cannot tell a terminal or a remote desktop from
    /// an ordinary window: `unconfirmed`, and the field is never read.
    #[tokio::test(start_paused = true)]
    async fn regression_a_paste_into_a_window_no_probe_names_is_unconfirmed_and_never_read() {
        for probe in [FakeProbe::nothing(), FakeProbe::failing("no display")] {
            let reader = Arc::new(FakeFocusReader::unchanged("前文"));
            let injector = FakeInjector::paste().with_focus_reader(reader.clone());
            let mut r = rig_probed_with(Arc::new(probe), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &engines_with(|_| {}), injector);
            let fx = r.take().await;
            assert_eq!(done_check(&fx), Some(InsertCheck::Unconfirmed), "{fx:?}");
            assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::Unconfirmed) });
            assert_eq!(reader.calls(), FocusCalls::default(), "the field is not read");
            assert_eq!(r.injector.injected(), [FAKE_TRANSCRIPT.to_owned()], "pasted once, as before");
        }
        // A shell without any probe: the same.
        let reader = Arc::new(FakeFocusReader::unchanged("前文"));
        let mut r = rig(FakeAudio::speech(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, FakeInjector::paste().with_focus_reader(reader.clone()), false);
        r.start_open().await;
        r.engine.stop().unwrap();
        assert_eq!(done_check(&r.run_to_terminal().await), Some(InsertCheck::Unconfirmed));
        assert_eq!(reader.calls(), FocusCalls::default(), "the field is not read");
    }

    /// Regression (goal review 2026-10-30, R02): with 粘贴到当前窗口 (`switched_window =
    /// paste_here`) the text goes into whatever window is in front, but the reader was told the
    /// take's starting application: a switch to a terminal or a remote desktop slipped past the
    /// table of applications it leaves alone. The reader is told the application in front at the
    /// paste (the platform readers answer `Skipped` for those, crates/voltip-focus).
    #[tokio::test(start_paused = true)]
    async fn regression_paste_here_checks_the_application_in_front_at_the_paste() {
        let probe = notepad();
        let reader = Arc::new(FakeFocusReader::unchanged("前文"));
        let injector = FakeInjector::paste().with_focus_reader(reader.clone());
        let engines = engines_with(|s| s.switched_window = SwitchedWindow::PasteHere);
        let mut r = rig_probed_with(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &engines, injector);
        r.start_probed().await;
        probe.set_app("windowsterminal", "Windows Terminal", None);
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, .. }), "{fx:?}");
        assert_eq!(reader.calls().watched, [("windowsterminal".to_owned(), FAKE_TRANSCRIPT.to_owned())]);
    }

    /// docs/dictation.md §35.10: with 自动跟踪输入框里的修改 on, a written paste's control is kept for
    /// the runtime of that take; off, the paste is settled as before and nothing is kept.
    #[tokio::test(start_paused = true)]
    async fn a_written_paste_keeps_its_control_only_while_edits_are_followed() {
        let (reader, _feed) = FakeFocusReader::following("前文", &format!("前文{FAKE_TRANSCRIPT}"));
        let reader = Arc::new(reader);
        let on = engines_with(|s| s.follow_edits = true);
        let mut r = rig_with(&on, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste().with_focus_reader(reader.clone()));
        let fx = r.take().await;
        assert_eq!(done_check(&fx), Some(InsertCheck::Written), "{fx:?}");
        assert_eq!(reader.calls().kept, 1);
        let session = r.engine.status().session;
        assert!(r.engine.take_follow(session).is_some(), "the runtime takes it");
        assert!(r.engine.take_follow(session).is_none(), "once");
        r.engine.configure(&engines_with(|_| {}));
        let fx = r.take().await;
        assert_eq!(done_check(&fx), Some(InsertCheck::Written));
        assert_eq!(reader.calls().kept, 1, "off: nothing kept");
        assert!(r.engine.take_follow(r.engine.status().session).is_none());
    }

    /// A kept control nobody took is released: by a new configuration (the switch turned off while
    /// the take was processed), by a take of another session, by `drop_follow`.
    #[tokio::test(start_paused = true)]
    async fn a_kept_control_that_does_not_qualify_is_released() {
        let (reader, _feed) = FakeFocusReader::following("前文", &format!("前文{FAKE_TRANSCRIPT}"));
        let reader = Arc::new(reader);
        let on = engines_with(|s| s.follow_edits = true);
        let mut r = rig_with(&on, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste().with_focus_reader(reader.clone()));
        r.take().await;
        r.engine.configure(&on);
        assert!(r.engine.take_follow(r.engine.status().session).is_none(), "configured since");
        assert_eq!(reader.calls().released, 1);
        r.take().await;
        assert!(r.engine.take_follow(r.engine.status().session + 1).is_none(), "another session's");
        assert_eq!(reader.calls().released, 2);
        r.take().await;
        r.engine.drop_follow();
        assert!(r.engine.take_follow(r.engine.status().session).is_none());
        assert_eq!((reader.calls().kept, reader.calls().released), (3, 3));
    }

    /// docs/dictation.md §35.10: only a dictation's field is followed. A voice edit's written paste
    /// keeps no control, whatever the switch says.
    #[tokio::test(start_paused = true)]
    async fn a_voice_edits_paste_keeps_no_control() {
        let (reader, _feed) = FakeFocusReader::following("", REWRITE);
        let reader = Arc::new(reader);
        let on = engines_with(|s| s.follow_edits = true);
        let injector = FakeInjector::paste().with_selection(SELECTION).with_focus_reader(reader.clone());
        let mut r = rig_probed_with(notepad(), FakeTranscriber::ok(INSTRUCTION), Some(FakeRefiner::ok(REWRITE)), None, &on, injector);
        r.start_edit_open(vec![Modifier::Ctrl, Modifier::Alt]).await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert_eq!(done_check(&fx), Some(InsertCheck::Written), "{fx:?}");
        assert_eq!(r.engine.status().kind, TakeKind::Edit);
        assert_eq!(reader.calls().kept, 0);
        assert!(r.engine.take_follow(r.engine.status().session).is_none());
    }

    /// 检查文字是否写入 off (`insert_check`, from the start and after a change): the reader is never
    /// asked and nothing is recorded; switched on again, the next take is checked.
    #[tokio::test(start_paused = true)]
    async fn the_check_switched_off_never_asks_the_reader() {
        let reader = Arc::new(FakeFocusReader::unchanged("前文"));
        let off = engines_with(|s| s.insert_check = false);
        let mut r = rig_with(&off, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste().with_focus_reader(reader.clone()));
        let fx = r.take().await;
        assert_eq!(done_check(&fx), None);
        assert_eq!(record(&fx).unwrap().outcome, Outcome::Inserted { via: Via::Paste, check: None });
        assert_eq!(reader.calls(), FocusCalls::default());
        r.engine.configure(&engines_with(|_| {}));
        assert_eq!(done_check(&r.take().await), Some(InsertCheck::NotWritten), "on again");
        r.engine.configure(&off);
        assert_eq!(done_check(&r.take().await), None, "off again");
        assert_eq!(reader.calls().watched.len(), 1);
    }

    /// docs/dictation.md §28: only a paste is checked. A copy — a recording recognised again, a
    /// text too long to paste, a window that changed — never asks the reader.
    #[test]
    fn a_copy_never_asks_the_reader() {
        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let delivery = || Delivery {
            injector: Arc::new(FakeInjector::paste()),
            gate: InsertGate::new(),
            target: Target::none(),
            check: Some(reader.clone() as Arc<dyn crate::dictation::FocusReader>),
            probe: Some(notepad() as Arc<dyn ForegroundProbe>),
            follow: None,
            end_key: None,
        };
        assert!(matches!(delivery().copy("文字", None), Insertion::Done { injection: Ok(Injection { via: Via::Clipboard, .. }), check: None }));
        assert_eq!(reader.calls(), FocusCalls::default());
        assert!(matches!(
            delivery().insert("文字", None),
            Insertion::Done { injection: Ok(Injection { via: Via::Paste, .. }), check: Some(InsertCheck::NotWritten) }
        ));
        assert_eq!(reader.calls().watched.len(), 1, "a paste does");
    }

    /// A recording recognised again goes to the clipboard: no check.
    #[tokio::test(start_paused = true)]
    async fn a_retake_is_never_checked() {
        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let mut r = checked_rig(FAKE_TRANSCRIPT, &reader);
        let wav = crate::dictation::fakes::speech_recording(1500).wav;
        r.engine
            .retake(Retake { recording: Uuid::new_v4(), kind: TakeKind::Dictation, audio: RetakeAudio::Wav(wav), duration_ms: 1500, app: None, clients: None })
            .unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, check: None, .. }), "{fx:?}");
        assert_eq!(reader.calls(), FocusCalls::default());
    }

    /// A paste that fell back to the clipboard (no paste tool, no permission) has nothing to check,
    /// and a take with 仅复制到剪贴板 does not even read the field.
    #[tokio::test(start_paused = true)]
    async fn a_clipboard_fallback_or_a_clipboard_only_take_is_never_checked() {
        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let injector = FakeInjector::clipboard_with(InjectNote::new(ClipboardCode::NoTool, "no paste tool")).with_focus_reader(reader.clone());
        let mut r = rig_with(&engines_with(|_| {}), FakeTranscriber::ok(FAKE_TRANSCRIPT), injector);
        let fx = r.take().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, check: None, .. }), "{fx:?}");
        assert!(reader.calls().settled.is_empty(), "nothing went out to check");

        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let clipboard_only = engines_with(|s| s.inject = InjectMode::ClipboardOnly);
        let mut r = rig_with(&clipboard_only, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::clipboard(None).with_focus_reader(reader.clone()));
        let fx = r.take().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, check: None, .. }), "{fx:?}");
        assert_eq!(reader.calls(), FocusCalls::default());
    }

    /// `live_inject` pastes sentence by sentence while the user watches them appear: no check
    /// (docs/dictation.md §28).
    #[tokio::test(start_paused = true)]
    async fn live_inject_is_never_checked() {
        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let injector = FakeInjector::paste().with_focus_reader(reader.clone());
        let mut r = rig_mode(FakeAudio::speech(), FakeTranscriber::ok("never"), None, injector, english_script(), OutputMode::LiveInject);
        r.start_open().await;
        r.engine.stop().unwrap();
        let fx = r.run_to_terminal().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { mode: OutputMode::LiveInject, check: None, .. }), "{fx:?}");
        assert!(!r.injector.injected().is_empty(), "the sentences were pasted");
        assert_eq!(reader.calls(), FocusCalls::default());
    }

    /// A voice edit is checked with its rewrite; a rewrite equal to the selection would leave the
    /// field as it was either way, so it is not checked at all.
    #[tokio::test(start_paused = true)]
    async fn a_voice_edit_is_checked_unless_the_rewrite_equals_the_selection() {
        let edit_rig = |injector: FakeInjector, refiner: FakeRefiner| {
            rig_probed_with(notepad(), FakeTranscriber::ok(INSTRUCTION), Some(refiner), None, &engines_with(|_| {}), injector)
        };
        let reader = Arc::new(FakeFocusReader::showing("", REWRITE));
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION).with_focus_reader(reader.clone()), FakeRefiner::ok(REWRITE));
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        assert_eq!(done_check(&r.run_to_terminal().await), Some(InsertCheck::Written));
        assert_eq!(reader.calls().watched, [("notepad".to_owned(), REWRITE.to_owned())]);

        let reader = Arc::new(FakeFocusReader::unchanged(""));
        let mut r = edit_rig(FakeInjector::paste().with_selection(SELECTION).with_focus_reader(reader.clone()), FakeRefiner::ok(SELECTION));
        r.start_edit_open(Vec::new()).await;
        r.engine.stop().unwrap();
        assert_eq!(done_check(&r.run_to_terminal().await), None);
        assert_eq!(reader.calls(), FocusCalls::default());
    }

    /// The result cards (docs/dictation.md §28, user decision D11; 未获准远程交互 and 远程交互不可用,
    /// §14.9).
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Card {
        /// 没有写进去.
        NotWritten,
        /// 窗口已切换.
        WindowChanged,
        /// 未获准远程交互: the system did not allow the paste, the text waits on the clipboard.
        RemoteDenied,
        /// 远程交互不可用: GNOME's portal could not be used for the paste, the text waits on the
        /// clipboard.
        RemoteUnavailable,
        /// A failure that kept its text.
        FailedWithText,
        /// A failure without text whose recording is kept.
        FailedKept,
        /// A home take's answer that Home Assistant did not carry out (docs/dictation.md §36).
        HomeRefused,
        /// A home take whose request to Home Assistant failed (§36).
        HomeFailed,
    }

    impl Card {
        const ALL: [Self; 8] = [
            Self::NotWritten,
            Self::WindowChanged,
            Self::RemoteDenied,
            Self::RemoteUnavailable,
            Self::FailedWithText,
            Self::FailedKept,
            Self::HomeRefused,
            Self::HomeFailed,
        ];

        /// How long the card stays when it does not stay: its dwell from before §28.
        fn dwell(self) -> Duration {
            if self == Self::FailedKept { DWELL } else { DWELL_WITH_TEXT }
        }

        /// The terminal state is this card's.
        fn is(self, status: &DictationStatus) -> bool {
            match (self, &status.phase) {
                (Self::NotWritten, DictationPhase::Done { check: Some(InsertCheck::NotWritten), .. }) => true,
                (Self::WindowChanged, DictationPhase::Done { clipboard_code: Some(ClipboardCode::TargetChanged), .. }) => true,
                (Self::RemoteDenied, DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::RemoteDenied), .. }) => true,
                (Self::RemoteUnavailable, DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::RemoteUnavailable), .. }) => true,
                (Self::FailedWithText, DictationPhase::Failed { text: Some(_), .. }) => true,
                (Self::FailedKept, DictationPhase::Failed { text: None, .. }) => status.recording.is_some(),
                (Self::HomeRefused, DictationPhase::Answered { answer, .. }) => matches!(answer.kind, crate::home::HomeAnswerKind::Error { .. }),
                (Self::HomeFailed, DictationPhase::Failed { code: FailureCode::Home, text: None, .. }) => true,
                _ => false,
            }
        }
    }

    /// What the GNOME injector reports when the user refused the remote interaction (§14.9).
    const REFUSED: &str = "remote-desktop-portal: remote interaction not allowed: the user cancelled";
    /// What it reports when the portal could not be used for the paste (§14.9).
    const PORTAL_FAILED: &str = "remote-desktop-portal: the portal's keyboard failed: CreateSession answered 2";

    /// A rig whose take ended in `card`, with the shell's cards (`result_cards`) as `cards` says and
    /// 识别结果卡片常驻 (`result_cards_stay`) as `stay` says.
    async fn card_rig(card: Card, cards: bool, stay: bool) -> Rig {
        use crate::dictation::fakes::FakeHome;
        let engines = engines_with(|s| s.result_cards_stay = stay);
        let probe = notepad();
        let home = |answer: FakeHome| home_rig_with(&engines, FakeAudio::speech(), FakeTranscriber::ok(HEARD), &Arc::new(answer));
        let mut r = match card {
            Card::NotWritten => {
                rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste().with_focus_reader(Arc::new(FakeFocusReader::unchanged("前文"))))
            }
            Card::WindowChanged => rig_probed_with(probe.clone(), FakeTranscriber::ok(FAKE_TRANSCRIPT), None, None, &engines, FakeInjector::paste()),
            Card::RemoteDenied => {
                rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::clipboard_with(InjectNote::new(ClipboardCode::RemoteDenied, REFUSED)))
            }
            Card::RemoteUnavailable => rig_with(
                &engines,
                FakeTranscriber::ok(FAKE_TRANSCRIPT),
                FakeInjector::clipboard_with(InjectNote::new(ClipboardCode::RemoteUnavailable, PORTAL_FAILED)),
            ),
            Card::FailedWithText => rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::err("denied")),
            Card::FailedKept => rig_with(&engines, FakeTranscriber::err("401 unauthorized"), FakeInjector::paste()),
            Card::HomeRefused => home(FakeHome::error_answer("no_valid_targets", "没有找到书房灯")),
            Card::HomeFailed => home(FakeHome::failing(HomeError::new(HomeFailure::Unreachable))),
        };
        r.engine.set_result_cards(cards);
        r.engine.set_keep_audio(card == Card::FailedKept);
        let fx = if matches!(card, Card::HomeRefused | Card::HomeFailed) {
            r.home_take().await
        } else {
            r.start_probed().await;
            if card == Card::WindowChanged {
                probe.set_window(Some(8));
            }
            r.engine.stop().unwrap();
            r.run_to_terminal().await
        };
        assert!(card.is(status_of(&fx)), "{card:?}: {fx:?}");
        r
    }

    /// Advance the paused clock by `by` and let the dwell timer, if any, report.
    async fn wait_virtual(r: &mut Rig, by: Duration) {
        tokio::time::advance(by).await;
        r.settle().await;
    }

    /// docs/dictation.md §28 (D8, D11): with result cards and 识别结果卡片常驻 on, the cards stay
    /// past every dwell — until 关闭 (`dismiss`: idle, the recording forgotten) or the next take,
    /// which replaces the card. Dismissing anything that is not a terminal state changes nothing.
    #[tokio::test(start_paused = true)]
    async fn result_cards_stay_until_dismissed_or_the_next_take() {
        for card in Card::ALL {
            let mut r = card_rig(card, true, true).await;
            wait_virtual(&mut r, DWELL_WITH_TEXT + Duration::from_secs(60)).await;
            assert!(r.nothing_pending(), "{card:?}: no dwell timer");
            assert!(card.is(r.engine.status()), "{card:?}: still the card");
            let session = r.engine.status().session;
            let fx = r.engine.dismiss(session);
            assert_eq!(phase(&fx), &DictationPhase::Idle, "{card:?}");
            assert_eq!(r.engine.status().recording, None, "{card:?}: idle forgets the recording");
            assert!(r.engine.dismiss(session).is_empty(), "{card:?}: nothing to dismiss when idle");

            let mut r = card_rig(card, true, true).await;
            let fx = r.engine.start().unwrap();
            assert!(matches!(phase(&fx), DictationPhase::Listening { .. }), "{card:?}: the next take replaces the card");
            assert!(r.engine.dismiss(r.engine.status().session).is_empty(), "{card:?}: a running take is not dismissed");
            assert!(matches!(r.engine.status().phase, DictationPhase::Listening { .. }));
            r.drain().await;
        }
    }

    /// Regression (goal review 2026-10-30, R06): a card's 粘贴 that answered late — after the next
    /// take had ended in a card of its own — dismissed whatever card was up, and the next take's
    /// result went with it. A dismiss names its take: one for an earlier take changes nothing.
    #[tokio::test(start_paused = true)]
    async fn regression_a_late_dismiss_for_an_earlier_card_leaves_the_next_card() {
        let mut r = card_rig(Card::FailedWithText, true, true).await;
        let first = r.engine.status().session;
        r.take().await;
        let second = r.engine.status().session;
        assert_ne!(first, second);
        assert!(Card::FailedWithText.is(r.engine.status()), "the next take's card");
        assert!(r.engine.dismiss(first).is_empty(), "the earlier card's late dismiss");
        assert!(Card::FailedWithText.is(r.engine.status()), "the next card stays");
        assert_eq!(phase(&r.engine.dismiss(second)), &DictationPhase::Idle);
    }

    /// Regression (D13, docs/dictation.md §28): the cards follow 识别结果卡片常驻. Off, they go after
    /// their dwell from before — 6 s, 2.5 s for a failure without text. Switched off while a card
    /// stays, it goes after its dwell from then on; switched on while one dwells, it still goes
    /// (the setting applies to the cards after it).
    #[tokio::test(start_paused = true)]
    async fn regression_result_cards_follow_the_stay_setting() {
        for card in Card::ALL {
            let mut r = card_rig(card, true, false).await;
            wait_virtual(&mut r, card.dwell() - Duration::from_millis(1)).await;
            assert!(r.nothing_pending(), "{card:?}: not before its dwell");
            tokio::time::advance(Duration::from_millis(1)).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "{card:?}: off, it goes after its dwell");

            let mut r = card_rig(card, true, true).await;
            wait_virtual(&mut r, Duration::from_secs(30)).await;
            assert!(r.nothing_pending(), "{card:?}: stays");
            r.engine.configure(&engines_with(|s| s.result_cards_stay = false));
            wait_virtual(&mut r, card.dwell() - Duration::from_millis(1)).await;
            assert!(r.nothing_pending(), "{card:?}: its dwell counts from the change");
            tokio::time::advance(Duration::from_millis(1)).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "{card:?}: switched off, it goes");

            let mut r = card_rig(card, true, false).await;
            r.engine.configure(&engines_with(|s| s.result_cards_stay = true));
            tokio::time::advance(card.dwell()).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "{card:?}: switched on, the card that dwells still goes");
        }
    }

    /// A shell without cards (the phone, the local speech service: `result_cards` off) keeps the
    /// dwells from before, whatever the setting says.
    #[tokio::test(start_paused = true)]
    async fn without_result_cards_every_card_keeps_its_dwell() {
        for card in Card::ALL {
            let mut r = card_rig(card, false, true).await;
            wait_virtual(&mut r, card.dwell() - Duration::from_millis(1)).await;
            assert!(r.nothing_pending(), "{card:?}");
            tokio::time::advance(Duration::from_millis(1)).await;
            assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "{card:?}");
        }
    }

    /// docs/dictation.md §2: by default (写入后保留提示 off) the pill closes at once after a paste
    /// and after a copy on purpose (仅复制到剪贴板): the `Done` says so, and the phase stays the
    /// 1.5 s it stayed before, for the main window's and the phone's line about the take. Every
    /// other end keeps its dwell and is never closed at once: a clipboard fallback, whose 「已复制」 is
    /// what says the text was not pasted, and each result card.
    #[tokio::test(start_paused = true)]
    async fn by_default_the_pill_closes_at_once_after_a_paste_and_a_copy_on_purpose_only() {
        let engines = engines_with(|_| {});
        assert_eq!(engines.done_dwell_ms, 0, "the default");
        let mut r = rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste());
        let fx = r.take().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, check: None, clipboard_code: None, closes: true, .. }), "{fx:?}");
        assert!(record(&fx).is_some(), "the take is in the history all the same");
        leaves_after(&mut r, CLOSED_DONE_DWELL, "a paste").await;

        let copy_only = engines_with(|e| e.inject = crate::InjectMode::ClipboardOnly);
        let mut r = rig_with(&copy_only, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::clipboard(None));
        let fx = r.take().await;
        assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: None, closes: true, .. }), "{fx:?}");
        leaves_after(&mut r, CLOSED_DONE_DWELL, "a copy on purpose").await;

        for (code, dwell) in [
            (ClipboardCode::NoPermission, DWELL),
            (ClipboardCode::ElevatedTarget, DWELL),
            (ClipboardCode::NoTool, DWELL),
            (ClipboardCode::TooLong, DWELL),
            (ClipboardCode::TargetChanged, DWELL_WITH_TEXT),
        ] {
            let injector = FakeInjector::clipboard_with(InjectNote::new(code, "not pasted"));
            let mut r = rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), injector);
            let fx = r.take().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(c), closes: false, .. } if *c == code), "{fx:?}");
            leaves_after(&mut r, dwell, &format!("{code:?}")).await;
        }

        for card in Card::ALL {
            let r = card_rig(card, false, true).await;
            assert!(!matches!(r.engine.status().phase, DictationPhase::Done { closes: true, .. }), "{card:?}: {:?}", r.engine.status().phase);
        }
    }

    /// docs/dictation.md §2: 写入后保留提示 as the engine is built with it (the saved settings at
    /// startup) keeps a paste and a copy on purpose for its time, from 0.3 to 2 s. A saved number
    /// below 0.3 s is kept for 0.3 s; one past 2 s (an earlier version took up to 10 s) for 2 s. A
    /// clipboard fallback that is no card keeps the usual dwell, and a card (the window changed,
    /// §14.3) keeps its own.
    #[tokio::test(start_paused = true)]
    async fn the_kept_notice_applies_to_a_paste_and_a_copy_on_purpose_only() {
        for (saved, kept) in [(300, 300), (500, 500), (1000, 1000), (1500, 1500), (2000, 2000), (120, 300), (3000, 2000), (10_000, 2000)] {
            let engines = engines_with(|e| e.done_dwell_ms = saved);
            let mut r = rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste());
            let fx = r.take().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Paste, check: None, clipboard_code: None, closes: false, .. }), "{saved}: {fx:?}");
            leaves_after(&mut r, Duration::from_millis(kept), &format!("a paste, {saved} ms saved")).await;
        }

        let copy_only = engines_with(|e| {
            e.done_dwell_ms = 500;
            e.inject = crate::InjectMode::ClipboardOnly;
        });
        let mut r = rig_with(&copy_only, FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::clipboard(None));
        assert!(matches!(phase(&r.take().await), DictationPhase::Done { via: Via::Clipboard, clipboard_code: None, closes: false, .. }));
        leaves_after(&mut r, Duration::from_millis(500), "a copy on purpose").await;

        let engines = engines_with(|e| e.done_dwell_ms = 500);
        for (code, dwell) in [
            (ClipboardCode::NoPermission, DWELL),
            (ClipboardCode::ElevatedTarget, DWELL),
            (ClipboardCode::NoTool, DWELL),
            (ClipboardCode::TooLong, DWELL),
            (ClipboardCode::TargetChanged, DWELL_WITH_TEXT),
        ] {
            let injector = FakeInjector::clipboard_with(InjectNote::new(code, "not pasted"));
            let mut r = rig_with(&engines, FakeTranscriber::ok(FAKE_TRANSCRIPT), injector);
            let fx = r.take().await;
            assert!(matches!(phase(&fx), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(c), closes: false, .. } if *c == code), "{fx:?}");
            leaves_after(&mut r, dwell, &format!("{code:?}")).await;
        }
    }

    /// The other terminal states are no cards: an ordinary paste, a clipboard fallback other than
    /// a refused paste (no paste tool), a failure without speech or recording, a cancel — all leave
    /// after their dwell with the cards on.
    #[tokio::test(start_paused = true)]
    async fn the_other_terminal_states_keep_their_dwell() {
        let mut r = rig_with(&engines_with(|_| {}), FakeTranscriber::ok(FAKE_TRANSCRIPT), FakeInjector::paste());
        r.engine.set_result_cards(true);
        assert!(matches!(phase(&r.take().await), DictationPhase::Done { check: None, clipboard_code: None, .. }));
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "a paste");

        let injector = FakeInjector::clipboard_with(InjectNote::new(ClipboardCode::NoTool, "no paste tool"));
        let mut r = rig_with(&engines_with(|_| {}), FakeTranscriber::ok(FAKE_TRANSCRIPT), injector);
        r.engine.set_result_cards(true);
        assert!(matches!(phase(&r.take().await), DictationPhase::Done { via: Via::Clipboard, clipboard_code: Some(ClipboardCode::NoTool), .. }));
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "no paste tool");

        // Nothing is pasted, so this rig needs no probe.
        let mut r = rig(FakeAudio::silence(), FakeTranscriber::ok("x"), None, FakeInjector::paste(), false);
        r.engine.set_result_cards(true);
        r.start_open().await;
        r.engine.stop().unwrap();
        assert!(matches!(phase(&r.run_to_terminal().await), DictationPhase::Failed { code: FailureCode::NoSpeech, text: None, .. }));
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "no speech");

        // The table of §28: no speech is no card, even with its recording kept.
        let mut r = rig_with(&engines_with(|_| {}), FakeTranscriber::ok(""), FakeInjector::paste());
        r.engine.set_result_cards(true);
        r.engine.set_keep_audio(true);
        assert!(matches!(phase(&r.take().await), DictationPhase::Failed { code: FailureCode::NoSpeech, text: None, .. }));
        assert!(r.engine.status().recording.is_some(), "the recording is kept");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "no speech with its recording kept");

        let mut r = rig_with(&engines_with(|_| {}), FakeTranscriber::err("401 unauthorized"), FakeInjector::paste());
        r.engine.set_result_cards(true);
        assert!(matches!(phase(&r.take().await), DictationPhase::Failed { text: None, .. }));
        assert_eq!(r.engine.status().recording, None, "nothing kept");
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "a failure without a recording");

        let mut r = happy();
        r.engine.set_result_cards(true);
        r.start_open().await;
        assert_eq!(phase(&r.engine.cancel().unwrap()), &DictationPhase::CANCELLED);
        tokio::time::advance(DWELL).await;
        assert_eq!(phase(&r.next().await), &DictationPhase::Idle, "a cancel");
        r.wait_stops(1).await;
    }
}

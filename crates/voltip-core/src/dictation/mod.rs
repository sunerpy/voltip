//! Dictation: hold the hotkey → record → release → transcribe → (refine) → inject → history.
//!
//! The state machine (docs/dictation.md §2) lives in [`engine::DictationEngine`], owned by the
//! core runtime. It never touches a device or a socket itself: those come in through the traits in
//! [`ports`], real ones from the desktop shell, [`fakes`] in tests.

pub mod activation;
pub mod archive;
mod asking;
pub mod engine;
pub mod fakes;
pub mod fallback;
pub mod insert_check;
pub mod long;
pub mod markup;
pub mod ports;
pub mod redecode;
pub mod remote;
pub mod steps;
pub mod tee;
pub mod wav;

use serde::{Deserialize, Serialize};

pub use crate::engines::OutputMode;
pub use crate::scenes::TakeContext;
pub use engine::{DictationEngine, DictationPorts, EngineFactory, Retake, RetakeAudio, TakeClients, engine_clients};
pub use fallback::{
    ASR_DEADLINE, ChainPolicy, FallbackRefiner, FallbackTranscriber, Link, MAX_OUTAGE_TRIES, MIN_ATTEMPT, Mark, OUTAGE_RETRY_AFTER, QUOTA_RETRY_AFTER,
    QuotaKey, QuotaLedger, REFINE_DEADLINE, Served, first_available, open_order,
};
pub use ports::{
    AskRoute, Asked, AsrNote, AudioSource, CLOSED_DONE_DWELL, CONFIRM_WITHIN, CONTEXT_CHARS, Capture, CaptureOptions, ClipboardCode, DEFAULT_DONE_DWELL_MS,
    DWELL, DWELL_WITH_TEXT, DictationError, FOCUS_READ_DEADLINE, FocusContext, FocusFollow, FocusReader, FocusWatch, ForegroundApp, ForegroundProbe,
    GateCancel, InjectNote, Injection, Injector, InsertCheck, InsertGate, InsertSession, Inserted, LIVE_CHUNK_SAMPLES, LIVE_SAMPLE_RATE_HZ, LevelFrame,
    LivePcm, LocalFailure, MAX_DONE_DWELL_MS, MAX_EDIT_SELECTION_CHARS, MAX_RECORDING, MAX_RECORDING_STREAMING, MIN_DONE_DWELL_MS, MIN_RECORDING, Outage,
    PARTIAL_THROTTLE, PCM_SAMPLE_RATE_HZ, PROBE_DEADLINE, PcmStream, Receipt, Recording, RefineContext, RefineHints, Refined, Refiner, Segment, SegmentBounds,
    Segmenter, SegmenterFactory, SelectionTiming, ServiceProbe, Settled, StreamEvent, StreamFinal, StreamingSession, StreamingTranscriber, SwitchReason,
    Transcriber, Transcript, TranslateInto, Translated, UnconfirmedWhy, Via, done_dwell, done_dwell_accepted, max_recording,
};

/// What a take is for (docs/dictation.md §19, §36, §39): dictating text, rewriting the text selected
/// in the foreground application by a spoken instruction, a spoken command for the user's Home
/// Assistant, dictating in one language and inserting another, or asking a question. The hotkey edge
/// says which one it starts (`HotkeyEdge.purpose`), the status and the history say which one ran.
/// Dictation, translation and question can turn into each other while the take records (§39.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TakeKind {
    /// The dictation pipeline (every take before §19).
    #[default]
    Dictation,
    /// Voice edit of the selection.
    Edit,
    /// A spoken command for the user's Home Assistant (docs/dictation.md §36): recognised and
    /// corrected by the dictionary, never polished, never typed; Home Assistant's answer is the
    /// result.
    Home,
    /// A dictation inserted in the language of `Settings.translate_target` (docs/dictation.md
    /// §39.2): the dictation pipeline, always through the AI service and always the whole take.
    Translate,
    /// A spoken question, about the selected text when there is one (docs/dictation.md §39.3): the
    /// answer is shown, or takes the selection's place when the user asked to change it.
    Ask,
    /// The selected text translated without a word being said (docs/dictation.md §39.11): nothing is
    /// recorded, the translation is shown, and the same keys once more put it in the text's place.
    TranslateSelection,
}

impl TakeKind {
    /// Every kind, in declaration order: the runtime keeps an activation machine for each and
    /// loops over them.
    pub const ALL: [Self; 6] = [Self::Dictation, Self::Edit, Self::Home, Self::Translate, Self::Ask, Self::TranslateSelection];

    /// The kinds a take can turn into while it records (docs/dictation.md §39.4), in the order the
    /// interface lists them.
    pub const SWITCHABLE: [Self; 3] = [Self::Dictation, Self::Translate, Self::Ask];

    /// Wire name (`dictation` | `edit` | `home` | `translate` | `ask` | `translate_selection`).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Dictation => "dictation",
            Self::Edit => "edit",
            Self::Home => "home",
            Self::Translate => "translate",
            Self::Ask => "ask",
            Self::TranslateSelection => "translate_selection",
        }
    }

    /// The take inserts what the user said, in their language or in another: it goes through the
    /// dictation pipeline, and its text counts as the user's input (the statistics, the learning
    /// from later changes). An edit's instruction, a home command and a question do not.
    pub const fn is_dictated(self) -> bool {
        matches!(self, Self::Dictation | Self::Translate)
    }

    /// The kind every record had before the others came: written nowhere, read where none is said.
    pub(crate) fn is_dictation(&self) -> bool {
        *self == Self::Dictation
    }

    /// The take can turn into another kind while it records (docs/dictation.md §39.4).
    pub fn is_switchable(self) -> bool {
        Self::SWITCHABLE.contains(&self)
    }

    /// The take works on the text selected in the foreground application: the selection is copied
    /// while the take starts (docs/dictation.md §19.2, §39.3, §39.11).
    pub fn reads_selection(self) -> bool {
        matches!(self, Self::Edit | Self::Ask | Self::TranslateSelection)
    }

    /// The take opens the microphone: every kind but the translation of a selection (§39.11).
    pub const fn records(self) -> bool {
        !matches!(self, Self::TranslateSelection)
    }
}

/// The live preview while listening (docs/dictation.md §11): sentences the streaming recogniser
/// committed at endpoints plus the one being spoken. The pill renders `committed` in the normal
/// colour and `current` dimmed; `degraded` tells it the preview stopped following the audio.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct LiveText {
    /// Sentences closed by an endpoint, in order (with stream timestamps).
    #[serde(default)]
    pub committed: Vec<Segment>,
    /// The current, uncommitted sentence.
    #[serde(default)]
    pub current: String,
    /// Why the preview stopped (model failed to load, tap overrun, decoder error); `None` while it
    /// is following the audio. A whole take's text is unaffected; with `streaming`, the rest of a
    /// streaming take is recognised whole after the release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub degraded: Option<String>,
    /// `live_inject` (docs/dictation.md §12): how many committed sentences have been pasted so
    /// far; `0` in the other modes.
    #[serde(default)]
    pub injected: usize,
    /// Whose words these are (docs/dictation.md §11.10): the pill's 预览 tag names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<crate::engines::LiveSource>,
    /// The provider that gave them when `source` is `cloud` or `stream`: the selected one, or the
    /// fallback model's that stands in for it (§3.5). `None` for the local model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<crate::providers::ProviderId>,
    /// These are the take's text (docs/dictation.md §12, §11.10): a streaming take whose text
    /// session's words show — or whose hidden text session failed — so `degraded` means the rest
    /// is recognised whole after the release. `false` for a whole take and for the local model's
    /// preview next to a hidden text session, whose failure only stops the preview.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub streaming: bool,
    /// `live_inject`: another window came to the front (§14.3); the sentences from then on are
    /// copied when the take ends instead of typed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub switched: bool,
}

impl LiveText {
    /// `committed` + `current` as one string — what `Processing.preview` shows until the final
    /// transcript replaces it. Latin-script neighbours get a space, CJK neighbours do not.
    pub fn preview(&self) -> String {
        let mut out = String::new();
        for piece in self.committed.iter().map(|s| s.text.as_str()).chain(std::iter::once(self.current.as_str())) {
            join_text(&mut out, piece);
        }
        out
    }
}

/// Append `piece` to `out`, inserting a space only when both boundary characters are non-CJK.
fn join_text(out: &mut String, piece: &str) {
    let piece = piece.trim();
    if piece.is_empty() {
        return;
    }
    if needs_space(out, piece) {
        out.push(' ');
    }
    out.push_str(piece);
}

/// A space goes between `before` and `after`: both boundary characters are non-CJK, and `before`
/// does not end in whitespace already. A closing quote, an ellipsis or a dash at the end of
/// `before` takes the script of the character in front of it (`他说“你好”` ends in CJK).
fn needs_space(before: &str, after: &str) -> bool {
    if before.chars().next_back().is_none_or(char::is_whitespace) {
        return false;
    }
    let mut end = before.chars().rev().skip_while(|c| matches!(*c as u32, 0x2014 | 0x2018..=0x201F | 0x2026));
    let last = end.next().or_else(|| before.chars().next_back());
    matches!((last, after.chars().next()), (Some(last), Some(first)) if !is_cjk(last) && !is_cjk(first))
}

/// CJK scripts and their punctuation (U+2E80 and up, excluding the Latin ranges), which join
/// without spaces.
fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x2E80..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF | 0x20000..=0x3134F)
}

/// The separator that joins one whole sentence to the text before it in a long take and in a
/// history entry's processed parts (docs/dictation.md §22.3, §22.4): nothing after a CJK character or
/// CJK punctuation (`你好。`), one space otherwise (`Hello world.`).
pub fn inject_separator(text: &str) -> &'static str {
    match text.trim_end().chars().next_back() {
        None => "",
        Some(last) if is_cjk(last) => "",
        Some(_) => " ",
    }
}

/// The separator `live_inject` types in front of `next`, after the take's text so far `typed`
/// (docs/dictation.md §12): the take's join rule ([`join_text`]), so what is typed is the take's
/// text — nothing before the first sentence or next to CJK (`你好。今天`), one space between Latin
/// sentences (`Hello world. How are you.`), and no space left at the end. It went after each
/// sentence until 2026-11-23, deciding on that sentence's end alone.
pub fn inject_prefix(typed: &str, next: &str) -> &'static str {
    if needs_space(typed.trim_end(), next.trim_start()) { " " } else { "" }
}

/// Which step of the pipeline is running.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessingStage {
    /// Uploading the WAV and waiting for the transcript.
    Transcribing,
    /// `streaming_final` / `live_inject` (docs/dictation.md §12): waiting for the streaming
    /// recogniser to flush its last sentence (and for the device to close).
    Finalizing,
    /// Waiting for the LLM clean-up.
    Refining,
    /// Handing the text to the foreground application.
    Inserting,
    /// A home take (docs/dictation.md §36): the command is with Home Assistant, waiting for its
    /// answer.
    Commanding,
}

/// Which stage of the pipeline stopped a run (`DictationPhase::Failed.code`). Machine-readable so
/// the webview can localise the failure; `message` stays the human-readable Chinese text for the
/// log and as a fallback.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FailureCode {
    /// The recording was too short or silent, or ASR returned an empty transcript.
    NoSpeech,
    /// The capture device could not be opened or stopped.
    Audio,
    /// Speech recognition failed (network, auth, server).
    Asr,
    /// Refinement failed and no raw text could be used either (not produced today: refine errors
    /// are non-fatal and land in `Done.refine_error`).
    Refine,
    /// The text could not reach the foreground application (it is in the clipboard when possible).
    Inject,
    /// Voice edit (docs/dictation.md §19): nothing was selected in the foreground application.
    NoSelection,
    /// Voice edit: the selection is longer than the built-in service's [`MAX_EDIT_SELECTION_CHARS`].
    SelectionTooLong,
    /// Voice edit: the selection could not be read (no copy tool, clipboard unusable).
    Selection,
    /// Voice edit: no LLM is configured (the refine service has no key), so no edit can run.
    EditUnavailable,
    /// Voice edit: the foreground application is a terminal, whose selection cannot be replaced.
    EditInTerminal,
    /// A home take (docs/dictation.md §36): no Home Assistant is set up (its address or token is
    /// missing) or this shell cannot reach one, so no home take can run; the microphone stays
    /// closed.
    HomeUnavailable,
    /// A home take: the request to Home Assistant failed (it could not be reached, refused the
    /// token, ran out of time, has no such pipeline, or answered what the client cannot read).
    Home,
    /// A translation (docs/dictation.md §39.2): no AI service is configured, so nothing can be
    /// translated; the microphone stays closed.
    TranslateUnavailable,
    /// A translation: the AI service failed, answered nothing or stopped at its limit. What was
    /// said is in `Failed.text`; it is never inserted in the translation's place.
    Translate,
    /// A question (docs/dictation.md §39.3): no AI service is configured, so nothing can answer;
    /// the microphone stays closed.
    AskUnavailable,
    /// The model's quota is used up and no fallback model had any left (docs/dictation.md §3.5).
    Quota,
    /// Anything else.
    #[default]
    Unknown,
}

impl FailureCode {
    /// Wire name (`no_speech`, `edit_in_terminal`, …), also what the log says.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NoSpeech => "no_speech",
            Self::Audio => "audio",
            Self::Asr => "asr",
            Self::Refine => "refine",
            Self::Inject => "inject",
            Self::NoSelection => "no_selection",
            Self::SelectionTooLong => "selection_too_long",
            Self::Selection => "selection",
            Self::EditUnavailable => "edit_unavailable",
            Self::EditInTerminal => "edit_in_terminal",
            Self::HomeUnavailable => "home_unavailable",
            Self::Home => "home",
            Self::TranslateUnavailable => "translate_unavailable",
            Self::Translate => "translate",
            Self::AskUnavailable => "ask_unavailable",
            Self::Quota => "quota",
            Self::Unknown => "unknown",
        }
    }

    /// What the take was for needs an AI service and none is configured: the pill offers the page
    /// where one is set up (docs/dictation.md §28).
    pub fn needs_ai(self) -> bool {
        matches!(self, Self::EditUnavailable | Self::TranslateUnavailable | Self::AskUnavailable)
    }
}

impl From<&DictationError> for FailureCode {
    fn from(error: &DictationError) -> Self {
        match error {
            DictationError::NoSpeech => Self::NoSpeech,
            DictationError::Audio(_) => Self::Audio,
            DictationError::Asr(_) => Self::Asr,
            DictationError::Refine(_) | DictationError::RefineTruncated { .. } | DictationError::RefineRefused { .. } | DictationError::RefineClosed { .. } => {
                Self::Refine
            }
            DictationError::Inject(_) => Self::Inject,
            DictationError::NoSelection => Self::NoSelection,
            DictationError::SelectionTooLong(_) => Self::SelectionTooLong,
            DictationError::Selection(_) => Self::Selection,
            DictationError::EditUnavailable(_) => Self::EditUnavailable,
            DictationError::EditInTerminal => Self::EditInTerminal,
            DictationError::HomeUnavailable(_) => Self::HomeUnavailable,
            DictationError::Home(_) => Self::Home,
            DictationError::TranslateUnavailable(_) => Self::TranslateUnavailable,
            DictationError::Translate(_) => Self::Translate,
            DictationError::AskUnavailable(_) => Self::AskUnavailable,
            DictationError::QuotaExhausted { .. } => Self::Quota,
            DictationError::RateLimited { service: crate::providers::ServiceKind::Asr, .. } => Self::Asr,
            DictationError::RateLimited { service: crate::providers::ServiceKind::Llm, .. } => Self::Refine,
            DictationError::Overloaded { service: crate::providers::ServiceKind::Asr, .. } => Self::Asr,
            DictationError::Overloaded { service: crate::providers::ServiceKind::Llm, .. } => Self::Refine,
            DictationError::Unreachable { service: crate::providers::ServiceKind::Asr, .. } | DictationError::LocalFailed { .. } => Self::Asr,
            DictationError::Unreachable { service: crate::providers::ServiceKind::Llm, .. } => Self::Refine,
            DictationError::Switch(_) | DictationError::Busy | DictationError::Idle => Self::Unknown,
        }
    }
}

/// Why the recording take cannot turn into another kind (docs/dictation.md §39.4); it goes on as it
/// was. Machine-readable like [`FailureCode`], so the pages and the pill say it in the user's
/// language. The wire names are part of the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwitchRefusal {
    /// Nothing is recording.
    NotListening,
    /// The take, or what was asked for, is a voice edit or a home command.
    OtherKind,
    /// The take comes from a paired phone.
    Phone,
    /// The take is past the part of a recording that stays in memory.
    Long,
    /// 边说边输入 typed a part of the text already.
    Typed,
    /// A translation needs an AI service, and none is configured.
    TranslateUnavailable,
    /// A question needs an AI service, and none is configured.
    AskUnavailable,
}

impl SwitchRefusal {
    /// Every reason, in the order they are checked.
    pub const ALL: [Self; 7] = [Self::NotListening, Self::OtherKind, Self::Phone, Self::Long, Self::Typed, Self::TranslateUnavailable, Self::AskUnavailable];

    /// The reason in Chinese, for the log and as a fallback.
    pub const fn text(self) -> &'static str {
        match self {
            Self::NotListening => "没有正在进行的录音，无法切换用途",
            Self::OtherKind => "语音编辑和家居指令不能切换用途",
            Self::Phone => "来自手机的听写不能切换用途",
            Self::Long => "录音已超过 2 分钟，不能切换用途",
            Self::Typed => "已经输入了一部分文字，不能再切换用途",
            Self::TranslateUnavailable => engine::TRANSLATE_NEEDS_AI,
            Self::AskUnavailable => engine::ASK_NEEDS_AI,
        }
    }

    /// The refusal `error` stands for; `None` for every other error.
    pub const fn of(error: &DictationError) -> Option<Self> {
        match error {
            DictationError::Switch(why) => Some(*why),
            DictationError::TranslateUnavailable(_) => Some(Self::TranslateUnavailable),
            DictationError::AskUnavailable(_) => Some(Self::AskUnavailable),
            _ => None,
        }
    }
}

/// Why a requested clean-up's text was not used (docs/dictation.md §3.6), by kind: what the
/// interface explains (`refine_error` keeps the detail). The raw text goes on either way.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefineFailure {
    /// The service turned the request down for now: too many requests (HTTP 429), or more than it
    /// can serve (HTTP 503).
    RateLimited,
    /// The model's quota is used up and no fallback model had any left (§3.5).
    Quota,
    /// No clean-up service is configured (a key is missing).
    Unconfigured,
    /// A long take's text is past the built-in service's [`long::REFINE_MAX_CHARS`] (§22).
    TooLong,
    /// The service answered with nothing.
    Empty,
    /// The answer stopped at the model's output limit (docs/dictation.md §3.12): incomplete, so
    /// the raw text was kept.
    Truncated,
    /// The built-in clean-up has closed (docs/dictation.md §3.19): the take that found out. The
    /// next ones have no service to go to and say [`RefineFailure::Unconfigured`].
    Closed,
    /// Anything else: network, timeout, credentials, a server error.
    Failed,
}

impl RefineFailure {
    /// The kind of a clean-up that failed with `error`.
    pub fn of(error: &DictationError) -> Self {
        match error {
            DictationError::RateLimited { .. } | DictationError::Overloaded { .. } => Self::RateLimited,
            DictationError::QuotaExhausted { .. } => Self::Quota,
            DictationError::RefineTruncated { .. } => Self::Truncated,
            DictationError::RefineClosed { .. } => Self::Closed,
            _ => Self::Failed,
        }
    }

    /// The service refused for want of capacity (too many requests, or the quota is used up):
    /// what the built-in service's notice is about (§3.6).
    pub fn is_capacity(self) -> bool {
        matches!(self, Self::RateLimited | Self::Quota)
    }

    /// A request that failed carries the service's own words, which the history keeps; a clean-up
    /// that never ran (unconfigured, too long) or came back empty has nothing to add to its kind.
    pub fn has_service_words(self) -> bool {
        matches!(self, Self::RateLimited | Self::Quota | Self::Truncated | Self::Closed | Self::Failed)
    }
}

/// Where the dictation is right now (`packages/shared/src/schema.ts` `dictationPhaseSchema`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum DictationPhase {
    /// Nothing running.
    #[default]
    Idle,
    /// The microphone is open.
    Listening {
        /// Unix time in milliseconds when the capture started — re-taken when the device delivered
        /// its first samples (`ready`), so the pill's timer does not count the device's start-up.
        started_at: u64,
        /// The device has delivered audio (docs/dictation.md §11 `CaptureReady`).
        #[serde(default)]
        ready: bool,
        /// The streaming preview, once the first partial result arrived; `None` when live preview
        /// is off or nothing was recognised yet.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        live: Option<LiveText>,
        /// `hold_or_toggle` (docs/dictation.md §13): a short press locked the run, the next press
        /// stops it; the pill shows a lock. Set by the runtime's activation machine.
        #[serde(default)]
        locked: bool,
    },
    /// The recording is on its way through ASR / refine / inject.
    Processing {
        /// Current step.
        stage: ProcessingStage,
        /// Unix time in milliseconds when processing started.
        started_at: u64,
        /// Unix time in milliseconds when `stage` began: the pill counts the current step from here
        /// (user feedback 2026-09-29: its timer stood at 0.0 s while transcribing and polishing).
        /// Equal to `started_at` for the first step; `0` from a core that did not send it.
        #[serde(default)]
        stage_started_at: u64,
        /// The live preview's text (`committed` + `current`) carried over from `Listening`, shown
        /// in place of「转写中…」until the final transcript arrives.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preview: Option<String>,
    },
    /// Text delivered.
    Done {
        /// What was injected (refined when refinement succeeded).
        text: String,
        /// The transcript as ASR returned it.
        raw_text: String,
        /// `text.chars().count()`.
        chars: usize,
        /// How the text reached the user.
        via: Via,
        /// The refiner ran and its output was used.
        refined: bool,
        /// Recording length.
        duration_ms: u64,
        /// ASR round trip.
        asr_ms: u64,
        /// Refine round trip when it ran.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refine_ms: Option<u64>,
        /// Why refinement was skipped or failed (the raw text was injected).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refine_error: Option<String>,
        /// The kind of `refine_error` (docs/dictation.md §3.6); absent when the clean-up ran or
        /// none was asked for, and from a core that did not send it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refine_failure: Option<RefineFailure>,
        /// Where the text came from (docs/dictation.md §12): the mode that produced it — a
        /// streaming mode that degraded reads `whole_take` here, with the reason in `live_error`.
        #[serde(default)]
        mode: OutputMode,
        /// The streaming recogniser's sentences (committed ones plus the flushed tail) when the
        /// text came from it; `None` for a whole take.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        segments: Option<Vec<Segment>>,
        /// Why the streaming path was abandoned or only partly used (a streaming mode was asked
        /// for): open / decode / flush failure, tap overrun, or the remainder's transcription.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        live_error: Option<String>,
        /// Why a paste that was asked for left the text on the clipboard (docs/dictation.md §4.2;
        /// `target_changed`: another window came to the front, §14.3). Absent for a paste, a
        /// clipboard-only take, and from a core that did not send it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        clipboard_code: Option<ClipboardCode>,
        /// What the insert check found after the paste (docs/dictation.md §28): `not_written` is the
        /// 没有写进去 card. Absent when no check ran (switched off, nothing pasted, a shell without
        /// a reader) and from a core that did not send it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        check: Option<InsertCheck>,
        /// When each step of the take happened (docs/dictation.md §30.1); absent from a core that
        /// did not send it. Boxed: the variant stays small next to the others.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timing: Option<Box<TakeTiming>>,
        /// `live_inject` (docs/dictation.md §12, §14.3): what went to the clipboard after a window
        /// switch or a failed paste, when sentences before it were already typed. The result card
        /// pastes and copies this, not `text`, whose start is in the application already. Absent
        /// otherwise, and from a core that did not send it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rest: Option<String>,
        /// The pill closes at once (docs/dictation.md §2): the text went in, or was copied on
        /// purpose, and 写入后保留提示 is off. The shells paint nothing for this `Done` and hide the
        /// pill; the phase itself stays its usual time, for the main window's and the phone's line
        /// about the take. Absent (`false`) when the pill keeps the take's end, and from a core that
        /// did not send it.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        closes: bool,
    },
    /// A home take's answer (docs/dictation.md §36): the command went to Home Assistant, which
    /// answered. Nothing was typed or copied; the result card shows the command and the answer.
    Answered {
        /// The command as it went to Home Assistant (the dictionary's corrections applied).
        text: String,
        /// The transcript as ASR returned it.
        raw_text: String,
        /// Recording length.
        duration_ms: u64,
        /// ASR round trip.
        asr_ms: u64,
        /// What Home Assistant answered. Boxed: the variant stays small next to the others.
        answer: Box<crate::home::HomeAnswer>,
        /// When each step of the take happened (docs/dictation.md §30.1); absent from a core that
        /// did not send it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timing: Option<Box<TakeTiming>>,
    },
    /// A question's answer (docs/dictation.md §39.3) or the translation of a selection (§39.11), shown
    /// until the user closes it or starts the next take: nothing was typed and the clipboard is as it
    /// was.
    Replied {
        /// The question as it was sent (the dictionary's corrections applied); the text that was
        /// translated.
        question: String,
        /// The answer, in the Markdown the prompt allows; the translation, as it is.
        text: String,
        /// The answer stopped at the model's output limit: the text is its beginning.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        truncated: bool,
        /// The answer is the selected text rewritten, which nobody clearly asked for, or its
        /// translation: it replaces the selection once the user says so.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        replacement: bool,
        /// The language a selection was translated into (docs/dictation.md §39.11); absent for a
        /// question's answer.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        language: Option<String>,
    },
    /// The pipeline stopped short.
    Failed {
        /// Which stage failed (for localisation).
        code: FailureCode,
        /// Human-readable reason (Chinese; log / fallback text).
        message: String,
        /// Recognised text that could not be injected (it is in the clipboard when possible).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    /// Cancelled by the user (or the pipeline result was discarded).
    Cancelled {
        /// `live_inject` (docs/dictation.md §12): characters already pasted before the cancel —
        /// they are not taken back. `0` in the other modes.
        #[serde(default)]
        injected_chars: usize,
    },
}

impl DictationPhase {
    /// `Done`, `Answered`, `Replied`, `Failed` or `Cancelled`: the take is over. All but `Replied`,
    /// which waits for the user, return to `Idle` on their own.
    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Done { .. } | Self::Answered { .. } | Self::Replied { .. } | Self::Failed { .. } | Self::Cancelled { .. })
    }

    /// `Cancelled` with nothing injected (every mode but `live_inject`).
    pub const CANCELLED: Self = Self::Cancelled { injected_chars: 0 };
}

/// Phase plus a session counter (incremented on every start) so late notifications can be told
/// apart from the current run — on both sides of the IPC boundary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct DictationStatus {
    /// Current phase: `{ "phase": { "phase": "listening", "started_at": … }, "session": 3 }`.
    pub phase: DictationPhase,
    /// Session number of the run this status belongs to (`0` before the first start).
    pub session: u64,
    /// The run's context (docs/dictation.md §18.6): the application in front when it started and
    /// the matched scene. Set once the probe answered, cleared by the next start and by `Idle`;
    /// absent on shells without a probe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<TakeContext>,
    /// What the current (or last) take is for (docs/dictation.md §19); always on the wire, a
    /// status written before voice edit reads as `dictation`.
    #[serde(default)]
    pub kind: TakeKind,
    /// The paired phone the take's audio comes from (docs/dictation.md §20), by its name; absent
    /// for the local microphone. Stamped by the runtime.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
    /// The preset the take's clean-up runs with (docs/dictation.md §21): set when processing
    /// starts with the clean-up on (the pill names it while refining), cleared by the next start
    /// and by `Idle`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<crate::presets::PresetRef>,
    /// Where the take records from (docs/dictation.md §22): the pill names it. Set at the start of
    /// a take on this computer, absent for a phone's, cleared by `Idle`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<crate::settings::RecordingSource>,
    /// A long take's recognition (docs/dictation.md §22): while listening once the take is past its
    /// first two minutes, and while its last segments are recognised; cleared by `Idle`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segments: Option<SegmentProgress>,
    /// The take's recording in the audio cache (docs/dictation.md §26): set once it is kept, and
    /// from the start of a take that recognises it again; cleared by the next start and by `Idle`.
    /// The pill says a failed take's recording can be recognised again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<uuid::Uuid>,
    /// The take recognises a kept recording again (docs/dictation.md §26): no capture, and the
    /// text goes to the clipboard; cleared by the next start and by `Idle`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retake: bool,
    /// A question about the text the user selected (docs/dictation.md §39.3): set once the selection
    /// was read, so the interface can say so. Never the text itself. Cleared by a switch to another
    /// kind, by the next start and by `Idle`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_selection: bool,
    /// The lone key that started the take is still down and has said nothing more (docs/
    /// dictation.md §13.1): a second key may make this another kind of take, and any other key makes
    /// the press a shortcut. The recording runs; the pill waits. Stamped by the runtime.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub undecided: bool,
}

impl DictationStatus {
    /// A dictation take's status without a context (the pre-§18 / §19 shape).
    pub fn dictation(phase: DictationPhase, session: u64) -> Self {
        Self {
            phase,
            session,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }
    }
}

/// When each step of a take happened (docs/dictation.md §30.1), in milliseconds from its start
/// (`pressed_at`): where the time between the key press and the text went. `Done.timing` and the
/// history entry carry it; the history's technical details draw it as a timeline. The durations are
/// what the core waited for, from its own clock, not what a service reported (`Done.asr_ms`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TakeTiming {
    /// The start (the key press, or a 重新识别), Unix milliseconds.
    pub pressed_at: u64,
    /// The device was open (`AudioSource::start` returned); absent without a capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_open_ms: Option<u64>,
    /// The device delivered its first samples (`CaptureReady`); absent without a capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_audio_ms: Option<u64>,
    /// The live preview had its first text; absent without a live preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_text_ms: Option<u64>,
    /// The key was released (the stop was asked for, or the maximum length reached); absent
    /// without a capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub released_ms: Option<u64>,
    /// How long the microphone stayed open after the release (`Settings.extra_recording_ms`).
    #[serde(default)]
    pub tail_ms: u64,
    /// Recognition: from the end of the recording until its text was there (a streaming take's
    /// last sentence, a long take's last segments).
    #[serde(default)]
    pub asr_ms: u64,
    /// The clean-up, when it ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_ms: Option<u64>,
    /// Handing the text over: the paste or the copy, with the insert check after a paste.
    #[serde(default)]
    pub insert_ms: u64,
    /// A home take (docs/dictation.md §36): from handing the command to Home Assistant to its
    /// answer; absent for the other takes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_ms: Option<u64>,
    /// The result.
    #[serde(default)]
    pub done_ms: u64,
}

/// How far a long take's recognition got (docs/dictation.md §22): segments with text (or given up
/// on) out of those cut so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SegmentProgress {
    /// Segments done.
    pub done: u32,
    /// Segments cut so far (the last one is cut when the take ends).
    pub total: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_serializes_with_the_phase_tag() {
        let st = DictationStatus::dictation(DictationPhase::Listening { started_at: 5, ready: false, live: None, locked: false }, 3);
        let json = serde_json::to_string(&st).unwrap();
        assert_eq!(json, r#"{"phase":{"phase":"listening","started_at":5,"ready":false,"locked":false},"session":3,"kind":"dictation"}"#);
        let back: DictationStatus = serde_json::from_str(&json).unwrap();
        assert_eq!(back, st);
        // docs/dictation.md §19: an edit take says so; a status written before it reads as dictation.
        let edit = DictationStatus { kind: TakeKind::Edit, ..st.clone() };
        assert!(serde_json::to_string(&edit).unwrap().ends_with(r#""session":3,"kind":"edit"}"#));
        let legacy: DictationStatus = serde_json::from_str(r#"{"phase":{"phase":"idle"},"session":2}"#).unwrap();
        assert_eq!(legacy.kind, TakeKind::Dictation);
        assert_eq!((TakeKind::Dictation.as_str(), TakeKind::Edit.as_str()), ("dictation", "edit"));
        assert_eq!(serde_json::from_str::<TakeKind>(r#""edit""#).unwrap(), TakeKind::Edit);
        // docs/dictation.md §36: a home take says so too; `ALL` names every kind once, by its wire name.
        let home = DictationStatus { kind: TakeKind::Home, ..st.clone() };
        assert!(serde_json::to_string(&home).unwrap().ends_with(r#""session":3,"kind":"home"}"#));
        assert_eq!(serde_json::from_str::<TakeKind>(r#""home""#).unwrap(), TakeKind::Home);
        let names: Vec<String> = TakeKind::ALL.iter().map(|kind| serde_json::to_string(kind).unwrap()).collect();
        assert_eq!(names, [r#""dictation""#, r#""edit""#, r#""home""#, r#""translate""#, r#""ask""#, r#""translate_selection""#]);
        assert_eq!(TakeKind::ALL.map(TakeKind::as_str), ["dictation", "edit", "home", "translate", "ask", "translate_selection"]);
        // A `listening` written before §11 (no `ready`, no `live`) or before §13 (no `locked`) still parses.
        let legacy: DictationStatus = serde_json::from_str(r#"{"phase":{"phase":"listening","started_at":5},"session":3}"#).unwrap();
        assert_eq!(legacy, st);
        let live = LiveText {
            committed: vec![
                Segment { text: "你好。".into(), refined: None, start_ms: 0, end_ms: 900 },
                Segment { text: "hello world.".into(), refined: None, start_ms: 900, end_ms: 2000 },
            ],
            current: "今天".into(),
            degraded: None,
            injected: 0,
            source: None,
            provider: None,
            streaming: false,
            switched: false,
        };
        assert_eq!(live.preview(), "你好。hello world.今天");
        let listening = DictationPhase::Listening { started_at: 5, ready: true, live: Some(live.clone()), locked: false };
        let json = serde_json::to_string(&listening).unwrap();
        assert!(
            json.starts_with(r#"{"phase":"listening","started_at":5,"ready":true,"live":{"committed":[{"text":"你好。","start_ms":0,"end_ms":900}"#),
            "{json}"
        );
        assert!(json.ends_with(r#""locked":false}"#), "the lock flag is always on the wire: {json}");
        let locked: DictationPhase = serde_json::from_str(r#"{"phase":"listening","started_at":5,"ready":true,"locked":true}"#).unwrap();
        assert_eq!(locked, DictationPhase::Listening { started_at: 5, ready: true, live: None, locked: true });
        assert!(!json.contains("degraded"), "None is omitted: {json}");
        assert!(json.contains(r#""current":"今天","injected":0}"#), "the pasted count is always on the wire: {json}");
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), listening);
        let legacy_live: LiveText = serde_json::from_str(r#"{"committed":[],"current":"a"}"#).unwrap();
        assert_eq!(legacy_live.injected, 0, "a live text written before §12 parses");
        assert_eq!((legacy_live.source, legacy_live.provider), (None, None), "and one written before §11.10");
        // docs/dictation.md §11.10: whose words they are, for the pill's 预览 tag.
        let labelled = LiveText {
            source: Some(crate::engines::LiveSource::Stream),
            provider: Some(crate::providers::ProviderId::VolcengineSpeech),
            ..LiveText::default()
        };
        let json = serde_json::to_string(&labelled).unwrap();
        assert!(json.ends_with(r#""injected":0,"source":"stream","provider":"volcengine_speech"}"#), "{json}");
        assert_eq!(serde_json::from_str::<LiveText>(&json).unwrap(), labelled);
        let degraded = LiveText { degraded: Some("tap overrun".into()), ..live };
        assert!(serde_json::to_string(&degraded).unwrap().contains(r#""degraded":"tap overrun""#));
        // §12, §14.3 (2026-11-23): a streaming take's flags go on the wire only when set.
        assert!(!serde_json::to_string(&degraded).unwrap().contains("streaming"), "false is omitted");
        let flagged = LiveText { streaming: true, switched: true, ..LiveText::default() };
        let json = serde_json::to_string(&flagged).unwrap();
        assert!(json.ends_with(r#""injected":0,"streaming":true,"switched":true}"#), "{json}");
        assert_eq!(serde_json::from_str::<LiveText>(&json).unwrap(), flagged);
        assert_eq!(LiveText::default().preview(), "");
        assert_eq!(LiveText { current: "  a ".into(), ..LiveText::default() }.preview(), "a");
        let latin = LiveText {
            committed: vec![Segment { text: "Hello.".into(), refined: None, start_ms: 0, end_ms: 1 }],
            current: "How are".into(),
            ..LiveText::default()
        };
        assert_eq!(latin.preview(), "Hello. How are", "Latin neighbours get a space");
        let mixed = LiveText {
            committed: vec![Segment { text: "你好，".into(), refined: None, start_ms: 0, end_ms: 1 }],
            current: "Rust 很好".into(),
            ..LiveText::default()
        };
        assert_eq!(mixed.preview(), "你好，Rust 很好", "a CJK boundary joins without a space");
        let idle: DictationStatus = serde_json::from_str(r#"{"phase":{"phase":"idle"},"session":0,"kind":"dictation"}"#).unwrap();
        assert_eq!(idle, DictationStatus::default());
        assert!(!idle.phase.is_terminal());
        let done = DictationPhase::Done {
            text: "你好。".into(),
            raw_text: "你好".into(),
            chars: 3,
            via: Via::Paste,
            refined: true,
            duration_ms: 1200,
            asr_ms: 400,
            refine_ms: Some(300),
            refine_error: None,
            refine_failure: None,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            clipboard_code: None,
            check: None,
            timing: None,
            rest: None,
            closes: false,
        };
        assert!(done.is_terminal());
        let json = serde_json::to_string(&done).unwrap();
        assert!(json.starts_with(r#"{"phase":"done","text":"你好。""#), "{json}");
        assert!(!json.contains("refine_error"), "None is omitted on the wire: {json}");
        assert!(json.ends_with(r#""refine_ms":300,"mode":"whole_take"}"#), "segments / live_error are omitted when None: {json}");
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), done);
        // A `done` written before §12 (no mode) reads as a whole take.
        let legacy: DictationPhase = serde_json::from_str(
            r#"{"phase":"done","text":"你好。","raw_text":"你好","chars":3,"via":"paste","refined":true,"duration_ms":1200,"asr_ms":400,"refine_ms":300}"#,
        )
        .unwrap();
        assert_eq!(legacy, done);
        let streamed = DictationPhase::Done {
            text: "你好。".into(),
            raw_text: "你好".into(),
            chars: 3,
            via: Via::Paste,
            refined: true,
            duration_ms: 1200,
            asr_ms: 400,
            refine_ms: Some(300),
            refine_error: None,
            refine_failure: None,
            mode: OutputMode::StreamingFinal,
            segments: Some(vec![Segment { text: "你好。".into(), refined: None, start_ms: 0, end_ms: 900 }]),
            live_error: Some("flush: asr: x".into()),
            clipboard_code: None,
            check: None,
            timing: None,
            rest: None,
            closes: false,
        };
        let json = serde_json::to_string(&streamed).unwrap();
        assert!(json.contains(r#""mode":"streaming_final","segments":[{"text":"你好。","start_ms":0,"end_ms":900}],"live_error":"flush: asr: x""#), "{json}");
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), streamed);
        // §14.3: a take whose window changed says why its text is on the clipboard.
        let mut copied = done.clone();
        if let DictationPhase::Done { via, clipboard_code, .. } = &mut copied {
            (*via, *clipboard_code) = (Via::Clipboard, Some(ClipboardCode::TargetChanged));
        }
        let json = serde_json::to_string(&copied).unwrap();
        assert!(json.ends_with(r#""mode":"whole_take","clipboard_code":"target_changed"}"#), "{json}");
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), copied);
        let processing = DictationPhase::Processing { stage: ProcessingStage::Refining, started_at: 9, stage_started_at: 9, preview: None };
        assert_eq!(serde_json::to_string(&processing).unwrap(), r#"{"phase":"processing","stage":"refining","started_at":9,"stage_started_at":9}"#);
        let finalizing = DictationPhase::Processing { stage: ProcessingStage::Finalizing, started_at: 9, stage_started_at: 9, preview: Some("你好".into()) };
        assert_eq!(
            serde_json::to_string(&finalizing).unwrap(),
            r#"{"phase":"processing","stage":"finalizing","started_at":9,"stage_started_at":9,"preview":"你好"}"#
        );
        assert_eq!(serde_json::from_str::<ProcessingStage>(r#""finalizing""#).unwrap(), ProcessingStage::Finalizing);
        // A core that did not send the step's start: 0, and the webview falls back to `started_at`.
        let legacy: DictationPhase = serde_json::from_str(r#"{"phase":"processing","stage":"refining","started_at":9}"#).unwrap();
        assert_eq!(legacy, DictationPhase::Processing { stage: ProcessingStage::Refining, started_at: 9, stage_started_at: 0, preview: None });
        let previewing =
            DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: 9, stage_started_at: 9, preview: Some("你好。今天".into()) };
        assert_eq!(
            serde_json::to_string(&previewing).unwrap(),
            r#"{"phase":"processing","stage":"transcribing","started_at":9,"stage_started_at":9,"preview":"你好。今天"}"#
        );
        assert_eq!(serde_json::from_str::<DictationPhase>(&serde_json::to_string(&previewing).unwrap()).unwrap(), previewing);
        let failed = DictationPhase::Failed { code: FailureCode::Asr, message: "x".into(), text: None };
        assert!(failed.is_terminal());
        assert_eq!(serde_json::to_string(&failed).unwrap(), r#"{"phase":"failed","code":"asr","message":"x"}"#);
        assert!(DictationPhase::CANCELLED.is_terminal());
        assert_eq!(serde_json::to_string(&DictationPhase::CANCELLED).unwrap(), r#"{"phase":"cancelled","injected_chars":0}"#);
        let legacy: DictationPhase = serde_json::from_str(r#"{"phase":"cancelled"}"#).unwrap();
        assert_eq!(legacy, DictationPhase::CANCELLED, "a cancelled written before §12 parses");
        let partial = DictationPhase::Cancelled { injected_chars: 7 };
        assert_eq!(serde_json::from_str::<DictationPhase>(&serde_json::to_string(&partial).unwrap()).unwrap(), partial);
    }

    /// docs/dictation.md §39.3: a question ends in `replied`, which is over but does not leave by
    /// itself; the flags that are not set stay off the wire.
    #[test]
    fn a_question_ends_replied_and_the_status_says_when_it_is_about_a_selection() {
        let replied = DictationPhase::Replied { question: "首都".into(), text: "巴黎。".into(), truncated: false, replacement: false, language: None };
        assert!(replied.is_terminal());
        let json = serde_json::to_string(&replied).unwrap();
        assert_eq!(json, r#"{"phase":"replied","question":"首都","text":"巴黎。"}"#);
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), replied);
        let cut = DictationPhase::Replied { question: "q".into(), text: "a".into(), truncated: true, replacement: false, language: None };
        assert!(serde_json::to_string(&cut).unwrap().ends_with(r#""truncated":true}"#));
        assert_eq!(serde_json::from_str::<DictationPhase>(&serde_json::to_string(&cut).unwrap()).unwrap(), cut);
        let status = DictationStatus { kind: TakeKind::Ask, has_selection: true, ..DictationStatus::dictation(replied, 4) };
        let json = serde_json::to_string(&status).unwrap();
        assert!(json.ends_with(r#""kind":"ask","has_selection":true}"#), "{json}");
        assert_eq!(serde_json::from_str::<DictationStatus>(&json).unwrap(), status);
        let codes = [FailureCode::TranslateUnavailable, FailureCode::Translate, FailureCode::AskUnavailable];
        assert_eq!(codes.map(|c| serde_json::to_string(&c).unwrap()), [r#""translate_unavailable""#, r#""translate""#, r#""ask_unavailable""#]);
        let of = |e: DictationError| FailureCode::from(&e);
        assert_eq!(of(DictationError::Translate("x".into())), FailureCode::Translate);
        assert_eq!(of(DictationError::TranslateUnavailable("x".into())), FailureCode::TranslateUnavailable);
        assert_eq!(of(DictationError::AskUnavailable("x".into())), FailureCode::AskUnavailable);
    }

    /// docs/dictation.md §39.4: each refusal has its own name on the wire and its own words, and
    /// the errors of a switch are the only ones that stand for one.
    #[test]
    fn a_refused_switch_has_a_name_and_words_of_its_own() {
        let names = SwitchRefusal::ALL.map(|why| serde_json::to_value(why).unwrap().as_str().unwrap().to_owned());
        assert_eq!(names, ["not_listening", "other_kind", "phone", "long", "typed", "translate_unavailable", "ask_unavailable"]);
        let words: std::collections::BTreeSet<&str> = SwitchRefusal::ALL.map(SwitchRefusal::text).into_iter().collect();
        assert_eq!(words.len(), SwitchRefusal::ALL.len());
        let switched = DictationError::Switch(SwitchRefusal::Typed);
        assert_eq!((SwitchRefusal::of(&switched), switched.to_string().as_str()), (Some(SwitchRefusal::Typed), SwitchRefusal::Typed.text()));
        assert_eq!(SwitchRefusal::of(&DictationError::TranslateUnavailable("x".into())), Some(SwitchRefusal::TranslateUnavailable));
        assert_eq!(SwitchRefusal::of(&DictationError::AskUnavailable("x".into())), Some(SwitchRefusal::AskUnavailable));
        assert_eq!(SwitchRefusal::of(&DictationError::Busy), None);
    }

    #[test]
    fn the_kinds_say_what_they_share() {
        let having = |f: fn(TakeKind) -> bool| TakeKind::ALL.into_iter().filter(|k| f(*k)).collect::<Vec<_>>();
        assert_eq!(having(TakeKind::is_dictated), [TakeKind::Dictation, TakeKind::Translate]);
        assert_eq!(having(TakeKind::is_switchable), [TakeKind::Dictation, TakeKind::Translate, TakeKind::Ask]);
        assert_eq!(having(TakeKind::reads_selection), [TakeKind::Edit, TakeKind::Ask, TakeKind::TranslateSelection]);
        assert_eq!(having(|kind| !kind.records()), [TakeKind::TranslateSelection]);
    }

    /// docs/dictation.md §36: a home take ends in `answered` — the command, the transcript, Home
    /// Assistant's answer — a terminal phase like `done`; while Home Assistant thinks, the stage is
    /// `commanding`.
    #[test]
    fn a_home_take_ends_answered_after_commanding() {
        use crate::home::{HomeAnswer, HomeAnswerKind};
        let answer = HomeAnswer {
            kind: HomeAnswerKind::ActionDone,
            speech: Some("已打开".into()),
            success: Vec::new(),
            failed: Vec::new(),
            continue_conversation: false,
        };
        let answered = DictationPhase::Answered {
            text: "打开猪灯".into(),
            raw_text: "打开朱灯".into(),
            duration_ms: 1400,
            asr_ms: 300,
            answer: Box::new(answer),
            timing: None,
        };
        assert!(answered.is_terminal());
        let json = serde_json::to_string(&answered).unwrap();
        assert_eq!(
            json,
            r#"{"phase":"answered","text":"打开猪灯","raw_text":"打开朱灯","duration_ms":1400,"asr_ms":300,"answer":{"kind":{"type":"action_done"},"speech":"已打开"}}"#
        );
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), answered);
        let timed = match answered {
            DictationPhase::Answered { text, raw_text, duration_ms, asr_ms, answer, .. } => DictationPhase::Answered {
                text,
                raw_text,
                duration_ms,
                asr_ms,
                answer,
                timing: Some(Box::new(TakeTiming { home_ms: Some(250), ..TakeTiming::default() })),
            },
            other => panic!("{other:?}"),
        };
        let json = serde_json::to_string(&timed).unwrap();
        assert!(json.ends_with(r#""timing":{"pressed_at":0,"tail_ms":0,"asr_ms":0,"insert_ms":0,"home_ms":250,"done_ms":0}}"#), "{json}");
        assert_eq!(serde_json::from_str::<DictationPhase>(&json).unwrap(), timed);
        let commanding = DictationPhase::Processing { stage: ProcessingStage::Commanding, started_at: 9, stage_started_at: 12, preview: None };
        assert_eq!(serde_json::to_string(&commanding).unwrap(), r#"{"phase":"processing","stage":"commanding","started_at":9,"stage_started_at":12}"#);
        assert_eq!(serde_json::from_str::<ProcessingStage>(r#""commanding""#).unwrap(), ProcessingStage::Commanding);
        // The other takes' timelines have no home step, on the wire or read back from before §36.
        let plain = serde_json::to_string(&TakeTiming::default()).unwrap();
        assert!(!plain.contains("home_ms"), "{plain}");
        let legacy: TakeTiming = serde_json::from_str(r#"{"pressed_at":5,"asr_ms":3,"insert_ms":2,"done_ms":9}"#).unwrap();
        assert_eq!(legacy.home_ms, None);
    }

    /// docs/dictation.md §18.6: the context rides next to the phase once the probe answered; a
    /// status written before scenes (or on a shell without a probe) parses without it.
    #[test]
    fn the_take_context_is_optional_on_the_status() {
        use crate::scenes::{AppRef, SceneRef};
        let context = TakeContext {
            app: AppRef { id: "slack".into(), name: "Slack".into() },
            scene: Some(SceneRef { id: uuid::Uuid::nil(), name: "聊天".into(), builtin: None }),
        };
        let st = DictationStatus {
            context: Some(context),
            ..DictationStatus::dictation(DictationPhase::Listening { started_at: 5, ready: true, live: None, locked: false }, 3)
        };
        let json = serde_json::to_string(&st).unwrap();
        assert!(
            json.ends_with(
                r#""session":3,"context":{"app":{"id":"slack","name":"Slack"},"scene":{"id":"00000000-0000-0000-0000-000000000000","name":"聊天"}},"kind":"dictation"}"#
            ),
            "{json}"
        );
        assert_eq!(serde_json::from_str::<DictationStatus>(&json).unwrap(), st);
        let plain = DictationStatus { context: None, ..st };
        assert!(!serde_json::to_string(&plain).unwrap().contains("context"), "None is omitted");
    }

    /// `live_inject` puts a separator after each sentence so the next one does not run into it:
    /// nothing after CJK text or punctuation, one space after Latin text (docs/dictation.md §12).
    #[test]
    /// The separator `live_inject` types in front of a sentence follows the take's join rule (a
    /// space only between two non-CJK characters), so what is typed is the take's text. Regression,
    /// 2026-11-23 (the review of 边说边输入): it went after each sentence, deciding on the end of
    /// that sentence alone — English text ended in a space, and a sentence closing on ” or …… got a
    /// space after it, before Chinese too (they are not CJK code points); the rule changed on purpose.
    fn inject_prefix_follows_the_join_rule() {
        assert_eq!(inject_prefix("", "Hello world."), "", "the first sentence has none");
        assert_eq!(inject_prefix("你好，世界。", "今天"), "");
        assert_eq!(inject_prefix("今天天气", "很好"), "", "unpunctuated CJK joins without a space");
        assert_eq!(inject_prefix("Hello world.", "How are you."), " ");
        assert_eq!(inject_prefix("fetchUser", "then"), " ");
        assert_eq!(inject_prefix("Rust 很好", "Next"), "");
        assert_eq!(inject_prefix("你好 Rust", "很好"), "", "a CJK sentence after Latin: no space");
        assert_eq!(inject_prefix("你好 Rust", "and Go"), " ");
        assert_eq!(inject_prefix("123", "456"), " ");
        assert_eq!(inject_prefix("Hello. ", "Next"), " ", "trailing whitespace is ignored when deciding");
        assert_eq!(inject_prefix("他说“你好”", "Hello"), "", "a closing quote takes the script before it");
        assert_eq!(inject_prefix("等一下……", "OK"), "", "so does an ellipsis");
        assert_eq!(inject_prefix("He said “hi”", "Then"), " ");
        let mut joined = String::new();
        for piece in ["他说“你好”", "Hello", "world."] {
            join_text(&mut joined, piece);
        }
        assert_eq!(joined, "他说“你好”Hello world.", "the take's text joins the same way");
    }

    /// docs/dictation.md §3.6: a clean-up that failed says why by kind, on the wire in snake_case;
    /// only a rate limit and a used-up quota are about the service's capacity.
    #[test]
    fn refine_failures_sort_the_error_and_serialize_snake_case() {
        use crate::providers::ServiceKind::Llm;
        assert_eq!(RefineFailure::of(&DictationError::RateLimited { service: Llm, detail: "429".into(), retry_after_ms: None }), RefineFailure::RateLimited);
        assert_eq!(
            RefineFailure::of(&DictationError::Overloaded { service: Llm, detail: "503".into(), retry_after_ms: None }),
            RefineFailure::RateLimited,
            "a busy service"
        );
        assert_eq!(RefineFailure::of(&DictationError::QuotaExhausted { service: Llm, detail: "x".into(), retry_at_ms: None }), RefineFailure::Quota);
        assert_eq!(RefineFailure::of(&DictationError::Refine("timed out".into())), RefineFailure::Failed);
        // §3.12: an answer cut off at the output limit is its own kind.
        assert_eq!(RefineFailure::of(&DictationError::RefineTruncated { detail: "cut off".into() }), RefineFailure::Truncated);
        assert_eq!(RefineFailure::of(&DictationError::RefineClosed { detail: "gone".into() }), RefineFailure::Closed);
        assert_eq!(RefineFailure::of(&DictationError::RefineRefused { status: 401, detail: "bad key".into() }), RefineFailure::Failed);
        let wire = [
            (RefineFailure::RateLimited, "rate_limited", true),
            (RefineFailure::Quota, "quota", true),
            (RefineFailure::Unconfigured, "unconfigured", false),
            (RefineFailure::TooLong, "too_long", false),
            (RefineFailure::Empty, "empty", false),
            (RefineFailure::Truncated, "truncated", false),
            (RefineFailure::Closed, "closed", false),
            (RefineFailure::Failed, "failed", false),
        ];
        for (failure, name, capacity) in wire {
            assert_eq!(serde_json::to_string(&failure).unwrap(), format!("\"{name}\""));
            assert_eq!(failure.is_capacity(), capacity, "{name}");
        }
        let words: Vec<RefineFailure> = wire.iter().map(|(failure, ..)| *failure).filter(|f| f.has_service_words()).collect();
        assert_eq!(words, [RefineFailure::RateLimited, RefineFailure::Quota, RefineFailure::Truncated, RefineFailure::Closed, RefineFailure::Failed]);
        let done: DictationPhase = serde_json::from_str(
            r#"{"phase":"done","text":"原文","raw_text":"原文","chars":2,"via":"paste","refined":false,"duration_ms":1,"asr_ms":1,"refine_error":"请求过于频繁：x","refine_failure":"rate_limited"}"#,
        )
        .unwrap();
        assert!(matches!(done, DictationPhase::Done { refine_failure: Some(RefineFailure::RateLimited), .. }));
    }

    /// docs/dictation.md §3.14: the finer kinds read as the failures always did — a recognition's
    /// `asr: ` and the client's words, a clean-up's `refine: ` or the kind it had (a busy or
    /// rate-limited clean-up) — so the interface explains them as before; whether they pass is
    /// their kind's.
    #[test]
    fn the_kinds_of_a_failure_read_as_before() {
        use crate::providers::ServiceKind::{Asr, Llm};
        let unreachable = |service, cause| DictationError::Unreachable { service, cause, detail: "ASR request timed out".into() };
        let cases = [
            (unreachable(Asr, Outage::Timeout), "asr: ASR request timed out", true),
            (
                DictationError::Unreachable { service: Llm, cause: Outage::Network, detail: "refine network error: reset".into() },
                "refine: refine network error: reset",
                true,
            ),
            (DictationError::RateLimited { service: Asr, detail: "ASR rate limited".into(), retry_after_ms: Some(1) }, "asr: ASR rate limited", true),
            (
                DictationError::RateLimited { service: Llm, detail: "refine service rate limited".into(), retry_after_ms: None },
                "请求过于频繁：refine service rate limited",
                true,
            ),
            (DictationError::Overloaded { service: Asr, detail: "ASR server error 503".into(), retry_after_ms: None }, "asr: ASR server error 503", true),
            (DictationError::Overloaded { service: Llm, detail: "high demand".into(), retry_after_ms: None }, "服务繁忙：high demand", true),
            (DictationError::LocalFailed { failure: LocalFailure::Memory, detail: "本地识别失败：oom".into() }, "asr: 本地识别失败：oom", true),
            (DictationError::LocalFailed { failure: LocalFailure::Model, detail: "本地识别失败：bad".into() }, "asr: 本地识别失败：bad", true),
            (DictationError::LocalFailed { failure: LocalFailure::Device, detail: "本地识别失败：vk".into() }, "asr: 本地识别失败：vk", true),
            (DictationError::LocalFailed { failure: LocalFailure::Aborted, detail: "本地识别失败：cancelled".into() }, "asr: 本地识别失败：cancelled", false),
            (DictationError::LocalFailed { failure: LocalFailure::Other, detail: "本地识别失败：x".into() }, "asr: 本地识别失败：x", false),
            (DictationError::Asr("ASR rejected the credentials".into()), "asr: ASR rejected the credentials", false),
            (DictationError::QuotaExhausted { service: Asr, detail: "x".into(), retry_at_ms: None }, "额度已用完：x", false),
            (
                DictationError::RefineTruncated { detail: "refine answer was cut off at the output limit".into() },
                "refine: refine answer was cut off at the output limit",
                false,
            ),
            (DictationError::RefineRefused { status: 404, detail: "refine server error 404".into() }, "refine: refine server error 404", false),
            (DictationError::RefineClosed { detail: "refine service closed".into() }, "内置 AI 润色已关闭：refine service closed", false),
        ];
        for (error, text, passes) in cases {
            assert_eq!((error.to_string().as_str(), error.is_outage()), (text, passes), "{error:?}");
        }
        assert_eq!(DictationError::RateLimited { service: Asr, detail: "x".into(), retry_after_ms: Some(355_000) }.retry_after_ms(), Some(355_000));
        assert_eq!(unreachable(Asr, Outage::Network).retry_after_ms(), None);
    }

    /// Every error the ports can raise maps to a stable, snake_case code the webview localises.
    #[test]
    fn failure_codes_follow_the_error_kind_and_serialize_snake_case() {
        let cases = [
            (DictationError::NoSpeech, FailureCode::NoSpeech, "no_speech"),
            (DictationError::Audio("busy".into()), FailureCode::Audio, "audio"),
            (DictationError::Asr("401".into()), FailureCode::Asr, "asr"),
            (DictationError::Refine("429".into()), FailureCode::Refine, "refine"),
            (DictationError::RefineTruncated { detail: "cut off".into() }, FailureCode::Refine, "refine"),
            (DictationError::RefineRefused { status: 401, detail: "401".into() }, FailureCode::Refine, "refine"),
            (DictationError::RefineClosed { detail: "gone".into() }, FailureCode::Refine, "refine"),
            (DictationError::Inject("denied".into()), FailureCode::Inject, "inject"),
            (DictationError::NoSelection, FailureCode::NoSelection, "no_selection"),
            (DictationError::SelectionTooLong(2400), FailureCode::SelectionTooLong, "selection_too_long"),
            (DictationError::Selection("no copy tool".into()), FailureCode::Selection, "selection"),
            (DictationError::EditUnavailable("no key".into()), FailureCode::EditUnavailable, "edit_unavailable"),
            (DictationError::EditInTerminal, FailureCode::EditInTerminal, "edit_in_terminal"),
            // docs/dictation.md §36: a home take that cannot start, and one whose request failed.
            (DictationError::HomeUnavailable("没有设置 Home Assistant".into()), FailureCode::HomeUnavailable, "home_unavailable"),
            (DictationError::Home(crate::home::HomeError::new(crate::home::HomeFailure::Auth).with_detail("auth_invalid")), FailureCode::Home, "home"),
            (
                DictationError::QuotaExhausted { service: crate::providers::ServiceKind::Asr, detail: "x".into(), retry_at_ms: None },
                FailureCode::Quota,
                "quota",
            ),
            (
                DictationError::QuotaExhausted { service: crate::providers::ServiceKind::Llm, detail: "x".into(), retry_at_ms: None },
                FailureCode::Quota,
                "quota",
            ),
            (DictationError::RateLimited { service: crate::providers::ServiceKind::Asr, detail: "x".into(), retry_after_ms: None }, FailureCode::Asr, "asr"),
            (
                DictationError::RateLimited { service: crate::providers::ServiceKind::Llm, detail: "x".into(), retry_after_ms: None },
                FailureCode::Refine,
                "refine",
            ),
            (DictationError::Overloaded { service: crate::providers::ServiceKind::Asr, detail: "x".into(), retry_after_ms: None }, FailureCode::Asr, "asr"),
            (
                DictationError::Overloaded { service: crate::providers::ServiceKind::Llm, detail: "x".into(), retry_after_ms: None },
                FailureCode::Refine,
                "refine",
            ),
            // docs/dictation.md §3.14: the kinds of a failure that passes keep their stage's code.
            (DictationError::Unreachable { service: crate::providers::ServiceKind::Asr, cause: Outage::Timeout, detail: "x".into() }, FailureCode::Asr, "asr"),
            (
                DictationError::Unreachable { service: crate::providers::ServiceKind::Llm, cause: Outage::Server(502), detail: "x".into() },
                FailureCode::Refine,
                "refine",
            ),
            (DictationError::LocalFailed { failure: LocalFailure::Device, detail: "本地识别失败：x".into() }, FailureCode::Asr, "asr"),
            (DictationError::Busy, FailureCode::Unknown, "unknown"),
            (DictationError::Idle, FailureCode::Unknown, "unknown"),
        ];
        for (error, code, wire) in cases {
            assert_eq!(FailureCode::from(&error), code, "{error}");
            assert_eq!(code.as_str(), wire, "the log uses the wire name");
            assert_eq!(serde_json::to_string(&code).unwrap(), format!("\"{wire}\""));
            assert_eq!(serde_json::from_str::<FailureCode>(&format!("\"{wire}\"")).unwrap(), code);
        }
        assert_eq!(FailureCode::default(), FailureCode::Unknown);
        // A home failure reads by its kind, and no fallback chain moves on for it.
        let refused = DictationError::Home(crate::home::HomeError::new(crate::home::HomeFailure::Auth).with_detail("auth_invalid"));
        assert_eq!(refused.to_string(), "home: Home Assistant 拒绝了令牌：auth_invalid");
        assert!(!refused.is_outage() && !DictationError::HomeUnavailable("x".into()).is_outage());
        assert_eq!(DictationError::HomeUnavailable("没有设置 Home Assistant".into()).to_string(), "home: 没有设置 Home Assistant");
        let with_text: DictationPhase = serde_json::from_str(r#"{"phase":"failed","code":"inject","message":"inject: denied","text":"重要"}"#).unwrap();
        assert_eq!(with_text, DictationPhase::Failed { code: FailureCode::Inject, message: "inject: denied".into(), text: Some("重要".into()) });
    }
}

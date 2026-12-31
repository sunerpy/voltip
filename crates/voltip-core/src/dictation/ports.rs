//! The native capabilities the dictation pipeline needs, as traits (docs/dictation.md §1): the
//! microphone, speech-to-text, the optional clean-up, text delivery, — since §11 — the streaming
//! recogniser that previews text while the microphone is still open, and — since §18 — the probe
//! that names the application in front when a take starts.
//!
//! The core owns the state machine and depends on nothing but these traits; the desktop shell
//! plugs in cpal / rtrb / reqwest / sherpa-onnx / enigo implementations, tests plug in
//! [`crate::dictation::fakes`].

use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use super::wav;
use crate::engines::OutputMode;
use crate::hotkey::Modifier;
use crate::presets::TakePreset;
use crate::scenes::{MAX_CONTEXT_NAME_CHARS, MAX_CONTEXT_TITLE_CHARS, clean_context_line, normalize_app_id};
use crate::settings::{ReadySound, RecordingSettings, RecordingSource};

/// One input-level reading (≈ 30 Hz while a capture runs). Same wire shape as the meter frame the
/// audio crate emits, so the webview's level meter can be fed from either source.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct LevelFrame {
    /// RMS level in dBFS (`-90` is the silence floor).
    pub rms_dbfs: f32,
    /// Peak-hold level in dBFS.
    pub peak_dbfs: f32,
    /// At least one sample clipped in this frame.
    pub clipping: bool,
    /// Sample rate of the open stream.
    pub sample_rate_hz: u32,
    /// Channel count of the open stream.
    pub channels: u16,
    /// Frame counter, `0`-based per capture.
    pub seq: u64,
}

/// Why a pipeline step failed. The message variants carry the adapter's own explanation.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DictationError {
    /// Capture device could not be opened or stopped.
    #[error("audio: {0}")]
    Audio(String),
    /// The recording was too short or silent; nothing was uploaded.
    #[error("没有听到声音")]
    NoSpeech,
    /// Speech recognition failed.
    #[error("asr: {0}")]
    Asr(String),
    /// Text refinement failed (never fatal for the pipeline: the raw text is injected).
    #[error("refine: {0}")]
    Refine(String),
    /// The clean-up's answer stopped at the model's output limit (docs/dictation.md §3.12): its
    /// text is incomplete and is not used, the raw text goes on. Not an outage: the same request
    /// would be cut off again. Reads as a clean-up's failure always did, `refine: ` and the
    /// client's words.
    #[error("refine: {detail}")]
    RefineTruncated {
        /// The adapter's explanation.
        detail: String,
    },
    /// The clean-up service refused the request with this HTTP status (a wrong key, a page that is
    /// not there) and named none of the kinds below. Reads as a clean-up's failure always did.
    #[error("refine: {detail}")]
    RefineRefused {
        /// The status.
        status: u16,
        /// The adapter's explanation.
        detail: String,
    },
    /// The built-in clean-up has closed (docs/dictation.md §3.19): the service said so itself, or it
    /// refused past its closing day ([`crate::closing::says_closed`]). The raw text goes on, and
    /// the next request has no built-in clean-up to go to.
    #[error("内置 AI 润色已关闭：{detail}")]
    RefineClosed {
        /// The adapter's explanation.
        detail: String,
    },
    /// The service said the model's quota is used up (docs/dictation.md §3.5): a fallback model
    /// list moves on to its next model; with none left the take fails with `FailureCode::Quota`
    /// (a refinement still injects the raw text).
    #[error("额度已用完：{detail}")]
    QuotaExhausted {
        /// The service that ran out.
        service: crate::providers::ServiceKind,
        /// The adapter's explanation: the service's code and message.
        detail: String,
        /// When the quota is back, milliseconds since the epoch, when the service said (the
        /// built-in service's day, docs/dictation.md §27).
        retry_at_ms: Option<u64>,
    },
    /// The service turned the request down for now: too many requests (HTTP 429, docs/dictation.md
    /// §3.6). Not a used-up quota: a fallback model list moves on for it only with 服务出错时也改用候补
    /// on (§3.14). A recognition's reads as before, `asr: ` and the client's words.
    #[error("{}{detail}", refusal_prefix(*.service, "请求过于频繁："))]
    RateLimited {
        /// The service that refused.
        service: crate::providers::ServiceKind,
        /// The adapter's explanation.
        detail: String,
        /// How long the service asked to wait (its `Retry-After`), milliseconds.
        retry_after_ms: Option<u64>,
    },
    /// The service has more requests than it can serve right now (HTTP 503, docs/dictation.md §3.6):
    /// Gemini's "This model is currently experiencing high demand". Like a rate limit it passes,
    /// and it is not a used-up quota: a fallback model list moves on for it only with
    /// 服务出错时也改用候补 on (§3.14). A recognition's reads as before, `asr: ` and the client's words.
    #[error("{}{detail}", refusal_prefix(*.service, "服务繁忙："))]
    Overloaded {
        /// The service that refused.
        service: crate::providers::ServiceKind,
        /// The adapter's explanation.
        detail: String,
        /// How long the service asked to wait, milliseconds, when it said.
        retry_after_ms: Option<u64>,
    },
    /// The service could not be reached or failed on its side (docs/dictation.md §3.14): the request
    /// timed out, the network failed, the service answered with a server error. A fallback model
    /// list moves on for it only with 服务出错时也改用候补 on. Reads as the service's failure always
    /// did: `asr: ` or `refine: ` and the client's words.
    #[error("{}{detail}", refusal_prefix(*.service, "refine: "))]
    Unreachable {
        /// The service that failed.
        service: crate::providers::ServiceKind,
        /// How.
        cause: Outage,
        /// The adapter's explanation.
        detail: String,
    },
    /// An on-device recognition failed (docs/dictation.md §29): the engine's kind of failure, after
    /// the CPU tried again where the GPU had failed. A fallback model list moves on for a failure
    /// of the device, its memory or the model, only with 服务出错时也改用候补 on (§3.14). Reads as a
    /// local recognition's failure always did.
    #[error("asr: {detail}")]
    LocalFailed {
        /// What went wrong.
        failure: LocalFailure,
        /// The explanation (「本地识别失败：…」).
        detail: String,
    },
    /// The text could not be handed to the foreground application.
    #[error("inject: {0}")]
    Inject(String),
    /// Voice edit (docs/dictation.md §19): the foreground application has no selection (the copy
    /// put no text on the clipboard).
    #[error("没有选中文本")]
    NoSelection,
    /// Voice edit: the selection is too long for the built-in service.
    #[error("选中文本过长：{0} 字（上限 {MAX_EDIT_SELECTION_CHARS} 字）")]
    SelectionTooLong(usize),
    /// Voice edit: the selection could not be read (no copy tool, clipboard unusable).
    #[error("selection: {0}")]
    Selection(String),
    /// Voice edit is not possible here: no LLM configured, or a shell that cannot read a selection.
    #[error("edit: {0}")]
    EditUnavailable(String),
    /// Voice edit (docs/dictation.md §19.2): the foreground application is a terminal, whose
    /// selection (program output) cannot be replaced; refused before any key is pressed.
    #[error("终端里不支持语音编辑：终端里的选区不能被替换")]
    EditInTerminal,
    /// A home take (docs/dictation.md §36) cannot run: no Home Assistant is set up (its address or
    /// token is missing), or this shell cannot reach one. Refused before the microphone opens.
    #[error("home: {0}")]
    HomeUnavailable(String),
    /// A home take's request to Home Assistant failed, by kind ([`crate::home::HomeFailure`]). An
    /// answer Home Assistant gave, 「没听懂」 included, is no failure.
    #[error("home: {0}")]
    Home(crate::home::HomeError),
    /// A translation (docs/dictation.md §39.2) cannot run: no AI service is configured. Refused
    /// before the microphone opens.
    #[error("translate: {0}")]
    TranslateUnavailable(String),
    /// A translation came to nothing: the AI service failed, answered nothing or was cut off; the
    /// service's own words. The text that was said is never inserted instead.
    #[error("translate: {0}")]
    Translate(String),
    /// A question (docs/dictation.md §39.3) cannot run: no AI service is configured. Refused before
    /// the microphone opens.
    #[error("ask: {0}")]
    AskUnavailable(String),
    /// The running take cannot turn into another kind (docs/dictation.md §39.4), and why. It goes on
    /// as it was.
    #[error("{}", .0.text())]
    Switch(super::SwitchRefusal),
    /// A start arrived while a recording or a pipeline run is in progress.
    #[error("已有听写正在进行")]
    Busy,
    /// A stop / cancel arrived with nothing running.
    #[error("当前没有进行中的听写")]
    Idle,
}

/// What a recognition's refusal reads as (`asr: `, as every recognition failure did before the
/// kinds of §3.14), and a clean-up's: `llm`.
fn refusal_prefix(service: crate::providers::ServiceKind, llm: &'static str) -> &'static str {
    match service {
        crate::providers::ServiceKind::Asr => "asr: ",
        crate::providers::ServiceKind::Llm => llm,
    }
}

/// How a service failed when it could not serve a request (docs/dictation.md §3.14).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outage {
    /// The request did not complete in time.
    Timeout,
    /// DNS, TCP, TLS or a connection dropped mid-request.
    Network,
    /// The service answered with this server error (HTTP 5xx; a 503 is
    /// [`DictationError::Overloaded`]).
    Server(u16),
}

impl DictationError {
    /// The model's quota is used up ([`DictationError::QuotaExhausted`]): a fallback model list
    /// always moves on for it (docs/dictation.md §3.5).
    pub fn is_quota_exhausted(&self) -> bool {
        matches!(self, Self::QuotaExhausted { .. })
    }

    /// The built-in clean-up has closed ([`DictationError::RefineClosed`]).
    pub fn is_closed(&self) -> bool {
        matches!(self, Self::RefineClosed { .. })
    }

    /// When a used-up quota is back, when the service said.
    pub fn quota_retry_at(&self) -> Option<u64> {
        match self {
            Self::QuotaExhausted { retry_at_ms, .. } => *retry_at_ms,
            _ => None,
        }
    }

    /// A failure that passes (docs/dictation.md §3.14): the service timed out, could not be reached,
    /// failed on its side, was busy or limited the requests; on this device the compute device, its
    /// memory or the model failed. With 服务出错时也改用候补 on, a fallback model list moves on for it.
    /// Never a refused key, a refused request, silence or a cancel.
    pub fn is_outage(&self) -> bool {
        match self {
            Self::Unreachable { .. } | Self::RateLimited { .. } | Self::Overloaded { .. } => true,
            Self::LocalFailed { failure, .. } => matches!(failure, LocalFailure::Device | LocalFailure::Memory | LocalFailure::Model),
            _ => false,
        }
    }

    /// How long the service asked to wait before the next request (a 429's `Retry-After`).
    pub fn retry_after_ms(&self) -> Option<u64> {
        match self {
            Self::RateLimited { retry_after_ms, .. } | Self::Overloaded { retry_after_ms, .. } => *retry_after_ms,
            _ => None,
        }
    }
}

/// What went wrong in an on-device recognition (docs/dictation.md §29). The local engines sort
/// their failures into these kinds; a recogniser that failed is not used again (unless its take's
/// own cancel stopped it), one that failed with [`LocalFailure::Model`] takes every instance of
/// its model with it, a [`LocalFailure::Device`] or [`LocalFailure::Memory`] failure on a GPU is
/// tried once more on the CPU, and the fallback chain decides by the kind whether another model
/// may take over. The wire names are part of the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalFailure {
    /// The compute device failed: a GPU backend error (Vulkan, Metal), a device that went away.
    Device,
    /// Out of memory, on the host or on the device.
    Memory,
    /// The audio is longer than the model takes in one go.
    InputTooLong,
    /// The model itself: a file that does not load, an architecture or variant this build cannot run.
    Model,
    /// The recognition stopped before its end: the take was cancelled, or the decoder's output
    /// budget ran out.
    Aborted,
    /// Anything else, among them every failure of an engine that reports no kind (sherpa-onnx).
    Other,
}

impl LocalFailure {
    /// Every kind, in declaration order.
    pub const ALL: [Self; 6] = [Self::Device, Self::Memory, Self::InputTooLong, Self::Model, Self::Aborted, Self::Other];

    /// Wire name (`device`, `input_too_long`, …).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Device => "device",
            Self::Memory => "memory",
            Self::InputTooLong => "input_too_long",
            Self::Model => "model",
            Self::Aborted => "aborted",
            Self::Other => "other",
        }
    }

    /// A failure of the device or its memory: on a GPU, the same audio is tried once more on the CPU.
    pub const fn is_device(self) -> bool {
        matches!(self, Self::Device | Self::Memory)
    }
}

impl std::fmt::Display for LocalFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// How an on-device recognition got its text, when that is worth telling (docs/dictation.md §29):
/// the history's technical details show it (`HistoryEntry.asr_note`). Ordered by weight: a take
/// whose segments carry different notes keeps the greater.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AsrNote {
    /// The GPU failed during this recognition, and it ran again on the CPU.
    GpuFailedRanOnCpu,
    /// The GPU failed twice within ten minutes: recognition runs on the CPU until Voltip restarts.
    GpuOffUntilRestart,
}

/// Why a fallback model did a request instead of the selected one (docs/dictation.md §3.5,
/// §3.14): the history keeps it (`HistoryEntry.asr_fallback`), the pages say why a model is
/// skipped for now. The wire names are part of the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwitchReason {
    /// The model's quota is used up.
    Quota,
    /// The model failed (§3.14): it could not be reached, timed out, answered with a server error,
    /// was busy or limited the requests; on this device, the compute device, its memory or the
    /// model failed.
    Outage,
}

/// Who wrote a text (docs/dictation.md §3.5, §3.14): the model its client named, whose model it is
/// and why a fallback model wrote it. The three come from one answer, so the history never names
/// one model with another's provider. A client outside a fallback chain names no provider: the
/// take's selected one is meant.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Receipt {
    /// The model, when the client says.
    pub model: Option<String>,
    /// Whose model, when a chain says.
    pub provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model wrote it; `None` when the selected model did.
    pub fallback: Option<SwitchReason>,
    /// Whether the request carried the glossary (docs/dictation.md §30.6); `None` when the client
    /// cannot say.
    pub glossary_sent: Option<bool>,
}

impl Receipt {
    /// What a streaming session says about the text it gave so far.
    pub fn of_session(session: &dyn StreamingSession) -> Self {
        let (provider, fallback) = session.served();
        Self { model: session.model(), provider, fallback, glossary_sent: session.glossary_sent() }
    }
}

/// Captured audio, ready for upload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recording {
    /// Complete WAV file (PCM 16-bit, mono).
    pub wav: Vec<u8>,
    /// Length of the recording.
    pub duration_ms: u64,
    /// Sample rate of the PCM data.
    pub sample_rate_hz: u32,
}

impl Recording {
    /// The part of the take from `ms` on, as its own recording (docs/dictation.md §12: when
    /// `live_inject` degrades after some sentences were pasted, only the audio after the last
    /// committed `Segment.end_ms` goes to the whole-take transcriber). `ms` past the end gives an
    /// empty recording; a WAV that does not parse is returned whole.
    pub fn slice_from_ms(&self, ms: u64) -> Recording {
        let Some(pcm) = wav::pcm_data(&self.wav) else { return self.clone() };
        let (frames, _) = pcm.as_chunks::<2>();
        let skip = usize::try_from(ms.saturating_mul(u64::from(self.sample_rate_hz)) / 1000).unwrap_or(usize::MAX).min(frames.len());
        let samples: Vec<i16> = frames[skip..].iter().map(|b| i16::from_le_bytes(*b)).collect();
        let duration_ms = if self.sample_rate_hz == 0 { 0 } else { samples.len() as u64 * 1000 / u64::from(self.sample_rate_hz) };
        Recording { wav: wav::encode_pcm16(&samples, self.sample_rate_hz), duration_ms, sample_rate_hz: self.sample_rate_hz }
    }
}

/// What a capture is asked for besides the microphone device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CaptureOptions {
    /// Also feed a 16 kHz mono copy of the audio to [`Capture::live_pcm`] for the streaming
    /// recogniser (docs/dictation.md §11).
    pub live: bool,
    /// Longest take the capture records; the core stops the capture itself when it is reached,
    /// the recorder only has to reserve for it and never to truncate before (except a `long` one,
    /// which keeps at most [`MAX_RECORDING`] in memory).
    pub max_duration: Duration,
    /// The take may run past [`MAX_RECORDING`] (docs/dictation.md §22): the capture keeps at most
    /// [`MAX_RECORDING`] of audio in memory, and the whole take goes to the core's recording file
    /// through [`Capture::pcm_stream`].
    pub long: bool,
    /// Where the audio comes from: the microphone, the computer's sound, or both.
    pub source: RecordingSource,
    /// The output device the computer's sound comes from (`None` = the system default output).
    pub output_device: Option<String>,
    /// `mixed`: cancel the microphone's echo of the computer's sound (docs/dictation.md §22.6).
    pub echo_cancel: bool,
    /// How the ready cue runs once the device opens (docs/dictation.md §30.3): off, audible tone
    /// kept out of the recording, or silent output keep-alive. The adapter does all of it; the
    /// core only asks, for a take on this computer that records the microphone alone. A phone's
    /// capture and the local speech service never ask.
    pub ready_cue: ReadySound,
}

impl Default for CaptureOptions {
    /// The microphone, no live tap, the whole-take cap ([`MAX_RECORDING`]), no cue.
    fn default() -> Self {
        Self {
            live: false,
            max_duration: MAX_RECORDING,
            long: false,
            source: RecordingSource::Microphone,
            output_device: None,
            echo_cancel: false,
            ready_cue: ReadySound::Off,
        }
    }
}

impl CaptureOptions {
    /// The microphone with a live tap and the whole-take cap.
    pub const LIVE: Self = Self {
        live: true,
        max_duration: MAX_RECORDING,
        long: false,
        source: RecordingSource::Microphone,
        output_device: None,
        echo_cancel: false,
        ready_cue: ReadySound::Off,
    };

    /// A dictation take on this computer (docs/dictation.md §22): the settings' source, output
    /// device, length and echo cancellation (which only a `mixed` take has); `long` when the take
    /// may run past [`MAX_RECORDING`]; the ready cue (§30.3) when the take records the microphone
    /// alone.
    pub fn dictation(recording: &RecordingSettings, live: bool) -> Self {
        let max_duration = recording.max_duration();
        Self {
            live,
            max_duration,
            long: max_duration > MAX_RECORDING,
            source: recording.source,
            output_device: recording.output_device.clone(),
            echo_cancel: recording.echo_cancel && recording.source == RecordingSource::Mixed,
            ready_cue: if recording.source == RecordingSource::Microphone { recording.ready_sound } else { ReadySound::Off },
        }
    }
}

/// Microphone capture.
pub trait AudioSource: Send + Sync {
    /// Start capturing from `device_id` (default input when `None`). `on_level` is called from the
    /// audio thread at ≈ 30 Hz; `on_ready` once, from the audio thread, when the first samples
    /// arrive (Bluetooth / USB microphones deliver them 100–500 ms after the stream opens — the
    /// core takes `Listening.started_at` from it). With `options.live`, the capture also feeds a
    /// 16 kHz mono copy of the audio to [`Capture::live_pcm`] for the streaming preview; the take
    /// is kept up to `options.max_duration`. The returned handle stops the capture and hands back
    /// the audio.
    fn start(
        &self,
        device_id: Option<&str>,
        on_level: Box<dyn Fn(LevelFrame) + Send>,
        on_ready: Box<dyn FnOnce() + Send>,
        options: CaptureOptions,
    ) -> Result<Box<dyn Capture>, DictationError>;
}

/// A running capture; consumed by [`Capture::stop`]. Dropping it without stopping discards the audio.
pub trait Capture: Send {
    /// Stop and return the recording.
    fn stop(self: Box<Self>) -> Result<Recording, DictationError>;

    /// The live 16 kHz mono tap requested with `live` (take-once: `None` on the second call, when
    /// `live` was `false`, or when the shell has no tap). Closes when the capture stops.
    fn live_pcm(&mut self) -> Option<Box<dyn LivePcm>> {
        None
    }

    /// The whole take at 16 kHz requested with `long` (docs/dictation.md §22; take-once, `None`
    /// on the second call, when `long` was `false`, or when the shell has none — its capture then
    /// keeps the whole take in memory). Closes when the capture stops.
    fn pcm_stream(&mut self) -> Option<Box<dyn PcmStream>> {
        None
    }
}

/// Sample rate of [`PcmStream`]: what the recognisers expect.
pub const PCM_SAMPLE_RATE_HZ: u32 = 16_000;

/// Cuts a long take into segments as it arrives (docs/dictation.md §22).
pub trait Segmenter: Send {
    /// Feed the next samples (mono, [`PCM_SAMPLE_RATE_HZ`]); returns where each segment these
    /// samples complete ends, as a sample position from the start of the take. A segment starts
    /// where the previous one ended, the first at 0.
    fn push(&mut self, samples: &[f32]) -> Vec<u64>;
    /// The take ended: where its last segment ends; `None` when nothing is left after the last cut.
    fn finish(&mut self) -> Option<u64>;
}

/// How long a segment may be, in samples at [`PCM_SAMPLE_RATE_HZ`]: one ends at a pause once it
/// is `min` long, and is cut once it reaches `max` (docs/dictation.md §22, §31).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SegmentBounds {
    /// No cut before this.
    pub min: u64,
    /// A cut by this, pause or not.
    pub max: u64,
}

/// Makes a [`Segmenter`] for each long take (the desktop's cuts where the speech pauses,
/// docs/dictation.md §22).
pub trait SegmenterFactory: Send + Sync {
    /// A segmenter for one take, or why there is none now (its model is missing): the core cuts
    /// with its own fallback then.
    fn create(&self) -> Result<Box<dyn Segmenter>, String>;

    /// A segmenter whose segments keep to `bounds` instead of a long take's (an imported file's,
    /// docs/dictation.md §31), or why there is none: the core then cuts with its own fallback
    /// within the bounds ([`crate::dictation::long::EnergySegmenter::bounded`]). By default there
    /// is none.
    fn create_with(&self, bounds: SegmentBounds) -> Result<Box<dyn Segmenter>, String> {
        let _ = bounds;
        Err("this segmenter has no length bounds".into())
    }
}

/// The consumer end of a long take's stream (docs/dictation.md §22): the whole take as mono `f32`
/// at [`PCM_SAMPLE_RATE_HZ`], produced on the audio thread and read by the core's recording
/// thread. Never blocks.
pub trait PcmStream: Send {
    /// Copy up to `out.len()` samples, in order and never past a gap; returns how many.
    fn read(&mut self, out: &mut [f32]) -> usize;
    /// How many samples are missing at the current position (the shell's buffer overflowed
    /// because the reader fell behind), once; `None` while the next sample follows the last one.
    fn gap(&mut self) -> Option<u64>;
    /// The capture stopped: once `read` returns `0` and `gap` `None`, nothing more will come.
    fn is_closed(&self) -> bool;
}

/// The consumer end of the recorder's live tap (docs/dictation.md §11): mono `f32` at 16 kHz,
/// produced on the audio thread, read by the decode thread. Never blocks.
pub trait LivePcm: Send {
    /// Copy up to `out.len()` samples that arrived since the last read; returns how many.
    fn read(&mut self, out: &mut [f32]) -> usize;
    /// The producer had to drop samples because the ring was full (the decode thread fell behind);
    /// sticky. The preview is degraded from then on: its text may miss words.
    fn overrun(&self) -> bool;
    /// The capture stopped: nothing more will arrive once `read` returns `0`.
    fn is_closed(&self) -> bool;
}

/// Speech recognition result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transcript {
    /// Recognised text.
    pub text: String,
    /// Round-trip time of the request.
    pub latency_ms: u64,
    /// The model that recognised it, as the client that ran reports it (docs/dictation.md §3.5):
    /// what the history records, also when a fallback model or a configuration changed mid-take
    /// did the work. `None` when the client cannot say (the fakes).
    pub model: Option<String>,
    /// How an on-device recogniser got the text when it was not the usual way (docs/dictation.md
    /// §29: the GPU failed and the CPU did it); the history keeps it as `asr_note`.
    pub backend_note: Option<AsrNote>,
    /// Whose model recognised it, as a fallback chain reports it (docs/dictation.md §3.14); `None`
    /// from a client alone, which the take's selected provider stands for.
    pub provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model recognised it instead of the selected one; `None` when the selected
    /// model did (or no chain ran).
    pub fallback: Option<SwitchReason>,
    /// The request carried the glossary (docs/dictation.md §16.3, §30.6): an OpenAI-compatible
    /// service's `prompt`, Model Studio's hot words. A service that takes none, an on-device
    /// model and an empty glossary send nothing.
    pub glossary_sent: bool,
}

impl Transcript {
    /// Who recognised it.
    pub fn receipt(&self) -> Receipt {
        Receipt { model: self.model.clone(), provider: self.provider, fallback: self.fallback, glossary_sent: Some(self.glossary_sent) }
    }
}

/// Speech-to-text.
#[async_trait]
pub trait Transcriber: Send + Sync {
    /// Transcribe a WAV file; `language` is a hint (`zh`, `en`, …) or `None` for auto-detect.
    /// `glossary` is the user's enabled dictionary terms (docs/dictation.md §16.3), a recognition
    /// hint the engine may use — the cloud endpoint sends it as the OpenAI `prompt` field — or
    /// ignore (the local engines have no prompt input); empty means no hint.
    async fn transcribe(&self, wav: &[u8], language: Option<&str>, glossary: &[String]) -> Result<Transcript, DictationError>;

    /// [`Transcriber::transcribe`] for `call` (docs/dictation.md §27): what the request is for and
    /// where the take came from, which a metered client tells the built-in service and the usage
    /// record. A client that meters nothing ignores it (the default).
    async fn transcribe_as(&self, wav: &[u8], language: Option<&str>, glossary: &[String], call: &crate::usage::AsrCall) -> Result<Transcript, DictationError> {
        let _ = call;
        self.transcribe(wav, language, glossary).await
    }

    /// Get ready for the next [`Transcriber::transcribe`] with `language` (docs/dictation.md §10.7):
    /// an engine with something big to load (a local model) starts loading it in the background, so
    /// the first take after start-up or a configuration change does not wait for it. Returns at
    /// once and is idempotent; a failure only logs (the take then loads again and reports it). The
    /// default does nothing: a remote client has nothing to load.
    fn warm(&self, _language: Option<&str>) {}

    /// Open the connection the next [`Transcriber::transcribe`] will use, sending no audio: a take
    /// about to be recognised in pieces does not wait for it with its first words
    /// (docs/dictation.md §11.8). A failure only logs; the request itself connects again. The
    /// default does nothing: there may be no connection to open.
    async fn connect(&self) {}

    /// The same service as a [`StreamingTranscriber`], when it recognises while the audio arrives
    /// (a realtime model, docs/dictation.md §11.9), hinted with `glossary` as a take is. The engine
    /// then streams the take to it and takes its sentences as the take's text. `None` (the
    /// default): the service only takes whole recordings.
    fn streaming(&self, _glossary: &[String]) -> Option<Arc<dyn StreamingTranscriber>> {
        None
    }

    /// A fallback model answers now instead of the selected one (docs/dictation.md §3.5): the
    /// selected model's day is used up. `false` (the default) for a client of its own.
    fn stands_in(&self) -> bool {
        false
    }
}

/// One sentence the streaming recogniser committed at an endpoint (docs/dictation.md §11). Times
/// are milliseconds since the stream started (the recording start, once the device delivered audio).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Segment {
    /// The sentence, as the streaming model wrote it (punctuation included).
    pub text: String,
    /// An imported file's segment polished on its own (docs/dictation.md §31): its subtitles may
    /// carry this text in the segment's time. Absent when the segment was not polished (or its
    /// polish failed), and in every other entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refined: Option<String>,
    /// Where it started.
    pub start_ms: u64,
    /// Where the endpoint was detected.
    pub end_ms: u64,
}

/// What [`StreamingSession::poll`] found after a [`StreamingSession::feed`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StreamEvent {
    /// The current (uncommitted) sentence changed; `current` is its whole text so far.
    Partial {
        /// The sentence being spoken, from its start to now.
        current: String,
    },
    /// An endpoint (trailing silence) closed a sentence; `text` is final for that sentence and the
    /// next `Partial` starts from empty.
    Endpoint {
        /// The committed sentence.
        text: String,
        /// Start in stream milliseconds.
        start_ms: u64,
        /// End in stream milliseconds.
        end_ms: u64,
    },
    /// Nothing new.
    Idle,
    /// The recogniser failed; the session is unusable from here and the preview degrades.
    Error(String),
}

/// What a finished streaming session hands back.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct StreamFinal {
    /// Every sentence committed at an endpoint, in order.
    pub committed: Vec<Segment>,
    /// The last, uncommitted sentence after flushing the recogniser (may be empty).
    pub tail: String,
    /// The model this text came from, set after the flush (docs/dictation.md §3.5): the flush may
    /// itself send the last requests. `None` when the session cannot say (the local streaming
    /// model, the fakes).
    pub model: Option<String>,
    /// Whose model it was, as a fallback chain reports it (docs/dictation.md §3.14); `None` when
    /// the session is a client's alone.
    pub provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model's stream gave it instead of the selected one's.
    pub fallback: Option<SwitchReason>,
    /// Whether the session's requests carried the glossary (docs/dictation.md §30.6); `None` when
    /// the session cannot say.
    pub glossary_sent: Option<bool>,
    /// What a session that ended without any text knows about why, for the reason the take's
    /// history gives (docs/dictation.md §3.15): what the service answered, the audio it was sent.
    /// `None` when it gave text or cannot say.
    pub note: Option<String>,
}

impl StreamFinal {
    /// Who gave the flushed text.
    pub fn receipt(&self) -> Receipt {
        Receipt { model: self.model.clone(), provider: self.provider, fallback: self.fallback, glossary_sent: self.glossary_sent }
    }
}

/// A streaming recogniser (docs/dictation.md §11): the source of the pill's live text while the
/// microphone is open. Only a preview — the final text always comes from [`Transcriber`] on the
/// whole take, so when this is unavailable or fails the pipeline behaves as if it did not exist.
pub trait StreamingTranscriber: Send + Sync {
    /// Open a session for one recording. Synchronous and possibly slow (the model loads on first
    /// use; measured 2.6 s for the Zipformer): the core calls it on the decode thread.
    fn open(&self, language: Option<&str>) -> Result<Box<dyn StreamingSession>, DictationError>;

    /// Load the model in the background so the first [`StreamingTranscriber::open`] is quick.
    /// Called when live preview becomes ready and on every hotkey press; must return at once and
    /// only log when the load fails.
    fn warm(&self);

    /// Samples the decode thread collects before each [`StreamingSession::feed`].
    fn chunk_samples(&self) -> usize {
        LIVE_CHUNK_SAMPLES
    }
}

/// One recording's streaming session, driven from the decode thread: [`StreamingSession::feed`]
/// then [`StreamingSession::poll`] until `Idle`, [`StreamingSession::finish`] when the capture ends.
pub trait StreamingSession: Send {
    /// Hand over the next 16 kHz mono samples and decode what is ready.
    fn feed(&mut self, pcm16k: &[f32]);
    /// The next event since the last poll.
    fn poll(&mut self) -> StreamEvent;
    /// Flush: signal end of input, decode the rest, return every committed sentence plus the tail.
    fn finish(self: Box<Self>) -> Result<StreamFinal, DictationError>;

    /// The model the text so far came from (docs/dictation.md §3.5): read when the session
    /// degrades, after sentences of it may have been used. `None` (the default) when the session
    /// cannot say.
    fn model(&self) -> Option<String> {
        None
    }

    /// Whose model the text so far came from and why a fallback model's (docs/dictation.md
    /// §3.14), as a chain's session says; `(None, None)` (the default) for a client's own.
    fn served(&self) -> (Option<crate::providers::ProviderId>, Option<SwitchReason>) {
        (None, None)
    }

    /// Whether the session's requests carried the glossary (docs/dictation.md §30.6); `None` (the
    /// default) when the session cannot say.
    fn glossary_sent(&self) -> Option<bool> {
        None
    }
}

/// Refinement result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refined {
    /// Text with punctuation / typos / fillers fixed, meaning unchanged.
    pub text: String,
    /// Round-trip time of the request.
    pub latency_ms: u64,
    /// Model that produced it.
    pub model: String,
    /// Whose model it was, as a fallback chain reports it (docs/dictation.md §3.14); `None` from a
    /// client alone, which the take's selected provider stands for.
    pub provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model wrote it instead of the selected one.
    pub fallback: Option<SwitchReason>,
}

/// The take's context for the LLM (docs/dictation.md §18.5), already filtered by the privacy
/// switches: what is `None` is not sent. `Debug` shows only which parts are present.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct RefineContext {
    /// Display name of the application being dictated into (`context_sharing.app_name`).
    pub app_name: Option<String>,
    /// Its window title (`context_sharing.window_title`, off by default).
    pub window_title: Option<String>,
    /// The matched scene's extra instruction for the LLM.
    pub instruction: Option<String>,
}

impl std::fmt::Debug for RefineContext {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RefineContext")
            .field("app_name", &self.app_name.is_some())
            .field("window_title", &self.window_title.is_some())
            .field("instruction", &self.instruction.is_some())
            .finish()
    }
}

impl RefineContext {
    /// Nothing to say about the take.
    pub fn is_empty(&self) -> bool {
        self.app_name.is_none() && self.window_title.is_none() && self.instruction.is_none()
    }
}

/// Everything the refiner is told besides the text (docs/dictation.md §16.3, §18.5, §21): one
/// struct, so the glossary, the take's language and preset and its context travel the same way.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RefineHints {
    /// The user's enabled dictionary terms (spelling authority); empty = no glossary block.
    pub glossary: Vec<String>,
    /// The take's language hint (a scene's override or the engines' language); `None` = unknown.
    pub language: Option<String>,
    /// What the clean-up does: the scene's preset, else the engines' (校对 when a custom preset
    /// is gone).
    pub preset: TakePreset,
    /// Where the text is going and what the scene asks for.
    pub context: RefineContext,
    /// The language the answer is written in (docs/dictation.md §21.7): the scene's, else the
    /// engines' 输出语言; `None` keeps the speaker's language.
    pub output_language: Option<String>,
    /// Where the take came from, for the usage record (docs/dictation.md §27); `None`: the
    /// metering's default (this device, or the local speech service).
    pub origin: Option<crate::usage::UsageOrigin>,
    /// The spoken words read as a question, or as a request for text of its own (docs/dictation.md
    /// §39.3): of use to [`Refiner::ask`] about a selection alone.
    pub reads_as_question: bool,
}

/// LLM clean-up of the raw transcript, and the rewrite of a voice edit.
#[async_trait]
pub trait Refiner: Send + Sync {
    /// Refine `text` (already corrected by the dictionary) with `hints`: every glossary term kept
    /// exactly as spelled (docs/dictation.md §16.3), the take's language and preset, and its context
    /// (§18.5). Empty hints leave the prompt as it was before §16.
    async fn refine(&self, text: &str, hints: &RefineHints) -> Result<Refined, DictationError>;

    /// Rewrite `selection` according to the spoken `instruction` (docs/dictation.md §19; the
    /// instruction is already corrected by the dictionary). The same `hints` as a dictation: the
    /// glossary terms are the spelling authority and the application in front is reference
    /// context; the preset, the language hint and the scene instruction are dictation-only (the
    /// spoken instruction decides how the selection changes). The answer replaces the selection as
    /// it is: an empty or cut-off answer must be an error, never an empty `text`.
    async fn edit(&self, selection: &str, instruction: &str, hints: &RefineHints) -> Result<Refined, DictationError>;

    /// Answer the spoken `question` (docs/dictation.md §39.3; already corrected by the dictionary),
    /// about `selection` when the user selected something. Of the hints only the application in
    /// front and what the words read as are used. The model says whether the text replaces the selection or is shown
    /// ([`AskRoute`]); without a selection it is always shown. A replacement that was cut off must
    /// be an error; an answer that was says so in [`Asked::truncated`].
    async fn ask(&self, question: &str, selection: Option<&str>, hints: &RefineHints) -> Result<Asked, DictationError>;

    /// Translate the selected `text` (docs/dictation.md §39.11). Of the hints only the application in
    /// front is used. Where `into` leaves the model the choice, [`Translated::language`] is what it
    /// says it wrote. The translation is shown first: one that was cut off says so in
    /// [`Translated::truncated`], and an empty one is an error.
    async fn translate(&self, text: &str, into: &TranslateInto, hints: &RefineHints) -> Result<Translated, DictationError>;
}

/// The language a selected text is translated into (docs/dictation.md §39.11), as codes (`en`, `zh`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TranslateInto {
    /// This one, whatever the text is in.
    Language(String),
    /// `target`, unless the text is in it already: then `other`. The text itself does not tell
    /// (English and French share a script), so the model does.
    OtherThan {
        /// The language the user translates into.
        target: String,
        /// What a text in that language is translated into.
        other: String,
    },
}

/// What [`Refiner::translate`] returns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Translated {
    /// The language the model says it wrote, when it had the choice and said so.
    pub language: Option<String>,
    /// The translation stopped at the model's output limit.
    pub truncated: bool,
    /// The translation (never empty) with the round trip and the model that wrote it.
    pub answer: Refined,
}

/// Where the answer to a question goes (docs/dictation.md §39.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskRoute {
    /// The user asked to change the selected text: the answer takes its place.
    Replace,
    /// Everything else: the answer is shown.
    Answer,
}

/// What [`Refiner::ask`] returns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    /// Where the text goes.
    pub route: AskRoute,
    /// The answer stopped at the model's output limit; never set for [`AskRoute::Replace`].
    pub truncated: bool,
    /// The text (never empty) with the round trip and the model that wrote it.
    pub answer: Refined,
}

/// The application that had the focus when a take started (docs/dictation.md §18.2). `Debug`
/// never prints the window title.
#[derive(Clone, PartialEq, Eq)]
pub struct ForegroundApp {
    /// Normalised id (`slack`, `code`, `com.microsoft.vscode`; see `scenes::normalize_app_id`).
    pub app_id: String,
    /// Display name, for people only and never compared: what the system calls the application
    /// (`Microsoft Word`, `Visual Studio Code`), else its file or window class (`WINWORD`, `Code`).
    pub name: String,
    /// Window title, where the platform tells (not on macOS).
    pub title: Option<String>,
    /// The focused window, where the platform tells: the HWND on Windows, the window id on X11, the
    /// front process id on macOS (which cannot tell two windows of one application apart). Only
    /// used to check that a paste from the history still goes where the user left off
    /// ([`crate::paste`]); never shown, stored, logged or printed by `Debug`.
    pub window: Option<u64>,
}

impl std::fmt::Debug for ForegroundApp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ForegroundApp").field("app_id", &self.app_id).field("name", &self.name).field("title", &self.title.is_some()).finish()
    }
}

impl ForegroundApp {
    /// The probe's answer as the core keeps it: the id normalised, the name and title one clean
    /// line each within the §18.1 limits (the id stands in for an empty name). `None` when no id
    /// is left.
    pub fn sanitized(self) -> Option<Self> {
        let app_id = normalize_app_id(&self.app_id);
        if app_id.is_empty() {
            return None;
        }
        let name = clean_context_line(&self.name, MAX_CONTEXT_NAME_CHARS).unwrap_or_else(|| app_id.clone());
        let title = self.title.as_deref().and_then(|t| clean_context_line(t, MAX_CONTEXT_TITLE_CHARS));
        Some(Self { app_id, name, title, window: self.window })
    }
}

/// Names the application in front (docs/dictation.md §18.2). The desktop shell plugs in the
/// platform's implementation (Win32 / X11 / AppKit); shells without one (the phone) plug in none.
pub trait ForegroundProbe: Send + Sync {
    /// The focused application right now. Blocking but meant to be quick: the core calls it on a
    /// blocking thread and waits at most [`ForegroundProbe::deadline`]. `Ok(None)` when there is no
    /// application the shell can name (pure Wayland, the desktop itself, Voltip's own window).
    fn foreground(&self) -> Result<Option<ForegroundApp>, String>;

    /// How long the core waits for [`ForegroundProbe::foreground`] before it treats the window in
    /// front as unknown: [`PROBE_DEADLINE`].
    fn deadline(&self) -> Duration {
        PROBE_DEADLINE
    }
}

/// Asks an OpenAI-compatible service which models it serves (`GET {base}/models`): the engines
/// pane's 测试连接 (docs/dictation.md §3.3). The desktop shell implements it over HTTP; shells
/// without one (the phone, most tests) plug in none and the probe answers `unsupported`. Failures
/// carry no host: the built-in endpoint must not reach the UI through an error.
#[async_trait]
pub trait ServiceProbe: Send + Sync {
    /// The model ids `base_url` lists, with `key` as the bearer token.
    async fn list_models(&self, base_url: &str, key: Option<&str>) -> Result<Vec<String>, crate::providers::ProbeError>;

    /// For a vendor that lists no models (`ProviderSpec::lists_models`, docs/dictation.md §3.15):
    /// whether `provider`'s recognition at `base_url` takes `key` (its stored form) for `model`,
    /// by the smallest valid request the vendor answers. A shell that cannot ask says so.
    async fn check_credentials(
        &self,
        provider: crate::providers::ProviderId,
        base_url: &str,
        key: Option<&str>,
        model: &str,
    ) -> Result<(), crate::providers::ProbeError> {
        let _ = (provider, base_url, key, model);
        Err(crate::providers::ProbeError::new(crate::providers::ProbeFailure::Unsupported))
    }
}

/// How the text reached the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    /// Pasted into the foreground application.
    Paste,
    /// Left in the clipboard (by choice, or because the paste did not go through).
    Clipboard,
}

/// Why a requested paste left the text on the clipboard (docs/dictation.md §4.2): the kind the
/// interface explains in a sentence (`Outcome::Clipboard.code`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipboardCode {
    /// The system does not let Voltip send keystrokes (macOS: Accessibility not granted).
    NoPermission,
    /// No paste tool for this session (Wayland without wtype, dotool or ydotool).
    NoTool,
    /// No connection to the display server.
    NoDisplay,
    /// A secure input field or the secure desktop has the keyboard.
    SecureInput,
    /// The window in front runs as administrator (Windows).
    ElevatedTarget,
    /// The text is longer than a paste should be (a long take over 5 000 characters,
    /// docs/dictation.md §22): it waits on the clipboard.
    TooLong,
    /// Another window came to the front while the take was processed (docs/dictation.md §14.3):
    /// the text was copied, not pasted where the user no longer is.
    TargetChanged,
    /// The system did not allow Voltip's remote interaction (GNOME asks through its remote-desktop
    /// portal, docs/dictation.md §14.9): the user refused or closed the dialog. The text waits on
    /// the clipboard; the next paste asks again.
    RemoteDenied,
    /// GNOME's remote-desktop portal is there but could not be used for this paste (it did not
    /// answer, or its session or keyboard failed, docs/dictation.md §14.9). The text waits on the
    /// clipboard; the next paste tries again.
    RemoteUnavailable,
    /// Anything else.
    Other,
}

/// A clipboard fallback as the injector reports it: its kind and the original message (the
/// history keeps both; the interface shows the message only under the technical details).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InjectNote {
    /// What the interface says.
    pub code: ClipboardCode,
    /// The message as the tool or the system gave it.
    pub detail: String,
}

impl InjectNote {
    /// A note of `code` with `detail`.
    pub fn new(code: ClipboardCode, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }

    /// A note with no kind the interface can name.
    pub fn other(detail: impl Into<String>) -> Self {
        Self::new(ClipboardCode::Other, detail)
    }
}

/// Injection outcome.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Injection {
    /// Route taken.
    pub via: Via,
    /// Why the text stayed in the clipboard when a paste was requested.
    pub note: Option<InjectNote>,
}

pub use voltip_platform::insert_check::rules::{CONFIRM_WITHIN, CONTEXT_CHARS, FOCUS_READ_DEADLINE, FocusContext, InsertCheck, Settled, UnconfirmedWhy};

/// Reads the focused control of the application in front, once before a paste and again after it
/// (docs/dictation.md §28): the desktop shell's UI Automation / Accessibility / AT-SPI reader. What
/// it reads stays in memory and is compared there: never stored, sent or logged.
pub trait FocusReader: Send + Sync {
    /// Read the focused control right before the paste of `expected` into `app`, the application
    /// the paste goes to (without one the engine reads nothing, docs/dictation.md §28.2). An error
    /// says why there is nothing to compare with afterwards. Blocking, bounded by
    /// [`FOCUS_READ_DEADLINE`].
    fn watch(&self, app: &ForegroundApp, expected: &super::insert_check::Expected) -> Result<Box<dyn FocusWatch>, UnconfirmedWhy>;

    /// Read the focused control of `app` for 从选中文字学习 (docs/dictation.md §35): its paragraph
    /// around the selection or the caret, at most [`CONTEXT_CHARS`] characters on each side, with
    /// `hint` (the copied selection) placing it in a control that tells no caret. The insert
    /// check's rules hold (no terminal, remote desktop, virtual machine or password field). A
    /// reader that cannot read the context says `Unreadable`. Blocking, bounded by
    /// [`FOCUS_READ_DEADLINE`].
    fn context(&self, app: &ForegroundApp, hint: Option<&str>) -> Result<FocusContext, UnconfirmedWhy> {
        let _ = (app, hint);
        Err(UnconfirmedWhy::Unreadable)
    }
}

/// One paste's reading of the focused control, settled once the paste went out.
pub trait FocusWatch: Send {
    /// Read the control every [`super::insert_check::POLL_EVERY`] for at most `within`, and
    /// decide ([`super::insert_check::decide`]). Blocking.
    fn settle(self: Box<Self>, within: Duration) -> Settled;

    /// [`FocusWatch::settle`], keeping the control for 自动跟踪输入框里的修改 (docs/dictation.md
    /// §35.10) when the paste was written there. A reader that cannot keep a control settles and
    /// keeps nothing. Blocking.
    fn settle_and_keep(self: Box<Self>, within: Duration) -> (Settled, Option<Box<dyn FocusFollow>>) {
        (self.settle(within), None)
    }
}

/// The control a written paste went to, kept while 自动跟踪输入框里的修改 follows it
/// (docs/dictation.md §35.10). Dropping it releases the control, without waiting.
pub trait FocusFollow: Send + Sync {
    /// The kept control's paragraph around its selection or caret ([`FocusContext`]) while it has
    /// the keyboard focus: `ControlChanged` when another control has it, `Unreadable` for nothing
    /// focused, a password field or a control that no longer answers, `Timeout` past
    /// [`FOCUS_READ_DEADLINE`]. Blocking, bounded by that deadline.
    fn context(&self, hint: Option<&str>) -> Result<FocusContext, UnconfirmedWhy>;
}

/// When a voice edit's copy chord can reach the foreground application (docs/dictation.md §19).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SelectionTiming {
    /// At the hotkey press: the hotkey does not grab the keyboard (Windows `RegisterHotKey`, macOS
    /// Carbon, a compositor shortcut running `--edit-toggle`).
    #[default]
    AtPress,
    /// Only once the hotkey's key is up: an X11 `XGrabKey` routes every key event — the copy chord
    /// included — to the grabbing client while the key is down (X11 and XWayland sessions).
    AfterKeyUp,
}

/// The one point that decides whether a take's text still goes out (docs/dictation.md §14.3):
/// `Pending`, then `Delivering` once the injector is about to paste (or type, or copy), then
/// `Delivered`; or `Cancelled` when the take was cancelled first. Every change is a single
/// compare-and-swap, so a cancel and the start of a delivery cannot both win.
#[derive(Clone, Debug, Default)]
pub struct InsertGate(Arc<AtomicU8>);

const GATE_PENDING: u8 = 0;
const GATE_DELIVERING: u8 = 1;
const GATE_DELIVERED: u8 = 2;
const GATE_CANCELLED: u8 = 3;

/// What a cancel found at the gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GateCancel {
    /// Nothing had gone out: nothing will.
    Cancelled,
    /// The text was going out or out already: the take finishes as if there had been no cancel.
    TooLate,
}

impl InsertGate {
    /// A pending gate.
    pub fn new() -> Self {
        Self::default()
    }

    /// Right before the delivery: `Pending → Delivering`. `false` when the take was cancelled
    /// first (or this gate already let a delivery through): nothing may go out.
    pub fn begin_delivery(&self) -> bool {
        self.0.compare_exchange(GATE_PENDING, GATE_DELIVERING, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }

    /// The delivery returned: `Delivering → Delivered`.
    pub fn delivered(&self) {
        let _ = self.0.compare_exchange(GATE_DELIVERING, GATE_DELIVERED, Ordering::SeqCst, Ordering::SeqCst);
    }

    /// The take is cancelled: `Pending → Cancelled`, or too late when a delivery had begun.
    pub fn cancel(&self) -> GateCancel {
        match self.0.compare_exchange(GATE_PENDING, GATE_CANCELLED, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) | Err(GATE_CANCELLED) => GateCancel::Cancelled,
            Err(_) => GateCancel::TooLate,
        }
    }

    /// A delivery went through the gate (it is `Delivering` or `Delivered`).
    pub fn reached(&self) -> bool {
        matches!(self.0.load(Ordering::SeqCst), GATE_DELIVERING | GATE_DELIVERED)
    }
}

/// What became of one piece of an insert session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inserted {
    /// The piece was delivered (pasted, or left on the clipboard: [`Injection::via`]).
    Delivered(Injection),
    /// `may_deliver` said no right before the delivery: nothing went out, the clipboard is back
    /// to what the session found.
    Cancelled,
}

/// The pieces of one take's text, delivered through one clipboard session (docs/dictation.md
/// §14.3): the whole take is one piece; `live_inject` (§12) has one per sentence. The clipboard is
/// saved before the first piece and put back once, after the last. Every method blocks; the core
/// calls them on blocking threads.
pub trait InsertSession: Send {
    /// Deliver `text`. `may_deliver` is asked right before the delivery — the core checks the
    /// target window there and opens the take's [`InsertGate`] — and `false` calls the piece off.
    fn piece(&mut self, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<Inserted, DictationError>;
    /// The take's text is all in: the clipboard comes back once the target has read the last paste.
    fn finish(&mut self);
    /// The take was cancelled: the clipboard comes back as soon as that is safe.
    fn abort(&mut self);
}

/// The default insert session: every piece through [`Injector::inject`] once `may_deliver` agrees,
/// nothing to put back.
struct EachPiece<I: ?Sized>(Option<Arc<I>>);

impl<I: Injector + ?Sized> InsertSession for EachPiece<I> {
    fn piece(&mut self, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<Inserted, DictationError> {
        let Some(injector) = &self.0 else { return Ok(Inserted::Cancelled) };
        if !may_deliver() {
            return Ok(Inserted::Cancelled);
        }
        injector.inject(text).map(Inserted::Delivered)
    }

    fn finish(&mut self) {
        self.0 = None;
    }

    fn abort(&mut self) {
        self.0 = None;
    }
}

/// Puts text into the foreground application — and, for voice edit, reads what is selected there.
pub trait Injector: Send + Sync + 'static {
    /// Inject `text`. Blocking (clipboard + synthetic key events + a short restore delay); the
    /// core calls it from a blocking task.
    fn inject(&self, text: &str) -> Result<Injection, DictationError>;

    /// One take's insert session ([`InsertSession`]). The default delivers each piece through
    /// [`Injector::inject`] after asking `may_deliver` — the shells without a clipboard session
    /// of their own (the phone) and the fakes.
    fn begin_insert(self: Arc<Self>) -> Box<dyn InsertSession> {
        Box::new(EachPiece(Some(self)))
    }

    /// Put `text` on the clipboard and nothing else, whatever `EngineSettings.inject` says: a paste
    /// from the history whose window is gone ([`crate::paste`]). Blocking, like `inject`. The
    /// default belongs to shells without a clipboard of their own (the phone).
    fn copy(&self, text: &str) -> Result<(), DictationError> {
        let _ = text;
        Err(DictationError::Inject("this shell has no clipboard".to_owned()))
    }

    /// The foreground application's selection (docs/dictation.md §19): clipboard saved, copy
    /// chord pressed after releasing `held` (the edit hotkey's modifiers the user may still
    /// hold), clipboard restored. `Ok(None)` = nothing selected. Blocking, like `inject`. The
    /// default belongs to shells that cannot read a selection (the phone).
    fn copy_selection(&self, held: &[Modifier]) -> Result<Option<String>, DictationError> {
        let _ = held;
        Err(DictationError::EditUnavailable("this shell cannot read the selection".to_owned()))
    }

    /// When the copy can be sent ([`SelectionTiming`]); the default copies at the press.
    fn selection_timing(&self) -> SelectionTiming {
        SelectionTiming::AtPress
    }

    /// Whether `app_id` (as the foreground probe names it; docs/dictation.md §19.2) is a terminal
    /// on this host, whose selection a voice edit cannot replace. The core refuses the edit there
    /// before any key is pressed. The default — a shell without a copy chord — knows none.
    fn is_terminal_app(&self, app_id: &str) -> bool {
        let _ = app_id;
        false
    }

    /// Whether `app_id` is a terminal on this host for 从选中文字学习 (docs/dictation.md §35): its
    /// selection is program output, not a dictation the user corrected, so nothing is copied there.
    /// Unlike [`Injector::is_terminal_app`] this includes macOS's terminals, where Cmd+C copies
    /// without reaching the program but the text is still not a dictation. The default is the
    /// voice edit's table.
    fn holds_program_output(&self, app_id: &str) -> bool {
        self.is_terminal_app(app_id)
    }

    /// The reader that checks whether a paste reached the focused field (docs/dictation.md §28).
    /// The default — the phone, the local speech service, most fakes — has none: no check runs.
    fn focus_reader(&self) -> Option<Arc<dyn FocusReader>> {
        None
    }
}

/// The part of a take kept in memory and recognised in one piece (docs/dictation.md §22): a
/// dictation take that stops before it is a short take, as before; a longer one is recognised in
/// segments from its recording file. Also the longest voice edit.
pub const MAX_RECORDING: Duration = Duration::from_secs(120);
/// Longest recording of a phone's take in the streaming output modes (docs/dictation.md §12,
/// §20): text leaves the recogniser as it is spoken, so the take can run 10 min.
pub const MAX_RECORDING_STREAMING: Duration = Duration::from_secs(600);
/// Longest recording of a phone's take (docs/dictation.md §20; a take on this computer follows
/// `Settings.recording.max_minutes`, §22): [`MAX_RECORDING`] for a whole take,
/// [`MAX_RECORDING_STREAMING`] for `streaming_final` / `live_inject`.
pub fn max_recording(mode: OutputMode) -> Duration {
    match mode {
        OutputMode::WholeTake => MAX_RECORDING,
        OutputMode::StreamingFinal | OutputMode::LiveInject => MAX_RECORDING_STREAMING,
    }
}
/// Recordings shorter than this are not uploaded.
pub const MIN_RECORDING: Duration = Duration::from_millis(300);
/// Longest selection an edit sends to the built-in service (§19). Longer selections can go to
/// a personal service, whose result stays on the clipboard for manual replacement.
pub const MAX_EDIT_SELECTION_CHARS: usize = super::long::REFINE_MAX_CHARS;
/// How long a terminal state (`Done` / `Cancelled` / `Failed` without text) stays before `Idle`.
pub const DWELL: Duration = Duration::from_millis(2500);
/// The shortest time 设置 › 说话「写入后保留提示」 keeps the pill after a `Done` that was pasted,
/// or copied on purpose, in ms (`EngineSettings.done_dwell_ms`, docs/dictation.md §2).
pub const MIN_DONE_DWELL_MS: u32 = 300;
/// The longest time it keeps the pill.
pub const MAX_DONE_DWELL_MS: u32 = 2000;
/// The default of `EngineSettings.done_dwell_ms`: `0`, the pill closes at once. A take that worked
/// is in the text already, and the pill is in the way of it.
pub const DEFAULT_DONE_DWELL_MS: u32 = 0;
/// How long the pill keeps a `Done` that was pasted, or copied on purpose (docs/dictation.md §2):
/// nothing for `0` (it closes at once, `Done.closes`), any other `ms` held to
/// [`MIN_DONE_DWELL_MS`]–[`MAX_DONE_DWELL_MS`]. `SetEngines` takes only what
/// [`done_dwell_accepted`] takes, but a settings file edited by hand, or saved by an earlier version
/// (up to 10 s), may hold any number.
pub fn done_dwell(ms: u32) -> Duration {
    if ms == 0 { Duration::ZERO } else { Duration::from_millis(u64::from(ms.clamp(MIN_DONE_DWELL_MS, MAX_DONE_DWELL_MS))) }
}
/// Whether `SetEngines` takes `ms` as a new `EngineSettings.done_dwell_ms`: `0` (the pill closes at
/// once) or a time from [`MIN_DONE_DWELL_MS`] to [`MAX_DONE_DWELL_MS`].
pub fn done_dwell_accepted(ms: u32) -> bool {
    ms == 0 || (MIN_DONE_DWELL_MS..=MAX_DONE_DWELL_MS).contains(&ms)
}
/// How long a `Done` the pill closes at once (`Done.closes`, docs/dictation.md §2) stays before
/// `Idle`: the main window's and the phone's line about the take come and go with the phase, and
/// stay as long as they did when the pill stayed 1.5 s by default. A new take starts at any time.
pub const CLOSED_DONE_DWELL: Duration = Duration::from_millis(1500);
/// How long `Failed` with recoverable text stays before `Idle` (the pill offers "copy").
pub const DWELL_WITH_TEXT: Duration = Duration::from_secs(6);
/// Minimum interval between two `Listening.live` updates from partial results (12.5 Hz).
pub const PARTIAL_THROTTLE: Duration = Duration::from_millis(80);
/// Samples per decode step of the live worker (100 ms at 16 kHz), unless the recogniser asks for
/// another ([`StreamingTranscriber::chunk_samples`]).
pub const LIVE_CHUNK_SAMPLES: usize = 1600;
/// Sample rate of the live tap.
pub const LIVE_SAMPLE_RATE_HZ: u32 = 16_000;
/// How long a take's start waits for the foreground probe (docs/dictation.md §18.4); no answer by
/// then means no scene. The device opens right after.
pub const PROBE_DEADLINE: Duration = Duration::from_millis(100);

#[cfg(test)]
mod tests {
    use super::*;

    /// docs/dictation.md §2: by default the pill closes at once after a paste or a copy on purpose
    /// (`0`); 写入后保留提示 keeps it from 0.3 to 2 s. A saved number from 1 to 299 ms is kept for
    /// 0.3 s, one past 2 s (an earlier version took up to 10 s, and a file may be edited by hand)
    /// for 2 s.
    #[test]
    fn the_pill_closes_at_once_by_default_and_a_kept_notice_is_held_to_its_range() {
        assert_eq!(DEFAULT_DONE_DWELL_MS, 0);
        assert_eq!(done_dwell(DEFAULT_DONE_DWELL_MS), Duration::ZERO, "closes at once");
        assert_eq!((MIN_DONE_DWELL_MS, MAX_DONE_DWELL_MS), (300, 2000));
        for (saved, kept) in [
            (0, 0),
            (1, 300),
            (120, 300),
            (299, 300),
            (300, 300),
            (1000, 1000),
            (1500, 1500),
            (2000, 2000),
            (2001, 2000),
            (3000, 2000),
            (10_000, 2000),
            (u32::MAX, 2000),
        ] {
            assert_eq!(done_dwell(saved), Duration::from_millis(kept), "{saved} ms saved");
        }
        assert!(done_dwell(MAX_DONE_DWELL_MS) < DWELL, "a take that failed or was cancelled stays longer");
        // The main window's and the phone's line about the take stay as long as before.
        assert_eq!(CLOSED_DONE_DWELL, Duration::from_millis(1500));
    }

    /// docs/dictation.md §2: `SetEngines` takes only `0` (closes at once) or a time in the range.
    #[test]
    fn a_new_done_dwell_is_zero_or_inside_the_range() {
        for ms in [0, 300, 301, 1000, 1999, 2000] {
            assert!(done_dwell_accepted(ms), "{ms}");
        }
        for ms in [1, 120, 299, 2001, 3000, 10_000, u32::MAX] {
            assert!(!done_dwell_accepted(ms), "{ms}");
        }
    }

    #[test]
    fn errors_render_their_kind_and_via_is_snake_case() {
        assert_eq!(DictationError::NoSpeech.to_string(), "没有听到声音");
        assert_eq!(DictationError::Asr("401".into()).to_string(), "asr: 401");
        assert_eq!(DictationError::Audio("no device".into()).to_string(), "audio: no device");
        assert_eq!(DictationError::Refine("x".into()).to_string(), "refine: x");
        assert_eq!(DictationError::Inject("x".into()).to_string(), "inject: x");
        assert_eq!(DictationError::NoSelection.to_string(), "没有选中文本");
        assert_eq!(DictationError::SelectionTooLong(2400).to_string(), "选中文本过长：2400 字（上限 2000 字）");
        assert_eq!(DictationError::Selection("no copy tool".into()).to_string(), "selection: no copy tool");
        assert_eq!(DictationError::EditUnavailable("no key".into()).to_string(), "edit: no key");
        assert_eq!(SelectionTiming::default(), SelectionTiming::AtPress);
        assert!(DictationError::Busy.to_string().contains("正在进行"));
        assert!(DictationError::Idle.to_string().contains("没有进行中的听写"));
        assert_eq!(serde_json::to_string(&Via::Clipboard).unwrap(), r#""clipboard""#);
        assert_eq!(serde_json::from_str::<Via>(r#""paste""#).unwrap(), Via::Paste);
        assert!(MIN_RECORDING < DWELL && DWELL < DWELL_WITH_TEXT && DWELL_WITH_TEXT < MAX_RECORDING);
        let frame = LevelFrame { rms_dbfs: -20.0, peak_dbfs: -3.0, clipping: false, sample_rate_hz: 16_000, channels: 1, seq: 7 };
        let json = serde_json::to_string(&frame).unwrap();
        assert!(json.contains(r#""rms_dbfs":-20.0"#) && json.contains(r#""seq":7"#), "{json}");
        let segment = Segment { text: "你好。".into(), refined: None, start_ms: 120, end_ms: 1480 };
        assert_eq!(serde_json::to_string(&segment).unwrap(), r#"{"text":"你好。","start_ms":120,"end_ms":1480}"#);
        assert_eq!(
            StreamFinal::default(),
            StreamFinal { committed: Vec::new(), tail: String::new(), model: None, provider: None, fallback: None, glossary_sent: None, note: None }
        );
        assert_eq!(PARTIAL_THROTTLE, Duration::from_millis(80));
        assert_eq!(LIVE_CHUNK_SAMPLES as u32 * 10, LIVE_SAMPLE_RATE_HZ, "one chunk is 100 ms");
    }

    /// docs/dictation.md §19: an injector that knows nothing about selections (the phone's) refuses
    /// the copy with `edit_unavailable` and reports the press as its timing.
    #[test]
    fn an_injector_without_selection_support_refuses_the_copy() {
        struct PasteOnly;
        impl Injector for PasteOnly {
            fn inject(&self, _text: &str) -> Result<Injection, DictationError> {
                Ok(Injection { via: Via::Paste, note: None })
            }
        }
        assert_eq!(PasteOnly.inject("x").unwrap().via, Via::Paste);
        assert!(matches!(PasteOnly.copy_selection(&[Modifier::Alt]), Err(DictationError::EditUnavailable(m)) if m.contains("cannot read the selection")));
        assert_eq!(PasteOnly.selection_timing(), SelectionTiming::AtPress);
        assert!(!PasteOnly.is_terminal_app("windowsterminal"), "no copy chord, no terminal table");
        assert_eq!(DictationError::EditInTerminal.to_string(), "终端里不支持语音编辑：终端里的选区不能被替换");
        assert_eq!(MAX_EDIT_SELECTION_CHARS, 2000);
    }

    /// docs/dictation.md §18.2: the probe's answer is normalised and cleaned before the core keeps
    /// it; `Debug` of the app and of the refine context never shows the title or the texts.
    #[test]
    fn foreground_answers_are_sanitised_and_never_debug_print_the_title() {
        let raw = ForegroundApp { app_id: " Slack.EXE ".into(), name: " Slack\n".into(), title: Some("  #dev\u{7}chat  ".into()), window: Some(42) };
        let app = raw.sanitized().unwrap();
        assert_eq!(app, ForegroundApp { app_id: "slack".into(), name: "Slack".into(), title: Some("#dev chat".into()), window: Some(42) });
        // Neither the title nor the window id is printed.
        assert_eq!(format!("{app:?}"), r#"ForegroundApp { app_id: "slack", name: "Slack", title: true }"#);
        let nameless = ForegroundApp { app_id: "code".into(), name: "  ".into(), title: Some("\u{7}".into()), window: None }.sanitized().unwrap();
        assert_eq!((nameless.name.as_str(), nameless.title), ("code", None), "the id stands in for an empty name");
        assert_eq!(ForegroundApp { app_id: ".exe".into(), name: "x".into(), title: None, window: None }.sanitized(), None);
        let long = ForegroundApp { app_id: "a".into(), name: "名".repeat(100), title: Some("t".repeat(500)), window: None }.sanitized().unwrap();
        assert_eq!((long.name.chars().count(), long.title.map(|t| t.chars().count())), (MAX_CONTEXT_NAME_CHARS, Some(MAX_CONTEXT_TITLE_CHARS)));
        let context = RefineContext { app_name: Some("Slack".into()), window_title: Some("secret title".into()), instruction: None };
        assert_eq!(format!("{context:?}"), "RefineContext { app_name: true, window_title: true, instruction: false }");
        assert!(!format!("{:?}", RefineHints { context: context.clone(), ..RefineHints::default() }).contains("secret"));
        assert!(!context.is_empty() && RefineContext::default().is_empty());
        assert_eq!(PROBE_DEADLINE, Duration::from_millis(100));
    }

    /// A phone's take keeps the cap of its output mode (docs/dictation.md §12, §20): 120 s for a
    /// whole take, 10 min when the text streams out; the capture options carry it to the recorder.
    #[test]
    fn max_recording_is_per_output_mode_and_capture_options_default_to_the_whole_take() {
        assert_eq!(max_recording(OutputMode::WholeTake), MAX_RECORDING);
        assert_eq!(MAX_RECORDING, Duration::from_secs(120), "existing whole-take behaviour");
        assert_eq!(max_recording(OutputMode::StreamingFinal), MAX_RECORDING_STREAMING);
        assert_eq!(max_recording(OutputMode::LiveInject), Duration::from_secs(600));
        let microphone = CaptureOptions {
            live: false,
            max_duration: MAX_RECORDING,
            long: false,
            source: RecordingSource::Microphone,
            output_device: None,
            echo_cancel: false,
            ready_cue: ReadySound::Off,
        };
        assert_eq!(CaptureOptions::default(), microphone);
        assert_eq!(CaptureOptions::LIVE, CaptureOptions { live: true, ..microphone });
        assert!(format!("{:?}", CaptureOptions::LIVE).contains("live: true"));
    }

    /// docs/dictation.md §22: a take on this computer records from the settings' source for their
    /// length, and is `long` (a recording file, segments) only when it may run past 120 s.
    #[test]
    fn a_dictation_take_follows_the_recording_settings() {
        let settings = RecordingSettings::default();
        let options = CaptureOptions::dictation(&settings, true);
        assert_eq!((options.max_duration, options.long, options.live), (Duration::from_secs(600), true, true), "10 minutes by default");
        assert_eq!(options.source, RecordingSource::Microphone);
        let short = |max_minutes| CaptureOptions::dictation(&RecordingSettings { max_minutes, ..RecordingSettings::default() }, false);
        assert_eq!((short(1).max_duration, short(1).long), (Duration::from_secs(60), false));
        assert_eq!((short(2).max_duration, short(2).long), (MAX_RECORDING, false), "2 minutes is a short take, as before");
        assert_eq!((short(120).max_duration, short(120).long), (Duration::from_secs(7200), true));
        let mixed = RecordingSettings {
            source: RecordingSource::Mixed,
            output_device: Some("wasapi:out".into()),
            max_minutes: 30,
            echo_cancel: true,
            ready_sound: ReadySound::Off,
        };
        let options = CaptureOptions::dictation(&mixed, false);
        assert_eq!((options.source, options.output_device.as_deref()), (RecordingSource::Mixed, Some("wasapi:out")));
        // docs/dictation.md §22.6: the echo is cancelled in a mixed take unless it is switched off,
        // and only there: a take of one source has nothing to cancel.
        assert!(options.echo_cancel);
        assert!(!CaptureOptions::dictation(&RecordingSettings { echo_cancel: false, ..mixed.clone() }, false).echo_cancel);
        for source in [RecordingSource::Microphone, RecordingSource::System] {
            assert!(!CaptureOptions::dictation(&RecordingSettings { source, ..mixed.clone() }, false).echo_cancel, "{source:?}");
        }
        assert!(RecordingSettings::default().echo_cancel, "on by default");
        // docs/dictation.md §30.3: the ready cue when enabled (`on` or `silent`) and the take
        // records the microphone alone; the computer's sound would carry the cue into the take.
        assert_eq!(RecordingSettings::default().ready_sound, ReadySound::Off, "off by default");
        assert_eq!(options.ready_cue, ReadySound::Off);
        for mode in [ReadySound::On, ReadySound::Silent] {
            for (source, cue) in [(RecordingSource::Microphone, mode), (RecordingSource::System, ReadySound::Off), (RecordingSource::Mixed, ReadySound::Off)] {
                let active = RecordingSettings { source, ready_sound: mode, ..mixed.clone() };
                assert_eq!(CaptureOptions::dictation(&active, false).ready_cue, cue, "{mode:?} / {source:?}");
            }
        }
    }

    /// `Recording::slice_from_ms` keeps the audio after the cut (sample-exact), re-encodes a valid
    /// WAV and recomputes the length; out-of-range cuts and unparseable input are harmless.
    #[test]
    fn recording_slices_from_a_millisecond_offset() {
        let samples: Vec<i16> = (0..1600).map(|i| (i % 200) as i16 * 100).collect();
        let rec = Recording { wav: wav::encode_pcm16(&samples, 16_000), duration_ms: 100, sample_rate_hz: 16_000 };
        let tail = rec.slice_from_ms(40);
        assert_eq!(tail.sample_rate_hz, 16_000);
        assert_eq!(tail.duration_ms, 60);
        let (frames, _) = wav::pcm_data(&tail.wav).unwrap().as_chunks::<2>();
        assert_eq!(frames.len(), 960, "1600 − 40 ms × 16 samples/ms");
        assert_eq!(i16::from_le_bytes(frames[0]), samples[640], "the cut is sample-exact");
        assert_eq!(rec.slice_from_ms(0), rec, "a cut at zero is the whole take");
        let past = rec.slice_from_ms(5_000);
        assert_eq!(past.duration_ms, 0);
        assert_eq!(wav::pcm_data(&past.wav).unwrap().len(), 0);
        let junk = Recording { wav: b"not a wav".to_vec(), duration_ms: 7, sample_rate_hz: 16_000 };
        assert_eq!(junk.slice_from_ms(3), junk, "unparseable audio is returned whole");
        let zero_rate = Recording { wav: wav::encode_pcm16(&[1, 2, 3], 0), duration_ms: 0, sample_rate_hz: 0 };
        assert_eq!(zero_rate.slice_from_ms(1).duration_ms, 0);
    }
}

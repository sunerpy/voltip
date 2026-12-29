//! In-memory implementations of the dictation ports. **Test / headless support only**: they are a
//! plain public module so the bridge and the shells can build a working core without a microphone
//! or a network, but nothing here belongs in a production wiring.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use parking_lot::Mutex;

use super::engine::DictationPorts;
use super::insert_check::{Expected, FocusContext, FocusText, Sample, decide};
use super::ports::{
    AskRoute, Asked, AsrNote, AudioSource, Capture, CaptureOptions, DictationError, FocusFollow, FocusReader, FocusWatch, ForegroundApp, ForegroundProbe,
    InjectNote, Injection, Injector, InsertCheck, InsertSession, Inserted, LIVE_CHUNK_SAMPLES, LevelFrame, LivePcm, PCM_SAMPLE_RATE_HZ, PROBE_DEADLINE,
    PcmStream, Recording, RefineHints, Refined, Refiner, Segment, SelectionTiming, Settled, StreamEvent, StreamFinal, StreamingSession, StreamingTranscriber,
    Transcriber, Transcript, TranslateInto, Translated, UnconfirmedWhy, Via,
};
use super::wav;
use crate::app_icons::{AppIcon, AppIconSource, IconFormat};
use crate::hotkey::Modifier;

/// Sample rate of the synthetic recordings.
pub const SAMPLE_RATE_HZ: u32 = 16_000;
/// Text the default fake transcriber returns.
pub const FAKE_TRANSCRIPT: &str = "你好，世界";
/// Latency the fakes report.
pub const FAKE_LATENCY_MS: u64 = 42;
/// How long a held fake call (a gated injection or copy, a held recogniser session, a hanging
/// probe) waits to be released before it gives up with a panic.
const HOLD_LIMIT: Duration = Duration::from_secs(30);

/// Wait on `cv` while `held` is true of the guarded value, for at most `limit`, and panic past it.
/// A test that fails while a fake call is held never releases it, and dropping a runtime waits for
/// every blocking thread: without the limit that test hangs the whole run instead of failing.
fn wait_released<'a, T>(
    guard: std::sync::MutexGuard<'a, T>,
    cv: &std::sync::Condvar,
    limit: Duration,
    held: impl FnMut(&mut T) -> bool,
) -> std::sync::MutexGuard<'a, T> {
    let (guard, wait) = cv.wait_timeout_while(guard, limit, held).unwrap_or_else(std::sync::PoisonError::into_inner);
    if wait.timed_out() {
        drop(guard);
        panic!("a held fake call was not released within {limit:?}");
    }
    guard
}

/// A mono 16 kHz recording of a 440 Hz tone at −6 dBFS, `ms` long.
pub fn speech_recording(ms: u64) -> Recording {
    let n = usize::try_from(u64::from(SAMPLE_RATE_HZ) * ms / 1000).unwrap_or(0);
    let samples: Vec<i16> = (0..n)
        .map(|i| {
            let t = i as f32 / SAMPLE_RATE_HZ as f32;
            ((t * 440.0 * std::f32::consts::TAU).sin() * 16_000.0) as i16
        })
        .collect();
    Recording { wav: wav::encode_pcm16(&samples, SAMPLE_RATE_HZ), duration_ms: ms, sample_rate_hz: SAMPLE_RATE_HZ }
}

/// A recording of nothing, `ms` long.
pub fn silent_recording(ms: u64) -> Recording {
    let n = usize::try_from(u64::from(SAMPLE_RATE_HZ) * ms / 1000).unwrap_or(0);
    Recording { wav: wav::encode_pcm16(&vec![0; n], SAMPLE_RATE_HZ), duration_ms: ms, sample_rate_hz: SAMPLE_RATE_HZ }
}

#[derive(Clone)]
enum AudioMode {
    Record(Recording),
    FailStart(String),
    FailStop(String),
}

/// Microphone stand-in: hands out a fixed recording (or fails), counts starts and stops, emits a
/// few level frames and the `ready` mark on start, and — when asked for `live` — a 16 kHz tap that
/// replays the recording's samples ([`FakeLivePcm`]) and closes when the capture stops.
pub struct FakeAudio {
    mode: AudioMode,
    starts: AtomicUsize,
    stops: Arc<AtomicUsize>,
    live_requests: AtomicUsize,
    /// Skip the `on_ready` call (a device that never delivers audio).
    never_ready: bool,
    /// Hand `on_ready` to the test instead of calling it ([`FakeAudio::ready_by_hand`]).
    held_ready: Option<HeldReady>,
    /// The live tap reports an overrun from its first read.
    tap_overrun: bool,
    /// `max_duration` of every successful start, in order.
    max_durations: Mutex<Vec<Duration>>,
    /// Every start's options, in order (docs/dictation.md §22: source, length, `long`).
    options: Mutex<Vec<CaptureOptions>>,
    /// The device id of every start, in order (`None` = the default input).
    devices: Mutex<Vec<Option<String>>>,
    /// A long take's stream (docs/dictation.md §22): its length in samples and where samples go
    /// missing (`at`, `len`); handed out when a start asks for `long`.
    long: Option<(u64, Vec<(u64, u64)>)>,
}

impl FakeAudio {
    /// 1.5 s of speech-like audio.
    pub fn speech() -> Self {
        Self::recording(speech_recording(1500))
    }

    /// 1.5 s of silence.
    pub fn silence() -> Self {
        Self::recording(silent_recording(1500))
    }

    /// A recording that is too short to upload.
    pub fn short() -> Self {
        Self::recording(speech_recording(100))
    }

    /// Any recording.
    pub fn recording(recording: Recording) -> Self {
        Self::with_mode(AudioMode::Record(recording))
    }

    /// `start` fails with `Audio(message)`.
    pub fn failing_start(message: &str) -> Self {
        Self::with_mode(AudioMode::FailStart(message.to_owned()))
    }

    /// `start` succeeds, `stop` fails with `Audio(message)`.
    pub fn failing_stop(message: &str) -> Self {
        Self::with_mode(AudioMode::FailStop(message.to_owned()))
    }

    /// A device that opens but never delivers a sample: `on_ready` is never called.
    pub fn never_ready(self) -> Self {
        Self { never_ready: true, ..self }
    }

    /// A device whose first samples arrive when the test says: every start hands its `on_ready`
    /// to the returned [`HeldReady`] instead of calling it.
    pub fn ready_by_hand(self) -> (Self, HeldReady) {
        let held = HeldReady::default();
        (Self { held_ready: Some(held.clone()), ..self }, held)
    }

    /// The live tap reports an overrun at once (the decoder "fell behind").
    pub fn overrunning(self) -> Self {
        Self { tap_overrun: true, ..self }
    }

    /// A start that asks for a long take's stream gets one of `seconds` ([`FakePcmStream`]).
    pub fn long(self, seconds: u64) -> Self {
        Self { long: Some((seconds * u64::from(PCM_SAMPLE_RATE_HZ), Vec::new())), ..self }
    }

    /// The long take's stream loses `len_s` seconds at `at_s` (the shell's buffer overflowed).
    pub fn with_gap(mut self, at_s: u64, len_s: u64) -> Self {
        let rate = u64::from(PCM_SAMPLE_RATE_HZ);
        if let Some((_, gaps)) = &mut self.long {
            gaps.push((at_s * rate, len_s * rate));
        }
        self
    }

    fn with_mode(mode: AudioMode) -> Self {
        Self {
            mode,
            starts: AtomicUsize::new(0),
            stops: Arc::new(AtomicUsize::new(0)),
            live_requests: AtomicUsize::new(0),
            never_ready: false,
            held_ready: None,
            tap_overrun: false,
            max_durations: Mutex::new(Vec::new()),
            options: Mutex::new(Vec::new()),
            devices: Mutex::new(Vec::new()),
            long: None,
        }
    }

    /// Successful `start` calls so far.
    pub fn starts(&self) -> usize {
        self.starts.load(Ordering::SeqCst)
    }

    /// `stop` calls so far (including failing ones).
    pub fn stops(&self) -> usize {
        self.stops.load(Ordering::SeqCst)
    }

    /// Successful `start` calls that asked for a live tap.
    pub fn live_requests(&self) -> usize {
        self.live_requests.load(Ordering::SeqCst)
    }

    /// The recording cap every successful `start` was asked for, in order.
    pub fn max_durations(&self) -> Vec<Duration> {
        self.max_durations.lock().clone()
    }

    /// The options of every start, in order.
    pub fn options(&self) -> Vec<CaptureOptions> {
        self.options.lock().clone()
    }

    /// The device id every start asked for, in order (`None` = the default input).
    pub fn devices(&self) -> Vec<Option<String>> {
        self.devices.lock().clone()
    }
}

/// A microphone that numbers its samples: the recording of a capture holds the numbers of the
/// samples spoken while it was open, so that a test sees one that is missing, doubled or out of
/// order, and a device that was opened a second time.
#[derive(Clone, Default)]
pub struct NumberedAudio {
    spoken: Arc<AtomicU64>,
    starts: Arc<AtomicUsize>,
    stops: Arc<AtomicUsize>,
    lost: Arc<AtomicUsize>,
}

impl NumberedAudio {
    /// The user speaks for `ms`.
    pub fn speak(&self, ms: u64) {
        self.spoken.fetch_add(ms * u64::from(SAMPLE_RATE_HZ) / 1000, Ordering::SeqCst);
    }

    /// Captures opened, captures stopped, and captures dropped with their audio.
    pub fn captures(&self) -> (usize, usize, usize) {
        (self.starts.load(Ordering::SeqCst), self.stops.load(Ordering::SeqCst), self.lost.load(Ordering::SeqCst))
    }

    /// Sample number `i` as the recording holds it.
    pub fn sample(i: u64) -> i16 {
        i16::try_from(i % 30_011).unwrap_or(i16::MAX)
    }
}

impl AudioSource for NumberedAudio {
    fn start(
        &self,
        _device_id: Option<&str>,
        _on_level: Box<dyn Fn(LevelFrame) + Send>,
        on_ready: Box<dyn FnOnce() + Send>,
        _options: CaptureOptions,
    ) -> Result<Box<dyn Capture>, DictationError> {
        self.starts.fetch_add(1, Ordering::SeqCst);
        on_ready();
        Ok(Box::new(NumberedCapture { audio: self.clone(), from: self.spoken.load(Ordering::SeqCst), stopped: false }))
    }
}

struct NumberedCapture {
    audio: NumberedAudio,
    from: u64,
    stopped: bool,
}

impl Capture for NumberedCapture {
    fn stop(mut self: Box<Self>) -> Result<Recording, DictationError> {
        self.stopped = true;
        self.audio.stops.fetch_add(1, Ordering::SeqCst);
        let samples: Vec<i16> = (self.from..self.audio.spoken.load(Ordering::SeqCst)).map(NumberedAudio::sample).collect();
        let duration_ms = samples.len() as u64 * 1000 / u64::from(SAMPLE_RATE_HZ);
        Ok(Recording { wav: wav::encode_pcm16(&samples, SAMPLE_RATE_HZ), duration_ms, sample_rate_hz: SAMPLE_RATE_HZ })
    }
}

impl Drop for NumberedCapture {
    fn drop(&mut self) {
        if !self.stopped {
            self.audio.lost.fetch_add(1, Ordering::SeqCst);
        }
    }
}

/// A capture's `on_ready` (`AudioSource::start`).
type OnReady = Box<dyn FnOnce() + Send>;

/// The `on_ready` of the latest start of a [`FakeAudio::ready_by_hand`] device, delivered when the
/// test says — from whichever thread it calls [`HeldReady::fire`] on, as an audio thread would.
#[derive(Clone, Default)]
pub struct HeldReady(Arc<Mutex<Option<OnReady>>>);

impl HeldReady {
    fn hold(&self, ready: OnReady) {
        *self.0.lock() = Some(ready);
    }

    /// The device delivers its first samples now; `false` when no start is waiting for them.
    pub fn fire(&self) -> bool {
        let ready = self.0.lock().take();
        ready.map(|ready| ready()).is_some()
    }

    /// A start's `on_ready` is waiting to be delivered.
    pub fn is_waiting(&self) -> bool {
        self.0.lock().is_some()
    }
}

struct FakeCapture {
    result: Option<Result<Recording, DictationError>>,
    stops: Arc<AtomicUsize>,
    live: Option<Box<dyn LivePcm>>,
    pcm: Option<Box<dyn PcmStream>>,
    closed: Arc<AtomicBool>,
}

impl Capture for FakeCapture {
    fn stop(mut self: Box<Self>) -> Result<Recording, DictationError> {
        self.stops.fetch_add(1, Ordering::SeqCst);
        self.closed.store(true, Ordering::SeqCst);
        self.result.take().unwrap_or_else(|| Err(DictationError::Audio("fake capture stopped twice".into())))
    }

    fn live_pcm(&mut self) -> Option<Box<dyn LivePcm>> {
        self.live.take()
    }

    fn pcm_stream(&mut self) -> Option<Box<dyn PcmStream>> {
        self.pcm.take()
    }
}

/// A fake long take's stream (docs/dictation.md §22): a signal loud except a 300 ms pause before
/// every 30 s mark, generated as it is read — two hours never sit in memory — with samples missing
/// where the fake says; everything is there at once, and the stream ends when the capture stops.
pub struct FakePcmStream {
    total: u64,
    /// The stream's timeline position: samples delivered and gaps reported.
    pos: u64,
    gaps: std::collections::VecDeque<(u64, u64)>,
    closed: Arc<AtomicBool>,
}

impl FakePcmStream {
    /// The fake signal at sample `i`.
    pub fn sample(i: u64) -> f32 {
        let period = 30 * u64::from(PCM_SAMPLE_RATE_HZ);
        let pause = 3 * u64::from(PCM_SAMPLE_RATE_HZ) / 10;
        if i % period >= period - pause {
            0.0
        } else if i.is_multiple_of(2) {
            0.3
        } else {
            -0.3
        }
    }
}

impl PcmStream for FakePcmStream {
    fn read(&mut self, out: &mut [f32]) -> usize {
        let until = self.gaps.front().map_or(self.total, |g| g.0.min(self.total));
        let n = usize::try_from(until.saturating_sub(self.pos)).unwrap_or(usize::MAX).min(out.len());
        for (k, slot) in out[..n].iter_mut().enumerate() {
            *slot = Self::sample(self.pos + k as u64);
        }
        self.pos += n as u64;
        n
    }

    fn gap(&mut self) -> Option<u64> {
        let &(at, len) = self.gaps.front()?;
        if at != self.pos {
            return None;
        }
        self.gaps.pop_front();
        self.pos += len;
        Some(len)
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst) && self.pos >= self.total
    }
}

impl Drop for FakeCapture {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
    }
}

/// The fake capture's live tap: replays the recording as 16 kHz `f32`, [`LIVE_CHUNK_SAMPLES`] per
/// read, then returns `0` until the capture stops (or is dropped), which closes it.
pub struct FakeLivePcm {
    samples: Vec<f32>,
    offset: usize,
    closed: Arc<AtomicBool>,
    overrun: bool,
}

impl FakeLivePcm {
    /// A tap over `samples` that closes when `closed` flips.
    pub fn new(samples: Vec<f32>, closed: Arc<AtomicBool>) -> Self {
        Self { samples, offset: 0, closed, overrun: false }
    }

    /// Report an overrun from the first read on (the decoder "fell behind").
    pub fn with_overrun(self) -> Self {
        Self { overrun: true, ..self }
    }
}

impl LivePcm for FakeLivePcm {
    fn read(&mut self, out: &mut [f32]) -> usize {
        let n = out.len().min(LIVE_CHUNK_SAMPLES).min(self.samples.len() - self.offset);
        out[..n].copy_from_slice(&self.samples[self.offset..self.offset + n]);
        self.offset += n;
        n
    }

    fn overrun(&self) -> bool {
        self.overrun
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

impl AudioSource for FakeAudio {
    fn start(
        &self,
        device_id: Option<&str>,
        on_level: Box<dyn Fn(LevelFrame) + Send>,
        on_ready: Box<dyn FnOnce() + Send>,
        options: CaptureOptions,
    ) -> Result<Box<dyn Capture>, DictationError> {
        self.devices.lock().push(device_id.map(str::to_owned));
        let result = match &self.mode {
            AudioMode::FailStart(m) => return Err(DictationError::Audio(m.clone())),
            AudioMode::FailStop(m) => Err(DictationError::Audio(m.clone())),
            AudioMode::Record(r) => Ok(r.clone()),
        };
        self.starts.fetch_add(1, Ordering::SeqCst);
        self.max_durations.lock().push(options.max_duration);
        self.options.lock().push(options.clone());
        let live = options.live;
        for seq in 0..3 {
            on_level(LevelFrame { rms_dbfs: -20.0 - seq as f32, peak_dbfs: -6.0, clipping: false, sample_rate_hz: SAMPLE_RATE_HZ, channels: 1, seq });
        }
        match &self.held_ready {
            Some(held) => held.hold(on_ready),
            None if !self.never_ready => on_ready(),
            None => {}
        }
        let closed = Arc::new(AtomicBool::new(false));
        let live_tap: Option<Box<dyn LivePcm>> = match (&result, live) {
            (Ok(recording), true) => {
                self.live_requests.fetch_add(1, Ordering::SeqCst);
                let (frames, _) = wav::pcm_data(&recording.wav).unwrap_or_default().as_chunks::<2>();
                let samples = frames.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32_768.0).collect();
                let tap = FakeLivePcm::new(samples, closed.clone());
                Some(Box::new(if self.tap_overrun { tap.with_overrun() } else { tap }))
            }
            _ => None,
        };
        let pcm: Option<Box<dyn PcmStream>> = match (&self.long, options.long) {
            (Some((total, gaps)), true) => {
                Some(Box::new(FakePcmStream { total: *total, pos: 0, gaps: gaps.iter().copied().collect(), closed: closed.clone() }))
            }
            _ => None,
        };
        Ok(Box::new(FakeCapture { result: Some(result), stops: self.stops.clone(), live: live_tap, pcm, closed }))
    }
}

#[derive(Clone)]
enum Reply {
    Ok(String),
    Err(DictationError),
    Slow(String, Duration),
    /// Fails with the error after the delay (tokio time).
    SlowErr(DictationError, Duration),
    /// Never answers (docs/dictation.md §3.14: a service that hangs): the call's future stays
    /// pending until whoever awaits it gives up and drops it. No thread is held.
    Never,
    /// 「第n段」 (padded with `pad` 字) for call `n` (1-based), failing the calls in `fail` (with
    /// `error`, or a plain `Asr` failure), each after `delay` (docs/dictation.md §22: segments in
    /// order).
    Numbered {
        pad: usize,
        fail: Vec<usize>,
        delay: Duration,
        error: Option<DictationError>,
    },
}

/// ASR stand-in.
pub struct FakeTranscriber {
    reply: Reply,
    calls: AtomicUsize,
    languages: Mutex<Vec<Option<String>>>,
    /// Length of every WAV received, in milliseconds at 16 kHz mono (`0` when it did not parse).
    durations: Mutex<Vec<u64>>,
    /// The glossary of every call (docs/dictation.md §16.3).
    glossaries: Mutex<Vec<Vec<String>>>,
    /// The language of every warm-up (docs/dictation.md §10.7).
    connects: AtomicUsize,
    warms: Mutex<Vec<Option<String>>>,
    /// The service's own stream, a realtime model's (docs/dictation.md §11.9).
    stream: Option<Arc<FakeStreaming>>,
    /// The glossary of every [`Transcriber::streaming`] call.
    stream_glossaries: Mutex<Vec<Vec<String>>>,
    /// The model its transcripts report ([`FakeTranscriber::with_model`]); `None` by default.
    model: Option<String>,
    /// Calls past this many fail as a used-up quota ([`FakeTranscriber::quota_after`]).
    quota_after: Option<usize>,
    /// What every call was for and where its take came from (docs/dictation.md §27).
    usage_calls: Mutex<Vec<crate::usage::AsrCall>>,
    /// A used-up quota says when it is back ([`FakeTranscriber::quota_until`]).
    quota_retry_at: Option<u64>,
    /// What its transcripts say about the backend that made them ([`FakeTranscriber::with_note`]).
    note: Option<AsrNote>,
    /// Its requests carry a non-empty glossary, as an OpenAI-compatible service's `prompt` does
    /// (docs/dictation.md §30.6); off for [`FakeTranscriber::ignoring_glossary`].
    takes_glossary: bool,
}

impl FakeTranscriber {
    /// Always returns `text`.
    pub fn ok(text: &str) -> Self {
        Self::with_reply(Reply::Ok(text.to_owned()))
    }

    /// Always fails with `Asr(message)`.
    pub fn err(message: &str) -> Self {
        Self::with_reply(Reply::Err(DictationError::Asr(message.to_owned())))
    }

    /// Returns `text` after `delay` (tokio time, so tests can pause it).
    pub fn slow(text: &str, delay: Duration) -> Self {
        Self::with_reply(Reply::Slow(text.to_owned(), delay))
    }

    /// Always fails with `error` (docs/dictation.md §3.14: any kind of failure).
    pub fn failing(error: DictationError) -> Self {
        Self::with_reply(Reply::Err(error))
    }

    /// Fails with `error` after `delay` (tokio time).
    pub fn slow_failing(error: DictationError, delay: Duration) -> Self {
        Self::with_reply(Reply::SlowErr(error, delay))
    }

    /// Never answers: a service that hangs (docs/dictation.md §3.14). Await it only under a
    /// deadline: the call stays pending until it is dropped.
    pub fn never() -> Self {
        Self::with_reply(Reply::Never)
    }

    /// Always fails as a model whose quota is used up (docs/dictation.md §3.5).
    pub fn quota() -> Self {
        Self::with_reply(Reply::Err(DictationError::QuotaExhausted {
            service: crate::providers::ServiceKind::Asr,
            detail: FAKE_QUOTA_DETAIL.into(),
            retry_at_ms: None,
        }))
    }

    /// Always fails as the built-in service's used-up day, back at `retry_at_ms` (docs/dictation.md
    /// §27).
    pub fn quota_until(retry_at_ms: u64) -> Self {
        Self {
            quota_retry_at: Some(retry_at_ms),
            ..Self::with_reply(Reply::Err(DictationError::QuotaExhausted {
                service: crate::providers::ServiceKind::Asr,
                detail: FAKE_QUOTA_DETAIL.into(),
                retry_at_ms: Some(retry_at_ms),
            }))
        }
    }

    /// Its transcripts report `model` as the model that recognised them (docs/dictation.md §3.5).
    pub fn with_model(self, model: &str) -> Self {
        Self { model: Some(model.to_owned()), ..self }
    }

    /// Answers its first `calls` calls as configured; every later one fails as a model whose quota
    /// ran out meanwhile (docs/dictation.md §3.5).
    pub fn quota_after(self, calls: usize) -> Self {
        Self { quota_after: Some(calls), ..self }
    }

    /// Answers call `n` with 「第n段」 plus `pad` times 「字」 and a full stop, failing the calls
    /// numbered in `fail` (1-based), each after `delay` (tokio time).
    pub fn numbered(pad: usize, fail: &[usize], delay: Duration) -> Self {
        Self::with_reply(Reply::Numbered { pad, fail: fail.to_vec(), delay, error: None })
    }

    /// [`FakeTranscriber::numbered`] whose failing calls fail with `error`.
    pub fn numbered_failing(pad: usize, fail: &[usize], error: DictationError) -> Self {
        Self::with_reply(Reply::Numbered { pad, fail: fail.to_vec(), delay: Duration::ZERO, error: Some(error) })
    }

    fn with_reply(reply: Reply) -> Self {
        Self {
            reply,
            calls: AtomicUsize::new(0),
            languages: Mutex::new(Vec::new()),
            durations: Mutex::new(Vec::new()),
            glossaries: Mutex::new(Vec::new()),
            connects: AtomicUsize::new(0),
            warms: Mutex::new(Vec::new()),
            stream: None,
            stream_glossaries: Mutex::new(Vec::new()),
            model: None,
            quota_after: None,
            usage_calls: Mutex::new(Vec::new()),
            quota_retry_at: None,
            note: None,
            takes_glossary: true,
        }
    }

    /// Its transcripts report `note` (docs/dictation.md §29: the local engine fell back to the CPU).
    pub fn with_note(self, note: AsrNote) -> Self {
        Self { note: Some(note), ..self }
    }

    /// Its requests never carry the glossary, as an on-device model's or a service's that takes
    /// none (docs/dictation.md §30.6).
    pub fn ignoring_glossary(self) -> Self {
        Self { takes_glossary: false, ..self }
    }

    /// What every call was for and where its take came from, in order (docs/dictation.md §27);
    /// a plain `transcribe` counts as [`crate::usage::AsrCall::default`].
    pub fn usage_calls(&self) -> Vec<crate::usage::AsrCall> {
        self.usage_calls.lock().clone()
    }

    /// The same service also streams: a realtime model, whose sessions `stream` scripts.
    pub fn with_stream(self, stream: Arc<FakeStreaming>) -> Self {
        Self { stream: Some(stream), ..self }
    }

    /// The glossary every [`Transcriber::streaming`] call carried, in order.
    pub fn stream_glossaries(&self) -> Vec<Vec<String>> {
        self.stream_glossaries.lock().clone()
    }

    /// Calls so far.
    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    /// Language hints received, in order.
    pub fn languages(&self) -> Vec<Option<String>> {
        self.languages.lock().clone()
    }

    /// Length in milliseconds (16 kHz mono PCM 16-bit) of every WAV received, in order.
    pub fn durations_ms(&self) -> Vec<u64> {
        self.durations.lock().clone()
    }

    /// The glossary every call carried, in order.
    pub fn glossaries(&self) -> Vec<Vec<String>> {
        self.glossaries.lock().clone()
    }

    /// How often its connection was opened ahead of a request.
    pub fn connects(&self) -> usize {
        self.connects.load(Ordering::SeqCst)
    }

    /// The language hint of every warm-up, in order.
    pub fn warms(&self) -> Vec<Option<String>> {
        self.warms.lock().clone()
    }
}

#[async_trait]
impl Transcriber for FakeTranscriber {
    async fn transcribe(&self, wav: &[u8], language: Option<&str>, glossary: &[String]) -> Result<Transcript, DictationError> {
        self.transcribe_as(wav, language, glossary, &crate::usage::AsrCall::default()).await
    }

    async fn transcribe_as(&self, wav: &[u8], language: Option<&str>, glossary: &[String], call: &crate::usage::AsrCall) -> Result<Transcript, DictationError> {
        self.usage_calls.lock().push(call.clone());
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.languages.lock().push(language.map(str::to_owned));
        self.glossaries.lock().push(glossary.to_vec());
        self.durations.lock().push(wav::pcm_data(wav).map_or(0, |pcm| pcm.len() as u64 / 2 * 1000 / u64::from(SAMPLE_RATE_HZ)));
        if wav::pcm_data(wav).is_none() {
            return Err(DictationError::Asr("not a wav file".into()));
        }
        if self.quota_after.is_some_and(|n| self.calls.load(Ordering::SeqCst) > n) {
            return Err(DictationError::QuotaExhausted {
                service: crate::providers::ServiceKind::Asr,
                detail: FAKE_QUOTA_DETAIL.into(),
                retry_at_ms: self.quota_retry_at,
            });
        }
        match &self.reply {
            Reply::Ok(text) => Ok(Transcript {
                text: text.clone(),
                latency_ms: FAKE_LATENCY_MS,
                model: self.model.clone(),
                backend_note: self.note,
                provider: None,
                fallback: None,
                glossary_sent: self.takes_glossary && !glossary.is_empty(),
            }),
            Reply::Err(e) => Err(e.clone()),
            Reply::Slow(text, delay) => {
                tokio::time::sleep(*delay).await;
                Ok(Transcript {
                    text: text.clone(),
                    latency_ms: FAKE_LATENCY_MS,
                    model: self.model.clone(),
                    backend_note: self.note,
                    provider: None,
                    fallback: None,
                    glossary_sent: self.takes_glossary && !glossary.is_empty(),
                })
            }
            Reply::SlowErr(e, delay) => {
                tokio::time::sleep(*delay).await;
                Err(e.clone())
            }
            Reply::Never => std::future::pending().await,
            Reply::Numbered { pad, fail, delay, error } => {
                let n = self.calls.load(Ordering::SeqCst);
                if !delay.is_zero() {
                    tokio::time::sleep(*delay).await;
                }
                if fail.contains(&n) {
                    return Err(error.clone().unwrap_or_else(|| DictationError::Asr(format!("fake failure of call {n}"))));
                }
                Ok(Transcript {
                    text: format!("第{n}段{}。", "字".repeat(*pad)),
                    latency_ms: FAKE_LATENCY_MS,
                    model: self.model.clone(),
                    backend_note: self.note,
                    provider: None,
                    fallback: None,
                    glossary_sent: self.takes_glossary && !glossary.is_empty(),
                })
            }
        }
    }

    fn warm(&self, language: Option<&str>) {
        self.warms.lock().push(language.map(str::to_owned));
    }

    async fn connect(&self) {
        self.connects.fetch_add(1, Ordering::SeqCst);
    }

    fn streaming(&self, glossary: &[String]) -> Option<Arc<dyn StreamingTranscriber>> {
        let stream = self.stream.clone()?;
        self.stream_glossaries.lock().push(glossary.to_vec());
        Some(stream)
    }
}

/// Refiner stand-in: records what it was asked to refine (or to edit, docs/dictation.md §19) and
/// with which hints (glossary, language, style, context); both answer with the configured reply.
pub struct FakeRefiner {
    reply: Reply,
    calls: AtomicUsize,
    inputs: Mutex<Vec<(String, RefineHints)>>,
    edits: Mutex<Vec<(String, String, RefineHints)>>,
    asks: Mutex<Vec<(String, Option<String>, RefineHints)>>,
    translations: Mutex<Vec<(String, TranslateInto, RefineHints)>>,
    /// The language its translations say they are in ([`FakeRefiner::naming`]).
    names_language: Option<String>,
    /// An answer about a selection replaces it ([`FakeRefiner::replacing`]).
    replaces: bool,
    /// Its answers to questions stop at the output limit ([`FakeRefiner::cutting_answers`]).
    cut_answers: bool,
    /// The model its answers report ([`FAKE_REFINE_MODEL`] unless [`FakeRefiner::with_model`]).
    model: String,
    /// Holds every call until released ([`FakeRefiner::held`]).
    gate: Option<AsyncGate>,
}

/// A gate a fake's asynchronous calls wait at until a permit is released, for at most
/// [`HOLD_LIMIT`]. Under a paused clock the limit passes as soon as the runtime idles: use it with
/// real time.
struct AsyncGate {
    permits: tokio::sync::Semaphore,
    waiting: AtomicUsize,
}

impl AsyncGate {
    fn new() -> Self {
        Self { permits: tokio::sync::Semaphore::new(0), waiting: AtomicUsize::new(0) }
    }

    async fn pass(&self) {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let permit = tokio::time::timeout(HOLD_LIMIT, self.permits.acquire()).await;
        self.waiting.fetch_sub(1, Ordering::SeqCst);
        match permit {
            Ok(Ok(permit)) => permit.forget(),
            _ => panic!("a held fake call was not released within {HOLD_LIMIT:?}"),
        }
    }
}

/// Model name the fake refiner reports.
pub const FAKE_REFINE_MODEL: &str = "fake/refiner";

/// The explanation a fake's used-up quota carries (docs/dictation.md §3.5).
pub const FAKE_QUOTA_DETAIL: &str = "fake: the model's quota is used up";

/// The explanation a fake's rate limit carries (docs/dictation.md §3.6).
pub const FAKE_RATE_LIMIT_DETAIL: &str = "fake: too many requests";

/// The explanation a fake's overloaded service carries (docs/dictation.md §3.6).
pub const FAKE_OVERLOADED_DETAIL: &str = "fake: more demand than the model can serve";

/// The explanation a fake's cut-off answer carries (docs/dictation.md §3.12).
pub const FAKE_TRUNCATED_DETAIL: &str = "fake: the answer stopped at the output limit";

impl FakeRefiner {
    fn with_reply(reply: Reply) -> Self {
        Self {
            reply,
            calls: AtomicUsize::new(0),
            inputs: Mutex::new(Vec::new()),
            edits: Mutex::new(Vec::new()),
            asks: Mutex::new(Vec::new()),
            translations: Mutex::new(Vec::new()),
            names_language: None,
            replaces: false,
            cut_answers: false,
            model: FAKE_REFINE_MODEL.to_owned(),
            gate: None,
        }
    }

    /// Returns `text`, each call once a permit is [`FakeRefiner::release`]d: a test can hold
    /// several calls at once and see that they overlap ([`FakeRefiner::waiting`]).
    pub fn held(text: &str) -> Self {
        Self { gate: Some(AsyncGate::new()), ..Self::ok(text) }
    }

    /// Let `n` held calls through (those waiting first, then the next ones).
    pub fn release(&self, n: usize) {
        if let Some(gate) = &self.gate {
            gate.permits.add_permits(n);
        }
    }

    /// Calls waiting at the gate now.
    pub fn waiting(&self) -> usize {
        self.gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// Always fails as a model whose quota is used up (docs/dictation.md §3.5).
    pub fn quota() -> Self {
        Self::with_reply(Reply::Err(DictationError::QuotaExhausted {
            service: crate::providers::ServiceKind::Llm,
            detail: FAKE_QUOTA_DETAIL.into(),
            retry_at_ms: None,
        }))
    }

    /// Always fails as a service that has too many requests for now (docs/dictation.md §3.6).
    pub fn rate_limited() -> Self {
        Self::with_reply(Reply::Err(DictationError::RateLimited {
            service: crate::providers::ServiceKind::Llm,
            detail: FAKE_RATE_LIMIT_DETAIL.into(),
            retry_after_ms: None,
        }))
    }

    /// Always fails as a service with more requests than it can serve (HTTP 503, docs/dictation.md
    /// §3.6).
    pub fn overloaded() -> Self {
        Self::with_reply(Reply::Err(DictationError::Overloaded {
            service: crate::providers::ServiceKind::Llm,
            detail: FAKE_OVERLOADED_DETAIL.into(),
            retry_after_ms: None,
        }))
    }

    /// Always answers past the model's output limit (docs/dictation.md §3.12).
    pub fn truncated() -> Self {
        Self::with_reply(Reply::Err(DictationError::RefineTruncated { detail: FAKE_TRUNCATED_DETAIL.into() }))
    }

    /// Its answers report `model` as the model that wrote them.
    pub fn with_model(self, model: &str) -> Self {
        Self { model: model.to_owned(), ..self }
    }

    /// Always returns `text`.
    pub fn ok(text: &str) -> Self {
        Self::with_reply(Reply::Ok(text.to_owned()))
    }

    /// Always fails with `Refine(message)`.
    pub fn err(message: &str) -> Self {
        Self::with_reply(Reply::Err(DictationError::Refine(message.to_owned())))
    }

    /// Always fails with `error` (docs/dictation.md §3.14: any kind of failure).
    pub fn failing(error: DictationError) -> Self {
        Self::with_reply(Reply::Err(error))
    }

    /// Never answers: a service that hangs (docs/dictation.md §3.14). Await it only under a
    /// deadline.
    pub fn never() -> Self {
        Self::with_reply(Reply::Never)
    }

    /// Returns `text` after `delay`.
    pub fn slow(text: &str, delay: Duration) -> Self {
        Self::with_reply(Reply::Slow(text.to_owned(), delay))
    }

    /// Calls so far.
    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    /// Every `(text, glossary)` it was given, in order.
    pub fn inputs(&self) -> Vec<(String, Vec<String>)> {
        self.inputs.lock().iter().map(|(text, hints)| (text.clone(), hints.glossary.clone())).collect()
    }

    /// Every hints struct it was given, in order (docs/dictation.md §18.5).
    pub fn hints(&self) -> Vec<RefineHints> {
        self.inputs.lock().iter().map(|(_, hints)| hints.clone()).collect()
    }

    /// Every `(selection, instruction, glossary)` an edit gave it, in order.
    pub fn edits(&self) -> Vec<(String, String, Vec<String>)> {
        self.edits.lock().iter().map(|(selection, instruction, hints)| (selection.clone(), instruction.clone(), hints.glossary.clone())).collect()
    }

    /// Its answers to questions about a selection replace it (docs/dictation.md §39.3); they are
    /// shown otherwise.
    pub fn replacing(self) -> Self {
        Self { replaces: true, ..self }
    }

    /// Its answers to questions and its translations stop at the output limit (docs/dictation.md
    /// §39.3, §39.11).
    pub fn cutting_answers(self) -> Self {
        Self { cut_answers: true, ..self }
    }

    /// It says its translations are in `language` (docs/dictation.md §39.11).
    pub fn naming(self, language: &str) -> Self {
        Self { names_language: Some(language.to_owned()), ..self }
    }

    /// Every `(text, language, hints)` it was given to translate, in order.
    pub fn translations(&self) -> Vec<(String, TranslateInto, RefineHints)> {
        self.translations.lock().clone()
    }

    /// Every `(question, selection, hints)` it was asked, in order.
    pub fn asks(&self) -> Vec<(String, Option<String>, RefineHints)> {
        self.asks.lock().clone()
    }

    /// Every hints struct an edit was given, in order (docs/dictation.md §19).
    pub fn edit_hints(&self) -> Vec<RefineHints> {
        self.edits.lock().iter().map(|(_, _, hints)| hints.clone()).collect()
    }

    async fn answer(&self) -> Result<Refined, DictationError> {
        match &self.reply {
            Reply::Ok(text) => Ok(Refined { text: text.clone(), latency_ms: FAKE_LATENCY_MS, model: self.model.clone(), provider: None, fallback: None }),
            Reply::Err(e) => Err(e.clone()),
            Reply::Slow(text, delay) => {
                tokio::time::sleep(*delay).await;
                Ok(Refined { text: text.clone(), latency_ms: FAKE_LATENCY_MS, model: self.model.clone(), provider: None, fallback: None })
            }
            Reply::SlowErr(e, delay) => {
                tokio::time::sleep(*delay).await;
                Err(e.clone())
            }
            Reply::Never => std::future::pending().await,
            Reply::Numbered { .. } => {
                let n = self.calls.load(Ordering::SeqCst);
                Ok(Refined { text: format!("润色第{n}次。"), latency_ms: FAKE_LATENCY_MS, model: self.model.clone(), provider: None, fallback: None })
            }
        }
    }
}

#[async_trait]
impl Refiner for FakeRefiner {
    async fn refine(&self, text: &str, hints: &RefineHints) -> Result<Refined, DictationError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.inputs.lock().push((text.to_owned(), hints.clone()));
        if let Some(gate) = &self.gate {
            gate.pass().await;
        }
        self.answer().await
    }

    async fn edit(&self, selection: &str, instruction: &str, hints: &RefineHints) -> Result<Refined, DictationError> {
        self.edits.lock().push((selection.to_owned(), instruction.to_owned(), hints.clone()));
        if let Some(gate) = &self.gate {
            gate.pass().await;
        }
        self.answer().await
    }

    async fn ask(&self, question: &str, selection: Option<&str>, hints: &RefineHints) -> Result<Asked, DictationError> {
        self.asks.lock().push((question.to_owned(), selection.map(str::to_owned), hints.clone()));
        if let Some(gate) = &self.gate {
            gate.pass().await;
        }
        let answer = self.answer().await?;
        let route = if self.replaces && selection.is_some() { AskRoute::Replace } else { AskRoute::Answer };
        Ok(Asked { route, truncated: self.cut_answers, answer })
    }

    async fn translate(&self, text: &str, into: &TranslateInto, hints: &RefineHints) -> Result<Translated, DictationError> {
        self.translations.lock().push((text.to_owned(), into.clone(), hints.clone()));
        if let Some(gate) = &self.gate {
            gate.pass().await;
        }
        let answer = self.answer().await?;
        Ok(Translated { language: self.names_language.clone(), truncated: self.cut_answers, answer })
    }
}

/// What a [`FakeProbe`] answers.
#[derive(Clone, Debug)]
enum ProbeReply {
    App(ForegroundApp),
    Nothing,
    Err(String),
    Panic,
    /// Block until [`FakeProbe::release`], then answer nothing (a hung window system).
    Hang,
    /// Block until [`FakeProbe::release`], then answer the application (a slow window system).
    HeldApp(ForegroundApp),
}

/// Foreground-probe stand-in (docs/dictation.md §18.2): answers with a fixed app (changeable
/// between takes), nothing, an error, a panic, or hangs until released; counts calls.
pub struct FakeProbe {
    reply: Mutex<ProbeReply>,
    calls: AtomicUsize,
    gate: Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
}

impl FakeProbe {
    fn with(reply: ProbeReply) -> Self {
        Self { reply: Mutex::new(reply), calls: AtomicUsize::new(0), gate: Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new())) }
    }

    /// Always `app_id` / `name` with `title`.
    pub fn app(app_id: &str, name: &str, title: Option<&str>) -> Self {
        Self::with(ProbeReply::App(ForegroundApp { app_id: app_id.to_owned(), name: name.to_owned(), title: title.map(str::to_owned), window: None }))
    }

    /// No nameable application (pure Wayland, the desktop, Voltip itself).
    pub fn nothing() -> Self {
        Self::with(ProbeReply::Nothing)
    }

    /// The window system refused (`Err(message)`).
    pub fn failing(message: &str) -> Self {
        Self::with(ProbeReply::Err(message.to_owned()))
    }

    /// The probe panics.
    pub fn panicking() -> Self {
        Self::with(ProbeReply::Panic)
    }

    /// Every call blocks until [`FakeProbe::release`], then answers nothing.
    pub fn hanging() -> Self {
        Self::with(ProbeReply::Hang)
    }

    /// Every call blocks until [`FakeProbe::release`], then answers `app_id` / `name` (its
    /// deadline is the fakes' long one, so only the release ends the wait).
    pub fn app_when_released(app_id: &str, name: &str) -> Self {
        Self::with(ProbeReply::HeldApp(ForegroundApp { app_id: app_id.to_owned(), name: name.to_owned(), title: None, window: None }))
    }

    /// Answer `app_id` / `name` / `title` from the next call on.
    pub fn set_app(&self, app_id: &str, name: &str, title: Option<&str>) {
        *self.reply.lock() = ProbeReply::App(ForegroundApp { app_id: app_id.to_owned(), name: name.to_owned(), title: title.map(str::to_owned), window: None });
    }

    /// The answered application's window from the next call on (nothing when no app is answered).
    pub fn set_window(&self, window: Option<u64>) {
        if let ProbeReply::App(app) = &mut *self.reply.lock() {
            app.window = window;
        }
    }

    /// Answer nothing from the next call on.
    pub fn set_nothing(&self) {
        *self.reply.lock() = ProbeReply::Nothing;
    }

    /// Hang from the next call on, until [`FakeProbe::release`].
    pub fn set_hanging(&self) {
        *self.reply.lock() = ProbeReply::Hang;
    }

    /// Let hanging calls (current and future) return.
    pub fn release(&self) {
        let (open, cv) = &*self.gate;
        *open.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = true;
        cv.notify_all();
    }

    /// Calls so far.
    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    /// Block until [`FakeProbe::release`] (at most `HOLD_LIMIT`).
    fn wait_for_release(&self) {
        let (open, cv) = &*self.gate;
        let released = open.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        drop(wait_released(released, cv, HOLD_LIMIT, |released| !*released));
    }
}

/// A whole PNG of one pixel, `rgba`: what the icon tests keep and compare.
pub fn png_icon(rgba: [u8; 4]) -> AppIcon {
    fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend((data.len() as u32).to_be_bytes());
        let checked: Vec<u8> = kind.iter().chain(data).copied().collect();
        out.extend(&checked);
        let crc = !checked
            .iter()
            .fold(u32::MAX, |crc, byte| (0..8).fold(crc ^ u32::from(*byte), |crc, _| if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 }));
        out.extend(crc.to_be_bytes());
    }
    // One row: no filter, then the pixel; zlib around it, stored as it is.
    let row: Vec<u8> = std::iter::once(0).chain(rgba).collect();
    let (a, b) = row.iter().fold((1_u32, 0_u32), |(a, b), byte| ((a + u32::from(*byte)) % 65_521, (b + a + u32::from(*byte)) % 65_521));
    let mut zlib = vec![0x78, 0x01, 0x01, 5, 0, 0xfa, 0xff];
    zlib.extend(&row);
    zlib.extend(((b << 16) | a).to_be_bytes());
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut bytes, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    chunk(&mut bytes, b"IDAT", &zlib);
    chunk(&mut bytes, b"IEND", &[]);
    AppIcon { format: IconFormat::Png, bytes }
}

/// The system's icons, played (docs/dictation.md §18.12): answers with the icons it was given and
/// records every question with its window; held ([`FakeIcons::hold`]), every call blocks until it is
/// released, as a window system that hangs does.
#[derive(Default)]
pub struct FakeIcons {
    icons: Mutex<std::collections::HashMap<String, Result<AppIcon, String>>>,
    /// Icons only an application in front has: asked for by its id alone, it has none.
    in_front_only: AtomicBool,
    asked: Mutex<Vec<(String, Option<u64>)>>,
    answered: AtomicUsize,
    held: std::sync::Mutex<bool>,
    released: std::sync::Condvar,
}

impl FakeIcons {
    /// A system that knows no icon yet.
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// `app_id` has this icon from now on.
    pub fn set(&self, app_id: &str, icon: AppIcon) {
        self.icons.lock().insert(app_id.to_owned(), Ok(icon));
    }

    /// Asking for `app_id` fails with `error` from now on.
    pub fn fail(&self, app_id: &str, error: &str) {
        self.icons.lock().insert(app_id.to_owned(), Err(error.to_owned()));
    }

    /// Whether only a question with a window finds an icon.
    pub fn set_in_front_only(&self, only: bool) {
        self.in_front_only.store(only, Ordering::SeqCst);
    }

    /// Every call blocks from now on, until [`FakeIcons::release`].
    pub fn hold(&self) {
        *self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = true;
    }

    /// Let the held calls answer, and the later ones without waiting.
    pub fn release(&self) {
        *self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = false;
        self.released.notify_all();
    }

    /// Every question so far: the application and the window it came with.
    pub fn asked(&self) -> Vec<(String, Option<u64>)> {
        self.asked.lock().clone()
    }

    /// How many questions got their answer.
    pub fn answered(&self) -> usize {
        self.answered.load(Ordering::SeqCst)
    }
}

impl AppIconSource for FakeIcons {
    fn icon(&self, app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
        self.asked.lock().push((app_id.to_owned(), window));
        let held = self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        drop(wait_released(held, &self.released, HOLD_LIMIT, |held| *held));
        self.answered.fetch_add(1, Ordering::SeqCst);
        if window.is_none() && self.in_front_only.load(Ordering::SeqCst) {
            return Ok(None);
        }
        self.icons.lock().get(app_id).cloned().transpose()
    }
}

/// How long the core waits for a [`FakeProbe`] that answers: long, so a busy test machine cannot
/// turn its prompt answer into "no answer" (a hanging one is waited for [`PROBE_DEADLINE`], as a
/// real probe is).
pub const FAKE_PROBE_DEADLINE: Duration = Duration::from_secs(10);

impl ForegroundProbe for FakeProbe {
    fn deadline(&self) -> Duration {
        if matches!(*self.reply.lock(), ProbeReply::Hang) { PROBE_DEADLINE } else { FAKE_PROBE_DEADLINE }
    }

    fn foreground(&self) -> Result<Option<ForegroundApp>, String> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let reply = self.reply.lock().clone();
        match reply {
            ProbeReply::App(app) => Ok(Some(app)),
            ProbeReply::Nothing => Ok(None),
            ProbeReply::Err(e) => Err(e),
            ProbeReply::Panic => panic!("fake probe panicked"),
            ProbeReply::Hang => {
                self.wait_for_release();
                Ok(None)
            }
            ProbeReply::HeldApp(app) => {
                self.wait_for_release();
                Ok(Some(app))
            }
        }
    }
}

#[derive(Clone)]
enum InjectReply {
    Paste,
    Clipboard(Option<InjectNote>),
    Err(String),
}

/// A blocking gate of the fake injector: a call waits until a permit is released, for at most
/// `limit` ([`HOLD_LIMIT`]).
struct Gate {
    permits: std::sync::Mutex<usize>,
    cv: std::sync::Condvar,
    waiting: AtomicUsize,
    limit: Duration,
}

impl Default for Gate {
    fn default() -> Self {
        Self { permits: std::sync::Mutex::new(0), cv: std::sync::Condvar::new(), waiting: AtomicUsize::new(0), limit: HOLD_LIMIT }
    }
}

impl Gate {
    /// Block until a permit is there, then take it.
    fn pass(&self) {
        let permits = self.permits.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let mut permits = wait_released(permits, &self.cv, self.limit, |permits| *permits == 0);
        *permits -= 1;
        self.waiting.fetch_sub(1, Ordering::SeqCst);
    }

    fn release(&self, n: usize) {
        *self.permits.lock().unwrap_or_else(std::sync::PoisonError::into_inner) += n;
        self.cv.notify_all();
    }
}

/// One step of a [`FakeInjector`] insert session (docs/dictation.md §14.3), in order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InsertEvent {
    /// A session began.
    Begin,
    /// A piece was delivered: its text.
    Piece(String),
    /// `may_deliver` called a piece off: its text.
    CalledOff(String),
    /// The session finished.
    Finish,
    /// The session was aborted.
    Abort,
    /// The session was dropped without finishing or aborting.
    Dropped,
}

/// A yes / no about an application id (a host's table of terminals).
type AppIdTest = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// Injector stand-in: records every text it was given. Optionally gated ([`FakeInjector::gated`]):
/// every call then blocks until a permit is [`FakeInjector::release`]d, so a test can observe what
/// the core does while an injection is in flight. In an insert session the gate holds a piece
/// before it asks `may_deliver`; [`FakeInjector::delivery_gated`] holds it after, while it is
/// being delivered. For voice edit (docs/dictation.md §19) it also
/// plays the foreground application's selection ([`FakeInjector::with_selection`]; nothing is
/// selected by default), records every copy with its held modifiers, can gate the copies
/// ([`FakeInjector::copy_gated`]) and report [`SelectionTiming::AfterKeyUp`].
pub struct FakeInjector {
    reply: InjectReply,
    /// Replies for the first calls, in order; `reply` after they run out.
    first: Mutex<std::collections::VecDeque<InjectReply>>,
    injected: Mutex<Vec<String>>,
    gate: Option<Arc<Gate>>,
    selection: Mutex<Result<Option<String>, DictationError>>,
    timing: SelectionTiming,
    copies: Mutex<Vec<Vec<Modifier>>>,
    copy_gate: Option<Arc<Gate>>,
    /// Texts put on the clipboard alone (`Injector::copy`).
    clipboard: Mutex<Vec<String>>,
    /// Which application ids are terminals (docs/dictation.md §19.2).
    terminals: AppIdTest,
    /// Which are terminals for 从选中文字学习 (§35), when it differs from `terminals` (macOS).
    program_output: Option<AppIdTest>,
    /// Holds a session's piece once `may_deliver` agreed.
    delivery_gate: Option<Arc<Gate>>,
    /// Every insert session step.
    events: Mutex<Vec<InsertEvent>>,
    /// The insert check's reader (docs/dictation.md §28), when the test plugs one in.
    focus: Option<Arc<FakeFocusReader>>,
}

impl FakeInjector {
    /// Reports a successful paste.
    pub fn paste() -> Self {
        Self::with_reply(InjectReply::Paste)
    }

    /// Reports the text left in the clipboard (`note` = why the paste did not happen, or `None`
    /// for clipboard-only mode).
    pub fn clipboard(note: Option<&str>) -> Self {
        Self::with_reply(InjectReply::Clipboard(note.map(InjectNote::other)))
    }

    /// Reports the text left in the clipboard for `note` (a coded fallback, docs/dictation.md §4.2).
    pub fn clipboard_with(note: InjectNote) -> Self {
        Self::with_reply(InjectReply::Clipboard(Some(note)))
    }

    /// Fails with `Inject(message)`.
    pub fn err(message: &str) -> Self {
        Self::with_reply(InjectReply::Err(message.to_owned()))
    }

    fn with_reply(reply: InjectReply) -> Self {
        Self {
            reply,
            first: Mutex::new(Default::default()),
            injected: Mutex::new(Vec::new()),
            gate: None,
            selection: Mutex::new(Ok(None)),
            timing: SelectionTiming::AtPress,
            copies: Mutex::new(Vec::new()),
            copy_gate: None,
            clipboard: Mutex::new(Vec::new()),
            terminals: Arc::new(|_: &str| false),
            program_output: None,
            delivery_gate: None,
            events: Mutex::new(Vec::new()),
            focus: None,
        }
    }

    /// The insert check reads the focused control through `reader` (docs/dictation.md §28).
    pub fn with_focus_reader(self, reader: Arc<FakeFocusReader>) -> Self {
        Self { focus: Some(reader), ..self }
    }

    /// The foreground application has `text` selected: every copy answers it.
    pub fn with_selection(self, text: &str) -> Self {
        Self { selection: Mutex::new(Ok(Some(text.to_owned()))), ..self }
    }

    /// The user selects `text` now.
    pub fn select(&self, text: &str) {
        *self.selection.lock() = Ok(Some(text.to_owned()));
    }

    /// Every copy fails with `error` (no copy tool, clipboard unusable).
    pub fn with_selection_error(self, error: DictationError) -> Self {
        Self { selection: Mutex::new(Err(error)), ..self }
    }

    /// The applications `terminals` says yes to are terminals (a host's table, docs/dictation.md
    /// §19.2); by default nothing is.
    pub fn with_terminals(self, terminals: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self { terminals: Arc::new(terminals), ..self }
    }

    /// The applications `terminals` says yes to hold program output for 从选中文字学习
    /// (docs/dictation.md §35) although the voice edit's table has none of them (macOS's).
    pub fn with_program_output(self, terminals: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self { program_output: Some(Arc::new(terminals)), ..self }
    }

    /// Report [`SelectionTiming::AfterKeyUp`] (an X11 session).
    pub fn after_key_up(self) -> Self {
        Self { timing: SelectionTiming::AfterKeyUp, ..self }
    }

    /// Every copy blocks until [`FakeInjector::release_copies`] grants it a permit.
    pub fn copy_gated(self) -> Self {
        Self { copy_gate: Some(Arc::new(Gate::default())), ..self }
    }

    /// Let `n` gated copies through.
    pub fn release_copies(&self, n: usize) {
        if let Some(gate) = &self.copy_gate {
            gate.release(n);
        }
    }

    /// Gated copies blocked right now.
    pub fn copies_waiting(&self) -> usize {
        self.copy_gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// The held modifiers of every copy, in order (one entry per copy).
    pub fn copies(&self) -> Vec<Vec<Modifier>> {
        self.copies.lock().clone()
    }

    /// The first call is answered with the clipboard fallback (`note`), later ones as configured.
    pub fn clipboard_once(self, note: Option<&str>) -> Self {
        self.first.lock().push_back(InjectReply::Clipboard(note.map(InjectNote::other)));
        self
    }

    /// The next call is pasted, later ones are answered as configured.
    pub fn paste_once(self) -> Self {
        self.first.lock().push_back(InjectReply::Paste);
        self
    }

    /// The first call fails with `Inject(message)`, later ones are answered as configured.
    pub fn err_once(self, message: &str) -> Self {
        self.first.lock().push_back(InjectReply::Err(message.to_owned()));
        self
    }

    /// Every `inject` and `copy` blocks until [`FakeInjector::release`] grants it a permit.
    pub fn gated(self) -> Self {
        Self { gate: Some(Arc::new(Gate::default())), ..self }
    }

    /// Let `n` gated calls through (now or when they arrive).
    pub fn release(&self, n: usize) {
        if let Some(gate) = &self.gate {
            gate.release(n);
        }
    }

    /// Gated calls blocked right now.
    pub fn waiting(&self) -> usize {
        self.gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// Texts handed over, in order (including failed attempts).
    pub fn injected(&self) -> Vec<String> {
        self.injected.lock().clone()
    }

    /// Texts put on the clipboard alone (`Injector::copy`), in order.
    pub fn clipboard_copies(&self) -> Vec<String> {
        self.clipboard.lock().clone()
    }

    /// Every session piece that `may_deliver` let through blocks, while it is being delivered,
    /// until [`FakeInjector::release_deliveries`] grants it a permit.
    pub fn delivery_gated(self) -> Self {
        Self { delivery_gate: Some(Arc::new(Gate::default())), ..self }
    }

    /// Let `n` held deliveries through.
    pub fn release_deliveries(&self, n: usize) {
        if let Some(gate) = &self.delivery_gate {
            gate.release(n);
        }
    }

    /// Deliveries held right now.
    pub fn deliveries_waiting(&self) -> usize {
        self.delivery_gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// Every insert session step so far, in order.
    pub fn events(&self) -> Vec<InsertEvent> {
        self.events.lock().clone()
    }

    /// Record `text` and answer with the next reply.
    fn deliver(&self, text: &str) -> Result<Injection, DictationError> {
        self.injected.lock().push(text.to_owned());
        let reply = self.first.lock().pop_front().unwrap_or_else(|| self.reply.clone());
        match reply {
            InjectReply::Paste => Ok(Injection { via: Via::Paste, note: None }),
            InjectReply::Clipboard(note) => Ok(Injection { via: Via::Clipboard, note }),
            InjectReply::Err(m) => Err(DictationError::Inject(m)),
        }
    }
}

/// A [`FakeInjector`] insert session: the gate before `may_deliver`, the delivery gate after.
struct FakeInsert {
    fake: Arc<FakeInjector>,
    ended: bool,
}

impl FakeInsert {
    fn end(&mut self, event: InsertEvent) {
        if !std::mem::replace(&mut self.ended, true) {
            self.fake.events.lock().push(event);
        }
    }
}

impl InsertSession for FakeInsert {
    fn piece(&mut self, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<Inserted, DictationError> {
        if self.ended {
            return Ok(Inserted::Cancelled);
        }
        if let Some(gate) = &self.fake.gate {
            gate.pass();
        }
        if !may_deliver() {
            self.fake.events.lock().push(InsertEvent::CalledOff(text.to_owned()));
            return Ok(Inserted::Cancelled);
        }
        if let Some(gate) = &self.fake.delivery_gate {
            gate.pass();
        }
        let out = self.fake.deliver(text);
        self.fake.events.lock().push(InsertEvent::Piece(text.to_owned()));
        out.map(Inserted::Delivered)
    }

    fn finish(&mut self) {
        self.end(InsertEvent::Finish);
    }

    fn abort(&mut self) {
        self.end(InsertEvent::Abort);
    }
}

impl Drop for FakeInsert {
    fn drop(&mut self) {
        self.end(InsertEvent::Dropped);
    }
}

impl Injector for FakeInjector {
    fn inject(&self, text: &str) -> Result<Injection, DictationError> {
        if let Some(gate) = &self.gate {
            gate.pass();
        }
        self.deliver(text)
    }

    fn begin_insert(self: Arc<Self>) -> Box<dyn InsertSession> {
        self.events.lock().push(InsertEvent::Begin);
        Box::new(FakeInsert { fake: self, ended: false })
    }

    fn copy(&self, text: &str) -> Result<(), DictationError> {
        if let Some(gate) = &self.gate {
            gate.pass();
        }
        self.clipboard.lock().push(text.to_owned());
        Ok(())
    }

    fn copy_selection(&self, held: &[Modifier]) -> Result<Option<String>, DictationError> {
        if let Some(gate) = &self.copy_gate {
            gate.pass();
        }
        self.copies.lock().push(held.to_vec());
        self.selection.lock().clone()
    }

    fn selection_timing(&self) -> SelectionTiming {
        self.timing
    }

    fn is_terminal_app(&self, app_id: &str) -> bool {
        (self.terminals)(app_id)
    }

    fn holds_program_output(&self, app_id: &str) -> bool {
        self.program_output.as_ref().map_or_else(|| (self.terminals)(app_id), |f| f(app_id))
    }

    fn focus_reader(&self) -> Option<Arc<dyn FocusReader>> {
        self.focus.clone().map(|reader| reader as Arc<dyn FocusReader>)
    }
}

/// A reading of a field with `text` before its caret and nothing selected (docs/dictation.md §28).
pub fn caret_reading(text: &str) -> FocusText {
    let n = text.chars().count();
    FocusText::read(Some(n), Some(n), Some((n, n)), None, Some(text))
}

/// A reading of a field with `text`, then `selected` selected right before the caret.
pub fn selection_reading(text: &str, selected: &str) -> FocusText {
    let (n, s) = (text.chars().count(), selected.chars().count());
    FocusText::read(Some(n + s), Some(n + s), Some((n, n + s)), Some(selected), Some(&format!("{text}{selected}")))
}

/// What a [`FakeFocusReader`] was asked: for every `watch`, the take's application (its id) and
/// the expected tail; for every `settle`, its window.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FocusCalls {
    /// `watch` calls: the application id, the expected tail.
    pub watched: Vec<(String, String)>,
    /// `settle` calls: the window.
    pub settled: Vec<Duration>,
    /// `context` calls (从选中文字学习, §35): the application id and the hint.
    pub contexts: Vec<(String, Option<String>)>,
    /// Controls kept for 自动跟踪输入框里的修改 (§35.10): `settle_and_keep` calls that kept one.
    pub kept: usize,
    /// Readings of a kept control.
    pub follow_reads: usize,
    /// Kept controls released (their [`FakeFocusFollow`] dropped).
    pub released: usize,
    /// `"watch"`, `"keep"` and `"release"` in the order they happened.
    pub order: Vec<&'static str>,
}

/// The readings a kept control gives while its edits are followed (docs/dictation.md §35.10):
/// each read takes the next one, and the last one repeats once they run out (a field left as it
/// is). A test pushes more at any time; nothing blocks.
#[derive(Clone, Default)]
pub struct FollowFeed(Arc<Mutex<FeedState>>);

#[derive(Default)]
struct FeedState {
    queue: std::collections::VecDeque<Result<FocusContext, UnconfirmedWhy>>,
    last: Option<Result<FocusContext, UnconfirmedWhy>>,
}

impl FollowFeed {
    /// The next reading is `answer`.
    pub fn push(&self, answer: Result<FocusContext, UnconfirmedWhy>) {
        self.0.lock().queue.push_back(answer);
    }

    /// The next reading is the paragraph `before` `selected` `after` (nothing selected: the caret
    /// after `before`).
    pub fn field(&self, before: &str, selected: &str, after: &str) {
        self.push(FocusContext::from_parts(before, selected, after).ok_or(UnconfirmedWhy::Unreadable));
    }

    fn next(&self) -> Result<FocusContext, UnconfirmedWhy> {
        let mut state = self.0.lock();
        match state.queue.pop_front() {
            Some(answer) => {
                state.last = Some(answer.clone());
                answer
            }
            None => state.last.clone().unwrap_or(Err(UnconfirmedWhy::Unreadable)),
        }
    }
}

/// What a [`FakeFocusReader`] reads.
#[derive(Clone, Debug)]
enum FocusScript {
    /// The control before the paste, then the readings after it.
    Reads { before: FocusText, after: Vec<Sample> },
    /// Nothing to read: `watch` fails with this.
    Refuses(UnconfirmedWhy),
}

/// Focus reader stand-in (docs/dictation.md §28): a scripted reading of the focused control —
/// what it holds before the paste and every reading after it — decided by the core's own rules
/// ([`decide`]), or a reader that cannot read. Records every call ([`FocusCalls`]).
pub struct FakeFocusReader {
    script: FocusScript,
    calls: Arc<Mutex<FocusCalls>>,
    /// What `context` answers; `Unreadable` unless a test sets it ([`FakeFocusReader::with_context`]).
    context: Result<FocusContext, UnconfirmedWhy>,
    /// A written paste's control is kept and reads from this feed (§35.10); `None`: never kept.
    follow: Option<FollowFeed>,
}

impl FakeFocusReader {
    /// The control reads `before`, then `after` once the paste went out.
    pub fn reading(before: FocusText, after: Vec<Sample>) -> Self {
        Self { script: FocusScript::Reads { before, after }, calls: Arc::default(), context: Err(UnconfirmedWhy::Unreadable), follow: None }
    }

    /// A field with `text` before its caret that stays exactly so: the paste never arrived.
    pub fn unchanged(text: &str) -> Self {
        let before = caret_reading(text);
        Self::reading(before.clone(), vec![Sample::Text(before.clone()), Sample::Text(before)])
    }

    /// A field with `before` before its caret that reads `after` once the paste went out.
    pub fn showing(before: &str, after: &str) -> Self {
        Self::reading(caret_reading(before), vec![Sample::Text(caret_reading(after))])
    }

    /// A reader that cannot read the focused control: every `watch` fails with `why`.
    pub fn refusing(why: UnconfirmedWhy) -> Self {
        Self { script: FocusScript::Refuses(why), calls: Arc::default(), context: Err(UnconfirmedWhy::Unreadable), follow: None }
    }

    /// A field with `before` before its caret that reads `after` once the paste went out, whose
    /// control is kept when the engine asks (§35.10) and then reads from the returned feed.
    pub fn following(before: &str, after: &str) -> (Self, FollowFeed) {
        let feed = FollowFeed::default();
        (Self { follow: Some(feed.clone()), ..Self::showing(before, after) }, feed)
    }

    /// A field whose paragraph reads `before`, `selected` and `after` around its selection, for
    /// 从选中文字学习 (§35); nothing to paste into.
    pub fn around(before: &str, selected: &str, after: &str) -> Self {
        let context = FocusContext::from_parts(before, selected, after).ok_or(UnconfirmedWhy::Unreadable);
        Self { context, ..Self::refusing(UnconfirmedWhy::Unreadable) }
    }

    /// The same reader, answering `context` with `answer`.
    #[must_use]
    pub fn with_context(self, answer: Result<FocusContext, UnconfirmedWhy>) -> Self {
        Self { context: answer, ..self }
    }

    /// Every call so far.
    pub fn calls(&self) -> FocusCalls {
        self.calls.lock().clone()
    }
}

impl FocusReader for FakeFocusReader {
    fn context(&self, app: &ForegroundApp, hint: Option<&str>) -> Result<FocusContext, UnconfirmedWhy> {
        self.calls.lock().contexts.push((app.app_id.clone(), hint.map(str::to_owned)));
        self.context.clone()
    }

    fn watch(&self, app: &ForegroundApp, expected: &Expected) -> Result<Box<dyn FocusWatch>, UnconfirmedWhy> {
        {
            let mut calls = self.calls.lock();
            calls.watched.push((app.app_id.clone(), expected.tail().to_owned()));
            calls.order.push("watch");
        }
        match &self.script {
            FocusScript::Refuses(why) => Err(*why),
            FocusScript::Reads { before, after } => Ok(Box::new(FakeFocusWatch {
                before: before.clone(),
                after: after.clone(),
                expected: expected.clone(),
                calls: self.calls.clone(),
                follow: self.follow.clone(),
            })),
        }
    }
}

/// One paste's scripted reading.
struct FakeFocusWatch {
    before: FocusText,
    after: Vec<Sample>,
    expected: Expected,
    calls: Arc<Mutex<FocusCalls>>,
    follow: Option<FollowFeed>,
}

impl FocusWatch for FakeFocusWatch {
    fn settle(self: Box<Self>, within: Duration) -> Settled {
        self.calls.lock().settled.push(within);
        decide(&self.before, &self.after, &self.expected)
    }

    fn settle_and_keep(self: Box<Self>, within: Duration) -> (Settled, Option<Box<dyn FocusFollow>>) {
        let (calls, follow) = (self.calls.clone(), self.follow.clone());
        let settled = self.settle(within);
        let kept = follow.filter(|_| settled.check == InsertCheck::Written).map(|feed| {
            let mut seen = calls.lock();
            seen.kept += 1;
            seen.order.push("keep");
            drop(seen);
            Box::new(FakeFocusFollow { feed, calls: calls.clone() }) as Box<dyn FocusFollow>
        });
        (settled, kept)
    }
}

/// A kept control's scripted readings ([`FollowFeed`]); dropping it counts as a release.
pub struct FakeFocusFollow {
    feed: FollowFeed,
    calls: Arc<Mutex<FocusCalls>>,
}

impl FocusFollow for FakeFocusFollow {
    fn context(&self, _hint: Option<&str>) -> Result<FocusContext, UnconfirmedWhy> {
        self.calls.lock().follow_reads += 1;
        self.feed.next()
    }
}

impl Drop for FakeFocusFollow {
    fn drop(&mut self) {
        let mut calls = self.calls.lock();
        calls.released += 1;
        calls.order.push("release");
    }
}

/// What a [`FakeStreaming`] session does on each feed.
#[derive(Clone, Debug)]
enum StreamScript {
    /// `open` fails with `Asr(message)`.
    FailOpen(String),
    /// Every feed of ≥ 100 ms grows the current sentence by one word of `words`; every `endpoint_every`
    /// words an endpoint commits the sentence; `error_after` feeds (if any) then raise `Error`.
    Words { words: Vec<String>, endpoint_every: usize, error_after: Option<usize> },
}

/// Streaming recogniser stand-in (docs/dictation.md §11): a scripted session whose partials grow
/// word by word per 100 ms of audio fed, with an endpoint every few words; counts opens and warms.
pub struct FakeStreaming {
    script: StreamScript,
    opens: AtomicUsize,
    warms: AtomicUsize,
    finishes: Arc<AtomicUsize>,
    /// Sessions that ended, flushed or dropped.
    ended: Arc<AtomicUsize>,
    /// Feeds across sessions.
    fed: Arc<AtomicUsize>,
    /// The word a session waits before, and its gate ([`FakeStreaming::holding`]).
    hold: Option<(usize, Arc<Gate>)>,
    /// The model its sessions report ([`FakeStreaming::with_model`]); `None` by default.
    model: Option<String>,
    /// Whether its sessions say the glossary went out ([`FakeStreaming::with_glossary_sent`]);
    /// `None` by default.
    glossary_sent: Option<bool>,
    /// Its sessions' flush fails ([`FakeStreaming::failing_finish`]).
    finish_fails: bool,
    /// The note its sessions' flush carries ([`FakeStreaming::with_finish_note`]).
    finish_note: Option<String>,
    /// The language hint of every [`StreamingTranscriber::open`], in order.
    languages: Mutex<Vec<Option<String>>>,
}

/// The words the default [`FakeStreaming::script`] session emits, one per 100 ms chunk.
pub const FAKE_LIVE_WORDS: [&str; 6] = ["你好", "你好，", "你好，世界", "你好，世界。", "今天", "今天天气"];

impl FakeStreaming {
    /// The default script: [`FAKE_LIVE_WORDS`], an endpoint after the fourth word (`你好，世界。`
    /// is committed), then `今天` / `今天天气` as the next sentence.
    pub fn script() -> Self {
        Self::words(FAKE_LIVE_WORDS.iter().map(|w| (*w).to_owned()).collect(), 4)
    }

    /// A script of `words` (cumulative texts of the sentence) with an endpoint every `endpoint_every` words.
    pub fn words(words: Vec<String>, endpoint_every: usize) -> Self {
        Self {
            script: StreamScript::Words { words, endpoint_every: endpoint_every.max(1), error_after: None },
            opens: AtomicUsize::new(0),
            warms: AtomicUsize::new(0),
            finishes: Arc::new(AtomicUsize::new(0)),
            ended: Arc::new(AtomicUsize::new(0)),
            fed: Arc::new(AtomicUsize::new(0)),
            hold: None,
            model: None,
            glossary_sent: None,
            finish_fails: false,
            finish_note: None,
            languages: Mutex::new(Vec::new()),
        }
    }

    /// Its sessions report `model` as the model their text came from (docs/dictation.md §3.5).
    pub fn with_model(self, model: &str) -> Self {
        Self { model: Some(model.to_owned()), ..self }
    }

    /// Its sessions say whether their requests carried the glossary (docs/dictation.md §30.6).
    pub fn with_glossary_sent(self, sent: bool) -> Self {
        Self { glossary_sent: Some(sent), ..self }
    }

    /// Its sessions' flush fails (after their sentences were reported).
    pub fn failing_finish(self) -> Self {
        Self { finish_fails: true, ..self }
    }

    /// Its sessions' flush carries `note`, as a session that ended without text says why
    /// (`StreamFinal.note`).
    pub fn with_finish_note(self, note: &str) -> Self {
        Self { finish_note: Some(note.to_owned()), ..self }
    }

    /// Sessions wait before word `index` (from 0) until [`FakeStreaming::release_hold`]: the decode
    /// thread stops there, as a busy machine may stop it.
    pub fn holding(self, index: usize) -> Self {
        Self { hold: Some((index, Arc::new(Gate::default()))), ..self }
    }

    /// Let a session waiting before the held word go on (now or when it gets there).
    pub fn release_hold(&self) {
        if let Some((_, gate)) = &self.hold {
            gate.release(1);
        }
    }

    /// `open` fails (model not installed, load error).
    pub fn failing_open(message: &str) -> Self {
        Self { script: StreamScript::FailOpen(message.to_owned()), ..Self::script() }
    }

    /// The default script, but the session reports `Error` after `feeds` feeds.
    pub fn erroring_after(feeds: usize) -> Self {
        let mut fake = Self::script();
        if let StreamScript::Words { error_after, .. } = &mut fake.script {
            *error_after = Some(feeds);
        }
        fake
    }

    /// `open` calls so far.
    pub fn opens(&self) -> usize {
        self.opens.load(Ordering::SeqCst)
    }

    /// The language hint of every `open`, in order.
    pub fn languages(&self) -> Vec<Option<String>> {
        self.languages.lock().clone()
    }

    /// `warm` calls so far.
    pub fn warms(&self) -> usize {
        self.warms.load(Ordering::SeqCst)
    }

    /// `finish` calls so far (across sessions).
    pub fn finishes(&self) -> usize {
        self.finishes.load(Ordering::SeqCst)
    }

    /// `feed` calls so far (across sessions): how far the decode thread got.
    pub fn feeds(&self) -> usize {
        self.fed.load(Ordering::SeqCst)
    }

    /// Sessions that ended so far, with a flush or without one: the decode thread let go of them.
    pub fn sessions_ended(&self) -> usize {
        self.ended.load(Ordering::SeqCst)
    }
}

impl StreamingTranscriber for FakeStreaming {
    fn open(&self, language: Option<&str>) -> Result<Box<dyn StreamingSession>, DictationError> {
        // Counted last: a test that waits for the count then reads what the open was asked for.
        self.languages.lock().push(language.map(str::to_owned));
        self.opens.fetch_add(1, Ordering::SeqCst);
        match &self.script {
            StreamScript::FailOpen(m) => Err(DictationError::Asr(m.clone())),
            StreamScript::Words { words, endpoint_every, error_after } => Ok(Box::new(FakeSession {
                words: words.clone(),
                endpoint_every: *endpoint_every,
                error_after: *error_after,
                feeds: 0,
                fed_samples: 0,
                word: 0,
                sentence_start_ms: 0,
                committed: Vec::new(),
                pending: std::collections::VecDeque::new(),
                finishes: self.finishes.clone(),
                ended: self.ended.clone(),
                fed: self.fed.clone(),
                hold: self.hold.clone(),
                model: self.model.clone(),
                glossary_sent: self.glossary_sent,
                finish_fails: self.finish_fails,
                finish_note: self.finish_note.clone(),
            })),
        }
    }

    fn warm(&self) {
        self.warms.fetch_add(1, Ordering::SeqCst);
    }
}

struct FakeSession {
    words: Vec<String>,
    endpoint_every: usize,
    error_after: Option<usize>,
    feeds: usize,
    fed_samples: usize,
    word: usize,
    sentence_start_ms: u64,
    committed: Vec<Segment>,
    pending: std::collections::VecDeque<StreamEvent>,
    finishes: Arc<AtomicUsize>,
    ended: Arc<AtomicUsize>,
    fed: Arc<AtomicUsize>,
    hold: Option<(usize, Arc<Gate>)>,
    model: Option<String>,
    glossary_sent: Option<bool>,
    finish_fails: bool,
    finish_note: Option<String>,
}

impl Drop for FakeSession {
    fn drop(&mut self) {
        self.ended.fetch_add(1, Ordering::SeqCst);
    }
}

impl FakeSession {
    fn fed_ms(&self) -> u64 {
        (self.fed_samples / 16) as u64
    }
}

impl StreamingSession for FakeSession {
    fn feed(&mut self, pcm16k: &[f32]) {
        self.feeds += 1;
        self.fed.fetch_add(1, Ordering::SeqCst);
        self.fed_samples += pcm16k.len();
        if self.error_after.is_some_and(|n| self.feeds > n) {
            self.pending.push_back(StreamEvent::Error("fake decoder failed".into()));
            return;
        }
        let Some(text) = self.words.get(self.word) else { return };
        if let Some((_, gate)) = self.hold.as_ref().filter(|(at, _)| *at == self.word) {
            gate.pass();
        }
        self.word += 1;
        if self.word.is_multiple_of(self.endpoint_every) {
            let segment = Segment { text: text.clone(), refined: None, start_ms: self.sentence_start_ms, end_ms: self.fed_ms() };
            self.sentence_start_ms = self.fed_ms();
            self.committed.push(segment.clone());
            self.pending.push_back(StreamEvent::Endpoint { text: segment.text, start_ms: segment.start_ms, end_ms: segment.end_ms });
        } else {
            self.pending.push_back(StreamEvent::Partial { current: text.clone() });
        }
    }

    fn poll(&mut self) -> StreamEvent {
        self.pending.pop_front().unwrap_or(StreamEvent::Idle)
    }

    fn model(&self) -> Option<String> {
        self.model.clone()
    }

    fn glossary_sent(&self) -> Option<bool> {
        self.glossary_sent
    }

    fn finish(mut self: Box<Self>) -> Result<StreamFinal, DictationError> {
        self.finishes.fetch_add(1, Ordering::SeqCst);
        if self.finish_fails {
            return Err(DictationError::Asr("fake flush failed".into()));
        }
        let tail =
            if self.word.is_multiple_of(self.endpoint_every) { String::new() } else { self.words.get(self.word.wrapping_sub(1)).cloned().unwrap_or_default() };
        Ok(StreamFinal {
            committed: std::mem::take(&mut self.committed),
            tail,
            model: self.model.clone(),
            provider: None,
            fallback: None,
            glossary_sent: self.glossary_sent,
            note: self.finish_note.clone(),
        })
    }
}

/// Engine settings for tests that run the core with these fakes: recognition on a custom endpoint
/// (a test build has no built-in service, whose absence would fall back to the on-device model the
/// fake shells do not have). Nothing is ever requested: the fake factory hands out the clients.
pub fn fake_engines() -> crate::engines::EngineSettings {
    use crate::engines::{EngineSettings, ProviderId, ProviderSettings};
    EngineSettings {
        asr_provider: ProviderId::Custom,
        providers: [(
            ProviderId::Custom,
            ProviderSettings { asr_url: Some("https://asr.fake.test".into()), asr_model: Some(crate::engines::DEFAULT_ASR_MODEL.into()), ..Default::default() },
        )]
        .into(),
        ..EngineSettings::default()
    }
}

/// A finished dictation of `text` as the history keeps it (a whole take, pasted, not cleaned up).
pub fn history_entry(text: &str) -> crate::HistoryEntry {
    crate::HistoryEntry {
        id: uuid::Uuid::new_v4(),
        at_ms: 1_758_700_000_000,
        raw_text: text.to_owned(),
        text: text.to_owned(),
        refined: false,
        asr_model: "fake/asr".to_owned(),
        asr_note: None,
        asr_provider: None,
        asr_fallback: None,
        refine_model: None,
        refine_provider: None,
        refine_fallback: None,
        duration_ms: 1500,
        asr_ms: FAKE_LATENCY_MS,
        refine_ms: None,
        refine_failure: None,
        refine_error: None,
        outcome: crate::Outcome::Inserted { via: Via::Paste, check: None },
        starred: false,
        mode: crate::OutputMode::WholeTake,
        segments: None,
        live_error: None,
        vocabulary: None,
        kind: crate::TakeKind::Dictation,
        edit: None,
        app: None,
        scene: None,
        preset: None,
        output_language: None,
        origin: None,
        processed: None,
        corrected: None,
        file: None,
        timing: None,
        dictionary_id: None,
        glossary_sent: None,
    }
}

/// A home take's answer (docs/dictation.md §36) as its `Answered` phase: the command 「打开客厅灯」 and
/// Home Assistant's answer of `kind` with its sentence, no targets.
pub fn answered(kind: crate::home::HomeAnswerKind) -> crate::DictationPhase {
    let answer =
        crate::home::HomeAnswer { kind, speech: Some("已打开客厅灯".into()), success: Vec::new(), failed: Vec::new(), continue_conversation: false };
    crate::DictationPhase::Answered {
        text: "打开客厅灯".into(),
        raw_text: "打开客厅灯".into(),
        duration_ms: 1500,
        asr_ms: FAKE_LATENCY_MS,
        answer: Box::new(answer),
        timing: None,
    }
}

/// The conversation a [`FakeHome`]'s answers belong to, unless [`FakeHome::with_conversation`].
pub const FAKE_CONVERSATION_ID: &str = "fake-conversation";
/// The version a [`FakeHome`]'s probe reports, unless [`FakeHome::with_probe`].
pub const FAKE_HOME_VERSION: &str = "2026.11.3";

/// What a [`FakeHome`] does with a command.
#[derive(Clone)]
enum HomeReply {
    /// Answers it.
    Answer(crate::home::HomeAnswer),
    /// Fails the request.
    Fail(crate::home::HomeError),
    /// Never answers (a Home Assistant that hangs), the probe and the name sync neither: the call
    /// stays pending until whoever awaits it gives up and drops it. No thread is held.
    Never,
}

/// Home Assistant stand-in (docs/dictation.md §36): answers every command the same way — an
/// answer of its kind, a failure, nothing — after [`FakeHome::slow`]'s delay (tokio time) and,
/// when [`FakeHome::held`], once released; records every command it sends with the connection it
/// came with, and answers the probe and the name sync as set. A command spends
/// [`FakeHome::slow_to_connect`]'s time connecting and signing in, then asks `may_send` as a client
/// does right before the command goes out: one called off is not sent, so not recorded either.
pub struct FakeHome {
    reply: HomeReply,
    /// Every call waits this long first (tokio time).
    delay: Duration,
    /// Every command spends this long connecting and signing in (tokio time) before it asks
    /// whether it may go out.
    connect: Duration,
    /// Commands connecting and signing in now.
    connecting: AtomicUsize,
    /// Commands `may_send` called off.
    called_off: AtomicUsize,
    /// The conversation every answer belongs to.
    conversation: Option<String>,
    probe: Result<crate::home::HomeInfo, crate::home::HomeError>,
    /// What the name sync reads, replaceable while the fake is in use ([`FakeHome::set_names`]).
    names: Mutex<Result<crate::home::HomeNames, crate::home::HomeError>>,
    requests: Mutex<Vec<(crate::home::HomeConnection, crate::home::HomeRequest)>>,
    probes: Mutex<Vec<crate::home::HomeConnection>>,
    name_reads: Mutex<Vec<crate::home::HomeConnection>>,
    /// Holds every command until released ([`FakeHome::held`]).
    gate: Option<AsyncGate>,
    /// Holds every name sync until released ([`FakeHome::holding_names`]).
    names_gate: Option<AsyncGate>,
}

impl FakeHome {
    /// Answers every command with `answer`.
    pub fn answering(answer: crate::home::HomeAnswer) -> Self {
        Self::with_reply(HomeReply::Answer(answer))
    }

    /// Answers every command as done (`action_done`), saying `speech`.
    pub fn action_done(speech: &str) -> Self {
        Self::answering(home_answer(crate::home::HomeAnswerKind::ActionDone, speech))
    }

    /// Answers every command as a question answered (`query_answer`), saying `speech`.
    pub fn query_answer(speech: &str) -> Self {
        Self::answering(home_answer(crate::home::HomeAnswerKind::QueryAnswer, speech))
    }

    /// Answers every command as not handled (`error` with Home Assistant's `code`), saying `speech`.
    pub fn error_answer(code: &str, speech: &str) -> Self {
        Self::answering(home_answer(crate::home::HomeAnswerKind::Error { code: code.to_owned() }, speech))
    }

    /// Fails every request with `error`; the probe and the name sync too.
    pub fn failing(error: crate::home::HomeError) -> Self {
        Self { probe: Err(error.clone()), names: Mutex::new(Err(error.clone())), ..Self::with_reply(HomeReply::Fail(error)) }
    }

    /// Never answers anything: a Home Assistant that hangs. Await it only under a deadline.
    pub fn never() -> Self {
        Self::with_reply(HomeReply::Never)
    }

    fn with_reply(reply: HomeReply) -> Self {
        Self {
            reply,
            delay: Duration::ZERO,
            connect: Duration::ZERO,
            connecting: AtomicUsize::new(0),
            called_off: AtomicUsize::new(0),
            conversation: Some(FAKE_CONVERSATION_ID.to_owned()),
            probe: Ok(crate::home::HomeInfo { version: Some(FAKE_HOME_VERSION.to_owned()), ..crate::home::HomeInfo::default() }),
            names: Mutex::new(Ok(crate::home::HomeNames::default())),
            requests: Mutex::new(Vec::new()),
            probes: Mutex::new(Vec::new()),
            name_reads: Mutex::new(Vec::new()),
            gate: None,
            names_gate: None,
        }
    }

    /// Every call answers after `delay` (tokio time, so tests can pause it).
    pub fn slow(self, delay: Duration) -> Self {
        Self { delay, ..self }
    }

    /// Every command spends `connect` (tokio time) connecting and signing in before it asks
    /// `may_send`: a client's TCP, TLS and WebSocket handshake and its `auth`. Nothing has gone out
    /// meanwhile.
    pub fn slow_to_connect(self, connect: Duration) -> Self {
        Self { connect, ..self }
    }

    /// Commands connecting and signing in now ([`FakeHome::slow_to_connect`]); a call dropped
    /// meanwhile counts no longer.
    pub fn connecting(&self) -> usize {
        self.connecting.load(Ordering::SeqCst)
    }

    /// Commands `may_send` called off right before they would have gone out: none was sent.
    pub fn called_off(&self) -> usize {
        self.called_off.load(Ordering::SeqCst)
    }

    /// Every command waits until a permit is [`FakeHome::release`]d, for at most `HOLD_LIMIT`
    /// (real time: under a paused clock the limit passes as soon as the runtime idles).
    pub fn held(self) -> Self {
        Self { gate: Some(AsyncGate::new()), ..self }
    }

    /// Let `n` held commands through (those waiting first, then the next ones).
    pub fn release(&self, n: usize) {
        if let Some(gate) = &self.gate {
            gate.permits.add_permits(n);
        }
    }

    /// Commands waiting at the gate now.
    pub fn waiting(&self) -> usize {
        self.gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// Every name sync waits until a permit is [`FakeHome::release_names`]d, for at most
    /// `HOLD_LIMIT` (real time), with the names the registries held when it asked.
    pub fn holding_names(self) -> Self {
        Self { names_gate: Some(AsyncGate::new()), ..self }
    }

    /// Let `n` held name syncs through.
    pub fn release_names(&self, n: usize) {
        if let Some(gate) = &self.names_gate {
            gate.permits.add_permits(n);
        }
    }

    /// Name syncs waiting at their gate now.
    pub fn names_waiting(&self) -> usize {
        self.names_gate.as_ref().map_or(0, |g| g.waiting.load(Ordering::SeqCst))
    }

    /// Its answers belong to `conversation` (`None`: Home Assistant gave none).
    pub fn with_conversation(self, conversation: Option<&str>) -> Self {
        Self { conversation: conversation.map(str::to_owned), ..self }
    }

    /// The probe answers `probe`.
    pub fn with_probe(self, probe: Result<crate::home::HomeInfo, crate::home::HomeError>) -> Self {
        Self { probe, ..self }
    }

    /// The name sync reads `names`.
    pub fn with_names(self, names: crate::home::HomeNames) -> Self {
        Self { names: Mutex::new(Ok(names)), ..self }
    }

    /// The name sync fails with `error`.
    pub fn names_failing(self, error: crate::home::HomeError) -> Self {
        Self { names: Mutex::new(Err(error)), ..self }
    }

    /// From the next name sync on it reads `names` (or fails), as Home Assistant's registries change.
    pub fn set_names(&self, names: Result<crate::home::HomeNames, crate::home::HomeError>) {
        *self.names.lock() = names;
    }

    /// Every command that went out, in order: none that `may_send` called off.
    pub fn requests(&self) -> Vec<crate::home::HomeRequest> {
        self.requests.lock().iter().map(|(_, request)| request.clone()).collect()
    }

    /// The connection every command came with, in order.
    pub fn connections(&self) -> Vec<crate::home::HomeConnection> {
        self.requests.lock().iter().map(|(connection, _)| connection.clone()).collect()
    }

    /// The connection of every probe, in order.
    pub fn probes(&self) -> Vec<crate::home::HomeConnection> {
        self.probes.lock().clone()
    }

    /// The connection of every name sync, in order.
    pub fn name_reads(&self) -> Vec<crate::home::HomeConnection> {
        self.name_reads.lock().clone()
    }

    /// The configured delay.
    async fn delay(&self) {
        if !self.delay.is_zero() {
            tokio::time::sleep(self.delay).await;
        }
    }

    /// The probe's and the name sync's wait: the delay, and no end for [`FakeHome::never`].
    async fn read_wait(&self) {
        self.delay().await;
        if matches!(self.reply, HomeReply::Never) {
            std::future::pending::<()>().await;
        }
    }
}

/// One call counted in `count` for as long as it runs: a call dropped halfway (its take cancelled)
/// counts no longer either.
struct Counted<'a>(&'a AtomicUsize);

impl<'a> Counted<'a> {
    fn new(count: &'a AtomicUsize) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count)
    }
}

impl Drop for Counted<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// An answer of `kind` saying `speech`, with no targets.
fn home_answer(kind: crate::home::HomeAnswerKind, speech: &str) -> crate::home::HomeAnswer {
    crate::home::HomeAnswer { kind, speech: Some(speech.to_owned()), success: Vec::new(), failed: Vec::new(), continue_conversation: false }
}

impl std::fmt::Debug for FakeHome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeHome").field("requests", &self.requests.lock().len()).finish_non_exhaustive()
    }
}

#[async_trait]
impl crate::home::HomeAssistant for FakeHome {
    async fn probe(&self, connection: &crate::home::HomeConnection) -> Result<crate::home::HomeInfo, crate::home::HomeError> {
        self.probes.lock().push(connection.clone());
        self.read_wait().await;
        self.probe.clone()
    }

    async fn run_intent(
        &self,
        connection: &crate::home::HomeConnection,
        request: &crate::home::HomeRequest,
        may_send: &(dyn Fn() -> bool + Send + Sync),
    ) -> Result<crate::home::HomeRun, crate::home::HomeError> {
        if !self.connect.is_zero() {
            let _connecting = Counted::new(&self.connecting);
            tokio::time::sleep(self.connect).await;
        }
        // Connected and signed in: the command goes out now, unless the take was cancelled.
        if !may_send() {
            self.called_off.fetch_add(1, Ordering::SeqCst);
            return Ok(crate::home::HomeRun::Cancelled);
        }
        self.requests.lock().push((connection.clone(), request.clone()));
        if let Some(gate) = &self.gate {
            gate.pass().await;
        }
        self.delay().await;
        match &self.reply {
            HomeReply::Answer(answer) => Ok(crate::home::HomeRun::Answered(crate::home::HomeOutcome {
                answer: answer.clone(),
                conversation_id: self.conversation.clone(),
                latency_ms: FAKE_LATENCY_MS,
            })),
            HomeReply::Fail(error) => Err(error.clone()),
            HomeReply::Never => std::future::pending().await,
        }
    }

    async fn names(&self, connection: &crate::home::HomeConnection) -> Result<crate::home::HomeNames, crate::home::HomeError> {
        self.name_reads.lock().push(connection.clone());
        // What the registries hold when the sync asks, whenever its answer comes.
        let names = self.names.lock().clone();
        if let Some(gate) = &self.names_gate {
            gate.pass().await;
        }
        self.read_wait().await;
        names
    }
}

/// Ports that complete the happy path with no network: speech audio, [`FAKE_TRANSCRIPT`], no
/// refiner, a paste injector, no streaming recogniser.
pub fn ports() -> DictationPorts {
    ports_with(Arc::new(FakeAudio::speech()), Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)), None, Arc::new(FakeInjector::paste()))
}

/// Ports from explicit fakes; the factory ignores the configuration and hands out these clients.
pub fn ports_with(audio: Arc<FakeAudio>, transcriber: Arc<FakeTranscriber>, refiner: Option<Arc<FakeRefiner>>, injector: Arc<FakeInjector>) -> DictationPorts {
    let transcriber: Arc<dyn Transcriber> = transcriber;
    let refiner: Option<Arc<dyn Refiner>> = refiner.map(|r| r as Arc<dyn Refiner>);
    DictationPorts {
        audio,
        injector,
        factory: Arc::new(move |_| (transcriber.clone(), refiner.clone())),
        models: None,
        streaming: None,
        probe: None,
        service_probe: None,
        segmenter: None,
    }
}

/// A client factory that hands every model its own fake, as a shell builds every model's client
/// (docs/dictation.md §3.5): the recognition fake named after `ResolvedEngines.asr_model` (a model
/// without one is a test bug and panics), the clean-up fake after `refine_model` (none without one).
pub fn factory_by_model(transcribers: &[(&str, Arc<FakeTranscriber>)], refiners: &[(&str, Arc<FakeRefiner>)]) -> crate::dictation::EngineFactory {
    let transcribers: Vec<(String, Arc<dyn Transcriber>)> = transcribers.iter().map(|(m, t)| ((*m).to_owned(), t.clone() as Arc<dyn Transcriber>)).collect();
    let refiners: Vec<(String, Arc<dyn Refiner>)> = refiners.iter().map(|(m, r)| ((*m).to_owned(), r.clone() as Arc<dyn Refiner>)).collect();
    Arc::new(move |engines: &crate::engines::ResolvedEngines| {
        let transcriber = match transcribers.iter().find(|(m, _)| *m == engines.asr_model) {
            Some((_, t)) => t.clone(),
            None => panic!("no fake recogniser for {:?}", engines.asr_model),
        };
        (transcriber, refiners.iter().find(|(m, _)| *m == engines.refine_model).map(|(_, r)| r.clone()))
    })
}

/// [`ports`] plus a streaming recogniser and a library with the streaming model installed, so
/// live preview is ready out of the box (docs/dictation.md §11) and every `Listening` carries
/// partials from [`FakeStreaming::script`].
pub fn ports_live(streaming: Arc<FakeStreaming>) -> DictationPorts {
    DictationPorts { models: Some(Arc::new(FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID))), streaming: Some(streaming), ..ports() }
}

/// Id of the fake catalogue's streaming entry (the real catalogue's `zipformer-stream-zh-en`).
pub const FAKE_STREAMING_MODEL_ID: &str = "zipformer-stream-zh-en";

/// Id of the entry [`FakeModels::with_medasr`] adds (the real catalogue's `medasr`).
pub const FAKE_MEDICAL_MODEL_ID: &str = "medasr";

/// A model library standing in for `voltip_asr_local::ModelStore`: a fixed catalogue whose
/// downloads finish after `steps` progress reports (or fail / hang for a cancel), so the core's
/// download wiring can be exercised without a network or a model file.
pub struct FakeModels {
    entries: Mutex<Vec<crate::models::ModelState>>,
    /// `Downloading` reports before the fake verifies; `None` = never finishes (until cancelled).
    steps: Option<u32>,
    /// Fail the verification with this reason instead of installing.
    fail_with: Option<crate::models::ModelDownloadError>,
    downloads: AtomicUsize,
    removals: AtomicUsize,
    imports: AtomicUsize,
    /// What an import finds wrong (missing, mismatched); `None`: the files are right.
    import_problems: Mutex<Option<(Vec<String>, Vec<String>)>>,
    /// The package an import unpacks cannot be used (docs/dictation.md §29.12).
    import_package: Mutex<Option<crate::models::PackageProblem>>,
    /// Where the library is (docs/dictation.md §10.9).
    root: Mutex<std::path::PathBuf>,
    /// How a move goes.
    relocation: Mutex<FakeRelocation>,
    relocations: AtomicUsize,
}

/// How [`FakeModels`] moves its library.
#[derive(Clone, Debug)]
pub struct FakeRelocation {
    /// Progress reports before the move is done; `None` = it waits for the cancel token.
    pub steps: Option<u32>,
    /// Bytes the move copies.
    pub bytes: u64,
    /// Fail after the copy with this message, before the commit.
    pub fail_with: Option<String>,
    /// Old folders it reports it could not delete.
    pub leftovers: Vec<std::path::PathBuf>,
}

impl Default for FakeRelocation {
    fn default() -> Self {
        Self { steps: Some(2), bytes: 8192, fail_with: None, leftovers: Vec::new() }
    }
}

impl FakeModels {
    /// Three catalogue entries, nothing installed; downloads install after `steps` reports.
    pub fn new(steps: u32) -> Self {
        Self {
            entries: Mutex::new(Self::catalogue()),
            steps: Some(steps),
            fail_with: None,
            downloads: AtomicUsize::new(0),
            removals: AtomicUsize::new(0),
            imports: AtomicUsize::new(0),
            import_problems: Mutex::new(None),
            import_package: Mutex::new(None),
            root: Mutex::new(std::path::PathBuf::from("/fake/models")),
            relocation: Mutex::new(FakeRelocation::default()),
            relocations: AtomicUsize::new(0),
        }
    }

    /// Moves of the library go as `relocation` says.
    pub fn with_relocation(self, relocation: FakeRelocation) -> Self {
        *self.relocation.lock() = relocation;
        self
    }

    /// The next moves go as `relocation` says.
    pub fn set_relocation(&self, relocation: FakeRelocation) {
        *self.relocation.lock() = relocation;
    }

    /// The library starts in `root`.
    pub fn with_root(self, root: impl Into<std::path::PathBuf>) -> Self {
        let root = root.into();
        for m in self.entries.lock().iter_mut() {
            m.dir = root.join(&m.id).to_string_lossy().into_owned();
        }
        *self.root.lock() = root;
        self
    }

    /// `relocate` calls so far.
    pub fn relocations(&self) -> usize {
        self.relocations.load(Ordering::SeqCst)
    }

    /// Downloads fail verification with `message` (the `.part` would stay).
    pub fn failing(message: &str) -> Self {
        Self { fail_with: Some(message.to_owned().into()), ..Self::new(1) }
    }

    /// Downloads fail because the package the model comes in cannot be used (docs/dictation.md
    /// §29.12).
    pub fn failing_package(message: &str, problem: crate::models::PackageProblem) -> Self {
        Self { fail_with: Some(crate::models::ModelDownloadError { message: message.to_owned(), package: Some(problem) }), ..Self::new(1) }
    }

    /// Downloads never finish on their own: they wait for the cancel token.
    pub fn hanging() -> Self {
        Self { steps: None, ..Self::new(0) }
    }

    /// A manual import finds `missing` and `mismatched` files until [`Self::fix_import`].
    pub fn with_import_problems(self, missing: &[&str], mismatched: &[&str]) -> Self {
        *self.import_problems.lock() = Some((missing.iter().map(|m| (*m).to_owned()).collect(), mismatched.iter().map(|m| (*m).to_owned()).collect()));
        self
    }

    /// The person put the right files in place: the next import installs.
    pub fn fix_import(&self) {
        *self.import_problems.lock() = None;
        *self.import_package.lock() = None;
    }

    /// A manual import finds the package put into the folder unusable until [`Self::fix_import`].
    pub fn with_import_package_problem(self, problem: crate::models::PackageProblem) -> Self {
        *self.import_package.lock() = Some(problem);
        self
    }

    /// The catalogue plus an entry like MedASR (docs/dictation.md §10.10): the medical tier,
    /// English only, whole takes only, under the HAI-DEF terms (not agreed to: the core fills that
    /// in). It comes last, so the other entries keep their places.
    pub fn with_medasr(self) -> Self {
        use crate::models::{CAPABILITY_OFFLINE, CAPABILITY_WHOLE_TAKE_ONLY, ModelFileView, ModelInstallState, ModelState};
        let root = self.root.lock().clone();
        let size_bytes = 4096;
        let urls = ["https://huggingface.co", "https://hf-mirror.com"].map(|base| format!("{base}/example/medasr/resolve/main/medasr-Q8_0.gguf"));
        self.entries.lock().push(ModelState {
            id: FAKE_MEDICAL_MODEL_ID.into(),
            name: "医学口述".into(),
            engine: "transcribe_cpp".into(),
            tier: "medical".into(),
            capabilities: vec![CAPABILITY_OFFLINE.into(), CAPABILITY_WHOLE_TAKE_ONLY.into()],
            languages: vec!["en".into()],
            size_bytes,
            description: "fake".into(),
            recommended: false,
            repo: "example/medasr".into(),
            dir: root.join(FAKE_MEDICAL_MODEL_ID).to_string_lossy().into_owned(),
            files: vec![ModelFileView { name: "medasr-Q8_0.gguf".into(), size_bytes, urls: urls.to_vec() }],
            package: None,
            terms: Some(crate::model_terms::ModelTermsView { kind: crate::model_terms::ModelTerms::HaiDef, accepted: false }),
            active: false,
            state: ModelInstallState::NotInstalled,
        });
        self
    }

    /// Mark `id` as installed before the core starts.
    pub fn with_installed(self, id: &str) -> Self {
        for m in self.entries.lock().iter_mut() {
            if m.id == id {
                m.state = crate::models::ModelInstallState::Installed { path: format!("/fake/models/{id}"), installed_at: 1 };
            }
        }
        self
    }

    /// The fake catalogue: the default tier, one light tier and the streaming model of
    /// docs/dictation.md §10 / §11 (sizes are tiny).
    pub fn catalogue() -> Vec<crate::models::ModelState> {
        use crate::models::{CAPABILITY_OFFLINE, CAPABILITY_STREAMING, ModelFileView, ModelInstallState, ModelState};
        let mut entries = vec![
            ModelState {
                id: crate::models::DEFAULT_LOCAL_MODEL_ID.into(),
                name: "均衡".into(),
                engine: "transcribe_cpp".into(),
                tier: "balanced".into(),
                capabilities: vec![CAPABILITY_OFFLINE.into()],
                languages: vec!["zh".into(), "en".into()],
                size_bytes: 4096,
                description: "fake".into(),
                recommended: true,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state: ModelInstallState::NotInstalled,
            },
            ModelState {
                id: "paraformer-zh".into(),
                name: "Paraformer 中文".into(),
                engine: "paraformer".into(),
                tier: "light".into(),
                capabilities: vec![CAPABILITY_OFFLINE.into()],
                languages: vec!["zh".into(), "en".into()],
                size_bytes: 2048,
                description: "fake".into(),
                recommended: false,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state: ModelInstallState::NotInstalled,
            },
            ModelState {
                id: FAKE_STREAMING_MODEL_ID.into(),
                name: "实时预览".into(),
                engine: "zipformer_streaming".into(),
                tier: "streaming".into(),
                capabilities: vec![CAPABILITY_STREAMING.into()],
                languages: vec!["zh".into(), "en".into()],
                size_bytes: 1024,
                description: "fake".into(),
                recommended: false,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state: ModelInstallState::NotInstalled,
            },
        ];
        for m in &mut entries {
            m.dir = format!("/fake/models/{}", m.id);
            let urls = ["https://huggingface.co", "https://hf-mirror.com"].map(|base| format!("{base}/{}/resolve/main/model.int8.onnx", m.repo));
            m.files = vec![ModelFileView { name: "model.int8.onnx".into(), size_bytes: m.size_bytes, urls: urls.to_vec() }];
        }
        entries
    }

    /// `import` calls so far.
    pub fn imports(&self) -> usize {
        self.imports.load(Ordering::SeqCst)
    }

    /// `download` calls so far.
    pub fn downloads(&self) -> usize {
        self.downloads.load(Ordering::SeqCst)
    }

    /// `remove` calls so far.
    pub fn removals(&self) -> usize {
        self.removals.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl crate::models::ModelManager for FakeModels {
    fn scan(&self) -> Vec<crate::models::ModelState> {
        self.entries.lock().clone()
    }

    async fn download(
        &self,
        id: &str,
        progress: crate::models::ProgressSink,
        cancel: crate::models::CancelToken,
    ) -> Result<crate::models::ModelInstallState, crate::models::ModelDownloadError> {
        use crate::models::ModelInstallState;
        self.downloads.fetch_add(1, Ordering::SeqCst);
        let Some(entry) = self.entries.lock().iter().find(|m| m.id == id).cloned() else { return Err(format!("unknown model {id}").into()) };
        let total = entry.size_bytes;
        let Some(steps) = self.steps else {
            progress(ModelInstallState::Downloading { received: 0, total, file: "model.int8.onnx".into() });
            cancel.cancelled().await;
            return Err("cancelled".to_owned().into());
        };
        for step in 1..=steps {
            if cancel.is_cancelled() {
                return Err("cancelled".to_owned().into());
            }
            progress(ModelInstallState::Downloading { received: total * u64::from(step) / u64::from(steps.max(1)), total, file: "model.int8.onnx".into() });
            tokio::task::yield_now().await;
        }
        progress(ModelInstallState::Verifying);
        if let Some(message) = &self.fail_with {
            return Err(message.clone());
        }
        let installed = ModelInstallState::Installed { path: format!("/fake/models/{id}"), installed_at: 1_758_700_000 };
        for m in self.entries.lock().iter_mut() {
            if m.id == id {
                m.state = installed.clone();
            }
        }
        Ok(installed)
    }

    async fn import(&self, id: &str, progress: crate::models::ProgressSink) -> Result<crate::models::ModelInstallState, crate::models::ModelImportError> {
        use crate::models::{ModelImportError, ModelInstallState};
        self.imports.fetch_add(1, Ordering::SeqCst);
        if !self.entries.lock().iter().any(|m| m.id == id) {
            return Err(ModelImportError::Failed(format!("unknown model {id}")));
        }
        progress(ModelInstallState::Verifying);
        tokio::task::yield_now().await;
        if let Some(problem) = self.import_package.lock().clone() {
            return Err(ModelImportError::Package(crate::models::ModelDownloadError { message: "模型包无法使用".into(), package: Some(problem) }));
        }
        if let Some((missing, mismatched)) = self.import_problems.lock().clone() {
            return Err(ModelImportError::Incomplete { missing, mismatched });
        }
        let installed = ModelInstallState::Installed { path: format!("/fake/models/{id}"), installed_at: 1_758_700_000 };
        for m in self.entries.lock().iter_mut() {
            if m.id == id {
                m.state = installed.clone();
            }
        }
        Ok(installed)
    }

    fn remove(&self, id: &str) -> Result<(), String> {
        self.removals.fetch_add(1, Ordering::SeqCst);
        let mut entries = self.entries.lock();
        let Some(m) = entries.iter_mut().find(|m| m.id == id) else { return Err(format!("unknown model {id}")) };
        m.state = crate::models::ModelInstallState::NotInstalled;
        Ok(())
    }

    fn root(&self) -> std::path::PathBuf {
        self.root.lock().clone()
    }

    /// Reports the copy in `steps`, fails or waits as [`FakeRelocation`] says, then commits with
    /// the installed models' old folders and points every entry at `to`.
    async fn relocate(
        &self,
        to: &std::path::Path,
        progress: crate::models::RelocateProgress,
        cancel: crate::models::CancelToken,
        commit: crate::models::RelocateCommit,
    ) -> Result<crate::models::Relocated, String> {
        use crate::models::ModelInstallState;
        self.relocations.fetch_add(1, Ordering::SeqCst);
        let plan = self.relocation.lock().clone();
        progress(0, plan.bytes);
        let Some(steps) = plan.steps else {
            cancel.cancelled().await;
            return Err("已取消".into());
        };
        for step in 1..=steps {
            tokio::task::yield_now().await;
            if cancel.is_cancelled() {
                return Err("已取消".into());
            }
            progress(plan.bytes * u64::from(step) / u64::from(steps.max(1)), plan.bytes);
        }
        if let Some(message) = plan.fail_with {
            return Err(message);
        }
        let from = self.root();
        let doomed: Vec<std::path::PathBuf> = self.entries.lock().iter().filter(|m| m.state.is_installed()).map(|m| from.join(&m.id)).collect();
        commit(to, &doomed).map_err(|e| format!("无法保存模型的新位置：{e}"))?;
        *self.root.lock() = to.to_path_buf();
        for m in self.entries.lock().iter_mut() {
            let dir = to.join(&m.id).to_string_lossy().into_owned();
            if let ModelInstallState::Installed { path, .. } = &mut m.state {
                path.clone_from(&dir);
            }
            m.dir = dir;
        }
        Ok(crate::models::Relocated { leftovers: plan.leftovers })
    }
}

/// A media decoder standing in for `voltip-media` (docs/dictation.md §31): every file decodes to
/// `seconds` of a 440 Hz tone with 300 ms of silence at the end of every fourth second, or fails
/// as configured. It writes `<out>.part` and renames it, reports its progress, and stops at a
/// cancel, as the real one does.
#[derive(Debug)]
pub struct FakeMediaDecoder {
    seconds: u64,
    fail: Option<crate::import::MediaError>,
    probes: AtomicUsize,
    decodes: AtomicUsize,
    /// Every decode waits here until released ([`FakeMediaDecoder::held`]).
    gate: Option<Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>>,
}

impl FakeMediaDecoder {
    /// Every file is `seconds` long.
    pub fn new(seconds: u64) -> Self {
        Self { seconds, fail: None, probes: AtomicUsize::new(0), decodes: AtomicUsize::new(0), gate: None }
    }

    /// Every file fails with `error`.
    pub fn failing(error: crate::import::MediaError) -> Self {
        Self { fail: Some(error), ..Self::new(0) }
    }

    /// Every decode waits for [`FakeMediaDecoder::release`] (or a cancel) before it writes.
    pub fn held(seconds: u64) -> Self {
        Self { gate: Some(Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()))), ..Self::new(seconds) }
    }

    /// Let the held decodes go on.
    pub fn release(&self) {
        if let Some(gate) = &self.gate {
            *gate.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = true;
            gate.1.notify_all();
        }
    }

    /// Decodes started so far.
    pub fn decodes(&self) -> usize {
        self.decodes.load(Ordering::SeqCst)
    }

    /// Probes so far.
    pub fn probes(&self) -> usize {
        self.probes.load(Ordering::SeqCst)
    }

    fn info(&self) -> crate::import::MediaInfo {
        crate::import::MediaInfo {
            container: "mp4".into(),
            codec: "aac".into(),
            channels: 2,
            sample_rate: 48_000,
            duration_ms: Some(self.seconds * 1000),
            audio_tracks: 1,
        }
    }

    /// The decoded samples: the tone, silent for the last 300 ms of every fourth second.
    pub fn samples(seconds: u64) -> impl Iterator<Item = i16> {
        let rate = u64::from(SAMPLE_RATE_HZ);
        (0..seconds * rate).map(move |i| {
            if i % (4 * rate) >= 4 * rate - 3 * rate / 10 { 0 } else { ((i as f32 / rate as f32 * 440.0 * std::f32::consts::TAU).sin() * 16_000.0) as i16 }
        })
    }
}

impl crate::import::MediaDecoder for FakeMediaDecoder {
    fn extensions(&self) -> &'static [&'static str] {
        &["wav", "mp3", "m4a", "mp4", "mkv"]
    }

    fn probe(&self, _path: &std::path::Path) -> Result<crate::import::MediaInfo, crate::import::MediaError> {
        self.probes.fetch_add(1, Ordering::SeqCst);
        match &self.fail {
            Some(e) => Err(e.clone()),
            None => Ok(self.info()),
        }
    }

    fn decode_to_pcm(
        &self,
        _path: &std::path::Path,
        out: &std::path::Path,
        progress: &dyn Fn(u64, Option<u64>),
        cancel: &crate::models::CancelToken,
    ) -> Result<crate::import::PcmInfo, crate::import::MediaError> {
        self.decodes.fetch_add(1, Ordering::SeqCst);
        if let Some(e) = &self.fail {
            return Err(e.clone());
        }
        if let Some(gate) = &self.gate {
            let mut released = gate.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let started = std::time::Instant::now();
            while !*released && !cancel.is_cancelled() {
                assert!(started.elapsed() < HOLD_LIMIT, "a held fake decode was not released within {HOLD_LIMIT:?}");
                released = gate.1.wait_timeout(released, Duration::from_millis(10)).unwrap_or_else(std::sync::PoisonError::into_inner).0;
            }
        }
        if cancel.is_cancelled() {
            return Err(crate::import::MediaError::Cancelled);
        }
        let part = out.with_extension("pcm.part");
        let mut bytes = Vec::with_capacity(usize::try_from(self.seconds * u64::from(SAMPLE_RATE_HZ) * 2).unwrap_or(0));
        for v in Self::samples(self.seconds) {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let total = Some(self.seconds * 1000);
        progress(0, total);
        std::fs::write(&part, &bytes).map_err(|e| crate::import::MediaError::Write(e.to_string()))?;
        progress(self.seconds * 500, total);
        progress(self.seconds * 1000, total);
        std::fs::rename(&part, out).map_err(|e| crate::import::MediaError::Write(e.to_string()))?;
        Ok(crate::import::PcmInfo { samples: self.seconds * u64::from(SAMPLE_RATE_HZ), info: self.info() })
    }
}

/// A segmenter factory whose segments are exactly `seconds` long (the last one what is left), with
/// any bounds: the import tests know their segments. [`SegmenterFactory::create`] refuses, as a
/// factory whose model is missing does.
#[derive(Debug, Clone, Copy)]
pub struct FixedSegmenterFactory(pub u64);

impl super::ports::SegmenterFactory for FixedSegmenterFactory {
    fn create(&self) -> Result<Box<dyn super::ports::Segmenter>, String> {
        Err("fixed segments are for imports only".into())
    }

    fn create_with(&self, _bounds: super::ports::SegmentBounds) -> Result<Box<dyn super::ports::Segmenter>, String> {
        Ok(Box::new(FixedSegmenter { every: self.0 * u64::from(SAMPLE_RATE_HZ), start: 0, pos: 0 }))
    }
}

struct FixedSegmenter {
    every: u64,
    start: u64,
    pos: u64,
}

impl super::ports::Segmenter for FixedSegmenter {
    fn push(&mut self, samples: &[f32]) -> Vec<u64> {
        self.pos += samples.len() as u64;
        let mut cuts = Vec::new();
        while self.pos - self.start >= self.every {
            self.start += self.every;
            cuts.push(self.start);
        }
        cuts
    }

    fn finish(&mut self) -> Option<u64> {
        (self.pos > self.start).then_some(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn fakes_behave_as_documented() {
        let audio = FakeAudio::speech();
        let frames = Arc::new(Mutex::new(Vec::new()));
        let sink = frames.clone();
        let ready = Arc::new(AtomicBool::new(false));
        let ready_flag = ready.clone();
        let mut capture = audio
            .start(None, Box::new(move |f| sink.lock().push(f)), Box::new(move || ready_flag.store(true, Ordering::SeqCst)), CaptureOptions::default())
            .unwrap();
        assert_eq!(frames.lock().len(), 3);
        assert!(ready.load(Ordering::SeqCst), "the fake device is ready at once");
        assert!(capture.live_pcm().is_none(), "no tap unless asked");
        let rec = capture.stop().unwrap();
        assert_eq!(rec.duration_ms, 1500);
        assert!(!wav::is_silent(&rec.wav));
        assert_eq!((audio.starts(), audio.stops(), audio.live_requests()), (1, 1, 0));
        assert_eq!(audio.max_durations(), vec![super::super::ports::MAX_RECORDING]);
        // A live tap replays the recording at 16 kHz in 100 ms reads and closes with the capture.
        let mut capture = audio.start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::LIVE).unwrap();
        let mut tap = capture.live_pcm().expect("live tap");
        assert!(capture.live_pcm().is_none(), "take-once");
        assert_eq!(audio.live_requests(), 1);
        let mut buf = vec![0.0; 4000];
        let mut total = 0;
        loop {
            let n = tap.read(&mut buf);
            if n == 0 {
                break;
            }
            assert!(n <= LIVE_CHUNK_SAMPLES);
            total += n;
        }
        assert_eq!(total, 24_000, "1.5 s at 16 kHz");
        assert!(!tap.is_closed() && !tap.overrun());
        capture.stop().unwrap();
        assert!(tap.is_closed());
        let closed = Arc::new(AtomicBool::new(false));
        let mut degraded = FakeLivePcm::new(vec![0.5; 10], closed.clone()).with_overrun();
        assert!(degraded.overrun() && !degraded.is_closed());
        assert_eq!(degraded.read(&mut buf[..4]), 4);
        drop(closed);
        let never = FakeAudio::speech().never_ready();
        let flag = Arc::new(AtomicBool::new(false));
        let f = flag.clone();
        let capture = never.start(None, Box::new(|_| {}), Box::new(move || f.store(true, Ordering::SeqCst)), CaptureOptions::default()).unwrap();
        drop(capture);
        assert!(!flag.load(Ordering::SeqCst));
        assert!(wav::is_silent(&FakeAudio::silence().start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::default()).unwrap().stop().unwrap().wav));
        assert_eq!(FakeAudio::short().start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::default()).unwrap().stop().unwrap().duration_ms, 100);
        let failing = FakeAudio::failing_start("no mic");
        assert_eq!(failing.start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::LIVE).err(), Some(DictationError::Audio("no mic".into())));
        assert_eq!(failing.starts(), 0);
        let failing = FakeAudio::failing_stop("xrun");
        let mut capture = failing.start(None, Box::new(|_| {}), Box::new(|| {}), CaptureOptions::LIVE).unwrap();
        assert!(capture.live_pcm().is_none(), "a capture whose stop will fail has no tap");
        assert_eq!(capture.stop().err(), Some(DictationError::Audio("xrun".into())));
        assert_eq!(failing.stops(), 1);

        let t = FakeTranscriber::ok("hi");
        assert_eq!(t.transcribe(&rec.wav, Some("zh"), &["Voltip".to_owned()]).await.unwrap().text, "hi");
        assert_eq!(t.transcribe(b"junk", None, &[]).await.unwrap_err(), DictationError::Asr("not a wav file".into()));
        assert_eq!(t.calls(), 2);
        assert_eq!(t.languages(), vec![Some("zh".to_owned()), None]);
        assert_eq!(t.glossaries(), vec![vec!["Voltip".to_owned()], Vec::new()], "the fake records the glossary");
        assert_eq!(t.durations_ms(), vec![1500, 0], "the fake measures what it was given");
        assert!(matches!(FakeTranscriber::err("500").transcribe(&rec.wav, None, &[]).await, Err(DictationError::Asr(m)) if m == "500"));
        let slow = FakeTranscriber::slow("late", Duration::from_millis(5));
        assert_eq!(slow.transcribe(&rec.wav, None, &[]).await.unwrap().latency_ms, FAKE_LATENCY_MS);

        let r = FakeRefiner::ok("你好，世界。");
        let hints = RefineHints { glossary: vec!["世界".to_owned()], language: Some("zh".into()), ..RefineHints::default() };
        assert_eq!(r.refine("你好 世界", &hints).await.unwrap().model, FAKE_REFINE_MODEL);
        assert_eq!(r.calls(), 1);
        assert_eq!(r.inputs(), vec![("你好 世界".to_owned(), vec!["世界".to_owned()])]);
        assert_eq!(r.hints(), vec![hints]);
        assert!(matches!(FakeRefiner::err("429").refine("x", &RefineHints::default()).await, Err(DictationError::Refine(m)) if m == "429"));
        assert_eq!(FakeRefiner::slow("s", Duration::from_millis(5)).refine("x", &RefineHints::default()).await.unwrap().text, "s");
        // The probe answers as configured, can change between takes, and hangs until released.
        let probe = FakeProbe::app("slack", "Slack", Some("#dev"));
        assert_eq!(probe.foreground().unwrap().map(|a| a.app_id), Some("slack".into()));
        probe.set_app("code", "Code", None);
        assert_eq!(probe.foreground().unwrap().map(|a| (a.name, a.title)), Some(("Code".into(), None)));
        probe.set_nothing();
        assert_eq!(probe.foreground(), Ok(None));
        assert_eq!(probe.calls(), 3);
        assert_eq!(FakeProbe::nothing().foreground(), Ok(None));
        assert_eq!(FakeProbe::failing("no display").foreground(), Err("no display".into()));
        assert!(std::panic::catch_unwind(|| FakeProbe::panicking().foreground()).is_err());
        let hanging = Arc::new(FakeProbe::hanging());
        let h = hanging.clone();
        let worker = std::thread::spawn(move || h.foreground());
        hanging.release();
        assert_eq!(worker.join().unwrap(), Ok(None));
        // docs/dictation.md §19: an edit records the selection, the instruction and the hints.
        let e = FakeRefiner::ok("改写后");
        let edit_hints = RefineHints { glossary: vec!["Voltip".to_owned()], ..RefineHints::default() };
        assert_eq!(e.edit("原文", "改得更正式", &edit_hints).await.unwrap().text, "改写后");
        assert_eq!(e.edits(), vec![("原文".to_owned(), "改得更正式".to_owned(), vec!["Voltip".to_owned()])]);
        assert_eq!(e.edit_hints(), vec![edit_hints]);
        assert_eq!(e.calls(), 0, "an edit is not a refine");

        let i = FakeInjector::paste();
        assert_eq!(i.inject("a").unwrap(), Injection { via: Via::Paste, note: None });
        assert_eq!(FakeInjector::clipboard(Some("no focus")).inject("b").unwrap().note, Some(InjectNote::other("no focus")));
        let coded = InjectNote::new(super::super::ports::ClipboardCode::NoPermission, "enigo: no permission");
        assert_eq!(FakeInjector::clipboard_with(coded.clone()).inject("c").unwrap().note, Some(coded));
        assert_eq!(FakeInjector::clipboard(None).inject("b").unwrap().via, Via::Clipboard);
        let failing = FakeInjector::err("denied");
        assert_eq!(failing.inject("c").unwrap_err(), DictationError::Inject("denied".into()));
        assert_eq!(failing.injected(), vec!["c".to_owned()]);
        assert_eq!(i.injected(), vec!["a".to_owned()]);
        // Per-call replies run out in order, then the configured one applies.
        let once = FakeInjector::paste().clipboard_once(Some("no focus")).err_once("denied");
        assert_eq!(once.inject("1").unwrap().via, Via::Clipboard);
        assert_eq!(once.inject("2").unwrap_err(), DictationError::Inject("denied".into()));
        assert_eq!(once.inject("3").unwrap().via, Via::Paste);
        // A gated injector blocks until released; `waiting` counts the blocked calls.
        let gated = Arc::new(FakeInjector::paste().gated());
        assert_eq!(gated.waiting(), 0);
        let worker = {
            let g = gated.clone();
            std::thread::spawn(move || g.inject("gated").map(|i| i.via))
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while gated.waiting() == 0 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(gated.waiting(), 1, "the call is blocked on the gate");
        assert!(gated.injected().is_empty(), "nothing recorded until the gate opens");
        gated.release(1);
        assert_eq!(worker.join().unwrap().unwrap(), Via::Paste);
        assert_eq!(gated.injected(), vec!["gated".to_owned()]);
        FakeInjector::paste().release(1);
        // docs/dictation.md §19: the selection the fake plays, its errors, timing and copy gate.
        let plain = FakeInjector::paste();
        assert_eq!(plain.copy_selection(&[]).unwrap(), None, "nothing selected by default");
        assert_eq!(plain.selection_timing(), SelectionTiming::AtPress);
        let selected = FakeInjector::paste().with_selection("选中").after_key_up();
        assert_eq!(selected.copy_selection(&[Modifier::Alt]).unwrap().as_deref(), Some("选中"));
        assert_eq!(selected.copies(), vec![vec![Modifier::Alt]]);
        assert_eq!(selected.selection_timing(), SelectionTiming::AfterKeyUp);
        let broken = FakeInjector::paste().with_selection_error(DictationError::Selection("no tool".into()));
        assert_eq!(broken.copy_selection(&[]).unwrap_err(), DictationError::Selection("no tool".into()));
        let copy_gated = Arc::new(FakeInjector::paste().with_selection("x").copy_gated());
        let worker = {
            let g = copy_gated.clone();
            std::thread::spawn(move || g.copy_selection(&[]))
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while copy_gated.copies_waiting() == 0 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(copy_gated.copies_waiting(), 1);
        assert!(copy_gated.copies().is_empty(), "not recorded until the gate opens");
        copy_gated.release_copies(1);
        assert_eq!(worker.join().unwrap().unwrap().as_deref(), Some("x"));
        assert_eq!(FakeInjector::paste().copies_waiting(), 0);
        FakeInjector::paste().release_copies(1);

        let p = ports();
        let (t, r) = (p.factory)(&crate::engines::ResolvedEngines::resolve(&Default::default(), &Default::default(), &crate::engines::BuiltIn::EMPTY));
        assert!(r.is_none());
        assert!(p.streaming.is_none() && p.models.is_none() && p.probe.is_none());
        assert_eq!(t.transcribe(&rec.wav, None, &[]).await.unwrap().text, FAKE_TRANSCRIPT);
        assert!(format!("{p:?}").contains("DictationPorts"));
        assert_eq!(speech_recording(0).wav.len(), 44);
        assert_eq!(silent_recording(10).wav.len(), 44 + 320);
        let live = ports_live(Arc::new(FakeStreaming::script()));
        assert!(live.streaming.is_some());
        let library = live.models.as_ref().unwrap().scan();
        assert_eq!(library.len(), 3);
        let streaming = library.iter().find(|m| m.id == FAKE_STREAMING_MODEL_ID).unwrap();
        assert!(streaming.is_streaming() && streaming.state.is_installed());
        assert!(library.iter().filter(|m| !m.is_streaming()).all(|m| m.capabilities == ["offline"] && !m.state.is_installed()));

        // docs/dictation.md §36: Home Assistant's stand-in.
        use crate::home::{HomeAnswerKind, HomeAssistant, HomeConnection, HomeError, HomeFailure, HomeInfo, HomeNames, HomeOutcome, HomeRequest, HomeRun};
        let connection = HomeConnection { url: "http://192.168.1.20:8123".into(), token: "token".into(), pipeline: Some("01hx".into()) };
        let request = |text: &str| HomeRequest { text: text.into(), conversation_id: None, pipeline: Some("01hx".into()) };
        // A take nobody cancelled lets its command out.
        let send = || true;
        let answered = |run: HomeRun| -> HomeOutcome {
            match run {
                HomeRun::Answered(outcome) => outcome,
                HomeRun::Cancelled => panic!("called off although the take let it out"),
            }
        };
        let done = FakeHome::action_done("已打开客厅灯");
        let outcome = answered(done.run_intent(&connection, &request("打开客厅灯"), &send).await.unwrap());
        assert_eq!((outcome.answer.kind, outcome.answer.speech.as_deref()), (HomeAnswerKind::ActionDone, Some("已打开客厅灯")));
        assert!(outcome.answer.success.is_empty() && outcome.answer.failed.is_empty() && !outcome.answer.continue_conversation);
        assert_eq!((outcome.conversation_id.as_deref(), outcome.latency_ms), (Some(FAKE_CONVERSATION_ID), FAKE_LATENCY_MS));
        assert_eq!(done.requests(), vec![request("打开客厅灯")]);
        assert_eq!(done.connections(), vec![connection.clone()]);
        assert_eq!(done.probe(&connection).await.unwrap(), HomeInfo { version: Some(FAKE_HOME_VERSION.into()), ..HomeInfo::default() });
        assert_eq!(done.names(&connection).await.unwrap(), HomeNames::default());
        assert_eq!((done.probes(), done.name_reads()), (vec![connection.clone()], vec![connection.clone()]));
        assert!(format!("{done:?}").contains("requests: 1"));
        let asked = FakeHome::query_answer("23 度").with_conversation(None);
        let outcome = answered(asked.run_intent(&connection, &request("客厅温度是多少"), &send).await.unwrap());
        assert_eq!((outcome.answer.kind, outcome.conversation_id), (HomeAnswerKind::QueryAnswer, None));
        let refused = FakeHome::error_answer("no_valid_targets", "没有找到书房灯");
        let outcome = answered(refused.run_intent(&connection, &request("打开书房灯"), &send).await.unwrap());
        assert_eq!(outcome.answer.kind, HomeAnswerKind::Error { code: "no_valid_targets".into() });
        let answer = home_answer(HomeAnswerKind::Unknown, "要打开吗？");
        assert_eq!(answered(FakeHome::answering(answer.clone()).run_intent(&connection, &request("x"), &send).await.unwrap()).answer, answer);
        let names = HomeNames { areas: vec![crate::home::HomeArea { name: "客厅".into(), aliases: Vec::new() }], ..HomeNames::default() };
        let named = FakeHome::action_done("好").with_names(names.clone()).with_probe(Ok(HomeInfo::default()));
        assert_eq!(named.names(&connection).await.unwrap(), names);
        assert_eq!(named.probe(&connection).await.unwrap(), HomeInfo::default());
        let unnamed = FakeHome::action_done("好").names_failing(HomeError::new(HomeFailure::Protocol));
        assert_eq!(unnamed.names(&connection).await.unwrap_err().failure, HomeFailure::Protocol);
        unnamed.set_names(Ok(names.clone()));
        assert_eq!(unnamed.names(&connection).await.unwrap(), names, "the registries changed");
        let down = FakeHome::failing(HomeError::new(HomeFailure::Unreachable));
        assert_eq!(down.run_intent(&connection, &request("x"), &send).await.unwrap_err().failure, HomeFailure::Unreachable);
        assert_eq!(down.probe(&connection).await.unwrap_err().failure, HomeFailure::Unreachable);
        assert_eq!(down.names(&connection).await.unwrap_err().failure, HomeFailure::Unreachable);
        assert_eq!(down.requests().len(), 1, "a failed request is recorded too");
        // Slow, hanging and held: a hanging one answers nothing, ever; a held one waits for a permit.
        let slow = FakeHome::action_done("好").slow(Duration::from_millis(20));
        let started = std::time::Instant::now();
        slow.run_intent(&connection, &request("x"), &send).await.unwrap();
        slow.probe(&connection).await.unwrap();
        assert!(started.elapsed() >= Duration::from_millis(40), "each call waited out the delay");
        // Connecting and signing in first, then the question: a command called off is not sent.
        let shy = FakeHome::action_done("好").slow_to_connect(Duration::from_millis(20));
        let asks = AtomicUsize::new(0);
        let cancelled = || {
            asks.fetch_add(1, Ordering::SeqCst);
            false
        };
        let started = std::time::Instant::now();
        assert_eq!(shy.run_intent(&connection, &request("x"), &cancelled).await.unwrap(), HomeRun::Cancelled);
        assert!(started.elapsed() >= Duration::from_millis(20), "it connected and signed in first");
        assert_eq!((asks.load(Ordering::SeqCst), shy.called_off(), shy.requests().len()), (1, 1, 0), "asked once, called off, nothing sent");
        answered(shy.run_intent(&connection, &request("y"), &send).await.unwrap());
        assert_eq!((shy.called_off(), shy.requests()), (1, vec![request("y")]), "let out, it is sent");
        // While it connects nothing has gone out; a call dropped then (its take cancelled) is gone.
        let distant = Arc::new(FakeHome::action_done("好").slow_to_connect(Duration::from_secs(60)));
        let call = {
            let (distant, connection) = (distant.clone(), connection.clone());
            tokio::spawn(async move { distant.run_intent(&connection, &request("z"), &|| true).await })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while distant.connecting() == 0 && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        assert_eq!((distant.connecting(), distant.requests().len()), (1, 0), "connecting: nothing out yet");
        call.abort();
        assert!(call.await.unwrap_err().is_cancelled());
        assert_eq!((distant.connecting(), distant.called_off(), distant.requests().len()), (0, 0, 0), "dropped while connecting: never asked, never sent");
        let hung = FakeHome::never();
        let quick = Duration::from_millis(30);
        assert!(tokio::time::timeout(quick, hung.run_intent(&connection, &request("x"), &send)).await.is_err());
        assert!(tokio::time::timeout(quick, hung.probe(&connection)).await.is_err());
        assert!(tokio::time::timeout(quick, hung.names(&connection)).await.is_err());
        assert_eq!((hung.requests().len(), hung.probes().len(), hung.name_reads().len()), (1, 1, 1));
        let held = Arc::new(FakeHome::action_done("好").held());
        let call = {
            let (held, connection) = (held.clone(), connection.clone());
            tokio::spawn(async move { held.run_intent(&connection, &request("x"), &|| true).await })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while held.waiting() == 0 && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        assert_eq!((held.waiting(), held.requests().len()), (1, 1), "recorded, and held at the gate");
        held.release(1);
        assert!(call.await.unwrap().is_ok());
        assert_eq!(held.waiting(), 0);
        let free = FakeHome::action_done("好");
        free.release(1);
        free.release_names(1);
        assert_eq!((free.waiting(), free.names_waiting()), (0, 0), "nothing to hold without a gate");
        let holding = Arc::new(FakeHome::action_done("好").with_names(names.clone()).holding_names());
        let sync = {
            let (holding, connection) = (holding.clone(), connection.clone());
            tokio::spawn(async move { holding.names(&connection).await })
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while holding.names_waiting() == 0 && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        assert_eq!(holding.names_waiting(), 1);
        holding.set_names(Ok(HomeNames::default()));
        holding.release_names(1);
        assert_eq!(sync.await.unwrap().unwrap(), names, "the names of when it asked");
        assert_eq!(holding.names_waiting(), 0);
    }

    /// The scripted streaming session: one word per 100 ms chunk, an endpoint after the fourth,
    /// the tail after flushing; open failures and mid-stream errors on request.
    #[test]
    fn fake_streaming_follows_its_script() {
        let fake = FakeStreaming::script();
        fake.warm();
        assert_eq!(fake.warms(), 1);
        let mut s = fake.open(Some("zh")).unwrap();
        assert_eq!(fake.opens(), 1);
        assert_eq!(s.poll(), StreamEvent::Idle, "nothing before the first feed");
        let chunk = vec![0.1_f32; LIVE_CHUNK_SAMPLES];
        let mut events = Vec::new();
        for _ in 0..5 {
            s.feed(&chunk);
            loop {
                match s.poll() {
                    StreamEvent::Idle => break,
                    e => events.push(e),
                }
            }
        }
        assert_eq!(
            events,
            vec![
                StreamEvent::Partial { current: "你好".into() },
                StreamEvent::Partial { current: "你好，".into() },
                StreamEvent::Partial { current: "你好，世界".into() },
                StreamEvent::Endpoint { text: "你好，世界。".into(), start_ms: 0, end_ms: 400 },
                StreamEvent::Partial { current: "今天".into() },
            ]
        );
        let fin = s.finish().unwrap();
        assert_eq!(fin.committed, vec![Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 }]);
        assert_eq!(fin.tail, "今天");
        assert_eq!(fake.finishes(), 1);
        // Past the script the sentence stops growing; a session flushed right after an endpoint has no tail.
        let mut s = fake.open(None).unwrap();
        for _ in 0..10 {
            s.feed(&chunk);
        }
        while s.poll() != StreamEvent::Idle {}
        assert_eq!(s.finish().unwrap().tail, "今天天气");
        let mut s = FakeStreaming::words(vec!["a".into(), "b".into()], 2).open(None).unwrap();
        s.feed(&chunk);
        s.feed(&chunk);
        assert_eq!(s.poll(), StreamEvent::Partial { current: "a".into() });
        assert!(matches!(s.poll(), StreamEvent::Endpoint { text, .. } if text == "b"));
        assert_eq!(s.finish().unwrap().tail, "");
        assert_eq!(FakeStreaming::failing_open("模型未下载").open(None).err(), Some(DictationError::Asr("模型未下载".into())));
        let erroring = FakeStreaming::erroring_after(1);
        let mut s = erroring.open(None).unwrap();
        s.feed(&chunk);
        assert_eq!(s.poll(), StreamEvent::Partial { current: "你好".into() });
        s.feed(&chunk);
        assert_eq!(s.poll(), StreamEvent::Error("fake decoder failed".into()));
    }

    #[test]
    fn a_held_session_waits_before_its_word_until_released() {
        let fake = FakeStreaming::words(vec!["a".into(), "b".into()], 5).holding(1);
        let chunk = vec![0.1_f32; LIVE_CHUNK_SAMPLES];
        let mut s = fake.open(None).unwrap();
        s.feed(&chunk);
        assert_eq!(s.poll(), StreamEvent::Partial { current: "a".into() });
        let gate = fake.hold.as_ref().map(|(_, gate)| gate.clone()).unwrap();
        let feeding = std::thread::spawn(move || {
            s.feed(&chunk);
            s
        });
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while gate.waiting.load(Ordering::SeqCst) == 0 {
            assert!(std::time::Instant::now() < deadline, "the second feed waits before the held word");
            std::thread::sleep(Duration::from_millis(1));
        }
        fake.release_hold();
        let mut s = feeding.join().unwrap();
        assert_eq!(s.poll(), StreamEvent::Partial { current: "b".into() });
    }

    /// Regression (CI, 2026-09-30): a test failed while its gated injection was held and never
    /// released it; dropping the runtime waits for that blocking thread, so the run hung until
    /// the job's hour ran out. A held call now gives up with a panic after its limit.
    #[test]
    fn regression_a_held_call_nobody_releases_gives_up_instead_of_hanging() {
        let gate = Arc::new(Gate { limit: Duration::from_millis(50), ..Gate::default() });
        let (tx, rx) = std::sync::mpsc::channel();
        let held = gate.clone();
        std::thread::spawn(move || {
            let gave_up = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| held.pass())).is_err();
            let _ = tx.send(gave_up);
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Ok(true), "the held call gave up");
        // A released call still passes.
        gate.release(1);
        gate.pass();
    }
}

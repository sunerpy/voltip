//! Live preview from a recogniser that only takes whole recordings (docs/dictation.md §11.8). The
//! built-in service's Qwen3-ASR answers whole files and has no streaming endpoint, so what is being
//! said is sent to it again as it grows: every [`RedecodeParams::step`] of new audio, and at once
//! when the speaker takes a [`RedecodeParams::breath`]. Its latest answer is the preview
//! (`Partial`). Where answers take their time a second request goes out beside the first while the
//! two carry little audio ([`TOGETHER`]). This is the way Qwen3-ASR's own streaming works (the audio so far goes
//! in again), driven from the client against the endpoint every take already uses.
//!
//! What ends a piece depends on what the text is for:
//!
//! - The streaming output modes take their text from here. A pause, or a sentence
//!   [`RedecodeParams::longest`] long, closes the sentence: it is decoded once more, whole, and
//!   that answer is final for it (`Endpoint`). Without the preview
//!   ([`RedecodeStreaming::previewing`], 服务商的实时文字 off, §11.10) only the closed sentences and,
//!   at the end, the last one go out.
//! - A whole take only shows it: the take's transcriber decodes the recording in the end. The piece
//!   goes on across pauses, so every answer hears the words before it again and corrects them, as
//!   the final text will read. It is cut at a breath once [`RedecodeParams::settle`] long, or after a
//!   [`RedecodeParams::rest`]; the preview that covers it is its text and nothing more is sent.

use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::time::{Duration, Instant};

use super::ports::{
    DictationError, LIVE_SAMPLE_RATE_HZ, Receipt, Segment, StreamEvent, StreamFinal, StreamingSession, StreamingTranscriber, SwitchReason, Transcriber,
    Transcript,
};
use super::wav;
use crate::logged;
use crate::providers::ProviderId;
use crate::usage::{AsrCall, UsageOrigin};

/// Samples in the 20 ms frame the pause detector looks at.
const FRAME: usize = LIVE_SAMPLE_RATE_HZ as usize / 50;
/// New speech below which nothing is asked again: a click, the last breath of a word.
const FRESH: usize = 2 * FRAME;
/// Failures in a row that end a preview which is only shown.
const FAILURES: usize = 5;
/// The longest wait before a preview that failed is asked for again.
const RETRY: Duration = Duration::from_secs(2);
/// A sentence is sent again once it has grown by this part of itself, so a second of speech costs
/// the recogniser and the connection no more than this many seconds of audio.
const SHARE: usize = 20;
/// Audio two previews out at once may carry together. A longer sentence waits for its answer: over
/// a slow uplink the second would only hold up the first.
const TOGETHER: Duration = Duration::from_secs(8);
/// Samples a step of the decode thread takes (40 ms): what is said waits no longer than that for a
/// request that could carry it.
const CHUNK: usize = 2 * FRAME;

/// When the preview asks again, and when a sentence ends.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RedecodeParams {
    /// Speech heard in a sentence at its first preview: a syllable or so. Less holds no word yet.
    pub first: Duration,
    /// New audio in the sentence before it is decoded again. One longer than [`SHARE`] of these
    /// waits for that part of its length. After failures in a row the wait doubles, up to
    /// [`RETRY`].
    pub step: Duration,
    /// Silence after words the recogniser has not heard yet that sends them at once: they would
    /// otherwise show only when more is said.
    pub breath: Duration,
    /// Silence after speech that closes the sentence of a streaming take. At 0.8 s a thinking
    /// pause cut dictated sentences in two, each half recognised without the other; the last
    /// sentence goes out at the release anyway, so the wait after it stays the same.
    pub pause: Duration,
    /// A sentence this long is closed even without a pause, so no request grows without end.
    pub longest: Duration,
    /// Length from which a breath cuts the piece a whole take shows.
    pub settle: Duration,
    /// Silence that ends the piece a whole take shows, however short it is.
    pub rest: Duration,
    /// Silence kept before a sentence's first sound.
    pub pre_roll: Duration,
    /// RMS of a 20 ms frame (full scale = 1) that is speech in any room. In a quiet one less is
    /// enough, down to a quarter of it ([`Level`]).
    pub silence_rms: f32,
    /// How long a preview may take. What is said meanwhile waits, so a service that hardly answers
    /// would make the next request ever longer.
    pub preview_timeout: Duration,
    /// How long [`StreamingSession::finish`] waits for the sentences still being decoded.
    pub finish_timeout: Duration,
}

impl Default for RedecodeParams {
    fn default() -> Self {
        Self {
            first: Duration::from_millis(200),
            step: Duration::from_millis(240),
            breath: Duration::from_millis(240),
            pause: Duration::from_millis(1200),
            longest: Duration::from_secs(20),
            settle: Duration::from_secs(8),
            rest: Duration::from_secs(3),
            pre_roll: Duration::from_millis(300),
            silence_rms: 0.01,
            preview_timeout: Duration::from_secs(10),
            finish_timeout: Duration::from_secs(30),
        }
    }
}

fn samples(d: Duration) -> usize {
    usize::try_from(d.as_millis() * u128::from(LIVE_SAMPLE_RATE_HZ) / 1000).unwrap_or(usize::MAX)
}

fn ms(samples: usize) -> u64 {
    u64::try_from(samples).unwrap_or(u64::MAX) * 1000 / u64::from(LIVE_SAMPLE_RATE_HZ)
}

/// `text` without the mark that ends its last sentence: the recogniser ends whatever it is given
/// with one, and while the speaker goes on it would move with every answer.
fn unfinished(text: &str) -> &str {
    let without = text.strip_suffix(['。', '？', '！', '?', '!']).or_else(|| text.strip_suffix('.').filter(|rest| !rest.ends_with('.')));
    without.unwrap_or(text)
}

/// 16 kHz `f32` as the 16-bit WAV a recogniser takes.
fn wav_of(pcm: &[f32]) -> Vec<u8> {
    let pcm16: Vec<i16> = pcm.iter().map(|&x| (x.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16).collect();
    wav::encode_pcm16(&pcm16, LIVE_SAMPLE_RATE_HZ)
}

/// Tells speech from silence, frame by frame. A fixed level cut a quiet voice off: a speaker at
/// −46 dBFS was silence at −40 dBFS. The room is as loud as the quietest tenth of the last eight
/// seconds, and speech is three times that, and no more than 20 dB under the speaker's own voice
/// once that is known: people talking in the background are not the speaker going on. It stays
/// between a quarter of the given level and the level, so neither makes it deafer than the fixed
/// level was.
struct Level {
    ceiling: f32,
    threshold: f32,
    /// RMS of the frames at the ceiling or over it, added up, and how many they are.
    voice: (f32, usize),
    /// RMS of the latest frames, without those of digital silence (a muted or opening device).
    recent: VecDeque<f32>,
    /// Frames since `threshold` was worked out.
    since: usize,
    /// Frames in a row over `threshold`.
    run: usize,
}

impl Level {
    /// Frames `recent` holds: eight seconds.
    const RECENT: usize = 400;
    /// Frames before the first estimate.
    const FEWEST: usize = 10;
    /// Frames between two estimates.
    const EVERY: usize = 5;
    /// Frames in a row under the ceiling that are speech: a key or a chair is shorter.
    const RUN: usize = 3;
    /// Frames at the ceiling or over it that tell how loud the speaker is: the key that starts the
    /// recording is shorter.
    const VOICE: usize = 15;

    fn new(ceiling: f32) -> Self {
        Self { ceiling, threshold: ceiling, voice: (0.0, 0), recent: VecDeque::with_capacity(Self::RECENT), since: 0, run: 0 }
    }

    /// Whether the frame of `rms` is speech.
    fn speech(&mut self, rms: f32) -> bool {
        if rms > 0.0 {
            if self.recent.len() == Self::RECENT {
                self.recent.pop_front();
            }
            self.recent.push_back(rms);
            self.since += 1;
        }
        if self.since >= Self::EVERY && self.recent.len() >= Self::FEWEST {
            self.since = 0;
            let mut sorted: Vec<f32> = self.recent.iter().copied().collect();
            let (_, room, _) = sorted.select_nth_unstable_by(self.recent.len() / 10, f32::total_cmp);
            let (sum, frames) = self.voice;
            let voice = if frames < Self::VOICE { 0.0 } else { sum / frames as f32 };
            self.threshold = (*room * 3.0).max(voice / 10.0).clamp(self.ceiling / 4.0, self.ceiling);
        }
        if rms >= self.ceiling {
            self.run = Self::RUN;
            self.voice = (self.voice.0 + rms, self.voice.1 + 1);
        } else if rms >= self.threshold {
            self.run += 1;
        } else {
            self.run = 0;
        }
        self.run >= Self::RUN
    }
}

/// The streaming port over a whole-take [`Transcriber`]: one per take, with the take's glossary.
pub struct RedecodeStreaming {
    transcriber: Arc<dyn Transcriber>,
    glossary: Arc<Vec<String>>,
    params: RedecodeParams,
    flush: bool,
    previews: bool,
    origin: Option<UsageOrigin>,
}

impl std::fmt::Debug for RedecodeStreaming {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RedecodeStreaming")
            .field("params", &self.params)
            .field("glossary", &self.glossary.len())
            .field("flush", &self.flush)
            .field("previews", &self.previews)
            .finish_non_exhaustive()
    }
}

impl RedecodeStreaming {
    /// Preview with `transcriber`, hinted with `glossary` as the take is.
    pub fn new(transcriber: Arc<dyn Transcriber>, glossary: Vec<String>) -> Self {
        Self::with_params(transcriber, glossary, RedecodeParams::default())
    }

    /// [`RedecodeStreaming::new`] with other timings (tests).
    pub fn with_params(transcriber: Arc<dyn Transcriber>, glossary: Vec<String>, params: RedecodeParams) -> Self {
        Self { transcriber, glossary: Arc::new(glossary), params, flush: true, previews: true, origin: None }
    }

    /// Where the take comes from, for the usage record (docs/dictation.md §27).
    pub fn with_origin(mut self, origin: UsageOrigin) -> Self {
        self.origin = Some(origin);
        self
    }

    /// Whether [`StreamingSession::finish`] decodes what is left. The streaming output modes take
    /// their text from it; a whole take does not, since the take's transcriber decodes the same
    /// audio anyway: there the last preview is the tail and nothing more is sent.
    pub fn flushing(mut self, flush: bool) -> Self {
        self.flush = flush;
        self
    }

    /// Whether the growing sentence is decoded again for the pill (on by default). Off when the
    /// pill does not show the service's words (服务商的实时文字 off, docs/dictation.md §11.10):
    /// only the closed sentences and, at the end, the last one are sent, the streaming modes' text.
    pub fn previewing(mut self, previews: bool) -> Self {
        self.previews = previews;
        self
    }

    fn session(&self, rt: tokio::runtime::Handle, language: Option<&str>) -> RedecodeSession {
        RedecodeSession {
            rt,
            transcriber: self.transcriber.clone(),
            glossary: self.glossary.clone(),
            language: language.map(str::to_owned),
            params: self.params,
            flush: self.flush,
            previews: self.previews,
            origin: self.origin.clone(),
            fed: 0,
            frame_energy: 0.0,
            frame_len: 0,
            level: Level::new(self.params.silence_rms),
            current: Sentence::new(0, 0),
            next_id: 1,
            closing: VecDeque::new(),
            out: VecDeque::new(),
            events: VecDeque::new(),
            committed: Vec::new(),
            tail: String::new(),
            last_preview: String::new(),
            on_pill: String::new(),
            receipt: Receipt::default(),
            preview: Receipt::default(),
            failures: 0,
            in_doubt: false,
            failure: None,
        }
    }
}

impl StreamingTranscriber for RedecodeStreaming {
    fn open(&self, language: Option<&str>) -> Result<Box<dyn StreamingSession>, DictationError> {
        // The decode thread is a blocking task of the core's runtime: the requests go there.
        let rt = tokio::runtime::Handle::try_current().map_err(|_| DictationError::Asr("live preview: no runtime for the requests".into()))?;
        Ok(Box::new(self.session(rt, language)))
    }

    /// Nothing to load: the recogniser is a remote service.
    fn warm(&self) {}

    fn chunk_samples(&self) -> usize {
        CHUNK
    }
}

/// The sentence being spoken.
struct Sentence {
    id: u64,
    /// Stream sample of `samples[0]`.
    start: usize,
    samples: Vec<f32>,
    /// Speech has been heard.
    voiced: bool,
    /// Samples of silence at the end.
    silence: usize,
    /// `samples.len()` when it last went out for a preview; 0 before the first.
    sent: usize,
    /// Samples of speech since then.
    fresh: usize,
    /// It went out in the middle of speech: the rest of that word may be short.
    mid_word: bool,
    /// The last preview of it failed: a breath does not ask again, only a step does.
    failed: bool,
}

impl Sentence {
    fn new(id: u64, start: usize) -> Self {
        Self { id, start, samples: Vec::new(), voiced: false, silence: 0, sent: 0, fresh: 0, mid_word: false, failed: false }
    }

    /// Words may have been said since it last went out.
    fn unsent(&self) -> bool {
        self.fresh >= if self.mid_word { FRAME } else { FRESH }
    }
}

enum Job {
    /// A preview of the first `len` samples of sentence `sentence`; its answer is dropped once
    /// another sentence is current. With `cut` (a whole take's preview) the answer is the text of
    /// that much of the sentence and what came after it starts the next one.
    Preview { sentence: u64, len: usize, cut: Option<Cut> },
    /// A closed sentence's final decode; `last` is the one open when the take ended (the tail).
    Close { start_ms: u64, end_ms: u64, last: bool },
}

impl Job {
    /// Samples a preview carries.
    fn len(&self) -> usize {
        match self {
            Self::Preview { len, .. } => *len,
            Self::Close { .. } => 0,
        }
    }

    /// Nothing else goes out beside it: what follows depends on where it ends the sentence.
    fn alone(&self) -> bool {
        !matches!(self, Self::Preview { cut: None, .. })
    }
}

/// Where a sentence is cut.
#[derive(Clone, Copy)]
struct Cut {
    /// Its samples up to here.
    at: usize,
    /// Of which the silence at the end.
    silence: usize,
}

struct Running {
    job: Job,
    answer: mpsc::Receiver<Result<Transcript, DictationError>>,
    _request: Request,
}

/// A request out; it is called off once nobody waits for its answer.
struct Request(tokio::task::AbortHandle);

impl Drop for Request {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct RedecodeSession {
    rt: tokio::runtime::Handle,
    transcriber: Arc<dyn Transcriber>,
    glossary: Arc<Vec<String>>,
    language: Option<String>,
    params: RedecodeParams,
    flush: bool,
    /// [`RedecodeStreaming::previewing`].
    previews: bool,
    origin: Option<UsageOrigin>,
    /// Stream samples so far.
    fed: usize,
    frame_energy: f32,
    frame_len: usize,
    level: Level,
    current: Sentence,
    next_id: u64,
    /// Closed sentences waiting for their final decode, in order.
    closing: VecDeque<(Job, Vec<u8>)>,
    /// The requests out, in the order they went: one, or two previews of the same sentence.
    out: VecDeque<Running>,
    events: VecDeque<StreamEvent>,
    committed: Vec<Segment>,
    tail: String,
    /// The latest preview of the current sentence.
    last_preview: String,
    /// What the pill shows of it ([`unfinished`]).
    on_pill: String,
    /// Who wrote the last non-empty committed sentence or tail (docs/dictation.md §3.5, §3.14).
    receipt: Receipt,
    /// Who wrote `last_preview`.
    preview: Receipt,
    /// Previews in a row that failed.
    failures: usize,
    /// One failed while another was out, whose answer tells how the service is.
    in_doubt: bool,
    failure: Option<DictationError>,
}

impl RedecodeSession {
    /// The text is only shown (a whole take): one piece goes on across the pauses.
    fn only_shown(&self) -> bool {
        self.previews && !self.flush
    }

    fn on_frame(&mut self, rms: f32) {
        if self.level.speech(rms) {
            self.current.voiced = true;
            self.current.silence = 0;
            self.current.fresh += FRAME;
        } else {
            self.current.silence += FRAME;
        }
        if !self.current.voiced {
            // Silence before any speech: only the pre-roll is kept.
            let keep = samples(self.params.pre_roll);
            if self.current.samples.len() > keep {
                let drop = self.current.samples.len() - keep;
                self.current.samples.drain(..drop);
                self.current.start += drop;
            }
            return;
        }
        if self.only_shown() {
            return;
        }
        if self.current.silence >= samples(self.params.pause) || self.current.samples.len() >= samples(self.params.longest) {
            self.close_current(false);
        }
    }

    /// End the current sentence here; a voiced one waits for its final decode.
    fn close_current(&mut self, last: bool) {
        let next = Sentence::new(self.next_id, self.fed);
        self.next_id += 1;
        let done = std::mem::replace(&mut self.current, next);
        if !done.voiced {
            return;
        }
        let spoken = done.samples.len() - done.silence.min(done.samples.len());
        let job = Job::Close { start_ms: ms(done.start), end_ms: ms(done.start + spoken), last };
        self.closing.push_back((job, wav_of(&done.samples)));
    }

    /// Send what is due: a closed sentence once nothing else is out, else a preview of the current
    /// one once it has grown by a step or its speaker takes a breath.
    fn pump(&mut self) {
        // The previews still out are of the sentence that closed, or of one before it.
        if !self.closing.is_empty() {
            self.call_off_the_previews();
        }
        if self.failure.is_some() || self.out.iter().any(|running| running.job.alone()) {
            return;
        }
        if let Some((job, wav)) = self.closing.pop_front() {
            self.send(job, wav);
            return;
        }
        if !self.previews || !self.current.voiced {
            return;
        }
        let (only_shown, params, failures) = (self.only_shown(), self.params, self.failures);
        let s = &self.current;
        let len = s.samples.len();
        let breath = s.silence >= samples(params.breath);
        let settled = breath && len >= samples(params.settle);
        if !s.unsent() {
            // Everything said is on the pill, once nothing is out any more.
            if breath && self.out.is_empty() {
                self.show(false);
                if only_shown && (settled || self.current.silence >= samples(params.rest)) {
                    let cut = Cut { at: len, silence: self.current.silence };
                    self.cut_current(cut, String::new(), Receipt::default());
                }
            }
            return;
        }
        let step = samples(params.step).max(len / SHARE);
        let wait = if failures > 1 { (step << (failures - 1).min(4)).min(samples(RETRY)).max(step) } else { step };
        let grown = if s.sent == 0 { s.fresh >= samples(params.first) } else { len >= s.sent + wait };
        if !grown && !(breath && !s.failed) {
            return;
        }
        // A service that failed is not asked twice at once.
        let carried: usize = self.out.iter().map(|running| running.job.len()).sum();
        if self.out.len() > 1 || (!self.out.is_empty() && (failures > 0 || self.in_doubt || carried + len > samples(TOGETHER))) {
            return;
        }
        let cut = only_shown && (settled || len >= samples(params.longest));
        let cut = cut.then_some(Cut { at: len, silence: s.silence });
        let (job, wav) = (Job::Preview { sentence: s.id, len, cut }, wav_of(&s.samples));
        let s = &mut self.current;
        (s.sent, s.fresh, s.mid_word, s.failed) = (len, 0, s.silence == 0, false);
        self.send(job, wav);
    }

    /// Whatever the previews still out would answer is not needed any more.
    fn call_off_the_previews(&mut self) {
        self.out.retain(|running| matches!(running.job, Job::Close { .. }));
    }

    /// Put the latest preview on the pill, as far as it is finished while its speaker is `talking`.
    fn show(&mut self, talking: bool) {
        let text = if talking { unfinished(&self.last_preview) } else { &self.last_preview };
        if !text.is_empty() && text != self.on_pill {
            self.on_pill = text.to_owned();
            self.events.push_back(StreamEvent::Partial { current: self.on_pill.clone() });
        }
    }

    /// Cut the current sentence at `cut`: `text` (the last preview when it is empty) is what was
    /// said up to there, and the rest starts the next sentence, with the pre-roll before it.
    fn cut_current(&mut self, cut: Cut, text: String, by: Receipt) {
        let shown = std::mem::take(&mut self.last_preview);
        self.on_pill.clear();
        let (text, by) = if text.is_empty() { (shown, std::mem::take(&mut self.preview)) } else { (text, by) };
        let start = self.current.start;
        let at = cut.at - cut.silence.min(samples(self.params.pre_roll));
        let mut next = Sentence::new(self.next_id, start + at);
        self.next_id += 1;
        next.samples = self.current.samples.split_off(at);
        (next.fresh, next.voiced) = (self.current.fresh, self.current.fresh > 0);
        next.silence = self.current.silence.min(next.samples.len());
        self.current = next;
        if !text.is_empty() {
            self.receipt = by;
            let (start_ms, end_ms) = (ms(start), ms(start + cut.at - cut.silence));
            self.committed.push(Segment { text: text.clone(), refined: None, start_ms, end_ms });
            self.events.push_back(StreamEvent::Endpoint { text, start_ms, end_ms });
        }
    }

    fn send(&mut self, job: Job, wav: Vec<u8>) {
        let (tx, answer) = mpsc::channel();
        let (transcriber, glossary, language) = (self.transcriber.clone(), self.glossary.clone(), self.language.clone());
        // A closed sentence is the take's text when the session flushes (the streaming modes);
        // anything else only shows while recording (docs/dictation.md §27).
        let call = match job {
            Job::Close { .. } if self.flush => AsrCall::take(self.origin.clone()),
            _ => AsrCall::preview(self.origin.clone()),
        };
        let within = matches!(job, Job::Preview { .. }).then_some(self.params.preview_timeout);
        let request = self.rt.spawn(async move {
            let answer = transcriber.transcribe_as(&wav, language.as_deref(), &glossary, &call);
            let result = match within {
                Some(within) => tokio::time::timeout(within, answer)
                    .await
                    .unwrap_or_else(|_| Err(DictationError::Asr(format!("live preview: no answer within {within:?}")))),
                None => answer.await,
            };
            let _ = tx.send(result);
        });
        self.out.push_back(Running { job, answer, _request: Request(request.abort_handle()) });
    }

    fn settle(&mut self, job: Job, answer: Result<Transcript, DictationError>) {
        if answer.is_ok() {
            (self.failures, self.in_doubt) = (0, false);
        }
        match (job, answer) {
            (Job::Preview { sentence, .. }, Ok(_)) if sentence != self.current.id => {}
            (Job::Preview { cut: Some(cut), .. }, Ok(t)) => self.cut_current(cut, t.text.trim().to_owned(), t.receipt()),
            (Job::Preview { cut: None, .. }, Ok(t)) => {
                let text = t.text.trim();
                if !text.is_empty() {
                    self.last_preview = text.to_owned();
                    self.preview = t.receipt();
                    // Later words are still to be recognised: the mark would move on with them.
                    let more = !self.out.is_empty() || self.current.unsent();
                    self.show(more || self.current.silence < samples(self.params.breath));
                }
            }
            // A used-up quota that no fallback model took over ends the preview: asking on would
            // only be refused again (docs/dictation.md §27).
            (Job::Preview { .. }, Err(e)) if e.is_quota_exhausted() => self.fail(e),
            // A preview is only a preview: the next step asks again, a few times.
            (Job::Preview { sentence, len, cut }, Err(e)) => {
                tracing::debug!(failure = %logged::failure(&e), "live preview request failed");
                // A connection that broke took both along, and that is one failure: while another
                // one is out, its answer tells.
                self.in_doubt = !self.out.is_empty();
                self.failures += usize::from(!self.in_doubt);
                if self.only_shown() && self.failures >= FAILURES {
                    self.fail(e);
                } else if (sentence, len) == (self.current.id, self.current.sent) {
                    match cut {
                        // No request grows without end: what the pill shows of the piece stays.
                        Some(cut) if cut.at >= samples(self.params.longest) => self.cut_current(cut, String::new(), Receipt::default()),
                        _ => {
                            self.current.fresh = self.current.fresh.max(FRESH);
                            self.current.failed = true;
                        }
                    }
                }
            }
            (Job::Close { last: true, .. }, Ok(t)) => {
                self.tail = t.text.trim().to_owned();
                if !self.tail.is_empty() {
                    self.receipt = t.receipt();
                }
            }
            (Job::Close { start_ms, end_ms, last: false }, Ok(t)) => {
                self.last_preview.clear();
                self.on_pill.clear();
                let text = t.text.trim().to_owned();
                if !text.is_empty() {
                    self.receipt = t.receipt();
                    self.committed.push(Segment { text: text.clone(), refined: None, start_ms, end_ms });
                    self.events.push_back(StreamEvent::Endpoint { text, start_ms, end_ms });
                }
            }
            (Job::Close { .. }, Err(e)) => self.fail(e),
        }
    }

    fn fail(&mut self, error: DictationError) {
        if self.failure.is_none() {
            self.events.push_back(StreamEvent::Error(error.to_string()));
            self.failure = Some(error);
        }
    }
}

impl StreamingSession for RedecodeSession {
    fn feed(&mut self, pcm16k: &[f32]) {
        for &x in pcm16k {
            self.current.samples.push(x);
            self.fed += 1;
            self.frame_energy += x * x;
            self.frame_len += 1;
            if self.frame_len == FRAME {
                let rms = (self.frame_energy / FRAME as f32).sqrt();
                (self.frame_energy, self.frame_len) = (0.0, 0);
                self.on_frame(rms);
            }
        }
        self.pump();
    }

    /// The model behind the sentences committed so far (docs/dictation.md §3.5).
    fn model(&self) -> Option<String> {
        self.receipt.model.clone()
    }

    /// Whose model wrote them, and why a fallback model did (docs/dictation.md §3.14).
    fn served(&self) -> (Option<ProviderId>, Option<SwitchReason>) {
        (self.receipt.provider, self.receipt.fallback)
    }

    /// Whether their requests carried the glossary (docs/dictation.md §30.6).
    fn glossary_sent(&self) -> Option<bool> {
        self.receipt.glossary_sent
    }

    fn poll(&mut self) -> StreamEvent {
        // The newest first: with its answer the ones before it say nothing new.
        for at in (0..self.out.len()).rev() {
            match self.out[at].answer.try_recv() {
                Ok(answer) => {
                    let heard = answer.is_ok();
                    if let Some(Running { job, .. }) = self.out.remove(at) {
                        if heard {
                            self.out.drain(..at);
                        }
                        self.settle(job, answer);
                    }
                    self.pump();
                    break;
                }
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => {
                    self.out.clear();
                    self.fail(DictationError::Asr("live preview: the request was dropped".into()));
                    break;
                }
            }
        }
        self.events.pop_front().unwrap_or(StreamEvent::Idle)
    }

    fn finish(mut self: Box<Self>) -> Result<StreamFinal, DictationError> {
        if !self.flush {
            // A whole take: its transcriber has the audio; the preview so far is all there is.
            let receipt = if self.receipt.model.is_some() { std::mem::take(&mut self.receipt) } else { std::mem::take(&mut self.preview) };
            return Ok(StreamFinal {
                committed: std::mem::take(&mut self.committed),
                tail: std::mem::take(&mut self.last_preview),
                model: receipt.model,
                provider: receipt.provider,
                fallback: receipt.fallback,
                glossary_sent: receipt.glossary_sent,
                note: None,
            });
        }
        self.close_current(true);
        // A preview still out says less than the last sentence's own decode.
        self.call_off_the_previews();
        let deadline = Instant::now() + self.params.finish_timeout;
        loop {
            if let Some(error) = &self.failure {
                return Err(error.clone());
            }
            if self.out.is_empty() {
                match self.closing.pop_front() {
                    Some((job, wav)) => self.send(job, wav),
                    None => break,
                }
            }
            let Some(running) = self.out.front() else { break };
            match running.answer.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(answer) => {
                    if let Some(Running { job, .. }) = self.out.pop_front() {
                        self.settle(job, answer);
                    }
                }
                Err(RecvTimeoutError::Timeout) => return Err(DictationError::Asr(format!("flush: no answer within {:?}", self.params.finish_timeout))),
                Err(RecvTimeoutError::Disconnected) => return Err(DictationError::Asr("flush: the request was dropped".into())),
            }
        }
        // After the flush: its own requests may have recognised the last sentences.
        let receipt = std::mem::take(&mut self.receipt);
        Ok(StreamFinal {
            committed: std::mem::take(&mut self.committed),
            tail: std::mem::take(&mut self.tail),
            model: receipt.model,
            provider: receipt.provider,
            fallback: receipt.fallback,
            glossary_sent: receipt.glossary_sent,
            note: None,
        })
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use super::*;
    use crate::dictation::fakes::FakeTranscriber;
    use crate::providers::ServiceKind;

    /// `secs` of a 440 Hz tone at a third of full scale (speech to the pause detector).
    fn tone(secs: f32) -> Vec<f32> {
        (0..(secs * LIVE_SAMPLE_RATE_HZ as f32) as usize).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / LIVE_SAMPLE_RATE_HZ as f32).sin() / 3.0).collect()
    }

    fn quiet(secs: f32) -> Vec<f32> {
        vec![0.0; (secs * LIVE_SAMPLE_RATE_HZ as f32) as usize]
    }

    /// Previews a second apart, so a test's requests are easy to count.
    fn by_the_second() -> RedecodeParams {
        RedecodeParams { first: Duration::from_secs(1), step: Duration::from_secs(1), ..RedecodeParams::default() }
    }

    fn session(transcriber: &Arc<FakeTranscriber>, params: RedecodeParams) -> RedecodeSession {
        RedecodeStreaming::with_params(transcriber.clone(), vec!["Voltip".into()], params).session(tokio::runtime::Handle::current(), Some("zh"))
    }

    /// A whole take's preview.
    fn shown(transcriber: &Arc<FakeTranscriber>, params: RedecodeParams) -> RedecodeSession {
        RedecodeStreaming::with_params(transcriber.clone(), Vec::new(), params).flushing(false).session(tokio::runtime::Handle::current(), None)
    }

    fn busy(s: &RedecodeSession) -> bool {
        !s.out.is_empty() || !s.closing.is_empty()
    }

    /// Poll until nothing is out any more, collecting the events.
    fn settle(s: &mut RedecodeSession, events: &mut Vec<StreamEvent>) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match s.poll() {
                StreamEvent::Idle if !busy(s) => return,
                // An answer on its way: a short back-off, not a wait for anything in particular.
                StreamEvent::Idle => std::thread::sleep(Duration::from_millis(1)),
                event => events.push(event),
            }
            assert!(Instant::now() < deadline, "no answer within 10 s");
        }
    }

    /// Feed `pcm` in the decode thread's 100 ms chunks, letting every request a chunk starts come
    /// back before the next chunk, so what each one asks for is deterministic.
    fn drive(s: &mut RedecodeSession, pcm: &[f32], events: &mut Vec<StreamEvent>) {
        for chunk in pcm.chunks(1600) {
            s.feed(chunk);
            settle(s, events);
        }
    }

    /// Run `body` on a blocking thread of a runtime, as the core's decode thread is.
    async fn on_decode_thread<T: Send + 'static>(body: impl FnOnce() -> T + Send + 'static) -> T {
        tokio::task::spawn_blocking(body).await.unwrap()
    }

    /// docs/dictation.md §27: what each request is for. A preview is always `preview`; a closed
    /// sentence is the take's text (`take`) only when the session flushes (the streaming modes);
    /// a whole take, whose recogniser decodes the recording anyway, sends previews only. Every call
    /// names the take's origin.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn previews_and_closed_sentences_say_what_they_are_for() {
        use crate::usage::{AsrCall, UsageOrigin};
        let phone = UsageOrigin::Phone { name: "Pixel 8".into() };
        for flush in [true, false] {
            let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
            let (t, origin) = (transcriber.clone(), phone.clone());
            on_decode_thread(move || {
                let streaming = RedecodeStreaming::with_params(t, Vec::new(), by_the_second()).flushing(flush).with_origin(origin);
                let mut s = streaming.session(tokio::runtime::Handle::current(), None);
                let mut events = Vec::new();
                drive(&mut s, &tone(2.5), &mut events);
                drive(&mut s, &quiet(1.5), &mut events);
            })
            .await;
            let mut expected = vec![AsrCall::preview(Some(phone.clone())); 3];
            expected.extend(flush.then(|| AsrCall::take(Some(phone.clone()))));
            assert_eq!(transcriber.usage_calls(), expected, "flush {flush}: two previews and one at the pause, then the closed sentence");
        }
    }

    /// docs/dictation.md §27: the built-in service's day is used up. The preview stops asking (two
    /// refusals a second, for nothing); the take itself is the fallback chain's to recognise.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_used_up_quota_ends_the_preview_instead_of_asking_on() {
        let transcriber = Arc::new(FakeTranscriber::quota_until(9));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut s = session(&t, RedecodeParams::default());
            let mut events = Vec::new();
            drive(&mut s, &tone(4.0), &mut events);
            events
        })
        .await;
        assert_eq!(transcriber.calls(), 1, "asked once: {events:?}");
        assert!(matches!(&events[..], [StreamEvent::Error(e)] if e.contains("额度已用完")), "{events:?}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_sentence_is_decoded_again_as_it_grows_and_a_pause_closes_it() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let (events, fin) = on_decode_thread(move || {
            let mut s = session(&t, by_the_second());
            let mut events = Vec::new();
            // 0.5 s of silence (only the pre-roll is kept), 2.5 s of speech, 1.5 s of silence (past the
            // 1.2 s pause), 1.4 s more.
            drive(&mut s, &quiet(0.5), &mut events);
            drive(&mut s, &tone(2.5), &mut events);
            drive(&mut s, &quiet(1.5), &mut events);
            drive(&mut s, &tone(1.4), &mut events);
            (events, Box::new(s).finish().unwrap())
        })
        .await;
        // Every second of new audio went out once, one request at a time, and the rest of what was
        // said as the pause began; the pause closed the sentence with one more, whole decode.
        assert_eq!(
            events,
            [
                StreamEvent::Partial { current: "第1段".into() },
                StreamEvent::Partial { current: "第2段".into() },
                StreamEvent::Partial { current: "第3段。".into() },
                StreamEvent::Endpoint { text: "第4段。".into(), start_ms: 200, end_ms: 3000 },
                StreamEvent::Partial { current: "第5段".into() },
            ]
        );
        // The open sentence at the end is the tail; the closed one stays committed.
        assert_eq!(
            fin,
            StreamFinal {
                committed: vec![Segment { text: "第4段。".into(), refined: None, start_ms: 200, end_ms: 3000 }],
                tail: "第6段。".into(),
                model: None,
                provider: None,
                fallback: None,
                // docs/dictation.md §30.6: the session's glossary went with its requests.
                glossary_sent: Some(true),
                note: None,
            }
        );
        // The previews grew by a second from the pre-roll on, the last one as the pause began; the
        // close carried the sentence with its 1.2 s pause; the second sentence starts with the 0.3 s
        // of silence before it.
        assert_eq!(transcriber.durations_ms(), [1300, 2300, 3100, 4000, 1300, 1700]);
        assert!(transcriber.languages().iter().all(|l| l.as_deref() == Some("zh")));
        assert!(transcriber.glossaries().iter().all(|g| g == &["Voltip".to_owned()]));
    }

    /// docs/dictation.md §11.8, §11.10 (2026-11-23): with 服务商的实时文字 off the built-in service
    /// still writes a streaming take's text, without the preview requests: only a closed sentence
    /// and, at the end, the last one go out, each once and whole, as the take's text.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn without_previews_only_the_closed_sentences_are_sent() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let (events, fin) = on_decode_thread(move || {
            let streaming = RedecodeStreaming::with_params(t, vec!["Voltip".into()], RedecodeParams::default()).previewing(false);
            assert!(format!("{streaming:?}").contains("previews: false"));
            let mut s = streaming.session(tokio::runtime::Handle::current(), Some("zh"));
            let mut events = Vec::new();
            // The same take as the_sentence_is_decoded_again_as_it_grows_and_a_pause_closes_it.
            drive(&mut s, &quiet(0.5), &mut events);
            drive(&mut s, &tone(2.5), &mut events);
            drive(&mut s, &quiet(1.5), &mut events);
            drive(&mut s, &tone(1.4), &mut events);
            (events, Box::new(s).finish().unwrap())
        })
        .await;
        assert_eq!(events, [StreamEvent::Endpoint { text: "第1段。".into(), start_ms: 200, end_ms: 3000 }], "no preview while it was spoken");
        assert_eq!(fin.committed, vec![Segment { text: "第1段。".into(), refined: None, start_ms: 200, end_ms: 3000 }]);
        assert_eq!(fin.tail, "第2段。");
        // The closed sentence with its pause, then the last one, whole; both are the take's text.
        assert_eq!(transcriber.durations_ms(), [4000, 1700]);
        assert_eq!(transcriber.usage_calls(), [AsrCall::take(None), AsrCall::take(None)]);
    }

    /// A thinking pause of a second does not cut the sentence any more; a pause past 1.2 s does.
    /// Regression, 2026-11-23 (the user's request after 边说边识别 cut sentences in two at 0.8 s,
    /// each half recognised without the other): the pause was 0.8 s.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_one_second_pause_keeps_the_sentence_whole() {
        assert_eq!(RedecodeParams::default().pause, Duration::from_millis(1200));
        for (gap, closed) in [(1.0, false), (1.5, true)] {
            let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
            let t = transcriber.clone();
            let (events, fin) = on_decode_thread(move || {
                let streaming = RedecodeStreaming::new(t, Vec::new()).previewing(false);
                let mut s = streaming.session(tokio::runtime::Handle::current(), None);
                let mut events = Vec::new();
                drive(&mut s, &[tone(1.5), quiet(gap), tone(1.5)].concat(), &mut events);
                (events, Box::new(s).finish().unwrap())
            })
            .await;
            assert_eq!(!events.is_empty(), closed, "a {gap} s pause: {events:?}");
            assert_eq!(fin.committed.len(), usize::from(closed), "a {gap} s pause: {fin:?}");
            assert_eq!(transcriber.calls(), 1 + usize::from(closed), "a {gap} s pause");
        }
    }

    /// What lets a held answer go.
    type Answer = tokio::sync::oneshot::Sender<Result<Transcript, DictationError>>;

    /// Every call waits for the answer the test gives it, in any order. They stand in the order of
    /// their audio, which is the order they were sent in: of two sent at once either may get here
    /// first.
    #[derive(Default)]
    struct Asked(parking_lot::Mutex<Vec<(u64, Option<Answer>)>>);

    impl Asked {
        /// The audio of every call so far, in ms, once there are `n`.
        fn wait_for(&self, n: usize) -> Vec<u64> {
            let deadline = Instant::now() + Duration::from_secs(10);
            while self.0.lock().len() < n {
                assert!(Instant::now() < deadline, "call {n} never came");
                std::thread::sleep(Duration::from_millis(1));
            }
            self.0.lock().iter().map(|&(ms, _)| ms).collect()
        }

        /// Answer call `n` (1-based).
        fn answer(&self, n: usize, text: Result<&str, DictationError>) {
            let to = self.0.lock()[n - 1].1.take().expect("a call is answered once");
            let transcript = |text: &str| Transcript {
                text: text.into(),
                latency_ms: 0,
                model: None,
                backend_note: None,
                provider: None,
                fallback: None,
                glossary_sent: false,
            };
            to.send(text.map(transcript)).unwrap_or_else(|_| panic!("call {n} was called off"));
        }

        /// Wait until nobody waits for the answer of call `n`.
        fn wait_until_called_off(&self, n: usize) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !self.0.lock()[n - 1].1.as_ref().is_some_and(tokio::sync::oneshot::Sender::is_closed) {
                assert!(Instant::now() < deadline, "call {n} was never called off");
                std::thread::sleep(Duration::from_millis(1));
            }
        }
    }

    #[async_trait::async_trait]
    impl Transcriber for Asked {
        async fn transcribe(&self, wav: &[u8], _: Option<&str>, _: &[String]) -> Result<Transcript, DictationError> {
            let (tx, answer) = tokio::sync::oneshot::channel();
            let ms = wav::duration_ms(wav).unwrap();
            {
                let mut calls = self.0.lock();
                let at = calls.partition_point(|&(before, _)| before <= ms);
                calls.insert(at, (ms, Some(tx)));
            }
            answer.await.unwrap()
        }
    }

    /// The next event, waiting for the answer it takes.
    fn next(s: &mut RedecodeSession) -> StreamEvent {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match s.poll() {
                StreamEvent::Idle => assert!(Instant::now() < deadline, "no event within 10 s"),
                event => return event,
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Poll until call `n` was made; its audio in ms.
    fn asked_next(s: &mut RedecodeSession, asked: &Asked, n: usize) -> u64 {
        let deadline = Instant::now() + Duration::from_secs(10);
        while asked.0.lock().len() < n {
            assert_eq!(s.poll(), StreamEvent::Idle);
            assert!(Instant::now() < deadline, "call {n} never came");
            std::thread::sleep(Duration::from_millis(1));
        }
        asked.0.lock()[n - 1].0
    }

    /// Poll until `n` requests are out.
    fn wait_until_out(s: &mut RedecodeSession, n: usize) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while s.out.len() != n {
            assert_eq!(s.poll(), StreamEvent::Idle);
            assert!(Instant::now() < deadline, "{} requests out, not {n}", s.out.len());
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// The previews still out when their sentence closes say less than the sentence's own decode.
    /// They used to be waited for, which held the final text of the sentence back by as long.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_previews_of_a_closed_sentence_are_dropped() {
        let asked = Arc::new(Asked::default());
        on_decode_thread(move || {
            let mut s = RedecodeStreaming::with_params(asked.clone(), Vec::new(), by_the_second()).session(tokio::runtime::Handle::current(), None);
            tone(2.5).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!(asked.wait_for(2), [1000, 2000]);
            // The pause closes the sentence: its decode goes out at once.
            quiet(1.5).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!(asked.wait_for(3)[2], 3700);
            asked.wait_until_called_off(1);
            asked.wait_until_called_off(2);
            asked.answer(3, Ok("说完了。"));
            assert_eq!(next(&mut s), StreamEvent::Endpoint { text: "说完了。".into(), start_ms: 0, end_ms: 2500 });
            assert_eq!(s.poll(), StreamEvent::Idle);
            let fin = Box::new(s).finish().unwrap();
            assert_eq!((fin.committed.len(), fin.tail.as_str()), (1, ""), "nothing was said after the pause");
        })
        .await;
    }

    /// Where an answer takes longer than a step, one request at a time set the pace: at 0.6 s an
    /// answer the words shown were 1.1 s behind. Two go out while they carry little audio; the
    /// newest answer counts, whichever comes first.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_second_preview_goes_out_beside_the_first_while_the_sentence_is_short() {
        let asked = Arc::new(Asked::default());
        on_decode_thread(move || {
            let mut s =
                RedecodeStreaming::with_params(asked.clone(), Vec::new(), by_the_second()).flushing(false).session(tokio::runtime::Handle::current(), None);
            tone(3.0).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!((asked.wait_for(2), s.out.len()), (vec![1000, 2000], 2), "never three");
            asked.answer(2, Ok("两秒。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "两秒".into() });
            asked.wait_until_called_off(1);
            assert_eq!(asked.wait_for(3)[2], 3000, "what was said meanwhile follows at once");
            // Longer than that a sentence waits for its answer.
            tone(3.0).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!(asked.wait_for(4)[3], 4000);
            asked.answer(3, Ok("三秒。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "三秒".into() });
            assert_eq!(s.out.len(), 1, "four and six seconds are too much at once");
            asked.answer(4, Ok("四秒。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "四秒".into() });
            assert_eq!((asked.wait_for(5)[4], s.out.len()), (6000, 1));
        })
        .await;
    }

    /// A connection that breaks takes both previews along: that is one failure. After it the
    /// service is asked once at a time, about everything said, until it answers.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn two_previews_that_fail_together_are_one_failure() {
        let asked = Arc::new(Asked::default());
        on_decode_thread(move || {
            let lost = || DictationError::Asr("connection reset".into());
            let mut s =
                RedecodeStreaming::with_params(asked.clone(), Vec::new(), by_the_second()).flushing(false).session(tokio::runtime::Handle::current(), None);
            tone(2.0).chunks(1600).for_each(|chunk| s.feed(chunk));
            asked.wait_for(2);
            asked.answer(2, Err(lost()));
            wait_until_out(&mut s, 1);
            assert_eq!(s.failures, 0, "the first may still be answered");
            asked.answer(1, Err(lost()));
            wait_until_out(&mut s, 0);
            assert_eq!(s.failures, 1);
            tone(2.5).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!((asked.wait_for(3)[2], s.out.len()), (3000, 1), "one at a time");
            asked.answer(3, Ok("三秒。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "三秒".into() });
            assert_eq!((asked.wait_for(4)[3], s.failures), (4500, 0));
        })
        .await;
    }

    /// A service that refuses after more than a step had the next preview beside it by then, which
    /// was refused beside the one after: no failure was ever counted, and it was asked four times a
    /// second on and on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_service_that_refuses_late_is_asked_less_often_too() {
        let asked = Arc::new(Asked::default());
        on_decode_thread(move || {
            let busy = || DictationError::RateLimited { service: ServiceKind::Asr, detail: "busy".into(), retry_after_ms: None };
            let mut s =
                RedecodeStreaming::with_params(asked.clone(), Vec::new(), by_the_second()).flushing(false).session(tokio::runtime::Handle::current(), None);
            tone(2.0).chunks(1600).for_each(|chunk| s.feed(chunk));
            asked.wait_for(2);
            asked.answer(1, Err(busy()));
            wait_until_out(&mut s, 1);
            // Whether the service refuses is known once the other one is answered.
            tone(1.5).chunks(1600).for_each(|chunk| s.feed(chunk));
            assert_eq!((s.out.len(), s.failures), (1, 0), "nothing goes out beside it meanwhile");
            asked.answer(2, Err(busy()));
            // What was said meanwhile follows, alone.
            assert_eq!(asked_next(&mut s, &asked, 3), 3500);
            assert_eq!((s.out.len(), s.failures), (1, 1));
            asked.answer(3, Err(busy()));
            wait_until_out(&mut s, 0);
            assert_eq!(s.failures, 2);
        })
        .await;
    }

    /// An answer that comes back in a pause may be of the words before the last ones: its mark
    /// stood on the pill until the next answer moved it on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_the_mark_waits_for_the_answer_to_everything_said() {
        let asked = Arc::new(Asked::default());
        on_decode_thread(move || {
            let mut s =
                RedecodeStreaming::with_params(asked.clone(), Vec::new(), by_the_second()).flushing(false).session(tokio::runtime::Handle::current(), None);
            [tone(2.0), quiet(0.5)].concat().chunks(1600).for_each(|chunk| s.feed(chunk));
            asked.wait_for(2);
            asked.answer(1, Ok("今天。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "今天".into() });
            asked.answer(2, Ok("今天天气很好。"));
            assert_eq!(next(&mut s), StreamEvent::Partial { current: "今天天气很好。".into() });
        })
        .await;
    }

    /// The recogniser ends whatever it is given as a sentence, with a mark that moved with every
    /// answer: 「如果有问？」 stood there while 「如果有问题」 was being said.
    /// It shows once the speaker pauses, without asking again when nothing was said since.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_mark_that_ends_a_preview_waits_for_the_pause() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut shown(&t, by_the_second()), &[tone(1.0), quiet(0.4)].concat(), &mut events);
            events
        })
        .await;
        let shown = |text: &str| StreamEvent::Partial { current: text.into() };
        assert_eq!((events, transcriber.calls()), (vec![shown("第1段"), shown("第1段。")], 1));
        for (text, without) in [
            ("开会。", "开会"),
            ("Done.", "Done"),
            ("如果有问？", "如果有问"),
            ("Really?", "Really"),
            ("wait...", "wait..."),
            ("3.5", "3.5"),
            ("先看，", "先看，"),
            ("。", ""),
            ("", ""),
        ] {
            assert_eq!(unfinished(text), without);
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_preview_is_asked_again_and_a_failed_close_ends_the_session() {
        // Call 1 (the first preview) fails: nothing is shown, the next step asks again.
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[1], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut s = session(&t, by_the_second());
            let mut events = Vec::new();
            drive(&mut s, &tone(2.0), &mut events);
            events
        })
        .await;
        assert_eq!(events, [StreamEvent::Partial { current: "第2段".into() }]);
        // Call 2 (the close) fails: the session reports it once and the flush fails too.
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[2], Duration::ZERO));
        let t = transcriber.clone();
        let (events, fin) = on_decode_thread(move || {
            let mut s = session(&t, by_the_second());
            let mut events = Vec::new();
            drive(&mut s, &[tone(1.0), quiet(1.5), tone(1.0)].concat(), &mut events);
            (events, Box::new(s).finish())
        })
        .await;
        assert_eq!(
            events,
            [
                StreamEvent::Partial { current: "第1段".into() },
                StreamEvent::Partial { current: "第1段。".into() },
                StreamEvent::Error("asr: fake failure of call 2".into())
            ]
        );
        assert_eq!(fin, Err(DictationError::Asr("fake failure of call 2".into())));
        assert_eq!(transcriber.calls(), 2, "nothing more goes out after the failure");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_sentence_without_a_pause_is_closed_at_its_longest_and_the_flush_waits_its_turn() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let params = RedecodeParams { first: Duration::from_secs(10), longest: Duration::from_secs(2), ..RedecodeParams::default() };
        let t = transcriber.clone();
        let (events, fin) = on_decode_thread(move || {
            let mut s = session(&t, params);
            let mut events = Vec::new();
            drive(&mut s, &tone(5.0), &mut events);
            (events, Box::new(s).finish().unwrap())
        })
        .await;
        assert_eq!(
            events,
            [
                StreamEvent::Endpoint { text: "第1段。".into(), start_ms: 0, end_ms: 2000 },
                StreamEvent::Endpoint { text: "第2段。".into(), start_ms: 2000, end_ms: 4000 },
            ]
        );
        assert_eq!(fin.tail, "第3段。");
        assert_eq!(transcriber.durations_ms(), [2000, 2000, 1000]);
        // A flush whose answer does not come in time fails, which degrades the preview.
        let slow = Arc::new(FakeTranscriber::slow("迟到。", Duration::from_secs(5)));
        let params = RedecodeParams { finish_timeout: Duration::from_millis(100), ..RedecodeParams::default() };
        let late = on_decode_thread(move || {
            let mut s = session(&slow, params);
            s.feed(&tone(0.5));
            Box::new(s).finish()
        })
        .await;
        assert_eq!(late, Err(DictationError::Asr("flush: no answer within 100ms".into())));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn without_the_flush_the_last_preview_is_the_tail_and_nothing_more_goes_out() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let fin = on_decode_thread(move || {
            let mut s = shown(&t, by_the_second());
            drive(&mut s, &tone(1.5), &mut Vec::new());
            Box::new(s).finish().unwrap()
        })
        .await;
        assert_eq!(
            fin,
            StreamFinal {
                committed: Vec::new(), tail: "第1段。".into(), model: None, provider: None, fallback: None, glossary_sent: Some(false), note: None
            }
        );
        assert_eq!(transcriber.durations_ms(), [1000], "the preview only");
    }

    /// `secs` of a 440 Hz tone whose 20 ms frames have the RMS `rms`, over a room as loud as `room`.
    fn voice(secs: f32, rms: f32, room: f32) -> Vec<f32> {
        let sine = |i: usize, hz: f32| (i as f32 * hz * std::f32::consts::TAU / LIVE_SAMPLE_RATE_HZ as f32).sin() * std::f32::consts::SQRT_2;
        (0..(secs * LIVE_SAMPLE_RATE_HZ as f32) as usize).map(|i| sine(i, 440.0) * rms + sine(i, 150.0) * room).collect()
    }

    /// The words before a short pause used to stay unshown until the pause had lasted 1.2 s and
    /// the sentence was closed: no preview went out in a pause. In a log of four takes they came
    /// about 1.5 s after they were said.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_the_words_before_a_short_pause_are_sent_at_once() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        on_decode_thread(move || drive(&mut session(&t, RedecodeParams::default()), &[tone(1.6), quiet(0.4)].concat(), &mut Vec::new())).await;
        let last = transcriber.durations_ms().last().copied();
        assert!(last.is_some_and(|ms| ms >= 1600), "all that was said went out within 0.4 s of the pause: {:?}", transcriber.durations_ms());
    }

    /// The first words took 1.3 s of a sentence with its pre-roll: a short one (「你好」, 0.6 s) was
    /// first shown when its pause closed it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_short_first_sentence_shows_without_waiting_for_its_pause() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut session(&t, RedecodeParams::default()), &[quiet(0.5), tone(0.6)].concat(), &mut events);
            events
        })
        .await;
        let shown = |text: &str| StreamEvent::Partial { current: text.into() };
        assert_eq!(events, [shown("第1段"), shown("第2段")]);
    }

    /// A voice at −46 dBFS in a quiet room was silence to the fixed level of −40 dBFS: its words
    /// never reached the preview, and louder speech before it was cut off there.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_quiet_voice_is_not_silence() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        on_decode_thread(move || {
            drive(&mut session(&t, RedecodeParams::default()), &[voice(0.5, 0.0, 0.0005), voice(1.5, 0.005, 0.0005)].concat(), &mut Vec::new())
        })
        .await;
        assert!(transcriber.calls() >= 1, "a quiet voice is heard");
    }

    /// A whole take's preview was cut at every pause, each piece recognised without the others and
    /// never again: what it showed differed from the text of the take. It goes on as one now, so
    /// what was said before a pause is recognised again with what comes after it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_whole_takes_preview_is_recognised_again_across_a_pause() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut shown(&t, RedecodeParams::default()), &[tone(2.0), quiet(1.5), tone(2.0)].concat(), &mut events);
            events
        })
        .await;
        assert!(events.iter().all(|e| matches!(e, StreamEvent::Partial { .. })), "nothing is closed yet: {events:?}");
        let sent = transcriber.durations_ms();
        assert!(sent.last().is_some_and(|&ms| ms > 5000), "the last request carries both sides of the pause: {sent:?}");
    }

    /// A piece long enough is cut at a breath: the preview sent there is its text, and what was said
    /// while that was out starts the next piece, after 0.3 s of the silence between them.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_long_piece_of_a_whole_takes_preview_is_cut_at_a_breath_and_loses_nothing() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let (events, fin) = on_decode_thread(move || {
            let mut s = shown(&t, RedecodeParams { first: Duration::from_secs(4), settle: Duration::from_secs(3), ..RedecodeParams::default() });
            let mut events = Vec::new();
            s.feed(&[tone(3.5), quiet(0.3)].concat());
            // The answer is taken only after 1.2 s more.
            s.feed(&tone(1.2));
            settle(&mut s, &mut events);
            drive(&mut s, &[tone(0.4), quiet(0.3)].concat(), &mut events);
            (events, Box::new(s).finish().unwrap())
        })
        .await;
        assert_eq!(
            events,
            [StreamEvent::Endpoint { text: "第1段。".into(), start_ms: 0, end_ms: 3500 }, StreamEvent::Partial { current: "第2段。".into() }],
            "{:?}",
            transcriber.durations_ms()
        );
        assert_eq!(transcriber.durations_ms(), [3800, 300 + 1600 + 300], "the pre-roll, what was said since the cut, the breath");
        assert_eq!((fin.committed.len(), fin.tail.as_str()), (1, "第2段。"));
        assert!(transcriber.usage_calls().iter().all(|call| *call == AsrCall::preview(None)), "nothing of it counts as a take");
    }

    /// A rest ends the piece whatever its length; the pill shows all of it already, so nothing is
    /// asked. A sound that was recognised as nothing leaves nothing behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_rest_ends_a_whole_takes_piece_without_another_request() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut shown(&t, by_the_second()), &[tone(1.5), quiet(3.2), tone(1.0)].concat(), &mut events);
            events
        })
        .await;
        assert_eq!(
            events,
            [
                StreamEvent::Partial { current: "第1段".into() },
                StreamEvent::Partial { current: "第2段。".into() },
                StreamEvent::Endpoint { text: "第2段。".into(), start_ms: 0, end_ms: 1500 },
                StreamEvent::Partial { current: "第3段".into() },
            ]
        );
        assert_eq!(transcriber.durations_ms(), [1000, 1800, 1300]);
        let click = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = click.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut shown(&t, RedecodeParams::default()), &[quiet(0.5), tone(0.02), quiet(3.5)].concat(), &mut events);
            events
        })
        .await;
        assert_eq!((events, click.calls()), (Vec::new(), 0), "a key pressed while nobody speaks");
    }

    /// The pause may begin before the piece is long enough: it is cut once it is, and what follows
    /// is not recognised together with all of it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_piece_that_grows_long_enough_in_a_pause_is_cut_there() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            let params = RedecodeParams { settle: Duration::from_secs(3), ..by_the_second() };
            drive(&mut shown(&t, params), &[tone(2.5), quiet(1.0), tone(1.0)].concat(), &mut events);
            events
        })
        .await;
        assert!(events.contains(&StreamEvent::Endpoint { text: "第3段。".into(), start_ms: 0, end_ms: 2500 }), "{events:?}");
        assert_eq!(transcriber.durations_ms(), [1000, 2000, 2800, 1300], "the next piece starts anew, a second of speech after its pre-roll");
    }

    /// The longer the piece, the further apart its previews, up to twice the step: a preview is the
    /// whole piece again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_long_piece_is_asked_about_less_often() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        on_decode_thread(move || {
            let mut s = shown(&t, RedecodeParams::default());
            for chunk in tone(12.0).chunks(CHUNK) {
                s.feed(chunk);
                settle(&mut s, &mut Vec::new());
            }
        })
        .await;
        let sent = transcriber.durations_ms();
        let steps: Vec<u64> = sent.windows(2).map(|w| w[1] - w[0]).collect();
        assert_eq!((sent[0], steps[0]), (200, 240), "{sent:?}");
        assert!(steps.is_sorted() && steps.last() == Some(&600), "a twentieth of its length: {sent:?}");
    }

    /// A service that fails is asked again as more is said, not again and again while the speaker
    /// is silent.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_preview_that_failed_at_a_breath_waits_for_the_next_step() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[1], Duration::ZERO));
        let t = transcriber.clone();
        on_decode_thread(move || drive(&mut shown(&t, by_the_second()), &[tone(0.6), quiet(1.6)].concat(), &mut Vec::new())).await;
        assert_eq!(transcriber.durations_ms(), [900, 1900], "at the breath, then a second later");
    }

    /// The first call is never answered, the others at once; and whether the first was called off.
    #[derive(Default)]
    struct FirstCallHangs {
        calls: AtomicUsize,
        called_off: Arc<AtomicBool>,
    }

    impl FirstCallHangs {
        fn wait_for_the_first_call(&self) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while self.calls.load(Ordering::SeqCst) == 0 {
                assert!(Instant::now() < deadline, "the preview never went out");
                std::thread::sleep(Duration::from_millis(1));
            }
        }

        async fn wait_until_called_off(&self) {
            tokio::time::timeout(Duration::from_secs(10), async {
                while !self.called_off.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
            })
            .await
            .expect("the preview was called off");
        }
    }

    struct SetOnDrop(Arc<AtomicBool>);

    impl Drop for SetOnDrop {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    #[async_trait::async_trait]
    impl Transcriber for FirstCallHangs {
        async fn transcribe(&self, wav: &[u8], _: Option<&str>, _: &[String]) -> Result<Transcript, DictationError> {
            if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
                let _called_off = SetOnDrop(self.called_off.clone());
                std::future::pending::<()>().await;
            }
            FakeTranscriber::ok("说完了。").transcribe(wav, None, &[]).await
        }
    }

    /// A service that keeps failing while a whole take's preview runs: each failed request was
    /// followed by a longer one with everything said so far, for as long as the take lasted.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_failing_service_does_not_get_ever_longer_requests() {
        let params = RedecodeParams { longest: Duration::from_secs(4), ..by_the_second() };
        // The requests that would cut the piece fail.
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[4, 5, 6], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut events = Vec::new();
            drive(&mut shown(&t, params), &tone(10.0), &mut events);
            events
        })
        .await;
        let sent = transcriber.durations_ms();
        assert!(sent.len() > 6 && sent.iter().all(|&ms| ms <= 5000), "{sent:?}");
        // What the pill showed of the piece stays.
        assert!(events.contains(&StreamEvent::Endpoint { text: "第3段。".into(), start_ms: 0, end_ms: 4000 }), "{events:?}");
    }

    /// A preview nobody sees is not asked for until the end of the take: after a few failures in a
    /// row it is over. The streaming modes take their text from the session, which goes on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_preview_that_only_fails_ends() {
        for flush in [false, true] {
            let failing: Vec<usize> = (1..=60).collect();
            let transcriber = Arc::new(FakeTranscriber::numbered(0, &failing, Duration::ZERO));
            let t = transcriber.clone();
            let events = on_decode_thread(move || {
                let streaming = RedecodeStreaming::with_params(t, Vec::new(), by_the_second()).flushing(flush);
                let mut events = Vec::new();
                drive(&mut streaming.session(tokio::runtime::Handle::current(), None), &tone(15.0), &mut events);
                events
            })
            .await;
            if flush {
                assert_eq!((events, transcriber.calls() > 5), (Vec::new(), true));
            } else {
                assert_eq!(transcriber.calls(), 5, "{events:?}");
                assert!(matches!(&events[..], [StreamEvent::Error(_)]), "{events:?}");
            }
        }
    }

    /// A request that is never answered kept the preview still for as long as the client waits.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_preview_without_an_answer_is_given_up() {
        let transcriber = Arc::new(FirstCallHangs::default());
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let params = RedecodeParams { preview_timeout: Duration::from_millis(50), ..by_the_second() };
            let mut s = RedecodeStreaming::with_params(t, Vec::new(), params).flushing(false).session(tokio::runtime::Handle::current(), None);
            let mut events = Vec::new();
            drive(&mut s, &tone(2.0), &mut events);
            events
        })
        .await;
        assert_eq!(events, [StreamEvent::Partial { current: "说完了".into() }]);
    }

    /// People talking behind the speaker, 28 dB under them, were speech to the level that follows
    /// the room: the sentence went on until its longest instead of ending at the pause.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_voices_in_the_background_do_not_keep_a_sentence_open() {
        let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
        let t = transcriber.clone();
        let events = on_decode_thread(move || {
            let mut s = RedecodeStreaming::new(t, Vec::new()).previewing(false).session(tokio::runtime::Handle::current(), None);
            let behind = [voice(0.2, 0.004, 0.0005), voice(0.1, 0.0, 0.0005)].concat().repeat(6);
            let mut events = Vec::new();
            drive(&mut s, &[voice(0.5, 0.0, 0.0005), voice(2.0, 0.1, 0.0005), behind].concat(), &mut events);
            events
        })
        .await;
        assert!(matches!(&events[..], [StreamEvent::Endpoint { end_ms: 2500, .. }]), "{events:?}");
    }

    /// At the release the last sentence goes out at once: the preview still out is called off, not
    /// waited for. A take that ends without the flush, or is cancelled, calls it off too.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_flush_does_not_wait_for_a_preview() {
        for (flush, cancelled) in [(true, false), (false, false), (true, true)] {
            let transcriber = Arc::new(FirstCallHangs::default());
            let t = transcriber.clone();
            let tail = on_decode_thread(move || {
                let params = RedecodeParams { finish_timeout: Duration::from_secs(5), ..RedecodeParams::default() };
                let streaming = RedecodeStreaming::with_params(t.clone(), Vec::new(), params).flushing(flush);
                let mut s = streaming.session(tokio::runtime::Handle::current(), None);
                s.feed(&tone(1.0));
                // The preview is the first call: its task has to have started before the flush sends its own.
                t.wait_for_the_first_call();
                if cancelled {
                    drop(s);
                    return String::new();
                }
                Box::new(s).finish().unwrap().tail
            })
            .await;
            assert_eq!(tail, if flush && !cancelled { "说完了。" } else { "" }, "flush {flush}, cancelled {cancelled}");
            transcriber.wait_until_called_off().await;
        }
    }

    /// The level of speech follows the room, never above the fixed level; a key or a chair is too
    /// short, and a muted device says nothing about the room.
    #[test]
    fn speech_is_told_from_the_room() {
        let heard = |room: f32, voice: f32, frames: usize| {
            let mut level = Level::new(0.01);
            (0..50).for_each(|_| assert!(!level.speech(room), "the room itself is silence"));
            (0..frames).filter(|_| level.speech(voice)).count()
        };
        assert_eq!(heard(0.0005, 0.004, 10), 8, "a quiet voice in a quiet room, from its third frame");
        assert_eq!(heard(0.0005, 0.004, 2), 0, "a click");
        assert_eq!(heard(0.0005, 0.002, 10), 0, "under a quarter of the level");
        assert_eq!(heard(0.003, 0.008, 10), 0, "not three times a louder room");
        assert_eq!(heard(0.009, 0.01, 10), 10, "the fixed level is speech in any room");
        assert_eq!(heard(0.0, 0.008, 5), 0, "a muted device leaves the fixed level");
        // After somebody spoke at `loud` for as many frames.
        let heard_behind = |loud: f32, frames: usize, voice: f32| {
            let mut level = Level::new(0.01);
            (0..50).for_each(|_| assert!(!level.speech(0.0005)));
            (0..frames).for_each(|_| assert!(level.speech(loud)));
            (0..5).for_each(|_| assert!(!level.speech(0.0005)));
            (0..10).filter(|_| level.speech(voice)).count()
        };
        assert_eq!(heard_behind(0.1, 50, 0.004), 0, "28 dB under the speaker: somebody else");
        assert_eq!(heard_behind(0.02, 50, 0.004), 8, "14 dB under the speaker: the end of a sentence");
        assert_eq!(heard_behind(0.1, 10, 0.004), 8, "a key was as loud, not a voice");
        assert_eq!(heard_behind(0.5, 50, 0.01), 10, "never deafer than the fixed level");
    }

    #[test]
    fn opening_needs_the_runtime_the_requests_go_to() {
        let streaming = RedecodeStreaming::new(Arc::new(FakeTranscriber::ok("x")), Vec::new());
        assert!(matches!(streaming.open(None), Err(DictationError::Asr(m)) if m.contains("no runtime")));
        streaming.warm();
        assert!(format!("{streaming:?}").contains("RedecodeStreaming"));
        assert_eq!((samples(Duration::from_millis(800)), ms(16_000)), (12_800, 1000));
    }
}

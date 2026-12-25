//! The built-in service's usage and daily quota (docs/dictation.md §27). Every request to the
//! built-in service says which device asks ([`Metering`]: a random id in `usage-id`, kept apart
//! from the pairing keys) and what for; its answers report the device's day ([`QuotaReport`]).
//! The recognisers and clean-up clients the engine builds are wrapped in [`MeteredTranscriber`]
//! and [`MeteredRefiner`], which tell the runtime what each answered request used
//! ([`UsageEvent`]); the runtime keeps them by day in [`UsageLedger`] for the usage page.
//! Previews are reported to the service (it counts the audio it decodes) but not kept here; a
//! realtime model's stream is the take itself and is kept when its session ends well.

mod ledger;
mod report;

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::closing::{OPEN_FOR_MS, Word};
use crate::dictation::{
    Asked, DictationError, LIVE_SAMPLE_RATE_HZ, RefineHints, Refined, Refiner, StreamEvent, StreamFinal, StreamingSession, StreamingTranscriber, SwitchReason,
    Transcriber, Transcript, TranslateInto, Translated,
};
use crate::logged;
use crate::providers::{ProviderId, ServiceKind};

pub use ledger::{
    CHART_DAYS, LEDGER_DAYS, LEDGER_FILE_NAME, LedgerView, OriginUse, ProviderUse, PurposeUse, UsageDayView, UsageLedger, UsageNotice, has_record,
};
pub use report::{AsrQuota, QuotaBasis, QuotaMode, QuotaReport, RefineQuota};

/// Headers computed for each request (the ticket).
pub type HeaderSource = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

/// The file that holds this device's usage id.
pub const DEVICE_ID_FILE_NAME: &str = "usage-id";
/// The request header naming the device.
pub const DEVICE_HEADER: &str = "x-voltip-device";
/// The request header naming the client: `voltip/<version> (<platform>)`.
pub const CLIENT_HEADER: &str = "x-voltip-client";
/// The request header carrying the device's ticket (docs/pairing.md 「设备票据」).
pub use voltip_access::TICKET_HEADER;
/// The request header saying what a recognition is for: `take` or `preview`.
pub const PURPOSE_HEADER: &str = "x-voltip-purpose";
/// The request header carrying a recognition's length of audio, in milliseconds.
pub const AUDIO_MS_HEADER: &str = "x-voltip-audio-ms";

/// What a request was for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UsagePurpose {
    /// A take's text (whole, a long take's segment, or the streaming sentences).
    #[default]
    Take,
    /// The live preview's decode of the sentence being spoken.
    Preview,
    /// The clean-up of a take (or of a history entry, a preset tried).
    Refine,
    /// A voice edit's rewrite.
    Edit,
    /// A spoken question's answer (docs/dictation.md §39.3).
    Ask,
}

impl UsagePurpose {
    /// The wire value ([`PURPOSE_HEADER`]).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Take => "take",
            Self::Preview => "preview",
            Self::Refine => "refine",
            Self::Edit => "edit",
            Self::Ask => "ask",
        }
    }
}

/// Where the take or the text came from.
#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UsageOrigin {
    /// Dictation on this device, and everything else it asks for (history, presets tried).
    #[default]
    ThisDevice,
    /// A take a paired phone streamed to this computer (docs/dictation.md §20).
    Phone {
        /// The phone's name.
        name: String,
    },
    /// A kept recording recognised again (docs/dictation.md §26).
    Retake,
    /// The local speech service (docs/dictation.md §23).
    Serve,
    /// An imported audio or video file (docs/dictation.md §31).
    Import,
}

/// One recognition call: what it is for and, when the caller knows it, where the take came from
/// (otherwise the [`Metering`]'s default).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AsrCall {
    /// What the call is for.
    pub purpose: UsagePurpose,
    /// Where the take came from.
    pub origin: Option<UsageOrigin>,
}

impl AsrCall {
    /// A take's recognition from `origin`.
    pub fn take(origin: Option<UsageOrigin>) -> Self {
        Self { purpose: UsagePurpose::Take, origin }
    }

    /// A live preview's decode.
    pub fn preview(origin: Option<UsageOrigin>) -> Self {
        Self { purpose: UsagePurpose::Preview, origin }
    }
}

/// What one answered request used.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UsageEvent {
    /// When it was answered, Unix milliseconds.
    pub at_ms: u64,
    /// Whose service answered it.
    pub provider: ProviderId,
    /// The model that answered, when the client said.
    pub model: Option<String>,
    /// Recognition or clean-up.
    pub service: ServiceKind,
    /// What for.
    pub purpose: UsagePurpose,
    /// Recognition: milliseconds of audio; clean-up: 1.
    pub amount: u64,
    /// Where the take came from.
    pub origin: UsageOrigin,
}

/// What a [`Metering`] tells its owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UsageNote {
    /// A request was answered.
    Used(UsageEvent),
    /// The built-in service reported the device's day.
    Quota(QuotaReport),
    /// What a request to the built-in clean-up found out about it (docs/dictation.md §3.19):
    /// [`Word::Closed`] or [`Word::Failed`].
    Refine(Word),
}

/// `UiState.usage` (docs/dictation.md §27): the built-in service's account of today and this
/// device's record.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UsageView {
    /// The build carries the built-in service: the usage card and page are there.
    pub builtin: bool,
    /// The build carries the built-in clean-up: its count is worth showing. Off in a build whose
    /// built-in clean-up stopped (docs/dictation.md §3.19); the service's report and this device's
    /// record keep their clean-up part.
    pub builtin_refine: bool,
    /// Today as the service last reported it; `None` before its first report.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota: Option<QuotaReport>,
    /// When `quota` was reported, Unix milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reported_at: Option<u64>,
    /// The service could not be asked for a minute (offline): `quota` is the last known.
    pub unavailable: bool,
    /// This device's record.
    #[serde(flatten)]
    pub record: LedgerView,
}

/// The milliseconds since the epoch.
fn wall_clock_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)).unwrap_or(0)
}

/// Who this device is to the built-in service and where its usage goes. Cheap to clone; clones
/// tell the same owner. Two meterings are equal when they name the same device and client.
#[derive(Clone)]
pub struct Metering {
    device: String,
    client: String,
    default_origin: UsageOrigin,
    sink: Arc<dyn Fn(UsageNote) + Send + Sync>,
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
    /// The device's tickets, sent with every request (only the built-in service is metered).
    tickets: Option<Arc<dyn voltip_access::TicketSource>>,
    /// When the service last said that its clean-up is open (docs/dictation.md §3.19); 0: it did
    /// not, or it has said since that it has closed.
    open_at: Arc<AtomicU64>,
}

impl PartialEq for Metering {
    fn eq(&self, other: &Self) -> bool {
        self.device == other.device && self.client == other.client && self.default_origin == other.default_origin
    }
}

impl Eq for Metering {}

impl std::fmt::Debug for Metering {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Metering").field("client", &self.client).field("default_origin", &self.default_origin).finish_non_exhaustive()
    }
}

impl Metering {
    /// `device` (its usage id) as `client` (`voltip/<version> (<platform>)`), telling `sink`; a
    /// call that names no origin is `default_origin`'s.
    pub fn new(device: impl Into<String>, client: impl Into<String>, default_origin: UsageOrigin, sink: impl Fn(UsageNote) + Send + Sync + 'static) -> Self {
        Self {
            device: device.into(),
            client: client.into(),
            default_origin,
            sink: Arc::new(sink),
            clock: Arc::new(wall_clock_ms),
            tickets: None,
            open_at: Arc::default(),
        }
    }

    /// Where its tickets come from, if anywhere.
    pub fn tickets(&self) -> Option<&Arc<dyn voltip_access::TicketSource>> {
        self.tickets.as_ref()
    }

    /// The same metering, its requests carrying the ticket of `tickets` when there is one.
    pub fn with_tickets(mut self, tickets: Option<Arc<dyn voltip_access::TicketSource>>) -> Self {
        self.tickets = tickets;
        self
    }

    /// The same metering on `clock` (milliseconds since the epoch; tests).
    pub fn with_clock(mut self, clock: impl Fn() -> u64 + Send + Sync + 'static) -> Self {
        self.clock = Arc::new(clock);
        self
    }

    /// The same metering whose calls without an origin are `origin`'s.
    pub fn with_default_origin(mut self, origin: UsageOrigin) -> Self {
        self.default_origin = origin;
        self
    }

    /// The time it goes by, milliseconds since the epoch.
    pub fn now(&self) -> u64 {
        (self.clock)()
    }

    /// The device's usage id.
    pub fn device(&self) -> &str {
        &self.device
    }

    /// The headers every request to the built-in service carries.
    pub fn headers(&self) -> Vec<(String, String)> {
        vec![(DEVICE_HEADER.to_owned(), self.device.clone()), (CLIENT_HEADER.to_owned(), self.client.clone())]
    }

    /// The headers that change from request to request: the current ticket, when there is one.
    pub fn ticket_headers(&self) -> Vec<(String, String)> {
        self.tickets.as_ref().and_then(|t| t.current()).map(|t| vec![(TICKET_HEADER.to_owned(), t.as_str().to_owned())]).unwrap_or_default()
    }

    /// A function that reads [`Metering::ticket_headers`] at each request, for the clients that
    /// copy the static headers once.
    pub fn ticket_header_source(&self) -> Option<HeaderSource> {
        let tickets = self.tickets.clone()?;
        Some(Arc::new(move || tickets.current().map(|t| vec![(TICKET_HEADER.to_owned(), t.as_str().to_owned())]).unwrap_or_default()))
    }

    /// An answer's `X-Voltip-Quota`: the device's day, to the owner. An unreadable report is
    /// dropped with a debug line.
    pub fn report(&self, header: &str) {
        match QuotaReport::parse_header(header) {
            Some(report) => {
                self.heard(&report);
                (self.sink)(UsageNote::Quota(report));
            }
            None => tracing::debug!("the built-in service's usage report could not be read"),
        }
    }

    /// The service reported the day, here or to whoever asked it: what it says of its clean-up counts
    /// for the requests that fail next ([`Metering::failed`]).
    pub fn heard(&self, report: &QuotaReport) {
        if let Some(closed) = report.refine.closed {
            self.open_at.store(if closed { 0 } else { self.now() }, Ordering::Relaxed);
        }
    }

    /// A request `provider` answered for `purpose`, from `origin` (the default when `None`).
    fn used(&self, provider: ProviderId, model: Option<String>, service: ServiceKind, purpose: UsagePurpose, amount: u64, origin: Option<UsageOrigin>) {
        let origin = origin.unwrap_or_else(|| self.default_origin.clone());
        (self.sink)(UsageNote::Used(UsageEvent { at_ms: (self.clock)(), provider, model, service, purpose, amount, origin }));
    }

    /// The same metering that also tells `listener` every note, before its owner.
    pub fn with_listener(mut self, listener: impl Fn(&UsageNote) + Send + Sync + 'static) -> Self {
        let sink = self.sink;
        self.sink = Arc::new(move |note| {
            listener(&note);
            sink(note);
        });
        self
    }

    /// A clean-up request to `provider` failed with `error`. One that says that the built-in
    /// clean-up has closed ([`crate::closing::says_closed`]) is told to the owner and comes back as
    /// that, whatever the refusal was. A failure that only looks like it is an ordinary one while the
    /// service's own word that it is open counts ([`OPEN_FOR_MS`]).
    fn failed(&self, provider: ProviderId, error: DictationError) -> DictationError {
        let now = self.now();
        if provider != ProviderId::Builtin || !crate::closing::says_closed(&error, now) {
            return error;
        }
        if error.is_closed() {
            self.open_at.store(0, Ordering::Relaxed);
            (self.sink)(UsageNote::Refine(Word::Closed));
        } else if now.abs_diff(self.open_at.load(Ordering::Relaxed)) < OPEN_FOR_MS {
            return error;
        } else {
            (self.sink)(UsageNote::Refine(Word::Failed));
        }
        match error {
            DictationError::RefineRefused { detail, .. } | DictationError::Overloaded { detail, .. } | DictationError::Unreachable { detail, .. } => {
                DictationError::RefineClosed { detail }
            }
            closed => closed,
        }
    }
}

/// A recogniser whose answered takes are told to a [`Metering`] as `provider`'s (previews are not),
/// a realtime model's streamed takes included. A take's request that fails is logged with whose
/// model it was.
pub struct MeteredTranscriber {
    inner: Arc<dyn Transcriber>,
    provider: ProviderId,
    /// The model's id, for the log.
    model: String,
    metering: Metering,
}

impl MeteredTranscriber {
    /// `inner`, serving `provider`'s model.
    pub fn new(inner: Arc<dyn Transcriber>, provider: ProviderId, metering: Metering) -> Self {
        Self { inner, provider, model: String::new(), metering }
    }

    /// The same, naming the model in the log.
    pub fn with_model(mut self, model: &str) -> Self {
        model.clone_into(&mut self.model);
        self
    }
}

#[async_trait]
impl Transcriber for MeteredTranscriber {
    async fn transcribe(&self, wav: &[u8], language: Option<&str>, glossary: &[String]) -> Result<Transcript, DictationError> {
        self.transcribe_as(wav, language, glossary, &AsrCall::default()).await
    }

    async fn transcribe_as(&self, wav: &[u8], language: Option<&str>, glossary: &[String], call: &AsrCall) -> Result<Transcript, DictationError> {
        let answer = self.inner.transcribe_as(wav, language, glossary, call).await;
        // A preview that fails is asked again within the second, and says so itself.
        if let Err(e) = &answer
            && call.purpose != UsagePurpose::Preview
        {
            let (provider, model, purpose) = (self.provider.as_str(), self.model.as_str(), call.purpose.as_str());
            let audio_ms = crate::dictation::wav::duration_ms(wav);
            tracing::warn!(provider, model, purpose, audio_ms, failure = %logged::failure(e), "recognition failed");
        }
        let transcript = answer?;
        if call.purpose != UsagePurpose::Preview {
            let ms = crate::dictation::wav::duration_ms(wav).unwrap_or(0);
            self.metering.used(self.provider, transcript.model.clone(), ServiceKind::Asr, call.purpose, ms, call.origin.clone());
        }
        Ok(transcript)
    }

    fn warm(&self, language: Option<&str>) {
        self.inner.warm(language);
    }

    async fn connect(&self) {
        self.inner.connect().await;
    }

    fn stands_in(&self) -> bool {
        self.inner.stands_in()
    }

    /// A realtime model's stream: the streaming modes take its text and send no whole take, so its
    /// sessions are told as takes when their flush is answered.
    fn streaming(&self, glossary: &[String]) -> Option<Arc<dyn StreamingTranscriber>> {
        let inner = self.inner.streaming(glossary)?;
        Some(Arc::new(MeteredStreaming { inner, provider: self.provider, metering: self.metering.clone() }))
    }
}

/// A realtime model's stream whose sessions are told to a [`Metering`] as `provider`'s.
struct MeteredStreaming {
    inner: Arc<dyn StreamingTranscriber>,
    provider: ProviderId,
    metering: Metering,
}

impl StreamingTranscriber for MeteredStreaming {
    fn open(&self, language: Option<&str>) -> Result<Box<dyn StreamingSession>, DictationError> {
        let inner = self.inner.open(language)?;
        Ok(Box::new(MeteredSession { inner, provider: self.provider, metering: self.metering.clone(), samples: 0 }))
    }

    fn warm(&self) {
        self.inner.warm();
    }

    fn chunk_samples(&self) -> usize {
        self.inner.chunk_samples()
    }
}

/// One session of a [`MeteredStreaming`]: a take of the audio it was fed once its flush is
/// answered. A session that fails or is dropped (a cancelled take) uses nothing.
struct MeteredSession {
    inner: Box<dyn StreamingSession>,
    provider: ProviderId,
    metering: Metering,
    /// 16 kHz samples fed so far.
    samples: usize,
}

impl StreamingSession for MeteredSession {
    fn feed(&mut self, pcm16k: &[f32]) {
        self.samples += pcm16k.len();
        self.inner.feed(pcm16k);
    }

    fn poll(&mut self) -> StreamEvent {
        self.inner.poll()
    }

    fn finish(self: Box<Self>) -> Result<StreamFinal, DictationError> {
        let Self { inner, provider, metering, samples } = *self;
        let fin = inner.finish()?;
        let per_ms = usize::try_from(LIVE_SAMPLE_RATE_HZ / 1000).unwrap_or(16);
        let ms = u64::try_from(samples / per_ms).unwrap_or(u64::MAX);
        metering.used(fin.provider.unwrap_or(provider), fin.model.clone(), ServiceKind::Asr, UsagePurpose::Take, ms, None);
        Ok(fin)
    }

    fn model(&self) -> Option<String> {
        self.inner.model()
    }

    fn served(&self) -> (Option<ProviderId>, Option<SwitchReason>) {
        self.inner.served()
    }

    fn glossary_sent(&self) -> Option<bool> {
        self.inner.glossary_sent()
    }
}

/// A clean-up client whose answered requests are told to a [`Metering`] as `provider`'s, and the
/// built-in one's closing when a request finds it (docs/dictation.md §3.19). A request that fails is
/// logged with whose model it was.
pub struct MeteredRefiner {
    inner: Arc<dyn Refiner>,
    provider: ProviderId,
    /// The model's id, for the log.
    model: String,
    metering: Metering,
}

impl MeteredRefiner {
    /// `inner`, serving `provider`'s model.
    pub fn new(inner: Arc<dyn Refiner>, provider: ProviderId, metering: Metering) -> Self {
        Self { inner, provider, model: String::new(), metering }
    }

    /// The same, naming the model in the log.
    pub fn with_model(mut self, model: &str) -> Self {
        model.clone_into(&mut self.model);
        self
    }

    /// A request for `purpose` failed: the error the caller gets ([`Metering::failed`]).
    fn failed(&self, purpose: UsagePurpose, error: DictationError) -> DictationError {
        let error = self.metering.failed(self.provider, error);
        let (provider, model) = (self.provider.as_str(), self.model.as_str());
        tracing::warn!(provider, model, purpose = purpose.as_str(), failure = %logged::failure(&error), "the AI service failed");
        error
    }
}

#[async_trait]
impl Refiner for MeteredRefiner {
    async fn refine(&self, text: &str, hints: &RefineHints) -> Result<Refined, DictationError> {
        let refined = self.inner.refine(text, hints).await.map_err(|e| self.failed(UsagePurpose::Refine, e))?;
        self.metering.used(self.provider, Some(refined.model.clone()), ServiceKind::Llm, UsagePurpose::Refine, 1, hints.origin.clone());
        Ok(refined)
    }

    async fn edit(&self, selection: &str, instruction: &str, hints: &RefineHints) -> Result<Refined, DictationError> {
        let refined = self.inner.edit(selection, instruction, hints).await.map_err(|e| self.failed(UsagePurpose::Edit, e))?;
        self.metering.used(self.provider, Some(refined.model.clone()), ServiceKind::Llm, UsagePurpose::Edit, 1, hints.origin.clone());
        Ok(refined)
    }

    async fn ask(&self, question: &str, selection: Option<&str>, hints: &RefineHints) -> Result<Asked, DictationError> {
        let asked = self.inner.ask(question, selection, hints).await.map_err(|e| self.failed(UsagePurpose::Ask, e))?;
        self.metering.used(self.provider, Some(asked.answer.model.clone()), ServiceKind::Llm, UsagePurpose::Ask, 1, hints.origin.clone());
        Ok(asked)
    }

    /// Counted with the clean-up, as the built-in service counts it.
    async fn translate(&self, text: &str, into: &TranslateInto, hints: &RefineHints) -> Result<Translated, DictationError> {
        let translated = self.inner.translate(text, into, hints).await.map_err(|e| self.failed(UsagePurpose::Refine, e))?;
        self.metering.used(self.provider, Some(translated.answer.model.clone()), ServiceKind::Llm, UsagePurpose::Refine, 1, hints.origin.clone());
        Ok(translated)
    }
}

/// The built-in service's quota for one device, asked directly (docs/dictation.md §27): the usage
/// card's numbers before the first take and while the app is idle.
#[async_trait]
pub trait UsageProbe: Send + Sync + std::fmt::Debug {
    /// `GET {base}/voltip/quota` (`base` as the recognition or clean-up endpoint has it, `/v1`
    /// added) with the service's `token` and the metering's `headers`.
    async fn quota(&self, base_url: &str, token: Option<&str>, headers: &[(String, String)]) -> Result<QuotaReport, String>;
}

/// This device's usage id (`usage-id` under `dir`), made on first use: a random UUID, unrelated to
/// the pairing keys, never synced or backed up.
pub fn device_id(dir: &Path) -> std::io::Result<String> {
    if let Some(id) = read_device_id(dir) {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    std::fs::create_dir_all(dir)?;
    let path = dir.join(DEVICE_ID_FILE_NAME);
    let tmp = dir.join(format!("{DEVICE_ID_FILE_NAME}.tmp"));
    std::fs::write(&tmp, &id)?;
    std::fs::rename(&tmp, &path)?;
    Ok(id)
}

/// The usage id under `dir`, when there is a readable one; never writes.
pub fn read_device_id(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join(DEVICE_ID_FILE_NAME)).ok()?;
    let id = uuid::Uuid::parse_str(text.trim()).ok()?;
    Some(id.hyphenated().to_string())
}

/// Beijing time's offset from UTC (no daylight saving).
const BEIJING_OFFSET_MS: u64 = 8 * 60 * 60 * 1000;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// The Beijing day of `at_ms` as days since 1970-01-01.
pub fn beijing_day_index(at_ms: u64) -> i64 {
    i64::try_from((at_ms.saturating_add(BEIJING_OFFSET_MS)) / DAY_MS).unwrap_or(i64::MAX)
}

/// The Beijing day of `at_ms`, `YYYY-MM-DD`: the built-in service's day.
pub fn beijing_day(at_ms: u64) -> String {
    day_string(beijing_day_index(at_ms))
}

/// The next Beijing midnight after `at_ms`, milliseconds since the epoch: when the built-in
/// service's day starts again.
pub fn next_beijing_midnight_ms(at_ms: u64) -> u64 {
    ((at_ms.saturating_add(BEIJING_OFFSET_MS)) / DAY_MS + 1) * DAY_MS - BEIJING_OFFSET_MS
}

/// `YYYY-MM-DD` of the day `index` days after 1970-01-01 (proleptic Gregorian).
pub fn day_string(index: i64) -> String {
    let z = index + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use parking_lot::Mutex;

    use super::*;
    use crate::dictation::fakes::{FakeRefiner, FakeStreaming, FakeTranscriber};

    /// A metering whose notes the test reads.
    fn metering() -> (Metering, Arc<Mutex<Vec<UsageNote>>>) {
        let notes = Arc::new(Mutex::new(Vec::new()));
        let sink = notes.clone();
        (
            Metering::new("6f1c2d3e-0000-4000-8000-000000000001", "voltip/0.1.10 (linux)", UsageOrigin::ThisDevice, move |n| sink.lock().push(n))
                .with_clock(|| 7),
            notes,
        )
    }

    fn wav(ms: usize) -> Vec<u8> {
        crate::dictation::wav::encode_pcm16(&vec![100; ms * 16], 16_000)
    }

    #[tokio::test]
    async fn a_metered_recogniser_tells_its_takes_with_their_length_and_origin_but_not_previews() {
        let (metering, notes) = metering();
        let t = MeteredTranscriber::new(Arc::new(FakeTranscriber::ok("好")), ProviderId::Builtin, metering);
        t.transcribe(&wav(1500), None, &[]).await.unwrap();
        t.transcribe_as(&wav(400), None, &[], &AsrCall::preview(None)).await.unwrap();
        t.transcribe_as(&wav(2000), None, &[], &AsrCall::take(Some(UsageOrigin::Phone { name: "Pixel 8".into() }))).await.unwrap();
        let notes = notes.lock();
        assert_eq!(notes.len(), 2, "the preview is not kept: {notes:?}");
        let UsageNote::Used(first) = &notes[0] else { panic!() };
        assert_eq!(
            (first.provider, first.service, first.purpose, first.amount, &first.origin, first.at_ms),
            (ProviderId::Builtin, ServiceKind::Asr, UsagePurpose::Take, 1500, &UsageOrigin::ThisDevice, 7)
        );
        let UsageNote::Used(second) = &notes[1] else { panic!() };
        assert_eq!(second.origin, UsageOrigin::Phone { name: "Pixel 8".into() });
        assert_eq!(second.amount, 2000);
    }

    /// regression: a realtime model's take comes from its stream and sends no whole take, so the
    /// usage record never had it (docs/dictation.md §27.2). Its session is now told as a take of
    /// the audio it was fed once the flush is answered; a failed flush or a dropped session (a
    /// cancelled take) uses nothing, and the session still answers as the inner one.
    #[test]
    fn regression_a_streamed_take_is_told_with_the_audio_it_was_fed() {
        let (metering, notes) = metering();
        let stream = Arc::new(FakeStreaming::script().with_model("volc.seedasr.sauc.duration").with_glossary_sent(true));
        let t = MeteredTranscriber::new(Arc::new(FakeTranscriber::ok("好").with_stream(stream)), ProviderId::VolcengineSpeech, metering.clone());
        let streaming = t.streaming(&["术语".into()]).expect("the realtime model streams");
        let mut session = streaming.open(Some("zh")).unwrap();
        for _ in 0..5 {
            session.feed(&[0.1; 1600]);
        }
        assert_eq!(session.poll(), StreamEvent::Partial { current: "你好".into() });
        assert_eq!((session.model().as_deref(), session.glossary_sent()), (Some("volc.seedasr.sauc.duration"), Some(true)));
        assert!(notes.lock().is_empty(), "nothing is told before the flush");
        let fin = session.finish().unwrap();
        assert_eq!(fin.committed.len(), 1, "the session's own answer: {fin:?}");
        let notes = notes.lock().clone();
        let [UsageNote::Used(used)] = &notes[..] else { panic!("{notes:?}") };
        assert_eq!(
            (used.provider, used.model.as_deref(), used.service, used.purpose, used.amount, &used.origin),
            (ProviderId::VolcengineSpeech, Some("volc.seedasr.sauc.duration"), ServiceKind::Asr, UsagePurpose::Take, 500, &UsageOrigin::ThisDevice)
        );

        let (metering, notes) = self::metering();
        let failing = Arc::new(FakeStreaming::script().failing_finish());
        let t = MeteredTranscriber::new(Arc::new(FakeTranscriber::ok("好").with_stream(failing)), ProviderId::VolcengineSpeech, metering);
        let mut session = t.streaming(&[]).unwrap().open(None).unwrap();
        session.feed(&[0.1; 1600]);
        assert!(session.finish().is_err());
        let mut dropped = t.streaming(&[]).unwrap().open(None).unwrap();
        dropped.feed(&[0.1; 1600]);
        drop(dropped);
        assert!(notes.lock().is_empty(), "a failed or cancelled session uses nothing");
        // A recogniser that does not stream has no stream to meter.
        let (metering, _) = self::metering();
        assert!(MeteredTranscriber::new(Arc::new(FakeTranscriber::ok("好")), ProviderId::Openai, metering).streaming(&[]).is_none());
    }

    #[tokio::test]
    async fn a_failed_request_uses_nothing() {
        let (metering, notes) = metering();
        let t = MeteredTranscriber::new(Arc::new(FakeTranscriber::err("ASR server error 500")), ProviderId::Openai, metering.clone());
        assert!(t.transcribe(&wav(100), None, &[]).await.is_err());
        let r = MeteredRefiner::new(Arc::new(FakeRefiner::err("500")), ProviderId::Openai, metering);
        assert!(r.refine("x", &RefineHints::default()).await.is_err());
        assert!(notes.lock().is_empty());
    }

    #[tokio::test]
    async fn a_metered_refiner_tells_clean_ups_and_edits_with_the_hints_origin() {
        let (metering, notes) = metering();
        let r = MeteredRefiner::new(Arc::new(FakeRefiner::ok("好的。")), ProviderId::Builtin, metering.with_default_origin(UsageOrigin::Serve));
        r.refine("好的", &RefineHints::default()).await.unwrap();
        let hints = RefineHints { origin: Some(UsageOrigin::Retake), ..RefineHints::default() };
        r.edit("你好", "改成英文", &hints).await.unwrap();
        r.ask("现在几点", None, &hints).await.unwrap();
        let used: Vec<(UsagePurpose, UsageOrigin, u64)> = notes
            .lock()
            .iter()
            .map(|n| match n {
                UsageNote::Used(e) => (e.purpose, e.origin.clone(), e.amount),
                UsageNote::Quota(_) | UsageNote::Refine(_) => panic!("{n:?}"),
            })
            .collect();
        assert_eq!(
            used,
            [(UsagePurpose::Refine, UsageOrigin::Serve, 1), (UsagePurpose::Edit, UsageOrigin::Retake, 1), (UsagePurpose::Ask, UsageOrigin::Retake, 1)]
        );
    }

    /// docs/dictation.md §3.19: whatever the built-in clean-up was asked for, a closing it answers
    /// with is told once and comes back as that; another provider's refusal says nothing about it.
    #[tokio::test]
    async fn a_metered_refiner_tells_that_the_built_in_clean_up_has_closed() {
        let hints = RefineHints::default();
        let closed = |notes: &Arc<Mutex<Vec<UsageNote>>>| notes.lock().iter().filter(|n| **n == UsageNote::Refine(Word::Failed)).count();
        let gone = DictationError::RefineRefused { status: 404, detail: "x".into() };
        let (metering, notes) = metering();
        let past_the_day = metering.clone().with_clock(|| 4_102_444_800_000);
        let r = MeteredRefiner::new(Arc::new(FakeRefiner::failing(gone.clone())), ProviderId::Builtin, past_the_day.clone());
        let told = DictationError::RefineClosed { detail: "x".into() };
        assert_eq!(r.refine("好的", &hints).await.unwrap_err(), told);
        assert_eq!(r.edit("你好", "改成英文", &hints).await.unwrap_err(), told);
        assert_eq!(r.ask("现在几点", None, &hints).await.unwrap_err(), told);
        assert_eq!(closed(&notes), 3);
        // Long before the day the same refusal is a refusal.
        let r = MeteredRefiner::new(Arc::new(FakeRefiner::failing(gone.clone())), ProviderId::Builtin, metering);
        assert_eq!(r.refine("好的", &hints).await.unwrap_err(), gone);
        let r = MeteredRefiner::new(Arc::new(FakeRefiner::failing(gone.clone())), ProviderId::Groq, past_the_day);
        assert_eq!(r.refine("好的", &hints).await.unwrap_err(), gone, "the user's own service");
        assert_eq!(closed(&notes), 3);
    }

    /// docs/dictation.md §3.19: the failed answer itself, or one of the last hour, says that the
    /// clean-up is open: then the failure is an ordinary one. The service's word that it has closed
    /// needs no such look, and ends the earlier one.
    #[tokio::test]
    async fn a_failure_after_the_service_said_that_it_is_open_is_an_ordinary_one() {
        let hints = RefineHints::default();
        let (metering, notes) = metering();
        let time = Arc::new(AtomicU64::new(4_102_444_800_000));
        let clock = time.clone();
        let metering = metering.with_clock(move || clock.load(Ordering::Relaxed));
        let says = |closed: &str| metering.report(&format!("mode=count; basis=device; day=2100-01-01; reset=1; asr=0/-; refine=0/-{closed}"));
        let words = || notes.lock().iter().filter_map(|n| if let UsageNote::Refine(word) = n { Some(*word) } else { None }).collect::<Vec<_>>();
        let refiner = |error: &DictationError| MeteredRefiner::new(Arc::new(FakeRefiner::failing(error.clone())), ProviderId::Builtin, metering.clone());
        let busy = DictationError::Overloaded { service: ServiceKind::Llm, detail: "x".into(), retry_after_ms: None };
        let gone = DictationError::RefineClosed { detail: "x".into() };

        says("; refine-closed=0");
        time.fetch_add(OPEN_FOR_MS - 1, Ordering::Relaxed);
        assert_eq!(refiner(&busy).refine("好的", &hints).await.unwrap_err(), busy);
        assert_eq!(words(), []);
        // A report that does not say is no news; the hour ends all the same.
        says("");
        time.fetch_add(1, Ordering::Relaxed);
        assert_eq!(refiner(&busy).refine("好的", &hints).await.unwrap_err(), gone);
        assert_eq!(words(), [Word::Failed]);

        says("; refine-closed=0");
        assert_eq!(refiner(&gone).refine("好的", &hints).await.unwrap_err(), gone);
        assert_eq!(refiner(&busy).refine("好的", &hints).await.unwrap_err(), gone);
        assert_eq!(words(), [Word::Failed, Word::Closed, Word::Failed]);
        says("; refine-closed=0");
        says("; refine-closed=1");
        assert_eq!(refiner(&busy).refine("好的", &hints).await.unwrap_err(), gone);
    }

    #[test]
    fn a_listener_hears_every_note_the_owner_gets() {
        let (metering, notes) = metering();
        let heard = Arc::new(Mutex::new(0));
        let count = heard.clone();
        let metering = metering.with_listener(move |_| *count.lock() += 1);
        metering.report("mode=count; basis=device; day=2026-10-27; reset=1; asr=0/-; refine=0/-; refine-closed=1");
        metering.used(ProviderId::Builtin, None, ServiceKind::Llm, UsagePurpose::Refine, 1, None);
        assert_eq!((*heard.lock(), notes.lock().len(), metering.now()), (2, 2, 7));
    }

    #[test]
    fn a_report_reaches_the_owner_and_an_unreadable_one_is_dropped() {
        let (metering, notes) = metering();
        metering.report("mode=count; basis=device; day=2026-10-27; reset=1793116800; asr=95/-; refine=3/-");
        metering.report("garbage");
        assert!(matches!(&notes.lock()[..], [UsageNote::Quota(r)] if r.asr.used_seconds == 95));
        assert_eq!(metering.headers()[0], (DEVICE_HEADER.to_owned(), "6f1c2d3e-0000-4000-8000-000000000001".to_owned()));
        assert_eq!(metering.headers()[1], (CLIENT_HEADER.to_owned(), "voltip/0.1.10 (linux)".to_owned()));
        assert!(!format!("{metering:?}").contains("6f1c"), "the debug line leaves the id out");
        let (other, _) = self::metering();
        assert_eq!(metering, other, "the sink is not compared");
        assert_ne!(metering, other.with_default_origin(UsageOrigin::Serve));
    }

    #[test]
    fn the_device_id_is_made_once_and_read_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_device_id(dir.path()), None);
        let id = device_id(dir.path()).unwrap();
        assert!(uuid::Uuid::parse_str(&id).is_ok(), "{id}");
        assert_eq!(device_id(dir.path()).unwrap(), id, "made once");
        assert_eq!(read_device_id(dir.path()).as_deref(), Some(id.as_str()));
        std::fs::write(dir.path().join(DEVICE_ID_FILE_NAME), "not an id").unwrap();
        assert_eq!(read_device_id(dir.path()), None, "an unreadable id is no id");
        assert_ne!(device_id(dir.path()).unwrap(), id, "and is replaced");
    }

    #[test]
    fn beijing_days_turn_at_its_midnight() {
        // 2026-10-27 15:59:59.999 UTC is 23:59:59.999 in Beijing.
        let before = 1_793_116_799_999;
        assert_eq!(beijing_day(before), "2026-10-27");
        assert_eq!(beijing_day(before + 1), "2026-10-28");
        assert_eq!(next_beijing_midnight_ms(before), before + 1);
        assert_eq!(next_beijing_midnight_ms(before + 1), before + 1 + DAY_MS);
        assert_eq!(day_string(0), "1970-01-01");
        assert_eq!(day_string(beijing_day_index(before) - 299), "2026-01-01");
        assert_eq!(day_string(19_782), "2024-02-29", "a leap day");
    }
}

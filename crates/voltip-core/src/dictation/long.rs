//! Long takes (docs/dictation.md §22): a take that may run past two minutes is written to a
//! recording file as it is spoken and cut into segments of 20–30 s, each recognised while the take
//! goes on. This module holds what the engine drives: the recording thread, the fallback
//! segmenter, reading a segment back, the text of a finished take, and the recording directory.

use std::collections::VecDeque;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::mpsc;

use super::archive::ArchiveWriter;
use super::engine::Internal;
use super::inject_separator;
use super::ports::{DictationError, PCM_SAMPLE_RATE_HZ, PcmStream, SegmentBounds, Segmenter, Transcriber, Transcript};
use super::wav;
use crate::engines::ChineseScript;
use crate::script::normalized;

/// Samples per second of a recording file.
pub const RATE: u64 = PCM_SAMPLE_RATE_HZ as u64;
/// The fallback segmenter cuts once a segment is this long (30 s)…
pub const FALLBACK_CUT_AFTER: u64 = 30 * RATE;
/// …in the quietest block of its last 5 s…
pub const FALLBACK_SEARCH: u64 = 5 * RATE;
/// …a block being 200 ms.
pub const BLOCK: u64 = RATE / 5;
/// Directory of the recording files, under the data directory.
pub const RECORDINGS_DIR: &str = "recordings";
/// A long take's in-memory part (the whole-take cap): a take no longer than this is a short take.
pub const IN_MEMORY: u64 = 120 * RATE;
/// Long takes above this size skip the shared built-in service (docs/dictation.md §22).
/// A personal service may polish the whole transcript.
pub const REFINE_MAX_CHARS: usize = 2_000;
/// A long take's text is pasted only up to this many characters; a longer one waits on the
/// clipboard.
pub const PASTE_MAX_CHARS: usize = 5_000;
/// Why the built-in service did not clean a long take up (`Done.refine_error`, like any clean-up
/// that did not run). Without a service to clean it up the reason is that one, at any length.
pub const REFINE_SKIPPED: &str = "全文超过 2000 字，本次未进行 AI 润色。可在历史记录中用 AI 预设分段处理。";
/// Why a long take's text was left on the clipboard.
pub const TOO_LONG_TO_PASTE: &str = "全文超过 5000 字，已复制到剪贴板，未直接粘贴。";
/// What the recording thread waits between reads when nothing arrived: the stream holds a minute,
/// so waiting loses nothing (a pause, not a wait for an event).
const WRITER_IDLE: Duration = Duration::from_millis(20);
/// A take whose copy is kept (docs/dictation.md §26.2) flushes its recording file to the disk
/// this often (5 s of audio): a power cut then costs at most that much of what follows the last
/// complete part.
const SYNC_EVERY: u64 = 5 * RATE;

/// The core's own cutter (docs/dictation.md §22), used when the shell has none or it cannot run
/// (its model is missing): once a segment reaches 30 s it is cut in the middle of the quietest
/// 200 ms of its last 5 s, so segments run 25–30 s and are cut where the speech pauses if it does.
/// With another length ([`EnergySegmenter::cutting_after`]) it is the forced cut of a cutter that
/// looks for pauses itself and says where it cut ([`EnergySegmenter::cut_at`]).
#[derive(Debug)]
pub struct EnergySegmenter {
    /// A segment this long is cut.
    cut_after: u64,
    /// …in the quietest block of its last this many samples.
    search: u64,
    /// Where the current segment starts.
    start: u64,
    /// Samples pushed so far.
    pos: u64,
    /// The whole blocks of the last `search` samples: where each starts and its energy.
    blocks: VecDeque<(u64, f64)>,
    /// The block being filled: its sum of squares and how many samples it has.
    sum: f64,
    filled: u64,
}

impl Default for EnergySegmenter {
    fn default() -> Self {
        Self::cutting_after(FALLBACK_CUT_AFTER)
    }
}

impl EnergySegmenter {
    /// A cutter for one take.
    pub fn new() -> Self {
        Self::default()
    }

    /// A cutter that cuts segments once they are `samples` long (at least 5 s) instead of 30 s.
    pub fn cutting_after(samples: u64) -> Self {
        Self { cut_after: samples.max(FALLBACK_SEARCH), search: FALLBACK_SEARCH, start: 0, pos: 0, blocks: VecDeque::new(), sum: 0.0, filled: 0 }
    }

    /// A cutter whose segments keep to `bounds` (docs/dictation.md §31): cut once `max` long, in
    /// the quietest block of the last 5 s, or of the span past `min` when that is shorter.
    pub fn bounded(bounds: SegmentBounds) -> Self {
        let max = bounds.max.max(2 * BLOCK);
        let search = FALLBACK_SEARCH.min(max.saturating_sub(bounds.min)).max(BLOCK);
        Self { cut_after: max, search, ..Self::cutting_after(max) }
    }

    /// The take was cut at `at` by someone else (a pause found there): the current segment starts
    /// there. A position ahead of what was pushed, or behind the current start, changes nothing.
    pub fn cut_at(&mut self, at: u64) {
        if at <= self.start || at > self.pos {
            return;
        }
        self.start = at;
        self.blocks.retain(|&(block, _)| block >= at);
    }
}

impl Segmenter for EnergySegmenter {
    fn push(&mut self, samples: &[f32]) -> Vec<u64> {
        let mut cuts = Vec::new();
        for &sample in samples {
            self.sum += f64::from(sample) * f64::from(sample);
            self.filled += 1;
            self.pos += 1;
            if self.filled < BLOCK {
                continue;
            }
            self.blocks.push_back((self.pos - BLOCK, self.sum));
            (self.sum, self.filled) = (0.0, 0);
            while self.blocks.front().is_some_and(|&(at, _)| at + self.search < self.pos) {
                self.blocks.pop_front();
            }
            if self.pos - self.start < self.cut_after {
                continue;
            }
            let quietest = self.blocks.iter().filter(|&&(at, _)| at >= self.start).min_by(|a, b| a.1.total_cmp(&b.1));
            let cut = quietest.map_or(self.pos, |&(at, _)| at + BLOCK / 2);
            cuts.push(cut);
            self.start = cut;
            self.blocks.retain(|&(at, _)| at >= cut);
        }
        cuts
    }

    fn finish(&mut self) -> Option<u64> {
        (self.pos > self.start).then_some(self.pos)
    }
}

/// What the recording thread needs.
pub struct WriterJob {
    /// The take.
    pub session: u64,
    /// The capture's stream.
    pub stream: Box<dyn PcmStream>,
    /// The take's recording file, open for writing, and where it is.
    pub file: File,
    /// The file's path.
    pub path: PathBuf,
    /// Cuts the take into segments.
    pub segmenter: Box<dyn Segmenter>,
    /// The take's kept copy (docs/dictation.md §26.2), when the audio cache keeps it.
    pub archive: Option<ArchiveWriter>,
    /// Back to the engine.
    pub tx: mpsc::Sender<Internal>,
}

/// The recording thread (docs/dictation.md §22), on a blocking thread: read the take's stream,
/// write it to the recording file as 16-bit samples, fill a gap with silence and note it, hand every
/// chunk to the segmenter and report each segment it cuts ([`Internal::LongSegment`]), and to the
/// take's kept copy when there is one (§26.2). When the stream closes: the last segment, the
/// copy's last part and manifest, then [`Internal::LongClosed`] with the length, the gaps, a write
/// error if there was one (the file is incomplete from then on) and what the copy holds.
pub fn run_writer(job: WriterJob) {
    let WriterJob { session, mut stream, file, path, segmenter, archive, tx } = job;
    let mut out =
        TakeFile { session, file, path, segmenter, archive, tx, pcm: Vec::new(), bytes: Vec::new(), cuts: Vec::new(), since_sync: 0, total: 0, error: None };
    let mut samples = vec![0.0f32; 4096];
    let mut gaps = Vec::new();
    loop {
        // Closed before the reads: the samples pushed until it closed are all readable then, so an
        // empty read after it is the end. Asked after the read, a chunk pushed in between (the
        // recorder's last callback, then its stop) was left out of the file (2026-11-23).
        let was_closed = stream.is_closed();
        if let Some(missing) = stream.gap() {
            // The shell's buffer overflowed: silence keeps the timeline, and the span is noted.
            // The whole gap goes in now: the stream reports it once.
            gaps.push((out.total, out.total + missing));
            samples.fill(0.0);
            let mut left = missing;
            while left > 0 {
                let n = usize::try_from(left.min(samples.len() as u64)).unwrap_or(samples.len());
                out.take(&samples[..n]);
                left -= n as u64;
            }
            continue;
        }
        let n = stream.read(&mut samples);
        if n == 0 {
            if was_closed {
                break;
            }
            std::thread::sleep(WRITER_IDLE);
            continue;
        }
        out.take(&samples[..n]);
    }
    out.finish(merge_spans(gaps));
}

/// The recording thread's side of a take: its file, its segmenter, its kept copy, how far it got.
struct TakeFile {
    session: u64,
    file: File,
    path: PathBuf,
    segmenter: Box<dyn Segmenter>,
    archive: Option<ArchiveWriter>,
    tx: mpsc::Sender<Internal>,
    /// The block being written, as 16-bit samples.
    pcm: Vec<i16>,
    bytes: Vec<u8>,
    /// Where the segments end, for the copy's manifest.
    cuts: Vec<u64>,
    /// Samples written since the file was last flushed to the disk.
    since_sync: u64,
    total: u64,
    error: Option<String>,
}

impl TakeFile {
    /// Write `samples` (to the file, and to the kept copy), cut, and report every segment they end.
    fn take(&mut self, samples: &[f32]) {
        self.pcm.clear();
        self.pcm.extend(samples.iter().map(|&s| (s.clamp(-1.0, 1.0) * 32_767.0).round() as i16));
        if self.error.is_none()
            && let Err(e) = write_samples(&mut self.file, &self.pcm, &mut self.bytes)
        {
            tracing::warn!(session = self.session, error = %e, "the recording file could not be written");
            self.error = Some(e.to_string());
        }
        if let Some(archive) = &mut self.archive {
            archive.push(&self.pcm);
            self.since_sync += samples.len() as u64;
            if self.since_sync >= SYNC_EVERY && self.error.is_none() {
                self.since_sync = 0;
                if let Err(e) = self.file.sync_data() {
                    tracing::debug!(session = self.session, error = %e, "the recording file could not be flushed to the disk");
                }
            }
        }
        self.total += samples.len() as u64;
        for end in self.segmenter.push(samples) {
            self.cuts.push(end);
            let _ = self.tx.blocking_send(Internal::LongSegment { session: self.session, end });
        }
    }

    /// The last segment, the kept copy's last part and manifest, then the take's length, gaps and
    /// write error.
    fn finish(mut self, gaps: Vec<(u64, u64)>) {
        if let Some(end) = self.segmenter.finish() {
            self.cuts.push(end);
            let _ = self.tx.blocking_send(Internal::LongSegment { session: self.session, end });
        }
        let archive = self.archive.take().map(|a| a.finish(std::mem::take(&mut self.cuts), gaps.clone()));
        tracing::info!(session = self.session, seconds = self.total / RATE, gaps = gaps.len(), kept = archive.is_some(), "long take recorded");
        let _ = self.tx.blocking_send(Internal::LongClosed { session: self.session, path: self.path, total: self.total, gaps, error: self.error, archive });
    }
}

/// `samples` as 16-bit little-endian PCM, appended to `file` in one write.
fn write_samples(file: &mut File, samples: &[i16], bytes: &mut Vec<u8>) -> std::io::Result<()> {
    bytes.clear();
    for &v in samples {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    file.write_all(bytes)
}

/// Samples `start..end` of a recording file as a 16-bit mono WAV at 16 kHz.
pub fn read_segment(path: &Path, start: u64, end: u64) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start * 2))?;
    let len = usize::try_from(end.saturating_sub(start) * 2).map_err(std::io::Error::other)?;
    let mut raw = vec![0u8; len];
    file.read_exact(&mut raw)?;
    let pcm: Vec<i16> = raw.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
    Ok(wav::encode_pcm16(&pcm, PCM_SAMPLE_RATE_HZ))
}

/// Adjacent or overlapping spans as one.
fn merge_spans(mut spans: Vec<(u64, u64)>) -> Vec<(u64, u64)> {
    spans.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        match out.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => out.push((start, end)),
        }
    }
    out
}

/// `hh:mm:ss` of a sample position.
pub fn clock(sample: u64) -> String {
    let seconds = sample / RATE;
    format!("{:02}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
}

/// How often a segment is sent to the recogniser before its span counts as not recognised
/// (docs/dictation.md §22).
pub const SEGMENT_ATTEMPTS: u8 = 2;

/// Recognise one segment of a long take (docs/dictation.md §22): a silent segment is no text and
/// never reaches the recogniser; any other is recognised with the take's hint and glossary and
/// brought to the take's script (§17), as a whole take is. The engine and the local speech service
/// (§23) recognise their segments with this.
pub async fn recognize_segment(
    transcriber: &dyn Transcriber,
    wav: &[u8],
    language: Option<&str>,
    glossary: &[String],
    script: ChineseScript,
    call: &crate::usage::AsrCall,
) -> Result<Transcript, DictationError> {
    if wav::is_silent(wav) {
        return Ok(Transcript { text: String::new(), latency_ms: 0, model: None, backend_note: None, provider: None, fallback: None, glossary_sent: false });
    }
    transcriber.transcribe_as(wav, language, glossary, call).await.map(|t| Transcript { text: normalized(script, t.text.trim()), ..t })
}

/// The placeholder for a span nothing was recognised in (docs/dictation.md §22).
pub fn unrecognised(start: u64, end: u64) -> String {
    format!("[未识别 {}–{}]", clock(start), clock(end))
}

/// The text of a finished long take: each segment's text in order (`None`: it failed twice),
/// joined as sentences are (no space after a CJK character), and every span nothing was recognised
/// in — a failed segment, samples that went missing — as 「[未识别 hh:mm:ss–hh:mm:ss]」, adjacent
/// ones as one.
pub fn assemble(segments: &[(u64, u64, Option<String>)], gaps: &[(u64, u64)]) -> String {
    let failed = segments.iter().filter(|s| s.2.is_none()).map(|s| (s.0, s.1));
    let unrecognised_spans = merge_spans(failed.chain(gaps.iter().copied()).collect());
    let mut pieces: Vec<(u64, String)> = segments.iter().filter_map(|(start, _, text)| text.as_ref().map(|t| (*start, t.trim().to_owned()))).collect();
    pieces.extend(unrecognised_spans.into_iter().map(|(start, end)| (start, unrecognised(start, end))));
    pieces.sort_by_key(|p| p.0);
    let mut text = String::new();
    for (_, piece) in pieces {
        if piece.is_empty() {
            continue;
        }
        if !text.is_empty() {
            let separator = inject_separator(&text);
            text.push_str(separator);
        }
        text.push_str(&piece);
    }
    text
}

/// `<data_dir>/recordings`.
pub fn recordings_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(RECORDINGS_DIR)
}

/// Create a take's recording file in `dir` (readable and writable by this user only on Unix).
pub fn create_file(dir: &Path, session: u64, now_ms: u64) -> std::io::Result<(File, PathBuf)> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(format!("take-{now_ms}-{session}.pcm"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok((options.open(&path)?, path))
}

/// Remove the recording files an earlier run left behind (it ended while recording), and the kept
/// copies they started (docs/dictation.md §26.2): what the audio cache does not keep. Returns how
/// many takes' files went. A missing directory is nothing to clear.
pub fn clear_leftovers(dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let gone = match path.extension().and_then(|e| e.to_str()) {
            Some("pcm") => std::fs::remove_file(&path).is_ok(),
            Some(super::archive::PARTS_SUFFIX) if path.is_dir() => std::fs::remove_dir_all(&path).is_ok(),
            _ => false,
        };
        if gone {
            removed += 1;
        }
    }
    removed
}

/// Delete a take's recording file; a file that is already gone is not an error.
pub fn remove(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => tracing::debug!(path = %path.display(), "recording file removed"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(path = %path.display(), error = %e, "recording file could not be removed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A signal of `seconds`, loud except a 300 ms pause at the end of every 30 s.
    fn paced(seconds: u64) -> Vec<f32> {
        (0..seconds * RATE)
            .map(|i| {
                let into = i % (30 * RATE);
                if into >= 30 * RATE - 3 * BLOCK / 2 { 0.0 } else { 0.3 }
            })
            .collect()
    }

    /// The last chunk the audio thread pushes while the stream closes still goes into the file.
    /// Regression, 2026-11-23 (the review of the 边说边识别 tail fixes found the race that
    /// `run_live` had here too): the writer read the stream and asked whether it was closed only
    /// after an empty read, so a chunk pushed in between — the recorder's last callback, then its
    /// stop — was left out of a long take's file.
    #[test]
    fn regression_the_last_chunk_that_lands_while_the_stream_closes_is_written() {
        /// 1 s waiting; the first `is_closed` after an empty read pushes 0.1 s more and closes, as
        /// the audio thread's last callback and the recorder's stop would in between.
        struct ClosingStream {
            queue: std::collections::VecDeque<f32>,
            emptied: std::sync::atomic::AtomicBool,
            closed: std::sync::atomic::AtomicBool,
            last: parking_lot::Mutex<Option<Vec<f32>>>,
        }
        impl PcmStream for ClosingStream {
            fn read(&mut self, out: &mut [f32]) -> usize {
                if let Some(last) = self.last.lock().take() {
                    self.queue.extend(last);
                }
                let n = out.len().min(self.queue.len());
                for (slot, sample) in out.iter_mut().zip(self.queue.drain(..n)) {
                    *slot = sample;
                }
                self.emptied.store(n == 0, std::sync::atomic::Ordering::SeqCst);
                n
            }
            fn gap(&mut self) -> Option<u64> {
                None
            }
            fn is_closed(&self) -> bool {
                use std::sync::atomic::Ordering::SeqCst;
                if self.emptied.load(SeqCst) && !self.closed.swap(true, SeqCst) {
                    *self.last.lock() = Some(vec![0.3; RATE as usize / 10]);
                }
                self.closed.load(SeqCst)
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("take.pcm");
        let stream = ClosingStream {
            queue: vec![0.3; RATE as usize].into(),
            emptied: std::sync::atomic::AtomicBool::new(false),
            closed: std::sync::atomic::AtomicBool::new(false),
            last: parking_lot::Mutex::new(None),
        };
        let (tx, mut rx) = mpsc::channel(64);
        let job = WriterJob {
            session: 1,
            stream: Box::new(stream),
            file: File::create(&path).unwrap(),
            path,
            segmenter: Box::new(EnergySegmenter::new()),
            archive: None,
            tx,
        };
        run_writer(job);
        let mut total = None;
        while let Ok(event) = rx.try_recv() {
            if let Internal::LongClosed { total: t, .. } = event {
                total = Some(t);
            }
        }
        assert_eq!(total, Some(RATE + RATE / 10), "the chunk pushed while the stream closed was written");
    }

    #[test]
    fn the_fallback_cuts_in_the_pause_of_every_30_seconds() {
        let mut segmenter = EnergySegmenter::new();
        let signal = paced(95);
        let mut cuts = Vec::new();
        for chunk in signal.chunks(1234) {
            cuts.extend(segmenter.push(chunk));
        }
        // In the middle of the quietest block: the pause at 29.7–30.0 s.
        assert_eq!(cuts.len(), 3, "{cuts:?}");
        for (i, cut) in cuts.iter().enumerate() {
            let expected = (i as u64 + 1) * 30 * RATE - BLOCK / 2;
            assert_eq!(*cut, expected, "cut {i}");
        }
        assert_eq!(segmenter.finish(), Some(95 * RATE), "the rest ends the take");
        assert_eq!(segmenter.finish(), Some(95 * RATE));
    }

    /// The segments' lengths, the last one left out (it ends where the take does).
    fn lengths(cuts: &[u64]) -> Vec<u64> {
        let mut start = 0;
        cuts.iter()
            .map(|&cut| {
                let length = cut - start;
                start = cut;
                length
            })
            .collect()
    }

    /// docs/dictation.md §31: an imported file's 3–15 s segments, cut where it is quietest in the
    /// last 5 s before 15 s; a pause every 4 s puts every cut in a pause.
    #[test]
    fn a_bounded_cutter_keeps_its_segments_within_the_bounds() {
        let bounds = SegmentBounds { min: 3 * RATE, max: 15 * RATE };
        let loud: Vec<f32> = vec![0.3; (100 * RATE) as usize];
        let mut segmenter = EnergySegmenter::bounded(bounds);
        let mut cuts = Vec::new();
        for chunk in loud.chunks(1234) {
            cuts.extend(segmenter.push(chunk));
        }
        assert!(cuts.len() >= 6, "{cuts:?}");
        assert!(lengths(&cuts).iter().all(|l| (bounds.min..=bounds.max).contains(l)), "{:?}", lengths(&cuts));

        let paused: Vec<f32> = (0..100 * RATE).map(|i| if i % (4 * RATE) >= 4 * RATE - 3 * BLOCK / 2 { 0.0 } else { 0.3 }).collect();
        let mut segmenter = EnergySegmenter::bounded(bounds);
        let mut cuts = Vec::new();
        for chunk in paused.chunks(1234) {
            cuts.extend(segmenter.push(chunk));
        }
        assert!(lengths(&cuts).iter().all(|l| (bounds.min..=bounds.max).contains(l)), "{:?}", lengths(&cuts));
        for cut in &cuts {
            assert_eq!(paused[usize::try_from(*cut).unwrap()], 0.0, "cut at {} s is inside the sound", *cut as f64 / RATE as f64);
        }
        // Bounds narrower than the search window: the window shrinks to them.
        let tight = SegmentBounds { min: 4 * RATE, max: 6 * RATE };
        let mut segmenter = EnergySegmenter::bounded(tight);
        let cuts = segmenter.push(&loud[..(60 * RATE) as usize]);
        assert!(lengths(&cuts).iter().all(|l| (tight.min..=tight.max).contains(l)), "{:?}", lengths(&cuts));
    }

    /// Another length: a cut after 45 s, and a cut someone else made restarts the count.
    #[test]
    fn a_longer_cutter_restarts_where_it_was_told() {
        let mut segmenter = EnergySegmenter::cutting_after(45 * RATE);
        assert!(segmenter.push(&paced(40)).is_empty(), "nothing before 45 s");
        segmenter.cut_at(35 * RATE);
        segmenter.cut_at(50 * RATE);
        segmenter.cut_at(10 * RATE);
        // 45 s after the cut at 35 s the cutter looks at 75–80 s, where the signal is even (the
        // second slice pauses at 69.7 s): it cuts inside that window.
        let cuts = segmenter.push(&paced(60)[..(45 * RATE) as usize]);
        assert_eq!(cuts.len(), 1, "{cuts:?}");
        assert!((75 * RATE..=80 * RATE).contains(&cuts[0]), "{}", cuts[0] as f64 / RATE as f64);
        assert_eq!(EnergySegmenter::cutting_after(1).cut_after, FALLBACK_SEARCH, "at least the search window");
    }

    /// Without any pause the cut still comes within the last 5 s of 30.
    #[test]
    fn a_constant_signal_is_cut_between_25_and_30_seconds() {
        let mut segmenter = EnergySegmenter::new();
        let cuts = segmenter.push(&vec![0.2f32; (61 * RATE) as usize]);
        assert_eq!(cuts.len(), 2);
        assert!((25 * RATE..=30 * RATE).contains(&cuts[0]), "{}", cuts[0] as f64 / RATE as f64);
        assert!((cuts[0] + 25 * RATE..=cuts[0] + 30 * RATE).contains(&cuts[1]));
        let mut empty = EnergySegmenter::new();
        assert_eq!(empty.finish(), None, "nothing recorded, no segment");
    }

    /// Two hours of the paced signal: a cut in every 30 s, 240 of them (docs/dictation.md §22),
    /// and the last 100 ms after the last pause close the take.
    #[test]
    fn two_hours_make_240_segments() {
        let mut segmenter = EnergySegmenter::new();
        let mut cuts = 0;
        let period = paced(30);
        for _ in 0..240 {
            cuts += segmenter.push(&period).len();
        }
        assert_eq!(cuts, 240);
        assert_eq!(segmenter.finish(), Some(7200 * RATE));
    }

    #[test]
    fn clocks_and_placeholders() {
        assert_eq!(clock(0), "00:00:00");
        assert_eq!(clock(RATE * 3723), "01:02:03");
        assert_eq!(unrecognised(RATE * 60, RATE * 90), "[未识别 00:01:00–00:01:30]");
    }

    /// Segments join as sentences do; a failed segment and a gap next to it become one placeholder;
    /// a gap inside a recognised segment follows its text.
    #[test]
    fn the_text_joins_segments_and_marks_what_was_not_recognised() {
        let s = |a: u64, b: u64, t: Option<&str>| (a * RATE, b * RATE, t.map(str::to_owned));
        let segments = [s(0, 30, Some("第一段。")), s(30, 60, None), s(60, 90, Some("Second part.")), s(90, 120, Some("第四段"))];
        let gaps = [(60 * RATE, 62 * RATE), (100 * RATE, 101 * RATE)];
        assert_eq!(assemble(&segments, &gaps), "第一段。[未识别 00:00:30–00:01:02] Second part. 第四段[未识别 00:01:40–00:01:41]");
        assert_eq!(assemble(&[s(0, 5, Some("  "))], &[]), "", "an empty segment adds nothing");
        assert_eq!(merge_spans(vec![(5, 9), (1, 3), (3, 4), (8, 12)]), vec![(1, 4), (5, 12)]);
    }

    /// The file keeps 16-bit samples; a segment reads back as a WAV of exactly its samples.
    #[test]
    fn segments_read_back_from_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let (mut file, path) = create_file(dir.path(), 7, 1).unwrap();
        let samples: Vec<i16> = (0..1000).map(|i| (i as f32 / 1000.0 * 32_767.0).round() as i16).collect();
        write_samples(&mut file, &samples, &mut Vec::new()).unwrap();
        let wav_bytes = read_segment(&path, 100, 200).unwrap();
        let pcm = wav::pcm_data(&wav_bytes).unwrap();
        assert_eq!(pcm.len(), 200);
        assert_eq!(i16::from_le_bytes([pcm[0], pcm[1]]), (0.1f32 * 32_767.0).round() as i16);
        assert!(read_segment(&path, 900, 1100).is_err(), "past the end");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(create_file(dir.path(), 7, 1).is_err(), "never overwrites");
        std::fs::write(dir.path().join("keep.txt"), "x").unwrap();
        let parts = super::super::archive::parts_dir(&path);
        std::fs::create_dir_all(&parts).unwrap();
        std::fs::write(parts.join("part-00000.opus"), "x").unwrap();
        assert_eq!(clear_leftovers(dir.path()), 2, "the file and its copy's parts");
        assert!(dir.path().join("keep.txt").exists() && !parts.exists(), "only recordings go");
        assert_eq!(clear_leftovers(&dir.path().join("none")), 0);
        remove(&path);
    }
}

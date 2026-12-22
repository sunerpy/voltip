#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Long takes through the real core task (docs/dictation.md §22), on the dictation fakes: a take
//! that may run past two minutes is recorded to a file under `recordings/`, the core's own
//! segmenter cuts it about every 30 s, the segments are recognised in order while the take goes
//! on, and the text is put together at the stop. What was not recognised is marked with its time,
//! the AI clean-up and the paste depend on the text's length, and the file is removed whatever the
//! outcome. With the audio cache on (as by default), a take past two minutes leaves its compressed
//! copy there (§26.2): done, failed or cancelled, and a take an earlier run left behind is put
//! together from its parts and its file (§26.3).

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use voltip_core::audio_cache::{AUDIO_CACHE_DIR, AudioCacheView, KeptFormat, KeptStatus, RetakeModels};
use voltip_core::dictation::archive::{self, ArchiveWriter};
use voltip_core::dictation::fakes::{
    FAKE_STREAMING_MODEL_ID, FakeAudio, FakeInjector, FakeModels, FakeRefiner, FakeStreaming, FakeTranscriber, factory_by_model, fake_engines, ports_with,
};
use voltip_core::dictation::long::{self, REFINE_SKIPPED, TOO_LONG_TO_PASTE};
use voltip_core::dictation::{ClipboardCode, SegmentProgress, Via};
use voltip_core::{
    Activation, AppCore, AudioCacheSettings, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, DictationStatus, EdgeSource, EngineSettings,
    FailureCode, FallbackModel, FallbackSettings, HistoryEntry, Outcome, OutputMode, ProviderId, RecordingSettings, RecordingSource, Segment, Settings,
    SettingsStore, SwitchRefusal, TakeKind, now_ms,
};
use voltip_identity::MemorySecretStore;

/// How long one step may take: a debug build writes, cuts and reads back two hours of the fake
/// signal in one of them.
const STEP: Duration = Duration::from_secs(90);

/// 16-bit samples at 16 kHz: the size of `seconds` of a recording file.
fn file_bytes(seconds: u64) -> u64 {
    seconds * u64::from(voltip_core::dictation::PCM_SAMPLE_RATE_HZ) * 2
}

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
    transcriber: Arc<FakeTranscriber>,
    refiner: Arc<FakeRefiner>,
    injector: Arc<FakeInjector>,
    dir: tempfile::TempDir,
}

/// The core on `audio`, recording up to `max_minutes`, with a refiner that answers 「润色后的全文。」.
fn start(audio: FakeAudio, transcriber: FakeTranscriber, injector: FakeInjector, max_minutes: u16) -> Node {
    start_in(tempfile::tempdir().unwrap(), audio, transcriber, injector, max_minutes)
}

fn start_in(dir: tempfile::TempDir, audio: FakeAudio, transcriber: FakeTranscriber, injector: FakeInjector, max_minutes: u16) -> Node {
    start_with(dir, audio, transcriber, injector, max_minutes, None, FakeRefiner::ok("润色后的全文。"))
}

/// [`start`] in a streaming mode (docs/dictation.md §12), its model installed and `streaming` the
/// recogniser; no clean-up.
fn start_streaming(audio: FakeAudio, transcriber: FakeTranscriber, streaming: FakeStreaming, mode: OutputMode) -> Node {
    start_with(tempfile::tempdir().unwrap(), audio, transcriber, FakeInjector::paste(), 10, Some((streaming, mode)), FakeRefiner::ok("润色后的全文。"))
}

fn start_with(
    dir: tempfile::TempDir,
    audio: FakeAudio,
    transcriber: FakeTranscriber,
    injector: FakeInjector,
    max_minutes: u16,
    streaming: Option<(FakeStreaming, OutputMode)>,
    refiner: FakeRefiner,
) -> Node {
    let recording = RecordingSettings { max_minutes, ..RecordingSettings::default() };
    let engines = match &streaming {
        Some((_, mode)) => EngineSettings { output_mode: *mode, provider_preview: true, local_preview: true, refine_enabled: false, ..fake_engines() },
        None => fake_engines(),
    };
    SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, engines, recording, ..Settings::default() }).unwrap();
    let transcriber = Arc::new(transcriber);
    let refiner = Arc::new(refiner);
    let injector = Arc::new(injector);
    let mut ports = ports_with(Arc::new(audio), transcriber.clone(), Some(refiner.clone()), injector.clone());
    if let Some((streaming, _)) = streaming {
        ports.models = Some(Arc::new(FakeModels::new(1).with_installed(FAKE_STREAMING_MODEL_ID)));
        ports.streaming = Some(Arc::new(streaming));
    }
    let mut config = CoreConfig::new(dir.path().to_path_buf());
    config.default_device_name = "Long Test".into();
    let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
    Node { handle, events, transcriber, refiner, injector, dir }
}

async fn wait<T>(node: &mut Node, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
    let deadline = Instant::now() + STEP;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let ev = tokio::time::timeout(left, node.events.recv()).await.expect("event in time").expect("core alive");
        if let Some(v) = pick(&ev) {
            return v;
        }
    }
}

/// Every dictation status until one `pred` holds for (returned last).
async fn statuses_until(node: &mut Node, mut pred: impl FnMut(&DictationStatus) -> bool) -> Vec<DictationStatus> {
    let mut seen = Vec::new();
    loop {
        let status = wait(node, |e| if let CoreEvent::Dictation(s) = e { Some(s.clone()) } else { None }).await;
        let done = pred(&status);
        seen.push(status);
        if done {
            return seen;
        }
    }
}

fn listening_with(status: &DictationStatus, segments: SegmentProgress) -> bool {
    matches!(status.phase, DictationPhase::Listening { .. }) && status.segments == Some(segments)
}

async fn ready(node: &mut Node) {
    wait(node, |e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
}

/// Stop the take and return its terminal phase and every status on the way.
async fn stop(node: &mut Node) -> (DictationPhase, Vec<DictationStatus>) {
    node.handle.send(CoreCommand::DictationStop).await.unwrap();
    let seen = statuses_until(node, |s| s.phase.is_terminal()).await;
    (seen.last().unwrap().phase.clone(), seen)
}

async fn newest_entry(node: &mut Node) -> HistoryEntry {
    wait(node, |e| if let CoreEvent::History { recent, .. } = e { recent.first().cloned() } else { None }).await
}

/// The recording files in `dir` right now.
fn recordings(dir: &Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(long::recordings_dir(dir)).map(|entries| entries.flatten().map(|e| e.path()).collect()).unwrap_or_default()
}

/// The takes' raw recording files in `dir` right now; a kept copy's parts sit beside them.
fn pcm_files(dir: &Path) -> Vec<std::path::PathBuf> {
    recordings(dir).into_iter().filter(|p| p.extension().is_some_and(|e| e == "pcm")).collect()
}

/// Wait until the take's recording file holds `seconds`: the device is open and the fake's stream
/// has been read (a stop before that is a stop while the device opens — a take of nothing).
async fn wait_recorded(dir: &Path, seconds: u64) {
    let deadline = Instant::now() + STEP;
    loop {
        let files = pcm_files(dir);
        if files.len() == 1 && std::fs::metadata(&files[0]).is_ok_and(|m| m.len() == file_bytes(seconds)) {
            return;
        }
        assert!(Instant::now() < deadline, "no recording of {seconds} s: {files:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The recording thread reports its end after the take's: wait for the file to go, and the copy's
/// parts (removed, or moved into the audio cache).
async fn wait_no_recordings(dir: &Path) {
    let deadline = Instant::now() + STEP;
    while !recordings(dir).is_empty() {
        assert!(Instant::now() < deadline, "the recording file stayed: {:?}", recordings(dir));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The recordings the audio cache holds on disk in `dir`: its files and directories but the index.
fn kept_files(dir: &Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(dir.join(AUDIO_CACHE_DIR))
        .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.extension().is_none_or(|e| e != "json")).collect())
        .unwrap_or_default()
}

/// The audio cache once `done` holds for it (docs/dictation.md §26).
async fn cache_until(node: &mut Node, mut done: impl FnMut(&AudioCacheView) -> bool) -> AudioCacheView {
    wait(node, |e| if let CoreEvent::AudioCache(v) = e { done(v).then(|| v.clone()) } else { None }).await
}

/// 「第1段。」 … 「第n段。」, as the numbered fake answers calls `from..=to`.
fn numbered(from: usize, to: usize) -> String {
    (from..=to).map(|n| format!("第{n}段。")).collect()
}

/// docs/dictation.md §29: a long take's segments recognised on the CPU after the GPU failed leave
/// that note in the history.
#[tokio::test]
async fn a_long_take_keeps_its_segments_backend_note() {
    let transcriber = FakeTranscriber::numbered(0, &[], Duration::ZERO).with_note(voltip_core::dictation::AsrNote::GpuOffUntilRestart);
    let mut node = start(FakeAudio::speech().long(150), transcriber, FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| s.segments.is_some_and(|c| c.done >= 1)).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(done, DictationPhase::Done { .. }), "{done:?}");
    let entry = newest_entry(&mut node).await;
    assert!(entry.segments.is_some(), "a long take");
    assert_eq!(entry.asr_note, Some(voltip_core::dictation::AsrNote::GpuOffUntilRestart));
}

/// Ten minutes: the segments past the first two are recognised while the take goes on and the
/// status counts them; every one is read back from the file (none longer than 30 s); at the stop
/// the text is the segments in order, cleaned up (it is short), pasted, and kept with its segments
/// in the history; the recording file goes, and the take's compressed copy stays in the audio
/// cache, linked to the entry.
#[tokio::test]
async fn a_long_take_is_recognised_in_segments_while_it_records() {
    let mut node = start(FakeAudio::speech().long(600), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    // Cut at 29.9 s, 59.9 s … 599.9 s (the pause before every 30 s mark): 20 segments.
    let seen = statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 20, total: 20 })).await;
    let listening = seen.last().unwrap();
    assert_eq!(listening.source, Some(RecordingSource::Microphone));
    let counts: Vec<SegmentProgress> = seen.iter().filter_map(|s| s.segments).collect();
    assert!(counts.iter().all(|c| c.total > 4), "nothing is recognised within the first two minutes: {counts:?}");
    assert_eq!(node.transcriber.calls(), 20);
    let durations = node.transcriber.durations_ms();
    assert_eq!(durations[0], 29_900);
    assert!(durations[1..].iter().all(|&d| d == 30_000), "{durations:?}");
    let files = pcm_files(node.dir.path());
    assert_eq!(files.len(), 1, "{files:?}");
    assert!(files[0].file_name().unwrap().to_string_lossy().starts_with("take-"));
    assert_eq!(std::fs::metadata(&files[0]).unwrap().len(), file_bytes(600));
    assert!(archive::parts_dir(&files[0]).is_dir(), "its copy is written beside it");

    let (done, seen) = stop(&mut node).await;
    let expected = numbered(1, 20);
    match &done {
        DictationPhase::Done { text, raw_text, refined, duration_ms, via, segments, .. } => {
            assert_eq!(raw_text, &expected);
            assert_eq!(text, "润色后的全文。");
            assert!(refined);
            assert_eq!(*duration_ms, 600_000);
            assert_eq!(*via, Via::Paste);
            assert_eq!(segments.as_ref().map(Vec::len), Some(20));
        }
        other => panic!("{other:?}"),
    }
    assert!(
        seen.iter().any(|s| matches!(s.phase, DictationPhase::Processing { .. }) && s.segments == Some(SegmentProgress { done: 21, total: 21 })),
        "the last, silent piece is counted too: {seen:?}"
    );
    assert!(seen.last().unwrap().segments.is_none(), "the count ends with the take");
    assert_eq!(node.transcriber.calls(), 20, "the silent last 100 ms were not uploaded");
    assert_eq!(node.refiner.inputs()[0].0, expected, "the clean-up gets the whole text");
    assert_eq!(node.injector.injected(), vec!["润色后的全文。".to_owned()]);
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.duration_ms, 600_000);
    assert_eq!(entry.raw_text, expected);
    let segments = entry.segments.unwrap();
    assert_eq!(segments.len(), 20, "the silent piece is left out");
    assert_eq!(segments[0], Segment { text: "第1段。".into(), refined: None, start_ms: 0, end_ms: 29_900 });
    assert_eq!(segments[19], Segment { text: "第20段。".into(), refined: None, start_ms: 569_900, end_ms: 599_900 });
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status == KeptStatus::Recognized { entry: entry.id })).await;
    let [kept] = cache.recordings.as_slice() else { panic!("{cache:?}") };
    assert_eq!((kept.format, kept.duration_ms), (KeptFormat::Opus, 600_000));
    // At most 61 bytes a 20 ms packet and the pages' headers: under 3200 bytes a second.
    assert!(kept.bytes > 0 && kept.bytes < 600 * 3_200, "{} bytes", kept.bytes);
    let manifest = archive::read_manifest(&node.dir.path().join(AUDIO_CACHE_DIR).join(kept.id.to_string())).unwrap();
    assert_eq!((manifest.total, manifest.parts), (600 * long::RATE, 20));
    assert_eq!(manifest.cuts.len(), 21, "the recording thread's cuts, the last silent piece's too");
    assert!(manifest.gaps.is_empty());
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A take of two minutes or less is a whole take as before (docs/dictation.md §22): its file is
/// dropped, the in-memory recording goes to the transcriber once, and no count is ever shown; the
/// cache keeps that recording as a WAV and drops the copy its file started. One second more and
/// the text comes from the file's five segments, and the copy is what the cache keeps.
#[tokio::test]
async fn the_two_minute_boundary_keeps_short_takes_as_they_were() {
    let mut node = start(FakeAudio::speech().long(120), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    let mut seen = statuses_until(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    wait_recorded(node.dir.path(), 120).await;
    let (done, rest) = stop(&mut node).await;
    seen.extend(rest);
    assert!(seen.iter().all(|s| s.segments.is_none()), "{seen:?}");
    assert!(matches!(&done, DictationPhase::Done { raw_text, segments: None, .. } if raw_text == "第1段。"), "{done:?}");
    assert_eq!(node.transcriber.durations_ms(), vec![1_500], "the fake's in-memory take, once");
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.segments, None);
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status.entry() == Some(entry.id))).await;
    assert_eq!(cache.recordings.iter().map(|r| (r.format, r.duration_ms)).collect::<Vec<_>>(), vec![(KeptFormat::Wav, 1_500)]);
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    let mut node = start(FakeAudio::speech().long(121), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    wait_recorded(node.dir.path(), 121).await;
    assert_eq!(node.transcriber.calls(), 0, "nothing is recognised within the first two minutes");
    let (done, _) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Done { raw_text, duration_ms: 121_000, .. } if *raw_text == numbered(1, 5)), "{done:?}");
    assert_eq!(node.transcriber.durations_ms(), vec![29_900, 30_000, 30_000, 30_000, 1_100]);
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.segments.map(|s| s.len()), Some(5));
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status.entry() == Some(entry.id))).await;
    assert_eq!(cache.recordings.iter().map(|r| (r.format, r.duration_ms)).collect::<Vec<_>>(), vec![(KeptFormat::Opus, 121_000)]);
    wait_no_recordings(node.dir.path()).await;
    // 重新识别 reads the copy back along the cuts its recording thread made, onto the clipboard.
    node.handle.send(CoreCommand::AudioRetake { id: cache.recordings[0].id, models: RetakeModels::default() }).await.unwrap();
    let seen = statuses_until(&mut node, |s| s.phase.is_terminal()).await;
    let done = &seen.last().unwrap().phase;
    assert!(matches!(done, DictationPhase::Done { raw_text, via: Via::Clipboard, duration_ms: 121_000, .. } if *raw_text == numbered(6, 10)), "{done:?}");
    assert_eq!(node.transcriber.durations_ms()[5..], [29_900, 30_000, 30_000, 30_000, 1_100]);
    assert_eq!(node.injector.injected().len(), 1, "the retake is not pasted");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A segment that fails twice is marked with its time and the take goes on; so are the samples the
/// shell's buffer lost. A take nobody could recognise fails like a whole take and keeps no text;
/// its copy stays in the audio cache as failed, to be recognised again.
#[tokio::test]
async fn what_was_not_recognised_is_marked_and_the_rest_goes_on() {
    // Segment 2 fails on calls 2 and 3; 3 s go missing at 1:40, inside segment 4.
    let audio = FakeAudio::speech().long(200).with_gap(100, 3);
    let mut node = start(audio, FakeTranscriber::numbered(0, &[2, 3], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 6, total: 6 })).await;
    assert_eq!(node.transcriber.calls(), 7, "segment 2 was tried twice");
    let (done, _) = stop(&mut node).await;
    let expected = "第1段。[未识别 00:00:29–00:00:59] 第4段。第5段。[未识别 00:01:40–00:01:43] 第6段。第7段。第8段。";
    assert!(matches!(&done, DictationPhase::Done { raw_text, .. } if raw_text == expected), "{done:?}");
    let segments = newest_entry(&mut node).await.segments.unwrap();
    assert_eq!(segments.len(), 7);
    assert_eq!(segments[1], Segment { text: "[未识别 00:00:29–00:00:59]".into(), refined: None, start_ms: 29_900, end_ms: 59_900 });
    assert_eq!(segments[3].text, "第5段。", "the lost samples are marked in the text only");
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    let mut node = start(FakeAudio::speech().long(150), FakeTranscriber::err("503 service unavailable"), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Failed { code: FailureCode::Asr, message, text: None } if message.contains("503")), "{done:?}");
    assert_eq!(node.transcriber.calls(), 10, "each of the five segments with speech was tried twice");
    assert!(node.injector.injected().is_empty(), "placeholders alone are never pasted");
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| matches!(r.status, KeptStatus::Failed { code: FailureCode::Asr, .. }))).await;
    assert_eq!(cache.recordings.iter().map(|r| (r.format, r.duration_ms)).collect::<Vec<_>>(), vec![(KeptFormat::Opus, 150_000)]);
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Cancelling a long take stops its recognition and removes its file; past two minutes its copy
/// stays in the audio cache as cancelled (docs/dictation.md §26.3), within them it goes too. A file
/// an earlier run left behind without a copy (it ended while recording) is removed when the core
/// starts.
#[tokio::test]
async fn a_cancelled_long_take_keeps_its_copy_and_a_bare_leftover_is_removed() {
    let slow = FakeTranscriber::numbered(0, &[], Duration::from_millis(200));
    let mut node = start(FakeAudio::speech().long(300), slow, FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. }) && s.segments.is_some()).await;
    assert_eq!(pcm_files(node.dir.path()).len(), 1);
    node.handle.send(CoreCommand::DictationCancel).await.unwrap();
    let seen = statuses_until(&mut node, |s| s.phase.is_terminal()).await;
    assert_eq!(seen.last().unwrap().phase, DictationPhase::CANCELLED);
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status == KeptStatus::Cancelled)).await;
    // The fake's stream gives its five minutes whatever the stop; a microphone ends at the cancel.
    assert_eq!(cache.recordings.iter().map(|r| (r.format, r.duration_ms)).collect::<Vec<_>>(), vec![(KeptFormat::Opus, 300_000)]);
    wait_no_recordings(node.dir.path()).await;
    let calls = node.transcriber.calls();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(node.transcriber.calls(), calls, "no segment is recognised after the cancel");
    assert!(node.injector.injected().is_empty());
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    let mut node = start(FakeAudio::speech().long(60), FakeTranscriber::ok("x"), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. })).await;
    wait_recorded(node.dir.path(), 60).await;
    node.handle.send(CoreCommand::DictationCancel).await.unwrap();
    statuses_until(&mut node, |s| s.phase.is_terminal()).await;
    wait_no_recordings(node.dir.path()).await;
    assert!(kept_files(node.dir.path()).is_empty(), "a minute cancelled keeps nothing: {:?}", kept_files(node.dir.path()));
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    let dir = tempfile::tempdir().unwrap();
    let left = long::recordings_dir(dir.path());
    std::fs::create_dir_all(&left).unwrap();
    std::fs::write(left.join("take-1-1.pcm"), [0u8; 64]).unwrap();
    std::fs::write(left.join("notes.txt"), "not a recording").unwrap();
    let mut node = start_in(dir, FakeAudio::speech(), FakeTranscriber::ok("x"), FakeInjector::paste(), 10);
    ready(&mut node).await;
    assert_eq!(recordings(node.dir.path()), vec![left.join("notes.txt")], "only recordings are removed");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// The core with the audio cache off (docs/dictation.md §26.1), in `dir`, on `audio`.
fn start_without_cache(dir: tempfile::TempDir, audio: FakeAudio) -> Node {
    let recording = RecordingSettings { max_minutes: 10, ..RecordingSettings::default() };
    let audio_cache = AudioCacheSettings { enabled: false, ..AudioCacheSettings::default() };
    SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, engines: fake_engines(), recording, audio_cache, ..Settings::default() }).unwrap();
    let transcriber = Arc::new(FakeTranscriber::numbered(0, &[], Duration::ZERO));
    let (refiner, injector) = (Arc::new(FakeRefiner::ok("润色后的全文。")), Arc::new(FakeInjector::paste()));
    let ports = ports_with(Arc::new(audio), transcriber.clone(), Some(refiner.clone()), injector.clone());
    let mut config = CoreConfig::new(dir.path().to_path_buf());
    config.default_device_name = "Long Test".into();
    let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
    Node { handle, events, transcriber, refiner, injector, dir }
}

/// With the audio cache off, a long take writes no copy and keeps nothing; what a run with it on
/// left behind goes when the core starts, its parts too (docs/dictation.md §26.3).
#[tokio::test]
async fn without_the_audio_cache_a_long_take_keeps_no_copy() {
    let dir = tempfile::tempdir().unwrap();
    let left = long::recordings_dir(dir.path());
    std::fs::create_dir_all(&left).unwrap();
    let pcm = left.join("take-1700000000000-3.pcm");
    std::fs::write(&pcm, [0u8; 64]).unwrap();
    let mut writer = ArchiveWriter::create(&archive::parts_dir(&pcm)).unwrap();
    writer.push(&vec![0i16; usize::try_from(archive::PART_SAMPLES).unwrap()]);
    drop(writer);
    let mut node = start_without_cache(dir, FakeAudio::speech().long(150));
    ready(&mut node).await;
    assert!(recordings(node.dir.path()).is_empty(), "{:?}", recordings(node.dir.path()));
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let files = recordings(node.dir.path());
    assert!(files.len() == 1 && files[0].extension().is_some_and(|e| e == "pcm"), "the file and no copy: {files:?}");
    let (done, _) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Done { raw_text, .. } if *raw_text == numbered(1, 5)), "{done:?}");
    wait_no_recordings(node.dir.path()).await;
    assert!(kept_files(node.dir.path()).is_empty(), "nothing is kept: {:?}", kept_files(node.dir.path()));
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A tone, quiet for 300 ms before every 30 s mark, where the fake stream's signal pauses too.
fn tone(i: u64) -> i16 {
    let period = 30 * long::RATE;
    if i % period >= period - 3 * long::RATE / 10 {
        return 0;
    }
    let t = i as f32 / long::RATE as f32;
    ((t * 220.0 * std::f32::consts::TAU).sin() * 9_830.0) as i16
}

/// A take an earlier run left behind mid-take (docs/dictation.md §26.3): its part on disk stays,
/// the rest of its raw file is encoded, and it joins the audio cache as interrupted, with the time
/// its file's name gives. 重新识别 cuts it into segments again where it pauses, recognises them in
/// order and puts the text on the clipboard; the recording then points at the new entry.
#[tokio::test]
async fn a_take_left_behind_is_put_together_and_recognised_again() {
    let dir = tempfile::tempdir().unwrap();
    let left = long::recordings_dir(dir.path());
    std::fs::create_dir_all(&left).unwrap();
    let samples: Vec<i16> = (0..70 * long::RATE).map(tone).collect();
    let pcm = left.join("take-1700000000000-3.pcm");
    std::fs::write(&pcm, samples.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
    // The run stopped after the first part was written, before the manifest.
    let mut writer = ArchiveWriter::create(&archive::parts_dir(&pcm)).unwrap();
    writer.push(&samples[..usize::try_from(archive::PART_SAMPLES).unwrap()]);
    drop(writer);
    assert!(archive::part_path(&archive::parts_dir(&pcm), 0).is_file());

    let mut node = start_in(dir, FakeAudio::speech(), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    let cache = cache_until(&mut node, |v| !v.recordings.is_empty()).await;
    let [kept] = cache.recordings.as_slice() else { panic!("{cache:?}") };
    assert_eq!((kept.format, kept.duration_ms, kept.at_ms), (KeptFormat::Opus, 70_000, 1_700_000_000_000));
    assert_eq!(kept.status, KeptStatus::Interrupted);
    assert!(recordings(node.dir.path()).is_empty(), "the raw file went, the parts moved into the cache");
    let manifest = archive::read_manifest(&node.dir.path().join(AUDIO_CACHE_DIR).join(kept.id.to_string())).unwrap();
    assert_eq!((manifest.total, manifest.parts), (70 * long::RATE, 3));
    assert!(manifest.cuts.is_empty() && manifest.gaps.is_empty(), "{manifest:?}");

    let id = kept.id;
    node.handle.send(CoreCommand::AudioRetake { id, models: RetakeModels::default() }).await.unwrap();
    let seen = statuses_until(&mut node, |s| s.phase.is_terminal()).await;
    match &seen.last().unwrap().phase {
        DictationPhase::Done { raw_text, text, via, segments, duration_ms, .. } => {
            assert_eq!(raw_text, &numbered(1, 3));
            assert_eq!(text, "润色后的全文。");
            assert_eq!(*via, Via::Clipboard);
            assert_eq!(segments.as_ref().map(Vec::len), Some(3));
            assert_eq!(*duration_ms, 70_000);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(node.transcriber.durations_ms(), vec![29_900, 30_000, 10_100], "cut again where it pauses");
    assert!(node.injector.injected().is_empty(), "never pasted");
    assert_eq!(node.injector.clipboard_copies(), vec!["润色后的全文。".to_owned()]);
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.segments.map(|s| s.len()), Some(3));
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status == KeptStatus::Recognized { entry: entry.id })).await;
    assert_eq!(cache.recordings.len(), 1, "the same recording, now linked to the entry");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A stop while the segments are still with the recogniser: `Processing` counts them as they come
/// back, and the text keeps their order.
#[tokio::test]
async fn a_stop_while_segments_are_recognised_waits_for_all_of_them() {
    let slow = FakeTranscriber::numbered(0, &[], Duration::from_millis(80));
    let mut node = start(FakeAudio::speech().long(600), slow, FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| matches!(s.phase, DictationPhase::Listening { .. }) && s.segments.is_some_and(|c| c.done >= 1)).await;
    let (done, seen) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Done { raw_text, .. } if *raw_text == numbered(1, 20)), "{done:?}");
    let counts: Vec<SegmentProgress> = seen.iter().filter(|s| matches!(s.phase, DictationPhase::Processing { .. })).filter_map(|s| s.segments).collect();
    assert!(counts.len() >= 2 && counts.windows(2).all(|w| w[0].done <= w[1].done), "{counts:?}");
    assert!(counts.first().is_some_and(|c| c.done < c.total), "the stop came before the last segment: {counts:?}");
    assert_eq!(counts.last(), Some(&SegmentProgress { done: 21, total: 21 }));
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Two hours of the fake signal, as fast as it can be read (docs/dictation.md §22): 240 segments
/// of at most 30 s, read back one at a time — the take never sits in memory — and one text; its
/// copy is kept in 240 parts (§26.2).
#[tokio::test]
async fn two_hours_make_240_segments() {
    let mut node = start(FakeAudio::speech().long(7_200), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 120);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 240, total: 240 })).await;
    let files = pcm_files(node.dir.path());
    assert_eq!(files.len(), 1, "{files:?}");
    assert_eq!(std::fs::metadata(&files[0]).unwrap().len(), file_bytes(7_200));
    let (done, _) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Done { raw_text, duration_ms: 7_200_000, .. } if *raw_text == numbered(1, 240)), "{done:?}");
    let durations = node.transcriber.durations_ms();
    assert_eq!(durations.len(), 240);
    assert!(durations.iter().all(|&d| d <= 30_000), "{:?}", durations.iter().max());
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.segments.map(|s| s.len()), Some(240));
    // The longest take the settings allow is kept whole: 240 parts, well within the cache's limits.
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status == KeptStatus::Recognized { entry: entry.id })).await;
    let kept = &cache.recordings[0];
    assert_eq!((kept.format, kept.duration_ms), (KeptFormat::Opus, 7_200_000));
    assert!(kept.bytes < 7_200 * 3_200, "{} bytes", kept.bytes);
    let manifest = archive::read_manifest(&node.dir.path().join(AUDIO_CACHE_DIR).join(kept.id.to_string())).unwrap();
    assert_eq!(manifest.parts, 240);
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Issue #299: a long recording was skipped even when 重新识别 chose a personal LLM for it.
#[tokio::test]
async fn regression_issue_299_a_long_retake_uses_its_own_llm_and_keeps_the_paste_limit() {
    use voltip_core::audio_cache::PolishChoice;

    let rewrite = "长".repeat(long::PASTE_MAX_CHARS + 1);
    let mut node = start_with(
        tempfile::tempdir().unwrap(),
        FakeAudio::speech().long(150),
        FakeTranscriber::numbered(410, &[], Duration::ZERO),
        FakeInjector::paste(),
        10,
        None,
        FakeRefiner::ok(&rewrite),
    );
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(done, DictationPhase::Done { refined: false, .. }));
    let entry = newest_entry(&mut node).await;
    let cache = cache_until(&mut node, |v| v.recordings.first().is_some_and(|r| r.status.entry() == Some(entry.id))).await;
    let id = cache.recordings[0].id;
    let models = RetakeModels { refine: Some(PolishChoice::Remote { provider: ProviderId::Ollama, model: "personal".into() }), ..Default::default() };
    node.handle.send(CoreCommand::AudioRetake { id, models }).await.unwrap();
    let seen = statuses_until(&mut node, |s| s.phase.is_terminal()).await;
    assert!(matches!(&seen.last().unwrap().phase, DictationPhase::Done { raw_text, refined: true, via: Via::Clipboard, .. }
        if raw_text.chars().count() > long::REFINE_MAX_CHARS));
    assert_eq!(node.refiner.calls(), 1);
    assert_eq!(newest_entry(&mut node).await.refine_provider, Some(ProviderId::Ollama));

    // The same LLM now selected for ordinary takes: the final length still protects a paste.
    let mut engines = fake_engines();
    engines.llm_provider = ProviderId::Ollama;
    engines.providers.entry(ProviderId::Ollama).or_default().llm_model = Some("personal".into());
    node.handle.send(CoreCommand::SetEngines(engines)).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Engines(s) if s.llm_provider == Some(ProviderId::Ollama)).then_some(())).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(done, DictationPhase::Done { refined: true, clipboard_code: Some(ClipboardCode::TooLong), .. }));
    assert_eq!(node.refiner.calls(), 2);
    assert_eq!(node.injector.clipboard_copies(), [rewrite.clone(), rewrite]);
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Issue #299: streaming_final and a file-backed take must agree on using the personal LLM.
#[tokio::test]
async fn regression_issue_299_a_long_streaming_final_is_polished_once() {
    let text = "字".repeat(long::REFINE_MAX_CHARS + 1);
    let streaming = FakeStreaming::words(vec![text.clone()], 1);
    let mut node = start_streaming(FakeAudio::speech().long(150), FakeTranscriber::err("unexpected"), streaming, OutputMode::StreamingFinal);
    ready(&mut node).await;
    let mut engines = EngineSettings {
        output_mode: OutputMode::StreamingFinal,
        llm_provider: ProviderId::Ollama,
        local_preview: true,
        refine_enabled: true,
        ..fake_engines()
    };
    engines.providers.entry(ProviderId::Ollama).or_default().llm_model = Some("personal".into());
    node.handle.send(CoreCommand::SetEngines(engines)).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Engines(s) if s.llm_provider == Some(ProviderId::Ollama)).then_some(())).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| matches!(&s.phase, DictationPhase::Listening { live: Some(words), .. } if !words.committed.is_empty())).await;
    wait_recorded(node.dir.path(), 150).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(done, DictationPhase::Done { refined: true, mode: OutputMode::StreamingFinal, .. }));
    assert_eq!(node.refiner.inputs(), [(text, Vec::new())]);
    assert_eq!(node.injector.injected(), ["润色后的全文。"]);
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Past 2000 characters the built-in service skips the clean-up (the history's presets take it in parts); past
/// 5000 it is left on the clipboard instead of pasted, and the history says why.
#[tokio::test]
async fn long_texts_skip_the_clean_up_and_very_long_ones_the_paste() {
    // 20 segments of 「第n段」 + 100 字 + 「。」: about 2100 characters.
    let mut node = start(FakeAudio::speech().long(600), FakeTranscriber::numbered(100, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 20, total: 20 })).await;
    let (done, _) = stop(&mut node).await;
    match &done {
        DictationPhase::Done { text, raw_text, refined, refine_error, via, chars, .. } => {
            assert!((2_001..5_000).contains(chars), "{chars}");
            assert_eq!(text, raw_text);
            assert!(!refined);
            assert_eq!(refine_error.as_deref(), Some(REFINE_SKIPPED));
            assert_eq!(*via, Via::Paste);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(node.refiner.calls(), 0);
    assert_eq!(node.injector.injected().len(), 1);
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    // 250 字 each: about 5100 characters.
    let mut node = start(FakeAudio::speech().long(600), FakeTranscriber::numbered(250, &[], Duration::ZERO), FakeInjector::paste(), 10);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 20, total: 20 })).await;
    let (done, _) = stop(&mut node).await;
    let text = match &done {
        DictationPhase::Done { text, via: Via::Clipboard, chars, .. } if *chars > 5_000 => text.clone(),
        other => panic!("{other:?}"),
    };
    assert!(node.injector.injected().is_empty(), "never pasted");
    assert_eq!(node.injector.clipboard_copies(), vec![text]);
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.outcome, Outcome::Clipboard { reason: TOO_LONG_TO_PASTE.into(), code: Some(ClipboardCode::TooLong) });
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// `streaming_final` whose stream cannot start falls back to the whole take (docs/dictation.md
/// §12); a long one takes it from the file, segment by segment, as a whole take would.
#[tokio::test]
async fn a_long_streaming_take_that_falls_back_takes_its_text_from_the_file() {
    let streaming = FakeStreaming::failing_open("模型未下载");
    let mut node = start_streaming(FakeAudio::speech().long(200), FakeTranscriber::numbered(0, &[], Duration::ZERO), streaming, OutputMode::StreamingFinal);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 6, total: 6 })).await;
    let (done, _) = stop(&mut node).await;
    match &done {
        DictationPhase::Done { raw_text, mode, live_error, duration_ms, .. } => {
            assert_eq!(raw_text, &numbered(1, 7));
            assert_eq!(*mode, OutputMode::WholeTake);
            assert!(live_error.as_deref().is_some_and(|e| e.contains("模型未下载")), "{live_error:?}");
            assert_eq!(*duration_ms, 200_000);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(newest_entry(&mut node).await.segments.map(|s| s.len()), Some(7));
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// `live_inject` failing after it pasted a sentence (docs/dictation.md §12): the rest of a long
/// take comes from the file, from where that sentence ended, and is pasted as the last piece;
/// nothing is pasted twice.
#[tokio::test]
async fn a_long_live_inject_take_that_falls_back_pastes_the_rest_from_the_file() {
    // The default script commits 「你好，世界。」 at 400 ms; the decoder fails on the sixth chunk.
    let streaming = FakeStreaming::erroring_after(5);
    let mut node = start_streaming(FakeAudio::speech().long(150), FakeTranscriber::numbered(0, &[], Duration::ZERO), streaming, OutputMode::LiveInject);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    assert_eq!(node.transcriber.durations_ms()[0], 29_500, "the first segment from 400 ms on");
    let (done, _) = stop(&mut node).await;
    let rest = numbered(1, 5);
    match &done {
        DictationPhase::Done { text, mode, segments, live_error, .. } => {
            assert_eq!(*text, format!("你好，世界。{rest}"));
            assert_eq!(*mode, OutputMode::LiveInject);
            assert_eq!(
                segments.as_deref(),
                Some(
                    &[
                        Segment { text: "你好，世界。".into(), refined: None, start_ms: 0, end_ms: 400 },
                        Segment { text: rest.clone(), refined: None, start_ms: 400, end_ms: 150_000 }
                    ][..]
                )
            );
            assert_eq!(live_error.as_deref(), Some("fake decoder failed"));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(node.injector.injected(), vec!["你好，世界。".to_owned(), rest]);
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// 用 AI 预设处理 on a long take's entry (docs/dictation.md §22): its 2100 characters in two parts
/// through 要点纪要 and a summary of their points, the progress counted, the result stored beside the
/// entry's own text; a cancel stores nothing, and a request without an AI service or for an entry
/// that is gone fails at once.
#[tokio::test]
async fn a_long_entry_is_processed_in_parts_and_the_result_kept_with_it() {
    use voltip_core::history::process::{PROCESS_ENTRY_GONE, ProcessState};
    use voltip_core::{BuiltinPreset, PresetId};
    let dir = tempfile::tempdir().unwrap();
    let refiner = FakeRefiner::slow("- 要点", Duration::from_millis(30));
    let mut node =
        start_with(dir, FakeAudio::speech().long(600), FakeTranscriber::numbered(100, &[], Duration::ZERO), FakeInjector::paste(), 10, None, refiner);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 20, total: 20 })).await;
    stop(&mut node).await;
    let entry = newest_entry(&mut node).await;
    assert!(entry.processed.is_none() && entry.text.chars().count() > 2000);
    let calls_before = node.refiner.calls();
    let notes = PresetId::Builtin(BuiltinPreset::Notes);
    node.handle.send(CoreCommand::HistoryProcess { request_id: 7, id: entry.id, preset: notes }).await.unwrap();
    let (mut running, mut stored) = (Vec::new(), None);
    let processed = wait(&mut node, |e| match e {
        CoreEvent::HistoryProcess { request_id: 7, id, state } => {
            assert_eq!(*id, entry.id);
            match state {
                ProcessState::Running { done, total } => {
                    running.push((*done, *total));
                    None
                }
                ProcessState::Done { processed } => Some(processed.clone()),
                other => panic!("{other:?}"),
            }
        }
        // The history is sent again with the stored result, before the answer.
        CoreEvent::History { recent, .. } => {
            stored = recent.first().cloned();
            None
        }
        _ => None,
    })
    .await;
    assert_eq!(running.first(), Some(&(0, 3)), "two parts and the summary: {running:?}");
    assert_eq!(processed.text, "- 要点");
    assert_eq!(processed.preset.id, notes);
    assert_eq!(node.refiner.calls() - calls_before, 3);
    let stored = stored.expect("the history came again");
    assert_eq!((stored.text, stored.processed), (entry.text.clone(), Some(Box::new(processed))));

    // Cancelled while its first part is out: nothing is stored.
    node.handle.send(CoreCommand::HistoryProcess { request_id: 8, id: entry.id, preset: PresetId::Builtin(BuiltinPreset::Formal) }).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::HistoryProcess { request_id: 8, state: ProcessState::Running { .. }, .. }).then_some(())).await;
    node.handle.send(CoreCommand::HistoryProcessCancel { request_id: 8 }).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::HistoryProcess { request_id: 8, state: ProcessState::Cancelled, .. }).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    node.handle.send(CoreCommand::HistoryProcess { request_id: 9, id: uuid::Uuid::new_v4(), preset: notes }).await.unwrap();
    let reason = wait(&mut node, |e| match e {
        CoreEvent::HistoryProcess { request_id: 9, state: ProcessState::Failed { reason }, .. } => Some(reason.clone()),
        CoreEvent::HistoryProcess { request_id: 8, state, .. } => panic!("the cancelled request went on: {state:?}"),
        _ => None,
    })
    .await;
    assert_eq!(reason, PROCESS_ENTRY_GONE);
    node.handle.send(CoreCommand::HistoryProcessCancel { request_id: 99 }).await.unwrap();
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// The core with a fallback recognition model on the same custom endpoint (docs/dictation.md §3.5):
/// `selected` is the configured model's client, `fallback` the fallback model's; no clean-up.
fn start_fallback(audio: FakeAudio, selected: FakeTranscriber, fallback: FakeTranscriber) -> (Node, Arc<FakeTranscriber>) {
    start_fallback_with(audio, selected, fallback, false)
}

/// [`start_fallback`], with 服务出错时也改用候补 as `on_outage` (docs/dictation.md §3.14).
fn start_fallback_with(audio: FakeAudio, selected: FakeTranscriber, fallback: FakeTranscriber, on_outage: bool) -> (Node, Arc<FakeTranscriber>) {
    let dir = tempfile::tempdir().unwrap();
    let engines = EngineSettings {
        refine_enabled: false,
        asr_fallback: FallbackSettings { enabled: true, on_outage, models: vec![FallbackModel { provider: ProviderId::Custom, model: "fallback-asr".into() }] },
        ..fake_engines()
    };
    let recording = RecordingSettings { max_minutes: 10, ..RecordingSettings::default() };
    SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, engines, recording, ..Settings::default() }).unwrap();
    let (selected, fallback) = (Arc::new(selected), Arc::new(fallback));
    let (refiner, injector) = (Arc::new(FakeRefiner::ok("unused")), Arc::new(FakeInjector::paste()));
    let mut ports = ports_with(Arc::new(audio), selected.clone(), None, injector.clone());
    ports.factory = factory_by_model(&[(voltip_core::engines::DEFAULT_ASR_MODEL, selected.clone()), ("fallback-asr", fallback.clone())], &[]);
    let mut config = CoreConfig::new(dir.path().to_path_buf());
    config.default_device_name = "Long Test".into();
    let (handle, events) = AppCore::start_with(config, Arc::new(MemorySecretStore::new()), ports).unwrap();
    (Node { handle, events, transcriber: selected, refiner, injector, dir }, fallback)
}

/// docs/dictation.md §3.5: a long take's segments go along the fallback models. The selected model
/// recognises the first segment and runs out; the fallback model recognises the next and runs out
/// too: the rest is marked as not recognised, the text keeps what was, and the history names the
/// fallback model, whose segment is the last recognised one. With every model out of quota from the
/// start, nothing is recognised and the take fails with `quota`.
#[tokio::test]
async fn a_long_takes_segments_go_along_the_fallback_models() {
    let selected = FakeTranscriber::numbered(0, &[], Duration::ZERO).quota_after(1);
    let (mut node, fallback) = start_fallback(FakeAudio::speech().long(150), selected, FakeTranscriber::ok("候补模型的一段。").quota_after(1));
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    match &done {
        DictationPhase::Done { raw_text, .. } => {
            // The segments nobody could recognise are one span.
            assert_eq!(raw_text, "第1段。候补模型的一段。[未识别 00:00:59–00:02:29]");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(fallback.calls(), 2, "one answer, then one refusal: marked, never asked again");
    let entry = newest_entry(&mut node).await;
    assert_eq!(entry.asr_model, "fallback-asr", "the last recognised text was the fallback model's");
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();

    let (mut node, fallback) = start_fallback(FakeAudio::speech().long(150), FakeTranscriber::quota(), FakeTranscriber::quota());
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    assert!(matches!(&done, DictationPhase::Failed { code: FailureCode::Quota, text: None, .. }), "{done:?}");
    assert_eq!(fallback.calls(), 1, "out of quota once: from then on only the selected model is asked again");
    assert!(node.injector.injected().is_empty());
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// docs/dictation.md §3.14: with 服务出错时也改用候补 on, a segment whose model cannot be reached is
/// recognised by the next model at once — no span is lost — and the failed model is skipped for
/// the segments after it while its minute lasts. The history says the fallback model wrote the
/// last text, and why.
#[tokio::test]
async fn a_long_takes_segment_moves_on_when_its_model_fails() {
    let unreachable = voltip_core::DictationError::Unreachable {
        service: voltip_core::ServiceKind::Asr,
        cause: voltip_core::dictation::Outage::Network,
        detail: "connection refused".into(),
    };
    let selected = FakeTranscriber::numbered_failing(0, &[2], unreachable);
    let (mut node, fallback) = start_fallback_with(FakeAudio::speech().long(150), selected, FakeTranscriber::ok("候补模型的一段。"), true);
    ready(&mut node).await;
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    statuses_until(&mut node, |s| listening_with(s, SegmentProgress { done: 5, total: 5 })).await;
    let (done, _) = stop(&mut node).await;
    match &done {
        DictationPhase::Done { raw_text, .. } => assert_eq!(raw_text, &format!("第1段。{}", "候补模型的一段。".repeat(4))),
        other => panic!("{other:?}"),
    }
    assert_eq!((node.transcriber.calls(), fallback.calls()), (2, 4), "the failed model is not asked again within its minute");
    let entry = newest_entry(&mut node).await;
    assert_eq!(
        (entry.asr_model.as_str(), entry.asr_provider, entry.asr_fallback),
        ("fallback-asr", Some(ProviderId::Custom), Some(voltip_core::dictation::SwitchReason::Outage))
    );
    wait_no_recordings(node.dir.path()).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

// ---------------- the second key (docs/dictation.md §39.4) ----------------

/// A second key a long recording cannot follow, or one pressed once 边说边输入 wrote a sentence,
/// used to be ignored without a word: whoever pressed it went on speaking, and read a dictation
/// where a translation was meant. The interface is told why with a code, the recording goes on, and
/// the take ends as the dictation it was.
#[tokio::test]
async fn regression_a_second_key_a_long_or_typed_take_refuses_says_why() {
    let long = start(FakeAudio::speech().long(150), FakeTranscriber::numbered(0, &[], Duration::ZERO), FakeInjector::paste(), 10);
    let typed = start_streaming(FakeAudio::speech(), FakeTranscriber::ok("你好，世界。"), FakeStreaming::script(), OutputMode::LiveInject);
    for (mut node, reason) in [(long, SwitchRefusal::Long), (typed, SwitchRefusal::Typed)] {
        ready(&mut node).await;
        node.handle.send(CoreCommand::SetActivation { activation: Activation::Toggle, hold_threshold_ms: 300, extra_recording_ms: 0 }).await.unwrap();
        node.handle.send(edge(true, None)).await.unwrap();
        statuses_until(&mut node, |s| match (&s.phase, reason) {
            (DictationPhase::Listening { .. }, SwitchRefusal::Long) => s.segments.is_some_and(|c| c.done >= 1),
            (DictationPhase::Listening { live: Some(live), .. }, _) => live.injected >= 1,
            _ => false,
        })
        .await;
        node.handle.send(edge(true, Some(TakeKind::Translate))).await.unwrap();
        let told = wait(&mut node, |e| match e {
            CoreEvent::SwitchRefused { reason, message } => Some(Ok((*reason, message.clone()))),
            CoreEvent::Dictation(s) if s.phase.is_terminal() => Some(Err(s.clone())),
            _ => None,
        })
        .await;
        assert_eq!(told, Ok((reason, reason.text().to_owned())));
        let (done, seen) = stop(&mut node).await;
        assert!(matches!(done, DictationPhase::Done { .. }), "{reason:?}: {done:?}");
        assert!(seen.iter().all(|s| s.kind == TakeKind::Dictation), "{reason:?}: {seen:?}");
    }
}

/// The main key goes down, or, with `joined`, a second key while it is down.
fn edge(pressed: bool, joined: Option<TakeKind>) -> CoreCommand {
    CoreCommand::HotkeyEdge { pressed, at_ms: now_ms(), source: EdgeSource::Hotkey, purpose: TakeKind::Dictation, chorded: false, joined }
}

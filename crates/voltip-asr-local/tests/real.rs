#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Real inference through the local engines. Each test needs a downloaded model and a 16 kHz mono
//! WAV (`VOLTIP_LOCAL_SAMPLE_WAV`, default `/tmp/voltip-sample.wav`):
//!
//! ```text
//! VOLTIP_LOCAL_MODEL_DIR=/path/to/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17 \
//! VOLTIP_LOCAL_GGUF=/path/to/Qwen3-ASR-0.6B-Q6_K.gguf \
//! VOLTIP_LOCAL_STREAM_DIR=/path/to/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05 \
//! VOLTIP_LOCAL_VAD_MODEL=/path/to/silero_vad.onnx \
//!   cargo test -p voltip-asr-local --test real -- --ignored --nocapture
//! ```
//!
//! `real_imports_of_one_clip_agree_across_containers` (docs/dictation.md §31) also needs
//! `VOLTIP_IMPORT_CLIP`, about 60 s of Chinese speech as a 16 kHz mono WAV, and ffmpeg
//! (`VOLTIP_FFMPEG`, else `ffmpeg` on the PATH) to turn it into MP3, M4A and MKV on the spot.
//!
//! On a GPU host, `--features vulkan` (Linux / Windows, Vulkan SDK at build time) or macOS (Metal)
//! makes `real_gguf_runs_where_the_compute_choice_says` run the GGUF tier on the GPU as well.
//!
//! `real_medasr_gguf_transcribes_a_dictation` (docs/dictation.md §10.10) needs `VOLTIP_MEDASR_GGUF`
//! (`medasr-Q8_0.gguf`) and `VOLTIP_MEDASR_SAMPLE_WAV`, an English dictation as a 16 kHz mono WAV,
//! for example `test_wavs/0.wav` of sherpa-onnx's MedASR package (not in the repository: its
//! licence is unclear). `VOLTIP_MEDASR_EXPECT_LINE` optionally names the start of a line the text
//! must have (`EXAM TYPE:` for that sample). On a GPU build it runs on the GPU too.
//!
//! `VOLTIP_LOCAL_MODEL_DIR` is a directory holding `model.int8.onnx` + `tokens.txt`; the catalogue
//! entry is picked by the directory name (`paraformer` → `paraformer-zh`, otherwise
//! `sense-voice-small`). `VOLTIP_LOCAL_GGUF` is the 0.6B (or 1.7B) Q6_K file; `VOLTIP_LOCAL_STREAM_DIR`
//! the streaming Zipformer's five files. Each test stages the files into a temporary library with
//! a manifest so the installation check passes, then prints latencies and text.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use voltip_asr_local::{
    Abort, CATALOGUE_VERSION, Compute, DefaultLoader, LocalDevice, LocalStreamingTranscriber, LocalTranscriber, MANIFEST_FILE, Manifest, ModelEntry,
    RecognizerLoader, TAIL_PADDING_SAMPLES, VadSegmenterFactory, VadTrimmer, entry, hardware, streaming_entry, vad_entry,
};
use voltip_core::dictation::{LIVE_CHUNK_SAMPLES, Segment, SegmenterFactory, StreamEvent, StreamingTranscriber, Transcriber};

/// Stage `entry`'s files from `sources` (file name → path) into `root/<id>` with a manifest, as the
/// store would have installed them; the sizes are checked against the catalogue.
fn stage(root: &Path, e: &ModelEntry, source_of: impl Fn(&str) -> PathBuf) {
    let dir = root.join(e.id);
    std::fs::create_dir_all(&dir).unwrap();
    for f in e.files() {
        let src = source_of(f.name);
        assert!(src.exists(), "{} missing", src.display());
        std::fs::hard_link(&src, dir.join(f.name)).or_else(|_| std::fs::copy(&src, dir.join(f.name)).map(|_| ())).unwrap();
        assert_eq!(std::fs::metadata(dir.join(f.name)).unwrap().len(), f.size, "{}: size differs from the catalogue", f.name);
    }
    let manifest = Manifest {
        id: e.id.into(),
        version: CATALOGUE_VERSION,
        downloaded_at: 1,
        files: e.files().iter().map(|f| (f.name.to_owned(), f.sha256.to_owned())).collect(),
    };
    std::fs::write(dir.join(MANIFEST_FILE), serde_json::to_vec(&manifest).unwrap()).unwrap();
}

fn sample_wav() -> Vec<u8> {
    let sample = PathBuf::from(std::env::var("VOLTIP_LOCAL_SAMPLE_WAV").unwrap_or_else(|_| "/tmp/voltip-sample.wav".into()));
    std::fs::read(&sample).expect("sample wav")
}

fn is_chinese(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_MODEL_DIR (a downloaded sherpa-onnx model) and VOLTIP_LOCAL_SAMPLE_WAV"]
async fn real_model_transcribes_the_sample() {
    let model_dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_MODEL_DIR").expect("VOLTIP_LOCAL_MODEL_DIR"));
    let id = if model_dir.to_string_lossy().contains("paraformer") { "paraformer-zh" } else { "sense-voice-small" };
    let e = entry(id).unwrap();
    // Stage the model as the store would have installed it (files + manifest); the hashes are the
    // catalogue's, so a wrong download would show up as "not installed".
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |name| model_dir.join(name));
    let wav = sample_wav();
    let t = LocalTranscriber::new(root.path()).select(e.id);
    let cold = Instant::now();
    let first = t.transcribe(&wav, Some("zh"), &[]).await.unwrap();
    let cold_ms = cold.elapsed().as_millis();
    let warm = Instant::now();
    let second = t.transcribe(&wav, Some("zh"), &[]).await.unwrap();
    let warm_ms = warm.elapsed().as_millis();
    println!("model={id} cold(load+infer)={cold_ms} ms warm(infer)={warm_ms} ms latency_ms={} text={}", second.latency_ms, second.text);
    assert!(!first.text.is_empty(), "empty transcript");
    assert_eq!(first.text, second.text, "deterministic");
    assert!(is_chinese(&first.text), "expected Chinese text, got {}", first.text);
    assert_eq!(t.loaded().as_deref(), Some(e.id));
    assert!(warm_ms < cold_ms, "the second run reuses the loaded model");
}

/// transcribe.cpp over the Qwen3-ASR GGUF (docs/dictation.md §10, the default tier). The entry is
/// picked by the file name (`1.7B` → `qwen3-asr-1.7b`, otherwise `qwen3-asr-0.6b`). Measured
/// 2026-09-25 on this host: 0.6B Q6_K load 0.64 s, 16 s Chinese sample 1.56 s.
#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (a downloaded Qwen3-ASR Q6_K gguf) and VOLTIP_LOCAL_SAMPLE_WAV"]
async fn real_qwen3_gguf_transcribes_the_sample() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let wav = sample_wav();
    let t = LocalTranscriber::new(root.path()).select(e.id);
    let cold = Instant::now();
    // The language hint is dropped for this family (unsupported upstream); `Some("zh")` must not fail.
    let first = t.transcribe(&wav, Some("zh"), &[]).await.unwrap();
    let cold_ms = cold.elapsed().as_millis();
    let warm = Instant::now();
    let second = t.transcribe(&wav, None, &[]).await.unwrap();
    let warm_ms = warm.elapsed().as_millis();
    println!("model={id} cold(load+infer)={cold_ms} ms warm(infer)={warm_ms} ms latency_ms={} text={}", second.latency_ms, second.text);
    assert!(!first.text.is_empty(), "empty transcript");
    assert_eq!(first.text, second.text, "deterministic");
    assert!(is_chinese(&first.text), "expected Chinese text, got {}", first.text);
    assert!(first.text.contains("想创建"), "the sample says 想创建: {}", first.text);
    assert_eq!(t.loaded().as_deref(), Some(e.id));
    assert!(warm_ms < cold_ms, "the second run reuses the loaded model");
}

/// The streaming Zipformer (docs/dictation.md §11) fed the sample in 100 ms chunks like the live
/// tap does: several distinct partials, at least one endpoint before the end, the flushed text
/// contains the sample's words. Measured 2026-09-25: load 2.6 s, 4 ms avg / 44 ms max per chunk.
#[test]
#[ignore = "needs VOLTIP_LOCAL_STREAM_DIR (the downloaded streaming Zipformer directory) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn real_streaming_model_emits_partials() {
    let stream_dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_STREAM_DIR").expect("VOLTIP_LOCAL_STREAM_DIR"));
    let e = streaming_entry();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |name| stream_dir.join(name));
    let (samples, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    assert_eq!(rate, 16_000, "the sample must be 16 kHz mono");
    let t = LocalStreamingTranscriber::new(root.path());
    assert!(t.is_installed());
    let load = Instant::now();
    let mut session = t.open(Some("zh")).unwrap();
    let load_ms = load.elapsed().as_millis();
    assert!(t.is_loaded());
    let mut partials: Vec<String> = Vec::new();
    let mut endpoints = 0;
    let (mut total_us, mut max_us, mut chunks) = (0u128, 0u128, 0u32);
    for chunk in samples.chunks(LIVE_CHUNK_SAMPLES) {
        let step = Instant::now();
        session.feed(chunk);
        loop {
            match session.poll() {
                StreamEvent::Idle => break,
                StreamEvent::Error(e) => panic!("decoder error: {e}"),
                StreamEvent::Partial { current } => {
                    if partials.last() != Some(&current) {
                        partials.push(current);
                    }
                }
                StreamEvent::Endpoint { text, start_ms, end_ms } => {
                    println!("endpoint {start_ms}..{end_ms} ms: {text}");
                    endpoints += 1;
                }
            }
        }
        let us = step.elapsed().as_micros();
        total_us += us;
        max_us = max_us.max(us);
        chunks += 1;
    }
    let fin = session.finish().unwrap();
    let text: String = fin.committed.iter().map(|s| s.text.as_str()).chain(std::iter::once(fin.tail.as_str())).collect();
    println!(
        "load={load_ms} ms chunks={chunks} avg={} us max={} us partials={} endpoints={endpoints} committed={} tail={:?} text={text}",
        total_us / u128::from(chunks.max(1)),
        max_us,
        partials.len(),
        fin.committed.len(),
        fin.tail
    );
    let distinct: std::collections::BTreeSet<&String> = partials.iter().collect();
    assert!(distinct.len() >= 5, "expected ≥ 5 distinct partials, got {}: {partials:?}", distinct.len());
    assert!(text.contains("想创建"), "the sample says 想创建: {text}");
    assert!(is_chinese(&text));
    // Second session on the same loaded recogniser: no reload.
    let again = Instant::now();
    let s2 = t.open(None).unwrap();
    assert!(again.elapsed().as_millis() < load_ms.max(50), "the recogniser stays loaded");
    assert!(s2.finish().unwrap().tail.is_empty());
}

/// The sample's end of speech: the end of its last 10 ms window louder than -40 dBFS, plus 30 ms,
/// as a hotkey released right after the last word ends the take.
fn speech_end(samples: &[f32]) -> usize {
    const WINDOW: usize = 160;
    let threshold = 10f32.powf(-40.0 / 20.0);
    let last = samples
        .chunks(WINDOW)
        .enumerate()
        .filter(|(_, w)| (w.iter().map(|x| x * x).sum::<f32>() / w.len() as f32).sqrt() > threshold)
        .map(|(i, w)| i * WINDOW + w.len())
        .next_back()
        .expect("the sample has speech");
    (last + 480).min(samples.len())
}

/// One take through the streaming session: `samples`, then `silence` of zeros (as 停止后继续录音
/// records after the release), in the live tap's 100 ms chunks; the take's text with punctuation
/// and spaces dropped.
fn streamed_take(t: &LocalStreamingTranscriber, samples: &[f32], silence: Duration) -> String {
    let mut session = t.open(Some("zh")).unwrap();
    let quiet = vec![0.0; usize::try_from(silence.as_millis()).unwrap() * 16];
    for chunk in samples.chunks(LIVE_CHUNK_SAMPLES).chain(quiet.chunks(LIVE_CHUNK_SAMPLES)) {
        session.feed(chunk);
        while !matches!(session.poll(), StreamEvent::Idle) {}
    }
    let fin = session.finish().unwrap();
    let text: String = fin.committed.iter().map(|s| s.text.as_str()).chain(std::iter::once(fin.tail.as_str())).collect();
    text.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// A take whose hotkey is released right after its last word (停止后继续录音 at 0, the default)
/// keeps that word in the streaming Zipformer's text: the same as when a second and a half of
/// silence follows it. Regression, 2026-11-23 on windows-local: 边说边识别 with
/// zipformer-stream-zh-en lost the last words of its takes (the log: `asr_ms=36`, the text from the
/// local stream; the same speech as a whole take kept them). `finish` called `input_finished()`
/// with nothing after the speech, and sherpa-onnx decodes whole chunks only: the last partial chunk
/// of speech was never decoded. sherpa-onnx's own examples feed silence first
/// (python-api-examples/online-decode-files.py 0.66 s, c-api-examples/decode-file-c-api.c 0.3 s).
#[test]
#[ignore = "needs VOLTIP_LOCAL_STREAM_DIR (the downloaded streaming Zipformer directory) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn regression_streaming_model_keeps_the_last_words_of_a_take_released_at_once() {
    let stream_dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_STREAM_DIR").expect("VOLTIP_LOCAL_STREAM_DIR"));
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), streaming_entry(), |name| stream_dir.join(name));
    let (samples, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    assert_eq!(rate, 16_000, "the sample must be 16 kHz mono");
    let speech = &samples[..speech_end(&samples)];
    let t = LocalStreamingTranscriber::new(root.path());
    let held_on = streamed_take(&t, speech, Duration::from_millis(1500));
    let released = streamed_take(&t, speech, Duration::ZERO);
    println!("speech {} ms; with 1.5 s of silence after it: {held_on}; released at once: {released}", speech.len() / 16);
    assert!(is_chinese(&held_on), "the sample is Chinese speech: {held_on}");
    assert_eq!(released, held_on, "a take released right after its last word keeps it");
}

/// The Silero VAD through sherpa-onnx (docs/dictation.md §12 `vad_trim`): a synthetic take of
/// 1.5 s silence + 1 s of speech-like noise bursts + 1.5 s silence is cut to the bursts plus 450 ms
/// on each side; a silent take is left alone (fail-open); the sample WAV, when present, is trimmed
/// without losing its speech. `VOLTIP_LOCAL_VAD_MODEL` points at `silero_vad.onnx` (HF
/// `csukuangfj/vad`, 1 807 522 B).
#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_VAD_MODEL (the downloaded silero_vad.onnx)"]
async fn real_vad_trims_silence_around_speech() {
    let model = PathBuf::from(std::env::var("VOLTIP_LOCAL_VAD_MODEL").expect("VOLTIP_LOCAL_VAD_MODEL"));
    let e = vad_entry();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| model.clone());
    let trimmer = VadTrimmer::new(root.path());
    assert!(trimmer.is_installed());
    // Speech-like signal: amplitude-modulated noise bursts at syllable rate (Silero ignores pure tones).
    let mut x: u64 = 42;
    let mut noise = || {
        x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((x >> 40) as f32 / (1u64 << 24) as f32) * 2.0 - 1.0
    };
    let silence = 1500 * 16;
    let speech = 1000 * 16;
    let mut take = vec![0.0_f32; silence];
    for i in 0..speech {
        let t = i as f32 / 16_000.0;
        let envelope = 0.5 + 0.5 * (t * 4.0 * std::f32::consts::TAU).sin();
        let voiced = (t * 140.0 * std::f32::consts::TAU).sin() * 0.3 + (t * 700.0 * std::f32::consts::TAU).sin() * 0.2;
        take.push((voiced + noise() * 0.15) * envelope);
    }
    take.extend(std::iter::repeat_n(0.0_f32, silence));
    let cold = Instant::now();
    let t = trimmer.trim(&take, 16_000);
    let cold_ms = cold.elapsed().as_millis();
    let warm = Instant::now();
    let again = trimmer.trim(&take, 16_000);
    let warm_ms = warm.elapsed().as_millis();
    println!(
        "vad cold(load+detect)={cold_ms} ms warm={warm_ms} ms in={} ms out={} ms cut_start={} ms cut_end={} ms skipped={:?}",
        take.len() / 16,
        t.samples.len() / 16,
        t.cut_start / 16,
        t.cut_end / 16,
        t.skipped
    );
    assert!(t.applied(), "{:?}", t.skipped);
    assert_eq!(t, again, "deterministic");
    let out_ms = t.samples.len() / 16;
    assert!((1700..=2400).contains(&out_ms), "≈ 1 s of speech + 2 × 450 ms padding, got {out_ms} ms");
    // The detector needs `min_speech` to open and `min_silence` to close a segment, so the cut is a
    // few hundred milliseconds inside the 1.5 s of silence on each side.
    assert!(t.cut_start / 16 >= 800 && t.cut_end / 16 >= 500, "most of the silence goes on each side: {} / {} ms", t.cut_start / 16, t.cut_end / 16);
    let silent = vec![0.0_f32; 3 * 16_000];
    let s = trimmer.trim(&silent, 16_000);
    assert_eq!(s.samples, silent);
    assert_eq!(s.skipped.as_deref(), Some("VAD found no speech"));
    if let Ok(wav) = std::fs::read(std::env::var("VOLTIP_LOCAL_SAMPLE_WAV").unwrap_or_else(|_| "/tmp/voltip-sample.wav".into())) {
        let (samples, rate) = voltip_asr_local::decode_wav(&wav).unwrap();
        let t = trimmer.trim(&samples, rate);
        println!(
            "sample: in={} ms out={} ms cut_start={} ms cut_end={} ms",
            samples.len() as u32 / (rate / 1000),
            t.samples.len() as u32 / (rate / 1000),
            t.cut_start as u32 / (rate / 1000),
            t.cut_end as u32 / (rate / 1000)
        );
        assert!(t.applied());
        assert!(t.samples.len() * 10 >= samples.len() * 5, "a spoken sample keeps at least half of its length");
    }
}

/// A long take cut where it pauses (docs/dictation.md §22): the sample WAV repeated for three
/// minutes with 0.8 s of silence between the repeats, fed to the desktop's segmenter in the
/// recording thread's chunks. Every segment is 20–45 s long, and every cut lands in a pause.
#[test]
#[ignore = "needs VOLTIP_LOCAL_VAD_MODEL (the downloaded silero_vad.onnx) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn real_vad_cuts_a_long_take_at_its_pauses() {
    let model = PathBuf::from(std::env::var("VOLTIP_LOCAL_VAD_MODEL").expect("VOLTIP_LOCAL_VAD_MODEL"));
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), vad_entry(), |_| model.clone());
    let (sample, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    assert_eq!(rate, 16_000, "the sample is 16 kHz mono");
    let mut take = Vec::new();
    while take.len() < 180 * 16_000 {
        take.extend_from_slice(&sample);
        take.extend(std::iter::repeat_n(0.0_f32, 800 * 16));
    }
    let mut segmenter = VadSegmenterFactory::new(root.path(), None).create().unwrap();
    let started = Instant::now();
    let mut cuts = Vec::new();
    for chunk in take.chunks(4096) {
        cuts.extend(segmenter.push(chunk));
    }
    let end = segmenter.finish().unwrap();
    let elapsed = started.elapsed();
    let rms = |a: &[f32]| (a.iter().map(|s| s * s).sum::<f32>() / a.len().max(1) as f32).sqrt();
    let overall = rms(&take);
    let seconds: Vec<f64> = cuts.iter().map(|&c| c as f64 / 16_000.0).collect();
    println!("vad segmenter: {} s in {elapsed:?}, cuts at {seconds:.2?}, end {} s", take.len() / 16_000, end / 16_000);
    assert_eq!(end, take.len() as u64);
    assert!(!cuts.is_empty());
    let mut start = 0;
    for &cut in &cuts {
        let len = (cut - start) as f64 / 16_000.0;
        assert!((20.0..=45.0).contains(&len), "a segment of {len:.2} s ending at {:.2} s", cut as f64 / 16_000.0);
        let at = usize::try_from(cut).unwrap();
        let around = &take[at.saturating_sub(400)..(at + 400).min(take.len())];
        // The sample's own pauses carry its room noise (about −45 dBFS); speech is about −30.
        assert!(rms(around) < 0.01, "the cut at {:.2} s is not in a pause (RMS {} against {overall} overall)", cut as f64 / 16_000.0, rms(around));
        start = cut;
    }
    assert!(elapsed < Duration::from_secs(20), "the detector keeps up with the recording: {elapsed:?} for 3 minutes");
}

/// `bpe.vocab` (`piece<TAB>score` per line, what sherpa-onnx's `bpe_vocab` reads to encode hotwords)
/// from a sentencepiece `bpe.model`: the protobuf `ModelProto.pieces` (field 1) of `{ piece = 1,
/// score = 2 }`. The catalogue ships `bpe.model` only, so the hotword measurement derives it here.
fn bpe_vocab_from_model(model: &[u8]) -> String {
    fn varint(buf: &[u8], pos: &mut usize) -> u64 {
        let (mut out, mut shift) = (0u64, 0);
        loop {
            let b = buf[*pos];
            *pos += 1;
            out |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return out;
            }
            shift += 7;
        }
    }
    fn skip(buf: &[u8], pos: &mut usize, wire: u64) {
        match wire {
            0 => {
                varint(buf, pos);
            }
            1 => *pos += 8,
            2 => {
                let n = varint(buf, pos) as usize;
                *pos += n;
            }
            5 => *pos += 4,
            other => panic!("unexpected wire type {other}"),
        }
    }
    let mut out = String::new();
    let mut pos = 0;
    while pos < model.len() {
        let key = varint(model, &mut pos);
        if key >> 3 == 1 && key & 7 == 2 {
            let end = varint(model, &mut pos) as usize + pos;
            let (mut piece, mut score) = (String::new(), 0.0_f32);
            while pos < end {
                let k = varint(model, &mut pos);
                match (k >> 3, k & 7) {
                    (1, 2) => {
                        let n = varint(model, &mut pos) as usize;
                        piece = String::from_utf8(model[pos..pos + n].to_vec()).unwrap();
                        pos += n;
                    }
                    (2, 5) => {
                        score = f32::from_le_bytes(model[pos..pos + 4].try_into().unwrap());
                        pos += 4;
                    }
                    (_, wire) => skip(model, &mut pos, wire),
                }
            }
            out.push_str(&format!("{piece}\t{score}\n"));
        } else {
            skip(model, &mut pos, key & 7);
        }
    }
    out
}

/// One pass of the sample through a streaming recogniser the way `sherpa.rs` drives it (100 ms
/// chunks, decode while ready, commit + reset at endpoints, flush at the end after
/// [`TAIL_PADDING_SAMPLES`] of silence). Returns the text and the per-chunk decode times in
/// microseconds.
fn stream_pass(recognizer: &sherpa_onnx::OnlineRecognizer, samples: &[f32]) -> (String, Vec<u128>) {
    let stream = recognizer.create_stream();
    let mut text = String::new();
    let mut times = Vec::new();
    for chunk in samples.chunks(LIVE_CHUNK_SAMPLES) {
        let step = Instant::now();
        stream.accept_waveform(16_000, chunk);
        while recognizer.is_ready(&stream) {
            recognizer.decode(&stream);
        }
        if recognizer.is_endpoint(&stream) {
            text.push_str(recognizer.get_result(&stream).map(|r| r.text).unwrap_or_default().trim());
            recognizer.reset(&stream);
        }
        times.push(step.elapsed().as_micros());
    }
    stream.accept_waveform(16_000, &[0.0; TAIL_PADDING_SAMPLES]);
    stream.input_finished();
    while recognizer.is_ready(&stream) {
        recognizer.decode(&stream);
    }
    text.push_str(recognizer.get_result(&stream).map(|r| r.text).unwrap_or_default().trim());
    (text, times)
}

/// Character edit distance (Levenshtein over `char`s).
fn edit_distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = if ca == cb { prev } else { 1 + prev.min(row[j]).min(row[j + 1]) };
            prev = cur;
        }
    }
    row[b.len()]
}

/// docs/dictation.md §16: are sherpa-onnx hotwords worth turning on for the catalogue's streaming
/// Zipformer? The sample (whose streaming transcript mis-hears 集成 as 提成) runs through five
/// recognisers built from the same five files — greedy search (what ships), modified beam search
/// without hotwords, and modified beam search with hotwords (`modeling_unit = bpe`, a `bpe.vocab`
/// derived from `bpe.model`): the sample's three words at 4 paths / score 1.5, at 10 paths / score
/// 3.0, and `集成` alone at 10 paths / score 3.0. Three passes each; load time, per-chunk decode time
/// (the live budget is 100 ms a chunk) and the text are printed and recorded in §16. Nothing is
/// asserted beyond "every configuration loads and recognises Chinese".
#[test]
#[ignore = "needs VOLTIP_LOCAL_STREAM_DIR (the downloaded streaming Zipformer directory) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn real_streaming_hotwords_cost_and_effect() {
    let dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_STREAM_DIR").expect("VOLTIP_LOCAL_STREAM_DIR"));
    let (samples, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    assert_eq!(rate, 16_000);
    let scratch = tempfile::tempdir().unwrap();
    let vocab = scratch.path().join("bpe.vocab");
    std::fs::write(&vocab, bpe_vocab_from_model(&std::fs::read(dir.join("bpe.model")).unwrap())).unwrap();
    let file = |name: &str| Some(dir.join(name).to_string_lossy().into_owned());
    let base = |method: &str| {
        let mut config = sherpa_onnx::OnlineRecognizerConfig {
            decoding_method: Some(method.to_owned()),
            max_active_paths: 4,
            enable_endpoint: true,
            rule1_min_trailing_silence: 2.0,
            rule2_min_trailing_silence: 1.2,
            rule3_min_utterance_length: 20.0,
            ..sherpa_onnx::OnlineRecognizerConfig::default()
        };
        config.model_config.transducer =
            sherpa_onnx::OnlineTransducerModelConfig { encoder: file("encoder.int8.onnx"), decoder: file("decoder.onnx"), joiner: file("joiner.int8.onnx") };
        config.model_config.tokens = file("tokens.txt");
        config.model_config.num_threads = 2;
        config.model_config.provider = Some("cpu".to_owned());
        config
    };
    // `modeling_unit = bpe`: every CJK character of this model is its own `▁X` piece, so a Chinese
    // hotword is written with spaces between its characters (`集 成` → `▁集 ▁成`).
    let hotwords = |words: &str, score: f32, paths: i32| {
        let mut config = base("modified_beam_search");
        config.max_active_paths = paths;
        config.model_config.modeling_unit = Some("bpe".to_owned());
        config.model_config.bpe_vocab = Some(vocab.to_string_lossy().into_owned());
        config.hotwords_buf = Some(words.replace('|', "\n").into_bytes());
        config.hotwords_score = score;
        config
    };
    let three = "集 成|teams|good idea";
    let configs = [
        ("greedy_search (ships)", base("greedy_search")),
        ("modified_beam_search 4 paths", base("modified_beam_search")),
        ("modified_beam_search 4 paths + 3 hotwords, score 1.5", hotwords(three, 1.5, 4)),
        ("modified_beam_search 10 paths + 3 hotwords, score 3.0", hotwords(three, 3.0, 10)),
        ("modified_beam_search 10 paths + 集成 only, score 3.0", hotwords("集 成", 3.0, 10)),
    ];
    let mut baseline = String::new();
    for (label, config) in configs {
        let load = Instant::now();
        let recognizer = sherpa_onnx::OnlineRecognizer::create(&config).unwrap_or_else(|| panic!("{label}: sherpa-onnx refused the configuration"));
        let load_ms = load.elapsed().as_millis();
        let mut all = Vec::new();
        let mut text = String::new();
        for _ in 0..3 {
            let (t, times) = stream_pass(&recognizer, &samples);
            all.extend(times);
            text = t;
        }
        let avg = all.iter().sum::<u128>() / all.len().max(1) as u128;
        let max = all.iter().copied().max().unwrap_or_default();
        let mut sorted = all.clone();
        sorted.sort_unstable();
        let p95 = sorted[sorted.len() * 95 / 100];
        if baseline.is_empty() {
            baseline = text.clone();
        }
        println!(
            "{label}: load={load_ms} ms chunks={} avg={avg} us p95={p95} us max={max} us edits_vs_greedy={} 集成={} 提成={} text={text}",
            all.len(),
            edit_distance(&baseline, &text),
            text.contains("集成"),
            text.contains("提成"),
        );
        assert!(is_chinese(&text), "{label}: {text}");
    }
}

/// docs/dictation.md §16.3: what the default local tier could take as context. transcribe.cpp 0.2.3
/// built the Qwen3-ASR chat prompt with an empty system turn; 0.4.1 advertises a vocabulary and a
/// context prompt, both put into that system turn, which Voltip does not pass (yet). Neither
/// advertises the `InitialPrompt` feature (whisper only), and the Whisper run extension is refused
/// for this family.
#[test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (a downloaded Qwen3-ASR Q6_K gguf) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn real_qwen3_gguf_takes_no_whisper_initial_prompt() {
    use transcribe_cpp::Feature;
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let model = transcribe_cpp::Model::load(&gguf).unwrap();
    let [initial, vocabulary, context] = [Feature::InitialPrompt, Feature::Vocabulary, Feature::ContextPrompt].map(|f| model.supports(f));
    println!("arch={} variant={} initial_prompt={initial} vocabulary={vocabulary} context_prompt={context}", model.arch(), model.variant());
    assert!(!initial, "Qwen3-ASR takes no Whisper initial prompt");
    assert!(vocabulary && context, "transcribe.cpp advertises a vocabulary and a context prompt for Qwen3-ASR");
    let (samples, _) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    let mut session = model.session().unwrap();
    let options = transcribe_cpp::RunOptions {
        family: Some(transcribe_cpp::RunExtension::Whisper(transcribe_cpp::WhisperRunOptions {
            initial_prompt: Some("good idea, Teams".into()),
            ..transcribe_cpp::WhisperRunOptions::default()
        })),
        ..transcribe_cpp::RunOptions::default()
    };
    let refused = session.run(&samples, &options);
    println!("whisper prompt extension on qwen3: {:?}", refused.as_ref().map(|t| t.text.clone()));
    assert!(refused.is_err(), "the prompt extension is refused, not silently ignored");
}

/// docs/dictation.md §17: Qwen3-ASR 0.6B (transcribe.cpp, no language hint) answers the public
/// `zh.wav` sample (`VOLTIP_LOCAL_SAMPLE_WAV=/tmp/zh-hf.wav`, sha256 `b77f1794…e373`) in Traditional
/// characters; driven through the real dictation engine with the default settings, the text that
/// reaches the injector — and the history's raw text — is Simplified.
#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (Qwen3-ASR GGUF) and VOLTIP_LOCAL_SAMPLE_WAV (the public zh.wav)"]
async fn real_qwen3_traditional_answer_reaches_the_pipeline_end_in_simplified() {
    use std::sync::Arc;
    use voltip_core::dictation::fakes::{FakeAudio, FakeInjector};
    use voltip_core::dictation::{DictationEngine, DictationPorts, Recording};
    use voltip_core::engines::UserSecrets;
    use voltip_core::{BuiltIn, ChineseScript, DictationPhase, EngineSettings, ResolvedEngines};

    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let wav = sample_wav();
    let (samples, rate) = voltip_asr_local::decode_wav(&wav).unwrap();
    let t = LocalTranscriber::new(root.path()).select(e.id);
    let raw = t.transcribe(&wav, None, &[]).await.unwrap().text;
    let converted = voltip_core::script::normalized(ChineseScript::Simplified, &raw);
    println!("model={id} raw={raw} simplified={converted}");
    assert!(is_chinese(&raw));

    let transcriber: Arc<dyn Transcriber> = Arc::new(t);
    let injector = Arc::new(FakeInjector::paste());
    let recording = Recording { wav: wav.clone(), duration_ms: samples.len() as u64 * 1000 / u64::from(rate), sample_rate_hz: rate };
    let ports = DictationPorts {
        audio: Arc::new(FakeAudio::recording(recording)),
        injector: injector.clone(),
        factory: Arc::new(move |_| (transcriber.clone(), None)),
        models: None,
        streaming: None,
        probe: None,
        service_probe: None,
        segmenter: None,
    };
    // The default settings: `chinese_script = simplified`.
    let settings = EngineSettings { refine_enabled: false, ..EngineSettings::default() };
    assert_eq!(settings.chinese_script, ChineseScript::Simplified);
    let engines = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &BuiltIn::EMPTY);
    let (levels, _) = tokio::sync::broadcast::channel(8);
    let (mut engine, mut rx) = DictationEngine::new(ports, &engines, levels);
    engine.start().unwrap();
    for _ in 0..2 {
        let ev = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await.unwrap().unwrap();
        engine.on_internal(ev);
    }
    engine.stop().unwrap();
    let started = Instant::now();
    while !engine.status().phase.is_terminal() {
        let ev = tokio::time::timeout(Duration::from_secs(120), rx.recv()).await.unwrap().unwrap();
        engine.on_internal(ev);
    }
    let DictationPhase::Done { text, raw_text, .. } = engine.status().phase.clone() else { panic!("{:?}", engine.status().phase) };
    println!("pipeline ({} ms): raw_text={raw_text} text={text}", started.elapsed().as_millis());
    assert_eq!(text, converted, "the injected text is the Simplified form of the recognition");
    assert_eq!(voltip_core::script::normalized(ChineseScript::Simplified, &text), text, "nothing Traditional is left");
    assert_eq!(raw_text, text, "the history's raw text is normalised too");
    assert_eq!(injector.injected(), vec![text.clone()]);
    if raw != converted {
        println!("the recogniser answered in Traditional; the pipeline turned it into Simplified");
    }
    assert!(text.contains("开放时间"), "the sample says 开放时间: {text}");
}

/// docs/dictation.md §10.6: the compute choice reaches transcribe.cpp. `cpu` runs on the CPU; on a
/// build with a GPU backend `gpu` runs on the named GPU and `auto` picks a GPU too; both give the
/// same kind of text. Prints the machine, the backends and the latencies.
#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_GGUF and VOLTIP_LOCAL_SAMPLE_WAV; the GPU half needs a build with a GPU backend"]
async fn real_gguf_runs_where_the_compute_choice_says() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let wav = sample_wav();
    let machine = hardware();
    eprintln!("hardware: {} CPU threads, GPUs {:?}", machine.cpu_threads, machine.gpus);
    let run = |compute: Compute| {
        let t = LocalTranscriber::new(root.path()).select(e.id).with_compute(compute);
        let wav = wav.clone();
        async move {
            let started = Instant::now();
            let out = t.transcribe(&wav, None, &[]).await.unwrap();
            let cold = started.elapsed();
            let started = Instant::now();
            t.transcribe(&wav, None, &[]).await.unwrap();
            let warm = started.elapsed();
            (t.loaded_backend().unwrap_or_default(), out.text, cold, warm)
        }
    };
    let (backend, text, cold, warm) = run(Compute { device: LocalDevice::Cpu, ..Compute::default() }).await;
    eprintln!("cpu: backend {backend}, cold {cold:?}, warm {warm:?}: {text}");
    assert!(backend.to_ascii_lowercase().contains("cpu"), "{backend}");
    assert!(is_chinese(&text), "{text}");
    let Some(gpu) = machine.gpus.first() else {
        eprintln!("no GPU backend in this build: the GPU half is skipped");
        return;
    };
    let (backend, text, cold, warm) = run(Compute { device: LocalDevice::Gpu, gpu: Some(gpu.name.clone()), threads: None }).await;
    eprintln!("gpu {}: backend {backend}, cold {cold:?}, warm {warm:?}: {text}", gpu.name);
    assert!(!backend.to_ascii_lowercase().contains("cpu"), "asked for {}, ran on {backend}", gpu.name);
    assert!(is_chinese(&text), "{text}");
    let (backend, _, _, _) = run(Compute::default()).await;
    eprintln!("auto: backend {backend}");
    assert!(!backend.to_ascii_lowercase().contains("cpu"), "auto on a GPU build ran on {backend}");
}

/// Times every decode of the transcriber it wraps: audio length in, time spent (M9).
struct Timed {
    inner: std::sync::Arc<LocalTranscriber>,
    calls: std::sync::Mutex<Vec<(u64, u64)>>,
}

#[async_trait::async_trait]
impl Transcriber for Timed {
    async fn transcribe(
        &self,
        wav: &[u8],
        language: Option<&str>,
        glossary: &[String],
    ) -> Result<voltip_core::dictation::Transcript, voltip_core::dictation::DictationError> {
        let audio_ms = voltip_core::dictation::wav::pcm_data(wav).map_or(0, |pcm| pcm.len() as u64 / 32);
        let started = Instant::now();
        let out = self.inner.transcribe(wav, language, glossary).await;
        self.calls.lock().unwrap().push((audio_ms, started.elapsed().as_millis() as u64));
        out
    }
}

/// M9, an experiment (docs/dictation.md §11.8; user request 2026-09-30, plan item M9): the live
/// preview from the local Qwen3-ASR model, previewing the way the built-in service does —
/// `RedecodeStreaming` over `LocalTranscriber`, the sample fed at the microphone's pace. Prints
/// every decode (audio length and time), p50 / p95, the preview timeline, and the share of the
/// wall time spent decoding. The bar for offering it (the plan): p95 < 1.2 s with the 0.6B model
/// on the Windows build host. Data only: nothing in the app uses it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs VOLTIP_LOCAL_GGUF (a downloaded Qwen3-ASR Q6_K gguf) and VOLTIP_LOCAL_SAMPLE_WAV; an experiment, not a gate"]
async fn real_qwen3_redecode_preview_timing() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let wav = sample_wav();
    let local = std::sync::Arc::new(LocalTranscriber::new(root.path()).select(e.id));
    // Loaded before the take, as the warm-up does (docs/dictation.md §10.7).
    let load = Instant::now();
    local.transcribe(&wav, None, &[]).await.unwrap();
    println!("model={id} load + first decode of the whole sample: {} ms", load.elapsed().as_millis());
    // The default sentence cap (20 s, the built-in service's), then 8 s to bound every decode.
    for longest in [Duration::from_secs(20), Duration::from_secs(8)] {
        let timed = std::sync::Arc::new(Timed { inner: local.clone(), calls: std::sync::Mutex::new(Vec::new()) });
        let params = voltip_core::dictation::redecode::RedecodeParams { longest, ..Default::default() };
        let streaming = voltip_core::dictation::redecode::RedecodeStreaming::with_params(timed.clone(), Vec::new(), params);
        let (samples, rate) = voltip_asr_local::decode_wav(&wav).unwrap();
        assert_eq!(rate, 16_000, "the sample must be 16 kHz mono");
        let (events, fin, wall_ms) = tokio::task::spawn_blocking(move || {
            let mut session = streaming.open(Some("zh")).unwrap();
            let started = Instant::now();
            let mut events = Vec::new();
            for (i, chunk) in samples.chunks(LIVE_CHUNK_SAMPLES).enumerate() {
                if let Some(wait) = Duration::from_millis(100 * i as u64).checked_sub(started.elapsed()) {
                    std::thread::sleep(wait);
                }
                session.feed(chunk);
                loop {
                    match session.poll() {
                        StreamEvent::Idle => break,
                        event => events.push((started.elapsed().as_millis(), event)),
                    }
                }
            }
            let fin = session.finish().unwrap();
            (events, fin, started.elapsed().as_millis())
        })
        .await
        .unwrap();
        println!("--- longest={longest:?}");
        for (at, event) in &events {
            println!("{at:>6} ms  {event:?}");
        }
        let calls = timed.calls.lock().unwrap().clone();
        let mut times: Vec<u64> = calls.iter().map(|&(_, t)| t).collect();
        times.sort_unstable();
        let pick = |q: f64| times[((times.len() as f64 - 1.0) * q).round() as usize];
        let busy: u64 = times.iter().sum();
        println!("decodes (audio ms, decode ms): {calls:?}");
        println!(
            "p50={} ms p95={} ms max={} ms; decoding {busy} ms of {wall_ms} ms wall ({}%); final={fin:?}",
            pick(0.5),
            pick(0.95),
            times.last().unwrap(),
            busy * 100 / u64::try_from(wall_ms.max(1)).unwrap()
        );
        assert!(events.iter().any(|(_, e)| matches!(e, StreamEvent::Partial { .. })), "a preview came back while the sample played");
        let text: String = fin.committed.iter().map(|s| s.text.as_str()).chain(std::iter::once(fin.tail.as_str())).collect();
        assert!(text.contains("想创建"), "the sample says 想创建: {text}");
    }
}

/// A recogniser whose answers wait for the simulated clock: the model decodes at its own pace, and
/// the answer is let go once the time the built-in service takes has passed on the recording's clock.
struct Paced {
    inner: std::sync::Arc<LocalTranscriber>,
    /// The requests out, oldest first.
    out: std::sync::Mutex<Vec<Out>>,
    now_ms: std::sync::atomic::AtomicU64,
    /// Every request so far: when it was sent and how much audio it carried, both in ms.
    requests: std::sync::Mutex<Vec<(u64, u64)>>,
}

/// One request out: which one it is, when it was sent and how much audio it carries (ms), and what
/// lets its answer go.
#[derive(Clone)]
struct Out {
    number: usize,
    sent: u64,
    audio: u64,
    go: std::sync::Arc<tokio::sync::Semaphore>,
}

/// Takes its request off the list when it was answered, or when the session gave it up.
struct Leaves<'a>(&'a Paced, usize);

impl Drop for Leaves<'_> {
    fn drop(&mut self) {
        self.0.out.lock().unwrap().retain(|out| out.number != self.1);
    }
}

#[async_trait::async_trait]
impl voltip_core::dictation::Transcriber for Paced {
    async fn transcribe(
        &self,
        wav: &[u8],
        language: Option<&str>,
        glossary: &[String],
    ) -> Result<voltip_core::dictation::Transcript, voltip_core::dictation::DictationError> {
        let audio = voltip_core::dictation::wav::pcm_data(wav).map_or(0, |pcm| pcm.len() as u64 / 32);
        let sent = self.now_ms.load(std::sync::atomic::Ordering::SeqCst);
        let go = std::sync::Arc::new(tokio::sync::Semaphore::new(0));
        let number = {
            let mut requests = self.requests.lock().unwrap();
            requests.push((sent, audio));
            requests.len()
        };
        self.out.lock().unwrap().push(Out { number, sent, audio, go: go.clone() });
        let _leaves = Leaves(self, number);
        let answer = self.inner.transcribe(wav, language, glossary).await;
        go.acquire().await.unwrap().forget();
        answer
    }
}

/// How the built-in service's preview follows the speech (docs/dictation.md §11.8), with its model
/// and the times a run log measured against it: 190 ms and 13 ms per second of audio
/// (`VOLTIP_PREVIEW_ANSWER_MS`, `190/13`), 450 ms more for a first request without a connection
/// (`VOLTIP_PREVIEW_COLD_MS`). `VOLTIP_PREVIEW_WAVS` lists 16 kHz mono WAV files, `:`-separated;
/// `VOLTIP_PREVIEW_TIMES` other timings to compare, as `first/step` in ms, `:`-separated. Prints
/// every shown text with its time on the recording, how far what is shown trails the speech on
/// average, how many characters were taken back, and how the last preview differs from the
/// recognition of the whole take.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs VOLTIP_LOCAL_GGUF (Qwen3-ASR 1.7B Q6_K) and VOLTIP_PREVIEW_WAVS; prints what the preview shows"]
async fn real_the_built_in_preview_follows_the_speech() {
    use std::sync::atomic::Ordering;
    use voltip_core::dictation::redecode::{RedecodeParams, RedecodeStreaming};
    let pair = |text: &str| -> (u64, u64) {
        let (a, b) = text.split_once('/').expect("two numbers, as a/b");
        (a.trim().parse().unwrap(), b.trim().parse().unwrap())
    };
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let e = entry("qwen3-asr-1.7b").unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let cold: u64 = std::env::var("VOLTIP_PREVIEW_COLD_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    let (answer_ms, per_second) = std::env::var("VOLTIP_PREVIEW_ANSWER_MS").map_or((190, 13), |v| pair(&v));
    let timings: Vec<RedecodeParams> = match std::env::var("VOLTIP_PREVIEW_TIMES") {
        Err(_) => vec![RedecodeParams::default()],
        Ok(list) => list
            .split(':')
            .map(pair)
            .map(|(first, step)| RedecodeParams { first: Duration::from_millis(first), step: Duration::from_millis(step), ..RedecodeParams::default() })
            .collect(),
    };
    let local = std::sync::Arc::new(LocalTranscriber::new(root.path()).select(e.id));
    for path in std::env::var("VOLTIP_PREVIEW_WAVS").expect("VOLTIP_PREVIEW_WAVS").split(':') {
        let wav = std::fs::read(path).unwrap();
        let whole = local.transcribe(&wav, None, &[]).await.unwrap().text;
        for params in &timings {
            let paced = std::sync::Arc::new(Paced {
                inner: local.clone(),
                out: std::sync::Mutex::new(Vec::new()),
                now_ms: std::sync::atomic::AtomicU64::new(0),
                requests: std::sync::Mutex::new(Vec::new()),
            });
            let (samples, rate) = voltip_asr_local::decode_wav(&wav).unwrap();
            assert_eq!(rate, 16_000, "the sample must be 16 kHz mono");
            let streaming = RedecodeStreaming::with_params(paced.clone(), Vec::new(), *params).flushing(false);
            let clock = paced.clone();
            let (shown, behind) = tokio::task::spawn_blocking(move || {
                let mut session = streaming.open(None).unwrap();
                let chunk = streaming.chunk_samples();
                let (mut committed, mut shown) = (String::new(), Vec::<(u64, String)>::new());
                // When the newest answered request was sent, and how old that was at every step.
                let (mut heard, mut behind) = (None::<u64>, Vec::<u64>::new());
                for (i, piece) in samples.chunks(chunk).enumerate() {
                    let now = (chunk * (i + 1)) as u64 / 16;
                    clock.now_ms.store(now, Ordering::SeqCst);
                    session.feed(piece);
                    // The request a feed starts is in the runtime's hands: its start is read below.
                    std::thread::sleep(Duration::from_millis(10));
                    let mut due = clock.out.lock().unwrap().clone();
                    due.retain(|o| now >= o.sent + answer_ms + o.audio * per_second / 1000 + if o.number == 1 { cold } else { 0 });
                    for out in due {
                        out.go.add_permits(1);
                        let answered = Instant::now();
                        let waiting = || clock.out.lock().unwrap().iter().any(|o| o.number == out.number);
                        while waiting() && answered.elapsed() < Duration::from_secs(60) {
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        std::thread::sleep(Duration::from_millis(10));
                        heard = heard.max(Some(out.sent));
                    }
                    behind.extend(heard.map(|at| now - at));
                    loop {
                        let text = match session.poll() {
                            StreamEvent::Idle => break,
                            StreamEvent::Partial { current } => format!("{committed}{current}"),
                            StreamEvent::Endpoint { text, .. } => {
                                committed.push_str(&text);
                                committed.clone()
                            }
                            StreamEvent::Error(e) => panic!("{e}"),
                        };
                        if shown.last().is_none_or(|(_, before)| *before != text) {
                            shown.push((now, text));
                        }
                    }
                }
                (shown, behind)
            })
            .await
            .unwrap();
            println!("=== {path} first {:?} step {:?}", params.first, params.step);
            for (at, text) in &shown {
                println!("{:>6.2} s  {text}", *at as f64 / 1000.0);
            }
            let requests = paced.requests.lock().unwrap().clone();
            println!("requests (at ms, audio ms): {requests:?}");
            assert!(!shown.is_empty(), "nothing was shown while the sample played");
            let kept = |(_, a): &(u64, String), (_, b): &(u64, String)| a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
            let taken_back: usize = shown.windows(2).map(|w| w[0].1.chars().count() - kept(&w[0], &w[1])).sum();
            println!("last preview: {}", shown.last().unwrap().1);
            println!("whole take:   {whole}");
            println!(
                "first {:.2} s, last {:.2} s, {} requests, {} ms behind on average, {taken_back} characters taken back",
                shown[0].0 as f64 / 1000.0,
                shown.last().unwrap().0 as f64 / 1000.0,
                requests.len(),
                behind.iter().sum::<u64>() / behind.len() as u64,
            );
        }
    }
}

/// The times of every cue in `srt`, in milliseconds: `(start, end)` in order.
fn cue_times(srt: &str) -> Vec<(u64, u64)> {
    let ms = |t: &str| -> u64 {
        let (hms, millis) = t.trim().split_once(',').unwrap();
        let parts: Vec<u64> = hms.split(':').map(|p| p.parse().unwrap()).collect();
        ((parts[0] * 60 + parts[1]) * 60 + parts[2]) * 1000 + millis.parse::<u64>().unwrap()
    };
    srt.lines().filter_map(|l| l.split_once(" --> ")).map(|(a, b)| (ms(a), ms(b))).collect()
}

/// An imported file (docs/dictation.md §31), from three containers: the 60 s clip turned into MP3,
/// M4A (AAC) and MKV (Opus) by ffmpeg on the spot, each decoded by `voltip-media`, cut into the
/// import's 3–15 s segments where the speech pauses and recognised by the local model, as the
/// import and `--transcribe-file` do. The three texts agree word for word, every segment keeps to
/// the bounds, and each file's subtitles go forward in time.
#[tokio::test]
#[ignore = "needs VOLTIP_IMPORT_CLIP (60 s, 16 kHz mono WAV), VOLTIP_LOCAL_MODEL_DIR, VOLTIP_LOCAL_VAD_MODEL and ffmpeg"]
async fn real_imports_of_one_clip_agree_across_containers() {
    use voltip_core::dictation::long::{self, SEGMENT_ATTEMPTS};
    use voltip_core::history::export::{SegmentText, srt};
    use voltip_core::import::{SEGMENT_BOUNDS, run::cut_points};

    let clip = PathBuf::from(std::env::var("VOLTIP_IMPORT_CLIP").expect("VOLTIP_IMPORT_CLIP"));
    let model_dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_MODEL_DIR").expect("VOLTIP_LOCAL_MODEL_DIR"));
    let vad = PathBuf::from(std::env::var("VOLTIP_LOCAL_VAD_MODEL").expect("VOLTIP_LOCAL_VAD_MODEL"));
    let ffmpeg = std::env::var("VOLTIP_FFMPEG").unwrap_or_else(|_| "ffmpeg".into());
    let id = if model_dir.to_string_lossy().contains("paraformer") { "paraformer-zh" } else { "sense-voice-small" };
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), entry(id).unwrap(), |name| model_dir.join(name));
    stage(root.path(), vad_entry(), |_| vad.clone());
    let transcriber = LocalTranscriber::new(root.path()).select(id);
    let segmenter = VadSegmenterFactory::new(root.path(), None);

    let work = tempfile::tempdir().unwrap();
    let mut texts = Vec::new();
    for (name, codec) in
        [("clip.mp3", ["-c:a", "libmp3lame", "-b:a", "64k"]), ("clip.m4a", ["-c:a", "aac", "-b:a", "64k"]), ("clip.mkv", ["-c:a", "libopus", "-b:a", "32k"])]
    {
        let media = work.path().join(name);
        let status = std::process::Command::new(&ffmpeg)
            .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&clip)
            .args(codec)
            .arg(&media)
            .status()
            .expect("ffmpeg runs");
        assert!(status.success(), "ffmpeg could not make {name}");
        let started = Instant::now();
        let pcm = work.path().join(format!("{name}.pcm"));
        let decoded = voltip_media::decode_to_pcm(&media, &pcm, &|_, _| {}, &voltip_core::CancelToken::new()).unwrap();
        let decode_ms = started.elapsed().as_millis();
        let seconds = decoded.samples as f64 / long::RATE as f64;
        assert!((59.0..=61.5).contains(&seconds), "{name}: {seconds:.2} s decoded");
        let cuts = cut_points(&pcm, decoded.samples, Some(&segmenter)).unwrap();
        let mut segments = Vec::new();
        let mut start = 0;
        for &end in &cuts {
            let wav = long::read_segment(&pcm, start, end).unwrap();
            let mut answer = Err(voltip_core::DictationError::NoSpeech);
            for _ in 0..SEGMENT_ATTEMPTS {
                answer = long::recognize_segment(
                    &transcriber,
                    &wav,
                    Some("zh"),
                    &[],
                    voltip_core::ChineseScript::default(),
                    &voltip_core::usage::AsrCall::default(),
                )
                .await;
                if answer.is_ok() {
                    break;
                }
            }
            let ms = |sample: u64| sample * 1000 / long::RATE;
            segments.push(Segment { text: answer.unwrap().text, refined: None, start_ms: ms(start), end_ms: ms(end) });
            start = end;
        }
        assert_eq!(start, decoded.samples, "{name}: the segments cover the file");
        let lengths: Vec<u64> = segments.iter().map(|s| s.end_ms - s.start_ms).collect();
        let (min, max) = (SEGMENT_BOUNDS.min * 1000 / long::RATE, SEGMENT_BOUNDS.max * 1000 / long::RATE);
        assert!(lengths[..lengths.len() - 1].iter().all(|l| (min..=max).contains(l)), "{name}: segments of {lengths:?} ms");
        assert!(lengths.last().is_some_and(|l| *l <= max), "{name}: the last segment {lengths:?}");
        let pieces: Vec<(u64, u64, Option<String>)> = segments.iter().map(|s| (s.start_ms, s.end_ms, Some(s.text.clone()))).collect();
        let text = long::assemble(&pieces, &[]);
        let subtitles = srt(&segments, SegmentText::Raw);
        let times = cue_times(&subtitles);
        assert!(!times.is_empty(), "{name}: no cue");
        let mut previous = 0;
        for &(a, b) in &times {
            assert!(a < b && a >= previous, "{name}: the cues go back in time: {times:?}");
            previous = b;
        }
        println!("{name}: decoded in {decode_ms} ms, {} segments {lengths:?} ms, {} cues, text={text}", segments.len(), times.len());
        assert!(is_chinese(&text), "{name}: {text}");
        texts.push((name, text));
    }
    // The words agree; the model's punctuation may differ by a mark where a lossy codec changed the
    // pause a little (measured 2026-10-30: one full stop between the MKV and the others).
    let words = |text: &str| -> String { text.chars().filter(|c| c.is_alphanumeric()).collect() };
    let (first, reference) = &texts[0];
    for (name, text) in &texts[1..] {
        assert_eq!(words(text), words(reference), "{name} and {first} were heard differently:\n{text}\n{reference}");
    }
}
/// The sample repeated with 300 ms of silence between the repeats until it is `seconds` long, as
/// 16 kHz samples; how many whole repeats it holds.
fn repeated_sample(seconds: usize) -> (Vec<f32>, usize) {
    let (sample, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    assert_eq!(rate, 16_000, "the sample is 16 kHz mono");
    let (mut clip, mut repeats) = (Vec::new(), 0);
    while clip.len() + sample.len() <= seconds * 16_000 {
        clip.extend_from_slice(&sample);
        clip.extend(std::iter::repeat_n(0.0_f32, 300 * 16));
        repeats += 1;
    }
    clip.resize(seconds * 16_000, 0.0);
    (clip, repeats)
}

fn wav_of(samples: &[f32]) -> Vec<u8> {
    let pcm: Vec<i16> = samples.iter().map(|s| (s.clamp(-1.0, 1.0) * 32_767.0) as i16).collect();
    voltip_core::dictation::wav::encode_pcm16(&pcm, 16_000)
}

/// Chinese characters only, in simplified form.
fn hanzi(text: &str) -> String {
    voltip_core::script::normalized(voltip_core::ChineseScript::Simplified, text).chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).collect()
}

/// docs/dictation.md §29: a 60 s and a 121 s input through the transcriber give the text of their
/// pieces recognised one by one and put together (the cuts the VAD makes, each piece at most the
/// entry's `max_piece`), and nothing of it is dropped: about as many characters as its repeats of
/// the sample give alone.
async fn long_inputs_are_recognised_like_their_pieces(e: &'static ModelEntry, root: &Path, language: Option<&'static str>) {
    let model = PathBuf::from(std::env::var("VOLTIP_LOCAL_VAD_MODEL").expect("VOLTIP_LOCAL_VAD_MODEL"));
    stage(root, vad_entry(), |_| model.clone());
    let t = LocalTranscriber::new(root).select(e.id);
    let once = hanzi(&t.transcribe(&sample_wav(), language, &[]).await.unwrap().text).chars().count();
    assert!(once >= 4, "the sample is recognised as Chinese ({once} characters)");
    let hint = voltip_asr_local::transcriber::language_for(e.engine, language);
    let mut recognizer = DefaultLoader.load(e, &root.join(e.id), hint, &Compute::default()).unwrap();
    for seconds in [60, 121] {
        let (clip, repeats) = repeated_sample(seconds);
        let started = Instant::now();
        let whole = t.transcribe(&wav_of(&clip), language, &[]).await.unwrap().text;
        let whole_ms = started.elapsed().as_millis();
        let (samples, _) = voltip_asr_local::decode_wav(&wav_of(&clip)).unwrap();
        let pieces = voltip_asr_local::segmenter::pieces(&samples, 16_000, e.max_piece, &VadTrimmer::new(root));
        let mut segments = Vec::new();
        for piece in &pieces {
            assert!(piece.len() <= e.max_piece.as_secs() as usize * 16_000, "a piece of {} samples", piece.len());
            let text = recognizer.transcribe(16_000, &samples[piece.clone()], &Abort::new()).unwrap();
            segments.push((piece.start as u64, piece.end as u64, Some(text)));
        }
        let by_piece = voltip_core::dictation::long::assemble(&segments, &[]);
        // Nothing is dropped: the long input yields about as many characters as its repeats do alone.
        let found = hanzi(&whole).chars().count();
        let lengths: Vec<f64> = pieces.iter().map(|p| p.len() as f64 / 16_000.0).collect();
        println!("model={} {seconds} s: {} piece(s) {lengths:.1?} in {whole_ms} ms, {found} characters for {repeats} × {once}: {whole}", e.id, pieces.len());
        assert_eq!(whole, by_piece.trim(), "{seconds} s: the transcriber's text is its pieces' text");
        assert!(found * 10 >= repeats * once * 8, "{seconds} s: {found} characters for {repeats} repeats of {once}: {whole}");
        if seconds as u64 > e.max_piece.as_secs() {
            assert!(pieces.len() > 1, "{seconds} s is longer than the {} s max_piece", e.max_piece.as_secs());
        }
    }
}

#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_MODEL_DIR (a downloaded sherpa-onnx model), VOLTIP_LOCAL_VAD_MODEL and VOLTIP_LOCAL_SAMPLE_WAV"]
async fn real_sherpa_long_inputs_are_recognised_like_their_pieces() {
    let model_dir = PathBuf::from(std::env::var("VOLTIP_LOCAL_MODEL_DIR").expect("VOLTIP_LOCAL_MODEL_DIR"));
    let id = if model_dir.to_string_lossy().contains("paraformer") { "paraformer-zh" } else { "sense-voice-small" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |name| model_dir.join(name));
    long_inputs_are_recognised_like_their_pieces(e, root.path(), Some("zh")).await;
}

#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (a downloaded Qwen3-ASR Q6_K gguf), VOLTIP_LOCAL_VAD_MODEL and VOLTIP_LOCAL_SAMPLE_WAV"]
async fn real_gguf_long_inputs_are_recognised_like_their_pieces() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    long_inputs_are_recognised_like_their_pieces(e, root.path(), None).await;
}

/// docs/dictation.md §29.11: the store moves and deletes model files (`relocate`, `remove`) while
/// the model may be in memory, so with the model loaded its file must be free to rename and
/// delete, and the recogniser must keep working. The loader copies the weights; on the Windows
/// build machine (Windows Server 2025) this held with a mapped GGUF too (2026-10-30), so the test
/// guards the store's assumption on every platform, not the copy itself.
#[test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (Qwen3-ASR GGUF) and VOLTIP_LOCAL_SAMPLE_WAV"]
fn real_a_loaded_gguf_model_leaves_its_file_free_to_move_and_delete() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    // A link (or a copy): what is renamed and deleted below is never the input itself.
    stage(root.path(), e, |_| gguf.clone());
    let (samples, rate) = voltip_asr_local::decode_wav(&sample_wav()).unwrap();
    let mut recognizer = DefaultLoader.load(e, &root.path().join(e.id), None, &Compute::default()).unwrap();
    let first = recognizer.transcribe(rate, &samples, &Abort::new()).unwrap();
    let file = root.path().join(e.id).join(e.files()[0].name);
    let moved = file.with_extension("moved");
    std::fs::rename(&file, &moved).expect("the loaded model's file can be moved");
    std::fs::remove_file(&moved).expect("the loaded model's file can be deleted");
    let again = recognizer.transcribe(rate, &samples, &Abort::new()).unwrap();
    println!("model={id} first={first} after_delete={again}");
    assert_eq!(first, again, "the model in memory recognises as before");
}

/// docs/dictation.md §29: transcribe.cpp 0.6.0 looks at a cancel only before a Qwen3-ASR run, so a
/// cancelled take's piece in progress ends as it would have; a cancelled take starts no further
/// piece, though, and the next take gets the model right after that piece, long before the rest of
/// the cancelled take would have been recognised.
#[tokio::test]
#[ignore = "needs VOLTIP_LOCAL_GGUF (a downloaded Qwen3-ASR Q6_K gguf) and VOLTIP_LOCAL_SAMPLE_WAV"]
async fn real_a_cancelled_gguf_take_frees_the_model_after_its_piece() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_LOCAL_GGUF").expect("VOLTIP_LOCAL_GGUF"));
    let id = if gguf.to_string_lossy().contains("1.7B") { "qwen3-asr-1.7b" } else { "qwen3-asr-0.6b" };
    let e = entry(id).unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let t = LocalTranscriber::new(root.path()).select(e.id).with_compute(Compute { device: LocalDevice::Cpu, ..Compute::default() });
    let sample = sample_wav();
    t.transcribe(&sample, None, &[]).await.unwrap();
    let started = Instant::now();
    t.transcribe(&sample, None, &[]).await.unwrap();
    let one = started.elapsed();
    let (clip, _) = repeated_sample(60);
    let clip = wav_of(&clip);
    let started = Instant::now();
    t.transcribe(&clip, None, &[]).await.unwrap();
    let full = started.elapsed();
    let task = tokio::spawn({
        let (t, clip) = (t.clone(), clip.clone());
        async move { t.transcribe(&clip, None, &[]).await }
    });
    // An eighth into a run like the one before: inside its first piece.
    tokio::time::sleep(full / 8).await;
    task.abort();
    let cancelled_at = Instant::now();
    assert!(task.await.unwrap_err().is_cancelled());
    let next = t.transcribe(&sample, None, &[]).await.unwrap();
    let waited = cancelled_at.elapsed();
    println!(
        "model={id} 60 s in {full:?}, the sample alone in {one:?}; the take after a cancel an eighth in was done {waited:?} after the cancel: {}",
        next.text
    );
    assert!(is_chinese(&next.text));
    // Waiting for the rest of the cancelled take would be about seven eighths of it; its pieces are
    // at most half of it (four pieces of about 17 s here).
    assert!(waited < full * 6 / 10 + one, "the next take waited {waited:?}; the whole 60 s take takes {full:?}, the sample {one:?}");
}

/// MedASR (docs/dictation.md §10.10) through the transcriber, as a take on it runs: the text comes
/// back as typed (no `{period}` or `[EXAM TYPE]` left, a header at the start of its line), on the
/// CPU and, in a build with a GPU backend, on the GPU. Measured 2026-11-30 on the Linux machine
/// (CPU, 8 threads): the 43.8 s radiology sample in 1.2 s.
#[tokio::test]
#[ignore = "needs VOLTIP_MEDASR_GGUF (medasr-Q8_0.gguf) and VOLTIP_MEDASR_SAMPLE_WAV (an English dictation, 16 kHz mono)"]
async fn real_medasr_gguf_transcribes_a_dictation() {
    let gguf = PathBuf::from(std::env::var("VOLTIP_MEDASR_GGUF").expect("VOLTIP_MEDASR_GGUF"));
    let wav = std::fs::read(std::env::var("VOLTIP_MEDASR_SAMPLE_WAV").expect("VOLTIP_MEDASR_SAMPLE_WAV")).expect("the sample");
    let expect_line = std::env::var("VOLTIP_MEDASR_EXPECT_LINE").ok().filter(|l| !l.is_empty());
    let e = entry("medasr").unwrap();
    let root = tempfile::tempdir().unwrap();
    stage(root.path(), e, |_| gguf.clone());
    let machine = hardware();
    eprintln!("hardware: {} CPU threads, GPUs {:?}", machine.cpu_threads, machine.gpus);
    let mut computes = vec![Compute { device: LocalDevice::Cpu, ..Compute::default() }];
    if let Some(gpu) = machine.gpus.first() {
        computes.push(Compute { device: LocalDevice::Gpu, gpu: Some(gpu.name.clone()), threads: None });
    } else {
        eprintln!("no GPU backend in this build: the GPU half is skipped");
    }
    for compute in computes {
        let device = compute.device;
        let t = LocalTranscriber::new(root.path()).select(e.id).with_compute(compute);
        let started = Instant::now();
        // An English hint, as the settings may give one: the family takes none, and must not fail.
        let out = t.transcribe(&wav, Some("en"), &[]).await.unwrap();
        let elapsed = started.elapsed();
        let backend = t.loaded_backend().unwrap_or_default();
        eprintln!("{device:?}: backend {backend}, {elapsed:?} (load and infer):\n{}", out.text);
        assert_eq!(out.model.as_deref(), Some("医学口述"));
        assert!(out.text.chars().any(|c| c.is_ascii_alphabetic()), "no English text: {:?}", out.text);
        assert!(!out.text.contains('{') && !out.text.contains('['), "a mark left in: {}", out.text);
        if let Some(line) = &expect_line {
            assert!(out.text.lines().any(|l| l.starts_with(line.as_str())), "no line starting with {line:?}: {}", out.text);
        }
        if device == LocalDevice::Gpu {
            assert!(!backend.to_ascii_lowercase().contains("cpu"), "asked for the GPU, ran on {backend}");
        }
    }
}

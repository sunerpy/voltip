#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The library's log names the model, the file of the catalogue, the step and the system's error —
//! never where the models are: the folder can be one the user chose, and its name and the names
//! above it are theirs. Every line of the process is captured with this crate at its most detailed
//! level, over installs, imports and moves that work and that fail, and over models that do not
//! load. Its own test binary: the subscriber is the process's.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sha2::{Digest as _, Sha256};
use voltip_asr_local::catalogue::Markup;
use voltip_asr_local::{
    CATALOGUE_VERSION, Capability, Compute, DefaultLoader, Engine, ImportError, LocalTranscriber, MANIFEST_FILE, Manifest, ModelEntry, ModelFile, ModelStore,
    Package, Recognizer, RecognizerLoader, STAGING_SUFFIX, Source, StoreError, Tier,
};
use voltip_core::dictation::Transcriber as _;
use voltip_core::{CancelToken, PackageProblem, ProgressSink};
use wiremock::matchers::{method, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A folder the user named; every models folder below is inside one.
const MARK: &str = "Zq7标记";
/// The name of the folder the user moves the models to.
const CHOSEN: &str = "Zq7chosen";

const MODEL: &[u8] = b"model bytes that no engine loads";
const TOKENS: &[u8] = b"tokens";
const PACKAGE_NAME: &str = "tiny-stream.tar.bz2";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call, none of which names a folder of the user's.
    fn take(&self) -> String {
        let log = String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap();
        for secret in [MARK, CHOSEN] {
            assert!(!log.contains(secret), "{secret:?} is in the log:\n{log}");
        }
        log
    }
}

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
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

/// `log` has one line with `message`, and it has `facts`.
fn one(log: &str, message: &str, facts: &[&str]) {
    let lines: Vec<&str> = log.lines().filter(|line| line.contains(message)).collect();
    let [line] = lines[..] else { panic!("one line with {message:?}:\n{log}") };
    for fact in facts {
        assert!(line.contains(fact), "{fact:?} is missing:\n{line}");
    }
}

fn sha(data: &[u8]) -> &'static str {
    Box::leak(Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect::<String>().into_boxed_str())
}

fn model(id: &'static str, engine: Engine, package: Option<Package>, files: &'static [ModelFile]) -> ModelEntry {
    ModelEntry {
        id,
        name: id,
        engine,
        tier: Tier::Light,
        capabilities: &[Capability::Offline],
        languages: &["zh"],
        description: "test",
        recommended: false,
        repo: "test/tiny",
        package,
        files,
        max_piece: Duration::from_secs(119),
        terms: None,
        markup: Markup::None,
    }
}

/// A model of two files, one that comes in a package, and one for transcribe.cpp.
fn catalogue() -> &'static [ModelEntry] {
    let files: &'static [ModelFile] = Box::leak(Box::new([
        ModelFile { name: "model.int8.onnx", size: MODEL.len() as u64, sha256: sha(MODEL) },
        ModelFile { name: "tokens.txt", size: TOKENS.len() as u64, sha256: sha(TOKENS) },
    ]));
    let gguf: &'static [ModelFile] = Box::leak(Box::new([ModelFile { name: "tiny.gguf", size: MODEL.len() as u64, sha256: sha(MODEL) }]));
    let package = Package { path: "releases/tiny-stream.tar.bz2", dir: "tiny-stream" };
    Box::leak(Box::new([
        model("tiny", Engine::SenseVoice, None, files),
        model("tiny-stream", Engine::ZipformerStreaming, Some(package), files),
        model("tiny-gguf", Engine::TranscribeCpp, None, gguf),
    ]))
}

/// `<root>/<id>`, complete: its files and the manifest a download writes.
fn install(root: &Path, id: &str) -> PathBuf {
    let entry = catalogue().iter().find(|e| e.id == id).unwrap();
    let dir = root.join(id);
    std::fs::create_dir_all(&dir).unwrap();
    for file in entry.files {
        std::fs::write(dir.join(file.name), if file.name == "tokens.txt" { TOKENS } else { MODEL }).unwrap();
    }
    let files = entry.files.iter().map(|f| (f.name.to_owned(), f.sha256.to_owned())).collect();
    let manifest = Manifest { id: id.into(), version: CATALOGUE_VERSION, downloaded_at: 1_758_700_000, files };
    std::fs::write(dir.join(MANIFEST_FILE), serde_json::to_vec(&manifest).unwrap()).unwrap();
    dir
}

fn sink() -> ProgressSink {
    Arc::new(|_| {})
}

/// Downloads and imports: one that works, a package that does not unpack, a leftover that stays.
async fn installs(captured: &Captured, root: &Path) {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path_regex("model.int8.onnx$")).respond_with(ResponseTemplate::new(200).set_body_bytes(MODEL)).mount(&server).await;
    Mock::given(method("GET")).and(path_regex("tokens.txt$")).respond_with(ResponseTemplate::new(200).set_body_bytes(TOKENS)).mount(&server).await;
    let store = ModelStore::with_sources(root, catalogue(), vec![Source::Base(server.uri())]);

    store.download("tiny", sink(), CancelToken::new()).await.unwrap();
    one(&captured.take(), "model installed", &["model=\"tiny\""]);
    std::fs::remove_file(root.join("tiny").join(MANIFEST_FILE)).unwrap();
    store.import("tiny", sink()).await.unwrap();
    one(&captured.take(), "model imported by hand", &["model=\"tiny\""]);

    // The package put into the folder is not one.
    let dir = root.join("tiny-stream");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(PACKAGE_NAME), b"<html>a login page</html>").unwrap();
    assert_eq!(store.import("tiny-stream", sink()).await, Err(ImportError::Store(StoreError::Package(PackageProblem::Broken))));
    one(&captured.take(), "the package does not unpack", &[&format!("archive={PACKAGE_NAME}"), "error="]);

    // Something that is no file has the package's name: the finished download cannot delete it.
    std::fs::remove_file(dir.join(PACKAGE_NAME)).unwrap();
    std::fs::create_dir(dir.join(PACKAGE_NAME)).unwrap();
    store.download("tiny-stream", sink(), CancelToken::new()).await.unwrap();
    let log = captured.take();
    one(&log, "could not delete a leftover download", &[&format!("file={PACKAGE_NAME}"), "error="]);
    one(&log, "model installed", &["model=\"tiny-stream\""]);
}

/// Moves of the library: one that works, one that fails in the copy, one that cannot be undone and
/// one that leaves an old copy behind.
fn moves(captured: &Captured, base: &Path) {
    let nothing = |_: u64, _: u64| {};
    let store = |root: &Path| ModelStore::with_sources(root, catalogue(), Vec::new());
    let folders = |name: &str| {
        let base = base.join(name);
        (base.join("models"), base.join(CHOSEN))
    };

    let (from, to) = folders("works");
    install(&from, "tiny");
    install(&from, "tiny-gguf");
    store(&from).move_to(&to, &nothing, &CancelToken::new(), &|_, _| Ok(())).unwrap();
    one(&captured.take(), "models moved", &["models=2"]);

    // Something appears under the name of the copy just before it is made.
    let (from, to) = folders("copy-fails");
    install(&from, "tiny");
    let in_the_way = to.join(format!("tiny{STAGING_SUFFIX}"));
    let appears = |_: u64, _: u64| {
        let _ = std::fs::create_dir(&in_the_way);
    };
    let failed = store(&from).copying_moves().move_to(&to, &appears, &CancelToken::new(), &|_, _| Ok(())).unwrap_err();
    assert!(failed.to_string().contains(CHOSEN), "the interface names the folder: {failed}");
    one(&captured.take(), "moving the models failed", &["step=\"create the copy\"", "model=\"tiny\"", "kind=AlreadyExists"]);

    // The new location is not saved, and the old folder has a new tenant.
    let (from, to) = folders("not-undone");
    let old = install(&from, "tiny");
    let refuses = |_: &Path, _: &[PathBuf]| {
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("tenant"), b"x").unwrap();
        Err(format!("{}: disk full", old.display()))
    };
    store(&from).move_to(&to, &nothing, &CancelToken::new(), &refuses).unwrap_err();
    let log = captured.take();
    one(&log, "could not be put back", &["model=tiny", "error="]);
    one(&log, "the models' new location could not be saved", &[]);

    // The old copy cannot be deleted: a file took its place.
    let (from, to) = folders("left-behind");
    let old = install(&from, "tiny");
    let replaced = |_: &Path, _: &[PathBuf]| {
        std::fs::remove_dir_all(&old).unwrap();
        std::fs::write(&old, b"x").unwrap();
        Ok(())
    };
    let left = store(&from).copying_moves().move_to(&to, &nothing, &CancelToken::new(), &replaced).unwrap();
    assert_eq!(left, std::slice::from_ref(&old));
    one(&captured.take(), "a model folder could not be deleted yet", &["folder=tiny", "error="]);
}

/// Loads nothing, and says where it looked.
struct NoLoader;

impl RecognizerLoader for NoLoader {
    fn load(&self, entry: &ModelEntry, dir: &Path, _language: Option<&str>, _compute: &Compute) -> Result<Box<dyn Recognizer>, String> {
        Err(format!("the engine could not load {}: load {}: bad magic", entry.id, dir.join("tiny.gguf").display()))
    }
}

/// Models that do not load, for the warm-up and for a take.
async fn loads(captured: &Captured, root: &Path) {
    let dir = install(root, "tiny-gguf");
    let wav = {
        let spec = hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut out = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut out, spec).unwrap();
        (0..16_000).for_each(|_| writer.write_sample(1000_i16).unwrap());
        writer.finalize().unwrap();
        out.into_inner()
    };

    let transcriber = LocalTranscriber::with_loader(root, catalogue(), Arc::new(NoLoader)).select("tiny-gguf");
    transcriber.warm_up(None).unwrap().join().unwrap();
    one(&captured.take(), "local model warm-up failed", &["model=\"tiny-gguf\"", "could not load tiny-gguf", "bad magic"]);
    let failed = transcriber.transcribe(&wav, None, &[]).await.unwrap_err();
    assert!(failed.to_string().contains(&*dir.to_string_lossy()), "the interface keeps the engine's words: {failed}");
    one(&captured.take(), "the local model did not load", &["model=\"tiny-gguf\"", "device: Auto", "kind=\"model\"", "bad magic"]);

    // The real engine, over a file that is no model.
    let transcriber = LocalTranscriber::with_loader(root, catalogue(), Arc::new(DefaultLoader)).select("tiny-gguf");
    transcriber.transcribe(&wav, None, &[]).await.unwrap_err();
    one(&captured.take(), "the local model did not load", &["model=\"tiny-gguf\"", "kind=\"model\"", "error="]);
}

#[tokio::test]
async fn the_logs_do_not_say_where_the_models_are() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_asr_local=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();

    let base = tempfile::tempdir().unwrap();
    let base = base.path().join(MARK);
    installs(&captured, &base.join("installs")).await;
    moves(&captured, &base.join("moves"));
    loads(&captured, &base.join("loads")).await;
}

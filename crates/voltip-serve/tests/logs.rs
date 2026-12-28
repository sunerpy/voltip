#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The service's log says which of its models a request asked for, how much audio it had and how it
//! ended — never the text, the prompt, the token, or what a program wrote where a model's name
//! goes: a scene can be asked for by the name the user gave it. Every line of the process is
//! captured with this crate at its most detailed level. Its own test binary: the subscriber is the
//! process's.

use std::path::Path;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use tower::ServiceExt as _;
use voltip_core::CancelToken;
use voltip_core::serve::{ListenConfig, ModelInfo, PcmFile, ServeError, ServeOutcome, ServeRequest, SpeechService};
use voltip_serve::ServeHandle;

/// In every text of the user's and of the calling program's below.
const MARK: &str = "Zq7标记";
const TOKEN: &str = "zq7-test-token";
const BOUNDARY: &str = "voltip-test-boundary";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call, none of which has anything private.
    fn take(&self) -> String {
        let log = String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap();
        for secret in [MARK, TOKEN] {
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

/// Hears the same thing in every take; refuses the model `voltip:raw`.
struct Fake;

#[async_trait]
impl SpeechService for Fake {
    fn models(&self) -> Vec<ModelInfo> {
        vec![ModelInfo { id: "voltip".into(), name: MARK.into() }, ModelInfo { id: "voltip:raw".into(), name: MARK.into() }]
    }

    fn ready(&self) -> Result<(), String> {
        Ok(())
    }

    async fn transcribe(&self, _audio: PcmFile, request: ServeRequest, _cancel: CancelToken) -> Result<ServeOutcome, ServeError> {
        if request.model.as_deref() == Some("voltip:raw") {
            return Err(ServeError::Invalid(format!("no scene {MARK}")));
        }
        Ok(ServeOutcome { text: MARK.into(), raw_text: MARK.into(), duration_ms: 100, segments: 1, ..ServeOutcome::default() })
    }
}

fn wav() -> Vec<u8> {
    let spec = hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut out = std::io::Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(&mut out, spec).unwrap();
    (0..1600).for_each(|_| writer.write_sample(1000_i16).unwrap());
    writer.finalize().unwrap();
    out.into_inner()
}

/// The request a program sends, `model` left out when it is `None`.
fn request(model: Option<&str>, file: &[u8]) -> Request<Body> {
    let mut body = Vec::new();
    let mut part = |disposition: &str, bytes: &[u8]| {
        body.extend_from_slice(format!("--{BOUNDARY}\r\nContent-Disposition: form-data; {disposition}\r\n\r\n").as_bytes());
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    };
    part(&format!("name=\"file\"; filename=\"{MARK}.wav\""), file);
    part("name=\"prompt\"", MARK.as_bytes());
    if let Some(model) = model {
        part("name=\"model\"", model.as_bytes());
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    Request::post("/v1/audio/transcriptions")
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::from(body))
        .unwrap()
}

fn handle(dir: &Path) -> ServeHandle {
    let config = ListenConfig { addr: "127.0.0.1:0".parse().unwrap(), token: TOKEN.into(), concurrency: 1, max_minutes: 1, uploads_dir: dir.join("uploads") };
    ServeHandle::new(&config, Arc::new(Fake)).unwrap()
}

/// `log` has one line with `message`, and it has `facts`.
fn one(log: &str, message: &str, facts: &[&str]) {
    let lines: Vec<&str> = log.lines().filter(|line| line.contains(message)).collect();
    let [line] = lines[..] else { panic!("one line with {message:?}:\n{log}") };
    for fact in facts {
        assert!(line.contains(fact), "{fact:?} is missing:\n{line}");
    }
}

#[tokio::test]
async fn the_logs_hold_nothing_a_program_sent_or_was_answered() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_serve=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let handle = handle(dir.path());
    let status = async |request: Request<Body>| handle.router().oneshot(request).await.unwrap().status();

    assert_eq!(status(request(Some("voltip"), &wav())).await, StatusCode::OK);
    one(&captured.take(), "transcription done", &["model=\"voltip\"", "audio_ms=100"]);
    assert_eq!(status(request(None, &wav())).await, StatusCode::OK);
    one(&captured.take(), "transcription done", &["model=\"\""]);
    assert_eq!(status(request(Some(&format!("voltip:scene={MARK}")), &wav())).await, StatusCode::OK);
    one(&captured.take(), "transcription done", &["model=\"other\""]);

    assert_eq!(status(request(Some("voltip:raw"), &wav())).await, StatusCode::BAD_REQUEST);
    one(&captured.take(), "transcription refused", &["status=400", "code=\"invalid_model\""]);
    assert_eq!(status(request(Some("voltip"), MARK.as_bytes())).await, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    one(&captured.take(), "transcription refused", &["status=415"]);
}

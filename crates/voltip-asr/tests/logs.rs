#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The clients' log names the model, the sizes, the times and how a request ended — never what was
//! said, the dictionary, the path of the address the user typed, the account's app id or a
//! service's own words. Every line of the process is captured with this crate at its most detailed
//! level, over requests that work, that the service refuses and that do not connect. Its own test
//! binary: the subscriber is the process's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use voltip_asr::vendor::{RealtimeInput, Vendor, client};
use voltip_asr::{AsrClient, AsrConfig, AsrError};
use wiremock::matchers::{method, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// In every text of the user's and of a service's below.
const MARK: &str = "Zq7标记";
/// The path of the address the user typed.
const TYPED: &str = "Zq7typed";
/// The account's app id, part of a service's URL.
const APP_ID: &str = "1402707707";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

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

/// `ms` of silence as a 16 kHz, 16-bit mono WAV.
fn wav(ms: usize) -> Vec<u8> {
    let data = ms * 32;
    let mut wav = Vec::with_capacity(44 + data);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&u32::try_from(36 + data).unwrap().to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&16_000u32.to_le_bytes());
    wav.extend_from_slice(&32_000u32.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&u32::try_from(data).unwrap().to_le_bytes());
    wav.resize(44 + data, 0);
    wav
}

/// A request whose form names `model` (its audio is not UTF-8, so the body is searched as bytes).
fn asks_for(model: &'static str) -> impl wiremock::Match {
    move |request: &wiremock::Request| request.body.windows(model.len()).any(|part| part == model.as_bytes())
}

/// The realtime services of the vendors below, told apart by the path each asks for.
async fn realtime_services() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            tokio::spawn(realtime_session(tcp));
        }
    });
    origin
}

async fn realtime_session(tcp: TcpStream) {
    let mut path = String::new();
    #[allow(clippy::result_large_err, reason = "the callback's type is the library's")]
    let named = |request: &Request, response: Response| {
        path = request.uri().path().to_owned();
        Ok(response)
    };
    let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(tcp, named).await else { return };
    // Tencent Cloud says first whether the signature was right; StepFun opens its session.
    if path.contains("/asr/v2/") {
        let _ = socket.send(Message::text(json!({ "code": 0, "message": "success" }).to_string())).await;
    } else if path.contains("realtime") {
        let _ = socket.send(Message::text(json!({ "type": "session.created" }).to_string())).await;
    }
    while let Some(Ok(message)) = socket.next().await {
        let Message::Text(text) = message else { continue };
        let value: Value = serde_json::from_str(text.as_str()).unwrap_or_default();
        let answer = match value.get("type").and_then(Value::as_str) {
            Some("session.update") => json!({ "type": "session.updated" }),
            // The final commit is refused: nothing was said after the last sentence.
            Some("input_audio_buffer.commit") => json!({
                "type": "error",
                "error": { "event_id": value["event_id"], "type": "invalid_request_error", "code": "input_audio_buffer_commit_empty", "message": MARK },
            }),
            Some("end") => json!({ "code": 4001, "message": MARK }),
            _ => continue,
        };
        if socket.send(Message::text(answer.to_string())).await.is_err() {
            return;
        }
    }
}

/// A session that sends 100 ms of audio and asks for the end of the take.
async fn stream(vendor: Vendor, config: AsrConfig) -> Result<(), AsrError> {
    let (audio, input) = mpsc::unbounded_channel();
    audio.send(RealtimeInput::Audio(vec![0; 3200])).unwrap();
    audio.send(RealtimeInput::Finish).unwrap();
    let (events, _heard) = mpsc::unbounded_channel();
    let client = client(vendor, config).unwrap();
    let session = client.realtime(None, &[], input, events);
    let result = tokio::time::timeout(Duration::from_secs(20), session).await.expect("the session ends");
    drop(audio);
    result
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_logs_hold_nothing_that_was_said_typed_or_answered() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_asr=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();

    let http = MockServer::start().await;
    let refusal = json!({ "error": { "code": "InvalidParameter", "message": format!("cannot read {MARK}") } });
    Mock::given(method("POST")).and(asks_for("refuse-me")).respond_with(ResponseTemplate::new(400).set_body_json(refusal)).mount(&http).await;
    Mock::given(method("POST")).and(asks_for("not-json")).respond_with(ResponseTemplate::new(200).set_body_string(MARK)).mount(&http).await;
    Mock::given(method("POST"))
        .and(path_regex("/asr/flash/v1/"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "code": 4003, "message": MARK })))
        .mount(&http)
        .await;
    Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": format!("说了{MARK}") }))).mount(&http).await;

    let typed = |origin: &str| format!("{origin}/{TYPED}");
    let take = wav(200);
    let whole = |model: &str| AsrClient::new(AsrConfig::new(typed(&http.uri()), model)).unwrap();
    let heard = whole("whisper-large-v3").transcribe_with_prompt(&take, Some("zh"), Some(MARK)).await.unwrap();
    assert!(heard.text.contains(MARK));
    assert!(matches!(whole("refuse-me").transcribe(&take, None).await, Err(AsrError::Server { status: 400, .. })));
    assert!(matches!(whole("not-json").transcribe(&take, None).await, Err(AsrError::BadResponse(_))));

    // A port nobody listens on: every attempt fails before anything is sent.
    let taken = tokio::net::TcpSocket::new_v4().unwrap();
    taken.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let closed = taken.local_addr().unwrap();
    let away = AsrClient::new(AsrConfig::new(typed(&format!("http://{closed}")), "whisper-large-v3")).unwrap();
    assert!(matches!(away.transcribe(&take, None).await, Err(AsrError::Network(_))));

    let realtime = realtime_services().await;
    let tencent = json!({ "app_id": APP_ID, "secret_id": "test-id", "secret_key": "test-key" }).to_string();
    let flash = client(Vendor::Tencent, AsrConfig::new(typed(&http.uri()), "16k_zh").with_token(Some(tencent.clone()))).unwrap();
    assert!(flash.transcribe(&take, None, &[MARK.to_owned()]).await.is_err());
    assert!(stream(Vendor::Tencent, AsrConfig::new(typed(&realtime), "16k_zh").with_token(Some(tencent))).await.is_err());
    let volcengine = json!({ "set": "api_key", "api_key": "test-key" }).to_string();
    let config = AsrConfig::new(typed(&realtime), "volc.seedasr.sauc.duration").with_token(Some(volcengine)).with_timeout(Duration::from_secs(1));
    assert!(stream(Vendor::Volcengine, config).await.is_err(), "the service says nothing");
    let config = AsrConfig::new(typed(&realtime), "stepaudio-2.5-asr-stream").with_token(Some("test-key".into()));
    stream(Vendor::StepfunRealtime, config).await.unwrap();

    let log = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    for secret in [MARK, TYPED, APP_ID, "127.0.0.1", "test-key", "test-id"] {
        assert!(!log.contains(secret), "{secret:?} is in the log:\n{log}");
    }
    for line in [
        "transcribing",
        "transcribed",
        "could not connect; trying again",
        "kind=\"network\"",
        "Tencent Cloud flash recognition",
        "Tencent Cloud realtime session started",
        "豆包语音 connected",
        "StepFun refused the final commit",
        "code=\"input_audio_buffer_commit_empty\"",
        "model=whisper-large-v3",
    ] {
        assert!(log.contains(line), "no {line:?} in the log:\n{log}");
    }
}

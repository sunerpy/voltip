#![allow(clippy::unwrap_used, clippy::expect_used)]
//! A failed request leaves one line in the log with what tells the failures apart — its kind, the
//! HTTP status, the service's error code, how long to wait — and a client that could not be built
//! one line with the reason. What the service said, the address the user typed, the take and its
//! text are in none. Every line of the process is captured with these crates at their most
//! detailed level. Its own test binary: the subscriber is the process's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;
use voltip_cloud::{refiner, transcriber_for};
use voltip_core::dictation::{RefineHints, StreamEvent};
use voltip_core::{AsrProtocol, BuiltIn, EngineSettings, RemoteService, ResolvedEngines, UserSecrets};
use voltip_net::Network;
use wiremock::{Mock, MockServer, ResponseTemplate};

/// In every text of the user's and of a service's below.
const MARK: &str = "Zq7标记";
/// The path of the address the user typed.
const TYPED: &str = "Zq7typed";
/// A host with a name only the user's network knows.
const HOST: &str = "asr-box-zq7";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call.
    fn take(&self) -> String {
        String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap()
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

fn service(url: String) -> RemoteService {
    RemoteService { url, model: "some-model".into(), key: Some("sk-test".into()), ..RemoteService::default() }
}

/// `take` is one line about a failure (warnings only), with `facts` and none of what is private.
#[track_caller]
fn one_failure(take: &str, facts: &[&str]) {
    let warnings: Vec<&str> = take.lines().filter(|line| line.contains(" WARN ")).collect();
    for secret in [MARK, TYPED, HOST, "127.0.0.1", "sk-test"] {
        assert!(!take.contains(secret), "{secret:?} is in the log:\n{take}");
    }
    assert_eq!(warnings.len(), 1, "one line per failure:\n{take}");
    for fact in facts {
        assert!(warnings[0].contains(fact), "no {fact:?} in {}", warnings[0]);
    }
}

/// A realtime service that fails every task with its own error code.
async fn failing_realtime_service() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let Ok(mut socket) = tokio_tungstenite::accept_async(tcp).await else { continue };
            let _ = socket.next().await;
            let failed = json!({ "header": { "event": "task-failed", "error_code": "Model.AccessDenied", "error_message": MARK }, "payload": {} });
            let _ = socket.send(Message::text(failed.to_string())).await;
        }
    });
    origin
}

/// A realtime service that listens and says nothing, and the end of its first connection.
async fn silent_realtime_service() -> (String, tokio::sync::oneshot::Receiver<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (ended, end) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
        while let Some(Ok(_)) = socket.next().await {}
        let _ = ended.send(());
    });
    (origin, end)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_request_leaves_one_line_with_its_facts_and_no_words() {
    let log = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_cloud=trace,voltip_asr=trace,voltip_refine=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(log.clone()).with_ansi(false).try_init().unwrap();
    let network = Network::new();

    let server = MockServer::start().await;
    let typed = format!("{}/{TYPED}", server.uri());
    let recogniser = transcriber_for(AsrProtocol::OpenaiTranscriptions, &service(typed.clone()), &network);
    let mut engines = ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &BuiltIn::EMPTY);
    engines.refine = Some(service(typed));
    let polish = refiner(&engines, &network).unwrap();
    let hints = RefineHints { glossary: vec![MARK.to_owned()], ..RefineHints::default() };

    let sentence = json!({ "error": { "code": "InvalidParameter", "message": format!("cannot read {MARK}") } });
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(400).set_body_json(&sentence)).mount(&server).await;
    assert!(recogniser.transcribe(b"RIFF", None, &[MARK.to_owned()]).await.unwrap_err().to_string().contains(MARK), "the interface shows the reason");
    one_failure(&log.take(), &["recognition request failed", "kind=\"server\"", "status=400", "code=\"InvalidParameter\""]);
    assert!(polish.refine(MARK, &hints).await.unwrap_err().to_string().contains(MARK), "the interface shows the reason");
    one_failure(&log.take(), &["text request failed", "kind=\"server\"", "status=400", "code=\"InvalidParameter\""]);

    server.reset().await;
    let busy = ResponseTemplate::new(429).insert_header("retry-after", "7").set_body_string(MARK);
    Mock::given(wiremock::matchers::any()).respond_with(busy).mount(&server).await;
    recogniser.transcribe(b"RIFF", None, &[]).await.unwrap_err();
    one_failure(&log.take(), &["kind=\"rate_limited\"", "status=429", "retry_after_ms=7000"]);
    polish.edit(MARK, MARK, &hints).await.unwrap_err();
    one_failure(&log.take(), &["kind=\"rate_limited\"", "status=429", "retry_after_ms=7000"]);

    server.reset().await;
    Mock::given(wiremock::matchers::any()).respond_with(ResponseTemplate::new(200).set_body_string(MARK)).mount(&server).await;
    recogniser.transcribe(b"RIFF", None, &[]).await.unwrap_err();
    one_failure(&log.take(), &["kind=\"bad_response\"", "not JSON at line 1 column 1"]);

    // An address no client can use is said once, when the client is built.
    let nowhere = format!("ftp://{HOST}/{TYPED}");
    for protocol in [AsrProtocol::OpenaiTranscriptions, AsrProtocol::DashscopeChat, AsrProtocol::MistralTranscriptions] {
        let recogniser = transcriber_for(protocol, &service(nowhere.clone()), &network);
        one_failure(&log.take(), &["ASR client not built", "base_url: ", &format!("{protocol:?}")]);
        let shown = recogniser.transcribe(b"RIFF", None, &[]).await.unwrap_err().to_string();
        assert!(shown.contains("识别服务配置无效") && shown.contains(&nowhere), "the interface names the address: {shown}");
        assert_eq!(log.take(), "", "nothing was asked");
    }
    engines.refine = Some(service(nowhere.clone()));
    let polish = refiner(&engines, &network).unwrap();
    one_failure(&log.take(), &["refine client not built", "base_url: scheme must be http or https"]);
    let shown = polish.refine(MARK, &hints).await.unwrap_err().to_string();
    assert!(shown.contains("润色服务配置无效") && shown.contains(&nowhere), "the interface names the address: {shown}");

    // A take cancelled while it is spoken ends its session: that is no failure.
    let (origin, ended) = silent_realtime_service().await;
    let baidu = RemoteService { model: "15372".into(), key: Some(json!({ "app_id": "1", "api_key": "sk-test" }).to_string()), ..service(origin) };
    let live = transcriber_for(AsrProtocol::BaiduRealtime, &baidu, &network).streaming(&[]).unwrap();
    log.take();
    let mut session = live.open(None).unwrap();
    session.feed(&[0.25; 1600]);
    drop(session);
    tokio::time::timeout(Duration::from_secs(20), ended).await.expect("the connection closes").unwrap();

    // A realtime session that fails while the take is spoken.
    let origin = failing_realtime_service().await;
    let realtime = RemoteService { model: "qwen-audio-3.1-asr-flash-streaming".into(), ..service(format!("{origin}/compatible-mode/v1")) };
    let live = transcriber_for(AsrProtocol::DashscopeDuplex, &realtime, &network).streaming(&[]).unwrap();
    let mut session = live.open(None).unwrap();
    session.feed(&[0.25; 1600]);
    let said = tokio::task::spawn_blocking(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while std::time::Instant::now() < deadline {
            match session.poll() {
                StreamEvent::Error(_) => break,
                _ => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        session.finish().map(drop)
    });
    assert!(said.await.unwrap().unwrap_err().to_string().contains(MARK), "the interface shows the reason");
    one_failure(&log.take(), &["recognition request failed", "kind=\"service\"", "code=\"Model.AccessDenied\""]);
}

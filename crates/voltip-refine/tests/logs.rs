#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The client's log names the model, the interface, the sizes, the times and how a request ended —
//! never the text, the instruction, the question, the answer, the user's own words in the prompt,
//! the path of the address the user typed or a service's own words. Every line of the process is
//! captured with this crate at its most detailed level, over requests that work, that the service
//! refuses and that do not connect. Its own test binary: the subscriber is the process's.

use std::sync::{Arc, Mutex};

use serde_json::json;
use voltip_refine::{Preset, PromptHints, RefineApi, RefineClient, RefineConfig, RefineError};
use wiremock::matchers::{body_string_contains, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// In every text of the user's and of a service's below.
const MARK: &str = "Zq7标记";
/// The path of the address the user typed.
const TYPED: &str = "Zq7typed";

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

#[tokio::test]
async fn the_logs_hold_nothing_that_was_said_typed_or_answered() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_refine=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();

    let server = MockServer::start().await;
    let refusal = json!({ "error": { "code": "model_not_found", "message": format!("cannot answer {MARK}") } });
    Mock::given(body_string_contains("refuse-me")).respond_with(ResponseTemplate::new(400).set_body_json(refusal)).mount(&server).await;
    let answered = json!({ "status": "completed", "output": [{ "type": "message", "content": [{ "type": "output_text", "text": MARK }] }] });
    Mock::given(path_regex("/responses$")).respond_with(ResponseTemplate::new(200).set_body_json(answered)).mount(&server).await;
    let answered = json!({ "choices": [{ "message": { "content": format!("润色了{MARK}") }, "finish_reason": "stop" }] });
    Mock::given(path_regex("/chat/completions$")).respond_with(ResponseTemplate::new(200).set_body_json(answered)).mount(&server).await;

    let client = |origin: &str, model: &str, api: RefineApi| {
        let config = RefineConfig { api, ..RefineConfig::new(format!("{origin}/{TYPED}"), model) };
        RefineClient::new(config).unwrap()
    };
    let glossary = [MARK.to_owned()];
    let hints = PromptHints { preset: Preset::Custom(MARK), glossary: &glossary, ..PromptHints::default() };
    let chat = client(&server.uri(), "gpt-oss-120b", RefineApi::ChatCompletions);
    assert!(chat.refine_with(&format!("说了{MARK}"), &hints).await.unwrap().text.contains(MARK));
    assert!(chat.edit(&format!("选中{MARK}"), &format!("改成{MARK}"), &hints).await.unwrap().text.contains(MARK));
    assert!(chat.ask(&format!("问{MARK}"), Some(MARK), &hints).await.unwrap().text.contains(MARK));
    let responses = client(&server.uri(), "gpt-oss-120b", RefineApi::Responses);
    assert!(responses.refine_with(&format!("说了{MARK}"), &hints).await.unwrap().text.contains(MARK));
    let refused = client(&server.uri(), "refuse-me", RefineApi::ChatCompletions).refine_with(MARK, &hints).await;
    assert!(matches!(refused, Err(RefineError::Server { status: 400, .. })), "{refused:?}");

    // A port that is taken and not listened on: every attempt fails before anything is sent.
    let taken = tokio::net::TcpSocket::new_v4().unwrap();
    taken.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let closed = taken.local_addr().unwrap();
    let away = client(&format!("http://{closed}"), "gpt-oss-120b", RefineApi::ChatCompletions).refine_with(MARK, &hints).await;
    assert!(matches!(away, Err(RefineError::Network(_))), "{away:?}");

    let log = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    for secret in [MARK, TYPED, "127.0.0.1"] {
        assert!(!log.contains(secret), "{secret:?} is in the log:\n{log}");
    }
    for line in [
        "refining",
        "refined",
        "editing",
        "edited",
        "asking",
        "asked",
        "could not connect; trying again",
        "kind=\"network\"",
        "/chat/completions",
        "/responses",
        "model=gpt-oss-120b",
        "preset=\"custom\"",
    ] {
        assert!(log.contains(line), "no {line:?} in the log:\n{log}");
    }
}

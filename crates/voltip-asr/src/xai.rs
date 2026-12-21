//! xAI's speech to text (docs/dictation.md §3.17): `POST {base}/stt`, multipart with the model,
//! the take's language, the glossary as `keyterm` and the WAV as the last field, as xAI requires
//! (docs.x.ai, speech to text, read 2026-11-30). A request takes a file up to 500 MB, so a take goes
//! whole. With the language known, `format=true` writes spoken numbers and currency as figures.

use std::time::{Duration, Instant};

use async_trait::async_trait;
use reqwest::multipart::{Form, Part};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use tokio::sync::mpsc;
use url::Url;

use crate::client::{Transcript, client_builder, http_error, map_reqwest, retry_after_ms, send, truncate_chars};
use crate::config::{AsrConfig, MAX_ERROR_BODY_CHARS};
use crate::error::AsrError;
use crate::vendor::{RealtimeEvents, RealtimeInput, VendorAsr, endpoint};

/// Most key terms a request carries (the API's limit).
pub const MAX_KEYTERMS: usize = 100;
/// Longest key term the API takes, in characters; a longer entry is left out.
pub const MAX_KEYTERM_CHARS: usize = 50;

/// The xAI speech-to-text client.
pub(crate) struct XaiAsr {
    config: AsrConfig,
    key: String,
    stt: Url,
    models: Url,
    http: Client,
}

impl XaiAsr {
    /// The client of `config`: the stored base (`https://api.x.ai/v1`), the model, the API key.
    pub(crate) fn new(config: AsrConfig) -> Result<Self, AsrError> {
        let key = config
            .token
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .ok_or_else(|| AsrError::InvalidConfig("the credential is missing".into()))?
            .to_owned();
        let stt = endpoint(&config.base_url, false, "/stt")?;
        let models = endpoint(&config.base_url, false, "/models")?;
        let http = config
            .network
            .apply(client_builder())
            .timeout(config.timeout)
            .user_agent(concat!("voltip-asr/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AsrError::InvalidConfig(format!("http client: {e}")))?;
        Ok(Self { config, key, stt, models, http })
    }
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    text: String,
}

#[async_trait]
impl VendorAsr for XaiAsr {
    fn model(&self) -> &str {
        self.config.model.trim()
    }

    fn sends_glossary(&self, glossary: &[String]) -> bool {
        !keyterms(glossary).is_empty()
    }

    async fn transcribe(&self, wav: &[u8], language: Option<&str>, glossary: &[String]) -> Result<Transcript, AsrError> {
        let started = Instant::now();
        let language = language.map(str::trim).filter(|l| !l.is_empty());
        let terms = keyterms(glossary);
        let request = || {
            let file = Part::bytes(wav.to_vec()).file_name("audio.wav").mime_str("audio/wav").map_err(|e| AsrError::InvalidConfig(e.to_string()))?;
            let mut form = Form::new().text("model", self.model().to_owned());
            if let Some(language) = language {
                // Numbers and currency as figures; xAI takes `format` only with a language.
                form = form.text("language", language.to_owned()).text("format", "true");
            }
            // A repeated field: one part per term.
            for term in &terms {
                form = form.text("keyterm", term.clone());
            }
            // The file last: xAI may ignore the fields after it.
            Ok(self.http.post(self.stt.as_str()).bearer_auth(&self.key).multipart(form.part("file", file)))
        };
        let response = send(request).await?;
        let status = response.status();
        let retry = retry_after_ms(response.headers());
        let body = response.text().await.map_err(map_reqwest)?;
        if !status.is_success() {
            return Err(xai_error(status, retry, &body));
        }
        let parsed: Answer = serde_json::from_str(&body).map_err(|e| AsrError::BadResponse(format!("{e}: {}", truncate_chars(&body, MAX_ERROR_BODY_CHARS))))?;
        let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok(Transcript { text: parsed.text.trim().to_owned(), latency_ms, model: self.model().to_owned() })
    }

    /// The key against the model list, as for xAI's other models.
    async fn probe(&self) -> Result<(), AsrError> {
        let response = send(|| Ok(self.http.get(self.models.as_str()).bearer_auth(&self.key).timeout(Duration::from_secs(10)))).await?;
        let status = response.status();
        if status.is_success() {
            return Ok(());
        }
        let retry = retry_after_ms(response.headers());
        Err(xai_error(status, retry, &response.text().await.unwrap_or_default()))
    }

    fn streams(&self) -> bool {
        false
    }

    async fn realtime(
        &self,
        _language: Option<&str>,
        _glossary: &[String],
        _input: mpsc::UnboundedReceiver<RealtimeInput>,
        _events: RealtimeEvents,
    ) -> Result<(), AsrError> {
        Err(AsrError::InvalidConfig("xAI's speech to text does not recognise while the take is spoken here".into()))
    }
}

/// The glossary as `keyterm`s: trimmed, no blanks, none over [`MAX_KEYTERM_CHARS`] characters, the
/// first [`MAX_KEYTERMS`].
fn keyterms(glossary: &[String]) -> Vec<String> {
    glossary.iter().map(|t| t.trim()).filter(|t| !t.is_empty() && t.chars().count() <= MAX_KEYTERM_CHARS).take(MAX_KEYTERMS).map(str::to_owned).collect()
}

/// A refusal of xAI's API: a wrong key is answered with 400 "Incorrect API key provided" (read
/// 2026-11-30 on `GET /v1/models` and `POST /v1/stt`), not 401; the rest sorts by status.
fn xai_error(status: StatusCode, retry_after_ms: Option<u64>, body: &str) -> AsrError {
    let message = voltip_reply::summary(body);
    if status == StatusCode::BAD_REQUEST && message.to_ascii_lowercase().contains("incorrect api key") {
        return AsrError::Unauthorized { message };
    }
    http_error(status, retry_after_ms, body)
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    fn client(server: &MockServer) -> XaiAsr {
        let config = AsrConfig::new(format!("{}/v1", server.uri()), "grok-voice-transcribe-2.0").with_token(Some("xai-test".into()));
        XaiAsr::new(config).unwrap()
    }

    /// `seconds` of speech-like noise, as a 16 kHz WAV.
    fn take(seconds: usize) -> Vec<u8> {
        let pcm: Vec<u8> = (0..seconds * 16_000).flat_map(|i| (((i * 7919 % 2000) as i16) - 1000).to_le_bytes()).collect();
        crate::split::wav(&pcm, 16_000)
    }

    /// The parts of a multipart body, by name, in order (the values of text parts).
    fn parts(body: &[u8]) -> Vec<(String, String)> {
        let text = String::from_utf8_lossy(body);
        text.split("Content-Disposition: form-data; name=\"")
            .skip(1)
            .map(|part| {
                let name = part.split('"').next().unwrap_or_default().to_owned();
                let value = part.split("\r\n\r\n").nth(1).unwrap_or_default().split("\r\n--").next().unwrap_or_default().to_owned();
                (name, value)
            })
            .collect()
    }

    /// docs/dictation.md §3.17: one request with the model, the language and `format`, the glossary
    /// as `keyterm`s, and the file as the last field.
    #[tokio::test]
    async fn a_take_is_one_request_with_its_key_terms_and_the_file_last() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/stt"))
            .and(header("authorization", "Bearer xai-test"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": " 你好，Voltip。 ", "language": "zh", "duration": 5.0, "words": [] })))
            .mount(&server)
            .await;
        let c = client(&server);
        let long = "x".repeat(MAX_KEYTERM_CHARS + 1);
        let terms = vec![" Voltip ".to_owned(), String::new(), long.clone(), "术语".to_owned()];
        assert!(c.sends_glossary(&terms) && !c.sends_glossary(&["  ".into(), long]));
        let t = c.transcribe(&take(5), Some("zh"), &terms).await.unwrap();
        assert_eq!((t.text.as_str(), t.model.as_str()), ("你好，Voltip。", "grok-voice-transcribe-2.0"));
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        let parts = parts(&requests[0].body);
        let names: Vec<&str> = parts.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["model", "language", "format", "keyterm", "keyterm", "file"]);
        assert_eq!(parts[1].1, "zh");
        assert_eq!(parts[2].1, "true");
        let terms: Vec<&str> = parts.iter().filter(|(n, _)| n == "keyterm").map(|(_, v)| v.as_str()).collect();
        assert_eq!(terms, ["Voltip", "术语"], "blank and over-long terms are left out");
        assert_eq!(keyterms(&(0..150).map(|i| format!("t{i}")).collect::<Vec<_>>()).len(), MAX_KEYTERMS);
    }

    /// Without a language the request sends neither it nor `format` (xAI refuses `format` alone).
    #[tokio::test]
    async fn without_a_language_no_format_is_asked() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/v1/stt")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": "hi" }))).mount(&server).await;
        let t = client(&server).transcribe(&take(1), None, &[]).await.unwrap();
        assert_eq!(t.text, "hi");
        let requests = server.received_requests().await.unwrap();
        let names: Vec<String> = parts(&requests[0].body).into_iter().map(|(n, _)| n).collect();
        assert_eq!(names, ["model", "file"]);
    }

    /// A wrong key is xAI's 400 "Incorrect API key provided": a refused key, as 401 and 403 are.
    #[tokio::test]
    async fn refusals_keep_their_kind() {
        let wrong_key = json!({ "code": "Client specified an invalid argument", "error": "Incorrect API key provided. You can obtain an API key from https://console.x.ai." });
        let cases = [
            (400, wrong_key.clone(), "unauthorized"),
            (401, json!({ "code": "unauthenticated:no-credentials", "error": "No credentials presented." }), "unauthorized"),
            (429, json!({ "error": "Too many requests" }), "rate"),
            (400, json!({ "error": "unsupported audio format" }), "server"),
            (503, json!({ "error": "Service unavailable" }), "server503"),
        ];
        for (status, body, kind) in cases {
            let server = MockServer::start().await;
            Mock::given(method("POST")).respond_with(ResponseTemplate::new(status).set_body_json(body)).mount(&server).await;
            let err = client(&server).transcribe(&take(1), None, &[]).await.unwrap_err();
            let ok = match kind {
                "unauthorized" => matches!(err, AsrError::Unauthorized { .. }),
                "rate" => matches!(err, AsrError::RateLimited { .. }),
                "server503" => matches!(err, AsrError::Server { status: 503, .. }) && err.is_retryable(),
                _ => matches!(err, AsrError::Server { status: 400, .. }),
            };
            assert!(ok, "{kind}: {err:?}");
        }
        assert!(
            matches!(XaiAsr::new(AsrConfig::new("https://api.x.ai/v1", "grok-voice-transcribe-2.0")), Err(AsrError::InvalidConfig(m)) if m.starts_with("the credential"))
        );
    }

    #[tokio::test]
    async fn the_probe_asks_for_the_model_list() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .and(header("authorization", "Bearer xai-test"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "data": [] })))
            .mount(&server)
            .await;
        assert_eq!(client(&server).probe().await, Ok(()));
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(400).set_body_json(json!({ "code": "invalid-argument", "error": "Incorrect API key provided." })))
            .mount(&server)
            .await;
        assert!(matches!(client(&server).probe().await, Err(AsrError::Unauthorized { .. })));
    }
}

//! Mistral's Voxtral transcription (docs/dictation.md §3.18): `POST {base}/audio/transcriptions`,
//! multipart with the model, the take's language when it has a two-letter code (any other value
//! is refused with 422; without one the model detects the language), the glossary as
//! `context_bias` (one field per entry) and the WAV (docs.mistral.ai, file transcription, context
//! bias and languages, read 2026-11-30).
//! The audio and the context share the model's context window, and the API refuses a request over
//! it rather than shorten it. Mistral's figures disagree (the limits page says 65,536 tokens, the
//! model cards 32K); its own example bills 750 audio tokens for 34 s, about 22 a second, so 32K
//! tokens hold about 24 minutes. A take over 20 minutes goes in pieces of at most 20 minutes, cut
//! in its pauses, which leaves room for the glossary under either figure.

use std::time::{Duration, Instant};

use async_trait::async_trait;
use reqwest::multipart::{Form, Part};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use tokio::sync::mpsc;
use url::Url;

use crate::client::{Transcript, client_builder, http_error, map_reqwest, retry_after_ms, send, truncate_chars};
use crate::config::{AsrConfig, MAX_ERROR_BODY_CHARS};
use crate::dashscope::join_sentences;
use crate::error::AsrError;
use crate::split::pieces;
use crate::vendor::{RealtimeEvents, RealtimeInput, VendorAsr, endpoint};

/// The longest piece one request carries: 20 minutes, about 26,400 audio tokens.
pub const MAX_PIECE_MS: u64 = 20 * 60_000;

/// The Mistral transcription client.
pub(crate) struct MistralAsr {
    config: AsrConfig,
    key: String,
    transcriptions: Url,
    models: Url,
    http: Client,
}

impl MistralAsr {
    /// The client of `config`: the stored base (`https://api.mistral.ai/v1`), the model, the API key.
    pub(crate) fn new(config: AsrConfig) -> Result<Self, AsrError> {
        let key = config
            .token
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .ok_or_else(|| AsrError::InvalidConfig("the credential is missing".into()))?
            .to_owned();
        let transcriptions = endpoint(&config.base_url, false, "/audio/transcriptions")?;
        let models = endpoint(&config.base_url, false, "/models")?;
        let http = config
            .network
            .apply(client_builder())
            .timeout(config.timeout)
            .user_agent(concat!("voltip-asr/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| AsrError::InvalidConfig(format!("http client: {e}")))?;
        Ok(Self { config, key, transcriptions, models, http })
    }

    /// One request: a piece as its WAV, the language when known, the glossary.
    async fn piece(&self, wav: Vec<u8>, language: Option<&str>, terms: &[String]) -> Result<String, AsrError> {
        let request = || {
            let file = Part::bytes(wav.clone()).file_name("audio.wav").mime_str("audio/wav").map_err(|e| AsrError::InvalidConfig(e.to_string()))?;
            let mut form = Form::new().text("model", self.model().to_owned());
            if let Some(language) = language {
                form = form.text("language", language.to_owned());
            }
            // A repeated field: one part per entry, as the API documents it.
            for term in terms {
                form = form.text("context_bias", term.clone());
            }
            Ok(self.http.post(self.transcriptions.as_str()).bearer_auth(&self.key).multipart(form.part("file", file)))
        };
        let response = send(request).await?;
        let status = response.status();
        let retry = retry_after_ms(response.headers());
        let body = response.text().await.map_err(map_reqwest)?;
        if !status.is_success() {
            return Err(mistral_error(status, retry, &body));
        }
        let parsed: Answer = serde_json::from_str(&body).map_err(|e| AsrError::BadResponse(format!("{e}: {}", truncate_chars(&body, MAX_ERROR_BODY_CHARS))))?;
        Ok(parsed.text.trim().to_owned())
    }

    /// The take in pieces of at most `max_ms`, one request each, the texts joined in order.
    async fn pieces_of(&self, wav: &[u8], language: Option<&str>, glossary: &[String], max_ms: u64) -> Result<Transcript, AsrError> {
        let started = Instant::now();
        let language = two_letter(language);
        let terms = context_bias(glossary);
        let mut texts = Vec::new();
        for piece in pieces(wav, max_ms) {
            texts.push(self.piece(piece, language, &terms).await?);
        }
        let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok(Transcript { text: join_sentences(&texts), latency_ms, model: self.model().to_owned() })
    }
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    text: String,
}

#[async_trait]
impl VendorAsr for MistralAsr {
    fn model(&self) -> &str {
        self.config.model.trim()
    }

    fn sends_glossary(&self, glossary: &[String]) -> bool {
        !context_bias(glossary).is_empty()
    }

    async fn transcribe(&self, wav: &[u8], language: Option<&str>, glossary: &[String]) -> Result<Transcript, AsrError> {
        self.pieces_of(wav, language, glossary, MAX_PIECE_MS).await
    }

    /// The key against the model list, as for Mistral's other models.
    async fn probe(&self) -> Result<(), AsrError> {
        let response = send(|| Ok(self.http.get(self.models.as_str()).bearer_auth(&self.key).timeout(Duration::from_secs(10)))).await?;
        let status = response.status();
        if status.is_success() {
            return Ok(());
        }
        let retry = retry_after_ms(response.headers());
        Err(mistral_error(status, retry, &response.text().await.unwrap_or_default()))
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
        Err(AsrError::InvalidConfig("Mistral's file transcription does not recognise while the take is spoken".into()))
    }
}

/// The language as Mistral takes it, a two-letter ISO 639-1 code (`zh`, `en`, `ja`, `ko`); Cantonese
/// (`yue`) has none and is not among its languages, so the model detects the language then.
fn two_letter(language: Option<&str>) -> Option<&str> {
    language.map(str::trim).filter(|l| l.len() == 2 && l.bytes().all(|b| b.is_ascii_lowercase()))
}

/// A refusal of Mistral's API: 402 once the included usage is spent and the credits are at zero
/// (docs.mistral.ai billing, read 2026-11-30) is a used-up quota, so a fallback model can take over
/// (docs/dictation.md §3.5); the rest sorts by status.
fn mistral_error(status: StatusCode, retry_after_ms: Option<u64>, body: &str) -> AsrError {
    if status == StatusCode::PAYMENT_REQUIRED {
        let (code, message) = crate::error::error_fields(body);
        return AsrError::QuotaExhausted { code: if code.is_empty() { "402".into() } else { code }, message: voltip_reply::clean(&message), retry_at_ms: None };
    }
    http_error(status, retry_after_ms, body)
}

/// The glossary as `context_bias` entries: trimmed, no blanks. The glossary is already bounded
/// (`voltip_core::vocabulary::MAX_GLOSSARY_CHARS`), well within the context it shares with the audio.
fn context_bias(glossary: &[String]) -> Vec<String> {
    glossary.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).map(str::to_owned).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    fn client(server: &MockServer) -> MistralAsr {
        let config = AsrConfig::new(format!("{}/v1", server.uri()), "voxtral-mini-transcribe-latest").with_token(Some("mistral-test".into()));
        MistralAsr::new(config).unwrap()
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

    /// docs/dictation.md §3.18: one request with the model, the language, each glossary entry as a
    /// `context_bias` field, and the file; the answer's `text` is the take's.
    #[tokio::test]
    async fn a_take_is_one_request_with_its_context_bias() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/audio/transcriptions"))
            .and(header("authorization", "Bearer mistral-test"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "model": "voxtral-mini-transcribe-latest",
                "text": " 你好，Voltip。 ",
                "language": null,
                "segments": [],
                "usage": { "prompt_audio_seconds": 5, "prompt_tokens": 70, "completion_tokens": 8, "total_tokens": 78 }
            })))
            .mount(&server)
            .await;
        let c = client(&server);
        let terms = vec![" Voltip ".to_owned(), String::new(), "Alder Creek Design".to_owned()];
        assert!(c.sends_glossary(&terms) && !c.sends_glossary(&["  ".into()]));
        let t = c.transcribe(&take(5), Some("zh"), &terms).await.unwrap();
        assert_eq!((t.text.as_str(), t.model.as_str()), ("你好，Voltip。", "voxtral-mini-transcribe-latest"));
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        let parts = parts(&requests[0].body);
        let names: Vec<&str> = parts.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["model", "language", "context_bias", "context_bias", "file"]);
        assert_eq!(parts[0].1, "voxtral-mini-transcribe-latest");
        assert_eq!(parts[1].1, "zh");
        let terms: Vec<&str> = parts.iter().filter(|(n, _)| n == "context_bias").map(|(_, v)| v.as_str()).collect();
        assert_eq!(terms, ["Voltip", "Alder Creek Design"], "trimmed, blanks left out, a name of several words as one entry");
    }

    /// Without a two-letter language (none, or Cantonese's `yue`, which Mistral would refuse with
    /// 422) or a glossary, the request names the model and carries the file only: the model
    /// detects the language.
    #[tokio::test]
    async fn without_a_two_letter_language_the_model_detects_it() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/audio/transcriptions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": "hi" })))
            .mount(&server)
            .await;
        for language in [None, Some("  "), Some("yue")] {
            let t = client(&server).transcribe(&take(1), language, &[]).await.unwrap();
            assert_eq!(t.text, "hi");
        }
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 3);
        for request in &requests {
            let names: Vec<String> = parts(&request.body).into_iter().map(|(n, _)| n).collect();
            assert_eq!(names, ["model", "file"]);
        }
    }

    /// docs/dictation.md §3.18: a take over the piece length (20 minutes, [`MAX_PIECE_MS`]; 3 s
    /// here) goes in pieces, each a request with the glossary, and the texts are joined in order.
    #[tokio::test]
    async fn a_take_over_the_piece_length_goes_in_pieces() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/audio/transcriptions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": "一段。" })))
            .mount(&server)
            .await;
        let t = client(&server).pieces_of(&take(5), Some("zh"), &["Voltip".into()], 3_000).await.unwrap();
        let requests = server.received_requests().await.unwrap();
        // Where the cuts fall depends on the take's pauses (`split::quiet_cuts`); none is longer.
        assert!(requests.len() >= 2, "{} requests", requests.len());
        assert_eq!(t.text, "一段。".repeat(requests.len()));
        for request in &requests {
            let parts = parts(&request.body);
            assert!(parts.iter().any(|(n, v)| n == "context_bias" && v == "Voltip"), "every piece carries the glossary");
            // 3 s of 16 kHz 16-bit audio, the WAV header and the other fields.
            assert!(request.body.len() <= 3_000 * 32 + 4096, "a piece is at most the piece length");
        }
    }

    /// Refusals keep their kind: a wrong key, a used-up balance (402 once the included usage is
    /// spent and the credits are at zero: a quota, so a fallback model can take over, §3.5), the
    /// rate limit, a request over the context window (`invalid_request_prompt_too_long`, not
    /// retried), a server error (retried).
    #[tokio::test]
    async fn refusals_keep_their_kind() {
        let too_long = json!({ "object": "error", "message": "Prompt contains 70000 tokens, too large for model with 65536 maximum context length", "type": "invalid_request_prompt_too_long", "param": null, "code": "3051" });
        let cases = [
            (401, json!({ "detail": "Unauthorized" }), "unauthorized"),
            (402, json!({ "object": "error", "message": "Insufficient credits", "type": "payment_required", "code": "3505" }), "quota"),
            (402, json!({ "message": "Payment required" }), "quota402"),
            (429, json!({ "message": "Requests rate limit exceeded" }), "rate"),
            (400, too_long, "server400"),
            (503, json!({ "message": "Service unavailable" }), "server503"),
        ];
        for (status, body, kind) in cases {
            let server = MockServer::start().await;
            Mock::given(method("POST")).respond_with(ResponseTemplate::new(status).set_body_json(body)).mount(&server).await;
            let err = client(&server).transcribe(&take(1), None, &[]).await.unwrap_err();
            let ok = match kind {
                "unauthorized" => matches!(err, AsrError::Unauthorized { .. }),
                "quota" => matches!(&err, AsrError::QuotaExhausted { code, .. } if code == "3505"),
                "quota402" => matches!(&err, AsrError::QuotaExhausted { code, .. } if code == "402"),
                "rate" => matches!(err, AsrError::RateLimited { .. }),
                "server400" => matches!(err, AsrError::Server { status: 400, .. }) && !err.is_retryable(),
                _ => matches!(err, AsrError::Server { status: 503, .. }) && err.is_retryable(),
            };
            assert!(ok, "{kind}: {err:?}");
        }
        assert!(
            matches!(MistralAsr::new(AsrConfig::new("https://api.mistral.ai/v1", "voxtral-mini-transcribe-latest")), Err(AsrError::InvalidConfig(m)) if m.starts_with("the credential"))
        );
    }

    #[tokio::test]
    async fn the_probe_asks_for_the_model_list() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .and(header("authorization", "Bearer mistral-test"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "object": "list", "data": [] })))
            .mount(&server)
            .await;
        assert_eq!(client(&server).probe().await, Ok(()));
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(401).set_body_json(json!({ "detail": "Unauthorized" }))).mount(&server).await;
        assert!(matches!(client(&server).probe().await, Err(AsrError::Unauthorized { .. })));
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(402).set_body_json(json!({ "message": "Payment required" }))).mount(&server).await;
        assert!(matches!(client(&server).probe().await, Err(AsrError::QuotaExhausted { .. })), "the probe says the balance ran out too");
    }
}

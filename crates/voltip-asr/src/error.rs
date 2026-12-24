//! What can go wrong talking to the ASR service.

use crate::{MAX_ERROR_BODY_CHARS, client::truncate_chars};
use voltip_reply::reason::{Reason, json_cause, short_code};

/// ASR failures, sorted by what the caller can do about them.
///
/// The interface shows the opening of each message in its own language and the service's words
/// after it (`serviceReasonText` in packages/shared/src/labels.ts, docs/dictation.md §3.12): a
/// changed `#[error]` text changes that table too.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum AsrError {
    /// The configuration cannot produce a request (bad URL, empty model, zero timeout).
    #[error("invalid ASR configuration: {0}")]
    InvalidConfig(Reason),
    /// The service answered 401 or 403: the token is missing, wrong or expired.
    #[error("ASR rejected the credentials{}", said(.message))]
    Unauthorized {
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// The service answered 429.
    #[error("ASR rate limited{}{}", retry_suffix(.retry_after_ms), said(.message))]
    RateLimited {
        /// `Retry-After` in milliseconds when the service sent one as a delay in seconds.
        retry_after_ms: Option<u64>,
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// Any other non-2xx answer.
    #[error("ASR server error {status}{}", said(.body))]
    Server {
        /// HTTP status code.
        status: u16,
        /// What the service said ([`voltip_reply::summary`]): its error's message and code, a
        /// page's title or the text, cut to [`crate::MAX_ERROR_BODY_CHARS`] characters.
        body: Reason,
    },
    /// DNS, TCP, TLS or a connection dropped mid-request.
    #[error("ASR network error: {0}")]
    Network(Reason),
    /// The request did not complete within the configured timeout.
    #[error("ASR request timed out")]
    Timeout,
    /// A 2xx answer whose body is not the expected JSON.
    #[error("ASR returned an unexpected response: {0}")]
    BadResponse(Reason),
    /// The service refused the request with its own error code (Model Studio's `InvalidParameter`,
    /// `Model.AccessDenied`, a realtime task's `task-failed`).
    #[error("ASR service error {code}: {message}")]
    Service {
        /// The service's error code.
        code: String,
        /// Its message, cut to [`crate::MAX_ERROR_BODY_CHARS`] characters.
        message: Reason,
    },
    /// The service says the model's quota is used up ([`is_quota_exhausted`]): Model Studio's
    /// 免费额度用完即停 (`AllocationQuota.FreeTierOnly`) or OpenAI's `insufficient_quota`. The
    /// one error a fallback model list moves on for (docs/dictation.md §3.5).
    #[error("ASR quota used up ({code}): {message}")]
    QuotaExhausted {
        /// The service's error code.
        code: String,
        /// Its message, cut to [`crate::MAX_ERROR_BODY_CHARS`] characters.
        message: Reason,
        /// When the quota is back (milliseconds since the epoch), when the service said: the
        /// built-in service's report ([`crate::QUOTA_HEADER`], docs/dictation.md §27).
        retry_at_ms: Option<u64>,
    },
    /// The recording is not audio the protocol can send (not a 16-bit PCM WAV).
    #[error("ASR audio: {0}")]
    Audio(Reason),
}

impl AsrError {
    /// Whether the same request may succeed if sent again: rate limits, 5xx, network and
    /// timeout. Configuration, credential and malformed-response errors are not retryable.
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::RateLimited { .. } | Self::Network(_) | Self::Timeout => true,
            Self::Server { status, .. } => *status >= 500,
            Self::InvalidConfig(_) | Self::Unauthorized { .. } | Self::BadResponse(_) | Self::Service { .. } | Self::QuotaExhausted { .. } | Self::Audio(_) => {
                false
            }
        }
    }

    /// The kind of failure, one word for a log line.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::InvalidConfig(_) => "invalid_config",
            Self::Unauthorized { .. } => "unauthorized",
            Self::RateLimited { .. } => "rate_limited",
            Self::Server { .. } => "server",
            Self::Network(_) => "network",
            Self::Timeout => "timeout",
            Self::BadResponse(_) => "bad_response",
            Self::Service { .. } => "service",
            Self::QuotaExhausted { .. } => "quota_exhausted",
            Self::Audio(_) => "audio",
        }
    }

    /// The HTTP status of the answer, when there was one.
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Server { status, .. } => Some(*status),
            other => other.reason()?.status(),
        }
    }

    /// The service's own error code, when it sent a short one (letters, digits, dots, dashes and
    /// underscores): what a log line may repeat of the service's answer.
    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Service { code, .. } | Self::QuotaExhausted { code, .. } => short_code(code),
            other => other.reason()?.code(),
        }
    }

    /// The cause in this client's own words, for a log line: it quotes neither the service nor the
    /// address, the take or the credential. `None` where only the service said why.
    pub fn cause(&self) -> Option<&str> {
        self.reason()?.cause()
    }

    /// How long the service asked to wait, in milliseconds.
    pub fn retry_after_ms(&self) -> Option<u64> {
        match self {
            Self::RateLimited { retry_after_ms, .. } => *retry_after_ms,
            _ => None,
        }
    }

    fn reason(&self) -> Option<&Reason> {
        match self {
            Self::InvalidConfig(reason) | Self::Network(reason) | Self::BadResponse(reason) | Self::Audio(reason) => Some(reason),
            Self::Unauthorized { message }
            | Self::RateLimited { message, .. }
            | Self::Service { message, .. }
            | Self::QuotaExhausted { message, .. }
            | Self::Server { body: message, .. } => Some(message),
            Self::Timeout => None,
        }
    }

    /// The same failure, of an answer with the HTTP `status`.
    pub(crate) fn answered(mut self, status: reqwest::StatusCode) -> Self {
        match &mut self {
            Self::InvalidConfig(reason) | Self::Network(reason) | Self::BadResponse(reason) | Self::Audio(reason) => reason.set_status(status.as_u16()),
            Self::Unauthorized { message }
            | Self::RateLimited { message, .. }
            | Self::Service { message, .. }
            | Self::QuotaExhausted { message, .. }
            | Self::Server { body: message, .. } => message.set_status(status.as_u16()),
            Self::Timeout => {}
        }
        self
    }

    /// `body` is not the JSON of `what` (empty for the only answer there is).
    pub(crate) fn not_json(what: &str, error: &serde_json::Error, body: &str) -> Self {
        let of = if what.is_empty() { String::new() } else { format!("{what}: ") };
        Self::BadResponse(Reason::new(format!("{of}{error}: {}", truncate_chars(body, MAX_ERROR_BODY_CHARS)), format!("{of}{}", json_cause(error))))
    }

    /// `body` has no `field`.
    pub(crate) fn without(field: &str, body: &str) -> Self {
        Self::BadResponse(Reason::new(format!("no {field}: {}", truncate_chars(body, MAX_ERROR_BODY_CHARS)), format!("no {field}")))
    }

    /// The address the user typed is not one a client can use: `why`.
    pub(crate) fn bad_base_url(raw: &str, why: &str) -> Self {
        Self::InvalidConfig(Reason::new(format!("base_url {raw:?}: {why}"), format!("base_url: {why}")))
    }
}

/// Whether a service's error `code` or `message` says the model's quota is used up
/// (docs/dictation.md §3.5): Model Studio's 免费额度用完即停 names it `AllocationQuota.FreeTierOnly`,
/// OpenAI and the services copying its errors `insufficient_quota`. Rate limits are not: Model
/// Studio's `Throttling…` and OpenAI's `rate_limit_exceeded` stay [`AsrError::RateLimited`].
pub fn is_quota_exhausted(code: &str, message: &str) -> bool {
    code.contains("FreeTierOnly") || message.contains("FreeTierOnly") || code == "insufficient_quota"
}

/// The `code` and `message` of an error body in every shape the providers send
/// ([`voltip_reply::error_fields`]); empty strings when the body has neither.
pub(crate) fn error_fields(body: &str) -> (String, String) {
    let fields = voltip_reply::error_fields(body);
    (fields.code, fields.message)
}

/// What the service said in an error body ([`voltip_reply::summary`]), with its error code.
pub(crate) fn summary(body: &str) -> Reason {
    Reason::said(voltip_reply::summary(body), &voltip_reply::error_fields(body).code)
}

/// [`AsrError::QuotaExhausted`] when the error body says so, whatever the HTTP status.
pub(crate) fn quota_error(body: &str) -> Option<AsrError> {
    let (code, message) = error_fields(body);
    is_quota_exhausted(&code, &message).then(|| AsrError::QuotaExhausted { code, message: voltip_reply::clean(&message).into(), retry_at_ms: None })
}

fn retry_suffix(retry_after_ms: &Option<u64>) -> String {
    retry_after_ms.map_or_else(String::new, |ms| format!(" (retry after {ms} ms)"))
}

/// `: <what the service said>`, or nothing when it said nothing.
fn said(message: &str) -> String {
    if message.is_empty() { String::new() } else { format!(": {message}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_plain() {
        assert_eq!(AsrError::InvalidConfig("base_url is empty".into()).to_string(), "invalid ASR configuration: base_url is empty");
        assert_eq!(AsrError::Unauthorized { message: Reason::default() }.to_string(), "ASR rejected the credentials");
        assert_eq!(
            AsrError::Unauthorized { message: "Invalid API Key (invalid_api_key)".into() }.to_string(),
            "ASR rejected the credentials: Invalid API Key (invalid_api_key)"
        );
        assert_eq!(AsrError::RateLimited { retry_after_ms: None, message: Reason::default() }.to_string(), "ASR rate limited");
        assert_eq!(
            AsrError::RateLimited { retry_after_ms: Some(3000), message: "slow down".into() }.to_string(),
            "ASR rate limited (retry after 3000 ms): slow down"
        );
        assert_eq!(AsrError::Server { status: 502, body: "bad gateway".into() }.to_string(), "ASR server error 502: bad gateway");
        assert_eq!(AsrError::Server { status: 500, body: Reason::default() }.to_string(), "ASR server error 500");
        assert_eq!(AsrError::Network("connection refused".into()).to_string(), "ASR network error: connection refused");
        assert_eq!(AsrError::Timeout.to_string(), "ASR request timed out");
        assert_eq!(AsrError::BadResponse("not json".into()).to_string(), "ASR returned an unexpected response: not json");
        assert_eq!(
            AsrError::Service { code: "InvalidParameter".into(), message: "Model not exist.".into() }.to_string(),
            "ASR service error InvalidParameter: Model not exist."
        );
        assert_eq!(
            AsrError::QuotaExhausted {
                code: "AllocationQuota.FreeTierOnly".into(),
                message: "The free tier of the model has been exhausted.".into(),
                retry_at_ms: None
            }
            .to_string(),
            "ASR quota used up (AllocationQuota.FreeTierOnly): The free tier of the model has been exhausted."
        );
        assert_eq!(AsrError::Audio("not a WAV file".into()).to_string(), "ASR audio: not a WAV file");
    }

    #[test]
    fn retryable_classification() {
        assert!(AsrError::RateLimited { retry_after_ms: None, message: Reason::default() }.is_retryable());
        assert!(AsrError::Network("x".into()).is_retryable());
        assert!(AsrError::Timeout.is_retryable());
        assert!(AsrError::Server { status: 500, body: Reason::default() }.is_retryable());
        assert!(AsrError::Server { status: 503, body: Reason::default() }.is_retryable());
        assert!(!AsrError::Server { status: 400, body: Reason::default() }.is_retryable());
        assert!(!AsrError::Server { status: 404, body: Reason::default() }.is_retryable());
        assert!(!AsrError::Unauthorized { message: Reason::default() }.is_retryable());
        assert!(!AsrError::InvalidConfig(Reason::default()).is_retryable());
        assert!(!AsrError::BadResponse(Reason::default()).is_retryable());
        assert!(!AsrError::Service { code: String::new(), message: Reason::default() }.is_retryable());
        assert!(!AsrError::QuotaExhausted { code: String::new(), message: Reason::default(), retry_at_ms: None }.is_retryable());
        assert!(!AsrError::Audio(Reason::default()).is_retryable());
    }

    /// A log line may say what kind of failure it was, the HTTP status, the service's short code and
    /// the cause in this client's own words; the rest quotes the service or the user.
    #[test]
    fn a_failure_has_facts_for_a_log_line_apart_from_its_words() {
        let facts = |e: &AsrError| (e.kind(), e.status(), e.code().map(str::to_owned), e.cause().map(str::to_owned), e.retry_after_ms());
        let answer =
            |status: u16, retry: Option<u64>, body: &str| facts(&crate::client::http_error(reqwest::StatusCode::from_u16(status).unwrap(), retry, body));
        let code = |code: &str| Some(code.to_owned());
        let refused = r#"{"error":{"code":"InvalidParameter","message":"cannot read 你好"}}"#;
        assert_eq!(answer(400, None, refused), ("server", Some(400), code("InvalidParameter"), None, None));
        assert_eq!(
            answer(401, None, r#"{"error":{"code":"invalid_api_key","message":"m"}}"#),
            ("unauthorized", Some(401), code("invalid_api_key"), None, None)
        );
        assert_eq!(answer(429, Some(2000), "slow down, 你好"), ("rate_limited", Some(429), None, None, Some(2000)));
        assert_eq!(answer(403, None, r#"{"code":"AllocationQuota.FreeTierOnly","message":"m"}"#).1, Some(403));
        assert_eq!(answer(500, None, r#"{"code":"the audio said 你好","message":"m"}"#), ("server", Some(500), None, None, None));

        let service = AsrError::Service { code: "Model.AccessDenied".into(), message: "m".into() };
        assert_eq!(facts(&service), ("service", None, code("Model.AccessDenied"), Some("m".into()), None));
        let not_json = AsrError::not_json("", &serde_json::from_str::<()>("你好").unwrap_err(), "你好");
        assert_eq!(not_json.to_string(), "ASR returned an unexpected response: expected value at line 1 column 1: 你好");
        assert_eq!(facts(&not_json), ("bad_response", None, None, Some("not JSON at line 1 column 1".into()), None));
        let without = AsrError::without("output.text", "{}");
        assert_eq!((without.to_string().as_str(), without.cause()), ("ASR returned an unexpected response: no output.text: {}", Some("no output.text")));
        let address = AsrError::bad_base_url("ftp://asr-box/team", "scheme must be http or https");
        assert_eq!(address.to_string(), "invalid ASR configuration: base_url \"ftp://asr-box/team\": scheme must be http or https");
        assert_eq!(facts(&address), ("invalid_config", None, None, Some("base_url: scheme must be http or https".into()), None));
        assert_eq!(facts(&AsrError::Timeout), ("timeout", None, None, None, None));
    }

    #[test]
    fn a_used_up_quota_is_told_from_a_rate_limit() {
        assert!(is_quota_exhausted("AllocationQuota.FreeTierOnly", ""));
        assert!(is_quota_exhausted("", "AllocationQuota.FreeTierOnly: the free tier of the model has been exhausted"));
        assert!(is_quota_exhausted("insufficient_quota", "You exceeded your current quota"));
        assert!(!is_quota_exhausted("Throttling.RateQuota", "Requests rate limit exceeded"));
        assert!(!is_quota_exhausted("Throttling.AllocationQuota", "Allocated quota exceeded"));
        assert!(!is_quota_exhausted("rate_limit_exceeded", "Rate limit reached"));
        assert!(!is_quota_exhausted("", ""));
        assert_eq!(
            error_fields(r#"{"error":{"code":"insufficient_quota","message":"m","type":"insufficient_quota"}}"#),
            ("insufficient_quota".into(), "m".into())
        );
        assert_eq!(
            error_fields(r#"{"code":"AllocationQuota.FreeTierOnly","message":"m","request_id":"r"}"#),
            ("AllocationQuota.FreeTierOnly".into(), "m".into())
        );
        assert_eq!(error_fields(r#"{"code":7,"message":null}"#), ("7".into(), String::new()));
        assert_eq!(error_fields("bad gateway"), (String::new(), String::new()));
        assert_eq!(
            quota_error(r#"{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}"#),
            Some(AsrError::QuotaExhausted { code: "insufficient_quota".into(), message: "You exceeded your current quota".into(), retry_at_ms: None })
        );
        assert_eq!(quota_error(r#"{"error":{"code":"rate_limit_exceeded","message":"slow"}}"#), None);
    }
}

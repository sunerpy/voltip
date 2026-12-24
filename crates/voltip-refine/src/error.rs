//! What can go wrong talking to the chat-completions service.

use crate::{MAX_ERROR_BODY_CHARS, client::truncate_chars};
use voltip_reply::reason::{Reason, json_cause, short_code};

/// Refinement failures, sorted by what the caller can do about them. None of them should stop
/// a dictation: the caller falls back to the raw transcript.
///
/// The interface shows the opening of each message in its own language and the service's words
/// after it (`serviceReasonText` in packages/shared/src/labels.ts, docs/dictation.md §3.12): a
/// changed `#[error]` text changes that table too.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum RefineError {
    /// The configuration cannot produce a request (bad URL, empty model, zero timeout).
    #[error("invalid refine configuration: {0}")]
    InvalidConfig(Reason),
    /// The service answered 401 or 403: the key is missing, wrong or expired.
    #[error("refine service rejected the credentials{}", said(.message))]
    Unauthorized {
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// The service answered 429.
    #[error("refine service rate limited{}{}", retry_suffix(.retry_after_ms), said(.message))]
    RateLimited {
        /// `Retry-After` in milliseconds when the service sent one as a delay in seconds.
        retry_after_ms: Option<u64>,
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// The service has more requests than it can serve right now (HTTP 503): Gemini answers
    /// `UNAVAILABLE` "This model is currently experiencing high demand" (Google AI Studio,
    /// 2026-10-24, for 40 minutes on end). Like a rate limit it passes, and it is not a used-up
    /// quota (docs/dictation.md §3.6).
    #[error("refine service overloaded (HTTP 503){}", said(.message))]
    Overloaded {
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// The built-in service says that its clean-up has closed ([`CLOSED_CODE`], docs/dictation.md
    /// §3.19): the same request will never be answered again.
    #[error("refine service closed{}", said(.message))]
    Closed {
        /// What the service said ([`voltip_reply::summary`]); empty when it said nothing.
        message: Reason,
    },
    /// Any other non-2xx answer.
    #[error("refine server error {status}{}", said(.body))]
    Server {
        /// HTTP status code.
        status: u16,
        /// What the service said ([`voltip_reply::summary`]): its error's message and code, a
        /// page's title or the text, cut to [`crate::MAX_ERROR_BODY_CHARS`] characters.
        body: Reason,
    },
    /// DNS, TCP, TLS or a connection dropped mid-request.
    #[error("refine network error: {0}")]
    Network(Reason),
    /// The request did not complete within the configured timeout.
    #[error("refine request timed out")]
    Timeout,
    /// A 2xx answer whose body is not the expected JSON.
    #[error("refine service returned an unexpected response: {0}")]
    BadResponse(Reason),
    /// The model answered with nothing usable (or there was nothing to refine).
    #[error("refine service returned an empty answer")]
    EmptyAnswer,
    /// The answer stopped at the output limit (`finish_reason: length`): an edit refuses it rather
    /// than paste a cut-off rewrite over the whole selection (docs/dictation.md §19).
    #[error("refine answer was cut off at the output limit")]
    Truncated,
    /// The service says the model's quota is used up ([`is_quota_exhausted`]): Model Studio's
    /// 免费额度用完即停 (`AllocationQuota.FreeTierOnly`) or OpenAI's `insufficient_quota`. The one
    /// error a fallback model list moves on for (docs/dictation.md §3.5).
    #[error("refine quota used up ({code}): {message}")]
    QuotaExhausted {
        /// The service's error code.
        code: String,
        /// Its message, cut to [`crate::MAX_ERROR_BODY_CHARS`] characters.
        message: Reason,
        /// When the quota is back (milliseconds since the epoch), when the service said: the
        /// built-in service's report ([`crate::QUOTA_HEADER`], docs/dictation.md §27).
        retry_at_ms: Option<u64>,
    },
}

/// The error code of the built-in service's HTTP 410 once its clean-up has closed
/// (docs/dictation.md §3.19).
pub const CLOSED_CODE: &str = "builtin_refine_retired";

/// Whether a service's error `code` or `message` says the model's quota is used up
/// (docs/dictation.md §3.5): Model Studio's 免费额度用完即停 names it `AllocationQuota.FreeTierOnly`,
/// OpenAI and the services copying its errors `insufficient_quota`. Rate limits are not: Model
/// Studio's `Throttling…` and OpenAI's `rate_limit_exceeded` stay [`RefineError::RateLimited`].
/// The same rule as `voltip_asr::is_quota_exhausted`.
pub fn is_quota_exhausted(code: &str, message: &str) -> bool {
    code.contains("FreeTierOnly") || message.contains("FreeTierOnly") || code == "insufficient_quota"
}

/// The `code` and `message` of an error body in every shape the providers send
/// ([`voltip_reply::error_fields`]: OpenAI's, Model Studio's, Google AI Studio's array, …); empty
/// strings when the body has neither.
pub(crate) fn error_fields(body: &str) -> (String, String) {
    let fields = voltip_reply::error_fields(body);
    (fields.code, fields.message)
}

impl RefineError {
    /// Whether the same request may succeed if sent again: rate limits, an overloaded service, 5xx,
    /// network and timeout. Configuration, credential, malformed-response and empty-answer errors
    /// are not.
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::RateLimited { .. } | Self::Overloaded { .. } | Self::Network(_) | Self::Timeout => true,
            Self::Server { status, .. } => *status >= 500,
            Self::InvalidConfig(_)
            | Self::Unauthorized { .. }
            | Self::Closed { .. }
            | Self::BadResponse(_)
            | Self::EmptyAnswer
            | Self::Truncated
            | Self::QuotaExhausted { .. } => false,
        }
    }

    /// The kind of failure, one word for a log line.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::InvalidConfig(_) => "invalid_config",
            Self::Unauthorized { .. } => "unauthorized",
            Self::RateLimited { .. } => "rate_limited",
            Self::Overloaded { .. } => "overloaded",
            Self::Closed { .. } => "closed",
            Self::Server { .. } => "server",
            Self::Network(_) => "network",
            Self::Timeout => "timeout",
            Self::BadResponse(_) => "bad_response",
            Self::EmptyAnswer => "empty_answer",
            Self::Truncated => "truncated",
            Self::QuotaExhausted { .. } => "quota_exhausted",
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
            Self::QuotaExhausted { code, .. } => short_code(code),
            other => other.reason()?.code(),
        }
    }

    /// The cause in this client's own words, for a log line: it quotes neither the service nor the
    /// address, the text or the key. `None` where only the service said why.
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
            Self::InvalidConfig(reason) | Self::Network(reason) | Self::BadResponse(reason) => Some(reason),
            Self::Unauthorized { message }
            | Self::RateLimited { message, .. }
            | Self::Overloaded { message }
            | Self::Closed { message }
            | Self::QuotaExhausted { message, .. }
            | Self::Server { body: message, .. } => Some(message),
            Self::Timeout | Self::EmptyAnswer | Self::Truncated => None,
        }
    }

    /// The same failure, of an answer with the HTTP `status`.
    pub(crate) fn answered(mut self, status: reqwest::StatusCode) -> Self {
        match &mut self {
            Self::InvalidConfig(reason) | Self::Network(reason) | Self::BadResponse(reason) => reason.set_status(status.as_u16()),
            Self::Unauthorized { message }
            | Self::RateLimited { message, .. }
            | Self::Overloaded { message }
            | Self::Closed { message }
            | Self::QuotaExhausted { message, .. }
            | Self::Server { body: message, .. } => message.set_status(status.as_u16()),
            Self::Timeout | Self::EmptyAnswer | Self::Truncated => {}
        }
        self
    }

    /// `body` is not the JSON it should be.
    pub(crate) fn not_json(error: &serde_json::Error, body: &str) -> Self {
        Self::BadResponse(Reason::new(format!("{error}: {}", truncate_chars(body, MAX_ERROR_BODY_CHARS)), json_cause(error)))
    }

    /// The address the user typed is not one a client can use: `why`.
    pub(crate) fn bad_base_url(raw: &str, why: &str) -> Self {
        Self::InvalidConfig(Reason::new(format!("base_url {raw:?}: {why}"), format!("base_url: {why}")))
    }
}

/// What the service said in an error body ([`voltip_reply::summary`]), with its error code.
pub(crate) fn summary(body: &str) -> Reason {
    Reason::said(voltip_reply::summary(body), &voltip_reply::error_fields(body).code)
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
        assert_eq!(RefineError::InvalidConfig("x".into()).to_string(), "invalid refine configuration: x");
        assert_eq!(RefineError::Unauthorized { message: Reason::default() }.to_string(), "refine service rejected the credentials");
        assert_eq!(RefineError::Unauthorized { message: "bad key".into() }.to_string(), "refine service rejected the credentials: bad key");
        assert_eq!(RefineError::RateLimited { retry_after_ms: None, message: Reason::default() }.to_string(), "refine service rate limited");
        assert_eq!(
            RefineError::RateLimited { retry_after_ms: Some(1500), message: "slow down".into() }.to_string(),
            "refine service rate limited (retry after 1500 ms): slow down"
        );
        assert_eq!(RefineError::Server { status: 502, body: "down".into() }.to_string(), "refine server error 502: down");
        assert_eq!(RefineError::Overloaded { message: "busy".into() }.to_string(), "refine service overloaded (HTTP 503): busy");
        assert_eq!(RefineError::Closed { message: "已关闭".into() }.to_string(), "refine service closed: 已关闭");
        assert_eq!(RefineError::Network("reset".into()).to_string(), "refine network error: reset");
        assert_eq!(RefineError::Timeout.to_string(), "refine request timed out");
        assert_eq!(RefineError::BadResponse("no choices".into()).to_string(), "refine service returned an unexpected response: no choices");
        assert_eq!(RefineError::EmptyAnswer.to_string(), "refine service returned an empty answer");
        assert_eq!(RefineError::Truncated.to_string(), "refine answer was cut off at the output limit");
        assert_eq!(
            RefineError::QuotaExhausted { code: "insufficient_quota".into(), message: "You exceeded your current quota".into(), retry_at_ms: None }.to_string(),
            "refine quota used up (insufficient_quota): You exceeded your current quota"
        );
    }

    #[test]
    fn retryable_classification() {
        assert!(RefineError::RateLimited { retry_after_ms: Some(1), message: Reason::default() }.is_retryable());
        assert!(RefineError::Network(Reason::default()).is_retryable());
        assert!(RefineError::Timeout.is_retryable());
        assert!(RefineError::Server { status: 502, body: Reason::default() }.is_retryable());
        assert!(RefineError::Overloaded { message: Reason::default() }.is_retryable());
        assert!(!RefineError::Server { status: 422, body: Reason::default() }.is_retryable());
        assert!(!RefineError::Unauthorized { message: Reason::default() }.is_retryable());
        assert!(!RefineError::Closed { message: Reason::default() }.is_retryable());
        assert!(!RefineError::InvalidConfig(Reason::default()).is_retryable());
        assert!(!RefineError::BadResponse(Reason::default()).is_retryable());
        assert!(!RefineError::EmptyAnswer.is_retryable());
        assert!(!RefineError::Truncated.is_retryable(), "the same request would be cut off again");
        assert!(!RefineError::QuotaExhausted { code: String::new(), message: Reason::default(), retry_at_ms: None }.is_retryable());
    }

    /// A log line may say what kind of failure it was, the HTTP status, the service's short code and
    /// the cause in this client's own words; the rest quotes the service or the user.
    #[test]
    fn a_failure_has_facts_for_a_log_line_apart_from_its_words() {
        let facts = |e: &RefineError| (e.kind(), e.status(), e.code().map(str::to_owned), e.cause().map(str::to_owned), e.retry_after_ms());
        let answer = |status: u16, retry: Option<u64>, body: &str| facts(&crate::client::refusal(reqwest::StatusCode::from_u16(status).unwrap(), retry, body));
        let code = |code: &str| Some(code.to_owned());
        let refused = r#"{"error":{"code":"model_not_found","message":"cannot answer 你好"}}"#;
        assert_eq!(answer(404, None, refused), ("server", Some(404), code("model_not_found"), None, None));
        assert_eq!(
            answer(401, None, r#"{"error":{"code":"invalid_api_key","message":"m"}}"#),
            ("unauthorized", Some(401), code("invalid_api_key"), None, None)
        );
        assert_eq!(answer(429, Some(2000), "slow down, 你好"), ("rate_limited", Some(429), None, None, Some(2000)));
        assert_eq!(
            answer(503, None, r#"[{"error":{"code":503,"message":"m","status":"UNAVAILABLE"}}]"#),
            ("overloaded", Some(503), code("UNAVAILABLE"), None, None)
        );
        assert_eq!(answer(403, None, r#"{"error":{"code":"insufficient_quota","message":"m"}}"#).1, Some(403));
        assert_eq!(answer(500, None, r#"{"code":"the text said 你好","message":"m"}"#), ("server", Some(500), None, None, None));

        let not_json = RefineError::not_json(&serde_json::from_str::<()>("你好").unwrap_err(), "你好");
        assert_eq!(not_json.to_string(), "refine service returned an unexpected response: expected value at line 1 column 1: 你好");
        assert_eq!(facts(&not_json), ("bad_response", None, None, Some("not JSON at line 1 column 1".into()), None));
        let address = RefineError::bad_base_url("ftp://llm-box/team", "missing host");
        assert_eq!(address.to_string(), "invalid refine configuration: base_url \"ftp://llm-box/team\": missing host");
        assert_eq!(facts(&address), ("invalid_config", None, None, Some("base_url: missing host".into()), None));
        for (error, kind) in [(RefineError::Timeout, "timeout"), (RefineError::EmptyAnswer, "empty_answer"), (RefineError::Truncated, "truncated")] {
            assert_eq!(facts(&error), (kind, None, None, None, None));
        }
    }

    #[test]
    fn a_used_up_quota_is_told_from_a_rate_limit() {
        assert!(is_quota_exhausted("AllocationQuota.FreeTierOnly", ""));
        assert!(is_quota_exhausted("", "AllocationQuota.FreeTierOnly"));
        assert!(is_quota_exhausted("insufficient_quota", ""));
        assert!(!is_quota_exhausted("Throttling.AllocationQuota", "Allocated quota exceeded"));
        assert!(!is_quota_exhausted("rate_limit_exceeded", ""));
        assert_eq!(error_fields(r#"{"error":{"code":"insufficient_quota","message":"m"}}"#), ("insufficient_quota".into(), "m".into()));
        assert_eq!(error_fields(r#"{"code":"AllocationQuota.FreeTierOnly","message":"m"}"#), ("AllocationQuota.FreeTierOnly".into(), "m".into()));
        // Google AI Studio wraps its error in an array, with a numeric code and a status (2026-10-24).
        assert_eq!(error_fields(r#"[{"error":{"code":503,"message":"high demand","status":"UNAVAILABLE"}}]"#), ("UNAVAILABLE".into(), "high demand".into()));
        assert_eq!(error_fields("[]"), (String::new(), String::new()));
        assert_eq!(error_fields(r#"{"code":7}"#), ("7".into(), String::new()));
        assert_eq!(error_fields("<html>"), (String::new(), String::new()));
    }
}

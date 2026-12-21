//! Client configuration and base-URL normalisation.

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use url::Url;
use voltip_net::{Network, NetworkRef};

use crate::RefineError;
use crate::chat::{ChatThinking, policy};
use crate::presets::BUILTIN_OUTPUT_CAP;

/// Default [`RefineConfig::timeout`]. Refinement is short text in, short text out.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest error body kept in [`RefineError::Server`].
pub const MAX_ERROR_BODY_CHARS: usize = 200;
/// The answer header in which the built-in service reports the device's usage and quota
/// (docs/dictation.md §27).
pub const QUOTA_HEADER: &str = "x-voltip-quota";
/// The request header that says what a metered request is for: `refine` (the clean-up of a take)
/// or `edit` (a voice edit's rewrite).
pub const PURPOSE_HEADER: &str = "x-voltip-purpose";

/// Headers computed for each request.
pub type HeaderSource = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

/// The built-in service's metering (docs/dictation.md §27): the headers every request carries
/// (the device and the client), and who hears the usage report of an answer ([`QUOTA_HEADER`]),
/// refusals included. Only the built-in service is metered; `Debug` names the headers only.
#[derive(Clone)]
pub struct Metering {
    /// Sent with every request.
    pub headers: Vec<(String, String)>,
    /// Called with the [`QUOTA_HEADER`] of every answer that carries one.
    pub on_report: Arc<dyn Fn(&str) + Send + Sync>,
    /// Headers read again for every request: the device's ticket (docs/pairing.md 「设备票据」),
    /// which is renewed while the client lives. `Debug` and equality leave them out.
    pub per_request: Option<HeaderSource>,
}

impl PartialEq for Metering {
    /// The same headers: a callback cannot be compared.
    fn eq(&self, other: &Self) -> bool {
        self.headers == other.headers
    }
}

impl Eq for Metering {}

impl fmt::Debug for Metering {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Metering").field("headers", &self.headers.iter().map(|(name, _)| name).collect::<Vec<_>>()).finish_non_exhaustive()
    }
}

/// When the quota a report ([`QUOTA_HEADER`]) is about is reset: its `reset=` in Unix seconds, as
/// milliseconds.
pub(crate) fn report_reset_ms(report: &str) -> Option<u64> {
    report.split(';').find_map(|part| part.trim().strip_prefix("reset="))?.trim().parse::<u64>().ok()?.checked_mul(1000)
}

/// Which OpenAI interface the service speaks (docs/dictation.md §3.7).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RefineApi {
    /// `POST {base}/chat/completions` with a system and a user message, `temperature` and
    /// `max_tokens`: every OpenAI-compatible service (the default).
    #[default]
    ChatCompletions,
    /// `POST {base}/responses` with `instructions`, `input` and `store: false`, and no
    /// `temperature` or `max_output_tokens`: reasoning models and gateways such as kiro-provider
    /// refuse them (a gateway accepted Opus's limit only from 1 024 tokens, and none at all for
    /// its GPT models; measured 2026-10-05).
    Responses,
}

/// `reasoning.effort` of a Responses request (docs/dictation.md §3.7); not sent when unset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReasoningEffort {
    /// `minimal`.
    Minimal,
    /// `low`.
    Low,
    /// `medium`.
    Medium,
    /// `high`.
    High,
    /// `xhigh`.
    Xhigh,
}

impl ReasoningEffort {
    /// The wire value.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
        }
    }
}

/// How to reach the clean-up service.
#[derive(Clone, PartialEq, Eq)]
pub struct RefineConfig {
    /// Service root; `https://api.groq.com/openai/v1`, `https://api.openai.com/v1` and
    /// `https://host` (which becomes `https://host/v1`) are all fine. See [`normalize_base_url`].
    pub base_url: String,
    /// Bearer key sent as `Authorization`, if the service wants one. Never printed by `Debug`.
    pub api_key: Option<String>,
    /// Model name sent in the `model` field.
    pub model: String,
    /// Whole-request timeout.
    pub timeout: Duration,
    /// Ceiling of `max_tokens` ([`crate::output_token_budget`]): [`BUILTIN_OUTPUT_CAP`] for the
    /// built-in service (the default), [`crate::USER_OUTPUT_CAP`] for a service the user configured.
    pub output_cap: u32,
    /// Personal service budgets for clean-up, voice edit and long input timeouts.
    pub personal_budgets: bool,
    /// Chat Completions only. Each model and endpoint has its own supported choices.
    pub chat_thinking: ChatThinking,
    /// A personal Chat Completions request's final token limit, including reasoning.
    pub max_tokens: Option<u32>,
    /// The request's `enable_thinking`, sent when set. Alibaba Cloud Model Studio's compatible mode
    /// answers with its Qwen3 and DeepSeek models in thinking mode by default: ten times slower
    /// for a clean-up, and a short `max_tokens` is spent on the reasoning, leaving the answer
    /// empty (measured 2026-10-04). `Some(false)` there; `None` (the default) sends nothing.
    /// Chat completions only.
    pub enable_thinking: Option<bool>,
    /// The interface ([`RefineApi::ChatCompletions`] unless set).
    pub api: RefineApi,
    /// A Responses request's `reasoning.effort`; `None` (the default) sends nothing.
    pub reasoning_effort: Option<ReasoningEffort>,
    /// The proxy plan the requests follow (docs/dictation.md §24); the process's system-following
    /// network unless one is handed in.
    pub network: NetworkRef,
    /// The built-in service's metering; `None` for every other service.
    pub metering: Option<Metering>,
}

impl RefineConfig {
    /// A configuration without a key, the default timeout and the built-in service's output ceiling.
    pub fn new(base_url: impl Into<String>, model: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            api_key: None,
            model: model.into(),
            timeout: DEFAULT_TIMEOUT,
            output_cap: BUILTIN_OUTPUT_CAP,
            personal_budgets: false,
            chat_thinking: ChatThinking::Auto,
            max_tokens: None,
            enable_thinking: None,
            api: RefineApi::ChatCompletions,
            reasoning_effort: None,
            network: NetworkRef::default(),
            metering: None,
        }
    }

    /// Meter the requests ([`Metering`]).
    pub fn with_metering(mut self, metering: Option<Metering>) -> Self {
        self.metering = metering;
        self
    }

    /// Go through `network`'s proxy plan.
    pub fn with_network(mut self, network: &Arc<Network>) -> Self {
        self.network = NetworkRef::new(network);
        self
    }

    /// Set the bearer key.
    pub fn with_api_key(mut self, api_key: Option<String>) -> Self {
        self.api_key = api_key;
        self
    }

    /// Set the whole-request timeout.
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Set the ceiling of `max_tokens`.
    pub fn with_output_cap(mut self, output_cap: u32) -> Self {
        self.output_cap = output_cap;
        self
    }

    /// Use the user's service limits. A long selection has its own edit budget too.
    pub fn with_personal_budgets(mut self) -> Self {
        self.personal_budgets = true;
        self.output_cap = policy(&self.base_url, &self.model, self.enable_thinking.is_some()).output_cap;
        self
    }

    /// Configure Chat Completions. A manual limit applies only to personal services and
    /// replaces the entire estimate. Responses requests use their own effort and no limit.
    pub fn with_chat_options(mut self, thinking: ChatThinking, max_tokens: Option<u32>) -> Self {
        self.chat_thinking = thinking;
        self.max_tokens = max_tokens.filter(|tokens| (256..=65_536).contains(tokens));
        self
    }

    /// Set the request's `enable_thinking` (`None` sends nothing).
    pub fn with_enable_thinking(mut self, enable_thinking: Option<bool>) -> Self {
        self.enable_thinking = enable_thinking;
        self
    }

    /// Set the interface.
    pub fn with_api(mut self, api: RefineApi) -> Self {
        self.api = api;
        self
    }

    /// Set a Responses request's `reasoning.effort` (`None` sends nothing).
    pub fn with_reasoning_effort(mut self, reasoning_effort: Option<ReasoningEffort>) -> Self {
        self.reasoning_effort = reasoning_effort;
        self
    }
}

impl fmt::Debug for RefineConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RefineConfig")
            .field("base_url", &self.base_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .field("model", &self.model)
            .field("timeout", &self.timeout)
            .field("output_cap", &self.output_cap)
            .field("personal_budgets", &self.personal_budgets)
            .field("chat_thinking", &self.chat_thinking)
            .field("max_tokens", &self.max_tokens)
            .field("enable_thinking", &self.enable_thinking)
            .field("api", &self.api)
            .field("reasoning_effort", &self.reasoning_effort)
            .field("network", &self.network)
            .field("metering", &self.metering)
            .finish()
    }
}

/// Google AI Studio's API host: its OpenAI-compatible root has no `/v1` (`/v1beta/openai`).
const GOOGLE_AI_STUDIO_HOST: &str = "generativelanguage.googleapis.com";

/// Normalise a service root: trim whitespace, require `http`/`https`, drop query and fragment,
/// strip trailing slashes and make sure the path ends in `/v1` (Google AI Studio's OpenAI API is
/// `/v1beta/openai` and keeps its path). Returns the URL without a trailing slash so endpoints can
/// be appended with `format!("{base}/chat/completions")`.
pub fn normalize_base_url(raw: &str) -> Result<String, RefineError> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(RefineError::InvalidConfig("base_url is empty".into()));
    }
    let mut url = Url::parse(raw).map_err(|e| RefineError::InvalidConfig(format!("base_url {raw:?}: {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(RefineError::InvalidConfig(format!("base_url {raw:?}: scheme must be http or https")));
    }
    if url.host_str().is_none() {
        return Err(RefineError::InvalidConfig(format!("base_url {raw:?}: missing host")));
    }
    let mut path = url.path().trim_end_matches('/').to_string();
    let google = url.host_str().is_some_and(|host| host.eq_ignore_ascii_case(GOOGLE_AI_STUDIO_HOST));
    if !path.ends_with("/v1") && !google {
        path.push_str("/v1");
    }
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalisation_table() {
        let cases = [
            ("https://api.groq.com/openai/v1", "https://api.groq.com/openai/v1"),
            ("https://api.groq.com/openai/v1/", "https://api.groq.com/openai/v1"),
            ("https://generativelanguage.googleapis.com/v1beta/openai/", "https://generativelanguage.googleapis.com/v1beta/openai"),
            ("https://api.groq.com/openai", "https://api.groq.com/openai/v1"),
            ("https://api.openai.com", "https://api.openai.com/v1"),
            ("https://host/", "https://host/v1"),
            ("http://localhost:11434", "http://localhost:11434/v1"),
            ("  https://host/v1?k=v#x ", "https://host/v1"),
        ];
        for (input, want) in cases {
            assert_eq!(normalize_base_url(input).as_deref(), Ok(want), "input {input:?}");
        }
        for bad in ["", "host", "ws://host", "https://"] {
            assert!(matches!(normalize_base_url(bad), Err(RefineError::InvalidConfig(_))), "{bad:?}");
        }
    }

    #[test]
    fn config_builder_and_redacted_debug() {
        let config = RefineConfig::new("https://host", "llama-3.3-70b-versatile");
        assert_eq!((config.api_key.as_deref(), config.timeout, config.output_cap, config.enable_thinking), (None, DEFAULT_TIMEOUT, BUILTIN_OUTPUT_CAP, None));
        assert_eq!(config.clone().with_enable_thinking(Some(false)).enable_thinking, Some(false));
        let config = config.with_api_key(Some("gsk_secret_key".into())).with_timeout(Duration::from_secs(3)).with_output_cap(crate::USER_OUTPUT_CAP);
        assert_eq!(config.output_cap, crate::USER_OUTPUT_CAP);
        assert_eq!(config.timeout, Duration::from_secs(3));
        let debug = format!("{config:?}");
        assert!(!debug.contains("gsk_secret_key"), "{debug}");
        assert!(debug.contains("api_key: Some(\"<redacted>\")"), "{debug}");
        assert!(debug.contains("output_cap: 4096"), "{debug}");
        assert!(format!("{:?}", RefineConfig::new("https://host", "m")).contains("api_key: None"));
        assert_eq!(config.clone(), config);
    }
}

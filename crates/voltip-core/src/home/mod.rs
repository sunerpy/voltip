//! The home take's link to the user's own Home Assistant (docs/dictation.md §36): the port the
//! desktop shell implements over Home Assistant's WebSocket API ([`HomeAssistant`]), the connection
//! it is handed with every call and the link the engine keeps ([`HomeLink`]), what Home Assistant
//! answered, the names its registries hold and the term pack made of them ([`term_pack`]), what
//! the settings' 测试连接 found ([`HomeProbeOutcome`]), the rules for the address, the pipeline and
//! the token ([`check_home_url`], [`check_home_pipeline`], [`check_home_token`]) and the deadlines.
//!
//! The core never opens a connection itself. No `Debug` line and no error here carries the token —
//! the key to the whole house — or the host (AGENTS.md: no host in a log line), and none carries the
//! spoken command or Home Assistant's answer. What Home Assistant sends is untrusted text: its
//! answers are shown, its names go into the recogniser's prompt, and nothing else is done with them.

mod names;

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

pub use names::{HomeArea, HomeDevice, HomeEntity, HomeNames, PRIMARY_DOMAINS, term_pack};

/// Opening a connection to Home Assistant: TCP, TLS and the WebSocket handshake (the timeout of
/// `voltip_net::Network::connect` or `connect_direct`).
pub const HOME_CONNECT_DEADLINE: Duration = Duration::from_secs(5);
/// From the WebSocket handshake to Home Assistant's `auth_ok`.
pub const HOME_AUTH_DEADLINE: Duration = Duration::from_secs(5);
/// `get_config`, the request [`HomeAssistant::probe`] reads.
pub const HOME_CONFIG_DEADLINE: Duration = Duration::from_secs(5);
/// One registry list: `config/area_registry/list`, `config/device_registry/list` or
/// `config/entity_registry/list`.
pub const HOME_LIST_DEADLINE: Duration = Duration::from_secs(10);
/// The whole name sync ([`HomeAssistant::names`]): the connection and the three lists.
pub const HOME_NAMES_DEADLINE: Duration = Duration::from_secs(30);
/// `assist_pipeline/run`, from the request to its `intent-end` event.
pub const HOME_INTENT_DEADLINE: Duration = Duration::from_secs(30);
/// The engine's bound on one whole [`HomeAssistant::run_intent`], whatever the port does inside it:
/// longer than the port's own deadlines together, which end first and say which step it was.
pub const HOME_DEADLINE: Duration = Duration::from_secs(45);
/// How long the settings' 测试连接 waits for the probe's answer, as the providers' does
/// (`PROBE_WAIT_MS` in `packages/ui`): longer than the probe's own deadlines together. The core
/// gives up on the probe after as long.
pub const HOME_PROBE_WAIT: Duration = Duration::from_secs(20);
/// How long the conversation of Home Assistant's last answer is carried on: a home take that sends
/// its command within this long of the answer sends the answer's `conversation_id` with it, so a
/// question Home Assistant asked can be answered with the next press of the home key. On the
/// core's (tokio) clock, in memory only.
pub const HOME_CONVERSATION_KEEP: Duration = Duration::from_secs(5 * 60);
/// The longest pipeline id the settings keep ([`check_home_pipeline`]): an Assist pipeline's id is
/// a 26-character ULID.
pub const MAX_HOME_PIPELINE_CHARS: usize = 64;
/// The longest token the keychain keeps ([`check_home_token`]): a long-lived access token is a JWT
/// of about 180 characters.
pub const MAX_HOME_TOKEN_BYTES: usize = 4096;

// The inner deadlines end first, so a timeout names its step.
const _: () = assert!(HOME_CONNECT_DEADLINE.as_millis() + HOME_AUTH_DEADLINE.as_millis() + HOME_INTENT_DEADLINE.as_millis() < HOME_DEADLINE.as_millis());
const _: () = assert!(HOME_CONNECT_DEADLINE.as_millis() + HOME_AUTH_DEADLINE.as_millis() + HOME_CONFIG_DEADLINE.as_millis() < HOME_PROBE_WAIT.as_millis());
const _: () = assert!(HOME_LIST_DEADLINE.as_millis() < HOME_NAMES_DEADLINE.as_millis());

/// Where the user's Home Assistant is and how to sign in to it, handed to the port with every
/// call: the settings' address and pipeline, and the token from the keychain. `Debug` shows neither
/// the address nor the token.
#[derive(Clone, PartialEq, Eq)]
pub struct HomeConnection {
    /// Home Assistant's address as the settings hold it, `http(s)://host[:port]` ([`check_home_url`]).
    pub url: String,
    /// A long-lived access token of a Home Assistant user.
    pub token: String,
    /// The Assist pipeline the settings name; `None`: Home Assistant's preferred one.
    pub pipeline: Option<String>,
}

impl std::fmt::Debug for HomeConnection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Neither the address (no host in a log line) nor the token (the key to the house).
        f.debug_struct("HomeConnection").field("token", &!self.token.is_empty()).field("pipeline", &self.pipeline.is_some()).finish_non_exhaustive()
    }
}

/// One spoken command for Home Assistant's pipeline (`assist_pipeline/run`, from the `intent`
/// stage to the `intent` stage). `Debug` shows how long the command is, never its words.
#[derive(Clone, PartialEq, Eq)]
pub struct HomeRequest {
    /// The command as recognised, the dictionary's corrections applied.
    pub text: String,
    /// The conversation Home Assistant's last answer belongs to, while it may still be carried on;
    /// `None` starts a new one.
    pub conversation_id: Option<String>,
    /// The pipeline to run: the connection's [`HomeConnection::pipeline`]. `None`: Home
    /// Assistant's preferred one.
    pub pipeline: Option<String>,
}

impl std::fmt::Debug for HomeRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The command's length only: the spoken words stay out of the log.
        f.debug_struct("HomeRequest")
            .field("chars", &self.text.chars().count())
            .field("conversation", &self.conversation_id.is_some())
            .field("pipeline", &self.pipeline.is_some())
            .finish()
    }
}

/// What kind of answer Home Assistant gave (its conversation response's `response_type`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HomeAnswerKind {
    /// It did what the command asked (turned a light on, ran a script).
    ActionDone,
    /// It answered a question (the temperature in a room).
    QueryAnswer,
    /// It did not handle the command: it did not understand it, found no such device, or failed to
    /// carry it out. An answer all the same, shown with Home Assistant's own words.
    Error {
        /// Home Assistant's code for it (`no_intent_match`, `no_valid_targets`,
        /// `failed_to_handle`, `unknown`), as it sent it.
        #[serde(default)]
        code: String,
    },
    /// A kind of answer this build does not know (a newer Home Assistant's, or a newer core's on
    /// the wire): shown by its words like an answer.
    #[serde(other)]
    Unknown,
}

impl HomeAnswerKind {
    /// Wire name (`action_done` | `query_answer` | `error` | `unknown`).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ActionDone => "action_done",
            Self::QueryAnswer => "query_answer",
            Self::Error { .. } => "error",
            Self::Unknown => "unknown",
        }
    }
}

/// Something a command acted on, as Home Assistant names it in its answer (`data.success` /
/// `data.failed`): an area, a device, an entity.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HomeTarget {
    /// Its name.
    pub name: String,
    /// What it is, as Home Assistant says (its `type`: `area`, `device`, `entity`, …).
    pub kind: String,
    /// Its id, when Home Assistant gave one (`light.living_room`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// Home Assistant's answer to a home take's command (`intent-end`'s `intent_output.response`), as
/// the result card shows it (docs/dictation.md §36).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HomeAnswer {
    /// What kind of answer it is.
    pub kind: HomeAnswerKind,
    /// Home Assistant's sentence (`speech.plain.speech`); `None` when it said nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech: Option<String>,
    /// What the command acted on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub success: Vec<HomeTarget>,
    /// What it could not act on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub failed: Vec<HomeTarget>,
    /// Home Assistant expects an answer (`continue_conversation`): the card says that the next press
    /// of the home key answers it. The microphone never opens by itself.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continue_conversation: bool,
}

/// What one [`HomeAssistant::run_intent`] came back with. `Debug` shows the kind of answer and the
/// counts, never Home Assistant's words.
#[derive(Clone, PartialEq, Eq)]
pub struct HomeOutcome {
    /// Home Assistant's answer.
    pub answer: HomeAnswer,
    /// The conversation the answer belongs to (`conversation_id`), which the next home take may
    /// carry on; `None` when Home Assistant gave none.
    pub conversation_id: Option<String>,
    /// From the request to the answer, the connection included, in milliseconds.
    pub latency_ms: u64,
}

impl std::fmt::Debug for HomeOutcome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The kind and the counts: Home Assistant's words stay out of the log.
        f.debug_struct("HomeOutcome")
            .field("kind", &self.answer.kind.as_str())
            .field("speech", &self.answer.speech.is_some())
            .field("success", &self.answer.success.len())
            .field("failed", &self.answer.failed.len())
            .field("continue_conversation", &self.answer.continue_conversation)
            .field("conversation", &self.conversation_id.is_some())
            .field("latency_ms", &self.latency_ms)
            .finish()
    }
}

/// What became of one command ([`HomeAssistant::run_intent`]): it went out and Home Assistant
/// answered, or the take was cancelled before it went out. `Debug` is [`HomeOutcome`]'s: no words.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HomeRun {
    /// The command went out, and this is Home Assistant's answer.
    Answered(HomeOutcome),
    /// `may_send` said no right before the command would have gone out (the take was cancelled
    /// while the client connected and signed in): nothing was sent, and the connection is closed.
    Cancelled,
}

/// What [`HomeAssistant::probe`] found: the Home Assistant that answered (its `get_config`).
/// `Debug` shows whether the home's name is there, not the name: it is the user's own words.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct HomeInfo {
    /// Its version (`get_config`'s `version`, `2026.11.3`); `None` when it did not say.
    pub version: Option<String>,
    /// The language of its interface (`get_config`'s `language`, `zh-Hans`); `None` when it did not
    /// say.
    pub language: Option<String>,
    /// The name of the home it runs (`get_config`'s `location_name`, 「我的家」); `None` when it did
    /// not say.
    pub location_name: Option<String>,
}

impl std::fmt::Debug for HomeInfo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HomeInfo")
            .field("version", &self.version)
            .field("language", &self.language)
            .field("location_name", &self.location_name.is_some())
            .finish()
    }
}

/// Why a request to Home Assistant failed, by kind (docs/dictation.md §36). Names no host and
/// carries no token.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HomeFailure {
    /// The address could not be reached: the name did not resolve, or the connection was refused
    /// or dropped before Home Assistant answered. A WebSocket handshake that something else
    /// answers is [`HomeFailure::NotHomeAssistant`].
    Unreachable,
    /// A step ran past its deadline ([`HOME_CONNECT_DEADLINE`] and the others).
    Timeout,
    /// The TLS handshake failed: the certificate is not trusted, or not for this name.
    Tls,
    /// Something answers at the address, but not Home Assistant's WebSocket API.
    NotHomeAssistant,
    /// Home Assistant refused the token (`auth_invalid`).
    Auth,
    /// Home Assistant has no pipeline by the id the settings name.
    PipelineNotFound,
    /// Home Assistant answered something the client cannot read.
    Protocol,
}

impl HomeFailure {
    /// Every kind, in declaration order.
    pub const ALL: [Self; 7] = [Self::Unreachable, Self::Timeout, Self::Tls, Self::NotHomeAssistant, Self::Auth, Self::PipelineNotFound, Self::Protocol];

    /// The kind in a sentence, for the log and as the failed take's message.
    pub fn text(self) -> &'static str {
        match self {
            Self::Unreachable => "连不上 Home Assistant",
            Self::Timeout => "Home Assistant 没有及时回应",
            Self::Tls => "TLS 连接失败：证书不受信任或与地址不符",
            Self::NotHomeAssistant => "这个地址不是 Home Assistant",
            Self::Auth => "Home Assistant 拒绝了令牌",
            Self::PipelineNotFound => "Home Assistant 中没有设置的语音助手管线",
            Self::Protocol => "Home Assistant 的回应无法识别",
        }
    }
}

impl std::fmt::Display for HomeFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.text())
    }
}

/// A request to Home Assistant that failed, as the port reports it: the kind, and what the
/// adapter saw in its own words (a status code, Home Assistant's error code). The detail never names
/// the host or carries the token, the spoken command or Home Assistant's answer: it reaches the log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeError {
    /// Why.
    pub failure: HomeFailure,
    /// What the adapter saw, short; `None` when it has nothing to add to the kind.
    pub detail: Option<String>,
}

impl HomeError {
    /// A failure with nothing to add to its kind.
    pub const fn new(failure: HomeFailure) -> Self {
        Self { failure, detail: None }
    }

    /// `self` with `detail` (nothing when it is blank).
    pub fn with_detail(self, detail: impl Into<String>) -> Self {
        let detail = detail.into();
        Self { detail: (!detail.trim().is_empty()).then_some(detail), ..self }
    }
}

impl std::fmt::Display for HomeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(detail) => write!(f, "{}：{detail}", self.failure),
            None => write!(f, "{}", self.failure),
        }
    }
}

impl std::error::Error for HomeError {}

/// The user's Home Assistant as the home take and the settings reach it (docs/dictation.md §36).
/// The desktop shell implements it over Home Assistant's WebSocket API, with a connection of its
/// own for every call; the phone and `voltip-server` plug in none. Each call is handed the
/// connection it uses; a failure says why by kind ([`HomeError`]), never with the host or the token.
#[async_trait]
pub trait HomeAssistant: Send + Sync + std::fmt::Debug {
    /// Sign in to `connection` and read Home Assistant's configuration (`get_config`): the
    /// settings' 测试连接.
    async fn probe(&self, connection: &HomeConnection) -> Result<HomeInfo, HomeError>;

    /// Hand `request` to Home Assistant's pipeline (`assist_pipeline/run` from the `intent` stage
    /// to the `intent` stage) and come back with its answer. Every answer Home Assistant gives,
    /// 「没听懂」 included, is `Ok(HomeRun::Answered)`. `may_send` is asked once, right before the
    /// command goes out — once the connection is open and signed in — and opens the take's gate
    /// (docs/dictation.md §36.2, as [`crate::dictation::InsertSession::piece`]'s `may_deliver`):
    /// `false` calls the command off, the connection is closed with nothing sent, and the call is
    /// `Ok(HomeRun::Cancelled)`. A call that fails before it asks never asks.
    async fn run_intent(&self, connection: &HomeConnection, request: &HomeRequest, may_send: &(dyn Fn() -> bool + Send + Sync)) -> Result<HomeRun, HomeError>;

    /// Read the names of the areas, devices and entities (the registries' list commands) for the
    /// term pack ([`term_pack`]).
    async fn names(&self, connection: &HomeConnection) -> Result<HomeNames, HomeError>;
}

/// The user's Home Assistant as a home take reaches it (docs/dictation.md §36): the shell's port
/// and the connection the settings and the keychain make. The runtime hands the engine a new one
/// whenever the address, the pipeline or the token change, and none while one of the address and
/// the token is missing or the shell has no port. `Debug` shows neither the address nor the token.
#[derive(Clone)]
pub struct HomeLink {
    /// The shell's client.
    pub port: Arc<dyn HomeAssistant>,
    /// Where Home Assistant is and how to sign in to it.
    pub connection: HomeConnection,
}

impl std::fmt::Debug for HomeLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HomeLink").field("connection", &self.connection).finish_non_exhaustive()
    }
}

/// Why the settings' 测试连接 did not reach Home Assistant ([`HomeProbeOutcome::Failed`]): what was
/// wrong before any request went out, or how the request failed (the kinds of [`HomeFailure`]).
/// Names no host and carries no token.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HomeProbeFailure {
    /// This shell reaches no Home Assistant (it has no port: the phone).
    Unsupported,
    /// No address was entered or saved.
    UrlMissing,
    /// The address cannot be Home Assistant's ([`check_home_url`]).
    InvalidUrl,
    /// Plain `http` to a host off the local network ([`HomeUrlError::PlainHttp`]).
    PlainHttp,
    /// The pipeline id is not one ([`check_home_pipeline`]).
    InvalidPipeline,
    /// No token was entered or saved.
    TokenMissing,
    /// The token entered is not one ([`check_home_token`]).
    InvalidToken,
    /// [`HomeFailure::Unreachable`].
    Unreachable,
    /// [`HomeFailure::Timeout`], or no answer within [`HOME_PROBE_WAIT`].
    Timeout,
    /// [`HomeFailure::Tls`].
    Tls,
    /// [`HomeFailure::NotHomeAssistant`].
    NotHomeAssistant,
    /// [`HomeFailure::Auth`].
    Auth,
    /// [`HomeFailure::PipelineNotFound`].
    PipelineNotFound,
    /// [`HomeFailure::Protocol`].
    Protocol,
}

impl From<HomeFailure> for HomeProbeFailure {
    fn from(failure: HomeFailure) -> Self {
        match failure {
            HomeFailure::Unreachable => Self::Unreachable,
            HomeFailure::Timeout => Self::Timeout,
            HomeFailure::Tls => Self::Tls,
            HomeFailure::NotHomeAssistant => Self::NotHomeAssistant,
            HomeFailure::Auth => Self::Auth,
            HomeFailure::PipelineNotFound => Self::PipelineNotFound,
            HomeFailure::Protocol => Self::Protocol,
        }
    }
}

impl From<HomeUrlError> for HomeProbeFailure {
    fn from(error: HomeUrlError) -> Self {
        match error {
            HomeUrlError::PlainHttp => Self::PlainHttp,
            HomeUrlError::Invalid | HomeUrlError::Scheme | HomeUrlError::NoHost | HomeUrlError::Credentials | HomeUrlError::Query | HomeUrlError::Fragment => {
                Self::InvalidUrl
            }
        }
    }
}

/// What the settings' 测试连接 found (`CoreEvent::HomeProbe`; not cached: the pane that asked shows
/// it).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum HomeProbeOutcome {
    /// Home Assistant answered and took the token.
    Ok {
        /// Its version, when it said ([`HomeInfo::version`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        /// From the request to the answer, the connection included, in milliseconds.
        latency_ms: u64,
    },
    /// It did not.
    Failed {
        /// Why.
        reason: HomeProbeFailure,
        /// What the client saw ([`HomeError::detail`]), when it has more to say than the reason.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
}

impl HomeProbeOutcome {
    /// A probe refused for `reason`, before or without a request.
    pub const fn refused(reason: HomeProbeFailure) -> Self {
        Self::Failed { reason, detail: None }
    }
}

impl From<HomeError> for HomeProbeOutcome {
    fn from(error: HomeError) -> Self {
        Self::Failed { reason: error.failure.into(), detail: error.detail }
    }
}

/// Why an address cannot be Home Assistant's ([`check_home_url`]); the reason in a sentence.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum HomeUrlError {
    /// Not an address.
    #[error("地址无效")]
    Invalid,
    /// Neither `http` nor `https`.
    #[error("只支持 http 和 https 地址")]
    Scheme,
    /// No host.
    #[error("地址缺少主机")]
    NoHost,
    /// A user name or password: the token signs in.
    #[error("地址中不要包含用户名或密码")]
    Credentials,
    /// A query (`?…`).
    #[error("地址中不要包含查询参数")]
    Query,
    /// A fragment (`#…`).
    #[error("地址中不要包含 # 及其后的内容")]
    Fragment,
    /// Plain `http` to a host off the local network.
    #[error("只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https")]
    PlainHttp,
}

/// `url` as Home Assistant's address (docs/dictation.md §36), or why it cannot be: `http` or
/// `https` with a host, and no user name or password, query or fragment. Plain `http` only to a
/// host on the local network ([`voltip_net::on_local_network`]: `localhost`, or a loopback, private
/// or link-local IP address), since the token travels in the clear there; any other host needs
/// `https`, a name such as `homeassistant.local` too, as it may resolve to any address.
pub fn check_home_url(url: &str) -> Result<url::Url, HomeUrlError> {
    let parsed = url::Url::parse(url).map_err(|e| match e {
        url::ParseError::EmptyHost => HomeUrlError::NoHost,
        _ => HomeUrlError::Invalid,
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(HomeUrlError::Scheme);
    }
    let host = parsed.host().ok_or(HomeUrlError::NoHost)?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(HomeUrlError::Credentials);
    }
    if parsed.query().is_some() {
        return Err(HomeUrlError::Query);
    }
    if parsed.fragment().is_some() {
        return Err(HomeUrlError::Fragment);
    }
    if parsed.scheme() == "http" && !voltip_net::on_local_network(&host) {
        return Err(HomeUrlError::PlainHttp);
    }
    Ok(parsed)
}

/// Why a pipeline id cannot be one ([`check_home_pipeline`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("管线 ID 无效：最多 {MAX_HOME_PIPELINE_CHARS} 个字符，不含空格")]
pub struct HomePipelineError;

/// `pipeline` as the settings keep it (docs/dictation.md §36): trimmed, `None` when blank (Home
/// Assistant's preferred pipeline). An id has at most [`MAX_HOME_PIPELINE_CHARS`] characters and no
/// white space or control character inside: a pipeline's name in its place is refused here instead
/// of failing every take.
pub fn check_home_pipeline(pipeline: &str) -> Result<Option<String>, HomePipelineError> {
    let pipeline = pipeline.trim();
    if pipeline.is_empty() {
        return Ok(None);
    }
    if pipeline.chars().count() > MAX_HOME_PIPELINE_CHARS || pipeline.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(HomePipelineError);
    }
    Ok(Some(pipeline.to_owned()))
}

/// Why a token cannot be one ([`check_home_token`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("令牌无效：请粘贴 Home Assistant 中创建的长期访问令牌")]
pub struct HomeTokenError;

/// `token` as the keychain keeps it (docs/dictation.md §36): trimmed (a paste may carry a line
/// break), at most [`MAX_HOME_TOKEN_BYTES`], with no white space or control character inside.
/// `None` when blank: no token.
pub fn check_home_token(token: &str) -> Result<Option<String>, HomeTokenError> {
    let token = token.trim();
    if token.is_empty() {
        return Ok(None);
    }
    if token.len() > MAX_HOME_TOKEN_BYTES || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(HomeTokenError);
    }
    Ok(Some(token.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(name: &str, id: Option<&str>) -> HomeTarget {
        HomeTarget { name: name.into(), kind: "entity".into(), id: id.map(str::to_owned) }
    }

    /// The answer on the wire: the kind tagged by `type`, Home Assistant's error code with an
    /// error, empty parts left out; a kind this build does not know reads as `unknown`.
    #[test]
    fn an_answer_serializes_with_its_kind_and_reads_an_unknown_kind() {
        let done = HomeAnswer {
            kind: HomeAnswerKind::ActionDone,
            speech: Some("已打开客厅灯".into()),
            success: vec![target("客厅灯", Some("light.living_room"))],
            failed: Vec::new(),
            continue_conversation: false,
        };
        let json = serde_json::to_string(&done).unwrap();
        assert_eq!(json, r#"{"kind":{"type":"action_done"},"speech":"已打开客厅灯","success":[{"name":"客厅灯","kind":"entity","id":"light.living_room"}]}"#);
        assert_eq!(serde_json::from_str::<HomeAnswer>(&json).unwrap(), done);
        let refused = HomeAnswer {
            kind: HomeAnswerKind::Error { code: "no_valid_targets".into() },
            speech: None,
            success: Vec::new(),
            failed: vec![target("书房灯", None)],
            continue_conversation: true,
        };
        let json = serde_json::to_string(&refused).unwrap();
        assert_eq!(json, r#"{"kind":{"type":"error","code":"no_valid_targets"},"failed":[{"name":"书房灯","kind":"entity"}],"continue_conversation":true}"#);
        assert_eq!(serde_json::from_str::<HomeAnswer>(&json).unwrap(), refused);
        let newer: HomeAnswer = serde_json::from_str(r#"{"kind":{"type":"suggestion","hint":"x"},"speech":"要打开吗？"}"#).unwrap();
        assert_eq!(newer.kind, HomeAnswerKind::Unknown);
        assert_eq!(newer.speech.as_deref(), Some("要打开吗？"));
        assert!(newer.success.is_empty() && newer.failed.is_empty() && !newer.continue_conversation);
        let bare: HomeAnswerKind = serde_json::from_str(r#"{"type":"error"}"#).unwrap();
        assert_eq!(bare, HomeAnswerKind::Error { code: String::new() }, "an error without its code still reads");
        let names: Vec<&str> = [HomeAnswerKind::ActionDone, HomeAnswerKind::QueryAnswer, refused.kind.clone(), HomeAnswerKind::Unknown]
            .iter()
            .map(HomeAnswerKind::as_str)
            .collect();
        assert_eq!(names, ["action_done", "query_answer", "error", "unknown"]);
        for kind in [HomeAnswerKind::QueryAnswer, HomeAnswerKind::Unknown] {
            let json = serde_json::to_string(&kind).unwrap();
            assert_eq!(json, format!(r#"{{"type":"{}"}}"#, kind.as_str()));
            assert_eq!(serde_json::from_str::<HomeAnswerKind>(&json).unwrap(), kind);
        }
    }

    /// No `Debug` line shows the token, the address, the spoken command, Home Assistant's words or
    /// the home's name: whether they are there, and how long the command is.
    #[test]
    fn debug_lines_carry_no_token_host_command_or_answer() {
        let connection = HomeConnection { url: "http://192.168.1.20:8123".into(), token: "eyJhbGciOiJIUzI1NiJ9.secret".into(), pipeline: Some("01hx".into()) };
        let shown = format!("{connection:?}");
        assert_eq!(shown, "HomeConnection { token: true, pipeline: true, .. }");
        let request = HomeRequest { text: "打开客厅灯".into(), conversation_id: Some("01j0".into()), pipeline: None };
        assert_eq!(format!("{request:?}"), "HomeRequest { chars: 5, conversation: true, pipeline: false }");
        let outcome = HomeOutcome {
            answer: HomeAnswer {
                kind: HomeAnswerKind::QueryAnswer,
                speech: Some("客厅温度 23 度".into()),
                success: vec![target("客厅温度", None)],
                failed: Vec::new(),
                continue_conversation: false,
            },
            conversation_id: Some("01j0".into()),
            latency_ms: 420,
        };
        assert_eq!(
            format!("{outcome:?}"),
            "HomeOutcome { kind: \"query_answer\", speech: true, success: 1, failed: 0, continue_conversation: false, conversation: true, latency_ms: 420 }"
        );
        assert_eq!(
            format!("{:?}", HomeConnection { token: String::new(), pipeline: None, ..connection }),
            "HomeConnection { token: false, pipeline: false, .. }"
        );
        let info = HomeInfo { version: Some("2026.11.3".into()), language: Some("zh-Hans".into()), location_name: Some("张家的家".into()) };
        assert_eq!(format!("{info:?}"), "HomeInfo { version: Some(\"2026.11.3\"), language: Some(\"zh-Hans\"), location_name: true }");
        assert_eq!(format!("{:?}", HomeInfo::default()), "HomeInfo { version: None, language: None, location_name: false }");
    }

    /// The kinds of a failure on the wire and in a sentence; an error with a detail adds it, a
    /// blank detail adds nothing.
    #[test]
    fn failures_read_by_kind_and_keep_a_detail() {
        let wire: Vec<String> = HomeFailure::ALL.iter().map(|failure| serde_json::to_string(failure).unwrap()).collect();
        assert_eq!(wire, [r#""unreachable""#, r#""timeout""#, r#""tls""#, r#""not_home_assistant""#, r#""auth""#, r#""pipeline_not_found""#, r#""protocol""#]);
        for failure in HomeFailure::ALL {
            assert_eq!(serde_json::from_str::<HomeFailure>(&serde_json::to_string(&failure).unwrap()).unwrap(), failure);
            assert_eq!(HomeError::new(failure).to_string(), failure.text());
        }
        let texts: std::collections::HashSet<&str> = HomeFailure::ALL.iter().map(|failure| failure.text()).collect();
        assert_eq!(texts.len(), HomeFailure::ALL.len(), "each kind reads differently");
        let refused = HomeError::new(HomeFailure::Auth).with_detail("auth_invalid");
        assert_eq!(refused.to_string(), "Home Assistant 拒绝了令牌：auth_invalid");
        assert_eq!(HomeError::new(HomeFailure::Timeout).with_detail("  "), HomeError::new(HomeFailure::Timeout), "a blank detail adds nothing");
        let boxed: Box<dyn std::error::Error> = Box::new(refused);
        assert!(boxed.source().is_none());
    }

    /// The address rule (docs/dictation.md §36): http(s) with a host and nothing else; plain http
    /// only to the local network, `https` anywhere.
    #[test]
    fn a_home_address_is_https_or_on_the_local_network() {
        for good in [
            "http://192.168.1.20:8123",
            "http://10.0.0.5:8123/",
            "http://172.16.0.9:8123",
            "http://127.0.0.1:8123",
            "http://localhost:8123",
            "http://[fd00::20]:8123",
            "http://[fe80::1]:8123",
            "http://169.254.3.4:8123",
            "https://ha.example.com",
            "https://ha.example.com:8443/",
            "https://192.168.1.20:8123",
            "https://homeassistant.local:8123",
        ] {
            let parsed = check_home_url(good).unwrap_or_else(|e| panic!("{good}: {e}"));
            assert!(matches!(parsed.scheme(), "http" | "https"), "{good}");
        }
        let cases = [
            ("not a url", HomeUrlError::Invalid),
            ("192.168.1.20:8123", HomeUrlError::Invalid),
            ("http://192.168.1.20:99999", HomeUrlError::Invalid),
            ("ws://192.168.1.20:8123", HomeUrlError::Scheme),
            ("wss://ha.example.com", HomeUrlError::Scheme),
            ("ftp://192.168.1.20", HomeUrlError::Scheme),
            ("homeassistant.local:8123", HomeUrlError::Scheme),
            ("http://", HomeUrlError::NoHost),
            ("https://:8123", HomeUrlError::NoHost),
            ("http://user:pass@192.168.1.20:8123", HomeUrlError::Credentials),
            ("https://user@ha.example.com", HomeUrlError::Credentials),
            ("https://ha.example.com/?token=x", HomeUrlError::Query),
            ("http://192.168.1.20:8123/?", HomeUrlError::Query),
            ("https://ha.example.com/#lovelace", HomeUrlError::Fragment),
            ("http://ha.example.com", HomeUrlError::PlainHttp),
            ("http://homeassistant.local:8123", HomeUrlError::PlainHttp),
            ("http://8.8.8.8", HomeUrlError::PlainHttp),
            ("http://0.0.0.0:8123", HomeUrlError::PlainHttp),
            ("http://[2001:db8::1]:8123", HomeUrlError::PlainHttp),
        ];
        for (text, error) in cases {
            assert_eq!(check_home_url(text).unwrap_err(), error, "{text}");
        }
        assert_eq!(HomeUrlError::PlainHttp.to_string(), "只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https");
        for error in cases.iter().map(|(_, error)| *error) {
            assert!(!error.to_string().is_empty(), "{error:?}");
        }
    }

    /// The deadlines of docs/dictation.md §36 as they were decided.
    #[test]
    fn the_deadlines_are_the_ones_decided() {
        let secs = [
            HOME_CONNECT_DEADLINE,
            HOME_AUTH_DEADLINE,
            HOME_CONFIG_DEADLINE,
            HOME_LIST_DEADLINE,
            HOME_NAMES_DEADLINE,
            HOME_INTENT_DEADLINE,
            HOME_DEADLINE,
            HOME_PROBE_WAIT,
        ]
        .map(|deadline| deadline.as_secs());
        assert_eq!(secs, [5, 5, 5, 10, 30, 30, 45, 20]);
        assert_eq!(HomeInfo::default().version, None);
    }

    /// The conversation of an answer is carried on for five minutes.
    #[test]
    fn a_conversation_is_carried_on_for_five_minutes() {
        assert_eq!(HOME_CONVERSATION_KEEP, Duration::from_secs(300));
    }

    /// A link's `Debug` line is its connection's: no address, no token.
    #[test]
    fn a_link_shows_neither_the_address_nor_the_token() {
        let connection = HomeConnection { url: "http://192.168.1.20:8123".into(), token: "eyJ.secret".into(), pipeline: None };
        let link = HomeLink { port: Arc::new(crate::dictation::fakes::FakeHome::action_done("好")), connection };
        let shown = format!("{link:?}");
        assert_eq!(shown, "HomeLink { connection: HomeConnection { token: true, pipeline: false, .. }, .. }");
    }

    /// A pipeline id is trimmed, blank is none, and a name or an over-long id is refused; a token
    /// is trimmed, blank is none, and one with white space inside or past the limit is refused.
    #[test]
    fn pipelines_and_tokens_are_checked_as_they_are_saved() {
        assert_eq!(check_home_pipeline("  01hx3k9  "), Ok(Some("01hx3k9".into())));
        assert_eq!(check_home_pipeline(" \n "), Ok(None));
        assert_eq!(check_home_pipeline(&"p".repeat(MAX_HOME_PIPELINE_CHARS)), Ok(Some("p".repeat(MAX_HOME_PIPELINE_CHARS))));
        for bad in ["Home Assistant".to_owned(), "01hx\t3k".to_owned(), "01hx\u{7}".to_owned(), "p".repeat(MAX_HOME_PIPELINE_CHARS + 1)] {
            assert_eq!(check_home_pipeline(&bad), Err(HomePipelineError), "{bad:?}");
        }
        assert_eq!(HomePipelineError.to_string(), "管线 ID 无效：最多 64 个字符，不含空格");
        assert_eq!(check_home_token(" eyJhbGciOiJIUzI1NiJ9.e30.sig\n"), Ok(Some("eyJhbGciOiJIUzI1NiJ9.e30.sig".into())));
        assert_eq!(check_home_token("   "), Ok(None));
        assert_eq!(check_home_token(&"t".repeat(MAX_HOME_TOKEN_BYTES)).map(|t| t.map(|t| t.len())), Ok(Some(MAX_HOME_TOKEN_BYTES)));
        for bad in ["eyJ abc".to_owned(), "eyJ\u{0}".to_owned(), "t".repeat(MAX_HOME_TOKEN_BYTES + 1)] {
            assert_eq!(check_home_token(&bad), Err(HomeTokenError), "{bad:?}");
        }
        assert!(!HomeTokenError.to_string().is_empty());
    }

    /// The probe's answer on the wire, tagged by `result`: the version and the time, or the reason
    /// in snake case with what the client saw; every request failure keeps its kind, and an address
    /// that cannot be used says whether it was plain http off the local network.
    #[test]
    fn a_probe_answers_by_kind_with_what_the_client_saw() {
        let ok = HomeProbeOutcome::Ok { version: Some("2026.11.3".into()), latency_ms: 120 };
        let json = serde_json::to_string(&ok).unwrap();
        assert_eq!(json, r#"{"result":"ok","version":"2026.11.3","latency_ms":120}"#);
        assert_eq!(serde_json::from_str::<HomeProbeOutcome>(&json).unwrap(), ok);
        let bare = HomeProbeOutcome::Ok { version: None, latency_ms: 5 };
        assert_eq!(serde_json::to_string(&bare).unwrap(), r#"{"result":"ok","latency_ms":5}"#);
        let refused: HomeProbeOutcome = HomeError::new(HomeFailure::Auth).with_detail("auth_invalid").into();
        let json = serde_json::to_string(&refused).unwrap();
        assert_eq!(json, r#"{"result":"failed","reason":"auth","detail":"auth_invalid"}"#);
        assert_eq!(serde_json::from_str::<HomeProbeOutcome>(&json).unwrap(), refused);
        assert_eq!(
            serde_json::to_string(&HomeProbeOutcome::refused(HomeProbeFailure::TokenMissing)).unwrap(),
            r#"{"result":"failed","reason":"token_missing"}"#
        );
        let kinds: Vec<HomeProbeFailure> = HomeFailure::ALL.into_iter().map(HomeProbeFailure::from).collect();
        let wire: Vec<String> = kinds.iter().map(|kind| serde_json::to_string(kind).unwrap()).collect();
        let failures: Vec<String> = HomeFailure::ALL.iter().map(|failure| serde_json::to_string(failure).unwrap()).collect();
        assert_eq!(wire, failures, "a request failure reads as its own kind");
        for (error, reason) in [
            (HomeUrlError::PlainHttp, HomeProbeFailure::PlainHttp),
            (HomeUrlError::Invalid, HomeProbeFailure::InvalidUrl),
            (HomeUrlError::Scheme, HomeProbeFailure::InvalidUrl),
            (HomeUrlError::NoHost, HomeProbeFailure::InvalidUrl),
            (HomeUrlError::Credentials, HomeProbeFailure::InvalidUrl),
            (HomeUrlError::Query, HomeProbeFailure::InvalidUrl),
            (HomeUrlError::Fragment, HomeProbeFailure::InvalidUrl),
        ] {
            assert_eq!(HomeProbeFailure::from(error), reason, "{error:?}");
        }
        for (reason, wire) in [
            (HomeProbeFailure::Unsupported, "unsupported"),
            (HomeProbeFailure::UrlMissing, "url_missing"),
            (HomeProbeFailure::InvalidUrl, "invalid_url"),
            (HomeProbeFailure::PlainHttp, "plain_http"),
            (HomeProbeFailure::InvalidPipeline, "invalid_pipeline"),
            (HomeProbeFailure::InvalidToken, "invalid_token"),
        ] {
            assert_eq!(serde_json::to_string(&reason).unwrap(), format!("\"{wire}\""));
        }
    }
}

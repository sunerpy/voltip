//! The home take's Home Assistant client (docs/dictation.md §36): [`HomeClient`], the core's
//! [`HomeAssistant`] port over Home Assistant's WebSocket API. Every call opens a connection of its
//! own to `/api/websocket`, signs in with the user's long-lived access token and closes the
//! connection when it is done:
//!
//! * [`HomeAssistant::probe`] reads `get_config` (the settings' 测试连接);
//! * [`HomeAssistant::run_intent`] runs `assist_pipeline/run` from the `intent` stage to the
//!   `intent` stage and reads its `intent-end` event — once signed in, it first asks the take
//!   whether the command may still go out, and sends nothing when it was cancelled meanwhile;
//! * [`HomeAssistant::names`] reads the area, device and entity registries
//!   (`config/area_registry/list`, `config/device_registry/list`, `config/entity_registry/list`) and
//!   the entities' aliases, which only `config/entity_registry/get_entries` gives. None of these
//!   needs an administrator (Home Assistant 2026.11.3).
//!
//! An address on the local network ([`voltip_net::on_local_network`]) is dialled directly, never
//! through a proxy: the token travels on that connection. Any other address follows the proxy plan
//! and must be `https` (`wss`); plain `http` to it is refused before anything is dialled
//! ([`check_home_url`]). Each step ends at its deadline ([`Deadlines`]); a failure says why by kind
//! ([`HomeFailure`]), with what the client saw in a few words that never name the host. The token
//! is in the `auth` message and nowhere else. No log line carries the token, the host, the command,
//! Home Assistant's answer or a name: the log records the steps, how they ended and how long they
//! took. What Home Assistant sends is untrusted text: its answer is bounded before it reaches the
//! result card.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::time::{Instant, timeout_at};
use tokio_tungstenite::tungstenite::{self, Message, Utf8Bytes};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use url::Url;
use voltip_core::home::{
    HOME_AUTH_DEADLINE, HOME_CONFIG_DEADLINE, HOME_CONNECT_DEADLINE, HOME_INTENT_DEADLINE, HOME_LIST_DEADLINE, HOME_NAMES_DEADLINE, HomeAnswer, HomeAnswerKind,
    HomeArea, HomeAssistant, HomeConnection, HomeDevice, HomeEntity, HomeError, HomeFailure, HomeInfo, HomeNames, HomeOutcome, HomeRequest, HomeRun,
    HomeTarget, check_home_url,
};
use voltip_net::{ConnectError, Network};

/// Home Assistant's WebSocket API, under its address.
pub const WEBSOCKET_PATH: &str = "/api/websocket";
/// The most characters of Home Assistant's sentence (`speech.plain.speech`) the answer keeps; the
/// rest is cut. Its words are untrusted and go to the result card.
pub const MAX_SPEECH_CHARS: usize = 4000;
/// The most characters of a name Home Assistant gives (a target's, the home's) the client keeps.
pub const MAX_NAME_CHARS: usize = 200;
/// The most targets the answer keeps of each list (`data.success`, `data.failed`): far more than
/// a house has lights, far fewer than a peer that floods the card could send.
pub const MAX_TARGETS: usize = 500;
/// The longest conversation id carried on to the next take; a longer one, or one with white space
/// or a control character, is dropped (Home Assistant's are 26-character ULIDs).
pub const MAX_CONVERSATION_ID_CHARS: usize = 128;
/// The entities whose aliases one `config/entity_registry/get_entries` asks for: an answer of a
/// few hundred kilobytes, well inside Home Assistant's and the WebSocket's message limits.
pub const ALIAS_BATCH: usize = 500;
/// How long closing a connection may take: a close frame, so that Home Assistant logs a closed
/// connection instead of an error, without waiting on a peer that does not read it.
const CLOSE_WAIT: Duration = Duration::from_secs(1);

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// How long each step may take (docs/dictation.md §36, 10b). The default is the core's deadlines;
/// tests set shorter ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Deadlines {
    /// TCP (through the proxy, when the plan has one), TLS and the WebSocket handshake
    /// ([`HOME_CONNECT_DEADLINE`]).
    pub connect: Duration,
    /// From the handshake to `auth_ok` ([`HOME_AUTH_DEADLINE`]).
    pub auth: Duration,
    /// `get_config` ([`HOME_CONFIG_DEADLINE`]).
    pub config: Duration,
    /// One registry list, or one batch of aliases ([`HOME_LIST_DEADLINE`]).
    pub list: Duration,
    /// The whole name sync, the connection included ([`HOME_NAMES_DEADLINE`]).
    pub names: Duration,
    /// `assist_pipeline/run`, from the request to its `intent-end` ([`HOME_INTENT_DEADLINE`]).
    pub intent: Duration,
}

impl Default for Deadlines {
    fn default() -> Self {
        Self {
            connect: HOME_CONNECT_DEADLINE,
            auth: HOME_AUTH_DEADLINE,
            config: HOME_CONFIG_DEADLINE,
            list: HOME_LIST_DEADLINE,
            names: HOME_NAMES_DEADLINE,
            intent: HOME_INTENT_DEADLINE,
        }
    }
}

/// The user's Home Assistant over its WebSocket API (docs/dictation.md §36): the desktop shell's
/// [`HomeAssistant`]. It keeps no connection: every call opens one, through `network`'s proxy plan
/// or, on the local network, directly. `Debug` shows the deadlines only.
pub struct HomeClient {
    network: Arc<Network>,
    deadlines: Deadlines,
}

impl HomeClient {
    /// A client whose connections follow `network`'s plan, with §36's deadlines.
    pub fn new(network: Arc<Network>) -> Self {
        Self { network, deadlines: Deadlines::default() }
    }

    /// `self` with other deadlines (tests: short ones).
    pub fn with_deadlines(self, deadlines: Deadlines) -> Self {
        Self { deadlines, ..self }
    }

    /// The deadlines in force.
    pub fn deadlines(&self) -> Deadlines {
        self.deadlines
    }

    /// Connect to `connection`'s Home Assistant and sign in, each step within its deadline and
    /// before `end`.
    async fn open(&self, connection: &HomeConnection, end: Option<Instant>) -> Result<Session, Failed> {
        let target = target(&connection.url).map_err(at(Stage::Address))?;
        let started = Instant::now();
        let socket = self.handshake(&target, until(self.deadlines.connect, end)).await?;
        tracing::debug!(stage = Stage::Connect.name(), direct = target.direct, secure = target.secure, ms = elapsed_ms(started), "home assistant connected");
        let mut session = Session { socket, next_id: 1 };
        let started = Instant::now();
        if let Err(failed) = session.authenticate(&connection.token, until(self.deadlines.auth, end)).await {
            session.close(end).await;
            return Err(failed);
        }
        tracing::debug!(stage = Stage::Auth.name(), ms = elapsed_ms(started), "home assistant signed in");
        Ok(session)
    }

    /// The TCP stream to `target` (directly on the local network, else as the plan says), then TLS
    /// for `wss` and the WebSocket handshake, by `deadline`.
    async fn handshake(&self, target: &Target, deadline: Instant) -> Result<Socket, Failed> {
        let wait = deadline.saturating_duration_since(Instant::now());
        let tcp = if target.direct { self.network.connect_direct(&target.socket, wait).await } else { self.network.connect(&target.socket, wait).await };
        let tcp = tcp.map_err(connect_failure)?;
        match timeout_at(deadline, tokio_tungstenite::client_async_tls_with_config(target.socket.as_str(), tcp, None, None)).await {
            Ok(Ok((socket, _))) => Ok(socket),
            Ok(Err(error)) => Err(Failed { stage: Stage::Connect, error: handshake_failure(error) }),
            Err(_) => Err(timed_out(Stage::Connect)),
        }
    }

    /// [`HomeAssistant::probe`]: `get_config`.
    async fn read_config(&self, connection: &HomeConnection) -> Result<HomeInfo, Failed> {
        let mut session = self.open(connection, None).await?;
        let info = session.read(Stage::Config, command(Stage::Config), until(self.deadlines.config, None), info_of).await;
        session.close(None).await;
        info
    }

    /// [`HomeAssistant::run_intent`]: the pipeline's answer, timed from `started` to `intent-end`.
    /// Once signed in, and right before the command goes out, `may_send` is asked once: `false`
    /// closes the connection with nothing sent (the take was cancelled meanwhile).
    async fn intent(
        &self,
        connection: &HomeConnection,
        request: &HomeRequest,
        may_send: &(dyn Fn() -> bool + Send + Sync),
        started: Instant,
    ) -> Result<HomeRun, Failed> {
        let mut session = self.open(connection, None).await?;
        if !may_send() {
            session.close(None).await;
            tracing::debug!(stage = Stage::Intent.name(), ms = elapsed_ms(started), "home assistant command called off before it went out");
            return Ok(HomeRun::Cancelled);
        }
        let output = session.run(request, until(self.deadlines.intent, None)).await;
        let latency_ms = elapsed_ms(started);
        session.close(None).await;
        let outcome = outcome_of(&output?, latency_ms).map_err(at(Stage::Intent))?;
        tracing::debug!(
            stage = Stage::Intent.name(),
            kind = outcome.answer.kind.as_str(),
            speech = outcome.answer.speech.is_some(),
            success = outcome.answer.success.len(),
            failed = outcome.answer.failed.len(),
            conversation = outcome.conversation_id.is_some(),
            ms = latency_ms,
            "home assistant answered the command"
        );
        Ok(HomeRun::Answered(outcome))
    }

    /// [`HomeAssistant::names`]: the three registries and the entities' aliases, all by `end`.
    async fn read_names(&self, connection: &HomeConnection, end: Instant) -> Result<HomeNames, Failed> {
        let mut session = self.open(connection, Some(end)).await?;
        let names = self.lists(&mut session, Some(end)).await;
        session.close(Some(end)).await;
        names
    }

    /// The registries one after another, each within the list deadline, all by `end`; the aliases
    /// in batches of [`ALIAS_BATCH`] entities.
    async fn lists(&self, session: &mut Session, end: Option<Instant>) -> Result<HomeNames, Failed> {
        let deadline = || until(self.deadlines.list, end);
        let areas = session.read(Stage::Areas, command(Stage::Areas), deadline(), areas_of).await?;
        let devices = session.read(Stage::Devices, command(Stage::Devices), deadline(), devices_of).await?;
        let mut entities = session.read(Stage::Entities, command(Stage::Entities), deadline(), entities_of).await?;
        for batch in entities.chunks_mut(ALIAS_BATCH) {
            let ids: Vec<&str> = batch.iter().map(|(id, _)| id.as_str()).collect();
            let body = json!({ "type": Stage::Aliases.name(), "entity_ids": ids });
            let aliases = session.read(Stage::Aliases, body, deadline(), aliases_of).await?;
            for (id, entity) in batch.iter_mut() {
                entity.aliases = aliases.get(id.as_str()).cloned().unwrap_or_default();
            }
        }
        tracing::debug!(areas = areas.len(), devices = devices.len(), entities = entities.len(), "home assistant names read");
        Ok(HomeNames { areas, devices, entities: entities.into_iter().map(|(_, entity)| entity).collect() })
    }
}

impl std::fmt::Debug for HomeClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Not the network: its Debug may show a proxy's address.
        f.debug_struct("HomeClient").field("deadlines", &self.deadlines).finish_non_exhaustive()
    }
}

#[async_trait]
impl HomeAssistant for HomeClient {
    async fn probe(&self, connection: &HomeConnection) -> Result<HomeInfo, HomeError> {
        let started = Instant::now();
        let result = self.read_config(connection).await;
        finish("probe", started, result)
    }

    async fn run_intent(&self, connection: &HomeConnection, request: &HomeRequest, may_send: &(dyn Fn() -> bool + Send + Sync)) -> Result<HomeRun, HomeError> {
        let started = Instant::now();
        let result = self.intent(connection, request, may_send, started).await;
        finish("run_intent", started, result)
    }

    async fn names(&self, connection: &HomeConnection) -> Result<HomeNames, HomeError> {
        let started = Instant::now();
        let result = self.read_names(connection, started + self.deadlines.names).await;
        finish("names", started, result)
    }
}

/// The steps of a call, by the name the log and a timeout's detail give them: Home Assistant's own
/// command names for the commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    Address,
    Connect,
    Auth,
    Config,
    Areas,
    Devices,
    Entities,
    Aliases,
    Intent,
}

impl Stage {
    fn name(self) -> &'static str {
        match self {
            Self::Address => "address",
            Self::Connect => "connect",
            Self::Auth => "auth",
            Self::Config => "get_config",
            Self::Areas => "config/area_registry/list",
            Self::Devices => "config/device_registry/list",
            Self::Entities => "config/entity_registry/list",
            Self::Aliases => "config/entity_registry/get_entries",
            Self::Intent => "assist_pipeline/run",
        }
    }
}

/// A call that failed at `stage`.
#[derive(Debug)]
struct Failed {
    stage: Stage,
    error: HomeError,
}

/// A failure at `stage`.
fn at(stage: Stage) -> impl FnOnce(HomeError) -> Failed {
    move |error| Failed { stage, error }
}

/// `stage` ran past its deadline: a timeout that names the step.
fn timed_out(stage: Stage) -> Failed {
    Failed { stage, error: failure(HomeFailure::Timeout, stage.name()) }
}

/// A failure of `kind`, with what the client saw.
fn failure(kind: HomeFailure, detail: impl Into<String>) -> HomeError {
    HomeError::new(kind).with_detail(detail)
}

/// The connection went away before the answer.
fn closed() -> HomeError {
    failure(HomeFailure::Unreachable, "connection closed")
}

/// The call's end in the log — the call, the step that failed, how and how long it took; never the
/// host, the token, the command, the answer or a name — and its result for the port.
fn finish<T>(call: &'static str, started: Instant, result: Result<T, Failed>) -> Result<T, HomeError> {
    let ms = elapsed_ms(started);
    result.inspect(|_| tracing::debug!(call, ms, "home assistant call done")).map_err(|Failed { stage, error }| {
        let detail = error.detail.as_deref().unwrap_or_default();
        tracing::info!(call, stage = stage.name(), failure = ?error.failure, detail, ms, "home assistant call failed");
        error
    })
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// `step` from now, and no later than `end`.
fn until(step: Duration, end: Option<Instant>) -> Instant {
    let at = Instant::now() + step;
    end.map_or(at, |end| at.min(end))
}

/// Where a connection goes: the WebSocket's URL, whether it is dialled directly (the local network)
/// and whether it runs over TLS.
#[derive(Debug, PartialEq, Eq)]
struct Target {
    socket: Url,
    direct: bool,
    secure: bool,
}

/// The WebSocket of the Home Assistant at `url` (docs/dictation.md §36): `ws://…/api/websocket` for
/// `http`, which the address rule allows on the local network only, `wss://` for `https`. An
/// address on the local network is dialled directly. An address that cannot be Home Assistant's is
/// refused with the rule's reason — before anything is dialled, so the token never leaves for a
/// host off the local network in the clear.
fn target(url: &str) -> Result<Target, HomeError> {
    let address = check_home_url(url).map_err(|e| failure(HomeFailure::Unreachable, e.to_string()))?;
    let direct = address.host().is_some_and(|host| voltip_net::on_local_network(&host));
    let secure = address.scheme() == "https";
    let mut socket = address.clone();
    // http(s) to ws(s): special schemes both, which the url crate always lets change into each other.
    let _ = socket.set_scheme(if secure { "wss" } else { "ws" });
    socket.set_path(&format!("{}{WEBSOCKET_PATH}", address.path().trim_end_matches('/')));
    Ok(Target { socket, direct, secure })
}

/// One connection to Home Assistant, signed in.
struct Session {
    socket: Socket,
    /// The id of the next command.
    next_id: u64,
}

impl Session {
    /// Home Assistant's sign-in: `auth_required`, the token in an `auth` message, `auth_ok`. A first
    /// message other than `auth_required` is not Home Assistant's API; `auth_invalid` is a refused
    /// token. One attempt only: Home Assistant bans an address after too many failed sign-ins.
    async fn authenticate(&mut self, token: &str, deadline: Instant) -> Result<(), Failed> {
        let stage = Stage::Auth;
        let first = self.receive_text(stage, deadline).await?;
        if serde_json::from_str::<Value>(first.as_str()).ok().as_ref().and_then(kind) != Some("auth_required") {
            return Err(Failed { stage, error: failure(HomeFailure::NotHomeAssistant, "no auth_required") });
        }
        // The token goes in this message and in nothing else the client sends.
        self.send(stage, &json!({ "type": "auth", "access_token": token }), deadline).await?;
        let answer = self.receive(stage, deadline).await?;
        match kind(&answer) {
            Some("auth_ok") => Ok(()),
            Some("auth_invalid") => Err(Failed { stage, error: failure(HomeFailure::Auth, "auth_invalid") }),
            _ => Err(Failed { stage, error: failure(HomeFailure::Protocol, "unexpected answer") }),
        }
    }

    /// The command `body` (with `type`) and its result, read by `parse`, by `deadline`.
    async fn read<T>(&mut self, stage: Stage, body: Value, deadline: Instant, parse: fn(&Value) -> Result<T, HomeError>) -> Result<T, Failed> {
        let started = Instant::now();
        let id = self.send_command(stage, body, deadline).await?;
        let result = self.result(stage, id, deadline).await?;
        let read = parse(&result).map_err(at(stage))?;
        tracing::debug!(stage = stage.name(), ms = elapsed_ms(started), "home assistant answered");
        Ok(read)
    }

    /// `assist_pipeline/run` from the `intent` stage to the `intent` stage for `request`, and the
    /// `intent_output` of its `intent-end`, by `deadline`. A missing pipeline is refused in the
    /// command's result; the run's own failures come as an `error` event.
    async fn run(&mut self, request: &HomeRequest, deadline: Instant) -> Result<Value, Failed> {
        let stage = Stage::Intent;
        let mut body = json!({ "type": stage.name(), "start_stage": "intent", "end_stage": "intent", "input": { "text": request.text } });
        if let Some(pipeline) = &request.pipeline {
            body["pipeline"] = json!(pipeline);
        }
        if let Some(conversation) = &request.conversation_id {
            body["conversation_id"] = json!(conversation);
        }
        let id = self.send_command(stage, body, deadline).await?;
        self.result(stage, id, deadline).await?;
        loop {
            let mut message = self.receive(stage, deadline).await?;
            let ours = message.get("id").and_then(Value::as_u64) == Some(id);
            match (ours, message.pointer("/event/type").and_then(Value::as_str)) {
                (true, Some("intent-end")) => return Ok(message.pointer_mut("/event/data/intent_output").map(Value::take).unwrap_or_default()),
                (true, Some("error")) => return Err(Failed { stage, error: refusal(message.pointer("/event/data/code")) }),
                (true, Some("run-end")) => return Err(Failed { stage, error: failure(HomeFailure::Protocol, "no intent-end") }),
                _ => {}
            }
        }
    }

    /// Send `body` as the next command; its id.
    async fn send_command(&mut self, stage: Stage, mut body: Value, deadline: Instant) -> Result<u64, Failed> {
        let id = self.next_id;
        self.next_id += 1;
        body["id"] = json!(id);
        self.send(stage, &body, deadline).await?;
        Ok(id)
    }

    /// The result of command `id`: its `result`, or Home Assistant's refusal by its code.
    async fn result(&mut self, stage: Stage, id: u64, deadline: Instant) -> Result<Value, Failed> {
        loop {
            let mut message = self.receive(stage, deadline).await?;
            if message.get("id").and_then(Value::as_u64) == Some(id) && kind(&message) == Some("result") {
                return match message.get("success").and_then(Value::as_bool) {
                    Some(true) => Ok(message.get_mut("result").map(Value::take).unwrap_or_default()),
                    _ => Err(Failed { stage, error: refusal(message.pointer("/error/code")) }),
                };
            }
        }
    }

    async fn send(&mut self, stage: Stage, body: &Value, deadline: Instant) -> Result<(), Failed> {
        let sent = timeout_at(deadline, self.socket.send(Message::text(body.to_string()))).await.map_err(|_| timed_out(stage))?;
        sent.map_err(|e| Failed { stage, error: stream_failure(e) })
    }

    /// The next message, as JSON.
    async fn receive(&mut self, stage: Stage, deadline: Instant) -> Result<Value, Failed> {
        let text = self.receive_text(stage, deadline).await?;
        serde_json::from_str(text.as_str()).map_err(|_| Failed { stage, error: failure(HomeFailure::Protocol, "not json") })
    }

    /// The next text message; pings (answered by the socket itself) and the like are passed over.
    async fn receive_text(&mut self, stage: Stage, deadline: Instant) -> Result<Utf8Bytes, Failed> {
        loop {
            match timeout_at(deadline, self.socket.next()).await.map_err(|_| timed_out(stage))? {
                Some(Ok(Message::Text(text))) => return Ok(text),
                Some(Ok(Message::Close(_))) | None => return Err(Failed { stage, error: closed() }),
                Some(Ok(_)) => {}
                Some(Err(error)) => return Err(Failed { stage, error: stream_failure(error) }),
            }
        }
    }

    /// Send a close frame, waiting at most [`CLOSE_WAIT`] and not past `end`: the call's own
    /// deadline bounds its close too.
    async fn close(mut self, end: Option<Instant>) {
        let _ = timeout_at(until(CLOSE_WAIT, end), self.socket.close(None)).await;
    }
}

/// A message's `type`.
fn kind(message: &Value) -> Option<&str> {
    message.get("type").and_then(Value::as_str)
}

/// The command `stage` names, with nothing else in it.
fn command(stage: Stage) -> Value {
    json!({ "type": stage.name() })
}

/// The TCP stream could not be opened: the name, the address, the proxy, or the deadline.
fn connect_failure(error: ConnectError) -> Failed {
    let error = match error {
        ConnectError::Timeout(_) => return timed_out(Stage::Connect),
        // `NoHost` cannot happen: the address rule wants a host, and ws(s) has a known port.
        ConnectError::Resolve(_) | ConnectError::NoHost => failure(HomeFailure::Unreachable, "dns"),
        ConnectError::Direct(io) => io_failure(&io),
        ConnectError::Proxy(_) | ConnectError::Unsupported(_) => failure(HomeFailure::Unreachable, "proxy"),
    };
    Failed { stage: Stage::Connect, error }
}

/// The TLS or the WebSocket handshake failed: an HTTP answer instead of the upgrade is something
/// else at the address; rustls' errors come as I/O errors.
fn handshake_failure(error: tungstenite::Error) -> HomeError {
    use tungstenite::Error as Ws;
    match error {
        Ws::Http(response) => failure(HomeFailure::NotHomeAssistant, format!("HTTP {}", response.status().as_u16())),
        Ws::Io(io) => io_failure(&io),
        Ws::Tls(_) => HomeError::new(HomeFailure::Tls),
        _ => failure(HomeFailure::NotHomeAssistant, "handshake"),
    }
}

/// A connection that broke while it was in use.
fn stream_failure(error: tungstenite::Error) -> HomeError {
    use tungstenite::Error as Ws;
    use tungstenite::error::ProtocolError;
    match error {
        Ws::ConnectionClosed | Ws::AlreadyClosed | Ws::Protocol(ProtocolError::ResetWithoutClosingHandshake) => closed(),
        Ws::Io(io) => io_failure(&io),
        _ => failure(HomeFailure::Protocol, "websocket"),
    }
}

/// An I/O error: rustls' (the certificate, the handshake) is a TLS failure; any other says how the
/// connection failed, by its kind (never with an address).
fn io_failure(io: &std::io::Error) -> HomeError {
    if io.get_ref().is_some_and(|inner| inner.is::<rustls::Error>()) {
        return HomeError::new(HomeFailure::Tls);
    }
    failure(HomeFailure::Unreachable, io.kind().to_string())
}

/// Home Assistant refused a command or failed a run, by its error `code`: a missing pipeline; a
/// command the token's user may not run (`unauthorized`); its own timeout; anything else is a
/// failure it reports with its code.
fn refusal(code: Option<&Value>) -> HomeError {
    let code = code_of(code);
    match code.as_str() {
        "pipeline-not-found" => HomeError::new(HomeFailure::PipelineNotFound),
        "unauthorized" => failure(HomeFailure::Auth, code),
        "timeout" => failure(HomeFailure::Timeout, code),
        _ => failure(HomeFailure::Protocol, code),
    }
}

/// One of Home Assistant's codes (`no_valid_targets`, `pipeline-not-found`): up to 64 ASCII
/// letters, digits, `_`, `-` and `.`; anything else reads as `unknown`. It goes to the log and the
/// card, so nothing else of the peer's passes.
fn code_of(code: Option<&Value>) -> String {
    code.and_then(Value::as_str)
        .filter(|code| (1..=64).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')))
        .unwrap_or("unknown")
        .to_owned()
}

/// A string Home Assistant gave, trimmed, at most `max_chars` characters; `None` when there is none.
fn text(value: Option<&Value>, max_chars: usize) -> Option<String> {
    let text = value?.as_str()?.trim();
    (!text.is_empty()).then(|| text.chars().take(max_chars).collect())
}

/// `get_config`'s version, language and home name.
fn info_of(config: &Value) -> Result<HomeInfo, HomeError> {
    if !config.is_object() {
        return Err(failure(HomeFailure::Protocol, "unexpected answer"));
    }
    Ok(HomeInfo {
        version: text(config.get("version"), MAX_NAME_CHARS),
        language: text(config.get("language"), MAX_NAME_CHARS),
        location_name: text(config.get("location_name"), MAX_NAME_CHARS),
    })
}

/// An `intent-end`'s `intent_output` (Home Assistant's conversation result) as the answer: the kind
/// (`partial_action_done`, deprecated, is an action done: what failed is in `failed`; a kind this
/// client does not know is `unknown`), the sentence, the targets, whether a reply is expected, and
/// the conversation — every part bounded.
fn outcome_of(output: &Value, latency_ms: u64) -> Result<HomeOutcome, HomeError> {
    let response = output.get("response").filter(|response| response.is_object()).ok_or_else(|| failure(HomeFailure::Protocol, "no response"))?;
    let data = response.get("data");
    let kind = match response.get("response_type").and_then(Value::as_str) {
        Some("action_done" | "partial_action_done") => HomeAnswerKind::ActionDone,
        Some("query_answer") => HomeAnswerKind::QueryAnswer,
        Some("error") => HomeAnswerKind::Error { code: code_of(data.and_then(|data| data.get("code"))) },
        _ => HomeAnswerKind::Unknown,
    };
    let answer = HomeAnswer {
        kind,
        speech: text(response.pointer("/speech/plain/speech"), MAX_SPEECH_CHARS),
        success: targets(data.and_then(|data| data.get("success"))),
        failed: targets(data.and_then(|data| data.get("failed"))),
        continue_conversation: output.get("continue_conversation").and_then(Value::as_bool).unwrap_or(false),
    };
    Ok(HomeOutcome { answer, conversation_id: conversation_of(output.get("conversation_id")), latency_ms })
}

/// The targets of a list (`{name, type, id}`), at most [`MAX_TARGETS`]; one without a name is left
/// out.
fn targets(list: Option<&Value>) -> Vec<HomeTarget> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|target| {
            Some(HomeTarget { name: text(target.get("name"), MAX_NAME_CHARS)?, kind: code_of(target.get("type")), id: text(target.get("id"), MAX_NAME_CHARS) })
        })
        .take(MAX_TARGETS)
        .collect()
}

/// A conversation id to carry on: 1 to [`MAX_CONVERSATION_ID_CHARS`] characters, no white space or
/// control character.
fn conversation_of(id: Option<&Value>) -> Option<String> {
    id.and_then(Value::as_str)
        .filter(|id| (1..=MAX_CONVERSATION_ID_CHARS).contains(&id.chars().count()) && !id.chars().any(|c| c.is_whitespace() || c.is_control()))
        .map(str::to_owned)
}

/// A registry list's entries.
fn items(list: &Value) -> Result<&Vec<Value>, HomeError> {
    list.as_array().ok_or_else(|| failure(HomeFailure::Protocol, "unexpected answer"))
}

/// A field's string, as it is (the term pack trims and checks the names).
fn string(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

/// A field that is set: `disabled_by` or `hidden_by` naming who did it.
fn set(value: Option<&Value>) -> bool {
    value.is_some_and(|value| !value.is_null())
}

/// An entry's aliases; `null` (Home Assistant's computed full name) and anything but a string are
/// left out.
fn aliases(entry: &Value) -> Vec<String> {
    entry.get("aliases").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
}

/// `config/area_registry/list`: each area's name and aliases.
fn areas_of(list: &Value) -> Result<Vec<HomeArea>, HomeError> {
    Ok(items(list)?.iter().map(|area| HomeArea { name: string(area.get("name")).unwrap_or_default(), aliases: aliases(area) }).collect())
}

/// `config/device_registry/list`: each device's names and whether it is disabled.
fn devices_of(list: &Value) -> Result<Vec<HomeDevice>, HomeError> {
    Ok(items(list)?
        .iter()
        .map(|device| HomeDevice {
            name: string(device.get("name")),
            name_by_user: string(device.get("name_by_user")),
            disabled: set(device.get("disabled_by")),
        })
        .collect())
}

/// `config/entity_registry/list`: each entity by its id, without its aliases (the list leaves them
/// out; [`aliases_of`] reads them). An entry without an id is left out.
fn entities_of(list: &Value) -> Result<Vec<(String, HomeEntity)>, HomeError> {
    Ok(items(list)?
        .iter()
        .filter_map(|entity| {
            let id = entity.get("entity_id")?.as_str()?;
            let domain = id.split('.').next().unwrap_or_default().to_owned();
            let entity = HomeEntity {
                domain,
                name: string(entity.get("name")),
                original_name: string(entity.get("original_name")),
                aliases: Vec::new(),
                entity_category: string(entity.get("entity_category")),
                disabled: set(entity.get("disabled_by")),
                hidden: set(entity.get("hidden_by")),
            };
            Some((id.to_owned(), entity))
        })
        .collect())
}

/// `config/entity_registry/get_entries`: each entity's aliases by its id (`null` for an entity
/// that is gone).
fn aliases_of(entries: &Value) -> Result<HashMap<String, Vec<String>>, HomeError> {
    let entries = entries.as_object().ok_or_else(|| failure(HomeFailure::Protocol, "unexpected answer"))?;
    Ok(entries.iter().map(|(id, entry)| (id.clone(), aliases(entry))).collect())
}

#[cfg(test)]
mod tests;

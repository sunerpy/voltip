//! A WebSocket link to the relay: a heartbeat that notices a dead socket, automatic reconnect,
//! and [`RelayLink::reconnect_now`] for the moments a dead socket is likely (docs/pairing.md
//! 「重连」).

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use parking_lot::Mutex;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use voltip_access::TicketSource;
use voltip_protocol::relay::{FEATURE_TICKET, RelayErrorCode, RelayFrame};
use voltip_protocol::{CodecError, ProtocolVersion};

use crate::{ConnectionMachine, ConnectionState, ReconnectPolicy, RelayEndpoint, StateChange, TransportError};

/// Link tunables.
#[derive(Clone, Debug)]
pub struct LinkConfig {
    /// Where to connect.
    pub endpoint: RelayEndpoint,
    /// Sent in `hello`.
    pub client_version: String,
    /// TCP + WebSocket handshake deadline.
    pub connect_timeout: Duration,
    /// `hello` → `hello_ack` deadline.
    pub hello_timeout: Duration,
    /// Backoff between attempts.
    pub reconnect: ReconnectPolicy,
    /// WebSocket ping cadence (liveness).
    pub ping_interval: Duration,
    /// Time allowed for a pong before the socket is declared dead.
    pub pong_timeout: Duration,
    /// After [`RelayLink::reconnect_now`]: time allowed for the pong of the ping it sends at once.
    pub probe_timeout: Duration,
    /// The wait before trying again once the relay said this version is below its minimum
    /// ([`FailureKind::TooOld`], docs/pairing.md 「最低版本」): only an update helps, so the link does
    /// not knock every few seconds. [`RelayLink::reconnect_now`] still tries at once.
    pub too_old_retry: Duration,
    /// Tests only: the writer takes this shared before it writes a frame, so a test that holds it
    /// exclusively keeps the queued frames waiting (docs/dictation.md §20.8, frames of an ended
    /// session left in the queue).
    pub write_gate: Option<std::sync::Arc<tokio::sync::RwLock<()>>>,
    /// The proxy plan the connection follows (docs/dictation.md §24): each attempt asks it again.
    pub network: voltip_net::NetworkRef,
    /// The device's tickets (docs/pairing.md 「设备票据」): set only for the build's own relay,
    /// never for one the user entered. A relay that lists `ticket` in `hello_ack` is sent the
    /// current one, and every new one after.
    pub ticket: Option<std::sync::Arc<dyn TicketSource>>,
    /// How long a connection waits for a ticket when there is none yet, before it goes on
    /// without one.
    pub ticket_wait: Duration,
}

impl LinkConfig {
    /// Sensible defaults for `endpoint`.
    pub fn new(endpoint: RelayEndpoint) -> Self {
        Self {
            endpoint,
            client_version: format!("voltip/{}", env!("CARGO_PKG_VERSION")),
            connect_timeout: Duration::from_secs(8),
            hello_timeout: Duration::from_secs(5),
            reconnect: ReconnectPolicy::default(),
            // A dead socket is noticed within 25 s at most; `reconnect_now` checks at once.
            ping_interval: Duration::from_secs(15),
            pong_timeout: Duration::from_secs(10),
            probe_timeout: Duration::from_secs(5),
            too_old_retry: Duration::from_secs(30 * 60),
            write_gate: None,
            network: voltip_net::NetworkRef::default(),
            ticket: None,
            ticket_wait: Duration::from_secs(5),
        }
    }
}

/// The WebSocket to `config.endpoint`: a TCP stream through the proxy the plan picks (direct when
/// it picks none), then TLS and the handshake on it, as `connect_async` would run them.
async fn open_socket(config: &LinkConfig) -> Result<Socket, OpenError> {
    let url = config.endpoint.url();
    let stream = config.network.connect(url, config.connect_timeout).await.map_err(OpenError::Connect)?;
    let (ws, _) = tokio_tungstenite::client_async_tls_with_config(url.as_str(), stream, None, None).await.map_err(OpenError::Handshake)?;
    Ok(ws)
}

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Why [`open_socket`] failed.
#[derive(Debug, thiserror::Error)]
enum OpenError {
    #[error("{0}")]
    Connect(voltip_net::ConnectError),
    #[error("{0}")]
    Handshake(tokio_tungstenite::tungstenite::Error),
}

/// What kind of failure a connection to the relay met: what the apps tell the user while it is not
/// connected (docs/pairing.md 「重连」; issue #193: the phone said only 「尚未连上中继」).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    /// Nothing answered in time: connecting, or the relay's `hello_ack`.
    Timeout,
    /// The relay's name did not resolve (often: no network at all).
    Dns,
    /// The address refused the connection.
    Refused,
    /// This device has no route to the relay.
    Unreachable,
    /// The TLS handshake failed or was cut short.
    Tls,
    /// The address answered, but not as a Voltip relay (a refused WebSocket upgrade).
    NotRelay,
    /// The proxy could not reach the relay.
    Proxy,
    /// The relay does not speak this app's protocol version.
    Version,
    /// This app's version is below the relay's minimum (`LinkFailure::min_version` names it): it
    /// may not pair or reconnect until it is updated (docs/pairing.md 「最低版本」).
    TooOld,
    /// The relay serves only verified devices and this one has no valid ticket (docs/pairing.md
    /// 「设备票据」): a new ticket is asked for and the link tries again.
    Ticket,
    /// The connection was up and went down.
    Lost,
    /// Anything else.
    #[default]
    Other,
}

/// A failed attempt or a lost connection: its kind, and the transport's own words. The words can
/// quote the endpoint, so whoever shows them decides whether they may (the build's own relay is a
/// build secret).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkFailure {
    /// What kind of failure.
    pub kind: FailureKind,
    /// The error as the transport has it.
    pub detail: String,
    /// The lowest version the relay serves, with [`FailureKind::TooOld`].
    pub min_version: Option<String>,
}

impl LinkFailure {
    fn new(kind: FailureKind, detail: impl Into<String>) -> Self {
        Self { kind, detail: detail.into(), min_version: None }
    }

    /// The relay's refusal `code` (`min_version` with `client_too_old`). The version reaches the UI,
    /// so only a plain `x.y.z` is kept: a relay the user typed in could send anything.
    fn refused(code: voltip_protocol::relay::RelayErrorCode, min_version: Option<String>, detail: String) -> Self {
        let kind = refusal_kind(code);
        let min_version = min_version.filter(|v| kind == FailureKind::TooOld && is_plain_version(v));
        Self { kind, detail, min_version }
    }

    /// Opening the socket failed (`connect: …`).
    fn opening(error: &OpenError) -> Self {
        Self::new(error.kind(), format!("connect: {error}"))
    }
}

/// A failed connection inside the link: what its owner is told, and what the log says of it. The
/// owner's words can quote the endpoint and what the relay sent, the log's never do.
#[derive(Debug)]
struct Failure {
    told: LinkFailure,
    logged: String,
}

impl Failure {
    /// A failure whose words are the link's own or the socket's.
    fn new(kind: FailureKind, detail: impl Into<String>) -> Self {
        LinkFailure::new(kind, detail).into()
    }

    /// Opening the socket failed. A certificate that is not accepted names the host it was asked
    /// for and the hosts it is for; the log keeps what is wrong with it.
    fn opening(error: &OpenError) -> Self {
        let told = LinkFailure::opening(error);
        let logged = match certificate_error(error) {
            Some(refused) => format!("connect: the relay's certificate is not accepted: {}", variant(refused)),
            None => told.detail.clone(),
        };
        Self { told, logged }
    }

    /// The relay's answer to `asked` is not a frame this version reads.
    fn undecodable(asked: &str, error: &CodecError) -> Self {
        Self { told: LinkFailure::new(FailureKind::NotRelay, error.to_string()), logged: format!("the answer to {asked}: {}", codec_cause(error)) }
    }

    /// Something else than text came where `wanted` was due.
    fn unexpected(wanted: &str, got: &Message) -> Self {
        Self {
            told: LinkFailure::new(FailureKind::NotRelay, format!("unexpected frame before {wanted}: {got:?}")),
            logged: format!("a {} message before {wanted}", variant(got)),
        }
    }

    /// Another frame came where `wanted` was due.
    fn out_of_turn(wanted: &str, got: &RelayFrame) -> Self {
        Self {
            told: LinkFailure::new(FailureKind::NotRelay, format!("expected {wanted}, got {}", got.encode().unwrap_or_default())),
            logged: format!("expected {wanted}, got {}", variant(got)),
        }
    }
}

impl From<LinkFailure> for Failure {
    /// The words of `told` are safe to log.
    fn from(told: LinkFailure) -> Self {
        let logged = told.detail.clone();
        Self { told, logged }
    }
}

/// The certificate rustls refused, when that is why the socket did not open.
fn certificate_error(error: &OpenError) -> Option<&rustls::CertificateError> {
    let OpenError::Handshake(tokio_tungstenite::tungstenite::Error::Io(io)) = error else { return None };
    match io.get_ref()?.downcast_ref::<rustls::Error>()? {
        rustls::Error::InvalidCertificate(refused) => Some(refused),
        _ => None,
    }
}

/// What is wrong with a frame, without what stood in it.
fn codec_cause(error: &CodecError) -> String {
    match error {
        CodecError::Malformed(_) => "malformed frame".to_owned(),
        CodecError::Version(e) => e.to_string(),
        CodecError::InvalidField { field, .. } => format!("invalid field `{field}`"),
    }
}

/// Which case of an enum `value` is: the name its `Debug` begins with, without what it carries.
fn variant(value: &impl std::fmt::Debug) -> String {
    format!("{value:?}").chars().take_while(|c| c.is_ascii_alphanumeric()).collect()
}

impl std::fmt::Display for LinkFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.detail)
    }
}

impl OpenError {
    /// The kind of failure, from the error's own type: the proxy's, the connection's, then the
    /// TLS and WebSocket handshakes'. tokio-tungstenite hands rustls' errors over as I/O errors.
    fn kind(&self) -> FailureKind {
        use tokio_tungstenite::tungstenite::Error as Ws;
        use voltip_net::ConnectError;
        match self {
            Self::Connect(error) => match error {
                ConnectError::Timeout(_) => FailureKind::Timeout,
                ConnectError::Resolve(_) => FailureKind::Dns,
                ConnectError::Direct(io) => io_kind(io),
                ConnectError::Proxy(_) | ConnectError::Unsupported(_) => FailureKind::Proxy,
                ConnectError::NoHost => FailureKind::Other,
            },
            Self::Handshake(Ws::Io(io)) if io.kind() == std::io::ErrorKind::TimedOut => FailureKind::Timeout,
            Self::Handshake(Ws::Io(_) | Ws::Tls(_)) => FailureKind::Tls,
            Self::Handshake(Ws::Http(_) | Ws::HttpFormat(_) | Ws::Protocol(_)) => FailureKind::NotRelay,
            Self::Handshake(_) => FailureKind::Other,
        }
    }
}

/// The kind of a failed TCP connection.
fn io_kind(io: &std::io::Error) -> FailureKind {
    use std::io::ErrorKind;
    match io.kind() {
        ErrorKind::ConnectionRefused => FailureKind::Refused,
        ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable | ErrorKind::NetworkDown | ErrorKind::AddrNotAvailable => FailureKind::Unreachable,
        ErrorKind::TimedOut => FailureKind::Timeout,
        _ => FailureKind::Other,
    }
}

/// `x.y.z`, each part 1 to 9 digits.
fn is_plain_version(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| (1..=9).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

/// The kind of the relay refusing `hello`.
fn refusal_kind(code: voltip_protocol::relay::RelayErrorCode) -> FailureKind {
    match code {
        voltip_protocol::relay::RelayErrorCode::UnsupportedVersion => FailureKind::Version,
        voltip_protocol::relay::RelayErrorCode::ClientTooOld => FailureKind::TooOld,
        voltip_protocol::relay::RelayErrorCode::TicketRequired | voltip_protocol::relay::RelayErrorCode::TicketExpired => FailureKind::Ticket,
        _ => FailureKind::Other,
    }
}

/// How many reports ([`LinkEvent`]) wait for the link's owner before the link waits for room.
pub const LINK_EVENT_QUEUE: usize = 256;

/// What the owner of a link observes.
#[derive(Debug)]
pub enum LinkEvent {
    /// Lifecycle transition.
    State(StateChange),
    /// A frame from the relay.
    Frame(RelayFrame),
    /// An attempt failed or the connection went down; the link tries again (a `Reconnecting`
    /// transition follows).
    Failed(LinkFailure),
    /// A non-fatal problem worth surfacing (a frame that does not decode), for the owner's log: it
    /// says what is wrong with the frame, never what stood in it.
    Warning(String),
}

enum Cmd {
    Send(RelayFrame),
    Close,
    /// [`RelayLink::reconnect_now`].
    Now,
}

/// Handle to a running link task.
pub struct RelayLink {
    cmd: mpsc::Sender<Cmd>,
    state: Arc<Mutex<ConnectionMachine>>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl std::fmt::Debug for RelayLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayLink").field("state", &self.state()).finish()
    }
}

impl RelayLink {
    /// Start connecting in the background. Events arrive on the returned receiver.
    pub fn spawn(config: LinkConfig) -> (Self, mpsc::Receiver<LinkEvent>) {
        let (cmd_tx, cmd_rx) = mpsc::channel(64);
        let (evt_tx, evt_rx) = mpsc::channel(LINK_EVENT_QUEUE);
        let state = Arc::new(Mutex::new(ConnectionMachine::new()));
        let task = tokio::spawn(run(config, cmd_rx, evt_tx, state.clone()));
        (Self { cmd: cmd_tx, state, task: Mutex::new(Some(task)) }, evt_rx)
    }

    /// Current state.
    pub fn state(&self) -> ConnectionState {
        self.state.lock().state()
    }

    /// Queue a frame. Fails when the link is not connected (callers should wait for
    /// `LinkEvent::State { to: Connected }` and re-send higher-level state themselves).
    pub async fn send(&self, frame: RelayFrame) -> Result<(), TransportError> {
        let st = self.state();
        if !st.is_connected() {
            return Err(TransportError::NotConnected(st));
        }
        self.cmd.send(Cmd::Send(frame)).await.map_err(|_| TransportError::Closed)
    }

    /// The network changed, the device woke up or the app came back to the front (docs/pairing.md
    /// 「重连」): a socket from before is likely dead, and waiting for the heartbeat or the backoff
    /// would keep the devices apart for many seconds. A link waiting out its backoff tries again at
    /// once; a connected one pings at once and reconnects when no pong comes within
    /// `probe_timeout`. Never waits; a link that is closed ignores it.
    pub fn reconnect_now(&self) {
        let _ = self.cmd.try_send(Cmd::Now);
    }

    /// Free places in the queue of frames waiting to be written (docs/dictation.md §20.8: the
    /// parts of a large body go out only while room is left for other messages).
    pub fn free_slots(&self) -> usize {
        self.cmd.capacity()
    }

    /// Close for good (sends `bye` when connected). Idempotent.
    pub async fn close(&self) {
        let _ = self.cmd.send(Cmd::Close).await;
        let task = self.task.lock().take();
        if let Some(t) = task {
            let _ = tokio::time::timeout(Duration::from_secs(3), t).await;
        }
    }
}

/// Hand the owner a report, waiting for room in its queue: a report the owner never gets leaves
/// it with what it knew before, a transition among them (the relay shown 认证中 for good while it
/// was connected, user report 2026-11-02). Frames wait the same way. An owner that is gone gets
/// nothing.
async fn report(evt: &mpsc::Sender<LinkEvent>, event: LinkEvent) {
    let _ = evt.send(event).await;
}

async fn report_state(evt: &mpsc::Sender<LinkEvent>, change: Option<StateChange>) {
    if let Some(c) = change {
        tracing::debug!(from = ?c.from, to = ?c.to, "link state");
        report(evt, LinkEvent::State(c)).await;
    }
}

async fn run(config: LinkConfig, mut cmd_rx: mpsc::Receiver<Cmd>, evt: mpsc::Sender<LinkEvent>, state: Arc<Mutex<ConnectionMachine>>) {
    loop {
        let change = state.lock().connecting();
        report_state(&evt, change).await;
        if state.lock().state().is_closed() {
            return;
        }
        match connect_and_run(&config, &mut cmd_rx, &evt, &state).await {
            Outcome::Closed => {
                let change = state.lock().closed();
                report_state(&evt, change).await;
                return;
            }
            Outcome::Lost(Failure { told: failure, logged }) => {
                tracing::debug!(kind = ?failure.kind, cause = %logged, "the connection to the relay ended");
                let too_old = failure.kind == FailureKind::TooOld;
                // The state first: `RelayLink::state` is the truth while the reports wait for room.
                let (change, attempts) = {
                    let mut m = state.lock();
                    let c = m.reconnecting();
                    (c, m.attempts())
                };
                report(&evt, LinkEvent::Failed(failure)).await;
                report_state(&evt, change).await;
                // Below the relay's minimum only an update helps (docs/pairing.md 「最低版本」).
                let delay = match config.reconnect.delay_for(attempts) {
                    Some(_) if too_old => Some(config.too_old_retry),
                    delay => delay,
                };
                match delay {
                    Some(delay) => {
                        tracing::info!(attempt = attempts, ?delay, "reconnecting");
                        let until = tokio::time::Instant::now() + delay;
                        loop {
                            tokio::select! {
                                () = tokio::time::sleep_until(until) => break,
                                cmd = cmd_rx.recv() => match cmd {
                                    Some(Cmd::Close) | None => {
                                        let change = state.lock().closed();
                                        report_state(&evt, change).await;
                                        return;
                                    }
                                    Some(Cmd::Now) => {
                                        tracing::info!(attempt = attempts, "reconnecting at once");
                                        break;
                                    }
                                    // Queued just before the link went down: the owner sends its
                                    // state again on `Connected`.
                                    Some(Cmd::Send(_)) => {}
                                },
                            }
                        }
                    }
                    None => {
                        let change = state.lock().closed();
                        report_state(&evt, change).await;
                        return;
                    }
                }
            }
        }
    }
}

enum Outcome {
    Closed,
    Lost(Failure),
}

/// Why a [`probe`] did not reach a Voltip relay.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProbeFailure {
    /// Nothing answered within the deadline (a firewall that drops, a broken path, a host that is
    /// gone).
    Timeout,
    /// The address answered but refused the connection (nothing listens on that port, or a
    /// firewall that rejects).
    Refused,
    /// Anything else: DNS, TLS, an HTTP answer that is not a WebSocket, a refused `hello`.
    Failed(LinkFailure),
}

/// Open a fresh connection to `config.endpoint`, exchange `hello` / `hello_ack` and close it:
/// whether a Voltip relay answers there, and how long that took. Nothing else is sent.
/// `config.connect_timeout` bounds the whole exchange.
pub async fn probe(config: &LinkConfig) -> Result<Duration, ProbeFailure> {
    let started = tokio::time::Instant::now();
    let exchange = async {
        let ws = open_socket(config).await.map_err(|e| match e.kind() {
            FailureKind::Refused => ProbeFailure::Refused,
            FailureKind::Timeout => ProbeFailure::Timeout,
            _ => ProbeFailure::Failed(LinkFailure::opening(&e)),
        })?;
        let failed = |kind: FailureKind, detail: String| ProbeFailure::Failed(LinkFailure::new(kind, detail));
        let (mut sink, mut stream) = ws.split();
        let hello = RelayFrame::hello(config.client_version.clone());
        let text = hello.encode().map_err(|e| failed(FailureKind::Other, e.to_string()))?;
        sink.send(Message::Text(text.into())).await.map_err(|e| failed(FailureKind::Lost, e.to_string()))?;
        loop {
            match stream.next().await {
                Some(Ok(Message::Text(t))) => match RelayFrame::decode(&t) {
                    Ok(RelayFrame::HelloAck { .. }) => break,
                    Ok(RelayFrame::Error { code, min_version, .. }) => {
                        return Err(ProbeFailure::Failed(LinkFailure::refused(code, min_version, format!("hello refused: {code:?}"))));
                    }
                    Ok(_) => return Err(failed(FailureKind::NotRelay, "unexpected frame before hello_ack".into())),
                    Err(e) => return Err(failed(FailureKind::NotRelay, e.to_string())),
                },
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(_)) => return Err(failed(FailureKind::NotRelay, "unexpected message before hello_ack".into())),
                Some(Err(e)) => return Err(failed(FailureKind::Lost, e.to_string())),
                None => return Err(failed(FailureKind::Lost, "closed before hello_ack".into())),
            }
        }
        let elapsed = started.elapsed();
        let _ = sink.send(Message::Close(None)).await;
        Ok(elapsed)
    };
    tokio::time::timeout(config.connect_timeout, exchange).await.unwrap_or(Err(ProbeFailure::Timeout))
}

/// Show the relay the current ticket and wait for its answer. Without a ticket, ask for one and
/// wait up to `config.ticket_wait`; still none, or one the relay refuses, and the connection goes
/// on unauthenticated (a relay that requires tickets then says `ticket_required`).
async fn authenticate<S, R>(source: &dyn TicketSource, config: &LinkConfig, sink: &mut S, stream: &mut R) -> Result<(), Failure>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
    R: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let mut ticket = source.current();
    if ticket.is_none() {
        let mut changes = source.subscribe();
        source.refresh_now();
        let _ = tokio::time::timeout(config.ticket_wait, changes.changed()).await;
        ticket = source.current();
    }
    let Some(ticket) = ticket else {
        tracing::info!("no device ticket; connecting without one");
        return Ok(());
    };
    let text = RelayFrame::auth(ticket.as_str()).encode().map_err(|e| Failure::new(FailureKind::Other, e.to_string()))?;
    sink.send(Message::Text(text.into())).await.map_err(|e| Failure::new(FailureKind::Lost, format!("send auth: {e}")))?;
    let answer = tokio::time::timeout(config.hello_timeout, async {
        loop {
            match stream.next().await {
                Some(Ok(Message::Text(t))) => return RelayFrame::decode(&t).map_err(|e| Failure::undecodable("auth", &e)),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                Some(Ok(other)) => return Err(Failure::unexpected("auth_ack", &other)),
                Some(Err(e)) => return Err(Failure::new(FailureKind::Lost, e.to_string())),
                None => return Err(Failure::new(FailureKind::Lost, "closed before auth_ack")),
            }
        }
    })
    .await;
    match answer {
        Ok(Ok(RelayFrame::AuthAck { .. })) => Ok(()),
        Ok(Ok(RelayFrame::Error { code: RelayErrorCode::TicketInvalid, .. })) => {
            tracing::info!("the relay refused the device ticket; connecting without one");
            source.refresh_now();
            Ok(())
        }
        Ok(Ok(RelayFrame::Error { code, min_version, .. })) => {
            Err(Failure::from(LinkFailure::refused(code, min_version, format!("relay refused the ticket: {code:?}"))))
        }
        Ok(Ok(other)) => Err(Failure::out_of_turn("auth_ack", &other)),
        Ok(Err(e)) => Err(e),
        Err(_) => Err(Failure::new(FailureKind::Timeout, "auth_ack timed out")),
    }
}

async fn connect_and_run(
    config: &LinkConfig,
    cmd_rx: &mut mpsc::Receiver<Cmd>,
    evt: &mpsc::Sender<LinkEvent>,
    state: &Arc<Mutex<ConnectionMachine>>,
) -> Outcome {
    let connected = tokio::time::timeout(config.connect_timeout, open_socket(config)).await;
    let ws = match connected {
        Ok(Ok(ws)) => ws,
        Ok(Err(e)) => return Outcome::Lost(Failure::opening(&e)),
        Err(_) => return Outcome::Lost(Failure::new(FailureKind::Timeout, format!("connect timed out after {:?}", config.connect_timeout))),
    };
    let (mut sink, mut stream) = ws.split();
    let change = state.lock().authenticating();
    report_state(evt, change).await;
    let hello = RelayFrame::hello(config.client_version.clone());
    let Ok(text) = hello.encode() else { return Outcome::Lost(Failure::new(FailureKind::Other, "encode hello")) };
    if let Err(e) = sink.send(Message::Text(text.into())).await {
        return Outcome::Lost(Failure::new(FailureKind::Lost, format!("send hello: {e}")));
    }
    let ack = tokio::time::timeout(config.hello_timeout, async {
        loop {
            match stream.next().await {
                Some(Ok(Message::Text(t))) => return RelayFrame::decode(&t).map_err(|e| Failure::undecodable("hello", &e)),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                Some(Ok(other)) => return Err(Failure::unexpected("hello_ack", &other)),
                Some(Err(e)) => return Err(Failure::new(FailureKind::Lost, e.to_string())),
                None => return Err(Failure::new(FailureKind::Lost, "closed before hello_ack")),
            }
        }
    })
    .await;
    let relay_takes_tickets = match ack {
        Ok(Ok(RelayFrame::HelloAck { features, .. })) => features.iter().any(|f| f == FEATURE_TICKET),
        Ok(Ok(RelayFrame::Error { code, min_version, .. })) => {
            return Outcome::Lost(Failure::from(LinkFailure::refused(code, min_version, format!("relay refused hello: {code:?}"))));
        }
        Ok(Ok(other)) => {
            return Outcome::Lost(Failure::out_of_turn("hello_ack", &other));
        }
        Ok(Err(e)) => return Outcome::Lost(e),
        Err(_) => return Outcome::Lost(Failure::new(FailureKind::Timeout, "hello_ack timed out")),
    };
    // Tickets go only to the build's own relay (`config.ticket` is set for no other), and only when
    // it asks for them. The link reports `Connected` once the relay accepted the ticket, so the
    // owner's `attach` and pairing requests always come after it.
    let mut tickets = None;
    if relay_takes_tickets && let Some(source) = &config.ticket {
        if let Err(failure) = authenticate(source.as_ref(), config, &mut sink, &mut stream).await {
            return Outcome::Lost(failure);
        }
        let mut changes = source.subscribe();
        changes.mark_unchanged();
        tickets = Some((source.clone(), changes));
    }
    let change = state.lock().connected();
    report_state(evt, change).await;

    let mut ping = tokio::time::interval(config.ping_interval);
    ping.tick().await; // first tick is immediate; skip it
    // The ping in flight (its payload) and when its pong is due. A pong that answers an older ping
    // does not count: after `reconnect_now` only the newest one says the socket works now.
    let mut pings: u64 = 0;
    let mut pong_deadline: Option<tokio::time::Instant> = None;
    loop {
        tokio::select! {
            cmd = cmd_rx.recv() => match cmd {
                Some(Cmd::Send(frame)) => {
                    let Ok(text) = frame.encode() else { continue };
                    let _gate = match &config.write_gate {
                        Some(gate) => Some(gate.read().await),
                        None => None,
                    };
                    if let Err(e) = sink.send(Message::Text(text.into())).await {
                        return Outcome::Lost(Failure::new(FailureKind::Lost, format!("send: {e}")));
                    }
                }
                Some(Cmd::Close) | None => {
                    if let Ok(text) = (RelayFrame::Bye { version: ProtocolVersion::CURRENT }).encode() {
                        let _ = sink.send(Message::Text(text.into())).await;
                    }
                    let _ = sink.send(Message::Close(None)).await;
                    return Outcome::Closed;
                }
                Some(Cmd::Now) => {
                    pings += 1;
                    let due = tokio::time::Instant::now() + config.probe_timeout;
                    pong_deadline = Some(pong_deadline.map_or(due, |d| d.min(due)));
                    tracing::debug!(timeout = ?config.probe_timeout, "checking the socket");
                    if let Err(e) = sink.send(Message::Ping(pings.to_be_bytes().to_vec().into())).await {
                        return Outcome::Lost(Failure::new(FailureKind::Lost, format!("ping: {e}")));
                    }
                }
            },
            changed = async {
                match &mut tickets {
                    Some((_, changes)) => changes.changed().await.is_ok(),
                    None => std::future::pending().await,
                }
            } => {
                // A new ticket: shown to the relay before the old one runs out.
                let ticket = if changed { tickets.as_ref().and_then(|(source, _)| source.current()) } else { None };
                match ticket {
                    Some(ticket) => {
                        let Ok(text) = RelayFrame::auth(ticket.as_str()).encode() else { continue };
                        if let Err(e) = sink.send(Message::Text(text.into())).await {
                            return Outcome::Lost(Failure::new(FailureKind::Lost, format!("send: {e}")));
                        }
                    }
                    // The ticket source went away: nothing more to renew.
                    None if !changed => tickets = None,
                    None => {}
                }
            },
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(t))) => match RelayFrame::decode(&t) {
                    // The relay raised its minimum while this link was up: it closes the socket
                    // next, and the link waits as it does after a refused `hello`.
                    Ok(RelayFrame::Error { code: code @ voltip_protocol::relay::RelayErrorCode::ClientTooOld, min_version, .. }) => {
                        return Outcome::Lost(Failure::from(LinkFailure::refused(code, min_version, format!("relay refused the connection: {code:?}"))));
                    }
                    // The relay wants a valid ticket (docs/pairing.md 「设备票据」): ask for a new one
                    // and connect again; the owner attaches again once connected.
                    Ok(RelayFrame::Error { code: code @ (RelayErrorCode::TicketRequired | RelayErrorCode::TicketExpired), .. }) => {
                        if let Some(source) = &config.ticket {
                            source.refresh_now();
                        }
                        return Outcome::Lost(Failure::new(FailureKind::Ticket, format!("relay asked for a ticket: {code:?}")));
                    }
                    // A renewed ticket was taken, or refused while the one before still holds.
                    Ok(RelayFrame::AuthAck { .. }) => {}
                    Ok(RelayFrame::Error { code: RelayErrorCode::TicketInvalid, .. }) => {
                        tracing::info!("the relay refused the renewed ticket");
                        if let Some(source) = &config.ticket {
                            source.refresh_now();
                        }
                    }
                    Ok(frame) => {
                        if evt.send(LinkEvent::Frame(frame)).await.is_err() {
                            return Outcome::Closed;
                        }
                    }
                    Err(e) => report(evt, LinkEvent::Warning(format!("bad frame: {}", codec_cause(&e)))).await,
                },
                Some(Ok(Message::Pong(p))) => {
                    if p.as_ref() == pings.to_be_bytes() {
                        pong_deadline = None;
                    }
                }
                Some(Ok(Message::Ping(p))) => { let _ = sink.send(Message::Pong(p)).await; }
                Some(Ok(Message::Close(_))) | None => return Outcome::Lost(Failure::new(FailureKind::Lost, "socket closed by peer")),
                Some(Ok(_)) => {}
                Some(Err(e)) => return Outcome::Lost(Failure::new(FailureKind::Lost, format!("read: {e}"))),
            },
            _ = ping.tick() => {
                if pong_deadline.is_none() {
                    pings += 1;
                    pong_deadline = Some(tokio::time::Instant::now() + config.pong_timeout);
                    if let Err(e) = sink.send(Message::Ping(pings.to_be_bytes().to_vec().into())).await {
                        return Outcome::Lost(Failure::new(FailureKind::Lost, format!("ping: {e}")));
                    }
                }
            },
            _ = async { match pong_deadline { Some(d) => tokio::time::sleep_until(d).await, None => std::future::pending().await } } => {
                return Outcome::Lost(Failure::new(FailureKind::Lost, "pong timeout"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Error, ErrorKind};

    use tokio_tungstenite::tungstenite::Error as Ws;
    use voltip_net::ConnectError;
    use voltip_protocol::relay::RelayErrorCode;

    use super::*;

    /// Each way of failing to open the socket has its kind, from the error's type, never from
    /// its words.
    #[test]
    fn each_way_of_failing_to_open_has_its_kind() {
        let cases = [
            (OpenError::Connect(ConnectError::Timeout(Duration::from_secs(8))), FailureKind::Timeout),
            (OpenError::Connect(ConnectError::Resolve(Error::other("no such name"))), FailureKind::Dns),
            (OpenError::Connect(ConnectError::Direct(Error::from(ErrorKind::ConnectionRefused))), FailureKind::Refused),
            (OpenError::Connect(ConnectError::Direct(Error::from(ErrorKind::NetworkUnreachable))), FailureKind::Unreachable),
            (OpenError::Connect(ConnectError::Direct(Error::from(ErrorKind::HostUnreachable))), FailureKind::Unreachable),
            (OpenError::Connect(ConnectError::Direct(Error::from(ErrorKind::TimedOut))), FailureKind::Timeout),
            (OpenError::Connect(ConnectError::Direct(Error::from(ErrorKind::PermissionDenied))), FailureKind::Other),
            (OpenError::Connect(ConnectError::Proxy("tunnel refused".into())), FailureKind::Proxy),
            (OpenError::Connect(ConnectError::Unsupported("https".into())), FailureKind::Proxy),
            (OpenError::Connect(ConnectError::NoHost), FailureKind::Other),
            (OpenError::Handshake(Ws::Io(Error::new(ErrorKind::UnexpectedEof, "tls handshake eof"))), FailureKind::Tls),
            (OpenError::Handshake(Ws::Io(Error::new(ErrorKind::InvalidData, "invalid peer certificate"))), FailureKind::Tls),
            (OpenError::Handshake(Ws::Io(Error::from(ErrorKind::TimedOut))), FailureKind::Timeout),
            (
                OpenError::Handshake(Ws::Http(Box::new(tokio_tungstenite::tungstenite::http::Response::builder().status(404).body(None).unwrap()))),
                FailureKind::NotRelay,
            ),
            (OpenError::Handshake(Ws::ConnectionClosed), FailureKind::Other),
        ];
        for (error, kind) in cases {
            assert_eq!(error.kind(), kind, "{error}");
            let failure = LinkFailure::opening(&error);
            assert_eq!((failure.kind, failure.detail), (kind, format!("connect: {error}")));
        }
        assert_eq!(refusal_kind(RelayErrorCode::UnsupportedVersion), FailureKind::Version);
        assert_eq!(refusal_kind(RelayErrorCode::RateLimited), FailureKind::Other);
        assert_eq!(refusal_kind(RelayErrorCode::TicketRequired), FailureKind::Ticket);
        assert_eq!(refusal_kind(RelayErrorCode::TicketExpired), FailureKind::Ticket);
    }

    /// A certificate that is not accepted names hosts: the owner's words keep them, the log's say
    /// what is wrong with the certificate. Every other failure is logged as it is told.
    #[test]
    fn a_refused_certificate_is_logged_without_the_names_in_it() {
        let refused = |why: rustls::CertificateError| OpenError::Handshake(Ws::Io(Error::new(ErrorKind::InvalidData, rustls::Error::InvalidCertificate(why))));
        let expected = rustls::pki_types::ServerName::try_from("relay-box").unwrap();
        let other_host =
            Failure::opening(&refused(rustls::CertificateError::NotValidForNameContext { expected, presented: vec!["DnsName(\"other-box\")".into()] }));
        assert_eq!(other_host.told.kind, FailureKind::Tls);
        assert!(other_host.told.detail.contains("relay-box"), "{}", other_host.told);
        assert_eq!(other_host.logged, "connect: the relay's certificate is not accepted: NotValidForNameContext");
        let unknown = Failure::opening(&refused(rustls::CertificateError::UnknownIssuer));
        assert_eq!(unknown.logged, "connect: the relay's certificate is not accepted: UnknownIssuer");
        let cut = Failure::opening(&OpenError::Handshake(Ws::Io(Error::new(ErrorKind::UnexpectedEof, "tls handshake eof"))));
        assert_eq!(cut.logged, cut.told.detail);
    }

    /// The kinds go on the wire under their own names (the apps word them).
    #[test]
    fn the_kinds_serialise_in_snake_case() {
        let names: Vec<String> = [
            FailureKind::Timeout,
            FailureKind::Dns,
            FailureKind::Refused,
            FailureKind::Unreachable,
            FailureKind::Tls,
            FailureKind::NotRelay,
            FailureKind::Proxy,
            FailureKind::Version,
            FailureKind::Ticket,
            FailureKind::Lost,
            FailureKind::Other,
        ]
        .iter()
        .map(|kind| serde_json::to_string(kind).unwrap())
        .collect();
        assert_eq!(
            names,
            [
                r#""timeout""#,
                r#""dns""#,
                r#""refused""#,
                r#""unreachable""#,
                r#""tls""#,
                r#""not_relay""#,
                r#""proxy""#,
                r#""version""#,
                r#""ticket""#,
                r#""lost""#,
                r#""other""#
            ]
        );
        assert_eq!(FailureKind::default(), FailureKind::Other);
    }
}

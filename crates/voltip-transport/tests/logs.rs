#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The link's log says what kind of failure ended an attempt and at which step, and which frame a
//! relay sent out of turn — never what the relay wrote in it, and not the address. Every line of
//! the process is captured with this crate at its most detailed level, over relays that answer
//! something else. Its own test binary: the subscriber is the process's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use voltip_protocol::ProtocolVersion;
use voltip_protocol::relay::{FEATURE_TICKET, RelayErrorCode, RelayFrame, RelayLimits};
use voltip_transport::{FailureKind, LinkConfig, LinkEvent, LinkFailure, ReconnectPolicy, RelayEndpoint, RelayLink};

/// In everything the relays below write.
const MARK: &str = "Zq7标记";
/// The path of the address the user typed.
const TYPED: &str = "Zq7typed";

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

/// A ticket source that always has the same ticket.
#[derive(Debug)]
struct OneTicket(tokio::sync::watch::Sender<u64>);

impl voltip_access::TicketSource for OneTicket {
    fn current(&self) -> Option<voltip_access::Ticket> {
        Some(voltip_access::Ticket::new(format!("{TYPED}-ticket")))
    }
    fn refresh_now(&self) {}
    fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.0.subscribe()
    }
}

fn hello_ack(features: Vec<String>) -> Message {
    let limits = RelayLimits { code_attempts_per_connection: 5, code_attempts_per_session: 10, session_ttl_secs: 120 };
    let ack = RelayFrame::HelloAck { version: ProtocolVersion::CURRENT, relay_version: MARK.into(), limits, features };
    Message::Text(ack.encode().unwrap().into())
}

/// A frame no relay sends, with text of its sender's in it.
fn out_of_turn() -> Message {
    Message::Text(RelayFrame::auth(MARK).encode().unwrap().into())
}

/// JSON that is no frame of this version.
fn not_a_frame() -> Message {
    Message::Text(serde_json::json!({ "type": MARK, "version": ProtocolVersion::CURRENT }).to_string().into())
}

/// A relay that answers each message of a connection with the next of `answers` and then waits.
async fn relay(answers: Vec<Message>) -> RelayEndpoint {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else { return };
        let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else { return };
        for answer in answers {
            let Some(Ok(_)) = ws.next().await else { return };
            let _ = ws.send(answer).await;
        }
        while let Some(Ok(_)) = ws.next().await {}
    });
    RelayEndpoint::parse(&format!("ws://{addr}/{TYPED}")).unwrap()
}

/// A link that tries once.
fn config(endpoint: RelayEndpoint) -> LinkConfig {
    let mut config = LinkConfig::new(endpoint);
    config.reconnect = ReconnectPolicy { base: Duration::from_secs(600), max: Duration::from_secs(600), jitter: 0.0, max_attempts: None };
    config
}

async fn next(events: &mut mpsc::Receiver<LinkEvent>) -> LinkEvent {
    tokio::time::timeout(Duration::from_secs(10), events.recv()).await.expect("event within 10 s").expect("channel open")
}

/// How the attempt of `config` failed.
async fn failure(config: LinkConfig) -> LinkFailure {
    let (link, mut events) = RelayLink::spawn(config);
    loop {
        if let LinkEvent::Failed(failure) = next(&mut events).await {
            link.close().await;
            return failure;
        }
    }
}

/// `log` has one line about a failed link, with `facts`, and nothing private.
fn one_failure(log: &str, facts: &[&str]) {
    for secret in [MARK, TYPED, "127.0.0.1"] {
        assert!(!log.contains(secret), "{secret:?} is in the log:\n{log}");
    }
    let lines: Vec<&str> = log.lines().filter(|line| line.contains("the connection to the relay ended")).collect();
    let [line] = lines[..] else { panic!("one line per failure:\n{log}") };
    for fact in facts {
        assert!(line.contains(fact), "{fact:?} is missing:\n{line}");
    }
}

#[tokio::test]
async fn the_logs_hold_nothing_a_relay_wrote() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_transport=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();

    // Answers to `hello` that are not `hello_ack`.
    let failed = failure(config(relay(vec![out_of_turn()]).await)).await;
    assert_eq!(failed.kind, FailureKind::NotRelay);
    one_failure(&captured.take(), &["kind=NotRelay", "expected hello_ack, got Auth"]);
    let failed = failure(config(relay(vec![Message::Binary(MARK.as_bytes().to_vec().into())]).await)).await;
    assert_eq!(failed.kind, FailureKind::NotRelay);
    one_failure(&captured.take(), &["kind=NotRelay", "a Binary message before hello_ack"]);
    let failed = failure(config(relay(vec![not_a_frame()]).await)).await;
    assert_eq!(failed.kind, FailureKind::NotRelay);
    one_failure(&captured.take(), &["kind=NotRelay", "malformed frame"]);

    // The same after the ticket was shown.
    let ticketed = |endpoint: RelayEndpoint| LinkConfig { ticket: Some(Arc::new(OneTicket(tokio::sync::watch::channel(0).0))), ..config(endpoint) };
    let ack = || hello_ack(vec![FEATURE_TICKET.to_owned()]);
    let failed = failure(ticketed(relay(vec![ack(), out_of_turn()]).await)).await;
    assert_eq!(failed.kind, FailureKind::NotRelay);
    one_failure(&captured.take(), &["kind=NotRelay", "expected auth_ack, got Auth"]);
    let failed = failure(ticketed(relay(vec![ack(), Message::Binary(MARK.as_bytes().to_vec().into())]).await)).await;
    assert_eq!(failed.kind, FailureKind::NotRelay);
    one_failure(&captured.take(), &["kind=NotRelay", "a Binary message before auth_ack"]);

    // A refusal, and a port that is taken and not listened on.
    let refused = RelayFrame::Error {
        version: ProtocolVersion::CURRENT,
        code: RelayErrorCode::RateLimited,
        retry_after_secs: Some(1),
        channel: Some(MARK.into()),
        min_version: Some(MARK.into()),
    };
    let failed = failure(config(relay(vec![Message::Text(refused.encode().unwrap().into())]).await)).await;
    assert_eq!(failed.kind, FailureKind::Other);
    one_failure(&captured.take(), &["kind=Other", "relay refused hello: RateLimited"]);
    let taken = tokio::net::TcpSocket::new_v4().unwrap();
    taken.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let closed = taken.local_addr().unwrap();
    let mut away = config(RelayEndpoint::parse(&format!("ws://{closed}/{TYPED}")).unwrap());
    away.connect_timeout = Duration::from_secs(10);
    let failed = failure(away).await;
    assert_eq!(failed.kind, FailureKind::Refused, "{failed}");
    one_failure(&captured.take(), &["kind=Refused", "connect: "]);

    // Connected: a frame that does not decode is a warning for the owner's log.
    let endpoint = relay(vec![hello_ack(Vec::new()), not_a_frame()]).await;
    let (link, mut events) = RelayLink::spawn(config(endpoint));
    loop {
        match next(&mut events).await {
            LinkEvent::State(change) if change.to.is_connected() => {
                link.send(RelayFrame::Bye { version: ProtocolVersion::CURRENT }).await.unwrap();
            }
            LinkEvent::Warning(warning) => {
                assert!(warning.contains("bad frame: malformed frame"), "{warning}");
                assert!(!warning.contains(MARK), "the relay's words are in the warning: {warning}");
                break;
            }
            LinkEvent::Failed(failure) => panic!("{failure}"),
            _ => {}
        }
    }
    link.close().await;
    let log = captured.take();
    assert!(!log.contains(MARK) && !log.contains(TYPED), "{log}");
    assert!(log.contains("link state"), "{log}");
}

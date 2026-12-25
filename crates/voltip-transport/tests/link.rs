#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Link tests over real sockets.

use std::time::Duration;

use tokio::sync::mpsc;
use voltip_protocol::ProtocolVersion;
use voltip_protocol::relay::RelayFrame;
use voltip_relay::RelayConfig;
use voltip_relay::server::RelayHandle;
use voltip_transport::{ConnectionState, LINK_EVENT_QUEUE, LinkConfig, LinkEvent, ReconnectPolicy, RelayEndpoint, RelayLink, TransportError};

async fn next_state(rx: &mut mpsc::Receiver<LinkEvent>, want: ConnectionState) {
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("event within 10 s").expect("channel open");
        if let LinkEvent::State(c) = ev
            && c.to == want
        {
            return;
        }
    }
}

async fn next_frame(rx: &mut mpsc::Receiver<LinkEvent>) -> RelayFrame {
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("event within 10 s").expect("channel open");
        if let LinkEvent::Frame(f) = ev {
            return f;
        }
    }
}

async fn relay() -> (RelayEndpoint, tokio::sync::oneshot::Sender<()>) {
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let handle = RelayHandle::new(RelayConfig::default());
    let (addr, _task) = handle
        .serve("127.0.0.1:0".parse().unwrap(), async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    (RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap(), stop_tx)
}

#[tokio::test]
async fn two_links_pair_through_a_relay() {
    let (endpoint, stop) = relay().await;
    let (a, mut ea) = RelayLink::spawn(LinkConfig::new(endpoint.clone()));
    let (b, mut eb) = RelayLink::spawn(LinkConfig::new(endpoint));
    assert!(
        matches!(a.send(RelayFrame::Bye { version: ProtocolVersion::CURRENT }).await.unwrap_err(), TransportError::NotConnected(_)),
        "send before connected fails"
    );
    next_state(&mut ea, ConnectionState::Connected).await;
    next_state(&mut eb, ConnectionState::Connected).await;
    assert_eq!(a.state(), ConnectionState::Connected);
    a.send(RelayFrame::CreateSession { version: ProtocolVersion::CURRENT, ttl_secs: None }).await.unwrap();
    let RelayFrame::SessionCreated { session_id, code, .. } = next_frame(&mut ea).await else { panic!() };
    b.send(RelayFrame::JoinByCode { version: ProtocolVersion::CURRENT, code }).await.unwrap();
    assert!(matches!(next_frame(&mut eb).await, RelayFrame::Joined { .. }));
    assert!(matches!(next_frame(&mut ea).await, RelayFrame::PeerJoined { .. }));
    a.send(RelayFrame::forward(session_id, vec![1, 2, 3])).await.unwrap();
    assert!(matches!(next_frame(&mut eb).await, RelayFrame::Forward { payload, .. } if payload == vec![1, 2, 3]));
    assert!(format!("{a:?}").contains("Connected"));
    b.close().await;
    assert!(matches!(next_frame(&mut ea).await, RelayFrame::PeerLeft { .. }));
    a.close().await;
    next_state(&mut ea, ConnectionState::Closed).await;
    a.close().await; // idempotent
    let _ = stop.send(());
}

#[tokio::test]
async fn link_reconnects_after_relay_restart_and_gives_up_when_told() {
    // Bind a port, run a relay, drop it, run another on the same port.
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let handle = RelayHandle::new(RelayConfig::default());
    let (addr, task) = handle
        .serve("127.0.0.1:0".parse().unwrap(), async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    let endpoint = RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap();
    let mut cfg = LinkConfig::new(endpoint.clone());
    cfg.reconnect = ReconnectPolicy { base: Duration::from_millis(50), max: Duration::from_millis(200), jitter: 0.0, max_attempts: Some(20) };
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    let _ = stop_tx.send(());
    let _ = task.await;
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    // Bring a relay back on the same port.
    let (stop2_tx, stop2_rx) = tokio::sync::oneshot::channel::<()>();
    let handle2 = RelayHandle::new(RelayConfig::default());
    let (_addr2, _task2) = handle2
        .serve(addr, async move {
            let _ = stop2_rx.await;
        })
        .await
        .unwrap();
    next_state(&mut ev, ConnectionState::Connected).await;
    link.send(RelayFrame::CreateSession { version: ProtocolVersion::CURRENT, ttl_secs: None }).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::SessionCreated { .. }));
    link.close().await;
    next_state(&mut ev, ConnectionState::Closed).await;
    let _ = stop2_tx.send(());

    // A link to nothing with a tiny attempt budget ends Closed.
    let dead = RelayEndpoint::parse("ws://127.0.0.1:1/ws").unwrap();
    let mut cfg = LinkConfig::new(dead);
    cfg.reconnect = ReconnectPolicy { base: Duration::from_millis(10), max: Duration::from_millis(10), jitter: 0.0, max_attempts: Some(2) };
    cfg.connect_timeout = Duration::from_secs(2);
    let (dead_link, mut dev) = RelayLink::spawn(cfg);
    next_state(&mut dev, ConnectionState::Closed).await;
    assert_eq!(dead_link.state(), ConnectionState::Closed);
    assert!(matches!(
        dead_link.send(RelayFrame::Bye { version: ProtocolVersion::CURRENT }).await.unwrap_err(),
        TransportError::NotConnected(ConnectionState::Closed)
    ));
    // Closing while reconnecting is honoured promptly.
    let dead = RelayEndpoint::parse("ws://127.0.0.1:1/ws").unwrap();
    let mut cfg = LinkConfig::new(dead);
    cfg.reconnect = ReconnectPolicy { base: Duration::from_secs(30), max: Duration::from_secs(30), jitter: 0.0, max_attempts: None };
    let (l, mut e) = RelayLink::spawn(cfg);
    next_state(&mut e, ConnectionState::Reconnecting).await;
    l.close().await;
    next_state(&mut e, ConnectionState::Closed).await;
}

/// A relay that answers `hello` and then stops reading altogether: a wedged relay, or the far end
/// of a path that broke without a word. It never sees our pings, so no pong ever comes back.
async fn silent_relay() -> RelayEndpoint {
    use futures_util::{SinkExt as _, StreamExt as _};
    use tokio_tungstenite::tungstenite::Message;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else { return };
                if let Some(Ok(Message::Text(t))) = ws.next().await
                    && t.contains(r#""type":"hello""#)
                {
                    let ack = RelayFrame::HelloAck {
                        version: ProtocolVersion::CURRENT,
                        relay_version: "silent".into(),
                        limits: voltip_protocol::relay::RelayLimits { code_attempts_per_connection: 5, code_attempts_per_session: 10, session_ttl_secs: 120 },
                        features: Vec::new(),
                    };
                    let _ = ws.send(Message::Text(ack.encode().unwrap().into())).await;
                }
                std::future::pending::<()>().await;
            });
        }
    });
    RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap()
}

/// A relay that answers `hello`, sends `frames` frames and goes away.
async fn chatty_relay(frames: usize) -> RelayEndpoint {
    use futures_util::{SinkExt as _, StreamExt as _};
    use tokio_tungstenite::tungstenite::Message;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else { return };
        let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else { return };
        if let Some(Ok(Message::Text(t))) = ws.next().await
            && t.contains(r#""type":"hello""#)
        {
            let ack = RelayFrame::HelloAck {
                version: ProtocolVersion::CURRENT,
                relay_version: "chatty".into(),
                limits: voltip_protocol::relay::RelayLimits { code_attempts_per_connection: 5, code_attempts_per_session: 10, session_ttl_secs: 120 },
                features: Vec::new(),
            };
            let _ = ws.send(Message::Text(ack.encode().unwrap().into())).await;
            let frame = RelayFrame::Bye { version: ProtocolVersion::CURRENT }.encode().unwrap();
            for _ in 0..frames {
                let _ = ws.send(Message::Text(frame.clone().into())).await;
            }
            let _ = ws.close(None).await;
        }
    });
    RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap()
}

/// Regression (user report 2026-11-02, the relay shown 认证中 for good while it was connected): a
/// change of state that came while the link's owner was behind was dropped once the owner's queue
/// was full, and the owner kept the state from before. Here the queue is full exactly when the
/// relay goes away: the reason and the `Reconnecting` transition wait for room instead.
#[tokio::test]
async fn regression_a_state_change_while_the_owner_is_behind_waits_for_room() {
    use voltip_transport::FailureKind;
    // Connecting, Authenticating and Connected, then frames up to the queue's last place.
    let mut cfg = LinkConfig::new(chatty_relay(LINK_EVENT_QUEUE - 3).await);
    cfg.reconnect = ReconnectPolicy { base: Duration::from_secs(600), max: Duration::from_secs(600), jitter: 0.0, max_attempts: None };
    let (link, mut ev) = RelayLink::spawn(cfg);
    // Nothing is read until the link has taken the loss in.
    tokio::time::timeout(Duration::from_secs(10), async {
        while link.state() != ConnectionState::Reconnecting {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the link reconnects within 10 s");
    let mut frames = 0;
    let mut failed = None;
    loop {
        match tokio::time::timeout(Duration::from_secs(10), ev.recv()).await.expect("the link's reports within 10 s").expect("channel open") {
            LinkEvent::Frame(_) => frames += 1,
            LinkEvent::Failed(failure) => failed = Some(failure.kind),
            LinkEvent::State(change) if change.to == ConnectionState::Reconnecting => break,
            LinkEvent::State(_) | LinkEvent::Warning(_) => {}
        }
    }
    assert_eq!(frames, LINK_EVENT_QUEUE - 3);
    assert_eq!(failed, Some(FailureKind::Lost), "why the connection went down comes before the transition");
    link.close().await;
}

/// A relay that answers `hello` but never pongs must be detected by the heartbeat.
#[tokio::test]
async fn heartbeat_detects_a_silent_relay() {
    let mut cfg = LinkConfig::new(silent_relay().await);
    cfg.ping_interval = Duration::from_millis(100);
    cfg.pong_timeout = Duration::from_millis(200);
    cfg.reconnect = ReconnectPolicy { base: Duration::from_millis(50), max: Duration::from_millis(50), jitter: 0.0, max_attempts: Some(1) };
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    // The silent relay never pongs: the heartbeat must declare the socket dead.
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    // A successful reconnect resets the attempt counter (by design), so a flapping relay is
    // retried forever; closing must still be honoured promptly.
    link.close().await;
    next_state(&mut ev, ConnectionState::Closed).await;
    assert_eq!(link.state(), ConnectionState::Closed);
}

/// The connectivity self-check's probe: a relay answers `hello`; a closed port is `Refused`, an
/// HTTP server that is not Voltip is `Failed`, and an address that swallows the connection is
/// `Timeout` within the deadline.
#[tokio::test]
async fn probe_tells_a_voltip_endpoint_from_a_closed_port_a_stranger_and_silence() {
    use voltip_transport::{ProbeFailure, probe};
    let (relay_ep, _stop) = relay().await;
    let took = probe(&LinkConfig::new(relay_ep)).await.unwrap();
    assert!(took < Duration::from_secs(5), "{took:?}");

    // Nobody listening: bound without `listen`, so no other test's server takes the port.
    let refusing = tokio::net::TcpSocket::new_v4().unwrap();
    refusing.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let closed = RelayEndpoint::parse(&format!("ws://{}/ws", refusing.local_addr().unwrap())).unwrap();
    assert_eq!(probe(&LinkConfig::new(closed)).await, Err(ProbeFailure::Refused));

    // Something that answers TCP but is not a WebSocket server.
    let stranger = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let stranger_addr = stranger.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((socket, _)) = stranger.accept().await {
            use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _};
            // The request is read first, as a web server does: Windows aborts a connection closed
            // with something unread (os error 10053), and the answer is lost with it.
            let mut socket = tokio::io::BufReader::new(socket);
            let mut line = String::new();
            while line != "\r\n" {
                line.clear();
                if !matches!(socket.read_line(&mut line).await, Ok(1..)) {
                    break;
                }
            }
            let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n").await;
        }
    });
    let stranger = RelayEndpoint::parse(&format!("ws://{stranger_addr}/ws")).unwrap();
    match probe(&LinkConfig::new(stranger)).await {
        Err(ProbeFailure::Failed(failure)) => assert_eq!(failure.kind, voltip_transport::FailureKind::NotRelay, "{failure}"),
        other => panic!("{other:?}"),
    }

    // A listener that accepts and then says nothing: the deadline ends the probe.
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let silent_addr = silent.local_addr().unwrap();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((socket, _)) = silent.accept().await {
            held.push(socket);
        }
    });
    let mut cfg = LinkConfig::new(RelayEndpoint::parse(&format!("ws://{silent_addr}/ws")).unwrap());
    cfg.connect_timeout = Duration::from_millis(300);
    assert_eq!(probe(&cfg).await, Err(ProbeFailure::Timeout));
}

/// `reconnect_now` while the link waits out a long backoff (docs/pairing.md 「重连」): it tries again
/// at once, and reaches the relay that has come back since, long before the backoff would end.
#[tokio::test]
async fn reconnect_now_cuts_a_backoff_short() {
    let addr = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let mut cfg = LinkConfig::new(RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap());
    cfg.reconnect = ReconnectPolicy { base: Duration::from_secs(600), max: Duration::from_secs(600), jitter: 0.0, max_attempts: None };
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let (_addr, _task) = RelayHandle::new(RelayConfig::default())
        .serve(addr, async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    link.reconnect_now();
    next_state(&mut ev, ConnectionState::Connected).await;
    link.send(RelayFrame::CreateSession { version: ProtocolVersion::CURRENT, ttl_secs: None }).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::SessionCreated { .. }));
    link.close().await;
    let _ = stop_tx.send(());
}

/// `reconnect_now` on a connected link whose socket died without a word (the path broke when the
/// network changed): the ping it sends at once goes unanswered, and the link reconnects after
/// `probe_timeout` instead of after the heartbeat's next ping and its pong timeout.
#[tokio::test]
async fn reconnect_now_drops_a_socket_that_no_longer_answers() {
    let mut cfg = LinkConfig::new(silent_relay().await);
    cfg.ping_interval = Duration::from_secs(600);
    cfg.pong_timeout = Duration::from_secs(600);
    cfg.probe_timeout = Duration::from_millis(200);
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    let asked = tokio::time::Instant::now();
    link.reconnect_now();
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    assert!(asked.elapsed() < Duration::from_secs(60), "the probe, not the heartbeat: {:?}", asked.elapsed());
    link.close().await;
}

/// `reconnect_now` on a healthy link: the relay answers the ping and nothing else happens.
#[tokio::test]
async fn reconnect_now_leaves_a_working_link_alone() {
    let (endpoint, stop) = relay().await;
    let mut cfg = LinkConfig::new(endpoint);
    cfg.probe_timeout = Duration::from_millis(300);
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    for _ in 0..3 {
        link.reconnect_now();
    }
    // Well past the probe's deadline the link is still the same one.
    let lost = tokio::time::timeout(Duration::from_millis(1_500), next_state(&mut ev, ConnectionState::Reconnecting)).await;
    assert!(lost.is_err(), "a link whose relay answers stays up");
    link.send(RelayFrame::CreateSession { version: ProtocolVersion::CURRENT, ttl_secs: None }).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::SessionCreated { .. }));
    link.close().await;
    let _ = stop.send(());
}

/// The next failure the link reports.
async fn next_failure(rx: &mut mpsc::Receiver<LinkEvent>) -> voltip_transport::LinkFailure {
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("event within 10 s").expect("channel open");
        if let LinkEvent::Failed(failure) = ev {
            return failure;
        }
    }
}

/// An attempt that fails says why before the link tries again (issue #193: the phone could only
/// say it was not connected): a port nobody listens on is `Refused`, a relay that goes away is
/// `Lost`, and the `Reconnecting` transition follows each.
#[tokio::test]
async fn a_failed_attempt_and_a_lost_connection_say_why() {
    use voltip_transport::FailureKind;
    // Bound without `listen`: nobody answers, and no other test's server can take the port.
    let refusing = tokio::net::TcpSocket::new_v4().unwrap();
    refusing.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let mut cfg = LinkConfig::new(RelayEndpoint::parse(&format!("ws://{}/ws", refusing.local_addr().unwrap())).unwrap());
    cfg.reconnect = ReconnectPolicy { base: Duration::from_secs(600), max: Duration::from_secs(600), jitter: 0.0, max_attempts: None };
    let (link, mut ev) = RelayLink::spawn(cfg);
    let failure = next_failure(&mut ev).await;
    assert_eq!(failure.kind, FailureKind::Refused, "{failure}");
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    link.close().await;

    let (endpoint, stop) = relay().await;
    let (link, mut ev) = RelayLink::spawn(LinkConfig::new(endpoint));
    next_state(&mut ev, ConnectionState::Connected).await;
    let _ = stop.send(());
    let failure = next_failure(&mut ev).await;
    assert_eq!(failure.kind, FailureKind::Lost, "{failure}");
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    link.close().await;
    drop(refusing);
}

/// Regression (issue #193): one of the relay's addresses could not be reached from mainland
/// China, and a phone that tried it first never connected. The link reaches the relay through
/// the next address of its name now. The silent address is a listener with no room left in its
/// queue: Linux and macOS drop the SYN of every further connection (Windows resets it instead,
/// which the link takes as one more failed address).
#[tokio::test]
async fn regression_a_relay_whose_first_address_never_answers_is_reached_through_the_next() {
    let (endpoint, _stop) = relay().await;
    let relay_addr: std::net::SocketAddr = endpoint.url().socket_addrs(|| None).unwrap()[0];
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let silent = socket.local_addr().unwrap();
    let _listener = socket.listen(0).unwrap();
    let _waiting = tokio::net::TcpStream::connect(silent).await.unwrap();
    let network = voltip_net::Network::with_plan(voltip_net::ProxyPlan::Off);
    network.set_resolver(move |_, _| Ok(vec![silent, relay_addr]));
    let mut cfg = LinkConfig::new(RelayEndpoint::parse("ws://relay.test/ws").unwrap());
    cfg.network = voltip_net::NetworkRef::new(&network);
    let (link, mut ev) = RelayLink::spawn(cfg);
    loop {
        let event = tokio::time::timeout(Duration::from_secs(10), ev.recv()).await.expect("event within 10 s").expect("channel open");
        match event {
            LinkEvent::State(change) if change.to == ConnectionState::Connected => break,
            LinkEvent::Failed(failure) => panic!("the silent address held the attempt: {failure}"),
            _ => {}
        }
    }
    link.close().await;
}

/// A relay that follows the policy in `dir`, with `min` as its minimum client version.
async fn relay_requiring(min: &str, dir: &std::path::Path) -> (RelayEndpoint, RelayHandle, tokio::sync::oneshot::Sender<()>) {
    let policy = dir.join("relay-policy.json");
    std::fs::write(&policy, format!(r#"{{"schema":1,"min_version":"{min}"}}"#)).unwrap();
    let handle = RelayHandle::new(RelayConfig::default());
    handle.watch_policy(voltip_relay::PolicyFiles::new(&policy, None));
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let (addr, _task) = handle
        .clone()
        .serve("127.0.0.1:0".parse().unwrap(), async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    (RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap(), handle, stop_tx)
}

/// docs/pairing.md 「最低版本」: a relay that requires a newer version refuses `hello` with
/// `client_too_old`; the link reports `TooOld` with the version, and instead of knocking every few
/// seconds it waits `too_old_retry`, which `reconnect_now` (the app back in front, another network)
/// still cuts short. The self-check's probe reports the same.
#[tokio::test]
async fn a_relay_that_requires_a_newer_version_makes_the_link_wait() {
    use voltip_transport::{FailureKind, ProbeFailure, probe};
    let dir = tempfile::tempdir().unwrap();
    let (endpoint, _handle, stop) = relay_requiring("9.9.9", dir.path()).await;
    let mut cfg = LinkConfig::new(endpoint.clone());
    cfg.client_version = "voltip/0.1.10".into();
    cfg.reconnect = ReconnectPolicy { base: Duration::from_millis(50), max: Duration::from_millis(50), jitter: 0.0, max_attempts: None };
    cfg.too_old_retry = Duration::from_secs(600);
    let (link, mut ev) = RelayLink::spawn(cfg.clone());
    let failure = next_failure(&mut ev).await;
    assert_eq!((failure.kind, failure.min_version.as_deref()), (FailureKind::TooOld, Some("9.9.9")), "{failure}");
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    let again = tokio::time::timeout(Duration::from_millis(1_500), next_failure(&mut ev)).await;
    assert!(again.is_err(), "the 50 ms backoff does not apply: {again:?}");
    link.reconnect_now();
    let failure = next_failure(&mut ev).await;
    assert_eq!(failure.kind, FailureKind::TooOld, "asked again at once");
    link.close().await;

    match probe(&cfg).await {
        Err(ProbeFailure::Failed(failure)) => assert_eq!((failure.kind, failure.min_version.as_deref()), (FailureKind::TooOld, Some("9.9.9"))),
        other => panic!("{other:?}"),
    }
    let _ = stop.send(());
}

/// A minimum raised while the link is up: the relay tells the connected client `client_too_old`
/// and closes it. The link reports `TooOld` with the version (not a lost connection) and waits as
/// after a refused `hello` (plan review 2026-10-27).
#[tokio::test]
async fn a_minimum_raised_while_connected_turns_the_link_too_old() {
    use voltip_transport::FailureKind;
    let dir = tempfile::tempdir().unwrap();
    let (endpoint, handle, stop) = relay_requiring("0.1.0", dir.path()).await;
    let mut cfg = LinkConfig::new(endpoint);
    cfg.client_version = "voltip/0.1.10".into();
    cfg.too_old_retry = Duration::from_secs(600);
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    let policy = dir.path().join("relay-policy.json");
    std::fs::write(&policy, r#"{"schema":1,"min_version":"0.2.0"}"#).unwrap();
    let file = std::fs::File::options().write(true).open(&policy).unwrap();
    file.set_modified(std::time::SystemTime::now() + Duration::from_secs(5)).unwrap();
    handle.reload_policy();
    let failure = next_failure(&mut ev).await;
    assert_eq!((failure.kind, failure.min_version.as_deref()), (FailureKind::TooOld, Some("0.2.0")), "{failure}");
    next_state(&mut ev, ConnectionState::Reconnecting).await;
    link.close().await;
    let _ = stop.send(());
}

// ---- device tickets (docs/pairing.md 「设备票据」) ----

/// A ticket source for the tests: `refresh_now` hands out the next ticket of `queue`.
#[derive(Debug)]
struct FakeTickets {
    current: parking_lot::Mutex<Option<voltip_access::Ticket>>,
    queue: parking_lot::Mutex<Vec<String>>,
    refreshes: std::sync::atomic::AtomicUsize,
    tx: tokio::sync::watch::Sender<u64>,
}

impl FakeTickets {
    fn new(current: Option<String>, queue: Vec<String>) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self {
            current: parking_lot::Mutex::new(current.map(voltip_access::Ticket::new)),
            queue: parking_lot::Mutex::new(queue),
            refreshes: std::sync::atomic::AtomicUsize::new(0),
            tx: tokio::sync::watch::channel(0).0,
        })
    }

    fn give(&self, ticket: String) {
        *self.current.lock() = Some(voltip_access::Ticket::new(ticket));
        self.tx.send_modify(|n| *n += 1);
    }
}

impl voltip_access::TicketSource for FakeTickets {
    fn current(&self) -> Option<voltip_access::Ticket> {
        self.current.lock().clone()
    }
    fn refresh_now(&self) {
        self.refreshes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let next = self.queue.lock().pop();
        if let Some(next) = next {
            self.give(next);
        }
    }
    fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.tx.subscribe()
    }
}

fn ticket_key() -> voltip_relay::ticket::TicketKey {
    voltip_relay::ticket::TicketKey::new(&[9; 32]).unwrap()
}

fn valid_ticket() -> String {
    let exp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 3600;
    ticket_key().issue(&voltip_relay::ticket::TicketPayload { v: 1, d: "dev".into(), ver: "0.3.1".into(), exp, scope: vec!["relay".into()] })
}

/// A relay with the ticket key; `policy` is its policy file's text.
async fn ticketed_relay(policy: &str) -> (RelayHandle, RelayEndpoint, tokio::sync::oneshot::Sender<()>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("relay-policy.json");
    std::fs::write(&path, policy).unwrap();
    let handle = RelayHandle::new(RelayConfig { ticket_key: Some(ticket_key()), ..RelayConfig::default() });
    handle.watch_policy(voltip_relay::PolicyFiles::new(&path, None));
    handle.reload_policy();
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let (addr, _task) = handle
        .clone()
        .serve("127.0.0.1:0".parse().unwrap(), async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    (handle, RelayEndpoint::parse(&format!("ws://{addr}/ws")).unwrap(), stop_tx, dir)
}

fn auth_ok(handle: &RelayHandle) -> u64 {
    handle.stats_report().hours.iter().map(|h| h.auth.ok).sum()
}

const CHANNEL: &str = "abababababababababababababababababababababababababababababababab";

fn attach() -> RelayFrame {
    RelayFrame::Attach { version: ProtocolVersion::CURRENT, channel: CHANNEL.into() }
}

/// The build's own relay is shown the ticket before the link says it is connected, and a new
/// ticket while connected; the owner never sees the relay's answers to `auth`.
#[tokio::test]
async fn the_builds_relay_is_shown_the_ticket_before_connected_and_on_renewal() {
    let (handle, endpoint, stop, _dir) = ticketed_relay(r#"{"schema":1}"#).await;
    let tickets = FakeTickets::new(Some(valid_ticket()), Vec::new());
    let mut cfg = LinkConfig::new(endpoint);
    cfg.ticket = Some(tickets.clone());
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    assert_eq!(auth_ok(&handle), 1, "authenticated before Connected");
    tickets.give(valid_ticket());
    tokio::time::timeout(Duration::from_secs(10), async {
        while auth_ok(&handle) < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the renewed ticket reaches the relay");
    link.send(attach()).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::Attached { .. }), "no auth_ack in between");
    link.close().await;
    let _ = stop.send(());
}

/// Regression guard (plan review 2026-11-03, round 1): a relay the user entered never receives
/// a ticket, however it asks; nor does the connectivity check.
#[tokio::test]
async fn regression_a_relay_without_a_ticket_source_gets_no_ticket_and_neither_does_the_probe() {
    let (handle, endpoint, stop, _dir) = ticketed_relay(r#"{"schema":1}"#).await;
    let (link, mut ev) = RelayLink::spawn(LinkConfig::new(endpoint.clone()));
    next_state(&mut ev, ConnectionState::Connected).await;
    link.send(attach()).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::Attached { .. }), "counting: served without a ticket");
    let mut cfg = LinkConfig::new(endpoint);
    cfg.ticket = Some(FakeTickets::new(Some(valid_ticket()), Vec::new()));
    voltip_transport::probe(&cfg).await.unwrap();
    let hour = handle.stats_report().hours.last().cloned().unwrap();
    assert_eq!((hour.auth.ok, hour.auth.invalid), (0, 0), "no ticket reached the relay");
    assert_eq!(hour.auth.unauthenticated, 1, "the link's attach was counted unauthenticated");
    link.close().await;
    let _ = stop.send(());
}

/// Regression (plan review 2026-11-03, round 2): `ticket_required` must lead back to a working
/// connection. The relay refuses the first ticket and then the `attach`; the link asks for a new
/// ticket, reconnects, authenticates, and the owner's `attach` on `Connected` succeeds.
#[tokio::test]
async fn regression_ticket_required_refreshes_reconnects_and_the_attach_succeeds() {
    let (handle, endpoint, stop, _dir) = ticketed_relay(r#"{"schema":1,"min_version":"0.3.0","require_ticket":true}"#).await;
    let tickets = FakeTickets::new(Some("forged.ticket".into()), vec![valid_ticket(), valid_ticket()]);
    let mut cfg = LinkConfig::new(endpoint);
    cfg.client_version = "voltip/0.3.1".into();
    cfg.ticket = Some(tickets.clone());
    cfg.reconnect = ReconnectPolicy { base: Duration::from_millis(50), max: Duration::from_millis(50), jitter: 0.0, max_attempts: None };
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    // The forged ticket was refused and a new one asked for at once; this connection goes on
    // unauthenticated, so its attach is refused and the link starts over.
    link.send(attach()).await.unwrap();
    let mut failed = None;
    loop {
        match tokio::time::timeout(Duration::from_secs(10), ev.recv()).await.expect("events").expect("open") {
            LinkEvent::Failed(f) => failed = Some(f.kind),
            LinkEvent::State(c) if c.to == ConnectionState::Connected => break,
            _ => {}
        }
    }
    assert_eq!(failed, Some(voltip_transport::FailureKind::Ticket));
    link.send(attach()).await.unwrap();
    assert!(matches!(next_frame(&mut ev).await, RelayFrame::Attached { .. }));
    assert!(tickets.refreshes.load(std::sync::atomic::Ordering::SeqCst) >= 2, "after the refused ticket and after ticket_required");
    assert!(auth_ok(&handle) >= 1);
    link.close().await;
    let _ = stop.send(());
}

/// Without a ticket the link asks for one and waits for it a moment before connecting.
#[tokio::test]
async fn without_a_ticket_the_link_asks_for_one_and_waits_a_moment() {
    let (handle, endpoint, stop, _dir) = ticketed_relay(r#"{"schema":1}"#).await;
    let tickets = FakeTickets::new(None, vec![valid_ticket()]);
    let mut cfg = LinkConfig::new(endpoint.clone());
    cfg.ticket = Some(tickets.clone());
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    assert_eq!(auth_ok(&handle), 1);
    link.close().await;
    // None comes: it connects without one once the wait is over.
    let mut cfg = LinkConfig::new(endpoint);
    cfg.ticket = Some(FakeTickets::new(None, Vec::new()));
    cfg.ticket_wait = Duration::from_millis(200);
    let (link, mut ev) = RelayLink::spawn(cfg);
    next_state(&mut ev, ConnectionState::Connected).await;
    link.close().await;
    let _ = stop.send(());
}

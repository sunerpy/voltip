//! A fake Home Assistant for the client's tests (docs/dictation.md §36): the WebSocket API at
//! `/api/websocket` on 127.0.0.1 as Home Assistant 2026.11.3 speaks it — `auth_required`, the
//! token, `auth_ok` or `auth_invalid`, then the commands' results and `assist_pipeline/run`'s
//! events — answering as its [`Script`] says, or stalling at a step, breaking the connection,
//! refusing a command. It records the handshake and every message it receives. Beside it: a
//! recording HTTP proxy, a server that answers TLS with plain text, and a port nobody listens on.
//! Every address is a placeholder or this computer's own.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used)]

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::{JoinHandle, JoinSet};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::frame::Frame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::{Data, OpCode};
use voltip_core::home::{HomeOutcome, HomeRun};

/// The token the fake takes, unless the script says another.
pub const TOKEN: &str = "eyJhbGciOiJIUzI1NiJ9.fake-home-token.sig";
/// The version it reports.
pub const VERSION: &str = "2026.11.3";
/// The id of the conversation [`Run::Answer`]'s answers belong to, unless the output names another.
pub const CONVERSATION: &str = "01JQ0FAKEC0NVERSAT10N00000";

/// Where the fake stops answering, for good.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stall {
    /// Takes the TCP connection and never answers the WebSocket handshake.
    Handshake,
    /// Upgrades and never sends `auth_required`.
    AuthRequired,
    /// Reads the token and never answers it.
    AuthOk,
    /// Never answers the command of this type.
    Command(&'static str),
}

/// How the fake breaks the connection when the command of a type comes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Drops the TCP connection without a close frame (Home Assistant restarting).
    Drop,
    /// Resets the TCP connection.
    Reset,
    /// Sends a close frame.
    Close,
    /// Answers with a text frame that is not UTF-8.
    BadFrame,
    /// Answers with text that is not JSON.
    NotJson,
}

/// What `assist_pipeline/run` does once it has confirmed the subscription and sent `run-start`.
#[derive(Clone, Debug)]
pub enum Run {
    /// `intent-start`, a decoy `intent-end` of another subscription, the `intent-end` with this
    /// `intent_output`, `run-end`.
    Answer(Value),
    /// An `error` event with this code, then `run-end`.
    Fail(&'static str),
    /// `run-end` alone: no `intent-end`.
    Unanswered,
    /// Nothing more.
    Silent,
}

/// How the fake answers.
#[derive(Clone, Debug)]
pub struct Script {
    /// The token it takes.
    pub token: String,
    /// Refuse the WebSocket handshake with this HTTP status.
    pub handshake_status: Option<u16>,
    /// The first message, instead of `auth_required`.
    pub first: Option<Value>,
    /// The answer to the token, instead of `auth_ok` (a token it takes).
    pub auth_answer: Option<Value>,
    /// Where it stops answering.
    pub stall: Option<Stall>,
    /// The command at which it breaks the connection, and how.
    pub fault: Option<(&'static str, Fault)>,
    /// Commands it refuses, with the error code.
    pub refuse: Vec<(&'static str, &'static str)>,
    /// `get_config`'s result.
    pub config: Value,
    /// `config/area_registry/list`'s result.
    pub areas: Value,
    /// `config/device_registry/list`'s result.
    pub devices: Value,
    /// `config/entity_registry/list`'s result.
    pub entities: Value,
    /// The extended entries `config/entity_registry/get_entries` gives, by entity id; an id that
    /// is not here is `null`.
    pub entries: Value,
    /// What `assist_pipeline/run` does.
    pub run: Run,
    /// How long it takes for every registry answer.
    pub delay: Duration,
}

impl Default for Script {
    fn default() -> Self {
        Self {
            token: TOKEN.to_owned(),
            handshake_status: None,
            first: None,
            auth_answer: None,
            stall: None,
            fault: None,
            refuse: Vec::new(),
            config: json!({ "version": VERSION, "language": "zh-Hans", "location_name": "我的家", "latitude": 39.9, "internal_url": "http://192.168.1.20:8123" }),
            areas: json!([]),
            devices: json!([]),
            entities: json!([]),
            entries: json!({}),
            run: Run::Answer(output("action_done", "已打开客厅灯", json!({ "success": [], "failed": [] }))),
            delay: Duration::ZERO,
        }
    }
}

/// An `intent_output` of `kind` saying `speech`, with `data`, in the conversation
/// [`CONVERSATION`].
pub fn output(kind: &str, speech: &str, data: Value) -> Value {
    json!({
        "response": {
            "speech": { "plain": { "speech": speech, "extra_data": null } },
            "card": {},
            "language": "zh-cn",
            "response_type": kind,
            "data": data,
        },
        "conversation_id": CONVERSATION,
        "continue_conversation": false,
    })
}

/// What the fake saw.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    /// TCP connections it took.
    pub connections: usize,
    /// The handshake's request target (path and query).
    pub target: Option<String>,
    /// The handshake's headers.
    pub headers: Vec<(String, String)>,
    /// Every message it received, in order.
    pub messages: Vec<Value>,
}

/// A fake Home Assistant on 127.0.0.1; stops when dropped.
pub struct FakeHa {
    /// Its address, `http://127.0.0.1:<port>`.
    pub url: String,
    /// Its socket address.
    pub addr: SocketAddr,
    seen: Arc<Mutex<Seen>>,
    task: JoinHandle<()>,
}

impl FakeHa {
    /// Serve `script`.
    pub async fn start(script: Script) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Seen::default()));
        let script = Arc::new(script);
        let record = Arc::clone(&seen);
        let task = tokio::spawn(async move {
            // Dropping the set when the fake stops ends every connection with it.
            let mut sessions = JoinSet::new();
            while let Ok((tcp, _)) = listener.accept().await {
                while sessions.try_join_next().is_some() {}
                sessions.spawn(session(tcp, Arc::clone(&script), Arc::clone(&record)));
            }
        });
        Self { url: format!("http://{addr}"), addr, seen, task }
    }

    /// What it saw so far.
    pub fn seen(&self) -> Seen {
        self.seen.lock().clone()
    }

    /// The commands of `kind` it received, in order.
    pub fn commands(&self, kind: &str) -> Vec<Value> {
        self.seen.lock().messages.iter().filter(|m| m["type"] == json!(kind)).cloned().collect()
    }
}

impl Drop for FakeHa {
    fn drop(&mut self) {
        self.task.abort();
    }
}

type Socket = WebSocketStream<TcpStream>;

// tungstenite's handshake callback returns its `ErrorResponse` by value.
#[allow(clippy::result_large_err)]
async fn session(tcp: TcpStream, script: Arc<Script>, seen: Arc<Mutex<Seen>>) {
    seen.lock().connections += 1;
    // Its answers come in several small messages; without this, each waits for the client's
    // delayed acknowledgement of the one before.
    tcp.set_nodelay(true).unwrap();
    if script.stall == Some(Stall::Handshake) {
        return hold(tcp).await;
    }
    if matches!(script.fault, Some((_, Fault::Reset))) {
        tcp.set_zero_linger().unwrap();
    }
    let record = Arc::clone(&seen);
    let status = script.handshake_status;
    let callback = move |request: &Request, response: Response| {
        let mut seen = record.lock();
        seen.target = Some(request.uri().to_string());
        seen.headers = request.headers().iter().map(|(name, value)| (name.to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned())).collect();
        match status {
            Some(code) => {
                let mut refusal = ErrorResponse::new(Some("404: Not Found".into()));
                *refusal.status_mut() = StatusCode::from_u16(code).unwrap();
                Err(refusal)
            }
            None if request.uri().path() != "/api/websocket" => {
                let mut refusal = ErrorResponse::new(None);
                *refusal.status_mut() = StatusCode::NOT_FOUND;
                Err(refusal)
            }
            None => Ok(response),
        }
    };
    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, callback).await else { return };
    // Home Assistant's heartbeat may ping at any time: the client passes over it.
    let _ = ws.send(Message::Ping(Vec::new().into())).await;
    if script.stall == Some(Stall::AuthRequired) {
        return hold(ws).await;
    }
    send(&mut ws, script.first.clone().unwrap_or_else(|| json!({ "type": "auth_required", "ha_version": VERSION }))).await;
    let Some(auth) = receive(&mut ws, &seen).await else { return };
    if auth["access_token"] != json!(script.token) {
        send(&mut ws, json!({ "type": "auth_invalid", "message": "Invalid access token or password" })).await;
        let _ = ws.close(None).await;
        return;
    }
    if script.stall == Some(Stall::AuthOk) {
        return hold(ws).await;
    }
    send(&mut ws, script.auth_answer.clone().unwrap_or_else(|| json!({ "type": "auth_ok", "ha_version": VERSION }))).await;
    while let Some(message) = receive(&mut ws, &seen).await {
        let id = message["id"].clone();
        let kind = message["type"].as_str().unwrap_or_default().to_owned();
        if matches!(script.stall, Some(Stall::Command(at)) if at == kind) {
            return hold(ws).await;
        }
        if let Some((_, fault)) = script.fault.filter(|(at, _)| *at == kind) {
            match fault {
                // Dropped as it is: the reset was armed before the handshake.
                Fault::Drop | Fault::Reset => return,
                Fault::Close => {
                    let _ = ws.close(None).await;
                    return;
                }
                Fault::BadFrame => {
                    let frame = Frame::message(vec![0xff, 0xfe, 0xfd], OpCode::Data(Data::Text), true);
                    let _ = ws.send(Message::Frame(frame)).await;
                    return hold(ws).await;
                }
                Fault::NotJson => {
                    let _ = ws.send(Message::text("<html>500 Internal Server Error</html>")).await;
                    return hold(ws).await;
                }
            }
        }
        if let Some((_, code)) = script.refuse.iter().find(|(at, _)| *at == kind) {
            let error = json!({ "id": id, "type": "result", "success": false, "error": { "code": code, "message": "refused by the fake" } });
            send(&mut ws, error).await;
            continue;
        }
        match kind.as_str() {
            "get_config" => {
                // Another subscription's event first: the client waits for its own result.
                send(&mut ws, event(&json!(id.as_u64().unwrap() + 100), "state_changed", json!({}))).await;
                send(&mut ws, result(&id, script.config.clone())).await;
            }
            "config/area_registry/list" => registry(&mut ws, &script, &id, script.areas.clone()).await,
            "config/device_registry/list" => registry(&mut ws, &script, &id, script.devices.clone()).await,
            "config/entity_registry/list" => registry(&mut ws, &script, &id, script.entities.clone()).await,
            "config/entity_registry/get_entries" => {
                let entries: serde_json::Map<String, Value> = message["entity_ids"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| (id.as_str().unwrap().to_owned(), script.entries.get(id.as_str().unwrap()).cloned().unwrap_or(Value::Null)))
                    .collect();
                registry(&mut ws, &script, &id, Value::Object(entries)).await;
            }
            "assist_pipeline/run" => run(&mut ws, &script, &id).await,
            _ => {
                let error = json!({ "id": id, "type": "result", "success": false, "error": { "code": "unknown_command", "message": "Unknown command." } });
                send(&mut ws, error).await;
            }
        }
    }
}

/// A registry's answer, after the script's delay.
async fn registry(ws: &mut Socket, script: &Script, id: &Value, list: Value) {
    tokio::time::sleep(script.delay).await;
    send(ws, result(id, list)).await;
}

/// `assist_pipeline/run`: the subscription confirmed, `run-start`, then what the script says.
async fn run(ws: &mut Socket, script: &Script, id: &Value) {
    send(ws, result(id, Value::Null)).await;
    send(ws, event(id, "run-start", json!({ "pipeline": "01hx3k9", "language": "zh-cn", "conversation_id": CONVERSATION }))).await;
    match &script.run {
        Run::Answer(output) => {
            send(ws, event(id, "intent-start", json!({ "engine": "conversation.home_assistant", "language": "zh-cn" }))).await;
            // Another subscription's answer first: the client reads only its own.
            let other = json!(id.as_u64().unwrap() + 100);
            send(ws, event(&other, "intent-end", json!({ "intent_output": self::output("error", "decoy", json!({ "code": "unknown" })) }))).await;
            send(ws, event(id, "intent-end", json!({ "processed_locally": true, "intent_output": output }))).await;
            send(ws, event(id, "run-end", Value::Null)).await;
        }
        Run::Fail(code) => {
            send(ws, event(id, "error", json!({ "code": code, "message": "Unexpected error during intent recognition" }))).await;
            send(ws, event(id, "run-end", Value::Null)).await;
        }
        Run::Unanswered => send(ws, event(id, "run-end", Value::Null)).await,
        Run::Silent => {}
    }
}

fn result(id: &Value, result: Value) -> Value {
    json!({ "id": id, "type": "result", "success": true, "result": result })
}

fn event(id: &Value, kind: &str, data: Value) -> Value {
    json!({ "id": id, "type": "event", "event": { "type": kind, "data": data, "timestamp": "2026-11-28T12:00:00+00:00" } })
}

async fn send(ws: &mut Socket, message: Value) {
    let _ = ws.send(Message::text(message.to_string())).await;
}

/// The next JSON message, recorded; `None` when the client is gone.
async fn receive(ws: &mut Socket, seen: &Mutex<Seen>) -> Option<Value> {
    loop {
        match ws.next().await? {
            Ok(Message::Text(text)) => {
                let value: Value = serde_json::from_str(text.as_str()).unwrap();
                seen.lock().messages.push(value.clone());
                return Some(value);
            }
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

/// Keep `it` open and answer nothing, until the fake stops.
async fn hold<T>(it: T) {
    let _open = it;
    std::future::pending::<()>().await;
}

/// How a [`FakeProxy`] answers `CONNECT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProxyAnswer {
    /// 403 Forbidden.
    Refuse,
    /// Nothing, ever.
    Silent,
}

/// An HTTP proxy that records the request line of every connection and answers as told; stops
/// when dropped.
pub struct FakeProxy {
    /// Its address, `http://127.0.0.1:<port>`.
    pub url: String,
    asked: Arc<Mutex<Vec<String>>>,
    task: JoinHandle<()>,
}

impl FakeProxy {
    /// A proxy answering `answer`.
    pub async fn start(answer: ProxyAnswer) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&asked);
        let task = tokio::spawn(async move {
            let mut tunnels = JoinSet::new();
            while let Ok((mut tcp, _)) = listener.accept().await {
                let record = Arc::clone(&record);
                tunnels.spawn(async move {
                    let head = read_head(&mut tcp).await;
                    record.lock().push(head.lines().next().unwrap_or_default().to_owned());
                    match answer {
                        ProxyAnswer::Refuse => {
                            let _ = tcp.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n").await;
                        }
                        ProxyAnswer::Silent => hold(tcp).await,
                    }
                });
            }
        });
        Self { url: format!("http://{addr}"), asked, task }
    }

    /// The request line of every connection, in order.
    pub fn asked(&self) -> Vec<String> {
        self.asked.lock().clone()
    }
}

impl Drop for FakeProxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// An HTTP request's head, up to its blank line (8 KiB at most).
async fn read_head(tcp: &mut TcpStream) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while head.len() < 8192 && !head.ends_with(b"\r\n\r\n") {
        match tcp.read(&mut byte).await {
            Ok(1) => head.push(byte[0]),
            _ => break,
        }
    }
    String::from_utf8_lossy(&head).into_owned()
}

/// A server that answers whatever comes with a plain HTTP error: what a client speaking TLS to a
/// plain HTTP port gets. Stops when the returned handle is dropped.
pub async fn plain_text() -> (SocketAddr, AbortOnDrop) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let task = tokio::spawn(async move {
        let mut peers = JoinSet::new();
        while let Ok((mut tcp, _)) = listener.accept().await {
            peers.spawn(async move {
                let mut hello = [0u8; 512];
                let _ = tcp.read(&mut hello).await;
                let _ = tcp.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n").await;
                hold(tcp).await;
            });
        }
    });
    (addr, AbortOnDrop(task))
}

/// Aborts its task when dropped.
pub struct AbortOnDrop(JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// A port of 127.0.0.1 that nothing listens on for as long as the returned socket lives: bound
/// without `listen`, so no other test's server takes it.
pub fn dead_port() -> (u16, tokio::net::TcpSocket) {
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    (socket.local_addr().unwrap().port(), socket)
}

/// `call` within `limit`, or the test fails instead of hanging.
pub async fn within<T>(limit: Duration, call: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(limit, call).await.expect("the call did not end")
}

/// The check of a take nobody cancelled: its command may go out.
pub fn may_send() -> bool {
    true
}

/// The answer of a command that went out.
pub fn answered(run: HomeRun) -> HomeOutcome {
    match run {
        HomeRun::Answered(outcome) => outcome,
        HomeRun::Cancelled => panic!("called off although the take let it out"),
    }
}

//! The client's pure parts: where a connection goes, what Home Assistant's answers read as, and how
//! a failure is classified. `tests/client.rs` runs the client against a fake Home Assistant.

use super::*;

fn target_of(url: &str) -> Target {
    target(url).unwrap_or_else(|e| panic!("{url}: {e}"))
}

/// docs/dictation.md §36 (12): plain http only on the local network, as `ws://`, dialled directly;
/// https anywhere as `wss://`, directly on the local network and through the plan elsewhere; the
/// WebSocket under the address's path.
#[test]
fn a_connection_goes_directly_on_the_local_network_and_through_the_plan_elsewhere() {
    let cases = [
        ("http://192.168.1.20:8123", "ws://192.168.1.20:8123/api/websocket", true, false),
        ("http://10.0.0.5:8123/", "ws://10.0.0.5:8123/api/websocket", true, false),
        ("http://172.16.0.9:8123", "ws://172.16.0.9:8123/api/websocket", true, false),
        ("http://169.254.3.4:8123", "ws://169.254.3.4:8123/api/websocket", true, false),
        ("http://127.0.0.1:8123", "ws://127.0.0.1:8123/api/websocket", true, false),
        ("http://localhost:8123", "ws://localhost:8123/api/websocket", true, false),
        ("http://[fd00::20]:8123", "ws://[fd00::20]:8123/api/websocket", true, false),
        ("http://[fe80::1]:8123", "ws://[fe80::1]:8123/api/websocket", true, false),
        ("https://192.168.1.20:8123", "wss://192.168.1.20:8123/api/websocket", true, true),
        ("https://ha.example.com", "wss://ha.example.com/api/websocket", false, true),
        ("https://ha.example.com:8443/", "wss://ha.example.com:8443/api/websocket", false, true),
        ("https://example.com/ha", "wss://example.com/ha/api/websocket", false, true),
        ("https://example.com/ha/", "wss://example.com/ha/api/websocket", false, true),
        ("https://homeassistant.local:8123", "wss://homeassistant.local:8123/api/websocket", false, true),
    ];
    for (url, socket, direct, secure) in cases {
        assert_eq!(target_of(url), Target { socket: Url::parse(socket).unwrap(), direct, secure }, "{url}");
    }
}

/// An address that cannot be Home Assistant's is refused with the rule's reason, before any
/// connection: plain http off the local network above all, since the token would cross it in the
/// clear.
#[test]
fn an_address_the_rule_refuses_is_unreachable_with_its_reason() {
    for (url, reason) in [
        ("http://ha.example.com:8123", voltip_core::home::HomeUrlError::PlainHttp),
        ("http://homeassistant.local:8123", voltip_core::home::HomeUrlError::PlainHttp),
        ("http://8.8.8.8:8123", voltip_core::home::HomeUrlError::PlainHttp),
        ("ws://192.168.1.20:8123", voltip_core::home::HomeUrlError::Scheme),
        ("not a url", voltip_core::home::HomeUrlError::Invalid),
        ("https://user:pw@ha.example.com", voltip_core::home::HomeUrlError::Credentials),
    ] {
        let refused = target(url).unwrap_err();
        assert_eq!(refused, failure(HomeFailure::Unreachable, reason.to_string()), "{url}");
        assert!(!refused.to_string().contains("example") && !refused.to_string().contains("8.8.8.8"), "no host in {refused}");
    }
}

fn response(kind: &str, data: Value) -> Value {
    json!({
        "response": {
            "speech": { "plain": { "speech": "已打开客厅灯", "extra_data": null } },
            "card": {},
            "language": "zh-cn",
            "response_type": kind,
            "data": data,
        },
        "conversation_id": "01JQ0000000000000000000000",
        "continue_conversation": false,
    })
}

fn named(name: &str, kind: &str, id: Option<&str>) -> HomeTarget {
    HomeTarget { name: name.into(), kind: kind.into(), id: id.map(str::to_owned) }
}

/// An `intent-end`'s output (Home Assistant 2026.11.3's conversation result): the kind, the
/// sentence, what was done and what was not, the conversation and whether a reply is expected.
#[test]
fn an_intent_output_reads_as_the_answer() {
    let done = response(
        "action_done",
        json!({
            "success": [{ "name": "客厅灯", "type": "entity", "id": "light.living_room" }, { "name": "客厅", "type": "area", "id": "living_room" }],
            "failed": [{ "name": "落地灯", "type": "entity", "id": null }],
        }),
    );
    let outcome = outcome_of(&done, 420).unwrap();
    assert_eq!(
        outcome.answer,
        HomeAnswer {
            kind: HomeAnswerKind::ActionDone,
            speech: Some("已打开客厅灯".into()),
            success: vec![named("客厅灯", "entity", Some("light.living_room")), named("客厅", "area", Some("living_room"))],
            failed: vec![named("落地灯", "entity", None)],
            continue_conversation: false,
        }
    );
    assert_eq!((outcome.conversation_id.as_deref(), outcome.latency_ms), (Some("01JQ0000000000000000000000"), 420));

    let mut asked = response("query_answer", json!({ "success": [], "failed": [] }));
    asked["continue_conversation"] = json!(true);
    asked["conversation_id"] = Value::Null;
    let outcome = outcome_of(&asked, 1).unwrap();
    assert_eq!(outcome.answer.kind, HomeAnswerKind::QueryAnswer);
    assert!(outcome.answer.continue_conversation && outcome.conversation_id.is_none());
    assert!(outcome.answer.success.is_empty() && outcome.answer.failed.is_empty());

    let refused = outcome_of(&response("error", json!({ "code": "no_valid_targets" })), 1).unwrap();
    assert_eq!(refused.answer.kind, HomeAnswerKind::Error { code: "no_valid_targets".into() });
    assert_eq!(refused.answer.speech.as_deref(), Some("已打开客厅灯"), "Home Assistant's own words, whatever the kind");
    let coded = outcome_of(&response("error", json!({})), 1).unwrap();
    assert_eq!(coded.answer.kind, HomeAnswerKind::Error { code: "unknown".into() }, "an error without its code still reads");

    // Deprecated in 2026.3, still sent by some integrations: an action done, what failed listed.
    let partial = outcome_of(&response("partial_action_done", json!({ "success": [], "failed": [{ "name": "台灯", "type": "entity" }] })), 1).unwrap();
    assert_eq!((partial.answer.kind, partial.answer.failed.len()), (HomeAnswerKind::ActionDone, 1));
    for unknown in [json!("suggestion"), json!(7), Value::Null] {
        let mut newer = response("x", json!({}));
        newer["response"]["response_type"] = unknown.clone();
        assert_eq!(outcome_of(&newer, 1).unwrap().answer.kind, HomeAnswerKind::Unknown, "{unknown}");
    }
}

/// An output without a response is no answer; a response without a sentence or targets is one,
/// with nothing to show but its kind.
#[test]
fn an_output_without_a_response_is_a_protocol_failure() {
    for output in [Value::Null, json!({}), json!({ "response": "好" }), json!({ "conversation_id": "x" })] {
        assert_eq!(outcome_of(&output, 1).unwrap_err(), failure(HomeFailure::Protocol, "no response"), "{output}");
    }
    let bare = outcome_of(&json!({ "response": { "response_type": "action_done" } }), 1).unwrap();
    assert_eq!(
        bare.answer,
        HomeAnswer { kind: HomeAnswerKind::ActionDone, speech: None, success: Vec::new(), failed: Vec::new(), continue_conversation: false }
    );
    assert_eq!(bare.conversation_id, None);
}

/// What Home Assistant says is untrusted: the sentence is trimmed and cut at
/// [`MAX_SPEECH_CHARS`], a blank one is none; each list keeps [`MAX_TARGETS`] targets with names
/// of at most [`MAX_NAME_CHARS`], one without a name left out; a conversation id with white space,
/// a control character or past [`MAX_CONVERSATION_ID_CHARS`] is not carried on; a code with
/// anything but ASCII letters, digits, `_`, `-` and `.` reads as `unknown`.
#[test]
fn untrusted_answers_are_bounded() {
    let mut long = response("action_done", json!({}));
    long["response"]["speech"]["plain"]["speech"] = json!(format!("  {}  ", "好".repeat(MAX_SPEECH_CHARS + 50)));
    let many: Vec<Value> = (0..MAX_TARGETS + 20).map(|i| json!({ "name": format!("灯{i}"), "type": "entity" })).collect();
    long["response"]["data"] = json!({ "success": many, "failed": [{ "type": "entity" }, { "name": "  ", "type": "entity" }, { "name": "长".repeat(MAX_NAME_CHARS + 1), "type": "<b>" }] });
    let outcome = outcome_of(&long, 1).unwrap();
    assert_eq!(outcome.answer.speech.as_ref().map(|s| s.chars().count()), Some(MAX_SPEECH_CHARS));
    assert_eq!(outcome.answer.success.len(), MAX_TARGETS);
    assert_eq!(outcome.answer.success[MAX_TARGETS - 1].name, format!("灯{}", MAX_TARGETS - 1));
    assert_eq!(outcome.answer.failed, vec![named(&"长".repeat(MAX_NAME_CHARS), "unknown", None)]);
    let mut blank = response("action_done", json!({}));
    blank["response"]["speech"]["plain"]["speech"] = json!(" \n ");
    assert_eq!(outcome_of(&blank, 1).unwrap().answer.speech, None);

    let longest = "c".repeat(MAX_CONVERSATION_ID_CHARS);
    assert_eq!(conversation_of(Some(&json!(longest))), Some(longest.clone()));
    for bad in [json!("c".repeat(MAX_CONVERSATION_ID_CHARS + 1)), json!(""), json!("01J Q"), json!("01J\u{7}"), json!(42), Value::Null] {
        assert_eq!(conversation_of(Some(&bad)), None, "{bad}");
    }
    assert_eq!(conversation_of(None), None);

    for good in ["no_valid_targets", "pipeline-not-found", "intent.failed", "E42"] {
        assert_eq!(code_of(Some(&json!(good))), good);
    }
    for bad in [json!(""), json!("x".repeat(65)), json!("没有"), json!("a b"), json!("a\nb"), json!(7), Value::Null] {
        assert_eq!(code_of(Some(&bad)), "unknown", "{bad}");
    }
    assert_eq!(code_of(None), "unknown");
}

/// Home Assistant's refusals by their codes: a missing pipeline, a command the token's user may
/// not run, its own timeout; anything else is a failure with its code.
#[test]
fn refusals_read_by_their_codes() {
    assert_eq!(refusal(Some(&json!("pipeline-not-found"))), HomeError::new(HomeFailure::PipelineNotFound));
    assert_eq!(refusal(Some(&json!("unauthorized"))), failure(HomeFailure::Auth, "unauthorized"));
    assert_eq!(refusal(Some(&json!("timeout"))), failure(HomeFailure::Timeout, "timeout"));
    for code in ["intent-failed", "intent-not-supported", "unknown_command", "home_assistant_error"] {
        assert_eq!(refusal(Some(&json!(code))), failure(HomeFailure::Protocol, code));
    }
    assert_eq!(refusal(Some(&json!("Pipeline not found: id=01hx"))), failure(HomeFailure::Protocol, "unknown"), "a message is not a code");
    assert_eq!(refusal(None), failure(HomeFailure::Protocol, "unknown"));
}

/// `get_config`'s version, language and home name, each bounded; anything but an object is no
/// configuration.
#[test]
fn the_configuration_reads_its_version_language_and_home_name() {
    let config = json!({
        "version": "2026.11.3",
        "language": "zh-Hans",
        "location_name": "我的家",
        "latitude": 39.9,
        "internal_url": "http://192.168.1.20:8123",
    });
    assert_eq!(
        info_of(&config).unwrap(),
        HomeInfo { version: Some("2026.11.3".into()), language: Some("zh-Hans".into()), location_name: Some("我的家".into()) }
    );
    assert_eq!(info_of(&json!({ "version": 2026, "location_name": " " })).unwrap(), HomeInfo::default());
    for odd in [Value::Null, json!([]), json!("2026.11.3")] {
        assert_eq!(info_of(&odd).unwrap_err(), failure(HomeFailure::Protocol, "unexpected answer"), "{odd}");
    }
}

/// The registries as Home Assistant 2026.11.3 lists them: areas with their aliases; devices with
/// both names and whether they are disabled; entities with their domain, names, category and
/// state, the aliases from `get_entries` (`null`, the computed full name, left out).
#[test]
fn the_registries_read_as_names() {
    let areas = json!([
        { "area_id": "living_room", "name": "客厅", "aliases": ["起居室", null, 3], "floor_id": null },
        { "area_id": "study", "aliases": [] },
    ]);
    assert_eq!(
        areas_of(&areas).unwrap(),
        [HomeArea { name: "客厅".into(), aliases: vec!["起居室".into()] }, HomeArea { name: String::new(), aliases: Vec::new() }]
    );
    let devices = json!([
        { "id": "d1", "name": "Yeelight Ceiling 22", "name_by_user": "吸顶灯", "disabled_by": null },
        { "id": "d2", "name": "Old Hub", "name_by_user": null, "disabled_by": "user" },
        { "id": "d3" },
    ]);
    assert_eq!(
        devices_of(&devices).unwrap(),
        [
            HomeDevice { name: Some("Yeelight Ceiling 22".into()), name_by_user: Some("吸顶灯".into()), disabled: false },
            HomeDevice { name: Some("Old Hub".into()), name_by_user: None, disabled: true },
            HomeDevice::default(),
        ]
    );
    let entities = json!([
        { "entity_id": "light.ceiling", "name": null, "original_name": "Ceiling Light", "entity_category": null, "disabled_by": null, "hidden_by": null },
        { "entity_id": "switch.restart", "name": "重启", "original_name": "Restart", "entity_category": "diagnostic", "disabled_by": "integration", "hidden_by": "user" },
        { "name": "no id" },
        { "entity_id": "sensor_without_dot" },
    ]);
    let read = entities_of(&entities).unwrap();
    assert_eq!(read.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["light.ceiling", "switch.restart", "sensor_without_dot"]);
    assert_eq!(read[0].1, HomeEntity { domain: "light".into(), original_name: Some("Ceiling Light".into()), ..HomeEntity::default() });
    assert_eq!(
        read[1].1,
        HomeEntity {
            domain: "switch".into(),
            name: Some("重启".into()),
            original_name: Some("Restart".into()),
            aliases: Vec::new(),
            entity_category: Some("diagnostic".into()),
            disabled: true,
            hidden: true,
        }
    );
    assert_eq!(read[2].1.domain, "sensor_without_dot");
    let entries = json!({ "light.ceiling": { "entity_id": "light.ceiling", "aliases": [null, "猪灯", "  吊灯 "] }, "switch.gone": null });
    let aliases = aliases_of(&entries).unwrap();
    assert_eq!(aliases.get("light.ceiling"), Some(&vec!["猪灯".to_owned(), "  吊灯 ".to_owned()]), "the term pack trims them");
    assert_eq!(aliases.get("switch.gone"), Some(&Vec::new()));
    for odd in [Value::Null, json!({}), json!("x")] {
        assert_eq!(areas_of(&odd).unwrap_err(), failure(HomeFailure::Protocol, "unexpected answer"), "{odd}");
        assert!(devices_of(&odd).is_err() && entities_of(&odd).is_err(), "{odd}");
    }
    assert_eq!(aliases_of(&json!([])).unwrap_err(), failure(HomeFailure::Protocol, "unexpected answer"));
}

/// The TCP stream's failures by kind, never with an address: the deadline names the step; a name
/// that does not resolve; a refused or broken connection by how it failed; a proxy.
#[test]
fn a_connection_that_cannot_be_opened_says_how() {
    let refused = std::io::Error::from(std::io::ErrorKind::ConnectionRefused);
    let cases = [
        (ConnectError::Timeout(Duration::from_secs(5)), failure(HomeFailure::Timeout, "connect")),
        (ConnectError::Resolve(std::io::Error::other("no such name")), failure(HomeFailure::Unreachable, "dns")),
        (ConnectError::NoHost, failure(HomeFailure::Unreachable, "dns")),
        (ConnectError::Direct(refused), failure(HomeFailure::Unreachable, "connection refused")),
        (ConnectError::Proxy("403 Forbidden".into()), failure(HomeFailure::Unreachable, "proxy")),
        (ConnectError::Unsupported("https".into()), failure(HomeFailure::Unreachable, "proxy")),
    ];
    for (error, expected) in cases {
        let shown = error.to_string();
        let failed = connect_failure(error);
        assert_eq!((failed.stage, failed.error), (Stage::Connect, expected), "{shown}");
    }
}

/// The handshakes' failures by kind: an HTTP answer instead of the upgrade is something else at
/// the address; rustls' errors inside an I/O error are TLS; another I/O error says how the
/// connection failed; anything else is a handshake that is not Home Assistant's.
#[test]
fn a_handshake_that_fails_says_why() {
    use tungstenite::error::{ProtocolError, TlsError};
    let refused = tungstenite::http::Response::builder().status(404).body(None).unwrap();
    assert_eq!(handshake_failure(tungstenite::Error::Http(Box::new(refused))), failure(HomeFailure::NotHomeAssistant, "HTTP 404"));
    let untrusted = std::io::Error::new(std::io::ErrorKind::InvalidData, rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer));
    assert_eq!(handshake_failure(tungstenite::Error::Io(untrusted)), HomeError::new(HomeFailure::Tls));
    assert_eq!(handshake_failure(tungstenite::Error::Tls(TlsError::InvalidDnsName)), HomeError::new(HomeFailure::Tls));
    let reset = std::io::Error::from(std::io::ErrorKind::ConnectionReset);
    assert_eq!(handshake_failure(tungstenite::Error::Io(reset)), failure(HomeFailure::Unreachable, "connection reset"));
    let odd = std::io::Error::new(std::io::ErrorKind::InvalidData, "not rustls");
    assert_eq!(io_failure(&odd), failure(HomeFailure::Unreachable, "invalid data"), "only rustls' own errors are TLS");
    assert_eq!(handshake_failure(tungstenite::Error::Protocol(ProtocolError::HandshakeIncomplete)), failure(HomeFailure::NotHomeAssistant, "handshake"));
}

/// A connection that breaks while in use: closed or reset is unreachable; anything else is a
/// protocol failure.
#[test]
fn a_connection_that_breaks_says_how() {
    use tungstenite::error::ProtocolError;
    for gone in
        [tungstenite::Error::ConnectionClosed, tungstenite::Error::AlreadyClosed, tungstenite::Error::Protocol(ProtocolError::ResetWithoutClosingHandshake)]
    {
        assert_eq!(stream_failure(gone), closed());
    }
    let reset = std::io::Error::from(std::io::ErrorKind::ConnectionReset);
    assert_eq!(stream_failure(tungstenite::Error::Io(reset)), failure(HomeFailure::Unreachable, "connection reset"));
    assert_eq!(stream_failure(tungstenite::Error::Utf8("bad".into())), failure(HomeFailure::Protocol, "websocket"));
    assert_eq!(closed().to_string(), "连不上 Home Assistant：connection closed");
}

/// The default deadlines are §36's; `Debug` shows the deadlines and nothing of the network.
#[test]
fn the_default_deadlines_are_the_cores() {
    let deadlines = Deadlines::default();
    assert_eq!(
        [deadlines.connect, deadlines.auth, deadlines.config, deadlines.list, deadlines.names, deadlines.intent],
        [HOME_CONNECT_DEADLINE, HOME_AUTH_DEADLINE, HOME_CONFIG_DEADLINE, HOME_LIST_DEADLINE, HOME_NAMES_DEADLINE, HOME_INTENT_DEADLINE]
    );
    let proxy = voltip_net::ManualProxy::new("http://192.168.1.9:7890", Some("alice"), Some("secret"), "").unwrap();
    let client = HomeClient::new(Network::with_plan(voltip_net::ProxyPlan::Manual(proxy)));
    assert_eq!(client.deadlines(), deadlines);
    let shown = format!("{client:?}");
    assert!(shown.starts_with("HomeClient { deadlines: Deadlines {") && shown.ends_with(".. }"), "{shown}");
    assert!(!shown.contains("192.168") && !shown.contains("alice"), "{shown}");
    let short = Deadlines { intent: Duration::from_millis(50), ..deadlines };
    assert_eq!(client.with_deadlines(short).deadlines(), short);
}

/// Each step's name, as the log and a timeout's detail give it: Home Assistant's command names.
#[test]
fn the_steps_are_named_as_home_assistant_names_its_commands() {
    let names: Vec<&str> =
        [Stage::Address, Stage::Connect, Stage::Auth, Stage::Config, Stage::Areas, Stage::Devices, Stage::Entities, Stage::Aliases, Stage::Intent]
            .into_iter()
            .map(Stage::name)
            .collect();
    assert_eq!(
        names,
        [
            "address",
            "connect",
            "auth",
            "get_config",
            "config/area_registry/list",
            "config/device_registry/list",
            "config/entity_registry/list",
            "config/entity_registry/get_entries",
            "assist_pipeline/run",
        ]
    );
    assert_eq!(command(Stage::Config), json!({ "type": "get_config" }));
    assert_eq!(timed_out(Stage::Auth).error, failure(HomeFailure::Timeout, "auth"));
}

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The client against a fake Home Assistant (docs/dictation.md §36, 10b, 12, 14, 15): the sign-in
//! with the token in the `auth` message only, `get_config`, `assist_pipeline/run`'s `intent-end`,
//! the registries' names and the entities' aliases; every failure by kind; each step's deadline;
//! this computer's address dialled directly whatever the proxy, any other host through the plan,
//! plain http off the local network refused before anything is dialled. Every address is this
//! computer's own or a placeholder (`*.example.test`), and no test resolves a name.

mod support;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use support::{
    CONVERSATION, FakeHa, FakeProxy, Fault, ProxyAnswer, Run, Script, Stall, TOKEN, VERSION, answered, dead_port, may_send, output, plain_text, within,
};
use voltip_core::home::{
    HomeAnswer, HomeAnswerKind, HomeArea, HomeAssistant, HomeConnection, HomeDevice, HomeEntity, HomeError, HomeFailure, HomeInfo, HomeNames, HomeRequest,
    HomeRun, HomeTarget, HomeUrlError, term_pack,
};
use voltip_home::{ALIAS_BATCH, Deadlines, HomeClient};
use voltip_net::{ManualProxy, Network, ProxyPlan};

/// Long enough for any call here to end by itself; a call still running then fails the test
/// instead of hanging it.
const LIMIT: Duration = Duration::from_secs(30);
/// The deadline the deadline tests give a step.
const SHORT: Duration = Duration::from_millis(300);

/// A client that never asks a proxy: the plan is off.
fn client() -> HomeClient {
    HomeClient::new(Network::with_plan(ProxyPlan::Off))
}

fn connection(url: &str) -> HomeConnection {
    HomeConnection { url: url.to_owned(), token: TOKEN.to_owned(), pipeline: None }
}

fn request(text: &str) -> HomeRequest {
    HomeRequest { text: text.to_owned(), conversation_id: None, pipeline: None }
}

fn failure(kind: HomeFailure, detail: &str) -> HomeError {
    HomeError::new(kind).with_detail(detail)
}

/// A network whose plan sends everything to `proxy`, signing in to it.
fn through(proxy: &FakeProxy) -> Arc<Network> {
    Network::with_plan(ProxyPlan::Manual(ManualProxy::new(&proxy.url, Some("alice"), Some("secret"), "").unwrap()))
}

/// docs/dictation.md §36 (15): the probe signs in at `/api/websocket` and reads `get_config`'s
/// version, language and home name. The token is in the `auth` message and nowhere else: not in
/// the address, not in a header of the handshake, not in a command.
#[tokio::test]
async fn a_probe_signs_in_and_reads_the_configuration_with_the_token_in_auth_only() {
    let ha = FakeHa::start(Script::default()).await;
    let info = within(LIMIT, client().probe(&connection(&ha.url))).await.unwrap();
    assert_eq!(info, HomeInfo { version: Some(VERSION.into()), language: Some("zh-Hans".into()), location_name: Some("我的家".into()) });
    let seen = ha.seen();
    assert_eq!((seen.connections, seen.target.as_deref()), (1, Some("/api/websocket")));
    assert!(!seen.headers.is_empty());
    for (name, value) in &seen.headers {
        assert!(!value.contains(TOKEN), "the token in the handshake's {name} header");
    }
    assert_eq!(seen.messages, [json!({ "type": "auth", "access_token": TOKEN }), json!({ "id": 1, "type": "get_config" })]);
}

/// A token Home Assistant refuses fails every call as an authentication failure, after a single
/// sign-in each: Home Assistant bans an address after too many failed ones.
#[tokio::test]
async fn a_refused_token_fails_once_as_auth() {
    let ha = FakeHa::start(Script { token: "another-token".into(), ..Script::default() }).await;
    let client = client();
    let refused = failure(HomeFailure::Auth, "auth_invalid");
    assert_eq!(within(LIMIT, client.probe(&connection(&ha.url))).await.unwrap_err(), refused);
    assert_eq!(within(LIMIT, client.run_intent(&connection(&ha.url), &request("打开客厅灯"), &may_send)).await.unwrap_err(), refused);
    assert_eq!(within(LIMIT, client.names(&connection(&ha.url))).await.unwrap_err(), refused);
    let seen = ha.seen();
    assert_eq!(seen.connections, 3, "one connection per call");
    assert_eq!(seen.messages.len(), 3, "one sign-in per call, and nothing after it");
    assert!(seen.messages.iter().all(|message| message["type"] == "auth"));
}

/// docs/dictation.md §36 (15): `assist_pipeline/run` from the intent stage to the intent stage with
/// the command, and the pipeline and the conversation when there are some; its `intent-end` —
/// never another subscription's — is the answer: the kind, Home Assistant's sentence, what was
/// done and what was not, whether it asks back, the conversation it belongs to.
#[tokio::test]
async fn the_intent_end_is_the_answer() {
    let mut answered = output(
        "action_done",
        "已打开客厅灯，落地灯没有回应",
        json!({
            "success": [{ "name": "客厅灯", "type": "entity", "id": "light.living_room" }],
            "failed": [{ "name": "落地灯", "type": "entity", "id": "light.floor" }],
        }),
    );
    answered["continue_conversation"] = json!(true);
    let ha = FakeHa::start(Script { run: Run::Answer(answered), ..Script::default() }).await;
    let client = client();
    let carried =
        HomeRequest { text: "打开客厅的灯".into(), conversation_id: Some("01JQ0PREV10USC0NVERSAT10N0".into()), pipeline: Some("01hx3k9".into()) };
    let started = Instant::now();
    let outcome = support::answered(
        within(LIMIT, client.run_intent(&HomeConnection { pipeline: Some("01hx3k9".into()), ..connection(&ha.url) }, &carried, &may_send)).await.unwrap(),
    );
    let took = u64::try_from(started.elapsed().as_millis()).unwrap();
    assert_eq!(
        outcome.answer,
        HomeAnswer {
            kind: HomeAnswerKind::ActionDone,
            speech: Some("已打开客厅灯，落地灯没有回应".into()),
            success: vec![HomeTarget { name: "客厅灯".into(), kind: "entity".into(), id: Some("light.living_room".into()) }],
            failed: vec![HomeTarget { name: "落地灯".into(), kind: "entity".into(), id: Some("light.floor".into()) }],
            continue_conversation: true,
        }
    );
    assert_eq!(outcome.conversation_id.as_deref(), Some(CONVERSATION));
    assert!(outcome.latency_ms <= took, "timed within the call: {} ms of {took}", outcome.latency_ms);
    let fresh = support::answered(within(LIMIT, client.run_intent(&connection(&ha.url), &request("关掉客厅灯"), &may_send)).await.unwrap());
    assert_eq!(fresh.answer.kind, HomeAnswerKind::ActionDone);
    assert_eq!(
        ha.commands("assist_pipeline/run"),
        [
            json!({
                "id": 1,
                "type": "assist_pipeline/run",
                "start_stage": "intent",
                "end_stage": "intent",
                "input": { "text": "打开客厅的灯" },
                "pipeline": "01hx3k9",
                "conversation_id": "01JQ0PREV10USC0NVERSAT10N0",
            }),
            json!({ "id": 1, "type": "assist_pipeline/run", "start_stage": "intent", "end_stage": "intent", "input": { "text": "关掉客厅灯" } }),
        ],
        "no pipeline and no conversation: Home Assistant's preferred pipeline, a new conversation"
    );
}

/// docs/dictation.md §36.2: a take can still be cancelled while the client connects and signs in,
/// so the command waits for its word. The check is asked once, after `auth_ok` — when Home
/// Assistant has the token and nothing else — and right before the command; a check that says no
/// sends no command at all, and the call is called off. A sign-in that is refused or never
/// answered asks nothing.
#[tokio::test]
async fn the_command_asks_once_after_signing_in_whether_it_may_go_out() {
    let auth = json!({ "type": "auth", "access_token": TOKEN });
    let ha = FakeHa::start(Script::default()).await;
    let impatient = client().with_deadlines(Deadlines { auth: SHORT, ..Deadlines::default() });
    let client = client();
    let asked = parking_lot::Mutex::new(Vec::<Vec<Value>>::new());
    let let_out = || {
        asked.lock().push(ha.seen().messages);
        true
    };
    let outcome = answered(within(LIMIT, client.run_intent(&connection(&ha.url), &request("打开客厅灯"), &let_out)).await.unwrap());
    assert_eq!(outcome.answer.kind, HomeAnswerKind::ActionDone);
    assert_eq!(*asked.lock(), [vec![auth.clone()]], "asked once: signed in, the command not yet sent");
    assert_eq!(ha.commands("assist_pipeline/run").len(), 1, "then sent");

    let ha = FakeHa::start(Script::default()).await;
    let asks = AtomicUsize::new(0);
    let cancelled = || {
        asks.fetch_add(1, Ordering::SeqCst);
        false
    };
    let run = within(LIMIT, client.run_intent(&connection(&ha.url), &request("打开客厅灯"), &cancelled)).await.unwrap();
    assert_eq!(run, HomeRun::Cancelled);
    assert_eq!(asks.load(Ordering::SeqCst), 1);
    let seen = ha.seen();
    assert_eq!((seen.connections, seen.messages), (1, vec![auth]), "signed in, and no command frame after it");

    let unasked = AtomicUsize::new(0);
    let count = || {
        unasked.fetch_add(1, Ordering::SeqCst);
        true
    };
    let refusing = FakeHa::start(Script { token: "another-token".into(), ..Script::default() }).await;
    let refused = within(LIMIT, client.run_intent(&connection(&refusing.url), &request("打开客厅灯"), &count)).await.unwrap_err();
    assert_eq!(refused, failure(HomeFailure::Auth, "auth_invalid"));
    let silent = FakeHa::start(Script { stall: Some(Stall::AuthOk), ..Script::default() }).await;
    let unanswered = within(LIMIT, impatient.run_intent(&connection(&silent.url), &request("打开客厅灯"), &count)).await.unwrap_err();
    assert_eq!(unanswered, failure(HomeFailure::Timeout, "auth"));
    assert_eq!(unasked.load(Ordering::SeqCst), 0, "nothing to ask before Home Assistant took the token");
}

/// Every answer Home Assistant gives is the answer, 「没听懂」 included; a missing pipeline, a failed
/// run, Home Assistant's own timeout, a run that ends without `intent-end` and an `intent-end`
/// without a response are failures by kind.
#[tokio::test]
async fn an_error_answer_is_an_answer_and_a_failed_run_a_failure() {
    let misheard = output("error", "抱歉，我没听懂", json!({ "code": "no_intent_match" }));
    let ha = FakeHa::start(Script { run: Run::Answer(misheard), ..Script::default() }).await;
    let outcome = answered(within(LIMIT, client().run_intent(&connection(&ha.url), &request("把灯调成彩虹"), &may_send)).await.unwrap());
    assert_eq!(outcome.answer.kind, HomeAnswerKind::Error { code: "no_intent_match".into() });
    assert_eq!(outcome.answer.speech.as_deref(), Some("抱歉，我没听懂"));
    let cases = [
        (Script { refuse: vec![("assist_pipeline/run", "pipeline-not-found")], ..Script::default() }, HomeError::new(HomeFailure::PipelineNotFound)),
        (Script { run: Run::Fail("intent-failed"), ..Script::default() }, failure(HomeFailure::Protocol, "intent-failed")),
        (Script { run: Run::Fail("timeout"), ..Script::default() }, failure(HomeFailure::Timeout, "timeout")),
        (Script { run: Run::Unanswered, ..Script::default() }, failure(HomeFailure::Protocol, "no intent-end")),
        (Script { run: Run::Answer(json!({ "conversation_id": CONVERSATION })), ..Script::default() }, failure(HomeFailure::Protocol, "no response")),
    ];
    for (script, expected) in cases {
        let ha = FakeHa::start(script).await;
        let named = HomeRequest { pipeline: Some("01hx3k9".into()), ..request("打开客厅灯") };
        assert_eq!(within(LIMIT, client().run_intent(&connection(&ha.url), &named, &may_send)).await.unwrap_err(), expected);
    }
}

/// docs/dictation.md §36 (10b): each step of a probe ends at its deadline, the timeout naming the
/// step — the handshake, `auth_required`, `auth_ok`, `get_config` — and never before it.
#[tokio::test]
async fn each_step_of_a_probe_ends_at_its_deadline() {
    let quick = Deadlines { connect: SHORT, auth: SHORT, config: SHORT, ..Deadlines::default() };
    for (stall, step) in [(Stall::Handshake, "connect"), (Stall::AuthRequired, "auth"), (Stall::AuthOk, "auth"), (Stall::Command("get_config"), "get_config")] {
        let ha = FakeHa::start(Script { stall: Some(stall), ..Script::default() }).await;
        let started = Instant::now();
        let error = within(LIMIT, client().with_deadlines(quick).probe(&connection(&ha.url))).await.unwrap_err();
        assert_eq!(error, failure(HomeFailure::Timeout, step), "{stall:?}");
        assert!(started.elapsed() >= SHORT, "{stall:?} ended early: {:?}", started.elapsed());
    }
    // Through a proxy that never answers: the TCP stream's own deadline.
    let proxy = FakeProxy::start(ProxyAnswer::Silent).await;
    let started = Instant::now();
    let error = within(LIMIT, HomeClient::new(through(&proxy)).with_deadlines(quick).probe(&connection("https://ha.example.test"))).await.unwrap_err();
    assert_eq!(error, failure(HomeFailure::Timeout, "connect"));
    assert!(started.elapsed() >= SHORT, "ended early: {:?}", started.elapsed());
    assert_eq!(proxy.asked(), ["CONNECT ha.example.test:443 HTTP/1.1"]);
}

/// docs/dictation.md §36 (10b): a command ends at its deadline whether Home Assistant never takes
/// it or takes it and never answers (no `intent-end`).
#[tokio::test]
async fn a_command_ends_at_its_deadline() {
    let quick = Deadlines { intent: SHORT, ..Deadlines::default() };
    for script in [Script { stall: Some(Stall::Command("assist_pipeline/run")), ..Script::default() }, Script { run: Run::Silent, ..Script::default() }] {
        let ha = FakeHa::start(script).await;
        let started = Instant::now();
        let error = within(LIMIT, client().with_deadlines(quick).run_intent(&connection(&ha.url), &request("打开客厅灯"), &may_send)).await.unwrap_err();
        assert_eq!(error, failure(HomeFailure::Timeout, "assist_pipeline/run"));
        assert!(started.elapsed() >= SHORT, "ended early: {:?}", started.elapsed());
    }
}

fn some_entities() -> Value {
    json!([{ "entity_id": "light.ceiling", "original_name": "Ceiling Light" }])
}

/// docs/dictation.md §36 (10b): a registry list, or a batch of aliases, ends at the list deadline;
/// the whole sync, connection included, ends at the sync's deadline however quickly each list
/// answers.
#[tokio::test]
async fn the_name_sync_ends_at_its_deadlines() {
    let quick = Deadlines { list: SHORT, ..Deadlines::default() };
    for step in ["config/device_registry/list", "config/entity_registry/get_entries"] {
        let ha = FakeHa::start(Script { stall: Some(Stall::Command(step)), entities: some_entities(), ..Script::default() }).await;
        let started = Instant::now();
        let error = within(LIMIT, client().with_deadlines(quick).names(&connection(&ha.url))).await.unwrap_err();
        assert_eq!(error, failure(HomeFailure::Timeout, step));
        assert!(started.elapsed() >= SHORT, "{step} ended early: {:?}", started.elapsed());
    }
    // Each list within its own deadline, the three together past the sync's.
    let total = Duration::from_millis(600);
    let slow = Script { delay: Duration::from_millis(400), entities: some_entities(), ..Script::default() };
    let ha = FakeHa::start(slow).await;
    let started = Instant::now();
    let error = within(LIMIT, client().with_deadlines(Deadlines { list: LIMIT / 2, names: total, ..Deadlines::default() }).names(&connection(&ha.url)))
        .await
        .unwrap_err();
    let elapsed = started.elapsed();
    assert_eq!(error.failure, HomeFailure::Timeout, "{error}");
    assert!(error.detail.as_deref().is_some_and(|step| step.starts_with("config/")), "{error}");
    assert!(elapsed >= total && elapsed < LIMIT / 2, "the sync's deadline, not a list's: {elapsed:?}");
}

/// docs/dictation.md §36 (14, 15): the names come from the three registries as Home Assistant
/// 2026.11.3 lists them — the areas with their aliases, the devices with both names, the entities
/// with their names, category and state — and the entities' aliases from `get_entries`, which the
/// list leaves out (`null` among them, the computed full name, left out). The term pack made of
/// them follows §36's order.
#[tokio::test]
async fn the_names_come_from_the_registries_and_the_aliases_from_get_entries() {
    let script = Script {
        areas: json!([
            { "area_id": "living_room", "name": "客厅", "aliases": ["起居室"], "floor_id": null, "icon": null, "labels": [] },
            { "area_id": "study", "name": "书房", "aliases": [] },
        ]),
        devices: json!([
            { "id": "d1", "name": "Yeelight Ceiling 22", "name_by_user": "吸顶灯", "disabled_by": null, "area_id": "living_room" },
            { "id": "d2", "name": "Old Hub", "name_by_user": "旧网关", "disabled_by": "user" },
        ]),
        entities: json!([
            { "entity_id": "light.ceiling", "name": null, "original_name": "Ceiling Light", "entity_category": null, "disabled_by": null, "hidden_by": null, "platform": "yeelight" },
            { "entity_id": "switch.fish_tank", "name": "鱼缸开关", "original_name": "Plug Switch", "entity_category": null, "disabled_by": null, "hidden_by": null },
            { "entity_id": "switch.restart", "name": null, "original_name": "Restart", "entity_category": "diagnostic", "disabled_by": null, "hidden_by": null },
            { "entity_id": "sensor.temperature", "name": "客厅温度", "original_name": "Temperature", "entity_category": null, "disabled_by": null, "hidden_by": "user" },
            { "entity_id": "light.old", "name": null, "original_name": "Old Lamp", "entity_category": null, "disabled_by": "integration", "hidden_by": null },
        ]),
        entries: json!({
            "light.ceiling": { "entity_id": "light.ceiling", "aliases": [null, "猪灯"], "capabilities": { "min_color_temp_kelvin": 2700 } },
            "light.old": { "entity_id": "light.old", "aliases": ["老台灯"] },
        }),
        ..Script::default()
    };
    let ha = FakeHa::start(script).await;
    let names = within(LIMIT, client().names(&connection(&ha.url))).await.unwrap();
    let light = |original: &str| HomeEntity { domain: "light".into(), original_name: Some(original.into()), ..HomeEntity::default() };
    assert_eq!(
        names,
        HomeNames {
            areas: vec![HomeArea { name: "客厅".into(), aliases: vec!["起居室".into()] }, HomeArea { name: "书房".into(), aliases: Vec::new() }],
            devices: vec![
                HomeDevice { name: Some("Yeelight Ceiling 22".into()), name_by_user: Some("吸顶灯".into()), disabled: false },
                HomeDevice { name: Some("Old Hub".into()), name_by_user: Some("旧网关".into()), disabled: true },
            ],
            entities: vec![
                HomeEntity { aliases: vec!["猪灯".into()], ..light("Ceiling Light") },
                HomeEntity { domain: "switch".into(), name: Some("鱼缸开关".into()), original_name: Some("Plug Switch".into()), ..HomeEntity::default() },
                HomeEntity {
                    domain: "switch".into(),
                    original_name: Some("Restart".into()),
                    entity_category: Some("diagnostic".into()),
                    ..HomeEntity::default()
                },
                HomeEntity {
                    domain: "sensor".into(),
                    name: Some("客厅温度".into()),
                    original_name: Some("Temperature".into()),
                    hidden: true,
                    ..HomeEntity::default()
                },
                HomeEntity { aliases: vec!["老台灯".into()], disabled: true, ..light("Old Lamp") },
            ],
        }
    );
    assert_eq!(
        term_pack(&names),
        ["猪灯", "老台灯", "客厅", "起居室", "书房", "吸顶灯", "鱼缸开关", "客厅温度", "Yeelight Ceiling 22", "Ceiling Light", "Plug Switch"]
    );
    let kinds: Vec<Value> = ha.seen().messages.iter().skip(1).map(|message| message["type"].clone()).collect();
    assert_eq!(kinds, ["config/area_registry/list", "config/device_registry/list", "config/entity_registry/list", "config/entity_registry/get_entries"]);
    assert_eq!(
        ha.commands("config/entity_registry/get_entries"),
        [json!({
            "id": 4,
            "type": "config/entity_registry/get_entries",
            "entity_ids": ["light.ceiling", "switch.fish_tank", "switch.restart", "sensor.temperature", "light.old"],
        })]
    );
    let empty = FakeHa::start(Script::default()).await;
    assert_eq!(within(LIMIT, client().names(&connection(&empty.url))).await.unwrap(), HomeNames::default());
    assert!(empty.commands("config/entity_registry/get_entries").is_empty(), "no entities, no aliases to ask for");
}

/// The aliases are asked for in batches of [`ALIAS_BATCH`] entities, each batch's going to its own
/// entities.
#[tokio::test]
async fn the_aliases_are_asked_for_in_batches() {
    let ids: Vec<String> = (0..=ALIAS_BATCH).map(|i| format!("light.lamp_{i}")).collect();
    let entities: Vec<Value> = ids.iter().map(|id| json!({ "entity_id": id, "original_name": "Lamp" })).collect();
    let mut entries = Map::new();
    entries.insert(ids[0].clone(), json!({ "aliases": ["第一盏灯"] }));
    entries.insert(ids[ALIAS_BATCH].clone(), json!({ "aliases": ["最后一盏灯"] }));
    let ha = FakeHa::start(Script { entities: Value::Array(entities), entries: Value::Object(entries), ..Script::default() }).await;
    let names = within(LIMIT, client().names(&connection(&ha.url))).await.unwrap();
    assert_eq!(names.entities.len(), ALIAS_BATCH + 1);
    assert_eq!(names.entities[0].aliases, ["第一盏灯"]);
    assert!(names.entities[1..ALIAS_BATCH].iter().all(|entity| entity.aliases.is_empty()));
    assert_eq!(names.entities[ALIAS_BATCH].aliases, ["最后一盏灯"]);
    let batches: Vec<usize> = ha.commands("config/entity_registry/get_entries").iter().map(|batch| batch["entity_ids"].as_array().unwrap().len()).collect();
    assert_eq!(batches, [ALIAS_BATCH, 1]);
}

/// A registry the token's user may not read (a Home Assistant that wants an administrator for it)
/// is an authentication failure, Home Assistant's code its detail; a command it does not know (an
/// older Home Assistant) is a failure with its code.
#[tokio::test]
async fn a_refused_registry_says_why() {
    let ha = FakeHa::start(Script { refuse: vec![("config/device_registry/list", "unauthorized")], ..Script::default() }).await;
    assert_eq!(within(LIMIT, client().names(&connection(&ha.url))).await.unwrap_err(), failure(HomeFailure::Auth, "unauthorized"));
    let older =
        FakeHa::start(Script { refuse: vec![("config/entity_registry/get_entries", "unknown_command")], entities: some_entities(), ..Script::default() }).await;
    assert_eq!(within(LIMIT, client().names(&connection(&older.url))).await.unwrap_err(), failure(HomeFailure::Protocol, "unknown_command"));
}

/// docs/dictation.md §36 (12): this computer's address — standing in for the local network, which
/// a test cannot reach; the decision for the private addresses is `target`'s unit test — is
/// dialled directly whatever the plan: the proxy, set for everything, sees nothing. A host off the
/// local network goes through the plan's proxy, which refuses it here: the client says so, naming
/// no host.
#[tokio::test]
async fn the_local_network_goes_direct_and_any_other_host_through_the_plan() {
    let proxy = FakeProxy::start(ProxyAnswer::Refuse).await;
    let ha = FakeHa::start(Script::default()).await;
    let client = HomeClient::new(through(&proxy));
    within(LIMIT, client.probe(&connection(&ha.url))).await.unwrap();
    within(LIMIT, client.run_intent(&connection(&ha.url), &request("打开客厅灯"), &may_send)).await.unwrap();
    within(LIMIT, client.names(&connection(&ha.url))).await.unwrap();
    assert!(proxy.asked().is_empty(), "the proxy saw a local connection: {:?}", proxy.asked());
    let remote = within(LIMIT, client.probe(&connection("https://ha.example.test"))).await.unwrap_err();
    assert_eq!(remote, failure(HomeFailure::Unreachable, "proxy"));
    assert!(!remote.to_string().contains("example") && !remote.to_string().contains("127.0.0.1"), "{remote}");
    assert_eq!(proxy.asked(), ["CONNECT ha.example.test:443 HTTP/1.1"]);
}

/// docs/dictation.md §36 (12), with a private address no test can reach: an address of the local
/// network is dialled directly by every call even when the plan sends everything through a proxy
/// — the proxy is asked nothing — and fails as a direct connection does (no route, or nothing
/// answers by the connection's deadline). Through the proxy, the plain `ws://` connection and the
/// token in it would cross the proxy; the test above cannot tell, since the plan never proxies
/// this computer's own address, while it does proxy a private one.
#[tokio::test]
async fn a_private_address_never_goes_through_the_proxy() {
    let proxy = FakeProxy::start(ProxyAnswer::Refuse).await;
    let client = HomeClient::new(through(&proxy)).with_deadlines(Deadlines { connect: SHORT, ..Deadlines::default() });
    let private = connection("http://10.255.255.1:8123");
    let errors = [
        within(LIMIT, client.probe(&private)).await.unwrap_err(),
        within(LIMIT, client.run_intent(&private, &request("打开客厅灯"), &may_send)).await.unwrap_err(),
        within(LIMIT, client.names(&private)).await.unwrap_err(),
    ];
    for error in errors {
        assert!(matches!(error.failure, HomeFailure::Timeout | HomeFailure::Unreachable), "{error}");
        assert_ne!(error.detail.as_deref(), Some("proxy"), "{error}");
    }
    assert!(proxy.asked().is_empty(), "the proxy was asked for a private address: {:?}", proxy.asked());
}

/// docs/dictation.md §36 (12): plain http to a host off the local network is refused before
/// anything is dialled — no name resolved, no proxy asked — with the address rule's reason, by
/// every call; so is an address that cannot be Home Assistant's.
#[tokio::test]
async fn plain_http_off_the_local_network_is_refused_before_anything_is_dialled() {
    let proxy = FakeProxy::start(ProxyAnswer::Refuse).await;
    let network = through(&proxy);
    let resolved = Arc::new(parking_lot::Mutex::new(Vec::<String>::new()));
    let record = Arc::clone(&resolved);
    network.set_resolver(move |name, _| {
        record.lock().push(name.to_owned());
        Err(std::io::Error::other("no name is resolved in these tests"))
    });
    let client = HomeClient::new(network);
    let plain = failure(HomeFailure::Unreachable, &HomeUrlError::PlainHttp.to_string());
    for url in ["http://ha.example.test:8123", "http://homeassistant.local:8123", "http://8.8.8.8:8123"] {
        assert_eq!(within(LIMIT, client.probe(&connection(url))).await.unwrap_err(), plain, "{url}");
        assert_eq!(within(LIMIT, client.run_intent(&connection(url), &request("打开门锁"), &may_send)).await.unwrap_err(), plain, "{url}");
        assert_eq!(within(LIMIT, client.names(&connection(url))).await.unwrap_err(), plain, "{url}");
    }
    let scheme = failure(HomeFailure::Unreachable, &HomeUrlError::Scheme.to_string());
    assert_eq!(within(LIMIT, client.probe(&connection("ws://192.168.1.20:8123"))).await.unwrap_err(), scheme);
    assert!(proxy.asked().is_empty(), "a proxy was asked: {:?}", proxy.asked());
    assert!(resolved.lock().is_empty(), "a name was resolved: {:?}", resolved.lock());
}

/// docs/dictation.md §36 (15): what answers at the address and is not Home Assistant's API says
/// so — an HTTP answer instead of the upgrade, a WebSocket that does not ask for the token, plain
/// text where TLS was expected; an answer to the token that is neither yes nor no, and a
/// configuration that is none, cannot be read; a port nobody listens on and a name that does not
/// resolve are unreachable.
#[tokio::test]
async fn what_is_not_home_assistant_says_so() {
    let refusing = FakeHa::start(Script { handshake_status: Some(404), ..Script::default() }).await;
    assert_eq!(within(LIMIT, client().probe(&connection(&refusing.url))).await.unwrap_err(), failure(HomeFailure::NotHomeAssistant, "HTTP 404"));
    for first in [json!({ "type": "hello" }), json!("<html>")] {
        let other = FakeHa::start(Script { first: Some(first.clone()), ..Script::default() }).await;
        let error = within(LIMIT, client().probe(&connection(&other.url))).await.unwrap_err();
        assert_eq!(error, failure(HomeFailure::NotHomeAssistant, "no auth_required"), "{first}");
        assert!(other.seen().messages.is_empty(), "the token went to something that did not ask for it");
    }
    let unsure = FakeHa::start(Script { auth_answer: Some(json!({ "type": "auth_pending" })), ..Script::default() }).await;
    assert_eq!(within(LIMIT, client().probe(&connection(&unsure.url))).await.unwrap_err(), failure(HomeFailure::Protocol, "unexpected answer"));
    let blank = FakeHa::start(Script { config: Value::Null, ..Script::default() }).await;
    assert_eq!(within(LIMIT, client().probe(&connection(&blank.url))).await.unwrap_err(), failure(HomeFailure::Protocol, "unexpected answer"));
    let (plain, _stop) = plain_text().await;
    assert_eq!(within(LIMIT, client().probe(&connection(&format!("https://{plain}")))).await.unwrap_err(), HomeError::new(HomeFailure::Tls));
    // The default deadline: Windows takes about 2 s to give up on a port that refuses.
    let (port, _refusing) = dead_port();
    let error = within(LIMIT, client().probe(&connection(&format!("http://127.0.0.1:{port}")))).await.unwrap_err();
    assert_eq!(error, failure(HomeFailure::Unreachable, "connection refused"));
    let network = Network::with_plan(ProxyPlan::Off);
    network.set_resolver(|_, _| Err(std::io::Error::other("no such name")));
    let error = within(LIMIT, HomeClient::new(network).probe(&connection("https://ha.example.test"))).await.unwrap_err();
    assert_eq!(error, failure(HomeFailure::Unreachable, "dns"));
}

/// A connection that breaks while in use: dropped without a word (Home Assistant restarting), closed
/// or reset is unreachable; a frame that is not UTF-8 and text that is not JSON cannot be read.
#[tokio::test]
async fn a_connection_that_breaks_says_how() {
    let cases = [
        (Fault::Drop, failure(HomeFailure::Unreachable, "connection closed")),
        (Fault::Close, failure(HomeFailure::Unreachable, "connection closed")),
        (Fault::Reset, failure(HomeFailure::Unreachable, "connection reset")),
        (Fault::BadFrame, failure(HomeFailure::Protocol, "websocket")),
        (Fault::NotJson, failure(HomeFailure::Protocol, "not json")),
    ];
    for (fault, expected) in cases {
        let ha = FakeHa::start(Script { fault: Some(("assist_pipeline/run", fault)), ..Script::default() }).await;
        let error = within(LIMIT, client().run_intent(&connection(&ha.url), &request("打开客厅灯"), &may_send)).await.unwrap_err();
        assert_eq!(error, expected, "{fault:?}");
    }
}

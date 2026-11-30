#![allow(clippy::unwrap_used, clippy::expect_used)]
//! docs/dictation.md §36 (15): the client's log names the calls, the steps, how they ended and how
//! long they took — never the token, the host, the command, Home Assistant's answer or a name of
//! the user's home. Every line of the process is captured, at the app's levels with Voltip's own
//! crates at the most detailed one, over calls that work, a command called off and calls that
//! fail. Its own test binary: the subscriber is the process's.

mod support;

use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::json;
use support::{FakeHa, FakeProxy, ProxyAnswer, Run, Script, Stall, TOKEN, may_send, output, within};
use voltip_core::home::{HomeAssistant, HomeConnection, HomeRequest};
use voltip_home::{Deadlines, HomeClient};
use voltip_net::{ManualProxy, Network, ProxyPlan};

/// In every text of the user's and of Home Assistant's below.
const MARK: &str = "Zq7标记";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().extend_from_slice(buf);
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

#[tokio::test]
async fn the_logs_hold_no_token_host_command_answer_or_name() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("info,voltip=trace,voltip_home=trace,voltip_net=trace,voltip_core=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();

    let answer = output(
        "action_done",
        &format!("已打开{MARK}灯"),
        json!({ "success": [{ "name": format!("{MARK}灯"), "type": "entity", "id": "light.mark" }], "failed": [{ "name": format!("{MARK}台灯"), "type": "entity" }] }),
    );
    let script = Script {
        config: json!({ "version": "2026.11.3", "language": "zh-Hans", "location_name": format!("{MARK}的家") }),
        areas: json!([{ "name": format!("{MARK}客厅"), "aliases": [format!("{MARK}起居室")] }]),
        devices: json!([{ "name": format!("{MARK}网关"), "name_by_user": format!("{MARK}吸顶灯"), "disabled_by": null }]),
        entities: json!([{ "entity_id": "light.mark", "name": format!("{MARK}灯"), "original_name": format!("{MARK}原名") }]),
        entries: json!({ "light.mark": { "aliases": [format!("{MARK}别名")] } }),
        run: Run::Answer(answer),
        ..Script::default()
    };
    let ha = FakeHa::start(script).await;
    let home = HomeConnection { url: ha.url.clone(), token: TOKEN.to_owned(), pipeline: Some(format!("{MARK}pipeline")) };
    let command = HomeRequest { text: format!("打开{MARK}灯"), conversation_id: Some("01JQMARKC0NVERSAT10N000000".into()), pipeline: home.pipeline.clone() };
    let limit = Duration::from_secs(30);
    let client = HomeClient::new(Network::with_plan(ProxyPlan::Off));
    within(limit, client.probe(&home)).await.unwrap();
    within(limit, client.run_intent(&home, &command, &may_send)).await.unwrap();
    within(limit, client.names(&home)).await.unwrap();
    // A command whose take was cancelled while the client signed in.
    within(limit, client.run_intent(&home, &command, &|| false)).await.unwrap();

    // And calls that fail: a refused token, a failed run, a step past its deadline, a proxy.
    let refusing = FakeHa::start(Script { token: "another".into(), ..Script::default() }).await;
    within(limit, client.run_intent(&HomeConnection { url: refusing.url.clone(), ..home.clone() }, &command, &may_send)).await.unwrap_err();
    let failing = FakeHa::start(Script { run: Run::Fail("intent-failed"), ..Script::default() }).await;
    within(limit, client.run_intent(&HomeConnection { url: failing.url.clone(), ..home.clone() }, &command, &may_send)).await.unwrap_err();
    let stalled = FakeHa::start(Script { stall: Some(Stall::Command("assist_pipeline/run")), ..Script::default() }).await;
    let quick = Deadlines { intent: Duration::from_millis(200), ..Deadlines::default() };
    let impatient = HomeClient::new(Network::with_plan(ProxyPlan::Off)).with_deadlines(quick);
    within(limit, impatient.run_intent(&HomeConnection { url: stalled.url.clone(), ..home.clone() }, &command, &may_send)).await.unwrap_err();
    let proxy = FakeProxy::start(ProxyAnswer::Refuse).await;
    let planned = Network::with_plan(ProxyPlan::Manual(ManualProxy::new(&proxy.url, Some("alice"), Some("proxy-secret"), "").unwrap()));
    let remote = HomeConnection { url: "https://ha-mark.example.test".into(), ..home.clone() };
    within(limit, HomeClient::new(planned).run_intent(&remote, &command, &may_send)).await.unwrap_err();
    within(limit, client.names(&HomeConnection { url: "http://ha-mark.example.test:8123".into(), ..home })).await.unwrap_err();

    let logs = String::from_utf8(captured.0.lock().clone()).unwrap();
    for named in [
        "home assistant call done",
        "home assistant call failed",
        "home assistant command called off before it went out",
        "assist_pipeline/run",
        "get_config",
        "config/entity_registry/get_entries",
        "auth",
    ] {
        assert!(logs.contains(named), "{named} is not in the log:\n{logs}");
    }
    for secret in [TOKEN, MARK, "01JQMARKC0NVERSAT10N000000", "127.0.0.1", "ha-mark", "example.test", "alice", "proxy-secret"] {
        assert!(!logs.contains(secret), "{secret} reached the log:\n{logs}");
    }
}

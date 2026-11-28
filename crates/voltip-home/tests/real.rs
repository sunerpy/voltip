#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The client against a real Home Assistant (docs/dictation.md §36): the probe, the name sync and
//! one spoken command. Ignored: it reaches the user's own Home Assistant and needs a long-lived
//! access token — best one of a non-administrator user made for it, with 「只能从本地网络登录」 on.
//! The token comes from the environment only, never from the command line, and neither it nor the
//! address is printed:
//!
//! ```text
//! read -rs VOLTIP_HOME_TEST_TOKEN && export VOLTIP_HOME_TEST_TOKEN
//! VOLTIP_HOME_TEST_URL=http://192.168.1.20:8123 \
//!   cargo test -p voltip-home --test real -- --ignored --nocapture
//! ```
//!
//! `VOLTIP_HOME_TEST_COMMAND` is the command (default 「客厅温度是多少」, which a home with a
//! temperature sensor in an area named 客厅 answers with a query answer; another command only has
//! to be answered) and `VOLTIP_HOME_TEST_PIPELINE` the pipeline's id (default: the preferred one).
//! The command runs for real: pick one that changes nothing.

use std::time::Duration;

use voltip_core::home::{HomeAnswerKind, HomeAssistant, HomeConnection, HomeRequest, HomeRun, term_pack};
use voltip_home::HomeClient;

/// The default command, a question.
const QUESTION: &str = "客厅温度是多少";

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|value| value.trim().to_owned()).filter(|value| !value.is_empty())
}

#[tokio::test]
#[ignore = "reaches a real Home Assistant: VOLTIP_HOME_TEST_URL and VOLTIP_HOME_TEST_TOKEN"]
async fn real_home_assistant_answers_the_probe_the_names_and_a_command() {
    // `expect` names the variable, never its value.
    let url = env("VOLTIP_HOME_TEST_URL").expect("VOLTIP_HOME_TEST_URL is not set");
    let token = env("VOLTIP_HOME_TEST_TOKEN").expect("VOLTIP_HOME_TEST_TOKEN is not set");
    let pipeline = env("VOLTIP_HOME_TEST_PIPELINE");
    let command = env("VOLTIP_HOME_TEST_COMMAND");
    let connection = HomeConnection { url, token, pipeline: pipeline.clone() };
    let client = HomeClient::new(voltip_net::Network::new());
    let limit = Duration::from_secs(60);

    let info = tokio::time::timeout(limit, client.probe(&connection)).await.unwrap().unwrap_or_else(|e| panic!("probe: {e}"));
    assert!(info.version.is_some(), "get_config gave no version");
    println!("probe: version {:?}, language {:?}, home named: {}", info.version, info.language, info.location_name.is_some());

    let names = tokio::time::timeout(limit, client.names(&connection)).await.unwrap().unwrap_or_else(|e| panic!("names: {e}"));
    let pack = term_pack(&names);
    println!("names: {} areas, {} devices, {} entities, {} terms", names.areas.len(), names.devices.len(), names.entities.len(), pack.len());
    assert!(!pack.is_empty(), "no names in the term pack");

    let text = command.clone().unwrap_or_else(|| QUESTION.to_owned());
    let request = HomeRequest { text, conversation_id: None, pipeline };
    let run = tokio::time::timeout(limit, client.run_intent(&connection, &request, &|| true)).await.unwrap().unwrap_or_else(|e| panic!("run_intent: {e}"));
    let HomeRun::Answered(outcome) = run else { panic!("run_intent: called off although nothing cancelled it") };
    println!(
        "command: {} with a sentence: {}, {} done, {} not, {} ms, conversation: {}",
        outcome.answer.kind.as_str(),
        outcome.answer.speech.is_some(),
        outcome.answer.success.len(),
        outcome.answer.failed.len(),
        outcome.latency_ms,
        outcome.conversation_id.is_some()
    );
    if command.is_none() {
        assert_eq!(outcome.answer.kind, HomeAnswerKind::QueryAnswer, "「{QUESTION}」 was not answered as a question");
    }
}

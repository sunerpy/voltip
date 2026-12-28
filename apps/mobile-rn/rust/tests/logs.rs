#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The log the phone keeps (docs/feedback.md 「运行日志」), in a process of its own: it is the
//! process's `tracing` subscriber. What the app's scripts report goes into it, the 反馈 page shows
//! its end, and 关于 hands it to the share sheet as a file.

use std::sync::Arc;

use serde_json::{Value, json};
use voltip_core::dictation::fakes;
use voltip_core::{Settings, SettingsStore};
use voltip_identity::MemorySecretStore;
use voltip_rn::host::{HostCall, RecordingHost};
use voltip_rn::shell::{Shell, phone_config};

#[test]
fn the_phone_keeps_a_log_shows_it_and_shares_it() {
    let dir = tempfile::tempdir().unwrap();
    SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, ..Settings::default() }).unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().worker_threads(2).build().unwrap();
    let host = Arc::new(RecordingHost::default());
    let config = phone_config(dir.path().to_path_buf(), "0.0.44");
    let shell = Shell::start(runtime.handle().clone(), config, Arc::new(MemorySecretStore::new()), fakes::ports(), host.clone()).unwrap();
    // Before there is a log there is none to show or to share.
    assert_eq!(shell.invoke_blocking("feedback_log", Value::Null), Ok(Value::Null));
    assert_eq!(shell.invoke_blocking("logs_open", Value::Null), Err("no log is kept".to_owned()));

    let logs = voltip_logs::install("off");
    logs.open(&dir.path().join("logs"), &voltip_logs::about("0.0.44"), voltip_logs::Scrubber::new(None, &[])).unwrap();
    let said = r#"fatal: SyntaxError: "今天的会议" is not valid JSON | at f (https://example.com/a.js:1:2)"#;
    assert_eq!(shell.invoke_blocking("page_error", json!({ "message": said })), Ok(Value::Null));

    let shown = shell.invoke_blocking("feedback_log", Value::Null).unwrap();
    let text = shown["text"].as_str().unwrap();
    assert!(text.starts_with("Voltip 0.0.44 · "), "{text}");
    assert!(text.contains("an error in a page error=fatal: SyntaxError: \"…\" is not valid JSON"), "{text}");
    assert!(!text.contains("今天的会议") && !text.contains("example.com"), "{text}");
    assert_eq!(shown["size"], text.len());
    assert!(shown["from_ms"].as_i64().unwrap() <= shown["to_ms"].as_i64().unwrap());

    assert_eq!(shell.invoke_blocking("logs_open", Value::Null), Ok(Value::Null));
    let shared = host.calls().into_iter().find_map(|call| match call {
        HostCall::ShareFile { name, text, mime } => Some((name, text, mime)),
        _ => None,
    });
    let (name, file, mime) = shared.unwrap();
    assert_eq!((name.as_str(), mime.as_str()), ("voltip-log.txt", "text/plain"));
    assert!(file.starts_with(text), "the file begins with what the page showed");
    shell.shutdown();
}

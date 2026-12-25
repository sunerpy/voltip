//! `voltip-server` (docs/dictation.md §23.5): the command line, `--check`, the token, the service
//! end to end in-process with fake engines, and the real binary's exit paths (the version, a usage
//! error, `--check`, and on Unix SIGTERM), which leave through `exit_process`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use voltip_core::BuiltIn;
use voltip_core::dictation::fakes::{FakeRefiner, FakeTranscriber};
use voltip_core::dictation::{EngineFactory, Refiner, Transcriber};
use voltip_server::cli::{Action, Cli, ServeOptions};
use voltip_server::{APP_VERSION, Wiring, check, run};

const BUILT_IN: BuiltIn = BuiltIn { asr_url: Some("https://asr.test"), ..BuiltIn::EMPTY };
const LIMIT: Duration = Duration::from_secs(60);

fn parse(args: &[&str]) -> Result<Action, String> {
    let mut argv = vec!["voltip-server"];
    argv.extend_from_slice(args);
    Cli::parse_args(argv).map_err(|e| e.to_string())?.action()
}

fn options(args: &[&str]) -> ServeOptions {
    match parse(args).unwrap() {
        Action::Serve(options) | Action::Check(options) => options,
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_command_line_names_the_service_and_its_one_shot_actions() {
    let defaults = options(&[]);
    assert_eq!((defaults.listen.to_string().as_str(), defaults.max_minutes, defaults.concurrency, defaults.preload), ("127.0.0.1:47840", 120, 2, true));
    let set = options(&[
        "--scene",
        "coding",
        "--preset",
        "prompt",
        "--refine",
        "off",
        "--language",
        "zh",
        "--script",
        "traditional",
        "--asr",
        "aliyun",
        "--threads",
        "4",
        "--no-preload",
    ]);
    assert_eq!((set.choices.scene.as_deref(), set.choices.preset.as_deref(), set.choices.refine), (Some("coding"), Some("prompt"), Some(false)));
    assert_eq!((set.choices.language.as_deref(), set.choices.script.map(|s| s.as_str())), (Some("zh"), Some("traditional")));
    assert_eq!((set.overrides.asr.map(|p| p.as_str()), set.overrides.threads, set.preload), (Some("aliyun"), Some(4), false));
    assert!(matches!(parse(&["--check"]).unwrap(), Action::Check(_)));
    assert!(matches!(parse(&["--print-token"]).unwrap(), Action::PrintToken { token_file: None }));
    assert!(matches!(parse(&["--list-models"]).unwrap(), Action::ListModels));
    assert!(matches!(parse(&["--download-model", "qwen3-asr-0.6b"]).unwrap(), Action::DownloadModel { .. }));
    assert!(matches!(parse(&["--list-compute"]).unwrap(), Action::ListCompute));
    for bad in [
        &["--refine", "maybe"][..],
        &["--asr", "nope"],
        &["--script", "x"],
        &["--max-minutes", "121"],
        &["--concurrency", "9"],
        &["--scene", "a", "--app", "b"],
        &["--check", "--print-token"],
    ] {
        assert!(parse(bad).is_err(), "{bad:?}");
    }
    let remote = parse(&["--listen", "0.0.0.0:47840"]).unwrap_err();
    assert!(remote.contains("--allow-remote"), "{remote}");
    assert!(matches!(parse(&["--listen", "0.0.0.0:47840", "--allow-remote"]).unwrap(), Action::Serve(_)));
    assert!(matches!(parse(&["--listen", "[::1]:47840"]).unwrap(), Action::Serve(_)), "IPv6 loopback is this computer");
}

fn wiring(transcriber: FakeTranscriber, refiner: Option<FakeRefiner>) -> Wiring {
    let transcriber = Arc::new(transcriber);
    let refiner = refiner.map(Arc::new);
    let factory: EngineFactory = Arc::new(move |_| (transcriber.clone() as Arc<dyn Transcriber>, refiner.clone().map(|r| r as Arc<dyn Refiner>)));
    Wiring {
        factory,
        models: None,
        segmenter: None,
        secrets: voltip_core::UserSecrets::default(),
        secrets_notice: None,
        secrets_from_env: Vec::new(),
        built_in: BUILT_IN,
        network: voltip_net::Network::new(),
        proxy_password: None,
    }
}

#[test]
fn check_reports_the_configuration_and_whether_recognition_can_run() {
    let dir = tempfile::tempdir().unwrap();
    let mut out = Vec::new();
    let code = check(&options(&["--scene", "coding", "--preset", "prompt", "--language", "zh"]), dir.path(), wiring(FakeTranscriber::ok("x"), None), &mut out);
    let text = String::from_utf8(out).unwrap();
    assert_eq!(code, 0, "{text}");
    for line in [
        "voltip-server",
        "地址：http://127.0.0.1:47840/v1（仅本机）",
        "语音识别：内置服务",
        "AI 润色：未配置（内置 AI 润色已停止提供，语音识别不受影响）",
        "默认处理方式：场景 编程开发；预设 提示词优化",
        "语言：zh",
        "状态：可用",
    ] {
        assert!(text.contains(line), "{line}: {text}");
    }
    assert!(!text.contains("https://asr.test"), "no host is printed");
    assert!(!dir.path().join("serve").exists() && !dir.path().join("scenes.json").exists(), "a check writes nothing");
    let mut out = Vec::new();
    assert_eq!(check(&options(&["--scene", "nope"]), dir.path(), wiring(FakeTranscriber::ok("x"), None), &mut out), 1);
    assert!(String::from_utf8(out).unwrap().contains("启动参数无效：没有名为「nope」的场景"));
    let mut out = Vec::new();
    let not_ready = check(&options(&["--asr", "aliyun"]), dir.path(), wiring(FakeTranscriber::ok("x"), None), &mut out);
    let text = String::from_utf8(out).unwrap();
    assert_eq!(not_ready, 1);
    assert!(text.contains("状态：不可用：识别服务未配置"), "{text}");
}

/// docs/dictation.md §23.5: a key may come from the environment (a server with no keychain); it
/// wins over the keychain, blank ones are ignored, and only the variable's name is reported.
#[test]
fn keys_from_the_environment_win_over_the_keychain_and_are_named_never_printed() {
    use voltip_core::{ProviderId, ServiceKind, UserSecrets};
    assert_eq!(voltip_core::key_env_var("provider-key.custom-llm"), "VOLTIP_KEY_CUSTOM_LLM");
    assert_eq!(voltip_core::key_env_var("provider-key.openai"), "VOLTIP_KEY_OPENAI");
    let mut keychain = UserSecrets::default();
    keychain.set(ProviderId::Openai, ServiceKind::Llm, Some("from-keychain".into()));
    keychain.set(ProviderId::Groq, ServiceKind::Llm, Some("groq-keychain".into()));
    let env = |name: &str| match name {
        "VOLTIP_KEY_CUSTOM_LLM" => Some(" sk-from-env ".to_owned()),
        "VOLTIP_KEY_OPENAI" => Some("sk-env-openai".to_owned()),
        "VOLTIP_KEY_GROQ" => Some("   ".to_owned()),
        _ => None,
    };
    let (secrets, used) = voltip_server::with_env_keys(keychain, env);
    assert_eq!(secrets.get(ProviderId::Custom, ServiceKind::Llm), Some("sk-from-env"));
    assert_eq!(secrets.get(ProviderId::Openai, ServiceKind::Llm), Some("sk-env-openai"), "the environment wins");
    assert_eq!(secrets.get(ProviderId::Groq, ServiceKind::Llm), Some("groq-keychain"), "a blank variable changes nothing");
    assert_eq!(secrets.get(ProviderId::Custom, ServiceKind::Asr), None);
    let mut used = used;
    used.sort();
    assert_eq!(used, ["VOLTIP_KEY_CUSTOM_LLM", "VOLTIP_KEY_OPENAI"]);

    // --check names the variable and the clean-up's interface, and never the key.
    let dir = tempfile::tempdir().unwrap();
    let custom = voltip_core::ProviderSettings {
        llm_url: Some("http://127.0.0.1:8787/v1".into()),
        llm_model: Some("claude-opus-5-5".into()),
        llm_api: Some(voltip_core::LlmApi::Responses),
        llm_reasoning: Some(voltip_core::ReasoningEffort::High),
        ..Default::default()
    };
    let settings = voltip_core::Settings {
        engines: voltip_core::EngineSettings { llm_provider: ProviderId::Custom, providers: [(ProviderId::Custom, custom)].into(), ..Default::default() },
        ..Default::default()
    };
    voltip_core::SettingsStore::new(dir.path()).save(&settings).unwrap();
    let mut w = wiring(FakeTranscriber::ok("x"), Some(FakeRefiner::ok("y")));
    w.secrets = secrets;
    w.secrets_from_env = vec!["VOLTIP_KEY_CUSTOM_LLM".to_owned()];
    let mut out = Vec::new();
    let code = check(&options(&[]), dir.path(), w, &mut out);
    let text = String::from_utf8(out).unwrap();
    assert_eq!(code, 0, "{text}");
    assert!(text.contains("AI 润色：custom · claude-opus-5-5（Responses · 推理强度 high）"), "{text}");
    assert!(text.contains("密钥：取自环境变量 VOLTIP_KEY_CUSTOM_LLM"), "{text}");
    assert!(!text.contains("sk-from-env"), "the key is never printed: {text}");
}

#[test]
fn print_token_creates_the_token_once_and_prints_it_again() {
    let dir = tempfile::tempdir().unwrap();
    let action = parse(&["--print-token"]).unwrap();
    let (mut first, mut err) = (Vec::new(), Vec::new());
    assert_eq!(run(&action, dir.path(), &mut first, &mut err), 0);
    let (mut second, mut err) = (Vec::new(), Vec::new());
    assert_eq!(run(&action, dir.path(), &mut second, &mut err), 0);
    assert_eq!(first, second);
    assert_eq!(String::from_utf8(first).unwrap().trim().len(), 43, "32 bytes as base64url");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(std::fs::metadata(dir.path().join("serve/token")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

fn wav(seconds: f64) -> Vec<u8> {
    let spec = hound::WavSpec { channels: 1, sample_rate: 24_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut w = hound::WavWriter::new(&mut buf, spec).unwrap();
        for i in 0..(24_000.0 * seconds) as usize {
            w.write_sample((8000.0 * (i as f64 * 0.07).sin()) as i16).unwrap();
        }
        w.finalize().unwrap();
    }
    buf.into_inner()
}

/// Serve on a free port in a thread; returns its address, the token, the stop switch and the thread.
fn start(
    dir: &Path,
    wiring: Wiring,
    args: &[&str],
    grace: Duration,
) -> (std::net::SocketAddr, String, tokio::sync::oneshot::Sender<()>, std::thread::JoinHandle<i32>) {
    let mut argv = vec!["--listen", "127.0.0.1:0", "--no-preload"];
    argv.extend_from_slice(args);
    let options = options(&argv);
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let (tx, rx) = std::sync::mpsc::channel();
    let dir_owned = dir.to_path_buf();
    let thread = std::thread::spawn(move || {
        voltip_server::serve_with_grace(
            &options,
            &dir_owned,
            wiring,
            move || async move {
                let _ = stopped.await;
            },
            Some(tx),
            grace,
        )
    });
    let addr = rx.recv_timeout(LIMIT).expect("the server listens");
    let token = std::fs::read_to_string(dir.join("serve/token")).unwrap().trim().to_owned();
    (addr, token, stop, thread)
}

fn form(model: &str) -> reqwest::multipart::Form {
    reqwest::multipart::Form::new()
        .part("file", reqwest::multipart::Part::bytes(wav(2.0)).file_name("audio.wav").mime_str("audio/wav").unwrap())
        .text("model", model.to_owned())
        .text("language", "zh")
        .text("prompt", "Transcribe only what the speaker says.")
        .text("response_format", "verbose_json")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_service_answers_with_the_pipelines_text_and_stops_on_request() {
    let dir = tempfile::tempdir().unwrap();
    let (addr, token, stop, thread) =
        start(dir.path(), wiring(FakeTranscriber::ok("你好世界"), Some(FakeRefiner::ok("你好，世界。"))), &["--scene", "coding"], Duration::from_secs(5));
    let response =
        reqwest::Client::new().post(format!("http://{addr}/v1/audio/transcriptions")).bearer_auth(&token).multipart(form("voltip")).send().await.unwrap();
    assert_eq!(response.status(), reqwest::StatusCode::OK);
    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(body["text"], "你好，世界。");
    assert_eq!((body["voltip"]["raw_text"].as_str(), body["voltip"]["scene"]["builtin"].as_str()), (Some("你好世界"), Some("coding")));
    assert_eq!(body["language"], "zh", "the request's language reached the take");
    stop.send(()).unwrap();
    assert_eq!(thread.join().unwrap(), 0);
    assert_eq!(std::fs::read_dir(dir.path().join("serve/uploads")).unwrap().count(), 0);
    assert!(reqwest::get(format!("http://{addr}/healthz")).await.is_err(), "no longer listening");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_still_running_after_the_grace_period_is_abandoned() {
    let dir = tempfile::tempdir().unwrap();
    let (addr, token, stop, thread) =
        start(dir.path(), wiring(FakeTranscriber::slow("迟到的文字", Duration::from_secs(300)), None), &[], Duration::from_secs(1));
    let request = tokio::spawn(async move {
        reqwest::Client::new().post(format!("http://{addr}/v1/audio/transcriptions")).bearer_auth(&token).multipart(form("voltip")).send().await
    });
    let started = Instant::now();
    while std::fs::read_dir(dir.path().join("serve/uploads")).unwrap().count() == 0 {
        assert!(started.elapsed() < LIMIT, "the upload never arrived");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    stop.send(()).unwrap();
    let joined = tokio::task::spawn_blocking(move || thread.join().unwrap());
    assert_eq!(tokio::time::timeout(LIMIT, joined).await.unwrap().unwrap(), 0, "the server stops although the request never finished");
    assert!(started.elapsed() < Duration::from_secs(30), "it waited the grace period, not the request");
    assert_eq!(std::fs::read_dir(dir.path().join("serve/uploads")).unwrap().count(), 0, "the abandoned upload is removed");
    let _ = request.await;
}

/// docs/dictation.md §10.10: the service offers no model under terms. `--list-models` leaves
/// MedASR out and `--download-model medasr` refuses it as a model the service does not have, before
/// anything is fetched, whatever was agreed to in an app on the same computer.
#[test]
fn the_service_neither_lists_nor_downloads_a_model_under_terms() {
    let dir = tempfile::tempdir().unwrap();
    voltip_core::model_terms::accept(dir.path(), voltip_core::model_terms::ModelTerms::HaiDef, 1_796_000_000).unwrap();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    assert_eq!(run(&Action::ListModels, dir.path(), &mut out, &mut err), 0);
    let listing = String::from_utf8(out).unwrap();
    assert!(listing.lines().any(|l| l.starts_with("qwen3-asr-0.6b\t")), "{listing}");
    assert!(!listing.lines().any(|l| l.starts_with("medasr\t")), "{listing}");
    let (mut out, mut err) = (Vec::new(), Vec::new());
    assert_eq!(run(&Action::DownloadModel { id: "medasr".into() }, dir.path(), &mut out, &mut err), 2);
    assert!(out.is_empty());
    assert_eq!(String::from_utf8(err).unwrap(), "voltip: medasr: 按 Google HAI-DEF 使用条款，这个模型不通过语音服务提供\n");
    assert!(!dir.path().join("models").join("medasr").exists());
}

// ---- the real binary ------------------------------------------------------------------------

fn binary() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_voltip-server"));
    command.env("VOLTIP_DEV_SECRET_STORE", "memory").env("RUST_LOG", "info");
    command
}

#[test]
fn the_binary_reports_its_version_usage_errors_and_its_check() {
    let version = binary().arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(String::from_utf8(version.stdout).unwrap().trim(), format!("voltip-server {APP_VERSION}"));
    let package: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../package.json")).unwrap()).unwrap();
    assert_eq!(package["version"].as_str(), Some(APP_VERSION), "the version is package.json's");
    assert_eq!(binary().args(["--refine", "maybe"]).output().unwrap().status.code(), Some(2));
    assert_eq!(binary().args(["--listen", "0.0.0.0:1"]).output().unwrap().status.code(), Some(2));
    let dir = tempfile::tempdir().unwrap();
    let checked = binary().env("VOLTIP_DEV_DATA_DIR", dir.path()).args(["--check", "--local-model", "qwen3-asr-0.6b"]).output().unwrap();
    let stdout = String::from_utf8(checked.stdout).unwrap();
    assert_eq!(checked.status.code(), Some(1), "{stdout}");
    assert!(stdout.contains("本地模型未下载") && stdout.contains("--download-model qwen3-asr-0.6b"), "{stdout}");
    assert!(stdout.contains("（qwen3-asr-0.6b，未下载）"), "the id --local-model takes: {stdout}");
    // docs/dictation.md §10.10: MedASR is not offered, so the check does not say to download it.
    let checked = binary().env("VOLTIP_DEV_DATA_DIR", dir.path()).args(["--check", "--local-model", "medasr"]).output().unwrap();
    let stdout = String::from_utf8(checked.stdout).unwrap();
    assert_eq!(checked.status.code(), Some(1), "{stdout}");
    assert!(stdout.contains("（medasr，不提供）"), "{stdout}");
    assert!(stdout.contains("状态：不可用：当前语音模型按 Google HAI-DEF 使用条款不通过语音服务提供：医学口述"), "{stdout}");
    assert!(!stdout.contains("--download-model medasr"), "{stdout}");
}

// Linux only: there the system's store is files (rustls-native-certs, which `SSL_CERT_FILE` and
// `SSL_CERT_DIR` redirect); Windows and macOS keep theirs in the operating system.
#[cfg(target_os = "linux")]
#[test]
fn regression_without_ca_certificates_cloud_recognition_is_unavailable_and_says_why() {
    use voltip_core::{ProviderId, ProviderSettings, Settings, SettingsStore};

    // In an ubuntu:24.04 container without ca-certificates every HTTPS client failed to build:
    // `--check` still said 可用, the service started, and each request failed with "builder error".
    let dir = tempfile::tempdir().unwrap();
    let mut settings = Settings { relay_enabled: false, ..Settings::default() };
    settings.engines.asr_provider = ProviderId::Custom;
    settings.engines.providers.insert(
        ProviderId::Custom,
        ProviderSettings { asr_url: Some("https://127.0.0.1:9/v1".into()), asr_model: Some("whisper-1".into()), ..ProviderSettings::default() },
    );
    SettingsStore::new(dir.path()).save(&settings).unwrap();
    // rustls-native-certs reads these first: an empty file and an empty directory are a system
    // without certificates.
    let certs = tempfile::tempdir().unwrap();
    std::fs::write(certs.path().join("none.pem"), "").unwrap();
    let without = |args: &[&str]| {
        binary()
            .env("VOLTIP_DEV_DATA_DIR", dir.path())
            .env("SSL_CERT_FILE", certs.path().join("none.pem"))
            .env("SSL_CERT_DIR", certs.path())
            .args(args)
            .output()
            .unwrap()
    };
    let checked = without(&["--check"]);
    let stdout = String::from_utf8(checked.stdout).unwrap();
    assert_eq!(checked.status.code(), Some(1), "{stdout}");
    assert!(stdout.contains("状态：不可用：无法建立 HTTPS 连接") && stdout.contains("ca-certificates"), "{stdout}");
    let served = without(&["--listen", "127.0.0.1:0", "--no-preload"]);
    assert_eq!(served.status.code(), Some(1), "the service does not start");
    assert!(String::from_utf8(served.stderr).unwrap().contains("语音识别不可用：无法建立 HTTPS 连接"));
    // With the system's certificates the same configuration is ready.
    let ready = binary().env("VOLTIP_DEV_DATA_DIR", dir.path()).arg("--check").output().unwrap();
    assert_eq!(ready.status.code(), Some(0), "{}", String::from_utf8_lossy(&ready.stdout));
}

#[cfg(unix)]
#[test]
fn the_binary_stops_cleanly_on_sigterm() {
    use std::io::{BufRead as _, BufReader};
    use std::process::Stdio;

    let dir = tempfile::tempdir().unwrap();
    let mut child = binary()
        .env("VOLTIP_DEV_DATA_DIR", dir.path())
        .args(["--listen", "127.0.0.1:0", "--local-model", "qwen3-asr-0.6b", "--no-preload"])
        .stderr(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let stderr = child.stderr.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = tx.send(line);
        }
    });
    let started = Instant::now();
    loop {
        let line = rx.recv_timeout(LIMIT).expect("the server says where it listens");
        if line.contains("listening on http://") {
            break;
        }
        assert!(started.elapsed() < LIMIT);
    }
    let status = Command::new("kill").args(["-TERM", &child.id().to_string()]).status().unwrap();
    assert!(status.success());
    let started = Instant::now();
    let exit = loop {
        if let Some(exit) = child.try_wait().unwrap() {
            break exit;
        }
        assert!(started.elapsed() < LIMIT, "the server did not stop");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(exit.code(), Some(0));
    assert!(dir.path().join("serve/uploads").is_dir());
    assert_eq!(std::fs::read_dir(dir.path().join("serve/uploads")).unwrap().count(), 0);
}

/// docs/dictation.md §27: on the app's machine the server is the app's device to the built-in
/// service — it reads the app's usage id and never writes the app's directory; without the app it
/// keeps an id of its own, in its own directory, and keeps it.
#[test]
fn the_server_meters_as_the_apps_device_or_as_itself_and_never_writes_the_apps_directory() {
    use voltip_core::usage::{DEVICE_HEADER, DEVICE_ID_FILE_NAME, device_id};
    let (app, own) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let header = |m: &voltip_core::usage::Metering| m.headers().into_iter().find(|(name, _)| name == DEVICE_HEADER).unwrap().1;

    let alone = voltip_server::server_metering(app.path(), own.path(), &voltip_net::Network::new());
    assert!(!app.path().join(DEVICE_ID_FILE_NAME).exists(), "the app's directory is only read");
    let own_id = std::fs::read_to_string(own.path().join(DEVICE_ID_FILE_NAME)).unwrap();
    assert_eq!(header(&alone), own_id.trim());
    assert_eq!(header(&voltip_server::server_metering(app.path(), own.path(), &voltip_net::Network::new())), own_id.trim(), "kept");

    let app_id = device_id(app.path()).unwrap();
    assert_eq!(header(&voltip_server::server_metering(app.path(), own.path(), &voltip_net::Network::new())), app_id, "the app's device");
    let client = voltip_server::server_metering(app.path(), own.path(), &voltip_net::Network::new()).headers()[1].1.clone();
    assert!(client.starts_with(&format!("voltip/{APP_VERSION} (")) && client.ends_with("; server)"), "{client}");
}

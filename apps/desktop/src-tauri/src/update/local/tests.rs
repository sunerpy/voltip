//! The real updater's signature/version checks with a mock runtime. No host or
//! keychain is contacted. The only install callback here is the controlled reply.
#![allow(clippy::unwrap_used)]

use super::*;
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

const PACKAGE: &[u8] = b"offline update fixture\n";
// One-use test key (discarded). minisign -S over PACKAGE with a trusted version
// comment like the release CLI's; the last signature predates signed versions.
const PUBLIC: &str =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgQUMzMDI4RDM4NjI0MUFDQwpSV1RNR2lTRzB5Z3dySm51ZTc0ZzFtMHQyS01ZSDRacDEwWEwwWE1CRW9lQ2taNFlMeUMwNHFOcgo=";
const SAME: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IGxvY2FsIHVwZGF0ZSB0ZXN0ClJVVE1HaVNHMHlnd3JKRUZhbTlha0J1bXl3eWVSUEtmYVRFV0xYSTgyZjVvMXFNY05pZmJacU5ESWNVK1lrMUNjYnE2NzFmSllrYmxZZVRVVUdHYWxKY2tUZmdzTGd0b2dRWT0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTcwMDAwMDAwMAlmaWxlOlZvbHRpcC5hcHAudGFyLmd6CXZlcnNpb246MC40LjAKYzNSb3lWWkJvNkFIRHlsaFVtWjZlVWcvWFpKL2tCTWJaSUo1bDhYRk1pU3E5eHorVUt4K21lK3Iwd3g2d3hEWmlPODl6d0pCSmw3ZmxUZkZnNFNxQ2c9PQo=";
const NEWER: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IGxvY2FsIHVwZGF0ZSB0ZXN0ClJVVE1HaVNHMHlnd3JKRUZhbTlha0J1bXl3eWVSUEtmYVRFV0xYSTgyZjVvMXFNY05pZmJacU5ESWNVK1lrMUNjYnE2NzFmSllrYmxZZVRVVUdHYWxKY2tUZmdzTGd0b2dRWT0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTcwMDAwMDAwMAlmaWxlOlZvbHRpcC5hcHAudGFyLmd6CXZlcnNpb246MC40LjEKR1pLRG9lS3p4NWlDbTgrbW4rdzQ1Z1FOWlpkMWRaM3BSQzlJdzBZKy9HckZhRWExY01xSkVFbDExYTBzTmZXWDhEdk5tN1oyVkF0RUN5UXlUTHZBQ0E9PQo=";
const OLDER: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IGxvY2FsIHVwZGF0ZSB0ZXN0ClJVVE1HaVNHMHlnd3JKRUZhbTlha0J1bXl3eWVSUEtmYVRFV0xYSTgyZjVvMXFNY05pZmJacU5ESWNVK1lrMUNjYnE2NzFmSllrYmxZZVRVVUdHYWxKY2tUZmdzTGd0b2dRWT0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTcwMDAwMDAwMAlmaWxlOlZvbHRpcC5hcHAudGFyLmd6CXZlcnNpb246MC4zLjMKQnZWY05oaDVNN0NwT1licVQyRDJ5N3AvL3U5NkxUK051YXJ6cThYM1Zua1VIb0hRb2lLWnhveDhDdjBKdmlZTzZxdTAzVjFqK2YxMlVKVERyVDJqQmc9PQo=";
const NO_VERSION: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IGxvY2FsIHVwZGF0ZSB0ZXN0ClJVVE1HaVNHMHlnd3JKRUZhbTlha0J1bXl3eWVSUEtmYVRFV0xYSTgyZjVvMXFNY05pZmJacU5ESWNVK1lrMUNjYnE2NzFmSllrYmxZZVRVVUdHYWxKY2tUZmdzTGd0b2dRWT0KdHJ1c3RlZCBjb21tZW50OiB0aW1lc3RhbXA6MTcwMDAwMDAwMAlmaWxlOlZvbHRpcC5hcHAudGFyLmd6CkxYVXkxa2tLczd1Sm95RlhqMEVWK3NsbnYwZElvS0hqT3poREFBZG9BbmdUbnlkWHQ2ZVFpeDdweHoxNWUyeUlBbVBXakJrZVlUTTJDQTdXa1dvaURRPT0K";

fn fixture() -> (tauri::App<MockRuntime>, UpdaterConfig) {
    let config = UpdaterConfig::from_values(Some("https://updates.example.invalid"), None, Some(PUBLIC)).unwrap();
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "0.4.0".parse().unwrap();
    context.config_mut().plugins.0.insert("updater".into(), config.plugin_config());
    let app = mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap();
    (app, config)
}

fn signed(dir: &Path, v: &str, sig: &str) -> PathBuf {
    let arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        _ => "x64",
    };
    let path = dir.join(format!("Voltip_{v}_{arch}.app.tar.gz"));
    fs::write(&path, PACKAGE).unwrap();
    fs::write(path.with_extension("gz.sig"), format!("{sig}\n")).unwrap();
    path
}

#[test]
fn only_candidates_may_repeat_a_version_and_all_updates_need_a_bound_signature() {
    let (app, config) = fixture();
    for (version, signature, candidate, tamper, accepted) in [
        ("0.4.1", NEWER, false, false, true),
        ("0.4.0", SAME, true, false, true),
        ("0.4.0", SAME, false, false, false),
        ("0.3.3", OLDER, true, false, false),
        ("0.4.1", OLDER, true, false, false),
        ("0.4.1", NO_VERSION, true, false, false),
        ("0.4.0", SAME, true, true, false),
        ("0.4.1", "bad", false, false, false),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let cache = temp.path().join("cache");
        let package = signed(temp.path(), version, signature);
        let notify = |id: &str| {
            let dir = claim(&cache, id).unwrap();
            assert!(claim(&cache, id).is_none(), "only one request may claim a package");
            if tamper {
                fs::write(dir.join("package"), b"changed").unwrap();
            }
            let checked = verified(app.handle(), &config, &dir);
            assert_eq!(checked.is_ok(), accepted, "version {version}, candidate {candidate}");
            if let Ok((update, bytes)) = checked {
                assert_eq!(version, update.version);
                assert_eq!(bytes, PACKAGE);
                reply(&dir, Ok(()));
            } else {
                reply(&dir, Err(Failure::Verification));
            }
            Ok(())
        };
        let result = submit_to(&cache, &package, candidate, notify, Duration::ZERO);
        assert_eq!(result, if accepted { Ok(()) } else { Err(Failure::Verification) });
        assert_eq!(cache.read_dir().unwrap().count(), 0);
    }
}

#[test]
fn the_command_never_reports_an_install_when_only_the_forward_succeeded() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("cache");
    let package = signed(tmp.path(), "0.4.0", SAME);
    for reason in [Failure::Busy, Failure::Unavailable, Failure::Install, Failure::Unknown] {
        let notify = |id: &str| {
            let dir = claim(&root, id).unwrap();
            if reason != Failure::Unknown {
                reply(&dir, Err(reason));
            }
            Ok(())
        };
        assert_eq!(submit_to(&root, &package, true, notify, Duration::ZERO), Err(reason));
    }
    assert_eq!(submit_to(&root, &package, true, |_| Err(Failure::Unavailable), Duration::ZERO), Err(Failure::Unavailable));
    assert_eq!(root.read_dir().unwrap().count(), 0);
}

#[test]
fn package_names_paths_and_size_are_bounded() {
    assert_eq!(version("Voltip_0.4.0_aarch64.app.tar.gz", "aarch64"), Ok("0.4.0".into()));
    assert_eq!(version("Voltip_0.4.0-beta.1_x64.app.tar.gz", "x86_64"), Ok("0.4.0-beta.1".into()));
    for input in ["", "Voltip_1.0.0_x64.app.tar.gz", "Voltip_bad/path_aarch64.app.tar.gz", "Voltip_1.0.0.dmg", "Voltip__aarch64.app.tar.gz"] {
        assert_eq!(version(input, "aarch64"), Err(Failure::Input));
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let package = signed(root, "0.4.1", NEWER);
    fs::remove_file(package.with_extension("gz.sig")).unwrap();
    assert_eq!(submit_to(root, &package, false, |_| panic!("no signature"), Duration::ZERO), Err(Failure::Input));
    assert_eq!(read(&package, 1), Err(Failure::Input));
    assert_eq!(read(root, PACKAGE_LIMIT), Err(Failure::Input));
    assert!(claim(root, "../../another-folder").is_none());
    assert!(claim(root, &".".repeat(ID_LEN)).is_none());
    #[cfg(unix)]
    {
        let link = root.join("L".repeat(ID_LEN));
        std::os::unix::fs::symlink(root, &link).unwrap();
        assert!(claim(root, link.file_name().unwrap().to_str().unwrap()).is_none());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_needs_a_ready_app_and_must_not_take_another_updates_slot() {
    let (app, config) = fixture();
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("requests");
    let package = signed(temp.path(), "0.4.0", SAME);
    let send = || {
        submit_to(
            &root,
            &package,
            true,
            |id| {
                receive_in(app.handle(), &root, id);
                Ok(())
            },
            Duration::from_secs(10),
        )
    };
    assert_eq!(send(), Err(Failure::Unavailable), "before setup");

    voltip_core::SettingsStore::new(temp.path())
        .save(&voltip_core::Settings { relay_enabled: false, engines: voltip_core::dictation::fakes::fake_engines(), ..Default::default() })
        .unwrap();
    let bridge = Bridge::start(voltip_core::CoreConfig::new(temp.path().to_owned()), Arc::new(voltip_identity::MemorySecretStore::new())).unwrap();
    let slot = Arc::new(UpdateSlot::new(Some(config), temp.path()));
    app.manage(bridge.clone());
    app.manage(slot.clone());
    assert!(slot.try_begin());
    assert_eq!(send(), Err(Failure::Busy));
    assert!(!slot.try_begin(), "the existing update is still running");
    slot.end();
    // The test executable is outside a Mac app. A local update must never
    // install into the parent of a loose executable.
    let before = slot.status();
    assert_eq!(send(), Err(Failure::Unavailable));
    assert_eq!(slot.status(), before);
    assert!(slot.try_begin(), "the failed request released its own slot");
    slot.end();
    bridge.shutdown();
    assert_eq!(root.read_dir().unwrap().count(), 0);
}

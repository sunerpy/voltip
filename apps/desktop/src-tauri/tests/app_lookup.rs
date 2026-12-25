#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The shell's own lookup of applications (docs/dictation.md §18.2, §18.12) against desktop files
//! and icon themes of the test's making: from what the probe reports to the name in the interface's
//! language and to the icon the history shows. The lookup reads the environment of its process, so
//! each test runs its body in a process of its own.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use voltip_core::ForegroundApp;
use voltip_core::app_icons::{AppIconSource as _, IconFormat};
use voltip_desktop_lib::app_icons::SystemIcons;
use voltip_desktop_lib::app_names::AppNames;

/// Set in the process that runs a test's body.
const INSIDE: &str = "VOLTIP_APP_LOOKUP_TEST";
const DRAWING: &str = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"64\" height=\"64\"><rect width=\"64\" height=\"64\" fill=\"#a43\"/></svg>";

/// Runs `body` in a process whose desktop files and icons are the ones in `data`.
fn with_applications(test: &str, data: &Path, body: impl FnOnce()) {
    if std::env::var_os(INSIDE).is_some() {
        body();
        return;
    }
    let applications = data.join("applications");
    let icons = data.join("icons/hicolor/scalable/apps");
    for directory in [&applications, &icons] {
        std::fs::create_dir_all(directory).unwrap();
    }
    let desktop = "[Desktop Entry]\nType=Application\nName=Voltip Test Editor\nName[zh_CN]=测试编辑器\nIcon=dev.voltip.Editor\nStartupWMClass=VoltipEditor\n";
    std::fs::write(applications.join("dev.voltip.Editor.desktop"), desktop).unwrap();
    std::fs::write(icons.join("dev.voltip.Editor.svg"), DRAWING).unwrap();
    let run = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test, "--nocapture"])
        .env(INSIDE, "1")
        .env("XDG_DATA_HOME", data)
        .env("XDG_DATA_DIRS", data)
        .env("LC_ALL", "zh_CN.UTF-8")
        .env_remove("DISPLAY")
        .output()
        .unwrap();
    let told = [run.stdout, run.stderr].map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).concat();
    assert!(run.status.success() && told.contains("1 passed"), "{told}");
}

#[test]
fn an_installed_application_has_its_icon_and_its_name() {
    let data = tempfile::tempdir().unwrap();
    with_applications("an_installed_application_has_its_icon_and_its_name", data.path(), || {
        // The window has gone, or its number is another application's: the id still leads there.
        for window in [None, Some(1)] {
            let icon = SystemIcons.icon("voltipeditor", window).unwrap().expect("the icon of the desktop file");
            assert_eq!((icon.format, icon.bytes.as_slice()), (IconFormat::Svg, DRAWING.as_bytes()));
        }
        assert_eq!(SystemIcons.icon("voltip-no-such-app", None), Ok(None));
        let editor = ForegroundApp { app_id: "voltipeditor".into(), name: "VoltipEditor".into(), title: Some("报告".into()), window: Some(1) };
        // The interface follows the system here, whose language is Chinese. A first answer may come
        // after the probe has stopped waiting for it.
        let end = Instant::now() + Duration::from_secs(30);
        let named = loop {
            let named = AppNames::default().name(editor.clone(), None, Duration::ZERO);
            if named.name != editor.name || Instant::now() > end {
                break named;
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(named, ForegroundApp { name: "测试编辑器".into(), ..editor });
    });
}

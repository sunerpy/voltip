//! Icons of the applications of a real Mac (docs/dictation.md §18): TextEdit and Safari by their
//! bundle identifiers, the Finder through its process, and none for an id nobody has, on several
//! threads at once and never on the main one. Nothing is started and nothing is shown. Ignored,
//! because it reads the applications of the computer; CI runs it on its Macs (`macos`), and on any
//! Mac it is
//! `cargo test -p voltip-apps --test apps_macos -- --ignored --nocapture`.
//!
//! `VOLTIP_APPS_OUT` names a directory to write the icons to, for looking at them.

#![allow(clippy::unwrap_used, clippy::expect_used)]
#![cfg(target_os = "macos")]

mod support;

use std::process::Command;
use std::time::Instant;

use support::check;
use voltip_apps::{NameHint, display_name, icon};

/// An icon of 64 pixels whose corners are see-through, as every icon of Apple's is.
fn check_apple(id: &str, process: Option<u64>) -> Vec<u8> {
    let start = Instant::now();
    let icon = icon(id, process).unwrap().unwrap_or_else(|| panic!("{id} is part of macOS"));
    println!("{id}: {} bytes in {:?}", icon.bytes.len(), start.elapsed());
    let pixels = check(id, &icon);
    assert_eq!(pixels.width(), 64, "{id}");
    for (x, y) in [(0, 0), (63, 0), (0, 63), (63, 63)] {
        assert_eq!(pixels.at(x, y)[3], 0, "{id}: the corner {x}, {y}");
    }
    icon.bytes
}

#[test]
#[ignore = "reads the applications of a real Mac"]
fn applications_are_found_by_their_id_in_any_case() {
    // As the probe reports it, in lower case, and as the bundle writes it.
    assert_eq!(check_apple("com.apple.textedit", None), check_apple("com.apple.TextEdit", None));
    assert_ne!(check_apple("com.apple.safari", None), check_apple("com.apple.textedit", None));
    assert_eq!(icon("app.voltip.no-such-application", None), Ok(None));
    assert_eq!(display_name("com.apple.safari", NameHint { name: "Safari", ..NameHint::default() }), None, "the probe has the name");
}

#[test]
#[ignore = "reads the applications of a real Mac"]
fn a_running_application_is_found_through_its_process() {
    let output = Command::new("/usr/bin/pgrep").args(["-x", "Finder"]).output().unwrap();
    let finder: u64 = String::from_utf8(output.stdout).unwrap().lines().next().expect("the Finder runs").parse().unwrap();
    let shown = check_apple("com.apple.finder", Some(finder));
    assert_eq!(shown, check_apple("com.apple.finder", None), "the same by its id");
    let textedit = check_apple("com.apple.textedit", None);
    for other in [finder, 0, u64::MAX] {
        assert_eq!(check_apple("com.apple.textedit", Some(other)), textedit, "the process of another application is not used");
    }
}

#[test]
#[ignore = "reads the applications of a real Mac"]
fn several_threads_may_ask_at_once() {
    let ids = ["com.apple.textedit", "com.apple.safari", "com.apple.finder", "com.apple.systempreferences"];
    let expected = ids.map(|id| icon(id, None).unwrap());
    std::thread::scope(|threads| {
        for _ in 0..4 {
            threads.spawn(|| {
                for _ in 0..10 {
                    assert_eq!(ids.map(|id| icon(id, None).unwrap()), expected);
                }
            });
        }
    });
}

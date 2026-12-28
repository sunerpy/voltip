//! Icons and names of the applications of a real Linux desktop (docs/dictation.md §18): every
//! desktop file installed here is looked up by its id, and windows on a real X server carry a
//! `_NET_WM_ICON`, well made and damaged. The windows belong to this test, except for one of xterm
//! where that is installed. Ignored, because it needs an X server and reads the applications of the
//! computer; CI runs it under Xvfb (`smoke-desktop`):
//! `xvfb-run -a cargo test -p voltip-apps --test apps_linux -- --ignored --test-threads=1 --nocapture`.
//!
//! `VOLTIP_APPS_OUT` names a directory to write the icons to, for looking at them.

#![allow(clippy::unwrap_used, clippy::expect_used)]
#![cfg(target_os = "linux")]

mod support;

use std::path::Path;
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use support::check_any;
use voltip_apps::{IconFormat, NameHint, display_name, icon, prepare};
use voltip_platform::foreground::normalize_app_id;
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt as _, CreateWindowAux, PropMode, Window, WindowClass};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

/// The class of this test's windows; no desktop file belongs to it.
const OWN: &str = "Voltip-apps-check";
/// How long xterm may take to open its window.
const WAIT: Duration = Duration::from_secs(20);

const RED: u32 = 0xffff_0000;
const GREEN: u32 = 0xff00_ff00;
const BLUE: u32 = 0xff00_00ff;

struct Server {
    connection: RustConnection,
    root: Window,
    icon: Atom,
}

impl Server {
    fn open() -> Self {
        let (connection, screen) = x11rb::connect(None).expect("DISPLAY: an X server (xvfb-run)");
        let root = connection.setup().roots[screen].root;
        let icon = connection.intern_atom(false, b"_NET_WM_ICON").unwrap().reply().unwrap().atom;
        Self { connection, root, icon }
    }

    /// A window of the class `class`, which is not shown.
    fn window(&self, class: &str) -> Window {
        let id = self.connection.generate_id().unwrap();
        let aux = CreateWindowAux::new();
        self.connection.create_window(0, id, self.root, 0, 0, 10, 10, 0, WindowClass::INPUT_OUTPUT, 0, &aux).unwrap().check().unwrap();
        let class = format!("instance\0{class}\0");
        self.connection.change_property8(PropMode::REPLACE, id, AtomEnum::WM_CLASS, AtomEnum::STRING, class.as_bytes()).unwrap().check().unwrap();
        id
    }

    fn set_icon(&self, window: Window, kind: AtomEnum, words: &[u32]) {
        self.connection.delete_property(window, self.icon).unwrap().check().unwrap();
        // In parts, each well under the longest request of a server without BIG-REQUESTS.
        for part in words.chunks(32 * 1024) {
            self.connection.change_property32(PropMode::APPEND, window, self.icon, kind, part).unwrap().check().unwrap();
        }
    }

    /// The first window of the class `class` below `window`.
    fn find(&self, window: Window, class: &str) -> Option<Window> {
        let is = |window: Window| {
            let reply = self.connection.get_property(false, window, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64).ok()?.reply().ok()?;
            voltip_platform::foreground::from_wm_class(&reply.value).map(|identity| identity.app_id == class)
        };
        let children = self.connection.query_tree(window).ok()?.reply().ok()?.children;
        children.into_iter().find_map(|child| if is(child) == Some(true) { Some(child) } else { self.find(child, class) })
    }
}

/// A picture for `_NET_WM_ICON`: a see-through margin of a quarter, one colour inside.
fn picture(side: u32, colour: u32) -> Vec<u32> {
    let inside = side / 4..side - side / 4;
    let pixels = (0..side * side).map(|n| if inside.contains(&(n % side)) && inside.contains(&(n / side)) { colour } else { 0 });
    [side, side].into_iter().chain(pixels).collect()
}

#[test]
#[ignore = "needs an X server"]
fn a_window_without_a_desktop_file_shows_its_own_icon() {
    let server = Server::open();
    let id = normalize_app_id(OWN);
    let window = server.window(OWN);
    let shown = || icon(&id, Some(u64::from(window))).unwrap();
    assert_eq!(shown(), None, "it has no icon");

    // The smallest picture that is large enough, wherever it is among the others.
    server.set_icon(window, AtomEnum::CARDINAL, &[picture(16, RED), picture(256, GREEN), picture(128, BLUE), picture(48, RED)].concat());
    let start = Instant::now();
    let png = shown().expect("its own icon");
    println!("an icon of 128 pixels from its window: {:?}", start.elapsed());
    let pixels = voltip_apps::pixels::Pixels::decode_png(&png.bytes).unwrap();
    assert_eq!((pixels.width(), pixels.height()), (64, 64));
    assert_eq!((pixels.at(32, 32), pixels.at(0, 0)), ([0, 0, 255, 255], [0, 0, 0, 0]));

    assert_eq!(icon("another-application", Some(u64::from(window))), Ok(None), "the window of another application is not used");
    assert_eq!(icon(&id, None), Ok(None), "without the window nothing is known about it");
    server.connection.destroy_window(window).unwrap().check().unwrap();
    assert_eq!(shown(), None, "it was closed");
    assert_eq!(icon(&id, Some(u64::from(server.root))), Ok(None), "the root window has no class");
    assert_eq!(icon(&id, Some(u64::MAX)), Ok(None), "no number of a window");
}

/// What another program wrote on its window may be anything.
#[test]
#[ignore = "needs an X server"]
fn a_damaged_icon_on_a_window_is_none() {
    let server = Server::open();
    let id = normalize_app_id(OWN);
    let window = server.window(OWN);
    let good = picture(64, GREEN);
    let cases: [(&str, AtomEnum, Vec<u32>); 8] = [
        ("empty", AtomEnum::CARDINAL, vec![]),
        ("a width alone", AtomEnum::CARDINAL, vec![64]),
        ("a size alone", AtomEnum::CARDINAL, vec![64, 64]),
        ("cut short", AtomEnum::CARDINAL, good[..good.len() - 1].to_vec()),
        ("no height", AtomEnum::CARDINAL, vec![64, 0, 1, 2, 3]),
        ("larger than any icon", AtomEnum::CARDINAL, vec![u32::MAX, u32::MAX, 1, 2, 3]),
        ("another type", AtomEnum::ATOM, good.clone()),
        ("nothing to see", AtomEnum::CARDINAL, picture(64, 0)),
    ];
    for (what, kind, words) in cases {
        server.set_icon(window, kind, &words);
        assert_eq!(icon(&id, Some(u64::from(window))), Ok(None), "{what}");
    }
    server.connection.change_property8(PropMode::REPLACE, window, server.icon, AtomEnum::STRING, b"icon").unwrap().check().unwrap();
    assert_eq!(icon(&id, Some(u64::from(window))), Ok(None), "a text");
    // A good picture before a damaged one still counts.
    server.set_icon(window, AtomEnum::CARDINAL, &[good, vec![0, 7]].concat());
    assert!(icon(&id, Some(u64::from(window))).unwrap().is_some());
}

/// Every application installed here, by the id its window would have if it kept to the desktop
/// file's name.
#[test]
#[ignore = "reads the applications of the computer"]
fn installed_applications_are_found_by_their_desktop_files() {
    let start = Instant::now();
    prepare();
    println!("the desktop files: {:?}", start.elapsed());
    let mut ids: Vec<String> = std::fs::read_dir("/usr/share/applications")
        .expect("desktop files")
        .filter_map(|entry| Path::new(&entry.unwrap().file_name()).file_name()?.to_str()?.strip_suffix(".desktop").map(str::to_owned))
        .collect();
    ids.sort();
    let (mut pictures, mut drawings, mut none) = (0, 0, Vec::new());
    for id in ids {
        let start = Instant::now();
        let icon = icon(&id, None).unwrap();
        let took = start.elapsed();
        let hint = |language| NameHint { name: &id, language: Some(language), ..NameHint::default() };
        let names = ["en", "zh-CN"].map(|language| display_name(&id, hint(language)));
        match &icon {
            Some(icon) => {
                *if icon.format == IconFormat::Png { &mut pictures } else { &mut drawings } += 1;
                println!("{id}: {} in {took:?}; {names:?}", check_any(&id, icon));
            }
            None => {
                println!("{id}: none in {took:?}; {names:?}");
                none.push(id);
            }
        }
    }
    println!("{pictures} pictures, {drawings} drawings, none for {none:?}");
    assert!(pictures + drawings > 0, "no application here has an icon");
}

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
#[ignore = "needs an X server"]
fn the_window_of_a_running_application_leads_to_its_icon() {
    let Ok(xterm) = Command::new("xterm").args(["-e", "sleep", "60"]).spawn().map(Running) else {
        println!("xterm is not installed: not checked");
        return;
    };
    let server = Server::open();
    let end = Instant::now() + WAIT;
    let window = loop {
        if let Some(window) = server.find(server.root, "xterm") {
            break window;
        }
        assert!(Instant::now() < end, "xterm opened no window");
        std::thread::sleep(Duration::from_millis(20));
    };
    let shown = icon("xterm", Some(u64::from(window))).unwrap().expect("xterm has an icon");
    println!("xterm: {}; {:?}", check_any("xterm-window", &shown), display_name("xterm", NameHint { name: "XTerm", ..NameHint::default() }));
    drop(xterm);
}

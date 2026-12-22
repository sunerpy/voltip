//! The pill's real window on a real X server (docs/dictation.md §38, §39.10): the shell's own
//! `overlay` functions on the WebKitGTK runtime, and what the X server says of the window. The page
//! is not the pill's (the asset protocol answers 404); it is the window that is looked at.
//!
//! One test, because GTK belongs to the first thread that starts it. It needs an X server and
//! xdotool, so it is ignored: CI runs it under Xvfb (`smoke-desktop`):
//! `xvfb-run -a -s "-screen 0 1280x1024x24 -noreset" cargo test -p voltip-desktop --test pill_window -- --ignored`.

#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Listener as _, Manager as _, Wry};
use voltip_core::{DictationPhase, OverlayPlacement};
use voltip_desktop_lib::overlay::{self, DragPhase, OVERLAY_EXTENT_EVENT, OVERLAY_LABEL, OverlaySlot, PillPlace, PillStacking};
use voltip_desktop_lib::pill_extent::{Grows, PillExtent};
use x11rb::protocol::xproto::{ConnectionExt as _, MapState};
use x11rb::rust_connection::RustConnection;

/// How long a change may take to reach the X server.
const WAIT: Duration = Duration::from_secs(10);
/// How long the window is watched for a change that must not come.
const QUIET: Duration = Duration::from_millis(400);

/// A window as the X server has it: left, top, width, height.
type Geometry = (i32, i32, i32, i32);

struct Pill {
    app: AppHandle<Wry>,
    conn: RustConnection,
    root: u32,
    xid: u32,
    /// The screen's size.
    screen: (i32, i32),
    /// The extents the page was told by event.
    told: mpsc::Receiver<String>,
}

impl Pill {
    /// The prewarmed window, shown for the first time at `place`: until then GTK has no X window.
    fn shown(app: AppHandle<Wry>, place: &PillPlace) -> Self {
        let window = app.get_webview_window(OVERLAY_LABEL).expect("the prewarmed window");
        overlay::show_live(&app, place, "listening").unwrap();
        let until = Instant::now() + WAIT;
        let xid = loop {
            // By its title: tao is built without the feature that hands out X handles.
            let found = Command::new("xdotool").args(["search", "--name", "^Voltip Overlay$"]).output().expect("xdotool");
            if let Some(xid) = String::from_utf8_lossy(&found.stdout).lines().next() {
                break xid.parse().unwrap();
            }
            assert!(Instant::now() < until, "no X window");
            std::thread::sleep(Duration::from_millis(20));
        };
        let (conn, screen) = x11rb::connect(None).expect("DISPLAY");
        let root = x11rb::connection::Connection::setup(&conn).roots[screen].clone();
        let (tx, told) = mpsc::channel();
        window.listen(OVERLAY_EXTENT_EVENT, move |event| {
            let _ = tx.send(event.payload().to_owned());
        });
        let screen = (root.width_in_pixels.into(), root.height_in_pixels.into());
        Self { app, conn, root: root.root, xid, screen, told }
    }

    fn geometry(&self) -> Geometry {
        let size = self.conn.get_geometry(self.xid).unwrap().reply().unwrap();
        let at = self.conn.translate_coordinates(self.xid, self.root, 0, 0).unwrap().reply().unwrap();
        (at.dst_x.into(), at.dst_y.into(), size.width.into(), size.height.into())
    }

    fn on_screen(&self) -> bool {
        self.conn.get_window_attributes(self.xid).unwrap().reply().unwrap().map_state == MapState::VIEWABLE
    }

    /// Until the window has `wanted`, and it still has a moment later: GTK may ask for a size of its
    /// own with its next frame.
    fn expect(&self, wanted: Geometry, what: &str) {
        let until = Instant::now() + WAIT;
        while self.geometry() != wanted {
            assert!(Instant::now() < until, "{what}: the window is at {:?}, not {wanted:?}", self.geometry());
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(QUIET);
        assert_eq!(self.geometry(), wanted, "{what}: the window did not stay");
    }

    fn expect_shown(&self, shown: bool) {
        let until = Instant::now() + WAIT;
        while self.on_screen() != shown {
            assert!(Instant::now() < until, "the window is not {}", if shown { "shown" } else { "hidden" });
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// On the main thread, where the commands run.
    fn main<T: Send + 'static>(&self, run: impl FnOnce(&AppHandle<Wry>) -> T + Send + 'static) -> T {
        let (tx, rx) = mpsc::channel();
        let app = self.app.clone();
        self.app.run_on_main_thread(move || tx.send(run(&app)).unwrap()).unwrap();
        rx.recv_timeout(WAIT).expect("the main thread")
    }

    fn resize(&self, height: f64) -> PillExtent {
        self.main(move |app| overlay::resize(app, height))
    }

    /// From another thread, as `follow_dictation` does.
    fn show(&self, place: &PillPlace) {
        overlay::show_live(&self.app, place, "listening").unwrap();
    }

    fn drag(&self, phase: DragPhase, seq: u64, pressed: Option<(f64, f64)>) {
        self.main(move |app| overlay::drag(app, phase, 1, seq, pressed));
    }

    /// The extent the page is told next.
    fn news(&self) -> Option<String> {
        self.told.recv_timeout(QUIET).ok()
    }
}

fn pointer(x: i32, y: i32) {
    let done = Command::new("xdotool").args(["mousemove", "--sync", &x.to_string(), &y.to_string()]).status().expect("xdotool");
    assert!(done.success());
}

fn check(app: AppHandle<Wry>) {
    let bottom = PillPlace { placement: OverlayPlacement::Bottom, position: None };
    let pill = &Pill::shown(app, &bottom);
    let (width, height) = pill.screen;
    let left = (width - 480) / 2;
    let base = (left, height - 64 - 24, 480, 64);

    pill.expect_shown(true);
    pill.expect(base, "the pill alone, at the bottom");

    // It grows over the pill, whose place stays, and shrinks back to it.
    assert_eq!(pill.resize(300.0), PillExtent { height: 300, grows: Grows::Up });
    pill.expect((left, height - 300 - 24, 480, 300), "a panel at the bottom");
    assert_eq!(pill.resize(2_000.0), PillExtent { height: 460, grows: Grows::Up });
    pill.expect((left, height - 460 - 24, 480, 460), "the tallest panel");
    // The take's next phase shows the pill again: the panel stays.
    pill.show(&bottom);
    pill.expect((left, height - 460 - 24, 480, 460), "the same panel, a phase later");
    assert_eq!(pill.resize(0.0), PillExtent { height: 64, grows: Grows::Up });
    pill.expect(base, "the pill alone again");

    // At the top it grows down.
    let top = PillPlace { placement: OverlayPlacement::Top, position: None };
    pill.resize(200.0);
    assert_eq!(pill.news(), None, "the answers told the page everything");
    pill.show(&top);
    pill.expect((left, 24, 480, 200), "a panel at the top");
    assert_eq!(pill.news().as_deref(), Some(r#"{"height":200,"grows":"down"}"#));

    // Hidden, the window has its own height again, and the page is told.
    overlay::hide(&pill.app);
    pill.expect_shown(false);
    assert_eq!(pill.news().as_deref(), Some(r#"{"height":64,"grows":"down"}"#));
    // The page asks before the pill shows: answered at once, seen when it shows.
    assert_eq!(pill.resize(150.0).height, 150);
    assert!(!pill.on_screen(), "a request shows nothing");
    pill.show(&bottom);
    pill.expect_shown(true);
    pill.expect((left, height - 150 - 24, 480, 150), "the height asked for while hidden");

    // Switched off (§39.3): no phase of a take shows, but a question's answer does, until it is closed.
    let off = PillPlace { placement: OverlayPlacement::Off, position: None };
    let recording = DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false };
    let replied = DictationPhase::Replied { question: "几点开会".into(), text: "十点。".into(), truncated: false };
    for after in [&DictationPhase::Idle, &recording] {
        overlay::apply_phase(&pill.app, &recording, &off);
        pill.expect_shown(false);
        overlay::apply_phase(&pill.app, &replied, &off);
        pill.expect_shown(true);
        pill.expect(base, "the answer with the pill off");
        overlay::apply_phase(&pill.app, after, &off);
        pill.expect_shown(false);
    }
    pill.show(&bottom);
    pill.expect_shown(true);

    drag(pill, &bottom);
}

/// A panel dragged by its pill: the window's size is left alone until it is let go; then the pill
/// stays where it was put, the panel is on the side with the room, and what is kept is the pill's
/// place, not the window's.
fn drag(pill: &Pill, bottom: &PillPlace) {
    let (width, height) = pill.screen;
    let left = (width - 480) / 2;
    while pill.news().is_some() {}
    pill.resize(300.0);
    pill.expect((left, height - 324, 480, 300), "before the drag");
    // Pressed on the pill's middle, 268 px into the page.
    pointer(left + 240, height - 324 + 268);
    pill.drag(DragPhase::Start, 0, Some((240.0, 268.0)));
    pointer(left + 40, 132);
    pill.drag(DragPhase::Move, 1, None);
    pill.expect((left - 200, 132 - 268, 480, 300), "the held point under the pointer");
    // The page needs more room while the pill is held: later.
    assert_eq!(pill.resize(400.0), PillExtent { height: 300, grows: Grows::Up });
    pill.expect((left - 200, 132 - 268, 480, 300), "held");
    pill.drag(DragPhase::End, 2, None);
    // What goes to the settings: the place of the pill alone. Read at once: the shell keeps it for
    // itself only until the place in force is this one.
    let share = |at: i32, room: i32| u16::try_from((i64::from(at) * 10_000 + i64::from(room) / 2) / i64::from(room)).unwrap();
    let slot = pill.app.state::<OverlaySlot>();
    let kept = slot.position_with(None).expect("the place it was dragged to");
    assert_eq!((kept.x, kept.y), (share(left - 200, width - 480), share(100, height - 64)));
    // The pill was put at y = 100: no room above it, so the panel hangs from it.
    pill.expect((left - 200, 100, 480, 400), "let go");
    assert_eq!(pill.news().as_deref(), Some(r#"{"height":400,"grows":"down"}"#));
    assert_eq!(pill.resize(64.0), PillExtent { height: 64, grows: Grows::Down });
    pill.expect((left - 200, 100, 480, 64), "the pill where it was let go");
    // The next take shows it there, whatever its height.
    let place = PillPlace { position: Some(kept), ..bottom.clone() };
    pill.show(&place);
    pill.expect((left - 200, 100, 480, 64), "the next phase");
    pill.resize(120.0);
    pill.expect((left - 200, 100, 480, 120), "a panel under the dragged pill");
    // A page that starts over knows nothing of the panel: the pill alone, where it is.
    pill.main(|app| app.get_webview_window(OVERLAY_LABEL).unwrap().reload()).unwrap();
    pill.expect((left - 200, 100, 480, 64), "the page loaded again");
}

#[test]
#[ignore = "needs an X server (DISPLAY) and xdotool"]
fn the_real_window_grows_from_the_pill_and_a_drag_keeps_the_pills_own_place() {
    assert_eq!(overlay::movable_here(), (true, "x11"), "an X11 session: unset WAYLAND_DISPLAY");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(OverlaySlot::default())
        .manage(PillStacking::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("the app");
    overlay::prewarm(app.handle()).expect("the pill's window");
    let handle = app.handle().clone();
    let checks = std::thread::spawn(move || {
        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check(handle.clone())));
        handle.exit(0);
        checked
    });
    app.run_return(|_, _| {});
    if let Err(failure) = checks.join().unwrap() {
        std::panic::resume_unwind(failure);
    }
}

//! The pill's real window on a real X server (docs/dictation.md §38, §39.10): the shell's own
//! `overlay` functions on the WebKitGTK runtime, and what the X server says of the window. The page
//! is not the pill's but a blank one ([`BlankPage`]); it is the window that is looked at.
//!
//! One test, because GTK belongs to the first thread that starts it. It needs an X server and
//! xdotool, so it is ignored: CI runs it under Xvfb (`smoke-desktop`):
//! `xvfb-run -a -s "-screen 0 1280x1024x24 -noreset" cargo test -p voltip-desktop --test pill_window -- --ignored`.

#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::borrow::Cow;
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Listener as _, Manager as _, Wry};
use voltip_core::{DictationPhase, DictationStatus, FailureCode, OverlayPlacement, TakeKind};
use voltip_desktop_lib::overlay::{self, DragPhase, OVERLAY_EXTENT_EVENT, OVERLAY_LABEL, OverlaySlot, PillPlace, PillStacking};
use voltip_desktop_lib::pill_clicks::ClickArea;
use voltip_desktop_lib::pill_extent::{Grows, PillExtent};
use x11rb::protocol::shape::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{ConnectionExt as _, MapState};
use x11rb::rust_connection::RustConnection;

/// How long a change may take to reach the X server.
const WAIT: Duration = Duration::from_secs(10);
/// How long the window is watched for a change that must not come.
const QUIET: Duration = Duration::from_millis(400);

/// A window as the X server has it: left, top, width, height.
type Geometry = (i32, i32, i32, i32);

/// The pill's page began or finished loading. Its start makes the window the pill's alone again:
/// until then nothing may be asked of it. The first web process of a cold machine takes more than a
/// second.
type Loads = mpsc::Receiver<PageLoadEvent>;

/// Until the page's next load event is `event`.
fn until_load(loads: &Loads, event: PageLoadEvent, what: &str) {
    while loads.recv_timeout(WAIT).expect(what) != event {}
}

/// The window's page: blank, and like the pill's, whose frame is as tall as the window and hides
/// what does not fit, never taller than its window. WebKitGTK asks for the height of what its page
/// lays out beyond its view, and a GTK window that cannot be resized takes the height its content
/// asks for, above its own limits. Without a page the asset protocol answered with the text `asset
/// not found: index.html`, which the hidden view, one pixel wide, laid out a letter a line: the
/// window came up 431 px high.
struct BlankPage;

impl tauri::Assets<Wry> for BlankPage {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let page = b"<!doctype html><html style=\"height:100%\"><body style=\"margin:0;height:100%;overflow:hidden\"></body></html>";
        (key.as_ref() == "/index.html").then_some(Cow::Borrowed(page.as_slice()))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

struct Pill {
    app: AppHandle<Wry>,
    conn: RustConnection,
    root: u32,
    xid: u32,
    /// The screen's size.
    screen: (i32, i32),
    /// The extents the page was told by event.
    told: mpsc::Receiver<String>,
    loads: Loads,
}

impl Pill {
    /// The prewarmed window, shown for the first time at `place`: until then GTK has no X window.
    /// The app makes it at startup, so its page has loaded and been laid out, in a hidden view one
    /// pixel wide, long before the first take shows it.
    fn shown(app: AppHandle<Wry>, place: &PillPlace, loads: Loads) -> Self {
        let window = app.get_webview_window(OVERLAY_LABEL).expect("the prewarmed window");
        until_load(&loads, PageLoadEvent::Finished, "the pill's page");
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
        Self { app, conn, root: root.root, xid, screen, told, loads }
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

    /// The page says where the pill is in the window.
    fn take_clicks(&self, areas: Option<Vec<ClickArea>>) {
        self.main(move |app| overlay::take_clicks(app, areas));
    }

    /// Until the X server's input region of the window is `wanted`: left, top, width, height.
    fn expect_clicks(&self, wanted: &[Geometry], what: &str) {
        let until = Instant::now() + WAIT;
        loop {
            let region = self.conn.shape_get_rectangles(self.xid, shape::SK::INPUT).unwrap().reply().unwrap();
            let mut have: Vec<Geometry> = region.rectangles.iter().map(|r| (r.x.into(), r.y.into(), r.width.into(), r.height.into())).collect();
            have.sort_unstable_by_key(|&(x, y, ..)| (y, x));
            if have == wanted {
                return;
            }
            assert!(Instant::now() < until, "{what}: the window takes clicks in {have:?}, not {wanted:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Whether the window under the pointer is the pill's, with the pointer at `x`, `y` of its page:
    /// where a click would go.
    fn under_pointer(&self, (x, y): (i32, i32)) -> bool {
        let (left, top, ..) = self.geometry();
        pointer(left + x, top + y);
        self.conn.query_pointer(self.root).unwrap().reply().unwrap().child == self.xid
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

fn check(app: AppHandle<Wry>, loads: Loads) {
    let bottom = PillPlace { placement: OverlayPlacement::Bottom, position: None };
    let pill = &Pill::shown(app, &bottom, loads);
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
    // The page asks before the pill shows, for the place in force: answered at once, and the hidden
    // window has it from then on. A window that got it with the show came up with what the page had
    // drawn for 64 px at the top of it, and the capsule dropped to its place a moment later.
    assert_eq!(pill.resize(150.0).height, 150);
    let given = pill.app.state::<OverlaySlot>().placed().expect("the window was placed");
    assert_eq!((given.x, given.y, given.width, given.height), (left, 24, 480, 150), "given to the hidden window");
    assert!(!pill.on_screen(), "a request shows nothing");
    // docs/dictation.md §13.1: a press that has not said what it is for shows nothing, and the window
    // that is hidden keeps that height. Each of its statuses gave the window its own height back 80 ms
    // later, which is when the key goes up and the pill shows.
    let recording = DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false };
    let undecided = DictationStatus { phase: recording.clone(), undecided: true, ..DictationStatus::default() };
    for _ in 0..2 {
        overlay::apply_phase(&pill.app, &undecided, &bottom);
    }
    std::thread::sleep(QUIET);
    assert_eq!(pill.app.state::<OverlaySlot>().placed(), Some(given), "the hidden window was left alone");
    assert_eq!(pill.news(), None, "and the page has nothing to ask for again");
    pill.show(&bottom);
    pill.expect_shown(true);
    pill.expect((left, height - 150 - 24, 480, 150), "the height asked for while hidden");
    assert_eq!(pill.news().as_deref(), Some(r#"{"height":150,"grows":"up"}"#), "from the top to the bottom");
    // What is on screen goes with such a press, as with any hide: once, however many statuses it has.
    for _ in 0..2 {
        overlay::apply_phase(&pill.app, &undecided, &bottom);
        std::thread::sleep(Duration::from_millis(40));
    }
    pill.expect_shown(false);
    assert_eq!(pill.news().as_deref(), Some(r#"{"height":64,"grows":"up"}"#));
    assert_eq!(pill.resize(150.0).height, 150);
    std::thread::sleep(QUIET);
    assert_eq!(pill.app.state::<OverlaySlot>().placed().map(|rect| rect.height), Some(150), "the second hide came to a hidden window");
    pill.show(&bottom);
    pill.expect_shown(true);

    // Switched off (§39.3): no phase of a take shows, but a question's answer does, until it is closed.
    let off = PillPlace { placement: OverlayPlacement::Off, position: None };
    let replied = DictationPhase::Replied { question: "几点开会".into(), text: "十点。".into(), truncated: false, replacement: false, language: None };
    let apply = |phase: &DictationPhase, session: u64| {
        overlay::apply_phase(&pill.app, &DictationStatus { phase: phase.clone(), kind: TakeKind::Ask, session, ..DictationStatus::default() }, &off);
    };
    for after in [&DictationPhase::Idle, &recording] {
        apply(&recording, 1);
        pill.expect_shown(false);
        apply(&replied, 1);
        pill.expect_shown(true);
        pill.expect(base, "the answer with the pill off");
        apply(after, 1);
        pill.expect_shown(false);
    }
    // A question that failed says so and goes by itself, once.
    let failed = DictationPhase::Failed { code: FailureCode::Refine, message: "x".into(), text: Some("几点开会".into()) };
    apply(&failed, 2);
    pill.expect_shown(true);
    pill.expect_shown(false);
    apply(&failed, 2);
    std::thread::sleep(QUIET);
    assert!(!pill.on_screen(), "the same failure again");
    pill.show(&bottom);
    pill.expect_shown(true);

    clicks(pill, &bottom);
    drag(pill, &bottom);
}

/// Only the pill takes clicks: what is beside the capsule, around the box and between the two leaves
/// them to the window behind.
fn clicks(pill: &Pill, bottom: &PillPlace) {
    let area = |x: i32, y: i32, width: i32, height: i32| ClickArea { x: x.into(), y: y.into(), width: width.into(), height: height.into() };
    pill.resize(280.0);
    let height = pill.geometry().3;
    assert!(pill.under_pointer((4, 4)), "a page that has not said where the pill is has the whole window");
    pill.take_clicks(Some(vec![area(20, 100, 440, 116), area(136, 226, 208, 44)]));
    pill.expect_clicks(&[(20, 100, 440, 116), (136, 226, 208, 44)], "a box over the capsule");
    for (at, taken) in [((240, 150), true), ((240, 248), true), ((240, 221), false), ((60, 248), false), ((240, 40), false), ((4, 270), false)] {
        assert_eq!(pill.under_pointer(at), taken, "{at:?} in a window {height} high");
    }
    // Hidden and shown again, the window has the areas it was told last.
    overlay::hide(&pill.app);
    pill.expect_shown(false);
    pill.take_clicks(Some(vec![area(136, 226, 208, 44)]));
    pill.show(bottom);
    pill.expect_shown(true);
    pill.resize(280.0);
    pill.expect_clicks(&[(136, 226, 208, 44)], "told while hidden");
    // A page with nothing on it, then one that starts over.
    pill.take_clicks(Some(Vec::new()));
    pill.expect_clicks(&[], "nothing to click");
    pill.take_clicks(None);
    let (.., width, height) = pill.geometry();
    pill.expect_clicks(&[(0, 0, width, height)], "the whole window again");
    pill.resize(64.0);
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
    pill.take_clicks(Some(vec![ClickArea { x: 136.0, y: 10.0, width: 208.0, height: 44.0 }]));
    // A page that starts over knows nothing of the panel: the pill alone, where it is.
    pill.main(|app| app.get_webview_window(OVERLAY_LABEL).unwrap().reload()).unwrap();
    until_load(&pill.loads, PageLoadEvent::Started, "the page again");
    pill.expect((left - 200, 100, 480, 64), "the page loaded again");
    pill.expect_clicks(&[(0, 0, 480, 64)], "and it has not said where the pill is");
}

#[test]
#[ignore = "needs an X server (DISPLAY) and xdotool"]
fn the_real_window_grows_from_the_pill_and_a_drag_keeps_the_pills_own_place() {
    assert_eq!(overlay::movable_here(), (true, "x11"), "an X11 session: unset WAYLAND_DISPLAY");
    let (load_events, loads) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .on_page_load(move |_, load| {
            let _ = load_events.send(load.event());
        })
        .manage(OverlaySlot::default())
        .manage(PillStacking::default())
        .build(tauri::test::mock_context(BlankPage))
        .expect("the app");
    overlay::prewarm(app.handle()).expect("the pill's window");
    let handle = app.handle().clone();
    let checks = std::thread::spawn(move || {
        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check(handle.clone(), loads)));
        handle.exit(0);
        checked
    });
    app.run_return(|_, _| {});
    if let Err(failure) = checks.join().unwrap() {
        std::panic::resume_unwind(failure);
    }
}

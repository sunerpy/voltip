//! X11 / XWayland backend of the lone-key trigger (docs/dictation.md §13.1).
//!
//! XInput 2 raw events selected on the root window report every key and button whichever window
//! has the focus, and a grab by another client does not take them away (XI 2.1). They only
//! observe, so a modifier trigger reaches the focused application as usual. So does a second key
//! that joins it: the watch reports one, but cannot keep its space from the application, which is
//! why the shell offers none on X11. A mouse trigger is also grabbed passively on the root window
//! (`XGrabButton`, any modifiers): the server then hands that button to Voltip alone, and a held
//! back button no longer navigates the browser back.
//! Events from the XTEST devices (Voltip's own paste, xdotool) are not input and are ignored.
//! Under XWayland the server only sees input over X11 windows, like the chord's `XGrabKey`.
//!
//! [`record`] runs the same watch for the settings page's recorder (docs/dictation.md §39.9), with
//! every mouse button that can be a trigger grabbed.
//!
//! The loop blocks in `wait_for_event`; stopping sends a client message to an unmapped window of
//! the same connection, which wakes it.
//!
//! Keeping the watch (docs/dictation.md §29): when the connection breaks (the server restarted, a
//! client killed ours), [`SoloEdge::Lost`] says so and the thread connects again after
//! [`retry_after`]: 1, 2, 4 … 60 s. The first connection that works reports
//! [`SoloEdge::Recovered`]. [`is_down`] reads key and button state over a connection of its own.

use std::collections::HashSet;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;

use voltip_platform::held_key::{self, HeldKey, X11Key};
use voltip_platform::key_recorder::{CapturedKeys, KeyRecorder, RecordKey};
use voltip_platform::solo_key::{SoloCombo, SoloKey, x11_combo_keycode, x11_layout_has_altgr};
use voltip_platform::solo_key::{SoloEdge, SoloInput, SoloLoss, SoloTracker, x11_button, x11_keycode};
use x11rb::connection::Connection as _;
use x11rb::protocol::Event;
use x11rb::protocol::xinput::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{
    AtomEnum, ButtonIndex, ClientMessageEvent, ConnectionExt as _, CreateWindowAux, EventMask, GrabMode, ModMask, Window, WindowClass,
};
use x11rb::rust_connection::RustConnection;

use crate::watch::retry_after;

/// What the watch's thread and [`Backend`] share, under one lock: a stop and the publication of
/// a new connection never miss each other.
#[derive(Default)]
struct Shared {
    state: Mutex<SharedState>,
    /// Cuts the wait between two connection attempts short.
    wake: Condvar,
}

#[derive(Default)]
struct SharedState {
    stop: bool,
    /// The live connection and the window whose client message wakes its loop.
    live: Option<(Arc<RustConnection>, Window)>,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, SharedState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stopping(&self) -> bool {
        self.state().stop
    }

    /// Wait `wait`, or until asked to stop; whether to stop.
    fn wait(&self, wait: std::time::Duration) -> bool {
        let state = self.state();
        let (state, _) = self.wake.wait_timeout_while(state, wait, |state| !state.stop).unwrap_or_else(PoisonError::into_inner);
        state.stop
    }
}

/// The running watch: a thread blocked on its own X connection.
pub struct Backend {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl Backend {
    /// Wake the loop, let it end and close the connection, which releases the grab.
    pub fn stop(mut self) {
        let live = {
            let mut state = self.shared.state();
            state.stop = true;
            state.live.clone()
        };
        self.shared.wake.notify_all();
        if let Some((conn, wake)) = live {
            let event = ClientMessageEvent::new(32, wake, AtomEnum::NONE, [0u32; 5]);
            if let Err(e) = conn.send_event(false, wake, EventMask::NO_EVENT, event).map(|_| conn.flush()) {
                tracing::warn!(error = %e, "could not wake the lone-key watch");
            }
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }

    /// Nothing to do: the thread notices a lost connection itself.
    pub fn refresh(&self) {}
}

/// What the input is for.
enum Listener {
    /// The lone-key trigger.
    Trigger { key: SoloKey, combos: Vec<SoloCombo>, tracker: SoloTracker, tx: Sender<SoloEdge> },
    /// The settings page's recorder.
    Recorder { combos: Vec<SoloCombo>, recorder: KeyRecorder, tx: Sender<CapturedKeys> },
}

/// One key or button going down or up, as every client of the server hears it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RawInput {
    Key(u8, bool),
    Button(u8, bool),
}

impl Listener {
    /// The log's name for it.
    fn name(&self) -> &'static str {
        match self {
            Self::Trigger { key, .. } => key.as_str(),
            Self::Recorder { .. } => "recorder",
        }
    }

    /// The mouse buttons to keep from every other client.
    fn grabs(&self) -> Vec<u8> {
        match self {
            Self::Trigger { key, .. } => x11_button(*key).into_iter().collect(),
            Self::Recorder { .. } => SoloKey::ALL.into_iter().filter_map(x11_button).collect(),
        }
    }

    /// The connection came back: nothing pressed before it counts any more.
    fn put_back(&mut self) {
        match self {
            // Held across the gap: its release is not a press of its own.
            Self::Trigger { key, tracker, .. } => *tracker = tracker.resumed(is_down(&HeldKey::Solo(*key)).unwrap_or(false)),
            Self::Recorder { combos, recorder, .. } => *recorder = KeyRecorder::new(combos),
        }
    }

    /// Tell a trigger's shell about the connection; whether it still listens.
    fn health(&self, edge: SoloEdge) -> bool {
        match self {
            Self::Trigger { tx, .. } => tx.send(edge).is_ok(),
            Self::Recorder { .. } => true,
        }
    }

    /// Take one input in; whether whoever hears the results still listens.
    fn input(&mut self, input: RawInput, layout: &Layout) -> bool {
        match self {
            Self::Trigger { key, combos, tracker, tx } => {
                let edge = trigger_input(input, *key, combos).and_then(|input| tracker.feed(input));
                edge.is_none_or(|edge| tx.send(edge).is_ok())
            }
            Self::Recorder { recorder, tx, .. } => {
                let (key, down) = match input {
                    RawInput::Key(code, down) => (Some(RecordKey::x11(code, layout.row(code))), down),
                    RawInput::Button(button, down) => (RecordKey::x11_button(button), down),
                };
                let Some(key) = key else { return true };
                let recorded = if down { recorder.down(key) } else { recorder.up(&key) };
                recorded.captured.is_none_or(|captured| tx.send(captured).is_ok())
            }
        }
    }
}

/// The tracker's view of one input, or nothing for one that does not matter.
fn trigger_input(input: RawInput, key: SoloKey, combos: &[SoloCombo]) -> Option<SoloInput> {
    match input {
        RawInput::Key(code, down) => {
            if Some(code) == x11_keycode(key) {
                return Some(if down { SoloInput::TriggerDown } else { SoloInput::TriggerUp });
            }
            match (combos.iter().copied().find(|combo| x11_combo_keycode(*combo) == code), down) {
                (Some(combo), true) => Some(SoloInput::ComboDown(combo)),
                (Some(combo), false) => Some(SoloInput::ComboUp(combo)),
                (None, true) => Some(SoloInput::OtherDown),
                (None, false) => None,
            }
        }
        RawInput::Button(button, down) if Some(button) == x11_button(key) => Some(if down { SoloInput::TriggerDown } else { SoloInput::TriggerUp }),
        // Buttons 4–7 are the wheel: scrolling while a modifier is held is no chord.
        RawInput::Button(4..=7, _) | RawInput::Button(_, false) => None,
        RawInput::Button(_, true) => Some(SoloInput::OtherDown),
    }
}

/// The server's keyboard mapping: what each keycode types on the current layout.
#[derive(Default)]
struct Layout {
    first: u8,
    per: usize,
    keysyms: Vec<u32>,
}

impl Layout {
    fn read(conn: &RustConnection) -> Result<Self, String> {
        let setup = conn.setup();
        let (first, last) = (setup.min_keycode, setup.max_keycode);
        let count = u8::try_from(u16::from(last).saturating_sub(u16::from(first)) + 1).unwrap_or(u8::MAX);
        let mapping = conn.get_keyboard_mapping(first, count).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok(Self { first, per: mapping.keysyms_per_keycode.into(), keysyms: mapping.keysyms })
    }

    /// The keysyms of one keycode; empty for one the mapping does not have.
    fn row(&self, code: u8) -> &[u32] {
        let Some(at) = code.checked_sub(self.first) else { return &[] };
        let start = usize::from(at) * self.per;
        self.keysyms.get(start..start + self.per).unwrap_or_default()
    }

    /// The keycodes whose row holds `sym`.
    fn keycodes(&self, sym: u32) -> Vec<u8> {
        (self.first..=u8::MAX).filter(|code| self.row(*code).contains(&sym)).collect()
    }
}

/// Connect, select the raw events (and grab a mouse trigger), then run the loop on a thread of its
/// own. The error says why the watch could not start.
pub fn start(key: SoloKey, combos: &[SoloCombo], tx: Sender<SoloEdge>, synthetic: bool) -> Result<Backend, String> {
    let combos: Vec<SoloCombo> = combos.iter().copied().filter(|combo| combo.solo_key() != Some(key)).collect();
    let tracker = SoloTracker::with_combos(key, &combos).resumed(is_down(&HeldKey::Solo(key)).unwrap_or(false));
    spawn(Listener::Trigger { key, combos, tracker, tx }, synthetic)
}

/// The same watch for the settings page's recorder (docs/dictation.md §39.9): every set of keys the
/// settings can hold goes to `tx`.
pub fn record(combos: &[SoloCombo], tx: Sender<CapturedKeys>, synthetic: bool) -> Result<Backend, String> {
    spawn(Listener::Recorder { combos: combos.to_vec(), recorder: KeyRecorder::new(combos), tx }, synthetic)
}

fn spawn(listener: Listener, synthetic: bool) -> Result<Backend, String> {
    let watch = Watch::open(&listener, synthetic)?;
    let shared = Arc::new(Shared::default());
    shared.state().live = Some((watch.conn.clone(), watch.wake));
    let thread_shared = shared.clone();
    let thread = std::thread::Builder::new()
        .name("voltip-solo-key-x11".into())
        .spawn(move || run(watch, listener, synthetic, &thread_shared))
        .map_err(|e| e.to_string())?;
    Ok(Backend { shared, thread: Some(thread) })
}

/// Watch until stopped; connect again whenever the connection breaks.
fn run(mut watch: Watch, mut listener: Listener, synthetic: bool, shared: &Shared) {
    let key = listener.name();
    loop {
        match watch.run(&mut listener, shared) {
            Ok(()) => return,
            Err(e) if shared.stopping() => {
                tracing::debug!(key = %key, error = %e, "lone-key watch ended while stopping");
                return;
            }
            Err(e) => tracing::warn!(key = %key, error = %e, "the lone-key watch lost its X connection; connecting again"),
        }
        shared.state().live = None;
        if !listener.health(SoloEdge::Lost(SoloLoss::Display)) {
            return;
        }
        let mut attempt = 0;
        watch = loop {
            if shared.wait(retry_after(attempt)) {
                return;
            }
            attempt = attempt.saturating_add(1);
            match Watch::open(&listener, synthetic) {
                Ok(next) => {
                    listener.put_back();
                    let mut state = shared.state();
                    if state.stop {
                        return;
                    }
                    state.live = Some((next.conn.clone(), next.wake));
                    break next;
                }
                Err(e) => tracing::debug!(key = %key, attempt, error = %e, "the X server is still out of reach"),
            }
        };
        tracing::warn!(key = %key, attempts = attempt, "lone-key watch connected again");
        if !listener.health(SoloEdge::Recovered) {
            return;
        }
    }
}

struct Watch {
    conn: Arc<RustConnection>,
    wake: Window,
    /// XTEST slave devices: synthetic input, never counted (unless `synthetic`).
    xtest: HashSet<u16>,
    synthetic: bool,
    /// Only the recorder reads it.
    layout: Layout,
}

impl Watch {
    fn open(listener: &Listener, synthetic: bool) -> Result<Self, String> {
        let (conn, screen) = x11rb::connect(None).map_err(|e| format!("连不上 X 服务器（{e}）"))?;
        let root = conn.setup().roots.get(screen).ok_or("X 服务器没有这个屏幕")?.root;
        let version = conn.xinput_xi_query_version(2, 2).map_err(|e| e.to_string())?.reply().map_err(|_| "X 服务器没有 XInput 2".to_owned())?;
        if version.major_version < 2 {
            return Err(format!("X 服务器的 XInput 是 {}.{}，需要 2.x", version.major_version, version.minor_version));
        }
        let devices = conn.xinput_xi_query_device(xinput::Device::ALL).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        let xtest = devices.infos.iter().filter(|d| d.name.windows(5).any(|w| w == b"XTEST")).map(|d| d.deviceid).collect();
        let mask = xinput::XIEventMask::RAW_KEY_PRESS
            | xinput::XIEventMask::RAW_KEY_RELEASE
            | xinput::XIEventMask::RAW_BUTTON_PRESS
            | xinput::XIEventMask::RAW_BUTTON_RELEASE;
        conn.xinput_xi_select_events(root, &[xinput::EventMask { deviceid: xinput::Device::ALL_MASTER.into(), mask: vec![mask] }])
            .map_err(|e| e.to_string())?
            .check()
            .map_err(|e| format!("XInput 2 拒绝了原始事件（{e:?}）"))?;
        for button in listener.grabs() {
            let grabbed = conn
                .grab_button(
                    false,
                    root,
                    EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE,
                    GrabMode::ASYNC,
                    GrabMode::ASYNC,
                    x11rb::NONE,
                    x11rb::NONE,
                    ButtonIndex::from(button),
                    ModMask::ANY,
                )
                .map_err(|e| e.to_string())?
                .check();
            match (grabbed, listener) {
                (Ok(()), _) => {}
                // The recorder still hears a button another program holds.
                (Err(e), Listener::Recorder { .. }) => tracing::debug!(button, error = ?e, "the recorder shares a mouse button"),
                (Err(_), Listener::Trigger { .. }) => return Err("另一个程序已经占用了这个鼠标键".to_owned()),
            }
        }
        // Never mapped: only the target of the client message that stops the loop.
        let wake = conn.generate_id().map_err(|e| e.to_string())?;
        conn.create_window(0, wake, root, 0, 0, 1, 1, 0, WindowClass::INPUT_ONLY, x11rb::COPY_FROM_PARENT, &CreateWindowAux::new())
            .map_err(|e| e.to_string())?
            .check()
            .map_err(|e| format!("{e:?}"))?;
        let layout = match listener {
            Listener::Recorder { .. } => Layout::read(&conn)?,
            Listener::Trigger { .. } => Layout::default(),
        };
        conn.flush().map_err(|e| e.to_string())?;
        tracing::info!(key = %listener.name(), xinput = %format!("{}.{}", version.major_version, version.minor_version), xtest_devices = ?xtest, "lone-key watch on X11");
        Ok(Self { conn: Arc::new(conn), wake, xtest, synthetic, layout })
    }

    /// Feed `listener` until asked to stop (`Ok`) or the connection breaks (`Err`).
    fn run(&mut self, listener: &mut Listener, shared: &Shared) -> Result<(), String> {
        loop {
            let event = self.conn.wait_for_event().map_err(|e| e.to_string())?;
            if shared.stopping() {
                return Ok(());
            }
            if let Some(input) = self.input(&event)
                && !listener.input(input, &self.layout)
            {
                return Ok(());
            }
        }
    }

    /// The key or button of one event, or nothing for events that do not matter.
    fn input(&self, event: &Event) -> Option<RawInput> {
        let counted = |source: u16| self.synthetic || !self.xtest.contains(&source);
        let code = |detail: u32| u8::try_from(detail).ok();
        match event {
            Event::XinputRawKeyPress(e) if counted(e.sourceid) => Some(RawInput::Key(code(e.detail)?, true)),
            Event::XinputRawKeyRelease(e) if counted(e.sourceid) => Some(RawInput::Key(code(e.detail)?, false)),
            Event::XinputRawButtonPress(e) if counted(e.sourceid) => Some(RawInput::Button(code(e.detail)?, true)),
            Event::XinputRawButtonRelease(e) if counted(e.sourceid) => Some(RawInput::Button(code(e.detail)?, false)),
            // The grab's own events (the state machines drop the duplicates of the raw ones).
            Event::ButtonPress(e) => Some(RawInput::Button(e.detail, true)),
            Event::ButtonRelease(e) => Some(RawInput::Button(e.detail, false)),
            Event::Error(e) => {
                tracing::debug!(error = ?e, "X error on the lone-key connection");
                None
            }
            _ => None,
        }
    }
}

/// The connection the key-state queries use: opened on first use and dropped after an error (the
/// next query connects again). Never the watch's, which waits for events on its own thread and
/// comes and goes with the server.
static QUERIES: Mutex<Option<Queries>> = Mutex::new(None);

struct Queries {
    conn: RustConnection,
    root: Window,
}

impl Queries {
    fn open() -> Result<Self, String> {
        let (conn, screen) = x11rb::connect(None).map_err(|e| e.to_string())?;
        let root = conn.setup().roots.get(screen).ok_or("no such screen")?.root;
        // XI 2 requests need the version announced first.
        conn.xinput_xi_query_version(2, 2).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok(Self { conn, root })
    }

    fn read(&self, key: X11Key) -> Result<bool, String> {
        match key {
            X11Key::Keycode(code) => Ok(keymap_has(&self.keymap()?, code)),
            X11Key::Keysym(sym) => {
                // Read at every query: the user may switch layouts while a take runs.
                let codes = Layout::read(&self.conn)?.keycodes(sym);
                let keymap = self.keymap()?;
                Ok(codes.into_iter().any(|code| keymap_has(&keymap, code)))
            }
            X11Key::Button(button) => {
                let pointer = self.conn.xinput_xi_get_client_pointer(x11rb::NONE).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?.deviceid;
                let reply = self.conn.xinput_xi_query_pointer(self.root, pointer).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
                Ok(buttons_have(&reply.buttons, button))
            }
        }
    }

    fn keymap(&self) -> Result<[u8; 32], String> {
        Ok(self.conn.query_keymap().map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?.keys)
    }
}

/// Whether `key` is physically down (docs/dictation.md §29): `QueryKeymap` for a key (a chord's by
/// the keycodes its keysym has on the current layout), the master pointer's XI 2 button state for
/// a button (the core `QueryPointer` has no buttons 8 and 9). `None` without an X server. Under
/// XWayland the server only knows the keys pressed over X11 windows, so the shell reads this on a
/// plain X11 session alone.
pub fn is_down(key: &HeldKey) -> Option<bool> {
    let target = held_key::x11_key(key)?;
    let mut queries = QUERIES.lock().unwrap_or_else(PoisonError::into_inner);
    if queries.is_none() {
        *queries = Queries::open().map_err(|e| tracing::debug!(error = %e, "no X connection for key-state queries")).ok();
    }
    match queries.as_ref()?.read(target) {
        Ok(down) => Some(down),
        Err(e) => {
            tracing::debug!(error = %e, "key-state query failed; connecting again next time");
            *queries = None;
            None
        }
    }
}

/// Whether `code` is down in a `QueryKeymap` bit vector.
fn keymap_has(keymap: &[u8; 32], code: u8) -> bool {
    keymap[usize::from(code / 8)] & (1 << (code % 8)) != 0
}

/// Whether `button` is down in an XI 2 button mask.
fn buttons_have(mask: &[u32], button: u8) -> bool {
    mask.get(usize::from(button / 32)).is_some_and(|word| word & (1 << (button % 32)) != 0)
}

/// Whether Ctrl+Alt with a letter types a character (docs/dictation.md §39.5): AltGr is a modifier of
/// its own to an X server, not those two.
pub fn ctrl_alt_types() -> bool {
    false
}

/// Whether the keyboard layout types characters with the right Alt key (docs/dictation.md §13.1):
/// that key is `ISO_Level3_Shift` in the server's mapping. `false` without an X server.
pub fn altgr() -> bool {
    let read = || -> Result<bool, String> {
        let code = x11_keycode(SoloKey::RightAlt).ok_or("no right Alt")?;
        let (conn, _) = x11rb::connect(None).map_err(|e| e.to_string())?;
        Ok(x11_layout_has_altgr(Layout::read(&conn)?.row(code)))
    };
    read().unwrap_or_else(|e| {
        tracing::debug!(error = %e, "the keyboard layout could not be read");
        false
    })
}

/// Real X server tests (`#[ignore]`d: they need `DISPLAY` and xdotool). Run them under Xvfb:
/// `xvfb-run -a cargo test -p voltip-hooks --lib -- --ignored --test-threads=1`.
#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use super::*;

    #[test]
    fn key_and_button_state_is_read_from_the_bits_the_server_sends() {
        let mut keymap = [0u8; 32];
        keymap[13] = 0b0000_0010; // keycode 105, Right Control under evdev
        assert!(keymap_has(&keymap, 105));
        assert!(!keymap_has(&keymap, 104));
        assert!(!keymap_has(&keymap, 255));
        // Button 8 (back) is bit 8 of the first word; button 33 would be in the second.
        assert!(buttons_have(&[1 << 8], 8));
        assert!(!buttons_have(&[1 << 8], 9));
        assert!(!buttons_have(&[1 << 8], 33), "a word the reply does not have is up");
        assert!(buttons_have(&[0, 1 << 1], 33));
        // `a A a A` on keycode 38, `space` on 65 (first keycode 8, 4 keysyms a row).
        let mut keysyms = vec![0u32; 4 * 60];
        keysyms[(38 - 8) * 4..(38 - 8) * 4 + 4].copy_from_slice(&[0x61, 0x41, 0x61, 0x41]);
        keysyms[(65 - 8) * 4] = 0x20;
        let layout = Layout { first: 8, per: 4, keysyms };
        assert_eq!(layout.keycodes(0x41), [38]);
        assert_eq!(layout.keycodes(0x20), [65]);
        assert_eq!(layout.keycodes(0xFFBE), Vec::<u8>::new());
        assert_eq!(layout.row(38), [0x61, 0x41, 0x61, 0x41]);
        assert!(layout.row(7).is_empty() && layout.row(255).is_empty(), "outside the mapping");
        assert_eq!(Layout::default().keycodes(0x41), Vec::<u8>::new());
    }

    #[test]
    fn raw_input_is_sorted_against_the_trigger_and_its_second_keys() {
        let sort = |input| trigger_input(input, SoloKey::RightAlt, &[SoloCombo::Space]);
        assert_eq!(sort(RawInput::Key(108, true)), Some(SoloInput::TriggerDown));
        assert_eq!(sort(RawInput::Key(108, false)), Some(SoloInput::TriggerUp));
        assert_eq!(sort(RawInput::Key(65, true)), Some(SoloInput::ComboDown(SoloCombo::Space)));
        assert_eq!(sort(RawInput::Key(65, false)), Some(SoloInput::ComboUp(SoloCombo::Space)));
        assert_eq!(sort(RawInput::Key(62, true)), Some(SoloInput::OtherDown), "no second key of this trigger");
        assert_eq!(sort(RawInput::Key(62, false)), None);
        assert_eq!(sort(RawInput::Button(1, true)), Some(SoloInput::OtherDown), "Alt + click");
        assert_eq!(sort(RawInput::Button(1, false)), None);
        assert_eq!(sort(RawInput::Button(5, true)), None, "the wheel");
        let back = |input| trigger_input(input, SoloKey::MouseBack, &[]);
        assert_eq!(back(RawInput::Button(8, true)), Some(SoloInput::TriggerDown));
        assert_eq!(back(RawInput::Button(8, false)), Some(SoloInput::TriggerUp));
        assert_eq!(back(RawInput::Button(9, true)), Some(SoloInput::OtherDown));
    }

    fn xdotool(args: &[&str]) {
        let status = std::process::Command::new("xdotool").args(args).status().expect("xdotool on PATH");
        assert!(status.success(), "xdotool {args:?}");
    }

    fn next(rx: &mpsc::Receiver<SoloEdge>) -> Option<SoloEdge> {
        rx.recv_timeout(Duration::from_secs(3)).ok()
    }

    /// Wait (at most 5 s) for `probe` to hold.
    fn wait_until(what: &str, mut probe: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !probe() {
            assert!(Instant::now() < deadline, "{what} within 5 s");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    impl Backend {
        /// The live connection's wake window: a resource that names the watch's client.
        fn wake_window(&self) -> Option<Window> {
            self.shared.state().live.as_ref().map(|(_, wake)| *wake)
        }
    }

    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_x_server_reports_a_lone_modifier_its_chord_and_a_grabbed_button() {
        // Xvfb resets when its last client leaves; this one stays for the whole test.
        let _keep = x11rb::connect(None).expect("DISPLAY");
        // Synthetic input only here: xdotool goes through XTEST, which the shell ignores.
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("watch");
        xdotool(&["keydown", "Control_R"]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        xdotool(&["keyup", "Control_R"]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        xdotool(&["keydown", "Control_R", "key", "c", "keyup", "Control_R"]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        assert_eq!(next(&rx), Some(SoloEdge::Chorded));
        assert_eq!(rx.recv_timeout(Duration::from_millis(300)).ok(), None, "the chord's release is not reported");
        backend.stop();

        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("watch");
        xdotool(&["mousedown", "8"]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        xdotool(&["key", "a"]);
        xdotool(&["mouseup", "8"]);
        assert_eq!(next(&rx), Some(SoloEdge::Release), "a key during a mouse trigger is no chord");
        backend.stop();

        // Without `synthetic` the same XTEST input is not a trigger at all.
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, false).expect("watch");
        xdotool(&["keydown", "Control_R", "keyup", "Control_R"]);
        assert_eq!(rx.recv_timeout(Duration::from_millis(500)).ok(), None, "XTEST is not input");
        backend.stop();
    }

    /// docs/dictation.md §13.1: the watch reports a second key and the trigger's release after it,
    /// whichever goes up first. It cannot keep the space: that is why the shell offers no second
    /// key on X11.
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_a_second_key_joins_the_held_trigger() {
        let _keep = x11rb::connect(None).expect("DISPLAY");
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightAlt, &[SoloCombo::Space, SoloCombo::RightShift], tx, true).expect("watch");
        // By keycode: for `Alt_R` and `Shift_R` xdotool presses the left key first.
        xdotool(&["keydown", "108", "keydown", "65", "keyup", "65", "keyup", "108"]);
        assert_eq!((next(&rx), next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space)), Some(SoloEdge::Release)));
        xdotool(&["keydown", "108", "keydown", "62", "keyup", "108", "keyup", "62"]);
        assert_eq!((next(&rx), next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::RightShift)), Some(SoloEdge::Release)));
        assert_eq!(rx.recv_timeout(Duration::from_millis(300)).ok(), None);
        backend.stop();
    }

    /// docs/dictation.md §39.9: the recorder's keys are still down when the lone key's watch comes
    /// back: with the trigger down, a click is no chord and its release ends nothing.
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_a_trigger_held_when_the_watch_starts_starts_no_take() {
        let _keep = x11rb::connect(None).expect("DISPLAY");
        let held = HeldKey::Solo(SoloKey::RightCtrl);
        let down = Down::press("Control_R");
        wait_until("the key reads as down", || is_down(&held) == Some(true));
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("watch");
        xdotool(&["key", "38"]);
        drop(down);
        assert_eq!(rx.recv_timeout(Duration::from_millis(300)).ok(), None);
        xdotool(&["keydown", "Control_R", "keyup", "Control_R"]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.stop();
    }

    /// docs/dictation.md §39.9: the recorder tells a lone key from a chord, and names the chord's
    /// key by the layout.
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_x_server_records_a_lone_key_a_mouse_button_and_a_chord() {
        let _keep = x11rb::connect(None).expect("DISPLAY");
        let (tx, rx) = mpsc::channel();
        let backend = record(&[], tx, true).expect("watch");
        let next = || rx.recv_timeout(Duration::from_secs(3)).ok();
        xdotool(&["key", "108"]);
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::RightAlt }));
        xdotool(&["keydown", "37", "keydown", "64", "key", "29", "keyup", "64", "keyup", "37"]);
        assert_eq!(next(), Some(CapturedKeys::Chord { hotkey: "Ctrl+Alt+Y".to_owned() }));
        xdotool(&["key", "38"]);
        xdotool(&["click", "8"]);
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::MouseBack }), "a bare letter before it is ignored");
        backend.stop();
    }

    /// docs/dictation.md §13.1: the right Alt key of a German layout is `ISO_Level3_Shift`, of the
    /// US one `Alt_R`. The layout found at the start is put back.
    #[test]
    #[ignore = "needs an X server (DISPLAY)"]
    fn real_the_right_alt_key_says_whether_the_layout_has_altgr() {
        let (keep, _) = x11rb::connect(None).expect("DISPLAY");
        let code = x11_keycode(SoloKey::RightAlt).expect("right Alt");
        let before = Layout::read(&keep).expect("the mapping").row(code).to_vec();
        let set = |keysyms: &[u32]| {
            let per = u8::try_from(keysyms.len()).expect("a few");
            keep.change_keyboard_mapping(1, code, per, keysyms).expect("ChangeKeyboardMapping").check().expect("ChangeKeyboardMapping");
        };
        set(&[voltip_platform::solo_key::X11_ISO_LEVEL3_SHIFT, 0]);
        let german = altgr();
        set(&[0xFFEA, 0xFFE8]);
        let us = altgr();
        set(&before);
        assert!(german, "ISO_Level3_Shift");
        assert!(!us, "Alt_R");
    }

    /// docs/dictation.md §29: the X connection breaks (here another client kills it, as a
    /// restarting server would close it); the watch says so, connects again and reports edges.
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn regression_a_lost_x_connection_comes_back() {
        let (keep, _) = x11rb::connect(None).expect("DISPLAY");
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("watch");
        let wake = backend.wake_window().expect("connected");
        keep.kill_client(wake).expect("KillClient").check().expect("KillClient");
        assert_eq!(next(&rx), Some(SoloEdge::Lost(SoloLoss::Display)));
        assert_eq!(next(&rx), Some(SoloEdge::Recovered), "connected again after a second");
        xdotool(&["keydown", "Control_R"]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        xdotool(&["keyup", "Control_R"]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();
    }

    /// A key xdotool holds down until dropped, so a failed assertion leaves nothing held.
    struct Down(&'static str);

    impl Down {
        fn press(keysym: &'static str) -> Self {
            xdotool(&["keydown", keysym]);
            Self(keysym)
        }
    }

    impl Drop for Down {
        fn drop(&mut self) {
            let _ = std::process::Command::new("xdotool").args(["keyup", self.0]).status();
        }
    }

    /// docs/dictation.md §29.4: every right-hand modifier, held as the lone key while its watch
    /// runs, reads as down, and as up once released. 0.3.0 read only Right Control here, and on
    /// macOS 27 a held Right Option read as up, which stopped every take after half a second
    /// (2026-11-10).
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_lone_modifiers_read_as_held() {
        let _keep = x11rb::connect(None).expect("DISPLAY");
        for (key, keysym) in
            [(SoloKey::RightCtrl, "Control_R"), (SoloKey::RightAlt, "Alt_R"), (SoloKey::RightShift, "Shift_R"), (SoloKey::RightMeta, "Super_R")]
        {
            let (tx, rx) = mpsc::channel();
            let backend = start(key, &[], tx, true).expect("watch");
            let held = HeldKey::Solo(key);
            let down = Down::press(keysym);
            assert_eq!(next(&rx), Some(SoloEdge::Press), "{key}");
            wait_until(&format!("{key} reads as down"), || is_down(&held) == Some(true));
            drop(down);
            assert_eq!(next(&rx), Some(SoloEdge::Release), "{key}");
            wait_until(&format!("{key} reads as up"), || is_down(&held) == Some(false));
            backend.stop();
        }
    }

    /// docs/dictation.md §29: the physical state a hold-to-talk take is checked against: a solo
    /// modifier by keycode, a chord key by keysym, and the grabbed back button through XI 2.
    #[test]
    #[ignore = "needs an X server (DISPLAY) and xdotool"]
    fn real_held_keys_read_through_the_server() {
        let _keep = x11rb::connect(None).expect("DISPLAY");
        let ctrl = HeldKey::Solo(SoloKey::RightCtrl);
        xdotool(&["keydown", "Control_R"]);
        wait_until("Right Control reads as down", || is_down(&ctrl) == Some(true));
        xdotool(&["keyup", "Control_R"]);
        wait_until("Right Control reads as up", || is_down(&ctrl) == Some(false));
        let space = HeldKey::Chord("Space".to_owned());
        xdotool(&["keydown", "space"]);
        wait_until("Space reads as down", || is_down(&space) == Some(true));
        xdotool(&["keyup", "space"]);
        wait_until("Space reads as up", || is_down(&space) == Some(false));
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("watch");
        let back = HeldKey::Solo(SoloKey::MouseBack);
        xdotool(&["mousedown", "8"]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        wait_until("the grabbed back button reads as down", || is_down(&back) == Some(true));
        xdotool(&["mouseup", "8"]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        wait_until("the back button reads as up", || is_down(&back) == Some(false));
        backend.stop();
    }
}

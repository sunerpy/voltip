//! macOS backend of the lone-key trigger (docs/dictation.md §13.1): an active `CGEventTap` on the
//! session, on a thread that runs its own run loop.
//!
//! An active tap (it can drop events) needs the Accessibility permission, which the paste already
//! needs; a listen-only tap would need Input Monitoring on top. Without the permission no tap is
//! created, since macOS would answer the attempt with a dialog of its own. The tap drops the mouse trigger
//! (the back button no longer navigates) and a second key that joined the held trigger, when it
//! types something: `keyDown`, its repeats and `keyUp` alike. Every other key is passed on. A
//! modifier's state comes from the event's device-dependent flag (`NX_DEVICER*KEYMASK`,
//! `kCGEventFlagMaskSecondaryFn`), not from counting events. What Voltip posts itself carries
//! [`OWN_INPUT`] in its `EVENT_SOURCE_USER_DATA` and is ignored. [`record`] runs the same tap for the
//! settings page's recorder (docs/dictation.md §39.9).
//!
//! Keeping the tap (docs/dictation.md §29): the system disables a tap whose callback was slow, and
//! a tap can end up disabled without its callback hearing of it. The thread checks every
//! [`WATCH_EVERY`], and at once when [`Backend::refresh`] asks (the shell does after waking and
//! when the session becomes active again); a disabled tap is installed again and reported as
//! [`SoloEdge::Recovered`]. When that fails (the Accessibility permission was withdrawn),
//! [`SoloEdge::Lost`] says so once and the next attempt follows after [`retry_after`]: 1, 2, 4 …
//! 60 s, until one works.
//!
//! `core-graphics` wraps neither `CGEventTapIsEnabled` nor the key-state queries, and its scoped
//! tap constructor hides the tap from the run loop that checks it: those calls are made here,
//! the one module besides the Windows hooks where this crate allows unsafe code.

#![allow(unsafe_code)]

use std::cell::{Cell, RefCell};
use std::sync::mpsc::{self, Sender, SyncSender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use core_foundation::base::TCFType as _;
use core_foundation::mach_port::CFMachPortRef;
use core_foundation::runloop::{CFRunLoop, CFRunLoopRunResult, kCFRunLoopCommonModes, kCFRunLoopDefaultMode};
use core_graphics::event::{CGEvent, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType, CallbackResult, EventField};
use voltip_platform::held_key::{self, HeldKey, MacosKey};
use voltip_platform::key_recorder::{CapturedKeys, KeyRecorder, RecordKey, macos_modifier_flag};
use voltip_platform::solo_key::{OWN_INPUT, SoloCombo, SoloKey, macos_combo};
use voltip_platform::solo_key::{SoloEdge, SoloInput, SoloLoss, SoloTracker, macos_button, macos_modifier};

use crate::watch::{retry_after, tap_if_trusted};

/// `EVENT_SOURCE_USER_DATA` of Voltip's own paste and copy chords.
const OWN_MARKER: i64 = OWN_INPUT as i64;

/// How often the thread checks that its tap is still enabled.
const WATCH_EVERY: Duration = Duration::from_secs(2);

/// What the user has to allow when the tap cannot be installed.
const ACCESSIBILITY: &str = "需要在「系统设置 › 隐私与安全性 › 辅助功能」里允许 Voltip";

/// `kCGEventSourceStateHIDSystemState`: the hardware's key and button state, before any tap.
const HID_SYSTEM_STATE: i32 = 1;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
    #[cfg(test)]
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    safe fn CGEventSourceFlagsState(state: i32) -> u64;
    safe fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    safe fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    /// Whether the process has the Accessibility permission; asking never opens a dialog.
    safe fn AXIsProcessTrusted() -> u8;
}

/// What [`Backend`] asks of the tap's thread.
#[derive(Default)]
struct Asks {
    stop: bool,
    refresh: bool,
    /// Disable the tap the way the system does (the tests).
    #[cfg(test)]
    disable: bool,
}

#[derive(Default)]
struct Control {
    asks: Mutex<Asks>,
    /// Cuts the wait between two attempts short.
    wake: Condvar,
}

impl Control {
    fn asks(&self) -> MutexGuard<'_, Asks> {
        self.asks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn ask(&self, set: impl FnOnce(&mut Asks)) {
        set(&mut self.asks());
        self.wake.notify_all();
    }

    /// Wait `wait`, or until asked to stop or to check; whether to stop.
    fn wait(&self, wait: Duration) -> bool {
        let asks = self.asks();
        let (mut asks, _) = self.wake.wait_timeout_while(asks, wait, |asks| !asks.stop && !asks.refresh).unwrap_or_else(PoisonError::into_inner);
        asks.refresh = false;
        asks.stop
    }
}

/// The tap's thread and its run loop.
pub struct Backend {
    run_loop: CFRunLoop,
    control: Arc<Control>,
    thread: Option<JoinHandle<()>>,
}

impl Backend {
    /// Stop the run loop, which removes the tap.
    pub fn stop(self) {
        drop(self);
    }

    /// Check the tap now: a disabled one is installed again, and a pending attempt to bring one
    /// back is made at once. The shell asks after waking and when the session becomes active.
    pub fn refresh(&self) {
        self.control.ask(|asks| asks.refresh = true);
        self.run_loop.stop();
    }
}

/// Nobody hears the tap any more: it goes, whoever forgot to [`Backend::stop`] it.
impl Drop for Backend {
    fn drop(&mut self) {
        self.control.ask(|asks| asks.stop = true);
        self.run_loop.stop();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// What the input is for.
enum Listener {
    /// The lone-key trigger.
    Trigger { key: SoloKey, combos: Vec<SoloCombo>, tracker: SoloTracker, tx: Sender<SoloEdge> },
    /// The settings page's recorder.
    Recorder { combos: Vec<SoloCombo>, recorder: KeyRecorder, tx: Sender<CapturedKeys> },
}

impl Listener {
    /// The log's name for it.
    fn name(&self) -> &'static str {
        match self {
            Self::Trigger { key, .. } => key.as_str(),
            Self::Recorder { .. } => "recorder",
        }
    }

    /// The tap was put back: nothing pressed before it counts any more.
    fn put_back(&mut self) {
        match self {
            Self::Trigger { key, tracker, tx, .. } => {
                // Held across the gap: its release is not a press of its own.
                let held = is_down(&HeldKey::Solo(*key)).unwrap_or(false);
                *tracker = tracker.resumed(held);
                tracing::warn!(key = %key, held, "lone-key event tap put back");
                let _ = tx.send(SoloEdge::Recovered);
            }
            Self::Recorder { combos, recorder, .. } => *recorder = KeyRecorder::new(combos),
        }
    }

    /// The tap could not be put back.
    fn lost(&self) {
        if let Self::Trigger { tx, .. } = self {
            let _ = tx.send(SoloEdge::Lost(SoloLoss::Accessibility));
        }
    }

    /// Take one event in; whether the tap drops it.
    fn event(&mut self, kind: CGEventType, event: &CGEvent) -> bool {
        match self {
            Self::Trigger { key, combos, tracker, tx } => {
                let (input, trigger_button) = classify(kind, event, *key, combos);
                let fold = input.map(|input| tracker.fold(input)).unwrap_or_default();
                if let Some(edge) = fold.edge {
                    let _ = tx.send(edge);
                }
                trigger_button || fold.swallow
            }
            Self::Recorder { recorder, tx, .. } => {
                let Some((key, down)) = recorded(kind, event) else { return false };
                let recorded = if down { recorder.down(key) } else { recorder.up(&key) };
                if let Some(captured) = recorded.captured {
                    let _ = tx.send(captured);
                }
                recorded.swallow
            }
        }
    }
}

/// Install the tap for `key`, which `combos` may join, on a new thread; the error says what the
/// user has to allow.
pub fn start(key: SoloKey, combos: &[SoloCombo], tx: Sender<SoloEdge>, synthetic: bool) -> Result<Backend, String> {
    let combos: Vec<SoloCombo> = combos.iter().copied().filter(|combo| combo.solo_key() != Some(key)).collect();
    let tracker = SoloTracker::with_combos(key, &combos).resumed(is_down(&HeldKey::Solo(key)).unwrap_or(false));
    spawn(Listener::Trigger { key, combos, tracker, tx }, synthetic)
}

/// Install the tap for the settings page's recorder (docs/dictation.md §39.9): every set of keys
/// the settings can hold goes to `tx`.
pub fn record(combos: &[SoloCombo], tx: Sender<CapturedKeys>, synthetic: bool) -> Result<Backend, String> {
    spawn(Listener::Recorder { combos: combos.to_vec(), recorder: KeyRecorder::new(combos), tx }, synthetic)
}

fn spawn(listener: Listener, synthetic: bool) -> Result<Backend, String> {
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<CFRunLoop, String>>(1);
    let control = Arc::new(Control::default());
    let shared = control.clone();
    let thread =
        std::thread::Builder::new().name("voltip-solo-key-mac".into()).spawn(move || run(listener, synthetic, &shared, ready_tx)).map_err(|e| e.to_string())?;
    match ready_rx.recv_timeout(super::START_TIMEOUT) {
        Ok(Ok(run_loop)) => Ok(Backend { run_loop, control, thread: Some(thread) }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => Err("安装事件监听超时".to_owned()),
    }
}

/// How one tap's run ended.
enum Ended {
    Stopped,
    /// The tap is disabled or gone: install another.
    Disabled,
}

fn run(listener: Listener, synthetic: bool, control: &Control, ready: SyncSender<Result<CFRunLoop, String>>) {
    let mut ready = Some(ready);
    let key = listener.name();
    let listener = RefCell::new(listener);
    // Attempts since the tap last worked, and whether the user has been told it is gone.
    let mut attempt = 0;
    let mut lost = false;
    loop {
        let installed = || {
            if let Some(ready) = ready.take() {
                let _ = ready.send(Ok(CFRunLoop::get_current()));
                tracing::info!(key = %key, "lone-key event tap installed");
            } else {
                listener.borrow_mut().put_back();
            }
        };
        match run_tap(synthetic, &listener, control, installed) {
            Ok(Ended::Stopped) => return,
            Ok(Ended::Disabled) => {
                attempt = 0;
                lost = false;
                tracing::warn!(key = %key, "the lone-key event tap was disabled; installing it again");
            }
            Err(()) => {
                if let Some(ready) = ready.take() {
                    let _ = ready.send(Err(ACCESSIBILITY.to_owned()));
                    return;
                }
                if !lost {
                    lost = true;
                    tracing::warn!(key = %key, "the lone-key event tap could not be installed again; retrying");
                    listener.borrow().lost();
                }
                let wait = retry_after(attempt);
                attempt = attempt.saturating_add(1);
                if control.wait(wait) {
                    return;
                }
            }
        }
    }
}

/// Install a tap, call `installed`, and run the run loop until asked to stop or until the tap is
/// disabled; `Err` without the Accessibility permission, or when the system refused the tap.
fn run_tap(synthetic: bool, listener: &RefCell<Listener>, control: &Control, installed: impl FnOnce()) -> Result<Ended, ()> {
    let disabled = Cell::new(false);
    let events = vec![
        CGEventType::FlagsChanged,
        CGEventType::KeyDown,
        CGEventType::KeyUp,
        CGEventType::OtherMouseDown,
        CGEventType::OtherMouseUp,
        CGEventType::OtherMouseDragged,
        CGEventType::LeftMouseDown,
        CGEventType::RightMouseDown,
    ];
    let create = || {
        // SAFETY: `tap` is dropped before this function returns, so before everything its callback
        // borrows, and it is only added to this thread's run loop: the callback runs on this thread,
        // while `tap` lives.
        unsafe {
            CGEventTap::new_unchecked(
                CGEventTapLocation::Session,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::Default,
                events,
                |_proxy, kind, event| {
                    if matches!(kind, CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput) {
                        disabled.set(true);
                        CFRunLoop::get_current().stop();
                        return CallbackResult::Keep;
                    }
                    if !synthetic && event.get_integer_value_field(EventField::EVENT_SOURCE_USER_DATA) == OWN_MARKER {
                        return CallbackResult::Keep;
                    }
                    if listener.borrow_mut().event(kind, event) { CallbackResult::Drop } else { CallbackResult::Keep }
                },
            )
        }
    };
    let tap = tap_if_trusted(|| AXIsProcessTrusted() != 0, create)?;
    let source = tap.mach_port().create_runloop_source(0)?;
    let run_loop = CFRunLoop::get_current();
    // SAFETY: reading an immutable CoreFoundation constant.
    let common = unsafe { kCFRunLoopCommonModes };
    run_loop.add_source(&source, common);
    tap.enable();
    installed();
    let ended = loop {
        // SAFETY: as above.
        let result = CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, WATCH_EVERY, false);
        {
            let mut asks = control.asks();
            if asks.stop {
                break Ended::Stopped;
            }
            // A refresh asks for the check below, nothing more.
            asks.refresh = false;
            #[cfg(test)]
            if std::mem::take(&mut asks.disable) {
                // SAFETY: the tap's own port, valid while `tap` lives.
                unsafe { CGEventTapEnable(tap.mach_port().as_concrete_TypeRef(), false) };
                continue;
            }
        }
        // SAFETY: as above.
        let enabled = unsafe { CGEventTapIsEnabled(tap.mach_port().as_concrete_TypeRef()) };
        // A run loop whose last source went away returns at once: the tap's port is gone.
        if disabled.get() || !enabled || result == CFRunLoopRunResult::Finished {
            break Ended::Disabled;
        }
    };
    run_loop.remove_source(&source, common);
    drop(tap);
    Ok(ended)
}

/// The tracker's view of one event, and whether it is the mouse trigger's (which the tap drops).
fn classify(kind: CGEventType, event: &CGEvent, key: SoloKey, combos: &[SoloCombo]) -> (Option<SoloInput>, bool) {
    let button = macos_button(key);
    let is_trigger_button = || button.is_some() && Some(event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER)) == button;
    let keycode = || event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE);
    let combo = |code: i64| combos.iter().copied().find(|combo| i64::from(macos_combo(*combo).0) == code);
    let is_down = |flag: u64| event.get_flags().bits() & flag != 0;
    match kind {
        CGEventType::FlagsChanged => {
            let code = keycode();
            match (macos_modifier(key), combo(code)) {
                (Some((trigger, flag)), _) if code == i64::from(trigger) => {
                    (Some(if is_down(flag) { SoloInput::TriggerDown } else { SoloInput::TriggerUp }), false)
                }
                (_, Some(combo)) => {
                    let down = macos_combo(combo).1.is_some_and(is_down);
                    (Some(if down { SoloInput::ComboDown(combo) } else { SoloInput::ComboUp(combo) }), false)
                }
                // Another modifier going down is no chord by itself; the key that follows is.
                _ => (None, false),
            }
        }
        CGEventType::KeyDown => (Some(combo(keycode()).map_or(SoloInput::OtherDown, SoloInput::ComboDown)), false),
        CGEventType::KeyUp => (combo(keycode()).map(SoloInput::ComboUp), false),
        CGEventType::LeftMouseDown | CGEventType::RightMouseDown => (Some(SoloInput::OtherDown), false),
        CGEventType::OtherMouseDown if is_trigger_button() => (Some(SoloInput::TriggerDown), true),
        CGEventType::OtherMouseDown => (Some(SoloInput::OtherDown), false),
        CGEventType::OtherMouseUp if is_trigger_button() => (Some(SoloInput::TriggerUp), true),
        CGEventType::OtherMouseDragged if is_trigger_button() => (None, true),
        _ => (None, false),
    }
}

/// The recorder's view of one event: which key or button, and whether it went down.
fn recorded(kind: CGEventType, event: &CGEvent) -> Option<(RecordKey, bool)> {
    let code = || u16::try_from(event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE)).ok();
    let button = || RecordKey::macos_button(event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER));
    match kind {
        CGEventType::FlagsChanged => {
            let code = code()?;
            let flag = macos_modifier_flag(code)?;
            Some((RecordKey::macos(code), event.get_flags().bits() & flag != 0))
        }
        CGEventType::KeyDown => Some((RecordKey::macos(code()?), true)),
        CGEventType::KeyUp => Some((RecordKey::macos(code()?), false)),
        CGEventType::OtherMouseDown => Some((button()?, true)),
        CGEventType::OtherMouseUp => Some((button()?, false)),
        _ => None,
    }
}

/// A Mac's Option keys both type characters and are not told apart from AltGr by any layout: the
/// right one is offered as the lone key on every layout (docs/dictation.md §13.1).
pub fn altgr() -> bool {
    false
}

/// Whether `key` is physically down (docs/dictation.md §29): the HID system's state, which no
/// event tap changes (the tap that drops the mouse trigger included). A modifier by its
/// device-dependent flag in the flags state, as the tap reads its `flagsChanged` events: the
/// key state of a modifier's keycode stays up while it is held (2026-11-10).
pub fn is_down(key: &HeldKey) -> Option<bool> {
    Some(match held_key::macos_key(key)? {
        MacosKey::Key(code) => CGEventSourceKeyState(HID_SYSTEM_STATE, code),
        MacosKey::Flag(flag) => CGEventSourceFlagsState(HID_SYSTEM_STATE) & flag != 0,
        MacosKey::Button(button) => CGEventSourceButtonState(HID_SYSTEM_STATE, button),
    })
}

/// Real event-tap tests (`#[ignore]`d: they need a login session where the test binary has the
/// Accessibility permission). CI runs them in the `macos` job; by hand:
/// `cargo test -p voltip-hooks --lib -- --ignored --test-threads=1 --nocapture`.
#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use core_graphics::event::{CGEventFlags, CGMouseButton};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use core_graphics::geometry::CGPoint;

    use super::*;

    /// One tap at a time: two would see each other's events.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn source() -> CGEventSource {
        CGEventSource::new(CGEventSourceStateID::HIDSystemState).expect("event source")
    }

    /// A right-hand modifier going down or up the way the window server reports it: a
    /// `flagsChanged` event with the key code and, while it is down, the modifier's flag and its
    /// device-dependent one.
    fn modifier(key: SoloKey, down: bool) {
        let (code, device) = macos_modifier(key).expect("a keyboard modifier");
        let flag = match key {
            SoloKey::RightCtrl => CGEventFlags::CGEventFlagControl,
            SoloKey::RightAlt => CGEventFlags::CGEventFlagAlternate,
            SoloKey::RightShift => CGEventFlags::CGEventFlagShift,
            SoloKey::RightMeta => CGEventFlags::CGEventFlagCommand,
            other => panic!("{other} is not posted by these tests"),
        };
        let event = CGEvent::new_keyboard_event(source(), code, down).expect("event");
        event.set_type(CGEventType::FlagsChanged);
        event.set_flags(if down { flag | CGEventFlags::from_bits_retain(device) } else { CGEventFlags::CGEventFlagNull });
        event.post(CGEventTapLocation::HID);
    }

    fn right_ctrl(down: bool) {
        modifier(SoloKey::RightCtrl, down);
    }

    /// A modifier held down until dropped, so a failed assertion leaves nothing held on the
    /// runner.
    struct Down(SoloKey);

    impl Down {
        fn press(key: SoloKey) -> Self {
            modifier(key, true);
            Self(key)
        }
    }

    impl Drop for Down {
        fn drop(&mut self) {
            modifier(self.0, false);
        }
    }

    /// What the HID system says about `key` right now, for a failure message.
    fn hid_state(key: SoloKey) -> String {
        let (code, device) = macos_modifier(key).expect("a keyboard modifier");
        let flags = CGEventSourceFlagsState(HID_SYSTEM_STATE);
        format!(
            "CGEventSourceKeyState(0x{code:02X}) = {}, CGEventSourceFlagsState = 0x{flags:X} (device flag 0x{device:X} {})",
            CGEventSourceKeyState(HID_SYSTEM_STATE, code),
            if flags & device != 0 { "set" } else { "clear" }
        )
    }

    /// Wait (at most 5 s) for `key` to read as `down`; the failure says what the HID system said.
    fn wait_for_reading(key: SoloKey, down: bool) {
        let held = HeldKey::Solo(key);
        let deadline = Instant::now() + Duration::from_secs(5);
        while is_down(&held) != Some(down) {
            assert!(Instant::now() < deadline, "{key} did not read as {} within 5 s: {}", if down { "down" } else { "up" }, hid_state(key));
            std::thread::sleep(Duration::from_millis(10));
        }
        eprintln!("{key} reads as {}: {}", if down { "down" } else { "up" }, hid_state(key));
    }

    /// `kVK_F13`: a key nothing on the runner reacts to (Control + C would interrupt the process
    /// in a focused terminal).
    const F13: u16 = 0x69;

    fn f13(down: bool) {
        CGEvent::new_keyboard_event(source(), F13, down).expect("event").post(CGEventTapLocation::HID);
    }

    fn other_key() {
        f13(true);
        f13(false);
    }

    /// `kVK_Space`, down or up.
    fn space(down: bool) {
        CGEvent::new_keyboard_event(source(), 0x31, down).expect("event").post(CGEventTapLocation::HID);
    }

    /// An event tap behind the backend's, which hears what the backend passes on: the space's
    /// presses and releases, as an application in front would get them.
    struct Behind {
        heard: mpsc::Receiver<bool>,
        run_loop: CFRunLoop,
        thread: Option<JoinHandle<()>>,
    }

    impl Behind {
        /// Start it before the backend, whose tap goes in at the head and so in front of it.
        fn start() -> Self {
            let (tx, heard) = mpsc::channel();
            let (ready_tx, ready_rx) = mpsc::channel();
            let thread = std::thread::spawn(move || {
                // SAFETY: the tap is dropped before what its callback borrows, on this thread, whose
                // run loop is the only one it is added to.
                let tap = unsafe {
                    CGEventTap::new_unchecked(
                        CGEventTapLocation::Session,
                        CGEventTapPlacement::HeadInsertEventTap,
                        CGEventTapOptions::Default,
                        vec![CGEventType::KeyDown, CGEventType::KeyUp],
                        |_proxy, kind, event| {
                            if event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) == 0x31 {
                                let _ = tx.send(matches!(kind, CGEventType::KeyDown));
                                // It has been heard; the runner's desktop does not need it.
                                return CallbackResult::Drop;
                            }
                            CallbackResult::Keep
                        },
                    )
                }
                .expect("event tap (Accessibility)");
                let source = tap.mach_port().create_runloop_source(0).expect("run loop source");
                let run_loop = CFRunLoop::get_current();
                // SAFETY: reading an immutable CoreFoundation constant.
                run_loop.add_source(&source, unsafe { kCFRunLoopCommonModes });
                tap.enable();
                ready_tx.send(run_loop).expect("the test waits");
                CFRunLoop::run_current();
            });
            let run_loop = ready_rx.recv_timeout(Duration::from_secs(5)).expect("the second tap");
            Self { heard, run_loop, thread: Some(thread) }
        }

        fn next(&self) -> Option<bool> {
            self.heard.recv_timeout(Duration::from_secs(3)).ok()
        }

        fn quiet(&self) -> Option<bool> {
            self.heard.recv_timeout(Duration::from_millis(300)).ok()
        }
    }

    impl Drop for Behind {
        fn drop(&mut self) {
            self.run_loop.stop();
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// The back button (button number 3) down or up.
    fn back_button(down: bool) {
        let kind = if down { CGEventType::OtherMouseDown } else { CGEventType::OtherMouseUp };
        let event = CGEvent::new_mouse_event(source(), kind, CGPoint::new(10.0, 10.0), CGMouseButton::Center).expect("event");
        event.set_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER, 3);
        // A new event says which modifiers are down, and the system believes it: one that a test has
        // just let go of would be held again.
        event.set_flags(CGEventFlags::CGEventFlagNull);
        event.post(CGEventTapLocation::HID);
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
        /// Disable the tap the way the system does, without a word to the thread.
        fn disable_tap(&self) {
            self.control.ask(|asks| asks.disable = true);
            self.run_loop.stop();
        }
    }

    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn real_tap_reports_a_lone_modifier_its_chord_and_a_side_button() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("event tap (Accessibility)");
        right_ctrl(true);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        right_ctrl(false);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        // Right Control + another key: pressed, then chorded; its release is not reported.
        right_ctrl(true);
        other_key();
        right_ctrl(false);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        assert_eq!(next(&rx), Some(SoloEdge::Chorded));
        assert_eq!(rx.recv_timeout(Duration::from_millis(300)).ok(), None);
        backend.stop();

        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("event tap");
        back_button(true);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        back_button(false);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();
    }

    /// docs/dictation.md §13.1: the second key says what the take is for. The tap drops the space it
    /// is pressed with, not even its release reaches an application when the trigger goes up first;
    /// Shift is passed on.
    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn real_a_second_key_joins_the_held_trigger_and_its_space_reaches_no_application() {
        let _serial = serial();
        let behind = Behind::start();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[SoloCombo::Space, SoloCombo::RightShift], tx, true).expect("event tap (Accessibility)");
        let ctrl = Down::press(SoloKey::RightCtrl);
        space(true);
        space(true);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space))));
        // The trigger first, then the space.
        drop(ctrl);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        space(false);
        assert_eq!(behind.quiet(), None, "the space was passed on");
        // The next space is the user's own.
        space(true);
        space(false);
        assert_eq!((behind.next(), behind.next()), (Some(true), Some(false)));
        let ctrl = Down::press(SoloKey::RightCtrl);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        let shift = Down::press(SoloKey::RightShift);
        assert_eq!(next(&rx), Some(SoloEdge::Joined(SoloCombo::RightShift)));
        drop(shift);
        drop(ctrl);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();
    }

    /// docs/dictation.md §39.9: the recorder tells the three kinds of keys apart.
    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn real_tap_records_a_lone_key_a_second_key_and_a_chord() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = record(&SoloCombo::ALL, tx, true).expect("event tap (Accessibility)");
        let next = || rx.recv_timeout(Duration::from_secs(3)).ok();
        drop(Down::press(SoloKey::RightCtrl));
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::RightCtrl }));
        let ctrl = Down::press(SoloKey::RightCtrl);
        space(true);
        space(false);
        assert_eq!(next(), Some(CapturedKeys::SoloCombo { key: SoloKey::RightCtrl, combo: SoloCombo::Space }));
        drop(ctrl);
        let ctrl = Down::press(SoloKey::RightCtrl);
        other_key();
        assert_eq!(next(), Some(CapturedKeys::Chord { hotkey: "Ctrl+F13".to_owned() }));
        drop(ctrl);
        wait_for_reading(SoloKey::RightCtrl, false);
        back_button(true);
        back_button(false);
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::MouseBack }));
        backend.stop();
    }

    /// docs/dictation.md §29: a tap the system disables is installed again within a check
    /// interval, says so, and reports edges again; a refresh of a working tap changes nothing.
    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn regression_a_tap_the_system_disables_is_put_back() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("event tap (Accessibility)");
        right_ctrl(true);
        right_ctrl(false);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.disable_tap();
        eprintln!("tap disabled");
        assert_eq!(rx.recv_timeout(WATCH_EVERY * 2 + Duration::from_secs(1)).ok(), Some(SoloEdge::Recovered), "the tap was put back");
        right_ctrl(true);
        right_ctrl(false);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the trigger works again");
        backend.refresh();
        assert_eq!(rx.recv_timeout(Duration::from_millis(500)).ok(), None, "an enabled tap is left alone");
        backend.stop();
    }

    /// docs/dictation.md §29.4: every right-hand modifier, held as the lone key while its tap
    /// runs, reads as down, and as up once released. 0.3.0 read only F13 and the back button
    /// here, and read a modifier through its keycode's key state, which stays up while the key is
    /// held: on macOS 27 a held Right Option read as up, which stopped every take after half a
    /// second, and on CI's Mac this test failed the same way for Right Control (key state false,
    /// flags `0x20042000` with its device flag set; 2026-11-10). Fn is not posted: a lone Fn opens
    /// the emoji picker or switches the input source on the runner.
    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn real_lone_modifiers_read_as_held() {
        let _serial = serial();
        for key in [SoloKey::RightCtrl, SoloKey::RightAlt, SoloKey::RightShift, SoloKey::RightMeta] {
            let (tx, rx) = mpsc::channel();
            let backend = start(key, &[], tx, true).expect("event tap (Accessibility)");
            let down = Down::press(key);
            assert_eq!(next(&rx), Some(SoloEdge::Press), "{key}");
            wait_for_reading(key, true);
            drop(down);
            assert_eq!(next(&rx), Some(SoloEdge::Release), "{key}");
            wait_for_reading(key, false);
            backend.stop();
        }
    }

    /// docs/dictation.md §29: the physical state a hold-to-talk take is checked against, read
    /// from the HID system: a chord key, and the back button the running tap drops.
    #[test]
    #[ignore = "needs a macOS login session where this test binary has the Accessibility permission"]
    fn real_held_keys_read_through_the_hid_state() {
        let _serial = serial();
        let chord = HeldKey::Chord("F13".to_owned());
        f13(true);
        wait_until("F13 reads as down", || is_down(&chord) == Some(true));
        f13(false);
        wait_until("F13 reads as up", || is_down(&chord) == Some(false));
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("event tap");
        let back = HeldKey::Solo(SoloKey::MouseBack);
        back_button(true);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        wait_until("the dropped back button reads as down", || is_down(&back) == Some(true));
        back_button(false);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        wait_until("the back button reads as up", || is_down(&back) == Some(false));
        backend.stop();
        assert_eq!(is_down(&HeldKey::Chord("ScrollLock".to_owned())), None, "a Mac keyboard has no Scroll Lock");
    }
}

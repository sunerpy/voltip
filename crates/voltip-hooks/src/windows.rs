//! Windows backend of the lone-key trigger (docs/dictation.md §13.1): the low-level keyboard and
//! mouse hooks (`WH_KEYBOARD_LL`, `WH_MOUSE_LL`) on a thread of their own that pumps messages.
//!
//! - A modifier trigger is passed on to the focused application. When it goes down on its own, an
//!   unassigned key ([`WINDOWS_MASK_VK`]) is tapped, so Windows never sees a lone Alt (the menu
//!   bar), a lone Win (Start) or a lone Shift (the IME's Chinese / English switch) on release.
//! - A mouse trigger is swallowed (the hook returns 1): the back button no longer navigates.
//! - A second key that joined the held trigger is swallowed as well, from its press to its release,
//!   when it types something: no space reaches the application, and Alt + Space opens no window
//!   menu. A modifier is passed on with another tap of the mask key, which keeps Alt + Shift from
//!   switching the input language.
//! - Voltip's own paste and copy ([`OWN_MARKER`]) and the mask key are not counted, and neither is
//!   the left Ctrl Windows makes up in front of AltGr. Input another program injected
//!   (`LLKHF_INJECTED` / `LLMHF_INJECTED`) counts, because a remote desktop types that way, except
//!   while a finger on a keyboard holds the trigger ([`SoloTracker::hears`]).
//! - A release of the held trigger that does not count (the copy of the selection lets go of the
//!   modifiers that are down) leaves the async key state wrong about the finger, so [`is_down`] says
//!   that nobody can tell until the trigger is heard again ([`LET_GO`]).
//!
//! [`record`] runs the same two hooks for the settings page's recorder (docs/dictation.md §39.9).
//!
//! Keeping the hooks (docs/dictation.md §29): Windows removes a low-level hook whose procedure was
//! too slow (`LowLevelHooksTimeout`) without telling its owner. The thread therefore also owns a
//! hidden tool window that receives Raw Input (`RIDEV_INPUTSINK`, so in the background too) of
//! the mice and, for a modifier trigger, the keyboards, and the power and session notifications.
//! Presses Raw Input reports that the matching hook never called back for ([`HookWatch`], one per
//! hook) put both hooks back, and so do waking from sleep and unlocking the session. Raw Input of
//! a device class has one target window per process, and the last registration wins: this one
//! replaces tao's, whose `DeviceEvent`s Voltip never uses, and nothing registers it again unless
//! the app calls `set_device_event_filter`, which `make lint` keeps out of the tree.
//!
//! An event a low-level hook keeps (the swallowed mouse trigger) reaches neither Raw Input nor the
//! async key state, so the mouse hook records the trigger button's state itself ([`is_down`]).
//!
//! The hook procedures are plain functions, so the state they need lives in one static: one hook
//! at a time: a caller stops the running [`Backend`] before it starts the next.
//! The procedures only lock it, feed the tracker and send on a channel: the system removes a
//! low-level hook whose procedure is slow.

#![allow(unsafe_code)]

use std::cell::Cell;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use voltip_platform::held_key::{self, HeldKey};
use voltip_platform::key_recorder::{CapturedKeys, KeyRecorder, RecordKey};
use voltip_platform::solo_key::{OWN_INPUT, SoloCombo, SoloKey, windows_altgr_ctrl, windows_combo_vk, windows_layout_has_altgr};
use voltip_platform::solo_key::{SoloEdge, SoloInput, SoloLoss, SoloOrigin, SoloTracker, WINDOWS_MASK_VK, WindowsButton, windows_button, windows_vk};
use windows_sys::Win32::Foundation::{ERROR_CLASS_ALREADY_EXISTS, GetLastError, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Power::{HPOWERNOTIFY, RegisterSuspendResumeNotification, UnregisterSuspendResumeNotification};
use windows_sys::Win32::System::RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification, WTSUnRegisterSessionNotification};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyboardLayout, GetKeyboardLayoutList, HKL, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VkKeyScanExW,
};
use windows_sys::Win32::UI::Input::{
    GetRawInputData, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RID_INPUT, RIDEV_INPUTSINK, RIDEV_REMOVE, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE,
    RegisterRawInputDevices,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, CreateWindowExW, DEVICE_NOTIFY_WINDOW_HANDLE, DefWindowProcW, DestroyWindow, DispatchMessageW, GetForegroundWindow, GetMessageW,
    GetWindowThreadProcessId, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, PostThreadMessageW, RI_KEY_BREAK,
    RI_MOUSE_BUTTON_4_DOWN, RI_MOUSE_BUTTON_4_UP, RI_MOUSE_BUTTON_5_DOWN, RI_MOUSE_BUTTON_5_UP, RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_MIDDLE_BUTTON_DOWN,
    RI_MOUSE_MIDDLE_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN, RegisterClassW, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_INPUT,
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_QUIT, WM_RBUTTONDOWN, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_XBUTTONDOWN, WM_XBUTTONUP,
    WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP, XBUTTON1, XBUTTON2,
};

use crate::watch::{self, HookWatch, Recovery, recovery_for_message};

// The constants the host-independent rules in `watch.rs` spell out themselves.
const _: () = assert!(watch::WM_POWERBROADCAST == windows_sys::Win32::UI::WindowsAndMessaging::WM_POWERBROADCAST);
const _: () = assert!(watch::WM_WTSSESSION_CHANGE == windows_sys::Win32::UI::WindowsAndMessaging::WM_WTSSESSION_CHANGE);
const _: () = assert!(watch::PBT_APMRESUMEAUTOMATIC as u32 == windows_sys::Win32::UI::WindowsAndMessaging::PBT_APMRESUMEAUTOMATIC);
const _: () = assert!(watch::PBT_APMRESUMESUSPEND as u32 == windows_sys::Win32::UI::WindowsAndMessaging::PBT_APMRESUMESUSPEND);
const _: () = assert!(watch::WTS_SESSION_UNLOCK as u32 == windows_sys::Win32::UI::WindowsAndMessaging::WTS_SESSION_UNLOCK);

/// A thread message that removes the hooks without telling the watch, as the system does (the
/// tests' stand-in for `LowLevelHooksTimeout`).
#[cfg(test)]
const WM_FORCE_UNHOOK: u32 = windows_sys::Win32::UI::WindowsAndMessaging::WM_APP + 1;

/// `dwExtraInfo` of Voltip's own paste and copy chords, which even the tests' synthetic input keeps
/// apart.
const OWN_MARKER: usize = OWN_INPUT as usize;

/// Presses of a held key closer to each other than this are its auto-repeat: Windows waits a second
/// at most before the first one, and half a second at most between the next ones.
const AUTO_REPEAT_WITHIN: Duration = Duration::from_millis(1_500);

/// Whether a key last pressed at `last` would still be repeating.
fn repeats_since(last: Option<Instant>) -> bool {
    last.is_some_and(|at| at.elapsed() < AUTO_REPEAT_WITHIN)
}

/// What the input is for.
enum Listener {
    /// The lone-key trigger.
    Trigger {
        key: SoloKey,
        vk: Option<u32>,
        button: Option<WindowsButton>,
        combos: Vec<SoloCombo>,
        tracker: SoloTracker,
        tx: Sender<SoloEdge>,
        /// [`is_down`]; the tests have no finger on a key.
        reads: fn(&HeldKey) -> Option<bool>,
        /// When the trigger last went down, its auto-repeat included.
        pressed_at: Option<Instant>,
    },
    /// The settings page's recorder.
    Recorder { recorder: KeyRecorder, tx: Sender<CapturedKeys> },
}

/// What a hook procedure does with one event besides reporting it.
#[derive(Clone, Copy, Default)]
struct Verdict {
    /// Keep the event from the application in front.
    swallow: bool,
    /// Tap the mask key once the state is unlocked.
    mask: bool,
}

impl Listener {
    /// The key trigger's name, for the log; the recorder has none.
    fn trigger(&self) -> Option<SoloKey> {
        match self {
            Self::Trigger { key, .. } => Some(*key),
            Self::Recorder { .. } => None,
        }
    }

    /// Whether the keyboard hook matters: not for a mouse trigger nothing can join (it never
    /// chords). The mouse hook always does: a click during a modifier's hold is a chord
    /// (Ctrl + click).
    fn needs_keyboard(&self) -> bool {
        match self {
            Self::Trigger { key, combos, .. } => !key.is_mouse() || !combos.is_empty(),
            Self::Recorder { .. } => true,
        }
    }

    /// Fold one input of the trigger: send its edge, and say what to do with the event.
    fn fold(tracker: &mut SoloTracker, tx: &Sender<SoloEdge>, modifier: bool, origin: SoloOrigin, input: SoloInput) -> Verdict {
        let fold = tracker.fold_from(origin, input);
        if let Some(edge) = fold.edge {
            let _ = tx.send(edge);
        }
        // A modifier that just went down on its own, or one that joined and is passed on: the mask
        // key keeps Windows from acting on it alone.
        let mask = match fold.edge {
            Some(SoloEdge::Press) => modifier,
            Some(SoloEdge::Joined(combo)) => combo.is_modifier(),
            _ => false,
        };
        Verdict { swallow: fold.swallow, mask }
    }

    /// The trigger counts as held though Windows says that it is up: the hook missed its release (an
    /// elevated window or a UAC prompt took it). Whoever holds a key repeats it, so this is asked
    /// only where nothing `repeats`: a key that another program's hook changes into a different one reads
    /// as up while it is held.
    fn missed_its_release(&self, repeats: bool) -> bool {
        matches!(self, Self::Trigger { key, tracker, reads, .. } if tracker.held() && !repeats && reads(&HeldKey::Solo(*key)) == Some(false))
    }

    /// Before the trigger goes down again: after a missed release this is a new press. A program's
    /// press while a finger should be on the key is one too. No edge: a hold has ended by now, with
    /// the release that whoever watches the held key reported, and elsewhere the release says nothing.
    fn before_the_trigger(&mut self, origin: SoloOrigin) {
        let Self::Trigger { key, tracker, pressed_at, .. } = self else { return };
        let last = pressed_at.replace(Instant::now());
        let repeats = !key.is_mouse() && tracker.hears(origin) && repeats_since(last);
        if self.missed_its_release(repeats)
            && let Self::Trigger { tracker, .. } = self
        {
            *tracker = tracker.resumed(false);
        }
    }

    /// Before another key or a button goes down: after a missed release it is no shortcut with the
    /// trigger, which would throw away the take that its press started. The release is reported now.
    /// Not for a trigger that is a mouse button: a held one does not repeat, and nothing tells it
    /// from one that another program keeps to itself.
    fn before_another_key(&mut self, origin: SoloOrigin) {
        let Self::Trigger { key, tracker, pressed_at, .. } = &*self else { return };
        if key.is_mouse() || !tracker.hears(origin) || !self.missed_its_release(repeats_since(*pressed_at)) {
            return;
        }
        if let Self::Trigger { tracker, tx, .. } = self {
            Self::fold(tracker, tx, true, SoloOrigin::Device, SoloInput::TriggerUp);
        }
    }

    /// Voltip's own key went up, a held trigger's perhaps: the finger is still on it.
    fn own_key_up(&self, code: u32) {
        if let Self::Trigger { vk, tracker, .. } = self
            && Some(code) == *vk
            && tracker.held()
        {
            LET_GO.store(true, Ordering::SeqCst);
        }
    }

    /// A key went down or up.
    fn key(&mut self, code: u32, down: bool, origin: SoloOrigin) -> Verdict {
        if down && matches!(self, Self::Trigger { vk, .. } if *vk == Some(code)) {
            self.before_the_trigger(origin);
        } else if down {
            self.before_another_key(origin);
        }
        match self {
            Self::Trigger { vk, combos, tracker, tx, .. } => {
                let combo = combos.iter().copied().find(|combo| u32::from(windows_combo_vk(*combo)) == code);
                let input = match (Some(code) == *vk, combo, down) {
                    (true, _, true) => SoloInput::TriggerDown,
                    (true, _, false) => SoloInput::TriggerUp,
                    (false, Some(combo), true) => SoloInput::ComboDown(combo),
                    (false, Some(combo), false) => SoloInput::ComboUp(combo),
                    (false, None, true) => SoloInput::OtherDown,
                    (false, None, false) => return Verdict::default(),
                };
                let trigger = Some(code) == *vk;
                if !tracker.hears(origin) {
                    // Another program let go of the trigger the finger is on.
                    if trigger && !down {
                        LET_GO.store(true, Ordering::SeqCst);
                    }
                    return Self::fold(tracker, tx, vk.is_some(), origin, input);
                }
                let mut verdict = Self::fold(tracker, tx, vk.is_some(), origin, input);
                // Who holds the trigger is heard again. Its auto-repeat after a release that did not
                // count is a lone modifier to Windows once more.
                if trigger && LET_GO.swap(false, Ordering::SeqCst) {
                    verdict.mask |= down;
                }
                verdict
            }
            Self::Recorder { recorder, tx } => {
                let Ok(vk) = u16::try_from(code) else { return Verdict::default() };
                let key = RecordKey::windows(vk);
                Self::recorded(tx, if down { recorder.down(key) } else { recorder.up(&key) })
            }
        }
    }

    /// A mouse button went down or up; `None` is one that can be no trigger.
    fn button(&mut self, which: Option<WindowsButton>, down: bool, origin: SoloOrigin) -> Verdict {
        if down && which.is_some() && matches!(self, Self::Trigger { button, .. } if *button == which) {
            self.before_the_trigger(origin);
        } else if down {
            self.before_another_key(origin);
        }
        match self {
            Self::Trigger { button, tracker, tx, vk, .. } => {
                if which.is_some() && which == *button {
                    if tracker.hears(origin) {
                        BUTTON_DOWN.store(down, Ordering::SeqCst);
                        Self::fold(tracker, tx, false, origin, if down { SoloInput::TriggerDown } else { SoloInput::TriggerUp });
                    }
                    // The application never sees the trigger button.
                    return Verdict { swallow: true, mask: false };
                }
                if down { Self::fold(tracker, tx, vk.is_some(), origin, SoloInput::OtherDown) } else { Verdict::default() }
            }
            Self::Recorder { recorder, tx } => {
                let Some(key) = which.and_then(RecordKey::windows_button) else { return Verdict::default() };
                Self::recorded(tx, if down { recorder.down(key) } else { recorder.up(&key) })
            }
        }
    }

    fn recorded(tx: &Sender<CapturedKeys>, recorded: voltip_platform::key_recorder::Recorded) -> Verdict {
        if let Some(captured) = recorded.captured {
            let _ = tx.send(captured);
        }
        Verdict { swallow: recorded.swallow, mask: recorded.lone_modifier }
    }
}

/// What the hook procedures need.
struct HookState {
    listener: Listener,
    /// The tests' injected input stands for a keyboard's and a mouse's.
    synthetic: bool,
    /// Raw Input against the keyboard hook and against the mouse hook.
    keys: HookWatch,
    mouse: HookWatch,
}

impl HookState {
    /// Who sent an event that Windows flags as `injected` or not.
    fn origin(&self, injected: bool) -> SoloOrigin {
        if injected && !self.synthetic { SoloOrigin::Injected } else { SoloOrigin::Device }
    }
}

static STATE: Mutex<Option<HookState>> = Mutex::new(None);

/// A release that does not count let go of the held modifier trigger: the async key state says up
/// whatever the finger does. Set by the keyboard hook, cleared by the trigger's next event that
/// counts and when the hooks are put back.
static LET_GO: AtomicBool = AtomicBool::new(false);

/// The mouse trigger of the running hook ([`button_id`], 0 = none) and whether it is down: the
/// mouse hook, which swallows it, records its edges; Raw Input, a release that gets past a hook
/// the system removed.
static BUTTON: AtomicU8 = AtomicU8::new(0);
static BUTTON_DOWN: AtomicBool = AtomicBool::new(false);
/// How many times the hook thread obeyed [`WM_FORCE_UNHOOK`] (the tests wait for it).
#[cfg(test)]
static FORCED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

thread_local! {
    /// The hook thread's two hooks (null when not installed).
    static HOOKS: Cell<(HHOOK, HHOOK)> = const { Cell::new((null_mut(), null_mut())) };
}

fn state() -> MutexGuard<'static, Option<HookState>> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The hooks' thread.
pub struct Backend {
    thread_id: u32,
    thread: Option<JoinHandle<()>>,
    /// The thread's hidden window, as a number (a window handle is not `Send`).
    #[cfg_attr(not(test), allow(dead_code))]
    window: usize,
}

impl Backend {
    /// Quit the thread's message loop, which removes both hooks.
    pub fn stop(mut self) {
        // SAFETY: plain Win32 call with a thread id this module obtained; a thread that already
        // left its loop makes it fail harmlessly.
        unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }

    /// Nothing to do: the hook thread hears waking and unlocking itself (docs/dictation.md §29).
    pub fn refresh(&self) {}
}

/// Install the hooks for `key`, which `combos` may join, on a new thread; the error names the call
/// that failed.
pub fn start(key: SoloKey, combos: &[SoloCombo], tx: Sender<SoloEdge>, synthetic: bool) -> Result<Backend, String> {
    let combos: Vec<SoloCombo> = combos.iter().copied().filter(|combo| combo.solo_key() != Some(key)).collect();
    let tracker = SoloTracker::with_combos(key, &combos).resumed(is_down(&HeldKey::Solo(key)).unwrap_or(false));
    spawn(
        Listener::Trigger { key, vk: windows_vk(key).map(u32::from), button: windows_button(key), combos, tracker, tx, reads: is_down, pressed_at: None },
        synthetic,
    )
}

/// Install the hooks for the settings page's recorder (docs/dictation.md §39.9): every set of keys
/// the settings can hold goes to `tx`. Not while a trigger's hooks run.
pub fn record(combos: &[SoloCombo], tx: Sender<CapturedKeys>, synthetic: bool) -> Result<Backend, String> {
    spawn(Listener::Recorder { recorder: KeyRecorder::new(combos), tx }, synthetic)
}

fn spawn(listener: Listener, synthetic: bool) -> Result<Backend, String> {
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(u32, usize), String>>(1);
    let thread =
        std::thread::Builder::new().name("voltip-solo-key-win".into()).spawn(move || run(listener, synthetic, &ready_tx)).map_err(|e| e.to_string())?;
    match ready_rx.recv_timeout(super::START_TIMEOUT) {
        Ok(Ok((thread_id, window))) => Ok(Backend { thread_id, thread: Some(thread), window }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => Err("安装输入钩子超时".to_owned()),
    }
}

fn run(listener: Listener, synthetic: bool, ready: &mpsc::SyncSender<Result<(u32, usize), String>>) {
    let trigger = listener.trigger();
    let key = trigger.map_or("recorder", SoloKey::as_str);
    let keyboard = listener.needs_keyboard();
    *state() = Some(HookState { listener, synthetic, keys: HookWatch::new(), mouse: HookWatch::new() });
    LET_GO.store(false, Ordering::SeqCst);
    BUTTON_DOWN.store(false, Ordering::SeqCst);
    BUTTON.store(button_id(trigger.and_then(windows_button)), Ordering::SeqCst);
    if let Err(e) = install(keyboard) {
        BUTTON.store(0, Ordering::SeqCst);
        *state() = None;
        let _ = ready.send(Err(e));
        return;
    }
    // Without the window the hooks still work; only their removal goes unnoticed. The recorder does
    // without: it runs for seconds, with the user looking.
    let window = trigger.and_then(|_| {
        Watcher::open(keyboard)
            .map_err(|e| tracing::warn!(key = %key, error = %e, "the lone-key hook's watch window is missing; a removed hook is not put back"))
            .ok()
    });
    // SAFETY: no arguments; always succeeds.
    let _ = ready.send(Ok((unsafe { GetCurrentThreadId() }, window.as_ref().map_or(0, |w| w.hwnd as usize))));
    tracing::info!(key = %key, watched = window.is_some(), "lone-key hooks installed (WH_KEYBOARD_LL / WH_MOUSE_LL)");
    let mut msg = MSG::default();
    // SAFETY: `msg` is a valid, writable MSG; a null window takes every message of this thread.
    while unsafe { GetMessageW(&raw mut msg, null_mut(), 0, 0) } > 0 {
        #[cfg(test)]
        if msg.hwnd.is_null() && msg.message == WM_FORCE_UNHOOK {
            uninstall();
            FORCED.fetch_add(1, Ordering::SeqCst);
            continue;
        }
        // SAFETY: a message GetMessageW filled in, handed to its window's procedure.
        unsafe { DispatchMessageW(&raw const msg) };
    }
    uninstall();
    drop(window);
    BUTTON.store(0, Ordering::SeqCst);
    *state() = None;
    tracing::info!(key = %key, "lone-key hooks removed");
}

/// Set the hooks on this thread: the mouse's, and the keyboard's where it matters
/// ([`Listener::needs_keyboard`]).
fn install(needs_keyboard: bool) -> Result<(), String> {
    // SAFETY: a null module name asks for the executable's own handle, which stays valid.
    let module = unsafe { GetModuleHandleW(std::ptr::null()) };
    let keyboard = if needs_keyboard {
        // SAFETY: `keyboard_proc` has the HOOKPROC signature and lives for the whole program.
        unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), module, 0) }
    } else {
        null_mut()
    };
    // SAFETY: as above, for `mouse_proc`.
    let mouse = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), module, 0) };
    if mouse.is_null() || (needs_keyboard && keyboard.is_null()) {
        let error = std::io::Error::last_os_error();
        unhook(keyboard);
        unhook(mouse);
        return Err(format!("SetWindowsHookEx 失败（{error}）"));
    }
    HOOKS.with(|hooks| hooks.set((keyboard, mouse)));
    Ok(())
}

/// Remove this thread's hooks (a hook the system already removed fails to unhook, harmlessly).
fn uninstall() {
    let (keyboard, mouse) = HOOKS.with(|hooks| hooks.replace((null_mut(), null_mut())));
    unhook(keyboard);
    unhook(mouse);
}

fn unhook(hook: HHOOK) {
    if !hook.is_null() {
        // SAFETY: a handle SetWindowsHookExW returned on this thread, unhooked once.
        unsafe { UnhookWindowsHookEx(hook) };
    }
}

/// Put the hooks back (docs/dictation.md §29) and report it: a trigger held across the gap is let
/// go without an edge ([`SoloTracker::resumed`]). When Windows refuses, [`SoloEdge::Lost`] says so;
/// the watch keeps counting and the next verdict, wake or unlock tries again.
fn recover(recovery: Recovery) {
    let Some((Some(key), keyboard)) = state().as_ref().map(|hook| (hook.listener.trigger(), hook.listener.needs_keyboard())) else { return };
    uninstall();
    let installed = install(keyboard);
    LET_GO.store(false, Ordering::SeqCst);
    let down = is_down(&HeldKey::Solo(key)).unwrap_or(false);
    let mut guard = state();
    let Some(hook) = guard.as_mut() else { return };
    hook.keys.on_reinstall();
    hook.mouse.on_reinstall();
    let Listener::Trigger { tracker, tx, .. } = &mut hook.listener else { return };
    match installed {
        Ok(()) => {
            *tracker = tracker.resumed(down);
            tracing::warn!(key = %key, why = recovery.as_str(), held = down, "lone-key hooks put back");
            let _ = tx.send(SoloEdge::Recovered);
        }
        Err(e) => {
            tracing::warn!(key = %key, why = recovery.as_str(), error = %e, "lone-key hooks could not be put back");
            let _ = tx.send(SoloEdge::Lost(SoloLoss::Hook));
        }
    }
}

/// Tap [`WINDOWS_MASK_VK`] (down, up) so the held modifier is no longer "lone" to Windows.
fn send_mask_key() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: WINDOWS_MASK_VK, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    let inputs = [key(0), key(KEYEVENTF_KEYUP)];
    // SAFETY: two initialised INPUT values and their exact size.
    let sent = unsafe { SendInput(2, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    if sent != 2 {
        tracing::debug!(sent, "mask key not sent (secure desktop or UIPI)");
    }
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for HC_ACTION, lparam points at the KBDLLHOOKSTRUCT of this event.
        let info = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
        let mut verdict = Verdict::default();
        if let Some(hook) = state().as_mut() {
            // The hook is there: whatever Raw Input reported before this says nothing.
            hook.keys.on_hook();
            let down = match wparam as u32 {
                WM_KEYDOWN | WM_SYSKEYDOWN => Some(true),
                WM_KEYUP | WM_SYSKEYUP => Some(false),
                _ => None,
            };
            if info.dwExtraInfo == OWN_MARKER {
                if down == Some(false) {
                    hook.listener.own_key_up(info.vkCode);
                }
            // The mask key is ours too: never a chord.
            } else if let Some(down) = down
                && info.vkCode != u32::from(WINDOWS_MASK_VK)
                && !windows_altgr_ctrl(info.vkCode, info.scanCode)
            {
                verdict = hook.listener.key(info.vkCode, down, hook.origin(info.flags & LLKHF_INJECTED != 0));
            }
        }
        if verdict.mask {
            send_mask_key();
        }
        if verdict.swallow {
            return 1;
        }
    }
    // SAFETY: passes the event on unchanged, as every hook must.
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for HC_ACTION, lparam points at the MSLLHOOKSTRUCT of this event.
        let info = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
        if let Some(hook) = state().as_mut() {
            // Every move calls back: a live mouse hook is never judged removed.
            hook.mouse.on_hook();
            if info.dwExtraInfo != OWN_MARKER {
                let origin = hook.origin(info.flags & LLMHF_INJECTED != 0);
                let x = match (info.mouseData >> 16) as u16 {
                    XBUTTON1 => Some(WindowsButton::X1),
                    XBUTTON2 => Some(WindowsButton::X2),
                    _ => None,
                };
                let event = match wparam as u32 {
                    WM_MBUTTONDOWN => Some((Some(WindowsButton::Middle), true)),
                    WM_MBUTTONUP => Some((Some(WindowsButton::Middle), false)),
                    WM_XBUTTONDOWN => Some((x, true)),
                    WM_XBUTTONUP => Some((x, false)),
                    WM_LBUTTONDOWN | WM_RBUTTONDOWN => Some((None, true)),
                    _ => None,
                };
                // A modifier's press never comes from here, so there is no mask key to tap.
                if event.is_some_and(|(button, down)| hook.listener.button(button, down, origin).swallow) {
                    return 1;
                }
            }
        }
    }
    // SAFETY: passes the event on unchanged.
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

/// The hook thread's hidden window: Raw Input of the devices the hooks watch, the power and the
/// session notifications. Dropping it unregisters all three.
struct Watcher {
    hwnd: HWND,
    power: HPOWERNOTIFY,
    session: bool,
    raw: Vec<RAWINPUTDEVICE>,
}

/// Window class of [`Watcher`], NUL-terminated UTF-16.
const CLASS_NAME: &str = "VoltipSoloKeyWatch";
const CLASS: [u16; CLASS_NAME.len() + 1] = utf16(CLASS_NAME);

/// An ASCII `s` as UTF-16, zero-padded to `N`.
const fn utf16<const N: usize>(s: &str) -> [u16; N] {
    let bytes = s.as_bytes();
    let mut out = [0u16; N];
    let mut i = 0;
    while i < bytes.len() {
        out[i] = bytes[i] as u16;
        i += 1;
    }
    out
}

impl Watcher {
    /// `keyboard`: a keyboard hook runs too ([`Listener::needs_keyboard`]).
    fn open(keyboard: bool) -> Result<Self, String> {
        // SAFETY: a null module name asks for the executable's own handle.
        let module = unsafe { GetModuleHandleW(std::ptr::null()) };
        let class = WNDCLASSW { lpfnWndProc: Some(window_proc), hInstance: module, lpszClassName: CLASS.as_ptr(), ..WNDCLASSW::default() };
        // SAFETY: a fully initialised class whose name and procedure live for the whole program.
        if unsafe { RegisterClassW(&raw const class) } == 0 && unsafe { GetLastError() } != ERROR_CLASS_ALREADY_EXISTS {
            return Err(format!("RegisterClass 失败（{}）", std::io::Error::last_os_error()));
        }
        // Never shown, never activated, no taskbar button. Not a message-only window: those get no
        // Raw Input in the background (`RIDEV_INPUTSINK` needs a real window).
        // SAFETY: the class registered above; every pointer argument is null or that class name.
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                CLASS.as_ptr(),
                CLASS.as_ptr(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                module,
                std::ptr::null(),
            )
        };
        if hwnd.is_null() {
            return Err(format!("CreateWindowEx 失败（{}）", std::io::Error::last_os_error()));
        }
        let mut watcher = Self { hwnd, power: 0, session: false, raw: Vec::new() };
        // Generic desktop: mice (usage 2) for the mouse hook, keyboards (usage 6) for the keyboard
        // hook.
        let device = |usage| RAWINPUTDEVICE { usUsagePage: 0x01, usUsage: usage, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd };
        let devices: Vec<RAWINPUTDEVICE> = if keyboard { vec![device(0x02), device(0x06)] } else { vec![device(0x02)] };
        // SAFETY: initialised RAWINPUTDEVICE values, their count and their exact size.
        if unsafe { RegisterRawInputDevices(devices.as_ptr(), devices.len() as u32, std::mem::size_of::<RAWINPUTDEVICE>() as u32) } != 0 {
            watcher.raw = devices;
        } else {
            tracing::warn!(error = %std::io::Error::last_os_error(), "RegisterRawInputDevices failed; a removed lone-key hook is not noticed");
        }
        // SAFETY: a window this thread owns; the handle is unregistered on drop.
        watcher.power = unsafe { RegisterSuspendResumeNotification(hwnd as HANDLE, DEVICE_NOTIFY_WINDOW_HANDLE) };
        // SAFETY: as above.
        watcher.session = unsafe { WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) } != 0;
        Ok(watcher)
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        if !self.raw.is_empty() {
            let removal: Vec<RAWINPUTDEVICE> =
                self.raw.iter().map(|device| RAWINPUTDEVICE { dwFlags: RIDEV_REMOVE, hwndTarget: null_mut(), ..*device }).collect();
            // SAFETY: the registrations made in `open`, removed once.
            unsafe { RegisterRawInputDevices(removal.as_ptr(), removal.len() as u32, std::mem::size_of::<RAWINPUTDEVICE>() as u32) };
        }
        if self.power != 0 {
            // SAFETY: the handle RegisterSuspendResumeNotification returned, unregistered once.
            unsafe { UnregisterSuspendResumeNotification(self.power) };
        }
        if self.session {
            // SAFETY: the window registered in `open`.
            unsafe { WTSUnRegisterSessionNotification(self.hwnd) };
        }
        // SAFETY: a window this thread created, destroyed once.
        unsafe { DestroyWindow(self.hwnd) };
    }
}

/// [`BUTTON`]'s number for a trigger button.
const fn button_id(button: Option<WindowsButton>) -> u8 {
    match button {
        None => 0,
        Some(WindowsButton::Middle) => 1,
        Some(WindowsButton::X1) => 2,
        Some(WindowsButton::X2) => 3,
    }
}

/// One Raw Input report of a key or button going down, whoever sent it.
struct RawPress {
    /// A mouse button, not a key: the mouse hook's watch counts it.
    mouse: bool,
}

/// Read the report behind `WM_INPUT`; `None` when it is no press. A trigger button's release that
/// got past the hooks clears [`BUTTON_DOWN`] on the way.
fn raw_press(handle: HRAWINPUT) -> Option<RawPress> {
    let mut input = RAWINPUT::default();
    let mut size = std::mem::size_of::<RAWINPUT>() as u32;
    // SAFETY: a writable RAWINPUT-sized buffer and its size; keyboards and mice fit in it.
    let read = unsafe { GetRawInputData(handle, RID_INPUT, (&raw mut input).cast(), &raw mut size, std::mem::size_of::<RAWINPUTHEADER>() as u32) };
    if read == u32::MAX || read == 0 {
        return None;
    }
    match input.header.dwType {
        RIM_TYPEKEYBOARD => {
            // SAFETY: the header says this report is a keyboard's.
            let keyboard = unsafe { input.data.keyboard };
            (u32::from(keyboard.Flags) & RI_KEY_BREAK == 0).then_some(RawPress { mouse: false })
        }
        RIM_TYPEMOUSE => {
            // SAFETY: the header says this report is a mouse's.
            let flags = u32::from(unsafe { input.data.mouse.Anonymous.Anonymous.usButtonFlags });
            let (down_flag, up_flag) = match BUTTON.load(Ordering::SeqCst) {
                1 => (RI_MOUSE_MIDDLE_BUTTON_DOWN, RI_MOUSE_MIDDLE_BUTTON_UP),
                2 => (RI_MOUSE_BUTTON_4_DOWN, RI_MOUSE_BUTTON_4_UP),
                3 => (RI_MOUSE_BUTTON_5_DOWN, RI_MOUSE_BUTTON_5_UP),
                _ => (0, 0),
            };
            // Seen here, the trigger button got past the hooks: there are none.
            if flags & down_flag != 0 {
                BUTTON_DOWN.store(true, Ordering::SeqCst);
            } else if flags & up_flag != 0 {
                BUTTON_DOWN.store(false, Ordering::SeqCst);
            }
            let any_down =
                RI_MOUSE_LEFT_BUTTON_DOWN | RI_MOUSE_RIGHT_BUTTON_DOWN | RI_MOUSE_MIDDLE_BUTTON_DOWN | RI_MOUSE_BUTTON_4_DOWN | RI_MOUSE_BUTTON_5_DOWN;
            (flags & any_down != 0).then_some(RawPress { mouse: true })
        }
        _ => None,
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let recovery = if message == WM_INPUT {
        raw_press(lparam as HRAWINPUT).and_then(|press| {
            let mut guard = state();
            let hook = guard.as_mut()?;
            let watch = if press.mouse { &mut hook.mouse } else { &mut hook.keys };
            watch.on_raw(Instant::now())
        })
    } else {
        recovery_for_message(message, wparam)
    };
    if let Some(recovery) = recovery {
        recover(recovery);
    }
    // SAFETY: every message also takes the default path (WM_INPUT's clean-up included).
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

/// Whether a keyboard layout the user types with takes the right Alt key for characters
/// (docs/dictation.md §13.1): the one of the window in front, or any they can switch to. A lone key
/// on it would take their @ away with the next switch of the layout.
pub fn altgr() -> bool {
    // SAFETY: plain Win32 calls; a null window gives thread 0, which names the calling thread, and a
    // null process pointer asks for no process id.
    let mut layout = unsafe { GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), null_mut())) };
    if layout.is_null() {
        // A console's thread has none of its own.
        // SAFETY: as above, for the calling thread.
        layout = unsafe { GetKeyboardLayout(0) };
    }
    // SAFETY: without a buffer the call returns how many layouts there are.
    let count = unsafe { GetKeyboardLayoutList(0, null_mut()) };
    let mut layouts = vec![null_mut(); usize::try_from(count).unwrap_or_default()];
    // SAFETY: a buffer of `count` handles.
    let written = unsafe { GetKeyboardLayoutList(count, layouts.as_mut_ptr()) };
    layouts.truncate(usize::try_from(written).unwrap_or_default());
    layouts.push(layout);
    layouts.into_iter().any(layout_has_altgr)
}

fn layout_has_altgr(layout: HKL) -> bool {
    windows_layout_has_altgr(|c| match u16::try_from(u32::from(c)) {
        // SAFETY: a UTF-16 unit and a layout handle the system returned.
        Ok(unit) => unsafe { VkKeyScanExW(unit, layout) },
        Err(_) => -1,
    })
}

/// Whether `key` is physically down (docs/dictation.md §29): `GetAsyncKeyState`, except for the
/// mouse trigger of the running hook, which only the hook and Raw Input see ([`BUTTON_DOWN`]), and
/// for a modifier trigger injected input let go of, which nobody can tell ([`LET_GO`]).
pub fn is_down(key: &HeldKey) -> Option<bool> {
    if let HeldKey::Solo(solo) = key {
        let id = button_id(windows_button(*solo));
        if id != 0 && BUTTON.load(Ordering::SeqCst) == id {
            return Some(BUTTON_DOWN.load(Ordering::SeqCst));
        }
        if id == 0 && LET_GO.load(Ordering::SeqCst) {
            return None;
        }
    }
    let vk = held_key::windows_vk(key)?;
    // SAFETY: plain Win32 call with a virtual-key code.
    Some(unsafe { GetAsyncKeyState(i32::from(vk)) } as u16 & 0x8000 != 0)
}

/// Real hook tests (`#[ignore]`d: they need an interactive desktop session, where SendInput
/// reaches the low-level hooks). CI runs them in the `hooks-windows` job; by hand:
/// `cargo test -p voltip-hooks --lib -- --ignored --test-threads=1 --nocapture`.
#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {

    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT_MOUSE, KEYEVENTF_EXTENDEDKEY, KLF_NOTELLSHELL, LoadKeyboardLayoutW, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, MOUSEINPUT, UnloadKeyboardLayout,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW;

    use super::*;

    /// One hook at a time ([`STATE`]), whatever the test runner's thread count.
    static SERIAL: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn key(vk: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } },
        }
    }

    fn xbutton(which: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: u32::from(which),
                    dwFlags: if up { MOUSEEVENTF_XUP } else { MOUSEEVENTF_XDOWN },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn send(inputs: &[INPUT]) {
        // SAFETY: initialised INPUT values and their exact size.
        let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
        assert_eq!(sent as usize, inputs.len(), "SendInput needs an unlocked interactive desktop");
    }

    /// The same key event as Voltip sends it for its own paste and copy.
    fn own(vk: u16, up: bool) -> INPUT {
        let mut input = key(vk, up);
        input.Anonymous.ki.dwExtraInfo = OWN_MARKER;
        input
    }

    /// VK_RCONTROL, the trigger of most tests.
    const RIGHT_CTRL: u16 = 0xA3;
    const RIGHT_SHIFT: u16 = 0xA1;
    const SPACE: u16 = 0x20;

    /// Whether the system believes `vk` is down. An event the hook keeps never gets that far, so
    /// this is what an application in front could have seen.
    fn reached_the_system(vk: u16) -> bool {
        // SAFETY: plain Win32 call with a virtual-key code.
        let state = unsafe { GetAsyncKeyState(i32::from(vk)) };
        state as u16 & 0x8000 != 0
    }

    /// Lets go of `0` when dropped, so a failed assertion leaves nothing held on the runner.
    struct LetGo(&'static [u16]);

    impl Drop for LetGo {
        fn drop(&mut self) {
            let inputs: Vec<INPUT> = self.0.iter().map(|vk| key(*vk, true)).collect();
            // SAFETY: initialised INPUT values and their exact size.
            unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
        }
    }

    /// VK_F13: a key nothing on the runner's desktop reacts to. Ctrl + C would reach the focused
    /// console, which may be the one running this test.
    const CHORD_VK: u16 = 0x7C;

    fn next(rx: &mpsc::Receiver<SoloEdge>) -> Option<SoloEdge> {
        rx.recv_timeout(Duration::from_secs(3)).ok()
    }

    /// Nothing more within 300 ms.
    fn quiet(rx: &mpsc::Receiver<SoloEdge>) -> Option<SoloEdge> {
        rx.recv_timeout(Duration::from_millis(300)).ok()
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
        /// Remove the hooks the way the system does: silently, the watch none the wiser. Returns
        /// once the hook thread has done it.
        fn force_unhook(&self) {
            let before = FORCED.load(Ordering::SeqCst);
            // SAFETY: plain Win32 call with this backend's thread id.
            assert_ne!(unsafe { PostThreadMessageW(self.thread_id, WM_FORCE_UNHOOK, 0, 0) }, 0, "PostThreadMessage");
            wait_until("the hooks removed", || FORCED.load(Ordering::SeqCst) > before);
        }

        /// Hand the hook thread's window `message` as the system would.
        fn notify(&self, message: u32, wparam: usize) {
            assert_ne!(self.window, 0, "the watch window");
            // SAFETY: the backend's own window, alive while the backend is.
            assert_ne!(unsafe { PostMessageW(self.window as HWND, message, wparam, 0) }, 0, "PostMessage");
        }
    }

    /// `VK_RMENU`, the lone key a new installation gets.
    const RIGHT_ALT: u16 = 0xA5;

    /// Whether Windows says that the trigger is down ([`listening`]).
    static FINGER: AtomicBool = AtomicBool::new(false);

    /// Hand the keyboard hook's procedure one event the way Windows does; whether it kept it. No
    /// desktop takes part, so these tests run anywhere.
    fn hooked(vk: u16, down: bool, flags: u32, extra: usize) -> bool {
        let info = KBDLLHOOKSTRUCT { vkCode: u32::from(vk), scanCode: 0, flags, time: 0, dwExtraInfo: extra };
        let message = if down { WM_SYSKEYDOWN } else { WM_KEYUP };
        // SAFETY: the arguments of a low-level keyboard hook, the event alive for the call.
        unsafe { keyboard_proc(HC_ACTION as i32, message as WPARAM, &raw const info as LPARAM) == 1 }
    }

    /// The hooks' state for `key` without the hooks: what the procedures fold into.
    fn listening(key: SoloKey, combos: &[SoloCombo]) -> mpsc::Receiver<SoloEdge> {
        let (tx, rx) = mpsc::channel();
        let tracker = SoloTracker::with_combos(key, combos);
        let (vk, button) = (windows_vk(key).map(u32::from), windows_button(key));
        let listener =
            Listener::Trigger { key, vk, button, combos: combos.to_vec(), tracker, tx, reads: |_| Some(FINGER.load(Ordering::SeqCst)), pressed_at: None };
        *state() = Some(HookState { listener, synthetic: false, keys: HookWatch::new(), mouse: HookWatch::new() });
        LET_GO.store(false, Ordering::SeqCst);
        FINGER.store(false, Ordering::SeqCst);
        rx
    }

    /// docs/dictation.md §13.1: a remote desktop (Amazon DCV) hands every key to Windows through
    /// `SendInput`, so each one is flagged as injected. Right Alt did nothing there, Right Alt +
    /// Right Shift neither, and the space of Right Alt + Space opened the window menu.
    #[test]
    fn regression_the_keys_of_a_remote_desktop_start_a_take_and_join_it() {
        let _serial = serial();
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space, SoloCombo::RightShift]);
        let edges = || rx.try_iter().collect::<Vec<_>>();
        let remote = |vk, down| hooked(vk, down, LLKHF_INJECTED, 0);
        assert!(!remote(RIGHT_ALT, true), "Alt is passed on");
        assert_eq!(edges(), [SoloEdge::Press]);
        assert!(!remote(RIGHT_ALT, true) && !remote(RIGHT_ALT, false));
        assert_eq!(edges(), [SoloEdge::Release]);

        assert!(!remote(RIGHT_ALT, true));
        assert!(remote(SPACE, true) && remote(SPACE, true) && remote(SPACE, false), "the space opens no window menu");
        assert!(!remote(RIGHT_ALT, false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release]);

        assert!(!remote(RIGHT_ALT, true) && !remote(RIGHT_SHIFT, true) && !remote(RIGHT_SHIFT, false) && !remote(RIGHT_ALT, false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::RightShift), SoloEdge::Release]);

        // Any other key makes it a shortcut there too.
        assert!(!remote(RIGHT_ALT, true) && !remote(CHORD_VK, true) && !remote(CHORD_VK, false) && !remote(RIGHT_ALT, false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Chorded]);
        *state() = None;
    }

    /// docs/dictation.md §13.1: a remote desktop built on enigo stamps enigo's own marker
    /// (`EVENT_MARKER`, 100) on its keys. They are not Voltip's.
    #[test]
    fn regression_the_keys_of_another_program_built_on_enigo_are_not_voltips() {
        let _serial = serial();
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let remote = |vk, down| hooked(vk, down, LLKHF_INJECTED, 100);
        assert!(!remote(RIGHT_ALT, true) && remote(SPACE, true) && remote(SPACE, false) && !remote(RIGHT_ALT, false));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release]);
        *state() = None;
    }

    /// docs/dictation.md §13.1: the hook never saw the finger leave the key (an elevated window or a
    /// UAC prompt took the event). Whoever goes on over a remote desktop starts a take all the same:
    /// Windows says that the key is up.
    #[test]
    fn regression_a_release_the_hook_missed_does_not_mute_a_remote_desktop() {
        let _serial = serial();
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let edges = || rx.try_iter().collect::<Vec<_>>();
        assert!(!hooked(RIGHT_ALT, true, 0, 0));
        assert_eq!(edges(), [SoloEdge::Press]);
        let remote = |vk, down| hooked(vk, down, LLKHF_INJECTED, 0);
        assert!(!remote(RIGHT_ALT, true) && remote(SPACE, true) && remote(SPACE, false) && !remote(RIGHT_ALT, false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release]);
        *state() = None;
    }

    /// docs/dictation.md §13.1: the same press seen from one side only. The hook missed the release,
    /// so the next press passed for the auto-repeat of the first one and did nothing: with 「按一下
    /// 开始，再按一下结束」 the recording went on. What follows at once is the auto-repeat.
    #[test]
    fn regression_the_press_after_a_missed_release_counts() {
        let _serial = serial();
        for flags in [0, LLKHF_INJECTED] {
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            let edges = || rx.try_iter().collect::<Vec<_>>();
            assert!(!hooked(RIGHT_ALT, true, flags, 0) && !hooked(RIGHT_ALT, true, flags, 0));
            assert_eq!(edges(), [SoloEdge::Press], "{flags:#x}: the second one is its auto-repeat");
            let earlier = Instant::now().checked_sub(AUTO_REPEAT_WITHIN).expect("the computer has run for longer");
            if let Some(HookState { listener: Listener::Trigger { pressed_at, .. }, .. }) = state().as_mut() {
                *pressed_at = Some(earlier);
            }
            assert!(!hooked(RIGHT_ALT, true, flags, 0) && !hooked(RIGHT_ALT, false, flags, 0));
            assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Release], "{flags:#x}");
        }
        *state() = None;
    }

    /// docs/dictation.md §13.1: the hook never saw the trigger go up (a UAC prompt took its key-up).
    /// The next key or click, typed into the document while the recording went on, made a shortcut
    /// of the press that was long over, and the take it had started was thrown away.
    #[test]
    fn regression_what_follows_a_missed_release_is_no_shortcut() {
        let _serial = serial();
        let click = || state().as_mut().map(|hook| hook.listener.button(None, true, SoloOrigin::Device).swallow);
        let long_ago = || {
            if let Some(HookState { listener: Listener::Trigger { pressed_at, .. }, .. }) = state().as_mut() {
                *pressed_at = Instant::now().checked_sub(AUTO_REPEAT_WITHIN);
            }
        };
        for clicked in [false, true] {
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            let edges = || rx.try_iter().collect::<Vec<_>>();
            let next = || if clicked { assert_eq!(click(), Some(false)) } else { assert!(!hooked(CHORD_VK, true, 0, 0)) };
            assert!(!hooked(RIGHT_ALT, true, 0, 0));
            long_ago();
            next();
            assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Release], "clicked: {clicked}");
            // A space after it is a space.
            assert!(!hooked(SPACE, true, 0, 0) && !hooked(SPACE, false, 0, 0));
            assert_eq!(edges(), []);

            // Held for as long, or let go of just now as far as Windows says: a shortcut.
            for finger in [true, false] {
                assert!(!hooked(RIGHT_ALT, true, 0, 0));
                if finger {
                    FINGER.store(true, Ordering::SeqCst);
                    long_ago();
                }
                next();
                assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Chorded], "clicked: {clicked}, finger: {finger}");
                assert!(!hooked(RIGHT_ALT, false, 0, 0));
                FINGER.store(false, Ordering::SeqCst);
                assert_eq!(edges(), []);
            }
            *state() = None;
        }
    }

    /// docs/dictation.md §13.1: a program that turns the trigger into another key keeps the key
    /// itself from Windows, which goes on saying that it is up, and types the other one. A finger is on
    /// it all the same: the hold ends with its release, and another key makes it a shortcut.
    #[test]
    fn regression_a_key_that_a_program_turns_into_another_is_still_held() {
        let _serial = serial();
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let edges = || rx.try_iter().collect::<Vec<_>>();
        let other = |down| hooked(RIGHT_CTRL, down, LLKHF_INJECTED, 0);
        assert!(!hooked(RIGHT_ALT, true, 0, 0) && !other(true));
        assert!(!hooked(RIGHT_ALT, true, 0, 0) && !other(true), "both repeat");
        assert!(!hooked(RIGHT_ALT, false, 0, 0) && !other(false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Release]);

        assert!(!hooked(RIGHT_ALT, true, 0, 0) && !other(true));
        assert!(!hooked(CHORD_VK, true, 0, 0) && !hooked(CHORD_VK, false, 0, 0));
        assert!(!hooked(RIGHT_ALT, false, 0, 0) && !other(false));
        assert_eq!(edges(), [SoloEdge::Press, SoloEdge::Chorded]);
        *state() = None;
    }

    /// docs/dictation.md §13.1: with the finger on the trigger, what another program types is
    /// no second key and no shortcut, and its key-up is no release. Voltip's own keys never count.
    #[test]
    fn what_is_typed_by_a_program_says_nothing_about_a_finger_on_the_trigger() {
        let _serial = serial();
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let edges = || rx.try_iter().collect::<Vec<_>>();
        let held = HeldKey::Solo(SoloKey::RightAlt);
        assert!(!hooked(RIGHT_ALT, true, 0, 0));
        FINGER.store(true, Ordering::SeqCst);
        assert_eq!(edges(), [SoloEdge::Press]);
        for (vk, extra) in [(SPACE, 0), (CHORD_VK, 0), (SPACE, OWN_MARKER), (CHORD_VK, OWN_MARKER)] {
            assert!(!hooked(vk, true, LLKHF_INJECTED, extra) && !hooked(vk, false, LLKHF_INJECTED, extra), "{vk:#x}");
        }
        assert_eq!(edges(), [], "nothing joined it");
        for extra in [0, OWN_MARKER] {
            assert!(!hooked(RIGHT_ALT, false, LLKHF_INJECTED, extra));
            assert_eq!((edges(), is_down(&held)), (vec![], None), "nobody can tell");
            // The keyboard repeats the held key.
            assert!(!hooked(RIGHT_ALT, true, 0, 0));
            assert!(is_down(&held).is_some());
        }
        assert!(!hooked(RIGHT_ALT, false, 0, 0));
        assert_eq!(edges(), [SoloEdge::Release]);
        // Voltip's own keys are no press, whoever is asked.
        assert!(!hooked(RIGHT_ALT, true, LLKHF_INJECTED, OWN_MARKER) && !hooked(RIGHT_ALT, false, LLKHF_INJECTED, OWN_MARKER));
        assert_eq!(edges(), []);
        *state() = None;
    }

    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_hooks_report_a_lone_modifier_its_chord_and_a_side_button() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("hooks");
        eprintln!("hooks installed; Right Ctrl alone");
        send(&[key(RIGHT_CTRL, false)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        send(&[key(RIGHT_CTRL, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        eprintln!("Right Ctrl + F13");
        // Right Ctrl + another key: pressed, then chorded; the mask key tapped at the press is not
        // a chord.
        send(&[key(RIGHT_CTRL, false), key(CHORD_VK, false), key(CHORD_VK, true), key(RIGHT_CTRL, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        assert_eq!(next(&rx), Some(SoloEdge::Chorded));
        assert_eq!(quiet(&rx), None);
        backend.stop();

        eprintln!("the back button");
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("hooks");
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();

        eprintln!("injected input without synthetic");
        // Voltip's own keys do not count; those of another program, a remote desktop's among them, do.
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, false).expect("hooks");
        send(&[own(RIGHT_CTRL, false), own(RIGHT_CTRL, true)]);
        assert_eq!(rx.recv_timeout(Duration::from_millis(500)).ok(), None);
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.stop();
    }

    /// docs/dictation.md §13.1: the second key says what the take is for. The space it is pressed
    /// with reaches nothing, not even when the trigger goes up first; Shift is passed on.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_a_second_key_joins_the_held_trigger_and_its_space_reaches_no_application() {
        let _serial = serial();
        let _up = LetGo(&[SPACE, RIGHT_SHIFT, RIGHT_CTRL]);
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[SoloCombo::Space, SoloCombo::RightShift], tx, true).expect("hooks");
        send(&[key(RIGHT_CTRL, false), key(SPACE, false), key(SPACE, false)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space))));
        assert_eq!(quiet(&rx), None, "its auto-repeat is not reported");
        assert!(!reached_the_system(SPACE), "the space was passed on");
        send(&[key(SPACE, true), key(RIGHT_CTRL, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));

        eprintln!("the trigger first, then the space");
        send(&[key(RIGHT_CTRL, false), key(SPACE, false), key(RIGHT_CTRL, true), key(SPACE, false)]);
        assert_eq!((next(&rx), next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space)), Some(SoloEdge::Release)));
        assert_eq!(quiet(&rx), None);
        assert!(!reached_the_system(SPACE), "the space was passed on once the trigger was up");
        send(&[key(SPACE, true)]);
        // The next space is the user's own.
        send(&[key(SPACE, false)]);
        wait_until("the next space gets through", || reached_the_system(SPACE));
        send(&[key(SPACE, true)]);
        wait_until("…and up", || !reached_the_system(SPACE));

        eprintln!("Right Ctrl + Right Shift");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_SHIFT, false)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::RightShift))));
        wait_until("Shift is passed on", || reached_the_system(RIGHT_SHIFT));
        send(&[key(RIGHT_SHIFT, true), key(RIGHT_CTRL, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();

        eprintln!("the back button with a second key");
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[SoloCombo::Space], tx, true).expect("hooks");
        send(&[xbutton(XBUTTON1, false), key(SPACE, false)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space))));
        assert!(!reached_the_system(SPACE));
        send(&[key(SPACE, true), xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        backend.stop();
    }

    /// docs/dictation.md §19: the copy of the selection lets go of the modifiers that are down, the
    /// held trigger among them. That is no release of the trigger, and the async key state, which
    /// now says up, must not end the take through the check of a missed release (§29).
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_letting_go_of_the_trigger_for_a_copy_is_no_release() {
        let _serial = serial();
        let _up = LetGo(&[RIGHT_CTRL]);
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("hooks");
        let held = HeldKey::Solo(SoloKey::RightCtrl);
        send(&[key(RIGHT_CTRL, false)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        wait_until("the trigger reads as down", || is_down(&held) == Some(true));
        send(&[own(RIGHT_CTRL, true)]);
        wait_until("nobody can tell", || is_down(&held).is_none());
        assert_eq!(quiet(&rx), None, "Voltip's own key-up is no release");
        // The keyboard repeats the held key: it reads as down again.
        send(&[key(RIGHT_CTRL, false)]);
        wait_until("the trigger reads as down again", || is_down(&held) == Some(true));
        send(&[own(RIGHT_CTRL, true)]);
        wait_until("nobody can tell", || is_down(&held).is_none());
        send(&[key(RIGHT_CTRL, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release), "the finger's own release");
        wait_until("the trigger reads as up", || is_down(&held) == Some(false));
        backend.stop();
    }

    /// docs/dictation.md §39.9: the recorder's keys are still down when the lone key's hook comes
    /// back. Their auto-repeat and their release start nothing.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_a_trigger_held_when_the_hook_starts_starts_no_take() {
        let _serial = serial();
        let _up = LetGo(&[RIGHT_CTRL]);
        send(&[key(RIGHT_CTRL, false)]);
        let held = HeldKey::Solo(SoloKey::RightCtrl);
        wait_until("the key reads as down", || is_down(&held) == Some(true));
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("hooks");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!(quiet(&rx), None);
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.stop();
    }

    /// docs/dictation.md §39.9: the recorder tells the three kinds of keys apart, and keeps the
    /// second key's space.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_hooks_record_a_lone_key_a_second_key_and_a_chord() {
        let _serial = serial();
        let _up = LetGo(&[SPACE, RIGHT_CTRL, 0xA2]);
        let (tx, rx) = mpsc::channel();
        let backend = record(&SoloCombo::ALL, tx, true).expect("hooks");
        let next = || rx.recv_timeout(Duration::from_secs(3)).ok();
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::RightCtrl }));
        // The space is still down when the first key goes up and the hook speaks.
        send(&[key(RIGHT_CTRL, false), key(SPACE, false), key(RIGHT_CTRL, true)]);
        assert_eq!(next(), Some(CapturedKeys::SoloCombo { key: SoloKey::RightCtrl, combo: SoloCombo::Space }));
        assert!(!reached_the_system(SPACE), "the space was passed on");
        send(&[key(SPACE, true)]);
        send(&[key(0xA2, false), key(CHORD_VK, false), key(CHORD_VK, true), key(0xA2, true)]);
        assert_eq!(next(), Some(CapturedKeys::Chord { hotkey: "Ctrl+F13".to_owned() }));
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!(next(), Some(CapturedKeys::Solo { key: SoloKey::MouseBack }));
        backend.stop();
    }

    /// docs/dictation.md §13.1: German types @ with AltGr, the US layout nothing. A layout this
    /// test had to load is unloaded again.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_layouts_say_whether_they_have_altgr() {
        let mut before = [null_mut(); 32];
        // SAFETY: a buffer of that many handles.
        let count = unsafe { GetKeyboardLayoutList(before.len() as i32, before.as_mut_ptr()) };
        for (name, expected) in [("00000407", true), ("00000409", false)] {
            let id: Vec<u16> = name.encode_utf16().chain([0]).collect();
            // SAFETY: a NUL-terminated layout name.
            let layout = unsafe { LoadKeyboardLayoutW(id.as_ptr(), KLF_NOTELLSHELL) };
            assert!(!layout.is_null(), "{name}");
            let has_altgr = layout_has_altgr(layout);
            assert!(!has_altgr || altgr(), "{name}: installed, whichever layout is in front");
            if !before[..count.max(0) as usize].contains(&layout) {
                // SAFETY: the handle LoadKeyboardLayoutW returned.
                unsafe { UnloadKeyboardLayout(layout) };
            }
            assert_eq!(has_altgr, expected, "{name}");
        }
        eprintln!("a layout with AltGr installed: {}", altgr());
    }

    /// docs/dictation.md §29: the system removes a slow hook without a word. Raw Input still sees
    /// the presses; three that no hook callback saw, over a second, put the hooks back, and the
    /// trigger works again. The presses are a program's, as all are on a remote desktop.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn regression_a_hook_windows_removed_silently_is_put_back() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, false).expect("hooks");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.force_unhook();
        eprintln!("hooks removed; the trigger reports nothing");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!(quiet(&rx), None, "a removed hook reports nothing");
        // Two more presses the hook does not see, the last a second after the first (the Right
        // Ctrl above): the verdict needs that time to pass, and the sleeps are that time.
        std::thread::sleep(Duration::from_millis(600));
        send(&[key(CHORD_VK, false), key(CHORD_VK, true)]);
        std::thread::sleep(Duration::from_millis(600));
        send(&[key(CHORD_VK, false), key(CHORD_VK, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered), "the watch put the hooks back");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the trigger works again");
        // The same for the mouse hook of a mouse trigger.
        backend.stop();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, false).expect("hooks");
        backend.force_unhook();
        eprintln!("mouse hook removed");
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!(quiet(&rx), None, "a removed hook reports nothing");
        std::thread::sleep(Duration::from_millis(600));
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        std::thread::sleep(Duration::from_millis(600));
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered), "the watch put the hooks back");
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the button works again");
        backend.stop();
    }

    /// docs/dictation.md §29: waking from sleep and unlocking the session put the hooks back
    /// (here the window gets the messages the system would send), and a trigger held across it
    /// starts nothing until it has gone up.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn regression_waking_and_unlocking_put_the_hook_back() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, true).expect("hooks");
        backend.notify(watch::WM_POWERBROADCAST, watch::PBT_APMRESUMEAUTOMATIC);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered));
        backend.notify(watch::WM_WTSSESSION_CHANGE, watch::WTS_SESSION_UNLOCK);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered));
        // Going to sleep is nothing.
        backend.notify(watch::WM_POWERBROADCAST, 0x0004);
        assert_eq!(quiet(&rx), None);
        // Held when the hooks come back: its auto-repeat and its release report nothing.
        send(&[key(RIGHT_CTRL, false)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        backend.notify(watch::WM_POWERBROADCAST, watch::PBT_APMRESUMESUSPEND);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered));
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!(quiet(&rx), None, "the hold across the recovery is let go");
        send(&[key(RIGHT_CTRL, false), key(RIGHT_CTRL, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        backend.stop();
    }

    /// A right-hand modifier held down the way the keyboard sends it (its scan code, and Right
    /// Ctrl's extended flag), released when dropped so a failed assertion leaves nothing held.
    struct Down(INPUT);

    impl Down {
        fn press(key: SoloKey) -> Self {
            let (vk, scan, extended) = match key {
                SoloKey::RightCtrl => (0xA3, 0x1D, true),
                SoloKey::RightShift => (0xA1, 0x36, false),
                other => panic!("{other} is not pressed by these tests"),
            };
            assert_eq!(windows_vk(key), Some(vk), "{key}");
            let input = |up: bool| {
                let flags = if extended { KEYEVENTF_EXTENDEDKEY } else { 0 } | if up { KEYEVENTF_KEYUP } else { 0 };
                INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
            };
            send(&[input(false)]);
            Self(input(true))
        }
    }

    impl Drop for Down {
        fn drop(&mut self) {
            // SAFETY: an initialised INPUT and its exact size.
            unsafe { SendInput(1, &self.0, std::mem::size_of::<INPUT>() as i32) };
        }
    }

    /// docs/dictation.md §29.4: a right-hand modifier, held as the lone key under its running
    /// hooks, reads as down through the async key state, and as up once released: Right Ctrl as
    /// the keyboard sends it (extended) and Right Shift (by its scan code). 0.3.0 read only F13 and
    /// the back button here, and on macOS 27 a held Right Option read as up, which stopped every
    /// take after half a second (2026-11-10). Right Alt and Right Win passed here too on CI, but the
    /// next step's Notepad then did not come to the front, twice (2026-11-10), for a reason not
    /// found, so they are left out.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_lone_modifiers_read_as_held() {
        let _serial = serial();
        for key in [SoloKey::RightCtrl, SoloKey::RightShift] {
            let (tx, rx) = mpsc::channel();
            let backend = start(key, &[], tx, true).expect("hooks");
            let held = HeldKey::Solo(key);
            let down = Down::press(key);
            assert_eq!(next(&rx), Some(SoloEdge::Press), "{key}");
            wait_until(&format!("{key} reads as down"), || is_down(&held) == Some(true));
            drop(down);
            assert_eq!(next(&rx), Some(SoloEdge::Release), "{key}");
            wait_until(&format!("{key} reads as up"), || is_down(&held) == Some(false));
            backend.stop();
        }
    }

    /// docs/dictation.md §29: the physical state a hold-to-talk take is checked against. The side
    /// button the hook swallows reaches neither Raw Input nor the async key state, so the hook's
    /// own record says it is held; once the hook is gone, Raw Input sees the button again. A chord
    /// key reads through the async key state.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_a_swallowed_side_button_and_a_chord_key_read_as_held() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, true).expect("hooks");
        let back = HeldKey::Solo(SoloKey::MouseBack);
        assert_eq!(is_down(&back), Some(false));
        send(&[xbutton(XBUTTON1, false)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        wait_until("the swallowed button reads as down", || is_down(&back) == Some(true));
        send(&[xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        wait_until("the button reads as up", || is_down(&back) == Some(false));
        backend.force_unhook();
        send(&[xbutton(XBUTTON1, false)]);
        wait_until("Raw Input sees the button down past the removed hook", || is_down(&back) == Some(true));
        send(&[xbutton(XBUTTON1, true)]);
        wait_until("…and up", || is_down(&back) == Some(false));
        backend.stop();
        let f13 = HeldKey::Chord("F13".to_owned());
        send(&[key(CHORD_VK, false)]);
        wait_until("F13 reads as down", || is_down(&f13) == Some(true));
        send(&[key(CHORD_VK, true)]);
        wait_until("F13 reads as up", || is_down(&f13) == Some(false));
        assert_eq!(is_down(&HeldKey::Chord("Numpad1".to_owned())), None, "a key the table does not know is not read");
    }
}

//! Windows backend of the lone-key trigger (docs/dictation.md §13.1): the low-level keyboard and
//! mouse hooks (`WH_KEYBOARD_LL`, `WH_MOUSE_LL`) on a thread of their own that pumps messages.
//!
//! - A modifier trigger is passed on to the focused application. When it goes down on its own, an
//!   unassigned key ([`WINDOWS_MASK_VK`]) is tapped, so Windows never sees a lone Alt (the menu
//!   bar), a lone Win (Start) or a lone Shift (the IME's Chinese / English switch) on release.
//!   A WebView2 host can still receive the system-menu command. Our own windows guard that one
//!   command after a lone Right Alt release ([`protect_alt_menu`]).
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
//! The trigger's own press or release that no hook callback saw ([`Called`]) counts as soon as Raw
//! Input reports it, and the press puts both hooks back: whoever presses the key once is heard, whether
//! Windows removed the hook or another program's hook did not pass the key on. Other presses that the
//! matching hook never called back for ([`HookWatch`], one per hook) put the hooks back after a while,
//! and so do waking from sleep and unlocking the session. Raw Input of
//! a device class has one target window per process, and the last registration wins: this one
//! replaces tao's, whose `DeviceEvent`s Voltip never uses, and nothing registers it again unless
//! the app calls `set_device_event_filter`, which `make lint` keeps out of the tree.
//!
//! The keyboards are registered only while another program's window is in front
//! ([`KeyboardReports`], [`follow_front`]). While one of Voltip's own is, Windows would not call the
//! keyboard hook of a process that has them registered: each key would come as a report alone, and
//! the second key's space would open the window's menu. The recorder, whose page is such a window,
//! takes tao's registration away for the same reason. What the hooks miss over Voltip's own window
//! before the registration is gone counts as elsewhere, but puts no hook back: they are there.
//!
//! For the mice Windows does it the other way round: it reports a button first and calls the hook
//! then, and reports what the hook keeps as well. Such a report waits for its call ([`Clicks`]).
//!
//! An event a low-level hook keeps (the swallowed mouse trigger) does not reach the async key state, so
//! the mouse hook records the trigger button's state itself ([`is_down`]). The async key state then says
//! whether the application in front saw the button go down, and so has to see it go up.
//!
//! The hook procedures are plain functions, so the state they need lives in one static: one hook
//! at a time: a caller stops the running [`Backend`] before it starts the next.
//! The procedures only lock it, feed the tracker and send on a channel: the system removes a
//! low-level hook whose procedure is slow. For the same reason their thread goes before the others.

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
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyboardLayout, GetKeyboardLayoutList, HKL, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VK_CONTROL,
    VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT, VkKeyScanExW,
};
use windows_sys::Win32::UI::Input::{
    GetRawInputData, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RAWKEYBOARD, RID_INPUT, RIDEV_INPUTSINK, RIDEV_REMOVE, RIM_TYPEKEYBOARD,
    RIM_TYPEMOUSE, RegisterRawInputDevices,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, CreateWindowExW, DEVICE_NOTIFY_WINDOW_HANDLE, DefWindowProcW, DestroyWindow, DispatchMessageW, EVENT_SYSTEM_FOREGROUND, GA_ROOT,
    GetAncestor, GetForegroundWindow, GetMessageTime, GetMessageW, GetWindowThreadProcessId, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, KillTimer, LLKHF_EXTENDED,
    LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE, PM_QS_INPUT, PM_REMOVE, PeekMessageW, PostThreadMessageW, RI_KEY_BREAK, RI_KEY_E0,
    RI_MOUSE_BUTTON_4_DOWN, RI_MOUSE_BUTTON_4_UP, RI_MOUSE_BUTTON_5_DOWN, RI_MOUSE_BUTTON_5_UP, RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_MIDDLE_BUTTON_DOWN,
    RI_MOUSE_MIDDLE_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN, RegisterClassW, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WINDOWS_HOOK_ID, WINEVENT_OUTOFCONTEXT, WM_INPUT, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_QUIT, WM_RBUTTONDOWN,
    WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER, WM_XBUTTONDOWN, WM_XBUTTONUP, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP, XBUTTON1, XBUTTON2,
};

use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{SC_KEYMENU, WA_INACTIVE, WM_ACTIVATE, WM_NCDESTROY, WM_SYSCOMMAND};

use crate::alt_menu::AltMenu;
use crate::watch::{self, CALL_WITHIN_MS, Called, Click, Clicks, HookWatch, KeyboardReports, Recovery, What, later, recovery_for_message};

// The constants the host-independent rules in `watch.rs` spell out themselves.
const _: () = assert!(watch::WM_POWERBROADCAST == windows_sys::Win32::UI::WindowsAndMessaging::WM_POWERBROADCAST);
const _: () = assert!(watch::WM_WTSSESSION_CHANGE == windows_sys::Win32::UI::WindowsAndMessaging::WM_WTSSESSION_CHANGE);
const _: () = assert!(watch::PBT_APMRESUMEAUTOMATIC as u32 == windows_sys::Win32::UI::WindowsAndMessaging::PBT_APMRESUMEAUTOMATIC);
const _: () = assert!(watch::PBT_APMRESUMESUSPEND as u32 == windows_sys::Win32::UI::WindowsAndMessaging::PBT_APMRESUMESUSPEND);
const _: () = assert!(watch::WTS_SESSION_UNLOCK as u32 == windows_sys::Win32::UI::WindowsAndMessaging::WTS_SESSION_UNLOCK);

/// To the hook thread itself: [`renew_keyboard_hook`], once no hook is being called.
const WM_RENEW: u32 = windows_sys::Win32::UI::WindowsAndMessaging::WM_APP + 2;

/// The [`Watcher`]'s timer: no call to the mouse hook came for the reports that wait for one.
const NO_CALL_TIMER: usize = 1;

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
        edges: Edges,
        /// [`is_down`]; the tests have no finger on a key.
        reads: fn(&HeldKey) -> Option<bool>,
        /// When the trigger last went down, its auto-repeat included.
        pressed_at: Option<Instant>,
    },
    /// The settings page's recorder.
    Recorder { recorder: KeyRecorder, tx: Sender<CapturedKeys> },
}

/// What the trigger did, told once a call to a hook or a report is dealt with.
struct Edges {
    tx: Sender<SoloEdge>,
    said: Vec<SoloEdge>,
}

impl Edges {
    fn new(tx: Sender<SoloEdge>) -> Self {
        Self { tx, said: Vec::new() }
    }

    /// The core takes a press right behind a release for the auto-repeat of a held key. When both are
    /// told at once it gets the press alone, which ends the take as well.
    fn say(&mut self, edge: SoloEdge) {
        if edge == SoloEdge::Press && matches!(self.said.last(), Some(SoloEdge::Release | SoloEdge::MissedRelease)) {
            self.said.pop();
        }
        self.said.push(edge);
    }

    fn tell(&mut self) {
        for edge in self.said.drain(..) {
            let _ = self.tx.send(edge);
        }
    }
}

/// What a hook procedure does with one event besides reporting it.
#[derive(Clone, Copy, Default)]
struct Verdict {
    /// Keep the event from the application in front.
    swallow: bool,
    /// Tap the mask key once the state is unlocked.
    mask: bool,
    /// Only an edge accepted by the trigger can arm the foreground window's Alt guard.
    edge: Option<SoloEdge>,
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
    fn fold(tracker: &mut SoloTracker, edges: &mut Edges, modifier: bool, origin: SoloOrigin, input: SoloInput) -> Verdict {
        let fold = tracker.fold_from(origin, input);
        Verdict { swallow: fold.swallow, mask: Self::said(edges, modifier, fold.edge), edge: fold.edge }
    }

    /// Tell `edge`; whether to tap the mask key. A modifier that just went down on its own, or one that
    /// joined and is passed on: it keeps Windows from acting on that key alone.
    fn said(edges: &mut Edges, modifier: bool, edge: Option<SoloEdge>) -> bool {
        if let Some(edge) = edge {
            edges.say(edge);
        }
        match edge {
            Some(SoloEdge::Press) => modifier,
            Some(SoloEdge::Joined(combo)) => combo.is_modifier(),
            _ => false,
        }
    }

    /// Another key or button than the trigger, which the application in front has already. Whether to
    /// tap the mask key.
    fn passed(&mut self, origin: SoloOrigin, input: SoloInput) -> bool {
        let Self::Trigger { tracker, edges, vk, .. } = self else { return false };
        let edge = tracker.fold_passed(origin, input);
        Self::said(edges, vk.is_some(), edge)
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
    /// trigger, which would throw away the take that its press started. Tell a missed release apart
    /// from a real one: it may end a hold, but this input must never start a recording.
    /// Not for a trigger that is a mouse button: a held one does not repeat, and nothing tells it
    /// from one that another program keeps to itself.
    fn before_another_key(&mut self, origin: SoloOrigin) {
        let Self::Trigger { key, tracker, pressed_at, .. } = &*self else { return };
        if key.is_mouse() || !tracker.hears(origin) || !self.missed_its_release(repeats_since(*pressed_at)) {
            return;
        }
        if let Self::Trigger { tracker, edges, .. } = self
            && let Some(edge) = tracker.missed_release()
        {
            edges.say(edge);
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

    /// What the key `code` going down or up is to the trigger, if anything.
    fn key_input(&self, code: u32, down: bool) -> Option<SoloInput> {
        let Self::Trigger { vk, combos, .. } = self else { return None };
        let combo = combos.iter().copied().find(|combo| u32::from(windows_combo_vk(*combo)) == code);
        match (Some(code) == *vk, combo, down) {
            (true, _, true) => Some(SoloInput::TriggerDown),
            (true, _, false) => Some(SoloInput::TriggerUp),
            (false, Some(combo), true) => Some(SoloInput::ComboDown(combo)),
            (false, Some(combo), false) => Some(SoloInput::ComboUp(combo)),
            (false, None, true) => Some(SoloInput::OtherDown),
            (false, None, false) => None,
        }
    }

    fn is_trigger_key(&self, code: u32) -> bool {
        matches!(self, Self::Trigger { vk, .. } if *vk == Some(code))
    }

    fn is_trigger_button(&self, which: Option<WindowsButton>) -> bool {
        which.is_some() && matches!(self, Self::Trigger { button, .. } if *button == which)
    }

    /// A key went down or up.
    fn key(&mut self, code: u32, down: bool, origin: SoloOrigin) -> Verdict {
        if down && self.is_trigger_key(code) {
            self.before_the_trigger(origin);
        } else if down {
            self.before_another_key(origin);
        }
        let input = self.key_input(code, down);
        match self {
            Self::Trigger { vk, tracker, edges, .. } => {
                let Some(input) = input else { return Verdict::default() };
                let trigger = Some(code) == *vk;
                if !tracker.hears(origin) {
                    // Another program let go of the trigger the finger is on.
                    if trigger && !down {
                        LET_GO.store(true, Ordering::SeqCst);
                    }
                    return Self::fold(tracker, edges, vk.is_some(), origin, input);
                }
                let mut verdict = Self::fold(tracker, edges, vk.is_some(), origin, input);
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

    /// As [`Listener::key`], for a mouse button; `None` is one that can be no trigger.
    fn button(&mut self, which: Option<WindowsButton>, down: bool, origin: SoloOrigin) -> Verdict {
        if down && self.is_trigger_button(which) {
            self.before_the_trigger(origin);
        } else if down {
            self.before_another_key(origin);
        }
        match self {
            Self::Trigger { button, tracker, edges, vk, .. } => {
                if which.is_some() && which == *button {
                    if tracker.hears(origin) {
                        BUTTON_DOWN.store(down, Ordering::SeqCst);
                        Self::fold(tracker, edges, false, origin, if down { SoloInput::TriggerDown } else { SoloInput::TriggerUp });
                    }
                    // The application never sees the trigger button.
                    return Verdict { swallow: true, ..Verdict::default() };
                }
                if down { Self::fold(tracker, edges, vk.is_some(), origin, SoloInput::OtherDown) } else { Verdict::default() }
            }
            Self::Recorder { recorder, tx } => {
                let Some(key) = which.and_then(RecordKey::windows_button) else { return Verdict::default() };
                Self::recorded(tx, if down { recorder.down(key) } else { recorder.up(&key) })
            }
        }
    }

    /// The trigger went down or up past the hook. Whether to tap the mask key.
    fn trigger_passed(&mut self, down: bool, origin: SoloOrigin) -> bool {
        // Let go of in between, though nobody said so. Windows cannot tell: it already says down of the
        // new press.
        if down
            && self.is_a_new_press()
            && let Self::Trigger { tracker, .. } = self
            && tracker.held()
        {
            *tracker = tracker.resumed(false);
        }
        match *self {
            Self::Trigger { vk: Some(vk), .. } => self.key(vk, down, origin).mask,
            Self::Trigger { button: button @ Some(_), .. } => self.button(button, down, origin).mask,
            Self::Trigger { .. } | Self::Recorder { .. } => false,
        }
    }

    /// Whether the trigger going down now is a press, not the auto-repeat of one. A button has none.
    fn is_a_new_press(&self) -> bool {
        matches!(self, Self::Trigger { key, tracker, pressed_at, .. } if !tracker.held() || key.is_mouse() || !repeats_since(*pressed_at))
    }

    fn recorded(tx: &Sender<CapturedKeys>, recorded: voltip_platform::key_recorder::Recorded) -> Verdict {
        if let Some(captured) = recorded.captured {
            let _ = tx.send(captured);
        }
        Verdict { swallow: recorded.swallow, mask: recorded.lone_modifier, edge: None }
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
    /// Raw Input against both hooks, event by event.
    called: Called,
    /// The mice's reports that wait for their call.
    clicks: Clicks,
    /// Whether Raw Input reports the keyboards as well.
    reports: KeyboardReports,
    /// [`own_window_in_front`]; the tests have no window.
    own_in_front: fn() -> bool,
    /// Whether the application in front saw the trigger go down: the async key state says so of a button,
    /// also from before the hook started, and a press that the hook keeps does not get there.
    seen: fn(SoloKey) -> bool,
}

/// What a Raw Input report asks for.
#[derive(Debug, Default)]
struct RawStep {
    /// The hooks have to be put back.
    recovery: Option<Recovery>,
    /// The hook was not called for this.
    missed: Option<Missed>,
}

/// A key or a button that went down or up past the hook.
#[derive(Clone, Copy, Debug)]
struct Missed {
    what: What,
    down: bool,
    origin: SoloOrigin,
}

impl HookState {
    fn new(listener: Listener, synthetic: bool) -> Self {
        Self {
            listener,
            synthetic,
            keys: HookWatch::new(),
            mouse: HookWatch::new(),
            called: Called::default(),
            clicks: Clicks::default(),
            reports: KeyboardReports::default(),
            own_in_front: own_window_in_front,
            seen: |key| reads_down(&HeldKey::Solo(key)) == Some(true),
        }
    }

    /// What a key is by the name that Raw Input has for it.
    fn what(&self, name: u16) -> What {
        if self.listener.is_trigger_key(u32::from(name)) { What::Trigger } else { What::Key(u32::from(name)) }
    }

    /// Keep the normal hook verdict, including the mask and the delivery of both Alt events.
    /// Remember only a genuine trigger edge. Repeated key-downs have no edge.
    fn on_key(&mut self, code: u32, down: bool, origin: SoloOrigin, foreground: impl FnOnce() -> Option<usize>) -> Verdict {
        let verdict = self.listener.key(code, down, origin);
        if self.listener.trigger() == Some(SoloKey::RightAlt) {
            if code != u32::from(VK_RMENU) {
                if down {
                    *alt_menu() = AltMenu::Idle;
                }
            } else if let Some(edge) = verdict.edge {
                let window = foreground();
                alt_menu().edge(edge, window, Instant::now());
            }
        }
        verdict
    }

    /// The mouse hook was called for a button.
    fn on_button(&mut self, which: Option<WindowsButton>, down: bool, origin: SoloOrigin) -> Verdict {
        if down && self.listener.trigger() == Some(SoloKey::RightAlt) {
            *alt_menu() = AltMenu::Idle;
        }
        let mut verdict = self.listener.button(which, down, origin);
        if !down
            && self.listener.is_trigger_button(which)
            && let Some(key) = self.listener.trigger()
        {
            // The application that saw the trigger button go down sees it go up.
            verdict.swallow = !(self.seen)(key);
        }
        verdict
    }

    /// Whether the hook was called for what Raw Input says of an event at `time`.
    fn on_raw(&mut self, event: RawEvent, time: u32) -> RawStep {
        // Over Voltip's own window Windows calls no keyboard hook until the registration of the
        // keyboards is gone: a key there is no reason to put the hooks back. If they are gone, the
        // next press over another program says so. The mice stay registered, so a click the mouse
        // hook missed there counts against it as elsewhere.
        let own_window = event.press && !event.mouse && (self.own_in_front)();
        let watch = if event.mouse { &mut self.mouse } else { &mut self.keys };
        let recovery = if event.press && !own_window { watch.on_raw(Instant::now()) } else { None };
        let (what, down) = match (event.trigger, event.key) {
            (Some(down), _) => (What::Trigger, down),
            (None, Some(key)) => (What::Key(key), event.press),
            (None, None) if event.mouse && event.press => (What::Click, true),
            (None, None) => return RawStep { recovery, missed: None },
        };
        if self.called.settle(what, down, time) || event.own {
            return RawStep { recovery, missed: None };
        }
        if event.mouse {
            self.clicks.wait(Click { what, down, time, injected: event.injected });
            return RawStep { recovery, missed: None };
        }
        // At once: what joins the trigger is the hook's again.
        let starts = (what, down) == (What::Trigger, true) && self.listener.is_a_new_press();
        if starts && own_window {
            tracing::debug!("the lone-key hook was not called over Voltip's own window; Raw Input reported the press");
        }
        let recovery = (starts && !own_window).then_some(Recovery::NotCalled).or(recovery);
        RawStep { recovery, missed: Some(Missed { what, down, origin: self.origin(event.injected) }) }
    }

    /// Fold what went past the hook. Whether to tap the mask key.
    fn catch_up(&mut self, Missed { what, down, origin }: Missed) -> bool {
        // A delayed report cannot be matched to a window that is in front now.
        if down || what == What::Trigger {
            *alt_menu() = AltMenu::Idle;
        }
        let input = match what {
            What::Trigger => {
                return self.listener.trigger_passed(down, origin);
            }
            What::Key(key) => self.listener.key_input(key, down),
            What::Click => Some(SoloInput::OtherDown),
        };
        if down {
            self.listener.before_another_key(origin);
        }
        input.is_some_and(|input| self.listener.passed(origin, input))
    }

    /// Tell what the trigger did, once every click is known for what it was.
    fn tell(&mut self) {
        if self.clicks.none_waits()
            && let Listener::Trigger { edges, .. } = &mut self.listener
        {
            edges.tell();
        }
    }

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
/// mouse hook, which swallows it, records its edges, and Raw Input those that get past the hook.
static BUTTON: AtomicU8 = AtomicU8::new(0);
static BUTTON_DOWN: AtomicBool = AtomicBool::new(false);
/// How many times the hook thread obeyed [`WM_FORCE_UNHOOK`] (the tests wait for it).
#[cfg(test)]
static FORCED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

thread_local! {
    /// The hook thread's two hooks (null when not installed).
    static HOOKS: Cell<(HHOOK, HHOOK)> = const { Cell::new((null_mut(), null_mut())) };
    /// The window that this thread's [`Watcher`] gets the reports with.
    static WATCHER: Cell<HWND> = const { Cell::new(null_mut()) };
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
    pub fn stop(self) {
        drop(self);
    }

    /// Nothing to do: the hook thread hears waking and unlocking itself (docs/dictation.md §29).
    pub fn refresh(&self) {}
}

/// Nobody hears the hooks any more: they go, whoever forgot to [`Backend::stop`] them.
impl Drop for Backend {
    fn drop(&mut self) {
        // SAFETY: plain Win32 call with a thread id this module obtained; a thread that already
        // left its loop makes it fail harmlessly.
        unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Install the hooks for `key`, which `combos` may join, on a new thread; the error names the call
/// that failed.
pub fn start(key: SoloKey, combos: &[SoloCombo], tx: Sender<SoloEdge>, synthetic: bool) -> Result<Backend, String> {
    let combos: Vec<SoloCombo> = combos.iter().copied().filter(|combo| combo.solo_key() != Some(key)).collect();
    let tracker = SoloTracker::with_combos(key, &combos);
    spawn(
        Listener::Trigger {
            key,
            vk: windows_vk(key).map(u32::from),
            button: windows_button(key),
            combos,
            tracker,
            edges: Edges::new(tx),
            reads: is_down,
            pressed_at: None,
        },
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
    if trigger.is_none() {
        // The recorder's page is in front, and tao has the keyboards registered until a lone key's
        // watcher replaces it.
        send_reports(KEYBOARDS, null_mut());
    }
    // Every key and click on the computer waits for this thread, and Windows removes a hook that lets
    // them wait. It must not queue behind a busy program, which it does below the normal priority: Task
    // Scheduler starts programs there.
    // SAFETY: the calling thread's own handle, and a priority the call accepts.
    if unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) } == 0 {
        tracing::warn!(key = %key, error = %std::io::Error::last_os_error(), "the lone-key hook's thread keeps its priority");
    }
    *state() = Some(HookState::new(listener, synthetic));
    LET_GO.store(false, Ordering::SeqCst);
    BUTTON_DOWN.store(false, Ordering::SeqCst);
    BUTTON.store(button_id(trigger.and_then(windows_button)), Ordering::SeqCst);
    if let Err(e) = install(keyboard) {
        BUTTON.store(0, Ordering::SeqCst);
        *state() = None;
        let _ = ready.send(Err(e));
        return;
    }
    // Read now that no release can go past the hooks: a key that is up again is not held.
    if let Some(key) = trigger
        && reads_down(&HeldKey::Solo(key)) == Some(true)
        && let Some(HookState { listener: Listener::Trigger { tracker, pressed_at, .. }, .. }) = state().as_mut()
    {
        resume(tracker, pressed_at, true);
    }
    // Without the window the hooks still work; only their removal goes unnoticed. The recorder does
    // without: it runs for seconds, with the user looking.
    let window = trigger.and_then(|_| {
        Watcher::open(keyboard)
            .map_err(|e| tracing::warn!(key = %key, error = %e, "the lone-key hook's watch window is missing; a hook that is not called is not put back"))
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
        if msg.hwnd.is_null() && msg.message == WM_RENEW {
            renew_keyboard_hook();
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
    *alt_menu() = AltMenu::Idle;
    let (keyboard, mouse) = HOOKS.with(|hooks| hooks.replace((null_mut(), null_mut())));
    unhook(keyboard);
    unhook(mouse);
}

/// Set the keyboard hook anew, before the one there goes. Over Voltip's own window no report tells of
/// a hook that Windows removed, so the time there starts with one that is called. There is no moment
/// without a hook, so nobody hears of it and a hold goes on.
fn renew_keyboard_hook() {
    let (old, mouse) = HOOKS.get();
    if old.is_null() {
        return;
    }
    // SAFETY: a null module name asks for the executable's own handle, which stays valid;
    // `keyboard_proc` has the HOOKPROC signature and lives for the whole program.
    let new = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), GetModuleHandleW(std::ptr::null()), 0) };
    if new.is_null() {
        tracing::warn!(error = %std::io::Error::last_os_error(), "the keyboard hook was not set anew; the one there stays");
        return;
    }
    HOOKS.set((new, mouse));
    unhook(old);
}

fn unhook(hook: HHOOK) {
    if !hook.is_null() {
        // SAFETY: a handle SetWindowsHookExW returned on this thread, unhooked once.
        unsafe { UnhookWindowsHookEx(hook) };
    }
}

/// The hooks start or come back with the trigger `down` or not, and nobody saw it go there: no edge,
/// and its auto-repeat is no press ([`SoloTracker::resumed`]).
fn resume(tracker: &mut SoloTracker, pressed_at: &mut Option<Instant>, down: bool) {
    *tracker = tracker.resumed(down);
    *pressed_at = down.then(Instant::now);
}

/// Put the hooks back (docs/dictation.md §29) and report it. `missed_by` names the hook that was not
/// called, for the log. When Windows refuses, [`SoloEdge::Lost`] says so; the watch keeps counting and the next
/// verdict, wake or unlock tries again.
fn put_back(recovery: Recovery, missed_by: &'static str) {
    #[cfg(test)]
    if tests::leaves_the_hooks() {
        return;
    }
    let Some((Some(key), keyboard)) = state().as_ref().map(|hook| (hook.listener.trigger(), hook.listener.needs_keyboard())) else { return };
    uninstall();
    let installed = install(keyboard);
    LET_GO.store(false, Ordering::SeqCst);
    let down = is_down(&HeldKey::Solo(key)).unwrap_or(false);
    let mut guard = state();
    let Some(hook) = guard.as_mut() else { return };
    hook.keys.on_reinstall();
    hook.mouse.on_reinstall();
    let Listener::Trigger { tracker, edges, pressed_at, .. } = &mut hook.listener else { return };
    match installed {
        Ok(()) => {
            // Raw Input went on reporting the keys while there was no hook, so what it said holds.
            // Asleep or locked nobody did.
            if recovery == Recovery::NotCalled {
                tracing::warn!(key = %key, why = recovery.as_str(), hook = missed_by, held = down, "lone-key hooks put back");
            } else {
                resume(tracker, pressed_at, down);
                tracing::info!(key = %key, why = recovery.as_str(), hook = missed_by, held = down, "lone-key hooks put back");
            }
            let _ = edges.tx.send(SoloEdge::Recovered);
        }
        Err(e) => {
            tracing::warn!(key = %key, why = recovery.as_str(), hook = missed_by, error = %e, "lone-key hooks could not be put back");
            let _ = edges.tx.send(SoloEdge::Lost(SoloLoss::Hook));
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
        let down = match wparam as u32 {
            WM_KEYDOWN | WM_SYSKEYDOWN => Some(true),
            WM_KEYUP | WM_SYSKEYUP => Some(false),
            _ => None,
        };
        // Raw Input names some keys that a program sends differently, so they wait under that name.
        let what = state().as_ref().map(|hook| hook.what(reported_vk(info)));
        let late = what.zip(down).is_some_and(|(what, down)| read_reports_until(WH_KEYBOARD_LL, what, down, info.time));
        no_call_came(clicks_without_a_call(Some(info.time)), Some(WH_KEYBOARD_LL));
        let mut verdict = Verdict::default();
        if let Some((hook, what)) = state().as_mut().zip(what) {
            // The hook is there: whatever Raw Input reported before this says nothing.
            hook.keys.on_hook();
            if info.dwExtraInfo == OWN_MARKER {
                if down == Some(false) {
                    hook.listener.own_key_up(info.vkCode);
                }
            // The mask key is ours too: never a chord.
            } else if let Some(down) = down
                && !late
                && info.vkCode != u32::from(WINDOWS_MASK_VK)
                && !windows_altgr_ctrl(info.vkCode, info.scanCode)
            {
                verdict = hook.on_key(info.vkCode, down, hook.origin(info.flags & LLKHF_INJECTED != 0), lone_alt_window);
            }
            // Raw Input does not report what a hook keeps.
            if let Some(down) = down
                && !late
                && !verdict.swallow
            {
                if hook.reports.on() {
                    hook.called.awaits_report(what, down, info.time);
                } else {
                    hook.called.stands_alone(what, down, info.time);
                }
            }
            hook.tell();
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
        let event = event.filter(|_| info.dwExtraInfo != OWN_MARKER).and_then(|(button, down)| {
            let trigger = state().as_ref()?.listener.is_trigger_button(button);
            Some((if trigger { What::Trigger } else { What::Click }, button, down))
        });
        let mut answer = None;
        if let Some((what, _, down)) = event {
            read_reports_until(WH_MOUSE_LL, what, down, info.time);
            answer = state().as_mut().map(|hook| hook.clicks.answer(what, down, info.time));
        }
        // The hook is called: whatever it missed before, it is there.
        let missed = match &mut answer {
            Some(answer) => std::mem::take(&mut answer.missed),
            None => clicks_without_a_call(Some(info.time)),
        };
        no_call_came(missed, Some(WH_MOUSE_LL));
        let (reported, late) = answer.map_or((false, false), |answer| (answer.reported, answer.late));
        if let Some(hook) = state().as_mut() {
            // Every move calls back: a live mouse hook is never put back.
            hook.mouse.on_hook();
            let mut swallow = false;
            if let Some((what, button, down)) = event
                && !late
            {
                // A modifier's press never comes from here, so there is no mask key to tap.
                swallow = hook.on_button(button, down, hook.origin(info.flags & LLMHF_INJECTED != 0)).swallow;
                if !reported {
                    hook.called.awaits_report(what, down, info.time);
                }
            }
            hook.tell();
            if swallow {
                return 1;
            }
        }
    }
    // SAFETY: passes the event on unchanged.
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

/// The hook thread's hidden window: Raw Input of the devices the hooks watch, the window that comes
/// to the front, the power and the session notifications. Dropping it unregisters all four.
struct Watcher {
    hwnd: HWND,
    power: HPOWERNOTIFY,
    session: bool,
    /// The mice are registered. [`HookState::reports`] says so of the keyboards.
    mice: bool,
    /// Calls [`front_changed`]; null without a keyboard hook.
    front: HWINEVENTHOOK,
}

/// The devices of the generic desktop page that the hooks watch, by their usage.
const MICE: u16 = 0x02;
const KEYBOARDS: u16 = 0x06;

/// Have Raw Input send the reports of all `devices` to `target`, in the background as well; null takes
/// them away from whatever window of this process has them.
fn send_reports(devices: u16, target: HWND) -> bool {
    let flags = if target.is_null() { RIDEV_REMOVE } else { RIDEV_INPUTSINK };
    let device = RAWINPUTDEVICE { usUsagePage: 0x01, usUsage: devices, dwFlags: flags, hwndTarget: target };
    // SAFETY: an initialised RAWINPUTDEVICE and its exact size.
    unsafe { RegisterRawInputDevices(&raw const device, 1, std::mem::size_of::<RAWINPUTDEVICE>() as u32) != 0 }
}

/// Register the keyboards with this thread's window, or take the registration away; whether Windows
/// does as asked now. Taking away what is not there fails.
fn register_keyboards(on: bool) -> bool {
    let done = send_reports(KEYBOARDS, if on { WATCHER.get() } else { null_mut() });
    if on && !done {
        tracing::warn!(error = %std::io::Error::last_os_error(), "RegisterRawInputDevices failed; a key that the lone-key hook misses goes unnoticed");
    }
    done || !on
}

const _: () = assert!(crate::alt_menu::SC_KEYMENU == SC_KEYMENU as usize);

// The window procedure must never wait for STATE, or call back into the hook. Neither thread
// makes any Win32 calls while holding this separate, short-lived lock.
fn alt_menu() -> MutexGuard<'static, AltMenu> {
    static MENU: Mutex<AltMenu> = Mutex::new(AltMenu::Idle);
    MENU.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Install on the thread owning a Voltip top-level window. Windows identifies a subclass by the
/// procedure and its id together. No window data or Rust reference is handed to the OS.
pub fn protect_alt_menu(window: isize) -> bool {
    let window = window as HWND;
    // SAFETY: only the owning thread may install the subclass. Stale handles return a zero thread
    // id. The callback has SUBCLASSPROC's signature and lives for the lifetime of this executable.
    unsafe {
        !window.is_null() && GetWindowThreadProcessId(window, null_mut()) == GetCurrentThreadId() && SetWindowSubclass(window, Some(alt_syscommand), 1, 0) != 0
    }
}

unsafe extern "system" fn alt_syscommand(window: HWND, msg: u32, w: WPARAM, l: LPARAM, id: usize, _data: usize) -> LRESULT {
    match msg {
        WM_SYSCOMMAND if alt_menu().consume(window as usize, w, l, Instant::now()) => {
            tracing::debug!("suppressed the window menu after a lone dictation trigger");
            return 0;
        }
        WM_ACTIVATE if w & 0xffff == WA_INACTIVE as usize => alt_menu().leave(window as usize),
        WM_NCDESTROY => {
            alt_menu().leave(window as usize);
            // SAFETY: this is the callback and id registered on this same window and thread.
            unsafe { RemoveWindowSubclass(window, Some(alt_syscommand), id) };
        }
        _ => {}
    }
    // SAFETY: pass every other message along the subclass chain with its original arguments.
    unsafe { DefSubclassProc(window, msg, w, l) }
}

fn lone_alt_window() -> Option<usize> {
    let window = own_foreground()?;
    // A modifier held before the trigger (including AltGr's Ctrl) never joins it as a new key.
    // SAFETY: GetAsyncKeyState takes only a virtual-key code. The high bit means held.
    let held = |key| unsafe { GetAsyncKeyState(i32::from(key)) < 0 };
    (![VK_CONTROL, VK_SHIFT, VK_LMENU, VK_LWIN, VK_RWIN].into_iter().any(held)).then_some(window)
}

/// Whether the window in front is Voltip's own. `GetForegroundWindow` can name a window of the WebView2
/// runtime inside it, so the top-level window counts.
fn own_window_in_front() -> bool {
    own_foreground().is_some()
}

fn own_foreground() -> Option<usize> {
    let mut process = 0;
    // SAFETY: plain Win32 calls; a null or stale window makes them return null and 0, and `process` is
    // a valid out-pointer.
    unsafe {
        let front = GetForegroundWindow();
        let root = GetAncestor(front, GA_ROOT);
        let window = if root.is_null() { front } else { root };
        GetWindowThreadProcessId(window, &raw mut process);
        (process != 0 && process == GetCurrentProcessId()).then_some(window as usize)
    }
}

/// The hook starts, or another window has come to the front: have the keyboards registered only while that
/// is another program's ([`KeyboardReports`]). `register` asks Windows. The reports that wait in the
/// thread's queue stay there and are read in their turn, whatever becomes of the registration. What
/// was done: registered or not, nothing without a change.
fn follow_front(register: impl FnOnce(bool) -> bool) -> Option<bool> {
    let on = state().as_ref().and_then(|hook| hook.reports.wanted((hook.own_in_front)()))?;
    if !register(on) {
        return None;
    }
    if let Some(hook) = state().as_mut() {
        hook.reports.now(on);
        if !on {
            hook.called.reports_end();
        }
    }
    let front = if on { "another program's window" } else { "Voltip's own window" };
    tracing::debug!(registered = on, "Raw Input of the keyboards, with {front} in front");
    Some(on)
}

/// Windows calls this for the window that came to the front whenever the thread asks for a message, in the
/// middle of [`next_report`] too, where nothing of the state is locked. A hook may be running then, so
/// the new one waits for the thread's loop.
unsafe extern "system" fn front_changed(_hook: HWINEVENTHOOK, _event: u32, _window: HWND, _object: i32, _child: i32, _thread: u32, _time: u32) {
    if follow_front(register_keyboards) == Some(false) {
        // SAFETY: this thread's own id and a message without pointers.
        unsafe { PostThreadMessageW(GetCurrentThreadId(), WM_RENEW, 0, 0) };
    }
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
        let mut watcher = Self { hwnd, power: 0, session: false, mice: send_reports(MICE, hwnd), front: null_mut() };
        if !watcher.mice {
            tracing::warn!(error = %std::io::Error::last_os_error(), "RegisterRawInputDevices failed; a click that the lone-key hook misses goes unnoticed");
        }
        WATCHER.set(hwnd);
        if keyboard {
            // SAFETY: an out-of-context hook on every process and thread, whose callback this thread's
            // message loop calls; it is removed on drop.
            watcher.front =
                unsafe { SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, null_mut(), Some(front_changed), 0, 0, WINEVENT_OUTOFCONTEXT) };
            if watcher.front.is_null() {
                tracing::warn!(error = %std::io::Error::last_os_error(), "SetWinEventHook failed; Raw Input of the keyboards stays as the hook starts with it");
            }
            // Which window comes next is heard from now on. The hooks were set a moment ago.
            follow_front(register_keyboards);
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
        if !self.front.is_null() {
            // SAFETY: the handle SetWinEventHook returned on this thread, removed once.
            unsafe { UnhookWinEvent(self.front) };
        }
        if state().as_ref().is_some_and(|hook| hook.reports.on()) {
            send_reports(KEYBOARDS, null_mut());
        }
        if self.mice {
            send_reports(MICE, null_mut());
        }
        WATCHER.set(null_mut());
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

/// The report behind a `WM_INPUT`; `None` when there is none.
fn read_raw(handle: HRAWINPUT) -> Option<RAWINPUT> {
    let mut input = RAWINPUT::default();
    let mut size = std::mem::size_of::<RAWINPUT>() as u32;
    // SAFETY: a writable RAWINPUT-sized buffer and its size; keyboards and mice fit in it.
    let read = unsafe { GetRawInputData(handle, RID_INPUT, (&raw mut input).cast(), &raw mut size, std::mem::size_of::<RAWINPUTHEADER>() as u32) };
    (read != u32::MAX && read != 0).then_some(input)
}

/// One Raw Input report of a key or a button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RawEvent {
    /// A mouse button, not a key: the mouse hook's watch counts it.
    mouse: bool,
    /// Something went down, whoever sent it.
    press: bool,
    /// The trigger went down or up.
    trigger: Option<bool>,
    /// The key, unless it says nothing in the hook either.
    key: Option<u32>,
    /// A program sent it: Windows names no device.
    injected: bool,
    /// Voltip sent it, which says nothing about the trigger, as in the hook.
    own: bool,
}

/// The key of a keyboard's report by the name the hook has for it.
fn raw_vk(keyboard: &RAWKEYBOARD) -> u16 {
    with_side(keyboard.VKey, keyboard.MakeCode, u32::from(keyboard.Flags) & RI_KEY_E0 != 0)
}

/// The name [`raw_vk`] will have for a key that the hook was called for. A program can send the left
/// Alt key with the flag of the right one: the hook calls it the left one and Raw Input just Alt.
fn reported_vk(info: &KBDLLHOOKSTRUCT) -> u16 {
    let vk = match info.vkCode as u16 {
        VK_LSHIFT | VK_RSHIFT => VK_SHIFT,
        VK_LCONTROL | VK_RCONTROL => VK_CONTROL,
        VK_LMENU | VK_RMENU => VK_MENU,
        vk => vk,
    };
    with_side(vk, info.scanCode as u16, info.flags & LLKHF_EXTENDED != 0)
}

/// Raw Input leaves the side of Shift, Ctrl and Alt to the scan code and the flag of the extended keys.
/// Programs that raise a window send an Alt key with that flag and the scan code of no Alt key: not the
/// right one.
const fn with_side(vk: u16, scan: u16, extended: bool) -> u16 {
    match vk {
        VK_SHIFT if scan == RIGHT_SHIFT_SCAN => VK_RSHIFT,
        VK_SHIFT => VK_LSHIFT,
        VK_CONTROL if extended && scan == CTRL_SCAN => VK_RCONTROL,
        VK_CONTROL => VK_LCONTROL,
        VK_MENU if extended && scan == ALT_SCAN => VK_RMENU,
        VK_MENU => VK_LMENU,
        vk => vk,
    }
}

/// The scan codes of the right Shift key, and of both Ctrl and both Alt keys.
const RIGHT_SHIFT_SCAN: u16 = 0x36;
const CTRL_SCAN: u16 = 0x1D;
const ALT_SCAN: u16 = 0x38;

/// Whether a keyboard's report of the key `vk` says nothing beside the `trigger`: the mask key, the part
/// of a longer code that is no key, and the left Ctrl that Windows makes up in front of AltGr, which
/// looks like a real one here and comes again with every auto-repeat.
fn no_other_key(vk: u16, trigger: Option<u32>) -> bool {
    vk == WINDOWS_MASK_VK || vk >= 0xFF || (vk == VK_LCONTROL && trigger == Some(u32::from(VK_RMENU)))
}

/// What `input` says about the keys, for a trigger that is the key `vk` or the button of [`BUTTON`];
/// `None` when nothing went down or up.
fn raw_event(input: &RAWINPUT, vk: Option<u32>) -> Option<RawEvent> {
    let injected = input.header.hDevice.is_null();
    match input.header.dwType {
        RIM_TYPEKEYBOARD => {
            // SAFETY: the header says this report is a keyboard's.
            let keyboard = unsafe { input.data.keyboard };
            let press = u32::from(keyboard.Flags) & RI_KEY_BREAK == 0;
            let code = raw_vk(&keyboard);
            Some(RawEvent {
                mouse: false,
                press,
                trigger: (vk == Some(u32::from(code))).then_some(press),
                key: (!no_other_key(code, vk)).then_some(u32::from(code)),
                injected,
                own: keyboard.ExtraInformation == OWN_INPUT,
            })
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
            let trigger = match (flags & down_flag != 0, flags & up_flag != 0) {
                (true, _) => Some(true),
                (false, true) => Some(false),
                (false, false) => None,
            };
            let any_down =
                RI_MOUSE_LEFT_BUTTON_DOWN | RI_MOUSE_RIGHT_BUTTON_DOWN | RI_MOUSE_MIDDLE_BUTTON_DOWN | RI_MOUSE_BUTTON_4_DOWN | RI_MOUSE_BUTTON_5_DOWN;
            let press = flags & any_down != 0;
            // SAFETY: as above.
            let own = unsafe { input.data.mouse.ulExtraInformation } == OWN_INPUT;
            (press || trigger.is_some()).then_some(RawEvent { mouse: true, press, trigger, key: None, injected, own })
        }
        _ => None,
    }
}

/// Raw Input's next report in this thread's queue, unless its event came after `until`.
fn next_report(until: Option<u32>) -> Option<(RAWINPUT, u32)> {
    #[cfg(test)]
    if let Some(report) = tests::queued(until) {
        return Some(report);
    }
    // Input only: a call to a hook that waits must not come in between.
    let peek = |remove| {
        let mut msg = MSG::default();
        // SAFETY: a writable MSG; a null window stands for every window of this thread.
        (unsafe { PeekMessageW(&raw mut msg, null_mut(), WM_INPUT, WM_INPUT, remove | PM_QS_INPUT) } != 0).then_some(msg)
    };
    loop {
        let first = peek(PM_NOREMOVE)?;
        if until.is_some_and(|until| later(first.time, until)) {
            return None;
        }
        let msg = peek(PM_REMOVE)?;
        let input = read_raw(msg.lParam as HRAWINPUT);
        // SAFETY: a message taken from the queue; the default path cleans up after it.
        unsafe { DefWindowProcW(msg.hwnd, msg.message, msg.wParam, msg.lParam) };
        if let Some(input) = input {
            return Some((input, msg.time));
        }
    }
}

/// The hook `calling` is called for `what` going `down` or up at `time`. A call overtakes the reports
/// that wait in this thread's queue: Windows makes the call as soon as the thread asks for a message.
/// So read them first, up to the one of the event itself, and everything is folded in the order of the
/// events. Whether that one says that the event went past the hook: Windows had stopped waiting for this
/// call, and the application in front has it. The report of a click is there in any case ([`Clicks`]).
fn read_reports_until(calling: WINDOWS_HOOK_ID, what: What, down: bool, time: u32) -> bool {
    let own_waits = || state().as_ref().is_some_and(|hook| hook.clicks.waits(what, down, time));
    while !own_waits()
        && let Some((input, at)) = next_report(Some(time))
    {
        if raw_input(&input, at, Some(calling)) == Some((what, down)) && at == time {
            return true;
        }
    }
    false
}

/// The log's name for the hook that a report is held against.
const fn hook_name(mouse: bool) -> &'static str {
    if mouse { "mouse" } else { "keyboard" }
}

/// Fold one Raw Input report, whose message is stamped `time`: put the hooks back if they are not called,
/// unless it is the one that is `calling`, and do for the trigger what they would have done. What went
/// past the hook, if this did. A click is not folded yet: it waits for its call.
fn raw_input(input: &RAWINPUT, time: u32, calling: Option<WINDOWS_HOOK_ID>) -> Option<(What, bool)> {
    let vk = if let Listener::Trigger { vk, .. } = &state().as_ref()?.listener { *vk } else { None };
    let event = raw_event(input, vk)?;
    // Windows is done with the clicks before this: no call is coming for them.
    no_call_came(clicks_without_a_call(None), calling);
    let RawStep { recovery, missed } = state().as_mut()?.on_raw(event, time);
    if event.mouse && state().as_ref().is_some_and(|hook| !hook.clicks.none_waits()) {
        set_no_call_timer();
    }
    if let Some(recovery) = recovery {
        put_back_unless(calling, recovery, event.mouse);
    }
    let missed = missed?;
    catch_up(missed);
    Some((missed.what, missed.down))
}

/// Put the hooks back, unless the one that was not called is `calling` now: it is there.
fn put_back_unless(calling: Option<WINDOWS_HOOK_ID>, recovery: Recovery, mouse: bool) {
    if calling != Some(if mouse { WH_MOUSE_LL } else { WH_KEYBOARD_LL }) {
        put_back(recovery, hook_name(mouse));
    }
}

/// Do for the trigger what the hook would have done with what went past it.
fn catch_up(missed: Missed) {
    // The key itself is through already; the mask key still keeps its release from being a lone one.
    let mask = state().as_mut().is_some_and(|hook| hook.catch_up(missed));
    if mask {
        send_mask_key();
    }
}

/// The clicks reported up to `until` that still wait for their call, which is not coming any more.
fn clicks_without_a_call(until: Option<u32>) -> Vec<Click> {
    let mut guard = state();
    let Some(clicks) = guard.as_mut().map(|hook| &mut hook.clicks) else { return Vec::new() };
    match until {
        Some(until) => clicks.before(until),
        None => clicks.all(),
    }
}

/// The mouse hook was not called for these `clicks`: as [`raw_input`] for a key that went past the
/// keyboard hook, while `calling` is called.
fn no_call_came(clicks: Vec<Click>, calling: Option<WINDOWS_HOOK_ID>) {
    for Click { what, down, injected, .. } in clicks {
        if (what, down) == (What::Trigger, true) {
            put_back_unless(calling, Recovery::NotCalled, true);
        }
        let Some(origin) = state().as_ref().map(|hook| hook.origin(injected)) else { return };
        catch_up(Missed { what, down, origin });
    }
}

/// The clicks reported last wait [`CALL_WITHIN_MS`] for their call, if nothing else tells before.
fn set_no_call_timer() {
    let window = WATCHER.get();
    if !window.is_null() {
        // SAFETY: this thread's own window; setting its timer again starts the wait anew.
        unsafe { SetTimer(window, NO_CALL_TIMER, CALL_WITHIN_MS, None) };
    }
}

/// Nothing came behind the last click, and no call for it.
fn no_call_in_time() {
    no_call_came(clicks_without_a_call(None), None);
    if let Some(hook) = state().as_mut() {
        hook.tell();
    }
}

/// Fold a report that this thread got around to, and tell what it said. One that the hook missed may
/// have others behind it, which are told with it ([`Edges::say`]).
fn reported(input: &RAWINPUT, time: u32) {
    if raw_input(input, time, None).is_some() {
        while let Some((input, at)) = next_report(None) {
            raw_input(&input, at, None);
        }
    }
    if let Some(hook) = state().as_mut() {
        hook.tell();
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if message == WM_INPUT {
        if let Some(input) = read_raw(lparam as HRAWINPUT) {
            // SAFETY: no arguments; the time of the message this thread is handling.
            reported(&input, unsafe { GetMessageTime() } as u32);
        }
    } else if message == WM_TIMER && wparam == NO_CALL_TIMER {
        // SAFETY: the timer of this window. Windows sends it only with nothing else to hand over.
        unsafe { KillTimer(hwnd, NO_CALL_TIMER) };
        no_call_in_time();
        return 0;
    } else if let Some(recovery) = recovery_for_message(message, wparam) {
        put_back(recovery, "both");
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
    reads_down(key)
}

/// Whether Windows says that `key` is down.
fn reads_down(key: &HeldKey) -> Option<bool> {
    let vk = held_key::windows_vk(key)?;
    // SAFETY: plain Win32 call with a virtual-key code.
    Some(unsafe { GetAsyncKeyState(i32::from(vk)) } as u16 & 0x8000 != 0)
}

/// The `real_…` and the other `#[ignore]`d tests set real hooks: they need an interactive desktop
/// session, where SendInput reaches them. The rest hand the procedures their events and run anywhere.
/// CI runs all of them in the `hooks-windows` job; by hand:
/// `cargo test -p voltip-hooks --lib -- --include-ignored --test-threads=1 --nocapture`.
#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use std::cell::RefCell;
    use std::collections::VecDeque;

    use windows_sys::Win32::Foundation::{CloseHandle, RECT};
    use windows_sys::Win32::System::Threading::{GetThreadPriority, OpenThread, THREAD_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::Input::GetRegisteredRawInputDevices;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT_MOUSE, KEYEVENTF_EXTENDEDKEY, KLF_NOTELLSHELL, LoadKeyboardLayoutW, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP,
        MOUSEINPUT, UnloadKeyboardLayout, VK_XBUTTON1,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetShellWindow, GetWindowRect, PostMessageW, SW_HIDE, SW_SHOW, SetCursorPos, SetForegroundWindow, ShowWindow, WM_MOUSEMOVE, WS_EX_TOPMOST,
        WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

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
        mouse(if up { MOUSEEVENTF_XUP } else { MOUSEEVENTF_XDOWN }, which)
    }

    fn mouse(flags: u32, which: u16) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: u32::from(which), dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        }
    }

    fn send(inputs: &[INPUT]) {
        // SAFETY: initialised INPUT values and their exact size.
        let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
        assert_eq!(sent as usize, inputs.len(), "SendInput needs an unlocked interactive desktop");
    }

    /// Right Ctrl as a keyboard sends it, marked `extra`: Raw Input tells the two Ctrl keys apart by
    /// the extended flag.
    fn right_ctrl(up: bool, extra: usize) -> INPUT {
        let mut input = key(RIGHT_CTRL, up);
        // SAFETY: `key` built a keyboard event.
        let ki = unsafe { &mut input.Anonymous.ki };
        ki.wScan = 0x1D;
        ki.dwFlags |= KEYEVENTF_EXTENDEDKEY;
        ki.dwExtraInfo = extra;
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
    /// Whether a window of Voltip's own is in front ([`listening`]).
    static OWN_WINDOW: AtomicBool = AtomicBool::new(false);
    /// Whether the application in front saw the trigger button go down and not up again ([`listening`]).
    static SEEN: AtomicBool = AtomicBool::new(false);

    thread_local! {
        /// No hook is put back on this thread ([`read_next`]).
        static LEAVES_THE_HOOKS: Cell<bool> = const { Cell::new(false) };
    }

    pub(super) fn leaves_the_hooks() -> bool {
        LEAVES_THE_HOOKS.get()
    }

    /// The thread hears that another window came to the front, Voltip's `own` or another program's. What
    /// it asks Windows for: to register the keyboards or to take the registration away.
    fn comes_to_the_front(own: bool) -> Option<bool> {
        OWN_WINDOW.store(own, Ordering::SeqCst);
        let mut asked = None;
        follow_front(|on| {
            asked = Some(on);
            true
        });
        asked
    }

    /// Hand the keyboard hook's procedure one event the way Windows does; whether it kept it. No
    /// desktop takes part, so these tests run anywhere.
    fn hooked(vk: u16, down: bool, flags: u32, extra: usize) -> bool {
        hooked_at(vk, down, flags, extra, 0)
    }

    /// As [`hooked`], for an event of the time `time`.
    fn hooked_at(vk: u16, down: bool, flags: u32, extra: usize, time: u32) -> bool {
        let (scan, extended) = match vk {
            RIGHT_ALT => (0x38, LLKHF_EXTENDED),
            RIGHT_CTRL => (0x1D, LLKHF_EXTENDED),
            _ => (0, 0),
        };
        let info = KBDLLHOOKSTRUCT { vkCode: u32::from(vk), scanCode: scan, flags: flags | extended, time, dwExtraInfo: extra };
        let message = if down { WM_SYSKEYDOWN } else { WM_KEYUP };
        // SAFETY: the arguments of a low-level keyboard hook, the event alive for the call.
        unsafe { keyboard_proc(HC_ACTION as i32, message as WPARAM, &raw const info as LPARAM) == 1 }
    }

    /// The back button goes down or up as Windows does it: Raw Input reports it, and the mouse hook is
    /// called for it. Whether the hook kept it.
    fn back_hooked(down: bool, time: u32) -> bool {
        back_event(down, false, time)
    }

    fn back_event(down: bool, injected: bool, time: u32) -> bool {
        waiting(|| back_reported_by(down, !injected, time));
        back_called(down, injected, time)
    }

    /// The call alone. What the hook does not keep reaches the application in front.
    fn back_called(down: bool, injected: bool, time: u32) -> bool {
        let kept = mouse_called(if down { WM_XBUTTONDOWN } else { WM_XBUTTONUP }, XBUTTON1, injected, time);
        if !kept {
            SEEN.store(down, Ordering::SeqCst);
        }
        kept
    }

    /// The back button goes down or up past the hook: the report alone, and the application has it.
    fn back_missed(down: bool, time: u32) {
        SEEN.store(down, Ordering::SeqCst);
        back_reported_by(down, true, time);
    }

    /// The mouse hook is called with `message` about `button` (0 but for the side buttons); whether it
    /// kept the event.
    fn mouse_called(message: u32, button: u16, injected: bool, time: u32) -> bool {
        let flags = if injected { LLMHF_INJECTED } else { 0 };
        let info = MSLLHOOKSTRUCT { mouseData: u32::from(button) << 16, flags, time, ..MSLLHOOKSTRUCT::default() };
        // SAFETY: the arguments of a low-level mouse hook, the event alive for the call.
        unsafe { mouse_proc(HC_ACTION as i32, message as WPARAM, &raw const info as LPARAM) == 1 }
    }

    /// The mouse hook is called for a move.
    fn mouse_moved(time: u32) {
        let info = MSLLHOOKSTRUCT { time, ..MSLLHOOKSTRUCT::default() };
        // SAFETY: the arguments of a low-level mouse hook, the event alive for the call.
        unsafe { mouse_proc(HC_ACTION as i32, WM_MOUSEMOVE as WPARAM, &raw const info as LPARAM) };
    }

    /// What Raw Input reports about the back button.
    fn back_reported_by(down: bool, by_device: bool, time: u32) {
        button_reported_by(if down { RI_MOUSE_BUTTON_4_DOWN } else { RI_MOUSE_BUTTON_4_UP }, by_device, time);
    }

    fn button_reported(flags: u32, time: u32) {
        button_reported_by(flags, true, time);
    }

    fn button_reported_by(flags: u32, by_device: bool, time: u32) {
        let mut input = RAWINPUT::default();
        input.header.dwType = RIM_TYPEMOUSE;
        input.header.hDevice = if by_device { std::ptr::without_provenance_mut(1) } else { null_mut() };
        input.data.mouse.Anonymous.Anonymous.usButtonFlags = flags as u16;
        arrives(input, time);
    }

    thread_local! {
        /// Reports in the thread's queue, and whether the next ones stay there ([`waiting`]).
        static QUEUE: RefCell<VecDeque<(RAWINPUT, u32)>> = const { RefCell::new(VecDeque::new()) };
        static WAITS: Cell<bool> = const { Cell::new(false) };
    }

    /// [`next_report`] of [`QUEUE`].
    pub(super) fn queued(until: Option<u32>) -> Option<(RAWINPUT, u32)> {
        QUEUE.with_borrow_mut(|queue| queue.pop_front_if(|(_, at)| !until.is_some_and(|until| later(*at, until))))
    }

    /// The reports that `these` make wait in the thread's queue, behind the calls to the hooks.
    fn waiting(these: impl FnOnce()) {
        WAITS.set(true);
        these();
        WAITS.set(false);
    }

    /// The thread gets around to the reports that wait.
    fn read_queue() {
        while let Some((input, time)) = queued(None) {
            super::reported(&input, time);
        }
    }

    fn arrives(input: RAWINPUT, time: u32) {
        if WAITS.get() {
            QUEUE.with_borrow_mut(|queue| queue.push_back((input, time)));
        } else {
            super::reported(&input, time);
        }
    }

    /// Hand the hook thread what Raw Input reports about one key, `time` milliseconds after the
    /// computer started: a program's key (`hDevice` 0, as over a remote desktop) or a keyboard's.
    fn reported(keyboard: RAWKEYBOARD, by_device: bool, time: u32) {
        let mut input = RAWINPUT::default();
        input.header.dwType = RIM_TYPEKEYBOARD;
        input.header.hDevice = if by_device { std::ptr::without_provenance_mut(1) } else { null_mut() };
        input.data.keyboard = keyboard;
        arrives(input, time);
    }

    /// Right Alt as Raw Input names it: the key without its side, which the flag tells.
    fn raw_right_alt(down: bool) -> RAWKEYBOARD {
        let flags = RI_KEY_E0 | if down { 0 } else { RI_KEY_BREAK };
        RAWKEYBOARD { MakeCode: 0x38, Flags: flags as u16, VKey: 0x12, ..RAWKEYBOARD::default() }
    }

    /// Right Alt's report. By then Windows says of the key what the report says, unlike in the hook.
    fn right_alt_reported(down: bool, by_device: bool, time: u32) {
        FINGER.store(down, Ordering::SeqCst);
        reported(raw_right_alt(down), by_device, time);
    }

    /// Another key's report, a keyboard's.
    fn key_reported(vk: u16, down: bool, time: u32) {
        let flags = if down { 0 } else { RI_KEY_BREAK };
        reported(RAWKEYBOARD { MakeCode: 0x2E, Flags: flags as u16, VKey: vk, ..RAWKEYBOARD::default() }, true, time);
    }

    /// The trigger went down so long ago that a held key would have repeated since.
    fn long_ago() {
        if let Some(HookState { listener: Listener::Trigger { pressed_at, .. }, .. }) = state().as_mut() {
            *pressed_at = Instant::now().checked_sub(AUTO_REPEAT_WITHIN);
        }
    }

    /// What the trigger did, without the reports about the hook itself.
    fn presses(rx: &mpsc::Receiver<SoloEdge>) -> Vec<SoloEdge> {
        rx.try_iter().filter(|edge| !matches!(edge, SoloEdge::Recovered | SoloEdge::Lost(_))).collect()
    }

    /// Takes the hooks a test put back off its thread again, which has no message loop.
    struct NoHooks;

    impl Drop for NoHooks {
        fn drop(&mut self) {
            uninstall();
            *state() = None;
        }
    }

    /// 2026-12-28: the main window spent 10.8 s in GUI_SYSTEMMENUMODE after a lone Right Alt.
    /// Exercise real subclass dispatch. No hook, keyboard simulation, menu or focus change is needed.
    #[test]
    #[ignore = "needs a Windows desktop for a private top-level window"]
    fn regression_right_alt_does_not_open_our_system_menu() {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_F10;
        use windows_sys::Win32::UI::WindowsAndMessaging::{SC_KEYMENU, SendMessageW, UnregisterClassW, WM_SYSCOMMAND};

        const PASSED: LRESULT = 37;
        unsafe extern "system" fn count(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
            if message == WM_SYSCOMMAND {
                return PASSED;
            }
            // SAFETY: forward the arguments Windows supplied to this procedure.
            unsafe { DefWindowProcW(window, message, w, l) }
        }

        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let name: Vec<_> = "VoltipAltMenuTest\0".encode_utf16().collect();
        // SAFETY: the class name and procedure live through destruction of both invisible windows.
        let (module, window, other) = unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            let class = WNDCLASSW { hInstance: module, lpfnWndProc: Some(count), lpszClassName: name.as_ptr(), ..Default::default() };
            assert_ne!(RegisterClassW(&raw const class), 0);
            let create = || CreateWindowExW(0, name.as_ptr(), name.as_ptr(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), module, null_mut());
            (module, create(), create())
        };
        assert!(!window.is_null() && !other.is_null());
        assert!(protect_alt_menu(window as isize) && protect_alt_menu(other as isize));
        let key = |vk: u16, down: bool| {
            let mut guard = state();
            let hook = guard.as_mut().expect("listening");
            let verdict = hook.on_key(u32::from(vk), down, SoloOrigin::Device, || Some(window as usize));
            hook.tell();
            verdict.swallow
        };
        // SAFETY: this sends only a pointer-free command to our own test procedure on this thread.
        let menu = |target, character| unsafe { SendMessageW(target, WM_SYSCOMMAND, SC_KEYMENU as usize, character) };
        let unarmed = menu(window, 0);
        assert!(!key(RIGHT_ALT, true) && !key(RIGHT_ALT, false));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Release]);
        let unrelated = menu(other, 0);
        let solo = menu(window, 0);
        let repeat = menu(window, 0);
        assert!(!key(RIGHT_ALT, true) && !key(RIGHT_ALT, false));
        let mnemonic = menu(window, b'F' as isize);
        assert!(!key(RIGHT_ALT, true));
        assert!(key(SPACE, true) && key(SPACE, false));
        assert!(!key(RIGHT_ALT, false));
        let combo = menu(window, 0);
        // If WebView2 already handled Alt, a real menu key must supersede that unused release.
        for next in [VK_F10, VK_LMENU] {
            assert!(!key(RIGHT_ALT, true) && !key(RIGHT_ALT, false));
            assert!(!key(next, true) && !key(next, false));
            assert_eq!(menu(window, 0), PASSED);
        }
        assert!(!key(RIGHT_ALT, true) && !key(RIGHT_ALT, false));
        // SAFETY: a deactivation notification to this private window without changing focus.
        unsafe { SendMessageW(window, WM_ACTIVATE, WA_INACTIVE as usize, 0) };
        let deactivated = menu(window, 0);
        // SAFETY: we created these windows and registered the class on this thread.
        unsafe {
            DestroyWindow(other);
            DestroyWindow(window);
            UnregisterClassW(name.as_ptr(), module);
        }
        assert_eq!([unarmed, unrelated, repeat, mnemonic, combo, deactivated], [PASSED; 6]);
        assert_eq!(solo, 0, "the bare system menu command must not reach the window procedure");
    }

    /// docs/dictation.md §29.1: Windows stopped calling the hook, and nobody says so (2026-12-24:
    /// three times within eight seconds on a remote desktop). Raw Input reported each press of
    /// Right Alt, and nothing happened: the first three only counted towards putting the hook back.
    #[test]
    fn regression_a_press_the_hook_was_not_called_for_starts_the_take_at_once() {
        let _serial = serial();
        for by_device in [false, true] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            right_alt_reported(true, by_device, 1_000);
            assert_eq!(presses(&rx), [SoloEdge::Press], "by a device: {by_device}");
            right_alt_reported(true, by_device, 1_500);
            right_alt_reported(true, by_device, 1_533);
            assert_eq!(presses(&rx), [], "its auto-repeat");
            right_alt_reported(false, by_device, 1_600);
            assert_eq!(presses(&rx), [SoloEdge::Release]);
            right_alt_reported(true, by_device, 9_000);
            right_alt_reported(false, by_device, 9_080);
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "and the press that ends it");
        }
    }

    /// docs/dictation.md §29.1: Windows calls no keyboard hook over Voltip's own window while the
    /// keyboards are registered. In a run log each of the six presses of Right Alt there put the hooks
    /// back, which changed nothing, and the settings said that the key had recovered. A press counts all
    /// the same; the hooks stay, until one is missed over another program.
    #[test]
    fn regression_a_press_missed_over_the_apps_own_window_counts_and_the_hooks_stay() {
        let _serial = serial();
        // Two missed presses, two seconds ago: with a third one the hook is put back.
        let two_missed = || {
            let earlier = Instant::now().checked_sub(Duration::from_secs(2)).expect("the computer has run for longer");
            if let Some(hook) = state().as_mut() {
                assert_eq!((hook.keys.on_raw(earlier), hook.keys.on_raw(earlier)), (None, None));
            }
        };
        for by_device in [false, true] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            // The thread has not heard of the window yet.
            OWN_WINDOW.store(true, Ordering::SeqCst);
            two_missed();
            for start in [1_000, 3_000] {
                right_alt_reported(true, by_device, start);
                right_alt_reported(false, by_device, start + 80);
                key_reported(u16::from(b'C'), true, start + 500);
                key_reported(u16::from(b'C'), false, start + 560);
                assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Release], "by a device: {by_device}");
            }
            OWN_WINDOW.store(false, Ordering::SeqCst);
            key_reported(u16::from(b'C'), true, 5_000);
            assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Recovered], "the third key missed over another program");
            right_alt_reported(true, by_device, 7_000);
            right_alt_reported(false, by_device, 7_080);
            assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Recovered, SoloEdge::Press, SoloEdge::Release]);
        }
    }

    /// docs/dictation.md §29.1: the mice are registered whatever window is in front. A back button that
    /// the mouse hook missed over Voltip's own window means what it means elsewhere, that the hook is
    /// gone: without it each click would also reach the page.
    #[test]
    fn regression_a_click_missed_over_the_apps_own_window_puts_the_hooks_back() {
        let _serial = serial();
        for own in [true, false] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::MouseBack, &[]);
            let _button = back_button();
            OWN_WINDOW.store(own, Ordering::SeqCst);
            back_missed(true, 1_000);
            assert_eq!(rx.try_iter().collect::<Vec<_>>(), [], "its call may still come");
            back_missed(false, 1_080);
            no_call_in_time();
            assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Recovered, SoloEdge::Press, SoloEdge::Release], "own window: {own}");
        }
    }

    /// docs/dictation.md §29.1: no report tells of a hook that Windows removed before Voltip's own
    /// window came to the front, so the lone key was dead there until another program was in front
    /// again. The time there starts with a new keyboard hook, set by the thread's loop, and a hold
    /// goes on.
    #[test]
    fn regression_the_keyboard_hook_is_set_anew_for_the_apps_own_window() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        install(true).expect("hooks");
        let before = HOOKS.get();
        // A thread gets its message queue with the first message it asks for.
        let mut msg = MSG::default();
        // SAFETY: a writable MSG; the messages of this thread.
        unsafe { PeekMessageW(&raw mut msg, null_mut(), WM_RENEW, WM_RENEW, PM_NOREMOVE) };
        let mut comes = |own: bool| {
            OWN_WINDOW.store(own, Ordering::SeqCst);
            // SAFETY: the callback uses none of its arguments.
            unsafe { front_changed(null_mut(), EVENT_SYSTEM_FOREGROUND, null_mut(), 0, 0, 0, 0) };
            // SAFETY: as above.
            unsafe { PeekMessageW(&raw mut msg, null_mut(), WM_RENEW, WM_RENEW, PM_REMOVE) != 0 }
        };
        assert!(comes(true) && !comes(true), "asked for once");
        assert_eq!(HOOKS.get(), before, "not while a hook may be running");
        assert!(!hooked_at(RIGHT_ALT, true, 0, 0, 1_000));
        renew_keyboard_hook();
        let after = HOOKS.get();
        assert!(after.0 != before.0 && !after.0.is_null(), "a new keyboard hook");
        assert_eq!(after.1, before.1, "the mouse hook stays");
        assert!(!hooked_at(RIGHT_ALT, false, 0, 0, 1_400));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Release], "and nobody hears of it");
        uninstall();
        renew_keyboard_hook();
        assert_eq!(HOOKS.get(), (null_mut(), null_mut()), "no hook where there was none");
    }

    /// docs/dictation.md §29.1: the registration goes when a window of Voltip's own comes to the front,
    /// so that the hook is called there and keeps the second key's space, and comes back with another
    /// program's. Hooks put back in between change nothing about it.
    #[test]
    fn regression_the_hook_keeps_the_second_key_from_the_apps_own_window() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        assert_eq!(comes_to_the_front(true), Some(false));
        assert_eq!(comes_to_the_front(true), None, "a dialog of Voltip's own");
        put_back(Recovery::Unlocked, "both");
        assert_eq!(comes_to_the_front(true), None);
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Recovered]);
        // No reports: the hook is called for all of it.
        assert!(!hooked_at(RIGHT_ALT, true, 0, 0, 1_000));
        assert!(hooked_at(SPACE, true, 0, 0, 1_050) && hooked_at(SPACE, false, 0, 0, 1_100), "the space opens no window menu");
        assert!(!hooked_at(RIGHT_ALT, false, 0, 0, 1_150));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release]);
        assert_eq!(comes_to_the_front(false), Some(true));
        assert_eq!(comes_to_the_front(false), None);
    }

    /// docs/dictation.md §29.1: the window in front changes in the middle of a hold. Its release ends it,
    /// whichever of the hook and Raw Input tells of it, and no more than once.
    #[test]
    fn a_hold_ends_when_the_window_in_front_changes_during_it() {
        let _serial = serial();
        let called = |down, time| assert!(!hooked_at(RIGHT_ALT, down, 0, 0, time));
        let told = |rx: &mpsc::Receiver<SoloEdge>| rx.try_iter().collect::<Vec<_>>();
        let _hooks = NoHooks;

        // Over another program first, then over Voltip's own window.
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        called(true, 1_000);
        right_alt_reported(true, true, 1_000);
        comes_to_the_front(true);
        called(false, 1_400);
        assert_eq!(told(&rx), [SoloEdge::Press, SoloEdge::Release]);

        // The other way round.
        called(true, 3_000);
        comes_to_the_front(false);
        called(false, 3_400);
        right_alt_reported(false, true, 3_400);
        assert_eq!(told(&rx), [SoloEdge::Press, SoloEdge::Release]);

        // Voltip's own window is in front and the registration still there: the release has a report
        // alone, which is read once the registration is gone.
        called(true, 5_000);
        right_alt_reported(true, true, 5_000);
        waiting(|| right_alt_reported(false, true, 5_400));
        comes_to_the_front(true);
        read_queue();
        assert_eq!(told(&rx), [SoloEdge::Press, SoloEdge::Release]);

        // The same for the press.
        comes_to_the_front(false);
        waiting(|| right_alt_reported(true, true, 7_000));
        comes_to_the_front(true);
        called(false, 7_400);
        assert_eq!(told(&rx), [SoloEdge::Press, SoloEdge::Release]);
        read_queue();
        called(true, 9_000);
        called(false, 9_080);
        assert_eq!(told(&rx), [SoloEdge::Press, SoloEdge::Release], "the next hold");
    }

    /// docs/dictation.md §29.1: reports wait in the thread's queue while the window in front changes, there
    /// and back. Those of what the hook was called for are no missed ones when they are read, nor is one
    /// that comes because the keyboards are registered between the call and the report. A key that
    /// went past the hook is missed once.
    #[test]
    fn reports_from_before_the_window_in_front_changed_count_once() {
        let _serial = serial();
        let missed = || std::iter::from_fn(|| queued(None)).filter(|(input, time)| raw_input(input, *time, None).is_some()).count();
        for back_again in [false, true] {
            let _hooks = NoHooks;
            let _rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            let changes = || {
                comes_to_the_front(true);
                if back_again {
                    comes_to_the_front(false);
                }
            };
            for (down, time) in [(true, 1_000), (false, 1_080)] {
                comes_to_the_front(false);
                hooked_at(RIGHT_ALT, down, 0, 0, time);
                waiting(|| right_alt_reported(down, true, time));
                changes();
                assert_eq!(missed(), 0, "down: {down}, back again: {back_again}");
                comes_to_the_front(false);
                waiting(|| right_alt_reported(down, true, time + 2_000));
                changes();
                assert_eq!(missed(), 1, "down: {down}, back again: {back_again}");
            }
            for (down, time) in [(true, 5_000), (false, 5_080)] {
                comes_to_the_front(true);
                hooked_at(RIGHT_ALT, down, 0, 0, time);
                comes_to_the_front(false);
                waiting(|| right_alt_reported(down, true, time));
                assert_eq!(missed(), 0, "down: {down}");
            }
        }
    }

    /// docs/dictation.md §29.1: over Voltip's own window no report settles what the hook was called for.
    /// Right afterwards the hook misses a press over another program: it is not that call's.
    #[test]
    fn regression_a_press_over_the_apps_own_window_hides_no_missed_one() {
        let _serial = serial();
        for by_device in [false, true] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            // Called for this one too, whose report the removal of the registration forestalls.
            let flags = if by_device { 0 } else { LLKHF_INJECTED };
            hooked_at(RIGHT_ALT, true, flags, 0, 900);
            comes_to_the_front(true);
            for (down, time) in [(false, 960), (true, 1_200), (false, 1_260)] {
                hooked_at(RIGHT_ALT, down, flags, 0, time);
            }
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release, SoloEdge::Press, SoloEdge::Release]);
            comes_to_the_front(false);
            right_alt_reported(true, by_device, 1_700);
            right_alt_reported(false, by_device, 1_780);
            assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Recovered, SoloEdge::Press, SoloEdge::Release], "by a device: {by_device}");
        }
    }

    /// docs/dictation.md §29.1: nobody saw the key go up either (a UAC prompt took the event), so the
    /// trigger still counted as held. The press that ends the recording put the hook back, and then
    /// passed for the auto-repeat of the first one: the recording went on.
    #[test]
    fn regression_a_missed_press_after_a_missed_release_counts() {
        let _serial = serial();
        for by_device in [false, true] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            assert!(!hooked(RIGHT_ALT, true, if by_device { 0 } else { LLKHF_INJECTED }, 0));
            assert_eq!(presses(&rx), [SoloEdge::Press]);
            long_ago();
            right_alt_reported(true, by_device, 60_000);
            right_alt_reported(false, by_device, 60_080);
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "by a device: {by_device}");
        }
    }

    /// docs/dictation.md §29.1: while the hook works, Raw Input reports every press a second time.
    /// It is the same one: nothing starts twice, and the hooks stay. A thread that is behind hears
    /// the hook's calls first, the release among them, and the reports afterwards.
    #[test]
    fn a_press_the_hook_was_called_for_counts_once() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        let mut now = 0;
        for flags in [0, LLKHF_INJECTED] {
            for behind in [false, true] {
                now += 10_000;
                let keys = [(true, now), (true, now + 500), (true, now + 533), (false, now + 560)];
                for (down, time) in keys {
                    assert!(!hooked_at(RIGHT_ALT, down, flags, 0, time));
                    waiting(|| right_alt_reported(down, flags == 0, time));
                    if !behind {
                        read_queue();
                    }
                }
                read_queue();
                assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Release], "{flags:#x}, behind: {behind}");
            }
        }
    }

    /// docs/dictation.md §29.1: the thread was behind for longer than Windows waits for the hook. The
    /// press went past it, and the call for the release comes before Raw Input's report of the press:
    /// the recording started, and the trigger counted as held from then on, so that the next press did
    /// nothing and the next letter cancelled the recording.
    #[test]
    fn regression_a_release_heard_before_its_press_ends_it() {
        let _serial = serial();
        for flags in [0, LLKHF_INJECTED] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            waiting(|| right_alt_reported(true, flags == 0, 1_000));
            hooked_at(RIGHT_ALT, false, flags, 0, 1_080);
            right_alt_reported(false, flags == 0, 1_080);
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "{flags:#x}");
            hooked_at(u16::from(b'C'), true, flags, 0, 1_300);
            assert_eq!(presses(&rx), [], "a letter afterwards is no shortcut");
            // Held for longer: the calls for its auto-repeat went past the hook as well.
            waiting(|| [5_000, 5_500, 5_533].into_iter().for_each(|time| right_alt_reported(true, flags == 0, time)));
            hooked_at(RIGHT_ALT, false, flags, 0, 5_600);
            right_alt_reported(false, flags == 0, 5_600);
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "{flags:#x}");
            // Only the last auto-repeat did.
            hooked_at(RIGHT_ALT, true, flags, 0, 9_000);
            waiting(|| [9_000, 9_533].into_iter().for_each(|time| right_alt_reported(true, flags == 0, time)));
            hooked_at(RIGHT_ALT, false, flags, 0, 9_560);
            right_alt_reported(false, flags == 0, 9_560);
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "{flags:#x}");
        }
    }

    /// docs/dictation.md §29.1: as above, for the other key of a shortcut and for a second key. The
    /// hook heard it before Raw Input reported the trigger: the shortcut started a recording, and the
    /// second key's recording was an ordinary one.
    #[test]
    fn regression_a_key_heard_before_the_missed_trigger_still_joins_it() {
        let _serial = serial();
        for (vk, joined) in [(u16::from(b'C'), SoloEdge::Chorded), (SPACE, SoloEdge::Joined(SoloCombo::Space))] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            for (down, time) in [(true, 500), (false, 560)] {
                hooked_at(vk, down, 0, 0, time);
                key_reported(vk, down, time);
            }
            waiting(|| right_alt_reported(true, true, 1_000));
            for (down, time) in [(true, 1_050), (false, 1_100)] {
                assert_eq!(hooked_at(vk, down, 0, 0, time), vk == SPACE, "the space goes to no application");
                if vk != SPACE {
                    key_reported(vk, down, time);
                }
            }
            assert_eq!(presses(&rx), [SoloEdge::Press, joined]);
            hooked_at(RIGHT_ALT, false, 0, 0, 1_150);
            right_alt_reported(false, true, 1_150);
            assert_eq!(presses(&rx), if joined == SoloEdge::Chorded { vec![] } else { vec![SoloEdge::Release] });
            // What was typed before the trigger went down is no part of it.
            for (down, time) in [(true, 5_000), (false, 5_050)] {
                hooked_at(vk, down, 0, 0, time);
                waiting(|| key_reported(vk, down, time));
            }
            waiting(|| right_alt_reported(true, true, 5_200));
            waiting(|| right_alt_reported(false, true, 5_260));
            read_queue();
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release]);
        }
    }

    /// docs/dictation.md §29.1: a program sends the left Alt key with the flag of the right one, as
    /// many do before they raise a window. The hook calls it the left key and Raw Input just Alt: no
    /// recording starts, whether the hook is called for it or not.
    #[test]
    fn regression_a_left_key_sent_with_the_right_ones_flag_is_not_the_trigger() {
        let _serial = serial();
        for hook_called in [true, false] {
            for scan in [0x45, 0] {
                let _hooks = NoHooks;
                let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
                for (down, time) in [(true, 1_000), (false, 1_010)] {
                    if hook_called {
                        let info = KBDLLHOOKSTRUCT { vkCode: 0xA4, scanCode: scan, flags: LLKHF_INJECTED | LLKHF_EXTENDED, time, dwExtraInfo: 0 };
                        let message = if down { WM_SYSKEYDOWN } else { WM_KEYUP };
                        // SAFETY: the arguments of a low-level keyboard hook, the event alive for the call.
                        unsafe { keyboard_proc(HC_ACTION as i32, message as WPARAM, &raw const info as LPARAM) };
                    }
                    reported(RAWKEYBOARD { MakeCode: scan as u16, ..raw_right_alt(down) }, false, time);
                }
                assert_eq!(rx.try_iter().collect::<Vec<_>>(), [], "called: {hook_called}, scan code {scan:#x}");
            }
        }
    }

    /// docs/dictation.md §29.1: no key of a shortcut reaches the hook, Voltip's trigger the first of
    /// them. Raw Input's reports of the others count as well: the shortcut started a recording.
    #[test]
    fn regression_a_shortcut_that_goes_past_the_hook_starts_no_take() {
        let _serial = serial();
        for (vk, joined) in [(u16::from(b'C'), SoloEdge::Chorded), (SPACE, SoloEdge::Joined(SoloCombo::Space))] {
            let _hooks = NoHooks;
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            for round in [0, 100_000] {
                right_alt_reported(true, true, round + 1_000);
                key_reported(WINDOWS_MASK_VK, true, round + 1_001);
                key_reported(WINDOWS_MASK_VK, false, round + 1_001);
                assert_eq!(presses(&rx), [SoloEdge::Press]);
                key_reported(vk, true, round + 1_050);
                assert_eq!(presses(&rx), [joined]);
                key_reported(vk, false, round + 1_100);
                right_alt_reported(false, true, round + 1_150);
                assert_eq!(presses(&rx), if joined == SoloEdge::Chorded { vec![] } else { vec![SoloEdge::Release] });
            }
            // The hook hears them again: its report is no second one, and it keeps the space.
            hooked_at(RIGHT_ALT, true, 0, 0, 201_000);
            right_alt_reported(true, true, 201_000);
            assert_eq!(hooked_at(vk, true, 0, 0, 201_050), vk == SPACE);
            assert_eq!(hooked_at(vk, false, 0, 0, 201_100), vk == SPACE);
            assert_eq!(presses(&rx), [SoloEdge::Press, joined]);
        }
        // A click as well.
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        right_alt_reported(true, true, 1_000);
        button_reported(RI_MOUSE_LEFT_BUTTON_DOWN, 1_050);
        no_call_in_time();
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Chorded]);
    }

    /// docs/dictation.md §29.1: a remote desktop sends a whole shortcut at once, and the hook is back
    /// before the reports of its other keys are read. The mask key that Voltip taps reaches the hook at
    /// once, and so may a move of the mouse or a later key: the reports from before still count.
    #[test]
    fn regression_the_hook_is_back_before_the_rest_of_the_shortcut_is_reported() {
        let _serial = serial();
        let mask_key = |time: u32| {
            for down in [true, false] {
                assert!(!hooked_at(WINDOWS_MASK_VK, down, LLKHF_INJECTED, 0, time));
            }
        };
        for (vk, joined) in [(u16::from(b'C'), SoloEdge::Chorded), (SPACE, SoloEdge::Joined(SoloCombo::Space))] {
            for time in [1_001, 1_040] {
                let _hooks = NoHooks;
                let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
                right_alt_reported(true, false, 1_000);
                assert_eq!(presses(&rx), [SoloEdge::Press]);
                waiting(|| key_reported(vk, true, 1_001));
                mask_key(time);
                read_queue();
                assert_eq!(presses(&rx), [joined], "the mask key at {time}");
            }
        }
        // The hook hears a key that came later, and tells what came before it.
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        right_alt_reported(true, false, 1_000);
        waiting(|| key_reported(SPACE, true, 1_005));
        hooked_at(u16::from(b'V'), false, 0, 0, 1_030);
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space)]);
        // The mouse moves before the click is reported.
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        right_alt_reported(true, false, 1_000);
        waiting(|| button_reported(RI_MOUSE_LEFT_BUTTON_DOWN, 1_010));
        mouse_moved(1_030);
        read_queue();
        no_call_in_time();
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Chorded]);
        // And after it: the hook is called for the move, so it was not for the click.
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        right_alt_reported(true, false, 1_000);
        button_reported(RI_MOUSE_LEFT_BUTTON_DOWN, 1_010);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        mouse_moved(1_030);
        assert_eq!(presses(&rx), [SoloEdge::Chorded]);
    }

    /// docs/dictation.md §29.1: the hook hears the trigger, and is gone or too late for the next key
    /// alone. That key's report has no call to go with it: a shortcut, or a second key.
    #[test]
    fn regression_a_key_that_goes_past_the_hook_after_the_trigger_joins_it() {
        let _serial = serial();
        let _hooks = NoHooks;
        for (vk, joined) in [(u16::from(b'C'), SoloEdge::Chorded), (SPACE, SoloEdge::Joined(SoloCombo::Space))] {
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            // Typed just before, and reported only now: no part of the hold.
            hooked_at(u16::from(b'V'), true, 0, 0, 950);
            waiting(|| [(u16::from(b'V'), 950), (0x23, 960)].into_iter().for_each(|(named, time)| key_reported(named, true, time)));
            hooked_at(RIGHT_ALT, true, 0, 0, 1_000);
            right_alt_reported(true, true, 1_000);
            assert_eq!(presses(&rx), [SoloEdge::Press]);
            key_reported(vk, true, 1_100);
            assert_eq!(presses(&rx), [joined]);
            key_reported(vk, false, 1_140);
            hooked_at(RIGHT_ALT, false, 0, 0, 1_180);
            right_alt_reported(false, true, 1_180);
            assert_eq!(presses(&rx), if joined == SoloEdge::Chorded { vec![] } else { vec![SoloEdge::Release] });
        }
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        hooked_at(RIGHT_ALT, true, 0, 0, 1_000);
        right_alt_reported(true, true, 1_000);
        button_reported(RI_MOUSE_LEFT_BUTTON_DOWN, 1_100);
        no_call_in_time();
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Chorded]);
    }

    /// One event of a sequence: the trigger, another key by its virtual-key code, or a click.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Act {
        Trigger(bool),
        Key(u16, bool),
        Click,
    }

    impl Act {
        fn input(self) -> Option<SoloInput> {
            Some(match self {
                Self::Trigger(true) => SoloInput::TriggerDown,
                Self::Trigger(false) => SoloInput::TriggerUp,
                Self::Key(SPACE, true) => SoloInput::ComboDown(SoloCombo::Space),
                Self::Key(SPACE, false) => SoloInput::ComboUp(SoloCombo::Space),
                Self::Key(_, false) => return None,
                Self::Key(_, true) | Self::Click => SoloInput::OtherDown,
            })
        }

        /// A mouse button, which Windows reports before it calls the hook.
        fn is_a_click(self, trigger: SoloKey) -> bool {
            self == Self::Click || (trigger.is_mouse() && matches!(self, Self::Trigger(_)))
        }

        /// The application in front has it.
        fn arrives(self) {
            if let Self::Trigger(down) = self {
                SEEN.store(down, Ordering::SeqCst);
            }
        }

        /// The hook is called; whether it keeps the event.
        fn call(self, trigger: SoloKey, injected: bool, time: u32) -> bool {
            let flags = if injected { LLKHF_INJECTED } else { 0 };
            match self {
                Self::Trigger(down) if trigger.is_mouse() => back_called(down, injected, time),
                Self::Click => mouse_called(WM_LBUTTONDOWN, 0, injected, time),
                Self::Trigger(down) => hooked_at(RIGHT_ALT, down, flags, 0, time),
                Self::Key(vk, down) => hooked_at(vk, down, flags, 0, time),
            }
        }

        /// Raw Input's report of it joins the queue.
        fn report(self, trigger: SoloKey, injected: bool, time: u32) {
            waiting(|| match self {
                Self::Trigger(down) if trigger.is_mouse() => back_reported_by(down, !injected, time),
                Self::Click => button_reported_by(RI_MOUSE_LEFT_BUTTON_DOWN, !injected, time),
                Self::Trigger(down) => right_alt_reported(down, !injected, time),
                Self::Key(vk, down) => {
                    let flags = if down { 0 } else { RI_KEY_BREAK };
                    reported(RAWKEYBOARD { MakeCode: 0x2E, Flags: flags as u16, VKey: vk, ..RAWKEYBOARD::default() }, !injected, time);
                }
            });
        }
    }

    /// The thread reads the next report that waits.
    fn read_next() {
        if let Some((input, time)) = queued(None) {
            super::reported(&input, time);
        }
    }

    /// The hooks are not put back until this goes: a test that misses many calls would set them each time.
    struct NoNewHooks;

    impl NoNewHooks {
        fn from_now() -> Self {
            LEAVES_THE_HOOKS.set(true);
            Self
        }
    }

    impl Drop for NoNewHooks {
        fn drop(&mut self) {
            LEAVES_THE_HOOKS.set(false);
        }
    }

    /// How the hook is called for an event.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Call {
        InTime,
        Missed,
        /// Windows has stopped waiting for it: the application in front has the event.
        Late,
    }

    /// `plan` as Windows and the thread may go through it, an event every `step` ms: each event with its
    /// call, and in `order` a set bit for the next event and a clear one for the next report that the
    /// thread reads. A click is reported before its call, and an `idle` thread has read the report when the
    /// call comes. What the trigger did, and which events the hook kept.
    fn run_through(plan: &[Act], calls: &[Call], order: u32, trigger: SoloKey, (injected, step, idle): (bool, u32, bool)) -> (Vec<SoloEdge>, Vec<bool>) {
        let rx = listening(trigger, &[SoloCombo::Space]);
        let time = |i: usize| 1_000 + step * i as u32;
        let mut kept = vec![false; plan.len()];
        let (mut next, mut late) = (0, VecDeque::new());
        for turn in 0..=2 * plan.len() {
            let happens = turn < 2 * plan.len() && order >> turn & 1 == 1;
            // A late call still goes before the reports and before the next call.
            if !happens || calls[next] == Call::InTime {
                for i in late.drain(..) {
                    // Whatever the hook says now, the application has the event.
                    let seen = SEEN.load(Ordering::SeqCst);
                    let _ = Act::call(plan[i], trigger, injected, time(i));
                    SEEN.store(seen, Ordering::SeqCst);
                }
            }
            if !happens {
                read_next();
                continue;
            }
            let click = plan[next].is_a_click(trigger);
            if click {
                plan[next].report(trigger, injected, time(next));
            }
            match calls[next] {
                Call::InTime => {
                    if click && idle {
                        read_queue();
                    }
                    kept[next] = plan[next].call(trigger, injected, time(next));
                }
                Call::Missed => plan[next].arrives(),
                Call::Late => {
                    plan[next].arrives();
                    late.push_back(next);
                }
            }
            if !click && !kept[next] {
                plan[next].report(trigger, injected, time(next));
            }
            next += 1;
        }
        read_queue();
        no_call_in_time();
        (at_once(presses(&rx)), kept)
    }

    /// `edges` as they are told at once.
    fn at_once(edges: Vec<SoloEdge>) -> Vec<SoloEdge> {
        let mut told = Edges::new(mpsc::channel().0);
        edges.into_iter().for_each(|edge| told.say(edge));
        told.said
    }

    /// Whether the application in front gets the release of what it saw go down, and of nothing else.
    fn is_even(plan: &[Act], calls: &[Call], kept: &[bool]) -> bool {
        [(Act::Trigger(true), Act::Trigger(false)), (Act::Key(SPACE, true), Act::Key(SPACE, false))].into_iter().all(|(down, up)| {
            let mut seen = false;
            (0..plan.len()).all(|i| {
                if plan[i] == down {
                    seen |= !kept[i];
                }
                plan[i] != up || kept[i] != std::mem::take(&mut seen) || calls[i] != Call::InTime
            })
        })
    }

    /// docs/dictation.md §29.1: Windows calls the hook for an event in time, not at all, or too late, and
    /// the thread reads the reports sooner or later. In every such order the trigger does what it does
    /// when each call comes in time, no key stays down for the application in front, and nothing is left
    /// over for the next hold.
    #[test]
    fn regression_every_order_of_calls_and_reports_tells_the_same() {
        use Act::{Click, Key, Trigger};
        const C: u16 = b'C' as u16;
        let _serial = serial();
        let _button = back_button();
        let _hooks = NoNewHooks::from_now();
        let plans: [&[Act]; 11] = [
            &[Trigger(true), Trigger(false), Trigger(true), Trigger(false)],
            &[Trigger(true), Key(C, true), Key(C, false), Trigger(false)],
            &[Trigger(true), Key(C, true), Trigger(false), Key(C, false)],
            &[Key(C, true), Trigger(true), Key(C, false), Trigger(false)],
            &[Trigger(true), Key(SPACE, true), Key(SPACE, false), Trigger(false)],
            &[Trigger(true), Key(SPACE, true), Trigger(false), Key(SPACE, false)],
            &[Key(SPACE, true), Trigger(true), Key(SPACE, false), Trigger(false)],
            &[Trigger(true), Click, Trigger(false)],
            &[Click, Trigger(true), Trigger(false), Click],
            // The space repeats.
            &[Trigger(true), Key(SPACE, true), Key(SPACE, true), Key(SPACE, false), Trigger(false)],
            &[Key(SPACE, true), Trigger(true), Key(SPACE, true), Key(SPACE, false), Trigger(false)],
        ];
        for (trigger, plan) in [SoloKey::RightAlt, SoloKey::MouseBack].into_iter().flat_map(|trigger| plans.map(|plan| (trigger, plan))) {
            let n = plan.len();
            let mut heard = SoloTracker::with_combos(trigger, &[SoloCombo::Space]);
            let want = at_once(plan.iter().filter_map(|act| heard.feed(act.input()?)).collect());
            // An event comes before its report.
            let orders: Vec<u32> = (0..1u32 << (2 * n))
                .filter(|order| order.count_ones() as usize == n && (1..=2 * n).all(|turns| 2 * (order & ((1 << turns) - 1)).count_ones() as usize >= turns))
                .collect();
            // By a finger and by a program, one after the other and all at once, to an idle thread too.
            let mut ways = if n > 4 { vec![(false, 40, false)] } else { vec![(false, 40, false), (true, 40, false), (false, 0, false), (true, 0, false)] };
            if plan.iter().any(|act| act.is_a_click(trigger)) {
                ways.extend_from_within(..);
                let half = ways.len() / 2;
                ways[half..].iter_mut().for_each(|(_, _, idle)| *idle = true);
            }
            for calls in 0..3usize.pow(n as u32) {
                let calls: Vec<Call> = (0..n).map(|i| [Call::InTime, Call::Missed, Call::Late][calls / 3usize.pow(i as u32) % 3]).collect();
                for (order, way) in orders.iter().flat_map(|order| ways.iter().map(move |way| (*order, *way))) {
                    let (injected, step, idle) = way;
                    let what = format!("{trigger} {plan:?} {calls:?}, order {order:b}, injected: {injected}, every {step} ms, idle: {idle}");
                    let (told, kept) = run_through(plan, &calls, order, trigger, way);
                    assert_eq!(told, want, "{what}");
                    assert!(is_even(plan, &calls, &kept), "{what}: the hook kept {kept:?}");
                    // The same hook hears the next hold.
                    let (tx, rx) = mpsc::channel();
                    if let Some(HookState { listener: Listener::Trigger { edges, .. }, .. }) = state().as_mut() {
                        edges.tx = tx;
                    }
                    for (i, act) in [Trigger(true), Key(SPACE, true), Key(SPACE, false), Trigger(false)].into_iter().enumerate() {
                        let time = 9_000 + 40 * i as u32;
                        let click = act.is_a_click(trigger);
                        if click {
                            act.report(trigger, injected, time);
                        }
                        if !act.call(trigger, injected, time) && !click {
                            act.report(trigger, injected, time);
                            read_next();
                        }
                    }
                    assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release], "{what}, the next hold");
                }
            }
        }
    }

    /// docs/dictation.md §29.1: two quick presses, and the release between them went past the hook.
    /// The second press passed for the auto-repeat of the first one: the recording went on. It is told
    /// alone: right behind a release, the core takes a press for an auto-repeat as well.
    #[test]
    fn regression_a_press_heard_before_the_missed_release_counts() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        hooked_at(RIGHT_ALT, true, 0, 0, 1_000);
        right_alt_reported(true, true, 1_000);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        waiting(|| right_alt_reported(false, true, 1_080));
        hooked_at(RIGHT_ALT, true, 0, 0, 1_250);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        right_alt_reported(true, true, 1_250);
        hooked_at(RIGHT_ALT, false, 0, 0, 1_330);
        right_alt_reported(false, true, 1_330);
        assert_eq!(presses(&rx), [SoloEdge::Release]);
    }

    /// docs/dictation.md §29.1: the hook tells the second press from an auto-repeat by itself, long
    /// after the first one. The report of the release between them, which waits, makes no other of it.
    #[test]
    fn regression_a_second_press_counts_once_when_the_release_before_it_is_reported_late() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        hooked_at(RIGHT_ALT, true, 0, 0, 1_000);
        right_alt_reported(true, true, 1_000);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        long_ago();
        waiting(|| right_alt_reported(false, true, 1_080));
        hooked_at(RIGHT_ALT, true, 0, 0, 2_700);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        right_alt_reported(true, true, 2_700);
        assert_eq!(presses(&rx), []);
        hooked_at(RIGHT_ALT, false, 0, 0, 2_760);
        right_alt_reported(false, true, 2_760);
        assert_eq!(presses(&rx), [SoloEdge::Release]);
    }

    /// docs/dictation.md §29.1: the hooks come back in the middle of a hold, whose release still ends
    /// it; the hold that they come back to after waking ends without an edge, and its auto-repeat is
    /// no press.
    #[test]
    fn a_hold_goes_on_when_the_hooks_come_back() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
        hooked_at(RIGHT_ALT, true, 0, 0, 1_000);
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        put_back(Recovery::NotCalled, "keyboard");
        right_alt_reported(false, true, 3_000);
        assert_eq!(presses(&rx), [SoloEdge::Release]);
        // So does a second key: the hook kept its press, and Raw Input tells its release.
        hooked_at(RIGHT_ALT, true, 0, 0, 4_000);
        assert!(hooked_at(SPACE, true, 0, 0, 4_050));
        put_back(Recovery::NotCalled, "keyboard");
        key_reported(SPACE, false, 4_100);
        right_alt_reported(false, true, 4_150);
        assert!(!hooked_at(SPACE, true, 0, 0, 4_200), "the next space is typed");
        assert!(!hooked_at(SPACE, false, 0, 0, 4_250));
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Joined(SoloCombo::Space), SoloEdge::Release]);
        if let Some(HookState { listener: Listener::Trigger { tracker, pressed_at, .. }, .. }) = state().as_mut() {
            resume(tracker, pressed_at, true);
        }
        for (down, time) in [(true, 5_000), (true, 5_033), (false, 5_060)] {
            right_alt_reported(down, true, time);
        }
        assert_eq!(presses(&rx), []);
    }

    /// docs/dictation.md §19: Voltip lets go of the held trigger itself before it copies the
    /// selection. No report of that is a release, and neither is the key on the other side.
    #[test]
    fn voltips_own_key_up_is_no_release_in_raw_input_either() {
        let _serial = serial();
        let _hooks = NoHooks;
        for by_device in [true, false] {
            let flags = if by_device { 0 } else { LLKHF_INJECTED };
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            hooked_at(RIGHT_ALT, true, flags, 0, 1_000);
            right_alt_reported(true, by_device, 1_000);
            assert_eq!(presses(&rx), [SoloEdge::Press]);
            let marked = RAWKEYBOARD { ExtraInformation: OWN_INPUT, ..raw_right_alt(false) };
            reported(marked, false, 1_200);
            assert_eq!(presses(&rx), [], "the hook was not called");
            // With and without the mark: Windows is sure to name it in the hook's event only.
            for (report, time) in [(marked, 1_300), (raw_right_alt(false), 1_400)] {
                hooked_at(RIGHT_ALT, false, LLKHF_INJECTED, OWN_MARKER, time);
                reported(report, false, time);
                assert_eq!(presses(&rx), [], "the hook was called");
            }
            reported(RAWKEYBOARD { Flags: RI_KEY_BREAK as u16, ..raw_right_alt(false) }, by_device, 1_500);
            assert_eq!(presses(&rx), [], "the left Alt key");
            hooked_at(RIGHT_ALT, false, flags, 0, 1_600);
            right_alt_reported(false, by_device, 1_600);
            assert_eq!(presses(&rx), [SoloEdge::Release]);
        }
    }

    /// docs/dictation.md §29.1: the trigger is the back button. A press that went past the hook has
    /// reached the application in front, so its release has to as well: it saw the button held for
    /// good. And a release heard before that press left the button held here: the next press did nothing.
    #[test]
    fn regression_a_trigger_button_the_hook_missed_is_let_go_everywhere() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::MouseBack, &[SoloCombo::Space]);
        let _button = back_button();
        let held = || is_down(&HeldKey::Solo(SoloKey::MouseBack)) == Some(true);
        back_missed(true, 1_000);
        no_call_in_time();
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        assert!(!back_hooked(false, 1_080), "the application gets the release");
        assert!(back_hooked(true, 1_200));
        assert_eq!(presses(&rx), [SoloEdge::Release, SoloEdge::Press]);
        assert!(held() && back_hooked(false, 1_280), "nothing of a click the hook was called for");
        assert_eq!(presses(&rx), [SoloEdge::Release]);
        for start in [3_000, 4_000] {
            waiting(|| back_missed(true, start));
            assert!(!back_hooked(false, start + 80));
            assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Release], "the call for the release tells of the press");
            assert!(!held());
        }
        // Nobody saw it go up; a button does not repeat, so the next press is a new one.
        assert!(back_hooked(true, 5_000));
        back_missed(true, 5_200);
        back_missed(false, 5_280);
        no_call_in_time();
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Press, SoloEdge::Release]);
        // The hook hears a press, misses its release and the next press, and hears the last release.
        assert!(back_hooked(true, 7_000));
        assert_eq!(presses(&rx), [SoloEdge::Press]);
        back_missed(false, 7_080);
        no_call_in_time();
        waiting(|| back_missed(true, 7_200));
        assert!(!back_hooked(false, 7_280), "the application saw the second press");
        assert_eq!(presses(&rx), [SoloEdge::Release, SoloEdge::Press, SoloEdge::Release]);
        assert!(!held());
    }

    /// docs/dictation.md §29.1: Windows reports a mouse button before it calls the hook, and reports it
    /// also when the hook keeps it (CI's `hooks-windows`, 2026-12-25). Each press of a side button that
    /// starts the recording was taken for one that the hook had missed: the hooks were put back every time, and
    /// the browser in front went a page back.
    #[test]
    fn regression_a_trigger_button_reported_before_its_call_stays_here_and_so_do_the_hooks() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::MouseBack, &[SoloCombo::Space]);
        let _button = back_button();
        let told = || rx.try_iter().collect::<Vec<_>>();
        for (start, idle) in [(1_000, true), (3_000, false), (5_000, true)] {
            for (down, time, edge) in [(true, start, SoloEdge::Press), (false, start + 80, SoloEdge::Release)] {
                waiting(|| back_reported_by(down, true, time));
                if idle {
                    read_queue();
                    assert_eq!(told(), [], "not before the hook is called");
                }
                assert!(back_called(down, false, time), "the page gets neither half of the click");
                assert_eq!(told(), [edge], "down: {down}, idle: {idle}");
                no_call_in_time();
            }
        }
        assert_eq!(told(), []);
        // Another program's hook held the call up for longer than the thread waits: the click counts once, and
        // the application gets both halves of it.
        back_reported_by(true, true, 7_000);
        no_call_in_time();
        assert_eq!(told(), [SoloEdge::Recovered, SoloEdge::Press]);
        assert!(!back_called(true, false, 7_000) && !back_hooked(false, 7_400));
        assert_eq!(told(), [SoloEdge::Release]);
    }

    /// docs/dictation.md §29.1: the reports of an earlier click wait while the button is pressed again:
    /// they are no part of this hold, which goes on, and its release stays here.
    #[test]
    fn regression_late_reports_of_an_earlier_click_do_not_end_the_hold() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::MouseBack, &[]);
        let _button = back_button();
        waiting(|| {
            back_missed(true, 1_000);
            back_missed(false, 1_080);
        });
        assert!(back_hooked(true, 1_500));
        assert_eq!(presses(&rx), [SoloEdge::Press, SoloEdge::Press], "a click, whose release goes with the next press");
        assert_eq!(is_down(&HeldKey::Solo(SoloKey::MouseBack)), Some(true));
        assert!(back_hooked(false, 3_000));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Release]);
    }

    /// docs/dictation.md §13.1: a program clicks the button that a finger holds down, or the hook starts
    /// while it is down: the application in front saw no press, so it gets no release, on which a
    /// browser goes a page back.
    #[test]
    fn regression_a_lone_release_of_the_trigger_button_stays_here() {
        let _serial = serial();
        let _hooks = NoHooks;
        let rx = listening(SoloKey::MouseBack, &[]);
        let _button = back_button();
        assert!(back_hooked(false, 900), "held when the hook started");
        assert!(back_hooked(true, 1_000));
        assert!(back_event(true, true, 1_100) && back_event(false, true, 1_110));
        assert!(back_hooked(false, 1_200));
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), [SoloEdge::Press, SoloEdge::Release]);
    }

    /// The trigger button of the running hook is the back button until this goes.
    fn back_button() -> NoButton {
        BUTTON.store(button_id(Some(WindowsButton::X1)), Ordering::SeqCst);
        NoButton
    }

    /// Takes the trigger button away again, which [`is_down`] reads.
    struct NoButton;

    impl Drop for NoButton {
        fn drop(&mut self) {
            BUTTON.store(0, Ordering::SeqCst);
            BUTTON_DOWN.store(false, Ordering::SeqCst);
        }
    }

    /// docs/dictation.md §29.1: what Raw Input calls a key names its side for the hook's table.
    #[test]
    fn raw_input_keys_have_the_hooks_names() {
        let named = |vk, scan, flags: u32| raw_vk(&RAWKEYBOARD { MakeCode: scan, Flags: flags as u16, VKey: vk, ..RAWKEYBOARD::default() });
        for (vk, scan, flags, name) in [
            (0x12, 0x38, RI_KEY_E0, 0xA5),
            (0x12, 0x38, 0, 0xA4),
            (0x11, 0x1D, RI_KEY_E0 | RI_KEY_BREAK, 0xA3),
            (0x11, 0x1D, 0, 0xA2),
            (0x10, 0x36, RI_KEY_BREAK, 0xA1),
            (0x10, 0x2A, 0, 0xA0),
            (0x5C, 0x5C, RI_KEY_E0, 0x5C),
            (0x20, 0x39, 0, 0x20),
        ] {
            assert_eq!(named(vk, scan, flags), name, "{vk:#x} {scan:#x} {flags}");
        }
        for key in [SoloKey::RightAlt, SoloKey::RightCtrl, SoloKey::RightShift, SoloKey::RightMeta] {
            assert!(windows_vk(key).is_some_and(|vk| [0xA5, 0xA3, 0xA1, 0x5C].contains(&vk)), "{key}");
        }
    }

    /// Every key on the computer waits for the hook's thread, so it goes before the others even in a
    /// program that Windows runs below the normal priority.
    #[test]
    fn the_hook_thread_goes_before_the_others() {
        let _serial = serial();
        let (tx, _rx) = mpsc::channel();
        let backend = start(SoloKey::RightAlt, &[], tx, false).expect("hooks");
        // SAFETY: a thread of this process, its handle closed after the call.
        let priority = unsafe {
            let thread = OpenThread(THREAD_QUERY_LIMITED_INFORMATION, 0, backend.thread_id);
            let priority = GetThreadPriority(thread);
            CloseHandle(thread);
            priority
        };
        backend.stop();
        assert_eq!(priority, THREAD_PRIORITY_TIME_CRITICAL);
    }

    /// The hooks' state for `key` without the hooks: what the procedures fold into.
    fn listening(key: SoloKey, combos: &[SoloCombo]) -> mpsc::Receiver<SoloEdge> {
        let (tx, rx) = mpsc::channel();
        let tracker = SoloTracker::with_combos(key, combos);
        let (vk, button) = (windows_vk(key).map(u32::from), windows_button(key));
        // The hook itself says whether a button is down.
        let reads: fn(&HeldKey) -> Option<bool> = if button.is_some() { is_down } else { |_| Some(FINGER.load(Ordering::SeqCst)) };
        let listener = Listener::Trigger { key, vk, button, combos: combos.to_vec(), tracker, edges: Edges::new(tx), reads, pressed_at: None };
        let (own_in_front, seen) = (|| OWN_WINDOW.load(Ordering::SeqCst), |_| SEEN.load(Ordering::SeqCst));
        *state() = Some(HookState { own_in_front, seen, ..HookState::new(listener, false) });
        SEEN.store(false, Ordering::SeqCst);
        LET_GO.store(false, Ordering::SeqCst);
        BUTTON_DOWN.store(false, Ordering::SeqCst);
        FINGER.store(false, Ordering::SeqCst);
        assert_eq!(comes_to_the_front(false), Some(true), "another program is in front: Raw Input reports the keys");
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
        let long_ago = || {
            if let Some(HookState { listener: Listener::Trigger { pressed_at, .. }, .. }) = state().as_mut() {
                *pressed_at = Instant::now().checked_sub(AUTO_REPEAT_WITHIN);
            }
        };
        for clicked in [false, true] {
            let rx = listening(SoloKey::RightAlt, &[SoloCombo::Space]);
            let edges = || rx.try_iter().collect::<Vec<_>>();
            let next = || assert!(!if clicked { Act::Click.call(SoloKey::RightAlt, false, 0) } else { hooked(CHORD_VK, true, 0, 0) });
            assert!(!hooked(RIGHT_ALT, true, 0, 0));
            long_ago();
            next();
            // The later input can end a hold but must not ask for dictation on release.
            assert_eq!(edges(), [SoloEdge::Press, SoloEdge::MissedRelease], "clicked: {clicked}");
            assert!(!hooked(RIGHT_ALT, false, 0, 0));
            assert!(edges().is_empty(), "a late key-up must not ask a second time");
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
        send(&[right_ctrl(false, OWN_MARKER), right_ctrl(true, OWN_MARKER)]);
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

    /// Window class and title of [`OwnWindow`], NUL-terminated UTF-16.
    const OWN_CLASS_NAME: &str = "VoltipHooksOwnWindow";
    const OWN_CLASS: [u16; OWN_CLASS_NAME.len() + 1] = utf16(OWN_CLASS_NAME);

    /// How many times a space went down or up in [`OwnWindow`].
    static SPACES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    unsafe extern "system" fn own_window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if matches!(message, WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP) && wparam == WPARAM::from(SPACE) {
            SPACES.fetch_add(1, Ordering::SeqCst);
        }
        // SAFETY: the arguments Windows called this procedure with.
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    /// An ordinary window of this process, on a thread that pumps its messages; closed when dropped.
    struct OwnWindow {
        /// As a number: a window handle is not `Send`.
        hwnd: usize,
        thread_id: u32,
        thread: Option<JoinHandle<()>>,
    }

    impl OwnWindow {
        fn open() -> Self {
            let (tx, rx) = mpsc::channel();
            let thread = std::thread::spawn(move || {
                // SAFETY: plain Win32 window creation and a message loop on this thread; the class and its
                // name live for the whole program.
                unsafe {
                    let module = GetModuleHandleW(std::ptr::null());
                    let class = WNDCLASSW { lpfnWndProc: Some(own_window_proc), hInstance: module, lpszClassName: OWN_CLASS.as_ptr(), ..WNDCLASSW::default() };
                    // The class of an earlier test stays.
                    RegisterClassW(&raw const class);
                    let hwnd = CreateWindowExW(
                        WS_EX_TOPMOST,
                        OWN_CLASS.as_ptr(),
                        OWN_CLASS.as_ptr(),
                        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                        200,
                        200,
                        640,
                        240,
                        null_mut(),
                        null_mut(),
                        module,
                        std::ptr::null(),
                    );
                    let _ = tx.send((hwnd as usize, GetCurrentThreadId()));
                    let mut msg = MSG::default();
                    while GetMessageW(&raw mut msg, null_mut(), 0, 0) > 0 {
                        DispatchMessageW(&raw const msg);
                    }
                    DestroyWindow(hwnd);
                }
            });
            let (hwnd, thread_id) = rx.recv_timeout(Duration::from_secs(5)).expect("the window's thread");
            assert_ne!(hwnd, 0, "CreateWindowEx");
            Self { hwnd, thread_id, thread: Some(thread) }
        }

        /// Show it and click it until it is in front: a program in the background may not put its window
        /// there by itself, and a click right after a window is shown can miss it.
        fn click_to_the_front(&self) {
            wait_until("the window in front", || {
                if !own_window_in_front() {
                    let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
                    // SAFETY: this test's window and a RECT to write to.
                    unsafe {
                        ShowWindow(self.hwnd as HWND, SW_SHOW);
                        GetWindowRect(self.hwnd as HWND, &raw mut rect);
                        SetCursorPos(i32::midpoint(rect.left, rect.right), i32::midpoint(rect.top, rect.bottom));
                    }
                    send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0), mouse(MOUSEEVENTF_LEFTUP, 0)]);
                    std::thread::sleep(Duration::from_millis(100));
                }
                own_window_in_front()
            });
        }

        /// Hide it. Windows then puts the next window in front, if there is one; the desktop's is there on
        /// every machine.
        fn hide(&self) {
            // SAFETY: this test's window.
            unsafe { ShowWindow(self.hwnd as HWND, SW_HIDE) };
            wait_until("the window gone from the front", || {
                let gone = !own_window_in_front();
                if !gone {
                    // SAFETY: no arguments, and a window of the shell's.
                    unsafe { SetForegroundWindow(GetShellWindow()) };
                }
                gone
            });
        }
    }

    impl Drop for OwnWindow {
        fn drop(&mut self) {
            // SAFETY: the id of the window's thread, whose loop this ends.
            unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// Whether this process has the keyboards registered for Raw Input.
    fn keyboards_registered() -> bool {
        let mut devices = [RAWINPUTDEVICE::default(); 8];
        let mut count = devices.len() as u32;
        // SAFETY: a buffer of `count` devices and their exact size.
        let written = unsafe { GetRegisteredRawInputDevices(devices.as_mut_ptr(), &raw mut count, std::mem::size_of::<RAWINPUTDEVICE>() as u32) };
        assert_ne!(written, u32::MAX, "GetRegisteredRawInputDevices");
        devices[..written as usize].iter().any(|device| device.usUsage == KEYBOARDS)
    }

    /// docs/dictation.md §29.1: Windows calls no low-level keyboard hook over a window of the hook's own
    /// process while that process has the keyboards registered for Raw Input. Over the settings page
    /// each press came as a report alone, put the hooks back for nothing, and the second key's space
    /// opened the window's menu. The hook hears a hold there from the first key on, and keeps the space,
    /// whether the window is in front when it starts or comes to the front later.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_the_hook_hears_keys_over_the_apps_own_window() {
        let _serial = serial();
        let _up = LetGo(&[SPACE, RIGHT_CTRL]);
        let window = OwnWindow::open();
        for in_front_first in [true, false] {
            if in_front_first {
                window.click_to_the_front();
            } else {
                window.hide();
            }
            SPACES.store(0, Ordering::SeqCst);
            let (tx, rx) = mpsc::channel();
            let backend = start(SoloKey::RightCtrl, &[SoloCombo::Space], tx, false).expect("hooks");
            if !in_front_first {
                assert!(keyboards_registered(), "no window of this process is in front");
                window.click_to_the_front();
                wait_until("the thread hears of the window", || !keyboards_registered());
            }
            send(&[right_ctrl(false, 0), key(SPACE, false), key(SPACE, true), right_ctrl(true, 0)]);
            let edges = [next(&rx), next(&rx), next(&rx)];
            assert_eq!(edges, [Some(SoloEdge::Press), Some(SoloEdge::Joined(SoloCombo::Space)), Some(SoloEdge::Release)], "first: {in_front_first}");
            assert_eq!(quiet(&rx), None);
            assert_eq!((SPACES.load(Ordering::SeqCst), reached_the_system(SPACE)), (0, false), "the space reached the window");
            window.hide();
            wait_until("the thread hears of another program's window", keyboards_registered);
            window.click_to_the_front();
            wait_until("the thread hears of the window again", || !keyboards_registered());
            backend.stop();
            assert!(!keyboards_registered());
            send(&[key(SPACE, false), key(SPACE, true)]);
            wait_until("the window gets the next space", || SPACES.load(Ordering::SeqCst) == 2);
        }
    }

    /// docs/dictation.md §29.1, §39.9: the page that records keys is Voltip's own window, and tao has the
    /// keyboards registered from the start of the app.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn real_the_recorder_hears_keys_over_the_apps_own_window() {
        let _serial = serial();
        let _up = LetGo(&[RIGHT_CTRL]);
        let window = OwnWindow::open();
        window.click_to_the_front();
        assert!(send_reports(KEYBOARDS, window.hwnd as HWND) && keyboards_registered());
        let (tx, rx) = mpsc::channel();
        let backend = record(&SoloCombo::ALL, tx, false).expect("hooks");
        send(&[right_ctrl(false, 0), right_ctrl(true, 0)]);
        assert_eq!(rx.recv_timeout(Duration::from_secs(3)).ok(), Some(CapturedKeys::Solo { key: SoloKey::RightCtrl }));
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
        send(&[right_ctrl(false, 0)]);
        assert_eq!(next(&rx), Some(SoloEdge::Press));
        wait_until("the trigger reads as down", || is_down(&held) == Some(true));
        send(&[right_ctrl(true, OWN_MARKER)]);
        wait_until("nobody can tell", || is_down(&held).is_none());
        assert_eq!(quiet(&rx), None, "Voltip's own key-up is no release");
        // The keyboard repeats the held key: it reads as down again.
        send(&[right_ctrl(false, 0)]);
        wait_until("the trigger reads as down again", || is_down(&held) == Some(true));
        send(&[right_ctrl(true, OWN_MARKER)]);
        wait_until("nobody can tell", || is_down(&held).is_none());
        send(&[right_ctrl(true, 0)]);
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

    /// docs/dictation.md §39.9: as below, without a desktop. The recorder hears a mouse button go up as
    /// well, which is when it speaks, and the page behind it gets neither half of the click: a browser
    /// goes a page back on the release.
    #[test]
    fn regression_the_recorder_hears_a_mouse_button_go_up() {
        let _serial = serial();
        let (tx, rx) = mpsc::channel();
        *state() = Some(HookState::new(Listener::Recorder { recorder: KeyRecorder::new(&SoloCombo::ALL), tx }, false));
        let captured = || rx.try_iter().collect::<Vec<_>>();
        for injected in [false, true] {
            for (button, key) in [(XBUTTON1, SoloKey::MouseBack), (XBUTTON2, SoloKey::MouseForward)] {
                assert!(mouse_called(WM_XBUTTONDOWN, button, injected, 1_000), "{key}: the press stays here");
                assert_eq!(captured(), []);
                assert!(mouse_called(WM_XBUTTONUP, button, injected, 1_080), "{key}: so does the release");
                assert_eq!(captured(), [CapturedKeys::Solo { key }]);
            }
            assert!(mouse_called(WM_MBUTTONDOWN, 0, injected, 2_000) && mouse_called(WM_MBUTTONUP, 0, injected, 2_080));
            assert_eq!(captured(), [CapturedKeys::Solo { key: SoloKey::MouseMiddle }]);
            assert!(!mouse_called(WM_LBUTTONDOWN, 0, injected, 3_000), "a click on the page works");
            let flags = if injected { LLKHF_INJECTED } else { 0 };
            for (vk, down) in [(RIGHT_ALT, true), (SPACE, true), (SPACE, false), (RIGHT_ALT, false)] {
                assert_eq!(hooked(vk, down, flags, 0), vk == SPACE);
            }
            assert_eq!(captured(), [CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::Space }]);
        }
        *state() = None;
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
    /// the presses: the trigger's own counts at once and puts the hooks back, and so do three of other
    /// keys that no hook callback saw, over a second. The presses are a program's, as all are on a
    /// remote desktop.
    #[test]
    #[ignore = "needs an interactive Windows desktop"]
    fn regression_a_hook_windows_removed_silently_is_put_back() {
        let _serial = serial();
        let trigger = |up| right_ctrl(up, 0);
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::RightCtrl, &[], tx, false).expect("hooks");
        send(&[trigger(false), trigger(true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)));
        assert_eq!(quiet(&rx), None, "Raw Input's report of the same press is no second one");
        backend.force_unhook();
        eprintln!("hooks removed; the first press of the trigger counts");
        send(&[trigger(false), trigger(true)]);
        assert_eq!((next(&rx), next(&rx), next(&rx)), (Some(SoloEdge::Recovered), Some(SoloEdge::Press), Some(SoloEdge::Release)));
        send(&[trigger(false), trigger(true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the hook is there again");
        assert_eq!(quiet(&rx), None);
        backend.force_unhook();
        eprintln!("hooks removed; another key reports nothing");
        send(&[key(CHORD_VK, false), key(CHORD_VK, true)]);
        assert_eq!(quiet(&rx), None);
        // Two more presses the hook does not see, the last a second after the first: the verdict needs
        // that time to pass, and the sleeps are that time.
        std::thread::sleep(Duration::from_millis(600));
        send(&[key(CHORD_VK, false), key(CHORD_VK, true)]);
        std::thread::sleep(Duration::from_millis(600));
        send(&[key(CHORD_VK, false), key(CHORD_VK, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered), "the watch put the hooks back");
        send(&[trigger(false), trigger(true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the trigger works again");
        // The same for the mouse hook of a mouse trigger.
        backend.stop();
        let (tx, rx) = mpsc::channel();
        let backend = start(SoloKey::MouseBack, &[], tx, false).expect("hooks");
        backend.force_unhook();
        eprintln!("mouse hook removed");
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!((next(&rx), next(&rx), next(&rx)), (Some(SoloEdge::Recovered), Some(SoloEdge::Press), Some(SoloEdge::Release)));
        send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the button works again");
        assert_eq!(quiet(&rx), None);
        backend.force_unhook();
        for _ in 0..2 {
            send(&[xbutton(XBUTTON2, false), xbutton(XBUTTON2, true)]);
            assert_eq!(quiet(&rx), None, "another button reports nothing");
            std::thread::sleep(Duration::from_millis(600));
        }
        send(&[xbutton(XBUTTON2, false), xbutton(XBUTTON2, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Recovered), "the watch put the hooks back");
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
    /// button the hook swallows does not reach the async key state, so the hook's own record says it is
    /// held; once the hook is gone, Raw Input's reports do. A chord key reads through the async key state.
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
        assert!(!reached_the_system(VK_XBUTTON1), "the button was passed on");
        send(&[xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        wait_until("the button reads as up", || is_down(&back) == Some(false));
        for _ in 0..5 {
            send(&[xbutton(XBUTTON1, false), xbutton(XBUTTON1, true)]);
            assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Press), Some(SoloEdge::Release)), "the hooks stay as they are");
        }
        assert_eq!(quiet(&rx), None);
        backend.force_unhook();
        send(&[xbutton(XBUTTON1, false)]);
        wait_until("Raw Input sees the button down past the removed hook", || is_down(&back) == Some(true));
        assert_eq!((next(&rx), next(&rx)), (Some(SoloEdge::Recovered), Some(SoloEdge::Press)));
        assert!(reached_the_system(VK_XBUTTON1), "the press is in the application");
        send(&[xbutton(XBUTTON1, true)]);
        assert_eq!(next(&rx), Some(SoloEdge::Release));
        wait_until("…and up", || is_down(&back) == Some(false));
        wait_until("the application gets the release of the press it has", || !reached_the_system(VK_XBUTTON1));
        backend.stop();
        let f13 = HeldKey::Chord("F13".to_owned());
        send(&[key(CHORD_VK, false)]);
        wait_until("F13 reads as down", || is_down(&f13) == Some(true));
        send(&[key(CHORD_VK, true)]);
        wait_until("F13 reads as up", || is_down(&f13) == Some(false));
        assert_eq!(is_down(&HeldKey::Chord("Numpad1".to_owned())), None, "a key the table does not know is not read");
    }
}

//! Global hotkeys: the core owns the chord texts (`Settings.hotkey`, and `Settings.edit_hotkey` for
//! voice edit, docs/dictation.md §19), this module owns the OS registration through the
//! global-shortcut plugin and reports back through the bridge as [`UiEvent::Hotkey`], so
//! `core_state` and the event stream tell the settings page the truth (registered / conflict /
//! pressed) instead of a fixture. Every press and release goes to the core as a `HotkeyEdge`
//! (docs/dictation.md §13) tagged with its purpose (dictation, edit or home); the core's activation
//! machines decide what it means (`hold` / `toggle` / `hold_or_toggle`) and the pill follows the
//! dictation phase, not the key.
//!
//! The cancel key (docs/dictation.md §5: 取消 at any moment) is `Escape`, registered only while a
//! take is listening or processing, so it never takes Esc from other applications otherwise; its
//! press is a `DictationCancel`. Every backend matches modifiers exactly (`XGrabKey`,
//! `RegisterHotKey`, Carbon), and a `hold` take is cancelled with the chord still down, so Esc is
//! also registered under each chord's modifiers (`Control+Alt+Escape` for `Ctrl+Alt+Space`).
//!
//! 复制上一条结果 (`Settings.copy_last_hotkey`, docs/dictation.md §28) is a third, optional chord
//! that answers its press only: it puts the newest result on the clipboard ([`crate::copy_last`]);
//! on pure Wayland the compositor runs `--copy-last` instead. 从选中文字学习
//! (`Settings.learn_hotkey`, §35) is a fourth: one transition each, the press where the copy chord
//! can reach the application then, the release under the X11 key grab ([`selection_timing_for`]);
//! the compositor runs `--learn-selection` on pure Wayland.
//!
//! The home chord (`Settings.home_hotkey`, docs/dictation.md §36, none by default) is a fifth: a
//! take key like the dictation's and the voice edit's, its edges `HotkeyEdge`s with `purpose:
//! home`; registered last, it is refused when it is one of the other four ([`home_conflict`]). On
//! pure Wayland the compositor runs `--home-toggle` instead.
//!
//! The lone-key trigger (`Settings.solo_key`, docs/dictation.md §13.1) is watched by
//! [`crate::solo_key`] next to the chords, with the same lifecycle: installed by [`apply`],
//! suspended while the recorder is open, reported as `solo_registered` / `solo_error` /
//! `solo_pressed`. Its edges are dictation `HotkeyEdge`s; a chord made with it (Right Ctrl + C)
//! goes to the core as `chorded`, which cancels the take that press started. Its hook keeps
//! itself alive (docs/dictation.md §29): a hook put back sets `solo_recovered_at`, one that is
//! being brought back sets `solo_loss` ([`solo_health`]), which the settings page words.
//!
//! Every press forwarded is remembered until its release is ([`crate::held`]): a hold-to-talk
//! take whose key-up got lost ends when the key reads as up.
//!
//! Linux (docs/dictation.md §14): the plugin grabs keys through X11 (`XGrabKey`). The session kind
//! goes into `HotkeyStatus.backend` (`global-shortcut · Linux · XWayland`). On a pure Wayland
//! session nothing is registered and `HotkeyStatus.error` tells the user to bind `--toggle` in the
//! compositor; under XWayland the grab only fires while an X11 window has focus, which is logged.

use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use tauri::{AppHandle, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt as _, ShortcutState};
use voltip_core::ui::{HotkeyCapabilities, HotkeyStatus, UiEvent};
use voltip_core::{DictationPhase, EdgeSource, Hotkey, Modifier, SelectionTiming, Settings, SoloKey, TakeKind, now_ms};
use voltip_inject::{Session, SessionKind, X11Grab};
use voltip_platform::PermissionState;
use voltip_platform::solo_key::SoloEdge;
use voltip_tauri_bridge::{Bridge, UiCommand};

use crate::held::{self, HeldKeys, KeyReader, MissedRelease};
use crate::solo_key::{self, SoloHook};

/// The core command for a key transition of the `purpose` key: a `HotkeyEdge` stamped with the
/// core's clock. The activation machine (`Settings.activation`) turns it into start / stop / lock.
pub fn edge_command(pressed: bool, source: EdgeSource, purpose: TakeKind) -> UiCommand {
    UiCommand::HotkeyEdge { pressed, at_ms: now_ms(), source, purpose, chorded: false, joined: None }
}

/// What the shell registers: the dictation hotkey, the voice-edit hotkey (`None` = off), the
/// lone-key trigger (`None` = off), the 复制上一条结果 chord, the 从选中文字学习 chord and the home
/// chord (`None` = none).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chords {
    /// `Settings.hotkey`.
    pub hotkey: String,
    /// `Settings.edit_hotkey`.
    pub edit_hotkey: Option<String>,
    /// `Settings.solo_key`.
    pub solo_key: Option<SoloKey>,
    /// `Settings.copy_last_hotkey`.
    pub copy_last_hotkey: Option<String>,
    /// `Settings.learn_hotkey`.
    pub learn_hotkey: Option<String>,
    /// `Settings.home_hotkey` (docs/dictation.md §36).
    pub home_hotkey: Option<String>,
}

impl From<&Settings> for Chords {
    fn from(settings: &Settings) -> Self {
        Self {
            hotkey: settings.hotkey.clone(),
            edit_hotkey: settings.edit_hotkey.clone(),
            solo_key: settings.solo_key,
            copy_last_hotkey: settings.copy_last_hotkey.clone(),
            learn_hotkey: settings.learn_hotkey.clone(),
            home_hotkey: settings.home_hotkey.clone(),
        }
    }
}

/// Why the home chord (docs/dictation.md §36) is not registered, before trying: it is one of the
/// other four chords, which [`apply`] registers first. The core refuses to save such a chord; a
/// hand-edited `settings.json` may still hold it. `None` without a home chord, or with one of its
/// own.
pub fn home_conflict(chords: &Chords) -> Option<String> {
    let home = chords.home_hotkey.as_deref()?;
    let others = std::iter::once(&chords.hotkey).chain(chords.edit_hotkey.as_ref()).chain(chords.copy_last_hotkey.as_ref()).chain(chords.learn_hotkey.as_ref());
    others.into_iter().any(|other| Hotkey::same_chord(home, other)).then(|| format!("{home} 与另一个快捷键相同，未生效"))
}

/// The chord modifier a lone modifier key stands for: what a `hold` take keeps down, so the
/// cancel key is registered under it too. Fn and the mouse buttons have none.
pub fn solo_modifier(key: SoloKey) -> Option<Modifier> {
    match key {
        SoloKey::RightCtrl => Some(Modifier::Ctrl),
        SoloKey::RightAlt => Some(Modifier::Alt),
        SoloKey::RightShift => Some(Modifier::Shift),
        SoloKey::RightMeta => Some(Modifier::Meta),
        SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
    }
}

/// When the voice edit's copy chord can reach the application in `session` (docs/dictation.md
/// §19): the X11 key grab (X11, and XWayland where the grab is served by XWayland) routes every key
/// event to the grabbing client while the hotkey's key is down, so the copy waits for the key-up;
/// everywhere else (Windows, macOS, pure Wayland's compositor shortcut) it goes out at the press.
pub fn selection_timing_for(session: Option<SessionKind>) -> SelectionTiming {
    match session.map(SessionKind::x11_grab) {
        Some(X11Grab::Everywhere | X11Grab::X11WindowsOnly) => SelectionTiming::AfterKeyUp,
        Some(X11Grab::Unavailable) | None => SelectionTiming::AtPress,
    }
}

/// Registration backend as shown on the settings page, for the platform this binary was built for
/// and (on Linux) the session it runs in.
pub fn backend_name() -> String {
    backend_name_for(std::env::consts::OS, linux_session().map(|s| s.kind))
}

/// [`backend_name`] as a pure function of the OS name ([`std::env::consts::OS`]) and the Linux
/// session kind: `global-shortcut · Windows · RegisterHotKey`, `global-shortcut · macOS · Carbon`,
/// `global-shortcut · Linux · X11` / `· XWayland` / `· Wayland`. Without a detected session
/// (headless) the Linux backend is named after what the plugin speaks, X11.
pub fn backend_name_for(os: &str, session: Option<SessionKind>) -> String {
    let platform = match os {
        "windows" => "Windows · RegisterHotKey".to_string(),
        "macos" => "macOS · Carbon".to_string(),
        _ => format!("Linux · {}", session.unwrap_or(SessionKind::X11)),
    };
    format!("global-shortcut · {platform}")
}

/// [`HotkeyCapabilities`] of this binary in the session it runs in.
pub fn capabilities() -> HotkeyCapabilities {
    capabilities_for(std::env::consts::OS, linux_session().map(|s| s.kind), remote_command)
}

/// [`capabilities`] as a pure function: every backend that registers (RegisterHotKey on Windows,
/// Carbon on macOS, the X11 key grab) reports both edges, so press-and-hold works; XWayland's grab
/// fires only while an X11 window has the focus; a pure Wayland session registers nothing, and the
/// compositor shortcut that replaces it runs `--toggle` on the press only. Linux without a detected
/// session is taken as X11, like [`backend_name_for`]. `command` is what a compositor shortcut runs
/// for a flag of each take's key. The input hook does not tell a second key from any other
/// (docs/dictation.md §39.4), so none is offered.
pub fn capabilities_for(os: &str, session: Option<SessionKind>, command: impl Fn(&str) -> String) -> HotkeyCapabilities {
    let grab = if os == "linux" { session.map(SessionKind::x11_grab) } else { None };
    let (global, everywhere) = match grab {
        Some(X11Grab::Unavailable) => (false, false),
        Some(X11Grab::X11WindowsOnly) => (true, false),
        Some(X11Grab::Everywhere) | None => (true, true),
    };
    HotkeyCapabilities {
        global,
        everywhere,
        hold: global,
        toggle_command: command("--toggle"),
        edit_toggle_command: command("--edit-toggle"),
        home_toggle_command: command("--home-toggle"),
        translate_toggle_command: command("--translate-toggle"),
        ask_toggle_command: command("--ask-toggle"),
        solo_keys: solo_key::available(os, session),
        solo_combos: Vec::new(),
        altgr: false,
    }
}

/// The graphical session on Linux (`None` on other platforms and without a display).
pub fn linux_session() -> Option<Session> {
    if cfg!(target_os = "linux") { Session::detect() } else { None }
}

/// The command a compositor shortcut should run to toggle dictation in this installation
/// (`voltip-desktop --toggle`, the AppImage path, or a dev build's absolute path).
pub fn toggle_command() -> String {
    remote_command("--toggle")
}

/// The same for the voice-edit key (docs/dictation.md §19): `voltip-desktop --edit-toggle`.
pub fn edit_toggle_command() -> String {
    remote_command("--edit-toggle")
}

/// The same for the home key (docs/dictation.md §36): `voltip-desktop --home-toggle`.
pub fn home_toggle_command() -> String {
    remote_command("--home-toggle")
}

/// The same for the translation's key (docs/dictation.md §39.2): `voltip-desktop --translate-toggle`.
pub fn translate_toggle_command() -> String {
    remote_command("--translate-toggle")
}

/// The same for the question's key (docs/dictation.md §39.3): `voltip-desktop --ask-toggle`.
pub fn ask_toggle_command() -> String {
    remote_command("--ask-toggle")
}

/// The same for 复制上一条结果 (docs/dictation.md §28): `voltip-desktop --copy-last`.
pub fn copy_last_command() -> String {
    remote_command("--copy-last")
}

/// The same for 从选中文字学习 (docs/dictation.md §35): `voltip-desktop --learn-selection`.
pub fn learn_command() -> String {
    remote_command("--learn-selection")
}

fn remote_command(flag: &str) -> String {
    #[cfg(unix)]
    {
        voltip_inject::remote_command(std::env::var("APPIMAGE").ok().as_deref(), std::env::current_exe().ok().as_deref(), voltip_inject::process::which, flag)
    }
    #[cfg(not(unix))]
    {
        voltip_inject::remote_command(None, std::env::current_exe().ok().as_deref(), |_| None, flag)
    }
}

/// Why `label` cannot be registered at all in `session`, as the text of `HotkeyStatus.error`:
/// only a pure Wayland session, where there is no X server to grab keys from (global-hotkey 0.8
/// answers `Ok` there anyway, because its X11 thread has already given up).
pub fn session_block(session: Option<SessionKind>, label: &str, toggle: &str) -> Option<String> {
    match session.map(SessionKind::x11_grab) {
        Some(X11Grab::Unavailable) => {
            Some(format!("{label} 未能生效：纯 Wayland 会话不允许应用设置全局快捷键。请在系统设置的自定义快捷键里把 {label} 绑定到命令 `{toggle}`"))
        }
        _ => None,
    }
}

/// What the log should say after a successful registration in `session`: under XWayland the grab
/// fires only while an X11 window has focus.
pub fn session_caveat(session: Option<SessionKind>, toggle: &str) -> Option<String> {
    match session.map(SessionKind::x11_grab) {
        Some(X11Grab::X11WindowsOnly) => Some(format!(
            "registered through XWayland: it fires only while an X11 window has focus; bind `{toggle}` in the compositor's shortcuts for native Wayland windows"
        )),
        _ => None,
    }
}

/// The key that cancels a running take.
pub const CANCEL_KEY: &str = "Escape";

/// Esc combinations the system keeps for itself: Ctrl+Shift+Esc (Windows: Task Manager) and
/// Cmd+Option+Esc (macOS: Force Quit). A take never takes those over.
fn reserved_cancel(modifiers: &[Modifier]) -> bool {
    let set = |m: &[Modifier]| modifiers.len() == m.len() && m.iter().all(|x| modifiers.contains(x));
    set(&[Modifier::Ctrl, Modifier::Shift]) || set(&[Modifier::Meta, Modifier::Alt])
}

/// The shortcuts the cancel key is registered as: bare, and under the modifiers of each take's
/// chord (the dictation's, the voice edit's, the home key's) and of a lone modifier key (the ones
/// a `hold` take keeps down). Chords that do not parse, and reserved combinations, add nothing.
pub fn cancel_shortcuts(chords: &Chords) -> Vec<String> {
    let mut out = vec![CANCEL_KEY.to_owned()];
    let held = std::iter::once(&chords.hotkey)
        .chain(chords.edit_hotkey.as_ref())
        .chain(chords.home_hotkey.as_ref())
        .filter_map(|chord| Hotkey::parse(chord).ok().map(|hotkey| hotkey.modifiers))
        .chain(chords.solo_key.and_then(solo_modifier).map(|m| vec![m]));
    for modifiers in held {
        if reserved_cancel(&modifiers) {
            continue;
        }
        let shortcut = Hotkey { modifiers, key: CANCEL_KEY.to_owned() }.to_tauri_shortcut();
        if !out.contains(&shortcut) {
            out.push(shortcut);
        }
    }
    out
}

/// Whether the cancel key belongs registered in `phase`: while the take can still be abandoned.
pub fn cancel_key_wanted(phase: &DictationPhase) -> bool {
    matches!(phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. })
}

/// What the cancel key's registration has to do next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelKeyStep {
    /// A take began (or the registration was dropped under it): take Esc.
    Register,
    /// The take is over, or the chord recorder needs Esc: give it back.
    Unregister,
}

/// Cancel-key bookkeeping: whether a take wants it and whether it is registered. `unregister_all`
/// (a settings change, the chord recorder) drops the registration behind this state's back, so
/// those paths call [`CancelKey::dropped`] and the next [`CancelKey::step`] registers it again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CancelKey {
    wanted: bool,
    registered: bool,
}

impl CancelKey {
    /// The registration step for the current wish; `capturing` (the chord recorder owns every key,
    /// Esc included, to cancel itself) keeps it unregistered.
    pub fn step(&self, capturing: bool) -> Option<CancelKeyStep> {
        match (self.wanted && !capturing, self.registered) {
            (true, false) => Some(CancelKeyStep::Register),
            (false, true) => Some(CancelKeyStep::Unregister),
            _ => None,
        }
    }

    /// Record whether the current phase wants the key.
    pub fn want(&mut self, wanted: bool) {
        self.wanted = wanted;
    }

    /// The OS registration is gone (`unregister_all`).
    pub fn dropped(&mut self) {
        self.registered = false;
    }

    /// The step ran. A registration the OS refused counts as done too: it is retried with the next
    /// take, never in a loop.
    pub fn done(&mut self, step: CancelKeyStep) {
        self.registered = step == CancelKeyStep::Register;
    }
}

/// Where a status goes: the bridge (`Bridge::publish`), or what a test records.
type Publish<'a> = &'a dyn Fn(UiEvent);

/// Shared registration bookkeeping (managed Tauri state).
#[derive(Default)]
pub struct HotkeyRegistry {
    status: Mutex<HotkeyStatus>,
    /// The settings page is recording a new chord: the OS registration is suspended so the chord
    /// reaches the webview instead of being swallowed by `RegisterHotKey` (or starting a capture).
    capturing: Mutex<bool>,
    /// The window whose page suspended it: when that window goes without ending the recording,
    /// the hotkeys come back (`crate::window_gone`, review of 2026-12-03).
    capture_owner: Mutex<Option<String>>,
    cancel: Mutex<CancelKey>,
    /// The cancel shortcuts the OS accepted for the running take (what `Unregister` releases).
    cancel_registered: Mutex<Vec<String>>,
    /// The lone-key trigger's input hook while one is installed.
    solo: Mutex<Option<SoloHook>>,
    /// The Accessibility state the last permission read saw ([`after_permission_read`]).
    accessibility: Mutex<Option<PermissionState>>,
    /// Presses forwarded whose release has not been ([`crate::held`]), what reads the keys, and
    /// what wakes the reader when a press comes.
    held: Mutex<HeldKeys>,
    reader: Mutex<KeyReader>,
    held_notify: tokio::sync::Notify,
}

impl HotkeyRegistry {
    /// Last status published.
    pub fn status(&self) -> HotkeyStatus {
        self.status.lock().clone()
    }

    /// Whether registration is currently suspended for the recorder.
    pub fn capturing(&self) -> bool {
        *self.capturing.lock()
    }

    /// The window recording a chord: `Some` when a page started a recording, `None` once it ended.
    pub fn set_capture_owner(&self, owner: Option<String>) {
        *self.capture_owner.lock() = owner;
    }

    /// Whether window `label` started the recording that runs.
    pub fn capture_owner_is(&self, label: &str) -> bool {
        self.capturing() && self.capture_owner.lock().as_deref() == Some(label)
    }

    /// Headless shells (no global-shortcut plugin) only track the flag.
    pub fn set_capturing_flag(&self, active: bool) {
        *self.capturing.lock() = active;
    }

    /// A press went to the core: remember it until its release does.
    pub fn held_pressed(&self, source: held::Source, key: voltip_hooks::HeldKey, purpose: TakeKind) {
        self.held.lock().pressed(source, key, purpose, now_ms());
        self.held_notify.notify_one();
    }

    /// The release from `source` went to the core (or the press became a chord).
    pub fn held_released(&self, source: held::Source) {
        self.held.lock().released(source);
    }

    /// Replace what reads the keys' physical state (the tests' fake keyboard).
    pub fn set_key_reader(&self, reader: KeyReader) {
        *self.reader.lock() = reader;
    }

    /// Nothing held.
    pub fn held_is_empty(&self) -> bool {
        self.held.lock().is_empty()
    }

    /// Resolves once a press is remembered after [`HotkeyRegistry::held_is_empty`] said there was
    /// none.
    pub fn held_changed(&self) -> tokio::sync::futures::Notified<'_> {
        self.held_notify.notified()
    }

    /// One round of readings against the take `bridge` reports: the releases to send.
    pub fn poll_held(&self, bridge: &Bridge, now_ms: u64) -> Vec<MissedRelease> {
        let state = bridge.state();
        let take =
            held::Take { activation: state.settings.activation, phase: &state.dictation.phase, kind: state.dictation.kind, session: state.dictation.session };
        let reader = self.reader.lock().clone();
        self.held.lock().poll(take, now_ms, |key| reader.read(key))
    }

    /// Change the status and publish the result in one step: the status lock is held while
    /// `publish` runs, so the settings page hears the changes in the order they were made. A
    /// writer that published after letting the lock go could be overtaken, and the older status,
    /// published last, stood in the bridge's cache (goal review 2026-10-30: `apply`'s rebuilt
    /// status over a hook's `Lost`, which macOS sends once). `edit` says whether there is anything
    /// to publish; the status published, if any.
    fn change(&self, publish: Publish<'_>, edit: impl FnOnce(&mut HotkeyStatus) -> bool) -> Option<HotkeyStatus> {
        let mut st = self.status.lock();
        edit(&mut st).then(|| {
            let snapshot = st.clone();
            publish(UiEvent::Hotkey(snapshot.clone()));
            snapshot
        })
    }

    /// Store the status [`apply`] built and publish it. When the lone key's hook stayed (`kept`),
    /// what its edges said is still true and comes along: held, being brought back and why, last
    /// put back (docs/dictation.md §29.3); a chord changing says nothing about the hook.
    fn store_applied(&self, publish: Publish<'_>, mut status: HotkeyStatus, kept: bool) -> Option<HotkeyStatus> {
        self.change(publish, move |current| {
            if kept {
                status.solo_pressed = current.solo_pressed;
                status.solo_loss = current.solo_loss;
                status.solo_recovered_at = current.solo_recovered_at;
            }
            *current = status;
            true
        })
    }

    /// Fold one lone-key edge into the status ([`solo_health`]) and publish it when the settings
    /// page needs it.
    fn solo_edge(&self, publish: Publish<'_>, edge: SoloEdge, key: SoloKey, now_ms: u64) -> Option<HotkeyStatus> {
        self.change(publish, |st| solo_health(st, edge, key, now_ms))
    }

    /// A release sent for a key that read as up: the settings page no longer shows it held.
    pub fn released_by_reading(&self, bridge: &Bridge, source: held::Source) {
        self.change(&|event| bridge.publish(event), |st| {
            match source {
                held::Source::Chord(TakeKind::Dictation) => st.pressed = false,
                held::Source::Solo => st.solo_pressed = false,
                held::Source::Chord(TakeKind::Edit | TakeKind::Home | TakeKind::Translate | TakeKind::Ask) => return false,
            }
            true
        });
    }
}

/// Enter or leave recorder mode. On `true` every shortcut is unregistered and the status says so;
/// on `false` the saved chords are registered again. Idempotent, so a recorder that cancels twice
/// (Esc + blur) is harmless.
pub fn set_capture<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, registry: &Arc<HotkeyRegistry>, active: bool) {
    {
        let mut capturing = registry.capturing.lock();
        if *capturing == active {
            return;
        }
        *capturing = active;
    }
    if active {
        if let Err(e) = app.global_shortcut().unregister_all() {
            tracing::warn!(error = %e, "unregister_all failed");
        }
        // The recorder types chords, Right Ctrl + K among them: no lone-key edges meanwhile.
        drop(registry.solo.lock().take());
        registry.cancel.lock().dropped();
        registry.cancel_registered.lock().clear();
        let status = HotkeyStatus { backend: backend_name(), capabilities: capabilities(), capturing: true, ..HotkeyStatus::default() };
        registry.change(&|event| bridge.publish(event), move |current| {
            *current = status;
            true
        });
        tracing::info!("global hotkeys suspended for recording");
    } else {
        let current = Chords::from(&bridge.state().settings);
        apply(app, bridge, registry, &current);
    }
}

/// (Re)register the dictation chord, the voice-edit chord and the other three, replacing whatever
/// was registered before, and publish the outcome. A chord another application owns surfaces as
/// `error` / `edit_error` / …, never as a silent no-op; a chord equal to one registered before it is
/// not registered (the core refuses to save one, a hand-edited `settings.json` may still hold it).
pub fn apply<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, registry: &Arc<HotkeyRegistry>, chords: &Chords) {
    if registry.capturing() {
        // The recorder owns the keyboard right now; `set_capture(false)` re-applies the saved chords.
        return;
    }
    if let Err(e) = app.global_shortcut().unregister_all() {
        tracing::warn!(error = %e, "unregister_all failed");
    }
    registry.cancel.lock().dropped();
    registry.cancel_registered.lock().clear();
    let mut status = HotkeyStatus { backend: backend_name(), capabilities: capabilities(), ..HotkeyStatus::default() };
    let session = linux_session().map(|s| s.kind);
    match register(app, bridge, registry, &chords.hotkey, TakeKind::Dictation, session) {
        Ok(label) => status.registered = Some(label),
        Err(e) => status.error = Some(e),
    }
    if let Some(edit) = &chords.edit_hotkey {
        if Hotkey::same_chord(edit, &chords.hotkey) {
            status.edit_error = Some(format!("{edit} 与听写快捷键相同，未生效"));
        } else {
            match register(app, bridge, registry, edit, TakeKind::Edit, session) {
                Ok(label) => status.edit_registered = Some(label),
                Err(e) => status.edit_error = Some(e),
            }
        }
    }
    if let Some(copy) = &chords.copy_last_hotkey {
        // The core refuses to save one of the other two chords; a hand-edited file may hold it.
        if Hotkey::same_chord(copy, &chords.hotkey) || chords.edit_hotkey.as_ref().is_some_and(|edit| Hotkey::same_chord(copy, edit)) {
            status.copy_last_error = Some(format!("{copy} 与另一个快捷键相同，未生效"));
        } else {
            match register_copy_last(app, copy, session) {
                Ok(label) => status.copy_last_registered = Some(label),
                Err(e) => status.copy_last_error = Some(e),
            }
        }
    }
    if let Some(learn) = &chords.learn_hotkey {
        // The core refuses to save one of the other three chords; a hand-edited file may hold it.
        let taken = std::iter::once(&chords.hotkey).chain(chords.edit_hotkey.as_ref()).chain(chords.copy_last_hotkey.as_ref());
        if taken.into_iter().any(|other| Hotkey::same_chord(learn, other)) {
            status.learn_error = Some(format!("{learn} 与另一个快捷键相同，未生效"));
        } else {
            match register_learn(app, learn, session) {
                Ok(label) => status.learn_registered = Some(label),
                Err(e) => status.learn_error = Some(e),
            }
        }
    }
    // docs/dictation.md §36: the home key, a take key like the first two, registered last.
    if let Some(home) = &chords.home_hotkey {
        match home_conflict(chords) {
            Some(conflict) => status.home_error = Some(conflict),
            None => match register(app, bridge, registry, home, TakeKind::Home, session) {
                Ok(label) => status.home_registered = Some(label),
                Err(e) => status.home_error = Some(e),
            },
        }
    }
    let kept = sync_solo(bridge, registry, chords.solo_key, session, &mut status);
    registry.store_applied(&|event| bridge.publish(event), status, kept);
    // A take running across a settings change keeps its cancel key.
    sync_cancel_key(app, bridge, registry);
}

/// Install, keep or remove the lone-key hook for `key` and say so in `status`; whether the running
/// hook stayed. A running hook for the same key stays; a different key replaces it (the old hook
/// goes first: the Windows hook procedures share one state); a key that failed is tried again, and
/// so is a hook whose thread ended (docs/dictation.md §29).
fn sync_solo(bridge: &Bridge, registry: &Arc<HotkeyRegistry>, key: Option<SoloKey>, session: Option<SessionKind>, status: &mut HotkeyStatus) -> bool {
    let mut slot = registry.solo.lock();
    let kept = keeps_solo_hook(slot.as_ref().map(|hook| (hook.key(), hook.is_alive())), key);
    if !kept {
        if slot.as_ref().is_some_and(|hook| !hook.is_alive()) {
            tracing::warn!(?key, "the lone-key hook had stopped; installing it again");
        }
        drop(slot.take());
        if let Some(key) = key {
            match solo_key::watch(key, session, false, solo_sink(bridge.clone(), Arc::downgrade(registry), key)) {
                Ok(hook) => {
                    tracing::info!(key = %key, "lone-key trigger watched");
                    *slot = Some(hook);
                }
                Err(e) => {
                    tracing::warn!(key = %key, error = %e, "lone-key trigger not watched");
                    status.solo_error = Some(e);
                }
            }
        }
    }
    status.solo_registered = slot.as_ref().map(SoloHook::key);
    kept
}

/// Whether the running hook (its key, whether its thread still runs) is the one `key` wants.
pub fn keeps_solo_hook(running: Option<(SoloKey, bool)>, key: Option<SoloKey>) -> bool {
    running.is_some_and(|(running, alive)| alive && Some(running) == key)
}

/// The computer woke or the session became active again: the lone-key hook checks itself
/// (macOS: a disabled tap is installed again, docs/dictation.md §29).
pub fn refresh_solo(registry: &HotkeyRegistry) {
    if let Some(hook) = registry.solo.lock().as_ref() {
        tracing::info!(key = %hook.key(), "woken: checking the lone-key hook");
        hook.refresh();
    }
}

/// What a lone-key edge changes in `status`, for `key` at `now_ms`; whether the settings page needs
/// the new status. A hook put back clears the loss and records when; one that is being brought
/// back says why (`solo_loss`, which the page words in its own language).
pub fn solo_health(status: &mut HotkeyStatus, edge: SoloEdge, key: SoloKey, now_ms: u64) -> bool {
    match edge {
        SoloEdge::Press | SoloEdge::Release | SoloEdge::Chorded => status.solo_pressed = edge == SoloEdge::Press,
        SoloEdge::Recovered => {
            status.solo_recovered_at = Some(now_ms);
            status.solo_loss = None;
            status.solo_error = None;
            status.solo_pressed = false;
            status.solo_registered = Some(key);
        }
        SoloEdge::Lost(loss) => {
            status.solo_loss = Some(loss);
            status.solo_pressed = false;
        }
    }
    true
}

/// Whether a permission read should try the lone-key trigger again: Accessibility (which the macOS
/// event tap needs) has just turned granted, a key is set, no hook watches it, and the recorder does
/// not own the keys. Granting the permission then needs no restart and no settings change; an
/// unchanged grant is not retried on every read.
pub fn solo_retry_wanted(previous: Option<PermissionState>, now: PermissionState, key: Option<SoloKey>, watching: bool, capturing: bool) -> bool {
    now == PermissionState::Granted && previous != Some(PermissionState::Granted) && key.is_some() && !watching && !capturing
}

/// Every `permissions_status` read (the home page's notice and the setup guide poll it): once
/// Accessibility is newly granted, watch a lone-key trigger that could not be watched without it,
/// and publish the status either way it goes.
pub fn after_permission_read(bridge: &Bridge, registry: &Arc<HotkeyRegistry>, accessibility: PermissionState) {
    let previous = registry.accessibility.lock().replace(accessibility);
    let key = bridge.state().settings.solo_key;
    let watching = registry.solo.lock().is_some();
    if !solo_retry_wanted(previous, accessibility, key, watching, registry.capturing()) {
        return;
    }
    tracing::info!(?key, "Accessibility granted: watching the lone-key trigger again");
    let mut status = registry.status();
    status.solo_error = None;
    let kept = sync_solo(bridge, registry, key, linux_session().map(|s| s.kind), &mut status);
    registry.store_applied(&|event| bridge.publish(event), status, kept);
}

/// Where the hook's edges go: the settings page's `solo_pressed` (and the hook's health), then the
/// core as dictation `HotkeyEdge`s (a chord as `chorded`). Holds the registry weakly: the hook
/// lives inside it.
fn solo_sink(bridge: Bridge, registry: Weak<HotkeyRegistry>, key: SoloKey) -> impl Fn(SoloEdge) + Send + 'static {
    move |edge| {
        let Some(registry) = registry.upgrade() else { return };
        if registry.capturing() {
            return;
        }
        registry.solo_edge(&|event| bridge.publish(event), edge, key, now_ms());
        let command = match edge {
            SoloEdge::Press => {
                registry.held_pressed(held::Source::Solo, voltip_hooks::HeldKey::Solo(key), TakeKind::Dictation);
                edge_command(true, EdgeSource::Hotkey, TakeKind::Dictation)
            }
            SoloEdge::Release => {
                registry.held_released(held::Source::Solo);
                edge_command(false, EdgeSource::Hotkey, TakeKind::Dictation)
            }
            SoloEdge::Chorded => {
                registry.held_released(held::Source::Solo);
                chorded_command()
            }
            // The hook's health is the status's alone; a take held across the gap ends when the
            // key reads as up (crate::held).
            SoloEdge::Recovered | SoloEdge::Lost(_) => return,
        };
        if let Err(e) = bridge.dispatch(command) {
            tracing::warn!(error = %e, ?edge, "lone-key edge not accepted");
        }
    }
}

/// The core command for "another key joined the held lone-key trigger" (docs/dictation.md §13.1).
pub fn chorded_command() -> UiCommand {
    UiCommand::HotkeyEdge { pressed: false, at_ms: now_ms(), source: EdgeSource::Hotkey, purpose: TakeKind::Dictation, chorded: true, joined: None }
}

/// Arm the cancel key for a take in `phase`, or release it once the take can no longer be cancelled.
pub fn follow_phase<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, registry: &Arc<HotkeyRegistry>, phase: &DictationPhase) {
    registry.cancel.lock().want(cancel_key_wanted(phase));
    sync_cancel_key(app, bridge, registry);
}

fn sync_cancel_key<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, registry: &Arc<HotkeyRegistry>) {
    let Some(step) = registry.cancel.lock().step(registry.capturing()) else { return };
    match step {
        CancelKeyStep::Register => {
            // Pure Wayland grabs nothing; the compositor shortcut would have to run `--cancel`.
            if linux_session().is_some_and(|s| s.kind == SessionKind::Wayland) {
                return;
            }
            let mut accepted = Vec::new();
            for shortcut in cancel_shortcuts(&Chords::from(&bridge.state().settings)) {
                let bridge = bridge.clone();
                let result = app.global_shortcut().on_shortcut(shortcut.as_str(), move |_app, _shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if let Err(e) = bridge.dispatch(UiCommand::DictationCancel) {
                        tracing::warn!(error = %e, "cancel key not accepted");
                    }
                });
                match result {
                    Ok(()) => accepted.push(shortcut),
                    // Another application (or the system) owns this combination; the others still work.
                    Err(e) => tracing::warn!(shortcut = %shortcut, error = %e, "cancel key registration failed"),
                }
            }
            tracing::info!(shortcuts = ?accepted, "cancel key registered for the take");
            *registry.cancel_registered.lock() = accepted;
        }
        CancelKeyStep::Unregister => {
            let registered = std::mem::take(&mut *registry.cancel_registered.lock());
            for shortcut in &registered {
                if let Err(e) = app.global_shortcut().unregister(shortcut.as_str()) {
                    tracing::warn!(shortcut = %shortcut, error = %e, "cancel key unregister failed");
                }
            }
            tracing::info!(shortcuts = ?registered, "cancel key released");
        }
    }
    // A failed registration is not retried until the next phase change, never in a loop.
    registry.cancel.lock().done(step);
}

/// Register one chord whose edges go to the core as `purpose`; the display label, or why not.
fn register<R: Runtime>(
    app: &AppHandle<R>,
    bridge: &Bridge,
    registry: &Arc<HotkeyRegistry>,
    text: &str,
    purpose: TakeKind,
    session: Option<SessionKind>,
) -> Result<String, String> {
    let hotkey = Hotkey::parse(text).map_err(|e| format!("{text}: {e}"))?;
    let label = hotkey.display();
    let remote = match purpose {
        TakeKind::Dictation => toggle_command(),
        TakeKind::Edit => edit_toggle_command(),
        TakeKind::Home => home_toggle_command(),
        TakeKind::Translate => translate_toggle_command(),
        TakeKind::Ask => ask_toggle_command(),
    };
    // Pure Wayland: nothing to grab from, and the plugin would answer `Ok` anyway (§14).
    if let Some(blocked) = session_block(session, &label, &remote) {
        // `error` is the HotkeyStatus text the settings page shows; the log carries it too (the
        // Wayland smoke reads it from there).
        tracing::warn!(hotkey = %label, purpose = purpose.as_str(), backend = %backend_name(), error = %blocked, "no global hotkey on this session; the compositor must run {remote}");
        return Err(blocked);
    }
    let bridge_for_handler = bridge.clone();
    let registry_for_handler = registry.clone();
    let shortcut = hotkey.to_tauri_shortcut();
    let held_key = voltip_hooks::HeldKey::Chord(hotkey.key.clone());
    let result = app.global_shortcut().on_shortcut(shortcut.as_str(), move |_app, _shortcut, event| {
        let pressed = event.state() == ShortcutState::Pressed;
        if pressed {
            registry_for_handler.held_pressed(held::Source::Chord(purpose), held_key.clone(), purpose);
        } else {
            registry_for_handler.held_released(held::Source::Chord(purpose));
        }
        // `pressed` on the settings page is the dictation chord's.
        if purpose == TakeKind::Dictation {
            registry_for_handler.change(&|event| bridge_for_handler.publish(event), |st| {
                st.pressed = pressed;
                true
            });
        }
        if let Err(e) = bridge_for_handler.dispatch(edge_command(pressed, EdgeSource::Hotkey, purpose)) {
            tracing::warn!(error = %e, pressed, purpose = purpose.as_str(), "hotkey edge not accepted");
        }
    });
    match result {
        Ok(()) => {
            tracing::info!(hotkey = %label, shortcut = %shortcut, purpose = purpose.as_str(), "global hotkey registered");
            if let Some(caveat) = session_caveat(session, &remote) {
                tracing::warn!(hotkey = %label, "{caveat}");
            }
            Ok(label)
        }
        Err(e) => {
            tracing::warn!(hotkey = %label, error = %e, purpose = purpose.as_str(), "global hotkey registration failed");
            Err(format!("{label} 未能生效：{e}"))
        }
    }
}

/// Register the 复制上一条结果 chord (docs/dictation.md §28): its press copies the newest result;
/// the display label, or why not.
fn register_copy_last<R: Runtime>(app: &AppHandle<R>, text: &str, session: Option<SessionKind>) -> Result<String, String> {
    let hotkey = Hotkey::parse(text).map_err(|e| format!("{text}: {e}"))?;
    let label = hotkey.display();
    let remote = copy_last_command();
    if let Some(blocked) = session_block(session, &label, &remote) {
        tracing::warn!(hotkey = %label, backend = %backend_name(), error = %blocked, "no global hotkey on this session; the compositor must run {remote}");
        return Err(blocked);
    }
    let shortcut = hotkey.to_tauri_shortcut();
    let result = app.global_shortcut().on_shortcut(shortcut.as_str(), move |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            crate::copy_last::run(app, "hotkey");
        }
    });
    match result {
        Ok(()) => {
            tracing::info!(hotkey = %label, shortcut = %shortcut, "copy-last hotkey registered");
            if let Some(caveat) = session_caveat(session, &remote) {
                tracing::warn!(hotkey = %label, "{caveat}");
            }
            Ok(label)
        }
        Err(e) => {
            tracing::warn!(hotkey = %label, error = %e, "copy-last hotkey registration failed");
            Err(format!("{label} 未能生效：{e}"))
        }
    }
}

/// The transition of the 从选中文字学习 chord that starts it (docs/dictation.md §35): the press, or
/// the release where the X11 key grab holds the keyboard until the key is up.
pub fn learn_fires_on(timing: SelectionTiming) -> ShortcutState {
    match timing {
        SelectionTiming::AtPress => ShortcutState::Pressed,
        SelectionTiming::AfterKeyUp => ShortcutState::Released,
    }
}

/// Register the 从选中文字学习 chord (docs/dictation.md §35); the display label, or why not.
fn register_learn<R: Runtime>(app: &AppHandle<R>, text: &str, session: Option<SessionKind>) -> Result<String, String> {
    let hotkey = Hotkey::parse(text).map_err(|e| format!("{text}: {e}"))?;
    let label = hotkey.display();
    let remote = learn_command();
    if let Some(blocked) = session_block(session, &label, &remote) {
        tracing::warn!(hotkey = %label, backend = %backend_name(), error = %blocked, "no global hotkey on this session; the compositor must run {remote}");
        return Err(blocked);
    }
    let shortcut = hotkey.to_tauri_shortcut();
    let fires = learn_fires_on(selection_timing_for(session));
    let result = app.global_shortcut().on_shortcut(shortcut.as_str(), move |app, _shortcut, event| {
        if event.state() == fires {
            crate::learn_selection(app, voltip_core::EdgeSource::Hotkey);
        }
    });
    match result {
        Ok(()) => {
            tracing::info!(hotkey = %label, shortcut = %shortcut, fires = ?fires, "learn hotkey registered");
            if let Some(caveat) = session_caveat(session, &remote) {
                tracing::warn!(hotkey = %label, "{caveat}");
            }
            Ok(label)
        }
        Err(e) => {
            tracing::warn!(hotkey = %label, error = %e, "learn hotkey registration failed");
            Err(format!("{label} 未能生效：{e}"))
        }
    }
}

/// Watch the bridge for settings changes and keep the OS registration in sync.
pub fn follow_settings<R: Runtime>(app: AppHandle<R>, bridge: Bridge, registry: Arc<HotkeyRegistry>) {
    if let Some(session) = linux_session() {
        tracing::info!(
            session = %session,
            x11_grab = ?session.kind.x11_grab(),
            backend = %backend_name(),
            toggle = %toggle_command(),
            edit_toggle = %edit_toggle_command(),
            home_toggle = %home_toggle_command(),
            translate_toggle = %translate_toggle_command(),
            ask_toggle = %ask_toggle_command(),
            selection_timing = ?selection_timing_for(Some(session.kind)),
            "linux session"
        );
    }
    let mut events = bridge.events();
    let mut current = Chords::from(&bridge.state().settings);
    apply(&app, &bridge, &registry, &current);
    tauri::async_runtime::spawn(async move {
        loop {
            let next = match events.recv().await {
                Ok(UiEvent::Settings(s)) => Some(Chords::from(&*s)),
                Ok(UiEvent::State(state)) => {
                    follow_phase(&app, &bridge, &registry, &state.dictation.phase);
                    Some(Chords::from(&state.settings))
                }
                Ok(UiEvent::Dictation(status)) => {
                    follow_phase(&app, &bridge, &registry, &status.phase);
                    None
                }
                Ok(_) => None,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // Catch up from the cached state rather than replaying stale phases.
                    follow_phase(&app, &bridge, &registry, &bridge.state().dictation.phase);
                    None
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            };
            if let Some(chords) = next
                && chords != current
            {
                current = chords;
                apply(&app, &bridge, &registry, &current);
            }
        }
    });
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use voltip_platform::solo_key::SoloLoss;

    use super::*;

    /// docs/dictation.md §29: the settings page hears how the lone-key hook is: being brought
    /// back (`solo_loss` says why; the page words it in its own language), back
    /// (`solo_recovered_at`, no loss, not pressed), and a press still lights `solo_pressed`.
    #[test]
    fn the_lone_key_status_follows_the_hook_s_health() {
        let key = SoloKey::RightCtrl;
        let mut st = HotkeyStatus { solo_registered: Some(key), ..HotkeyStatus::default() };
        assert!(solo_health(&mut st, SoloEdge::Press, key, 10));
        assert!(st.solo_pressed);
        assert!(solo_health(&mut st, SoloEdge::Lost(SoloLoss::Hook), key, 20));
        assert_eq!((st.solo_loss, st.solo_error.as_deref()), (Some(SoloLoss::Hook), None), "a reason, not shell text");
        assert!(!st.solo_pressed, "a hook that is gone holds nothing");
        assert_eq!(st.solo_recovered_at, None);
        assert!(solo_health(&mut st, SoloEdge::Recovered, key, 30));
        assert_eq!(
            (st.solo_loss, st.solo_error.as_deref(), st.solo_recovered_at, st.solo_pressed, st.solo_registered),
            (None, None, Some(30), false, Some(key))
        );
        assert!(solo_health(&mut st, SoloEdge::Press, key, 40));
        assert!(solo_health(&mut st, SoloEdge::Chorded, key, 50));
        assert!(!st.solo_pressed);
        assert_eq!(st.solo_recovered_at, Some(30), "an ordinary edge keeps the last recovery");
        for loss in [SoloLoss::Accessibility, SoloLoss::Display] {
            let mut other = HotkeyStatus::default();
            assert!(solo_health(&mut other, SoloEdge::Lost(loss), SoloKey::Fn, 1));
            assert_eq!((other.solo_loss, other.solo_error), (Some(loss), None));
        }
    }

    /// Goal review 2026-10-30 (macOS, docs/dictation.md §29.3): the lone key's hook is being
    /// brought back (its tap is refused again and again) and another shortcut changes. The hook for
    /// the same key stays, and so does what its edges said: still being brought back, held, last
    /// put back. The rebuilt status used to drop `solo_loss`, and the settings page said the key
    /// worked while it did not. Only the hook's own `Recovered` clears the loss; a hook installed
    /// anew starts from its own edges.
    #[test]
    fn regression_a_lone_key_being_brought_back_stays_so_when_another_shortcut_changes() {
        let key = SoloKey::RightCtrl;
        let registry = HotkeyRegistry::default();
        let published = Mutex::new(Vec::new());
        let publish = |event: UiEvent| published.lock().push(event);
        let rebuilt = |chord: &str, solo: SoloKey| HotkeyStatus { registered: Some(chord.into()), solo_registered: Some(solo), ..HotkeyStatus::default() };
        registry.store_applied(&publish, rebuilt("Ctrl+Alt+Space", key), false);
        assert!(registry.solo_edge(&publish, SoloEdge::Recovered, key, 10).is_some());
        let lost = registry.solo_edge(&publish, SoloEdge::Lost(SoloLoss::Accessibility), key, 20).unwrap();
        assert_eq!(lost.solo_loss, Some(SoloLoss::Accessibility));

        // The dictation shortcut changes while every retry still fails: no `Recovered` comes.
        let applied = registry.store_applied(&publish, rebuilt("Ctrl+Alt+V", key), true).unwrap();
        assert_eq!(applied.registered.as_deref(), Some("Ctrl+Alt+V"), "the new chord");
        assert_eq!(applied.solo_loss, Some(SoloLoss::Accessibility), "still being brought back, not working");
        assert_eq!((applied.solo_recovered_at, applied.solo_registered), (Some(10), Some(key)));
        assert_eq!(registry.status(), applied, "what is stored");
        assert_eq!(published.lock().last(), Some(&UiEvent::Hotkey(applied.clone())), "is what is published");

        // Held across the change: still held, until its release.
        registry.solo_edge(&publish, SoloEdge::Press, key, 30);
        assert!(registry.store_applied(&publish, rebuilt("Ctrl+Alt+B", key), true).unwrap().solo_pressed);
        assert!(!registry.solo_edge(&publish, SoloEdge::Release, key, 40).unwrap().solo_pressed);

        // Its own recovery clears the loss and keeps the new chord.
        let back = registry.solo_edge(&publish, SoloEdge::Recovered, key, 50).unwrap();
        assert_eq!((back.solo_loss, back.solo_recovered_at, back.registered.as_deref()), (None, Some(50), Some("Ctrl+Alt+B")));

        // A hook installed anew (another key, a thread that ended, after the recorder) owes nothing
        // to the old one.
        registry.solo_edge(&publish, SoloEdge::Lost(SoloLoss::Hook), key, 60);
        let replaced = registry.store_applied(&publish, rebuilt("Ctrl+Alt+B", SoloKey::RightAlt), false).unwrap();
        assert_eq!((replaced.solo_loss, replaced.solo_recovered_at, replaced.solo_pressed), (None, None, false));
    }

    /// Goal review 2026-10-30, round 2: the settings page hears the status changes in the order they
    /// were made. `apply` stored its rebuilt status and published it after letting the lock go, so
    /// a hook's `Lost` (which macOS sends once, at the first failed rebuild) could land in between
    /// and be published first; the older snapshot, published last, then stood in the bridge's cache
    /// and the page said the key worked. Here `apply`'s publish waits up to 300 ms for the hook's
    /// edge to be published; the cache ends with the loss, and it equals what the shell knows.
    #[tokio::test(flavor = "multi_thread")]
    async fn regression_a_hook_edge_is_never_overtaken_by_an_older_rebuilt_status() {
        use std::sync::mpsc;
        use std::time::Duration;

        let dir = tempfile::tempdir().unwrap();
        voltip_core::SettingsStore::new(dir.path())
            .save(&Settings { relay_enabled: false, engines: voltip_core::dictation::fakes::fake_engines(), ..Settings::default() })
            .unwrap();
        let bridge = Bridge::start(voltip_core::CoreConfig::new(dir.path().to_path_buf()), Arc::new(voltip_identity::MemorySecretStore::new())).unwrap();
        let registry = Arc::new(HotkeyRegistry::default());
        let key = SoloKey::RightCtrl;
        let rebuilt = move |chord: &str| HotkeyStatus { registered: Some(chord.into()), solo_registered: Some(key), ..HotkeyStatus::default() };
        registry.store_applied(&|event| bridge.publish(event), rebuilt("Ctrl+Alt+Space"), false);
        registry.solo_edge(&|event| bridge.publish(event), SoloEdge::Recovered, key, 10);

        let (publishing_tx, publishing_rx) = mpsc::channel();
        let (edge_tx, edge_rx) = mpsc::channel();
        // `apply` after another chord changed, the hook kept: its publish is slow.
        let apply = std::thread::spawn({
            let (bridge, registry) = (bridge.clone(), registry.clone());
            move || {
                let slow = |event: UiEvent| {
                    publishing_tx.send(()).unwrap();
                    let _ = edge_rx.recv_timeout(Duration::from_millis(300));
                    bridge.publish(event);
                };
                registry.store_applied(&slow, rebuilt("Ctrl+Alt+V"), true);
            }
        });
        // Meanwhile the tap is refused again: the hook's one `Lost`.
        publishing_rx.recv().unwrap();
        let edge = std::thread::spawn({
            let (bridge, registry) = (bridge.clone(), registry.clone());
            move || {
                registry.solo_edge(
                    &|event| {
                        bridge.publish(event);
                        let _ = edge_tx.send(());
                    },
                    SoloEdge::Lost(SoloLoss::Accessibility),
                    key,
                    20,
                );
            }
        });
        apply.join().unwrap();
        edge.join().unwrap();

        let shown = bridge.state().hotkey;
        assert_eq!(shown.solo_loss, Some(SoloLoss::Accessibility), "the page still says the key is being brought back");
        assert_eq!(shown.registered.as_deref(), Some("Ctrl+Alt+V"), "with the new chord");
        assert_eq!(shown, registry.status(), "what the page shows is what the shell knows");
        bridge.shutdown();
    }

    /// docs/dictation.md §29: a hook whose thread ended is replaced at the next sync instead of
    /// being kept for having the right key.
    #[test]
    fn regression_a_hook_whose_thread_ended_is_replaced() {
        let key = SoloKey::MouseBack;
        assert!(keeps_solo_hook(Some((key, true)), Some(key)));
        assert!(!keeps_solo_hook(Some((key, false)), Some(key)), "a dead hook is installed again");
        assert!(!keeps_solo_hook(Some((key, true)), Some(SoloKey::RightCtrl)), "another key");
        assert!(!keeps_solo_hook(Some((key, true)), None), "switched off");
        assert!(!keeps_solo_hook(None, Some(key)), "nothing runs: install");
    }

    /// User feedback 2026-09-29: granting Accessibility needs no restart, so a lone-key trigger that
    /// could not be watched without it (macOS: an active event tap) is tried again the moment a
    /// permission read first sees the grant; never while its hook runs, while the recorder owns the
    /// keys, or again on every later read of an unchanged grant.
    #[test]
    fn regression_a_lone_key_that_failed_for_the_permission_is_watched_once_it_is_granted() {
        use voltip_platform::PermissionState::{Denied, Granted, NotApplicable, NotDetermined};
        let key = Some(SoloKey::RightCtrl);
        assert!(solo_retry_wanted(Some(Denied), Granted, key, false, false));
        assert!(solo_retry_wanted(Some(NotDetermined), Granted, key, false, false));
        assert!(solo_retry_wanted(None, Granted, key, false, false), "the first read after launch");
        assert!(!solo_retry_wanted(Some(Granted), Granted, key, false, false), "an unchanged grant");
        assert!(!solo_retry_wanted(Some(Denied), Denied, key, false, false));
        assert!(!solo_retry_wanted(Some(Denied), Granted, None, false, false), "no lone key set");
        assert!(!solo_retry_wanted(Some(Denied), Granted, key, true, false), "its hook runs");
        assert!(!solo_retry_wanted(Some(Denied), Granted, key, false, true), "the recorder owns the keys");
        assert!(!solo_retry_wanted(None, NotApplicable, key, false, false), "Windows / Linux: no such permission");
    }

    /// docs/dictation.md §5: Esc cancels at any moment of a take, and only then is it taken from
    /// the other applications.
    #[test]
    fn the_cancel_key_is_held_only_while_a_take_can_be_cancelled() {
        use voltip_core::ProcessingStage;
        let listening = DictationPhase::Listening { started_at: 0, ready: true, locked: false, live: None };
        let processing = DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: 0, stage_started_at: 0, preview: None };
        assert!(cancel_key_wanted(&listening));
        assert!(cancel_key_wanted(&processing));
        assert!(!cancel_key_wanted(&DictationPhase::Idle));
        assert!(!cancel_key_wanted(&DictationPhase::Cancelled { injected_chars: 0 }));

        // Bare, and under each chord's modifiers: a `hold` take is cancelled with the chord down.
        let chords = Chords {
            hotkey: "Ctrl+Alt+Space".into(),
            edit_hotkey: Some("Ctrl+Alt+E".into()),
            solo_key: None,
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape", "Control+Alt+Escape"]);
        let chords = Chords {
            hotkey: "Alt+Shift+Z".into(),
            edit_hotkey: Some("Meta+E".into()),
            solo_key: None,
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape", "Alt+Shift+Escape", "Super+Escape"]);
        let chords = Chords { hotkey: "not a chord".into(), edit_hotkey: None, solo_key: None, copy_last_hotkey: None, learn_hotkey: None, home_hotkey: None };
        assert_eq!(cancel_shortcuts(&chords), ["Escape"]);
        // Task Manager and Force Quit stay the system's.
        let chords = Chords {
            hotkey: "Shift+Ctrl+D".into(),
            edit_hotkey: Some("Alt+Meta+E".into()),
            solo_key: None,
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape"]);
        // docs/dictation.md §13.1: a lone modifier held in `hold` adds its own; a mouse button none.
        let chords = Chords {
            hotkey: "Ctrl+Alt+Space".into(),
            edit_hotkey: None,
            solo_key: Some(SoloKey::RightShift),
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape", "Control+Alt+Escape", "Shift+Escape"]);
        let chords = Chords {
            hotkey: "Ctrl+Alt+Space".into(),
            edit_hotkey: None,
            solo_key: Some(SoloKey::MouseBack),
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape", "Control+Alt+Escape"]);
        assert_eq!(SoloKey::ALL.into_iter().filter_map(solo_modifier).count(), 4, "the four right-hand modifiers");
        // docs/dictation.md §36: the home key starts a take too, held in `hold`; the one-press
        // chords never hold one.
        let chords = Chords {
            hotkey: "Ctrl+Alt+Space".into(),
            edit_hotkey: None,
            solo_key: None,
            copy_last_hotkey: Some("Ctrl+Meta+V".into()),
            learn_hotkey: Some("Meta+Shift+L".into()),
            home_hotkey: Some("Alt+Shift+H".into()),
        };
        assert_eq!(cancel_shortcuts(&chords), ["Escape", "Control+Alt+Escape", "Alt+Shift+Escape"]);

        let mut key = CancelKey::default();
        assert_eq!(key.step(false), None, "idle: nothing to do");
        key.want(true);
        assert_eq!(key.step(true), None, "the chord recorder owns Esc");
        assert_eq!(key.step(false), Some(CancelKeyStep::Register));
        key.done(CancelKeyStep::Register);
        assert_eq!(key.step(false), None, "registered once per take");
        // A settings change mid-take re-registers every chord: the cancel key comes back.
        key.dropped();
        assert_eq!(key.step(false), Some(CancelKeyStep::Register));
        key.done(CancelKeyStep::Register);
        // The recorder opens mid-take: Esc is released to it.
        assert_eq!(key.step(true), Some(CancelKeyStep::Unregister));
        key.done(CancelKeyStep::Unregister);
        assert_eq!(key.step(true), None);
        key.want(false);
        assert_eq!(key.step(false), None, "the take ended while the recorder had Esc");
        key.want(true);
        key.done(CancelKeyStep::Register);
        key.want(false);
        assert_eq!(key.step(false), Some(CancelKeyStep::Unregister));
        key.done(CancelKeyStep::Unregister);
        assert_eq!(key, CancelKey::default());
    }

    /// Regression (goal review 2026-09-27): the hotkey pane's capability table was a fixture listing
    /// backends the app does not use; it now shows what this session's backend can do.
    #[test]
    fn capabilities_follow_the_session() {
        let cmd = |flag: &str| format!("voltip-desktop {flag}");
        let caps = |os: &str, session| capabilities_for(os, session, cmd);
        for (os, session) in [("windows", None), ("macos", None), ("linux", Some(SessionKind::X11)), ("linux", None), ("windows", Some(SessionKind::Wayland))] {
            let c = caps(os, session);
            assert!(c.global && c.everywhere && c.hold, "{os} {session:?}: {c:?}");
        }
        let xwayland = caps("linux", Some(SessionKind::XWayland));
        assert!(xwayland.global && xwayland.hold && !xwayland.everywhere, "{xwayland:?}");
        let wayland = caps("linux", Some(SessionKind::Wayland));
        assert!(!wayland.global && !wayland.everywhere && !wayland.hold, "{wayland:?}");
        // docs/dictation.md §13.1: no input hook on a pure Wayland session, Fn only on macOS.
        assert!(wayland.solo_keys.is_empty());
        assert!(caps("macos", None).solo_keys.contains(&SoloKey::Fn));
        assert!(!caps("windows", None).solo_keys.contains(&SoloKey::Fn) && caps("windows", None).solo_keys.contains(&SoloKey::MouseBack));
        assert_eq!(caps("linux", Some(SessionKind::XWayland)).solo_keys, caps("windows", None).solo_keys);
        assert_eq!((wayland.toggle_command.as_str(), wayland.edit_toggle_command.as_str()), ("voltip-desktop --toggle", "voltip-desktop --edit-toggle"));
        // docs/dictation.md §36: the home key's command, for the compositor shortcut.
        assert_eq!(wayland.home_toggle_command, "voltip-desktop --home-toggle");
        // docs/dictation.md §39: the translation's and the question's.
        assert_eq!(
            (wayland.translate_toggle_command.as_str(), wayland.ask_toggle_command.as_str()),
            ("voltip-desktop --translate-toggle", "voltip-desktop --ask-toggle")
        );
        assert!(capabilities().toggle_command.ends_with("--toggle"));
        assert!(capabilities().home_toggle_command.ends_with(" --home-toggle"));
    }

    /// docs/dictation.md §36: the home chord, registered after the other four, is refused when it
    /// is one of them (a hand-edited settings file; the core refuses to save one), whatever the
    /// spelling; one of its own, or none, is no conflict.
    #[test]
    fn the_home_chord_is_refused_when_it_is_another_chord() {
        let chords = |home: &str| Chords {
            hotkey: "Ctrl+Alt+Space".into(),
            edit_hotkey: Some("Ctrl+Alt+E".into()),
            solo_key: Some(SoloKey::RightCtrl),
            copy_last_hotkey: Some("Ctrl+Shift+V".into()),
            learn_hotkey: Some("Ctrl+Alt+L".into()),
            home_hotkey: Some(home.into()),
        };
        for taken in ["Ctrl+Alt+Space", "alt+ctrl+space", "Ctrl+Alt+E", "Ctrl+Shift+V", "control + alt + l"] {
            assert_eq!(home_conflict(&chords(taken)), Some(format!("{taken} 与另一个快捷键相同，未生效")), "{taken}");
        }
        assert_eq!(home_conflict(&chords("Ctrl+Alt+H")), None);
        assert_eq!(home_conflict(&Chords { home_hotkey: None, ..chords("Ctrl+Alt+H") }), None, "no home chord");
        // Unassigned chords take nothing.
        let alone = Chords { edit_hotkey: None, copy_last_hotkey: None, learn_hotkey: None, ..chords("Ctrl+Alt+E") };
        assert_eq!(home_conflict(&alone), None);
    }

    #[test]
    fn backend_name_table() {
        assert_eq!(backend_name_for("windows", None), "global-shortcut · Windows · RegisterHotKey");
        assert_eq!(
            backend_name_for("windows", Some(SessionKind::Wayland)),
            "global-shortcut · Windows · RegisterHotKey",
            "the session means nothing off Linux"
        );
        assert_eq!(backend_name_for("macos", None), "global-shortcut · macOS · Carbon");
        assert_eq!(backend_name_for("linux", None), "global-shortcut · Linux · X11");
        assert_eq!(backend_name_for("linux", Some(SessionKind::X11)), "global-shortcut · Linux · X11");
        assert_eq!(backend_name_for("linux", Some(SessionKind::XWayland)), "global-shortcut · Linux · XWayland");
        assert_eq!(backend_name_for("linux", Some(SessionKind::Wayland)), "global-shortcut · Linux · Wayland");
        assert_eq!(backend_name(), backend_name_for(std::env::consts::OS, linux_session().map(|s| s.kind)));
    }

    #[test]
    fn wayland_blocks_registration_and_names_the_toggle_command() {
        let toggle = "voltip-desktop --toggle";
        let reason = session_block(Some(SessionKind::Wayland), "Ctrl+Alt+Space", toggle).unwrap();
        assert_eq!(
            reason,
            "Ctrl+Alt+Space 未能生效：纯 Wayland 会话不允许应用设置全局快捷键。请在系统设置的自定义快捷键里把 Ctrl+Alt+Space 绑定到命令 `voltip-desktop --toggle`"
        );
        assert_eq!(session_block(Some(SessionKind::XWayland), "Ctrl+Alt+Space", toggle), None);
        assert_eq!(session_block(Some(SessionKind::X11), "Ctrl+Alt+Space", toggle), None);
        assert_eq!(session_block(None, "Ctrl+Alt+Space", toggle), None, "headless / other platforms: let the plugin answer");

        let caveat = session_caveat(Some(SessionKind::XWayland), toggle).unwrap();
        assert!(caveat.contains("XWayland") && caveat.contains("`voltip-desktop --toggle`"), "{caveat}");
        assert_eq!(session_caveat(Some(SessionKind::X11), toggle), None);
        assert_eq!(session_caveat(Some(SessionKind::Wayland), toggle), None);
        assert_eq!(session_caveat(None, toggle), None);
        assert!(toggle_command().ends_with(" --toggle"));
        assert!(edit_toggle_command().ends_with(" --edit-toggle"));
        assert!(home_toggle_command().ends_with(" --home-toggle"));
        assert!(translate_toggle_command().ends_with(" --translate-toggle"));
        assert!(ask_toggle_command().ends_with(" --ask-toggle"));
        let edit = session_block(Some(SessionKind::Wayland), "Ctrl+Alt+E", "voltip-desktop --edit-toggle").unwrap();
        assert!(edit.contains("Ctrl+Alt+E") && edit.contains("`voltip-desktop --edit-toggle`"), "{edit}");
        if !cfg!(target_os = "linux") {
            assert_eq!(linux_session(), None);
        }
    }

    /// docs/dictation.md §19: X11 grabs the keyboard while the hotkey is down — the copy waits for
    /// the key-up there (XWayland too); elsewhere it goes out at the press.
    #[test]
    fn the_learn_chord_fires_when_the_copy_can_reach_the_application() {
        assert_eq!(learn_fires_on(SelectionTiming::AtPress), ShortcutState::Pressed);
        assert_eq!(learn_fires_on(SelectionTiming::AfterKeyUp), ShortcutState::Released, "the X11 grab ends at the key-up");
        assert_eq!(learn_fires_on(selection_timing_for(Some(SessionKind::X11))), ShortcutState::Released);
        assert_eq!(learn_fires_on(selection_timing_for(None)), ShortcutState::Pressed);
    }

    #[test]
    fn selection_timing_follows_the_x11_grab() {
        assert_eq!(selection_timing_for(Some(SessionKind::X11)), SelectionTiming::AfterKeyUp);
        assert_eq!(selection_timing_for(Some(SessionKind::XWayland)), SelectionTiming::AfterKeyUp);
        assert_eq!(selection_timing_for(Some(SessionKind::Wayland)), SelectionTiming::AtPress, "the compositor shortcut runs --edit-toggle");
        assert_eq!(selection_timing_for(None), SelectionTiming::AtPress, "Windows / macOS");
        let settings = Settings { hotkey: "Ctrl+Alt+Space".into(), edit_hotkey: None, solo_key: Some(SoloKey::RightCtrl), ..Settings::default() };
        assert_eq!(
            Chords::from(&settings),
            Chords {
                hotkey: "Ctrl+Alt+Space".into(),
                edit_hotkey: None,
                solo_key: Some(SoloKey::RightCtrl),
                copy_last_hotkey: None,
                learn_hotkey: None,
                home_hotkey: None
            }
        );
        // docs/dictation.md §36: the home chord comes from the settings like the others.
        let settings = Settings { home_hotkey: Some("Ctrl+Alt+H".into()), ..settings };
        assert_eq!(Chords::from(&settings).home_hotkey.as_deref(), Some("Ctrl+Alt+H"));
        assert!(matches!(
            chorded_command(),
            UiCommand::HotkeyEdge { pressed: false, chorded: true, purpose: TakeKind::Dictation, source: EdgeSource::Hotkey, .. }
        ));
        for (pressed, purpose) in [(true, TakeKind::Edit), (false, TakeKind::Dictation), (true, TakeKind::Home)] {
            assert!(
                matches!(edge_command(pressed, EdgeSource::Hotkey, purpose), UiCommand::HotkeyEdge { pressed: p, purpose: q, .. } if p == pressed && q == purpose)
            );
        }
    }
}

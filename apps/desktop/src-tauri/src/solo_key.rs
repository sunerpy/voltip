//! The lone-key trigger (docs/dictation.md §13.1): `Settings.solo_key` names a right-hand
//! modifier, Fn or a mouse button that drives a take on its own, next to the chord. The
//! global-shortcut plugin registers chords only, so this module watches the key through the
//! platform's low-level input hook (the `voltip-hooks` crate, whose real-hook tests CI runs on
//! Windows, macOS and Xvfb) and forwards its press / release / chorded edges:
//!
//! - Windows: `WH_KEYBOARD_LL` and `WH_MOUSE_LL` on a thread of their own. A mouse trigger is
//!   swallowed (a held back button would navigate the browser back); a modifier is passed on, and
//!   an unassigned key is tapped while it is held so Windows sees no lone Alt / Win / Shift.
//! - macOS: an active `CGEventTap`, which needs the Accessibility permission the paste already
//!   needs. The mouse trigger is dropped, keys are passed on.
//! - Linux: XInput 2 raw events on the root window (they arrive whichever window has the focus)
//!   and, for a mouse trigger, a passive button grab that keeps the button from other clients.
//!   XWayland only sees input over X11 windows; a pure Wayland session has no hook at all.
//!
//! A second key that joins the held one says what the take is for ([`ModeCombos`]). It is offered
//! where the hook can keep it from the application in front ([`combos_available`]: Windows and
//! macOS). [`Recorder`] runs the same hook for the settings page's recorder (docs/dictation.md
//! §39.9).
//!
//! Voltip's own paste and copy chords do not count, so a paste never looks like a chord. A remote
//! desktop's keys do, although Windows calls them injected.
//!
//! The hooks keep themselves alive (docs/dictation.md §29): Windows puts back a hook the system
//! removed, and does so again after a wake and an unlock; macOS installs a disabled tap again and
//! keeps trying while it is refused; X11 reconnects. Each reports [`SoloEdge::Recovered`] /
//! [`SoloEdge::Lost`]: the status changes and the core forgets a press still waiting for
//! its second key or release. A hook whose thread ended anyway is
//! [`SoloHook::is_alive`] `false`, and the next settings sync installs a new one.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread::JoinHandle;

use voltip_core::{CapturedKeys, SoloCombo, SoloKey, TakeKind};
use voltip_inject::{SessionKind, X11Grab};
use voltip_platform::solo_key::SoloEdge;

/// How the settings page and the log name a key (the core stores the wire name).
pub fn label(key: SoloKey, os: &str) -> &'static str {
    match (key, os) {
        (SoloKey::RightCtrl, _) => "右 Ctrl",
        (SoloKey::RightAlt, "macos") => "右 Option",
        (SoloKey::RightAlt, _) => "右 Alt",
        (SoloKey::RightShift, _) => "右 Shift",
        (SoloKey::RightMeta, "macos") => "右 Command",
        (SoloKey::RightMeta, "windows") => "右 Win",
        (SoloKey::RightMeta, _) => "右 Super",
        (SoloKey::Fn, _) => "Fn",
        (SoloKey::MouseMiddle, _) => "鼠标中键",
        (SoloKey::MouseBack, _) => "鼠标后退键",
        (SoloKey::MouseForward, _) => "鼠标前进键",
    }
}

/// The keys this binary can watch on `os` in `session`: none on a pure Wayland session (no input
/// hook reaches other applications there) and none where no backend exists.
pub fn available(os: &str, session: Option<SessionKind>) -> Vec<SoloKey> {
    let host = match os {
        "macos" => voltip_platform::HostOs::Macos,
        "windows" => voltip_platform::HostOs::Windows,
        "linux" if session.map(SessionKind::x11_grab) != Some(X11Grab::Unavailable) => voltip_platform::HostOs::Linux,
        _ => voltip_platform::HostOs::Other,
    };
    SoloKey::available_on(host)
}

/// Why `key` cannot be watched on `os` in `session` (`HotkeyStatus.solo_error`), or `None`.
pub fn unavailable(key: SoloKey, os: &str, session: Option<SessionKind>) -> Option<String> {
    if available(os, session).contains(&key) {
        return None;
    }
    let name = label(key, os);
    Some(match (key, os) {
        (SoloKey::Fn, "windows" | "linux") => format!("{name} 只在 macOS 上可用：PC 键盘的 Fn 键不经过系统"),
        (_, "linux") => format!("{name} 无法单独触发：纯 Wayland 会话不允许应用监听全局按键。请在系统设置里为 Voltip 的命令绑定快捷键"),
        _ => format!("{name} 无法单独触发：这个平台没有全局输入钩子"),
    })
}

/// The second keys that can join the lone key on `os` (docs/dictation.md §13.1): every one where the
/// hook keeps it from the application in front. X11 raw events only observe, so a space pressed
/// with the lone key would be typed as well: none there, and none without a hook.
pub fn combos_available(os: &str) -> Vec<SoloCombo> {
    match os {
        "windows" | "macos" => SoloCombo::ALL.to_vec(),
        _ => Vec::new(),
    }
}

/// The second keys the settings assign (`Settings.translate_combo`, `Settings.ask_combo`,
/// `Settings.translate_selection_combo`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ModeCombos {
    /// Makes the take a translation.
    pub translate: Option<SoloCombo>,
    /// Makes it a question.
    pub ask: Option<SoloCombo>,
    /// Translates the selected text instead (docs/dictation.md §39.11).
    pub translate_selection: Option<SoloCombo>,
}

impl ModeCombos {
    /// None is set.
    pub fn is_empty(self) -> bool {
        self == Self::default()
    }

    /// The keys a hook on `os` watches for: any other key stays part of a shortcut.
    pub fn watched(self, os: &str) -> Vec<SoloCombo> {
        let available = combos_available(os);
        self.translate.into_iter().chain(self.ask).chain(self.translate_selection).filter(|combo| available.contains(combo)).collect()
    }

    /// What a take is for once `combo` has joined.
    pub fn kind(self, combo: SoloCombo) -> Option<TakeKind> {
        if self.translate == Some(combo) {
            Some(TakeKind::Translate)
        } else if self.ask == Some(combo) {
            Some(TakeKind::Ask)
        } else if self.translate_selection == Some(combo) {
            Some(TakeKind::TranslateSelection)
        } else {
            None
        }
    }
}

/// Why the second keys `combos` do not work on `os` in `session` (`HotkeyStatus.combos_error`), or
/// `None`. `key` is the lone key set, `watched` whether its hook runs.
pub fn combos_error(combos: ModeCombos, os: &str, session: Option<SessionKind>, key: Option<SoloKey>, watched: bool) -> Option<String> {
    if combos.is_empty() {
        return None;
    }
    let why = if combos_available(os).is_empty() {
        match (os, session.map(SessionKind::x11_grab)) {
            ("linux", Some(X11Grab::Unavailable)) => "纯 Wayland 会话不允许应用监听全局按键。请在系统设置的自定义快捷键里绑定翻译、AI 助手和翻译选中文字的命令",
            ("linux", _) => "Linux 上无法拦住和主键一起按下的键，前台应用也会收到它。请为翻译、AI 助手和翻译选中文字设置组合键",
            _ => "这个平台没有全局输入钩子",
        }
    } else if key.is_none() {
        "还没有设置主键"
    } else if !watched {
        "主键没有生效"
    } else {
        return None;
    };
    Some(format!("第二键未生效：{why}"))
}

/// A hook's threads: the platform's, and the one that forwards what it reports. Dropping it removes
/// the hook and joins both.
struct HookThread {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    backend: Option<voltip_hooks::Backend>,
    forwarder: Option<JoinHandle<()>>,
    /// The forwarder still runs: the hook's thread has not ended.
    alive: Arc<AtomicBool>,
}

impl HookThread {
    /// Start a hook with `start` and hand everything it reports to `sink`, on a thread of its own
    /// (never the hook's: a slow sink must not delay the system's input).
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    fn start<T: Send + 'static>(
        start: impl FnOnce(mpsc::Sender<T>) -> Result<voltip_hooks::Backend, String>,
        sink: impl Fn(T) + Send + 'static,
    ) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<T>();
        let backend = start(tx)?;
        let alive = Arc::new(AtomicBool::new(true));
        let running = alive.clone();
        let forwarder = std::thread::Builder::new()
            .name("voltip-solo-key".into())
            .spawn(move || {
                for report in rx {
                    sink(report);
                }
                running.store(false, Ordering::SeqCst);
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { backend: Some(backend), forwarder: Some(forwarder), alive })
    }
}

impl Drop for HookThread {
    fn drop(&mut self) {
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        if let Some(backend) = self.backend.take() {
            // Stopping the hook drops its sender, which ends the forwarder's loop.
            backend.stop();
        }
        if let Some(forwarder) = self.forwarder.take() {
            let _ = forwarder.join();
        }
    }
}

/// The lone key's running input hook. Dropping it removes the hook and joins its threads.
pub struct SoloHook {
    key: SoloKey,
    combos: ModeCombos,
    thread: HookThread,
}

impl SoloHook {
    /// The key it watches.
    pub fn key(&self) -> SoloKey {
        self.key
    }

    /// The key it watches and the second keys that may join it: a hook that differs in either is
    /// replaced.
    pub fn watches(&self) -> (SoloKey, ModeCombos) {
        (self.key, self.combos)
    }

    /// Whether the hook's thread still runs. One that ended (it should not: every backend brings
    /// its hook back by itself) is replaced at the next settings sync.
    pub fn is_alive(&self) -> bool {
        self.thread.alive.load(Ordering::SeqCst)
    }

    /// The computer woke or the session became active again (macOS, docs/dictation.md §29): make
    /// sure the hook is installed and enabled. Windows does this on its hook thread, X11 needs
    /// nothing.
    pub fn refresh(&self) {
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        if let Some(backend) = &self.thread.backend {
            backend.refresh();
        }
    }
}

/// Watch `key`, which `combos` may join, in `session`; every edge goes to `sink`, called on a thread
/// of the hook's own. `synthetic` also counts injected input, which only the tests want. The error
/// is the `solo_error` text.
pub fn watch(
    key: SoloKey,
    combos: ModeCombos,
    session: Option<SessionKind>,
    synthetic: bool,
    sink: impl Fn(SoloEdge) + Send + 'static,
) -> Result<SoloHook, String> {
    let os = std::env::consts::OS;
    if let Some(reason) = unavailable(key, os, session) {
        return Err(reason);
    }
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        let thread = HookThread::start(|tx| voltip_hooks::start(key, &combos.watched(os), tx, synthetic), sink)
            .map_err(|e| format!("{} 无法单独触发：{e}", label(key, os)))?;
        Ok(SoloHook { key, combos, thread })
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        // `unavailable` has already refused every key here.
        let _ = (combos, synthetic, sink);
        Err(format!("{} 无法单独触发：这个平台没有全局输入钩子", label(key, os)))
    }
}

/// The hook of the settings page's recorder while it runs. Dropping it removes the hook.
pub struct Recorder {
    _thread: HookThread,
}

/// Whether the shell's hook can record on `os` in `session`. Under XWayland it would only hear keys
/// pressed over X11 windows, which Voltip's own is not; the page records chords by itself there.
pub fn recorder_available(os: &str, session: Option<SessionKind>) -> bool {
    match os {
        "windows" | "macos" => true,
        "linux" => session == Some(SessionKind::X11),
        _ => false,
    }
}

/// Record what the user presses (docs/dictation.md §39.9): every set of keys the settings can hold
/// goes to `sink`. The error says why the hook could not be installed (macOS without the
/// Accessibility permission). Not while a [`SoloHook`] runs.
pub fn record(session: Option<SessionKind>, synthetic: bool, sink: impl Fn(CapturedKeys) + Send + 'static) -> Result<Recorder, String> {
    let os = std::env::consts::OS;
    if !recorder_available(os, session) {
        return Err("这个会话没有全局输入钩子".to_owned());
    }
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        Ok(Recorder { _thread: HookThread::start(|tx| voltip_hooks::record(&combos_available(os), tx, synthetic), sink)? })
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (synthetic, sink);
        Err("这个平台没有全局输入钩子".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_platform_names_its_keys_and_says_why_one_is_missing() {
        assert_eq!(available("windows", None).len(), 7);
        assert!(available("macos", None).contains(&SoloKey::Fn));
        assert_eq!(available("linux", Some(SessionKind::X11)), available("windows", None));
        assert_eq!(available("linux", Some(SessionKind::XWayland)), available("windows", None));
        assert!(available("linux", Some(SessionKind::Wayland)).is_empty());
        assert!(available("android", None).is_empty());
        assert_eq!(unavailable(SoloKey::RightCtrl, "windows", None), None);
        assert!(unavailable(SoloKey::Fn, "windows", None).is_some_and(|e| e.contains("macOS")));
        assert!(unavailable(SoloKey::RightCtrl, "linux", Some(SessionKind::Wayland)).is_some_and(|e| e.contains("纯 Wayland")));
        assert_eq!(label(SoloKey::RightMeta, "macos"), "右 Command");
        assert_eq!(label(SoloKey::RightMeta, "windows"), "右 Win");
        assert_eq!(label(SoloKey::RightAlt, "macos"), "右 Option");
        for key in SoloKey::ALL {
            for os in ["windows", "macos", "linux"] {
                assert!(!label(key, os).is_empty());
            }
        }
    }

    /// docs/dictation.md §13.1: a second key only where it can be kept from the application in
    /// front, and only the keys the settings assign.
    #[test]
    fn second_keys_are_offered_where_the_hook_can_keep_them() {
        assert_eq!(combos_available("windows"), SoloCombo::ALL);
        assert_eq!(combos_available("macos"), SoloCombo::ALL);
        assert!(combos_available("linux").is_empty() && combos_available("android").is_empty());
        let combos = ModeCombos { translate: Some(SoloCombo::RightShift), ask: Some(SoloCombo::Space), translate_selection: Some(SoloCombo::Period) };
        assert_eq!(combos.watched("windows"), [SoloCombo::RightShift, SoloCombo::Space, SoloCombo::Period]);
        assert!(combos.watched("linux").is_empty(), "the space stays part of a shortcut");
        assert_eq!(combos.kind(SoloCombo::RightShift), Some(TakeKind::Translate));
        assert_eq!(combos.kind(SoloCombo::Space), Some(TakeKind::Ask));
        assert_eq!(combos.kind(SoloCombo::Period), Some(TakeKind::TranslateSelection));
        assert_eq!(combos.kind(SoloCombo::Comma), None);
        assert_eq!(ModeCombos::default().kind(SoloCombo::Space), None);
    }

    #[test]
    fn the_status_says_why_a_second_key_does_not_work() {
        let combos = ModeCombos { ask: Some(SoloCombo::Space), ..ModeCombos::default() };
        let key = Some(SoloKey::RightAlt);
        assert_eq!(combos_error(combos, "windows", None, key, true), None);
        assert_eq!(combos_error(combos, "windows", None, key, false).as_deref(), Some("第二键未生效：主键没有生效"));
        assert_eq!(combos_error(combos, "macos", None, None, false).as_deref(), Some("第二键未生效：还没有设置主键"));
        for session in [None, Some(SessionKind::X11), Some(SessionKind::XWayland)] {
            assert!(combos_error(combos, "linux", session, key, true).is_some_and(|e| e.contains("设置组合键")), "{session:?}");
        }
        assert!(combos_error(combos, "linux", Some(SessionKind::Wayland), None, false).is_some_and(|e| e.contains("纯 Wayland") && e.contains("命令")));
        for os in ["windows", "macos", "linux", "android"] {
            assert_eq!(combos_error(ModeCombos::default(), os, None, None, false), None, "{os}: none is set");
        }
    }

    #[test]
    fn the_shell_records_where_its_hook_hears_the_app_s_own_window() {
        assert!(recorder_available("windows", None) && recorder_available("macos", None));
        assert!(recorder_available("linux", Some(SessionKind::X11)));
        for session in [None, Some(SessionKind::XWayland), Some(SessionKind::Wayland)] {
            assert!(!recorder_available("linux", session), "{session:?}");
        }
        assert!(!recorder_available("android", None));
    }
}

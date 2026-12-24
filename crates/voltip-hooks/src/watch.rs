//! What keeps the lone-key hook alive (docs/dictation.md §29), as pure rules every host tests.
//!
//! - [`HookWatch`] (Windows): the system removes a low-level hook it finds slow without telling
//!   anyone; Raw Input on the hook thread's own window keeps arriving. Presses Raw Input sees that
//!   no hook callback saw show that the hook is not called. A hook put back that still hears nothing
//!   (another program's hook ahead of it keeps the input) is put back again less and less often.
//! - [`Called`] (Windows): the events that no hook callback saw. Raw Input's report stands for each of
//!   them at once, so nobody has to press twice.
//! - [`KeyboardReports`] (Windows): the keyboards are registered for Raw Input only while another
//!   program's window is in front, since the registration keeps the hook from being called over
//!   Voltip's own.
//! - [`recovery_for_message`] (Windows): waking from sleep and unlocking the session put the hook
//!   back as well, whatever its state.
//! - [`tap_if_trusted`] (macOS): the event tap is created only with the Accessibility permission.
//! - [`retry_after`] (macOS, X11): how long to wait before the next attempt to bring a hook back
//!   that could not be put back at once.

use std::time::{Duration, Instant};

/// Presses Raw Input reports without a hook callback before the hook is put back…
pub const LOST_AFTER_PRESSES: u32 = 3;
/// …once the first of them is at least this old. No presses, no judgement: a hook nobody presses a
/// key for is never put back.
pub const LOST_AFTER: Duration = Duration::from_secs(1);
/// The longest wait between two attempts to bring a hook back ([`retry_after`]).
pub const RETRY_CAP: Duration = Duration::from_secs(60);

/// Why a hook was put back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recovery {
    /// Raw Input reported presses that the hook was not called for. Whether the system removed it or
    /// another program's hook keeps them from it, Windows does not say.
    NotCalled,
    /// The computer woke from sleep.
    Resumed,
    /// The session was unlocked.
    Unlocked,
    /// The system stopped the hook (a disabled event tap, a lost X connection) and it was
    /// installed again.
    Reinstalled,
}

impl Recovery {
    /// The log's name for it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotCalled => "not_called",
            Self::Resumed => "resumed",
            Self::Unlocked => "unlocked",
            Self::Reinstalled => "reinstalled",
        }
    }
}

/// Whether the low-level hook still sees the input Raw Input sees (Windows). Fed from the hook
/// thread: [`HookWatch::on_hook`] for every hook callback, [`HookWatch::on_raw`] for every key or
/// button press Raw Input reports.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HookWatch {
    /// Presses since the last hook callback.
    presses: u32,
    /// When the first of them came.
    first: Option<Instant>,
    /// Verdicts no hook callback has answered since, and when the last of them came: a hook put
    /// back that still hears nothing is put back again after [`retry_after`], not at every third
    /// press.
    misses: u32,
    last: Option<Instant>,
}

impl HookWatch {
    /// A watch that has seen nothing.
    pub const fn new() -> Self {
        Self { presses: 0, first: None, misses: 0, last: None }
    }

    /// A hook callback came: the hook is there, and neither the presses before it nor the verdicts
    /// before them say anything.
    pub fn on_hook(&mut self) {
        *self = Self::new();
    }

    /// The hook was installed again (a verdict, a wake, an unlock): the presses so far say nothing
    /// about the new one. The verdicts it has not answered still count.
    pub fn on_reinstall(&mut self) {
        self.presses = 0;
        self.first = None;
    }

    /// Raw Input reported a press at `now`, a keyboard's or a program's: the hook is called for
    /// both, and on a remote desktop every press is a program's. Whether the hook is to be put back:
    /// [`LOST_AFTER_PRESSES`] presses no hook callback answered, the first of them [`LOST_AFTER`]
    /// old, and, when an earlier verdict has gone unanswered, [`retry_after`] since it. The verdict
    /// starts the count again.
    pub fn on_raw(&mut self, now: Instant) -> Option<Recovery> {
        let first = *self.first.get_or_insert(now);
        self.presses = self.presses.saturating_add(1);
        if self.presses < LOST_AFTER_PRESSES || now.saturating_duration_since(first) < LOST_AFTER {
            return None;
        }
        if let Some(last) = self.last
            && now.saturating_duration_since(last) < retry_after(self.misses)
        {
            return None;
        }
        self.on_reinstall();
        self.misses = self.misses.saturating_add(1);
        self.last = Some(now);
        Some(Recovery::NotCalled)
    }
}

/// A hook callback this much older than Raw Input's report was for another event, whose report never
/// came: a hook behind this one kept it.
pub const SAME_EVENT_MS: u32 = 1_500;

/// What a callback or a report is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    /// The trigger, a key or a mouse button.
    Trigger,
    /// Another key, by its virtual-key code.
    Key(u32),
    /// Another mouse button.
    Click,
}

/// What the hooks were called for, against Raw Input's reports (Windows). Both name an event by its
/// time on the computer's clock (`KBDLLHOOKSTRUCT.time`, `GetMessageTime`), which starts again after
/// 49 days.
///
/// The hook is called for an event before Raw Input reports it, on the same thread, so a report
/// without a callback is one that the hook missed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Called {
    /// Callbacks that Raw Input has not reported yet.
    waiting: Vec<Callback>,
}

/// One callback: for what, whether it went down, and when.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Callback {
    what: What,
    down: bool,
    time: u32,
    /// Raw Input will report it. Without that, only a report of the same time is its own.
    due: bool,
}

/// No thread is this far behind: a time that far ahead is one from before the clock's last turn.
const FAR_BEHIND_MS: u32 = 60_000;

/// Whether the event at `a` came after the one at `b`.
pub const fn later(a: u32, b: u32) -> bool {
    matches!(a.wrapping_sub(b), 1..=FAR_BEHIND_MS)
}

impl Called {
    /// The hook was called for `what` going `down` or up at `time`, and Raw Input will report it.
    pub fn awaits_report(&mut self, what: What, down: bool, time: u32) {
        self.push(Callback { what, down, time, due: true });
    }

    /// As [`Called::awaits_report`], while the device is not registered: no report is due, and this
    /// callback stands for no other event. Its own may still be reported, when the device is
    /// registered before Windows gets to the report.
    pub fn stands_alone(&mut self, what: What, down: bool, time: u32) {
        self.push(Callback { what, down, time, due: false });
    }

    /// A registration is gone: only the reports sent before are still to come.
    pub fn reports_end(&mut self) {
        self.waiting.iter_mut().for_each(|callback| callback.due = false);
    }

    fn push(&mut self, callback: Callback) {
        self.forget_before(callback.time);
        self.waiting.push(callback);
    }

    /// The callbacks too old for a report of `time`.
    fn forget_before(&mut self, time: u32) {
        self.waiting.retain(|callback| time.wrapping_sub(callback.time) as i32 <= SAME_EVENT_MS as i32);
    }

    /// Raw Input reports that `what` went `down` or up at `time`; whether the hook was called for it.
    pub fn settle(&mut self, what: What, down: bool, time: u32) -> bool {
        self.forget_before(time);
        let apart = |at: u32| (time.wrapping_sub(at) as i32).unsigned_abs();
        let may_be = |c: &Callback| (c.what, c.down) == (what, down) && (c.due || c.time == time);
        let own = self.waiting.iter().enumerate().filter(|(_, c)| may_be(c)).min_by_key(|(_, c)| apart(c.time)).map(|(i, _)| i);
        own.map(|i| self.waiting.remove(i)).is_some()
    }
}

/// Whether the keyboards are registered for Raw Input beside the keyboard hook (Windows).
///
/// Windows does not call a low-level keyboard hook while a window of the hook's own process is in
/// front and that process has the keyboards registered: the keys come as reports alone, and nothing
/// keeps a second key from the window. Without the registration the hook is called there too. So the
/// keyboards are registered only while the window in front is another program's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyboardReports {
    /// `None` until Windows was asked: something else in the process may have registered them.
    on: Option<bool>,
}

impl KeyboardReports {
    /// What to ask Windows for: to register the keyboards (`true`), to remove the registration
    /// (`false`), or nothing.
    pub fn wanted(self, own_in_front: bool) -> Option<bool> {
        let on = !own_in_front;
        (self.on != Some(on)).then_some(on)
    }

    /// Windows did it.
    pub fn now(&mut self, on: bool) {
        self.on = Some(on);
    }

    /// Whether Raw Input reports the keys to the hook's thread.
    pub fn on(self) -> bool {
        self.on == Some(true)
    }
}

/// `WM_POWERBROADCAST` (`winuser.h`).
pub const WM_POWERBROADCAST: u32 = 0x0218;
/// `PBT_APMRESUMESUSPEND`: resumed after a suspend the user started.
pub const PBT_APMRESUMESUSPEND: usize = 0x0007;
/// `PBT_APMRESUMEAUTOMATIC`: resumed, for any reason.
pub const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
/// `WM_WTSSESSION_CHANGE` (`winuser.h`).
pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
/// `WTS_SESSION_UNLOCK` (`wtsapi32.h`).
pub const WTS_SESSION_UNLOCK: usize = 0x0008;

/// What a message to the hook thread's window means for the hook (Windows): waking from sleep
/// and unlocking the session put it back; every other message, nothing.
pub fn recovery_for_message(message: u32, wparam: usize) -> Option<Recovery> {
    match (message, wparam) {
        (WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND) => Some(Recovery::Resumed),
        (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => Some(Recovery::Unlocked),
        _ => None,
    }
}

/// How long to wait before attempt `attempt` (0 = the first retry) to bring a hook back:
/// 1, 2, 4, … seconds, at most [`RETRY_CAP`].
pub fn retry_after(attempt: u32) -> Duration {
    Duration::from_secs(1u64.checked_shl(attempt).unwrap_or(u64::MAX)).min(RETRY_CAP)
}

/// The event tap that `create` makes, only while the process is `trusted` (the Accessibility
/// permission). macOS answers an attempt without it with a dialog of its own, at whatever moment
/// that is: the start after an update, or a retry in the background. The permission is asked for
/// where the user clicks to give it; until then the key counts as one the system refuses.
#[allow(clippy::result_unit_err)]
pub fn tap_if_trusted<T>(trusted: impl FnOnce() -> bool, create: impl FnOnce() -> Result<T, ()>) -> Result<T, ()> {
    if trusted() { create() } else { Err(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: Duration = Duration::from_secs(1);
    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn no_presses_no_judgement() {
        let t0 = Instant::now();
        let mut watch = HookWatch::new();
        // Hours without a key: nothing is decided, ever.
        watch.on_hook();
        assert_eq!(watch, HookWatch::new());
        // Two presses the hook missed, however old: not enough.
        assert_eq!(watch.on_raw(t0), None);
        assert_eq!(watch.on_raw(t0 + 3600 * S), None);
    }

    #[test]
    fn three_presses_the_hook_missed_over_a_second_mean_it_is_gone() {
        let t0 = Instant::now();
        let mut watch = HookWatch::new();
        assert_eq!(watch.on_raw(t0), None);
        assert_eq!(watch.on_raw(t0 + 200 * MS), None);
        // The third press, but the first one is not a second old yet.
        assert_eq!(watch.on_raw(t0 + 999 * MS), None);
        // A fourth, a second after the first: the hook is gone.
        assert_eq!(watch.on_raw(t0 + 1000 * MS), Some(Recovery::NotCalled));
        // The verdict starts the count again; the hook put back calls back.
        assert_eq!(watch.on_raw(t0 + 1100 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1200 * MS), None);
        watch.on_hook();
        assert_eq!(watch.on_raw(t0 + 1300 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1400 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2300 * MS), Some(Recovery::NotCalled));
    }

    #[test]
    fn a_hook_that_still_hears_nothing_is_put_back_less_and_less_often() {
        // Raw Input sees presses a hook put back still does not (another program's hook ahead of
        // it, a window it may not hear): the verdicts back off as `retry_after` does, from the
        // second on, until a hook callback comes.
        let t0 = Instant::now();
        let mut watch = HookWatch::new();
        let mut verdicts = Vec::new();
        for i in 0..400 {
            let at = t0 + i * 250 * MS;
            if watch.on_raw(at).is_some() {
                verdicts.push(at.duration_since(t0).as_millis());
            }
        }
        // A press every quarter second for 100 s: the first verdict a second in, each later one
        // 2, 4, 8, … s (at most a minute) after the one before.
        assert_eq!(verdicts, [1000, 3000, 7000, 15_000, 31_000, 63_000]);
        // A hook callback: the hook hears again, and the next removal is judged at once.
        watch.on_hook();
        assert_eq!(watch.on_raw(t0 + 100 * S), None);
        assert_eq!(watch.on_raw(t0 + 100 * S + 500 * MS), None);
        assert_eq!(watch.on_raw(t0 + 101 * S), Some(Recovery::NotCalled));
    }

    #[test]
    fn a_hook_put_back_starts_its_count_afresh() {
        let t0 = Instant::now();
        let mut watch = HookWatch::new();
        assert_eq!(watch.on_raw(t0), None);
        assert_eq!(watch.on_raw(t0 + 900 * MS), None);
        // Woken from sleep, the hook installed again: the two presses before say nothing about it.
        watch.on_reinstall();
        assert_eq!(watch.on_raw(t0 + 1000 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1100 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1900 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2000 * MS), Some(Recovery::NotCalled));
        // A reinstall does not forget the verdicts no callback answered: the backoff stays.
        watch.on_reinstall();
        assert_eq!(watch.on_raw(t0 + 2100 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2200 * MS), None);
        assert_eq!(watch.on_raw(t0 + 3100 * MS), None, "the second verdict waits 2 s after the first");
        assert_eq!(watch.on_raw(t0 + 4000 * MS), Some(Recovery::NotCalled));
    }

    const C: What = What::Key(0x43);

    /// Every report has its callback while the hook works, the auto-repeat of a held key included,
    /// also when the thread was behind and hears the callbacks first and the reports afterwards.
    #[test]
    fn a_report_the_hook_was_called_for_is_no_missed_one() {
        let mut called = Called::default();
        for (down, at) in [(true, 1_000), (true, 1_500), (false, 1_560), (true, 90_000), (false, 90_100)] {
            called.awaits_report(What::Trigger, down, at);
            assert!(called.settle(What::Trigger, down, at), "{down} at {at}");
        }
        let late = [(true, 100_000), (true, 100_500), (false, 100_560)];
        for (down, at) in late {
            called.awaits_report(What::Trigger, down, at);
            called.awaits_report(C, down, at);
        }
        assert!(!called.settle(What::Click, true, 100_000) && !called.settle(What::Key(0x44), true, 100_000), "each for its own");
        for (down, at) in late {
            assert!(called.settle(What::Trigger, down, at) && called.settle(C, down, at), "{down} at {at}");
        }
        assert!(!called.settle(What::Trigger, true, 102_300) && !called.settle(What::Trigger, false, 102_350), "the hook is gone");
    }

    /// A callback whose key another hook kept never comes as a report. It does not stand for a later
    /// press that the hook missed.
    #[test]
    fn an_old_callback_does_not_stand_for_a_missed_press() {
        let mut called = Called::default();
        called.awaits_report(What::Trigger, true, 5_000);
        called.awaits_report(What::Trigger, false, 5_080);
        assert!(!called.settle(What::Trigger, true, 5_081 + SAME_EVENT_MS) && !called.settle(What::Trigger, false, 5_150 + SAME_EVENT_MS));
        // Callbacks that go on coming do not keep an old one: each stands for its own report.
        let mut called = Called::default();
        called.awaits_report(What::Trigger, true, 1_000);
        for time in [1_900, 2_800] {
            called.awaits_report(What::Trigger, true, time);
            assert!(called.settle(What::Trigger, true, time));
        }
        assert!(!called.settle(What::Trigger, true, 3_000));
        // The clock starts again at zero.
        let mut called = Called::default();
        called.awaits_report(What::Trigger, true, u32::MAX - 2);
        assert!(called.settle(What::Trigger, true, 3));
        called.awaits_report(What::Trigger, true, u32::MAX - 2);
        assert!(!called.settle(What::Trigger, true, SAME_EVENT_MS + 3));
        assert!(later(3, u32::MAX - 2) && !later(u32::MAX - 2, 3) && !later(3, 3));
    }

    /// Over the app's own window the keyboards are not registered, so no report comes for what the
    /// hook was called for. Such a callback does not stand for the press that the hook misses over
    /// another program right afterwards. Its own report may still come: Windows may have sent it
    /// before the registration went, or be asked for reports between the call and the report.
    #[test]
    fn regression_a_callback_without_a_report_stands_for_its_own_event_alone() {
        let mut called = Called::default();
        called.stands_alone(What::Trigger, true, 1_000);
        called.stands_alone(What::Trigger, false, 1_080);
        assert!(called.settle(What::Trigger, false, 1_080), "its own report");
        assert!(!called.settle(What::Trigger, true, 1_300), "another press");
        // The same for one whose report was still to come when the registration went.
        let mut called = Called::default();
        called.awaits_report(C, true, 2_000);
        called.awaits_report(C, false, 2_050);
        called.reports_end();
        assert!(called.settle(C, true, 2_000), "sent before");
        assert!(!called.settle(C, false, 2_400), "another release");
        // Registered again, each callback waits for its report as before.
        called.awaits_report(C, true, 3_000);
        assert!(called.settle(C, true, 3_004));
    }

    /// Windows calls no low-level keyboard hook over a window of a process that has the keyboards
    /// registered: they are registered only while another program's window is in front.
    #[test]
    fn regression_the_keyboards_are_registered_only_while_another_program_is_in_front() {
        let mut reports = KeyboardReports::default();
        assert!(!reports.on(), "not by the hook yet");
        assert_eq!(reports.wanted(true), Some(false), "whoever registered them");
        reports.now(false);
        assert_eq!((reports.on(), reports.wanted(true)), (false, None), "one own window after the other");
        assert_eq!(reports.wanted(false), Some(true));
        // Windows refused: the next window in front asks again.
        assert_eq!(reports.wanted(false), Some(true));
        reports.now(true);
        assert_eq!((reports.on(), reports.wanted(false), reports.wanted(true)), (true, None, Some(false)));
        assert_eq!(KeyboardReports::default().wanted(false), Some(true), "another program is in front when the hook starts");
    }

    #[test]
    fn a_hook_callback_clears_the_count() {
        let t0 = Instant::now();
        let mut watch = HookWatch::new();
        assert_eq!(watch.on_raw(t0), None);
        assert_eq!(watch.on_raw(t0 + 600 * MS), None);
        watch.on_hook();
        // The hook saw a key: the presses before it say nothing, the count starts at the next.
        assert_eq!(watch.on_raw(t0 + 1500 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1600 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2000 * MS), None, "the first counted press is 0.5 s old");
        assert_eq!(watch.on_raw(t0 + 2500 * MS), Some(Recovery::NotCalled));
        // A live hook calls back for every key: every press is preceded by its callback.
        let mut alive = HookWatch::new();
        for i in 0..100 {
            alive.on_hook();
            assert_eq!(alive.on_raw(t0 + i * 300 * MS), None);
        }
    }

    #[test]
    fn waking_and_unlocking_put_the_hook_back() {
        assert_eq!(recovery_for_message(WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC), Some(Recovery::Resumed));
        assert_eq!(recovery_for_message(WM_POWERBROADCAST, PBT_APMRESUMESUSPEND), Some(Recovery::Resumed));
        // PBT_APMSUSPEND (going to sleep) and PBT_POWERSETTINGCHANGE are not a wake.
        assert_eq!(recovery_for_message(WM_POWERBROADCAST, 0x0004), None);
        assert_eq!(recovery_for_message(WM_POWERBROADCAST, 0x8013), None);
        assert_eq!(recovery_for_message(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK), Some(Recovery::Unlocked));
        // WTS_SESSION_LOCK, WTS_CONSOLE_CONNECT: nothing.
        assert_eq!(recovery_for_message(WM_WTSSESSION_CHANGE, 0x0007), None);
        assert_eq!(recovery_for_message(WM_WTSSESSION_CHANGE, 0x0001), None);
        // Another message with the same parameter.
        assert_eq!(recovery_for_message(0x0100, PBT_APMRESUMEAUTOMATIC), None);
        assert_eq!(Recovery::Unlocked.as_str(), "unlocked");
        assert_eq!(Recovery::NotCalled.as_str(), "not_called", "all that Raw Input shows");
    }

    /// An update gives an earlier install the right Option key, which is watched from the first
    /// start on. Creating the tap without the permission makes macOS open its own dialog, with
    /// nobody having clicked anything; the app's notice asks for it instead.
    #[test]
    fn regression_no_event_tap_is_created_without_the_permission() {
        assert_eq!(tap_if_trusted(|| false, || -> Result<&str, ()> { panic!("macOS would ask the user") }), Err(()));
        assert_eq!(tap_if_trusted(|| true, || Ok("tap")), Ok("tap"));
        assert_eq!(tap_if_trusted(|| true, || -> Result<&str, ()> { Err(()) }), Err(()), "refused by the system all the same");
    }

    #[test]
    fn retries_back_off_to_a_minute() {
        let waits: Vec<u64> = (0..10).map(|n| retry_after(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60, 60]);
        assert_eq!(retry_after(u32::MAX), RETRY_CAP);
    }
}

//! What keeps the lone-key hook alive (docs/dictation.md §29), as pure rules every host tests.
//!
//! - [`HookWatch`] (Windows): the system removes a low-level hook it finds slow without telling
//!   anyone; Raw Input on the hook thread's own window keeps arriving. Presses Raw Input sees that
//!   no hook callback saw prove the hook gone. A hook put back that still hears nothing (another
//!   program's hook ahead of it keeps the input) is put back again less and less often.
//! - [`Called`] (Windows): the trigger's own events that no hook callback saw. Raw Input's report
//!   stands for each of them at once, so nobody has to press twice.
//! - [`recovery_for_message`] (Windows): waking from sleep and unlocking the session put the hook
//!   back as well, whatever its state.
//! - [`retry_after`] (macOS, X11): how long to wait before the next attempt to bring a hook back
//!   that could not be put back at once.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use voltip_platform::solo_key::{SoloInput, SoloOrigin};

/// Presses Raw Input reports without a hook callback before the hook counts as removed…
pub const LOST_AFTER_PRESSES: u32 = 3;
/// …once the first of them is at least this old. No presses, no judgement: a hook nobody presses a
/// key for is never taken for a removed one.
pub const LOST_AFTER: Duration = Duration::from_secs(1);
/// The longest wait between two attempts to bring a hook back ([`retry_after`]).
pub const RETRY_CAP: Duration = Duration::from_secs(60);

/// Why a hook was put back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recovery {
    /// [`HookWatch`] found presses the hook never saw: the system removed it.
    Removed,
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
            Self::Removed => "removed",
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
        Some(Recovery::Removed)
    }
}

/// A hook callback this much older than Raw Input's report was for another event, whose report never
/// came: a hook behind this one kept it.
pub const SAME_EVENT_MS: u32 = 1_500;

/// How much of what the hook heard while the trigger was up is kept: a thread that far behind is
/// behind by a few events.
const HEARD_KEPT: usize = 8;

/// What the hook was called for, against Raw Input's reports of the trigger (Windows). Both name an
/// event by its time on the computer's clock (`KBDLLHOOKSTRUCT.time`, `GetMessageTime`), which starts
/// again after 49 days.
///
/// The hook is called for an event before Raw Input reports it, on the same thread, so a report
/// without a callback is one that the hook missed. The callbacks of later events may still come before
/// that report: Windows stops waiting for a thread that is behind and goes on to the next event.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Called {
    /// Callbacks for the trigger that Raw Input has yet to report, and the time of the last of them.
    downs: u32,
    ups: u32,
    at: u32,
    /// When the last hold of the trigger ended.
    ended: Option<u32>,
    /// What the hook has heard since then, with nothing held.
    heard: VecDeque<(u32, SoloOrigin, SoloInput)>,
}

/// No thread is this far behind: a time that far ahead is one from before the clock's last turn.
const FAR_BEHIND_MS: u32 = 60_000;

/// Whether the event at `a` came after the one at `b`, which is only reported now.
const fn later(a: u32, b: u32) -> bool {
    matches!(a.wrapping_sub(b), 1..=FAR_BEHIND_MS)
}

impl Called {
    /// The hook was called for the trigger going `down` or up at `time`, and Raw Input will report it.
    pub fn awaits_report(&mut self, down: bool, time: u32) {
        let count = if down { &mut self.downs } else { &mut self.ups };
        *count = count.saturating_add(1);
        self.at = time;
    }

    /// The hook heard `input` at `time`; whether the trigger was held `before` and is `now`.
    pub fn on_hook(&mut self, time: u32, origin: SoloOrigin, input: SoloInput, before: bool, now: bool) {
        if before || now {
            self.heard.clear();
            if !now {
                self.ended = Some(time);
            }
            return;
        }
        if self.heard.len() == HEARD_KEPT {
            self.heard.pop_front();
        }
        self.heard.push_back((time, origin, input));
    }

    /// Raw Input reports that the trigger went `down` or up at `time`. `None`: the hook knows.
    /// Otherwise it was not called for it, and this is what it has heard of later events.
    pub fn on_raw(&mut self, down: bool, time: u32) -> Option<Vec<(SoloOrigin, SoloInput)>> {
        if time.wrapping_sub(self.at) as i32 > SAME_EVENT_MS as i32 {
            (self.downs, self.ups) = (0, 0);
        }
        let count = if down { &mut self.downs } else { &mut self.ups };
        if *count > 0 {
            *count -= 1;
            return None;
        }
        if !down {
            return Some(Vec::new());
        }
        // The auto-repeat of a hold that is over.
        if self.ended.is_some_and(|ended| later(ended, time)) {
            return None;
        }
        let mut after = Vec::new();
        for (at, origin, input) in self.heard.drain(..) {
            let release = input == SoloInput::TriggerUp;
            if later(at, time) || (release && at == time) {
                after.push((origin, input));
                if release {
                    self.ended = Some(at);
                }
            }
        }
        Some(after)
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

#[cfg(test)]
mod tests {
    use super::*;

    use voltip_platform::solo_key::SoloCombo;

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
        assert_eq!(watch.on_raw(t0 + 1000 * MS), Some(Recovery::Removed));
        // The verdict starts the count again; the hook put back calls back.
        assert_eq!(watch.on_raw(t0 + 1100 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1200 * MS), None);
        watch.on_hook();
        assert_eq!(watch.on_raw(t0 + 1300 * MS), None);
        assert_eq!(watch.on_raw(t0 + 1400 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2300 * MS), Some(Recovery::Removed));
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
        assert_eq!(watch.on_raw(t0 + 101 * S), Some(Recovery::Removed));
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
        assert_eq!(watch.on_raw(t0 + 2000 * MS), Some(Recovery::Removed));
        // A reinstall does not forget the verdicts no callback answered: the backoff stays.
        watch.on_reinstall();
        assert_eq!(watch.on_raw(t0 + 2100 * MS), None);
        assert_eq!(watch.on_raw(t0 + 2200 * MS), None);
        assert_eq!(watch.on_raw(t0 + 3100 * MS), None, "the second verdict waits 2 s after the first");
        assert_eq!(watch.on_raw(t0 + 4000 * MS), Some(Recovery::Removed));
    }

    const KNOWN: Option<Vec<(SoloOrigin, SoloInput)>> = None;

    fn missed(after: &[SoloInput]) -> Option<Vec<(SoloOrigin, SoloInput)>> {
        Some(after.iter().map(|input| (SoloOrigin::Injected, *input)).collect())
    }

    /// The hook hears `input` of the time `time`, and Raw Input will report it.
    fn hears(called: &mut Called, held: &mut bool, input: SoloInput, time: u32) {
        let before = *held;
        match input {
            SoloInput::TriggerDown => *held = true,
            SoloInput::TriggerUp => *held = false,
            _ => {}
        }
        if let SoloInput::TriggerDown | SoloInput::TriggerUp = input {
            called.awaits_report(input == SoloInput::TriggerDown, time);
        }
        called.on_hook(time, SoloOrigin::Injected, input, before, *held);
    }

    /// Every report has its callback while the hook works, the auto-repeat of a held key included,
    /// also when the thread was behind and hears the callbacks first and the reports afterwards.
    #[test]
    fn a_report_the_hook_was_called_for_is_no_missed_one() {
        use SoloInput::{TriggerDown, TriggerUp};
        let (mut called, mut held) = (Called::default(), false);
        for (input, at) in [(TriggerDown, 1_000), (TriggerDown, 1_500), (TriggerUp, 1_560), (TriggerDown, 90_000), (TriggerUp, 90_100)] {
            hears(&mut called, &mut held, input, at);
            assert_eq!(called.on_raw(input == TriggerDown, at), KNOWN, "{input:?} at {at}");
        }
        let late = [(TriggerDown, 100_000), (TriggerDown, 100_500), (TriggerUp, 100_560)];
        for (input, at) in late {
            hears(&mut called, &mut held, input, at);
        }
        for (input, at) in late {
            assert_eq!(called.on_raw(input == TriggerDown, at), KNOWN, "{input:?} at {at}");
        }
        assert_eq!((called.on_raw(true, 102_300), called.on_raw(false, 102_350)), (missed(&[]), missed(&[])), "the hook is gone");
    }

    /// A callback whose key another hook kept never comes as a report. It does not stand for a later
    /// press that the hook missed.
    #[test]
    fn an_old_callback_does_not_stand_for_a_missed_press() {
        let mut called = Called::default();
        called.awaits_report(true, 5_000);
        called.awaits_report(false, 5_080);
        assert_eq!((called.on_raw(true, 5_081 + SAME_EVENT_MS), called.on_raw(false, 5_150 + SAME_EVENT_MS)), (missed(&[]), missed(&[])));
        // The clock starts again at zero.
        called.awaits_report(true, u32::MAX - 2);
        assert_eq!(called.on_raw(true, 3), KNOWN);
        called.awaits_report(true, u32::MAX - 2);
        assert_eq!(called.on_raw(true, SAME_EVENT_MS + 3), missed(&[]));
    }

    /// The hook missed the press and heard what came after it before Raw Input reported the press.
    #[test]
    fn a_missed_press_comes_with_what_was_heard_after_it() {
        use SoloInput::{ComboDown, OtherDown, TriggerDown, TriggerUp};
        let (mut called, mut held) = (Called::default(), false);
        hears(&mut called, &mut held, OtherDown, 900);
        hears(&mut called, &mut held, ComboDown(SoloCombo::Space), 1_050);
        hears(&mut called, &mut held, TriggerUp, 1_080);
        assert_eq!(called.on_raw(true, 1_000), missed(&[ComboDown(SoloCombo::Space), TriggerUp]), "not what came before it");
        assert_eq!(called.on_raw(true, 1_040), KNOWN, "its auto-repeat");
        assert_eq!(called.on_raw(false, 1_080), KNOWN, "the hook was called for the release");
        // The release has the press's time when a program sends both at once.
        hears(&mut called, &mut held, TriggerUp, 2_000);
        assert_eq!((called.on_raw(true, 2_000), called.on_raw(false, 2_000)), (missed(&[TriggerUp]), KNOWN));
        // A hold that the hook heard, but for its last auto-repeat.
        hears(&mut called, &mut held, TriggerDown, 3_000);
        assert_eq!(called.on_raw(true, 3_000), KNOWN);
        hears(&mut called, &mut held, TriggerUp, 3_560);
        assert_eq!((called.on_raw(true, 3_533), called.on_raw(false, 3_560)), (KNOWN, KNOWN));
        assert_eq!(called.on_raw(true, 3_700), missed(&[]), "the next press");
        // Only the last few are kept.
        for i in 0..100 {
            hears(&mut called, &mut held, OtherDown, 4_001 + i);
        }
        assert_eq!(called.on_raw(true, 4_000), missed(&[OtherDown; HEARD_KEPT]));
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
        assert_eq!(watch.on_raw(t0 + 2500 * MS), Some(Recovery::Removed));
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
    }

    #[test]
    fn retries_back_off_to_a_minute() {
        let waits: Vec<u64> = (0..10).map(|n| retry_after(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60, 60]);
        assert_eq!(retry_after(u32::MAX), RETRY_CAP);
    }
}

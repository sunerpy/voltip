//! The built-in clean-up's closing (docs/dictation.md §3.19) in the running core: which built-in
//! services are in force, what the interface says about the closing, and how far the user has been
//! reminded of it. The day and the service's word are [`crate::closing`]'s. Once the service has
//! closed the runtime's `built_in` is that of a build without the clean-up, so everything that asks
//! for it (the engines, the notice of §3.19, the usage) goes the way it goes there.

use std::path::Path;

use super::{CoreError, CoreEvent, Runtime};
use crate::closing::{Clock, ClosedRecord, REFINE_CLOSES_ON, day_has_come};
use crate::engines::BuiltIn;
use crate::providers::{ProviderId, ServiceKind};
use crate::settings::{RefineReminder, Settings};
use crate::ui::{ClosingReminder, RefineClosing};
use crate::usage::UsageNote;

/// The closing's part of the runtime.
pub(super) struct ClosingRuntime {
    /// What the build carries, whether or not it still answers.
    carried: BuiltIn,
    record: ClosedRecord,
    pub(super) clock: Clock,
    /// `UiState.refine_closing` as last told.
    told: Option<RefineClosing>,
}

impl ClosingRuntime {
    /// A build that carries `carried`, with what this device knows in `dir`.
    pub(super) fn new(carried: BuiltIn, dir: &Path, clock: Option<Clock>) -> Self {
        let clock = clock.unwrap_or_else(|| std::sync::Arc::new(super::now_ms));
        Self { carried, record: ClosedRecord::open(dir), clock, told: None }
    }

    /// The built-in services in force: without the clean-up once it has closed.
    pub(super) fn built_in(&self) -> BuiltIn {
        if self.record.is_closed((self.clock)()) { self.carried.without_refine() } else { self.carried }
    }

    /// What a new install may start with: no built-in clean-up from its closing day on, open or not.
    pub(super) fn for_new_install(&self) -> BuiltIn {
        if day_has_come((self.clock)()) { self.carried.without_refine() } else { self.built_in() }
    }

    /// The service said whether its clean-up has closed. A build without one has nothing to close.
    fn said(&mut self, closed: bool) {
        if !self.carried.offers(ServiceKind::Llm) {
            return;
        }
        if closed {
            self.record.close((self.clock)());
        } else {
            self.record.reopen();
        }
    }

    /// `UiState.refine_closing` with `settings`: the closing announced or due, while the build's
    /// clean-up is still in force.
    fn view(&self, settings: &Settings) -> Option<RefineClosing> {
        if !self.built_in().offers(ServiceKind::Llm) {
            return None;
        }
        let due = day_has_come((self.clock)());
        Some(RefineClosing { closes_on: REFINE_CLOSES_ON.to_owned(), due, reminder: reminder(settings, due, self.record.was_closed()) })
    }
}

/// How the user is reminded: only while the clean-up is the built-in one, with the dialog first and
/// the card from then on. Once it is `due`, whoever was not told before and has it switched off (a
/// new install starts that way) is not told of the end of what they never used. Whoever already
/// knows that it had closed (`was_closed`: its word lapsed, and the service is asked again) gets no
/// dialog, and nothing once that notice was closed.
fn reminder(settings: &Settings, due: bool, was_closed: bool) -> Option<ClosingReminder> {
    if settings.engines.llm_provider != ProviderId::Builtin || settings.refine_retired_seen {
        return None;
    }
    match settings.refine_reminder {
        RefineReminder::Unseen if due && !settings.engines.refine_enabled => None,
        RefineReminder::Unseen if !was_closed => Some(ClosingReminder::Dialog),
        RefineReminder::Unseen | RefineReminder::Reminded => Some(ClosingReminder::Card),
        RefineReminder::Dismissed => None,
    }
}

/// What `inbound` from the built-in service says about its clean-up: closed, open, or nothing.
pub(super) fn word_of(inbound: &super::usage::UsageInbound) -> Option<bool> {
    use super::usage::UsageInbound;
    match inbound {
        UsageInbound::Note(UsageNote::RefineClosed) => Some(true),
        UsageInbound::Note(UsageNote::Quota(report)) | UsageInbound::Probed(Ok(report)) => report.refine.closed,
        UsageInbound::Note(UsageNote::Used(_)) | UsageInbound::Probed(Err(_)) => None,
    }
}

impl Runtime {
    /// The service said whether its clean-up has closed.
    pub(super) fn on_refine_closing(&mut self, closed: bool) {
        self.closing.said(closed);
        self.follow_refine_closing();
    }

    /// Bring everything in line with what is known now: after the service's word, and at every tick
    /// (the closing day begins, a word lapses). Nothing happens while nothing changed.
    pub(super) fn follow_refine_closing(&mut self) {
        let built_in = self.closing.built_in();
        if self.built_in != built_in {
            tracing::info!(open = built_in.offers(ServiceKind::Llm), "the built-in clean-up opened or closed");
            self.built_in = built_in;
            self.emit_usage();
            self.reconfigure_engines();
        }
        self.check_refine_closing();
    }

    /// The day, the engines or the reminder changed (and once at the start): tell the interface when
    /// what it says about the closing changes.
    pub(super) fn check_refine_closing(&mut self) {
        let next = self.closing.view(&self.settings);
        if self.closing.told != next {
            self.closing.told.clone_from(&next);
            self.emit(CoreEvent::RefineClosing(next));
        }
    }

    /// `RefineReminder`: the user saw the dialog or closed the card. It only moves forward, and
    /// without an announced closing it changes nothing: nobody read what it would mark as read.
    pub(super) fn set_refine_reminder(&mut self, reminder: RefineReminder) -> Result<(), CoreError> {
        if self.closing.told.is_none() || reminder <= self.settings.refine_reminder {
            return Ok(());
        }
        let next = Settings { refine_reminder: reminder, ..self.settings.clone() };
        self.settings_store.save(&next)?;
        self.settings = next;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        self.check_refine_closing();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineSettings;

    #[test]
    fn the_reminder_is_a_dialog_once_then_a_card_until_it_is_closed() {
        let with = |refine_reminder| Settings { refine_reminder, ..Settings::default() };
        for due in [false, true] {
            assert_eq!(reminder(&with(RefineReminder::Unseen), due, false), Some(ClosingReminder::Dialog));
            assert_eq!(reminder(&with(RefineReminder::Reminded), due, false), Some(ClosingReminder::Card));
            assert_eq!(reminder(&with(RefineReminder::Dismissed), due, false), None);
        }
        // The clean-up is off, and translating, asking and voice edits still go to the service.
        let off = Settings { engines: EngineSettings { refine_enabled: false, ..EngineSettings::default() }, ..Settings::default() };
        assert_eq!(reminder(&off, false, false), Some(ClosingReminder::Dialog));
        assert_eq!(reminder(&off, true, false), None, "on the day this is a new install, or as good as one");
        let told = Settings { refine_reminder: RefineReminder::Reminded, ..off };
        assert_eq!(reminder(&told, true, false), Some(ClosingReminder::Card));
        let own = Settings { engines: EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() }, ..Settings::default() };
        assert_eq!(reminder(&own, false, false), None, "a service of the user's own");
        // It had closed, and the word of that lapsed.
        assert_eq!(reminder(&with(RefineReminder::Unseen), true, true), Some(ClosingReminder::Card));
        assert_eq!(reminder(&Settings { refine_retired_seen: true, ..Settings::default() }, true, true), None);
    }
}

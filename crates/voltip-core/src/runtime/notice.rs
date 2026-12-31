//! The built-in clean-up service's notice (docs/dictation.md §3.6): a take whose clean-up the
//! built-in service turned down for want of capacity (too many requests, or its quota used up)
//! keeps the raw text, and the interface suggests a provider of the user's own. The notice goes
//! once a take is cleaned up again, once the clean-up uses another provider, or when the user
//! closes it; closed, it stays away for [`REFINE_NOTICE_SNOOZE_MS`].
//!
//! And the notice that the built-in clean-up stopped (docs/dictation.md §3.19): it has closed, or the
//! build does not carry it, while the clean-up is still set to it and something asks for it.

use super::{CoreError, CoreEvent, Runtime, now_ms};
use crate::dictation::DictationPhase;
use crate::engines::BuiltIn;
use crate::providers::{ProviderId, ServiceKind};
use crate::scenes::Scene;
use crate::settings::Settings;
use crate::ui::{RefineNotice, RefineRetired};

/// How long a closed notice stays away (a day: the service's daily quota has moved on by then).
pub const REFINE_NOTICE_SNOOZE_MS: u64 = 24 * 60 * 60 * 1000;

/// The notice's part of the runtime: what the interface shows, and when the user last closed it
/// (in memory: a restart may show it again).
#[derive(Default)]
pub(super) struct NoticeRuntime {
    refine: Option<RefineNotice>,
    refine_closed_ms: Option<u64>,
    /// `UiState.refine_retired` as last told.
    retired: Option<RefineRetired>,
}

/// `UiState.refine_retired` (docs/dictation.md §3.19): the build's built-in clean-up stopped, the
/// clean-up is still set to it, the user has not closed the notice, and either the global switch
/// or an enabled scene asks for a clean-up.
pub(super) fn retired(built_in: &BuiltIn, settings: &Settings, scenes: &[Scene]) -> Option<RefineRetired> {
    if !built_in.refine_retired() || settings.engines.llm_provider != ProviderId::Builtin || settings.refine_retired_seen {
        return None;
    }
    asks_for_clean_up(settings, scenes).then(|| RefineRetired { scenes: u32::try_from(scenes_asking(scenes)).unwrap_or(u32::MAX) })
}

/// The takes are cleaned up, all of them or in a scene.
pub(super) fn asks_for_clean_up(settings: &Settings, scenes: &[Scene]) -> bool {
    settings.engines.refine_enabled || scenes_asking(scenes) > 0
}

/// The enabled scenes that turn the clean-up on by themselves.
fn scenes_asking(scenes: &[Scene]) -> usize {
    scenes.iter().filter(|scene| scene.enabled && scene.overrides.refine_enabled == Some(true)).count()
}

/// What a take that ended in `phase` does to the notice `current`, with the clean-up on `provider`
/// at `now_ms`: `Some(next)` to change it, `None` to leave it.
pub(super) fn after_take(
    current: Option<RefineNotice>,
    closed_ms: Option<u64>,
    phase: &DictationPhase,
    provider: ProviderId,
    now_ms: u64,
) -> Option<Option<RefineNotice>> {
    let DictationPhase::Done { refined, refine_failure, .. } = phase else { return None };
    if *refined {
        return current.is_some().then_some(None);
    }
    let failure = refine_failure.filter(|f| f.is_capacity())?;
    let snoozed = closed_ms.is_some_and(|at| now_ms.saturating_sub(at) < REFINE_NOTICE_SNOOZE_MS);
    if provider != ProviderId::Builtin || snoozed || current.is_some_and(|c| c.failure == failure) {
        return None;
    }
    Some(Some(RefineNotice { failure, at_ms: now_ms }))
}

impl Runtime {
    /// A take ended in `phase` (every dictation status passes through).
    pub(super) fn follow_refine_notice(&mut self, phase: &DictationPhase) {
        if let Some(next) = after_take(self.notice.refine, self.notice.refine_closed_ms, phase, self.settings.engines.llm_provider, now_ms()) {
            self.set_refine_notice(next);
        }
    }

    /// The engines changed: a clean-up off the built-in service has no notice, nor has one that has
    /// closed (docs/dictation.md §3.19).
    pub(super) fn check_refine_notice_provider(&mut self) {
        if self.settings.engines.llm_provider != ProviderId::Builtin || !self.built_in.offers(ServiceKind::Llm) {
            self.set_refine_notice(None);
        }
    }

    /// `RefineNoticeClose`: gone, and away for [`REFINE_NOTICE_SNOOZE_MS`].
    pub(super) fn close_refine_notice(&mut self) {
        self.notice.refine_closed_ms = Some(now_ms());
        self.set_refine_notice(None);
    }

    /// The engines, the scenes or the closed flag changed (and once at the start): tell the
    /// interface when the notice of the stopped clean-up comes, changes or goes.
    pub(super) fn check_refine_retired(&mut self) {
        let next = retired(&self.built_in, &self.settings, self.scenes.scenes());
        if self.notice.retired != next {
            self.notice.retired = next;
            self.emit(CoreEvent::RefineRetired(next));
        }
    }

    /// `RefineRetiredClose`: gone for good, also after a restart. Without a notice it changes
    /// nothing: nobody read what it would close.
    pub(super) fn close_refine_retired(&mut self) -> Result<(), CoreError> {
        if self.notice.retired.is_none() {
            return Ok(());
        }
        let next = Settings { refine_retired_seen: true, ..self.settings.clone() };
        self.settings_store.save(&next)?;
        self.settings = next;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        self.check_refine_retired();
        Ok(())
    }

    fn set_refine_notice(&mut self, next: Option<RefineNotice>) {
        if self.notice.refine != next {
            self.notice.refine = next;
            self.emit(CoreEvent::RefineNotice(next));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::{OutputMode, RefineFailure, Via};

    fn done(refined: bool, refine_failure: Option<RefineFailure>) -> DictationPhase {
        DictationPhase::Done {
            text: "原文".into(),
            raw_text: "原文".into(),
            chars: 2,
            via: Via::Paste,
            refined,
            duration_ms: 1,
            asr_ms: 1,
            refine_ms: None,
            refine_error: refine_failure.map(|_| "x".into()),
            refine_failure,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            clipboard_code: None,
            check: None,
            timing: None,
            rest: None,
            closes: false,
        }
    }

    const NOW: u64 = 10 * REFINE_NOTICE_SNOOZE_MS;

    fn notice(failure: RefineFailure, at_ms: u64) -> Option<RefineNotice> {
        Some(RefineNotice { failure, at_ms })
    }

    #[test]
    fn a_take_the_built_in_service_turned_down_raises_the_notice() {
        let busy = done(false, Some(RefineFailure::RateLimited));
        assert_eq!(after_take(None, None, &busy, ProviderId::Builtin, NOW), Some(notice(RefineFailure::RateLimited, NOW)));
        let used_up = done(false, Some(RefineFailure::Quota));
        assert_eq!(after_take(None, None, &used_up, ProviderId::Builtin, NOW), Some(notice(RefineFailure::Quota, NOW)));
        // A quota after a rate limit is news; the same kind again changes nothing.
        assert_eq!(after_take(notice(RefineFailure::RateLimited, 1), None, &used_up, ProviderId::Builtin, NOW), Some(notice(RefineFailure::Quota, NOW)));
        assert_eq!(after_take(notice(RefineFailure::RateLimited, 1), None, &busy, ProviderId::Builtin, NOW), None);
    }

    /// docs/dictation.md §2, §3.6: the pill closes at once after a take that went in without its
    /// polish (写入后保留提示 off), so the home page's notice is where the reason is read.
    #[test]
    fn a_take_the_pill_closed_at_once_on_still_raises_the_notice() {
        for failure in [RefineFailure::RateLimited, RefineFailure::Quota] {
            let mut take = done(false, Some(failure));
            if let DictationPhase::Done { closes, .. } = &mut take {
                *closes = true;
            }
            assert_eq!(after_take(None, None, &take, ProviderId::Builtin, NOW), Some(notice(failure, NOW)), "{failure:?}");
        }
    }

    #[test]
    fn only_the_built_in_services_capacity_raises_it() {
        let busy = done(false, Some(RefineFailure::RateLimited));
        assert_eq!(after_take(None, None, &busy, ProviderId::Groq, NOW), None, "the user's own provider: their own quota");
        for other in [RefineFailure::Failed, RefineFailure::Empty, RefineFailure::Unconfigured, RefineFailure::TooLong] {
            assert_eq!(after_take(None, None, &done(false, Some(other)), ProviderId::Builtin, NOW), None, "{other:?}");
        }
        assert_eq!(after_take(None, None, &done(false, None), ProviderId::Builtin, NOW), None, "no clean-up was asked for");
        assert_eq!(after_take(None, None, &DictationPhase::Idle, ProviderId::Builtin, NOW), None);
    }

    #[test]
    fn a_cleaned_up_take_clears_it_and_a_closed_one_stays_away_a_day() {
        let shown = notice(RefineFailure::RateLimited, 1);
        assert_eq!(after_take(shown, None, &done(true, None), ProviderId::Builtin, NOW), Some(None));
        assert_eq!(after_take(None, None, &done(true, None), ProviderId::Builtin, NOW), None, "nothing to clear");
        let busy = done(false, Some(RefineFailure::RateLimited));
        let closed = NOW - REFINE_NOTICE_SNOOZE_MS + 1;
        assert_eq!(after_take(None, Some(closed), &busy, ProviderId::Builtin, NOW), None, "closed less than a day ago");
        let closed = NOW - REFINE_NOTICE_SNOOZE_MS;
        assert_eq!(after_take(None, Some(closed), &busy, ProviderId::Builtin, NOW), Some(notice(RefineFailure::RateLimited, NOW)));
    }
}

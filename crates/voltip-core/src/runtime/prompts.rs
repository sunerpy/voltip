//! The automatic prompts (docs/dictation.md §40) in the running core: the record opened with the
//! install's start, the successful takes counted as the dictation records them, the commands of the
//! interface, and `UiState.prompts` told whenever what is due changes. The rules are
//! [`crate::prompts`]'s.

use std::path::Path;

use super::{CoreEvent, Runtime, TestHooks};
use crate::history::HistoryEntry;
use crate::prompts::{PromptClock, PromptShown, PromptStore, PromptsView, counts_as_success, view};

/// The prompts' part of the runtime.
pub(super) struct PromptsRuntime {
    store: PromptStore,
    clock: PromptClock,
    /// The version running (`CoreConfig::app_version`).
    running: String,
    /// `UiState.prompts` as last told.
    told: Option<PromptsView>,
}

impl PromptsRuntime {
    /// The record under `dir`, begun now where there is none: as a new install's where `fresh`.
    pub(super) fn new(dir: &Path, fresh: bool, running: &str, hooks: &TestHooks) -> Self {
        Self {
            store: PromptStore::open(dir, fresh, running),
            clock: PromptClock::new(hooks.prompts_clock.clone(), hooks.prompts_offset.clone()),
            running: running.to_owned(),
            told: None,
        }
    }

    fn view(&self) -> PromptsView {
        let (now, today) = self.clock.now();
        view(self.store.record(), now, &today, &self.running)
    }
}

impl Runtime {
    /// Tell the interface what is due when it changed (and once at the start).
    pub(super) fn check_prompts(&mut self) {
        let next = self.prompts.view();
        if self.prompts.told.as_ref() != Some(&next) {
            self.prompts.told = Some(next.clone());
            self.emit(CoreEvent::Prompts(next));
        }
    }

    /// The dictation recorded `entry`, a take of this device's or a phone's, not a recording
    /// recognised again: a successful one counts.
    pub(super) fn count_prompt_take(&mut self, entry: &HistoryEntry) {
        if !counts_as_success(entry) {
            return;
        }
        let (now, today) = self.prompts.clock.now();
        self.prompts.store.count_take(entry.duration_ms, now, &today);
        self.check_prompts();
    }

    /// `PromptShown`.
    pub(super) fn prompt_shown(&mut self, shown: PromptShown) {
        let (now, today) = self.prompts.clock.now();
        if !self.prompts.store.shown(shown, now, &today, &self.prompts.running) {
            tracing::info!(?shown, "a prompt that was not due was reported as shown");
        }
        self.check_prompts();
    }

    /// Something else the app opens by itself took the day: the setup guide, the closing dialog.
    pub(super) fn take_prompt_day(&mut self) {
        let (_, today) = self.prompts.clock.now();
        self.prompts.store.take_day(&today);
        self.check_prompts();
    }

    /// `StarOpened`.
    pub(super) fn star_opened(&mut self) {
        self.prompts.store.star_opened();
        self.check_prompts();
    }

    /// `WechatFollowed`.
    pub(super) fn wechat_followed(&mut self) {
        self.prompts.store.wechat_followed();
        self.check_prompts();
    }
}

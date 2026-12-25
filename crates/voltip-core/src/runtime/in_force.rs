//! The log's line for the settings a take, the network and the history run with: one at the
//! core's start and one after each change to something in it. Addresses, keys and what the user
//! named are not in it.

use std::sync::atomic::Ordering;

use super::Runtime;
use crate::logged;

/// What the line says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct InForce {
    activation: &'static str,
    asr_provider: &'static str,
    asr_model: String,
    /// Why recognition cannot run now.
    asr_issue: Option<String>,
    /// The catalogue id the settings select, whether or not it is what recognises.
    local_model: String,
    local_device: String,
    polish: bool,
    polish_provider: Option<&'static str>,
    polish_model: String,
    /// Why the clean-up cannot run now.
    polish_issue: Option<String>,
    output_mode: &'static str,
    language: &'static str,
    proxy: String,
    history: bool,
    history_keep: u32,
    paired: usize,
}

impl Runtime {
    fn in_force(&self) -> InForce {
        let settings = &self.settings;
        let engines = self.resolved_engines();
        InForce {
            activation: settings.activation.as_str(),
            asr_provider: engines.asr_provider.as_str(),
            asr_model: engines.asr_model.clone(),
            asr_issue: engines.asr_issue.as_ref().map(logged::kind),
            local_model: Self::selected_local_model(&settings.engines),
            local_device: logged::kind(&engines.local_device),
            polish: engines.refine_enabled,
            polish_provider: engines.llm_provider.map(|provider| provider.as_str()),
            polish_model: engines.refine_model.clone(),
            polish_issue: engines.refine_issue.as_ref().map(logged::kind),
            output_mode: engines.output_mode.as_str(),
            language: settings.locale.setting(),
            proxy: logged::kind(&settings.proxy.mode),
            history: settings.history.enabled,
            history_keep: settings.history.keep,
            paired: self.trusted.list().len(),
        }
    }

    /// Say what is in force when an event since the last call could have changed it
    /// ([`Runtime::emit`]) and it is not what the last line said.
    pub(super) fn log_in_force(&mut self) {
        if !self.in_force_due.swap(false, Ordering::Relaxed) {
            return;
        }
        let now = self.in_force();
        if self.last_in_force.as_ref() == Some(&now) {
            return;
        }
        tracing::info!(
            activation = now.activation,
            asr_provider = now.asr_provider,
            asr_model = now.asr_model,
            asr_issue = now.asr_issue,
            local_model = now.local_model,
            local_device = %now.local_device,
            polish = now.polish,
            polish_provider = now.polish_provider,
            polish_model = now.polish_model,
            polish_issue = now.polish_issue,
            output_mode = now.output_mode,
            language = now.language,
            proxy = %now.proxy,
            history = now.history,
            history_keep = now.history_keep,
            paired = now.paired,
            "settings in force"
        );
        self.last_in_force = Some(now);
    }
}

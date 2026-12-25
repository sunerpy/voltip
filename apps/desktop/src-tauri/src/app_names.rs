//! The names of the applications takes go to (docs/dictation.md §18.2). The foreground probe has
//! the file of a program or the class of a window; the system knows what people call it
//! (`voltip_apps::display_name`), in the language of the interface. Only the name changes here:
//! scenes, terminals and the window a paste goes to are told apart by the id.

use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::broadcast::error::RecvError;
use voltip_apps::NameHint;
use voltip_apps::names::NAME_WAIT;
use voltip_core::ui::UiEvent;
use voltip_core::{ForegroundApp, Locale};
use voltip_tauri_bridge::Bridge;

/// Asks the system for an application's name, as `voltip_apps::display_name` does.
type LookUp = fn(&str, NameHint<'_>) -> Option<String>;

/// Names applications in the interface's language; shared by the probe that asks and the shell that
/// follows the settings.
#[derive(Clone, Debug)]
pub struct AppNames {
    look_up: LookUp,
    locale: Arc<Mutex<Locale>>,
}

impl Default for AppNames {
    fn default() -> Self {
        Self::with(voltip_apps::display_name)
    }
}

impl AppNames {
    /// Names from another lookup (tests).
    pub fn with(look_up: LookUp) -> Self {
        Self { look_up, locale: Arc::new(Mutex::new(Locale::System)) }
    }

    /// `app` under the name people know it by, where the system tells one in time; its id stays
    /// what the probe found. `exe` is the full path of the program, where the probe has it, and
    /// `spent` what the probe took to find the application: the two share [`NAME_WAIT`], so that a
    /// name that is slow to come does not cost the take its application (`PROBE_DEADLINE`).
    pub fn name(&self, app: ForegroundApp, exe: Option<&str>, spent: Duration) -> ForegroundApp {
        let wait = NAME_WAIT.saturating_sub(spent);
        // The system's own language where the interface follows it.
        let language = self.locale.lock().explicit().map(|language| language.tag());
        match (self.look_up)(&app.app_id, NameHint { name: &app.name, exe, language, wait }) {
            Some(name) => ForegroundApp { name, ..app },
            None => app,
        }
    }

    /// Name applications in the language of the settings, now and after every change.
    pub fn follow_settings(&self, bridge: &Bridge) {
        let mut events = bridge.events();
        *self.locale.lock() = bridge.state().settings.locale;
        let (names, bridge) = (self.clone(), bridge.clone());
        tauri::async_runtime::spawn(async move {
            loop {
                let locale = match events.recv().await {
                    Ok(UiEvent::Settings(settings)) => settings.locale,
                    Ok(UiEvent::State(state)) => state.settings.locale,
                    Ok(_) => continue,
                    Err(RecvError::Lagged(_)) => bridge.state().settings.locale,
                    Err(RecvError::Closed) => break,
                };
                *names.locale.lock() = locale;
            }
        });
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn word() -> ForegroundApp {
        ForegroundApp { app_id: "winword".into(), name: "WINWORD".into(), title: Some("报告.docx".into()), window: Some(7) }
    }

    /// docs/dictation.md §18.2: the name is the system's, in the interface's language, and all the
    /// rest is what the probe found.
    #[test]
    fn an_application_gets_the_systems_name_and_keeps_its_id() {
        let names = AppNames::with(|id, hint| {
            assert_eq!((id, hint.name, hint.exe), ("winword", "WINWORD", Some(r"C:\Office16\WINWORD.EXE")));
            Some(format!("Word ({})", hint.language.unwrap_or("system")))
        });
        for (locale, name) in [(Locale::System, "Word (system)"), (Locale::ZhTw, "Word (zh-TW)"), (Locale::En, "Word (en)")] {
            *names.locale.lock() = locale;
            let named = names.name(word(), Some(r"C:\Office16\WINWORD.EXE"), Duration::ZERO);
            assert_eq!(named, ForegroundApp { name: name.into(), ..word() });
        }
    }

    /// The core gives the probe 100 ms and takes a late answer for no application at all: no scene,
    /// no name in the history, no check of the window before the paste. A busy machine that took 60
    /// of them to find the application lost it to a name that took another 40.
    #[test]
    fn regression_a_name_gets_no_more_than_finding_the_application_left() {
        let names = AppNames::with(|_, hint| Some(hint.wait.as_millis().to_string()));
        for (spent, left) in [(0, "40"), (15, "25"), (40, "0"), (90, "0")] {
            assert_eq!(names.name(word(), None, Duration::from_millis(spent)).name, left, "after {spent} ms");
        }
    }

    #[test]
    fn an_application_the_system_has_no_better_name_for_keeps_its_own() {
        assert_eq!(AppNames::with(|_, _| None).name(word(), None, Duration::ZERO), word());
        let unknown = ForegroundApp { app_id: "voltip-no-such-app".into(), name: "Nothing".into(), title: None, window: None };
        assert_eq!(AppNames::default().name(unknown.clone(), None, Duration::ZERO), unknown);
    }
}

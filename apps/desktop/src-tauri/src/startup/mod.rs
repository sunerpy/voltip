//! Device-local close preference and operating-system login item. Neither belongs to the
//! portable settings or the paired computer profile.
#[cfg(target_os = "linux")]
mod linux;
mod login;

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager as _, Runtime};
use voltip_platform::HostOs;
use voltip_platform::tray::{CloseAction, Recovery, close_with_preference};

use login::Login;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Preference {
    background: Option<bool>,
    use_tray_when_available: bool,
    launcher_confirmed: bool,
}

impl Preference {
    fn close(self, recovery: Recovery) -> CloseAction {
        let background = self.background.or_else(|| (self.use_tray_when_available && recovery == Recovery::Tray).then_some(true));
        close_with_preference(HostOs::current(), background, recovery, self.launcher_confirmed)
    }
}

/// The bridge starts broadcasting asynchronously. Its initial default state is not evidence
/// that the setup guide has already been completed. A manual --start-hidden remains explicit.
pub(crate) fn login_can_start_hidden(dir: &Path) -> bool {
    dir.join(voltip_core::SETTINGS_FILE_NAME).is_file() && voltip_core::SettingsStore::new(dir).load().is_ok_and(|settings| !settings.setup_guide_pending)
}

#[derive(Clone, Copy, Debug, Serialize)]
pub(crate) struct Settings {
    background: bool,
    recovery: Recovery,
    launcher_confirmed: bool,
    login: Login,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Change {
    Close { background: bool, confirm: bool },
    Login { enabled: bool, hidden: bool, confirm: bool },
    Quit,
}

/// Read the tiny in-memory preference on close. Only the blocking pool touches the OS
/// registration, serialised with the corresponding readback.
pub(crate) struct Startup {
    path: PathBuf,
    exe: Option<PathBuf>,
    preference: RwLock<Preference>,
    writing: Mutex<()>,
    #[cfg(target_os = "linux")]
    tray: AtomicBool,
    #[cfg(target_os = "linux")]
    launcher: AtomicBool,
    #[cfg(target_os = "linux")]
    hidden: AtomicBool,
}

impl Startup {
    pub(crate) fn new(dir: &Path, live: bool) -> Self {
        let path = dir.join("startup.json");
        let preference = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(e)
                if cfg!(target_os = "linux")
                    && live
                    && e.kind() == std::io::ErrorKind::NotFound
                    && matches!(dir.join(voltip_core::SETTINGS_FILE_NAME).try_exists(), Ok(false))
                    && matches!(dir.join(voltip_core::history::HISTORY_DB_FILE_NAME).try_exists(), Ok(false)) =>
            {
                // Only a new installation defaults to closing into an actual tray. This never
                // registers a login item, and upgrades keep their existing quit behaviour.
                let first = Preference { use_tray_when_available: true, ..Default::default() };
                if crate::main_window::write_kept(&path, &first).is_ok() { first } else { Preference::default() }
            }
            Err(_) => Preference::default(),
        };
        Self {
            path,
            exe: live.then(executable).flatten(),
            preference: RwLock::new(preference),
            writing: Mutex::new(()),
            #[cfg(target_os = "linux")]
            tray: AtomicBool::new(false),
            #[cfg(target_os = "linux")]
            launcher: AtomicBool::new(false),
            #[cfg(target_os = "linux")]
            hidden: AtomicBool::new(false),
        }
    }

    fn recovery<R: Runtime>(&self, app: &AppHandle<R>) -> Recovery {
        #[cfg(target_os = "linux")]
        {
            let _ = app;
            if self.tray.load(Ordering::Acquire) {
                return Recovery::Tray;
            }
            if self.launcher.load(Ordering::Acquire) {
                return Recovery::Launcher;
            }
        }
        #[cfg(not(target_os = "linux"))]
        if crate::platform::tray_installed(app) {
            return Recovery::Tray;
        }
        Recovery::None
    }

    fn save(&self, preference: Preference) -> Result<(), &'static str> {
        crate::main_window::write_kept(&self.path, &preference).map_err(|_| "startup_write")?;
        *self.preference.write() = preference;
        Ok(())
    }

    fn handle<R: Runtime>(&self, app: &AppHandle<R>, change: Option<Change>) -> Result<Settings, &'static str> {
        let _lock = self.writing.lock();
        #[cfg(target_os = "linux")]
        self.refresh_launcher(app);
        let recovery = self.recovery(app);
        let mut pref = *self.preference.read();
        let mut registration = None;
        match change {
            Some(Change::Close { background, confirm }) => {
                confirm_launcher(&mut pref, recovery, background, confirm)?;
                pref.background = Some(background);
                self.save(pref)?;
            }
            Some(Change::Login { enabled, hidden, confirm }) => {
                if enabled && hidden {
                    if recovery == Recovery::None {
                        return Err("startup_no_recovery");
                    }
                    confirm_launcher(&mut pref, recovery, true, confirm)?;
                    if pref.launcher_confirmed != self.preference.read().launcher_confirmed {
                        self.save(pref)?;
                    }
                }
                registration = Some((enabled, hidden));
            }
            Some(Change::Quit) => return Err("startup_invalid"),
            None => {}
        }
        let login = self.exe.as_deref().and_then(|path| login::access(path, registration).ok()).unwrap_or_default();
        if let Some((enabled, hidden)) = registration
            && login != Login::requested(enabled, hidden)
            && login != Login::Disabled
        {
            return Err("startup_registration");
        }
        let close = pref.close(recovery);
        Ok(Settings { background: close != CloseAction::Quit, recovery, launcher_confirmed: pref.launcher_confirmed, login })
    }
}

fn confirm_launcher(pref: &mut Preference, recovery: Recovery, hide: bool, confirm: bool) -> Result<(), &'static str> {
    if hide && recovery == Recovery::Launcher && !pref.launcher_confirmed {
        if !confirm {
            return Err("startup_confirm");
        }
        pref.launcher_confirmed = true;
    }
    Ok(())
}

/// The in-bundle executable of a mounted AppImage disappears on shutdown.
fn executable() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("APPIMAGE") {
        let path = PathBuf::from(path);
        return (path.is_absolute() && path.is_file()).then_some(path);
    }
    std::env::current_exe().ok().filter(|path| path.is_absolute() && path.is_file())
}

pub(crate) fn close_action<R: Runtime>(app: &AppHandle<R>) -> CloseAction {
    let Some(state) = app.try_state::<Startup>() else {
        return voltip_platform::tray::main_window_close(HostOs::current(), crate::platform::tray_installed(app));
    };
    let pref = *state.preference.read();
    let action = pref.close(state.recovery(app));
    #[cfg(target_os = "linux")]
    state.hidden.store(action == CloseAction::Hide, Ordering::Release);
    action
}

pub(crate) fn showing<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "linux")]
    if let Some(state) = app.try_state::<Startup>() {
        state.hidden.store(false, Ordering::Release);
    }
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

#[cfg(target_os = "linux")]
pub(crate) use linux::install;

#[tauri::command]
pub(crate) async fn desktop_startup<R: Runtime>(window: tauri::WebviewWindow<R>, change: Option<Change>) -> Result<Option<Settings>, &'static str> {
    if !cfg!(any(target_os = "linux", windows)) {
        return Ok(None);
    }
    if !matches!(window.label(), crate::MAIN_WINDOW | crate::settings_window::SETTINGS_WINDOW) {
        return Err("startup_window");
    }
    let app = window.app_handle().clone();
    if matches!(change, Some(Change::Quit)) {
        if !app.state::<crate::ShellOptions>().global_hotkey {
            return Err("startup_inactive");
        }
        app.exit(0);
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Startup>().handle(&app, change).map(Some)).await.map_err(|_| "startup_access")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[allow(clippy::unwrap_used)]
    fn regression_login_never_hides_first_setup_or_an_unreadable_installation() {
        // A login can start before the first bridge state is delivered.
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(voltip_core::SETTINGS_FILE_NAME);
        assert!(!login_can_start_hidden(home.path()));
        std::fs::write(&file, b"broken").unwrap();
        assert!(!login_can_start_hidden(home.path()));
        let store = voltip_core::SettingsStore::new(home.path());
        store.save(&voltip_core::Settings { setup_guide_pending: true, ..Default::default() }).unwrap();
        assert!(!login_can_start_hidden(home.path()));
        store.save(&voltip_core::Settings::default()).unwrap();
        assert!(login_can_start_hidden(home.path()));
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[allow(clippy::unwrap_used)]
    fn regression_only_new_installations_default_to_a_real_linux_tray() {
        let dir = tempfile::tempdir().unwrap();
        let first = Startup::new(dir.path(), true);
        let pref = *first.preference.read();
        assert_eq!(pref.close(Recovery::Tray), CloseAction::Hide);
        assert_eq!(pref.close(Recovery::None), CloseAction::Quit);
        // The choice remains local, including across a restart and an explicit change.
        voltip_core::SettingsStore::new(dir.path()).save(&voltip_core::Settings::default()).unwrap();
        assert_eq!(Startup::new(dir.path(), true).preference.read().close(Recovery::Tray), CloseAction::Hide);
        first.save(Preference { background: Some(false), ..pref }).unwrap();
        assert_eq!(Startup::new(dir.path(), true).preference.read().close(Recovery::Tray), CloseAction::Quit);
        let upgraded = tempfile::tempdir().unwrap();
        voltip_core::SettingsStore::new(upgraded.path()).save(&voltip_core::Settings::default()).unwrap();
        assert_eq!(Startup::new(upgraded.path(), true).preference.read().close(Recovery::Tray), CloseAction::Quit);
    }

    #[test]
    fn the_launcher_is_a_recovery_path_only_after_explicit_confirmation() {
        let mut pref = Preference::default();
        assert!(confirm_launcher(&mut pref, Recovery::Launcher, true, false).is_err());
        assert!(!pref.launcher_confirmed);
        assert!(confirm_launcher(&mut pref, Recovery::Launcher, true, true).is_ok());
        assert!(pref.launcher_confirmed);
        assert!(confirm_launcher(&mut pref, Recovery::Launcher, true, false).is_ok());
    }

    #[test]
    #[allow(clippy::unwrap_used)]
    fn preferences_survive_restart_and_a_failed_write_preserves_the_active_choice() {
        let home = tempfile::tempdir().unwrap();
        let state = Startup::new(home.path(), false);
        assert!(state.preference.read().background.is_none());
        state.save(Preference { background: Some(true), launcher_confirmed: true, ..Default::default() }).unwrap();
        let state = Startup::new(home.path(), false);
        assert!(state.preference.read().launcher_confirmed);
        std::fs::create_dir(home.path().join("startup.json.tmp")).unwrap();
        assert!(state.save(Preference::default()).is_err());
        assert_eq!(state.preference.read().background, Some(true));
    }
}

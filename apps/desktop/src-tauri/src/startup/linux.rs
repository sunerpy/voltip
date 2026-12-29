//! StatusNotifierItem uses the session bus, without an AppIndicator runtime or a GTK menu.
//! Registration alone isn't enough: the watcher needs a display host, too.
use std::path::Path;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use gio::prelude::AppInfoExt as _;
use glib::variant::ToVariant as _;
use gtk::{gio, glib};
use ksni::{Tray, TrayMethods as _};
use tauri::{AppHandle, Emitter as _, Manager as _, Runtime};
use voltip_core::ui::UiEvent;
use voltip_platform::tray::{TrayAction, TrayGlyph, TrayLocale, TrayStyle, render_tray_icon, tray_tooltip};
use voltip_tauri_bridge::Bridge;

use super::Startup;
use crate::platform::{glyph_for, run_tray_action};

fn launches(command: &Path, exe: &Path) -> bool {
    let Ok(args) = glib::shell_parse_argv(command) else { return false };
    let Some((program, fields)) = args.split_first() else { return false };
    if !fields.iter().all(|v| matches!(v.to_str(), Some("%u" | "%U" | "%f" | "%F"))) {
        return false;
    }
    glib::find_program_in_path(program).and_then(|bin| bin.canonicalize().ok()).is_some_and(|bin| exe.canonicalize().is_ok_and(|target| target == bin))
}

fn can_relaunch(exe: &Path, id: &str) -> bool {
    if !["voltip.desktop", "Voltip.desktop", "dev.voltip.desktop.desktop", "voltip-desktop.desktop"]
        .into_iter()
        .filter_map(gio::DesktopAppInfo::new)
        .any(|info| info.should_show() && !info.is_hidden() && info.commandline().is_some_and(|command| launches(&command, exe)))
    {
        return false;
    }
    // tauri-plugin-single-instance can start without a session bus. A desktop file that
    // launches a different process would not restore this window.
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else { return false };
    bus.call_sync(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "GetConnectionUnixProcessID",
        Some(&(format!("{id}.SingleInstance"),).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        1000,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|v| v.get::<(u32,)>())
        == Some((std::process::id(),))
}

impl Startup {
    pub(super) fn refresh_launcher<R: Runtime>(&self, app: &AppHandle<R>) {
        let available = self.exe.as_deref().is_some_and(|exe| can_relaunch(exe, &app.config().identifier));
        self.launcher.store(available, Ordering::Release);
    }

    fn check_hidden<R: Runtime>(&self, app: &AppHandle<R>) {
        if self.hidden.load(Ordering::Acquire)
            && !self.recovery(app).can_hide(self.preference.read().launcher_confirmed)
            && self.hidden.swap(false, Ordering::AcqRel)
        {
            // The only recovery path just vanished. Restore a taskbar entry, without asking
            // for keyboard focus or changing a window that was hidden explicitly on the CLI.
            if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) {
                let _ = window.show();
                let _ = window.minimize();
            }
        }
    }
}

fn availability<R: Runtime>(app: &AppHandle<R>, available: bool) {
    let Some(state) = app.try_state::<Startup>() else { return };
    if state.tray.swap(available, Ordering::AcqRel) != available {
        state.check_hidden(app);
        let _ = app.emit("voltip://startup", ());
    }
}

struct Item<R: Runtime> {
    app: AppHandle<R>,
    ready: Arc<AtomicBool>,
    locale: TrayLocale,
    glyph: TrayGlyph,
}

impl<R: Runtime> Tray for Item<R> {
    fn id(&self) -> String {
        "voltip".into()
    }
    fn title(&self) -> String {
        tray_tooltip(self.glyph, self.locale).into()
    }
    fn activate(&mut self, _x: i32, _y: i32, _token: Option<String>) {
        run_tray_action(&self.app, TrayAction::Open);
    }
    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        [22, 44]
            .into_iter()
            .map(|size| {
                let mut data = render_tray_icon(self.glyph, size, TrayStyle::Color);
                for pixel in data.as_chunks_mut::<4>().0 {
                    pixel.rotate_right(1);
                }
                ksni::Icon { width: size as i32, height: size as i32, data }
            })
            .collect()
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        [TrayAction::Open, TrayAction::Settings, TrayAction::Quit]
            .into_iter()
            .map(|action| {
                ksni::menu::StandardItem {
                    label: action.label(self.locale).to_owned(),
                    activate: Box::new(move |this: &mut Self, _| run_tray_action(&this.app, action)),
                    ..Default::default()
                }
                .into()
            })
            .collect()
    }
    fn tray_available(&self) {
        self.ready.store(true, Ordering::Release);
        availability(&self.app, true);
    }
    fn tray_unavailable(&self, _reason: ksni::Error) -> bool {
        self.ready.store(false, Ordering::Release);
        availability(&self.app, false);
        true
    }
}

fn locale(bridge: &Bridge) -> TrayLocale {
    bridge.state().settings.locale.explicit().unwrap_or_else(crate::platform::system_locale)
}

pub(crate) fn install<R: Runtime>(app: AppHandle<R>, bridge: Bridge, login_hidden: bool) {
    let mut events = bridge.events();
    app.state::<Startup>().hidden.store(login_hidden, Ordering::Release);
    tauri::async_runtime::spawn(async move {
        // NoHost / NoWatcher arrive in tray_unavailable even during the initial registration.
        let ready = Arc::new(AtomicBool::new(true));
        let item = Item { app: app.clone(), ready: ready.clone(), locale: locale(&bridge), glyph: glyph_for(&bridge.state().dictation.phase) };
        let launch = app.clone();
        let launcher = tauri::async_runtime::spawn_blocking(move || launch.state::<Startup>().refresh_launcher(&launch));
        let tray = tokio::time::timeout(Duration::from_secs(5), item.assume_sni_available(true).spawn()).await.ok().and_then(Result::ok);
        let _ = launcher.await;
        availability(&app, tray.is_some() && ready.load(Ordering::Acquire));
        let state = app.state::<Startup>();
        if !state.recovery(&app).can_hide(state.preference.read().launcher_confirmed) && state.hidden.swap(false, Ordering::AcqRel) {
            crate::show_main_window(&app);
        }
        let mut check = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                _ = check.tick() => {
                    if tray.as_ref().is_some_and(ksni::Handle::is_stopped) {
                        availability(&app, false);
                    }
                    if state.hidden.load(Ordering::Acquire) && !state.tray.load(Ordering::Acquire) {
                        let probe = app.clone();
                        let _ = tauri::async_runtime::spawn_blocking(move || probe.state::<Startup>().refresh_launcher(&probe)).await;
                        state.check_hidden(&app);
                    }
                }
                event = events.recv() => {
                    use tokio::sync::broadcast::error::RecvError;
                    let (language, phase) = match event {
                        Ok(UiEvent::Dictation(status)) => (None, glyph_for(&status.phase)),
                        Ok(UiEvent::Settings(_) | UiEvent::State(_)) | Err(RecvError::Lagged(_)) =>
                            (Some(locale(&bridge)), glyph_for(&bridge.state().dictation.phase)),
                        Ok(_) => continue,
                        Err(RecvError::Closed) => break,
                    };
                    if let Some(handle) = &tray {
                        handle.update(|tray| {
                            if let Some(locale) = language {
                                tray.locale = locale;
                            }
                            tray.glyph = phase;
                        }).await;
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[allow(clippy::unwrap_used)]
    fn the_launcher_must_reopen_the_same_program_without_an_action() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("Voltip Test.AppImage");
        std::fs::write(&exe, b"").unwrap();
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
        let cmd = format!("\"{}\"", exe.display());
        assert!(launches(Path::new(&cmd), &exe));
        assert!(launches(Path::new(&format!("{cmd} %U")), &exe));
        assert!(!launches(Path::new(&format!("{cmd} --quit")), &exe));
        assert!(!launches(Path::new(&cmd), dir.path()));
        assert!(!launches(Path::new("\""), &exe));
    }
}

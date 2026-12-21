//! The user's Home Assistant as the runtime keeps it (docs/dictation.md §36): the address and the
//! pipeline in `Settings.home`, the token in the keychain ([`HOME_TOKEN_ENTRY`], read at every
//! start), the link the engine's home takes go through, the settings' 测试连接, and the name sync
//! that makes the home term pack — at start, after every `SetHome`, and on `HomeSyncNames`. The
//! shell's port ([`super::CoreConfig::home`]) opens a connection of its own for every call. No log
//! line names the address, the token or the user's names.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;

use super::{CoreEvent, Runtime, now_ms};
use crate::CoreError;
use crate::home::{
    HOME_NAMES_DEADLINE, HOME_PROBE_WAIT, HomeAssistant, HomeConnection, HomeError, HomeFailure, HomeLink, HomeNames, HomeProbeFailure, HomeProbeOutcome,
    check_home_pipeline, check_home_token, check_home_url, term_pack,
};
use crate::settings::{HOME_TOKEN_ENTRY, HomeSettings};
use crate::ui::HomeStatus;

/// Why a home command is refused where the shell reaches no Home Assistant (the phone).
pub const HOME_UNAVAILABLE: &str = "home: 此设备不能连接 Home Assistant";

/// Why a name sync is refused while no Home Assistant is set up.
const HOME_NOT_SET_UP: &str = "home: 没有设置 Home Assistant";

/// What a name sync found.
#[derive(Debug)]
pub(super) struct NamesSynced {
    /// [`HomeRuntime::epoch`] when it left: a sync of an earlier connection is dropped.
    epoch: u64,
    /// The names, or why there are none.
    names: Result<HomeNames, HomeError>,
}

/// The home take's part of the runtime.
pub(super) struct HomeRuntime {
    /// The shell's client; `None` where it reaches none.
    port: Option<Arc<dyn HomeAssistant>>,
    /// The token as the keychain holds it.
    token: Option<String>,
    /// `UiState.home` as last told.
    status: HomeStatus,
    /// Counts the changes of the settings and the token: a sync that left before the last one
    /// reports for nothing.
    epoch: u64,
    /// The epoch of the sync in flight, if any.
    syncing: Option<u64>,
    /// The syncs report here.
    tx: mpsc::Sender<NamesSynced>,
}

impl HomeRuntime {
    /// With the shell's port, if it has one, and the token read from the keychain at start.
    pub(super) fn new(port: Option<Arc<dyn HomeAssistant>>, token: Option<String>) -> (Self, mpsc::Receiver<NamesSynced>) {
        let (tx, rx) = mpsc::channel(4);
        let status = HomeStatus { token_saved: token.is_some(), ..HomeStatus::default() };
        (Self { port, token, status, epoch: 0, syncing: None, tx }, rx)
    }

    /// The connection `settings` and the token make: none while one of the address and the token
    /// is missing.
    fn connection(&self, settings: &HomeSettings) -> Option<HomeConnection> {
        let url = settings.url.clone()?;
        let token = self.token.clone()?;
        Some(HomeConnection { url, token, pipeline: settings.pipeline.clone() })
    }

    /// The link the engine's home takes go through: the port and [`Self::connection`].
    pub(super) fn link(&self, settings: &HomeSettings) -> Option<HomeLink> {
        let port = self.port.clone()?;
        self.connection(settings).map(|connection| HomeLink { port, connection })
    }

    /// Whether the shell has a port at all.
    pub(super) fn available(&self) -> bool {
        self.port.is_some()
    }
}

impl Runtime {
    /// Tell the UI where the token and the name sync stand.
    pub(super) fn emit_home(&mut self) {
        self.home.status.token_saved = self.home.token.is_some();
        self.emit(CoreEvent::Home(self.home.status.clone()));
    }

    /// `SetHome`: check the address and the pipeline, keep the token in the keychain (`None` keeps
    /// the saved one, a blank one removes it), persist, hand the engine the new link and sync the
    /// names again. Refused, with nothing saved, when any part cannot be used.
    pub(super) fn set_home(&mut self, home: HomeSettings, token: Option<String>) -> Result<(), CoreError> {
        if !self.home.available() {
            return Err(CoreError::Invalid(HOME_UNAVAILABLE.into()));
        }
        let home = home.checked().map_err(CoreError::Invalid)?;
        let token = match token {
            None => self.home.token.clone(),
            Some(new) => check_home_token(&new).map_err(|e| CoreError::Invalid(format!("home.token: {e}")))?,
        };
        if token != self.home.token {
            match &token {
                Some(value) => self.secrets.set(HOME_TOKEN_ENTRY, value.as_bytes())?,
                None => self.secrets.delete(HOME_TOKEN_ENTRY)?,
            }
            self.home.token = token;
            tracing::info!(secret = HOME_TOKEN_ENTRY, "home assistant token updated");
        }
        let moved = home.url != self.settings.home.url;
        self.settings.home = home;
        self.save_settings()?;
        self.follow_home(moved);
        Ok(())
    }

    /// Put the settings and the token in force: the engine's link (a new one starts a new
    /// conversation) and a new name sync. Another address drops the names of the Home Assistant
    /// before it; nothing set up drops them all.
    fn follow_home(&mut self, moved: bool) {
        let link = self.home.link(&self.settings.home);
        self.home.epoch = self.home.epoch.wrapping_add(1);
        if moved || link.is_none() {
            self.dictation.set_home_terms(Arc::new(Vec::new()));
            self.home.status = HomeStatus::default();
        }
        let configured = link.is_some();
        self.dictation.set_home(link);
        self.emit_home();
        if configured {
            self.sync_home_names();
        }
    }

    /// `HomeSyncNames`: read the names again now. Refused where the shell reaches no Home Assistant
    /// and while none is set up.
    pub(super) fn home_sync_names(&mut self) -> Result<(), CoreError> {
        if !self.home.available() {
            return Err(CoreError::Invalid(HOME_UNAVAILABLE.into()));
        }
        if self.home.link(&self.settings.home).is_none() {
            return Err(CoreError::Invalid(HOME_NOT_SET_UP.into()));
        }
        self.sync_home_names();
        Ok(())
    }

    /// Read the areas', devices' and entities' names on a task, within [`HOME_NAMES_DEADLINE`]:
    /// nothing to do while no Home Assistant is set up, or while a sync of the same connection runs.
    pub(super) fn sync_home_names(&mut self) {
        let Some(HomeLink { port, connection }) = self.home.link(&self.settings.home) else { return };
        let epoch = self.home.epoch;
        if self.home.syncing == Some(epoch) {
            return;
        }
        self.home.syncing = Some(epoch);
        let tx = self.home.tx.clone();
        tokio::spawn(async move {
            let names = read_names(port.as_ref(), &connection, HOME_NAMES_DEADLINE).await;
            let _ = tx.send(NamesSynced { epoch, names }).await;
        });
    }

    /// A name sync ended: the term pack the engine's home takes use from now on, and the UI told.
    /// A failed sync keeps the names of the last one that worked; one of an earlier connection is
    /// dropped.
    pub(super) fn on_home_names(&mut self, synced: NamesSynced) {
        let NamesSynced { epoch, names } = synced;
        if self.home.syncing == Some(epoch) {
            self.home.syncing = None;
        }
        if epoch != self.home.epoch {
            tracing::debug!("a name sync of an earlier connection dropped");
            return;
        }
        match names {
            Ok(names) => {
                let pack = term_pack(&names);
                let count = u32::try_from(pack.len()).unwrap_or(u32::MAX);
                tracing::info!(
                    areas = names.areas.len(),
                    devices = names.devices.len(),
                    entities = names.entities.len(),
                    terms = count,
                    "home assistant names synced"
                );
                self.dictation.set_home_terms(Arc::new(pack));
                self.home.status.names_count = count;
                self.home.status.synced_at_ms = Some(now_ms());
                self.home.status.error = None;
            }
            Err(e) => {
                tracing::warn!(error = %e, "home assistant names not synced");
                self.home.status.error = Some(e.failure);
            }
        }
        self.emit_home();
    }

    /// `HomeProbe` (测试连接): sign in to Home Assistant with the form's values over the saved ones
    /// (the token is never stored by it) on a task, and answer with `HomeProbe`. What can be told
    /// before any request — no port, no address, an address that cannot be used, no token — is
    /// answered at once.
    pub(super) fn home_probe(&mut self, url: Option<String>, token: Option<String>, pipeline: Option<String>) {
        let (port, connection) = match self.home_probe_target(url, token, pipeline) {
            Ok(target) => target,
            Err(reason) => {
                tracing::info!(?reason, "home assistant probe refused before any request");
                self.emit(CoreEvent::HomeProbe(HomeProbeOutcome::refused(reason)));
                return;
            }
        };
        let evt = self.evt.clone();
        tokio::spawn(async move {
            let outcome = probe_home(port.as_ref(), &connection, HOME_PROBE_WAIT).await;
            if evt.send(CoreEvent::HomeProbe(outcome)).is_err() {
                tracing::debug!("home assistant probe answered after the UI went away");
            }
        });
    }

    /// The port and the connection a probe goes out with: a value the form holds (blank: the saved
    /// one), checked as `SetHome` would check it.
    fn home_probe_target(
        &self,
        url: Option<String>,
        token: Option<String>,
        pipeline: Option<String>,
    ) -> Result<(Arc<dyn HomeAssistant>, HomeConnection), HomeProbeFailure> {
        let port = self.home.port.clone().ok_or(HomeProbeFailure::Unsupported)?;
        let draft = |value: Option<String>| value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let url = draft(url).map(|url| url.trim_end_matches('/').to_owned()).or_else(|| self.settings.home.url.clone()).ok_or(HomeProbeFailure::UrlMissing)?;
        check_home_url(&url)?;
        let pipeline = match draft(pipeline) {
            Some(typed) => check_home_pipeline(&typed).map_err(|_| HomeProbeFailure::InvalidPipeline)?,
            None => self.settings.home.pipeline.clone(),
        };
        let token = match draft(token) {
            Some(typed) => check_home_token(&typed).map_err(|_| HomeProbeFailure::InvalidToken)?,
            None => self.home.token.clone(),
        };
        let token = token.ok_or(HomeProbeFailure::TokenMissing)?;
        Ok((port, HomeConnection { url, token, pipeline }))
    }
}

/// [`HomeAssistant::probe`] within `wait`, as the settings show it: the version and the time, or
/// why not by kind. No line of the log names the address.
async fn probe_home(port: &dyn HomeAssistant, connection: &HomeConnection, wait: Duration) -> HomeProbeOutcome {
    let started = tokio::time::Instant::now();
    match tokio::time::timeout(wait, port.probe(connection)).await {
        Ok(Ok(info)) => {
            let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            tracing::info!(latency_ms, "home assistant probe answered");
            HomeProbeOutcome::Ok { version: info.version, latency_ms }
        }
        Ok(Err(e)) => {
            tracing::info!(error = %e, "home assistant probe failed");
            e.into()
        }
        Err(_) => {
            tracing::info!(wait_s = wait.as_secs(), "home assistant probe did not answer in time");
            HomeProbeOutcome::refused(HomeProbeFailure::Timeout)
        }
    }
}

/// [`HomeAssistant::names`] within `deadline`; a port that runs past it is a timeout.
async fn read_names(port: &dyn HomeAssistant, connection: &HomeConnection, deadline: Duration) -> Result<HomeNames, HomeError> {
    match tokio::time::timeout(deadline, port.names(connection)).await {
        Ok(names) => names,
        Err(_) => Err(HomeError::new(HomeFailure::Timeout)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::fakes::{FAKE_HOME_VERSION, FakeHome};

    fn connection() -> HomeConnection {
        HomeConnection { url: "http://192.168.1.20:8123".into(), token: "eyJ.token".into(), pipeline: None }
    }

    /// The link needs the port, the address and the token; the pipeline rides along.
    #[test]
    fn a_link_needs_the_port_the_address_and_the_token() {
        let settings = HomeSettings { url: Some("http://192.168.1.20:8123".into()), pipeline: Some("01hx".into()) };
        let port: Arc<dyn HomeAssistant> = Arc::new(FakeHome::action_done("好"));
        let (home, _rx) = HomeRuntime::new(Some(port.clone()), Some("eyJ.token".into()));
        assert!(home.available() && home.status.token_saved);
        let link = home.link(&settings).unwrap();
        assert_eq!(link.connection, HomeConnection { pipeline: Some("01hx".into()), ..connection() });
        assert!(home.link(&HomeSettings::default()).is_none(), "no address");
        let (tokenless, _rx) = HomeRuntime::new(Some(port), None);
        assert!(tokenless.link(&settings).is_none() && !tokenless.status.token_saved, "no token");
        let (portless, _rx) = HomeRuntime::new(None, Some("eyJ.token".into()));
        assert!(portless.link(&settings).is_none() && !portless.available(), "no port");
    }

    /// docs/dictation.md §36 (10b): the probe answers with the version and the time, a failure by
    /// its kind with what the client saw, and a port that answers nothing within the wait is a
    /// timeout.
    #[tokio::test(start_paused = true)]
    async fn the_probe_answers_by_kind_and_gives_up_after_its_wait() {
        let slow = FakeHome::action_done("好").slow(Duration::from_millis(250));
        assert_eq!(probe_home(&slow, &connection(), HOME_PROBE_WAIT).await, HomeProbeOutcome::Ok { version: Some(FAKE_HOME_VERSION.into()), latency_ms: 250 });
        assert_eq!(slow.probes(), vec![connection()]);
        let refused = FakeHome::failing(HomeError::new(HomeFailure::Auth).with_detail("auth_invalid"));
        assert_eq!(
            probe_home(&refused, &connection(), HOME_PROBE_WAIT).await,
            HomeProbeOutcome::Failed { reason: HomeProbeFailure::Auth, detail: Some("auth_invalid".into()) }
        );
        let started = tokio::time::Instant::now();
        assert_eq!(probe_home(&FakeHome::never(), &connection(), HOME_PROBE_WAIT).await, HomeProbeOutcome::refused(HomeProbeFailure::Timeout));
        assert_eq!(started.elapsed(), HOME_PROBE_WAIT);
    }

    /// docs/dictation.md §36 (10b): the name sync reads the names, or fails by kind; a port that
    /// runs past the deadline is a timeout at the deadline.
    #[tokio::test(start_paused = true)]
    async fn the_name_sync_ends_at_its_deadline() {
        let names = HomeNames { areas: vec![crate::home::HomeArea { name: "客厅".into(), aliases: Vec::new() }], ..HomeNames::default() };
        let port = FakeHome::action_done("好").with_names(names.clone());
        assert_eq!(read_names(&port, &connection(), HOME_NAMES_DEADLINE).await.unwrap(), names);
        let broken = FakeHome::action_done("好").names_failing(HomeError::new(HomeFailure::Protocol));
        assert_eq!(read_names(&broken, &connection(), HOME_NAMES_DEADLINE).await.unwrap_err().failure, HomeFailure::Protocol);
        let started = tokio::time::Instant::now();
        let hung = read_names(&FakeHome::never(), &connection(), HOME_NAMES_DEADLINE).await;
        assert_eq!(hung.unwrap_err(), HomeError::new(HomeFailure::Timeout));
        assert_eq!(started.elapsed(), HOME_NAMES_DEADLINE);
    }
}

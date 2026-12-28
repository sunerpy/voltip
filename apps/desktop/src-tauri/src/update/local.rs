//! Local signed updates on macOS. The command only delivers a package. The running
//! app owns the updater, backup and keychain, and reports the result before relaunch.
//! Only a random request id crosses the single-instance socket. In particular the
//! receiving app never opens a path supplied over that socket.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager as _, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt as _};
use voltip_core::dictation::DictationPhase;
use voltip_core::import::ImportState;
use voltip_core::models::ModelInstallState;
use voltip_tauri_bridge::Bridge;

use super::{UpdateSlot, UpdaterConfig};
use crate::cli::ExitCode;

const PACKAGE_LIMIT: u64 = 256 * 1024 * 1024;
const META_LIMIT: u64 = 16 * 1024;
const ID_LEN: usize = 24;
const WAIT: Duration = Duration::from_secs(300);
type Result<T> = std::result::Result<T, Failure>;

/// Only a fixed outcome crosses back to the command. No paths, system errors or secrets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Failure {
    Input,
    Unavailable,
    Busy,
    Verification,
    Install,
    Unknown,
}

impl Failure {
    fn message(self) -> &'static str {
        match self {
            Self::Input => "expected a local Voltip_<version>_<arch>.app.tar.gz and its .sig",
            Self::Unavailable => "start the installed Voltip and run the command from the same app",
            Self::Busy => "Voltip is busy or an update is already pending",
            Self::Verification => "check the update signature and version; only --install-candidate allows the same version",
            Self::Install => "the update did not complete; check the running Voltip",
            Self::Unknown => "the install result is unknown; check Voltip before trying again",
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Request {
    version: String,
    candidate: bool,
    signature: String,
    executable: PathBuf,
}

fn directory() -> Result<PathBuf> {
    directories::ProjectDirs::from("dev", "voltip", "Voltip").map(|dirs| dirs.cache_dir().join("local-updates")).ok_or(Failure::Unavailable)
}

fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let metadata = path.symlink_metadata().map_err(|_| Failure::Input)?;
    if !metadata.is_file() || !(1..=limit).contains(&metadata.len()) {
        return Err(Failure::Input);
    }
    let mut bytes = Vec::new();
    fs::File::open(path).and_then(|file| file.take(limit + 1).read_to_end(&mut bytes)).map_err(|_| Failure::Input)?;
    if bytes.len() as u64 != metadata.len() {
        return Err(Failure::Input);
    }
    Ok(bytes)
}

fn version(name: &str, arch: &str) -> Result<String> {
    let suffix = match arch {
        "aarch64" => "_aarch64.app.tar.gz",
        "x86_64" => "_x64.app.tar.gz",
        _ => return Err(Failure::Input),
    };
    name.strip_prefix("Voltip_")
        .and_then(|s| s.strip_suffix(suffix))
        .filter(|s| !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b)))
        .map(str::to_owned)
        .ok_or(Failure::Input)
}

fn submit_to(root: &Path, package: &Path, candidate: bool, notify: impl FnOnce(&str) -> Result<()>, wait: Duration) -> Result<()> {
    let version = version(package.file_name().and_then(|f| f.to_str()).ok_or(Failure::Input)?, std::env::consts::ARCH)?;
    let signature = String::from_utf8(read(&package.with_extension("gz.sig"), META_LIMIT / 2)?).map_err(|_| Failure::Input)?;
    let request = Request { version, candidate, signature, executable: std::env::current_exe().map_err(|_| Failure::Unavailable)? };
    fs::create_dir_all(root).map_err(|_| Failure::Input)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix("").rand_bytes(ID_LEN);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let dir = builder.tempdir_in(root).map_err(|_| Failure::Input)?;
    let path = dir.path();
    fs::write(path.join("package"), read(package, PACKAGE_LIMIT)?).map_err(|_| Failure::Input)?;
    fs::write(path.join("request"), serde_json::to_vec(&request).map_err(|_| Failure::Input)?).map_err(|_| Failure::Input)?;
    notify(path.file_name().and_then(|n| n.to_str()).ok_or(Failure::Input)?)?;
    // A successful forward only says the plugin delivered the id. Wait for installation.
    let deadline = Instant::now() + wait;
    loop {
        if path.join("result").exists() {
            return serde_json::from_slice(&read(&path.join("result"), 256).map_err(|_| Failure::Unknown)?).map_err(|_| Failure::Unknown)?;
        }
        if Instant::now() >= deadline {
            return Err(Failure::Unknown);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(crate) fn submit(package: &Path, candidate: bool, out: &mut dyn Write, err: &mut dyn Write) -> ExitCode {
    let notify = |id: &str| {
        let ok =
            Command::new(std::env::current_exe().map_err(|_| Failure::Unavailable)?).args(["--apply-staged-update", id]).status().is_ok_and(|s| s.success());
        ok.then_some(()).ok_or(Failure::Unavailable)
    };
    match directory().and_then(|root| submit_to(&root, package, candidate, notify, WAIT)) {
        Ok(()) => {
            let _ = writeln!(out, "installed");
            ExitCode::Ok
        }
        Err(reason) => {
            let _ = writeln!(err, "voltip: {}", reason.message());
            ExitCode::Failed
        }
    }
}

fn claim(root: &Path, id: &str) -> Option<PathBuf> {
    if id.len() != ID_LEN || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let dir = root.join(id);
    let info = dir.symlink_metadata().ok()?;
    if !info.is_dir() || info.modified().ok()?.elapsed().ok()? > WAIT {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        if info.mode() & 0o077 != 0 || info.uid() != root.metadata().ok()?.uid() {
            return None;
        }
    }
    fs::File::create_new(dir.join("claimed")).ok()?;
    Some(dir)
}

fn reply(dir: &Path, result: Result<()>) {
    let work = dir.join("reply");
    if fs::File::create_new(&work)
        .and_then(|f| serde_json::to_writer(f, &result).map_err(std::io::Error::other))
        .and_then(|()| fs::rename(work, dir.join("result")))
        .is_err()
    {
        tracing::warn!("local update command no longer waiting for a result");
    }
}

/// restore_update uses the installed app's public key and requires the signature
/// to bind the version, even for a local file. It never fetches the metadata URL.
fn verified<R: Runtime>(app: &AppHandle<R>, config: &UpdaterConfig, dir: &Path) -> Result<(Update, Vec<u8>)> {
    let request: Request = serde_json::from_slice(&read(&dir.join("request"), META_LIMIT)?).map_err(|_| Failure::Input)?;
    if request.executable != std::env::current_exe().map_err(|_| Failure::Unavailable)? {
        return Err(Failure::Unavailable);
    }
    let mut builder = app.updater_builder().endpoints(config.endpoints.clone()).map_err(|_| Failure::Verification)?.pubkey(config.pubkey.clone());
    if request.candidate {
        builder = builder.version_comparator(|current, release| !release.version.cmp_precedence(&current).is_lt());
    }
    let update = builder
        .build()
        .map_err(|_| Failure::Verification)?
        .restore_update(serde_json::json!({
            "version": request.version, "signature": request.signature.trim(), "url": "file:///Voltip.app.tar.gz"
        }))
        .map_err(|_| Failure::Verification)?
        .ok_or(Failure::Verification)?;
    let bytes = read(&dir.join("package"), PACKAGE_LIMIT)?;
    update.verify(&bytes).map_err(|_| Failure::Verification)?;
    Ok((update, bytes))
}

pub(super) fn idle(bridge: &Bridge) -> bool {
    let state = bridge.state();
    matches!(state.dictation.phase, DictationPhase::Idle)
        && !state.imports.jobs.iter().any(|job| job.state.is_running() || matches!(job.state, ImportState::Queued))
        && !state.models.iter().any(|m| matches!(m.state, ModelInstallState::Downloading { .. } | ModelInstallState::Verifying))
}

async fn apply<R: Runtime>(app: &AppHandle<R>, bridge: &Bridge, slot: &UpdateSlot, dir: &Path) -> Result<()> {
    let config = slot.config.clone().ok_or(Failure::Unavailable)?;
    // Outside a bundle the plugin would target the executable's parent directory.
    if !std::env::current_exe().is_ok_and(|path| path.ends_with("Voltip.app/Contents/MacOS/voltip-desktop")) {
        return Err(Failure::Unavailable);
    }
    if !idle(bridge) || slot.read_marker().is_some() {
        return Err(Failure::Busy);
    }
    let (handle, stage) = (app.clone(), dir.to_path_buf());
    let (update, bytes) = tauri::async_runtime::spawn_blocking(move || verified(&handle, &config, &stage)).await.map_err(|_| Failure::Verification)??;
    if !idle(bridge) {
        return Err(Failure::Busy);
    }
    super::install_verified(app, bridge, slot, update, bytes).await.map_err(|_| Failure::Install)
}

pub(crate) fn receive<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Ok(root) = directory() else { return };
    receive_in(app, &root, id);
}

fn receive_in<R: Runtime>(app: &AppHandle<R>, root: &Path, id: &str) {
    let Some(dir) = claim(root, id) else { return };
    let (Some(bridge), Some(slot)) = (app.try_state::<Bridge>(), app.try_state::<Arc<UpdateSlot>>()) else {
        reply(&dir, Err(Failure::Unavailable));
        return;
    };
    if !slot.enabled() {
        reply(&dir, Err(Failure::Unavailable));
        return;
    }
    if !slot.try_begin() {
        reply(&dir, Err(Failure::Busy));
        return;
    }
    let (app, bridge, slot) = (app.clone(), bridge.inner().clone(), slot.inner().clone());
    tauri::async_runtime::spawn(async move {
        let previous = slot.status();
        match apply(&app, &bridge, &slot, &dir).await {
            Ok(()) => {
                reply(&dir, Ok(()));
                crate::restart::after_update(&app);
            }
            Err(reason) => {
                slot.finish(&bridge, Some(previous));
                tracing::warn!(?reason, "local update stopped");
                reply(&dir, Err(reason));
            }
        }
    });
}

#[cfg(test)]
mod tests;

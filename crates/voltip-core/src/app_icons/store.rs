//! `<data_dir>/app-icons/`: one file per application, named by the SHA-256 of its id so that the
//! directory's listing names no application. Of this computer only: no backup carries it, no phone
//! gets it.

use std::collections::HashSet;
use std::io::{ErrorKind, Read as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use sha2::{Digest as _, Sha256};

use super::{AppIcon, IconFormat, image};
use crate::audio_cache::write_private;
use crate::dictation::archive::create_private_dir;

/// The icons' directory, under the data directory.
pub const APP_ICONS_DIR: &str = "app-icons";

const FORMATS: [IconFormat; 2] = [IconFormat::Png, IconFormat::Svg];

fn extension(format: IconFormat) -> &'static str {
    match format {
        IconFormat::Png => "png",
        IconFormat::Svg => "svg",
    }
}

/// The name of an application's file, without the extension.
fn stem(app_id: &str) -> String {
    hex::encode(Sha256::digest(app_id.as_bytes()))
}

/// The files. Reading takes no lock: a file is replaced whole.
#[derive(Debug)]
pub(super) struct IconStore {
    dir: PathBuf,
    /// Held while files are written, renamed or deleted.
    writing: Mutex<()>,
}

impl IconStore {
    pub(super) fn new(data_dir: &Path) -> Self {
        Self { dir: data_dir.join(APP_ICONS_DIR), writing: Mutex::new(()) }
    }

    fn path(&self, app_id: &str, format: IconFormat) -> PathBuf {
        self.dir.join(format!("{}.{}", stem(app_id), extension(format)))
    }

    /// The icon kept for `app_id`. A file that is not an icon is deleted and counts as none.
    pub(super) fn read(&self, app_id: &str) -> Option<AppIcon> {
        FORMATS.into_iter().find_map(|format| {
            let path = self.path(app_id, format);
            match read_file(&path, format) {
                Contents::Icon(icon) => Some(icon),
                Contents::Missing => None,
                Contents::Unusable => {
                    self.remove_unusable(&path, format);
                    None
                }
            }
        })
    }

    /// How long ago the icon of `app_id` was kept, when there is one. A date in the future counts
    /// as long ago: the clock was wrong when it was kept. So does an icon found by the id alone.
    pub(super) fn age(&self, app_id: &str) -> Option<Duration> {
        let icon = self.read(app_id)?;
        let kept = std::fs::metadata(self.path(app_id, icon.format)).and_then(|m| m.modified()).ok()?;
        Some(kept.elapsed().unwrap_or(Duration::MAX))
    }

    /// Keep `icon` for `app_id`, unless `still_wanted` says no once nothing else changes the files
    /// any more; whether it was kept. One found `by_id` alone may be another program's of the same
    /// name: it takes no icon's place, and is dated so long ago that the application's own replaces
    /// it the next time it is in front.
    pub(super) fn write(&self, app_id: &str, icon: &AppIcon, by_id: bool, still_wanted: impl FnOnce() -> bool) -> std::io::Result<bool> {
        let _writing = self.writing.lock();
        if !still_wanted() || (by_id && self.has(app_id)) {
            return Ok(false);
        }
        create_private_dir(&self.dir)?;
        let path = self.path(app_id, icon.format);
        write_private(&path, &icon.bytes)?;
        if by_id && let Err(e) = std::fs::File::options().write(true).open(&path).and_then(|file| file.set_modified(SystemTime::UNIX_EPOCH)) {
            tracing::debug!(error = %e.kind(), "an application icon found by its id could not be dated");
        }
        for other in FORMATS.into_iter().filter(|format| *format != icon.format) {
            remove(&self.path(app_id, other));
        }
        Ok(true)
    }

    /// An icon is kept for `app_id`, a usable one. For the holder of `writing`: it deletes nothing.
    fn has(&self, app_id: &str) -> bool {
        FORMATS.into_iter().any(|format| matches!(read_file(&self.path(app_id, format), format), Contents::Icon(_)))
    }

    pub(super) fn clear(&self) {
        self.retain(HashSet::new);
    }

    pub(super) fn is_empty(&self) -> bool {
        self.files().next().is_none()
    }

    /// Delete the icons of the applications `keep` does not name, and what an interrupted write
    /// left. `keep` is asked once nothing else changes the files any more.
    pub(super) fn retain(&self, keep: impl FnOnce() -> HashSet<String>) {
        let _writing = self.writing.lock();
        let kept: HashSet<String> = keep().iter().map(|id| stem(id)).collect();
        for path in self.files() {
            let temporary = path.extension().is_some_and(|e| e == "tmp");
            let named = path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| kept.contains(s));
            if temporary || !named {
                remove(&path);
            }
        }
    }

    /// The directory's own files; anything else in it is not ours to delete.
    fn files(&self) -> impl Iterator<Item = PathBuf> + use<> {
        std::fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e, "png" | "svg" | "tmp")))
    }

    fn remove_unusable(&self, path: &Path, format: IconFormat) {
        let _writing = self.writing.lock();
        // It may have been replaced since it was read.
        if matches!(read_file(path, format), Contents::Unusable) {
            tracing::debug!("a kept application icon was unusable and is deleted");
            remove(path);
        }
    }
}

enum Contents {
    Missing,
    Icon(AppIcon),
    Unusable,
}

fn read_file(path: &Path, format: IconFormat) -> Contents {
    let limit = format.max_bytes() as u64 + 1;
    let mut bytes = Vec::new();
    match std::fs::File::open(path).and_then(|file| file.take(limit).read_to_end(&mut bytes)) {
        Ok(_) => {
            let icon = AppIcon { format, bytes };
            if image::is_usable(&icon) { Contents::Icon(icon) } else { Contents::Unusable }
        }
        Err(e) => {
            if e.kind() != ErrorKind::NotFound {
                tracing::debug!(error = %e.kind(), "a kept application icon could not be read");
            }
            Contents::Missing
        }
    }
}

/// Delete a file; one that is already gone is not an error.
fn remove(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(error = %e.kind(), "a kept application icon could not be deleted"),
    }
}

//! The built-in clean-up ends on a day known in advance (docs/dictation.md §3.19). Until it does
//! it works as ever and the interface says when it ends; past the day it works for as long as the
//! service answers; once the service says that it has closed, the core runs as a build without it.
//!
//! [`REFINE_CLOSES_ON`] is the one place the day is written: the interface, the reminder and what a
//! new install starts with all take it from here. What the service said is kept on this device
//! ([`ClosedRecord`]) for a week, so an application that starts offline knows it, and one that
//! stopped asking asks again.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::dictation::{DictationError, Outage};
use crate::usage::beijing_day;

/// The day the built-in clean-up closes, from 0:00 Beijing time. A build that carries a clean-up
/// service of its own changes it here.
pub const REFINE_CLOSES_ON: &str = "2027-01-01";

/// The file under the data directory that says the built-in clean-up has closed.
pub const CLOSED_FILE_NAME: &str = "builtin-refine-closed.json";

/// How long the service's word that it has closed counts. Every further word renews it; without
/// one the service is asked once more afterwards.
pub const CLOSED_FOR_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// A renewed word is written this often at most: with a live preview the service repeats it every
/// few seconds.
const SAVE_EVERY_MS: u64 = 60 * 60 * 1000;

/// The time, in milliseconds since the epoch (the tests set their own).
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// Whether the closing day has begun in Beijing.
pub fn day_has_come(now_ms: u64) -> bool {
    beijing_day(now_ms).as_str() >= REFINE_CLOSES_ON
}

/// Whether a request to the built-in clean-up that failed with `error` says that it has closed: its
/// own word always; past the closing day also a refusal or a server error, which is how a service
/// that was taken down answers. No answer (offline, a timeout), too many requests and a used-up
/// quota say nothing about it.
pub fn says_closed(error: &DictationError, now_ms: u64) -> bool {
    match error {
        DictationError::RefineClosed { .. } => true,
        DictationError::RefineRefused { status, .. } => matches!(status, 401 | 403 | 404 | 410) && day_has_come(now_ms),
        DictationError::Overloaded { .. } | DictationError::Unreachable { cause: Outage::Server(_), .. } => day_has_come(now_ms),
        _ => false,
    }
}

/// What the file holds.
#[derive(Serialize, Deserialize)]
struct Saved {
    /// When the service last said so, milliseconds since the epoch.
    closed_at: u64,
}

/// The service's word that the built-in clean-up has closed, as this device keeps it: not a
/// setting, and not in the backups.
#[derive(Debug, Default)]
pub struct ClosedRecord {
    path: Option<PathBuf>,
    closed_at: Option<u64>,
    saved_at: Option<u64>,
}

impl ClosedRecord {
    /// The record under `dir`, written there from now on.
    pub fn open(dir: &Path) -> Self {
        let closed_at = Self::read(dir);
        Self { path: Some(dir.join(CLOSED_FILE_NAME)), closed_at, saved_at: closed_at }
    }

    /// When the record under `dir` says the service said so; nothing is written. A file that cannot
    /// be read says nothing.
    pub fn read(dir: &Path) -> Option<u64> {
        let bytes = std::fs::read(dir.join(CLOSED_FILE_NAME)).ok()?;
        serde_json::from_slice::<Saved>(&bytes).ok().map(|saved| saved.closed_at)
    }

    /// A record that is kept in memory alone, starting from `closed_at`.
    pub fn in_memory(closed_at: Option<u64>) -> Self {
        Self { path: None, closed_at, saved_at: None }
    }

    /// The clean-up counts as closed at `now_ms`. The distance counts both ways: a time from a clock
    /// that was wrong does not hold it closed for longer.
    pub fn is_closed(&self, now_ms: u64) -> bool {
        self.closed_at.is_some_and(|at| now_ms.abs_diff(at) < CLOSED_FOR_MS)
    }

    /// The service was closed when it was last heard of, whether or not that still counts.
    pub fn was_closed(&self) -> bool {
        self.closed_at.is_some()
    }

    /// The service said at `now_ms` that it has closed.
    pub fn close(&mut self, now_ms: u64) {
        self.closed_at = Some(now_ms);
        if self.saved_at.is_some_and(|at| now_ms.abs_diff(at) < SAVE_EVERY_MS) {
            return;
        }
        let Some(path) = &self.path else { return };
        let write = || -> std::io::Result<()> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec(&Saved { closed_at: now_ms }).map_err(std::io::Error::other)?)?;
            std::fs::rename(&tmp, path)
        };
        match write() {
            Ok(()) => self.saved_at = Some(now_ms),
            Err(e) => tracing::warn!(error = %e, "that the built-in clean-up has closed could not be saved"),
        }
    }

    /// The service said that it is open: what was known before is forgotten.
    pub fn reopen(&mut self) {
        self.closed_at = None;
        self.saved_at = None;
        if let Some(path) = &self.path
            && let Err(e) = std::fs::remove_file(path)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(error = %e, "that the built-in clean-up is open again could not be saved");
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::providers::ServiceKind;

    /// 2026-12-31 23:59:59 in Beijing.
    const EVE: u64 = 1_798_732_799_000;
    const DAY: u64 = 24 * 60 * 60 * 1000;

    #[test]
    fn the_day_begins_at_midnight_in_beijing() {
        assert_eq!(beijing_day(EVE), "2026-12-31");
        assert!(!day_has_come(EVE));
        assert!(day_has_come(EVE + 1_000));
        assert!(day_has_come(EVE + 400 * DAY));
        // The one value everything compares with and the interface writes out.
        let parts: Vec<u32> = REFINE_CLOSES_ON.split('-').map(|p| p.parse().unwrap()).collect();
        assert!(REFINE_CLOSES_ON.len() == 10 && parts.len() == 3 && (1..=12).contains(&parts[1]) && (1..=31).contains(&parts[2]));
    }

    #[test]
    fn the_documents_name_the_day() {
        let parts: Vec<usize> = REFINE_CLOSES_ON.split('-').map(|p| p.parse().unwrap()).collect();
        let (year, month, day) = (parts[0], parts[1], parts[2]);
        const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        let chinese = format!("{year} 年 {month} 月 {day} 日");
        let english = format!("{} {day}, {year}", MONTHS[month - 1]);
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let text = |file: &str| std::fs::read_to_string(root.join(file)).unwrap();
        let contract = text("docs/dictation.md");
        let section = contract.split("### 3.19 ").nth(1).and_then(|rest| rest.split("\n## ").next()).unwrap();
        assert!(section.contains(&chinese), "docs/dictation.md §3.19 does not say {chinese}");
        assert!(contract.contains(REFINE_CLOSES_ON), "docs/dictation.md does not say {REFINE_CLOSES_ON}");
        assert!(text("docs/readme/README.zh-CN.md").contains(&chinese), "docs/readme/README.zh-CN.md does not say {chinese}");
        assert!(text("README.md").contains(&english), "README.md does not say {english}");
    }

    #[test]
    fn only_the_services_own_word_closes_it_before_the_day() {
        let refused = |status| DictationError::RefineRefused { status, detail: "x".into() };
        let server = |status| DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Server(status), detail: "x".into() };
        let busy = DictationError::Overloaded { service: ServiceKind::Llm, detail: "503".into(), retry_after_ms: None };
        let told = DictationError::RefineClosed { detail: "gone".into() };
        assert!(says_closed(&told, EVE) && says_closed(&told, EVE + DAY));
        for gone in [refused(401), refused(403), refused(404), refused(410), server(500), server(502), server(504), busy] {
            assert!(!says_closed(&gone, EVE), "{gone:?} before the day is an ordinary failure");
            assert!(says_closed(&gone, EVE + DAY), "{gone:?} after the day");
        }
        // What says nothing about the service, on any day.
        for other in [
            DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Network, detail: "offline".into() },
            DictationError::Unreachable { service: ServiceKind::Llm, cause: Outage::Timeout, detail: "timed out".into() },
            DictationError::RateLimited { service: ServiceKind::Llm, detail: "429".into(), retry_after_ms: None },
            DictationError::QuotaExhausted { service: ServiceKind::Llm, detail: "used up".into(), retry_at_ms: None },
            DictationError::RefineTruncated { detail: "cut off".into() },
            DictationError::Refine("an unexpected answer".into()),
            refused(400),
            refused(413),
        ] {
            assert!(!says_closed(&other, EVE + DAY), "{other:?}");
        }
    }

    #[test]
    fn the_word_counts_for_a_week_and_is_renewed() {
        let dir = tempfile::tempdir().unwrap();
        let mut record = ClosedRecord::open(dir.path());
        assert!(!record.is_closed(EVE) && !record.was_closed());
        record.close(EVE);
        assert!(record.is_closed(EVE) && record.is_closed(EVE + CLOSED_FOR_MS - 1));
        assert!(!record.is_closed(EVE + CLOSED_FOR_MS), "a week later the service is asked again");
        assert!(record.was_closed());
        record.close(EVE + 3 * DAY);
        assert!(record.is_closed(EVE + CLOSED_FOR_MS));

        // The next start knows it; a time from a clock that ran ahead does not hold for years.
        let next = ClosedRecord::open(dir.path());
        assert!(next.is_closed(EVE + 4 * DAY));
        assert!(!next.is_closed(EVE - 30 * DAY));
        assert_eq!(ClosedRecord::read(dir.path()), Some(EVE + 3 * DAY));
    }

    #[test]
    fn a_repeated_word_is_written_once_an_hour_and_an_open_service_forgets_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut record = ClosedRecord::open(dir.path());
        record.close(EVE);
        record.close(EVE + 2_000);
        assert_eq!(ClosedRecord::read(dir.path()), Some(EVE), "a word every two seconds is not a write every two seconds");
        assert!(record.is_closed(EVE + 2_000 + CLOSED_FOR_MS - 1), "in memory it counts from the last one");
        record.close(EVE + 60 * 60 * 1000);
        assert_eq!(ClosedRecord::read(dir.path()), Some(EVE + 60 * 60 * 1000));

        record.reopen();
        assert!(!record.is_closed(EVE) && !record.was_closed());
        assert!(!dir.path().join(CLOSED_FILE_NAME).exists());
        record.reopen();
        record.close(EVE);
        assert_eq!(ClosedRecord::read(dir.path()), Some(EVE), "closed again, it is written again");
    }

    #[test]
    fn a_file_that_cannot_be_read_says_nothing_and_a_failed_write_still_counts() {
        let dir = tempfile::tempdir().unwrap();
        for broken in ["{ not json", "{}", "[]"] {
            std::fs::write(dir.path().join(CLOSED_FILE_NAME), broken).unwrap();
            assert!(!ClosedRecord::open(dir.path()).was_closed(), "{broken}");
        }
        // A directory in the way of the temporary file fails the write.
        std::fs::create_dir(dir.path().join(CLOSED_FILE_NAME).with_extension("json.tmp")).unwrap();
        let mut record = ClosedRecord::open(dir.path());
        record.close(EVE);
        assert!(record.is_closed(EVE));

        let mut held = ClosedRecord::in_memory(Some(EVE));
        assert!(held.is_closed(EVE));
        held.reopen();
        held.close(EVE + 1);
        assert!(held.is_closed(EVE + 1));
    }
}

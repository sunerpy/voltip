//! The built-in clean-up ends on a day known in advance (docs/dictation.md §3.19). Until it does
//! it works as ever and the interface says when it ends; past the day it works for as long as the
//! service answers; once the service says that it has closed, the core runs as a build without it.
//!
//! [`REFINE_CLOSES_ON`] is the one place the day is written: the interface, the reminder and what a
//! new install starts with all take it from here. What the service said is kept on this device
//! ([`ClosedRecord`]) for a week, so an application that starts offline knows it, and one that
//! stopped asking asks again.
//!
//! What it said comes before what a failure looks like ([`Word`]): a service that said within the
//! last hour that it is open has not closed because one request failed, and a closing that was only
//! concluded from a failure is asked about, and taken back when the service says otherwise.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::dictation::{DictationError, Outage};
use crate::usage::beijing_day;

/// The day the built-in clean-up closes, from 0:00 Beijing time. A build that carries a clean-up
/// service of its own changes it here.
pub const REFINE_CLOSES_ON: &str = "2027-01-15";

/// The file under the data directory that says the built-in clean-up has closed.
pub const CLOSED_FILE_NAME: &str = "builtin-refine-closed.json";

/// How long the service's word that it has closed counts. Every further word renews it; without
/// one the service is asked once more afterwards.
pub const CLOSED_FOR_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// How long the service's word that it is open stands over a failure that only looks like a closing.
/// It is asked every ten minutes, and its answers repeat it.
pub const OPEN_FOR_MS: u64 = 60 * 60 * 1000;

/// How long a closing concluded from a failure counts where nobody asks the service about it (the
/// headless server): then it is tried again.
pub const CONCLUDED_FOR_MS: u64 = 60 * 60 * 1000;

/// A renewed word is written this often at most: with a live preview the service repeats it every
/// few seconds.
const SAVE_EVERY_MS: u64 = 60 * 60 * 1000;

/// The time, in milliseconds since the epoch (the tests set their own).
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// Whether the closing day has begun in Beijing.
pub fn day_has_come(now_ms: u64) -> bool {
    beijing_day(now_ms).as_str() >= REFINE_CLOSES_ON
}

/// What was heard of the built-in clean-up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Word {
    /// The service says that it is open.
    Open,
    /// The service says that it has closed.
    Closed,
    /// A request failed past the closing day the way it does once the service is gone, and the
    /// service had not said lately that it is open.
    Failed,
}

impl Word {
    /// The service's own word: whether it has `closed`.
    pub fn said(closed: bool) -> Self {
        if closed { Self::Closed } else { Self::Open }
    }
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
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Saved {
    /// When the service last said so, milliseconds since the epoch.
    closed_at: u64,
    /// It did not say so itself: a request failed ([`Word::Failed`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    concluded: bool,
}

/// The service's word that the built-in clean-up has closed, as this device keeps it: not a
/// setting, and not in the backups.
#[derive(Debug, Default)]
pub struct ClosedRecord {
    path: Option<PathBuf>,
    closed: Option<Saved>,
    /// `closed` as the file has it.
    saved: Option<Saved>,
}

impl ClosedRecord {
    /// The record under `dir`, written there from now on.
    pub fn open(dir: &Path) -> Self {
        let closed = read(dir);
        Self { path: Some(dir.join(CLOSED_FILE_NAME)), closed, saved: closed }
    }

    /// What the record under `dir` says, kept in memory alone from here on. A file that cannot be
    /// read says nothing.
    pub fn in_memory(dir: &Path) -> Self {
        Self { path: None, closed: read(dir), saved: None }
    }

    /// The clean-up counts as closed at `now_ms`. The distance counts both ways: a time from a clock
    /// that was wrong does not hold it closed for longer.
    pub fn is_closed(&self, now_ms: u64) -> bool {
        self.within(now_ms, CLOSED_FOR_MS)
    }

    /// The same where nobody asks the service: what was only concluded counts for
    /// [`CONCLUDED_FOR_MS`].
    pub fn is_closed_unasked(&self, now_ms: u64) -> bool {
        self.within(now_ms, if self.is_concluded() { CONCLUDED_FOR_MS } else { CLOSED_FOR_MS })
    }

    fn within(&self, now_ms: u64, for_ms: u64) -> bool {
        self.closed.is_some_and(|closed| now_ms.abs_diff(closed.closed_at) < for_ms)
    }

    /// That it has closed was only concluded from a failure: the service is to be asked.
    pub fn is_concluded(&self) -> bool {
        self.closed.is_some_and(|closed| closed.concluded)
    }

    /// The service was closed when it was last heard of, whether or not that still counts.
    pub fn was_closed(&self) -> bool {
        self.closed.is_some()
    }

    /// `word` was heard of the service at `now_ms`.
    pub fn hear(&mut self, word: Word, now_ms: u64) {
        match word {
            Word::Open => self.reopen(),
            Word::Closed => self.close(Saved { closed_at: now_ms, concluded: false }),
            // A request that was still out when the service said it itself adds nothing.
            Word::Failed if self.is_closed(now_ms) && !self.is_concluded() => {}
            Word::Failed => self.close(Saved { closed_at: now_ms, concluded: true }),
        }
    }

    fn close(&mut self, closed: Saved) {
        self.closed = Some(closed);
        if self.saved.is_some_and(|saved| saved.concluded == closed.concluded && closed.closed_at.abs_diff(saved.closed_at) < SAVE_EVERY_MS) {
            return;
        }
        let Some(path) = &self.path else { return };
        let write = || -> std::io::Result<()> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec(&closed).map_err(std::io::Error::other)?)?;
            std::fs::rename(&tmp, path)
        };
        match write() {
            Ok(()) => self.saved = Some(closed),
            Err(e) => tracing::warn!(error = %e, "that the built-in clean-up has closed could not be saved"),
        }
    }

    /// What was known before is forgotten.
    fn reopen(&mut self) {
        self.closed = None;
        self.saved = None;
        if let Some(path) = &self.path
            && let Err(e) = std::fs::remove_file(path)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(error = %e, "that the built-in clean-up is open again could not be saved");
        }
    }
}

/// What the file under `dir` holds; nothing is written.
fn read(dir: &Path) -> Option<Saved> {
    serde_json::from_slice(&std::fs::read(dir.join(CLOSED_FILE_NAME)).ok()?).ok()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::providers::ServiceKind;

    /// 2027-01-14 23:59:59 in Beijing.
    const EVE: u64 = 1_799_942_399_000;
    const DAY: u64 = 24 * 60 * 60 * 1000;

    /// What the file under `dir` holds: the time, and whether it was only concluded.
    fn file(dir: &Path) -> Option<(u64, bool)> {
        read(dir).map(|saved| (saved.closed_at, saved.concluded))
    }

    #[test]
    fn the_day_begins_at_midnight_in_beijing() {
        assert_eq!(beijing_day(EVE), "2027-01-14");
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
        record.hear(Word::Closed, EVE);
        assert!(record.is_closed(EVE) && record.is_closed(EVE + CLOSED_FOR_MS - 1));
        assert!(!record.is_closed(EVE + CLOSED_FOR_MS), "a week later the service is asked again");
        assert!(record.was_closed());
        record.hear(Word::Closed, EVE + 3 * DAY);
        assert!(record.is_closed(EVE + CLOSED_FOR_MS));

        // The next start knows it; a time from a clock that ran ahead does not hold for years.
        let next = ClosedRecord::open(dir.path());
        assert!(next.is_closed(EVE + 4 * DAY));
        assert!(!next.is_closed(EVE - 30 * DAY));
        assert_eq!(file(dir.path()), Some((EVE + 3 * DAY, false)));
    }

    /// A failure is not the service's word: it is kept as what it is, for the service to be asked,
    /// and what the service says itself takes its place at once, also in the file.
    #[test]
    fn a_closing_concluded_from_a_failure_is_told_apart_and_gives_way_to_the_services_word() {
        let dir = tempfile::tempdir().unwrap();
        let mut record = ClosedRecord::open(dir.path());
        record.hear(Word::Failed, EVE);
        assert!(record.is_closed(EVE + CLOSED_FOR_MS - 1) && record.is_concluded());
        assert!(record.is_closed_unasked(EVE + CONCLUDED_FOR_MS - 1) && !record.is_closed_unasked(EVE + CONCLUDED_FOR_MS));
        assert!(ClosedRecord::open(dir.path()).is_concluded(), "the next start asks too");

        record.hear(Word::Closed, EVE + 1_000);
        assert!(!record.is_concluded() && record.is_closed_unasked(EVE + CLOSED_FOR_MS));
        assert_eq!(file(dir.path()), Some((EVE + 1_000, false)), "no hour to wait for");
        record.hear(Word::Failed, EVE + 2_000);
        assert!(!record.is_concluded(), "a request that was still out");
        record.hear(Word::Failed, EVE + 1_000 + CLOSED_FOR_MS);
        assert!(record.is_concluded(), "the word had lapsed");

        record.hear(Word::Open, EVE + 1_000 + CLOSED_FOR_MS);
        assert!(!record.was_closed() && !record.is_concluded());
        assert_eq!((Word::said(true), Word::said(false)), (Word::Closed, Word::Open));
    }

    #[test]
    fn a_repeated_word_is_written_once_an_hour_and_an_open_service_forgets_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut record = ClosedRecord::open(dir.path());
        record.hear(Word::Closed, EVE);
        record.hear(Word::Closed, EVE + 2_000);
        assert_eq!(file(dir.path()), Some((EVE, false)), "a word every two seconds is not a write every two seconds");
        assert!(record.is_closed(EVE + 2_000 + CLOSED_FOR_MS - 1), "in memory it counts from the last one");
        record.hear(Word::Closed, EVE + 60 * 60 * 1000);
        assert_eq!(file(dir.path()), Some((EVE + 60 * 60 * 1000, false)));

        record.hear(Word::Open, EVE);
        assert!(!record.is_closed(EVE) && !record.was_closed());
        assert!(!dir.path().join(CLOSED_FILE_NAME).exists());
        record.hear(Word::Open, EVE);
        record.hear(Word::Closed, EVE);
        assert_eq!(file(dir.path()), Some((EVE, false)), "closed again, it is written again");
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
        record.hear(Word::Closed, EVE);
        assert!(record.is_closed(EVE));

        // In memory alone, from what the file says, which stays as it is.
        std::fs::write(dir.path().join(CLOSED_FILE_NAME), format!(r#"{{"closed_at":{EVE}}}"#)).unwrap();
        let mut held = ClosedRecord::in_memory(dir.path());
        assert!(held.is_closed(EVE));
        held.hear(Word::Open, EVE);
        assert!(!held.is_closed(EVE));
        held.hear(Word::Closed, EVE + 1);
        assert!(held.is_closed(EVE + 1));
        assert_eq!(file(dir.path()), Some((EVE, false)));
    }
}

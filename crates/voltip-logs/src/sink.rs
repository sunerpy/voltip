//! From a `tracing` event to a line in a file: formatted where it is logged, scrubbed and written by
//! the log's own thread.

use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, FixedOffset, Local, SecondsFormat};
use parking_lot::{Condvar, Mutex};
use tracing::level_filters::LevelFilter;
use tracing_subscriber::Layer;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::time::FormatTime;
use tracing_subscriber::registry::LookupSpan;

use crate::files::{Files, end_of};
use crate::scrub::Scrubber;

/// How much of the log a report of a problem carries.
pub const RECENT_BYTES: u64 = 512 * 1024;
/// Lines that wait for the writer, or for the folder; further ones are counted and left out.
const WAITING_BYTES: usize = 512 * 1024;
/// A longer line is cut.
const LINE_BYTES: usize = 4096;
/// How long a line that came again waits for another one before their number is written.
const REPEAT_WAIT: Duration = Duration::from_secs(5);
/// How long [`Logs::recent`] waits for the last lines.
const RECENT_WAIT: Duration = Duration::from_secs(2);

/// The end of the log, as a report carries it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Excerpt {
    /// What wrote the log, then its last lines.
    pub text: String,
    /// The time of the earliest of the lines, in milliseconds since 1970.
    pub from_ms: i64,
    /// And of the latest.
    pub to_ms: i64,
}

/// The log; clones share it.
#[derive(Clone, Default)]
pub struct Logs(Arc<Shared>);

#[derive(Default)]
struct Shared {
    queue: Mutex<Queue>,
    /// A line came, or somebody waits for the lines to be written.
    came: Condvar,
    /// The writer wrote what somebody waited for.
    done: Condvar,
    open: OnceLock<Folder>,
}

struct Folder {
    dir: PathBuf,
    about: String,
}

#[derive(Default)]
struct Queue {
    lines: VecDeque<String>,
    bytes: usize,
    left_out: u64,
    /// How often somebody asked for everything to be written, and up to which of them it is.
    asked: u64,
    answered: u64,
}

impl std::fmt::Debug for Logs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Logs").field("dir", &self.dir()).finish_non_exhaustive()
    }
}

impl Logs {
    /// The `tracing` layer: every event of Voltip's own crates down to `debug`, warnings and errors
    /// of the others (what those say at `info` is about their insides). The certificate check is
    /// left out: its error names the host, and Voltip's own line about the request says that the
    /// certificate was the cause.
    pub fn layer<S>(&self) -> impl Layer<S> + use<S>
    where
        S: tracing::Subscriber + for<'a> LookupSpan<'a>,
    {
        let levels =
            Targets::new().with_default(LevelFilter::WARN).with_target("voltip", LevelFilter::DEBUG).with_target("rustls_platform_verifier", LevelFilter::OFF);
        tracing_subscriber::fmt::layer().with_ansi(false).with_timer(LocalTime).with_writer(self.clone()).with_filter(levels)
    }

    /// Write the lines, those that waited first, into `dir` from now on; `about` says which version
    /// on which system they come from. Once: a later call changes nothing.
    pub fn open(&self, dir: &Path, about: &str, scrubber: Scrubber) -> io::Result<()> {
        std::fs::create_dir_all(dir)?;
        if self.0.open.set(Folder { dir: dir.to_owned(), about: about.to_owned() }).is_err() {
            return Ok(());
        }
        let shared = Arc::clone(&self.0);
        let files = Files::new(dir.to_owned(), about.to_owned());
        std::thread::Builder::new().name("voltip-log".into()).spawn(move || shared.write(files, &scrubber))?;
        Ok(())
    }

    /// The folder the files are in, once [`Logs::open`] named it.
    pub fn dir(&self) -> Option<&Path> {
        self.0.open.get().map(|folder| folder.dir.as_path())
    }

    /// Wait until what was logged so far is in the file, at most `within`; whether it is.
    pub fn flush(&self, within: Duration) -> bool {
        if self.0.open.get().is_none() {
            return false;
        }
        let deadline = Instant::now() + within;
        let mut queue = self.0.queue.lock();
        queue.asked += 1;
        let mine = queue.asked;
        self.0.came.notify_one();
        while queue.answered < mine {
            if self.0.done.wait_until(&mut queue, deadline).timed_out() {
                return queue.answered >= mine;
            }
        }
        true
    }

    /// The log's last [`RECENT_BYTES`] with what wrote them; nothing while there is no line.
    pub fn recent(&self) -> Option<Excerpt> {
        self.flush(RECENT_WAIT);
        let folder = self.0.open.get()?;
        let end = end_of(&folder.dir, RECENT_BYTES.saturating_sub(folder.about.len() as u64 + 1));
        // Not simply the first line's and the last one's: threads that write at once, and a clock set
        // back, leave lines out of order.
        let times = || end.lines().filter_map(written_at).map(|at| at.timestamp_millis());
        let (from_ms, to_ms) = (times().min()?, times().max()?);
        Some(Excerpt { text: format!("{}\n{end}", folder.about), from_ms, to_ms })
    }
}

/// When a line was written: its first word.
fn written_at(line: &str) -> Option<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(line.split(' ').next()?).ok()
}

impl Shared {
    fn push(&self, line: String) {
        let mut queue = self.queue.lock();
        if queue.bytes + line.len() > WAITING_BYTES {
            queue.left_out += 1;
        } else {
            queue.bytes += line.len();
            queue.lines.push_back(line);
        }
        drop(queue);
        self.came.notify_one();
    }

    /// The writer's thread. A line that cannot be written is lost: there is nowhere to say so.
    fn write(&self, mut files: Files, scrubber: &Scrubber) {
        let mut last = Last::default();
        loop {
            let (lines, left_out, asked, answered) = {
                let mut queue = self.queue.lock();
                while queue.lines.is_empty() && queue.left_out == 0 && queue.asked == queue.answered {
                    if last.again == 0 {
                        self.came.wait(&mut queue);
                    } else if self.came.wait_for(&mut queue, REPEAT_WAIT).timed_out() {
                        break;
                    }
                }
                queue.bytes = 0;
                (std::mem::take(&mut queue.lines), std::mem::take(&mut queue.left_out), queue.asked, queue.answered)
            };
            let pause = lines.is_empty();
            for line in lines {
                last.take(&scrubber.line(&line), &mut files);
            }
            // The number of repeats is a line too: due after a while without another one, and when
            // somebody waits for the log to be complete.
            if pause || left_out > 0 || asked > answered {
                last.end(&mut files);
            }
            if left_out > 0 {
                put(&mut files, &format!("{} {left_out} lines left out: they came faster than they could be written", now()));
            }
            if asked > answered {
                self.queue.lock().answered = asked;
                self.done.notify_all();
            }
        }
    }
}

/// The line written last, and how often it came again since: a call that fails many times a second
/// must not push everything else out of the log.
#[derive(Default)]
struct Last {
    /// The line without its time.
    words: String,
    again: u64,
    at: String,
}

impl Last {
    fn take(&mut self, line: &str, files: &mut Files) {
        let (at, words) = line.split_once(' ').unwrap_or(("", line));
        if words == self.words {
            self.again += 1;
            at.clone_into(&mut self.at);
            return;
        }
        self.end(files);
        words.clone_into(&mut self.words);
        put(files, line);
    }

    fn end(&mut self, files: &mut Files) {
        if self.again > 0 {
            put(files, &format!("{} the line above came {} more times", self.at, self.again));
        }
        *self = Self::default();
    }
}

fn put(files: &mut Files, line: &str) {
    let _ = files.write(Local::now().date_naive(), line);
}

fn now() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Millis, false)
}

struct LocalTime;

impl FormatTime for LocalTime {
    fn format_time(&self, w: &mut Writer<'_>) -> std::fmt::Result {
        w.write_str(&now())
    }
}

/// One event's line on its way to the queue: `tracing_subscriber`'s formatter writes each in one call.
pub struct Line<'a>(&'a Shared);

impl<'a> MakeWriter<'a> for Logs {
    type Writer = Line<'a>;

    fn make_writer(&'a self) -> Line<'a> {
        Line(&self.0)
    }
}

impl io::Write for Line<'_> {
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        self.0.push(one_line(&String::from_utf8_lossy(line)));
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// `text` as one entry: no line end, further lines set in so that only an entry begins at the
/// margin, and a length a reader can take.
fn one_line(text: &str) -> String {
    let text = text.trim_end();
    let cut = (0..=LINE_BYTES.min(text.len())).rev().find(|at| text.is_char_boundary(*at)).unwrap_or(0);
    let mut line = text[..cut].replace('\n', "\n    ");
    if cut < text.len() {
        line.push('…');
    }
    line
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use tracing_subscriber::layer::SubscriberExt as _;

    const WAIT: Duration = Duration::from_secs(30);

    fn lines(logs: &Logs) -> Vec<String> {
        assert!(logs.flush(WAIT));
        end_of(logs.dir().unwrap(), u64::MAX).lines().map(str::to_owned).collect()
    }

    fn with<T>(logs: &Logs, run: impl FnOnce() -> T) -> T {
        tracing::subscriber::with_default(tracing_subscriber::registry().with(logs.layer()), run)
    }

    #[test]
    fn lines_wait_for_the_folder_and_carry_time_level_place_and_fields() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        with(&logs, || tracing::info!(target: "voltip_core::take", ms = 12, "before the folder"));
        assert_eq!(logs.recent(), None, "nothing is written before there is a folder");
        assert!(!logs.flush(Duration::ZERO));
        logs.open(&dir.path().join("logs"), "Voltip 1.0 · test", Scrubber::default()).unwrap();
        with(&logs, || {
            tracing::debug!(target: "voltip_hooks", "after");
            tracing::trace!(target: "voltip_hooks", "too fine");
            tracing::info!(target: "hyper", "another crate's own affairs");
            tracing::warn!(target: "hyper", "another crate's warning");
        });
        let lines = lines(&logs);
        assert_eq!(lines[0], "Voltip 1.0 · test");
        assert!(written_at(&lines[1]).is_some(), "{lines:?}");
        assert!(lines[1].ends_with(" INFO voltip_core::take: before the folder ms=12"), "{lines:?}");
        assert!(lines[2].contains("DEBUG voltip_hooks: after") && lines[3].contains("WARN hyper: another crate's warning"), "{lines:?}");
        assert_eq!(lines.len(), 4, "{lines:?}");
    }

    #[test]
    fn no_address_or_key_reaches_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        with(&logs, || tracing::warn!(target: "voltip_cloud", error = "https://asr.example.com/v1 said no to gsk_9fA2kLmN0pQrStUvWxYz", "request failed"));
        let text = lines(&logs).join("\n");
        assert!(text.contains("request failed") && !text.contains("example.com") && !text.contains("9fA2"), "{text}");
    }

    /// The check logs the names of the certificate, and a short one of a home network reads as no
    /// address; Voltip's own line has the cause.
    #[test]
    fn the_certificate_check_does_not_name_the_host() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        with(&logs, || {
            tracing::error!(target: "rustls_platform_verifier::verification", r#"failed to verify TLS certificate: not valid for name "nas""#);
            tracing::warn!(target: "voltip_cloud", cause = "certificate", "request failed");
        });
        let text = lines(&logs).join("\n");
        assert!(text.contains("cause=\"certificate\"") && !text.contains("nas"), "{text}");
    }

    #[test]
    fn a_line_that_keeps_coming_is_written_once_with_a_count() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        with(&logs, || {
            for _ in 0..500 {
                tracing::warn!(target: "voltip", "still failing");
            }
            tracing::info!(target: "voltip", "something else");
        });
        let lines = lines(&logs);
        assert_eq!(lines.len(), 4, "{lines:?}");
        assert!(lines[2].ends_with("the line above came 499 more times"), "{lines:?}");
        assert!(lines[3].ends_with("something else"), "{lines:?}");
    }

    /// Feedback about a call that keeps failing, or an exit in the middle of it, is complete.
    #[test]
    fn a_count_that_still_runs_is_written_for_who_waits() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        let fail = |times: usize| {
            for _ in 0..times {
                with(&logs, || tracing::warn!(target: "voltip", "still failing"));
            }
        };
        fail(3);
        let first = lines(&logs);
        assert_eq!(first.len(), 3, "{first:?}");
        assert!(first[2].ends_with("the line above came 2 more times"), "{first:?}");
        fail(1);
        assert!(lines(&logs)[3].ends_with("still failing"), "the next one is a line again");
        assert_eq!(lines(&logs).len(), 4, "waiting alone writes nothing");
    }

    #[test]
    fn what_does_not_fit_while_it_waits_is_counted() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::default();
        let long = "长".repeat(LINE_BYTES);
        with(&logs, || {
            for n in 0..200 {
                tracing::info!(target: "voltip", n, "{long}");
            }
        });
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        let lines = lines(&logs);
        assert!(lines[1].ends_with('…') && lines[1].len() <= LINE_BYTES + "…".len(), "{}", lines[1].len());
        assert!(lines.last().unwrap().contains("lines left out"), "{:?}", lines.last());
    }

    #[test]
    fn the_recent_part_says_what_wrote_it_and_when() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("voltip-2026-12-01.log"), "Voltip 0.9\n2026-12-01T08:00:00.000+08:00  INFO voltip: early\n    more of it\n").unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip 1.0", Scrubber::default()).unwrap();
        let before = Local::now().timestamp_millis();
        with(&logs, || tracing::info!(target: "voltip", "two\nlines"));
        let recent = logs.recent().unwrap();
        assert!(recent.text.starts_with("Voltip 1.0\n"), "{recent:?}");
        assert!(recent.text.ends_with("INFO voltip: two\n    lines\n"), "{recent:?}");
        assert!(recent.to_ms >= before, "{recent:?}");
        assert!(recent.from_ms <= recent.to_ms);
        assert!(recent.text.len() as u64 <= RECENT_BYTES);
    }

    /// A line gets its time in the thread it comes from and its place in the file afterwards: two threads
    /// that write at once can come in the other order (the phone's log of two lines ended before it
    /// began, Windows, 2026-12-25).
    #[test]
    fn regression_the_recent_part_does_not_end_before_it_begins() {
        let dir = tempfile::tempdir().unwrap();
        let line = |ms: &str| format!("2026-12-01T08:00:00.{ms}+08:00  INFO voltip: line\n");
        std::fs::write(dir.path().join("voltip-2026-12-01.log"), format!("Voltip 0.9\n{}{}{}", line("007"), line("009"), line("004"))).unwrap();
        let logs = Logs::default();
        logs.open(dir.path(), "Voltip 1.0", Scrubber::default()).unwrap();
        let recent = logs.recent().unwrap();
        assert_eq!((recent.from_ms % 1000, recent.to_ms % 1000), (4, 9), "{recent:?}");
    }

    #[test]
    fn a_second_folder_changes_nothing() {
        let (first, second) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let logs = Logs::default();
        logs.open(first.path(), "Voltip", Scrubber::default()).unwrap();
        logs.open(second.path(), "Voltip", Scrubber::default()).unwrap();
        assert_eq!(logs.dir(), Some(first.path()));
    }
}

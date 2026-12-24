//! The log the apps keep on the user's device (docs/feedback.md 「运行日志」). A release build has no
//! terminal to write to, so what it did would be lost; a report of a problem carries the end of this
//! log unless the user leaves it out.
//!
//! - [`install`] makes it the process's `tracing` subscriber, beside the standard error output (on
//!   Android beside logcat). Lines wait in memory until [`Logs::open`] names the folder: only the
//!   one running instance writes, never a second launch that hands its arguments over.
//! - A line is formatted where it is logged and written by a thread of its own: the keyboard hook and
//!   the audio callbacks never wait for the disk.
//! - Every line passes the [`Scrubber`]: addresses, the user's folder and keys never reach the file.
//!   The call sites leave out what was said and written; no filter could recognise that.
//! - One file a day, in parts of [`PART_BYTES`], [`KEEP_DAYS`] days and [`KEEP_BYTES`] at the most.

mod files;
#[cfg(target_os = "android")]
mod logcat;
mod scrub;
mod sink;
mod system;

use std::sync::OnceLock;
use std::time::Duration;

use tracing_subscriber::layer::SubscriberExt as _;
use tracing_subscriber::util::SubscriberInitExt as _;

pub use files::{KEEP_BYTES, KEEP_DAYS, PART_BYTES};
pub use scrub::{ADDRESS, HOME, KEY, NAME, Scrubber, USER};
pub use sink::{Excerpt, Logs, RECENT_BYTES};
pub use system::about;
#[cfg(not(target_os = "android"))]
pub use system::computer_names;

/// How long a process that ends waits for its last lines to be written.
pub const FLUSH_TIMEOUT: Duration = Duration::from_millis(500);

static LOGS: OnceLock<Logs> = OnceLock::new();

/// The process's log, once [`install`] ran.
pub fn logs() -> Option<&'static Logs> {
    LOGS.get()
}

/// Write what was logged so far, before the process ends in a way that skips the threads' ends.
pub fn flush() {
    if let Some(logs) = logs() {
        logs.flush(FLUSH_TIMEOUT);
    }
}

/// Make the log the process's subscriber, beside standard error at `RUST_LOG`'s levels (else
/// `stderr_levels`), and log every panic. Once per process; a later call, or one after another
/// subscriber was set, hands back the log without lines.
pub fn install(stderr_levels: &str) -> &'static Logs {
    let logs = LOGS.get_or_init(Logs::default);
    #[cfg(not(target_os = "android"))]
    let beside = {
        use std::io::IsTerminal as _;
        use tracing_subscriber::Layer as _;
        let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(stderr_levels));
        // Colour only on a terminal, and never with NO_COLOR: piped stderr is a log file or a
        // script's capture.
        let ansi = std::io::stderr().is_terminal() && std::env::var_os("NO_COLOR").is_none_or(|v| v.is_empty());
        tracing_subscriber::fmt::layer().with_writer(std::io::stderr).with_ansi(ansi).with_filter(filter)
    };
    #[cfg(target_os = "android")]
    let beside = logcat::layer(stderr_levels);
    if tracing_subscriber::registry().with(beside).with(logs.layer()).try_init().is_ok() {
        log_panics();
    }
    logs
}

/// The longest message of a page that goes into the log, in characters.
pub const PAGE_ERROR_MAX: usize = 2_000;

/// What a page said went wrong in it, on one line of at most [`PAGE_ERROR_MAX`] characters. The
/// engines quote the text they could not read between double quotes (`"…" is not valid JSON`), and
/// that may be what the user said: it goes.
pub fn page_error_line(message: &str) -> String {
    let mut line = String::new();
    let mut quoted = false;
    for c in message.chars() {
        if c == '"' {
            quoted = !quoted;
            line.push_str(if quoted { "\"…" } else { "\"" });
        } else if !quoted {
            line.push(if c.is_control() { ' ' } else { c });
        }
    }
    line.chars().take(PAGE_ERROR_MAX).collect()
}

/// A panic goes into the log, and onto the disk, before the hook that was there runs: it may end
/// the process.
fn log_panics() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let at = info.location().map(ToString::to_string).unwrap_or_default();
        let what = info.payload_as_str().unwrap_or("no message");
        tracing::error!(thread = thread.name().unwrap_or("unnamed"), at, what, "voltip panicked");
        flush();
        previous(info);
    }));
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_over_a_string_does_not_quote_it() {
        // The standard library's own words, which the log takes as they are.
        let said = "今天的会议改到三点";
        for (from, to) in [(1, 4), (0, 100), (6, 3)] {
            let cut = std::panic::catch_unwind(|| said[from..to].len()).unwrap_err();
            let message = cut.downcast_ref::<String>().cloned().unwrap();
            assert!(!message.contains(&said[..6]), "{message}");
        }
    }

    #[test]
    fn a_page_error_is_one_line_without_what_it_quotes() {
        assert_eq!(page_error_line("TypeError: x\n    at Pill\r\n"), "TypeError: x     at Pill  ");
        assert_eq!(page_error_line("SyntaxError: \"今天的会议\" is not valid JSON | at f"), "SyntaxError: \"…\" is not valid JSON | at f");
        assert_eq!(page_error_line("SyntaxError: Unexpected \"今天"), "SyntaxError: Unexpected \"…");
        assert_eq!(page_error_line(&"字".repeat(PAGE_ERROR_MAX + 1)).chars().count(), PAGE_ERROR_MAX);
    }

    /// The one test that sets the process's subscriber.
    #[test]
    fn the_process_logs_its_panics_and_writes_them_before_it_ends() {
        let dir = tempfile::tempdir().unwrap();
        let logs = install("off");
        assert_eq!(logs.dir(), None);
        logs.open(dir.path(), "Voltip", Scrubber::default()).unwrap();
        std::thread::Builder::new().name("doomed".into()).spawn(|| panic!("the end")).unwrap().join().unwrap_err();
        flush();
        let text = logs.recent().unwrap().text;
        assert!(text.contains("voltip panicked thread=\"doomed\"") && text.contains("the end"), "{text}");
        // Once per process.
        assert_eq!(install("off").dir(), Some(dir.path()));
    }
}

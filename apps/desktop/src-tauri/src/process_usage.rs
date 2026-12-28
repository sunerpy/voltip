//! The desktop process's own resource counters in the log shown with feedback (docs/feedback.md).

use std::sync::OnceLock;
use std::time::Instant;

use crate::feedback;

static START: OnceLock<Instant> = OnceLock::new();

pub(super) fn mark_start() {
    START.get_or_init(Instant::now);
}

/// Once when the report opens, before `show_log` drains the log queue and freezes the excerpt.
/// No sampling loop. Renderer processes have their own counters and are not included.
pub(super) fn preview(staged: &feedback::Attachments, logs: Option<&voltip_logs::Logs>) -> Option<feedback::FeedbackLog> {
    if logs.and_then(voltip_logs::Logs::dir).is_some()
        && let Some(start) = START.get()
        && let Some(Usage { cpu_ms, peak_rss_kib }) = usage()
    {
        tracing::info!(elapsed_ms = start.elapsed().as_millis() as u64, cpu_ms, peak_rss_kib, "desktop process usage");
    }
    staged.show_log(logs)
}

struct Usage {
    /// User and kernel time added across all threads since launch. May exceed elapsed time.
    cpu_ms: u64,
    peak_rss_kib: u64,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[allow(unsafe_code)]
fn usage() -> Option<Usage> {
    let mut out = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: the output buffer is a writable rusage, read only after getrusage succeeded.
    let used = unsafe {
        if libc::getrusage(libc::RUSAGE_SELF, out.as_mut_ptr()) != 0 {
            return None;
        }
        out.assume_init()
    };
    let micros = |time: libc::timeval| time.tv_sec as u64 * 1_000_000 + time.tv_usec as u64;
    let cpu_ms = (micros(used.ru_utime) + micros(used.ru_stime)) / 1_000;
    // macOS reports bytes, Linux KiB.
    let peak_rss_kib = u64::try_from(used.ru_maxrss).ok()? / if cfg!(target_os = "macos") { 1024 } else { 1 };
    Some(Usage { cpu_ms, peak_rss_kib })
}

#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
fn usage() -> Option<Usage> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let mut memory = PROCESS_MEMORY_COUNTERS { cb: size, ..Default::default() };
    // SAFETY: the current process pseudo-handle needs no close. All outputs live for the calls,
    // and the buffer length is the size of the structure passed to K32GetProcessMemoryInfo.
    unsafe {
        let process = GetCurrentProcess();
        if GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) == 0 || K32GetProcessMemoryInfo(process, &mut memory, size) == 0 {
            return None;
        }
    }
    // FILETIME counts 100 ns ticks.
    let ticks = |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    Some(Usage { cpu_ms: (ticks(kernel) + ticks(user)) / 10_000, peak_rss_kib: memory.PeakWorkingSetSize as u64 / 1024 })
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
fn usage() -> Option<Usage> {
    None
}

#[cfg(all(test, any(target_os = "windows", target_os = "linux", target_os = "macos")))]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use tracing_subscriber::layer::SubscriberExt as _;

    /// The desktop log used to say when a take ran but nothing about the application process's
    /// own cost. The user must see the snapshot that will be sent, before sending it.
    #[test]
    fn the_preview_includes_this_process_and_stays_as_shown() {
        mark_start();
        let dir = tempfile::tempdir().unwrap();
        let logs = voltip_logs::Logs::default();
        logs.open(dir.path(), "Voltip", voltip_logs::Scrubber::default()).unwrap();
        let staged = feedback::Attachments::default();
        tracing::subscriber::with_default(tracing_subscriber::registry().with(logs.layer()), || {
            tracing::info!("before the preview");
            let shown = preview(&staged, Some(&logs)).unwrap();
            let line = shown.text.lines().last().unwrap();
            let Some((_, fields)) = line.split_once("desktop process usage ") else { panic!("no usage snapshot in {line}") };
            let mut words = fields.split_whitespace();
            for name in ["elapsed_ms=", "cpu_ms=", "peak_rss_kib="] {
                let number = words.next().unwrap().strip_prefix(name).unwrap().parse::<u64>().unwrap();
                if name == "peak_rss_kib=" {
                    assert!(number > 0);
                }
            }
            assert_eq!(words.next(), None, "only the three counters");
            assert!(shown.size as u64 <= voltip_logs::RECENT_BYTES);
            assert_eq!(shown.size, shown.text.len());
            tracing::info!("after the preview");
            assert!(logs.recent().unwrap().text.ends_with("after the preview\n"));
            assert_eq!(staged.log().as_deref(), Some(shown.text.as_str()));
            assert_eq!(preview(&staged, None), None);
            assert!(staged.log().is_none());
        });
    }
}

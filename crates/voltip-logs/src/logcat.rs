//! Android's own log: what `adb logcat` shows while the phone is connected.
#![allow(unsafe_code)]

use std::ffi::CString;
use std::io;

use tracing::Level;
use tracing_subscriber::Layer;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::registry::LookupSpan;

/// Lines for logcat at `levels`; Android writes the time in front of them itself.
pub(crate) fn layer<S>(levels: &str) -> impl Layer<S>
where
    S: tracing::Subscriber + for<'a> LookupSpan<'a>,
{
    tracing_subscriber::fmt::layer()
        .with_writer(Logcat)
        .with_ansi(false)
        .without_time()
        .with_level(false)
        .with_filter(tracing_subscriber::EnvFilter::new(levels))
}

struct Logcat;

struct Line(android_log_sys::LogPriority);

impl<'a> MakeWriter<'a> for Logcat {
    type Writer = Line;

    fn make_writer(&'a self) -> Line {
        Line(android_log_sys::LogPriority::INFO)
    }

    fn make_writer_for(&'a self, meta: &tracing::Metadata<'_>) -> Line {
        Line(match *meta.level() {
            Level::ERROR => android_log_sys::LogPriority::ERROR,
            Level::WARN => android_log_sys::LogPriority::WARN,
            Level::INFO => android_log_sys::LogPriority::INFO,
            Level::DEBUG => android_log_sys::LogPriority::DEBUG,
            Level::TRACE => android_log_sys::LogPriority::VERBOSE,
        })
    }
}

impl io::Write for Line {
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        let text: Vec<u8> = line.iter().copied().filter(|b| *b != 0).collect();
        if let Ok(text) = CString::new(text) {
            // SAFETY: both pointers come from C strings that live through the call.
            unsafe {
                android_log_sys::__android_log_write(self.0 as android_log_sys::c_int, c"voltip".as_ptr(), text.as_ptr());
            }
        }
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

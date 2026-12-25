#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The log says which way the text went and why it did not arrive, never the text: not when the
//! clipboard refuses it, and not when a tool that types it repeats it in its complaint. Every line
//! of the process is captured with this crate at its most detailed level. Its own test binary: the
//! subscriber is the process's.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use voltip_inject::{
    Chord, ClipboardOnlyInjector, ClipboardPasteInjector, ClipboardPort, ClipboardSelection, CopyOptions, Delivered, DeliveryError, InjectError, Injector,
    KeystrokePort, PasteOptions, SelectionSource, copy_chord, paste_chord,
};

/// In every text of the user's below.
const MARK: &str = "Zq7标记";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call.
    fn take(&self) -> String {
        String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap()
    }
}

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// A clipboard with the user's own text on it; `refuses` makes every write fail.
#[derive(Default)]
struct Clipboard {
    text: Mutex<Option<String>>,
    refuses: bool,
}

impl ClipboardPort for Clipboard {
    fn read_text(&self) -> Result<Option<String>, InjectError> {
        Ok(self.text.lock().unwrap().clone())
    }

    fn write_text(&self, text: &str) -> Result<(), InjectError> {
        if self.refuses {
            return Err(InjectError::Clipboard("the clipboard is busy".into()));
        }
        *self.text.lock().unwrap() = Some(text.to_owned());
        Ok(())
    }
}

/// A keyboard that takes every chord.
struct Keys;

impl KeystrokePort for Keys {
    fn deliver(&self, _: Chord, _: &str) -> Result<Delivered, DeliveryError> {
        Ok(Delivered { tool: "keys".into(), delivery: voltip_inject::toolchain::Delivery::Chord })
    }

    fn press_chord(&self, chord: Chord, _: &[voltip_inject::Modifier]) -> Result<Delivered, DeliveryError> {
        self.deliver(chord, "")
    }
}

fn paste_with(clipboard: Clipboard, keys: Arc<dyn KeystrokePort>) -> ClipboardPasteInjector {
    let options = PasteOptions { paste_delay: Duration::ZERO, paste_delay_after: Duration::ZERO, ..PasteOptions::default() };
    ClipboardPasteInjector::with_ports(Arc::new(clipboard), keys, paste_chord(), options)
}

fn users_clipboard() -> Clipboard {
    Clipboard { text: Mutex::new(Some(format!("复制的{MARK}"))), refuses: false }
}

/// `log` holds none of the user's text and one warning, with every one of `facts`.
#[track_caller]
fn one_warning(log: &str, facts: &[&str]) {
    assert!(!log.contains(MARK), "the text is in the log:\n{log}");
    let warnings: Vec<&str> = log.lines().filter(|line| line.contains(" WARN ")).collect();
    assert_eq!(warnings.len(), 1, "one line per failure:\n{log}");
    for fact in facts {
        assert!(warnings[0].contains(fact), "no {fact:?} in {}", warnings[0]);
    }
}

/// KDE's Wayland session with `kwtype` alone on its `PATH`: a tool that gets the text as its
/// argument and, here, repeats it when it fails.
#[cfg(target_os = "linux")]
fn typing_tool(dir: &std::path::Path) -> Arc<dyn KeystrokePort> {
    use std::os::unix::fs::PermissionsExt as _;
    use voltip_inject::linux::{EnigoPort, SystemProbe, SystemRunner, ToolchainKeys};
    use voltip_inject::{Desktop, EnigoBackend, EnigoError, Modifier, Session, SessionKind};

    struct NoEnigo;
    impl EnigoPort for NoEnigo {
        fn available(&self, _: EnigoBackend) -> bool {
            false
        }

        fn press(&self, _: EnigoBackend, _: Chord) -> Result<(), EnigoError> {
            Err(EnigoError::Connect("none".into()))
        }

        fn copy(&self, _: EnigoBackend, _: Chord, _: &[Modifier]) -> Result<(), EnigoError> {
            Err(EnigoError::Connect("none".into()))
        }
    }

    let tool = dir.join("kwtype");
    std::fs::write(&tool, "#!/bin/sh\necho \"cannot type $2\" >&2\nexit 3\n").unwrap();
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    let enigo = Arc::new(NoEnigo);
    let probe = Arc::new(SystemProbe::new(Some(dir.display().to_string()), enigo.clone()));
    Arc::new(ToolchainKeys::new(Session { kind: SessionKind::Wayland, desktop: Desktop::Kde }, probe, Arc::new(SystemRunner), enigo))
}

#[test]
fn the_logs_say_how_the_text_went_and_never_the_text() {
    let log = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_inject=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(log.clone()).with_ansi(false).try_init().unwrap();
    let text = format!("听写的{MARK}");

    let pasted = paste_with(users_clipboard(), Arc::new(Keys));
    pasted.inject(&text).unwrap();
    let said = log.take();
    assert!(said.contains("pasted") && said.contains("clipboard put back") && !said.contains(MARK), "{said}");

    let refusing = || Clipboard { refuses: true, ..users_clipboard() };
    assert!(paste_with(refusing(), Arc::new(Keys)).inject(&text).is_err());
    one_warning(&log.take(), &["the text could not be written to the clipboard", "method=\"clipboard+paste\"", "the clipboard is busy", "chars="]);
    assert!(ClipboardOnlyInjector::with_clipboard(Arc::new(refusing())).inject(&text).is_err());
    one_warning(&log.take(), &["the text could not be written to the clipboard", "method=\"clipboard-only\"", "the clipboard is busy", "chars="]);
    let selection = ClipboardSelection::with_ports(Arc::new(refusing()), Arc::new(Keys), copy_chord(), CopyOptions::default());
    assert!(selection.copy_selection(&[]).is_err());
    one_warning(&log.take(), &["the clipboard could not be cleared for the selection copy", "the clipboard is busy"]);

    #[cfg(target_os = "linux")]
    {
        let dir = tempfile::tempdir().unwrap();
        let failed = paste_with(users_clipboard(), typing_tool(dir.path())).inject(&text).unwrap_err();
        assert!(failed.to_string().contains(&format!("cannot type {text}")), "the interface shows what the tool said: {failed}");
        one_warning(&log.take(), &["paste failed", "kwtype: exited with exit status: 3"]);
    }
}

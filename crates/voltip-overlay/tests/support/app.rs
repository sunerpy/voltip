//! The real app on a Windows desktop, for the tests that drive it (`app_windows.rs`,
//! `dwm_windows.rs`): started with `--start-hidden` from `VOLTIP_DESKTOP_EXE`, driven with
//! `--toggle` and `--cancel`, ended with `--quit`. Its log goes to `VOLTIP_OVERLAY_APP_LOG`, or else
//! `%TEMP%\voltip-overlay-app.log`.

use std::io::Write as _;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, POINT};
use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible};

use super::{COVER_COLOR, above, describe, dpi_aware, pixel, rect_of, same_color, top_at, wait_until};

/// The processes of image `image` (`voltip-desktop.exe`, `dwm.exe`), in session `session` if one is
/// given, as `tasklist` lists them: their ids.
pub fn processes(image: &str, session: Option<u32>) -> Vec<u32> {
    let mut command = Command::new("tasklist");
    command.args(["/FO", "CSV", "/NH", "/FI", &format!("IMAGENAME eq {image}")]);
    if let Some(session) = session {
        command.args(["/FI", &format!("SESSION eq {session}")]);
    }
    let out = command.output().expect("tasklist");
    // `"dwm.exe","1234","Console","1","45,056 K"`: the image name and the id are never translated
    // (the line for no match is, and does not start with the name).
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split("\",\"");
            let name = fields.next()?.trim_start_matches('"');
            if !name.eq_ignore_ascii_case(image) {
                return None;
            }
            fields.next()?.parse().ok()
        })
        .collect()
}

/// The session process `pid` runs in, as `tasklist` gives it (the fourth field, a number).
pub fn session_of(pid: u32) -> u32 {
    let out = Command::new("tasklist").args(["/FO", "CSV", "/NH", "/FI", &format!("PID eq {pid}")]).output().expect("tasklist");
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .find_map(|line| line.split("\",\"").nth(3).and_then(|field| field.trim_matches('"').parse().ok()))
        .unwrap_or_else(|| panic!("tasklist named no session for pid {pid}: {text}"))
}

/// The app's settings file, as the portable build keeps it (`%APPDATA%\voltip\Voltip\data`): a
/// release build takes no data folder of the test's.
pub fn settings_path() -> PathBuf {
    PathBuf::from(std::env::var_os("APPDATA").expect("APPDATA")).join("voltip").join("Voltip").join("data").join("settings.json")
}

/// The settings file as it was when the test began, put back when it ends: a test that drags the
/// pill saves its place, which the next test must not inherit. Make it before the [`App`], so that
/// the app has quit when it is put back.
pub struct SettingsBackup {
    before: Option<Vec<u8>>,
}

impl SettingsBackup {
    pub fn take() -> Self {
        Self { before: std::fs::read(settings_path()).ok() }
    }

    /// The settings file now, as text (empty when there is none).
    pub fn current(&self) -> String {
        std::fs::read_to_string(settings_path()).unwrap_or_default()
    }
}

impl Drop for SettingsBackup {
    fn drop(&mut self) {
        let path = settings_path();
        let _ = match &self.before {
            Some(bytes) => std::fs::write(&path, bytes),
            None => std::fs::remove_file(&path),
        };
    }
}

/// How long the app may take to start and to make its pill window.
pub const START: Duration = Duration::from_secs(90);
/// How long the pill may take to appear after `--toggle`, or to go after `--cancel`.
pub const PILL: Duration = Duration::from_secs(20);
/// How long a check may take once the pill shows: well inside its 2.5 s dwell.
pub const CHECK: Duration = Duration::from_millis(1500);

/// The pill window of process `pid` (titled "Voltip Overlay"), shown or not; 0 when none.
pub fn find_pill(pid: u32) -> isize {
    struct Search {
        pid: u32,
        found: isize,
    }
    unsafe extern "system" fn visit(hwnd: HWND, lparam: isize) -> i32 {
        // SAFETY: `lparam` is the Search handed to EnumWindows below; the buffer has the length passed.
        unsafe {
            let search = &mut *(lparam as *mut Search);
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &raw mut pid);
            if pid != search.pid {
                return 1;
            }
            let mut title = [0u16; 64];
            let n = GetWindowTextW(hwnd, title.as_mut_ptr(), 64);
            if String::from_utf16_lossy(&title[..usize::try_from(n).unwrap_or(0).min(64)]) == "Voltip Overlay" {
                search.found = hwnd as isize;
                return 0;
            }
            1
        }
    }
    let mut search = Search { pid, found: 0 };
    // SAFETY: the callback only touches `search`, which outlives the call.
    unsafe { EnumWindows(Some(visit), (&raw mut search) as isize) };
    search.found
}

pub fn visible(hwnd: isize) -> bool {
    // SAFETY: plain query on a window handle.
    unsafe { IsWindowVisible(hwnd as HWND) != 0 }
}

/// The running app; `--quit` and reaped on drop.
pub struct App {
    exe: PathBuf,
    child: Child,
    pub pill: isize,
}

impl App {
    pub fn start(name: &str) -> Self {
        dpi_aware();
        // A Voltip already running would take the arguments of the test's instance, which exits.
        let running = processes("voltip-desktop.exe", None);
        assert!(running.is_empty(), "another Voltip is running (pids {running:?}): the test's instance would hand over to it and exit");
        let exe = PathBuf::from(std::env::var_os("VOLTIP_DESKTOP_EXE").expect("VOLTIP_DESKTOP_EXE: the voltip-desktop.exe to drive"));
        let log = std::env::var_os("VOLTIP_OVERLAY_APP_LOG").map_or_else(|| std::env::temp_dir().join("voltip-overlay-app.log"), PathBuf::from);
        let mut log = std::fs::OpenOptions::new().create(true).append(true).open(log).expect("the app's log file");
        let _ = writeln!(log, "=== {name}");
        let child = Command::new(&exe)
            .arg("--start-hidden")
            .env("RUST_LOG", "voltip=info")
            .env("NO_COLOR", "1")
            .stdout(Stdio::null())
            .stderr(log)
            .spawn()
            .expect("voltip-desktop.exe");
        let mut app = Self { exe, child, pill: 0 };
        let pid = app.child.id();
        assert!(
            wait_until(START, || {
                app.pill = find_pill(pid);
                app.pill != 0
            }),
            "the app made no pill window"
        );
        // One take with nothing in front, so that the pill's page has drawn once before any check.
        // The pill window comes up before the core does, and a `--toggle` that arrives before it
        // is dropped ("remote control before the core is up"): ask again until a take shows.
        let until = Instant::now() + START;
        loop {
            app.remote("--toggle");
            if wait_until(Duration::from_secs(3), || visible(app.pill)) {
                break;
            }
            assert!(Instant::now() < until, "no take showed a pill");
        }
        app.end();
        app
    }

    /// The app's process id.
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// `voltip-desktop <flag>`: the running instance does it, the second one exits.
    pub fn remote(&self, flag: &str) {
        let status = Command::new(&self.exe).arg(flag).stdout(Stdio::null()).stderr(Stdio::null()).status().expect("the second instance");
        assert!(status.success(), "voltip-desktop {flag} exited with {status}");
    }

    /// Start a take and wait for its pill.
    pub fn take(&self) {
        self.remote("--toggle");
        assert!(wait_until(PILL, || visible(self.pill)), "the take showed no pill");
    }

    /// End the take (or its outcome) and wait for the pill to go.
    pub fn end(&self) {
        self.remote("--cancel");
        assert!(wait_until(PILL, || !visible(self.pill)), "the pill stayed after the take");
    }

    /// The middle of the capsule, where there is no button. The window is 480 wide and as tall as the
    /// text box over the capsule needs; the capsule is centred in the 64 px at its lower edge, where
    /// a pill at the bottom of the screen has it (docs/dictation.md §39.10).
    pub fn capsule(&self) -> POINT {
        let rect = rect_of(self.pill);
        let width = rect.right - rect.left;
        POINT { x: rect.left + width / 2, y: rect.bottom - width * 32 / 480 }
    }

    /// The capsule is what the screen shows at its centre: on top in the Z order, and something
    /// other than the window under it drawn there.
    pub fn assert_on_top(&self, what: &str) {
        let at = self.capsule();
        let started = Instant::now();
        let on_top = wait_until(CHECK, || top_at(at) == self.pill);
        assert!(on_top, "{what}: the pill is not on top. On top: {}{}", describe(top_at(at)), above(self.pill, at));
        let painted = wait_until(CHECK, || !same_color(pixel(at), COVER_COLOR));
        assert!(painted, "{what}: the pill is on top in the Z order, but the screen still shows the window under it at its centre");
        println!("{what}: the pill on top and drawn after {} ms ({})", started.elapsed().as_millis(), describe(self.pill));
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = Command::new(&self.exe).arg("--quit").stdout(Stdio::null()).stderr(Stdio::null()).status();
        let until = Instant::now() + Duration::from_secs(30);
        while Instant::now() < until {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

//! Icons and names of the applications of a real Windows (docs/dictation.md §18): Notepad, Explorer
//! and Edge, which every Windows has, common others where they are installed, a window of another
//! process, programs without an icon, and what repeated lookups leave behind. Nothing is shown and
//! nothing gets the focus: the one window it opens is another process's and stays hidden. Ignored,
//! because what it finds depends on the computer; CI runs it on windows-2025 (`hooks-windows`):
//! `cargo test -p voltip-apps --test apps_windows -- --ignored --test-threads=1 --nocapture`.
//!
//! `VOLTIP_APPS_OUT` names a directory to write the icons to, for looking at them;
//! `VOLTIP_APPS_PROGRAMS` further programs to look up, full paths with `;` between them.

// The handle counts and the state of COM are Win32 FFI.
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]
#![cfg(windows)]

mod support;

use std::io::{BufRead as _, BufReader, Write as _};
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

use support::check;
use voltip_apps::{NameHint, display_name, icon};
use voltip_platform::foreground::from_exe_path;
use windows::Win32::Foundation::CO_E_NOTINITIALIZED;
use windows::Win32::System::Com::{
    APTTYPE, APTTYPE_MTA, APTTYPEQUALIFIER, APTTYPEQUALIFIER_IMPLICIT_MTA, COINIT_MULTITHREADED, CoGetApartmentType, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::{
    CREATE_NO_WINDOW, GET_GUI_RESOURCES_FLAGS, GR_GDIOBJECTS, GR_USEROBJECTS, GetCurrentProcess, GetGuiResources, GetProcessHandleCount,
};

/// How long a name may take where the first answer came too late, and PowerShell to start.
const WAIT: Duration = Duration::from_secs(60);

fn windows_folder(path: &str) -> PathBuf {
    Path::new(&std::env::var_os("SystemRoot").expect("SystemRoot")).join(path)
}

/// Programs every Windows has: Notepad and Explorer are in the Start menu, Edge there and in the
/// App Paths.
fn known() -> Vec<PathBuf> {
    let program_files = |path: &str| {
        let folders = ["ProgramFiles(x86)", "ProgramFiles"].into_iter().filter_map(std::env::var_os);
        folders.map(|folder| Path::new(&folder).join(path)).find(|file| file.is_file())
    };
    let edge = program_files(r"Microsoft\Edge\Application\msedge.exe").expect("Edge is part of Windows");
    vec![windows_folder(r"System32\notepad.exe"), windows_folder("explorer.exe"), edge]
}

/// The further programs to look up.
fn others() -> Vec<PathBuf> {
    let common = [r"Google\Chrome\Application\chrome.exe", r"Mozilla Firefox\firefox.exe", r"Microsoft Office\root\Office16\WINWORD.EXE"];
    let folder = std::env::var_os("ProgramFiles").unwrap_or_default();
    let common = common.into_iter().map(|path| Path::new(&folder).join(path));
    let asked = std::env::var("VOLTIP_APPS_PROGRAMS").unwrap_or_default();
    common.chain(asked.split(';').filter(|p| !p.is_empty()).map(PathBuf::from)).filter(|file| file.is_file()).collect()
}

fn id_of(file: &Path) -> String {
    from_exe_path(file.to_str().unwrap()).unwrap().app_id
}

/// The name for the probe, as often as it takes: a first lookup may answer later than the probe
/// waits.
fn name(file: &Path, language: Option<&str>) -> Option<String> {
    let path = file.to_str().unwrap();
    let own = from_exe_path(path).unwrap();
    let hint = NameHint { name: &own.name, exe: Some(path), language };
    let end = Instant::now() + Duration::from_secs(3);
    loop {
        let name = display_name(&own.app_id, hint);
        if name.is_some() || Instant::now() > end {
            return name;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "looks up the applications of a real Windows"]
fn installed_applications_are_found_by_their_id_with_icon_and_name() {
    let start = Instant::now();
    icon("no such application", None).unwrap();
    println!("the Start menu's list: {:?}", start.elapsed());
    let known = known();
    for file in known.iter().chain(&others()) {
        let id = id_of(file);
        let start = Instant::now();
        let first = icon(&id, None).unwrap();
        let took = start.elapsed();
        let start = Instant::now();
        let again = icon(&id, None).unwrap();
        println!(
            "{id}: {} first {took:?}, again {:?}; name {:?}, zh-CN {:?}, en {:?}",
            first.as_ref().map(|icon| format!("{:?} {} bytes,", check(&id, icon), icon.bytes.len())).unwrap_or("no icon,".into()),
            start.elapsed(),
            name(file, None),
            name(file, Some("zh-CN")),
            name(file, Some("en"))
        );
        assert_eq!(first, again, "{id}: the same twice");
        assert!(first.is_some() || !known.contains(file), "{id} is part of Windows");
    }
    for file in &known {
        let pixels = check(&id_of(file), &icon(&id_of(file), None).unwrap().unwrap());
        assert_eq!(pixels.width(), 64, "{}", file.display());
        assert!(pixels.rgba().as_chunks::<4>().0.iter().any(|p| p[3] == 0), "{}: nothing of it is see-through", file.display());
    }
    assert_eq!(name(&known[0], Some("en")).as_deref(), Some("Notepad"));
    assert_eq!(name(&known[1], Some("en")).as_deref(), Some("Windows Explorer"));
    assert_eq!(name(&known[2], Some("en")).as_deref(), Some("Microsoft Edge"));
}

/// This test's own program has no icon, and neither has `rundll32`, which shortcuts in the Start
/// menu run; the shell would show its picture of any program for both. The window of a Store
/// application belongs to the frame around it.
#[test]
#[ignore = "looks up the applications of a real Windows"]
fn a_program_without_an_icon_has_none() {
    let own = std::env::current_exe().unwrap();
    assert_eq!(icon(&id_of(&own), None), Ok(None), "found among the running processes");
    assert_eq!(name(&own, None), None, "and it has no version resource");
    assert_eq!(icon("rundll32", None), Ok(None));
    assert_eq!(icon("ApplicationFrameHost", None), Ok(None));
    let frame = windows_folder(r"System32\ApplicationFrameHost.exe");
    assert_eq!(display_name("applicationframehost", NameHint { name: "ApplicationFrameHost", exe: frame.to_str(), language: None }), None);
    assert_eq!(icon(r"..\notepad", None), Ok(None), "an id is a name, not a path");
}

/// A window of another process that is never shown: PowerShell makes it and says its handle.
struct HiddenWindow {
    process: Child,
    input: Option<ChildStdin>,
    handle: u64,
}

impl HiddenWindow {
    fn open() -> Self {
        let script = "Add-Type -AssemblyName System.Windows.Forms; $w = New-Object System.Windows.Forms.NativeWindow; \
                      $w.CreateHandle((New-Object System.Windows.Forms.CreateParams)); [Console]::Out.WriteLine($w.Handle.ToInt64()); \
                      $null = [Console]::In.ReadLine(); $w.DestroyHandle()";
        let mut process = Command::new(windows_folder(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()
            .expect("powershell");
        let input = process.stdin.take();
        let mut line = String::new();
        BufReader::new(process.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let handle = line.trim().parse().unwrap_or_else(|_| panic!("no window handle: {line:?}"));
        Self { process, input, handle }
    }

    /// Closes the window and waits for the process to end.
    fn close(&mut self) {
        if let Some(mut input) = self.input.take() {
            let _ = input.write_all(b"\n");
        }
        let end = Instant::now() + WAIT;
        while self.process.try_wait().is_ok_and(|status| status.is_none()) {
            if Instant::now() > end {
                let _ = self.process.kill();
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for HiddenWindow {
    fn drop(&mut self) {
        self.close();
    }
}

#[test]
#[ignore = "opens a hidden window in another process"]
fn a_window_leads_to_the_program_of_its_process() {
    let mut window = HiddenWindow::open();
    let start = Instant::now();
    let shown = icon("powershell", Some(window.handle)).unwrap().expect("PowerShell has an icon");
    println!("powershell through its window: {:?}", start.elapsed());
    assert_eq!(check("powershell", &shown).width(), 64);
    let notepad = icon("notepad", None).unwrap().unwrap();
    assert_ne!(shown, notepad);
    assert_eq!(icon("notepad", Some(window.handle)).unwrap(), Some(notepad.clone()), "the window of another application is not used");
    window.close();
    assert_eq!(icon("notepad", Some(window.handle)).unwrap(), Some(notepad.clone()), "nor one that has gone");
    for no_window in [0, 1, u64::MAX] {
        assert_eq!(icon("notepad", Some(no_window)).unwrap(), Some(notepad.clone()));
    }
}

/// GDI objects, USER objects and handles of this process.
fn held() -> [u32; 3] {
    let count = |kind: GET_GUI_RESOURCES_FLAGS| unsafe { GetGuiResources(GetCurrentProcess(), kind) };
    let mut handles = 0;
    unsafe { GetProcessHandleCount(GetCurrentProcess(), &raw mut handles) }.unwrap();
    [count(GR_GDIOBJECTS), count(GR_USEROBJECTS), handles]
}

#[test]
#[ignore = "looks up the applications of a real Windows"]
fn two_hundred_lookups_leave_nothing_behind() {
    let window = HiddenWindow::open();
    let edge = known().pop().unwrap();
    // By the window, the Start menu, a running process without an icon, and not at all.
    let own = id_of(&std::env::current_exe().unwrap());
    let lookups = [("powershell", Some(window.handle)), ("notepad", None), ("msedge", None), (own.as_str(), None), ("no such application", None)];
    let round = |language: &str| {
        for (id, window) in lookups {
            icon(id, window).unwrap();
        }
        name(&edge, Some(language));
    };
    // What the shell sets up once.
    round("en");
    round("en");
    let before = held();
    let start = Instant::now();
    for _ in 0..40 {
        round("en");
    }
    let took = start.elapsed();
    let after = held();
    println!("200 lookups in {took:?}; GDI, USER, handles: {before:?} before, {after:?} after");
    for (kind, (before, after)) in ["GDI objects", "USER objects", "handles"].into_iter().zip(before.into_iter().zip(after)) {
        assert!(after <= before + 10, "{kind}: {before} before, {after} after");
    }
}

/// COM is set up for the call and taken down again, and a thread that has it already keeps it.
/// While any thread of the process is in the multithreaded apartment, every thread without COM
/// shares it: the shell's own threads stay there for a while after a lookup. That is no apartment
/// of the calling thread's, so the check runs with and without such a thread.
#[test]
#[ignore = "looks up the applications of a real Windows"]
fn the_calling_thread_is_left_as_it_was() {
    let own_apartment = || {
        let (mut kind, mut qualifier) = (APTTYPE::default(), APTTYPEQUALIFIER::default());
        match unsafe { CoGetApartmentType(&raw mut kind, &raw mut qualifier) } {
            Ok(()) => (qualifier != APTTYPEQUALIFIER_IMPLICIT_MTA).then_some(kind),
            Err(error) => {
                assert_eq!(error.code(), CO_E_NOTINITIALIZED);
                None
            }
        }
    };
    let without_com = || {
        assert_eq!(own_apartment(), None);
        icon("notepad", None).unwrap().unwrap();
        assert_eq!(own_apartment(), None, "COM is gone again");
    };
    std::thread::scope(|threads| {
        threads.spawn(without_com);
    });
    std::thread::scope(|threads| {
        threads.spawn(|| {
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.unwrap();
            let before = own_apartment();
            assert_eq!(before, Some(APTTYPE_MTA));
            icon("notepad", None).unwrap().unwrap();
            assert_eq!(own_apartment(), before, "and stays where it was");
            std::thread::scope(|threads| {
                threads.spawn(without_com);
            });
            unsafe { CoUninitialize() };
        });
    });
}

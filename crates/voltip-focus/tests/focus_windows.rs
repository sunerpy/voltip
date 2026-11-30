//! The insert check's UI Automation reader against real Windows controls (docs/dictation.md §28):
//! a paste into Notepad is `written`; the same paste into a read-only EDIT of this test's own
//! window leaves it `not_written`; the focus moving to the window's other EDIT is `unconfirmed`.
//! And the copy that reads the selection (§19, 从选中文字学习 §35): Notepad's selection comes
//! back while the shortcut's modifiers are still held, and the clipboard holds what it held; the
//! learning read gives Notepad's text around its selection and around its caret. 自动跟踪输入框里的
//! 修改 (§35.10): a written paste keeps its EDIT, which is read again as it is edited, until
//! another EDIT has the focus.
//! It pastes and copies the way Voltip does (the clipboard, Ctrl+V and Ctrl+Insert) in windows it
//! brings to the front, so it is ignored: CI runs it on the windows-2025 desktop (`hooks-windows`),
//! never on a computer someone is using:
//! `cargo test -p voltip-focus --test focus_windows -- --ignored --test-threads=1 --nocapture`.

// The test's own window is Win32 FFI (windows-sys); UI Automation's focus calls are COM.
#![allow(unsafe_code, clippy::unwrap_used, clippy::expect_used)]
#![cfg(windows)]

use std::process::{Child, Command};
use std::sync::{Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use voltip_focus::{Expected, FocusContext, Follow, Reader, Settled, UnconfirmedWhy, Watch, windows as uia};
use voltip_inject::{ClipboardPort as _, CopyOptions, Injector as _, Modifier, PasteOptions, SelectionSource as _, SystemClipboard, system_selection};
use voltip_platform::HostOs;
use voltip_platform::insert_check::rules::InsertCheck;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::UI::Accessibility::{CUIAutomation8, IUIAutomation};
use windows_sys::Win32::Foundation::{POINT, RECT};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEINPUT, SendInput, VIRTUAL_KEY,
    VK_A, VK_CONTROL, VK_DELETE, VK_END, VK_HOME, VK_LEFT, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, ES_AUTOHSCROLL, ES_READONLY, FindWindowW, GetClassNameW, GetCursorPos,
    GetForegroundWindow, GetMessageW, GetWindowRect, GetWindowThreadProcessId, HWND_TOPMOST, MSG, PostThreadMessageW, RegisterClassW, SWP_NOMOVE, SWP_NOSIZE,
    SetCursorPos, SetWindowPos, TranslateMessage, WM_MOUSEMOVE, WM_QUIT, WNDCLASSW, WS_BORDER, WS_CHILD, WS_OVERLAPPEDWINDOW, WS_VISIBLE, WindowFromPoint,
};

/// What is pasted: plain ASCII, so any control shows it as sent.
const TYPED: &str = "voltip check";
/// How long a paste is watched: well over `CONFIRM_WITHIN`, for a slow runner.
const WATCH: Duration = Duration::from_secs(3);
/// How long a window may take to come up or to the front.
const WAIT: Duration = Duration::from_secs(20);
/// The test's own window, as the probe would name it (any id outside the table of skipped
/// applications).
const OWN: &str = "focus_windows";
/// The test window's title.
const TITLE: &str = "voltip-focus-check";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

/// UI Automation on the test thread, for the focus moves (`SetFocus` brings a window to the front
/// where a background process may not call `SetForegroundWindow` itself).
struct Focuser(IUIAutomation);

impl Focuser {
    fn new() -> Self {
        // SAFETY: COM for this thread; an apartment already set up answers S_FALSE.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        // SAFETY: COM is initialised on this thread.
        Self(unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.expect("UI Automation"))
    }

    /// Give another application's `control` the keyboard focus, and wait until `top` is the window
    /// in front.
    fn focus(&self, control: isize, top: isize, what: &str) {
        // SAFETY: a live window handle; UI Automation's element and SetFocus.
        unsafe { self.0.ElementFromHandle(HWND(control as *mut _)).and_then(|element| element.SetFocus()) }.unwrap_or_else(|e| panic!("focus {what}: {e}"));
        wait_front(top, what);
    }
}

/// Wait until `top` is the window in front.
fn wait_front(top: isize, what: &str) {
    let until = Instant::now() + WAIT;
    loop {
        // SAFETY: plain query.
        let front = unsafe { GetForegroundWindow() } as isize;
        if front == top {
            return;
        }
        assert!(Instant::now() < until, "{what} did not come to the front (in front: {front:#x} {})", class_of(front));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// A window's class name, so a failure says what was in front (no window, the runner's terminal).
fn class_of(hwnd: isize) -> String {
    let mut name = [0u16; 128];
    // SAFETY: a buffer on the stack and its length; a null or stale handle gives 0.
    let n = unsafe { GetClassNameW(hwnd as *mut _, name.as_mut_ptr(), name.len() as i32) };
    String::from_utf16_lossy(&name[..usize::try_from(n).unwrap_or(0)])
}

/// The last move of the pointer that a window of this test took from its thread's queue: when,
/// the control it went to, and where the pointer was (screen coordinates).
static MOVED: Mutex<Option<(Instant, isize, POINT)>> = Mutex::new(None);

/// Click the middle of this test's own `control`, its window `top` raised above the others first:
/// a click brings a window to the front and gives the control the focus, where UI Automation's
/// SetFocus on a window of the calling process times out (CI 2026-10-29). The click goes out once
/// the pointer's move to that point has reached `control` ([`hover`]).
fn click(control: isize, top: isize, what: &str) {
    let mouse =
        |flags| INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } };
    let clicks = [mouse(MOUSEEVENTF_LEFTDOWN), mouse(MOUSEEVENTF_LEFTUP)];
    // SAFETY: live window handles of this process and a RECT on the stack.
    let at = unsafe {
        SetWindowPos(top as *mut _, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        let mut rect: RECT = std::mem::zeroed();
        assert!(GetWindowRect(control as *mut _, &raw mut rect) != 0, "the rectangle of {what}");
        POINT { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 }
    };
    hover(control, at, what);
    // SAFETY: an array of INPUTs that outlives the call.
    let sent = unsafe { SendInput(2, clicks.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    assert_eq!(sent, 2, "the click on {what}");
    wait_front(top, what);
}

/// Move the pointer to `at` and wait until `control` takes that move from its thread's queue: a
/// click there then goes to `control`. A window shown under a resting pointer gets no move until
/// the system routes the pointer to it, 12-27 ms after it is shown on windows-2025 (#237), and a
/// click before that reached no window: CI run 46356441594, where the previous test's last click
/// had left the pointer on this very point and nothing came to the front. A move to where the
/// pointer already is reports nothing, so it goes by way of the pixel beside `at` then, and again
/// each 100 ms until `control` has the move (2026-11-30, once in 30 stress rounds on windows-2025:
/// after 324 ms, at the fourth move).
fn hover(control: isize, at: POINT, what: &str) {
    let started = Instant::now();
    let until = started + WAIT;
    let mut moves = 0;
    loop {
        let moved = Instant::now();
        // SAFETY: plain calls, a POINT on the stack.
        unsafe {
            let mut now = POINT { x: 0, y: 0 };
            if GetCursorPos(&raw mut now) != 0 && (now.x, now.y) == (at.x, at.y) {
                SetCursorPos(at.x + 1, at.y);
            }
            SetCursorPos(at.x, at.y);
        }
        moves += 1;
        let next = moved + Duration::from_millis(100);
        while Instant::now() < next {
            let reached = MOVED.lock().unwrap().is_some_and(|(when, hwnd, pt)| when >= moved && hwnd == control && (pt.x, pt.y) == (at.x, at.y));
            if reached {
                if moves > 1 {
                    println!("{what}: the pointer's move to {},{} reached it after {} ms, at move {moves}", at.x, at.y, started.elapsed().as_millis());
                }
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        // SAFETY: plain query.
        let there = unsafe { WindowFromPoint(at) } as isize;
        assert!(Instant::now() < until, "the pointer's move to {},{} did not reach {what} within {WAIT:?} (the window there: {there:#x})", at.x, at.y);
    }
}

/// This test's window: a read-only EDIT showing 前文 and an editable one, on a thread of their own
/// with a message loop (UI Automation reads them through window messages).
struct OwnWindow {
    thread: u32,
    top: isize,
    readonly: isize,
    other: isize,
    join: Option<JoinHandle<()>>,
}

impl OwnWindow {
    fn open() -> Self {
        let (tx, rx) = mpsc::channel();
        let join = std::thread::spawn(move || {
            // SAFETY: plain Win32 window creation and a message loop on this thread; the strings
            // outlive the calls that read them.
            unsafe {
                let instance = GetModuleHandleW(std::ptr::null());
                let class = wide("VoltipFocusCheck");
                let mut wc: WNDCLASSW = std::mem::zeroed();
                wc.lpfnWndProc = Some(DefWindowProcW);
                wc.hInstance = instance;
                wc.lpszClassName = class.as_ptr();
                RegisterClassW(&raw const wc);
                let title = wide(TITLE);
                let top = CreateWindowExW(
                    0,
                    class.as_ptr(),
                    title.as_ptr(),
                    WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                    200,
                    200,
                    640,
                    180,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    instance,
                    std::ptr::null(),
                );
                let edit = wide("EDIT");
                let text = wide("前文");
                let style = WS_CHILD | WS_VISIBLE | WS_BORDER | ES_AUTOHSCROLL as u32;
                let readonly = CreateWindowExW(
                    0,
                    edit.as_ptr(),
                    text.as_ptr(),
                    style | ES_READONLY as u32,
                    10,
                    10,
                    600,
                    30,
                    top,
                    std::ptr::null_mut(),
                    instance,
                    std::ptr::null(),
                );
                let other = CreateWindowExW(0, edit.as_ptr(), text.as_ptr(), style, 10, 60, 600, 30, top, std::ptr::null_mut(), instance, std::ptr::null());
                tx.send((GetCurrentThreadId(), top as isize, readonly as isize, other as isize)).unwrap();
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&raw mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    // The pointer's moves, for `hover`.
                    if msg.message == WM_MOUSEMOVE {
                        *MOVED.lock().unwrap() = Some((Instant::now(), msg.hwnd as isize, msg.pt));
                    }
                    TranslateMessage(&raw const msg);
                    DispatchMessageW(&raw const msg);
                }
                DestroyWindow(top);
            }
        });
        let (thread, top, readonly, other) = rx.recv_timeout(WAIT).expect("the test window");
        assert!(top != 0 && readonly != 0 && other != 0, "CreateWindowExW failed");
        Self { thread, top, readonly, other, join: Some(join) }
    }
}

impl Drop for OwnWindow {
    fn drop(&mut self) {
        // SAFETY: the window thread's id; WM_QUIT ends its loop.
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

/// Notepad, ended (unsaved) when the test ends: the process that owns its window (the one started
/// may hand over to another), then the one started.
struct Notepad {
    started: Child,
    window: isize,
}

impl Notepad {
    fn open() -> Self {
        let class = wide("Notepad");
        let until = Instant::now() + WAIT;
        // The Notepad an earlier test ended may not have closed its window yet; this test must not
        // find that one.
        // SAFETY: a class-name lookup.
        while unsafe { FindWindowW(class.as_ptr(), std::ptr::null()) } as isize != 0 {
            assert!(Instant::now() < until, "a Notepad window from before is still open");
            std::thread::sleep(Duration::from_millis(100));
        }
        // Dropped on every path, the window found or not: `Drop` ends and reaps the process.
        let mut notepad = Self { started: Command::new("notepad.exe").spawn().expect("notepad.exe"), window: 0 };
        let until = Instant::now() + WAIT;
        while notepad.window == 0 {
            assert!(Instant::now() < until, "no Notepad window");
            std::thread::sleep(Duration::from_millis(100));
            // SAFETY: a class-name lookup.
            notepad.window = unsafe { FindWindowW(class.as_ptr(), std::ptr::null()) } as isize;
        }
        notepad
    }
}

impl Drop for Notepad {
    fn drop(&mut self) {
        let mut pid = 0u32;
        if self.window != 0 {
            // SAFETY: a window handle and an out-parameter on the stack.
            unsafe { GetWindowThreadProcessId(self.window as *mut _, &raw mut pid) };
        }
        if pid != 0 {
            let _ = Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).status();
        }
        let _ = self.started.kill();
        let _ = self.started.wait();
    }
}

/// Read the focused control until it answers (a window just brought up may not have focused its
/// field yet).
fn wait_watch(reader: &Reader, app_id: &str) -> Watch {
    let until = Instant::now() + WAIT;
    loop {
        match reader.watch(app_id, &Expected::of(TYPED)) {
            Ok(watch) => return watch,
            Err(why) => assert!(Instant::now() < until, "the focused control was never read: {why:?}"),
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Paste [`TYPED`] the way Voltip does, into the window that must be in front.
fn paste_into(top: isize) {
    // SAFETY: plain query.
    assert_eq!(unsafe { GetForegroundWindow() } as isize, top, "the paste would go elsewhere");
    voltip_inject::system_paste_injector(PasteOptions::for_os("windows")).inject(TYPED).expect("the paste went out");
}

/// Press (`up` false) or release (`up` true) the keys `vks`, in order, as a keyboard would.
fn keys(vks: &[VIRTUAL_KEY], up: bool) {
    let flags = if up { KEYEVENTF_KEYUP } else { 0 };
    let inputs: Vec<INPUT> = vks
        .iter()
        .map(|&vk| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } })
        .collect();
    // SAFETY: an array of INPUTs that outlives the call.
    let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    assert_eq!(sent as usize, inputs.len(), "the keys {vks:?} (up: {up})");
}

/// Keys this test holds down, released however the test ends: a key left down would stay down
/// for the rest of the job.
struct Held(Vec<VIRTUAL_KEY>);

impl Held {
    fn down(vks: &[VIRTUAL_KEY]) -> Self {
        keys(vks, false);
        Self(vks.to_vec())
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut vks = std::mem::take(&mut self.0);
        vks.reverse();
        keys(&vks, true);
    }
}

#[test]
#[ignore = "pastes into windows it brings to the front: CI's windows-2025 desktop only"]
fn a_paste_lands_in_notepad_a_read_only_edit_stays_and_another_edit_takes_the_focus() {
    let focuser = Focuser::new();
    let reader = Reader::new(HostOs::Windows, uia::open);

    let notepad = Notepad::open();
    focuser.focus(notepad.window, notepad.window, "Notepad");
    let watch = wait_watch(&reader, "notepad");
    paste_into(notepad.window);
    assert_eq!(watch.settle(WATCH), Settled::sure(InsertCheck::Written), "Notepad");
    drop(notepad);

    let own = OwnWindow::open();
    click(own.readonly, own.top, "the read-only EDIT");
    let watch = wait_watch(&reader, OWN);
    paste_into(own.top);
    assert_eq!(watch.settle(WATCH), Settled::sure(InsertCheck::NotWritten), "the read-only EDIT");

    let watch = wait_watch(&reader, OWN);
    click(own.other, own.top, "the other EDIT");
    assert_eq!(watch.settle(WATCH), Settled::unconfirmed(UnconfirmedWhy::ControlChanged), "the focus moved");
}

/// Regression (CI run 46356441594, job 141641558498): the kept-edit test's last click had left the
/// pointer on the read-only EDIT's point; Notepad, in front and with the last input (the paste's
/// Ctrl+V), was ended; the paste test's window came up under the resting pointer, and the click a
/// few ms later brought nothing to the front within 20 s ("the read-only EDIT did not come to the
/// front"). A window shown under a resting pointer gets the pointer 12-27 ms after it shows
/// (windows-2025, #237). Here that order three times. It has not failed without the wait in
/// `click` (2026-11-30: a run of this test 20 times and of the whole file 10 times on windows-2025
/// passed), so the cause stays an inference; a failure now names the window that was in front.
#[test]
#[ignore = "clicks windows it brings to the front: CI's windows-2025 desktop only"]
fn regression_a_window_shown_under_the_resting_pointer_after_notepad_closed_comes_to_the_front_when_clicked() {
    let focuser = Focuser::new();
    let first = OwnWindow::open();
    // The pointer rests on this point from here on.
    click(first.readonly, first.top, "the read-only EDIT");
    drop(first);
    for _ in 0..3 {
        let notepad = Notepad::open();
        focuser.focus(notepad.window, notepad.window, "Notepad");
        // Notepad takes the last input, as it took the paste's Ctrl+V.
        drop(Held::down(&[VK_END]));
        drop(notepad);
        let own = OwnWindow::open();
        click(own.readonly, own.top, "the read-only EDIT");
    }
}

/// Read the kept control until `wanted` holds (the keys reach the window a little later).
fn wait_follow(follow: &Follow, what: &str, wanted: impl Fn(&Result<FocusContext, UnconfirmedWhy>) -> bool) {
    let until = Instant::now() + WAIT;
    loop {
        let read = follow.context(None);
        if wanted(&read) {
            return;
        }
        assert!(Instant::now() < until, "{what}: last read {read:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// docs/dictation.md §35.10: a written paste keeps its EDIT; the EDIT is read again as the user
/// edits it (the last word selected and deleted), and once the read-only EDIT has the focus the
/// follow says so instead of reading it.
#[test]
#[ignore = "pastes into windows it brings to the front: CI's windows-2025 desktop only"]
fn a_kept_edit_is_read_again_as_it_is_edited_and_not_once_another_has_the_focus() {
    let reader = Reader::new(HostOs::Windows, uia::open);
    let own = OwnWindow::open();
    click(own.other, own.top, "the editable EDIT");
    drop(Held::down(&[VK_END]));
    let watch = wait_watch(&reader, OWN);
    paste_into(own.top);
    let (settled, follow) = watch.settle_and_keep(WATCH);
    assert_eq!(settled, Settled::sure(InsertCheck::Written), "the editable EDIT");
    let follow = follow.expect("a written paste keeps its control");
    wait_follow(&follow, "the paste", |r| r.as_ref().is_ok_and(|c| c.before == format!("前文{TYPED}")));
    drop(Held::down(&[VK_SHIFT, VK_CONTROL, VK_LEFT]));
    drop(Held::down(&[VK_DELETE]));
    wait_follow(&follow, "the last word deleted", |r| r.as_ref().is_ok_and(|c| !c.before.contains("check")));
    assert_eq!(follow.context(None).map(|c| c.before), Ok("前文voltip ".to_owned()));
    click(own.readonly, own.top, "the read-only EDIT");
    wait_follow(&follow, "the focus moved", |r| *r == Err(UnconfirmedWhy::ControlChanged));
    // Released while the window's thread still runs: the release goes to the reader's thread
    // without waiting, and a reading after it comes back once it is done. Released after the
    // window was gone, UI Automation timed out for the next test's SetFocus on Notepad
    // (0x80131505, CI run 45938002604).
    drop(follow);
    let _ = reader.context(OWN, None);
}

/// Read Notepad for 从选中文字学习 until `wanted` holds (the keys reach Notepad a little later).
fn wait_context(reader: &Reader, what: &str, wanted: impl Fn(&FocusContext) -> bool) -> FocusContext {
    let until = Instant::now() + WAIT;
    loop {
        let read = reader.context("notepad", None);
        if let Ok(context) = &read
            && wanted(context)
        {
            return context.clone();
        }
        assert!(Instant::now() < until, "{what}: last read {read:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// docs/dictation.md §35: the learning read gives Notepad's text around its selection
/// (Ctrl+Shift+Left selects the last word), then around its caret (Home); a terminal is never read.
#[test]
#[ignore = "reads windows it brings to the front: CI's windows-2025 desktop only"]
fn a_learning_read_gives_notepads_text_around_the_selection_and_the_caret() {
    let focuser = Focuser::new();
    let reader = Reader::new(HostOs::Windows, uia::open);
    let notepad = Notepad::open();
    focuser.focus(notepad.window, notepad.window, "Notepad");
    let watch = wait_watch(&reader, "notepad");
    paste_into(notepad.window);
    assert_eq!(watch.settle(WATCH), Settled::sure(InsertCheck::Written), "the text is in Notepad");
    drop(Held::down(&[VK_SHIFT, VK_CONTROL, VK_LEFT]));
    let around = wait_context(&reader, "the last word selected", |c| c.selected == "check");
    assert_eq!((around.before.as_str(), around.after.as_str()), ("voltip ", ""));
    drop(Held::down(&[VK_HOME]));
    let at_start = wait_context(&reader, "the caret at the start", |c| c.selected.is_empty() && c.before.is_empty());
    assert_eq!(at_start.after, TYPED);
    assert_eq!(reader.context("windowsterminal", None).err(), Some(UnconfirmedWhy::Skipped), "a terminal is never read");
}

/// docs/dictation.md §35 (the copy of §19): 从选中文字学习 reads Notepad's selection the way Voltip
/// does, with Ctrl+Insert while the user still holds Ctrl+Alt of the shortcut (`Alt` is let go
/// after `Ctrl` went down, so no menu bar opens), and puts back what the clipboard held.
#[test]
#[ignore = "copies out of windows it brings to the front: CI's windows-2025 desktop only"]
fn the_copy_reads_notepads_selection_with_the_shortcut_held_and_puts_the_clipboard_back() {
    let focuser = Focuser::new();
    let reader = Reader::new(HostOs::Windows, uia::open);
    let notepad = Notepad::open();
    focuser.focus(notepad.window, notepad.window, "Notepad");
    let watch = wait_watch(&reader, "notepad");
    paste_into(notepad.window);
    assert_eq!(watch.settle(WATCH), Settled::sure(InsertCheck::Written), "the text is in Notepad");
    drop(Held::down(&[VK_CONTROL, VK_A]));

    let clipboard = SystemClipboard::new();
    clipboard.write_text("SENTINEL").expect("the clipboard");
    let copier = system_selection(CopyOptions { timeout: Duration::from_secs(1), ..CopyOptions::default() });
    // SAFETY: plain query.
    assert_eq!(unsafe { GetForegroundWindow() } as isize, notepad.window, "the copy would go elsewhere");
    let held = Held::down(&[VK_CONTROL, VK_MENU]);
    let copied = copier.copy_selection(&[Modifier::Control, Modifier::Alt]);
    drop(held);
    assert_eq!(copied.expect("the copy went out").as_deref(), Some(TYPED), "Notepad's selection");
    assert_eq!(clipboard.read_text().expect("the clipboard").as_deref(), Some("SENTINEL"), "the previous clipboard is back");
}

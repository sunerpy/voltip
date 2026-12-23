//! Windows: an application is its program's file, `slack` for `slack.exe`. The file is the one of
//! the window's process, or is found by its name through the applications the Start menu lists, the
//! registry's App Paths and the running processes. The icon is the first one in the file, taken in
//! a size it was drawn in; an application from a package whose program has none shows the
//! package's logo.
//!
//! The program comes before the package because the id is the program's: a package's applications,
//! and the web applications a browser installs, share one, and a logo is often a white drawing for
//! a coloured tile.
//!
//! The name is the one the Start menu shows for the program, else the `FileDescription` of its
//! version resource, else none, and the caller keeps the name of the file. Descriptions are written
//! by developers for developers: `Feishu Launcher`, `Windows Terminal Host`, or nothing at all.
//!
//! - An entry of the Start menu counts for the program it starts, not for what it makes the program
//!   do ([`start_menu_name`]): `System.Link.TargetParsingPath` is the program of a shortcut, and the
//!   package's manifest names the one of an application, which has no such property.
//! - The Start menu has one language, whatever the thread that reads it prefers: the system's, or
//!   the only one a shortcut's file name is in. A program that is translated is asked itself when
//!   the interface has another language ([`program_name`]).
//! - The list takes the shell about 200 ms, which is finding the entries; their names and programs
//!   come with them. [`prepare`] reads it when the application starts, and it is read again for the
//!   name of a program that is not in it and was put on the disk later: one installed while Voltip
//!   runs. A program that has no entry does not make it read again, and a name is looked up once
//!   per run and language.

// The crate denies `unsafe`; the shell, GDI, the registry and the version API are FFI. SAFETY
// (every block below): handles, bitmaps and interfaces come from the call before and are released
// once, by their guard, on the thread that made them; out-pointers point at locals of the documented
// type; buffers are passed with their own length; strings live until the call returns.
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use voltip_platform::foreground::{from_exe_path, normalize_app_id};
use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE, HMODULE, HWND, PROPERTYKEY, RPC_E_CHANGED_MODE, S_OK, SIZE};
use windows::Win32::Globalization::{GetUserDefaultUILanguage, LocaleNameToLCID, MUI_LANGUAGE_NAME, ResolveLocaleName, SetThreadPreferredUILanguages};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, GetDIBits, GetObjectW, HBITMAP, HDC,
};
use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Link_Arguments, PKEY_Link_TargetParsingPath};
use windows::Win32::Storage::FileSystem::{FILE_VER_GET_LOCALISED, GetDriveTypeW, GetFileVersionInfoExW, GetFileVersionInfoSizeExW, VerQueryValueW};
use windows::Win32::Storage::Packaging::Appx::{APPLICATION_USER_MODEL_ID_MAX_LENGTH, GetApplicationUserModelId};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize, IBindCtx};
use windows::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetThreadErrorMode, THREAD_ERROR_MODE};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
use windows::Win32::System::LibraryLoader::{
    EnumResourceNamesW, FindResourceW, LOAD_LIBRARY_AS_DATAFILE, LOAD_LIBRARY_AS_IMAGE_RESOURCE, LoadLibraryExW, LoadResource, LockResource, SizeofResource,
};
use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::System::WindowsProgramming::DRIVE_FIXED;
use windows::Win32::UI::Shell::PropertiesSystem::PSGetPropertyKeyFromName;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, IShellItem2, IShellItemImageFactory, KF_FLAG_DEFAULT, SHCreateItemInKnownFolder,
    SHDefExtractIconW, SHGetKnownFolderItem, SIGDN_NORMALDISPLAY, SIIGBF_ICONONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{GetIconInfo, GetWindowThreadProcessId, HICON, ICONINFO, RT_GROUP_ICON};
use windows::core::{BOOL, HSTRING, Interface as _, Owned, PCWSTR, PWSTR, w};

use crate::desktop_entry::read_bounded;
use crate::names::{Description, Lookups, better_name, program_name, translation_order};
use crate::pixels::{Pixels, best_size, pixel_count};
use crate::programs::{Entry, MAX_MANIFEST, application_of, executable, group_sizes, parameters, program_path, start_menu_name};
use crate::{AppIcon, ICON_SIZE, NameHint};

/// Programs whose windows hold other applications: the frame around Store applications, and the
/// host of their web pages. Their file says nothing about the application inside.
const SHARED_HOSTS: [&str; 2] = ["applicationframehost", "wwahost"];
/// The size asked for where the sizes in the file cannot be read: every version of Windows draws
/// icons of this size, so nearly every program has it.
const USUAL_SIZE: u32 = 48;
/// An icon below this size is a last resort: a package's logo is better.
const SHARP_SIZE: u32 = 48;
/// The File Explorer among the entries of the Start menu: a folder of the shell, which
/// `explorer.exe` shows, and not a program.
const FILE_EXPLORER: &str = "::{52205FD8-5DFB-447D-801A-D0B52F2E83E1}";
/// How long the Start menu's list is believed when it has no application of an id.
const LISTED_FOR: Duration = Duration::from_secs(10 * 60);
/// Entries of the Start menu looked at.
const MAX_LISTED: usize = 4096;
/// Running processes of one application asked for their file.
const MAX_RUNNING: usize = 16;
/// The longest path, in UTF-16 units with its NUL.
const MAX_PATH_UNITS: usize = 32_768;
/// The longest name of a language, in UTF-16 units with its NUL (`LOCALE_NAME_MAX_LENGTH`).
const MAX_LANGUAGE_UNITS: usize = 85;
/// The largest version resource read, in bytes.
const MAX_VERSION: u32 = 1024 * 1024;

/// See [`crate::icon`]; `app_id` is normalised and not empty.
pub fn icon(app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
    if SHARED_HOSTS.contains(&app_id) {
        return Ok(None);
    }
    let _errors = QuietErrors::on();
    let _apartment = Apartment::enter()?;
    // Windows gives the number of a closed window to another one, whose program is another.
    if let Some(program) = window.and_then(window_process).and_then(process_program).filter(|p| p.id == app_id) {
        return Ok(program.icon());
    }
    let icon = |program: Program| program.icon();
    Ok(listed_programs(app_id).into_iter().find_map(icon).or_else(|| registered(app_id).and_then(icon)).or_else(|| running(app_id).into_iter().find_map(icon)))
}

/// See [`crate::display_name`]; `app_id` is normalised and not empty.
pub fn display_name(app_id: &str, hint: NameHint<'_>) -> Option<String> {
    static NAMES: LazyLock<Lookups<(String, Option<String>)>> = LazyLock::new(Lookups::default);
    // Without its folder Windows would look for the file along the search path of libraries, and
    // may find another program of that name.
    let file = hint.exe.filter(|file| Path::new(file).is_absolute())?.to_owned();
    if SHARED_HOSTS.contains(&app_id) {
        return None;
    }
    let (language, current) = (hint.language.map(str::to_owned), hint.name.to_owned());
    NAMES.get((file.clone(), language.clone()), hint.wait, move || better_name(&name(&file, language.as_deref())?, &current))
}

/// See [`crate::prepare`].
pub fn prepare() {
    let _errors = QuietErrors::on();
    listed(|_| None::<()>, |_| false);
}

/// The name of the program `file` for an interface in `language`, the system's when `None`.
fn name(file: &str, language: Option<&str>) -> Option<String> {
    let _errors = QuietErrors::on();
    let company = |file: &str| Version::read(file)?.text("CompanyName", language_id(None)).map(|company| company.text);
    let installed = std::fs::metadata(file).and_then(|file| file.created()).ok();
    let start_menu = listed(
        |entries| start_menu_name(entries.iter().map(|listed| &listed.entry), file, &company),
        |read| installed.is_some_and(|installed| installed > read),
    );
    let description = |language| Version::read(file)?.text("FileDescription", language_id(language));
    let system = description(None);
    let interface = match language {
        Some(own) => {
            prefer_language(own);
            description(language)
        }
        None => system.clone(),
    };
    program_name(start_menu.as_deref(), interface.as_ref(), system.as_ref(), language_id(language))
}

/// A program an application may be.
#[derive(Clone, Debug)]
struct Program {
    /// As the foreground probe names it.
    id: String,
    /// The full path.
    file: String,
    /// The application user model id, when a package brought the program.
    package: Option<String>,
}

impl Program {
    fn new(file: &str, package: Option<String>) -> Option<Self> {
        Some(Self { id: from_exe_path(file)?.app_id, file: file.to_owned(), package })
    }

    fn icon(&self) -> Option<AppIcon> {
        let own = file_icon(&self.file).filter(|icon| !icon.is_blank());
        let sharp = own.as_ref().is_some_and(|icon| icon.width().max(icon.height()) >= SHARP_SIZE);
        let logo = if sharp { None } else { self.package.as_deref().and_then(package_logo).filter(|logo| !logo.is_blank()) };
        logo.or(own)?.into_icon()
    }
}

/// COM on this thread for as long as this lives: shell items need it, and the calling thread may be
/// one of a pool that never had it.
struct Apartment {
    entered: bool,
}

impl Apartment {
    fn enter() -> Result<Self, String> {
        // SAFETY: no pointers; balanced by `drop` on the same thread.
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        match result {
            // S_OK, or S_FALSE where COM was there already: both have to be balanced.
            result if result.is_ok() => Ok(Self { entered: true }),
            // The thread has COM of the other kind, which does as well and is not ours to end.
            RPC_E_CHANGED_MODE => Ok(Self { entered: false }),
            error => Err(format!("CoInitializeEx: {error:?}")),
        }
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.entered {
            // SAFETY: balances the successful `CoInitializeEx` on this thread; every interface was
            // released before, `Apartment` being the first local of its function.
            unsafe { CoUninitialize() };
        }
    }
}

/// While this lives, a drive without a disk fails the call on this thread, where Windows would
/// otherwise ask for the disk in a message box (`SetThreadErrorMode`): a program in the Start menu
/// may be on a drive that is not there now.
struct QuietErrors(Option<THREAD_ERROR_MODE>);

impl QuietErrors {
    fn on() -> Self {
        let mut before = THREAD_ERROR_MODE::default();
        // SAFETY: `before` is a local.
        let set = unsafe { SetThreadErrorMode(SEM_FAILCRITICALERRORS, Some(&raw mut before)) };
        Self(set.is_ok().then_some(before))
    }
}

impl Drop for QuietErrors {
    fn drop(&mut self) {
        if let Some(before) = self.0 {
            // SAFETY: the mode this thread had.
            let _ = unsafe { SetThreadErrorMode(before, None) };
        }
    }
}

/// The text in `units` up to its NUL.
fn text(units: &[u16]) -> String {
    String::from_utf16_lossy(units.split(|unit| *unit == 0).next().unwrap_or_default())
}

/// The process that made `window`; `None` when the window has gone.
fn window_process(window: u64) -> Option<u32> {
    let window = HWND(usize::try_from(window).ok()? as *mut c_void);
    let mut process = 0;
    // SAFETY: any value may be passed as a window; `process` is a local.
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut process)) };
    (process != 0).then_some(process)
}

/// The program `process` runs, and the package it came from.
fn process_program(process: u32) -> Option<Program> {
    // SAFETY: the handle is ours and closed by `Owned`. The access is the least there is, which
    // processes of other users and with more rights grant as well.
    let process: Owned<HANDLE> = unsafe { Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?) };
    let mut path = vec![0u16; MAX_PATH_UNITS];
    let mut length = MAX_PATH_UNITS as u32;
    // SAFETY: a live handle; `length` is the length of `path`.
    unsafe { QueryFullProcessImageNameW(*process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &raw mut length) }.ok()?;
    let mut package = [0u16; APPLICATION_USER_MODEL_ID_MAX_LENGTH as usize];
    let mut length = APPLICATION_USER_MODEL_ID_MAX_LENGTH;
    // SAFETY: a live handle; `length` is the length of `package`, the longest id with its NUL. A
    // process that no package brought answers APPMODEL_ERROR_NO_APPLICATION.
    let packaged = unsafe { GetApplicationUserModelId(*process, &raw mut length, Some(PWSTR(package.as_mut_ptr()))) } == ERROR_SUCCESS;
    Program::new(&text(&path), packaged.then(|| text(&package)))
}

/// The programs of that name that are running.
fn running(app_id: &str) -> Vec<Program> {
    let mut programs: Vec<Program> = Vec::new();
    // SAFETY: a snapshot of the processes, closed by `Owned`.
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else { return programs };
    // SAFETY: the handle is ours.
    let snapshot: Owned<HANDLE> = unsafe { Owned::new(snapshot) };
    let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    // SAFETY: `entry` is a local that says its size.
    let mut more = unsafe { Process32FirstW(*snapshot, &raw mut entry) }.is_ok();
    let mut asked = 0;
    while more && asked < MAX_RUNNING {
        if normalize_app_id(&text(&entry.szExeFile)) == app_id {
            asked += 1;
            // The processes of one application mostly run the same file.
            programs.extend(process_program(entry.th32ProcessID).filter(|p| programs.iter().all(|known| known.file != p.file)));
        }
        // SAFETY: as above.
        more = unsafe { Process32NextW(*snapshot, &raw mut entry) }.is_ok();
    }
    programs
}

/// The program registered under that name in the registry's App Paths, the user's own first.
fn registered(app_id: &str) -> Option<Program> {
    // A backslash would name a key below another one.
    if app_id.contains('\\') {
        return None;
    }
    let key = HSTRING::from(format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{app_id}.exe"));
    let path = |root: HKEY| {
        let mut value = vec![0u16; MAX_PATH_UNITS];
        let mut bytes = (MAX_PATH_UNITS * 2) as u32;
        // SAFETY: `bytes` is the size of `value`. The key's unnamed value, a string, which the
        // function ends with a NUL and whose environment variables it fills in.
        let read = unsafe { RegGetValueW(root, &key, PCWSTR::null(), RRF_RT_REG_SZ, None, Some(value.as_mut_ptr().cast()), Some(&raw mut bytes)) };
        (read == ERROR_SUCCESS).then(|| text(&value))
    };
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().filter_map(path).find_map(|path| {
        let file = program_path(&path).filter(|file| Path::new(file).is_file())?;
        Program::new(file, None)
    })
}

/// An entry of the Start menu, and the application user model id when a package brought it.
struct Listed {
    entry: Entry,
    package: Option<String>,
}

/// What `find` finds among the entries of the Start menu. The list is kept, and read again when
/// nothing is found in it and it is `outdated` by the time it was read.
fn listed<T>(find: impl Fn(&[Listed]) -> Option<T>, outdated: impl Fn(SystemTime) -> bool) -> Option<T> {
    static LIST: Mutex<Option<(SystemTime, Vec<Listed>)>> = Mutex::new(None);
    let mut list = LIST.lock();
    if let Some((read, entries)) = list.as_ref() {
        let found = find(entries);
        if found.is_some() || !outdated(*read) {
            return found;
        }
    }
    let now = SystemTime::now();
    match start_menu() {
        Ok(entries) => find(&list.insert((now, entries)).1),
        Err(error) => {
            // The next lookup tries again.
            tracing::debug!(%error, "the applications of the Start menu cannot be listed");
            None
        }
    }
}

/// The programs with the id `app_id` that the Start menu lists and that are there: an update may
/// have moved one since the list was read.
fn listed_programs(app_id: &str) -> Vec<Program> {
    let find = |entries: &[Listed]| {
        let programs = entries.iter().filter_map(|listed| Program::new(&listed.entry.file, listed.package.clone()));
        let programs: Vec<_> = programs.filter(|program| program.id == app_id && Path::new(&program.file).is_file()).collect();
        (!programs.is_empty()).then_some(programs)
    };
    // A clock that was set back says nothing about the list's age.
    listed(find, |read| read.elapsed().is_ok_and(|age| age >= LISTED_FOR)).unwrap_or_default()
}

/// The entries of the Start menu that start a program: the shell's folder of applications, which
/// holds the shortcuts and the applications of packages. Help pages, web links and the consoles of
/// `mmc.exe` are entries for other files, and web applications name no program in their manifest.
fn start_menu() -> Result<Vec<Listed>, String> {
    let _apartment = Apartment::enter()?;
    // Two properties the SDK does not name. The first is 1 for a shortcut Windows installed; without
    // it Windows' own programs go by their descriptions. Without the second no package is found.
    let (by_windows, package_folder) = (property_key(w!("System.AppUserModel.InstalledBy")), property_key(w!("System.AppUserModel.PackageInstallPath")));
    let explorer = std::env::var_os("SystemRoot").and_then(|windows| Path::new(&windows).join("explorer.exe").into_os_string().into_string().ok());
    // SAFETY: a static folder id; COM is initialised on this thread, here and below.
    let folder: IShellItem = unsafe { SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) }.map_err(|e| e.to_string())?;
    // SAFETY: a live item and a static handler id.
    let entries: IEnumShellItems = unsafe { folder.BindToHandler(None::<&IBindCtx>, &BHID_EnumItems) }.map_err(|e| e.to_string())?;
    let mut programs = Vec::new();
    for _ in 0..MAX_LISTED {
        let mut next = [None];
        // SAFETY: a slice of one, which needs no count of what was written.
        let read = unsafe { entries.Next(&mut next, None) };
        let (Ok(()), [Some(entry)]) = (read, next) else { break };
        let Ok(entry) = entry.cast::<IShellItem2>() else { continue };
        if let Some(target) = property(&entry, &PKEY_Link_TargetParsingPath) {
            let file_explorer = target.eq_ignore_ascii_case(FILE_EXPLORER);
            let file = if file_explorer { explorer.as_deref() } else { program_path(&target) };
            programs.extend(file.map(|file| Listed {
                entry: Entry {
                    name: shown_name(&entry),
                    file: file.to_owned(),
                    arguments: property(&entry, &PKEY_Link_Arguments).unwrap_or_default(),
                    by_windows: file_explorer || by_windows.is_some_and(|key| property(&entry, &key).as_deref() == Some("1")),
                },
                package: None,
            }));
        } else if let Some(key) = package_folder
            && let (Some(folder), Some(id)) = (property(&entry, &key), property(&entry, &PKEY_AppUserModel_ID))
        {
            programs.extend(packaged_program(Path::new(&folder), id, shown_name(&entry)));
        }
    }
    Ok(programs)
}

/// The key of a property by its canonical name, when this Windows has it.
fn property_key(name: PCWSTR) -> Option<PROPERTYKEY> {
    let mut key = PROPERTYKEY::default();
    // SAFETY: a static name; `key` is a local.
    unsafe { PSGetPropertyKeyFromName(name, &raw mut key) }.is_ok().then_some(key)
}

/// The entry `name` for the application `id` whose package is in `folder`.
fn packaged_program(folder: &Path, id: String, name: String) -> Option<Listed> {
    let manifest = read_bounded(&folder.join("AppxManifest.xml"), MAX_MANIFEST)?;
    let manifest = String::from_utf8_lossy(&manifest);
    let application = application_of(&id)?;
    let file = folder.join(executable(&manifest, application)?).into_os_string().into_string().ok()?;
    let arguments = parameters(&manifest, application).unwrap_or_default().to_owned();
    Some(Listed { entry: Entry { name, file, arguments, by_windows: true }, package: Some(id) })
}

/// A text among the properties of an item of the shell.
fn property(item: &IShellItem2, key: &PROPERTYKEY) -> Option<String> {
    // SAFETY: a live item and key; the text is ours to free.
    unsafe { item.GetString(key) }.ok().and_then(owned_text)
}

/// The name the shell shows for an item, empty when it has none.
fn shown_name(item: &IShellItem2) -> String {
    // SAFETY: a live item; the text is ours to free.
    unsafe { item.GetDisplayName(SIGDN_NORMALDISPLAY) }.ok().and_then(owned_text).unwrap_or_default()
}

/// A text the shell allocated for the caller; `None` for an empty one.
fn owned_text(value: PWSTR) -> Option<String> {
    if value.is_null() {
        return None;
    }
    // SAFETY: a text that ends with a NUL.
    let text = unsafe { value.to_string() }.ok();
    // SAFETY: the shell allocated it, and it is not used any more.
    unsafe { CoTaskMemFree(Some(value.as_ptr().cast_const().cast())) };
    text.filter(|text| !text.is_empty())
}

/// The first icon in the program `file`; `None` when it has none. The shell would show its picture
/// of any program instead, so it is not asked for one.
fn file_icon(file: &str) -> Option<Pixels> {
    // In a size it was drawn in: Windows would enlarge a smaller one, or scale a larger one down
    // coarsely.
    let size = match drawn_sizes(file) {
        Some(sizes) => sizes.get(best_size(&sizes)?).map(|(width, height)| *width.max(height))?,
        None => USUAL_SIZE,
    };
    let mut icon = HICON::default();
    // SAFETY: `icon` is a local, freed by `Owned`. The low half of the size is the large icon's.
    // S_FALSE says that the file has no such icon.
    let taken = unsafe { SHDefExtractIconW(&HSTRING::from(file), 0, 0, Some(&raw mut icon), None, size) };
    // SAFETY: the icon is ours; an invalid one is not freed.
    let icon: Owned<HICON> = unsafe { Owned::new(icon) };
    if taken != S_OK || icon.is_invalid() {
        return None;
    }
    let mut parts = ICONINFO::default();
    // SAFETY: a live icon; the two bitmaps are copies and ours to free.
    unsafe { GetIconInfo(*icon, &raw mut parts) }.ok()?;
    // SAFETY: as said; an invalid one is not freed.
    let (mask, colours): (Owned<HBITMAP>, Owned<HBITMAP>) = unsafe { (Owned::new(parts.hbmMask), Owned::new(parts.hbmColor)) };
    // A black and white icon has no colours, and both halves in its mask; none is that old.
    let (width, height, colours) = bitmap(*colours)?;
    let (_, _, mask) = bitmap(*mask).filter(|(w, h, _)| (*w, *h) == (width, height))?;
    Pixels::from_icon(width, height, &colours, &mask)
}

/// The logo of the package's application `id`, as the Start menu shows it.
fn package_logo(id: &str) -> Option<Pixels> {
    // SAFETY: a static folder id; COM is initialised on this thread.
    let item: IShellItem = unsafe { SHCreateItemInKnownFolder(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, &HSTRING::from(id)) }.ok()?;
    let side = i32::try_from(ICON_SIZE).ok()?;
    // SAFETY: a live item; the bitmap is ours to free.
    let logo: Owned<HBITMAP> = unsafe {
        let images: IShellItemImageFactory = item.cast().ok()?;
        Owned::new(images.GetImage(SIZE { cx: side, cy: side }, SIIGBF_ICONONLY).ok()?)
    };
    let (width, height, pixels) = bitmap(*logo)?;
    Pixels::from_bgra(width, height, &pixels)
}

/// The width, the height and the pixels of a bitmap: 32 bits each, blue first, the top row first.
fn bitmap(bitmap: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    struct Dc(HDC);
    impl Drop for Dc {
        fn drop(&mut self) {
            // SAFETY: made below, and nothing is selected into it.
            let _ = unsafe { DeleteDC(self.0) };
        }
    }
    let mut header = BITMAP::default();
    // SAFETY: `header` is a local of the size passed; an invalid bitmap answers 0.
    if unsafe { GetObjectW(bitmap.into(), size_of::<BITMAP>() as i32, Some((&raw mut header).cast())) } == 0 {
        return None;
    }
    let (width, height) = (u32::try_from(header.bmWidth).ok()?, header.bmHeight.unsigned_abs());
    let mut pixels = vec![0u8; pixel_count(width, height)? * 4];
    let mut wanted = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: header.bmWidth,
            // Negative: the top row first.
            biHeight: -i32::try_from(height).ok()?,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: a memory device context, deleted by `Dc`.
    let dc = Dc(unsafe { CreateCompatibleDC(None) });
    // SAFETY: `pixels` holds `height` rows of `width` pixels of 32 bits, which `wanted` describes.
    let rows = unsafe { GetDIBits(dc.0, bitmap, 0, height, Some(pixels.as_mut_ptr().cast()), &raw mut wanted, DIB_RGB_COLORS) };
    (u32::try_from(rows) == Ok(height)).then_some((width, height, pixels))
}

/// The sizes the first icon in `file` was drawn in, none when it has no icon; `None` when they
/// cannot be read.
fn drawn_sizes(file: &str) -> Option<Vec<(u32, u32)>> {
    // The file is mapped, and a page that cannot be read, on a drive that has just gone, would end
    // this process. A disk that is built in does not go.
    let root: HSTRING = file.get(..3)?.into();
    // SAFETY: a root such as `C:\`; anything else is an unknown kind of drive.
    if unsafe { GetDriveTypeW(&root) } != DRIVE_FIXED {
        return None;
    }
    // SAFETY: the file is mapped as data, none of it runs, and `Owned` unmaps it.
    let module: Owned<HMODULE> =
        unsafe { Owned::new(LoadLibraryExW(&HSTRING::from(file), None, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE).ok()?) };
    let mut sizes = Vec::new();
    // SAFETY: the callback is called before this returns, and `sizes` is the local it expects. It
    // stops at the first group, which makes this answer FALSE; without any it does too.
    let _ = unsafe { EnumResourceNamesW(Some(*module), RT_GROUP_ICON, Some(first_group), (&raw mut sizes) as isize) };
    Some(sizes)
}

/// Reads the sizes of the group `name` and stops.
unsafe extern "system" fn first_group(module: HMODULE, kind: PCWSTR, name: PCWSTR, sizes: isize) -> BOOL {
    // SAFETY: the arguments are those of the enumeration in `drawn_sizes`. The resource is part of
    // the mapped module, which outlives this call, and as long as `SizeofResource` says.
    unsafe {
        let resource = FindResourceW(Some(module), name, kind);
        let length = SizeofResource(Some(module), resource) as usize;
        if let Ok(data) = LoadResource(Some(module), resource) {
            let data = LockResource(data).cast::<u8>().cast_const();
            if !data.is_null() && length > 0 {
                *(sizes as *mut Vec<(u32, u32)>) = group_sizes(std::slice::from_raw_parts(data, length));
            }
        }
    }
    false.into()
}

/// The version resource of a program.
struct Version(Vec<u32>);

impl Version {
    /// The resource of `file`, in the language this thread prefers when the language files that
    /// belong to it (`….mui`) have it.
    fn read(file: &str) -> Option<Self> {
        let file = HSTRING::from(file);
        // Not FILE_VER_GET_NEUTRAL: Windows Server 2025 answers that with the file's own English.
        // SAFETY: the handle is ignored and only has to be a valid pointer.
        let bytes = unsafe { GetFileVersionInfoSizeExW(FILE_VER_GET_LOCALISED, &file, &mut 0) };
        if bytes == 0 || bytes > MAX_VERSION {
            return None;
        }
        // 32-bit words: what is inside is aligned to them.
        let mut block = vec![0u32; bytes.div_ceil(4) as usize];
        // SAFETY: `block` is at least `bytes` long.
        unsafe { GetFileVersionInfoExW(FILE_VER_GET_LOCALISED, &file, None, bytes, block.as_mut_ptr().cast()) }.ok()?;
        Some(Self(block))
    }

    /// The text under `key` in `language`, or in the next best one the resource has it in
    /// ([`translation_order`]).
    fn text(&self, key: &str, language: u16) -> Option<Description> {
        // Pairs of a language and a code page; their length is in bytes.
        let translations: Vec<(u16, u16)> = version_value(&self.0, r"\VarFileInfo\Translation", 1)
            .map(|units| units.as_chunks().0.iter().map(|[language, code_page]| (*language, *code_page)).collect())
            .unwrap_or_default();
        translation_order(&translations, language).into_iter().find_map(|(language, code_page)| {
            // A text; its length is in characters.
            let value = version_value(&self.0, &format!(r"\StringFileInfo\{language:04x}{code_page:04x}\{key}"), 2)?;
            Some(Description { text: text(value), language }).filter(|value| !value.text.trim().is_empty())
        })
    }
}

/// Makes this thread, which looks one name up and ends ([`Lookups`]), prefer `language`'s files over
/// those of the user's own language.
fn prefer_language(language: &str) {
    let language = HSTRING::from(language);
    // The files belong to a language of a country; `en` alone finds none, and `en-US` does.
    let mut full = [0u16; MAX_LANGUAGE_UNITS];
    // SAFETY: a language name, and a local with room for the longest.
    let known = unsafe { ResolveLocaleName(&language, Some(&mut full)) } > 1;
    let name = if known { text(&full) } else { language.to_string_lossy() };
    // A list of one, which ends with a second NUL.
    let list: Vec<u16> = name.encode_utf16().chain([0, 0]).collect();
    // SAFETY: `list` lives until the call returns.
    let _ = unsafe { SetThreadPreferredUILanguages(MUI_LANGUAGE_NAME, PCWSTR(list.as_ptr()), None) };
}

/// A value of the version resource `block` as 16-bit units; `unit` is how many bytes its length
/// counts in.
fn version_value<'a>(block: &'a [u32], name: &str, unit: usize) -> Option<&'a [u16]> {
    let (mut value, mut length) = (std::ptr::null_mut::<c_void>(), 0u32);
    // SAFETY: a version resource read by `GetFileVersionInfoExW`; both out-pointers are locals.
    let found = unsafe { VerQueryValueW(block.as_ptr().cast(), &HSTRING::from(name), &raw mut value, &raw mut length) };
    if !found.as_bool() {
        return None;
    }
    // The value is inside the block; the file that says how long it is need not be right.
    let units = (length as usize).checked_mul(unit)? / 2;
    let start = (value as usize).checked_sub(block.as_ptr() as usize).filter(|start| start % 2 == 0)?;
    if start.checked_add(units.checked_mul(2)?)? > size_of_val(block) {
        return None;
    }
    // SAFETY: `units` 16-bit units from `start` are inside `block`, as checked, and aligned.
    Some(unsafe { std::slice::from_raw_parts(value.cast::<u16>().cast_const(), units) })
}

/// The language identifier of an interface language, the user's own when Windows does not know it.
fn language_id(language: Option<&str>) -> u16 {
    // SAFETY: a language name; an unknown one answers 0. The identifier is the low half.
    let known = language.map_or(0, |language| unsafe { LocaleNameToLCID(&HSTRING::from(language), 0) });
    // SAFETY: no arguments.
    if known == 0 { unsafe { GetUserDefaultUILanguage() } } else { (known & 0xffff) as u16 }
}

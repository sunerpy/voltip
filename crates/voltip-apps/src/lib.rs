//! The icon and the name of an application as the system knows them, for the lists that show where
//! a dictation went (docs/dictation.md §18). [`icon`] answers with a PNG of at most
//! [`ICON_SIZE`] pixels on a side, or with the application's own SVG; [`display_name`] with the
//! name people read, where the foreground probe only has a file or a window class.
//!
//! A platform module asks the system: the shell on Windows (`windows.rs`), AppKit on macOS
//! (`macos.rs`), desktop files, icon themes and X11 on Linux (`linux.rs`). What does not depend on
//! the system is in modules of its own and is tested on every host: [`pixels`], [`svg`],
//! [`desktop_entry`], [`icon_theme`], [`programs`], [`names`] and [`kept`].
//!
//! Everything read here was written by other programs, so every size is bounded and nothing is
//! ever started. Nothing is stored or sent either: what becomes of an icon is the caller's.

use std::time::Duration;

pub mod desktop_entry;
pub mod icon_theme;
pub mod kept;
pub mod names;
pub mod pixels;
pub mod programs;
pub mod svg;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(target_os = "linux")]
use self::linux as system;
#[cfg(target_os = "macos")]
use self::macos as system;
#[cfg(target_os = "windows")]
use self::windows as system;

/// The side of an icon in pixels: twice the size it is drawn at, for a dense display.
pub const ICON_SIZE: u32 = 64;
/// The largest PNG [`icon`] answers with.
pub const MAX_PNG_BYTES: usize = 64 * 1024;
/// The largest SVG [`icon`] answers with.
pub const MAX_SVG_BYTES: usize = 256 * 1024;

/// How an icon's bytes are encoded.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum IconFormat {
    Png,
    Svg,
}

impl IconFormat {
    /// The media type for a `data:` address.
    pub const fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Svg => "image/svg+xml",
        }
    }
}

/// An application's icon as an image file the webview draws.
#[derive(Clone, PartialEq, Eq)]
pub struct AppIcon {
    pub format: IconFormat,
    pub bytes: Vec<u8>,
}

impl std::fmt::Debug for AppIcon {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AppIcon({:?}, {} bytes)", self.format, self.bytes.len())
    }
}

/// The icon of the application `app_id`, which is what `voltip_platform::foreground` reports.
/// `window` is what the probe reported with it (Windows: the window handle, Linux: the X11 window,
/// macOS: the process id) while the application was in front, or `None` to look the application up
/// by its id alone. A window that has gone, or belongs to another application by now, is not used.
///
/// Blocks for as long as the system takes, so call it on a thread of its own, never on the one that
/// draws. `Ok(None)`: the application has no icon of its own, or none was found.
pub fn icon(app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
    let id = voltip_platform::foreground::normalize_app_id(app_id);
    if id.is_empty() {
        return Ok(None);
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return system::icon(&id, window);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
        Ok(None)
    }
}

/// What the caller of [`display_name`] knows about the application.
#[derive(Clone, Copy, Debug)]
pub struct NameHint<'a> {
    /// The name the probe has: the image's file name without `.exe`, or the X11 window class.
    pub name: &'a str,
    /// Windows: the full path of the process's image. Without it there is no better name there.
    pub exe: Option<&'a str>,
    /// The interface language (`zh-CN`, `en`, `zh-TW`); the system's when `None`.
    pub language: Option<&'a str>,
    /// How long to wait for a name that was not found before: [`names::NAME_WAIT`] at most in the
    /// foreground probe, less what it took to find the application.
    pub wait: Duration,
}

impl Default for NameHint<'_> {
    fn default() -> Self {
        Self { name: "", exe: None, language: None, wait: names::NAME_WAIT }
    }
}

/// The name people know the application by, when the system tells a better one than
/// [`NameHint::name`]: the name in the Start menu or the description in the image's version resource
/// on Windows, the `Name` of the desktop file on Linux. macOS already answers the probe with that
/// name.
///
/// Fast enough for the foreground probe: a name found before is there at once, and a new one is
/// waited for [`NameHint::wait`] at most; `None` then, and the name the next time.
pub fn display_name(app_id: &str, hint: NameHint<'_>) -> Option<String> {
    let id = voltip_platform::foreground::normalize_app_id(app_id);
    if id.is_empty() {
        return None;
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return system::display_name(&id, hint);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = hint;
        None
    }
}

/// Reads what the first lookups would wait for: the desktop files on Linux, the Start menu on
/// Windows. Blocks; call it once on a background thread when the application starts.
pub fn prepare() {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    system::prepare();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_icon_says_what_it_is_and_not_what_is_in_it() {
        assert_eq!((IconFormat::Png.mime(), IconFormat::Svg.mime()), ("image/png", "image/svg+xml"));
        let icon = AppIcon { format: IconFormat::Svg, bytes: b"<svg/>".to_vec() };
        assert_eq!(format!("{icon:?}"), "AppIcon(Svg, 6 bytes)");
    }

    #[test]
    fn an_application_that_is_not_installed_has_neither_icon_nor_name() {
        prepare();
        let id = "voltip-no-such-application";
        assert_eq!(icon(id, None), Ok(None));
        assert_eq!(display_name(id, NameHint { name: id, exe: Some(id), language: Some("zh-CN"), ..NameHint::default() }), None);
    }

    /// Windows looks for a version resource along the search path of libraries: `notepad.exe` alone
    /// is found in the system's folder, whichever program of that name was meant.
    #[test]
    #[cfg(windows)]
    fn regression_a_file_name_without_its_folder_is_no_program() {
        prepare();
        for exe in ["notepad.exe", r"System32\notepad.exe", r"\Windows\System32\notepad.exe", "C:notepad.exe"] {
            // A name that is found late is there the next time.
            for _ in 0..10 {
                assert_eq!(display_name("notepad", NameHint { name: "notepad", exe: Some(exe), language: Some("en"), ..NameHint::default() }), None, "{exe}");
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    #[test]
    fn no_id_is_no_application() {
        for id in ["", "  ", ".exe"] {
            assert_eq!(icon(id, None), Ok(None), "{id:?}");
            assert_eq!(display_name(id, NameHint::default()), None, "{id:?}");
        }
    }
}

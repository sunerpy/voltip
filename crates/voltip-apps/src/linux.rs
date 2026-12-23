//! Linux: the desktop file an application installed gives its icon and its name; an application
//! without one is asked through its window, whose `_NET_WM_ICON` (Extended Window Manager Hints,
//! <https://specifications.freedesktop.org/wm-spec/latest/ar01s05.html>) is an array of pictures.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use parking_lot::Mutex;
use voltip_platform::foreground::from_wm_class;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt as _, GetPropertyReply, Window};
use x11rb::rust_connection::RustConnection;

use crate::desktop_entry::{Entry, Index, pairs, read_bounded};
use crate::icon_theme::Themes;
use crate::names::{Lookups, NAME_WAIT, better_name, desktop_locales};
use crate::pixels::{Pixels, best_size, pixel_count};
use crate::{AppIcon, NameHint};

/// Pictures of one `_NET_WM_ICON` looked at.
const MAX_PICTURES: usize = 32;
/// Longest `WM_CLASS` read, in 32-bit units (1 KiB).
const CLASS_UNITS: u32 = 256;
/// The largest settings file read for the name of the icon theme.
const MAX_SETTINGS: u64 = 256 * 1024;

/// See [`crate::icon`]; `app_id` is normalised and not empty.
pub fn icon(app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
    if let Some(icon) = desktop_icon(&index(), &|name| std::env::var_os(name), app_id) {
        return Ok(Some(icon));
    }
    let Some(window) = window.and_then(|w| Window::try_from(w).ok()).filter(|w| *w != x11rb::NONE) else { return Ok(None) };
    // Without a display (pure Wayland) there was no window either.
    if std::env::var_os("DISPLAY").is_none_or(|d| d.is_empty()) {
        return Ok(None);
    }
    Ok(window_icon(app_id, window)?.and_then(Pixels::into_icon))
}

/// See [`crate::display_name`]; `app_id` is normalised and not empty.
pub fn display_name(app_id: &str, hint: NameHint<'_>) -> Option<String> {
    static NAMES: LazyLock<Lookups<(String, String, Vec<String>)>> = LazyLock::new(Lookups::default);
    let locales = hint.language.map(desktop_locales).unwrap_or_else(|| desktop_locales(&messages_locale(&|name| std::env::var_os(name))));
    let (id, current) = (app_id.to_owned(), hint.name.to_owned());
    NAMES.get((id.clone(), current.clone(), locales.clone()), NAME_WAIT, move || better_name(&desktop_name(&index(), &locales, &id)?, &current))
}

/// The icon the application's desktop file names, from the icon themes.
fn desktop_icon(index: &Index, environment: Environment<'_>, app_id: &str) -> Option<AppIcon> {
    let name = index.find(app_id)?.icon.as_deref()?;
    Themes::load(icon_directories(environment), &chosen_themes(environment)).icon(name)
}

/// The `Name` in the application's desktop file.
fn desktop_name(index: &Index, locales: &[String], app_id: &str) -> Option<String> {
    Entry::read(&index.find(app_id)?.file)?.name(locales).map(str::to_owned)
}

/// See [`crate::prepare`].
pub fn prepare() {
    index();
}

/// The desktop files, read once and again when an application was installed or removed.
fn index() -> Arc<Index> {
    static INDEX: Mutex<Option<Arc<Index>>> = Mutex::new(None);
    let mut index = INDEX.lock();
    if let Some(index) = index.as_ref().filter(|index| index.is_current()) {
        return index.clone();
    }
    let fresh = Arc::new(Index::build(&data_directories(&|name| std::env::var_os(name))));
    *index = Some(fresh.clone());
    fresh
}

type Environment<'a> = &'a dyn Fn(&str) -> Option<OsString>;

/// The locale of messages: `LC_ALL`, `LC_MESSAGES`, `LANG`, the first that is set (POSIX).
fn messages_locale(environment: Environment<'_>) -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().filter_map(|name| environment(name)?.into_string().ok()).find(|v| !v.is_empty()).unwrap_or_default()
}

/// The absolute paths in a list like `XDG_DATA_DIRS`: a relative one is invalid and ignored (XDG
/// Base Directory Specification).
fn absolute(list: Option<OsString>) -> Vec<PathBuf> {
    list.map(|list| std::env::split_paths(&list).filter(|p| p.is_absolute()).collect()).unwrap_or_default()
}

fn home(environment: Environment<'_>) -> Option<PathBuf> {
    environment("HOME").map(PathBuf::from).filter(|p| p.is_absolute())
}

/// The data directories, the user's first: `XDG_DATA_HOME`, `XDG_DATA_DIRS` or their defaults, then
/// the places distributions, Flatpak and Snap export applications to, which a session that was not
/// started through them does not list.
fn data_directories(environment: Environment<'_>) -> Vec<PathBuf> {
    let home = home(environment);
    let below = |path: &str| home.as_ref().map(|home| home.join(path));
    let mut own = absolute(environment("XDG_DATA_HOME"));
    if own.is_empty() {
        own.extend(below(".local/share"));
    }
    let known = ["/usr/local/share", "/usr/share", "/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"];
    let mut directories: Vec<PathBuf> = Vec::new();
    let all = own.into_iter().chain(absolute(environment("XDG_DATA_DIRS"))).chain(below(".local/share/flatpak/exports/share"));
    for directory in all.chain(known.map(PathBuf::from)) {
        // Without the slash some systems put at the end.
        let directory: PathBuf = directory.components().collect();
        if !directories.contains(&directory) {
            directories.push(directory);
        }
    }
    directories
}

/// The directories of icons, in the specification's order: `~/.icons`, `icons` in the data
/// directories, `/usr/share/pixmaps`.
fn icon_directories(environment: Environment<'_>) -> Vec<PathBuf> {
    let old = home(environment).map(|home| home.join(".icons"));
    let data = data_directories(environment).into_iter().map(|data| data.join("icons"));
    old.into_iter().chain(data).chain([PathBuf::from("/usr/share/pixmaps")]).collect()
}

/// The icon theme the user chose, as far as files tell: GTK's `settings.ini` and KDE's `kdeglobals`,
/// the running desktop's first. (GNOME keeps its choice in a database of its own; what it is there
/// makes no difference to the icons applications install, which are in `hicolor`.)
fn chosen_themes(environment: Environment<'_>) -> Vec<String> {
    let config = absolute(environment("XDG_CONFIG_HOME")).into_iter().next().or_else(|| home(environment).map(|home| home.join(".config")));
    let kde = environment("XDG_CURRENT_DESKTOP").is_some_and(|d| d.to_string_lossy().split(':').any(|d| d.eq_ignore_ascii_case("kde")));
    let mut themes: Vec<String> = Vec::new();
    for root in config.into_iter().chain([PathBuf::from("/etc")]) {
        let gtk = ["gtk-4.0", "gtk-3.0"].map(|version| setting(&root.join(version).join("settings.ini"), "Settings", "gtk-icon-theme-name"));
        let own = setting(&root.join("kdeglobals"), "Icons", "Theme");
        let found: Vec<String> = if kde { own.into_iter().chain(gtk.into_iter().flatten()).collect() } else { gtk.into_iter().flatten().chain(own).collect() };
        themes.extend(found);
    }
    themes
}

/// `key` of the group `[group]` in a settings file.
fn setting(file: &Path, group: &str, key: &str) -> Option<String> {
    let bytes = read_bounded(file, MAX_SETTINGS)?;
    let text = String::from_utf8_lossy(&bytes);
    pairs(&text, group).find(|(k, _)| *k == key).map(|(_, value)| value.trim_matches('"').to_owned()).filter(|v| !v.is_empty())
}

fn x_err(e: impl std::fmt::Display) -> String {
    format!("x11: {e}")
}

/// The picture of `window`'s `_NET_WM_ICON` that suits best; `None` when the window has none, has
/// gone, or is no longer one of `app_id`'s (the server gives the number of a closed window to
/// another one).
fn window_icon(app_id: &str, window: Window) -> Result<Option<Pixels>, String> {
    let (connection, _) = x11rb::connect(None).map_err(x_err)?;
    let connection = Server(connection);
    let Some(class) = connection.property(window, AtomEnum::WM_CLASS.into(), AtomEnum::STRING.into(), 0, CLASS_UNITS)? else { return Ok(None) };
    if from_wm_class(&class.value).is_none_or(|identity| identity.app_id != app_id) {
        return Ok(None);
    }
    let icon = connection.0.intern_atom(false, b"_NET_WM_ICON").map_err(x_err)?.reply().map_err(x_err)?.atom;
    // Pictures one after the other, each a width, a height and its pixels. Only the sizes are read
    // first: all the pictures together can be megabytes.
    let mut pictures = Vec::new();
    let mut at = 0u32;
    while pictures.len() < MAX_PICTURES {
        let [Some(width), Some(height)] = connection.words(window, icon, at, 2)?.map(|w| [w.first().copied(), w.get(1).copied()]).unwrap_or_default() else {
            break;
        };
        // A size that makes no sense: where the next picture begins is unknown.
        let Some(count) = pixel_count(width, height) else { break };
        pictures.push((at + 2, width, height));
        let Some(next) = u32::try_from(count).ok().and_then(|count| at.checked_add(2)?.checked_add(count)) else { break };
        at = next;
    }
    let sizes: Vec<(u32, u32)> = pictures.iter().map(|(_, width, height)| (*width, *height)).collect();
    let Some((start, width, height)) = best_size(&sizes).and_then(|best| pictures.get(best).copied()) else { return Ok(None) };
    let words = connection.words(window, icon, start, width * height)?.unwrap_or_default();
    // Fewer pixels than the size says are no picture.
    Ok(Pixels::from_argb_words(width, height, &words))
}

/// The connection to the X server.
struct Server(RustConnection);

impl Server {
    /// Part of a window's property, counted in 32-bit units; `None` when the window has no such
    /// property, or is gone.
    fn property(&self, window: Window, property: Atom, kind: Atom, start: u32, units: u32) -> Result<Option<GetPropertyReply>, String> {
        match self.0.get_property(false, window, property, kind, start, units).map_err(x_err)?.reply() {
            Ok(reply) => Ok((reply.format != 0).then_some(reply)),
            // BadWindow (it was closed) and BadValue (it is shorter by now than its start says).
            Err(x11rb::errors::ReplyError::X11Error(_)) => Ok(None),
            Err(error) => Err(x_err(error)),
        }
    }

    /// The same as 32-bit words; a property of another width is none.
    fn words(&self, window: Window, property: Atom, start: u32, units: u32) -> Result<Option<Vec<u32>>, String> {
        let reply = self.property(window, property, AtomEnum::CARDINAL.into(), start, units)?;
        Ok(reply.and_then(|reply| reply.value32().map(Iterator::collect)))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use std::fs;

    use super::*;

    fn environment(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> + use<> {
        let pairs: Vec<(String, OsString)> = pairs.iter().map(|(name, value)| ((*name).to_owned(), OsString::from(value))).collect();
        move |name| pairs.iter().find(|(n, _)| n == name).map(|(_, value)| value.clone())
    }

    fn paths(list: &[PathBuf]) -> Vec<&str> {
        list.iter().map(|p| p.to_str().unwrap()).collect()
    }

    #[test]
    fn data_directories_follow_the_environment_and_add_what_flatpak_and_snap_export() {
        let exported =
            ["/home/me/.local/share/flatpak/exports/share", "/usr/local/share", "/usr/share", "/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"];
        let plain = environment(&[("HOME", "/home/me")]);
        assert_eq!(paths(&data_directories(&plain)), [&["/home/me/.local/share"], &exported[..]].concat());
        let set =
            environment(&[("HOME", "/home/me"), ("XDG_DATA_HOME", "/data"), ("XDG_DATA_DIRS", "/usr/share/xfce4:relative::/usr/share/:/usr/local/share")]);
        assert_eq!(
            paths(&data_directories(&set)),
            [
                "/data",
                "/usr/share/xfce4",
                "/usr/share",
                "/usr/local/share",
                "/home/me/.local/share/flatpak/exports/share",
                "/var/lib/flatpak/exports/share",
                "/var/lib/snapd/desktop"
            ],
            "each once, a relative path never"
        );
        assert_eq!(paths(&data_directories(&environment(&[]))), &exported[1..], "no home directory");
        let icons = icon_directories(&plain);
        assert_eq!((paths(&icons)[0], *paths(&icons).last().unwrap()), ("/home/me/.icons", "/usr/share/pixmaps"));
        assert!(paths(&icons).contains(&"/usr/share/icons"));
    }

    /// From the id of a window to the picture and the name, in directories of the user's own.
    #[test]
    fn a_desktop_file_leads_to_the_icon_and_the_name() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join("data");
        let icons = data.join("icons/hicolor/64x64/apps");
        fs::create_dir_all(data.join("applications")).unwrap();
        fs::create_dir_all(&icons).unwrap();
        fs::write(
            data.join("applications/org.example.Editor.desktop"),
            "[Desktop Entry]\nType=Application\nName=Example Editor\nName[zh_CN]=示例编辑器\nIcon=org.example.Editor\nStartupWMClass=ExampleEditor\nExec=editor %U\n",
        )
        .unwrap();
        fs::write(data.join("icons/hicolor/index.theme"), "[Icon Theme]\nName=Hicolor\nDirectories=64x64/apps\n[64x64/apps]\nSize=64\nType=Fixed\n").unwrap();
        fs::write(icons.join("org.example.Editor.png"), Pixels::new(64, 64, [1, 2, 3, 255].repeat(64 * 64)).unwrap().encode_png().unwrap()).unwrap();
        let environment = environment(&[("HOME", home.path().to_str().unwrap()), ("XDG_DATA_HOME", data.to_str().unwrap())]);
        let index = Index::build(&data_directories(&environment));
        for id in ["exampleeditor", "org.example.editor", "editor"] {
            let icon = desktop_icon(&index, &environment, id).unwrap_or_else(|| panic!("{id}"));
            assert_eq!(Pixels::decode_png(&icon.bytes).unwrap().at(0, 0), [1, 2, 3, 255], "{id}");
            assert_eq!(desktop_name(&index, &desktop_locales("zh-CN"), id).as_deref(), Some("示例编辑器"), "{id}");
            assert_eq!(desktop_name(&index, &desktop_locales("en"), id).as_deref(), Some("Example Editor"), "{id}");
        }
        assert_eq!(desktop_icon(&index, &environment, "voltip-no-such-application"), None);
        assert_eq!(desktop_name(&index, &[], "voltip-no-such-application"), None);
    }

    #[test]
    fn the_locale_of_messages_is_the_first_that_is_set() {
        for (set, want) in [
            (&[("LANG", "en_US.UTF-8"), ("LC_ALL", ""), ("LC_MESSAGES", "zh_CN.UTF-8")][..], "zh_CN.UTF-8"),
            (&[("LANG", "en_US.UTF-8"), ("LC_ALL", "de_DE")], "de_DE"),
            (&[], ""),
        ] {
            assert_eq!(messages_locale(&environment(set)), want);
        }
    }

    #[test]
    fn the_icon_theme_comes_from_the_running_desktops_settings() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join(".config");
        fs::create_dir_all(config.join("gtk-3.0")).unwrap();
        fs::write(config.join("gtk-3.0/settings.ini"), "[Settings]\ngtk-icon-theme-name = \"Papirus\"\n").unwrap();
        fs::write(config.join("kdeglobals"), "[General]\nTheme=no\n[Icons]\nTheme=breeze-dark\n").unwrap();
        let home = home.path().to_str().unwrap();
        let own = |desktop: &str| chosen_themes(&environment(&[("HOME", home), ("XDG_CURRENT_DESKTOP", desktop)])).into_iter().take(2).collect::<Vec<_>>();
        assert_eq!(own("XFCE"), ["Papirus", "breeze-dark"]);
        assert_eq!(own("KDE"), ["breeze-dark", "Papirus"]);
        let moved = environment(&[("HOME", "/nowhere"), ("XDG_CONFIG_HOME", config.to_str().unwrap())]);
        assert_eq!(chosen_themes(&moved)[0], "Papirus");
    }
}

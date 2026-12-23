//! The desktop files of a Linux system (Desktop Entry Specification,
//! <https://specifications.freedesktop.org/desktop-entry-spec/latest/>): what one says about its
//! application, and an [`Index`] of all of them that finds the one a window belongs to. They come
//! from other programs: every file, directory and count is bounded, and `Exec` is not even read.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use voltip_platform::foreground::normalize_app_id;

/// The largest desktop file read. Every string of a file comes in up to a hundred languages.
const MAX_FILE: u64 = 256 * 1024;
/// Desktop files indexed.
const MAX_FILES: usize = 4096;
/// Directory entries looked at, in all the directories together.
const MAX_ENTRIES: usize = 20_000;
/// How deep the directories below `applications` are read.
const MAX_DEPTH: usize = 4;

/// The text of a file of another program: `None` when it is not an ordinary file (reading a pipe
/// would wait for ever), when it is larger than `limit`, or cannot be read.
pub(crate) fn read_bounded(file: &Path, limit: u64) -> Option<Vec<u8>> {
    if !fs::metadata(file).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    // One byte over the limit, so that a file that has grown since shows.
    fs::File::open(file).ok()?.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

/// The `key=value` pairs of the group `[group]` in a desktop-style file, with the space around `=`
/// dropped. Comments, other groups and lines that are neither are skipped.
pub(crate) fn pairs<'a>(text: &'a str, group: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> {
    let mut inside = false;
    text.lines().filter_map(move |line| {
        let line = line.trim();
        if let Some(header) = line.strip_prefix('[') {
            inside = header.strip_suffix(']') == Some(group);
            return None;
        }
        let (key, value) = line.split_once('=').filter(|_| inside && !line.starts_with('#'))?;
        Some((key.trim_end(), value.trim_start()))
    })
}

/// A value with its escapes (`\s`, `\n`, `\t`, `\r`, `\\`) replaced; any other backslash stays.
fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            other => {
                out.push('\\');
                out.extend(other);
            }
        }
    }
    out
}

/// What a desktop file says about an application.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Entry {
    /// `Icon`: the absolute path of a file, or a name in the icon themes.
    pub icon: Option<String>,
    /// `StartupWMClass`: the class or instance its windows have.
    pub wm_class: Option<String>,
    /// `Hidden=true`: the user removed the application the system's directories still have.
    pub hidden: bool,
    /// `NoDisplay=true`: not in the menus, like the entry that opens an application's links.
    pub no_display: bool,
    /// `Name`, and `Name[…]` by its locale.
    name: Option<String>,
    names: HashMap<String, String>,
}

impl Entry {
    /// The `[Desktop Entry]` group of an application's desktop file; `None` for the other types
    /// (a link, a directory) and for a file without the group. Of a key that occurs twice, the
    /// first counts.
    pub fn parse(text: &str) -> Option<Self> {
        let mut entry = Self::default();
        let mut kind = None;
        let first = |slot: &mut Option<String>, value: &str| {
            if slot.is_none() && !value.is_empty() {
                *slot = Some(unescape(value));
            }
        };
        for (key, value) in pairs(text, "Desktop Entry") {
            match key {
                "Type" => kind = kind.or(Some(value)),
                "Icon" => first(&mut entry.icon, value),
                "StartupWMClass" => first(&mut entry.wm_class, value),
                "Hidden" => entry.hidden |= value == "true",
                "NoDisplay" => entry.no_display |= value == "true",
                "Name" => first(&mut entry.name, value),
                _ => {
                    if let Some(locale) = key.strip_prefix("Name[").and_then(|k| k.strip_suffix(']')) {
                        entry.names.entry(locale.to_owned()).or_insert_with(|| unescape(value));
                    }
                }
            }
        }
        (kind == Some("Application")).then_some(entry)
    }

    /// The desktop file `file`, read as [`Entry::parse`] does. Text that is not UTF-8 is read with
    /// its bad bytes replaced: the names in the other languages may still be good.
    pub fn read(file: &Path) -> Option<Self> {
        Self::parse(&String::from_utf8_lossy(&read_bounded(file, MAX_FILE)?))
    }

    /// The application's name in the first of `locales` it has one for, or else its `Name`.
    pub fn name(&self, locales: &[String]) -> Option<&str> {
        locales.iter().find_map(|locale| self.names.get(locale)).or(self.name.as_ref()).map(String::as_str)
    }
}

/// An application in the [`Index`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct App {
    /// Its desktop file.
    pub file: PathBuf,
    /// The file's `Icon`.
    pub icon: Option<String>,
    /// The file's name without `.desktop`, normalised like an application id.
    id: String,
    /// `StartupWMClass`, normalised likewise.
    wm_class: Option<String>,
    no_display: bool,
}

impl App {
    /// The last part of a reverse-DNS name (`org.gnome.nautilus` → `nautilus`), which is what the
    /// windows of such an application are often called; `None` for a name of fewer than three parts.
    fn short_id(&self) -> Option<&str> {
        last_part(&self.id)
    }
}

/// The last part of a name with at least three (`org.gnome.nautilus`).
fn last_part(id: &str) -> Option<&str> {
    let (rest, last) = id.rsplit_once('.')?;
    (rest.contains('.') && !last.is_empty()).then_some(last)
}

/// The applications of the desktop files under a list of data directories, and the directories as
/// they were when they were read.
#[derive(Debug, Default)]
pub struct Index {
    apps: Vec<App>,
    directories: Vec<(PathBuf, Option<SystemTime>)>,
}

fn modified(directory: &Path) -> Option<SystemTime> {
    fs::metadata(directory).and_then(|m| m.modified()).ok()
}

impl Index {
    /// Reads the desktop files under `applications` in each of `data_dirs`, best directory first.
    /// A file in an earlier directory replaces the one with the same desktop file id (its path
    /// below `applications` with `-` for `/`) in a later one, also when all it says is `Hidden`.
    pub fn build(data_dirs: &[PathBuf]) -> Self {
        let mut index = Self::default();
        let mut walk = Walk { left: MAX_ENTRIES, seen: HashSet::new(), files: Vec::new() };
        for data in data_dirs {
            walk.directory(&data.join("applications"), "", 0, &mut index.directories);
        }
        let mut ids = HashSet::new();
        for (id, file) in walk.files {
            if ids.contains(&id) {
                continue;
            }
            let Some(entry) = Entry::read(&file) else { continue };
            if !entry.hidden {
                index.apps.push(App {
                    file,
                    icon: entry.icon,
                    id: normalize_app_id(&id),
                    wm_class: entry.wm_class.map(|class| normalize_app_id(&class)),
                    no_display: entry.no_display,
                });
            }
            ids.insert(id);
        }
        index
    }

    /// No application was installed or removed since: the directories have not changed.
    pub fn is_current(&self) -> bool {
        self.directories.iter().all(|(directory, then)| modified(directory) == *then)
    }

    /// The application whose windows have the id `app_id` (normalised, as the foreground probe
    /// reports it: an X11 window's class). What the file says about its windows
    /// (`StartupWMClass`) comes first, then the file's own name, then the last part of a
    /// reverse-DNS name on either side, as long as one application only has it. Among equals, one
    /// that is in the menus wins, then the order of the directories.
    pub fn find(&self, app_id: &str) -> Option<&App> {
        if app_id.is_empty() {
            return None;
        }
        let best = |matches: &dyn Fn(&App) -> bool| self.apps.iter().filter(|app| matches(app)).min_by_key(|app| app.no_display);
        let short = |matches: &dyn Fn(&App) -> bool| {
            let ids: HashSet<&str> = self.apps.iter().filter(|app| matches(app)).map(|app| app.id.as_str()).collect();
            if ids.len() == 1 { best(matches) } else { None }
        };
        best(&|app| app.wm_class.as_deref() == Some(app_id))
            .or_else(|| best(&|app| app.id == app_id))
            .or_else(|| short(&|app| app.short_id() == Some(app_id)))
            .or_else(|| last_part(app_id).and_then(|last| short(&|app| app.id == last)))
    }
}

/// The walk over the `applications` directories.
struct Walk {
    left: usize,
    /// Directories already read, by their real path: a link back up must not be followed again.
    seen: HashSet<PathBuf>,
    /// Desktop file ids and paths, in the order they count.
    files: Vec<(String, PathBuf)>,
}

impl Walk {
    fn directory(&mut self, directory: &Path, prefix: &str, depth: usize, read: &mut Vec<(PathBuf, Option<SystemTime>)>) {
        // The time first: a file added while the directory is read then shows as a change.
        let changed = modified(directory);
        if depth == 0 || changed.is_some() {
            read.push((directory.to_owned(), changed));
        }
        let Ok(real) = fs::canonicalize(directory) else { return };
        if !self.seen.insert(real) {
            return;
        }
        let Ok(entries) = fs::read_dir(directory) else { return };
        let mut below = Vec::new();
        for entry in entries.flatten() {
            if self.left == 0 {
                tracing::debug!(directory = %directory.display(), "too many desktop files; the rest is not read");
                return;
            }
            self.left -= 1;
            // A name that is not UTF-8 cannot be a desktop file id.
            let Ok(name) = entry.file_name().into_string() else { continue };
            below.push((name, entry.path()));
        }
        // The order of a directory is not defined; the names make it the same every time.
        below.sort();
        for (name, file) in below {
            if let Some(stem) = name.strip_suffix(".desktop") {
                if self.files.len() < MAX_FILES {
                    self.files.push((format!("{prefix}{stem}"), file));
                }
            } else if depth < MAX_DEPTH && file.is_dir() {
                self.directory(&file, &format!("{prefix}{name}-"), depth + 1, read);
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    const CODE: &str = "# comment\n[Desktop Entry]\nType=Application\nName=Visual Studio Code\nName[zh_CN]=代码编辑器\nName[zh]=编辑器\n\
        Icon = vscode\nStartupWMClass=Code\nExec=/usr/bin/code %F\n\n[Desktop Action new-window]\nName=New Window\nIcon=other\n";

    #[test]
    fn a_desktop_file_says_what_its_application_is() {
        let entry = Entry::parse(CODE).unwrap();
        assert_eq!((entry.icon.as_deref(), entry.wm_class.as_deref()), (Some("vscode"), Some("Code")), "not the action's");
        assert!(!entry.hidden && !entry.no_display);
        let name = |locales: &[&str]| entry.name(&locales.iter().map(|&l| l.to_owned()).collect::<Vec<_>>()).map(str::to_owned);
        assert_eq!(name(&["zh_CN", "zh"]).as_deref(), Some("代码编辑器"));
        assert_eq!(name(&["zh_TW", "zh"]).as_deref(), Some("编辑器"));
        assert_eq!(name(&["de"]).as_deref(), Some("Visual Studio Code"));
        assert_eq!(name(&[]).as_deref(), Some("Visual Studio Code"));
    }

    #[test]
    fn escapes_and_repeated_keys_follow_the_specification() {
        let entry = Entry::parse("[Desktop Entry]\nType=Application\nName=a\\sb\\\\c\\qd\\\nName=second\nNoDisplay=true\nHidden=false\nIcon=\n").unwrap();
        assert_eq!(entry.name(&[]), Some("a b\\c\\qd\\"));
        assert!(entry.no_display && !entry.hidden);
        assert_eq!(entry.icon, None, "an empty value is no icon");
        assert_eq!(unescape("\\n\\t\\r"), "\n\t\r");
    }

    #[test]
    fn what_is_not_an_applications_desktop_file_is_nothing() {
        for text in [
            "",
            "[Desktop Entry]\nName=x\n",
            "[Desktop Entry]\nType=Link\nName=x\nURL=https://example.org\n",
            "Type=Application\nName=x\n",
            "[Desktop Entry\nType=Application\n",
            "[Other]\nType=Application\n",
            "\u{0}\u{1}=\n[]\n=\n[[[]]]\n",
        ] {
            assert_eq!(Entry::parse(text), None, "{text:?}");
        }
        let entry = Entry::parse("[Desktop Entry]\nType=Application\n=\nName[=x\nName[]=y\n===\nIcon\n[\n").unwrap();
        assert_eq!((entry.name(&[]), &entry.icon), (None, &None), "broken lines are skipped");
    }

    struct Tree(tempfile::TempDir);

    impl Tree {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }

        fn at(&self, file: &str) -> PathBuf {
            self.0.path().join(file)
        }

        fn write(&self, file: &str, text: &str) {
            let file = self.at(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }

        fn app(&self, file: &str, name: &str, more: &str) {
            self.write(file, &format!("[Desktop Entry]\nType=Application\nName={name}\nIcon={name}-icon\n{more}\n"));
        }

        fn index(&self, data: &[&str]) -> Index {
            Index::build(&data.iter().map(|d| self.at(d)).collect::<Vec<_>>())
        }
    }

    fn icon<'a>(index: &'a Index, id: &str) -> Option<&'a str> {
        index.find(id).and_then(|app| app.icon.as_deref())
    }

    #[test]
    fn a_window_finds_its_desktop_file() {
        let tree = Tree::new();
        tree.app("sys/applications/code.desktop", "code", "StartupWMClass=Code");
        tree.app("sys/applications/code-url-handler.desktop", "handler", "StartupWMClass=Code\nNoDisplay=true");
        tree.app("sys/applications/org.gnome.Nautilus.desktop", "files", "");
        tree.app("sys/applications/kde/konsole.desktop", "konsole", "");
        tree.app("sys/applications/gimp.desktop", "gimp", "StartupWMClass=gimp-3.0");
        tree.app("sys/applications/com.example.Same.desktop", "same1", "");
        tree.app("sys/applications/org.example.Same.desktop", "same2", "");
        let index = tree.index(&["sys", "missing"]);
        assert_eq!(icon(&index, "code"), Some("code-icon"), "StartupWMClass, and the entry the menus show");
        assert_eq!(icon(&index, "gimp-3.0"), Some("gimp-icon"));
        assert_eq!(icon(&index, "gimp"), Some("gimp-icon"), "the file's name");
        assert_eq!(icon(&index, "org.gnome.nautilus"), Some("files-icon"));
        assert_eq!(icon(&index, "nautilus"), Some("files-icon"), "the last part of a reverse-DNS file name");
        assert_eq!(icon(&index, "org.gimp.gimp"), Some("gimp-icon"), "the last part of a reverse-DNS class");
        assert_eq!(icon(&index, "kde-konsole"), Some("konsole-icon"), "a directory below is part of the id");
        assert_eq!(icon(&index, "same"), None, "two applications end in it");
        for id in ["", "unknown", "example.same", "."] {
            assert_eq!(icon(&index, id), None, "{id:?}");
        }
        assert_eq!(index.find("code").unwrap().file, tree.at("sys/applications/code.desktop"));
    }

    #[test]
    fn the_users_directory_goes_before_the_systems() {
        let tree = Tree::new();
        tree.app("sys/applications/chat.desktop", "system", "");
        tree.app("sys/applications/gone.desktop", "gone", "StartupWMClass=gone");
        tree.app("sys/applications/broken.desktop", "works", "");
        tree.app("home/applications/chat.desktop", "own", "");
        tree.app("home/applications/gone.desktop", "gone", "Hidden=true");
        tree.write("home/applications/broken.desktop", "not a desktop file");
        let index = tree.index(&["home", "sys"]);
        assert_eq!(icon(&index, "chat"), Some("own-icon"));
        assert_eq!(icon(&index, "gone"), None, "removed by the user");
        assert_eq!(icon(&index, "broken"), Some("works-icon"), "a file that says nothing hides nothing");
    }

    #[test]
    fn an_installed_application_makes_the_index_old() {
        let tree = Tree::new();
        tree.app("sys/applications/a.desktop", "a", "");
        tree.app("sys/applications/sub/b.desktop", "b", "");
        let index = tree.index(&["sys", "later"]);
        assert!(index.is_current());
        tree.app("later/applications/c.desktop", "c", "");
        assert!(!index.is_current(), "a directory that was not there");
        let index = tree.index(&["sys", "later"]);
        assert!(index.is_current());
        let past = SystemTime::UNIX_EPOCH;
        let below = index.directories.iter().map(|(d, _)| d.clone()).find(|d| d.ends_with("sub")).unwrap();
        let old = Index { directories: vec![(below, Some(past))], ..Index::default() };
        assert!(!old.is_current(), "a directory below changed");
    }

    #[cfg(unix)]
    #[test]
    fn links_in_a_circle_and_pipes_are_not_followed() {
        let tree = Tree::new();
        tree.app("sys/applications/a.desktop", "a", "");
        std::os::unix::fs::symlink(tree.at("sys/applications"), tree.at("sys/applications/loop")).unwrap();
        std::os::unix::fs::symlink(tree.at("nowhere"), tree.at("sys/applications/dead.desktop")).unwrap();
        let made = std::process::Command::new("mkfifo").arg(tree.at("sys/applications/pipe.desktop")).status().unwrap();
        assert!(made.success());
        let index = tree.index(&["sys", "sys"]);
        assert_eq!(index.apps.len(), 1, "{:?}", index.apps);
        assert_eq!(icon(&index, "a"), Some("a-icon"));
    }

    #[test]
    fn large_and_deep_directories_are_bounded() {
        let tree = Tree::new();
        let deep = format!("sys/applications/{}deep.desktop", "d/".repeat(MAX_DEPTH + 1));
        tree.app(&deep, "deep", "");
        tree.write("sys/applications/huge.desktop", &format!("[Desktop Entry]\nType=Application\nName={}\n", "x".repeat(MAX_FILE as usize)));
        tree.app("sys/applications/ok.desktop", "ok", "");
        let index = tree.index(&["sys"]);
        assert_eq!(index.apps.len(), 1);
        assert_eq!(icon(&index, "ok"), Some("ok-icon"));
        assert!(read_bounded(&tree.at("sys/applications/ok.desktop"), 3).is_none());
        assert!(read_bounded(&tree.at("sys/applications"), 3).is_none(), "a directory");
        let mut walk = Walk { left: 1, seen: HashSet::new(), files: Vec::new() };
        walk.directory(&tree.at("sys/applications"), "", 0, &mut Vec::new());
        assert!(walk.files.len() <= 1 && walk.left == 0);
    }
}

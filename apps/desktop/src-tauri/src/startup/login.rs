//! Current-user registration. The operating system, not a copied preferences file, is the
//! source of truth. Never take over another launcher's file or Run value.
use std::path::Path;

use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Login {
    Off,
    Visible,
    Hidden,
    Disabled,
    Stale,
    Conflict,
    #[default]
    Unavailable,
}

impl Login {
    pub(super) const fn requested(enabled: bool, hidden: bool) -> Self {
        match (enabled, hidden) {
            (false, _) => Self::Off,
            (true, false) => Self::Visible,
            (true, true) => Self::Hidden,
        }
    }
}

#[cfg(any(target_os = "linux", windows, test))]
fn command(path: &Path, hidden: bool, windows: bool) -> Result<String, ()> {
    let target = path.to_str().ok_or(())?;
    if target.is_empty() || target.chars().any(char::is_control) {
        return Err(());
    }
    let mut quoted = String::from("\"");
    for c in target.chars() {
        if windows {
            if c == '"' {
                return Err(());
            }
        } else {
            // Desktop Entry §7: string escaping happens before the Exec argument is unquoted.
            // A percent sign that isn't a field code is doubled.
            match c {
                '\\' => {
                    quoted.push_str(r"\\\\");
                    continue;
                }
                '"' | '$' | '\u{60}' => quoted.push_str(r"\\"),
                '%' => quoted.push('%'),
                _ => {}
            }
        }
        quoted.push(c);
    }
    quoted.push_str("\" --login-start");
    if hidden {
        quoted.push_str(" --start-hidden");
    }
    if windows && quoted.encode_utf16().count() > 260 {
        return Err(());
    }
    Ok(quoted)
}

#[cfg(any(target_os = "linux", windows, test))]
fn status(path: &Path, existing: &str, disabled: bool, windows: bool) -> Result<Login, ()> {
    let current = if existing == command(path, false, windows)? {
        Login::Visible
    } else if existing == command(path, true, windows)? {
        Login::Hidden
    } else {
        let Some(old) = existing.strip_suffix(" --start-hidden").unwrap_or(existing).strip_suffix("\" --login-start").and_then(|s| s.strip_prefix('"')) else {
            return Ok(Login::Conflict);
        };
        // XDG also checks a private owner marker. A Run value has no such marker,
        // so recognise a move only for the same executable, with no extra arguments.
        if windows {
            let same_program = old
                .rsplit_once(['\\', '/'])
                .zip(path.to_str().and_then(|s| s.rsplit_once(['\\', '/'])))
                .is_some_and(|((_, old_name), (_, name))| old_name.eq_ignore_ascii_case(name));
            if !same_program || old.contains('"') || old.chars().any(char::is_control) {
                return Ok(Login::Conflict);
            }
        }
        Login::Stale
    };
    Ok(if disabled { Login::Disabled } else { current })
}

#[cfg(target_os = "linux")]
mod xdg {
    use std::fs;
    use std::io::{ErrorKind, Write as _};
    use std::path::{Path, PathBuf};

    use super::{Login, command, status};

    const OWNER: &str = "X-Voltip-Login=true";

    pub(super) fn file() -> Result<PathBuf, ()> {
        let dirs = directories::BaseDirs::new().ok_or(())?;
        Ok(dirs.config_dir().join("autostart/dev.voltip.desktop.desktop"))
    }

    pub(super) fn read(file: &Path, exe: &Path) -> Result<Login, ()> {
        match fs::symlink_metadata(file) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Login::Off),
            Ok(meta) if !meta.is_file() || meta.len() > 64 * 1024 => return Ok(Login::Conflict),
            Err(_) => return Err(()),
            _ => {}
        }
        let data = fs::read_to_string(file).map_err(|_| ())?;
        let mut entry = false;
        let mut ours = false;
        let mut disabled = false;
        let mut exec = None;
        for line in data.lines().map(str::trim) {
            if line.starts_with('[') {
                entry = line == "[Desktop Entry]";
            }
            if !entry {
                continue;
            }
            if line == OWNER {
                ours = true;
            }
            if matches!(line, "Hidden=true" | "X-GNOME-Autostart-enabled=false") {
                disabled = true;
            }
            if let Some(value) = line.strip_prefix("Exec=") {
                if exec.is_some() {
                    return Ok(Login::Conflict);
                }
                exec = Some(value);
            }
        }
        if !ours {
            return Ok(Login::Conflict);
        }
        status(exe, exec.unwrap_or_default(), disabled, false)
    }

    pub(super) fn set(file: &Path, exe: &Path, enabled: bool, hidden: bool) -> Result<(), ()> {
        let before = read(file, exe)?;
        if before == Login::Conflict {
            return Err(());
        }
        if before == Login::requested(enabled, hidden) {
            return Ok(());
        }
        if enabled {
            let exec = command(exe, hidden, false)?;
            let dir = file.parent().ok_or(())?;
            fs::create_dir_all(dir).map_err(|_| ())?;
            let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| ())?;
            writeln!(tmp, "[Desktop Entry]\nType=Application\nName=Voltip\nExec={exec}\nTerminal=false\n{OWNER}").map_err(|_| ())?;
            tmp.as_file().sync_all().map_err(|_| ())?;
            if before == Login::Off {
                tmp.persist_noclobber(file).map_err(|_| ())?;
            } else {
                tmp.persist(file).map_err(|_| ())?;
            }
        } else {
            fs::remove_file(file).map_err(|_| ())?;
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
pub(super) fn access(exe: &Path, change: Option<(bool, bool)>) -> Result<Login, ()> {
    let file = xdg::file()?;
    if let Some((enabled, hidden)) = change {
        xdg::set(&file, exe, enabled, hidden)?;
    }
    xdg::read(&file, exe)
}

#[cfg(windows)]
pub(super) fn access(exe: &Path, change: Option<(bool, bool)>) -> Result<Login, ()> {
    use windows_registry::CURRENT_USER;
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVAL: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const NAME: &str = "Voltip";
    let read = || {
        let line = match CURRENT_USER.open(RUN).and_then(|key| key.get_string(NAME)) {
            Ok(line) => line,
            Err(e) if e.code().0 as u32 == 0x8007_0002 => return Ok(Login::Off),
            Err(_) => return Err(()),
        };
        // Windows owns this metadata. A known disabled marker is informational only.
        let approval = CURRENT_USER.open(APPROVAL).and_then(|key| key.get_bytes(NAME)).ok();
        status(exe, &line, matches!(approval.as_deref().and_then(|v| v.first()), Some(3 | 7)), true)
    };
    let before = read()?;
    let Some((enabled, hidden)) = change else { return Ok(before) };
    if before == Login::Conflict {
        return Err(());
    }
    if before == Login::requested(enabled, hidden) {
        return Ok(before);
    }
    if enabled {
        let line = command(exe, hidden, true)?;
        CURRENT_USER.create(RUN).and_then(|key| key.set_string(NAME, line)).map_err(|_| ())?;
    } else {
        CURRENT_USER.options().write().open(RUN).and_then(|key| key.remove_value(NAME)).map_err(|_| ())?;
    }
    read()
}

#[cfg(not(any(target_os = "linux", windows)))]
pub(super) fn access(_: &Path, _: Option<(bool, bool)>) -> Result<Login, ()> {
    Err(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// A different program can use the same Run value name *and* switch. Its value must
    /// remain untouched when the user enables or removes Voltip's login item.
    #[test]
    fn regression_an_unrelated_windows_login_command_is_not_a_moved_copy() {
        let exe = Path::new(r"C:\Apps\Voltip\voltip-desktop.exe");
        for value in [r#""C:\Another\helper.exe" --login-start"#, r#""C:\Tool.exe" "voltip-desktop.exe" --login-start --start-hidden"#] {
            assert_eq!(status(exe, value, false, true), Ok(Login::Conflict));
        }
        assert_eq!(status(exe, r#""D:\Old\Voltip-Desktop.exe" --login-start"#, false, true), Ok(Login::Stale));
    }

    #[test]
    fn run_command_quotes_the_executable_and_respects_the_windows_limit() {
        let exe = Path::new(r"C:\Program Files\Voltip\voltip-desktop.exe");
        let cmd = command(exe, true, true).unwrap();
        assert_eq!(cmd, r#""C:\Program Files\Voltip\voltip-desktop.exe" --login-start --start-hidden"#);
        assert_eq!(status(exe, &cmd, true, true), Ok(Login::Disabled));
        assert_eq!(status(exe, &cmd, false, true), Ok(Login::Hidden));
        assert_eq!(status(exe, "another.exe", false, true), Ok(Login::Conflict));
        for p in ["\n", "", "\"", &"x".repeat(250)] {
            assert!(command(Path::new(p), false, true).is_err());
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn regression_login_entry_roundtrips_special_paths_and_does_not_replace_someone_elses_launcher() {
        // No startup preference in 0.3.3. Exercise the real writer in a private XDG tree.
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("autostart/voltip.desktop");
        let exe = Path::new("/tmp/a b/100% $x \"a\\b.AppImage");
        assert_eq!(xdg::read(&file, exe), Ok(Login::Off));
        for hidden in [false, true, true] {
            xdg::set(&file, exe, true, hidden).unwrap();
            assert_eq!(xdg::read(&file, exe), Ok(Login::requested(true, hidden)));
            let body = std::fs::read_to_string(&file).unwrap();
            assert!(body.contains(r#"Exec="/tmp/a b/100%% \\$x \\"a\\\\b.AppImage" --login-start"#));
            assert_eq!(xdg::read(&file, Path::new("/other")), Ok(Login::Stale));
        }
        std::fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(b"Hidden=true\n").unwrap();
        assert_eq!(xdg::read(&file, exe), Ok(Login::Disabled));
        xdg::set(&file, exe, false, false).unwrap();
        assert_eq!(xdg::read(&file, exe), Ok(Login::Off));
        assert!(xdg::set(&file, Path::new("/tmp/\nExec=bad"), true, false).is_err());
        assert!(!file.exists());
        let other = "[Desktop Entry]\nExec=other\n";
        std::fs::write(&file, other).unwrap();
        assert_eq!(xdg::read(&file, exe), Ok(Login::Conflict));
        for yes in [true, false] {
            assert!(xdg::set(&file, exe, yes, false).is_err());
        }
        assert_eq!(std::fs::read_to_string(&file).unwrap(), other);
        use std::io::Write as _;
    }
}

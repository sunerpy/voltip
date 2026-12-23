//! What the registrations and files of Windows programs say, read as text and bytes: the path a
//! registration names ([`program_path`]), the program an application of a package runs
//! ([`executable`]) and the sizes a program's icon was drawn in ([`group_sizes`]).
//!
//! The Start menu lists a packaged application by its application user model id
//! (`Microsoft.WindowsTerminal_8wekyb3d8bbwe!App`), and only the package's manifest
//! (`AppxManifest.xml`) ties that to `WindowsTerminal.exe`, the name the foreground probe reports.

/// The full path of a program in a registration such as the registry's App Paths, which may quote
/// it. `None` for anything else: a relative path, a folder of the shell (`::{…}`), a document.
pub fn program_path(registered: &str) -> Option<&str> {
    let path = registered.trim();
    let path = path.strip_prefix('"').and_then(|p| p.strip_suffix('"')).unwrap_or(path).trim();
    let bytes = path.as_bytes();
    let drive = bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && bytes[1..3] == *b":\\";
    let program = bytes.len() > 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".exe");
    ((drive || path.starts_with(r"\\")) && program && !path.contains('"')).then_some(path)
}

/// The sizes in an icon group (the resource `RT_GROUP_ICON`): a header of three 16-bit words, the
/// last of them the number of icons, then 14 bytes for each, which begin with its width and its
/// height; 0 means 256 (`NEWHEADER`, `RESDIR` and `ICONRESDIR` in Windows' documentation). A group
/// that is cut short gives the sizes it has.
pub fn group_sizes(group: &[u8]) -> Vec<(u32, u32)> {
    let [_, _, _, _, low, high, icons @ ..] = group else { return Vec::new() };
    let side = |byte: u8| if byte == 0 { 256 } else { u32::from(byte) };
    icons.as_chunks::<14>().0.iter().take(usize::from(u16::from_le_bytes([*low, *high]))).map(|icon| (side(icon[0]), side(icon[1]))).collect()
}

/// The largest manifest read.
pub const MAX_MANIFEST: u64 = 1024 * 1024;

/// The application's id in its package: the part of an application user model id after the `!`.
pub fn application_of(aumid: &str) -> Option<&str> {
    aumid.split_once('!').map(|(_, application)| application).filter(|a| !a.is_empty())
}

/// The `Executable` of `<Application Id="application" …>` in a package's manifest: a path below
/// the package. `None` when the manifest names no program for it (a web application), and for text
/// that is not such a manifest.
pub fn executable<'a>(manifest: &'a str, application: &str) -> Option<&'a str> {
    let mut rest = manifest;
    while let Some(at) = rest.find("<Application") {
        rest = &rest[at + "<Application".len()..];
        // `<Applications>` and `<ApplicationId>` are other elements.
        if !rest.starts_with(char::is_whitespace) {
            continue;
        }
        let (attributes, after) = attributes(rest);
        let value = |name: &str| attributes.iter().find(|(key, _)| *key == name).map(|(_, value)| *value);
        if value("Id") == Some(application) {
            return value("Executable").filter(|path| !path.is_empty());
        }
        rest = after;
    }
    None
}

/// The attributes at the start of `tag`, up to the end of the element's tag, and what follows it.
fn attributes(tag: &str) -> (Vec<(&str, &str)>, &str) {
    let mut found = Vec::new();
    let mut rest = tag;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() || rest.starts_with(['>', '/']) {
            return (found, rest);
        }
        let Some((name, after)) = rest.split_once('=') else { return (found, "") };
        let after = after.trim_start();
        let Some(quote) = after.chars().next().filter(|c| matches!(c, '"' | '\'')) else { return (found, after) };
        let Some((value, next)) = after[1..].split_once(quote) else { return (found, "") };
        found.push((name.trim_end(), value));
        rest = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#"<?xml version="1.0"?><Package><Identity Name="x"/><Applications>
        <Application Id="First" Executable="first.exe"><uap:VisualElements DisplayName="a > b"/>
          <uap3:Extension Category="windows.appExecutionAlias" Executable="alias.exe"/></Application>
        <Application
            uap10:Parameters='--id="App"'
            Executable = "app/Main.exe"
            Id = 'App' EntryPoint="Windows.FullTrustApplication"></Application>
        <Application Id="Web" uap10:HostId="PWA"/>
        </Applications></Package>"#;

    #[test]
    fn a_registration_names_a_program_by_its_full_path() {
        for (registered, want) in [
            (r"C:\Program Files\Slack\slack.exe", Some(r"C:\Program Files\Slack\slack.exe")),
            (r#" "D:\tools\Code - Insiders.EXE" "#, Some(r"D:\tools\Code - Insiders.EXE")),
            (r"\\server\share\微信.exe", Some(r"\\server\share\微信.exe")),
            (r"::{52205FD8-5DFB-447D-801A-D0B52F2E83E1}", None),
            (r"slack.exe", None),
            (r"C:slack.exe", None),
            (r"C:\Program Files\Slack\readme.txt", None),
            (r#""C:\a.exe" "C:\b.exe""#, None),
            (r#""C:\a.exe"#, None),
            ("https://example.com/x.exe", None),
            ("é.exe", None),
            (r"\\", None),
            ("\"", None),
            ("", None),
        ] {
            assert_eq!(program_path(registered), want, "{registered:?}");
        }
    }

    #[test]
    fn an_icon_group_lists_the_sizes_it_was_drawn_in() {
        let entry = |width: u8, height: u8| [&[width, height][..], &[0; 12]].concat();
        let group = |count: u16, entries: &[Vec<u8>]| [&[0, 0, 1, 0][..], &count.to_le_bytes(), &entries.concat()].concat();
        let entries = [entry(0, 0), entry(48, 48), entry(16, 32)];
        assert_eq!(group_sizes(&group(3, &entries)), [(256, 256), (48, 48), (16, 32)]);
        assert_eq!(group_sizes(&group(1, &entries)), [(256, 256)], "as many as it says");
        assert_eq!(group_sizes(&group(u16::MAX, &entries)).len(), 3, "and no more than there are");
        let whole = group(3, &entries);
        for cut in 0..whole.len() {
            assert_eq!(group_sizes(&whole[..cut]).len(), cut.saturating_sub(6) / 14, "{cut} bytes");
        }
    }

    #[test]
    fn a_manifest_names_the_program_of_an_application() {
        assert_eq!(executable(MANIFEST, "First"), Some("first.exe"));
        assert_eq!(executable(MANIFEST, "App"), Some("app/Main.exe"));
        assert_eq!(executable(MANIFEST, "Web"), None, "a web application runs in the browser");
        assert_eq!(executable(MANIFEST, "Other"), None);
        assert_eq!(application_of("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"), Some("App"));
        for id in ["Chrome", "x!", ""] {
            assert_eq!(application_of(id), None, "{id:?}");
        }
    }

    #[test]
    fn a_damaged_manifest_names_nothing() {
        for text in [
            "",
            "<Application",
            "<Application ",
            "<Application Id",
            "<Application Id=",
            "<Application Id=App Executable=x>",
            "<Application Id=\"App",
            "<Application Id=\"App\"",
            "<Application Id=\"App\" Executable=\"x.exe",
            "<Applications Id=\"App\" Executable=\"x.exe\">",
            "<Application Id=\"App\" Executable=\"\">",
        ] {
            assert_eq!(executable(text, "App"), None, "{text:?}");
        }
        for cut in 0..MANIFEST.len() {
            if let Some(text) = MANIFEST.get(..cut) {
                let _ = executable(text, "Web");
            }
        }
    }
}

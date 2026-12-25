//! What the registrations and files of Windows programs say, read as text and bytes: the path a
//! registration names ([`program_path`]), the program an application of a package runs
//! ([`executable`]), the sizes a program's icon was drawn in ([`group_sizes`]), and what the Start
//! menu calls a program ([`start_menu_name`]).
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
    attribute(manifest, application, |name| name == "Executable")
}

/// What `<Application Id="application" …>` is started with (`uap10:Parameters`; the prefix is the
/// manifest's own choice): a package can list one program several times, a page of it each.
pub fn parameters<'a>(manifest: &'a str, application: &str) -> Option<&'a str> {
    attribute(manifest, application, |name| name.rsplit(':').next() == Some("Parameters"))
}

/// The first attribute of `<Application Id="application" …>` whose name is `wanted` and that says
/// something.
fn attribute<'a>(manifest: &'a str, application: &str, wanted: impl Fn(&str) -> bool) -> Option<&'a str> {
    let mut rest = manifest;
    while let Some(at) = rest.find("<Application") {
        rest = &rest[at + "<Application".len()..];
        // `<Applications>` and `<ApplicationId>` are other elements.
        if !rest.starts_with(char::is_whitespace) {
            continue;
        }
        let (attributes, after) = attributes(rest);
        let value = |wanted: &dyn Fn(&str) -> bool| attributes.iter().find(|(key, _)| wanted(key)).map(|(_, value)| *value);
        if value(&|name| name == "Id") == Some(application) {
            return value(&wanted).filter(|value| !value.is_empty());
        }
        rest = after;
    }
    None
}

/// An entry of the Start menu that starts a program.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// As the Start menu shows it.
    pub name: String,
    /// The full path of the program.
    pub file: String,
    /// What the program is started with, empty for nothing.
    pub arguments: String,
    /// Windows made the entry: a shortcut of its own, or the application of a package.
    pub by_windows: bool,
}

impl Entry {
    /// Whether the entry is one for its program, and not for something the program does or opens.
    fn stands_for_program(&self) -> bool {
        // Other programs put shortcuts to `cmd.exe` or `explorer.exe` in the Start menu that open a
        // folder of theirs: the name is that folder's.
        let foreign = !self.by_windows && self.file.get(1..).is_some_and(|path| lower(path).starts_with(r":\windows\"));
        only_origin(&self.arguments) && !foreign && !is_uninstaller(&self.file)
    }
}

/// Whether `arguments` say no more than that the program is started from the Start menu:
/// `--scene=startmenu`, `--source-shortcut-location=start-menu`, `-StartType:StartMenu`, or nothing.
/// Anything else may start a web application in a browser, a safe mode, a page or a document.
fn only_origin(arguments: &str) -> bool {
    arguments.split_whitespace().all(|argument| {
        let value = argument.strip_prefix(['-', '/']).and_then(|switch| switch.split_once(['=', ':'])).map(|(_, value)| value);
        value.is_some_and(|value| value.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).eq("startmenu".chars()))
    })
}

/// Whether the program `file` removes another one: `unins000.exe`, `Uninstall.exe`, `卸载….exe`.
/// The name of its entry is often no more than that word.
fn is_uninstaller(file: &str) -> bool {
    let file = lower(file);
    let name = file.rsplit('\\').next().unwrap_or_default();
    name.starts_with("unins") || name.contains("卸载") || name.contains("解除安裝")
}

/// `path` for comparing: Windows does not tell cases apart, and a manifest may use slashes.
fn lower(path: &str) -> String {
    path.replace('/', r"\").to_lowercase()
}

/// `path` ([`lower`]) without what an update changes in it: every version of at least three numbers
/// is a `*`, as in `app-126.8.18` or the folder of a package. Two numbers are not enough, because
/// `Blender 4.1` and `Blender 4.2` are installed side by side. Packages can be on any drive.
fn place(path: &str) -> String {
    if path.starts_with(r"\\") {
        // The numbers may be the address of a computer.
        return path.to_owned();
    }
    let mut rest = path.split_once(r"\windowsapps\").map_or(path, |(_, package)| package);
    let mut place = String::with_capacity(rest.len());
    while let Some(at) = rest.find(|c: char| c.is_ascii_digit()) {
        let (before, number) = rest.split_at(at);
        let (number, after) = number.split_at(number.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(number.len()));
        place.push_str(before);
        place.push_str(if number.split('.').filter(|part| !part.is_empty()).count() >= 3 { "*" } else { number });
        rest = after;
    }
    place.push_str(rest);
    place
}

/// Whether `launcher` has the file name of `program` and is in a folder above it (both [`lower`]).
fn is_above(launcher: &str, program: &str) -> bool {
    let (Some((above, launcher)), Some((folder, program))) = (launcher.rsplit_once('\\'), program.rsplit_once('\\')) else { return false };
    launcher == program && folder.strip_prefix(above).is_some_and(|below| below.starts_with('\\'))
}

/// What the Start menu calls the program `file`; `company` answers with the company in a program's
/// version resource. `None` when no entry stands for the program, or entries with different names.
///
/// The entry is one that starts this very file; else one that starts it in another version, which an
/// update leaves in the folder beside, when its name has no number in it; else a launcher: a program
/// of the same file name and the same company in a folder above. The company and the product alone are no evidence, and a launcher with
/// a name of its own is not recognised: every program of Office has them in common.
pub fn start_menu_name<'a>(entries: impl Iterator<Item = &'a Entry> + Clone, file: &str, company: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let path = lower(file);
    let version = place(&path);
    let company = |file: &str| company(file).map(|company| company.trim().to_lowercase()).filter(|company| !company.is_empty());
    let launches = |entry: &Entry| is_above(&lower(&entry.file), &path) && company(&entry.file).is_some_and(|its| company(file) == Some(its));
    // A number in the name may be that of the version the entry is for.
    let another_version = |entry: &Entry| place(&lower(&entry.file)) == version && !entry.name.contains(|c: char| c.is_ascii_digit());
    let evidence: [&dyn Fn(&Entry) -> bool; 3] = [&|entry| lower(&entry.file) == path, &another_version, &launches];
    for is_the_program in evidence {
        let mut names = entries.clone().filter(|entry| entry.stands_for_program() && is_the_program(entry)).map(|entry| entry.name.trim());
        if let Some(name) = names.next() {
            return names.all(|other| other == name).then(|| name.to_owned());
        }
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
    fn a_manifest_says_what_an_application_is_started_with() {
        assert_eq!(parameters(MANIFEST, "App"), Some("--id=\"App\""));
        assert_eq!(parameters(MANIFEST, "First"), None, "an extension's are not the application's");
        assert_eq!(parameters(MANIFEST, "Other"), None);
    }

    fn entry(name: &str, file: &str, arguments: &str) -> Entry {
        Entry { name: name.into(), file: file.into(), arguments: arguments.into(), by_windows: false }
    }

    fn by_windows(name: &str, file: &str, arguments: &str) -> Entry {
        Entry { by_windows: true, ..entry(name, file, arguments) }
    }

    const TERMINAL: &str = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
    const CHATGPT: &str = r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe";

    /// Entries of a Windows Server 2025 in Chinese, as its Start menu lists them.
    fn entries() -> Vec<Entry> {
        const ORIGIN: &str = "--source-shortcut-location=start-menu";
        let office = |file: &str| format!(r"C:\Program Files\Microsoft Office\root\Office16\{file}");
        let system = |file: &str| format!(r"C:\Windows\system32\{file}");
        vec![
            entry("Google Chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe", ORIGIN),
            entry("Microsoft Edge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", ORIGIN),
            entry("飞书", r"D:\software\Feishu\Feishu.exe", ""),
            entry("微信", r"D:\software\Weixin\Weixin.exe", "--scene=startmenu"),
            entry("企业微信", r"D:\software\WXWork\WXWork.exe", ""),
            entry("UU远程", r"D:\software\uuyc\GameViewer\GameViewer.exe", ""),
            entry("坚果云", r"C:\Program Files\Nutstore\Nutstore.exe", ""),
            entry("Figma", r"C:\Users\a\AppData\Local\Figma\app-126.8.18\Figma.exe", ""),
            entry("欧路词典 eudic", r"D:\software\eudic\eudic.exe", ""),
            entry("学习记录管理器", r"D:\software\eudic\eudic.exe", "StudyMng"),
            entry("WPS Office", r"D:\software\WPS Office\ksolaunch.exe", "/prometheus /fromksolaunch /from=startmenu"),
            entry("Word", &office("WINWORD.EXE"), ""),
            entry("Excel", &office("EXCEL.EXE"), ""),
            entry("OneNote", &office("ONENOTE.EXE"), ""),
            entry("Sticky Notes (new)", &office("ONENOTE.EXE"), "/memoryWindow start"),
            entry("Uninstall Telegram", r"D:\software\Telegram Desktop\unins000.exe", ""),
            entry("卸载", r"D:\software\SogouInput\16.10.0.6125\Uninstall\Uninstall.exe", ""),
            entry("卸载微信开发者工具", r"D:\software\微信web开发者工具\卸载微信开发者工具.exe", ""),
            by_windows("记事本", &system("notepad.exe"), ""),
            by_windows("远程桌面连接", &system("mstsc.exe"), ""),
            by_windows("Command Prompt", &system("cmd.exe"), ""),
            entry("Developer Command Prompt for VS 2022", &system("cmd.exe"), r#"/k "D:\VS\VsDevCmd.bat""#),
            entry("Perl (command line)", r"C:\Windows\SysWOW64\cmd.exe", ""),
            by_windows("Task Manager", &system("taskmgr.exe"), "/7"),
            entry("NVIDIA RTX Desktop Manager", r"C:\Windows\System32\rundll32.exe", r#""C:\Program Files\NVIDIA Corporation\nview\nvwdmcpl.dll", nViewMain"#),
            entry("Uninstall CMake", r"C:\Windows\SysWOW64\msiexec.exe", "/x {DF9D7290-4411-4C78-A247-DD1E35A0C913}"),
            by_windows("文件资源管理器", r"C:\Windows\explorer.exe", ""),
            entry("Windows Software Development Kit", r"C:\Windows\explorer.exe", r#""C:\Program Files (x86)\Windows Kits\10\""#),
            // The shortcut an earlier version left, and the package's two applications.
            entry("ChatGPT", r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe", ""),
            by_windows("ChatGPT", r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app/ChatGPT.exe", ""),
            by_windows("Skydive", r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\app/ChatGPT.exe", "--open-skydive"),
            by_windows("Terminal", TERMINAL, ""),
        ]
    }

    /// The companies in the version resources of those programs.
    fn company(file: &str) -> Option<String> {
        let known = [
            (r"D:\software\Feishu\", "Beijing Feishu Technology Co., Ltd."),
            (r"D:\software\uuyc\", "NetEase"),
            (r"C:\Program Files\Nutstore\", "Shanghai YiJing Network Ltd."),
            (r"C:\Program Files\Microsoft Office\", "Microsoft Corporation"),
            (r"C:\Windows\", "Microsoft Corporation"),
        ];
        known.iter().find(|(folder, _)| file.starts_with(folder)).map(|(_, company)| (*company).to_owned())
    }

    fn named(entries: &[Entry], file: &str) -> Option<String> {
        start_menu_name(entries.iter(), file, &company)
    }

    #[test]
    fn a_program_is_called_as_the_start_menu_calls_it() {
        let entries = entries();
        for (file, want) in [
            (r"D:\software\WXWork\WXWork.exe", "企业微信"),
            (r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE", "Word"),
            (r"C:\Windows\System32\notepad.exe", "记事本"),
            (r"C:\WINDOWS\System32\mstsc.exe", "远程桌面连接"),
            (r"C:\Windows\Explorer.EXE", "文件资源管理器"),
            (TERMINAL, "Terminal"),
            // A switch that only says where the program was started from does not change what it is.
            (r"D:\software\Weixin\Weixin.exe", "微信"),
            (r"C:\Program Files\Google\Chrome\Application\chrome.exe", "Google Chrome"),
            (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", "Microsoft Edge"),
            // Beside an entry that starts the program itself, those that start a part of it.
            (r"D:\software\eudic\eudic.exe", "欧路词典 eudic"),
            (r"C:\Program Files\Microsoft Office\root\Office16\ONENOTE.EXE", "OneNote"),
            (CHATGPT, "ChatGPT"),
        ] {
            assert_eq!(named(&entries, file).as_deref(), Some(want), "{file}");
        }
    }

    #[test]
    fn an_entry_that_starts_something_else_names_no_program() {
        let entries = entries();
        for (file, why) in [
            (r"C:\Windows\System32\rundll32.exe", "a library's panel"),
            (r"C:\Windows\SysWOW64\msiexec.exe", "a product to uninstall"),
            (r"C:\Windows\System32\taskmgr.exe", "a page of it"),
            (r"C:\Windows\SysWOW64\cmd.exe", "another program's folder"),
            (r"D:\software\WPS Office\ksolaunch.exe", "a mode of it"),
            (r"D:\software\Telegram Desktop\unins000.exe", "an uninstaller"),
            (r"D:\software\SogouInput\16.10.0.6125\Uninstall\Uninstall.exe", "an uninstaller"),
            (r"D:\software\微信web开发者工具\卸载微信开发者工具.exe", "an uninstaller"),
            (r"C:\Tools\portable.exe", "no entry"),
        ] {
            assert_eq!(named(&entries, file), None, "{file}: {why}");
        }
        let chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe";
        for arguments in [
            "--profile-directory=Default --app-id=jemdehdnplkaiifpldocpdbgomlfgfla",
            "--app=https://example.com/startmenu",
            "--incognito",
            "--incognito --from=startmenu",
            "startmenu",
            "--startmenu",
            r#""C:\start menu""#,
        ] {
            assert_eq!(named(&[entry("Mail", chrome, arguments)], chrome), None, "{arguments}");
        }
        for arguments in ["", "  ", "-StartType:StartMenu", "/from=startmenu --scene=start_menu"] {
            assert_eq!(named(&[entry("Chrome", chrome, arguments)], chrome).as_deref(), Some("Chrome"), "{arguments:?}");
        }
    }

    #[test]
    fn a_program_with_entries_of_several_names_gets_none_of_them() {
        let file = r"D:\tools\suite.exe";
        let twice = [entry("Suite", file, ""), entry("Suite", file, "")];
        assert_eq!(named(&twice, file).as_deref(), Some("Suite"), "the user's and everybody's");
        let several = [entry("Suite Writer", file, ""), entry("Suite Calc", file, "")];
        assert_eq!(named(&several, file), None);
        // Another program's shortcut to one of Windows' programs is no second name for it.
        let cmd = r"C:\Windows\System32\cmd.exe";
        let shared = [entry("Perl (command line)", cmd, ""), by_windows("命令提示符", cmd, "")];
        assert_eq!(named(&shared, cmd).as_deref(), Some("命令提示符"));
    }

    #[test]
    fn an_update_beside_the_program_does_not_change_its_name() {
        let entries = entries();
        for (file, want) in [
            (r"C:\Users\a\AppData\Local\Figma\app-126.8.16\Figma.exe", Some("Figma")),
            (r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.26.10.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe", Some("Terminal")),
            (r"E:\WindowsApps\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe", Some("Terminal")),
            (r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\OpenConsole.exe", None),
            (r"C:\Program Files\WindowsApps\Other.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe", None),
        ] {
            assert_eq!(named(&entries, file).as_deref(), want, "{file}");
        }
        let named_after = |folder: &str| entry(folder, &format!(r"D:\tools\{folder}\tool.exe"), "");
        let both = [named_after("tool-1.2.3"), named_after("tool-1.2.4")];
        assert_eq!(named(&both, r"D:\tools\tool-1.2.4\tool.exe").as_deref(), Some("tool-1.2.4"), "its own entry comes first");
        assert_eq!(named(&both, r"D:\tools\tool-1.2.5\tool.exe"), None);
        // A name with a number in it may be the other version's.
        let former = [entry("Tool 1.2.3", r"D:\tools\tool-1.2.3\tool.exe", ""), entry("Python 3.12 (64-bit)", r"D:\py\3.12.1\python.exe", "")];
        assert_eq!(named(&former, r"D:\tools\tool-1.2.4\tool.exe"), None);
        assert_eq!(named(&former, r"D:\py\3.13.0\python.exe"), None);
        assert_eq!(named(&former, r"D:\py\3.12.1\python.exe").as_deref(), Some("Python 3.12 (64-bit)"), "its own entry");
        // Versions that are installed side by side are programs of their own, and so are computers.
        assert_eq!(named(&[named_after("Tool 4.1")], r"D:\tools\Tool 4.2\tool.exe"), None);
        assert_eq!(named(&[entry("Tool", r"\\192.168.1.10\share\tool.exe", "")], r"\\192.168.1.11\share\tool.exe"), None);
    }

    #[test]
    fn a_launcher_names_the_program_of_its_name_below_it() {
        let entries = entries();
        for (file, want) in [
            (r"D:\software\Feishu\app.20261222-132837-901Z\Feishu.exe", Some("飞书")),
            (r"D:\software\uuyc\GameViewer\bin\GameViewer.exe", Some("UU远程")),
            // Another file name is another program, whoever made it: Office's programs share the
            // folder, the company and the product.
            (r"D:\software\Feishu\app.20261222-132837-901Z\update.exe", None),
            (r"C:\Program Files\Nutstore\bin-7.2.12\NutstoreClient.exe", None),
            (r"C:\Program Files\Microsoft Office\root\Office16\GRAPH.EXE", None),
            (r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE", None),
            // The same file name elsewhere, or above.
            (r"D:\software\Feishu2\Feishu.exe", None),
            (r"D:\software\Feishu.exe", None),
        ] {
            assert_eq!(named(&entries, file).as_deref(), want, "{file}");
        }
        let launcher = [entry("启动器", r"D:\games\launcher.exe", "")];
        let below = r"D:\games\other\launcher.exe";
        let made_by = |own: Option<&'static str>, its: Option<&'static str>| {
            start_menu_name(launcher.iter(), below, &move |file| if file == below { own } else { its }.map(str::to_owned))
        };
        assert_eq!(made_by(Some("A Ltd."), Some(" a ltd. ")).as_deref(), Some("启动器"));
        for (own, its) in [(Some("A Ltd."), Some("B Ltd.")), (Some("A Ltd."), None), (None, None), (Some(" "), Some(" "))] {
            assert_eq!(made_by(own, its), None, "{own:?} and {its:?}");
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

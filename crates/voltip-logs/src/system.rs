//! What a log is from: the app's version and the system it ran on, as every file and every report
//! begins.

/// `Voltip 0.4.0 · windows 10.0.26200.1742 (25H2) · x86_64`.
pub fn about(version: &str) -> String {
    let system = version_of_the_system().unwrap_or_else(|| "unknown version".to_owned());
    format!("Voltip {version} · {} {} · {}", std::env::consts::OS, one_line(&system), std::env::consts::ARCH)
}

/// The names this computer goes by, for the [`Scrubber`](crate::Scrubber): whole, and without the
/// network's part (`studio.local`).
#[cfg(not(target_os = "android"))]
pub fn computer_names() -> Vec<String> {
    names_of(&gethostname::gethostname().to_string_lossy())
}

#[cfg(any(not(target_os = "android"), test))]
fn names_of(host: &str) -> Vec<String> {
    let host = host.trim();
    let short = host.split('.').next().unwrap_or_default();
    let mut names = vec![host.to_owned()];
    if short != host {
        names.push(short.to_owned());
    }
    names.retain(|name| !name.is_empty() && !name.eq_ignore_ascii_case("localhost"));
    names
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(windows)]
fn version_of_the_system() -> Option<String> {
    let key = windows_registry::LOCAL_MACHINE.open(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion").ok()?;
    let build = key.get_string("CurrentBuildNumber").ok()?;
    let major = key.get_u32("CurrentMajorVersionNumber").unwrap_or(10);
    let minor = key.get_u32("CurrentMinorVersionNumber").unwrap_or(0);
    let revision = key.get_u32("UBR").map(|n| format!(".{n}")).unwrap_or_default();
    let release = key.get_string("DisplayVersion").map(|name| format!(" ({name})")).unwrap_or_default();
    Some(format!("{major}.{minor}.{build}{revision}{release}"))
}

#[cfg(target_os = "macos")]
fn version_of_the_system() -> Option<String> {
    let list = std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").ok()?;
    Some(format!("{} ({})", listed(&list, "ProductVersion")?, listed(&list, "ProductBuildVersion")?))
}

/// `<key>name</key><string>value</string>` of a property list.
#[cfg(any(target_os = "macos", test))]
fn listed<'a>(list: &'a str, name: &str) -> Option<&'a str> {
    let (_, after) = list.split_once(&format!("<key>{name}</key>"))?;
    let (_, value) = after.split_once("<string>")?;
    value.split_once("</string>").map(|(value, _)| value)
}

#[cfg(target_os = "android")]
fn version_of_the_system() -> Option<String> {
    let property = |name: &str| {
        let answer = std::process::Command::new("getprop").arg(name).output().ok()?;
        String::from_utf8(answer.stdout).ok().map(|value| value.trim().to_owned()).filter(|value| !value.is_empty())
    };
    let release = property("ro.build.version.release")?;
    Some(format!("{release} ({})", property("ro.product.model").unwrap_or_else(|| "unknown model".to_owned())))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
fn version_of_the_system() -> Option<String> {
    let release = std::fs::read_to_string("/etc/os-release").ok()?;
    let name = named(&release, "PRETTY_NAME")?;
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    Some(format!("{name} {kernel}"))
}

/// `NAME="value"` of an `os-release` file.
#[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
fn named<'a>(release: &'a str, name: &str) -> Option<&'a str> {
    release.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix('=')).map(|value| value.trim().trim_matches('"'))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn a_log_names_the_version_and_the_system_on_one_line() {
        let about = about("1.2.3");
        assert!(about.starts_with(&format!("Voltip 1.2.3 · {} ", std::env::consts::OS)), "{about}");
        assert!(about.ends_with(std::env::consts::ARCH) && !about.contains('\n'), "{about}");
        assert!(!about.contains("unknown"), "{about}");
    }

    #[test]
    fn a_computer_is_known_by_its_whole_and_its_short_name() {
        assert_eq!(names_of("Zhang-MacBook.local"), ["Zhang-MacBook.local", "Zhang-MacBook"]);
        assert_eq!(names_of("DESKTOP-4F2K"), ["DESKTOP-4F2K"]);
        assert!(names_of("localhost").is_empty() && names_of(" ").is_empty());
    }

    #[test]
    fn a_property_list_is_read_by_name() {
        let list = "<dict>\n<key>ProductBuildVersion</key>\n<string>25C56</string>\n<key>ProductVersion</key>\n<string>26.2</string>\n</dict>";
        assert_eq!((listed(list, "ProductVersion"), listed(list, "ProductBuildVersion")), (Some("26.2"), Some("25C56")));
        assert_eq!(listed(list, "ProductName"), None);
    }
}

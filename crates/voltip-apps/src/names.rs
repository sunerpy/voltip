//! Names: which of the names a system stores for an application is shown ([`program_name`],
//! [`better_name`]), in which language it is asked for, and how long asking may take ([`Lookups`]).

use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use parking_lot::Mutex;

/// The longest name shown, in characters. A version resource can hold a whole sentence.
pub const MAX_NAME_CHARS: usize = 60;
/// How long the foreground probe may take when it waits for a name nobody has asked for before.
pub const NAME_WAIT: Duration = Duration::from_millis(40);
/// Lookups that may be under way at once; more are not started until one ends.
const MAX_ASKING: usize = 4;
/// Answers kept.
const MAX_KNOWN: usize = 512;

/// `name` as it is shown: `None` for an empty one, one longer than [`MAX_NAME_CHARS`], and one with
/// control characters in it.
fn shown(name: &str) -> Option<&str> {
    let name = name.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!name.is_empty() && name.chars().count() <= MAX_NAME_CHARS && !name.chars().any(char::is_control)).then_some(name)
}

/// `name` as it is shown, when it says more than `current`, the name the application goes by
/// already. `None` for a name that cannot be shown, the same name again, and `current` with its
/// `.exe`.
pub fn better_name(name: &str, current: &str) -> Option<String> {
    let name = shown(name)?;
    let current = current.trim();
    let file = name.len() == current.len() + 4 && name.get(..current.len()).is_some_and(|stem| stem.eq_ignore_ascii_case(current)) && {
        name.get(current.len()..).is_some_and(|end| end.eq_ignore_ascii_case(".exe"))
    };
    (name != current && !file).then(|| name.to_owned())
}

/// The `FileDescription` of a program's version resource.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Description {
    pub text: String,
    /// The language identifier of the translation it is from.
    pub language: u16,
}

/// The language in a language identifier: its low 10 bits. The high 6 are the country or the script
/// (`MAKELANGID`).
const PRIMARY_LANGUAGE: u16 = 0x3ff;

/// The name of a Windows program for an interface in `language`, a language identifier: the one the
/// Start menu shows, which people read when they start the program, then its description.
///
/// The Start menu has one language, the system's. A program that is translated has a name of its own
/// in the interface's language, and that comes first: Notepad is 记事本 in a Chinese interface on an
/// English Windows. It is translated when `interface`, its description for that language, is in that
/// language and differs from the one for the `system`'s. The only description of a program that is
/// not is no better for the interface: it is mostly marked as English, whatever language it is in,
/// and says what the file does in the program (`Feishu Launcher`).
pub fn program_name(start_menu: Option<&str>, interface: Option<&Description>, system: Option<&Description>, language: u16) -> Option<String> {
    let text = |description: Option<&Description>| description.and_then(|description| shown(&description.text)).map(str::to_owned);
    let translated = interface.filter(|description| description.language & PRIMARY_LANGUAGE == language & PRIMARY_LANGUAGE);
    text(translated).filter(|own| text(system).as_ref() != Some(own)).or_else(|| start_menu.and_then(shown).map(str::to_owned)).or_else(|| text(interface))
}

/// The order in which the translations of a version resource are asked for a name: the interface
/// language, the same language of another country, then the first the file lists. `translations`
/// are the pairs of `\VarFileInfo\Translation` (language, code page), and `language` a Windows
/// language identifier. A file that lists none is asked for US English in Unicode, then in
/// Windows-1252, which such files use.
pub fn translation_order(translations: &[(u16, u16)], language: u16) -> Vec<(u16, u16)> {
    let exact = translations.iter().filter(|(l, _)| *l == language);
    let related = translations.iter().filter(|(l, _)| l & PRIMARY_LANGUAGE == language & PRIMARY_LANGUAGE);
    let mut order: Vec<(u16, u16)> = Vec::new();
    for translation in exact.chain(related).chain(translations.first()).chain(&[(0x0409, 0x04b0), (0x0409, 0x04e4)]) {
        if !order.contains(translation) {
            order.push(*translation);
        }
    }
    order
}

/// The `LOCALE` postfixes a localised key of a desktop file is looked up with, best first, for an
/// interface language: `zh-CN` (BCP 47) or `zh_CN.UTF-8` (POSIX) asks for `zh_CN`, then `zh`; the
/// key without a postfix comes last (Desktop Entry Specification, "Localized values for keys").
/// `zh-Hant` alone means Taiwan's Chinese and `zh-Hans` mainland China's.
pub fn desktop_locales(language: &str) -> Vec<String> {
    let bare = language.split(['.', '@']).next().unwrap_or_default();
    let mut parts = bare.split(['-', '_']).filter(|p| !p.is_empty());
    let Some(first) = parts.next().map(str::to_ascii_lowercase).filter(|l| !matches!(l.as_str(), "c" | "posix")) else { return Vec::new() };
    let mut country = None;
    let mut script_country = None;
    for part in parts {
        match (first.as_str(), part.to_ascii_lowercase().as_str()) {
            ("zh", "hant") => script_country = Some("TW".to_owned()),
            ("zh", "hans") => script_country = Some("CN".to_owned()),
            (_, p) if p.len() == 2 && country.is_none() => country = Some(p.to_ascii_uppercase()),
            _ => {}
        }
    }
    country.or(script_country).map(|c| format!("{first}_{c}")).into_iter().chain([first.clone()]).collect()
}

/// What an application is called, remembered, and asked for on a thread of its own: the probe that
/// names the application in front has to answer in a fraction of a second, and a disk or a network
/// drive may not. A name that comes too late is there the next time.
pub struct Lookups<K> {
    state: Arc<Mutex<State<K>>>,
}

struct State<K> {
    known: HashMap<K, Option<String>>,
    asking: HashSet<K>,
}

/// Marks a lookup as over, also when it panics.
struct Asking<K: Eq + Hash>(Arc<Mutex<State<K>>>, K);

impl<K: Eq + Hash> Drop for Asking<K> {
    fn drop(&mut self) {
        self.0.lock().asking.remove(&self.1);
    }
}

impl<K: Clone + Eq + Hash + Send + 'static> Default for Lookups<K> {
    fn default() -> Self {
        Self { state: Arc::new(Mutex::new(State { known: HashMap::new(), asking: HashSet::new() })) }
    }
}

impl<K: Clone + Eq + Hash + Send + 'static> Lookups<K> {
    /// The name of `key`: at once when it is known, otherwise from `ask` when that takes less than
    /// `wait`. `None` when there is no better name, when it is not there yet, and while another
    /// caller's lookup of the same key is under way.
    pub fn get(&self, key: K, wait: Duration, ask: impl FnOnce() -> Option<String> + Send + 'static) -> Option<String> {
        {
            let mut state = self.state.lock();
            if let Some(name) = state.known.get(&key) {
                return name.clone();
            }
            if state.asking.len() >= MAX_ASKING || !state.asking.insert(key.clone()) {
                return None;
            }
        }
        let (tell, answer) = mpsc::sync_channel(1);
        let asking = Asking(self.state.clone(), key.clone());
        let spawned = std::thread::Builder::new().name("voltip-app-name".into()).spawn(move || {
            let asking = asking;
            let name = ask();
            let mut state = asking.0.lock();
            if state.known.len() >= MAX_KNOWN {
                state.known.clear();
            }
            state.known.insert(key, name.clone());
            drop(state);
            let _ = tell.send(name);
        });
        if let Err(error) = spawned {
            tracing::debug!(%error, "no thread to look an application's name up");
            return None;
        }
        answer.recv_timeout(wait).ok().flatten()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_shown_when_it_says_more_than_the_current_one() {
        let long = "x".repeat(MAX_NAME_CHARS);
        for (name, current, want) in [
            ("Google Chrome", "chrome", Some("Google Chrome")),
            ("  Microsoft Word \0", "WINWORD", Some("Microsoft Word")),
            ("Firefox", "firefox", Some("Firefox")),
            ("微信", "Weixin", Some("微信")),
            (long.as_str(), "x", Some(long.as_str())),
            ("", "chrome", None),
            ("  \0", "chrome", None),
            ("QQ", "QQ", None),
            ("notepad.exe", "notepad", None),
            ("Notepad.EXE", "notepad", None),
            ("two\nlines", "app", None),
            ("ab\u{0}cd", "app", None),
        ] {
            assert_eq!(better_name(name, current).as_deref(), want, "{name:?} for {current:?}");
        }
        assert_eq!(better_name(&"字".repeat(MAX_NAME_CHARS + 1), "x"), None, "counted in characters");
        assert_eq!(better_name(&"字".repeat(MAX_NAME_CHARS), "x").map(|n| n.chars().count()), Some(MAX_NAME_CHARS));
        assert_eq!(better_name("é.exe", "a").as_deref(), Some("é.exe"), "no cut inside a character");
    }

    const ENGLISH: u16 = 0x0409;
    const CHINESE: u16 = 0x0804;
    const TAIWAN: u16 = 0x0404;

    fn says(text: &str, language: u16) -> Option<Description> {
        Some(Description { text: text.into(), language })
    }

    #[test]
    fn a_program_goes_by_its_name_in_the_start_menu() {
        let long = "x".repeat(MAX_NAME_CHARS + 1);
        for (start_menu, description, want) in [
            (Some("飞书"), says("Feishu Launcher", ENGLISH), Some("飞书")),
            (Some("Terminal"), says("Windows Terminal Host", ENGLISH), Some("Terminal")),
            (Some(" 企业微信 "), None, Some("企业微信")),
            (None, says(" Microsoft Word \0", ENGLISH), Some("Microsoft Word")),
            (Some(" "), says("Microsoft Word", ENGLISH), Some("Microsoft Word")),
            (Some(long.as_str()), says("Microsoft Word", ENGLISH), Some("Microsoft Word")),
            (None, says(" ", ENGLISH), None),
            (None, None, None),
        ] {
            for language in [ENGLISH, CHINESE] {
                let name = program_name(start_menu, description.as_ref(), description.as_ref(), language);
                assert_eq!(name.as_deref(), want, "{start_menu:?}, {description:?}, {language:#x}");
            }
        }
    }

    /// The Start menu speaks the language of the system. A program that is translated is called as
    /// it calls itself in the interface's language: Notepad with a Chinese interface on an English
    /// Windows, and the other way round.
    #[test]
    fn a_translated_program_keeps_its_name_in_the_interface_language() {
        let (english, chinese) = (says("Notepad", ENGLISH), says("记事本", CHINESE));
        let name = |start_menu, interface: &Option<Description>, system: &Option<Description>, language| {
            program_name(Some(start_menu), interface.as_ref(), system.as_ref(), language)
        };
        assert_eq!(name("Notepad", &chinese, &english, CHINESE).as_deref(), Some("记事本"));
        assert_eq!(name("记事本", &english, &chinese, ENGLISH).as_deref(), Some("Notepad"));
        assert_eq!(name("记事本", &chinese, &chinese, CHINESE).as_deref(), Some("记事本"));
        assert_eq!(
            name("文件资源管理器", &says("Windows 资源管理器", CHINESE), &says("Windows 资源管理器", CHINESE), CHINESE).as_deref(),
            Some("文件资源管理器")
        );
        // Not translated: the one description it has says nothing about the interface's language.
        assert_eq!(name("Notepad", &english, &english, CHINESE).as_deref(), Some("Notepad"));
        assert_eq!(name("飞书", &says("Feishu", ENGLISH), &says("Feishu", ENGLISH), ENGLISH).as_deref(), Some("飞书"));
        // Translated, but not into the interface's language: Windows answers with its fallback.
        assert_eq!(name("记事本", &english, &chinese, TAIWAN).as_deref(), Some("记事本"));
        assert_eq!(name("Notepad", &says("記事本", TAIWAN), &english, CHINESE).as_deref(), Some("記事本"), "the same language of another country");
        assert_eq!(name("Notepad", &says(" ", CHINESE), &english, CHINESE).as_deref(), Some("Notepad"), "an empty translation");
    }

    #[test]
    fn a_version_resource_is_asked_in_the_interface_language_first() {
        const FALLBACK: [(u16, u16); 2] = [(0x0409, 1200), (0x0409, 1252)];
        let with = |first: &[(u16, u16)]| [first, &FALLBACK].concat();
        let (english, chinese, taiwan, german) = ((0x0409, 1252), (0x0804, 1200), (0x0404, 1200), (0x0407, 1252));
        assert_eq!(translation_order(&[german, chinese, taiwan], 0x0804), with(&[chinese, taiwan, german]));
        assert_eq!(translation_order(&[german, taiwan], 0x0804), with(&[taiwan, german]), "the same language of another country");
        assert_eq!(translation_order(&[german, english], 0x0804), with(&[german]), "else the first the file lists");
        assert_eq!(translation_order(&[], 0x0804), FALLBACK.to_vec(), "a file that lists none");
        assert_eq!(translation_order(&[(0x0409, 1200)], 0x0409), FALLBACK.to_vec(), "each only once");
    }

    #[test]
    fn the_interface_language_becomes_desktop_file_locales() {
        for (language, want) in [
            ("zh-CN", &["zh_CN", "zh"][..]),
            ("zh-TW", &["zh_TW", "zh"]),
            ("en", &["en"]),
            ("zh-Hant", &["zh_TW", "zh"]),
            ("zh-Hans", &["zh_CN", "zh"]),
            ("zh-Hant-HK", &["zh_HK", "zh"]),
            ("zh_CN.UTF-8", &["zh_CN", "zh"]),
            ("sr_RS@latin", &["sr_RS", "sr"]),
            ("PT-br", &["pt_BR", "pt"]),
            ("C.UTF-8", &[]),
            ("POSIX", &[]),
            ("", &[]),
        ] {
            assert_eq!(desktop_locales(language), want, "{language:?}");
        }
    }

    const LONG: Duration = Duration::from_secs(30);

    #[test]
    fn a_name_is_asked_for_once() {
        let names = Lookups::default();
        assert_eq!(names.get("chrome", LONG, || Some("Google Chrome".into())).as_deref(), Some("Google Chrome"));
        assert_eq!(names.get("chrome", LONG, || panic!("asked again")).as_deref(), Some("Google Chrome"));
        assert_eq!(names.get("tool", LONG, || None), None);
        assert_eq!(names.get("tool", LONG, || panic!("asked again")), None, "no better name is an answer too");
    }

    /// A drive that does not answer costs the caller no more than the wait it allows; its answer
    /// is used from the moment it comes.
    #[test]
    fn a_slow_answer_is_there_the_next_time() {
        let names = Lookups::default();
        let (release, held) = mpsc::channel::<()>();
        assert_eq!(
            names.get("slow", Duration::ZERO, move || {
                let _ = held.recv_timeout(LONG);
                Some("Slow".into())
            }),
            None
        );
        assert_eq!(names.get("slow", LONG, || panic!("asked twice at once")), None, "the first lookup is still under way");
        release.send(()).unwrap();
        let end = std::time::Instant::now() + LONG;
        while names.state.lock().known.is_empty() {
            assert!(std::time::Instant::now() < end, "the answer never came");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(names.get("slow", Duration::ZERO, || panic!("known")).as_deref(), Some("Slow"));
    }

    #[test]
    fn lookups_that_never_end_do_not_pile_up() {
        let names = Lookups::default();
        let mut held = Vec::new();
        for n in 0..MAX_ASKING {
            let (release, wait) = mpsc::channel::<()>();
            held.push(release);
            assert_eq!(names.get(n, Duration::ZERO, move || wait.recv().err().map(|_| "done".into())), None);
        }
        assert_eq!(names.get(99, LONG, || panic!("one thread too many")), None);
        drop(held);
        let end = std::time::Instant::now() + LONG;
        while !names.state.lock().asking.is_empty() {
            assert!(std::time::Instant::now() < end, "the lookups never ended");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(names.get(99, LONG, || Some("later".into())).as_deref(), Some("later"));
    }

    #[test]
    fn a_lookup_that_panics_is_over_and_the_memory_is_bounded() {
        let names = Lookups::default();
        assert_eq!(names.get(0, LONG, || std::panic::resume_unwind(Box::new("broken"))), None);
        assert_eq!(names.get(0, LONG, || Some("again".into())).as_deref(), Some("again"));
        for n in 1..=MAX_KNOWN {
            names.get(n, LONG, move || Some(n.to_string()));
        }
        assert!(names.state.lock().known.len() <= MAX_KNOWN);
    }
}

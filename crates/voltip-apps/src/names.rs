//! Names: which of the names a system stores for an application is shown, in which language it is
//! asked for, and how long asking may take ([`Lookups`]).

use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use parking_lot::Mutex;

/// The longest name shown, in characters. A version resource can hold a whole sentence.
pub const MAX_NAME_CHARS: usize = 60;
/// How long [`Lookups::get`] waits for a name nobody has asked for before.
pub const NAME_WAIT: Duration = Duration::from_millis(40);
/// Lookups that may be under way at once; more are not started until one ends.
const MAX_ASKING: usize = 4;
/// Answers kept.
const MAX_KNOWN: usize = 512;

/// `name` as it is shown, when it says more than `current`, the name the application goes by
/// already. `None` for an empty name, one longer than [`MAX_NAME_CHARS`] or with control
/// characters in it, the same name again, and `current` with its `.exe`.
pub fn better_name(name: &str, current: &str) -> Option<String> {
    let name = name.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    let current = current.trim();
    let file = name.len() == current.len() + 4 && name.get(..current.len()).is_some_and(|stem| stem.eq_ignore_ascii_case(current)) && {
        name.get(current.len()..).is_some_and(|end| end.eq_ignore_ascii_case(".exe"))
    };
    let fits = !name.is_empty() && name.chars().count() <= MAX_NAME_CHARS && !name.chars().any(char::is_control);
    (fits && name != current && !file).then(|| name.to_owned())
}

/// The order in which the translations of a version resource are asked for a name: the interface
/// language, the same language of another country, then the first the file lists. `translations`
/// are the pairs of `\VarFileInfo\Translation` (language, code page), and `language` a Windows
/// language identifier, whose low 10 bits are the language and whose high 6 its variant
/// (`MAKELANGID`). A file that lists none is asked for US English in Unicode, then in Windows-1252,
/// which such files use.
pub fn translation_order(translations: &[(u16, u16)], language: u16) -> Vec<(u16, u16)> {
    const PRIMARY: u16 = 0x3ff;
    let exact = translations.iter().filter(|(l, _)| *l == language);
    let related = translations.iter().filter(|(l, _)| l & PRIMARY == language & PRIMARY);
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

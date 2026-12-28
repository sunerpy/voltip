//! What must not be in a log line, taken out of it. The call sites log codes, lengths and durations
//! in the first place; this is for what comes in through an error's own words: an address, a path
//! under the user's home folder, something that looks like a key.

use std::borrow::Cow;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::LazyLock;

use regex::{Captures, NoExpand, Regex, RegexBuilder};

/// What stands in the place of an address, a name of a host or an e-mail address.
pub const ADDRESS: &str = "<address>";
/// What stands in the place of a key or a token.
pub const KEY: &str = "<key>";
/// What stands in the place of the name of the user's folder, where it is not all of [`HOME`].
pub const USER: &str = "<user>";
/// What stands in the place of a word the shell named.
pub const NAME: &str = "<name>";
/// What stands in the place of the user's home folder.
pub const HOME: &str = "~";

/// A pattern of this module; they are constants, so one that does not compile fails the tests.
#[allow(clippy::expect_used)]
fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("a constant pattern")
}

/// `https://…`, `wss://…`: everything after the scheme goes, the host and what the address asks for.
static URL: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?i)\b([a-z][a-z0-9+.-]{1,15})://[^\s"'`<>\])},;]+"#));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\b[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b"));
static IPV4: LazyLock<Regex> = LazyLock::new(|| pattern(r"\b\d{1,3}(?:\.\d{1,3}){3}\b"));
/// A run that could be an IPv6 address; it is one when it parses as one.
static IPV6: LazyLock<Regex> = LazyLock::new(|| pattern(r"[0-9A-Za-z_:.]*:[0-9A-Za-z_:.]*:[0-9A-Za-z_:.]*"));
/// Words with dots between them; [`is_host`] says which of them name a host.
static DOTTED: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b"));
/// The folder of a user, whoever they are: `C:\Users\…`, `/home/…`, `/Users/…`.
static USER_FOLDER: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?i)((?:\b[a-z]:)?[\\/]+(?:users|home)[\\/]+)[^\\/\s"':;,)]+"#));
static BEARER: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}"));
/// `api_key: "…"`, `token=…`: the value is a key when it has a digit in it, a word otherwise.
static NAMED_KEY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?i)\b((?:[a-z0-9]+[-_]){0,3}(?:access|api|secret)?[-_ ]?(?:token|key|secret|password)\\?["']?\s*[:=]\s*\\?["']?)([^\s"'\\,;)}]{8,})"#)
});
/// A key by the way services begin theirs.
static PREFIXED_KEY: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"\b(?:sk-|rk-|pk-|t?tp-|gsk_|xai-|hf_|tvly-|nvapi-|gh[opsu]_|github_pat_|AIza|AKIA|ASIA|AKID|eyJ)[-_A-Za-z0-9.]{12,}"));
/// A run of letters and digits long enough to be a key, with the parts a dot joins to it; it is one
/// when it has both. A UUID's longest run is twelve, a model's name is words with dashes between
/// them.
static LONG_RUN: LazyLock<Regex> = LazyLock::new(|| pattern(r"[A-Za-z0-9]{24,}(?:\.[A-Za-z0-9_-]{8,})*"));

/// The endings of the names services and home networks use. A closed list keeps file names and
/// module paths readable.
const HOST_ENDINGS: [&str; 44] = [
    "com", "cn", "net", "org", "io", "ai", "app", "dev", "top", "xyz", "cc", "info", "co", "cloud", "tech", "site", "online", "store", "shop", "vip", "pro",
    "link", "run", "local", "lan", "internal", "home", "arpa", "test", "example", "hk", "tw", "jp", "kr", "us", "uk", "de", "fr", "ru", "sg", "eu", "in", "tv",
    "me",
];
/// How an application's identifier begins (`com.example.reader`): it reads backwards.
const APP_ID_STARTS: [&str; 5] = ["com", "cn", "net", "org", "io"];

/// Whether dotted words name a host, as a certificate error or a resolver writes it without a
/// scheme; an application's identifier and a macOS bundle (`Voltip.app`) do not. An identifier with
/// the ending of a host (`dev.voltip.app`) reads as either, and goes unless it is Voltip's own.
fn is_host(words: &str) -> bool {
    let words = words.to_ascii_lowercase();
    let labels: Vec<&str> = words.split('.').collect();
    let (Some(first), Some(last)) = (labels.first(), labels.last()) else { return false };
    let bundle = *last == "app" && labels.len() == 2;
    let backwards = labels.len() > 2 && APP_ID_STARTS.contains(first);
    let own = words.starts_with("dev.voltip.");
    HOST_ENDINGS.contains(last) && !backwards && !bundle && !own
}

/// Takes out of a line what [`Scrubber::line`] lists, with the user's home folder and further names
/// given by the shell.
#[derive(Debug, Default)]
pub struct Scrubber {
    /// The home folder as a line can write it, and what to write in its place.
    home: Option<Regex>,
    names: Option<Regex>,
}

impl Scrubber {
    /// A scrubber that knows `home` (written [`HOME`]) and `names` (written [`NAME`]), such as this
    /// computer's. A name shorter than four characters is too likely an ordinary word and is
    /// left out.
    pub fn new(home: Option<&Path>, names: &[String]) -> Self {
        let home = home.map(|p| p.to_string_lossy().trim_end_matches(['/', '\\']).to_owned()).filter(|p| p.chars().count() > 3).and_then(|p| {
            // A path on Windows shows with one backslash, with two in a debug string, or with slashes.
            let parts: Vec<String> = p.split(['/', '\\']).map(regex::escape).collect();
            RegexBuilder::new(&format!(r"{}\b", parts.join(r"[\\/]+"))).case_insensitive(cfg!(windows)).build().ok()
        });
        let known: Vec<String> = names.iter().map(|n| n.trim()).filter(|n| n.chars().count() >= 4).map(whole_word).collect();
        let names = if known.is_empty() { None } else { RegexBuilder::new(&known.join("|")).case_insensitive(true).build().ok() };
        Self { home, names }
    }

    /// `line` without addresses of any kind (URLs, hosts, IP and e-mail addresses), without the
    /// user's home folder or name in a path, and without anything that looks like a key.
    pub fn line<'a>(&self, line: &'a str) -> Cow<'a, str> {
        let mut text = Cow::Borrowed(line);
        if let Some(home) = &self.home {
            text = step(text, |t| home.replace_all(t, NoExpand(HOME)));
        }
        text = step(text, |t| BEARER.replace_all(t, format!("${{1}} {KEY}")));
        text = step(text, |t| NAMED_KEY.replace_all(t, |c: &Captures<'_>| format!("{}{}", &c[1], or_kept(&c[2], KEY, has_digit(&c[2])))));
        text = step(text, |t| URL.replace_all(t, format!("${{1}}://{ADDRESS}")));
        text = step(text, |t| EMAIL.replace_all(t, NoExpand(ADDRESS)));
        text = step(text, |t| {
            IPV4.replace_all(t, |c: &Captures<'_>| or_kept(&c[0], ADDRESS, c[0].parse::<Ipv4Addr>().is_ok_and(|ip| !ip.is_loopback() && !ip.is_unspecified())))
        });
        text = step(text, |t| IPV6.replace_all(t, |c: &Captures<'_>| ipv6(&c[0])));
        text = step(text, |t| DOTTED.replace_all(t, |c: &Captures<'_>| or_kept(&c[0], ADDRESS, is_host(&c[0]))));
        text = step(text, |t| USER_FOLDER.replace_all(t, format!("${{1}}{USER}")));
        text = step(text, |t| PREFIXED_KEY.replace_all(t, NoExpand(KEY)));
        text =
            step(text, |t| LONG_RUN.replace_all(t, |c: &Captures<'_>| or_kept(&c[0], KEY, has_digit(&c[0]) && c[0].bytes().any(|b| b.is_ascii_alphabetic()))));
        if let Some(names) = &self.names {
            text = step(text, |t| names.replace_all(t, NoExpand(NAME)));
        }
        text
    }
}

/// `text` after one rule, still borrowed when the rule found nothing.
fn step<'a>(text: Cow<'a, str>, rule: impl Fn(&str) -> Cow<'_, str>) -> Cow<'a, str> {
    let changed = match rule(&text) {
        Cow::Owned(changed) => Some(changed),
        Cow::Borrowed(_) => None,
    };
    changed.map_or(text, Cow::Owned)
}

/// `mark` in the place of `found` when it is what the rule looks for, `found` itself otherwise.
fn or_kept(found: &str, mark: &str, is_one: bool) -> String {
    if is_one { mark.to_owned() } else { found.to_owned() }
}

/// A pattern for `name` where it is not part of a longer Latin word: Chinese is written without
/// spaces, and a name in it, or next to it, has no such edge.
fn whole_word(name: &str) -> String {
    let edge = |c: Option<char>| if c.is_some_and(|c| c.is_ascii_alphanumeric()) { r"(?-u:\b)" } else { "" };
    format!("{}{}{}", edge(name.chars().next()), regex::escape(name), edge(name.chars().next_back()))
}

fn has_digit(text: &str) -> bool {
    text.bytes().any(|b| b.is_ascii_digit())
}

/// `run` with the IPv6 address it starts with taken out; the punctuation after it stays.
fn ipv6(run: &str) -> String {
    let whole = if run.ends_with("::") { run } else { run.trim_end_matches(['.', ':']) };
    let address = whole.parse::<Ipv6Addr>().is_ok_and(|ip| !ip.is_loopback() && !ip.is_unspecified());
    if address { format!("{ADDRESS}{}", &run[whole.len()..]) } else { run.to_owned() }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn scrubbed(line: &str) -> String {
        Scrubber::new(Some(Path::new("/home/zhang.san")), &["ZhangSan-PC".to_owned(), "abc".to_owned()]).line(line).into_owned()
    }

    #[test]
    fn addresses_of_every_kind_go() {
        for (line, kept) in [
            ("error sending request for url (https://asr.example.com/v1/audio?key=abc)", "error sending request for url (https://<address>)"),
            ("connect wss://relay.example.net:8443/ws failed", "connect wss://<address> failed"),
            ("proxy http://alice:hunter2@10.0.0.7:8080, direct", "proxy http://<address>, direct"),
            (r#"certificate not valid for name "asr.example.com""#, r#"certificate not valid for name "<address>""#),
            ("lookup of gateway.corp.internal: no such host", "lookup of <address>: no such host"),
            ("lookup of ai.example.com, app.example.com, dev.corp.internal", "lookup of <address>, <address>, <address>"),
            ("us.example.cn and me.home", "<address> and <address>"),
            ("peer 192.168.1.20:51820 gone", "peer <address>:51820 gone"),
            ("peer [2001:db8::17]:443 gone", "peer [<address>]:443 gone"),
            ("from fe80::1c2b:3d4e", "from <address>"),
            ("mail to zhang.san+voltip@example.com bounced", "mail to <address> bounced"),
        ] {
            assert_eq!(scrubbed(line), kept, "{line}");
        }
    }

    #[test]
    fn the_home_folder_and_the_user_in_a_path_go() {
        assert_eq!(scrubbed("open /home/zhang.san/.local/share/voltip/history.db"), "open ~/.local/share/voltip/history.db");
        assert_eq!(scrubbed("open /home/li.si/notes"), "open /home/<user>/notes");
        assert_eq!(scrubbed(r#"open "C:\\Users\\Li Si\\AppData""#), r#"open "C:\\Users\\<user> Si\\AppData""#);
        assert_eq!(scrubbed("open /Users/lisi/Library/Voltip"), "open /Users/<user>/Library/Voltip");
        let windows = Scrubber::new(Some(Path::new(r"C:\Users\Zhang San")), &[]);
        for path in [r"C:\Users\Zhang San\AppData\Roaming", r"C:\\Users\\Zhang San\\AppData\\Roaming", "C:/Users/Zhang San/AppData/Roaming"] {
            let line = windows.line(path).into_owned();
            assert!(line.starts_with('~') && line.contains("AppData") && !line.contains("Zhang"), "{line}");
        }
    }

    #[test]
    fn keys_and_tokens_go() {
        for (line, kept) in [
            ("invalid key gsk_9fA2kLmN0pQrStUvWxYz1234567890", "invalid key <key>"),
            ("Incorrect API key provided: sk-proj-Ab_12-cdEF34ghIJ56", "Incorrect API key provided: <key>"),
            ("authorization: Bearer 0123abcd4567", "authorization: Bearer <key>"),
            (r#"{"api_key": "0123abcd4567", "model": "m"}"#, r#"{"api_key": "<key>", "model": "m"}"#),
            ("password=hunter2hunter2, retrying", "password=<key>, retrying"),
            ("client_secret=ab12cd34ef56 refused", "client_secret=<key> refused"),
            (r#"body "{\"refresh_token\":\"ab12cd34ef56\",\"n\":1}""#, r#"body "{\"refresh_token\":\"<key>\",\"n\":1}""#),
            ("key 0123456789abcdef0123456789abcdef.AbCdEfGh12345678 refused", "key <key> refused"),
            ("invalid key tp-abcdefghijklmnop", "invalid key <key>"),
            ("Bearer 0123abcd4567 refused", "Bearer <key> refused"),
            ("AIzaSyA-1234567890abcdef_GHIJKLMNOP", "<key>"),
            ("ticket 3f9c0a7be1d24455a0c1f2e3d4b5a697", "ticket <key>"),
            ("digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "digest <key>"),
        ] {
            assert_eq!(scrubbed(line), kept, "{line}");
        }
    }

    #[test]
    fn the_names_the_shell_gives_go() {
        assert_eq!(scrubbed("paired with zhangsan-pc abc"), "paired with <name> abc");
        let named = |name: &str, line: &str| Scrubber::new(None, &[name.to_owned()]).line(line).into_owned();
        assert_eq!(named("张三的电脑", "已连接张三的电脑。"), "已连接<name>。");
        assert_eq!(named("studio", "连接studio失败, studio.local"), "连接<name>失败, <address>");
        assert_eq!(named("test", "the latest test of tests"), "the latest <name> of tests");
    }

    #[test]
    fn what_helps_to_read_a_problem_stays() {
        for line in [
            "2026-12-24T19:08:12.345+08:00  INFO voltip_core::dictation::engine: take finished take=3f1e9c0a-7be1-4d24-855a-0c1f2e3d4b5a asr_ms=812 chars=42",
            "model sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20 loaded",
            "ggml-large-v3-turbo-q5_0-encoder.mlmodelc",
            "app com.tencent.xinWeChat target chrome.exe Voltip.app com.apple.mail dev.voltip.app",
            "http-proxy-connector 1.2.3 udp-tp-link",
            "listening on 127.0.0.1:8792 and [::1]:8792",
            "windows 10.0.26200 driver 31.0.101.2111 version 0.3.3",
            "voltip_hooks::windows: hooks installed in 19:08:12",
            "provider=groq model=whisper-large-v3-turbo code=rate_limited status=429",
            "识别失败 code=timeout",
            "the token expired yesterday; token refreshed; key: unavailable",
            "skipped-something-that-is-long settings.local.json",
        ] {
            assert_eq!(scrubbed(line), line);
        }
    }
}

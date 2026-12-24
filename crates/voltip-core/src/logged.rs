//! What a failure looks like in the log. The log goes along with a problem report, so a line holds
//! the kind of an error, its code and its place: never its text, which can quote what was said, a
//! service's answer, an address, a folder, or a name the user gave something. The interface and
//! the history keep the text.
//!
//! A kind is written as one word, with what is known more precisely after a slash:
//! `asr/http_502`, `inject/keystroke/wtype/exit_1`, `transport/timeout`.

use std::fmt::{self, Debug, Display, Write as _};
use std::io;
use std::path::Path;

use crate::CoreError;
use crate::dictation::{DictationError, FailureCode, InjectNote, Outage};

/// The parts of a take's audio, by how the errors of the audio adapters and of the engine begin.
const AUDIO: &[(&str, &str)] = &[
    ("no audio input device", "no_device"),
    ("audio input device not found", "device_not_found"),
    ("audio backend", "backend"),
    ("unsupported audio input format", "format"),
    ("resample", "resample"),
    ("system audio capture unavailable", "system_audio"),
    ("capture handle is gone", "closed"),
    ("capture task failed", "task"),
    ("capture stop task failed", "task"),
    ("segment read task failed", "task"),
    ("录音文件未能完整写入", "recording_file"),
    ("the recording file could not be read", "recording_file"),
    ("phone audio", "phone_audio"),
];

/// The steps of an insertion or of a copy, the same way.
const INSERT: &[(&str, &str)] = &[
    ("nothing to insert", "empty"),
    ("no display server", "no_display"),
    ("clipboard", "clipboard"),
    ("keystroke", "keystroke"),
    ("the paste was called off", "called_off"),
    ("this shell has no clipboard", "no_clipboard"),
    ("injector task failed", "task"),
    ("copy task failed", "task"),
];

/// The programs that press the paste keys on Linux.
const PASTE_TOOLS: &[&str] = &["wtype", "dotool", "ydotool", "kwtype", "xdotool"];

/// The steps of moving the models, by how the library's errors begin. The folders are in them.
const MOVE: &[(&str, &str)] = &[
    ("所选位置空间不足", "no_space"),
    ("无法创建文件夹", "create_folder"),
    ("无法写入所选文件夹", "not_writable"),
    ("所选文件夹里已经有", "occupied"),
    ("不能把模型移到", "inside_a_model"),
    ("无法保存模型的", "location_file"),
    ("无法删除", "delete"),
    ("无法完成", "finish"),
    ("复制", "copy"),
];

/// Refusals of the core that say a state instead of a field.
const STATES: &[(&str, &str)] = &[("设备不在线", "peer_offline"), ("未知设备", "peer_unknown"), ("连接已断开", "link_down")];

fn known(text: &str, table: &[(&str, &'static str)]) -> Option<&'static str> {
    table.iter().find(|(start, _)| text.starts_with(start)).map(|(_, kind)| *kind)
}

/// `head`, then `tail` after a slash when there is one.
fn within(head: impl Display, tail: Option<impl Display>) -> String {
    match tail {
        Some(tail) => format!("{head}/{tail}"),
        None => head.to_string(),
    }
}

/// The whole number right after `before` in `text`.
fn number_after(text: &str, before: &str) -> Option<i64> {
    let rest = &text[text.find(before)? + before.len()..];
    let end = rest.char_indices().find(|(i, c)| !(c.is_ascii_digit() || (*i == 0 && *c == '-'))).map_or(rest.len(), |(i, _)| i);
    rest[..end].parse().ok()
}

/// The system's error code in an error's text: `… (os error 28)`.
fn os_error(text: &str) -> Option<String> {
    number_after(text, "(os error ").map(|code| format!("os_error_{code}"))
}

/// The program that was to press the keys and how it ended, from words that begin with its name.
/// What the program itself wrote can repeat the text it was to type.
fn paste_tool(words: &str) -> Option<String> {
    let name = words.split([' ', ':']).next()?;
    let tool = PASTE_TOOLS.iter().find(|tool| **tool == name)?;
    let end = if let Some(code) = number_after(words, "exited with exit status: ").or_else(|| number_after(words, "exited with exit code: ")) {
        Some(format!("exit_{code}"))
    } else if words.contains("no exit within ") {
        Some("timeout".to_owned())
    } else {
        os_error(words)
    };
    Some(within(tool, end))
}

/// The step of an insertion or a copy that failed, and the tool or the system's code.
fn insertion(text: &str) -> Option<String> {
    let step = known(text, INSERT)?;
    let how = text.strip_prefix("keystroke: ").and_then(paste_tool).or_else(|| os_error(text));
    Some(within(step, how))
}

/// Why a paste left the text on the clipboard.
pub(crate) fn note(note: &InjectNote) -> String {
    within(kind(&note.code), paste_tool(&note.detail).or_else(|| os_error(&note.detail)))
}

/// Why a step of a take failed.
pub(crate) fn failure(error: &DictationError) -> String {
    let code = FailureCode::from(error).as_str();
    match error {
        DictationError::Audio(text) => within(code, known(text, AUDIO).map(|kind| within(kind, os_error(text))).or_else(|| os_error(text))),
        DictationError::Inject(text) | DictationError::Selection(text) => within(code, insertion(text).or_else(|| os_error(text))),
        DictationError::RefineTruncated { .. } => within(code, Some("truncated")),
        DictationError::RefineRefused { status, .. } => within(code, Some(format!("http_{status}"))),
        DictationError::RefineClosed { .. } => within(code, Some("closed")),
        DictationError::RateLimited { .. } => within(code, Some("rate_limited")),
        DictationError::Overloaded { .. } => within(code, Some("overloaded")),
        DictationError::Unreachable { cause, .. } => match cause {
            Outage::Timeout => within(code, Some("timeout")),
            Outage::Network => within(code, Some("network")),
            Outage::Server(status) => within(code, Some(format!("http_{status}"))),
        },
        DictationError::LocalFailed { failure, .. } => within(code, Some(failure.as_str())),
        DictationError::SelectionTooLong(chars) => within(code, Some(chars)),
        DictationError::Home(error) => within(code, Some(kind(&error.failure))),
        DictationError::Switch(why) => within("switch", Some(kind(why))),
        DictationError::Busy => "busy".to_owned(),
        DictationError::Idle => "idle".to_owned(),
        DictationError::NoSpeech
        | DictationError::Asr(_)
        | DictationError::Refine(_)
        | DictationError::QuotaExhausted { .. }
        | DictationError::NoSelection
        | DictationError::EditUnavailable(_)
        | DictationError::EditInTerminal
        | DictationError::HomeUnavailable(_)
        | DictationError::TranslateUnavailable(_)
        | DictationError::Translate(_)
        | DictationError::AskUnavailable(_) => code.to_owned(),
    }
}

/// Why JSON could not be read: what is wrong with it and where. serde's own message quotes the
/// value it did not expect.
pub(crate) fn json(error: &serde_json::Error) -> String {
    let what = match error.classify() {
        serde_json::error::Category::Io => "io",
        serde_json::error::Category::Syntax => "syntax",
        serde_json::error::Category::Data => "data",
        serde_json::error::Category::Eof => "eof",
    };
    format!("{what} at line {} column {}", error.line(), error.column())
}

/// Which case of an enum a value is, without what it carries: the name its derived `Debug` starts
/// with.
pub(crate) fn variant(value: &impl Debug) -> String {
    /// Takes the leading identifier and stops the formatting there.
    struct Name(String);
    impl fmt::Write for Name {
        fn write_str(&mut self, text: &str) -> fmt::Result {
            let end = text.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(text.len());
            self.0.push_str(&text[..end]);
            if end < text.len() { Err(fmt::Error) } else { Ok(()) }
        }
    }
    let mut name = Name(String::new());
    let _ = write!(name, "{value:?}");
    name.0
}

/// [`variant`] in the form of the codes: `NotFound` as `not_found`.
pub(crate) fn kind(value: &impl Debug) -> String {
    let name = variant(value);
    let mut out = String::with_capacity(name.len() + 4);
    for (i, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() && i > 0 {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
    }
    out
}

fn io_kind(error: &io::Error) -> String {
    error.raw_os_error().map_or_else(|| kind(&error.kind()), |code| format!("os_error_{code}"))
}

/// The field a refusal names before its colon (`history.keep: …`, `custom.asr_url: …`): an ASCII
/// name of the program's, or nothing.
fn field(text: &str) -> Option<String> {
    let (field, _) = text.split_once(':')?;
    let named = !field.is_empty() && field.len() <= 48 && field.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.-[] ".contains(c));
    named.then(|| field.replace(' ', "_"))
}

fn codec(error: &voltip_protocol::CodecError) -> String {
    use voltip_protocol::CodecError as E;
    match error {
        E::Malformed(_) => "malformed".to_owned(),
        E::Version(_) => "version".to_owned(),
        E::InvalidField { field, .. } => within("invalid_field", Some(field)),
    }
}

/// Why a frame did not go out or could not be read.
pub(crate) fn transport(error: &voltip_transport::TransportError) -> String {
    use voltip_transport::TransportError as E;
    match error {
        E::WebSocket(text) => within("websocket", os_error(text)),
        E::Timeout(_) => "timeout".to_owned(),
        E::Relay(code) => within("relay", Some(kind(code))),
        E::Codec(e) => within("codec", Some(codec(e))),
        E::Crypto(e) => within("crypto", Some(kind(e))),
        E::Closed => "closed".to_owned(),
        E::NotConnected(state) => within("not_connected", Some(kind(state))),
        E::Endpoint(_) => "endpoint".to_owned(),
        E::Io(e) => within("io", Some(io_kind(e))),
    }
}

fn identity(error: &voltip_identity::IdentityError) -> String {
    use voltip_identity::IdentityError as E;
    match error {
        E::StoreUnavailable(text) => within("store_unavailable", os_error(text)),
        E::Corrupt => "corrupt".to_owned(),
        E::Crypto(e) => within("crypto", Some(kind(e))),
        E::Io(e) => within("io", Some(io_kind(e))),
        E::Serde(e) => within("file", Some(json(e))),
        E::Protocol(e) => within("protocol", Some(codec(e))),
    }
}

/// Why a command was refused or failed.
pub(crate) fn core(error: &CoreError) -> String {
    use crate::presets::PresetError;
    use crate::vocabulary::VocabularyError;
    match error {
        CoreError::Identity(e) => within("identity", Some(identity(e))),
        CoreError::Transport(e) => within("transport", Some(transport(e))),
        CoreError::Pairing(voltip_pairing::PairingError::InvalidTransition { event, state }) => format!("pairing/{event}_in_{}", kind(state)),
        CoreError::Pairing(voltip_pairing::PairingError::Crypto(e)) => within("pairing/crypto", Some(kind(e))),
        CoreError::Pairing(voltip_pairing::PairingError::Protocol(e)) => within("pairing/protocol", Some(codec(e))),
        CoreError::Protocol(e) => within("protocol", Some(codec(e))),
        CoreError::Settings(text) => within("settings", os_error(text)),
        CoreError::History(text) => within("history", os_error(text)),
        CoreError::Dictation(e) => within("dictation", Some(failure(e))),
        CoreError::Vocabulary(VocabularyError::Dictionary(_)) => "vocabulary/dictionary".to_owned(),
        CoreError::Vocabulary(VocabularyError::Rules(_)) => "vocabulary/rules".to_owned(),
        CoreError::Vocabulary(VocabularyError::Store(text)) => within("vocabulary/store", os_error(text)),
        CoreError::Scenes(e) => within("scenes", Some(scene(e))),
        CoreError::Presets(PresetError::Invalid(_)) => "presets/invalid".to_owned(),
        CoreError::Presets(PresetError::Store(text)) => within("presets/store", os_error(text)),
        CoreError::Hotkey(e) => within("hotkey", Some(kind(e))),
        CoreError::Import(e) => within("import", Some(kind(e))),
        CoreError::NotRunning => "not_running".to_owned(),
        CoreError::Invalid(text) => within("invalid", known(text, STATES).map(str::to_owned).or_else(|| field(text))),
    }
}

/// Why the scenes were refused or not saved.
pub(crate) fn scene(error: &crate::scenes::SceneError) -> String {
    match error {
        crate::scenes::SceneError::Invalid(_) => "invalid".to_owned(),
        crate::scenes::SceneError::Store(text) => within("store", os_error(text)),
    }
}

/// Why something that says so only in words failed: the system's code when there is one.
pub(crate) fn words(text: &str) -> String {
    os_error(text).unwrap_or_else(|| "other".to_owned())
}

/// Why the models were not moved.
pub(crate) fn relocation(text: &str) -> String {
    known(text, MOVE).map_or_else(|| words(text), |step| within(step, os_error(text)))
}

/// Why a file was not imported.
pub(crate) fn import(failure: &crate::import::ImportFailure) -> String {
    use crate::import::ImportFailure as F;
    match failure {
        F::Unreadable { detail } | F::Storage { detail } | F::Corrupt { detail } => within(kind(failure), os_error(detail)),
        F::UnsupportedFormat | F::NoAudio | F::UnsupportedCodec { .. } | F::Recognition { .. } | F::NoSpeech => kind(failure),
    }
}

/// Why a question to a service failed, from an error that begins with the HTTP status when the
/// service answered. The rest of it is the service's.
pub(crate) fn answer(text: &str) -> String {
    let status = text.get(..3).filter(|status| status.bytes().all(|b| b.is_ascii_digit()) && !text[3..].starts_with(|c: char| c.is_ascii_digit()));
    status.map_or_else(|| words(text), |status| format!("http_{status}"))
}

/// How a task ended without a result. A panic's message can quote the text it was working on.
pub(crate) fn task(error: &tokio::task::JoinError) -> &'static str {
    if error.is_panic() { "panicked" } else { "cancelled" }
}

/// A folder the user may have chosen, against the one the app would use by itself.
pub(crate) fn folder(dir: &Path, default: &Path) -> &'static str {
    if dir == default { "default" } else { "custom" }
}

/// A reason the interface shows, and the same one for the log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Told {
    /// With what is wrong, in full.
    pub shown: String,
    /// Its kind and place.
    pub logged: String,
}

/// Fixed words say the same in both places.
impl From<&'static str> for Told {
    fn from(words: &'static str) -> Self {
        Self { shown: words.to_owned(), logged: words.to_owned() }
    }
}

impl From<serde_json::Error> for Told {
    fn from(error: serde_json::Error) -> Self {
        Self { shown: error.to_string(), logged: json(&error) }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use std::path::PathBuf;

    use super::*;
    use crate::dictation::ClipboardCode;
    use crate::engines::ServiceKind;
    use crate::import::ImportFailure;
    use crate::scenes::SceneError;
    use crate::vocabulary::VocabularyError;

    /// In every private part of an error below.
    const MARK: &str = "Zq7标记";

    #[test]
    fn a_failure_is_its_code_and_what_is_known_of_it() {
        let unreachable = |cause| DictationError::Unreachable { service: ServiceKind::Asr, cause, detail: MARK.into() };
        let cases = [
            (DictationError::NoSpeech, "no_speech"),
            (DictationError::Asr(format!("HTTP 200: {MARK}")), "asr"),
            (DictationError::Audio(format!("audio input device not found: {MARK}")), "audio/device_not_found"),
            (DictationError::Audio(format!("audio backend: {MARK} (os error 5)")), "audio/backend/os_error_5"),
            (DictationError::Audio(MARK.into()), "audio"),
            (DictationError::Inject(format!("keystroke: kwtype: exited with exit status: 1: {MARK}")), "inject/keystroke/kwtype/exit_1"),
            (DictationError::Inject(format!("keystroke: ydotool: no exit within 2s: {MARK}")), "inject/keystroke/ydotool/timeout"),
            (DictationError::Inject(format!("keystroke: {MARK}: exited with exit status: 1")), "inject/keystroke"),
            (DictationError::Inject(format!("clipboard: {MARK} (os error 32)")), "inject/clipboard/os_error_32"),
            (DictationError::Inject(MARK.into()), "inject"),
            (DictationError::RefineRefused { status: 422, detail: MARK.into() }, "refine/http_422"),
            (unreachable(Outage::Timeout), "asr/timeout"),
            (unreachable(Outage::Network), "asr/network"),
            (unreachable(Outage::Server(502)), "asr/http_502"),
            (DictationError::SelectionTooLong(9000), "selection_too_long/9000"),
            (DictationError::Busy, "busy"),
        ];
        for (error, expected) in cases {
            assert_eq!(failure(&error), expected, "{error:?}");
        }
    }

    #[test]
    fn a_refused_command_is_the_part_of_the_core_and_the_field_that_refused_it() {
        let cases = [
            (CoreError::Vocabulary(VocabularyError::Rules(MARK.into())), "vocabulary/rules"),
            (CoreError::Vocabulary(VocabularyError::Dictionary(MARK.into())), "vocabulary/dictionary"),
            (CoreError::Vocabulary(VocabularyError::Store(format!("/data/{MARK}: No space left on device (os error 28)"))), "vocabulary/store/os_error_28"),
            (CoreError::Scenes(SceneError::Invalid(MARK.into())), "scenes/invalid"),
            (CoreError::Dictation(DictationError::Asr(MARK.into())), "dictation/asr"),
            (CoreError::Settings(format!("{MARK} (os error 13)")), "settings/os_error_13"),
            (CoreError::Invalid(format!("custom.asr_url: {MARK}")), "invalid/custom.asr_url"),
            (CoreError::Invalid(format!("phone take: {MARK}")), "invalid/phone_take"),
            (CoreError::Invalid(format!("{MARK}: refused")), "invalid"),
            (CoreError::Invalid("设备不在线".into()), "invalid/peer_offline"),
            (CoreError::Transport(voltip_transport::TransportError::Closed), "transport/closed"),
            (CoreError::Transport(voltip_transport::TransportError::Endpoint(MARK.into())), "transport/endpoint"),
            (CoreError::NotRunning, "not_running"),
        ];
        for (error, expected) in cases {
            assert_eq!(core(&error), expected, "{error:?}");
        }
    }

    #[test]
    fn json_is_told_by_what_is_wrong_and_where() {
        let read = |text: &str| json(&serde_json::from_str::<Vec<u32>>(text).unwrap_err());
        assert_eq!(read(&format!(r#"["{MARK}"]"#)), format!("data at line 1 column {}", MARK.len() + 3));
        assert_eq!(read("[1,"), "eof at line 1 column 3");
        assert_eq!(read("[1\n;"), "syntax at line 2 column 1");
        let told = Told::from(serde_json::from_str::<Vec<u32>>(&format!(r#"["{MARK}"]"#)).unwrap_err());
        assert!(told.shown.contains(MARK), "the interface keeps the words");
        assert!(!told.logged.contains(MARK));
    }

    #[test]
    fn a_case_is_named_without_what_it_carries() {
        #[derive(Debug)]
        #[allow(dead_code)]
        enum Case {
            Plain,
            TupleOf(String),
            WithFields { text: String },
        }
        let carried = || MARK.to_owned();
        assert_eq!([Case::Plain, Case::TupleOf(carried()), Case::WithFields { text: carried() }].map(|c| variant(&c)), ["Plain", "TupleOf", "WithFields"]);
        assert_eq!(kind(&Case::WithFields { text: carried() }), "with_fields");
        assert_eq!(kind(&ImportFailure::NoAudio), "no_audio");
        // A text of its own has no name.
        assert_eq!(variant(&MARK), "");
    }

    #[test]
    fn words_leave_the_step_and_the_systems_code() {
        assert_eq!(note(&InjectNote::new(ClipboardCode::TargetChanged, MARK)), "target_changed");
        assert_eq!(words(&format!("{MARK}: Permission denied (os error 13)")), "os_error_13");
        assert_eq!(words(MARK), "other");
        assert_eq!(relocation(&format!("无法创建文件夹 D:\\{MARK}：拒绝访问。 (os error 5)")), "create_folder/os_error_5");
        assert_eq!(relocation("所选位置空间不足：移动模型需要 900 MB 空闲空间，当前可用 12 MB"), "no_space");
        assert_eq!(relocation(MARK), "other");
        assert_eq!(import(&ImportFailure::Unreadable { detail: format!("{MARK} (os error 2)") }), "unreadable/os_error_2");
        assert_eq!(import(&ImportFailure::Recognition { detail: MARK.into() }), "recognition");
        assert_eq!(answer(&format!("503 Service Unavailable: {MARK}")), "http_503");
        assert_eq!(answer(&format!("5031: {MARK}")), "other");
        assert_eq!(answer("标记"), "other");
        let (default, chosen) = (PathBuf::from("/data/models"), PathBuf::from(MARK));
        assert_eq!((folder(&default, &default), folder(&chosen, &default)), ("default", "custom"));
    }

    #[tokio::test]
    async fn a_task_that_panicked_does_not_repeat_its_message() {
        let ended = tokio::spawn(async { panic!("{MARK}") }).await.map(|(): ()| ()).unwrap_err();
        assert!(ended.to_string().contains(MARK), "the error itself repeats it");
        assert_eq!(task(&ended), "panicked");
    }
}

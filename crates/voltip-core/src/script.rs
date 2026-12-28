//! Chinese script normalisation of the recogniser's text (docs/dictation.md §17).
//!
//! Recognisers disagree on the script: the default local model (Qwen3-ASR 0.6B through
//! transcribe.cpp, which takes no language hint) answers some Mandarin in Traditional characters
//! where SenseVoice answers the same audio in Simplified. [`normalize`] brings every recogniser's
//! text — whole takes, streaming partials, committed sentences, flushes, `live_inject` remainders —
//! to [`crate::ChineseScript`] right after recognition and before the dictionary corrections, so the
//! dictionary always sees the chosen script.
//!
//! The converter is `ferrous-opencc` (pure-Rust OpenCC, Apache-2.0): `t2s` for Simplified, `s2t` for
//! Traditional, each built once per process on first use (≈ 0.1 ms / 1.6 ms) from the dictionaries
//! embedded at build time. Text without a Han character is returned untouched without looking at a
//! dictionary; a converter that fails to build or panics returns the text unchanged (fail-open).

use std::borrow::Cow;
use std::panic::AssertUnwindSafe;
use std::sync::OnceLock;

use ferrous_opencc::OpenCC;
use ferrous_opencc::config::BuiltinConfig;

use crate::engines::ChineseScript;

static TO_SIMPLIFIED: OnceLock<Option<OpenCC>> = OnceLock::new();
static TO_TRADITIONAL: OnceLock<Option<OpenCC>> = OnceLock::new();

/// A Han ideograph (the characters OpenCC maps between the scripts).
fn is_han(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x3134F)
}

fn converter(script: ChineseScript) -> Option<&'static OpenCC> {
    let (cell, config) = match script {
        ChineseScript::AsIs => return None,
        ChineseScript::Simplified => (&TO_SIMPLIFIED, BuiltinConfig::T2s),
        ChineseScript::Traditional => (&TO_TRADITIONAL, BuiltinConfig::S2t),
    };
    cell.get_or_init(|| match OpenCC::from_config(config) {
        Ok(converter) => Some(converter),
        Err(e) => {
            tracing::warn!(script = script.as_str(), error = %e, "Chinese script converter unavailable; text stays as recognised");
            None
        }
    })
    .as_ref()
}

/// `text` in `script`: borrowed when nothing changes (as-is, no Han character, already in the
/// script, or the converter unavailable), owned otherwise.
pub fn normalize(script: ChineseScript, text: &str) -> Cow<'_, str> {
    if script == ChineseScript::AsIs || !text.chars().any(is_han) {
        return Cow::Borrowed(text);
    }
    let Some(converter) = converter(script) else { return Cow::Borrowed(text) };
    match std::panic::catch_unwind(AssertUnwindSafe(|| converter.convert(text))) {
        Ok(converted) if converted != text => Cow::Owned(converted),
        Ok(_) => Cow::Borrowed(text),
        Err(_) => {
            tracing::warn!(script = script.as_str(), "Chinese script conversion panicked; text stays as recognised");
            Cow::Borrowed(text)
        }
    }
}

/// [`normalize`] into an owned `String`.
pub fn normalized(script: ChineseScript, text: &str) -> String {
    normalize(script, text).into_owned()
}

/// Hiragana or Katakana (without the middle dot ・ and the prolonged sound mark ー, which Chinese
/// text uses too): the text is Japanese, whose kanji the Chinese converters would change.
pub fn has_kana(text: &str) -> bool {
    text.chars().any(|c| matches!(c as u32, 0x3040..=0x309F | 0x30A0..=0x30FA | 0x30FD..=0x30FF | 0x31F0..=0x31FF | 0xFF66..=0xFF9F))
}

/// The writing a language comes out in, as far as the characters tell (docs/dictation.md §21.7).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Writing {
    Chinese,
    Japanese,
    Korean,
    /// Every alphabet: which language of one it is, the letters do not tell.
    Latin,
}

pub(crate) fn writing_of_code(code: &str) -> Writing {
    match code.trim().to_ascii_lowercase().split('-').next().unwrap_or_default() {
        "zh" | "cmn" | "yue" => Writing::Chinese,
        "ja" => Writing::Japanese,
        "ko" => Writing::Korean,
        _ => Writing::Latin,
    }
}

/// The writing most of `text` is in; `None` without a letter. Han, kana and Hangul count by the
/// character, other letters by the word: 「讨论 API 的 design」 is Chinese with two English words.
pub(crate) fn writing_of_text(text: &str) -> Option<Writing> {
    let (mut han, mut hangul, mut latin) = (0usize, 0usize, 0usize);
    let mut in_word = false;
    for c in text.chars() {
        let word_letter = c.is_alphabetic()
            && !matches!(c as u32, 0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F)
            && !is_han(c)
            && !has_kana(c.encode_utf8(&mut [0; 4]));
        if word_letter && !in_word {
            latin += 1;
        }
        in_word = word_letter || (in_word && c == '\'');
        if !c.is_alphabetic() {
            continue;
        }
        match c as u32 {
            0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F => hangul += 1,
            _ if is_han(c) || has_kana(c.encode_utf8(&mut [0; 4])) => han += 1,
            _ => {}
        }
    }
    let most = han.max(hangul).max(latin);
    if most == 0 {
        None
    } else if most == han {
        Some(if has_kana(text) { Writing::Japanese } else { Writing::Chinese })
    } else if most == hangul {
        Some(Writing::Korean)
    } else {
        Some(Writing::Latin)
    }
}

/// Whether a take recognised as `raw` and written in `output` was translated (docs/dictation.md
/// §21.7): the take's language hint names another language, or, without a hint, its letters are
/// in another writing (Chinese, Japanese, Korean, Latin). Two languages of the Latin alphabet
/// cannot be told apart by their letters: without a hint they count as the same.
pub fn translates(raw: &str, spoken: Option<&str>, output: &str) -> bool {
    let primary = |code: &str| code.trim().to_ascii_lowercase().split('-').next().unwrap_or_default().to_owned();
    match spoken.map(str::trim).filter(|s| !s.is_empty()) {
        Some(spoken) => primary(spoken) != primary(output),
        None => writing_of_text(raw).is_some_and(|w| w != writing_of_code(output)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// docs/dictation.md §21.7: a take counts as translated when the spoken language differs from
    /// the output language, by the hint when there is one and by the letters otherwise.
    #[test]
    fn a_translation_is_told_by_the_hint_or_the_letters() {
        assert!(!translates("发到非书群", None, "zh"), "Chinese written in Chinese");
        assert!(!translates("發到飛書群", None, "zh-tw"));
        assert!(translates("let's meet tomorrow", None, "zh"));
        assert!(translates("明天开会", None, "en"));
        assert!(!translates("明天讨论 API 的 design", None, "zh"), "Chinese with two English words");
        assert!(translates("meet 张三 at the office tomorrow", None, "zh"), "English with a Chinese name");
        assert!(translates("明天开会", None, "ja"), "no kana: Chinese, not Japanese");
        assert!(translates("明日会議を開きます", None, "zh"));
        assert!(!translates("明日会議を開きます", None, "ja"));
        assert!(!translates("내일 회의해요", None, "ko"));
        assert!(!translates("see you tomorrow", None, "en"));
        assert!(!translates("à demain", None, "en"), "two Latin languages, no hint: the same");
        assert!(translates("à demain", Some("fr"), "en"), "the hint tells them apart");
        assert!(!translates("明天开会", Some(" ZH "), "zh-cn"));
        assert!(translates("明天开会", Some("zh"), "en"));
        assert!(!translates("123 ...", None, "en"), "no letters: nothing to tell");
        assert!(!has_kana("史蒂夫・乔布斯，ー"), "the middle dot and the long mark are not Japanese alone");
        assert!(has_kana("ひらがな") && has_kana("カタカナ"));
    }

    /// The Qwen3-ASR answer to the public `zh.wav` sample (docs/dictation.md §17).
    const QWEN3_TRADITIONAL: &str = "開放時間：早上九點至下午五點。";
    const SIMPLIFIED: &str = "开放时间：早上九点至下午五点。";

    #[test]
    fn traditional_becomes_simplified_by_default() {
        assert_eq!(ChineseScript::default(), ChineseScript::Simplified);
        assert_eq!(normalize(ChineseScript::Simplified, QWEN3_TRADITIONAL), SIMPLIFIED);
        assert!(matches!(normalize(ChineseScript::Simplified, SIMPLIFIED), Cow::Borrowed(_)), "already simplified: untouched");
        assert_eq!(normalize(ChineseScript::Simplified, "集成在Teams裡面，讓大家更方便"), "集成在Teams里面，让大家更方便");
    }

    #[test]
    fn simplified_becomes_traditional_on_request() {
        assert_eq!(normalize(ChineseScript::Traditional, SIMPLIFIED), QWEN3_TRADITIONAL);
        assert_eq!(normalized(ChineseScript::Traditional, "我想创建一个 good idea"), "我想創建一個 good idea");
    }

    #[test]
    fn as_is_and_non_chinese_text_are_left_alone() {
        assert!(matches!(normalize(ChineseScript::AsIs, QWEN3_TRADITIONAL), Cow::Borrowed(t) if t == QWEN3_TRADITIONAL));
        for script in [ChineseScript::Simplified, ChineseScript::Traditional, ChineseScript::AsIs] {
            for text in ["", "Ship the fix on Friday.", "こんにちは", "안녕하세요", "123 + 456"] {
                assert!(matches!(normalize(script, text), Cow::Borrowed(t) if t == text), "{script:?}: {text}");
            }
        }
        assert!(is_han('開') && is_han('开') && is_han('𠀀') && !is_han('あ') && !is_han('a') && !is_han('，'));
    }
}

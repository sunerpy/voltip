//! The languages a translation is written in (docs/dictation.md §39.2, §39.11): the list the user
//! keeps, the one in use, and the one a text already in that language goes into.

use serde::Deserialize;

use crate::dictation::TranslateInto;
use crate::scenes::{OUTPUT_LANGUAGE_SOURCE, clean_output_language};
use crate::script::{Writing, writing_of_code, writing_of_text};
use crate::settings::{Locale, Settings};

/// Most languages `Settings.translate_targets` holds.
pub const MAX_TRANSLATE_TARGETS: usize = 8;

/// The language in use on an install that never chose one.
pub const DEFAULT_TRANSLATE_TARGET: &str = "en";

/// The list of an install that never chose one.
pub fn default_translate_targets() -> Vec<String> {
    vec![DEFAULT_TRANSLATE_TARGET.to_owned(), "zh".to_owned()]
}

/// The same for a new install whose interface is in English: Chinese first.
pub(crate) fn default_translate_targets_english() -> Vec<String> {
    vec!["zh".to_owned(), DEFAULT_TRANSLATE_TARGET.to_owned()]
}

/// One language of the list as it is saved: a cleaned code. The error is the sentence the
/// interface shows.
fn checked_target(raw: &str) -> Result<String, String> {
    match clean_output_language(raw)? {
        Some(code) if code == OUTPUT_LANGUAGE_SOURCE => Err("翻译的目标语言不能是「跟随原文」".to_owned()),
        Some(code) => Ok(code),
        None => Err("翻译的目标语言不能为空".to_owned()),
    }
}

/// `targets` and `current` as they are saved: each code cleaned, a repeated one dropped, one to
/// [`MAX_TRANSLATE_TARGETS`] of them, `current` one of the list.
pub fn checked_targets(targets: &[String], current: &str) -> Result<(Vec<String>, String), String> {
    let mut list: Vec<String> = Vec::new();
    for raw in targets {
        let code = checked_target(raw)?;
        if !list.contains(&code) {
            list.push(code);
        }
    }
    if list.is_empty() {
        return Err("至少保留一种翻译的目标语言".to_owned());
    }
    if list.len() > MAX_TRANSLATE_TARGETS {
        return Err(format!("翻译的目标语言最多 {MAX_TRANSLATE_TARGETS} 种"));
    }
    let current = checked_target(current)?;
    if !list.contains(&current) {
        return Err(format!("「{current}」不在翻译的目标语言中"));
    }
    Ok((list, current))
}

/// What a selected text that is in the language in use already is translated into (docs/dictation.md
/// §39.11): the next language of the user's list, and with no other one in it the interface's, or
/// Chinese and English for each other.
pub(crate) fn other_target(settings: &Settings) -> String {
    let primary = |code: &str| code.split('-').next().unwrap_or_default().to_ascii_lowercase();
    let target = primary(&settings.translate_target);
    let at = settings.translate_targets.iter().position(|code| *code == settings.translate_target).map_or(0, |at| at + 1);
    let (before, after) = settings.translate_targets.split_at(at);
    if let Some(code) = after.iter().chain(before).find(|code| primary(code) != target) {
        return code.clone();
    }
    let english = target != "en" && (settings.locale == Locale::En || target == "zh");
    if english { "en".to_owned() } else { "zh".to_owned() }
}

/// What the selected `text` is translated into (docs/dictation.md §39.11): `target`, or `other` when
/// it is in `target` already. The characters settle that where one of the two languages has a writing of
/// its own; between two languages of an alphabet the model does.
pub(crate) fn direction(text: &str, target: &str, other: &str) -> TranslateInto {
    let same = writing_of_text(text).is_some_and(|writing| writing == writing_of_code(target));
    match same {
        false => TranslateInto::Language(target.to_owned()),
        true if writing_of_code(target) == Writing::Latin => TranslateInto::OtherThan { target: target.to_owned(), other: other.to_owned() },
        true => TranslateInto::Language(other.to_owned()),
    }
}

/// The language `translation` is in, asked for as `into`, when the model `named` that one, or none.
pub(crate) fn written_in(into: &TranslateInto, named: Option<String>, translation: &str) -> String {
    match into {
        TranslateInto::Language(language) => language.clone(),
        TranslateInto::OtherThan { target, other } => named.unwrap_or_else(|| {
            let writing = writing_of_text(translation);
            let is = |code: &str| writing == Some(writing_of_code(code));
            if is(other) && !is(target) { other.clone() } else { target.clone() }
        }),
    }
}

/// The languages of a settings file made usable: what is no language is left out, an empty list is
/// the default one, and the language in use is one of the list (its first when it is not).
pub(crate) fn tidy(settings: &mut Settings) {
    let mut list: Vec<String> = Vec::new();
    for code in settings.translate_targets.iter().filter_map(|raw| checked_target(raw).ok()) {
        if !list.contains(&code) && list.len() < MAX_TRANSLATE_TARGETS {
            list.push(code);
        }
    }
    if list.is_empty() {
        list = default_translate_targets();
    }
    let current = checked_target(&settings.translate_target).ok().filter(|code| list.contains(code));
    settings.translate_target = current.unwrap_or_else(|| list[0].clone());
    settings.translate_targets = list;
}

/// `Settings.translate_targets` from a settings file: the texts of the list, whatever else is in
/// it; never a reason to set the whole file aside.
pub(crate) fn lenient_targets<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_array().map(|list| list.iter().filter_map(serde_json::Value::as_str).map(str::to_owned).collect()).unwrap_or_default())
}

/// `Settings.translate_target` from a settings file, read the same way.
pub(crate) fn lenient_target<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().unwrap_or_default().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(codes: &[&str]) -> Vec<String> {
        codes.iter().map(|c| (*c).to_owned()).collect()
    }

    #[test]
    fn a_list_is_cleaned_ordered_and_holds_the_language_in_use() {
        assert_eq!(checked_targets(&list(&[" EN ", "zh", "en", "ja"]), "JA").unwrap(), (list(&["en", "zh", "ja"]), "ja".to_owned()));
        let refused = |targets: &[&str], current: &str| checked_targets(&list(targets), current).unwrap_err();
        assert_eq!(refused(&[], "en"), "至少保留一种翻译的目标语言");
        assert_eq!(refused(&["en", "source"], "en"), "翻译的目标语言不能是「跟随原文」");
        assert_eq!(refused(&["en", " "], "en"), "翻译的目标语言不能为空");
        assert!(refused(&["en", "英语"], "en").contains("无效"));
        assert!(refused(&["auto"], "auto").contains("无效"), "`auto` is a recognition hint, not a language to write in");
        assert_eq!(refused(&["en"], "zh"), "「zh」不在翻译的目标语言中");
        let nine = ["en", "zh", "ja", "ko", "fr", "de", "es", "it", "pt"];
        assert_eq!(refused(&nine, "en"), "翻译的目标语言最多 8 种");
        assert_eq!(checked_targets(&list(&nine[..8]), "it").unwrap().0.len(), 8);
        let repeated = ["en", "zh", "ja", "ko", "fr", "de", "es", "it", "EN"];
        assert_eq!(checked_targets(&list(&repeated), "en").unwrap().0.len(), 8, "a repeated one is dropped before they are counted");
    }

    #[test]
    fn a_text_in_the_language_in_use_goes_into_the_next_one() {
        let other = |targets: &[&str], current: &str, locale: Locale| {
            other_target(&Settings { translate_targets: list(targets), translate_target: current.to_owned(), locale, ..Settings::default() })
        };
        assert_eq!(other(&["en", "zh"], "en", Locale::System), "zh");
        assert_eq!(other(&["en", "zh"], "zh", Locale::System), "en");
        assert_eq!(other(&["en", "ja", "zh"], "ja", Locale::System), "zh", "the one after it");
        assert_eq!(other(&["en", "ja", "zh"], "zh", Locale::System), "en", "and round again");
        assert_eq!(other(&["en-us", "en-gb", "fr"], "en-us", Locale::System), "fr", "a variant of the same language is no other language");
        // With no other language in the list.
        assert_eq!(other(&["en"], "en", Locale::En), "zh");
        assert_eq!(other(&["ja"], "ja", Locale::En), "en");
        assert_eq!(other(&["ja"], "ja", Locale::ZhCn), "zh");
        assert_eq!(other(&["zh-tw"], "zh-tw", Locale::ZhTw), "en");
    }

    #[test]
    fn the_characters_tell_the_direction_where_they_can() {
        let into = |code: &str| TranslateInto::Language(code.to_owned());
        assert_eq!(direction("这个需求先别 merge，等 e2e 跑完", "en", "zh"), into("en"));
        assert_eq!(direction("Ship it once the test is fixed.", "zh", "en"), into("zh"));
        assert_eq!(direction("修好测试再发布", "zh", "en"), into("en"), "Chinese already");
        assert_eq!(direction("来週の会議は延期です", "zh", "en"), into("zh"));
        assert_eq!(direction("来週の会議は延期です", "ja", "zh"), into("zh"));
        assert_eq!(direction("회의가 연기되었습니다", "ko", "en"), into("en"));
        assert_eq!(direction("12:30 — 14:00", "zh", "en"), into("zh"), "no letters: as asked");
        // English, French and Russian: an alphabet does not say which.
        let either = TranslateInto::OtherThan { target: "en".to_owned(), other: "zh".to_owned() };
        for text in ["Ship it once the test is fixed.", "La réunion est reportée.", "Встреча перенесена."] {
            assert_eq!(direction(text, "en", "zh"), either, "{text}");
        }
    }

    #[test]
    fn the_language_of_a_translation_is_the_named_one_or_what_its_characters_say() {
        let either = TranslateInto::OtherThan { target: "en".to_owned(), other: "zh".to_owned() };
        assert_eq!(written_in(&TranslateInto::Language("ja".to_owned()), None, "会議"), "ja");
        assert_eq!(written_in(&either, Some("zh".to_owned()), "API"), "zh");
        assert_eq!(written_in(&either, None, "修好测试再发布。"), "zh");
        assert_eq!(written_in(&either, None, "The meeting is postponed."), "en");
        let latin = TranslateInto::OtherThan { target: "en".to_owned(), other: "fr".to_owned() };
        assert_eq!(written_in(&latin, None, "La réunion est reportée."), "en", "nothing tells: the language in use");
    }

    #[test]
    fn a_files_languages_are_made_usable() {
        let tidied = |targets: &[&str], current: &str| {
            let mut settings = Settings { translate_targets: list(targets), translate_target: current.to_owned(), ..Settings::default() };
            tidy(&mut settings);
            (settings.translate_targets, settings.translate_target)
        };
        assert_eq!(tidied(&["ja", "source", "??", "JA", "en"], "en"), (list(&["ja", "en"]), "en".to_owned()));
        assert_eq!(tidied(&["ja", "en"], "ko"), (list(&["ja", "en"]), "ja".to_owned()));
        assert_eq!(tidied(&[], ""), (list(&["en", "zh"]), "en".to_owned()));
        assert_eq!(tidied(&["en", "zh", "ja", "ko", "fr", "de", "es", "it", "pt"], "pt").0.len(), 8);
    }
}

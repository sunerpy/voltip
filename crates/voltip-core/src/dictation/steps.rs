//! The steps a recognised take's text goes through (docs/dictation.md §16.3, §17, §21, §22):
//! recognition brought to the take's Chinese script, the dictionary, the clean-up and the rules.
//! The engine's pipeline and the local speech service (§23) both run them, so the same audio with
//! the same settings gives the same text whichever of the two received it.

use super::RefineFailure;
use super::long;
use super::ports::{AsrNote, DictationError, RefineHints, Refiner, SwitchReason, Transcriber};
use crate::engines::{ChineseScript, models_page};
use crate::providers::ProviderId;
use crate::script::{has_kana, normalized};
use crate::vocabulary::{Step, StepFallback, Vocabulary};

/// Why a requested clean-up did not run: no clean-up service is configured.
pub const REFINE_UNCONFIGURED: &str = concat!("尚未配置 AI 服务，已保留原文。请在", models_page!("润色与问答模型"), "添加并设为当前");
/// Why a clean-up's text was not used: the service answered with nothing.
pub const REFINE_EMPTY: &str = "润色返回空文本，已使用原文";
/// Why a clean-up's text was not used, when no explanation came with the failure.
pub const REFINE_FAILED: &str = "润色失败，已使用原文";

/// What recognition gave: the text in the take's script (trimmed), the round trip and the model
/// the client reports.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recognised {
    /// The recogniser's text, trimmed and in the take's script.
    pub text: String,
    /// Round trip of the request, milliseconds.
    pub asr_ms: u64,
    /// The model that recognised it, when the client says.
    pub model: Option<String>,
    /// How an on-device recogniser got it, when that is worth telling (docs/dictation.md §29).
    pub note: Option<AsrNote>,
    /// Whose model it was, when a fallback chain says (docs/dictation.md §3.14).
    pub provider: Option<ProviderId>,
    /// Why a fallback model recognised it.
    pub fallback: Option<SwitchReason>,
    /// The request carried the glossary (docs/dictation.md §30.6).
    pub glossary_sent: bool,
}

/// Recognise `wav` with the take's `language` hint and the vocabulary's `glossary`, and bring the
/// text to `script` (§17) before anything else touches it; `call` says what for and where the take
/// came from (the usage record, §27).
pub async fn recognize(
    transcriber: &dyn Transcriber,
    wav: &[u8],
    language: Option<&str>,
    glossary: &[String],
    script: ChineseScript,
    call: &crate::usage::AsrCall,
) -> Result<Recognised, DictationError> {
    let t = transcriber.transcribe_as(wav, language, glossary, call).await?;
    Ok(Recognised {
        text: normalized(script, t.text.trim()),
        asr_ms: t.latency_ms,
        model: t.model,
        note: t.backend_note,
        provider: t.provider,
        fallback: t.fallback,
        glossary_sent: t.glossary_sent,
    })
}

/// Log a vocabulary step that fell back to its input (docs/dictation.md §16.3); the take goes on.
pub fn note_fallback(step: &Step, what: &str) {
    if let Some(StepFallback { reason, rule }) = step.fallback {
        tracing::warn!(step = what, rule = rule.map(tracing::field::display), reason, "vocabulary step fell back to the unmodified text");
    }
}

/// The dictionary on the recognised text (§16.3).
pub fn correct(vocabulary: &Vocabulary, text: &str) -> Step {
    let step = vocabulary.correct(text);
    note_fallback(&step, "dictionary");
    step
}

/// The replacement rules on the text about to leave (§16.3).
pub fn apply_rules(vocabulary: &Vocabulary, text: &str) -> Step {
    let step = vocabulary.apply_rules(text);
    note_fallback(&step, "rules");
    step
}

/// Whether the clean-up runs on a text, decided before it starts (the engine announces the
/// refining stage only for [`RefinePlan::Run`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RefinePlan {
    /// Ask the refiner.
    Run,
    /// Leave the text as it is; `failure` says why when a clean-up was asked for.
    Skip {
        /// [`RefineFailure::TooLong`] or [`RefineFailure::Unconfigured`]; `None` when none was
        /// asked for.
        failure: Option<RefineFailure>,
    },
}

/// Only a known personal LLM can accept a long transcript or selection. The user's own Groq
/// account and endpoints such as Ollama count, whether or not the endpoint needs a key.
pub(super) fn personal_llm(provider: Option<ProviderId>) -> bool {
    provider.is_some_and(|p| p != ProviderId::Builtin)
}

/// The conservative plan when the caller cannot identify the LLM provider.
pub fn plan_refine(refiner_present: bool, requested: bool, long_take: bool, text: &str) -> RefinePlan {
    plan_refine_for(None, refiner_present, requested, long_take, text)
}

/// Without a refiner the reason is that none is set up, at any length (§3.19). With one, only the
/// built-in service skips the clean-up of a long recording over its limit (§22). `provider` is the
/// selected LLM of this particular job, including a one-off retake.
pub(crate) fn plan_refine_for(provider: Option<ProviderId>, refiner_present: bool, requested: bool, long_take: bool, text: &str) -> RefinePlan {
    if !refiner_present {
        return RefinePlan::Skip { failure: requested.then_some(RefineFailure::Unconfigured) };
    }
    let too_long = long_take && !personal_llm(provider) && text.chars().count() > long::REFINE_MAX_CHARS;
    if too_long {
        return RefinePlan::Skip { failure: requested.then_some(RefineFailure::TooLong) };
    }
    RefinePlan::Run
}

/// What the clean-up did to a text.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct CleanUp {
    /// The refined text, or the input when nothing usable came back.
    pub text: String,
    /// The refiner's text is the one in `text`.
    pub refined: bool,
    /// Round trip of the request, when one answered.
    pub refine_ms: Option<u64>,
    /// Why the input was kept.
    pub refine_error: Option<String>,
    /// The kind of `refine_error` (docs/dictation.md §3.6).
    pub refine_failure: Option<RefineFailure>,
    /// The model that answered with the text in `text`.
    pub refine_model: Option<String>,
    /// Whose model it was, when a fallback chain says (docs/dictation.md §3.14).
    pub refine_provider: Option<ProviderId>,
    /// Why a fallback model wrote it.
    pub refine_fallback: Option<SwitchReason>,
}

impl CleanUp {
    /// `text` kept as it is, for `failure` (none: no clean-up was asked for); `refine_error` is the
    /// sentence that says so.
    pub fn skipped(text: &str, failure: Option<RefineFailure>) -> Self {
        let reason = |failure: RefineFailure| match failure {
            RefineFailure::TooLong => long::REFINE_SKIPPED,
            RefineFailure::Empty => REFINE_EMPTY,
            RefineFailure::Unconfigured => REFINE_UNCONFIGURED,
            // A failed request carries the service's own explanation (`run_refine`).
            RefineFailure::RateLimited | RefineFailure::Quota | RefineFailure::Truncated | RefineFailure::Closed | RefineFailure::Failed => REFINE_FAILED,
        };
        Self { text: text.to_owned(), refine_error: failure.map(|f| reason(f).to_owned()), refine_failure: failure, ..Self::default() }
    }

    /// `text` kept as it is because the built-in clean-up closed before it was asked (docs/dictation.md
    /// §3.19). No request went out, so there is no explanation of the service's to keep: the kind says it.
    pub fn closed(text: &str) -> Self {
        Self { text: text.to_owned(), refine_failure: Some(RefineFailure::Closed), ..Self::default() }
    }
}

/// Whether the clean-up was asked to write Chinese the speaker may not have said
/// (docs/dictation.md §21.7): an output language of Chinese, or 中英互译 with the speaker's own
/// language. Other clean-ups work on text already in the take's script, and a scene instruction
/// asking for the other script outranks the setting there.
fn translates_into_chinese(hints: &RefineHints) -> bool {
    match hints.output_language.as_deref() {
        Some(code) => matches!(code.split('-').next(), Some("zh" | "cmn" | "yue")),
        None => hints.preset == crate::presets::TakePreset::Builtin(crate::presets::BuiltinPreset::Translate),
    }
}

/// A term of a built-in scene's pack (§18.10): written once, in Simplified, for every user.
fn is_pack_term(term: &str) -> bool {
    crate::scenes::BuiltinScene::ALL.iter().any(|scene| crate::vocabulary::packs::terms(*scene).contains(&term))
}

/// The clean-up's answer in the take's `script` (docs/dictation.md §17, §21.7): a translation into
/// Chinese has no recogniser before it, and a model writes Chinese in its own script, so its Chinese
/// is brought to the script like the recogniser's. The dictionary's terms keep the spelling the
/// user gave them (§16.3); a built-in scene's pack does not, and Japanese text is left as it came.
pub fn refined_in_script(script: ChineseScript, hints: &RefineHints, text: &str) -> String {
    if script == ChineseScript::AsIs || !translates_into_chinese(hints) || has_kana(text) {
        return text.to_owned();
    }
    normalized_keeping(script, text, &hints.glossary)
}

/// `text` in `script`, except where one of the user's `terms` stands: a term the conversion would
/// change is copied as it is, the text around it converted.
fn normalized_keeping(script: ChineseScript, text: &str, terms: &[String]) -> String {
    let mut kept: Vec<&str> = terms.iter().map(|t| t.trim()).filter(|t| !t.is_empty() && !is_pack_term(t) && normalized(script, t) != *t).collect();
    if kept.is_empty() {
        return normalized(script, text);
    }
    kept.sort_by_key(|t| std::cmp::Reverse(t.len()));
    let (mut out, mut start, mut at) = (String::with_capacity(text.len()), 0, 0);
    while at < text.len() {
        match kept.iter().find(|t| text[at..].starts_with(**t)) {
            Some(term) => {
                out.push_str(&normalized(script, &text[start..at]));
                out.push_str(term);
                at += term.len();
                start = at;
            }
            None => at += text[at..].chars().next().map_or(1, char::len_utf8),
        }
    }
    out.push_str(&normalized(script, &text[start..]));
    out
}

/// Ask `refiner` to clean `text` (already corrected by the dictionary) up with `hints`, and bring
/// its answer to the take's `script` ([`refined_in_script`]). A failure or an empty answer keeps
/// `text`: the clean-up never stops a take (§2), and a take it would have translated stays in the
/// speaker's language.
pub async fn run_refine(refiner: &dyn Refiner, text: &str, hints: &RefineHints, script: ChineseScript) -> CleanUp {
    match refiner.refine(text, hints).await {
        Ok(out) => {
            let cleaned = out.text.trim();
            if cleaned.is_empty() {
                CleanUp { refine_ms: Some(out.latency_ms), ..CleanUp::skipped(text, Some(RefineFailure::Empty)) }
            } else {
                CleanUp {
                    text: refined_in_script(script, hints, cleaned),
                    refined: true,
                    refine_ms: Some(out.latency_ms),
                    refine_error: None,
                    refine_failure: None,
                    refine_model: Some(out.model),
                    refine_provider: out.provider,
                    refine_fallback: out.fallback,
                }
            }
        }
        Err(e) => {
            let failure = RefineFailure::of(&e);
            tracing::warn!(?failure, "refine failed; keeping the raw transcript");
            CleanUp { text: text.to_owned(), refine_error: Some(e.to_string()), refine_failure: Some(failure), ..CleanUp::default() }
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use crate::dictation::fakes::{FakeRefiner, FakeTranscriber};

    #[tokio::test]
    async fn recognition_brings_the_text_to_the_script_before_anything_else() {
        let transcriber = FakeTranscriber::ok(" 這個測試 ");
        let wav = crate::dictation::wav::encode_pcm16(&[1000; 1600], 16_000);
        let simplified = recognize(&transcriber, &wav, Some("zh"), &[], ChineseScript::Simplified, &crate::usage::AsrCall::default()).await.unwrap();
        assert_eq!(simplified.text, "这个测试");
        let as_is = recognize(&transcriber, &wav, None, &[], ChineseScript::AsIs, &crate::usage::AsrCall::default()).await.unwrap();
        assert_eq!(as_is.text, "這個測試");
    }

    /// docs/dictation.md §21.7: the clean-up's Chinese gets the take's script when it was asked to
    /// write Chinese (an output language of Chinese, 中英互译 following the speaker); a dictionary
    /// term keeps its own spelling wherever it stands, the longer of two overlapping terms first,
    /// and a built-in scene's pack does not; other clean-ups, text in another language and
    /// Japanese are left as the model wrote them.
    #[test]
    fn the_clean_ups_chinese_gets_the_script_and_the_terms_their_spelling() {
        use crate::presets::{BuiltinPreset, TakePreset};
        let hints = |glossary: &[&str], output: Option<&str>| RefineHints {
            glossary: glossary.iter().map(|t| (*t).to_owned()).collect(),
            output_language: output.map(str::to_owned),
            ..RefineHints::default()
        };
        let (simplified, traditional) = (ChineseScript::Simplified, ChineseScript::Traditional);
        assert_eq!(refined_in_script(traditional, &hints(&[], Some("zh")), "开会时间"), "開會時間");
        assert_eq!(refined_in_script(traditional, &hints(&[], Some("yue")), "开会"), "開會");
        assert_eq!(refined_in_script(ChineseScript::AsIs, &hints(&[], Some("zh")), "开會"), "开會");
        assert_eq!(refined_in_script(simplified, &hints(&[], Some("en")), "Meet in 會議室"), "Meet in 會議室");
        assert_eq!(refined_in_script(simplified, &hints(&[], Some("zh")), "会議を開きます"), "会議を開きます");
        // Following the speaker: a scene instruction asking for the other script keeps it…
        assert_eq!(refined_in_script(simplified, &hints(&[], None), "明天下午三點開會"), "明天下午三點開會");
        // …and 中英互译's Chinese, translated from English, gets the script.
        let translate = RefineHints { preset: TakePreset::Builtin(BuiltinPreset::Translate), ..hints(&[], None) };
        assert_eq!(refined_in_script(traditional, &translate, "我们明天开会。"), "我們明天開會。");
        let terms = hints(&["臺北", "臺北車站", "  ", "Voltip"], Some("zh-cn"));
        assert_eq!(refined_in_script(simplified, &terms, "從臺北車站到臺北市開會"), "从臺北車站到臺北市开会");
        assert_eq!(refined_in_script(simplified, &terms, "臺北"), "臺北");
        assert_eq!(refined_in_script(simplified, &terms, "Voltip 開會"), "Voltip 开会", "a term the script leaves alone changes nothing");
        // regression (review 2026-12-22): a built-in pack's Simplified terms were kept as typed by
        // the user, and a Traditional user got 「請明天交周报」.
        let pack = crate::vocabulary::packs::terms(crate::scenes::BuiltinScene::Office);
        assert!(pack.contains(&"周报"));
        assert_eq!(refined_in_script(traditional, &hints(pack, Some("zh")), "请明天交周报"), "請明天交週報");
    }

    #[tokio::test]
    async fn the_clean_ups_answer_comes_back_in_the_script() {
        let hints = RefineHints { output_language: Some("zh".into()), ..RefineHints::default() };
        let done = run_refine(&FakeRefiner::ok("開會。"), "开会", &hints, ChineseScript::Simplified).await;
        assert_eq!((done.text.as_str(), done.refined), ("开会。", true));
        let failed = run_refine(&FakeRefiner::err("down"), "開會", &hints, ChineseScript::Simplified).await;
        assert_eq!(failed.text, "開會", "a failure keeps the input as it is");
    }

    #[test]
    fn the_plan_follows_the_request_the_refiner_and_the_length() {
        assert_eq!(plan_refine(true, true, false, "短"), RefinePlan::Run);
        assert_eq!(plan_refine(false, true, false, "短"), RefinePlan::Skip { failure: Some(RefineFailure::Unconfigured) });
        assert_eq!(plan_refine(false, false, false, "短"), RefinePlan::Skip { failure: None });
        let long_text = "字".repeat(long::REFINE_MAX_CHARS + 1);
        assert_eq!(plan_refine(true, true, true, &long_text), RefinePlan::Skip { failure: Some(RefineFailure::TooLong) });
        assert_eq!(plan_refine(false, true, true, &long_text), RefinePlan::Skip { failure: Some(RefineFailure::Unconfigured) });
        assert_eq!(plan_refine(true, true, false, &long_text), RefinePlan::Run, "only a long take has the limit");
    }

    /// docs/dictation.md §3.19: the length was looked at before whether anything could clean the
    /// text up, so a long take with no service was told of the built-in service's limit.
    #[test]
    fn regression_without_a_service_a_long_text_is_unconfigured_not_too_long() {
        let over = "字".repeat(long::REFINE_MAX_CHARS + 1);
        for provider in [None, Some(ProviderId::Builtin), Some(ProviderId::Groq)] {
            assert_eq!(plan_refine_for(provider, false, true, true, &over), RefinePlan::Skip { failure: Some(RefineFailure::Unconfigured) }, "{provider:?}");
            assert_eq!(plan_refine_for(provider, false, false, true, &over), RefinePlan::Skip { failure: None }, "{provider:?}: nothing was asked for");
        }
    }

    // Issue #299: the same corrected text is admitted for a personal provider. A personal
    // Groq account is distinct from the shared service regardless of which model it serves.
    #[test]
    fn regression_issue_299_only_a_shared_long_take_is_limited() {
        let at_limit = "😀".repeat(long::REFINE_MAX_CHARS);
        let over = format!("{at_limit}字");
        let builtin = Some(ProviderId::Builtin);
        assert_eq!(plan_refine_for(builtin, true, true, true, &at_limit), RefinePlan::Run);
        assert_eq!(plan_refine_for(builtin, true, true, true, &over), RefinePlan::Skip { failure: Some(RefineFailure::TooLong) });
        assert_eq!(plan_refine_for(builtin, true, true, false, &over), RefinePlan::Run);
        assert_eq!(plan_refine_for(builtin, false, false, true, &over), RefinePlan::Skip { failure: None });
        for provider in [ProviderId::Groq, ProviderId::Custom, ProviderId::Ollama] {
            assert_eq!(plan_refine_for(Some(provider), true, true, true, &over), RefinePlan::Run);
            assert_eq!(plan_refine_for(Some(provider), false, true, true, &over), RefinePlan::Skip { failure: Some(RefineFailure::Unconfigured) });
        }
    }

    #[tokio::test]
    async fn a_failed_or_empty_clean_up_keeps_the_text() {
        let hints = RefineHints::default();
        let ok = run_refine(&FakeRefiner::ok("整理好了。"), "整理好了", &hints, ChineseScript::Simplified).await;
        assert!(ok.refined && ok.text == "整理好了。" && ok.refine_model.is_some() && ok.refine_error.is_none());
        let empty = run_refine(&FakeRefiner::ok("  "), "原文", &hints, ChineseScript::Simplified).await;
        assert_eq!((empty.text.as_str(), empty.refined, empty.refine_error.as_deref()), ("原文", false, Some(REFINE_EMPTY)));
        let failed = run_refine(&FakeRefiner::err("down"), "原文", &hints, ChineseScript::Simplified).await;
        assert_eq!((failed.text.as_str(), failed.refined, failed.refine_ms), ("原文", false, None));
        assert!(failed.refine_error.is_some());
        // docs/dictation.md §3.6: each kept text says why by kind, the detail stays the sentence.
        assert_eq!((ok.refine_failure, empty.refine_failure, failed.refine_failure), (None, Some(RefineFailure::Empty), Some(RefineFailure::Failed)));
        let busy = run_refine(&FakeRefiner::rate_limited(), "原文", &hints, ChineseScript::Simplified).await;
        assert_eq!((busy.text.as_str(), busy.refined, busy.refine_failure), ("原文", false, Some(RefineFailure::RateLimited)));
        assert!(busy.refine_error.as_deref().is_some_and(|e| e.starts_with("请求过于频繁")), "{busy:?}");
        let quota = run_refine(&FakeRefiner::quota(), "原文", &hints, ChineseScript::Simplified).await;
        assert_eq!(quota.refine_failure, Some(RefineFailure::Quota));
        // §3.12: a cut-off answer is not used; the raw text goes on with its own kind.
        let cut = run_refine(&FakeRefiner::truncated(), "原文", &hints, ChineseScript::Simplified).await;
        assert_eq!((cut.text.as_str(), cut.refined, cut.refine_failure), ("原文", false, Some(RefineFailure::Truncated)));
        let skipped = CleanUp::skipped("原文", Some(RefineFailure::TooLong));
        assert_eq!((skipped.refine_error.as_deref(), skipped.refine_failure), (Some(long::REFINE_SKIPPED), Some(RefineFailure::TooLong)));
        let unconfigured = CleanUp::skipped("原文", Some(RefineFailure::Unconfigured));
        assert_eq!(unconfigured.refine_error.as_deref(), Some(REFINE_UNCONFIGURED));
        assert_eq!(CleanUp::skipped("原文", Some(RefineFailure::Failed)).refine_error.as_deref(), Some(REFINE_FAILED));
        assert_eq!(CleanUp::skipped("原文", None), CleanUp { text: "原文".into(), ..CleanUp::default() });
    }
}

//! One change to the engine settings (docs/frontend.md §3, `settings_patch_engines`): only the
//! fields the user changed, put into the settings the core holds when the command arrives.
//!
//! The windows used to write the whole [`EngineSettings`] back for one switch. The main window and
//! 设置's own window each hold a copy, and a copy that had not taken over the other window's change
//! yet undid it. A patch does not carry what the user did not touch.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::engines::EngineSettings;

/// The fields of [`EngineSettings`] a patch may name, and the settings with every one of them
/// written: the settings file leaves the defaults out, a change back to one has to name it. The
/// destructuring keeps the list complete: a field added to the settings and not here does not
/// compile.
macro_rules! engine_fields {
    ($($name:ident),+ $(,)?) => {
        const FIELDS: &[&str] = &[$(stringify!($name)),+];

        fn fields_of(settings: &EngineSettings) -> Result<Map<String, Value>, String> {
            let EngineSettings { $($name),+ } = settings;
            let mut fields = Map::new();
            $(
                let value = serde_json::to_value($name).map_err(|e| format!(concat!(stringify!($name), ": {}"), e))?;
                fields.insert(stringify!($name).to_owned(), value);
            )+
            Ok(fields)
        }
    };
}

engine_fields!(
    asr_provider,
    llm_provider,
    refine_enabled,
    refine_preset,
    providers,
    local_model,
    local_device,
    local_gpu,
    local_threads,
    language,
    provider_preview,
    local_preview,
    output_mode,
    vad_trim,
    chinese_script,
    output_language,
    inject,
    clipboard_after,
    switched_window,
    insert_check,
    result_cards_stay,
    follow_edits,
    done_dwell_ms,
    asr_fallback,
    llm_fallback,
);

/// The field whose entries are changed one by one: a patch names the providers it changes.
const PROVIDERS: &str = "providers";

/// Some fields of [`EngineSettings`] with their new values, as JSON. `null` takes an optional
/// choice back to its default; in `providers`, each entry replaces that provider's settings and
/// `null` removes them, while the providers not named stay as they are. A name the settings do not
/// have, or a value the field cannot hold, is refused when the patch is read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct EngineSettingsPatch(Map<String, Value>);

impl EngineSettingsPatch {
    /// The patch that makes `after` out of `before`.
    ///
    /// # Errors
    /// The settings cannot be written as JSON.
    pub fn between(before: &EngineSettings, after: &EngineSettings) -> Result<Self, String> {
        let (before, mut patch) = (fields_of(before)?, fields_of(after)?);
        patch.retain(|field, value| before.get(field) != Some(value));
        if let Some(providers) = patch.get_mut(PROVIDERS) {
            *providers = entries_between(before.get(PROVIDERS), providers);
        }
        Ok(Self(patch))
    }

    /// It names no field: there is nothing to change.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `current` with this patch in it.
    ///
    /// # Errors
    /// A field the settings do not have, or a value it cannot hold; the text names the field.
    pub fn apply(&self, current: &EngineSettings) -> Result<EngineSettings, String> {
        let mut settings = current.clone();
        // One field at a time, so that a refusal names the field it is about.
        for (field, value) in &self.0 {
            if !FIELDS.contains(&field.as_str()) {
                return Err(format!("{field}: 引擎设置中没有这一项"));
            }
            let mut fields = fields_of(&settings)?;
            let value = if field == PROVIDERS { merged_entries(fields.remove(field), value)? } else { value.clone() };
            fields.insert(field.clone(), value);
            settings = serde_json::from_value(Value::Object(fields)).map_err(|e| format!("{field}: {e}"))?;
        }
        Ok(settings)
    }
}

impl<'de> Deserialize<'de> for EngineSettingsPatch {
    /// A patch the settings cannot take is refused here, at the bridge, before it is a command.
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let patch = Self(Map::deserialize(deserializer)?);
        patch.apply(&EngineSettings::default()).map_err(D::Error::custom)?;
        Ok(patch)
    }
}

fn entries_between(before: Option<&Value>, after: &Value) -> Value {
    let empty = Map::new();
    let before = before.and_then(Value::as_object).unwrap_or(&empty);
    let after = after.as_object().unwrap_or(&empty);
    let mut entries = Map::new();
    for (provider, entry) in after {
        if before.get(provider) != Some(entry) {
            entries.insert(provider.clone(), entry.clone());
        }
    }
    for provider in before.keys().filter(|provider| !after.contains_key(*provider)) {
        entries.insert(provider.clone(), Value::Null);
    }
    Value::Object(entries)
}

fn merged_entries(current: Option<Value>, patch: &Value) -> Result<Value, String> {
    let Value::Object(patch) = patch else {
        return Err(format!("{PROVIDERS}: 应为按服务商列出的设置"));
    };
    let mut entries = match current {
        Some(Value::Object(entries)) => entries,
        _ => Map::new(),
    };
    for (provider, entry) in patch {
        if entry.is_null() {
            entries.remove(provider);
        } else {
            entries.insert(provider.clone(), entry.clone());
        }
    }
    Ok(Value::Object(entries))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::engines::{ClipboardAfter, FallbackModel, FallbackSettings, InjectMode, OutputMode, ProviderSettings, SwitchedWindow};
    use crate::providers::ProviderId;

    fn patch(value: Value) -> EngineSettingsPatch {
        serde_json::from_value(value).expect("a patch the settings take")
    }

    fn model(name: &str) -> ProviderSettings {
        ProviderSettings { asr_model: Some(name.into()), ..ProviderSettings::default() }
    }

    fn two_providers() -> EngineSettings {
        EngineSettings {
            language: Some("zh".into()),
            providers: [(ProviderId::Groq, model("whisper-large-v3")), (ProviderId::Openai, model("gpt-4o-transcribe"))].into(),
            ..EngineSettings::default()
        }
    }

    #[test]
    fn only_the_named_fields_change() {
        let current = two_providers();
        let next = patch(json!({ "refine_enabled": false, "output_mode": "live_inject" })).apply(&current).unwrap();
        assert_eq!(next, EngineSettings { refine_enabled: false, output_mode: OutputMode::LiveInject, ..current.clone() });
        assert_eq!(patch(json!({})).apply(&current).unwrap(), current, "an empty patch changes nothing");
        assert!(patch(json!({})).is_empty() && !patch(json!({ "refine_enabled": false })).is_empty());
    }

    #[test]
    fn null_takes_an_optional_choice_back_and_is_no_value_for_the_others() {
        let current = two_providers();
        assert_eq!(patch(json!({ "language": null })).apply(&current).unwrap(), EngineSettings { language: None, ..current });
        for field in ["refine_enabled", "output_mode", "done_dwell_ms", "asr_fallback", "providers"] {
            let refused = serde_json::from_value::<EngineSettingsPatch>(json!({ field: null })).unwrap_err().to_string();
            assert!(refused.contains(field), "{refused}");
        }
    }

    #[test]
    fn a_provider_entry_replaces_its_own_and_leaves_the_others() {
        let next =
            patch(json!({ "providers": { "groq": { "asr_model": "whisper-large-v3-turbo" }, "openai": null, "deepseek": { "llm_model": "deepseek-chat" } } }))
                .apply(&two_providers())
                .unwrap();
        assert_eq!(next.providers.keys().copied().collect::<Vec<_>>().len(), 2);
        assert_eq!(next.providers.get(&ProviderId::Groq), Some(&model("whisper-large-v3-turbo")));
        assert_eq!(next.providers.get(&ProviderId::Openai), None);
        assert_eq!(next.providers.get(&ProviderId::Deepseek).and_then(|p| p.llm_model.as_deref()), Some("deepseek-chat"));
    }

    /// An unknown name is an error, never a change that is lost without a word; so is the switch
    /// older files hold, which only a settings file may carry.
    #[test]
    fn an_unknown_field_or_value_is_refused_by_name() {
        for (bad, named) in [
            (json!({ "refine_enable": true }), "refine_enable"),
            (json!({ "live_preview": false }), "live_preview"),
            (json!({ "inject": "typing" }), "inject"),
            (json!({ "providers": { "nobody": {} } }), "providers"),
            (json!({ "providers": [] }), "providers"),
        ] {
            let refused = serde_json::from_value::<EngineSettingsPatch>(bad.clone()).unwrap_err().to_string();
            assert!(refused.contains(named), "{bad}: {refused}");
        }
        assert!(serde_json::from_value::<EngineSettingsPatch>(json!(["refine_enabled"])).is_err());
    }

    /// Every field differs in one of the two directions: a field left at its default is not written,
    /// and the patch still has to say what it becomes.
    #[test]
    fn the_patch_between_two_settings_makes_the_second_out_of_the_first() {
        let list = FallbackSettings { enabled: true, on_outage: true, models: vec![FallbackModel { provider: ProviderId::Groq, model: "m".into() }] };
        let far = EngineSettings {
            asr_provider: ProviderId::Groq,
            llm_provider: ProviderId::Openai,
            refine_enabled: false,
            refine_preset: serde_json::from_value(json!("translate")).unwrap(),
            local_model: Some("paraformer-zh".into()),
            local_device: serde_json::from_value(json!("cpu")).unwrap(),
            local_gpu: Some("GPU".into()),
            local_threads: Some(4),
            provider_preview: false,
            local_preview: false,
            output_mode: OutputMode::LiveInject,
            vad_trim: true,
            chinese_script: serde_json::from_value(json!("traditional")).unwrap(),
            output_language: Some("en".into()),
            inject: InjectMode::ClipboardOnly,
            clipboard_after: ClipboardAfter::Keep,
            switched_window: SwitchedWindow::PasteHere,
            insert_check: false,
            result_cards_stay: false,
            follow_edits: true,
            done_dwell_ms: 4000,
            asr_fallback: list.clone(),
            llm_fallback: list,
            ..two_providers()
        };
        let near = EngineSettings::default();
        let there = EngineSettingsPatch::between(&near, &far).unwrap();
        assert_eq!(there.0.keys().map(String::as_str).collect::<std::collections::BTreeSet<_>>(), FIELDS.iter().copied().collect(), "every field differs");
        assert_eq!(there.apply(&near).unwrap(), far);
        assert_eq!(EngineSettingsPatch::between(&far, &near).unwrap().apply(&far).unwrap(), near);
        let back = serde_json::to_value(EngineSettingsPatch::between(&far, &near).unwrap()).unwrap();
        assert_eq!(patch(back).apply(&far).unwrap(), near, "and as it crosses the bridge");
        assert_eq!(EngineSettingsPatch::between(&far, &far).unwrap(), EngineSettingsPatch(Map::new()));
    }
}

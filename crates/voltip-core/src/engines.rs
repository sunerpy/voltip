//! Which recognition and clean-up services the pipeline talks to (docs/dictation.md §3): the
//! user's [`EngineSettings`] — one provider per service plus per-provider model and endpoint
//! choices — on top of the [`BuiltIn`] service compiled into the build, and the user's provider
//! keys from the [`voltip_identity::SecretStore`]. The UI only ever sees [`EngineStatus`]: provider
//! ids, models, the hosts of endpoints the user entered and whether a key is set — never a key and
//! never the built-in service's host.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::dictation::SwitchReason;
use crate::dictation::fallback::{QuotaKey, QuotaLedger, open_order};
use crate::models::{DEFAULT_LOCAL_MODEL_ID, ModelState};
use crate::presets::PresetId;
pub use crate::providers::{AsrProtocol, GlossaryRoute, KeyPolicy, LlmApi, ProviderId, ReasoningEffort, ServiceKind};
use crate::providers::{PROVIDERS, SiteId, key_entry};

/// The interface's page of the models named `$tab`, as a message sends the user to it: on a
/// computer a tab of 「AI 与模型」 in the sidebar, on a phone a page under 设置 › AI 与模型.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
macro_rules! models_page {
    ($tab:literal) => {
        concat!("「AI 与模型」的「", $tab, "」页")
    };
}
#[cfg(any(target_os = "android", target_os = "ios"))]
macro_rules! models_page {
    ($tab:literal) => {
        concat!("「设置 › AI 与模型」的「", $tab, "」页")
    };
}
pub(crate) use models_page;

/// The built-in recognition model's name when the build names none (`VOLTIP_ASR_MODEL`).
pub const DEFAULT_ASR_MODEL: &str = "Qwen/Qwen3-ASR-1.7B";
/// The built-in clean-up model's name when the build names none (`VOLTIP_REFINE_MODEL`).
pub const DEFAULT_REFINE_MODEL: &str = "qwen/qwen3.8-27b";

/// How finished text reaches the foreground application.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InjectMode {
    /// Clipboard + synthetic paste chord, clipboard restored afterwards.
    #[default]
    Paste,
    /// Only put the text in the clipboard.
    ClipboardOnly,
}

/// What the clipboard holds after a take's text was pasted (docs/dictation.md §14.3): the
/// `clipboard_after` setting, 插入后剪贴板.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipboardAfter {
    /// What the user had copied comes back once the paste is in (the default).
    #[default]
    Restore,
    /// The pasted text stays on the clipboard, as an ordinary copy.
    Keep,
}

impl ClipboardAfter {
    /// The default: not written to the settings file.
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// What a take does when another window came to the front while it was processed
/// (docs/dictation.md §14.3): the `switched_window` setting, 处理期间切换了窗口. A voice edit
/// always copies only (§19): it must not replace a selection somewhere else.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwitchedWindow {
    /// Copy the text instead of pasting it into the window now in front (the default).
    #[default]
    CopyOnly,
    /// Paste into the window now in front.
    PasteHere,
}

impl SwitchedWindow {
    /// The default: not written to the settings file.
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// Where the live preview comes from (docs/dictation.md §11.8, §11.9).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveSource {
    /// The built-in service, which decodes the sentence again as it grows
    /// (`dictation::redecode`): its own model, nothing to download.
    Cloud,
    /// The library's streaming model, on this device.
    Local,
    /// The recognition service itself, a realtime model ([`crate::providers::AsrProtocol::streams`]):
    /// the take's audio goes to it while it is spoken, and its sentences are the take's text.
    Stream,
}

/// What a configuration can recognise a take with while it is spoken, and what of it the pill
/// shows (docs/dictation.md §11.10): the input of [`LiveSources::plan`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct LiveSources {
    /// The built-in service recognises and can decode the take again as it is spoken
    /// ([`BuiltIn::asr_live_preview`]): the streaming modes' text whatever 服务商的实时文字 says,
    /// a whole take's preview only while the switch is on (§11.10, 2026-11-23).
    pub cloud: bool,
    /// The recognition service in use is a realtime model ([`AsrProtocol::streams`]).
    pub stream: bool,
    /// 服务商的实时文字 is on: the pill shows the built-in service's or the realtime model's words.
    pub provider_shown: bool,
    /// 本地模型预览 is on and the library's streaming model is installed.
    pub local: bool,
}

impl LiveSources {
    /// Whether any source is configured.
    pub fn any(self) -> bool {
        self.cloud || self.stream || self.local
    }

    /// The sources of the next take (docs/dictation.md §11.10). `stream_now`: the realtime model's
    /// client streams now — a fallback model taking whole recordings may stand in for it (§3.5).
    /// `selected_now`: no fallback model stands in for the selected one. `streaming`: the take runs
    /// in a streaming output mode. The take recognises with the built-in
    /// service — a streaming take whatever 服务商的实时文字 says, a whole take only for the preview
    /// with the switch on (2026-11-23: with it off, the local model wrote the streaming text,
    /// poorly) — else the realtime model, else the local model; the pill shows that source's
    /// words, except the built-in service's or a realtime model's with 服务商的实时文字 off: the
    /// local model shows its own words then, when its switch allows.
    pub fn plan(self, stream_now: bool, selected_now: bool, streaming: bool) -> LivePlan {
        let text = if self.cloud && selected_now && (streaming || self.provider_shown) {
            Some(LiveSource::Cloud)
        } else if self.cloud && streaming {
            // A fallback model stands in for the built-in service, whose day is used up: a
            // streaming take runs whole through the chain, one request, not one a sentence
            // (2026-11-24, the user's decision).
            None
        } else if self.stream && stream_now {
            Some(LiveSource::Stream)
        } else if self.stream && streaming {
            // A fallback model taking whole recordings stands in for the realtime model (§3.5): a
            // streaming take runs whole through the chain, not on the local model's words
            // (2026-11-23, the user's decision).
            None
        } else if self.local {
            Some(LiveSource::Local)
        } else {
            None
        };
        let shown = match text {
            Some(LiveSource::Cloud | LiveSource::Stream) if !self.provider_shown => self.local.then_some(LiveSource::Local),
            other => other,
        };
        LivePlan { text, shown }
    }
}

/// The live sources of one take (docs/dictation.md §11.10).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct LivePlan {
    /// What recognises the take while it is spoken: its sentences are the streaming modes' text.
    pub text: Option<LiveSource>,
    /// Whose words the pill shows: `text`'s, or the local model's next to a realtime model or the
    /// built-in service whose words are not shown (a second session on the same audio), or none.
    pub shown: Option<LiveSource>,
}

/// Where the final text comes from and when it is delivered (docs/dictation.md §12).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputMode {
    /// Record, then transcribe the whole take, refine, inject (§2; the default).
    #[default]
    WholeTake,
    /// The streaming recogniser's committed sentences + tail are the final text; the whole-take
    /// transcriber is skipped. Needs `live_ready`, otherwise falls back to `WholeTake`.
    StreamingFinal,
    /// Every sentence the streaming recogniser commits is injected at once; no refinement. Needs
    /// `live_ready`, otherwise falls back to `WholeTake`.
    LiveInject,
}

impl OutputMode {
    /// Wire name (`whole_take` | `streaming_final` | `live_inject`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::WholeTake => "whole_take",
            Self::StreamingFinal => "streaming_final",
            Self::LiveInject => "live_inject",
        }
    }

    /// Whether the final text comes from the streaming recogniser (needs the live preview).
    pub fn is_streaming(self) -> bool {
        !matches!(self, Self::WholeTake)
    }
}

/// Which Chinese script the recogniser's text is normalised to (docs/dictation.md §17), before
/// the dictionary corrections so the dictionary matches the chosen script.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChineseScript {
    /// Traditional characters become Simplified (the default: a zh-CN user never gets Traditional
    /// text injected, whatever the model answers).
    #[default]
    Simplified,
    /// Simplified characters become Traditional.
    Traditional,
    /// The recogniser's text is left as it came.
    AsIs,
}

impl ChineseScript {
    /// Wire name (`simplified` | `traditional` | `as_is`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Simplified => "simplified",
            Self::Traditional => "traditional",
            Self::AsIs => "as_is",
        }
    }
}

/// Where on-device models run (docs/dictation.md §10.4).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalDevice {
    /// The fastest device this build can drive; the CPU when no GPU backend initialises.
    #[default]
    Auto,
    /// The CPU only.
    Cpu,
    /// A GPU (`EngineSettings.local_gpu`, or the first one); the CPU when it does not initialise.
    Gpu,
}

/// Most inference threads a setting may ask for.
pub const MAX_LOCAL_THREADS: u16 = 256;

/// Manual controls for a Chat Completions model. An absent choice uses Voltip's
/// automatic policy. ProviderDefault omits the control even for known models.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatThinking {
    /// Send no reasoning controls.
    ProviderDefault,
    /// Disable reasoning.
    Off,
    /// Enable reasoning at the provider's default strength.
    On,
    /// Low reasoning effort.
    Low,
    /// Medium reasoning effort.
    Medium,
    /// High reasoning effort.
    High,
    /// Maximum reasoning effort.
    Max,
}

/// Overrides belong to one model at one endpoint inside a provider's Chat interface.
/// Responses keeps its own reasoning settings.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatOptions {
    /// Effective base URL, without trailing slashes or credentials.
    pub base_url: String,
    /// Exact model ID, including any vendor prefix.
    pub model: String,
    /// Manual reasoning choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<ChatThinking>,
    /// Requested total output budget, including reasoning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
}

impl std::fmt::Debug for ChatOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChatOptions").field("thinking", &self.thinking).field("max_tokens", &self.max_tokens).finish_non_exhaustive()
    }
}

impl ChatOptions {
    fn valid(&self) -> bool {
        let base = &self.base_url;
        !self.model.is_empty()
            && self.model.trim() == self.model
            && self.model.chars().count() <= 512
            && base.chars().count() <= 2048
            && base.trim().trim_end_matches('/') == base
            && url::Url::parse(base).is_ok_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
            })
            && (self.thinking.is_some() || self.max_tokens.is_some())
            && self.max_tokens.is_none_or(|n| (256..=65536).contains(&n))
    }
}

/// One provider's choices (`EngineSettings.providers`); every `None` means the catalogue preset.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderSettings {
    /// Recognition model id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asr_model: Option<String>,
    /// Recognition base URL (required for the custom provider).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asr_url: Option<String>,
    /// Clean-up model id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_model: Option<String>,
    /// Clean-up base URL (required for the custom provider).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_url: Option<String>,
    /// The custom provider's clean-up interface (docs/dictation.md §3.7); `None` = chat
    /// completions. Other providers do not take one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_api: Option<LlmApi>,
    /// The custom provider's reasoning effort for the Responses interface; `None` sends none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_reasoning: Option<ReasoningEffort>,
    /// Per-endpoint and per-model controls, only for personal Chat Completions.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub chat_options: Vec<ChatOptions>,
}

impl ProviderSettings {
    pub(crate) fn valid_chat_options(&self, provider: ProviderId) -> bool {
        if self.chat_options.is_empty() {
            return true;
        }
        if provider == ProviderId::Builtin || !provider.spec().offers(ServiceKind::Llm) || self.chat_options.len() > 64 {
            return false;
        }
        let mut seen = std::collections::BTreeSet::new();
        self.chat_options.iter().all(|o| o.valid() && seen.insert((&o.base_url, &o.model)))
    }

    /// The model chosen for `kind`, trimmed; `None` when blank.
    pub fn model(&self, kind: ServiceKind) -> Option<&str> {
        let value = match kind {
            ServiceKind::Asr => &self.asr_model,
            ServiceKind::Llm => &self.llm_model,
        };
        trimmed(value.as_deref())
    }

    /// The base URL entered for `kind`, trimmed; `None` when blank.
    pub fn url(&self, kind: ServiceKind) -> Option<&str> {
        let value = match kind {
            ServiceKind::Asr => &self.asr_url,
            ServiceKind::Llm => &self.llm_url,
        };
        trimmed(value.as_deref())
    }
}

fn trimmed(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

/// Most fallback models one service may list (docs/dictation.md §3.5).
pub const MAX_FALLBACK_MODELS: usize = 8;

/// One fallback model (docs/dictation.md §3.5): a provider and one of its models. The endpoint and
/// the key are the provider's own, as its card configures them.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct FallbackModel {
    /// Whose model.
    pub provider: ProviderId,
    /// The model id; for `builtin` one of [`BuiltIn::models`], or empty for the one its card uses.
    #[serde(default)]
    pub model: String,
}

/// `EngineSettings.asr_fallback` / `llm_fallback` (docs/dictation.md §3.5): the models to move on
/// to, in order, when the selected one's quota is used up — and, with `on_outage`, when it fails
/// (§3.14).
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FallbackSettings {
    /// Move on to the next model when a model's quota is used up (off by default).
    pub enabled: bool,
    /// 服务出错时也改用候补 (docs/dictation.md §3.14): also move on when a model fails — a timeout,
    /// a network or server error, a busy or rate-limited service, on this device a failure of the
    /// compute device, its memory or the model. Off by default and then not written; the phone
    /// offers no switch for it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub on_outage: bool,
    /// The models after the selected one, in order; at most [`MAX_FALLBACK_MODELS`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<FallbackModel>,
}

impl FallbackSettings {
    /// Off with an empty list: not written to the settings file.
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// `Settings.engines`. Read through [`EngineSettings::deserialize`], which carries the single
/// `live_preview` switch of older files over to [`EngineSettings::provider_preview`] and
/// [`EngineSettings::local_preview`] (docs/dictation.md §11.10).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(remote = "Self", default)]
pub struct EngineSettings {
    /// Who recognises speech. `builtin` (the default) falls back to `local` in a build without the
    /// built-in service.
    pub asr_provider: ProviderId,
    /// Who cleans up the text and runs voice edits. `builtin` (the default) means none in a build
    /// without the built-in service.
    pub llm_provider: ProviderId,
    /// Run the clean-up after recognition (a scene may override it per take).
    pub refine_enabled: bool,
    /// What the clean-up does (docs/dictation.md §21; a scene may override it per take). A custom
    /// preset that no longer exists refines with 校对.
    pub refine_preset: PresetId,
    /// Per-provider model and endpoint choices; providers without an entry use their presets.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub providers: BTreeMap<ProviderId, ProviderSettings>,
    /// Local model catalogue id; `None` = the catalogue default (`qwen3-asr-0.6b`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_model: Option<String>,
    /// Where local models run.
    pub local_device: LocalDevice,
    /// The GPU `local_device = gpu` asks for (a device name from `UiState.hardware`); `None` = the
    /// first GPU.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_gpu: Option<String>,
    /// Inference threads for local models; `None` = decided per engine.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_threads: Option<u16>,
    /// Language hint (`zh`, `en`, …); `None` = auto-detect.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// 服务商的实时文字 (docs/dictation.md §11.10): the pill shows the words the recognition
    /// service gives while the take is spoken — the built-in service's preview, a realtime model's
    /// sentences. Off, the built-in service sends no preview requests, and a realtime model still
    /// recognises the take as it is spoken: only its words are not shown. Files written before it
    /// read the single `live_preview` switch they hold.
    pub provider_preview: bool,
    /// 本地模型预览 (docs/dictation.md §11.10): the library's streaming model shows the words when
    /// the service gives none, or 服务商的实时文字 is off. Takes effect once the model is
    /// installed. Files written before it read `live_preview`, like `provider_preview`.
    pub local_preview: bool,
    /// Output mode (docs/dictation.md §12); the two streaming modes only take effect when
    /// `live_ready`, otherwise a run behaves as `whole_take`.
    pub output_mode: OutputMode,
    /// Trim leading / trailing silence with the Silero VAD before a local whole-take
    /// transcription (docs/dictation.md §12; fail-open, needs the `silero-vad` catalogue entry).
    pub vad_trim: bool,
    /// Script the recogniser's Chinese is normalised to (docs/dictation.md §17); every engine.
    pub chinese_script: ChineseScript,
    /// 输出语言 (docs/dictation.md §21.7): the language the clean-up writes every take in, as a
    /// language code (`en`, `ja`), whatever was spoken; a scene may override it. `None` (the
    /// default, not written) keeps the speaker's language, and so does `source`. Takes the clean-up
    /// does not run on are never translated.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_language: Option<String>,
    /// Injection route.
    pub inject: InjectMode,
    /// What the clipboard holds after a paste (docs/dictation.md §14.3).
    #[serde(skip_serializing_if = "ClipboardAfter::is_default")]
    pub clipboard_after: ClipboardAfter,
    /// What a take does when the window in front changed while it was processed (§14.3).
    #[serde(skip_serializing_if = "SwitchedWindow::is_default")]
    pub switched_window: SwitchedWindow,
    /// Check after each paste whether the text reached the focused field (docs/dictation.md §28):
    /// 检查文字是否写入. On by default and then not written; files written before it read as on.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub insert_check: bool,
    /// Keep the result cards on screen until they are closed or the next take starts
    /// (docs/dictation.md §28): 识别结果卡片常驻. On by default; off, they go after their usual
    /// dwell. On by default and then not written; files written before it read as on.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub result_cards_stay: bool,
    /// 自动跟踪输入框里的修改 (docs/dictation.md §35.10), an experiment: after a take is written to
    /// a field, keep reading that field for a while and put the user's corrections of the take into
    /// the learning suggestions. Off by default and then not written; needs `insert_check` and the
    /// history. Desktop only (the phones have no focus reader).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub follow_edits: bool,
    /// 写入后保留提示 (docs/dictation.md §2): how long the pill stays after a take was pasted, or
    /// copied on purpose, in ms: `0` closes it at once, otherwise from `MIN_DONE_DWELL_MS` to
    /// `MAX_DONE_DWELL_MS`. A result card and a clipboard fallback keep their own dwell.
    /// `DEFAULT_DONE_DWELL_MS` (`0`) by default and then not written; a file without it reads as
    /// the default.
    #[serde(default = "default_done_dwell_ms", skip_serializing_if = "is_default_done_dwell_ms")]
    pub done_dwell_ms: u32,
    /// The recognition models to try after the selected one runs out of quota (docs/dictation.md §3.5).
    #[serde(skip_serializing_if = "FallbackSettings::is_default")]
    pub asr_fallback: FallbackSettings,
    /// The clean-up (and voice edit) models to try after the selected one runs out of quota.
    #[serde(skip_serializing_if = "FallbackSettings::is_default")]
    pub llm_fallback: FallbackSettings,
}

/// An output language setting as the takes use it (docs/dictation.md §21.7): the cleaned,
/// lower-case code, `None` for the speaker's own language (none, blank, `source`) and for a value
/// that is not a language code (a settings file edited by hand; `SetEngines` refuses one).
pub fn output_language_code(raw: Option<&str>) -> Option<String> {
    let code = crate::scenes::clean_output_language(raw?).ok()??;
    (code != crate::scenes::OUTPUT_LANGUAGE_SOURCE).then_some(code)
}

/// The key files written before docs/dictation.md §11.10 hold the one 实时预览 switch under.
const LEGACY_LIVE_PREVIEW: &str = "live_preview";

impl Serialize for EngineSettings {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for EngineSettings {
    /// The derived reading, after the single `live_preview` switch of an older file became both
    /// switches it is missing (D41: an installed copy keeps what it had). A file holding a new
    /// switch keeps it; `live_preview` itself is not written any more.
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut value = serde_json::Value::deserialize(deserializer)?;
        if let Some(fields) = value.as_object_mut()
            && let Some(single) = fields.remove(LEGACY_LIVE_PREVIEW)
        {
            for key in ["provider_preview", "local_preview"] {
                fields.entry(key).or_insert_with(|| single.clone());
            }
        }
        Self::deserialize(value).map_err(serde::de::Error::custom)
    }
}

impl Default for EngineSettings {
    fn default() -> Self {
        Self {
            asr_provider: ProviderId::Builtin,
            llm_provider: ProviderId::Builtin,
            refine_enabled: true,
            refine_preset: PresetId::default(),
            providers: BTreeMap::new(),
            local_model: None,
            local_device: LocalDevice::Auto,
            local_gpu: None,
            local_threads: None,
            language: None,
            provider_preview: true,
            local_preview: true,
            output_mode: OutputMode::WholeTake,
            vad_trim: false,
            chinese_script: ChineseScript::Simplified,
            output_language: None,
            inject: InjectMode::Paste,
            clipboard_after: ClipboardAfter::Restore,
            switched_window: SwitchedWindow::CopyOnly,
            insert_check: true,
            result_cards_stay: true,
            follow_edits: false,
            done_dwell_ms: default_done_dwell_ms(),
            asr_fallback: FallbackSettings::default(),
            llm_fallback: FallbackSettings::default(),
        }
    }
}

/// `true`: the serde default of the switches that are on unless the user turned them off.
fn default_true() -> bool {
    true
}

/// A switch at its default (on): not written to the settings file.
fn is_true(on: &bool) -> bool {
    *on
}

fn default_done_dwell_ms() -> u32 {
    crate::dictation::DEFAULT_DONE_DWELL_MS
}

fn is_default_done_dwell_ms(ms: &u32) -> bool {
    *ms == crate::dictation::DEFAULT_DONE_DWELL_MS
}

impl EngineSettings {
    /// `providers[provider]`, or the presets.
    pub fn provider(&self, provider: ProviderId) -> ProviderSettings {
        self.providers.get(&provider).cloned().unwrap_or_default()
    }

    /// The fallback models of `kind`'s service (docs/dictation.md §3.5).
    pub fn fallback(&self, kind: ServiceKind) -> &FallbackSettings {
        match kind {
            ServiceKind::Asr => &self.asr_fallback,
            ServiceKind::Llm => &self.llm_fallback,
        }
    }
}

/// The service compiled into the binary from `VOLTIP_*` build-time environment variables (empty
/// values count as unset). Production hosts and tokens live in `.env.build` (git-ignored) and CI
/// secrets, never in source; `Debug` shows only which parts are present.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct BuiltIn {
    /// `VOLTIP_ASR_URL`; `None` = no built-in recognition.
    pub asr_url: Option<&'static str>,
    /// `VOLTIP_ASR_TOKEN`.
    pub asr_token: Option<&'static str>,
    /// `VOLTIP_ASR_MODEL` or [`DEFAULT_ASR_MODEL`]: one model, or several separated by commas
    /// ([`BuiltIn::models`]).
    pub asr_model: &'static str,
    /// `VOLTIP_REFINE_URL`; `None` = no built-in clean-up.
    pub refine_url: Option<&'static str>,
    /// `VOLTIP_REFINE_API_KEY`.
    pub refine_api_key: Option<&'static str>,
    /// `VOLTIP_REFINE_MODEL` or [`DEFAULT_REFINE_MODEL`]: one model, or several separated by
    /// commas, the default first ([`BuiltIn::models`]).
    pub refine_model: &'static str,
    /// The built-in recognition previews while recording: the sentence is decoded again as it
    /// grows (docs/dictation.md §11.8). On in every build that carries the built-in recognition.
    pub asr_live_preview: bool,
}

const fn present(value: Option<&'static str>) -> Option<&'static str> {
    match value {
        Some(v) if !v.is_empty() => Some(v),
        _ => None,
    }
}

impl BuiltIn {
    /// What this build was compiled with.
    pub const fn from_build() -> Self {
        Self {
            asr_url: present(option_env!("VOLTIP_ASR_URL")),
            asr_token: present(option_env!("VOLTIP_ASR_TOKEN")),
            asr_model: match present(option_env!("VOLTIP_ASR_MODEL")) {
                Some(v) => v,
                None => DEFAULT_ASR_MODEL,
            },
            refine_url: present(option_env!("VOLTIP_REFINE_URL")),
            refine_api_key: present(option_env!("VOLTIP_REFINE_API_KEY")),
            refine_model: match present(option_env!("VOLTIP_REFINE_MODEL")) {
                Some(v) => v,
                None => DEFAULT_REFINE_MODEL,
            },
            asr_live_preview: present(option_env!("VOLTIP_ASR_URL")).is_some(),
        }
    }

    /// No built-in service at all (tests, and builds without `.env.build`).
    pub const EMPTY: Self = Self {
        asr_url: None,
        asr_token: None,
        asr_model: DEFAULT_ASR_MODEL,
        refine_url: None,
        refine_api_key: None,
        refine_model: DEFAULT_REFINE_MODEL,
        asr_live_preview: false,
    };

    /// Whether this build carries the built-in `kind` service.
    pub fn offers(&self, kind: ServiceKind) -> bool {
        match kind {
            ServiceKind::Asr => self.asr_url.is_some(),
            ServiceKind::Llm => self.refine_url.is_some(),
        }
    }

    /// These services without the clean-up: what is left once it has closed (docs/dictation.md
    /// §3.19), the same as in a build that never carried it.
    pub const fn without_refine(self) -> Self {
        Self { refine_url: None, refine_api_key: None, refine_model: DEFAULT_REFINE_MODEL, ..self }
    }

    /// The built-in recognition is there and no built-in clean-up: it has closed, or the build
    /// carries the recognition alone (docs/dictation.md §3.19). A build without any built-in service
    /// never had one to stop.
    pub fn refine_retired(&self) -> bool {
        self.offers(ServiceKind::Asr) && !self.offers(ServiceKind::Llm)
    }

    /// The models the built-in `kind` service offers, the default first: the build's variable may
    /// list several, separated by commas (user request 2026-10-08: the built-in clean-up offers
    /// Qwen and the GPT-OSS models its gateway serves).
    pub fn models(&self, kind: ServiceKind) -> Vec<&'static str> {
        let (listed, default) = match kind {
            ServiceKind::Asr => (self.asr_model, DEFAULT_ASR_MODEL),
            ServiceKind::Llm => (self.refine_model, DEFAULT_REFINE_MODEL),
        };
        let models: Vec<&'static str> = listed.split(',').map(str::trim).filter(|m| !m.is_empty()).collect();
        if models.is_empty() { vec![default] } else { models }
    }

    /// The built-in `kind` service with `model` when it is one of [`BuiltIn::models`], otherwise
    /// with the default: a choice a newer build no longer offers falls back quietly.
    fn service(&self, kind: ServiceKind, model: Option<&str>) -> Option<RemoteService> {
        let (url, key) = match kind {
            ServiceKind::Asr => (self.asr_url, self.asr_token),
            ServiceKind::Llm => (self.refine_url, self.refine_api_key),
        };
        let models = self.models(kind);
        let default = models.first().copied().unwrap_or_default();
        let chosen = model.map(str::trim).and_then(|m| models.iter().copied().find(|&known| known == m)).unwrap_or(default);
        url.map(|url| RemoteService { url: url.to_owned(), model: chosen.to_owned(), key: key.map(str::to_owned), ..RemoteService::default() })
    }
}

impl std::fmt::Debug for BuiltIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BuiltIn")
            .field("asr", &self.asr_url.is_some())
            .field("asr_token", &self.asr_token.is_some())
            .field("asr_model", &self.asr_model)
            .field("refine", &self.refine_url.is_some())
            .field("refine_api_key", &self.refine_api_key.is_some())
            .field("refine_model", &self.refine_model)
            .field("asr_live_preview", &self.asr_live_preview)
            .finish()
    }
}

/// Who supplied the key in effect.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretSource {
    /// Compiled into the build (built-in service only).
    Builtin,
    /// Entered by the user.
    User,
    /// Nothing available.
    #[default]
    None,
}

/// What the UI may know about a key.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct SecretState {
    /// A value is available.
    pub set: bool,
    /// Where it comes from.
    pub source: SecretSource,
    /// For a credential of several fields, the set the stored one is of (docs/dictation.md §3.15):
    /// the form opens on it. Never a field's value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_set: Option<String>,
}

impl SecretState {
    /// The state of the user's credential `stored` for `provider`.
    fn user(provider: ProviderId, stored: Option<&str>) -> Self {
        match stored {
            Some(value) => {
                Self { set: true, source: SecretSource::User, credential_set: crate::providers::stored_credential_set(provider, value).map(str::to_owned) }
            }
            None => Self::default(),
        }
    }
}

/// The user's provider keys, by secret-store entry ([`crate::providers::key_entry`]), held in
/// memory after loading from the store. `Debug` shows which entries are set only.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct UserSecrets {
    keys: BTreeMap<&'static str, String>,
}

impl UserSecrets {
    /// The user's key for `provider`'s `kind` service, if any.
    pub fn get(&self, provider: ProviderId, kind: ServiceKind) -> Option<&str> {
        key_entry(provider, kind).and_then(|entry| self.keys.get(entry)).map(String::as_str)
    }

    /// Set (`Some`) or clear (`None`) the key of `provider`'s `kind` service (shared by a vendor's
    /// services). Empty / whitespace-only values clear. `false` when the provider takes no key.
    pub fn set(&mut self, provider: ProviderId, kind: ServiceKind, value: Option<String>) -> bool {
        let Some(entry) = key_entry(provider, kind) else { return false };
        self.set_entry(entry, value);
        true
    }

    /// Set or clear one secret-store entry (startup loading).
    pub fn set_entry(&mut self, entry: &'static str, value: Option<String>) {
        match value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()) {
            Some(v) => {
                self.keys.insert(entry, v);
            }
            None => {
                self.keys.remove(entry);
            }
        }
    }
}

impl std::fmt::Debug for UserSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UserSecrets").field("set", &self.keys.keys().collect::<Vec<_>>()).finish()
    }
}

/// The local model the settings point at, as far as the core can tell from the model library.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct LocalModelRef {
    /// Catalogue id.
    pub id: String,
    /// Display name (the id when the library does not know the entry).
    pub name: String,
    /// Every file is on disk and verified.
    pub installed: bool,
    /// It takes whole recordings only (`capabilities` has `whole_take_only`, docs/dictation.md
    /// §10.10): every take on it runs whole.
    pub whole_take_only: bool,
    /// The terms it comes under (§10.10): never a fallback model, never the speech service's.
    pub terms: Option<crate::model_terms::ModelTerms>,
}

impl LocalModelRef {
    /// The library's entry `m` as a reference.
    fn of(m: &ModelState) -> Self {
        Self {
            id: m.id.clone(),
            name: m.name.clone(),
            installed: m.state.is_installed(),
            whole_take_only: m.capabilities.iter().any(|c| c == crate::models::CAPABILITY_WHOLE_TAKE_ONLY),
            terms: m.terms.map(|t| t.kind),
        }
    }
}

/// A remote service in effect: where requests go, the model, the key. Holds the real key;
/// `Debug` shows its presence only.
#[derive(Clone, PartialEq, Eq, Default)]
pub struct RemoteService {
    /// Base URL (the client appends `/audio/transcriptions`, `/chat/completions` or `/responses`,
    /// or derives the endpoint of the model's protocol: [`AsrProtocol`]).
    pub url: String,
    /// Model id.
    pub model: String,
    /// Bearer key.
    pub key: Option<String>,
    /// A clean-up service's interface (docs/dictation.md §3.7); chat completions for recognition
    /// and for every provider but the custom one.
    pub api: LlmApi,
    /// The Responses interface's reasoning effort, when set.
    pub reasoning: Option<ReasoningEffort>,
    /// Explicit reasoning policy on this Chat endpoint.
    pub chat_thinking: Option<ChatThinking>,
    /// Final Chat output limit on this model.
    pub max_tokens: Option<u32>,
}

impl std::fmt::Debug for RemoteService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RemoteService")
            .field("model", &self.model)
            .field("key", &self.key.is_some())
            .field("api", &self.api)
            .field("reasoning", &self.reasoning)
            .finish_non_exhaustive()
    }
}

/// Why a service cannot run; the UI explains each one where it is fixed.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineIssue {
    /// The provider does not offer this service in this build.
    Unavailable,
    /// The provider needs an API key and none is stored.
    KeyMissing,
    /// The custom endpoint has no base URL.
    UrlMissing,
    /// No model is chosen (custom endpoint, Ollama).
    ModelMissing,
    /// The selected local model is not downloaded.
    ModelNotInstalled,
    /// Clean-up has no provider (the default in a build without the built-in service).
    NoProvider,
    /// The built-in clean-up is selected (or listed as a fallback model) and this build no longer
    /// carries it ([`BuiltIn::refine_retired`], docs/dictation.md §3.19). The settings keep the choice.
    BuiltinRetired,
}

impl EngineIssue {
    /// The sentence the pipeline and the CLI report (Chinese, like the core's other messages; the
    /// UI renders its own text from the code).
    pub fn message(self, kind: ServiceKind) -> &'static str {
        match (self, kind) {
            (Self::Unavailable, ServiceKind::Asr) => "此服务商不提供语音识别",
            (Self::Unavailable, ServiceKind::Llm) => "此服务商不提供 AI 润色",
            (Self::KeyMissing, ServiceKind::Asr) => concat!("服务商缺少 API 密钥（在", models_page!("语音模型"), "填写）"),
            (Self::KeyMissing, ServiceKind::Llm) => concat!("服务商缺少 API 密钥（在", models_page!("润色与问答模型"), "填写）"),
            (Self::UrlMissing, ServiceKind::Asr) => concat!("自定义接口缺少接口地址（在", models_page!("语音模型"), "填写）"),
            (Self::UrlMissing, ServiceKind::Llm) => concat!("自定义接口缺少接口地址（在", models_page!("润色与问答模型"), "填写）"),
            (Self::ModelMissing, ServiceKind::Asr) => concat!("未选择模型（在", models_page!("语音模型"), "选择）"),
            (Self::ModelMissing, ServiceKind::Llm) => concat!("未选择模型（在", models_page!("润色与问答模型"), "选择）"),
            (Self::ModelNotInstalled, _) => "本地模型未下载",
            (Self::NoProvider, _) => concat!("尚未配置 AI 服务。请在", models_page!("润色与问答模型"), "添加并设为当前"),
            (Self::BuiltinRetired, _) => {
                concat!("内置 AI 润色已停止提供，语音识别不受影响。请在", models_page!("润色与问答模型"), "添加自己的 AI 服务并设为当前")
            }
        }
    }
}

/// Settings ⊕ user keys ⊕ the built-in service: what the shell builds its clients from. Holds real
/// keys; never serialized, `Debug` redacts.
#[derive(Clone, PartialEq, Eq)]
pub struct ResolvedEngines {
    /// The recognition provider in effect (`builtin` falls back to `local` without the built-in).
    pub asr_provider: ProviderId,
    /// The selected local model (`Some` iff `asr_provider == local`).
    pub local_model: Option<LocalModelRef>,
    /// The remote recognition service (`Some` iff a remote provider is ready).
    pub asr_remote: Option<RemoteService>,
    /// Why recognition cannot run now; `None` = ready.
    pub asr_issue: Option<EngineIssue>,
    /// The recognition model history records (the local model's display name on-device).
    pub asr_model: String,
    /// Language hint.
    pub language: Option<String>,
    /// `EngineSettings.refine_enabled` (a scene may override it per take).
    pub refine_enabled: bool,
    /// `EngineSettings.refine_preset` (a scene may override it per take).
    pub refine_preset: PresetId,
    /// The clean-up provider chosen (`None`: none in this build).
    pub llm_provider: Option<ProviderId>,
    /// The clean-up service, whenever its provider is ready (also with `refine_enabled` off: voice
    /// edits and scenes that switch the clean-up on use it).
    pub refine: Option<RemoteService>,
    /// Why the clean-up cannot run; `None` = ready.
    pub refine_issue: Option<EngineIssue>,
    /// The clean-up model (`""` when none is chosen).
    pub refine_model: String,
    /// `EngineSettings.provider_preview` (服务商的实时文字).
    pub provider_preview: bool,
    /// `EngineSettings.local_preview` (本地模型预览).
    pub local_preview: bool,
    /// `EngineSettings.output_mode` as configured; see [`ResolvedEngines::effective_output_mode`].
    pub output_mode: OutputMode,
    /// `EngineSettings.vad_trim`.
    pub vad_trim: bool,
    /// `EngineSettings.chinese_script`.
    pub chinese_script: ChineseScript,
    /// `EngineSettings.output_language` as a lower-case code ([`output_language_code`]); `None`
    /// keeps the speaker's language.
    pub output_language: Option<String>,
    /// The library's streaming model (`capabilities` contains `streaming`), whatever the provider;
    /// `None` when the library has none (or there is no library).
    pub streaming_model: Option<LocalModelRef>,
    /// The built-in recognition is in use and previews by decoding again
    /// ([`BuiltIn::asr_live_preview`]).
    pub cloud_preview: bool,
    /// The remote recognition service in use is a realtime model ([`AsrProtocol::streams`]): it
    /// recognises while the take is spoken (docs/dictation.md §11.9).
    pub asr_streams: bool,
    /// `EngineSettings.local_device`.
    pub local_device: LocalDevice,
    /// `EngineSettings.local_gpu`.
    pub local_gpu: Option<String>,
    /// `EngineSettings.local_threads`.
    pub local_threads: Option<u16>,
    /// Injection route.
    pub inject: InjectMode,
    /// `EngineSettings.clipboard_after` (docs/dictation.md §14.3).
    pub clipboard_after: ClipboardAfter,
    /// `EngineSettings.switched_window` (§14.3).
    pub switched_window: SwitchedWindow,
    /// `EngineSettings.insert_check` (docs/dictation.md §28).
    pub insert_check: bool,
    /// `EngineSettings.result_cards_stay` (docs/dictation.md §28).
    pub result_cards_stay: bool,
    /// `EngineSettings.follow_edits` (docs/dictation.md §35.10).
    pub follow_edits: bool,
    /// `EngineSettings.done_dwell_ms` (docs/dictation.md §2).
    pub done_dwell_ms: u32,
    /// The recognition fallback models (docs/dictation.md §3.5).
    pub asr_fallback: FallbackPlan,
    /// The clean-up fallback models.
    pub refine_fallback: FallbackPlan,
    /// Who this device is to the built-in service (docs/dictation.md §27): set by
    /// `engine_clients` for the client factory, whose built-in clients send its headers; `None`
    /// when nothing is metered. Equal meterings name the same device and client.
    pub metering: Option<crate::usage::Metering>,
    /// Resolved for one take only (a 重新识别 on other choices, a 试识别; docs/dictation.md §26.4,
    /// §30.4): the factory makes this take's clients and changes nothing a shell keeps for the
    /// settings (the VAD download, the injection preferences).
    pub for_one_take: bool,
    providers: Vec<ProviderStatus>,
}

/// A service's fallback models as resolved (docs/dictation.md §3.5): every settings entry in
/// order, with what became of it, and whether the chain runs.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct FallbackPlan {
    /// `FallbackSettings.enabled`.
    pub enabled: bool,
    /// `FallbackSettings.on_outage` (docs/dictation.md §3.14).
    pub on_outage: bool,
    /// The chain runs: the switch is on and the selected service is ready — remote, or on this
    /// device with `on_outage` on and a model of this device in the list (§3.14).
    pub in_use: bool,
    /// The selected model's ledger key while the chain runs.
    pub selected: Option<QuotaKey>,
    /// One row per settings entry, in order.
    pub rows: Vec<FallbackRow>,
}

impl FallbackPlan {
    /// The models the chain moves on to, in order: the ready rows while the chain runs.
    pub fn targets(&self) -> impl Iterator<Item = &FallbackTarget> {
        self.rows.iter().filter(|_| self.in_use).filter_map(|row| match &row.state {
            FallbackRowState::Ready(target) => Some(target),
            _ => None,
        })
    }

    /// The pages' view: each row's problem or skip, and when and why a model that ran out or
    /// failed is asked again.
    fn status(&self, ledger: &QuotaLedger) -> FallbackStatus {
        let retry = |key: &QuotaKey| if self.in_use { ledger.retry_at(key) } else { None };
        let selected = self.selected.as_ref().and_then(retry);
        FallbackStatus {
            enabled: self.enabled,
            in_use: self.in_use,
            selected_retry_at_ms: selected.map(|m| m.until_ms),
            selected_retry_reason: selected.map(|m| m.reason),
            models: self
                .rows
                .iter()
                .map(|row| {
                    let (issue, skip, mark) = match &row.state {
                        FallbackRowState::Ready(target) => (None, None, retry(&target.key)),
                        FallbackRowState::Issue(issue) => (Some(*issue), None, None),
                        FallbackRowState::SameAsSelected => (None, Some(FallbackSkip::SameAsSelected), None),
                        FallbackRowState::Duplicate => (None, Some(FallbackSkip::Duplicate), None),
                        FallbackRowState::NotForLocal => (None, Some(FallbackSkip::NotForLocal), None),
                    };
                    FallbackModelStatus {
                        provider: row.provider,
                        model: row.model.clone(),
                        issue,
                        skip,
                        retry_at_ms: mark.map(|m| m.until_ms),
                        retry_reason: mark.map(|m| m.reason),
                    }
                })
                .collect(),
        }
    }
}

/// One settings entry of a [`FallbackPlan`].
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct FallbackRow {
    /// Whose model.
    pub provider: ProviderId,
    /// The model in effect (the built-in service's own for `builtin`).
    pub model: String,
    /// What became of it.
    pub state: FallbackRowState,
}

/// What became of a fallback entry.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum FallbackRowState {
    /// In the chain.
    Ready(FallbackTarget),
    /// Cannot run: the same reasons as a provider card's (no key, no address, …).
    Issue(EngineIssue),
    /// The selected model itself: never asked twice.
    SameAsSelected,
    /// The same as an entry above it (a hand-edited settings file).
    Duplicate,
    /// A service, while recognition is on this device: its audio never leaves for a failure
    /// (docs/dictation.md §3.14).
    NotForLocal,
}

/// A fallback model ready to run: its provider, where it runs, and its ledger key.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct FallbackTarget {
    /// Whose model.
    pub provider: ProviderId,
    /// Its endpoint, model and key, or the model on this device.
    pub service: FallbackService,
    /// The ledger's name for it.
    pub key: QuotaKey,
}

/// Where a fallback model runs.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum FallbackService {
    /// A service: the endpoint and the model, with the provider's own key.
    Remote(RemoteService),
    /// An installed model of this device's library (recognition only, docs/dictation.md §3.14).
    Local(LocalModelRef),
}

impl FallbackTarget {
    /// Where the glossary goes in its recognition requests (docs/dictation.md §30.6).
    fn glossary_route(&self) -> GlossaryRoute {
        match &self.service {
            FallbackService::Remote(remote) => GlossaryRoute::for_service(self.provider, &remote.url, &remote.model),
            FallbackService::Local(_) => GlossaryRoute::NotSupported,
        }
    }

    /// The service it calls, when it is not on this device.
    pub fn remote(&self) -> Option<&RemoteService> {
        match &self.service {
            FallbackService::Remote(remote) => Some(remote),
            FallbackService::Local(_) => None,
        }
    }

    /// It runs on this device.
    pub fn is_local(&self) -> bool {
        matches!(self.service, FallbackService::Local(_))
    }

    /// The model the history names (a local model by its display name).
    pub fn model_name(&self) -> &str {
        match &self.service {
            FallbackService::Remote(remote) => &remote.model,
            FallbackService::Local(local) => &local.name,
        }
    }

    /// It recognises while the take is spoken: a realtime service ([`AsrProtocol::streams`]); never
    /// a model of this device.
    pub fn streams(&self) -> bool {
        self.remote().is_some_and(|r| AsrProtocol::resolve(self.provider, &r.url, &r.model).streams())
    }
}

/// The ledger key of `provider`'s `remote` for `kind`.
fn quota_key(kind: ServiceKind, provider: ProviderId, remote: &RemoteService) -> QuotaKey {
    QuotaKey { kind, provider, model: remote.model.clone(), url: remote.url.clone() }
}

/// The ledger key of `id`, a model of this device (docs/dictation.md §3.14): it has no endpoint.
fn local_key(id: &str) -> QuotaKey {
    QuotaKey { kind: ServiceKind::Asr, provider: ProviderId::Local, model: id.to_owned(), url: String::new() }
}

/// The selected model a service's chain starts from: its ledger key, and whether it is a model of
/// this device.
struct Primary {
    key: QuotaKey,
    local: bool,
}

/// A local fallback entry `id` as the library `models` sees it (docs/dictation.md §3.14): an
/// installed whole-take model of the library, or why it cannot run. A model under terms is never
/// one (§10.10): a take that falls back would land on an English-only medical model, and the speech
/// service may not hand its recognition to others.
fn local_target(kind: ServiceKind, id: &str, models: &[ModelState]) -> Result<LocalModelRef, EngineIssue> {
    let entry = models.iter().find(|m| m.id == id && m.capabilities.iter().any(|c| c == crate::models::CAPABILITY_OFFLINE));
    match entry {
        Some(m) if m.terms.is_some() => Err(EngineIssue::Unavailable),
        Some(m) if kind == ServiceKind::Asr && m.state.is_installed() => Ok(LocalModelRef::of(m)),
        Some(_) if kind == ServiceKind::Asr => Err(EngineIssue::ModelNotInstalled),
        _ => Err(EngineIssue::Unavailable),
    }
}

/// Resolve `kind`'s fallback entries (docs/dictation.md §3.5, §3.14) against the model library's
/// view `models`; `primary` is the selected model when it is ready. With recognition on this device
/// (`on_device`: selected, installed or not, where a library is), every service in the list is left
/// out (a failure never sends the audio away) and the chain runs only with `on_outage` on and a
/// model of this device ready.
fn fallback_plan(
    kind: ServiceKind,
    settings: &EngineSettings,
    secrets: &UserSecrets,
    built_in: &BuiltIn,
    models: &[ModelState],
    primary: Option<Primary>,
    on_device: bool,
) -> FallbackPlan {
    let config = settings.fallback(kind);
    let selected = primary.as_ref().map(|p| &p.key);
    let mut seen: Vec<QuotaKey> = Vec::new();
    let mut place = |key: QuotaKey, provider: ProviderId, service: FallbackService| {
        if selected == Some(&key) {
            FallbackRowState::SameAsSelected
        } else if seen.contains(&key) {
            FallbackRowState::Duplicate
        } else {
            seen.push(key.clone());
            FallbackRowState::Ready(FallbackTarget { provider, service, key })
        }
    };
    let rows: Vec<FallbackRow> = config
        .models
        .iter()
        .map(|entry| {
            let asked = trimmed(Some(&entry.model));
            if entry.provider == ProviderId::Local {
                let id = asked.unwrap_or_default();
                let state = match local_target(kind, id, models) {
                    Ok(local) => place(local_key(id), entry.provider, FallbackService::Local(local)),
                    Err(issue) => FallbackRowState::Issue(issue),
                };
                return FallbackRow { provider: entry.provider, model: id.to_owned(), state };
            }
            let row = match service_target_for(entry.provider, kind, asked, settings, secrets, built_in) {
                Err((issue, model)) => {
                    // docs/dictation.md §3.19: the row says the service stopped, not that this
                    // provider never offered it.
                    let stopped = kind == ServiceKind::Llm && entry.provider == ProviderId::Builtin && built_in.refine_retired();
                    let issue = if stopped { EngineIssue::BuiltinRetired } else { issue };
                    FallbackRow { provider: entry.provider, model: asked.map_or(model, str::to_owned), state: FallbackRowState::Issue(issue) }
                }
                Ok(remote) => {
                    let key = quota_key(kind, entry.provider, &remote);
                    let model = remote.model.clone();
                    FallbackRow { provider: entry.provider, model, state: place(key, entry.provider, FallbackService::Remote(remote)) }
                }
            };
            // docs/dictation.md §3.14: recognition on this device never moves on to a service.
            if on_device { FallbackRow { state: FallbackRowState::NotForLocal, ..row } } else { row }
        })
        .collect();
    let in_use = config.enabled
        && match &primary {
            None => false,
            Some(Primary { local: false, .. }) => true,
            Some(Primary { local: true, .. }) => {
                config.on_outage && rows.iter().any(|row| matches!(&row.state, FallbackRowState::Ready(target) if target.is_local()))
            }
        };
    FallbackPlan { enabled: config.enabled, on_outage: config.on_outage, in_use, selected: primary.map(|p| p.key).filter(|_| in_use), rows }
}

impl ResolvedEngines {
    /// Resolve without a model library in sight: a local model is named but not installed.
    pub fn resolve(settings: &EngineSettings, secrets: &UserSecrets, built_in: &BuiltIn) -> Self {
        Self::resolve_with_models(settings, secrets, built_in, &[])
    }

    /// Resolve with the model library's current view, so the local model's display name and
    /// `installed` flag are real. Built-in keys only ever travel with the built-in endpoints and a
    /// user key only with its own provider: the two never mix.
    pub fn resolve_with_models(settings: &EngineSettings, secrets: &UserSecrets, built_in: &BuiltIn, models: &[ModelState]) -> Self {
        let asr_provider = match settings.asr_provider {
            ProviderId::Builtin if !built_in.offers(ServiceKind::Asr) => ProviderId::Local,
            provider => provider,
        };
        let local = local_model_ref(settings, models);
        let (local_model, asr_remote, asr_issue, asr_model) = if asr_provider == ProviderId::Local {
            let issue = (!local.installed).then_some(EngineIssue::ModelNotInstalled);
            let name = local.name.clone();
            (Some(local.clone()), None, issue, name)
        } else {
            match service_target(asr_provider, ServiceKind::Asr, settings, secrets, built_in) {
                Ok(remote) => {
                    let model = remote.model.clone();
                    (None, Some(remote), None, model)
                }
                Err((issue, model)) => (None, None, Some(issue), model),
            }
        };
        let llm_provider = match settings.llm_provider {
            ProviderId::Builtin if !built_in.offers(ServiceKind::Llm) => None,
            provider => Some(provider),
        };
        let (refine, refine_issue, refine_model) = match llm_provider {
            None => (None, Some(if built_in.refine_retired() { EngineIssue::BuiltinRetired } else { EngineIssue::NoProvider }), String::new()),
            Some(provider) => match service_target(provider, ServiceKind::Llm, settings, secrets, built_in) {
                Ok(remote) => {
                    let model = remote.model.clone();
                    (Some(remote), None, model)
                }
                Err((issue, model)) => (None, Some(issue), model),
            },
        };
        let streaming_model = models.iter().find(|m| m.is_streaming()).map(LocalModelRef::of);
        let providers = provider_statuses(settings, secrets, built_in, &local, asr_provider, llm_provider);
        let cloud_preview = asr_provider == ProviderId::Builtin && asr_remote.is_some() && built_in.asr_live_preview;
        let asr_streams = asr_remote.as_ref().is_some_and(|r| AsrProtocol::resolve(asr_provider, &r.url, &r.model).streams());
        let asr_primary = match (&local_model, &asr_remote) {
            (Some(local), _) => local.installed.then(|| Primary { key: local_key(&local.id), local: true }),
            (None, Some(remote)) => Some(Primary { key: quota_key(ServiceKind::Asr, asr_provider, remote), local: false }),
            (None, None) => None,
        };
        let refine_primary =
            llm_provider.zip(refine.as_ref()).map(|(provider, remote)| Primary { key: quota_key(ServiceKind::Llm, provider, remote), local: false });
        // A phone has no library: its rows read as before (nothing of the device recognises there).
        let on_device = asr_provider == ProviderId::Local && !models.is_empty();
        let asr_fallback = fallback_plan(ServiceKind::Asr, settings, secrets, built_in, models, asr_primary, on_device);
        let refine_fallback = fallback_plan(ServiceKind::Llm, settings, secrets, built_in, models, refine_primary, false);
        Self {
            asr_provider,
            local_model,
            asr_remote,
            asr_issue,
            asr_model,
            language: trimmed(settings.language.as_deref()).map(str::to_owned),
            refine_enabled: settings.refine_enabled,
            refine_preset: settings.refine_preset,
            llm_provider,
            refine,
            refine_issue,
            refine_model,
            provider_preview: settings.provider_preview,
            local_preview: settings.local_preview,
            output_mode: settings.output_mode,
            vad_trim: settings.vad_trim,
            chinese_script: settings.chinese_script,
            output_language: output_language_code(settings.output_language.as_deref()),
            streaming_model,
            cloud_preview,
            asr_streams,
            local_device: settings.local_device,
            local_gpu: trimmed(settings.local_gpu.as_deref()).map(str::to_owned),
            local_threads: settings.local_threads,
            inject: settings.inject,
            clipboard_after: settings.clipboard_after,
            switched_window: settings.switched_window,
            insert_check: settings.insert_check,
            result_cards_stay: settings.result_cards_stay,
            follow_edits: settings.follow_edits,
            done_dwell_ms: settings.done_dwell_ms,
            asr_fallback,
            refine_fallback,
            metering: None,
            for_one_take: false,
            providers,
        }
    }

    /// This configuration as if `target` were the selected model of `kind`'s service (docs/dictation.md
    /// §3.5): only that service's fields change, and neither service has fallback models. What the
    /// engine hands the shell's client factory to build a fallback model's client.
    pub fn with_candidate(&self, kind: ServiceKind, target: &FallbackTarget) -> Self {
        let mut view = Self { asr_fallback: FallbackPlan::default(), refine_fallback: FallbackPlan::default(), ..self.clone() };
        match (kind, &target.service) {
            (ServiceKind::Asr, FallbackService::Remote(remote)) => {
                view.asr_provider = target.provider;
                view.local_model = None;
                view.asr_remote = Some(remote.clone());
                view.asr_issue = None;
                view.asr_model = remote.model.clone();
                view.asr_streams = target.streams();
                view.cloud_preview = false;
            }
            // docs/dictation.md §3.14: a model of this device, as if it were the selected one.
            (ServiceKind::Asr, FallbackService::Local(local)) => {
                view.asr_provider = ProviderId::Local;
                view.local_model = Some(local.clone());
                view.asr_remote = None;
                view.asr_issue = None;
                view.asr_model = local.name.clone();
                view.asr_streams = false;
                view.cloud_preview = false;
            }
            (ServiceKind::Llm, FallbackService::Remote(remote)) => {
                view.llm_provider = Some(target.provider);
                view.refine = Some(remote.clone());
                view.refine_issue = None;
                view.refine_model = remote.model.clone();
            }
            // Never resolved: the clean-up has no models on this device.
            (ServiceKind::Llm, FallbackService::Local(_)) => {}
        }
        view
    }

    /// Recognition is on-device.
    pub fn is_local(&self) -> bool {
        self.asr_provider == ProviderId::Local
    }

    /// What this configuration can recognise a take with while it is spoken (docs/dictation.md
    /// §11.8–§11.10): the built-in service when it recognises and previews (user request
    /// 2026-09-30: Qwen3-ASR previews itself), for a whole take with 服务商的实时文字 on and for a
    /// streaming take whatever it says (user request 2026-11-23, [`LiveSources::plan`]); a realtime
    /// model of the service in use whatever the switches say (it recognises while the take is
    /// spoken anyway), the library's streaming model when 本地模型预览 is on and it is installed.
    /// Other cloud services do not preview: each preview is another request, which their owners pay
    /// for.
    pub fn live_sources(&self) -> LiveSources {
        LiveSources { cloud: self.cloud_preview, stream: self.asr_streams, provider_shown: self.provider_preview, local: self.local_preview_ready() }
    }

    /// 本地模型预览 is on and the library's streaming model is installed.
    pub fn local_preview_ready(&self) -> bool {
        self.local_preview && self.streaming_model.as_ref().is_some_and(|m| m.installed)
    }

    /// What recognises the next take while it is spoken ([`LivePlan::text`]), as long as no fallback
    /// model stands in for the selected one (that is [`ResolvedEngines::status_with`]'s).
    pub fn live_source(&self) -> Option<LiveSource> {
        self.live_sources().plan(true, true, self.output_mode.is_streaming()).text
    }

    /// Whose words the pill shows while the next take is spoken ([`LivePlan::shown`]).
    pub fn preview_source(&self) -> Option<LiveSource> {
        self.live_sources().plan(true, true, self.output_mode.is_streaming()).shown
    }

    /// The streaming output modes take effect: something would recognise a streaming take while
    /// it is spoken (docs/dictation.md §11.10, §12). Asked as if the take streamed, so the built-in
    /// service counts with 服务商的实时文字 off while a whole take is set too.
    pub fn live_ready(&self) -> bool {
        self.live_sources().plan(true, true, true).text.is_some()
    }

    /// The output mode a `DictationStart` would run with now (docs/dictation.md §12): the two
    /// streaming modes need something recognising the take while it is spoken
    /// ([`ResolvedEngines::live_ready`]), otherwise `WholeTake`. A realtime model's own stream turns
    /// `WholeTake` into `StreamingFinal` (§11.9): the same text, inserted at the end, without
    /// recognising the take a second time — also while its words are not shown (§11.10).
    pub fn effective_output_mode(&self) -> OutputMode {
        self.output_mode_with(self.live_source())
    }

    /// [`ResolvedEngines::effective_output_mode`] with `text` recognising the take as it is spoken.
    /// A local model that takes whole recordings only runs every take whole (docs/dictation.md
    /// §10.10).
    fn output_mode_with(&self, text: Option<LiveSource>) -> OutputMode {
        if self.whole_take_model() {
            return OutputMode::WholeTake;
        }
        match self.output_mode {
            OutputMode::WholeTake if text == Some(LiveSource::Stream) => OutputMode::StreamingFinal,
            mode if mode.is_streaming() && text.is_none() => OutputMode::WholeTake,
            mode => mode,
        }
    }

    /// Recognition runs on a local model that takes whole recordings only (docs/dictation.md
    /// §10.10, MedASR).
    pub fn whole_take_model(&self) -> bool {
        self.asr_provider == ProviderId::Local && self.local_model.as_ref().is_some_and(|m| m.whole_take_only)
    }

    /// The recognition fallback model that takes the next request in the selected model's place,
    /// if one does (docs/dictation.md §3.5): while the chain runs, the first model with quota left
    /// as `ledger` sees it, in the order the engine's chain asks them.
    fn asr_stand_in(&self, ledger: &QuotaLedger) -> Option<&FallbackTarget> {
        let selected = self.asr_fallback.selected.as_ref()?;
        let targets: Vec<&FallbackTarget> = self.asr_fallback.targets().collect();
        let keys: Vec<&QuotaKey> = std::iter::once(selected).chain(targets.iter().map(|t| &t.key)).collect();
        let first = *open_order(&keys, ledger).first()?;
        first.checked_sub(1).map(|i| targets[i])
    }

    /// The UI projection without a ledger: no model is known to have run out of quota.
    pub fn status(&self) -> EngineStatus {
        self.status_with(&QuotaLedger::default())
    }

    /// Where the glossary goes in the selected model's recognition requests (docs/dictation.md
    /// §30.6): nowhere on-device, the remote service's way, unknown while no remote service can run.
    pub fn glossary_route(&self) -> Option<GlossaryRoute> {
        if self.asr_provider == ProviderId::Local {
            return Some(GlossaryRoute::NotSupported);
        }
        self.asr_remote.as_ref().map(|remote| GlossaryRoute::for_service(self.asr_provider, &remote.url, &remote.model))
    }

    /// The UI projection: provider ids, models, user-entered hosts and key presence only, and from
    /// `ledger` which fallback models ran out of quota (docs/dictation.md §3.5).
    pub fn status_with(&self, ledger: &QuotaLedger) -> EngineStatus {
        let user_host = |provider: ProviderId, remote: &Option<RemoteService>| match (provider, remote) {
            (ProviderId::Builtin | ProviderId::Local, _) | (_, None) => String::new(),
            (_, Some(r)) => host_of(&r.url),
        };
        // §3.5, §11.9: a realtime model's stream comes from the first model with quota left. While
        // a model that takes whole recordings only stands in for it, the take does not stream (the
        // engine's `live_plan`): a streaming mode runs as a whole take through the chain
        // (2026-11-23), the local model only previews when it can, and with nothing previewing the
        // live source stays the realtime model.
        let stand_in = self.asr_stand_in(ledger);
        let stream_now = stand_in.is_none_or(FallbackTarget::streams);
        let selected_now = stand_in.is_none();
        // §12: a streaming mode without a source runs as a whole take, and its sources are then a
        // whole take's.
        let effective = self.output_mode_with(self.live_sources().plan(stream_now, selected_now, self.output_mode.is_streaming()).text);
        let plan = self.live_sources().plan(stream_now, selected_now, effective.is_streaming());
        // With nothing previewing while a fallback model stands in, the live source stays the
        // selected service: the realtime model, or the built-in service (2026-11-24), so the
        // settings page names the fallback model as the reason.
        let live_source =
            plan.text.or_else(|| if self.asr_streams { Some(LiveSource::Stream) } else { (self.cloud_preview && !selected_now).then_some(LiveSource::Cloud) });
        // §11.10: the provider whose words the pill shows — the one standing in, if one does.
        let preview_provider = match plan.shown {
            Some(LiveSource::Cloud | LiveSource::Stream) => Some(stand_in.map_or(self.asr_provider, |target| target.provider)),
            Some(LiveSource::Local) | None => None,
        };
        EngineStatus {
            asr_provider: self.asr_provider,
            asr_ready: self.asr_issue.is_none(),
            asr_issue: self.asr_issue,
            asr_model: self.asr_model.clone(),
            asr_host: user_host(self.asr_provider, &self.asr_remote),
            local_model: self.local_model.as_ref().map(|m| m.id.clone()),
            local_ready: self.local_model.as_ref().is_some_and(|m| m.installed),
            // §11.10: a streaming take would have a source (the streaming modes take effect).
            live_ready: self.live_sources().plan(stream_now, selected_now, true).text.is_some(),
            live_source,
            preview_source: plan.shown,
            preview_provider,
            effective_output_mode: effective,
            language: self.language.clone(),
            refine_enabled: self.refine_enabled,
            llm_provider: self.llm_provider,
            refine_ready: self.refine_issue.is_none(),
            refine_issue: self.refine_issue,
            refine_model: self.refine_model.clone(),
            refine_host: self.llm_provider.map(|p| user_host(p, &self.refine)).unwrap_or_default(),
            inject: self.inject,
            providers: self.providers.clone(),
            asr_fallback: self.asr_fallback.status(ledger),
            llm_fallback: self.refine_fallback.status(ledger),
            // §30.6: a fallback model standing in sends its requests its own way.
            glossary: stand_in.map_or_else(|| self.glossary_route(), |target| Some(target.glossary_route())),
        }
    }
}

impl std::fmt::Debug for ResolvedEngines {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedEngines")
            .field("asr_provider", &self.asr_provider)
            .field("asr_issue", &self.asr_issue)
            .field("asr_model", &self.asr_model)
            .field("llm_provider", &self.llm_provider)
            .field("refine_issue", &self.refine_issue)
            .field("refine_model", &self.refine_model)
            .finish_non_exhaustive()
    }
}

fn local_model_ref(settings: &EngineSettings, models: &[ModelState]) -> LocalModelRef {
    let id = trimmed(settings.local_model.as_deref()).unwrap_or(DEFAULT_LOCAL_MODEL_ID).to_owned();
    models.iter().find(|m| m.id == id).map_or_else(|| LocalModelRef { name: id.clone(), id, ..LocalModelRef::default() }, LocalModelRef::of)
}

/// The endpoint, model and key `provider` uses for `kind`, or why it cannot run (with the model
/// that would be used, for display). Never called for the on-device provider.
fn service_target(
    provider: ProviderId,
    kind: ServiceKind,
    settings: &EngineSettings,
    secrets: &UserSecrets,
    built_in: &BuiltIn,
) -> Result<RemoteService, (EngineIssue, String)> {
    service_target_for(provider, kind, None, settings, secrets, built_in)
}

/// [`service_target`] with `model` instead of the provider card's (a fallback model, docs/dictation.md
/// §3.5); the endpoint and the key stay the provider's. The built-in service takes only its own
/// models ([`BuiltIn::models`]).
fn service_target_for(
    provider: ProviderId,
    kind: ServiceKind,
    model: Option<&str>,
    settings: &EngineSettings,
    secrets: &UserSecrets,
    built_in: &BuiltIn,
) -> Result<RemoteService, (EngineIssue, String)> {
    let spec = provider.spec();
    let Some(preset) = spec.service(kind).filter(|_| provider != ProviderId::Local) else {
        return Err((EngineIssue::Unavailable, String::new()));
    };
    let choice = settings.providers.get(&provider);
    if provider == ProviderId::Builtin {
        return built_in.service(kind, model.or_else(|| choice.and_then(|c| c.model(kind)))).ok_or((EngineIssue::Unavailable, String::new()));
    }
    let url = choice.and_then(|c| c.url(kind)).map(str::to_owned).or_else(|| (!preset.base_url.is_empty()).then(|| preset.base_url.to_owned()));
    let model = model.or_else(|| choice.and_then(|c| c.model(kind))).map(str::to_owned).or_else(|| preset.models.first().map(|m| (*m).to_owned()));
    let key = secrets.get(provider, kind).map(str::to_owned);
    let shown = model.clone().unwrap_or_default();
    let Some(url) = url else { return Err((EngineIssue::UrlMissing, shown)) };
    if spec.key == KeyPolicy::Required && key.is_none() {
        return Err((EngineIssue::KeyMissing, shown));
    }
    let Some(model) = model else { return Err((EngineIssue::ModelMissing, shown)) };
    // docs/dictation.md §3.7: the custom provider's clean-up may speak the Responses interface;
    // the effort only goes with it.
    let api = match (provider, kind) {
        (ProviderId::Custom, ServiceKind::Llm) => choice.and_then(|c| c.llm_api).unwrap_or_default(),
        _ => LlmApi::ChatCompletions,
    };
    let reasoning = if api == LlmApi::Responses { choice.and_then(|c| c.llm_reasoning) } else { None };
    // Resolve after selecting the model, including a one-off retry or a fallback.
    let chat = choice
        .filter(|_| kind == ServiceKind::Llm && api == LlmApi::ChatCompletions)
        .and_then(|c| c.chat_options.iter().find(|o| o.model == model && o.base_url == url.trim_end_matches('/') && o.valid()));
    Ok(RemoteService { url, model, key, api, reasoning, chat_thinking: chat.and_then(|o| o.thinking), max_tokens: chat.and_then(|o| o.max_tokens) })
}

fn provider_statuses(
    settings: &EngineSettings,
    secrets: &UserSecrets,
    built_in: &BuiltIn,
    local: &LocalModelRef,
    asr_provider: ProviderId,
    llm_provider: Option<ProviderId>,
) -> Vec<ProviderStatus> {
    let service = |provider: ProviderId, kind: ServiceKind| -> Option<ServiceStatus> {
        let spec = provider.spec();
        let preset = spec.service(kind)?;
        let active = match kind {
            ServiceKind::Asr => asr_provider == provider,
            ServiceKind::Llm => llm_provider == Some(provider),
        };
        match provider {
            ProviderId::Builtin => {
                let remote = built_in.service(kind, settings.provider(provider).model(kind))?;
                let key = SecretState {
                    set: remote.key.is_some(),
                    source: if remote.key.is_some() { SecretSource::Builtin } else { SecretSource::None },
                    credential_set: None,
                };
                Some(ServiceStatus {
                    model: remote.model,
                    presets: built_in.models(kind).into_iter().map(str::to_owned).collect(),
                    base_url: None,
                    default_base_url: None,
                    key,
                    issue: None,
                    active,
                    listed: Vec::new(),
                    sites: Vec::new(),
                })
            }
            ProviderId::Local => Some(ServiceStatus {
                model: local.id.clone(),
                presets: Vec::new(),
                base_url: None,
                default_base_url: None,
                key: SecretState::default(),
                issue: (!local.installed).then_some(EngineIssue::ModelNotInstalled),
                active,
                listed: Vec::new(),
                sites: Vec::new(),
            }),
            _ => {
                let target = service_target(provider, kind, settings, secrets, built_in);
                let choice = settings.provider(provider);
                let (model, issue) = match &target {
                    Ok(remote) => (remote.model.clone(), None),
                    Err((issue, model)) => (model.clone(), Some(*issue)),
                };
                let default_base_url = (!preset.base_url.is_empty()).then(|| preset.base_url.to_owned());
                Some(ServiceStatus {
                    model,
                    presets: preset.models.iter().map(|m| (*m).to_owned()).collect(),
                    base_url: choice.url(kind).map(str::to_owned).or_else(|| default_base_url.clone()),
                    default_base_url,
                    key: SecretState::user(provider, secrets.get(provider, kind)),
                    issue,
                    active,
                    listed: Vec::new(),
                    sites: preset.sites.iter().map(|site| SiteStatus { id: site.id, base_url: site.base_url.to_owned() }).collect(),
                })
            }
        }
    };
    PROVIDERS
        .iter()
        .filter_map(|spec| {
            let asr = service(spec.id, ServiceKind::Asr);
            let llm = service(spec.id, ServiceKind::Llm);
            (asr.is_some() || llm.is_some()).then(|| ProviderStatus {
                id: spec.id,
                key: spec.key,
                credential: spec
                    .credential
                    .sets()
                    .iter()
                    .map(|set| CredentialSetStatus {
                        id: set.id.to_owned(),
                        fields: set.fields.iter().map(|f| CredentialFieldStatus { id: f.id.to_owned(), secret: f.secret, required: f.required }).collect(),
                    })
                    .collect(),
                lists_models: spec.lists_models,
                on_device: spec.on_device,
                console: spec.console_url.is_some(),
                quota: spec.quota_url.is_some(),
                setup: spec.setup_url.is_some(),
                asr,
                llm,
            })
        })
        .collect()
}

/// One provider as the engines pane shows it (`EngineStatus.providers`).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct ProviderStatus {
    /// Id.
    pub id: ProviderId,
    /// Credential policy.
    pub key: KeyPolicy,
    /// For a credential of several fields, its sets, the default first (docs/dictation.md §3.15);
    /// empty for a plain key.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credential: Vec<CredentialSetStatus>,
    /// The vendor lists its models (`GET /models`); without it 测试连接 checks the credential and
    /// the selects offer the suggested models.
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub lists_models: bool,
    /// Runs on this machine.
    pub on_device: bool,
    /// The shell can open the vendor's key page (`provider_console_open`; the phone too since
    /// 2026-10-01).
    pub console: bool,
    /// The shell can open the vendor's page of free quota and usage (`provider_console_open` with
    /// `page: quota`, docs/dictation.md §3.5).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub quota: bool,
    /// The shell can open the vendor's page where the service is activated or the credential's app
    /// is created (`provider_console_open` with `page: setup`, docs/dictation.md §3.16).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub setup: bool,
    /// Recognition, when the provider offers it in this build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr: Option<ServiceStatus>,
    /// Clean-up, when the provider offers it in this build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm: Option<ServiceStatus>,
}

/// One way a vendor's credential is made up, as the card's form asks for it
/// ([`crate::providers::CredentialSet`]).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CredentialSetStatus {
    /// Id (the stored credential's `set`).
    pub id: String,
    /// Its fields, in the form's order.
    pub fields: Vec<CredentialFieldStatus>,
}

/// One field of a credential set ([`crate::providers::CredentialField`]).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CredentialFieldStatus {
    /// Id (the JSON key, `engines.credential.<id>` labels it).
    pub id: String,
    /// Hidden while typed.
    pub secret: bool,
    /// The service refuses requests without it.
    pub required: bool,
}

fn yes() -> bool {
    true
}

#[allow(clippy::trivially_copy_pass_by_ref)] // serde's `skip_serializing_if` passes a reference
fn is_yes(value: &bool) -> bool {
    *value
}

/// One service of a provider.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct ServiceStatus {
    /// Model in effect (`""` when none is chosen); the catalogue id for the on-device provider.
    pub model: String,
    /// Suggested models (the built-in service's own; empty on-device, where the model library
    /// lists them, and for the custom endpoint and Ollama).
    pub presets: Vec<String>,
    /// The endpoint requests go to. `None` for the built-in and on-device providers: the built-in
    /// host is never shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// The vendor's public endpoint (the placeholder of the URL field); `None` for the custom one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_base_url: Option<String>,
    /// Key presence and source.
    pub key: SecretState,
    /// Why it cannot run; `None` = ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<EngineIssue>,
    /// The provider in use for this service.
    pub active: bool,
    /// The models the provider lists for the saved endpoint and key that can serve this service
    /// (docs/dictation.md §3.3): fetched when a model list opens, and by a 测试连接 with the saved
    /// values; empty until a list arrived. Every model select offers them after `presets`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub listed: Vec<String>,
    /// The vendor's sites, the default first (docs/dictation.md §3.2); empty for a vendor with one
    /// address. The card's site switch writes one of their URLs into the URL field.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sites: Vec<SiteStatus>,
}

/// One of a vendor's sites, as the card's site switch offers it ([`crate::providers::ProviderSite`]).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct SiteStatus {
    /// Which site.
    pub id: SiteId,
    /// The service's base URL there.
    pub base_url: String,
}

/// `UiState.engines`: the resolved configuration without any key, and without the built-in
/// service's host.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct EngineStatus {
    /// The recognition provider in effect.
    pub asr_provider: ProviderId,
    /// Recognition can run; the home button is disabled until it can.
    pub asr_ready: bool,
    /// Why it cannot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asr_issue: Option<EngineIssue>,
    /// Recognition model (the local model's display name on-device).
    pub asr_model: String,
    /// Host of the recognition endpoint the user chose; `""` for the built-in service (never shown)
    /// and on-device.
    pub asr_host: String,
    /// Selected local model's catalogue id (on-device only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_model: Option<String>,
    /// On-device and the model's files are on disk and verified.
    pub local_ready: bool,
    /// A streaming take would be recognised while it is spoken (docs/dictation.md §11.10), so the
    /// streaming output modes take effect, except on a local model that takes whole recordings
    /// only (MedASR, §10.10): every mode runs whole then, and this only says whether something
    /// would recognise the take as it is spoken ([`EngineStatus::effective_output_mode`] says how
    /// the next take runs). Asked as if the take streamed, so the built-in service
    /// counts with 服务商的实时文字 off while a whole take is set too (2026-11-23). What recognises
    /// the next take is [`EngineStatus::live_source`], whose words the pill shows
    /// [`EngineStatus::preview_source`]. `false` while a fallback model that takes whole recordings
    /// only stands in for the realtime model, or any fallback model for the built-in service
    /// (§3.5, 2026-11-24): the streaming modes run whole then, whatever the local model previews.
    pub live_ready: bool,
    /// What recognises the next take while it is spoken; `None` when nothing does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_source: Option<LiveSource>,
    /// Whose words the pill shows while the next take is spoken (docs/dictation.md §11.10); `None`
    /// when it shows none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_source: Option<LiveSource>,
    /// The provider whose words those are when the source is `cloud` or `stream`: the selected one,
    /// or the fallback model's that stands in for it (§3.5). `None` for the local model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_provider: Option<ProviderId>,
    /// The output mode the next `DictationStart` really runs with (docs/dictation.md §12).
    pub effective_output_mode: OutputMode,
    /// Language hint.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// Whether takes are cleaned up.
    pub refine_enabled: bool,
    /// The clean-up provider chosen (`None` in a build without the built-in one, until the user
    /// picks one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_provider: Option<ProviderId>,
    /// The clean-up can run (whatever `refine_enabled` says).
    pub refine_ready: bool,
    /// Why it cannot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refine_issue: Option<EngineIssue>,
    /// Clean-up model.
    pub refine_model: String,
    /// Host of the clean-up endpoint the user chose; `""` for the built-in service.
    pub refine_host: String,
    /// Injection route.
    pub inject: InjectMode,
    /// Every provider this build offers, in display order.
    pub providers: Vec<ProviderStatus>,
    /// The recognition fallback models (docs/dictation.md §3.5).
    pub asr_fallback: FallbackStatus,
    /// The clean-up fallback models.
    pub llm_fallback: FallbackStatus,
    /// Where the glossary goes in the recognition service's requests (docs/dictation.md §30.6);
    /// `None` while recognition has no service that can run (a key is missing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glossary: Option<GlossaryRoute>,
}

/// `EngineStatus.asr_fallback` / `llm_fallback` (docs/dictation.md §3.5).
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FallbackStatus {
    /// The switch.
    pub enabled: bool,
    /// The chain runs: the switch is on and the selected service is ready and remote.
    pub in_use: bool,
    /// The selected model ran out of quota or failed: it is asked again then (ms since the epoch).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_retry_at_ms: Option<u64>,
    /// Why it is skipped until then (docs/dictation.md §3.14).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_retry_reason: Option<SwitchReason>,
    /// One row per settings entry, in order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<FallbackModelStatus>,
}

/// One fallback model as the engines pages show it.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct FallbackModelStatus {
    /// Whose model.
    pub provider: ProviderId,
    /// The model in effect (the built-in service's own for `builtin`).
    pub model: String,
    /// Why it cannot run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<EngineIssue>,
    /// Why it is not in the chain although it could run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip: Option<FallbackSkip>,
    /// It ran out of quota or failed: it is asked again then (ms since the epoch).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at_ms: Option<u64>,
    /// Why it is skipped until then (docs/dictation.md §3.14).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_reason: Option<SwitchReason>,
}

/// Why a fallback model that could run is left out of the chain.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FallbackSkip {
    /// It is the selected model.
    SameAsSelected,
    /// An entry above it is the same model.
    Duplicate,
    /// A service while recognition is on this device (docs/dictation.md §3.14): the audio does not
    /// leave the device for a failure.
    NotForLocal,
}

impl Default for EngineStatus {
    /// Mirrors `emptyEngineStatus()` in `schema.ts`: nothing resolved yet.
    fn default() -> Self {
        Self {
            asr_provider: ProviderId::Builtin,
            asr_ready: false,
            asr_issue: None,
            asr_model: String::new(),
            asr_host: String::new(),
            local_model: None,
            local_ready: false,
            live_ready: false,
            live_source: None,
            preview_source: None,
            preview_provider: None,
            effective_output_mode: OutputMode::WholeTake,
            language: None,
            refine_enabled: true,
            llm_provider: None,
            refine_ready: false,
            refine_issue: None,
            refine_model: String::new(),
            refine_host: String::new(),
            inject: InjectMode::Paste,
            providers: Vec::new(),
            asr_fallback: FallbackStatus::default(),
            llm_fallback: FallbackStatus::default(),
            glossary: None,
        }
    }
}

/// Host part of a URL (`https://api.example.com/v1` → `api.example.com`); the input itself,
/// trimmed of scheme and path, when it does not parse.
pub fn host_of(url: &str) -> String {
    if let Ok(parsed) = url::Url::parse(url)
        && let Some(host) = parsed.host_str()
    {
        return host.to_owned();
    }
    let no_scheme = url.split_once("://").map_or(url, |(_, rest)| rest);
    no_scheme.split(['/', '?', '#']).next().unwrap_or_default().trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILT: BuiltIn = BuiltIn {
        asr_url: Some("https://asr.builtin.test"),
        asr_token: Some("built-asr-token"),
        asr_model: "Qwen/Qwen3-ASR-1.7B",
        refine_url: Some("https://llm.builtin.test/v1"),
        refine_api_key: Some("built-refine-key"),
        refine_model: "qwen/qwen3.8-27b",
        asr_live_preview: false,
    };

    fn with_provider(provider: ProviderId, choice: ProviderSettings) -> BTreeMap<ProviderId, ProviderSettings> {
        BTreeMap::from([(provider, choice)])
    }

    /// docs/dictation.md §30.6: where the glossary goes, by the recognition service in use — the
    /// `prompt` of an OpenAI-compatible endpoint and of the built-in service, hot words for Model
    /// Studio's `qwen-audio` models, nowhere for its other models and the on-device ones — and
    /// nothing said while no service can run.
    #[test]
    fn the_status_says_where_the_glossary_goes() {
        let route = |provider: ProviderId, model: Option<&str>, key: bool, built_in: &BuiltIn| {
            let mut secrets = UserSecrets::default();
            if key {
                secrets.set(provider, ServiceKind::Asr, Some("sk-test".into()));
            }
            let choice = ProviderSettings { asr_model: model.map(str::to_owned), ..Default::default() };
            let settings = EngineSettings { asr_provider: provider, providers: with_provider(provider, choice), ..EngineSettings::default() };
            ResolvedEngines::resolve(&settings, &secrets, built_in).status().glossary
        };
        let cases = [
            (ProviderId::Openai, Some("whisper-1"), Some(GlossaryRoute::Prompt)),
            (ProviderId::Groq, None, Some(GlossaryRoute::Prompt)),
            (ProviderId::Aliyun, Some("qwen-audio-3.1-asr-flash"), Some(GlossaryRoute::Hotwords)),
            (ProviderId::Aliyun, Some("qwen-audio-3.1-asr-flash-streaming"), Some(GlossaryRoute::Hotwords)),
            (ProviderId::Aliyun, Some("qwen-audio-3.1-asr-flash-message"), Some(GlossaryRoute::Hotwords)),
            (ProviderId::Aliyun, Some("qwen3-asr-flash"), Some(GlossaryRoute::NotSupported)),
            // docs/dictation.md §3.15: Fun-ASR takes the glossary as its context, the vendors their way.
            (ProviderId::Aliyun, Some("fun-asr-flash-2026-06-15"), Some(GlossaryRoute::Prompt)),
            (ProviderId::Aliyun, Some("fun-asr-flash-8k-realtime"), Some(GlossaryRoute::NotSupported)),
            (ProviderId::Aliyun, Some("paraformer-realtime-v2"), Some(GlossaryRoute::NotSupported)),
            (ProviderId::Tencent, None, Some(GlossaryRoute::Hotwords)),
            (ProviderId::Iflytek, None, Some(GlossaryRoute::NotSupported)),
            (ProviderId::Stepfun, Some("stepaudio-2.5-asr-stream"), Some(GlossaryRoute::Prompt)),
        ];
        for (provider, model, expected) in cases {
            assert_eq!(route(provider, model, true, &BuiltIn::EMPTY), expected, "{provider:?} {model:?}");
        }
        assert_eq!(route(ProviderId::Local, None, false, &BuiltIn::EMPTY), Some(GlossaryRoute::NotSupported), "on-device");
        assert_eq!(route(ProviderId::Builtin, None, false, &BUILT), Some(GlossaryRoute::Prompt), "the built-in service");
        assert_eq!(route(ProviderId::Openai, Some("whisper-1"), false, &BuiltIn::EMPTY), None, "no key, no request");
        let names: Vec<String> = [GlossaryRoute::Prompt, GlossaryRoute::Hotwords, GlossaryRoute::NotSupported, GlossaryRoute::Empty]
            .iter()
            .map(|r| serde_json::to_string(r).unwrap())
            .collect();
        assert_eq!(names, [r#""prompt""#, r#""hotwords""#, r#""not_supported""#, r#""empty""#]);
    }

    /// docs/dictation.md §35.10: the experiment is off unless switched on, and written only then.
    #[test]
    fn following_edits_is_off_unless_switched_on() {
        let s = EngineSettings::default();
        assert!(!s.follow_edits);
        assert!(!serde_json::to_string(&s).unwrap().contains("follow_edits"), "off is not written");
        let on = EngineSettings { follow_edits: true, ..EngineSettings::default() };
        let json = serde_json::to_string(&on).unwrap();
        assert!(json.contains(r#""follow_edits":true"#), "{json}");
        let back: EngineSettings = serde_json::from_str(&json).unwrap();
        assert!(back.follow_edits);
        let old: EngineSettings = serde_json::from_str("{}").unwrap();
        assert!(!old.follow_edits, "a file from before reads as off");
        let resolved = ResolvedEngines::resolve(&on, &UserSecrets::default(), &BuiltIn::EMPTY);
        assert!(resolved.follow_edits, "resolved as configured");
    }

    /// docs/dictation.md §28 (D13): 检查文字是否写入 and 识别结果卡片常驻 are on by default, read as on
    /// from files written before them, and only written once switched off.
    #[test]
    fn the_insert_check_and_the_result_cards_are_on_unless_switched_off() {
        let s = EngineSettings::default();
        assert!(s.insert_check && s.result_cards_stay);
        let old: EngineSettings = serde_json::from_str(r#"{"refine_enabled":false,"inject":"paste"}"#).unwrap();
        assert!(old.insert_check && old.result_cards_stay, "a file from before reads as on");
        let off = EngineSettings { insert_check: false, result_cards_stay: false, ..EngineSettings::default() };
        let json = serde_json::to_string(&off).unwrap();
        assert!(json.contains(r#""insert_check":false"#) && json.contains(r#""result_cards_stay":false"#), "{json}");
        assert_eq!(serde_json::from_str::<EngineSettings>(&json).unwrap(), off);
        let one: EngineSettings = serde_json::from_str(r#"{"result_cards_stay":false}"#).unwrap();
        assert!(one.insert_check && !one.result_cards_stay);
        let resolved = ResolvedEngines::resolve(&one, &UserSecrets::default(), &BuiltIn::EMPTY);
        assert!(resolved.insert_check && !resolved.result_cards_stay, "resolved as configured");
    }

    #[test]
    fn defaults_and_serde_shapes() {
        let s = EngineSettings::default();
        assert_eq!((s.asr_provider, s.llm_provider), (ProviderId::Builtin, ProviderId::Builtin));
        assert!(s.refine_enabled && s.provider_preview && s.local_preview && !s.vad_trim);
        assert_eq!(s.inject, InjectMode::Paste);
        assert_eq!(
            serde_json::to_string(&s).unwrap(),
            r#"{"asr_provider":"builtin","llm_provider":"builtin","refine_enabled":true,"refine_preset":"proofread","local_device":"auto","provider_preview":true,"local_preview":true,"output_mode":"whole_take","vad_trim":false,"chinese_script":"simplified","inject":"paste"}"#
        );
        let parsed: EngineSettings = serde_json::from_str(
            r#"{"asr_provider":"groq","providers":{"groq":{"asr_model":"whisper-large-v3"},"custom":{"llm_url":"http://10.0.0.2:8000/v1"}},"local_threads":6,"local_device":"gpu","local_gpu":"Vulkan0"}"#,
        )
        .unwrap();
        assert_eq!(parsed.asr_provider, ProviderId::Groq);
        assert_eq!(parsed.llm_provider, ProviderId::Builtin, "missing keys take the defaults");
        assert_eq!(parsed.provider(ProviderId::Groq).model(ServiceKind::Asr), Some("whisper-large-v3"));
        assert_eq!(parsed.provider(ProviderId::Custom).url(ServiceKind::Llm), Some("http://10.0.0.2:8000/v1"));
        assert_eq!(parsed.refine_preset, PresetId::default(), "settings from before presets refine with 校对");
        let custom = uuid::Uuid::new_v4();
        let chosen: EngineSettings = serde_json::from_str(&format!(r#"{{"refine_preset":"{custom}"}}"#)).unwrap();
        assert_eq!(chosen.refine_preset, PresetId::Custom(custom));
        assert!(serde_json::from_str::<EngineSettings>(r#"{"refine_preset":"casual"}"#).is_err(), "unknown presets are refused");
        assert_eq!(parsed.provider(ProviderId::Openai), ProviderSettings::default());
        assert_eq!((parsed.local_device, parsed.local_gpu.as_deref(), parsed.local_threads), (LocalDevice::Gpu, Some("Vulkan0"), Some(6)));
        let round = serde_json::to_string(&parsed).unwrap();
        assert!(round.contains(r#""providers":{"groq":{"asr_model":"whisper-large-v3"},"custom":{"llm_url":"http://10.0.0.2:8000/v1"}}"#), "{round}");
        assert!(serde_json::from_str::<EngineSettings>(r#"{"asr_provider":"edge"}"#).is_err(), "unknown providers are refused");
        assert!(serde_json::from_str::<EngineSettings>(r#"{"local_device":"npu"}"#).is_err(), "unknown devices are refused");
        let empty = EngineStatus::default();
        let json = serde_json::to_string(&empty).unwrap();
        assert!(!json.contains("language") && !json.contains("local_model") && !json.contains("llm_provider"), "{json}");
        assert_eq!(serde_json::from_str::<EngineStatus>(&json).unwrap(), empty);
        assert_eq!(serde_json::from_str::<EngineStatus>("{}").unwrap(), empty, "every field has a default");
        assert_eq!(
            serde_json::to_string(&SecretState { set: true, source: SecretSource::Builtin, credential_set: None }).unwrap(),
            r#"{"set":true,"source":"builtin"}"#
        );
        assert_eq!(serde_json::to_string(&EngineIssue::KeyMissing).unwrap(), r#""key_missing""#);
    }

    #[test]
    fn built_in_reads_empty_as_unset_and_debug_names_no_host_or_secret() {
        assert_eq!(present(Some("")), None);
        assert_eq!(present(Some("x")), Some("x"));
        let b = BuiltIn::from_build();
        assert!(!b.asr_model.is_empty() && !b.refine_model.is_empty());
        let dbg = format!("{BUILT:?}");
        assert!(dbg.contains("asr: true") && dbg.contains("asr_token: true"), "{dbg}");
        assert!(!dbg.contains("builtin.test"), "built-in host leaked: {dbg}");
        assert!(!dbg.contains("built-asr-token") && !dbg.contains("built-refine-key"), "secret value leaked: {dbg}");
        assert!(!BuiltIn::EMPTY.offers(ServiceKind::Asr) && !BuiltIn::EMPTY.offers(ServiceKind::Llm));
        assert!(BUILT.offers(ServiceKind::Asr) && BUILT.offers(ServiceKind::Llm));
    }

    /// The default configuration of a build with the built-in service: both services run on it, its
    /// keys travel with it, and the UI learns neither the host nor the keys.
    #[test]
    fn builtin_service_runs_with_its_own_keys_and_never_shows_its_host() {
        let r = ResolvedEngines::resolve(&EngineSettings::default(), &UserSecrets::default(), &BUILT);
        assert_eq!(r.asr_provider, ProviderId::Builtin);
        let asr = r.asr_remote.clone().unwrap();
        assert_eq!((asr.url.as_str(), asr.model.as_str(), asr.key.as_deref()), ("https://asr.builtin.test", "Qwen/Qwen3-ASR-1.7B", Some("built-asr-token")));
        let refine = r.refine.clone().unwrap();
        assert_eq!((refine.url.as_str(), refine.key.as_deref()), ("https://llm.builtin.test/v1", Some("built-refine-key")));
        let st = r.status();
        assert!(st.asr_ready && st.refine_ready);
        assert_eq!((st.asr_host.as_str(), st.refine_host.as_str()), ("", ""), "the built-in host is never reported");
        assert_eq!(st.asr_model, "Qwen/Qwen3-ASR-1.7B");
        let json = serde_json::to_string(&st).unwrap();
        for secret in ["builtin.test", "built-asr-token", "built-refine-key"] {
            assert!(!json.contains(secret), "{secret} reached the UI: {json}");
            assert!(!format!("{r:?}").contains(secret), "{secret} in Debug");
        }
        let builtin = st.providers.iter().find(|p| p.id == ProviderId::Builtin).unwrap();
        let asr = builtin.asr.as_ref().unwrap();
        assert!(asr.active && asr.base_url.is_none() && asr.issue.is_none());
        assert_eq!(asr.key, SecretState { set: true, source: SecretSource::Builtin, credential_set: None });
        assert_eq!(asr.presets, ["Qwen/Qwen3-ASR-1.7B"]);
    }

    /// User request 2026-10-08: the built-in clean-up offers every model its gateway serves. The
    /// build lists them, the card picks one, a choice the build does not list falls back to the
    /// default, and a fallback model may be another built-in one.
    #[test]
    fn the_built_in_service_offers_every_model_its_build_lists() {
        let built = BuiltIn { refine_model: "qwen/qwen3.8-27b, openai/gpt-oss-120b,,openai/gpt-oss-20b ", ..BUILT };
        assert_eq!(built.models(ServiceKind::Llm), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
        assert_eq!(built.models(ServiceKind::Asr), ["Qwen/Qwen3-ASR-1.7B"]);
        assert_eq!(BuiltIn { refine_model: " , ", ..BUILT }.models(ServiceKind::Llm), [DEFAULT_REFINE_MODEL], "an empty list is the default");
        let choose = |model: &str| EngineSettings {
            providers: with_provider(ProviderId::Builtin, ProviderSettings { llm_model: Some(model.into()), ..ProviderSettings::default() }),
            ..EngineSettings::default()
        };
        let resolved = |settings: &EngineSettings| ResolvedEngines::resolve(settings, &UserSecrets::default(), &built);
        assert_eq!(resolved(&EngineSettings::default()).refine.unwrap().model, "qwen/qwen3.8-27b", "the first is the default");
        let r = resolved(&choose("openai/gpt-oss-120b"));
        let refine = r.refine.clone().unwrap();
        assert_eq!(
            (refine.model.as_str(), refine.url.as_str(), refine.key.as_deref()),
            ("openai/gpt-oss-120b", "https://llm.builtin.test/v1", Some("built-refine-key"))
        );
        let st = r.status();
        assert_eq!(st.refine_model, "openai/gpt-oss-120b");
        let card = st.providers.iter().find(|p| p.id == ProviderId::Builtin).unwrap().llm.clone().unwrap();
        assert_eq!(card.model, "openai/gpt-oss-120b");
        assert_eq!(card.presets, ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
        assert_eq!(resolved(&choose("llama-3.3-70b-versatile")).refine.unwrap().model, "qwen/qwen3.8-27b", "a model the build does not list");
        // Fallback: another built-in model is a candidate; the empty model is the card's own.
        let fallback = |models: Vec<FallbackModel>| EngineSettings {
            llm_fallback: FallbackSettings { enabled: true, on_outage: false, models },
            ..EngineSettings::default()
        };
        let plan =
            resolved(&fallback(vec![fallback_entry(ProviderId::Builtin, "openai/gpt-oss-20b"), fallback_entry(ProviderId::Builtin, "")])).refine_fallback;
        assert!(plan.in_use);
        assert!(
            matches!(&plan.rows[0].state, FallbackRowState::Ready(target) if target.remote().unwrap().model == "openai/gpt-oss-20b" && target.remote().unwrap().key.as_deref() == Some("built-refine-key"))
        );
        assert_eq!(plan.rows[0].model, "openai/gpt-oss-20b");
        assert_eq!(plan.rows[1].state, FallbackRowState::SameAsSelected);
    }

    /// Regression (2026-09-25, carried over to providers): a key never travels to a
    /// host it was not meant for — built-in keys only to the built-in endpoints, a vendor key only
    /// to that vendor, the custom endpoint's key only to it.
    #[test]
    fn regression_keys_never_leave_their_provider() {
        let custom = EngineSettings {
            asr_provider: ProviderId::Custom,
            llm_provider: ProviderId::Custom,
            providers: with_provider(
                ProviderId::Custom,
                ProviderSettings {
                    asr_url: Some("https://my-asr.test".into()),
                    asr_model: Some("whisper".into()),
                    llm_url: Some("https://my-llm.test/v1".into()),
                    llm_model: Some("m".into()),
                    ..ProviderSettings::default()
                },
            ),
            ..EngineSettings::default()
        };
        let r = ResolvedEngines::resolve(&custom, &UserSecrets::default(), &BUILT);
        assert_eq!(r.asr_remote.as_ref().map(|s| s.key.clone()), Some(None), "the built-in token must not follow a custom URL");
        assert_eq!(r.refine.as_ref().map(|s| s.key.clone()), Some(None));
        assert!(r.asr_issue.is_none() && r.refine_issue.is_none(), "the custom endpoint's key is optional");

        let mut secrets = UserSecrets::default();
        assert!(secrets.set(ProviderId::Groq, ServiceKind::Llm, Some(" gsk_mine ".into())));
        assert!(secrets.set(ProviderId::Custom, ServiceKind::Asr, Some("asr-own".into())));
        let r = ResolvedEngines::resolve(&custom, &secrets, &BUILT);
        assert_eq!(r.asr_remote.unwrap().key.as_deref(), Some("asr-own"));
        assert_eq!(r.refine.unwrap().key, None, "the custom ASR key is not the custom LLM key");
        let groq = EngineSettings { asr_provider: ProviderId::Groq, llm_provider: ProviderId::Groq, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&groq, &secrets, &BUILT);
        assert_eq!(r.asr_remote.as_ref().unwrap().key.as_deref(), Some("gsk_mine"), "a vendor key serves both of its services");
        assert_eq!(r.refine.as_ref().unwrap().key.as_deref(), Some("gsk_mine"));
        assert_eq!(r.asr_remote.unwrap().url, "https://api.groq.com/openai/v1");
        let builtin = ResolvedEngines::resolve(&EngineSettings::default(), &secrets, &BUILT);
        assert_eq!(builtin.asr_remote.unwrap().key.as_deref(), Some("built-asr-token"), "user keys never reach the built-in service");
        assert!(!secrets.set(ProviderId::Builtin, ServiceKind::Asr, Some("x".into())), "the built-in service takes no user key");
        assert!(!secrets.set(ProviderId::Ollama, ServiceKind::Llm, Some("x".into())));
        assert!(!format!("{secrets:?}").contains("gsk_mine"), "Debug redacts");
    }

    /// A build without the built-in service: recognition falls back to the on-device model and the
    /// clean-up has no provider until the user picks one; neither built-in card is listed.
    #[test]
    fn a_build_without_the_builtin_service_falls_back_to_local_and_no_cleanup() {
        let r = ResolvedEngines::resolve_with_models(&EngineSettings::default(), &UserSecrets::default(), &BuiltIn::EMPTY, &library(true));
        assert_eq!(r.asr_provider, ProviderId::Local);
        assert_eq!(r.local_model.as_ref().map(|m| m.id.as_str()), Some(DEFAULT_LOCAL_MODEL_ID));
        assert!(r.asr_issue.is_none() && r.asr_remote.is_none());
        assert_eq!((r.llm_provider, r.refine_issue), (None, Some(EngineIssue::NoProvider)));
        assert!(r.refine.is_none());
        let st = r.status();
        assert_eq!(st.asr_provider, ProviderId::Local);
        assert!(st.asr_ready && st.local_ready && !st.refine_ready);
        assert_eq!(st.asr_host, "");
        assert!(st.providers.iter().all(|p| p.id != ProviderId::Builtin), "no built-in card without the built-in service");
        let local = st.providers.iter().find(|p| p.id == ProviderId::Local).unwrap();
        assert!(local.asr.as_ref().unwrap().active && local.llm.is_none() && local.on_device);
        // Not installed: named, not ready.
        let r = ResolvedEngines::resolve_with_models(&EngineSettings::default(), &UserSecrets::default(), &BuiltIn::EMPTY, &library(false));
        assert_eq!(r.asr_issue, Some(EngineIssue::ModelNotInstalled));
        assert!(!r.status().asr_ready);
    }

    /// docs/dictation.md §3.19: a build that carries the built-in recognition and no built-in
    /// clean-up says the clean-up stopped, not that no provider was chosen; recognition is untouched,
    /// and the settings keep what they hold.
    #[test]
    fn a_build_whose_built_in_clean_up_stopped_says_so_and_keeps_recognising() {
        let retired = BuiltIn { refine_url: None, refine_api_key: None, ..BUILT };
        assert!(retired.refine_retired());
        assert!(!BUILT.refine_retired(), "a self-built app that carries its own clean-up");
        assert!(!BuiltIn::EMPTY.refine_retired(), "a source build never had one to stop");
        assert!(!BuiltIn { refine_url: BUILT.refine_url, ..BuiltIn::EMPTY }.refine_retired());

        let settings = EngineSettings::default();
        let r = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &retired);
        assert_eq!((r.llm_provider, r.refine_issue), (None, Some(EngineIssue::BuiltinRetired)));
        assert!(r.refine.is_none() && r.refine_enabled, "the switch stays as it was");
        assert_eq!((r.asr_provider, r.asr_issue), (ProviderId::Builtin, None));
        let st = r.status();
        assert!(st.asr_ready && !st.refine_ready);
        let builtin = st.providers.iter().find(|p| p.id == ProviderId::Builtin).unwrap();
        assert!(builtin.asr.is_some() && builtin.llm.is_none(), "no built-in clean-up card");
        assert_eq!(serde_json::to_value(&st).unwrap()["refine_issue"], "builtin_retired");
        assert!(EngineIssue::BuiltinRetired.message(ServiceKind::Llm).contains("「AI 与模型」的「润色与问答模型」页"));

        // A provider of the user's own is used as before, whatever the build carries.
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Groq, ServiceKind::Llm, Some("gsk_mine".into()));
        let own = EngineSettings { llm_provider: ProviderId::Groq, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&own, &secrets, &retired);
        assert_eq!((r.llm_provider, r.refine_issue), (Some(ProviderId::Groq), None));
        let without_key = ResolvedEngines::resolve(&own, &UserSecrets::default(), &retired);
        assert_eq!(without_key.refine_issue, Some(EngineIssue::KeyMissing), "its own problem, not the built-in service's");
        // A key stored for it changes nothing by itself: the selection stays the user's.
        let r = ResolvedEngines::resolve(&EngineSettings::default(), &secrets, &retired);
        assert_eq!((r.llm_provider, r.refine_issue), (None, Some(EngineIssue::BuiltinRetired)));
    }

    /// docs/dictation.md §3.19: the built-in clean-up in the fallback list reads as stopped and is
    /// passed over; the rows keep their order and the chain its conditions.
    #[test]
    fn a_stopped_built_in_clean_up_in_the_fallback_list_is_named_and_skipped() {
        let retired = BuiltIn { refine_url: None, refine_api_key: None, ..BUILT };
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Groq, ServiceKind::Llm, Some("gsk_mine".into()));
        secrets.set(ProviderId::Openai, ServiceKind::Llm, Some("sk-mine".into()));
        let models = vec![fallback_entry(ProviderId::Builtin, ""), fallback_entry(ProviderId::Openai, "gpt-5-mini"), fallback_entry(ProviderId::Local, "x")];
        let settings = EngineSettings {
            llm_provider: ProviderId::Groq,
            llm_fallback: FallbackSettings { enabled: true, on_outage: false, models },
            ..EngineSettings::default()
        };
        let r = ResolvedEngines::resolve(&settings, &secrets, &retired);
        let plan = &r.refine_fallback;
        assert!(plan.in_use);
        assert_eq!(plan.rows.iter().map(|row| row.provider).collect::<Vec<_>>(), [ProviderId::Builtin, ProviderId::Openai, ProviderId::Local]);
        assert_eq!(plan.rows[0].state, FallbackRowState::Issue(EngineIssue::BuiltinRetired));
        assert_eq!(plan.rows[2].state, FallbackRowState::Issue(EngineIssue::Unavailable), "the others keep their own reasons");
        assert_eq!(plan.targets().map(|t| t.provider).collect::<Vec<_>>(), [ProviderId::Openai]);
        // In a build that carries it, and in one that never had a built-in service, as before.
        assert!(matches!(ResolvedEngines::resolve(&settings, &secrets, &BUILT).refine_fallback.rows[0].state, FallbackRowState::Ready(_)));
        assert_eq!(
            ResolvedEngines::resolve(&settings, &secrets, &BuiltIn::EMPTY).refine_fallback.rows[0].state,
            FallbackRowState::Issue(EngineIssue::Unavailable)
        );
        // The stopped service selected: nothing of the list takes its place, no text goes to
        // a provider the user listed for another case.
        let on_builtin = EngineSettings { llm_provider: ProviderId::Builtin, ..settings };
        let r = ResolvedEngines::resolve(&on_builtin, &secrets, &retired);
        assert!(!r.refine_fallback.in_use && r.refine.is_none());
    }

    #[test]
    fn vendors_resolve_presets_overrides_and_their_issues() {
        let mut secrets = UserSecrets::default();
        let openai = EngineSettings { asr_provider: ProviderId::Openai, llm_provider: ProviderId::Deepseek, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&openai, &secrets, &BUILT);
        assert_eq!((r.asr_issue, r.refine_issue), (Some(EngineIssue::KeyMissing), Some(EngineIssue::KeyMissing)));
        assert_eq!(r.asr_model, "gpt-transcribe", "the preset model is shown even while the key is missing");
        assert_eq!(r.refine_model, "deepseek-flash");
        let st = r.status();
        assert!(!st.asr_ready && !st.refine_ready);
        assert_eq!((st.asr_host.as_str(), st.refine_host.as_str()), ("", ""), "nothing resolved, nothing to show");
        secrets.set(ProviderId::Openai, ServiceKind::Asr, Some("sk-a".into()));
        secrets.set(ProviderId::Deepseek, ServiceKind::Llm, Some("sk-d".into()));
        let r = ResolvedEngines::resolve(&openai, &secrets, &BUILT);
        let st = r.status();
        assert!(st.asr_ready && st.refine_ready);
        assert_eq!((st.asr_host.as_str(), st.refine_host.as_str()), ("api.openai.com", "api.deepseek.com"));
        let vendor = st.providers.iter().find(|p| p.id == ProviderId::Openai).unwrap();
        let asr = vendor.asr.as_ref().unwrap();
        assert_eq!(asr.presets, ["gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1"]);
        assert_eq!(asr.base_url.as_deref(), Some("https://api.openai.com/v1"));
        assert_eq!(asr.key, SecretState { set: true, source: SecretSource::User, credential_set: None });
        assert!(asr.active && vendor.llm.as_ref().is_some_and(|l| !l.active && l.key.set), "one key, both services");
        assert!(vendor.console);
        // A chosen model and a proxy base URL override the presets; blank ones fall back.
        let proxied = EngineSettings {
            providers: with_provider(
                ProviderId::Openai,
                ProviderSettings {
                    asr_model: Some(" whisper-1 ".into()),
                    asr_url: Some("https://proxy.example.test/v1".into()),
                    llm_model: Some("  ".into()),
                    llm_url: None,
                    ..ProviderSettings::default()
                },
            ),
            ..openai.clone()
        };
        let r = ResolvedEngines::resolve(&proxied, &secrets, &BUILT);
        assert_eq!(r.asr_remote.as_ref().map(|s| (s.url.as_str(), s.model.as_str())), Some(("https://proxy.example.test/v1", "whisper-1")));
        assert_eq!(r.status().asr_host, "proxy.example.test");
        // Ollama: no key needed, but no model until the user picks one.
        let ollama = EngineSettings { llm_provider: ProviderId::Ollama, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&ollama, &UserSecrets::default(), &BUILT);
        assert_eq!(r.refine_issue, Some(EngineIssue::ModelMissing));
        let picked = EngineSettings {
            providers: with_provider(ProviderId::Ollama, ProviderSettings { llm_model: Some("qwen3:8b".into()), ..Default::default() }),
            ..ollama
        };
        let r = ResolvedEngines::resolve(&picked, &UserSecrets::default(), &BUILT);
        assert_eq!(r.refine.as_ref().map(|s| (s.url.as_str(), s.key.is_none())), Some(("http://127.0.0.1:11434/v1", true)));
        assert_eq!(r.status().refine_host, "127.0.0.1");
        // The custom endpoint needs its URL; a provider without the service is unavailable.
        let custom = EngineSettings { asr_provider: ProviderId::Custom, llm_provider: ProviderId::Local, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&custom, &UserSecrets::default(), &BUILT);
        assert_eq!((r.asr_issue, r.refine_issue), (Some(EngineIssue::UrlMissing), Some(EngineIssue::Unavailable)));
    }

    fn library(installed: bool) -> Vec<ModelState> {
        use crate::models::ModelInstallState;
        let state = if installed { ModelInstallState::Installed { path: "/m".into(), installed_at: 1 } } else { ModelInstallState::NotInstalled };
        vec![
            ModelState {
                id: DEFAULT_LOCAL_MODEL_ID.into(),
                name: "均衡".into(),
                engine: "transcribe_cpp".into(),
                tier: "balanced".into(),
                capabilities: vec!["offline".into()],
                languages: vec!["zh".into()],
                size_bytes: 1,
                description: String::new(),
                recommended: true,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state: state.clone(),
            },
            ModelState {
                id: "paraformer-zh".into(),
                name: "Paraformer 中文".into(),
                engine: "paraformer".into(),
                tier: "light".into(),
                capabilities: vec!["offline".into()],
                languages: vec!["zh".into()],
                size_bytes: 1,
                description: String::new(),
                recommended: false,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state: ModelInstallState::Failed { message: "x".into(), package: None },
            },
            ModelState {
                id: "zipformer-stream-zh-en".into(),
                name: "实时预览".into(),
                engine: "zipformer_streaming".into(),
                tier: "streaming".into(),
                capabilities: vec!["streaming".into()],
                languages: vec!["zh".into(), "en".into()],
                size_bytes: 1,
                description: String::new(),
                recommended: false,
                repo: "example/model".into(),
                dir: String::new(),
                files: Vec::new(),
                package: None,
                terms: None,
                active: false,
                state,
            },
        ]
    }

    /// On-device (docs/dictation.md §10): no endpoint, no credential, the model's display name
    /// stands in for the model id, and readiness follows the library's install state.
    #[test]
    fn local_recognition_drops_the_endpoint_and_reports_readiness_from_the_library() {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Custom, ServiceKind::Asr, Some("user-token".into()));
        let local = EngineSettings { asr_provider: ProviderId::Local, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve_with_models(&local, &secrets, &BUILT, &library(true));
        assert!(r.is_local() && r.asr_remote.is_none(), "no endpoint on-device");
        assert_eq!(r.asr_model, "均衡");
        assert_eq!(r.local_model, Some(LocalModelRef { id: DEFAULT_LOCAL_MODEL_ID.into(), name: "均衡".into(), installed: true, ..LocalModelRef::default() }));
        assert_eq!(r.refine.as_ref().and_then(|s| s.key.as_deref()), Some("built-refine-key"), "the clean-up is untouched");
        let st = r.status();
        assert_eq!((st.asr_provider, st.asr_host.as_str()), (ProviderId::Local, ""));
        assert_eq!(st.local_model.as_deref(), Some("qwen3-asr-0.6b"));
        assert!(st.local_ready && st.asr_ready);
        assert!(!format!("{r:?}").contains("user-token"));
        let other = EngineSettings { local_model: Some(" paraformer-zh ".into()), ..local.clone() };
        let r = ResolvedEngines::resolve_with_models(&other, &secrets, &BUILT, &library(true));
        assert_eq!(r.asr_model, "Paraformer 中文");
        assert_eq!(r.asr_issue, Some(EngineIssue::ModelNotInstalled), "a failed download is not ready");
        let unknown = EngineSettings { local_model: Some("ghost".into()), ..local };
        let r = ResolvedEngines::resolve(&unknown, &secrets, &BUILT);
        assert_eq!(r.local_model, Some(LocalModelRef { id: "ghost".into(), name: "ghost".into(), ..LocalModelRef::default() }));
        // A remote provider never reports a local model.
        let st = ResolvedEngines::resolve_with_models(&EngineSettings::default(), &secrets, &BUILT, &library(true)).status();
        assert_eq!(st.local_model, None);
        assert!(!st.local_ready);
        let local_card = st.providers.iter().find(|p| p.id == ProviderId::Local).unwrap().asr.clone().unwrap();
        assert!(!local_card.active && local_card.issue.is_none(), "the on-device card still knows its model is installed");
    }

    #[test]
    fn local_runtime_choices_travel_into_the_resolution() {
        let settings =
            EngineSettings { local_device: LocalDevice::Gpu, local_gpu: Some(" Vulkan1 ".into()), local_threads: Some(8), ..EngineSettings::default() };
        let r = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &BUILT);
        assert_eq!((r.local_device, r.local_gpu.as_deref(), r.local_threads), (LocalDevice::Gpu, Some("Vulkan1"), Some(8)));
        for (device, wire) in [(LocalDevice::Auto, "auto"), (LocalDevice::Cpu, "cpu"), (LocalDevice::Gpu, "gpu")] {
            assert_eq!(serde_json::to_string(&device).unwrap(), format!("\"{wire}\""));
        }
    }

    /// Live preview (docs/dictation.md §11) is independent of the provider: ready when the setting
    /// is on and the library's streaming model is installed; off by setting, missing model or no
    /// library at all.
    /// docs/dictation.md §11.8 (user request 2026-09-30: Qwen3-ASR previews itself): the built-in
    /// recognition previews on its own when its build says so, even with the streaming model
    /// installed; other providers, and a built-in service that does not preview, need the model;
    /// live preview switched off has no source.
    #[test]
    fn the_built_in_recognition_previews_itself_and_the_rest_needs_the_streaming_model() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..BUILT };
        let (streaming, none) = (library(true), library(false));
        let source = |settings: &EngineSettings, built_in: &BuiltIn, models: &[ModelState]| {
            let e = ResolvedEngines::resolve_with_models(settings, &UserSecrets::default(), built_in, models);
            // `live_ready`: a streaming take would have a source (§11.10; since 2026-11-23 the
            // built-in service is one whatever 服务商的实时文字 says, also while a whole take is set).
            let streaming = EngineSettings { output_mode: OutputMode::StreamingFinal, ..settings.clone() };
            let s = ResolvedEngines::resolve_with_models(&streaming, &UserSecrets::default(), built_in, models);
            assert_eq!(e.live_ready(), s.live_source().is_some());
            assert_eq!(e.status().live_source, e.live_source());
            e.live_source()
        };
        let builtin = EngineSettings::default();
        assert_eq!(source(&builtin, &PREVIEWING, &none), Some(LiveSource::Cloud));
        assert_eq!(source(&builtin, &PREVIEWING, &streaming), Some(LiveSource::Cloud), "the service's own model before the local one");
        assert_eq!(source(&builtin, &BUILT, &none), None, "a built-in service that does not preview");
        assert_eq!(source(&builtin, &BUILT, &streaming), Some(LiveSource::Local));
        let off = EngineSettings { provider_preview: false, local_preview: false, ..EngineSettings::default() };
        assert_eq!(source(&off, &PREVIEWING, &streaming), None);
        let custom = EngineSettings {
            asr_provider: ProviderId::Custom,
            providers: with_provider(ProviderId::Custom, ProviderSettings { asr_url: Some("https://asr.example.test".into()), ..Default::default() }),
            ..EngineSettings::default()
        };
        assert_eq!(source(&custom, &PREVIEWING, &none), None, "another service's previews would be the owner's to pay for");
        assert_eq!(source(&custom, &PREVIEWING, &streaming), Some(LiveSource::Local));
        let local = EngineSettings { asr_provider: ProviderId::Local, ..EngineSettings::default() };
        assert_eq!(source(&local, &PREVIEWING, &streaming), Some(LiveSource::Local));
        // A build without the built-in recognition falls back to local, which previews locally.
        assert_eq!(source(&builtin, &BuiltIn::EMPTY, &streaming), Some(LiveSource::Local));
        assert!(BuiltIn::EMPTY.asr_live_preview.eq(&false));
        assert_eq!(serde_json::to_string(&[LiveSource::Cloud, LiveSource::Local]).unwrap(), r#"["cloud","local"]"#);
    }

    /// docs/dictation.md §11.9 (goal 2026-10-03: Model Studio's realtime models failed): a realtime
    /// model of the service in use is the live source — before an installed streaming model — and
    /// its stream is the take's text, so `whole_take` runs as `streaming_final`. Its whole-file
    /// models, other endpoints and preview switched off keep the old rules.
    #[test]
    fn a_realtime_model_streams_the_take_and_its_text_is_final() {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        let aliyun = |model: &str, output_mode: OutputMode, shown: bool| EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: with_provider(ProviderId::Aliyun, ProviderSettings { asr_model: Some(model.into()), ..Default::default() }),
            output_mode,
            provider_preview: shown,
            local_preview: shown,
            ..EngineSettings::default()
        };
        for models in [library(true), library(false)] {
            let e = ResolvedEngines::resolve_with_models(&aliyun("qwen-audio-3.1-asr-flash-streaming", OutputMode::WholeTake, true), &secrets, &BUILT, &models);
            assert!(e.asr_streams && e.asr_issue.is_none(), "{e:?}");
            assert_eq!(e.asr_remote.as_ref().map(|r| r.url.as_str()), Some("https://dashscope.aliyuncs.com/compatible-mode/v1"));
            assert_eq!(e.live_source(), Some(LiveSource::Stream), "the service's own stream before the local model");
            assert_eq!(e.effective_output_mode(), OutputMode::StreamingFinal, "no second recognition of the take");
            let st = e.status();
            assert_eq!((st.live_source, st.live_ready, st.effective_output_mode), (Some(LiveSource::Stream), true, OutputMode::StreamingFinal));
            for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
                let e = ResolvedEngines::resolve_with_models(&aliyun("qwen-audio-3.1-asr-flash-message", mode, true), &secrets, &BUILT, &models);
                assert_eq!((e.live_source(), e.effective_output_mode()), (Some(LiveSource::Stream), mode), "{mode:?}");
            }
            // Both switches off (docs/dictation.md §11.10): the model still recognises while the
            // take is spoken; the pill only shows none of it.
            let off =
                ResolvedEngines::resolve_with_models(&aliyun("qwen-audio-3.1-asr-flash-streaming", OutputMode::WholeTake, false), &secrets, &BUILT, &models);
            assert_eq!((off.live_source(), off.preview_source(), off.effective_output_mode()), (Some(LiveSource::Stream), None, OutputMode::StreamingFinal));
            // The service's whole-file model previews like any other cloud service.
            let file = ResolvedEngines::resolve_with_models(&aliyun("qwen-audio-3.1-asr-flash", OutputMode::WholeTake, true), &secrets, &BUILT, &models);
            assert!(!file.asr_streams);
            let local = models.iter().any(|m| m.is_streaming() && m.state.is_installed());
            assert_eq!(file.live_source(), local.then_some(LiveSource::Local));
            assert_eq!(file.effective_output_mode(), OutputMode::WholeTake);
        }
        // The same model through the custom endpoint at a workspace address streams too.
        let mut custom_key = UserSecrets::default();
        custom_key.set(ProviderId::Custom, ServiceKind::Asr, Some("sk-test".into()));
        let custom = EngineSettings {
            asr_provider: ProviderId::Custom,
            providers: with_provider(
                ProviderId::Custom,
                ProviderSettings {
                    asr_url: Some("https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1".into()),
                    asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()),
                    ..Default::default()
                },
            ),
            ..EngineSettings::default()
        };
        let e = ResolvedEngines::resolve(&custom, &custom_key, &BUILT);
        assert_eq!((e.live_source(), e.effective_output_mode()), (Some(LiveSource::Stream), OutputMode::StreamingFinal));
        // A key missing: no service, nothing streams.
        let missing = ResolvedEngines::resolve(&aliyun("qwen-audio-3.1-asr-flash-streaming", OutputMode::WholeTake, true), &UserSecrets::default(), &BUILT);
        assert_eq!((missing.asr_issue, missing.asr_streams, missing.live_source()), (Some(EngineIssue::KeyMissing), false, None));
        assert_eq!(serde_json::to_string(&LiveSource::Stream).unwrap(), r#""stream""#);
    }

    #[test]
    fn the_local_preview_follows_its_switch_and_the_streaming_model_only() {
        let secrets = UserSecrets::default();
        let cloud = EngineSettings::default();
        let r = ResolvedEngines::resolve_with_models(&cloud, &secrets, &BUILT, &library(true));
        assert!(r.local_preview && r.live_ready());
        assert_eq!(
            r.streaming_model,
            Some(LocalModelRef { id: "zipformer-stream-zh-en".into(), name: "实时预览".into(), installed: true, ..LocalModelRef::default() })
        );
        assert!(r.status().live_ready, "remote ASR + installed streaming model: the pill previews");
        let r = ResolvedEngines::resolve_with_models(&cloud, &secrets, &BUILT, &library(false));
        assert!(!r.live_ready() && !r.status().live_ready, "streaming model not installed");
        let off = EngineSettings { local_preview: false, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve_with_models(&off, &secrets, &BUILT, &library(true));
        assert!(!r.live_ready() && r.streaming_model.is_some(), "switched off; the model is still known");
        let r = ResolvedEngines::resolve(&cloud, &secrets, &BUILT);
        assert!(r.streaming_model.is_none() && !r.live_ready(), "no library (the phone): nothing to preview with");
        let local = EngineSettings { asr_provider: ProviderId::Local, ..EngineSettings::default() };
        let r = ResolvedEngines::resolve_with_models(&local, &secrets, &BUILT, &library(true));
        assert!(r.live_ready() && r.status().local_ready);
    }

    /// docs/dictation.md §11.10 (D41): a settings file written with the single 实时预览 switch
    /// reads it into both switches; a file that holds a new switch keeps it. Neither file is
    /// refused, and `live_preview` is not written any more.
    #[test]
    fn regression_settings_with_the_single_live_preview_switch_read_it_into_both() {
        let read = |json: &str| {
            let s: EngineSettings = serde_json::from_str(json).unwrap_or_else(|e| panic!("{json}: {e}"));
            (s.provider_preview, s.local_preview)
        };
        assert_eq!(read(r#"{"live_preview":false}"#), (false, false), "switched off before: both off");
        assert_eq!(read(r#"{"live_preview":true}"#), (true, true));
        assert_eq!(read("{}"), (true, true), "nothing written: both on, as on a new install");
        assert_eq!(read(r#"{"live_preview":false,"local_preview":true}"#), (false, true), "the new switch wins");
        assert_eq!(read(r#"{"provider_preview":false,"local_preview":true,"live_preview":true}"#), (false, true));
        assert!(serde_json::from_str::<EngineSettings>(r#"{"live_preview":"yes"}"#).is_err(), "a wrong type is refused, as before");
        let written = serde_json::to_value(EngineSettings { provider_preview: false, ..EngineSettings::default() }).unwrap();
        assert!(written.get("live_preview").is_none(), "{written}");
        assert_eq!((written["provider_preview"].as_bool(), written["local_preview"].as_bool()), (Some(false), Some(true)));
        // The whole settings file reads the same way.
        let file: crate::settings::Settings = serde_json::from_str(
            r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"engines":{"asr_provider":"local","live_preview":false}}"#,
        )
        .unwrap();
        assert_eq!((file.engines.asr_provider, file.engines.provider_preview, file.engines.local_preview), (ProviderId::Local, false, false));
    }

    /// docs/dictation.md §11.10 (D37–D39): 服务商的实时文字 and 本地模型预览 each decide their own
    /// source. With both on the provider's words win — the built-in service's preview, a realtime
    /// model's sentences — and the local model shows the rest; switched off, the built-in service
    /// previews nothing and a realtime model keeps recognising while the take is spoken, unseen.
    #[test]
    fn the_two_switches_pick_their_own_sources_and_the_providers_words_come_first() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..BUILT };
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-test".into()));
        secrets.set(ProviderId::Custom, ServiceKind::Asr, Some("sk-test".into()));
        let builtin = EngineSettings::default();
        let realtime = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: with_provider(
                ProviderId::Aliyun,
                ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), ..Default::default() },
            ),
            ..EngineSettings::default()
        };
        let whole = EngineSettings {
            asr_provider: ProviderId::Custom,
            providers: with_provider(ProviderId::Custom, ProviderSettings { asr_url: Some("https://asr.example.test".into()), ..Default::default() }),
            ..EngineSettings::default()
        };
        use LiveSource::{Cloud, Local, Stream};
        // (settings, provider switch, local switch) → (live source, shown source, shown provider,
        // output mode, live_ready). `live_ready` says whether a streaming take would have a source:
        // since 2026-11-23 the built-in service always is one (§11.10), so a whole take with both
        // switches off reads `true` there, where it read `false` before.
        let cases = [
            (&builtin, true, true, Some(Cloud), Some(Cloud), Some(ProviderId::Builtin), OutputMode::WholeTake, true),
            (&builtin, false, true, Some(Local), Some(Local), None, OutputMode::WholeTake, true),
            (&builtin, true, false, Some(Cloud), Some(Cloud), Some(ProviderId::Builtin), OutputMode::WholeTake, true),
            (&builtin, false, false, None, None, None, OutputMode::WholeTake, true),
            (&realtime, true, true, Some(Stream), Some(Stream), Some(ProviderId::Aliyun), OutputMode::StreamingFinal, true),
            (&realtime, false, true, Some(Stream), Some(Local), None, OutputMode::StreamingFinal, true),
            (&realtime, true, false, Some(Stream), Some(Stream), Some(ProviderId::Aliyun), OutputMode::StreamingFinal, true),
            (&realtime, false, false, Some(Stream), None, None, OutputMode::StreamingFinal, true),
            (&whole, true, true, Some(Local), Some(Local), None, OutputMode::WholeTake, true),
            (&whole, false, true, Some(Local), Some(Local), None, OutputMode::WholeTake, true),
            (&whole, true, false, None, None, None, OutputMode::WholeTake, false),
        ];
        for (settings, provider_preview, local_preview, live, shown, provider, mode, ready) in cases {
            let settings = EngineSettings { provider_preview, local_preview, ..settings.clone() };
            let e = ResolvedEngines::resolve_with_models(&settings, &secrets, &PREVIEWING, &library(true));
            let at = format!("{:?} provider {provider_preview} local {local_preview}", settings.asr_provider);
            assert_eq!((e.live_source(), e.preview_source(), e.effective_output_mode()), (live, shown, mode), "{at}");
            let st = e.status();
            assert_eq!((st.live_source, st.live_ready, st.preview_source, st.preview_provider), (live, ready, shown, provider), "{at}");
        }
        // The local model not downloaded: its switch shows nothing yet.
        let off = EngineSettings { provider_preview: false, ..builtin.clone() };
        let e = ResolvedEngines::resolve_with_models(&off, &secrets, &PREVIEWING, &library(false));
        assert_eq!((e.live_source(), e.preview_source()), (None, None));
        // A streaming mode runs on whatever recognises while the take is spoken, shown or not, and
        // falls back to a whole take when nothing does. Since 2026-11-23 the built-in service
        // recognises a streaming take with both switches off too (it was a whole take before).
        for (settings, provider_preview, local_preview, mode) in [
            (&realtime, false, false, OutputMode::LiveInject),
            (&builtin, false, true, OutputMode::StreamingFinal),
            (&builtin, false, false, OutputMode::StreamingFinal),
            (&whole, false, false, OutputMode::WholeTake),
        ] {
            let settings = EngineSettings { provider_preview, local_preview, output_mode: OutputMode::LiveInject, ..settings.clone() };
            let settings = EngineSettings { output_mode: if mode == OutputMode::WholeTake { OutputMode::StreamingFinal } else { mode }, ..settings };
            let e = ResolvedEngines::resolve_with_models(&settings, &secrets, &PREVIEWING, &library(true));
            assert_eq!(e.effective_output_mode(), mode, "{:?} provider {provider_preview} local {local_preview}", settings.asr_provider);
        }
    }

    /// docs/dictation.md §11.10 (2026-11-23, the user's request 「请优化这个边说边识别，能否也使用内置服务
    /// 来实现？」): in 边说边识别 and 边说边输入 the built-in service writes the take's text, sentence by
    /// sentence, whatever 服务商的实时文字 says; the switch only decides whether the pill shows its
    /// words, and the local model shows its own then when it can. Regression: with the switch off
    /// the take's text came from the local streaming model (2026-11-23 on windows-local: poor
    /// accuracy, the last words lost, while the same speech as a whole take was right).
    #[test]
    fn the_built_in_service_writes_the_streaming_text_whatever_its_words_switch_says() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..BUILT };
        use LiveSource::{Cloud, Local};
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            // (provider switch, local switch, local model installed) → (shown source, shown provider)
            for (provider_preview, local_preview, installed, shown, provider) in [
                (true, true, true, Some(Cloud), Some(ProviderId::Builtin)),
                (true, false, true, Some(Cloud), Some(ProviderId::Builtin)),
                (false, true, true, Some(Local), None),
                (false, false, true, None, None),
                (false, true, false, None, None),
            ] {
                let settings = EngineSettings { provider_preview, local_preview, output_mode: mode, ..EngineSettings::default() };
                let e = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &PREVIEWING, &library(installed));
                let at = format!("{mode:?} provider {provider_preview} local {local_preview} installed {installed}");
                assert_eq!((e.live_source(), e.preview_source(), e.effective_output_mode(), e.live_ready()), (Some(Cloud), shown, mode, true), "{at}");
                let st = e.status();
                assert_eq!(
                    (st.live_source, st.live_ready, st.preview_source, st.preview_provider, st.effective_output_mode),
                    (Some(Cloud), true, shown, provider, mode),
                    "{at}"
                );
            }
        }
        // A whole take is as before: with the switch off nothing of the built-in service runs while
        // it is spoken, and the local model previews when it can.
        for (local_preview, live) in [(false, None), (true, Some(Local))] {
            let whole = EngineSettings { provider_preview: false, local_preview, ..EngineSettings::default() };
            let e = ResolvedEngines::resolve_with_models(&whole, &UserSecrets::default(), &PREVIEWING, &library(true));
            assert_eq!((e.live_source(), e.preview_source(), e.effective_output_mode(), e.live_ready()), (live, live, OutputMode::WholeTake, true));
        }
        // A built-in service that does not decode again (a phone's) still needs the local model.
        let off = EngineSettings { provider_preview: false, local_preview: false, output_mode: OutputMode::StreamingFinal, ..EngineSettings::default() };
        let e = ResolvedEngines::resolve_with_models(&off, &UserSecrets::default(), &BUILT, &library(true));
        assert_eq!((e.live_source(), e.effective_output_mode(), e.live_ready()), (None, OutputMode::WholeTake, false));
    }

    /// The output mode (docs/dictation.md §12) rides on the live preview: a streaming mode is
    /// effective only while `live_ready`, otherwise the status says `whole_take`.
    #[test]
    fn streaming_output_modes_need_the_live_preview_and_serialize_snake_case() {
        let secrets = UserSecrets::default();
        for (mode, wire) in [(OutputMode::WholeTake, "whole_take"), (OutputMode::StreamingFinal, "streaming_final"), (OutputMode::LiveInject, "live_inject")] {
            assert_eq!(serde_json::to_string(&mode).unwrap(), format!("\"{wire}\""));
            assert_eq!(serde_json::from_str::<OutputMode>(&format!("\"{wire}\"")).unwrap(), mode);
            assert_eq!(mode.as_str(), wire);
            assert_eq!(mode.is_streaming(), mode != OutputMode::WholeTake);
            let settings = EngineSettings { output_mode: mode, vad_trim: true, ..EngineSettings::default() };
            let ready = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library(true));
            assert!(ready.live_ready() && ready.vad_trim);
            assert_eq!(ready.effective_output_mode(), mode, "ready: the setting is effective");
            assert_eq!(ready.status().effective_output_mode, mode);
            let not_installed = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library(false));
            assert_eq!(not_installed.effective_output_mode(), OutputMode::WholeTake, "{wire}: no streaming model → whole take");
            let off = ResolvedEngines::resolve_with_models(&EngineSettings { local_preview: false, ..settings.clone() }, &secrets, &BUILT, &library(true));
            assert_eq!(off.effective_output_mode(), OutputMode::WholeTake, "{wire}: the local preview off → whole take");
        }
        let parsed: EngineSettings = serde_json::from_str(r#"{"output_mode":"live_inject","vad_trim":true}"#).unwrap();
        assert_eq!((parsed.output_mode, parsed.vad_trim), (OutputMode::LiveInject, true));
        assert!(serde_json::from_str::<EngineSettings>(r#"{"output_mode":"stream"}"#).is_err(), "unknown modes are refused");
    }

    /// docs/dictation.md §21.7: 输出语言 follows the speaker by default and is then not written;
    /// a code resolves lower-cased, and `source` or a blank value is the same as none.
    #[test]
    fn the_output_language_follows_the_speaker_by_default_and_resolves() {
        let defaults = EngineSettings::default();
        assert_eq!(defaults.output_language, None);
        assert!(!serde_json::to_string(&defaults).unwrap().contains("output_language"), "the default is not written");
        let read: EngineSettings = serde_json::from_str(r#"{"output_language":"en"}"#).unwrap();
        assert_eq!(read.output_language.as_deref(), Some("en"));
        assert!(serde_json::to_string(&read).unwrap().contains(r#""output_language":"en""#));
        let resolve = |code: Option<&str>| {
            let settings = EngineSettings { output_language: code.map(str::to_owned), ..EngineSettings::default() };
            ResolvedEngines::resolve(&settings, &UserSecrets::default(), &BUILT).output_language
        };
        assert_eq!(resolve(Some(" JA ")).as_deref(), Some("ja"));
        for none in [None, Some("source"), Some("  "), Some("en us")] {
            assert_eq!(resolve(none), None, "{none:?}");
        }
    }

    /// docs/dictation.md §17: the script setting defaults to Simplified and travels into the
    /// resolved configuration.
    #[test]
    fn chinese_script_defaults_to_simplified_and_resolves() {
        assert_eq!(EngineSettings::default().chinese_script, ChineseScript::Simplified);
        for (script, wire) in [(ChineseScript::Simplified, "simplified"), (ChineseScript::Traditional, "traditional"), (ChineseScript::AsIs, "as_is")] {
            assert_eq!(serde_json::to_string(&script).unwrap(), format!("\"{wire}\""));
            assert_eq!(script.as_str(), wire);
            let settings = EngineSettings { chinese_script: script, ..EngineSettings::default() };
            assert_eq!(ResolvedEngines::resolve(&settings, &UserSecrets::default(), &BUILT).chinese_script, script);
        }
        assert!(serde_json::from_str::<EngineSettings>(r#"{"chinese_script":"hk"}"#).is_err(), "unknown scripts are refused");
    }

    #[test]
    fn host_of_handles_odd_input() {
        assert_eq!(host_of("https://voltip.example.test/v1/audio"), "voltip.example.test");
        assert_eq!(host_of("http://127.0.0.1:8000"), "127.0.0.1");
        assert_eq!(host_of("not a url"), "not a url");
        assert_eq!(host_of("weird://host.test/path?x"), "host.test");
        assert_eq!(host_of("host.only/path"), "host.only");
        assert_eq!(host_of(""), "");
    }

    fn fallback_entry(provider: ProviderId, model: &str) -> FallbackModel {
        FallbackModel { provider, model: model.into() }
    }

    fn row_states(plan: &FallbackPlan) -> Vec<(ProviderId, &str, &'static str)> {
        plan.rows
            .iter()
            .map(|r| {
                let state = match &r.state {
                    FallbackRowState::Ready(_) => "ready",
                    FallbackRowState::Issue(EngineIssue::KeyMissing) => "key_missing",
                    FallbackRowState::Issue(EngineIssue::Unavailable) => "unavailable",
                    FallbackRowState::Issue(_) => "issue",
                    FallbackRowState::SameAsSelected => "same",
                    FallbackRowState::Duplicate => "duplicate",
                    FallbackRowState::NotForLocal => "not_for_local",
                };
                (r.provider, r.model.as_str(), state)
            })
            .collect()
    }

    const WORKSPACE: &str = "https://ws-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";

    /// A Model Studio selection with seven fallback entries of every kind.
    fn studio_with_fallbacks() -> (EngineSettings, UserSecrets) {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-aliyun".into()));
        secrets.set(ProviderId::Groq, ServiceKind::Asr, Some("gsk-groq".into()));
        let settings = EngineSettings {
            asr_provider: ProviderId::Aliyun,
            providers: with_provider(
                ProviderId::Aliyun,
                ProviderSettings { asr_model: Some("qwen-audio-3.1-asr-flash-streaming".into()), asr_url: Some(WORKSPACE.into()), ..Default::default() },
            ),
            asr_fallback: FallbackSettings {
                enabled: true,
                on_outage: false,
                models: vec![
                    fallback_entry(ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-message"),
                    fallback_entry(ProviderId::Aliyun, " qwen-audio-3.1-asr-flash-streaming "),
                    fallback_entry(ProviderId::Openai, "whisper-1"),
                    fallback_entry(ProviderId::Groq, "whisper-large-v3"),
                    fallback_entry(ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-message"),
                    fallback_entry(ProviderId::Builtin, ""),
                    fallback_entry(ProviderId::Local, "qwen3-asr-0.6b"),
                ],
            },
            ..EngineSettings::default()
        };
        (settings, secrets)
    }

    /// docs/dictation.md §3.5: every fallback entry becomes a row, in order. A ready one carries
    /// its own provider's endpoint and key (as `regression_keys_never_leave_their_provider`); the
    /// selected model, a repeat, a provider without a key and the on-device one stay out of the chain.
    #[test]
    fn fallback_models_resolve_row_by_row_with_their_own_providers_keys() {
        let (settings, secrets) = studio_with_fallbacks();
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        let plan = &resolved.asr_fallback;
        assert!(plan.enabled && plan.in_use);
        let selected = plan.selected.clone().unwrap();
        assert_eq!((selected.provider, selected.model.as_str(), selected.url.as_str()), (ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-streaming", WORKSPACE));
        assert_eq!(
            row_states(plan),
            vec![
                (ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-message", "ready"),
                (ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-streaming", "same"),
                (ProviderId::Openai, "whisper-1", "key_missing"),
                (ProviderId::Groq, "whisper-large-v3", "ready"),
                (ProviderId::Aliyun, "qwen-audio-3.1-asr-flash-message", "duplicate"),
                (ProviderId::Builtin, "Qwen/Qwen3-ASR-1.7B", "ready"),
                (ProviderId::Local, "qwen3-asr-0.6b", "unavailable"),
            ]
        );
        let targets: Vec<&FallbackTarget> = plan.targets().collect();
        let seen: Vec<(&str, &str, Option<&str>)> =
            targets.iter().map(|t| (t.remote().unwrap().model.as_str(), t.remote().unwrap().url.as_str(), t.remote().unwrap().key.as_deref())).collect();
        assert_eq!(
            seen,
            vec![
                ("qwen-audio-3.1-asr-flash-message", WORKSPACE, Some("sk-aliyun")),
                ("whisper-large-v3", "https://api.groq.com/openai/v1", Some("gsk-groq")),
                ("Qwen/Qwen3-ASR-1.7B", "https://asr.builtin.test", Some("built-asr-token")),
            ]
        );
        assert!(targets.iter().all(|t| t.key
            == QuotaKey { kind: ServiceKind::Asr, provider: t.provider, model: t.remote().unwrap().model.clone(), url: t.remote().unwrap().url.clone() }));
        // No fallback models for the clean-up: an empty plan, not in use.
        assert!(!resolved.refine_fallback.enabled && !resolved.refine_fallback.in_use && resolved.refine_fallback.rows.is_empty());
        // `Debug` names no key and no host.
        let debug = format!("{plan:?}");
        assert!(!debug.contains("sk-aliyun") && !debug.contains("gsk-groq") && !debug.contains("ws-example") && !debug.contains("builtin.test"), "{debug}");
    }

    /// The chain runs only with the switch on and a selected service that is ready and remote; the
    /// pages still see every row, and the retry times of models that ran out while it runs.
    #[test]
    fn fallback_models_run_only_with_the_switch_on_and_a_remote_service_selected() {
        let (settings, secrets) = studio_with_fallbacks();
        let off = EngineSettings { asr_fallback: FallbackSettings { enabled: false, ..settings.asr_fallback.clone() }, ..settings.clone() };
        let resolved = ResolvedEngines::resolve(&off, &secrets, &BUILT);
        assert!(!resolved.asr_fallback.in_use && resolved.asr_fallback.selected.is_none());
        assert_eq!(resolved.asr_fallback.targets().count(), 0);
        assert_eq!(resolved.asr_fallback.rows.len(), 7, "the rows are there to show");
        let local = EngineSettings { asr_provider: ProviderId::Local, ..settings.clone() };
        let resolved = ResolvedEngines::resolve(&local, &secrets, &BUILT);
        assert!(resolved.asr_fallback.enabled && !resolved.asr_fallback.in_use, "on-device recognition never runs out of quota");
        let not_ready = ResolvedEngines::resolve(&settings, &UserSecrets::default(), &BUILT);
        assert!(!not_ready.asr_fallback.in_use, "a selected service without its key does not fall back: only a used-up quota does");
        let no_llm = EngineSettings {
            llm_fallback: FallbackSettings { enabled: true, on_outage: false, models: vec![fallback_entry(ProviderId::Groq, "llama-3.3-70b-versatile")] },
            ..EngineSettings::default()
        };
        let resolved = ResolvedEngines::resolve(&no_llm, &secrets, &BuiltIn::EMPTY);
        assert!(resolved.llm_provider.is_none() && !resolved.refine_fallback.in_use);

        // The status, row by row, and from the ledger the models that ran out.
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        let ledger = QuotaLedger::with_clock(|| 1_000);
        ledger.mark(resolved.asr_fallback.selected.as_ref().unwrap(), SwitchReason::Quota);
        let groq = resolved.asr_fallback.targets().nth(1).unwrap().key.clone();
        ledger.mark(&groq, SwitchReason::Quota);
        let status = resolved.status_with(&ledger).asr_fallback;
        let day = u64::try_from(crate::dictation::QUOTA_RETRY_AFTER.as_millis()).unwrap();
        assert!(status.enabled && status.in_use);
        assert_eq!(status.selected_retry_at_ms, Some(1_000 + day));
        let rows: Vec<_> = status.models.iter().map(|m| (m.provider, m.issue, m.skip, m.retry_at_ms)).collect();
        assert_eq!(
            rows,
            vec![
                (ProviderId::Aliyun, None, None, None),
                (ProviderId::Aliyun, None, Some(FallbackSkip::SameAsSelected), None),
                (ProviderId::Openai, Some(EngineIssue::KeyMissing), None, None),
                (ProviderId::Groq, None, None, Some(1_000 + day)),
                (ProviderId::Aliyun, None, Some(FallbackSkip::Duplicate), None),
                (ProviderId::Builtin, None, None, None),
                (ProviderId::Local, Some(EngineIssue::Unavailable), None, None),
            ]
        );
        assert_eq!(resolved.status().asr_fallback.selected_retry_at_ms, None, "without a ledger nothing ran out");
        let off = ResolvedEngines::resolve(
            &EngineSettings { asr_fallback: FallbackSettings { enabled: false, ..settings.asr_fallback.clone() }, ..settings.clone() },
            &secrets,
            &BUILT,
        );
        assert!(off.status_with(&ledger).asr_fallback.models.iter().all(|m| m.retry_at_ms.is_none()), "no retry times while the chain does not run");
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["models"][1], serde_json::json!({ "provider": "aliyun", "model": "qwen-audio-3.1-asr-flash-streaming", "skip": "same_as_selected" }));
        assert_eq!(json["models"][2]["issue"], "key_missing");
        assert_eq!(serde_json::to_value(FallbackStatus::default()).unwrap(), serde_json::json!({ "enabled": false, "in_use": false }));
    }

    /// [`library_installed`] with the streaming model installed and an installed model like MedASR
    /// (docs/dictation.md §10.10): whole takes only, under terms already agreed to.
    fn library_with_medasr() -> Vec<ModelState> {
        let mut models = library_installed();
        let mut medasr = models[0].clone();
        medasr.id = "medasr".into();
        medasr.name = "医学口述".into();
        medasr.tier = "medical".into();
        medasr.capabilities = vec![crate::models::CAPABILITY_OFFLINE.into(), crate::models::CAPABILITY_WHOLE_TAKE_ONLY.into()];
        medasr.languages = vec!["en".into()];
        medasr.recommended = false;
        medasr.terms = Some(crate::model_terms::ModelTermsView { kind: crate::model_terms::ModelTerms::HaiDef, accepted: true });
        models.push(medasr);
        models
    }

    /// docs/dictation.md §10.10, §12: a model that takes whole recordings only runs every take
    /// whole, whatever output mode the settings ask for and whatever previews; the settings keep
    /// their value. The local model's reference carries what the library says of it.
    #[test]
    fn a_whole_take_only_model_runs_every_take_whole() {
        let models = library_with_medasr();
        for mode in [OutputMode::WholeTake, OutputMode::StreamingFinal, OutputMode::LiveInject] {
            let settings =
                EngineSettings { asr_provider: ProviderId::Local, local_model: Some("medasr".into()), output_mode: mode, ..EngineSettings::default() };
            let r = ResolvedEngines::resolve_with_models(&settings, &UserSecrets::default(), &BUILT, &models);
            let local = r.local_model.clone().unwrap();
            assert!(local.installed && local.whole_take_only, "{local:?}");
            assert_eq!(local.terms, Some(crate::model_terms::ModelTerms::HaiDef));
            assert!(r.local_preview_ready(), "the streaming model still previews: {mode:?}");
            assert_eq!(r.effective_output_mode(), OutputMode::WholeTake, "{mode:?}");
            assert_eq!(r.status().effective_output_mode, OutputMode::WholeTake, "{mode:?}");
            assert_eq!(r.output_mode, mode, "the setting itself is kept");
            // Another local model streams as the settings say.
            let other = EngineSettings { local_model: Some(DEFAULT_LOCAL_MODEL_ID.into()), ..settings };
            let r = ResolvedEngines::resolve_with_models(&other, &UserSecrets::default(), &BUILT, &models);
            assert!(!r.local_model.as_ref().unwrap().whole_take_only && r.local_model.as_ref().unwrap().terms.is_none());
            assert_eq!(r.effective_output_mode(), mode);
        }
    }

    /// docs/dictation.md §10.10: a model under terms is never a fallback model, so a take that runs
    /// out of quota on a service never lands on it (nor does the speech service's): its row cannot
    /// run, the other models of this device still can.
    #[test]
    fn a_model_under_terms_is_never_a_fallback_model() {
        let (mut settings, secrets) = studio_with_fallbacks();
        settings.asr_fallback.models = vec![fallback_entry(ProviderId::Local, "medasr"), fallback_entry(ProviderId::Local, "qwen3-asr-0.6b")];
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library_with_medasr());
        let plan = &resolved.asr_fallback;
        assert_eq!(row_states(plan), vec![(ProviderId::Local, "medasr", "unavailable"), (ProviderId::Local, "qwen3-asr-0.6b", "ready")]);
        assert!(plan.targets().all(|t| t.key.model != "medasr"), "{plan:?}");
        // The same with recognition on this device and 服务出错时也改用候补 on.
        settings.asr_provider = ProviderId::Local;
        settings.local_model = Some(DEFAULT_LOCAL_MODEL_ID.into());
        settings.asr_fallback.on_outage = true;
        settings.asr_fallback.models = vec![fallback_entry(ProviderId::Local, "medasr")];
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library_with_medasr());
        assert_eq!(row_states(&resolved.asr_fallback), vec![(ProviderId::Local, "medasr", "unavailable")]);
        assert!(!resolved.asr_fallback.in_use, "nothing to stand in");
    }

    /// [`library`] with both whole-take models installed.
    fn library_installed() -> Vec<ModelState> {
        use crate::models::ModelInstallState;
        library(true).into_iter().map(|m| ModelState { state: ModelInstallState::Installed { path: "/m".into(), installed_at: 1 }, ..m }).collect()
    }

    /// docs/dictation.md §3.14: a model of this device joins the recognition chain once it is
    /// installed: it runs as if it were selected, by its display name, without an endpoint; a model
    /// not downloaded yet says so, a streaming model or an id the library does not know cannot run,
    /// and the clean-up has no models on this device.
    #[test]
    fn a_model_of_this_device_joins_the_recognition_chain() {
        let (mut settings, secrets) = studio_with_fallbacks();
        settings.asr_fallback.models = vec![
            fallback_entry(ProviderId::Local, "qwen3-asr-0.6b"),
            fallback_entry(ProviderId::Local, "paraformer-zh"),
            fallback_entry(ProviderId::Local, "zipformer-stream-zh-en"),
            fallback_entry(ProviderId::Local, "ghost"),
        ];
        settings.llm_fallback = FallbackSettings { enabled: true, on_outage: false, models: vec![fallback_entry(ProviderId::Local, "qwen3-asr-0.6b")] };
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library(true));
        let plan = &resolved.asr_fallback;
        assert_eq!(
            row_states(plan),
            vec![
                (ProviderId::Local, "qwen3-asr-0.6b", "ready"),
                (ProviderId::Local, "paraformer-zh", "issue"),
                (ProviderId::Local, "zipformer-stream-zh-en", "unavailable"),
                (ProviderId::Local, "ghost", "unavailable"),
            ]
        );
        assert_eq!(plan.rows[1].state, FallbackRowState::Issue(EngineIssue::ModelNotInstalled), "not downloaded yet");
        let target = plan.targets().next().unwrap().clone();
        assert_eq!(
            target.service,
            FallbackService::Local(LocalModelRef { id: "qwen3-asr-0.6b".into(), name: "均衡".into(), installed: true, ..LocalModelRef::default() })
        );
        assert_eq!(target.key, QuotaKey { kind: ServiceKind::Asr, provider: ProviderId::Local, model: "qwen3-asr-0.6b".into(), url: String::new() });
        assert!(target.is_local() && !target.streams() && target.remote().is_none());
        let view = resolved.with_candidate(ServiceKind::Asr, &target);
        assert!(view.is_local() && view.asr_remote.is_none() && view.asr_issue.is_none());
        assert_eq!((view.asr_model.as_str(), view.local_model.as_ref().map(|m| m.id.as_str())), ("均衡", Some("qwen3-asr-0.6b")));
        assert!(!view.asr_streams && !view.cloud_preview && view.live_source() != Some(LiveSource::Stream));
        assert_eq!(row_states(&resolved.refine_fallback), vec![(ProviderId::Local, "qwen3-asr-0.6b", "unavailable")]);
    }

    /// docs/dictation.md §3.14: with recognition on this device, a failure never sends the audio
    /// away — every service in the list is left out, and only models of this device remain. The
    /// chain runs with 服务出错时也改用候补 on and such a model ready: a model of this device has no
    /// quota to run out of. A service selected keeps its local fallback models.
    #[test]
    fn a_local_primary_moves_on_to_models_of_this_device_only() {
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Aliyun, ServiceKind::Asr, Some("sk-aliyun".into()));
        secrets.set(ProviderId::Groq, ServiceKind::Asr, Some("gsk-groq".into()));
        let settings = EngineSettings {
            asr_provider: ProviderId::Local,
            asr_fallback: FallbackSettings {
                enabled: true,
                on_outage: true,
                models: vec![
                    fallback_entry(ProviderId::Aliyun, "qwen3-asr-flash"),
                    fallback_entry(ProviderId::Groq, "whisper-large-v3"),
                    fallback_entry(ProviderId::Openai, "whisper-1"),
                    fallback_entry(ProviderId::Local, "paraformer-zh"),
                ],
            },
            ..EngineSettings::default()
        };
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library_installed());
        let plan = &resolved.asr_fallback;
        assert_eq!(
            row_states(plan),
            vec![
                (ProviderId::Aliyun, "qwen3-asr-flash", "not_for_local"),
                (ProviderId::Groq, "whisper-large-v3", "not_for_local"),
                (ProviderId::Openai, "whisper-1", "not_for_local"),
                (ProviderId::Local, "paraformer-zh", "ready"),
            ]
        );
        assert!(plan.in_use && plan.on_outage);
        assert_eq!(plan.selected, Some(QuotaKey { kind: ServiceKind::Asr, provider: ProviderId::Local, model: "qwen3-asr-0.6b".into(), url: String::new() }));
        assert!(plan.targets().all(FallbackTarget::is_local), "{:?}", plan.targets().collect::<Vec<_>>());
        assert_eq!(plan.targets().count(), 1);
        let status = resolved.status().asr_fallback;
        assert_eq!(
            status.models.iter().map(|m| m.skip).collect::<Vec<_>>(),
            [Some(FallbackSkip::NotForLocal); 3].into_iter().chain([None]).collect::<Vec<_>>()
        );
        assert_eq!(serde_json::to_value(&status.models[0]).unwrap()["skip"], "not_for_local");

        let quota_only = EngineSettings { asr_fallback: FallbackSettings { on_outage: false, ..settings.asr_fallback.clone() }, ..settings.clone() };
        let resolved = ResolvedEngines::resolve_with_models(&quota_only, &secrets, &BUILT, &library_installed());
        assert!(!resolved.asr_fallback.in_use, "a model of this device never runs out of quota");
        assert_eq!(resolved.asr_fallback.targets().count(), 0);
        let cloud_only = EngineSettings {
            asr_fallback: FallbackSettings { models: settings.asr_fallback.models[..3].to_vec(), ..settings.asr_fallback.clone() },
            ..settings.clone()
        };
        let resolved = ResolvedEngines::resolve_with_models(&cloud_only, &secrets, &BUILT, &library_installed());
        assert!(!resolved.asr_fallback.in_use && resolved.asr_fallback.targets().count() == 0, "nothing on this device to move on to");
        // The selected model of this device not installed yet: nothing runs, and the services stay
        // out of the list all the same.
        let missing: Vec<ModelState> = library_installed()
            .into_iter()
            .map(|m| if m.id == "qwen3-asr-0.6b" { ModelState { state: crate::models::ModelInstallState::NotInstalled, ..m } } else { m })
            .collect();
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &missing);
        assert_eq!(row_states(&resolved.asr_fallback).iter().filter(|(_, _, state)| *state == "not_for_local").count(), 3);
        assert!(!resolved.asr_fallback.in_use && resolved.asr_fallback.targets().count() == 0);
        // No library (a phone): the rows say what they always said; nothing runs.
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        assert_eq!(
            row_states(&resolved.asr_fallback).into_iter().map(|(_, _, state)| state).collect::<Vec<_>>(),
            ["ready", "ready", "key_missing", "unavailable"]
        );
        assert!(!resolved.asr_fallback.in_use && resolved.asr_fallback.targets().count() == 0);

        let studio = EngineSettings { asr_provider: ProviderId::Aliyun, ..settings.clone() };
        let resolved = ResolvedEngines::resolve_with_models(&studio, &secrets, &BUILT, &library_installed());
        assert_eq!(
            row_states(&resolved.asr_fallback),
            vec![
                (ProviderId::Aliyun, "qwen3-asr-flash", "ready"),
                (ProviderId::Groq, "whisper-large-v3", "ready"),
                (ProviderId::Openai, "whisper-1", "key_missing"),
                (ProviderId::Local, "paraformer-zh", "ready"),
            ]
        );
        assert!(resolved.asr_fallback.in_use);
    }

    /// docs/dictation.md §3.14: the pages see why a model is skipped and until when — a used-up
    /// quota or a failure — and the switch is written only when on.
    #[test]
    fn the_status_says_why_a_model_is_skipped() {
        let (settings, secrets) = studio_with_fallbacks();
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        let ledger = QuotaLedger::with_clock(|| 1_000);
        ledger.mark(resolved.asr_fallback.selected.as_ref().unwrap(), SwitchReason::Outage);
        let groq = resolved.asr_fallback.targets().nth(1).unwrap().key.clone();
        ledger.mark(&groq, SwitchReason::Quota);
        let status = resolved.status_with(&ledger).asr_fallback;
        assert_eq!((status.selected_retry_at_ms, status.selected_retry_reason), (Some(61_000), Some(SwitchReason::Outage)));
        assert_eq!(status.models[3].retry_reason, Some(SwitchReason::Quota));
        assert_eq!(status.models[0].retry_reason, None);
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!((json["selected_retry_reason"].as_str(), json["models"][3]["retry_reason"].as_str()), (Some("outage"), Some("quota")));
        assert!(json["models"][0].get("retry_reason").is_none());
        let on = FallbackSettings { enabled: true, on_outage: true, models: Vec::new() };
        assert_eq!(serde_json::to_value(&on).unwrap(), serde_json::json!({ "enabled": true, "on_outage": true }));
        assert_eq!(serde_json::to_value(FallbackSettings { on_outage: false, ..on }).unwrap(), serde_json::json!({ "enabled": true }));
        let read: FallbackSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(!read.on_outage, "files written before it read as off");
        assert!(!FallbackSettings { on_outage: true, ..FallbackSettings::default() }.is_default());
    }

    /// regression (docs/dictation.md §30.6, completion review 2026-11-01): while a fallback model
    /// stands in for the selected one, the glossary goes where the stand-in's requests go, as the
    /// chain sends them: nowhere for Model Studio's Qwen3-ASR or a model on this device, the
    /// `prompt` of an OpenAI-compatible one.
    #[test]
    fn regression_the_glossary_route_follows_the_model_standing_in() {
        let mut secrets = UserSecrets::default();
        for provider in [ProviderId::Openai, ProviderId::Aliyun, ProviderId::Groq] {
            secrets.set(provider, ServiceKind::Asr, Some("sk-test".into()));
        }
        let shown = |selected: (ProviderId, &str), fallback: FallbackModel, selected_out: bool| {
            let mut providers = with_provider(ProviderId::Aliyun, ProviderSettings { asr_url: Some(WORKSPACE.into()), ..Default::default() });
            providers.entry(selected.0).or_default().asr_model = Some(selected.1.into());
            let settings = EngineSettings {
                asr_provider: selected.0,
                providers,
                asr_fallback: FallbackSettings { enabled: true, on_outage: false, models: vec![fallback] },
                ..EngineSettings::default()
            };
            let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
            let ledger = QuotaLedger::with_clock(|| 1_000);
            if selected_out {
                ledger.mark(resolved.asr_fallback.selected.as_ref().unwrap(), SwitchReason::Quota);
            }
            resolved.status_with(&ledger).glossary
        };
        let whisper = (ProviderId::Openai, "whisper-1");
        let qwen3 = (ProviderId::Aliyun, "qwen3-asr-flash");
        assert_eq!(shown(whisper, fallback_entry(qwen3.0, qwen3.1), false), Some(GlossaryRoute::Prompt), "the selected model");
        assert_eq!(shown(whisper, fallback_entry(qwen3.0, qwen3.1), true), Some(GlossaryRoute::NotSupported), "Qwen3-ASR stands in");
        assert_eq!(shown(qwen3, fallback_entry(ProviderId::Groq, "whisper-large-v3"), true), Some(GlossaryRoute::Prompt), "Groq stands in");
    }

    /// docs/dictation.md §3.5, §11.9: the live preview and the output mode the pages show follow
    /// the ledger as the engine's chain does. Once the realtime selected model ran out, the next
    /// model with quota left decides: a realtime one streams too; one taking whole recordings only
    /// leaves the takes whole and the preview unavailable, with the realtime model still the live
    /// source. With every model out the selected one is asked again; with the switch off the
    /// ledger does not count.
    #[test]
    fn the_status_follows_the_model_that_stands_in_for_a_realtime_one() {
        let (settings, secrets) = studio_with_fallbacks();
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        let shown = |resolved: &ResolvedEngines, ledger: &QuotaLedger| {
            let status = resolved.status_with(ledger);
            (status.live_source, status.live_ready, status.effective_output_mode)
        };
        let streaming = (Some(LiveSource::Stream), true, OutputMode::StreamingFinal);
        let whole = (Some(LiveSource::Stream), false, OutputMode::WholeTake);
        let ledger = QuotaLedger::with_clock(|| 1_000);
        assert_eq!(shown(&resolved, &ledger), streaming);
        // The selected model, then -message, Groq's whisper-large-v3 and the built-in service.
        let keys: Vec<QuotaKey> =
            std::iter::once(resolved.asr_fallback.selected.clone().unwrap()).chain(resolved.asr_fallback.targets().map(|t| t.key.clone())).collect();
        assert_eq!(keys.len(), 4);
        ledger.mark(&keys[0], SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), streaming, "-message is a realtime model too");
        ledger.mark(&keys[1], SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), whole, "Groq takes whole recordings");
        ledger.mark(&keys[2], SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), whole, "and so does the built-in service");
        ledger.mark(&keys[3], SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), streaming, "every model out: the selected one is asked again");
        ledger.unmark(&keys[2]);
        let inject = ResolvedEngines::resolve(&EngineSettings { output_mode: OutputMode::LiveInject, ..settings.clone() }, &secrets, &BUILT);
        assert_eq!(shown(&inject, &ledger), (Some(LiveSource::Stream), false, OutputMode::WholeTake), "a streaming mode runs whole");
        assert_eq!(inject.status().effective_output_mode, OutputMode::LiveInject);
        let off = EngineSettings { asr_fallback: FallbackSettings { enabled: false, ..settings.asr_fallback.clone() }, ..settings.clone() };
        assert_eq!(shown(&ResolvedEngines::resolve(&off, &secrets, &BUILT), &ledger), streaming, "no chain, no stand-in");
    }

    /// docs/dictation.md §3.5, §11.10: the words the pill shows name the model that gives them. A
    /// realtime fallback model standing in shows its own provider; one taking whole recordings has
    /// no words to show, and the local model shows its own when its switch is on and it is
    /// installed — only shows them: a streaming mode runs whole then (2026-11-23).
    #[test]
    fn the_shown_source_follows_the_model_that_stands_in() {
        let (settings, mut secrets) = studio_with_fallbacks();
        let shown = |resolved: &ResolvedEngines, ledger: &QuotaLedger| {
            let st = resolved.status_with(ledger);
            (st.live_source, st.live_ready, st.preview_source, st.preview_provider)
        };
        let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library(true));
        let keys: Vec<QuotaKey> =
            std::iter::once(resolved.asr_fallback.selected.clone().unwrap()).chain(resolved.asr_fallback.targets().map(|t| t.key.clone())).collect();
        let ledger = QuotaLedger::with_clock(|| 1_000);
        let aliyun = (Some(LiveSource::Stream), true, Some(LiveSource::Stream), Some(ProviderId::Aliyun));
        assert_eq!(shown(&resolved, &ledger), aliyun);
        ledger.mark(&keys[0], SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), aliyun, "-message is Model Studio's realtime model too");
        ledger.mark(&keys[1], SwitchReason::Quota);
        // Since 2026-11-23 the streaming modes run whole then (`live_ready` false, it was true:
        // the local model wrote their text).
        let local = (Some(LiveSource::Local), false, Some(LiveSource::Local), None);
        assert_eq!(shown(&resolved, &ledger), local, "Groq takes whole recordings: the local model shows the words");
        assert_eq!(resolved.status_with(&ledger).effective_output_mode, OutputMode::WholeTake);
        let no_local = ResolvedEngines::resolve_with_models(&EngineSettings { local_preview: false, ..settings.clone() }, &secrets, &BUILT, &library(true));
        assert_eq!(shown(&no_local, &ledger), (Some(LiveSource::Stream), false, None, None), "nothing shows the words then");
        let hidden = ResolvedEngines::resolve_with_models(&EngineSettings { provider_preview: false, ..settings.clone() }, &secrets, &BUILT, &library(true));
        assert_eq!(shown(&hidden, &QuotaLedger::with_clock(|| 1_000)), (Some(LiveSource::Stream), true, Some(LiveSource::Local), None));
        // Another vendor's realtime model standing in names that vendor.
        secrets.set(ProviderId::Stepfun, ServiceKind::Asr, Some("sk-step".into()));
        let stepfun = EngineSettings {
            asr_fallback: FallbackSettings { enabled: true, on_outage: false, models: vec![fallback_entry(ProviderId::Stepfun, "step-asr-1-stream")] },
            ..settings.clone()
        };
        let resolved = ResolvedEngines::resolve(&stepfun, &secrets, &BUILT);
        let ledger = QuotaLedger::with_clock(|| 1_000);
        ledger.mark(resolved.asr_fallback.selected.as_ref().unwrap(), SwitchReason::Quota);
        assert_eq!(shown(&resolved, &ledger), (Some(LiveSource::Stream), true, Some(LiveSource::Stream), Some(ProviderId::Stepfun)));
    }

    /// A fallback model that takes whole recordings standing in for the realtime model (its day is
    /// used up): 边说边识别 and 边说边输入 run as a whole take through the fallback chain, and the local
    /// model only shows its words, as in any whole take. Regression, 2026-11-23 (the user's decision
    /// after the review of 边说边输入 on realtime models): the local streaming model wrote their text
    /// then — the model whose words were poor and lost their ends on windows-local that day.
    #[test]
    fn regression_a_whole_take_fallback_standing_in_makes_the_streaming_modes_whole() {
        let (settings, secrets) = studio_with_fallbacks();
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            let settings = EngineSettings { output_mode: mode, ..settings.clone() };
            let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &BUILT, &library(true));
            let keys: Vec<QuotaKey> =
                std::iter::once(resolved.asr_fallback.selected.clone().unwrap()).chain(resolved.asr_fallback.targets().map(|t| t.key.clone())).collect();
            let ledger = QuotaLedger::with_clock(|| 1_000);
            let st = resolved.status_with(&ledger);
            assert_eq!((st.live_source, st.live_ready, st.effective_output_mode), (Some(LiveSource::Stream), true, mode), "{mode:?}: the realtime model");
            // The selected model and -message are out: Groq, which takes whole recordings, stands in.
            ledger.mark(&keys[0], SwitchReason::Quota);
            ledger.mark(&keys[1], SwitchReason::Quota);
            let st = resolved.status_with(&ledger);
            assert_eq!(st.effective_output_mode, OutputMode::WholeTake, "{mode:?}: a whole take through the chain");
            assert!(!st.live_ready, "{mode:?}: the streaming modes are paused");
            assert_eq!((st.live_source, st.preview_source), (Some(LiveSource::Local), Some(LiveSource::Local)), "{mode:?}: the whole take's preview");
        }
    }

    /// docs/dictation.md §3.5, §11.10: a fallback model standing in for the built-in service (its
    /// day used up) makes the streaming modes whole, as one standing in for a realtime model does;
    /// a whole take's preview falls to the local model. Regression, 2026-11-24 (the user's decision
    /// 「候补模型顶替时可以修改为整段识别」): the built-in service's sentence-by-sentence recognition
    /// went on through the chain, a request a sentence to the fallback service.
    #[test]
    fn regression_a_fallback_standing_in_for_the_built_in_service_makes_the_streaming_modes_whole() {
        const PREVIEWING: BuiltIn = BuiltIn { asr_live_preview: true, ..BUILT };
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Groq, ServiceKind::Asr, Some("gsk-groq".into()));
        for mode in [OutputMode::StreamingFinal, OutputMode::LiveInject] {
            let settings = EngineSettings {
                output_mode: mode,
                asr_fallback: FallbackSettings { enabled: true, on_outage: false, models: vec![fallback_entry(ProviderId::Groq, "whisper-large-v3")] },
                ..EngineSettings::default()
            };
            let resolved = ResolvedEngines::resolve_with_models(&settings, &secrets, &PREVIEWING, &library(true));
            let ledger = QuotaLedger::with_clock(|| 1_000);
            let st = resolved.status_with(&ledger);
            assert_eq!((st.live_source, st.live_ready, st.effective_output_mode), (Some(LiveSource::Cloud), true, mode), "{mode:?}: the built-in service");
            ledger.mark(resolved.asr_fallback.selected.as_ref().unwrap(), SwitchReason::Quota);
            let st = resolved.status_with(&ledger);
            assert_eq!(st.effective_output_mode, OutputMode::WholeTake, "{mode:?}: a whole take through the chain");
            assert!(!st.live_ready, "{mode:?}: the streaming modes are paused");
            assert_eq!((st.live_source, st.preview_source, st.preview_provider), (Some(LiveSource::Local), Some(LiveSource::Local), None), "{mode:?}");
            // Without the local model nothing previews, and the live source stays the built-in
            // service, as it stays the realtime model there: the settings page names the fallback
            // model as the reason, not a preview switch or a model to download.
            let bare = ResolvedEngines::resolve_with_models(&settings, &secrets, &PREVIEWING, &library(false));
            let st = bare.status_with(&ledger);
            assert_eq!(
                (st.effective_output_mode, st.live_ready, st.live_source, st.preview_source),
                (OutputMode::WholeTake, false, Some(LiveSource::Cloud), None),
                "{mode:?}: no local model"
            );
        }
    }

    /// The view the engine hands the client factory for one fallback model: only that service changes.
    #[test]
    fn a_fallback_models_view_changes_only_its_service() {
        let (settings, mut secrets) = studio_with_fallbacks();
        secrets.set(ProviderId::Groq, ServiceKind::Llm, Some("gsk-groq".into()));
        let settings = EngineSettings {
            llm_provider: ProviderId::Builtin,
            llm_fallback: FallbackSettings { enabled: true, on_outage: false, models: vec![fallback_entry(ProviderId::Groq, "llama-3.3-70b-versatile")] },
            ..settings
        };
        let resolved = ResolvedEngines::resolve(&settings, &secrets, &BUILT);
        let groq = resolved.asr_fallback.targets().nth(1).unwrap().clone();
        let view = resolved.with_candidate(ServiceKind::Asr, &groq);
        assert_eq!((view.asr_provider, view.asr_model.as_str(), view.asr_issue), (ProviderId::Groq, "whisper-large-v3", None));
        assert_eq!(view.asr_remote.as_ref(), groq.remote());
        assert!(!view.asr_streams && view.local_model.is_none() && !view.cloud_preview);
        assert_eq!((view.llm_provider, view.refine.as_ref()), (resolved.llm_provider, resolved.refine.as_ref()), "the clean-up stays");
        assert!(view.asr_fallback.rows.is_empty() && view.refine_fallback.rows.is_empty(), "a view has no fallback models of its own");
        let streaming = resolved.asr_fallback.targets().next().unwrap().clone();
        assert!(resolved.with_candidate(ServiceKind::Asr, &streaming).asr_streams, "a realtime fallback model streams in its view");
        let llm = resolved.refine_fallback.targets().next().unwrap().clone();
        assert_eq!(llm.remote().unwrap().key.as_deref(), Some("gsk-groq"));
        let view = resolved.with_candidate(ServiceKind::Llm, &llm);
        assert_eq!((view.llm_provider, view.refine_model.as_str(), view.refine_issue), (Some(ProviderId::Groq), "llama-3.3-70b-versatile", None));
        assert_eq!(view.refine.as_ref(), llm.remote());
        assert_eq!((view.asr_provider, view.asr_remote.as_ref()), (resolved.asr_provider, resolved.asr_remote.as_ref()), "the recognition stays");
    }

    // #311: previously settings silently dropped overrides aimed at an individual model.
    #[test]
    fn regression_chat_options_survive_a_settings_round_trip() {
        let json = serde_json::json!({
            "llm_model": "deepseek-flash",
            "chat_options": [
                {"base_url": "https://api.deepseek.com", "model": "deepseek-flash", "thinking":"off", "max_tokens":8192},
                {"base_url": "https://api.deepseek.com", "model": "deepseek-v4-pro", "thinking":"low"}
            ]
        });
        let saved: ProviderSettings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&saved).unwrap(), json);
    }

    #[test]
    fn chat_options_are_scoped_to_a_provider_endpoint_interface_and_model() {
        let mut settings = EngineSettings {
            llm_provider: ProviderId::Custom,
            providers: with_provider(
                ProviderId::Custom,
                ProviderSettings {
                    llm_model: Some("first".into()),
                    llm_url: Some("https://example.test/v1/".into()),
                    chat_options: vec![
                        ChatOptions {
                            base_url: "https://example.test/v1".into(),
                            model: "first".into(),
                            thinking: Some(ChatThinking::Off),
                            max_tokens: Some(8192),
                        },
                        ChatOptions { base_url: "https://example.test/v1".into(), model: "second".into(), thinking: Some(ChatThinking::Low), max_tokens: None },
                    ],
                    ..Default::default()
                },
            ),
            ..Default::default()
        };
        let resolve = |s: &EngineSettings, model: Option<&str>| {
            let r = service_target_for(ProviderId::Custom, ServiceKind::Llm, model, s, &UserSecrets::default(), &BuiltIn::EMPTY).unwrap();
            (r.chat_thinking, r.max_tokens)
        };
        assert_eq!(resolve(&settings, None), (Some(ChatThinking::Off), Some(8192)));
        assert_eq!(resolve(&settings, Some("second")), (Some(ChatThinking::Low), None));
        assert_eq!(resolve(&settings, Some("First")), (None, None));
        settings.providers.get_mut(&ProviderId::Custom).unwrap().llm_api = Some(LlmApi::Responses);
        assert_eq!(resolve(&settings, None), (None, None));
        let c = settings.providers.get_mut(&ProviderId::Custom).unwrap();
        c.llm_api = None;
        c.llm_url = Some("https://other.example.test/v1".into());
        assert_eq!(resolve(&settings, None), (None, None));
        let c = settings.providers.get_mut(&ProviderId::Custom).unwrap();
        assert!(c.valid_chat_options(ProviderId::Custom));
        assert!(!c.valid_chat_options(ProviderId::Builtin));
        let mut invalid = c.clone();
        invalid.chat_options[0].base_url = "https://user:password@example.test/v1".into();
        assert!(!invalid.valid_chat_options(ProviderId::Custom));
        invalid.chat_options[0] = c.chat_options[0].clone();
        invalid.chat_options[0].max_tokens = Some(255);
        assert!(!invalid.valid_chat_options(ProviderId::Custom));
        c.chat_options.push(c.chat_options[0].clone());
        assert!(!c.valid_chat_options(ProviderId::Custom));
    }

    /// Settings files from before fallback models parse, and the new fields round-trip.
    #[test]
    fn fallback_settings_parse_and_round_trip() {
        let old: EngineSettings = serde_json::from_str(r#"{"asr_provider":"aliyun"}"#).unwrap();
        assert!(old.asr_fallback.is_default() && old.llm_fallback.is_default());
        let json = r#"{"asr_fallback":{"enabled":true,"models":[{"provider":"aliyun","model":"qwen-audio-3.1-asr-flash"},{"provider":"builtin"}]}}"#;
        let parsed: EngineSettings = serde_json::from_str(json).unwrap();
        assert_eq!(
            parsed.fallback(ServiceKind::Asr).models,
            vec![fallback_entry(ProviderId::Aliyun, "qwen-audio-3.1-asr-flash"), fallback_entry(ProviderId::Builtin, "")]
        );
        assert!(parsed.fallback(ServiceKind::Llm).is_default());
        let written = serde_json::to_value(&parsed).unwrap();
        assert_eq!(written["asr_fallback"]["models"][1], serde_json::json!({ "provider": "builtin", "model": "" }));
        assert!(written.get("llm_fallback").is_none(), "a default list is not written");
        let on_without_models: EngineSettings = serde_json::from_str(r#"{"llm_fallback":{"enabled":true}}"#).unwrap();
        assert_eq!(serde_json::to_value(&on_without_models).unwrap()["llm_fallback"], serde_json::json!({ "enabled": true }));
    }

    /// docs/dictation.md §3.7: the custom provider's clean-up may speak the Responses interface,
    /// with its reasoning effort; chat completions carries no effort, and no other provider or
    /// service takes either.
    #[test]
    fn the_custom_clean_up_speaks_the_interface_its_card_chooses() {
        let custom = |api: Option<LlmApi>, reasoning: Option<ReasoningEffort>| EngineSettings {
            llm_provider: ProviderId::Custom,
            providers: with_provider(
                ProviderId::Custom,
                ProviderSettings {
                    llm_url: Some("http://127.0.0.1:8787/v1".into()),
                    llm_model: Some("claude-opus-5-5".into()),
                    llm_api: api,
                    llm_reasoning: reasoning,
                    ..ProviderSettings::default()
                },
            ),
            ..EngineSettings::default()
        };
        let resolve =
            |settings: &EngineSettings| ResolvedEngines::resolve(settings, &UserSecrets::default(), &BuiltIn::EMPTY).refine.expect("custom clean-up resolves");
        let responses = resolve(&custom(Some(LlmApi::Responses), Some(ReasoningEffort::High)));
        assert_eq!((responses.api, responses.reasoning, responses.model.as_str()), (LlmApi::Responses, Some(ReasoningEffort::High), "claude-opus-5-5"));
        let chat = resolve(&custom(None, Some(ReasoningEffort::High)));
        assert_eq!((chat.api, chat.reasoning), (LlmApi::ChatCompletions, None), "chat completions carries no effort");
        // Another provider's card cannot choose: its settings are ignored.
        let mut openai = custom(Some(LlmApi::Responses), Some(ReasoningEffort::Low));
        openai.llm_provider = ProviderId::Openai;
        let settings = openai.providers.remove(&ProviderId::Custom).unwrap();
        openai.providers.insert(ProviderId::Openai, settings);
        let mut secrets = UserSecrets::default();
        secrets.set(ProviderId::Openai, ServiceKind::Llm, Some("sk-test".into()));
        let vendor = ResolvedEngines::resolve(&openai, &secrets, &BuiltIn::EMPTY).refine.unwrap();
        assert_eq!((vendor.api, vendor.reasoning), (LlmApi::ChatCompletions, None));
        // The wire names.
        assert_eq!(serde_json::to_string(&LlmApi::Responses).unwrap(), "\"responses\"");
        assert_eq!(serde_json::to_string(&ReasoningEffort::Xhigh).unwrap(), "\"xhigh\"");
        let saved = serde_json::to_value(&custom(Some(LlmApi::Responses), Some(ReasoningEffort::Medium)).providers[&ProviderId::Custom]).unwrap();
        assert_eq!((saved["llm_api"].as_str(), saved["llm_reasoning"].as_str()), (Some("responses"), Some("medium")));
        assert!(serde_json::to_value(ProviderSettings::default()).unwrap().as_object().unwrap().is_empty(), "unset choices are not written");
    }

    #[test]
    fn done_dwell_ms_defaults_omits_default_and_round_trips_custom() {
        let empty: EngineSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty.done_dwell_ms, 0, "the pill closes at once");
        assert_eq!(empty.done_dwell_ms, crate::dictation::DEFAULT_DONE_DWELL_MS);
        let default_written = serde_json::to_value(&empty).unwrap();
        assert!(default_written.get("done_dwell_ms").is_none(), "the default dwell is omitted on disk");
        let off: EngineSettings = serde_json::from_str(r#"{"done_dwell_ms":0}"#).unwrap();
        assert_eq!(off, empty, "a 0 written by hand is the default");
        let custom: EngineSettings = serde_json::from_str(r#"{"done_dwell_ms":500}"#).unwrap();
        assert_eq!(custom.done_dwell_ms, 500);
        assert_eq!(serde_json::to_value(&custom).unwrap()["done_dwell_ms"], serde_json::json!(500));
        let resolved = ResolvedEngines::resolve(&custom, &UserSecrets::default(), &BuiltIn::EMPTY);
        assert_eq!(resolved.done_dwell_ms, 500);
        // 2.5 s, past what the settings page takes now: the saved number is kept as it is, and the
        // pill keeps the take's end for 2 s (`done_dwell`).
        let longer: EngineSettings = serde_json::from_str(r#"{"done_dwell_ms":2500}"#).unwrap();
        assert_eq!(longer.done_dwell_ms, 2500);
        assert_eq!(serde_json::to_value(&longer).unwrap()["done_dwell_ms"], serde_json::json!(2500));
    }
}

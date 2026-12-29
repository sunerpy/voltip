//! A provider's manual Chat Completions choices. Use the same table for the settings
//! page and when posting a request: switching models can invalidate a saved choice.

use crate::USER_OUTPUT_CAP;

/// How much reasoning to ask for before a clean-up or edit. Responses uses a separate
/// interface and its own effort setting.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ChatThinking {
    /// Voltip's model-specific fast default.
    #[default]
    Auto,
    /// Leave all reasoning parameters out of the request.
    ProviderDefault,
    /// Disable reasoning on a switchable model.
    Off,
    /// Enable reasoning on a model with a switch instead of effort levels.
    On,
    /// Low effort.
    Low,
    /// Medium effort.
    Medium,
    /// High effort.
    High,
    /// Maximum effort.
    Max,
}

use ChatThinking::{High, Low, Max, Medium, Off, On, ProviderDefault};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Route {
    Native,
    DeepSeek,
    OpenRouter,
    TrustedRouter,
    DashScope,
}

pub(crate) struct ChatPolicy {
    pub(crate) route: Route,
    pub(crate) choices: &'static [ChatThinking],
    pub(crate) output_cap: u32,
}

/// The automatic answer ceiling follows both endpoint and model. A gateway may
/// serve the same model with a smaller limit than the original provider.
const LARGE_OUTPUT_CAP: u32 = 16_384;

/// Whether `base_url` is TrustedRouter's.
pub(crate) fn is_trustedrouter(base_url: &str) -> bool {
    url::Url::parse(base_url.trim()).is_ok_and(|url| url.host_str() == Some("api.trustedrouter.com"))
}

/// Manual choices are narrower than automatic family matching. A vendor's next model
/// may drop its predecessor's switch or accept different effort levels.
pub(crate) fn policy(base_url: &str, model: &str, dashscope: bool) -> ChatPolicy {
    const DEFAULT: &[ChatThinking] = &[ProviderDefault];
    const TOGGLE: &[ChatThinking] = &[ProviderDefault, Off, On];
    const EFFORT: &[ChatThinking] = &[ProviderDefault, Low, Medium, High];
    const MAX_EFFORT: &[ChatThinking] = &[ProviderDefault, Low, High, Max];
    const SWITCHABLE: &[ChatThinking] = &[ProviderDefault, Off, Low, High, Max];
    let model = model.trim().to_ascii_lowercase();
    let model = model.as_str();
    if dashscope {
        // Model Studio's enable_thinking, only on models with non-streaming support.
        let choices = match model {
            "qwen3.8-flash"
            | "qwen3.8-max"
            | "qwen3.7-flash"
            | "qwen3.7-plus"
            | "qwen3.6-plus"
            | "qwen3.6-flash"
            | "qwen-plus"
            | "qwen-flash"
            | "deepseek-v4-pro"
            | "deepseek-v4-flash"
            | "deepseek-v4.1-flash" => TOGGLE,
            _ => DEFAULT,
        };
        return ChatPolicy { route: Route::DashScope, choices, output_cap: USER_OUTPUT_CAP };
    }
    let url = url::Url::parse(base_url.trim()).ok();
    let host = url.as_ref().and_then(url::Url::host_str).unwrap_or_default();
    // api-docs.deepseek.com/zh-cn/quick_start/pricing/ (2026-12-21): the two former
    // Flash names still route to deepseek-flash. An unrelated proxy may not take thinking.
    if host == "api.deepseek.com" && matches!(model, "deepseek-flash" | "deepseek-v4-pro" | "deepseek-v4-flash" | "deepseek-v4-flash-vision-exp") {
        return ChatPolicy { route: Route::DeepSeek, choices: SWITCHABLE, output_cap: LARGE_OUTPUT_CAP };
    }
    if host == "openrouter.ai" || host.ends_with(".openrouter.ai") {
        // openrouter.ai/api/v1/models, reasoning.supported_efforts and top_provider.max_completion_tokens, 2026-12-21.
        let choices: &[ChatThinking] = match model {
            "openai/gpt-oss-20b" | "openai/gpt-oss-120b" | "google/gemini-3.5-flash-lite" | "google/gemini-3.8-flash" | "x-ai/grok-4.7" => EFFORT,
            "moonshotai/kimi-k3" | "moonshotai/kimi-k3.1-pro" | "deepseek/deepseek-v4.1-flash" => SWITCHABLE,
            "deepseek/deepseek-v4-flash" | "deepseek/deepseek-v4-pro" => &[ProviderDefault, Off, High],
            "openai/gpt-6-luna" => &[ProviderDefault, Off, Low, Medium, High, Max],
            "x-ai/grok-4.3" => &[ProviderDefault, Off, Low, Medium, High],
            "z-ai/glm-5.3" => MAX_EFFORT,
            _ => DEFAULT,
        };
        let output_cap = if choices == DEFAULT { USER_OUTPUT_CAP } else { LARGE_OUTPUT_CAP };
        return ChatPolicy { route: Route::OpenRouter, choices, output_cap };
    }
    if is_trustedrouter(base_url) {
        // api.trustedrouter.com/v1/models, reasoning.supported_efforts and top_provider.max_completion_tokens, 2026-12-27.
        let choices: &[ChatThinking] = match model {
            "openai/gpt-oss-20b" | "openai/gpt-oss-120b" | "google/gemini-3.5-flash-lite" | "google/gemini-3.8-flash" | "x-ai/grok-4.7" => EFFORT,
            "moonshotai/kimi-k3.1-pro" | "deepseek/deepseek-v4.1-flash" => SWITCHABLE,
            "deepseek/deepseek-v4-flash" | "deepseek/deepseek-v4-pro" => &[ProviderDefault, Off, High],
            "openai/gpt-6-luna" => &[ProviderDefault, Off, Low, Medium, High, Max],
            "x-ai/grok-4.3" => &[ProviderDefault, Off, Low, Medium, High],
            "moonshotai/kimi-k3" | "z-ai/glm-5.3" | "z-ai/glm-5.3-flash" | "z-ai/glm-5.4" => MAX_EFFORT,
            _ => DEFAULT,
        };
        let output_cap = if choices == DEFAULT { USER_OUTPUT_CAP } else { LARGE_OUTPUT_CAP };
        return ChatPolicy { route: Route::TrustedRouter, choices, output_cap };
    }
    // Personal services with verified output limits of at least 16K (2026-12-21):
    // Groq's model table, Google AI Studio's Flash model pages, Kimi K3's max_tokens,
    // and the GLM 5.3 model cards on Z.AI and Mistral. Other endpoints stay at 4096.
    let (choices, output_cap): (&[ChatThinking], u32) = match (host, model) {
        ("api.groq.com", "openai/gpt-oss-120b" | "openai/gpt-oss-20b") => (EFFORT, LARGE_OUTPUT_CAP),
        ("api.groq.com", "qwen/qwen3.8-27b") => (&[ProviderDefault, Off, Low, Medium, High], LARGE_OUTPUT_CAP),
        ("generativelanguage.googleapis.com", "gemini-3.1-flash-lite" | "gemini-3.5-flash-lite" | "gemini-3.8-flash") => (EFFORT, LARGE_OUTPUT_CAP),
        ("api.moonshot.cn" | "api.moonshot.ai", "kimi-k3" | "kimi-k3.1-pro" | "kimi-k3.1-pro-highspeed") => (MAX_EFFORT, LARGE_OUTPUT_CAP),
        ("api.moonshot.cn" | "api.moonshot.ai", "kimi-k2.6" | "kimi-k2.5") => (TOGGLE, USER_OUTPUT_CAP),
        ("api.z.ai" | "open.bigmodel.cn", "glm-5.3" | "glm-5.3-flash") => (MAX_EFFORT, LARGE_OUTPUT_CAP),
        ("api.z.ai" | "open.bigmodel.cn", "glm-4.7" | "glm-4.7-flash" | "glm-5" | "glm-5.1" | "glm-5.2") => (TOGGLE, USER_OUTPUT_CAP),
        ("api.x.ai" | "api.grok.com", "grok-4.3") => (&[ProviderDefault, Off, Low, Medium], USER_OUTPUT_CAP),
        ("api.x.ai" | "api.grok.com", "grok-4.5" | "grok-4.6" | "grok-4.7") => (EFFORT, USER_OUTPUT_CAP),
        ("api.mistral.ai", "mistral-small-latest" | "mistral-small-2603" | "mistral-medium-latest" | "mistral-medium-3-5") => {
            (&[ProviderDefault, Off, High], USER_OUTPUT_CAP)
        }
        ("api.mistral.ai", "mistral-large-latest" | "mistral-large-4" | "mistral-large-4-0") => (EFFORT, USER_OUTPUT_CAP),
        ("api.mistral.ai", "zai-glm-5-3" | "zai-glm-5-3-flash") => (MAX_EFFORT, LARGE_OUTPUT_CAP),
        _ => (DEFAULT, USER_OUTPUT_CAP),
    };
    ChatPolicy { route: Route::Native, choices, output_cap }
}

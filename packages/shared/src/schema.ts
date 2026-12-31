// IPC contract between the Rust core (`voltip-core::ui`) and the webviews. Every shape mirrors the
// serde output documented in docs/frontend.md §3; events that fail validation are
// dropped by the backends rather than half-applied.
import { z } from "zod";
import type { EngineSettingsPatch } from "./engine-patch";
import { LOCALE_SETTINGS } from "./i18n/catalog.generated";

/** The built-in themes, in the order 设置 › 通用与外观 and the theme menu list them: the four pairs of a
 *  light theme and its dark one, 明亮 (a new install's) and 暗黑 first, then the two that stand
 *  alone. */
export const THEME_IDS = [
  "light",
  "dark",
  "glass",
  "glass_dark",
  "dawn",
  "dusk",
  "mint",
  "deepsea",
  "warm",
  "graphite",
] as const;
export const themeIdSchema = z.enum(THEME_IDS);
export type ThemeId = z.infer<typeof themeIdSchema>;

/** The pairs 跟随系统 can switch between, named after their light theme
 *  (`voltip_core::SystemThemePair`). */
export const SYSTEM_THEME_PAIRS = ["light", "glass", "dawn", "mint"] as const;
export const systemThemePairSchema = z.enum(SYSTEM_THEME_PAIRS);
export type SystemThemePair = z.infer<typeof systemThemePairSchema>;

export const platformSchema = z.enum(["windows", "macos", "linux", "android", "ios", "other"]);
export type Platform = z.infer<typeof platformSchema>;

export const connectionStateSchema = z.enum([
  "disconnected",
  "connecting",
  "authenticating",
  "connected",
  "reconnecting",
  "closed",
]);
export type ConnectionState = z.infer<typeof connectionStateSchema>;

/** 64 lower-case hex characters: an X25519 public key. */
export const hexKeySchema = z.string().regex(/^[0-9a-f]{64}$/, "expected 64 lower-case hex chars");

/** How the core hands the finished text to the front application (`voltip_core::engines::InjectMode`). */
export const injectModeSchema = z.enum(["paste", "clipboard_only"]);
export type InjectMode = z.infer<typeof injectModeSchema>;

/** `voltip_core::ClipboardAfter` (docs/dictation.md §14.3): what the clipboard holds after a paste
 *  — what the user had copied (the default) or the pasted text. */
export const CLIPBOARD_AFTER = ["restore", "keep"] as const;
export const clipboardAfterSchema = z.enum(CLIPBOARD_AFTER);
export type ClipboardAfter = z.infer<typeof clipboardAfterSchema>;

/** `voltip_core::SwitchedWindow` (§14.3): what a take does when another window came to the front
 *  while it was processed — copy only (the default) or paste into the window now in front. A
 *  voice edit always copies only. */
export const SWITCHED_WINDOW = ["copy_only", "paste_here"] as const;
export const switchedWindowSchema = z.enum(SWITCHED_WINDOW);
export type SwitchedWindow = z.infer<typeof switchedWindowSchema>;

/** Who serves recognition or clean-up (`voltip_core::providers::ProviderId`, docs/dictation.md
 *  §3): the build's own service, the on-device models, OpenAI-compatible vendors, Alibaba Cloud
 *  Model Studio (its own recognition protocols, §3.4), the recognition services with protocols of
 *  their own (§3.15), Ollama on this machine and a custom endpoint. Display order. */
export const PROVIDER_IDS = [
  "builtin",
  "local",
  "openai",
  "groq",
  "google",
  "xai",
  "mistral",
  "siliconflow",
  "aliyun",
  "volcengine_speech",
  "tencent",
  "iflytek",
  "iflytek_rtasr",
  "baidu",
  "stepfun",
  "deepseek",
  "kimi",
  "glm",
  "volcengine",
  "hunyuan",
  "mimo",
  "openrouter",
  "ollama",
  "custom",
] as const;
export const providerIdSchema = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof providerIdSchema>;

/** The two services a provider may offer: speech recognition and text clean-up (LLM). */
export const SERVICE_KINDS = ["asr", "llm"] as const;
export const serviceKindSchema = z.enum(SERVICE_KINDS);
export type ServiceKind = z.infer<typeof serviceKindSchema>;

/** Where a provider's credential comes from (`voltip_core::providers::KeyPolicy`). */
export const keyPolicySchema = z.enum(["builtin", "required", "optional", "none"]);
export type KeyPolicy = z.infer<typeof keyPolicySchema>;

/** How far the user has been reminded that the built-in clean-up closes
 *  (`voltip_core::settings::RefineReminder`, docs/dictation.md §3.19): not yet, the dialog was
 *  answered, the home page's card was closed. */
export const REFINE_REMINDERS = ["unseen", "reminded", "dismissed"] as const;
export const refineReminderSchema = z.enum(REFINE_REMINDERS);
export type RefineReminder = z.infer<typeof refineReminderSchema>;

/** Where on-device models run (`voltip_core::engines::LocalDevice`, docs/dictation.md §10.4). */
export const LOCAL_DEVICES = ["auto", "cpu", "gpu"] as const;
export const localDeviceSchema = z.enum(LOCAL_DEVICES);
export type LocalDevice = z.infer<typeof localDeviceSchema>;
/** `voltip_core::engines::MAX_LOCAL_THREADS`. */
export const MAX_LOCAL_THREADS = 256;

/** Why a service cannot run (`voltip_core::engines::EngineIssue`). `builtin_retired`: the clean-up
 *  is set to the built-in service, which has closed or is not in this build (docs/dictation.md §3.19). */
export const ENGINE_ISSUES = [
  "unavailable",
  "key_missing",
  "url_missing",
  "model_missing",
  "model_not_installed",
  "no_provider",
  "builtin_retired",
] as const;
export const engineIssueSchema = z.enum(ENGINE_ISSUES);
export type EngineIssue = z.infer<typeof engineIssueSchema>;

/** How the final text is produced and delivered (`voltip_core::engines::OutputMode`,
 *  docs/dictation.md §12): the whole take recognised after release (default), the streaming
 *  recogniser's final text (no second pass), or every sentence pasted the moment it closes. */
export const OUTPUT_MODES = ["whole_take", "streaming_final", "live_inject"] as const;
export const outputModeSchema = z.enum(OUTPUT_MODES);
export type OutputMode = z.infer<typeof outputModeSchema>;

/** `voltip_core::LiveSource` (docs/dictation.md §11.8, §11.9): the built-in service decoding again,
 *  the library's streaming model, or the recognition service's own realtime model. */
export const liveSourceSchema = z.enum(["cloud", "local", "stream"]);
export type LiveSource = z.infer<typeof liveSourceSchema>;

/** The two modes that ride on the streaming recogniser (they need `live_ready`; a local model that
 *  takes whole recordings only runs them whole, docs/dictation.md §10.10). */
export function isStreamingOutputMode(mode: OutputMode): boolean {
  return mode !== "whole_take";
}

/** Which script Chinese text is brought to right after recognition, before the dictionary
 *  (`voltip_core::engines::ChineseScript`, docs/dictation.md §17): Simplified (default),
 *  Traditional, or left as the recogniser wrote it. */
export const CHINESE_SCRIPTS = ["simplified", "traditional", "as_is"] as const;
export const chineseScriptSchema = z.enum(CHINESE_SCRIPTS);
export type ChineseScript = z.infer<typeof chineseScriptSchema>;

/** The built-in AI presets the interface offers, in its order (`BuiltinPreset::OFFERED`,
 *  docs/dictation.md §21); 校对 (`proofread`) is the default. */
export const OFFERED_PRESETS = ["proofread", "prompt", "notes", "formal"] as const;
/** Every built-in preset (`BuiltinPreset::ALL`): the offered ones, then those a scene or an earlier
 *  choice may still name. */
export const BUILTIN_PRESETS = [...OFFERED_PRESETS, "chat", "translate", "punctuation"] as const;
export const builtinPresetSchema = z.enum(BUILTIN_PRESETS);
export type BuiltinPreset = z.infer<typeof builtinPresetSchema>;

/** A preset as the engine settings, a scene or the history name it (`PresetId`): a built-in
 *  name, or a custom preset's UUID. */
export const presetIdSchema = z.union([builtinPresetSchema, z.guid()]);
export type PresetId = z.infer<typeof presetIdSchema>;

/** The default preset (`PresetId::default()`). */
export const DEFAULT_PRESET: BuiltinPreset = "proofread";

/** Whether `id` names a built-in preset (otherwise it is a custom preset's UUID). */
export function isBuiltinPreset(id: string): id is BuiltinPreset {
  return (BUILTIN_PRESETS as readonly string[]).includes(id);
}

/** Whether the interface offers the preset `id` names; a custom one always. */
export function isOfferedPreset(id: string): boolean {
  return !isBuiltinPreset(id) || (OFFERED_PRESETS as readonly string[]).includes(id);
}

/** The built-in presets a list that has `current` selected shows (`BuiltinPreset::listed`): the
 *  offered ones, and `current` after them when it is no longer offered, until another is chosen.
 *  Several where the list's own choice may differ from the settings'. */
export function listedPresets(...current: string[]): BuiltinPreset[] {
  return BUILTIN_PRESETS.filter((id) => isOfferedPreset(id) || current.includes(id));
}

/** `voltip_core::presets::{MAX_PRESETS, MAX_PRESET_NAME_CHARS, MAX_PRESET_PROMPT_CHARS,
 *  MAX_PRESET_TRY_CHARS}`. */
export const MAX_PRESETS = 30;
export const MAX_PRESET_NAME_CHARS = 24;
export const MAX_PRESET_PROMPT_CHARS = 4000;
export const MAX_PRESET_TRY_CHARS = 2000;

/** One of the user's presets (`CustomPreset`, `UiState.presets`). */
export const customPresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
  created_at_ms: z.number().nonnegative(),
  updated_at_ms: z.number().nonnegative(),
});
export type CustomPreset = z.infer<typeof customPresetSchema>;

/** What `presets_add` / `presets_update` send (`PresetDraft`). */
export const presetDraftSchema = z.object({
  name: z.string(),
  prompt: z.string(),
});
export type PresetDraft = z.infer<typeof presetDraftSchema>;

/** A preset as the history and the status name it (`PresetRef`; its name at the time). */
export const presetRefSchema = z.object({
  id: presetIdSchema,
  name: z.string(),
});
export type PresetRef = z.infer<typeof presetRefSchema>;

/** A built-in preset's own text (`presets_builtin`): what 复制为自定义 starts from. */
export const builtinPresetTextSchema = z.object({
  id: builtinPresetSchema,
  prompt: z.string(),
});
export type BuiltinPresetText = z.infer<typeof builtinPresetTextSchema>;

/** The answer to one `presets_try` (`PresetTryOutcome`). */
export const presetTryOutcomeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    text: z.string(),
    latency_ms: z.number().nonnegative(),
    model: z.string(),
  }),
  z.object({ status: z.literal("failed"), reason: z.string() }),
]);
export type PresetTryOutcome = z.infer<typeof presetTryOutcomeSchema>;

/** One provider's choices (`voltip_core::engines::ProviderSettings`): absent = the preset. */
/** The OpenAI interface a clean-up service speaks (`voltip_core::LlmApi`, docs/dictation.md
 *  §3.7); only the custom provider chooses one. */
export const LLM_APIS = ["chat_completions", "responses"] as const;
export const llmApiSchema = z.enum(LLM_APIS);
export type LlmApi = z.infer<typeof llmApiSchema>;
/** A Responses request's `reasoning.effort` (`voltip_core::ReasoningEffort`). */
export const REASONING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

/** A Chat Completions override. Absence means automatic sizing / controls. */
export const chatThinkingSchema = z.enum([
  "provider_default",
  "off",
  "on",
  "low",
  "medium",
  "high",
  "max",
]);
export type ChatThinking = z.infer<typeof chatThinkingSchema>;
export const chatOptionsSchema = z.object({
  base_url: z.string().min(1),
  model: z.string().min(1),
  thinking: chatThinkingSchema.optional(),
  max_tokens: z.number().int().min(256).max(65536).optional(),
});
export type ChatOptions = z.infer<typeof chatOptionsSchema>;

export const providerSettingsSchema = z.object({
  chat_options: z.array(chatOptionsSchema).max(64).optional(),
  asr_model: z.string().optional(),
  asr_url: z.string().optional(),
  llm_model: z.string().optional(),
  llm_url: z.string().optional(),
  /** The custom provider only: `responses`, or absent for chat completions (§3.7). */
  llm_api: llmApiSchema.optional(),
  /** The custom provider's Responses effort; absent sends none. */
  llm_reasoning: reasoningEffortSchema.optional(),
});
export type ProviderSettings = z.infer<typeof providerSettingsSchema>;

// ---------------- fallback by error class (docs/dictation.md §3.14) ----------------

/** Why a fallback model did a request instead of the selected one
 *  (`voltip_core::dictation::SwitchReason`): `quota` its quota is used up, `outage` it failed (it
 *  could not be reached, timed out, answered with a server error, was busy or limited the requests;
 *  on this device the compute device, its memory or the model failed). */
export const switchReasonSchema = z.enum(["quota", "outage"]);
export type SwitchReason = z.infer<typeof switchReasonSchema>;

// ---------------- fallback models (docs/dictation.md §3.5) ----------------

/** Most fallback models one service may list (`voltip_core::engines::MAX_FALLBACK_MODELS`). */
export const MAX_FALLBACK_MODELS = 8;

/** One fallback model (`voltip_core::engines::FallbackModel`, docs/dictation.md §3.5): a provider
 *  and one of its models; the endpoint and the key are the provider card's. */
export const fallbackModelSchema = z.object({
  provider: providerIdSchema,
  /** The model id (ignored for `builtin`, which has its own). */
  model: z.string().default(""),
});
export type FallbackModel = z.infer<typeof fallbackModelSchema>;

/** `EngineSettings.asr_fallback` / `llm_fallback` (docs/dictation.md §3.5): the models to move on
 *  to, in order, when the selected one's quota is used up. Rust omits it while off and empty. */
export const fallbackSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** 服务出错时也改用备用模型 (§3.14): also move on when a model fails. Absent while off (Rust omits
   *  it); the phone offers no switch for it. */
  on_outage: z.boolean().optional(),
  models: z.array(fallbackModelSchema).max(MAX_FALLBACK_MODELS).default([]),
});
export type FallbackSettings = z.infer<typeof fallbackSettingsSchema>;

/** `voltip_core::MIN_DONE_DWELL_MS` and `MAX_DONE_DWELL_MS`: the range 设置 › 说话
 *  「写入后提示显示时长」 takes (docs/dictation.md §2), in ms. Any number in it is the user's to set
 *  (user request 2026-12-02; until then seven fixed choices from 0.3 to 4 s). */
export const DONE_DWELL_MS_RANGE = { min: 300, max: 10_000 } as const;
/** What the settings page's − and + change, and the grid a typed time is rounded to, in ms. */
export const DONE_DWELL_STEP_MS = 100;
/** `voltip_core::DEFAULT_DONE_DWELL_MS`: the default of `done_dwell_ms`. */
export const DEFAULT_DONE_DWELL_MS = 1500;
/** `voltip_core::done_dwell` (docs/dictation.md §2): how long the notice stays for a saved
 *  `done_dwell_ms`, held to `DONE_DWELL_MS_RANGE` (a settings file edited by hand may hold any
 *  number). */
export function doneDwellMs(saved: number): number {
  return Math.min(DONE_DWELL_MS_RANGE.max, Math.max(DONE_DWELL_MS_RANGE.min, saved));
}

/** `Settings.engines` (`voltip_core::engines::EngineSettings`, `#[serde(default)]`): one provider
 *  per service, per-provider model / endpoint choices, the on-device runtime and the pipeline
 *  switches. Keys never live here: they go through `provider_key_set` into the system keychain. */
export const engineSettingsSchema = z.object({
  /** Recognition provider; `builtin` falls back to `local` in a build without the built-in. */
  asr_provider: providerIdSchema.default("builtin"),
  /** Clean-up provider; `builtin` means none in a build without the built-in. */
  llm_provider: providerIdSchema.default("builtin"),
  refine_enabled: z.boolean().default(true),
  /** What the clean-up does (docs/dictation.md §21); a custom preset that is gone refines with 校对. */
  refine_preset: presetIdSchema.default(DEFAULT_PRESET),
  /** Per-provider choices; Rust omits the map when empty. */
  providers: z.partialRecord(providerIdSchema, providerSettingsSchema).optional(),
  /** Catalogue id of the local model (`qwen3-asr-0.6b`); absent / `null` = the catalogue default. */
  local_model: z.string().nullable().optional(),
  /** Where local models run; `auto` picks a GPU when the build has a backend for it. */
  local_device: localDeviceSchema.default("auto"),
  /** The GPU `local_device = gpu` asks for (a device name from `UiState.hardware`). */
  local_gpu: z.string().nullable().optional(),
  /** Inference threads for local models; absent = decided per engine. */
  local_threads: z.number().int().min(1).max(MAX_LOCAL_THREADS).nullable().optional(),
  /** ISO language hint (`zh`, `en`); absent = auto-detect. */
  language: z.string().optional(),
  /** 服务商的实时文字 (docs/dictation.md §11.10): the pill shows the words the recognition service
   *  gives while the take is spoken (the built-in service's preview, a realtime model's stream).
   *  Off, a realtime model still recognises the take as it is spoken and the built-in service
   *  still recognises a 边说边识别 / 边说边输入 take sentence by sentence (since 2026-11-23); their
   *  words are not shown and the built-in service sends no preview requests. On by default. The core reads a settings file
   *  with the former single `live_preview` switch into both (§11.10); this side never sees it. */
  provider_preview: z.boolean().default(true),
  /** 本地模型预览: the pill shows the library's streaming model's words
   *  (`zipformer-stream-zh-en`) while the service gives none; only takes effect once that model is
   *  installed. On by default. */
  local_preview: z.boolean().default(true),
  /** Output mode (docs/dictation.md §12); the streaming modes fall back to `whole_take` while the
   *  streaming model is missing (`EngineStatus.effective_output_mode` says which one runs). */
  output_mode: outputModeSchema.default("whole_take"),
  /** Trim leading / trailing silence with Silero VAD before local recognition (§12). */
  vad_trim: z.boolean().default(false),
  /** Script of every recogniser's Chinese text (§17); always serialised by the core. */
  chinese_script: chineseScriptSchema.default("simplified"),
  /** 输出语言 (docs/dictation.md §21.7): the language code the AI clean-up writes every take in
   *  (`en`, `ja`), whatever was spoken; absent (Rust omits it) or `source` = the speaker's own.
   *  A take the clean-up does not run on is not translated. */
  output_language: z.string().optional(),
  inject: injectModeSchema.default("paste"),
  /** What the clipboard holds after a paste (§14.3); Rust omits the default. */
  clipboard_after: clipboardAfterSchema.default("restore"),
  /** What a take does when the window changed while it was processed (§14.3); Rust omits the default. */
  switched_window: switchedWindowSchema.default("copy_only"),
  /** 检查文字是否写入 (docs/dictation.md §28): after a paste, compare the focused field before and
   *  after on this computer; Rust omits the default. */
  insert_check: z.boolean().default(true),
  /** 识别结果卡片常驻 (§28, user decision D13): a card stays until it is closed or the next take;
   *  off, it leaves after its usual time. Rust omits the default. */
  result_cards_stay: z.boolean().default(true),
  /** 自动跟踪输入框里的修改 (docs/dictation.md §35.10, experimental): after a written paste, keep
   *  reading that field and put the user's changes of the take into the learning suggestions.
   *  Rust writes it only when on. */
  follow_edits: z.boolean().default(false),
  /** 写入后提示显示时长 (docs/dictation.md §2): how long the pill stays after a take was pasted,
   *  or copied on purpose, in ms. Inside `DONE_DWELL_MS_RANGE`: the core checks a new one, so
   *  any whole number Rust's `u32` holds parses here, and a settings file edited by hand still
   *  loads (`doneDwellMs` holds it to the range). Rust omits the default. */
  done_dwell_ms: z.number().int().nonnegative().default(DEFAULT_DONE_DWELL_MS),
  /** The recognition fallback models (docs/dictation.md §3.5); absent = off, none listed. */
  asr_fallback: fallbackSettingsSchema.optional(),
  /** The clean-up (and voice edit) fallback models; absent = off, none listed. */
  llm_fallback: fallbackSettingsSchema.optional(),
});
export type EngineSettings = z.infer<typeof engineSettingsSchema>;

/** Defaults mirroring `EngineSettings::default()`: the built-in service for both, no local model
 *  picked, automatic device, both live preview switches on, whole-take output without VAD, Simplified Chinese,
 *  refine on, paste injection. */
export function defaultEngineSettings(): EngineSettings {
  return {
    asr_provider: "builtin",
    llm_provider: "builtin",
    refine_enabled: true,
    refine_preset: DEFAULT_PRESET,
    local_device: "auto",
    provider_preview: true,
    local_preview: true,
    output_mode: "whole_take",
    vad_trim: false,
    chinese_script: "simplified",
    inject: "paste",
    clipboard_after: "restore",
    switched_window: "copy_only",
    insert_check: true,
    result_cards_stay: true,
    follow_edits: false,
    done_dwell_ms: DEFAULT_DONE_DWELL_MS,
  };
}

/** How a press / release of the hotkey drives a take (`voltip_core::dictation::activation::Activation`,
 *  docs/dictation.md §13): press to start and press again to stop, hold to talk, or hold with a
 *  short press locking the take. In the order the settings offer them, the default first. */
export const ACTIVATIONS = ["toggle", "hold", "hold_or_toggle"] as const;
export const activationSchema = z.enum(ACTIVATIONS);
export type Activation = z.infer<typeof activationSchema>;

/** `voltip_core::dictation::activation::DEFAULT_HOLD_THRESHOLD_MS`: a `hold_or_toggle` release
 *  before this many milliseconds locks the take instead of stopping it. */
export const DEFAULT_HOLD_THRESHOLD_MS = 300;
/** `extra_recording_ms` of a new install (`voltip_core::DEFAULT_EXTRA_RECORDING_MS`, docs/dictation.md
 *  §30.4); a settings file without the key reads as 0. */
export const DEFAULT_EXTRA_RECORDING_MS = 150;
/** `voltip_core::MAX_ACTIVATION_MS`: the core refuses larger threshold / extra-recording values. */
export const MAX_ACTIVATION_MS = 5000;

/** Which parts of a take's context may go to the LLM clean-up (`voltip_core::scenes::ContextSharing`,
 *  docs/dictation.md §18.5): the app name (on by default) and the window title (off by default).
 *  `#[serde(default)]` on both levels, always serialised. */
export const contextSharingSchema = z.object({
  app_name: z.boolean().default(true),
  window_title: z.boolean().default(false),
});
export type ContextSharing = z.infer<typeof contextSharingSchema>;

/** Mirrors `ContextSharing::default()`. */
export function defaultContextSharing(): ContextSharing {
  return { app_name: true, window_title: false };
}

/** UI language as persisted by the core: `system` follows the OS / webview language. */
export { LOCALE_SETTINGS };
export const localeSettingSchema = z.enum(LOCALE_SETTINGS);
export type LocaleSetting = z.infer<typeof localeSettingSchema>;

/** The license Voltip is published under (the root `package.json` names the same; a test keeps
 *  them equal). */
/** Project pages the shell opens (`voltip_core::ui::ProjectLink`): the repository and its
 *  new-issue page. */
export const PROJECT_LINKS = ["source", "feedback", "releases"] as const;
export const projectLinkSchema = z.enum(PROJECT_LINKS);
export type ProjectLink = z.infer<typeof projectLinkSchema>;
/** Pages of the user guide the shell opens (`voltip_core::ui::GuidePage`), in the language the
 *  webview names. */
export const GUIDE_PAGES = [
  "start",
  "service",
  "privacy",
  "mcp",
  "usage",
  "bubble",
  "providers",
  "groq",
  "phone",
] as const;
export const guidePageSchema = z.enum(GUIDE_PAGES);
export type GuidePage = z.infer<typeof guidePageSchema>;

/** Where the phone app is installed from, for the QR code of the 手机 page: the address the shell
 *  opens for `guide_open { page: "phone" }` (`GuidePage::Phone`; a test keeps them equal). */
export function phoneInstallUrl(locale: string): string {
  const chinese = /^zh\b/i.test(locale);
  return `https://voltip.firlab.app/${chinese ? "zh/" : ""}guide/install#android`;
}

// ---- in-app feedback (docs/feedback.md; the shell's src/feedback.rs) -------------------------

export const FEEDBACK_KINDS = ["bug", "idea", "other"] as const;
export const feedbackKindSchema = z.enum(FEEDBACK_KINDS);
export type FeedbackKind = z.infer<typeof feedbackKindSchema>;
/** The endpoint's limits, in UTF-16 code units like `maxLength`. */
export const FEEDBACK_MESSAGE_MAX = 5000;
export const FEEDBACK_CONTACT_MAX = 200;

/** What a report carries besides the user's words: versions, platform, which provider kind is in
 *  use. Never a host, a key or a dictation. */
export const feedbackDiagnosticsSchema = z.object({
  app_version: z.string(),
  os: z.string(),
  arch: z.string(),
  session: z.string().optional(),
  locale: z.string(),
  asr_provider: z.string(),
  local_model: z.string().optional(),
  compute: z.string().optional(),
  llm_provider: z.string().optional(),
  output_mode: z.string(),
});
export type FeedbackDiagnostics = z.infer<typeof feedbackDiagnosticsSchema>;

/** `feedback_diagnostics`: whether this build has an endpoint, and what a report would carry. */
export const feedbackInfoSchema = z.object({
  configured: z.boolean(),
  diagnostics: feedbackDiagnosticsSchema,
});
export type FeedbackInfo = z.infer<typeof feedbackInfoSchema>;

/** `feedback_log` (docs/feedback.md 「运行日志」): the end of the app's log as a report would carry
 *  it, word for word, and when its first and last lines were written. */
export const feedbackLogSchema = z.object({
  text: z.string(),
  size: z.number().int().nonnegative(),
  from_ms: z.number().int(),
  to_ms: z.number().int(),
});
export type FeedbackLog = z.infer<typeof feedbackLogSchema>;

/** `feedback_submit`'s answer; `log` is false when the report arrived but its log did not. */
export const feedbackReceiptSchema = z.object({ id: z.string(), log: z.boolean() });
export type FeedbackReceipt = z.infer<typeof feedbackReceiptSchema>;

/** Why a report did not go out (the shell's `SendError` wire names). `attachments`: the report
 *  went out, but an attachment did not finish uploading. */
export const FEEDBACK_ERRORS = [
  "not_configured",
  "invalid",
  "rate_limited",
  "unauthorized",
  "network",
  "timeout",
  "server",
  "storage_full",
  "attachments",
] as const;
export type FeedbackError = (typeof FEEDBACK_ERRORS)[number];

/** Screenshots and screen recordings a report may carry (the shell's and the endpoint's limits,
 *  `apps/desktop/src-tauri/src/feedback.rs`, `services/feedback/src/validate.ts`). */
export const FEEDBACK_ATTACHMENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
] as const;
export const FEEDBACK_MAX_ATTACHMENTS = 3;
export const FEEDBACK_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_MAX_VIDEO_BYTES = 20 * 1024 * 1024;
export const FEEDBACK_MAX_ATTACHMENT_TOTAL_BYTES = 25 * 1024 * 1024;
/** Why the shell did not stage an attachment (its `AttachError` wire names). */
export const FEEDBACK_ATTACHMENT_ERRORS = [
  "attachment_type",
  "attachment_too_large",
  "attachment_too_many",
  "attachment_total",
  "attachment_name",
] as const;
export type FeedbackAttachmentError = (typeof FEEDBACK_ATTACHMENT_ERRORS)[number];

/** A file the shell staged for the next report (`feedback_attachment_add`'s answer). */
export const stagedAttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number().int().nonnegative(),
});
export type StagedAttachment = z.infer<typeof stagedAttachmentSchema>;

/** A file the page hands the shell to stage. */
export interface AttachmentFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** The page's report; `locale` is the language the webview resolved, `attachments` the ids of
 *  the files it staged, `log` whether the log it showed goes along. */
export interface FeedbackDraft {
  kind: FeedbackKind;
  message: string;
  contact: string | null;
  locale: string;
  attachments?: string[];
  log?: boolean;
}

export const APP_LICENSE = "AGPL-3.0-or-later";

/** `voltip_core::DEFAULT_EDIT_HOTKEY`: the voice-edit chord (docs/dictation.md §19). */
export const DEFAULT_EDIT_HOTKEY = "Ctrl+Alt+E";

/** `voltip_core::history::MIN_KEEP`: the fewest entries the retention may ask for. */
export const HISTORY_MIN_KEEP = 10;
/** History recording and retention (`voltip_core::HistorySettings`, docs/dictation.md §4). */
export const historySettingsSchema = z.object({
  /** Record takes; off keeps nothing new. */
  enabled: z.boolean().default(true),
  /** Newest entries kept (10–20 000). An install from before keeps the value it saved. */
  keep: z.number().int().min(10).max(20_000).default(20_000),
});
export type HistorySettings = z.infer<typeof historySettingsSchema>;

/** `voltip_core::audio_cache::{MIN_KEEP, MAX_KEEP}`: how many recordings may be kept. */
export const AUDIO_CACHE_MIN_KEEP = 1;
export const AUDIO_CACHE_MAX_KEEP = 200;
/** `voltip_core::audio_cache::{MIN_MB, MAX_MB}`: how much space they may take, in MB. */
export const AUDIO_CACHE_MIN_MB = 50;
export const AUDIO_CACHE_MAX_MB = 10_000;
/** `voltip_core::audio_cache::MB`: a megabyte as the settings count it. */
export const AUDIO_CACHE_MB = 1_000_000;
/** The recordings kept for recognising a take again (`voltip_core::AudioCacheSettings`,
 *  docs/dictation.md §26). An older core or `settings.json` reads as on, 20, 200 MB. */
export const audioCacheSettingsSchema = z.object({
  /** Keep the newest takes' recordings; off deletes the kept ones. */
  enabled: z.boolean().default(true),
  /** Recordings kept (1–200). */
  keep: z.number().int().min(AUDIO_CACHE_MIN_KEEP).max(AUDIO_CACHE_MAX_KEEP).default(20),
  /** The most space they take, in MB of 1 000 000 bytes (50–10 000). */
  max_mb: z.number().int().min(AUDIO_CACHE_MIN_MB).max(AUDIO_CACHE_MAX_MB).default(200),
});
export type AudioCacheSettings = z.infer<typeof audioCacheSettingsSchema>;
export const defaultAudioCacheSettings = (): AudioCacheSettings => ({
  enabled: true,
  keep: 20,
  max_mb: 200,
});

/** The automatic backups (`voltip_core::BackupSettings`, docs/dictation.md §4.6.1). An older
 *  `settings.json` or core reads as weekly on, in the default folder. */
export const backupSettingsSchema = z.object({
  /** One a week; the one before an update and the one before a replacing import are made either
   *  way. */
  weekly: z.boolean().default(true),
  /** The folder the folder dialog returned; `null`: `<data dir>/backups`. */
  folder: z.string().nullable().default(null),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;
export const defaultBackupSettings = (): BackupSettings => ({ weekly: true, folder: null });

/** Where a dictation take's audio comes from (`voltip_core::RecordingSource`, docs/dictation.md
 *  §22): the microphone, what the computer plays, or both mixed. */
export const RECORDING_SOURCES = ["microphone", "system", "mixed"] as const;
export const recordingSourceSchema = z.enum(RECORDING_SOURCES);
export type RecordingSource = z.infer<typeof recordingSourceSchema>;
/** How the 「可以说话」 cue runs on a microphone take (`voltip_core::ReadySound`,
 *  docs/dictation.md §30.3): off, audible tone, or silent output keep-alive. */
export const READY_SOUNDS = ["off", "on", "silent"] as const;
export const readySoundSchema = z.enum(READY_SOUNDS);
export type ReadySound = z.infer<typeof readySoundSchema>;
/** `voltip_core::MAX_MINUTES_CHOICES`: the lengths a take may be limited to, in minutes. */
export const MAX_MINUTES_CHOICES = [1, 2, 5, 10, 30, 60, 120] as const;
/** `voltip_core::DEFAULT_MAX_MINUTES`. */
export const DEFAULT_MAX_MINUTES = 10;
/** A dictation take's source, output device and longest length (`voltip_core::RecordingSettings`,
 *  docs/dictation.md §22). */
export const recordingSettingsSchema = z.object({
  source: recordingSourceSchema.default("microphone"),
  /** An `audio_outputs` id, or `null` for the system's default output. */
  output_device: z.string().nullable().default(null),
  /** One of `MAX_MINUTES_CHOICES`. */
  max_minutes: z.number().int().positive().default(DEFAULT_MAX_MINUTES),
  /** `mixed`: the microphone's echo of the computer's sound is removed before the two are summed
   *  (docs/dictation.md §22.6); on by default. */
  echo_cancel: z.boolean().default(true),
  /** How the 「可以说话」 cue runs on a microphone take (docs/dictation.md §30.3): off by default,
   *  audible tone (`on`), or silent keep-alive output (`silent`). */
  ready_sound: readySoundSchema.default("off"),
});
export type RecordingSettings = z.infer<typeof recordingSettingsSchema>;
export function defaultRecordingSettings(): RecordingSettings {
  return {
    source: "microphone",
    output_device: null,
    max_minutes: DEFAULT_MAX_MINUTES,
    echo_cancel: true,
    ready_sound: "off",
  };
}

/** Where the dictation pill appears (`voltip_core::OverlayPlacement`); the desktop shell places the
 *  window, `off` shows none. */
export const OVERLAY_PLACEMENTS = ["bottom", "top", "off"] as const;
export const overlayPlacementSchema = z.enum(OVERLAY_PLACEMENTS);
export type OverlayPlacement = z.infer<typeof overlayPlacementSchema>;

/** What the dictation pill looks like (`voltip_core::OverlayStyle`, docs/dictation.md §39.6). A
 *  value this interface does not know reads as that field's default, as in the core. */
export const OVERLAY_LAYOUTS = ["split", "panel", "minimal"] as const;
export type OverlayLayout = (typeof OVERLAY_LAYOUTS)[number];
/** The waveforms by id, in the order the settings offer them (`WAVE_STYLES` in `@voltip/ui` draws
 *  them): first those that take a colour, the default one leading, then those with their own. */
export const OVERLAY_WAVES = [
  "heat",
  "mode",
  "echo",
  "fine",
  "glow",
  "dots",
  "flow",
  "aurora",
  "bold",
  "sunset",
  "mint",
  "liuli",
  "plumgold",
  "prism",
] as const;
export type OverlayWave = (typeof OVERLAY_WAVES)[number];
/** The waveforms with colours of their own: `color` does not change them. */
export const OVERLAY_FIXED_WAVES: readonly OverlayWave[] = [
  "aurora",
  "bold",
  "sunset",
  "mint",
  "liuli",
  "plumgold",
  "prism",
];
/** The named colours; `mode` is the take's own (dictation blue, translation purple, a question
 *  green), and any other colour is `#rrggbb`. */
export const OVERLAY_COLORS = ["mode", "blue", "purple", "green", "pink"] as const;
export type OverlayColorName = (typeof OVERLAY_COLORS)[number];
/** `ink` is nearly black, whatever the theme is. */
export const OVERLAY_SURFACES = ["auto", "light", "dark", "ink"] as const;
export type OverlaySurface = (typeof OVERLAY_SURFACES)[number];
export const OVERLAY_SIZES = ["small", "medium", "large"] as const;
export type OverlaySize = (typeof OVERLAY_SIZES)[number];
export const OVERLAY_TEXTS = ["full", "line", "off"] as const;
export type OverlayText = (typeof OVERLAY_TEXTS)[number];
export const overlayStyleSchema = z.object({
  layout: z.enum(OVERLAY_LAYOUTS).catch("split"),
  wave: z.enum(OVERLAY_WAVES).catch("heat"),
  color: z.union([z.enum(OVERLAY_COLORS), z.string().regex(/^#[0-9a-f]{6}$/)]).catch("mode"),
  surface: z.enum(OVERLAY_SURFACES).catch("auto"),
  size: z.enum(OVERLAY_SIZES).catch("medium"),
  text: z.enum(OVERLAY_TEXTS).catch("full"),
});
export type OverlayStyle = z.infer<typeof overlayStyleSchema>;
export const defaultOverlayStyle = (): OverlayStyle => ({
  layout: "split",
  wave: "heat",
  color: "mode",
  surface: "auto",
  size: "medium",
  text: "full",
});

/** Whether a field of the look changes anything with the others as they are: a waveform in colours
 *  of its own takes no `color`, and `minimal` shows no text. */
export function overlayStyleUses(style: OverlayStyle, field: keyof OverlayStyle): boolean {
  if (field === "color") return !OVERLAY_FIXED_WAVES.includes(style.wave);
  return field !== "text" || style.layout !== "minimal";
}

/** The largest share of an `OverlayPosition` (`voltip_core::OVERLAY_POSITION_MAX`): the right or
 *  bottom edge. */
export const OVERLAY_POSITION_MAX = 10_000;
/** Where the user dragged the pill (`voltip_core::OverlayPosition`, docs/dictation.md §38): the
 *  window's top-left corner as a share of the room its monitor's work area leaves around it. */
export const overlayPositionSchema = z.object({
  monitor: z.string().optional(),
  x: z.number().int().min(0).max(OVERLAY_POSITION_MAX),
  y: z.number().int().min(0).max(OVERLAY_POSITION_MAX),
});
export type OverlayPosition = z.infer<typeof overlayPositionSchema>;

/** The phases of one drag of the pill (`overlay_drag`, docs/dictation.md §38). */
export const OVERLAY_DRAG_PHASES = ["start", "move", "end"] as const;
export type OverlayDragPhase = (typeof OVERLAY_DRAG_PHASES)[number];

/** The pill's window in logical pixels: its width, and the heights it can have (docs/dictation.md
 *  §39.10), which are the pill alone and the tallest panel over or under it. */
export const OVERLAY_WIDTH = 480;
export const OVERLAY_HEIGHT = 64;
export const OVERLAY_MAX_HEIGHT = 460;

/** The height of the pill's window and the side of the pill it reaches to (§39.10): `up` leaves the
 *  pill at the window's bottom edge, `down` at its top. The answer of `overlay_resize`, and what the
 *  shell sends the pill's page (`voltip://overlay-extent`) when it changes either by itself. */
export const overlayExtentSchema = z.object({
  height: z.number().int().min(OVERLAY_HEIGHT).max(OVERLAY_MAX_HEIGHT),
  grows: z.enum(["up", "down"]),
});
export type OverlayExtent = z.infer<typeof overlayExtentSchema>;

/** A part of the pill's page that takes clicks (§39.10), in device pixels from its top-left. A click
 *  anywhere else in the window goes to what is behind it. */
export const overlayAreaSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type OverlayArea = z.infer<typeof overlayAreaSchema>;

/** The lone-key trigger's keys (`voltip_platform::solo_key::SoloKey`, docs/dictation.md §13.1), in
 *  the order the settings page lists them. `fn` exists only on macOS. */
export const SOLO_KEYS = [
  "right_ctrl",
  "right_alt",
  "right_shift",
  "right_meta",
  "fn",
  "mouse_middle",
  "mouse_back",
  "mouse_forward",
] as const;
export const soloKeySchema = z.enum(SOLO_KEYS);
export type SoloKey = z.infer<typeof soloKeySchema>;

/** The second key pressed while the lone key is held (`voltip_platform::solo_key::SoloCombo`,
 *  docs/dictation.md §13.1, §39.4): it makes the take a translation or a question. In the order
 *  the settings page lists them. */
export const SOLO_COMBOS = [
  "space",
  "left_shift",
  "right_shift",
  "right_ctrl",
  "comma",
  "period",
  "slash",
] as const;
export const soloComboSchema = z.enum(SOLO_COMBOS);
export type SoloCombo = z.infer<typeof soloComboSchema>;

/** Why the lone key's input hook is gone while the shell brings it back
 *  (`voltip_platform::solo_key::SoloLoss`, docs/dictation.md §29): Windows refused the hook, macOS
 *  the event tap (Accessibility), or the X server connection went away. */
export const SOLO_LOSSES = ["hook", "accessibility", "display"] as const;
export const soloLossSchema = z.enum(SOLO_LOSSES);
export type SoloLoss = z.infer<typeof soloLossSchema>;

// ---- the local speech service (docs/dictation.md §23.6; `voltip_core::ServeSettings`) -------

/** `voltip_core::serve::DEFAULT_PORT`. */
export const DEFAULT_SERVE_PORT = 47840;
/** `voltip_core::MIN_SERVE_PORT`: the lowest port `settings_set_serve` accepts. */
export const MIN_SERVE_PORT = 1024;
/** `Settings.serve`: whether the app serves other programs on this computer, on which port, and
 *  the preset and scene of their `voltip` requests (absent = the engines' preset, no scene). */
export const serveSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(1).max(65_535).default(DEFAULT_SERVE_PORT),
  preset: presetIdSchema.optional(),
  scene: z.string().optional(),
});
export type ServeSettings = z.infer<typeof serveSettingsSchema>;
export const defaultServeSettings = (): ServeSettings => ({
  enabled: false,
  port: DEFAULT_SERVE_PORT,
});

/** `voltip_core::ui::ServePhase`. */
export const SERVE_PHASES = ["off", "starting", "running", "failed"] as const;
export const servePhaseSchema = z.enum(SERVE_PHASES);
export type ServePhase = z.infer<typeof servePhaseSchema>;
/** `UiState.serve`: whether this app can host the service, and what it is doing. */
export const serveStatusSchema = z.object({
  available: z.boolean(),
  phase: servePhaseSchema,
  /** What a client sets as its base URL while running (`http://127.0.0.1:<port>/v1`). */
  address: z.string().optional(),
  /** Why it is not running although switched on (the port is taken). */
  error: z.string().optional(),
});
export type ServeStatus = z.infer<typeof serveStatusSchema>;

// ---- the local MCP service (docs/dictation.md §25; `voltip_core::mcp`) -----------------------

/** `voltip_core::mcp::DEFAULT_PORT` (the local speech service's is 47840). */
export const DEFAULT_MCP_PORT = 47841;
/** What the AI tools may read; each level includes the ones before it (`McpRead`). */
export const MCP_READS = ["rules", "summary", "full"] as const;
export const mcpReadSchema = z.enum(MCP_READS);
export type McpRead = z.infer<typeof mcpReadSchema>;
/** How far back the full history reaches (`HistoryRange`, only with `full`). */
export const MCP_HISTORY_RANGES = ["last_7_days", "last_30_days", "all"] as const;
export const mcpHistoryRangeSchema = z.enum(MCP_HISTORY_RANGES);
export type McpHistoryRange = z.infer<typeof mcpHistoryRangeSchema>;
/** What the AI tools may change; each level includes the ones before it (`McpWrite`). */
export const MCP_WRITES = ["read_only", "dictionary", "enable_rules"] as const;
export const mcpWriteSchema = z.enum(MCP_WRITES);
export type McpWrite = z.infer<typeof mcpWriteSchema>;
/** `Settings.mcp`: off by default, on its own port; the correction summary may be read, the
 *  dictionary changed and rules created that wait for the user's approval. */
export const mcpSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(0).max(65_535).default(DEFAULT_MCP_PORT),
  read: mcpReadSchema.default("summary"),
  history_range: mcpHistoryRangeSchema.default("last_30_days"),
  write: mcpWriteSchema.default("dictionary"),
});
export type McpSettings = z.infer<typeof mcpSettingsSchema>;
export const defaultMcpSettings = (): McpSettings => ({
  enabled: false,
  port: DEFAULT_MCP_PORT,
  read: "summary",
  history_range: "last_30_days",
  write: "dictionary",
});
/** What a client did (`McpAction`): the first seven read, the rest write. */
export const MCP_ACTIONS = [
  "list_dictionary",
  "list_rules",
  "preview",
  "backtest",
  "read_summary",
  "search_history",
  "read_entry",
  "add_entry",
  "merge_entry",
  "update_entry",
  "add_rule",
  "update_rule",
] as const;
export const mcpActionSchema = z.enum(MCP_ACTIONS);
export type McpAction = z.infer<typeof mcpActionSchema>;
/** The actions that change the dictionary or the rules (`McpAction::writes`). */
export const MCP_WRITE_ACTIONS: readonly McpAction[] = [
  "add_entry",
  "merge_entry",
  "update_entry",
  "add_rule",
  "update_rule",
];
/** One line of the recent activity: names and counts only, never a text of the history. */
export const mcpActivitySchema = z.object({
  id: z.string(),
  at_ms: z.number().nonnegative(),
  client: z.string(),
  action: mcpActionSchema,
  /** The entry's spelling or the rule's name. */
  subject: z.string().optional(),
  count: z.number().int().nonnegative().optional(),
  range: mcpHistoryRangeSchema.optional(),
  /** The rule it wrote waits for the user's approval. */
  pending: z.boolean().default(false),
  undoable: z.boolean().default(false),
  undone: z.boolean().default(false),
});
export type McpActivity = z.infer<typeof mcpActivitySchema>;
/** A client heard from since the service started. */
export const mcpClientSchema = z.object({
  name: z.string(),
  last_seen_ms: z.number().nonnegative(),
});
export type McpClient = z.infer<typeof mcpClientSchema>;
/** `UiState.mcp`: whether this app can host the service, what it is doing (the local speech
 *  service's phases), who used it and the recent activity, newest first. */
export const mcpStatusSchema = z.object({
  available: z.boolean(),
  phase: servePhaseSchema,
  /** What a client connects to while running (`http://127.0.0.1:<port>/mcp`). */
  address: z.string().optional(),
  error: z.string().optional(),
  clients: z.array(mcpClientSchema).default(() => []),
  activity: z.array(mcpActivitySchema).default(() => []),
});
export type McpStatus = z.infer<typeof mcpStatusSchema>;
export const emptyMcpStatus = (): McpStatus => ({
  available: false,
  phase: "off",
  clients: [],
  activity: [],
});
/** The AI tools 接入 shows a command for (`SetupClient`). */
export const MCP_SETUP_CLIENTS = ["claude_code", "codex"] as const;
export const mcpSetupClientSchema = z.enum(MCP_SETUP_CLIENTS);
export type McpSetupClient = z.infer<typeof mcpSetupClientSchema>;

// ---- the proxy (docs/dictation.md §24; `voltip_core::ProxySettings`) -------------------------

/** `voltip_core::ProxyMode`: follow the system, none, or the proxy the user set. */
export const PROXY_MODES = ["system", "off", "manual"] as const;
export const proxyModeSchema = z.enum(PROXY_MODES);
export type ProxyMode = z.infer<typeof proxyModeSchema>;
/** `voltip_net::PROXY_SCHEMES`: the kinds of proxy the user can set. */
export const PROXY_SCHEMES = ["http", "socks5", "socks5h"] as const;
/** `voltip_net::MAX_NO_PROXY_BYTES`, `MAX_USERNAME_BYTES`, `MAX_PASSWORD_BYTES` (the user name
 *  and password fit SOCKS5's sign-in, one length byte each). */
export const MAX_NO_PROXY_BYTES = 4096;
export const MAX_PROXY_USERNAME_BYTES = 255;
export const MAX_PROXY_PASSWORD_BYTES = 255;
/** `Settings.proxy`: the mode, and the manual proxy's address, user name and the hosts that go
 *  direct, kept in the other modes too. Its password is in the keychain
 *  (`UiState.network.proxy_password`). */
export const proxySettingsSchema = z.object({
  mode: proxyModeSchema.default("system"),
  server: z.string().nullable().default(null),
  username: z.string().nullable().default(null),
  no_proxy: z.string().default(""),
});
export type ProxySettings = z.infer<typeof proxySettingsSchema>;
export const defaultProxySettings = (): ProxySettings => ({
  mode: "system",
  server: null,
  username: null,
  no_proxy: "",
});
/** `UiState.network`: whether the manual proxy's password is saved, and the proxy following the
 *  system means now for `https://` (`scheme://host:port`; absent = the system sets none). */
export const networkStatusSchema = z.object({
  proxy_password: z.boolean().default(false),
  system_proxy: z.string().optional(),
});
export type NetworkStatus = z.infer<typeof networkStatusSchema>;

// ---- the home take (docs/dictation.md §36; `voltip_core::home`) --------------------------------

/** `Settings.home`: the user's Home Assistant — its address (`http(s)://host[:port]`, plain http
 *  only on the local network) and the Assist pipeline's id (absent: Home Assistant's preferred
 *  one). Both absent while none is set up. The token is in the keychain (`UiState.home`). */
export const homeSettingsSchema = z.object({
  url: z.string().optional(),
  pipeline: z.string().optional(),
});
export type HomeSettings = z.infer<typeof homeSettingsSchema>;
/** `voltip_core::home::MAX_HOME_PIPELINE_CHARS`, `MAX_HOME_TOKEN_BYTES`. */
export const MAX_HOME_PIPELINE_CHARS = 64;
export const MAX_HOME_TOKEN_BYTES = 4096;
/** `voltip_core::home::HomeFailure`: why a request to Home Assistant failed, by kind. */
export const HOME_FAILURES = [
  "unreachable",
  "timeout",
  "tls",
  "not_home_assistant",
  "auth",
  "pipeline_not_found",
  "protocol",
] as const;
export const homeFailureSchema = z.enum(HOME_FAILURES);
export type HomeFailure = z.infer<typeof homeFailureSchema>;
/** `UiState.home` (`voltip_core::ui::HomeStatus`): whether the token is saved (never the token),
 *  how many names the last sync that worked put into the home term pack and when, and why the
 *  last sync failed. */
export const homeStatusSchema = z.object({
  token_saved: z.boolean().default(false),
  names_count: z.number().int().nonnegative().default(0),
  synced_at_ms: z.number().nonnegative().optional(),
  error: homeFailureSchema.optional(),
});
export type HomeStatus = z.infer<typeof homeStatusSchema>;
export const emptyHomeStatus = (): HomeStatus => ({ token_saved: false, names_count: 0 });
/** `voltip_core::home::HomeProbeFailure`: why 测试连接 did not reach Home Assistant — what was
 *  wrong before any request went out, or how the request failed (the kinds of `HOME_FAILURES`). */
export const HOME_PROBE_FAILURES = [
  "unsupported",
  "url_missing",
  "invalid_url",
  "plain_http",
  "invalid_pipeline",
  "token_missing",
  "invalid_token",
  ...HOME_FAILURES,
] as const;
export const homeProbeFailureSchema = z.enum(HOME_PROBE_FAILURES);
export type HomeProbeFailure = z.infer<typeof homeProbeFailureSchema>;
/** `UiEvent::HomeProbe` without its tag: the answer to one `home_probe`, flat on the wire like
 *  `probeReportSchema` (`result: ok` with the version and `latency_ms`, or `result: failed` with
 *  `reason` and what the client saw). */
export const homeProbeReportSchema = z.object({
  result: z.enum(["ok", "failed"]),
  version: z.string().optional(),
  latency_ms: z.number().int().nonnegative().optional(),
  reason: homeProbeFailureSchema.optional(),
  detail: z.string().optional(),
});
export type HomeProbeReport = z.infer<typeof homeProbeReportSchema>;
/** Something a command acted on, as Home Assistant names it in its answer (`HomeTarget`). */
export const homeTargetSchema = z.object({
  name: z.string(),
  kind: z.string(),
  id: z.string().optional(),
});
export type HomeTarget = z.infer<typeof homeTargetSchema>;
/** What kind of answer Home Assistant gave (`HomeAnswerKind`, tagged by `type`): it did what the
 *  command asked, answered a question, did not handle the command (with its own code), or a kind
 *  the core does not know. */
export const homeAnswerKindSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("action_done") }),
  z.object({ type: z.literal("query_answer") }),
  z.object({ type: z.literal("error"), code: z.string().default("") }),
  z.object({ type: z.literal("unknown") }),
]);
export type HomeAnswerKind = z.infer<typeof homeAnswerKindSchema>;
/** Home Assistant's answer to a home take's command (`HomeAnswer`): its sentence (absent when it
 *  said nothing), what the command acted on and what it could not, and whether it expects an
 *  answer (the next press of the home key gives it). */
export const homeAnswerSchema = z.object({
  kind: homeAnswerKindSchema,
  speech: z.string().optional(),
  success: z.array(homeTargetSchema).default(() => []),
  failed: z.array(homeTargetSchema).default(() => []),
  continue_conversation: z.boolean().default(false),
});
export type HomeAnswer = z.infer<typeof homeAnswerSchema>;

/** `voltip_core::MAX_TRANSLATE_TARGETS`: the most languages `translate_targets` holds. */
export const MAX_TRANSLATE_TARGETS = 8;
/** `voltip_core::DEFAULT_TRANSLATE_TARGET`. */
export const DEFAULT_TRANSLATE_TARGET = "en";
export const defaultTranslateTargets = (): string[] => [DEFAULT_TRANSLATE_TARGET, "zh"];

/** How the phone's talk button records (`voltip_core::PhoneTalkMode`, docs/dictation.md §20.11). */
export const PHONE_TALK_MODES = ["hold", "tap"] as const;
export type PhoneTalkMode = (typeof PHONE_TALK_MODES)[number];

export const settingsSchema = z.object({
  schema: z.literal(1),
  theme: themeIdSchema,
  follow_system_theme: z.boolean(),
  /** What 跟随系统 switches between; left out by the core while it is 澄空 and 夜空. */
  system_theme_pair: systemThemePairSchema.default("glass"),
  relay_url: z.string().optional(),
  relay_enabled: z.boolean(),
  /** Global dictation hotkey in display form (`Ctrl+Alt+Space`), validated by the core. */
  hotkey: z.string(),
  engines: engineSettingsSchema.default(defaultEngineSettings),
  locale: localeSettingSchema.default("system"),
  /** Check for updates on launch (and install silently when the build has an update source). */
  auto_update: z.boolean().default(false),
  /** Activation (docs/dictation.md §13). All three are `#[serde(default)]` on the Rust side and
   *  always serialised, so an older `settings.json` or core reads as hold / 300 / 0. */
  activation: activationSchema.default("hold"),
  /** `hold_or_toggle`: a release before this many ms of holding locks the take. */
  hold_threshold_ms: z.number().int().nonnegative().default(DEFAULT_HOLD_THRESHOLD_MS),
  /** Keep recording this long after the stop edge (0 = stop at once). */
  extra_recording_ms: z.number().int().nonnegative().default(0),
  /** docs/dictation.md §18.5; an older `settings.json` or core reads as app name on, title off. */
  context_sharing: contextSharingSchema.default(defaultContextSharing),
  /** Voice edit (docs/dictation.md §19): the chord that rewrites the selected text by a spoken
   *  instruction; `null` = off. Always serialised; an older `settings.json` reads as the default. */
  edit_hotkey: z.string().nullable().default(DEFAULT_EDIT_HOTKEY),
  /** The lone-key trigger (docs/dictation.md §13.1), next to `hotkey`; `null` = off. Always
   *  serialised; an older `settings.json` or core reads as off. */
  solo_key: soloKeySchema.nullable().default(null),
  /** 复制上一条结果 (docs/dictation.md §28, user decision D12): a chord that puts the newest result
   *  on the clipboard; absent = none (Rust omits it). */
  copy_last_hotkey: z.string().nullable().optional(),
  /** 从选中文字学习 (docs/dictation.md §35): its chord, or none (absent, the default). */
  learn_hotkey: z.string().nullable().optional(),
  /** The home key (docs/dictation.md §36): its chord, or none (absent, the default). */
  home_hotkey: z.string().nullable().optional(),
  /** The chords of the translation and of the assistant (docs/dictation.md §39.4), or none (absent). */
  translate_hotkey: z.string().nullable().optional(),
  ask_hotkey: z.string().nullable().optional(),
  /** The second keys next to `solo_key` that make a take a translation or one for the assistant (§13.1,
   *  §39.4); absent = none. */
  translate_combo: soloComboSchema.nullable().optional(),
  ask_combo: soloComboSchema.nullable().optional(),
  /** The chord and the second key that translate the selected text (docs/dictation.md §39.11), or
   *  none (absent). */
  translate_selection_hotkey: z.string().nullable().optional(),
  translate_selection_combo: soloComboSchema.nullable().optional(),
  /** The translation and the assistant had keys before, so the core gives them none by itself again
   *  (§39.5); it leaves this out while false. */
  mode_keys_given: z.boolean().optional(),
  /** An update gave this install the lone key or the keys that join it, and the notice of it has not
   *  been closed (§39.5); the core leaves it out while false. */
  keys_notice: z.boolean().optional(),
  /** The languages a translation can be written in, in the user's order, and the one in use, one
   *  of them (docs/dictation.md §39.2); an older core reads as English and Chinese. */
  translate_targets: z.array(z.string()).default(defaultTranslateTargets),
  translate_target: z.string().default(DEFAULT_TRANSLATE_TARGET),
  /** Keep a pairing open on this desktop until turned off (docs/pairing.md 「常开配对」); off by
   *  default and in an older `settings.json`. */
  pairing_always_on: z.boolean().default(false),
  /** The scene a take runs with where no foreground probe picks one (the phone's talk card, user
   *  decision 2026-10-01); absent = no scene. */
  pinned_scene: z.string().optional(),
  /** How the phone's talk button records (docs/dictation.md §20.11, user request 2026-10-13):
   *  held for the take, or tapped to start and again to stop. An older core reads as `hold`. */
  phone_talk: z.enum(PHONE_TALK_MODES).default("hold"),
  history: historySettingsSchema.default(() => ({
    enabled: true,
    keep: 20_000,
  })),
  /** docs/dictation.md §26; an older `settings.json` or core reads as on, 20, 200 MB. */
  audio_cache: audioCacheSettingsSchema.default(defaultAudioCacheSettings),
  /** docs/dictation.md §4.6.1; an older `settings.json` or core reads as weekly, default folder. */
  backup: backupSettingsSchema.default(defaultBackupSettings),
  overlay: overlayPlacementSchema.default("bottom"),
  /** docs/dictation.md §38: where the user dragged the pill. Absent when it was not dragged, or the
   *  placement was chosen since; an older `settings.json` or core has none. */
  overlay_position: overlayPositionSchema.optional(),
  /** docs/dictation.md §39.6: what the pill looks like; absent = the default look. */
  overlay_style: overlayStyleSchema.optional(),
  /** The microphone takes record from: an `audio_devices` id, or `null` for the system default.
   *  Always serialised; an older `settings.json` or core reads as the default. */
  microphone: z.string().nullable().default(null),
  /** docs/dictation.md §22; an older `settings.json` or core reads as the microphone, 10 minutes. */
  recording: recordingSettingsSchema.default(defaultRecordingSettings),
  /** docs/dictation.md §23.6; an older `settings.json` or core reads as off on the default port. */
  serve: serveSettingsSchema.default(defaultServeSettings),
  /** docs/dictation.md §24; an older `settings.json` or core reads as following the system. */
  proxy: proxySettingsSchema.default(defaultProxySettings),
  /** docs/dictation.md §25; an older `settings.json` or core reads as off on the default port. */
  mcp: mcpSettingsSchema.default(defaultMcpSettings),
  /** docs/dictation.md §36; an older `settings.json` or core reads as no Home Assistant set up. */
  home: homeSettingsSchema.default(() => ({})),
  /** The user closed the notice that the built-in clean-up stopped (docs/dictation.md §3.19); the
   *  core leaves it out while false. */
  refine_retired_seen: z.boolean().optional(),
  /** How far the user has been reminded that the built-in clean-up closes (docs/dictation.md
   *  §3.19); the core leaves it out while `unseen`. */
  refine_reminder: refineReminderSchema.optional(),
  /** The setup guide opens by itself at this start (docs/dictation.md §15.1): a new install's, until
   *  the guide is left (`setup_guide_close`); the core leaves it out while false. */
  setup_guide_pending: z.boolean().optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

/** `voltip_core::DEFAULT_HOTKEY`. */
export const DEFAULT_HOTKEY = "Ctrl+Alt+Space";

// ---- dictation pipeline (docs/dictation.md §2–§4) ------------------------------------------

/** Where the text went: `Ctrl+V` into the front app, or only onto the clipboard. */
export const viaSchema = z.enum(["paste", "clipboard"]);
export type Via = z.infer<typeof viaSchema>;

/** `finalizing` (docs/dictation.md §12): a streaming mode waiting for the recogniser's final text.
 *  `commanding` (§36): a home take's command is with Home Assistant, waiting for its answer. */
export const PROCESSING_STAGES = [
  "transcribing",
  "finalizing",
  "refining",
  "inserting",
  "commanding",
] as const;
export const processingStageSchema = z.enum(PROCESSING_STAGES);
export type ProcessingStage = z.infer<typeof processingStageSchema>;

/** `voltip_core::dictation::FailureCode`: which stage of the pipeline failed. The five voice-edit
 *  codes (docs/dictation.md §19.4): nothing selected, a selection over the built-in limit,
 *  the selection could not be read, no LLM configured, a terminal in front (the copy chord would
 *  interrupt it, §19.2). The two home-take codes (§36): no Home Assistant is set up, so the
 *  microphone never opened, and the request to Home Assistant failed. `quota`: the model's quota
 *  is used up and no fallback model had any left (§3.5). `translate_unavailable` and
 *  `ask_unavailable` (§39): no AI service is configured, so the microphone never opened;
 *  `translate`: what was said could not be translated, and it is in `text`. */
export const DICTATION_FAILURE_CODES = [
  "no_speech",
  "audio",
  "asr",
  "refine",
  "inject",
  "no_selection",
  "selection_too_long",
  "selection",
  "edit_unavailable",
  "edit_in_terminal",
  "home_unavailable",
  "home",
  "quota",
  "translate_unavailable",
  "translate",
  "ask_unavailable",
  "unknown",
] as const;
export const dictationFailureCodeSchema = z.enum(DICTATION_FAILURE_CODES);
export type DictationFailureCode = z.infer<typeof dictationFailureCodeSchema>;

/** `voltip_core::SwitchRefusal` (docs/dictation.md §39.4): why the recording take could not become
 *  a dictation, a translation or a question; it goes on as it was. */
export const SWITCH_REFUSALS = [
  "not_listening",
  "other_kind",
  "phone",
  "long",
  "typed",
  "translate_unavailable",
  "ask_unavailable",
] as const;
export const switchRefusalSchema = z.enum(SWITCH_REFUSALS);
export type SwitchRefusal = z.infer<typeof switchRefusalSchema>;

/** Why a requested clean-up's text was not used (`voltip_core::RefineFailure`, docs/dictation.md
 *  §3.6): `rate_limited` the service had too many requests, `quota` its quota is used up (no
 *  fallback model had any left), `unconfigured` no service is set up, `too_long` a long take past
 *  2000 characters, `empty` the service answered with nothing, `truncated` the answer stopped at
 *  the model's output limit (§3.12), `closed` the built-in service has closed (§3.19; the takes
 *  after this one say `unconfigured`), `failed` anything else. */
export const REFINE_FAILURES = [
  "rate_limited",
  "quota",
  "unconfigured",
  "too_long",
  "empty",
  "truncated",
  "closed",
  "failed",
] as const;
export const refineFailureSchema = z.enum(REFINE_FAILURES);
export type RefineFailure = z.infer<typeof refineFailureSchema>;

/** The built-in clean-up service turned a take down for want of capacity (§3.6): the interface
 *  suggests a provider of the user's own (`voltip_core::ui::RefineNotice`). */
export const refineNoticeSchema = z.object({
  failure: refineFailureSchema,
  at_ms: z.number().nonnegative(),
});
export type RefineNotice = z.infer<typeof refineNoticeSchema>;

/** The built-in clean-up stopped while the takes are set to it (docs/dictation.md §3.19): the
 *  interface asks for a provider of the user's own (`voltip_core::ui::RefineRetired`). */
export const refineRetiredSchema = z.object({
  /** The enabled scenes that switch the clean-up on by themselves: they ask for it even with the
   *  global switch off. */
  scenes: z.number().int().nonnegative(),
});
export type RefineRetired = z.infer<typeof refineRetiredSchema>;

/** The built-in clean-up closes on a day known in advance and still answers (docs/dictation.md
 *  §3.19, `voltip_core::ui::RefineClosing`). */
export const refineClosingSchema = z.object({
  /** `YYYY-MM-DD`, from 0:00 Beijing time. */
  closes_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The day has come and the service still answers. The core says so; a page compares no dates. */
  due: z.boolean(),
  /** How to remind this user: the dialog once, then the home page's card. Absent: not at all (a
   *  service of their own, a closed card). */
  reminder: z.enum(["dialog", "card"]).optional(),
});
export type RefineClosing = z.infer<typeof refineClosingSchema>;

/** When the app invites the user to star the project (docs/dictation.md §40,
 *  `voltip_core::prompts::StarMoment`): a new install's third successful take (a toast), a while of
 *  use (a small dialog with the figures), an hour saved (a toast). */
export const STAR_MOMENTS = ["first_success", "long_use", "saved_hour"] as const;
export const starMomentSchema = z.enum(STAR_MOMENTS);
export type StarMoment = z.infer<typeof starMomentSchema>;

/** The automatic prompts as `prompt_shown` names them (`voltip_core::prompts::PromptKind`). */
export const promptKindSchema = z.enum(["whats_new", "star", "wechat"]);
export type PromptKind = z.infer<typeof promptKindSchema>;

/** What's new is due: every version after `since` up to `running` (`voltip_core::prompts::WhatsNewDue`).
 *  Which of them have anything for this platform is the interface's to work out
 *  (`whats-new/`); one with nothing is reported as `prompt_shown { kind: "whats_new", silent: true }`. */
export const whatsNewDueSchema = z.object({
  since: z.string(),
  running: z.string(),
});
export type WhatsNewDue = z.infer<typeof whatsNewDueSchema>;

/** The figures of the Star dialog (`voltip_core::prompts::PromptStats`): local days with a
 *  successful take, successful takes, and the time they saved (spoken × 1.9). */
export const promptStatsSchema = z.object({
  days: z.number().int().nonnegative(),
  takes: z.number().int().nonnegative(),
  saved_ms: z.number().int().nonnegative(),
});
export type PromptStats = z.infer<typeof promptStatsSchema>;

/** `UiState.prompts` (docs/dictation.md §40, `voltip_core::prompts::PromptsView`): which automatic
 *  prompt is due now, as the core's rules have it (one a day, the caps and gaps of each). The
 *  interface adds whether the moment suits one (no take under way, nothing else open, a Chinese
 *  interface for the account's card) and shows the first due of what's new, Star, account. */
export const promptsViewSchema = z.object({
  whats_new: whatsNewDueSchema.optional(),
  star: starMomentSchema.optional(),
  wechat: z.boolean().default(false),
  stats: promptStatsSchema.default({ days: 0, takes: 0, saved_ms: 0 }),
  /** The project's page for a Star was opened (关于与更新 thanks instead of asking). */
  star_opened: z.boolean().default(false),
  /** The user said they follow the official account. */
  wechat_followed: z.boolean().default(false),
});
export type PromptsView = z.infer<typeof promptsViewSchema>;

/** The built-in service's usage (docs/dictation.md §27, `voltip_core::usage`). */
export const quotaModeSchema = z.enum(["count", "limit"]);
export type QuotaMode = z.infer<typeof quotaModeSchema>;
export const quotaBasisSchema = z.enum(["device", "ip"]);
export type QuotaBasis = z.infer<typeof quotaBasisSchema>;

/** The built-in service's account of this device's day (`QuotaReport`): seconds of recognised audio
 *  and clean-ups, each with its limit (`null`: none, the counting period). */
export const quotaReportSchema = z.object({
  mode: quotaModeSchema,
  basis: quotaBasisSchema,
  /** `YYYY-MM-DD`, Beijing time. */
  day: z.string(),
  /** When the day's use starts again from zero, Unix seconds. */
  reset_at: z.number().nonnegative(),
  asr: z.object({
    used_seconds: z.number().nonnegative(),
    limit_seconds: z.number().nonnegative().nullable(),
  }),
  refine: z.object({ used: z.number().nonnegative(), limit: z.number().nonnegative().nullable() }),
});
export type QuotaReport = z.infer<typeof quotaReportSchema>;

export const usagePurposeSchema = z.enum(["take", "preview", "refine", "edit", "ask"]);
export type UsagePurpose = z.infer<typeof usagePurposeSchema>;

/** Where a take came from (`UsageOrigin`). */
export const usageOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("this_device") }),
  z.object({ kind: z.literal("phone"), name: z.string() }),
  z.object({ kind: z.literal("retake") }),
  z.object({ kind: z.literal("serve") }),
  /** An imported audio or video file (docs/dictation.md §31). */
  z.object({ kind: z.literal("import") }),
]);
export type UsageOrigin = z.infer<typeof usageOriginSchema>;

export const usageNoticeSchema = z.enum(["asr_near", "asr_out", "refine_near", "refine_out"]);
export type UsageNotice = z.infer<typeof usageNoticeSchema>;

/** One provider's use of one model on this device (`ProviderUse`): seconds of audio, or requests. */
export const providerUseSchema = z.object({
  provider: providerIdSchema,
  service: serviceKindSchema,
  model: z.string().optional(),
  amount: z.number().nonnegative(),
});
export type ProviderUse = z.infer<typeof providerUseSchema>;

/** `UiState.usage`: the service's report of today and this device's record. */
export const usageViewSchema = z.object({
  /** The build carries the built-in service: the usage card and page are there. */
  builtin: z.boolean().default(false),
  /** The build carries the built-in clean-up as well (docs/dictation.md §3.19): without it the
   *  clean-up's share of the day is nothing to show. */
  builtin_refine: z.boolean().default(false),
  quota: quotaReportSchema.optional(),
  /** When `quota` was reported, Unix milliseconds. */
  reported_at: z.number().nonnegative().optional(),
  /** The service could not be asked for a minute: `quota` is the last known. */
  unavailable: z.boolean().default(false),
  /** The last 7 days, oldest first, today last (this device's built-in use). */
  days: z
    .array(
      z.object({
        day: z.string(),
        asr_seconds: z.number().nonnegative(),
        refine: z.number().nonnegative(),
      }),
    )
    .default(() => []),
  /** Today's built-in recognition by origin, most first. */
  asr_origins: z
    .array(z.object({ origin: usageOriginSchema, seconds: z.number().nonnegative() }))
    .default(() => []),
  /** Today's built-in clean-up by purpose. */
  refine_purposes: z
    .array(z.object({ purpose: usagePurposeSchema, count: z.number().nonnegative() }))
    .default(() => []),
  /** This month's other providers on this device: seconds of audio, or requests. */
  others: z.array(providerUseSchema).default(() => []),
  /** Today's other providers on this device (the usage card without the built-in service). */
  others_today: z.array(providerUseSchema).default(() => []),
  /** The notices closed today. */
  dismissed: z.array(usageNoticeSchema).default(() => []),
});
export type UsageView = z.infer<typeof usageViewSchema>;
export const emptyUsageView = (): UsageView => usageViewSchema.parse({});

/** One sentence the streaming recogniser closed at an endpoint (`voltip_core::dictation::Segment`),
 *  with stream timestamps in milliseconds. */
export const liveSegmentSchema = z.object({
  text: z.string(),
  /** An imported file's segment polished on its own (docs/dictation.md §31): what its subtitles
   *  may carry in the same time. Absent everywhere else. */
  refined: z.string().optional(),
  start_ms: z.number().nonnegative(),
  end_ms: z.number().nonnegative(),
});
export type LiveSegment = z.infer<typeof liveSegmentSchema>;

/** The live preview while listening (`voltip_core::dictation::LiveText`, docs/dictation.md §11):
 *  `committed` sentences in the normal colour, `current` dimmed; `degraded` says the preview
 *  stopped following the audio (a whole take's final text is unaffected; see `streaming`). Every
 *  field is `#[serde(default)]`. */
export const liveTextSchema = z.object({
  committed: z.array(liveSegmentSchema).default(() => []),
  current: z.string().default(""),
  degraded: z.string().optional(),
  /** `live_inject` (§12): how many committed sentences were already pasted into the front app. */
  injected: z.number().int().nonnegative().default(0),
  /** Whose words these are (docs/dictation.md §11.10): the pill's tag names it. Absent from a
   *  core that did not say. */
  source: liveSourceSchema.optional(),
  /** The service that gave them (the one standing in, if one does, §3.5), for `cloud` and
   *  `stream`; absent for the local model. */
  provider: providerIdSchema.optional(),
  /** The take runs in a streaming output mode (§12) and these words are its text: the pill shows
   *  the live session that writes it, or that session failed unseen (§11.10). So `degraded` means
   *  the rest is recognised whole after the release, not that only the preview stopped. False
   *  for the local model's words next to a hidden text session: a preview only. Omitted when
   *  false. */
  streaming: z.boolean().default(false),
  /** `live_inject` (§12, §14.3): another window came to the front; the sentences from then on are
   *  copied when the take ends instead of typed. Sent on its own, with no words, when the pill has
   *  none. Omitted when false. */
  switched: z.boolean().default(false),
});
export type LiveText = z.infer<typeof liveTextSchema>;

/** `voltip_core::dictation::ClipboardCode`: why a requested paste left the text on the clipboard
 *  (docs/dictation.md §4.2; `target_changed`: another window came to the front, §14.3;
 *  `remote_denied`: the system did not allow the remote interaction GNOME asks for, §14.9;
 *  `remote_unavailable`: GNOME's remote-desktop portal could not be used for the paste, §14.9).
 *  The history explains each in a sentence. */
export const CLIPBOARD_CODES = [
  "no_permission",
  "no_tool",
  "no_display",
  "secure_input",
  "elevated_target",
  "too_long",
  "target_changed",
  "remote_denied",
  "remote_unavailable",
  "other",
] as const;
export const clipboardCodeSchema = z.enum(CLIPBOARD_CODES);
export type ClipboardCode = z.infer<typeof clipboardCodeSchema>;

// ---- insert check (docs/dictation.md §28) ------------------------------------------------------

/** `voltip_core::dictation::InsertCheck`: what the read of the focused field after a paste found —
 *  the text is there, the field is exactly as it was (the 未写入 card), or no telling. */
export const INSERT_CHECKS = ["written", "not_written", "unconfirmed"] as const;
export const insertCheckSchema = z.enum(INSERT_CHECKS);
export type InsertCheck = z.infer<typeof insertCheckSchema>;

/** When each step of a take happened (`voltip_core::TakeTiming`, docs/dictation.md §30.1), in
 *  milliseconds from `pressed_at` (Unix ms): the device open, its first audio, the live preview's
 *  first text, the release, then how long the microphone stayed open (`tail_ms`) and the
 *  recognition, the clean-up and the hand-over took, and when the result was there (`done_ms`).
 *  A home take (§36) has no hand-over: `home_ms` is how long Home Assistant took to answer. */
export const takeTimingSchema = z.object({
  pressed_at: z.number().nonnegative(),
  device_open_ms: z.number().nonnegative().optional(),
  first_audio_ms: z.number().nonnegative().optional(),
  first_text_ms: z.number().nonnegative().optional(),
  released_ms: z.number().nonnegative().optional(),
  tail_ms: z.number().nonnegative().default(0),
  asr_ms: z.number().nonnegative().default(0),
  refine_ms: z.number().nonnegative().optional(),
  insert_ms: z.number().nonnegative().default(0),
  home_ms: z.number().nonnegative().optional(),
  done_ms: z.number().nonnegative().default(0),
});
export type TakeTiming = z.infer<typeof takeTimingSchema>;

/** `voltip_core::dictation::DictationPhase` (`#[serde(tag = "phase")]`). `listening.ready` and
 *  `listening.locked` are `#[serde(default)]` (false = the device has not delivered samples yet /
 *  the take is not locked) and always on the wire; `live` and `processing.preview` are skip-if-none,
 *  so they are simply absent when there is no preview. `done.mode` and `cancelled.injected_chars`
 *  are `#[serde(default)]` too (a core from before §12 reads as a whole take with nothing pasted). */
export const dictationPhaseSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("idle") }),
  z.object({
    phase: z.literal("listening"),
    /** Re-taken when the device delivered its first samples, so the timer excludes the start-up. */
    started_at: z.number(),
    ready: z.boolean().default(false),
    live: liveTextSchema.optional(),
    /** `hold_or_toggle` (docs/dictation.md §13): a short press locked the take; the next press stops it. */
    locked: z.boolean().default(false),
  }),
  z.object({
    phase: z.literal("processing"),
    stage: processingStageSchema,
    started_at: z.number(),
    /** When the current `stage` began: the pill counts the step from here (user feedback
     *  2026-09-29). Absent or `0` from a core that did not send it; fall back to `started_at`. */
    stage_started_at: z.number().optional(),
    /** `committed + current` carried over from listening, shown until the final text arrives. */
    preview: z.string().optional(),
  }),
  z.object({
    phase: z.literal("done"),
    text: z.string(),
    raw_text: z.string(),
    chars: z.number().int().nonnegative(),
    via: viaSchema,
    refined: z.boolean(),
    duration_ms: z.number().nonnegative(),
    asr_ms: z.number().nonnegative(),
    refine_ms: z.number().nonnegative().optional(),
    refine_error: z.string().optional(),
    /** The kind of `refine_error` (§3.6); absent when the clean-up ran or none was asked for. */
    refine_failure: refineFailureSchema.optional(),
    /** Where the final text came from (§12); a streaming take that degraded reads `whole_take`
     *  here with the reason in `live_error`. */
    mode: outputModeSchema.default("whole_take"),
    /** The streaming sentences (the tail as the last one) in the streaming modes. */
    segments: z.array(liveSegmentSchema).optional(),
    /** Why the streaming path was abandoned or cut short, when a streaming mode was asked for. */
    live_error: z.string().optional(),
    /** Why a paste that was asked for left the text on the clipboard (§4.2; `target_changed`:
     *  another window came to the front, §14.3); absent for a paste or a clipboard-only take. */
    clipboard_code: clipboardCodeSchema.optional(),
    /** The insert check (§28); absent when no check ran (a copy, a fallback, `live_inject`, off). */
    check: insertCheckSchema.optional(),
    /** How long each step of the take took (§30.1); absent from a core that did not send it. */
    timing: takeTimingSchema.optional(),
    /** `live_inject` (§12, §14.3): what went to the clipboard after a window switch or a failed
     *  paste, when sentences before it were already typed. The result card pastes and copies this,
     *  not `text`, whose start is in the application already: without the separator in front
     *  after a window switch, with it after a failed paste (the same window, so a paste continues
     *  the typed text). Absent otherwise. */
    rest: z.string().optional(),
  }),
  /** A home take's answer (§36): the command as it went to Home Assistant (`text`, the
   *  dictionary's corrections applied) and as recognised (`raw_text`), and Home Assistant's
   *  answer. Nothing was typed or copied; no history entry was made. */
  z.object({
    phase: z.literal("answered"),
    text: z.string(),
    raw_text: z.string(),
    duration_ms: z.number().nonnegative(),
    asr_ms: z.number().nonnegative(),
    answer: homeAnswerSchema,
    timing: takeTimingSchema.optional(),
  }),
  /** A question's answer (§39.3): the question as it was sent and the answer in the Markdown the
   *  prompt allows; or the translation of a selection (§39.11), as it is, with the text it was made
   *  from. On screen until the user closes it or starts the next take. Nothing was typed or
   *  copied. */
  z.object({
    phase: z.literal("replied"),
    question: z.string(),
    text: z.string(),
    /** The answer stopped at the model's output limit; absent otherwise. */
    truncated: z.boolean().default(false),
    /** The text is the selection rewritten, which the words did not ask for, or translated: it
     *  takes the selection's place once the user says so. Absent otherwise. */
    replacement: z.boolean().default(false),
    /** The language a selection was translated into; absent for an answer. */
    language: z.string().optional(),
  }),
  z.object({
    phase: z.literal("failed"),
    message: z.string(),
    /** Which stage failed; the UI localises the code and falls back to `message`. */
    code: dictationFailureCodeSchema.optional(),
    text: z.string().optional(),
  }),
  z.object({
    phase: z.literal("cancelled"),
    /** `live_inject` (§12): characters already pasted before the cancel; they are not taken back. */
    injected_chars: z.number().int().nonnegative().default(0),
  }),
]);
export type DictationPhase = z.infer<typeof dictationPhaseSchema>;
export type DictationPhaseName = DictationPhase["phase"];

/** What a take is for (`voltip_core::TakeKind`, docs/dictation.md §19, §36, §39): dictating text,
 *  rewriting the text selected in the foreground application by a spoken instruction, a spoken
 *  command for the user's Home Assistant, dictating in one language and inserting another, asking a
 *  question, or translating the selected text with nothing said (§39.11). */
export const TAKE_KINDS = [
  "dictation",
  "edit",
  "home",
  "translate",
  "ask",
  "translate_selection",
] as const;
/** The kinds a take can turn into while it records (`TakeKind::SWITCHABLE`, §39.4), in the order
 *  the interface lists them. */
export const SWITCHABLE_TAKE_KINDS = [
  "dictation",
  "translate",
  "ask",
] as const satisfies readonly TakeKind[];
export const takeKindSchema = z.enum(TAKE_KINDS);
export type TakeKind = z.infer<typeof takeKindSchema>;

/** `voltip_core::MAX_EDIT_SELECTION_CHARS`: the built-in service refuses a longer selection. */
export const MAX_EDIT_SELECTION_CHARS = 2000;

// ---- scenes and context (docs/dictation.md §18) -----------------------------------------------

/** `voltip_core::scenes` limits: the core refuses a draft or a list past these. */
export const MAX_SCENES = 50;
export const MAX_SCENE_NAME_CHARS = 32;
export const MAX_SCENE_APPS = 20;
export const MAX_APP_ID_CHARS = 128;
export const MAX_TITLE_KEYWORDS = 10;
export const MAX_TITLE_KEYWORD_CHARS = 64;
export const MAX_SCENE_PROMPT_CHARS = 500;
export const MAX_LANGUAGE_CHARS = 16;
export const MAX_RECENT_APPS = 20;
/** The probe's app name and window title are cut to these (`…`) before anything uses them. */
export const MAX_CONTEXT_NAME_CHARS = 64;
export const MAX_CONTEXT_TITLE_CHARS = 200;
/** `SceneOverrides.language` meaning "no language hint for this take" (auto-detect). */
export const LANGUAGE_AUTO = "auto";
/** `SceneOverrides.output_language` meaning "this scene's takes keep the speaker's language"
 *  (`voltip_core::scenes::OUTPUT_LANGUAGE_SOURCE`, docs/dictation.md §21.7). */
export const OUTPUT_LANGUAGE_SOURCE = "source";

/** The built-in scene categories (`voltip_core::scenes::BuiltinScene`, docs/dictation.md §18.10),
 *  in the order the desktop's list appends them. A built-in scene's `name` is its category. */
export const BUILTIN_SCENES = [
  "coding",
  "office",
  "chat",
  "legal",
  "medical",
  "finance",
  "academic",
] as const;
export const builtinSceneSchema = z.enum(BUILTIN_SCENES);
export type BuiltinScene = z.infer<typeof builtinSceneSchema>;

/** A built-in scene's term pack (`scenes_builtin`), what 查看术语 lists. */
export const builtinSceneTermsSchema = z.object({
  id: builtinSceneSchema,
  terms: z.array(z.string()),
});
export type BuiltinSceneTerms = z.infer<typeof builtinSceneTermsSchema>;

/** Which applications (normalised ids) and, optionally, which window titles a scene applies to. */
export const sceneMatchSchema = z.object({
  apps: z.array(z.string()),
  title_contains: z.array(z.string()).default(() => []),
});
export type SceneMatch = z.infer<typeof sceneMatchSchema>;

export const MAX_DICTIONARIES = 32;
const dictionaryOrder = z
  .array(z.string())
  .max(MAX_DICTIONARIES)
  .refine((ids) => new Set(ids).size === ids.length);
/** What a scene changes for one take (`SceneOverrides`); absent / `null` follows the global
 *  setting. The core omits unset ones (`skip_serializing_if`); drafts may send `null`. */
export const sceneOverridesSchema = z.object({
  /** Empty or absent follows the default selection. The first book wins ties. */
  dictionary_ids: dictionaryOrder.optional(),
  refine_enabled: z.boolean().nullable().optional(),
  /** The preset of this scene's takes (docs/dictation.md §21). */
  refine_preset: presetIdSchema.nullable().optional(),
  output_mode: outputModeSchema.nullable().optional(),
  /** `auto` (no hint) or a language code (`zh`, `en`, `yue`). */
  language: z.string().nullable().optional(),
  chinese_script: chineseScriptSchema.nullable().optional(),
  /** Extra instruction for the LLM (≤ `MAX_SCENE_PROMPT_CHARS`, newlines allowed). */
  prompt: z.string().nullable().optional(),
  /** The language the clean-up writes this scene's takes in (docs/dictation.md §21.7): a language
   *  code, or `OUTPUT_LANGUAGE_SOURCE` to keep the speaker's language. */
  output_language: z.string().nullable().optional(),
});
export type SceneOverrides = z.infer<typeof sceneOverridesSchema>;

/** One scene (`voltip_core::scenes::Scene`, `UiState.scenes`, in matching order). */
export const sceneSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  match: sceneMatchSchema,
  overrides: sceneOverridesSchema.default(() => ({})),
  created_at_ms: z.number().nonnegative(),
  updated_at_ms: z.number().nonnegative(),
  /** A built-in scene's category (§18.10): it may list no application, cannot be deleted or
   *  renamed, and 恢复默认 (`scenes_restore`) puts its defaults back. */
  builtin: builtinSceneSchema.optional(),
});
export type Scene = z.infer<typeof sceneSchema>;

/** What `scenes_add` / `scenes_update` send (`SceneDraft`, snake_case inside, `match` on the wire). */
export const sceneDraftSchema = z.object({
  name: z.string(),
  enabled: z.boolean(),
  match: sceneMatchSchema,
  overrides: sceneOverridesSchema,
});
export type SceneDraft = z.infer<typeof sceneDraftSchema>;

/** An application as the status, the history and `recent_apps` name it (`AppRef`). */
export const appRefSchema = z.object({ id: z.string(), name: z.string() });
export type AppRef = z.infer<typeof appRefSchema>;

/** The applications one `app_icons` answers for (`voltip_core::app_icons::MAX_QUERY_IDS`); the
 *  ones after them are left out. */
export const MAX_APP_ICON_IDS = 100;
/** `app_icons` (docs/dictation.md §18.12): the icon of each application that has one, by its id,
 *  as a data URL for an `<img>`: a PNG or an SVG, never anything a page would fetch or run. `null`:
 *  the system has not answered for it yet, and a later question gets the icon. */
export const appIconsSchema = z.record(
  z.string(),
  z
    .string()
    .regex(/^data:image\/(?:png|svg\+xml);base64,/)
    .nullable(),
);
export type AppIcons = z.infer<typeof appIconsSchema>;

/** A scene as the status and the history name it (`SceneRef`; its name at the time, a built-in
 *  scene's category, which the interface names in its own language). */
export const sceneRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  builtin: builtinSceneSchema.optional(),
});
export type SceneRef = z.infer<typeof sceneRefSchema>;

/** The take's context (`TakeContext`): the app in front when it started and the matched scene. */
export const takeContextSchema = z.object({
  app: appRefSchema,
  scene: sceneRefSchema.optional(),
});
export type TakeContext = z.infer<typeof takeContextSchema>;

/** `voltip_core::dictation::SegmentProgress`. */
export const segmentProgressSchema = z.object({
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type SegmentProgress = z.infer<typeof segmentProgressSchema>;

/** `voltip_core::dictation::DictationStatus`: the phase plus a session counter the UI uses to
 *  drop notifications that belong to an earlier run, the take's context once the foreground probe
 *  answered (§18.6; absent on shells without a probe), and the kind of the current (or last) take
 *  (§19; always serialised, a core from before voice edit reads as `dictation`). */
export const dictationStatusSchema = z.object({
  session: z.number().int().nonnegative(),
  phase: dictationPhaseSchema,
  context: takeContextSchema.optional(),
  kind: takeKindSchema.default("dictation"),
  /** The paired phone the take's audio comes from (docs/dictation.md §20), by name. */
  remote: z.string().optional(),
  /** The preset the take's clean-up runs with (docs/dictation.md §21): the pill names it while
   *  refining; absent when the clean-up is off. */
  preset: presetRefSchema.optional(),
  /** Where a take on this computer records from (docs/dictation.md §22): the pill names it while
   *  listening; absent for a phone's take. */
  source: recordingSourceSchema.optional(),
  /** A long take's recognition (docs/dictation.md §22), once the take is past its first two
   *  minutes: segments done out of those cut so far. */
  segments: segmentProgressSchema.optional(),
  /** The take's recording in the audio cache (docs/dictation.md §26), once it is kept, and from
   *  the start of a take that recognises it again: the pill says a failed take's recording can be
   *  recognised again. */
  recording: z.string().optional(),
  /** The take recognises a kept recording again (§26): no capture, the text goes to the
   *  clipboard. Always sent by the core; an older one reads as `false`. */
  retake: z.boolean().optional(),
  /** A question about the text the user selected (§39.3), once it was read; absent otherwise. */
  has_selection: z.boolean().optional(),
  /** The lone key that started the take is still down, and what the take is for is not known yet
   *  (docs/dictation.md §13.1): the recording runs, the pill waits. */
  undecided: z.boolean().optional(),
});
export type DictationStatus = z.infer<typeof dictationStatusSchema>;

/** What became of a kept recording (`voltip_core::audio_cache::KeptStatus`, docs/dictation.md
 *  §26): its take is being processed, an entry holds its text, or why there is none. */
export const keptStatusSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pending") }),
  z.object({ kind: z.literal("recognized"), entry: z.string() }),
  z.object({
    kind: z.literal("failed"),
    code: dictationFailureCodeSchema,
    /** The pipeline's words (Chinese); the interface explains `code`. */
    message: z.string(),
  }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({ kind: z.literal("interrupted") }),
]);
export type KeptStatus = z.infer<typeof keptStatusSchema>;

/** How a kept recording is stored (`voltip_core::audio_cache::KeptFormat`): a take of up to two
 *  minutes as its WAV, a longer one as Ogg Opus parts (docs/dictation.md §26.2). */
export const keptFormatSchema = z.enum(["wav", "opus"]);
export type KeptFormat = z.infer<typeof keptFormatSchema>;

/** One kept recording (`voltip_core::audio_cache::KeptRecording`). */
export const keptRecordingSchema = z.object({
  id: z.string(),
  at_ms: z.number().nonnegative(),
  duration_ms: z.number().nonnegative(),
  bytes: z.number().nonnegative(),
  /** The application in front when it was recorded; recognising it again matches the scenes. */
  app: appRefSchema.optional(),
  status: keptStatusSchema,
  /** Absent for a WAV, as the core writes it. */
  format: keptFormatSchema.optional(),
  /** What it was recorded for: a translation's recording is translated again (docs/dictation.md
   *  §39.2). Absent for a dictation. */
  kind: takeKindSchema.optional(),
});
export type KeptRecording = z.infer<typeof keptRecordingSchema>;

/** The recognition a 重新识别 runs with instead of the settings' (`RecognitionChoice`,
 *  docs/dictation.md §26.4): a provider's model, or an installed local model. */
export const recognitionChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("remote"), provider: providerIdSchema, model: z.string().min(1) }),
  z.object({ kind: z.literal("local"), id: z.string().min(1) }),
]);
export type RecognitionChoice = z.infer<typeof recognitionChoiceSchema>;

/** The clean-up a 重新识别 runs with instead of the settings' (`PolishChoice`): none, or a
 *  provider's model whatever the recording's scene says. */
export const polishChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("off") }),
  z.object({ kind: z.literal("remote"), provider: providerIdSchema, model: z.string().min(1) }),
]);
export type PolishChoice = z.infer<typeof polishChoiceSchema>;

/** `UiState.audio_cache` (`voltip_core::audio_cache::AudioCacheView`): the recordings, newest
 *  first; `available` is false where the app keeps none (the phone). */
export const audioCacheViewSchema = z.object({
  available: z.boolean(),
  recordings: z.array(keptRecordingSchema),
  bytes: z.number().nonnegative(),
});
export type AudioCacheView = z.infer<typeof audioCacheViewSchema>;
export const emptyAudioCache = (): AudioCacheView => ({
  available: false,
  recordings: [],
  bytes: 0,
});

/** What a 试识别 gave (`voltip_core::trial::TrialResult`, docs/dictation.md §30.5): the text a take
 *  would deliver, who recognised and cleaned it up, how long each took and whether the glossary
 *  went out. Nothing of it was pasted, copied or written to the history. */
export const trialResultSchema = z.object({
  recording: z.string(),
  recorded_at_ms: z.number().nonnegative(),
  duration_ms: z.number().nonnegative(),
  text: z.string(),
  raw_text: z.string(),
  asr_provider: providerIdSchema,
  asr_model: z.string(),
  /** Why a fallback model recognised it; absent when the selected one did. */
  asr_fallback: switchReasonSchema.optional(),
  asr_ms: z.number().nonnegative(),
  glossary_sent: z.boolean(),
  refined: z.boolean(),
  refine_provider: providerIdSchema.optional(),
  refine_model: z.string().optional(),
  refine_ms: z.number().nonnegative().optional(),
  /** Why a clean-up the settings ask for was not used (§3.6). */
  refine_failure: refineFailureSchema.optional(),
  /** The settings ask for a clean-up, but the take's mode is 边说边输入, where none runs (§12). */
  live_inject: z.boolean().optional(),
  elapsed_ms: z.number().nonnegative(),
});
export type TrialResult = z.infer<typeof trialResultSchema>;

/** Why a 试识别 gave no text (`TrialFailure`): no kept recording to try (the cache is off, empty
 *  or holds long takes only), or the recognition failed as a take's would. */
export const trialFailureSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("no_recording") }),
  z.object({ kind: z.literal("failed"), code: dictationFailureCodeSchema, message: z.string() }),
]);
export type TrialFailure = z.infer<typeof trialFailureSchema>;

/** `UiState.recognition_trial` (`voltip_core::trial::TrialView`): the last 试识别 since the app
 *  started, or the one running. */
export const trialViewSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("running"),
    recording: z.string(),
    started_at: z.number().nonnegative(),
  }),
  trialResultSchema.extend({ state: z.literal("done") }),
  z.object({
    state: z.literal("failed"),
    recording: z.string().optional(),
    failure: trialFailureSchema,
  }),
]);
export type TrialView = z.infer<typeof trialViewSchema>;

// ---- Imported audio and video files (docs/dictation.md §31) ----

/** The polish of an import (`voltip_core::import::PolishModel`): a provider's model, a cloud
 *  provider's with the user's own key or Ollama's or the custom endpoint's as set up (§31.4). */
export const polishModelSchema = z.object({ provider: providerIdSchema, model: z.string().min(1) });
export type PolishModel = z.infer<typeof polishModelSchema>;

/** Why an import stopped (`voltip_core::import::ImportFailure`), by kind: the interface words it. */
export const importFailureSchema = z.discriminatedUnion("code", [
  /** The file could not be read (gone, or not readable); the system's words. */
  z.object({ code: z.literal("unreadable"), detail: z.string() }),
  z.object({ code: z.literal("unsupported_format") }),
  z.object({ code: z.literal("no_audio") }),
  /** Its audio's codec (`AC-3`, `DTS`, …) is not decoded. */
  z.object({ code: z.literal("unsupported_codec"), codec: z.string() }),
  /** Damaged or cut off. */
  z.object({ code: z.literal("corrupt"), detail: z.string() }),
  /** The decoded audio could not be kept, or the entry not saved. */
  z.object({ code: z.literal("storage"), detail: z.string() }),
  /** A segment was not recognised in two tries; the recogniser's words. */
  z.object({ code: z.literal("recognition"), detail: z.string() }),
  z.object({ code: z.literal("no_speech") }),
]);
export type ImportFailure = z.infer<typeof importFailureSchema>;

/** Where an import is (`voltip_core::import::ImportState`). */
export const importStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("queued") }),
  /** `pct` once the file's length is known. */
  z.object({ kind: z.literal("decoding"), pct: z.number().int().min(0).max(100).optional() }),
  z.object({
    kind: z.literal("recognizing"),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("polishing"),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  /** In the history; `polish_failed` segments kept what was recognised. */
  z.object({
    kind: z.literal("done"),
    entry: z.string(),
    polish_failed: z.number().int().nonnegative().default(0),
  }),
  /** `resumable`: 重试 goes on from the first segment not recognised. */
  z.object({ kind: z.literal("failed"), failure: importFailureSchema, resumable: z.boolean() }),
]);
export type ImportState = z.infer<typeof importStateSchema>;

/** One file in the queue (`voltip_core::import::ImportJob`): its name, never its path. */
export const importJobSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().nonnegative(),
  duration_ms: z.number().nonnegative().optional(),
  /** Waiting for a dictation to end before its next segment. */
  paused: z.boolean().default(false),
  state: importStateSchema,
});
export type ImportJob = z.infer<typeof importJobSchema>;

/** `UiState.imports` (`voltip_core::import::ImportsView`): the queue in the order the files run;
 *  `available` is false where the app imports nothing (the phone). `extensions` are the files a
 *  drop takes. */
export const importsViewSchema = z.object({
  available: z.boolean().default(false),
  extensions: z.array(z.string()).default(() => []),
  jobs: z.array(importJobSchema).default(() => []),
});
export type ImportsView = z.infer<typeof importsViewSchema>;
export const emptyImports = (): ImportsView => ({ available: false, extensions: [], jobs: [] });

/** The file an imported entry came from (`voltip_core::history::ImportedFile`): its name and the
 *  length of its sound. */
export const importedFileSchema = z.object({
  name: z.string(),
  duration_ms: z.number().nonnegative(),
});
export type ImportedFile = z.infer<typeof importedFileSchema>;

/** Which text an export's subtitles carry (`voltip_core::history::export::SegmentText`): what was
 *  recognised, or each segment's polished text where it has one (the core's default). */
export const SEGMENT_TEXTS = ["raw", "refined"] as const;
export type SegmentText = (typeof SEGMENT_TEXTS)[number];

/** The core's resting dictation state (also what a state without the field parses to). */
export function idleDictation(): DictationStatus {
  return { session: 0, phase: { phase: "idle" }, kind: "dictation" };
}

/** `voltip_core::history::Outcome`. A clipboard fallback's `reason` is the injector's own message
 *  (shown only under the technical details); `code` is absent in entries written before it. */
export const historyOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("inserted"),
    via: viaSchema,
    /** The insert check (docs/dictation.md §28); absent when none ran and in older entries. */
    check: insertCheckSchema.optional(),
  }),
  z.object({
    kind: z.literal("clipboard"),
    reason: z.string(),
    code: clipboardCodeSchema.optional(),
  }),
  z.object({ kind: z.literal("failed"), reason: z.string() }),
  /** A question's answer, shown and not written anywhere (docs/dictation.md §39.3). */
  z.object({ kind: z.literal("answered") }),
]);
export type HistoryOutcome = z.infer<typeof historyOutcomeSchema>;

// ---- personal dictionary and replacement rules (docs/dictation.md §16) -------------------------

/** `voltip_core::vocabulary` limits: the core refuses a draft, a list or a text past these. */
export const MAX_DICTIONARY_ENTRIES = 500;
export const MAX_TERM_CHARS = 64;
export const MAX_HEARD_AS = 10;
export const MAX_RULES = 200;
export const MAX_RULE_NAME_CHARS = 64;
export const MAX_PATTERN_CHARS = 256;
export const MAX_REPLACEMENT_CHARS = 256;
/** Texts over this many UTF-8 bytes are passed through unchanged (and a preview is refused). */
export const MAX_TEXT_BYTES = 64 * 1024;
/** `rules_import` refuses a TOML text past this many bytes. */
export const MAX_TOML_BYTES = 256 * 1024;

/** Where a dictionary entry or a rule came from (`voltip_core::vocabulary::EntrySource`,
 *  `tag = "kind"`). */
export const entrySourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  /** Added from a history row (「加入词典」); the row may have been deleted since. */
  z.object({ kind: z.literal("history"), history_id: z.string() }),
  /** Written by an AI tool over the MCP service (docs/dictation.md §25), by its name. */
  z.object({ kind: z.literal("mcp"), client: z.string() }),
]);
export type EntrySource = z.infer<typeof entrySourceSchema>;

/** One dictionary entry (`DictionaryEntry`, `UiState.dictionary`, in dictionary order): the right
 *  spelling and the mis-hearings replaced by it right after recognition. */
export const dictionaryEntrySchema = z.object({
  id: z.string(),
  term: z.string(),
  heard_as: z.array(z.string()).default(() => []),
  /** Off: neither corrected nor sent as a glossary term. */
  enabled: z.boolean(),
  source: entrySourceSchema,
  created_at_ms: z.number().nonnegative(),
  updated_at_ms: z.number().nonnegative(),
});
export type DictionaryEntry = z.infer<typeof dictionaryEntrySchema>;

/** What `dictionary_add` / `dictionary_update` send (`DictionaryDraft`, snake_case inside). */
export const dictionaryDraftSchema = z.object({
  term: z.string(),
  heard_as: z.array(z.string()),
  enabled: z.boolean(),
});
export type DictionaryDraft = z.infer<typeof dictionaryDraftSchema>;

/** Selectors and a write guard only. Inactive entries stay on this device. */
export const PERSONAL_DICTIONARY = "00000000-0000-0000-0000-000000000000";
export const MAX_PROFILE_NAME = 40;
export const dictionaryTargetSchema = z.object({ id: z.string(), revision: z.string() });
export const dictionaryCatalogSchema = z.object({
  target: dictionaryTargetSchema,
  additional_ids: dictionaryOrder.optional(),
  profiles: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        count: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(MAX_DICTIONARIES),
  recording: z
    .object({
      id: z.string(),
      session: z.number().int().nonnegative(),
      additional_ids: dictionaryOrder.optional(),
    })
    .optional(),
});
export type DictionaryCatalog = z.infer<typeof dictionaryCatalogSchema>;
export type DictionaryTarget = z.infer<typeof dictionaryTargetSchema>;
export type DictionaryProfile = DictionaryCatalog["profiles"][number];
export type WordAction =
  | ({ kind: "add" } & DictionaryAddArgs)
  | { kind: "update"; id: string; entry: DictionaryDraft }
  | { kind: "remove"; id: string }
  | { kind: "reorder"; ids: string[] };
export type ProfileAction =
  | WordAction
  | { kind: "set_enabled"; ids: string[] }
  | { kind: "create_inactive"; name: string }
  | { kind: "add_to"; id: string; entry: DictionaryDraft }
  | { kind: "restore"; id: string }
  | { kind: "select"; id: string }
  | { kind: "create"; name: string }
  | { kind: "duplicate" | "rename"; id: string; name: string }
  | { kind: "delete"; id: string; replacement: string | null };

/** `literal` (plain text, word boundaries for spaced scripts) or `regex` (the Rust `regex`
 *  dialect; the replacement may use `$1` / `${name}` / `$$`). */
export const RULE_KINDS = ["literal", "regex"] as const;
export const ruleKindSchema = z.enum(RULE_KINDS);
export type RuleKind = z.infer<typeof ruleKindSchema>;

/** One replacement rule (`ReplacementRule`, `UiState.rules`, in execution order). */
export const replacementRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: ruleKindSchema,
  pattern: z.string(),
  replacement: z.string().default(""),
  /** Off: ASCII letters match regardless of case. */
  case_sensitive: z.boolean(),
  enabled: z.boolean(),
  created_at_ms: z.number().nonnegative(),
  updated_at_ms: z.number().nonnegative(),
  /** Who wrote it (docs/dictation.md §25); rules from before read as the user's. */
  source: entrySourceSchema.default(() => ({ kind: "manual" as const })),
  /** An AI tool created it and the user has not approved it: it is off and runs nowhere until
   *  turned on, which approves it. */
  pending: z.boolean().default(false),
});
export type ReplacementRule = z.infer<typeof replacementRuleSchema>;

/** What `rules_add` / `rules_update` send, and one `[[rule]]` table of the TOML format. */
export const ruleDraftSchema = z.object({
  name: z.string(),
  kind: ruleKindSchema,
  pattern: z.string(),
  replacement: z.string(),
  case_sensitive: z.boolean(),
  enabled: z.boolean(),
});
export type RuleDraft = z.infer<typeof ruleDraftSchema>;

/** `rules_import`: `replace` makes the file the whole list; `merge` updates same-name rules in
 *  place and appends the rest. */
export const IMPORT_MODES = ["replace", "merge"] as const;
export const importModeSchema = z.enum(IMPORT_MODES);
export type ImportMode = z.infer<typeof importModeSchema>;

/** How often one entry / rule fired (`VocabularyHit`); a preview's unsaved draft rule is the nil id. */
export const vocabularyHitSchema = z.object({
  id: z.string(),
  count: z.number().int().nonnegative(),
});
export type VocabularyHit = z.infer<typeof vocabularyHitSchema>;

/** Which corrections and rules fired in one take (`HistoryEntry.vocabulary`). */
export const vocabularyHitsSchema = z.object({
  corrections: z.array(vocabularyHitSchema).default(() => []),
  rules: z.array(vocabularyHitSchema).default(() => []),
});
export type VocabularyHits = z.infer<typeof vocabularyHitsSchema>;

/** `vocabulary_preview`'s stand-in rule: replaces the rule with that `id`, or is appended when
 *  `id` is absent / `null` (a new rule). */
export const previewDraftSchema = z.object({
  id: z.string().nullable().optional(),
  rule: ruleDraftSchema,
});
export type PreviewDraft = z.infer<typeof previewDraftSchema>;

/** What `vocabulary_preview` answers: the text after the dictionary, then after the rules (no
 *  LLM); `error` says a step fell back to its input, as the pipeline would. */
export const vocabularyPreviewSchema = z.object({
  corrected: z.string(),
  output: z.string(),
  corrections: z.array(vocabularyHitSchema),
  correction_terms: z.record(z.string(), z.string()).optional(),
  rules: z.array(vocabularyHitSchema),
  error: z.string().optional(),
});
export type VocabularyPreview = z.infer<typeof vocabularyPreviewSchema>;

/** The nil UUID: the id of a preview's unsaved draft rule in `VocabularyPreview.rules`. */
export const NIL_ID = "00000000-0000-0000-0000-000000000000";

/** `voltip_core::vocabulary::BACKTEST_LIMIT`: the recent takes a backtest reads unless asked. */
export const BACKTEST_LIMIT = 500;
/** `MAX_BACKTEST_LIMIT`: the most recent takes one backtest may read. */
export const MAX_BACKTEST_LIMIT = 2000;
/** `MAX_BACKTEST_EXAMPLES`: the examples a backtest returns at most. */
export const MAX_BACKTEST_EXAMPLES = 3;
/** `BACKTEST_SNIPPET_CHARS`: characters an example keeps on each side of the change. */
export const BACKTEST_SNIPPET_CHARS = 12;

/** What `vocabulary_backtest` tries (`voltip_core::vocabulary::BacktestDraft`, docs/dictation.md
 *  §16.9): a dictionary entry or a rule as if it were saved — in place of the one with `id`, or
 *  new when `id` is absent / `null`. */
export const backtestDraftSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("dictionary"),
    id: z.string().nullable().optional(),
    entry: dictionaryDraftSchema,
  }),
  z.object({
    kind: z.literal("rule"),
    id: z.string().nullable().optional(),
    rule: ruleDraftSchema,
  }),
]);
export type BacktestDraft = z.infer<typeof backtestDraftSchema>;

/** One take a backtest's draft would change (`BacktestExample`): the text around the first change
 *  before and after (`…` marks a cut), and whether its final text kept a replaced form. */
export const backtestExampleSchema = z.object({
  history_id: z.string(),
  at_ms: z.number().nonnegative(),
  before: z.string(),
  after: z.string(),
  kept: z.boolean(),
});
export type BacktestExample = z.infer<typeof backtestExampleSchema>;

/** What `vocabulary_backtest` answers (`Backtest`): the takes read (the card's own one not
 *  counted), those the draft would change, of those (dictionary drafts) the ones whose final text
 *  kept a replaced form, and up to `MAX_BACKTEST_EXAMPLES` examples, kept ones first. */
export const vocabularyBacktestSchema = z.object({
  scanned: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  kept: z.number().int().nonnegative(),
  examples: z.array(backtestExampleSchema),
});
export type VocabularyBacktest = z.infer<typeof vocabularyBacktestSchema>;

// ---------------- learning suggestions (docs/dictation.md §16.10) ----------------

/** `voltip_core::vocabulary::MAX_SUGGESTIONS`: the most suggestions one call returns. */
export const MAX_SUGGESTIONS = 200;
/** `MAX_BATCH`: the most pairs one batch 加入词典 or 忽略 takes. */
export const MAX_SUGGESTION_BATCH = 200;
/** `REPEATED_MIN`: the count from which a suggestion is repeated; the page lists those by default. */
export const SUGGESTION_REPEATED_MIN = 2;
/** `MAX_IGNORED`: the most pairs the ignored list keeps; past it the oldest is dropped. */
export const MAX_IGNORED = 2000;

/** One pair the learning suggestions leave out because the user chose 忽略 (`IgnoredPair`,
 *  `UiState.vocabulary_ignored`, oldest first). */
export const ignoredPairSchema = z.object({
  heard: z.string(),
  polished: z.string(),
  at_ms: z.number().nonnegative(),
});
export type IgnoredPair = z.infer<typeof ignoredPairSchema>;

/** A snippet of a suggestion: the recognised text around what was heard (`…` marks a cut). */
export const pairExampleSchema = z.object({
  history_id: z.string(),
  snippet: z.string(),
});
export type PairExample = z.infer<typeof pairExampleSchema>;

/** One suggestion (`Suggestion`): what the recogniser wrote, what the polished text has instead
 *  or what the user corrected it to, how often, the newest take, up to three snippets, newest
 *  first, how many of the times the user's own correction made it (从选中文字学习,
 *  docs/dictation.md §35) and how many 自动跟踪输入框里的修改 read it (§35.10); each absent when
 *  none. */
export const suggestionSchema = z.object({
  heard: z.string(),
  polished: z.string(),
  count: z.number().int().nonnegative(),
  last_at_ms: z.number().nonnegative(),
  examples: z.array(pairExampleSchema),
  from_edits: z.number().int().nonnegative().default(0),
  from_follow: z.number().int().nonnegative().default(0),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

/** What `vocabulary_suggestions` answers: `history_off` while history recording is off; else the
 *  takes looked at, the polished ones among them, those too long to compare, the suggestions in
 *  all, how many of them were counted `SUGGESTION_REPEATED_MIN` times or more, and the first of
 *  them, most frequent first. */
export const suggestionsAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("history_off") }),
  z.object({
    status: z.literal("ready"),
    scanned: z.number().int().nonnegative(),
    refined: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    /** The suggestions counted `SUGGESTION_REPEATED_MIN` times or more, and those from the user's
     *  corrections (`from_edits` or `from_follow`): the page's 推荐. */
    repeated: z.number().int().nonnegative(),
    /** The takes looked at that the user corrected (docs/dictation.md §35). */
    edited: z.number().int().nonnegative().default(0),
    pairs: z.array(suggestionSchema),
  }),
]);
export type SuggestionsAnswer = z.infer<typeof suggestionsAnswerSchema>;

/** How an entry stands in the way of 加入词典 (`EntryClash`): what was heard is its right
 *  spelling, or one of its mis-hearings already; the right spelling is one of its mis-hearings;
 *  the entry with that spelling is off, or lists `MAX_HEARD_AS` mis-hearings already. */
export const ENTRY_CLASHES = [
  "heard_is_term",
  "heard_taken",
  "term_taken",
  "disabled",
  "too_many",
] as const;
export const entryClashSchema = z.enum(ENTRY_CLASHES);
export type EntryClash = z.infer<typeof entryClashSchema>;

/** Why 加入词典 changed nothing (`Refusal`): a rule that runs rewrites the right spelling (into
 *  `becomes`), an entry is in the way, the dictionary is full, or the core's own text. */
export const suggestionRefusalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rule"), rule_id: z.string(), name: z.string(), becomes: z.string() }),
  z.object({
    kind: z.literal("entry"),
    entry_id: z.string(),
    term: z.string(),
    clash: entryClashSchema,
  }),
  z.object({ kind: z.literal("full"), max: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type SuggestionRefusal = z.infer<typeof suggestionRefusalSchema>;

/** What 撤销 sends back (`SuggestionUndo`): the accept, the entry it created or added to, and
 *  that entry's mis-hearings before. The core keeps it in memory only. */
export const suggestionUndoSchema = z.object({
  id: z.string(),
  entry_id: z.string(),
  term: z.string(),
  created: z.boolean(),
  previous_heard_as: z.array(z.string()),
});
export type SuggestionUndo = z.infer<typeof suggestionUndoSchema>;

/** What `vocabulary_suggestion_accept` answers. */
export const acceptOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("accepted"), undo: suggestionUndoSchema }),
  z.object({ kind: z.literal("refused"), refusal: suggestionRefusalSchema }),
]);
export type AcceptOutcome = z.infer<typeof acceptOutcomeSchema>;

/** What `vocabulary_suggestion_undo` answers: done; unknown to the core (undone already, or the
 *  app restarted); the entry deleted or changed since; or the core's text. */
export const undoOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("undone") }),
  z.object({ kind: z.literal("expired") }),
  z.object({ kind: z.literal("gone") }),
  z.object({ kind: z.literal("changed") }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type UndoOutcome = z.infer<typeof undoOutcomeSchema>;

/** One suggestion picked for a batch 加入词典 (`SuggestionPick`): the pair and the take of its
 *  first example, the new entry's source. */
export const suggestionPickSchema = z.object({
  heard: z.string(),
  polished: z.string(),
  history_id: z.string(),
});
export type SuggestionPick = z.infer<typeof suggestionPickSchema>;
/** One suggestion picked for a batch 忽略 (`SuggestionPair`). */
export type SuggestionPair = { heard: string; polished: string };

/** What became of one pick of a batch 加入词典 (`BatchItem`): in the dictionary now, in the entry
 *  it made (`created`) or added its heard form to; or why nothing changed for it. */
export const batchItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("accepted"),
    entry_id: z.string(),
    term: z.string(),
    created: z.boolean(),
  }),
  z.object({ kind: z.literal("refused"), refusal: suggestionRefusalSchema }),
]);
export type BatchItem = z.infer<typeof batchItemSchema>;

/** What `vocabulary_suggestions_accept` answers: one item per pick, in the order sent, and what
 *  撤销 sends back (`null` when nothing went in). */
export const batchAcceptOutcomeSchema = z.object({
  items: z.array(batchItemSchema),
  undo: z.string().nullable(),
});
export type BatchAcceptOutcome = z.infer<typeof batchAcceptOutcomeSchema>;

/** What `vocabulary_suggestions_ignore` answers: the pairs are ignored, with what 撤销 sends back;
 *  or the core's text, nothing changed. */
export const batchIgnoreOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ignored"), undo: z.string() }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type BatchIgnoreOutcome = z.infer<typeof batchIgnoreOutcomeSchema>;

/** What `vocabulary_suggestions_undo` answers: the lists are as before the batch; the batch is
 *  unknown to the core (undone already, or the app restarted); an entry it made or added to was
 *  deleted or changed since (nothing undone; `term` names it); or the core's text. */
export const batchUndoOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("undone") }),
  z.object({ kind: z.literal("expired") }),
  z.object({ kind: z.literal("gone"), term: z.string() }),
  z.object({ kind: z.literal("changed"), term: z.string() }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type BatchUndoOutcome = z.infer<typeof batchUndoOutcomeSchema>;

/** What came of a 从选中文字学习 (`LearnOutcome`, docs/dictation.md §35): the pairs the corrected
 *  takes give (`safe`: none is short enough to change other words, so 加入词典 is offered at
 *  once), or why there is nothing to learn. */
export const learnOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("learned"), pairs: z.array(suggestionPickSchema), safe: z.boolean() }),
  z.object({ kind: z.literal("no_pairs") }),
  z.object({ kind: z.literal("unchanged") }),
  /** `context`: the paragraph around the selection was read from the focused control
   *  (docs/dictation.md §35, 2026-11-25); without it, only the selection was compared. */
  z.object({ kind: z.literal("no_match"), context: z.boolean().default(false) }),
  z.object({ kind: z.literal("no_selection") }),
  z.object({ kind: z.literal("too_long"), max: z.number().int().positive() }),
  z.object({ kind: z.literal("terminal") }),
  z.object({ kind: z.literal("history_off") }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type LearnOutcome = z.infer<typeof learnOutcomeSchema>;

/** The pill's notice after a 从选中文字学习 (`LearnNotice`, `UiState.learn_notice`): which, what
 *  came of it, whether it is on the pill yet (it waits behind a take's result), and what its
 *  加入词典 and 撤销 did. */
export const learnNoticeSchema = z.object({
  id: z.number().int().nonnegative(),
  outcome: learnOutcomeSchema,
  shown: z.boolean(),
  accepted: z
    .object({
      added: z.number().int().nonnegative(),
      refused: z.number().int().nonnegative(),
      undo: z.string().optional(),
    })
    .optional(),
  undone: batchUndoOutcomeSchema.optional(),
});
export type LearnNotice = z.infer<typeof learnNoticeSchema>;

/** A hint the rules page shows beside a rule (`RuleWarning`, `rules_warnings`): another rule finds
 *  the same, another turns its replacement back, or it turns an entry's right spelling into one
 *  of its mis-hearings. Only rules that run and entries that are on count. */
export const ruleWarningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("duplicate"),
    rule_id: z.string(),
    other_id: z.string(),
    other_name: z.string(),
  }),
  z.object({
    kind: z.literal("inverse"),
    rule_id: z.string(),
    other_id: z.string(),
    other_name: z.string(),
  }),
  z.object({
    kind: z.literal("undoes_entry"),
    rule_id: z.string(),
    entry_id: z.string(),
    term: z.string(),
    heard: z.string(),
  }),
]);
export type RuleWarning = z.infer<typeof ruleWarningSchema>;

/** What a voice edit worked on (`voltip_core::EditRecord`, docs/dictation.md §19.5): the
 *  instruction as sent to the LLM (after the dictionary corrections) and the selection it rewrote.
 *  The result is the entry's `text`, the instruction as recognised its `raw_text`. */
export const editRecordSchema = z.object({
  instruction: z.string(),
  selection: z.string(),
});
export type EditRecord = z.infer<typeof editRecordSchema>;

/** One finished dictation as persisted in `history.json` (`voltip_core::history::HistoryEntry`). */
/** What a phone sent (`voltip_core::OriginKind`, docs/dictation.md §20). */
/** `standalone`: the phone recognised it on its own and uploaded a copy (docs/dictation.md §20.8).
 *  `sent`, on the phone only: its audio went to that computer, which delivered it; the phone keeps
 *  what the computer reported (§20.7, user decision 2026-10-03). */
export const ORIGIN_KINDS = ["take", "typed", "clipboard", "standalone", "sent"] as const;
/** The other device of a history entry (`voltip_core::EntryOrigin`): on a computer the phone it
 *  came from, on a phone the computer it went to. */
export const entryOriginSchema = z.object({
  device: z.string(),
  kind: z.enum(ORIGIN_KINDS),
});
export type EntryOrigin = z.infer<typeof entryOriginSchema>;

/** `voltip_core::history::ProcessedText`: what 用润色预设处理 made of a long entry's text
 *  (docs/dictation.md §22), by the preset's name then; the entry's own text stays. */
export const processedTextSchema = z.object({
  text: z.string(),
  preset: presetRefSchema,
  at_ms: z.number().nonnegative(),
});
export type ProcessedText = z.infer<typeof processedTextSchema>;

/** `voltip_core::history::CorrectedText`: what the user corrected a take to in the application
 *  it went to, as 从选中文字学习 read it (docs/dictation.md §35); the entry's `text` stays what was
 *  inserted. */
export const correctedTextSchema = z.object({
  text: z.string(),
  at_ms: z.number().nonnegative(),
  /** `selection`: taught with 从选中文字学习 (docs/dictation.md §35); `follow`: read in the text
   *  field after the paste by 自动跟踪输入框里的修改 (§35.10, experimental). */
  via: z.enum(["selection", "follow"]),
});
export type CorrectedText = z.infer<typeof correctedTextSchema>;

/** `voltip_core::history::process::ProcessState`: where one `history_process` request is. */
export const processStateSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("running"),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  z.object({ state: z.literal("done"), processed: processedTextSchema }),
  z.object({ state: z.literal("failed"), reason: z.string() }),
  z.object({ state: z.literal("cancelled") }),
]);
export type ProcessState = z.infer<typeof processStateSchema>;

// ---- on-device recognition notes (docs/dictation.md §29) ----------------------------------

/** How an on-device recognition got its text, when that is worth telling
 *  (`voltip_core::dictation::AsrNote`). */
export const asrNoteSchema = z.enum(["gpu_failed_ran_on_cpu", "gpu_off_until_restart"]);
export type AsrNote = z.infer<typeof asrNoteSchema>;

export const historyEntrySchema = z.object({
  id: z.string(),
  at_ms: z.number().nonnegative(),
  raw_text: z.string(),
  text: z.string(),
  refined: z.boolean(),
  asr_model: z.string(),
  /** The local engine's GPU failed and the CPU recognised the take (§29); absent otherwise and
   *  in entries written before it. */
  asr_note: asrNoteSchema.optional(),
  /** Whose model wrote the text in `asr_model` (§3.14); absent in entries written before it. */
  asr_provider: providerIdSchema.optional(),
  /** Why a fallback model wrote it; absent when the selected model did. */
  asr_fallback: switchReasonSchema.optional(),
  refine_model: z.string().optional(),
  /** Whose model `refine_model` is (§3.14); absent in entries written before it. */
  refine_provider: providerIdSchema.optional(),
  /** Why a fallback model cleaned it up; absent when the selected model did. */
  refine_fallback: switchReasonSchema.optional(),
  duration_ms: z.number().nonnegative(),
  asr_ms: z.number().nonnegative(),
  refine_ms: z.number().nonnegative().optional(),
  /** Why a requested clean-up's text was not used (§3.6); absent in entries written before it. */
  refine_failure: refineFailureSchema.optional(),
  /** The service's explanation when the clean-up's request failed (`rate_limited`, `quota`,
   *  `failed`), for the technical details (§3.6); absent otherwise and in older entries. */
  refine_error: z.string().optional(),
  outcome: historyOutcomeSchema,
  starred: z.boolean(),
  /** Same meaning as `done.mode` / `segments` / `live_error` (§12); an older `history.json` reads
   *  every row as a whole take. */
  mode: outputModeSchema.default("whole_take"),
  segments: z.array(liveSegmentSchema).optional(),
  live_error: z.string().optional(),
  /** Dictionary corrections and rules that fired (§16); absent when none did. */
  vocabulary: vocabularyHitsSchema.optional(),
  /** Dictation, voice edit (§19.5), translation or question (§39; always serialised, an older
   *  `history.json` reads as `dictation`). `edit` holds the instruction and the selection of a
   *  voice edit, and of a question whose answer took the selection's place. */
  kind: takeKindSchema.default("dictation"),
  edit: editRecordSchema.optional(),
  /** The app in front when the take started and the scene it ran with (§18.6); absent when the
   *  probe did not answer (or on the phone), and in rows written before scenes. */
  app: appRefSchema.optional(),
  scene: sceneRefSchema.optional(),
  /** The preset the clean-up ran with (docs/dictation.md §21); absent when the text was not
   *  cleaned up, and in rows written before presets. */
  preset: presetRefSchema.optional(),
  /** The language the clean-up was asked to write the text in (输出语言, docs/dictation.md §21.7);
   *  absent when it kept the speaker's language. Such a text is a translation, which teaches the
   *  dictionary nothing. */
  output_language: z.string().optional(),
  /** A phone's take or text rather than this device's own (docs/dictation.md §20.6). */
  origin: entryOriginSchema.optional(),
  /** 用润色预设处理's result (docs/dictation.md §22); absent until it ran. */
  processed: processedTextSchema.optional(),
  /** The user's correction of the take (docs/dictation.md §35); absent until they taught it. */
  corrected: correctedTextSchema.optional(),
  /** The audio or video file it was transcribed from (docs/dictation.md §31); absent for takes. */
  file: importedFileSchema.optional(),
  /** How long each step of the take took (docs/dictation.md §30.1); absent for imports, phone
   *  texts and entries written before it. */
  timing: takeTimingSchema.optional(),
  /** Whether the recognition's requests carried the glossary (§30.6); absent when unknown (a
   *  phone's text, entries written before it). */
  glossary_sent: z.boolean().optional(),
  dictionary_id: z.string().optional(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** Local manuscript versions are deliberately separate from the synced HistoryEntry. */
export const editedTextSchema = z.object({
  source: z.enum(["raw", "result", "processed"]),
  text: z.string(),
  at_ms: z.number().int().nonnegative(),
});
export type EditedText = z.infer<typeof editedTextSchema>;
export type TextVersion = EditedText["source"] | "edited";
export const entryEditsSchema = z.object({
  revision: z.string().nullable(),
  saved: editedTextSchema.nullable(),
  draft: editedTextSchema.nullable(),
});
export type EntryEdits = z.infer<typeof entryEditsSchema>;
export type EditChange =
  | { kind: "draft" | "save"; source: EditedText["source"]; text: string }
  | { kind: "remove" | "discard" };
export type HistoryEditRequest = { id: string; expected: string | null; change: EditChange };

/** `voltip_core::history::export::ExportFormat`: 导出字幕（SRT）or 导出文本（TXT）. */
export const EXPORT_FORMATS = ["srt", "txt"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
/** The shell's answer to `history_export` (docs/dictation.md §22): the desktop saves a file
 *  (`saved`, `cancelled`), the phone hands it to the share sheet (`shared`, or `failed { share }`
 *  when the sheet did not open). */
export const exportOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("saved"), path: z.string() }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({ kind: z.literal("shared") }),
  z.object({
    kind: z.literal("failed"),
    code: z.enum(["gone", "empty", "write", "share"]),
    detail: z.string(),
  }),
]);
export type ExportOutcome = z.infer<typeof exportOutcomeSchema>;

/** docs/dictation.md §4.6: the parts of a backup (`voltip_core::backup::BackupPart`), in the order
 *  the interface lists them. */
export const BACKUP_PARTS = ["history", "dictionary", "rules", "scenes", "presets"] as const;
export const backupPartSchema = z.enum(BACKUP_PARTS);
export type BackupPart = z.infer<typeof backupPartSchema>;
/** `voltip_core::backup::BACKUP_EXTENSION`: the extension of a backup file. */
export const BACKUP_EXTENSION = "voltip-backup";
/** `voltip_core::backup::MAX_BACKUP_BYTES`: the largest file an import reads (512 MiB). */
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
/** `voltip_core::backup::BackupCounts`: items per part. */
export const backupCountsSchema = z.object({
  history: z.number().int().nonnegative(),
  dictionary: z.number().int().nonnegative(),
  rules: z.number().int().nonnegative(),
  scenes: z.number().int().nonnegative(),
  presets: z.number().int().nonnegative(),
});
export type BackupCounts = z.infer<typeof backupCountsSchema>;
/** `voltip_core::backup::BackupParts`: which parts an import restores. */
export const backupPartsSchema = z.object({
  history: z.boolean(),
  dictionary: z.boolean(),
  rules: z.boolean(),
  scenes: z.boolean(),
  presets: z.boolean(),
});
export type BackupParts = z.infer<typeof backupPartsSchema>;
/** `voltip_core::backup::BackupManifest`: what a backup says about itself (the import's preview). */
export const backupManifestSchema = z.object({
  format: z.string(),
  version: z.number().int().positive(),
  app_version: z.string(),
  created_at_ms: z.number().int().nonnegative(),
  device: z.string(),
  platform: platformSchema,
  counts: backupCountsSchema,
});
export type BackupManifest = z.infer<typeof backupManifestSchema>;
/** `backup_export`'s answer (`voltip_core::backup::ExportOutcome`): written to `path`, the dialog
 *  closed, or why nothing was written (`unsupported` on the phone). */
export const backupExportOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("saved"),
    path: z.string(),
    counts: backupCountsSchema,
    bytes: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({
    kind: z.literal("failed"),
    code: z.enum(["write", "history", "unsupported"]),
    detail: z.string(),
  }),
]);
export type BackupExportOutcome = z.infer<typeof backupExportOutcomeSchema>;
/** Why `backup_open` has nothing to show (`voltip_core::backup::OpenFailure`). */
export const BACKUP_OPEN_FAILURES = [
  "unreadable",
  "not_backup",
  "damaged",
  "too_new",
  "too_large",
  "unsupported",
] as const;
export type BackupOpenFailure = (typeof BACKUP_OPEN_FAILURES)[number];
/** `backup_open`'s answer: the preview of a backup the shell holds under `token` (nothing has
 *  changed yet), the dialog closed, or why the file cannot be imported. */
export const backupOpenOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preview"), token: z.string(), manifest: backupManifestSchema }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({
    kind: z.literal("failed"),
    code: z.enum(BACKUP_OPEN_FAILURES),
    detail: z.string(),
    /** The newer format version, for `too_new`. */
    version: z.number().int().optional(),
  }),
]);
export type BackupOpenOutcome = z.infer<typeof backupOpenOutcomeSchema>;
/** Items of a part not restored, by reason (`voltip_core::backup::Skipped`). */
export const backupSkippedSchema = z.object({
  /** Here already: the same id, or the same term, name or built-in scene. */
  duplicate: z.number().int().nonnegative(),
  /** The list was full. */
  limit: z.number().int().nonnegative(),
  /** Its spellings belong to a dictionary entry here. */
  conflict: z.number().int().nonnegative(),
  /** It does not pass the list's checks. */
  invalid: z.number().int().nonnegative(),
  /** History entries older than the newest `Settings.history.keep`. */
  older: z.number().int().nonnegative(),
});
export type BackupSkipped = z.infer<typeof backupSkippedSchema>;
/** What an import did with one part (`voltip_core::backup::PartReport`). */
export const backupPartReportSchema = z.object({
  part: backupPartSchema,
  in_file: z.number().int().nonnegative(),
  restored: z.number().int().nonnegative(),
  skipped: backupSkippedSchema,
  /** History entries that were here and are gone (replace: all; merge: the oldest past keep). */
  removed: z.number().int().nonnegative(),
  /** The part restored nothing and stayed as it was. */
  error: z.enum(["unavailable", "write"]).optional(),
});
export type BackupPartReport = z.infer<typeof backupPartReportSchema>;
/** `voltip_core::backup::ImportReport`: part by part, in the order the import ran them. */
export const backupImportReportSchema = z.object({
  mode: importModeSchema,
  parts: z.array(backupPartReportSchema),
  /** A replacing import: where the automatic backup of what was here before went (§4.6.1). */
  snapshot: z.string().optional(),
});
export type BackupImportReport = z.infer<typeof backupImportReportSchema>;
/** `backup_import`'s answer: the report, or why nothing ran. */
/** Why `backup_import` restored nothing (`voltip_core::backup::ImportFailure`): the preview is
 *  gone, the app did not answer, the phone; a replacing import while a take runs (`busy`), or the
 *  automatic backup a replacing import makes first could not be written (`snapshot_failed`). */
export const BACKUP_IMPORT_FAILURES = [
  "expired",
  "unavailable",
  "unsupported",
  "busy",
  "snapshot_failed",
] as const;
export type BackupImportFailure = (typeof BACKUP_IMPORT_FAILURES)[number];
/** `backup_import`'s answer: the report, or why nothing ran. */
export const backupImportOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("done"), report: backupImportReportSchema }),
  z.object({
    kind: z.literal("failed"),
    code: z.enum(BACKUP_IMPORT_FAILURES),
    /** The system's message (the technical details), for `snapshot_failed`. */
    detail: z.string().optional(),
  }),
]);
export type BackupImportOutcome = z.infer<typeof backupImportOutcomeSchema>;

/** docs/dictation.md §4.6.1: what made an automatic backup
 *  (`voltip_core::backup::auto::AutoKind`): the week's, the one before an update installed, the
 *  one before a replacing import. */
export const AUTO_BACKUP_KINDS = ["weekly", "update", "import"] as const;
export const autoBackupKindSchema = z.enum(AUTO_BACKUP_KINDS);
export type AutoBackupKind = z.infer<typeof autoBackupKindSchema>;
/** `voltip_core::backup::auto::AUTO_KEEP`: the automatic backups kept, newest first. */
export const AUTO_BACKUP_KEEP = 5;
/** One automatic backup (`AutoBackupFile`): its file name in the folder, when, which. */
export const autoBackupFileSchema = z.object({
  name: z.string(),
  at_ms: z.number().int().nonnegative(),
  kind: autoBackupKindSchema,
});
export type AutoBackupFile = z.infer<typeof autoBackupFileSchema>;
/** An automatic backup that could not be written (`AutoBackupFailure`): which, when, and the
 *  system's message. */
export const autoBackupFailureSchema = z.object({
  kind: autoBackupKindSchema,
  at_ms: z.number().int().nonnegative(),
  detail: z.string(),
});
export type AutoBackupFailure = z.infer<typeof autoBackupFailureSchema>;
/** `UiState.auto_backup` (`voltip_core::backup::auto::AutoBackupView`): the folder, the newest
 *  automatic backup in it, the last failure until one succeeds, and `notice`: the backup before an
 *  update failed, shown on home in the first run after it until closed. `available` is false where
 *  the app makes none (the phone). */
export const autoBackupViewSchema = z.object({
  available: z.boolean(),
  /** This computer's tag in its automatic backups' names (user decision D23): the ones it keeps
   *  and counts; other computers may share the folder. Empty before the core says. */
  device: z.string().default(""),
  folder: z.string(),
  default_folder: z.string(),
  custom: z.boolean(),
  last: autoBackupFileSchema.nullable().default(null),
  failure: autoBackupFailureSchema.nullable().default(null),
  notice: autoBackupFailureSchema.nullable().default(null),
});
export type AutoBackupView = z.infer<typeof autoBackupViewSchema>;
export const emptyAutoBackup = (): AutoBackupView => ({
  available: false,
  device: "",
  folder: "",
  default_folder: "",
  custom: false,
  last: null,
  failure: null,
  notice: null,
});
/** `backup_folder_choose`'s answer (the desktop shell's `backup::FolderOutcome`): the automatic
 *  backups go to `folder` from now on, the dialog was closed, or the folder cannot be written
 *  (`detail`: the system's message) and nothing changed. */
export const backupFolderOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("chosen"), folder: z.string() }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({ kind: z.literal("failed"), detail: z.string() }),
]);
export type BackupFolderOutcome = z.infer<typeof backupFolderOutcomeSchema>;

/** `voltip_core::history::MAX_ENTRIES`: older rows are dropped past this. */
export const HISTORY_LIMIT = 20_000;
/** `voltip_core::history::RECENT_ENTRIES`: the newest entries `UiState.history_recent` carries. */
export const HISTORY_RECENT = 30;
/** `voltip_core::history::MAX_QUERY_LIMIT`: the most entries one `history_query` returns. */
export const HISTORY_QUERY_LIMIT = 200;
/** `voltip_core::history::MAX_STATS_BOUNDARIES`: the most boundaries one `history_stats` takes. */
export const HISTORY_STATS_BOUNDARIES = 43;

/** `history_query`'s answer (`voltip_core::HistoryPage`, docs/dictation.md §4.4). */
export const historyPageSchema = z.object({
  /** The page, newest first. */
  entries: z.array(historyEntrySchema),
  /** Entries matching the query, on every page. */
  matching: z.number().int().nonnegative(),
  /** Entries in the history. */
  total: z.number().int().nonnegative(),
});
export type HistoryPage = z.infer<typeof historyPageSchema>;

/** The dictations of one span (`voltip_core::HistoryStatsBucket`, docs/dictation.md §4.5). */
export const historyStatsBucketSchema = z.object({
  count: z.number().int().nonnegative(),
  /** Characters recognised. */
  raw_chars: z.number().int().nonnegative(),
  /** Characters the clean-up changed. */
  corrected_chars: z.number().int().nonnegative(),
  /** Recording time. */
  spoken_ms: z.number().int().nonnegative(),
  /** Recognition plus clean-up, summed. */
  latency_ms: z.number().int().nonnegative(),
});
export type HistoryStatsBucket = z.infer<typeof historyStatsBucketSchema>;

/** `history_stats`'s answer: one bucket per span between two boundaries, and the whole history. */
export const historyStatsSchema = z.object({
  buckets: z.array(historyStatsBucketSchema),
  total: historyStatsBucketSchema,
});
export type HistoryStats = z.infer<typeof historyStatsSchema>;

/** `history_hits`'s answer: dictionary entry and rule id → times it fired in the history. */
export const historyHitsSchema = z.object({
  dictionary: z.record(z.string(), z.number().int().nonnegative()),
  rules: z.record(z.string(), z.number().int().nonnegative()),
});
export type HistoryHits = z.infer<typeof historyHitsSchema>;

/** `history_query` arguments (docs/dictation.md §4.4): entries at or after `sinceMs` (a local
 *  midnight), starred ones, ones whose text was not inserted, takes of one `kind`, ones containing
 *  `query`; newest first, `limit` (≤ `HISTORY_QUERY_LIMIT`) of them after `offset`. */
export type HistoryQueryArgs = {
  sinceMs?: number | null;
  starred?: boolean;
  failed?: boolean;
  kind?: TakeKind | null;
  query?: string;
  offset?: number;
  limit: number;
};

/** What the UI may know about a stored secret: whether one is set and who set it. The value
 *  itself never crosses the IPC boundary. */
export const secretStateSchema = z.object({
  set: z.boolean(),
  source: z.enum(["builtin", "user", "none"]),
  /** For a credential of several fields, the set the stored one is of (docs/dictation.md §3.15):
   *  the form opens on it. Never a field's value. */
  credential_set: z.string().optional(),
});
export type SecretState = z.infer<typeof secretStateSchema>;

/** Which of a vendor's sites (`voltip_core::SiteId`, docs/dictation.md §3.2). */
export const siteIdSchema = z.enum(["cn", "intl"]);
export type SiteId = z.infer<typeof siteIdSchema>;

/** One of a vendor's sites (`voltip_core::engines::SiteStatus`). */
export const siteStatusSchema = z.object({
  id: siteIdSchema,
  /** The service's base URL there. */
  base_url: z.string(),
});
export type SiteStatus = z.infer<typeof siteStatusSchema>;

/** One service of a provider as the engines pane shows it (`voltip_core::engines::ServiceStatus`). */
export const serviceStatusSchema = z.object({
  /** Model in effect (`""` when none is chosen); the catalogue id for the on-device provider. */
  model: z.string(),
  /** Suggested models, default first. */
  presets: z.array(z.string()),
  /** The endpoint requests go to; absent for the built-in and on-device providers. */
  base_url: z.string().optional(),
  /** The vendor's public endpoint (the URL field's placeholder); absent for the custom one. */
  default_base_url: z.string().optional(),
  key: secretStateSchema,
  /** Why it cannot run; absent = ready. */
  issue: engineIssueSchema.optional(),
  /** The provider in use for this service. */
  active: z.boolean(),
  /** The models the provider lists for the saved endpoint and key that can serve this service
   *  (docs/dictation.md §3.3), fetched when a model list opens (`provider_models_refresh`) and by
   *  a 测试连接 with the saved values; absent until a list arrived. */
  listed: z.array(z.string()).optional(),
  /** The vendor's sites, the default first (§3.2); absent for a vendor with one address. */
  sites: z.array(siteStatusSchema).optional(),
});
export type ServiceStatus = z.infer<typeof serviceStatusSchema>;

/** One field of a credential set (`voltip_core::engines::CredentialFieldStatus`). */
export const credentialFieldSchema = z.object({
  /** The JSON key; `engines.credential.<id>` labels it. */
  id: z.string(),
  /** Hidden while typed. */
  secret: z.boolean(),
  /** The service refuses requests without it. */
  required: z.boolean(),
});
export type CredentialField = z.infer<typeof credentialFieldSchema>;

/** One way a vendor's credential is made up (`voltip_core::engines::CredentialSetStatus`). */
export const credentialSetSchema = z.object({
  /** The stored credential's `set`. */
  id: z.string(),
  fields: z.array(credentialFieldSchema),
});
export type CredentialSet = z.infer<typeof credentialSetSchema>;

/** One provider card (`voltip_core::engines::ProviderStatus`). */
export const providerStatusSchema = z.object({
  id: providerIdSchema,
  key: keyPolicySchema,
  /** For a credential of several fields, its sets, the default first (docs/dictation.md §3.15);
   *  absent for a plain key. */
  credential: z.array(credentialSetSchema).optional(),
  /** The vendor lists its models; `false`: 测试连接 checks the credential and the selects offer
   *  the suggested models (§3.15). Absent = true. */
  lists_models: z.boolean().optional(),
  on_device: z.boolean(),
  /** The shell can open the vendor's key page (`provider_console_open`; the phone too since
   *  2026-10-01). */
  console: z.boolean(),
  /** The shell can open the vendor's page of free quota and usage (`provider_console_open` with
   *  `page: "quota"`, docs/dictation.md §3.5); absent = no such page. */
  quota: z.boolean().optional(),
  /** The shell can open the vendor's page where the service is activated or the credential's app
   *  is created (`provider_console_open` with `page: "setup"`, docs/dictation.md §3.16); absent =
   *  no such page. */
  setup: z.boolean().optional(),
  asr: serviceStatusSchema.optional(),
  llm: serviceStatusSchema.optional(),
});
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

/** Which vendor page `provider_console_open` opens (`voltip_core::ConsolePage`). */
export type ConsolePage = "key" | "quota" | "setup";

/** Why a fallback model that could run is left out of the chain (`FallbackSkip`): `not_for_local`
 *  is a service while recognition runs on this device (§3.14), which never uploads for a failure. */
export const fallbackSkipSchema = z.enum(["same_as_selected", "duplicate", "not_for_local"]);
export type FallbackSkip = z.infer<typeof fallbackSkipSchema>;

/** One fallback model as the engines pages show it (`FallbackModelStatus`, docs/dictation.md §3.5). */
export const fallbackModelStatusSchema = z.object({
  provider: providerIdSchema,
  /** The model in effect (the built-in service's own for `builtin`). */
  model: z.string(),
  /** Why it cannot run (no key, no address, …). */
  issue: engineIssueSchema.optional(),
  /** Why it is left out although it could run. */
  skip: fallbackSkipSchema.optional(),
  /** It ran out of quota or failed: tried again then (ms since the epoch). */
  retry_at_ms: z.number().int().nonnegative().optional(),
  /** Why it is skipped until then (§3.14). */
  retry_reason: switchReasonSchema.optional(),
});
export type FallbackModelStatus = z.infer<typeof fallbackModelStatusSchema>;

/** `EngineStatus.asr_fallback` / `llm_fallback` (`FallbackStatus`, docs/dictation.md §3.5). */
export const fallbackStatusSchema = z.object({
  enabled: z.boolean().default(false),
  /** The chain runs: the switch is on and the selected service is ready and remote — or, with
   *  recognition on this device, 服务出错时也改用备用模型 is on and a model of this device follows (§3.14). */
  in_use: z.boolean().default(false),
  /** The selected model ran out of quota or failed: tried again then (ms since the epoch). */
  selected_retry_at_ms: z.number().int().nonnegative().optional(),
  /** Why it is skipped until then (§3.14). */
  selected_retry_reason: switchReasonSchema.optional(),
  models: z.array(fallbackModelStatusSchema).default([]),
});
export type FallbackStatus = z.infer<typeof fallbackStatusSchema>;

/** Where the dictionary's terms go in a recognition request (`voltip_core::GlossaryRoute`,
 *  docs/dictation.md §30.6): the OpenAI-compatible `prompt`, Model Studio's hot words, nowhere (an
 *  on-device model, Model Studio's other models), or nothing to send (no enabled entry). */
export const GLOSSARY_ROUTES = ["prompt", "hotwords", "not_supported", "empty"] as const;
export const glossaryRouteSchema = z.enum(GLOSSARY_ROUTES);
export type GlossaryRoute = z.infer<typeof glossaryRouteSchema>;

/** `voltip_core::engines::EngineStatus` (`UiState.engines`): the resolved configuration. Provider
 *  ids, models, the hosts of endpoints the user chose and key presence — never a key, and never
 *  the built-in service's host (`asr_host` / `refine_host` are `""` for it and on-device). */
export const engineStatusSchema = z.object({
  asr_provider: providerIdSchema.default("builtin"),
  /** Recognition can run; the home button is disabled until it can. */
  asr_ready: z.boolean().default(false),
  asr_issue: engineIssueSchema.optional(),
  /** Recognition model (the local model's display name on-device). */
  asr_model: z.string().default(""),
  asr_host: z.string().default(""),
  /** Catalogue id of the resolved local model; absent for remote recognition. */
  local_model: z.string().nullable().optional(),
  /** On-device and every model file present and checksummed. */
  local_ready: z.boolean().default(false),
  /** Something would recognise a streaming take while it is spoken (docs/dictation.md §11.10), so
   *  the streaming output modes take effect, except on a local model that takes whole recordings
   *  only (§10.10), which runs every mode whole (`effective_output_mode`). The built-in service that previews, on a computer,
   *  always would (since 2026-11-23), also while a whole take is set with both live switches off,
   *  except while a fallback model stands in for it (§3.5, 2026-11-24); a phone's does not
   *  preview, and a build without the built-in recognition has none. */
  live_ready: z.boolean().default(false),
  /** What recognises the take while it is spoken (§11.8–§11.10): the built-in service decoding
   *  the sentence again, a realtime model's stream (also while its words are hidden, or while a
   *  whole-take model stands in for it, §3.5), or the library's streaming model; absent when
   *  there is none. */
  live_source: liveSourceSchema.optional(),
  /** Whose words the pill shows while the next take is spoken (§11.10); absent when it shows
   *  none. Differs from `live_source` when the provider's words are off and the local model
   *  shows its own. */
  preview_source: liveSourceSchema.optional(),
  /** The service whose words the pill shows (`cloud`, `stream`): the selected one, or the
   *  fallback model standing in for it (§3.5); absent for the local model. */
  preview_provider: providerIdSchema.optional(),
  /** The mode the next `dictation_start` really runs (§12): `output_mode`, or `whole_take` when a
   *  streaming mode was asked for but the streaming model is not ready. */
  effective_output_mode: outputModeSchema.default("whole_take"),
  language: z.string().optional(),
  refine_enabled: z.boolean().default(true),
  /** The clean-up provider chosen; absent in a build without the built-in one until the user picks. */
  llm_provider: providerIdSchema.optional(),
  /** The clean-up can run (whatever `refine_enabled` says). */
  refine_ready: z.boolean().default(false),
  refine_issue: engineIssueSchema.optional(),
  refine_model: z.string().default(""),
  refine_host: z.string().default(""),
  inject: injectModeSchema.default("paste"),
  /** Every provider this build offers, in display order. */
  providers: z.array(providerStatusSchema).default([]),
  /** The recognition fallback models (docs/dictation.md §3.5); the core always sends them. */
  asr_fallback: fallbackStatusSchema.optional(),
  /** The clean-up fallback models. */
  llm_fallback: fallbackStatusSchema.optional(),
  /** Where the glossary goes in the recognition requests (docs/dictation.md §30.6); absent while
   *  recognition has no service that can run. */
  glossary: glossaryRouteSchema.optional(),
});
export type EngineStatus = z.infer<typeof engineStatusSchema>;

/** Before the core reported its engines (browser / mock mode, or the first milliseconds): nothing
 *  resolved, nothing set. Mirrors `EngineStatus::default()` on the Rust side. */
export function emptyEngineStatus(): EngineStatus {
  return {
    asr_provider: "builtin",
    asr_ready: false,
    asr_model: "",
    asr_host: "",
    local_ready: false,
    live_ready: false,
    effective_output_mode: "whole_take",
    refine_enabled: true,
    refine_ready: false,
    refine_model: "",
    refine_host: "",
    inject: "paste",
    providers: [],
  };
}

/** Whether dictation can start with the resolved recognition (the one readiness rule the home
 *  page, the title-bar readout and the engines pane share). */
export function engineReady(status: EngineStatus): boolean {
  return status.asr_ready;
}

/** Whether the core has reported its engines yet (the status starts empty). */
export function enginesReported(status: EngineStatus): boolean {
  return status.providers.length > 0;
}

/** The provider card of `id`, if this build offers it. */
export function providerStatus(status: EngineStatus, id: ProviderId): ProviderStatus | undefined {
  return status.providers.find((p) => p.id === id);
}

/** Why a provider probe failed (`voltip_core::providers::ProbeFailure`). */
export const PROBE_FAILURES = [
  "unsupported",
  "invalid_url",
  "key_missing",
  "unauthorized",
  "unreachable",
  "timeout",
  "http_status",
  "bad_response",
  "refused",
] as const;
export const probeFailureSchema = z.enum(PROBE_FAILURES);
export type ProbeFailure = z.infer<typeof probeFailureSchema>;

/** `UiEvent::ProviderProbe` without its tag: the answer to one `provider_probe`. Flat on the wire
 *  (`result: ok` with `models` + `latency_ms`, or `result: failed` with `reason` [+ `status`]). */
export const probeReportSchema = z.object({
  provider: providerIdSchema,
  kind: serviceKindSchema,
  result: z.enum(["ok", "failed"]),
  models: z.array(z.string()).optional(),
  latency_ms: z.number().int().nonnegative().optional(),
  reason: probeFailureSchema.optional(),
  status: z.number().int().optional(),
  /** What the service said, or the connection's error (docs/dictation.md §3.12); absent when it
   *  adds nothing to the reason. */
  detail: z.string().optional(),
});
export type ProbeReport = z.infer<typeof probeReportSchema>;

// ---- local models (docs/dictation.md §10) -------------------------------------------------

/** `voltip_asr_local::catalogue` engines: which recogniser a model runs on — transcribe.cpp for
 *  the Qwen3-ASR GGUF tiers, sherpa-onnx for the light tiers and the streaming preview; `silero_vad`
 *  is the auxiliary voice-activity model behind `vad_trim` (§12). */
export const MODEL_ENGINES = [
  "transcribe_cpp",
  "sense_voice",
  "paraformer",
  "zipformer_streaming",
  "silero_vad",
] as const;
export const modelEngineSchema = z.enum(MODEL_ENGINES);
export type ModelEngine = z.infer<typeof modelEngineSchema>;

/** Product tiers the settings dialog groups by (docs/dictation.md §10), in display order; the
 *  streaming tier is the live-preview model, not a recognition choice. `auxiliary` is the hidden
 *  `silero-vad` entry (§12): the core keeps it out of `UiState.models`, the wire still names it. */
export const MODEL_TIERS = [
  "balanced",
  "accurate",
  "light",
  "medical",
  "streaming",
  "auxiliary",
] as const;
export const modelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof modelTierSchema>;

/** What a model can do: whole-take recognition (`offline`), partial results (`streaming`), or
 *  voice-activity detection (`vad`, the auxiliary model that never shows up as a card).
 *  `whole_take_only` marks a recognition model every take on runs whole (MedASR, docs/dictation.md
 *  §10.10): the streaming output modes do not apply to it. */
export const MODEL_CAPABILITIES = ["offline", "streaming", "vad", "whole_take_only"] as const;
export const modelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

/** Why the package a model comes in could not be used (`voltip_core::models::PackageProblem`,
 *  docs/dictation.md §29.12): it does not unpack, these files are not in it, or these files in it
 *  are not the model's. */
export const packageProblemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("broken") }),
  z.object({ kind: z.literal("missing"), files: z.array(z.string()) }),
  z.object({ kind: z.literal("mismatched"), files: z.array(z.string()) }),
]);
export type PackageProblem = z.infer<typeof packageProblemSchema>;

/** `voltip_core::models::ModelInstallState` (`#[serde(tag = "kind")]`). */
export const modelInstallStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_installed") }),
  z.object({
    kind: z.literal("downloading"),
    received: z.number().nonnegative(),
    total: z.number().nonnegative(),
    /** The file currently streaming (`model.int8.onnx`). */
    file: z.string(),
  }),
  z.object({ kind: z.literal("verifying") }),
  z.object({
    kind: z.literal("installed"),
    path: z.string(),
    /** Unix seconds. */
    installed_at: z.number().nonnegative(),
  }),
  /** The `.part` files stay on disk; `model_download` resumes. `package`: the package the model
   *  comes in could not be used (§29.12), which the card says instead of `message`. */
  z.object({
    kind: z.literal("failed"),
    message: z.string(),
    package: packageProblemSchema.optional(),
  }),
  /** A manual import (`model_import`, docs/dictation.md §10) found catalogue files absent from
   *  the model's directory (or of another size) and files whose sha256 is not the catalogue's. */
  z.object({
    kind: z.literal("import_incomplete"),
    missing: z.array(z.string()),
    mismatched: z.array(z.string()),
  }),
]);
export type ModelInstallState = z.infer<typeof modelInstallStateSchema>;
export type ModelInstallKind = ModelInstallState["kind"];

/** One file of a catalogue model (`voltip_core::models::ModelFileView`): huggingface.co first, then
 *  hf-mirror.com, as the app tries them; none for a model that comes as a package. */
export const modelFileSchema = z.object({
  name: z.string(),
  size_bytes: z.number().nonnegative(),
  urls: z.array(z.string()),
});
export type ModelFile = z.infer<typeof modelFileSchema>;

/** The package a model comes in (`voltip_core::models::ModelPackageView`, docs/dictation.md
 *  §29.12): its file name and its public addresses. Put into the model's folder, the import unpacks
 *  it. */
export const modelPackageSchema = z.object({
  name: z.string(),
  urls: z.array(z.string()),
});
export type ModelPackage = z.infer<typeof modelPackageSchema>;

/** Terms a model is published under (`voltip_core::model_terms::ModelTerms`). */
export const MODEL_TERMS = ["hai_def"] as const;
export const modelTermsSchema = z.enum(MODEL_TERMS);
export type ModelTerms = z.infer<typeof modelTermsSchema>;

/** The terms a model comes under and whether they were agreed to on this computer
 *  (`voltip_core::model_terms::ModelTermsView`, docs/dictation.md §10.10). */
export const modelTermsViewSchema = z.object({
  kind: modelTermsSchema,
  accepted: z.boolean(),
});
export type ModelTermsView = z.infer<typeof modelTermsViewSchema>;

/** One catalogue row plus its install state (`voltip_core::models::ModelState`, `UiState.models`). */
export const modelStateSchema = z.object({
  id: z.string(),
  /** Display name in the core's words (`均衡`); the UI prefers its dictionary by id under `en`. */
  name: z.string(),
  engine: modelEngineSchema,
  tier: modelTierSchema,
  /** `#[serde(default)]` on the Rust side: an empty list when a core did not report any. */
  capabilities: z.array(modelCapabilitySchema).default(() => []),
  languages: z.array(z.string()),
  size_bytes: z.number().nonnegative(),
  description: z.string(),
  recommended: z.boolean(),
  /** Where the files come from (`owner/name` on Hugging Face). */
  repo: z.string().default(""),
  /** The directory its files go into (`<models root>/<id>`): where a manual download puts them. */
  dir: z.string().default(""),
  /** Its files, primary first, with the public addresses to download each from. */
  files: z.array(modelFileSchema).default(() => []),
  /** Absent unless the model comes as one package of its files (§29.12). */
  package: modelPackageSchema.optional(),
  /** Absent unless the model comes under terms (MedASR, §10.10): it downloads once they were
   *  agreed to (`model_terms_accept`). */
  terms: modelTermsViewSchema.optional(),
  /** The model `Settings.engines` currently selects. */
  active: z.boolean(),
  state: modelInstallStateSchema,
});
export type ModelState = z.infer<typeof modelStateSchema>;

/** A move of the model library in progress (`voltip_core::models_location::ModelsMove`,
 *  docs/dictation.md §10.9). `total_bytes` is 0 while the move only renames (one disk). */
export const modelsMoveSchema = z.object({
  to: z.string(),
  moved_bytes: z.number().nonnegative(),
  total_bytes: z.number().nonnegative(),
});
export type ModelsMove = z.infer<typeof modelsMoveSchema>;

/** How the last move ended (`ModelsMoveOutcome`): moved (`deferred` old folders still in use are
 *  deleted at the next start), cancelled or failed, the library where it was in both. */
export const modelsMoveOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("moved"),
    dir: z.string(),
    deferred: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type ModelsMoveOutcome = z.infer<typeof modelsMoveOutcomeSchema>;

/** `UiState.models_location` (`voltip_core::models_location::ModelsLocationView`): where the
 *  model library is, a move in progress and how the last one ended; `available` is false without
 *  a library (the phone). */
export const modelsLocationViewSchema = z.object({
  available: z.boolean(),
  dir: z.string(),
  custom: z.boolean(),
  default_dir: z.string(),
  moving: modelsMoveSchema.nullable().default(null),
  last: modelsMoveOutcomeSchema.nullable().default(null),
});
export type ModelsLocationView = z.infer<typeof modelsLocationViewSchema>;
export const emptyModelsLocation = (): ModelsLocationView => ({
  available: false,
  dir: "",
  custom: false,
  default_dir: "",
  moving: null,
  last: null,
});

/** A model the user can pick for recognition (the streaming preview model is not one). */
export function isRecognitionModel(model: Pick<ModelState, "capabilities">): boolean {
  return model.capabilities.includes("offline");
}

/** A model under terms (MedASR, docs/dictation.md §10.10): only the person chooses it, nothing
 *  picks it on their behalf (a fallback model, 改用本机模型). */
export function isUnderTerms(model: Pick<ModelState, "terms">): boolean {
  return model.terms !== undefined;
}

/** A recognition model every take on runs whole (`whole_take_only`, docs/dictation.md §10.10). */
export function takesWholeRecordingsOnly(model: Pick<ModelState, "capabilities">): boolean {
  return model.capabilities.includes("whole_take_only");
}

/** The model that feeds the live preview (`capabilities: ["streaming"]`). */
export function isStreamingModel(model: Pick<ModelState, "capabilities">): boolean {
  return model.capabilities.includes("streaming");
}

export const deviceIdentityPublicSchema = z.object({
  device_id: z.string(),
  name: z.string(),
  platform: platformSchema,
  public_key: hexKeySchema,
  fingerprint: z.string(),
});
export type DeviceIdentityPublic = z.infer<typeof deviceIdentityPublicSchema>;

/** Where the relay in use comes from (`voltip_core::RelaySource`). */
export const relaySourceSchema = z.enum(["none", "builtin", "user"]);
export type RelaySource = z.infer<typeof relaySourceSchema>;

/** What kind of failure a connection to the relay met (`voltip_transport::FailureKind`). */
export const relayFailureKindSchema = z.enum([
  "timeout",
  "dns",
  "refused",
  "unreachable",
  "tls",
  "not_relay",
  "proxy",
  "version",
  "too_old",
  "ticket",
  "lost",
  "other",
]);
export type RelayFailureKind = z.infer<typeof relayFailureKindSchema>;

/** Why the relay connection last failed (`voltip_core::RelayFailure`, issue #193). */
export const relayFailureSchema = z.object({
  kind: relayFailureKindSchema,
  /** The transport's words: for a relay the user entered only (the build's own is never named). */
  detail: z.string().optional(),
  /** The lowest version the relay serves, with `too_old` (docs/pairing.md 「最低版本」). */
  min_version: z.string().optional(),
  /** Unix milliseconds. */
  at: z.number(),
});
export type RelayFailure = z.infer<typeof relayFailureSchema>;

export const relayStatusSchema = z.object({
  /** The relay the user entered; absent for the build's own relay (never named) and for none. */
  endpoint: z.string().optional(),
  source: relaySourceSchema.default("none"),
  state: connectionStateSchema,
  attempts: z.number().int().nonnegative(),
  /** Why the last attempt failed or the connection went down; absent once connected. */
  last_failure: relayFailureSchema.optional(),
});
export type RelayStatus = z.infer<typeof relayStatusSchema>;

export const failureReasonSchema = z.union([
  z.object({
    kind: z.enum([
      "timeout",
      "replay",
      "handshake",
      "protocol",
      "cancelled",
      "peer_left",
      "identity_changed",
    ]),
  }),
  z.object({ kind: z.literal("relay"), code: z.string() }),
]);
export type FailureReason = z.infer<typeof failureReasonSchema>;

export const PAIRING_PHASES = [
  "idle",
  "creating_session",
  "waiting_for_peer",
  "key_exchange",
  "awaiting_verification",
  "trusted",
  "expired",
  "rejected",
] as const;

export const pairingStateSchema = z.union([
  z.object({ state: z.enum(PAIRING_PHASES) }),
  z.object({ state: z.literal("failed"), reason: failureReasonSchema }),
]);
export type PairingState = z.infer<typeof pairingStateSchema>;

export const safetyCodeSchema = z.object({
  words: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  fingerprint: z.string(),
});
export type SafetyCode = z.infer<typeof safetyCodeSchema>;

export const deviceInfoSchema = z.object({
  device_id: z.string(),
  name: z.string(),
  platform: platformSchema,
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

export const snapshotSchema = z.object({
  state: pairingStateSchema,
  session_id: z.string().optional(),
  code: z.string().optional(),
  ticket_uri: z.string().optional(),
  expires_at: z.number().optional(),
  remaining_secs: z.number().optional(),
  safety_code: safetyCodeSchema.optional(),
  peer: deviceInfoSchema.optional(),
  local_confirmed: z.boolean(),
  peer_confirmed: z.boolean(),
  /** The phone proved it scanned the QR code (docs/pairing.md 「扫码配对只在手机上确认」): the
   *  computer confirmed by itself, and only the phone's user confirms. */
  scanned: z.boolean().default(false),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const trustedDeviceSchema = z.object({
  device_id: z.string(),
  name: z.string(),
  platform: platformSchema,
  public_key: hexKeySchema,
  fingerprint: z.string(),
  trusted_at: z.number(),
  last_seen: z.number().optional(),
  /** On a computer: this phone gets the history and settings and uploads its own records
   *  (docs/dictation.md §20.8). Records from before the switch read as on. */
  sync: z.boolean().default(true),
  /** Goes up with every switch and re-pair. */
  sync_gen: z.number().int().nonnegative().default(0),
});
export type TrustedDevice = z.infer<typeof trustedDeviceSchema>;

/** Most phones a computer syncs with, and most computers a phone syncs with
 *  (`voltip_identity::MAX_SYNC_PEERS`). */
export const MAX_SYNC_PEERS = 5;

export const deviceConnectionSchema = z.union([
  z.object({ state: z.enum(["offline", "connecting"]) }),
  z.object({ state: z.literal("online") }),
  z.object({
    state: z.literal("identity_changed"),
    presented_fingerprint: z.string(),
  }),
]);
export type DeviceConnection = z.infer<typeof deviceConnectionSchema>;

export const deviceViewSchema = z.object({
  device: trustedDeviceSchema,
  connection: deviceConnectionSchema,
});
export type DeviceView = z.infer<typeof deviceViewSchema>;

/** A phone's record: only a phone has a sync switch (docs/dictation.md §20.8). */
export function isPhone(view: DeviceView): boolean {
  return view.device.platform === "android" || view.device.platform === "ios";
}

/** Whether this computer syncs its history and settings to any paired phone (§20.8). */
export function syncsToPhones(devices: readonly DeviceView[]): boolean {
  return devices.some((d) => isPhone(d) && d.device.sync);
}

/** What the hotkey can do in the session the desktop runs in (`voltip_core::ui::HotkeyCapabilities`). */
export const hotkeyCapabilitiesSchema = z.object({
  /** The shell can register a global chord here (not on a pure Wayland session). */
  global: z.boolean(),
  /** The chord fires whichever window has the focus (under XWayland only X11 windows). */
  everywhere: z.boolean(),
  /** Presses and releases both arrive, so press-and-hold activation works. */
  hold: z.boolean(),
  /** What a desktop or compositor shortcut runs to start and stop a take. */
  toggle_command: z.string(),
  /** The same for voice edit. */
  edit_toggle_command: z.string(),
  /** The same for the home key (docs/dictation.md §36); empty from a shell that did not say. */
  home_toggle_command: z.string().default(""),
  /** The same for the translation and the question (docs/dictation.md §39.4). */
  translate_toggle_command: z.string().default(""),
  ask_toggle_command: z.string().default(""),
  /** What translates the selected text (docs/dictation.md §39.11); empty from a shell that did not
   *  say. */
  translate_selection_command: z.string().default(""),
  /** The lone keys the shell can watch here (§13.1); empty without an input hook (pure Wayland). */
  solo_keys: z.array(soloKeySchema).default(() => []),
  /** The second keys that can join the lone key here (§13.1); empty where the shell cannot keep
   *  them from the application in front. */
  solo_combos: z.array(soloComboSchema).default(() => []),
  /** The keyboard layout types characters with the right Alt key (AltGr): it is no lone key. */
  altgr: z.boolean().default(false),
});
export type HotkeyCapabilities = z.infer<typeof hotkeyCapabilitiesSchema>;

/** What the recorder's input hook heard (`voltip_core::CapturedKeys`, docs/dictation.md §39.9):
 *  a lone key, the lone key with a second key held after it, or a chord in the core's spelling. */
export const capturedKeysSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("solo"), key: soloKeySchema }),
  z.object({ kind: z.literal("solo_combo"), key: soloKeySchema, combo: soloComboSchema }),
  z.object({ kind: z.literal("chord"), hotkey: z.string() }),
]);
export type CapturedKeys = z.infer<typeof capturedKeysSchema>;

/** What the desktop shell reports about the OS-level hotkey registration (`voltip_core::ui::HotkeyStatus`). */
export const hotkeyStatusSchema = z.object({
  registered: z.string().optional(),
  error: z.string().optional(),
  pressed: z.boolean(),
  /** The recorder is open: the shell suspended the OS registration until it closes. */
  capturing: z.boolean().optional(),
  /** The shell's input hook records too, and says what it heard in `captured`; `false` while
   *  recording leaves the page to record chords by itself (docs/dictation.md §39.9). */
  capture_hook: z.boolean().optional(),
  /** What that hook heard since the recording began; the newest set of keys stands. */
  captured: capturedKeysSchema.optional(),
  backend: z.string(),
  /** The voice-edit chord (docs/dictation.md §19): registered, or why not (a conflict, pure
   *  Wayland, the same chord as dictation). Both absent while it is off. */
  edit_registered: z.string().optional(),
  edit_error: z.string().optional(),
  /** Rust always sends it (all `false` and empty until the shell reports); absent in old payloads. */
  capabilities: hotkeyCapabilitiesSchema.optional(),
  /** The lone-key trigger (docs/dictation.md §13.1): the key the input hook watches, or why the
   *  chosen one is not watched; both absent while it is off. */
  solo_registered: soloKeySchema.optional(),
  solo_error: z.string().optional(),
  /** The lone key's input hook is gone and being brought back (docs/dictation.md §29), and why;
   *  the settings page words it in the interface's language. Absent while the hook runs. */
  solo_loss: soloLossSchema.optional(),
  /** The lone key is held down on its own (Rust always sends it; absent in old payloads). */
  solo_pressed: z.boolean().optional(),
  /** The 复制上一条结果 chord (docs/dictation.md §28): registered, or why not; both absent while
   *  none is set. */
  copy_last_registered: z.string().optional(),
  copy_last_error: z.string().optional(),
  /** The 从选中文字学习 chord (docs/dictation.md §35): registered, or why not; both absent while
   *  none is set. */
  learn_registered: z.string().optional(),
  learn_error: z.string().optional(),
  /** The home key's chord (docs/dictation.md §36): registered, or why not; both absent while none
   *  is set. */
  home_registered: z.string().optional(),
  home_error: z.string().optional(),
  /** The chords of the translation and of the assistant (docs/dictation.md §39.4): registered, or
   *  why not; both absent while none is set. */
  translate_registered: z.string().optional(),
  translate_error: z.string().optional(),
  ask_registered: z.string().optional(),
  ask_error: z.string().optional(),
  /** The same for the chord that translates the selected text (docs/dictation.md §39.11). */
  translate_selection_registered: z.string().optional(),
  translate_selection_error: z.string().optional(),
  /** Why the second keys of the translation and the question do not work (§13.1): this platform
   *  cannot watch them, or no lone key is watched. */
  combos_error: z.string().optional(),
  /** When the lone key's input hook last came back by itself after the system took it away
   *  (docs/dictation.md §29), in ms since the epoch; absent until it has. */
  solo_recovered_at: z.number().int().nonnegative().optional(),
  /** Esc cancels a running take here (docs/dictation.md §5). `false` where the shell cannot take
   *  the key from the system (a pure Wayland session), and once the system refused it: the pages
   *  name Esc only while this is true. Rust always sends it; absent in old payloads. */
  cancel_key_active: z.boolean().optional(),
});
export type HotkeyStatus = z.infer<typeof hotkeyStatusSchema>;

/** Before the shell has reported anything (browser / mock mode, or the first milliseconds). */
export function emptyHotkeyStatus(): HotkeyStatus {
  return { pressed: false, capturing: false, backend: "" };
}

// ---- auto-update (docs/frontend.md §7) --------------------------------------------------

// ---- platform queries (docs/dictation.md §15; `voltip_platform`) ----

/** `voltip_platform::HostOs`. */
export const hostOsSchema = z.enum(["macos", "windows", "linux", "other"]);
export type HostOs = z.infer<typeof hostOsSchema>;

/** `voltip_platform::Permission`. */
export const PERMISSIONS = ["microphone", "accessibility"] as const;
export const permissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof permissionSchema>;

/** `voltip_platform::PermissionState`. */
export const PERMISSION_STATES = ["granted", "denied", "not_determined", "not_applicable"] as const;
export const permissionStateSchema = z.enum(PERMISSION_STATES);
export type PermissionState = z.infer<typeof permissionStateSchema>;

/** Only this installation can authorise its login item. Never included in UiState or backups. */
export const desktopStartupSchema = z.object({
  background: z.boolean(),
  recovery: z.enum(["tray", "launcher", "none"]),
  launcher_confirmed: z.boolean(),
  login: z.enum(["off", "visible", "hidden", "disabled", "stale", "conflict", "unavailable"]),
});
export type DesktopStartup = z.infer<typeof desktopStartupSchema>;
export type StartupChange =
  | { kind: "close"; background: boolean; confirm: boolean }
  | { kind: "login"; enabled: boolean; hidden: boolean; confirm: boolean }
  | { kind: "quit" };

/** `voltip_platform::PermissionReport`: the `permissions_status` answer. */
export const permissionReportSchema = z.object({
  platform: hostOsSchema,
  microphone: permissionStateSchema,
  accessibility: permissionStateSchema,
});
export type PermissionReport = z.infer<typeof permissionReportSchema>;

/** Every permission `not_applicable`: what Linux and the phone answer. */
export function notApplicablePermissions(platform: HostOs): PermissionReport {
  return {
    platform,
    microphone: "not_applicable",
    accessibility: "not_applicable",
  };
}

/** `true` when the platform gates nothing (the onboarding step says so and moves on). */
export function nothingToGrant(report: PermissionReport): boolean {
  return PERMISSIONS.every((p) => report[p] === "not_applicable");
}

/** Mirror of `voltip_platform::onboarding_gate`: the permissions that block "continue".
 *  Microphone blocks only when denied (the OS prompts on first use otherwise); Accessibility
 *  blocks when denied or never asked (macOS never prompts by itself). */
export function onboardingGate(report: PermissionReport): Permission[] {
  return PERMISSIONS.filter((p) => {
    const state = report[p];
    if (state === "granted" || state === "not_applicable") return false;
    // Accessibility blocks while denied or never asked; the microphone only while denied.
    return p === "accessibility" || state === "denied";
  });
}

/** Mirror of `voltip_platform::PollPlan::DEFAULT`: re-read every second, stop after three
 *  consecutive failed queries. */
export const PERMISSION_POLL_INTERVAL_MS = 1000;
export const PERMISSION_POLL_MAX_ERRORS = 3;

/** `voltip_platform::IntegrityLevel` (Windows token integrity, ordered low → high). */
export const integrityLevelSchema = z.enum([
  "untrusted",
  "low",
  "medium",
  "medium_plus",
  "high",
  "system",
  "protected_process",
]);
export type IntegrityLevel = z.infer<typeof integrityLevelSchema>;

/** `voltip_platform::InjectDecision`. */
export const INJECT_DECISIONS = [
  "proceed",
  "elevated_target",
  "secure_desktop",
  "unknown",
] as const;
export const injectDecisionSchema = z.enum(INJECT_DECISIONS);
export type InjectDecision = z.infer<typeof injectDecisionSchema>;

/** `voltip_platform::InjectPreflight`: the `inject_preflight` answer. `checked` is `false` on
 *  hosts without UIPI (macOS, Linux), where the decision is always `proceed`. */
export const injectPreflightSchema = z.object({
  platform: hostOsSchema,
  checked: z.boolean(),
  decision: injectDecisionSchema,
  target_process: z.string().nullable(),
  self_level: integrityLevelSchema.nullable(),
  target_level: integrityLevelSchema.nullable(),
});
export type InjectPreflight = z.infer<typeof injectPreflightSchema>;

/** The unchecked `proceed` answer of a host without UIPI. */
export function uncheckedPreflight(platform: HostOs): InjectPreflight {
  return {
    platform,
    checked: false,
    decision: "proceed",
    target_process: null,
    self_level: null,
    target_level: null,
  };
}

/** `voltip_core::paste::MAX_PASTE_TEXT_CHARS`: most characters `paste_text` takes. */
export const MAX_PASTE_TEXT_CHARS = 50_000;

/** `voltip_core::paste::CopyReason`: why a paste left the text on the clipboard instead. */
export const COPY_REASONS = [
  "no_probe",
  "timeout",
  "target_changed",
  "clipboard_only",
  "paste_failed",
] as const;
export const copyReasonSchema = z.enum(COPY_REASONS);
export type CopyReason = z.infer<typeof copyReasonSchema>;

/** `voltip_core::paste::PasteFailure`: why a paste neither pasted nor copied. */
export const PASTE_FAILURES = ["busy", "invalid", "timeout", "inject", "unsupported"] as const;
export const pasteFailureSchema = z.enum(PASTE_FAILURES);
export type PasteFailure = z.infer<typeof pasteFailureSchema>;

/** `voltip_core::paste::PasteOutcome` (`#[serde(tag = "kind")]`): the `paste_text` answer. */
export const pasteOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pasted") }),
  z.object({ kind: z.literal("copied"), reason: copyReasonSchema }),
  z.object({ kind: z.literal("failed"), reason: pasteFailureSchema }),
]);
export type PasteOutcome = z.infer<typeof pasteOutcomeSchema>;

/** `voltip_core::update::UpdateStatus` (`#[serde(tag = "state")]`). */
export const updateStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.literal("checking") }),
  z.object({
    state: z.literal("up_to_date"),
    version: z.string(),
    checked_at: z.number(),
  }),
  z.object({
    state: z.literal("available"),
    version: z.string(),
    current: z.string(),
    notes: z.string().optional(),
    date: z.string().optional(),
  }),
  z.object({
    state: z.literal("downloading"),
    version: z.string(),
    received: z.number().nonnegative(),
    total: z.number().nonnegative().optional(),
  }),
  z.object({ state: z.literal("ready"), version: z.string() }),
  z.object({ state: z.literal("installing"), version: z.string() }),
  z.object({ state: z.literal("failed"), message: z.string() }),
  /** Updated by the app store it was installed from (Google Play): the phone only points there. */
  z.object({ state: z.literal("store"), version: z.string() }),
  /** This build was packaged without an update endpoint / public key. */
  z.object({ state: z.literal("disabled") }),
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;
export type UpdateState = UpdateStatus["state"];

/** Before the core reported anything about updates (and what a state without the field parses to). */
export function idleUpdate(): UpdateStatus {
  return { state: "idle" };
}

/** `UiEvent { type: "update", ...UpdateStatus }`: the status flattened next to `type`, one object
 *  per variant so both discriminators (`type`, `state`) stay literal. */
const UPDATE_TYPE = z.literal("update");
const updateEventSchema = z.discriminatedUnion("state", [
  updateStatusSchema.options[0].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[1].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[2].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[3].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[4].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[5].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[6].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[7].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[8].extend({ type: UPDATE_TYPE }),
  updateStatusSchema.options[9].extend({ type: UPDATE_TYPE }),
]);

/** Why a phone's take ended without delivering (`voltip_core::phone::PhoneTakeFailure`): the
 *  first four come from the desktop, `microphone` / `offline` are the phone's own. */
export const PHONE_TAKE_FAILURES = [
  "busy",
  "unavailable",
  "no_speech",
  "failed",
  "microphone",
  "offline",
] as const;
export const phoneTakeFailureSchema = z.enum(PHONE_TAKE_FAILURES);
export type PhoneTakeFailure = z.infer<typeof phoneTakeFailureSchema>;

/** Where the phone's take is (`voltip_core::phone::PhoneTakeState`, docs/dictation.md §20). */
export const phoneTakeStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("starting") }),
  z.object({ state: z.literal("listening") }),
  z.object({ state: z.literal("processing") }),
  z.object({ state: z.literal("done"), text: z.string(), pasted: z.boolean() }),
  z.object({
    state: z.literal("failed"),
    code: phoneTakeFailureSchema,
    message: z.string(),
    /** What the computer recognised but could not insert; it is in the computer's history
     *  (docs/dictation.md §20.2, 2026-10-13). Absent when nothing was recognised. */
    text: z.string().optional(),
  }),
  z.object({ state: z.literal("cancelled") }),
]);
export type PhoneTakeState = z.infer<typeof phoneTakeStateSchema>;

/** The phone's current or last take to a desktop (`UiState.phone_take`). */
export const phoneTakeViewSchema = z.object({
  /** The desktop (hex public key, as `DeviceView.device.public_key`). */
  device: z.string(),
  take: z.number().int().nonnegative(),
  /** When the phone started it (Unix ms). */
  started_at: z.number().int().nonnegative(),
  state: phoneTakeStateSchema,
  /** The audio goes out as Opus (docs/dictation.md §20.1); absent before it = PCM. */
  opus: z.boolean().optional(),
});
export type PhoneTakeView = z.infer<typeof phoneTakeViewSchema>;

/** Where a phone's text came from (`voltip_protocol::app::PhoneTextSource`, §20.6). */
export const PHONE_TEXT_SOURCES = ["typed", "clipboard"] as const;
export type PhoneTextSource = (typeof PHONE_TEXT_SOURCES)[number];
/** `voltip_core::phone::MAX_PHONE_TEXT_CHARS`. */
export const MAX_PHONE_TEXT_CHARS = 10_000;
/** Why a sent text did not arrive (`SentTextFailure`); the last two are the phone's own. */
export const SENT_TEXT_FAILURES = [
  "busy",
  "unavailable",
  "failed",
  "offline",
  "no_answer",
] as const;
export const sentTextStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("sending") }),
  z.object({ state: z.literal("queued") }),
  z.object({ state: z.literal("delivered"), pasted: z.boolean() }),
  z.object({
    state: z.literal("failed"),
    code: z.enum(SENT_TEXT_FAILURES),
    message: z.string(),
  }),
]);
export type SentTextState = z.infer<typeof sentTextStateSchema>;
/** A text the phone sent to a desktop (`voltip_core::phone::SentText`, docs/dictation.md §20.6). */
export const sentTextSchema = z.object({
  id: z.number().int().nonnegative(),
  /** The desktop (hex public key). */
  device: z.string(),
  device_name: z.string(),
  body: z.string(),
  source: z.enum(PHONE_TEXT_SOURCES),
  /** Unix ms. */
  sent_at: z.number().int().nonnegative(),
  state: sentTextStateSchema,
});
export type SentText = z.infer<typeof sentTextSchema>;

/** No further answer is expected for this text. */
export function sentTextFinal(state: SentTextState): boolean {
  return state.state === "delivered" || state.state === "failed";
}

/** The take is over (delivered, refused, cancelled). */
export function phoneTakeFinal(state: PhoneTakeState): boolean {
  return state.state === "done" || state.state === "failed" || state.state === "cancelled";
}

/** A GPU the local engines can run on (`voltip_core::ui::GpuDevice`, docs/dictation.md §10.6). */
export const gpuDeviceSchema = z.object({
  /** Backend device name (`Metal`, `Vulkan0`): what `EngineSettings.local_gpu` stores. */
  name: z.string(),
  description: z.string(),
  kind: z.string(),
  memory_mb: z.number().int().nonnegative().default(0),
  integrated: z.boolean().default(false),
});
export type GpuDevice = z.infer<typeof gpuDeviceSchema>;

/** What the local models can run on (`voltip_core::ui::HardwareStatus`); shell-owned, empty until
 *  the desktop reports and always on the phone. */
export const hardwareStatusSchema = z.object({
  cpu_threads: z.number().int().nonnegative().default(0),
  gpus: z.array(gpuDeviceSchema).default(() => []),
});
export type HardwareStatus = z.infer<typeof hardwareStatusSchema>;

// ---- connectivity self-check (docs/pairing.md; `voltip_core::connectivity`) -------------

/** The relay probe: a Voltip relay answered `hello`, or why not. */
export const probeResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("ok"), ms: z.number().int().nonnegative() }),
  z.object({ result: z.literal("timeout") }),
  z.object({ result: z.literal("refused") }),
  z.object({
    result: z.literal("failed"),
    /** The transport's words; empty for the build's own relay. */
    reason: z.string(),
    kind: relayFailureKindSchema.default("other"),
  }),
]);
export type ProbeResult = z.infer<typeof probeResultSchema>;

export const peerCheckSchema = z.object({
  public_key: hexKeySchema,
  name: z.string(),
  /** Its secure channel is up. */
  online: z.boolean(),
  /** Round trip of an encrypted ping on that channel. */
  rtt_ms: z.number().int().nonnegative().optional(),
});
export type PeerCheck = z.infer<typeof peerCheckSchema>;

export const connectivityReportSchema = z.object({
  /** Unix milliseconds. */
  checked_at: z.number(),
  relay: z.object({
    configured: z.boolean(),
    result: probeResultSchema.optional(),
  }),
  peers: z.array(peerCheckSchema),
});
export type ConnectivityReport = z.infer<typeof connectivityReportSchema>;

export const connectivityStatusSchema = z.object({
  running: z.boolean(),
  report: connectivityReportSchema.optional(),
});
export type ConnectivityStatus = z.infer<typeof connectivityStatusSchema>;

/** A computer's settings as its phones show them, read-only (`voltip_core::sync::Profile`,
 *  docs/dictation.md §20.8). The computer's language and theme are shown, never followed. */
export const mirrorProfileSchema = z.object({
  locale: localeSettingSchema,
  theme: themeIdSchema,
  follow_system_theme: z.boolean(),
  asr_provider: providerIdSchema,
  /** As the computer's title bar names it (at most 256 characters). */
  asr_model: z.string(),
  local_model: z.string().optional(),
  refine_enabled: z.boolean(),
  llm_provider: providerIdSchema.optional(),
  refine_model: z.string(),
  /** Why the polish cannot run with the service chosen; absent while it can, and from a computer
   *  released before the field. */
  refine_issue: engineIssueSchema.optional(),
  preset: presetIdSchema,
  presets: z.array(customPresetSchema),
  dictionary: z.array(dictionaryEntrySchema),
  rules: z.array(replacementRuleSchema),
  scenes: z.array(sceneSchema),
});
export type MirrorProfile = z.infer<typeof mirrorProfileSchema>;

export const MIRROR_SYNC_STATES = [
  "syncing",
  "up_to_date",
  "offline",
  "revoked",
  "needs_upgrade",
  "limit",
] as const;
export const mirrorSyncStateSchema = z.enum(MIRROR_SYNC_STATES);
export type MirrorSyncState = z.infer<typeof mirrorSyncStateSchema>;

/** One computer as the phone's 记录 and 设置 › 电脑 show it (`voltip_core::sync::MirrorView`). */
export const mirrorViewSchema = z.object({
  /** The computer's key in hex: what the copy queries name. */
  desktop: hexKeySchema,
  name: z.string(),
  state: mirrorSyncStateSchema,
  entries: z.number().int().nonnegative(),
  synced_at_ms: z.number().nonnegative().optional(),
  /** The settings without the four lists (`mirror_profile` has them). */
  profile: mirrorProfileSchema.optional(),
});
export type MirrorView = z.infer<typeof mirrorViewSchema>;

/** `mirror_history_entry`: one entry of a copy, and whether it arrived shortened. */
export const mirrorEntrySchema = z.object({
  entry: historyEntrySchema,
  shortened: z.boolean(),
});
export type MirrorEntry = z.infer<typeof mirrorEntrySchema>;

export const uiStateSchema = z.object({
  identity: deviceIdentityPublicSchema.nullable(),
  settings: settingsSchema,
  secret_backend: z.string(),
  /** The app version (`""` until the core is ready). */
  app_version: z.string().default(""),
  relay: relayStatusSchema,
  pairing: snapshotSchema,
  devices: z.array(deviceViewSchema),
  hotkey: hotkeyStatusSchema.default(emptyHotkeyStatus),
  dictation: dictationStatusSchema.default(idleDictation),
  /** The newest `HISTORY_RECENT` entries, newest first; the rest through the history queries. */
  history_recent: z.array(historyEntrySchema).default(() => []),
  /** Entries in the history. */
  history_total: z.number().int().nonnegative().default(0),
  /** The kept recordings (docs/dictation.md §26); not available on the phone. */
  audio_cache: audioCacheViewSchema.default(emptyAudioCache),
  /** The files being imported (docs/dictation.md §31); not available on the phone. */
  imports: importsViewSchema.default(emptyImports),
  engines: engineStatusSchema.default(emptyEngineStatus),
  update: updateStatusSchema.default(idleUpdate),
  /** The local model catalogue with install states; `[]` on the phone (no local models there). */
  models: z.array(modelStateSchema).default(() => []),
  /** Where that library is (§10.9); not available on the phone. */
  models_location: modelsLocationViewSchema.default(emptyModelsLocation),
  /** The automatic backups (§4.6.1); not available on the phone. */
  auto_backup: autoBackupViewSchema.default(emptyAutoBackup),
  /** The last 试识别 (§30.5); `null` before the first. */
  recognition_trial: trialViewSchema.nullable().default(null),
  /** The personal dictionary and the replacement rules (§16), in order; `[]` on the phone. */
  dictionary: z.array(dictionaryEntrySchema).default(() => []),
  dictionary_profiles: dictionaryCatalogSchema.optional(),
  rules: z.array(replacementRuleSchema).default(() => []),
  /** The pairs the learning suggestions leave out (§16.10); `[]` until one is ignored, and on the
   *  phone. */
  vocabulary_ignored: z.array(ignoredPairSchema).default(() => []),
  /** The pill's notice after a 从选中文字学习 (§35); absent while there is none, and on the phone. */
  learn_notice: learnNoticeSchema.nullable().optional(),
  /** The scenes (§18), in matching order; `[]` on the phone. */
  scenes: z.array(sceneSchema).default(() => []),
  /** The custom presets (§21), in the order they were made; `[]` on the phone. The built-in
   *  presets are the interface's own. */
  presets: z.array(customPresetSchema).default(() => []),
  /** The phone's current or last take streamed to a desktop (§20); absent on the desktop. */
  phone_take: phoneTakeViewSchema.optional(),
  /** The texts this phone sent (§20.6), newest first; always empty on the desktop. */
  sent_texts: z.array(sentTextSchema).default(() => []),
  /** What the local models can run on (§10.6); empty until the desktop shell reports. */
  hardware: hardwareStatusSchema.default(() => ({ cpu_threads: 0, gpus: [] })),
  /** The connectivity self-check: running, and the last report. */
  connectivity: connectivityStatusSchema.default(() => ({ running: false })),
  /** Phone: its copies of its computers (docs/dictation.md §20.8); absent on the desktop. */
  mirrors: z.array(mirrorViewSchema).default(() => []),
  /** Phone: its own records too large to upload to a computer. */
  phone_outbox_too_large: z.array(z.string()).default(() => []),
  /** The local speech service the app hosts (docs/dictation.md §23.6); not available on the phone. */
  serve: serveStatusSchema.default(() => ({ available: false, phase: "off" as const })),
  /** The proxy's password and the system's proxy (docs/dictation.md §24). */
  network: networkStatusSchema.default(() => ({ proxy_password: false })),
  /** The Home Assistant token's presence and the name sync (docs/dictation.md §36). */
  home: homeStatusSchema.default(emptyHomeStatus),
  /** The local MCP service the app hosts (docs/dictation.md §25); not available on the phone. */
  mcp: mcpStatusSchema.default(emptyMcpStatus),
  /** The built-in clean-up service's notice (docs/dictation.md §3.6); absent when there is
   *  nothing to say. */
  refine_notice: refineNoticeSchema.optional(),
  /** The notice that the built-in clean-up stopped (docs/dictation.md §3.19); absent when there is
   *  nothing to say, or once the user closed it. */
  refine_retired: refineRetiredSchema.optional(),
  /** The day the built-in clean-up closes (docs/dictation.md §3.19); absent in a build without it,
   *  once it has closed, and from an older core. */
  refine_closing: refineClosingSchema.optional(),
  /** Which automatic prompt is due (docs/dictation.md §40); absent until the core said, and from an
   *  older core. */
  prompts: promptsViewSchema.optional(),
  /** The built-in service's usage today and this device's record (docs/dictation.md §27). */
  usage: usageViewSchema.default(emptyUsageView),
  /** The settings hold the keys recommended for this computer (docs/dictation.md §39.5); `true`
   *  also where none are recommended (the phone) and from an older core. */
  recommended_keys: z.boolean().default(true),
});
export type UiState = z.infer<typeof uiStateSchema>;

// serde internally-tagged newtype variants flatten struct payloads next to `type`; the one
// array payload (`devices`) is wrapped by the Rust side as `{ type: "devices", devices: [...] }`.
export const uiEventSchema = z.discriminatedUnion("type", [
  uiStateSchema.extend({ type: z.literal("state") }),
  deviceIdentityPublicSchema.extend({ type: z.literal("identity") }),
  settingsSchema.extend({ type: z.literal("settings") }),
  relayStatusSchema.extend({ type: z.literal("relay") }),
  snapshotSchema.extend({ type: z.literal("pairing") }),
  z.object({ type: z.literal("devices"), devices: z.array(deviceViewSchema) }),
  trustedDeviceSchema.extend({ type: z.literal("trusted") }),
  /** A trusted device unpaired this one; the next `devices` event no longer lists it. */
  trustedDeviceSchema.extend({ type: z.literal("unpaired") }),
  /** The connectivity self-check started (`running`) or finished (`report`). */
  connectivityStatusSchema.extend({ type: z.literal("connectivity") }),
  /** The local speech service started, stopped or failed to start (§23.6). */
  serveStatusSchema.extend({ type: z.literal("serve") }),
  /** The proxy's password was saved or removed, or the system's proxy read again (§24). */
  networkStatusSchema.extend({ type: z.literal("network") }),
  /** The Home Assistant token was saved or removed, or a name sync ended (§36). */
  homeStatusSchema.extend({ type: z.literal("home") }),
  /** The answer to one `home_probe` (§36; not folded into the state). */
  homeProbeReportSchema.extend({ type: z.literal("home_probe") }),
  /** The MCP service started, stopped or failed, a client came, or the activity changed (§25). */
  mcpStatusSchema.extend({ type: z.literal("mcp") }),
  z.object({
    type: z.literal("identity_changed"),
    previous: trustedDeviceSchema,
    presented_fingerprint: z.string(),
  }),
  z.object({ type: z.literal("message"), from: z.string(), body: z.string() }),
  /** The settings came to hold, or stopped holding, the recommended keys (§39.5). */
  z.object({ type: z.literal("recommended_keys"), in_force: z.boolean() }),
  /** `switch_refused` (§39.4): a second key or the pill asked the recording take for another purpose
   *  and did not get it. `errorEventText` says it in the interface's language, and the pill shows it
   *  for a few seconds. */
  z.object({
    type: z.literal("error"),
    message: z.string(),
    switch_refused: switchRefusalSchema.optional(),
  }),
  hotkeyStatusSchema.extend({ type: z.literal("hotkey") }),
  dictationStatusSchema.extend({ type: z.literal("dictation") }),
  z.object({
    type: z.literal("history"),
    recent: z.array(historyEntrySchema),
    total: z.number().int().nonnegative(),
  }),
  engineStatusSchema.extend({ type: z.literal("engines") }),
  probeReportSchema.extend({ type: z.literal("provider_probe") }),
  updateEventSchema,
  /** Full catalogue push; download progress arrives folded into the list (≥ 250 ms / 1 MiB apart). */
  z.object({ type: z.literal("models"), models: z.array(modelStateSchema) }),
  /** Where the model library is, and a move of it, whole (§10.9). */
  modelsLocationViewSchema.extend({ type: z.literal("models_location") }),
  /** The whole dictionary / rule list after every change (§16). */
  z.object({
    type: z.literal("dictionary"),
    entries: z.array(dictionaryEntrySchema),
    profiles: dictionaryCatalogSchema.optional(),
  }),
  z.object({ type: z.literal("rules"), rules: z.array(replacementRuleSchema) }),
  /** The pairs the learning suggestions leave out, whole, after every change (§16.10). */
  z.object({ type: z.literal("vocabulary_ignored"), pairs: z.array(ignoredPairSchema) }),
  /** The pill's notice after a 从选中文字学习, whole, or `null` when it went (§35). */
  z.object({ type: z.literal("learn_notice"), notice: learnNoticeSchema.nullable() }),
  /** The whole scene list after every change (§18). */
  z.object({ type: z.literal("scenes"), scenes: z.array(sceneSchema) }),
  /** The custom presets, whole (§21). */
  z.object({
    type: z.literal("presets"),
    presets: z.array(customPresetSchema),
  }),
  /** The answer to one `presets_try`, by the id the request carried (not folded into the state). */
  z.object({
    type: z.literal("preset_try"),
    id: z.number().int().nonnegative(),
    outcome: presetTryOutcomeSchema,
  }),
  /** Where a `history_process` request is (§22; not folded into the state). */
  z.object({
    type: z.literal("history_process"),
    request_id: z.number().int().nonnegative(),
    id: z.string(),
    state: processStateSchema,
  }),
  /** The kept recordings, whole, after every change (§26). */
  audioCacheViewSchema.extend({ type: z.literal("audio_cache") }),
  /** The import queue, whole, after every change (§31). */
  importsViewSchema.extend({ type: z.literal("imports") }),
  /** The automatic backups, whole: the folder, a backup written or failed, the notice (§4.6.1). */
  autoBackupViewSchema.extend({ type: z.literal("auto_backup") }),
  /** Where the last 试识别 is (§30.5): running, its result, or why it gave none. */
  z.object({ type: z.literal("recognition_trial"), trial: trialViewSchema }),
  /** The phone's take to a desktop moved (§20); `null` before the first. */
  z.object({
    type: z.literal("phone_take"),
    take: phoneTakeViewSchema.nullable(),
  }),
  /** The phone's list of sent texts, whole (§20.6). */
  z.object({ type: z.literal("sent_texts"), texts: z.array(sentTextSchema) }),
  /** Phone: its copies of its computers, whole (docs/dictation.md §20.8). */
  z.object({ type: z.literal("mirrors"), mirrors: z.array(mirrorViewSchema) }),
  /** Phone: its records too large to upload. */
  z.object({ type: z.literal("phone_outbox"), too_large: z.array(z.string()) }),
  /** The built-in clean-up service's notice came or went (§3.6). */
  z.object({ type: z.literal("refine_notice"), notice: refineNoticeSchema.nullable() }),
  /** The notice that the built-in clean-up stopped came, changed or went (§3.19). */
  z.object({ type: z.literal("refine_retired"), notice: refineRetiredSchema.nullable() }),
  /** What there is to say about the built-in clean-up's closing came, changed or went (§3.19). */
  z.object({ type: z.literal("refine_closing"), closing: refineClosingSchema.nullable() }),
  /** Which automatic prompt is due, whole (§40). */
  z.object({ type: z.literal("prompts"), prompts: promptsViewSchema }),
  /** The built-in service's usage and this device's record, whole (§27). */
  usageViewSchema.extend({ type: z.literal("usage") }),
  /** What the local models can run on (§10.6), reported once by the desktop shell. */
  hardwareStatusSchema.extend({ type: z.literal("hardware") }),
  /** The core's answer to a paste from the history: the desktop shell waits for it, the webview
   *  reads `paste_text`'s own answer instead. */
  z.object({
    type: z.literal("paste_result"),
    request_id: z.number(),
    outcome: pasteOutcomeSchema,
  }),
]);
export type UiEvent = z.infer<typeof uiEventSchema>;
export type UiEventType = UiEvent["type"];

/** Tauri event channel name (`voltip_core::ui::UI_EVENT_NAME`). */
export const UI_EVENT_NAME = "voltip://event";

/** A microphone as `voltip-audio` enumerates it (cpal: WASAPI / CoreAudio / ALSA). */
export const audioDeviceSchema = z.object({
  /** Stable handle (the backend's device name). */
  id: z.string(),
  name: z.string(),
  is_default: z.boolean(),
  sample_rate_hz: z.number().int().positive().optional(),
  channels: z.number().int().positive().optional(),
});
export type AudioDevice = z.infer<typeof audioDeviceSchema>;

/** `voltip_audio::SystemAudio`: whether this computer can record what it plays (docs/dictation.md
 *  §22), and why not — macOS before 14.6, Linux without a PulseAudio server, or a platform
 *  without it (the phone). */
export const systemAudioSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available") }),
  z.object({ state: z.literal("macos_too_old"), version: z.string() }),
  z.object({ state: z.literal("no_sound_server") }),
  z.object({ state: z.literal("unsupported") }),
]);
export type SystemAudio = z.infer<typeof systemAudioSchema>;

/** `audio_outputs`: whether the computer's sound can be recorded, and the output devices it can be
 *  recorded from, default first (empty when the list could not be read). */
export const audioOutputsSchema = z.object({
  system_audio: systemAudioSchema,
  devices: audioDeviceSchema.array(),
});
export type AudioOutputs = z.infer<typeof audioOutputsSchema>;

/** One level-meter frame streamed from Rust through a Tauri `Channel` (≈ 30 Hz). */
export const levelFrameSchema = z.object({
  rms_dbfs: z.number(),
  peak_dbfs: z.number(),
  clipping: z.boolean(),
  sample_rate_hz: z.number().int().nonnegative(),
  channels: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
});
export type LevelFrame = z.infer<typeof levelFrameSchema>;

/** Who produced a hotkey edge (`voltip_core::dictation::activation::EdgeSource`). */
export const EDGE_SOURCES = ["hotkey", "cli", "ui"] as const;
export type EdgeSource = (typeof EDGE_SOURCES)[number];

/** `hotkey_edge` arguments: `atMs` is Unix milliseconds (`voltip_core::now_ms()`); the optional
 *  fields default on the Rust side (now / `ui` / `dictation` / not chorded / none joined);
 *  `purpose: "edit"` is the voice-edit key (docs/dictation.md §19), `purpose: "home"` the home key
 *  (§36), `"translate"` and `"ask"` the keys of §39; `chorded` is the desktop input hook's report
 *  that another key joined the held lone-key trigger (§13.1), `joined` that one of the second keys
 *  did, with the kind of take it asks for (§39.4).
 *  Declared apart from `CommandArgs` so the Rust contract test, which reads that interface line by
 *  line, sees one key per line. */
export type HotkeyEdgeArgs = {
  pressed: boolean;
  atMs?: number;
  source?: EdgeSource;
  purpose?: TakeKind;
  chorded?: boolean;
  joined?: TakeKind | null;
};

/** `settings_set_mode_keys` arguments (docs/dictation.md §39.4): the second key next to the lone
 *  key and a chord of its own, for the translation, for the question and for the translation of the
 *  selected text; `null` for none. The core checks all of them together: a clash changes none and
 *  comes back as an `error` event. */
export type SetModeKeysArgs = {
  translateCombo: SoloCombo | null;
  askCombo: SoloCombo | null;
  translateSelectionCombo: SoloCombo | null;
  translateHotkey: string | null;
  askHotkey: string | null;
  translateSelectionHotkey: string | null;
};

/** `settings_set_activation` arguments (docs/dictation.md §13). */
export type SetActivationArgs = {
  activation: Activation;
  holdThresholdMs: number;
  extraRecordingMs: number;
};

/** `dictionary_add` arguments: `historyId` names the history row the entry comes from. */
export type DictionaryAddArgs = {
  entry: DictionaryDraft;
  historyId?: string | null;
};

/** `vocabulary_preview` arguments: the text, and optionally one rule draft standing in. */
export type VocabularyPreviewArgs = {
  dictionaryIds?: string[];
  text: string;
  draft?: PreviewDraft | null;
};

/** `vocabulary_backtest` arguments (docs/dictation.md §16.9): the draft, the history entry the
 *  card was opened on (left out of the count), and how many recent takes to read (1–
 *  `MAX_BACKTEST_LIMIT`, `BACKTEST_LIMIT` when absent). */
export type VocabularyBacktestArgs = {
  draft: BacktestDraft;
  historyId?: string | null;
  limit?: number | null;
};

/** `vocabulary_suggestion_accept` arguments (docs/dictation.md §16.10): the pair, and the history
 *  entry of its first example (the new entry's source). */
export type SuggestionAcceptArgs = {
  destination?: DictionaryTarget;
  heard: string;
  polished: string;
  historyId: string;
};

/** `scenes_update` arguments (docs/dictation.md §18.6). */
export type ScenesUpdateArgs = { id: string; scene: SceneDraft };
export type PresetsUpdateArgs = { id: string; preset: PresetDraft };
/** `presets_try`: exactly one of `preset` (a saved preset) and `prompt` (the instruction being
 *  edited); the answer is a `preset_try` event with `id`. */
export type PresetsTryArgs = {
  id: number;
  preset: PresetId | null;
  prompt: string | null;
  text: string;
};

/** `settings_set_serve` arguments: the whole service setting. */
export type SetServeArgs = {
  enabled: boolean;
  port: number;
  preset: PresetId | null;
  scene: string | null;
};

/** `settings_set_proxy` arguments: the whole proxy setting, and the password for the keychain
 *  (`null` keeps the saved one, `""` removes it). */
export type SetProxyArgs = {
  mode: ProxyMode;
  server: string | null;
  username: string | null;
  noProxy: string;
  password: string | null;
};

/** `settings_set_mcp` arguments: the whole MCP service setting (docs/dictation.md §25). */
export type SetMcpArgs = {
  enabled: boolean;
  port: number;
  read: McpRead;
  historyRange: McpHistoryRange;
  write: McpWrite;
};

/** `settings_set_context_sharing` arguments: both switches together. */
export type SetContextSharingArgs = { appName: boolean; windowTitle: boolean };

/** `settings_set_home` arguments (docs/dictation.md §36): the address and the pipeline (`null` or
 *  blank: none / Home Assistant's preferred one), and the token for the keychain (`null` keeps the
 *  saved one, `""` removes it). The core checks all three. */
export type SetHomeArgs = { url: string | null; pipeline: string | null; token: string | null };

/** `home_probe` arguments (测试连接, docs/dictation.md §36): the form's values, `null` for the saved
 *  ones; the token goes out with this one request only. */
export type HomeProbeArgs = { url: string | null; token: string | null; pipeline: string | null };

/** Tauri command name → argument object (camelCase; Tauri maps to snake_case Rust params). */
export interface CommandArgs {
  core_state: undefined;
  pairing_start: undefined;
  pairing_join_code: { code: string };
  pairing_join_ticket: { uri: string };
  pairing_confirm: undefined;
  pairing_reject: undefined;
  pairing_cancel: undefined;
  pairing_reset: undefined;
  device_forget: { publicKey: string };
  /** Computer: sync with this phone or stop (docs/dictation.md §20.8); refused for a sixth phone. */
  device_sync_set: { publicKey: string; on: boolean };
  device_rename: { name: string };
  send_text: { publicKey: string; body: string };
  /** Phone: stream a take to this paired desktop, which records, recognises and delivers it. */
  phone_take_start: { publicKey: string };
  /** Phone: the speaker let go; the desktop delivers. */
  phone_take_stop: undefined;
  /** Phone: discard the take on both ends. */
  phone_take_cancel: undefined;
  settings_set_relay: { url: string | null; enabled: boolean };
  settings_set_theme: { theme: ThemeId; followSystem: boolean };
  /** The pair 跟随系统 switches between; `theme` and whether the system is followed stay. */
  settings_set_system_theme_pair: { pair: SystemThemePair };
  settings_set_hotkey: { hotkey: string };
  /** Voice edit (docs/dictation.md §19): the edit chord, or `null` to switch the key off. */
  settings_set_edit_hotkey: { hotkey: string | null };
  /** 复制上一条结果 (docs/dictation.md §28): its chord, or `null` for none. */
  settings_set_copy_last_hotkey: { hotkey: string | null };
  /** 从选中文字学习 (docs/dictation.md §35): its chord, or `null` for none. */
  settings_set_learn_hotkey: { hotkey: string | null };
  /** The home key (docs/dictation.md §36): its chord, or `null` for none. */
  settings_set_home_hotkey: { hotkey: string | null };
  /** The learn notice's 加入词典 / 撤销 / × (§35), for its `id`; the core re-emits `learn_notice`. */
  learn_notice_accept: { id: number };
  learn_notice_undo: { id: number };
  learn_notice_dismiss: { id: number };
  learn_notice_keep: { id: number };
  /** The history detail's 移除 (§35): forget the user's correction of the entry. */
  history_clear_corrected: { id: string };
  /** The lone-key trigger (docs/dictation.md §13.1), or `null` to switch it off. */
  settings_set_solo_key: { key: SoloKey | null };
  /** The keys of the translation and the question (docs/dictation.md §39.4), all four at once. */
  settings_set_mode_keys: SetModeKeysArgs;
  /** Put the keys recommended for this computer in force (§39.5); every other setting stays. */
  settings_apply_recommended_keys: undefined;
  /** The languages a translation can be written in, 1–`MAX_TRANSLATE_TARGETS` codes in the user's
   *  order, and the one in use (§39.2). */
  settings_set_translate_targets: { targets: string[]; current: string };
  /** Write translations in this language of the list from now on, the one still recording
   *  included (§39.2). */
  translate_target_set: { target: string };
  /** Turn the take that is recording into a dictation, a translation or a question (§39.4); a
   *  refusal is an `error` event and the take goes on as it was. */
  take_switch_kind: { kind: TakeKind };
  /** What the pill looks like (§39.6), whole; the core re-emits `settings`. */
  settings_set_overlay_style: { style: OverlayStyle };
  /** The microphone takes record from (an `audio_devices` id), or `null` for the system default. */
  settings_set_microphone: { device: string | null };
  /** A dictation take's source, output device and longest length (docs/dictation.md §22). */
  settings_set_recording: { recording: RecordingSettings };
  /** Recorder open (`true`): the shell suspends every hotkey, so no key starts a take and chords
   *  reach the webview, and its input hook records as well (`HotkeyStatus.captured`,
   *  docs/dictation.md §39.9). */
  hotkey_capture: { active: boolean };
  devices_refresh: undefined;
  connectivity_check: undefined;
  /** Query: microphones known to the native audio backend (`Backend.audioDevices`). */
  audio_devices: undefined;
  /** Query: the output devices a take can record the computer's sound from, and whether that
   *  works here (`Backend.audioOutputs`, docs/dictation.md §22). */
  audio_outputs: undefined;
  /** Stream: subscribe to the native level meter; frames arrive on the `onFrame` Channel, the
   *  command returns the subscription id (`Backend.meter`). With `takesOnly` they are those of the
   *  takes alone, and no microphone is opened for them (`Backend.takeLevels`). */
  audio_meter_start: { deviceId: string | null; takesOnly?: boolean };
  /** Remove one meter subscription (the id `audio_meter_start` returned). */
  audio_meter_stop: { id: number };
  /** Query: the pill state the shell wants shown right now (`useOverlayWindowState` pulls it on mount). */
  overlay_state: undefined;
  /** Dictation (docs/dictation.md §5): start recording, stop and run the pipeline, or discard. */
  dictation_start: undefined;
  dictation_stop: undefined;
  dictation_cancel: undefined;
  /** The result card's ×, or its 粘贴 that went in (docs/dictation.md §28): the card of the take
   *  `session` (`DictationStatus.session`) goes; ignored while a take runs or once a later take
   *  has replaced that card. */
  dictation_dismiss: { session: number };
  /** The whole `Settings.engines` block; the core re-resolves and re-emits `engines`. */
  settings_set_engines: { engines: EngineSettings };
  /** Some fields of `Settings.engines` (`EngineSettingsPatch`): what a control that changes one
   *  setting sends, so that a window whose copy is older does not undo the other window's change.
   *  `null` takes an optional choice back; an unknown field is refused. */
  settings_patch_engines: { patch: EngineSettingsPatch };
  /** Store (`value`) or delete (`null`) the user's key for a provider's service (a vendor's two
   *  services share one key); the value is never read back. */
  provider_key_set: {
    provider: ProviderId;
    kind: ServiceKind;
    value: string | null;
  };
  /** Run `settings_patch_engines` or `provider_key_set` and wait for how it ended (docs/dictation.md
   *  §3.19): the call rejects with the core's reason when nothing was saved, and no `error` event
   *  repeats it. The commands themselves resolve once the core has them, saved or not. The forms go
   *  through `saveProvider` (provider-save.ts). */
  core_commit: { command: CommittedCommand };
  /** 重新检查 (docs/dictation.md §3.5): forget which models of `kind` ran out of quota; answered
   *  by an `engines` event. */
  engines_quota_reset: { kind: ServiceKind };
  /** List a provider's models with the form's values (`null` = the saved ones); answered by a
   *  `provider_probe` event. The key is used for this request only. */
  provider_probe: {
    provider: ProviderId;
    kind: ServiceKind;
    baseUrl?: string | null;
    key?: string | null;
    /** The form's model (`null` = the saved one): a vendor that lists no models is checked with
     *  it (docs/dictation.md §3.15). */
    model?: string | null;
  };
  /** List a provider's models with the saved endpoint and key as a model list opens
   *  (docs/dictation.md §3.3); the list arrives in an `engines` event (`ServiceStatus.listed`). */
  /** Local capability lookup only. No HTTP request or key. */
  chat_thinking_options: { baseUrl: string; model: string };
  provider_models_refresh: { provider: ProviderId; kind: ServiceKind };
  /** Open the vendor's API-key page (`page` absent or `key`), its page of free quota and usage
   *  (`quota`) or the page where its service is activated (`setup`) in the browser (catalogue URLs
   *  only). */
  provider_console_open: { provider: ProviderId; page?: ConsolePage; site?: SiteId };
  /** Open a project page in the browser; the shell builds the URL from its repository. */
  project_link_open: { link: ProjectLink };
  /** Open the release page of `version` (`major.minor.patch`) in the browser (§40, 完整更新说明);
   *  the shell builds the URL from its repository. */
  release_page_open: { version: string };
  /** Open a page of the user guide in `locale`'s language; `provider` names the section of the
   *  providers page (docs/dictation.md §3.16). */
  guide_open: { page: GuidePage; locale: string; provider?: ProviderId };
  /** Query (docs/feedback.md): what a report would carry, and whether the build can send one. */
  feedback_diagnostics: { locale: string };
  /** Query: the log the next report would carry (`Backend.feedbackLog`), `null` without one. */
  feedback_log: undefined;
  /** Query: post the 反馈 dialog's report; rejects with a `FeedbackError` wire name. */
  feedback_submit: FeedbackDraft;
  /** Query: stage a file for the next report (`Backend.feedbackAttachmentAdd`); the bytes travel as
   *  the raw IPC body, the name and type as headers. */
  feedback_attachment_add: undefined;
  /** Query: drop a staged file (`Backend.feedbackAttachmentRemove`). */
  feedback_attachment_remove: { id: string };
  /** Query: drop every staged file (`Backend.feedbackAttachmentsClear`). */
  feedback_attachments_clear: undefined;
  /** The log's folder in the file manager; on a phone, the log to the share sheet
   *  (`Backend.logsOpen`). */
  logs_open: undefined;
  /** Phone (docs/dictation.md §20.6): send text for the desktop to insert at its cursor. */
  phone_text_send: { publicKey: string; body: string; source: PhoneTextSource };
  /** Phone: forget the list of sent texts. */
  sent_texts_clear: undefined;
  /** Always-on pairing (docs/pairing.md 「常开配对」; desktop only, the phone's core refuses). */
  settings_set_pairing_always_on: { enabled: boolean };
  /** The network came back or the app came to the front: the relay link checks its socket now
   *  (docs/pairing.md 「重连」). */
  relay_reconnect: undefined;
  /** Query (phone): the phone's clipboard text, `null` when it holds none. */
  phone_clipboard_read: undefined;
  /** Phone (docs/dictation.md §20.7): hand `text` to another app through the system share sheet;
   *  the desktop refuses. */
  phone_share_text: { text: string };
  history_delete: { id: string };
  history_clear: undefined;
  history_star: { id: string; starred: boolean };
  /** UI language; the core persists it and re-emits `settings` so every window follows. */
  settings_set_locale: { locale: LocaleSetting };
  settings_set_auto_update: { enabled: boolean };
  /** History recording and retention; a smaller `keep` trims the list at once. */
  settings_set_history: { enabled: boolean; keep: number };
  /** The audio cache (§26): off deletes the kept recordings, tighter limits drop the oldest at
   *  once; the core re-emits `settings` and `audio_cache`. */
  settings_set_audio_cache: { enabled: boolean; keep: number; maxMb: number };
  /** 清理录音 (§26): every kept recording is deleted. */
  audio_cache_clear: undefined;
  /** Delete one kept recording. */
  audio_cache_delete: { id: string };
  /** 每周自动备份 (§4.6.1): on / off; the core re-emits `settings`. The backups before an update
   *  and before a replacing import are made either way. */
  settings_set_backup: { weekly: boolean };
  /** Query: 自动备份位置 · 更改… — the shell's folder dialog titled `title`, then a trial file in
   *  the folder chosen (`Backend.backupFolderChoose`); `auto_backup` events follow. The webview
   *  never names the folder. */
  backup_folder_choose: { title: string };
  /** 恢复默认位置: the automatic backups go to `<data dir>/backups` again. */
  backup_folder_reset: undefined;
  /** Query: 打开文件夹 — the automatic backups' folder in the file manager, made when missing
   *  (`Backend.backupFolderOpen`). */
  backup_folder_open: undefined;
  /** Close home's notice that the backup before the update failed. */
  backup_notice_dismiss: undefined;
  /** 重新识别 (§26): the take follows as `dictation` events (`retake`, `recording`); its text goes
   *  to the clipboard and into the history. Refused (an `error` event) while a take runs. */
  /** §26.4: `asr` / `refine` other models than the settings', for this take only. */
  audio_retake: { id: string; asr?: RecognitionChoice; refine?: PolishChoice; vadTrim?: boolean };
  /** 用最近一条录音试一下 (§30.5): the newest kept recording recognised with the saved settings;
   *  `recognition_trial` events follow. Nothing is pasted, copied or written to the history;
   *  refused (an `error` event) while a trial runs. */
  recognition_trial: undefined;
  /** 导入音频或视频 (§31): the files join the import queue with these models and language; the
   *  queue follows as `imports` events, each entry as `history`. Refused (an `error` event) with
   *  the built-in service, with the history off, and on the phone. */
  import_add: { paths: string[]; asr: RecognitionChoice; refine?: PolishModel; language?: string };
  /** 取消: an import that runs or waits leaves the queue; nothing goes into the history. */
  import_cancel: { id: string };
  /** 重试 on a failed import. */
  import_retry: { id: string };
  /** 移除: a finished or failed import leaves the queue. */
  import_remove: { id: string };
  /** Query: the import queue (`Backend.importsState`). */
  imports_state: undefined;
  /** Query: 导入音频或视频…'s open dialog, titled `title`, its filters named `media` and `all`
   *  (`Backend.importPick`); the paths chosen. */
  import_pick: { title: string; media: string; all: string };
  /** Where the dictation pill appears; the core persists it, the desktop shell follows. */
  /** `position`: where the pill was dragged to (docs/dictation.md §38), to put it back there;
   *  absent = where the placement says. */
  settings_set_overlay: { placement: OverlayPlacement; position?: OverlayPosition };
  /** One press / release edge into the activation machine (docs/dictation.md §13). The UI sends
   *  `pressed` only; the shell fills `atMs` (now) and `source` (`ui`) in. */
  hotkey_edge: HotkeyEdgeArgs;
  /** Activation mode plus its two timings (all three together; the core persists and re-emits
   *  `settings`, or answers with an `error` event above `MAX_ACTIVATION_MS`). */
  settings_set_activation: SetActivationArgs;
  /** Auto-update (docs/frontend.md §7): ask the updater, then download + install. */
  update_check: undefined;
  update_install: undefined;
  /** Query: the updater's current status (`Backend.updateStatus`). */
  update_status: undefined;
  /** Local models (docs/dictation.md §10): fetch / verify a catalogue model, abort the download,
   *  or delete its directory. Activation is `settings_patch_engines { asr_provider: "local", local_model }`;
   *  the live preview switches are `settings_patch_engines { provider_preview, local_preview }` (§11.10). */
  model_download: { id: string };
  model_cancel: { id: string };
  model_remove: { id: string };
  /** Install from files a person put into `dir` (docs/dictation.md §10); `models` events follow. */
  model_import: { id: string };
  /** Open the model's directory (created when missing) in the file manager. */
  model_folder_open: { id: string };
  /** Open `files[file].urls[source]` in the browser; the shell takes the address from the core. */
  model_link_open: { id: string; file: string; source: number };
  /** Agree, on this computer, to the terms the model comes under (docs/dictation.md §10.10);
   *  `engines` and `models` events follow. */
  model_terms_accept: { id: string };
  /** Open the terms the model comes under (`terms`) or what they prohibit (`policy`) in the
   *  browser; the shell takes the address from the core's catalogue. */
  model_terms_open: { id: string; link: "terms" | "policy" };
  /** 更改位置 (docs/dictation.md §10.9): the shell's folder dialog, titled `title`, then the move
   *  into the folder chosen; `false` when the dialog was closed. Progress and the end arrive as
   *  `models_location` events; the webview never names the folder. */
  models_location_choose: { title: string };
  /** 恢复默认: the library moves back to `<data dir>/models`. */
  models_location_reset: undefined;
  /** Stop a move before it switches; everything stays where it was. */
  models_location_cancel: undefined;
  /** Personal dictionary (docs/dictation.md §16.4): append, replace, delete, reorder (every id in
   *  the new order). A draft that is wrong on its own rejects the call with the core's message;
   *  a clash with another entry comes back as an `error` event and the list stays as it was. */
  dictionary_add: DictionaryAddArgs;
  dictionary_update: { id: string; entry: DictionaryDraft };
  dictionary_remove: { id: string };
  dictionary_reorder: { ids: string[] };
  dictionary_entries: { target: DictionaryTarget; entryIds?: string[] };
  dictionary_manage: { target: DictionaryTarget | null; action: ProfileAction };
  /** Replacement rules (§16.4 / §16.5): the same verbs, plus a TOML import (validated whole). */
  rules_add: { rule: RuleDraft };
  rules_update: { id: string; rule: RuleDraft };
  rules_remove: { id: string };
  rules_reorder: { ids: string[] };
  rules_import: { toml: string; mode: ImportMode };
  /** Query: the rules as TOML text (`Backend.rulesExport`). */
  rules_export: undefined;
  /** Query: a text through the dictionary and the rules (`Backend.vocabularyPreview`). */
  vocabulary_preview: VocabularyPreviewArgs;
  /** Query (§16.9): what an unsaved entry or rule would change in the recent takes
   *  (`Backend.vocabularyBacktest`, the history page's quick-fix card). */
  vocabulary_backtest: VocabularyBacktestArgs;
  /** Query (§16.10): the dictionary's learning suggestions (`Backend.vocabularySuggestions`). */
  vocabulary_suggestions: { limit?: number | null };
  /** Query: 加入词典 on a suggestion; answers with the undo or why nothing changed. */
  vocabulary_suggestion_accept: SuggestionAcceptArgs;
  /** Query: 撤销 of an accepted suggestion (the undo's `id`). */
  vocabulary_suggestion_undo: { id: string };
  /** Query: 加入词典 for several suggestions at once, in order; answers for each and with the undo. */
  vocabulary_suggestions_accept: { pairs: SuggestionPick[]; destination?: DictionaryTarget };
  /** Query: 忽略 for several suggestions at once; answers with the undo. */
  vocabulary_suggestions_ignore: { pairs: SuggestionPair[]; target?: DictionaryTarget };
  /** Query: 撤销 of a batch (its undo id). */
  vocabulary_suggestions_undo: { id: string };
  /** 忽略 on a suggestion / its 撤销; the core re-emits `vocabulary_ignored`. */
  vocabulary_suggestion_ignore: { heard: string; polished: string; target?: DictionaryTarget };
  vocabulary_suggestion_unignore: { heard: string; polished: string; target?: DictionaryTarget };
  /** Query (§16.10): the rules page's hints (`Backend.rulesWarnings`). */
  rules_warnings: undefined;
  /** Scenes (docs/dictation.md §18.6): append, replace, delete, reorder (every id in the new
   *  order). A draft wrong on its own rejects the call with the core's message; a clash with the
   *  list (duplicate name, cap, unknown id) comes back as an `error` event. */
  scenes_add: { scene: SceneDraft };
  scenes_update: ScenesUpdateArgs;
  scenes_remove: { id: string };
  scenes_reorder: { ids: string[] };
  /** 恢复默认 on a built-in scene (§18.10): its applications and overrides back to the defaults. */
  scenes_restore: { id: string };
  /** Query: every built-in scene's term pack (`Backend.scenesBuiltin`, 查看术语). */
  scenes_builtin: undefined;
  /** Custom presets (§21); the core re-emits `presets`. */
  presets_add: { preset: PresetDraft };
  presets_update: PresetsUpdateArgs;
  presets_remove: { id: string };
  /** 试运行 on a preset: nothing is saved; the answer is a `preset_try` event. */
  presets_try: PresetsTryArgs;
  /** 用润色预设处理 (§22): progress and the end arrive as `history_process` events. */
  history_process: { requestId: number; id: string; preset: string };
  /** Stop a `history_process`; nothing is stored. */
  history_process_cancel: { requestId: number };
  /** Query: 导出字幕 / 导出文本 through the save dialog (`Backend.historyExport`, §22). */
  history_export: {
    id: string;
    format: ExportFormat;
    fileName: string;
    subtitles?: SegmentText;
    textVersion?: TextVersion;
  };
  /** Query (§4.6): 导出备份 through the save dialog (`Backend.backupExport`). */
  backup_export: { fileName: string };
  /** Query: 导入备份's open dialog titled `title`, then the file checked (`Backend.backupOpen`). */
  backup_open: { title: string };
  /** Query: restore the chosen parts of the backup `token` names (`Backend.backupImport`). */
  backup_import: { token: string; parts: BackupParts; mode: ImportMode };
  /** Query: close a preview without importing (`Backend.backupDiscard`). */
  backup_discard: { token: string };
  /** Query: every built-in preset's text (`Backend.presetsBuiltin`, 复制为自定义). */
  presets_builtin: undefined;
  /** Which parts of a take's context may go to the LLM (§18.5); the core re-emits `settings`. */
  settings_set_context_sharing: SetContextSharingArgs;
  /** The scene the phone's takes run with (its talk card, §18); `null` = no scene. */
  settings_set_pinned_scene: { id: string | null };
  /** How the phone's talk button records (§20.11); the core re-emits `settings`. */
  settings_set_phone_talk: { mode: PhoneTalkMode };
  /** The local speech service (§23.6): on / off, port, the preset and scene of its `voltip`
   *  requests (`null` = the engines' preset, no scene); the core re-emits `settings` and `serve`. */
  settings_set_serve: SetServeArgs;
  /** Put the service's token on the clipboard (it never reaches the webview). */
  serve_copy_token: undefined;
  /** Replace the service's token. */
  serve_rotate_token: undefined;
  /** The local MCP service (§25): on / off, port, what AI tools may read and change. */
  settings_set_mcp: SetMcpArgs;
  /** Put the MCP service's token on the clipboard (it never reaches the webview). */
  mcp_copy_token: undefined;
  /** Replace the MCP service's token. */
  mcp_rotate_token: undefined;
  /** Put the command that connects `client`, with the real token, on the clipboard. */
  mcp_copy_setup: { client: McpSetupClient };
  /** Undo an AI tool's write from the recent activity. */
  mcp_undo: { id: string };
  /** The proxy (§24): the mode, the manual proxy's fields and its password; the core re-emits
   *  `settings` and `network`. */
  settings_set_proxy: SetProxyArgs;
  /** Read the system's proxy again (the settings opened); answered by a `network` event. */
  network_refresh: undefined;
  /** The user's Home Assistant (§36): the address, the pipeline and the token; the core re-emits
   *  `settings` and `home` and syncs the names again. A refusal is an `error` event. */
  settings_set_home: SetHomeArgs;
  /** 测试连接 (§36) with the form's values; answered by a `home_probe` event. */
  home_probe: HomeProbeArgs;
  /** Read the names of Home Assistant's areas, devices and entities again now (§36); a `home`
   *  event says how it went. */
  home_sync_names: undefined;
  /** Close the built-in clean-up service's notice (§3.6); it stays away a day. */
  refine_notice_close: undefined;
  /** Close the notice that the built-in clean-up stopped (§3.19), for good. */
  refine_retired_close: undefined;
  /** The dialog about the built-in clean-up's closing was answered (`reminded`), or its card was
   *  closed (`dismissed`, §3.19). It only moves forward. */
  refine_reminder: { reminder: RefineReminder };
  /** The setup guide was left (§15.1): it does not open by itself again. Left while it was
   *  pending, it took the day's automatic prompt (§40). */
  setup_guide_close: undefined;
  /** An automatic prompt was closed, or was on screen for three seconds (§40); counted only when it
   *  was due. What's new with `silent`: it had nothing for this platform and was not shown. */
  prompt_shown:
    | { kind: "whats_new"; silent?: boolean }
    | { kind: "star"; moment: StarMoment }
    | { kind: "wechat" };
  /** The browser opened the project's page for a Star (§40): no invitation again. */
  star_opened: undefined;
  /** The user says they follow the official account (§40): no card again. */
  wechat_followed: undefined;
  /** The notice of the keys an update gave was closed, for good (docs/dictation.md §39.5). */
  keys_notice_dismiss: undefined;
  /** Ask the built-in service for this device's usage now (§27); answered by a `usage` event. */
  usage_refresh: undefined;
  /** Close a usage notice for the rest of the day (§27). */
  usage_notice_dismiss: { notice: UsageNotice };
  /** Query: the apps the history saw, newest first (`Backend.recentApps`, the scene editor). */
  recent_apps: undefined;
  /** Query (docs/dictation.md §18.12): the icons of the applications `ids`, at most
   *  `MAX_APP_ICON_IDS`, that the history names (`Backend.appIcons`). */
  app_icons: { ids: string[] };
  /** Query (docs/dictation.md §4.4): a page of the history (`Backend.historyQuery`). */
  history_query: HistoryQueryArgs;
  /** Query: one history entry, `null` once it is gone (`Backend.historyEntry`). */
  history_entry: { id: string };
  history_edits: { ids: string[] };
  history_edit: HistoryEditRequest;
  /** Query (phone, §20.8): a page of the copy of computer `desktop`'s history. */
  mirror_history_query: { desktop: string } & HistoryQueryArgs;
  /** Query (phone): one entry of the copy, `null` once it is gone. */
  mirror_history_entry: { desktop: string; id: string };
  /** Query (phone): the computer's settings as the copy holds them. */
  mirror_profile: { desktop: string };
  /** Query (§4.5): the dictations between local midnights (`Backend.historyStats`, the home page). */
  history_stats: { boundaries: number[] };
  /** Query (§16.3): hits per dictionary entry and rule (`Backend.historyHits`). */
  history_hits: undefined;
  /** Query (docs/dictation.md §15.1): what the OS grants right now (`Backend.permissionsStatus`);
   *  the onboarding step polls it every second while on screen. */
  permissions_status: undefined;
  /** Ask the OS for one permission (`Backend.permissionsRequest`): the macOS prompt / System
   *  Settings pane; an accepted no-op on hosts that gate nothing. Not a `UiCommand`: nothing in the
   *  core changes, so it travels through a `Backend` method like the other queries. */
  permissions_request: { permission: Permission };
  /** Query (§15.3): would an injection into the foreground window land (`Backend.injectPreflight`). */
  inject_preflight: undefined;
  /** 「粘贴到上一个窗口」 on the home and history pages (`Backend.pasteText`): the desktop moves
   *  Voltip out of the way and pastes into the window that comes to the front, or copies; the
   *  answer says which. The phone answers `failed { unsupported }`. */
  paste_text: { text: string };
  /** The result card's 复制 (docs/dictation.md §28, `Backend.overlayCopy`): the native clipboard,
   *  never `navigator.clipboard` (the pill's webview cannot take focus). */
  overlay_copy: { text: string };
  /** The result card's 粘贴 (`Backend.overlayPaste`): into the window in front, or the one under
   *  Voltip when Voltip itself came to the front; answered like `paste_text`. */
  overlay_paste: { text: string };
  /** The answer card's 插入 (`Backend.askInsert`, docs/dictation.md §39.3): the answer on screen
   *  into the window in front, the way `overlay_paste` goes; answered like `paste_text`, with
   *  `failed { invalid }` when no answer is on screen any more. */
  ask_insert: undefined;
  /** The pill's drag (docs/dictation.md §38, `Backend.overlayDrag`): `start` once the pointer has
   *  moved 4 px on the pill, `move` at most once a frame, `end` when it is let go; `id` names the
   *  drag and `seq` counts its messages. The shell reads the cursor and moves the window itself;
   *  `x`, `y` say, at the start, where on the pill's page the pointer was pressed (device px). */
  overlay_drag: { phase: OverlayDragPhase; id: number; seq: number; x?: number; y?: number };
  /** Whether the pill can be dragged here (`Backend.overlayMovable`, §38): on Windows and X11. */
  overlay_movable: undefined;
  /** The height the pill's page needs (`Backend.overlayResize`, §39.10): the shell grows the window
   *  away from the pill, which stays where it is. `areas`: the parts of the page that take clicks. */
  overlay_resize: { height: number; areas?: readonly OverlayArea[] };
  /** The result card's 打开历史 (`Backend.openHistory`): the main window opens on the history page. */
  open_history: undefined;
  /** The learn notice's 查看 (`Backend.openSuggestions`, §35): the main window opens on the
   *  dictionary's learning suggestions. */
  open_suggestions: undefined;
  /** The learn notice's 打开设置 while the history is off (`Backend.openPrivacy`, §35): the main
   *  window opens on 设置 › 隐私与数据. */
  open_privacy: undefined;
  /** Whether 设置 opens in a window of its own (`Backend.settingsWindowSupported`, docs/frontend.md
   *  §4): on Windows and Linux; on macOS it stays a dialog in the main window. */
  settings_window_supported: undefined;
  desktop_startup: { change?: StartupChange };
  /** Open 设置 on `section` in its own window, or bring the open one forward on it
   *  (`Backend.openSettingsWindow`); `title` is the window's, in the UI language. */
  settings_window_open: { section: string; title: string };
  /** A preloaded window waits for the place the user asks for (`Backend.settingsWindowStart`). */
  settings_window_start: { ticket: number };
  /** The settings window has painted its state (`Backend.settingsWindowReady`): the shell shows it
   *  and answers the group asked for while the page was loading, or `null`. */
  settings_window_ready: undefined;
  /** A page of the main window that the settings window hands over (`Backend.openInMain`): the
   *  main window comes up on `path` (反馈 from 关于, the setup guide from 通用). */
  main_window_navigate: { path: string };
  /** Open a link of an answer in the system's browser (`Backend.openLink`, docs/dictation.md
   *  §39.3); the shell refuses anything but http and https. */
  link_open: { url: string };
  /** A page could not draw a part of itself (`Backend.pageError`, docs/frontend.md §4): what was
   *  thrown, for the shell's log. */
  page_error: { message: string };
}
export type CommandName = keyof CommandArgs;
/** Queries and streams: called through dedicated `Backend` methods, never through `invoke`. */
export type QueryCommand =
  | "core_state"
  | "audio_devices"
  | "audio_outputs"
  | "audio_meter_start"
  | "audio_meter_stop"
  | "overlay_state"
  | "update_status"
  | "rules_export"
  | "vocabulary_preview"
  | "vocabulary_backtest"
  | "vocabulary_suggestions"
  | "vocabulary_suggestion_accept"
  | "vocabulary_suggestion_undo"
  | "vocabulary_suggestions_accept"
  | "vocabulary_suggestions_ignore"
  | "vocabulary_suggestions_undo"
  | "rules_warnings"
  | "recent_apps"
  | "app_icons"
  | "history_query"
  | "history_entry"
  | "history_edits"
  | "history_edit"
  | "dictionary_manage"
  | "dictionary_entries"
  | "history_stats"
  | "history_hits"
  | "mirror_history_query"
  | "mirror_history_entry"
  | "mirror_profile"
  | "permissions_status"
  | "permissions_request"
  | "inject_preflight"
  | "paste_text"
  | "overlay_copy"
  | "overlay_paste"
  | "ask_insert"
  | "overlay_drag"
  | "overlay_movable"
  | "overlay_resize"
  | "open_history"
  | "open_suggestions"
  | "open_privacy"
  | "settings_window_supported"
  | "desktop_startup"
  | "settings_window_open"
  | "settings_window_start"
  | "settings_window_ready"
  | "main_window_navigate"
  | "link_open"
  | "page_error"
  | "backup_export"
  | "backup_open"
  | "backup_import"
  | "backup_discard"
  | "backup_folder_choose"
  | "backup_folder_open"
  | "chat_thinking_options"
  | "provider_console_open"
  | "project_link_open"
  | "release_page_open"
  | "guide_open"
  | "model_folder_open"
  | "model_link_open"
  | "model_terms_open"
  | "models_location_choose"
  | "feedback_diagnostics"
  | "feedback_log"
  | "feedback_submit"
  | "feedback_attachment_add"
  | "feedback_attachment_remove"
  | "feedback_attachments_clear"
  | "logs_open"
  | "phone_clipboard_read"
  | "presets_builtin"
  | "scenes_builtin"
  | "history_export"
  | "imports_state"
  | "import_pick";
export const QUERY_COMMANDS: readonly QueryCommand[] = [
  "core_state",
  "audio_devices",
  "audio_outputs",
  "audio_meter_start",
  "audio_meter_stop",
  "overlay_state",
  "update_status",
  "rules_export",
  "vocabulary_preview",
  "vocabulary_backtest",
  "vocabulary_suggestions",
  "vocabulary_suggestion_accept",
  "vocabulary_suggestion_undo",
  "vocabulary_suggestions_accept",
  "vocabulary_suggestions_ignore",
  "vocabulary_suggestions_undo",
  "rules_warnings",
  "recent_apps",
  "app_icons",
  "history_query",
  "history_entry",
  "history_edits",
  "history_edit",
  "dictionary_manage",
  "dictionary_entries",
  "history_stats",
  "history_hits",
  "mirror_history_query",
  "mirror_history_entry",
  "mirror_profile",
  "permissions_status",
  "permissions_request",
  "inject_preflight",
  "paste_text",
  "overlay_copy",
  "overlay_paste",
  "ask_insert",
  "overlay_drag",
  "overlay_movable",
  "overlay_resize",
  "open_history",
  "settings_window_supported",
  "desktop_startup",
  "settings_window_open",
  "settings_window_start",
  "settings_window_ready",
  "main_window_navigate",
  "link_open",
  "page_error",
  "backup_export",
  "backup_open",
  "backup_import",
  "backup_discard",
  "backup_folder_choose",
  "backup_folder_open",
  "chat_thinking_options",
  "provider_console_open",
  "project_link_open",
  "release_page_open",
  "guide_open",
  "model_folder_open",
  "model_link_open",
  "model_terms_open",
  "models_location_choose",
  "feedback_diagnostics",
  "feedback_log",
  "feedback_submit",
  "feedback_attachment_add",
  "feedback_attachment_remove",
  "feedback_attachments_clear",
  "logs_open",
  "phone_clipboard_read",
  "presets_builtin",
  "scenes_builtin",
  "history_export",
  "imports_state",
  "import_pick",
];
/** Commands the UI dispatches through `Backend.invoke` (everything except the queries / streams). */
export type MutationCommand = Exclude<CommandName, QueryCommand>;
export type ArgsOf<C extends CommandName> = CommandArgs[C] extends undefined
  ? []
  : [args: CommandArgs[C]];

/** The commands a form waits for (`core_commit`), in the tagged form the bridge reads. */
export type CommittedCommand =
  | ({ command: "settings_patch_engines" } & CommandArgs["settings_patch_engines"])
  | ({ command: "provider_key_set" } & CommandArgs["provider_key_set"]);

/** The idle pairing snapshot the core starts with. */
export function idleSnapshot(): Snapshot {
  return {
    state: { state: "idle" },
    local_confirmed: false,
    peer_confirmed: false,
    scanned: false,
  };
}

/** Defaults mirroring `voltip_core::Settings::default()`. */
export function defaultSettings(): Settings {
  return {
    schema: 1,
    theme: "light",
    follow_system_theme: false,
    system_theme_pair: "light",
    relay_enabled: true,
    hotkey: DEFAULT_HOTKEY,
    engines: defaultEngineSettings(),
    locale: "system",
    auto_update: false,
    activation: "hold",
    hold_threshold_ms: DEFAULT_HOLD_THRESHOLD_MS,
    extra_recording_ms: DEFAULT_EXTRA_RECORDING_MS,
    context_sharing: defaultContextSharing(),
    edit_hotkey: DEFAULT_EDIT_HOTKEY,
    solo_key: null,
    translate_targets: defaultTranslateTargets(),
    translate_target: DEFAULT_TRANSLATE_TARGET,
    pairing_always_on: false,
    phone_talk: "hold",
    history: { enabled: true, keep: 20_000 },
    audio_cache: defaultAudioCacheSettings(),
    backup: defaultBackupSettings(),
    overlay: "bottom",
    microphone: null,
    recording: defaultRecordingSettings(),
    serve: defaultServeSettings(),
    proxy: defaultProxySettings(),
    mcp: defaultMcpSettings(),
    home: {},
  };
}

/** Fold a validated event into a cached state, exactly as `UiState::apply` does on the Rust side. */
export function applyEvent(state: UiState, event: UiEvent): UiState {
  switch (event.type) {
    case "state": {
      const { type: _type, ...rest } = event;
      return rest;
    }
    case "identity": {
      const { type: _type, ...identity } = event;
      return { ...state, identity };
    }
    case "settings": {
      const { type: _type, ...settings } = event;
      return { ...state, settings };
    }
    case "relay": {
      const { type: _type, ...relay } = event;
      return { ...state, relay };
    }
    case "pairing": {
      const { type: _type, ...pairing } = event;
      return { ...state, pairing };
    }
    case "devices":
      return { ...state, devices: event.devices };
    case "hotkey": {
      const { type: _type, ...hotkey } = event;
      return { ...state, hotkey };
    }
    case "dictation": {
      const { type: _type, ...dictation } = event;
      return { ...state, dictation };
    }
    case "history":
      return {
        ...state,
        history_recent: event.recent,
        history_total: event.total,
      };
    case "audio_cache": {
      const { type: _type, ...audio_cache } = event;
      return { ...state, audio_cache };
    }
    case "imports": {
      const { type: _type, ...imports } = event;
      return { ...state, imports };
    }
    case "recognition_trial":
      return { ...state, recognition_trial: event.trial };
    case "engines": {
      const { type: _type, ...engines } = event;
      return { ...state, engines };
    }
    case "update": {
      const { type: _type, ...update } = event;
      return { ...state, update };
    }
    case "models":
      return { ...state, models: event.models };
    case "models_location": {
      const { type: _type, ...models_location } = event;
      return { ...state, models_location };
    }
    case "auto_backup": {
      const { type: _type, ...auto_backup } = event;
      return { ...state, auto_backup };
    }
    case "dictionary":
      return { ...state, dictionary: event.entries, dictionary_profiles: event.profiles };
    case "rules":
      return { ...state, rules: event.rules };
    case "vocabulary_ignored":
      return { ...state, vocabulary_ignored: event.pairs };
    case "learn_notice":
      return { ...state, learn_notice: event.notice };
    case "scenes":
      return { ...state, scenes: event.scenes };
    case "presets":
      return { ...state, presets: event.presets };
    case "hardware": {
      const { type: _type, ...hardware } = event;
      return { ...state, hardware };
    }
    case "connectivity": {
      const { type: _type, ...connectivity } = event;
      return { ...state, connectivity };
    }
    case "serve": {
      const { type: _type, ...serve } = event;
      return { ...state, serve };
    }
    case "network": {
      const { type: _type, ...network } = event;
      return { ...state, network };
    }
    case "home": {
      const { type: _type, ...home } = event;
      return { ...state, home };
    }
    case "mcp": {
      const { type: _type, ...mcp } = event;
      return { ...state, mcp };
    }
    case "phone_take": {
      if (event.take === null) {
        const { phone_take: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, phone_take: event.take };
    }
    case "sent_texts":
      return { ...state, sent_texts: event.texts };
    case "mirrors":
      return { ...state, mirrors: event.mirrors };
    case "phone_outbox":
      return { ...state, phone_outbox_too_large: event.too_large };
    case "refine_notice": {
      if (event.notice === null) {
        const { refine_notice: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, refine_notice: event.notice };
    }
    case "refine_retired": {
      if (event.notice === null) {
        const { refine_retired: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, refine_retired: event.notice };
    }
    case "refine_closing": {
      if (event.closing === null) {
        const { refine_closing: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, refine_closing: event.closing };
    }
    case "usage": {
      const { type: _type, ...usage } = event;
      return { ...state, usage };
    }
    case "prompts":
      return { ...state, prompts: event.prompts };
    case "recommended_keys":
      return { ...state, recommended_keys: event.in_force };
    case "trusted":
    case "unpaired":
    case "identity_changed":
    case "message":
    case "error":
    case "provider_probe":
    case "home_probe":
    case "paste_result":
    case "preset_try":
    case "history_process":
      return state;
  }
}

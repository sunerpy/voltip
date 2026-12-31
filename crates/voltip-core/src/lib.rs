//! Application core: the one place that knows how identity, pairing, transport and trust fit
//! together. UIs (Tauri desktop, Tauri mobile) drive it with [`CoreCommand`]s and render
//! [`CoreEvent`]s; nothing above this crate touches sockets or keys.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

pub mod app_icons;
pub mod audio_cache;
pub mod backup;
mod channel;
pub mod closing;
pub mod connectivity;
pub mod dictation;
pub mod engine_patch;
pub mod engines;
pub mod history;
pub mod home;
pub mod hotkey;
pub mod import;
pub mod last_result;
mod list_file;
mod logged;
pub mod mcp;
pub mod mode_keys;
pub mod model_terms;
pub mod models;
pub mod models_location;
pub(crate) mod ogg;
mod overlay_style;
pub mod paste;
mod peer;
pub mod phone;
pub mod presets;
pub mod prompts;
pub mod providers;
mod runtime;
pub mod scenes;
pub mod script;
pub mod serve;
mod settings;
pub mod sync;
mod translation;
pub mod trial;
pub mod ui;
pub mod usage;
mod view;
pub mod vocabulary;

pub use channel::{is_initiator, rendezvous_channel};
pub use dictation::activation::{Activation, ActivationConfig, ActivationMachine, Edge, EdgeSource, Intent, PhaseHint};
pub use dictation::{
    AsrNote, DEFAULT_DONE_DWELL_MS, DictationError, DictationPhase, DictationPorts, DictationStatus, FailureCode, ForegroundApp, ForegroundProbe, LiveText,
    LocalFailure, MAX_DONE_DWELL_MS, MAX_EDIT_SELECTION_CHARS, MIN_DONE_DWELL_MS, ProcessingStage, RefineFailure, Segment, SelectionTiming, SwitchRefusal,
    TakeKind,
};
pub use engine_patch::EngineSettingsPatch;
pub use engines::{
    BuiltIn, ChatOptions, ChatThinking, ChineseScript, ClipboardAfter, CredentialFieldStatus, CredentialSetStatus, EngineIssue, EngineSettings, EngineStatus,
    FallbackModel, FallbackModelStatus, FallbackPlan, FallbackRow, FallbackRowState, FallbackSettings, FallbackSkip, FallbackStatus, FallbackTarget,
    InjectMode, LiveSource, LocalDevice, LocalModelRef, MAX_FALLBACK_MODELS, MAX_LOCAL_THREADS, OutputMode, ProviderSettings, ProviderStatus, RemoteService,
    ResolvedEngines, SecretSource, SecretState, ServiceStatus, SiteStatus, SwitchedWindow, UserSecrets,
};
pub use history::{
    EditRecord, EntryOrigin, HistoryEntry, HistoryHits, HistoryPage, HistoryQuery, HistoryReader, HistoryStats, HistoryStatsBucket, HistoryStore, OriginKind,
    Outcome,
};
pub use hotkey::{CapturedKeys, DEFAULT_EDIT_HOTKEY, DEFAULT_HOTKEY, Hotkey, HotkeyError, Modifier, SoloCombo, SoloKey, SoloLoss};
pub use mode_keys::{HostKeys, KeyHost, ModeKeys, RecommendedKeys};
pub use models::{
    CAPABILITY_OFFLINE, CAPABILITY_STREAMING, CAPABILITY_VAD, CAPABILITY_WHOLE_TAKE_ONLY, CancelToken, DEFAULT_LOCAL_MODEL_ID, ModelDownloadError,
    ModelFileView, ModelImportError, ModelInstallState, ModelManager, ModelPackageView, ModelState, PackageProblem, ProgressSink, RelocateCommit,
    RelocateProgress, Relocated,
};
pub use presets::{BuiltinPreset, CustomPreset, PresetDraft, PresetError, PresetId, PresetRef, PresetTrial, PresetTryOutcome, TakePreset};
pub use providers::{
    AsrProtocol, ConsolePage, Credential, CredentialError, CredentialField, CredentialSet, GlossaryRoute, KeyPolicy, LlmApi, PROVIDERS, ProbeError,
    ProbeFailure, ProbeOutcome, ProbeReport, ProviderId, ProviderSite, ProviderSpec, ReasoningEffort, ServiceKind, ServicePreset, SiteId, key_entries,
    key_env_var, load_user_secrets, merge_credentials, peek_user_secrets, stored_credential_set,
};
pub use runtime::{
    AUTO_WEEKLY_DELAY, AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, EXTRA_RECORDING_POLL, HOME_UNAVAILABLE, LEARN_NOTICE_DWELL, LearnNotice,
    LearnOutcome, LoneKeyTimes, MAX_ACTIVATION_MS, NoticeAccepted, PRESET_TRY_UNCONFIGURED, SERVE_UNAVAILABLE, TestHooks, now_ms,
};
pub use scenes::{AppRef, BuiltinScene, ContextSharing, Scene, SceneDraft, SceneError, SceneMatch, SceneOverrides, SceneRef, TakeContext};
pub use settings::{
    AudioCacheSettings, BackupSettings, DEFAULT_EXTRA_RECORDING_MS, DEFAULT_MAX_MINUTES, DEFAULT_TRANSLATE_TARGET, HOME_TOKEN_ENTRY, HistorySettings,
    HomeSettings, Locale, MAX_MINUTES_CHOICES, MAX_TRANSLATE_TARGETS, MIN_SERVE_PORT, OVERLAY_POSITION_MAX, OverlayColor, OverlayLayout, OverlayPlacement,
    OverlayPosition, OverlaySize, OverlayStyle, OverlaySurface, OverlayText, OverlayWave, PROXY_PASSWORD_ENTRY, PhoneTalkMode, ProxyMode, ProxySettings,
    ReadySound, RecordingSettings, RecordingSource, RefineReminder, SETTINGS_FILE_NAME, ServeSettings, Settings, SettingsStore, SystemThemePair, ThemeId,
    load_home_token, load_proxy_password, peek_proxy_password, proxy_error, proxy_error_text,
};
pub use view::{DeviceConnection, DeviceView, RelayFailure, RelaySource, RelayStatus};
pub use vocabulary::{
    DictionaryDraft, DictionaryEntry, EntrySource, ImportMode, PreviewDraft, ReplacementRule, RuleDraft, RuleKind, Vocabulary, VocabularyError, VocabularyHit,
    VocabularyHits, VocabularyPreview,
};
pub use voltip_platform::locale::Language;
pub use voltip_transport::FailureKind;

/// Errors surfaced to the UI as `CoreEvent::Error` or returned from command submission.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    /// Identity / secret store problems.
    #[error(transparent)]
    Identity(#[from] voltip_identity::IdentityError),
    /// Transport problems.
    #[error(transparent)]
    Transport(#[from] voltip_transport::TransportError),
    /// Pairing state machine misuse.
    #[error(transparent)]
    Pairing(#[from] voltip_pairing::PairingError),
    /// Protocol encode/decode.
    #[error(transparent)]
    Protocol(#[from] voltip_protocol::CodecError),
    /// Settings file problems.
    #[error("settings: {0}")]
    Settings(String),
    /// History file problems.
    #[error("history: {0}")]
    History(String),
    /// Dictation command refused or a pipeline step failed.
    #[error(transparent)]
    Dictation(#[from] DictationError),
    /// A dictionary / rule command, store or import was refused (docs/dictation.md §16).
    #[error(transparent)]
    Vocabulary(#[from] vocabulary::VocabularyError),
    /// A scene command or the scene store was refused (docs/dictation.md §18).
    #[error(transparent)]
    Scenes(#[from] scenes::SceneError),
    /// A preset command or the preset store was refused (docs/dictation.md §21).
    #[error(transparent)]
    Presets(#[from] presets::PresetError),
    /// A hotkey text the user typed or recorded is not a usable chord.
    #[error("hotkey: {0}")]
    Hotkey(#[from] hotkey::HotkeyError),
    /// An import was refused (docs/dictation.md §31).
    #[error(transparent)]
    Import(#[from] import::ImportError),
    /// The core task is gone.
    #[error("core is not running")]
    NotRunning,
    /// Command not valid right now (e.g. pairing while already pairing).
    #[error("{0}")]
    Invalid(String),
}

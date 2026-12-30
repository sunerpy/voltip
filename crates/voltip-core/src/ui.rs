//! UI-facing projection of [`CoreEvent`]: JSON-friendly (hex keys, tagged enums) and a cached
//! [`UiState`] so a freshly mounted webview can ask for "everything right now".

use serde::{Deserialize, Serialize};
use voltip_identity::{DeviceIdentityPublic, TrustedDevice};
use voltip_pairing::{PairingState, Snapshot};

use crate::phone::{PhoneTakeView, SentText};
use crate::presets::{CustomPreset, PresetTryOutcome};
use crate::{
    CoreEvent, DeviceView, DictationStatus, DictionaryEntry, EngineStatus, HistoryEntry, ModelState, ProbeReport, ProviderId, RefineFailure, RelayStatus,
    ReplacementRule, Scene, Settings, SwitchRefusal,
};

/// Event name used on the Tauri event bus.
pub const UI_EVENT_NAME: &str = "voltip://event";

/// What the webview receives.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UiEvent {
    /// Full state (sent once after `Ready`, and on request).
    State(Box<UiState>),
    /// Identity changed.
    Identity(DeviceIdentityPublic),
    /// Settings changed. Boxed: the settings are by far the largest event.
    Settings(Box<Settings>),
    /// Relay status.
    Relay(RelayStatus),
    /// Pairing screen.
    Pairing(Snapshot),
    /// Device list.
    Devices {
        /// Full replacement of the list.
        devices: Vec<DeviceView>,
    },
    /// New trusted device.
    Trusted(TrustedDevice),
    /// A trusted device unpaired this one (docs/pairing.md); it has left the device list too.
    Unpaired(TrustedDevice),
    /// Identity mismatch on a trusted device.
    IdentityChanged {
        /// Trusted record.
        previous: TrustedDevice,
        /// Presented key fingerprint.
        presented_fingerprint: String,
    },
    /// Text from a peer.
    Message {
        /// Sender's public key, lower-case hex.
        from: String,
        /// Body.
        body: String,
    },
    /// Non-fatal error.
    Error {
        /// Message.
        message: String,
        /// The recording take could not turn into another kind, and why
        /// ([`CoreEvent::SwitchRefused`]): the pages say it in their language instead of `message`,
        /// and the pill shows it for a few seconds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        switch_refused: Option<SwitchRefusal>,
    },
    /// Global hotkey registration / press state. Produced by the desktop shell (which owns the OS
    /// registration), folded into the same state as core events so the UI has one source of truth.
    Hotkey(Box<HotkeyStatus>),
    /// Dictation state machine moved.
    Dictation(DictationStatus),
    /// The newest history entries and how many there are (docs/dictation.md §4.4).
    History {
        /// The newest [`crate::history::RECENT_ENTRIES`], newest first.
        recent: Vec<HistoryEntry>,
        /// Entries in the history.
        total: u32,
    },
    /// Resolved engine configuration (providers, models, user-entered hosts, key presence; never a
    /// key and never the built-in host).
    Engines(EngineStatus),
    /// The answer to one `provider_probe` (not cached: the pane that asked shows it).
    ProviderProbe(ProbeReport),
    /// Local model library, full replacement (download progress is folded into the list).
    Models {
        /// Every catalogue entry with its install state.
        models: Vec<ModelState>,
    },
    /// Where the model library is and a move of it (docs/dictation.md §10.9), full replacement.
    ModelsLocation(crate::models_location::ModelsLocationView),
    /// Personal dictionary, full replacement (docs/dictation.md §16).
    Dictionary {
        /// Entries in order.
        entries: Vec<DictionaryEntry>,
        /// Only the active list is sent. Metadata lets the local editor select another.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profiles: Option<crate::vocabulary::DictionaryCatalog>,
    },
    /// Replacement rules, full replacement, in execution order (docs/dictation.md §16).
    Rules {
        /// Rules in order.
        rules: Vec<ReplacementRule>,
    },
    /// The pairs the dictionary's learning suggestions leave out (docs/dictation.md §16.10), full
    /// replacement, oldest first.
    VocabularyIgnored {
        /// The ignored pairs.
        pairs: Vec<crate::vocabulary::IgnoredPair>,
    },
    /// The pill's notice after a 从选中文字学习 (docs/dictation.md §35), full replacement; `None`
    /// when it went.
    LearnNotice {
        /// The notice.
        notice: Option<crate::LearnNotice>,
    },
    /// Scenes, full replacement, in matching order (docs/dictation.md §18).
    Scenes {
        /// Scenes in order.
        scenes: Vec<Scene>,
    },
    /// Custom presets, full replacement (docs/dictation.md §21).
    Presets {
        /// In the order they were made.
        presets: Vec<CustomPreset>,
    },
    /// The answer to one `presets_try`, tagged with the id the request carried (not cached).
    PresetTry {
        /// The request's id.
        id: u64,
        /// The text, or why there is none.
        outcome: PresetTryOutcome,
    },
    /// Where a 用 AI 预设处理 request is (docs/dictation.md §22; not cached): progress, and the
    /// processed text once it is stored with the entry.
    HistoryProcess {
        /// The request's id.
        request_id: u64,
        /// The entry.
        id: uuid::Uuid,
        /// Running, done, failed or cancelled.
        state: crate::history::process::ProcessState,
    },
    /// The recordings the audio cache holds (docs/dictation.md §26), full replacement.
    AudioCache(crate::audio_cache::AudioCacheView),
    /// Where the last 试识别 is (docs/dictation.md §30.5).
    RecognitionTrial {
        /// Running, its result, or why it gave none.
        trial: crate::trial::TrialView,
    },
    /// The import queue (docs/dictation.md §31), full replacement.
    Imports(crate::import::ImportsView),
    /// Where the automatic backups go, the newest one and the last failure (docs/dictation.md
    /// §4.6.1), full replacement.
    AutoBackup(crate::backup::auto::AutoBackupView),
    /// Updater progress. Produced by the desktop shell (which owns the updater plugin) and folded
    /// into the same state as core events, like [`UiEvent::Hotkey`].
    Update(UpdateStatus),
    /// The machine as the local engines see it (docs/dictation.md §10.6). Produced by the desktop
    /// shell once at start, folded like [`UiEvent::Hotkey`].
    Hardware(HardwareStatus),
    /// The phone's take streamed to a desktop (docs/dictation.md §20).
    PhoneTake {
        /// `None` before the first take.
        take: Option<PhoneTakeView>,
    },
    /// The phone's texts sent to a desktop (docs/dictation.md §20.6), newest first.
    SentTexts {
        /// The whole list.
        texts: Vec<SentText>,
    },
    /// Phone: its copies of its computers changed (docs/dictation.md §20.8).
    Mirrors {
        /// The whole list.
        mirrors: Vec<crate::sync::MirrorView>,
    },
    /// Phone: its records too large to upload.
    PhoneOutbox {
        /// Their ids.
        too_large: Vec<uuid::Uuid>,
    },
    /// The connectivity self-check started or finished.
    Connectivity(crate::connectivity::ConnectivityStatus),
    /// The local speech service started, stopped or failed to start (docs/dictation.md §23.6).
    Serve(ServeStatus),
    /// The local MCP service started, stopped or failed to start, a client came, or its recent
    /// activity changed (docs/dictation.md §25).
    Mcp(crate::mcp::McpStatus),
    /// The proxy's password was saved or removed, or the system's proxy was read again
    /// (docs/dictation.md §24).
    Network(NetworkStatus),
    /// The Home Assistant token was saved or removed, or a name sync ended (docs/dictation.md §36).
    Home(HomeStatus),
    /// The answer to one `home_probe` (not cached: the pane that asked shows it).
    HomeProbe(crate::home::HomeProbeOutcome),
    /// The built-in clean-up service's notice came or went (docs/dictation.md §3.6).
    RefineNotice {
        /// The notice; `None` once it is gone.
        notice: Option<RefineNotice>,
    },
    /// The notice that the built-in clean-up stopped came, changed or went (docs/dictation.md
    /// §3.19).
    RefineRetired {
        /// The notice; `None` once it is gone.
        notice: Option<RefineRetired>,
    },
    /// What there is to say about the built-in clean-up's closing came, changed or went
    /// (docs/dictation.md §3.19).
    RefineClosing {
        /// The closing; `None` once it has closed, and in a build without the clean-up.
        closing: Option<RefineClosing>,
    },
    /// Which automatic prompt is due, and what 关于与更新 says of them (docs/dictation.md §40).
    Prompts {
        /// All of it.
        prompts: crate::prompts::PromptsView,
    },
    /// The settings came to hold, or stopped holding, the keys recommended for this computer
    /// (docs/dictation.md §39.5).
    RecommendedKeys {
        /// They hold them.
        in_force: bool,
    },
    /// The built-in service's usage and this device's record (docs/dictation.md §27), full
    /// replacement.
    Usage(crate::usage::UsageView),
    /// The answer to a paste from the history (`crate::paste`): the desktop shell waits for it; the
    /// webview reads the `paste_text` command's answer instead and ignores the event.
    PasteResult {
        /// The command's id.
        request_id: u64,
        /// What became of the text.
        outcome: crate::paste::PasteOutcome,
    },
}

/// Where the in-app updater is (`UiState.update`, `packages/shared/src/schema.ts`
/// `updateStatusSchema`). The core only defines and folds the type; the desktop shell drives it.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum UpdateStatus {
    /// Nothing checked yet.
    #[default]
    Idle,
    /// Asking the update endpoint.
    Checking,
    /// The running version is the newest.
    UpToDate {
        /// Running version.
        version: String,
        /// Unix time in seconds of this check.
        checked_at: u64,
    },
    /// A newer version is published.
    Available {
        /// Published version.
        version: String,
        /// Running version.
        current: String,
        /// Release notes from the manifest, when any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        notes: Option<String>,
        /// Publish date from the manifest (RFC 3339), when any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        date: Option<String>,
    },
    /// The package is being downloaded.
    Downloading {
        /// Version being downloaded.
        version: String,
        /// Bytes received so far.
        received: u64,
        /// Total size when the server announced one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
    /// Downloaded and verified; installs on the install command or on the next start (auto mode).
    Ready {
        /// Version waiting to be installed.
        version: String,
    },
    /// The installer is running; the app is about to restart.
    Installing {
        /// Version being installed.
        version: String,
    },
    /// The last check / download / install failed.
    Failed {
        /// Human-readable reason.
        message: String,
    },
    /// This install is updated by the app store it came from (Google Play on Android): the phone
    /// only points there.
    Store {
        /// Running version.
        version: String,
    },
    /// This build has no update endpoint / public key baked in (or the shell has no updater).
    Disabled,
}

/// A project page the shell opens in the browser (`project_link_open`): the webview names the
/// page, never a URL, and the shell builds it from its own `Cargo.toml` `repository`.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectLink {
    /// The source repository.
    Source,
    /// Where to report a problem or ask for a feature: the repository's new-issue page.
    Feedback,
    /// The published releases, with their notes and downloads (the update dialog).
    Releases,
}

impl ProjectLink {
    /// The page under `repository` (`https://github.com/<owner>/<repo>`, no trailing slash needed).
    pub fn url(self, repository: &str) -> String {
        let base = repository.trim().trim_end_matches('/');
        match self {
            Self::Source => base.to_owned(),
            Self::Feedback => format!("{base}/issues/new/choose"),
            Self::Releases => format!("{base}/releases"),
        }
    }
}

/// The release page of `version` under `repository` (`release_page_open`, docs/dictation.md §40):
/// `{repository}/releases/tag/v{version}`. The webview names the version, which must be
/// `major.minor.patch` in digits, without leading zeros: nothing else reaches the address.
pub fn release_page_url(repository: &str, version: &str) -> Result<String, String> {
    let part = |p: &str| !p.is_empty() && p.len() <= 6 && p.bytes().all(|b| b.is_ascii_digit()) && (p == "0" || !p.starts_with('0'));
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 || !parts.iter().all(|p| part(p)) {
        return Err("release_page_open: the version must be major.minor.patch".into());
    }
    Ok(format!("{}/releases/tag/v{version}", repository.trim().trim_end_matches('/')))
}

/// The user guide's site (docs/site, published from sunerpy/firlab): English at the root,
/// Chinese under `/zh/`.
pub const GUIDE_SITE: &str = "https://voltip.firlab.app";

/// A page of the user guide the shell opens in the browser (`guide_open`): the webview names the
/// page and its language, never a URL.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GuidePage {
    /// 快速开始 (docs/site/guide/quick-start.md): the command menu's 使用教程.
    Start,
    /// 本机服务 (docs/site/recognition/service.md; docs/dictation.md §23.6).
    Service,
    /// 隐私 (docs/site/privacy.md): the phone's 关于 links it, as Google Play asks of an app that
    /// records audio (the Play listing, 2026-10-08).
    Privacy,
    /// AI 工具接入 (docs/site/recognition/mcp.md; docs/dictation.md §25).
    Mcp,
    /// The built-in service's usage and daily limits (docs/site/recognition/cloud.md, its
    /// 「内置服务的用量」 / "Built-in usage" section; docs/dictation.md §27).
    Usage,
    /// The phone's floating bubble and the background settings some phones need for it
    /// (docs/site/phone/index.md, its 「悬浮球」 / "Floating bubble" section; docs/dictation.md §20.12).
    Bubble,
    /// 服务商设置 (docs/site/recognition/providers.md): what each provider needs, at the section of
    /// the provider `guide_open` names (docs/dictation.md §3.16).
    Providers,
    /// 用 Groq 识别与润色 (docs/site/recognition/groq.md): signing up, making a key and filling it
    /// in, step by step (docs/dictation.md §3.19).
    Groq,
    /// Installing the phone app (docs/site/guide/install.md, its 「Android」 section): the 手机 page
    /// opens it and shows its address as a QR code (`@voltip/shared`'s `phoneInstallUrl`).
    Phone,
}

impl GuidePage {
    /// The page in the language of `locale` (a BCP 47 tag such as `zh-CN` or `en`): Chinese for
    /// `zh…`, English otherwise. A section is the anchor the site gives its heading, which is the
    /// heading's own words in each language; it is percent-encoded, since a URL with raw Chinese
    /// characters is not one every opener takes (macOS before 14 refuses it).
    pub fn url(self, locale: &str) -> String {
        let (en, zh) = match self {
            Self::Start => ("guide/quick-start", "guide/quick-start"),
            Self::Service => ("recognition/service", "recognition/service"),
            Self::Privacy => ("privacy", "privacy"),
            Self::Mcp => ("recognition/mcp", "recognition/mcp"),
            Self::Usage => ("recognition/cloud#built-in-usage", "recognition/cloud#内置服务的用量"),
            Self::Bubble => ("phone/#floating-bubble", "phone/#悬浮球"),
            Self::Providers => ("recognition/providers", "recognition/providers"),
            Self::Groq => ("recognition/groq", "recognition/groq"),
            Self::Phone => ("guide/install#android", "guide/install#android"),
        };
        let (prefix, path) = if crate::Language::for_language(locale).guide() == "zh" { ("zh/", zh) } else { ("", en) };
        let page = match path.split_once('#') {
            Some((page, section)) => format!("{page}#{}", percent_encode(section)),
            None => path.to_owned(),
        };
        format!("{GUIDE_SITE}/{prefix}{page}")
    }

    /// [`Self::url`], at `provider`'s section of [`Self::Providers`]. Each provider's heading there
    /// carries the same anchor in both languages, its wire name with hyphens (`volcengine-speech`);
    /// the other pages have no provider sections and ignore it.
    pub fn url_for(self, locale: &str, provider: Option<ProviderId>) -> String {
        match (self, provider) {
            (Self::Providers, Some(provider)) => format!("{}#{}", self.url(locale), provider_anchor(provider)),
            _ => self.url(locale),
        }
    }
}

/// The anchor of `provider`'s section on the guide's 服务商设置 page.
pub fn provider_anchor(provider: ProviderId) -> String {
    provider.as_str().replace('_', "-")
}

/// `s` with every byte outside RFC 3986's unreserved set as `%XX`.
fn percent_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// A GPU the local engines can run on (docs/dictation.md §10.6).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct GpuDevice {
    /// Backend device name (`Metal`, `Vulkan0`): what `EngineSettings.local_gpu` stores.
    pub name: String,
    /// What the driver calls it.
    pub description: String,
    /// Backend family (`metal`, `vulkan`, …).
    pub kind: String,
    /// Device memory in MiB (`0` when not reported).
    #[serde(default)]
    pub memory_mb: u64,
    /// Integrated (shares system memory).
    #[serde(default)]
    pub integrated: bool,
}

/// Whether the local speech service runs (docs/dictation.md §23.6).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServePhase {
    /// Switched off (or not available here).
    #[default]
    Off,
    /// Switched on, the listener being started.
    Starting,
    /// Listening on `address`.
    Running,
    /// Switched on but not listening: `error` says why (the port is taken).
    Failed,
}

/// `UiState.serve`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServeStatus {
    /// This app can host the service (the desktop).
    pub available: bool,
    /// Off, running or failed.
    pub phase: ServePhase,
    /// What a client sets as its base URL (`http://127.0.0.1:<port>/v1`) while running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// Why the service is not running although switched on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// `UiState.network` (docs/dictation.md §24): what the proxy settings (`Settings.proxy`) cannot
/// show by themselves.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NetworkStatus {
    /// A password for the manual proxy is in the keychain (the password itself never leaves it).
    pub proxy_password: bool,
    /// The proxy following the system means now for an `https://` request (`scheme://host:port`,
    /// without credentials); `None`: the system sets none, requests go direct. Read at start, when
    /// the proxy settings change, and on `RefreshNetwork`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_proxy: Option<String>,
}

/// `UiState.home` (docs/dictation.md §36): what the settings (`Settings.home`) cannot show by
/// themselves — whether the token is saved, and the names the last sync read.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HomeStatus {
    /// A token is in the keychain (the token itself never leaves it).
    pub token_saved: bool,
    /// The names in the home term pack the last sync that worked made.
    pub names_count: u32,
    /// When that sync ended, Unix milliseconds; `None` before the first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synced_at_ms: Option<u64>,
    /// Why the last sync failed, by kind; `None` when it worked or none ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<crate::home::HomeFailure>,
}

/// The machine as the local engines see it (docs/dictation.md §10.6). Shell-owned: empty until the
/// desktop shell reports, always empty on the phone.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct HardwareStatus {
    /// Logical CPUs (`0` until reported).
    #[serde(default)]
    pub cpu_threads: u32,
    /// GPUs this build has a backend for (empty in a CPU-only build).
    #[serde(default)]
    pub gpus: Vec<GpuDevice>,
}

/// What the shell knows about the global hotkey.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct HotkeyStatus {
    /// Chord actually registered with the OS (display form), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registered: Option<String>,
    /// Why the last registration failed (conflict with another app, unsupported chord, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The chord is currently held down.
    pub pressed: bool,
    /// The settings page is recording new keys; the OS registration is suspended meanwhile.
    #[serde(default)]
    pub capturing: bool,
    /// The shell's input hook records as well (docs/dictation.md §39.9): it hears lone keys, mouse
    /// buttons and second keys, and says what it heard in `captured`. `false` while recording
    /// leaves the page to record chords by itself.
    #[serde(default)]
    pub capture_hook: bool,
    /// What the hook heard since the recording began; the newest set of keys stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub captured: Option<crate::CapturedKeys>,
    /// Registration backend name for the settings page (`global-shortcut · Windows`).
    pub backend: String,
    /// The voice-edit chord actually registered (docs/dictation.md §19), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_registered: Option<String>,
    /// Why the voice-edit chord is not registered (conflict, pure Wayland, same as the dictation chord).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_error: Option<String>,
    /// The 复制上一条结果 chord actually registered (docs/dictation.md §28), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_last_registered: Option<String>,
    /// Why the 复制上一条结果 chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_last_error: Option<String>,
    /// The 从选中文字学习 chord actually registered (docs/dictation.md §35), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learn_registered: Option<String>,
    /// Why the 从选中文字学习 chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learn_error: Option<String>,
    /// The translation's chord actually registered (docs/dictation.md §39.4), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_registered: Option<String>,
    /// Why the translation's chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_error: Option<String>,
    /// The question's chord actually registered (docs/dictation.md §39.4), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_registered: Option<String>,
    /// Why the question's chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_error: Option<String>,
    /// The chord of a selection's translation actually registered (docs/dictation.md §39.11), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_selection_registered: Option<String>,
    /// Why that chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_selection_error: Option<String>,
    /// Why the second keys of the translation and the question do not work (docs/dictation.md
    /// §13.1): this platform cannot watch them, or no lone key is watched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub combos_error: Option<String>,
    /// The home chord actually registered (docs/dictation.md §36), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_registered: Option<String>,
    /// Why the home chord is not registered (conflict, pure Wayland, another chord's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_error: Option<String>,
    /// What the hotkey can do in the session the shell runs in (all `false` until it reports).
    #[serde(default)]
    pub capabilities: HotkeyCapabilities,
    /// The lone-key trigger the shell's input hook watches (docs/dictation.md §13.1), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_registered: Option<crate::SoloKey>,
    /// Why the chosen lone key is not watched (no hook on this session, a permission, a key this
    /// platform has not got).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_error: Option<String>,
    /// The lone key's hook is gone and being brought back (docs/dictation.md §29), and why: the
    /// settings page words it in the interface's language, naming the key. `None` while the hook
    /// runs, and when it could not be installed at all (that is `solo_error`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_loss: Option<crate::SoloLoss>,
    /// The lone key is currently held down on its own.
    #[serde(default)]
    pub solo_pressed: bool,
    /// When the shell last put the lone key's hook back by itself (docs/dictation.md §29: the
    /// system had removed it, the computer woke, the session was unlocked, the connection came
    /// back), milliseconds since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_recovered_at: Option<u64>,
    /// Esc cancels a running take here (docs/dictation.md §5): the shell takes the key from the
    /// system for every take, so the pages can name it. `false` on a pure Wayland session, where no
    /// key can be taken, while new keys are recorded, once the system refused it to a take, and
    /// until the shell reports.
    #[serde(default)]
    pub cancel_key_active: bool,
}

/// What the global hotkey can do in the session the desktop runs in (docs/dictation.md §13, §14),
/// as the shell measures it; the settings page shows it for this machine.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct HotkeyCapabilities {
    /// The shell can register a global chord here (not on a pure Wayland session).
    pub global: bool,
    /// The chord fires whichever window has the focus (under XWayland only while an X11 window does).
    pub everywhere: bool,
    /// Presses and releases both arrive, so press-and-hold activation works (a compositor
    /// shortcut only runs a command on the press).
    pub hold: bool,
    /// What a desktop or compositor shortcut runs to start and stop a take (`… --toggle`).
    pub toggle_command: String,
    /// The same for voice edit (`… --edit-toggle`).
    pub edit_toggle_command: String,
    /// The same for the home key (`… --home-toggle`, docs/dictation.md §36); empty from a shell
    /// that did not say.
    #[serde(default)]
    pub home_toggle_command: String,
    /// The lone keys the shell can watch here (docs/dictation.md §13.1); empty where no input hook
    /// exists (a pure Wayland session, the phone).
    #[serde(default)]
    pub solo_keys: Vec<crate::SoloKey>,
    /// The second keys that can join the lone key here (docs/dictation.md §13.1); empty where the
    /// shell cannot keep them from the application in front.
    #[serde(default)]
    pub solo_combos: Vec<crate::SoloCombo>,
    /// The keyboard layout types characters with the right Alt key (AltGr): it is no lone key.
    #[serde(default)]
    pub altgr: bool,
    /// What a desktop or compositor shortcut runs for a translation (`… --translate-toggle`); empty
    /// from a shell that did not say.
    #[serde(default)]
    pub translate_toggle_command: String,
    /// The same for a question (`… --ask-toggle`).
    #[serde(default)]
    pub ask_toggle_command: String,
    /// What translates the selected text (`… --translate-selection`).
    #[serde(default)]
    pub translate_selection_command: String,
}

/// Snapshot of everything the UI renders.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct UiState {
    /// This device.
    pub identity: Option<DeviceIdentityPublic>,
    /// Settings.
    pub settings: Settings,
    /// Secret store backend name.
    pub secret_backend: String,
    /// The app version (`""` until the core is ready).
    #[serde(default)]
    pub app_version: String,
    /// Relay status.
    pub relay: RelayStatus,
    /// Pairing screen.
    pub pairing: Snapshot,
    /// Device list.
    pub devices: Vec<DeviceView>,
    /// Global hotkey registration state (shell-owned; empty until the shell reports).
    #[serde(default)]
    pub hotkey: HotkeyStatus,
    /// Dictation state machine.
    #[serde(default)]
    pub dictation: DictationStatus,
    /// The newest history entries, newest first ([`crate::history::RECENT_ENTRIES`] at most); the
    /// rest is read through the history queries (docs/dictation.md §4.4).
    #[serde(default)]
    pub history_recent: Vec<HistoryEntry>,
    /// Entries in the history.
    #[serde(default)]
    pub history_total: u32,
    /// The recordings kept for recognising a take again (docs/dictation.md §26); `available` is
    /// false where the app keeps none (the phone).
    #[serde(default)]
    pub audio_cache: crate::audio_cache::AudioCacheView,
    /// The files being imported (docs/dictation.md §31); `available` is false where the app imports
    /// none (the phone).
    #[serde(default)]
    pub imports: crate::import::ImportsView,
    /// The automatic backups (docs/dictation.md §4.6.1); `available` is false where the app makes
    /// none (the phone).
    #[serde(default)]
    pub auto_backup: crate::backup::auto::AutoBackupView,
    /// The last 试识别 since the app started (docs/dictation.md §30.5); `None` before the first.
    #[serde(default)]
    pub recognition_trial: Option<crate::trial::TrialView>,
    /// Resolved ASR / refine / inject configuration.
    #[serde(default)]
    pub engines: EngineStatus,
    /// In-app updater state (shell-owned; `Idle` until the shell reports).
    #[serde(default)]
    pub update: UpdateStatus,
    /// Local model library (empty on shells without local models).
    #[serde(default)]
    pub models: Vec<ModelState>,
    /// Where that library is (docs/dictation.md §10.9); `available` is false without one.
    #[serde(default)]
    pub models_location: crate::models_location::ModelsLocationView,
    /// Personal dictionary (docs/dictation.md §16).
    #[serde(default)]
    pub dictionary: Vec<DictionaryEntry>,
    /// Local dictionary selector. Empty for a legacy single dictionary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dictionary_profiles: Option<crate::vocabulary::DictionaryCatalog>,
    /// Replacement rules in execution order (docs/dictation.md §16).
    #[serde(default)]
    pub rules: Vec<ReplacementRule>,
    /// The pairs the dictionary's learning suggestions leave out (docs/dictation.md §16.10); empty
    /// (and left off the wire) until the user ignores one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub vocabulary_ignored: Vec<crate::vocabulary::IgnoredPair>,
    /// The pill's notice after a 从选中文字学习 (docs/dictation.md §35); left off the wire while
    /// there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learn_notice: Option<crate::LearnNotice>,
    /// Scenes in matching order (docs/dictation.md §18).
    #[serde(default)]
    pub scenes: Vec<Scene>,
    /// Custom presets (docs/dictation.md §21); the built-in ones are the interface's own.
    #[serde(default)]
    pub presets: Vec<CustomPreset>,
    /// The phone's current or last take streamed to a desktop (docs/dictation.md §20); always
    /// `None` on the desktop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phone_take: Option<PhoneTakeView>,
    /// The texts this phone sent to a desktop (docs/dictation.md §20.6), newest first; always empty
    /// on the desktop.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sent_texts: Vec<SentText>,
    /// The machine as the local engines see it (shell-owned; empty until reported).
    #[serde(default)]
    pub hardware: HardwareStatus,
    /// The connectivity self-check: running, and the last report.
    #[serde(default)]
    pub connectivity: crate::connectivity::ConnectivityStatus,
    /// Phone: its copies of its computers' histories and settings (docs/dictation.md §20.8);
    /// always empty on the desktop.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors: Vec<crate::sync::MirrorView>,
    /// Phone: its own records too large to upload to a computer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub phone_outbox_too_large: Vec<uuid::Uuid>,
    /// The local speech service the app hosts (docs/dictation.md §23.6); `available` is false
    /// where the shell cannot host it (the phone).
    #[serde(default)]
    pub serve: ServeStatus,
    /// The proxy's password and the system's proxy (docs/dictation.md §24).
    #[serde(default)]
    pub network: NetworkStatus,
    /// The Home Assistant token and the name sync (docs/dictation.md §36).
    #[serde(default)]
    pub home: HomeStatus,
    /// The local MCP service the app hosts (docs/dictation.md §25); `available` is false where the
    /// shell cannot host it (the phone).
    #[serde(default)]
    pub mcp: crate::mcp::McpStatus,
    /// The built-in clean-up service turned a take down for want of capacity (docs/dictation.md
    /// §3.6); `None` when there is nothing to say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_notice: Option<RefineNotice>,
    /// The clean-up is set to the built-in service, which has closed or is not in this build
    /// (docs/dictation.md §3.19); `None` when there is nothing to say, or once the user closed it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_retired: Option<RefineRetired>,
    /// The built-in clean-up closes on a day that is known (docs/dictation.md §3.19); `None` in a
    /// build without it, and once it has closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_closing: Option<RefineClosing>,
    /// Which automatic prompt is due, and what 关于与更新 says of them (docs/dictation.md §40);
    /// `None` until the core said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompts: Option<crate::prompts::PromptsView>,
    /// The settings hold the keys recommended for this computer (docs/dictation.md §39.5); also
    /// where none are recommended (the phone).
    #[serde(default = "yes")]
    pub recommended_keys: bool,
    /// The built-in service's usage today and this device's record (docs/dictation.md §27).
    #[serde(default)]
    pub usage: crate::usage::UsageView,
}

const fn yes() -> bool {
    true
}

/// The built-in clean-up service turned a take's clean-up down for want of capacity
/// (docs/dictation.md §3.6): the raw text went in, and the interface suggests a provider of the
/// user's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefineNotice {
    /// What the service said: [`RefineFailure::RateLimited`] or [`RefineFailure::Quota`].
    pub failure: RefineFailure,
    /// When the take ended, Unix milliseconds.
    pub at_ms: u64,
}

/// The built-in clean-up stopped while this user's takes are set to it (docs/dictation.md §3.19):
/// recognition goes on, and the interface asks for a provider of the user's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefineRetired {
    /// The enabled scenes that switch the clean-up on by themselves: they ask for it even with the
    /// global switch off.
    pub scenes: u32,
}

/// The built-in clean-up closes on a day known in advance (docs/dictation.md §3.19) and still
/// answers: the interface says when beside it, and reminds whoever uses it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefineClosing {
    /// The day it closes, `YYYY-MM-DD`, from 0:00 Beijing time ([`crate::closing::REFINE_CLOSES_ON`]).
    pub closes_on: String,
    /// The day has come and the service still answers: it stops any time now.
    pub due: bool,
    /// How to remind this user; `None`: not at all (a service of their own, a closed card).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminder: Option<ClosingReminder>,
}

/// How the interface reminds the user of the built-in clean-up's closing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClosingReminder {
    /// The dialog, once, and the card behind it.
    Dialog,
    /// The home page's card.
    Card,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            identity: None,
            settings: Settings::default(),
            secret_backend: String::new(),
            app_version: String::new(),
            relay: RelayStatus {
                endpoint: None,
                source: crate::RelaySource::None,
                state: voltip_transport::ConnectionState::Disconnected,
                attempts: 0,
                last_failure: None,
            },
            pairing: idle_snapshot(),
            devices: Vec::new(),
            hotkey: HotkeyStatus::default(),
            dictation: DictationStatus::default(),
            history_recent: Vec::new(),
            history_total: 0,
            audio_cache: crate::audio_cache::AudioCacheView::default(),
            imports: crate::import::ImportsView::default(),
            auto_backup: crate::backup::auto::AutoBackupView::default(),
            recognition_trial: None,
            engines: EngineStatus::default(),
            update: UpdateStatus::default(),
            models: Vec::new(),
            models_location: crate::models_location::ModelsLocationView::default(),
            dictionary: Vec::new(),
            dictionary_profiles: None,
            rules: Vec::new(),
            vocabulary_ignored: Vec::new(),
            learn_notice: None,
            scenes: Vec::new(),
            presets: Vec::new(),
            phone_take: None,
            sent_texts: Vec::new(),
            hardware: HardwareStatus::default(),
            connectivity: crate::connectivity::ConnectivityStatus::default(),
            mirrors: Vec::new(),
            phone_outbox_too_large: Vec::new(),
            serve: ServeStatus::default(),
            network: NetworkStatus::default(),
            home: HomeStatus::default(),
            mcp: crate::mcp::McpStatus::default(),
            refine_notice: None,
            refine_retired: None,
            refine_closing: None,
            prompts: None,
            recommended_keys: true,
            usage: crate::usage::UsageView::default(),
        }
    }
}

fn idle_snapshot() -> Snapshot {
    Snapshot {
        state: PairingState::Idle,
        session_id: None,
        code: None,
        ticket_uri: None,
        expires_at: None,
        remaining_secs: None,
        safety_code: None,
        peer: None,
        local_confirmed: false,
        peer_confirmed: false,
        scanned: false,
    }
}

impl UiState {
    /// Fold a core event into the cache and return the UI event to broadcast.
    pub fn apply(&mut self, event: CoreEvent) -> UiEvent {
        match event {
            CoreEvent::Ready { identity, settings, secret_backend, app_version } => {
                self.identity = Some(identity);
                self.settings = settings;
                self.secret_backend = secret_backend.to_owned();
                self.app_version = app_version;
                UiEvent::State(Box::new(self.clone()))
            }
            CoreEvent::Identity(i) => {
                self.identity = Some(i.clone());
                UiEvent::Identity(i)
            }
            CoreEvent::Settings(s) => {
                self.settings = s.clone();
                UiEvent::Settings(Box::new(s))
            }
            CoreEvent::Mirrors(mirrors) => {
                self.mirrors = mirrors.clone();
                UiEvent::Mirrors { mirrors }
            }
            CoreEvent::PhoneOutbox { too_large } => {
                self.phone_outbox_too_large = too_large.clone();
                UiEvent::PhoneOutbox { too_large }
            }
            CoreEvent::Relay(r) => {
                self.relay = r.clone();
                UiEvent::Relay(r)
            }
            CoreEvent::Pairing(p) => {
                self.pairing = p.clone();
                UiEvent::Pairing(p)
            }
            CoreEvent::Devices(d) => {
                self.devices = d.clone();
                UiEvent::Devices { devices: d }
            }
            CoreEvent::Trusted(t) => UiEvent::Trusted(t),
            CoreEvent::Unpaired(t) => UiEvent::Unpaired(t),
            CoreEvent::IdentityChanged { previous, presented_fingerprint } => UiEvent::IdentityChanged { previous, presented_fingerprint },
            CoreEvent::Message { from, body } => UiEvent::Message { from: from.to_hex(), body },
            CoreEvent::Dictation(status) => {
                self.dictation = status.clone();
                UiEvent::Dictation(status)
            }
            CoreEvent::History { recent, total } => {
                self.history_recent = recent.clone();
                self.history_total = total;
                UiEvent::History { recent, total }
            }
            CoreEvent::Engines(status) => {
                self.engines = status.clone();
                UiEvent::Engines(status)
            }
            CoreEvent::Models(models) => {
                self.models = models.clone();
                UiEvent::Models { models }
            }
            CoreEvent::ModelsLocation(view) => {
                self.models_location = view.clone();
                UiEvent::ModelsLocation(view)
            }
            CoreEvent::Dictionary(entries) => {
                self.dictionary = entries.clone();
                self.dictionary_profiles = None;
                UiEvent::Dictionary { entries, profiles: None }
            }
            CoreEvent::DictionaryProfiled(entries, catalog) => {
                self.dictionary = entries.clone();
                self.dictionary_profiles = Some(catalog.clone());
                UiEvent::Dictionary { entries, profiles: Some(catalog) }
            }
            CoreEvent::Rules(rules) => {
                self.rules = rules.clone();
                UiEvent::Rules { rules }
            }
            CoreEvent::VocabularyIgnored(pairs) => {
                self.vocabulary_ignored = pairs.clone();
                UiEvent::VocabularyIgnored { pairs }
            }
            CoreEvent::LearnNotice(notice) => {
                self.learn_notice = notice.clone();
                UiEvent::LearnNotice { notice }
            }
            CoreEvent::Scenes(scenes) => {
                self.scenes = scenes.clone();
                UiEvent::Scenes { scenes }
            }
            CoreEvent::Presets(presets) => {
                self.presets = presets.clone();
                UiEvent::Presets { presets }
            }
            CoreEvent::PresetTry { id, outcome } => UiEvent::PresetTry { id, outcome },
            CoreEvent::HistoryProcess { request_id, id, state } => UiEvent::HistoryProcess { request_id, id, state },
            CoreEvent::AudioCache(view) => {
                self.audio_cache = view.clone();
                UiEvent::AudioCache(view)
            }
            CoreEvent::Imports(view) => {
                self.imports = view.clone();
                UiEvent::Imports(view)
            }
            CoreEvent::AutoBackup(view) => {
                self.auto_backup = view.clone();
                UiEvent::AutoBackup(view)
            }
            CoreEvent::RecognitionTrial(trial) => {
                self.recognition_trial = Some(trial.clone());
                UiEvent::RecognitionTrial { trial }
            }
            CoreEvent::ProviderProbe(report) => UiEvent::ProviderProbe(report),
            CoreEvent::Connectivity(status) => {
                self.connectivity = status.clone();
                UiEvent::Connectivity(status)
            }
            CoreEvent::RefineNotice(notice) => {
                self.refine_notice = notice;
                UiEvent::RefineNotice { notice }
            }
            CoreEvent::RefineRetired(notice) => {
                self.refine_retired = notice;
                UiEvent::RefineRetired { notice }
            }
            CoreEvent::RefineClosing(closing) => {
                self.refine_closing.clone_from(&closing);
                UiEvent::RefineClosing { closing }
            }
            CoreEvent::Prompts(prompts) => {
                self.prompts = Some(prompts.clone());
                UiEvent::Prompts { prompts }
            }
            CoreEvent::RecommendedKeys(in_force) => {
                self.recommended_keys = in_force;
                UiEvent::RecommendedKeys { in_force }
            }
            CoreEvent::Usage(usage) => {
                self.usage = usage.clone();
                UiEvent::Usage(usage)
            }
            CoreEvent::Serve(status) => {
                self.serve = status.clone();
                UiEvent::Serve(status)
            }
            CoreEvent::Network(status) => {
                self.network = status.clone();
                UiEvent::Network(status)
            }
            CoreEvent::Home(status) => {
                self.home = status.clone();
                UiEvent::Home(status)
            }
            CoreEvent::HomeProbe(outcome) => UiEvent::HomeProbe(outcome),
            CoreEvent::Mcp(status) => {
                self.mcp = status.clone();
                UiEvent::Mcp(status)
            }
            CoreEvent::PhoneTake(take) => {
                self.phone_take = take.clone();
                UiEvent::PhoneTake { take }
            }
            CoreEvent::SentTexts(texts) => {
                self.sent_texts = texts.clone();
                UiEvent::SentTexts { texts }
            }
            CoreEvent::PasteResult { request_id, outcome } => UiEvent::PasteResult { request_id, outcome },
            CoreEvent::Error(message) => UiEvent::Error { message, switch_refused: None },
            CoreEvent::SwitchRefused { reason, message } => UiEvent::Error { message, switch_refused: Some(reason) },
        }
    }

    /// Fold an event that did not come from the core (the shell's hotkey or updater status) into
    /// the cache. Returns the event unchanged so it can be broadcast on the same channel.
    pub fn apply_shell(&mut self, event: UiEvent) -> UiEvent {
        match &event {
            UiEvent::Hotkey(status) => self.hotkey = (**status).clone(),
            UiEvent::Update(status) => self.update = status.clone(),
            UiEvent::Hardware(status) => self.hardware = status.clone(),
            _ => {}
        }
        event
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use voltip_crypto::PublicKey;
    use voltip_protocol::{DeviceId, Platform};

    #[test]
    fn project_links_are_pages_of_the_repository() {
        let repo = "https://github.com/example/voltip";
        assert_eq!(ProjectLink::Source.url(repo), repo);
        assert_eq!(ProjectLink::Feedback.url(&format!("{repo}/")), format!("{repo}/issues/new/choose"));
        assert_eq!(ProjectLink::Releases.url(repo), format!("{repo}/releases"));
        assert_eq!(release_page_url(&format!("{repo}/"), "0.4.1"), Ok(format!("{repo}/releases/tag/v0.4.1")));
        assert_eq!(release_page_url(repo, "10.0.123"), Ok(format!("{repo}/releases/tag/v10.0.123")));
        for bad in ["", "0.4", "0.4.1.2", "v0.4.1", "0.4.1-rc.1", "0.04.1", "0.4.1/../../x", "0.4.1?x", "0.4. 1", "1234567.0.0", "０.4.1"] {
            assert!(release_page_url(repo, bad).is_err(), "{bad}");
        }
        assert_eq!(GuidePage::Start.url("zh-CN"), "https://voltip.firlab.app/zh/guide/quick-start");
        assert_eq!(GuidePage::Start.url("en"), "https://voltip.firlab.app/guide/quick-start");
        assert_eq!(serde_json::to_string(&GuidePage::Start).unwrap(), r#""start""#);
        assert_eq!(GuidePage::Service.url("zh-CN"), "https://voltip.firlab.app/zh/recognition/service");
        assert_eq!(GuidePage::Service.url("en"), "https://voltip.firlab.app/recognition/service");
        assert_eq!(GuidePage::Service.url("ZH-tw"), "https://voltip.firlab.app/zh/recognition/service");
        assert_eq!(serde_json::to_string(&GuidePage::Service).unwrap(), r#""service""#);
        assert_eq!(GuidePage::Privacy.url("zh-CN"), "https://voltip.firlab.app/zh/privacy");
        assert_eq!(GuidePage::Privacy.url("en"), "https://voltip.firlab.app/privacy");
        assert_eq!(serde_json::to_string(&GuidePage::Privacy).unwrap(), r#""privacy""#);
        assert_eq!(GuidePage::Mcp.url("zh-CN"), "https://voltip.firlab.app/zh/recognition/mcp");
        assert_eq!(GuidePage::Mcp.url("en"), "https://voltip.firlab.app/recognition/mcp");
        assert_eq!(serde_json::to_string(&GuidePage::Mcp).unwrap(), r#""mcp""#);
        // The anchor is the Chinese heading 内置服务的用量, percent-encoded.
        assert_eq!(
            GuidePage::Usage.url("zh-CN"),
            "https://voltip.firlab.app/zh/recognition/cloud#%E5%86%85%E7%BD%AE%E6%9C%8D%E5%8A%A1%E7%9A%84%E7%94%A8%E9%87%8F"
        );
        assert_eq!(GuidePage::Usage.url("en"), "https://voltip.firlab.app/recognition/cloud#built-in-usage");
        assert_eq!(serde_json::to_string(&GuidePage::Usage).unwrap(), r#""usage""#);
        // 悬浮球, percent-encoded.
        assert_eq!(GuidePage::Bubble.url("zh-CN"), "https://voltip.firlab.app/zh/phone/#%E6%82%AC%E6%B5%AE%E7%90%83");
        assert_eq!(GuidePage::Bubble.url("en"), "https://voltip.firlab.app/phone/#floating-bubble");
        assert_eq!(serde_json::to_string(&GuidePage::Bubble).unwrap(), r#""bubble""#);
        // docs/dictation.md §3.16: a provider's section, under one anchor in both languages.
        assert_eq!(GuidePage::Providers.url("zh-CN"), "https://voltip.firlab.app/zh/recognition/providers");
        assert_eq!(
            GuidePage::Providers.url_for("zh-CN", Some(ProviderId::VolcengineSpeech)),
            "https://voltip.firlab.app/zh/recognition/providers#volcengine-speech"
        );
        assert_eq!(GuidePage::Providers.url_for("en", Some(ProviderId::Groq)), "https://voltip.firlab.app/recognition/providers#groq");
        assert_eq!(GuidePage::Providers.url_for("en", None), "https://voltip.firlab.app/recognition/providers");
        assert_eq!(GuidePage::Privacy.url_for("en", Some(ProviderId::Groq)), GuidePage::Privacy.url("en"));
        assert_eq!(serde_json::to_string(&GuidePage::Providers).unwrap(), r#""providers""#);
        assert_eq!(GuidePage::Groq.url("zh-CN"), "https://voltip.firlab.app/zh/recognition/groq");
        assert_eq!(GuidePage::Groq.url("en"), "https://voltip.firlab.app/recognition/groq");
        assert_eq!(serde_json::to_string(&GuidePage::Groq).unwrap(), r#""groq""#);
        assert_eq!(GuidePage::Phone.url("zh-CN"), "https://voltip.firlab.app/zh/guide/install#android");
        assert_eq!(GuidePage::Phone.url("en"), "https://voltip.firlab.app/guide/install#android");
        assert_eq!(serde_json::to_string(&GuidePage::Phone).unwrap(), r#""phone""#);
        assert_eq!(serde_json::to_string(&ProjectLink::Feedback).unwrap(), r#""feedback""#);
        assert_eq!(serde_json::from_str::<ProjectLink>(r#""source""#).unwrap(), ProjectLink::Source);
    }

    #[test]
    fn state_folds_events_and_serializes_with_tags() {
        let mut st = UiState::default();
        assert!(st.identity.is_none());
        let id = DeviceIdentityPublic {
            device_id: DeviceId::random(),
            name: "Desk".into(),
            platform: Platform::Windows,
            public_key: PublicKey([1; 32]),
            fingerprint: "x".into(),
        };
        let ev = st.apply(CoreEvent::Ready { identity: id.clone(), settings: Settings::default(), secret_backend: "memory", app_version: "1.2.3".into() });
        assert!(matches!(ev, UiEvent::State(ref s) if s.identity.as_ref() == Some(&id) && s.secret_backend == "memory"));
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"state","identity":"#), "{json}");
        let back: UiEvent = serde_json::from_str(&json).unwrap();
        assert_eq!(back, ev);
        let ev = st.apply(CoreEvent::Message { from: PublicKey([0xab; 32]), body: "hi".into() });
        assert_eq!(serde_json::to_string(&ev).unwrap(), format!(r#"{{"type":"message","from":"{}","body":"hi"}}"#, "ab".repeat(32)));
        let ev = st.apply(CoreEvent::Error("boom".into()));
        assert_eq!(serde_json::to_string(&ev).unwrap(), r#"{"type":"error","message":"boom"}"#);
        // docs/dictation.md §39.4: a refused switch says which refusal it is.
        let ev = st.apply(CoreEvent::SwitchRefused { reason: SwitchRefusal::Long, message: SwitchRefusal::Long.text().into() });
        assert_eq!(serde_json::to_string(&ev).unwrap(), r#"{"type":"error","message":"录音已超过 2 分钟，不能切换用途","switch_refused":"long"}"#);
        st.apply(CoreEvent::Relay(RelayStatus {
            endpoint: Some("wss://x".into()),
            source: crate::RelaySource::User,
            state: voltip_transport::ConnectionState::Connected,
            attempts: 0,
            last_failure: None,
        }));
        assert_eq!(st.relay.state, voltip_transport::ConnectionState::Connected);
        let renamed = DeviceIdentityPublic { name: "Studio".into(), ..id };
        st.apply(CoreEvent::Identity(renamed.clone()));
        assert_eq!(st.identity.as_ref().unwrap().name, "Studio");
        let s2 = Settings { theme: crate::ThemeId::Warm, ..Settings::default() };
        st.apply(CoreEvent::Settings(s2.clone()));
        assert_eq!(st.settings, s2);
        let snap = idle_snapshot();
        st.apply(CoreEvent::Pairing(snap.clone()));
        assert_eq!(st.pairing, snap);
        st.apply(CoreEvent::Devices(vec![]));
        let rec = TrustedDevice {
            device_id: DeviceId::random(),
            name: "P".into(),
            platform: Platform::Android,
            public_key: PublicKey([2; 32]),
            fingerprint: "f".into(),
            trusted_at: 1,
            last_seen: None,
            sync: true,
            sync_gen: 0,
        };
        assert!(matches!(st.apply(CoreEvent::Trusted(rec.clone())), UiEvent::Trusted(_)));
        let ev = st.apply(CoreEvent::IdentityChanged { previous: rec, presented_fingerprint: "AA".into() });
        assert!(serde_json::to_string(&ev).unwrap().contains(r#""type":"identity_changed""#));
        assert_eq!(UI_EVENT_NAME, "voltip://event");
    }

    #[test]
    fn dictation_history_and_engines_fold_and_default_when_absent() {
        let mut st = UiState::default();
        assert_eq!(st.dictation, DictationStatus::default());
        let status = DictationStatus::dictation(crate::DictationPhase::Listening { started_at: 1, ready: true, live: None, locked: false }, 1);
        let ev = st.apply(CoreEvent::Dictation(status.clone()));
        assert_eq!(st.dictation, status);
        let json = serde_json::to_string(&ev).unwrap();
        assert_eq!(json, r#"{"type":"dictation","phase":{"phase":"listening","started_at":1,"ready":true,"locked":false},"session":1,"kind":"dictation"}"#);
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let entry = HistoryEntry {
            id: uuid::Uuid::nil(),
            at_ms: 1,
            raw_text: "a".into(),
            text: "a。".into(),
            refined: true,
            asr_model: "m".into(),
            asr_note: None,
            asr_provider: None,
            asr_fallback: None,
            refine_model: Some("r".into()),
            refine_provider: None,
            refine_fallback: None,
            duration_ms: 2,
            asr_ms: 3,
            refine_ms: Some(4),
            refine_failure: None,
            refine_error: None,
            outcome: crate::Outcome::Inserted { via: crate::dictation::Via::Paste, check: None },
            starred: false,
            mode: crate::OutputMode::WholeTake,
            segments: None,
            live_error: None,
            vocabulary: None,
            kind: crate::TakeKind::Dictation,
            edit: None,
            app: None,
            scene: None,
            preset: None,
            output_language: None,
            origin: None,
            processed: None,
            corrected: None,
            file: None,
            timing: None,
            dictionary_id: None,
            glossary_sent: None,
        };
        let ev = st.apply(CoreEvent::History { recent: vec![entry.clone()], total: 7 });
        assert_eq!((st.history_recent.clone(), st.history_total), (vec![entry], 7));
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"history","recent":[{"id":"00000000-"#) && json.ends_with(r#""total":7}"#), "{json}");
        let engines = EngineStatus { asr_host: "asr.example.test".into(), ..EngineStatus::default() };
        let ev = st.apply(CoreEvent::Engines(engines.clone()));
        assert_eq!(st.engines, engines);
        assert!(
            serde_json::to_string(&ev)
                .unwrap()
                .starts_with(r#"{"type":"engines","asr_provider":"builtin","asr_ready":false,"asr_model":"","asr_host":"asr.example.test""#)
        );
        // The model library folds as a list (struct variant, like `devices`).
        assert!(st.models.is_empty());
        let model = ModelState {
            id: "sense-voice-small".into(),
            name: "SenseVoice Small".into(),
            engine: "sense_voice".into(),
            tier: "light".into(),
            capabilities: vec!["offline".into()],
            languages: vec!["zh".into()],
            size_bytes: 1,
            description: "d".into(),
            recommended: true,
            repo: "example/model".into(),
            dir: String::new(),
            files: Vec::new(),
            package: None,
            terms: None,
            active: true,
            state: crate::ModelInstallState::Verifying,
        };
        let ev = st.apply(CoreEvent::Models(vec![model.clone()]));
        assert_eq!(st.models, vec![model]);
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"models","models":[{"id":"sense-voice-small""#), "{json}");
        assert!(json.contains(r#""state":{"kind":"verifying"}"#), "{json}");
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        // A state serialized before the dictation fields existed still parses.
        let legacy = r#"{"identity":null,"settings":{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true},"secret_backend":"","relay":{"state":"disconnected","attempts":0},"pairing":{"state":{"state":"idle"},"local_confirmed":false,"peer_confirmed":false},"devices":[]}"#;
        let back: UiState = serde_json::from_str(legacy).unwrap();
        // The stored theme stays (new installs start on 澄空, 0.1.1); everything else defaults, but
        // the extra recording a file did not have reads as 0 (new installs start at 150, §30.4).
        let settings =
            Settings { theme: crate::ThemeId::Light, system_theme_pair: crate::SystemThemePair::unnamed(), extra_recording_ms: 0, ..Settings::default() };
        assert_eq!(back, UiState { settings, ..UiState::default() });
    }

    /// docs/dictation.md §16.4: the dictionary and the rules fold as lists (struct variants, like
    /// `models`), and a state serialized before them parses with empty lists.
    #[test]
    fn dictionary_and_rules_fold_as_lists() {
        let mut st = UiState::default();
        let id = uuid::Uuid::nil();
        let entry = DictionaryEntry {
            id,
            term: "Voltip".into(),
            heard_as: vec!["沃提普".into()],
            enabled: true,
            source: crate::EntrySource::Manual,
            created_at_ms: 1,
            updated_at_ms: 1,
        };
        let ev = st.apply(CoreEvent::Dictionary(vec![entry.clone()]));
        assert_eq!(st.dictionary, vec![entry]);
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"dictionary","entries":[{"id":"00000000-"#), "{json}");
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let rule = ReplacementRule {
            id,
            name: "n".into(),
            kind: crate::RuleKind::Literal,
            pattern: "a".into(),
            replacement: "b".into(),
            case_sensitive: true,
            enabled: true,
            created_at_ms: 1,
            updated_at_ms: 1,
            source: crate::EntrySource::Manual,
            pending: false,
        };
        let ev = st.apply(CoreEvent::Rules(vec![rule.clone()]));
        assert_eq!(st.rules, vec![rule]);
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"rules","rules":[{"id":"00000000-"#), "{json}");
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let legacy = r#"{"identity":null,"settings":{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true},"secret_backend":"","relay":{"state":"disconnected","attempts":0},"pairing":{"state":{"state":"idle"},"local_confirmed":false,"peer_confirmed":false},"devices":[]}"#;
        let back: UiState = serde_json::from_str(legacy).unwrap();
        assert!(back.dictionary.is_empty() && back.rules.is_empty());
    }

    /// docs/dictation.md §18.6: the scenes fold as a list (a struct variant), and a state serialized
    /// before them parses with an empty list.
    #[test]
    fn scenes_fold_as_a_list() {
        let mut st = UiState::default();
        let scene = crate::Scene {
            id: uuid::Uuid::nil(),
            name: "聊天".into(),
            enabled: true,
            matching: crate::SceneMatch { apps: vec!["slack".into()], title_contains: Vec::new() },
            overrides: crate::SceneOverrides::default(),
            created_at_ms: 1,
            updated_at_ms: 1,
            builtin: None,
        };
        let ev = st.apply(CoreEvent::Scenes(vec![scene.clone()]));
        assert_eq!(st.scenes, vec![scene]);
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.starts_with(r#"{"type":"scenes","scenes":[{"id":"00000000-"#), "{json}");
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let legacy = r#"{"identity":null,"settings":{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true},"secret_backend":"","relay":{"state":"disconnected","attempts":0},"pairing":{"state":{"state":"idle"},"local_confirmed":false,"peer_confirmed":false},"devices":[]}"#;
        assert!(serde_json::from_str::<UiState>(legacy).unwrap().scenes.is_empty());
    }

    /// Shell-produced events fold into the cache exactly like core events: the hotkey status and
    /// the updater status both land in `UiState`, everything else passes through untouched.
    #[test]
    fn shell_events_fold_hotkey_and_update_and_serialize_with_tags() {
        let mut st = UiState::default();
        assert_eq!(st.update, UpdateStatus::Idle);
        let hk = HotkeyStatus { registered: Some("Ctrl+Alt+Space".into()), backend: "x".into(), ..HotkeyStatus::default() };
        let event = UiEvent::Hotkey(Box::new(hk.clone()));
        assert_eq!(st.apply_shell(event.clone()), event);
        assert_eq!(st.hotkey, hk);
        let available = UpdateStatus::Available { version: "2.1.0".into(), current: "2.0.0".into(), notes: None, date: Some("2026-09-25T00:00:00Z".into()) };
        let ev = st.apply_shell(UiEvent::Update(available.clone()));
        assert_eq!(st.update, available);
        let json = serde_json::to_string(&ev).unwrap();
        assert_eq!(json, r#"{"type":"update","state":"available","version":"2.1.0","current":"2.0.0","date":"2026-09-25T00:00:00Z"}"#, "None is omitted");
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        // An unrelated event passes through and changes nothing.
        let before = st.clone();
        let error = UiEvent::Error { message: "x".into(), switch_refused: None };
        assert_eq!(st.apply_shell(error.clone()), error);
        assert_eq!(st, before);
        // Every variant carries its `state` tag; the shell publishes these in this order in auto mode.
        for (status, wire) in [
            (UpdateStatus::Idle, r#"{"state":"idle"}"#),
            (UpdateStatus::Checking, r#"{"state":"checking"}"#),
            (UpdateStatus::UpToDate { version: "2.0.0".into(), checked_at: 7 }, r#"{"state":"up_to_date","version":"2.0.0","checked_at":7}"#),
            (UpdateStatus::Downloading { version: "2.1.0".into(), received: 10, total: None }, r#"{"state":"downloading","version":"2.1.0","received":10}"#),
            (UpdateStatus::Ready { version: "2.1.0".into() }, r#"{"state":"ready","version":"2.1.0"}"#),
            (UpdateStatus::Installing { version: "2.1.0".into() }, r#"{"state":"installing","version":"2.1.0"}"#),
            (UpdateStatus::Failed { message: "offline".into() }, r#"{"state":"failed","message":"offline"}"#),
            (UpdateStatus::Disabled, r#"{"state":"disabled"}"#),
        ] {
            assert_eq!(serde_json::to_string(&status).unwrap(), wire);
            assert_eq!(serde_json::from_str::<UpdateStatus>(wire).unwrap(), status);
            st.apply_shell(UiEvent::Update(status.clone()));
            assert_eq!(st.update, status);
        }
        // A state serialized before the updater existed parses with `Idle`.
        let legacy = r#"{"identity":null,"settings":{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true},"secret_backend":"","relay":{"state":"disconnected","attempts":0},"pairing":{"state":{"state":"idle"},"local_confirmed":false,"peer_confirmed":false},"devices":[]}"#;
        assert_eq!(serde_json::from_str::<UiState>(legacy).unwrap().update, UpdateStatus::Idle);
    }

    /// docs/dictation.md §36: the token's presence and the name sync fold into `UiState.home`, the
    /// probe's answer passes through uncached; a state and a hotkey status serialized before the
    /// home take parse with nothing set up, and the home chord's fields stay off the wire while
    /// unset.
    #[test]
    fn the_home_status_folds_and_the_probe_passes_through() {
        let mut st = UiState::default();
        assert_eq!(st.home, HomeStatus::default());
        let synced = HomeStatus { token_saved: true, names_count: 42, synced_at_ms: Some(1_764_000_000_000), error: None };
        let ev = st.apply(CoreEvent::Home(synced.clone()));
        assert_eq!(st.home, synced);
        let json = serde_json::to_string(&ev).unwrap();
        assert_eq!(json, r#"{"type":"home","token_saved":true,"names_count":42,"synced_at_ms":1764000000000}"#);
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let failed = HomeStatus { error: Some(crate::home::HomeFailure::Auth), ..synced.clone() };
        assert!(serde_json::to_string(&failed).unwrap().ends_with(r#""error":"auth"}"#));
        let before = st.clone();
        let probe = crate::home::HomeProbeOutcome::refused(crate::home::HomeProbeFailure::PlainHttp);
        let ev = st.apply(CoreEvent::HomeProbe(probe.clone()));
        assert_eq!(ev, UiEvent::HomeProbe(probe));
        assert_eq!(st, before, "the probe's answer is not cached");
        let json = serde_json::to_string(&ev).unwrap();
        assert_eq!(json, r#"{"type":"home_probe","result":"failed","reason":"plain_http"}"#);
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ev);
        let ok = UiEvent::HomeProbe(crate::home::HomeProbeOutcome::Ok { version: Some("2026.11.3".into()), latency_ms: 80 });
        let json = serde_json::to_string(&ok).unwrap();
        assert_eq!(json, r#"{"type":"home_probe","result":"ok","version":"2026.11.3","latency_ms":80}"#);
        assert_eq!(serde_json::from_str::<UiEvent>(&json).unwrap(), ok);
        let legacy = r#"{"identity":null,"settings":{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true},"secret_backend":"","relay":{"state":"disconnected","attempts":0},"pairing":{"state":{"state":"idle"},"local_confirmed":false,"peer_confirmed":false},"devices":[]}"#;
        assert_eq!(serde_json::from_str::<UiState>(legacy).unwrap().home, HomeStatus::default());
        let hotkey: HotkeyStatus = serde_json::from_str(
            r#"{"pressed":false,"backend":"x","capabilities":{"global":true,"everywhere":true,"hold":true,"toggle_command":"t","edit_toggle_command":"e"}}"#,
        )
        .unwrap();
        assert_eq!((hotkey.home_registered, hotkey.home_error, hotkey.capabilities.home_toggle_command.as_str()), (None, None, ""));
        let shown = HotkeyStatus { home_registered: Some("Ctrl+Alt+H".into()), ..HotkeyStatus::default() };
        let json = serde_json::to_string(&shown).unwrap();
        assert!(json.contains(r#""home_registered":"Ctrl+Alt+H""#) && !json.contains("home_error"), "{json}");
    }
}

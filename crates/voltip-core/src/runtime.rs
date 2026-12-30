//! The core task: owns all state, consumes commands and link events, emits UI events.
//!
//! Connectivity model (docs/pairing.md 「只走中继」): every device keeps one link to the relay.
//! Pairing runs on it, and paired devices meet again on a rendezvous channel there, with a Noise
//! session of their own on top. The link notices a dead socket and reconnects by itself, and is
//! told to check at once when a dead socket is likely ([`CoreCommand::ReconnectRelay`], a wake-up
//! from sleep); an `attach` the relay refuses is asked again ([`CoreConfig::attach_retry`]).

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;
use voltip_crypto::{PublicKey, Role};
use voltip_identity::{DeviceIdentity, DeviceIdentityPublic, IdentityCheck, IdentityManager, SecretStore, TrustedDevice, TrustedDeviceStore};
use voltip_pairing::{Action, Event, Initiator, JoinMethod, NonceLedger, Now, PairingState, Reachability, Responder, Snapshot, Timeouts};
use voltip_protocol::app::AppMessage;
use voltip_protocol::relay::{RelayErrorCode, RelayFrame};
use voltip_protocol::ticket::PairingTicket;
use voltip_protocol::{PairCode, ProtocolVersion, SessionId};
use voltip_transport::{ConnectionState, LinkConfig, LinkEvent, ReconnectPolicy, RelayEndpoint, RelayLink, StateChange};

use crate::dictation::activation::{Activation, ActivationConfig, ActivationMachine, Edge, EdgeSource, Intent, Joined, PhaseHint};
use crate::dictation::engine::{Effect, Internal};
use crate::dictation::{
    DictationEngine, DictationError, DictationPhase, DictationPorts, DictationStatus, LevelFrame, MAX_DONE_DWELL_MS, MIN_DONE_DWELL_MS, RefineHints,
    SelectionTiming, SwitchRefusal, TakeKind,
};
use crate::engine_patch::EngineSettingsPatch;
use crate::engines::{
    BuiltIn, EngineSettings, EngineStatus, FallbackSettings, GlossaryRoute, MAX_FALLBACK_MODELS, MAX_LOCAL_THREADS, ProviderId, ResolvedEngines, ServiceKind,
    UserSecrets,
};
use crate::history::{HistoryEntry, HistoryStore};
use crate::logged;
use crate::mode_keys::{Chord, ModeKeys, RecommendedKeys, check_combos, checked_chord, combo_modifier, keys_for_existing, solo_modifier, with_solo_key};
use crate::models::{CancelToken, DEFAULT_LOCAL_MODEL_ID, ModelInstallState, ModelManager, ModelState};
use crate::peer::{Incoming, LinkId, ParkedChannel, PeerPath, PeerPhase, PeerState};
use crate::presets::{CustomPreset, PresetDraft, PresetStore, PresetTrial, PresetTryOutcome};
use crate::providers::{ProbeError, ProbeFailure, ProbeOutcome, ProbeReport, key_entry, load_user_secrets, usable_models};
use crate::scenes::{ContextSharing, Scene, SceneDraft, SceneStore};
use crate::settings::{Locale, Settings, SettingsStore, SystemThemePair, ThemeId};
use crate::view::{DeviceConnection, DeviceView, RelaySource, RelayStatus};
use crate::vocabulary::{DictionaryDraft, DictionaryEntry, DictionaryStore, EntrySource, ImportMode, ReplacementRule, RuleDraft, RuleStore};
use crate::{CoreError, Modifier, is_initiator, rendezvous_channel};

mod always_on;
mod audio;
use audio::{Recovery, audio_at_start, keeps_audio, leftovers_at_start};
mod auto_backup;
pub use auto_backup::AUTO_WEEKLY_DELAY;
mod backup;
mod check;
mod closing;
mod edit_follow;
mod home;
pub use home::HOME_UNAVAILABLE;
mod import;
mod in_force;
mod learn;
pub use learn::{LEARN_NOTICE_DWELL, LearnNotice, LearnOutcome, NoticeAccepted};
mod listing;
mod mcp;
mod models_move;
mod network;
mod notice;
mod processing;
mod prompts;
mod serve;
pub use serve::SERVE_UNAVAILABLE;
mod sync;
mod take_codec;
mod takes;
mod texts;
mod usage;

/// Directory under the app data dir that holds the local model library.
pub const MODELS_DIR_NAME: &str = "models";

/// Download progress reaches the UI at most this often per model …
pub const MODEL_PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
/// … unless this many bytes arrived since the last report.
pub const MODEL_PROGRESS_BYTES: u64 = 1024 * 1024;

/// The extra-recording window (`Settings.extra_recording_ms`) is waited out in slices this long,
/// so a cancel or a second stop takes effect within one slice.
pub const EXTRA_RECORDING_POLL: Duration = Duration::from_millis(25);
/// Upper bound for `Settings.hold_threshold_ms` and `Settings.extra_recording_ms` (a typo must not
/// make the key or the stop unusable).
pub const MAX_ACTIVATION_MS: u32 = 5_000;
/// Who started, stopped or cancelled a take when no key's edge did (`Runtime::log_take`): the
/// interface's command, or the phone that streams it.
const BY_COMMAND: &str = "command";
const BY_PHONE: &str = "phone";

/// Milliseconds since the Unix epoch: the clock of `CoreCommand::HotkeyEdge { at_ms }`. Shells
/// stamp their edges with it so the runtime's grace timer and the machine agree on "now".
pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)).unwrap_or(0)
}

/// docs/dictation.md §10.10: a model under terms not agreed to on this computer is neither
/// downloaded nor imported.
fn refuse_unagreed_terms(entry: &ModelState) -> Result<(), CoreError> {
    match entry.terms {
        Some(terms) if !terms.accepted => Err(CoreError::Invalid("models: 需要先同意该模型的使用条款".into())),
        _ => Ok(()),
    }
}

/// Startup configuration.
#[derive(Clone, Debug)]
pub struct CoreConfig {
    /// Where `settings.json` and `trusted-devices.json` live.
    pub data_dir: PathBuf,
    /// Name given to a brand-new identity.
    pub default_device_name: String,
    /// Sent in relay `hello`.
    pub client_version: String,
    /// The app version the About pane shows (the shells pass their package version).
    pub app_version: String,
    /// Pairing deadlines.
    pub pairing_timeouts: Timeouts,
    /// Relay reconnect policy.
    pub reconnect: ReconnectPolicy,
    /// The relay link's heartbeat (`LinkConfig::ping_interval`): a dead socket is noticed within
    /// this plus `relay_pong_timeout`.
    pub relay_ping_interval: Duration,
    /// `LinkConfig::pong_timeout`.
    pub relay_pong_timeout: Duration,
    /// `LinkConfig::probe_timeout`: how long the ping of [`CoreCommand::ReconnectRelay`] may go
    /// unanswered before the link reconnects.
    pub relay_probe_timeout: Duration,
    /// An `attach` the relay refused is asked again after this long (docs/pairing.md 「重连」): a
    /// connection of this device that died without closing can still hold its place on the channel
    /// (`channel_full`) until the relay notices it is gone.
    pub attach_retry: Duration,
    /// Tick cadence (drives pairing timeouts and retries).
    pub tick: Duration,
    /// A trusted-peer re-handshake that has not finished within this long is abandoned
    /// (the peer shows as offline again instead of "connecting" forever).
    pub peer_handshake_timeout: Duration,
    /// Where local ASR models are installed (docs/dictation.md §10): `<data_dir>/models`, or the
    /// folder `models-location.json` names (§10.9). The shell builds its `ModelStore` from this so
    /// the core and the store agree on one place.
    pub models_root: PathBuf,
    /// Run takes whose audio a trusted phone streams (docs/dictation.md §20): the desktop yes,
    /// the phone no (it answers `unavailable`).
    pub accepts_phone_takes: bool,
    /// Keep the newest takes' recordings so they can be recognised again (docs/dictation.md §26):
    /// the desktop yes, the phone no (its interface offers none of it).
    pub keeps_audio: bool,
    /// The shell shows result cards (docs/dictation.md §28): the desktop's pill keeps 没有写进去,
    /// 窗口已切换 and the failures on screen until they are closed. Off (the default; the phone,
    /// the local speech service), every terminal state goes after its dwell.
    pub result_cards: bool,
    /// How long the pill's notice after a 从选中文字学习 stays once it shows, and again after each
    /// of its buttons (docs/dictation.md §35): [`LEARN_NOTICE_DWELL`]; tests shorten it.
    pub learn_notice_dwell: Duration,
    /// How long a held lone key leaves open what its press is for (docs/dictation.md §13.1); tests
    /// change it.
    pub lone_key_times: LoneKeyTimes,
    /// The times of 自动跟踪输入框里的修改 (docs/dictation.md §35.10): how often the field is read,
    /// how long a correction stands before it is kept, when the follow ends; tests shorten them.
    pub follow_times: crate::vocabulary::follow::FollowTimes,
    /// Make the weekly automatic backup and show the automatic backups (docs/dictation.md
    /// §4.6.1): the desktop yes, the phone and the local speech service no. The backups before an
    /// update and before a replacing import are made wherever they are asked for.
    pub auto_backup: bool,
    /// The shell shows the live preview (the desktop's pill). The phone does not, so the built-in
    /// service sends no previews there (docs/dictation.md §11.8): each would be a request for
    /// nothing.
    pub shows_live_preview: bool,
    /// Keep the built-in scenes in the scene list (docs/dictation.md §18.10), with this host's
    /// default applications.
    pub builtin_scenes: bool,
    /// The phone (user decision 2026-10-01): the user picks a take's scene (`Settings.pinned_scene`),
    /// so the scene list follows a phone's rules — built-in scenes without applications, and a scene
    /// of the user's need not name one — whatever host the tests run on.
    pub manual_scenes: bool,
    /// Starts the local speech service's listener (docs/dictation.md §23.6); `None` on shells that
    /// cannot host it (the phone), whose service commands are then refused.
    pub serve_host: Option<Arc<dyn crate::serve::ServeHost>>,
    /// Starts the local MCP service's listener (docs/dictation.md §25); `None` on shells that cannot
    /// host it (the phone), whose MCP commands are then refused.
    pub mcp_host: Option<Arc<dyn crate::mcp::McpHost>>,
    /// Decodes the audio and video files the history imports (docs/dictation.md §31); `None` on
    /// shells that import none (the phone), whose import commands are then refused.
    pub media_decoder: Option<Arc<dyn crate::import::MediaDecoder>>,
    /// Which side of the sync this core plays (docs/dictation.md §20.8): the desktop shell sets
    /// `Computer`, the phone shell `Phone`.
    pub sync_role: crate::sync::SyncRole,
    /// A phone asks again when a request has had no answer for this long; the wait doubles up to
    /// `sync_request_timeout_max`.
    pub sync_request_timeout: Duration,
    /// The longest wait between two requests that go unanswered.
    pub sync_request_timeout_max: Duration,
    /// A phone sends an upload again when it is not confirmed this long after its last part.
    pub sync_upload_timeout: Duration,
    /// Tests only: how long a phone takes to apply each batch.
    pub sync_apply_delay: Duration,
    /// A phone's record larger than this stays on the phone ([`crate::sync::MAX_ENTRY_BYTES`]; the
    /// tests make it small).
    pub sync_max_entry_bytes: usize,
    /// The phone's copies of its computers' histories; the bridge reads them through the same
    /// value (its locks keep a deletion from meeting a query).
    pub mirror_files: Arc<crate::sync::MirrorFiles>,
    /// What the bulk traffic reached (the end-to-end tests read it).
    pub sync_stats: Arc<crate::sync::SyncStats>,
    /// The icons of the applications the history names (docs/dictation.md §18.12): the core says
    /// which application a take is for and what became of the history, the bridge answers the
    /// interface from the same value. `None` on shells that name no application (the phone, the
    /// local speech service).
    pub app_icons: Option<Arc<crate::app_icons::AppIcons>>,
    /// The proxy plan of the process (docs/dictation.md §24): the core puts `Settings.proxy` in
    /// force on it, and the relay link uses it; the shell hands the same value to every client it
    /// builds (the engines, model downloads, feedback, update checks).
    pub network: Arc<voltip_net::Network>,
    /// Asks the built-in service for this device's day (docs/dictation.md §27); `None`: the usage
    /// shows what the service's answers report, and nothing is asked.
    pub usage_probe: Option<Arc<dyn crate::usage::UsageProbe>>,
    /// This device's tickets (docs/pairing.md 「设备票据」), from a build that carries the build
    /// key: shown to the build's own relay and the built-in service, never to a relay or provider
    /// the user entered. `None`: none are sent.
    pub tickets: Option<Arc<dyn voltip_access::TicketSource>>,
    /// Reaches the user's Home Assistant (docs/dictation.md §36): the home takes, the settings'
    /// 测试连接 and the name sync go through it. `None` on shells that reach none (the phone, the
    /// local speech service): a home take ends at once as `home_unavailable`, and the home
    /// commands are refused.
    pub home: Option<Arc<dyn crate::home::HomeAssistant>>,
    /// The computer's keyboard as the desktop shell found it (docs/dictation.md §39.5): the keys a
    /// new install starts with, the ones an older install is given for the translation and the
    /// question, and the ones the settings recommend, follow it. `None` (the default; the phone,
    /// the local speech service): no key is recommended or given, and a new install keeps the
    /// defaults.
    pub host_keys: Option<crate::mode_keys::HostKeys>,
    /// The language the interface starts in on this computer, when the shell knows it: a new
    /// install in English translates into Chinese first (docs/dictation.md §39.2).
    pub system_language: Option<crate::Language>,
    /// A new install opens the setup guide by itself at its first start
    /// ([`Settings::setup_guide_pending`], docs/dictation.md §15.1). The desktop shell sets it; the
    /// phone and the local speech service have no such guide.
    pub opens_setup_guide: bool,
    /// Tests only.
    #[doc(hidden)]
    pub test_hooks: TestHooks,
}

/// Decides whether a test's transport loses an application message.
#[doc(hidden)]
pub type DropApp = Arc<dyn Fn(&AppMessage) -> bool + Send + Sync>;

/// Decides whether a test's transport loses a payload from a peer (sealed or a handshake message).
#[doc(hidden)]
pub type DropPayload = Arc<dyn Fn(&[u8]) -> bool + Send + Sync>;

/// Ways the end-to-end tests disturb a core's traffic (never set by a shell).
#[doc(hidden)]
#[derive(Clone, Default)]
pub struct TestHooks {
    /// An application message this returns `true` for is dropped instead of sent.
    pub drop_app: Option<DropApp>,
    /// The relay link's writer waits on this (`LinkConfig::write_gate`).
    pub relay_write_gate: Option<Arc<tokio::sync::RwLock<()>>>,
    /// A computer answers a phone's request only once it is this old.
    pub answer_delay: Duration,
    /// A payload from a peer this returns `true` for is dropped before it is read.
    pub drop_peer_payload: Option<DropPayload>,
    /// The built-in service the core runs with instead of the build's (`BuiltIn::from_build`).
    pub built_in: Option<BuiltIn>,
    /// The time the built-in clean-up's closing goes by (docs/dictation.md §3.19) instead of the
    /// computer's.
    pub clock: Option<crate::closing::Clock>,
    /// The time the automatic prompts go by (docs/dictation.md §40) instead of the computer's.
    pub prompts_clock: Option<crate::prompts::Clock>,
    /// The time zone their days are counted in instead of the computer's.
    pub prompts_offset: Option<crate::prompts::LocalOffset>,
}

impl std::fmt::Debug for TestHooks {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TestHooks")
            .field("drop_app", &self.drop_app.is_some())
            .field("relay_write_gate", &self.relay_write_gate.is_some())
            .field("answer_delay", &self.answer_delay)
            .field("drop_peer_payload", &self.drop_peer_payload.is_some())
            .field("built_in", &self.built_in.is_some())
            .field("clock", &self.clock.is_some())
            .field("prompts_clock", &self.prompts_clock.is_some())
            .field("prompts_offset", &self.prompts_offset.is_some())
            .finish()
    }
}

impl CoreConfig {
    /// Defaults for `data_dir`.
    pub fn new(data_dir: PathBuf) -> Self {
        let data_dir_for_mirrors = data_dir.clone();
        Self {
            models_root: crate::models_location::root(&data_dir),
            data_dir,
            default_device_name: default_device_name(),
            client_version: format!("voltip/{}", env!("CARGO_PKG_VERSION")),
            app_version: env!("CARGO_PKG_VERSION").to_owned(),
            pairing_timeouts: Timeouts::default(),
            reconnect: ReconnectPolicy::default(),
            relay_ping_interval: Duration::from_secs(15),
            relay_pong_timeout: Duration::from_secs(10),
            relay_probe_timeout: Duration::from_secs(5),
            attach_retry: Duration::from_secs(4),
            tick: Duration::from_secs(1),
            peer_handshake_timeout: Duration::from_secs(15),
            accepts_phone_takes: true,
            keeps_audio: true,
            result_cards: false,
            learn_notice_dwell: LEARN_NOTICE_DWELL,
            lone_key_times: LoneKeyTimes::default(),
            follow_times: crate::vocabulary::follow::FollowTimes::default(),
            auto_backup: false,
            shows_live_preview: true,
            builtin_scenes: true,
            manual_scenes: false,
            serve_host: None,
            mcp_host: None,
            media_decoder: None,
            sync_role: crate::sync::SyncRole::Off,
            sync_request_timeout: Duration::from_secs(30),
            sync_request_timeout_max: Duration::from_secs(300),
            sync_upload_timeout: Duration::from_secs(60),
            sync_apply_delay: Duration::ZERO,
            sync_max_entry_bytes: crate::sync::MAX_ENTRY_BYTES,
            mirror_files: Arc::new(crate::sync::MirrorFiles::new(&data_dir_for_mirrors)),
            sync_stats: Arc::default(),
            app_icons: None,
            network: voltip_net::Network::new(),
            usage_probe: None,
            tickets: None,
            home: None,
            host_keys: None,
            system_language: None,
            opens_setup_guide: false,
            test_hooks: TestHooks::default(),
        }
    }
}

fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("{} Device", voltip_protocol::Platform::current().label()))
}

/// Commands from the UI.
#[derive(Debug, Clone)]
pub enum CoreCommand {
    /// Desktop: create a pairing session on the relay.
    StartPairing,
    /// Phone: join by six digits.
    JoinWithCode(String),
    /// Phone: join by scanned `voltip://pair?...` URI.
    JoinWithTicket(String),
    /// User compared safety codes and accepted.
    ConfirmPairing,
    /// User rejected.
    RejectPairing,
    /// Abort the current pairing.
    CancelPairing,
    /// Return the pairing screen to idle after a terminal state.
    ResetPairing,
    /// Remove a trusted device.
    ForgetDevice(PublicKey),
    /// Computer: sync with this phone or not (docs/dictation.md §20.8).
    SetDeviceSync {
        /// The phone.
        key: PublicKey,
        /// On or off.
        on: bool,
    },
    /// Rename this device.
    RenameDevice(String),
    /// Change relay configuration (takes effect immediately).
    SetRelay {
        /// Explicit URL or `None` for the build default.
        url: Option<String>,
        /// Master switch.
        enabled: bool,
    },
    /// Change the global dictation hotkey (validated; persisted; shells re-register it on `Settings`).
    SetHotkey(String),
    /// Change (`Some`) or switch off (`None`) the voice-edit hotkey (docs/dictation.md §19);
    /// validated like the dictation hotkey and refused when it is the same chord.
    SetEditHotkey(Option<String>),
    /// Choose (`Some`) or clear (`None`) the 复制上一条结果 hotkey (docs/dictation.md §28); validated
    /// like the dictation hotkey and refused when it is another key's chord.
    SetCopyLastHotkey(Option<String>),
    /// 从选中文字学习 hotkey (docs/dictation.md §35): a chord, or `None` for none (the default);
    /// never one of the other chords.
    SetLearnHotkey(Option<String>),
    /// The home hotkey (docs/dictation.md §36): a chord, or `None` for none (the default); never
    /// one of the other chords.
    SetHomeHotkey(Option<String>),
    /// The user's Home Assistant (docs/dictation.md §36): the address and the pipeline, checked and
    /// persisted, and the token for the keychain — `None` keeps the saved one, an empty one
    /// removes it. In force for the next home take; the names are synced again.
    SetHome {
        /// The whole setting.
        home: crate::settings::HomeSettings,
        /// The token for the keychain.
        token: Option<String>,
    },
    /// The settings' 测试连接 (docs/dictation.md §36): sign in to Home Assistant with the values in
    /// the form (`None` or blank = the saved ones; the token is never stored by the probe); answered
    /// by [`CoreEvent::HomeProbe`].
    HomeProbe {
        /// Address being edited.
        url: Option<String>,
        /// Token being edited.
        token: Option<String>,
        /// Pipeline being edited.
        pipeline: Option<String>,
    },
    /// Read the names of the areas, devices and entities again now (docs/dictation.md §36): the
    /// home term pack follows, and `CoreEvent::Home` says how it went.
    HomeSyncNames,
    /// Choose (`Some`) or switch off (`None`) the lone-key trigger (docs/dictation.md §13.1);
    /// persisted, the desktop shell (un)installs its input hook on `Settings`. Refused when it is
    /// the second key of a translation or a question.
    SetSoloKey(Option<crate::SoloKey>),
    /// The keys of the translation and of the question (docs/dictation.md §39.4), all four at
    /// once: checked as a whole, so a clash changes none of them; persisted.
    SetModeKeys(crate::mode_keys::ModeKeys),
    /// Put the keys recommended for this computer in force (docs/dictation.md §39.5): the
    /// activation, the lone key and the keys of the translation and of the question, nothing else.
    /// Refused on a shell without global keys, and when another function uses one of the chords.
    ApplyRecommendedKeys,
    /// The languages a translation can be written in and the one in use (docs/dictation.md §39.2);
    /// checked, persisted, and applied to a translation that is still recording.
    SetTranslateTargets {
        /// Language codes in the user's order.
        targets: Vec<String>,
        /// The one in use.
        current: String,
    },
    /// Write translations in this language of the list from now on, the one that is still
    /// recording included (docs/dictation.md §39.2); persisted.
    SetTranslateTarget(String),
    /// Turn the take that is recording into one of this kind — a dictation, a translation or a
    /// question (docs/dictation.md §39.4): the recording goes on. Refused, with the reason, when
    /// the take cannot be another kind any more; it goes on as it was then.
    SwitchTakeKind(TakeKind),
    /// What the dictation pill looks like (docs/dictation.md §39.6; persisted; the pill follows the
    /// `Settings` event).
    SetOverlayStyle(crate::settings::OverlayStyle),
    /// The microphone takes record from (`Some` device id) or the system default (`None`);
    /// persisted, used from the next take on.
    SetMicrophone(Option<String>),
    /// A dictation take's source and longest length (docs/dictation.md §22); validated,
    /// persisted, used from the next take on.
    SetRecording(crate::settings::RecordingSettings),
    /// Change theme.
    SetTheme {
        /// Theme.
        theme: ThemeId,
        /// Follow OS.
        follow_system: bool,
    },
    /// The two themes following the system switches between (persisted). The chosen theme and
    /// whether the system is followed stay as they are.
    SetSystemThemePair(SystemThemePair),
    /// Change the UI language (persisted; every window follows the `Settings` event).
    SetLocale(Locale),
    /// Turn the desktop shell's automatic update check on or off (persisted; the shell follows the
    /// `Settings` event).
    SetAutoUpdate(bool),
    /// History recording and retention (docs/dictation.md §4); a smaller `keep` trims at once.
    SetHistory(crate::settings::HistorySettings),
    /// Where the dictation pill appears (persisted; the desktop shell follows the `Settings` event).
    /// Clears the place the pill was dragged to (docs/dictation.md §38).
    SetOverlay(crate::settings::OverlayPlacement),
    /// The placement together with the place the pill was dragged to: the appearance settings put
    /// back as they were.
    SetOverlayAt(crate::settings::OverlayPlacement, crate::settings::OverlayPosition),
    /// Where the user dragged the pill, or `None` (docs/dictation.md §38; persisted). Not a webview
    /// command: the desktop shell sends it when a drag ends.
    SetOverlayPosition(Option<crate::settings::OverlayPosition>),
    /// Phone: stream a take to the trusted desktop `to`, which records, recognises and delivers
    /// it (docs/dictation.md §20); answered by `PhoneTake` events.
    PhoneTakeStart {
        /// The desktop.
        to: PublicKey,
    },
    /// Phone: the speaker let go; the rest of the audio goes out and the desktop delivers.
    PhoneTakeStop,
    /// Phone: discard the take on both ends.
    PhoneTakeCancel,
    /// Phone: send `body` to the online trusted desktop `to`, to be inserted at its cursor
    /// (docs/dictation.md §20.6); listed in `UiState.sent_texts` until the desktop answers.
    PhoneTextSend {
        /// The desktop.
        to: PublicKey,
        /// 1..=`MAX_PHONE_TEXT_CHARS` characters, not only whitespace.
        body: String,
        /// Typed or the clipboard.
        source: crate::phone::PhoneTextSource,
    },
    /// Phone: forget the list of sent texts.
    SentTextsClear,
    /// Desktop: paste a result from the history into the window the user came from
    /// ([`crate::paste`]); [`CoreEvent::PasteResult`] answers with the same `request_id`. Refused
    /// while a take runs; never recorded in the history.
    PasteText {
        /// Picked by the shell to find the answer.
        request_id: u64,
        /// The text.
        text: String,
        /// The window the shell found, or why there is none.
        target: crate::paste::PasteTarget,
    },
    /// Keep a pairing open until turned off (persisted, `Settings.pairing_always_on`; desktop only).
    SetPairingAlwaysOn(bool),
    /// The network changed or the app came back to the front (docs/pairing.md 「重连」): the relay
    /// link checks its socket at once and reconnects at once when it is gone, instead of waiting
    /// for its heartbeat or its backoff.
    ReconnectRelay,
    /// Send text to an online trusted device.
    SendText {
        /// Recipient.
        to: PublicKey,
        /// Body.
        body: String,
    },
    /// Re-emit the device list.
    RefreshDevices,
    /// Probe the relay, ping the online devices, and report ([`crate::connectivity`]).
    CheckConnectivity,
    /// Open the microphone (hotkey pressed / "开始听写").
    DictationStart,
    /// Close the microphone and run ASR → refine → inject (hotkey released / "停止").
    DictationStop,
    /// Discard the recording or the pending result.
    DictationCancel,
    /// The result card's 关闭, or its 粘贴 that went in (docs/dictation.md §28), for the take
    /// `session`: that take's terminal phase goes to `Idle` now; any other take or phase stays as
    /// it is.
    DictationDismiss {
        /// `DictationStatus.session` of the take whose card it is.
        session: u64,
    },
    /// 复制上一条结果 (docs/dictation.md §28): the newest result's text onto the clipboard, on a
    /// blocking thread; `reply` gets what happened.
    CopyLastResult(crate::last_result::CopyLastReply),
    /// 从选中文字学习 (docs/dictation.md §35): copy the selection of the application in front and
    /// learn from the takes it corrects; what came of it shows as `UiState.learn_notice`. Ignored
    /// while a take is under way. `source` decides which modifiers the user may still hold.
    LearnSelection {
        /// The shortcut, or `voltip --learn-selection`.
        source: EdgeSource,
    },
    /// The learn notice's 加入词典 (docs/dictation.md §35), for notice `id`.
    LearnNoticeAccept {
        /// `LearnNotice::id`.
        id: u64,
    },
    /// The learn notice's 撤销.
    LearnNoticeUndo {
        /// `LearnNotice::id`.
        id: u64,
    },
    /// The learn notice's ×.
    LearnNoticeDismiss {
        /// `LearnNotice::id`.
        id: u64,
    },
    /// The learn notice's 查看 or 打开设置 (a page of the main window): the notice stays its
    /// whole time again, as after its other buttons.
    LearnNoticeKeep {
        /// `LearnNotice::id`.
        id: u64,
    },
    /// Forget the user's correction of a history entry (its detail's 移除, docs/dictation.md §35).
    HistoryClearCorrected(Uuid),
    /// A physical edge from the lone-key hook, distinct from the registered dictation chord.
    /// Only the former can be waiting for a second key (docs/dictation.md §13.1).
    SoloKeyEdge {
        /// The key the hook watches.
        key: crate::SoloKey,
        /// Whether it went down.
        pressed: bool,
        /// The shell's timestamp in [`now_ms`] milliseconds.
        at_ms: u64,
    },
    /// The lone-key hook stopped or was put back. Forget a press still waiting for its meaning.
    ForgetSoloPress,
    /// A hotkey / CLI key transition (docs/dictation.md §13): the activation machine turns it into
    /// start / stop / cancel / lock according to `Settings.activation`.
    HotkeyEdge {
        /// Key down (`true`) or up.
        pressed: bool,
        /// When, in [`now_ms`] milliseconds (only differences matter).
        at_ms: u64,
        /// Hotkey, CLI or UI.
        source: EdgeSource,
        /// Which key: the dictation hotkey, the voice-edit hotkey (docs/dictation.md §19), the
        /// home hotkey (§36), the translation's or the question's (§39.4).
        purpose: TakeKind,
        /// Another key or button joined the held lone-key trigger (docs/dictation.md §13.1): the
        /// press began a shortcut, so the take it started is cancelled ([`ActivationMachine::chorded`]).
        /// `pressed` is not read then.
        chorded: bool,
        /// One of the second keys joined the held key (docs/dictation.md §39.4): what the press
        /// began becomes a take of this kind, and the key is still down. `pressed` is not read
        /// then either.
        joined: Option<TakeKind>,
    },
    /// Change how the hotkey drives a dictation (persisted; the machine follows at once).
    SetActivation {
        /// `hold` | `toggle` | `hold_or_toggle`.
        activation: Activation,
        /// `hold_or_toggle` threshold, ≤ [`MAX_ACTIVATION_MS`].
        hold_threshold_ms: u32,
        /// Trailing capture after a stop, ≤ [`MAX_ACTIVATION_MS`].
        extra_recording_ms: u32,
    },
    /// Replace `Settings.engines`; clients are rebuilt and `Engines` re-emitted.
    SetEngines(EngineSettings),
    /// Change some fields of `Settings.engines` and leave the others as they are now: what the
    /// interface sends for one setting, whose copy of the others may be older. Checked, saved and
    /// answered as [`Self::SetEngines`].
    PatchEngines(EngineSettingsPatch),
    /// Forget which `kind` models ran out of quota (docs/dictation.md §3.5, 重新检查): the next
    /// request starts from the selected model again.
    ResetQuota(ServiceKind),
    /// Store (`Some`) or delete (`None`) the user's key for a provider's service (a vendor's
    /// services share one key). The value never comes back out.
    SetProviderKey {
        /// Provider.
        provider: ProviderId,
        /// Service the key was entered for.
        kind: ServiceKind,
        /// New value; `None` / empty deletes.
        value: Option<String>,
    },
    /// Ask a provider's service for its model list (docs/dictation.md §3.3) with the values in
    /// the form (`None` = the saved ones); answered by `CoreEvent::ProviderProbe`.
    ProbeProvider {
        /// Provider.
        provider: ProviderId,
        /// Service.
        kind: ServiceKind,
        /// Base URL being edited.
        base_url: Option<String>,
        /// Key being edited (never stored by the probe): for a credential of several fields, the
        /// fields typed, merged over the saved ones as saving would merge them.
        key: Option<String>,
        /// Model being edited (`None` = the saved one, else the default): the one a vendor that
        /// lists no models is checked with (docs/dictation.md §3.15).
        model: Option<String>,
    },
    /// List a provider's service's models with the saved endpoint and key (docs/dictation.md
    /// §3.3), as a model list opens; the list arrives in `Engines` (`ServiceStatus.listed`).
    RefreshProviderModels {
        /// Provider.
        provider: ProviderId,
        /// Service.
        kind: ServiceKind,
    },
    /// Remove one history entry.
    HistoryDelete(Uuid),
    /// Remove every history entry.
    HistoryClear,
    /// Flag / unflag a history entry.
    HistoryStar(Uuid, bool),
    /// Write a local phone transcript version, returning the durable state to that editor.
    HistoryEdit {
        /// Record id in this device's own history.
        id: Uuid,
        /// Last revision returned to this editor.
        expected: Option<Uuid>,
        /// Change to the local versions.
        change: crate::history::EditChange,
        /// Completion after the transaction, including stale-edit errors.
        reply: crate::vocabulary::Reply<Result<crate::history::EntryEdits, String>>,
    },
    /// 用 AI 预设处理 (docs/dictation.md §22): the entry's text through `preset` in parts; progress
    /// and the end arrive as [`CoreEvent::HistoryProcess`] with `request_id`, and the result is
    /// stored with the entry.
    HistoryProcess {
        /// Echoed in every answer.
        request_id: u64,
        /// The entry.
        id: Uuid,
        /// A built-in or custom preset (a custom one that is gone is 校对).
        preset: crate::presets::PresetId,
    },
    /// Stop a [`CoreCommand::HistoryProcess`]; nothing is stored.
    HistoryProcessCancel {
        /// The request to stop.
        request_id: u64,
    },
    /// Replace `Settings.audio_cache` (docs/dictation.md §26): off deletes the kept recordings,
    /// tighter limits drop the oldest at once.
    SetAudioCache(crate::settings::AudioCacheSettings),
    /// Delete every kept recording.
    AudioCacheClear,
    /// Delete one kept recording.
    AudioCacheDelete(Uuid),
    /// Recognise a kept recording again (docs/dictation.md §26): a take through the pipeline whose
    /// text goes to the clipboard and into the history as a new entry; it runs like any take, so
    /// it is refused while another one runs. `models` it runs on instead of the settings' (§26.4),
    /// for this take only.
    AudioRetake {
        /// The recording.
        id: Uuid,
        /// Other models than the settings', if any.
        models: crate::audio_cache::RetakeModels,
    },
    /// 用最近一条录音试一下 (docs/dictation.md §30.5): the newest kept recording recognised with the
    /// clients the next take uses and the saved settings; the answer is
    /// [`CoreEvent::RecognitionTrial`]. Nothing is pasted, copied or written to the history; refused
    /// while a trial runs.
    RecognitionTrial,
    /// Fetch and verify a local model (catalogue id); progress arrives as `Models` events.
    ModelDownload(String),
    /// Stop a running download (`.part` files stay for a resume).
    ModelCancel(String),
    /// Delete an installed (or partially downloaded) model directory.
    ModelRemove(String),
    /// Install a model from files a person downloaded into its directory (docs/dictation.md
    /// §10): the result arrives as `Models` events (`installed`, or `import_incomplete` naming
    /// the files).
    ModelImport(String),
    /// Agree, on this computer, to the terms a local model comes under (docs/dictation.md §10.10):
    /// recorded in `<data_dir>/model-terms.json`; the engines and the library are published again.
    /// Until then the model is neither downloaded nor imported.
    ModelTermsAccept(String),
    /// Move the model library into this folder, or back to `<data_dir>/models` with `None`
    /// (docs/dictation.md §10.9): progress and the end arrive as `ModelsLocation` events. Refused
    /// while a model downloads or the library already moves.
    ModelsRelocate(Option<PathBuf>),
    /// Stop a move before it switches; everything stays where it was.
    ModelsRelocateCancel,
    /// Append a personal dictionary entry (docs/dictation.md §16).
    DictionaryAdd {
        /// Term, mis-hearings, flag.
        draft: DictionaryDraft,
        /// Manual, or the history entry it came from.
        source: EntrySource,
    },
    /// Replace an entry's term, mis-hearings and flag.
    DictionaryUpdate {
        /// Which entry.
        id: Uuid,
        /// New content.
        draft: DictionaryDraft,
    },
    /// Delete a dictionary entry.
    DictionaryRemove(Uuid),
    /// Reorder the dictionary (a permutation of the current ids; order = glossary priority).
    DictionaryReorder(Vec<Uuid>),
    /// Obtain the current immutable matchers and the matching rule drafts in one snapshot.
    /// Text stays at the bridge, where the preview runs off the main and core threads.
    VocabularySnapshot(crate::vocabulary::Reply<(Arc<crate::vocabulary::Vocabulary>, Vec<ReplacementRule>)>),
    /// Inspect one explicitly selected destination at the revision in the UI, without
    /// broadcasting its entries to any other window.
    DictionaryEntries {
        /// Book to read and expected revision.
        target: crate::vocabulary::DictionaryTarget,
        /// If present, only these historical hits, across all books, at this revision.
        entry_ids: Option<Vec<Uuid>>,
        /// The complete list or requested hits, or a stale snapshot refusal.
        reply: crate::vocabulary::Reply<Result<Vec<DictionaryEntry>, String>>,
    },
    /// Apply one change to an identified dictionary snapshot and acknowledge it after fsync.
    DictionaryManage {
        /// Absent only on a legacy single dictionary.
        target: Option<crate::vocabulary::DictionaryTarget>,
        /// The requested change.
        action: crate::vocabulary::ProfileAction,
        /// The result is for the originating editor.
        reply: crate::vocabulary::Reply<Result<(), String>>,
    },
    /// Add a learning suggestion to the dictionary (docs/dictation.md §16.10): a new entry from
    /// history entry `history_id`, or `heard` added to the entry with that right spelling; `reply`
    /// gets what 撤销 needs, or why nothing changed.
    SuggestionAccept {
        /// Explicit destination. Omission keeps the existing active-book behaviour.
        destination: Option<crate::vocabulary::DictionaryTarget>,
        /// What the recogniser wrote.
        heard: String,
        /// What the polished text has instead: the right spelling.
        polished: String,
        /// The take the first example comes from.
        history_id: Uuid,
        /// Where the answer goes.
        reply: crate::vocabulary::Reply<crate::vocabulary::AcceptOutcome>,
    },
    /// Take an accept back while the entry is still as the accept left it.
    SuggestionUndo {
        /// The accept (`SuggestionUndo::id`).
        id: Uuid,
        /// Where the answer goes.
        reply: crate::vocabulary::Reply<crate::vocabulary::UndoOutcome>,
    },
    /// Leave a pair out of the learning suggestions from now on (忽略).
    SuggestionIgnore {
        /// The dictionary the suggestions were computed for.
        target: Option<crate::vocabulary::DictionaryTarget>,
        /// What the recogniser wrote.
        heard: String,
        /// What the polished text has instead.
        polished: String,
    },
    /// Suggest a pair again (取消忽略).
    SuggestionUnignore {
        /// The dictionary the suggestions were computed for.
        target: Option<crate::vocabulary::DictionaryTarget>,
        /// What the recogniser wrote.
        heard: String,
        /// What the polished text has instead.
        polished: String,
    },
    /// Add several learning suggestions to the dictionary at once (docs/dictation.md §16.10): in
    /// order, with one write and one new list; `reply` gets what became of each pick and what
    /// 撤销 needs.
    SuggestionsAccept {
        /// Explicit destination. Omission keeps the existing active-book behaviour.
        destination: Option<crate::vocabulary::DictionaryTarget>,
        /// The picks, in the order the page lists them.
        picks: Vec<crate::vocabulary::SuggestionPick>,
        /// Where the answer goes.
        reply: crate::vocabulary::Reply<crate::vocabulary::BatchAcceptOutcome>,
    },
    /// Leave several pairs out of the learning suggestions at once (忽略), with one write.
    SuggestionsIgnore {
        /// The dictionary the suggestions were computed for.
        target: Option<crate::vocabulary::DictionaryTarget>,
        /// The pairs.
        pairs: Vec<crate::vocabulary::SuggestionPair>,
        /// Where the answer goes.
        reply: crate::vocabulary::Reply<crate::vocabulary::BatchIgnoreOutcome>,
    },
    /// Take a batch back (撤销): the entries it made or added to, while they are as it left them,
    /// or the pairs it ignored.
    SuggestionsUndo {
        /// The batch (`BatchAcceptOutcome::undo`, `BatchIgnoreOutcome::Ignored::undo`).
        id: Uuid,
        /// Where the answer goes.
        reply: crate::vocabulary::Reply<crate::vocabulary::BatchUndoOutcome>,
    },
    /// Append a replacement rule.
    RuleAdd(RuleDraft),
    /// Replace a rule (id and position stay).
    RuleUpdate {
        /// Which rule.
        id: Uuid,
        /// New content.
        draft: RuleDraft,
    },
    /// Delete a rule.
    RuleRemove(Uuid),
    /// Reorder the rules (a permutation of the current ids; order = execution order).
    RuleReorder(Vec<Uuid>),
    /// Replace or merge the rule list with already parsed TOML rules (docs/dictation.md §16.5).
    RulesImport {
        /// The file's rules, in order.
        rules: Vec<RuleDraft>,
        /// Replace or merge.
        mode: ImportMode,
    },
    /// Restore the chosen parts of a backup the shell read and checked (docs/dictation.md §4.6):
    /// the presets, the scenes, the dictionary, the rules, then the history, each written in one go
    /// and announced by its event; `reply` gets what each part restored. A replacing import first
    /// writes an automatic backup of what is here (§4.6.1) and replaces nothing when it cannot.
    BackupImport {
        /// The backup.
        backup: Arc<crate::backup::Backup>,
        /// Which parts.
        parts: crate::backup::BackupParts,
        /// Merged with what is here, or in its place.
        mode: ImportMode,
        /// Where the report goes.
        reply: crate::backup::ImportReply,
    },
    /// Make the weekly automatic backup or not (docs/dictation.md §4.6.1); persisted.
    SetBackupWeekly(bool),
    /// The folder the automatic backups go to: one the shell's folder dialog returned, or `None`
    /// for `<data dir>/backups`; persisted. The backups already made stay where they are.
    SetBackupFolder(Option<PathBuf>),
    /// Write an automatic backup of `kind` now (the shell, before an update installs); `reply`
    /// gets the file or why there is none. One at a time: it waits for the one being written.
    BackupAuto {
        /// Why it is made.
        kind: crate::backup::auto::AutoKind,
        /// Where the answer goes.
        reply: crate::backup::auto::AutoReply,
    },
    /// Close home's notice that the backup before the update failed.
    BackupNoticeDismiss,
    /// Append a scene (docs/dictation.md §18).
    SceneAdd(SceneDraft),
    /// Replace a scene's name, flag, match and overrides (id and position stay).
    SceneUpdate {
        /// Which scene.
        id: Uuid,
        /// New content.
        draft: SceneDraft,
    },
    /// Delete a scene (a built-in one is refused: it can only be switched off).
    SceneRemove(Uuid),
    /// Reorder the scenes (a permutation of the current ids; order = matching order).
    SceneReorder(Vec<Uuid>),
    /// Put a built-in scene's applications and overrides back to its defaults (§18.10).
    SceneRestore(Uuid),
    /// Append a custom preset (docs/dictation.md §21).
    PresetAdd(PresetDraft),
    /// Replace a custom preset's name and instruction.
    PresetUpdate {
        /// Which preset.
        id: Uuid,
        /// New content.
        draft: PresetDraft,
    },
    /// Delete a custom preset (settings and scenes that name it refine with 校对 from then on).
    PresetRemove(Uuid),
    /// 试运行: run `text` through the current clean-up with a preset, save nothing, answer with
    /// [`CoreEvent::PresetTry`] carrying `id`.
    PresetTry {
        /// The request's id, echoed in the answer.
        id: u64,
        /// What to run.
        trial: PresetTrial,
        /// Sample text.
        text: String,
    },
    /// Which parts of a take's context may go to the LLM (persisted; the next take follows).
    SetContextSharing(ContextSharing),
    /// The scene a take runs with where no foreground probe picks one (persisted; the next take
    /// follows).
    SetPinnedScene(Option<Uuid>),
    /// How the phone's talk button records (persisted; docs/dictation.md §20.11).
    SetPhoneTalk(crate::settings::PhoneTalkMode),
    /// The local speech service's settings (persisted, applied at once: the listener starts,
    /// stops or moves; docs/dictation.md §23.6).
    SetServe(crate::settings::ServeSettings),
    /// Put the service's token on the clipboard (it never reaches the webview).
    ServeCopyToken,
    /// Replace the service's token; clients need the new one from now on.
    ServeRotateToken,
    /// The local MCP service's settings (docs/dictation.md §25): persisted and applied at once (the
    /// listener starts, stops or moves; what may be read or changed applies to the next call).
    SetMcp(crate::mcp::McpSettings),
    /// Put the MCP service's token on the clipboard (it never reaches the webview).
    McpCopyToken,
    /// Replace the MCP service's token; clients need the new one from now on.
    McpRotateToken,
    /// Put the command that connects an AI tool, with the real token, on the clipboard.
    McpCopySetup(crate::mcp::SetupClient),
    /// Undo an AI tool's write noted in the recent activity (by the activity's id).
    McpUndo(Uuid),
    /// The proxy settings (docs/dictation.md §24), persisted and in force from the next request,
    /// and the manual proxy's password: `None` keeps the saved one, an empty one removes it.
    SetProxy {
        /// The whole setting.
        proxy: crate::settings::ProxySettings,
        /// The password for the keychain.
        password: Option<String>,
    },
    /// Read the system's proxy settings again ([`CoreEvent::Network`]): the settings opened, or
    /// the shell handed in the platform network's proxy. When any part of them changed while
    /// following them, the engines' clients are rebuilt and the relay reconnects.
    RefreshNetwork,
    /// Close the built-in clean-up service's notice (docs/dictation.md §3.6); it stays away a day.
    RefineNoticeClose,
    /// Close the notice that the built-in clean-up stopped (docs/dictation.md §3.19) for good
    /// ([`Settings::refine_retired_seen`]).
    RefineRetiredClose,
    /// The user saw, or closed, the reminder that the built-in clean-up closes (docs/dictation.md
    /// §3.19, [`Settings::refine_reminder`]). It only moves forward.
    RefineReminder(crate::settings::RefineReminder),
    /// The setup guide was left (docs/dictation.md §15.1): it does not open by itself again
    /// ([`Settings::setup_guide_pending`]). Left while it was pending, it took the day's automatic
    /// prompt (§40).
    SetupGuideClose,
    /// The interface showed an automatic prompt (docs/dictation.md §40): closed, or on screen for
    /// three seconds. Counted only when it was due.
    PromptShown(crate::prompts::PromptShown),
    /// The browser opened the project's page for a Star (docs/dictation.md §40): no invitation again.
    StarOpened,
    /// The user says they follow the official account (docs/dictation.md §40): no card again.
    WechatFollowed,
    /// Close the notice of the keys an update gave (docs/dictation.md §39.5) for good
    /// ([`Settings::keys_notice`]).
    KeysNoticeDismiss,
    /// Run a command and tell the caller how it ended (docs/dictation.md §3.19), for a form that
    /// has to know what was saved: a refusal goes to `reply` in the words of [`CoreEvent::Error`]
    /// and is not sent as one.
    Answered {
        /// The command; one that already has a reply of its own is not meant here.
        command: Box<CoreCommand>,
        /// `Ok` once the command did its work, its error text otherwise.
        reply: crate::vocabulary::Reply<Result<(), String>>,
    },
    /// Ask the built-in service for this device's day now (docs/dictation.md §27).
    UsageRefresh,
    /// Close a usage notice for the rest of the day (docs/dictation.md §27).
    UsageNoticeDismiss(crate::usage::UsageNotice),
    /// Import audio or video files (docs/dictation.md §31): each joins the queue and is decoded,
    /// recognised and, when asked, polished after the ones before it; its text becomes one history
    /// entry. Refused with the built-in service, with the history off, and where the app imports
    /// nothing.
    ImportAdd(Vec<crate::import::ImportRequest>),
    /// Stop a running or waiting import: nothing goes into the history.
    ImportCancel(Uuid),
    /// Run a failed import again, from its first segment not recognised when it can.
    ImportRetry(Uuid),
    /// Take a finished or failed import off the queue.
    ImportRemove(Uuid),
    /// Stop the core.
    Shutdown,
}

/// 试运行 without an AI service (docs/dictation.md §21).
pub const PRESET_TRY_UNCONFIGURED: &str = concat!("尚未配置 AI 服务，无法试运行预设。请在", crate::engines::models_page!("润色与问答模型"), "添加并设为当前");

/// Everything the actor loop listens to.
struct Inbox {
    cmd_rx: mpsc::Receiver<CoreCommand>,
    link_rx: mpsc::Receiver<(LinkId, LinkEvent)>,
    dict_rx: mpsc::Receiver<Internal>,
    model_rx: mpsc::Receiver<ModelProgress>,
    act_rx: mpsc::Receiver<ActivationTimer>,
    phone_rx: mpsc::Receiver<takes::PhoneEvent>,
    check_rx: mpsc::Receiver<check::Probed>,
    process_rx: mpsc::Receiver<processing::Processed>,
    listed_rx: mpsc::Receiver<listing::Listed>,
    mcp_rx: mpsc::Receiver<crate::mcp::McpInbound>,
    recover_rx: mpsc::Receiver<audio::Recovered>,
    usage_rx: mpsc::Receiver<usage::UsageInbound>,
    import_rx: mpsc::Receiver<import::ImportInbound>,
    auto_rx: mpsc::Receiver<auto_backup::AutoInbound>,
    learn_rx: mpsc::Receiver<learn::LearnInbound>,
    home_rx: mpsc::Receiver<home::NamesSynced>,
}

/// Events to the UI.
#[derive(Debug, Clone)]
pub enum CoreEvent {
    /// Core is up.
    Ready {
        /// This device.
        identity: DeviceIdentityPublic,
        /// Settings.
        settings: Settings,
        /// Secret store backend (`keychain`, `credential-manager`, `memory`, ...).
        secret_backend: &'static str,
        /// The app version (`CoreConfig.app_version`).
        app_version: String,
    },
    /// Identity changed (rename).
    Identity(DeviceIdentityPublic),
    /// Settings changed.
    Settings(Settings),
    /// Phone: its copies of its computers (docs/dictation.md §20.8).
    Mirrors(Vec<crate::sync::MirrorView>),
    /// Phone: its own records too large to upload to a computer.
    PhoneOutbox {
        /// Their ids.
        too_large: Vec<Uuid>,
    },
    /// Relay link status.
    Relay(RelayStatus),
    /// Pairing screen state.
    Pairing(Snapshot),
    /// Device list (full replacement).
    Devices(Vec<DeviceView>),
    /// A pairing completed.
    Trusted(TrustedDevice),
    /// A trusted device forgot this one and said so over the channel: its record is gone here too.
    Unpaired(TrustedDevice),
    /// A trusted device came back with a different key.
    IdentityChanged {
        /// Trusted record.
        previous: TrustedDevice,
        /// Fingerprint of the presented key.
        presented_fingerprint: String,
    },
    /// Text from a trusted device.
    Message {
        /// Sender.
        from: PublicKey,
        /// Body.
        body: String,
    },
    /// Dictation state machine moved.
    Dictation(DictationStatus),
    /// The newest history entries and how many there are; on `Ready` and after every change. The
    /// rest is read through the bridge's queries (docs/dictation.md §4.4).
    History {
        /// The newest [`crate::history::RECENT_ENTRIES`], newest first.
        recent: Vec<HistoryEntry>,
        /// Entries in the history.
        total: u32,
    },
    /// Where a [`CoreCommand::HistoryProcess`] is (docs/dictation.md §22).
    HistoryProcess {
        /// The request's id.
        request_id: u64,
        /// The entry.
        id: Uuid,
        /// Running, done (stored), failed or cancelled.
        state: crate::history::process::ProcessState,
    },
    /// The recordings the audio cache holds (docs/dictation.md §26); on `Ready` and after every
    /// change.
    AudioCache(crate::audio_cache::AudioCacheView),
    /// Where the last 试识别 is (docs/dictation.md §30.5): running, its result, or why it gave none.
    RecognitionTrial(crate::trial::TrialView),
    /// Where the automatic backups go, the newest one and the last failure (docs/dictation.md
    /// §4.6.1); on `Ready` and after every change.
    AutoBackup(crate::backup::auto::AutoBackupView),
    /// Resolved engine configuration (providers, models, user-entered hosts, key presence); on
    /// `Ready` and after changes.
    Engines(EngineStatus),
    /// The answer to one `ProbeProvider`.
    ProviderProbe(ProbeReport),
    /// Local model library (full replacement, download progress folded in); on `Ready` and after
    /// every change.
    Models(Vec<ModelState>),
    /// Where the model library is, a move in progress and how the last one ended
    /// (docs/dictation.md §10.9); on `Ready` and after every change.
    ModelsLocation(crate::models_location::ModelsLocationView),
    /// Personal dictionary (full replacement); on `Ready` and after every change.
    Dictionary(Vec<DictionaryEntry>),
    /// The active entries and their catalogue change together. Other books stay on disk.
    DictionaryProfiled(Vec<DictionaryEntry>, crate::vocabulary::DictionaryCatalog),
    /// Replacement rules in execution order (full replacement); on `Ready` and after every change.
    Rules(Vec<ReplacementRule>),
    /// The pairs the learning suggestions leave out (docs/dictation.md §16.10), oldest first; on
    /// `Ready` and after every change.
    VocabularyIgnored(Vec<crate::vocabulary::IgnoredPair>),
    /// The pill's notice after a 从选中文字学习 changed or went (docs/dictation.md §35).
    LearnNotice(Option<LearnNotice>),
    /// Scenes in matching order (full replacement); on `Ready` and after every change.
    Scenes(Vec<Scene>),
    /// Custom presets, full replacement (docs/dictation.md §21).
    Presets(Vec<CustomPreset>),
    /// The answer to one [`CoreCommand::PresetTry`].
    PresetTry {
        /// The request's id.
        id: u64,
        /// The text, or why there is none.
        outcome: PresetTryOutcome,
    },
    /// The phone's take streamed to a desktop (docs/dictation.md §20); `None` before the first.
    PhoneTake(Option<crate::phone::PhoneTakeView>),
    /// The phone's list of texts sent to a desktop (docs/dictation.md §20.6), newest first; on
    /// `Ready` and after every change.
    SentTexts(Vec<crate::phone::SentText>),
    /// The answer to [`CoreCommand::PasteText`].
    PasteResult {
        /// The command's id.
        request_id: u64,
        /// What became of the text.
        outcome: crate::paste::PasteOutcome,
    },
    /// The connectivity self-check started or finished ([`crate::connectivity`]).
    Connectivity(crate::connectivity::ConnectivityStatus),
    /// The local speech service started, stopped or failed to start (docs/dictation.md §23.6).
    Serve(crate::ui::ServeStatus),
    /// The local MCP service started, stopped or failed to start, a client came, or the activity
    /// changed (docs/dictation.md §25).
    Mcp(crate::mcp::McpStatus),
    /// The proxy's password and the system's proxy (docs/dictation.md §24); on `Ready` and after
    /// every change.
    Network(crate::ui::NetworkStatus),
    /// The Home Assistant token's presence and the name sync (docs/dictation.md §36); on `Ready`
    /// where the shell reaches a Home Assistant, and after every change.
    Home(crate::ui::HomeStatus),
    /// The answer to one [`CoreCommand::HomeProbe`].
    HomeProbe(crate::home::HomeProbeOutcome),
    /// The built-in clean-up service's notice came (`Some`) or went (docs/dictation.md §3.6).
    RefineNotice(Option<crate::ui::RefineNotice>),
    /// The notice that the built-in clean-up stopped came, changed (`Some`) or went
    /// (docs/dictation.md §3.19).
    RefineRetired(Option<crate::ui::RefineRetired>),
    /// What there is to say about the built-in clean-up's closing came, changed (`Some`) or went
    /// (docs/dictation.md §3.19).
    RefineClosing(Option<crate::ui::RefineClosing>),
    /// Which automatic prompt is due, and what 关于与更新 says of them (docs/dictation.md §40); on
    /// `Ready` and after every change.
    Prompts(crate::prompts::PromptsView),
    /// The settings hold the keys recommended for this computer, or no longer do (docs/dictation.md
    /// §39.5).
    RecommendedKeys(bool),
    /// The built-in service's usage and this device's record (docs/dictation.md §27); on `Ready`
    /// and after every change.
    Usage(crate::usage::UsageView),
    /// The import queue (docs/dictation.md §31); on `Ready` and after every change.
    Imports(crate::import::ImportsView),
    /// Non-fatal error for the UI.
    Error(String),
    /// A second key or the switch in the interface asked the recording take for another purpose and
    /// did not get it (docs/dictation.md §39.4); the take goes on as it was. The one event says it to
    /// every window, so nothing says it twice.
    SwitchRefused {
        /// Why, for the interface to say in its language.
        reason: SwitchRefusal,
        /// The same in Chinese, as [`CoreEvent::Error`] would say it.
        message: String,
    },
}

impl CoreEvent {
    /// What the interface is told when a command failed with `error` and nobody waits for the answer.
    fn refused(error: &CoreError) -> Self {
        let message = error.to_string();
        let reason = if let CoreError::Dictation(e) = error { SwitchRefusal::of(e) } else { None };
        match reason {
            Some(reason) => Self::SwitchRefused { reason, message },
            None => Self::Error(message),
        }
    }
}

/// Handle to submit commands.
#[derive(Clone, Debug)]
pub struct CoreHandle {
    cmd: mpsc::Sender<CoreCommand>,
    levels: broadcast::Sender<LevelFrame>,
}

/// Level frames buffered for a slow subscriber before it starts lagging (≈ 1 s at 30 Hz).
const LEVELS_QUEUE: usize = 32;

impl CoreHandle {
    /// Submit a command.
    pub async fn send(&self, cmd: CoreCommand) -> Result<(), CoreError> {
        self.cmd.send(cmd).await.map_err(|_| CoreError::NotRunning)
    }

    /// Submit without awaiting (from sync Tauri commands).
    pub fn try_send(&self, cmd: CoreCommand) -> Result<(), CoreError> {
        self.cmd.try_send(cmd).map_err(|_| CoreError::NotRunning)
    }

    /// Submit from a blocking thread, waiting for room in the queue. Never from async code: it
    /// would hold up the executor's thread.
    pub fn blocking_send(&self, cmd: CoreCommand) -> Result<(), CoreError> {
        self.cmd.blocking_send(cmd).map_err(|_| CoreError::NotRunning)
    }

    /// Input levels while a dictation capture runs (nothing arrives otherwise). The shell feeds
    /// the webview's meter from this instead of opening the device a second time.
    pub fn levels(&self) -> broadcast::Receiver<LevelFrame> {
        self.levels.subscribe()
    }
}

/// The core.
pub struct AppCore;

impl AppCore {
    /// [`AppCore::start_with`] using the in-memory dictation fakes: for tests and shells without a
    /// native pipeline (the phone), never for the desktop.
    pub fn start(config: CoreConfig, secret_store: Arc<dyn SecretStore>) -> Result<(CoreHandle, mpsc::Receiver<CoreEvent>), CoreError> {
        Self::start_with(config, secret_store, crate::dictation::fakes::ports())
    }

    /// Load identity + trust + settings + history, resolve the engines, connect the relay (if any)
    /// and start the task.
    pub fn start_with(
        config: CoreConfig,
        secret_store: Arc<dyn SecretStore>,
        ports: DictationPorts,
    ) -> Result<(CoreHandle, mpsc::Receiver<CoreEvent>), CoreError> {
        // The device's tickets renew on this runtime from now on (docs/pairing.md 「设备票据」).
        if let Some(tickets) = &config.tickets {
            tickets.start();
        }
        let (rt, inbox, handle, events) = Self::build(config, secret_store, ports)?;
        tokio::spawn(async move { rt.run(inbox).await });
        Ok((handle, events))
    }

    /// The runtime and its inbox, not running yet: [`AppCore::start_with`] spawns its loop, and
    /// tests drive it a step at a time.
    fn build(
        config: CoreConfig,
        secret_store: Arc<dyn SecretStore>,
        ports: DictationPorts,
    ) -> Result<(Runtime, Inbox, CoreHandle, mpsc::Receiver<CoreEvent>), CoreError> {
        let secrets = secret_store.clone();
        let manager = IdentityManager::new(secret_store);
        let identity = manager.load_or_create(&config.default_device_name)?;
        let trusted = TrustedDeviceStore::open(&config.data_dir)?;
        let settings_store = SettingsStore::new(&config.data_dir);
        let never_saved = settings_store.never_saved();
        let (mut settings, _) = settings_store.load_or_quarantine()?;
        let history = HistoryStore::open(&config.data_dir);
        let sent_texts = crate::phone::SentTexts::open(&config.data_dir);
        let (dictionary, dictionary_notice) = DictionaryStore::open(&config.data_dir);
        let (rules, rules_notice) = RuleStore::open(&config.data_dir);
        let (ignored, ignored_notice) = crate::vocabulary::IgnoreStore::open(&dictionary.learning_dir(&config.data_dir));
        let scene_host = if config.manual_scenes {
            voltip_protocol::Platform::Android
        } else if config.builtin_scenes {
            voltip_protocol::Platform::current()
        } else {
            voltip_protocol::Platform::Other
        };
        let (scenes, scenes_notice) = SceneStore::open_on(&config.data_dir, scene_host, now_ms());
        let (presets, presets_notice) = PresetStore::open(&config.data_dir);
        let mut carried = config.test_hooks.built_in.unwrap_or_else(BuiltIn::from_build);
        carried.asr_live_preview &= config.shows_live_preview;
        // docs/dictation.md §3.19: what the first engines run with follows what is known already.
        let closing = closing::ClosingRuntime::new(carried, &config.data_dir, config.test_hooks.clock.clone());
        let built_in = closing.built_in();
        // Asked before `UsageRuntime` below, which may set an unreadable record aside.
        let never_used = never_saved && !crate::usage::has_record(&config.data_dir) && history.is_open() && history.total() == 0;
        // docs/dictation.md §40: a new install has seen its own version; anything else that finds
        // no record came from a version before them.
        let prompts = prompts::PromptsRuntime::new(&config.data_dir, never_used, &config.app_version, &config.test_hooks);
        // Somebody who filled the lists or paired a phone knows the app, even without a take or a
        // changed setting. The built-in scenes are there from the first start.
        let nothing_added = dictionary.entries().is_empty()
            && rules.rules().is_empty()
            && presets.presets().is_empty()
            && scenes.scenes().iter().all(|scene| scene.builtin.is_some())
            && trusted.list().is_empty();
        if never_saved && !(never_used && nothing_added) {
            // Every new install saves its settings, so this one is from before 明亮 was the theme of
            // one: it keeps the look it has had (docs/frontend.md §1).
            settings.theme = ThemeId::Glass;
            settings.system_theme_pair = SystemThemePair::unnamed();
        }
        if never_used {
            start_new_install(&mut settings, &settings_store, &config, &closing.for_new_install(), config.opens_setup_guide && nothing_added);
        } else if let Some(with_keys) = config.host_keys.and_then(|host| keys_for_existing(&settings, host)) {
            settings = with_keys;
            tracing::info!(solo_key = ?settings.solo_key, keys = ?ModeKeys::of(&settings), "the translation and the assistant had no key; given these");
            // The keys work in this run either way, and a start that finds none saved gives them again.
            if let Err(e) = settings_store.save(&settings) {
                tracing::warn!(error = %e, "the keys of the translation and the assistant could not be saved");
            }
        }
        let user_secrets = load_user_secrets(secrets.as_ref());
        // docs/dictation.md §24: in force before the relay connects and the first client runs.
        let proxy_password = crate::settings::load_proxy_password(secrets.as_ref());
        // docs/dictation.md §36: read at every start, set up or not, so an update hands it on.
        let home_token = crate::settings::load_home_token(secrets.as_ref());
        let (plan, proxy_notice) = settings.proxy.plan_or_system(proxy_password.as_deref());
        config.network.set(plan);
        let models = ports.models.clone();
        let service_probe = ports.service_probe.clone();
        // docs/dictation.md §10.9: the old copies a move could not delete go before anything loads.
        crate::models_location::remove_leftovers(&config.data_dir);
        let mut library = models.as_ref().map(|m| m.scan()).unwrap_or_default();
        // docs/dictation.md §10.10: the first engines and the first library know what was agreed to.
        crate::model_terms::fill(&mut library, &config.data_dir);
        let resolved = ResolvedEngines::resolve_with_models(&settings.engines, &user_secrets, &built_in, &library);
        let (levels_tx, _) = broadcast::channel(LEVELS_QUEUE);
        // docs/dictation.md §27: every client is metered from the first take on.
        let (usage, usage_rx) = usage::UsageRuntime::new(
            &config.data_dir,
            format!("{} ({})", config.client_version, std::env::consts::OS),
            config.tickets.clone(),
            closing.clock.clone(),
        );
        let (mut dictation, dict_rx) = DictationEngine::metered(ports, &resolved, levels_tx.clone(), Some(usage.metering.clone()));
        dictation.set_vocabulary(Arc::new(dictionary.compile(rules.rules())));
        dictation.set_scenes(Arc::new(scenes.scenes().to_vec()));
        dictation.set_presets(Arc::new(presets.presets().to_vec()));
        dictation.set_context_sharing(settings.context_sharing);
        dictation.set_pinned_scene(settings.pinned_scene);
        dictation.set_translate_target(settings.translate_target.clone());
        dictation.set_translate_other(crate::translation::other_target(&settings));
        dictation.set_microphone(settings.microphone.clone());
        dictation.set_recording(settings.recording.clone());
        // docs/dictation.md §22, §26.3: a recording file left behind means the last run ended
        // mid-take; with the audio cache on its copy is put together once the core runs, without
        // it the files go before the first take.
        let leftovers = leftovers_at_start(&config, &settings);
        dictation.set_recordings_dir(crate::dictation::long::recordings_dir(&config.data_dir));
        // docs/dictation.md §26: the kept recordings, reconciled with their files, then held to
        // the settings and the history as they are now.
        let mut audio = if config.keeps_audio { crate::audio_cache::AudioCache::open(&config.data_dir) } else { crate::audio_cache::AudioCache::unavailable() };
        if let Err(e) = audio_at_start(&mut audio, &settings.audio_cache, &history) {
            tracing::warn!(error = %e, "the audio cache could not be brought in line with the settings");
        }
        dictation.set_keep_audio(keeps_audio(&config, &settings));
        dictation.set_result_cards(config.result_cards);
        if let Some(icons) = &config.app_icons {
            icons.set_keeping(settings.history.enabled);
            icons.sweep();
        }
        let (home, home_rx) = home::HomeRuntime::new(config.home.clone(), home_token);
        dictation.set_home(home.link(&settings.home));
        let (cmd_tx, cmd_rx) = mpsc::channel(64);
        let (evt_tx, evt_rx) = mpsc::unbounded_channel();
        let evt_rx = forward_events(evt_rx);
        let (link_tx, link_rx) = mpsc::channel(1024);
        let (model_tx, model_rx) = mpsc::channel(64);
        let (act_tx, act_rx) = mpsc::channel(16);
        let (phone_tx, phone_rx) = mpsc::channel(64);
        let (check_tx, check_rx) = mpsc::channel(4);
        let (process_tx, process_rx) = mpsc::channel(8);
        let (listed_tx, listed_rx) = mpsc::channel(16);
        let (mcp_tx, mcp_rx) = mpsc::channel(64);
        let (recover_tx, recover_rx) = mpsc::channel(4);
        let activation = ActivationState::new(ActivationConfig::from(&settings));
        let serve_host = config.serve_host.clone();
        let (mcp, mcp_notice) = mcp::McpRuntime::new(config.mcp_host.clone(), &config.data_dir, mcp_tx);
        let (imports, import_rx) = import::ImportRuntime::new(config.media_decoder.clone(), &config.data_dir);
        let (auto, auto_rx) = auto_backup::AutoBackups::new(&config.data_dir, now_ms());
        let (learn, learn_rx) = learn::LearnRuntime::new(&config.data_dir);
        let mut rt = Runtime {
            recommended_keys: true,
            config,
            manager,
            identity,
            trusted,
            settings_store,
            settings,
            secrets,
            user_secrets,
            built_in,
            service_probe,
            dictation,
            history,
            audio,
            recovery: Recovery { leftovers, stop: Arc::new(std::sync::atomic::AtomicBool::new(false)), tx: recover_tx },
            glossary_empty: no_glossary(&dictionary, scenes.scenes()),
            announced_books: None,
            trial_busy: Arc::default(),
            dictionary,
            rules,
            ignored,
            suggestion_undos: crate::vocabulary::UndoLog::default(),
            suggestion_batches: crate::vocabulary::BatchLog::default(),
            scenes,
            presets,
            startup_notices: [dictionary_notice, rules_notice, ignored_notice, scenes_notice, presets_notice, proxy_notice, mcp_notice]
                .into_iter()
                .flatten()
                .collect(),
            models,
            library,
            downloads: HashMap::new(),
            moves: models_move::Moves::default(),
            model_tx,
            activation,
            act_tx,
            evt: evt_tx,
            link_tx,
            relay: None,
            relay_status: RelayStatus { endpoint: None, source: RelaySource::None, state: ConnectionState::Disconnected, attempts: 0, last_failure: None },
            pairing: Pairing::None,
            pairing_link: None,
            pairing_session: None,
            ledger: NonceLedger::default(),
            peers: HashMap::new(),
            session_to_peer: HashMap::new(),
            pending_attach: HashMap::new(),
            attach_retry: HashMap::new(),
            parked: HashMap::new(),
            remote_take: None,
            phone_take: None,
            next_phone_take: 0,
            phone_tx,
            take_outbox: Vec::new(),
            texts: texts::TextInbox::default(),
            sent_texts,
            check: None,
            next_check: 0,
            last_check: None,
            check_tx,
            last_tick_wall: SystemTime::now(),
            always_on_at: None,
            processing: HashMap::new(),
            process_tx,
            model_lists: listing::ModelLists::default(),
            listed_tx,
            sync: sync::SyncState::default(),
            history_dirty: std::sync::atomic::AtomicBool::new(true),
            in_force_due: std::sync::atomic::AtomicBool::new(true),
            last_in_force: None,
            profile_dirty: std::sync::atomic::AtomicBool::new(true),
            serve: serve::ServeRuntime::new(serve_host),
            mcp,
            notice: notice::NoticeRuntime::default(),
            closing,
            prompts,
            proxy_password,
            network_status: crate::ui::NetworkStatus::default(),
            system_fingerprint: 0,
            usage,
            last_result: None,
            imports,
            auto,
            learn,
            follows: edit_follow::EditFollows::default(),
            home,
        };
        rt.system_fingerprint = rt.config.network.system_fingerprint();
        rt.connect_relay()?;
        let inbox = Inbox {
            cmd_rx,
            link_rx,
            dict_rx,
            model_rx,
            act_rx,
            phone_rx,
            check_rx,
            process_rx,
            listed_rx,
            mcp_rx,
            recover_rx,
            usage_rx,
            import_rx,
            auto_rx,
            learn_rx,
            home_rx,
        };
        Ok((rt, inbox, CoreHandle { cmd: cmd_tx, levels: levels_tx }, evt_rx))
    }
}

/// Events waiting in the receiver [`AppCore::start_with`] returns before the forwarding task waits.
const EVENT_QUEUE: usize = 512;

/// The core's events to the shell in the order they were sent, none dropped (docs/dictation.md
/// §33.2): the runtime and its tasks send without waiting and the shell may read late. Until
/// 2026-11-02 they went into a queue of 512 that dropped what did not fit, and the shell's state,
/// with every window's, kept what the lost events would have changed (the relay at 认证中 while it
/// was connected, user report 2026-11-02). The shell still reads a bounded channel.
fn forward_events(mut from: mpsc::UnboundedReceiver<CoreEvent>) -> mpsc::Receiver<CoreEvent> {
    let (to, events) = mpsc::channel(EVENT_QUEUE);
    tokio::spawn(async move {
        while let Some(event) = from.recv().await {
            if to.send(event).await.is_err() {
                break;
            }
        }
    });
    events
}

/// What a new install (no settings, no history and no usage record) starts with where it differs
/// from [`Settings::default`], which keeps meaning what a settings file without the field was
/// written with:
///
/// - the clean-up off in a build without the built-in one, and from the day it closes on
///   (docs/dictation.md §3.19): there is nothing to run it, or not for long, and the user who sets a
///   provider up switches it on;
/// - the keys recommended for this computer (§39.5), and none for the voice edit: the assistant
///   changes a selection as well (§39.3);
/// - Chinese as the first language to translate into when the interface is in English (§39.2);
/// - with `guide`, the setup guide, which opens by itself (§15.1).
///
/// Saved at once, so that the next start does not read as an existing user's: a start that ends
/// before the guide was left opens it again.
fn start_new_install(settings: &mut Settings, store: &SettingsStore, config: &CoreConfig, built_in: &BuiltIn, guide: bool) {
    if !built_in.offers(ServiceKind::Llm) {
        settings.engines.refine_enabled = false;
    }
    if let Some(host) = config.host_keys {
        settings.edit_hotkey = None;
        match crate::mode_keys::RecommendedKeys::for_host(host).put_into(settings) {
            Ok(with_keys) => *settings = with_keys,
            Err(e) => tracing::warn!(error = %e, "the recommended keys do not fit the defaults"),
        }
    }
    if config.system_language == Some(crate::Language::En) {
        settings.translate_targets = crate::translation::default_translate_targets_english();
        settings.translate_target = settings.translate_targets[0].clone();
    }
    settings.setup_guide_pending = guide;
    // Saved even where they are the defaults: a file says that this install started with them.
    if let Err(e) = store.save(settings) {
        tracing::warn!(error = %e, "the new install's settings could not be saved");
    }
}

/// An endpoint the user entered must be an http(s) URL with a host.
fn check_http_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("must be http(s)".into());
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("missing host".into());
    }
    Ok(())
}

/// `EngineSettings.*_fallback` (docs/dictation.md §3.5): at most [`MAX_FALLBACK_MODELS`] models,
/// each of a provider that offers the service remotely, with a model named (for the built-in
/// service an empty one is the model its card uses), none listed twice; for recognition also a
/// whole-take model of this device's `library` (§3.14), downloaded or not. The selected model may be
/// listed: it is skipped.
fn check_fallback_models(kind: ServiceKind, fallback: &FallbackSettings, library: Option<&[crate::models::ModelState]>) -> Result<(), CoreError> {
    let field = |i: usize| format!("{}_fallback.models[{i}]", kind_name(kind));
    if fallback.models.len() > MAX_FALLBACK_MODELS {
        return Err(CoreError::Invalid(format!("{}_fallback: 最多 {MAX_FALLBACK_MODELS} 个备用模型", kind_name(kind))));
    }
    for (i, entry) in fallback.models.iter().enumerate() {
        let refused = || CoreError::Invalid(format!("{}: {} 不能作为备用模型", field(i), entry.provider.as_str()));
        if !entry.provider.spec().offers(kind) || (entry.provider == ProviderId::Local && (kind != ServiceKind::Asr || library.is_none())) {
            return Err(refused());
        }
        let model = entry.model.trim();
        if model.is_empty() && entry.provider != ProviderId::Builtin {
            return Err(CoreError::Invalid(format!("{}: 未填写模型", field(i))));
        }
        let whole_take = |m: &&crate::models::ModelState| m.id == model && m.capabilities.iter().any(|c| c == crate::models::CAPABILITY_OFFLINE);
        if entry.provider == ProviderId::Local && !library.unwrap_or_default().iter().any(|m| whole_take(&m)) {
            return Err(refused());
        }
        let repeated = fallback.models[..i].iter().any(|e| e.provider == entry.provider && e.model.trim() == model);
        if repeated {
            return Err(CoreError::Invalid(format!("{}: {} 已在列表中", field(i), if model.is_empty() { entry.provider.as_str() } else { model })));
        }
    }
    Ok(())
}

/// Nothing can go out as the glossary (docs/dictation.md §30.6): no enabled dictionary entry, and
/// no enabled built-in scene whose term pack joins a take's glossary when it matches (§18.10).
fn no_glossary(dictionary: &crate::vocabulary::DictionaryStore, scenes: &[crate::scenes::Scene]) -> bool {
    let library = dictionary.snapshot();
    let enabled = |id: &Uuid| library.profiles.iter().any(|p| p.id == *id && p.entries.iter().any(|e| e.enabled));
    !enabled(&library.active_id)
        && !library.additional_ids.iter().any(enabled)
        && !scenes.iter().any(|scene| {
            scene.enabled
                && (scene.overrides.dictionary_ids.iter().any(enabled)
                    || scene.builtin.is_some_and(|category| !crate::vocabulary::packs::terms(category).is_empty()))
        })
}

/// How a connection test ended. What the service said about it stays with the interface.
fn log_probe(report: &ProbeReport) {
    let (provider, service) = (report.provider.as_str(), kind_name(report.kind));
    match &report.outcome {
        ProbeOutcome::Ok { models, latency_ms } => tracing::info!(provider, service, models = models.len(), latency_ms, "connection test answered"),
        ProbeOutcome::Failed { reason, status, .. } => {
            tracing::warn!(provider, service, reason = %logged::kind(reason), status, "connection test failed");
        }
    }
}

/// How a pairing ended without a trusted device (that has its own line): `expired`, `rejected`, or
/// the failure's reason. `None` while it goes on.
fn pairing_end(state: PairingState) -> Option<String> {
    match state {
        PairingState::Expired | PairingState::Rejected => Some(logged::kind(&state)),
        PairingState::Failed { reason: voltip_pairing::FailureReason::Relay { code } } => Some(format!("relay/{}", logged::kind(&code))),
        PairingState::Failed { reason } => Some(logged::kind(&reason)),
        PairingState::Idle
        | PairingState::CreatingSession
        | PairingState::WaitingForPeer
        | PairingState::KeyExchange
        | PairingState::AwaitingVerification
        | PairingState::Trusted => None,
    }
}

fn log_pairing_end(state: PairingState) {
    if let Some(outcome) = pairing_end(state) {
        tracing::info!(outcome, "pairing ended");
    }
}

fn kind_name(kind: ServiceKind) -> &'static str {
    match kind {
        ServiceKind::Asr => "asr",
        ServiceKind::Llm => "llm",
    }
}

enum Pairing {
    None,
    Initiator(Box<Initiator>),
    Responder(Box<Responder>),
}

/// A running model download.
struct Download {
    cancel: CancelToken,
    task: tokio::task::JoinHandle<()>,
}

/// What a download task reports back to the core task.
enum ModelProgress {
    /// An intermediate state (`Downloading` / `Verifying`), already throttled.
    State { id: String, state: ModelInstallState },
    /// The task is over: installed, failed or cancelled.
    Finished { id: String, result: Result<ModelInstallState, crate::models::ModelDownloadError>, cancelled: bool },
    /// A manual import is over.
    Imported { id: String, result: Result<ModelInstallState, crate::models::ModelImportError> },
    /// A move of the library copied this much (docs/dictation.md §10.9), already throttled.
    Moving { moved: u64, total: u64 },
    /// A move of the library is over.
    Moved { result: Result<crate::models::Relocated, String>, cancelled: bool },
}

impl From<&Settings> for ActivationConfig {
    fn from(settings: &Settings) -> Self {
        Self { mode: settings.activation, hold_threshold_ms: settings.hold_threshold_ms, ..Self::default() }
    }
}

/// What the activation timers report back to the core task.
enum ActivationTimer {
    /// The release grace window a machine asked for has passed: poll them.
    Grace,
    /// The extra-recording window after a stop is over: close the microphone now.
    ExtraOver { session: u64 },
    /// The edit key has been up for the release grace (docs/dictation.md §19 `AfterKeyUp`): the
    /// X11 grab is over, the copy chord can reach the application.
    CaptureKeyUp { session: u64 },
    /// The lone key of the take that is undecided `since` then was held for
    /// [`LoneKeyTimes::decides_after`] and nothing joined it: the take is a dictation.
    Decided { since: u64 },
}

/// How long a held lone key leaves open what its press is for (docs/dictation.md §13.1).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct LoneKeyTimes {
    /// The pill waits this long for a second key in `Toggle`, where a press is let go of at once and
    /// one that is held most likely waits for that key.
    pub toggle: Duration,
    /// The same elsewhere: holding the key is how one speaks there, and the pill is missed sooner.
    pub hold: Duration,
    /// A shortcut that takes the key of a recording younger than this was a shortcut from the start:
    /// the take goes without a word. After it, something was said.
    pub shortcut: Duration,
}

impl Default for LoneKeyTimes {
    fn default() -> Self {
        Self { toggle: Duration::from_millis(500), hold: Duration::from_millis(300), shortcut: Duration::from_millis(1_500) }
    }
}

impl LoneKeyTimes {
    const fn decides_after(&self, activation: Activation) -> Duration {
        match activation {
            Activation::Toggle => self.toggle,
            Activation::Hold | Activation::HoldOrToggle => self.hold,
        }
    }
}

/// A take whose lone key is down and has said nothing more ([`crate::dictation::DictationStatus::undecided`]).
struct Undecided {
    /// When the take started.
    since: u64,
    /// Ends the wait after [`LoneKeyTimes::decides_after`].
    timer: tokio::task::JoinHandle<()>,
}

/// A stop waiting out `Settings.extra_recording_ms` (docs/dictation.md §13).
struct DeferredStop {
    session: u64,
    /// Who asked for the stop ([`Runtime::log_take`]).
    by: &'static str,
    cancel: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

/// The physical key holding a paste back (§14.3). The lone key and the registered dictation
/// chord drive the same machine, but losing the hook only releases the former.
struct EndKey {
    purpose: TakeKind,
    solo: bool,
}

/// The activation machines — one per hotkey: the dictation key, the voice-edit key (docs/
/// dictation.md §19), the home key (§36), the translation's and the question's (§39.4) — sharing
/// one configuration, and the timers they need, owned by the runtime.
/// The engine knows nothing about activation: intents map onto its start / stop / cancel, and
/// `Listening.locked` is stamped onto the statuses on their way out.
struct ActivationState {
    /// The dictation hotkey's machine.
    dictate: ActivationMachine,
    /// The voice-edit hotkey's machine.
    edit: ActivationMachine,
    /// The home hotkey's machine (docs/dictation.md §36).
    home: ActivationMachine,
    /// The translation hotkey's machine (docs/dictation.md §39.4).
    translate: ActivationMachine,
    /// The question hotkey's machine.
    ask: ActivationMachine,
    /// The machine of the hotkey that translates the selected text (docs/dictation.md §39.11).
    translate_selection: ActivationMachine,
    /// The key whose machine drives the take that runs: the one that started it, which stays the
    /// driver when the take turns into another kind (docs/dictation.md §39.4). `None` for a take no
    /// key started (the interface, a phone, a recognition again): the key of its kind drives it.
    driver: Option<TakeKind>,
    /// `Listening.locked` as the UI sees it (`Intent::Lock`); cleared when the phase leaves `Listening`.
    locked: bool,
    /// The one grace timer (the earliest `ActivationMachine::deadline_ms` of the machines).
    grace: Option<tokio::task::JoinHandle<()>>,
    deferred_stop: Option<DeferredStop>,
    /// `AfterKeyUp` (§19): the copy of an edit take waits out the release grace after the key-up.
    capture: Option<tokio::task::JoinHandle<()>>,
    /// The key whose press ended the take and is still down (docs/dictation.md §14.3).
    end_key: Option<EndKey>,
    /// What the take is for is not known yet; stamped onto the statuses like `locked`.
    undecided: Option<Undecided>,
    /// The last take that went as another application's shortcut ([`Runtime::drop_shortcut`]).
    dropped: Option<u64>,
}

impl ActivationState {
    fn new(config: ActivationConfig) -> Self {
        Self {
            dictate: ActivationMachine::new(config),
            edit: ActivationMachine::new(config),
            home: ActivationMachine::new(config),
            translate: ActivationMachine::new(config),
            ask: ActivationMachine::new(config),
            translate_selection: ActivationMachine::new(config),
            driver: None,
            locked: false,
            grace: None,
            deferred_stop: None,
            capture: None,
            end_key: None,
            undecided: None,
            dropped: None,
        }
    }

    fn machine(&mut self, purpose: TakeKind) -> &mut ActivationMachine {
        match purpose {
            TakeKind::Dictation => &mut self.dictate,
            TakeKind::Edit => &mut self.edit,
            TakeKind::Home => &mut self.home,
            TakeKind::Translate => &mut self.translate,
            TakeKind::Ask => &mut self.ask,
            TakeKind::TranslateSelection => &mut self.translate_selection,
        }
    }

    /// [`ActivationState::machine`], to read.
    fn machine_ref(&self, purpose: TakeKind) -> &ActivationMachine {
        match purpose {
            TakeKind::Dictation => &self.dictate,
            TakeKind::Edit => &self.edit,
            TakeKind::Home => &self.home,
            TakeKind::Translate => &self.translate,
            TakeKind::Ask => &self.ask,
            TakeKind::TranslateSelection => &self.translate_selection,
        }
    }

    fn disarm_capture(&mut self) {
        if let Some(t) = self.capture.take() {
            t.abort();
        }
    }

    /// What the take is for is known; `true` when it was not until now.
    fn decide(&mut self) -> bool {
        self.undecided.take().map(|undecided| undecided.timer.abort()).is_some()
    }

    /// Drop a deferred stop (cancelled, superseded or fired); `true` when there was one.
    fn take_deferred(&mut self) -> bool {
        match self.deferred_stop.take() {
            Some(d) => {
                d.cancel.store(true, Ordering::SeqCst);
                d.task.abort();
                true
            }
            None => false,
        }
    }
}

struct Runtime {
    config: CoreConfig,
    manager: IdentityManager,
    identity: DeviceIdentity,
    trusted: TrustedDeviceStore,
    settings_store: SettingsStore,
    settings: Settings,
    /// The same store the identity lives in; also holds the user's engine secrets.
    secrets: Arc<dyn SecretStore>,
    user_secrets: UserSecrets,
    built_in: BuiltIn,
    /// Lists a provider's models (`ProbeProvider`); `None` on shells without HTTP.
    service_probe: Option<Arc<dyn crate::dictation::ServiceProbe>>,
    dictation: DictationEngine,
    history: HistoryStore,
    /// The kept recordings (docs/dictation.md §26); keeps nothing where `config.keeps_audio` is off.
    audio: crate::audio_cache::AudioCache,
    /// The long takes an earlier run left behind, being put together (§26.3).
    recovery: Recovery,
    /// `dictionary.json` (docs/dictation.md §16).
    dictionary: DictionaryStore,
    /// Last scene selection announced for this take. Live level/status updates must not
    /// rebroadcast the complete word list.
    announced_books: Option<crate::vocabulary::RecordingProfile>,
    /// Nothing can go out as the glossary: the dictionary has no enabled entry and no enabled
    /// built-in scene adds a term pack (docs/dictation.md §30.6), as `UiState.engines` last said.
    glossary_empty: bool,
    /// A 试识别 runs (docs/dictation.md §30.5): set by its command, cleared by its task.
    trial_busy: Arc<std::sync::atomic::AtomicBool>,
    /// `rules.json` (docs/dictation.md §16).
    rules: RuleStore,
    /// The pairs the learning suggestions leave out (docs/dictation.md §16.10).
    ignored: crate::vocabulary::IgnoreStore,
    /// The accepted suggestions 撤销 can still take back, in memory only.
    suggestion_undos: crate::vocabulary::UndoLog,
    /// The batches of suggestions 撤销 can still take back, in memory only.
    suggestion_batches: crate::vocabulary::BatchLog,
    /// `scenes.json` (docs/dictation.md §18).
    scenes: SceneStore,
    presets: PresetStore,
    /// Why a vocabulary or scene file could not be used at startup; told to the UI after `Ready`.
    startup_notices: Vec<String>,
    /// The model library port (`None`: no local models on this shell).
    models: Option<Arc<dyn ModelManager>>,
    /// Last scan of the library, with in-flight download states patched in.
    library: Vec<ModelState>,
    /// Running downloads by catalogue id.
    downloads: HashMap<String, Download>,
    /// A move of the library and how the last one ended (docs/dictation.md §10.9).
    moves: models_move::Moves,
    /// Download tasks report here.
    model_tx: mpsc::Sender<ModelProgress>,
    /// What the interface was last told about the recommended keys (`UiState.recommended_keys`).
    recommended_keys: bool,
    /// Hotkey activation (docs/dictation.md §13).
    activation: ActivationState,
    /// Activation timers report here.
    act_tx: mpsc::Sender<ActivationTimer>,
    /// The interface's events: never full, so none is dropped ([`forward_events`]).
    evt: mpsc::UnboundedSender<CoreEvent>,
    /// Every link forwards its events here, tagged with its id.
    link_tx: mpsc::Sender<(LinkId, LinkEvent)>,
    relay: Option<(RelayLink, RelayEndpoint)>,
    relay_status: RelayStatus,
    pairing: Pairing,
    /// Link the current pairing runs on.
    pairing_link: Option<LinkId>,
    /// Last relay session id seen for the current pairing (survives terminal states).
    pairing_session: Option<SessionId>,
    ledger: NonceLedger,
    peers: HashMap<PublicKey, PeerState>,
    session_to_peer: HashMap<(LinkId, SessionId), PublicKey>,
    pending_attach: HashMap<LinkId, VecDeque<PublicKey>>,
    /// Peers whose `attach` the relay refused, and when to ask again ([`CoreConfig::attach_retry`]).
    attach_retry: HashMap<PublicKey, Instant>,
    /// Channels still held on a link for devices this one forgot ([`ParkedChannel`]).
    parked: HashMap<(LinkId, PublicKey), ParkedChannel>,
    /// Desktop: the take a paired phone streams (docs/dictation.md §20).
    remote_take: Option<takes::RemoteTake>,
    /// Phone: the take this phone streams to a desktop.
    phone_take: Option<takes::PhoneTake>,
    /// Phone: the take id of the last `PhoneTakeStart`.
    next_phone_take: u32,
    /// Phone: the microphone open and the pump report here.
    phone_tx: mpsc::Sender<takes::PhoneEvent>,
    /// Take and text messages to seal and send once the current event is handled.
    take_outbox: Vec<(PublicKey, AppMessage)>,
    /// Desktop: phones' texts waiting for the injector (docs/dictation.md §20.6).
    texts: texts::TextInbox,
    /// Phone: the texts it sent, newest first.
    sent_texts: crate::phone::SentTexts,
    /// The connectivity self-check in flight.
    check: Option<check::Pending>,
    /// The id of the last check started.
    next_check: u64,
    /// The last finished check (sent again with the next start).
    last_check: Option<crate::connectivity::ConnectivityReport>,
    /// The probe task reports here.
    check_tx: mpsc::Sender<check::Probed>,
    /// The wall clock at the last tick: a jump means the machine slept ([`woke_up`]).
    last_tick_wall: SystemTime,
    /// Always-on pairing (docs/pairing.md 「常开配对」): when the next session opens.
    always_on_at: Option<Instant>,
    /// 用 AI 预设处理 requests running, by request id (docs/dictation.md §22).
    processing: HashMap<u64, (Uuid, tokio::task::JoinHandle<()>)>,
    /// Their tasks report here.
    process_tx: mpsc::Sender<processing::Processed>,
    /// The models each provider lists (docs/dictation.md §3.3).
    model_lists: listing::ModelLists,
    /// Their requests report here.
    listed_tx: mpsc::Sender<listing::Listed>,
    /// Sync with the computer or the phones (docs/dictation.md §20.8).
    sync: sync::SyncState,
    /// The history changed since the sync last looked.
    history_dirty: std::sync::atomic::AtomicBool,
    /// Something the log's line of the settings in force says may have changed since that line.
    in_force_due: std::sync::atomic::AtomicBool,
    /// What that line said last.
    last_in_force: Option<in_force::InForce>,
    /// The settings a phone shows changed since the sync last looked.
    profile_dirty: std::sync::atomic::AtomicBool,
    /// The local speech service the app hosts (docs/dictation.md §23.6).
    serve: serve::ServeRuntime,
    /// The local MCP service the app hosts (docs/dictation.md §25).
    mcp: mcp::McpRuntime,
    /// The built-in clean-up service's notice (docs/dictation.md §3.6).
    notice: notice::NoticeRuntime,
    /// The built-in clean-up's closing (docs/dictation.md §3.19); `built_in` follows it.
    closing: closing::ClosingRuntime,
    /// The automatic prompts (docs/dictation.md §40).
    prompts: prompts::PromptsRuntime,
    /// The manual proxy's password as the keychain holds it (docs/dictation.md §24).
    proxy_password: Option<String>,
    /// `UiState.network` as last told.
    network_status: crate::ui::NetworkStatus,
    /// What following the system meant when the routes were last decided
    /// (`voltip_net::Network::system_fingerprint`).
    system_fingerprint: u64,
    /// The built-in service's usage (docs/dictation.md §27).
    usage: usage::UsageRuntime,
    /// The newest result's text for 复制上一条结果 (docs/dictation.md §28): in memory only.
    last_result: Option<String>,
    /// The import queue (docs/dictation.md §31).
    imports: import::ImportRuntime,
    /// 自动跟踪输入框里的修改 (docs/dictation.md §35.10): the follow under way.
    follows: edit_follow::EditFollows,
    /// 从选中文字学习 and its notice (docs/dictation.md §35).
    learn: learn::LearnRuntime,
    /// The automatic backups (docs/dictation.md §4.6.1).
    auto: auto_backup::AutoBackups,
    /// The user's Home Assistant: the token, the name sync (docs/dictation.md §36).
    home: home::HomeRuntime,
}

impl Runtime {
    fn emit(&self, event: CoreEvent) {
        if matches!(event, CoreEvent::Settings(_) | CoreEvent::Engines(_) | CoreEvent::Devices(_)) {
            self.in_force_due.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        match &event {
            CoreEvent::History { .. } => self.history_dirty.store(true, std::sync::atomic::Ordering::Relaxed),
            CoreEvent::Settings(_)
            | CoreEvent::Engines(_)
            | CoreEvent::Presets(_)
            | CoreEvent::Dictionary(_)
            | CoreEvent::DictionaryProfiled(..)
            | CoreEvent::Rules(_)
            | CoreEvent::Scenes(_) => {
                self.profile_dirty.store(true, std::sync::atomic::Ordering::Relaxed);
                // docs/dictation.md §23.6: the service runs with what the app has.
                self.push_serve_state();
            }
            _ => {}
        }
        // An error means the shell stopped listening: nobody is left to tell.
        let _ = self.evt.send(event);
    }

    fn now() -> Now {
        Now::system()
    }

    // ---------------- links ----------------

    /// Start a link and forward its events into the runtime queue under `id`.
    fn spawn_link(&self, id: LinkId, cfg: LinkConfig) -> RelayLink {
        let (link, mut rx) = RelayLink::spawn(cfg);
        let tx = self.link_tx.clone();
        tokio::spawn(async move {
            while let Some(ev) = rx.recv().await {
                if tx.send((id, ev)).await.is_err() {
                    break;
                }
            }
        });
        link
    }

    fn link(&self, id: LinkId) -> Option<&RelayLink> {
        match id {
            LinkId::Relay => self.relay.as_ref().map(|(l, _)| l),
        }
    }

    async fn send_on(&self, id: LinkId, frame: RelayFrame) -> Result<(), CoreError> {
        let Some(link) = self.link(id) else { return Err(CoreError::Invalid("连接已断开".into())) };
        Ok(link.send(frame).await?)
    }

    fn link_connected(&self, id: LinkId) -> bool {
        self.link(id).is_some_and(|l| l.state().is_connected())
    }

    fn relay_connected(&self) -> bool {
        self.link_connected(LinkId::Relay)
    }

    fn connect_relay(&mut self) -> Result<(), CoreError> {
        if let Some((link, _)) = self.relay.take() {
            tokio::spawn(async move { link.close().await });
        }
        self.drop_link_state(LinkId::Relay);
        if !self.settings.relay_enabled {
            self.relay_status =
                RelayStatus { endpoint: None, source: RelaySource::None, state: ConnectionState::Disconnected, attempts: 0, last_failure: None };
            self.emit(CoreEvent::Relay(self.relay_status.clone()));
            return Ok(());
        }
        let endpoint = RelayEndpoint::resolve(self.settings.relay_url.as_deref())?;
        let Some(endpoint) = endpoint else {
            self.relay_status =
                RelayStatus { endpoint: None, source: RelaySource::None, state: ConnectionState::Disconnected, attempts: 0, last_failure: None };
            self.emit(CoreEvent::Relay(self.relay_status.clone()));
            return Ok(());
        };
        // Only a relay the user typed in is named; the build's own relay stays anonymous.
        let user_relay = self.settings.relay_url.as_deref().map(str::trim).is_some_and(|u| !u.is_empty());
        let (shown, source) = if user_relay { (Some(endpoint.to_string()), RelaySource::User) } else { (None, RelaySource::Builtin) };
        let mut cfg = LinkConfig::new(endpoint.clone());
        cfg.client_version = self.config.client_version.clone();
        cfg.reconnect = self.config.reconnect;
        cfg.ping_interval = self.config.relay_ping_interval;
        cfg.pong_timeout = self.config.relay_pong_timeout;
        cfg.probe_timeout = self.config.relay_probe_timeout;
        cfg.write_gate = self.config.test_hooks.relay_write_gate.clone();
        cfg.network = voltip_net::NetworkRef::new(&self.config.network);
        // The device ticket goes to the build's own relay only (docs/pairing.md 「设备票据」).
        if source == RelaySource::Builtin {
            cfg.ticket = self.config.tickets.clone();
        }
        let link = self.spawn_link(LinkId::Relay, cfg);
        self.relay_status = RelayStatus { endpoint: shown, source, state: ConnectionState::Connecting, attempts: 0, last_failure: None };
        self.emit(CoreEvent::Relay(self.relay_status.clone()));
        self.relay = Some((link, endpoint));
        Ok(())
    }

    /// Forget every rendezvous session that lived on `id` (the link is gone or being replaced).
    fn drop_link_state(&mut self, id: LinkId) {
        for st in self.peers.values_mut() {
            st.drop_link(id);
        }
        self.session_to_peer.retain(|(l, _), _| *l != id);
        self.pending_attach.remove(&id);
        self.parked.retain(|(l, _), _| *l != id);
        // A new connection attaches to every channel anyway.
        self.attach_retry.clear();
    }

    // ---------------- main loop ----------------

    async fn run(mut self, inbox: Inbox) {
        let Inbox {
            mut cmd_rx,
            mut link_rx,
            mut dict_rx,
            mut model_rx,
            mut act_rx,
            mut phone_rx,
            mut check_rx,
            mut process_rx,
            mut listed_rx,
            mut mcp_rx,
            mut recover_rx,
            mut usage_rx,
            mut import_rx,
            mut auto_rx,
            mut learn_rx,
            mut home_rx,
        } = inbox;
        self.emit(CoreEvent::Ready {
            identity: self.identity.public(),
            settings: self.settings.clone(),
            secret_backend: self.manager.backend_name(),
            app_version: self.config.app_version.clone(),
        });
        self.emit(CoreEvent::Engines(self.engine_status()));
        self.emit_models();
        self.emit_models_location();
        self.emit_history();
        self.emit_audio_cache();
        self.start_recovery();
        self.emit_dictionary();
        self.emit(CoreEvent::Rules(self.rules.rules().to_vec()));
        self.emit(CoreEvent::VocabularyIgnored(self.ignored.list().to_vec()));
        self.emit(CoreEvent::Scenes(self.scenes.scenes().to_vec()));
        self.emit(CoreEvent::Presets(self.presets.presets().to_vec()));
        self.emit_sent_texts();
        for notice in std::mem::take(&mut self.startup_notices) {
            self.emit(CoreEvent::Error(notice));
        }
        self.emit_devices();
        self.emit(CoreEvent::Serve(self.serve.status()));
        self.emit(CoreEvent::Mcp(self.mcp.status()));
        self.emit_network();
        // docs/dictation.md §36: where the shell reaches a Home Assistant, its names are read once
        // the core runs (when one is set up).
        if self.home.available() {
            self.emit_home();
            self.sync_home_names();
        }
        self.check_refine_retired();
        self.check_refine_closing();
        self.check_prompts();
        self.check_recommended_keys();
        self.emit_usage();
        self.emit_imports();
        self.emit_auto_backup();
        self.apply_serve().await;
        self.apply_mcp().await;
        self.log_in_force();
        let mut ticker = tokio::time::interval(self.config.tick);
        // docs/dictation.md §3.5: a model running out of quota (or 重新检查) shows on the pages.
        let mut quota_rx = self.dictation.quota().subscribe();
        loop {
            tokio::select! {
                cmd = cmd_rx.recv() => {
                    match cmd {
                        Some(CoreCommand::Shutdown) | None => break,
                        Some(cmd) => self.handle_command(cmd).await,
                    }
                }
                Some((id, ev)) = link_rx.recv() => self.handle_link_event(id, ev).await,
                Some(ev) = dict_rx.recv() => {
                    let named = matches!(ev, Internal::Context { .. });
                    let effects = self.dictation.on_internal(ev);
                    self.apply_dictation(effects);
                    if named {
                        self.capture_app_icon();
                    }
                }
                Some(progress) = model_rx.recv() => self.on_model_progress(progress),
                Some(timer) = act_rx.recv() => self.on_activation_timer(timer),
                Some(event) = phone_rx.recv() => self.on_phone_event(event),
                Some(probed) = check_rx.recv() => self.on_probed(probed),
                Some(processed) = process_rx.recv() => self.on_processed(processed),
                Some(listed) = listed_rx.recv() => self.on_listed(listed),
                Some(inbound) = mcp_rx.recv() => self.on_mcp(inbound),
                Some(recovered) = recover_rx.recv() => self.on_recovered(recovered),
                Some(inbound) = usage_rx.recv() => self.on_usage(inbound),
                Some(inbound) = import_rx.recv() => self.on_import(inbound),
                Some(inbound) = auto_rx.recv() => self.on_auto_backup(inbound, now_ms()),
                Some(inbound) = learn_rx.recv() => self.on_learn(inbound),
                Some(synced) = home_rx.recv() => self.on_home_names(synced),
                Ok(()) = quota_rx.changed() => self.emit(CoreEvent::Engines(self.engine_status())),
                _ = ticker.tick() => self.tick().await,
            }
            // Take messages queued by the handler above (docs/dictation.md §20).
            if !self.take_outbox.is_empty() {
                self.flush_takes().await;
            }
            // Sync (docs/dictation.md §20.8): who came and went, answers, uploads, the parts the
            // windows allow.
            self.sync_step().await;
            self.log_in_force();
        }
        // Commands that came after Shutdown do not run, and their callers hear so: the queue is
        // closed and emptied, which drops any reply in it. A sender that took its place before the
        // close puts its command in afterwards; `recv` waits for it, where dropping the queue would
        // leave that command, and its caller (the shell's backup before an update), waiting for as
        // long as a handle lives.
        cmd_rx.close();
        while cmd_rx.recv().await.is_some() {}
        for (_, d) in self.downloads.drain() {
            d.cancel.cancel();
            d.task.abort();
        }
        self.moves.stop();
        // A take still being put together is left for the next start.
        self.recovery.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        self.activation.take_deferred();
        self.activation.disarm_capture();
        if let Some(t) = self.activation.grace.take() {
            t.abort();
        }
        self.stop_serve();
        self.stop_mcp();
        self.imports.stop();
        // An icon still on its way is not waited for, nor kept.
        if let Some(icons) = &self.config.app_icons {
            icons.set_keeping(false);
        }
        if let Some((l, _)) = self.relay.take() {
            l.close().await;
        }
    }

    async fn handle_command(&mut self, cmd: CoreCommand) {
        let (cmd, reply) = match cmd {
            CoreCommand::Answered { command, reply } => (*command, Some(reply)),
            cmd => (cmd, None),
        };
        // What it carries is the user's; its name is enough to say what failed.
        let command = logged::variant(&cmd);
        let result = match cmd {
            CoreCommand::StartPairing => self.start_pairing().await.inspect(|()| tracing::info!(way = "show", "pairing started")),
            CoreCommand::JoinWithCode(code) => self.join(JoinSpec::Code(code)).await,
            CoreCommand::JoinWithTicket(uri) => self.join(JoinSpec::Ticket(uri)).await,
            CoreCommand::ConfirmPairing => self.step_pairing(Event::UserConfirm).await,
            CoreCommand::RejectPairing => self.step_pairing(Event::UserReject).await,
            CoreCommand::CancelPairing => self.step_pairing(Event::Cancel).await,
            CoreCommand::ResetPairing => self.reset_pairing().await,
            CoreCommand::ForgetDevice(key) => self.forget(key, true).await,
            CoreCommand::SetDeviceSync { key, on } => self.set_device_sync(key, on).await,
            CoreCommand::CheckConnectivity => self.check_connectivity().await,
            CoreCommand::RenameDevice(name) => self.rename(name).await,
            CoreCommand::SetRelay { url, enabled } => self.set_relay(url, enabled),
            CoreCommand::SetHotkey(text) => self.set_hotkey(&text),
            CoreCommand::SetEditHotkey(text) => self.set_edit_hotkey(text.as_deref()),
            CoreCommand::SetCopyLastHotkey(text) => self.set_copy_last_hotkey(text.as_deref()),
            CoreCommand::SetLearnHotkey(text) => self.set_learn_hotkey(text.as_deref()),
            CoreCommand::SetHomeHotkey(text) => self.set_home_hotkey(text.as_deref()),
            CoreCommand::SetHome { home, token } => self.set_home(home, token),
            CoreCommand::HomeProbe { url, token, pipeline } => {
                self.home_probe(url, token, pipeline);
                Ok(())
            }
            CoreCommand::HomeSyncNames => self.home_sync_names(),
            CoreCommand::SetSoloKey(key) => self.set_solo_key(key),
            CoreCommand::SetModeKeys(keys) => self.set_mode_keys(keys),
            CoreCommand::ApplyRecommendedKeys => self.apply_recommended_keys(),
            CoreCommand::SetTranslateTargets { targets, current } => self.set_translate_targets(&targets, &current),
            CoreCommand::SetTranslateTarget(target) => self.set_translate_target(&target),
            CoreCommand::SwitchTakeKind(kind) => self.switch_take_kind(kind),
            CoreCommand::SetOverlayStyle(style) => {
                self.settings.overlay_style = style;
                self.save_settings()
            }
            CoreCommand::SetMicrophone(device) => self.set_microphone(device),
            CoreCommand::SetRecording(recording) => self.set_recording(recording),
            CoreCommand::SetTheme { theme, follow_system } => {
                self.settings.theme = theme;
                self.settings.follow_system_theme = follow_system;
                self.save_settings()
            }
            CoreCommand::SetSystemThemePair(pair) => {
                self.settings.system_theme_pair = pair;
                self.save_settings()
            }
            CoreCommand::SetLocale(locale) => {
                self.settings.locale = locale;
                self.dictation.set_translate_other(crate::translation::other_target(&self.settings));
                self.save_settings()
            }
            CoreCommand::SetAutoUpdate(enabled) => {
                self.settings.auto_update = enabled;
                self.save_settings()
            }
            CoreCommand::SetHistory(history) => self.set_history(history),
            CoreCommand::SetOverlay(placement) => {
                self.settings.overlay = placement;
                self.settings.overlay_position = None;
                self.save_settings()
            }
            CoreCommand::SetOverlayAt(placement, position) => {
                self.settings.overlay = placement;
                self.settings.overlay_position = Some(position.clamped());
                self.save_settings()
            }
            CoreCommand::SetOverlayPosition(position) => {
                self.settings.overlay_position = position.map(crate::settings::OverlayPosition::clamped);
                self.save_settings()
            }
            CoreCommand::SendText { to, body } => self.send_text(to, body).await,
            CoreCommand::PhoneTakeStart { to } => self.phone_take_start(to),
            CoreCommand::PhoneTextSend { to, body, source } => self.phone_text_send(to, body, source),
            CoreCommand::SentTextsClear => {
                self.sent_texts_clear();
                Ok(())
            }
            CoreCommand::PasteText { request_id, text, target } => {
                self.paste_text(request_id, text, target);
                Ok(())
            }
            CoreCommand::SetPairingAlwaysOn(enabled) => self.set_pairing_always_on(enabled).await,
            CoreCommand::ReconnectRelay => {
                self.reconnect_relay("asked");
                // Asked when the network changed or the app came back: the day may have moved on.
                self.usage.probe_soon();
                Ok(())
            }
            CoreCommand::PhoneTakeStop => self.phone_take_stop(),
            CoreCommand::PhoneTakeCancel => self.phone_take_cancel(),
            CoreCommand::RefreshDevices => {
                self.emit_devices();
                Ok(())
            }
            CoreCommand::DictationStart => self.dictation_start().inspect(|()| self.log_take("started", BY_COMMAND)),
            CoreCommand::DictationStop => self.dictation_stop(BY_COMMAND),
            CoreCommand::DictationCancel => self.dictation_cancel(BY_COMMAND),
            CoreCommand::DictationDismiss { session } => {
                let fx = self.dictation.dismiss(session);
                self.apply_dictation(fx);
                Ok(())
            }
            CoreCommand::CopyLastResult(reply) => {
                self.copy_last_result(reply);
                Ok(())
            }
            CoreCommand::LearnSelection { source } => {
                self.learn_selection(source);
                Ok(())
            }
            CoreCommand::LearnNoticeAccept { id } => {
                self.learn_notice_accept(id);
                Ok(())
            }
            CoreCommand::LearnNoticeUndo { id } => {
                self.learn_notice_undo(id);
                Ok(())
            }
            CoreCommand::LearnNoticeDismiss { id } => {
                self.learn_notice_dismiss(id);
                Ok(())
            }
            CoreCommand::LearnNoticeKeep { id } => {
                self.learn_notice_keep(id);
                Ok(())
            }
            CoreCommand::HistoryClearCorrected(id) => self.clear_correction(id),
            CoreCommand::SoloKeyEdge { key, pressed, at_ms } => {
                self.hotkey_edge(Edge { pressed, at_ms, source: EdgeSource::Hotkey }, TakeKind::Dictation, false, Some(key))
            }
            CoreCommand::ForgetSoloPress => {
                self.activation.dictate.forget_solo_press();
                if self.activation.end_key.as_ref().is_some_and(|key| key.solo) {
                    self.end_key_up(TakeKind::Dictation);
                }
                Ok(())
            }
            CoreCommand::HotkeyEdge { pressed, at_ms, source, purpose, chorded, joined } => {
                let edge = Edge { pressed, at_ms, source };
                match joined {
                    Some(kind) => self.key_joined(purpose, kind),
                    None => self.hotkey_edge(edge, purpose, chorded, None),
                }
            }
            CoreCommand::SetActivation { activation, hold_threshold_ms, extra_recording_ms } => {
                self.set_activation(activation, hold_threshold_ms, extra_recording_ms)
            }
            CoreCommand::SetEngines(engines) => self.set_engines(engines),
            CoreCommand::PatchEngines(patch) => self.patch_engines(&patch),
            CoreCommand::SetProviderKey { provider, kind, value } => self.set_provider_key(provider, kind, value),
            CoreCommand::ResetQuota(kind) => {
                // The ledger's change re-sends the status (`quota_rx` above).
                self.dictation.quota().clear(kind);
                Ok(())
            }
            CoreCommand::ProbeProvider { provider, kind, base_url, key, model } => self.probe_provider(provider, kind, base_url, key, model),
            CoreCommand::RefreshProviderModels { provider, kind } => self.refresh_provider_models(provider, kind),
            CoreCommand::HistoryDelete(id) => self.history.delete(id).map(|_| {
                self.edit_follow_entries_gone(Some(&[id]));
                self.emit_history();
                // docs/dictation.md §26: the entry's recording goes with it.
                self.audio_entry_deleted(id);
            }),
            CoreCommand::HistoryClear => self.history.clear().map(|()| {
                self.edit_follow_entries_gone(None);
                self.emit_history();
                self.audio_history_cleared();
                if let Some(icons) = &self.config.app_icons {
                    icons.clear();
                }
            }),
            CoreCommand::HistoryStar(id, starred) => self.history.star(id, starred).map(|_| self.emit_history()),
            CoreCommand::HistoryEdit { id, expected, change, reply } => {
                use crate::history::EditChange;
                let publish = matches!(change, EditChange::Save { .. } | EditChange::Remove);
                let saved = if !self.settings.history.enabled && matches!(change, EditChange::Save { .. } | EditChange::Draft { .. }) {
                    Err("history_edit_disabled".into())
                } else {
                    self.history.change_edit(id, expected, change).map_err(|e| match e {
                        CoreError::Invalid(code) => code,
                        _ => "history_edit_write".to_owned(),
                    })
                };
                if saved.is_ok() && publish {
                    // A local manuscript changes only what the phone displays. Do not schedule
                    // pairing traffic or offer a new learning example.
                    let total = u32::try_from(self.history.total()).unwrap_or(u32::MAX);
                    let _ = self.evt.send(CoreEvent::History { recent: self.history.recent(crate::history::RECENT_ENTRIES), total });
                }
                reply.send(saved);
                Ok(())
            }
            CoreCommand::SetAudioCache(settings) => self.set_audio_cache(settings),
            CoreCommand::AudioCacheClear => self.audio_cache_clear(),
            CoreCommand::AudioCacheDelete(id) => self.audio_cache_delete(id),
            CoreCommand::AudioRetake { id, models } => self.audio_retake(id, models),
            CoreCommand::RecognitionTrial => self.recognition_trial(),
            CoreCommand::HistoryProcess { request_id, id, preset } => {
                self.process_entry(request_id, id, preset);
                Ok(())
            }
            CoreCommand::HistoryProcessCancel { request_id } => {
                self.cancel_processing(request_id);
                Ok(())
            }
            CoreCommand::ModelDownload(id) => self.model_download(&id),
            CoreCommand::ModelCancel(id) => self.model_cancel(&id),
            CoreCommand::ModelRemove(id) => self.model_remove(&id),
            CoreCommand::ModelImport(id) => self.model_import(&id),
            CoreCommand::ModelTermsAccept(id) => self.model_terms_accept(&id),
            CoreCommand::ModelsRelocate(to) => self.models_relocate(to),
            CoreCommand::ModelsRelocateCancel => self.models_relocate_cancel(),
            CoreCommand::VocabularySnapshot(reply) => {
                reply.send((self.dictation.vocabulary(), self.rules.rules().to_vec()));
                Ok(())
            }
            CoreCommand::DictionaryEntries { target, entry_ids, reply } => {
                let result = match entry_ids {
                    Some(ids) => self.dictionary.entries_by_id(target, &ids),
                    None => self.dictionary.entries_at(target).map(<[_]>::to_vec),
                };
                reply.send(result.map_err(|e| e.to_string()));
                Ok(())
            }
            CoreCommand::DictionaryManage { target, action, reply } => {
                let old = self.dictionary.profile_id();
                let outcome = self.dictionary.manage(target, action, now_ms());
                if outcome.is_ok() {
                    self.dictionary_replaced(old);
                }
                reply.send(outcome.map_err(|e| e.to_string()));
                Ok(())
            }
            CoreCommand::DictionaryAdd { .. } | CoreCommand::DictionaryRemove(_) | CoreCommand::DictionaryUpdate { .. } | CoreCommand::DictionaryReorder(_)
                if self.dictionary.library().is_some() =>
            {
                Err(CoreError::Invalid("profile_stale".into()))
            }
            CoreCommand::DictionaryAdd { draft, source } => {
                let result = self.dictionary.add(&draft, source, now_ms()).map(drop);
                self.dictionary_changed(result)
            }
            CoreCommand::DictionaryUpdate { id, draft } => {
                let result = self.dictionary.update(id, &draft, now_ms());
                self.dictionary_changed(result)
            }
            CoreCommand::DictionaryRemove(id) => {
                let result = self.dictionary.remove(id);
                self.dictionary_changed(result)
            }
            CoreCommand::DictionaryReorder(ids) => {
                let result = self.dictionary.reorder(&ids);
                self.dictionary_changed(result)
            }
            CoreCommand::SuggestionAccept { heard, polished, history_id, destination, reply } => {
                let pick = crate::vocabulary::SuggestionPick { heard, polished, history_id };
                reply.send(self.accept_suggestion(&pick, destination));
                Ok(())
            }
            CoreCommand::SuggestionUndo { id, reply } => {
                reply.send(self.undo_suggestion(id));
                Ok(())
            }
            CoreCommand::SuggestionIgnore { target, .. } | CoreCommand::SuggestionUnignore { target, .. } if !self.dictionary.accepts_target(target) => {
                Err(CoreError::Invalid("profile_stale".into()))
            }
            CoreCommand::SuggestionIgnore { heard, polished, .. } => {
                let result = self.ignored.add(&heard, &polished, now_ms());
                self.ignored_changed(result)
            }
            CoreCommand::SuggestionUnignore { heard, polished, .. } => {
                let result = self.ignored.remove(&heard, &polished);
                self.ignored_changed(result)
            }
            CoreCommand::SuggestionsAccept { picks, destination, reply } => {
                reply.send(self.accept_suggestions(&picks, self.dictionary.profile_id(), destination));
                Ok(())
            }
            CoreCommand::SuggestionsIgnore { pairs, reply, target } => {
                reply.send(if self.dictionary.accepts_target(target) {
                    self.ignore_suggestions(&pairs)
                } else {
                    crate::vocabulary::BatchIgnoreOutcome::Failed { message: "profile_stale".into() }
                });
                Ok(())
            }
            CoreCommand::SuggestionsUndo { id, reply } => {
                reply.send(self.undo_suggestions(id));
                Ok(())
            }
            CoreCommand::RuleAdd(draft) => {
                let result = self.rules.add(&draft, now_ms()).map(drop);
                self.rules_changed(result)
            }
            CoreCommand::RuleUpdate { id, draft } => {
                let result = self.rules.update(id, &draft, now_ms());
                self.rules_changed(result)
            }
            CoreCommand::RuleRemove(id) => {
                let result = self.rules.remove(id);
                self.rules_changed(result)
            }
            CoreCommand::RuleReorder(ids) => {
                let result = self.rules.reorder(&ids);
                self.rules_changed(result)
            }
            CoreCommand::RulesImport { rules, mode } => {
                let result = self.rules.import(&rules, mode, now_ms());
                self.rules_changed(result)
            }
            CoreCommand::BackupImport { backup, parts, mode, reply } => {
                reply.send(self.import_backup(&backup, parts, mode));
                Ok(())
            }
            CoreCommand::SetBackupWeekly(on) => {
                self.settings.backup.weekly = on;
                self.save_settings()
            }
            CoreCommand::SetBackupFolder(folder) => self.set_backup_folder(folder),
            CoreCommand::BackupAuto { kind, reply } => {
                self.request_auto_backup(kind, Some(reply));
                Ok(())
            }
            CoreCommand::BackupNoticeDismiss => {
                self.dismiss_backup_notice();
                Ok(())
            }
            CoreCommand::SceneAdd(draft) => {
                let result = self.scenes.add(&draft, now_ms()).map(drop);
                self.scenes_changed(result)
            }
            CoreCommand::SceneUpdate { id, draft } => {
                let result = self.scenes.update(id, &draft, now_ms());
                self.scenes_changed(result)
            }
            CoreCommand::SceneRemove(id) => {
                let result = self.scenes.remove(id);
                self.scenes_changed(result)
            }
            CoreCommand::SceneReorder(ids) => {
                let result = self.scenes.reorder(&ids);
                self.scenes_changed(result)
            }
            CoreCommand::SceneRestore(id) => {
                let result = self.scenes.restore(id, now_ms());
                self.scenes_changed(result)
            }
            CoreCommand::PresetAdd(draft) => {
                let result = self.presets.add(&draft, now_ms()).map(drop);
                self.presets_changed(result)
            }
            CoreCommand::PresetUpdate { id, draft } => {
                let result = self.presets.update(id, &draft, now_ms());
                self.presets_changed(result)
            }
            CoreCommand::PresetRemove(id) => {
                let result = self.presets.remove(id);
                self.presets_changed(result)
            }
            CoreCommand::PresetTry { id, trial, text } => {
                self.try_preset(id, &trial, text);
                Ok(())
            }
            CoreCommand::SetContextSharing(sharing) => {
                self.settings.context_sharing = sharing;
                self.dictation.set_context_sharing(sharing);
                self.save_settings()
            }
            CoreCommand::SetPinnedScene(id) => {
                self.settings.pinned_scene = id;
                self.dictation.set_pinned_scene(id);
                self.save_settings()
            }
            CoreCommand::SetPhoneTalk(mode) => {
                self.settings.phone_talk = mode;
                self.save_settings()
            }
            CoreCommand::SetServe(serve) => self.set_serve(serve).await,
            CoreCommand::ServeCopyToken => self.copy_serve_token().await,
            CoreCommand::ServeRotateToken => self.rotate_serve_token(),
            CoreCommand::SetMcp(mcp) => self.set_mcp(mcp).await,
            CoreCommand::McpCopyToken => self.copy_mcp_token().await,
            CoreCommand::McpRotateToken => self.rotate_mcp_token(),
            CoreCommand::McpCopySetup(client) => self.copy_mcp_setup(client).await,
            CoreCommand::McpUndo(id) => self.mcp_undo(id),
            CoreCommand::SetProxy { proxy, password } => self.set_proxy(proxy, password),
            CoreCommand::RefreshNetwork => self.refresh_network(),
            CoreCommand::RefineNoticeClose => {
                self.close_refine_notice();
                Ok(())
            }
            CoreCommand::RefineRetiredClose => self.close_refine_retired(),
            CoreCommand::RefineReminder(reminder) => self.set_refine_reminder(reminder),
            CoreCommand::SetupGuideClose => self.close_setup_guide(),
            CoreCommand::PromptShown(shown) => {
                self.prompt_shown(shown);
                Ok(())
            }
            CoreCommand::StarOpened => {
                self.star_opened();
                Ok(())
            }
            CoreCommand::WechatFollowed => {
                self.wechat_followed();
                Ok(())
            }
            CoreCommand::KeysNoticeDismiss => self.dismiss_keys_notice(),
            CoreCommand::Answered { .. } => Err(CoreError::Invalid("an answered command holds another".into())),
            CoreCommand::UsageRefresh => {
                self.usage.probe_soon();
                self.usage_tick();
                Ok(())
            }
            CoreCommand::UsageNoticeDismiss(notice) => {
                self.dismiss_usage_notice(notice);
                Ok(())
            }
            CoreCommand::ImportAdd(requests) => self.import_add(requests),
            CoreCommand::ImportCancel(id) | CoreCommand::ImportRemove(id) => self.import_drop(id),
            CoreCommand::ImportRetry(id) => self.import_retry(id),
            CoreCommand::Shutdown => Ok(()),
        };
        if let Err(e) = &result {
            tracing::warn!(command, error = %logged::core(e), "command failed");
        }
        match (result, reply) {
            // Whoever waits says it; the interface is not told a second time.
            (result, Some(reply)) => reply.send(result.map_err(|e| e.to_string())),
            (Err(e), None) => self.emit(CoreEvent::refused(&e)),
            (Ok(()), None) => {}
        }
    }

    // ---------------- dictation / engines / history ----------------

    fn resolved_engines(&self) -> ResolvedEngines {
        ResolvedEngines::resolve_with_models(&self.settings.engines, &self.user_secrets, &self.built_in, &self.library)
    }

    /// Rebuild the clients from the current settings + secrets and tell the UI.
    fn reconfigure_engines(&mut self) {
        let resolved = self.resolved_engines();
        self.dictation.configure(&resolved);
        self.emit(CoreEvent::Engines(self.engine_status_of(&resolved)));
        self.check_refine_notice_provider();
        self.check_refine_retired();
        self.check_refine_closing();
    }

    /// `UiState.engines`: the configuration, which fallback models ran out of quota
    /// (docs/dictation.md §3.5) and the models the providers list (§3.3).
    fn engine_status(&self) -> EngineStatus {
        self.engine_status_of(&self.resolved_engines())
    }

    fn engine_status_of(&self, resolved: &ResolvedEngines) -> EngineStatus {
        let mut status = resolved.status_with(self.dictation.quota());
        self.model_lists.fill(&mut status);
        // docs/dictation.md §30.6: a service that would take the glossary gets none.
        if self.glossary_empty && matches!(status.glossary, Some(GlossaryRoute::Prompt | GlossaryRoute::Hotwords)) {
            status.glossary = Some(GlossaryRoute::Empty);
        }
        status
    }

    /// The catalogue id the settings select in local mode.
    fn selected_local_model(engines: &EngineSettings) -> String {
        engines.local_model.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_LOCAL_MODEL_ID).to_owned()
    }

    /// The changed fields over the settings as they are now, then as any other change of them. A
    /// patch that names nothing is done at once: nothing is written, and the clients stay.
    fn patch_engines(&mut self, patch: &EngineSettingsPatch) -> Result<(), CoreError> {
        if patch.is_empty() {
            return Ok(());
        }
        let engines = patch.apply(&self.settings.engines).map_err(CoreError::Invalid)?;
        self.set_engines(engines)
    }

    fn set_engines(&mut self, engines: EngineSettings) -> Result<(), CoreError> {
        // docs/dictation.md §2: 插入后提示显示时长 is a number of ms the settings page takes. A
        // number already saved stays (a settings file edited by hand loads as it is, and every engine
        // block the window saves carries it): only a new one is checked, and here rather than in
        // `check_engines`, which imports and 重新识别 on other models run on the saved settings.
        if engines.done_dwell_ms != self.settings.engines.done_dwell_ms && !(MIN_DONE_DWELL_MS..=MAX_DONE_DWELL_MS).contains(&engines.done_dwell_ms) {
            return Err(CoreError::Invalid(format!("done_dwell_ms: 写入后提示显示时长须在 {MIN_DONE_DWELL_MS}–{MAX_DONE_DWELL_MS} 毫秒之间")));
        }
        // docs/dictation.md §21.7: a new output language is a language code or `source`. A saved
        // one stays, for the same reason as the dwell (a hand-edited file runs as 跟随原文).
        if engines.output_language != self.settings.engines.output_language
            && let Some(raw) = engines.output_language.as_deref()
        {
            crate::scenes::clean_output_language(raw).map_err(|e| CoreError::Invalid(format!("output_language: {e}")))?;
        }
        self.check_engines(&engines)?;
        // Written before it is used: engines that could not be saved are not run with either.
        let next = Settings { engines, ..self.settings.clone() };
        self.settings_store.save(&next)?;
        self.settings = next;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        self.reconfigure_engines();
        // docs/dictation.md §35.10: the switch or the insert check off ends the follow.
        self.check_edit_follow();
        // `active` follows the selection.
        self.emit_models();
        Ok(())
    }

    /// What `SetEngines` refuses before anything is saved: a provider that does not offer its
    /// service, an endpoint that is not HTTP(S), an interface choice off the custom provider, a
    /// thread count or fallback list out of bounds, a local model the catalogue does not have.
    fn check_engines(&self, engines: &EngineSettings) -> Result<(), CoreError> {
        if !engines.asr_provider.spec().offers(ServiceKind::Asr) {
            return Err(CoreError::Invalid(format!("asr_provider: {} 不提供语音识别", engines.asr_provider.as_str())));
        }
        if !engines.llm_provider.spec().offers(ServiceKind::Llm) {
            return Err(CoreError::Invalid(format!("llm_provider: {} 不提供 AI 润色", engines.llm_provider.as_str())));
        }
        for (provider, choice) in &engines.providers {
            for kind in [ServiceKind::Asr, ServiceKind::Llm] {
                if let Some(url) = choice.url(kind) {
                    check_http_url(url).map_err(|e| CoreError::Invalid(format!("{}.{}_url: {e}", provider.as_str(), kind_name(kind))))?;
                }
            }
            if !choice.valid_chat_options(*provider) {
                return Err(CoreError::Invalid(format!("{}.chat_options: 模型高级设置无效或重复", provider.as_str())));
            }
            // docs/dictation.md §3.7: only the custom provider chooses its clean-up interface.
            if *provider != ProviderId::Custom && (choice.llm_api.is_some() || choice.llm_reasoning.is_some()) {
                return Err(CoreError::Invalid(format!("{}.llm_api: 只有自定义服务商可以选择接口类型", provider.as_str())));
            }
        }
        if let Some(threads) = engines.local_threads
            && !(1..=MAX_LOCAL_THREADS).contains(&threads)
        {
            return Err(CoreError::Invalid(format!("local_threads: 1–{MAX_LOCAL_THREADS}")));
        }
        for kind in [ServiceKind::Asr, ServiceKind::Llm] {
            check_fallback_models(kind, engines.fallback(kind), self.models.is_some().then_some(self.library.as_slice()))?;
        }
        if engines.asr_provider == ProviderId::Local {
            // The model has to exist in the catalogue; it need not be installed yet (the UI then
            // shows "模型未下载" and the download button).
            let id = Self::selected_local_model(engines);
            if self.models.is_none() {
                return Err(CoreError::Invalid("local_model: 本地模型不可用".into()));
            }
            if !self.library.iter().any(|m| m.id == id) {
                return Err(CoreError::Invalid(format!("local_model: 目录中没有 {id}")));
            }
        }
        Ok(())
    }

    /// `DictationStart`, refused up front in local mode when the selected model is not installed
    /// (the home button is disabled for the same reason; the hotkey still gets an honest answer).
    fn dictation_start(&mut self) -> Result<(), CoreError> {
        self.check_recogniser()?;
        self.dictation.start().map(|fx| self.apply_dictation(fx)).map_err(CoreError::from)
    }

    /// The local-model refusal of [`Runtime::dictation_start`], shared by the edit take (its
    /// instruction is recognised by the same engine).
    fn check_recogniser(&self) -> Result<(), CoreError> {
        Self::check_recognition(&self.resolved_engines())
    }

    /// Why `resolved` cannot recognise, as the refusal of a take that needs it.
    fn check_recognition(resolved: &ResolvedEngines) -> Result<(), CoreError> {
        match resolved.asr_issue {
            None => Ok(()),
            Some(crate::engines::EngineIssue::ModelNotInstalled) => {
                let name = resolved.local_model.as_ref().map(|m| m.name.clone()).unwrap_or_default();
                Err(CoreError::Dictation(DictationError::Asr(format!("本地模型未下载：{name}"))))
            }
            Some(issue) => Err(CoreError::Dictation(DictationError::Asr(issue.message(ServiceKind::Asr).to_owned()))),
        }
    }

    /// A voice edit (docs/dictation.md §19), a question (§39.3) or the translation of a selection
    /// (§39.11) started by `driver`'s key or from the command line: the microphone opens for the
    /// instruction, unless nothing is said, and the selection is copied — at once where the platform
    /// allows it, for a keyless (CLI) edge and when the key is up again (the press waited for the last
    /// take), otherwise after the key is up ([`Runtime::selection_key_edge`]). A key edge passes the
    /// modifiers of the press along: the user may still hold them when the copy chord goes out.
    fn selection_take_start(&mut self, kind: TakeKind, driver: TakeKind, source: EdgeSource) -> Result<(), CoreError> {
        if kind.records() {
            self.check_recogniser()?;
        }
        let key_down = source == EdgeSource::Hotkey && self.activation.machine_ref(driver).is_held();
        let held = match source {
            EdgeSource::Cli => Vec::new(),
            EdgeSource::Hotkey | EdgeSource::Ui if kind != driver => self.second_key_modifiers(kind),
            EdgeSource::Hotkey | EdgeSource::Ui => self.chord_modifiers(kind),
        };
        let fx = match kind {
            TakeKind::Edit => self.dictation.start_edit(held)?,
            TakeKind::TranslateSelection => self.dictation.start_translate_selection(held)?,
            _ => self.dictation.start_ask(held)?,
        };
        if key_down && !kind.records() {
            // §39.11: nothing is said, so the text may be ready while the key is still down: a paste
            // waits for it, as for the key that ends a take (§14.3).
            self.activation.end_key = Some(EndKey { purpose: driver, solo: kind != driver });
            self.dictation.set_end_key_down(true);
        }
        self.apply_dictation(fx);
        if source == EdgeSource::Cli || self.dictation.selection_timing() == SelectionTiming::AtPress || !self.activation.machine_ref(driver).is_held() {
            self.dictation.capture_selection();
        }
        Ok(())
    }

    /// A translation (docs/dictation.md §39.2) started by its key or from the command line.
    fn translate_start(&mut self) -> Result<(), CoreError> {
        self.check_recogniser()?;
        let fx = self.dictation.start_translate()?;
        self.apply_dictation(fx);
        Ok(())
    }

    /// A home take (docs/dictation.md §36) started by the home key (or `voltip --home-toggle`):
    /// refused up front like a dictation when the recogniser cannot run; with no Home Assistant set
    /// up (no address, no token, or a shell that reaches none) the engine ends it at once as
    /// `home_unavailable`, before the microphone opens. No key is held and nothing is copied.
    fn home_start(&mut self) -> Result<(), CoreError> {
        self.check_recogniser()?;
        let fx = self.dictation.start_home()?;
        self.apply_dictation(fx);
        Ok(())
    }

    // ---------------- activation (docs/dictation.md §13) ----------------

    /// `DictationStop`: with `extra_recording_ms > 0` the microphone stays open that much longer
    /// (trailing syllables) and closes from [`Runtime::on_activation_timer`]; a second stop inside
    /// the window closes it at once. Otherwise the engine stops now.
    fn dictation_stop(&mut self, by: &'static str) -> Result<(), CoreError> {
        if self.forget_solo_press() && self.phase_hint() == PhaseHint::Idle {
            return Ok(());
        }
        if self.activation.take_deferred() {
            return self.stop_now(by);
        }
        let extra = u64::from(self.settings.extra_recording_ms);
        if extra == 0 || !matches!(self.dictation.status().phase, DictationPhase::Listening { .. }) {
            return self.stop_now(by);
        }
        // The take's timeline counts the window from here (docs/dictation.md §30.1).
        self.dictation.note_release();
        let session = self.dictation.status().session;
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let tx = self.act_tx.clone();
        let deadline = Instant::now() + Duration::from_millis(extra);
        let task = tokio::spawn(async move {
            // Polled in short slices so a cancel lands within one slice, not at the deadline.
            loop {
                if flag.load(Ordering::SeqCst) {
                    return;
                }
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                tokio::time::sleep((deadline - now).min(EXTRA_RECORDING_POLL)).await;
            }
            let _ = tx.send(ActivationTimer::ExtraOver { session }).await;
        });
        self.activation.deferred_stop = Some(DeferredStop { session, by, cancel, task });
        tracing::info!(session, source = by, extra_ms = extra, "stop deferred for the extra recording window");
        Ok(())
    }

    fn stop_now(&mut self, by: &'static str) -> Result<(), CoreError> {
        let listening = matches!(self.dictation.status().phase, DictationPhase::Listening { .. });
        let effects = self.dictation.stop()?;
        if listening {
            self.log_take("stopped", by);
        }
        self.apply_dictation(effects);
        Ok(())
    }

    /// `DictationCancel`: a stop waiting out the extra window is dropped with the recording. Esc next
    /// to the held key comes twice (docs/dictation.md §13.1), as the other key of a shortcut and from
    /// the chord registered for a held modifier: once the first dropped the take, the second has
    /// nothing left to cancel.
    fn dictation_cancel(&mut self, by: &'static str) -> Result<(), CoreError> {
        if self.forget_solo_press() && self.phase_hint() == PhaseHint::Idle {
            return Ok(());
        }
        let status = self.dictation.status();
        if status.phase == DictationPhase::Idle && self.activation.dropped == Some(status.session) {
            return Ok(());
        }
        self.activation.take_deferred();
        self.cancel_now(by)
    }

    /// The recording was the start of another application's shortcut (docs/dictation.md §13.1): it
    /// goes, and the interface is idle. Nobody asked for a take, so none is reported cancelled. A
    /// result that was still on screen went when the recording started, as with any other take.
    fn drop_shortcut(&mut self, by: &'static str) -> Result<(), CoreError> {
        self.activation.take_deferred();
        let effects = self.dictation.discard()?;
        self.log_take("dropped: its key was part of a shortcut", by);
        self.activation.dropped = Some(self.dictation.status().session);
        self.apply_dictation(effects);
        Ok(())
    }

    fn cancel_now(&mut self, by: &'static str) -> Result<(), CoreError> {
        let running = matches!(self.dictation.status().phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. });
        let effects = self.dictation.cancel()?;
        // A text that is already going out is delivered all the same.
        if running && matches!(self.dictation.status().phase, DictationPhase::Cancelled { .. }) {
            self.log_take("cancelled", by);
        }
        self.apply_dictation(effects);
        Ok(())
    }

    /// The log's line for a take that `by` started, stopped or cancelled: a key's edge by its
    /// source, [`BY_COMMAND`] or [`BY_PHONE`]. Which key it was is not said.
    fn log_take(&self, what: &'static str, by: &'static str) {
        let status = self.dictation.status();
        tracing::info!(session = status.session, kind = status.kind.as_str(), source = by, activation = self.settings.activation.as_str(), "take {what}");
    }

    /// The engine's phase as the machine sees it: the extra-recording window counts as processing
    /// (the run is over for the key; a press now is pending, not a stop of a stop).
    fn phase_hint(&self) -> PhaseHint {
        if self.activation.deferred_stop.is_some() {
            return PhaseHint::Processing;
        }
        PhaseHint::from(&self.dictation.status().phase)
    }

    /// The key whose machine drives the take: the one that started it, or the key of its kind when
    /// no key did.
    fn driver(&self) -> TakeKind {
        self.activation.driver.unwrap_or(self.dictation.status().kind)
    }

    /// The phase as `purpose`'s machine sees it (docs/dictation.md §13, §39.4): the engine's phase
    /// when nothing runs or the key drives the take, and `Processing` otherwise — the machine is
    /// kept inactive, and a press it remembers waits.
    fn phase_seen_by(&self, purpose: TakeKind) -> PhaseHint {
        let hint = self.phase_hint();
        if hint == PhaseHint::Idle || purpose == self.driver() { hint } else { PhaseHint::Processing }
    }

    /// The phase an edge of `purpose`'s key is folded with, `None` for an edge that is dropped.
    ///
    /// The key that drives the take has the engine's phase, and so has every key while nothing
    /// runs. The dictation key is the main key: while a take of another key is recording its press
    /// ends that take, and while one is processed its press is remembered. The key of the kind a
    /// take turned into does the same to that take. A press ends a take another key drives only in
    /// `toggle`, or when nothing holds that key any more (`hold_or_toggle` after a short press, the
    /// interface, the command line): a key that is held ends its take by going up. In `hold` a
    /// phone's take is let go of on the phone. Every other edge of a key that does not drive the
    /// take is dropped.
    fn phase_for_edge(&self, purpose: TakeKind, edge: Edge) -> Option<PhaseHint> {
        let hint = self.phase_hint();
        let driver = self.driver();
        let held_key = self.settings.activation == Activation::Hold && edge.source != EdgeSource::Cli;
        if held_key && edge.pressed && hint == PhaseHint::Listening && self.a_phone_drives() {
            return None;
        }
        if hint == PhaseHint::Idle || purpose == driver {
            return Some(hint);
        }
        if purpose != TakeKind::Dictation && purpose != self.dictation.status().kind {
            return None;
        }
        if hint == PhaseHint::Processing {
            return Some(hint);
        }
        let ends = edge.pressed
            && (edge.source == EdgeSource::Cli || self.settings.activation == Activation::Toggle || !self.activation.machine_ref(driver).is_held());
        ends.then_some(PhaseHint::Listening)
    }

    fn hotkey_edge(&mut self, edge: Edge, purpose: TakeKind, chorded: bool, solo: Option<crate::SoloKey>) -> Result<(), CoreError> {
        if chorded {
            return self.key_chorded(edge, purpose);
        }
        if purpose == TakeKind::Dictation && edge.source == EdgeSource::Hotkey && !edge.pressed {
            self.decide();
        }
        let Some(phase) = self.phase_for_edge(purpose, edge) else {
            tracing::info!(purpose = purpose.as_str(), pressed = edge.pressed, "hotkey edge dropped: it says nothing about the take that is running");
            if !edge.pressed && edge.source != EdgeSource::Cli {
                // It says nothing about the take, but the key is up: a machine that missed it would
                // hold on to a press that is over.
                self.activation.machine(purpose).feed(edge, PhaseHint::Processing);
                self.end_key_up(purpose);
                if purpose == TakeKind::Dictation {
                    self.dictation.set_key_held(false);
                }
            }
            return Ok(());
        };
        let intents = if solo == Some(crate::SoloKey::RightAlt) && self.settings.solo_key == solo {
            self.activation.dictate.right_alt(edge, phase)
        } else {
            self.activation.machine(purpose).feed(edge, phase)
        };
        if self.activation.machine_ref(purpose).has_pending_start() {
            // One take starts when this one is over: the last key pressed says which.
            for other in TakeKind::ALL.into_iter().filter(|other| *other != purpose) {
                self.activation.machine(other).drop_pending_start();
            }
        }
        self.arm_grace();
        let hold = (purpose == TakeKind::Dictation).then(|| key_hold(edge, false, intents.contains(&Intent::Start))).flatten();
        if hold == Some(false) {
            self.dictation.set_key_held(false);
        }
        if edge.source == EdgeSource::Hotkey {
            if !edge.pressed {
                self.end_key_up(purpose);
            } else if intents.contains(&Intent::Stop) || (phase == PhaseHint::Processing && self.settings.activation == Activation::Toggle) {
                // Told before the take ends: its text may be ready at once. In `toggle` the press for
                // the next take holds back the text of this one the same way; elsewhere that press
                // may be a hold that lasts as long as someone speaks.
                self.activation.end_key = Some(EndKey { purpose, solo: solo.is_some() });
                self.dictation.set_end_key_down(true);
            }
        }
        let result = self.apply_intents(intents, purpose, edge.source);
        if hold == Some(true) && result.is_ok() {
            self.dictation.set_key_held(true);
        }
        self.selection_key_edge(edge, purpose);
        result
    }

    /// A dictation has started with the key down: the pill waits for a possible second key or
    /// another application's shortcut (docs/dictation.md §13.1). The registered dictation chord
    /// keeps this timing too. In toggle mode Right Alt alone starts on release, so it never waits here.
    fn await_decision(&mut self) {
        self.activation.decide();
        let since = now_ms();
        let (tx, wait) = (self.act_tx.clone(), self.config.lone_key_times.decides_after(self.settings.activation));
        let timer = tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let _ = tx.send(ActivationTimer::Decided { since }).await;
        });
        self.activation.undecided = Some(Undecided { since, timer });
    }

    /// The take is what it was started as: the interface is told, if it did not know.
    fn decide(&mut self) {
        if self.activation.decide() {
            self.emit_dictation_status();
        }
    }

    /// The key of `purpose` is up: a text that waits for it goes out.
    fn end_key_up(&mut self, purpose: TakeKind) {
        if self.activation.end_key.take_if(|key| key.purpose == purpose).is_some() {
            self.dictation.set_end_key_down(false);
        }
    }

    /// A press the hook will no longer release may also have held up the previous take's paste.
    fn forget_solo_press(&mut self) -> bool {
        let waited = self.activation.dictate.forget_solo_press();
        if waited {
            self.end_key_up(TakeKind::Dictation);
        }
        waited
    }

    /// Another key joined the held lone key: a shortcut of the application in front (docs/
    /// dictation.md §13.1).
    fn key_chorded(&mut self, edge: Edge, purpose: TakeKind) -> Result<(), CoreError> {
        let phase = self.phase_seen_by(purpose);
        if phase == PhaseHint::Idle && purpose == TakeKind::Dictation && self.forget_solo_press() {
            // Alt + Escape can report a cancel after the chord, just as after a dropped take.
            self.activation.dropped = Some(self.dictation.status().session);
            return Ok(());
        }
        let intents = self.activation.machine(purpose).chorded(phase);
        tracing::info!(purpose = purpose.as_str(), ?intents, "the trigger key became a chord");
        // No release follows.
        self.end_key_up(purpose);
        if purpose == TakeKind::Dictation
            && let Some(held) = key_hold(edge, true, false)
        {
            self.dictation.set_key_held(held);
        }
        // A second key asked for a translation or for the assistant: that take was wanted, and its end
        // is told.
        if intents.contains(&Intent::Cancel)
            && self.dictation.status().kind == TakeKind::Dictation
            && let DictationPhase::Listening { started_at, .. } = self.dictation.status().phase
            && Duration::from_millis(now_ms().saturating_sub(started_at)) < self.config.lone_key_times.shortcut
        {
            return self.drop_shortcut(edge.source.as_str());
        }
        self.apply_intents(intents, purpose, edge.source)
    }

    /// One of the second keys joined `purpose`'s held key (docs/dictation.md §39.4): the recording
    /// this press started goes on as a take of `kind`, a start it left waiting becomes one, and a
    /// press that began neither changes nothing. When the take that is recording, or the waiting
    /// start, cannot become one of `kind`, it stays what it was pressed for and the interface is told
    /// why, as [`Self::switch_take_kind`] tells it: what was said is kept, and the user, who is
    /// looking at another application, does not go on believing it is a translation.
    fn key_joined(&mut self, purpose: TakeKind, kind: TakeKind) -> Result<(), CoreError> {
        let phase = self.phase_seen_by(purpose);
        let service = self.dictation.check_ai(kind);
        if phase == PhaseHint::Processing && service.is_err() && self.activation.machine(purpose).forget_solo_press() {
            // No dictation was requested or started. Refuse this choice without queuing one.
            return service.map_err(CoreError::from);
        }
        if kind == TakeKind::TranslateSelection {
            return self.translate_selection_joined(purpose);
        }
        if !kind.is_switchable() {
            tracing::warn!(kind = kind.as_str(), "a second key cannot ask for this kind of take");
            return Ok(());
        }
        let joined = self.activation.machine(purpose).joined(if service.is_ok() { kind } else { purpose }, phase);
        tracing::info!(purpose = purpose.as_str(), kind = kind.as_str(), ?joined, "a second key joined the trigger key");
        match joined {
            Joined::Start => self.start_take(kind, purpose, EdgeSource::Hotkey),
            // The recording goes on whatever this key does (a paired phone's, in `hold`).
            Joined::Ignored if self.phase_hint() == PhaseHint::Listening => self.dictation.check_switch(kind).map_err(CoreError::from),
            Joined::Ignored => Ok(()),
            Joined::Pending => service.map_err(CoreError::from),
            Joined::Run => self.retarget(kind, self.second_key_modifiers(kind)).map_err(CoreError::from),
        }
    }

    /// The second key of the translation of a selection joined `purpose`'s held key (docs/dictation.md
    /// §39.11). Nothing is said for it: the dictation this press has just started is dropped as the
    /// beginning of a shortcut is ([`Self::drop_shortcut`]), and the selection is translated instead.
    /// Someone who held the key for longer may be speaking: their dictation goes on, and so does a
    /// take that is a translation or a question by now.
    fn translate_selection_joined(&mut self, purpose: TakeKind) -> Result<(), CoreError> {
        let phase = self.phase_seen_by(purpose);
        let joined = self.activation.machine(purpose).joined(TakeKind::TranslateSelection, phase);
        let status = self.dictation.status();
        let just_started = status.kind == TakeKind::Dictation
            && matches!(status.phase, DictationPhase::Listening { started_at, .. }
                if Duration::from_millis(now_ms().saturating_sub(started_at)) < self.config.lone_key_times.shortcut);
        tracing::info!(purpose = purpose.as_str(), ?joined, just_started, "the second key of a selection's translation joined the trigger key");
        match joined {
            Joined::Start => {
                self.activation.machine(purpose).spend();
                self.start_take(TakeKind::TranslateSelection, purpose, EdgeSource::Hotkey)
            }
            Joined::Ignored => Ok(()),
            Joined::Pending => self.dictation.check_ai(TakeKind::TranslateSelection).map_err(CoreError::from),
            Joined::Run if just_started => {
                self.activation.decide();
                self.activation.machine(purpose).spend();
                self.drop_shortcut(EdgeSource::Hotkey.as_str())?;
                self.start_take(TakeKind::TranslateSelection, purpose, EdgeSource::Hotkey)
            }
            Joined::Run => Ok(()),
        }
    }

    /// `SwitchTakeKind` (docs/dictation.md §39.4): the pill's choice of what the recording take is
    /// for. The key that started the take goes on driving it.
    fn switch_take_kind(&mut self, kind: TakeKind) -> Result<(), CoreError> {
        let held = if self.activation.machine_ref(self.driver()).is_held() { self.held_modifiers(self.driver()) } else { Vec::new() };
        self.retarget(kind, held).map_err(CoreError::from)
    }

    /// Turn the recording take into one of `kind`: its driver stays, and a question copies the
    /// selection (docs/dictation.md §19.1: at once, or once the key that is held is up).
    fn retarget(&mut self, kind: TakeKind, held: Vec<Modifier>) -> Result<(), DictationError> {
        let driver = self.driver();
        // Known before the status of the new kind goes out: the pill comes up with that kind.
        let waited = self.activation.decide();
        let effects = match self.dictation.retarget(kind, held) {
            Ok(effects) => effects,
            Err(e) => {
                if waited {
                    self.emit_dictation_status();
                }
                return Err(e);
            }
        };
        self.activation.driver = Some(driver);
        self.activation.disarm_capture();
        self.apply_dictation(effects);
        if kind == TakeKind::Ask && (self.dictation.selection_timing() == SelectionTiming::AtPress || !self.activation.machine_ref(driver).is_held()) {
            self.dictation.capture_selection();
        }
        Ok(())
    }

    /// The modifiers of `purpose`'s chord.
    fn chord_modifiers(&self, purpose: TakeKind) -> Vec<Modifier> {
        let chord = match purpose {
            TakeKind::Dictation => Some(self.settings.hotkey.as_str()),
            TakeKind::Edit => self.settings.edit_hotkey.as_deref(),
            TakeKind::Home => self.settings.home_hotkey.as_deref(),
            TakeKind::Translate => self.settings.translate_hotkey.as_deref(),
            TakeKind::Ask => self.settings.ask_hotkey.as_deref(),
            TakeKind::TranslateSelection => self.settings.translate_selection_hotkey.as_deref(),
        };
        chord.and_then(|text| crate::Hotkey::parse(text).ok()).map(|chord| chord.modifiers).unwrap_or_default()
    }

    /// The modifiers `purpose`'s held key may have down: its chord's and, for the dictation key,
    /// the lone key's — the edges do not say which of the two it is.
    fn held_modifiers(&self, purpose: TakeKind) -> Vec<Modifier> {
        let mut held = self.chord_modifiers(purpose);
        if purpose == TakeKind::Dictation
            && let Some(solo) = self.settings.solo_key.and_then(solo_modifier)
            && !held.contains(&solo)
        {
            held.push(solo);
        }
        held
    }

    /// The modifiers that are down while `kind`'s second key is held next to the lone key: a copy of
    /// the selection lets them go first (docs/dictation.md §19.1).
    fn second_key_modifiers(&self, kind: TakeKind) -> Vec<Modifier> {
        let combo = match kind {
            TakeKind::Translate => self.settings.translate_combo,
            TakeKind::Ask => self.settings.ask_combo,
            TakeKind::TranslateSelection => self.settings.translate_selection_combo,
            TakeKind::Dictation | TakeKind::Edit | TakeKind::Home => None,
        };
        self.settings.solo_key.and_then(solo_modifier).into_iter().chain(combo.and_then(combo_modifier)).collect()
    }

    /// The copy side of an edge of the key that drives a voice edit or a question (docs/
    /// dictation.md §19, §39.3): with `AfterKeyUp` the copy waits until the key is up — a release
    /// arms a `release_grace_ms` timer, a press inside the window (auto-repeat) disarms it.
    /// Nothing to do at the press (or for a CLI edge) otherwise: the take copied when it started.
    fn selection_key_edge(&mut self, edge: Edge, purpose: TakeKind) {
        if purpose != self.driver() {
            return;
        }
        let status = self.dictation.status();
        let running = matches!(status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. });
        if !status.kind.reads_selection() || !running {
            self.activation.disarm_capture();
            return;
        }
        if edge.source == EdgeSource::Cli || self.dictation.selection_timing() == SelectionTiming::AtPress {
            return;
        }
        self.activation.disarm_capture();
        if edge.pressed {
            return;
        }
        let session = status.session;
        let wait = Duration::from_millis(u64::from(self.activation.edit.config().release_grace_ms) + 1);
        let tx = self.act_tx.clone();
        self.activation.capture = Some(tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let _ = tx.send(ActivationTimer::CaptureKeyUp { session }).await;
        }));
    }

    fn set_activation(&mut self, activation: Activation, hold_threshold_ms: u32, extra_recording_ms: u32) -> Result<(), CoreError> {
        if hold_threshold_ms > MAX_ACTIVATION_MS || extra_recording_ms > MAX_ACTIVATION_MS {
            return Err(CoreError::Invalid(format!("activation: 时长不能超过 {MAX_ACTIVATION_MS}")));
        }
        self.settings.activation = activation;
        self.settings.hold_threshold_ms = hold_threshold_ms;
        self.settings.extra_recording_ms = extra_recording_ms;
        self.follow_activation_settings()
    }

    /// Save the settings, and the machines follow how they drive a take.
    fn follow_activation_settings(&mut self) -> Result<(), CoreError> {
        self.save_settings()?;
        self.forget_solo_press();
        let config = ActivationConfig::from(&self.settings);
        for purpose in TakeKind::ALL {
            self.activation.machine(purpose).set_config(config);
        }
        if self.activation.locked {
            self.activation.locked = false;
            self.emit_dictation_status();
        }
        Ok(())
    }

    /// Run the intents of `purpose`'s machine against the engine: a start is a take of the key's
    /// kind, or of the kind a second key gave it, and the key drives it from then on; a failed
    /// start rolls that machine back. `source` is where the edge came from (a take that works on
    /// the selection copies with the key's modifiers released, §19).
    fn apply_intents(&mut self, intents: Vec<Intent>, purpose: TakeKind, source: EdgeSource) -> Result<(), CoreError> {
        for intent in intents {
            match intent {
                Intent::Start => self.start_take(purpose, purpose, source)?,
                Intent::StartAs(kind) => self.start_take(kind, purpose, source)?,
                Intent::Stop => self.dictation_stop(source.as_str())?,
                Intent::Cancel => self.dictation_cancel(source.as_str())?,
                Intent::Lock => {
                    if !self.activation.locked {
                        self.activation.locked = true;
                        tracing::info!(session = self.dictation.status().session, "dictation locked");
                        self.emit_dictation_status();
                    }
                }
                Intent::Ignore => {}
            }
        }
        Ok(())
    }

    /// Start a take of `kind` that `driver`'s key drives.
    fn start_take(&mut self, kind: TakeKind, driver: TakeKind, source: EdgeSource) -> Result<(), CoreError> {
        // Known before the first status goes out: the machines follow it, and so does the pill.
        let before = self.activation.driver.replace(driver);
        let lone = driver == TakeKind::Dictation && source == EdgeSource::Hotkey && self.settings.solo_key.is_some();
        if lone && kind == TakeKind::Dictation && self.activation.machine_ref(driver).is_held() {
            self.await_decision();
        }
        let started = match kind {
            TakeKind::Dictation => self.dictation_start(),
            TakeKind::Edit | TakeKind::Ask | TakeKind::TranslateSelection => self.selection_take_start(kind, driver, source),
            TakeKind::Home => self.home_start(),
            TakeKind::Translate => self.translate_start(),
        };
        if started.is_ok() {
            self.log_take("started", source.as_str());
        } else {
            self.activation.driver = before;
            self.activation.decide();
            self.activation.machine(driver).on_start_failed();
        }
        started
    }

    /// Re-emit the engine's current status (with the lock flag stamped on).
    fn emit_dictation_status(&mut self) {
        let status = self.dictation.status().clone();
        self.apply_dictation(vec![Effect::Status(Box::new(status))]);
    }

    /// (Re)arm the grace timer for the earliest deadline of the machines, if any.
    fn arm_grace(&mut self) {
        if let Some(t) = self.activation.grace.take() {
            t.abort();
        }
        let Some(deadline) = TakeKind::ALL.into_iter().filter_map(|purpose| self.activation.machine_ref(purpose).deadline_ms()).min() else { return };
        // `+ 1`: the poll must see `now >= deadline` on its own clock read.
        let wait = Duration::from_millis(deadline.saturating_sub(now_ms()) + 1);
        let tx = self.act_tx.clone();
        self.activation.grace = Some(tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let _ = tx.send(ActivationTimer::Grace).await;
        }));
    }

    fn on_activation_timer(&mut self, timer: ActivationTimer) {
        let result = match timer {
            ActivationTimer::Grace => {
                self.activation.grace = None;
                let mut result = Ok(());
                for purpose in TakeKind::ALL {
                    // A key that does not drive the take: its release resolves to nothing.
                    let phase = self.phase_seen_by(purpose);
                    let intents = self.activation.machine(purpose).poll(now_ms(), phase);
                    if let Err(e) = self.apply_intents(intents, purpose, EdgeSource::Hotkey) {
                        result = Err(e);
                    }
                }
                self.arm_grace();
                result
            }
            ActivationTimer::Decided { since } => {
                if self.activation.undecided.as_ref().is_some_and(|undecided| undecided.since == since) {
                    self.decide();
                }
                Ok(())
            }
            ActivationTimer::CaptureKeyUp { session } => {
                self.activation.capture = None;
                if self.dictation.status().session == session {
                    self.dictation.capture_selection();
                }
                Ok(())
            }
            ActivationTimer::ExtraOver { session } => {
                let Some(by) = self.activation.deferred_stop.as_ref().filter(|d| d.session == session).map(|d| d.by) else { return };
                self.activation.take_deferred();
                self.stop_now(by).and_then(|()| {
                    // The run may have ended by itself inside the window (auto-stop, device error):
                    // the stop was then a no-op and a press remembered meanwhile must still fire.
                    let mut result = Ok(());
                    for purpose in TakeKind::ALL {
                        let phase = self.phase_seen_by(purpose);
                        let intents = self.activation.machine(purpose).on_phase(phase);
                        if let Err(e) = self.apply_intents(intents, purpose, EdgeSource::Hotkey) {
                            result = Err(e);
                        }
                    }
                    result
                })
            }
        };
        if let Err(e) = result {
            tracing::warn!(error = %logged::core(&e), "activation intent failed");
            self.emit(CoreEvent::Error(e.to_string()));
        }
    }

    // ---------------- local model library ----------------

    /// The library as the UI sees it: `active` marks the model the settings select in local mode.
    fn models_view(&self) -> Vec<ModelState> {
        let active = self.resolved_engines().is_local().then(|| Self::selected_local_model(&self.settings.engines));
        self.library
            .iter()
            .cloned()
            .map(|mut m| {
                m.active = active.as_deref() == Some(m.id.as_str());
                m
            })
            .collect()
    }

    fn emit_models(&self) {
        self.emit(CoreEvent::Models(self.models_view()));
    }

    /// Re-read the library from disk and tell the UI. Running downloads keep their progress state
    /// and a failure keeps its reason (the disk only says "not installed" for both); the engines are
    /// re-resolved too, since `local_ready` may have changed.
    fn rescan_models(&mut self) {
        let Some(manager) = &self.models else { return };
        let mut library = manager.scan();
        crate::model_terms::fill(&mut library, &self.config.data_dir);
        for m in &mut library {
            let Some(current) = self.library.iter().find(|c| c.id == m.id) else { continue };
            let in_flight = self.downloads.contains_key(&m.id);
            let failed = matches!(current.state, ModelInstallState::Failed { .. } | ModelInstallState::ImportIncomplete { .. })
                && m.state == ModelInstallState::NotInstalled;
            if in_flight || failed {
                m.state = current.state.clone();
            }
        }
        self.library = library;
        self.reconfigure_engines();
        self.emit_models();
    }

    fn set_model_state(&mut self, id: &str, state: ModelInstallState) {
        if let Some(m) = self.library.iter_mut().find(|m| m.id == id) {
            m.state = state;
        }
        self.emit_models();
    }

    fn model_entry(&self, id: &str) -> Result<&ModelState, CoreError> {
        if self.models.is_none() {
            return Err(CoreError::Invalid("models: 本地模型不可用".into()));
        }
        self.library.iter().find(|m| m.id == id).ok_or_else(|| CoreError::Invalid(format!("models: 目录中没有 {id}")))
    }

    fn model_download(&mut self, id: &str) -> Result<(), CoreError> {
        let entry = self.model_entry(id)?;
        if self.moves.is_running() {
            return Err(CoreError::Invalid(models_move::MOVING.into()));
        }
        if entry.state.is_installed() {
            return Err(CoreError::Invalid(format!("models: {id} 已安装")));
        }
        if self.downloads.contains_key(id) {
            return Err(CoreError::Invalid(format!("models: {id} 正在下载")));
        }
        refuse_unagreed_terms(entry)?;
        let Some(manager) = self.models.clone() else { return Err(CoreError::Invalid("models: 本地模型不可用".into())) };
        let cancel = CancelToken::new();
        let total = entry.size_bytes;
        let tx = self.model_tx.clone();
        let task_id = id.to_owned();
        let task_cancel = cancel.clone();
        let task = tokio::spawn(async move {
            let id = task_id;
            // Progress throttle: a `Downloading` report goes through when ≥ 250 ms or ≥ 1 MiB have
            // passed since the last one; state changes (`Verifying`) always go through.
            let last = Arc::new(parking_lot::Mutex::new((Instant::now() - MODEL_PROGRESS_INTERVAL, 0u64)));
            let sink_tx = tx.clone();
            let sink_id = id.clone();
            let progress: crate::models::ProgressSink = Arc::new(move |state: ModelInstallState| {
                if let ModelInstallState::Downloading { received, .. } = &state {
                    let mut last = last.lock();
                    let now = Instant::now();
                    if now.duration_since(last.0) < MODEL_PROGRESS_INTERVAL && received.saturating_sub(last.1) < MODEL_PROGRESS_BYTES {
                        return;
                    }
                    *last = (now, *received);
                }
                let _ = sink_tx.try_send(ModelProgress::State { id: sink_id.clone(), state });
            });
            let result = manager.download(&id, progress, task_cancel.clone()).await;
            let _ = tx.send(ModelProgress::Finished { id, result, cancelled: task_cancel.is_cancelled() }).await;
        });
        self.downloads.insert(id.to_owned(), Download { cancel, task });
        tracing::info!(model = id, "model download started");
        self.set_model_state(id, ModelInstallState::Downloading { received: 0, total, file: String::new() });
        Ok(())
    }

    fn model_cancel(&mut self, id: &str) -> Result<(), CoreError> {
        self.model_entry(id)?;
        let Some(download) = self.downloads.get(id) else { return Err(CoreError::Invalid(format!("models: {id} 没有在下载"))) };
        download.cancel.cancel();
        tracing::info!(model = id, "model download cancel requested");
        Ok(())
    }

    /// `ModelImport`: check the files a person put into the model's directory on a task, as a
    /// download runs (nothing else may start on the model meanwhile).
    fn model_import(&mut self, id: &str) -> Result<(), CoreError> {
        let entry = self.model_entry(id)?;
        if self.moves.is_running() {
            return Err(CoreError::Invalid(models_move::MOVING.into()));
        }
        if entry.state.is_installed() {
            return Err(CoreError::Invalid(format!("models: {id} 已安装")));
        }
        if self.downloads.contains_key(id) {
            return Err(CoreError::Invalid(format!("models: {id} 正在下载")));
        }
        refuse_unagreed_terms(entry)?;
        let Some(manager) = self.models.clone() else { return Err(CoreError::Invalid("models: 本地模型不可用".into())) };
        let tx = self.model_tx.clone();
        let task_id = id.to_owned();
        let task = tokio::spawn(async move {
            let progress_tx = tx.clone();
            let progress_id = task_id.clone();
            let progress: crate::models::ProgressSink = Arc::new(move |state: ModelInstallState| {
                let _ = progress_tx.try_send(ModelProgress::State { id: progress_id.clone(), state });
            });
            let result = manager.import(&task_id, progress).await;
            let _ = tx.send(ModelProgress::Imported { id: task_id, result }).await;
        });
        self.downloads.insert(id.to_owned(), Download { cancel: CancelToken::new(), task });
        tracing::info!(model = id, "model import started");
        self.set_model_state(id, ModelInstallState::Verifying);
        Ok(())
    }

    /// `ModelTermsAccept` (docs/dictation.md §10.10): record the agreement for this computer, then
    /// scan the library again, which publishes the engines and the library with it.
    fn model_terms_accept(&mut self, id: &str) -> Result<(), CoreError> {
        let entry = self.model_entry(id)?;
        let Some(terms) = entry.terms else { return Err(CoreError::Invalid(format!("models: {id} 没有使用条款"))) };
        crate::model_terms::accept(&self.config.data_dir, terms.kind, now_ms() / 1000).map_err(|e| {
            tracing::warn!(model = id, terms = terms.kind.key(), error = %e, "the agreement to a model's terms could not be saved");
            CoreError::Invalid(format!("models: 无法保存同意记录：{e}"))
        })?;
        tracing::info!(model = id, terms = terms.kind.key(), "a model's terms agreed to");
        self.rescan_models();
        Ok(())
    }

    fn model_remove(&mut self, id: &str) -> Result<(), CoreError> {
        self.model_entry(id)?;
        if self.moves.is_running() {
            return Err(CoreError::Invalid(models_move::MOVING.into()));
        }
        if self.downloads.contains_key(id) {
            return Err(CoreError::Invalid(format!("models: {id} 正在下载，先取消")));
        }
        let Some(manager) = &self.models else { return Err(CoreError::Invalid("models: 本地模型不可用".into())) };
        manager.remove(id).map_err(|e| CoreError::Invalid(format!("models: {e}")))?;
        tracing::info!(model = id, "model removed");
        // A remembered failure goes with the directory.
        if let Some(m) = self.library.iter_mut().find(|m| m.id == id) {
            m.state = ModelInstallState::NotInstalled;
        }
        self.rescan_models();
        Ok(())
    }

    fn on_model_progress(&mut self, progress: ModelProgress) {
        match progress {
            ModelProgress::State { id, state } => {
                if self.downloads.contains_key(&id) {
                    self.set_model_state(&id, state);
                }
            }
            ModelProgress::Finished { id, result, cancelled } => {
                if let Some(d) = self.downloads.remove(&id) {
                    d.task.abort();
                }
                // The disk is the truth after a finished download (`Installed` comes from the
                // manifest the store just wrote); only a failure carries information the disk
                // does not have, its reason.
                let state = match result {
                    Ok(state) => {
                        tracing::info!(model = %id, "model installed");
                        state
                    }
                    Err(e) if cancelled => {
                        tracing::info!(model = %id, reason = %e, "model download cancelled");
                        ModelInstallState::NotInstalled
                    }
                    Err(e) => {
                        tracing::warn!(model = %id, error = %e, "model download failed");
                        ModelInstallState::Failed { message: e.message, package: e.package }
                    }
                };
                if let Some(m) = self.library.iter_mut().find(|m| m.id == id) {
                    m.state = state;
                }
                self.rescan_models();
            }
            ModelProgress::Imported { id, result } => {
                if let Some(d) = self.downloads.remove(&id) {
                    d.task.abort();
                }
                let state = match result {
                    Ok(state) => {
                        tracing::info!(model = %id, "model imported");
                        state
                    }
                    Err(crate::models::ModelImportError::Incomplete { missing, mismatched }) => ModelInstallState::ImportIncomplete { missing, mismatched },
                    Err(crate::models::ModelImportError::Package(e)) => {
                        tracing::warn!(model = %id, error = %e, "model import failed: the package cannot be used");
                        ModelInstallState::Failed { message: e.message, package: e.package }
                    }
                    Err(crate::models::ModelImportError::Failed(message)) => {
                        tracing::warn!(model = %id, error = %message, "model import failed");
                        ModelInstallState::Failed { message, package: None }
                    }
                };
                if let Some(m) = self.library.iter_mut().find(|m| m.id == id) {
                    m.state = state;
                }
                self.rescan_models();
            }
            ModelProgress::Moving { moved, total } => self.on_models_moving(moved, total),
            ModelProgress::Moved { result, cancelled } => self.on_models_moved(result, cancelled),
        }
    }

    fn set_provider_key(&mut self, provider: ProviderId, kind: ServiceKind, value: Option<String>) -> Result<(), CoreError> {
        let Some(entry) = key_entry(provider, kind) else {
            return Err(CoreError::Invalid(format!("{}: 此服务商不需要密钥", provider.as_str())));
        };
        let value = value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        // A credential of several fields: the form's fields over the stored ones (docs/dictation.md §3.15).
        let value = match value {
            Some(draft) => Some(
                crate::providers::merge_credentials(provider, self.user_secrets.get(provider, kind), &draft)
                    .map_err(|e| CoreError::Invalid(format!("{}: {e}", provider.as_str())))?,
            ),
            None => None,
        };
        match &value {
            Some(v) => self.secrets.set(entry, v.as_bytes())?,
            None => self.secrets.delete(entry)?,
        }
        self.user_secrets.set_entry(entry, value);
        tracing::info!(secret = entry, "provider key updated");
        // Another key may be another account, with its own quota (docs/dictation.md §3.5) and its
        // own models (§3.3).
        self.dictation.quota().clear_provider(provider);
        self.model_lists.forget(provider);
        self.reconfigure_engines();
        Ok(())
    }

    /// `ProbeProvider`: resolve the endpoint and key the form would use (the draft over the saved
    /// values over the preset; the built-in service with its own key only), then list the models on
    /// a task and answer with `ProviderProbe`. Problems found before any request (no URL, no key,
    /// no such service, no probe on this shell) are answered at once.
    fn probe_provider(
        &mut self,
        provider: ProviderId,
        kind: ServiceKind,
        base_url: Option<String>,
        key: Option<String>,
        model: Option<String>,
    ) -> Result<(), CoreError> {
        let refused = |reason| {
            let report = ProbeReport { provider, kind, outcome: ProbeOutcome::Failed { reason, status: None, detail: None } };
            log_probe(&report);
            report
        };
        let (url, key) = match self.probe_target(provider, kind, base_url, key) {
            Ok(target) => target,
            Err(reason) => {
                self.emit(CoreEvent::ProviderProbe(refused(reason)));
                return Ok(());
            }
        };
        let Some(probe) = self.service_probe.clone() else {
            self.emit(CoreEvent::ProviderProbe(refused(ProbeFailure::Unsupported)));
            return Ok(());
        };
        if !provider.spec().lists_models {
            self.check_credentials(provider, kind, url, key, model, probe);
            return Ok(());
        }
        // The built-in service runs only the build's models; its count is theirs.
        let offered = (provider == ProviderId::Builtin).then(|| self.built_in.models(kind));
        // A test with the saved values also refreshes the selects' list (docs/dictation.md §3.3).
        let saved = !matches!(provider, ProviderId::Builtin | ProviderId::Local)
            && self.probe_target(provider, kind, None, None).is_ok_and(|target| target == (url.clone(), key.clone()));
        let lists = saved.then(|| (self.listed_tx.clone(), self.model_lists.epoch));
        let evt = self.evt.clone();
        tokio::spawn(async move {
            let started = Instant::now();
            let models = probe.list_models(&url, key.as_deref()).await.map(|ids| {
                let mut models = usable_models(provider, kind, &url, ids);
                if let Some(offered) = &offered {
                    models.retain(|m| offered.contains(&m.as_str()));
                }
                models
            });
            let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            if let Some((tx, epoch)) = lists {
                let _ = tx.send(listing::Listed { provider, kind, url, epoch, refresh: false, models: models.clone() }).await;
            }
            let outcome = match models {
                Ok(models) => ProbeOutcome::Ok { models, latency_ms },
                Err(ProbeError { reason, status, detail }) => ProbeOutcome::Failed { reason, status, detail },
            };
            let report = ProbeReport { provider, kind, outcome };
            log_probe(&report);
            if evt.send(CoreEvent::ProviderProbe(report)).is_err() {
                tracing::debug!("provider probe answered after the UI went away");
            }
        });
        Ok(())
    }

    /// 测试连接 of a vendor that lists no models (docs/dictation.md §3.15): its credential checked
    /// with the form's model (else the saved one, else the default), answered with the suggested
    /// models as they are. Nothing goes into the selects' lists.
    fn check_credentials(
        &self,
        provider: ProviderId,
        kind: ServiceKind,
        url: String,
        key: Option<String>,
        model: Option<String>,
        probe: Arc<dyn crate::dictation::ServiceProbe>,
    ) {
        let presets: Vec<String> = provider.spec().service(kind).map(|p| p.models.iter().map(|m| (*m).to_owned()).collect()).unwrap_or_default();
        let model = model
            .map(|m| m.trim().to_owned())
            .filter(|m| !m.is_empty())
            .or_else(|| self.settings.engines.provider(provider).model(kind).map(str::to_owned))
            .or_else(|| presets.first().cloned())
            .unwrap_or_default();
        let evt = self.evt.clone();
        tokio::spawn(async move {
            let started = Instant::now();
            let checked = probe.check_credentials(provider, &url, key.as_deref(), &model).await;
            let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let outcome = match checked {
                Ok(()) => ProbeOutcome::Ok { models: presets, latency_ms },
                Err(ProbeError { reason, status, detail }) => ProbeOutcome::Failed { reason, status, detail },
            };
            let report = ProbeReport { provider, kind, outcome };
            log_probe(&report);
            if evt.send(CoreEvent::ProviderProbe(report)).is_err() {
                tracing::debug!("provider probe answered after the UI went away");
            }
        });
    }

    /// The `(base URL, key)` a probe of `provider`'s `kind` service sends to: for a credential of
    /// several fields the form's fields merged over the stored ones, as saving them would.
    fn probe_target(
        &self,
        provider: ProviderId,
        kind: ServiceKind,
        base_url: Option<String>,
        key: Option<String>,
    ) -> Result<(String, Option<String>), ProbeFailure> {
        let spec = provider.spec();
        let Some(preset) = spec.service(kind).filter(|_| provider != ProviderId::Local) else { return Err(ProbeFailure::Unsupported) };
        if provider == ProviderId::Builtin {
            let (url, key) = match kind {
                ServiceKind::Asr => (self.built_in.asr_url, self.built_in.asr_token),
                ServiceKind::Llm => (self.built_in.refine_url, self.built_in.refine_api_key),
            };
            return url.map(|u| (u.to_owned(), key.map(str::to_owned))).ok_or(ProbeFailure::Unsupported);
        }
        let draft = |v: Option<String>| v.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let saved = self.settings.engines.provider(provider);
        let url = draft(base_url)
            .or_else(|| saved.url(kind).map(str::to_owned))
            .or_else(|| (!preset.base_url.is_empty()).then(|| preset.base_url.to_owned()))
            .ok_or(ProbeFailure::InvalidUrl)?;
        check_http_url(&url).map_err(|_| ProbeFailure::InvalidUrl)?;
        let stored = self.user_secrets.get(provider, kind);
        let key = match draft(key) {
            Some(typed) => Some(crate::providers::merge_credentials(provider, stored, &typed).map_err(|_| ProbeFailure::KeyMissing)?),
            None => stored.map(str::to_owned),
        };
        if spec.key == crate::providers::KeyPolicy::Required && key.is_none() {
            return Err(ProbeFailure::KeyMissing);
        }
        Ok((url, key))
    }

    fn emit_history(&self) {
        let total = u32::try_from(self.history.total()).unwrap_or(u32::MAX);
        self.emit(CoreEvent::History { recent: self.history.recent(crate::history::RECENT_ENTRIES), total });
    }

    // ---------------- dictionary and rules (docs/dictation.md §16) ----------------

    /// The engine's next runs take the new lists; the running one keeps its snapshot.
    /// Compile before publishing either list: emit also updates the local speech service.
    fn recompile_vocabulary(&mut self) {
        let vocabulary = self.dictionary.compile(self.rules.rules());
        tracing::debug!(?vocabulary, "vocabulary recompiled");
        self.dictation.set_vocabulary(Arc::new(vocabulary));
    }

    /// Whether anything can go out as the glossary, from the dictionary and the scenes; the status
    /// says it when that changes (docs/dictation.md §30.6).
    fn refresh_glossary_empty(&mut self) {
        let empty = no_glossary(&self.dictionary, self.scenes.scenes());
        if empty != self.glossary_empty {
            self.glossary_empty = empty;
            self.emit(CoreEvent::Engines(self.engine_status()));
        }
    }

    fn recording_books(&self) -> Option<crate::vocabulary::RecordingProfile> {
        let status = self.dictation.status();
        if matches!(status.phase, DictationPhase::Idle) || status.phase.is_terminal() {
            return None;
        }
        Some(crate::vocabulary::RecordingProfile {
            session: status.session,
            id: self.dictation.take_dictionary_id().unwrap_or_default(),
            additional_ids: self.dictation.take_additional_ids().to_vec(),
        })
    }

    fn announce_scene_dictionaries(&mut self) {
        let Some(library) = self.dictionary.library() else { return };
        let Some(current) = self.recording_books() else {
            self.announced_books = None;
            return;
        };
        if self.announced_books.as_ref() == Some(&current) {
            return;
        }
        if (current.id != library.active_id || current.additional_ids != library.additional_ids)
            || self.announced_books.as_ref().is_some_and(|previous| previous.session == current.session)
        {
            self.emit_dictionary();
        }
    }

    fn emit_dictionary(&mut self) {
        let entries = self.dictionary.entries().to_vec();
        if let Some(mut catalog) = self.dictionary.catalog() {
            catalog.recording = self.recording_books();
            self.announced_books.clone_from(&catalog.recording);
            self.emit(CoreEvent::DictionaryProfiled(entries, catalog));
        } else {
            self.emit(CoreEvent::Dictionary(entries));
        }
    }

    fn dictionary_replaced(&mut self, old: Option<Uuid>) {
        if self.dictionary.profile_id() != old {
            let (ignored, notice) = crate::vocabulary::IgnoreStore::open(&self.dictionary.learning_dir(&self.config.data_dir));
            self.ignored = ignored;
            self.suggestion_undos = Default::default();
            self.suggestion_batches = Default::default();
            self.reset_learn_selection();
            self.emit(CoreEvent::VocabularyIgnored(self.ignored.list().to_vec()));
            if let Some(message) = notice {
                self.emit(CoreEvent::Error(message));
            }
        }
        self.publish_dictionary();
    }

    fn publish_dictionary(&mut self) {
        self.recompile_vocabulary();
        self.emit_dictionary();
        self.refresh_glossary_empty();
    }

    /// After a dictionary command: on success tell the UI and recompile; a refusal changed nothing.
    fn dictionary_changed(&mut self, result: Result<(), crate::vocabulary::VocabularyError>) -> Result<(), CoreError> {
        result?;
        self.publish_dictionary();
        Ok(())
    }

    /// After a rule command: on success tell the UI and recompile; a refusal changed nothing.
    fn rules_changed(&mut self, result: Result<(), crate::vocabulary::VocabularyError>) -> Result<(), CoreError> {
        result?;
        self.recompile_vocabulary();
        self.emit(CoreEvent::Rules(self.rules.rules().to_vec()));
        Ok(())
    }

    // A suggestion can remain on screen while a switch is in flight. Never infer its
    // destination from the current page once it has crossed the command queue.
    fn same_dictionary_as(&self, id: Uuid, source: Option<Uuid>) -> bool {
        match self.history.get(id) {
            Ok(Some(entry)) => entry.dictionary_id.unwrap_or_default() == source.unwrap_or_default(),
            // Legacy single-book callers may add a word from an entry removed since the read.
            Ok(None) => source.is_none() && self.dictionary.library().is_none(),
            Err(_) => false,
        }
    }

    /// 加入词典 on a learning suggestion (docs/dictation.md §16.10): on success the new list goes
    /// out and the accept is remembered for 撤销.
    fn accept_suggestion(
        &mut self,
        pick: &crate::vocabulary::SuggestionPick,
        destination: Option<crate::vocabulary::DictionaryTarget>,
    ) -> crate::vocabulary::AcceptOutcome {
        use crate::vocabulary::AcceptOutcome;
        if !self.same_dictionary_as(pick.history_id, self.dictionary.profile_id()) {
            return AcceptOutcome::Refused { refusal: crate::vocabulary::Refusal::Failed { message: "profile_stale".into() } };
        }
        match crate::vocabulary::accept_to(&mut self.dictionary, self.rules.rules(), pick, destination, now_ms()) {
            Ok(accepted) => {
                let undo = self.suggestion_undos.push(accepted);
                self.publish_dictionary();
                AcceptOutcome::Accepted { undo }
            }
            Err(refusal) => AcceptOutcome::Refused { refusal },
        }
    }

    /// 撤销 of an accepted suggestion: once, and only while the entry is as the accept left it.
    fn undo_suggestion(&mut self, id: Uuid) -> crate::vocabulary::UndoOutcome {
        use crate::vocabulary::UndoOutcome;
        let Some(accepted) = self.suggestion_undos.take(id) else { return UndoOutcome::Expired };
        let outcome = crate::vocabulary::undo(&mut self.dictionary, &accepted);
        if outcome == UndoOutcome::Undone {
            self.publish_dictionary();
        }
        outcome
    }

    /// After 忽略 / 取消忽略: on success tell the UI; a refusal changed nothing.
    fn ignored_changed(&mut self, result: Result<(), crate::vocabulary::VocabularyError>) -> Result<(), CoreError> {
        result?;
        self.emit(CoreEvent::VocabularyIgnored(self.ignored.list().to_vec()));
        Ok(())
    }

    /// A batch 加入词典 (docs/dictation.md §16.10): one write and one new list for the whole batch,
    /// remembered for 撤销 when anything went in.
    fn accept_suggestions(
        &mut self,
        picks: &[crate::vocabulary::SuggestionPick],
        source: Option<Uuid>,
        destination: Option<crate::vocabulary::DictionaryTarget>,
    ) -> crate::vocabulary::BatchAcceptOutcome {
        use crate::vocabulary::{Batch, BatchAcceptOutcome};
        if picks.iter().any(|p| !self.same_dictionary_as(p.history_id, source)) {
            return BatchAcceptOutcome {
                items: picks
                    .iter()
                    .map(|_| crate::vocabulary::BatchItem::Refused { refusal: crate::vocabulary::Refusal::Failed { message: "profile_stale".into() } })
                    .collect(),
                undo: None,
            };
        }
        let batch = crate::vocabulary::accept_batch_to(&mut self.dictionary, self.rules.rules(), picks, destination, now_ms());
        if batch.changes.is_empty() {
            return BatchAcceptOutcome { items: batch.items, undo: None };
        }
        let undo = self.suggestion_batches.push(Batch::Accepted(batch.changes));
        self.publish_dictionary();
        BatchAcceptOutcome { items: batch.items, undo: Some(undo) }
    }

    /// A batch 忽略: one write and one new ignored list, remembered for 撤销.
    fn ignore_suggestions(&mut self, pairs: &[crate::vocabulary::SuggestionPair]) -> crate::vocabulary::BatchIgnoreOutcome {
        use crate::vocabulary::{Batch, BatchIgnoreOutcome};
        match self.ignored.add_batch(pairs, now_ms()) {
            Ok(batch) => {
                if batch.added > 0 {
                    self.emit(CoreEvent::VocabularyIgnored(self.ignored.list().to_vec()));
                }
                BatchIgnoreOutcome::Ignored { undo: self.suggestion_batches.push(Batch::Ignored(batch)) }
            }
            Err(e) => BatchIgnoreOutcome::Failed { message: e.to_string() },
        }
    }

    /// 撤销 of a batch: once; a batch 加入词典 only while its entries are as it left it.
    fn undo_suggestions(&mut self, id: Uuid) -> crate::vocabulary::BatchUndoOutcome {
        use crate::vocabulary::{Batch, BatchUndoOutcome};
        match self.suggestion_batches.take(id) {
            None => BatchUndoOutcome::Expired,
            Some(Batch::Accepted(changes)) => {
                let outcome = crate::vocabulary::undo_batch(&mut self.dictionary, &changes);
                if outcome == BatchUndoOutcome::Undone && !changes.is_empty() {
                    self.publish_dictionary();
                }
                outcome
            }
            Some(Batch::Ignored(batch)) => match self.ignored.remove_batch(&batch) {
                Ok(Some(changed)) => {
                    if changed {
                        self.emit(CoreEvent::VocabularyIgnored(self.ignored.list().to_vec()));
                    }
                    BatchUndoOutcome::Undone
                }
                // Too old for the ignored list's journal ([`crate::vocabulary::IgnoreStore`]).
                Ok(None) => BatchUndoOutcome::Expired,
                Err(e) => BatchUndoOutcome::Failed { message: e.to_string() },
            },
        }
    }

    // ---------------- scenes (docs/dictation.md §18) ----------------

    /// After a scene command: on success tell the UI and hand the engine the new list (the running
    /// take keeps its snapshot); a refusal changed nothing.
    fn scenes_changed(&mut self, result: Result<(), crate::scenes::SceneError>) -> Result<(), CoreError> {
        result?;
        self.reset_learn_selection();
        let scenes = self.scenes.scenes().to_vec();
        self.dictation.set_scenes(Arc::new(scenes.clone()));
        self.emit(CoreEvent::Scenes(scenes));
        // §30.6: a built-in scene switched on or off may bring its term pack or take it away.
        self.refresh_glossary_empty();
        // §3.19: a scene may ask for the clean-up by itself.
        self.check_refine_retired();
        self.check_refine_closing();
        Ok(())
    }

    // ---------------- presets (docs/dictation.md §21) ----------------

    /// After a preset command: on success tell the UI and hand the engine the new list (the running
    /// take keeps its snapshot); a refusal changed nothing.
    fn presets_changed(&mut self, result: Result<(), crate::presets::PresetError>) -> Result<(), CoreError> {
        result?;
        let presets = self.presets.presets().to_vec();
        self.dictation.set_presets(Arc::new(presets.clone()));
        self.emit(CoreEvent::Presets(presets));
        Ok(())
    }

    /// 试运行: `text` through the current clean-up with the trial's preset and the engines'
    /// language and output language (docs/dictation.md §21.7), its Chinese in the engines' script,
    /// on a task; the answer is [`CoreEvent::PresetTry`] with `id`. Nothing is saved, and no
    /// history entry is written.
    fn try_preset(&mut self, id: u64, trial: &PresetTrial, text: String) {
        let Some(refiner) = self.dictation.refiner() else {
            tracing::warn!(failure = "no_ai_service", "preset trial failed");
            self.emit(CoreEvent::PresetTry { id, outcome: PresetTryOutcome::Failed { reason: PRESET_TRY_UNCONFIGURED.to_owned() } });
            return;
        };
        let engines = self.resolved_engines();
        let hints = RefineHints {
            preset: trial.resolve(self.presets.presets()),
            language: engines.language.clone(),
            output_language: engines.output_language.clone(),
            ..RefineHints::default()
        };
        let script = engines.chinese_script;
        let evt = self.evt.clone();
        tokio::spawn(async move {
            let outcome = match refiner.refine(&text, &hints).await {
                Ok(out) => {
                    tracing::info!(latency_ms = out.latency_ms, "preset trial answered");
                    PresetTryOutcome::Ok {
                        text: crate::dictation::steps::refined_in_script(script, &hints, &out.text),
                        latency_ms: out.latency_ms,
                        model: out.model,
                    }
                }
                Err(e) => {
                    tracing::warn!(failure = %logged::failure(&e), "preset trial failed");
                    PresetTryOutcome::Failed { reason: e.to_string() }
                }
            };
            if evt.send(CoreEvent::PresetTry { id, outcome }).is_err() {
                tracing::debug!("preset trial answered after the UI went away");
            }
        });
    }

    fn apply_dictation(&mut self, effects: Vec<Effect>) {
        // Read before the effects run: a press remembered meanwhile may start the next take.
        let again = self.dictation.status().retake;
        for effect in effects {
            match effect {
                Effect::Status(status) => {
                    let mut status = *status;
                    self.follow_remote_take(&mut status);
                    // The lock lives in the runtime, and so does what the take is for; a phase that
                    // is not `Listening` ends both.
                    match &mut status.phase {
                        DictationPhase::Listening { locked, .. } => {
                            *locked = self.activation.locked;
                            status.undecided = self.activation.undecided.is_some();
                        }
                        _ => {
                            self.activation.locked = false;
                            self.activation.decide();
                        }
                    }
                    let hint = if self.activation.deferred_stop.is_some() { PhaseHint::Processing } else { PhaseHint::from(&status.phase) };
                    // docs/dictation.md §31: an import waits at its next segment while a take runs.
                    self.imports.set_busy(hint != PhaseHint::Idle);
                    let kind = status.kind;
                    // docs/dictation.md §28: 复制上一条结果 has the newest text, whatever the history.
                    if let Some(text) = crate::last_result::result_text(&status.phase) {
                        self.last_result = Some(text.to_owned());
                    }
                    self.follow_refine_notice(&status.phase);
                    let phase = status.phase.clone();
                    self.emit(CoreEvent::Dictation(status));
                    self.announce_scene_dictionaries();
                    // docs/dictation.md §35: after the phase, so the pill sees it idle first.
                    self.follow_learn_notice(&phase);
                    // docs/dictation.md §35.10: a new take is under way; the last one's follow ends. A
                    // home take types nothing into the field (§36.2): the follow goes on.
                    if kind != TakeKind::Home && !matches!(phase, DictationPhase::Idle) && !phase.is_terminal() {
                        self.end_edit_follow("a new take");
                    }
                    // A phone's text waits for the take to end (docs/dictation.md §20.6).
                    if hint == PhaseHint::Idle {
                        self.deliver_next_text();
                        self.activation.driver = None;
                    }
                    let driver = self.driver();
                    // A press remembered during processing starts once the phase is idle again. The
                    // machine of a key that does not drive the take sees `Processing` (docs/dictation.md
                    // §13).
                    for purpose in TakeKind::ALL {
                        let seen = if hint == PhaseHint::Idle || driver == purpose { hint } else { PhaseHint::Processing };
                        let intents = self.activation.machine(purpose).on_phase(seen);
                        if let Err(e) = self.apply_intents(intents, purpose, EdgeSource::Hotkey) {
                            tracing::warn!(error = %logged::core(&e), "pending activation start failed");
                            self.emit(CoreEvent::Error(e.to_string()));
                        }
                    }
                }
                Effect::Record(entry) => {
                    let mut entry = *entry;
                    // A phone's take is recorded as the phone's (docs/dictation.md §20.6).
                    if let Some(name) = self.remote_take_name() {
                        entry.origin = Some(crate::history::EntryOrigin { device: name, kind: crate::history::OriginKind::Take });
                    }
                    // docs/dictation.md §35.10: the field it was written to is followed once the
                    // entry is in the history; a control kept for it is released otherwise.
                    let followed = self.settings.engines.follow_edits.then(|| entry.clone());
                    // docs/dictation.md §40: counted whether or not the history keeps it.
                    if !again {
                        self.count_prompt_take(&entry);
                    }
                    let recorded = self.record_history(entry);
                    match followed {
                        Some(entry) if recorded => self.start_edit_follow(&entry),
                        Some(_) => self.dictation.drop_follow(),
                        None => {}
                    }
                }
                Effect::Keep(new) => self.keep_recording(*new),
                Effect::Kept { recording, status } => self.kept_status(recording, status),
            }
        }
    }

    /// The take knows the application in front of it (docs/dictation.md §18.12): have its icon
    /// fetched while it is there. Nothing here waits for the system.
    fn capture_app_icon(&self) {
        if let (Some(icons), Some(app)) = (&self.config.app_icons, self.dictation.take_app()) {
            icons.capture(&app.app_id, app.window);
        }
    }

    /// Keep `entry` in the history, unless history is off (docs/dictation.md §4); whether it went in.
    fn record_history(&mut self, entry: crate::history::HistoryEntry) -> bool {
        if !self.settings.history.enabled {
            return false;
        }
        match self.push_history(entry) {
            Ok(()) => true,
            Err(e) => {
                tracing::warn!(error = %e, "history append failed");
                self.emit(CoreEvent::Error(e.to_string()));
                false
            }
        }
    }

    /// Put `entry` into the history and say so.
    fn push_history(&mut self, entry: crate::history::HistoryEntry) -> Result<(), CoreError> {
        let keep = self.settings.history.keep as usize;
        self.history.push(entry, keep)?;
        self.emit_history();
        // A full history dropped its oldest entry: a recording of it goes too (§26).
        if self.history.total() >= keep {
            self.audio_follow_history();
        }
        Ok(())
    }

    // ---------------- pairing ----------------

    /// The pairing this device runs, if any.
    fn pairing_snapshot(&self) -> Option<Snapshot> {
        let now = Self::now();
        match &self.pairing {
            Pairing::None => None,
            Pairing::Initiator(i) => Some(i.snapshot(now)),
            Pairing::Responder(r) => Some(r.snapshot(now)),
        }
    }

    /// The state of the pairing this device runs, if any.
    fn pairing_state(&self) -> Option<PairingState> {
        self.pairing_snapshot().map(|s| s.state)
    }

    /// A finished pairing (trusted, expired, rejected, failed) is cleared before a new one starts:
    /// 再配一台, 重新开始 and a code typed over a failed one come straight from its end screen.
    async fn clear_finished_pairing(&mut self) -> Result<(), CoreError> {
        if self.pairing_state().is_some_and(PairingState::is_terminal) {
            self.reset_pairing().await?;
        }
        Ok(())
    }

    async fn start_pairing(&mut self) -> Result<(), CoreError> {
        self.clear_finished_pairing().await?;
        if !matches!(self.pairing, Pairing::None) {
            return Err(CoreError::Invalid("pairing: 已有配对正在进行，请先取消".into()));
        }
        self.require_relay()?;
        self.pairing_link = Some(LinkId::Relay);
        self.begin_initiator().await
    }

    /// Pairing runs on the relay, the only way there is (docs/pairing.md 「只走中继」).
    fn require_relay(&self) -> Result<(), CoreError> {
        if self.relay_connected() {
            return Ok(());
        }
        let failed = self.relay_status.last_failure.as_ref().map(|f| f.kind);
        let why = match self.relay_status.source {
            RelaySource::None => "pairing: 配对需要中继，请先在设置中开启中继",
            // docs/pairing.md 「最低版本」: only an update helps.
            RelaySource::Builtin | RelaySource::User if failed == Some(voltip_transport::FailureKind::TooOld) => "pairing: 此版本过低，请更新 Voltip 后再配对",
            // docs/pairing.md 「设备票据」: the relay serves only verified devices.
            RelaySource::Builtin | RelaySource::User if failed == Some(voltip_transport::FailureKind::Ticket) => {
                "pairing: 无法验证这台设备，请稍后重试或更新 Voltip"
            }
            RelaySource::Builtin | RelaySource::User => "pairing: 尚未连上中继，请检查网络后再试",
        };
        Err(CoreError::Invalid(why.into()))
    }

    async fn begin_initiator(&mut self) -> Result<(), CoreError> {
        let relay_hint = self.relay.as_ref().map(|(_, e)| e.url().clone());
        let reach = Reachability { relay_hint };
        let mut init = Initiator::new(self.identity.clone(), self.config.pairing_timeouts, reach);
        let actions = init.step(Event::Start, Self::now())?;
        self.pairing = Pairing::Initiator(Box::new(init));
        self.apply_actions(actions).await;
        Ok(())
    }

    async fn join(&mut self, spec: JoinSpec) -> Result<(), CoreError> {
        self.clear_finished_pairing().await?;
        if !matches!(self.pairing, Pairing::None) {
            return Err(CoreError::Invalid("pairing: 已有配对正在进行，请先取消".into()));
        }
        let method = match spec {
            JoinSpec::Code(text) => JoinMethod::Code(PairCode::parse_user_input(&text)?),
            JoinSpec::Ticket(uri) => JoinMethod::Ticket(PairingTicket::from_uri(&uri)?),
        };
        // A ticket without a relay hint comes from a computer that waited on its own LAN host (a
        // build before 0.1.0 without a relay): nothing on the relay answers it.
        if matches!(&method, JoinMethod::Ticket(t) if t.relay_hint.is_none()) {
            return Err(CoreError::Invalid("pairing: 这个二维码来自旧版本的局域网配对，请把电脑上的 Voltip 更新到最新版本后重新显示二维码".into()));
        }
        self.require_relay()?;
        self.pairing_link = Some(LinkId::Relay);
        tracing::info!(way = if matches!(method, JoinMethod::Ticket(_)) { "scan" } else { "code" }, "pairing started");
        self.begin_responder(method).await
    }

    async fn begin_responder(&mut self, method: JoinMethod) -> Result<(), CoreError> {
        let now = Self::now();
        match Responder::new(self.identity.clone(), self.config.pairing_timeouts, method, &mut self.ledger, now) {
            Ok(mut resp) => {
                let actions = resp.step(Event::Start, now)?;
                self.pairing = Pairing::Responder(Box::new(resp));
                self.apply_actions(actions).await;
                Ok(())
            }
            Err(state) => {
                // Expired / replayed ticket: show the terminal state without touching the network.
                self.pairing_link = None;
                log_pairing_end(state);
                let snap = Snapshot {
                    state,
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
                };
                self.emit(CoreEvent::Pairing(snap));
                Ok(())
            }
        }
    }

    async fn step_pairing(&mut self, event: Event) -> Result<(), CoreError> {
        let now = Self::now();
        let actions = match &mut self.pairing {
            Pairing::None => return Err(CoreError::Invalid("pairing: 当前没有进行中的配对".into())),
            Pairing::Initiator(i) => i.step(event, now)?,
            Pairing::Responder(r) => r.step(event, now)?,
        };
        self.apply_actions(actions).await;
        Ok(())
    }

    /// Release the pairing session on whichever link carried it (if any). Idempotent.
    async fn leave_pairing_session(&mut self) -> Result<(), CoreError> {
        if let Some(link) = self.pairing_link
            && let Some(sid) = self.pairing_session_id()
            && !self.session_to_peer.contains_key(&(link, sid))
            && self.link_connected(link)
        {
            self.send_on(link, RelayFrame::Leave { version: ProtocolVersion::CURRENT, session_id: sid }).await?;
            self.pairing_session = None;
        }
        Ok(())
    }

    async fn reset_pairing(&mut self) -> Result<(), CoreError> {
        let _ = self.leave_pairing_session().await;
        self.pairing = Pairing::None;
        self.pairing_session = None;
        self.pairing_link = None;
        let snap = Snapshot {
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
        };
        self.emit(CoreEvent::Pairing(snap));
        Ok(())
    }

    fn pairing_session_id(&self) -> Option<SessionId> {
        let now = Self::now();
        let live = match &self.pairing {
            Pairing::None => None,
            Pairing::Initiator(i) => i.snapshot(now).session_id,
            Pairing::Responder(r) => r.snapshot(now).session_id,
        };
        live.or(self.pairing_session)
    }

    async fn pairing_link_send(&self, frame: RelayFrame) -> Result<(), CoreError> {
        let Some(link) = self.pairing_link else { return Err(CoreError::Invalid("pairing: 配对连接已断开".into())) };
        self.send_on(link, frame).await
    }

    async fn apply_actions(&mut self, actions: Vec<Action>) {
        for action in actions {
            let result = match action {
                Action::SendRelay(frame) => self.pairing_link_send(frame).await,
                Action::SendPeer(bytes) => match self.pairing_session_id() {
                    Some(sid) => self.pairing_link_send(RelayFrame::forward(sid, bytes)).await,
                    None => Err(CoreError::Invalid("pairing: 当前没有进行中的配对".into())),
                },
                Action::Emit(snapshot) => {
                    if snapshot.session_id.is_some() {
                        self.pairing_session = snapshot.session_id;
                    }
                    log_pairing_end(snapshot.state);
                    self.emit(CoreEvent::Pairing(*snapshot));
                    Ok(())
                }
                Action::Trusted(established) => self.on_trusted(*established).await,
                Action::Close => self.leave_pairing_session().await,
            };
            if let Err(e) = result {
                tracing::warn!(error = %logged::core(&e), "pairing action failed");
                self.emit(CoreEvent::Error(e.to_string()));
            }
        }
    }

    async fn on_trusted(&mut self, est: voltip_pairing::Established) -> Result<(), CoreError> {
        let key = est.remote_static;
        let record = self.trusted.trust(&est.peer, key, Self::now().unix_secs)?;
        tracing::info!(peer = %key.fingerprint(), "device trusted");
        self.emit(CoreEvent::Trusted(record));
        self.on_sync_paired(key).await;
        self.peers.entry(key).or_default();
        // Long-lived presence and traffic move to the rendezvous channel on the same link; the
        // one-shot pairing session is released.
        if let Some(link) = self.pairing_link {
            self.attach(link, key).await;
            if self.link_connected(link) {
                self.send_on(link, RelayFrame::Leave { version: ProtocolVersion::CURRENT, session_id: est.session_id }).await?;
            }
        }
        self.emit_devices();
        Ok(())
    }

    // ---------------- devices ----------------

    fn emit_devices(&self) {
        let views = self
            .trusted
            .list()
            .into_iter()
            .map(|d| {
                let connection = match self.peers.get(&d.public_key) {
                    Some(st) => summarize(&st.paths),
                    None => DeviceConnection::Offline,
                };
                DeviceView { device: d, connection }
            })
            .collect();
        self.emit(CoreEvent::Devices(views));
    }

    /// Drop `key`'s record and sessions. With `notify` the peer is told first
    /// (`AppMessage::Unpair`) when it is online, so it forgets this device too; offline it keeps
    /// its record until the next time it tries to connect.
    async fn forget(&mut self, key: PublicKey, notify: bool) -> Result<(), CoreError> {
        if notify
            && self.trusted.get_by_key(&key).is_some()
            && let Err(e) = self.send_app(key, &AppMessage::unpair()).await
        {
            tracing::debug!(peer = %key.fingerprint(), error = %logged::core(&e), "unpair notice not sent");
        }
        self.trusted.forget(&key)?;
        self.attach_retry.remove(&key);
        if let Some(st) = self.peers.remove(&key) {
            for p in &st.paths {
                if let Some(sid) = p.session_id {
                    self.session_to_peer.remove(&(p.link, sid));
                    // Still on the channel there until the link drops.
                    self.parked.insert((p.link, key), ParkedChannel { session_id: sid, present: p.present, early: None });
                }
            }
        }
        self.on_sync_forgotten(key).await;
        self.emit_devices();
        Ok(())
    }

    async fn rename(&mut self, name: String) -> Result<(), CoreError> {
        self.manager.rename(&mut self.identity, &name)?;
        self.emit(CoreEvent::Identity(self.identity.public()));
        let keys: Vec<PublicKey> = self.peers.keys().copied().collect();
        for key in keys {
            self.announce_self(key).await;
        }
        Ok(())
    }

    /// `SetHotkey`: like every chord of the app, refused when another function has it.
    fn set_hotkey(&mut self, text: &str) -> Result<(), CoreError> {
        self.settings.hotkey = checked_chord(&self.settings, Chord::Dictation, text)?;
        self.save_settings()
    }

    /// The chord `owner` gets, checked like the dictation hotkey; `None` assigns none.
    fn optional_chord(&self, owner: Chord, text: Option<&str>) -> Result<Option<String>, CoreError> {
        text.map(|text| checked_chord(&self.settings, owner, text)).transpose()
    }

    /// `SetLearnHotkey` (docs/dictation.md §35): `None` assigns none.
    fn set_learn_hotkey(&mut self, text: Option<&str>) -> Result<(), CoreError> {
        self.settings.learn_hotkey = self.optional_chord(Chord::Learn, text)?;
        self.save_settings()
    }

    /// `SetCopyLastHotkey` (docs/dictation.md §28): `None` assigns none.
    fn set_copy_last_hotkey(&mut self, text: Option<&str>) -> Result<(), CoreError> {
        self.settings.copy_last_hotkey = self.optional_chord(Chord::CopyLast, text)?;
        self.save_settings()
    }

    /// `CopyLastResult` (docs/dictation.md §28): the newest result onto the clipboard on a blocking
    /// thread, as an ordinary copy; `nothing` before the first result of this run.
    fn copy_last_result(&mut self, reply: crate::last_result::CopyLastReply) {
        use crate::last_result::CopyLastOutcome;
        let Some(text) = self.last_result.clone() else {
            reply.send(CopyLastOutcome::Nothing);
            return;
        };
        let injector = self.dictation.injector();
        tokio::spawn(async move {
            let outcome = match tokio::task::spawn_blocking(move || injector.copy(&text)).await {
                Ok(Ok(())) => CopyLastOutcome::Copied,
                Ok(Err(e)) => {
                    tracing::warn!(failure = %logged::failure(&e), "the last result could not be copied");
                    CopyLastOutcome::Failed
                }
                Err(e) => {
                    tracing::warn!(error = logged::task(&e), "the copy task failed");
                    CopyLastOutcome::Failed
                }
            };
            tracing::info!(?outcome, "copy last result");
            reply.send(outcome);
        });
    }

    /// `SetEditHotkey` (docs/dictation.md §19): `None` switches voice edit off.
    fn set_edit_hotkey(&mut self, text: Option<&str>) -> Result<(), CoreError> {
        self.settings.edit_hotkey = self.optional_chord(Chord::Edit, text)?;
        self.save_settings()
    }

    /// `SetHomeHotkey` (docs/dictation.md §36): `None` assigns none.
    fn set_home_hotkey(&mut self, text: Option<&str>) -> Result<(), CoreError> {
        self.settings.home_hotkey = self.optional_chord(Chord::Home, text)?;
        self.save_settings()
    }

    /// `SetSoloKey` (docs/dictation.md §13.1): every key is valid data; whether this machine can
    /// watch it is the shell's report (`HotkeyStatus.solo_error`). A key that is one of the second
    /// keys is refused: it cannot join itself. The second keys of the assistant and of the
    /// translation of a selection follow while they are the recommended ones (§39.5).
    fn set_solo_key(&mut self, key: Option<crate::SoloKey>) -> Result<(), CoreError> {
        let next = with_solo_key(&self.settings, key);
        check_combos(&next, "solo_key")?;
        if self.settings.solo_key != key {
            self.forget_solo_press();
        }
        self.settings = next;
        self.save_settings()
    }

    /// `SetModeKeys` (docs/dictation.md §39.4). The user has decided about these keys: the app gives
    /// none by itself after that ([`Settings::mode_keys_given`]).
    fn set_mode_keys(&mut self, keys: ModeKeys) -> Result<(), CoreError> {
        let next = keys.put_into(&self.settings)?;
        if self.settings.ask_combo != next.ask_combo
            || self.settings.translate_combo != next.translate_combo
            || self.settings.translate_selection_combo != next.translate_selection_combo
        {
            self.forget_solo_press();
        }
        self.settings = Settings { mode_keys_given: true, ..next };
        self.save_settings()
    }

    /// `ApplyRecommendedKeys` (docs/dictation.md §39.5).
    fn apply_recommended_keys(&mut self) -> Result<(), CoreError> {
        let Some(host) = self.config.host_keys else { return Err(CoreError::Invalid("hotkey: 此设备没有推荐按键".to_owned())) };
        self.settings = RecommendedKeys::for_host(host).put_into(&self.settings)?;
        self.follow_activation_settings()
    }

    /// The settings hold the keys recommended for this computer; `true` where none are.
    fn has_recommended_keys(&self) -> bool {
        self.config.host_keys.is_none_or(|host| RecommendedKeys::for_host(host).in_force(&self.settings))
    }

    /// `SetTranslateTargets` (docs/dictation.md §39.2).
    fn set_translate_targets(&mut self, targets: &[String], current: &str) -> Result<(), CoreError> {
        let (targets, current) = crate::translation::checked_targets(targets, current).map_err(|e| CoreError::Invalid(format!("translate_targets: {e}")))?;
        self.settings.translate_targets = targets;
        self.use_translate_target(current)
    }

    /// `SetTranslateTarget` (docs/dictation.md §39.2): one of the list.
    fn set_translate_target(&mut self, target: &str) -> Result<(), CoreError> {
        let (_, target) =
            crate::translation::checked_targets(&self.settings.translate_targets, target).map_err(|e| CoreError::Invalid(format!("translate_target: {e}")))?;
        self.use_translate_target(target)
    }

    fn use_translate_target(&mut self, target: String) -> Result<(), CoreError> {
        self.dictation.set_translate_target(target.clone());
        self.settings.translate_target = target;
        self.dictation.set_translate_other(crate::translation::other_target(&self.settings));
        self.save_settings()
    }

    /// `SetMicrophone`: any non-empty id up to [`crate::settings::MAX_MICROPHONE_ID_BYTES`]
    /// (whether it is connected is the recorder's business at the next take; a missing device
    /// falls back to the default there). The engine records from it from the next take on.
    fn set_microphone(&mut self, device: Option<String>) -> Result<(), CoreError> {
        if let Some(id) = &device
            && (id.trim().is_empty() || id.len() > crate::settings::MAX_MICROPHONE_ID_BYTES)
        {
            return Err(CoreError::Invalid(format!("microphone: 麦克风标识须为 1–{} 字节，留空则使用系统默认输入", crate::settings::MAX_MICROPHONE_ID_BYTES)));
        }
        self.settings.microphone = device;
        self.dictation.set_microphone(self.settings.microphone.clone());
        self.save_settings()
    }

    /// `SetRecording`: the length must be one of [`crate::settings::MAX_MINUTES_CHOICES`] and an
    /// output device id is checked like a microphone id (whether it is connected is the
    /// recorder's business at the next take). The engine uses it from the next take on.
    fn set_recording(&mut self, recording: crate::settings::RecordingSettings) -> Result<(), CoreError> {
        if !crate::settings::MAX_MINUTES_CHOICES.contains(&recording.max_minutes) {
            let choices = crate::settings::MAX_MINUTES_CHOICES.map(|m| m.to_string()).join(" / ");
            return Err(CoreError::Invalid(format!("recording.max_minutes: 最长录音时长须为 {choices} 分钟之一")));
        }
        if let Some(id) = &recording.output_device
            && (id.trim().is_empty() || id.len() > crate::settings::MAX_MICROPHONE_ID_BYTES)
        {
            return Err(CoreError::Invalid(format!(
                "recording.output_device: 输出设备标识须为 1–{} 字节，留空则使用系统默认输出",
                crate::settings::MAX_MICROPHONE_ID_BYTES
            )));
        }
        self.settings.recording = recording;
        self.dictation.set_recording(self.settings.recording.clone());
        self.save_settings()
    }

    /// Persist `self.settings` and tell the UI.
    fn save_settings(&mut self) -> Result<(), CoreError> {
        self.settings_store.save(&self.settings)?;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        self.check_recommended_keys();
        Ok(())
    }

    /// `SetupGuideClose` (docs/dictation.md §15.1): the guide does not open by itself again. Left
    /// without having been pending (opened from the settings), there is nothing to clear.
    fn close_setup_guide(&mut self) -> Result<(), CoreError> {
        if !self.settings.setup_guide_pending {
            return Ok(());
        }
        let next = Settings { setup_guide_pending: false, ..self.settings.clone() };
        self.settings_store.save(&next)?;
        self.settings = next;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        // docs/dictation.md §40: the guide was the day's automatic prompt.
        self.take_prompt_day();
        Ok(())
    }

    /// `KeysNoticeDismiss` (docs/dictation.md §39.5): the notice does not come back. Without one there
    /// is nothing to clear.
    fn dismiss_keys_notice(&mut self) -> Result<(), CoreError> {
        if !self.settings.keys_notice {
            return Ok(());
        }
        let next = Settings { keys_notice: false, ..self.settings.clone() };
        self.settings_store.save(&next)?;
        self.settings = next;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        Ok(())
    }

    /// Tell the interface when the settings begin or cease to hold the recommended keys.
    fn check_recommended_keys(&mut self) {
        let in_force = self.has_recommended_keys();
        if self.recommended_keys != in_force {
            self.recommended_keys = in_force;
            self.emit(CoreEvent::RecommendedKeys(in_force));
        }
    }

    fn set_history(&mut self, history: crate::settings::HistorySettings) -> Result<(), CoreError> {
        let keep = history.keep as usize;
        if !(crate::history::MIN_KEEP..=crate::history::MAX_ENTRIES).contains(&keep) {
            return Err(CoreError::Invalid(format!("history.keep: {}–{}", crate::history::MIN_KEEP, crate::history::MAX_ENTRIES)));
        }
        self.settings.history = history;
        self.save_settings()?;
        // docs/dictation.md §35.10: no history, no follow.
        self.check_edit_follow();
        // docs/dictation.md §18.12: nor an icon.
        if let Some(icons) = &self.config.app_icons {
            icons.set_keeping(self.settings.history.enabled);
        }
        // docs/dictation.md §26: no history, no new recordings (the kept ones stay with their
        // entries, as the entries do).
        self.dictation.set_keep_audio(keeps_audio(&self.config, &self.settings));
        if self.history.retain_newest(keep)? {
            self.emit_history();
            self.audio_follow_history();
        }
        Ok(())
    }

    fn set_relay(&mut self, url: Option<String>, enabled: bool) -> Result<(), CoreError> {
        if let Some(u) = &url {
            RelayEndpoint::parse(u)?;
        }
        self.settings.relay_url = url;
        self.settings.relay_enabled = enabled;
        self.settings_store.save(&self.settings)?;
        self.emit(CoreEvent::Settings(self.settings.clone()));
        self.connect_relay()?;
        self.emit_devices();
        Ok(())
    }

    async fn send_text(&mut self, to: PublicKey, body: String) -> Result<(), CoreError> {
        self.send_app(to, &AppMessage::text(body)).await
    }

    /// Tell `key` who we are, over its secure path.
    async fn announce_self(&mut self, key: PublicKey) {
        let msg = AppMessage::DeviceInfoUpdate {
            version: ProtocolVersion::CURRENT,
            device: self.identity.info(),
            mirror: self.config.sync_role == crate::sync::SyncRole::Computer,
        };
        tracing::debug!(peer = %key.fingerprint(), "announcing device info");
        if self.config.test_hooks.drop_app.as_ref().is_some_and(|drop| drop(&msg)) {
            return;
        }
        let Some(st) = self.peers.get_mut(&key) else { return };
        let Some(path) = st.best_secure_path() else {
            tracing::debug!(peer = %key.fingerprint(), "no secure path to announce on");
            return;
        };
        let (PeerPhase::Secure(sc), Some(sid), link) = (&mut path.phase, path.session_id, path.link) else { return };
        match sc.channel.seal(&msg) {
            Ok(bytes) => {
                if let Err(e) = self.send_on(link, RelayFrame::forward(sid, bytes)).await {
                    tracing::warn!(error = %logged::core(&e), "device info announce failed");
                }
            }
            Err(e) => tracing::warn!(error = %logged::transport(&e), "device info seal failed"),
        }
    }

    // ---------------- link events ----------------

    async fn handle_link_event(&mut self, id: LinkId, ev: LinkEvent) {
        // Events from a link we already dropped (late close, stale forwarder) are noise.
        if self.link(id).is_none() {
            return;
        }
        match ev {
            LinkEvent::Warning(w) => tracing::warn!(warning = %w, link = ?id, "link"),
            LinkEvent::Failed(failure) => self.on_link_failed(id, failure),
            LinkEvent::State(change) => self.on_state(id, change).await,
            LinkEvent::Frame(frame) => self.on_frame(id, frame).await,
        }
    }

    /// An attempt failed or the connection went down: why, for the status the link's next report
    /// carries (`Reconnecting` follows at once). The build's own relay keeps only the kind of it.
    fn on_link_failed(&mut self, id: LinkId, failure: voltip_transport::LinkFailure) {
        // The detail can quote the endpoint and what the relay sent.
        tracing::warn!(kind = %logged::kind(&failure.kind), min_version = failure.min_version, link = ?id, "the link failed");
        match id {
            LinkId::Relay => self.relay_status.last_failure = Some(crate::RelayFailure::of(failure, self.relay_status.source, now_ms())),
        }
    }

    /// A link's report of its state. The commands read a link's state as it is when they run,
    /// while its reports wait in the inbox, so a report can be older than what a command already
    /// acted on: a pairing started on the link that is up has its link's `Connecting` and
    /// `Authenticating` still to come. Only a report that leaves `Connected` loses the link.
    async fn on_state(&mut self, id: LinkId, change: StateChange) {
        let to = change.to;
        let lost = change.from.is_connected() && !to.is_connected();
        match id {
            LinkId::Relay => {
                let attempts = match to {
                    ConnectionState::Reconnecting => self.relay_status.attempts + 1,
                    ConnectionState::Connected => 0,
                    _ => self.relay_status.attempts,
                };
                // The link says each attempt itself; here it is what they came to.
                if to.is_connected() {
                    tracing::info!(attempts = self.relay_status.attempts, "relay link up");
                } else if lost || to.is_closed() {
                    tracing::info!(state = %logged::kind(&to), "relay link down");
                }
                self.relay_status.state = to;
                self.relay_status.attempts = attempts;
                if to.is_connected() {
                    self.relay_status.last_failure = None;
                }
                self.emit(CoreEvent::Relay(self.relay_status.clone()));
                if to.is_connected() {
                    self.attach_all(LinkId::Relay).await;
                } else if lost {
                    // Every relay-borne session is gone.
                    self.drop_link_state(LinkId::Relay);
                    self.fail_pairing_on(LinkId::Relay).await;
                    self.emit_devices();
                }
            }
        }
    }

    /// The network changed, the app came back to the front, or the machine woke up (`why`): the
    /// relay link checks its socket now ([`RelayLink::reconnect_now`]).
    fn reconnect_relay(&self, why: &str) {
        if let Some((link, _)) = &self.relay {
            tracing::info!(why, state = ?link.state(), "checking the relay link now");
            link.reconnect_now();
        }
    }

    /// A pairing that ran on `link` cannot continue once the link is gone.
    async fn fail_pairing_on(&mut self, link: LinkId) {
        if self.pairing_link == Some(link) && !matches!(self.pairing, Pairing::None) {
            // One that is over stays as it ended.
            let running = self.pairing_state().is_some_and(|state| !state.is_terminal());
            if running {
                tracing::info!("the relay link went down during a pairing");
            }
            let stepped = self.step_pairing(Event::Relay(RelayFrame::error(RelayErrorCode::SessionExpired))).await;
            if running && let Err(e) = stepped {
                tracing::warn!(error = %logged::core(&e), "pairing: the lost link could not be handled");
            }
        }
    }

    /// Attach to the rendezvous channel with `key` on `link`. A channel this device is already on
    /// there is used as it is: the relay refuses a second attach on the same connection.
    async fn attach(&mut self, link: LinkId, key: PublicKey) {
        self.attach_retry.remove(&key);
        let path = self.peers.entry(key).or_default().path_or_insert(link);
        let held = match (path.session_id, self.parked.remove(&(link, key))) {
            // Paired again while this side still trusted the peer: the same channel. A handshake
            // under way is left to finish; an idle path or an old channel starts a new one.
            (Some(_), _) => Some((path.present && !matches!(path.phase, PeerPhase::Handshaking(_)), None)),
            // Forgotten and paired again: take up the channel left behind.
            (None, Some(parked)) => {
                path.session_id = Some(parked.session_id);
                path.present = parked.present;
                self.session_to_peer.insert((link, parked.session_id), key);
                Some((parked.present, parked.early.map(|bytes| (parked.session_id, bytes))))
            }
            (None, None) => None,
        };
        let Some((present, early)) = held else {
            let channel = rendezvous_channel(&self.identity.keypair.public, &key);
            self.pending_attach.entry(link).or_default().push_back(key);
            if let Err(e) = self.send_on(link, RelayFrame::Attach { version: ProtocolVersion::CURRENT, channel }).await {
                tracing::warn!(error = %logged::core(&e), link = ?link, "attach failed");
            }
            return;
        };
        tracing::debug!(peer = %key.fingerprint(), link = ?link, present, "rendezvous channel already held; using it");
        if present {
            self.start_peer_handshake(key, link).await;
        }
        // The handshake of a peer that trusted this device again first.
        if let Some((session_id, bytes)) = early {
            self.on_peer_bytes(key, link, session_id, bytes).await;
        }
    }

    /// The channel held on `link` under `session_id` for a device this one forgot.
    fn parked_on(&mut self, link: LinkId, session_id: SessionId) -> Option<&mut ParkedChannel> {
        self.parked.iter_mut().find(|((l, _), p)| *l == link && p.session_id == session_id).map(|(_, p)| p)
    }

    async fn attach_all(&mut self, link: LinkId) {
        for d in self.trusted.list() {
            self.attach(link, d.public_key).await;
        }
    }

    /// The peer whose `attach` an answer is for: the one whose channel it names (relays from 0.1.0
    /// on), or the oldest one waiting (older relays answer in order).
    fn answered_attach(&mut self, link: LinkId, channel: Option<&str>) -> Option<PublicKey> {
        let local = self.identity.keypair.public;
        let waiting = self.pending_attach.get_mut(&link)?;
        let at = match channel {
            Some(channel) => waiting.iter().position(|key| rendezvous_channel(&local, key) == channel)?,
            None => 0,
        };
        waiting.remove(at)
    }

    /// The relay refused an `attach` (docs/pairing.md 「重连」). `channel_full` means a connection of
    /// this device or of the peer that died without closing still holds a place on the channel
    /// until the relay notices it is gone; a rate limit says when to come back. Either way the
    /// attach is asked again later, while the relay link lasts.
    fn on_attach_refused(&mut self, link: LinkId, code: RelayErrorCode, retry_after_secs: Option<u32>, channel: Option<&str>) {
        let Some(key) = self.answered_attach(link, channel) else { return };
        let wait = match code {
            RelayErrorCode::ChannelFull => self.config.attach_retry,
            RelayErrorCode::RateLimited => Duration::from_secs(u64::from(retry_after_secs.unwrap_or(1).max(1))),
            // Already on the channel (an attach that crossed another one) or a label the relay
            // cannot read: asking again changes nothing.
            _ => {
                tracing::warn!(?code, peer = %key.fingerprint(), "the relay refused an attach");
                return;
            }
        };
        if self.trusted.get_by_key(&key).is_some() {
            tracing::info!(?code, peer = %key.fingerprint(), ?wait, "the relay refused an attach; asking again");
            self.attach_retry.insert(key, Instant::now() + wait);
        }
    }

    /// Ask again for the attaches the relay refused, once each is due.
    async fn retry_attaches(&mut self, now: Instant) {
        if !self.relay_connected() {
            return;
        }
        let due: Vec<PublicKey> = self.attach_retry.iter().filter(|(_, at)| now >= **at).map(|(key, _)| *key).collect();
        for key in due {
            self.attach_retry.remove(&key);
            let attached = self.peers.get_mut(&key).and_then(|st| st.path(LinkId::Relay)).is_some_and(|p| p.session_id.is_some());
            if self.trusted.get_by_key(&key).is_some() && !attached {
                self.attach(LinkId::Relay, key).await;
            }
        }
    }

    async fn on_frame(&mut self, id: LinkId, frame: RelayFrame) {
        match frame {
            RelayFrame::Attached { session_id, peer_online, channel, .. } => {
                let Some(key) = self.answered_attach(id, channel.as_deref()) else { return };
                if !self.peers.contains_key(&key) {
                    // Forgotten while the attach was on its way: the channel is held all the same.
                    self.parked.insert((id, key), ParkedChannel { session_id, present: peer_online, early: None });
                    return;
                }
                self.session_to_peer.insert((id, session_id), key);
                if let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(id)) {
                    p.session_id = Some(session_id);
                    p.present = peer_online;
                }
                if peer_online {
                    self.start_peer_handshake(key, id).await;
                }
                self.emit_devices();
            }
            RelayFrame::PeerPresence { session_id, online, .. } => {
                let Some(key) = self.session_to_peer.get(&(id, session_id)).copied() else {
                    if let Some(parked) = self.parked_on(id, session_id) {
                        parked.present = online;
                        if !online {
                            parked.early = None;
                        }
                    }
                    return;
                };
                if let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(id)) {
                    p.present = online;
                }
                if online {
                    self.start_peer_handshake(key, id).await;
                } else if let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(id)) {
                    p.phase = PeerPhase::Idle;
                    p.handshake_started = None;
                    p.retry_at = None;
                }
                self.emit_devices();
            }
            RelayFrame::Forward { session_id, payload, .. } => {
                if self.pairing_link == Some(id)
                    && self.pairing_session_id() == Some(session_id)
                    && !matches!(self.pairing, Pairing::None)
                    && !self.session_to_peer.contains_key(&(id, session_id))
                {
                    if let Err(e) = self.step_pairing(Event::Peer(payload)).await {
                        tracing::warn!(error = %logged::core(&e), "pairing: a message of the other device was refused");
                        self.emit(CoreEvent::Error(e.to_string()));
                    }
                    return;
                }
                if let Some(key) = self.session_to_peer.get(&(id, session_id)).copied() {
                    self.on_peer_bytes(key, id, session_id, payload).await;
                } else if let Some(parked) = self.parked_on(id, session_id) {
                    parked.early = Some(payload);
                }
            }
            // An attach refused: the relay names the channel (from 0.1.0 on). An older relay names
            // none, and only `channel_full` and `invalid_channel` are sure to answer an attach.
            RelayFrame::Error { code, retry_after_secs, channel: Some(channel), .. } => self.on_attach_refused(id, code, retry_after_secs, Some(&channel)),
            RelayFrame::Error { code: code @ (RelayErrorCode::ChannelFull | RelayErrorCode::InvalidChannel), retry_after_secs, channel: None, .. } => {
                self.on_attach_refused(id, code, retry_after_secs, None);
            }
            RelayFrame::SessionCreated { .. }
            | RelayFrame::Joined { .. }
            | RelayFrame::PeerJoined { .. }
            | RelayFrame::PeerLeft { .. }
            | RelayFrame::Error { .. } => {
                if matches!(self.pairing, Pairing::None) || self.pairing_link != Some(id) {
                    if let RelayFrame::Error { code, .. } = frame {
                        tracing::debug!(?code, link = ?id, "relay error outside pairing");
                    }
                    return;
                }
                if let Err(e) = self.step_pairing(Event::Relay(frame)).await {
                    tracing::warn!(error = %logged::core(&e), "pairing: a frame of the relay was refused");
                    self.emit(CoreEvent::Error(e.to_string()));
                }
            }
            RelayFrame::Hello { .. }
            | RelayFrame::HelloAck { .. }
            | RelayFrame::Auth { .. }
            | RelayFrame::AuthAck { .. }
            | RelayFrame::CreateSession { .. }
            | RelayFrame::JoinByCode { .. }
            | RelayFrame::JoinBySession { .. }
            | RelayFrame::Attach { .. }
            | RelayFrame::Leave { .. }
            | RelayFrame::Bye { .. } => {}
        }
    }

    async fn start_peer_handshake(&mut self, key: PublicKey, link: LinkId) {
        let local = self.identity.keypair.clone();
        let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(link)) else { return };
        let role = if is_initiator(&local.public, &key) { Role::Initiator } else { Role::Responder };
        match p.begin(&local, role) {
            Ok(Some(first)) => {
                if let Some(sid) = p.session_id
                    && let Err(e) = self.send_on(link, RelayFrame::forward(sid, first)).await
                {
                    tracing::warn!(error = %logged::core(&e), "peer handshake send failed");
                }
            }
            Ok(None) => {}
            Err(e) => tracing::warn!(peer = %key.fingerprint(), error = %e, "peer handshake start failed"),
        }
    }

    async fn on_peer_bytes(&mut self, key: PublicKey, link: LinkId, session_id: SessionId, payload: Vec<u8>) {
        if self.config.test_hooks.drop_peer_payload.as_ref().is_some_and(|drop| drop(&payload)) {
            return;
        }
        let local = self.identity.keypair.clone();
        let initiator = is_initiator(&local.public, &key);
        let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(link)) else { return };
        // docs/dictation.md §20.8: a payload is a handshake message only when it has the length
        // the handshake waits for; anything else is a frame of a session that has ended. On a
        // responder's secure channel a first message means the initiator heard nothing back and
        // started over.
        let incoming = p.classify(payload.len());
        if !p.is_secure() || incoming == Incoming::Restart {
            match incoming {
                // The peer initiated (or gave up and started over); we are the responder.
                Incoming::Start | Incoming::Restart => {
                    if p.is_secure() {
                        tracing::info!(peer = %key.fingerprint(), "the peer started the secure channel over");
                    }
                    if p.begin(&local, Role::Responder).is_err() {
                        return;
                    }
                }
                Incoming::Feed => {}
                Incoming::Drop => {
                    tracing::debug!(peer = %key.fingerprint(), len = payload.len(), "dropped a payload that is no message of this handshake");
                    return;
                }
            }
        }
        match &mut p.phase {
            PeerPhase::Idle => {}
            PeerPhase::Handshaking(_) => {
                let (reply, finished) = match p.handshake_input(&payload) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(peer = %key.fingerprint(), error = %e, "peer handshake failed");
                        p.handshake_failed(Instant::now(), initiator);
                        return;
                    }
                };
                if let Some(bytes) = reply
                    && let Err(e) = self.send_on(link, RelayFrame::forward(session_id, bytes)).await
                {
                    tracing::warn!(error = %logged::core(&e), "peer handshake reply failed");
                }
                if finished {
                    self.finish_peer_handshake(key, link).await;
                }
            }
            PeerPhase::Secure(sc) => match sc.channel.open(&payload).inspect(|_| sc.heard = true) {
                Ok(AppMessage::Ping { seq, .. }) => {
                    if let Ok(bytes) = sc.channel.seal(&AppMessage::pong(seq)) {
                        let _ = self.send_on(link, RelayFrame::forward(session_id, bytes)).await;
                    }
                }
                Ok(AppMessage::Text { body, .. }) => self.emit(CoreEvent::Message { from: key, body }),
                Ok(AppMessage::DeviceInfoUpdate { device, mirror, .. }) => {
                    self.on_device_info(key, &device);
                    self.on_sync_announce(key, mirror).await;
                }
                // Sync (docs/dictation.md §20.8).
                Ok(AppMessage::Bulk { seq, last, bytes, .. }) => {
                    let got = sc.bulk.on_part(seq, last, &bytes);
                    let ack = got.ack.and_then(|n| sc.channel.seal(&AppMessage::bulk_ack(n)).ok());
                    if let Some(ack) = ack {
                        let _ = self.send_on(link, RelayFrame::forward(session_id, ack)).await;
                    }
                    self.on_bulk_progress(key);
                    if let Some(body) = got.body {
                        self.on_bulk_body(key, &body).await;
                    }
                }
                Ok(AppMessage::BulkAck { received, .. }) => sc.bulk.on_ack(received),
                Ok(AppMessage::MirrorRequest { req, epoch, since, profile, supported_locales, .. }) => {
                    self.on_mirror_request(key, req, epoch, since, profile.as_ref().map(|t| t.as_slice()), supported_locales).await
                }
                Ok(AppMessage::MirrorChanged { generation, .. }) => self.on_mirror_changed(key, generation).await,
                Ok(AppMessage::MirrorRevoke { generation, .. }) => self.on_mirror_revoke(key, generation).await,
                Ok(AppMessage::PhoneRecordsAck { ids, .. }) => self.on_records_ack(key, &ids),
                // The phone as microphone (docs/dictation.md §20).
                Ok(AppMessage::TakeStart { take, .. }) => self.on_take_start(key, take),
                Ok(AppMessage::TakeAudio { take, seq, pcm, .. }) => self.on_take_audio(key, take, seq, &pcm),
                Ok(AppMessage::TakeOpus { take, seq, packets, .. }) => self.on_take_opus(key, take, seq, &packets),
                Ok(AppMessage::TakeStop { take, .. }) => self.on_take_stop(key, take),
                Ok(AppMessage::TakeCancel { take, .. }) => self.on_take_cancel(key, take),
                Ok(AppMessage::TakeStatus { take, state, opus, .. }) => self.on_take_status(key, take, state, opus),
                // Text from the phone (docs/dictation.md §20.6).
                Ok(AppMessage::PhoneText { id, body, source, .. }) => self.on_phone_text(key, id, body, source),
                Ok(AppMessage::PhoneTextStatus { id, state, .. }) => self.on_phone_text_status(key, id, state),
                Ok(AppMessage::Unpair { .. }) => self.on_unpaired(key).await,
                Ok(AppMessage::Pong { seq, .. }) => self.on_pong(key, seq),
                Ok(_) => {}
                Err(e) => tracing::warn!(peer = %key.fingerprint(), len = payload.len(), error = %logged::transport(&e), "a peer's message could not be read"),
            },
            PeerPhase::IdentityChanged { .. } => {}
        }
    }

    /// A trusted peer (authenticated by the channel it came in on) forgot this device: forget it
    /// too, without telling it back, and say who it was.
    async fn on_unpaired(&mut self, key: PublicKey) {
        let Some(record) = self.trusted.get_by_key(&key) else { return };
        tracing::info!(peer = %key.fingerprint(), "peer unpaired this device; forgetting it");
        match self.forget(key, false).await {
            Ok(()) => self.emit(CoreEvent::Unpaired(record)),
            Err(e) => tracing::warn!(peer = %key.fingerprint(), error = %logged::core(&e), "could not forget the peer that unpaired"),
        }
    }

    /// A trusted peer (authenticated by the channel it came in on) told us its name.
    fn on_device_info(&mut self, key: PublicKey, device: &voltip_protocol::DeviceInfo) {
        let renamed = self.trusted.update_info(&key, device).unwrap_or(false);
        tracing::debug!(peer = %key.fingerprint(), renamed, "device info from peer");
        if renamed {
            self.emit_devices();
        }
    }

    async fn finish_peer_handshake(&mut self, key: PublicKey, link: LinkId) {
        let initiator = is_initiator(&self.identity.keypair.public, &key);
        let Some(p) = self.peers.get_mut(&key).and_then(|st| st.path(link)) else { return };
        let remote = match p.finish() {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(peer = %key.fingerprint(), error = %e, "peer handshake finish failed");
                p.handshake_failed(Instant::now(), initiator);
                return;
            }
        };
        let claimed = self.trusted.get_by_key(&key).map(|d| d.device_id);
        match self.trusted.check(&remote, claimed.unwrap_or(voltip_protocol::DeviceId(uuid_nil()))) {
            IdentityCheck::Trusted(_) if remote == key => {
                let _ = self.trusted.mark_seen(&key, Self::now().unix_secs);
                tracing::info!(peer = %key.fingerprint(), "secure channel established");
                self.announce_self(key).await;
            }
            _ => {
                // The key on the other end is not the one we trust for this channel.
                let previous = self.trusted.get_by_key(&key);
                p.phase = PeerPhase::IdentityChanged { presented: remote };
                if let Some(previous) = previous {
                    tracing::warn!(peer = %key.fingerprint(), presented = %remote.fingerprint(), "identity changed — refusing to trust silently");
                    self.emit(CoreEvent::IdentityChanged { previous, presented_fingerprint: remote.fingerprint() });
                }
            }
        }
        self.emit_devices();
    }

    // ---------------- periodic work ----------------

    async fn tick(&mut self) {
        let now = Instant::now();
        let wall = SystemTime::now();
        if woke_up(self.last_tick_wall, wall, self.config.tick) {
            // The relay's socket rarely survives a sleep; the heartbeat would take its time.
            self.reconnect_relay("woke up");
        }
        self.last_tick_wall = wall;
        let limit = self.config.peer_handshake_timeout;
        let local = self.identity.keypair.public;
        let mut stalled = false;
        let mut retries = Vec::new();
        for (key, st) in &mut self.peers {
            let initiator = is_initiator(&local, key);
            for p in &mut st.paths {
                if p.expire_stalled_handshake(now, limit) {
                    p.handshake_failed(now, initiator);
                    stalled = true;
                }
                // docs/dictation.md §20.8: the responder never answered on the new channel.
                if p.expire_unheard(now, limit) {
                    tracing::info!(peer = %key.fingerprint(), "the peer never answered on the new secure channel; starting over");
                    p.handshake_failed(now, initiator);
                    stalled = true;
                }
                if p.retry_due(now) {
                    p.retry_at = None;
                    retries.push((*key, p.link));
                }
            }
        }
        if stalled {
            tracing::warn!("peer handshake stalled; back to offline");
            self.emit_devices();
        }
        // docs/dictation.md §20.8: a relay handshake that failed is started again after a backoff.
        for (key, link) in retries {
            tracing::info!(peer = %key.fingerprint(), "retrying the peer handshake");
            self.start_peer_handshake(key, link).await;
        }
        self.retry_attaches(now).await;
        // docs/dictation.md §3.14: a model skipped for a minute shows as asked again once its
        // minute is over (the ledger's change re-sends the engines' status).
        self.dictation.quota().forget_expired();
        self.sync_tick().await;
        self.usage_tick();
        self.follow_refine_closing();
        // docs/dictation.md §40: a new day, a gap that ran out, a first success that lapsed.
        self.check_prompts();
        self.backup_tick_at(now_ms());
        self.check_takes();
        self.check_texts();
        self.check_deadline();
        if !matches!(self.pairing, Pairing::None) {
            match self.step_pairing(Event::Tick).await {
                Ok(()) => {}
                Err(CoreError::Pairing(voltip_pairing::PairingError::InvalidTransition { .. })) => {}
                Err(e) => {
                    tracing::warn!(error = %logged::core(&e), "pairing: a timeout could not be handled");
                    self.emit(CoreEvent::Error(e.to_string()));
                }
            }
        }
        self.keep_pairing_open().await;
    }
}

/// Whether the wall clock moved much further than the ticks did: the machine slept (or was
/// suspended) in between. The ticks run on a monotonic clock, which some systems stop while
/// asleep, so the wall clock is what shows the gap; a clock set back shows nothing.
fn woke_up(last: SystemTime, now: SystemTime, tick: Duration) -> bool {
    now.duration_since(last).is_ok_and(|gap| gap > (tick * 10).max(Duration::from_secs(15)))
}

/// Collapse a device's paths into what the UI shows. An identity mismatch is never hidden
/// behind a healthy path.
fn summarize(paths: &[PeerPath]) -> DeviceConnection {
    if let Some(presented) = paths.iter().find_map(|p| if let PeerPhase::IdentityChanged { presented } = &p.phase { Some(*presented) } else { None }) {
        return DeviceConnection::IdentityChanged { presented_fingerprint: presented.fingerprint() };
    }
    if paths.iter().any(PeerPath::is_secure) {
        return DeviceConnection::Online;
    }
    if paths.iter().any(|p| matches!(p.phase, PeerPhase::Handshaking(_))) {
        return DeviceConnection::Connecting;
    }
    DeviceConnection::Offline
}

fn uuid_nil() -> uuid::Uuid {
    uuid::Uuid::nil()
}

enum JoinSpec {
    Code(String),
    Ticket(String),
}

/// What a dictation hotkey edge says about the key holding back 边说边输入's pastes
/// (docs/dictation.md §12; on X11 the hotkey's grab takes every key event while it is down):
/// `Some(false)` when the key is up — a release, or a chord, after which the shell reports no
/// release; `Some(true)` when the press starts the take; `None` otherwise: a press for the next
/// take, while this one finishes, must not hold back the end of this one (2026-11-24). Only the
/// global hotkey has a key; a CLI or UI edge says nothing.
fn key_hold(edge: Edge, chorded: bool, starts: bool) -> Option<bool> {
    if edge.source != EdgeSource::Hotkey {
        return None;
    }
    if chorded || !edge.pressed {
        return Some(false);
    }
    starts.then_some(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use voltip_pairing::FailureReason;

    /// A refused choice consumed the waiting press but left the previous paste waiting for
    /// the ten-second end-key timeout when the hook went away before the release (§14.3).
    #[tokio::test]
    async fn regression_a_lost_hook_releases_the_paste_even_after_a_refused_right_alt_choice() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings {
            relay_enabled: false,
            activation: Activation::Toggle,
            solo_key: Some(crate::SoloKey::RightAlt),
            engines: crate::dictation::fakes::fake_engines(),
            extra_recording_ms: 0,
            ..Settings::default()
        };
        SettingsStore::new(dir.path()).save(&settings).unwrap();
        let store = Arc::new(voltip_identity::MemorySecretStore::new());
        let (mut rt, _inbox, _handle, _events) = AppCore::build(CoreConfig::new(dir.path().to_path_buf()), store, crate::dictation::fakes::ports()).unwrap();
        rt.handle_command(CoreCommand::DictationStart).await;
        rt.handle_command(CoreCommand::DictationStop).await;
        assert_eq!(rt.phase_hint(), PhaseHint::Processing);
        let key = crate::SoloKey::RightAlt;
        rt.handle_command(CoreCommand::SoloKeyEdge { key, pressed: true, at_ms: 1_000 }).await;
        assert!(rt.key_joined(TakeKind::Dictation, TakeKind::Ask).is_err());
        assert!(!rt.activation.dictate.has_pending_start());
        assert!(rt.activation.end_key.is_some(), "the paste must still wait while Alt is held");
        rt.handle_command(CoreCommand::ForgetSoloPress).await;
        assert!(rt.activation.end_key.is_none(), "no release can come from that hook");
        let chord = Edge { pressed: true, at_ms: 2_000, source: EdgeSource::Hotkey };
        rt.hotkey_edge(chord, TakeKind::Dictation, false, None).unwrap();
        rt.handle_command(CoreCommand::ForgetSoloPress).await;
        assert!(rt.activation.end_key.is_some(), "a registered chord is independent of the hook");
    }

    /// docs/dictation.md §12: which hotkey edges hold 边说边输入's pastes back on X11. Regression,
    /// 2026-11-24 (the review of the round): every press held them, so a press for the next take
    /// kept the take still typing from finishing — and the next one from starting — while the key
    /// was down; and a chord, after which the shell reports no release, left them held for good.
    #[test]
    fn regression_only_the_press_that_starts_a_take_holds_its_pastes_and_a_chord_lets_go() {
        let edge = |pressed: bool, source: EdgeSource| Edge { pressed, at_ms: 0, source };
        assert_eq!(key_hold(edge(true, EdgeSource::Hotkey), false, true), Some(true), "the press that starts the take");
        assert_eq!(key_hold(edge(true, EdgeSource::Hotkey), false, false), None, "a press for the next take, or a toggle's stop");
        assert_eq!(key_hold(edge(false, EdgeSource::Hotkey), false, false), Some(false), "the release");
        assert_eq!(key_hold(edge(false, EdgeSource::Hotkey), true, false), Some(false), "a chord: no release follows");
        assert_eq!(key_hold(edge(true, EdgeSource::Cli), false, true), None, "`voltip --toggle` holds no key");
        assert_eq!(key_hold(edge(false, EdgeSource::Ui), false, false), None);
    }

    /// A relay on an ephemeral loopback port, and a runtime on a temporary directory that uses
    /// it, built but not running: the test hands it its link events itself.
    async fn relay_runtime(dir: &std::path::Path) -> (Runtime, Inbox, tokio::sync::oneshot::Sender<()>) {
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let (addr, _task) = voltip_relay::server::RelayHandle::new(voltip_relay::RelayConfig::default())
            .serve("127.0.0.1:0".parse().unwrap(), async move {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        let settings = Settings { relay_enabled: true, relay_url: Some(format!("ws://{addr}/ws")), ..Settings::default() };
        SettingsStore::new(dir).save(&settings).unwrap();
        let store: Arc<dyn SecretStore> = Arc::new(voltip_identity::MemorySecretStore::new());
        let (rt, inbox, _handle, _events) = AppCore::build(CoreConfig::new(dir.to_path_buf()), store, crate::dictation::fakes::ports()).unwrap();
        (rt, inbox, stop)
    }

    /// The relay link, up: everything it reported on the way, held back.
    async fn relay_link_up(inbox: &mut Inbox) -> Vec<(LinkId, LinkEvent)> {
        let mut held = Vec::new();
        loop {
            let (id, ev) = tokio::time::timeout(Duration::from_secs(15), inbox.link_rx.recv())
                .await
                .expect("the relay link reported within 15 s")
                .expect("the link events stay open");
            let up = id == LinkId::Relay && matches!(&ev, LinkEvent::State(change) if change.to.is_connected());
            held.push((id, ev));
            if up {
                return held;
            }
        }
    }

    fn pairing_running(state: Option<PairingState>) -> bool {
        matches!(state, Some(PairingState::CreatingSession | PairingState::WaitingForPeer))
    }

    /// Regression (main CI 2026-10-07, run 37660547036, `pairing_start_leaves_idle_and_cancel_reset_returns_to_it`
    /// of the desktop shell): a pairing started right after launch failed at once with
    /// `SessionExpired`. The command reads the link's state as it is now, connected, while the
    /// link's own reports of getting there (`Connecting`, `Authenticating`, `Connected`) still wait
    /// in the inbox; handled after the command, the stale `Connecting` counted as losing the link
    /// the pairing runs on.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn regression_a_pairing_outlives_the_link_reports_queued_before_it_started() {
        let dir = tempfile::tempdir().unwrap();
        let (mut rt, mut inbox, _relay) = relay_runtime(dir.path()).await;
        let held = relay_link_up(&mut inbox).await;
        assert!(held.iter().any(|(_, ev)| matches!(ev, LinkEvent::State(change) if !change.to.is_connected())), "{held:?}");
        rt.start_pairing().await.unwrap();
        assert!(pairing_running(rt.pairing_state()), "{:?}", rt.pairing_state());
        for (id, ev) in held {
            rt.handle_link_event(id, ev).await;
        }
        assert!(pairing_running(rt.pairing_state()), "{:?}", rt.pairing_state());
    }

    /// Losing the link the pairing runs on still ends it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_pairing_ends_when_its_link_is_lost() {
        let dir = tempfile::tempdir().unwrap();
        let (mut rt, mut inbox, _relay) = relay_runtime(dir.path()).await;
        for (id, ev) in relay_link_up(&mut inbox).await {
            rt.handle_link_event(id, ev).await;
        }
        rt.start_pairing().await.unwrap();
        assert!(pairing_running(rt.pairing_state()), "{:?}", rt.pairing_state());
        let lost = StateChange { from: ConnectionState::Connected, to: ConnectionState::Reconnecting };
        rt.handle_link_event(LinkId::Relay, LinkEvent::State(lost)).await;
        assert_eq!(rt.pairing_state(), Some(PairingState::Failed { reason: FailureReason::Relay { code: RelayErrorCode::SessionExpired } }));
    }

    /// docs/dictation.md §3.14: the tick forgets the marks whose time has come, and the ledger's
    /// change re-sends the engines' status: a model skipped for a minute shows as asked again once
    /// its minute is over. A mark still running is left alone.
    #[tokio::test]
    async fn the_tick_forgets_a_skipped_model_once_its_time_is_over() {
        use crate::dictation::{QuotaKey, SwitchReason};
        let dir = tempfile::tempdir().unwrap();
        SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, ..Settings::default() }).unwrap();
        let store: Arc<dyn SecretStore> = Arc::new(voltip_identity::MemorySecretStore::new());
        let (mut rt, _inbox, _handle, _events) = AppCore::build(CoreConfig::new(dir.path().to_path_buf()), store, crate::dictation::fakes::ports()).unwrap();
        let ledger = rt.dictation.quota().clone();
        let key = QuotaKey { kind: ServiceKind::Asr, provider: ProviderId::Groq, model: "whisper-large-v3".into(), url: "https://<asr-host>/v1".into() };
        let now = ledger.now_ms();
        ledger.mark_until(&key, now + 60_000, SwitchReason::Outage);
        let mut changes = ledger.subscribe();
        rt.tick().await;
        assert!(!changes.has_changed().unwrap(), "a running mark stays");
        assert!(ledger.retry_at(&key).is_some());
        ledger.mark_until(&key, now.saturating_sub(1), SwitchReason::Outage);
        changes.borrow_and_update();
        rt.tick().await;
        assert!(changes.has_changed().unwrap(), "the change re-sends the status");
        assert_eq!(ledger.retry_at(&key), None);
    }

    /// Pairing needs the relay (docs/pairing.md 「只走中继」): without one, starting or joining says
    /// so instead of waiting; a ticket from a computer that waited on its LAN host is refused.
    #[tokio::test]
    async fn pairing_without_the_relay_says_why() {
        let dir = tempfile::tempdir().unwrap();
        SettingsStore::new(dir.path()).save(&Settings { relay_enabled: false, ..Settings::default() }).unwrap();
        let store: Arc<dyn SecretStore> = Arc::new(voltip_identity::MemorySecretStore::new());
        let (mut rt, _inbox, _handle, _events) = AppCore::build(CoreConfig::new(dir.path().to_path_buf()), store, crate::dictation::fakes::ports()).unwrap();
        let refused = |r: Result<(), CoreError>| match r {
            Err(CoreError::Invalid(why)) => why,
            other => panic!("{other:?}"),
        };
        assert!(refused(rt.start_pairing().await).contains("开启中继"));
        assert!(refused(rt.join(JoinSpec::Code("483921".into())).await).contains("开启中继"));
        let lan_only = PairingTicket {
            version: ProtocolVersion::CURRENT,
            session_id: SessionId::random(),
            ephemeral_pub: [7; 32],
            nonce: [9; 16],
            expires_at: u64::MAX,
            relay_hint: None,
            secret: None,
        };
        assert!(refused(rt.join(JoinSpec::Ticket(lan_only.to_uri().unwrap())).await).contains("旧版本的局域网配对"));
        assert!(matches!(rt.pairing, Pairing::None));
    }

    #[test]
    fn summary_never_hides_an_identity_mismatch() {
        assert_eq!(summarize(&[]), DeviceConnection::Offline);
        let idle = PeerPath::new(LinkId::Relay);
        assert_eq!(summarize(&[idle]), DeviceConnection::Offline);
        let mut flagged = PeerPath::new(LinkId::Relay);
        flagged.phase = PeerPhase::IdentityChanged { presented: PublicKey([3; 32]) };
        let mut busy = PeerPath::new(LinkId::Relay);
        busy.phase =
            PeerPhase::Handshaking(Box::new(voltip_crypto::Handshake::new(Role::Initiator, &voltip_crypto::StaticKeypair::generate().unwrap(), None).unwrap()));
        assert_eq!(summarize(std::slice::from_ref(&busy)), DeviceConnection::Connecting);
        assert!(matches!(summarize(&[busy, flagged]), DeviceConnection::IdentityChanged { .. }));
    }

    /// A gap in the wall clock far longer than the ticks is a sleep; a tick on time, a late tick
    /// under load, or a clock set back is not.
    #[test]
    fn a_long_gap_in_the_wall_clock_is_a_wake_up() {
        let tick = Duration::from_secs(1);
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert!(!woke_up(t0, t0 + tick, tick));
        assert!(!woke_up(t0, t0 + Duration::from_secs(9), tick), "a busy machine is late, not asleep");
        assert!(woke_up(t0, t0 + Duration::from_secs(16), tick));
        assert!(woke_up(t0, t0 + Duration::from_secs(8 * 3600), tick));
        assert!(!woke_up(t0, t0 - Duration::from_secs(3600), tick), "a clock set back");
        assert!(woke_up(t0, t0 + Duration::from_secs(21), Duration::from_secs(2)) && !woke_up(t0, t0 + Duration::from_secs(19), Duration::from_secs(2)));
    }

    #[test]
    fn config_defaults() {
        let cfg = CoreConfig::new(PathBuf::from("/data"));
        assert_eq!(cfg.models_root, PathBuf::from("/data").join(MODELS_DIR_NAME));
        assert_eq!(MODELS_DIR_NAME, "models");
        assert!(MODEL_PROGRESS_INTERVAL >= Duration::from_millis(250) && MODEL_PROGRESS_BYTES >= 1024 * 1024);
        // A dead relay socket is noticed within 25 s, a refused attach is asked again within 5 s.
        assert!(cfg.relay_ping_interval + cfg.relay_pong_timeout <= Duration::from_secs(25));
        assert!(cfg.relay_probe_timeout < cfg.relay_pong_timeout && cfg.attach_retry <= Duration::from_secs(5));
    }
}

//! Persisted user settings (JSON, app data dir). No secrets live here.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
pub use voltip_platform::locale::Locale;

use crate::CoreError;
use crate::dictation::activation::{Activation, DEFAULT_HOLD_THRESHOLD_MS};
use crate::engines::EngineSettings;
use crate::hotkey::{SoloCombo, SoloKey};
use crate::logged::{self, Told};
pub use crate::overlay_style::{OverlayColor, OverlayLayout, OverlaySize, OverlayStyle, OverlaySurface, OverlayText, OverlayWave};
use crate::scenes::ContextSharing;
use crate::translation::default_translate_targets;
pub use crate::translation::{DEFAULT_TRANSLATE_TARGET, MAX_TRANSLATE_TARGETS};

/// File name inside the app data directory.
pub const SETTINGS_FILE_NAME: &str = "settings.json";
/// Schema version. 1 is the format of the first release (0.0.1); the unreleased builds
/// before it wrote other engine fields and secret-store entries, and those are not migrated.
pub const SETTINGS_SCHEMA: u16 = 1;

/// Where the dictation pill appears (`Settings.overlay`; the desktop shell places the window).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayPlacement {
    /// Centred above the bottom edge of the work area (default).
    #[default]
    Bottom,
    /// Centred below the top edge of the work area.
    Top,
    /// No pill: a take shows only in the main window and the tray.
    Off,
}

/// The largest share of [`OverlayPosition`]: the right or bottom edge.
pub const OVERLAY_POSITION_MAX: u16 = 10_000;

/// Where the user dragged the dictation pill (`Settings.overlay_position`, docs/dictation.md §38):
/// the pill window's top-left corner as a share of the room its monitor's work area leaves around
/// the window, so that it lands at the same place on a monitor of another size or scale.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct OverlayPosition {
    /// The monitor's name as the system gives it (`\\.\DISPLAY2`, a model name); `None` when it
    /// had none. A monitor of that name that is not connected puts the pill on the primary monitor,
    /// at the same shares.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitor: Option<String>,
    /// From the left edge (0) to the right edge ([`OVERLAY_POSITION_MAX`]).
    pub x: u16,
    /// From the top edge (0) to the bottom edge ([`OVERLAY_POSITION_MAX`]).
    pub y: u16,
}

impl OverlayPosition {
    /// The same position with its shares held to 0..=[`OVERLAY_POSITION_MAX`].
    #[must_use]
    pub fn clamped(self) -> Self {
        Self { x: self.x.min(OVERLAY_POSITION_MAX), y: self.y.min(OVERLAY_POSITION_MAX), ..self }
    }

    /// Read a saved position leniently: shares that are numbers are rounded and held to
    /// 0..=[`OVERLAY_POSITION_MAX`]; anything else is no position. A monitor that is not a string
    /// is none.
    fn from_value(value: &serde_json::Value) -> Option<Self> {
        let object = value.as_object()?;
        let share = |key: &str| -> Option<u16> {
            let share = object.get(key)?.as_f64().filter(|v| v.is_finite())?;
            // Held to 0..=10 000 first, so the conversion cannot overflow.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            Some(share.clamp(0.0, f64::from(OVERLAY_POSITION_MAX)).round() as u16)
        };
        Some(Self { monitor: object.get("monitor").and_then(serde_json::Value::as_str).map(str::to_owned), x: share("x")?, y: share("y")? })
    }
}

/// `Settings.overlay_position` from a settings file: a value this build cannot read is no position,
/// never a reason to set the whole file aside ([`SettingsStore::load_or_quarantine`]).
fn lenient_overlay_position<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<OverlayPosition>, D::Error> {
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(OverlayPosition::from_value(&value))
}

/// A second key from a settings file (`Settings.translate_combo` and the two beside it): one this
/// build does not know is none.
fn lenient_combo<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<SoloCombo>, D::Error> {
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).ok())
}

fn default_translate_target() -> String {
    DEFAULT_TRANSLATE_TARGET.to_owned()
}

/// The ten built-in themes of the design system.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemeId {
    /// 明亮: flat white and ink. A new install's theme; a stored theme is kept, there is no
    /// migration.
    #[default]
    Light,
    /// 暗黑: its dark twin, flat charcoal.
    Dark,
    /// 暖纸 · 手稿.
    Warm,
    /// 石墨 · 仪表.
    Graphite,
    /// 澄空 · 玻璃: light glass over an aurora canvas.
    Glass,
    /// 夜空 · 玻璃: the dark glass twin of 澄空.
    GlassDark,
    /// 晨曦 · 玻璃: light glass over warm orange and pink.
    Dawn,
    /// 暮霞 · 玻璃: the dark twin of 晨曦.
    Dusk,
    /// 青岚 · 玻璃: light glass over blue-green and pale green.
    Mint,
    /// 深海 · 玻璃: the dark twin of 青岚.
    Deepsea,
}

impl ThemeId {
    /// Every theme, in the order the interface lists them.
    pub const ALL: [Self; 10] =
        [Self::Light, Self::Dark, Self::Glass, Self::GlassDark, Self::Dawn, Self::Dusk, Self::Mint, Self::Deepsea, Self::Warm, Self::Graphite];

    /// The theme a build that knows only the first six shows in this one's place: the glass theme
    /// of the same brightness for the four added later, the theme itself otherwise. What a paired
    /// device of another version reads goes through here (docs/dictation.md §20.8), and so does the
    /// settings file (docs/frontend.md §1): one theme name such a build does not know makes
    /// everything beside it unreadable.
    pub fn legacy(self) -> Self {
        match self {
            Self::Dawn | Self::Mint => Self::Glass,
            Self::Dusk | Self::Deepsea => Self::GlassDark,
            known @ (Self::Light | Self::Dark | Self::Warm | Self::Graphite | Self::Glass | Self::GlassDark) => known,
        }
    }
}

/// The two themes following the system switches between (`Settings.system_theme_pair`), named
/// after the light one.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SystemThemePair {
    /// 澄空 and 夜空.
    Glass,
    /// 晨曦 and 暮霞.
    Dawn,
    /// 青岚 and 深海.
    Mint,
    /// 明亮 and 暗黑, a new install's.
    Light,
}

impl SystemThemePair {
    /// What settings that name no pair mean: files written before there was a choice followed the
    /// system between 澄空 and 夜空.
    pub const fn unnamed() -> Self {
        Self::Glass
    }

    /// Whether the settings leave the pair out ([`Self::unnamed`]).
    pub fn is_unnamed(&self) -> bool {
        *self == Self::unnamed()
    }

    /// The pair's theme for a light or a dark system.
    pub fn theme(self, dark: bool) -> ThemeId {
        match (self, dark) {
            (Self::Glass, false) => ThemeId::Glass,
            (Self::Glass, true) => ThemeId::GlassDark,
            (Self::Dawn, false) => ThemeId::Dawn,
            (Self::Dawn, true) => ThemeId::Dusk,
            (Self::Mint, false) => ThemeId::Mint,
            (Self::Mint, true) => ThemeId::Deepsea,
            (Self::Light, false) => ThemeId::Light,
            (Self::Light, true) => ThemeId::Dark,
        }
    }
}

/// `Settings.system_theme_pair` from a settings file: a pair this build does not know reads as
/// none named.
fn lenient_theme_pair<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<SystemThemePair, D::Error> {
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or(SystemThemePair::unnamed()))
}

/// How far the user has been told that the built-in clean-up closes
/// (`Settings.refine_reminder`, docs/dictation.md §3.19). It only moves forward.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefineReminder {
    /// Not yet: the dialog comes the next time the main window opens.
    #[default]
    Unseen,
    /// The dialog, or the setup guide's page about it, was seen; the home page keeps its card.
    Reminded,
    /// The card was closed too.
    Dismissed,
}

impl RefineReminder {
    /// Not told yet: not written to the settings file.
    pub fn is_unseen(&self) -> bool {
        *self == Self::Unseen
    }
}

/// A reminder state from a settings file: one of a later version reads as not told yet.
fn lenient_reminder<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<RefineReminder, D::Error> {
    let value = <serde_json::Value as serde::Deserialize>::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// How the phone's talk button records (`Settings.phone_talk`, docs/dictation.md §20.11).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhoneTalkMode {
    /// Hold the button for the take; letting go sends it, sliding away first cancels it.
    #[default]
    Hold,
    /// Tap to start; tap again to send; a button beside it cancels.
    Tap,
}

/// How much dictation history is kept (docs/dictation.md §4).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct HistorySettings {
    /// Record takes at all; off keeps nothing new (what is already there stays until cleared).
    pub enabled: bool,
    /// Newest entries kept, [`crate::history::MIN_KEEP`]..=[`crate::history::MAX_ENTRIES`].
    pub keep: u32,
}

impl Default for HistorySettings {
    fn default() -> Self {
        Self { enabled: true, keep: crate::history::MAX_ENTRIES as u32 }
    }
}

/// The recordings kept so a take can be recognised again (docs/dictation.md §26).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioCacheSettings {
    /// Keep the newest takes' recordings; off deletes the kept ones. Nothing is kept while the
    /// history is off either.
    pub enabled: bool,
    /// Recordings kept, [`crate::audio_cache::MIN_KEEP`]..=[`crate::audio_cache::MAX_KEEP`].
    pub keep: u32,
    /// The most space they take, in MB of 1 000 000 bytes,
    /// [`crate::audio_cache::MIN_MB`]..=[`crate::audio_cache::MAX_MB`].
    pub max_mb: u32,
}

impl Default for AudioCacheSettings {
    fn default() -> Self {
        Self { enabled: true, keep: crate::audio_cache::DEFAULT_KEEP, max_mb: crate::audio_cache::DEFAULT_MAX_MB }
    }
}

/// The automatic backups (docs/dictation.md §4.6.1, user decision 2026-10-28): one a week, one
/// before an update installs and one before a replacing import, the newest five kept.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct BackupSettings {
    /// Make one every week. The one before an update and the one before a replacing import are
    /// made either way.
    pub weekly: bool,
    /// The folder they go to, an absolute path the folder dialog returned; `None`:
    /// `<data dir>/backups` ([`crate::backup::auto::default_folder`]).
    pub folder: Option<String>,
}

impl Default for BackupSettings {
    fn default() -> Self {
        Self { weekly: true, folder: None }
    }
}

/// Where a dictation take's audio comes from (docs/dictation.md §22).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordingSource {
    /// The microphone ([`Settings::microphone`]); the default.
    #[default]
    Microphone,
    /// What the computer plays: the output device's sound.
    System,
    /// The microphone and the computer's sound, mixed.
    Mixed,
}

impl RecordingSource {
    /// Wire / log name.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Microphone => "microphone",
            Self::System => "system",
            Self::Mixed => "mixed",
        }
    }

    /// Whether the microphone is part of it.
    pub const fn uses_microphone(self) -> bool {
        matches!(self, Self::Microphone | Self::Mixed)
    }

    /// Whether the computer's sound is part of it.
    pub const fn uses_output(self) -> bool {
        matches!(self, Self::System | Self::Mixed)
    }
}

/// The lengths a take may be limited to, in minutes ([`RecordingSettings::max_minutes`]).
pub const MAX_MINUTES_CHOICES: [u16; 7] = [1, 2, 5, 10, 30, 60, 120];
/// Default [`RecordingSettings::max_minutes`].
pub const DEFAULT_MAX_MINUTES: u16 = 10;

/// How the 「可以说话」 cue runs on a microphone take (docs/dictation.md §30.3): off (default),
/// audible tone once the microphone delivers its first samples, or a silent keep-alive output
/// stream without a tone or input-muting window.
///
/// The interface and the IPC name it `"off"` / `"on"` / `"silent"`. The settings file keeps the
/// switch versions before the silent cue read, `false` / `true`, with the silent cue in a key
/// beside it ([`SettingsStore::save`]); both forms read back. A name this version does not know
/// (a mode of a later one) reads as [`Self::Off`]: one name must not make the whole file
/// unreadable.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadySound {
    /// No cue output stream (default).
    #[default]
    Off,
    /// Play the short tone once the microphone delivers its first samples, then hold silence.
    On,
    /// Hold a silent output stream without playing a tone or muting the microphone.
    Silent,
}

impl<'de> serde::Deserialize<'de> for ReadySound {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl serde::de::Visitor<'_> for Visitor {
            type Value = ReadySound;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(r#""off", "on", "silent", or a boolean"#)
            }

            fn visit_bool<E: serde::de::Error>(self, value: bool) -> Result<Self::Value, E> {
                Ok(if value { ReadySound::On } else { ReadySound::Off })
            }

            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(match value {
                    "on" => ReadySound::On,
                    "silent" => ReadySound::Silent,
                    _ => ReadySound::Off,
                })
            }
        }
        deserializer.deserialize_any(Visitor)
    }
}

/// What a dictation take records and for how long (docs/dictation.md §22).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct RecordingSettings {
    /// The microphone, the computer's sound, or both.
    pub source: RecordingSource,
    /// The output device the computer's sound is recorded from (`system` / `mixed`): an id of
    /// `audio_outputs`; `None` follows the system's default output. A device that is not
    /// connected falls back to the default for that take, like the microphone.
    pub output_device: Option<String>,
    /// A take stops by itself after this many minutes: one of [`MAX_MINUTES_CHOICES`].
    pub max_minutes: u16,
    /// `mixed`: remove the microphone's echo of the computer's sound before the two are summed
    /// (docs/dictation.md §22.6). On by default; a settings file from before it has none and
    /// reads as on.
    pub echo_cancel: bool,
    /// How the 「可以说话」 cue runs on a take that records the microphone alone, on this computer
    /// (docs/dictation.md §30.3): off by default; a settings file from before it reads as off. The
    /// file keeps it as the switch older versions read ([`ReadySound`]).
    pub ready_sound: ReadySound,
}

impl Default for RecordingSettings {
    fn default() -> Self {
        Self { source: RecordingSource::Microphone, output_device: None, max_minutes: DEFAULT_MAX_MINUTES, echo_cancel: true, ready_sound: ReadySound::Off }
    }
}

impl RecordingSettings {
    /// How long a take records at most.
    pub fn max_duration(&self) -> Duration {
        Duration::from_secs(u64::from(self.max_minutes) * 60)
    }
}

/// `Settings.extra_recording_ms` of a new install (docs/dictation.md §30.4): the smallest of the
/// measured values that kept the last character of takes stopped 100 ms before the speech ended.
/// Settings files keep what they hold: one written before the setting existed reads as 0.
pub const DEFAULT_EXTRA_RECORDING_MS: u32 = 150;

/// User settings.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Settings {
    /// Schema version.
    pub schema: u16,
    /// UI theme.
    pub theme: ThemeId,
    /// Follow the OS light/dark preference: `system_theme_pair` says between which two themes, and
    /// `theme` keeps what the user chose before.
    pub follow_system_theme: bool,
    /// The themes following the system switches between; not written while it is 澄空 and 夜空, which
    /// is what files written before it mean.
    #[serde(default = "SystemThemePair::unnamed", skip_serializing_if = "SystemThemePair::is_unnamed", deserialize_with = "lenient_theme_pair")]
    pub system_theme_pair: SystemThemePair,
    /// Explicit relay override; `None` = build default (or no relay in release builds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
    /// Whether to use a relay at all.
    pub relay_enabled: bool,
    /// Global dictation hotkey in display form (`Ctrl+Alt+Space`); validated by [`crate::Hotkey`].
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    /// ASR / refine / inject configuration; absent in files written before the dictation pipeline.
    #[serde(default)]
    pub engines: EngineSettings,
    /// UI language; absent in files written before the language switch.
    #[serde(default)]
    pub locale: Locale,
    /// Check for updates on launch and download them in the background (desktop shell; needs an
    /// update source baked into the build). Off by default: the user opts in.
    #[serde(default)]
    pub auto_update: bool,
    /// How the hotkey drives a dictation (docs/dictation.md §13); absent in files written before
    /// the activation machine (= `hold`).
    #[serde(default)]
    pub activation: Activation,
    /// `hold_or_toggle`: a press released after this many milliseconds stops, a shorter one locks.
    #[serde(default = "default_hold_threshold_ms")]
    pub hold_threshold_ms: u32,
    /// Keep recording this long after a stop before the microphone closes (trailing syllables);
    /// `0` stops at once. A new install starts at [`DEFAULT_EXTRA_RECORDING_MS`]; a file written
    /// before the setting existed reads as 0.
    #[serde(default)]
    pub extra_recording_ms: u32,
    /// Which parts of a take's context may go to the LLM clean-up (docs/dictation.md §18.5):
    /// the app name (on) and the window title (off); absent in files written before scenes.
    #[serde(default)]
    pub context_sharing: ContextSharing,
    /// The voice-edit hotkey (docs/dictation.md §19) in display form; `None` switches voice edit
    /// off. Absent in files written before it (= [`crate::hotkey::DEFAULT_EDIT_HOTKEY`]); always
    /// serialised, so a switched-off hotkey stays off (`null`) instead of the default coming back.
    #[serde(default = "default_edit_hotkey")]
    pub edit_hotkey: Option<String>,
    /// The 复制上一条结果 hotkey (docs/dictation.md §28) in display form; `None` (the default, and
    /// files written before it) assigns none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_last_hotkey: Option<String>,
    /// The 从选中文字学习 hotkey (docs/dictation.md §35) in display form; `None` (the default, and
    /// files written before it) assigns none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learn_hotkey: Option<String>,
    /// The home hotkey (docs/dictation.md §36) in display form: a spoken command for the user's
    /// Home Assistant. `None` (the default, and files written before it) assigns none: the key is
    /// of use only once a Home Assistant is set up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_hotkey: Option<String>,
    /// The translation's own chord (docs/dictation.md §39.4) in display form; `None` (the default,
    /// and files written before it) assigns none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_hotkey: Option<String>,
    /// The question's own chord, likewise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_hotkey: Option<String>,
    /// The chord that translates the selected text (docs/dictation.md §39.11), likewise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_selection_hotkey: Option<String>,
    /// The lone-key trigger (docs/dictation.md §13.1): a right-hand modifier, Fn or a mouse button
    /// that drives a take on its own, next to [`Settings::hotkey`]; `None` (the default, and files
    /// written before it) = off.
    #[serde(default)]
    pub solo_key: Option<SoloKey>,
    /// The second key that makes a take the lone key started a translation (docs/dictation.md
    /// §13.1, §39.4); `None` (the default, and files written before it) assigns none. A key this
    /// build does not know counts as none.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_combo")]
    pub translate_combo: Option<SoloCombo>,
    /// The second key that makes it a question, likewise.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_combo")]
    pub ask_combo: Option<SoloCombo>,
    /// The second key that translates the selected text instead (docs/dictation.md §39.11), likewise.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_combo")]
    pub translate_selection_combo: Option<SoloCombo>,
    /// The translation and the assistant had keys on this computer before, given by the app or
    /// chosen by the user (docs/dictation.md §39.5): the app gives them none by itself again, so
    /// that keys the user took away stay away. Off, and not written, until then.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mode_keys_given: bool,
    /// The app gave this install the lone key or the keys that join it at the start after an update
    /// (docs/dictation.md §39.5), and the user has not closed the notice that says so. Off, and not
    /// written, for everyone else.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keys_notice: bool,
    /// The languages a translation can be written in (docs/dictation.md §39.2), in the user's
    /// order: one to eight language codes, none twice. Files written before it, and what is no
    /// language in an edited one: English and Chinese.
    #[serde(default = "default_translate_targets", deserialize_with = "crate::translation::lenient_targets")]
    pub translate_targets: Vec<String>,
    /// The one the next translation is written in; one of the list.
    #[serde(default = "default_translate_target", deserialize_with = "crate::translation::lenient_target")]
    pub translate_target: String,
    // Builds before 0.1.0 also wrote `lan_discovery` (docs/pairing.md 「只走中继」): ignored on load.
    /// Keep a pairing open on this desktop until turned off (docs/pairing.md 「常开配对」): a
    /// session always waits for a phone and is renewed before it lapses. Off by default.
    #[serde(default)]
    pub pairing_always_on: bool,
    /// The scene a take runs with where no foreground probe picks one (the phone, docs/dictation.md
    /// §18, user decision 2026-10-01): chosen on the phone's talk card; `None` (the default, and
    /// files written before it) = no scene. A scene that is gone counts as none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_scene: Option<uuid::Uuid>,
    /// How the phone's talk button records (docs/dictation.md §20.11, user request 2026-10-13):
    /// held down for the take (the default, and files written before it), or tapped to start and
    /// tapped again to stop. The desktop has no talk button and ignores it.
    #[serde(default)]
    pub phone_talk: PhoneTalkMode,
    /// History recording and retention.
    #[serde(default)]
    pub history: HistorySettings,
    /// The recordings kept for recognising a take again (docs/dictation.md §26); absent in files
    /// written before it (on, the newest 20, at most 200 MB).
    #[serde(default)]
    pub audio_cache: AudioCacheSettings,
    /// The automatic backups (docs/dictation.md §4.6.1); absent in files written before them (one
    /// a week, into `<data dir>/backups`).
    #[serde(default)]
    pub backup: BackupSettings,
    /// Where the dictation pill appears.
    #[serde(default)]
    pub overlay: OverlayPlacement,
    /// Where the user dragged the pill (docs/dictation.md §38); `None` (the default, and files
    /// written before it) puts it where `overlay` says. Choosing a placement clears it.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_overlay_position")]
    pub overlay_position: Option<OverlayPosition>,
    /// What the pill looks like (docs/dictation.md §39.6); not written while nothing differs from
    /// the default. Each of its values this build does not know reads as that value's default.
    #[serde(default, skip_serializing_if = "OverlayStyle::is_default", deserialize_with = "crate::overlay_style::lenient")]
    pub overlay_style: OverlayStyle,
    /// The microphone takes record from: a device id of `audio_devices` (the stable
    /// `host:identifier` the audio backend hands out); `None` (the default, and files written
    /// before it) follows the system's default input. A chosen device that is not connected falls
    /// back to the default for that take (the desktop shell's recorder).
    #[serde(default)]
    pub microphone: Option<String>,
    /// The source and the longest length of a dictation take (docs/dictation.md §22); absent in
    /// files written before it (the microphone, 10 minutes).
    #[serde(default)]
    pub recording: RecordingSettings,
    /// The local speech service the desktop app hosts (docs/dictation.md §23.6); off by default,
    /// and in files written before it.
    #[serde(default)]
    pub serve: ServeSettings,
    /// The proxy Voltip's connections go through (docs/dictation.md §24); absent in files written
    /// before it (= follow the system).
    #[serde(default)]
    pub proxy: ProxySettings,
    /// The local MCP service the desktop app hosts for the AI tools on this computer
    /// (docs/dictation.md §25); off by default, and in files written before it.
    #[serde(default)]
    pub mcp: crate::mcp::McpSettings,
    /// The user's Home Assistant (docs/dictation.md §36): its address and Assist pipeline; absent
    /// in files written before it (none set up). The token is in the keychain
    /// ([`HOME_TOKEN_ENTRY`]), never here.
    #[serde(default)]
    pub home: HomeSettings,
    /// The user closed the notice that the built-in clean-up stopped (docs/dictation.md §3.19): it
    /// does not come back. Off, and not written, until then.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refine_retired_seen: bool,
    /// How far the user has been told that the built-in clean-up closes (docs/dictation.md §3.19);
    /// not written until they were.
    #[serde(default, deserialize_with = "lenient_reminder", skip_serializing_if = "RefineReminder::is_unseen")]
    pub refine_reminder: RefineReminder,
    /// The setup guide opens by itself at the next start of this computer's app (docs/dictation.md
    /// §15.1): set for a new install ([`crate::CoreConfig::opens_setup_guide`]), cleared for good
    /// once the guide is left. Off, and not written, for everyone else. Of this computer alone: no
    /// backup carries it and no import changes it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub setup_guide_pending: bool,
}

/// The keychain entry of the manual proxy's password (docs/dictation.md §24).
pub const PROXY_PASSWORD_ENTRY: &str = "network-proxy-password";

/// The keychain entry of the Home Assistant token (docs/dictation.md §36): the key to the whole
/// house, kept apart from the providers' keys and never in the settings, a log, a backup or the
/// sync.
pub const HOME_TOKEN_ENTRY: &str = "home-assistant-token";

/// `Settings.home` (docs/dictation.md §36): where the user's Home Assistant is and which of its
/// Assist pipelines runs the commands. The token is in the keychain ([`HOME_TOKEN_ENTRY`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HomeSettings {
    /// Home Assistant's address, `http(s)://host[:port]` ([`crate::home::check_home_url`]); `None`:
    /// none set up.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The Assist pipeline's id; `None`: Home Assistant's preferred pipeline.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<String>,
}

impl HomeSettings {
    /// These settings checked and tidied as they are saved: the address trimmed, without a
    /// trailing `/`, by the address rule ([`crate::home::check_home_url`]: plain `http` only on the
    /// local network); the pipeline trimmed ([`crate::home::check_home_pipeline`]). A blank one of
    /// either is none. The error names the field, as the settings pane shows it (`home.url: …`).
    pub fn checked(&self) -> Result<Self, String> {
        let url = match self.url.as_deref().map(|url| url.trim().trim_end_matches('/')).filter(|url| !url.is_empty()) {
            Some(url) => {
                crate::home::check_home_url(url).map_err(|e| format!("home.url: {e}"))?;
                Some(url.to_owned())
            }
            None => None,
        };
        let pipeline = crate::home::check_home_pipeline(self.pipeline.as_deref().unwrap_or_default()).map_err(|e| format!("home.pipeline: {e}"))?;
        Ok(Self { url, pipeline })
    }
}

/// The Home Assistant token from the keychain ([`HOME_TOKEN_ENTRY`]). The app reads it at every
/// start, whether a Home Assistant is set up or not, so that an update hands it to the next build
/// like the provider keys (`voltip_identity::PerBuildStore`). A store that cannot be read leaves it
/// unset (and logs, without the token).
pub fn load_home_token(store: &dyn voltip_identity::SecretStore) -> Option<String> {
    match store.get(HOME_TOKEN_ENTRY) {
        Ok(value) => value.and_then(|bytes| String::from_utf8(bytes.to_vec()).ok()).filter(|token| !token.is_empty()),
        Err(e) => {
            tracing::warn!(error = %e, secret = HOME_TOKEN_ENTRY, backend = store.backend_name(), "secret store read failed; treating as unset");
            None
        }
    }
}

/// `Settings.proxy` (docs/dictation.md §24): how recognition, AI polish, model downloads,
/// feedback, update checks and downloads, and the WebSocket connections reach the network. The
/// password is in the keychain ([`PROXY_PASSWORD_ENTRY`]), never here.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProxySettings {
    /// Follow the system (the default), go direct, or use the proxy below.
    pub mode: ProxyMode,
    /// The manual proxy: `http://host:port`, `socks5://…` or `socks5h://…` (`host:port` is HTTP).
    /// Kept while another mode is chosen, so switching back finds it.
    pub server: Option<String>,
    /// The user name the manual proxy wants, if any.
    pub username: Option<String>,
    /// The hosts the manual proxy is not used for (comma-separated: hosts, domains with their
    /// subdomains, IP addresses, networks). This device's own addresses are never proxied.
    pub no_proxy: String,
}

/// `ProxySettings.mode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    /// The system's proxy: the environment, macOS's network settings, Windows' Internet Options,
    /// Android's network proxy.
    #[default]
    System,
    /// Direct, whatever the system says.
    Off,
    /// [`ProxySettings::server`].
    Manual,
}

impl ProxySettings {
    /// These settings checked and tidied as they are saved: the server as `scheme://host:port`,
    /// the user name trimmed, the no-proxy list comma-separated. The manual mode needs a server;
    /// the others keep the manual proxy's fields for later, checked all the same.
    pub fn checked(&self) -> Result<Self, voltip_net::ProxyError> {
        let username = self.username.as_deref().map(str::trim).filter(|u| !u.is_empty());
        if username.is_some_and(|u| u.len() > voltip_net::MAX_USERNAME_BYTES || u.contains(char::is_control)) {
            return Err(voltip_net::ProxyError::Username);
        }
        let no_proxy = voltip_net::parse_no_proxy(&self.no_proxy)?;
        let server = match self.server.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(server) => Some(voltip_net::ManualProxy::new(server, username, None, &no_proxy)?.address()),
            None if self.mode == ProxyMode::Manual => return Err(voltip_net::ProxyError::Empty),
            None => None,
        };
        Ok(Self { mode: self.mode, server, username: username.map(str::to_owned), no_proxy })
    }

    /// The plan these settings ask for, with the keychain's `password` for a manual proxy that
    /// signs in. A manual proxy that cannot be used says why ([`proxy_error_text`]).
    pub fn plan(&self, password: Option<&str>) -> Result<voltip_net::ProxyPlan, voltip_net::ProxyError> {
        Ok(match self.mode {
            ProxyMode::System => voltip_net::ProxyPlan::System,
            ProxyMode::Off => voltip_net::ProxyPlan::Off,
            ProxyMode::Manual => voltip_net::ProxyPlan::Manual(voltip_net::ManualProxy::new(
                self.server.as_deref().unwrap_or_default(),
                self.username.as_deref(),
                password,
                &self.no_proxy,
            )?),
        })
    }

    /// [`Self::plan`], or following the system when these settings cannot be used (a settings
    /// file edited by hand: the interface saves none such), with the reason to tell the user.
    pub fn plan_or_system(&self, password: Option<&str>) -> (voltip_net::ProxyPlan, Option<String>) {
        match self.plan(password) {
            Ok(plan) => (plan, None),
            Err(e) => {
                let (field, reason) = proxy_error(&e);
                tracing::warn!(field, error = %logged::variant(&e), "the proxy settings cannot be used; following the system's proxy");
                (voltip_net::ProxyPlan::System, Some(format!("代理设置无法使用，已改为跟随系统：{reason}")))
            }
        }
    }
}

/// Why a proxy setting cannot be used: the field (`proxy.server` …) and the reason, as the
/// settings pane shows it.
pub fn proxy_error(error: &voltip_net::ProxyError) -> (&'static str, String) {
    use voltip_net::ProxyError as E;
    match error {
        E::Empty => ("proxy.server", "手动代理需要填写代理地址".into()),
        E::Invalid(_) => ("proxy.server", "代理地址无效".into()),
        E::Scheme(scheme) => ("proxy.server", format!("不支持 {scheme} 代理，可以使用 http、socks5、socks5h")),
        E::Credentials => ("proxy.server", "地址中不要包含用户名或密码，请填写在用户名和密码中".into()),
        E::Port => ("proxy.server", "代理地址缺少端口，例如 127.0.0.1:7890".into()),
        E::Path => ("proxy.server", "代理地址只需要协议、主机和端口".into()),
        E::NoProxyEntry(entry) => ("proxy.no_proxy", format!("「{entry}」不是有效的主机、域名、IP 地址或网段")),
        E::NoProxyTooLong => ("proxy.no_proxy", "不使用代理的地址过多".into()),
        E::Username => ("proxy.username", "用户名无效".into()),
        E::Password => ("proxy.password", "密码过长".into()),
    }
}

/// [`proxy_error`] as one line, `field: reason`.
pub fn proxy_error_text(error: &voltip_net::ProxyError) -> String {
    let (field, reason) = proxy_error(error);
    format!("{field}: {reason}")
}

/// The manual proxy's password from the keychain ([`PROXY_PASSWORD_ENTRY`]). The app reads it at
/// start whatever the mode, so that an update hands it to the next build like the provider keys
/// (`voltip_identity::PerBuildStore`). A store that cannot be read leaves it unset (and logs).
pub fn load_proxy_password(store: &dyn voltip_identity::SecretStore) -> Option<String> {
    read_proxy_password(store, false)
}

/// [`load_proxy_password`] with no side effect ([`voltip_identity::SecretStore::peek`]), for the
/// local speech service, which shares the app's keychain items (docs/dictation.md §23).
pub fn peek_proxy_password(store: &dyn voltip_identity::SecretStore) -> Option<String> {
    read_proxy_password(store, true)
}

fn read_proxy_password(store: &dyn voltip_identity::SecretStore, read_only: bool) -> Option<String> {
    let read = if read_only { store.peek(PROXY_PASSWORD_ENTRY) } else { store.get(PROXY_PASSWORD_ENTRY) };
    match read {
        Ok(value) => value.and_then(|bytes| String::from_utf8(bytes.to_vec()).ok()).filter(|p| !p.is_empty()),
        Err(e) => {
            tracing::warn!(error = %e, secret = PROXY_PASSWORD_ENTRY, backend = store.backend_name(), "secret store read failed; treating as unset");
            None
        }
    }
}

/// `Settings.serve`: whether the app serves other programs on this computer, on which port, and
/// the processing its `voltip` requests get.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ServeSettings {
    /// Serve (only this computer: 127.0.0.1).
    pub enabled: bool,
    /// The port.
    pub port: u16,
    /// The preset of a `voltip` request; `None` follows the engines' (or the scene's).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<crate::presets::PresetId>,
    /// The scene of a `voltip` request; `None` = no scene. One that is gone counts as none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene: Option<uuid::Uuid>,
}

impl Default for ServeSettings {
    fn default() -> Self {
        Self { enabled: false, port: crate::serve::DEFAULT_PORT, preset: None, scene: None }
    }
}

/// Lowest port `SetServe` accepts (the ones below need privileges).
pub const MIN_SERVE_PORT: u16 = 1024;

/// Longest device id `SetMicrophone` accepts (cpal ids are a host name and an endpoint id: well
/// under this).
pub const MAX_MICROPHONE_ID_BYTES: usize = 1024;

fn default_hotkey() -> String {
    crate::hotkey::DEFAULT_HOTKEY.to_string()
}

fn default_edit_hotkey() -> Option<String> {
    Some(crate::hotkey::DEFAULT_EDIT_HOTKEY.to_string())
}

fn default_hold_threshold_ms() -> u32 {
    DEFAULT_HOLD_THRESHOLD_MS
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema: SETTINGS_SCHEMA,
            theme: ThemeId::default(),
            follow_system_theme: false,
            system_theme_pair: SystemThemePair::Light,
            relay_url: None,
            relay_enabled: true,
            hotkey: default_hotkey(),
            engines: EngineSettings::default(),
            locale: Locale::System,
            auto_update: false,
            activation: Activation::Hold,
            hold_threshold_ms: DEFAULT_HOLD_THRESHOLD_MS,
            extra_recording_ms: DEFAULT_EXTRA_RECORDING_MS,
            context_sharing: ContextSharing::default(),
            edit_hotkey: default_edit_hotkey(),
            copy_last_hotkey: None,
            learn_hotkey: None,
            home_hotkey: None,
            translate_hotkey: None,
            ask_hotkey: None,
            translate_selection_hotkey: None,
            solo_key: None,
            translate_combo: None,
            ask_combo: None,
            translate_selection_combo: None,
            mode_keys_given: false,
            keys_notice: false,
            translate_targets: default_translate_targets(),
            translate_target: default_translate_target(),
            pairing_always_on: false,
            pinned_scene: None,
            phone_talk: PhoneTalkMode::Hold,
            history: HistorySettings::default(),
            audio_cache: AudioCacheSettings::default(),
            backup: BackupSettings::default(),
            overlay: OverlayPlacement::Bottom,
            overlay_position: None,
            overlay_style: OverlayStyle::default(),
            microphone: None,
            recording: RecordingSettings::default(),
            serve: ServeSettings::default(),
            proxy: ProxySettings::default(),
            mcp: crate::mcp::McpSettings::default(),
            home: HomeSettings::default(),
            refine_retired_seen: false,
            refine_reminder: RefineReminder::Unseen,
            setup_guide_pending: false,
        }
    }
}

/// Consume both locale keys before decoding Settings, so a newer language cannot cause
/// quarantine. The in-memory settings and the IPC contract keep their typed locale and theme.
#[derive(Deserialize)]
struct StoredSettings {
    #[serde(default)]
    locale: serde_json::Value,
    #[serde(default)]
    preferred_locale: serde_json::Value,
    #[serde(default)]
    preferred_theme: serde_json::Value,
    #[serde(flatten)]
    settings: Settings,
}

/// Older versions only know the fallbacks in `settings.locale` and `settings.theme` and ignore the
/// extra fields; a choice they know has none.
#[derive(Serialize)]
struct CompatibleSettings {
    #[serde(flatten)]
    settings: Settings,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_locale: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred_theme: Option<ThemeId>,
}

/// The key beside `recording.ready_sound` in the settings file that says the cue is silent
/// (docs/dictation.md §30.3). Versions before the silent cue read `ready_sound` as a switch: a
/// name in its place would make the whole file unreadable to them, and they skip a key they do
/// not know.
const READY_SOUND_MODE: &str = "ready_sound_mode";

/// What the settings file says beside the cue's switch, read on its own: [`StoredSettings`] hands
/// the whole `recording` object to [`RecordingSettings`].
#[derive(Default, Deserialize)]
#[serde(default)]
struct StoredRecording {
    recording: StoredReadySound,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct StoredReadySound {
    ready_sound_mode: Option<String>,
}

/// `recording.ready_sound` as the file keeps it: the switch, on for the audible cue only, and
/// [`READY_SOUND_MODE`] for the silent one.
fn store_ready_sound(file: &mut serde_json::Value, mode: ReadySound) {
    let Some(recording) = file.get_mut("recording").and_then(serde_json::Value::as_object_mut) else { return };
    recording.insert("ready_sound".to_owned(), (mode == ReadySound::On).into());
    if mode == ReadySound::Silent {
        recording.insert(READY_SOUND_MODE.to_owned(), "silent".into());
    }
}

/// Loads / saves [`Settings`].
#[derive(Debug)]
pub struct SettingsStore {
    path: PathBuf,
}

impl SettingsStore {
    /// Store at `dir/settings.json`.
    pub fn new(dir: &Path) -> Self {
        Self { path: dir.join(SETTINGS_FILE_NAME) }
    }

    /// Load, or defaults when the file is absent. A corrupt file is an error, not silently reset.
    pub fn load(&self) -> Result<Settings, CoreError> {
        self.read().map_err(|why| CoreError::Settings(why.shown))
    }

    /// [`Self::load`], with the reason for the log beside the one that quotes the file.
    pub(crate) fn read(&self) -> Result<Settings, Told> {
        match std::fs::read(&self.path) {
            Ok(bytes) => {
                let StoredSettings { settings: mut s, locale, preferred_locale, preferred_theme } = serde_json::from_slice(&bytes)?;
                let fallback = locale.as_str().and_then(Locale::from_setting).unwrap_or_default();
                // An older build or a manual edit may have changed the fallback since the save.
                s.locale = preferred_locale.as_str().and_then(Locale::from_setting).filter(|p| p.legacy() == fallback).unwrap_or(fallback);
                // The same for the theme.
                if let Ok(theme) = serde_json::from_value::<ThemeId>(preferred_theme)
                    && theme.legacy() == s.theme
                {
                    s.theme = theme;
                }
                // And for the silent cue, while the switch beside it is still off.
                if s.recording.ready_sound == ReadySound::Off
                    && serde_json::from_slice::<StoredRecording>(&bytes).is_ok_and(|stored| stored.recording.ready_sound_mode.as_deref() == Some("silent"))
                {
                    s.recording.ready_sound = ReadySound::Silent;
                }
                if s.schema != SETTINGS_SCHEMA {
                    let why = format!("unsupported settings schema {}", s.schema);
                    return Err(Told { shown: why.clone(), logged: why });
                }
                crate::translation::tidy(&mut s);
                Ok(s)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(Told { shown: e.to_string(), logged: e.to_string() }),
        }
    }

    /// [`Self::load`], except that a corrupt or unsupported file does not stop the app from
    /// starting: the file is moved aside to `settings.json.corrupt-<unix seconds>` (never deleted,
    /// never overwritten) and the defaults are returned together with the reason, which quotes the
    /// file: its kind and place are logged here. A missing file is not a quarantine. I/O errors other than "not found" still fail:
    /// they say nothing about the file's content.
    pub fn load_or_quarantine(&self) -> Result<(Settings, Option<String>), CoreError> {
        match self.read() {
            Ok(settings) => Ok((settings, None)),
            Err(Told { shown: reason, logged }) if self.path.is_file() => {
                let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                let quarantine = self.path.with_file_name(format!("{SETTINGS_FILE_NAME}.corrupt-{stamp}"));
                std::fs::rename(&self.path, &quarantine).map_err(|e| CoreError::Settings(format!("{reason}; and moving the file aside failed: {e}")))?;
                tracing::warn!(why = %logged, moved_to = %quarantine.display(), "settings.json could not be read; starting with the defaults");
                Ok((Settings::default(), Some(format!("{reason}; the file was moved to {}", quarantine.display()))))
            }
            Err(why) => Err(CoreError::Settings(why.shown)),
        }
    }

    /// Nothing was ever saved here: no settings file, and none set aside by
    /// [`Self::load_or_quarantine`] in an earlier run. A first [`Self::save`] that was cut short
    /// leaves its temporary file and saved nothing. A directory that cannot be read counts as used.
    pub fn never_saved(&self) -> bool {
        let Some(dir) = self.path.parent() else { return false };
        let set_aside = |file: &std::ffi::OsStr| {
            Some(file) != self.temporary().file_name() && file.to_str().is_some_and(|name| name.starts_with(&format!("{SETTINGS_FILE_NAME}.")))
        };
        match std::fs::read_dir(dir) {
            Ok(entries) => !self.path.exists() && !entries.flatten().any(|e| set_aside(&e.file_name())),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        }
    }

    /// The file a save is written to before it takes the settings' name.
    fn temporary(&self) -> PathBuf {
        self.path.with_extension("json.tmp")
    }

    /// Save atomically, in a form older versions read: a language, a theme or a cue mode they do not
    /// know is written as one they do, with the choice in a key beside it they skip.
    pub fn save(&self, settings: &Settings) -> Result<(), CoreError> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| CoreError::Settings(e.to_string()))?;
        }
        let (locale, theme) = (settings.locale.legacy(), settings.theme.legacy());
        let mut file = if (locale, theme) != (settings.locale, settings.theme) {
            serde_json::to_value(CompatibleSettings {
                settings: Settings { locale, theme, ..settings.clone() },
                preferred_locale: (locale != settings.locale).then(|| settings.locale.setting()),
                preferred_theme: (theme != settings.theme).then_some(settings.theme),
            })
        } else {
            serde_json::to_value(settings)
        }
        .map_err(|e| CoreError::Settings(e.to_string()))?;
        store_ready_sound(&mut file, settings.recording.ready_sound);
        let bytes = serde_json::to_vec_pretty(&file).map_err(|e| CoreError::Settings(e.to_string()))?;
        let tmp = self.temporary();
        std::fs::write(&tmp, bytes).map_err(|e| CoreError::Settings(e.to_string()))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| CoreError::Settings(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every key of `script` survives a round trip through the schema (keys only: values may be
    /// normalised). A key the core no longer knows is dropped silently on load.
    fn assert_known_keys(script: &serde_json::Value, round: &serde_json::Value, at: &str) {
        let (Some(script), Some(round)) = (script.as_object(), round.as_object()) else { return };
        for (key, value) in script {
            let Some(kept) = round.get(key) else { panic!("{at}.{key}: not a settings key any more") };
            assert_known_keys(value, kept, &format!("{at}.{key}"));
        }
    }

    /// The smoke scripts write `settings.json` by hand. After the provider rework they still wrote
    /// `asr_kind` / `asr_url`, which load as nothing: the smoke that meant its mock ASR would have
    /// run the build's built-in service instead (2026-09-27).
    #[test]
    fn regression_the_smoke_scripts_write_the_current_settings_schema() {
        use crate::providers::ProviderId;
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        for (script, provider) in [("scripts/lib/smoke-dictation.sh", ProviderId::Custom), ("scripts/smoke-streaming-linux.sh", ProviderId::Local)] {
            let text = std::fs::read_to_string(root.join(script)).unwrap();
            let start = text.find("{\n  \"schema\": 1").unwrap_or_else(|| panic!("{script}: no settings heredoc"));
            let len = text[start..].find("\n}\n").unwrap() + 2;
            // `${learn}`: smoke-dictation.sh's optional 从选中文字学习 shortcut (docs/dictation.md §35).
            let json = text[start..start + len]
                .replace("$2", "http://127.0.0.1:9")
                .replace("${4:-false}", "false")
                .replace("${3:-paste}", "paste")
                .replace("${learn}", r#""learn_hotkey": "Ctrl+Alt+L","#);
            let written: serde_json::Value = serde_json::from_str(&json).unwrap_or_else(|e| panic!("{script}: {e}"));
            let settings: Settings = serde_json::from_value(written.clone()).unwrap();
            assert_eq!(settings.engines.asr_provider, provider, "{script}");
            assert_known_keys(&written, &serde_json::to_value(&settings).unwrap(), script);
        }
    }

    #[test]
    fn defaults_roundtrip_and_corruption_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        assert_eq!(store.load().unwrap(), Settings::default());
        let s = Settings { theme: ThemeId::Graphite, relay_url: Some("wss://x.example/ws".into()), ..Settings::default() };
        store.save(&s).unwrap();
        assert_eq!(store.load().unwrap(), s);
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), b"{").unwrap();
        assert!(matches!(store.load().unwrap_err(), CoreError::Settings(_)));
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":9,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        assert!(store.load().unwrap_err().to_string().contains("schema"));
        assert_eq!(serde_json::to_string(&ThemeId::Warm).unwrap(), r#""warm""#);
        assert!(format!("{store:?}").contains("settings.json"));
    }

    /// docs/frontend.md §1: a new install starts on 明亮, and following the system switches it between
    /// 明亮 and 暗黑; a file that names a theme keeps it (there is no migration), the earlier default
    /// 澄空 included.
    #[test]
    fn new_installs_start_on_light_and_a_stored_theme_is_kept() {
        let fresh = Settings::default();
        assert_eq!((fresh.theme, fresh.follow_system_theme, fresh.system_theme_pair), (ThemeId::Light, false, SystemThemePair::Light));
        assert_eq!(ThemeId::default(), ThemeId::Light);
        assert_eq!(serde_json::to_string(&ThemeId::Glass).unwrap(), r#""glass""#);
        assert_eq!(serde_json::to_string(&ThemeId::GlassDark).unwrap(), r#""glass_dark""#);
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        store.save(&fresh).unwrap();
        assert_eq!(store.load().unwrap(), fresh, "the pair of a new install is written, so it reads back as itself");
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"glass","follow_system_theme":true,"relay_enabled":true}"#).unwrap();
        let glass = store.load().unwrap();
        assert_eq!((glass.theme, glass.follow_system_theme, glass.system_theme_pair), (ThemeId::Glass, true, SystemThemePair::Glass));
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        assert_eq!(store.load().unwrap().theme, ThemeId::Light);
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"glass_dark","follow_system_theme":true,"relay_enabled":true}"#).unwrap();
        let s = store.load().unwrap();
        assert_eq!((s.theme, s.follow_system_theme), (ThemeId::GlassDark, true));
    }

    /// The four themes added after 0.3.3 have wire names of their own, the first six keep theirs, and
    /// each of the four has an older theme of the same brightness to stand in for it.
    #[test]
    fn every_theme_keeps_its_wire_name_and_has_one_an_older_build_knows() {
        let names: Vec<String> = ThemeId::ALL.iter().map(|theme| serde_json::to_value(theme).unwrap().as_str().unwrap().to_owned()).collect();
        assert_eq!(names, ["light", "dark", "glass", "glass_dark", "dawn", "dusk", "mint", "deepsea", "warm", "graphite"]);
        for theme in ThemeId::ALL {
            let legacy = theme.legacy();
            assert_eq!(legacy.legacy(), legacy, "{theme:?}: the stand-in is one every build knows");
        }
        assert_eq!([ThemeId::Dawn, ThemeId::Mint, ThemeId::Dusk, ThemeId::Deepsea].map(ThemeId::legacy), {
            use ThemeId::{Glass, GlassDark};
            [Glass, Glass, GlassDark, GlassDark]
        });
        assert_eq!(ThemeId::Warm.legacy(), ThemeId::Warm);
    }

    /// docs/frontend.md §1: a file written before the pairs follows the system between 澄空 and 夜空 as
    /// it did; that pair is not written, another one is, and one this build does not know falls back
    /// to it without losing the rest of the file.
    #[test]
    fn a_file_without_a_system_theme_pair_means_the_glass_one() {
        let dir = tempfile::tempdir().unwrap();
        let (store, path) = (SettingsStore::new(dir.path()), dir.path().join(SETTINGS_FILE_NAME));
        std::fs::write(&path, br#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":true}"#).unwrap();
        let old = store.load().unwrap();
        assert_eq!((old.theme, old.follow_system_theme, old.system_theme_pair), (ThemeId::Warm, true, SystemThemePair::Glass));
        store.save(&old).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("system_theme_pair"));
        let chosen = Settings { system_theme_pair: SystemThemePair::Mint, theme: ThemeId::Dusk, ..old };
        store.save(&chosen).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains(r#""system_theme_pair": "mint""#));
        assert_eq!(store.load().unwrap(), chosen);
        std::fs::write(&path, br#"{"schema":1,"theme":"dark","follow_system_theme":true,"relay_enabled":false,"system_theme_pair":"aurora"}"#).unwrap();
        let (read, quarantined) = store.load_or_quarantine().unwrap();
        assert_eq!((read.theme, read.relay_enabled, read.system_theme_pair, quarantined), (ThemeId::Dark, false, SystemThemePair::Glass, None));
        let pairs = [SystemThemePair::Light, SystemThemePair::Glass, SystemThemePair::Dawn, SystemThemePair::Mint];
        assert_eq!(pairs.map(|pair| serde_json::to_string(&pair).unwrap()), [r#""light""#, r#""glass""#, r#""dawn""#, r#""mint""#]);
        let themes: Vec<ThemeId> = pairs.into_iter().flat_map(|pair| [pair.theme(false), pair.theme(true)]).collect();
        assert_eq!(themes, ThemeId::ALL[..8], "every pair's light and dark theme, in the order the interface lists them");
    }

    /// docs/dictation.md §3.19: a file from before the notice existed reads as not closed, and the
    /// flag is written only once it is set.
    #[test]
    fn the_closed_notice_of_the_stopped_clean_up_is_kept_and_absent_until_then() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let path = dir.path().join(SETTINGS_FILE_NAME);
        std::fs::write(&path, br#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":false}"#).unwrap();
        let old = store.load().unwrap();
        assert!(!old.refine_retired_seen);
        assert!(old.engines.refine_enabled, "what an older file means does not change");
        store.save(&old).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("refine_retired_seen"));
        store.save(&Settings { refine_retired_seen: true, ..old }).unwrap();
        assert!(store.load().unwrap().refine_retired_seen);
    }

    /// docs/dictation.md §3.19: the reminder is written once there was one, and a state this version
    /// does not know costs nothing but the reminder.
    #[test]
    fn the_reminder_of_the_closing_is_kept_and_absent_until_then() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let path = dir.path().join(SETTINGS_FILE_NAME);
        store.save(&Settings::default()).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("refine_reminder"));
        for (state, name) in [(RefineReminder::Reminded, "reminded"), (RefineReminder::Dismissed, "dismissed")] {
            store.save(&Settings { refine_reminder: state, ..Settings::default() }).unwrap();
            assert!(std::fs::read_to_string(&path).unwrap().contains(&format!(r#""refine_reminder": "{name}""#)));
            assert_eq!(store.load().unwrap().refine_reminder, state);
        }
        assert!(RefineReminder::Unseen < RefineReminder::Reminded && RefineReminder::Reminded < RefineReminder::Dismissed);
        std::fs::write(&path, br#"{"schema":1,"theme":"dark","follow_system_theme":true,"relay_enabled":false,"refine_reminder":"snoozed"}"#).unwrap();
        let (read, quarantined) = store.load_or_quarantine().unwrap();
        assert_eq!((read.theme, read.refine_reminder, quarantined), (ThemeId::Dark, RefineReminder::Unseen, None));
    }

    /// docs/dictation.md §15.1: a file without the flag opens no setup guide, the flag is written
    /// only while the guide is still to open, and a version from before it reads the file as if the
    /// flag were not there.
    #[test]
    fn a_setup_guide_still_to_open_is_kept_and_an_older_reader_takes_no_notice_of_it() {
        /// What every settings file has had since the first version; like the versions before the
        /// flag, it says nothing about fields it does not know.
        #[derive(Deserialize)]
        struct OldSettings {
            schema: u16,
            theme: ThemeId,
            relay_enabled: bool,
            engines: EngineSettings,
        }
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let path = dir.path().join(SETTINGS_FILE_NAME);
        std::fs::write(&path, br#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":false}"#).unwrap();
        let old = store.load().unwrap();
        assert!(!old.setup_guide_pending, "someone who used the app before");
        store.save(&old).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("setup_guide_pending"));

        // With a stand-in for the language and the theme beside it too.
        for settings in [old.clone(), Settings { theme: ThemeId::Dawn, locale: Locale::ZhTw, ..old }] {
            let settings = Settings { setup_guide_pending: true, ..settings };
            store.save(&settings).unwrap();
            let bytes = std::fs::read(&path).unwrap();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["setup_guide_pending"], true);
            assert_eq!(store.load().unwrap(), settings);
            let read: OldSettings = serde_json::from_slice(&bytes).unwrap();
            assert_eq!((read.schema, read.theme, read.relay_enabled), (SETTINGS_SCHEMA, settings.theme.legacy(), false));
            assert_eq!(read.engines, settings.engines);
        }
    }

    /// Only a directory no settings were ever saved in is a new one: a saved file, and a corrupt one
    /// set aside by an earlier run, are not.
    #[test]
    fn a_directory_without_a_settings_file_was_never_saved_unless_one_was_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        assert!(SettingsStore::new(&dir.path().join("not-there-yet")).never_saved());
        let store = SettingsStore::new(dir.path());
        std::fs::write(dir.path().join("identity.json"), b"{}").unwrap();
        assert!(store.never_saved(), "other files say nothing about the settings");
        // What a first save leaves that was cut short before its file took its name.
        std::fs::write(dir.path().join("settings.json.tmp"), b"{").unwrap();
        assert!(store.never_saved(), "half a first save is none");
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), b"{").unwrap();
        assert!(!store.never_saved());
        store.load_or_quarantine().unwrap();
        assert!(!dir.path().join(SETTINGS_FILE_NAME).exists() && !store.never_saved(), "a corrupt file was set aside: an existing user");
    }

    /// A `settings.json` the app cannot parse (a hand edit, a crash mid-write, a value from a newer
    /// build) must not keep the app from starting (seen 2026-09-26: the setup hook panicked on an
    /// unknown `inject` variant). The file is moved aside, not deleted, and the defaults are used.
    #[test]
    fn regression_a_corrupt_settings_file_is_quarantined_and_the_app_starts_with_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        assert_eq!(store.load_or_quarantine().unwrap(), (Settings::default(), None), "no file: defaults, nothing to quarantine");
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"engines":{"inject":"clipboard"}}"#,
        )
        .unwrap();
        let (settings, note) = store.load_or_quarantine().unwrap();
        assert_eq!(settings, Settings::default());
        let note = note.expect("the reason is reported");
        assert!(note.contains("`clipboard`") && note.contains(".corrupt-"), "{note}");
        assert!(!dir.path().join(SETTINGS_FILE_NAME).exists(), "the bad file is gone from the live path");
        let quarantined: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("settings.json.corrupt-"))
            .collect();
        assert_eq!(quarantined.len(), 1, "exactly one quarantine copy: {quarantined:?}");
        assert!(std::fs::read_to_string(dir.path().join(&quarantined[0])).unwrap().contains("\"clipboard\""), "the user's bytes are kept verbatim");
        let good = Settings { theme: ThemeId::Graphite, ..Settings::default() };
        store.save(&good).unwrap();
        assert_eq!(store.load_or_quarantine().unwrap(), (good, None), "a valid file is never touched");
    }

    /// docs/dictation.md §38: a file written before the pill could be dragged has no
    /// `overlay_position`, and reads as none; none is not written, so an older build reads the file
    /// it always did.
    #[test]
    fn a_file_without_an_overlay_position_reads_as_none_and_none_is_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"overlay":"top"}"#,
        )
        .unwrap();
        let settings = store.load().unwrap();
        assert_eq!((settings.overlay, settings.overlay_position.clone()), (OverlayPlacement::Top, None));
        store.save(&settings).unwrap();
        let written = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(!written.contains("overlay_position"), "{written}");
        assert_eq!(settings.schema, SETTINGS_SCHEMA);
    }

    /// docs/dictation.md §38: a dragged pill's place comes back as it was saved.
    #[test]
    fn an_overlay_position_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        for position in
            [OverlayPosition { monitor: Some(r"\\.\DISPLAY2".into()), x: 0, y: OVERLAY_POSITION_MAX }, OverlayPosition { monitor: None, x: 2_500, y: 7_123 }]
        {
            let settings = Settings { overlay_position: Some(position), ..Settings::default() };
            store.save(&settings).unwrap();
            assert_eq!(store.load().unwrap(), settings);
        }
    }

    /// docs/dictation.md §38: a position this build cannot read (a hand edit, a newer build's
    /// shape) is no position, or is held to the range; it never sets the whole file aside, as an
    /// unknown placement would (`regression_a_corrupt_settings_file_is_quarantined_…`).
    #[test]
    fn an_overlay_position_of_the_wrong_kind_is_dropped_and_never_sets_the_file_aside() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let cases: [(&str, Option<OverlayPosition>); 7] = [
            (r#"{"x":-1,"y":1.5}"#, Some(OverlayPosition { monitor: None, x: 0, y: 2 })),
            (r#"{"x":70000,"y":10001,"monitor":"DELL U2720Q"}"#, Some(OverlayPosition { monitor: Some("DELL U2720Q".into()), x: 10_000, y: 10_000 })),
            (r#"{"x":10,"y":20,"monitor":5}"#, Some(OverlayPosition { monitor: None, x: 10, y: 20 })),
            (r#"{"x":"left","y":20}"#, None),
            (r#"{"x":10}"#, None),
            (r#"[1,2]"#, None),
            (r#"null"#, None),
        ];
        for (value, expected) in cases {
            std::fs::write(
                dir.path().join(SETTINGS_FILE_NAME),
                format!(r#"{{"schema":1,"theme":"dark","follow_system_theme":false,"relay_enabled":true,"overlay_position":{value}}}"#),
            )
            .unwrap();
            let (settings, note) = store.load_or_quarantine().unwrap();
            assert_eq!(note, None, "{value}: the file was set aside");
            assert_eq!(settings.theme, ThemeId::Dark, "{value}: the rest of the file was lost");
            assert_eq!(settings.overlay_position, expected, "{value}");
        }
    }

    /// A `settings.json` written before the dictation pipeline has no `engines` block (and no
    /// `hotkey`): it must load with the defaults, not fail or reset the user's other settings.
    #[test]
    fn regression_settings_without_engines_load_with_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"warm","follow_system_theme":true,"relay_enabled":false}"#).unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.theme, ThemeId::Warm);
        assert!(!s.relay_enabled);
        assert_eq!(s.hotkey, crate::DEFAULT_HOTKEY);
        assert_eq!(s.engines, EngineSettings::default());
        store.save(&s).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""engines""#) && text.contains(r#""refine_enabled": true"#), "{text}");
        let s2 = Settings { engines: EngineSettings { inject: crate::InjectMode::ClipboardOnly, ..EngineSettings::default() }, ..Settings::default() };
        store.save(&s2).unwrap();
        assert_eq!(store.load().unwrap(), s2);
    }

    /// A `settings.json` written before the language switch and the updater has neither `locale`
    /// nor `auto_update`: it loads with `system` / off, and the next save writes both keys in the
    /// kebab-case / snake_case forms `packages/shared/src/schema.ts` expects.
    #[test]
    fn regression_settings_without_locale_and_auto_update_load_with_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"dark","follow_system_theme":false,"relay_enabled":true,"hotkey":"Ctrl+Shift+D","engines":{"refine_enabled":false,"inject":"paste"}}"#,
        )
        .unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.locale, Locale::System);
        assert!(!s.auto_update, "auto-update is opt-in");
        assert_eq!(s.theme, ThemeId::Dark);
        assert!(!s.engines.refine_enabled, "other settings survive");
        store.save(&s).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""locale": "system""#) && text.contains(r#""auto_update": false"#), "{text}");
        let s2 = Settings { locale: Locale::ZhCn, auto_update: true, ..Settings::default() };
        store.save(&s2).unwrap();
        assert_eq!(store.load().unwrap(), s2);
        assert_eq!(serde_json::to_string(&Locale::ZhCn).unwrap(), r#""zh-cn""#);
        assert_eq!(serde_json::to_string(&Locale::En).unwrap(), r#""en""#);
        assert_eq!(serde_json::from_str::<Locale>(r#""system""#).unwrap(), Locale::System);
        assert!(serde_json::from_str::<Locale>(r#""zh_cn""#).is_err(), "only the kebab-case form is on the wire");
    }

    // PR #301: 0.3.3 quarantines the entire settings file on an unknown locale.
    #[test]
    fn regression_traditional_chinese_survives_restart_and_older_readers_keep_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let settings = Settings { locale: Locale::ZhTw, relay_enabled: false, auto_update: true, ..Settings::default() };
        assert_eq!(serde_json::to_value(&settings).unwrap()["locale"], "zh-tw");
        store.save(&settings).unwrap();
        let bytes = std::fs::read(&store.path).unwrap();
        // A pre-zh-TW reader ignores extra keys and must see a locale it knows.
        let legacy: Settings = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(legacy, Settings { locale: Locale::ZhCn, ..settings.clone() });
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["preferred_locale"], "zh-tw");
        assert_eq!(store.load().unwrap(), settings);
        for locale in [Locale::ZhCn, Locale::En, Locale::System] {
            let other = Settings { locale, ..settings.clone() };
            store.save(&other).unwrap();
            assert_eq!(store.load().unwrap(), other);
            // The settings and nothing beside them; the cue's switch as every version reads it
            // (docs/dictation.md §30.3).
            let mut written = serde_json::to_value(&other).unwrap();
            written["recording"]["ready_sound"] = false.into();
            assert_eq!(serde_json::from_slice::<serde_json::Value>(&std::fs::read(&store.path).unwrap()).unwrap(), written);
        }
    }

    // PR #301: a closed enum quarantined the entire file on the next language addition.
    #[test]
    fn regression_unknown_stored_locales_keep_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let settings = Settings { relay_enabled: false, auto_update: true, theme: ThemeId::Warm, ..Settings::default() };
        for (locale, preferred, expected) in [
            ("zh-cn", "zh-tw", Locale::ZhTw),
            ("en", "future-locale", Locale::En),
            ("future-locale", "another-new-language", Locale::System),
            ("en", "zh-tw", Locale::En), // A manual change of the fallback supersedes a stale preference.
        ] {
            let mut file = serde_json::to_value(&settings).unwrap();
            file["locale"] = locale.into();
            file["preferred_locale"] = preferred.into();
            std::fs::write(&store.path, serde_json::to_vec(&file).unwrap()).unwrap();
            let (read, warning) = store.load_or_quarantine().unwrap();
            assert!(warning.is_none(), "{warning:?}");
            assert_eq!(read, Settings { locale: expected, ..settings.clone() });
        }
    }

    /// 0.3.3 sets the whole settings file aside when it names a theme it does not know: going back to
    /// it after choosing 晨曦 lost the hotkey, the services and everything else.
    #[test]
    fn regression_a_newer_theme_survives_restart_and_older_readers_keep_other_settings() {
        #[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
        #[serde(rename_all = "snake_case")]
        enum OldTheme {
            Light,
            Dark,
            Warm,
            Graphite,
            Glass,
            GlassDark,
        }
        #[derive(Deserialize)]
        struct OldSettings {
            theme: OldTheme,
            relay_enabled: bool,
        }
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        for (theme, shown) in [
            (ThemeId::Dawn, OldTheme::Glass),
            (ThemeId::Mint, OldTheme::Glass),
            (ThemeId::Dusk, OldTheme::GlassDark),
            (ThemeId::Deepsea, OldTheme::GlassDark),
            (ThemeId::Warm, OldTheme::Warm),
        ] {
            // Together with a newer language: each keeps its own stand-in.
            for locale in [Locale::System, Locale::ZhTw] {
                let settings = Settings { theme, locale, relay_enabled: false, ..Settings::default() };
                store.save(&settings).unwrap();
                let old: OldSettings = serde_json::from_slice(&std::fs::read(&store.path).unwrap()).unwrap();
                assert_eq!((old.theme, old.relay_enabled), (shown, false));
                assert_eq!(store.load().unwrap(), settings);
            }
        }
        // A theme picked in the older build since then wins over the one kept beside it, and a name
        // this build does not know leaves the stand-in.
        for (theme, preferred, expected) in [
            ("warm", "dawn", ThemeId::Warm),
            ("glass_dark", "dawn", ThemeId::GlassDark),
            ("glass", "a-later-theme", ThemeId::Glass),
            ("dawn", "dawn", ThemeId::Dawn),
        ] {
            let mut file = serde_json::to_value(Settings { relay_enabled: false, ..Settings::default() }).unwrap();
            file["theme"] = theme.into();
            file["preferred_theme"] = preferred.into();
            std::fs::write(&store.path, serde_json::to_vec(&file).unwrap()).unwrap();
            let read = store.load().unwrap();
            assert_eq!((read.theme, read.relay_enabled), (expected, false), "{theme} / {preferred}");
        }
    }

    /// A `settings.json` written before scenes (docs/dictation.md §18.5) has no `context_sharing`:
    /// it loads with the app name shared and the window title not, and the next save writes both.
    /// docs/dictation.md §23.6: a file written before the local speech service has it off on
    /// its default port; what is set survives a save.
    #[test]
    fn the_service_settings_default_to_off_and_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"warm","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.serve, ServeSettings { enabled: false, port: crate::serve::DEFAULT_PORT, preset: None, scene: None });
        let id = uuid::Uuid::new_v4();
        let serve = ServeSettings {
            enabled: true,
            port: 48000,
            preset: Some(crate::presets::PresetId::Builtin(crate::presets::BuiltinPreset::Prompt)),
            scene: Some(id),
        };
        store.save(&Settings { serve: serve.clone(), ..s }).unwrap();
        assert_eq!(store.load().unwrap().serve, serve);
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""preset": "prompt""#), "{text}");
    }

    #[test]
    fn regression_settings_without_context_sharing_load_with_the_private_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"warm","follow_system_theme":false,"relay_enabled":true,"activation":"toggle"}"#,
        )
        .unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.context_sharing, ContextSharing { app_name: true, window_title: false });
        assert_eq!(s.activation, Activation::Toggle, "other settings survive");
        store.save(&s).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""context_sharing": {"#) && text.contains(r#""window_title": false"#), "{text}");
        let s2 = Settings { context_sharing: ContextSharing { app_name: false, window_title: true }, ..Settings::default() };
        store.save(&s2).unwrap();
        assert_eq!(store.load().unwrap(), s2);
    }

    /// docs/dictation.md §30.4: a new install keeps the microphone open 150 ms after the stop (the
    /// measured default); a settings file already written keeps its value, 0 included, and one
    /// written before the setting existed reads as 0, as that install recorded.
    #[test]
    fn a_new_install_keeps_recording_150_ms_after_the_stop_and_an_existing_one_keeps_its_value() {
        assert_eq!(Settings::default().extra_recording_ms, DEFAULT_EXTRA_RECORDING_MS);
        assert_eq!(DEFAULT_EXTRA_RECORDING_MS, 150);
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        assert_eq!(store.load().unwrap().extra_recording_ms, 150, "no settings file yet: a new install");
        store.save(&Settings { extra_recording_ms: 0, ..Settings::default() }).unwrap();
        assert_eq!(store.load().unwrap().extra_recording_ms, 0, "an install that stops at once keeps doing so");
        let older = r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#;
        assert_eq!(serde_json::from_str::<Settings>(older).unwrap().extra_recording_ms, 0);
    }

    /// A `settings.json` written before the activation machine (docs/dictation.md §13) has no
    /// `activation` / `hold_threshold_ms` / `extra_recording_ms`: it loads as `hold` / 300 / 0, the
    /// next save writes the three keys in the snake_case forms the TypeScript schema expects, and
    /// a file with the new keys round-trips.
    #[test]
    fn regression_settings_without_activation_load_with_hold_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"warm","follow_system_theme":false,"relay_enabled":true,"hotkey":"Ctrl+Alt+Space","engines":{"refine_enabled":true,"inject":"paste"},"locale":"en","auto_update":true}"#,
        )
        .unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.activation, Activation::Hold);
        assert_eq!(s.hold_threshold_ms, 300);
        assert_eq!(s.extra_recording_ms, 0);
        assert_eq!((s.theme, s.locale, s.auto_update), (ThemeId::Warm, Locale::En, true), "other settings survive");
        store.save(&s).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(
            text.contains(r#""activation": "hold""#) && text.contains(r#""hold_threshold_ms": 300"#) && text.contains(r#""extra_recording_ms": 0"#),
            "{text}"
        );
        let s2 = Settings { activation: Activation::HoldOrToggle, hold_threshold_ms: 450, extra_recording_ms: 200, ..Settings::default() };
        store.save(&s2).unwrap();
        assert_eq!(store.load().unwrap(), s2);
        assert!(std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap().contains(r#""activation": "hold_or_toggle""#));
        assert!(
            serde_json::from_str::<Settings>(r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"activation":"press"}"#).is_err()
        );
    }

    /// docs/dictation.md §19: a `settings.json` written before voice edit reads with the default
    /// edit hotkey; switching it off persists `null` (not a missing key that would bring the
    /// default back on the next start), and a chosen chord round-trips.
    #[test]
    fn regression_settings_without_edit_hotkey_load_with_the_default_and_null_stays_off() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"hotkey":"Ctrl+Alt+Space"}"#,
        )
        .unwrap();
        let s = store.load().unwrap();
        assert_eq!(s.edit_hotkey.as_deref(), Some(crate::hotkey::DEFAULT_EDIT_HOTKEY));
        assert_eq!(Settings::default().edit_hotkey.as_deref(), Some("Ctrl+Alt+E"));
        let off = Settings { edit_hotkey: None, ..s };
        store.save(&off).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""edit_hotkey": null"#), "switched off is written out: {text}");
        assert_eq!(store.load().unwrap().edit_hotkey, None, "and stays off");
        let chosen = Settings { edit_hotkey: Some("Ctrl+Shift+E".into()), ..Settings::default() };
        store.save(&chosen).unwrap();
        assert_eq!(store.load().unwrap(), chosen);
    }

    /// docs/dictation.md §13.1: files written before the lone-key trigger read with it off; a
    /// chosen key round-trips under its wire name, an unknown one is refused.
    #[test]
    fn settings_written_before_always_on_pairing_read_it_off() {
        let old: Settings = serde_json::from_str(r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        assert!(!old.pairing_always_on);
        assert!(!Settings::default().pairing_always_on);
    }

    /// A settings file from before 0.1.0 carries `lan_discovery` (docs/pairing.md 「只走中继」): it
    /// loads as before, and the next save leaves it out.
    #[test]
    fn regression_settings_with_the_old_lan_discovery_switch_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        store.save(&Settings { relay_enabled: true, pairing_always_on: true, ..Settings::default() }).unwrap();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        value["lan_discovery"] = serde_json::Value::Bool(false);
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        let loaded = store.load().unwrap();
        assert!(loaded.relay_enabled && loaded.pairing_always_on);
        store.save(&loaded).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("lan_discovery"));
    }

    #[test]
    fn regression_settings_without_a_microphone_follow_the_default_and_a_chosen_one_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        store.save(&Settings::default()).unwrap();
        assert_eq!(store.load().unwrap().microphone, None);
        let chosen = Settings { microphone: Some("wasapi:{0.0.1.00000000}.{c2}".into()), ..Settings::default() };
        store.save(&chosen).unwrap();
        assert_eq!(store.load().unwrap().microphone.as_deref(), Some("wasapi:{0.0.1.00000000}.{c2}"));
        // A file written before the setting reads as the default input.
        let old: Settings = serde_json::from_str(r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        assert_eq!(old.microphone, None);
    }

    #[test]
    fn settings_without_solo_key_read_it_off_and_a_chosen_key_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        assert_eq!(store.load().unwrap().solo_key, None);
        let chosen = Settings { solo_key: Some(SoloKey::MouseBack), ..Settings::default() };
        store.save(&chosen).unwrap();
        assert!(std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap().contains(r#""solo_key": "mouse_back""#));
        assert_eq!(store.load().unwrap(), chosen);
        assert!(
            serde_json::from_str::<Settings>(r#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true,"solo_key":"caps_lock"}"#)
                .is_err()
        );
    }

    /// docs/dictation.md §39: a file written before translation and question reads every setting it
    /// holds as it was, with no second key, no chord for either and the default target languages;
    /// the interface's look is the default, and neither take is noted as given a key. None of the
    /// unset ones is written.
    #[test]
    fn regression_a_file_from_before_translation_reads_unchanged_field_by_field() {
        const NEW: [&str; 8] =
            ["translate_combo", "ask_combo", "translate_hotkey", "ask_hotkey", "mode_keys_given", "translate_targets", "translate_target", "overlay_style"];
        let dir = tempfile::tempdir().unwrap();
        let (store, path) = (SettingsStore::new(dir.path()), dir.path().join(SETTINGS_FILE_NAME));
        let old = Settings {
            theme: ThemeId::Dark,
            relay_enabled: false,
            hotkey: "Ctrl+Shift+D".into(),
            edit_hotkey: None,
            learn_hotkey: Some("Ctrl+Alt+L".into()),
            copy_last_hotkey: Some("Ctrl+Alt+C".into()),
            home_hotkey: Some("Ctrl+Alt+H".into()),
            solo_key: Some(SoloKey::MouseBack),
            activation: Activation::Hold,
            extra_recording_ms: 300,
            microphone: Some("mic".into()),
            engines: EngineSettings { refine_enabled: false, output_language: Some("ja".into()), ..EngineSettings::default() },
            ..Settings::default()
        };
        store.save(&old).unwrap();
        let mut file: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let written: Vec<&str> = NEW.into_iter().filter(|key| file.get(key).is_some()).collect();
        assert_eq!(written, ["translate_targets", "translate_target"], "an unset key and the default look are not written");
        for key in NEW {
            file.as_object_mut().unwrap().remove(key);
        }
        std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        let (read, quarantined) = store.load_or_quarantine().unwrap();
        assert_eq!((read, quarantined), (old, None));
    }

    /// What this build does not know among the new settings — a second key or a look of a newer
    /// build, a hand-edited list — falls back by itself; the rest of the file is read.
    #[test]
    fn an_unknown_second_key_look_or_language_never_sets_the_file_aside() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            r##"{"schema":1,"theme":"dark","follow_system_theme":false,"relay_enabled":false,"solo_key":"right_alt","translate_combo":"f13","ask_combo":"space",
                "translate_targets":["JA","ja","source",7,"en"],"translate_target":"ko","ask_hotkey":"Ctrl+Alt+Q",
                "overlay_style":{"layout":"round","wave":"dots","color":"#0a84ff","size":4}}"##,
        )
        .unwrap();
        let (read, quarantined) = store.load_or_quarantine().unwrap();
        assert_eq!(quarantined, None);
        assert_eq!((read.theme, read.relay_enabled, read.solo_key), (ThemeId::Dark, false, Some(SoloKey::RightAlt)));
        assert_eq!((read.translate_combo, read.ask_combo, read.ask_hotkey.as_deref()), (None, Some(SoloCombo::Space), Some("Ctrl+Alt+Q")));
        assert_eq!((read.translate_targets.clone(), read.translate_target.as_str()), (vec!["ja".to_owned(), "en".to_owned()], "ja"));
        assert_eq!(read.overlay_style.wave, OverlayWave::Dots);
        assert_eq!(read.overlay_style.color, OverlayColor::parse("#0a84ff").unwrap());
        assert_eq!((read.overlay_style.layout, read.overlay_style.size), (OverlayLayout::default(), OverlaySize::default()));
        store.save(&read).unwrap();
        assert_eq!(store.load().unwrap(), read, "and it round-trips");
    }

    /// docs/dictation.md §36: a file written before the home take reads with no home hotkey and no
    /// Home Assistant; neither is written while unset, a chosen hotkey and Home Assistant
    /// round-trip, and the token never reaches the file.
    #[test]
    fn settings_without_home_assistant_read_none_and_a_chosen_one_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(dir.path().join(SETTINGS_FILE_NAME), br#"{"schema":1,"theme":"light","follow_system_theme":false,"relay_enabled":true}"#).unwrap();
        let old = store.load().unwrap();
        assert_eq!((old.home_hotkey.as_deref(), &old.home), (None, &HomeSettings::default()));
        assert_eq!(Settings::default().home_hotkey, None, "unassigned by default");
        store.save(&Settings::default()).unwrap();
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(!text.contains("home_hotkey"), "unassigned is not written: {text}");
        assert!(text.contains(r#""home": {}"#), "nothing set up: {text}");
        let chosen = Settings {
            home_hotkey: Some("Ctrl+Alt+H".into()),
            home: HomeSettings { url: Some("http://192.168.1.20:8123".into()), pipeline: Some("01hx3k9".into()) },
            ..Settings::default()
        };
        store.save(&chosen).unwrap();
        assert_eq!(store.load().unwrap(), chosen);
        let text = std::fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains(r#""home_hotkey": "Ctrl+Alt+H""#) && text.contains(r#""url": "http://192.168.1.20:8123""#), "{text}");
        assert!(!text.contains("token"), "the token lives in the keychain only: {text}");
    }

    /// docs/dictation.md §36: the address is trimmed and loses a trailing `/`, plain http off the
    /// local network is refused, and a blank address or pipeline is none; every refusal names its
    /// field.
    #[test]
    fn home_settings_are_checked_and_tidied_as_they_are_saved() {
        let tidy = HomeSettings { url: Some("  http://192.168.1.20:8123/ ".into()), pipeline: Some(" 01hx3k9 ".into()) }.checked().unwrap();
        assert_eq!(tidy, HomeSettings { url: Some("http://192.168.1.20:8123".into()), pipeline: Some("01hx3k9".into()) });
        let blank = HomeSettings { url: Some("  ".into()), pipeline: Some("".into()) }.checked().unwrap();
        assert_eq!(blank, HomeSettings::default());
        assert_eq!(HomeSettings::default().checked().unwrap(), HomeSettings::default());
        let remote = HomeSettings { url: Some("https://ha.example.com/".into()), pipeline: None }.checked().unwrap();
        assert_eq!(remote.url.as_deref(), Some("https://ha.example.com"));
        for (settings, error) in [
            (
                HomeSettings { url: Some("http://ha.example.com:8123".into()), pipeline: None },
                "home.url: 只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https",
            ),
            (HomeSettings { url: Some("ws://192.168.1.20:8123".into()), pipeline: None }, "home.url: 只支持 http 和 https 地址"),
            (HomeSettings { url: Some("not a url".into()), pipeline: None }, "home.url: 地址无效"),
            (HomeSettings { url: None, pipeline: Some("Home Assistant".into()) }, "home.pipeline: 管线 ID 无效：最多 64 个字符，不含空格"),
        ] {
            assert_eq!(settings.checked().unwrap_err(), error);
        }
    }

    /// docs/dictation.md §36: the token is read from its own entry, apart from the providers'
    /// keys; an empty entry, one that is not text, or a store that cannot be read, is no token.
    #[test]
    fn the_home_token_is_read_from_its_own_entry() {
        use voltip_identity::SecretStore as _;
        let store = voltip_identity::MemorySecretStore::new();
        assert_eq!(load_home_token(&store), None);
        store.set(HOME_TOKEN_ENTRY, b"eyJ.token").unwrap();
        assert_eq!(load_home_token(&store).as_deref(), Some("eyJ.token"));
        assert_eq!(HOME_TOKEN_ENTRY, "home-assistant-token");
        assert!(!crate::providers::key_entries().contains(&HOME_TOKEN_ENTRY), "not one of the providers' keys");
        store.set(HOME_TOKEN_ENTRY, b"").unwrap();
        assert_eq!(load_home_token(&store), None, "an empty entry is none");
        store.set(HOME_TOKEN_ENTRY, &[0xff, 0xfe]).unwrap();
        assert_eq!(load_home_token(&store), None, "not text");
        store.set(HOME_TOKEN_ENTRY, b"eyJ.token").unwrap();
        store.set_unavailable(true);
        assert_eq!(load_home_token(&store), None, "a locked keychain is no token");
    }

    /// docs/dictation.md §30.3: `recording.ready_sound` round-trips `"off"` / `"on"` / `"silent"`,
    /// older settings files that stored a JSON boolean (`false` / `true`) still load cleanly, and
    /// a name of a later version reads as off.
    #[test]
    fn ready_sound_round_trips_and_accepts_legacy_booleans() {
        assert_eq!(RecordingSettings::default().ready_sound, ReadySound::Off);
        for (mode, json) in [(ReadySound::Off, r#""off""#), (ReadySound::On, r#""on""#), (ReadySound::Silent, r#""silent""#)] {
            assert_eq!(serde_json::to_string(&mode).unwrap(), json);
            assert_eq!(serde_json::from_str::<ReadySound>(json).unwrap(), mode);
        }
        let legacy_false: RecordingSettings = serde_json::from_str(r#"{"ready_sound":false}"#).unwrap();
        let legacy_true: RecordingSettings = serde_json::from_str(r#"{"ready_sound":true}"#).unwrap();
        let silent: RecordingSettings = serde_json::from_str(r#"{"ready_sound":"silent"}"#).unwrap();
        assert_eq!(legacy_false.ready_sound, ReadySound::Off);
        assert_eq!(legacy_true.ready_sound, ReadySound::On);
        assert_eq!(silent.ready_sound, ReadySound::Silent);
        let later: RecordingSettings = serde_json::from_str(r#"{"ready_sound":"beep"}"#).unwrap();
        assert_eq!(later.ready_sound, ReadySound::Off);
        assert!(serde_json::from_str::<RecordingSettings>(r#"{"ready_sound":1}"#).is_err());
    }

    /// docs/dictation.md §30.3: 0.4.0 reads `recording.ready_sound` as a switch (`bool`). A name in
    /// its place made the whole file unreadable to it, so a downgrade moved the file aside and
    /// started with the defaults (`load_or_quarantine`), every other setting lost. The file keeps
    /// the switch, on for the audible cue only, and says that the cue is silent in a key beside it
    /// that 0.4.0 does not know and skips.
    #[test]
    fn regression_a_version_before_the_silent_cue_still_reads_the_settings_file() {
        /// `RecordingSettings` as 0.4.0 reads it.
        #[derive(Deserialize)]
        struct OldRecording {
            source: RecordingSource,
            max_minutes: u16,
            echo_cancel: bool,
            ready_sound: bool,
        }
        /// What 0.4.0 reads beside it, as in the other tests of older readers.
        #[derive(Deserialize)]
        struct OldSettings {
            schema: u16,
            theme: ThemeId,
            relay_enabled: bool,
            recording: OldRecording,
        }
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        let recording = |ready_sound| RecordingSettings { max_minutes: 30, ready_sound, ..RecordingSettings::default() };
        let plain = Settings { relay_enabled: false, ..Settings::default() };
        // With a stand-in for the language and the theme beside it too.
        let stand_ins = Settings { theme: ThemeId::Dawn, locale: Locale::ZhTw, ..plain.clone() };
        for base in [plain, stand_ins] {
            for (mode, switch) in [(ReadySound::Off, false), (ReadySound::On, true), (ReadySound::Silent, false)] {
                let settings = Settings { recording: recording(mode), ..base.clone() };
                store.save(&settings).unwrap();
                let bytes = std::fs::read(&store.path).unwrap();
                let old: OldSettings = serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{mode:?}: 0.4.0 cannot read the file: {e}"));
                assert_eq!((old.schema, old.theme, old.relay_enabled), (SETTINGS_SCHEMA, settings.theme.legacy(), false), "{mode:?}");
                let read = (old.recording.source, old.recording.max_minutes, old.recording.echo_cancel, old.recording.ready_sound);
                assert_eq!(read, (RecordingSource::Microphone, 30, true, switch), "{mode:?}");
                let file: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                let silent = (mode == ReadySound::Silent).then(|| serde_json::json!("silent"));
                assert_eq!(file["recording"].get("ready_sound_mode"), silent.as_ref(), "{mode:?}: only the silent cue writes the key");
                assert_eq!(store.load().unwrap(), settings, "{mode:?}: this version reads its own choice back");
            }
        }
    }

    /// docs/dictation.md §30.3: what the key beside the switch means when the switch says otherwise
    /// or the key names a mode of a later version, and what is left once 0.4.0 saved the file (it
    /// drops the key it does not know).
    #[test]
    fn the_silent_cue_is_read_from_beside_the_switch_only_while_the_switch_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        for (recording, expected) in [
            (r#"{"ready_sound":false,"ready_sound_mode":"silent"}"#, ReadySound::Silent),
            (r#"{"ready_sound":false}"#, ReadySound::Off),
            (r#"{"ready_sound":true}"#, ReadySound::On),
            // Turned on by hand, or by a version that read the switch alone: the switch decides.
            (r#"{"ready_sound":true,"ready_sound_mode":"silent"}"#, ReadySound::On),
            (r#"{"ready_sound":false,"ready_sound_mode":"whisper"}"#, ReadySound::Off),
            (r#"{"ready_sound":false,"ready_sound_mode":7}"#, ReadySound::Off),
            // A file a build of this version wrote before the switch was kept.
            (r#"{"ready_sound":"silent"}"#, ReadySound::Silent),
        ] {
            let text = format!(r#"{{"schema":1,"theme":"dark","follow_system_theme":false,"relay_enabled":false,"recording":{recording}}}"#);
            std::fs::write(&store.path, text).unwrap();
            let (read, quarantined) = store.load_or_quarantine().unwrap();
            assert_eq!((read.recording.ready_sound, read.theme, quarantined), (expected, ThemeId::Dark, None), "{recording}");
        }
    }

    /// docs/dictation.md §30.3: a cue mode of a later version reads as off: one name this version
    /// does not know must not set the whole file aside.
    #[test]
    fn a_ready_sound_of_a_later_version_reads_as_off_and_keeps_the_rest_of_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path());
        std::fs::write(
            &store.path,
            br#"{"schema":1,"theme":"dark","follow_system_theme":false,"relay_enabled":false,"recording":{"max_minutes":30,"ready_sound":"beep"}}"#,
        )
        .unwrap();
        let (read, quarantined) = store.load_or_quarantine().unwrap();
        assert_eq!((read.recording.ready_sound, read.recording.max_minutes, read.theme, quarantined), (ReadySound::Off, 30, ThemeId::Dark, None));
    }
}

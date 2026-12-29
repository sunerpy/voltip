//! Command line of the desktop binary (docs/dictation.md §13).
//!
//! Two kinds of flags: remote controls for a running instance (`--toggle`, `--edit-toggle`,
//! `--home-toggle`, `--translate-toggle`, `--ask-toggle`, `--translate-selection`, `--cancel`,
//! `--quit`, `--copy-last`),
//! which the single-instance plugin forwards as `HotkeyEdge { source: cli }` (with `purpose: edit`
//! for the voice edit of docs/dictation.md §19, `purpose: home` for the home take of §36,
//! `translate`, `ask` and `translate_selection` for those of §39) / `DictationCancel` / an app exit / 复制上一条结果 (§28),
//! and which Wayland users bind to a compositor shortcut in place of a global hotkey; and
//! headless utilities (`--list-devices`, `--list-compute`, `--list-models`, `--download-model`,
//! `--transcribe-file`) that run
//! without a window, tray, hotkey or microphone and exit. `--start-hidden` starts the GUI without
//! the main window.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use clap::Parser;
pub use voltip_asr_local::cli::{ExitCode, TermsRule, download_model, list_compute, list_models};
use voltip_asr_local::{Compute, LocalDevice, LocalTranscriber, ModelStore, VadSegmenterFactory};
use voltip_core::dictation::long::{self, SEGMENT_ATTEMPTS};
use voltip_core::dictation::{Segment, SegmenterFactory, Transcriber as _};
use voltip_core::history::export::{SegmentText, srt};
use voltip_core::{ChineseScript, CoreConfig, DEFAULT_LOCAL_MODEL_ID, DictationError, EdgeSource, ProviderId, SettingsStore, TakeKind};
use voltip_tauri_bridge::UiCommand;

/// `voltip [FLAGS]`.
#[derive(Debug, Clone, PartialEq, Eq, Parser)]
#[command(name = "voltip", version = crate::APP_VERSION, about = "Voltip desktop: voice input with end-to-end encrypted device pairing.", disable_help_subcommand = true)]
pub struct Cli {
    /// Toggle dictation in the running instance (start; or stop and transcribe). Bind this to a
    /// compositor shortcut where no global hotkey exists (Wayland).
    #[arg(long, conflicts_with_all = ["cancel", "edit_toggle", "home_toggle", "list_devices", "list_models", "transcribe_file"])]
    pub toggle: bool,
    /// Toggle a voice edit of the selected text in the running instance (docs/dictation.md §19):
    /// start (the selection is copied at once), or stop and rewrite. Bind it to a compositor
    /// shortcut where no global hotkey exists (Wayland), preferably on key release.
    #[arg(long, conflicts_with_all = ["cancel", "list_devices", "list_models", "transcribe_file"])]
    pub edit_toggle: bool,
    /// Toggle a spoken command for your Home Assistant in the running instance (docs/dictation.md
    /// §36): start, or stop and hand the command to Home Assistant. Bind it to a compositor
    /// shortcut where no global hotkey exists (Wayland).
    #[arg(long, conflicts_with_all = ["cancel", "edit_toggle", "list_devices", "list_models", "transcribe_file"])]
    pub home_toggle: bool,
    /// Toggle a translation in the running instance (docs/dictation.md §39.2): start, or stop and
    /// insert what was said in the target language. Bind it to a compositor shortcut where no
    /// global hotkey exists (Wayland).
    #[arg(long, conflicts_with_all = ["cancel", "toggle", "edit_toggle", "home_toggle", "list_devices", "list_models", "transcribe_file"])]
    pub translate_toggle: bool,
    /// Toggle a spoken question in the running instance (docs/dictation.md §39.3), about the
    /// selected text when there is some: start (the selection is copied at once), or stop and
    /// answer. Bind it to a compositor shortcut where no global hotkey exists (Wayland), preferably
    /// on key release.
    #[arg(long, conflicts_with_all = ["cancel", "toggle", "edit_toggle", "home_toggle", "translate_toggle", "list_devices", "list_models", "transcribe_file"])]
    pub ask_toggle: bool,
    /// Translate the selected text in the running instance (docs/dictation.md §39.11): the
    /// translation is shown, and the same once more puts it in the text's place. Nothing is
    /// recorded. Bind it to a compositor shortcut where no global hotkey exists (Wayland),
    /// preferably on key release.
    #[arg(long, conflicts_with_all = ["cancel", "toggle", "edit_toggle", "home_toggle", "translate_toggle", "ask_toggle", "list_devices", "list_models", "transcribe_file"])]
    pub translate_selection: bool,
    /// Discard the running instance's recording or pending result.
    #[arg(long, conflicts_with_all = ["list_devices", "list_models", "transcribe_file"])]
    pub cancel: bool,
    /// Start without showing the main window (tray and hotkey only).
    #[arg(long, conflicts_with_all = ["list_devices", "list_models", "transcribe_file"])]
    pub start_hidden: bool,
    /// A login item is not a request to focus an already running application.
    #[arg(long, hide = true, conflicts_with_all = ["quit", "toggle", "cancel", "edit_toggle", "home_toggle", "translate_toggle", "ask_toggle", "translate_selection", "copy_last", "learn_selection"])]
    pub login_start: bool,
    /// Quit the running instance (what the tray's 退出 Voltip does); nothing happens when none runs.
    #[arg(long, conflicts_with_all = ["toggle", "edit_toggle", "home_toggle", "translate_toggle", "ask_toggle", "translate_selection", "cancel", "start_hidden", "list_devices", "list_compute", "list_models", "download_model", "transcribe_file"])]
    pub quit: bool,
    /// Put the running instance's newest result on the clipboard (复制上一条结果, docs/dictation.md
    /// §28); bind it to a compositor shortcut where no global hotkey exists (Wayland). Nothing
    /// happens when none runs.
    #[arg(long, conflicts_with_all = ["toggle", "edit_toggle", "home_toggle", "translate_toggle", "ask_toggle", "translate_selection", "cancel", "quit", "start_hidden", "list_devices", "list_compute", "list_models", "download_model", "transcribe_file"])]
    pub copy_last: bool,
    /// Have the running instance learn from the selected text (从选中文字学习, docs/dictation.md
    /// §35): the corrected text selected in another application; bind it to a compositor shortcut
    /// where no global hotkey exists (Wayland). Nothing happens when none runs.
    #[arg(long, conflicts_with_all = ["toggle", "edit_toggle", "home_toggle", "translate_toggle", "ask_toggle", "translate_selection", "cancel", "quit", "copy_last", "start_hidden", "list_devices", "list_compute", "list_models", "download_model", "transcribe_file"])]
    pub learn_selection: bool,
    /// Print the input devices (`id<TAB>name`, default first) and exit.
    #[arg(long, conflicts_with_all = ["list_models", "transcribe_file"])]
    pub list_devices: bool,
    /// Print what the local models can run on (`cpu<TAB>threads`, then one
    /// `gpu<TAB>name<TAB>description<TAB>kind<TAB>MiB` line per GPU this build drives) and exit.
    #[arg(long, conflicts_with_all = ["list_devices", "list_models", "transcribe_file", "download_model"])]
    pub list_compute: bool,
    /// Print the local model library (`id<TAB>state<TAB>name`) and exit.
    #[arg(long, conflicts_with_all = ["transcribe_file", "download_model"])]
    pub list_models: bool,
    /// Download (or resume) a catalogue model with the app's own downloader (build mirror, then
    /// huggingface.co, then hf-mirror.com; sha256-verified) and exit. Progress goes to stderr; on
    /// success stdout carries `id<TAB>installed<TAB>dir`.
    #[arg(long, value_name = "ID", conflicts_with_all = ["toggle", "cancel", "start_hidden", "list_devices", "transcribe_file"])]
    pub download_model: Option<String>,
    /// Transcribe an audio or video file with a local model and exit: WAV, MP3, AAC, M4A, FLAC,
    /// Ogg (Vorbis, Opus), MP4, MOV, MKV or WebM (of a video, its sound). Headless: no window, tray,
    /// hotkey or microphone. Exit 0 with the text on stdout; non-zero with an empty stdout when the
    /// model is not installed, the file cannot be read or decoded, or recognition fails.
    #[arg(long, value_name = "FILE")]
    pub transcribe_file: Option<PathBuf>,
    /// With --transcribe-file: also write the subtitles (SRT) to this file. The file is recognised
    /// in segments of 3 to 15 s; each line of a segment's text is a cue within its time.
    #[arg(long, value_name = "SRT", requires = "transcribe_file")]
    pub srt: Option<PathBuf>,
    /// Catalogue id of the local model for --transcribe-file (default: the model the settings
    /// select in local mode, else the catalogue default).
    #[arg(long, value_name = "ID", requires = "transcribe_file")]
    pub model: Option<String>,
    /// With --transcribe-file: print `{ "text", "model", "latency_ms", "backend" }` instead of the
    /// bare text.
    #[arg(long, requires = "transcribe_file")]
    pub json: bool,
    /// With --transcribe-file: where the model runs (`auto`, `cpu`, `gpu`; default: the settings).
    #[arg(long, value_name = "DEVICE", value_parser = parse_device, requires = "transcribe_file")]
    pub device: Option<LocalDevice>,
    /// With --transcribe-file --device gpu: the GPU by name (see --list-compute; default: the
    /// settings, else the first GPU).
    #[arg(long, value_name = "NAME", requires = "transcribe_file")]
    pub gpu: Option<String>,
    /// With --transcribe-file: inference threads (default: the settings, else the engine's own).
    #[arg(long, value_name = "N", value_parser = clap::value_parser!(u16).range(1..=i64::from(voltip_core::MAX_LOCAL_THREADS)), requires = "transcribe_file")]
    pub threads: Option<u16>,
    /// macOS: have the running Voltip install a newer signed .app.tar.gz with its adjacent .sig.
    #[cfg(any(target_os = "macos", test))]
    #[arg(long, exclusive = true, value_name = "PACKAGE")]
    pub install_update: Option<PathBuf>,
    /// macOS: install a signed test build the same way, also accepting the current version.
    #[cfg(any(target_os = "macos", test))]
    #[arg(long, exclusive = true, value_name = "PACKAGE")]
    pub install_candidate: Option<PathBuf>,
    // Only the nonce goes through the single-instance plugin. Never a path or a key.
    #[cfg(any(target_os = "macos", test))]
    #[arg(long, exclusive = true, hide = true)]
    pub(crate) apply_staged_update: Option<String>,
}

fn parse_device(text: &str) -> Result<LocalDevice, String> {
    match text {
        "auto" => Ok(LocalDevice::Auto),
        "cpu" => Ok(LocalDevice::Cpu),
        "gpu" => Ok(LocalDevice::Gpu),
        other => Err(format!("{other}: expected auto, cpu or gpu")),
    }
}

/// What the running instance is asked to do by a second `voltip` invocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Remote {
    /// `--toggle` → `HotkeyEdge { pressed: true, source: cli }`.
    Toggle,
    /// `--edit-toggle` → `HotkeyEdge { pressed: true, source: cli, purpose: edit }`.
    EditToggle,
    /// `--home-toggle` → `HotkeyEdge { pressed: true, source: cli, purpose: home }`
    /// (docs/dictation.md §36).
    HomeToggle,
    /// `--translate-toggle` → `HotkeyEdge { pressed: true, source: cli, purpose: translate }`
    /// (docs/dictation.md §39.2).
    TranslateToggle,
    /// `--ask-toggle` → `HotkeyEdge { pressed: true, source: cli, purpose: ask }` (§39.3).
    AskToggle,
    /// `--translate-selection` → `HotkeyEdge { pressed: true, source: cli, purpose:
    /// translate_selection }` (§39.11).
    TranslateSelection,
    /// `--cancel` → `DictationCancel`.
    Cancel,
}

impl Remote {
    /// The bridge command for this remote control.
    pub fn command(self) -> UiCommand {
        let press =
            |purpose| UiCommand::HotkeyEdge { pressed: true, at_ms: voltip_core::now_ms(), source: EdgeSource::Cli, purpose, chorded: false, joined: None };
        match self {
            Self::Toggle => press(TakeKind::Dictation),
            Self::EditToggle => press(TakeKind::Edit),
            Self::HomeToggle => press(TakeKind::Home),
            Self::TranslateToggle => press(TakeKind::Translate),
            Self::AskToggle => press(TakeKind::Ask),
            Self::TranslateSelection => press(TakeKind::TranslateSelection),
            Self::Cancel => UiCommand::DictationCancel,
        }
    }
}

/// What the process should do for a parsed command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Run the GUI; `remote` is applied to the running instance instead when one exists.
    Gui {
        /// `--start-hidden`.
        start_hidden: bool,
        /// `--toggle` / `--edit-toggle` / `--home-toggle` / `--translate-toggle` / `--ask-toggle` /
        /// `--translate-selection` / `--cancel`.
        remote: Option<Remote>,
    },
    /// `--quit`: reach the running instance through the single-instance plugin (while the app is
    /// built), and exit either way without starting a GUI.
    Quit,
    /// `--copy-last`: the same way, for 复制上一条结果 (a new instance has no result yet).
    CopyLast,
    /// `--learn-selection`: the same way, for 从选中文字学习 (a new instance has no history open).
    LearnSelection,
    /// Ask the running Mac app to verify a local package and install it through its updater.
    #[cfg(any(target_os = "macos", test))]
    InstallUpdate {
        /// Path of the local signed updater archive.
        path: PathBuf,
        /// Explicit consent to install another build of the same version.
        candidate: bool,
    },
    /// The one-time request forwarded to the running Mac app.
    #[cfg(any(target_os = "macos", test))]
    ApplyStagedUpdate,
    /// `--list-devices`.
    ListDevices,
    /// `--list-compute`.
    ListCompute,
    /// `--list-models`.
    ListModels,
    /// `--download-model`.
    DownloadModel {
        /// Catalogue id.
        id: String,
    },
    /// `--transcribe-file`.
    TranscribeFile {
        /// The audio or video file.
        path: PathBuf,
        /// `--model`.
        model: Option<String>,
        /// `--json`.
        json: bool,
        /// `--srt`.
        srt: Option<PathBuf>,
        /// `--device` / `--gpu` / `--threads`, each `None` when absent (the settings decide).
        device: Option<LocalDevice>,
        /// `--gpu`.
        gpu: Option<String>,
        /// `--threads`.
        threads: Option<u16>,
    },
}

impl Action {
    /// The action as the log names it: never the files or names it was given.
    pub const fn name(&self) -> &'static str {
        match self {
            Self::Gui { .. } => "gui",
            Self::Quit => "quit",
            Self::CopyLast => "copy-last",
            Self::LearnSelection => "learn-selection",
            #[cfg(any(target_os = "macos", test))]
            Self::InstallUpdate { .. } => "install-update",
            #[cfg(any(target_os = "macos", test))]
            Self::ApplyStagedUpdate => "apply-staged-update",
            Self::ListDevices => "list-devices",
            Self::ListCompute => "list-compute",
            Self::ListModels => "list-models",
            Self::DownloadModel { .. } => "download-model",
            Self::TranscribeFile { .. } => "transcribe-file",
        }
    }
}

impl Cli {
    /// Parse `argv` (including the program name); a usage error is returned, not printed.
    pub fn parse_args<I, T>(args: I) -> Result<Self, clap::Error>
    where
        I: IntoIterator<Item = T>,
        T: Into<std::ffi::OsString> + Clone,
    {
        Self::try_parse_from(args)
    }

    /// The remote control carried by `argv`, if any (what the running instance applies when a
    /// second invocation reaches it through the single-instance plugin).
    pub fn remote(&self) -> Option<Remote> {
        if self.toggle {
            Some(Remote::Toggle)
        } else if self.edit_toggle {
            Some(Remote::EditToggle)
        } else if self.home_toggle {
            Some(Remote::HomeToggle)
        } else if self.translate_toggle {
            Some(Remote::TranslateToggle)
        } else if self.ask_toggle {
            Some(Remote::AskToggle)
        } else if self.translate_selection {
            Some(Remote::TranslateSelection)
        } else if self.cancel {
            Some(Remote::Cancel)
        } else {
            None
        }
    }

    /// What to do.
    pub fn action(&self) -> Action {
        #[cfg(any(target_os = "macos", test))]
        {
            if let Some(path) = self.install_update.as_ref().or(self.install_candidate.as_ref()) {
                return Action::InstallUpdate { path: path.clone(), candidate: self.install_candidate.is_some() };
            }
            if self.apply_staged_update.is_some() {
                return Action::ApplyStagedUpdate;
            }
        }
        if let Some(path) = &self.transcribe_file {
            return Action::TranscribeFile {
                path: path.clone(),
                model: self.model.clone(),
                json: self.json,
                srt: self.srt.clone(),
                device: self.device,
                gpu: self.gpu.clone(),
                threads: self.threads,
            };
        }
        if self.list_devices {
            return Action::ListDevices;
        }
        if self.list_compute {
            return Action::ListCompute;
        }
        if self.list_models {
            return Action::ListModels;
        }
        if let Some(id) = &self.download_model {
            return Action::DownloadModel { id: id.clone() };
        }
        if self.quit {
            return Action::Quit;
        }
        if self.copy_last {
            return Action::CopyLast;
        }
        if self.learn_selection {
            return Action::LearnSelection;
        }
        Action::Gui { start_hidden: self.start_hidden, remote: self.remote() }
    }
}

/// The remote control among the arguments a second instance forwarded ([`Remote`]), or `None` when
/// they carry nothing to apply (a plain second launch just focuses the running instance).
pub fn remote_from_args(args: &[String]) -> Option<Remote> {
    Cli::parse_args(args).ok().and_then(|cli| cli.remote())
}

/// Whether a second instance's arguments ask this one to quit (`--quit`).
pub fn quit_from_args(args: &[String]) -> bool {
    Cli::parse_args(args).is_ok_and(|cli| cli.quit)
}

/// Whether a second instance's arguments ask this one for 复制上一条结果 (`--copy-last`).
pub fn copy_last_from_args(args: &[String]) -> bool {
    Cli::parse_args(args).is_ok_and(|cli| cli.copy_last)
}

/// Whether a second instance's arguments ask this one for 从选中文字学习 (`--learn-selection`).
pub fn learn_selection_from_args(args: &[String]) -> bool {
    Cli::parse_args(args).is_ok_and(|cli| cli.learn_selection)
}

/// 2026-12-27: the signed Mac 0.4.0 → 0.4.0 test installation had no CLI update
/// action. Replacing the bundle directly caused three keychain authorisation requests.
#[test]
fn regression_signed_mac_packages_have_an_exclusive_install_action() {
    for flag in ["--install-update", "--install-candidate"] {
        let path = "Voltip_0.4.0_aarch64.app.tar.gz";
        let parsed = Cli::parse_args(["voltip", flag, path]);
        assert_eq!(parsed.map(|c| c.action()).ok(), Some(Action::InstallUpdate { path: path.into(), candidate: flag == "--install-candidate" }));
        assert!(Cli::parse_args(["voltip", flag]).is_err());
        for other in ["--quit", "--toggle", "--start-hidden", "--list-models"] {
            assert!(Cli::parse_args(["voltip", flag, path, other]).is_err());
        }
    }
    assert!(Cli::parse_args(["voltip", "--install-update", "one", "--install-candidate", "two"]).is_err());
}

/// What `--transcribe-file --json` prints.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct TranscribeOutput {
    /// Recognised text (trimmed).
    pub text: String,
    /// Catalogue id of the model that produced it.
    pub model: String,
    /// Wall time of the recognition (model load included on the first call).
    pub latency_ms: u64,
    /// The compute backend it ran on (`CPU`, `Metal`, `Vulkan0`, …).
    #[serde(default)]
    pub backend: String,
}

/// The local model `--transcribe-file` uses when `--model` is absent: the one the settings select
/// in local mode (the desktop's `settings.json` under `data_dir`), else the catalogue default.
pub fn default_model(data_dir: &Path) -> String {
    let settings = SettingsStore::new(data_dir).load().unwrap_or_default();
    let selected = settings.engines.local_model.as_deref().map(str::trim).filter(|s| !s.is_empty());
    match (settings.engines.asr_provider, selected) {
        (ProviderId::Local, Some(id)) => id.to_owned(),
        _ => DEFAULT_LOCAL_MODEL_ID.to_owned(),
    }
}

/// Recognise `path` with `transcriber` (already pointed at the model) and bring the text to
/// `script` like the pipeline does (docs/dictation.md §17): a WAV whole, as the recogniser reads
/// it. Errors are the core's `DictationError`s, mapped to exit codes by [`transcribe_file`].
pub async fn transcribe_path(
    transcriber: &LocalTranscriber,
    path: &Path,
    language: Option<&str>,
    script: ChineseScript,
) -> Result<TranscribeOutput, DictationError> {
    let wav = std::fs::read(path).map_err(|e| DictationError::Audio(format!("{}: {e}", path.display())))?;
    let started = Instant::now();
    let transcript = transcriber.transcribe(&wav, language, &[]).await?;
    Ok(TranscribeOutput {
        text: voltip_core::script::normalized(script, &transcript.text),
        model: transcriber.selected().to_owned(),
        latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        backend: transcriber.loaded_backend().unwrap_or_default(),
    })
}

/// What `--transcribe-file` reads and writes, beside the recogniser.
pub struct TranscribeArgs<'a> {
    /// The audio or video file.
    pub path: &'a Path,
    /// `--json`.
    pub json: bool,
    /// `--srt`: where the subtitles go.
    pub srt: Option<&'a Path>,
    /// The settings' language hint.
    pub language: Option<&'a str>,
    /// The settings' Chinese script (docs/dictation.md §17).
    pub script: ChineseScript,
    /// Cuts a decoded file into segments (the voice-activity model's, once installed); `None`: the
    /// core's own cutter.
    pub segmenter: Option<&'a dyn SegmenterFactory>,
}

/// Why `--transcribe-file` printed nothing: its input, or the rest.
enum Failure {
    /// The file could not be read (exit 2).
    Input(String),
    /// The model, the decoding, the recognition or the subtitles (exit 1).
    Other(String),
}

impl From<DictationError> for Failure {
    fn from(e: DictationError) -> Self {
        match e {
            DictationError::Audio(reason) => Self::Input(reason),
            e => Self::Other(e.to_string()),
        }
    }
}

/// A WAV file (`RIFF` … `WAVE`): read whole, as before the import (docs/dictation.md §31).
fn is_wav(path: &Path) -> bool {
    let mut head = [0u8; 12];
    std::fs::File::open(path).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head)).is_ok() && &head[..4] == b"RIFF" && &head[8..] == b"WAVE"
}

/// The selected model, installed: the check `transcribe` makes first, made before a long file is
/// decoded for nothing.
fn model_ready(transcriber: &LocalTranscriber) -> Result<(), Failure> {
    let models = ModelStore::new(transcriber.root()).scan();
    match models.iter().find(|m| m.id == transcriber.selected()) {
        None => Err(Failure::Other(DictationError::Asr(format!("本地模型不在目录中：{}", transcriber.selected())).to_string())),
        Some(m) if !m.state.is_installed() => Err(Failure::Other(DictationError::Asr(format!("本地模型未下载：{}", m.name)).to_string())),
        Some(_) => Ok(()),
    }
}

/// A decoded file under the system's temporary directory, removed when dropped.
struct TempPcm(PathBuf);

impl Drop for TempPcm {
    fn drop(&mut self) {
        for path in [self.0.clone(), self.0.with_extension("pcm.part")] {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// `args.path` decoded by the import's decoder (docs/dictation.md §31) into a temporary 16 kHz
/// mono file, and its length in samples. The model is checked first, so a missing one fails before
/// any decoding.
async fn decode(transcriber: &LocalTranscriber, args: &TranscribeArgs<'_>) -> Result<(TempPcm, u64), Failure> {
    model_ready(transcriber)?;
    let pcm = TempPcm(std::env::temp_dir().join(format!("voltip-transcribe-{}.pcm", uuid::Uuid::new_v4())));
    let (source, out) = (args.path.to_path_buf(), pcm.0.clone());
    let decoded = tokio::task::spawn_blocking(move || voltip_media::decode_to_pcm(&source, &out, &|_, _| {}, &voltip_core::CancelToken::new()))
        .await
        .map_err(|e| Failure::Other(e.to_string()))?
        .map_err(|e| match e {
            voltip_core::import::MediaError::Unreadable(reason) => Failure::Input(format!("{}: {reason}", args.path.display())),
            e => Failure::Other(format!("{}: {e}", args.path.display())),
        })?;
    Ok((pcm, decoded.samples))
}

/// A WAV without `--srt` (docs/dictation.md §31.7): decoded like every file, then recognised whole
/// in one request as before the import came, so a 16 kHz mono WAV gives the same text.
async fn transcribe_whole(transcriber: &LocalTranscriber, args: &TranscribeArgs<'_>) -> Result<TranscribeOutput, Failure> {
    let (pcm, samples) = decode(transcriber, args).await?;
    let wav = long::read_segment(&pcm.0, 0, samples).map_err(|e| Failure::Other(e.to_string()))?;
    let started = Instant::now();
    let transcript = transcriber.transcribe(&wav, args.language, &[]).await?;
    Ok(TranscribeOutput {
        text: voltip_core::script::normalized(args.script, &transcript.text),
        model: transcriber.selected().to_owned(),
        latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        backend: transcriber.loaded_backend().unwrap_or_default(),
    })
}

/// Any file the import reads (docs/dictation.md §31): decoded by the same decoder, cut into the
/// same 3–15 s segments, each recognised in at most two tries; the text joined as a long take's,
/// and the subtitles of the segments when asked.
async fn transcribe_media(transcriber: &LocalTranscriber, args: &TranscribeArgs<'_>) -> Result<(TranscribeOutput, Option<String>), Failure> {
    let (pcm, samples) = decode(transcriber, args).await?;
    let cuts = voltip_core::import::run::cut_points(&pcm.0, samples, args.segmenter).map_err(Failure::Other)?;
    let started = Instant::now();
    let mut segments = Vec::new();
    let mut start = 0;
    for end in cuts {
        let wav = long::read_segment(&pcm.0, start, end).map_err(|e| Failure::Other(e.to_string()))?;
        let mut answer = Err(DictationError::NoSpeech);
        for _ in 0..SEGMENT_ATTEMPTS {
            answer = long::recognize_segment(transcriber, &wav, args.language, &[], args.script, &voltip_core::usage::AsrCall::default()).await;
            if answer.is_ok() {
                break;
            }
        }
        let ms = |sample: u64| sample * 1000 / long::RATE;
        segments.push(Segment { text: answer?.text, refined: None, start_ms: ms(start), end_ms: ms(end) });
        start = end;
    }
    let pieces: Vec<(u64, u64, Option<String>)> = segments.iter().map(|s| (s.start_ms, s.end_ms, Some(s.text.clone()))).collect();
    let output = TranscribeOutput {
        text: long::assemble(&pieces, &[]),
        model: transcriber.selected().to_owned(),
        latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        backend: transcriber.loaded_backend().unwrap_or_default(),
    };
    Ok((output, args.srt.map(|_| srt(&segments, SegmentText::Raw))))
}

/// The whole `--transcribe-file` action over an injected transcriber: writes the text (or the
/// JSON) plus a newline to `out` on success, after the subtitles when `--srt` asks for them, and
/// nothing otherwise; the reason goes to `err`. Every file goes through the import's decoder; a WAV
/// without `--srt` is then recognised whole, as before ([`transcribe_whole`]), everything else in
/// the import's segments ([`transcribe_media`]). `main` maps the returned code to the process exit
/// status. Tests call this with a fake recogniser; the binary passes
/// `LocalTranscriber::new(models_root).select(model)`.
pub fn transcribe_file(transcriber: &LocalTranscriber, args: &TranscribeArgs<'_>, out: &mut dyn Write, err: &mut dyn Write) -> ExitCode {
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            let _ = writeln!(err, "voltip: runtime: {e}");
            return ExitCode::Failed;
        }
    };
    let result = if args.srt.is_none() && is_wav(args.path) {
        runtime.block_on(transcribe_whole(transcriber, args)).map(|output| (output, None))
    } else {
        runtime.block_on(transcribe_media(transcriber, args))
    };
    let result = result.and_then(|(output, subtitles)| match (args.srt, subtitles) {
        (Some(path), Some(subtitles)) => std::fs::write(path, subtitles).map(|()| output).map_err(|e| Failure::Other(format!("{}: {e}", path.display()))),
        _ => Ok(output),
    });
    match result {
        Ok(output) => {
            let line = if args.json { serde_json::to_string(&output).unwrap_or_else(|_| output.text.clone()) } else { output.text.clone() };
            let _ = writeln!(out, "{line}");
            ExitCode::Ok
        }
        Err(Failure::Input(reason)) => {
            let _ = writeln!(err, "voltip: {reason}");
            ExitCode::BadInput
        }
        Err(Failure::Other(reason)) => {
            let _ = writeln!(err, "voltip: {reason}");
            ExitCode::Failed
        }
    }
}

/// `--list-devices`: one line per input device, `id<TAB>name`, the default first and marked.
pub fn list_devices(out: &mut dyn Write, err: &mut dyn Write) -> ExitCode {
    match voltip_audio::list_input_devices() {
        Ok(devices) => {
            for d in devices {
                let _ = writeln!(out, "{}\t{}{}", d.id, d.name, if d.is_default { "\t(default)" } else { "" });
            }
            ExitCode::Ok
        }
        Err(e) => {
            let _ = writeln!(err, "voltip: audio: {e}");
            ExitCode::Failed
        }
    }
}

/// The proxy of a headless download (docs/dictation.md §24): the settings' proxy, its password read
/// from the keychain without a dialog when the manual proxy signs in.
fn network(data_dir: &Path, err: &mut dyn Write) -> std::sync::Arc<voltip_net::Network> {
    let proxy = SettingsStore::new(data_dir).load().unwrap_or_default().proxy;
    let signs_in = proxy.mode == voltip_core::ProxyMode::Manual && proxy.username.is_some();
    let password = if signs_in { voltip_core::peek_proxy_password(crate::secret_store().as_ref()) } else { None };
    let (plan, notice) = proxy.plan_or_system(password.as_deref());
    if let Some(notice) = notice {
        let _ = writeln!(err, "{notice}");
    }
    voltip_net::Network::with_plan(plan)
}

/// The compute choice of `--transcribe-file`: each flag given wins over the settings' value.
pub fn compute_for(settings: &voltip_core::EngineSettings, device: Option<LocalDevice>, gpu: Option<&str>, threads: Option<u16>) -> Compute {
    Compute {
        device: device.unwrap_or(settings.local_device),
        gpu: gpu.map(str::to_owned).or_else(|| settings.local_gpu.clone()),
        threads: threads.or(settings.local_threads).map(usize::from),
    }
}

/// Run a headless action and return its exit code. `data_dir` is the app data dir (`settings.json`
/// and the model library under `CoreConfig::models_root`).
pub fn run_headless(action: &Action, data_dir: &Path, out: &mut dyn Write, err: &mut dyn Write) -> ExitCode {
    let models_root = CoreConfig::new(data_dir.to_path_buf()).models_root;
    match action {
        Action::ListDevices => list_devices(out, err),
        Action::ListCompute => list_compute(out),
        Action::ListModels => list_models(&models_root, TermsRule::AgreedIn(data_dir), out),
        // docs/dictation.md §10.10: a model under terms once they were agreed to in the app.
        Action::DownloadModel { id } => {
            download_model(&ModelStore::new(models_root).with_network(&network(data_dir, err)), id, TermsRule::AgreedIn(data_dir), out, err)
        }
        Action::TranscribeFile { path, model, json, srt, device, gpu, threads } => {
            let settings = SettingsStore::new(data_dir).load().unwrap_or_default();
            let model = model.clone().unwrap_or_else(|| default_model(data_dir));
            let compute = compute_for(&settings.engines, *device, gpu.as_deref(), *threads);
            let transcriber = LocalTranscriber::new(models_root.clone()).select(&model).with_compute(compute);
            let segmenter = VadSegmenterFactory::new(models_root, None);
            let args = TranscribeArgs {
                path,
                json: *json,
                srt: srt.as_deref(),
                language: settings.engines.language.as_deref(),
                script: settings.engines.chinese_script,
                segmenter: Some(&segmenter),
            };
            transcribe_file(&transcriber, &args, out, err)
        }
        #[cfg(any(target_os = "macos", test))]
        Action::InstallUpdate { path, candidate } => crate::update::local::submit(path, *candidate, out, err),
        #[cfg(any(target_os = "macos", test))]
        Action::ApplyStagedUpdate => ExitCode::Failed,
        Action::Gui { .. } | Action::Quit | Action::CopyLast | Action::LearnSelection => ExitCode::Ok,
    }
}

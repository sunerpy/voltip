//! The real dictation ports (docs/dictation.md §1) the desktop plugs into the core: cpal
//! capture through `voltip-audio` (with the live 16 kHz tap of §11), HTTP speech-to-text through
//! `voltip-asr` (as `voltip-cloud` adapts it, shared with the phone) or offline speech-to-text
//! through `voltip-asr-local` (docs/dictation.md §10), the
//! streaming preview through `voltip-asr-local`'s Zipformer (§11), the Silero VAD trim in front
//! of the local recogniser (§12 `vad_trim`), HTTP clean-up through `voltip-refine` (`voltip-cloud`), clipboard +
//! paste through `voltip-inject`, and the foreground-application probe of §18 (Win32 / X11 /
//! AppKit, `crate::platform::PlatformProbe`) — and, for voice edit (§19), the selection copy
//! through the same inject crate and the rewrite through the same `RefineClient`. The core calls
//! [`AudioSource::start`], [`Capture::stop`], [`Injector::inject`], [`Injector::copy_selection`],
//! the probe and the streaming session on blocking threads. The output mode (§12) and the scenes
//! (§18) are the core's business: the shell only passes the recording cap the core asks for to the
//! recorder and the hints it builds to the refiner.

use std::path::PathBuf;
use std::sync::Arc;

use crate::app_names::AppNames;
use crate::audio::AudioHub;

use parking_lot::Mutex;
use voltip_asr_local::{LocalStreamingTranscriber, LocalTranscriber, ModelStore, VadSegmenterFactory};
use voltip_audio::{Backend, CaptureSource, CpalBackend, LiveConsumer, LiveTapConfig, PcmConsumer, PcmStreamConfig, ReadyCue, Recorder, RecorderConfig};
pub use voltip_cloud::{
    ASR_TIMEOUT, BuiltinPresetText, HttpRefiner, HttpServiceProbe, HttpTranscriber, PROBE_TIMEOUT, REFINE_TIMEOUT, Unconfigured, builtin_preset_body,
    builtin_preset_texts, prompt_hints, refine_preset,
};
use voltip_core::dictation::{
    AudioSource, Capture, CaptureOptions, ClipboardCode, DictationError, DictationPorts, EngineFactory, FocusReader, InjectNote, Injection, Injector,
    InsertSession, Inserted, LevelFrame, LivePcm, MAX_RECORDING, PcmStream, Recording, Refiner, SelectionTiming, Transcriber, Via,
};
use voltip_core::{ClipboardAfter, InjectMode, Modifier, ReadySound, RecordingSource, ResolvedEngines};
use voltip_identity::SecretStore;
use voltip_inject::{AfterPaste, ClipboardOnlyInjector, CopyOptions, FallbackCode, PasteOptions, PieceOutcome, RestoreTokens, SelectionSource};
use voltip_platform::{HostOs, InjectDecision, InjectPreflight};

/// A level frame as the core broadcasts it, from the audio crate's meter frame (same fields).
pub fn to_core_frame(f: voltip_audio::LevelFrame) -> LevelFrame {
    LevelFrame { rms_dbfs: f.rms_dbfs, peak_dbfs: f.peak_dbfs, clipping: f.clipping, sample_rate_hz: f.sample_rate_hz, channels: f.channels, seq: f.seq }
}

/// The reverse: what the webview's meter channel carries.
pub fn to_audio_frame(f: LevelFrame) -> voltip_audio::LevelFrame {
    voltip_audio::LevelFrame {
        rms_dbfs: f.rms_dbfs,
        peak_dbfs: f.peak_dbfs,
        clipping: f.clipping,
        sample_rate_hz: f.sample_rate_hz,
        channels: f.channels,
        seq: f.seq,
    }
}

/// Capture through [`voltip_audio::Recorder`] (mono 16 kHz WAV, the core's cap, 30 Hz levels): the
/// microphone, the computer's sound or both (docs/dictation.md §22). A long take keeps its first
/// [`MAX_RECORDING`] in memory and streams the whole take to the core.
/// Coordinates with the [`AudioHub`]: the hub releases its device meter before the recorder opens
/// the microphone and takes the recorder's level frames meanwhile, so the webview meters keep
/// moving and the device is never opened twice.
pub struct RecorderAudioSource {
    backend: Arc<dyn Backend + Send + Sync>,
    hub: Arc<AudioHub>,
}

impl RecorderAudioSource {
    /// The platform sound system (WASAPI / CoreAudio / ALSA).
    pub fn cpal(hub: Arc<AudioHub>) -> Self {
        Self::with_backend(Arc::new(CpalBackend::new()), hub)
    }

    /// Any backend (tests use `voltip_audio::FakeBackend`).
    pub fn with_backend(backend: Arc<dyn Backend + Send + Sync>, hub: Arc<AudioHub>) -> Self {
        Self { backend, hub }
    }
}

impl AudioSource for RecorderAudioSource {
    fn start(
        &self,
        device_id: Option<&str>,
        on_level: Box<dyn Fn(LevelFrame) + Send>,
        on_ready: Box<dyn FnOnce() + Send>,
        options: CaptureOptions,
    ) -> Result<Box<dyn Capture>, DictationError> {
        let live = options.live;
        let backend = self.backend.as_ref();
        let output_id = || output_or_default(backend, options.output_device.as_deref());
        let source = match options.source {
            RecordingSource::Microphone => CaptureSource::Microphone,
            RecordingSource::System => CaptureSource::System { output_id: output_id() },
            RecordingSource::Mixed => CaptureSource::Mixed { output_id: output_id(), echo_cancel: options.echo_cancel },
        };
        let config = RecorderConfig {
            device_id: if options.source.uses_microphone() { connected_or_default(backend, device_id) } else { None },
            live_tap: live.then(LiveTapConfig::default),
            // A long take (§22) keeps its first two minutes in memory; the core writes the whole
            // take to its recording file from the stream.
            max_duration: if options.long { options.max_duration.min(MAX_RECORDING) } else { options.max_duration },
            source,
            pcm_stream: options.long.then(PcmStreamConfig::default),
            // docs/dictation.md §30.3: the core asks for it on a microphone take when enabled.
            ready_cue: match options.ready_cue {
                ReadySound::Off => ReadyCue::Off,
                ReadySound::On => ReadyCue::On,
                ReadySound::Silent => ReadyCue::Silent,
            },
            ..RecorderConfig::default()
        };
        // Take the microphone from the level meter first; the hub fans our frames out from now on.
        self.hub.enter_capture();
        let hub = self.hub.clone();
        let recorder = Recorder::start_with_ready(
            self.backend.as_ref(),
            config,
            move |frame| {
                hub.push(frame);
                on_level(to_core_frame(frame));
            },
            on_ready,
        );
        let recorder = match recorder {
            Ok(r) => r,
            Err(e) => {
                // Give the microphone back to the meter subscribers.
                self.hub.leave_capture();
                tracing::warn!(kind = e.kind(), source = options.source.as_str(), live, long = options.long, "the recording did not start");
                return Err(DictationError::Audio(e.to_string()));
            }
        };
        tracing::info!(
            source = options.source.as_str(),
            live,
            long = options.long,
            max_duration = ?options.max_duration,
            ready_cue = ?options.ready_cue,
            "dictation capture started"
        );
        Ok(Box::new(RecorderCapture { recorder, hub: self.hub.clone() }))
    }
}

/// The device a take records from: the chosen one while it is connected, the system default once
/// it is not (unplugged, or a settings file from another machine). An enumeration that fails
/// leaves the choice to the recorder, which reports the real error.
pub fn connected_or_default(backend: &dyn Backend, device_id: Option<&str>) -> Option<String> {
    let id = device_id?;
    match backend.input_devices() {
        Ok(devices) if !devices.iter().any(|d| d.id == id) => {
            tracing::warn!("the chosen microphone is not connected; recording from the default input");
            None
        }
        _ => Some(id.to_owned()),
    }
}

/// The output device a take records the computer's sound from (docs/dictation.md §22): the chosen
/// one while it is there, the system default output once it is not.
pub fn output_or_default(backend: &dyn Backend, device_id: Option<&str>) -> Option<String> {
    let id = device_id?;
    match backend.output_devices() {
        Ok(devices) if !devices.iter().any(|d| d.id == id) => {
            tracing::warn!("the chosen output device is not connected; recording the default output");
            None
        }
        _ => Some(id.to_owned()),
    }
}

struct RecorderCapture {
    recorder: Recorder,
    hub: Arc<AudioHub>,
}

impl Capture for RecorderCapture {
    fn stop(self: Box<Self>) -> Result<Recording, DictationError> {
        let result = self
            .recorder
            .stop()
            .inspect_err(|e| tracing::warn!(kind = e.kind(), "the recording did not end as it should"))
            .map_err(|e| DictationError::Audio(e.to_string()));
        // The device is free again whatever happened to the recording.
        self.hub.leave_capture();
        let recording = result?;
        tracing::info!(duration_ms = recording.duration_ms, peak_dbfs = recording.peak_dbfs, truncated = recording.truncated, "dictation capture stopped");
        Ok(Recording { wav: recording.to_wav(), duration_ms: recording.duration_ms, sample_rate_hz: recording.sample_rate_hz })
    }

    fn live_pcm(&mut self) -> Option<Box<dyn LivePcm>> {
        self.recorder.live_consumer().map(|consumer| Box::new(LiveTap(consumer)) as Box<dyn LivePcm>)
    }

    fn pcm_stream(&mut self) -> Option<Box<dyn PcmStream>> {
        self.recorder.pcm_consumer().map(|consumer| Box::new(TakeStream(consumer)) as Box<dyn PcmStream>)
    }
}

/// The recorder's long-take stream as the core's [`PcmStream`] (docs/dictation.md §22).
pub struct TakeStream(pub PcmConsumer);

impl PcmStream for TakeStream {
    fn read(&mut self, out: &mut [f32]) -> usize {
        self.0.read(out)
    }

    fn gap(&mut self) -> Option<u64> {
        self.0.gap()
    }

    fn is_closed(&self) -> bool {
        self.0.is_closed()
    }
}

/// The recorder's rtrb consumer as the core's [`LivePcm`] (the core never sees rtrb).
pub struct LiveTap(pub LiveConsumer);

impl LivePcm for LiveTap {
    fn read(&mut self, out: &mut [f32]) -> usize {
        self.0.read(out)
    }

    fn overrun(&self) -> bool {
        self.0.overrun()
    }

    fn is_closed(&self) -> bool {
        self.0.is_closed()
    }
}

/// Where one text goes (docs/dictation.md §15.3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InjectRoute {
    /// Clipboard + paste chord.
    Paste,
    /// Clipboard only; `note` is why a requested paste was not attempted.
    Clipboard {
        /// For the history (`Outcome::Clipboard { reason, code }`).
        note: Option<voltip_inject::InjectNote>,
    },
}

/// The route for `mode` and the foreground preflight: a paste only when one is asked for and the
/// target can receive synthetic input. Windows refuses input into a higher-integrity window (UIPI)
/// and while the secure desktop (UAC prompt, lock screen) owns the input, so the text stays on the
/// clipboard with the reason; `unknown` proceeds and the outcome is reported as it happens.
pub fn inject_route(mode: InjectMode, preflight: &InjectPreflight) -> InjectRoute {
    let target = preflight.target_process.as_deref().map(|p| format!("（{p}）")).unwrap_or_default();
    match (mode, preflight.decision) {
        (InjectMode::ClipboardOnly, _) => InjectRoute::Clipboard { note: None },
        (InjectMode::Paste, InjectDecision::ElevatedTarget) => InjectRoute::Clipboard {
            note: Some(voltip_inject::InjectNote::new(
                FallbackCode::ElevatedTarget,
                format!("前台窗口{target}以更高权限运行，Windows 不允许向它粘贴；文本已留在剪贴板，请手动粘贴"),
            )),
        },
        (InjectMode::Paste, InjectDecision::SecureDesktop) => InjectRoute::Clipboard {
            note: Some(voltip_inject::InjectNote::new(FallbackCode::SecureInput, "安全桌面（UAC 提示或锁屏）正在前台，无法粘贴；文本已留在剪贴板")),
        },
        (InjectMode::Paste, InjectDecision::Proceed | InjectDecision::Unknown) => InjectRoute::Paste,
    }
}

/// What the native injector reads from the settings at every take (docs/dictation.md §14.3,
/// §15.3): the route, and what the clipboard holds after a paste. The engine factory records them
/// whenever the configuration changes ([`engine_factory`]), so `settings_set_engines` takes effect
/// without rebuilding the ports.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InsertPrefs {
    /// `EngineSettings.inject`.
    pub mode: InjectMode,
    /// `EngineSettings.clipboard_after`.
    pub clipboard_after: ClipboardAfter,
}

impl InsertPrefs {
    /// `mode`, the clipboard put back.
    pub fn new(mode: InjectMode) -> Self {
        Self { mode, clipboard_after: ClipboardAfter::Restore }
    }

    /// The prefs shared between the injector and the factory.
    pub fn shared(mode: InjectMode) -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self::new(mode)))
    }
}

/// The inject crate's name for `after`.
pub fn after_paste(after: ClipboardAfter) -> AfterPaste {
    match after {
        ClipboardAfter::Restore => AfterPaste::Restore,
        ClipboardAfter::Keep => AfterPaste::Keep,
    }
}

/// The keychain entry that keeps the restore token of GNOME's remote-desktop portal
/// (docs/dictation.md §14.9).
pub const REMOTE_DESKTOP_ENTRY: &str = "voltip.paste.remote-desktop";

/// The restore token of GNOME's remote-desktop portal in the system keychain, beside the API keys,
/// so a restart restores the grant and the portal asks once (docs/dictation.md §14.9). The
/// keychain is read at the first paste that needs the token, never at start-up, and the token is
/// kept in memory after that; when the keychain fails, the token lives in memory for this run.
/// The token never reaches a log.
pub struct KeychainRestoreTokens {
    store: Arc<dyn SecretStore>,
    /// `None` until the keychain was read.
    cached: Mutex<Option<Option<String>>>,
}

impl KeychainRestoreTokens {
    /// The token in `store`.
    pub fn new(store: Arc<dyn SecretStore>) -> Self {
        Self { store, cached: Mutex::new(None) }
    }
}

impl RestoreTokens for KeychainRestoreTokens {
    fn load(&self) -> Option<String> {
        let mut cached = self.cached.lock();
        if let Some(token) = &*cached {
            return token.clone();
        }
        let token = match self.store.get(REMOTE_DESKTOP_ENTRY) {
            Ok(Some(bytes)) => match String::from_utf8(bytes.to_vec()) {
                Ok(token) => Some(token),
                Err(_) => {
                    tracing::warn!("the saved remote-desktop grant is not text; the portal will ask again");
                    None
                }
            },
            Ok(None) => None,
            Err(e) => {
                tracing::warn!(error = %e, backend = self.store.backend_name(), "could not read the saved remote-desktop grant; the portal will ask again");
                None
            }
        };
        *cached = Some(token.clone());
        token
    }

    fn save(&self, token: &str) {
        *self.cached.lock() = Some(Some(token.to_owned()));
        if let Err(e) = self.store.set(REMOTE_DESKTOP_ENTRY, token.as_bytes()) {
            tracing::warn!(error = %e, backend = self.store.backend_name(), "could not save the remote-desktop grant; it lasts until Voltip quits");
        }
    }

    fn clear(&self) {
        *self.cached.lock() = Some(None);
        if let Err(e) = self.store.delete(REMOTE_DESKTOP_ENTRY) {
            tracing::warn!(error = %e, backend = self.store.backend_name(), "could not remove the saved remote-desktop grant");
        }
    }
}

/// Clipboard + paste (or clipboard only) through `voltip-inject`, switched by the mode the
/// engine factory last saw and by the foreground preflight ([`inject_route`]) before every piece.
/// A take is one insert session (docs/dictation.md §14.3): the paste backend's session saves the
/// clipboard before the take's first paste and puts it back once after its last. For voice edit
/// (§19) it also copies the selection, with the session's copy timing.
pub struct NativeInjector {
    prefs: Arc<Mutex<InsertPrefs>>,
    paste: Arc<dyn voltip_inject::Injector>,
    clipboard: Arc<dyn voltip_inject::Injector>,
    preflight: Box<dyn Fn() -> InjectPreflight + Send + Sync>,
    selection: Option<Box<dyn SelectionSource>>,
    timing: SelectionTiming,
    /// The insert check's reader of the focused control (docs/dictation.md §28).
    focus: Option<Arc<dyn FocusReader>>,
}

impl NativeInjector {
    /// The real system clipboard and key synthesis: enigo on Windows / macOS, the Linux tool chain
    /// (docs/dictation.md §14) on Linux, with this platform's paste timings; the selection copy of
    /// the same ports, copying after the key-up on X11 (§19). Both keep the restore token of
    /// GNOME's remote-desktop portal in `tokens` (§14.9).
    pub fn system(prefs: Arc<Mutex<InsertPrefs>>, tokens: Arc<dyn RestoreTokens>) -> Self {
        let paste = voltip_inject::system_paste_injector_with(PasteOptions::for_os(std::env::consts::OS), tokens.clone());
        let timing = crate::hotkey::selection_timing_for(crate::hotkey::linux_session().map(|s| s.kind));
        tracing::info!(backend = %voltip_inject::backend_summary(), options = ?paste.options(), selection_timing = ?timing, "text injection backend");
        let injector = Self::with(prefs, Arc::new(paste), Arc::new(ClipboardOnlyInjector::new()))
            .with_preflight(crate::platform::inject_preflight)
            .with_selection(Box::new(voltip_inject::system_selection_with(CopyOptions::default(), tokens)), timing);
        match crate::platform::focus::system_reader() {
            Some(reader) => injector.with_focus_reader(reader),
            None => injector,
        }
    }

    /// Explicit backends (tests); the preflight always answers `proceed` until
    /// [`NativeInjector::with_preflight`] replaces it, and there is no selection copy until
    /// [`NativeInjector::with_selection`] adds one.
    pub fn with(prefs: Arc<Mutex<InsertPrefs>>, paste: Arc<dyn voltip_inject::Injector>, clipboard: Arc<dyn voltip_inject::Injector>) -> Self {
        Self {
            prefs,
            paste,
            clipboard,
            preflight: Box::new(|| InjectPreflight::not_applicable(HostOs::current())),
            selection: None,
            timing: SelectionTiming::AtPress,
            focus: None,
        }
    }

    /// The insert check's reader of the focused control (docs/dictation.md §28): the platform's in
    /// production, none until this adds one.
    pub fn with_focus_reader(self, reader: Arc<dyn FocusReader>) -> Self {
        Self { focus: Some(reader), ..self }
    }

    /// The foreground check asked before every paste (`crate::platform::inject_preflight` in production).
    pub fn with_preflight(self, preflight: impl Fn() -> InjectPreflight + Send + Sync + 'static) -> Self {
        Self { preflight: Box::new(preflight), ..self }
    }

    /// The selection copy of voice edit and when it may be sent (docs/dictation.md §19).
    pub fn with_selection(self, selection: Box<dyn SelectionSource>, timing: SelectionTiming) -> Self {
        Self { selection: Some(selection), timing, ..self }
    }

    /// One piece through the backend its route picks right now, in that backend's session of
    /// `slots` (opened on first use with `after`).
    fn piece_in(&self, slots: &mut Slots, after: AfterPaste, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<Inserted, DictationError> {
        let mode = self.prefs.lock().mode;
        // The preflight only runs when a paste is wanted (on Windows it opens the foreground token).
        let route = match mode {
            InjectMode::Paste => inject_route(mode, &(self.preflight)()),
            InjectMode::ClipboardOnly => InjectRoute::Clipboard { note: None },
        };
        let (backend, slot, blocked) = match route {
            InjectRoute::Paste => (&self.paste, &mut slots.paste, None),
            InjectRoute::Clipboard { note } => (&self.clipboard, &mut slots.clipboard, note),
        };
        if let Some(note) = &blocked {
            tracing::warn!(reason = %note.detail, code = ?note.code, "paste not attempted; the text goes to the clipboard");
        }
        let session = slot.get_or_insert_with(|| Arc::clone(backend).begin_session(after));
        let out = match session.piece(text, may_deliver).map_err(|e| DictationError::Inject(e.to_string()))? {
            PieceOutcome::Cancelled => return Ok(Inserted::Cancelled),
            PieceOutcome::Delivered(out) => out,
        };
        let note = out.note.or(blocked).map(core_note);
        tracing::info!(via = %out.via, chars = out.chars, note = ?note, injector = backend.describe(), "text delivered");
        let via = match out.via {
            voltip_inject::Via::Paste => Via::Paste,
            voltip_inject::Via::Clipboard => Via::Clipboard,
        };
        Ok(Inserted::Delivered(Injection { via, note }))
    }
}

/// The inject crate sessions of one take, one per backend, opened when a piece first takes its
/// route.
#[derive(Default)]
struct Slots {
    paste: Option<Box<dyn voltip_inject::InjectSession>>,
    clipboard: Option<Box<dyn voltip_inject::InjectSession>>,
}

impl Slots {
    fn end(&mut self, abort: bool) {
        for session in [&mut self.paste, &mut self.clipboard].into_iter().flatten() {
            if abort { session.abort() } else { session.finish() }
        }
    }
}

/// One take through the native injector (docs/dictation.md §14.3), with what the clipboard holds
/// afterwards as the settings said when it began.
struct NativeSession {
    injector: Arc<NativeInjector>,
    after: AfterPaste,
    slots: Slots,
}

impl InsertSession for NativeSession {
    fn piece(&mut self, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<Inserted, DictationError> {
        self.injector.piece_in(&mut self.slots, self.after, text, may_deliver)
    }

    fn finish(&mut self) {
        self.slots.end(false);
    }

    fn abort(&mut self) {
        self.slots.end(true);
    }
}

/// A clipboard fallback of the inject crate as the core records it (docs/dictation.md §4.2).
pub fn core_note(note: voltip_inject::InjectNote) -> InjectNote {
    let code = match note.code {
        FallbackCode::NoPermission => ClipboardCode::NoPermission,
        FallbackCode::NoTool => ClipboardCode::NoTool,
        FallbackCode::NoDisplay => ClipboardCode::NoDisplay,
        FallbackCode::SecureInput => ClipboardCode::SecureInput,
        FallbackCode::ElevatedTarget => ClipboardCode::ElevatedTarget,
        FallbackCode::RemoteDenied => ClipboardCode::RemoteDenied,
        FallbackCode::RemoteUnavailable => ClipboardCode::RemoteUnavailable,
        FallbackCode::Other => ClipboardCode::Other,
    };
    InjectNote::new(code, note.detail)
}

/// The core's hotkey modifier as the inject crate names it (`Ctrl` presses `Control`).
pub fn inject_modifier(modifier: Modifier) -> voltip_inject::Modifier {
    match modifier {
        Modifier::Ctrl => voltip_inject::Modifier::Control,
        Modifier::Alt => voltip_inject::Modifier::Alt,
        Modifier::Shift => voltip_inject::Modifier::Shift,
        Modifier::Meta => voltip_inject::Modifier::Meta,
    }
}

impl Injector for NativeInjector {
    /// One piece in a session of its own (the history's 粘贴到上一个窗口, `voltip_core::paste`).
    fn inject(&self, text: &str) -> Result<Injection, DictationError> {
        let after = after_paste(self.prefs.lock().clipboard_after);
        let mut slots = Slots::default();
        let out = self.piece_in(&mut slots, after, text, &|| true);
        slots.end(false);
        match out? {
            Inserted::Delivered(injection) => Ok(injection),
            Inserted::Cancelled => Err(DictationError::Inject("the paste was called off".to_owned())),
        }
    }

    /// A take's insert session, with the clipboard handled as the settings say right now.
    fn begin_insert(self: Arc<Self>) -> Box<dyn InsertSession> {
        let after = after_paste(self.prefs.lock().clipboard_after);
        Box::new(NativeSession { injector: self, after, slots: Slots::default() })
    }

    /// The text on the clipboard alone, as an ordinary copy: the clipboard backend, whatever the
    /// mode; never the paste chord. A paste from the history whose window is gone
    /// (`voltip_core::paste`), a long take's text (§22), a kept recording's (§26), a take whose
    /// window changed (§14.3).
    fn copy(&self, text: &str) -> Result<(), DictationError> {
        let out = self.clipboard.inject(text).map_err(|e| DictationError::Inject(e.to_string()))?;
        tracing::info!(chars = out.chars, injector = self.clipboard.describe(), "text copied");
        Ok(())
    }

    /// docs/dictation.md §19: the copy chord after releasing the edit hotkey's modifiers. Sent even
    /// with `inject = clipboard_only` (the rewrite then stays on the clipboard for a manual paste).
    fn copy_selection(&self, held: &[Modifier]) -> Result<Option<String>, DictationError> {
        let Some(selection) = &self.selection else { return Err(DictationError::EditUnavailable("this build has no selection copy".to_owned())) };
        let held: Vec<voltip_inject::Modifier> = held.iter().copied().map(inject_modifier).collect();
        selection.copy_selection(&held).map_err(|e| DictationError::Selection(e.to_string()))
    }

    fn selection_timing(&self) -> SelectionTiming {
        self.timing
    }

    /// docs/dictation.md §19.2: the terminal table of the host this build runs on
    /// (`voltip_platform::foreground::terminal_ids`; empty on macOS).
    fn is_terminal_app(&self, app_id: &str) -> bool {
        voltip_platform::foreground::is_terminal(voltip_platform::HostOs::current(), app_id)
    }

    /// docs/dictation.md §35: every terminal of this host, macOS's included
    /// (`voltip_platform::insert_check::holds_program_output`).
    fn holds_program_output(&self, app_id: &str) -> bool {
        voltip_platform::insert_check::holds_program_output(voltip_platform::HostOs::current(), app_id)
    }

    /// docs/dictation.md §28: the platform's reader of the focused control.
    fn focus_reader(&self) -> Option<Arc<dyn FocusReader>> {
        self.focus.clone()
    }
}

/// Clients for a resolved configuration. On-device recognition hands out the shared
/// [`LocalTranscriber`] pointed at the selected model (the loaded recogniser survives settings
/// changes that keep the model) with `vad_trim` applied (docs/dictation.md §12); the cloud services
/// come from `voltip-cloud`, which reports a provider that is not ready, or a configuration the
/// client refuses, on use. No ready clean-up provider means no refiner (the core then says that no
/// AI service is set up, `steps::REFINE_UNCONFIGURED`).
pub fn build_clients(
    engines: &ResolvedEngines,
    local: &LocalTranscriber,
    network: &Arc<voltip_net::Network>,
) -> (Arc<dyn Transcriber>, Option<Arc<dyn Refiner>>) {
    let transcriber: Arc<dyn Transcriber> = if engines.is_local() {
        let id = engines.local_model.as_ref().map_or(voltip_asr_local::DEFAULT_MODEL_ID, |m| m.id.as_str());
        Arc::new(local.select(id).with_vad_trim(engines.vad_trim).with_compute(compute_of(engines)))
    } else {
        voltip_cloud::remote_transcriber(engines, network)
    };
    (transcriber, voltip_cloud::refiner(engines, network))
}

/// Where the local recogniser runs, from `EngineSettings.local_device / local_gpu / local_threads`
/// (docs/dictation.md §10.6).
pub fn compute_of(engines: &ResolvedEngines) -> voltip_asr_local::Compute {
    voltip_asr_local::Compute { device: engines.local_device, gpu: engines.local_gpu.clone(), threads: engines.local_threads.map(usize::from) }
}

/// The machine as the settings page shows it: the CPU's threads and the GPUs this build drives.
pub fn hardware_status(machine: &voltip_asr_local::HardwareInfo) -> voltip_core::ui::HardwareStatus {
    voltip_core::ui::HardwareStatus {
        cpu_threads: u32::try_from(machine.cpu_threads).unwrap_or(u32::MAX),
        gpus: machine
            .gpus
            .iter()
            .map(|g| voltip_core::ui::GpuDevice {
                name: g.name.clone(),
                description: g.description.clone(),
                kind: g.kind.clone(),
                memory_mb: g.memory_total / (1024 * 1024),
                integrated: g.integrated,
            })
            .collect(),
    }
}

/// The factory the core calls at start and after every settings / secret change. It also
/// records the injection mode and what the clipboard holds after a paste for the
/// [`NativeInjector`] sharing `prefs`, hands the one
/// [`LocalTranscriber`] (with its loaded recogniser) to every local-mode configuration, and — with
/// a `store` — tells the model library whether the VAD is wanted (`vad_trim`, docs/dictation.md
/// §12): it then rides along with the next model download, or is fetched right away in the
/// background when the setting turns on later. A configuration for one take only
/// (`for_one_take`, §30.4) gets its clients and changes neither.
pub fn engine_factory(prefs: Arc<Mutex<InsertPrefs>>, local: LocalTranscriber, store: Option<ModelStore>, network: Arc<voltip_net::Network>) -> EngineFactory {
    Arc::new(move |engines: &ResolvedEngines| {
        if engines.for_one_take {
            return build_clients(engines, &local, &network);
        }
        *prefs.lock() = InsertPrefs { mode: engines.inject, clipboard_after: engines.clipboard_after };
        if let Some(store) = &store {
            store.set_auxiliary_wanted(engines.vad_trim);
            if engines.vad_trim && store.spawn_auxiliary_download() {
                tracing::info!("vad_trim is on and the VAD model is missing; downloading it in the background");
            }
        }
        build_clients(engines, &local, &network)
    })
}

/// Everything the shell wires besides the core: the dictation ports and the microphone hub the
/// recorder shares with the webview level meters.
pub struct ShellPorts {
    /// Ports handed to the core.
    pub dictation: DictationPorts,
    /// Owner of the microphone level stream (managed as Tauri state).
    pub hub: Arc<AudioHub>,
    /// What the probe calls the applications; the shell tells it the interface's language.
    pub names: AppNames,
}

impl ShellPorts {
    /// Any core ports (tests hand in `voltip_core::dictation::fakes::ports()`) with a hub whose
    /// device meter cannot open (no microphone on the mock runtime).
    pub fn headless(dictation: DictationPorts) -> Self {
        let hub = Arc::new(AudioHub::with_opener(Box::new(|_, _| Err("no audio device on this runtime".into()))));
        Self { dictation, hub, names: AppNames::default() }
    }
}

/// Production wiring: cpal microphone, HTTP clients, the local model library under
/// `models_root` (`CoreConfig::models_root`), the streaming preview over the same library,
/// system clipboard + paste, the platform's foreground probe. The HTTP clients and the model
/// downloads go through `network` (`CoreConfig::network`, docs/dictation.md §24); the
/// remote-desktop portal's grant (§14.9) is kept in `secrets`, the system keychain.
pub fn production_ports(models_root: PathBuf, network: &Arc<voltip_net::Network>, secrets: Arc<dyn SecretStore>) -> ShellPorts {
    ports_with(Arc::new(CpalBackend::new()), Arc::new(AudioHub::default()), models_root, network, Arc::new(KeychainRestoreTokens::new(secrets)))
}

/// Wiring over any audio backend and hub (tests use `voltip_audio::FakeBackend`); the model
/// library lives under `models_root`. The streaming transcriber is always plugged in: the core
/// only opens it when 本地模型预览 (`local_preview`) is on and the streaming model is installed
/// (docs/dictation.md §11, §11.10), and it loads nothing until then. A long take is cut where the Silero VAD hears a pause
/// (§22); the first long take without the model fetches it.
pub fn ports_with_backend(backend: Arc<dyn Backend + Send + Sync>, hub: Arc<AudioHub>, models_root: PathBuf, network: &Arc<voltip_net::Network>) -> ShellPorts {
    ports_with(backend, hub, models_root, network, Arc::new(voltip_inject::MemoryRestoreTokens::new()))
}

/// [`ports_with_backend`] keeping the remote-desktop portal's grant in `tokens`.
fn ports_with(
    backend: Arc<dyn Backend + Send + Sync>,
    hub: Arc<AudioHub>,
    models_root: PathBuf,
    network: &Arc<voltip_net::Network>,
    tokens: Arc<dyn RestoreTokens>,
) -> ShellPorts {
    let prefs = InsertPrefs::shared(InjectMode::default());
    let names = AppNames::default();
    let store = ModelStore::new(models_root).with_network(network);
    // One folder for every part of the library: a move switches them all (docs/dictation.md §10.9).
    let root = store.shared_root();
    let dictation = DictationPorts {
        audio: Arc::new(RecorderAudioSource::with_backend(backend, hub.clone())),
        injector: Arc::new(NativeInjector::system(prefs.clone(), tokens)),
        factory: engine_factory(prefs, LocalTranscriber::new(root.clone()), Some(store.clone()), Arc::clone(network)),
        segmenter: Some(Arc::new(VadSegmenterFactory::new(root.clone(), Some(store.clone())))),
        models: Some(Arc::new(store)),
        streaming: Some(Arc::new(LocalStreamingTranscriber::new(root))),
        probe: Some(Arc::new(crate::platform::PlatformProbe::new(names.clone()))),
        service_probe: Some(Arc::new(HttpServiceProbe::new(network))),
    };
    ShellPorts { dictation, hub, names }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use std::time::Duration;

    use super::*;

    /// Regression (2026-09-28): a chosen microphone that is gone (unplugged, a settings file from
    /// another machine) must not break dictation; the take records from the default input.
    #[test]
    fn a_chosen_microphone_that_is_gone_falls_back_to_the_default_input() {
        let backend = voltip_audio::FakeBackend::new();
        assert_eq!(connected_or_default(&backend, None), None);
        assert_eq!(connected_or_default(&backend, Some(voltip_audio::FAKE_USB_ID)).as_deref(), Some(voltip_audio::FAKE_USB_ID));
        assert_eq!(connected_or_default(&backend, Some("fake:unplugged")), None);
    }

    /// Poll `done` until it holds; fail after ten seconds (the fake backend runs faster than real
    /// time, so this is a bounded wait for a state, not a fixed sleep).
    fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
        let start = std::time::Instant::now();
        while !done() {
            assert!(start.elapsed() < Duration::from_secs(10), "{what}: not within 10 s");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    /// docs/dictation.md §30.3: the core's `ready_cue` reaches the recorder: a microphone take
    /// with `on` or `silent` opens the cue's output once, and one with `off` opens none. `silent`
    /// reaches it as itself: after the microphone's first samples, which start the tone of `on`,
    /// its output plays half a second of zeros and publishes no window.
    #[test]
    fn the_ready_cue_option_opens_the_cue_output() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let backend = Arc::new(voltip_audio::FakeBackend::new());
        let source = RecorderAudioSource::with_backend(backend.clone(), Arc::new(AudioHub::default()));
        let options = |ready_cue| CaptureOptions { ready_cue, ..CaptureOptions::default() };
        let capture = source.start(None, Box::new(|_| {}), Box::new(|| {}), options(ReadySound::Off)).unwrap();
        drop(capture);
        assert!(backend.cue_outputs_opened().is_empty());
        let capture = source.start(None, Box::new(|_| {}), Box::new(|| {}), options(ReadySound::On)).unwrap();
        assert_eq!(backend.cue_outputs_opened(), vec![false]);
        drop(capture);
        assert!(!backend.is_running(), "the cue's output closes with the capture");
        let silent_backend = Arc::new(voltip_audio::FakeBackend::new());
        let silent_source = RecorderAudioSource::with_backend(silent_backend.clone(), Arc::new(AudioHub::default()));
        // The recorder starts the cue's output on the first samples before it reports their level.
        let levels = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&levels);
        let on_level: Box<dyn Fn(LevelFrame) + Send> = Box::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
        });
        let capture = silent_source.start(None, on_level, Box::new(|| {}), options(ReadySound::Silent)).unwrap();
        assert_eq!(silent_backend.cue_outputs_opened(), vec![false], "the silent cue opens the output too");
        wait_until("the microphone's first samples", || levels.load(Ordering::SeqCst) > 0);
        // `on` would play its 120 ms tone within the next half second of output.
        let (from, half_second) = (silent_backend.cue_played().len(), silent_backend.cue_rate() as usize / 2);
        wait_until("half a second of output", || silent_backend.cue_played().len() >= from + half_second);
        assert!(silent_backend.cue_played().iter().all(|v| *v == 0.0), "the silent cue writes zeros only");
        assert_eq!(silent_backend.cue_window(), None, "and publishes no window that silences the microphone");
        drop(capture);
        assert!(!silent_backend.is_running(), "the silent cue's output closes with the capture");
    }

    /// docs/dictation.md §22: the capture options choose the recorder's source; a long take
    /// streams the whole take to the core; an output device that is gone falls back to the default
    /// output, as a microphone does.
    #[test]
    fn the_capture_follows_the_source_and_streams_a_long_take() {
        use voltip_audio::FAKE_SPEAKERS_ID;
        let backend = Arc::new(voltip_audio::FakeBackend::new());
        let source = RecorderAudioSource::with_backend(backend.clone(), Arc::new(AudioHub::default()));
        let options = |source, output: Option<&str>, long| CaptureOptions {
            live: false,
            max_duration: if long { Duration::from_secs(600) } else { MAX_RECORDING },
            long,
            source,
            output_device: output.map(str::to_owned),
            // The mixed take below runs through the echo canceller's mixing thread (§22.6).
            echo_cancel: true,
            ready_cue: ReadySound::Off,
        };
        let mut capture = source.start(None, Box::new(|_| {}), Box::new(|| {}), options(RecordingSource::System, Some(FAKE_SPEAKERS_ID), true)).unwrap();
        let mut stream = capture.pcm_stream().expect("a long take streams");
        assert!(capture.pcm_stream().is_none(), "handed out once");
        let (mut got, mut buf, started) = (0, vec![0.0f32; 1024], std::time::Instant::now());
        while got < 1600 && started.elapsed() < Duration::from_secs(10) {
            got += stream.read(&mut buf);
            std::thread::sleep(Duration::from_millis(2));
        }
        assert!(got >= 1600, "the computer's sound reaches the stream: {got}");
        capture.stop().unwrap();
        assert_eq!(backend.opened_outputs(), vec![Some(FAKE_SPEAKERS_ID.to_owned())]);
        assert!(backend.opened_with().is_empty(), "no microphone for the computer's sound");
        let mut mixed = source.start(None, Box::new(|_| {}), Box::new(|| {}), options(RecordingSource::Mixed, Some("fake:gone"), false)).unwrap();
        assert!(mixed.pcm_stream().is_none(), "a short take has no stream");
        mixed.stop().unwrap();
        // The recorder opens the default output by its id.
        assert_eq!(backend.opened_outputs(), vec![Some(FAKE_SPEAKERS_ID.to_owned()); 2], "the default output");
        assert_eq!(backend.opened_with(), vec![None], "and the microphone");
        assert_eq!(output_or_default(backend.as_ref(), Some("fake:gone")), None);
        assert_eq!(output_or_default(backend.as_ref(), Some(FAKE_SPEAKERS_ID)).as_deref(), Some(FAKE_SPEAKERS_ID));
    }

    fn preflight(decision: InjectDecision, target: Option<&str>) -> InjectPreflight {
        InjectPreflight { decision, target_process: target.map(str::to_owned), checked: true, ..InjectPreflight::not_applicable(HostOs::Windows) }
    }

    #[test]
    fn route_table() {
        use InjectDecision::{ElevatedTarget, Proceed, SecureDesktop, Unknown};
        assert_eq!(inject_route(InjectMode::Paste, &preflight(Proceed, None)), InjectRoute::Paste);
        assert_eq!(inject_route(InjectMode::Paste, &preflight(Unknown, None)), InjectRoute::Paste, "unknown proceeds and reports honestly");
        assert_eq!(inject_route(InjectMode::Paste, &InjectPreflight::not_applicable(HostOs::Linux)), InjectRoute::Paste, "Linux / macOS: unchanged");
        let InjectRoute::Clipboard { note: Some(elevated) } = inject_route(InjectMode::Paste, &preflight(ElevatedTarget, Some("regedit.exe"))) else {
            panic!("elevated target must not paste")
        };
        assert_eq!(elevated.code, FallbackCode::ElevatedTarget);
        assert!(elevated.detail.contains("（regedit.exe）") && elevated.detail.contains("更高权限") && elevated.detail.contains("剪贴板"), "{elevated}");
        let InjectRoute::Clipboard { note: Some(unnamed) } = inject_route(InjectMode::Paste, &preflight(ElevatedTarget, None)) else { panic!() };
        assert!(unnamed.detail.starts_with("前台窗口以更高权限运行"), "{unnamed}");
        let InjectRoute::Clipboard { note: Some(secure) } = inject_route(InjectMode::Paste, &preflight(SecureDesktop, None)) else {
            panic!("secure desktop must not paste")
        };
        assert_eq!(secure.code, FallbackCode::SecureInput);
        assert!(secure.detail.contains("安全桌面") && secure.detail.contains("剪贴板"), "{secure}");
        for decision in [Proceed, Unknown, ElevatedTarget, SecureDesktop] {
            assert_eq!(inject_route(InjectMode::ClipboardOnly, &preflight(decision, None)), InjectRoute::Clipboard { note: None }, "{decision:?}");
        }
    }

    /// A keychain over a map that counts its reads and fails every call while `broken` is set.
    #[derive(Default)]
    struct CountingStore {
        items: Mutex<std::collections::HashMap<String, Vec<u8>>>,
        reads: std::sync::atomic::AtomicUsize,
        broken: std::sync::atomic::AtomicBool,
    }

    impl CountingStore {
        fn reads(&self) -> usize {
            self.reads.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn item(&self) -> Option<Vec<u8>> {
            self.items.lock().get(REMOTE_DESKTOP_ENTRY).cloned()
        }

        fn check(&self) -> Result<(), voltip_identity::IdentityError> {
            if self.broken.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(voltip_identity::IdentityError::StoreUnavailable("SS error: prompt dismissed".into()));
            }
            Ok(())
        }
    }

    impl SecretStore for CountingStore {
        fn get(&self, entry: &str) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, voltip_identity::IdentityError> {
            self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.check()?;
            Ok(self.items.lock().get(entry).cloned().map(zeroize::Zeroizing::new))
        }
        fn set(&self, entry: &str, value: &[u8]) -> Result<(), voltip_identity::IdentityError> {
            self.check()?;
            self.items.lock().insert(entry.to_owned(), value.to_vec());
            Ok(())
        }
        fn delete(&self, entry: &str) -> Result<(), voltip_identity::IdentityError> {
            self.check()?;
            self.items.lock().remove(entry);
            Ok(())
        }
        fn backend_name(&self) -> &'static str {
            "secret-service"
        }
    }

    /// docs/dictation.md §14.9: the portal's restore token is kept in the keychain entry
    /// `voltip.paste.remote-desktop`, so the next run restores the grant; a new token replaces
    /// the saved one, a cleared one is gone from the keychain. The keychain is read at the first
    /// paste that needs the token, not when the ports are built, and once per run.
    #[test]
    fn the_remote_desktop_grant_is_kept_in_the_keychain() {
        // The name the platform notes tell users to delete in Passwords and Keys (docs/site).
        assert_eq!(REMOTE_DESKTOP_ENTRY, "voltip.paste.remote-desktop");
        let store = Arc::new(CountingStore::default());
        let tokens = KeychainRestoreTokens::new(store.clone());
        assert_eq!(store.reads(), 0, "nothing is read at start-up");
        assert_eq!(tokens.load(), None);
        tokens.save("00000000-0000-4000-8000-000000000001");
        assert_eq!(store.item().as_deref(), Some(b"00000000-0000-4000-8000-000000000001".as_slice()));
        tokens.save("00000000-0000-4000-8000-000000000002");
        assert_eq!(tokens.load().as_deref(), Some("00000000-0000-4000-8000-000000000002"), "a new token replaces the old one");
        assert_eq!(store.reads(), 1, "read once, then kept in memory");

        let next_run = KeychainRestoreTokens::new(store.clone());
        assert_eq!(next_run.load().as_deref(), Some("00000000-0000-4000-8000-000000000002"), "a restart restores the grant");
        next_run.clear();
        assert_eq!(store.item(), None, "a cleared grant leaves the keychain");
        assert_eq!(next_run.load(), None);
        assert_eq!(KeychainRestoreTokens::new(store.clone()).load(), None);
    }

    /// A keychain that cannot be read or written: the token lasts for this run, and a saved grant
    /// that is not text reads as none (the portal asks again).
    #[test]
    fn a_failing_keychain_keeps_the_grant_for_this_run() {
        let store = Arc::new(CountingStore::default());
        store.broken.store(true, std::sync::atomic::Ordering::SeqCst);
        let tokens = KeychainRestoreTokens::new(store.clone());
        assert_eq!(tokens.load(), None);
        tokens.save("00000000-0000-4000-8000-000000000003");
        assert_eq!(tokens.load().as_deref(), Some("00000000-0000-4000-8000-000000000003"));
        tokens.clear();
        assert_eq!(tokens.load(), None);

        let store = Arc::new(CountingStore::default());
        store.items.lock().insert(REMOTE_DESKTOP_ENTRY.to_owned(), vec![0xff, 0xfe]);
        assert_eq!(KeychainRestoreTokens::new(store).load(), None);
    }

    /// docs/dictation.md §4.2: every fallback kind of the inject crate reaches the core as the same
    /// kind, with its message.
    #[test]
    fn every_fallback_code_reaches_the_core() {
        let codes = [
            (FallbackCode::NoPermission, ClipboardCode::NoPermission),
            (FallbackCode::NoTool, ClipboardCode::NoTool),
            (FallbackCode::NoDisplay, ClipboardCode::NoDisplay),
            (FallbackCode::SecureInput, ClipboardCode::SecureInput),
            (FallbackCode::ElevatedTarget, ClipboardCode::ElevatedTarget),
            (FallbackCode::RemoteDenied, ClipboardCode::RemoteDenied),
            (FallbackCode::RemoteUnavailable, ClipboardCode::RemoteUnavailable),
            (FallbackCode::Other, ClipboardCode::Other),
        ];
        for (from, to) in codes {
            assert_eq!(core_note(voltip_inject::InjectNote::new(from, "detail")), InjectNote::new(to, "detail"));
        }
    }

    /// Records the texts it was handed and answers with `via`.
    struct Recording {
        via: voltip_inject::Via,
        calls: Arc<Mutex<Vec<String>>>,
    }

    impl Recording {
        fn boxed(via: voltip_inject::Via) -> (Arc<dyn voltip_inject::Injector>, Arc<Mutex<Vec<String>>>) {
            let calls = Arc::new(Mutex::new(Vec::new()));
            (Arc::new(Self { via, calls: calls.clone() }), calls)
        }
    }

    impl voltip_inject::Injector for Recording {
        fn inject(&self, text: &str) -> Result<voltip_inject::Injection, voltip_inject::InjectError> {
            self.calls.lock().push(text.to_owned());
            Ok(voltip_inject::Injection { via: self.via, chars: text.chars().count(), note: None })
        }
        fn describe(&self) -> &'static str {
            "recording"
        }
    }

    /// Plays the foreground application for the selection copy: answers `selection`, records `held`.
    struct Selected {
        selection: Result<Option<String>, voltip_inject::InjectError>,
        held: Arc<Mutex<Vec<Vec<voltip_inject::Modifier>>>>,
    }

    impl SelectionSource for Selected {
        fn copy_selection(&self, held: &[voltip_inject::Modifier]) -> Result<Option<String>, voltip_inject::InjectError> {
            self.held.lock().push(held.to_vec());
            self.selection.clone()
        }
    }

    /// docs/dictation.md §19: the native injector copies through its selection source with the
    /// core's modifiers mapped, reports its timing, maps a copy error to `selection`, and without a
    /// source refuses with `edit_unavailable`.
    #[test]
    fn the_native_injector_copies_the_selection_with_the_held_modifiers() {
        let mode = InsertPrefs::shared(InjectMode::Paste);
        let (paste, _) = Recording::boxed(voltip_inject::Via::Paste);
        let (clipboard, _) = Recording::boxed(voltip_inject::Via::Clipboard);
        let plain = NativeInjector::with(mode.clone(), paste, clipboard);
        assert!(matches!(plain.copy_selection(&[]), Err(DictationError::EditUnavailable(_))));
        assert_eq!(plain.selection_timing(), SelectionTiming::AtPress);
        let held = Arc::new(Mutex::new(Vec::new()));
        let source = Selected { selection: Ok(Some("选中".into())), held: held.clone() };
        let injector = plain.with_selection(Box::new(source), SelectionTiming::AfterKeyUp);
        assert_eq!(injector.copy_selection(&[Modifier::Ctrl, Modifier::Alt, Modifier::Shift, Modifier::Meta]).unwrap().as_deref(), Some("选中"));
        assert_eq!(
            *held.lock(),
            vec![vec![voltip_inject::Modifier::Control, voltip_inject::Modifier::Alt, voltip_inject::Modifier::Shift, voltip_inject::Modifier::Meta]]
        );
        assert_eq!(injector.selection_timing(), SelectionTiming::AfterKeyUp);
        let (paste, _) = Recording::boxed(voltip_inject::Via::Paste);
        let (clipboard, _) = Recording::boxed(voltip_inject::Via::Clipboard);
        let broken = NativeInjector::with(mode, paste, clipboard).with_selection(
            Box::new(Selected { selection: Err(voltip_inject::InjectError::Keystroke("no copy tool".into())), held: Arc::new(Mutex::new(Vec::new())) }),
            SelectionTiming::AtPress,
        );
        assert_eq!(broken.copy_selection(&[]).unwrap_err(), DictationError::Selection("keystroke: no copy tool".into()));
        // §19.2: the terminal table of the host this build runs on.
        assert_eq!(broken.is_terminal_app("gnome-terminal-server"), cfg!(target_os = "linux"));
        assert_eq!(broken.is_terminal_app("windowsterminal"), cfg!(target_os = "windows"));
        assert!(!broken.is_terminal_app("com.apple.terminal"), "Cmd+C copies in macOS terminals");
        assert!(!broken.is_terminal_app("code"));
    }

    /// Regression (history paste, 2026-09-29): the paste button's copy-only answers (no window came
    /// up, the window changed, pure Wayland) go through `Injector::copy`; the native injector had no
    /// copy of its own, so every one of them failed instead of leaving the text on the clipboard.
    /// The copy uses the clipboard backend whatever the mode, and never the paste chord.
    #[test]
    fn regression_the_native_injector_copies_for_the_history_paste() {
        let mode = InsertPrefs::shared(InjectMode::Paste);
        let (paste, pasted) = Recording::boxed(voltip_inject::Via::Paste);
        let (clipboard, copied) = Recording::boxed(voltip_inject::Via::Clipboard);
        let injector = NativeInjector::with(mode.clone(), paste, clipboard);
        assert_eq!(injector.copy("只复制"), Ok(()));
        mode.lock().mode = InjectMode::ClipboardOnly;
        assert_eq!(injector.copy("仍然只复制"), Ok(()));
        assert!(pasted.lock().is_empty(), "a copy never presses the paste chord");
        assert_eq!(*copied.lock(), vec!["只复制".to_string(), "仍然只复制".to_string()]);
    }

    #[test]
    fn blocked_preflight_uses_the_clipboard_backend_with_the_reason() {
        let mode = InsertPrefs::shared(InjectMode::Paste);
        let (paste, pasted) = Recording::boxed(voltip_inject::Via::Paste);
        let (clipboard, copied) = Recording::boxed(voltip_inject::Via::Clipboard);
        let decision = Arc::new(Mutex::new(InjectDecision::ElevatedTarget));
        let asked = decision.clone();
        let injector = NativeInjector::with(mode.clone(), paste, clipboard).with_preflight(move || preflight(*asked.lock(), Some("taskmgr.exe")));

        let out = injector.inject("管理员窗口").unwrap();
        assert_eq!(out.via, Via::Clipboard);
        let note = out.note.clone().unwrap();
        assert_eq!(note.code, ClipboardCode::ElevatedTarget, "the code reaches the core");
        assert!(note.detail.contains("（taskmgr.exe）以更高权限运行"), "{note:?}");
        assert!(pasted.lock().is_empty(), "no paste attempted into an elevated window");
        assert_eq!(*copied.lock(), vec!["管理员窗口".to_string()]);

        *decision.lock() = InjectDecision::SecureDesktop;
        let note = injector.inject("锁屏").unwrap().note.unwrap();
        assert_eq!(note.code, ClipboardCode::SecureInput);
        assert!(note.detail.contains("安全桌面"));
        assert!(pasted.lock().is_empty());

        *decision.lock() = InjectDecision::Proceed;
        let out = injector.inject("普通窗口").unwrap();
        assert_eq!((out.via, out.note), (Via::Paste, None));
        assert_eq!(*pasted.lock(), vec!["普通窗口".to_string()]);

        // clipboard_only never consults the preflight and carries no reason.
        mode.lock().mode = InjectMode::ClipboardOnly;
        *decision.lock() = InjectDecision::ElevatedTarget;
        let out = injector.inject("只复制").unwrap();
        assert_eq!((out.via, out.note), (Via::Clipboard, None));
        assert_eq!(copied.lock().last().map(String::as_str), Some("只复制"));

        // `with` alone proceeds, which is the Linux / macOS behaviour.
        let (paste, pasted) = Recording::boxed(voltip_inject::Via::Paste);
        let (clipboard, _) = Recording::boxed(voltip_inject::Via::Clipboard);
        let plain = NativeInjector::with(InsertPrefs::shared(InjectMode::Paste), paste, clipboard);
        assert_eq!(plain.inject("x").unwrap().via, Via::Paste);
        assert_eq!(*pasted.lock(), vec!["x".to_string()]);
    }

    /// Records the sessions it was asked for: when each began (with what it was told about the
    /// clipboard), every piece and how it ended.
    struct Sessions {
        log: Arc<Mutex<Vec<String>>>,
        name: &'static str,
    }

    struct Logged {
        log: Arc<Mutex<Vec<String>>>,
        name: &'static str,
    }

    impl voltip_inject::Injector for Sessions {
        fn inject(&self, text: &str) -> Result<voltip_inject::Injection, voltip_inject::InjectError> {
            self.log.lock().push(format!("{} inject {text}", self.name));
            Ok(voltip_inject::Injection::pasted(text.chars().count()))
        }
        fn describe(&self) -> &'static str {
            "sessions"
        }
        fn begin_session(self: Arc<Self>, after: AfterPaste) -> Box<dyn voltip_inject::InjectSession> {
            self.log.lock().push(format!("{} begin {after:?}", self.name));
            Box::new(Logged { log: self.log.clone(), name: self.name })
        }
    }

    impl voltip_inject::InjectSession for Logged {
        fn piece(&mut self, text: &str, may_deliver: &dyn Fn() -> bool) -> Result<PieceOutcome, voltip_inject::InjectError> {
            if !may_deliver() {
                self.log.lock().push(format!("{} called off {text}", self.name));
                return Ok(PieceOutcome::Cancelled);
            }
            self.log.lock().push(format!("{} piece {text}", self.name));
            let chars = text.chars().count();
            Ok(PieceOutcome::Delivered(if self.name == "paste" {
                voltip_inject::Injection::pasted(chars)
            } else {
                voltip_inject::Injection::clipboard(chars, None)
            }))
        }
        fn finish(&mut self) {
            self.log.lock().push(format!("{} finish", self.name));
        }
        fn abort(&mut self) {
            self.log.lock().push(format!("{} abort", self.name));
        }
    }

    /// docs/dictation.md §14.3: a take is one session of the paste backend however many pieces it
    /// has — told what the clipboard holds afterwards as the settings said when the take began —
    /// and a piece the preflight sends to the clipboard opens that backend's session; the end
    /// reaches every session opened, a called-off piece comes back as such.
    #[test]
    fn a_take_is_one_session_per_backend_with_the_clipboard_setting_of_its_start() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let prefs = InsertPrefs::shared(InjectMode::Paste);
        prefs.lock().clipboard_after = ClipboardAfter::Keep;
        let decision = Arc::new(Mutex::new(InjectDecision::Proceed));
        let asked = decision.clone();
        let injector = Arc::new(
            NativeInjector::with(
                prefs.clone(),
                Arc::new(Sessions { log: log.clone(), name: "paste" }),
                Arc::new(Sessions { log: log.clone(), name: "clipboard" }),
            )
            .with_preflight(move || preflight(*asked.lock(), Some("taskmgr.exe"))),
        );
        let mut take = Arc::clone(&injector).begin_insert();
        prefs.lock().clipboard_after = ClipboardAfter::Restore;
        assert_eq!(take.piece("一。", &|| true).unwrap(), Inserted::Delivered(Injection { via: Via::Paste, note: None }));
        assert_eq!(take.piece("二。", &|| true).unwrap(), Inserted::Delivered(Injection { via: Via::Paste, note: None }));
        *decision.lock() = InjectDecision::ElevatedTarget;
        let Inserted::Delivered(blocked) = take.piece("三。", &|| true).unwrap() else { panic!("delivered") };
        assert_eq!((blocked.via, blocked.note.map(|n| n.code)), (Via::Clipboard, Some(ClipboardCode::ElevatedTarget)));
        *decision.lock() = InjectDecision::Proceed;
        assert_eq!(take.piece("四。", &|| false).unwrap(), Inserted::Cancelled);
        take.finish();
        assert_eq!(
            *log.lock(),
            [
                "paste begin Keep",
                "paste piece 一。",
                "paste piece 二。",
                "clipboard begin Keep",
                "clipboard piece 三。",
                "paste called off 四。",
                "paste finish",
                "clipboard finish"
            ]
            .map(String::from)
        );
        // The next take reads the settings again; an abort reaches its session.
        log.lock().clear();
        let mut take = Arc::clone(&injector).begin_insert();
        take.piece("五。", &|| true).unwrap();
        take.abort();
        assert_eq!(*log.lock(), ["paste begin Restore", "paste piece 五。", "paste abort"].map(String::from));
        // A single paste (the history's) is a session of its own.
        log.lock().clear();
        assert_eq!(injector.inject("六。").unwrap().via, Via::Paste);
        assert_eq!(*log.lock(), ["paste begin Restore", "paste piece 六。", "paste finish"].map(String::from));
    }
}

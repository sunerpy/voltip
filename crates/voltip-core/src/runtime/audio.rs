//! The audio cache's side of the runtime (docs/dictation.md §26): its settings and commands, the
//! engine's effects that keep a take's recording and say what became of it, the long takes an
//! earlier run left behind, and the history changes the recordings follow — an entry deleted or
//! dropped takes its recording along, a cleared history all of them.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::mpsc;
use uuid::Uuid;

use super::{CoreConfig, CoreEvent, Runtime, now_ms};
use crate::CoreError;
use crate::audio_cache::{
    self, AudioCache, CACHE_UNAVAILABLE, KeptAudio, KeptFormat, KeptRead, KeptRecording, KeptStatus, Limits, NewRecording, RECORDING_GONE,
    RecordedDictionaries, RetakeModels,
};
use crate::dictation::archive::{self, ArchiveReport, Leftover};
use crate::dictation::long;
use crate::dictation::{FailureCode, Retake, RetakeAudio, TakeClients, TakeKind};
use crate::engines::{OutputMode, ResolvedEngines, ServiceKind};
use crate::history::HistoryStore;
use crate::serve::{Catalog, Defaults, Profile, resolve_recipe};
use crate::settings::{AudioCacheSettings, Settings};
use crate::trial::{self, TRIAL_BUSY, TrialFailure, TrialJob, TrialView};
use crate::usage::UsageOrigin;

/// Whether the takes keep their recordings: this app keeps some, the cache is on, and so is the
/// history (a recording is reached from it).
pub(super) fn keeps_audio(config: &CoreConfig, settings: &Settings) -> bool {
    config.keeps_audio && settings.audio_cache.enabled && settings.history.enabled
}

/// The long takes an earlier run left behind in `<data_dir>/recordings` (it stopped while
/// recording, docs/dictation.md §26.3): the ones with a copy are put together once the core runs
/// ([`Runtime::start_recovery`]); the others, and every one without the cache, go now, as before.
pub(super) fn leftovers_at_start(config: &CoreConfig, settings: &Settings) -> Vec<Leftover> {
    let recordings = long::recordings_dir(&config.data_dir);
    if !keeps_audio(config, settings) {
        let cleared = long::clear_leftovers(&recordings);
        if cleared > 0 {
            tracing::info!(cleared, "removed the recording files an earlier run left behind");
        }
        return Vec::new();
    }
    let (copies, bare): (Vec<Leftover>, Vec<Leftover>) = archive::leftovers(&recordings).into_iter().partition(|l| l.dir.is_some());
    for pcm in bare.iter().filter_map(|l| l.pcm.as_deref()) {
        long::remove(pcm);
    }
    if !bare.is_empty() {
        tracing::info!(cleared = bare.len(), "removed the recording files an earlier run left behind without a copy");
    }
    copies
}

/// A leftover take put together on a blocking thread.
#[derive(Debug)]
pub(super) struct Recovered {
    report: ArchiveReport,
    at_ms: u64,
}

/// The leftover takes still to be put together, and the way back.
pub(super) struct Recovery {
    pub(super) leftovers: Vec<Leftover>,
    /// Set when the core stops: what is not done yet waits for the next start.
    pub(super) stop: Arc<AtomicBool>,
    pub(super) tx: mpsc::Sender<Recovered>,
}

/// The cache as the app starts: emptied when it is off, within its limits, and without the
/// recordings whose entries are gone.
pub(super) fn audio_at_start(audio: &mut AudioCache, settings: &AudioCacheSettings, history: &HistoryStore) -> Result<(), CoreError> {
    if !audio.is_available() {
        return Ok(());
    }
    if !settings.enabled {
        let removed = audio.clear()?;
        if removed > 0 {
            tracing::info!(removed, "the audio cache is off; its recordings were deleted");
        }
        return Ok(());
    }
    audio.enforce(Limits::from(settings))?;
    let existing = history.existing(&audio.linked_entries())?;
    audio.remove_unlinked(&existing)?;
    Ok(())
}

impl Runtime {
    /// Tell the interface what the cache holds.
    pub(super) fn emit_audio_cache(&self) {
        self.emit(CoreEvent::AudioCache(self.audio.view()));
    }

    /// `SetAudioCache`: persisted; off deletes the kept recordings, tighter limits drop the oldest.
    pub(super) fn set_audio_cache(&mut self, settings: AudioCacheSettings) -> Result<(), CoreError> {
        audio_cache::validate(&settings).map_err(CoreError::Invalid)?;
        self.settings.audio_cache = settings;
        self.save_settings()?;
        self.dictation.set_keep_audio(keeps_audio(&self.config, &self.settings));
        let changed = if settings.enabled { self.audio.enforce(Limits::from(&settings))? } else { self.audio.clear()? > 0 };
        if changed {
            self.emit_audio_cache();
        }
        Ok(())
    }

    /// `AudioCacheClear`.
    pub(super) fn audio_cache_clear(&mut self) -> Result<(), CoreError> {
        if self.audio.clear()? > 0 {
            self.emit_audio_cache();
        }
        Ok(())
    }

    /// `AudioCacheDelete`.
    pub(super) fn audio_cache_delete(&mut self, id: Uuid) -> Result<(), CoreError> {
        if self.audio.remove(id)? {
            self.emit_audio_cache();
        }
        Ok(())
    }

    /// Older audio indices may be linked to a history entry but have no explicit
    /// selection. Use its scene id instead of guessing the original window title.
    pub(super) fn history_dictionaries(&self, entry: &crate::history::HistoryEntry) -> Option<RecordedDictionaries> {
        let scene = entry.scene.as_ref()?.id;
        let current = self.scenes.scenes().iter().find(|s| s.id == scene);
        let ids = match current {
            Some(s) if !s.overrides.dictionary_ids.is_empty() => s.overrides.dictionary_ids.clone(),
            _ if entry.dictionary_id.is_some_and(|id| id != self.dictionary.profile_id().unwrap_or_default()) => entry.dictionary_id.into_iter().collect(),
            _ => return None,
        };
        Some(RecordedDictionaries { scene, ids })
    }

    fn recording_dictionaries(&self, recording: &KeptRecording) -> Result<Option<RecordedDictionaries>, CoreError> {
        if let Some(link) = self.audio.dictionaries(recording.id) {
            return Ok(Some(link.clone()));
        }
        let Some(entry) = recording.status.entry() else { return Ok(None) };
        Ok(self.history.get(entry)?.as_ref().and_then(|e| self.history_dictionaries(e)))
    }

    /// `AudioRetake`: the kept recording through the pipeline again, as a take of its own, on the
    /// settings' models or the ones chosen for it (docs/dictation.md §26.4).
    pub(super) fn audio_retake(&mut self, id: Uuid, models: RetakeModels) -> Result<(), CoreError> {
        if !self.audio.is_available() {
            return Err(CoreError::Invalid(CACHE_UNAVAILABLE.to_owned()));
        }
        let clients = if models.is_empty() {
            self.check_recogniser()?;
            None
        } else {
            Some(self.retake_clients(&models)?)
        };
        let Some((recording, audio)) = self.audio.read(id)? else {
            // Reading it may have found its file gone and forgotten it.
            self.emit_audio_cache();
            return Err(CoreError::Invalid(RECORDING_GONE.to_owned()));
        };
        let audio = match audio {
            KeptRead::Wav(wav) => RetakeAudio::Wav(wav),
            KeptRead::Long(kept) => RetakeAudio::Long(kept),
        };
        let original = self.recording_dictionaries(&recording)?;
        let retake = Retake { recording: id, kind: recording.kind, audio, duration_ms: recording.duration_ms, app: recording.app, clients };
        let effects = self.dictation.retake_with_dictionaries(retake, original.as_ref())?;
        self.apply_dictation(effects);
        Ok(())
    }

    /// `RecognitionTrial` (docs/dictation.md §30.5): the newest kept WAV recognised on a task with
    /// the clients the next take uses and the saved settings, its scene matched against the
    /// application it was recorded in as a 重新识别's is; each step goes out as
    /// [`CoreEvent::RecognitionTrial`]. Nothing is pasted, copied, kept or written to the history.
    pub(super) fn recognition_trial(&mut self) -> Result<(), CoreError> {
        if self.trial_busy.load(Ordering::SeqCst) {
            return Err(CoreError::Invalid(TRIAL_BUSY.to_owned()));
        }
        let newest = self.audio.recordings().iter().find(|r| r.format == KeptFormat::Wav).map(|r| r.id);
        let read = match newest {
            Some(id) => self.audio.read(id)?,
            None => None,
        };
        let Some((recording, KeptRead::Wav(wav))) = read else {
            if newest.is_some() {
                // Reading it found its file gone and forgot it.
                self.emit_audio_cache();
            }
            self.emit(CoreEvent::RecognitionTrial(TrialView::Failed { recording: None, failure: TrialFailure::NoRecording }));
            return Ok(());
        };
        let resolved = self.resolved_engines();
        if let Err(CoreError::Dictation(e)) = Self::check_recognition(&resolved) {
            let failure = TrialFailure::Failed { code: FailureCode::from(&e), message: e.to_string() };
            self.emit(CoreEvent::RecognitionTrial(TrialView::Failed { recording: Some(recording.id), failure }));
            return Ok(());
        }
        let vocabulary = self.dictation.vocabulary();
        let original = self.recording_dictionaries(&recording)?;
        let scene = original.as_ref().and_then(|o| o.scene(self.scenes.scenes()));
        let defaults = Defaults { scene: scene.map(|s| s.id), app: recording.app.as_ref().map(|app| app.id.clone()), ..Defaults::default() };
        let scenes = if original.is_some() && scene.is_none() { &[] } else { self.scenes.scenes() };
        let catalog = Catalog { settings: &self.settings, presets: self.presets.presets(), scenes, vocabulary: &vocabulary };
        let mut recipe = resolve_recipe(&defaults, &Profile::Default, None, catalog).map_err(|e| CoreError::Invalid(e.to_string()))?;
        if let Some(original) = &original {
            recipe.vocabulary = vocabulary.for_recording(original, scene);
            recipe.hints.glossary = recipe.vocabulary.glossary().to_vec();
        }
        // A take names the application in front, not its id; the usage record, a 重新识别.
        recipe.hints.context.app_name = recording.app.as_ref().filter(|_| self.settings.context_sharing.app_name).map(|app| app.name.clone());
        recipe.hints.origin = Some(UsageOrigin::Retake);
        // §12: a take that pastes sentence by sentence (边说边输入) never cleans up; nor does its trial.
        let scene_mode =
            recipe.scene.as_ref().and_then(|applied| self.scenes.scenes().iter().find(|s| s.id == applied.id)).and_then(|s| s.overrides.output_mode);
        let live_inject = self.dictation.take_output_mode(scene_mode) == OutputMode::LiveInject;
        let job = TrialJob {
            recording: recording.id,
            recorded_at_ms: recording.at_ms,
            duration_ms: recording.duration_ms,
            wav,
            transcriber: self.dictation.transcriber(),
            refiner: self.dictation.refiner(),
            refine: recipe.refine,
            live_inject,
            language: recipe.language,
            script: recipe.script,
            vocabulary: recipe.vocabulary,
            hints: recipe.hints,
            asr_provider: resolved.asr_provider,
            asr_model: resolved.asr_model.clone(),
            refine_provider: resolved.llm_provider,
        };
        self.trial_busy.store(true, Ordering::SeqCst);
        self.emit(CoreEvent::RecognitionTrial(TrialView::Running { recording: recording.id, started_at: now_ms() }));
        let (busy, evt) = (self.trial_busy.clone(), self.evt.clone());
        tokio::spawn(async move {
            let view = trial::run(job).await;
            // Free before the answer: a trial asked for once it is shown is not refused.
            busy.store(false, Ordering::SeqCst);
            if evt.send(CoreEvent::RecognitionTrial(view)).is_err() {
                tracing::debug!("the recognition trial ended after the UI went away");
            }
        });
        Ok(())
    }

    /// The clients a 重新识别 on `models` runs with: the settings with those choices made, checked
    /// as a saved change would be and resolved, but neither saved nor applied to other takes.
    fn retake_clients(&self, models: &RetakeModels) -> Result<TakeClients, CoreError> {
        let engines = models.apply(&self.settings.engines);
        self.check_engines(&engines)?;
        let mut resolved = ResolvedEngines::resolve_with_models(&engines, &self.user_secrets, &self.built_in, &self.library);
        resolved.for_one_take = true;
        Self::check_recognition(&resolved)?;
        if models.refine() == Some(true)
            && let Some(issue) = resolved.refine_issue
        {
            return Err(CoreError::Invalid(issue.message(ServiceKind::Llm).to_owned()));
        }
        Ok(self.dictation.clients_for(&resolved, models.refine()))
    }

    /// `Effect::Keep`: the take's recording into the cache, the oldest out past the limits. A
    /// recording that cannot be kept is logged (and a long take's copy removed): the take goes on
    /// without it.
    pub(super) fn keep_recording(&mut self, new: NewRecording) {
        let parts = match &new.audio {
            KeptAudio::Parts { dir, .. } => Some(dir.clone()),
            KeptAudio::Wav(_) => None,
        };
        if keeps_audio(&self.config, &self.settings) {
            let linked = self.dictation.take_linked_dictionaries();
            match self.audio.keep_with_dictionaries(new, Limits::from(&self.settings.audio_cache), linked) {
                Ok(()) => self.emit_audio_cache(),
                Err(e) => tracing::warn!(error = %e, "the take's recording could not be kept"),
            }
        }
        // A long take's copy that was not moved into the cache: nothing else removes it.
        if let Some(dir) = parts.filter(|dir| dir.exists()) {
            remove_dir(&dir);
        }
    }

    /// Put the leftover takes together, one after the other on a blocking thread; each reports as
    /// [`Recovered`].
    pub(super) fn start_recovery(&mut self) {
        let leftovers = std::mem::take(&mut self.recovery.leftovers);
        if leftovers.is_empty() {
            return;
        }
        tracing::info!(takes = leftovers.len(), "putting together the takes an earlier run left behind");
        let (stop, tx) = (self.recovery.stop.clone(), self.recovery.tx.clone());
        tokio::task::spawn_blocking(move || {
            for leftover in leftovers {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                if let Some(report) = archive::recover(&leftover, &stop) {
                    let at_ms = leftover.at_ms.unwrap_or_else(now_ms);
                    if tx.blocking_send(Recovered { report, at_ms }).is_err() {
                        break;
                    }
                }
            }
        });
    }

    /// A leftover take is put together: it joins the cache as interrupted, to be recognised again.
    pub(super) fn on_recovered(&mut self, recovered: Recovered) {
        let Recovered { report, at_ms } = recovered;
        if !keeps_audio(&self.config, &self.settings) {
            remove_dir(&report.dir);
            return;
        }
        let id = Uuid::new_v4();
        let new = NewRecording {
            id,
            // The directory does not say what the take was for: the words are what it is kept for.
            kind: TakeKind::Dictation,
            at_ms,
            duration_ms: report.manifest.total * 1000 / long::RATE,
            audio: KeptAudio::Parts { dir: report.dir.clone(), bytes: report.bytes },
            app: None,
        };
        match self.audio.keep(new, Limits::from(&self.settings.audio_cache)) {
            Ok(()) => {
                if let Err(e) = self.audio.set_status(id, KeptStatus::Interrupted) {
                    tracing::warn!(error = %e, "a recovered take's status could not be saved");
                }
                tracing::info!(recording = %id, seconds = report.manifest.total / long::RATE, "a take an earlier run left behind is kept");
                self.emit_audio_cache();
            }
            Err(e) => {
                tracing::warn!(error = %e, "a take an earlier run left behind could not be kept");
                remove_dir(&report.dir);
            }
        }
    }

    /// `Effect::Kept`: what became of a kept recording's take. An entry the history did not keep
    /// (history off, a write that failed) cannot reach the recording: it goes. When the history
    /// cannot say, the link is kept; the next start sweeps it if the entry is gone.
    pub(super) fn kept_status(&mut self, id: Uuid, status: KeptStatus) {
        let gone = match status.entry() {
            Some(entry) => match self.history.existing(&[entry]) {
                Ok(found) => !found.contains(&entry),
                Err(e) => {
                    tracing::warn!(error = %e, "could not look up the entry a kept recording was linked to");
                    false
                }
            },
            None => false,
        };
        let result = if gone { self.audio.remove(id) } else { self.audio.set_status(id, status) };
        match result {
            Ok(true) => self.emit_audio_cache(),
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "a kept recording's status could not be saved"),
        }
    }

    /// An entry was deleted: its recording goes with it.
    pub(super) fn audio_entry_deleted(&mut self, entry: Uuid) {
        match self.audio.remove_entry(entry) {
            Ok(true) => self.emit_audio_cache(),
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "a deleted entry's recording could not be deleted"),
        }
    }

    /// The history was cleared: every recording goes, the unrecognised ones too.
    pub(super) fn audio_history_cleared(&mut self) {
        match self.audio.clear() {
            Ok(0) => {}
            Ok(_) => self.emit_audio_cache(),
            Err(e) => tracing::warn!(error = %e, "the kept recordings could not be deleted with the history"),
        }
    }

    /// The history dropped or replaced entries: the recordings of the ones that are gone go too.
    pub(super) fn audio_follow_history(&mut self) {
        let linked = self.audio.linked_entries();
        if linked.is_empty() {
            return;
        }
        let result = self.history.existing(&linked).and_then(|existing| self.audio.remove_unlinked(&existing));
        match result {
            Ok(true) => self.emit_audio_cache(),
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "the kept recordings could not follow the history"),
        }
    }
}

/// Remove a long take's copy that is not kept; one that is gone is not an error.
fn remove_dir(dir: &Path) {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(dir = %dir.display(), error = %e, "a long take's copy could not be removed"),
    }
}

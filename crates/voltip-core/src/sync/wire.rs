//! What the parts of a body carry once they are put back together (docs/dictation.md §20.8):
//! the computer's settings and history for a phone, and a phone's own records for the computer.
//! The types live in the core (the protocol crate only moves bytes), so their encoding and limits
//! are checked here.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{MAX_BATCH_DELETES, MAX_BATCH_UPSERTS, MAX_BULK_BYTES, MAX_UPLOAD_RECORDS};
use crate::dictation::{RefineFailure, TakeKind, Via};
use crate::engines::EngineIssue;
use crate::history::{ChangeBatch, HistoryEntry, Outcome, SHORTENED_FIELD_CHARS};
use crate::presets::{CustomPreset, PresetId};
use crate::providers::ProviderId;
use crate::scenes::Scene;
use crate::settings::{Locale, Settings, ThemeId};
use crate::vocabulary::{DictionaryEntry, ReplacementRule};
use crate::{CoreError, EngineStatus};

/// The computer's settings as its phones show them, read-only (docs/dictation.md §20.8). Only
/// lists and structures, no maps, so the same settings always encode to the same bytes and their
/// SHA-256 names them ([`Profile::tag`]).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    /// The computer's interface language setting (shown; the phone keeps its own).
    pub locale: Locale,
    /// The computer's theme (shown; the phone keeps its own).
    pub theme: ThemeId,
    /// The computer follows the system's light or dark mode.
    pub follow_system_theme: bool,
    /// The recognition provider in effect.
    pub asr_provider: ProviderId,
    /// The recognition model, as the computer's title bar names it (at most 256 characters).
    pub asr_model: String,
    /// The local model's catalogue id, on-device recognition only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_model: Option<String>,
    /// Takes are cleaned up.
    pub refine_enabled: bool,
    /// The clean-up provider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm_provider: Option<ProviderId>,
    /// The clean-up model (at most 256 characters).
    pub refine_model: String,
    /// Why the clean-up cannot run with the service chosen; absent while it can, and from a
    /// computer released before the field.
    #[serde(default, deserialize_with = "known_issue", skip_serializing_if = "Option::is_none")]
    pub refine_issue: Option<EngineIssue>,
    /// The preset the clean-up runs with.
    pub preset: PresetId,
    /// Custom presets.
    pub presets: Vec<CustomPreset>,
    /// The personal dictionary.
    pub dictionary: Vec<DictionaryEntry>,
    /// Replacement rules in execution order.
    pub rules: Vec<ReplacementRule>,
    /// Scenes in matching order.
    pub scenes: Vec<Scene>,
}

/// A reason of a later version reads as "cannot run": one name this build does not know would make
/// the whole settings unreadable.
fn known_issue<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<EngineIssue>, D::Error> {
    let name = Option::<String>::deserialize(deserializer)?;
    Ok(name.map(|name| serde_json::from_value(serde_json::Value::String(name)).unwrap_or(EngineIssue::Unavailable)))
}

/// A scene as the phones get it: without the overrides a phone released before them cannot read
/// (`SceneOverrides` refuses unknown fields, so one new field would drop the whole profile, as the
/// zh-tw locale did before PR #301). The phones show a scene's name only (docs/dictation.md §20.8):
/// output language (§21.7) and dictionary links stay on the computer.
fn mirrored_scene(scene: &Scene) -> Scene {
    let mut scene = scene.clone();
    scene.overrides.output_language = None;
    scene.overrides.dictionary_ids.clear();
    scene
}

impl Profile {
    /// The computer's settings now.
    pub fn new(
        settings: &Settings,
        engines: &EngineStatus,
        presets: &[CustomPreset],
        dictionary: &[DictionaryEntry],
        rules: &[ReplacementRule],
        scenes: &[Scene],
    ) -> Self {
        let name = |s: &str| s.chars().take(SHORTENED_FIELD_CHARS).collect::<String>();
        Self {
            locale: settings.locale,
            theme: settings.theme,
            follow_system_theme: settings.follow_system_theme,
            asr_provider: engines.asr_provider,
            asr_model: name(&engines.asr_model),
            local_model: engines.local_model.as_deref().map(name),
            refine_enabled: engines.refine_enabled,
            llm_provider: engines.llm_provider,
            refine_model: name(&engines.refine_model),
            refine_issue: engines.refine_issue,
            preset: settings.engines.refine_preset,
            presets: presets.to_vec(),
            dictionary: dictionary.to_vec(),
            rules: rules.to_vec(),
            scenes: scenes.iter().map(mirrored_scene).collect(),
        }
    }

    /// The SHA-256 of the encoding: two profiles with the same tag are the same.
    pub fn tag(&self) -> [u8; 32] {
        let mut bytes = Vec::new();
        if ciborium::into_writer(self, &mut bytes).is_err() {
            return [0; 32];
        }
        Sha256::digest(&bytes).into()
    }

    /// Without the four lists: what is sent when the whole would not fit in a body (it cannot
    /// with the lists' limits, see the test).
    pub fn without_lists(&self) -> Self {
        Self { presets: Vec::new(), dictionary: Vec::new(), rules: Vec::new(), scenes: Vec::new(), ..self.clone() }
    }
}

/// What an entry of a batch really is, where a phone released before that kind of take cannot read
/// it (docs/dictation.md §20.8): the entry itself goes out as a dictation, and this restores it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntryKind {
    /// The entry in `upserts`.
    id: Uuid,
    /// [`TakeKind::as_str`]; a kind the reader does not know leaves the entry a dictation.
    kind: String,
    /// Its outcome is [`Outcome::Answered`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    answered: bool,
}

/// `entry` with a reason for its missing clean-up that every version can read: that the built-in
/// one had closed (docs/dictation.md §3.19) goes out as no service being set up, which is what the
/// next take says; `refine_error` keeps the sentence.
fn failure_readable_everywhere(entry: &mut HistoryEntry) {
    if entry.refine_failure == Some(RefineFailure::Closed) {
        entry.refine_failure = Some(RefineFailure::Unconfigured);
    }
}

/// `entries` as every phone can read them: one value of `kind`, `outcome` or `refine_failure` a
/// phone does not know would make the whole batch unreadable, and its copy would stay behind for
/// good. What was replaced comes back as the second list.
fn readable_everywhere(entries: &mut [HistoryEntry]) -> Vec<EntryKind> {
    let mut kinds = Vec::new();
    for entry in entries {
        failure_readable_everywhere(entry);
        let kind = match entry.kind {
            TakeKind::Dictation | TakeKind::Edit | TakeKind::Home => continue,
            kind @ (TakeKind::Translate | TakeKind::Ask | TakeKind::TranslateSelection) => kind,
        };
        let answered = entry.outcome == Outcome::Answered;
        entry.kind = TakeKind::Dictation;
        if answered {
            // The text was shown and nothing went wrong: of the outcomes a phone has always known
            // the one without a warning.
            entry.outcome = Outcome::Inserted { via: Via::Clipboard, check: None };
        }
        kinds.push(EntryKind { id: entry.id, kind: kind.as_str().to_owned(), answered });
    }
    kinds
}

/// The other way round, on the phone.
fn restore_kinds(entries: &mut [HistoryEntry], kinds: Vec<EntryKind>) {
    for EntryKind { id, kind, answered } in kinds {
        let Some(kind) = TakeKind::ALL.into_iter().find(|known| known.as_str() == kind) else { continue };
        if let Some(entry) = entries.iter_mut().find(|entry| entry.id == id) {
            entry.kind = kind;
            if answered {
                entry.outcome = Outcome::Answered;
            }
        }
    }
}

/// `profile` with a theme every phone can read: one theme name a phone does not know would make the
/// whole settings unreadable. What was replaced comes back.
fn theme_readable_everywhere(profile: &mut Profile) -> Option<String> {
    let real = profile.theme;
    profile.theme = real.legacy();
    if profile.theme == real {
        return None;
    }
    serde_json::to_value(real).ok()?.as_str().map(str::to_owned)
}

/// The other way round, on the phone.
fn restore_theme(profile: &mut Profile, theme: Option<String>) {
    if let Some(theme) = theme.and_then(|name| serde_json::from_value(serde_json::Value::String(name)).ok()) {
        profile.theme = theme;
    }
}

/// A body put back together from parts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BulkBody {
    /// Computer → phone: its settings, for request `req`.
    MirrorProfile {
        /// The phone's request.
        req: u32,
        /// The phone's sync switch generation on the computer.
        generation: u32,
        /// [`Profile::tag`].
        tag: serde_bytes::ByteBuf,
        /// The settings.
        profile: Box<Profile>,
        /// The theme `profile` really has, where a phone released before that theme cannot read it:
        /// `profile` then names the closest one every phone knows ([`ThemeId::legacy`]), and
        /// [`BulkBody::decode`] puts the real one back. A name the reader does not know leaves it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        theme: Option<String>,
    },
    /// Computer → phone: a batch of history changes, for request `req`.
    MirrorBatch {
        /// The phone's request.
        req: u32,
        /// The phone's sync switch generation on the computer.
        generation: u32,
        /// The computer's history.
        epoch: Uuid,
        /// Replace the phone's copy.
        reset: bool,
        /// The newest change.
        head: u64,
        /// The change this batch reaches.
        to: u64,
        /// Entries written or changed.
        upserts: Vec<HistoryEntry>,
        /// Entries gone.
        deletes: Vec<Uuid>,
        /// Entries of `upserts` sent shortened.
        shortened: Vec<Uuid>,
        /// More follow.
        more: bool,
        /// The entries of `upserts` that are more than the dictation they are sent as.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        kinds: Vec<EntryKind>,
    },
    /// Phone → computer: records the phone recognised on its own.
    PhoneRecords {
        /// The records, `segments` left out.
        records: Vec<HistoryEntry>,
    },
}

impl BulkBody {
    /// The computer's settings answering request `req`; `tag` is [`Profile::tag`].
    pub fn profile(req: u32, generation: u32, tag: [u8; 32], mut profile: Profile) -> Self {
        let theme = theme_readable_everywhere(&mut profile);
        Self::MirrorProfile { req, generation, tag: serde_bytes::ByteBuf::from(tag.to_vec()), profile: Box::new(profile), theme }
    }

    /// A batch of history changes answering request `req`.
    pub fn batch(req: u32, generation: u32, mut batch: ChangeBatch) -> Self {
        let kinds = readable_everywhere(&mut batch.upserts);
        Self::MirrorBatch {
            req,
            generation,
            epoch: batch.epoch,
            reset: batch.reset,
            head: batch.head,
            to: batch.to,
            upserts: batch.upserts,
            deletes: batch.deletes,
            shortened: batch.shortened,
            more: batch.more,
            kinds,
        }
    }

    /// A phone's own `records`, as every computer can read them.
    pub fn records(mut records: Vec<HistoryEntry>) -> Self {
        records.iter_mut().for_each(failure_readable_everywhere);
        Self::PhoneRecords { records }
    }

    /// CBOR, at most [`MAX_BULK_BYTES`].
    pub fn encode(&self) -> Result<Vec<u8>, CoreError> {
        let mut out = Vec::new();
        ciborium::into_writer(self, &mut out).map_err(|e| CoreError::Invalid(format!("sync body: {e}")))?;
        if out.len() > MAX_BULK_BYTES {
            return Err(CoreError::Invalid(format!("sync body of {} bytes exceeds {MAX_BULK_BYTES}", out.len())));
        }
        Ok(out)
    }

    /// Read a body and check its limits: the size, at most [`MAX_BATCH_UPSERTS`] entries,
    /// [`MAX_BATCH_DELETES`] deletions and [`MAX_UPLOAD_RECORDS`] records, a 32-byte tag, and
    /// `shortened` naming entries of `upserts` only. The entries come back as what they are
    /// ([`EntryKind`]), and the settings with their real theme.
    pub fn decode(bytes: &[u8]) -> Result<Self, CoreError> {
        if bytes.len() > MAX_BULK_BYTES {
            return Err(CoreError::Invalid(format!("sync body of {} bytes exceeds {MAX_BULK_BYTES}", bytes.len())));
        }
        let mut body: Self = ciborium::from_reader(bytes).map_err(|e| CoreError::Invalid(format!("sync body: {e}")))?;
        match &body {
            Self::MirrorProfile { tag, .. } if tag.len() != 32 => return Err(CoreError::Invalid("sync body: settings tag".into())),
            Self::MirrorBatch { upserts, deletes, shortened, .. } => {
                if upserts.len() > MAX_BATCH_UPSERTS || deletes.len() > MAX_BATCH_DELETES {
                    return Err(CoreError::Invalid(format!("sync body: {} entries and {} deletions", upserts.len(), deletes.len())));
                }
                if !shortened.iter().all(|id| upserts.iter().any(|e| e.id == *id)) {
                    return Err(CoreError::Invalid("sync body: a shortened entry is not in the batch".into()));
                }
            }
            Self::PhoneRecords { records } if records.len() > MAX_UPLOAD_RECORDS => {
                return Err(CoreError::Invalid(format!("sync body: {} records", records.len())));
            }
            _ => {}
        }
        match &mut body {
            Self::MirrorBatch { upserts, kinds, .. } => restore_kinds(upserts, std::mem::take(kinds)),
            Self::MirrorProfile { profile, theme, .. } => restore_theme(profile, theme.take()),
            Self::PhoneRecords { .. } => {}
        }
        Ok(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::presets::{MAX_PRESET_NAME_CHARS, MAX_PRESET_PROMPT_CHARS, MAX_PRESETS};
    use crate::scenes::{
        MAX_APP_ID_CHARS, MAX_SCENE_APPS, MAX_SCENE_NAME_CHARS, MAX_SCENE_PROMPT_CHARS, MAX_SCENES, MAX_TITLE_KEYWORD_CHARS, MAX_TITLE_KEYWORDS, SceneMatch,
        SceneOverrides,
    };
    use crate::vocabulary::{
        EntrySource, MAX_DICTIONARY_ENTRIES, MAX_HEARD_AS, MAX_PATTERN_CHARS, MAX_REPLACEMENT_CHARS, MAX_RULE_NAME_CHARS, MAX_RULES, MAX_TERM_CHARS, RuleKind,
    };

    /// A character that takes four bytes in UTF-8.
    const WIDE: char = '𠀀';

    fn wide(n: usize) -> String {
        std::iter::repeat_n(WIDE, n).collect()
    }

    fn entry(text: &str) -> HistoryEntry {
        serde_json::from_value(serde_json::json!({
            "id": Uuid::new_v4(), "at_ms": 1, "raw_text": text, "text": text, "refined": false, "asr_model": "m",
            "duration_ms": 1, "asr_ms": 1, "outcome": { "kind": "inserted", "via": "paste" }
        }))
        .unwrap()
    }

    /// Every list at its limit, every string at its longest, every character four bytes.
    fn largest_profile() -> Profile {
        Profile {
            locale: Locale::System,
            theme: ThemeId::Graphite,
            follow_system_theme: true,
            asr_provider: ProviderId::Builtin,
            asr_model: wide(SHORTENED_FIELD_CHARS),
            local_model: Some(wide(SHORTENED_FIELD_CHARS)),
            refine_enabled: true,
            llm_provider: Some(ProviderId::Builtin),
            refine_model: wide(SHORTENED_FIELD_CHARS),
            refine_issue: Some(EngineIssue::ModelNotInstalled),
            preset: PresetId::default(),
            presets: (0..MAX_PRESETS)
                .map(|_| CustomPreset {
                    id: Uuid::new_v4(),
                    name: wide(MAX_PRESET_NAME_CHARS),
                    prompt: wide(MAX_PRESET_PROMPT_CHARS),
                    created_at_ms: u64::MAX,
                    updated_at_ms: u64::MAX,
                })
                .collect(),
            dictionary: (0..MAX_DICTIONARY_ENTRIES)
                .map(|_| DictionaryEntry {
                    id: Uuid::new_v4(),
                    term: wide(MAX_TERM_CHARS),
                    heard_as: vec![wide(MAX_TERM_CHARS); MAX_HEARD_AS],
                    enabled: true,
                    // An AI tool's entry names it (docs/dictation.md §25): the largest source.
                    source: EntrySource::Mcp { client: wide(crate::mcp::MAX_CLIENT_CHARS) },
                    created_at_ms: u64::MAX,
                    updated_at_ms: u64::MAX,
                })
                .collect(),
            rules: (0..MAX_RULES)
                .map(|_| ReplacementRule {
                    id: Uuid::new_v4(),
                    name: wide(MAX_RULE_NAME_CHARS),
                    kind: RuleKind::Regex,
                    pattern: wide(MAX_PATTERN_CHARS),
                    replacement: wide(MAX_REPLACEMENT_CHARS),
                    case_sensitive: true,
                    enabled: true,
                    created_at_ms: u64::MAX,
                    updated_at_ms: u64::MAX,
                    source: EntrySource::Mcp { client: wide(crate::mcp::MAX_CLIENT_CHARS) },
                    pending: true,
                })
                .collect(),
            scenes: (0..MAX_SCENES)
                .map(|_| Scene {
                    id: Uuid::new_v4(),
                    name: wide(MAX_SCENE_NAME_CHARS),
                    enabled: true,
                    matching: SceneMatch {
                        apps: vec![wide(MAX_APP_ID_CHARS); MAX_SCENE_APPS],
                        title_contains: vec![wide(MAX_TITLE_KEYWORD_CHARS); MAX_TITLE_KEYWORDS],
                    },
                    overrides: SceneOverrides { prompt: Some(wide(MAX_SCENE_PROMPT_CHARS)), language: Some("zh".into()), ..SceneOverrides::default() },
                    created_at_ms: u64::MAX,
                    updated_at_ms: u64::MAX,
                    builtin: None,
                })
                .collect(),
        }
    }

    #[test]
    fn the_largest_settings_fit_a_body_with_room_to_spare() {
        let profile = largest_profile();
        let body = BulkBody::profile(1, 0, profile.tag(), profile);
        let bytes = body.encode().unwrap();
        assert!(bytes.len() < 4 * 1024 * 1024, "{} bytes", bytes.len());
        assert_eq!(BulkBody::decode(&bytes).unwrap(), body);
    }

    /// regression (docs/dictation.md §21.7, review 2026-12-22): a phone released before the output
    /// language reads scenes that refuse unknown fields; the computer's scenes reach it without the
    /// field, and so without dropping the profile.
    #[test]
    fn regression_the_mirrored_scenes_carry_no_output_language() {
        let mut scene = largest_profile().scenes.remove(0);
        scene.overrides.output_language = Some("en".into());
        let profile = Profile::new(&Settings::default(), &EngineStatus::default(), &[], &[], &[], std::slice::from_ref(&scene));
        assert_eq!(profile.scenes[0].overrides.output_language, None);
        assert_eq!(profile.scenes[0].overrides.prompt, scene.overrides.prompt, "the rest of the scene stays");
        let mut bytes = Vec::new();
        ciborium::into_writer(&profile, &mut bytes).unwrap();
        assert!(!bytes.windows(b"output_language".len()).any(|w| w == b"output_language"), "no new key on the wire");
    }

    /// A desktop-only dictionary association must not become an unknown override on an
    /// older phone. Its read-only mirror has only the primary dictionary.
    #[test]
    fn regression_mirrored_scenes_do_not_include_desktop_dictionary_links() {
        let mut scene = largest_profile().scenes.remove(0);
        scene.overrides.dictionary_ids = vec![Uuid::new_v4(), Uuid::nil()];
        let profile = Profile::new(&Settings::default(), &EngineStatus::default(), &[], &[], &[], std::slice::from_ref(&scene));
        assert!(profile.scenes[0].overrides.dictionary_ids.is_empty());
        assert_eq!(profile.scenes[0].overrides.prompt, scene.overrides.prompt);
        let mut bytes = Vec::new();
        ciborium::into_writer(&profile, &mut bytes).unwrap();
        assert!(!bytes.windows(b"dictionary_ids".len()).any(|w| w == b"dictionary_ids"));
    }

    /// Groq chosen without a key: the computer pastes the text as recognised, and a phone showed
    /// 「已开启」, because the settings it received said nothing of what the service lacks.
    #[test]
    fn regression_the_settings_say_why_the_polish_cannot_run() {
        let engines =
            EngineStatus { refine_enabled: true, llm_provider: Some(ProviderId::Groq), refine_issue: Some(EngineIssue::KeyMissing), ..EngineStatus::default() };
        let profile = Profile::new(&Settings::default(), &engines, &[], &[], &[], &[]);
        assert_eq!(serde_json::to_value(&profile).unwrap()["refine_issue"], "key_missing");
        let ready = Profile::new(&Settings::default(), &EngineStatus { refine_issue: None, ..engines }, &[], &[], &[], &[]);
        assert_ne!(profile.tag(), ready.tag(), "a stored key sends the settings again");
        assert!(serde_json::to_value(&ready).unwrap().get("refine_issue").is_none());
    }

    /// A reason of a later version leaves the settings readable: the phone says that the service
    /// cannot run.
    #[test]
    fn a_reason_the_phone_does_not_know_keeps_the_settings_readable() {
        let sent = largest_profile().without_lists();
        let mut value = serde_json::to_value(&sent).unwrap();
        value["refine_issue"] = "region_blocked".into();
        let read: Profile = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(read, Profile { refine_issue: Some(EngineIssue::Unavailable), ..sent.clone() });
        // A computer released before the field sends none.
        value.as_object_mut().unwrap().remove("refine_issue");
        assert_eq!(serde_json::from_value::<Profile>(value).unwrap(), Profile { refine_issue: None, ..sent });
    }

    /// A theme of a later version: the phone shows the one sent next to it.
    #[test]
    fn a_theme_the_phone_does_not_know_leaves_the_closest_one() {
        let profile = Profile { theme: ThemeId::Dusk, ..largest_profile().without_lists() };
        let mut body = BulkBody::profile(7, 3, profile.tag(), profile.clone());
        let BulkBody::MirrorProfile { theme, profile: sent, .. } = &mut body else { unreachable!("built above") };
        assert_eq!((theme.as_deref(), sent.theme), (Some("dusk"), ThemeId::GlassDark));
        *theme = Some("aurora".into());
        let BulkBody::MirrorProfile { profile: read, theme, .. } = BulkBody::decode(&body.encode().unwrap()).unwrap() else { panic!("a settings body") };
        assert_eq!((read.theme, theme), (ThemeId::GlassDark, None));
        // Nothing is added for a theme every phone knows.
        let known = BulkBody::profile(7, 3, profile.tag(), Profile { theme: ThemeId::Graphite, ..profile });
        assert!(matches!(known, BulkBody::MirrorProfile { theme: None, .. }));
    }

    /// A phone released before translation and question reads `kind` and `outcome` as closed lists:
    /// the entries reach it as dictations, so the batch, and every batch after it, stays readable. A
    /// phone that knows the kinds has them back, and one of a kind it does not know as a dictation.
    #[test]
    fn regression_a_phone_that_knows_no_translation_still_reads_the_history() {
        /// The values an entry had before.
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum OldKind {
            Dictation,
            Edit,
        }
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "snake_case")]
        enum OldOutcome {
            Inserted { via: Via },
            Clipboard,
            Failed,
        }
        #[derive(Deserialize)]
        struct OldEntry {
            #[serde(default = "dictation")]
            kind: OldKind,
            outcome: OldOutcome,
            text: String,
        }
        #[derive(Deserialize)]
        struct OldBatch {
            upserts: Vec<OldEntry>,
        }
        fn dictation() -> OldKind {
            OldKind::Dictation
        }

        let of = |kind, outcome| HistoryEntry { kind, outcome, ..entry("说的话") };
        let pasted = || Outcome::Inserted { via: Via::Paste, check: None };
        let entries = vec![
            of(TakeKind::Dictation, pasted()),
            of(TakeKind::Edit, pasted()),
            of(TakeKind::Translate, pasted()),
            of(TakeKind::Translate, Outcome::Failed { reason: "没有得到译文".into() }),
            of(TakeKind::Ask, Outcome::Answered),
            of(TakeKind::Ask, pasted()),
            of(TakeKind::TranslateSelection, Outcome::Answered),
        ];
        let sent = BulkBody::batch(1, 0, ChangeBatch { upserts: entries.clone(), ..empty_batch() });
        let bytes = sent.encode().unwrap();

        let old: OldBatch = ciborium::from_reader(bytes.as_slice()).expect("an older phone reads the batch");
        assert_eq!(old.upserts.len(), entries.len());
        assert!(old.upserts.iter().all(|e| e.text == "说的话"));
        assert_eq!(old.upserts.iter().filter(|e| matches!(e.kind, OldKind::Edit)).count(), 1, "what it knows is sent as it is");
        assert_eq!(old.upserts.iter().filter(|e| matches!(e.outcome, OldOutcome::Failed)).count(), 1);
        assert!(matches!(old.upserts[4].outcome, OldOutcome::Inserted { via: Via::Clipboard }));
        assert!(!old.upserts.iter().any(|e| matches!(e.outcome, OldOutcome::Clipboard)));

        let BulkBody::MirrorBatch { upserts, kinds, .. } = BulkBody::decode(&bytes).unwrap() else { panic!("a batch") };
        assert_eq!((upserts, kinds), (entries.clone(), Vec::new()), "a phone that knows them has every entry as it is");

        // A kind of a later computer.
        let BulkBody::MirrorBatch { req, generation, epoch, reset, head, to, upserts, deletes, shortened, more, .. } = sent else { panic!("a batch") };
        let kinds = vec![EntryKind { id: entries[2].id, kind: "summary".into(), answered: true }];
        let later = BulkBody::MirrorBatch { req, generation, epoch, reset, head, to, upserts, deletes, shortened, more, kinds };
        let BulkBody::MirrorBatch { upserts, .. } = BulkBody::decode(&later.encode().unwrap()).unwrap() else { panic!("a batch") };
        assert_eq!(upserts[2], HistoryEntry { kind: TakeKind::Dictation, ..entries[2].clone() });

        // Nothing new on the wire while there is nothing to restore.
        let plain = ChangeBatch { upserts: vec![entries[0].clone(), entries[1].clone()], ..empty_batch() };
        let bytes = BulkBody::batch(1, 0, plain).encode().unwrap();
        assert!(!bytes.windows(b"kinds".len()).any(|w| w == b"kinds"));
    }

    /// docs/dictation.md §3.19: a version released before the built-in clean-up's closing refuses a
    /// batch with a reason it does not know, and asks for the same batch again for good.
    #[test]
    fn a_closed_clean_up_goes_out_as_a_reason_every_version_knows() {
        let words = "内置 AI 润色已关闭：refine service closed";
        let closed = HistoryEntry { refine_failure: Some(RefineFailure::Closed), refine_error: Some(words.into()), ..entry("原文") };
        let busy = HistoryEntry { refine_failure: Some(RefineFailure::RateLimited), ..entry("原文") };
        let sent = BulkBody::batch(1, 0, ChangeBatch { upserts: vec![closed.clone(), busy.clone()], ..empty_batch() });
        let uploaded = BulkBody::records(vec![closed, busy]);
        let (BulkBody::MirrorBatch { upserts, .. }, BulkBody::PhoneRecords { records }) =
            (BulkBody::decode(&sent.encode().unwrap()).unwrap(), BulkBody::decode(&uploaded.encode().unwrap()).unwrap())
        else {
            panic!("a batch and records")
        };
        for list in [upserts, records] {
            assert_eq!((list[0].refine_failure, list[0].refine_error.as_deref()), (Some(RefineFailure::Unconfigured), Some(words)));
            assert_eq!(list[1].refine_failure, Some(RefineFailure::RateLimited), "what they know is sent as it is");
        }
    }

    fn empty_batch() -> ChangeBatch {
        ChangeBatch { epoch: Uuid::nil(), reset: false, head: 0, to: 0, upserts: Vec::new(), deletes: Vec::new(), shortened: Vec::new(), more: false }
    }

    #[test]
    fn the_tag_names_the_content() {
        let a = largest_profile();
        let mut b = a.clone();
        assert_eq!(a.tag(), b.tag());
        b.refine_enabled = false;
        assert_ne!(a.tag(), b.tag());
        let bare = a.without_lists();
        assert!(bare.presets.is_empty() && bare.dictionary.is_empty() && bare.rules.is_empty() && bare.scenes.is_empty());
        assert_eq!(bare.asr_model, a.asr_model);
    }

    #[test]
    fn bodies_round_trip_and_their_limits_are_checked() {
        let e = entry("说的话");
        for body in [
            BulkBody::MirrorBatch {
                req: 3,
                generation: 1,
                epoch: Uuid::new_v4(),
                reset: true,
                head: 9,
                to: 9,
                upserts: vec![e.clone()],
                deletes: vec![Uuid::new_v4()],
                shortened: vec![e.id],
                more: false,
                kinds: Vec::new(),
            },
            BulkBody::PhoneRecords { records: vec![e.clone(); 3] },
        ] {
            assert_eq!(BulkBody::decode(&body.encode().unwrap()).unwrap(), body);
        }
        let stray = BulkBody::MirrorBatch {
            req: 1,
            generation: 0,
            epoch: Uuid::nil(),
            reset: false,
            head: 1,
            to: 1,
            upserts: vec![e.clone()],
            deletes: Vec::new(),
            shortened: vec![Uuid::new_v4()],
            more: false,
            kinds: Vec::new(),
        };
        assert!(BulkBody::decode(&stray.encode().unwrap()).is_err(), "shortened must name entries of the batch");
        let many = BulkBody::PhoneRecords { records: vec![e.clone(); MAX_UPLOAD_RECORDS + 1] };
        assert!(BulkBody::decode(&many.encode().unwrap()).is_err());
        let too_many = BulkBody::MirrorBatch {
            req: 1,
            generation: 0,
            epoch: Uuid::nil(),
            reset: false,
            head: 1,
            to: 1,
            upserts: vec![e; MAX_BATCH_UPSERTS + 1],
            deletes: Vec::new(),
            shortened: Vec::new(),
            more: false,
            kinds: Vec::new(),
        };
        assert!(BulkBody::decode(&too_many.encode().unwrap()).is_err());
        let bad_tag = BulkBody::MirrorProfile {
            req: 1,
            generation: 0,
            tag: serde_bytes::ByteBuf::from(vec![0; 31]),
            profile: Box::new(largest_profile().without_lists()),
            theme: None,
        };
        assert!(BulkBody::decode(&bad_tag.encode().unwrap()).is_err());
        assert!(BulkBody::decode(&vec![0; MAX_BULK_BYTES + 1]).is_err());
        assert!(BulkBody::decode(&[0xff]).is_err());
        let huge = BulkBody::PhoneRecords { records: vec![entry(&"x".repeat(MAX_BULK_BYTES))] };
        assert!(huge.encode().is_err(), "a body larger than the limit is never sent");
    }
}

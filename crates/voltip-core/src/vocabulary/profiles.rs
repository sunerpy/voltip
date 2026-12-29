//! Personal dictionaries. Only the selected entries and a small catalogue of names cross
//! the webview boundary. The catalogue revision guards editors opened before a switch.
use std::collections::HashSet;
use std::fmt;
use std::io::Write as _;
use std::path::Path;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{DictionaryDraft, DictionaryEntry, DictionaryStore, EntrySource, VocabularyError};

/// The original single dictionary is left intact on first promotion.
pub const PROFILES_FILE_NAME: &str = "dictionary-profiles.json";
/// Maximum number of independent dictionaries on one installation.
pub const MAX_DICTIONARIES: usize = 32;
/// A short user-visible title in Unicode characters.
pub const MAX_PROFILE_NAME: usize = 40;
const PROFILES_SCHEMA: u16 = 2;

/// A single isolated set of terms. The built-in personal dictionary has a translatable name.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryProfile {
    /// Stable across rename. A nil UUID denotes the initial personal dictionary.
    pub id: Uuid,
    /// Absent until the initial dictionary is renamed.
    pub name: Option<String>,
    /// The words of this profile, in matching and glossary order.
    pub entries: Vec<DictionaryEntry>,
}

/// The multi-dictionary file. Its active id and every book change in a single atomic write.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryLibrary {
    schema: u16,
    /// The only profile used for new takes.
    pub active_id: Uuid,
    /// Changes on every durable mutation, including editing a term.
    pub revision: Uuid,
    /// Never empty.
    pub profiles: Vec<DictionaryProfile>,
}

impl fmt::Debug for DictionaryLibrary {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DictionaryLibrary").field("profiles", &self.profiles.len()).finish_non_exhaustive()
    }
}

/// A stable id and the revision that a form, suggestion or switch was based on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryTarget {
    /// Active profile id.
    pub id: Uuid,
    /// Revision of the whole library.
    pub revision: Uuid,
}

/// One item in the selector. No terms belonging to other profiles are sent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProfileSummary {
    /// Profile id.
    pub id: Uuid,
    /// Custom title, or the default personal dictionary title.
    pub name: Option<String>,
    /// Including disabled entries.
    pub count: usize,
}

/// The list the UI switches between. The whole thing travels with the active entries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DictionaryCatalog {
    /// The write guard for this snapshot.
    pub target: DictionaryTarget,
    /// All the choices, in creation order.
    pub profiles: Vec<ProfileSummary>,
    /// A currently recording/processing take keeps its own profile, even after a switch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<RecordingProfile>,
}

/// The retained profile of a running take. The session prevents a stale indicator on later takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordingProfile {
    /// Dictation session id.
    pub session: u64,
    /// Original profile id.
    pub id: Uuid,
}

/// One change, made against the revision held by the calling form.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProfileAction {
    /// Add an empty dictionary and select it.
    Create {
        /// User-facing title.
        name: String,
    },
    /// Copy a dictionary with fresh term ids, then select it.
    Duplicate {
        /// Source dictionary.
        id: Uuid,
        /// New title.
        name: String,
    },
    /// Rename a book without moving its terms.
    Rename {
        /// Existing dictionary.
        id: Uuid,
        /// New title.
        name: String,
    },
    /// Switch the dictionary for future takes.
    Select {
        /// Destination.
        id: Uuid,
    },
    /// Delete a dictionary, choosing a successor first if needed.
    Delete {
        /// Book to remove.
        id: Uuid,
        /// Required if the active book goes away.
        replacement: Option<Uuid>,
    },
    /// Add an entry to the current profile.
    Add {
        /// New spelling and variants.
        entry: DictionaryDraft,
        /// Optional history provenance.
        #[serde(default, rename = "historyId")]
        history_id: Option<Uuid>,
    },
    /// Edit an entry in the selected profile.
    Update {
        /// Term id.
        id: Uuid,
        /// Replacement spelling and variants.
        entry: DictionaryDraft,
    },
    /// Delete a term in the selected profile.
    Remove {
        /// Term id.
        id: Uuid,
    },
    /// Reorder only the active list.
    Reorder {
        /// Every term id, in order.
        ids: Vec<Uuid>,
    },
}

impl fmt::Debug for ProfileAction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Create { .. } => "create",
            Self::Duplicate { .. } => "duplicate",
            Self::Rename { .. } => "rename",
            Self::Select { .. } => "select",
            Self::Delete { .. } => "delete",
            Self::Add { .. } => "add",
            Self::Update { .. } => "update",
            Self::Remove { .. } => "remove",
            Self::Reorder { .. } => "reorder",
        })
    }
}

pub(super) fn invalid(code: &str) -> VocabularyError {
    VocabularyError::Dictionary(code.to_owned())
}

fn title(raw: &str) -> Result<String, VocabularyError> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_PROFILE_NAME || raw.chars().any(char::is_control) {
        return Err(invalid("profile_name"));
    }
    Ok(name.to_owned())
}

impl DictionaryLibrary {
    pub(crate) fn personal(entries: Vec<DictionaryEntry>) -> Self {
        Self {
            schema: PROFILES_SCHEMA,
            active_id: Uuid::nil(),
            revision: Uuid::nil(),
            profiles: vec![DictionaryProfile { id: Uuid::nil(), name: None, entries }],
        }
    }

    /// Validate before opening or restoring a library. The same mis-hearing in *different*
    /// books is allowed. IDs, unlike words, must remain unique across the whole library.
    pub fn validate(&self) -> Result<(), VocabularyError> {
        if self.schema != PROFILES_SCHEMA || self.profiles.is_empty() || self.profiles.len() > MAX_DICTIONARIES {
            return Err(invalid("profile_limit"));
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        let mut terms = HashSet::new();
        if self.profiles.iter().any(|p| p.name.is_none()) {
            names.extend(super::PERSONAL_NAMES.map(str::to_owned));
        }
        for profile in &self.profiles {
            if !ids.insert(profile.id) {
                return Err(invalid("profile_id"));
            }
            match &profile.name {
                Some(name) if &title(name)? != name => return Err(invalid("profile_name")),
                Some(name) if !names.insert(name.to_lowercase()) => return Err(invalid("profile_duplicate")),
                None if !profile.id.is_nil() => return Err(invalid("profile_name")),
                _ => {}
            }
            if profile.entries.iter().any(|e| !terms.insert(e.id)) {
                return Err(invalid("profile_term_id"));
            }
            super::store::check_stored_dictionary(&profile.entries).map_err(VocabularyError::Dictionary)?;
        }
        if !ids.contains(&self.active_id) {
            return Err(invalid("profile_missing"));
        }
        Ok(())
    }

    pub(crate) fn load(path: &Path) -> Result<Self, String> {
        let raw = std::fs::read(path).map_err(|_| "profile_read")?;
        let parsed: Self = serde_json::from_slice(&raw).map_err(|_| "profile_read")?;
        parsed.validate().map_err(|_| "profile_read")?;
        Ok(parsed)
    }

    /// The selected list only. A library read from disk must first pass validation.
    pub fn active(&self) -> &[DictionaryEntry] {
        self.profiles.iter().find(|p| p.id == self.active_id).map_or(&[], |p| p.entries.as_slice())
    }

    pub(super) fn target(&self) -> DictionaryTarget {
        DictionaryTarget { id: self.active_id, revision: self.revision }
    }

    pub(super) fn catalog(&self) -> DictionaryCatalog {
        DictionaryCatalog {
            target: self.target(),
            profiles: self.profiles.iter().map(|p| ProfileSummary { id: p.id, name: p.name.clone(), count: p.entries.len() }).collect(),
            recording: None,
        }
    }

    fn duplicate(&mut self, id: Option<Uuid>, name: String, now: u64) -> Result<(), VocabularyError> {
        if self.profiles.len() >= MAX_DICTIONARIES {
            return Err(invalid("profile_limit"));
        }
        let mut entries = match id {
            None => Vec::new(),
            Some(source) => self.profiles.iter().find(|p| p.id == source).ok_or_else(|| invalid("profile_missing"))?.entries.clone(),
        };
        for entry in &mut entries {
            entry.id = Uuid::new_v4();
            entry.source = EntrySource::Manual;
            entry.created_at_ms = now;
            entry.updated_at_ms = now;
        }
        self.active_id = Uuid::new_v4();
        self.profiles.push(DictionaryProfile { id: self.active_id, name: Some(title(&name)?), entries });
        Ok(())
    }

    pub(super) fn persist(&self, path: &Path, first: bool) -> Result<(), VocabularyError> {
        self.validate()?;
        let error = || VocabularyError::Store("profile_write".into());
        let parent = path.parent().ok_or_else(error)?;
        std::fs::create_dir_all(parent).map_err(|_| error())?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| error())?;
        serde_json::to_writer_pretty(&mut temp, &self).map_err(|_| error())?;
        temp.flush().and_then(|()| temp.as_file().sync_all()).map_err(|_| error())?;
        if Self::load(temp.path()).map_err(|_| error())? != *self {
            return Err(error());
        }
        if first {
            temp.persist_noclobber(path).map_err(|_| error())?;
        } else {
            temp.persist(path).map_err(|_| error())?;
        }
        Ok(())
    }
}

impl DictionaryStore {
    /// A legacy installation stays a single list until its owner first manages profiles.
    pub fn catalog(&self) -> Option<DictionaryCatalog> {
        self.library().map(DictionaryLibrary::catalog)
    }

    /// A missing target is valid on installations still using the single legacy list.
    pub(crate) fn accepts_target(&self, target: Option<DictionaryTarget>) -> bool {
        self.library().map(DictionaryLibrary::target) == target
    }

    /// A stale editor cannot add to the newly selected book, even across an A → B → A round trip.
    pub fn manage(&mut self, target: Option<DictionaryTarget>, action: ProfileAction, now: u64) -> Result<(), VocabularyError> {
        if !self.accepts_target(target) {
            return Err(invalid("profile_stale"));
        }
        let mut library = self.snapshot().clone();
        match action {
            ProfileAction::Create { name } => library.duplicate(None, name, now)?,
            ProfileAction::Duplicate { id, name } => library.duplicate(Some(id), name, now)?,
            ProfileAction::Rename { id, name } => {
                library.profiles.iter_mut().find(|p| p.id == id).ok_or_else(|| invalid("profile_missing"))?.name = Some(title(&name)?)
            }
            ProfileAction::Select { id } => {
                if library.active_id == id {
                    return Ok(());
                }
                if !library.profiles.iter().any(|p| p.id == id) {
                    return Err(invalid("profile_missing"));
                }
                library.active_id = id;
            }
            ProfileAction::Delete { id, replacement } => {
                if library.profiles.len() == 1 {
                    return Err(invalid("profile_last"));
                }
                let index = library.profiles.iter().position(|p| p.id == id).ok_or_else(|| invalid("profile_missing"))?;
                if id == library.active_id {
                    library.active_id = replacement
                        .filter(|next| *next != id && library.profiles.iter().any(|p| p.id == *next))
                        .ok_or_else(|| invalid("profile_replacement"))?;
                }
                library.profiles.remove(index);
            }
            ProfileAction::Add { entry, history_id } => {
                return self.add(&entry, history_id.map_or(EntrySource::Manual, |history_id| EntrySource::History { history_id }), now).map(|_| ());
            }
            ProfileAction::Update { id, entry } => return self.update(id, &entry, now),
            ProfileAction::Remove { id } => return self.remove(id),
            ProfileAction::Reorder { ids } => return self.reorder(&ids),
        }
        self.install_library(library)
    }
}

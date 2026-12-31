//! `dictionary.json` and `rules.json` in the app data directory (docs/dictation.md §16.1), on the
//! shared list persistence of [`crate::list_file`]: every mutation validates the whole new list,
//! writes it atomically and only then replaces the list in memory; a file that cannot be used is
//! moved aside to `<file>.corrupt-<unix seconds>` (never deleted) and the store starts empty.

use std::collections::VecDeque;
use std::path::Path;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    DictionaryDraft, DictionaryEntry, EntrySource, ImportMode, ReplacementRule, RuleDraft, VocabularyError, check_dictionary, check_rules,
    validate_dictionary_draft, validate_rule_draft,
};
use super::{DictionaryLibrary, DictionaryTarget, MAX_UNDOS, PROFILES_FILE_NAME, profiles::invalid};
use crate::list_file::{ListFile, permute};

/// File name of the dictionary inside the app data directory.
pub const DICTIONARY_FILE_NAME: &str = "dictionary.json";
/// File name of the rule list inside the app data directory.
pub const RULES_FILE_NAME: &str = "rules.json";
/// On-disk schema of both files.
pub const VOCABULARY_SCHEMA: u16 = 1;

#[derive(Serialize, Deserialize)]
struct DictionaryFile {
    schema: u16,
    entries: Vec<DictionaryEntry>,
}

#[derive(Serialize, Deserialize)]
struct RulesFile {
    schema: u16,
    rules: Vec<ReplacementRule>,
}

/// A write failure of either file, as the UI sees it (`vocabulary: <path>：<reason>`).
fn store_err(reason: String) -> VocabularyError {
    VocabularyError::Store(reason)
}

fn dictionary_of(file: DictionaryFile) -> Option<Vec<DictionaryEntry>> {
    (file.schema == VOCABULARY_SCHEMA).then_some(file.entries)
}

/// A stored dictionary is usable when every entry is in its normalised form and the list keeps the rules.
pub(super) fn check_stored_dictionary(entries: &[DictionaryEntry]) -> Result<(), String> {
    let valid = || -> Result<(), VocabularyError> {
        for e in entries {
            let draft = DictionaryDraft { term: e.term.clone(), heard_as: e.heard_as.clone(), enabled: e.enabled };
            if validate_dictionary_draft(&draft)? != draft {
                return Err(VocabularyError::Dictionary(format!("词条「{}」不是规范形式", e.term)));
            }
        }
        check_dictionary(entries)
    };
    valid().map_err(|e| e.to_string())
}

fn rules_of(file: RulesFile) -> Option<Vec<ReplacementRule>> {
    (file.schema == VOCABULARY_SCHEMA).then_some(file.rules)
}

/// Stored rules are usable when every rule is in its normalised form (its regex compiles) and the
/// list keeps the rules.
fn check_stored_rules(rules: &[ReplacementRule]) -> Result<(), String> {
    let valid = || -> Result<(), VocabularyError> {
        for r in rules {
            let draft = RuleDraft::from(r);
            if validate_rule_draft(&draft)? != draft {
                return Err(VocabularyError::Rules(format!("规则「{}」不是规范形式", r.name)));
            }
        }
        check_rules(rules)
    };
    valid().map_err(|e| e.to_string())
}

/// Personal dictionary. Before the first profile change the file is exactly the legacy list;
/// afterwards only the versioned library is authoritative. Older apps cannot overwrite it.
#[derive(Debug)]
pub struct DictionaryStore {
    legacy: Option<ListFile>,
    path: std::path::PathBuf,
    library: DictionaryLibrary,
    writable: bool,
    removed: VecDeque<Removal>,
}

/// Only deletions requested by the entry editor are reversible. Do not accept an arbitrary
/// entry, provenance or timestamps from the webview to restore one.
struct Removal {
    entry: DictionaryEntry,
    index: usize,
    previous: Option<Uuid>,
    next: Option<Uuid>,
}

impl std::fmt::Debug for Removal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Removal(..)")
    }
}

impl DictionaryStore {
    /// A broken multi-profile library must not silently fall back to the original single list.
    pub fn open(dir: &Path) -> (Self, Option<String>) {
        let path = dir.join(PROFILES_FILE_NAME);
        if !matches!(path.try_exists(), Ok(false)) {
            return match DictionaryLibrary::load(&path) {
                Ok(library) => (Self { legacy: None, path, library, writable: true, removed: VecDeque::new() }, None),
                Err(_) => (
                    Self { legacy: None, path, library: DictionaryLibrary::personal(Vec::new()), writable: false, removed: VecDeque::new() },
                    Some("profile_read".to_owned()),
                ),
            };
        }
        let (file, entries, notice) = ListFile::load(dir, DICTIONARY_FILE_NAME, VOCABULARY_SCHEMA, dictionary_of, check_stored_dictionary);
        let writable = file.writable();
        (Self { legacy: Some(file), path, library: DictionaryLibrary::personal(entries), writable, removed: VecDeque::new() }, notice)
    }

    /// Read-only (in particular for the standalone speech service). No migration or quarantine.
    pub fn read(dir: &Path) -> Result<Vec<DictionaryEntry>, String> {
        Ok(Self::read_snapshot(dir)?.active().to_vec())
    }

    /// Resolve the source once. A legacy file is always the original personal dictionary.
    pub(crate) fn read_snapshot(dir: &Path) -> Result<DictionaryLibrary, String> {
        if let Some(library) = Self::read_library(dir)? {
            return Ok(library);
        }
        ListFile::read(dir, DICTIONARY_FILE_NAME, VOCABULARY_SCHEMA, dictionary_of, check_stored_dictionary).map(DictionaryLibrary::personal)
    }

    /// A validated multi-profile document, only when one exists.
    pub fn read_library(dir: &Path) -> Result<Option<DictionaryLibrary>, String> {
        let path = dir.join(PROFILES_FILE_NAME);
        if !path.try_exists().map_err(|_| "profile_read")? {
            return Ok(None);
        }
        DictionaryLibrary::load(&path).map(Some)
    }

    /// The multi-profile document, if this installation has opted in.
    pub fn library(&self) -> Option<&DictionaryLibrary> {
        self.legacy.is_none().then_some(&self.library)
    }

    pub(crate) fn snapshot(&self) -> &DictionaryLibrary {
        &self.library
    }

    /// The selected list only, in matching order.
    pub fn entries(&self) -> &[DictionaryEntry] {
        self.library.active()
    }

    /// The requested dictionary as the caller saw it. A stale form must re-read the catalogue
    /// before it may inspect another book, even after an A → B → A round trip.
    pub(crate) fn entries_at(&self, target: DictionaryTarget) -> Result<&[DictionaryEntry], VocabularyError> {
        if self.library().is_none_or(|library| library.revision != target.revision) {
            return Err(invalid("profile_stale"));
        }
        self.book_entries(target.id)
    }

    /// A historical hit may come from any dictionary. Bind a cross-book query to the
    /// catalogue's primary target, including its revision, and return only the requested ids.
    pub(crate) fn entries_by_id(&self, target: DictionaryTarget, ids: &[Uuid]) -> Result<Vec<DictionaryEntry>, VocabularyError> {
        if !self.accepts_target(Some(target)) {
            return Err(invalid("profile_stale"));
        }
        Ok(self.library.by_entry_ids(ids))
    }

    /// Supplement a single-book suggestion scan with only the historical hits missing from
    /// that book. Replay enables each fired term explicitly, while the known-form filter
    /// consults enabled entries only. No terms of another book become active or reach the UI.
    pub fn include_replay_hits(
        dir: &Path,
        target: Option<DictionaryTarget>,
        history: &[crate::history::HistoryText],
        entries: &mut Vec<DictionaryEntry>,
    ) -> Result<(), String> {
        let Some(target) = target else { return Ok(()) };
        let mut seen: std::collections::HashSet<_> = entries.iter().map(|e| e.id).collect();
        let ids: Vec<_> = history.iter().flat_map(|take| &take.vocabulary.corrections).map(|hit| hit.id).filter(|id| seen.insert(*id)).collect();
        if ids.is_empty() {
            return Ok(());
        }
        let library = Self::read_library(dir)?.filter(|library| library.revision == target.revision).ok_or("profile_stale")?;
        entries.extend(library.by_entry_ids(&ids).into_iter().map(|entry| DictionaryEntry { enabled: false, ..entry }));
        Ok(())
    }

    pub(super) fn book_entries(&self, id: Uuid) -> Result<&[DictionaryEntry], VocabularyError> {
        self.library.profiles.iter().find(|book| book.id == id).map(|book| book.entries.as_slice()).ok_or_else(|| invalid("profile_missing"))
    }

    /// Profile identity for the current dictionary. Before profiles all entries are personal.
    pub fn profile_id(&self) -> Option<Uuid> {
        self.library().map(|lib| lib.active_id)
    }

    /// Ignoring a suggestion in one project must not suppress it in another.
    pub(crate) fn learning_dir(&self, root: &Path) -> std::path::PathBuf {
        Self::learning_dir_for(root, self.profile_id().unwrap_or_default())
    }

    pub(crate) fn learning_dir_for(root: &Path, profile: Uuid) -> std::path::PathBuf {
        if profile.is_nil() { root.to_owned() } else { root.join("dictionary-learning").join(profile.to_string()) }
    }

    /// Build a new immutable vocabulary for future work. Running takes retain their Arc.
    pub fn compile(&self, rules: &[ReplacementRule]) -> super::Vocabulary {
        match self.library() {
            Some(library) => super::Vocabulary::from_library(library, rules),
            None => super::Vocabulary::compile(self.entries(), rules),
        }
    }

    pub(crate) fn install_library(&mut self, mut library: DictionaryLibrary) -> Result<(), VocabularyError> {
        if !self.writable {
            return Err(store_err("profile_read".into()));
        }
        let first = self.legacy.is_some();
        let unchanged = if first {
            // A single-list app might have saved a word since startup. Leave that file
            // authoritative until it can be promoted with all its latest entries.
            let parent = self.path.parent().ok_or_else(|| store_err("profile_read".into()))?;
            let entries = ListFile::read(parent, DICTIONARY_FILE_NAME, VOCABULARY_SCHEMA, dictionary_of, check_stored_dictionary)
                .map_err(|_| store_err("profile_read".into()))?;
            entries == self.entries()
        } else {
            DictionaryLibrary::load(&self.path).map_err(store_err)? == self.library
        };
        if !unchanged {
            return Err(super::profiles::invalid("profile_stale"));
        }
        library.revision = Uuid::new_v4();
        library.persist(&self.path, first)?;
        if self.library.active_id != library.active_id {
            self.removed.clear();
        }
        self.library = library;
        self.legacy = None;
        Ok(())
    }

    fn commit(&mut self, entries: Vec<DictionaryEntry>) -> Result<(), VocabularyError> {
        self.commit_to(self.library.active_id, entries)
    }

    /// Commit exactly one book, leaving both the primary and the enabled order untouched.
    pub(super) fn commit_to(&mut self, id: Uuid, entries: Vec<DictionaryEntry>) -> Result<(), VocabularyError> {
        check_dictionary(&entries)?;
        if let Some(file) = &self.legacy {
            if !id.is_nil() {
                return Err(invalid("profile_missing"));
            }
            if !matches!(self.path.try_exists(), Ok(false)) {
                return Err(super::profiles::invalid("profile_stale"));
            }
            file.save(&DictionaryFile { schema: VOCABULARY_SCHEMA, entries: entries.clone() }).map_err(store_err)?;
            self.library = DictionaryLibrary::personal(entries);
            return Ok(());
        }
        let mut next = self.library.clone();
        let book = next.profiles.iter_mut().find(|p| p.id == id).ok_or_else(|| invalid("profile_missing"))?;
        book.entries = entries;
        self.install_library(next)
    }

    /// Append a new entry; returns its id.
    pub fn add(&mut self, draft: &DictionaryDraft, source: EntrySource, now_ms: u64) -> Result<Uuid, VocabularyError> {
        self.add_to(self.library.active_id, draft, source, now_ms)
    }

    pub(super) fn add_to(&mut self, profile: Uuid, draft: &DictionaryDraft, source: EntrySource, now_ms: u64) -> Result<Uuid, VocabularyError> {
        let draft = validate_dictionary_draft(draft)?;
        let id = Uuid::new_v4();
        let mut entries = self.book_entries(profile)?.to_vec();
        entries.push(DictionaryEntry {
            id,
            term: draft.term,
            heard_as: draft.heard_as,
            enabled: draft.enabled,
            source,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        });
        self.commit_to(profile, entries)?;
        Ok(id)
    }

    /// Replace an entry's term, mis-hearings and flag (its source and creation time stay).
    pub fn update(&mut self, id: Uuid, draft: &DictionaryDraft, now_ms: u64) -> Result<(), VocabularyError> {
        let draft = validate_dictionary_draft(draft)?;
        let mut entries = self.entries().to_vec();
        let Some(entry) = entries.iter_mut().find(|e| e.id == id) else { return Err(unknown_entry(id)) };
        entry.term = draft.term;
        entry.heard_as = draft.heard_as;
        entry.enabled = draft.enabled;
        entry.updated_at_ms = now_ms;
        self.commit(entries)
    }

    /// Delete an entry.
    pub fn remove(&mut self, id: Uuid) -> Result<(), VocabularyError> {
        if !self.entries().iter().any(|e| e.id == id) {
            return Err(unknown_entry(id));
        }
        let entries = self.entries().iter().filter(|e| e.id != id).cloned().collect();
        self.commit(entries)
    }

    pub(super) fn remove_for_undo(&mut self, id: Uuid) -> Result<(), VocabularyError> {
        let list = self.entries();
        let index = list.iter().position(|e| e.id == id).ok_or_else(|| unknown_entry(id))?;
        let record = Removal { entry: list[index].clone(), index, previous: list[..index].last().map(|e| e.id), next: list.get(index + 1).map(|e| e.id) };
        self.remove(id)?;
        self.removed.retain(|record| record.entry.id != id);
        self.removed.push_back(record);
        if self.removed.len() > MAX_UNDOS {
            self.removed.pop_front();
        }
        Ok(())
    }

    pub(super) fn restore_removed(&mut self, id: Uuid) -> Result<(), VocabularyError> {
        let at = self.removed.iter().position(|record| record.entry.id == id).ok_or_else(|| invalid("profile_stale"))?;
        let record = &self.removed[at];
        let mut entries = self.entries().to_vec();
        if entries.iter().any(|e| e.id == id) {
            return Err(invalid("profile_stale"));
        }
        let position = |id| entries.iter().position(|entry| entry.id == id);
        let index =
            record.next.and_then(position).or_else(|| record.previous.and_then(position).map(|i| i + 1)).unwrap_or_else(|| record.index.min(entries.len()));
        entries.insert(index, record.entry.clone());
        self.commit(entries)?;
        self.removed.remove(at);
        Ok(())
    }

    /// Put `entry` back exactly as it was, in its place (the undo of an AI tool's change,
    /// docs/dictation.md §25): same id, source and timestamps. The entry must still be there.
    pub fn restore(&mut self, entry: DictionaryEntry) -> Result<(), VocabularyError> {
        let draft = DictionaryDraft { term: entry.term.clone(), heard_as: entry.heard_as.clone(), enabled: entry.enabled };
        if validate_dictionary_draft(&draft)? != draft {
            return Err(VocabularyError::Dictionary(format!("词条「{}」不是规范形式", entry.term)));
        }
        let mut entries = self.entries().to_vec();
        let Some(slot) = entries.iter_mut().find(|e| e.id == entry.id) else { return Err(unknown_entry(entry.id)) };
        *slot = entry;
        self.commit(entries)
    }

    /// Put the entries in the order of `ids`, which must be exactly the current ids.
    pub fn reorder(&mut self, ids: &[Uuid]) -> Result<(), VocabularyError> {
        let entries = permute(self.entries(), ids, |e| e.id).ok_or_else(|| VocabularyError::Dictionary("新的顺序必须恰好包含现有的全部词条".into()))?;
        self.commit(entries)
    }

    /// Put `entries` in the place of the dictionary, as they are (a backup's import,
    /// docs/dictation.md §4.6; a batch of learning suggestions and its 撤销, §16.10): checked like a
    /// stored file, every entry in its normalised form and the whole list within the rules, and
    /// written in one go. Refused whole, the file and the list unchanged.
    pub fn restore_list(&mut self, entries: Vec<DictionaryEntry>) -> Result<(), VocabularyError> {
        let unnormalised = entries.iter().find(|e| {
            let draft = DictionaryDraft { term: e.term.clone(), heard_as: e.heard_as.clone(), enabled: e.enabled };
            validate_dictionary_draft(&draft).ok().as_ref() != Some(&draft)
        });
        if let Some(e) = unnormalised {
            return Err(VocabularyError::Dictionary(format!("词条「{}」不是规范形式", e.term)));
        }
        self.commit(entries)
    }
}

fn unknown_entry(id: Uuid) -> VocabularyError {
    VocabularyError::Dictionary(format!("没有 id 为 {id} 的词条"))
}

fn unknown_rule(id: Uuid) -> VocabularyError {
    VocabularyError::Rules(format!("没有 id 为 {id} 的规则"))
}

/// The replacement rules (`rules.json`), in execution order.
#[derive(Debug)]
pub struct RuleStore {
    file: ListFile,
    rules: Vec<ReplacementRule>,
}

/// Where a stored rule came from and whether it waits for the user's approval.
#[derive(Clone, Debug, Default)]
struct Origin {
    source: EntrySource,
    pending: bool,
}

fn rule_from(draft: RuleDraft, id: Uuid, created_at_ms: u64, now_ms: u64, origin: Origin) -> ReplacementRule {
    ReplacementRule {
        id,
        name: draft.name,
        kind: draft.kind,
        pattern: draft.pattern,
        replacement: draft.replacement,
        case_sensitive: draft.case_sensitive,
        // A rule waiting for approval is off until the user turns it on.
        enabled: draft.enabled && !origin.pending,
        created_at_ms,
        updated_at_ms: now_ms,
        source: origin.source,
        pending: origin.pending,
    }
}

/// What a change by `draft` leaves of `rule`'s origin: the source stays; turning the rule on
/// approves it (docs/dictation.md §25).
fn origin_after(rule: &ReplacementRule, draft: &RuleDraft) -> Origin {
    Origin { source: rule.source.clone(), pending: rule.pending && !draft.enabled }
}

impl RuleStore {
    /// Open `dir/rules.json`; the second value is the notice for the UI when the file could not be
    /// used (a stored regex that no longer compiles counts as unusable).
    pub fn open(dir: &Path) -> (Self, Option<String>) {
        let (file, rules, notice) = ListFile::load(dir, RULES_FILE_NAME, VOCABULARY_SCHEMA, rules_of, check_stored_rules);
        (Self { file, rules }, notice)
    }

    /// The rules of `dir/rules.json`, read with the same checks as [`Self::open`] and no side
    /// effect (docs/dictation.md §23).
    pub fn read(dir: &Path) -> Result<Vec<ReplacementRule>, String> {
        ListFile::read(dir, RULES_FILE_NAME, VOCABULARY_SCHEMA, rules_of, check_stored_rules)
    }

    /// Current rules, in execution order.
    pub fn rules(&self) -> &[ReplacementRule] {
        &self.rules
    }

    fn commit(&mut self, rules: Vec<ReplacementRule>) -> Result<(), VocabularyError> {
        check_rules(&rules)?;
        self.file.save(&RulesFile { schema: VOCABULARY_SCHEMA, rules: rules.clone() }).map_err(store_err)?;
        self.rules = rules;
        Ok(())
    }

    /// Append a new rule typed on the rules page; returns its id.
    pub fn add(&mut self, draft: &RuleDraft, now_ms: u64) -> Result<Uuid, VocabularyError> {
        self.add_from(draft, EntrySource::Manual, false, now_ms)
    }

    /// Append a new rule written by `source`; `pending` keeps it off until the user approves it
    /// (an AI tool's rule, docs/dictation.md §25). Returns its id.
    pub fn add_from(&mut self, draft: &RuleDraft, source: EntrySource, pending: bool, now_ms: u64) -> Result<Uuid, VocabularyError> {
        let draft = validate_rule_draft(draft)?;
        let id = Uuid::new_v4();
        let mut rules = self.rules.clone();
        rules.push(rule_from(draft, id, now_ms, now_ms, Origin { source, pending }));
        self.commit(rules)?;
        Ok(id)
    }

    /// Replace a rule (id, position, creation time and source stay). Turning a rule that waits for
    /// approval on approves it.
    pub fn update(&mut self, id: Uuid, draft: &RuleDraft, now_ms: u64) -> Result<(), VocabularyError> {
        self.update_with(id, draft, None, now_ms)
    }

    /// [`Self::update`], keeping the rule waiting for approval (`Some(true)`, an AI tool changing a
    /// rule it created that is still waiting) or approving it (`Some(false)`); `None` decides as
    /// [`Self::update`] does.
    pub fn update_with(&mut self, id: Uuid, draft: &RuleDraft, pending: Option<bool>, now_ms: u64) -> Result<(), VocabularyError> {
        let draft = validate_rule_draft(draft)?;
        let mut rules = self.rules.clone();
        let Some(rule) = rules.iter_mut().find(|r| r.id == id) else { return Err(unknown_rule(id)) };
        let mut origin = origin_after(rule, &draft);
        if let Some(pending) = pending {
            origin.pending = pending;
        }
        *rule = rule_from(draft, id, rule.created_at_ms, now_ms, origin);
        self.commit(rules)
    }

    /// Put `rule` back exactly as it was, in its place (the undo of an AI tool's change,
    /// docs/dictation.md §25): same id, source, flags and timestamps. The rule must still be there.
    pub fn restore(&mut self, rule: ReplacementRule) -> Result<(), VocabularyError> {
        let draft = RuleDraft::from(&rule);
        if validate_rule_draft(&draft)? != draft {
            return Err(VocabularyError::Rules(format!("规则「{}」不是规范形式", rule.name)));
        }
        let mut rules = self.rules.clone();
        let Some(slot) = rules.iter_mut().find(|r| r.id == rule.id) else { return Err(unknown_rule(rule.id)) };
        *slot = rule;
        self.commit(rules)
    }

    /// Delete a rule.
    pub fn remove(&mut self, id: Uuid) -> Result<(), VocabularyError> {
        if !self.rules.iter().any(|r| r.id == id) {
            return Err(unknown_rule(id));
        }
        let rules = self.rules.iter().filter(|r| r.id != id).cloned().collect();
        self.commit(rules)
    }

    /// Put the rules in the order of `ids`, which must be exactly the current ids.
    pub fn reorder(&mut self, ids: &[Uuid]) -> Result<(), VocabularyError> {
        let rules = permute(&self.rules, ids, |r| r.id).ok_or_else(|| VocabularyError::Rules("新的顺序必须恰好包含现有的全部规则".into()))?;
        self.commit(rules)
    }

    /// Put `rules` in the place of the list, as they are (a backup's import, docs/dictation.md
    /// §4.6): checked like a stored file, every rule in its normalised form (its regex compiles)
    /// and the whole list within the rules, and written in one go. Refused whole, the file and the
    /// list unchanged.
    pub fn restore_list(&mut self, rules: Vec<ReplacementRule>) -> Result<(), VocabularyError> {
        let unnormalised = rules.iter().find(|r| {
            let draft = RuleDraft::from(*r);
            validate_rule_draft(&draft).ok().as_ref() != Some(&draft)
        });
        if let Some(r) = unnormalised {
            return Err(VocabularyError::Rules(format!("规则「{}」不是规范形式", r.name)));
        }
        self.commit(rules)
    }

    /// `rules_import` (docs/dictation.md §16.5): `replace` makes `drafts` the list; `merge` updates
    /// same-name rules in place and appends the rest. All or nothing.
    pub fn import(&mut self, drafts: &[RuleDraft], mode: ImportMode, now_ms: u64) -> Result<(), VocabularyError> {
        let drafts = drafts.iter().map(validate_rule_draft).collect::<Result<Vec<_>, _>>()?;
        let rules = match mode {
            ImportMode::Replace => drafts.into_iter().map(|d| rule_from(d, Uuid::new_v4(), now_ms, now_ms, Origin::default())).collect(),
            ImportMode::Merge => {
                let mut rules = self.rules.clone();
                for draft in drafts {
                    match rules.iter_mut().find(|r| r.name == draft.name) {
                        Some(rule) => {
                            let origin = origin_after(rule, &draft);
                            *rule = rule_from(draft, rule.id, rule.created_at_ms, now_ms, origin);
                        }
                        None => rules.push(rule_from(draft, Uuid::new_v4(), now_ms, now_ms, Origin::default())),
                    }
                }
                rules
            }
        };
        self.commit(rules)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vocabulary::{MAX_DICTIONARY_ENTRIES, MAX_RULES, RuleKind};

    fn draft(term: &str, heard: &[&str]) -> DictionaryDraft {
        DictionaryDraft { term: term.into(), heard_as: heard.iter().map(|h| (*h).to_owned()).collect(), enabled: true }
    }

    fn rule(name: &str, kind: RuleKind, pattern: &str, replacement: &str) -> RuleDraft {
        RuleDraft { name: name.into(), kind, pattern: pattern.into(), replacement: replacement.into(), case_sensitive: true, enabled: true }
    }

    fn corrupt_files(dir: &Path, name: &str) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| n.starts_with(&format!("{name}.corrupt-")))
            .collect();
        names.sort();
        names
    }

    /// A legacy writer can finish between opening the list and the first profile action.
    /// Never promote a stale snapshot, and never replace another writer's new library.
    #[test]
    fn regression_promotion_preserves_words_added_by_a_late_legacy_writer() {
        use crate::vocabulary::ProfileAction;
        let dir = tempfile::tempdir().unwrap();
        let (mut other, _) = DictionaryStore::open(dir.path());
        other.add(&draft("first", &[]), EntrySource::Manual, 1).unwrap();
        let (mut stale, _) = DictionaryStore::open(dir.path());
        other.add(&draft("second", &[]), EntrySource::Manual, 2).unwrap();
        let path = dir.path().join(super::PROFILES_FILE_NAME);
        let create = || ProfileAction::Create { name: "Lab".into() };
        assert!(stale.manage(None, create(), 3).is_err());
        assert!(!path.exists());
        assert_eq!(DictionaryStore::read(dir.path()).unwrap(), other.entries());
        let (mut latest, _) = DictionaryStore::open(dir.path());
        other.manage(None, create(), 4).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(latest.manage(None, create(), 5).is_err());
        assert!(latest.add(&draft("third", &[]), EntrySource::Manual, 6).is_err());
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        assert_eq!(DictionaryStore::open(dir.path()).0.snapshot().profiles[0].entries.len(), 2);
    }

    /// Windows feedback 06a34883: the same heard form must resolve independently per book.
    #[test]
    fn regression_dictionary_profiles_isolate_words_and_keep_the_last_good_file() {
        use crate::vocabulary::ProfileAction;
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = DictionaryStore::open(dir.path());
        let original = store.add(&draft("星禾", &["星河"]), EntrySource::Manual, 1).unwrap();
        let old_bytes = std::fs::read(dir.path().join(DICTIONARY_FILE_NAME)).unwrap();
        assert!(store.catalog().is_none());
        let old_take = store.compile(&[]);
        store.manage(None, ProfileAction::Create { name: "内容制作".into() }, 2).unwrap();
        let b = store.catalog().unwrap().target;
        assert_ne!(b.id, Uuid::nil());
        assert!(store.entries().is_empty());
        assert_eq!(std::fs::read(dir.path().join(DICTIONARY_FILE_NAME)).unwrap(), old_bytes);
        store.manage(Some(b), ProfileAction::Add { entry: draft("星合", &["星河"]), history_id: None }, 3).unwrap();
        assert_eq!(store.compile(&[]).correct("星河").text, "星合");
        assert_eq!(old_take.correct("星河").text, "星禾");
        assert_eq!(store.compile(&[]).glossary(), ["星合"]);
        let now = store.catalog().unwrap().target;
        assert!(store.manage(Some(b), ProfileAction::Add { entry: draft("过期窗口", &[]), history_id: None }, 4).is_err());
        assert!(store.manage(Some(now), ProfileAction::Add { entry: draft("同本冲突", &["星河"]), history_id: None }, 4).is_err());
        assert!(store.manage(Some(now), ProfileAction::Create { name: "  内容制作  ".into() }, 4).is_err());
        store.manage(Some(now), ProfileAction::Select { id: Uuid::nil() }, 5).unwrap();
        assert_eq!(store.entries()[0].id, original);
        let mut store = DictionaryStore::open(dir.path()).0;
        assert_eq!(store.entries()[0].id, original);
        let at = store.catalog().unwrap().target;
        store.manage(Some(at), ProfileAction::Duplicate { id: at.id, name: "副本".into() }, 6).unwrap();
        let copied = store.catalog().unwrap().target;
        assert_ne!(store.entries()[0].id, original);
        assert!(store.manage(Some(copied), ProfileAction::Remove { id: original }, 7).is_err());
        assert!(store.manage(Some(copied), ProfileAction::Delete { id: copied.id, replacement: None }, 7).is_err());
        store.manage(Some(copied), ProfileAction::Delete { id: copied.id, replacement: Some(b.id) }, 8).unwrap();
        assert_eq!(DictionaryStore::read(dir.path()).unwrap()[0].term, "星合");
        assert_eq!(store.catalog().unwrap().profiles.len(), 2);
        let file = dir.path().join(super::PROFILES_FILE_NAME);
        std::fs::write(&file, b"broken").unwrap();
        let (mut bad, notice) = DictionaryStore::open(dir.path());
        assert!(notice.is_some() && bad.entries().is_empty());
        assert!(DictionaryStore::read(dir.path()).is_err());
        assert!(bad.add(&draft("blocked", &[]), EntrySource::Manual, 9).is_err());
        assert_eq!(std::fs::read(file).unwrap(), b"broken");
    }

    /// Add / update / remove / reorder round-trip through the file; the temporary file is renamed
    /// away; a refused change touches neither the file nor the list.
    #[test]
    fn dictionary_store_round_trips_every_mutation() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, notice) = DictionaryStore::open(dir.path());
        assert!(notice.is_none() && store.entries().is_empty());
        let a = store.add(&draft(" Voltip ", &["沃提普", " ", "我提", "沃提普"]), EntrySource::Manual, 10).unwrap();
        let history = Uuid::new_v4();
        let b = store.add(&draft("good idea", &["谷歌IDR"]), EntrySource::History { history_id: history }, 20).unwrap();
        assert_eq!(store.entries()[0].term, "Voltip", "trimmed");
        assert_eq!(store.entries()[0].heard_as, ["沃提普", "我提"], "blank dropped, duplicate collapsed");
        let reopened = DictionaryStore::open(dir.path()).0;
        assert_eq!(reopened.entries(), store.entries());
        assert_eq!(reopened.entries()[1].source, EntrySource::History { history_id: history });
        store.update(a, &DictionaryDraft { enabled: false, ..draft("Voltip", &["沃提普"]) }, 30).unwrap();
        let e = &store.entries()[0];
        assert_eq!((e.enabled, e.heard_as.len(), e.created_at_ms, e.updated_at_ms), (false, 1, 10, 30));
        store.reorder(&[b, a]).unwrap();
        assert_eq!(DictionaryStore::open(dir.path()).0.entries()[0].id, b);
        for bad in [vec![a], vec![a, a], vec![a, Uuid::new_v4()], vec![b, a, a]] {
            assert!(store.reorder(&bad).unwrap_err().to_string().contains("全部词条"), "{bad:?}");
        }
        // Refusals leave everything as it was.
        let before = std::fs::read_to_string(dir.path().join(DICTIONARY_FILE_NAME)).unwrap();
        assert!(store.add(&draft("voltip", &[]), EntrySource::Manual, 40).unwrap_err().to_string().contains("已有「Voltip」"));
        assert!(store.add(&draft("X", &["沃提普"]), EntrySource::Manual, 40).unwrap_err().to_string().contains("已是「Voltip」的误识别写法"));
        assert!(store.add(&draft("Y", &["good idea"]), EntrySource::Manual, 40).unwrap_err().to_string().contains("正确写法"));
        assert!(store.update(Uuid::new_v4(), &draft("Z", &[]), 40).unwrap_err().to_string().contains("没有 id"));
        assert!(store.remove(Uuid::new_v4()).unwrap_err().to_string().starts_with("dictionary: 没有 id"));
        assert_eq!(std::fs::read_to_string(dir.path().join(DICTIONARY_FILE_NAME)).unwrap(), before);
        assert_eq!(store.entries().len(), 2);
        store.remove(a).unwrap();
        assert_eq!(DictionaryStore::open(dir.path()).0.entries().len(), 1);
        assert!(!dir.path().join("dictionary.json.tmp").exists());
        assert!(format!("{store:?}").contains("dictionary.json"));
    }

    #[test]
    fn dictionary_store_caps_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = DictionaryStore::open(dir.path());
        for i in 0..MAX_DICTIONARY_ENTRIES {
            store.add(&draft(&format!("term{i}"), &[]), EntrySource::Manual, 1).unwrap();
        }
        let err = store.add(&draft("one more", &[]), EntrySource::Manual, 1).unwrap_err();
        assert!(err.to_string().contains("最多 500 条"), "{err}");
        assert_eq!(DictionaryStore::open(dir.path()).0.entries().len(), MAX_DICTIONARY_ENTRIES);
    }

    /// A corrupt file never stops the store: it is renamed to `<file>.corrupt-<secs>` (twice in one
    /// second gets a suffix, nothing is ever overwritten or deleted), the store starts empty and
    /// says so, and it writes the original path again afterwards.
    #[test]
    fn corrupt_dictionary_files_are_quarantined_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DICTIONARY_FILE_NAME);
        std::fs::write(&path, b"{not json").unwrap();
        let (mut store, notice) = DictionaryStore::open(dir.path());
        let notice = notice.unwrap();
        assert!(notice.contains("dictionary.json 无法使用") && notice.contains(".corrupt-"), "{notice}");
        assert!(store.entries().is_empty() && !path.exists());
        let aside = corrupt_files(dir.path(), DICTIONARY_FILE_NAME);
        assert_eq!(aside.len(), 1);
        assert_eq!(std::fs::read(dir.path().join(&aside[0])).unwrap(), b"{not json");
        // Wrong schema, and a well-formed file whose content breaks the rules, are unusable too.
        std::fs::write(&path, br#"{"schema":9,"entries":[]}"#).unwrap();
        assert!(DictionaryStore::open(dir.path()).1.unwrap().contains("schema 不是 1"));
        let dup = format!(
            r#"{{"schema":1,"entries":[{{"id":"{}","term":"A","heard_as":[],"enabled":true,"source":{{"kind":"manual"}},"created_at_ms":1,"updated_at_ms":1}},{{"id":"{}","term":"a","heard_as":[],"enabled":true,"source":{{"kind":"manual"}},"created_at_ms":1,"updated_at_ms":1}}]}}"#,
            Uuid::new_v4(),
            Uuid::new_v4()
        );
        std::fs::write(&path, dup).unwrap();
        assert!(DictionaryStore::open(dir.path()).1.unwrap().contains("已有「A」"));
        let untrimmed = format!(
            r#"{{"schema":1,"entries":[{{"id":"{}","term":" A ","enabled":true,"source":{{"kind":"manual"}},"created_at_ms":1,"updated_at_ms":1}}]}}"#,
            Uuid::new_v4()
        );
        std::fs::write(&path, untrimmed).unwrap();
        assert!(DictionaryStore::open(dir.path()).1.unwrap().contains("不是规范形式"));
        assert_eq!(corrupt_files(dir.path(), DICTIONARY_FILE_NAME).len(), 4, "every bad file is kept, none overwritten");
        store.add(&draft("fresh", &[]), EntrySource::Manual, 1).unwrap();
        assert_eq!(DictionaryStore::open(dir.path()).0.entries()[0].term, "fresh");
    }

    /// A file that cannot be read (here: a directory in its place) is neither moved nor
    /// overwritten: the store starts empty, says so, and refuses to write.
    #[test]
    fn unreadable_files_make_the_store_read_only() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(RULES_FILE_NAME)).unwrap();
        let (mut rules, notice) = RuleStore::open(dir.path());
        assert!(notice.unwrap().contains("rules.json 无法读取"));
        let err = rules.add(&rule("a", RuleKind::Literal, "a", "b"), 1).unwrap_err();
        assert!(matches!(err, VocabularyError::Store(_)) && err.to_string().contains("为避免覆盖不写入"), "{err}");
        assert!(dir.path().join(RULES_FILE_NAME).is_dir(), "untouched");
        // A data directory that is a file: nothing can be written under it.
        let blocked = dir.path().join("blocked");
        std::fs::write(&blocked, b"x").unwrap();
        let (mut store, _) = DictionaryStore::open(&blocked);
        assert!(store.add(&draft("x", &[]), EntrySource::Manual, 1).unwrap_err().to_string().starts_with("vocabulary:"));
    }

    /// Rules keep their order; add / update / remove / reorder persist; an invalid regex is refused
    /// before it reaches the file; names are unique.
    #[test]
    fn rule_store_keeps_order_and_rejects_invalid_rules() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = RuleStore::open(dir.path());
        let a = store.add(&rule("a", RuleKind::Literal, "x", "y"), 1).unwrap();
        let b = store.add(&rule("b", RuleKind::Regex, r"issue (\d+)", "#$1"), 2).unwrap();
        assert_eq!(RuleStore::open(dir.path()).0.rules().iter().map(|r| r.id).collect::<Vec<_>>(), [a, b]);
        let err = store.add(&rule("c", RuleKind::Regex, "(unclosed", ""), 3).unwrap_err();
        assert!(err.to_string().starts_with("rules: 规则「c」：正则无法编译"), "{err}");
        assert!(store.add(&rule("a", RuleKind::Literal, "p", ""), 3).unwrap_err().to_string().contains("已有名为「a」"));
        store.update(a, &RuleDraft { replacement: "z".into(), ..rule("a2", RuleKind::Literal, "x", "") }, 5).unwrap();
        let r = &store.rules()[0];
        assert_eq!((r.id, r.name.as_str(), r.replacement.as_str(), r.created_at_ms, r.updated_at_ms), (a, "a2", "z", 1, 5));
        assert!(store.update(Uuid::new_v4(), &rule("q", RuleKind::Literal, "q", ""), 5).unwrap_err().to_string().contains("没有 id"));
        store.reorder(&[b, a]).unwrap();
        assert_eq!(RuleStore::open(dir.path()).0.rules()[0].id, b);
        assert!(store.reorder(&[b]).is_err());
        store.remove(b).unwrap();
        assert!(store.remove(b).is_err());
        assert_eq!(RuleStore::open(dir.path()).0.rules().len(), 1);
        // A stored regex that does not compile makes the file unusable (quarantined).
        let bad = format!(
            r#"{{"schema":1,"rules":[{{"id":"{}","name":"x","kind":"regex","pattern":"(","replacement":"","case_sensitive":true,"enabled":true,"created_at_ms":1,"updated_at_ms":1}}]}}"#,
            Uuid::new_v4()
        );
        std::fs::write(dir.path().join(RULES_FILE_NAME), bad).unwrap();
        let (store, notice) = RuleStore::open(dir.path());
        assert!(store.rules().is_empty());
        assert!(notice.unwrap().contains("正则无法编译"));
        assert_eq!(corrupt_files(dir.path(), RULES_FILE_NAME).len(), 1);
    }

    /// Import: replace swaps the list, merge updates same-name rules in place and appends the rest;
    /// a merge over the cap or an invalid draft changes nothing.
    #[test]
    fn rule_import_replaces_or_merges_all_or_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = RuleStore::open(dir.path());
        let keep = store.add(&rule("keep", RuleKind::Literal, "k", "K"), 1).unwrap();
        let update = store.add(&rule("update", RuleKind::Literal, "u", "U"), 1).unwrap();
        store.import(&[rule("update", RuleKind::Regex, "u+", "UU"), rule("new", RuleKind::Literal, "n", "N")], ImportMode::Merge, 9).unwrap();
        let names: Vec<(&str, Uuid)> = store.rules().iter().map(|r| (r.name.as_str(), r.id)).collect();
        assert_eq!(&names[..2], &[("keep", keep), ("update", update)], "same-name rules keep id and position");
        assert_eq!(names[2].0, "new");
        assert_eq!((store.rules()[1].kind, store.rules()[1].replacement.as_str(), store.rules()[1].created_at_ms), (RuleKind::Regex, "UU", 1));
        let before = store.rules().to_vec();
        assert!(store.import(&[rule("bad", RuleKind::Regex, "[", "")], ImportMode::Merge, 9).is_err());
        let many: Vec<RuleDraft> = (0..MAX_RULES).map(|i| rule(&format!("r{i}"), RuleKind::Literal, "p", "")).collect();
        assert!(store.import(&many, ImportMode::Merge, 9).unwrap_err().to_string().contains("最多 200 条"));
        assert_eq!(store.rules(), &before[..], "refused imports change nothing");
        store.import(&many, ImportMode::Replace, 9).unwrap();
        assert_eq!(store.rules().len(), MAX_RULES);
        assert!(store.rules().iter().all(|r| r.id != keep), "replace gives new ids");
        store.import(&[], ImportMode::Replace, 9).unwrap();
        assert!(RuleStore::open(dir.path()).0.rules().is_empty());
    }

    /// docs/dictation.md §25: a rule an AI tool writes keeps its source through every change; one
    /// that waits for approval is off until the user turns it on, which approves it; a merge by
    /// name approves it the same way; an undo puts a rule or an entry back exactly, in its place.
    #[test]
    fn a_waiting_rule_keeps_its_source_and_turning_it_on_approves_it() {
        let dir = tempfile::tempdir().unwrap();
        let (mut store, _) = RuleStore::open(dir.path());
        let source = EntrySource::Mcp { client: "Claude Code".into() };
        let manual = store.add(&rule("git push", RuleKind::Literal, "给他push", "git push"), 1).unwrap();
        let waiting = store.add_from(&rule("飞书", RuleKind::Literal, "非书", "飞书"), source.clone(), true, 2).unwrap();
        let r = &store.rules()[1];
        assert_eq!((r.enabled, r.pending, &r.source), (false, true, &source), "created off and waiting");
        assert_eq!(store.rules()[0].source, EntrySource::Manual);
        let reopened = RuleStore::open(dir.path()).0;
        assert_eq!(reopened.rules(), store.rules(), "persisted");
        // Edited, still off: still waiting (as an AI tool keeps it).
        store.update(waiting, &RuleDraft { enabled: false, ..rule("飞书", RuleKind::Literal, "非书", "飞书 Lark") }, 3).unwrap();
        assert!(store.rules()[1].pending && store.rules()[1].source == source);
        store.update_with(waiting, &rule("飞书", RuleKind::Literal, "非书", "飞书"), Some(true), 4).unwrap();
        assert_eq!((store.rules()[1].enabled, store.rules()[1].pending), (false, true), "kept waiting: off whatever the draft says");
        let before = store.rules()[1].clone();
        store.update(waiting, &rule("飞书", RuleKind::Literal, "非书", "飞书"), 5).unwrap();
        let r = &store.rules()[1];
        assert_eq!((r.enabled, r.pending, &r.source, r.created_at_ms), (true, false, &source, 2), "turned on: approved, the source stays");
        store.restore(before.clone()).unwrap();
        assert_eq!(store.rules()[1], before, "put back exactly");
        assert_eq!(store.rules()[0].id, manual, "in its place");
        let gone = ReplacementRule { id: Uuid::new_v4(), ..before.clone() };
        assert!(store.restore(gone).unwrap_err().to_string().contains("没有 id"));
        let invalid = ReplacementRule { kind: RuleKind::Regex, pattern: "(".into(), ..before.clone() };
        assert!(store.restore(invalid).is_err(), "a rule that does not validate is never put back");
        store.import(&[rule("飞书", RuleKind::Literal, "非书", "飞书")], ImportMode::Merge, 6).unwrap();
        assert_eq!(
            (store.rules()[1].pending, store.rules()[1].enabled, &store.rules()[1].source),
            (false, true, &source),
            "an import that turns it on approves it"
        );
        let (mut dictionary, _) = DictionaryStore::open(dir.path());
        let id = dictionary.add(&draft("Voltip", &["维他命"]), source.clone(), 1).unwrap();
        let entry = dictionary.entries()[0].clone();
        dictionary.update(id, &draft("Voltip", &["维他命", "沃提普"]), 2).unwrap();
        dictionary.restore(entry.clone()).unwrap();
        assert_eq!(dictionary.entries(), std::slice::from_ref(&entry));
        assert!(dictionary.restore(DictionaryEntry { id: Uuid::new_v4(), ..entry.clone() }).is_err());
        assert!(dictionary.restore(DictionaryEntry { term: " Voltip ".into(), ..entry }).unwrap_err().to_string().contains("规范形式"));
    }

    /// docs/dictation.md §23: the readers see what the stores saved and never touch the files; an
    /// unusable file is reported and left exactly where it was (no `.corrupt-` copy).
    #[test]
    fn reading_the_dictionary_and_the_rules_never_moves_the_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(DictionaryStore::read(dir.path()).unwrap().is_empty() && RuleStore::read(dir.path()).unwrap().is_empty());
        let (mut dictionary, _) = DictionaryStore::open(dir.path());
        let term = dictionary.add(&draft("Voltip", &["沃提普"]), EntrySource::Manual, 1).unwrap();
        let (mut rules, _) = RuleStore::open(dir.path());
        let rule_id = rules.add(&rule("keep", RuleKind::Literal, "k", "K"), 1).unwrap();
        assert_eq!(DictionaryStore::read(dir.path()).unwrap()[0].id, term);
        assert_eq!(RuleStore::read(dir.path()).unwrap()[0].id, rule_id);
        for name in [DICTIONARY_FILE_NAME, RULES_FILE_NAME] {
            std::fs::write(dir.path().join(name), b"{broken").unwrap();
        }
        assert!(DictionaryStore::read(dir.path()).unwrap_err().contains("dictionary.json 无法使用"));
        assert!(RuleStore::read(dir.path()).unwrap_err().contains("rules.json 无法使用"));
        for name in [DICTIONARY_FILE_NAME, RULES_FILE_NAME] {
            assert_eq!(std::fs::read(dir.path().join(name)).unwrap(), b"{broken");
            assert!(corrupt_files(dir.path(), name).is_empty());
        }
    }
}

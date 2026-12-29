//! Local notes on a transcript. They never enter the entry's JSON, sync revisions, recognition
//! statistics, learning examples or a new model request. Save and discard are compare-and-swap
//! operations on the same connection that deletes and trims entries.
use std::collections::BTreeMap;
use std::fmt;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{HistoryReader, HistoryStore, MAX_QUERY_LIMIT};
use crate::CoreError;

/// Which version the author started from. An edit of an edit retains the initial source.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditSource {
    /// The recogniser's words.
    Raw,
    /// The original result, possibly polished.
    Result,
    /// An AI preset's later version.
    Processed,
}

/// A local text version, independent of the take and its time-aligned subtitles.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditedText {
    /// Point of departure.
    pub source: EditSource,
    /// The author's full text including line breaks.
    pub text: String,
    /// Unix time of this write, in milliseconds.
    pub at_ms: u64,
}

impl fmt::Debug for EditedText {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EditedText").field("source", &self.source).field("bytes", &self.text.len()).finish_non_exhaustive()
    }
}

impl EditedText {
    pub(crate) fn valid(&self, draft: bool) -> bool {
        // A long recording may be much longer than a single paste.
        self.text.len() <= 4 * 1024 * 1024 && !self.text.contains('\0') && (draft || !self.text.trim().is_empty())
    }
}

/// One saved version and, independently, an interrupted editing session.
#[derive(Clone, Default, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntryEdits {
    /// Required on the next change. Absent only until the first write.
    pub revision: Option<Uuid>,
    /// The version the reader sees.
    pub saved: Option<EditedText>,
    /// Only a local editor may resume this; never exported or indexed.
    pub draft: Option<EditedText>,
}

/// What one write changes.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum EditChange {
    /// Publish the version locally and clear the working draft.
    Save {
        /// Which version was edited.
        source: EditSource,
        /// Edited text.
        text: String,
    },
    /// Keep a working copy, including an intentionally empty input.
    Draft {
        /// Which version was edited.
        source: EditSource,
        /// The input so far.
        text: String,
    },
    /// Abandon the unsaved input.
    Discard,
    /// Remove the saved version without touching the original.
    Remove,
}

impl fmt::Debug for EditChange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Save { .. } => "Save",
            Self::Draft { .. } => "Draft",
            Self::Discard => "Discard",
            Self::Remove => "Remove",
        })
    }
}

fn db_error(_: rusqlite::Error) -> CoreError {
    CoreError::History("history_edit_write".into())
}
fn read(conn: &Connection, id: Uuid) -> rusqlite::Result<Option<EntryEdits>> {
    conn.prepare_cached("SELECT json FROM history_edits WHERE entry_id=?1")?
        .query_row([id.to_string()], |row| {
            let raw: String = row.get(0)?;
            serde_json::from_str(&raw).map_err(|_| rusqlite::Error::InvalidQuery)
        })
        .optional()
}

pub(super) fn write(conn: &Connection, id: Uuid, edits: &EntryEdits) -> Result<(), CoreError> {
    let search = edits.saved.as_ref().map(|item| item.text.to_lowercase()).unwrap_or_default();
    let json = serde_json::to_string(edits).map_err(|_| CoreError::History("history_edit_invalid".into()))?;
    conn.execute(
        "INSERT INTO history_edits(entry_id,search,json) VALUES(?1,?2,?3)
        ON CONFLICT(entry_id) DO UPDATE SET search=excluded.search,json=excluded.json",
        params![id.to_string(), search, json],
    )
    .map_err(db_error)?;
    Ok(())
}

impl HistoryStore {
    /// Apply a change only if both the entry and the expected local revision still exist.
    pub fn change_edit(&mut self, id: Uuid, expected: Option<Uuid>, change: EditChange) -> Result<EntryEdits, CoreError> {
        let tx = self.conn_mut()?.transaction().map_err(db_error)?;
        if !tx.prepare_cached("SELECT 1 FROM entries WHERE id=?1").map_err(db_error)?.exists([id.to_string()]).map_err(db_error)? {
            return Err(CoreError::Invalid("history_edit_gone".into()));
        }
        let mut edits = read(&tx, id).map_err(db_error)?.unwrap_or_default();
        if edits.revision != expected {
            return Err(CoreError::Invalid("history_edit_conflict".into()));
        }
        match change {
            EditChange::Save { source, text } => {
                edits.saved = Some(EditedText { source, text, at_ms: crate::now_ms() });
                edits.draft = None;
            }
            EditChange::Draft { source, text } => edits.draft = Some(EditedText { source, text, at_ms: crate::now_ms() }),
            EditChange::Discard => edits.draft = None,
            EditChange::Remove => edits.saved = None,
        }
        if edits.saved.as_ref().is_some_and(|s| !s.valid(false)) || edits.draft.as_ref().is_some_and(|s| !s.valid(true)) {
            return Err(CoreError::Invalid("history_edit_invalid".into()));
        }
        // An empty tombstone prevents an outdated editor overwriting a save-then-remove.
        edits.revision = Some(Uuid::new_v4());
        write(&tx, id, &edits)?;
        tx.commit().map_err(db_error)?;
        Ok(edits)
    }
}

impl HistoryReader {
    /// Read a page of local edits. Mirror connections never receive this request.
    pub fn edits(&self, ids: &[Uuid]) -> Result<BTreeMap<Uuid, EntryEdits>, CoreError> {
        if ids.len() > MAX_QUERY_LIMIT as usize {
            return Err(CoreError::Invalid("history_edits_limit".into()));
        }
        let page = self.read(|conn| {
            let mut out = BTreeMap::new();
            for &id in ids {
                if let Some(edits) = read(conn, id)? {
                    out.insert(id, edits);
                }
            }
            Ok(out)
        })?;
        Ok(page.unwrap_or_default())
    }
}

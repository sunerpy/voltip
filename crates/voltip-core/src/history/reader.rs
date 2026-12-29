//! The reading side of the history database (docs/dictation.md §4.4): the interface's history
//! queries, answered by the bridge from a read-only connection of its own instead of the core's
//! command channel. WAL lets it read while the core writes; before the core has created the
//! database every query answers empty.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::store::{BUSY_TIMEOUT, NEWEST_FIRST, decode, int};
use super::{CorrectionVia, HISTORY_DB_FILE_NAME, HistoryEntry, derived};
use crate::CoreError;
use crate::dictation::TakeKind;
use crate::scenes::AppRef;
use crate::vocabulary::VocabularyHits;

/// The most entries one `history_query` returns.
pub const MAX_QUERY_LIMIT: u32 = 200;
/// The most boundaries one `history_stats` takes: the local midnights from the Monday five weeks
/// before this one to tomorrow (42 days, 43 boundaries).
pub const MAX_STATS_BOUNDARIES: usize = 43;

/// `history_query`: which entries, and which page of them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryQuery {
    /// Entries at or after this instant (a local midnight the page computed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since_ms: Option<u64>,
    /// Starred entries only.
    #[serde(default)]
    pub starred: bool,
    /// Entries whose text was not inserted (left on the clipboard, or failed).
    #[serde(default)]
    pub failed: bool,
    /// Entries of this kind only (docs/dictation.md §39: the translations, the questions).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<TakeKind>,
    /// Case-insensitive text the entry contains (the fields the page's search always used).
    #[serde(default)]
    pub query: String,
    /// Entries to skip, newest first.
    #[serde(default)]
    pub offset: u32,
    /// Entries to return, 1..=[`MAX_QUERY_LIMIT`].
    pub limit: u32,
}

/// `history_query`'s answer.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryPage {
    /// The page, newest first.
    pub entries: Vec<HistoryEntry>,
    /// Entries that match the query, on every page.
    pub matching: u32,
    /// Entries in the history.
    pub total: u32,
}

/// The dictations of one span (docs/dictation.md §4.5).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryStatsBucket {
    /// Dictations.
    pub count: u32,
    /// Characters recognised.
    pub raw_chars: u64,
    /// Characters the clean-up changed.
    pub corrected_chars: u64,
    /// Recording time.
    pub spoken_ms: u64,
    /// Recognition plus clean-up, summed.
    pub latency_ms: u64,
}

/// `history_stats`'s answer: one bucket per span between two boundaries, and every dictation.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryStats {
    /// `buckets[i]` holds `boundaries[i] <= at_ms < boundaries[i + 1]`.
    pub buckets: Vec<HistoryStatsBucket>,
    /// The whole history.
    pub total: HistoryStatsBucket,
}

/// `history_hits`: how often each dictionary entry and each rule fired in the history.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryHits {
    /// Dictionary entry id → corrections made.
    pub dictionary: BTreeMap<Uuid, u32>,
    /// Rule id → replacements made.
    pub rules: BTreeMap<Uuid, u32>,
}

/// The most entries [`HistoryReader::recent_texts`] reads at once.
pub const MAX_RECENT_TEXTS: usize = 2000;

/// One recognised take's texts as [`HistoryReader::recent_texts`] reads them: what the dictionary
/// and the rules work on in a backtest (docs/dictation.md §16.9) and in the correction summary.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryText {
    /// The entry's id.
    pub id: Uuid,
    /// When it was recorded.
    pub at_ms: u64,
    /// The recognised text, before the dictionary.
    pub raw_text: String,
    /// The text that was inserted: the polished text (when `refined`) after the corrections and
    /// the rules.
    pub text: String,
    /// The AI polish made the text (`HistoryEntry.refined`).
    pub refined: bool,
    /// The polish was asked to write in this language (`HistoryEntry.output_language`,
    /// docs/dictation.md §21.7): the text is a translation, so its polish teaches nothing.
    pub translated: bool,
    /// The corrections and rules that fired (`HistoryEntry.vocabulary`; empty when none did).
    pub vocabulary: VocabularyHits,
    /// The whole take as the user corrected it in the application it went to
    /// (`HistoryEntry.corrected`, docs/dictation.md §35); `None` when they did not teach it.
    pub corrected: Option<String>,
    /// How that correction was read: taught by selection, or read by 自动跟踪输入框里的修改
    /// (§35.10); `None` without a correction (or one read without it, counted as taught).
    pub corrected_via: Option<CorrectionVia>,
}

/// [`HistoryReader::search`]: which entries, and where the page starts (docs/dictation.md §25).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HistorySearch {
    /// At or after this instant.
    pub since_ms: Option<u64>,
    /// Before this instant.
    pub until_ms: Option<u64>,
    /// An application's id, or part of its name (ASCII case-insensitive).
    pub app: Option<String>,
    /// Text the entry's texts, application or scene contain (ASCII case-insensitive).
    pub query: Option<String>,
    /// Start after the entry at this time with this database row (the previous page's `next`).
    pub after: Option<(u64, i64)>,
    /// Entries on the page, 1..=[`MAX_QUERY_LIMIT`].
    pub limit: u32,
}

/// One entry of a [`SearchPage`] and its database row (what a cursor after it names).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SearchEntry {
    /// The entry.
    pub entry: HistoryEntry,
    /// Its row.
    pub row: i64,
}

/// [`HistoryReader::search`]'s answer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SearchPage {
    /// The page, newest first.
    pub entries: Vec<SearchEntry>,
    /// Where the next page starts (`None` at the end).
    pub next: Option<(u64, i64)>,
}

/// The bridge's connection to `history.sqlite3`, opened read-only at the first query.
#[derive(Debug)]
pub struct HistoryReader {
    path: PathBuf,
    conn: Mutex<Option<Connection>>,
}

impl HistoryReader {
    /// The reader of `data_dir/history.sqlite3`; nothing is opened yet.
    pub fn new(data_dir: &Path) -> Self {
        Self::at(&data_dir.join(HISTORY_DB_FILE_NAME))
    }

    /// The reader of the history database at `path` (a phone's copy of a computer's history,
    /// docs/dictation.md §20.8); nothing is opened yet.
    pub fn at(path: &Path) -> Self {
        Self { path: path.to_path_buf(), conn: Mutex::new(None) }
    }

    /// Run `read` on the connection; `Ok(None)` while there is no database yet.
    pub(super) fn read<T>(&self, read: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<Option<T>, CoreError> {
        let mut slot = self.conn.lock();
        if slot.is_none() {
            if !self.path.exists() {
                return Ok(None);
            }
            let conn = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(err)?;
            conn.busy_timeout(BUSY_TIMEOUT).map_err(err)?;
            *slot = Some(conn);
        }
        let Some(conn) = slot.as_ref() else { return Ok(None) };
        match read(conn) {
            Ok(value) => Ok(Some(value)),
            // The core creates the tables right after the file.
            Err(rusqlite::Error::SqliteFailure(_, Some(message))) if message.starts_with("no such table") => Ok(None),
            Err(e) => Err(err(e)),
        }
    }

    /// A page of the entries `query` selects, newest first.
    pub fn query(&self, query: &HistoryQuery) -> Result<HistoryPage, CoreError> {
        self.query_with_edits(query, false)
    }

    /// The local editor searches committed versions too, using the same filters and pagination.
    pub fn query_local(&self, query: &HistoryQuery) -> Result<HistoryPage, CoreError> {
        self.query_with_edits(query, true)
    }

    fn query_with_edits(&self, query: &HistoryQuery, edits: bool) -> Result<HistoryPage, CoreError> {
        if !(1..=MAX_QUERY_LIMIT).contains(&query.limit) {
            return Err(CoreError::Invalid(format!("history_query: limit 1–{MAX_QUERY_LIMIT}")));
        }
        let mut filter = String::from(" WHERE 1 = 1");
        let mut args: Vec<Value> = Vec::new();
        if let Some(since) = query.since_ms {
            filter.push_str(" AND at_ms >= ?");
            args.push(Value::Integer(int(since)));
        }
        if query.starred {
            filter.push_str(" AND starred = 1");
        }
        if query.failed {
            filter.push_str(" AND outcome NOT IN ('inserted', 'answered')");
        }
        if let Some(kind) = query.kind {
            // A selection's translation (docs/dictation.md §39.11) is listed with what was spoken for one.
            let kinds: &[TakeKind] = if kind == TakeKind::Translate { &[kind, TakeKind::TranslateSelection] } else { &[kind] };
            filter.push_str(if kinds.len() == 1 { " AND kind = ?" } else { " AND kind IN (?, ?)" });
            args.extend(kinds.iter().map(|kind| Value::Text(derived::kind_name(*kind).to_owned())));
        }
        if let Some(needle) = derived::search_needle(&query.query) {
            let scenes = derived::additional_scene_matches(&needle);
            filter.push_str(" AND (instr(search, ?) > 0");
            if edits {
                filter.push_str(" OR id IN (SELECT entry_id FROM history_edits WHERE instr(search, ?) > 0)");
                args.push(Value::Text(needle.clone()));
            }
            args.push(Value::Text(needle));
            if !scenes.is_empty() {
                // scene_id is a per-device UUID. Only the category in the stored scene is
                // stable across devices. A malformed row must not abort the whole search.
                filter.push_str(" OR CASE WHEN scene_id IS NOT NULL AND json_valid(json) THEN json_extract(json, '$.scene.builtin') END IN (");
                filter.push_str(&vec!["?"; scenes.len()].join(","));
                filter.push(')');
                args.extend(scenes.into_iter().map(|id| Value::Text(id.to_owned())));
            }
            filter.push(')');
        }
        let page = self.read(|conn| {
            // Count and page must refer to the same snapshot, including any saved phone
            // edits. Stop the newest-first scan as soon as the known last hit is found.
            // With a rare recent match, asking for a full page would scan all 20,000 rows
            // again to prove there was no second match (79.7 ms in the coverage run).
            let tx = conn.unchecked_transaction()?;
            let total = count(&tx, "SELECT COUNT(*) FROM entries", [])?;
            let matching = count(&tx, &format!("SELECT COUNT(*) FROM entries{filter}"), params_from_iter(&args))?;
            let limit = query.limit.min(matching.saturating_sub(query.offset));
            let rows = if limit == 0 {
                Vec::new()
            } else {
                args.extend([Value::Integer(i64::from(limit)), Value::Integer(i64::from(query.offset))]);
                let mut stmt = tx.prepare(&format!("SELECT json FROM entries{filter} {NEWEST_FIRST} LIMIT ? OFFSET ?"))?;
                stmt.query_map(params_from_iter(args), |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?
            };
            tx.commit()?;
            Ok(HistoryPage { entries: rows.iter().filter_map(|json| decode(json)).collect(), matching, total })
        })?;
        Ok(page.unwrap_or_default())
    }

    /// One entry, `None` when it is not (or no longer) in the history.
    pub fn entry(&self, id: Uuid) -> Result<Option<HistoryEntry>, CoreError> {
        let json = self.read(|conn| conn.query_row("SELECT json FROM entries WHERE id = ?1", [id.to_string()], |row| row.get::<_, String>(0)).optional())?;
        Ok(json.flatten().as_deref().and_then(decode))
    }

    /// The dictations between each two of `boundaries` (increasing, 2..=[`MAX_STATS_BOUNDARIES`]),
    /// and in the whole history.
    pub fn stats(&self, boundaries: &[u64]) -> Result<HistoryStats, CoreError> {
        let (Some(&first), Some(&last)) = (boundaries.first(), boundaries.last()) else { return Err(bad_boundaries()) };
        if boundaries.len() < 2 || boundaries.len() > MAX_STATS_BOUNDARIES || boundaries.windows(2).any(|w| w[0] >= w[1]) {
            return Err(bad_boundaries());
        }
        let empty = HistoryStats { buckets: vec![HistoryStatsBucket::default(); boundaries.len() - 1], total: HistoryStatsBucket::default() };
        let stats = self.read(|conn| {
            let mut stats = empty.clone();
            let mut stmt = conn.prepare(
                "SELECT at_ms, raw_chars, corrected_chars, spoken_ms, latency_ms FROM entries WHERE counts_for_stats = 1 AND at_ms >= ?1 AND at_ms < ?2",
            )?;
            let rows = stmt.query_map(params![int(first), int(last)], |row| Ok((row.get::<_, i64>(0)?, bucket_row(row, 1)?)))?;
            for row in rows {
                let (at_ms, one) = row?;
                let at_ms = u64::try_from(at_ms).unwrap_or(0);
                // At least one boundary is ≤ at_ms (the first) and at least one is > it (the last).
                let index = boundaries.partition_point(|b| *b <= at_ms).saturating_sub(1);
                if let Some(bucket) = stats.buckets.get_mut(index) {
                    add(bucket, &one);
                }
            }
            stats.total = conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(raw_chars), 0), COALESCE(SUM(corrected_chars), 0), COALESCE(SUM(spoken_ms), 0), COALESCE(SUM(latency_ms), 0) \
                 FROM entries WHERE counts_for_stats = 1",
                [],
                |row| {
                    let mut total = bucket_row(row, 1)?;
                    total.count = u32::try_from(row.get::<_, i64>(0)?).unwrap_or(u32::MAX);
                    Ok(total)
                },
            )?;
            Ok(stats)
        })?;
        Ok(stats.unwrap_or(empty))
    }

    /// Hits per dictionary entry and per rule over the whole history.
    pub fn hits(&self) -> Result<HistoryHits, CoreError> {
        let hits = self.read(|conn| {
            let mut out = HistoryHits::default();
            let mut stmt = conn.prepare("SELECT list, item_id, SUM(count) FROM hits GROUP BY list, item_id")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?)))?;
            for row in rows {
                let (list, id, n) = row?;
                let (Ok(id), Ok(n)) = (id.parse::<Uuid>(), u32::try_from(n)) else { continue };
                match list.as_str() {
                    "corrections" => out.dictionary.insert(id, n),
                    "rules" => out.rules.insert(id, n),
                    _ => None,
                };
            }
            Ok(out)
        })?;
        Ok(hits.unwrap_or_default())
    }

    /// The newest `limit` (1..=[`MAX_RECENT_TEXTS`]) recognised takes, newest first: dictations
    /// and translations only — no voice edits, no questions, none of the texts a phone sent as text,
    /// which nothing recognised, and no imported file (docs/dictation.md §31), which may hold other
    /// people's words.
    pub fn recent_texts(&self, limit: usize) -> Result<Vec<HistoryText>, CoreError> {
        self.recent_for_profile(limit, None)
    }

    /// Suggestions and backtests see only the selected dictionary's takes. Records from before
    /// profile support belong to the personal dictionary, identified by the nil UUID.
    pub fn recent_for_profile(&self, limit: usize, profile: Option<Uuid>) -> Result<Vec<HistoryText>, CoreError> {
        if !(1..=MAX_RECENT_TEXTS).contains(&limit) {
            return Err(CoreError::Invalid(format!("recent_texts: limit 1–{MAX_RECENT_TEXTS}")));
        }
        let texts = self.read(|conn| {
            let mut stmt = conn.prepare(&format!(
                "SELECT id, at_ms, json_extract(json, '$.raw_text'), json_extract(json, '$.text'), json_extract(json, '$.refined'), \
                 json_extract(json, '$.vocabulary'), json_extract(json, '$.corrected.text'), \
                 json_extract(json, '$.corrected.via'), json_extract(json, '$.output_language') FROM entries \
                 WHERE kind IN ('dictation', 'translate') AND COALESCE(json_extract(json, '$.origin.kind'), '') NOT IN ('typed', 'clipboard') \
                 AND json_extract(json, '$.file') IS NULL \
                 AND (?2 IS NULL OR COALESCE(json_extract(json, '$.dictionary_id'), ?3) = ?2) {NEWEST_FIRST} LIMIT ?1"
            ))?;
            let rows = stmt.query_map(params![i64::try_from(limit).unwrap_or(i64::MAX), profile.map(|v| v.to_string()), Uuid::nil().to_string()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (id, at_ms, raw_text, text, refined, vocabulary, corrected, via, output_language) = row?;
                let Ok(id) = id.parse::<Uuid>() else { continue };
                out.push(HistoryText {
                    id,
                    at_ms: u64::try_from(at_ms).unwrap_or(0),
                    raw_text: raw_text.unwrap_or_default(),
                    text: text.unwrap_or_default(),
                    refined: refined == Some(1),
                    translated: output_language.is_some(),
                    vocabulary: vocabulary.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default(),
                    corrected,
                    corrected_via: via.and_then(|v| serde_json::from_value(serde_json::Value::String(v)).ok()),
                });
            }
            Ok(out)
        })?;
        Ok(texts.unwrap_or_default())
    }

    /// A page of [`HistorySearch`] for the MCP service's `history_search` (docs/dictation.md §25),
    /// newest first: the entries in its time window, of its application, whose texts, application
    /// or scene contain its query (ASCII case-insensitive). Unlike [`Self::query`] the query never
    /// looks at a voice edit's selection, which the service does not share.
    pub fn search(&self, search: &HistorySearch) -> Result<SearchPage, CoreError> {
        if !(1..=MAX_QUERY_LIMIT).contains(&search.limit) {
            return Err(CoreError::Invalid(format!("history search: limit 1–{MAX_QUERY_LIMIT}")));
        }
        let mut filter = String::from(" WHERE 1 = 1");
        let mut args: Vec<Value> = Vec::new();
        if let Some(since) = search.since_ms {
            filter.push_str(" AND at_ms >= ?");
            args.push(Value::Integer(int(since)));
        }
        if let Some(until) = search.until_ms {
            filter.push_str(" AND at_ms < ?");
            args.push(Value::Integer(int(until)));
        }
        if let Some((at_ms, row)) = search.after {
            filter.push_str(" AND (at_ms < ? OR (at_ms = ? AND rowid < ?))");
            args.extend([Value::Integer(int(at_ms)), Value::Integer(int(at_ms)), Value::Integer(row)]);
        }
        if let Some(app) = search.app.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
            filter.push_str(" AND (app_id = ? OR instr(lower(COALESCE(json_extract(json, '$.app.name'), '')), ?) > 0)");
            args.extend([Value::Text(app.to_owned()), Value::Text(app.to_ascii_lowercase())]);
        }
        if let Some(needle) = search.query.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
            let fields = ["$.raw_text", "$.text", "$.processed.text", "$.app.name", "$.app.id", "$.scene.name"];
            let any = fields.iter().map(|f| format!("instr(lower(COALESCE(json_extract(json, '{f}'), '')), ?) > 0")).collect::<Vec<_>>().join(" OR ");
            filter.push_str(&format!(" AND ({any})"));
            args.extend(fields.iter().map(|_| Value::Text(needle.to_ascii_lowercase())));
        }
        let page = self.read(|conn| {
            let mut page_args = args.clone();
            page_args.push(Value::Integer(i64::from(search.limit) + 1));
            let mut stmt = conn.prepare(&format!("SELECT rowid, at_ms, json FROM entries{filter} {NEWEST_FIRST} LIMIT ?"))?;
            let rows = stmt
                .query_map(params_from_iter(&page_args), |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let more = rows.len() > search.limit as usize;
            let mut entries = Vec::new();
            let mut last = None;
            for (row, at_ms, json) in rows.into_iter().take(search.limit as usize) {
                // A row that does not decode is passed over, the page still moves past it.
                last = Some((u64::try_from(at_ms).unwrap_or(0), row));
                entries.extend(decode(&json).map(|entry| SearchEntry { entry, row }));
            }
            Ok(SearchPage { entries, next: if more { last } else { None } })
        })?;
        Ok(page.unwrap_or_default())
    }

    /// The applications the history saw, newest first, one per id, at most `limit` — what the
    /// scene editor offers to pick from (docs/dictation.md §18.6).
    pub fn recent_apps(&self, limit: usize) -> Result<Vec<AppRef>, CoreError> {
        let apps = self.read(|conn| {
            let mut out: Vec<AppRef> = Vec::new();
            let mut stmt = conn.prepare(&format!("SELECT json_extract(json, '$.app') FROM entries WHERE app_id IS NOT NULL {NEWEST_FIRST}"))?;
            let mut rows = stmt.query([])?;
            while out.len() < limit {
                let Some(row) = rows.next()? else { break };
                let Some(app) = row.get::<_, Option<String>>(0)?.and_then(|json| serde_json::from_str::<AppRef>(&json).ok()) else { continue };
                if !out.iter().any(|a| a.id == app.id) {
                    out.push(app);
                }
            }
            Ok(out)
        })?;
        Ok(apps.unwrap_or_default())
    }

    /// Which of `ids` are applications the history saw. Read newest first, up to the last one
    /// found: the interface asks for the applications of the entries it shows.
    pub fn known_apps(&self, ids: &HashSet<&str>) -> Result<HashSet<String>, CoreError> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let known = self.read(|conn| {
            let mut out = HashSet::new();
            let mut stmt = conn.prepare(&format!("SELECT app_id FROM entries WHERE app_id IS NOT NULL {NEWEST_FIRST}"))?;
            let mut rows = stmt.query([])?;
            while out.len() < ids.len() {
                let Some(row) = rows.next()? else { break };
                let id = row.get_ref(0)?.as_str()?;
                if ids.contains(id) && !out.contains(id) {
                    out.insert(id.to_owned());
                }
            }
            Ok(out)
        })?;
        Ok(known.unwrap_or_default())
    }

    /// Every application the history saw, by id.
    pub fn app_ids(&self) -> Result<HashSet<String>, CoreError> {
        let ids = self.read(|conn| {
            let mut stmt = conn.prepare("SELECT DISTINCT app_id FROM entries WHERE app_id IS NOT NULL")?;
            stmt.query_map([], |row| row.get(0))?.collect()
        })?;
        Ok(ids.unwrap_or_default())
    }
}

fn err(e: impl std::fmt::Display) -> CoreError {
    CoreError::History(e.to_string())
}

fn bad_boundaries() -> CoreError {
    CoreError::Invalid(format!("history_stats: 2–{MAX_STATS_BOUNDARIES} increasing boundaries"))
}

fn count(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> rusqlite::Result<u32> {
    conn.query_row(sql, args, |row| row.get::<_, i64>(0)).map(|n| u32::try_from(n).unwrap_or(u32::MAX))
}

/// The four sums of a stats row, starting at column `from`; `count` is 1 (one entry).
fn bucket_row(row: &rusqlite::Row<'_>, from: usize) -> rusqlite::Result<HistoryStatsBucket> {
    let at = |i: usize| row.get::<_, i64>(from + i).map(|n| u64::try_from(n).unwrap_or(0));
    Ok(HistoryStatsBucket { count: 1, raw_chars: at(0)?, corrected_chars: at(1)?, spoken_ms: at(2)?, latency_ms: at(3)? })
}

fn add(bucket: &mut HistoryStatsBucket, one: &HistoryStatsBucket) {
    bucket.count = bucket.count.saturating_add(one.count);
    bucket.raw_chars = bucket.raw_chars.saturating_add(one.raw_chars);
    bucket.corrected_chars = bucket.corrected_chars.saturating_add(one.corrected_chars);
    bucket.spoken_ms = bucket.spoken_ms.saturating_add(one.spoken_ms);
    bucket.latency_ms = bucket.latency_ms.saturating_add(one.latency_ms);
}

//! Dictation history (docs/dictation.md §4): an SQLite database in the app data dir,
//! `history.sqlite3`, newest first, capped at [`MAX_ENTRIES`]. The core owns the only writing
//! connection ([`HistoryStore`]); the bridge answers the interface's queries from a read-only one
//! ([`HistoryReader`]). A `history.json` from before is imported once and kept under another name.
//! A file that cannot be used is moved aside and logged — it never stops the app from starting.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::dictation::{ClipboardCode, InjectNote, InsertCheck, MAX_EDIT_SELECTION_CHARS, OutputMode, Segment, TakeKind, Via};
use crate::presets::PresetRef;
use crate::scenes::{AppRef, SceneRef};
use crate::vocabulary::VocabularyHits;

mod derived;
mod edits;
pub use edits::{EditChange, EditSource, EditedText, EntryEdits};
pub mod export;
pub mod process;
mod reader;
mod revs;
mod store;

pub use derived::{corrected_chars, counts_for_stats};
pub use reader::{
    HistoryHits, HistoryPage, HistoryQuery, HistoryReader, HistorySearch, HistoryStats, HistoryStatsBucket, HistoryText, MAX_QUERY_LIMIT, MAX_RECENT_TEXTS,
    MAX_STATS_BOUNDARIES, SearchEntry, SearchPage,
};
pub use revs::{ChangeBatch, Outbox, SHORTENED_FIELD_CHARS, SHORTENED_TEXT_CHARS, bounded};
pub use store::HistoryStore;
pub use store::Restored;
pub(crate) use store::{BUSY_TIMEOUT, SCHEMA as TABLES, insert_copy};

/// The database inside the app data directory.
pub const HISTORY_DB_FILE_NAME: &str = "history.sqlite3";
/// The file the history lived in before the database; imported once, then renamed
/// `history.json.imported-<unix seconds>` and never deleted.
pub const HISTORY_FILE_NAME: &str = "history.json";
/// Oldest entries are dropped past this many (the most `HistorySettings.keep` may ask for).
pub const MAX_ENTRIES: usize = 20_000;
/// The fewest entries `HistorySettings.keep` may ask for.
pub const MIN_KEEP: usize = 10;
/// How many of the newest entries `UiState.history_recent` carries: the home page's recent table
/// fills a tall window with them (30 rows fit a maximised 2560 × 1440 window; 20 until 2026-10-01).
pub const RECENT_ENTRIES: usize = 30;
/// Schema version of the legacy `history.json`.
pub const HISTORY_SCHEMA: u16 = 1;

/// How a dictation ended.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
    /// Text delivered.
    Inserted {
        /// Route.
        via: Via,
        /// What the insert check found after the paste (docs/dictation.md §28); absent when none
        /// ran, and in entries written before it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        check: Option<InsertCheck>,
    },
    /// A paste was requested but the text stayed in the clipboard.
    Clipboard {
        /// Why, as the injector said it (shown only under the technical details).
        reason: String,
        /// The kind of reason the interface explains; absent in entries written before
        /// 2026-09-29, which the interface explains in general terms.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<ClipboardCode>,
    },
    /// The text could not be delivered at all.
    Failed {
        /// Why.
        reason: String,
    },
    /// A question's answer, shown and not written anywhere (docs/dictation.md §39.3).
    Answered,
}

impl Outcome {
    /// The clipboard fallback `note` describes.
    pub fn clipboard(note: InjectNote) -> Self {
        Self::Clipboard { reason: note.detail, code: Some(note.code) }
    }
}

/// What a voice edit worked on (docs/dictation.md §19). The result is the entry's `text`, the
/// instruction as recognised its `raw_text`.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct EditRecord {
    /// The instruction as sent to the LLM (after the dictionary corrections).
    pub instruction: String,
    /// The original selection. Empty in a backup or phone mirror when the original exceeded
    /// [`MAX_EDIT_SELECTION_CHARS`]. A voice edit cannot start from an empty selection.
    pub selection: String,
}

/// One finished dictation.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// Stable id for delete / star.
    pub id: Uuid,
    /// Unix time in milliseconds.
    pub at_ms: u64,
    /// Transcript as ASR returned it.
    pub raw_text: String,
    /// Text delivered (refined when refinement ran).
    pub text: String,
    /// The refiner's output was used.
    pub refined: bool,
    /// ASR model.
    pub asr_model: String,
    /// How the on-device recogniser got the text when it was not the usual way (docs/dictation.md
    /// §29: the GPU failed and the CPU did it); shown with the technical details.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr_note: Option<crate::dictation::AsrNote>,
    /// Whose model recognised it (docs/dictation.md §3.14): with `asr_model`, the service that did,
    /// a fallback model's too. Absent in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr_provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model recognised it instead of the selected one (§3.14); absent when the
    /// selected model did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr_fallback: Option<crate::dictation::SwitchReason>,
    /// Refine model when refinement ran.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_model: Option<String>,
    /// Whose model cleaned it up, when refinement ran (§3.14); absent in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_provider: Option<crate::providers::ProviderId>,
    /// Why a fallback model cleaned it up instead of the selected one; absent when the selected
    /// model did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_fallback: Option<crate::dictation::SwitchReason>,
    /// Recording length.
    pub duration_ms: u64,
    /// ASR round trip.
    pub asr_ms: u64,
    /// Refine round trip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_ms: Option<u64>,
    /// Why a requested clean-up's text was not used, by kind (docs/dictation.md §3.6); absent when
    /// it was, when none was asked for, and in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_failure: Option<crate::dictation::RefineFailure>,
    /// The service's explanation when the clean-up's request failed (`refine_failure` is
    /// `rate_limited`, `quota` or `failed`), as the client reported it: the history detail's
    /// technical details (docs/dictation.md §3.6). Absent otherwise and in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine_error: Option<String>,
    /// How it ended.
    pub outcome: Outcome,
    /// User flag.
    #[serde(default)]
    pub starred: bool,
    /// Where the text came from (docs/dictation.md §12); entries written before it read as
    /// `whole_take`.
    #[serde(default)]
    pub mode: OutputMode,
    /// The streaming recogniser's sentences when the text came from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segments: Option<Vec<Segment>>,
    /// Why the streaming path was abandoned or cut short, when a streaming mode was asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_error: Option<String>,
    /// Which dictionary entries and replacement rules fired (docs/dictation.md §16.3); absent when
    /// none did, and in entries written before the vocabulary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vocabulary: Option<VocabularyHits>,
    /// The profile used for this recording. No name or inactive terms are saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dictionary_id: Option<Uuid>,
    /// Dictation or voice edit (docs/dictation.md §19); always written, entries from before read as
    /// `dictation`.
    #[serde(default)]
    pub kind: TakeKind,
    /// The voice edit's instruction and selection; `None` for dictation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit: Option<EditRecord>,
    /// The application in front when the take started (docs/dictation.md §18.6); absent when the
    /// shell has no probe or it did not answer, and in entries written before scenes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<AppRef>,
    /// The scene the take ran with, by id and its name at the time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene: Option<SceneRef>,
    /// The preset the clean-up ran with (docs/dictation.md §21), by id and its name at the time;
    /// absent when the text was not cleaned up, and in entries written before presets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<PresetRef>,
    /// The language the clean-up was asked to write the text in (输出语言, docs/dictation.md §21.7);
    /// absent when it kept the speaker's language, when the text was not cleaned up, and in entries
    /// written before it. Such a text is a translation: its differences from `raw_text` teach the
    /// dictionary nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_language: Option<String>,
    /// A phone's take or text rather than this device's own (docs/dictation.md §20.6); absent for
    /// the device's own takes and in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<EntryOrigin>,
    /// What 用 AI 预设处理 made of the text (docs/dictation.md §22); the text itself stays as it
    /// was. Absent until it ran. Boxed: most entries have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processed: Option<Box<ProcessedText>>,
    /// What the user corrected the inserted text to in the application it went to, as 从选中文字学习
    /// read it (docs/dictation.md §35): the whole take with the user's wording where they changed
    /// it. The learning suggestions learn from it; `text` stays what was inserted. Absent until the
    /// user taught it, and in entries written before it. Boxed: most entries have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected: Option<Box<CorrectedText>>,
    /// The audio or video file the entry was transcribed from (docs/dictation.md §31); absent for
    /// takes and in entries written before it. Such an entry is no dictation of the user's: it
    /// counts toward no statistics and teaches the dictionary nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<ImportedFile>,
    /// When each step of the take happened (docs/dictation.md §30.1); absent for entries that are
    /// no take of this computer's (a phone's text, an imported file) and in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timing: Option<crate::dictation::TakeTiming>,
    /// Whether the recognition that wrote `raw_text` was sent the glossary (docs/dictation.md
    /// §16.3, §30.5): `true` when the service took the dictionary's terms as a prompt or hot words,
    /// `false` when it did not or there were none. Absent when no recognition of this computer's
    /// wrote the text, and in entries written before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glossary_sent: Option<bool>,
}

impl HistoryEntry {
    /// On the outgoing copy only: keep the instruction and result, but leave large selections
    /// on this computer. An empty string also works for readers that require the field (§19.5).
    pub(crate) fn omit_long_edit_selection(&mut self) {
        if let Some(edit) = &mut self.edit
            && edit.selection.chars().nth(MAX_EDIT_SELECTION_CHARS).is_some()
        {
            edit.selection = String::new();
        }
    }
}

/// The file an imported entry came from (docs/dictation.md §31): its name, never where it is.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct ImportedFile {
    /// The file's name.
    pub name: String,
    /// The length of its sound.
    pub duration_ms: u64,
}

/// 用 AI 预设处理's result (docs/dictation.md §22): the text, the preset it ran with, and when.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct ProcessedText {
    /// The processed text.
    pub text: String,
    /// The preset, by its name then.
    pub preset: PresetRef,
    /// Unix time in milliseconds.
    pub at_ms: u64,
}

/// The user's correction of a take (docs/dictation.md §35): the take's whole text as they left it,
/// when it was read, and how.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CorrectedText {
    /// The take's text with the user's wording.
    pub text: String,
    /// Unix time in milliseconds.
    pub at_ms: u64,
    /// How Voltip read it.
    pub via: CorrectionVia,
}

/// How a correction was read (docs/dictation.md §35).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CorrectionVia {
    /// The user selected the corrected text and asked Voltip to learn from it (从选中文字学习).
    Selection,
    /// Read from the text field the take went to after the paste, by 自动跟踪输入框里的修改
    /// (docs/dictation.md §35.10, experimental).
    Follow,
}

/// The other device of an entry: on a computer the phone it came from (`take`, `typed`,
/// `clipboard`, `standalone`), on a phone the computer it went to (`sent`).
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct EntryOrigin {
    /// That device's name at the time.
    pub device: String,
    /// What came or went.
    pub kind: OriginKind,
}

/// What a phone sent (docs/dictation.md §20), or, on the phone, that it went to a computer.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OriginKind {
    /// Its audio, recognised here (the phone as microphone, §20.1).
    Take,
    /// Text typed into the phone (§20.6).
    Typed,
    /// The phone's clipboard (§20.6).
    Clipboard,
    /// The phone recognised it on its own and uploaded a copy (§20.8).
    Standalone,
    /// On the phone: its audio went to this computer, which recognised and delivered it; the
    /// phone keeps what the computer reported (§20.7, user decision 2026-10-03). Never uploaded.
    Sent,
}

#[cfg(test)]
mod tests;

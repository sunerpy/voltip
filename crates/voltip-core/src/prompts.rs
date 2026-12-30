//! The prompts the app shows by itself (docs/dictation.md §40): the new features of a version the
//! user has not seen yet, the invitation to star the project on GitHub, and the card of the WeChat
//! official account FirLab. What this device knows of them is `prompts.json` under the data
//! directory: the version last introduced, whether this install began as a new one, the successful
//! takes and the days they were on, the day an automatic prompt last took, and what was asked and
//! answered. Nothing of it leaves the device, nothing is asked of GitHub or WeChat, and it is no
//! setting: no backup carries it and no phone receives it.
//!
//! The rules are pure functions over [`PromptRecord`], each tested on its own with the time they
//! are given; [`PromptStore`] only reads, changes and writes. A write that fails is logged and the
//! change kept in memory: the worst a lost write costs is one prompt shown again.
//!
//! Days are the calendar days of this device's time zone ([`local_day`]): the clock and the offset
//! come from [`PromptClock`], which the tests set apart from the built-in clean-up's clock.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

/// The file under the data directory.
pub const PROMPTS_FILE_NAME: &str = "prompts.json";

/// The last version without introductions: an install upgraded from it, or from an earlier one, has
/// no record yet, and is introduced to every version after it.
pub const WHATS_NEW_BASELINE: &str = "0.4.0";

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// Star invitations in one version, whichever moments come first; an upgrade starts the count again.
pub const STAR_PROMPTS_PER_VERSION: usize = 2;
/// The least time between two Star invitations, across versions too. One that would come sooner
/// waits and is not used up.
pub const STAR_GAP_MS: u64 = 14 * DAY_MS;
/// The least time between two cards of the official account.
pub const WECHAT_GAP_MS: u64 = 14 * DAY_MS;
/// The least time between a Star invitation and the account's card, whichever came first.
pub const ASK_GAP_MS: u64 = 3 * DAY_MS;
/// 首次成功: the successful take of a new install that makes it due.
pub const FIRST_SUCCESS_TAKES: u64 = 3;
/// How long 首次成功 stays due: one that did not show by then is gone, for good. Three days: a new
/// install's first day usually goes to the setup guide, and the main window may stay in the tray
/// for a day or two after it.
pub const FIRST_SUCCESS_FOR_MS: u64 = 3 * DAY_MS;
/// 用了一段时间: days with a successful take, and successful takes.
pub const LONG_USE_DAYS: u32 = 7;
/// See [`LONG_USE_DAYS`].
pub const LONG_USE_TAKES: u64 = 30;
/// 节省时间满 1 小时: the time saved ([`saved_ms`]) that makes it due.
pub const SAVED_HOUR_MS: u64 = 60 * 60 * 1000;
/// The account's card comes once there were successful takes on this many days.
pub const WECHAT_DAYS: u32 = 3;
/// Star invitations kept, the newest: two versions' worth, enough for this version's count and
/// moments and for every gap.
const STAR_ASKS_KEPT: usize = 4;
/// Cards of the account kept, the newest.
const WECHAT_ASKS_KEPT: usize = 2;

/// The time, in milliseconds since the epoch.
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// This device's offset from UTC at an instant (milliseconds since the epoch), in seconds east.
pub type LocalOffset = Arc<dyn Fn(u64) -> i32 + Send + Sync>;

/// The time the prompts go by, and the time zone their days are counted in.
#[derive(Clone)]
pub struct PromptClock {
    now: Clock,
    offset: LocalOffset,
}

impl std::fmt::Debug for PromptClock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PromptClock").finish_non_exhaustive()
    }
}

impl PromptClock {
    /// The computer's clock and time zone, each replaced where `now` or `offset` is given.
    pub fn new(now: Option<Clock>, offset: Option<LocalOffset>) -> Self {
        Self { now: now.unwrap_or_else(|| Arc::new(crate::now_ms)), offset: offset.unwrap_or_else(|| Arc::new(system_offset)) }
    }

    /// The time now, and the local day it falls on.
    pub fn now(&self) -> (u64, String) {
        let now = (self.now)();
        (now, local_day(now, (self.offset)(now)))
    }
}

/// The system time zone's offset at `at_ms`, in seconds east of UTC; 0 when the system says none.
pub fn system_offset(at_ms: u64) -> i32 {
    use chrono::{Offset as _, TimeZone as _};
    i64::try_from(at_ms).ok().and_then(|ms| chrono::Local.timestamp_millis_opt(ms).single()).map_or(0, |t| t.offset().fix().local_minus_utc())
}

/// The calendar day `now_ms` falls on `offset_secs` east of UTC, `YYYY-MM-DD`.
pub fn local_day(now_ms: u64, offset_secs: i32) -> String {
    use chrono::Datelike as _;
    let shifted = i64::try_from(now_ms).unwrap_or(i64::MAX).saturating_add(i64::from(offset_secs) * 1000);
    let date = chrono::DateTime::from_timestamp_millis(shifted).map(|t| t.date_naive()).unwrap_or_default();
    format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day())
}

/// Time saved by speaking for `spoken_ms` instead of typing: × 1.9, rounded, as the home page has it
/// (docs/dictation.md §4.5).
pub fn saved_ms(spoken_ms: u64) -> u64 {
    spoken_ms.saturating_mul(19).saturating_add(5) / 10
}

/// `0.4.1` as numbers; a leading `v` and anything after `-` or `+` are ignored, so a test build is
/// the version it builds. `None` for anything else.
pub fn parse_version(version: &str) -> Option<(u64, u64, u64)> {
    let version = version.trim();
    let version = version.strip_prefix('v').unwrap_or(version);
    let core = version.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let mut next = || parts.next()?.parse::<u64>().ok();
    let parsed = (next()?, next()?, next()?);
    parts.next().is_none().then_some(parsed)
}

/// `a` is a later version than `than`; `false` when either does not parse.
pub fn newer(a: &str, than: &str) -> bool {
    matches!((parse_version(a), parse_version(than)), (Some(a), Some(than)) if a > than)
}

/// Two versions are one for the once-a-version caps: by their numbers, by their text where either
/// does not parse.
pub fn same_version(a: &str, b: &str) -> bool {
    a == b || matches!((parse_version(a), parse_version(b)), (Some(a), Some(b)) if a == b)
}

/// How this install's record began.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Install {
    /// Nothing had run here: no settings, no history and no usage record.
    Fresh,
    /// An earlier version without this record had.
    #[default]
    Upgrade,
}

/// When the app invites the user to star the project.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StarMoment {
    /// A new install's [`FIRST_SUCCESS_TAKES`]th successful take: a toast.
    FirstSuccess,
    /// [`LONG_USE_DAYS`] and [`LONG_USE_TAKES`]: a small dialog with the figures.
    LongUse,
    /// [`SAVED_HOUR_MS`] saved: a toast.
    SavedHour,
}

impl StarMoment {
    /// In the order one is offered when several are due.
    pub const ALL: [Self; 3] = [Self::FirstSuccess, Self::LongUse, Self::SavedHour];
}

/// One Star invitation shown: which, when, and in which version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StarAsk {
    /// Its moment.
    pub moment: StarMoment,
    /// Milliseconds since the epoch.
    pub at_ms: u64,
    /// The version that showed it.
    pub version: String,
}

/// The Star invitations.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct StarRecord {
    /// The newest shown, the oldest first, [`STAR_ASKS_KEPT`] at most. There is no 不再提示: the caps
    /// end the asking.
    pub asked: Vec<StarAsk>,
    /// The browser opened the project's page for a Star, from an invitation or from 关于与更新: no
    /// invitation ever again. Whether a Star followed is not known, and not looked for.
    pub opened: bool,
    /// When a new install's [`FIRST_SUCCESS_TAKES`]th take made 首次成功 due.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_success_due_at: Option<u64>,
}

/// One card of the official account shown: in which version, and when.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WechatAsk {
    /// The version that showed it.
    pub version: String,
    /// Milliseconds since the epoch.
    pub at_ms: u64,
}

/// The official account's card. Following is never a condition of anything and nothing is offered
/// for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct WechatRecord {
    /// The newest shown, the oldest first, [`WECHAT_ASKS_KEPT`] at most.
    pub asked: Vec<WechatAsk>,
    /// 已关注, as the user said it: never asked again.
    pub followed: bool,
}

/// `prompts.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PromptRecord {
    /// How the record began.
    pub install: Install,
    /// The newest version introduced, or passed over for having nothing to introduce here. `None`
    /// on an upgrade from a version without this record: [`WHATS_NEW_BASELINE`] stands for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_version: Option<String>,
    /// Successful takes since the record began ([`counts_as_success`]): unlike the home page's
    /// figures, clearing or switching off the history does not change them.
    pub takes: u64,
    /// Their recording time.
    pub spoken_ms: u64,
    /// The local days they were on.
    pub days: u32,
    /// The last of those days, `YYYY-MM-DD`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_day: Option<String>,
    /// The local day an automatic prompt last took: one a day.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub day_slot: Option<String>,
    /// The Star invitations.
    pub star: StarRecord,
    /// The official account's card.
    pub wechat: WechatRecord,
}

/// What a history entry says about its take for the counts: a dictation or translation of this
/// device's, or one a phone streamed here (the home page's [`crate::history::counts_for_stats`]),
/// whose text went in or, where it could not, onto the clipboard.
pub fn counts_as_success(entry: &crate::history::HistoryEntry) -> bool {
    use crate::history::Outcome;
    crate::history::counts_for_stats(entry) && matches!(entry.outcome, Outcome::Inserted { .. } | Outcome::Clipboard { .. })
}

/// The new features of the versions after `since` up to `running` are due to be introduced. Which
/// of them have anything for this platform is the interface's to say: it marks a version without
/// any as seen without showing it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WhatsNewDue {
    /// The version seen last, or [`WHATS_NEW_BASELINE`].
    pub since: String,
    /// The version running.
    pub running: String,
}

/// The figures the Star dialog shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptStats {
    /// Local days with a successful take.
    pub days: u32,
    /// Successful takes.
    pub takes: u64,
    /// Time saved ([`saved_ms`]).
    pub saved_ms: u64,
}

/// `UiState.prompts`: which automatic prompt is due now, and what the 关于与更新 rows say. The
/// interface adds whether this moment suits one (no take under way, no dialog open, the language
/// for the account's card) and shows the first that is due of what's new, Star, account.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptsView {
    /// What's new is due.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whats_new: Option<WhatsNewDue>,
    /// A Star invitation is due, at this moment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub star: Option<StarMoment>,
    /// The account's card is due.
    #[serde(default)]
    pub wechat: bool,
    /// The figures of the Star dialog.
    #[serde(default)]
    pub stats: PromptStats,
    /// The project's page for a Star was opened.
    #[serde(default)]
    pub star_opened: bool,
    /// The user said they follow the account.
    #[serde(default)]
    pub wechat_followed: bool,
}

/// Why a Star invitation may not show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StarBlock {
    /// The project's page was opened.
    Opened,
    /// [`STAR_PROMPTS_PER_VERSION`] shown already in this version.
    Full,
    /// This moment had its invitation in this version (首次成功: ever).
    Asked,
    /// Within [`STAR_GAP_MS`] of the last invitation, or [`ASK_GAP_MS`] of the account's card: it waits
    /// and is not used up.
    TooSoon,
    /// 首次成功 did not show within [`FIRST_SUCCESS_FOR_MS`].
    Expired,
    /// The moment's own condition is not met.
    NotYet,
}

/// Why the account's card may not show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WechatBlock {
    /// 已关注.
    Followed,
    /// This version showed it.
    Shown,
    /// Within [`WECHAT_GAP_MS`] of the last card, or [`ASK_GAP_MS`] of a Star invitation: it waits and
    /// is not used up.
    TooSoon,
    /// Fewer than [`WECHAT_DAYS`] days with a successful take.
    NotYet,
}

/// The distance counts both ways: a time from a clock that was wrong holds nothing off for longer.
fn within(now_ms: u64, at_ms: u64, gap_ms: u64) -> bool {
    now_ms.abs_diff(at_ms) < gap_ms
}

/// Whether a Star invitation for `moment` may show at `now_ms` in version `running`.
pub fn star_check(record: &PromptRecord, moment: StarMoment, now_ms: u64, running: &str) -> Result<(), StarBlock> {
    let star = &record.star;
    if star.opened {
        return Err(StarBlock::Opened);
    }
    if moment == StarMoment::FirstSuccess && star.asked.iter().any(|ask| ask.moment == moment) {
        return Err(StarBlock::Asked);
    }
    let this_version = || star.asked.iter().filter(|ask| same_version(&ask.version, running));
    if this_version().count() >= STAR_PROMPTS_PER_VERSION {
        return Err(StarBlock::Full);
    }
    if this_version().any(|ask| ask.moment == moment) {
        return Err(StarBlock::Asked);
    }
    if star.asked.iter().any(|ask| within(now_ms, ask.at_ms, STAR_GAP_MS)) || record.wechat.asked.iter().any(|ask| within(now_ms, ask.at_ms, ASK_GAP_MS)) {
        return Err(StarBlock::TooSoon);
    }
    match moment {
        StarMoment::FirstSuccess => match (record.install, star.first_success_due_at) {
            (Install::Fresh, Some(at)) if within(now_ms, at, FIRST_SUCCESS_FOR_MS) => Ok(()),
            (Install::Fresh, Some(_)) => Err(StarBlock::Expired),
            _ => Err(StarBlock::NotYet),
        },
        StarMoment::LongUse if record.days >= LONG_USE_DAYS && record.takes >= LONG_USE_TAKES => Ok(()),
        StarMoment::SavedHour if saved_ms(record.spoken_ms) >= SAVED_HOUR_MS => Ok(()),
        StarMoment::LongUse | StarMoment::SavedHour => Err(StarBlock::NotYet),
    }
}

/// Whether the account's card may show at `now_ms` in version `running`. The interface's language
/// is the interface's to add: the card comes by itself in Chinese only.
pub fn wechat_check(record: &PromptRecord, now_ms: u64, running: &str) -> Result<(), WechatBlock> {
    let wechat = &record.wechat;
    if wechat.followed {
        return Err(WechatBlock::Followed);
    }
    if wechat.asked.iter().any(|ask| same_version(&ask.version, running)) {
        return Err(WechatBlock::Shown);
    }
    if wechat.asked.iter().any(|ask| within(now_ms, ask.at_ms, WECHAT_GAP_MS)) || record.star.asked.iter().any(|ask| within(now_ms, ask.at_ms, ASK_GAP_MS)) {
        return Err(WechatBlock::TooSoon);
    }
    if record.days < WECHAT_DAYS {
        return Err(WechatBlock::NotYet);
    }
    Ok(())
}

/// The version the record has seen last: [`WHATS_NEW_BASELINE`] where it has none, or one that does
/// not read as a version.
fn seen(record: &PromptRecord) -> &str {
    record.last_seen_version.as_deref().filter(|v| parse_version(v).is_some()).unwrap_or(WHATS_NEW_BASELINE)
}

/// What's new is due when `running` is later than the version seen last. A downgrade is not.
pub fn whats_new_due(record: &PromptRecord, running: &str) -> Option<WhatsNewDue> {
    let since = seen(record);
    newer(running, since).then(|| WhatsNewDue { since: since.to_owned(), running: running.to_owned() })
}

/// No automatic prompt took `today` yet.
pub fn slot_free(record: &PromptRecord, today: &str) -> bool {
    record.day_slot.as_deref() != Some(today)
}

/// What is due at `now_ms` on `today` in version `running`. Once a prompt took the day, nothing is.
pub fn view(record: &PromptRecord, now_ms: u64, today: &str, running: &str) -> PromptsView {
    let free = slot_free(record, today);
    PromptsView {
        whats_new: whats_new_due(record, running).filter(|_| free),
        star: StarMoment::ALL.into_iter().find(|moment| star_check(record, *moment, now_ms, running).is_ok()).filter(|_| free),
        wechat: free && wechat_check(record, now_ms, running).is_ok(),
        stats: PromptStats { days: record.days, takes: record.takes, saved_ms: saved_ms(record.spoken_ms) },
        star_opened: record.star.opened,
        wechat_followed: record.wechat.followed,
    }
}

/// An automatic prompt the interface showed: it counts once it was closed, or was on screen for
/// three seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromptShown {
    /// What's new: the running version is seen. `silent`: it had nothing for this platform and
    /// was not shown, so the day stays free.
    WhatsNew {
        /// Not shown.
        silent: bool,
    },
    /// A Star invitation at this moment.
    Star(StarMoment),
    /// The official account's card.
    Wechat,
}

/// The automatic prompts, as the interface names them (`prompt_shown`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptKind {
    /// What's new.
    WhatsNew,
    /// A Star invitation.
    Star,
    /// The official account's card.
    Wechat,
}

impl PromptShown {
    /// `prompt_shown { kind, moment, silent }`: a moment goes with `star` and nothing else, and
    /// `silent` with `whats_new` alone.
    pub fn from_parts(kind: PromptKind, moment: Option<StarMoment>, silent: bool) -> Result<Self, String> {
        match (kind, moment, silent) {
            (PromptKind::WhatsNew, None, silent) => Ok(Self::WhatsNew { silent }),
            (PromptKind::Star, Some(moment), false) => Ok(Self::Star(moment)),
            (PromptKind::Wechat, None, false) => Ok(Self::Wechat),
            (PromptKind::Star, None, _) => Err("prompt_shown: star needs its moment".into()),
            (PromptKind::WhatsNew | PromptKind::Wechat, Some(_), _) => Err("prompt_shown: only star has a moment".into()),
            (PromptKind::Star | PromptKind::Wechat, _, true) => Err("prompt_shown: only whats_new is silent".into()),
        }
    }
}

/// `prompts.json` and the record it holds.
#[derive(Debug)]
pub struct PromptStore {
    /// `None`: the file is there but could not be read, and is left as it is.
    path: Option<PathBuf>,
    record: PromptRecord,
}

impl PromptStore {
    /// The record under `dir`. Missing, it begins now, as a new install's where `fresh` (with the
    /// `running` version seen: a new install is introduced to nothing) and as an upgrade's
    /// otherwise, and is written at once. A file that does not parse is set aside as
    /// `prompts.json.invalid` and the record begins as an upgrade's. One that cannot be read is
    /// left alone, and this run's record stays in memory, with the `running` version seen: what
    /// the file says is not known, and every start would otherwise introduce the same versions.
    pub fn open(dir: &Path, fresh: bool, running: &str) -> Self {
        let path = dir.join(PROMPTS_FILE_NAME);
        match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(record) => Self { path: Some(path), record },
                Err(e) => {
                    let aside = path.with_extension("json.invalid");
                    tracing::warn!(error = %e, "the prompts record could not be read; it is set aside and begins again");
                    if let Err(e) = std::fs::rename(&path, &aside) {
                        tracing::warn!(error = %e, "the prompts record could not be set aside");
                    }
                    Self::begin(path, PromptRecord::default())
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let record = if fresh {
                    PromptRecord { install: Install::Fresh, last_seen_version: Some(running.to_owned()), ..PromptRecord::default() }
                } else {
                    PromptRecord::default()
                };
                Self::begin(path, record)
            }
            Err(e) => {
                tracing::warn!(error = %e, "the prompts record could not be read; this run keeps it in memory");
                Self { path: None, record: PromptRecord { last_seen_version: Some(running.to_owned()), ..PromptRecord::default() } }
            }
        }
    }

    fn begin(path: PathBuf, record: PromptRecord) -> Self {
        let store = Self { path: Some(path), record };
        store.write();
        store
    }

    /// The record.
    pub fn record(&self) -> &PromptRecord {
        &self.record
    }

    fn write(&self) {
        let Some(path) = &self.path else { return };
        let write = || -> std::io::Result<()> {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(&self.record).map_err(std::io::Error::other)?)?;
            std::fs::rename(&tmp, path)
        };
        if let Err(e) = write() {
            tracing::warn!(error = %e, "the prompts record could not be saved; this run keeps the change");
        }
    }

    /// Apply `change`; written when it says that something changed.
    fn change(&mut self, change: impl FnOnce(&mut PromptRecord) -> bool) -> bool {
        let changed = change(&mut self.record);
        if changed {
            self.write();
        }
        changed
    }

    /// A successful take of `spoken_ms` ended at `now_ms` on `today`. A new install's
    /// [`FIRST_SUCCESS_TAKES`]th makes 首次成功 due.
    pub fn count_take(&mut self, spoken_ms: u64, now_ms: u64, today: &str) {
        self.change(|record| {
            record.takes = record.takes.saturating_add(1);
            record.spoken_ms = record.spoken_ms.saturating_add(spoken_ms);
            if record.last_day.as_deref() != Some(today) {
                record.last_day = Some(today.to_owned());
                record.days = record.days.saturating_add(1);
            }
            if record.install == Install::Fresh && record.takes >= FIRST_SUCCESS_TAKES && record.star.first_success_due_at.is_none() {
                record.star.first_success_due_at = Some(now_ms);
            }
            true
        });
    }

    /// The interface showed `shown` at `now_ms` on `today` in version `running`; whether it was due
    /// and is counted. One that was not due (a view that changed meanwhile) changes nothing.
    pub fn shown(&mut self, shown: PromptShown, now_ms: u64, today: &str, running: &str) -> bool {
        let record = &mut self.record;
        let takes_day = match shown {
            PromptShown::WhatsNew { silent } => {
                if whats_new_due(record, running).is_none() {
                    return false;
                }
                record.last_seen_version = Some(running.to_owned());
                !silent
            }
            PromptShown::Star(moment) => {
                if star_check(record, moment, now_ms, running).is_err() || !slot_free(record, today) {
                    return false;
                }
                keep_newest(&mut record.star.asked, StarAsk { moment, at_ms: now_ms, version: running.to_owned() }, STAR_ASKS_KEPT);
                true
            }
            PromptShown::Wechat => {
                if wechat_check(record, now_ms, running).is_err() || !slot_free(record, today) {
                    return false;
                }
                keep_newest(&mut record.wechat.asked, WechatAsk { version: running.to_owned(), at_ms: now_ms }, WECHAT_ASKS_KEPT);
                true
            }
        };
        if takes_day {
            record.day_slot = Some(today.to_owned());
        }
        self.write();
        true
    }

    /// Something else the app opens by itself took `today`: the setup guide, the dialog of the
    /// built-in clean-up's closing.
    pub fn take_day(&mut self, today: &str) {
        self.change(|record| {
            let free = slot_free(record, today);
            record.day_slot = Some(today.to_owned());
            free
        });
    }

    /// The browser opened the project's page for a Star.
    pub fn star_opened(&mut self) {
        self.change(|record| !std::mem::replace(&mut record.star.opened, true));
    }

    /// The user says they follow the account.
    pub fn wechat_followed(&mut self) {
        self.change(|record| !std::mem::replace(&mut record.wechat.followed, true));
    }
}

/// Add `item` to `list`, keeping the newest `kept`.
fn keep_newest<T>(list: &mut Vec<T>, item: T, kept: usize) {
    list.push(item);
    let excess = list.len().saturating_sub(kept);
    list.drain(..excess);
}

#[cfg(test)]
mod tests;

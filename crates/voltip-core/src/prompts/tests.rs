//! The rules of docs/dictation.md §40, each with the time it is given: the local days, the versions,
//! the caps and gaps of the invitations, and what the file holds.

use super::*;
use crate::dictation::{OutputMode, TakeKind, Via};
use crate::history::{EntryOrigin, HistoryEntry, ImportedFile, OriginKind, Outcome};

const HOUR: u64 = 60 * 60 * 1000;
const DAY: u64 = 24 * HOUR;
/// Beijing, Tokyo's neighbour; New York in winter; the date line's far side.
const UTC8: i32 = 8 * 3600;
const NEW_YORK: i32 = -5 * 3600;
const KIRITIMATI: i32 = 14 * 3600;

/// `y-m-d h:mi` in UTC, as milliseconds since the epoch.
fn utc(y: i32, m: u32, d: u32, h: u32, mi: u32) -> u64 {
    let t = chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, mi, 0).unwrap().and_utc();
    u64::try_from(t.timestamp_millis()).unwrap()
}

/// 2027-01-04 09:00 in Beijing.
fn monday() -> u64 {
    utc(2027, 1, 4, 1, 0)
}

fn day_at(now: u64) -> String {
    local_day(now, UTC8)
}

/// A record that used the app: an upgrade with `days` and `takes`, `spoken_ms` recorded.
fn used(days: u32, takes: u64, spoken_ms: u64) -> PromptRecord {
    PromptRecord { days, takes, spoken_ms, ..PromptRecord::default() }
}

fn entry(kind: TakeKind, outcome: Outcome) -> HistoryEntry {
    HistoryEntry {
        id: uuid::Uuid::new_v4(),
        at_ms: monday(),
        raw_text: "明天开会".into(),
        text: "明天开会。".into(),
        refined: true,
        asr_model: "whisper-large-v3".into(),
        asr_note: None,
        asr_provider: None,
        asr_fallback: None,
        refine_model: None,
        refine_provider: None,
        refine_fallback: None,
        duration_ms: 1500,
        asr_ms: 420,
        refine_ms: None,
        refine_failure: None,
        refine_error: None,
        outcome,
        starred: false,
        mode: OutputMode::WholeTake,
        segments: None,
        live_error: None,
        vocabulary: None,
        kind,
        edit: None,
        app: None,
        scene: None,
        preset: None,
        output_language: None,
        origin: None,
        processed: None,
        corrected: None,
        file: None,
        timing: None,
        dictionary_id: None,
        glossary_sent: None,
    }
}

fn file(dir: &Path) -> PromptRecord {
    serde_json::from_slice(&std::fs::read(dir.join(PROMPTS_FILE_NAME)).unwrap()).unwrap()
}

// ---- versions, days, saved time ----

#[test]
fn versions_compare_by_their_numbers_and_a_test_build_is_its_version() {
    assert_eq!(parse_version("0.4.1"), Some((0, 4, 1)));
    assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
    assert_eq!(parse_version(" 0.4.1-rc.1 "), Some((0, 4, 1)));
    assert_eq!(parse_version("0.4.1+build.7"), Some((0, 4, 1)));
    for bad in ["", "0.4", "0.4.1.2", "next", "0.x.1", "-1.0.0"] {
        assert_eq!(parse_version(bad), None, "{bad}");
    }
    assert!(newer("0.4.10", "0.4.9") && newer("0.5.0", "0.4.99") && newer("1.0.0", "0.99.99"));
    assert!(!newer("0.4.1", "0.4.1-rc.2") && !newer("0.4.0", "0.4.1") && !newer("next", "0.4.0") && !newer("0.4.1", "next"));
    assert!(same_version("0.4.1", "v0.4.1") && same_version("0.4.1-rc.1", "0.4.1") && same_version("next", "next"));
    assert!(!same_version("0.4.1", "0.4.2") && !same_version("next", "0.4.1"));
}

#[test]
fn a_day_begins_at_local_midnight() {
    // 2027-01-03 23:59 and 2027-01-04 00:00 in Beijing.
    let before = utc(2027, 1, 3, 15, 59);
    assert_eq!(local_day(before, UTC8), "2027-01-03");
    assert_eq!(local_day(before + 60_000, UTC8), "2027-01-04");
    // The same instants elsewhere.
    assert_eq!(local_day(before + 60_000, 0), "2027-01-03");
    assert_eq!(local_day(before + 60_000, NEW_YORK), "2027-01-03");
    assert_eq!(local_day(utc(2027, 1, 3, 10, 0), KIRITIMATI), "2027-01-04");
    assert_eq!(local_day(0, 0), "1970-01-01");
    assert_eq!(local_day(0, NEW_YORK), "1969-12-31");
    // A year past the calendar's end reads as a day, not a panic.
    assert_eq!(local_day(u64::MAX, 0).len(), 10);
}

#[test]
fn the_clock_and_the_offset_are_the_ones_given() {
    let clock = PromptClock::new(Some(Arc::new(monday)), Some(Arc::new(|_| NEW_YORK)));
    assert_eq!(clock.now(), (monday(), "2027-01-03".to_owned()), "20:00 on Sunday in New York");
    let (now, today) = PromptClock::new(None, None).now();
    assert!(now > monday() - 400 * DAY && today.len() == 10);
    assert!(system_offset(monday()).abs() <= 14 * 3600);
    assert!(format!("{clock:?}").starts_with("PromptClock"));
}

#[test]
fn time_saved_is_the_time_spoken_times_one_point_nine() {
    assert_eq!(saved_ms(0), 0);
    assert_eq!(saved_ms(1_000), 1_900);
    assert_eq!(saved_ms(5), 10, "rounded");
    assert_eq!(saved_ms(u64::MAX), u64::MAX / 10);
    // An hour saved is a little under 32 minutes spoken.
    assert!(saved_ms(31 * 60 * 1000 + 34_000) < SAVED_HOUR_MS && saved_ms(31 * 60 * 1000 + 35_000) >= SAVED_HOUR_MS);
}

#[test]
fn a_successful_take_is_a_dictation_or_translation_that_went_in_or_onto_the_clipboard() {
    let inserted = Outcome::Inserted { via: Via::Paste, check: None };
    let copied = Outcome::Clipboard { reason: "no window".into(), code: None };
    assert!(counts_as_success(&entry(TakeKind::Dictation, inserted.clone())));
    assert!(counts_as_success(&entry(TakeKind::Dictation, copied.clone())));
    assert!(counts_as_success(&entry(TakeKind::Translate, inserted.clone())));
    assert!(!counts_as_success(&entry(TakeKind::Dictation, Outcome::Failed { reason: "x".into() })));
    for kind in [TakeKind::Edit, TakeKind::Home, TakeKind::Ask, TakeKind::TranslateSelection] {
        assert!(!counts_as_success(&entry(kind, inserted.clone())), "{kind:?}");
    }
    let from_phone = |kind| HistoryEntry { origin: Some(EntryOrigin { device: "Pixel 8".into(), kind }), ..entry(TakeKind::Dictation, inserted.clone()) };
    assert!(counts_as_success(&from_phone(OriginKind::Take)), "the phone as a microphone");
    assert!(!counts_as_success(&from_phone(OriginKind::Typed)));
    assert!(!counts_as_success(&from_phone(OriginKind::Clipboard)));
    let imported = HistoryEntry { file: Some(ImportedFile { name: "会议.mp4".into(), duration_ms: 60_000 }), ..entry(TakeKind::Dictation, inserted) };
    assert!(!counts_as_success(&imported));
}

// ---- what's new ----

#[test]
fn a_new_install_has_seen_its_own_version_and_is_introduced_to_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let store = PromptStore::open(dir.path(), true, "0.4.1");
    assert_eq!((store.record().install, store.record().last_seen_version.as_deref()), (Install::Fresh, Some("0.4.1")));
    assert_eq!(file(dir.path()), *store.record(), "written at once: the next start is no new install's");
    assert_eq!(whats_new_due(store.record(), "0.4.1"), None);
    // Its next upgrade is introduced.
    let next = PromptStore::open(dir.path(), false, "0.4.2");
    assert_eq!(next.record().install, Install::Fresh, "the file says how the record began");
    assert_eq!(whats_new_due(next.record(), "0.4.2"), Some(WhatsNewDue { since: "0.4.1".into(), running: "0.4.2".into() }));
}

#[test]
fn an_upgrade_without_a_record_is_introduced_to_everything_after_the_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.3");
    assert_eq!((store.record().install, store.record().last_seen_version.as_deref()), (Install::Upgrade, None));
    let due = whats_new_due(store.record(), "0.4.3");
    assert_eq!(due, Some(WhatsNewDue { since: WHATS_NEW_BASELINE.into(), running: "0.4.3".into() }));
    let (now, today) = (monday(), day_at(monday()));
    assert!(store.shown(PromptShown::WhatsNew { silent: false }, now, &today, "0.4.3"));
    assert_eq!(store.record().last_seen_version.as_deref(), Some("0.4.3"));
    assert_eq!(store.record().day_slot.as_deref(), Some(today.as_str()), "it took the day");
    assert_eq!(whats_new_due(store.record(), "0.4.3"), None);
    assert_eq!(file(dir.path()), *store.record());
    // Shown again, from a view that had not caught up, it counts nothing.
    assert!(!store.shown(PromptShown::WhatsNew { silent: false }, now, &today, "0.4.3"));
    // The baseline itself and anything before it have nothing to introduce.
    assert_eq!(whats_new_due(&PromptRecord::default(), WHATS_NEW_BASELINE), None);
    assert_eq!(whats_new_due(&PromptRecord::default(), "0.3.3"), None);
    assert_eq!(whats_new_due(&PromptRecord::default(), "next"), None, "a version that does not read as one");
}

#[test]
fn a_version_with_nothing_for_this_platform_is_seen_without_taking_the_day() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.1");
    let (now, today) = (monday(), day_at(monday()));
    assert!(store.shown(PromptShown::WhatsNew { silent: true }, now, &today, "0.4.1"));
    assert_eq!(store.record().last_seen_version.as_deref(), Some("0.4.1"));
    assert_eq!(store.record().day_slot, None);
    let record = PromptRecord { days: 3, ..store.record().clone() };
    assert!(view(&record, now, &today, "0.4.1").wechat, "the day is still free");
}

#[test]
fn a_downgrade_is_introduced_to_nothing_and_never_moves_the_version_seen_back() {
    let dir = tempfile::tempdir().unwrap();
    let (now, today) = (monday(), day_at(monday()));
    let mut newest = PromptStore::open(dir.path(), false, "0.4.3");
    newest.shown(PromptShown::WhatsNew { silent: false }, now, &today, "0.4.3");
    let mut older = PromptStore::open(dir.path(), false, "0.4.1");
    assert_eq!(whats_new_due(older.record(), "0.4.1"), None);
    assert!(!older.shown(PromptShown::WhatsNew { silent: false }, now, &today, "0.4.1"));
    assert!(!older.shown(PromptShown::WhatsNew { silent: true }, now, &today, "0.4.1"));
    assert_eq!(file(dir.path()).last_seen_version.as_deref(), Some("0.4.3"));
    // Back on the newer version: seen already. One after it: introduced since then.
    let again = PromptStore::open(dir.path(), false, "0.4.3");
    assert_eq!(whats_new_due(again.record(), "0.4.3"), None);
    assert_eq!(whats_new_due(again.record(), "0.4.4"), Some(WhatsNewDue { since: "0.4.3".into(), running: "0.4.4".into() }));
    // A test build of a version seen is that version.
    assert_eq!(whats_new_due(again.record(), "0.4.3-rc.2"), None);
}

#[test]
fn a_version_seen_that_does_not_read_as_one_stands_for_the_baseline() {
    let record = PromptRecord { last_seen_version: Some("garbage".into()), ..PromptRecord::default() };
    assert_eq!(whats_new_due(&record, "0.4.2"), Some(WhatsNewDue { since: WHATS_NEW_BASELINE.into(), running: "0.4.2".into() }));
}

// ---- the file ----

#[test]
fn a_record_that_does_not_parse_is_set_aside_and_begins_as_an_upgrade() {
    for broken in ["{ not json", "null", "7", r#"{"takes":"many"}"#, r#"{"star":{"asked":[{"moment":"shared","at_ms":1,"version":"0.5.0"}]}}"#] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(PROMPTS_FILE_NAME), broken).unwrap();
        let store = PromptStore::open(dir.path(), true, "0.4.1");
        assert_eq!(*store.record(), PromptRecord::default(), "{broken}: an upgrade's, whatever `fresh` says");
        assert_eq!(std::fs::read_to_string(dir.path().join("prompts.json.invalid")).unwrap(), broken);
        assert_eq!(file(dir.path()), PromptRecord::default(), "{broken}: written again");
    }
}

#[test]
fn a_record_that_cannot_be_read_is_left_alone_and_this_run_keeps_its_own_in_memory() {
    let dir = tempfile::tempdir().unwrap();
    // A directory where the file should be: reading it fails, and not as "not found".
    std::fs::create_dir(dir.path().join(PROMPTS_FILE_NAME)).unwrap();
    let mut store = PromptStore::open(dir.path(), true, "0.4.1");
    assert_eq!(*store.record(), PromptRecord { last_seen_version: Some("0.4.1".into()), ..PromptRecord::default() });
    let (now, today) = (monday(), day_at(monday()));
    store.count_take(1_000, now, &today);
    store.star_opened();
    assert_eq!((store.record().takes, store.record().star.opened), (1, true));
    assert!(dir.path().join(PROMPTS_FILE_NAME).is_dir(), "nothing was written over it");
    assert!(!dir.path().join("prompts.json.tmp").exists());
}

#[test]
fn regression_a_record_that_cannot_be_read_introduces_nothing_at_each_start() {
    // An upgraded install whose prompts.json is there but cannot be read: begun from the baseline,
    // every start of the same version introduced every version after 0.4.0 again.
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(PROMPTS_FILE_NAME)).unwrap();
    for start in 0..2 {
        let store = PromptStore::open(dir.path(), false, "0.4.2");
        assert_eq!(whats_new_due(store.record(), "0.4.2"), None, "start {start}");
        assert_eq!(view(store.record(), monday(), &day_at(monday()), "0.4.2").whats_new, None, "start {start}");
        assert_eq!(store.record().last_seen_version.as_deref(), Some("0.4.2"));
    }
    assert!(dir.path().join(PROMPTS_FILE_NAME).is_dir(), "nothing was written over it");
}

#[test]
fn a_write_that_fails_keeps_the_change_for_this_run() {
    let dir = tempfile::tempdir().unwrap();
    // A directory in the way of the temporary file fails every write.
    std::fs::create_dir(dir.path().join("prompts.json.tmp")).unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.1");
    assert!(!dir.path().join(PROMPTS_FILE_NAME).exists());
    store.wechat_followed();
    assert!(store.record().wechat.followed);
    assert!(view(store.record(), monday(), &day_at(monday()), "0.4.1").wechat_followed);
}

#[test]
fn the_file_keeps_its_field_names_and_reads_fields_it_does_not_know() {
    let mut record = PromptRecord {
        install: Install::Fresh,
        last_seen_version: Some("0.4.1".into()),
        takes: 3,
        spoken_ms: 4_500,
        days: 1,
        last_day: Some("2027-01-04".into()),
        day_slot: Some("2027-01-04".into()),
        ..PromptRecord::default()
    };
    record.star = StarRecord {
        asked: vec![StarAsk { moment: StarMoment::FirstSuccess, at_ms: 7, version: "0.4.1".into() }],
        opened: false,
        first_success_due_at: Some(5),
    };
    record.wechat.asked.push(WechatAsk { version: "0.4.1".into(), at_ms: 9 });
    let json = serde_json::to_value(&record).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "install": "fresh",
            "last_seen_version": "0.4.1",
            "takes": 3,
            "spoken_ms": 4500,
            "days": 1,
            "last_day": "2027-01-04",
            "day_slot": "2027-01-04",
            "star": { "asked": [{ "moment": "first_success", "at_ms": 7, "version": "0.4.1" }], "opened": false, "first_success_due_at": 5 },
            "wechat": { "asked": [{ "version": "0.4.1", "at_ms": 9 }], "followed": false },
        })
    );
    // What a later version may add is passed over; what is missing reads as nothing yet.
    let later: PromptRecord = serde_json::from_str(r#"{"takes":2,"later_field":true,"star":{"opened":true,"more":1}}"#).unwrap();
    assert_eq!((later.install, later.takes, later.star.opened, later.last_seen_version), (Install::Upgrade, 2, true, None));
    for moment in StarMoment::ALL {
        let name = serde_json::to_string(&moment).unwrap();
        assert_eq!(serde_json::from_str::<StarMoment>(&name).unwrap(), moment);
    }
}

#[test]
fn the_record_the_smokes_write_has_nothing_due_for_the_build() {
    // scripts/lib/smoke-dictation.sh `voltip_smoke_prompts`, and the record the other smokes write
    // beside the settings they write before the first start: no introduction covers their clicks,
    // and the takes they make bring no 首次成功.
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(PROMPTS_FILE_NAME), "{\n  \"install\": \"upgrade\",\n  \"last_seen_version\": \"0.4.1\"\n}\n").unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.1");
    assert_eq!((store.record().install, store.record().last_seen_version.as_deref()), (Install::Upgrade, Some("0.4.1")));
    let (now, today) = (monday(), day_at(monday()));
    for _ in 0..FIRST_SUCCESS_TAKES {
        store.count_take(2_000, now, &today);
    }
    let shown = view(store.record(), now, &today, "0.4.1");
    assert_eq!((shown.whats_new, shown.star, shown.wechat), (None, None, false));
}

// ---- takes and days ----

#[test]
fn takes_count_their_local_days_once_each() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.1");
    let late = utc(2027, 1, 4, 15, 58); // 23:58 in Beijing
    store.count_take(1_000, late, &day_at(late));
    store.count_take(2_000, late + 60_000, &day_at(late + 60_000));
    assert_eq!((store.record().takes, store.record().days, store.record().spoken_ms), (2, 1, 3_000));
    // Past midnight in Beijing: a day more. The same instant in New York is still the day before.
    let after = late + 3 * 60_000;
    store.count_take(500, after, &day_at(after));
    assert_eq!((store.record().days, store.record().last_day.as_deref()), (2, Some("2027-01-05")));
    store.count_take(500, after, &local_day(after, NEW_YORK));
    assert_eq!(store.record().days, 3, "a traveller's day there is a day of its own");
    assert_eq!(file(dir.path()).takes, 4);
    assert_eq!(view(store.record(), after, &day_at(after), "0.4.1").stats, PromptStats { days: 3, takes: 4, saved_ms: 7_600 });
}

// ---- Star ----

/// A store in a directory of its own, which lives as long as the store is used.
fn upgraded(running: &str) -> (tempfile::TempDir, PromptStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = PromptStore::open(dir.path(), false, running);
    (dir, store)
}

/// A new install with `takes` successful takes on one day, the last at `now`.
fn new_install(takes: u64, now: u64) -> (tempfile::TempDir, PromptStore) {
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), true, "0.4.1");
    for _ in 0..takes {
        store.count_take(1_000, now, &day_at(now));
    }
    (dir, store)
}

#[test]
fn the_third_take_of_a_new_install_makes_the_first_success_due_for_three_days() {
    let now = monday();
    let (_two, two) = new_install(2, now);
    assert_eq!(star_check(two.record(), StarMoment::FirstSuccess, now, "0.4.1"), Err(StarBlock::NotYet));
    let (_three, three) = new_install(3, now);
    assert_eq!(three.record().star.first_success_due_at, Some(now));
    assert_eq!(view(three.record(), now, &day_at(now), "0.4.1").star, Some(StarMoment::FirstSuccess));
    assert_eq!(star_check(three.record(), StarMoment::FirstSuccess, now + 3 * DAY - 1, "0.4.1"), Ok(()));
    assert_eq!(star_check(three.record(), StarMoment::FirstSuccess, now + 3 * DAY, "0.4.1"), Err(StarBlock::Expired), "left to 用了一段时间");
    assert_eq!(view(three.record(), now + 3 * DAY, &day_at(now + 3 * DAY), "0.4.1").star, None);
    // The fourth take does not make it due again.
    let (_four, mut four) = new_install(3, now);
    four.count_take(1_000, now + 2 * DAY, &day_at(now + 2 * DAY));
    assert_eq!(four.record().star.first_success_due_at, Some(now));
    // An upgrade's third take is no first success.
    let (_up, mut upgrade) = upgraded("0.4.1");
    for _ in 0..3 {
        upgrade.count_take(1_000, now, &day_at(now));
    }
    assert_eq!(upgrade.record().star.first_success_due_at, None);
    assert_eq!(star_check(upgrade.record(), StarMoment::FirstSuccess, now, "0.4.1"), Err(StarBlock::NotYet));
}

#[test]
fn regression_the_first_success_outlasts_the_day_the_setup_guide_took() {
    // A new install's first day goes to the setup guide, and its third take that evening makes the
    // first success due; the main window is in front again two days later. Gone after 24 h, the
    // first success then never came.
    let evening = utc(2027, 1, 4, 13, 0);
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), true, "0.4.1");
    store.take_day(&day_at(evening));
    for _ in 0..FIRST_SUCCESS_TAKES {
        store.count_take(1_000, evening, &day_at(evening));
    }
    assert_eq!(view(store.record(), evening, &day_at(evening), "0.4.1").star, None, "the guide had the day");
    let later = evening + 2 * DAY;
    assert_eq!(view(store.record(), later, &day_at(later), "0.4.1").star, Some(StarMoment::FirstSuccess));
}

#[test]
fn the_first_success_is_asked_once_ever() {
    let now = monday();
    let (_dir, mut store) = new_install(3, now);
    assert!(store.shown(PromptShown::Star(StarMoment::FirstSuccess), now, &day_at(now), "0.4.1"));
    assert_eq!(star_check(store.record(), StarMoment::FirstSuccess, now + HOUR, "0.4.2"), Err(StarBlock::Asked), "not again in the next version");
    assert_eq!(store.record().day_slot, Some(day_at(now)));
}

#[test]
fn long_use_needs_seven_days_and_thirty_takes_and_an_hour_saved_needs_the_hour() {
    let now = monday();
    let hour_spoken = 31 * 60 * 1000 + 35_000;
    assert_eq!(star_check(&used(6, 30, 0), StarMoment::LongUse, now, "0.4.1"), Err(StarBlock::NotYet));
    assert_eq!(star_check(&used(7, 29, 0), StarMoment::LongUse, now, "0.4.1"), Err(StarBlock::NotYet));
    assert_eq!(star_check(&used(7, 30, 0), StarMoment::LongUse, now, "0.4.1"), Ok(()));
    assert_eq!(star_check(&used(1, 5, hour_spoken - 1_000), StarMoment::SavedHour, now, "0.4.1"), Err(StarBlock::NotYet));
    assert_eq!(star_check(&used(1, 5, hour_spoken), StarMoment::SavedHour, now, "0.4.1"), Ok(()));
    // Both due: the dialog with the figures comes first.
    let both = used(7, 30, hour_spoken);
    assert_eq!(view(&both, now, &day_at(now), "0.4.1").star, Some(StarMoment::LongUse));
}

#[test]
fn two_invitations_a_version_each_moment_once_fourteen_days_apart() {
    let now = monday();
    let (_dir, mut store) = upgraded("0.4.1");
    store.record = used(7, 30, 40 * 60 * 1000);
    assert!(store.shown(PromptShown::Star(StarMoment::LongUse), now, &day_at(now), "0.4.1"));
    assert_eq!(star_check(store.record(), StarMoment::LongUse, now + 30 * DAY, "0.4.1"), Err(StarBlock::Asked));
    // The other moment waits fourteen days, and the wait does not use it up.
    let soon = now + 14 * DAY - 1;
    assert_eq!(star_check(store.record(), StarMoment::SavedHour, soon, "0.4.1"), Err(StarBlock::TooSoon));
    assert!(!store.shown(PromptShown::Star(StarMoment::SavedHour), soon, &day_at(soon), "0.4.1"), "refused, not counted");
    assert_eq!(store.record().star.asked.len(), 1);
    let later = now + 14 * DAY;
    assert_eq!(star_check(store.record(), StarMoment::SavedHour, later, "0.4.1"), Ok(()));
    assert!(store.shown(PromptShown::Star(StarMoment::SavedHour), later, &day_at(later), "0.4.1"));
    // Two in this version: no third, however long it runs.
    assert_eq!(star_check(store.record(), StarMoment::FirstSuccess, now + 100 * DAY, "0.4.1"), Err(StarBlock::Full));
    assert_eq!(star_check(store.record(), StarMoment::LongUse, now + 100 * DAY, "0.4.1-rc.1"), Err(StarBlock::Full), "a test build is the version");
    // An upgrade starts the count again, the gap still counts across versions.
    assert_eq!(star_check(store.record(), StarMoment::LongUse, later + DAY, "0.4.2"), Err(StarBlock::TooSoon));
    assert_eq!(star_check(store.record(), StarMoment::LongUse, later + 14 * DAY, "0.4.2"), Ok(()));
    assert_eq!(view(store.record(), later + 14 * DAY, &day_at(later + 14 * DAY), "0.4.2").star, Some(StarMoment::LongUse));
}

#[test]
fn an_opened_page_ends_the_invitations_for_good() {
    let now = monday();
    let (_dir, mut store) = upgraded("0.4.1");
    store.record = used(7, 30, 0);
    store.star_opened();
    assert!(store.record().star.opened);
    for moment in StarMoment::ALL {
        assert_eq!(star_check(store.record(), moment, now, "0.9.0"), Err(StarBlock::Opened));
    }
    let shown = view(store.record(), now, &day_at(now), "0.4.1");
    assert_eq!((shown.star, shown.star_opened), (None, true));
}

#[test]
fn the_invitations_keep_their_newest_four_and_a_clock_that_was_wrong_holds_nothing_off() {
    let now = monday();
    let mut record = used(7, 30, 0);
    for (i, version) in ["0.4.1", "0.4.2", "0.4.3", "0.4.4", "0.4.5"].into_iter().enumerate() {
        keep_newest(&mut record.star.asked, StarAsk { moment: StarMoment::LongUse, at_ms: i as u64, version: version.into() }, STAR_ASKS_KEPT);
    }
    assert_eq!(record.star.asked.iter().map(|a| a.version.as_str()).collect::<Vec<_>>(), ["0.4.2", "0.4.3", "0.4.4", "0.4.5"]);
    // Shown "a year from now" by a clock that ran ahead: a year is no gap.
    let ahead = PromptRecord {
        star: StarRecord { asked: vec![StarAsk { moment: StarMoment::LongUse, at_ms: now + 365 * DAY, version: "0.4.0".into() }], ..StarRecord::default() },
        ..used(7, 30, 0)
    };
    assert_eq!(star_check(&ahead, StarMoment::LongUse, now, "0.4.1"), Ok(()));
    let just_ahead =
        PromptRecord { star: StarRecord { asked: vec![StarAsk { at_ms: now + DAY, ..ahead.star.asked[0].clone() }], ..StarRecord::default() }, ..ahead };
    assert_eq!(star_check(&just_ahead, StarMoment::LongUse, now, "0.4.1"), Err(StarBlock::TooSoon));
}

// ---- the official account ----

#[test]
fn the_account_comes_on_the_third_day_once_a_version_fourteen_days_apart() {
    let now = monday();
    assert_eq!(wechat_check(&used(2, 50, 0), now, "0.4.1"), Err(WechatBlock::NotYet));
    let (_dir, mut store) = upgraded("0.4.1");
    store.record = used(3, 3, 0);
    assert_eq!(wechat_check(store.record(), now, "0.4.1"), Ok(()));
    assert!(view(store.record(), now, &day_at(now), "0.4.1").wechat);
    assert!(store.shown(PromptShown::Wechat, now, &day_at(now), "0.4.1"));
    assert_eq!(wechat_check(store.record(), now + 30 * DAY, "0.4.1"), Err(WechatBlock::Shown));
    assert_eq!(wechat_check(store.record(), now + 13 * DAY, "0.4.2"), Err(WechatBlock::TooSoon));
    assert_eq!(wechat_check(store.record(), now + 14 * DAY, "0.4.2"), Ok(()));
    let later = now + 14 * DAY;
    assert!(!store.shown(PromptShown::Wechat, later, &day_at(later), "0.4.1"), "this version showed it");
    assert!(store.shown(PromptShown::Wechat, later, &day_at(later), "0.4.2"));
    let third = later + 14 * DAY;
    assert!(store.shown(PromptShown::Wechat, third, &day_at(third), "0.4.3"));
    assert_eq!(store.record().wechat.asked.iter().map(|a| a.version.as_str()).collect::<Vec<_>>(), ["0.4.2", "0.4.3"], "the newest two");
    store.wechat_followed();
    assert_eq!(wechat_check(store.record(), third + 100 * DAY, "0.9.0"), Err(WechatBlock::Followed));
    let shown = view(store.record(), third + 100 * DAY, &day_at(third + 100 * DAY), "0.9.0");
    assert_eq!((shown.wechat, shown.wechat_followed), (false, true));
}

#[test]
fn a_star_invitation_and_the_account_keep_three_days_apart_both_ways() {
    let now = monday();
    let (_dir, mut store) = upgraded("0.4.1");
    store.record = used(7, 30, 0);
    assert!(store.shown(PromptShown::Star(StarMoment::LongUse), now, &day_at(now), "0.4.1"));
    let soon = now + 3 * DAY - 1;
    assert_eq!(wechat_check(store.record(), soon, "0.4.1"), Err(WechatBlock::TooSoon));
    assert!(!store.shown(PromptShown::Wechat, soon, &day_at(soon), "0.4.1"));
    let then = now + 3 * DAY;
    assert!(store.shown(PromptShown::Wechat, then, &day_at(then), "0.4.1"));
    // Fourteen days after the Star but only one after the card: the next Star waits.
    let mut star_record = store.record().clone();
    star_record.wechat.asked = vec![WechatAsk { version: "0.4.1".into(), at_ms: now + 13 * DAY }];
    assert_eq!(star_check(&star_record, StarMoment::LongUse, now + 14 * DAY, "0.4.2"), Err(StarBlock::TooSoon));
    assert_eq!(star_check(&star_record, StarMoment::LongUse, now + 16 * DAY, "0.4.2"), Ok(()));
}

// ---- one a day ----

#[test]
fn one_automatic_prompt_a_local_day() {
    let now = monday();
    let (_dir, mut store) = upgraded("0.4.2");
    store.record = used(7, 30, 40 * 60 * 1000);
    let today = day_at(now);
    let all = view(store.record(), now, &today, "0.4.2");
    assert!(all.whats_new.is_some() && all.star == Some(StarMoment::LongUse) && all.wechat, "{all:?}");
    assert!(store.shown(PromptShown::WhatsNew { silent: false }, now, &today, "0.4.2"));
    let rest = view(store.record(), now, &today, "0.4.2");
    assert_eq!((rest.whats_new.clone(), rest.star, rest.wechat), (None, None, false), "the day is taken");
    assert_eq!(rest.stats.takes, 30, "the figures are there all the same");
    assert!(!store.shown(PromptShown::Star(StarMoment::LongUse), now, &today, "0.4.2"), "a stale view counts nothing");
    // 23:59 the same day, then midnight in Beijing.
    let midnight = utc(2027, 1, 4, 16, 0);
    assert_eq!(view(store.record(), midnight - 60_000, &day_at(midnight - 60_000), "0.4.2").star, None);
    assert_eq!(view(store.record(), midnight, &day_at(midnight), "0.4.2").star, Some(StarMoment::LongUse));
}

#[test]
fn the_setup_guide_and_the_closing_dialog_take_the_day_too() {
    let now = monday();
    let dir = tempfile::tempdir().unwrap();
    let mut store = PromptStore::open(dir.path(), false, "0.4.2");
    store.take_day(&day_at(now));
    assert_eq!(file(dir.path()).day_slot, Some(day_at(now)));
    assert_eq!(view(store.record(), now, &day_at(now), "0.4.2").whats_new, None, "what's new waits for tomorrow");
    store.take_day(&day_at(now));
    let tomorrow = now + DAY;
    assert!(view(store.record(), tomorrow, &day_at(tomorrow), "0.4.2").whats_new.is_some());
    // A day the clock went back to is free again.
    assert!(view(store.record(), now - DAY, &day_at(now - DAY), "0.4.2").whats_new.is_some());
}

#[test]
fn the_interface_names_a_prompt_with_its_moment_or_its_silence() {
    assert_eq!(PromptShown::from_parts(PromptKind::WhatsNew, None, false), Ok(PromptShown::WhatsNew { silent: false }));
    assert_eq!(PromptShown::from_parts(PromptKind::WhatsNew, None, true), Ok(PromptShown::WhatsNew { silent: true }));
    assert_eq!(PromptShown::from_parts(PromptKind::Star, Some(StarMoment::SavedHour), false), Ok(PromptShown::Star(StarMoment::SavedHour)));
    assert_eq!(PromptShown::from_parts(PromptKind::Wechat, None, false), Ok(PromptShown::Wechat));
    for (kind, moment, silent) in [
        (PromptKind::Star, None, false),
        (PromptKind::Star, Some(StarMoment::LongUse), true),
        (PromptKind::WhatsNew, Some(StarMoment::LongUse), false),
        (PromptKind::Wechat, Some(StarMoment::LongUse), false),
        (PromptKind::Wechat, None, true),
    ] {
        assert!(PromptShown::from_parts(kind, moment, silent).is_err(), "{kind:?} {moment:?} {silent}");
    }
    assert_eq!(serde_json::to_string(&PromptKind::WhatsNew).unwrap(), r#""whats_new""#);
}

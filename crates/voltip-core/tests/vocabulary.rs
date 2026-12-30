#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The personal dictionary and the replacement rules (docs/dictation.md §16) through the real core
//! task: commands in, `Dictionary` / `Rules` / `Error` events out, both files on disk, a restart
//! that reads them back, a quarantined file, and one dictation run on the fakes that the vocabulary
//! really changes.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;
use voltip_core::dictation::fakes::{FAKE_TRANSCRIPT, FakeAudio, FakeInjector, FakeTranscriber};
use voltip_core::dictation::{DictationPorts, Transcriber};
use voltip_core::vocabulary::{
    AcceptOutcome, BatchIgnoreOutcome, BatchItem, BatchUndoOutcome, DICTIONARY_FILE_NAME, IGNORED_FILE_NAME, IgnoreStore, IgnoredPair, MAX_IGNORED,
    RULES_FILE_NAME, Refusal, Reply, SuggestionPair, SuggestionPick, UndoOutcome, export_rules_toml, parse_rules_toml,
};
use voltip_core::{
    AppCore, CoreCommand, CoreConfig, CoreEvent, CoreHandle, DictationPhase, DictionaryDraft, DictionaryEntry, EntrySource, GlossaryRoute, ImportMode,
    ReplacementRule, RuleDraft, RuleKind, Settings, SettingsStore, VocabularyHit, VocabularyHits,
};
use voltip_identity::MemorySecretStore;

const STEP: Duration = Duration::from_secs(10);

struct Node {
    handle: CoreHandle,
    events: mpsc::Receiver<CoreEvent>,
}

fn start(dir: &std::path::Path, injector: Arc<FakeInjector>) -> Node {
    start_with_asr(dir, injector, Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT)))
}

fn start_with_asr(dir: &std::path::Path, injector: Arc<FakeInjector>, recogniser: Arc<FakeTranscriber>) -> Node {
    SettingsStore::new(dir).save(&Settings { relay_enabled: false, engines: voltip_core::dictation::fakes::fake_engines(), ..Settings::default() }).unwrap();
    let mut cfg = CoreConfig::new(dir.to_path_buf());
    cfg.default_device_name = "Vocabulary Test".into();
    let ports = DictationPorts {
        audio: Arc::new(FakeAudio::speech()),
        injector,
        // `你好，世界` is what the fake recogniser always says.
        factory: Arc::new(move |_| (recogniser.clone() as Arc<dyn Transcriber>, None)),
        models: None,
        streaming: None,
        probe: None,
        service_probe: None,
        segmenter: None,
    };
    let (handle, events) = AppCore::start_with(cfg, Arc::new(MemorySecretStore::new()), ports).unwrap();
    Node { handle, events }
}

async fn wait<T>(node: &mut Node, mut pick: impl FnMut(&CoreEvent) -> Option<T>) -> T {
    loop {
        let ev = tokio::time::timeout(STEP, node.events.recv()).await.expect("event within 10 s").expect("core alive");
        if let Some(v) = pick(&ev) {
            return v;
        }
    }
}

async fn dictionary(node: &mut Node) -> Vec<DictionaryEntry> {
    wait(node, |e| if let CoreEvent::Dictionary(d) = e { Some(d.clone()) } else { None }).await
}

async fn rules(node: &mut Node) -> Vec<ReplacementRule> {
    wait(node, |e| if let CoreEvent::Rules(r) = e { Some(r.clone()) } else { None }).await
}

async fn ignored(node: &mut Node) -> Vec<IgnoredPair> {
    wait(node, |e| if let CoreEvent::VocabularyIgnored(p) = e { Some(p.clone()) } else { None }).await
}

async fn error(node: &mut Node) -> String {
    wait(node, |e| if let CoreEvent::Error(m) = e { Some(m.clone()) } else { None }).await
}

fn draft(term: &str, heard: &[&str]) -> DictionaryDraft {
    DictionaryDraft { term: term.into(), heard_as: heard.iter().map(|h| (*h).to_owned()).collect(), enabled: true }
}

fn rule(name: &str, kind: RuleKind, pattern: &str, replacement: &str) -> RuleDraft {
    RuleDraft { name: name.into(), kind, pattern: pattern.into(), replacement: replacement.into(), case_sensitive: true, enabled: true }
}

/// The first engines status whose glossary route is `route` (startup and the model listing send
/// more statuses than the dictionary does).
async fn glossary(node: &mut Node, route: GlossaryRoute) {
    wait(node, |e| matches!(e, CoreEvent::Engines(s) if s.glossary == Some(route)).then_some(())).await;
}

/// docs/dictation.md §30.6: the engines' status says when the dictionary has nothing to send to a
/// recognition service that would take it, and follows the first enabled entry and the last one.
#[tokio::test]
async fn the_status_says_when_the_dictionary_has_no_glossary_to_send() {
    let dir = tempfile::tempdir().unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    // An empty dictionary; the custom endpoint would take the glossary as its prompt.
    glossary(&mut node, GlossaryRoute::Empty).await;
    node.handle.send(CoreCommand::DictionaryAdd { draft: draft("Voltip", &[]), source: EntrySource::Manual }).await.unwrap();
    let id = wait(&mut node, |e| match e {
        CoreEvent::Dictionary(d) => d.first().map(|entry| entry.id),
        _ => None,
    })
    .await;
    glossary(&mut node, GlossaryRoute::Prompt).await;
    // A disabled entry is not sent.
    let off = DictionaryDraft { enabled: false, ..draft("Voltip", &[]) };
    node.handle.send(CoreCommand::DictionaryUpdate { id, draft: off }).await.unwrap();
    glossary(&mut node, GlossaryRoute::Empty).await;
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// Every command, the events after each, the refusals (as `error` events, the list unchanged),
/// persistence across a restart, and a real take the vocabulary changes, recorded in the history.
#[tokio::test]
async fn dictionary_and_rules_through_the_core() {
    let dir = tempfile::tempdir().unwrap();
    let injector = Arc::new(FakeInjector::paste());
    let mut node = start(dir.path(), injector.clone());
    // Ready announces both (empty) lists.
    assert!(dictionary(&mut node).await.is_empty());
    assert!(rules(&mut node).await.is_empty());

    // Dictionary: add (manual + from history), update, reorder, remove, refusals.
    node.handle.send(CoreCommand::DictionaryAdd { draft: draft("世界", &["世 界"]), source: EntrySource::Manual }).await.unwrap();
    let list = dictionary(&mut node).await;
    assert_eq!((list.len(), list[0].term.as_str()), (1, "世界"));
    let history_id = uuid::Uuid::new_v4();
    node.handle.send(CoreCommand::DictionaryAdd { draft: draft("World", &["世界"]), source: EntrySource::History { history_id } }).await.unwrap();
    let message = error(&mut node).await;
    assert!(message.starts_with("dictionary: ") && message.contains("是词条「世界」的正确写法"), "{message}");
    node.handle.send(CoreCommand::DictionaryAdd { draft: draft("Planet", &["世界"]), source: EntrySource::History { history_id } }).await.unwrap();
    assert!(error(&mut node).await.contains("正确写法"), "the conflict is refused again");
    node.handle.send(CoreCommand::DictionaryUpdate { id: list[0].id, draft: draft("World", &["世界"]) }).await.unwrap();
    let list = dictionary(&mut node).await;
    assert_eq!((list[0].term.as_str(), list[0].heard_as.clone()), ("World", vec!["世界".to_owned()]));
    node.handle.send(CoreCommand::DictionaryAdd { draft: draft("Voltip", &["沃提普"]), source: EntrySource::History { history_id } }).await.unwrap();
    let list = dictionary(&mut node).await;
    assert_eq!(list[1].source, EntrySource::History { history_id });
    node.handle.send(CoreCommand::DictionaryReorder(vec![list[1].id, list[0].id])).await.unwrap();
    assert_eq!(dictionary(&mut node).await[0].term, "Voltip");
    node.handle.send(CoreCommand::DictionaryReorder(vec![list[1].id])).await.unwrap();
    assert!(error(&mut node).await.contains("全部词条"));
    node.handle.send(CoreCommand::DictionaryRemove(uuid::Uuid::new_v4())).await.unwrap();
    assert!(error(&mut node).await.contains("没有 id"));

    // Rules: add, update, import (merge), reorder, remove, refusals.
    node.handle.send(CoreCommand::RuleAdd(rule("hello", RuleKind::Literal, "你好", "您好"))).await.unwrap();
    let list = rules(&mut node).await;
    assert_eq!(list.len(), 1);
    node.handle.send(CoreCommand::RuleAdd(rule("hello", RuleKind::Literal, "x", "y"))).await.unwrap();
    assert!(error(&mut node).await.contains("已有名为「hello」"));
    node.handle.send(CoreCommand::RuleAdd(rule("bad", RuleKind::Regex, "(", ""))).await.unwrap();
    assert!(error(&mut node).await.contains("正则无法编译"), "the core validates again, whoever sends the command");
    let imported = parse_rules_toml("version = 1\n[[rule]]\nname = \"bang\"\nkind = \"regex\"\npattern = \"World$\"\nreplacement = \"World!\"\n").unwrap();
    node.handle.send(CoreCommand::RulesImport { rules: imported, mode: ImportMode::Merge }).await.unwrap();
    let list = rules(&mut node).await;
    assert_eq!(list.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["hello", "bang"]);
    node.handle.send(CoreCommand::RuleUpdate { id: list[0].id, draft: rule("hello", RuleKind::Literal, "你好", "你好呀") }).await.unwrap();
    assert_eq!(rules(&mut node).await[0].replacement, "你好呀");
    node.handle.send(CoreCommand::RuleReorder(vec![list[1].id, list[0].id])).await.unwrap();
    assert_eq!(rules(&mut node).await[0].name, "bang");
    node.handle.send(CoreCommand::RuleReorder(vec![list[1].id, list[0].id])).await.unwrap();
    let list = rules(&mut node).await;
    node.handle.send(CoreCommand::RuleRemove(uuid::Uuid::new_v4())).await.unwrap();
    assert!(error(&mut node).await.contains("没有 id"));

    // A take: `你好，世界` → dictionary → `你好，World` → rules in order (`bang` then `hello`).
    node.handle.send(CoreCommand::DictationStart).await.unwrap();
    wait(&mut node, |e| matches!(e, CoreEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })).then_some(())).await;
    node.handle.send(CoreCommand::DictationStop).await.unwrap();
    let done = wait(&mut node, |e| match e {
        CoreEvent::Dictation(s) if s.phase.is_terminal() => Some(s.phase.clone()),
        _ => None,
    })
    .await;
    assert!(matches!(&done, DictationPhase::Done { text, raw_text, .. } if text == "你好呀，World!" && raw_text == FAKE_TRANSCRIPT), "{done:?}");
    assert_eq!(injector.injected(), vec!["你好呀，World!".to_owned()]);
    let history = wait(&mut node, |e| if let CoreEvent::History { recent: h, .. } = e { (!h.is_empty()).then(|| h.clone()) } else { None }).await;
    let world = dictionary_file(dir.path()).into_iter().find(|e| e.term == "World").unwrap();
    assert_eq!(
        history[0].vocabulary,
        Some(VocabularyHits {
            corrections: vec![VocabularyHit { id: world.id, count: 1 }],
            rules: vec![VocabularyHit { id: list[0].id, count: 1 }, VocabularyHit { id: list[1].id, count: 1 }],
        })
    );

    // Everything is on disk; a restarted core reads the same lists back (and the export matches).
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
    drop(node);
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    let reloaded = dictionary(&mut node).await;
    assert_eq!(reloaded.iter().map(|e| e.term.as_str()).collect::<Vec<_>>(), ["Voltip", "World"]);
    let reloaded_rules = rules(&mut node).await;
    assert_eq!(reloaded_rules, list);
    assert_eq!(parse_rules_toml(&export_rules_toml(&reloaded_rules).unwrap()).unwrap().len(), 2);
    node.handle.send(CoreCommand::RulesImport { rules: Vec::new(), mode: ImportMode::Replace }).await.unwrap();
    assert!(rules(&mut node).await.is_empty());
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

fn dictionary_file(dir: &std::path::Path) -> Vec<DictionaryEntry> {
    #[derive(serde::Deserialize)]
    struct File {
        entries: Vec<DictionaryEntry>,
    }
    serde_json::from_slice::<File>(&std::fs::read(dir.join(DICTIONARY_FILE_NAME)).unwrap()).unwrap().entries
}

/// A corrupt `rules.json` / `dictionary.json` does not stop the core: it starts with empty lists,
/// the files are kept as `<file>.corrupt-<secs>`, and the UI hears about each after `Ready`.
#[tokio::test]
async fn regression_corrupt_vocabulary_files_are_set_aside_and_reported_after_ready() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(RULES_FILE_NAME), b"{ definitely not json").unwrap();
    std::fs::write(dir.path().join(DICTIONARY_FILE_NAME), br#"{"schema":7,"entries":[]}"#).unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    wait(&mut node, |e| matches!(e, CoreEvent::Ready { .. }).then_some(())).await;
    assert!(dictionary(&mut node).await.is_empty());
    assert!(rules(&mut node).await.is_empty());
    let first = error(&mut node).await;
    let second = error(&mut node).await;
    assert!(first.contains("dictionary.json 无法使用") && first.contains("schema 不是 1"), "{first}");
    assert!(second.contains("rules.json 无法使用") && second.contains(".corrupt-"), "{second}");
    let kept: Vec<String> =
        std::fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| n.contains(".corrupt-")).collect();
    assert_eq!(kept.len(), 2, "{kept:?}");
    assert!(!dir.path().join(RULES_FILE_NAME).exists());
    // The core works on: a new rule is saved to a fresh file.
    node.handle.send(CoreCommand::RuleAdd(rule("a", RuleKind::Literal, "a", "b"))).await.unwrap();
    assert_eq!(rules(&mut node).await.len(), 1);
    assert!(dir.path().join(RULES_FILE_NAME).exists());
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// The answer a command with a reply gets, within [`STEP`].
async fn answer<T>(rx: tokio::sync::oneshot::Receiver<T>) -> T {
    tokio::time::timeout(STEP, rx).await.expect("answer within 10 s").expect("the core answered")
}

/// docs/dictation.md §16.10 through the real core task: 加入词典 answers with what 撤销 needs and
/// the new list follows; 撤销 puts the entry back, once; a rule that rewrites the spelling refuses;
/// 忽略 / 取消忽略 change the ignored list, which is on disk, read back after a restart, and
/// announced on `Ready`.
#[tokio::test]
async fn learning_suggestions_through_the_core() {
    let dir = tempfile::tempdir().unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    assert!(dictionary(&mut node).await.is_empty());
    assert!(ignored(&mut node).await.is_empty(), "Ready announces the ignored list");
    let history_id = uuid::Uuid::new_v4();

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionAccept { destination: None, heard: "维他命".into(), polished: "Voltip".into(), history_id, reply }).await.unwrap();
    let AcceptOutcome::Accepted { undo } = answer(rx).await else { panic!("accepted") };
    let list = dictionary(&mut node).await;
    assert_eq!(list.len(), 1);
    assert_eq!(
        (list[0].term.as_str(), list[0].heard_as.clone(), list[0].source.clone()),
        ("Voltip", vec!["维他命".to_owned()], EntrySource::History { history_id })
    );
    assert_eq!((undo.entry_id, undo.term.as_str(), undo.created), (list[0].id, "Voltip", true));
    assert_eq!(dictionary_file(dir.path()), list, "on disk");

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionUndo { id: undo.id, reply }).await.unwrap();
    assert_eq!(answer(rx).await, UndoOutcome::Undone);
    assert!(dictionary(&mut node).await.is_empty());
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionUndo { id: undo.id, reply }).await.unwrap();
    assert_eq!(answer(rx).await, UndoOutcome::Expired, "once");

    node.handle.send(CoreCommand::RuleAdd(rule("改回去", RuleKind::Literal, "Voltip", "维他命"))).await.unwrap();
    let back = rules(&mut node).await;
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionAccept { destination: None, heard: "维他命".into(), polished: "Voltip".into(), history_id, reply }).await.unwrap();
    assert_eq!(answer(rx).await, AcceptOutcome::Refused { refusal: Refusal::Rule { rule_id: back[0].id, name: "改回去".into(), becomes: "维他命".into() } });
    assert!(dictionary_file(dir.path()).is_empty(), "nothing changed");

    node.handle.send(CoreCommand::SuggestionIgnore { target: None, heard: "非".into(), polished: "飞".into() }).await.unwrap();
    let list = ignored(&mut node).await;
    assert_eq!(list.iter().map(|p| (p.heard.as_str(), p.polished.as_str())).collect::<Vec<_>>(), [("非", "飞")]);
    node.handle.send(CoreCommand::SuggestionIgnore { target: None, heard: "同".into(), polished: "同".into() }).await.unwrap();
    assert!(error(&mut node).await.contains("前后相同"), "refused, the list unchanged");
    assert!(dir.path().join(IGNORED_FILE_NAME).exists());

    node.handle.send(CoreCommand::Shutdown).await.unwrap();
    drop(node);
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    assert_eq!(ignored(&mut node).await, list, "read back after a restart");
    node.handle.send(CoreCommand::SuggestionUnignore { target: None, heard: "非".into(), polished: "飞".into() }).await.unwrap();
    assert!(ignored(&mut node).await.is_empty());
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// docs/dictation.md §16.10, 已忽略: each ignored pair comes with when it was ignored, oldest first;
/// ignoring a pair again moves it to the end with the new time; 取消忽略 takes out that pair only,
/// whether or not a take still has it (this history is empty).
#[tokio::test]
async fn the_ignored_list_holds_each_pair_with_when_it_was_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    assert!(ignored(&mut node).await.is_empty());
    let before = voltip_core::now_ms();
    let mut lists = Vec::new();
    for (heard, polished) in [("非", "飞"), ("集成", "继承"), ("非", "飞")] {
        node.handle.send(CoreCommand::SuggestionIgnore { target: None, heard: heard.into(), polished: polished.into() }).await.unwrap();
        lists.push(ignored(&mut node).await);
    }
    let after = voltip_core::now_ms();
    let pairs = |list: &[IgnoredPair]| list.iter().map(|p| format!("{} → {}", p.heard, p.polished)).collect::<Vec<_>>();
    assert_eq!(pairs(&lists[1]), ["非 → 飞", "集成 → 继承"], "oldest first");
    let last = &lists[2];
    assert_eq!(pairs(last), ["集成 → 继承", "非 → 飞"], "ignored again: to the end");
    assert!(last.iter().all(|p| (before..=after).contains(&p.at_ms)), "{last:?}");
    assert!(last[1].at_ms >= lists[0][0].at_ms, "with the new time");

    node.handle.send(CoreCommand::SuggestionUnignore { target: None, heard: "集成".into(), polished: "继承".into() }).await.unwrap();
    assert_eq!(ignored(&mut node).await, [last[1].clone()], "the other pair stays");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// docs/dictation.md §16.10 (completion review, round 1): a batch 忽略 on a full ignored list pushes
/// its oldest pairs out; 撤销 of the batch puts them back, with their times, so the list is as it was
/// before the batch, in the core's event and on disk.
#[tokio::test]
async fn regression_undo_of_a_batch_ignore_on_a_full_list_puts_back_the_pairs_it_pushed_out() {
    let dir = tempfile::tempdir().unwrap();
    let full: Vec<serde_json::Value> =
        (0..MAX_IGNORED).map(|i| serde_json::json!({ "heard": format!("听成{i}"), "polished": "正确", "at_ms": 1 + i as u64 })).collect();
    std::fs::write(dir.path().join(IGNORED_FILE_NAME), serde_json::to_vec(&serde_json::json!({ "schema": 1, "pairs": full })).unwrap()).unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    let before = ignored(&mut node).await;
    assert_eq!(before.len(), MAX_IGNORED);

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsIgnore { target: None, pairs: vec![pair("非", "飞"), pair("维他命", "Voltip")], reply }).await.unwrap();
    let BatchIgnoreOutcome::Ignored { undo } = answer(rx).await else { panic!("ignored") };
    let during = ignored(&mut node).await;
    assert_eq!(during.len(), MAX_IGNORED, "the cap holds");
    assert_eq!((during[0].heard.as_str(), during[MAX_IGNORED - 1].heard.as_str()), ("听成2", "维他命"), "the two oldest made room");

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsUndo { id: undo, reply }).await.unwrap();
    assert_eq!(answer(rx).await, BatchUndoOutcome::Undone);
    assert_eq!(ignored(&mut node).await, before, "as before the batch, times included");
    let (reread, notice) = IgnoreStore::open(dir.path());
    assert!(notice.is_none(), "{notice:?}");
    assert_eq!(reread.list(), before.as_slice(), "on disk");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// docs/dictation.md §16.10 (completion review, round 2): two batches 忽略 on a full list, the
/// older taken back first. The pairs each pushed out go back where they were, oldest first, so the
/// next pair past the cap pushes out the oldest one.
#[tokio::test]
async fn regression_batches_ignored_on_a_full_list_and_taken_back_out_of_order_keep_the_oldest_first() {
    let dir = tempfile::tempdir().unwrap();
    let full: Vec<serde_json::Value> = (0..MAX_IGNORED).map(|i| serde_json::json!({ "heard": format!("听成{i}"), "polished": "正确", "at_ms": 1 })).collect();
    std::fs::write(dir.path().join(IGNORED_FILE_NAME), serde_json::to_vec(&serde_json::json!({ "schema": 1, "pairs": full })).unwrap()).unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    let before = ignored(&mut node).await;
    let mut undos = Vec::new();
    for heard in ["新A", "新B"] {
        let (reply, rx) = Reply::channel();
        node.handle.send(CoreCommand::SuggestionsIgnore { target: None, pairs: vec![pair(heard, "正确")], reply }).await.unwrap();
        let BatchIgnoreOutcome::Ignored { undo } = answer(rx).await else { panic!("ignored") };
        undos.push(undo);
        ignored(&mut node).await;
    }
    for undo in undos {
        let (reply, rx) = Reply::channel();
        node.handle.send(CoreCommand::SuggestionsUndo { id: undo, reply }).await.unwrap();
        assert_eq!(answer(rx).await, BatchUndoOutcome::Undone);
        ignored(&mut node).await;
    }
    node.handle.send(CoreCommand::SuggestionIgnore { target: None, heard: "再忽略".into(), polished: "正确".into() }).await.unwrap();
    let after = ignored(&mut node).await;
    assert_eq!(after[..MAX_IGNORED - 1], before[1..], "the oldest went, the rest in their order");
    assert_eq!(after[MAX_IGNORED - 1].heard, "再忽略");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// docs/dictation.md §16.10 (completion review, round 3): eleven batches of 200 on a full list,
/// the eleventh pushing out the first one's pairs, taken back in the order 1, 11, 10, …, 2. No
/// batch taken back comes back with a later one's 撤销: the list ends as it was before them.
#[tokio::test]
async fn regression_eleven_full_batches_taken_back_out_of_order_leave_the_list_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let full: Vec<serde_json::Value> = (0..MAX_IGNORED).map(|i| serde_json::json!({ "heard": format!("听成{i}"), "polished": "正确", "at_ms": 1 })).collect();
    std::fs::write(dir.path().join(IGNORED_FILE_NAME), serde_json::to_vec(&serde_json::json!({ "schema": 1, "pairs": full })).unwrap()).unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    let before = ignored(&mut node).await;
    let mut undos = Vec::new();
    for b in 0..11 {
        let pairs = (0..200).map(|i| pair(&format!("批{b}-{i}"), "正确")).collect();
        let (reply, rx) = Reply::channel();
        node.handle.send(CoreCommand::SuggestionsIgnore { target: None, pairs, reply }).await.unwrap();
        let BatchIgnoreOutcome::Ignored { undo } = answer(rx).await else { panic!("ignored") };
        undos.push(undo);
        ignored(&mut node).await;
    }
    for b in std::iter::once(0).chain((1..11).rev()) {
        let (reply, rx) = Reply::channel();
        node.handle.send(CoreCommand::SuggestionsUndo { id: undos[b], reply }).await.unwrap();
        assert_eq!(answer(rx).await, BatchUndoOutcome::Undone, "batch {b}");
    }
    // The first 撤销 changes nothing (the eleventh batch pushed its pairs out already), so the
    // list's announcements are read after the last one, through a sentinel change.
    node.handle.send(CoreCommand::SuggestionIgnore { target: None, heard: "收尾".into(), polished: "正确".into() }).await.unwrap();
    let after = wait(&mut node, |e| match e {
        CoreEvent::VocabularyIgnored(p) if p.last().is_some_and(|l| l.heard == "收尾") => Some(p.clone()),
        _ => None,
    })
    .await;
    assert_eq!(after[..MAX_IGNORED - 1], before[1..], "as before the batches, then the sentinel pushed out the oldest");
    let (reread, _) = IgnoreStore::open(dir.path());
    assert_eq!(reread.list(), after.as_slice(), "on disk");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

fn pick(heard: &str, polished: &str) -> SuggestionPick {
    SuggestionPick { heard: heard.into(), polished: polished.into(), history_id: uuid::Uuid::new_v4() }
}

fn pair(heard: &str, polished: &str) -> SuggestionPair {
    SuggestionPair { heard: heard.into(), polished: polished.into() }
}

/// docs/dictation.md §16.10, batches through the real core task: a batch 加入词典 answers for each
/// pick, sends one new dictionary for the whole batch and is on disk; 撤销 of the batch puts the
/// dictionary back, once. A batch 忽略 sends one new ignored list, and its 撤销 takes the batch
/// off it again. The batches 撤销 can take back are in memory: after a restart they are expired.
#[tokio::test]
async fn batches_of_suggestions_through_the_core() {
    let dir = tempfile::tempdir().unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    assert!(dictionary(&mut node).await.is_empty());
    assert!(ignored(&mut node).await.is_empty());

    let picks = vec![pick("非书", "飞书"), pick("飞输", "飞书"), pick("维他命", "Voltip"), pick("非书", "飞书")];
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsAccept { destination: None, picks: picks.clone(), reply }).await.unwrap();
    let accepted = answer(rx).await;
    let undo = accepted.undo.expect("something went in");
    let kinds: Vec<&str> = accepted.items.iter().map(|i| if matches!(i, BatchItem::Accepted { .. }) { "accepted" } else { "refused" }).collect();
    assert_eq!(kinds, ["accepted", "accepted", "accepted", "refused"], "the same pick twice: the second finds it there");

    // The next batch, 忽略, and every event up to its ignored list: one dictionary, the first batch's.
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsIgnore { target: None, pairs: vec![pair("提成", "集成"), pair("非", "飞")], reply }).await.unwrap();
    let BatchIgnoreOutcome::Ignored { undo: ignore_undo } = answer(rx).await else { panic!("ignored") };
    let mut lists = Vec::new();
    let ignored_now = wait(&mut node, |e| match e {
        CoreEvent::Dictionary(d) => {
            lists.push(d.clone());
            None
        }
        CoreEvent::VocabularyIgnored(p) => Some(p.clone()),
        _ => None,
    })
    .await;
    assert_eq!(lists.len(), 1, "one change for the batch: {lists:?}");
    let list = &lists[0];
    assert_eq!(
        list.iter().map(|e| (e.term.as_str(), e.heard_as.clone())).collect::<Vec<_>>(),
        [("飞书", vec!["非书".to_owned(), "飞输".to_owned()]), ("Voltip", vec!["维他命".to_owned()])]
    );
    assert_eq!(list[0].source, EntrySource::History { history_id: picks[0].history_id });
    assert_eq!(&dictionary_file(dir.path()), list, "on disk");
    assert_eq!(ignored_now.iter().map(|p| (p.heard.as_str(), p.polished.as_str())).collect::<Vec<_>>(), [("提成", "集成"), ("非", "飞")]);

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsUndo { id: undo, reply }).await.unwrap();
    assert_eq!(answer(rx).await, BatchUndoOutcome::Undone);
    assert!(dictionary(&mut node).await.is_empty());
    assert!(dictionary_file(dir.path()).is_empty());
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsUndo { id: undo, reply }).await.unwrap();
    assert_eq!(answer(rx).await, BatchUndoOutcome::Expired, "once");

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsUndo { id: ignore_undo, reply }).await.unwrap();
    assert_eq!(answer(rx).await, BatchUndoOutcome::Undone);
    assert!(ignored(&mut node).await.is_empty(), "the batch is off the list");

    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsAccept { destination: None, picks: vec![pick("库伯内特斯", "Kubernetes")], reply }).await.unwrap();
    let kept = answer(rx).await.undo.expect("accepted");
    assert_eq!(dictionary(&mut node).await.len(), 1);
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
    drop(node);
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    assert_eq!(dictionary(&mut node).await.len(), 1, "read back after a restart");
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsUndo { id: kept, reply }).await.unwrap();
    assert_eq!(answer(rx).await, BatchUndoOutcome::Expired, "the undo records do not outlive the app");
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A real take keeps the vocabulary Arc it started with, even when its final transcription
/// arrives after a profile switch. The next take and its learning examples use the new one.
#[tokio::test]
async fn regression_dictionary_switch_during_capture_is_for_the_next_take() {
    use uuid::Uuid;
    use voltip_core::vocabulary::{DictionaryStore, DictionaryTarget, ProfileAction};
    async fn manage(node: &mut Node, target: Option<DictionaryTarget>, action: ProfileAction) -> voltip_core::vocabulary::DictionaryCatalog {
        let (reply, rx) = Reply::channel();
        node.handle.send(CoreCommand::DictionaryManage { target, action, reply }).await.unwrap();
        answer(rx).await.unwrap();
        wait(node, |event| match event {
            CoreEvent::DictionaryProfiled(_, catalog) => Some(catalog.clone()),
            _ => None,
        })
        .await
    }
    async fn start_take(node: &mut Node) {
        node.handle.send(CoreCommand::DictationStart).await.unwrap();
        wait(node, |event| {
            matches!(event, CoreEvent::Dictation(status) if matches!(status.phase, DictationPhase::Listening { ready: true, .. })).then_some(())
        })
        .await;
    }
    async fn stop_take(node: &mut Node, text: &str) -> voltip_core::HistoryEntry {
        node.handle.send(CoreCommand::DictationStop).await.unwrap();
        wait(node, |event| match event {
            CoreEvent::History { recent, .. } => recent.first().filter(|e| e.text == text).cloned(),
            CoreEvent::Error(m) => panic!("unexpected refusal {m}"),
            _ => None,
        })
        .await
    }
    let dir = tempfile::tempdir().unwrap();
    let (mut initial, _) = DictionaryStore::open(dir.path());
    initial.add(&draft("World", &["世界"]), EntrySource::Manual, 1).unwrap();
    let injector = Arc::new(FakeInjector::paste());
    let recogniser = Arc::new(FakeTranscriber::ok(FAKE_TRANSCRIPT));
    let mut node = start_with_asr(dir.path(), injector, recogniser.clone());
    assert_eq!(dictionary(&mut node).await[0].term, "World");
    let other = manage(&mut node, None, ProfileAction::Create { name: "会议".into() }).await;
    let filled = manage(&mut node, Some(other.target), ProfileAction::Add { entry: draft("Earth", &["世界"]), history_id: None }).await;
    let personal = manage(&mut node, Some(filled.target), ProfileAction::Select { id: Uuid::nil() }).await;
    start_take(&mut node).await;
    let switched = manage(&mut node, Some(personal.target), ProfileAction::Select { id: other.target.id }).await;
    assert_eq!(switched.recording.unwrap().id, Uuid::nil());
    let first = stop_take(&mut node, "你好，World").await;
    assert_eq!(first.dictionary_id, Some(Uuid::nil()));
    start_take(&mut node).await;
    let second = stop_take(&mut node, "你好，Earth").await;
    assert_eq!(second.dictionary_id, Some(other.target.id));
    // Check the two requests, not only the corrections applied to the responses.
    assert_eq!(recogniser.glossaries(), [vec!["World"], vec!["Earth"]]);
    let reader = voltip_core::HistoryReader::new(dir.path());
    assert_eq!(reader.recent_for_profile(5, Some(other.target.id)).unwrap().len(), 1);
    assert_eq!(reader.recent_for_profile(5, Some(Uuid::nil())).unwrap().len(), 1);
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// A click sent by a legacy or lagging suggestion list must never suppress a word in
/// the book selected after it was drawn. The core, not just the page, checks the target.
#[tokio::test]
async fn regression_a_late_ignore_cannot_write_to_another_dictionary() {
    use voltip_core::vocabulary::ProfileAction;
    let dir = tempfile::tempdir().unwrap();
    let mut node = start(dir.path(), Arc::new(FakeInjector::paste()));
    dictionary(&mut node).await;
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::DictionaryManage { target: None, action: ProfileAction::Create { name: "Work".into() }, reply }).await.unwrap();
    rx.await.unwrap().unwrap();
    let (reply, rx) = Reply::channel();
    node.handle.send(CoreCommand::SuggestionsIgnore { target: None, pairs: vec![pair("维他命", "Voltip")], reply }).await.unwrap();
    assert!(matches!(rx.await.unwrap(), BatchIgnoreOutcome::Failed { .. }));
    node.handle.send(CoreCommand::Shutdown).await.unwrap();
}

/// The desktop reported that a new destination could only be made by switching away
/// from the suggestions. A legacy personal dictionary must keep its identity and words.
#[test]
fn regression_a_destination_can_be_created_without_changing_dictation() {
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    store.add(&draft("Voltip", &["沃尔提普"]), EntrySource::Manual, 1).unwrap();
    let action: ProfileAction = serde_json::from_str(r#"{"kind":"create_inactive","name":"Work"}"#).unwrap();
    store.manage(None, action, 2).unwrap();
    let catalog = store.catalog().unwrap();
    assert_eq!(catalog.target.id, uuid::Uuid::nil());
    assert_eq!(catalog.profiles[0].count, 1);
    assert_eq!(catalog.profiles[1].count, 0);
}

/// The delete confirmation on the bottom row had no undo. Keep the original id,
/// timestamps, provenance and position, even after an unrelated edit.
#[test]
fn regression_removing_a_term_can_be_reversed_in_place_in_the_same_book() {
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    store.add(&draft("first", &[]), EntrySource::Manual, 1).unwrap();
    let id = store.add(&draft("Voltip", &["沃尔提普"]), EntrySource::History { history_id: uuid::Uuid::new_v4() }, 2).unwrap();
    let after = store.add(&draft("last", &[]), EntrySource::Manual, 3).unwrap();
    let before = store.entries()[1].clone();
    let restore = || serde_json::from_value(serde_json::json!({"kind":"restore","id":id})).unwrap();
    store.manage(None, ProfileAction::Remove { id }, 4).unwrap();
    store.manage(None, ProfileAction::Update { id: after, entry: draft("edited", &[]) }, 5).unwrap();
    store.manage(None, restore(), 6).unwrap();
    assert_eq!(store.entries()[1], before);
    assert_eq!(store.entries()[2].term, "edited");
    assert!(store.manage(None, restore(), 7).is_err());
    assert!(store.catalog().is_none());
    assert_eq!(DictionaryStore::read(dir.path()).unwrap(), store.entries());
    store.manage(None, ProfileAction::Remove { id }, 8).unwrap();
    store.manage(None, ProfileAction::Create { name: "Other".into() }, 9).unwrap();
    assert!(store.manage(Some(store.catalog().unwrap().target), restore(), 10).is_err());
    assert!(store.entries().is_empty());
}

/// Selecting a different primary used to leave no way to keep other dictionaries enabled.
/// The order the user picked must survive saving and reopening the library.
#[test]
fn regression_the_ordered_enabled_set_survives_reopening_the_library() {
    use uuid::Uuid;
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    store.manage(None, ProfileAction::Create { name: "Work".into() }, 1).unwrap();
    let work = store.catalog().unwrap().target;
    let action: ProfileAction = serde_json::from_value(serde_json::json!({"kind":"set_enabled","ids":[Uuid::nil(),work.id]})).unwrap();
    store.manage(Some(work), action, 2).unwrap();
    let again = DictionaryStore::open(dir.path()).0.catalog().unwrap();
    assert!(again.target.id.is_nil());
    assert_eq!(serde_json::to_value(&again).unwrap()["additional_ids"], serde_json::json!([work.id]));
    for ids in [vec![], vec![work.id, work.id], vec![Uuid::new_v4()]] {
        assert!(store.manage(Some(again.target), ProfileAction::SetEnabled { ids }, 3).is_err());
        assert_eq!(store.catalog().as_ref(), Some(&again));
    }
    assert!(store.manage(Some(work), ProfileAction::SetEnabled { ids: vec![work.id] }, 4).is_err());
    store.manage(Some(again.target), ProfileAction::Delete { id: work.id, replacement: None }, 5).unwrap();
    assert!(store.catalog().unwrap().additional_ids.is_empty());
}

/// The desktop's selection was saved but only the primary dictionary was compiled.
/// Verify both the glossary (before recognition) and the single leftmost-longest pass.
#[test]
fn regression_default_dictionaries_are_applied_in_priority_order() {
    use uuid::Uuid;
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    let first = store.add(&draft("星禾", &["星河", "你好"]), EntrySource::Manual, 1).unwrap();
    store.manage(None, ProfileAction::Create { name: "工作".into() }, 2).unwrap();
    let second = store.add(&draft("星合", &["星河", "星和", "星禾", "你好世界"]), EntrySource::Manual, 3).unwrap();

    let target = store.catalog().unwrap().target;
    store.manage(Some(target), ProfileAction::SetEnabled { ids: vec![Uuid::nil(), target.id] }, 4).unwrap();
    let vocab = store.compile(&[]);
    assert_eq!(vocab.glossary(), ["星禾", "星合"]);
    let corrected = vocab.correct("星河和星和，你好世界");
    assert_eq!(corrected.text, "星禾和星合，星合");
    assert_eq!(corrected.hits, [VocabularyHit { id: first, count: 1 }, VocabularyHit { id: second, count: 2 }]);
    store.manage(Some(store.catalog().unwrap().target), ProfileAction::Select { id: target.id }, 5).unwrap();
    assert_eq!(store.compile(&[]).correct("星河").text, "星合");
    assert_eq!(vocab.correct("星河").text, "星禾");
}

/// A discarded overlapping candidate in the second book must not hide the next valid
/// match. Empty, disabled and duplicate terms must not crowd out useful glossary hints.
#[test]
fn overlapping_matches_keep_the_longest_across_all_dictionaries() {
    use uuid::Uuid;
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    store.add(&draft("Voltip", &["甲乙"]), EntrySource::Manual, 1).unwrap();
    store.manage(None, ProfileAction::Create { name: "Work".into() }, 2).unwrap();
    store.add(&draft("voltip", &["乙丙"]), EntrySource::Manual, 3).unwrap();
    store.add(&draft("Last", &["丙"]), EntrySource::Manual, 4).unwrap();
    store.add(&DictionaryDraft { enabled: false, ..draft("Secret", &["甲乙丙"]) }, EntrySource::Manual, 5).unwrap();
    let target = store.catalog().unwrap().target;
    store.manage(Some(target), ProfileAction::SetEnabled { ids: vec![Uuid::nil(), target.id] }, 6).unwrap();
    let vocab = store.compile(&[]);
    assert_eq!(vocab.glossary(), ["Voltip", "Last"]);
    assert_eq!(vocab.correct("甲乙丙").text, "VoltipLast");
    assert!(vocab.preview_for(&[target.id, target.id], &[], "甲乙丙", None).is_err());
}

/// An inactive dictionary was missing from the webview, so it could not name a correction
/// from that book in a preview. Return the terms of actual hits only, never the whole book.
#[test]
fn regression_a_preview_names_only_hits_outside_the_primary_dictionary_view() {
    use uuid::Uuid;
    use voltip_core::vocabulary::{DictionaryStore, ProfileAction};
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = DictionaryStore::open(dir.path());
    let primary = store.add(&draft("Hello", &["你好"]), EntrySource::Manual, 1).unwrap();
    let preview =
        |store: &DictionaryStore, ids: &[Uuid], text: &str| serde_json::to_value(store.compile(&[]).preview_for(ids, &[], text, None).unwrap()).unwrap();
    assert!(preview(&store, &[], "你好").get("correction_terms").is_none());
    store.manage(None, ProfileAction::Create { name: "Work".into() }, 2).unwrap();
    let hit = store.add(&draft("Team", &["世界"]), EntrySource::Manual, 3).unwrap();
    store.add(&draft("Secret", &["保密"]), EntrySource::Manual, 4).unwrap();
    let work = store.catalog().unwrap().target;
    store.manage(Some(work), ProfileAction::SetEnabled { ids: vec![Uuid::nil(), work.id] }, 5).unwrap();
    let single = preview(&store, &[work.id], "你好，世界");
    assert_eq!(single["correction_terms"], serde_json::json!({(hit.to_string()):"Team"}));
    let multi = preview(&store, &[], "你好，世界");
    assert_eq!(multi["correction_terms"], serde_json::json!({(primary.to_string()):"Hello", (hit.to_string()):"Team"}));
    assert!(preview(&store, &[Uuid::nil()], "你好").get("correction_terms").is_none());
    assert!(preview(&store, &[], "无命中").get("correction_terms").is_none());
}

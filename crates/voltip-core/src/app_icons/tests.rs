use std::time::SystemTime;

use base64::Engine as _;

use super::*;
use crate::dictation::fakes::{FakeIcons, png_icon};
use crate::history::{HistoryEntry, HistoryStore, MAX_ENTRIES};
use crate::scenes::AppRef;

/// Long enough for a machine with every core busy; no assertion waits for it to pass.
const LONG: Duration = Duration::from_secs(20);
const RED: [u8; 4] = [255, 0, 0, 255];
const BLUE: [u8; 4] = [0, 0, 255, 255];

struct Desk {
    dir: tempfile::TempDir,
    source: Arc<FakeIcons>,
    icons: Arc<AppIcons>,
    history: HistoryReader,
    store: HistoryStore,
}

/// Kept icons on a history that names `apps`.
fn desk(apps: &[&str]) -> Desk {
    let dir = tempfile::tempdir().unwrap();
    let source = FakeIcons::new();
    let icons = AppIcons::new(dir.path(), source.clone());
    icons.set_keeping(true);
    let mut desk = Desk { history: HistoryReader::new(dir.path()), store: HistoryStore::open(dir.path()), dir, source, icons };
    for app in apps {
        desk.name(app);
    }
    desk
}

impl Desk {
    /// The history gets an entry of `app`.
    fn name(&mut self, app: &str) {
        let entry: HistoryEntry = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4(), "at_ms": 1_758_700_000_000_u64, "raw_text": "一", "text": "一", "refined": false, "asr_model": "m",
            "duration_ms": 1, "asr_ms": 1, "outcome": { "kind": "inserted", "via": "paste" }, "starred": false,
        }))
        .unwrap();
        self.store.push(HistoryEntry { app: Some(AppRef { id: app.into(), name: app.into() }), ..entry }, MAX_ENTRIES).unwrap();
    }

    /// What the interface has in the end: it asks again for the icons still on their way.
    fn ask(&self, ids: &[&str]) -> BTreeMap<String, String> {
        let started = Instant::now();
        let mut icons = BTreeMap::new();
        let mut ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        while !ids.is_empty() {
            assert!(started.elapsed() < LONG, "still on their way: {ids:?}");
            let answer = self.icons.query_within(&self.history, &ids, LONG).unwrap();
            ids = answer.iter().filter(|(_, icon)| icon.is_none()).map(|(id, _)| id.clone()).collect();
            icons.extend(answer.into_iter().filter_map(|(id, icon)| Some((id, icon?))));
        }
        icons
    }

    /// One answer.
    fn ask_within(&self, ids: &[&str], wait: Duration) -> BTreeMap<String, Option<String>> {
        let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        self.icons.query_within(&self.history, &ids, wait).unwrap()
    }

    /// Wait until the system was asked `n` times.
    fn until_asked(&self, n: usize) {
        until(|| self.source.asked().len() >= n, "the system was not asked");
    }

    /// Wait until nothing is on its way any more.
    fn until_settled(&self) {
        until(|| self.icons.shared.state.lock().workers == 0, "an order is still on its way");
    }

    fn files(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.dir.path().join(APP_ICONS_DIR))
            .into_iter()
            .flatten()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn file(&self, app: &str, extension: &str) -> PathBuf {
        self.dir.path().join(APP_ICONS_DIR).join(format!("{}.{extension}", hex_name(app)))
    }
}

fn hex_name(app: &str) -> String {
    use sha2::Digest as _;
    hex::encode(sha2::Sha256::digest(app.as_bytes()))
}

fn until(done: impl Fn() -> bool, what: &str) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < LONG, "{what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn url(icon: &AppIcon) -> String {
    format!("data:{};base64,{}", icon.format.mime(), base64::engine::general_purpose::STANDARD.encode(&icon.bytes))
}

fn svg(text: &str) -> AppIcon {
    AppIcon { format: IconFormat::Svg, bytes: text.into() }
}

#[test]
fn only_a_small_png_or_an_svg_document_is_an_icon() {
    let png = png_icon(RED);
    assert!(image::is_usable(&png));
    let with = |change: &dyn Fn(&mut Vec<u8>)| {
        let mut icon = png.clone();
        change(&mut icon.bytes);
        image::is_usable(&icon)
    };
    assert!(!with(&|b| b[0] = 0), "another signature");
    assert!(!with(&|b| b.truncate(b.len() - 1)), "cut short");
    assert!(!with(&|b| b.truncate(20)), "cut inside its header");
    assert!(!with(&Vec::clear), "empty");
    // The width and the height, big-endian from byte 16.
    assert!(with(&|b| b[16..24].copy_from_slice(&[0, 0, 1, 0, 0, 0, 1, 0])), "256 px a side");
    assert!(!with(&|b| b[16..20].copy_from_slice(&257_u32.to_be_bytes())), "a wider one");
    assert!(!with(&|b| b[20..24].copy_from_slice(&0_u32.to_be_bytes())), "no height");
    // Bytes between the header and the end, up to one too many.
    let grown = |size: usize| with(&move |b: &mut Vec<u8>| drop(b.splice(40..40, std::iter::repeat_n(0, size - png_icon(RED).bytes.len()))));
    assert!(grown(MAX_PNG_BYTES) && !grown(MAX_PNG_BYTES + 1));
    assert!(!image::is_usable(&AppIcon { format: IconFormat::Svg, bytes: png.bytes.clone() }), "a PNG is no SVG");

    for good in [
        "<svg/>",
        "<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0\"/></svg>",
        "\u{feff}<?xml version=\"1.0\"?>\n<!-- drawn > by hand -->\n<svg\n width=\"1\"/>",
        "<svg:svg xmlns:svg=\"http://www.w3.org/2000/svg\"/>",
        "<?xml version=\"1.0\"?><!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"svg11.dtd\" [ <!ENTITY a \"]>\"> ]><svg></svg>",
    ] {
        assert!(image::is_usable(&svg(good)), "{good}");
    }
    for bad in [
        "",
        "svg",
        "<svg",
        "<html><svg/></html>",
        "<svgs/>",
        "<!-- <svg/>",
        "<!DOCTYPE svg [ <!ENTITY a \"b\"> <svg/>",
        "<?xml version=\"1.0\"?>",
        "\u{1f}\u{8b}",
    ] {
        assert!(!image::is_usable(&svg(bad)), "{bad}");
    }
    let padded = |size: usize| svg(&format!("<svg>{}</svg>", " ".repeat(size - 11)));
    assert!(image::is_usable(&padded(MAX_SVG_BYTES)) && !image::is_usable(&padded(MAX_SVG_BYTES + 1)));
    assert!(!image::is_usable(&AppIcon { format: IconFormat::Svg, bytes: vec![b'<', b's', b'v', b'g', b'>', 0xff] }), "not UTF-8");
}

#[test]
fn an_icon_prints_its_size_and_not_its_bytes() {
    let icon = AppIcon { format: IconFormat::Svg, bytes: b"<svg/>".to_vec() };
    assert_eq!(format!("{icon:?}"), "AppIcon { format: Svg, bytes: 6 }");
}

#[test]
fn an_application_in_front_is_asked_for_once_and_its_icon_answers_the_query() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("code", Some(7));
    desk.icons.capture("code", Some(8));
    desk.until_settled();
    assert_eq!(desk.source.asked(), [("code".to_owned(), Some(7))]);
    // The file's name says nothing about the application.
    assert_eq!(desk.files(), [format!("{}.png", hex_name("code"))]);
    assert_eq!(desk.ask(&["code"]), BTreeMap::from([("code".to_owned(), url(&png_icon(RED)))]));
    assert_eq!(desk.source.asked().len(), 1, "a kept icon is not asked for again");
}

#[test]
fn an_icon_is_renewed_once_it_is_a_month_old() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("code", Some(7));
    desk.until_settled();
    let kept = |ago: Duration| {
        let file = std::fs::File::options().write(true).open(desk.file("code", "png")).unwrap();
        file.set_modified(SystemTime::now() - ago).unwrap();
        // The next run of the app.
        AppIcons::new(desk.dir.path(), desk.source.clone())
    };
    let day = Duration::from_secs(24 * 60 * 60);
    let next = kept(29 * day);
    next.set_keeping(true);
    next.capture("code", Some(9));
    until(|| next.shared.state.lock().workers == 0, "still on its way");
    assert_eq!(desk.source.asked().len(), 1, "a month has not passed");

    // An application that changed from a PNG to an SVG leaves one file.
    desk.source.set("code", svg("<svg/>"));
    let next = kept(31 * day);
    next.set_keeping(true);
    next.capture("code", Some(9));
    until(|| next.shared.state.lock().workers == 0, "still on its way");
    assert_eq!(desk.files(), [format!("{}.svg", hex_name("code"))]);
    assert_eq!(desk.ask(&["code"])["code"], url(&svg("<svg/>")));

    // An old icon stays when there is no new one, and a query by the id alone does not renew it.
    let file = std::fs::File::options().write(true).open(desk.file("code", "svg")).unwrap();
    file.set_modified(SystemTime::now() - 31 * day).unwrap();
    desk.source.fail("code", "gone");
    let next = AppIcons::new(desk.dir.path(), desk.source.clone());
    next.set_keeping(true);
    next.capture("code", Some(9));
    until(|| next.shared.state.lock().workers == 0, "still on its way");
    let before = desk.source.asked().len();
    assert_eq!(desk.ask(&["code"]).len(), 1);
    assert_eq!(desk.source.asked().len(), before);
}

/// A system that finds the icon of another program of the same name when it has the id alone to go
/// by, and tells it only once it is let go.
#[derive(Default)]
struct Namesake {
    held: Mutex<bool>,
    let_go: Condvar,
    asked: Mutex<Vec<Option<u64>>>,
}

impl AppIconSource for Namesake {
    fn icon(&self, _app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
        self.asked.lock().push(window);
        if window.is_some() {
            return Ok(Some(png_icon(RED)));
        }
        self.let_go.wait_while_for(&mut self.held.lock(), |held| *held, LONG);
        Ok(Some(png_icon(BLUE)))
    }
}

#[test]
fn an_icon_found_by_the_id_alone_gives_way_to_the_one_of_the_application_in_front() {
    let desk = desk(&["launcher"]);
    let source = Arc::new(Namesake::default());
    let ask = |icons: &AppIcons| icons.query_within(&desk.history, &["launcher".to_owned()], LONG).unwrap()["launcher"].clone().unwrap();
    let start = || {
        let icons = AppIcons::new(desk.dir.path(), source.clone());
        icons.set_keeping(true);
        icons
    };
    assert_eq!(ask(&start()), url(&png_icon(BLUE)), "the interface shows what there is");
    // The application itself is in front in a later run, well within the month an icon is kept.
    let next = start();
    next.capture("launcher", Some(5));
    until(|| next.shared.state.lock().workers == 0, "still on its way");
    assert_eq!(ask(&next), url(&png_icon(RED)));
    assert_eq!(*source.asked.lock(), [None, Some(5)]);
    // That one is the application's own, and stays for a month.
    let last = start();
    last.capture("launcher", Some(6));
    until(|| last.shared.state.lock().workers == 0, "still on its way");
    assert_eq!(source.asked.lock().len(), 2);
}

/// The two questions may be under way at the same time: the answer to the one by the id must not
/// take the place of the application's own icon, whichever comes last.
#[test]
fn a_late_answer_by_the_id_does_not_replace_the_icon_of_the_application_in_front() {
    let desk = desk(&["launcher"]);
    let source = Arc::new(Namesake { held: Mutex::new(true), ..Namesake::default() });
    let icons = AppIcons::new(desk.dir.path(), source.clone());
    icons.set_keeping(true);
    let ask = |wait| icons.query_within(&desk.history, &["launcher".to_owned()], wait).unwrap();
    assert_eq!(ask(Duration::ZERO), BTreeMap::from([("launcher".to_owned(), None)]), "on its way");
    until(|| source.asked.lock().len() == 1, "the system was not asked by the id");
    icons.capture("launcher", Some(5));
    until(|| desk.files().len() == 1, "the application's icon is not there");
    *source.held.lock() = false;
    source.let_go.notify_all();
    until(|| icons.shared.state.lock().workers == 0, "still on its way");
    assert_eq!(ask(LONG)["launcher"], Some(url(&png_icon(RED))));
}

#[test]
fn an_application_without_a_kept_icon_is_looked_up_by_its_id_once_a_run() {
    let mut desk = desk(&["slack", "word"]);
    desk.source.set("slack", png_icon(BLUE));
    assert_eq!(desk.ask(&["slack", "word"]).into_keys().collect::<Vec<_>>(), ["slack"], "an application without one is left out");
    let mut asked = desk.source.asked();
    asked.sort();
    assert_eq!(asked, [("slack".to_owned(), None), ("word".to_owned(), None)]);
    // The history goes on and the page asks again: 「word」 has none, and is not asked about again …
    desk.name("word");
    desk.source.set("word", png_icon(RED));
    assert_eq!(desk.ask(&["slack", "word"]).len(), 1);
    assert_eq!(desk.source.asked().len(), 2);
    // … until it was in front of a take.
    desk.icons.capture("word", Some(3));
    assert_eq!(desk.ask(&["slack", "word"]).len(), 2);
    // Once it had an icon, a file that is lost is looked up again. The query may have found the
    // file before its order was closed.
    desk.until_settled();
    std::fs::remove_file(desk.file("word", "png")).unwrap();
    assert_eq!(desk.ask(&["word"]).len(), 1);
}

/// A query reads the kept icons before it orders the missing ones: the icon of the application in
/// front may arrive in between.
#[test]
fn an_order_that_finds_the_icon_there_already_is_no_lookup() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("code", Some(1));
    desk.until_settled();
    let epoch = desk.icons.shared.state.lock().epoch;
    assert!(desk.icons.look_up(epoch, &["code".to_owned()]));
    desk.until_settled();
    assert_eq!(desk.source.asked().len(), 1);
    std::fs::remove_file(desk.file("code", "png")).unwrap();
    assert_eq!(desk.ask(&["code"]).len(), 1, "nobody was asked by the id yet");
}

#[test]
fn a_take_without_a_window_counts_as_a_lookup_by_id() {
    let desk = desk(&["code"]);
    desk.source.set_in_front_only(true);
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("code", None);
    desk.icons.capture("code", None);
    assert!(desk.ask(&["code"]).is_empty());
    assert_eq!(desk.source.asked(), [("code".to_owned(), None)]);
    desk.icons.capture("code", Some(1));
    assert_eq!(desk.ask(&["code"]).len(), 1, "the window finds it");
}

#[test]
fn only_applications_of_the_history_are_answered_or_looked_up() {
    let desk = desk(&["code"]);
    for id in ["code", "bank"] {
        desk.source.set(id, png_icon(RED));
    }
    assert_eq!(desk.ask(&["bank", "code", "", "../settings"]).into_keys().collect::<Vec<_>>(), ["code"]);
    assert_eq!(desk.source.asked(), [("code".to_owned(), None)]);
    // Kept because a take was started in it, which was then cancelled: no entry names it.
    desk.icons.capture("bank", Some(1));
    desk.until_settled();
    assert_eq!(desk.files().len(), 2);
    assert!(desk.ask(&["bank"]).is_empty());
}

#[test]
fn a_query_answers_for_a_hundred_applications_at_most() {
    let ids: Vec<String> = (0..=MAX_QUERY_IDS).map(|i| format!("app{i}")).collect();
    let desk = desk(&ids.iter().map(String::as_str).collect::<Vec<_>>());
    for id in &ids {
        desk.source.set(id, png_icon(RED));
    }
    let answer = desk.icons.query_within(&desk.history, &ids, LONG).unwrap();
    assert_eq!(answer.values().flatten().count(), MAX_QUERY_IDS);
    assert!(!answer.contains_key("app100"));
    assert_eq!(desk.source.asked().len(), MAX_QUERY_IDS);
}

#[test]
fn a_system_that_does_not_answer_holds_a_query_up_to_its_bound_only() {
    let desk = desk(&["code", "slack"]);
    desk.source.set("slack", png_icon(BLUE));
    desk.icons.capture("slack", Some(1));
    desk.until_settled();
    desk.source.set("code", png_icon(RED));
    desk.source.hold();
    let bound = Duration::from_millis(200);
    for _ in 0..2 {
        let started = Instant::now();
        assert_eq!(desk.ask_within(&["code"], bound), BTreeMap::from([("code".to_owned(), None)]), "to be asked for again");
        assert!(started.elapsed() >= bound, "the one on its way is waited for");
        assert!(started.elapsed() < bound + Duration::from_secs(5));
    }
    assert_eq!(desk.source.asked().len(), 2, "the second query waits for the same order");
    desk.source.release();
    // The system answered after the query gave up: the next one has the icon.
    desk.until_settled();
    assert_eq!(desk.ask_within(&["code", "slack"], Duration::ZERO).into_values().flatten().count(), 2);
}

/// One application whose icon the system was slow to find, or that had none, kept every icon on
/// the disk from the screen for up to a second and a half at each start.
#[test]
fn regression_a_kept_icon_does_not_wait_for_one_on_its_way() {
    let desk = desk(&["code", "slack"]);
    desk.source.set("slack", png_icon(BLUE));
    desk.icons.capture("slack", Some(1));
    desk.until_settled();
    desk.source.hold();
    let started = Instant::now();
    let answer = desk.ask_within(&["code", "slack"], LONG);
    let waited = started.elapsed();
    desk.source.release();
    assert!(waited < Duration::from_secs(5), "the kept icon came after {waited:?}");
    assert_eq!(answer, BTreeMap::from([("code".to_owned(), None), ("slack".to_owned(), Some(url(&png_icon(BLUE))))]));
    // The one without an icon is left out once the system has said so.
    desk.until_settled();
    assert_eq!(desk.ask_within(&["code", "slack"], LONG).into_keys().collect::<Vec<_>>(), ["slack"]);
}

#[test]
fn calls_that_never_return_take_four_threads_and_no_more() {
    let names: Vec<String> = (0..MAX_WORKERS + 3).map(|i| format!("stuck{i}")).collect();
    let desk = desk(&names.iter().map(String::as_str).collect::<Vec<_>>());
    desk.source.hold();
    for (window, name) in names.iter().enumerate() {
        desk.icons.capture(name, Some(window as u64));
    }
    desk.until_asked(MAX_WORKERS);
    let started = Instant::now();
    let answer = desk.ask_within(&["stuck0", "stuck6"], Duration::from_millis(100));
    assert_eq!(answer, BTreeMap::from([("stuck0".to_owned(), None), ("stuck6".to_owned(), None)]));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(desk.source.asked().len(), MAX_WORKERS);
    assert_eq!(desk.icons.shared.state.lock().workers, MAX_WORKERS);
    desk.source.release();
    desk.until_settled();
    assert_eq!(desk.source.asked().len(), names.len(), "the others had their turn");
}

#[test]
fn a_clear_deletes_every_icon_and_drops_the_one_on_its_way() {
    let desk = desk(&["code", "slack"]);
    desk.source.set("slack", png_icon(BLUE));
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("slack", Some(1));
    desk.until_settled();
    desk.source.hold();
    desk.icons.capture("code", Some(2));
    desk.until_asked(2);
    desk.icons.clear();
    assert!(desk.files().is_empty());
    desk.source.release();
    desk.until_settled();
    assert!(desk.files().is_empty(), "an icon asked for before the clear came back after it");
    // The next take asks again: nothing is kept for it any more.
    desk.icons.capture("code", Some(3));
    desk.until_settled();
    assert_eq!(desk.source.asked().last(), Some(&("code".to_owned(), Some(3))));
    assert_eq!(desk.files().len(), 1);
}

#[test]
fn a_clear_ends_the_queries_that_wait() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    desk.source.hold();
    std::thread::scope(|scope| {
        let query = scope.spawn(|| {
            let started = Instant::now();
            (desk.ask_within(&["code"], LONG), started.elapsed())
        });
        desk.until_asked(1);
        desk.icons.clear();
        let (answer, waited) = query.join().unwrap();
        assert!(answer.is_empty());
        assert!(waited < LONG, "the query waited its whole bound for what was dropped");
    });
    desk.source.release();
    desk.until_settled();
    assert!(desk.files().is_empty());
}

#[test]
fn a_query_that_read_the_history_before_a_clear_asks_for_nothing_after_it() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    let before = desk.icons.shared.state.lock().epoch;
    desk.icons.clear();
    assert!(!desk.icons.look_up(before, &["code".to_owned()]));
    assert!(desk.source.asked().is_empty());
}

#[test]
fn nothing_is_asked_for_or_kept_while_the_history_is_off() {
    let desk = desk(&["code", "slack", "word"]);
    for id in ["code", "slack", "word"] {
        desk.source.set(id, png_icon(RED));
    }
    desk.icons.capture("slack", Some(1));
    desk.until_settled();
    desk.source.hold();
    desk.icons.capture("code", Some(2));
    desk.until_asked(2);
    desk.icons.set_keeping(false);
    // Switched on again before the answer came: it was still asked for before.
    desk.icons.set_keeping(true);
    desk.icons.set_keeping(false);
    desk.source.release();
    desk.until_settled();
    assert_eq!(desk.files().len(), 1, "the icon that came after the switch-off was kept");
    desk.icons.capture("word", Some(3));
    // The entries still there keep the icons they have; the others get none.
    assert_eq!(desk.ask(&["code", "slack", "word"]).into_keys().collect::<Vec<_>>(), ["slack"]);
    assert_eq!(desk.source.asked().len(), 2);
    desk.icons.set_keeping(true);
    assert_eq!(desk.ask(&["code", "slack", "word"]).len(), 3);
}

#[test]
fn nothing_is_asked_for_before_the_core_said_the_history_is_kept() {
    let source = FakeIcons::new();
    let dir = tempfile::tempdir().unwrap();
    let icons = AppIcons::new(dir.path(), source.clone());
    icons.capture("code", Some(1));
    assert_eq!(icons.shared.state.lock().workers, 0);
    assert!(source.asked().is_empty());
    assert_eq!(format!("{icons:?}"), "AppIcons { .. }");
}

#[test]
fn an_answer_that_is_no_icon_leaves_the_application_without_one() {
    struct Odd;
    impl AppIconSource for Odd {
        fn icon(&self, app_id: &str, _window: Option<u64>) -> Result<Option<AppIcon>, String> {
            match app_id {
                "code" => Ok(Some(svg("<html/>"))),
                "slack" => Err("cannot read /home/me/icon.png".into()),
                "word" => panic!("the lookup panicked"),
                _ => Ok(Some(png_icon(RED))),
            }
        }
    }
    let desk = desk(&["code", "slack", "word", "notes"]);
    let icons = AppIcons::new(desk.dir.path(), Arc::new(Odd));
    icons.set_keeping(true);
    let ids: Vec<String> = ["code", "slack", "word", "notes"].map(str::to_owned).into();
    let answer = icons.query_within(&desk.history, &ids, LONG).unwrap();
    assert_eq!(answer.into_keys().collect::<Vec<_>>(), ["notes"]);
    assert_eq!(desk.files().len(), 1);
    // The log names the application only.
    assert_eq!(reason("cannot read /home/me/icon.png"), "(names a file)");
    assert_eq!(reason(r"C:\Users\me"), "(names a file)");
    assert_eq!(reason("access denied"), "access denied");
}

#[test]
fn a_kept_file_that_went_bad_is_deleted_and_looked_up_again() {
    let desk = desk(&["code"]);
    desk.source.set("code", png_icon(RED));
    desk.icons.capture("code", Some(1));
    desk.until_settled();
    std::fs::write(desk.file("code", "png"), b"not an image").unwrap();
    std::fs::write(desk.file("code", "svg"), "<html/>").unwrap();
    desk.source.set("code", png_icon(BLUE));
    assert_eq!(desk.ask(&["code"])["code"], url(&png_icon(BLUE)));
    assert_eq!(desk.files(), [format!("{}.png", hex_name("code"))]);
}

#[test]
fn a_sweep_deletes_the_icons_of_applications_the_history_no_longer_names() {
    let desk = desk(&["code"]);
    for id in ["code", "slack", "word"] {
        desk.source.set(id, png_icon(RED));
        desk.icons.capture(id, Some(1));
    }
    desk.until_settled();
    std::fs::write(desk.file("code", "tmp"), b"half an icon").unwrap();
    std::fs::write(desk.dir.path().join(APP_ICONS_DIR).join("notes.txt"), b"not ours").unwrap();
    // The next run: only 「word」 is in front before the sweep has read the history.
    let next = AppIcons::new(desk.dir.path(), desk.source.clone());
    next.set_keeping(true);
    next.capture("word", Some(1));
    until(|| next.shared.state.lock().workers == 0, "still on its way");
    next.sweep();
    until(|| desk.files().len() == 3, "the icon of an application without an entry is still there");
    let mut left = vec![format!("{}.png", hex_name("code")), format!("{}.png", hex_name("word")), "notes.txt".to_owned()];
    left.sort();
    assert_eq!(desk.files(), left);
}

//! The icons of the applications the history names (docs/dictation.md §18.12): asked of the system
//! while an application is in front of a take, kept on this computer, and answered to the interface
//! for the applications the history has seen.
//!
//! A take only leaves word that its application is in front ([`AppIcons::capture`]): threads of
//! this module ask the system, so a system that is slow, or never answers, holds up neither the
//! take nor the shutdown nor a query beyond [`QUERY_WAIT`]. An icon is asked for at most once per
//! application and run while the application is in front, and at most once by its id alone, for an
//! application the interface shows and nothing is kept for. Two programs can have the same id, so
//! an icon found by the id alone gives way to the one of the application in front.
//!
//! Every order to the system belongs to an epoch. Clearing the history, replacing it, or switching
//! it off, ends the epoch: what comes back afterwards is dropped, so no icon outlives the history it
//! came with.

mod image;
mod store;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use crate::CoreError;
use crate::history::HistoryReader;
use store::IconStore;

pub use image::{MAX_PNG_BYTES, MAX_PNG_SIDE, MAX_SVG_BYTES};
pub use store::APP_ICONS_DIR;

/// The most applications one query answers for; the ones after them are left out.
pub const MAX_QUERY_IDS: usize = 100;
/// The longest a query waits for the system. What is still on its way then is in a later answer.
pub const QUERY_WAIT: Duration = Duration::from_millis(1_500);
/// An icon this old is asked for again when its application is next in front: applications change
/// theirs with an update.
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// How many applications are asked about at the same time. A call that never returns keeps its
/// thread, so this is also how many such calls there can be.
const MAX_WORKERS: usize = 4;

/// The format of an icon's file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconFormat {
    /// A PNG of at most [`MAX_PNG_SIDE`] pixels a side and [`MAX_PNG_BYTES`] bytes.
    Png,
    /// An SVG document of at most [`MAX_SVG_BYTES`] bytes.
    Svg,
}

impl IconFormat {
    /// The media type of the data URL the interface gets.
    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Svg => "image/svg+xml",
        }
    }
}

/// An application's icon as the file an `<img>` draws.
#[derive(Clone, PartialEq, Eq)]
pub struct AppIcon {
    /// What the bytes are.
    pub format: IconFormat,
    /// The file.
    pub bytes: Vec<u8>,
}

impl std::fmt::Debug for AppIcon {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppIcon").field("format", &self.format).field("bytes", &self.bytes.len()).finish()
    }
}

/// Asks the system for an application's icon. The desktop shell plugs in the platform's lookup;
/// a shell without one has no [`AppIcons`] at all.
pub trait AppIconSource: Send + Sync {
    /// The icon of `app_id` (`ForegroundApp::app_id`). `window` is the one the probe reported with
    /// it while the application was in front, `None` to find the application by its id alone.
    /// `Ok(None)`: it has no icon of its own. Blocks, on a thread that waits for nothing else.
    fn icon(&self, app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String>;
}

/// The kept icons and the threads that fetch them. The core and the bridge share one: the core
/// says when an application is in front and what became of the history, the bridge answers the
/// interface.
pub struct AppIcons {
    shared: Arc<Shared>,
}

impl std::fmt::Debug for AppIcons {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppIcons").finish_non_exhaustive()
    }
}

struct Shared {
    source: Arc<dyn AppIconSource>,
    store: IconStore,
    data_dir: PathBuf,
    /// Held for a moment only: never while a file is read or written, or the system is asked.
    state: Mutex<State>,
    /// An order was finished or withdrawn.
    settled: Condvar,
}

#[derive(Default)]
struct State {
    /// The history is kept, and icons with it.
    keeping: bool,
    /// Ends with every clear, every replacement and every switch-off of the history.
    epoch: u64,
    /// The applications asked about while they were in front.
    captured: HashSet<String>,
    /// The applications asked about by their id alone.
    looked_up: HashSet<String>,
    /// The orders of this epoch under way, per application.
    pending: HashMap<String, usize>,
    /// The orders no thread has taken yet.
    queue: VecDeque<Order>,
    workers: usize,
}

struct Order {
    epoch: u64,
    app_id: String,
    window: Option<u64>,
}

/// What an order came to.
enum Found {
    /// The icon was there already: the system was not asked.
    Kept,
    /// The system gave an icon, which is kept now.
    New,
    /// The system gave none, or it came too late.
    Nothing,
}

impl State {
    /// End the epoch: nothing asked for before is waited for or kept.
    fn end_epoch(&mut self) {
        self.epoch += 1;
        self.captured.clear();
        self.looked_up.clear();
        self.pending.clear();
        self.queue.clear();
    }

    /// Queue an order; the ones for an application in front go first, as its window may close.
    fn order(&mut self, app_id: &str, window: Option<u64>) {
        *self.pending.entry(app_id.to_owned()).or_default() += 1;
        let order = Order { epoch: self.epoch, app_id: app_id.to_owned(), window };
        if window.is_some() { self.queue.push_front(order) } else { self.queue.push_back(order) }
    }
}

impl AppIcons {
    /// The icons kept under `data_dir`, and `source` to ask for the others. Nothing is asked for
    /// until the core has said that the history is kept.
    pub fn new(data_dir: &Path, source: Arc<dyn AppIconSource>) -> Arc<Self> {
        Arc::new(Self {
            shared: Arc::new(Shared {
                source,
                store: IconStore::new(data_dir),
                data_dir: data_dir.to_path_buf(),
                state: Mutex::new(State::default()),
                settled: Condvar::new(),
            }),
        })
    }

    /// `app_id` is in front of a take, with `window` where the platform tells. Returns at once.
    pub(crate) fn capture(&self, app_id: &str, window: Option<u64>) {
        {
            let mut state = self.shared.state.lock();
            if !state.keeping {
                return;
            }
            // Without a window there is only the id to go by, as for a query.
            let first = if window.is_some() { state.captured.insert(app_id.to_owned()) } else { state.looked_up.insert(app_id.to_owned()) };
            if !first {
                return;
            }
            state.order(app_id, window);
        }
        self.hire();
    }

    /// Whether the history is kept (docs/dictation.md §4). While it is not, nothing is asked for
    /// and what is on its way is dropped; the icons of the entries still there stay with them.
    pub(crate) fn set_keeping(&self, keeping: bool) {
        let mut state = self.shared.state.lock();
        if state.keeping && !keeping {
            state.end_epoch();
            self.shared.settled.notify_all();
        }
        state.keeping = keeping;
    }

    /// The history was cleared: delete every icon, and drop what is on its way.
    pub(crate) fn clear(&self) {
        self.end_epoch();
        self.shared.store.clear();
    }

    /// Another history took the place of the one before: delete the icons of the applications it
    /// does not name, the ones of this run too, and drop what is on its way.
    pub(crate) fn history_replaced(&self) {
        self.end_epoch();
        self.sweep();
    }

    fn end_epoch(&self) {
        let mut state = self.shared.state.lock();
        state.end_epoch();
        self.shared.settled.notify_all();
    }

    /// Delete, on a thread of its own, the icons of the applications the history no longer names.
    pub(crate) fn sweep(&self) {
        let shared = self.shared.clone();
        if let Err(e) = spawn(move || shared.sweep()) {
            tracing::debug!(error = %e, "the application icons could not be swept");
        }
    }

    /// The icons of `ids` as data URLs, for the ones `history` names an entry of and an icon is
    /// known for: at most [`MAX_QUERY_IDS`] of them. An application nothing is kept for is looked up
    /// by its id, once per run; `None` while that is under way, for the caller to ask again. With an
    /// icon to answer it answers at once, else within [`QUERY_WAIT`]. Blocks: never call it from
    /// async code.
    pub fn query(&self, history: &HistoryReader, ids: &[String]) -> Result<BTreeMap<String, Option<String>>, CoreError> {
        self.query_within(history, ids, QUERY_WAIT)
    }

    fn query_within(&self, history: &HistoryReader, ids: &[String], wait: Duration) -> Result<BTreeMap<String, Option<String>>, CoreError> {
        let deadline = Instant::now() + wait;
        // Read before the history is: a clear in between makes this an order of the epoch before.
        let epoch = self.shared.state.lock().epoch;
        let asked: HashSet<&str> = ids.iter().take(MAX_QUERY_IDS).map(String::as_str).collect();
        let mut icons = BTreeMap::new();
        let mut missing = Vec::new();
        for app_id in history.known_apps(&asked)? {
            match self.shared.store.read(&app_id) {
                Some(icon) => {
                    icons.insert(app_id, Some(image::data_url(&icon)));
                }
                None => missing.push(app_id),
            }
        }
        if missing.is_empty() {
            return Ok(icons);
        }
        if !self.look_up(epoch, &missing) {
            return Ok(icons);
        }
        let on_their_way: HashSet<String> = {
            let mut state = self.shared.state.lock();
            let pending = |state: &State| state.epoch == epoch && missing.iter().any(|id| state.pending.contains_key(id));
            while icons.is_empty() && pending(&state) {
                if self.shared.settled.wait_until(&mut state, deadline).timed_out() {
                    break;
                }
            }
            if pending(&state) { missing.iter().filter(|id| state.pending.contains_key(*id)).cloned().collect() } else { HashSet::new() }
        };
        for app_id in missing {
            if let Some(icon) = self.shared.store.read(&app_id) {
                icons.insert(app_id, Some(image::data_url(&icon)));
            } else if on_their_way.contains(&app_id) {
                icons.insert(app_id, None);
            }
        }
        Ok(icons)
    }

    /// Ask about the applications of `missing` nobody has asked about in this run. `false` when
    /// `epoch` is over: the history that named them is gone.
    fn look_up(&self, epoch: u64, missing: &[String]) -> bool {
        {
            let mut state = self.shared.state.lock();
            if state.epoch != epoch {
                return false;
            }
            for app_id in missing {
                if state.keeping && !state.pending.contains_key(app_id) && state.looked_up.insert(app_id.clone()) {
                    state.order(app_id, None);
                }
            }
        }
        self.hire();
        true
    }

    /// Start a thread for each order that waits, up to [`MAX_WORKERS`].
    fn hire(&self) {
        let wanted = {
            let mut state = self.shared.state.lock();
            let wanted = state.queue.len().min(MAX_WORKERS - state.workers);
            state.workers += wanted;
            wanted
        };
        for _ in 0..wanted {
            let shared = self.shared.clone();
            if let Err(e) = spawn(move || shared.work()) {
                tracing::debug!(error = %e, "no thread to ask for application icons");
                self.shared.dismiss();
            }
        }
    }
}

/// A detached thread: nobody joins it, and the end of the process does not wait for it.
fn spawn(run: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    std::thread::Builder::new().name("app-icons".into()).spawn(run).map(drop)
}

impl Shared {
    /// Carry out the orders until none waits.
    fn work(&self) {
        while let Some(order) = self.take_order() {
            let found = self.fetch(&order);
            self.settle(&order, found);
        }
    }

    fn take_order(&self) -> Option<Order> {
        let mut state = self.state.lock();
        let order = state.queue.pop_front();
        if order.is_none() {
            state.workers -= 1;
        }
        order
    }

    /// A thread could not start. With none left, nobody carries out what waits.
    fn dismiss(&self) {
        let mut state = self.state.lock();
        state.workers -= 1;
        if state.workers == 0 {
            state.queue.clear();
            state.pending.clear();
            self.settled.notify_all();
        }
    }

    /// Ask the system, unless the icon is there already, and keep what it answers.
    fn fetch(&self, order: &Order) -> Found {
        let kept = self.store.age(&order.app_id);
        // The application in front renews an old icon; its id alone is only for one without any.
        if kept.is_some_and(|age| order.window.is_none() || age < MAX_AGE) {
            return Found::Kept;
        }
        let answer = catch_unwind(AssertUnwindSafe(|| self.source.icon(&order.app_id, order.window)));
        let app = order.app_id.as_str();
        let icon = match answer {
            Ok(Ok(Some(icon))) => icon,
            Ok(Ok(None)) => {
                tracing::debug!(app, "the application has no icon");
                return Found::Nothing;
            }
            Ok(Err(e)) => {
                tracing::debug!(app, error = reason(&e), "the application's icon could not be read");
                return Found::Nothing;
            }
            Err(_) => {
                tracing::debug!(app, "asking for the application's icon panicked");
                return Found::Nothing;
            }
        };
        if !image::is_usable(&icon) {
            tracing::debug!(app, format = ?icon.format, bytes = icon.bytes.len(), "the application's icon is not one the interface can draw");
            return Found::Nothing;
        }
        match self.store.write(app, &icon, order.window.is_none(), || self.state.lock().epoch == order.epoch) {
            Ok(true) => Found::New,
            Ok(false) => Found::Nothing,
            Err(e) => {
                tracing::debug!(app, error = %e.kind(), "the application's icon could not be kept");
                Found::Nothing
            }
        }
    }

    /// An order is done: tell the queries that wait for its application.
    fn settle(&self, order: &Order, found: Found) {
        let mut state = self.state.lock();
        if state.epoch != order.epoch {
            return;
        }
        // The one lookup by the id is open again once the application in front gave its icon, and
        // still open when this order asked nobody.
        if matches!(found, Found::Kept) || (matches!(found, Found::New) && order.window.is_some()) {
            state.looked_up.remove(&order.app_id);
        }
        if let Some(count) = state.pending.get_mut(&order.app_id) {
            *count -= 1;
            if *count == 0 {
                state.pending.remove(&order.app_id);
            }
        }
        self.settled.notify_all();
    }

    fn sweep(&self) {
        if self.store.is_empty() {
            return;
        }
        let named = match HistoryReader::new(&self.data_dir).app_ids() {
            Ok(ids) => ids,
            Err(e) => {
                tracing::debug!(error = %e, "the history could not say which applications it names; their icons stay");
                return;
            }
        };
        // An application in front since the history was read is not in it yet.
        self.store.retain(|| {
            let state = self.state.lock();
            named.iter().chain(&state.captured).chain(&state.looked_up).cloned().collect()
        });
    }
}

/// Why the source could not answer, for the log: without a text that names a file of the user's.
fn reason(error: &str) -> &str {
    if error.contains(['/', '\\']) { "(names a file)" } else { error }
}

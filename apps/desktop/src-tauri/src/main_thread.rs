//! Writes down when the main thread stands still during a take (docs/dictation.md §32.5). It runs
//! Voltip's windows and carries everything their pages say and hear, so while it stands the live
//! text of the pill and of the home page stops, and their clocks, which are the pages' own, go on.
//!
//! The watch is a task of its own: what shows the pill waits for the main thread itself, and would
//! only start to measure once the wait is over.

use std::future::Future;
use std::time::Duration;

use tauri::{AppHandle, Runtime};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::sync::oneshot;
use tokio::time::{Instant, MissedTickBehavior};
use voltip_core::ui::UiEvent;
use voltip_core::{DictationPhase, DictationStatus};
use voltip_tauri_bridge::Bridge;

/// How often a running take asks the main thread for a sign.
const EVERY: Duration = Duration::from_millis(250);
/// How long it may take to answer before that is worth a line in the log.
const STANDS_STILL: Duration = Duration::from_millis(500);

/// What the log says of one standstill.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Told {
    /// It has not answered for [`STANDS_STILL`].
    Stands,
    /// It answered after all, this long after it was asked.
    Answers(Duration),
}

/// Whether something of a take is on its way to the pages.
const fn runs(status: &DictationStatus) -> bool {
    matches!(status.phase, DictationPhase::Listening { .. } | DictationPhase::Processing { .. })
}

/// Watch the main thread for as long as the bridge lives, while a take runs.
pub fn follow_takes<R: Runtime>(app: AppHandle<R>, bridge: Bridge) {
    let events = bridge.events();
    let ask = move || {
        let (answer, answered) = oneshot::channel();
        // Dropped unanswered when the app is on its way out.
        let _ = app.run_on_main_thread(move || {
            let _ = answer.send(());
        });
        async move {
            let _ = answered.await;
        }
    };
    let tell = |told| match told {
        Told::Stands => tracing::warn!("the main thread does not answer"),
        Told::Answers(waited) => tracing::warn!(waited_ms = waited.as_millis(), "the main thread answers again"),
    };
    tauri::async_runtime::spawn(async move { watch(events, || runs(&bridge.state().dictation), ask, tell).await });
}

/// The watch: one question at a time, so a standstill is told once however long it lasts.
async fn watch<A: Future<Output = ()>>(mut events: broadcast::Receiver<UiEvent>, runs_now: impl Fn() -> bool, ask: impl Fn() -> A, tell: impl Fn(Told)) {
    let mut running = false;
    let mut due = tokio::time::interval(EVERY);
    due.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(UiEvent::Dictation(status)) => running = runs(&status),
                Ok(_) => {}
                Err(RecvError::Lagged(_)) => running = runs_now(),
                Err(RecvError::Closed) => break,
            },
            _ = due.tick(), if running => answer(&ask, &tell).await,
        }
    }
}

/// Ask once, and tell when the answer takes too long.
async fn answer<A: Future<Output = ()>>(ask: &impl Fn() -> A, tell: &impl Fn(Told)) {
    let asked = Instant::now();
    let mut answered = std::pin::pin!(ask());
    if tokio::time::timeout(STANDS_STILL, &mut answered).await.is_err() {
        tell(Told::Stands);
        answered.await;
        tell(Told::Answers(asked.elapsed()));
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::ops::Range;

    use voltip_core::ProcessingStage;

    use super::*;

    /// A main thread that answers at once, but for the times it stands still.
    struct MainThread {
        /// From when to when, after the start.
        stands: Vec<Range<Duration>>,
        asked: Cell<u32>,
    }

    impl MainThread {
        fn standing(stands: &[(u64, u64)]) -> Self {
            let stands = stands.iter().map(|(from, to)| Duration::from_millis(*from)..Duration::from_millis(*to)).collect();
            Self { stands, asked: Cell::new(0) }
        }

        fn ask(&self, since: Instant) -> impl Future<Output = ()> + use<> {
            self.asked.set(self.asked.get() + 1);
            let now = since.elapsed();
            let until = self.stands.iter().find(|stand| stand.contains(&now)).map_or(now, |stand| stand.end);
            tokio::time::sleep(until - now)
        }
    }

    fn at(phase: DictationPhase) -> UiEvent {
        UiEvent::Dictation(DictationStatus { phase, ..DictationStatus::default() })
    }

    fn listening() -> UiEvent {
        at(DictationPhase::Listening { started_at: 0, locked: false, ready: true, live: None })
    }

    /// Runs the watch over `main` for `ms`, the events of `script` at their times; what was told,
    /// and when.
    async fn watched(main: &MainThread, script: Vec<(u64, UiEvent)>, ms: u64) -> Vec<(u64, Told)> {
        let (events, heard) = broadcast::channel(4);
        let since = Instant::now();
        let told = RefCell::new(Vec::new());
        let says = async {
            for (when, event) in script {
                tokio::time::sleep_until(since + Duration::from_millis(when)).await;
                assert!(events.send(event).is_ok(), "the watch listens");
            }
            tokio::time::sleep_until(since + Duration::from_millis(ms)).await;
            drop(events);
        };
        let watching = watch(heard, || true, || main.ask(since), |t| told.borrow_mut().push((since.elapsed().as_millis() as u64, t)));
        tokio::join!(watching, says);
        told.into_inner()
    }

    /// 2026-12-26 12:29 on Windows: the pill was up 0.1 s after the key, its page and the home page
    /// had no text for the next 15 s, and the log had no line about the main thread: only the
    /// requests that placed the pill were timed, and none was made in between.
    #[tokio::test(start_paused = true)]
    async fn regression_a_standstill_between_two_steps_of_the_pill_is_told() {
        let main = MainThread::standing(&[(110, 15_870)]);
        let told = watched(&main, vec![(100, listening())], 20_000).await;
        // Asked at 100 ms and again at 350 ms.
        assert_eq!(told, [(850, Told::Stands), (15_870, Told::Answers(Duration::from_millis(15_520)))]);
    }

    /// The log names a standstill of the main thread once, with the whole wait in it, however long
    /// it lasts and whatever the take tells meanwhile, and names the next one again.
    #[tokio::test(start_paused = true)]
    async fn a_long_wait_for_the_main_thread_is_told_once() {
        let short = MainThread::standing(&[(1_000, 1_499)]);
        assert_eq!(watched(&short, vec![(0, listening())], 3_000).await, [], "short enough");
        let main = MainThread::standing(&[(1_000, 7_000), (8_000, 8_510)]);
        // More events than the channel holds: the watch reads the state once it can.
        let script = std::iter::once((0, listening())).chain((0..8).map(|n| (2_000 + 100 * n, listening()))).collect();
        let told: Vec<_> = watched(&main, script, 10_000).await.into_iter().map(|(_, told)| told).collect();
        assert_eq!(told, [Told::Stands, Told::Answers(Duration::from_secs(6)), Told::Stands, Told::Answers(Duration::from_millis(510)),]);
    }

    /// Nothing asks the main thread for anything between takes.
    #[tokio::test(start_paused = true)]
    async fn the_main_thread_is_asked_only_while_a_take_runs() {
        let main = MainThread::standing(&[(3_000, 9_000)]);
        assert_eq!(watched(&main, vec![(0, at(DictationPhase::Idle))], 2_000).await, []);
        assert_eq!(main.asked.get(), 0);
        let processing = DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: 0, stage_started_at: 0, preview: None };
        let script = vec![(0, listening()), (600, at(processing)), (1_100, at(DictationPhase::Idle))];
        assert_eq!(watched(&main, script, 10_000).await, []);
        assert_eq!(main.asked.get(), 5, "at 0, 250, 500, 750 and 1000 ms");
    }
}

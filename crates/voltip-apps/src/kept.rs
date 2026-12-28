//! A list of the system's that takes a while to read, kept for the lookups after the first
//! ([`Kept`]).

use std::sync::Arc;
use std::time::SystemTime;

use parking_lot::Mutex;

/// The entries, and when they were read.
type List<T> = (SystemTime, Arc<Vec<T>>);

/// The list. Reading it holds up the other lookups, which need it as well. Looking through it does
/// not: a lookup asks whether a file is there, and a drive on the network can take a minute to say
/// that it is not.
pub struct Kept<T>(Mutex<Option<List<T>>>);

impl<T> Default for Kept<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> Kept<T> {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    /// What `find` finds in the list. `read` reads it the first time, and again when nothing is
    /// found in it and it is `outdated` by the time it was read. A `read` that fails is tried again
    /// by the next lookup.
    pub fn find<F>(&self, read: impl Fn() -> Option<Vec<T>>, find: impl Fn(&[T]) -> Option<F>, outdated: impl Fn(SystemTime) -> bool) -> Option<F> {
        let (at, entries) = self.list(None, &read)?;
        let found = find(&entries);
        if found.is_some() || !outdated(at) {
            return found;
        }
        find(&self.list(Some(&entries), &read)?.1)
    }

    /// The list, read when there is none, or none but the `outdated` one: another lookup may have
    /// read it since.
    fn list(&self, outdated: Option<&Arc<Vec<T>>>, read: impl Fn() -> Option<Vec<T>>) -> Option<List<T>> {
        let mut list = self.0.lock();
        if let Some(list) = list.as_ref().filter(|(_, entries)| outdated.is_none_or(|outdated| !Arc::ptr_eq(outdated, entries))) {
            return Some((list.0, list.1.clone()));
        }
        let now = SystemTime::now();
        let entries = Arc::new(read()?);
        *list = Some((now, entries.clone()));
        Some((now, entries))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use std::cell::Cell;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Barrier, mpsc};
    use std::time::Duration;

    use super::*;

    const LONG: Duration = Duration::from_secs(30);

    fn not_read() -> Option<Vec<i32>> {
        panic!("read again")
    }

    #[test]
    fn a_list_is_read_once_and_again_when_it_is_outdated_and_has_nothing() {
        let (list, reads) = (Kept::new(), Cell::new(0));
        let read = || {
            reads.set(reads.get() + 1);
            Some(vec![reads.get()])
        };
        let has = |wanted: i32| move |entries: &[i32]| entries.contains(&wanted).then_some(wanted);
        assert_eq!(list.find(read, has(1), |_| true), Some(1));
        assert_eq!(list.find(read, has(1), |_| true), Some(1), "found: its age is no matter");
        assert_eq!(list.find(read, has(2), |_| false), None);
        assert_eq!(reads.get(), 1);
        assert_eq!(list.find(read, has(2), |_| true), Some(2));
        assert_eq!(reads.get(), 2);
        assert_eq!(list.find(|| None, has(3), |_| true), None, "a list that cannot be read");
        assert_eq!(list.find(not_read, has(2), |_| false), Some(2), "leaves the one there is");
        let empty = Kept::new();
        assert_eq!(empty.find(|| None, has(1), |_| false), None);
        assert_eq!(empty.find(|| Some(vec![1]), has(1), |_| false), Some(1), "and is tried again");
    }

    /// A program in the Start menu can be on a server that is switched off: asking whether its file
    /// is there takes tens of seconds, and every other icon used to wait for it.
    #[test]
    fn regression_a_lookup_that_waits_for_a_drive_holds_up_no_other() {
        let list = Kept::new();
        list.find(|| Some(vec![7]), |_| None::<i32>, |_| false);
        let ((entered, inside), (release, held), (tell, answer)) = (mpsc::channel(), mpsc::channel::<()>(), mpsc::channel());
        let find_slowly = move |_: &[i32]| {
            entered.send(()).unwrap();
            let _ = held.recv_timeout(LONG);
            None::<i32>
        };
        std::thread::scope(|threads| {
            let list = &list;
            threads.spawn(move || list.find(not_read, find_slowly, |_| false));
            inside.recv_timeout(LONG).unwrap();
            threads.spawn(move || tell.send(list.find(not_read, |entries| entries.first().copied(), |_| false)));
            let found = answer.recv_timeout(Duration::from_secs(5));
            release.send(()).unwrap();
            assert_eq!(found, Ok(Some(7)));
        });
    }

    #[test]
    fn lookups_that_find_the_list_outdated_at_once_read_it_once() {
        const LOOKUPS: usize = 4;
        let (list, reads, together) = (Kept::new(), AtomicUsize::new(0), Barrier::new(LOOKUPS));
        list.find(|| Some(vec![1]), |_| None::<i32>, |_| false);
        std::thread::scope(|threads| {
            for _ in 0..LOOKUPS {
                threads.spawn(|| {
                    together.wait();
                    let read = || {
                        reads.fetch_add(1, Ordering::SeqCst);
                        Some(vec![2])
                    };
                    assert_eq!(list.find(read, |entries| entries.iter().copied().find(|entry| *entry == 2), |_| true), Some(2));
                });
            }
        });
        assert_eq!(reads.load(Ordering::SeqCst), 1);
    }
}

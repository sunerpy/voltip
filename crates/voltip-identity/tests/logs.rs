#![allow(clippy::unwrap_used, clippy::expect_used)]
//! A line about a keychain item names the entry and what went wrong, never the item's account: it
//! begins with the name of the computer's user. Every line of the process is captured with this
//! crate at its most detailed level, over a keychain that removes and rewrites nothing. The errors do
//! not name it either: whoever gets one logs it. Its own test binary: the subscriber is the process's.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use voltip_identity::{Ask, IdentityError, Keychain, PerBuildStore, Read, SIGNED_ACCOUNT_SUFFIX, SecretStore as _, Stored};
use zeroize::Zeroizing;

/// The name of the computer's user.
const USER: &str = "zq7user";
const SERVICE: &str = "dev.voltip.desktop";
const ENTRY: &str = "voltip.provider.x.llm";

/// Every log line of the process.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    /// The lines since the last call, none of which names the user.
    fn take(&self) -> String {
        let log = String::from_utf8(std::mem::take(&mut *self.0.lock().unwrap())).unwrap();
        assert!(!log.contains(USER), "the user's name is in the log:\n{log}");
        log
    }
}

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Captured {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// The items by service and account.
type Items = BTreeMap<(String, String), Vec<u8>>;

/// A keychain whose items stay when they are removed, and which says so as the login keychain does.
#[derive(Clone, Default)]
struct Stuck {
    items: Arc<Mutex<Items>>,
    /// Writes left before the keychain refuses them.
    writes: Arc<Mutex<usize>>,
    /// Reading an item would need the user's permission.
    locked: bool,
}

impl Keychain for Stuck {
    fn items(&self, service: &str) -> Result<Vec<Stored>, IdentityError> {
        let items = self.items.lock().unwrap();
        Ok(items.keys().filter(|(s, _)| s == service).map(|(_, account)| Stored { account: account.clone(), created: String::new() }).collect())
    }

    fn read(&self, service: &str, account: &str, _ask: Ask) -> Result<Read, IdentityError> {
        if self.locked {
            return Ok(Read::WouldAsk);
        }
        let items = self.items.lock().unwrap();
        Ok(items.get(&(service.to_owned(), account.to_owned())).map_or(Read::Missing, |value| Read::Found(Zeroizing::new(value.clone()))))
    }

    fn write(&self, service: &str, account: &str, value: &[u8]) -> Result<(), IdentityError> {
        let mut writes = self.writes.lock().unwrap();
        if *writes == 0 {
            return Err(IdentityError::StoreUnavailable("the keychain is locked".into()));
        }
        *writes -= 1;
        self.items.lock().unwrap().insert((service.to_owned(), account.to_owned()), value.to_vec());
        Ok(())
    }

    fn remove(&self, service: &str, account: &str) -> Result<(), IdentityError> {
        if self.items.lock().unwrap().contains_key(&(service.to_owned(), account.to_owned())) {
            return Err(IdentityError::StoreUnavailable(format!("the keychain item {service} could not be removed")));
        }
        Ok(())
    }
}

/// `log` has a line with `message` and `facts`.
fn has(log: &str, message: &str, facts: &[&str]) {
    let line = log.lines().find(|line| line.contains(message)).unwrap_or_else(|| panic!("no line with {message:?}:\n{log}"));
    for fact in facts {
        assert!(line.contains(fact), "{fact:?} is missing:\n{line}");
    }
}

#[test]
fn the_logs_do_not_name_the_computers_user() {
    let captured = Captured::default();
    let filter = tracing_subscriber::EnvFilter::new("warn,voltip_identity=trace");
    tracing_subscriber::fmt().with_env_filter(filter).with_writer(captured.clone()).with_ansi(false).try_init().unwrap();
    let item = format!("the keychain item {SERVICE}/{ENTRY} could not be removed");

    // The item of a build before this one is read, moved over, and stays where it was.
    let keychain = Stuck::default();
    *keychain.writes.lock().unwrap() = 2;
    keychain.write(&format!("{SERVICE}/{ENTRY}"), &format!("{USER}{SIGNED_ACCOUNT_SUFFIX}.aaaa"), b"key").unwrap();
    let store = PerBuildStore::new(keychain.clone(), SERVICE, USER, "bbbb", Vec::new());
    assert_eq!(store.get(ENTRY).unwrap().unwrap().as_slice(), b"key");
    let log = captured.take();
    has(&log, "the older keychain item could not be removed", &[&item]);
    has(&log, "keychain item moved to one this build owns", &[]);
    has(&log, "an older keychain item could not be removed", &["entry=\"voltip.provider.x.llm\"", &item]);

    // A hand-over that fails and cannot be taken back.
    let keychain = Stuck::default();
    *keychain.writes.lock().unwrap() = 1;
    let store = PerBuildStore::new(keychain, SERVICE, USER, "cccc", Vec::new());
    let handed = vec![(ENTRY.to_owned(), Some(Zeroizing::new(b"key".to_vec()))), ("voltip.identity.meta".to_owned(), Some(Zeroizing::new(b"{}".to_vec())))];
    store.persist_handoff(&handed).unwrap_err();
    has(&captured.take(), "staged keychain rollback failed", &["entry=\"voltip.provider.x.llm\"", &item]);

    // Removing a key that stays: whoever asked is told which item.
    let keychain = Stuck::default();
    *keychain.writes.lock().unwrap() = 1;
    let store = PerBuildStore::new(keychain, SERVICE, USER, "dddd", Vec::new());
    store.set(ENTRY, b"key").unwrap();
    let refused = store.delete(ENTRY).unwrap_err().to_string();
    assert!(refused.contains(&item) && !refused.contains(USER), "{refused}");

    // The keychain is locked.
    let store = PerBuildStore::new(Stuck { locked: true, ..Stuck::default() }, SERVICE, USER, "eeee", Vec::new());
    let refused = store.get(ENTRY).unwrap_err().to_string();
    assert!(refused.contains(&format!("{SERVICE}/{ENTRY} needs the user's permission")) && !refused.contains(USER), "{refused}");
    captured.take();
}

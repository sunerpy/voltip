//! The log's files: `voltip-2026-12-24.log`, then `voltip-2026-12-24.2.log` once the day's first part
//! is full. Parts are only ever added and removed, never renamed: a file somebody has open on
//! Windows cannot be renamed.

use std::fs::{File, OpenOptions};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};

use chrono::{Days, NaiveDate};

/// A day's file goes on in a further part once it is this large.
pub const PART_BYTES: u64 = 1024 * 1024;
/// All files together; the oldest go first.
pub const KEEP_BYTES: u64 = 8 * 1024 * 1024;
/// How many days a file is kept, today's among them.
pub const KEEP_DAYS: u64 = 14;

const STEM: &str = "voltip-";
const ENDING: &str = ".log";
const DAY: &str = "%Y-%m-%d";

/// One file by its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Part {
    day: NaiveDate,
    /// 1 for the day's first file, which carries no number.
    number: u32,
}

impl Part {
    fn name(self) -> String {
        let day = self.day.format(DAY);
        if self.number == 1 { format!("{STEM}{day}{ENDING}") } else { format!("{STEM}{day}.{}{ENDING}", self.number) }
    }

    fn of(name: &str) -> Option<Self> {
        let name = name.strip_prefix(STEM)?.strip_suffix(ENDING)?;
        let (day, number) = match name.split_once('.') {
            None => (name, 1),
            Some((day, number)) => (day, number.parse().ok().filter(|n| *n > 1)?),
        };
        Some(Self { day: NaiveDate::parse_from_str(day, DAY).ok()?, number })
    }
}

/// The log's files in `dir`, oldest first; anything else in there is not the log's. The size is
/// asked of the file: on Windows the folder's listing has the one of when it was last closed, and
/// the day's file is open.
fn parts(dir: &Path) -> Vec<(Part, PathBuf, u64)> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut parts: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let part = Part::of(entry.file_name().to_str()?)?;
            let path = entry.path();
            let size = std::fs::metadata(&path).ok().filter(std::fs::Metadata::is_file)?.len();
            Some((part, path, size))
        })
        .collect();
    parts.sort_unstable_by_key(|(part, ..)| *part);
    parts
}

/// The end of the log, at most `limit` bytes, from the start of a line.
pub(crate) fn end_of(dir: &Path, limit: u64) -> String {
    let mut left = limit;
    let mut pieces: Vec<Vec<u8>> = Vec::new();
    let mut cut = false;
    for (_, path, size) in parts(dir).into_iter().rev() {
        let take = size.min(left);
        let mut piece = Vec::new();
        let read = File::open(&path).and_then(|mut file| {
            file.seek(SeekFrom::Start(size - take))?;
            file.take(take).read_to_end(&mut piece)
        });
        if read.is_err() {
            continue;
        }
        pieces.push(piece);
        left -= take;
        cut = take < size;
        if left == 0 || cut {
            break;
        }
    }
    let bytes: Vec<u8> = pieces.into_iter().rev().flatten().collect();
    let text = String::from_utf8_lossy(&bytes);
    let whole = if cut { text.split_once('\n').map_or("", |(_, rest)| rest) } else { &text };
    whole.to_owned()
}

/// The files as one writer sees them.
pub(crate) struct Files {
    dir: PathBuf,
    /// The first line of every file: which version on which system wrote it.
    about: String,
    open: Option<Open>,
}

struct Open {
    part: Part,
    file: File,
    size: u64,
}

impl Files {
    pub(crate) fn new(dir: PathBuf, about: String) -> Self {
        Self { dir, about, open: None }
    }

    /// Append `line`, a whole line without its end, written on `day`.
    pub(crate) fn write(&mut self, day: NaiveDate, line: &str) -> io::Result<()> {
        let written = self.part_for(day).and_then(|open| {
            open.file.write_all(format!("{line}\n").as_bytes())?;
            open.size += line.len() as u64 + 1;
            Ok(())
        });
        if written.is_err() {
            // The folder went, or the disk is full: the next line tries afresh.
            self.open = None;
        }
        written
    }

    fn part_for(&mut self, day: NaiveDate) -> io::Result<&mut Open> {
        // A file the user deleted takes lines as before, where nobody finds them.
        let here = |open: &Open| self.dir.join(open.part.name()).exists();
        let current = self.open.take().filter(|open| open.part.day == day && open.size < PART_BYTES && here(open));
        let open = match current {
            Some(open) => open,
            None => self.next_part(day)?,
        };
        Ok(self.open.insert(open))
    }

    /// The day's last part while there is room in it, else a new one; what is too old or too much
    /// goes at the same time.
    fn next_part(&self, day: NaiveDate) -> io::Result<Open> {
        std::fs::create_dir_all(&self.dir)?;
        let last = parts(&self.dir).into_iter().rfind(|(part, ..)| part.day == day);
        let part = match last {
            Some((part, _, size)) if size < PART_BYTES => part,
            Some((part, ..)) => Part { number: part.number + 1, ..part },
            None => Part { day, number: 1 },
        };
        let path = self.dir.join(part.name());
        let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
        let mut size = file.metadata()?.len();
        let begin = match size {
            0 => format!("{}\n", self.about),
            _ if ends_a_line(&path) => String::new(),
            // The disk was full, or the power went, in the middle of a line.
            _ => "\n".to_owned(),
        };
        file.write_all(begin.as_bytes())?;
        size += begin.len() as u64;
        tidy(&self.dir, part);
        Ok(Open { part, file, size })
    }
}

fn ends_a_line(path: &Path) -> bool {
    let last = File::open(path).and_then(|mut file| {
        let mut last = [0];
        file.seek(SeekFrom::End(-1))?;
        file.read_exact(&mut last)?;
        Ok(last)
    });
    last.is_ok_and(|last| last == *b"\n")
}

/// Remove the files older than [`KEEP_DAYS`] and those a clock that ran ahead left (a day ahead is
/// a journey across time zones), then the oldest ones until what stays fits [`KEEP_BYTES`] with a
/// full `current` part; `current` always stays.
fn tidy(dir: &Path, current: Part) {
    let first = current.day.checked_sub_days(Days::new(KEEP_DAYS - 1)).unwrap_or(current.day);
    let last = current.day.checked_add_days(Days::new(1)).unwrap_or(current.day);
    let others: Vec<_> = parts(dir).into_iter().filter(|(part, ..)| *part != current).collect();
    let mut total = PART_BYTES + others.iter().map(|(.., size)| size).sum::<u64>();
    for (part, path, size) in others {
        let kept = (first..=last).contains(&part.day) && total <= KEEP_BYTES;
        if !kept && std::fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        NaiveDate::parse_from_str(text, DAY).unwrap()
    }

    fn names(dir: &Path) -> Vec<String> {
        parts(dir).into_iter().map(|(part, ..)| part.name()).collect()
    }

    #[test]
    fn a_day_has_its_file_and_every_file_says_what_wrote_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = Files::new(dir.path().join("logs"), "Voltip 1.0".into());
        files.write(day("2026-12-24"), "one").unwrap();
        files.write(day("2026-12-24"), "two").unwrap();
        files.write(day("2026-12-25"), "three").unwrap();
        // A second start on the same day goes on in the same file.
        Files::new(dir.path().join("logs"), "Voltip 1.1".into()).write(day("2026-12-25"), "four").unwrap();
        let read = |name: &str| std::fs::read_to_string(dir.path().join("logs").join(name)).unwrap();
        assert_eq!(read("voltip-2026-12-24.log"), "Voltip 1.0\none\ntwo\n");
        assert_eq!(read("voltip-2026-12-25.log"), "Voltip 1.0\nthree\nfour\n");
    }

    /// The listing of a folder on Windows gives a file the size it had when it was last closed, and
    /// the day's file stays open: what happened last is what feedback is about.
    #[test]
    fn regression_the_end_is_whole_while_the_file_is_open() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = Files::new(dir.path().to_owned(), "about".into());
        for n in 1..=50 {
            files.write(day("2026-12-24"), &format!("line {n}")).unwrap();
            assert!(end_of(dir.path(), 1024 * 1024).ends_with(&format!("line {n}\n")), "line {n} is missing");
        }
    }

    #[test]
    fn a_full_part_is_followed_by_another_and_the_oldest_go_when_there_is_too_much() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = Files::new(dir.path().to_owned(), "about".into());
        let line = "x".repeat(4095);
        for _ in 0..(PART_BYTES / 4096) * 10 {
            files.write(day("2026-12-24"), &line).unwrap();
        }
        let total: u64 = parts(dir.path()).iter().map(|(.., size)| size).sum();
        assert!(total <= KEEP_BYTES + 4096, "{total}");
        let left = names(dir.path());
        assert!(!left.contains(&"voltip-2026-12-24.log".to_owned()), "{left:?}");
        assert!(left.contains(&"voltip-2026-12-24.10.log".to_owned()), "{left:?}");
    }

    #[test]
    fn files_go_after_two_weeks_and_nothing_else_in_the_folder_does() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["voltip-2026-12-10.log", "voltip-2026-12-11.log", "voltip-2026-12-11.2.log", "voltip-notes.log", "mine.txt"] {
            std::fs::write(dir.path().join(name), "old\n").unwrap();
        }
        Files::new(dir.path().to_owned(), "about".into()).write(day("2026-12-24"), "new").unwrap();
        assert_eq!(names(dir.path()), ["voltip-2026-12-11.log", "voltip-2026-12-11.2.log", "voltip-2026-12-24.log"]);
        assert!(dir.path().join("mine.txt").exists() && dir.path().join("voltip-notes.log").exists());
    }

    /// A file from a clock that ran ahead would be the end of the log until its day came.
    #[test]
    fn files_of_days_to_come_go_except_tomorrows() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["voltip-2026-12-25.log", "voltip-2027-06-01.log"] {
            std::fs::write(dir.path().join(name), "ahead\n").unwrap();
        }
        Files::new(dir.path().to_owned(), "about".into()).write(day("2026-12-24"), "new").unwrap();
        assert_eq!(names(dir.path()), ["voltip-2026-12-24.log", "voltip-2026-12-25.log"]);
    }

    #[test]
    fn a_line_cut_short_does_not_swallow_the_next() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("voltip-2026-12-24.log");
        std::fs::write(&path, "about\n2026-12-24T08:00 cut sh").unwrap();
        let mut files = Files::new(dir.path().to_owned(), "about".into());
        files.write(day("2026-12-24"), "next").unwrap();
        files.write(day("2026-12-24"), "after").unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "about\n2026-12-24T08:00 cut sh\nnext\nafter\n");
    }

    #[test]
    fn the_end_starts_at_a_line_and_runs_over_the_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("voltip-2026-12-23.log"), "第一行\n第二行\n").unwrap();
        std::fs::write(dir.path().join("voltip-2026-12-24.log"), "third\nfourth\n").unwrap();
        assert_eq!(end_of(dir.path(), 1000), "第一行\n第二行\nthird\nfourth\n");
        // 13 bytes of the newer file, and part of a line of the older one.
        assert_eq!(end_of(dir.path(), 13 + 14), "第二行\nthird\nfourth\n");
        assert_eq!(end_of(dir.path(), 10), "fourth\n");
        assert_eq!(end_of(&dir.path().join("nothing"), 10), "");
    }

    /// The user can delete the file, or the folder, while the app writes it.
    #[test]
    fn what_was_deleted_is_made_again_for_the_next_line() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        let mut files = Files::new(logs.clone(), "about".into());
        let path = logs.join("voltip-2026-12-24.log");
        files.write(day("2026-12-24"), "one").unwrap();
        std::fs::remove_file(&path).unwrap();
        files.write(day("2026-12-24"), "two").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "about\ntwo\n");
        #[cfg(unix)]
        {
            std::fs::remove_dir_all(&logs).unwrap();
            files.write(day("2026-12-24"), "three").unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "about\nthree\n");
        }
    }
}

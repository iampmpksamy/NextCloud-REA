//! Changes on the disk. Nothing is ever overwritten, and nothing is deleted: it goes to the trash of this folder.

use rustix::fs::{renameat_with, RenameFlags, CWD};
use rustix::io::Errno;
use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// A place in the program where a test can end it, as a power cut would.
pub fn point(_name: &str) {
    #[cfg(feature = "faults")]
    {
        use std::sync::atomic::{AtomicU32, Ordering};
        static SEEN: AtomicU32 = AtomicU32::new(0);
        if let Ok(wanted) = std::env::var("DAINAS_SYNC_FAULT") {
            let (name, times) = wanted.split_once(':').unwrap_or((&wanted, "1"));
            if name == _name
                && SEEN.fetch_add(1, Ordering::SeqCst) + 1 == times.parse().unwrap_or(1)
            {
                eprintln!("fault: {_name}");
                std::process::abort();
            }
        }
    }
}

/// A new name in a folder survives a power cut only after this.
pub fn sync_folder(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

fn sync_both(from: &Path, to: &Path) -> io::Result<()> {
    let (a, b) = (from.parent(), to.parent());
    if let Some(b) = b {
        sync_folder(b)?;
    }
    match a {
        Some(a) if Some(a) != b => sync_folder(a),
        _ => Ok(()),
    }
}

/// Never over something that is there: then `AlreadyExists`.
pub fn move_to(from: &Path, to: &Path) -> io::Result<()> {
    match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
        Ok(()) => {}
        // A file system that does not know this
        Err(Errno::INVAL | Errno::NOSYS | Errno::NOTSUP) => {
            if fs::symlink_metadata(to).is_ok() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            fs::rename(from, to)?;
        }
        Err(e) => return Err(e.into()),
    }
    sync_both(from, to)
}

/// Both change places in one step, so that the file is never missing. False: this disk cannot do that.
pub fn exchange(a: &Path, b: &Path) -> io::Result<bool> {
    match renameat_with(CWD, a, CWD, b, RenameFlags::EXCHANGE) {
        Ok(()) => sync_both(a, b).map(|()| true),
        Err(Errno::INVAL | Errno::NOSYS | Errno::NOTSUP) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub fn free_space(path: &Path) -> io::Result<u64> {
    let s = rustix::fs::statvfs(path)?;
    Ok(s.f_bavail.saturating_mul(s.f_frsize))
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// Year, month, day, hour, minute, second in UTC.
fn parts(seconds: i64) -> (i64, u32, u32, u32, u32, u32) {
    let (days, rest) = (
        seconds.div_euclid(86_400),
        seconds.rem_euclid(86_400) as u32,
    );
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day, rest / 3600, rest / 60 % 60, rest % 60)
}

/// For names of files: 2026-12-27 103000
pub fn day_and_time(millis: i64) -> String {
    let (y, m, d, h, min, s) = parts(millis.div_euclid(1000));
    format!("{y:04}-{m:02}-{d:02} {h:02}{min:02}{s:02}")
}

/// For the server: 2026-12-27T10:30:00.000Z
pub fn iso(millis: i64) -> String {
    let (y, m, d, h, min, s) = parts(millis.div_euclid(1000));
    format!(
        "{y:04}-{m:02}-{d:02}T{h:02}:{min:02}:{s:02}.{:03}Z",
        millis.rem_euclid(1000)
    )
}

/// Milliseconds, from what `iso` writes and the server sends.
pub fn from_iso(text: &str) -> Option<i64> {
    let n = |a: usize, b: usize| text.get(a..b)?.parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (h, min, s) = (n(11, 13)?, n(14, 16)?, n(17, 19)?);
    let millis = if text.get(19..20) == Some(".") {
        n(20, 23)?
    } else {
        0
    };
    if !text.ends_with('Z') || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some((days * 86_400 + h * 3600 + min * 60 + s) * 1000 + millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_go_there_and_back() {
        for text in [
            "1970-01-01T00:00:00.000Z",
            "2000-02-29T23:59:59.999Z",
            "2026-12-27T10:30:00.123Z",
            "1601-01-01T00:00:00.000Z",
            "2100-03-01T00:00:00.000Z",
        ] {
            assert_eq!(iso(from_iso(text).unwrap()), text);
        }
        assert_eq!(from_iso("yesterday"), None);
        assert_eq!(day_and_time(1_798_367_400_000), "2026-12-27 103000");
    }

    #[test]
    fn nothing_is_overwritten() {
        let dir = std::env::temp_dir().join(format!("dainas-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let (a, b) = (dir.join("a"), dir.join("b"));
        fs::write(&a, "a").unwrap();
        fs::write(&b, "b").unwrap();
        assert_eq!(
            move_to(&a, &b).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&b).unwrap(), b"b");
        if exchange(&a, &b).unwrap() {
            assert_eq!(fs::read(&b).unwrap(), b"a");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}

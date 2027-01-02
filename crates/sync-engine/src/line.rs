//! How much of the line to the server may be used. One for all folders of a program.

use std::io::{self, Read};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Files above this size wait while the line costs money.
pub const LARGE: u64 = 10_000_000;
/// Less than this would run into the patience of servers and of what stands before them.
pub const SLOWEST: u64 = 50_000;
/// So much goes out at once, and then it rests.
const SIP: usize = 8 * 1024;

#[derive(Default)]
pub struct Line {
    /// Bytes in a second. 0: as fast as it goes.
    limit: AtomicU64,
    large_files_wait: AtomicBool,
    /// When the line is free again for whoever wants to send next.
    free: Mutex<Option<Instant>>,
}

impl Line {
    pub fn set_limit(&self, bytes_per_second: Option<u64>) {
        let limit = bytes_per_second.map_or(0, |b| b.max(SLOWEST));
        self.limit.store(limit, Ordering::SeqCst);
    }

    /// True: it was different before.
    pub fn let_large_files_wait(&self, wait: bool) -> bool {
        self.large_files_wait.swap(wait, Ordering::SeqCst) != wait
    }

    pub fn has_to_wait(&self, size: u64) -> bool {
        size > LARGE && self.large_files_wait.load(Ordering::SeqCst)
    }

    /// No more than some seconds take, so that a request does not last too long.
    pub fn piece(&self, most: u64) -> u64 {
        match self.limit.load(Ordering::SeqCst) {
            0 => most,
            limit => most.min(limit * 10),
        }
    }

    /// Reads slowly if there is a limit, and not any more once `halt` is set.
    pub fn slowly<'a>(&'a self, bytes: &'a [u8], halt: &'a AtomicBool) -> impl Read + 'a {
        Slow {
            line: self,
            bytes,
            halt,
        }
    }

    fn take(&self, bytes: usize, halt: &AtomicBool) -> io::Result<()> {
        let mut until = None;
        loop {
            if halt.load(Ordering::SeqCst) {
                return Err(io::Error::other("paused"));
            }
            let limit = self.limit.load(Ordering::SeqCst);
            if limit == 0 {
                return Ok(());
            }
            let now = Instant::now();
            let until = *until.get_or_insert_with(|| {
                let mut free = self.free.lock().unwrap_or_else(|e| e.into_inner());
                let start = free.map_or(now, |f| f.max(now));
                *free = Some(start + Duration::from_secs_f64(bytes as f64 / limit as f64));
                start
            });
            if until <= now {
                return Ok(());
            }
            std::thread::sleep((until - now).min(Duration::from_millis(100)));
        }
    }
}

struct Slow<'a> {
    line: &'a Line,
    bytes: &'a [u8],
    halt: &'a AtomicBool,
}

impl Read for Slow<'_> {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        let n = into.len().min(SIP).min(self.bytes.len());
        if n > 0 {
            self.line.take(n, self.halt)?;
            let (now, later) = self.bytes.split_at(n);
            into[..n].copy_from_slice(now);
            self.bytes = later;
        }
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_that_send_share_one_limit() {
        let (line, halt) = (Line::default(), AtomicBool::new(false));
        line.set_limit(Some(200_000));
        let bytes = vec![7u8; 50_000];
        let began = Instant::now();
        std::thread::scope(|s| {
            for _ in 0..2 {
                s.spawn(|| {
                    let mut got = Vec::new();
                    line.slowly(&bytes, &halt).read_to_end(&mut got).unwrap();
                    assert_eq!(got, bytes);
                });
            }
        });
        let took = began.elapsed().as_secs_f64();
        assert!((0.4..1.5).contains(&took), "{took}");
    }

    #[test]
    fn a_pause_does_not_wait_for_the_rest_and_no_limit_costs_nothing() {
        let (line, halt) = (Line::default(), AtomicBool::new(false));
        let bytes = vec![7u8; 5_000_000];
        line.slowly(&bytes, &halt)
            .read_to_end(&mut Vec::new())
            .unwrap();
        line.set_limit(Some(1)); // At least the slowest
        assert_eq!(line.piece(8_000_000), SLOWEST * 10);
        halt.store(true, Ordering::SeqCst);
        assert!(line
            .slowly(&bytes, &halt)
            .read_to_end(&mut Vec::new())
            .is_err());
    }

    #[test]
    fn only_large_files_wait() {
        let line = Line::default();
        assert!(!line.has_to_wait(LARGE + 1));
        assert!(line.let_large_files_wait(true));
        assert!(!line.let_large_files_wait(true));
        assert!(line.has_to_wait(LARGE + 1));
        assert!(!line.has_to_wait(LARGE));
    }
}

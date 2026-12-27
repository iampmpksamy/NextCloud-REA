//! Is told by the system when something changes in the folders. That only ends the waiting: what has changed is
//! found by looking, so nothing is missed if a message gets lost.

use rustix::event::{poll, PollFd, PollFlags};
use rustix::fs::{inotify, Timespec};
use rustix::io::Errno;
use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::time::Duration;

pub struct Watch {
    messages: Option<OwnedFd>,
    /// The system does not allow to watch so many folders.
    pub too_many: bool,
}

impl Watch {
    pub fn new() -> Watch {
        Watch {
            messages: inotify::init(inotify::CreateFlags::NONBLOCK | inotify::CreateFlags::CLOEXEC)
                .ok(),
            too_many: false,
        }
    }

    /// Each time all of them: one that was deleted and made again needs a new watch.
    pub fn follow(&mut self, folders: &[PathBuf]) {
        use inotify::WatchFlags as F;
        let Some(messages) = &self.messages else {
            return;
        };
        let what = F::CREATE
            | F::CLOSE_WRITE
            | F::MOVED_FROM
            | F::MOVED_TO
            | F::DELETE
            | F::ONLYDIR
            | F::DONT_FOLLOW
            | F::EXCL_UNLINK;
        self.too_many = false;
        for folder in folders {
            if let Err(Errno::NOSPC) = inotify::add_watch(messages, folder, what) {
                self.too_many = true;
                return;
            }
        }
    }

    /// Messages that came until now are about what is known already.
    pub fn forget(&mut self) {
        let mut buffer = [0u8; 16 * 1024];
        if let Some(messages) = &self.messages {
            while rustix::io::read(messages, &mut buffer).is_ok_and(|n| n > 0) {}
        }
    }

    /// Watches nothing, only waits.
    pub fn none() -> Watch {
        Watch {
            messages: None,
            too_many: false,
        }
    }

    /// Until something changes or `bell` rings, but not longer than this.
    pub fn wait(&mut self, longest: Duration, bell: Option<&OwnedFd>) {
        let time = Timespec {
            tv_sec: longest.as_secs() as i64,
            tv_nsec: i64::from(longest.subsec_nanos()),
        };
        let mut wanted: Vec<PollFd> = self
            .messages
            .iter()
            .chain(bell)
            .map(|fd| PollFd::new(fd, PollFlags::IN))
            .collect();
        if wanted.is_empty() {
            return std::thread::sleep(longest);
        }
        let _ = poll(&mut wanted, Some(&time));
        let changed = self.messages.is_some() && !wanted[0].revents().is_empty();
        if changed {
            // A program that saves does several things at once
            std::thread::sleep(Duration::from_millis(100));
            self.forget();
        }
    }
}

impl Default for Watch {
    fn default() -> Watch {
        Watch::new()
    }
}

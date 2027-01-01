use super::Meta;
use crate::journal::Stamp;
use crate::scan;
use rustix::event::{eventfd, poll, EventfdFlags, PollFd, PollFlags};
use rustix::fs::{inotify, renameat_with, RenameFlags, Timespec, CWD};
use rustix::io::Errno;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

pub fn look(path: &Path) -> io::Result<Meta> {
    fs::symlink_metadata(path).map(|m| meta(&m))
}

pub fn look_at(file: &File) -> io::Result<Meta> {
    file.metadata().map(|m| meta(&m))
}

fn meta(meta: &fs::Metadata) -> Meta {
    let nanos = |s: i64, n: i64| s.saturating_mul(1_000_000_000).saturating_add(n);
    Meta {
        what: scan::what(meta),
        stamp: Stamp {
            inode: meta.ino(),
            size: if meta.is_file() { meta.len() } else { 0 },
            mtime: nanos(meta.mtime(), meta.mtime_nsec()),
            ctime: nanos(meta.ctime(), meta.ctime_nsec()),
            born: meta
                .created()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos() as i64),
        },
        device: meta.dev(),
        away: false,
    }
}

/// Never through a link.
pub fn open_file(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(path)
}

/// The same for two names that are one place in a folder.
pub fn place_key(name: &str) -> String {
    name.into()
}

/// The AppImage and the folder in which it lies open, if this program is in one. The variables alone say nothing: they
/// are still there when another AppImage, such as a terminal, has started this program.
pub fn appimage() -> Option<PathBuf> {
    let inside = std::env::var_os("APPDIR").map(PathBuf::from)?;
    let program = std::env::current_exe().ok()?;
    let ours = inside.is_absolute() && program.starts_with(fs::canonicalize(inside).ok()?);
    std::env::var_os("APPIMAGE")
        .filter(|_| ours)
        .map(PathBuf::from)
}

/// Another program of the system, such as `xdg-open`.
pub fn program(name: &str) -> Command {
    let mut command = Command::new(name);
    if appimage().is_some() {
        // These lead to the libraries inside the AppImage, which others must not take. See AppRun in appimage.sh
        for name in [
            "GDK_PIXBUF_MODULE_FILE",
            "GTK_IM_MODULE_FILE",
            "GIO_MODULE_DIR",
            "GSETTINGS_SCHEMA_DIR",
            "APPIMAGE",
            "APPDIR",
            "ARGV0",
            "OWD",
        ] {
            command.env_remove(name);
        }
        command.current_dir("/");
    }
    command
}

/// Another program has it open and lets nobody read it. That ends by itself.
pub fn is_in_use(_: &io::Error) -> bool {
    false
}

/// A new name in a folder survives a power cut only after this.
pub fn sync_folder(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

/// Never over something that is there: then `AlreadyExists`.
pub fn rename_to_free(from: &Path, to: &Path) -> io::Result<()> {
    match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
        Ok(()) => Ok(()),
        // A file system that does not know this
        Err(Errno::INVAL | Errno::NOSYS | Errno::NOTSUP) => {
            if fs::symlink_metadata(to).is_ok() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            fs::rename(from, to)
        }
        Err(e) => Err(e.into()),
    }
}

/// False: this disk cannot do that.
pub fn swap(a: &Path, b: &Path) -> io::Result<bool> {
    match renameat_with(CWD, a, CWD, b, RenameFlags::EXCHANGE) {
        Ok(()) => Ok(true),
        Err(Errno::INVAL | Errno::NOSYS | Errno::NOTSUP) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub fn free_space(path: &Path) -> io::Result<u64> {
    let s = rustix::fs::statvfs(path)?;
    Ok(s.f_bavail.saturating_mul(s.f_frsize))
}

/// The folder of this program inside the synced one: only for this person.
pub fn make_private(folder: &Path) -> io::Result<()> {
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))
}

/// Opening it would start something.
pub fn is_program(path: &Path) -> io::Result<bool> {
    let m = fs::metadata(path)?;
    let starter = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("desktop"));
    Ok(m.is_file() && (starter || m.permissions().mode() & 0o111 != 0))
}

/// How this computer is called if nobody says otherwise.
pub fn computer_name() -> String {
    fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Linux".into())
}

/// Without links and `..`.
pub fn real_path(path: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(path)
}

/// Of the person.
pub fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// So many folders can be watched. `None`: there is no limit.
pub fn most_folders() -> Option<u64> {
    fs::read_to_string("/proc/sys/fs/inotify/max_user_watches")
        .ok()
        .and_then(|t| t.trim().parse().ok())
}

/// Ends a waiting from another thread.
pub struct Bell(Option<OwnedFd>);

impl Default for Bell {
    fn default() -> Bell {
        Bell(eventfd(0, EventfdFlags::NONBLOCK | EventfdFlags::CLOEXEC).ok())
    }
}

impl Bell {
    pub fn ring(&self) {
        if let Some(bell) = &self.0 {
            let _ = rustix::io::write(bell, &1u64.to_ne_bytes());
        }
    }

    /// It was heard.
    pub fn still(&self) {
        if let Some(bell) = &self.0 {
            let _ = rustix::io::read(bell, &mut [0u8; 8][..]);
        }
    }
}

pub struct Watch {
    messages: Option<OwnedFd>,
    /// The system does not allow to watch so many folders.
    pub too_many: bool,
}

impl Watch {
    pub fn new(_root: &Path) -> Watch {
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
    pub fn wait(&mut self, longest: Duration, bell: &Bell) {
        let time = Timespec {
            tv_sec: longest.as_secs() as i64,
            tv_nsec: i64::from(longest.subsec_nanos()),
        };
        let mut wanted: Vec<PollFd> = self
            .messages
            .iter()
            .chain(&bell.0)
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

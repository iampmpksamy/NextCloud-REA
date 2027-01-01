use super::Meta;
use crate::cloud;
use crate::journal::Stamp;
use crate::scan::{What, HIDDEN};
use std::ffi::{c_void, OsString};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Globalization::{LCMapStringEx, LCMAP_UPPERCASE};
use windows_sys::Win32::Storage::FileSystem::{
    FileBasicInfo, GetDiskFreeSpaceExW, GetFileInformationByHandle, GetFileInformationByHandleEx,
    GetVolumeInformationByHandleW, MoveFileExW, ReadDirectoryChangesW, SetFileAttributesW,
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY,
    FILE_NOTIFY_CHANGE_CREATION, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
    FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_READ_ATTRIBUTES,
    MOVEFILE_WRITE_THROUGH,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::UI::Shell::AssocIsDangerous;

/// As the system wants it, and also for paths with more than 260 signs.
pub(crate) fn wide(path: &Path) -> io::Result<Vec<u16>> {
    let full = std::path::absolute(path)?;
    let text: Vec<u16> = full.as_os_str().encode_wide().collect();
    let starts = |with: &str| text.starts_with(&with.encode_utf16().collect::<Vec<_>>());
    let (front, from) = if starts(r"\\?\") || starts(r"\\.\") {
        ("", 0)
    } else if starts(r"\\") {
        (r"\\?\UNC\", 2)
    } else {
        (r"\\?\", 0)
    };
    if text.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(front
        .encode_utf16()
        .chain(text[from..].iter().copied())
        .chain([0])
        .collect())
}

fn done(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn look(path: &Path) -> io::Result<Meta> {
    // Only for the attributes, so it works while others have the file open for themselves
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    look_at(&file)
}

/// Asked once for each disk.
fn is_ntfs(handle: HANDLE, disk: u32) -> bool {
    static KNOWN: Mutex<Vec<(u32, bool)>> = Mutex::new(Vec::new());
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, is)) = known.iter().find(|(d, _)| *d == disk) {
        return *is;
    }
    let mut name = [0u16; 32];
    // SAFETY: the handle is open, `name` is as long as is said, and the others may be missing
    let told = unsafe {
        GetVolumeInformationByHandleW(
            handle,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            name.as_mut_ptr(),
            name.len() as u32,
        )
    } != 0;
    let is = told && name.starts_with(&[0x4e, 0x54, 0x46, 0x53, 0]); // NTFS
    if told {
        known.push((disk, is));
    }
    is
}

/// The same for two names that are one place in a folder: Windows compares them in large letters, by a list of its own.
pub fn place_key(name: &str) -> String {
    let from: Vec<u16> = name.encode_utf16().collect();
    let mut large = vec![0u16; from.len()];
    // SAFETY: both have the length that is said. One letter never becomes two here
    let made = unsafe {
        LCMapStringEx(
            [0u16].as_ptr(), // An empty name: the same rules on every computer
            LCMAP_UPPERCASE,
            from.as_ptr(),
            from.len() as i32,
            large.as_mut_ptr(),
            large.len() as i32,
            std::ptr::null(),
            std::ptr::null(),
            0,
        )
    };
    if made as usize == from.len() {
        String::from_utf16_lossy(&large)
    } else {
        name.to_lowercase()
    }
}

/// From 100 nanoseconds since 1601 to nanoseconds since 1970.
fn nanos(ticks: i64) -> i64 {
    ticks
        .saturating_sub(116_444_736_000_000_000)
        .saturating_mul(100)
}

pub fn look_at(file: &File) -> io::Result<Meta> {
    let handle = file.as_raw_handle();
    // SAFETY: both are plain numbers, for which zero is valid, and the handle is open as long as `file` lives
    let (mut a, mut b) = unsafe {
        (
            std::mem::zeroed::<BY_HANDLE_FILE_INFORMATION>(),
            std::mem::zeroed::<FILE_BASIC_INFO>(),
        )
    };
    // SAFETY: as above, and the size is that of the structure
    unsafe {
        done(GetFileInformationByHandle(handle, &mut a))?;
        done(GetFileInformationByHandleEx(
            handle,
            FileBasicInfo,
            (&raw mut b).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        ))?;
    }
    let both = |high: u32, low: u32| (u64::from(high) << 32) | u64::from(low);
    // A file that can come when it is opened is marked like a link, but it is a file
    let (cloud, away) = if a.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        cloud::kind(file)?
    } else {
        (false, false)
    };
    let what = if a.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && !cloud {
        What::Other
    } else if a.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        What::Folder
    } else {
        What::File
    };
    Ok(Meta {
        what,
        stamp: Stamp {
            inode: both(a.nFileIndexHigh, a.nFileIndexLow),
            size: if what == What::File {
                both(a.nFileSizeHigh, a.nFileSizeLow)
            } else {
                0
            },
            mtime: nanos(b.LastWriteTime),
            ctime: nanos(b.ChangeTime),
            // On NTFS the number says enough: its upper part counts how often it was given away. And the time does not:
            // a file that takes the name of another one within 15 seconds gets the time of that one
            born: if a.nFileIndexHigh >> 16 != 0 && is_ntfs(handle, a.dwVolumeSerialNumber) {
                1
            } else {
                nanos(b.CreationTime)
            },
        },
        device: u64::from(a.dwVolumeSerialNumber),
        away,
    })
}

/// Never through a link.
pub fn open_file(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    if look_at(&file)?.what != What::File {
        return Err(io::Error::other("it is no file"));
    }
    Ok(file)
}

/// Another program has it open and lets nobody read it. That ends by itself.
pub fn is_in_use(e: &io::Error) -> bool {
    let codes = [ERROR_SHARING_VIOLATION as i32, ERROR_LOCK_VIOLATION as i32];
    e.raw_os_error().is_some_and(|c| codes.contains(&c))
}

/// Moves are written through, see `rename_to_free`. For new folders NTFS keeps a journal of its own: afterwards they
/// are there or not there, and the next look finds out.
pub fn sync_folder(_: &Path) -> io::Result<()> {
    Ok(())
}

/// Never over something that is there: then `AlreadyExists`.
pub fn rename_to_free(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from)?, wide(to)?);
    // SAFETY: both texts end with a zero and live until the call is over
    done(unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) })
}

/// Windows cannot do that in one step.
pub fn swap(_: &Path, _: &Path) -> io::Result<bool> {
    Ok(false)
}

pub fn free_space(path: &Path) -> io::Result<u64> {
    let path = wide(path)?;
    let mut free = 0u64;
    // SAFETY: the text ends with a zero, `free` is written to, and the others may be missing
    done(unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    })?;
    Ok(free)
}

/// The rights come from the folder around it. It is only not shown.
pub fn make_private(folder: &Path) -> io::Result<()> {
    let path = wide(folder)?;
    // SAFETY: the text ends with a zero
    done(unsafe { SetFileAttributesW(path.as_ptr(), FILE_ATTRIBUTE_HIDDEN) })
}

/// Opening it would start something.
pub fn is_program(path: &Path) -> io::Result<bool> {
    // What Windows starts by itself, and what the programs that come with it start
    const STARTS: &[&str] = &[
        "appinstaller",
        "accdb",
        "deskthemepack",
        "dotm",
        "mdb",
        "msu",
        "ppam",
        "ppkg",
        "ppsm",
        "pptm",
        "pyz",
        "pyzw",
        "searchconnector-ms",
        "theme",
        "themepack",
        "wsb",
        "xlam",
        "xlsb",
        "xltm",
        "docm",
        "img",
        "iso",
        "jnlp",
        "library-ms",
        "vhd",
        "vhdx",
        "xlsm",
        "application",
        "appref-ms",
        "appx",
        "appxbundle",
        "bat",
        "chm",
        "cmd",
        "com",
        "cpl",
        "diagcab",
        "exe",
        "gadget",
        "hta",
        "inf",
        "ins",
        "isp",
        "jar",
        "js",
        "jse",
        "lnk",
        "msc",
        "msi",
        "msix",
        "msixbundle",
        "msp",
        "mst",
        "pif",
        "ps1",
        "ps1xml",
        "ps2",
        "psc1",
        "py",
        "pyw",
        "rdp",
        "reg",
        "scf",
        "scr",
        "sct",
        "search-ms",
        "settingcontent-ms",
        "url",
        "vb",
        "vbe",
        "vbs",
        "website",
        "ws",
        "wsc",
        "wsf",
        "wsh",
        "xbap",
        "xll",
    ];
    let ending = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    // Windows leaves out dots and spaces at the end
    let ending = ending.trim_end_matches(['.', ' ']);
    Ok(fs::metadata(path)?.is_file() && (STARTS.contains(&ending) || is_dangerous(ending)))
}

/// What Windows itself holds for dangerous, which can be changed by an administrator.
fn is_dangerous(ending: &str) -> bool {
    let ending: Vec<u16> = format!(".{ending}").encode_utf16().chain([0]).collect();
    // SAFETY: the text ends with a zero
    unsafe { AssocIsDangerous(ending.as_ptr()) != 0 }
}

/// How this computer is called if nobody says otherwise.
pub fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Windows".into())
}

/// Without links and `..`, and as people write it: `C:\Users` instead of `\\?\C:\Users`.
pub fn real_path(path: &Path) -> io::Result<PathBuf> {
    let full: Vec<u16> = fs::canonicalize(path)?.as_os_str().encode_wide().collect();
    let starts = |with: &str| full.starts_with(&with.encode_utf16().collect::<Vec<_>>());
    let unc = r"\\?\UNC\";
    let plain = if starts(unc) {
        let rest = &full[unc.len()..];
        let front = r"\\".encode_utf16();
        front.chain(rest.iter().copied()).collect()
    } else if starts(r"\\?\") && full.get(5) == Some(&u16::from(b':')) {
        full[4..].to_vec()
    } else {
        full
    };
    Ok(OsString::from_wide(&plain).into())
}

/// Of the person.
pub fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
}

/// So many folders can be watched. `None`: there is no limit.
pub fn most_folders() -> Option<u64> {
    None
}

fn event(by_itself: bool) -> Option<OwnedHandle> {
    // SAFETY: no pointers are given, and a handle that is not null belongs to us
    unsafe {
        let h = CreateEventW(std::ptr::null(), i32::from(!by_itself), 0, std::ptr::null());
        (!h.is_null()).then(|| OwnedHandle::from_raw_handle(h))
    }
}

/// Ends a waiting from another thread.
pub struct Bell(Option<OwnedHandle>);

impl Default for Bell {
    fn default() -> Bell {
        Bell(event(false))
    }
}

impl Bell {
    pub fn ring(&self) {
        if let Some(bell) = &self.0 {
            // SAFETY: the handle is open as long as the bell lives
            unsafe { SetEvent(bell.as_raw_handle()) };
        }
    }

    /// It was heard.
    pub fn still(&self) {
        if let Some(bell) = &self.0 {
            // SAFETY: as above
            unsafe { ResetEvent(bell.as_raw_handle()) };
        }
    }
}

/// One question to the system covers the folder with everything below it.
pub struct Watch {
    root: Option<PathBuf>,
    asked: Option<Asked>,
    pub too_many: bool,
}

struct Asked {
    folder: File,
    ready: OwnedHandle,
    /// The system writes into both until it has answered. So they stay where they are, and are never moved.
    state: *mut OVERLAPPED,
    buffer: *mut Buffer,
    open: bool,
}

#[repr(C, align(8))]
struct Buffer([u8; 32 * 1024]);

impl Asked {
    fn new(root: &Path) -> Option<Asked> {
        let folder = OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED)
            .open(root)
            .ok()?;
        let ready = event(false)?;
        // SAFETY: a plain structure for which zero is valid
        let mut state: Box<OVERLAPPED> = Box::new(unsafe { std::mem::zeroed() });
        state.hEvent = ready.as_raw_handle();
        let mut asked = Asked {
            folder,
            ready,
            state: Box::into_raw(state),
            buffer: Box::into_raw(Box::new(Buffer([0; 32 * 1024]))),
            open: false,
        };
        asked.ask().then_some(asked)
    }

    fn ask(&mut self) -> bool {
        // SAFETY: `state` and `buffer` live until `drop`, which waits for the last answer. No question is open now
        self.open = unsafe {
            ReadDirectoryChangesW(
                self.folder.as_raw_handle(),
                self.buffer.cast::<c_void>(),
                size_of::<Buffer>() as u32,
                1,
                FILE_NOTIFY_CHANGE_FILE_NAME
                    | FILE_NOTIFY_CHANGE_DIR_NAME
                    | FILE_NOTIFY_CHANGE_SIZE
                    | FILE_NOTIFY_CHANGE_LAST_WRITE
                    | FILE_NOTIFY_CHANGE_CREATION,
                std::ptr::null_mut(),
                self.state,
                None,
            )
        } != 0;
        self.open
    }

    /// `None`: no answer yet. `Some(true)`: something has changed that is not ours.
    fn answer(&mut self) -> Option<bool> {
        let mut size = 0u32;
        // SAFETY: the question is open, and its parts are alive
        let ok =
            unsafe { GetOverlappedResult(self.folder.as_raw_handle(), self.state, &mut size, 0) };
        if ok == 0 && io::Error::last_os_error().raw_os_error() == Some(996) {
            return None; // ERROR_IO_INCOMPLETE
        }
        self.open = false;
        if ok == 0 || size == 0 {
            return Some(true); // Too much for the buffer: look at everything
        }
        // SAFETY: the system has written `size` bytes and does not write any more
        let bytes = unsafe { &(&(*self.buffer).0)[..(size as usize).min(size_of::<Buffer>())] };
        Some(
            names(bytes)
                .iter()
                .any(|n| n.split('\\').next() != Some(HIDDEN)),
        )
    }
}

/// The names in the answer of the system: how far to the next one, what happened, how long the name is, the name.
fn names(bytes: &[u8]) -> Vec<String> {
    let number = |at: usize| {
        let b = bytes.get(at..at + 4)?;
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
    };
    let mut all = Vec::new();
    let mut at = 0;
    while let (Some(next), Some(length)) = (number(at), number(at + 8)) {
        let name = bytes.get(at + 12..at + 12 + length).unwrap_or(&[]);
        let letters: Vec<u16> = name
            .chunks(2)
            .filter(|c| c.len() == 2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        all.push(String::from_utf16_lossy(&letters));
        if next == 0 {
            break;
        }
        at += next;
    }
    all
}

impl Drop for Asked {
    fn drop(&mut self) {
        // SAFETY: the question is ended first, and nothing is freed before the system has said so
        unsafe {
            if self.open {
                CancelIoEx(self.folder.as_raw_handle(), self.state);
                let mut size = 0u32;
                GetOverlappedResult(self.folder.as_raw_handle(), self.state, &mut size, 1);
            }
            drop(Box::from_raw(self.state));
            drop(Box::from_raw(self.buffer));
        }
    }
}

impl Watch {
    pub fn new(root: &Path) -> Watch {
        Watch {
            root: Some(root.to_path_buf()),
            asked: Asked::new(root),
            too_many: false,
        }
    }

    pub fn follow(&mut self, _: &[PathBuf]) {
        if self.asked.is_none() {
            self.asked = self.root.as_deref().and_then(Asked::new);
        }
    }

    /// Messages that came until now are about what is known already.
    pub fn forget(&mut self) {
        while let Some(asked) = &mut self.asked {
            if asked.answer().is_none() {
                return;
            }
            if !asked.ask() {
                self.asked = None;
            }
        }
    }

    /// Watches nothing, only waits.
    pub fn none() -> Watch {
        Watch {
            root: None,
            asked: None,
            too_many: false,
        }
    }

    /// Until something changes or `bell` rings, but not longer than this.
    pub fn wait(&mut self, longest: Duration, bell: &Bell) {
        let until = Instant::now() + longest;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let ready = self.asked.as_ref().map(|a| a.ready.as_raw_handle());
            let all: Vec<HANDLE> = ready
                .into_iter()
                .chain(bell.0.as_ref().map(|b| b.as_raw_handle()))
                .collect();
            if all.is_empty() {
                return std::thread::sleep(left);
            }
            // SAFETY: all handles are open as long as `self` and `bell` live
            let which = unsafe {
                WaitForMultipleObjects(
                    all.len() as u32,
                    all.as_ptr(),
                    0,
                    left.as_millis().min(0x7fff_ffff) as u32,
                )
            };
            let Some(asked) = self.asked.as_mut().filter(|_| which == WAIT_OBJECT_0) else {
                return;
            };
            let changed = asked.answer();
            if changed.is_some() && !asked.ask() {
                self.asked = None;
            }
            if changed == Some(true) {
                // A program that saves does several things at once
                std::thread::sleep(Duration::from_millis(100));
                return self.forget();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dainas-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        real_path(&dir).unwrap()
    }

    #[test]
    fn a_change_ends_the_waiting_and_our_own_notes_do_not() {
        let dir = folder();
        fs::create_dir(dir.join(HIDDEN)).unwrap();
        let mut watch = Watch::new(&dir);
        let bell = Bell::default();
        let waits = |watch: &mut Watch, file: PathBuf| {
            let writer = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                fs::write(file, "x").unwrap();
            });
            let begun = Instant::now();
            watch.wait(Duration::from_secs(2), &bell);
            writer.join().unwrap();
            begun.elapsed()
        };
        watch.forget();
        assert!(waits(&mut watch, dir.join("a.txt")) < Duration::from_millis(1500));
        assert!(
            waits(&mut watch, dir.join(HIDDEN).join("status.new")) > Duration::from_millis(1900)
        );
        fs::create_dir(dir.join("below")).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        watch.forget();
        assert!(waits(&mut watch, dir.join("below").join("b.txt")) < Duration::from_millis(1500));
        bell.ring();
        let begun = Instant::now();
        watch.wait(Duration::from_secs(2), &bell);
        assert!(begun.elapsed() < Duration::from_secs(1));
        drop(watch);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names_are_compared_as_windows_does_it() {
        assert_eq!(place_key("\u{e4}pfel.TXT"), place_key("\u{c4}PFEL.txt"));
        for (a, b) in [
            ("\u{df}", "ss"),
            ("a", "b"),
            ("\u{131}", "i"),
            ("\u{212a}", "k"),
        ] {
            assert_ne!(place_key(a), place_key(b), "{a} {b}");
        }
        assert_eq!(place_key(""), "");
    }

    #[test]
    fn a_file_keeps_its_number_when_it_is_moved() {
        let dir = folder();
        let long = dir.join("l".repeat(200));
        fs::create_dir(&long).unwrap();
        let (a, b) = (dir.join("a.txt"), long.join("b".repeat(200)));
        fs::write(&a, "abc").unwrap();
        let before = look(&a).unwrap();
        assert_eq!((before.what, before.stamp.size), (What::File, 3));
        rename_to_free(&a, &b).unwrap();
        let after = look(&b).unwrap().stamp;
        assert_eq!(after.if_only_moved(before.stamp), after);
        // Into a name that another file had a moment ago
        fs::write(&a, "other").unwrap();
        let (other, free) = (look(&a).unwrap().stamp, dir.join("c.txt"));
        rename_to_free(&a, &free).unwrap();
        rename_to_free(&b, &a).unwrap();
        assert_eq!(
            look(&a).unwrap().stamp.if_only_moved(before.stamp),
            look(&a).unwrap().stamp
        );
        assert_eq!(look(&free).unwrap().stamp.inode, other.inode);
        rename_to_free(&a, &b).unwrap();
        assert_eq!(look(&dir).unwrap().what, What::Folder);
        assert!(look(&a).is_err());
        assert!(free_space(&dir).unwrap() > 0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_somebody_holds_can_be_seen_and_is_in_use() {
        let dir = folder();
        let path = dir.join("a.txt");
        fs::write(&path, "abc").unwrap();
        let held = OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert_eq!(look(&path).unwrap().stamp.size, 3);
        assert!(is_in_use(&open_file(&path).unwrap_err()));
        assert!(is_in_use(
            &rename_to_free(&path, &dir.join("b.txt")).unwrap_err()
        ));
        drop(held);
        assert!(open_file(&path).is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }
}

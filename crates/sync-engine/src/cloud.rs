//! Files that are fetched only when somebody opens them, with the part of Windows that is made for it (Cloud Files API,
//! since Windows 10 1709). Windows shows such a file with its name, size and time. When a program reads it, Windows asks
//! here for the content and lets the program wait.

use crate::api::{self, Api};
pub use crate::known::*;
use crate::os::wide;
use crate::scan::What;
use sha2::{Digest, Sha256};
use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows_sys::core::HRESULT;
use windows_sys::Win32::Foundation::{STATUS_CLOUD_FILE_UNSUCCESSFUL, STATUS_SUCCESS};
use windows_sys::Win32::Storage::CloudFilters::*;
use windows_sys::Win32::Storage::FileSystem::{
    FileAttributeTagInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_ARCHIVE,
    FILE_ATTRIBUTE_TAG_INFO, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
};

pub const POSSIBLE: bool = true;

/// Windows takes pieces of this size, and multiples of it. Only the last one may be shorter.
const PIECE: usize = 4096;
const AT_ONCE: usize = 1 << 20;

/// Gives the content of a file, from its beginning to its end, in any pieces. What it returns as an error is what the
/// program that reads gets as "the cloud operation was unsuccessful".
pub type Give =
    dyn Fn(&[u8], &mut dyn FnMut(&[u8]) -> io::Result<()>) -> io::Result<()> + Send + Sync;

fn done(result: HRESULT) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::from_raw_os_error(result))
    } else {
        Ok(())
    }
}

/// From now on this folder may contain such files. It stays so until `unregister`, also when this program does not run.
pub fn register(root: &Path) -> io::Result<()> {
    let (root, name, version) = (
        wide(root)?,
        words("6DAiNAS Cloud"),
        words(env!("CARGO_PKG_VERSION")),
    );
    let about = CF_SYNC_REGISTRATION {
        StructSize: size_of::<CF_SYNC_REGISTRATION>() as u32,
        ProviderName: name.as_ptr(),
        ProviderVersion: version.as_ptr(),
        ..Default::default()
    };
    let rules = CF_SYNC_POLICIES {
        StructSize: size_of::<CF_SYNC_POLICIES>() as u32,
        // A program gets something only when everything is there and was compared
        Hydration: CF_HYDRATION_POLICY {
            Primary: CF_HYDRATION_POLICY_FULL,
            Modifier: CF_HYDRATION_POLICY_MODIFIER_NONE,
        },
        // All names are always there
        Population: CF_POPULATION_POLICY {
            Primary: CF_POPULATION_POLICY_ALWAYS_FULL,
            Modifier: CF_POPULATION_POLICY_MODIFIER_NONE,
        },
        InSync: CF_INSYNC_POLICY_TRACK_FILE_LAST_WRITE_TIME,
        HardLink: CF_HARDLINK_POLICY_ALLOWED,
        PlaceholderManagement: CF_PLACEHOLDER_MANAGEMENT_POLICY_DEFAULT,
    };
    let flags = CF_REGISTER_FLAG_UPDATE | CF_REGISTER_FLAG_DISABLE_ON_DEMAND_POPULATION_ON_ROOT;
    // SAFETY: the texts end with a zero, the sizes are those of the structures, and all live until the call is over
    done(unsafe { CfRegisterSyncRoot(root.as_ptr(), &about, &rules, flags) })
}

pub fn registered(root: &Path) -> bool {
    let Ok(root) = wide(root) else { return false };
    let (mut about, mut size) = (CF_SYNC_ROOT_BASIC_INFO::default(), 0);
    // SAFETY: the text ends with a zero, and the size is that of the structure
    done(unsafe {
        CfGetSyncRootInfoByPath(
            root.as_ptr(),
            CF_SYNC_ROOT_INFO_BASIC,
            (&raw mut about).cast(),
            size_of::<CF_SYNC_ROOT_BASIC_INFO>() as u32,
            &mut size,
        )
    })
    .is_ok()
}

/// Files that were not fetched are gone with this, so they have to be fetched or forgotten first.
pub fn unregister(root: &Path) -> io::Result<()> {
    let root = wide(root)?;
    // SAFETY: the text ends with a zero
    done(unsafe { CfUnregisterSyncRoot(root.as_ptr()) })
}

/// As long as it lives, files can be opened.
pub struct Connection {
    key: CF_CONNECTION_KEY,
    give: *const Arc<Give>,
    root: PathBuf,
}

/// The folders that this program serves now.
static SERVED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn served() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    SERVED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Windows takes changes of these files only from a program that serves them.
pub fn is_served(root: &Path) -> bool {
    served().iter().any(|r| r == root)
}

/// For a moment, when nobody else serves the folder: whoever opens a file that is not here gets an error.
pub fn connect_shortly(root: &Path) -> io::Result<Connection> {
    connect(
        root,
        Arc::new(|_: &[u8], _: &mut dyn FnMut(&[u8]) -> io::Result<()>| {
            Err(io::ErrorKind::NotConnected.into())
        }),
    )
}

// SAFETY: the key is a number, and the pointer is only used by Windows until `drop`
unsafe impl Send for Connection {}

pub fn connect(folder: &Path, give: Arc<Give>) -> io::Result<Connection> {
    let root = wide(folder)?;
    let calls = [
        CF_CALLBACK_REGISTRATION {
            Type: CF_CALLBACK_TYPE_FETCH_DATA,
            Callback: Some(wanted),
        },
        CF_CALLBACK_REGISTRATION {
            Type: CF_CALLBACK_TYPE_NONE,
            Callback: None,
        },
    ];
    let give = Box::into_raw(Box::new(give)).cast_const();
    let mut key = CF_CONNECTION_KEY::default();
    // SAFETY: the text ends with a zero, the list with an entry without a type, and `give` lives until `drop`
    let made = done(unsafe {
        CfConnectSyncRoot(
            root.as_ptr(),
            calls.as_ptr(),
            give.cast(),
            CF_CONNECT_FLAG_BLOCK_SELF_IMPLICIT_HYDRATION,
            &mut key,
        )
    });
    let connection = Connection {
        key,
        give,
        root: folder.into(),
    };
    if let Err(e) = made {
        // SAFETY: nobody else has it
        drop(unsafe { Box::from_raw(connection.give.cast_mut()) });
        std::mem::forget(connection);
        return Err(e);
    }
    served().push(folder.into());
    Ok(connection)
}

impl Drop for Connection {
    fn drop(&mut self) {
        {
            let mut all = served();
            if let Some(at) = all.iter().position(|r| *r == self.root) {
                all.swap_remove(at);
            }
        }
        // SAFETY: it was connected, and after this call Windows does not call any more and waits for those that run
        unsafe {
            CfDisconnectSyncRoot(self.key);
            drop(Box::from_raw(self.give.cast_mut()));
        }
    }
}

/// Windows calls this, each time on a thread of its own, when a program reads a file that is not here.
unsafe extern "system" fn wanted(info: *const CF_CALLBACK_INFO, _: *const CF_CALLBACK_PARAMETERS) {
    // SAFETY: Windows gives what it says, until this function is over. The context is that of `connect`
    let (info, give, identity) = unsafe {
        let info = &*info;
        (
            info,
            &*info.CallbackContext.cast::<Arc<Give>>(),
            std::slice::from_raw_parts(
                info.FileIdentity.cast::<u8>(),
                info.FileIdentityLength as usize,
            ),
        )
    };
    let size = info.FileSize as usize;
    let (mut kept, mut at) = (Vec::new(), 0usize);
    let given = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        give(identity, &mut |piece| {
            kept.extend_from_slice(piece);
            if at + kept.len() > size {
                return Err(io::ErrorKind::InvalidData.into());
            }
            // The end is held back until it is known that everything was right
            let ready = kept.len().saturating_sub(1) / AT_ONCE * AT_ONCE;
            if ready > 0 {
                hand_over(info, at as i64, &kept[..ready])?;
                at += ready;
                kept.drain(..ready);
            }
            Ok(())
        })
    }));
    let done = match given {
        Ok(Ok(())) if at + kept.len() == size => hand_over(info, at as i64, &kept).is_ok(),
        _ => false,
    };
    if !done {
        refuse(info, size as i64);
    }
}

fn hand_over(info: &CF_CALLBACK_INFO, at: i64, bytes: &[u8]) -> io::Result<()> {
    debug_assert!((at as usize).is_multiple_of(PIECE));
    answer(
        info,
        CF_OPERATION_PARAMETERS_0_0 {
            Flags: CF_OPERATION_TRANSFER_DATA_FLAG_NONE,
            CompletionStatus: STATUS_SUCCESS,
            Buffer: bytes.as_ptr().cast(),
            Offset: at,
            Length: bytes.len() as i64,
        },
    )
}

fn refuse(info: &CF_CALLBACK_INFO, size: i64) {
    let _ = answer(
        info,
        CF_OPERATION_PARAMETERS_0_0 {
            Flags: CF_OPERATION_TRANSFER_DATA_FLAG_NONE,
            CompletionStatus: STATUS_CLOUD_FILE_UNSUCCESSFUL,
            Buffer: std::ptr::null(),
            Offset: 0,
            Length: size,
        },
    );
}

fn answer(info: &CF_CALLBACK_INFO, what: CF_OPERATION_PARAMETERS_0_0) -> io::Result<()> {
    let to = CF_OPERATION_INFO {
        StructSize: size_of::<CF_OPERATION_INFO>() as u32,
        Type: CF_OPERATION_TYPE_TRANSFER_DATA,
        ConnectionKey: info.ConnectionKey,
        TransferKey: info.TransferKey,
        CorrelationVector: info.CorrelationVector,
        RequestKey: info.RequestKey,
        ..Default::default()
    };
    let mut with = CF_OPERATION_PARAMETERS {
        ParamSize: (std::mem::offset_of!(CF_OPERATION_PARAMETERS, Anonymous)
            + size_of::<CF_OPERATION_PARAMETERS_0_0>()) as u32,
        Anonymous: CF_OPERATION_PARAMETERS_0 { TransferData: what },
    };
    // SAFETY: the sizes are those of the structures, and the bytes live until the call is over
    done(unsafe { CfExecute(&to, &mut with) })
}

fn words(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// At this place, which has to be free, a file that is not here, with everything that can be seen from outside.
pub fn create(at: &Path, modified_millis: i64, about: &Known) -> io::Result<()> {
    let bad = || io::Error::from(io::ErrorKind::InvalidInput);
    let name = at.file_name().and_then(|n| n.to_str()).ok_or_else(bad)?;
    let (folder, name) = (wide(at.parent().ok_or_else(bad)?)?, words(name));
    let (time, identity) = (
        modified_millis * 10_000 + 116_444_736_000_000_000,
        about.text(),
    );
    let mut one = CF_PLACEHOLDER_CREATE_INFO {
        RelativeFileName: name.as_ptr(),
        FsMetadata: CF_FS_METADATA {
            BasicInfo: FILE_BASIC_INFO {
                CreationTime: time,
                LastAccessTime: time,
                LastWriteTime: time,
                ChangeTime: time,
                FileAttributes: FILE_ATTRIBUTE_ARCHIVE,
            },
            FileSize: about.size as i64,
        },
        FileIdentity: identity.as_ptr().cast::<c_void>(),
        FileIdentityLength: identity.len() as u32,
        Flags: CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC,
        ..Default::default()
    };
    let mut count = 0;
    // SAFETY: the texts end with a zero, the list has one entry, and all live until the call is over
    done(unsafe {
        CfCreatePlaceholders(
            folder.as_ptr(),
            &mut one,
            1,
            CF_CREATE_FLAG_STOP_ON_ERROR,
            &mut count,
        )
    })?;
    done(one.Result)
}

fn state(file: &File) -> io::Result<CF_PLACEHOLDER_STATE> {
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: the handle is open and the size is that of the structure
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            (&raw mut tag).cast(),
            size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: two numbers
    let state =
        unsafe { CfGetPlaceholderStateFromAttributeTag(tag.FileAttributes, tag.ReparseTag) };
    Ok(if state == CF_PLACEHOLDER_STATE_INVALID {
        CF_PLACEHOLDER_STATE_NO_STATES
    } else {
        state
    })
}

/// Of something that is marked like a link: whether it belongs to this part of Windows, also as the folder around such
/// files, and whether it is a file of this program whose content is not here.
pub fn kind(file: &File) -> io::Result<(bool, bool)> {
    let state = state(file)?;
    let has = |flag| state & flag != 0;
    Ok((
        has(CF_PLACEHOLDER_STATE_PLACEHOLDER | CF_PLACEHOLDER_STATE_SYNC_ROOT),
        // Windows tells the rest only while somebody serves the folder. Until then nobody can read it either
        has(CF_PLACEHOLDER_STATE_PARTIAL)
            && !identity(file).is_err_and(|e| e.kind() == io::ErrorKind::InvalidData),
    ))
}

fn identity(file: &File) -> io::Result<Known> {
    // Numbers of eight bytes, so that the structure may begin there
    let mut room = [0u64; 128];
    let mut size = 0;
    // SAFETY: the handle is open, and no more is written than there is room
    done(unsafe {
        CfGetPlaceholderInfo(
            file.as_raw_handle(),
            CF_PLACEHOLDER_INFO_BASIC,
            room.as_mut_ptr().cast(),
            size_of_val(&room) as u32,
            &mut size,
        )
    })?;
    let from = std::mem::offset_of!(CF_PLACEHOLDER_BASIC_INFO, FileIdentity);
    // SAFETY: it begins with this structure, and behind it are bytes as many as it says, if they had room
    let bytes = unsafe {
        let info = &*room.as_ptr().cast::<CF_PLACEHOLDER_BASIC_INFO>();
        let long = (info.FileIdentityLength as usize).min(size_of_val(&room) - from);
        std::slice::from_raw_parts(room.as_ptr().cast::<u8>().add(from), long)
    };
    Known::read(bytes)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "it belongs to another program"))
}

/// What was noted when the file was made, or freed.
pub fn known(path: &Path) -> io::Result<Known> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    identity(&file)
}

/// Takes the content away from this computer, if it is the same as on the server. Meanwhile nobody else can open it.
pub fn free(path: &Path, about: &Known) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = crate::os::look_at(&file)?;
    if meta.away {
        return Ok(());
    }
    let mut sum = Sha256::new();
    if meta.what != What::File
        || io::copy(&mut file, &mut sum)? != about.size
        || crate::engine::hex(&sum.finalize()) != about.sha256
    {
        return Err(io::Error::other(
            "it has changes that are not on the server",
        ));
    }
    let identity = about.text();
    let (bytes, long) = (identity.as_ptr().cast(), identity.len() as u32);
    let none = std::ptr::null_mut;
    // SAFETY: the handle is open, and the identity lives until the calls are over. A length of -1 means to the end
    unsafe {
        let handle = file.as_raw_handle();
        done(if state(&file)? & CF_PLACEHOLDER_STATE_PLACEHOLDER != 0 {
            CfUpdatePlaceholder(
                handle,
                std::ptr::null(),
                bytes,
                long,
                std::ptr::null(),
                0,
                CF_UPDATE_FLAG_MARK_IN_SYNC,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } else {
            CfConvertToPlaceholder(
                handle,
                bytes,
                long,
                CF_CONVERT_FLAG_MARK_IN_SYNC,
                std::ptr::null_mut(),
                none(),
            )
        })?;
        done(CfDehydratePlaceholder(
            handle,
            0,
            -1,
            CF_DEHYDRATE_FLAG_NONE,
            none(),
        ))
    }
}

/// So long Windows waits for the next piece is a minute. So pieces are small at first, for slow lines.
const FIRST: u64 = 1 << 20;

/// Gives what the server has. Each that reads waits for itself, so several can come at once.
pub fn from_server(api: Api) -> Arc<Give> {
    // Lines to the server that are open already are used again
    let free = Mutex::new(vec![api.twin()]);
    let spare = Mutex::new(api);
    Arc::new(
        move |identity: &[u8], to: &mut dyn FnMut(&[u8]) -> io::Result<()>| {
            let about = Known::read(identity).ok_or(io::ErrorKind::InvalidData)?;
            let api = free.lock().unwrap_or_else(|e| e.into_inner()).pop();
            let api = api.unwrap_or_else(|| spare.lock().unwrap_or_else(|e| e.into_inner()).twin());
            let given = fetch(&api, &about, to);
            free.lock().unwrap_or_else(|e| e.into_inner()).push(api);
            given
        },
    )
}

fn fetch(api: &Api, about: &Known, to: &mut dyn FnMut(&[u8]) -> io::Result<()>) -> io::Result<()> {
    let (mut have, mut most, mut tries) = (0, FIRST, 0);
    let mut sum = Sha256::new();
    while have < about.size {
        let began = Instant::now();
        let bytes = match api.part(&about.id, &about.sha256, have, about.size, most) {
            Ok(bytes) => bytes,
            // A line that breaks for a moment
            Err(api::Error::Later(why)) if tries < 3 && !why.contains("just changed") => {
                tries += 1;
                (most, _) = (FIRST, std::thread::sleep(Duration::from_secs(tries)));
                continue;
            }
            Err(e) => return Err(io::Error::other(e.to_string())),
        };
        (tries, have) = (0, have + bytes.len() as u64);
        sum.update(&bytes);
        to(&bytes)?;
        if began.elapsed() < Duration::from_secs(1) {
            most = (most * 2).min(api::PIECE);
        }
    }
    if crate::engine::hex(&sum.finalize()) != about.sha256 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    /// As another program reads it. This one may not: Windows would ask itself.
    fn read(path: &Path) -> Result<String, String> {
        let words = format!(
            "$ErrorActionPreference='Stop'; $b=[IO.File]::ReadAllBytes('{}'); \
             \"$($b.Length) $([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLower())\"",
            path.display()
        );
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", &words])
            .output()
            .unwrap();
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().into())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into())
        }
    }

    fn run(words: &str) -> String {
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", words])
            .output()
            .unwrap();
        format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        )
    }

    fn sum(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        let hex: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        format!("{} {hex}", bytes.len())
    }

    #[test]
    fn a_file_comes_when_it_is_opened_and_errors_are_errors() {
        let root = std::env::temp_dir().join(format!("dainas-cloud-{}", std::process::id()));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        let root = crate::os::real_path(&root).unwrap();
        let large: Vec<u8> = (0..9_000_001u32).map(|i| (i % 251) as u8).collect();
        let (asked, line) = (
            Arc::new(AtomicUsize::new(0)),
            Arc::new(AtomicBool::new(true)),
        );
        let give: Arc<Give> = {
            let (large, asked, line) = (large.clone(), asked.clone(), line.clone());
            Arc::new(
                move |id: &[u8], to: &mut dyn FnMut(&[u8]) -> io::Result<()>| {
                    asked.fetch_add(1, Ordering::SeqCst);
                    let about = Known::read(id).unwrap();
                    let id = about.id.as_str();
                    let all: &[u8] = match id {
                        "large" | "broken" => &large,
                        "empty" => b"",
                        _ => b"small content",
                    };
                    for (i, piece) in all.chunks(700_001).enumerate() {
                        if !line.load(Ordering::SeqCst) || (id == "broken" && i == 9) {
                            return Err(io::ErrorKind::NotConnected.into());
                        }
                        if id == "large" {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        to(piece)?;
                    }
                    Ok(())
                },
            )
        };
        register(&root).unwrap();
        let connection = connect(&root, give.clone()).unwrap();
        let time = 1_700_000_000_000;
        let about = |id: &str, bytes: &[u8]| Known {
            id: id.into(),
            sha256: sum(bytes).split(' ').nth(1).unwrap().into(),
            size: bytes.len() as u64,
        };
        let tiny = about("small", b"small content");
        create(&root.join("large.bin"), time, &about("large", &large)).unwrap();
        create(&root.join("broken.bin"), time, &about("broken", &large)).unwrap();
        create(&root.join("empty.txt"), time, &about("empty", b"")).unwrap();
        for name in ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"] {
            create(&root.join("sub").join(name), time, &tiny).unwrap();
        }
        let at = |name: &str| root.join(name);
        let small = sum(b"small content");
        let away = |name: &str| crate::os::look(&at(name)).unwrap().away;

        // Seen from outside it is an ordinary file, and looking costs nothing
        let meta = crate::os::look(&at("large.bin")).unwrap();
        println!(
            "look: {meta:?}, state: {:?}",
            crate::os::look(&at("large.bin"))
        );
        println!(
            "{}",
            run(&format!(
                "Get-ChildItem -Recurse '{}' | Format-Table Name,Length,LastWriteTimeUtc,Attributes",
                root.display()
            ))
        );
        assert_eq!(asked.load(Ordering::SeqCst), 0);
        assert!(away("large.bin"));

        let began = Instant::now();
        assert_eq!(read(&at("large.bin")), Ok(sum(&large)));
        println!(
            "large after {:?}, asked {} times, {:?}",
            began.elapsed(),
            asked.load(Ordering::SeqCst),
            crate::os::look(&at("large.bin"))
        );
        println!("after: {:?}", crate::os::look(&at("large.bin")));
        assert!(!away("large.bin"));
        let before = asked.load(Ordering::SeqCst);
        assert_eq!(read(&at("large.bin")), Ok(sum(&large)));
        assert_eq!(asked.load(Ordering::SeqCst), before);
        assert_eq!(read(&at("empty.txt")), Ok(sum(b"")));
        assert_eq!(read(&at("sub\\a.txt")), Ok(small.clone()));

        // A line that breaks in the middle is an error for who reads, and nothing half is left. Later it works
        let began = Instant::now();
        let wrong = read(&at("broken.bin"));
        println!(
            "broken after {:?}: {wrong:?}, {:?}",
            began.elapsed(),
            crate::os::look(&at("broken.bin"))
        );
        assert!(wrong.is_err());
        assert!(away("broken.bin"));
        line.store(false, Ordering::SeqCst);
        assert!(read(&at("sub\\b.txt")).is_err());
        line.store(true, Ordering::SeqCst);
        assert_eq!(read(&at("sub\\b.txt")), Ok(small.clone()));

        // Moved and renamed without being fetched
        let n = asked.load(Ordering::SeqCst);
        let id = crate::os::look(&at("sub\\c.txt")).unwrap().stamp;
        std::fs::rename(at("sub\\c.txt"), at("moved.txt")).unwrap();
        let moved = crate::os::look(&at("moved.txt")).unwrap().stamp;
        println!("moved: {id:?} {moved:?}");
        assert_eq!((id.inode, id.size), (moved.inode, moved.size));
        assert_eq!(asked.load(Ordering::SeqCst), n);
        assert_eq!(read(&at("moved.txt")), Ok(small.clone()));

        // This program itself never fetches by reading
        println!("own reading: {:?}", std::fs::read(at("sub\\d.txt")));

        // Written to by a person: the rest is fetched first, and it is not in step any more
        println!(
            "{}",
            run(&format!(
                "Add-Content -NoNewline -Path '{}' -Value '!'",
                at("sub\\d.txt").display()
            ))
        );
        println!("written: {:?}", crate::os::look(&at("sub\\d.txt")));
        assert_eq!(read(&at("sub\\d.txt")), Ok(sum(b"small content!")));
        println!(
            "freeing a changed file: {:?}",
            free(&at("sub\\d.txt"), &tiny)
        );
        assert_eq!(read(&at("sub\\d.txt")), Ok(sum(b"small content!")));

        // The content of a file that is in step can go and come back
        let stamp = crate::os::look(&at("large.bin")).unwrap();
        free(&at("large.bin"), &about("large", &large)).unwrap();
        println!("freed: {stamp:?} {:?}", crate::os::look(&at("large.bin")));
        assert!(away("large.bin"));
        assert_eq!(read(&at("large.bin")), Ok(sum(&large)));

        // An ordinary file becomes one
        std::fs::write(at("mine.txt"), "small content").unwrap();
        free(&at("mine.txt"), &tiny).unwrap();
        assert_eq!(read(&at("mine.txt")), Ok(small.clone()));

        // Without this program: an error at once, no waiting. What is here can be read
        drop(connection);
        let began = Instant::now();
        let wrong = read(&at("sub\\e.txt"));
        println!("without the program after {:?}: {wrong:?}", began.elapsed());
        assert!(wrong.is_err());
        assert!(began.elapsed() < Duration::from_secs(20));
        assert_eq!(read(&at("moved.txt")), Ok(small.clone()));
        let connection = connect(&root, give).unwrap();
        assert_eq!(read(&at("sub\\e.txt")), Ok(small));
        drop(connection);
        unregister(&root).unwrap();
        println!(
            "after the end: {}",
            run(&format!(
                "Get-ChildItem -Recurse '{}' | Format-Table Name,Length,Attributes",
                root.display()
            ))
        );
        assert_eq!(read(&at("large.bin")), Ok(sum(&large)));
        std::fs::remove_dir_all(&root).unwrap();
    }
}

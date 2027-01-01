//! Connects a folder on this computer with files on a server. Used by the program for the terminal and by the window.

use crate::api::{Api, Kind};
use crate::cloud::{self, Known};
use crate::engine::{journal_file, Engine, Options, Stop};
use crate::journal::Journal;
use crate::os;
use crate::scan::HIDDEN;
use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const NO_KEYRING: &str = "This computer has no keyring that could hold the key of this device.";

pub fn check_address(address: &str, plain_allowed: bool) -> Result<(), String> {
    if address.contains('@') {
        return Err("Leave out the name and password in the address.".into());
    }
    let host = address
        .strip_prefix("http://")
        .map(|rest| rest.split(['/', ':']).next().unwrap_or(""));
    match host {
        Some("localhost" | "127.0.0.1") => Ok(()),
        Some(_) if plain_allowed => Ok(()),
        Some(_) => Err("This address has no encryption: everybody on the way could read your files. Use https://, or --plain-http at home.".into()),
        None if address.starts_with("https://") => Ok(()),
        None => Err("Give the address as in the browser, for example https://cloud.example.com".into()),
    }
}

/// One synced folder inside another would be sent into itself without end.
pub fn not_nested(root: &Path) -> Result<(), String> {
    let other = |p: &Path| {
        Err(format!(
            "{} is connected already. A connected folder cannot lie inside another one.",
            p.display()
        ))
    };
    for above in root.ancestors().skip(1) {
        if journal_file(above).exists() {
            return other(above);
        }
    }
    let mut open = vec![root.to_path_buf()];
    while let Some(dir) = open.pop() {
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                if journal_file(&entry.path()).exists() {
                    return other(&entry.path());
                }
                open.push(entry.path());
            }
        }
    }
    Ok(())
}

/// Only one program at a time in one folder. Ends with the program, also after a crash.
pub fn lock(root: &Path) -> Result<File, String> {
    let file = File::create(root.join(HIDDEN).join("lock")).map_err(|e| e.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => {
            Err("This folder is kept in step already by another dainas-sync.".into())
        }
        Err(TryLockError::Error(e)) => Err(format!("The folder cannot be locked: {e}")),
    }
}

pub fn open_journal(root: &Path) -> Result<Journal, String> {
    let file = journal_file(root);
    if !file.exists() {
        return Err(
            "This folder is not connected. Is its disk there? If it is new: dainas-sync connect"
                .into(),
        );
    }
    Journal::open(&file).map_err(|e| format!("The notes about this folder cannot be read: {e}"))
}

/// The files that a folder is connected with.
pub struct Files<'a> {
    pub address: &'a str,
    pub user: &'a str,
    pub generation: &'a str,
    /// `space` or `share`.
    pub place: &'a str,
    pub id: &'a str,
    pub device: &'a str,
    /// More to remember, for showing it to people.
    pub about: &'a [(&'a str, &'a str)],
}

#[derive(Debug, PartialEq)]
pub enum Connected {
    New,
    /// It was connected with the same files before, and has a new key now.
    Again,
}

/// `keep`: puts the key of this device in a safe place. If it cannot, the folder is left as it was.
pub fn connect(
    root: &Path,
    files: &Files,
    keep: impl FnOnce() -> Result<(), String>,
) -> Result<Connected, String> {
    let hidden = root.join(HIDDEN);
    if journal_file(root).exists() {
        let _held = lock(root)?;
        let journal = open_journal(root)?;
        let same =
            |key: &str, value: &str| journal.get(key).is_ok_and(|v| v.as_deref() == Some(value));
        if !same("user", files.user) || !same("space", files.id) {
            return Err("This folder is connected with other files already. Nothing was changed. Choose another folder.".into());
        }
        keep()?;
        journal
            .set("server", files.address)
            .map_err(|e| e.to_string())?;
        return Ok(Connected::Again);
    }
    not_nested(root)?;
    let io = |e: std::io::Error| format!("The folder cannot be prepared: {e}");
    fs::create_dir_all(&hidden).map_err(io)?;
    os::make_private(&hidden).map_err(io)?;
    // Under its name only when everything is in it
    let unfinished = hidden.join("journal.new");
    let _ = fs::remove_file(&unfinished);
    let db = |e: rusqlite::Error| format!("The folder cannot be prepared: {e}");
    let journal = Journal::open(&unfinished).map_err(db)?;
    let known = [
        ("server", files.address),
        ("user", files.user),
        ("place", files.place),
        ("space", files.id),
        ("device", files.device),
        ("generation", files.generation),
    ];
    for (key, value) in known.iter().chain(files.about) {
        journal.set(key, value).map_err(db)?;
    }
    journal.close().map_err(db)?;
    // What an earlier journal has left behind would be played into this one
    for old in ["journal.db-wal", "journal.db-shm"] {
        match fs::remove_file(hidden.join(old)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(e)),
            _ => {}
        }
    }
    fs::rename(&unfinished, journal_file(root)).map_err(io)?;
    os::sync_folder(&hidden).map_err(io)?;
    if let Err(why) = keep() {
        fs::remove_file(journal_file(root)).map_err(io)?;
        return Err(why);
    }
    Ok(Connected::New)
}

/// What there is on the server, so that somebody can choose before anything is fetched.
pub fn learn(root: &Path, address: &str, token: &str) -> Result<(), String> {
    let journal = open_journal(root)?;
    let options = Options {
        settle: Duration::ZERO,
        allow_deletes: false,
        verbose: false,
    };
    Engine::new(
        root,
        journal,
        Api::new(address, Some(token.into())),
        options,
    )
    .and_then(|mut e| e.learn())
    .map_err(|s| match s {
        Stop::Offline(t) | Stop::Needs(t) => t,
        Stop::Again => "the server changes at the moment".into(),
    })
}

/// Whether new files come only when somebody opens them. What is here already stays. The program that runs reads it in
/// its next round; when it is turned off, it fetches everything.
pub fn on_demand(root: &Path, on: bool) -> Result<(), String> {
    let journal = open_journal(root)?;
    let db = |e: rusqlite::Error| format!("The notes about this folder cannot be used: {e}");
    if on {
        if !cloud::POSSIBLE {
            return Err("Only Windows can fetch files when they are opened.".into());
        }
        let state = journal.get(cloud::STATE).map_err(db)?;
        if state.unwrap_or_default().is_empty() {
            cloud::register(root).map_err(|e| {
                format!("In this folder files cannot stay on the server only. That needs a disk with NTFS, and no OneDrive or similar around it. Windows says: {e}")
            })?;
            journal.set(cloud::STATE, cloud::ON).map_err(db)?;
        }
    }
    journal
        .set(cloud::WISH, if on { "1" } else { "" })
        .map_err(db)
}

pub fn is_on_demand(journal: &Journal) -> bool {
    journal
        .get(cloud::WISH)
        .is_ok_and(|v| v.as_deref() == Some("1"))
}

#[derive(Debug, Default)]
pub struct Freed {
    pub files: usize,
    pub bytes: u64,
    /// What stays here, and why.
    pub kept: Vec<(PathBuf, String)>,
}

/// Takes the content of a file, or of all files in a folder, away from this computer. Only what is on the server just
/// like this goes.
pub fn free(root: &Path, path: &Path) -> Result<Freed, String> {
    let journal = open_journal(root)?;
    if !is_on_demand(&journal) {
        return Err("All files of this folder are to be on this computer. That can be changed under “Choose what to sync”.".into());
    }
    let _alone = if cloud::is_served(root) {
        None
    } else {
        let held = lock(root)?;
        let shortly = cloud::connect_shortly(root).map_err(|e| e.to_string())?;
        Some((shortly, held)) // In this order they end
    };
    let mut kids: HashMap<Option<&str>, Vec<&crate::journal::Base>> = HashMap::new();
    for b in journal.base.values() {
        kids.entry(b.parent.as_deref()).or_default().push(b);
    }
    let mut freed = Freed::default();
    let mut open = vec![(None, root.to_path_buf())];
    while let Some((id, folder)) = open.pop() {
        for b in kids.get(&id).into_iter().flatten() {
            let at = folder.join(&b.local_name);
            if !at.starts_with(path) && !path.starts_with(&at) {
                continue;
            }
            if b.kind == Kind::Folder {
                open.push((Some(b.id.as_str()), at));
                continue;
            }
            let Ok(meta) = os::look(&at) else {
                continue; // It was moved or deleted a moment ago
            };
            let Some(sha256) = b.sha256.clone().filter(|_| !meta.away) else {
                continue;
            };
            let about = Known {
                id: b.id.clone(),
                sha256,
                size: b.stamp.size,
            };
            match cloud::free(&at, &about) {
                Ok(()) => {
                    freed.files += 1;
                    freed.bytes += about.size;
                }
                Err(e) => freed.kept.push((at, crate::disk::why(&e))),
            }
        }
    }
    Ok(freed)
}

//! Connects a folder on this computer with files on a server. Used by the program for the terminal and by the window.

use crate::api::Api;
use crate::disk;
use crate::engine::{journal_file, Engine, Options, Stop};
use crate::journal::Journal;
use crate::scan::HIDDEN;
use std::fs::{self, File, TryLockError};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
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

/// How this computer is called if nobody says otherwise.
pub fn computer_name() -> String {
    fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Linux".into())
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
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o700)).map_err(io)?;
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
    disk::sync_folder(&hidden).map_err(io)?;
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

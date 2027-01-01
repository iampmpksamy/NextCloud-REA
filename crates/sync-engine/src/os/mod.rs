//! What differs between Linux and Windows. Both files offer the same functions.

use crate::journal::Stamp;
use crate::scan::What;
use dainas_sync_contracts::System;
use std::path::Path;

#[cfg(unix)]
mod linux;
#[cfg(unix)]
pub use linux::*;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

/// Names are written as this system can.
pub const HERE: System = if cfg!(windows) {
    System::Windows
} else {
    System::Linux
};

/// For Windows `a.txt` and `A.TXT` are the same place.
pub fn same_place(a: &str, b: &str) -> bool {
    a == b || cfg!(windows) && place_key(a) == place_key(b)
}

/// An item on the disk at one moment. Links are not followed.
#[derive(Debug, Clone, Copy)]
pub struct Meta {
    pub what: What,
    pub stamp: Stamp,
    /// The disk that it lies on.
    pub device: u64,
    /// Only its name is here: the content comes from the server when somebody opens it. Only on Windows, see `cloud`.
    pub away: bool,
}

/// For people, and for the pages: with the same strokes on every system.
pub fn shown(path: &Path) -> String {
    let text = path.display().to_string();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text
    }
}

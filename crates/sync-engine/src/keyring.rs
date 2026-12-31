//! The key of this device lies in the keyring of the desktop, never in a file.

#[cfg(unix)]
#[path = "os/linux_keyring.rs"]
mod place;
#[cfg(windows)]
#[path = "os/windows_keyring.rs"]
mod place;

pub use place::{find, forget, store};

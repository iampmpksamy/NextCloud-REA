//! Starting with the sign-in to this computer, for the program of the terminal. The app has a way of its own.

#[cfg(unix)]
#[path = "os/linux_autostart.rs"]
mod place;

#[cfg(windows)]
mod place {
    use std::path::Path;

    /// A program for the terminal would show an empty black window all day.
    const NOT_HERE: &str = "On Windows the app does this: Settings, start with the sign-in.";

    pub fn name(_: &Path) -> String {
        String::new()
    }
    pub fn turn_on(_: &Path) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    pub fn is_on(_: &Path) -> bool {
        false
    }
    pub fn turn_off(_: &Path) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
}

pub use place::{is_on, name, turn_off, turn_on};

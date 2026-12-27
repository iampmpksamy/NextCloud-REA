//! The key of this device lies in the keyring of the desktop (Secret Service), never in a file.
//! It is reached through `secret-tool`, which the desktops bring along.

use std::io::Write;
use std::process::{Command, Stdio};

/// The address belongs to it: whoever changes the notes in the folder must not get the key sent somewhere else.
fn tool(action: &str, folder: &str, server: &str) -> Command {
    let mut command = Command::new("secret-tool");
    command.arg(action);
    if action == "store" {
        command.arg(format!("--label=6DAiNAS Cloud, {folder}"));
    }
    command.args([
        "service",
        "6dainas-sync",
        "folder",
        folder,
        "server",
        server,
    ]);
    command
}

/// False: there is no keyring, for example on a server without a desktop.
pub fn store(folder: &str, server: &str, token: &str) -> bool {
    let started = tool("store", folder, server)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = started else { return false };
    // Not as an argument: other programs can read those
    let written = child
        .stdin
        .take()
        .is_some_and(|mut i| i.write_all(token.as_bytes()).is_ok());
    child.wait().is_ok_and(|s| s.success()) && written
}

pub fn find(folder: &str, server: &str) -> Option<String> {
    let out = tool("lookup", folder, server)
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let token = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !token.is_empty()).then_some(token)
}

pub fn forget(folder: &str, server: &str) {
    let _ = tool("clear", folder, server)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

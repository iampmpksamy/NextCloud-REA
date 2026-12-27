//! Starts with the sign-in to this computer, as a service of the person (systemd). It needs no rights of the
//! administrator, and ends with the sign-out.

use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// One for each folder.
pub fn name(folder: &Path) -> String {
    let sum = Sha256::digest(folder.as_os_str().as_encoded_bytes());
    let short: String = sum.iter().take(5).map(|b| format!("{b:02x}")).collect();
    format!("dainas-sync-{short}.service")
}

/// As systemd reads it: in quotes, and without its own signs.
fn quoted(text: &str) -> String {
    let safe = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    format!("\"{safe}\"")
}

pub fn unit(program: &str, folder: &str) -> String {
    format!(
        "[Unit]\nDescription=6DAiNAS Cloud keeps a folder in step\n\n[Service]\nExecStart={} run {}\nRestart=on-failure\nRestartSec=300\nNice=10\n\n[Install]\nWantedBy=default.target\n",
        quoted(program),
        quoted(folder)
    )
}

fn place() -> Result<PathBuf, String> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok_or("It is not known where your settings lie.")?;
    Ok(config.join("systemd/user"))
}

fn systemctl(args: &[&str]) -> Result<(), String> {
    let done = Command::new("systemctl").arg("--user").args(args).output();
    match done {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        Err(e) => Err(format!("systemctl cannot be started: {e}")),
    }
}

pub fn turn_on(folder: &Path) -> Result<(), String> {
    let program = std::env::current_exe().map_err(|e| e.to_string())?;
    let (Some(program), Some(path)) = (program.to_str(), folder.to_str()) else {
        return Err("The path of the folder or of the program is no valid text.".into());
    };
    if path.contains('\n') {
        return Err("The path of the folder contains a new line.".into());
    }
    let dir = place()?;
    let name = name(folder);
    fs::create_dir_all(&dir)
        .and_then(|()| fs::write(dir.join(&name), unit(program, path)))
        .map_err(|e| format!("The service cannot be written: {e}"))?;
    systemctl(&["daemon-reload"])
        .and_then(|()| systemctl(&["enable", "--now", &name]))
        .and_then(|()| {
            std::thread::sleep(std::time::Duration::from_secs(2));
            systemctl(&["is-active", &name])
                .map_err(|_| format!("look at: journalctl --user -u {name}"))
        })
        .map_err(|e| format!("The service was written, but does not run: {e}"))
}

/// Its service is there and runs.
pub fn is_on(folder: &Path) -> bool {
    let name = name(folder);
    place().is_ok_and(|dir| dir.join(&name).exists()) && systemctl(&["is-active", &name]).is_ok()
}

pub fn turn_off(folder: &Path) -> Result<(), String> {
    let name = name(folder);
    let file = place()?.join(&name);
    if !file.exists() {
        return Err("It does not start by itself for this folder.".into());
    }
    systemctl(&["disable", "--now", &name])?;
    match fs::remove_file(&file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            return Err(format!("The service cannot be removed: {e}"))
        }
        _ => {}
    }
    systemctl(&["daemon-reload"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_paths_stay_one_word_for_systemd() {
        let text = unit("/opt/a b/dainas-sync", "/home/me/50% \"x\" $HOME \\y");
        assert!(text.contains(
            "ExecStart=\"/opt/a b/dainas-sync\" run \"/home/me/50%% \\\"x\\\" $$HOME \\\\y\"\n"
        ));
    }
}

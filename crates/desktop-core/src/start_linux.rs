//! Starting with the sign-in to the computer, as the desktops of Linux do it.

use crate::settings::write;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

fn flatpak() -> Option<String> {
    std::env::var("FLATPAK_ID").ok().filter(|v| !v.is_empty())
}

/// As the desktops do it: a small file that names the program.
fn start_file() -> Option<PathBuf> {
    start_file_in(flatpak().is_some(), |name| std::env::var_os(name))
}

fn start_file_in(flatpak: bool, var: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    // Inside a Flatpak the usual name points to a place of its own, and the desktop looks at the real one
    let name = if flatpak {
        "HOST_XDG_CONFIG_HOME"
    } else {
        "XDG_CONFIG_HOME"
    };
    let config = var(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| var("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(config.join("autostart/com.sixdainas.cloud.desktop"))
}

pub fn starts_alone() -> bool {
    // The settings of a desktop turn it off with a line, and leave the file
    start_file()
        .and_then(|f| fs::read_to_string(f).ok())
        .is_some_and(|t| is_on(&t))
}

fn is_on(entry: &str) -> bool {
    !entry.lines().any(|line| {
        line.split_once('=').is_some_and(|(key, value)| {
            matches!(
                (key.trim(), value.trim()),
                ("Hidden", "true") | ("X-GNOME-Autostart-enabled", "false")
            )
        })
    })
}

pub fn start_alone(on: bool) -> Result<(), String> {
    let file = start_file().ok_or("It is not known where your settings lie.")?;
    let done = if let (true, Some(id)) = (on, flatpak()) {
        // Where it lies inside means nothing outside
        write(&file, start_with(&format!("flatpak run {id}")).as_bytes())
    } else if on {
        // An AppImage lies in another place each time it runs, and says itself where it really is
        let program = std::env::var_os("APPIMAGE")
            .map(PathBuf::from)
            .or_else(|| std::env::current_exe().ok())
            .map(|p| place(&p))
            .and_then(|p| p.to_str().map(str::to_string))
            .filter(|p| !p.contains('\n'))
            .ok_or("It is not known where this program lies.")?;
        write(&file, entry(&program).as_bytes())
    } else {
        match fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    };
    done.map_err(|e| format!("That cannot be changed: {e}"))
}

/// After an update Linux names the file that this program was started from "… (deleted)". The new one lies there.
fn place(program: &Path) -> PathBuf {
    match program.to_str().and_then(|p| p.strip_suffix(" (deleted)")) {
        Some(p) if !program.exists() => p.into(),
        _ => program.into(),
    }
}

fn entry(program: &str) -> String {
    // The rules of the Desktop Entry Specification: first for the quotes, then for the line
    let mut quoted = String::new();
    for c in program.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    let line = quoted.replace('\\', "\\\\").replace('%', "%%");
    start_with(&format!("\"{line}\""))
}

fn start_with(command: &str) -> String {
    format!("[Desktop Entry]\nType=Application\nName=6DAiNAS Cloud\nComment=Keeps your folders in step\nExec={command} --background\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_paths_stay_one_word() {
        let text = entry("/opt/a b/50% $x \"y\"");
        assert!(
            text.contains("Exec=\"/opt/a b/50%% \\\\$x \\\\\"y\\\\\"\" --background\n"),
            "{text}"
        );
    }

    #[test]
    fn an_updated_program_is_found_at_its_place() {
        assert_eq!(
            place(Path::new("/usr/bin/x (deleted)")),
            Path::new("/usr/bin/x")
        );
        assert_eq!(place(Path::new("/usr/bin/x")), Path::new("/usr/bin/x"));
    }

    #[test]
    fn a_flatpak_is_started_from_the_place_where_the_desktop_looks() {
        let var = |name: &str| match name {
            "HOME" => Some("/home/tom".into()),
            "XDG_CONFIG_HOME" => Some("/home/tom/.var/app/x/config".into()),
            _ => None,
        };
        let name = "autostart/com.sixdainas.cloud.desktop";
        assert_eq!(
            start_file_in(true, var),
            Some(Path::new("/home/tom/.config").join(name))
        );
        assert_eq!(
            start_file_in(false, var),
            Some(Path::new("/home/tom/.var/app/x/config").join(name))
        );
    }

    #[test]
    fn a_desktop_can_turn_it_off() {
        let text = entry("/opt/app");
        assert!(is_on(&text));
        assert!(!is_on(&text.replace("enabled=true", "enabled=false")));
        assert!(!is_on(&format!("{text}Hidden=true\n")));
    }
}

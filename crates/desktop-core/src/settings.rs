//! What this program remembers between two starts. No keys: those lie in the keyring.

use crate::held;
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
pub struct Known {
    pub path: PathBuf,
    /// Somebody has said which folders are wanted here. Before that nothing is fetched.
    pub chosen: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct All {
    pub folders: Vec<Known>,
    pub theme: String,
    /// Second versions that are to stay beside the first one.
    pub both_stay: Vec<String>,
    /// People know that closing the window does not end the program.
    pub told_background: bool,
}

impl Default for All {
    fn default() -> All {
        All {
            folders: Vec::new(),
            theme: "system".into(),
            both_stay: Vec::new(),
            told_background: false,
        }
    }
}

pub struct Settings {
    file: PathBuf,
    all: Mutex<All>,
}

impl Settings {
    pub fn read(config: &Path) -> Settings {
        let file = config.join("settings.json");
        let all = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                // Not lost: somebody may want to look into it
                let _ = fs::rename(&file, config.join("settings.damaged.json"));
                All::default()
            }),
            Err(_) => All::default(),
        };
        Settings {
            file,
            all: Mutex::new(all),
        }
    }

    pub fn get(&self) -> All {
        held(&self.all).clone()
    }

    pub fn change(&self, f: impl FnOnce(&mut All)) -> Result<(), String> {
        let mut all = held(&self.all);
        let mut next = all.clone();
        f(&mut next);
        write(
            &self.file,
            &serde_json::to_vec_pretty(&next).unwrap_or_default(),
        )
        .map_err(|e| format!("The settings cannot be written: {e}"))?;
        *all = next;
        Ok(())
    }
}

/// The old content or the new one, never a part.
fn write(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let new = file.with_extension("new");
    let mut f = fs::File::create(&new)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(&new, file)
}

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

    #[test]
    fn a_damaged_file_is_kept_aside() {
        let dir = std::env::temp_dir().join(format!("dainas-{}", uuid::Uuid::new_v4()));
        let s = Settings::read(&dir);
        s.change(|a| a.theme = "dark".into()).unwrap();
        assert_eq!(Settings::read(&dir).get().theme, "dark");
        fs::write(dir.join("settings.json"), "{").unwrap();
        assert_eq!(Settings::read(&dir).get().theme, "system");
        assert!(dir.join("settings.damaged.json").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}

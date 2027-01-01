//! What this program remembers between two starts. No keys: those lie in the keyring.

use crate::held;
use serde::{Deserialize, Serialize};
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
    /// KB in a second. `None`: as fast as it goes.
    pub upload_limit: Option<u64>,
    /// Large files wait while the line costs money.
    pub spare_metered: bool,
    pub seen: crate::news::Seen,
}

impl Default for All {
    fn default() -> All {
        All {
            folders: Vec::new(),
            theme: "system".into(),
            both_stay: Vec::new(),
            told_background: false,
            upload_limit: None,
            spare_metered: true,
            seen: Default::default(),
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
pub(crate) fn write(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let new = file.with_extension("new");
    let mut f = fs::File::create(&new)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(&new, file)
}

#[cfg(test)]
mod tests {
    use super::*;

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

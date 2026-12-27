//! Two people have changed the same file, and both versions are there. Somebody decides which one stays.

use crate::folder::Folder;
use crate::text;
use dainas_sync_contracts::split_conflict_name;
use dainas_sync_engine::api::Kind;
use dainas_sync_engine::disk;
use dainas_sync_engine::engine::new_trash;
use dainas_sync_engine::journal::Journal;
use dainas_sync_engine::scan::{self, HIDDEN};
use dainas_sync_engine::setup::open_journal;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub struct Two {
    pub copy_id: String,
    pub original_id: String,
    name: String,
    device: String,
    copy: PathBuf,
    original: PathBuf,
}

#[derive(Deserialize)]
pub struct Decision {
    /// Of the second version.
    version: String,
    keep: String,
    /// What the person has seen. If one of them has changed since, they look again.
    seen: Vec<String>,
}

/// Changes whenever the file does.
fn mark(path: &Path) -> io::Result<(String, fs::Metadata)> {
    let m = fs::symlink_metadata(path)?;
    if !m.is_file() {
        return Err(io::Error::other("it is no file any more"));
    }
    Ok((format!("{:?}", scan::stamp(&m)), m))
}

impl Folder {
    pub(crate) fn versions_in(&self, j: &Journal) -> Vec<Two> {
        let kept = self.settings.get().both_stay;
        let mut all = Vec::new();
        let mut by_place: Option<HashMap<(Option<&str>, &str), &str>> = None;
        for b in j.base.values().filter(|b| b.kind == Kind::File) {
            let Some((name, device)) = split_conflict_name(&b.local_name) else {
                continue;
            };
            if kept.contains(&b.id) {
                continue;
            }
            let places = by_place.get_or_insert_with(|| {
                j.base
                    .values()
                    .filter(|b| b.kind == Kind::File)
                    .map(|b| ((b.parent.as_deref(), b.local_name.as_str()), b.id.as_str()))
                    .collect()
            });
            let Some(original) = places.get(&(b.parent.as_deref(), name.as_str())) else {
                continue; // The other one is gone or has another name: nothing to decide any more
            };
            let mut above = PathBuf::new();
            let mut names = Vec::new();
            let mut up = b.parent.as_deref();
            while let Some(f) = up.and_then(|id| j.base.get(id)) {
                names.push(f.local_name.as_str());
                up = f.parent.as_deref();
            }
            above.extend(names.iter().rev());
            all.push(Two {
                copy_id: b.id.clone(),
                original_id: original.to_string(),
                copy: above.join(&b.local_name),
                original: above.join(&name),
                name,
                device,
            });
        }
        all.sort_by(|a, b| a.copy.cmp(&b.copy));
        all
    }

    pub fn versions(&self) -> Result<Value, String> {
        let j = open_journal(&self.root)?;
        let device = self.about().device;
        let one = |path: &Path| -> Option<Value> {
            let (mark, m) = mark(&self.root.join(path)).ok()?;
            let changed = m
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?;
            Some(json!({
                "path": path.display().to_string(),
                "size": m.len(),
                "changed": disk::iso(changed.as_millis() as i64),
                "mark": mark,
            }))
        };
        Ok(self
            .versions_in(&j)
            .iter()
            .filter_map(|t| {
                Some(json!({
                    "id": t.copy_id,
                    "name": t.name,
                    "device": t.device,
                    "thisComputer": t.device == device,
                    "copy": one(&t.copy)?,
                    "original": one(&t.original)?,
                }))
            })
            .collect())
    }

    pub fn decide(&self, d: Decision) -> Result<Value, String> {
        let j = open_journal(&self.root)?;
        let all = self.versions_in(&j);
        let two = all
            .iter()
            .find(|t| t.copy_id == d.version)
            .ok_or("There is nothing to decide here any more.")?;
        let (copy, original) = (self.root.join(&two.copy), self.root.join(&two.original));
        let again = "One of the versions has just changed. Compare them again.";
        let as_seen =
            |path: &Path, n: usize| mark(path).is_ok_and(|(m, _)| Some(&m) == d.seen.get(n));
        if !as_seen(&copy, 0) || !as_seen(&original, 1) {
            return Err(again.into());
        }
        match d.keep.as_str() {
            "both" => {
                self.settings
                    .change(|s| s.both_stay.push(two.copy_id.clone()))?;
            }
            "original" => {
                let trash = self.trash_for(&two.copy)?;
                disk::move_to(&copy, &trash).map_err(text)?;
                if !still(&trash, &d.seen[0]) {
                    // Written to in this moment
                    let _ = disk::move_to(&trash, &copy);
                    return Err(again.into());
                }
            }
            "copy" => self.replace(two, &copy, &original, &d, again)?,
            _ => return Err("There is no such choice.".into()),
        }
        self.look();
        Ok(json!({ "copy": two.copy, "original": two.original }))
    }

    /// The content of the second version becomes the new content of the file. So the file keeps its history on the
    /// server, with the replaced version in it.
    fn replace(
        &self,
        two: &Two,
        copy: &Path,
        original: &Path,
        d: &Decision,
        again: &str,
    ) -> Result<(), String> {
        let new = self
            .root
            .join(HIDDEN)
            .join("tmp")
            .join(format!("{}.part", uuid::Uuid::new_v4()));
        let done = (|| -> io::Result<bool> {
            fs::copy(copy, &new)?;
            let m = fs::metadata(copy)?;
            let file = fs::OpenOptions::new().write(true).open(&new)?;
            file.set_modified(m.modified()?)?;
            file.sync_all()?;
            if mark(copy)?.0 != d.seen[0] {
                return Ok(false);
            }
            let kept = self.trash_for(&two.original).map_err(io::Error::other)?;
            if disk::exchange(&new, original)? {
                if !still(&new, &d.seen[1]) {
                    disk::exchange(&new, original)?;
                    return Ok(false);
                }
                disk::move_to(&new, &kept)?;
            } else {
                disk::move_to(original, &kept)?;
                disk::move_to(&new, original)?;
            }
            Ok(true)
        })();
        match done {
            Ok(true) => {}
            other => {
                let _ = fs::remove_file(&new);
                return Err(other.err().map_or(again.into(), text));
            }
        }
        let trash = self.trash_for(&two.copy)?;
        disk::move_to(copy, &trash).map_err(text)
    }

    fn trash_for(&self, path: &Path) -> Result<PathBuf, String> {
        let to = new_trash(&self.root).map_err(text)?.join(path);
        if let Some(above) = to.parent() {
            fs::create_dir_all(above).map_err(text)?;
        }
        Ok(to)
    }
}

/// The same content as when it was looked at. Only the time of the move may be different.
fn still(path: &Path, seen: &str) -> bool {
    let part = |t: &str| t.split(", ctime:").next().map(str::to_string);
    mark(path).is_ok_and(|(m, _)| part(&m) == part(seen))
}

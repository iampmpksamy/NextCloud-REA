//! Two people have changed the same file, and both versions are there. Somebody decides which one stays.

use crate::folder::Folder;
use crate::text;
use dainas_sync_contracts::split_conflict_name;
use dainas_sync_engine::api::Kind;
use dainas_sync_engine::engine::new_trash;
use dainas_sync_engine::journal::Journal;
use dainas_sync_engine::os::{look, shown};
use dainas_sync_engine::scan::HIDDEN;
use dainas_sync_engine::setup::open_journal;
use dainas_sync_engine::{cloud, disk};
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
    let mut stamp = look(path)?.stamp;
    if cloud::POSSIBLE {
        stamp.ctime = 0; // It also changes when the content comes because somebody looks at the file
    }
    Ok((format!("{stamp:?}"), m))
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
                "path": shown(path),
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
        // For the one that goes to the trash, and the one that is copied
        for path in [&copy, &original] {
            if d.keep != "both" && look(path).is_ok_and(|m| m.away) {
                cloud::bring(path).map_err(|e| format!("It could not be fetched: {e}"))?;
            }
        }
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
        Ok(json!({ "copy": shown(&two.copy), "original": shown(&two.original) }))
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
            Ok(mark(copy)?.0 == d.seen[0])
        })();
        let ready = match done {
            Ok(true) => self.trash_for(&two.original),
            other => Err(other.err().map_or(again.into(), text)),
        };
        let kept = match ready {
            Ok(kept) => kept,
            Err(why) => {
                let _ = fs::remove_file(&new); // Only a copy so far
                return Err(why);
            }
        };
        if !put_in_place(&new, original, &kept, &d.seen[1]).map_err(text)? {
            return Err(again.into());
        }
        let trash = self.trash_for(&two.copy)?;
        disk::move_to(copy, &trash).map_err(text)?;
        if !still(&trash, &d.seen[0]) {
            // Written to in this moment: it stays as a second version, to be looked at again
            disk::move_to(&trash, copy).map_err(text)?;
            return Err(again.into());
        }
        Ok(())
    }

    fn trash_for(&self, path: &Path) -> Result<PathBuf, String> {
        let to = new_trash(&self.root).map_err(text)?.join(path);
        if let Some(above) = to.parent() {
            fs::create_dir_all(above).map_err(text)?;
        }
        Ok(to)
    }
}

/// `new` takes the place of `original`, which goes to `kept`. False: the original has changed, and everything is as
/// before. From the exchange on, `new` holds what people wrote: it is only deleted while it is certainly the copy.
fn put_in_place(new: &Path, original: &Path, kept: &Path, seen: &str) -> io::Result<bool> {
    let copy = look(new)?.stamp.inode;
    let is_copy = |path: &Path| look(path).is_ok_and(|m| m.stamp.inode == copy);
    let done = (|| -> io::Result<bool> {
        if disk::exchange(new, original)? {
            if !still(new, seen) {
                return Ok(false);
            }
            disk::move_to(new, kept)?;
        } else {
            disk::move_to(original, kept)?;
            if !still(kept, seen) {
                return Ok(false);
            }
            disk::move_to(new, original)?;
        }
        Ok(true)
    })();
    if matches!(done, Ok(true)) {
        return done;
    }
    // Back to how it was, as far as it came
    if is_copy(original) {
        if fs::symlink_metadata(new).is_ok() {
            disk::exchange(new, original)?;
        } else {
            disk::move_to(original, new)?;
        }
    }
    if fs::symlink_metadata(original).is_err() && fs::symlink_metadata(kept).is_ok() {
        disk::move_to(kept, original)?;
    }
    if is_copy(new) {
        let _ = fs::remove_file(new);
    }
    done
}

/// The same content as when it was looked at. Only the time of the move may be different.
fn still(path: &Path, seen: &str) -> bool {
    let part = |t: &str| t.split(", ctime:").next().map(str::to_string);
    mark(path).is_ok_and(|(m, _)| part(&m) == part(seen))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("dainas-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let (new, original) = (dir.join("new.part"), dir.join("plan.txt"));
        fs::write(&new, "chosen").unwrap();
        fs::write(&original, "written by hand").unwrap();
        (dir.clone(), new, original, dir.join("kept.txt"))
    }

    #[test]
    fn the_replaced_version_goes_to_the_trash() {
        let (dir, new, original, kept) = place();
        let seen = mark(&original).unwrap().0;
        assert!(put_in_place(&new, &original, &kept, &seen).unwrap());
        assert_eq!(fs::read(&original).unwrap(), b"chosen");
        assert_eq!(fs::read(&kept).unwrap(), b"written by hand");
        assert!(!new.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_trash_that_takes_nothing_loses_nothing() {
        let (dir, new, original, _) = place();
        let seen = mark(&original).unwrap().0;
        let nowhere = dir.join("missing").join("kept.txt");
        assert!(put_in_place(&new, &original, &nowhere, &seen).is_err());
        assert_eq!(fs::read(&original).unwrap(), b"written by hand");
        assert!(!new.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_version_that_changed_meanwhile_stays() {
        let (dir, new, original, kept) = place();
        let seen = mark(&original).unwrap().0;
        fs::write(&original, "and written again").unwrap();
        assert!(!put_in_place(&new, &original, &kept, &seen).unwrap());
        assert_eq!(fs::read(&original).unwrap(), b"and written again");
        assert!(!new.exists() && !kept.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}

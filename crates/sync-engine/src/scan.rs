//! What lies on the disk. Whatever cannot be seen is marked as unknown, never as missing.

use crate::journal::Stamp;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// The folder of the sync program inside the synced one.
pub const HIDDEN: &str = ".dainas-sync";
/// Inside HIDDEN: items that are on the way from one place to another, under their ID.
pub const MOVING: &str = "moving";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum What {
    File,
    Folder,
    /// A link, a device, another disk. Left alone, and never followed.
    Other,
}

#[derive(Debug, Clone)]
pub struct Node {
    pub name: String,
    pub parent: Option<usize>,
    pub what: What,
    pub stamp: Stamp,
    /// Its content could not be listed, so nothing can be said about what is inside.
    pub unknown: bool,
    /// Names that are no valid text. They stay on this device.
    pub unreadable_names: u32,
}

/// Index 0 is the synced folder itself.
pub struct Tree {
    pub root: PathBuf,
    pub nodes: Vec<Node>,
    /// Of each folder, by their names.
    children: Vec<BTreeMap<String, usize>>,
    /// What the disk calls the files whose names are no valid text: number, and when it was made.
    pub unreadable: HashSet<(u64, i64)>,
    /// Where the items on the way are, by their ID.
    pub moving: HashMap<String, usize>,
}

pub fn stamp(meta: &fs::Metadata) -> Stamp {
    let nanos = |s: i64, n: i64| s.saturating_mul(1_000_000_000).saturating_add(n);
    Stamp {
        inode: meta.ino(),
        size: if meta.is_file() { meta.len() } else { 0 },
        mtime: nanos(meta.mtime(), meta.mtime_nsec()),
        ctime: nanos(meta.ctime(), meta.ctime_nsec()),
        born: meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos() as i64),
    }
}

impl Tree {
    /// Fails only if the synced folder itself cannot be read.
    pub fn read(root: &Path) -> io::Result<Tree> {
        let meta = fs::symlink_metadata(root)?;
        if !meta.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::NotADirectory,
                "this is no folder",
            ));
        }
        let mut tree = Tree {
            root: root.to_path_buf(),
            nodes: Vec::new(),
            children: Vec::new(),
            unreadable: HashSet::new(),
            moving: HashMap::new(),
        };
        tree.add(Node {
            name: String::new(),
            parent: None,
            what: What::Folder,
            stamp: stamp(&meta),
            unknown: false,
            unreadable_names: 0,
        });
        tree.list(0, root, meta.dev(), true)?;
        let moving = root.join(HIDDEN).join(MOVING);
        match fs::read_dir(&moving) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
            Ok(entries) => {
                for entry in entries {
                    let entry = entry?;
                    let Ok(id) = entry.file_name().into_string() else {
                        continue;
                    };
                    let meta = fs::symlink_metadata(entry.path())?;
                    let at = tree.add(Node {
                        name: id.clone(),
                        parent: None,
                        what: what(&meta),
                        stamp: stamp(&meta),
                        unknown: false,
                        unreadable_names: 0,
                    });
                    tree.moving.insert(id, at);
                    if meta.is_dir() {
                        tree.list(at, &entry.path(), meta.dev(), false)?;
                    }
                }
            }
        }
        Ok(tree)
    }

    fn list(&mut self, first: usize, path: &Path, device: u64, top: bool) -> io::Result<()> {
        let mut open = vec![(first, path.to_path_buf())];
        while let Some((at, path)) = open.pop() {
            let entries = match fs::read_dir(&path) {
                Ok(entries) => entries,
                Err(e) if at == first => return Err(e),
                // Moved away in this moment, or not readable: nothing is known about it
                Err(_) => {
                    self.nodes[at].unknown = true;
                    continue;
                }
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    self.nodes[at].unknown = true;
                    continue;
                };
                let Ok(name) = entry.file_name().into_string() else {
                    self.nodes[at].unreadable_names += 1;
                    match fs::symlink_metadata(entry.path()) {
                        Ok(meta) => {
                            let s = stamp(&meta);
                            self.unreadable.insert((s.inode, s.born));
                            if meta.is_dir() && !self.note_unreadable(&entry.path()) {
                                self.nodes[at].unknown = true;
                            }
                        }
                        Err(_) => self.nodes[at].unknown = true,
                    }
                    continue;
                };
                if top && at == first && name == HIDDEN {
                    continue;
                }
                let meta = match fs::symlink_metadata(entry.path()) {
                    Ok(meta) => meta,
                    Err(_) => {
                        self.nodes[at].unknown = true;
                        continue;
                    }
                };
                // A disk that is connected inside the folder may be away tomorrow. And a folder with a connection of
                // its own would be sent twice, into each other, without end.
                let own = meta.is_dir() && entry.path().join(HIDDEN).join("journal.db").exists();
                let what = if meta.dev() == device && !own {
                    what(&meta)
                } else {
                    What::Other
                };
                let child = self.add(Node {
                    name,
                    parent: Some(at),
                    what,
                    stamp: stamp(&meta),
                    unknown: false,
                    unreadable_names: 0,
                });
                if what == What::Folder {
                    open.push((child, entry.path()));
                }
            }
        }
        Ok(())
    }

    /// What lies in a folder whose name is no valid text: known files may have been moved in there. False: not all of
    /// it could be seen.
    fn note_unreadable(&mut self, folder: &Path) -> bool {
        let mut open = vec![folder.to_path_buf()];
        while let Some(path) = open.pop() {
            let Ok(entries) = fs::read_dir(&path) else {
                return false;
            };
            for entry in entries {
                let Some((path, meta)) = entry
                    .ok()
                    .map(|e| e.path())
                    .and_then(|p| fs::symlink_metadata(&p).ok().map(|m| (p, m)))
                else {
                    return false;
                };
                let s = stamp(&meta);
                self.unreadable.insert((s.inode, s.born));
                if meta.is_dir() {
                    open.push(path);
                }
            }
        }
        true
    }

    pub fn add(&mut self, node: Node) -> usize {
        let at = self.nodes.len();
        if let Some(parent) = node.parent {
            self.children[parent].insert(node.name.clone(), at);
        }
        self.nodes.push(node);
        self.children.push(BTreeMap::new());
        at
    }

    pub fn child(&self, parent: usize, name: &str) -> Option<usize> {
        self.children[parent].get(name).copied()
    }

    /// Children in the order of their names.
    pub fn children(&self, folder: usize) -> Vec<usize> {
        self.children[folder].values().copied().collect()
    }

    pub fn path(&self, at: usize) -> PathBuf {
        let mut names = Vec::new();
        let mut now = at;
        while let Some(parent) = self.nodes[now].parent {
            names.push(self.nodes[now].name.as_str());
            now = parent;
        }
        let mut path = self.root.clone();
        if now != 0 {
            path.push(HIDDEN);
            path.push(MOVING);
            path.push(&self.nodes[now].name);
        }
        path.extend(names.iter().rev());
        path
    }

    /// For people: without the folder in front.
    pub fn shown(&self, at: usize) -> String {
        let path = self.path(at);
        path.strip_prefix(&self.root)
            .unwrap_or(&path)
            .display()
            .to_string()
    }

    pub fn is_there(&self, at: usize) -> bool {
        match self.nodes[at].parent {
            None => true,
            Some(p) => self.child(p, &self.nodes[at].name) == Some(at),
        }
    }

    pub fn folders(&self) -> Vec<PathBuf> {
        (0..self.nodes.len())
            .filter(|n| self.nodes[*n].what == What::Folder && self.is_there(*n))
            .map(|n| self.path(n))
            .collect()
    }

    pub fn is_inside(&self, at: usize, folder: usize) -> bool {
        let mut now = Some(at);
        while let Some(i) = now {
            if i == folder {
                return true;
            }
            now = self.nodes[i].parent;
        }
        false
    }

    /// After it was moved on the disk.
    pub fn moved(&mut self, at: usize, parent: Option<usize>, name: &str) {
        self.unhook(at);
        self.nodes[at].name = name.to_string();
        self.nodes[at].parent = parent;
        match parent {
            Some(p) => {
                self.children[p].insert(name.to_string(), at);
            }
            None => {
                self.moving.insert(name.to_string(), at);
            }
        }
    }

    fn unhook(&mut self, at: usize) {
        let Node { name, parent, .. } = &self.nodes[at];
        match parent {
            Some(p) => {
                self.children[*p].remove(name);
            }
            None => {
                self.moving.remove(name);
            }
        }
    }

    pub fn removed(&mut self, at: usize) {
        self.unhook(at);
    }
}

pub fn what(meta: &fs::Metadata) -> What {
    if meta.is_dir() {
        What::Folder
    } else if meta.is_file() {
        What::File
    } else {
        What::Other
    }
}

/// Files that programs make for themselves. They are not sent, but one that is on the server already stays in step.
pub fn is_scratch(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.starts_with("~$")
        || name.starts_with(".~lock.")
        || name.starts_with(".goutputstream-")
        || name.starts_with(".fuse_hidden")
        || name.starts_with(".nfs")
        || [".tmp", ".part", ".crdownload", ".swp", ".swx"]
            .iter()
            .any(|e| lower.ends_with(e))
        || matches!(
            lower.as_str(),
            ".ds_store" | "thumbs.db" | "desktop.ini" | ".directory"
        )
}

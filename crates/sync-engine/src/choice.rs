//! Which folders stay on the server only. The program that runs reads the wishes from the journal in each round.

use crate::api::Kind;
use crate::journal::{Journal, Remote, Result};
use std::collections::{HashMap, HashSet};

/// Not on this computer.
pub const LEFT_OUT: &str = "left_out";
/// To be left out as soon as nothing in them waits to be sent.
pub const WISHES: &str = "leave_out_wishes";

pub fn read(journal: &Journal, key: &str) -> Result<Vec<String>> {
    Ok(journal
        .get(key)?
        .unwrap_or_default()
        .split_whitespace()
        .map(str::to_string)
        .collect())
}

pub fn text(ids: &[String]) -> String {
    ids.join(" ")
}

/// These folders with everything inside, as far as they are on the server.
pub fn below(remote: &HashMap<String, Remote>, tops: &HashSet<String>) -> HashSet<String> {
    let mut inside: HashMap<&str, bool> = HashMap::new();
    for id in remote.keys() {
        let mut way = Vec::new();
        let mut at = Some(id.as_str());
        let found = loop {
            let Some(id) = at else { break false };
            if let Some(known) = inside.get(id) {
                break *known;
            }
            way.push(id);
            if tops.contains(id) {
                break true;
            }
            at = remote.get(id).and_then(|r| r.parent.as_deref());
        };
        for id in way {
            inside.insert(id, found);
        }
    }
    inside
        .into_iter()
        .filter(|(_, is)| *is)
        .map(|(id, _)| id.to_string())
        .collect()
}

pub struct Folder {
    pub id: String,
    pub path: String,
    pub files: usize,
    pub bytes: u64,
    pub here: bool,
}

/// All folders on the server in the order of their paths, with what is in them.
pub fn folders(journal: &Journal) -> Result<Vec<Folder>> {
    let remote = &journal.remote;
    let mut out: HashSet<String> = read(journal, LEFT_OUT)?.into_iter().collect();
    out.extend(read(journal, WISHES)?);
    let out = below(remote, &out);
    let mut sums: HashMap<&str, (usize, u64)> = HashMap::new();
    for r in remote.values().filter(|r| r.kind == Kind::File) {
        let mut up = r.parent.as_deref();
        while let Some(p) = up {
            let sum = sums.entry(p).or_default();
            sum.0 += 1;
            sum.1 += r.size;
            up = remote.get(p).and_then(|x| x.parent.as_deref());
        }
    }
    let path = |r: &Remote| {
        let mut names = vec![r.name.as_str()];
        let mut up = r.parent.as_deref();
        while let Some(x) = up.and_then(|p| remote.get(p)) {
            names.push(&x.name);
            up = x.parent.as_deref();
        }
        names.reverse();
        names.join("/")
    };
    let mut all: Vec<Folder> = remote
        .values()
        .filter(|r| r.kind == Kind::Folder)
        .map(|r| {
            let (files, bytes) = sums.get(r.id.as_str()).copied().unwrap_or_default();
            Folder {
                id: r.id.clone(),
                path: path(r),
                files,
                bytes,
                here: !out.contains(&r.id),
            }
        })
        .collect();
    all.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(all)
}

//! What this device knows. It lies in the synced folder itself: if the folder goes away, for example because its
//! disk was taken out, the journal goes with it, and nothing looks as if it had been deleted.

use crate::api::{Item, Kind};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::Path;

pub type Result<T> = rusqlite::Result<T>;

/// An item as the server had it when it was last asked.
#[derive(Debug, Clone, PartialEq)]
pub struct Remote {
    pub id: String,
    pub parent: Option<String>,
    pub name: String,
    pub kind: Kind,
    pub version: Option<String>,
    pub sha256: Option<String>,
    pub size: u64,
    pub modified_at: String,
}

impl From<&Item> for Remote {
    fn from(i: &Item) -> Remote {
        Remote {
            id: i.id.clone(),
            parent: i.parent_id.clone(),
            name: i.name.clone(),
            kind: i.kind,
            version: i.version_id.clone(),
            sha256: i.sha256.clone(),
            size: i.size,
            modified_at: i.modified_at.clone(),
        }
    }
}

/// How a file looks on the disk without reading it. If all of it is the same, the content is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Stamp {
    pub inode: u64,
    pub size: u64,
    pub mtime: i64,
    pub ctime: i64,
    /// When it was made. 0: the disk does not say.
    pub born: i64,
}

impl Stamp {
    /// After this program has moved a file: its stamp, if only the move can be seen in it. If somebody has written to
    /// it since `before`, one that fits no file, so that the content is compared the next time.
    pub fn if_only_moved(self, before: Stamp) -> Stamp {
        if (self.inode, self.size, self.mtime) == (before.inode, before.size, before.mtime) {
            self
        } else {
            Stamp {
                mtime: i64::MIN,
                ..self
            }
        }
    }
}

/// The last state in which this device and the server agreed about an item.
#[derive(Debug, Clone, PartialEq)]
pub struct Base {
    pub id: String,
    pub parent: Option<String>,
    pub name: String,
    /// As it is written on this disk.
    pub local_name: String,
    pub kind: Kind,
    pub version: Option<String>,
    pub sha256: Option<String>,
    pub stamp: Stamp,
}

pub struct Journal {
    db: Connection,
    pub remote: HashMap<String, Remote>,
    pub base: HashMap<String, Base>,
}

const TABLES: &str = "
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS remote (
  id TEXT PRIMARY KEY, parent TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, version TEXT, sha256 TEXT,
  size INTEGER NOT NULL, modified_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS base (
  id TEXT PRIMARY KEY, parent TEXT, name TEXT NOT NULL, local_name TEXT NOT NULL, kind TEXT NOT NULL, version TEXT, sha256 TEXT,
  inode INTEGER NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, ctime INTEGER NOT NULL, born INTEGER NOT NULL
) WITHOUT ROWID;
-- Begun and not finished, so that a restart goes on instead of beginning again
CREATE TABLE IF NOT EXISTS choices (id TEXT PRIMARY KEY, state TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS leaving (id TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS uploads (place TEXT PRIMARY KEY, id TEXT NOT NULL, about TEXT NOT NULL) WITHOUT ROWID;
";

fn kind_text(kind: Kind) -> &'static str {
    match kind {
        Kind::File => "file",
        Kind::Folder => "folder",
    }
}

fn kind_of(row: &Row, at: &str) -> Result<Kind> {
    Ok(if row.get::<_, String>(at)? == "folder" {
        Kind::Folder
    } else {
        Kind::File
    })
}

impl Journal {
    pub fn open(file: &Path) -> Result<Journal> {
        let db = Connection::open(file)?;
        db.busy_timeout(std::time::Duration::from_secs(10))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        // What is noted must survive a power cut in the order in which it was noted
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(TABLES)?;
        let mut journal = Journal {
            db,
            remote: HashMap::new(),
            base: HashMap::new(),
        };
        journal.load()?;
        Ok(journal)
    }

    /// Only for `get`: without the list of all files.
    pub fn open_notes(file: &Path) -> Result<Journal> {
        let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(std::time::Duration::from_secs(10))?;
        Ok(Journal {
            db,
            remote: HashMap::new(),
            base: HashMap::new(),
        })
    }

    /// With everything in one file, so that it can be given another name.
    pub fn close(self) -> Result<()> {
        self.db.pragma_update(None, "journal_mode", "DELETE")?;
        self.db.close().map_err(|(_, e)| e)
    }

    fn load(&mut self) -> Result<()> {
        let mut all = self.db.prepare("SELECT * FROM remote")?;
        self.remote = all
            .query_map([], |r| {
                Ok(Remote {
                    id: r.get("id")?,
                    parent: r.get("parent")?,
                    name: r.get("name")?,
                    kind: kind_of(r, "kind")?,
                    version: r.get("version")?,
                    sha256: r.get("sha256")?,
                    size: r.get::<_, i64>("size")? as u64,
                    modified_at: r.get("modified_at")?,
                })
            })?
            .map(|r| r.map(|r| (r.id.clone(), r)))
            .collect::<Result<_>>()?;
        let mut all = self.db.prepare("SELECT * FROM base")?;
        self.base = all
            .query_map([], |r| {
                Ok(Base {
                    id: r.get("id")?,
                    parent: r.get("parent")?,
                    name: r.get("name")?,
                    local_name: r.get("local_name")?,
                    kind: kind_of(r, "kind")?,
                    version: r.get("version")?,
                    sha256: r.get("sha256")?,
                    stamp: Stamp {
                        inode: r.get::<_, i64>("inode")? as u64,
                        size: r.get::<_, i64>("size")? as u64,
                        mtime: r.get("mtime")?,
                        ctime: r.get("ctime")?,
                        born: r.get("born")?,
                    },
                })
            })?
            .map(|r| r.map(|b| (b.id.clone(), b)))
            .collect::<Result<_>>()?;
        Ok(())
    }

    pub fn get(&self, key: &str) -> Result<Option<String>> {
        self.db
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()
    }

    pub fn set(&self, key: &str, value: &str) -> Result<()> {
        self.db
            .execute(
                "INSERT INTO meta VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                [key, value],
            )
            .map(|_| ())
    }

    /// The IDs of folders in one state of the choice, see `choice`.
    pub fn choices(&self, state: &str) -> Result<Vec<String>> {
        self.db
            .prepare_cached("SELECT id FROM choices WHERE state = ?1")?
            .query_map([state], |r| r.get(0))?
            .collect()
    }

    /// Each choice for itself: another program may make one in the same moment.
    pub fn choose(&self, id: &str, state: Option<&str>) -> Result<()> {
        match state {
            Some(state) => self.db.execute(
                "INSERT OR REPLACE INTO choices VALUES (?1, ?2)",
                [id, state],
            ),
            None => self.db.execute("DELETE FROM choices WHERE id = ?1", [id]),
        }
        .map(|_| ())
    }

    /// Only if nobody has changed it meanwhile.
    pub fn choose_if(&self, id: &str, from: &str, to: &str) -> Result<bool> {
        self.db
            .execute(
                "UPDATE choices SET state = ?3 WHERE id = ?1 AND state = ?2",
                [id, from, to],
            )
            .map(|n| n > 0)
    }

    /// Items that this program takes away here although they stay on the server. Noted before: if it is ended in
    /// between, they must not look as if a person had deleted them.
    pub fn note_leaving(&mut self, ids: &[String]) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM leaving", [])?;
        for id in ids {
            tx.prepare_cached("INSERT INTO leaving VALUES (?1)")?
                .execute([id])?;
        }
        tx.commit()
    }

    pub fn leaving(&self) -> Result<Vec<String>> {
        self.db
            .prepare("SELECT id FROM leaving")?
            .query_map([], |r| r.get(0))?
            .collect()
    }

    fn write_remote(db: &Connection, r: &Remote) -> Result<()> {
        db.prepare_cached("INSERT OR REPLACE INTO remote VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?
            .execute(params![
                r.id,
                r.parent,
                r.name,
                kind_text(r.kind),
                r.version,
                r.sha256,
                r.size as i64,
                r.modified_at
            ])
            .map(|_| ())
    }

    fn write_base(db: &Connection, b: &Base) -> Result<()> {
        let s = b.stamp;
        db.prepare_cached(
            "INSERT OR REPLACE INTO base VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        )?
        .execute(params![
            b.id,
            b.parent,
            b.name,
            b.local_name,
            kind_text(b.kind),
            b.version,
            b.sha256,
            s.inode as i64,
            s.size as i64,
            s.mtime,
            s.ctime,
            s.born
        ])
        .map(|_| ())
    }

    /// News from the server, all together with the place where the next question begins.
    /// `whole`: this is everything there is, and what is missing is gone.
    pub fn apply(
        &mut self,
        news: Vec<(String, Option<Remote>)>,
        whole: bool,
        cursor: &str,
    ) -> Result<()> {
        if news.is_empty() && !whole {
            return self.set("cursor", cursor);
        }
        let mut next = if whole {
            HashMap::new()
        } else {
            self.remote.clone()
        };
        let mut touched: Vec<String> = Vec::new();
        for (id, item) in &news {
            touched.push(id.clone());
            if let Some(item) = item {
                next.insert(id.clone(), item.clone());
            }
        }
        for (id, item) in &news {
            if item.is_none() {
                next.remove(id);
            }
        }
        // With a folder everything inside is gone, and so is what lies in a folder that nobody told about
        loop {
            let lost: Vec<String> = next
                .values()
                .filter(|r| r.parent.as_ref().is_some_and(|p| !next.contains_key(p)))
                .map(|r| r.id.clone())
                .collect();
            if lost.is_empty() {
                break;
            }
            for id in lost {
                next.remove(&id);
            }
        }
        let tx = self.db.transaction()?;
        if whole {
            tx.execute("DELETE FROM remote", [])?;
            for r in next.values() {
                Self::write_remote(&tx, r)?;
            }
        } else {
            for id in self.remote.keys().filter(|id| !next.contains_key(*id)) {
                tx.prepare_cached("DELETE FROM remote WHERE id = ?1")?
                    .execute([id])?;
            }
            for r in touched.iter().filter_map(|id| next.get(id)) {
                Self::write_remote(&tx, r)?;
            }
        }
        tx.execute(
            "INSERT INTO meta VALUES ('cursor', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [cursor],
        )?;
        tx.commit()?;
        self.remote = next;
        Ok(())
    }

    /// Everything is compared again, as if this folder were new. Files stay where they are.
    pub fn forget_all(&mut self, generation: &str) -> Result<()> {
        let tx = self.db.transaction()?;
        tx.execute_batch("DELETE FROM remote; DELETE FROM base; DELETE FROM uploads; DELETE FROM meta WHERE key = 'cursor';")?;
        tx.execute(
            "INSERT INTO meta VALUES ('generation', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [generation],
        )?;
        tx.commit()?;
        self.remote.clear();
        self.base.clear();
        Ok(())
    }

    /// The numbers of files mean nothing on another disk. After this, only places and contents count.
    pub fn forget_numbers(&mut self) -> Result<()> {
        self.db.execute("UPDATE base SET inode = 0, born = 0", [])?;
        for b in self.base.values_mut() {
            (b.stamp.inode, b.stamp.born) = (0, 0);
        }
        Ok(())
    }

    pub fn forget_cursor(&self) -> Result<()> {
        self.db
            .execute("DELETE FROM meta WHERE key = 'cursor'", [])
            .map(|_| ())
    }

    pub fn save_remote(&mut self, r: Remote) -> Result<()> {
        Self::write_remote(&self.db, &r)?;
        self.remote.insert(r.id.clone(), r);
        Ok(())
    }

    pub fn save_base(&mut self, b: Base) -> Result<()> {
        Self::write_base(&self.db, &b)?;
        self.base.insert(b.id.clone(), b);
        Ok(())
    }

    pub fn forget_base(&mut self, id: &str) -> Result<()> {
        self.db
            .prepare_cached("DELETE FROM base WHERE id = ?1")?
            .execute([id])?;
        self.base.remove(id);
        Ok(())
    }

    /// Deleted on both sides.
    pub fn forget(&mut self, ids: &[String]) -> Result<()> {
        let tx = self.db.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM base WHERE id = ?1", [id])?;
            tx.execute("DELETE FROM remote WHERE id = ?1", [id])?;
        }
        tx.commit()?;
        for id in ids {
            self.base.remove(id);
            self.remote.remove(id);
        }
        Ok(())
    }

    pub fn upload(&self, place: &str) -> Result<Option<(String, String)>> {
        self.db
            .query_row(
                "SELECT id, about FROM uploads WHERE place = ?1",
                [place],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// All that were begun: place, ID, what they were about.
    pub fn uploads(&self) -> Result<Vec<(String, String, String)>> {
        self.db
            .prepare("SELECT place, id, about FROM uploads")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    }

    pub fn note_upload(&self, place: &str, id: &str, about: &str) -> Result<()> {
        self.db
            .execute(
                "INSERT OR REPLACE INTO uploads VALUES (?1, ?2, ?3)",
                [place, id, about],
            )
            .map(|_| ())
    }

    pub fn end_upload(&self, place: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM uploads WHERE place = ?1", [place])
            .map(|_| ())
    }
}

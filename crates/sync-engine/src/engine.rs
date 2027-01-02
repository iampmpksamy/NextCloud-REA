//! Brings a folder here to the same state as a space of the server, or a folder that was shared, again and again.
//!
//! Three states are compared: what the server has, what lies on the disk, and what both had when they last agreed
//! (the base). From that follows who has changed something. The rules:
//!
//! - Both changed the same file: both versions stay. That of the server keeps the name.
//! - One side deleted, the other changed: the change wins.
//! - Both moved the same item: the place on the server counts.
//! - What cannot be seen is never taken for deleted.
//! - What is deleted or replaced here goes to a trash inside the folder.
//!
//! Every step can be the last one before a power cut. The journal is written after the disk and after the server, so
//! afterwards it knows too little, never too much. What it does not know is compared by checksum and found equal.

use crate::api::{self, Api, Kind, Place};
use crate::choice::{self, below};
use crate::cloud;
use crate::disk::{self, point};
use crate::journal::{Base, Journal, Remote, Stamp};
use crate::line::Line;
use crate::os::{self, look, look_at, open_file, HERE};
use crate::scan::{self, is_scratch, Tree, What, HIDDEN, MOVING};
use dainas_sync_contracts::{
    conflict_name, local_name, name_key, numbered_name, server_name, System,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

/// Left free on the disk of this computer.
pub(crate) const RESERVE: u64 = 200 * 1024 * 1024;
const TRASH_DAYS: i64 = 30;
/// So many items in a row for which the server only has an error: then it is the server.
const MOST_FAILURES: u32 = 5;

#[derive(Debug)]
pub enum Stop {
    /// The server went back to a backup, or something like that. At once again.
    Again,
    /// Without the server nothing can go on. Later again.
    Offline(String),
    /// Somebody has to do something first.
    Needs(String),
}

impl From<api::Error> for Stop {
    fn from(e: api::Error) -> Stop {
        match e {
            api::Error::Later(_) | api::Error::Failed(_) => Stop::Offline(e.to_string()),
            api::Error::GenerationChanged | api::Error::StartOver => Stop::Again,
            _ => Stop::Needs(e.to_string()),
        }
    }
}
impl From<rusqlite::Error> for Stop {
    fn from(e: rusqlite::Error) -> Stop {
        Stop::Needs(format!("The notes about this folder cannot be used: {e}"))
    }
}
impl From<io::Error> for Stop {
    fn from(e: io::Error) -> Stop {
        Stop::Needs(format!("The folder cannot be used: {e}"))
    }
}

type Res<T> = Result<T, Stop>;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Problem {
    pub path: String,
    pub text: String,
}

#[derive(Debug, Default)]
pub struct Round {
    pub changed: usize,
    /// Something is still being written, or waits for a second look.
    pub waiting: usize,
    /// Large files that wait until the line costs nothing: where they are, or will be.
    pub later: Vec<String>,
    pub problems: Vec<Problem>,
}

/// See `Engine::free`.
#[derive(Debug, Default)]
pub struct Freed {
    pub files: usize,
    pub bytes: u64,
    /// What stays here, and why.
    pub kept: Vec<(PathBuf, String)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum At {
    Here(usize),
    Missing,
    Unknown,
}

/// The disk at one moment, and which item of the base is which file.
struct View {
    tree: Tree,
    at: HashMap<String, At>,
    owner: HashMap<usize, String>,
    /// `None`: it cannot be read, or changes while it is read.
    hashes: HashMap<usize, Option<String>>,
    /// The disk refuses to read them. People are told, and looking again soon does not help.
    refused: HashSet<usize>,
    /// Of folders that were asked about: which names lie in them, as the server compares them.
    keys: HashMap<usize, HashMap<String, Vec<usize>>>,
}

/// What is being done, for whoever wants to watch.
#[derive(Debug, Clone)]
pub enum Report {
    /// So much of a file is through.
    Passing {
        path: String,
        sending: bool,
        done: u64,
        total: u64,
    },
    Did {
        what: &'static str,
        path: String,
    },
}

pub struct Options {
    /// A file rests this long before it is sent.
    pub settle: Duration,
    pub allow_deletes: bool,
    /// Names every step.
    pub verbose: bool,
}

pub struct Engine {
    root: PathBuf,
    hidden: PathBuf,
    journal: Journal,
    journal_inode: u64,
    api: Api,
    device: String,
    /// Of a shared folder: only for looking at. Asked again after a while.
    view_only: bool,
    /// Editing is allowed now, but something may have been moved or deleted here while it was not. That goes back
    /// first: nobody could have meant it for the others.
    tidying: bool,
    rights_asked: Option<Instant>,
    options: Options,
    /// Missing in the last look. Only what is missing twice was deleted: a file can move while the disk is read.
    missing: HashSet<String>,
    missing_since: Instant,
    held: HashMap<String, (Instant, u32, Problem)>,
    trash: Option<PathBuf>,
    failures: u32,
    /// Files that are known to differ from the base: how they looked, and from which content. So a large file that
    /// stays different is not read again in every round.
    differs: HashMap<String, (Stamp, Option<String>)>,
    /// When everything was last asked for again because the notes did not fit.
    asked_all: Option<Instant>,
    /// Rounds in which nothing could be done although something waits.
    idle: u32,
    /// Items that cannot go to their new place because another one is still there, and that one's ID.
    in_the_way: Vec<(usize, String)>,
    /// Left out on this computer, with everything inside: it stays on the server only.
    left_out: HashSet<String>,
    /// Whose names could become one on this computer.
    alike: HashSet<String>,
    /// To be left out soon. Nothing new is fetched for it.
    wished: HashSet<String>,
    /// Of these the ones that are made, because something that lies here has to go into them.
    way_in: HashSet<String>,
    /// What is missing here may be deleted on the server now.
    deletes_ready: bool,
    /// All folders of the last look, for whoever wants to be told about changes in them.
    pub folders: Vec<PathBuf>,
    pub tell: Option<Box<dyn Fn(Report) + Send>>,
    /// Set from outside: rest as soon as possible. For this round it looks as if the line was cut.
    pub halt: Arc<AtomicBool>,
    pub line: Arc<Line>,
    cleaned: Instant,
    /// Files can be opened whose content is on the server only, as long as this is there.
    cloud: Option<cloud::Connection>,
    /// New files come only when somebody opens them.
    on_demand: bool,
    out: Round,
}

/// Under this name the journal keeps the ID of the file that is just being replaced.
const REPLACING: &str = "replacing";

const MOVING_NOTE: &str = "(moving ";

/// What a name has in it that `untie` has given on this device.
fn moving_sign(device: &str) -> String {
    let name = conflict_name("", device, "\n", 1).replace("(conflicted copy ", MOVING_NOTE);
    name.split('\n').next().unwrap_or_default().to_string()
}

pub fn journal_file(root: &Path) -> PathBuf {
    root.join(HIDDEN).join("journal.db")
}

impl Engine {
    pub fn new(root: &Path, mut journal: Journal, mut api: Api, options: Options) -> Res<Engine> {
        let need = |key: &str| -> Res<String> {
            journal
                .get(key)?
                .ok_or_else(|| Stop::Needs("This folder is not connected yet.".into()))
        };
        let (space, device) = (need("space")?, need("device")?);
        api.place = match journal.get("place")?.as_deref() {
            Some("share") => Place::Share(space),
            _ => Place::Space(space),
        };
        api.expect_generation(journal.get("generation")?);
        let hidden = root.join(HIDDEN);
        for dir in ["tmp", MOVING, "trash"] {
            fs::create_dir_all(hidden.join(dir))?;
        }
        if cfg!(windows) {
            // Numbers begin again on each disk. On Linux the time of creation belongs to them, which tells files apart
            let disk = look(root)?.device.to_string();
            if journal.get("disk")?.as_ref() != Some(&disk) {
                journal.forget_numbers()?;
                journal.set("disk", &disk)?;
            }
        }
        let journal_inode = look(&journal_file(root))?.stamp.inode;
        let engine = Engine {
            root: root.to_path_buf(),
            hidden,
            journal,
            journal_inode,
            api,
            device,
            view_only: false,
            tidying: false,
            rights_asked: None,
            options,
            missing: HashSet::new(),
            missing_since: Instant::now(),
            held: HashMap::new(),
            trash: None,
            failures: 0,
            differs: HashMap::new(),
            asked_all: None,
            idle: 0,
            in_the_way: Vec::new(),
            left_out: HashSet::new(),
            alike: HashSet::new(),
            wished: HashSet::new(),
            way_in: HashSet::new(),
            deletes_ready: false,
            folders: Vec::new(),
            tell: None,
            halt: Arc::default(),
            line: Arc::default(),
            cleaned: Instant::now(),
            cloud: None,
            on_demand: false,
            out: Round::default(),
        };
        engine.empty_old_trash();
        engine.remove_old_parts();
        Ok(engine)
    }

    /// One comparison. If the server had news, the disk is looked at again before anything is sent.
    pub fn round(&mut self) -> Res<Round> {
        self.out = Round::default();
        self.trash = None;
        self.failures = 0;
        self.still_here()?;
        if self.cleaned.elapsed() > Duration::from_secs(86_400) {
            self.cleaned = Instant::now();
            self.empty_old_trash();
            self.remove_old_parts();
        }
        self.pull()?;
        self.ask_rights()?;
        self.after_untie()?;
        self.find_alike();
        self.serve_files()?;
        let mut view = self.look()?;
        self.recall(&mut view)?;
        self.after_leaving(&mut view)?;
        self.leave_out(&mut view)?;
        self.down(&mut view)?;
        if self.out.changed == 0 {
            if self.view_only || self.tidying {
                self.put_back(&mut view)?;
            } else {
                self.up(&mut view)?;
            }
        }
        self.idle = if self.out.changed > 0 {
            0
        } else if self.out.waiting > 0 || self.idle > 5 {
            self.idle + 1
        } else {
            0
        };
        self.folders = view.tree.folders();
        self.stop_serving(&view)?;
        self.out.problems.sort();
        self.out.problems.dedup();
        Ok(std::mem::take(&mut self.out))
    }

    /// Lets files be opened that are not here, if this folder may have such files.
    fn serve_files(&mut self) -> Res<()> {
        self.on_demand = false;
        let state = self.journal.get(cloud::STATE)?.unwrap_or_default();
        if state.is_empty() {
            return Ok(());
        }
        let wished = self.journal.get(cloud::WISH)?.as_deref() == Some("1");
        let cannot =
            |e: io::Error| Stop::Needs(format!("Files cannot stay on the server only: {e}"));
        if state == cloud::ENDS || !cloud::registered(&self.root) {
            // Without it Windows drops the names of files that are not here. Nobody has deleted them. The note stays
            // until all of this is done
            self.cloud = None;
            cloud::unregister(&self.root).map_err(cannot)?;
            self.out.changed += self.bring_back()?;
            if !wished {
                return Ok(self.journal.set(cloud::STATE, "")?);
            }
            cloud::register(&self.root).map_err(cannot)?;
            self.journal.set(cloud::STATE, cloud::ON)?;
        }
        if self.cloud.is_none() {
            let give = cloud::from_server(self.api.twin(), self.hidden.join("tmp"));
            self.cloud = Some(cloud::connect(&self.root, give).map_err(cannot)?);
        }
        self.on_demand = wished;
        Ok(())
    }

    /// Takes the content of a file, or of all files in a folder, away from this computer. Only what the server has just
    /// like this goes, so it is asked first.
    pub fn free(&mut self, path: &Path) -> Res<Freed> {
        self.still_here()?;
        self.learn()?;
        self.serve_files()?;
        if !self.on_demand {
            return Err(Stop::Needs("All files of this folder are to be on this computer. That can be changed under “Synced folders”.".into()));
        }
        let mut kids: HashMap<Option<&str>, Vec<&Base>> = HashMap::new();
        for b in self.journal.base.values() {
            kids.entry(b.parent.as_deref()).or_default().push(b);
        }
        let mut freed = Freed::default();
        let mut open = vec![(None, self.root.clone())];
        while let Some((id, folder)) = open.pop() {
            for b in kids.get(&id).into_iter().flatten() {
                let at = folder.join(&b.local_name);
                if !at.starts_with(path) && !path.starts_with(&at) {
                    continue;
                }
                if b.kind == Kind::Folder {
                    open.push((Some(b.id.as_str()), at));
                    continue;
                }
                let Ok(meta) = look(&at) else {
                    continue; // It was moved or deleted a moment ago
                };
                if meta.away {
                    continue;
                }
                let there = self.journal.remote.get(&b.id);
                let Some((r, sha256)) = there
                    .filter(|r| r.sha256 == b.sha256)
                    .and_then(|r| Some((r, r.sha256.clone()?)))
                else {
                    freed
                        .kept
                        .push((at, "the server has something else, or nothing".into()));
                    continue;
                };
                let about = cloud::Known {
                    id: r.id.clone(),
                    sha256,
                    size: r.size,
                };
                match cloud::free(&at, &about) {
                    Ok(()) => {
                        freed.files += 1;
                        freed.bytes += about.size;
                    }
                    Err(e) => freed.kept.push((at, disk::why(&e))),
                }
            }
        }
        Ok(freed)
    }

    /// From somebody who began with it before the server was reached.
    pub fn serve_with(&mut self, cloud: Option<cloud::Connection>) {
        self.cloud = cloud;
    }

    fn is_wish_new(&self) -> Res<bool> {
        let state = self.journal.get(cloud::STATE)?.unwrap_or_default();
        let wished = self.journal.get(cloud::WISH)?.as_deref() == Some("1");
        Ok(!state.is_empty() && wished != self.on_demand)
    }

    /// Nobody wants it any more, and everything is here.
    fn stop_serving(&mut self, v: &View) -> Res<()> {
        if self.cloud.is_none() || self.on_demand {
            return Ok(());
        }
        let known = |n: &usize| v.owner.contains_key(n);
        let open = (0..v.tree.nodes.len())
            .any(|n| v.tree.nodes[n].unknown || v.tree.nodes[n].away && known(&n));
        if !open && self.out.changed == 0 {
            self.journal.set(cloud::STATE, cloud::ENDS)?;
            self.wait("stop_serving");
        }
        Ok(())
    }

    /// Only asks what there is, for a choice before anything is fetched.
    pub fn learn(&mut self) -> Res<()> {
        match self.pull() {
            Err(Stop::Again) => self.pull(),
            done => done,
        }
    }

    /// What this program was taking away when it was ended. A person has not deleted it.
    fn after_leaving(&mut self, v: &mut View) -> Res<()> {
        let replaced = self.journal.get(REPLACING)?.unwrap_or_default();
        if !replaced.is_empty() && v.at.get(&replaced) != Some(&At::Unknown) {
            // Ended when the old content was gone from its place and the new one was not there yet
            if v.at.get(&replaced) == Some(&At::Missing) {
                v.at.remove(&replaced);
                self.journal.forget_base(&replaced)?;
            }
            self.journal.set(REPLACING, "")?;
        }
        let leaving = self.journal.leaving()?;
        if leaving.is_empty() {
            return Ok(());
        }
        let mut later = Vec::new();
        for id in leaving {
            match v.at.get(&id) {
                Some(At::Missing) => {
                    v.at.remove(&id);
                    self.journal.forget_base(&id)?;
                }
                // Nobody can say yet whether it has gone
                Some(At::Unknown) => later.push(id),
                _ => {}
            }
        }
        Ok(self.journal.note_leaving(&later)?)
    }

    /// What somebody does not want on this computer any more. It goes only when nothing in it waits to be sent:
    /// otherwise the last changes would have no place on the server.
    fn leave_out(&mut self, v: &mut View) -> Res<()> {
        for id in self.journal.choices(choice::WISH)? {
            let whole = below(&self.journal.remote, &HashSet::from([id.clone()]));
            let ready = match v.at.get(&id).copied() {
                Some(At::Here(folder)) => self.is_sent(v, &id, folder, &whole)?,
                Some(At::Unknown) => false,
                // Deleted here. What came out of it before still has to be told.
                Some(At::Missing) => !whole
                    .iter()
                    .any(|x| matches!(v.at.get(x), Some(At::Here(_) | At::Unknown))),
                // Nothing is known about it yet. If it lies here all the same, it has to be compared first.
                None => self.lies_at(v, &id).is_none(),
            };
            if ready {
                // Somebody may have changed their mind while this took its time
                if self
                    .journal
                    .choose_if(&id, choice::WISH, choice::LEFT_OUT)?
                {
                    self.step("left out", &id);
                }
            } else if let Some(r) = self.journal.remote.get(&id) {
                let name = r.name.clone();
                self.problem(
                    name,
                    if self.view_only {
                        "It is left out on this computer as soon as nothing of your own is in it any more. This folder was shared with you for viewing, so your files and changes in it cannot be sent: move them to another place first."
                    } else {
                        "It is left out on this computer as soon as everything in it has been sent."
                    },
                );
            }
        }
        let tops = |ids: Vec<String>| ids.into_iter().collect::<HashSet<String>>();
        let out = tops(self.journal.choices(choice::LEFT_OUT)?);
        let wishes = tops(self.journal.choices(choice::WISH)?);
        self.left_out = below(&self.journal.remote, &out);
        self.wished = below(&self.journal.remote, &wishes);
        Ok(())
    }

    /// Windows cannot write every name, so `a:b` and `a_b` would both be `a_b` there. Only few are concerned, if any.
    fn find_alike(&mut self) {
        self.alike.clear();
        if HERE == System::Linux {
            return;
        }
        let mut places: HashMap<(Option<&str>, String), &str> = HashMap::new();
        for r in self.journal.remote.values() {
            let mut names = vec![local_name(&r.name, HERE)];
            if let Some(b) = self.journal.base.get(&r.id) {
                names.push(b.local_name.clone());
            }
            for name in names {
                let place = (r.parent.as_deref(), os::place_key(&name));
                let first = places.entry(place).or_insert(&r.id);
                if *first != r.id {
                    self.alike.insert(first.to_string());
                    self.alike.insert(r.id.clone());
                }
            }
        }
    }

    /// The name on this disk. If another item of the same folder has it already, this one gets a number.
    fn name_here(&self, r: &Remote) -> String {
        let first = match self.journal.base.get(&r.id) {
            Some(b) if b.name == r.name => b.local_name.clone(),
            _ => local_name(&r.name, HERE),
        };
        if !self.alike.contains(&r.id) {
            return first;
        }
        let taken = |name: &str| {
            self.alike.iter().any(|id| {
                let (Some(o), Some(b)) = (self.journal.remote.get(id), self.journal.base.get(id))
                else {
                    return false;
                };
                *id != r.id
                    && o.parent == r.parent
                    && (&b.parent, &b.name) == (&o.parent, &o.name)
                    && os::same_place(&b.local_name, name)
            })
        };
        let plain = local_name(&r.name, HERE);
        std::iter::once(first)
            .chain((2..).map(|n| numbered_name(&plain, n)))
            .find(|name| !taken(name))
            .expect("one of all numbers is free")
    }

    /// Something at the place on the disk that this item has on the server.
    fn lies_at(&self, v: &mut View, id: &str) -> Option<usize> {
        let mut names = Vec::new();
        let mut at = Some(id);
        while let Some(r) = at.and_then(|id| self.journal.remote.get(id)) {
            names.push(self.name_here(r));
            at = r.parent.as_deref();
        }
        let mut folder = 0;
        for name in names.iter().rev() {
            folder = self.candidate_any(v, folder, name)?;
        }
        Some(folder)
    }

    fn is_sent(
        &mut self,
        v: &mut View,
        top: &str,
        folder: usize,
        whole: &HashSet<String>,
    ) -> Res<bool> {
        for n in 0..v.tree.nodes.len() {
            if !v.tree.is_inside(n, folder) || !v.tree.is_there(n) {
                continue;
            }
            let node = &v.tree.nodes[n];
            if node.unknown || node.unreadable_names > 0 {
                return Ok(false);
            }
            let is_file = node.what == What::File;
            let Some(id) = v.owner.get(&n).cloned() else {
                if is_file && is_scratch(&node.name) {
                    continue;
                }
                return Ok(false);
            };
            let b = &self.journal.base[&id];
            let place_is_sent =
                b.local_name == node.name && self.parent_id(v, n) == Ok(b.parent.clone());
            if !whole.contains(&id)
                || !place_is_sent
                || (is_file && self.untouched(v, &id, n)? != Some(true))
            {
                return Ok(false);
            }
        }
        // Something that was moved out, or deleted here, is still to be told
        let told = whole.iter().all(|id| match v.at.get(id) {
            Some(At::Here(n)) => id == top || v.tree.is_inside(*n, folder),
            Some(_) => false,
            None => true,
        });
        Ok(told)
    }

    /// Is this item on the server, and wanted here?
    fn is_wanted(&self, id: &str) -> bool {
        self.journal.remote.contains_key(id) && !self.left_out.contains(id)
    }

    /// The disk may have been taken out. Then an empty folder is left, and it must not look as if all was deleted.
    fn still_here(&self) -> Res<()> {
        match look(&journal_file(&self.root)) {
            Ok(m) if m.stamp.inode == self.journal_inode => Ok(()),
            _ => Err(Stop::Needs(
                "The folder is not there any more. Is its disk connected?".into(),
            )),
        }
    }

    /// With the names on the server. What is gone there still has its last name here.
    fn path_of(&self, id: &str) -> String {
        let mut names = Vec::new();
        let mut at = Some(id);
        while let Some(id) = at {
            let (name, parent) = match (self.journal.remote.get(id), self.journal.base.get(id)) {
                (Some(r), _) => (&r.name, &r.parent),
                (None, Some(b)) => (&b.name, &b.parent),
                _ => break,
            };
            names.push(name.as_str());
            at = parent.as_deref();
        }
        names.reverse();
        names.join("/")
    }

    /// Before each piece of a file. An error: it has to rest.
    fn passing(&self, path: &str, sending: bool, done: u64, total: u64) -> Result<(), Trouble> {
        if self.line.has_to_wait(total) {
            return Err(Trouble::Later);
        }
        if self.halt.load(Ordering::SeqCst) {
            return Err(Trouble::Server(api::Error::Later("paused".into())));
        }
        if let Some(tell) = &self.tell {
            tell(Report::Passing {
                path: path.to_string(),
                sending,
                done,
                total,
            });
        }
        Ok(())
    }

    /// Something was changed, here or on the server.
    fn step(&mut self, what: &'static str, id: &str) {
        self.out.changed += 1;
        if let Some(tell) = &self.tell {
            let path = self.path_of(id);
            tell(Report::Did { what, path });
        }
        if self.options.verbose {
            let place = |parent: &Option<String>, name: &str| {
                let above = parent.as_ref().and_then(|p| self.journal.remote.get(p));
                format!("{}/{name}", above.map_or("", |p| &p.name))
            };
            let here = self.journal.base.get(id).map(|b| place(&b.parent, &b.name));
            let there = self
                .journal
                .remote
                .get(id)
                .map(|r| place(&r.parent, &r.name));
            println!("  {what}: {:.4} here {here:?}, server {there:?}", id);
        }
    }

    /// Not now. The next look decides again.
    fn wait(&mut self, why: &str) {
        self.out.waiting += 1;
        if self.options.verbose {
            println!("  waits: {why}");
        }
    }

    /// A file that nobody can compare at the moment.
    fn wait_for(&mut self, v: &View, n: usize, why: &str) {
        if !v.refused.contains(&n) {
            self.wait(why);
        }
    }

    fn problem(&mut self, path: impl Into<String>, text: impl Into<String>) {
        self.out.problems.push(Problem {
            path: path.into(),
            text: text.into(),
        });
    }

    /// Not again at once: each time a little later.
    fn hold(&mut self, place: &str, path: String, text: String) {
        let tries = self.held.get(place).map_or(1, |h| h.1 + 1);
        let wait = Duration::from_secs(30 << tries.min(7));
        let problem = Problem { path, text };
        self.out.problems.push(problem.clone());
        self.held
            .insert(place.to_string(), (Instant::now() + wait, tries, problem));
    }

    fn is_held(&mut self, place: &str) -> bool {
        match self.held.get(place) {
            Some((until, _, problem)) if Instant::now() < *until => {
                self.out.problems.push(problem.clone());
                true
            }
            _ => false,
        }
    }

    // ── What the server says ──

    fn pull(&mut self) -> Res<()> {
        let mut cursor = self.journal.get("cursor")?;
        let mut whole = cursor.is_none();
        let mut news: Vec<(String, Option<Remote>)> = Vec::new();
        loop {
            match self.api.changes(cursor.as_deref()) {
                Ok(page) => {
                    for c in page.changes {
                        news.push((c.id, c.item.as_ref().map(Remote::from)));
                    }
                    if !page.has_more {
                        // The same item can come twice; the last word counts
                        let mut last: HashMap<String, Option<Remote>> = HashMap::new();
                        for (id, item) in news {
                            last.insert(id, item);
                        }
                        point("before-news");
                        self.journal
                            .apply(last.into_iter().collect(), whole, &page.cursor)?;
                        return Ok(());
                    }
                    cursor = Some(page.cursor);
                }
                Err(api::Error::StartOver) => {
                    self.journal.forget_cursor()?;
                    news.clear();
                    cursor = None;
                    whole = true;
                }
                Err(api::Error::GenerationChanged) => {
                    // What this device believes may be newer than what the server has now. So nothing is believed:
                    // equal files are found equal, different ones stay side by side, and nothing is deleted.
                    self.api.expect_generation(None);
                    let generation = self.api.generation()?;
                    self.journal.forget_all(&generation)?;
                    self.cloud = None; // It still asks as before
                    self.api.expect_generation(Some(generation));
                    news.clear();
                    cursor = None;
                    whole = true;
                }
                Err(api::Error::Refused { status: 404, .. }) => {
                    let more = if self
                        .journal
                        .get(cloud::STATE)?
                        .unwrap_or_default()
                        .is_empty()
                    {
                        ""
                    } else {
                        " Files that are online only cannot be opened any more."
                    };
                    return Err(Stop::Needs(match self.api.place {
                        Place::Space(_) => "You have no access to these files any more. The files on this computer stay as they are.",
                        Place::Share(_) => "This folder is not shared with you any more, or you have it in another way now, for example inside a larger one. The files on this computer stay as they are.",
                    }.to_string() + more));
                }
                Err(e) => return Err(e.into()),
            }
        }
    }

    // ── What lies on the disk ──

    fn look(&mut self) -> Res<View> {
        let tree = Tree::read(&self.root)?;
        let mut view = View {
            tree,
            at: HashMap::new(),
            owner: HashMap::new(),
            hashes: HashMap::new(),
            refused: HashSet::new(),
            keys: HashMap::new(),
        };
        self.recognise(&mut view);
        Ok(view)
    }

    /// First by the place, then by what the disk calls the file itself: so a file that was moved is found again.
    fn recognise(&self, v: &mut View) {
        let mut kids: HashMap<Option<&str>, Vec<&Base>> = HashMap::new();
        for b in self.journal.base.values() {
            kids.entry(b.parent.as_deref()).or_default().push(b);
        }
        let fits = |b: &Base, what: What| match b.kind {
            Kind::File => what == What::File,
            Kind::Folder => what == What::Folder,
        };
        // Another known file may have taken the name of this one. A program that saves a new file under the old name
        // is something else: nobody knows that file yet, so it is new content for the old one.
        let known: HashMap<(u64, i64), &str> = self
            .journal
            .base
            .values()
            .filter(|b| b.stamp.born != 0)
            .map(|b| ((b.stamp.inode, b.stamp.born), b.id.as_str()))
            .collect();
        let is_other = |b: &Base, s: Stamp| {
            s.inode != b.stamp.inode
                && known
                    .get(&(s.inode, s.born))
                    .is_some_and(|id| *id != b.id.as_str())
        };
        let mut open: Vec<(Option<&str>, usize)> = vec![(None, 0)];
        for (id, &at) in &v.tree.moving {
            if let Some(b) = self
                .journal
                .base
                .get(id)
                .filter(|b| fits(b, v.tree.nodes[at].what))
            {
                v.at.insert(id.clone(), At::Here(at));
                v.owner.insert(at, id.clone());
                open.push((Some(&b.id), at));
            }
        }
        let mut by_inode: HashMap<u64, Vec<usize>> = HashMap::new();
        for (at, node) in v.tree.nodes.iter().enumerate().skip(1) {
            by_inode.entry(node.stamp.inode).or_default().push(at);
        }
        // Its folder is not known any more, for example because the program was ended in between
        // With the file that lies at its old place, if that is another known one
        let mut lost: VecDeque<(&Base, Option<usize>)> = self
            .journal
            .base
            .values()
            .filter(|b| {
                b.parent
                    .as_ref()
                    .is_some_and(|p| !self.journal.base.contains_key(p))
            })
            .map(|b| (b, None))
            .collect();
        // Not found anywhere else, although another known file lies at their place
        let mut replaced: VecDeque<(&Base, usize)> = VecDeque::new();
        loop {
            while let Some((parent, here)) = open.pop() {
                for &b in kids.get(&parent).map_or(&[][..], |k| k) {
                    if v.at.contains_key(&b.id) {
                        continue;
                    }
                    match v.tree.child(here, &b.local_name) {
                        Some(n)
                            if !v.owner.contains_key(&n)
                                && fits(b, v.tree.nodes[n].what)
                                && !is_other(b, v.tree.nodes[n].stamp) =>
                        {
                            v.at.insert(b.id.clone(), At::Here(n));
                            v.owner.insert(n, b.id.clone());
                            open.push((Some(&b.id), n));
                        }
                        Some(n) if v.tree.nodes[n].what == What::Other => {
                            self.mark_unknown(v, &kids, &b.id)
                        }
                        _ if v.tree.nodes[here].unknown => self.mark_unknown(v, &kids, &b.id),
                        Some(n) if fits(b, v.tree.nodes[n].what) => lost.push_back((b, Some(n))),
                        _ => lost.push_back((b, None)),
                    }
                }
            }
            let Some((b, place)) = lost.pop_front() else {
                // All others have found their files. Whoever put a known file over this one, or made two equal files
                // one, has given it new content; it is still the same item.
                let Some((b, n)) = replaced.pop_front() else {
                    break;
                };
                if v.at.contains_key(&b.id) {
                    continue;
                }
                if v.owner.contains_key(&n) {
                    v.at.insert(b.id.clone(), At::Missing);
                } else {
                    v.at.insert(b.id.clone(), At::Here(n));
                    v.owner.insert(n, b.id.clone());
                }
                continue;
            };
            if v.at.contains_key(&b.id) {
                continue;
            }
            let moved = by_inode.get(&b.stamp.inode).and_then(|all| {
                all.iter().copied().find(|&n| {
                    let node = &v.tree.nodes[n];
                    let same = if b.stamp.born != 0 && node.stamp.born != 0 {
                        b.stamp.born == node.stamp.born
                    } else {
                        // The number of a deleted file is given to the next one
                        b.kind == Kind::File
                            && b.stamp.size == node.stamp.size
                            && b.stamp.mtime == node.stamp.mtime
                    };
                    same && fits(b, node.what) && !v.owner.contains_key(&n)
                })
            });
            if v.tree.unreadable.contains(&(b.stamp.inode, b.stamp.born)) {
                // It has a name now that is no valid text. That is no reason to delete it anywhere.
                self.mark_unknown(v, &kids, &b.id);
                continue;
            }
            if let Some(n) = moved {
                v.at.insert(b.id.clone(), At::Here(n));
                v.owner.insert(n, b.id.clone());
                open.push((Some(&b.id), n));
            } else if let (Some(n), Kind::File) = (place, b.kind) {
                replaced.push_back((b, n));
            } else {
                v.at.insert(b.id.clone(), At::Missing);
                // What was inside may have been moved out before
                lost.extend(
                    kids.get(&Some(b.id.as_str()))
                        .into_iter()
                        .flatten()
                        .map(|b| (*b, None)),
                );
            }
        }
        // Folders that lie inside each other in a circle. That cannot be, so nothing is said about them.
        for id in self.journal.base.keys() {
            v.at.entry(id.clone()).or_insert(At::Unknown);
        }
    }

    fn mark_unknown(&self, v: &mut View, kids: &HashMap<Option<&str>, Vec<&Base>>, id: &str) {
        let mut open = vec![id.to_string()];
        while let Some(id) = open.pop() {
            open.extend(
                kids.get(&Some(id.as_str()))
                    .into_iter()
                    .flatten()
                    .map(|b| b.id.clone()),
            );
            v.at.entry(id).or_insert(At::Unknown);
        }
    }

    /// The checksum of a file as it was in this look.
    fn hash(&mut self, v: &mut View, n: usize) -> Option<String> {
        if let Some(known) = v.hashes.get(&n) {
            return known.clone();
        }
        let path = v.tree.path(n);
        let found = if v.tree.nodes[n].away {
            cloud::known(&path).map(|k| Some(k.sha256))
        } else {
            hash_file(&path, v.tree.nodes[n].stamp)
        };
        let hash = match found {
            Ok(hash) => hash,
            Err(e) => {
                let shown = v.tree.shown(n);
                self.problem(shown, format!("It cannot be read: {}", disk::why(&e)));
                v.refused.insert(n);
                None
            }
        };
        v.hashes.insert(n, hash.clone());
        hash
    }

    /// Is this file still what both sides had? `None`: nobody can say at the moment.
    fn untouched(&mut self, v: &mut View, id: &str, n: usize) -> Res<Option<bool>> {
        let b = &self.journal.base[id];
        let stamp = v.tree.nodes[n].stamp;
        if stamp == b.stamp {
            return Ok(Some(true));
        }
        if stamp.size != b.stamp.size {
            return Ok(Some(false));
        }
        let mut b = b.clone();
        let differs = (stamp, b.sha256.clone());
        if self.differs.get(id) == Some(&differs) {
            return Ok(Some(false));
        }
        let Some(hash) = self.hash(v, n) else {
            return Ok(None);
        };
        if Some(&hash) != b.sha256.as_ref() {
            self.differs.insert(id.to_string(), differs);
            return Ok(Some(false));
        }
        b.stamp = stamp; // Only touched, not changed
        self.journal.save_base(b)?;
        Ok(Some(true))
    }

    /// Files whose sending was finished while the answer got lost. They have to be known before anything is fetched:
    /// if such a file was moved on the server since, it would come here a second time.
    fn recall(&mut self, v: &mut View) -> Res<()> {
        let begun = self.journal.uploads()?;
        if begun.is_empty() {
            return Ok(());
        }
        let mut places: HashMap<String, usize> = HashMap::new();
        for n in 1..v.tree.nodes.len() {
            if v.tree.nodes[n].what == What::File && !v.owner.contains_key(&n) {
                places.insert(format!("new {}", v.tree.shown(n)), n);
            }
        }
        for (place, id, note) in begun {
            let Some(&n) = places.get(&place) else {
                continue; // New content for a known file: that is settled when it is sent
            };
            let stamp = v.tree.nodes[n].stamp;
            if !note.ends_with(&format!("{stamp:?}")) {
                continue;
            }
            match self.api.upload_state(&id) {
                Ok(state) if state.finished => {}
                Ok(_) => continue,
                Err(e) if e.code() == "NOT_FOUND" => {
                    self.journal.end_upload(&place)?;
                    continue;
                }
                Err(api::Error::Failed(_) | api::Error::Refused { .. }) => continue,
                Err(e) => return Err(e.into()),
            }
            let Some(sha256) = self.hash(v, n) else {
                continue;
            };
            match self.api.complete(&id, &sha256) {
                Ok(item) if !self.journal.base.contains_key(&item.id) => {
                    let r = Remote::from(&item);
                    self.adopt(v, &r, n)?;
                    self.journal.end_upload(&place)?;
                    self.step("was sent before", &r.id);
                }
                Ok(_) | Err(api::Error::Refused { .. }) => self.journal.end_upload(&place)?,
                Err(api::Error::Failed(_)) => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    // ── From the server to the disk ──

    fn down(&mut self, v: &mut View) -> Res<()> {
        self.take_away(v, false)?;
        let downloads = self.arrange(v)?;
        if !v.tree.moving.is_empty() {
            // A folder that is gone may have given way to something that was in it. Empty by now, it finds no new place
            self.take_away(v, false)?;
        }
        self.settle_moving(v)?;
        self.take_away(v, true)?;
        let mut wishes = self.journal.choices(choice::WISH)?;
        let mut skipped = false;
        for id in downloads {
            // Fetching can take hours, and somebody may leave something out meanwhile, or want only the names
            if cloud::POSSIBLE && self.is_wish_new()? {
                self.wait("files on demand");
                break;
            }
            let now = self.journal.choices(choice::WISH)?;
            if now != wishes {
                self.wished = below(&self.journal.remote, &now.iter().cloned().collect());
                wishes = now;
            }
            if self.wished.contains(&id) && !self.journal.base.contains_key(&id) {
                skipped = true;
                continue;
            }
            self.fetch(v, &id)?;
        }
        if skipped {
            self.wait("left out while files were fetched");
        }
        Ok(())
    }

    /// What is gone on the server. Files that were changed here stay, and are sent as new ones.
    /// `last`: folders that are not empty by now stay as well.
    fn take_away(&mut self, v: &mut View, last: bool) -> Res<()> {
        let mut gone: Vec<(usize, String)> = Vec::new();
        for id in self.journal.base.keys() {
            if self.is_wanted(id) {
                continue;
            }
            let depth = match v.at.get(id) {
                Some(At::Here(n)) => v.tree.path(*n).components().count(),
                _ => 0,
            };
            gone.push((depth, id.clone()));
        }
        gone.sort_by(|a, b| b.cmp(a)); // The deepest first
        let leaving: Vec<String> = gone
            .iter()
            .map(|(_, id)| id)
            .filter(|id| self.journal.remote.contains_key(*id))
            .cloned()
            .collect();
        let noted = self.journal.leaving()?; // Still open from before
        if !leaving.is_empty() {
            let all: HashSet<String> = leaving.iter().chain(&noted).cloned().collect();
            self.journal
                .note_leaving(&all.into_iter().collect::<Vec<_>>())?;
        }
        for (_, id) in gone {
            let n = match v.at.get(&id) {
                Some(At::Here(n)) => *n,
                Some(At::Unknown) => continue,
                _ => {
                    self.journal.forget_base(&id)?;
                    continue;
                }
            };
            let stays_there = self.journal.remote.contains_key(&id);
            if stays_there && !self.view_only && !self.tidying && self.is_moved(v, &id, n) {
                // Somebody has put it somewhere else while its folder was leaving. That is sent first.
                self.wait("moved out of what is leaving");
                continue;
            }
            if v.tree.nodes[n].what == What::File {
                match self.untouched(v, &id, n)? {
                    Some(true) => {
                        if !self.throw_away(v, n)? {
                            continue;
                        }
                        self.step("gone on the server", &id);
                    }
                    // On its way, and changed here: first it finds its place again, as long as its name is known
                    Some(false) if v.tree.nodes[n].parent.is_none() => continue,
                    Some(false) => {
                        self.step("gone on the server", &id);
                    }
                    None => {
                        self.wait_for(v, n, "take_away");
                        continue;
                    }
                }
            } else {
                let inside = v.tree.children(n);
                let only_scratch = !inside.is_empty()
                    && inside.iter().all(|&c| {
                        v.tree.nodes[c].what == What::File
                            && !v.owner.contains_key(&c)
                            && is_scratch(&v.tree.nodes[c].name)
                    });
                // Each of them by itself: something else may have come into the folder since the last look
                if only_scratch && last {
                    for c in inside {
                        self.throw_away(v, c)?;
                    }
                }
                let empty = v.tree.children(n).is_empty()
                    && !v.tree.nodes[n].unknown
                    && v.tree.nodes[n].unreadable_names == 0;
                let done = if empty {
                    // Refuses if something has come in meanwhile
                    match fs::remove_dir(v.tree.path(n)) {
                        Ok(()) => {
                            v.tree.removed(n);
                            true
                        }
                        Err(_) => false,
                    }
                } else {
                    false
                };
                if !done && !last {
                    continue;
                }
                let holds_more = stays_there
                    && !done
                    && (v.tree.nodes.iter().enumerate().any(|(i, node)| {
                        i != n
                            && (node.unknown || v.owner.contains_key(&i))
                            && v.tree.is_inside(i, n)
                            && v.tree.is_there(i)
                    }) || v.tree.nodes[n].unknown);
                if holds_more {
                    self.wait("something in it cannot leave yet");
                    continue;
                }
                self.step("gone on the server", &id);
            }
            v.owner.remove(&n);
            v.at.remove(&id);
            self.journal.forget_base(&id)?;
        }
        if !leaving.is_empty() {
            self.journal.note_leaving(&noted)?;
        }
        Ok(())
    }

    /// Here it is in another place, or has another name, than this program has given it.
    fn is_moved(&self, v: &View, id: &str, n: usize) -> bool {
        let node = &v.tree.nodes[n];
        let b = &self.journal.base[id];
        let parent = node.parent.filter(|p| *p != 0).map(|p| v.owner.get(&p));
        node.parent.is_some()
            && (node.name != b.local_name
                || parent.map(|p| p.cloned()) != b.parent.clone().map(Some))
    }

    /// Folders first: everything finds its place. Gives back which files have to be fetched.
    fn arrange(&mut self, v: &mut View) -> Res<Vec<String>> {
        let mut kids: HashMap<Option<String>, Vec<String>> = HashMap::new();
        for r in self.journal.remote.values() {
            kids.entry(r.parent.clone()).or_default().push(r.id.clone());
        }
        for list in kids.values_mut() {
            list.sort_by(|a, b| {
                self.journal.remote[a]
                    .name
                    .cmp(&self.journal.remote[b].name)
            });
        }
        // Folders with something new inside are needed again, even if they were deleted here
        let mut needed: HashSet<String> = HashSet::new();
        for r in self.journal.remote.values() {
            let news = match self.journal.base.get(&r.id) {
                None => true,
                Some(b) => {
                    (b.version != r.version && b.sha256 != r.sha256)
                        // Somebody has put it in there, and it is still here
                        || (b.parent != r.parent && v.at.get(&r.id) != Some(&At::Missing))
                }
            };
            let mut up = if news { r.parent.clone() } else { None };
            while let Some(p) = up {
                up = self.journal.remote.get(&p).and_then(|x| x.parent.clone());
                if !needed.insert(p) {
                    break;
                }
            }
        }
        // A folder that is to be left out is made all the same if something that lies here has to go into it.
        // Only then can both leave together.
        let mut way_in: HashSet<String> = HashSet::new();
        if !self.wished.is_empty() {
            for (id, r) in &self.journal.remote {
                let moves = self.journal.base.get(id).is_some_and(|b| {
                    b.parent != r.parent && matches!(v.at.get(id), Some(At::Here(_)))
                });
                let mut up = if moves { r.parent.clone() } else { None };
                while let Some(p) = up {
                    up = self.journal.remote.get(&p).and_then(|x| x.parent.clone());
                    way_in.insert(p);
                }
            }
        }
        self.way_in = way_in;
        let mut downloads = Vec::new();
        let mut open: VecDeque<String> = kids.remove(&None).unwrap_or_default().into();
        while let Some(id) = open.pop_front() {
            if self.left_out.contains(&id) {
                continue;
            }
            if self.arrange_one(v, &id, &needed, &mut downloads)? {
                open.extend(kids.remove(&Some(id)).unwrap_or_default());
            }
        }
        if !self.on_demand {
            // Everything is wanted here again
            for (&n, id) in &v.owner {
                let node = &v.tree.nodes[n];
                if node.away
                    && node.parent.is_some()
                    && self.is_wanted(id)
                    && !downloads.contains(id)
                {
                    downloads.push(id.clone());
                }
            }
        }
        Ok(downloads)
    }

    /// Where the folder of an item is on the disk. `None`: it is not there.
    fn folder_at(&self, v: &View, parent: Option<&str>) -> Option<usize> {
        match parent {
            None => Some(0),
            Some(p) => match v.at.get(p) {
                Some(At::Here(n)) => Some(*n),
                _ => None,
            },
        }
    }

    /// False: what lies inside cannot be arranged either.
    fn arrange_one(
        &mut self,
        v: &mut View,
        id: &str,
        needed: &HashSet<String>,
        downloads: &mut Vec<String>,
    ) -> Res<bool> {
        let r = self.journal.remote[id].clone();
        if v.at.get(id) == Some(&At::Missing) {
            let b = self.journal.base[id].clone();
            let changed = r.kind == Kind::File && b.version != r.version && b.sha256 != r.sha256;
            if !changed && !needed.contains(id) {
                // Deleted here. That is sent later, from the place where it is now. Its folder may be deleted as well.
                if b.parent != r.parent || b.name != r.name || b.version != r.version {
                    self.journal.save_base(Base {
                        local_name: self.name_here(&r),
                        parent: r.parent,
                        name: r.name,
                        version: r.version,
                        ..b
                    })?;
                }
                return Ok(true);
            }
        }
        let Some(folder) = self.folder_at(v, r.parent.as_deref()) else {
            return Ok(false);
        };
        // A name from the server must never lead out of the folder
        let harmless = server_name(&r.name).is_ok_and(|n| n == r.name)
            && !(folder == 0 && name_key(&r.name) == HIDDEN);
        if !harmless {
            self.problem(
                r.name.clone(),
                "This name cannot be used on this computer, so it stays on the server.",
            );
            return Ok(false);
        }
        if let Some(b) = self.journal.base.get(id).cloned() {
            match v.at.get(id).copied().unwrap_or(At::Unknown) {
                At::Unknown => return Ok(false),
                At::Missing => {
                    self.journal.forget_base(id)?;
                }
                At::Here(n) => {
                    let moved = b.parent != r.parent || b.name != r.name;
                    if (moved || v.tree.nodes[n].parent.is_none()) && !self.place(v, id)? {
                        return Ok(false);
                    }
                    if r.kind == Kind::File && b.version != r.version {
                        self.news_for(v, &r, n, downloads)?;
                    }
                    return Ok(true);
                }
            }
        }
        self.welcome(v, &r, folder, downloads)
    }

    /// The file has other content on the server.
    fn news_for(
        &mut self,
        v: &mut View,
        r: &Remote,
        n: usize,
        downloads: &mut Vec<String>,
    ) -> Res<()> {
        let mut b = self.journal.base[&r.id].clone();
        if b.sha256 == r.sha256 {
            b.version = r.version.clone();
            return Ok(self.journal.save_base(b)?);
        }
        match self.untouched(v, &r.id, n)? {
            None => self.wait_for(v, n, "news_for"),
            Some(true) => downloads.push(r.id.clone()),
            Some(false) => {
                let Some(hash) = self.hash(v, n) else {
                    self.wait_for(v, n, "news_for");
                    return Ok(());
                };
                if Some(&hash) == r.sha256.as_ref() {
                    // Both made the same change
                    b.version = r.version.clone();
                    b.sha256 = r.sha256.clone();
                    b.stamp = v.tree.nodes[n].stamp;
                    self.journal.save_base(b)?;
                } else if self.line.has_to_wait(r.size) {
                    // It keeps its name until the other one can come
                    self.out.later.push(v.tree.shown(n));
                } else {
                    // First forgotten, then renamed: after a power cut in between, it is found as two files with one name
                    self.journal.forget_base(&r.id)?;
                    v.owner.remove(&n);
                    v.at.remove(&r.id);
                    point("before-aside");
                    if self.step_aside(v, n)? {
                        point("after-conflict");
                        downloads.push(r.id.clone());
                    }
                }
            }
        }
        Ok(())
    }

    /// Something that this device does not know yet. Perhaps it lies here already.
    fn welcome(
        &mut self,
        v: &mut View,
        r: &Remote,
        folder: usize,
        downloads: &mut Vec<String>,
    ) -> Res<bool> {
        let name = self.name_here(r);
        if let Some(n) = self.candidate(v, folder, &name) {
            if let Some(owner) = v.owner.get(&n).cloned() {
                if !self.aside_to_moving(v, n, &owner)? {
                    return Ok(false);
                }
            } else {
                match (r.kind, v.tree.nodes[n].what) {
                    (_, What::Other) => {
                        let shown = v.tree.shown(n);
                        self.problem(shown, "Something with this name is on the server, but here it is a link or a device.");
                        return Ok(false);
                    }
                    (Kind::Folder, What::Folder) => {
                        return self.adopt_as(v, r, n, folder, &name);
                    }
                    (Kind::File, What::File) => {
                        let same_size = v.tree.nodes[n].stamp.size == r.size;
                        let hash = if same_size { self.hash(v, n) } else { None };
                        if same_size && hash.is_none() {
                            self.wait_for(v, n, "welcome");
                            return Ok(false);
                        }
                        if hash.is_some() && hash == r.sha256 {
                            return self.adopt_as(v, r, n, folder, &name);
                        }
                        if self.line.has_to_wait(r.size) {
                            self.out.later.push(v.tree.shown(n));
                            return Ok(false);
                        }
                        if !self.step_aside(v, n)? {
                            return Ok(false);
                        }
                    }
                    _ => {
                        if r.kind == Kind::File && self.line.has_to_wait(r.size) {
                            self.out.later.push(v.tree.shown(n));
                            return Ok(false);
                        }
                        if !self.step_aside(v, n)? {
                            return Ok(false);
                        }
                    }
                }
            }
        }
        if self.wished.contains(&r.id) && !self.way_in.contains(&r.id) {
            return Ok(false);
        }
        if r.kind == Kind::File {
            downloads.push(r.id.clone());
            return Ok(true);
        }
        let path = v.tree.path(folder).join(&name);
        let made = fs::create_dir(&path)
            .and_then(|()| os::sync_folder(path.parent().unwrap_or(&self.root)))
            .and_then(|()| look(&path));
        match made {
            Err(e) => {
                let shown = self.shown(&path);
                self.problem(shown, format!("The folder cannot be made: {e}"));
                Ok(false)
            }
            Ok(meta) => {
                point("after-folder");
                let n = v.tree.add(scan::Node {
                    name,
                    parent: Some(folder),
                    what: What::Folder,
                    stamp: meta.stamp,
                    away: false,
                    unknown: false,
                    unreadable_names: 0,
                });
                self.adopt(v, r, n)?;
                self.step("new folder from the server", &r.id);
                Ok(true)
            }
        }
    }

    /// What has this name here, or one that the server takes for the same.
    fn candidate(&self, v: &mut View, folder: usize, name: &str) -> Option<usize> {
        v.tree.in_the_way(folder, name).or_else(|| {
            let key = name_key(&server_name(name).ok()?);
            let names = v.keys.entry(folder).or_insert_with(|| {
                let mut names: HashMap<String, Vec<usize>> = HashMap::new();
                for n in v.tree.children(folder) {
                    if let Ok(name) = server_name(&v.tree.nodes[n].name) {
                        names.entry(name_key(&name)).or_default().push(n);
                    }
                }
                names
            });
            names.get(&key)?.iter().copied().find(|n| {
                !v.owner.contains_key(n)
                    && v.tree.nodes[*n].parent == Some(folder)
                    && server_name(&v.tree.nodes[*n].name).is_ok_and(|x| name_key(&x) == key)
            })
        })
    }

    /// As `candidate`, also something that is known.
    fn candidate_any(&self, v: &mut View, folder: usize, name: &str) -> Option<usize> {
        self.candidate(v, folder, name)
            .filter(|n| v.tree.is_there(*n))
    }

    /// It lay here before, perhaps with other capital letters. Then it gets the name from the server.
    fn adopt_as(
        &mut self,
        v: &mut View,
        r: &Remote,
        n: usize,
        folder: usize,
        name: &str,
    ) -> Res<bool> {
        if v.tree.nodes[n].name != name {
            let before = v.tree.nodes[n].stamp;
            if !self.shift(v, n, Some(folder), name)? {
                return Ok(false);
            }
            self.step("spelled as on the server", &r.id);
            v.tree.nodes[n].stamp = v.tree.nodes[n].stamp.if_only_moved(before);
        }
        self.adopt(v, r, n)?;
        Ok(true)
    }

    /// From now on this file is that item.
    fn adopt(&mut self, v: &mut View, r: &Remote, n: usize) -> Res<()> {
        let node = &v.tree.nodes[n];
        self.journal.save_base(Base {
            id: r.id.clone(),
            parent: r.parent.clone(),
            name: r.name.clone(),
            local_name: node.name.clone(),
            kind: r.kind,
            version: r.version.clone(),
            sha256: r.sha256.clone(),
            stamp: node.stamp,
        })?;
        v.at.insert(r.id.clone(), At::Here(n));
        v.owner.insert(n, r.id.clone());
        Ok(())
    }

    /// Brings an item to the place that it has on the server. False: that was not possible.
    fn place(&mut self, v: &mut View, id: &str) -> Res<bool> {
        let Some(r) = self.journal.remote.get(id).cloned() else {
            return Ok(false);
        };
        let mut b = self.journal.base[id].clone();
        let (Some(At::Here(n)), Some(folder)) = (
            v.at.get(id).copied(),
            self.folder_at(v, r.parent.as_deref()),
        ) else {
            return Ok(false);
        };
        let name = self.name_here(&r);
        let there = v.tree.nodes[n].parent == Some(folder) && v.tree.nodes[n].name == name;
        if !there {
            if v.tree.is_inside(folder, n) {
                // Here somebody has put the new folder into this item. The places on the server fit together.
                let mut above = Vec::new();
                let mut up = r.parent.clone();
                while let Some(p) = up {
                    up = self.journal.remote.get(&p).and_then(|x| x.parent.clone());
                    above.push(p);
                }
                for p in above.iter().rev() {
                    if !self.place(v, p)? {
                        return Ok(false);
                    }
                }
                if v.tree.is_inside(folder, n) {
                    return Ok(false);
                }
            }
            if let Some(other) = v.tree.in_the_way(folder, &name).filter(|x| *x != n) {
                let free = match v.owner.get(&other).cloned() {
                    Some(owner) => self.aside_to_moving(v, other, &owner)?,
                    None => self.step_aside(v, other)?,
                };
                if !free {
                    return Ok(false);
                }
            }
            let before = v.tree.nodes[n].stamp;
            if !self.shift(v, n, Some(folder), &name)? {
                return Ok(false);
            }
            point("after-move");
            if before == b.stamp {
                b.stamp = v.tree.nodes[n].stamp.if_only_moved(before);
            }
            self.step("moved here", id);
        }
        b.parent = r.parent;
        b.name = r.name;
        b.local_name = name;
        self.journal.save_base(b)?;
        Ok(true)
    }

    /// Moves something on the disk, never over something else.
    fn shift(&mut self, v: &mut View, n: usize, folder: Option<usize>, name: &str) -> Res<bool> {
        let from = v.tree.path(n);
        let to = match folder {
            Some(f) => v.tree.path(f).join(name),
            None => self.hidden.join(MOVING).join(name),
        };
        match disk::move_to(&from, &to).and_then(|()| look(&to)) {
            Ok(meta) => {
                v.tree.moved(n, folder, name);
                v.tree.nodes[n].stamp = meta.stamp;
                Ok(true)
            }
            Err(e) => {
                if e.kind() == io::ErrorKind::AlreadyExists || e.kind() == io::ErrorKind::NotFound {
                    self.wait("shift"); // Somebody was faster. The next look will tell.
                } else {
                    let shown = self.shown(&from);
                    self.problem(shown, format!("It cannot be moved: {}", disk::why(&e)));
                }
                Ok(false)
            }
        }
    }

    /// Another item needs this place, and this one will find its own in a moment.
    fn aside_to_moving(&mut self, v: &mut View, n: usize, id: &str) -> Res<bool> {
        let before = v.tree.nodes[n].stamp;
        if !self.shift(v, n, None, id)? {
            return Ok(false);
        }
        point("after-aside");
        if before == self.journal.base[id].stamp {
            let mut b = self.journal.base[id].clone();
            b.stamp = v.tree.nodes[n].stamp.if_only_moved(before);
            self.journal.save_base(b)?;
        }
        Ok(true)
    }

    fn settle_moving(&mut self, v: &mut View) -> Res<()> {
        let mut waiting: Vec<(String, usize)> = v
            .tree
            .moving
            .iter()
            .map(|(id, n)| (id.clone(), *n))
            .collect();
        waiting.sort();
        for (id, n) in waiting {
            if self.is_wanted(&id) && self.journal.base.contains_key(&id) && self.place(v, &id)? {
                continue;
            }
            // Nobody knows where it belongs. It goes back among the files, under a name of its own.
            let wanted = self
                .journal
                .base
                .get(&id)
                .map_or_else(|| id.clone(), |b| b.local_name.clone());
            let folder = self
                .journal
                .base
                .get(&id)
                .and_then(|b| self.folder_at(v, b.parent.as_deref()))
                .filter(|f| !v.tree.is_inside(*f, n))
                .unwrap_or(0);
            let name = self.free_name(v, folder, &wanted);
            if self.shift(v, n, Some(folder), &name)? {
                self.step("found its place", &id);
                if !self.journal.remote.contains_key(&id) {
                    v.owner.remove(&n);
                    v.at.remove(&id);
                    self.journal.forget_base(&id)?;
                }
            }
        }
        Ok(())
    }

    fn free_name(&self, v: &View, folder: usize, name: &str) -> String {
        if v.tree.in_the_way(folder, name).is_none() {
            return name.to_string();
        }
        self.conflict_name(v, folder, name)
    }

    fn conflict_name(&self, v: &View, folder: usize, name: &str) -> String {
        let when = disk::day_and_time(disk::now_millis());
        let path = v.tree.path(folder);
        (1..)
            .map(|n| conflict_name(name, &self.device, &when, n))
            .find(|c| v.tree.child(folder, c).is_none() && look(&path.join(c)).is_err())
            .expect("one of all numbers is free")
    }

    /// The version of this device gets a name of its own, and is sent as a new file.
    fn step_aside(&mut self, v: &mut View, n: usize) -> Res<bool> {
        let folder = v.tree.nodes[n].parent.unwrap_or(0);
        let name = self.conflict_name(v, folder, &v.tree.nodes[n].name.clone());
        v.hashes.remove(&n);
        let done = self.shift(v, n, Some(folder), &name)?;
        if done {
            self.step("second version kept", "");
        }
        Ok(done)
    }

    fn shown(&self, path: &Path) -> String {
        os::shown(path.strip_prefix(&self.root).unwrap_or(path))
    }

    // ── The trash of this folder ──

    fn trash_folder(&mut self) -> io::Result<PathBuf> {
        if let Some(there) = &self.trash {
            return Ok(there.clone());
        }
        let dir = new_trash(&self.root)?;
        self.trash = Some(dir.clone());
        Ok(dir)
    }

    /// Where a file goes that is taken away, with its folders.
    fn place_in_trash(&mut self, path: &Path) -> io::Result<PathBuf> {
        let below = path.strip_prefix(&self.root).unwrap_or(path);
        for _ in 0..3 {
            let to = self.trash_folder()?.join(below);
            let ready = to.parent().map_or(Ok(()), fs::create_dir_all);
            if ready.is_ok() && look(&to).is_err() {
                return Ok(to);
            }
            self.trash = None; // Something with this name was thrown away a moment ago: another folder for this one
        }
        Err(io::Error::other("there is no free place in the trash"))
    }

    fn throw_away(&mut self, v: &mut View, n: usize) -> Res<bool> {
        let path = v.tree.path(n);
        let seen = v.tree.nodes[n].stamp;
        let is_file = v.tree.nodes[n].what == What::File;
        let same = |at: &Path| -> io::Result<bool> {
            let now = look(at)?.stamp;
            Ok(!is_file || now.if_only_moved(seen) == now)
        };
        let done = same(&path).and_then(|unchanged| {
            if !unchanged {
                return Ok(false);
            }
            let to = self.place_in_trash(&path)?;
            disk::move_to(&path, &to)?;
            if same(&to)? {
                drop_name(&to);
                return Ok(true);
            }
            // Written to in this moment. The change wins.
            if disk::move_to(&to, &path).is_err() {
                self.give_back(&to, &path)?;
            }
            Ok(false)
        });
        match done {
            Ok(true) => {
                v.tree.removed(n);
                point("after-trash");
                Ok(true)
            }
            Ok(false) => {
                self.wait("changed while it was thrown away");
                Ok(false)
            }
            Err(e) => {
                let shown = self.shown(&path);
                self.problem(shown, format!("It cannot be moved to the trash: {e}"));
                Ok(false)
            }
        }
    }

    /// Only folders that this program has made and named itself.
    fn empty_old_trash(&self) {
        let limit = disk::day_and_time(disk::now_millis() - TRASH_DAYS * 86_400_000);
        for entry in fs::read_dir(self.hidden.join("trash"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = name.len() >= 17
                && name.bytes().take(17).enumerate().all(|(i, b)| match i {
                    4 | 7 => b == b'-',
                    10 => b == b' ',
                    _ => b.is_ascii_digit(),
                });
            if ours && name < limit && entry.file_type().is_ok_and(|t| t.is_dir()) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    // ── Fetching a file ──

    /// Of files that were never fetched to the end.
    fn remove_old_parts(&self) {
        let week = Duration::from_secs(7 * 86_400);
        for entry in fs::read_dir(self.hidden.join("tmp"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|age| age > week));
            if old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    fn fetch(&mut self, v: &mut View, id: &str) -> Res<()> {
        let r = self.journal.remote[id].clone();
        if self.is_held(id) {
            return Ok(());
        }
        let Some(folder) = self.folder_at(v, r.parent.as_deref()) else {
            return Ok(());
        };
        let name = match self.journal.base.get(id) {
            Some(b) => b.local_name.clone(),
            None => self.name_here(&r),
        };
        // Where it lies now: somebody may have renamed it here, which is sent later
        let target = match v.at.get(id) {
            Some(At::Here(n)) if self.journal.base.contains_key(id) => v.tree.path(*n),
            _ => v.tree.path(folder).join(&name),
        };
        let shown = self.shown(&target);
        // What is here stays here, also when there is a newer one
        let only_name = self.on_demand
            && match v.at.get(id) {
                Some(At::Here(n)) if self.journal.base.contains_key(id) => v.tree.nodes[*n].away,
                _ => true,
            };
        if !only_name && self.line.has_to_wait(r.size) {
            self.out.later.push(shown);
            return Ok(());
        }
        let (Some(sha256), Some(version)) = (r.sha256.clone(), r.version.clone()) else {
            return Ok(());
        };
        let part = self.hidden.join("tmp").join(format!("{version}.part"));
        let came = if only_name {
            only_the_name(&r, &sha256, &part).map_err(Trouble::Disk)
        } else {
            self.download(&r, &shown, &sha256, &part)
        };
        match came {
            Ok(()) => {}
            Err(Trouble::Later) => {
                self.out.later.push(shown);
                return Ok(());
            }
            Err(Trouble::Disk(e)) => {
                self.hold(id, shown, format!("It cannot be written: {e}"));
                return Ok(());
            }
            Err(Trouble::Server(
                api::Error::Refused { message, .. } | api::Error::Wrong(message),
            )) => {
                self.hold(id, shown, message);
                return Ok(());
            }
            Err(Trouble::Server(api::Error::Failed(why))) => return self.failed(id, shown, why),
            // A newer version, or gone: the next question to the server tells
            Err(Trouble::Server(api::Error::Later(why))) if why.contains("just changed") => {
                self.wait("fetch");
                return Ok(());
            }
            Err(Trouble::Server(e)) => return Err(e.into()),
        }
        point("after-download");
        let ready = match look(&part) {
            Ok(meta) => meta.stamp,
            Err(e) => {
                self.hold(id, shown, format!("It cannot be written: {e}"));
                return Ok(());
            }
        };
        let done = match v.at.get(id).copied() {
            Some(At::Here(n)) if self.journal.base.contains_key(id) => {
                self.replace(v, id, n, &part, &target)
            }
            _ => disk::move_to(&part, &target).map(|()| true),
        };
        match done.and_then(|done| look(&target).map(|m| (done, m))) {
            Ok((false, _)) => self.wait("fetch"),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => self.wait("fetch"),
            Err(e) => self.hold(
                id,
                shown,
                format!("It cannot be put in its place: {}", disk::why(&e)),
            ),
            Ok((true, meta)) => {
                point("after-place");
                self.held.remove(id);
                let noted = self.journal.get(REPLACING)?.is_some_and(|x| x == id);
                self.journal.save_base(Base {
                    id: r.id,
                    parent: r.parent,
                    name: r.name,
                    local_name: name,
                    kind: Kind::File,
                    version: Some(version),
                    sha256: Some(sha256),
                    // Somebody may have written to it already
                    stamp: meta.stamp.if_only_moved(ready),
                })?;
                if noted {
                    self.journal.set(REPLACING, "")?;
                }
                self.step(if only_name { "listed" } else { "fetched" }, id);
            }
        }
        Ok(())
    }

    /// In pieces, and on from where it stopped. At the end the whole file is compared with its checksum.
    fn download(&self, r: &Remote, shown: &str, sha256: &str, part: &Path) -> Result<(), Trouble> {
        drop_name(part);
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(part)?;
        let mut sum = Sha256::new();
        let mut have = io::copy(&mut file, &mut sum)?;
        if have > r.size {
            file.set_len(0)?;
            file = OpenOptions::new().write(true).open(part)?;
            (sum, have) = (Sha256::new(), 0);
        }
        if os::free_space(&self.root)? < (r.size - have).saturating_add(RESERVE) {
            return Err(Trouble::Disk(io::Error::new(
                io::ErrorKind::StorageFull,
                "there is not enough space on this computer",
            )));
        }
        while have < r.size {
            self.passing(shown, false, have, r.size)?;
            let bytes = self
                .api
                .content(&r.id, sha256, have, r.size)
                .map_err(Trouble::Server)?;
            file.write_all(&bytes)?;
            sum.update(&bytes);
            have += bytes.len() as u64;
            point("during-download");
        }
        if hex(&sum.finalize()) != sha256 {
            drop(file);
            fs::remove_file(part)?;
            return Err(Trouble::Server(api::Error::Wrong(
                "It arrived damaged. It will be fetched again.".into(),
            )));
        }
        if let Some(t) = disk::from_iso(&r.modified_at).filter(|t| *t >= 0) {
            file.set_modified(UNIX_EPOCH + Duration::from_millis(t as u64))?;
        }
        file.sync_all()?;
        Ok(())
    }

    /// Puts the new content in the place of the old one. The old one goes to the trash. False: somebody has
    /// written to the file in this moment, and both versions are there now.
    fn replace(
        &mut self,
        v: &View,
        id: &str,
        n: usize,
        part: &Path,
        target: &Path,
    ) -> io::Result<bool> {
        let seen = v.tree.nodes[n].stamp;
        let old = fs::symlink_metadata(target)?;
        let same = |s: Stamp| s.if_only_moved(seen) == s;
        if !same(look(target)?.stamp) {
            return Ok(false);
        }
        fs::set_permissions(part, old.permissions())?;
        let kept = self.place_in_trash(target)?;
        // A second name for the old content, so that it is safe whatever happens next
        let linked = fs::hard_link(target, &kept).is_ok();
        if !linked || !disk::exchange(part, target)? {
            if linked {
                fs::remove_file(&kept)?;
            }
            // For a moment nothing is there. It must not look as if a person had deleted it
            self.journal.set(REPLACING, id).map_err(io::Error::other)?;
            disk::move_to(target, &kept)?;
            point("during-replace");
            if let Err(e) = disk::move_to(part, target) {
                // Back to how it was. If somebody has put something there, only what was written here comes beside it
                if disk::move_to(&kept, target).is_err() && !same(look(&kept)?.stamp) {
                    self.give_back(&kept, target)?;
                }
                return Err(e);
            }
            if same(look(&kept)?.stamp) {
                drop_name(&kept);
                return Ok(true);
            }
            self.give_back(&kept, target)?;
            return Ok(false);
        }
        point("during-replace");
        if same(look(part)?.stamp) {
            fs::remove_file(part)?;
            return Ok(true);
        }
        self.give_back(part, target)?;
        Ok(false)
    }

    /// Content that was written a moment before it was replaced comes back beside the new one.
    fn give_back(&self, from: &Path, beside: &Path) -> io::Result<()> {
        let name = beside
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let when = disk::day_and_time(disk::now_millis());
        for n in 1.. {
            let to = beside.with_file_name(conflict_name(name, &self.device, &when, n));
            match disk::move_to(from, &to) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                other => return other,
            }
        }
        unreachable!()
    }

    // ── Shared for viewing only ──

    fn ask_rights(&mut self) -> Res<()> {
        let Place::Share(root) = &self.api.place else {
            return Ok(());
        };
        if self
            .rights_asked
            .is_some_and(|t| t.elapsed() < Duration::from_secs(60))
        {
            return Ok(());
        }
        // If it is not in the list, it has just ended, and the next question for news says so
        let Some(share) = self.api.shared()?.into_iter().find(|s| s.id == *root) else {
            return Err(Stop::Again);
        };
        let view_only = share.rights != "edit";
        if view_only != self.view_only {
            self.held.clear();
            self.missing.clear();
        }
        self.view_only = view_only;
        // Noted, because the rights can change while this program does not run
        if view_only {
            self.journal.set("rights", "view")?;
        }
        self.tidying = !view_only && self.journal.get("rights")?.as_deref() == Some("view");
        self.rights_asked = Some(Instant::now());
        Ok(())
    }

    /// Instead of `up`: nothing is sent. What was moved here goes back, what was deleted here is fetched again. What
    /// was written here stays, and people are told that nobody else has it.
    fn put_back(&mut self, v: &mut View) -> Res<()> {
        let mut moved: Vec<String> = Vec::new();
        let mut open: VecDeque<usize> = VecDeque::from([0]);
        while let Some(folder) = open.pop_front() {
            let shown = v.tree.shown(folder);
            if v.tree.nodes[folder].unreadable_names > 0 {
                self.problem(
                    shown.clone(),
                    "Some names in this folder are no valid text. These files stay on this computer.",
                );
            }
            if v.tree.nodes[folder].unknown {
                self.problem(shown, "This folder cannot be read.");
            }
            for n in v.tree.children(folder) {
                let shown = v.tree.shown(n);
                let Some(id) = v.owner.get(&n).cloned() else {
                    let is_top = folder == 0 || v.owner.contains_key(&folder);
                    if is_top
                        && self.view_only
                        && (v.tree.nodes[n].what != What::File
                            || !is_scratch(&v.tree.nodes[n].name))
                    {
                        self.problem(shown, "It stays on this computer only: this folder was shared with you for viewing.");
                    }
                    // Something known may have been put into a new folder
                    if v.tree.nodes[n].what == What::Folder {
                        open.push_back(n);
                    }
                    continue;
                };
                let b = &self.journal.base[&id];
                let elsewhere = b.local_name != v.tree.nodes[n].name
                    || b.parent.as_ref() != v.owner.get(&folder)
                    || (folder != 0 && !v.owner.contains_key(&folder));
                // Gone on the server, and only still here because it cannot be read: it has no place to go to
                if elsewhere && self.is_wanted(&id) {
                    moved.push(id.clone());
                }
                if v.tree.nodes[n].what == What::Folder {
                    open.push_back(n);
                    continue;
                }
                match self.untouched(v, &id, n)? {
                    Some(true) => {}
                    Some(false) if !self.view_only => {}
                    Some(false) => self.problem(shown, "Your change stays on this computer only: this folder was shared with you for viewing."),
                    None => self.wait_for(v, n, "put_back"),
                }
            }
        }
        if self.view_only {
            let sign = moving_sign(&self.device);
            let mut names: Vec<String> = self
                .journal
                .remote
                .values()
                .filter(|r| r.name.contains(&sign))
                .map(|r| r.name.clone())
                .collect();
            names.sort();
            for name in names {
                self.problem(name, "This program gave it this name for a moment, and then editing was not allowed any more. Only its owner can give it the right name again.");
            }
        }
        let mut left = 0;
        for id in moved {
            if !self.place(v, &id)? {
                if self.idle > 5 {
                    let name = self.journal.base[&id].name.clone();
                    self.problem(name, "It cannot go back to its place, and this folder was shared with you for viewing only.");
                } else {
                    left += 1;
                    self.wait("put_back");
                }
            }
        }
        self.settle_moving(v)?;
        let missing: HashSet<String> =
            v.at.iter()
                .filter(|(id, at)| **at == At::Missing && self.is_wanted(id))
                .map(|(id, _)| id.clone())
                .collect();
        let before = std::mem::replace(&mut self.missing, missing.clone());
        if !missing.is_empty() && v.tree.nodes.iter().any(|n| n.unknown) {
            // It may lie in there. That does not get better by looking again soon.
            self.problem(
                "",
                format!(
                    "{} files and folders are missing here. They are fetched again as soon as every folder can be read.",
                    missing.len()
                ),
            );
            return Ok(());
        }
        // Two looks, as for a deletion that is sent
        for id in &missing {
            if before.contains(id) {
                self.step("fetched again", id);
                self.journal.forget_base(id)?;
                v.at.remove(id);
            } else {
                self.wait("put_back");
            }
        }
        if self.tidying && missing.is_empty() && left == 0 {
            self.tidying = false;
            self.journal.set("rights", "edit")?;
            self.wait("all is back in its place, now changes are sent");
        }
        Ok(())
    }

    // ── From the disk to the server ──

    fn up(&mut self, v: &mut View) -> Res<()> {
        let mut taken: HashMap<(Option<String>, String), String> = self
            .journal
            .remote
            .values()
            .map(|r| ((r.parent.clone(), name_key(&r.name)), r.id.clone()))
            .collect();
        self.in_the_way.clear();
        let mut files: Vec<usize> = Vec::new();
        let mut moves: Vec<usize> = Vec::new();
        let mut open: VecDeque<usize> = VecDeque::from([0]);
        while let Some(folder) = open.pop_front() {
            if v.tree.nodes[folder].unreadable_names > 0 {
                let shown = v.tree.shown(folder);
                self.problem(shown, "Some names in this folder are no valid text. These files stay on this computer.");
            }
            if v.tree.nodes[folder].unknown {
                let shown = v.tree.shown(folder);
                self.problem(shown, "This folder cannot be read.");
            }
            for n in v.tree.children(folder) {
                if let Some(id) = v.owner.get(&n) {
                    let b = &self.journal.base[id];
                    let parent = v.owner.get(&folder);
                    if b.local_name != v.tree.nodes[n].name || b.parent.as_ref() != parent {
                        moves.push(n);
                    }
                    match v.tree.nodes[n].what {
                        What::File => files.push(n),
                        _ => open.push_back(n),
                    }
                    continue;
                }
                if v.tree.nodes[n].what == What::File && is_scratch(&v.tree.nodes[n].name) {
                    continue;
                }
                match v.tree.nodes[n].what {
                    What::File => files.push(n),
                    What::Folder => {
                        if self.send_folder(v, n, &mut taken)? {
                            open.push_back(n);
                        }
                    }
                    What::Other => {
                        let shown = v.tree.shown(n);
                        self.problem(
                            shown,
                            "Links, devices, other disks and folders with a connection of their own are not kept in step.",
                        );
                    }
                }
            }
        }
        for n in moves {
            self.send_move(v, n, &mut taken)?;
        }
        self.send_deletes(v, &mut taken)?;
        for n in files {
            self.send_file(v, n, &mut taken)?;
        }
        if self.out.changed == 0 {
            self.untie(v)?;
        }
        Ok(())
    }

    /// The ID of the folder that something lies in. `Err`: that folder is not on the server.
    fn parent_id(&self, v: &View, n: usize) -> Result<Option<String>, ()> {
        match v.tree.nodes[n].parent {
            Some(0) => Ok(None),
            Some(p) => v.owner.get(&p).cloned().map(Some).ok_or(()),
            None => Err(()),
        }
    }

    /// The name for the server, if it can have it there. Otherwise people are told why not.
    fn name_for(
        &mut self,
        v: &View,
        n: usize,
        parent: &Option<String>,
        own: Option<&str>,
        taken: &HashMap<(Option<String>, String), String>,
    ) -> Option<String> {
        let shown = v.tree.shown(n);
        // A name that was not changed here stays what it is on the server
        let given = match own.and_then(|id| self.journal.base.get(id)) {
            Some(b) if b.local_name == v.tree.nodes[n].name => Ok(b.name.clone()),
            _ => server_name(&v.tree.nodes[n].name),
        };
        let name = match given {
            Ok(name) => name,
            Err(why) => {
                self.problem(shown, format!("It stays on this computer: {why}."));
                return None;
            }
        };
        match taken.get(&(parent.clone(), name_key(&name))) {
            Some(other) if own != Some(other.as_str()) => {
                if v.at.get(other) == Some(&At::Missing)
                    || v.at.get(other).is_some_and(|a| {
                        matches!(a, At::Here(o) if self.parent_id(v, *o) != Ok(parent.clone())
                            || server_name(&v.tree.nodes[*o].name).map(|x| name_key(&x)) != Ok(name_key(&name)))
                    })
                {
                    let stays = self
                        .held
                        .get(&format!("delete {other}"))
                        .or(self.held.get(&format!("move {other}")))
                        .is_some_and(|h| Instant::now() < h.0);
                    self.in_the_way.push((n, other.clone()));
                    if stays || self.idle > 5 {
                        self.problem(
                            shown,
                            "It waits until the one that had this name before has left its place on the server.",
                        );
                    } else {
                        self.wait(&format!(
                            "{} for {:?} at {:?}, which was {:?}",
                            v.tree.shown(n),
                            self.journal.remote.get(other).map(|r| &r.name),
                            v.at.get(other).map(|a| match a {
                                At::Here(o) => v.tree.shown(*o),
                                a => format!("{a:?}"),
                            }),
                            self.journal.base.get(other).map(|b| (&b.parent, &b.name, &b.local_name)),
                        ));
                    }
                } else {
                    let there = self.journal.remote[other].name.clone();
                    if self.left_out.contains(other) {
                        self.problem(shown, format!("It stays on this computer, because “{there}” is on the server already and was left out here. Give it another name."));
                        return None;
                    }
                    // The other one waits for a line that costs nothing. Then both are compared, and this was counted
                    let r = &self.journal.remote[other];
                    if r.kind == Kind::File && self.line.has_to_wait(r.size) {
                        return None;
                    }
                    self.problem(shown, format!("It stays on this computer, because “{there}” is there already and Windows takes both names for the same."));
                }
                None
            }
            _ => Some(name),
        }
    }

    /// The server answers, but not for this item. If that happens again and again, it is not the item.
    fn failed(&mut self, place: &str, shown: String, why: String) -> Res<()> {
        self.failures += 1;
        if self.failures > MOST_FAILURES {
            return Err(Stop::Offline(why));
        }
        self.hold(
            place,
            shown,
            format!("The server could not do it: {why}. The others go on."),
        );
        Ok(())
    }

    /// The server has refused one item. The others go on.
    fn refused(&mut self, place: &str, shown: String, e: api::Error) -> Res<()> {
        if e.code() == "VIEW_ONLY" {
            self.rights_asked = None; // It was allowed a moment ago
        }
        match e {
            api::Error::Refused { code, .. }
                if matches!(
                    code.as_str(),
                    "ITEM_CHANGED" | "NAME_TAKEN" | "VERSION_CONFLICT" | "NOT_FOUND" | "VIEW_ONLY"
                ) && !self.held.contains_key(place) =>
            {
                // The server has news. The next round will bring them, and decide anew.
                self.wait("refused");
                self.held.insert(
                    place.to_string(),
                    (
                        Instant::now(),
                        0,
                        Problem {
                            path: shown,
                            text: String::new(),
                        },
                    ),
                );
                Ok(())
            }
            api::Error::Refused {
                status, message, ..
            } => {
                // Twice the same answer: what this device believes about the server is wrong. It asks for all of it again.
                let long_ago = self
                    .asked_all
                    .is_none_or(|t| t.elapsed() > Duration::from_secs(3600));
                if matches!(status, 404 | 409) && long_ago {
                    self.asked_all = Some(Instant::now());
                    self.journal.forget_cursor()?;
                }
                self.hold(place, shown, message);
                Ok(())
            }
            api::Error::Wrong(message) => {
                self.hold(place, shown, message);
                Ok(())
            }
            api::Error::Failed(why) => self.failed(place, shown, why),
            e => Err(e.into()),
        }
    }

    fn send_folder(
        &mut self,
        v: &mut View,
        n: usize,
        taken: &mut HashMap<(Option<String>, String), String>,
    ) -> Res<bool> {
        let Ok(parent) = self.parent_id(v, n) else {
            return Ok(false);
        };
        let Some(name) = self.name_for(v, n, &parent, None, taken) else {
            return Ok(false);
        };
        let shown = v.tree.shown(n);
        let place = format!("folder {shown}");
        if self.is_held(&place) {
            return Ok(false);
        }
        match self.api.create_folder(parent.as_deref(), &name) {
            Ok(item) => {
                point("after-send-folder");
                self.held.remove(&place);
                let r = Remote::from(&item);
                taken.insert((parent, name_key(&r.name)), r.id.clone());
                self.journal.save_remote(r.clone())?;
                self.adopt(v, &r, n)?;
                self.step("new folder sent", &r.id);
                Ok(true)
            }
            Err(e) => self.refused(&place, shown, e).map(|()| false),
        }
    }

    fn send_move(
        &mut self,
        v: &mut View,
        n: usize,
        taken: &mut HashMap<(Option<String>, String), String>,
    ) -> Res<()> {
        let id = v.owner[&n].clone();
        let mut b = self.journal.base[&id].clone();
        let Ok(parent) = self.parent_id(v, n) else {
            return Ok(());
        };
        let Some(name) = self.name_for(v, n, &parent, Some(&id), taken) else {
            return Ok(());
        };
        let shown = v.tree.shown(n);
        let place = format!("move {id}");
        if self.is_held(&place) {
            return Ok(());
        }
        if parent != b.parent || name != b.name {
            match self.api.move_item(
                &id,
                (parent.as_deref(), &name),
                (b.parent.as_deref(), &b.name),
            ) {
                Ok(item) => {
                    point("after-send-move");
                    let r = Remote::from(&item);
                    taken.remove(&(b.parent.clone(), name_key(&b.name)));
                    taken.insert((r.parent.clone(), name_key(&r.name)), id.clone());
                    // Its content may be newer than what lies here, so only the place counts
                    self.journal.save_remote(r)?;
                }
                Err(e) => return self.refused(&place, shown, e),
            }
            self.step("move sent", &id);
        }
        self.held.remove(&place);
        b.parent = parent;
        b.name = name;
        b.local_name = v.tree.nodes[n].name.clone();
        self.journal.save_base(b)?;
        Ok(())
    }

    /// Something whose name is waited for, and that cannot go before the one that waits has gone itself.
    fn in_a_circle(&self, v: &View) -> Option<String> {
        if self.in_the_way.is_empty() {
            return None;
        }
        let waits: HashMap<usize, &String> =
            self.in_the_way.iter().map(|(n, id)| (*n, id)).collect();
        // What has to move before the thing at this place can: itself, and new folders around it
        let before = |at: usize| {
            let mut found = Vec::new();
            let mut now = Some(at);
            while let Some(n) = now {
                if waits.contains_key(&n) && (n == at || !v.owner.contains_key(&n)) {
                    found.push(n);
                }
                now = v.tree.nodes[n].parent;
            }
            found
        };
        let mut next: HashMap<usize, Vec<usize>> = HashMap::new();
        for (n, other) in &self.in_the_way {
            let first = match v.at.get(other) {
                Some(At::Here(m)) => before(*m),
                // It is deleted as soon as everything that came out of it has found its place
                Some(At::Missing) if self.deletes_ready => {
                    below(&self.journal.remote, &HashSet::from([other.clone()]))
                        .iter()
                        .filter_map(|id| match v.at.get(id) {
                            Some(At::Here(m)) => Some(before(*m)),
                            _ => None,
                        })
                        .flatten()
                        .collect()
                }
                _ => Vec::new(),
            };
            next.insert(*n, first);
        }
        let in_circle = |start: usize| {
            let mut seen = HashSet::new();
            let mut open = next[&start].clone();
            while let Some(n) = open.pop() {
                if n == start {
                    return true;
                }
                if seen.insert(n) {
                    open.extend(&next[&n]);
                }
            }
            false
        };
        let mut found: Vec<&String> = self
            .in_the_way
            .iter()
            .filter(|(n, _)| in_circle(*n))
            .map(|(_, other)| other)
            .collect();
        // Rather something that is here than something that is about to be deleted
        found.sort_by_key(|id| (v.at.get(*id) == Some(&At::Missing), *id));
        found.first().map(|id| id.to_string())
    }

    /// Items that have exchanged their names here wait for each other. One of them gets another name on the server for
    /// a moment. Its place here does not change, so the next round sends the right one.
    fn untie(&mut self, v: &View) -> Res<()> {
        let Some(id) = self.in_a_circle(v) else {
            return Ok(());
        };
        let id = &id;
        let mut b = self.journal.base[id].clone();
        let parent = match v.at.get(id) {
            Some(At::Here(n)) => self.parent_id(v, *n).unwrap_or(b.parent.clone()),
            _ => b.parent.clone(),
        };
        let when = disk::day_and_time(disk::now_millis());
        let name = conflict_name(&b.name, &self.device, &when, 1)
            .replace("(conflicted copy ", MOVING_NOTE);
        // Noted before: otherwise, after a power cut, the name for a moment would look like the wish of somebody else
        self.journal.set("giving_way", &format!("{id} {name}"))?;
        match self.api.move_item(
            id,
            (parent.as_deref(), &name),
            (b.parent.as_deref(), &b.name),
        ) {
            Ok(item) => {
                point("after-untie");
                let r = Remote::from(&item);
                b.parent = r.parent.clone();
                b.name = r.name.clone();
                b.local_name = name;
                self.journal.save_remote(r)?;
                self.journal.save_base(b)?;
                self.step("given way", id);
                Ok(())
            }
            Err(e) => self.refused(&format!("move {id}"), b.name, e),
        }
    }

    fn after_untie(&mut self) -> Res<()> {
        let note = self.journal.get("giving_way")?.unwrap_or_default();
        let Some((id, name)) = note.split_once(' ') else {
            return Ok(());
        };
        let there = self.journal.remote.get(id).is_some_and(|r| r.name == name);
        if let Some(b) = self
            .journal
            .base
            .get(id)
            .filter(|b| there && b.name != name)
        {
            let mut b = b.clone();
            b.parent = self.journal.remote[id].parent.clone();
            b.name = name.to_string();
            b.local_name = name.to_string();
            self.journal.save_base(b)?;
        }
        Ok(self.journal.set("giving_way", "")?)
    }

    fn send_deletes(
        &mut self,
        v: &mut View,
        taken: &mut HashMap<(Option<String>, String), String>,
    ) -> Res<()> {
        self.deletes_ready = false;
        let missing: HashSet<String> =
            v.at.iter()
                .filter(|(id, at)| **at == At::Missing && self.is_wanted(id))
                .map(|(id, _)| id.clone())
                .collect();
        let before = std::mem::replace(&mut self.missing, missing.clone());
        let since = std::mem::replace(&mut self.missing_since, Instant::now());
        if missing.is_empty() {
            return Ok(());
        }
        if v.tree.nodes.iter().any(|n| n.unknown) {
            self.problem(
                "",
                "As long as a folder cannot be read, nothing is deleted on the server.",
            );
            return Ok(());
        }
        if missing.iter().any(|id| !before.contains(id)) || since.elapsed() < self.options.settle {
            if missing == before {
                self.missing_since = since;
            }
            self.wait("send_deletes");
            return Ok(());
        }
        let all = self.journal.base.len();
        if !self.options.allow_deletes && missing.len() > 10 && missing.len() * 2 > all {
            self.problem(
                "",
                format!(
                    "{} of {all} files and folders are missing here. Nothing was deleted on the server. Was that on purpose? Then start with --allow-deletes. Otherwise start with --bring-back.",
                    missing.len()
                ),
            );
            return Ok(());
        }
        self.deletes_ready = true;
        let mut kids: HashMap<&str, Vec<&str>> = HashMap::new();
        for r in self.journal.remote.values() {
            if let Some(p) = &r.parent {
                kids.entry(p).or_default().push(&r.id);
            }
        }
        // A folder as a whole, if everything the server has in it is known and missing here
        let whole = |id: &str| -> Option<Vec<String>> {
            let mut all = vec![id.to_string()];
            let mut i = 0;
            while i < all.len() {
                let id = all[i].clone();
                let (r, b) = (self.journal.remote.get(&id)?, self.journal.base.get(&id)?);
                if !missing.contains(&id) || r.version != b.version || r.parent != b.parent {
                    return None;
                }
                all.extend(
                    kids.get(id.as_str())
                        .into_iter()
                        .flatten()
                        .map(|k| k.to_string()),
                );
                i += 1;
            }
            Some(all)
        };
        let mut jobs: Vec<Vec<String>> = Vec::new();
        let mut open: Vec<String> = missing
            .iter()
            .filter(|id| {
                self.journal.remote[*id]
                    .parent
                    .as_ref()
                    .is_none_or(|p| !missing.contains(p))
            })
            .cloned()
            .collect();
        open.sort();
        while let Some(id) = open.pop() {
            match whole(&id) {
                Some(all) => jobs.push(all),
                None => open.extend(
                    kids.get(id.as_str())
                        .into_iter()
                        .flatten()
                        .filter(|k| missing.contains(**k))
                        .map(|k| k.to_string()),
                ),
            }
        }
        let handled: usize = jobs.iter().map(Vec::len).sum();
        if handled < missing.len() {
            // Never without a word. After some rounds it is not a matter of time any more: something that came out of
            // the folder cannot find its place, and somebody has to do something about that.
            if self.idle > 5 {
                self.problem("", "A folder that was deleted here stays on the server until everything that came out of it has found its place.");
            } else {
                self.out.waiting += missing.len() - handled;
            }
            if self.options.verbose {
                let done: HashSet<&String> = jobs.iter().flatten().collect();
                for id in missing.iter().filter(|id| !done.contains(*id)) {
                    let inside: Vec<_> = self
                        .journal
                        .remote
                        .values()
                        .filter(|r| r.parent.as_ref() == Some(id))
                        .map(|r| {
                            let at = v.at.get(&r.id).map(|a| match a {
                                At::Here(n) => v.tree.shown(*n),
                                a => format!("{a:?}"),
                            });
                            (
                                &r.name,
                                at,
                                self.journal.base.get(&r.id).map(|b| &b.local_name),
                            )
                        })
                        .collect();
                    println!(
                        "  waits, missing here: {:?}, in it: {inside:?}",
                        self.journal.remote.get(id).map(|r| &r.name)
                    );
                }
            }
        }
        for ids in jobs {
            let id = &ids[0];
            let r = self.journal.remote[id].clone();
            let place = format!("delete {id}");
            if self.is_held(&place) {
                continue;
            }
            match self.api.trash(id, r.version.as_deref()) {
                Ok(()) => {}
                // Also if it is not found: perhaps only the access has ended for a while. The news say which it is.
                Err(e) => {
                    self.refused(&place, r.name.clone(), e)?;
                    continue;
                }
            }
            point("after-send-delete");
            self.held.remove(&place);
            taken.remove(&(r.parent, name_key(&r.name)));
            for id in &ids {
                v.at.remove(id);
                self.missing.remove(id);
            }
            self.journal.forget(&ids)?;
            self.step("deletion sent", &ids[0]);
        }
        Ok(())
    }

    fn send_file(
        &mut self,
        v: &mut View,
        n: usize,
        taken: &mut HashMap<(Option<String>, String), String>,
    ) -> Res<()> {
        let own = v.owner.get(&n).cloned();
        if let Some(id) = &own {
            match self.untouched(v, id, n)? {
                Some(true) => return Ok(()),
                Some(false) => {}
                None => {
                    self.wait_for(v, n, "send_file");
                    return Ok(());
                }
            }
            // The server has another version by now: first that one comes here
            let there = self.journal.remote.get(id);
            if there.map(|r| &r.version) != Some(&self.journal.base[id].version) {
                // If that one waits for another line, this is no matter of seconds, and it was counted already
                if !there.is_some_and(|r| self.line.has_to_wait(r.size)) {
                    self.wait("send_file");
                }
                return Ok(());
            }
        }
        let stamp = v.tree.nodes[n].stamp;
        let age = disk::now_millis() - stamp.mtime.max(stamp.ctime) / 1_000_000;
        // A time in the future says nothing. The checks before and after sending still find a change.
        if (0..self.options.settle.as_millis() as i64).contains(&age) {
            self.wait("send_file");
            return Ok(());
        }
        let Ok(parent) = self.parent_id(v, n) else {
            return Ok(());
        };
        let name = match &own {
            Some(id) => self.journal.base[id].name.clone(),
            None => match self.name_for(v, n, &parent, None, taken) {
                Some(name) => name,
                None => return Ok(()),
            },
        };
        let shown = v.tree.shown(n);
        let place = own.clone().unwrap_or_else(|| format!("new {shown}"));
        if self.is_held(&place) {
            return Ok(());
        }
        if v.tree.nodes[n].away {
            // The server went back to a backup, or the program was ended in a bad moment. Nobody can open it
            drop_name(&v.tree.path(n));
            self.out.changed += 1;
            return Ok(());
        }
        if self.line.has_to_wait(stamp.size) {
            self.out.later.push(shown);
            return Ok(());
        }
        let mut about = self.api.place.describe(parent.as_deref(), own.is_some());
        about["name"] = name.into();
        about["size"] = stamp.size.into();
        about["modifiedAt"] = disk::iso((stamp.mtime / 1_000_000).max(-11_644_473_600_000)).into();
        if let Some(id) = &own {
            about["fileId"] = id.as_str().into();
            about["replaces"] = self.journal.base[id].version.clone().into();
        }
        let path = v.tree.path(n);
        match self.upload(&place, &path, stamp, about) {
            Ok(Some((item, sha256, before))) => {
                point("after-send-file");
                self.held.remove(&place);
                let r = Remote::from(&item);
                let old = self.journal.base.get(&r.id).cloned();
                // Somebody may have moved it meanwhile. The base keeps the old place, so that this is noticed.
                self.journal.save_base(Base {
                    id: r.id.clone(),
                    parent: old.as_ref().map_or(r.parent.clone(), |b| b.parent.clone()),
                    name: old.as_ref().map_or(r.name.clone(), |b| b.name.clone()),
                    local_name: old.map_or(v.tree.nodes[n].name.clone(), |b| b.local_name),
                    kind: Kind::File,
                    version: r.version.clone(),
                    sha256: Some(sha256),
                    stamp,
                })?;
                taken.insert((r.parent.clone(), name_key(&r.name)), r.id.clone());
                v.owner.insert(n, r.id.clone());
                v.at.insert(r.id.clone(), At::Here(n));
                let id = r.id.clone();
                // An answer from an earlier run says what was then. What the server has now was asked for at the
                // beginning of this round, and may be something else: moved, changed or deleted since.
                if !before {
                    self.journal.save_remote(r)?;
                }
                self.journal.end_upload(&place)?;
                self.step("file sent", &id);
                Ok(())
            }
            Ok(None) => {
                self.wait("send_file"); // It was changed while it was sent
                Ok(())
            }
            Err(Trouble::Disk(e)) => {
                self.problem(shown, format!("It cannot be read: {}", disk::why(&e)));
                Ok(())
            }
            Err(Trouble::Later) => {
                self.out.later.push(shown);
                Ok(())
            }
            Err(Trouble::Server(e)) => self.refused(&place, shown, e),
        }
    }

    /// `None`: the file was changed meanwhile, so nothing of it was used.
    /// `true` at the end: it had been finished already by an earlier run, whose answer got lost.
    fn upload(
        &self,
        place: &str,
        path: &Path,
        stamp: Stamp,
        mut about: serde_json::Value,
    ) -> Result<Option<(api::Item, String, bool)>, Trouble> {
        let shown = self.shown(path);
        let mut file = open_file(path)?;
        if look_at(&file)?.stamp != stamp {
            return Ok(None);
        }
        let note = format!("{about} {stamp:?}");
        let mut state = None;
        let mut id = uuid::Uuid::new_v4().to_string();
        if let Some((begun, what)) = self.journal.upload(place)? {
            if what == note {
                match self.api.upload_state(&begun) {
                    Ok(s) if s.size == stamp.size => {
                        id = begun;
                        state = Some(s);
                    }
                    Ok(_) => {}
                    Err(e) if e.code() == "NOT_FOUND" => {}
                    Err(e) => return Err(Trouble::Server(e)),
                }
            } else {
                let _ = self.api.cancel_upload(&begun);
            }
        }
        let state = match state {
            Some(s) => s,
            None => {
                self.journal.note_upload(place, &id, &note)?;
                about["id"] = id.as_str().into();
                self.api.start_upload(&about).map_err(Trouble::Server)?
            }
        };
        let before = state.finished;
        let mut received = state.received;
        let mut sum = Sha256::new();
        let piece = api::PIECE.min(state.max_chunk_bytes.max(1));
        let mut at = 0;
        while at < stamp.size {
            let want = self.line.piece(piece).min(stamp.size - at);
            // What the server has already is only counted into the checksum
            let want = if at < received {
                want.min(received - at)
            } else {
                want
            };
            let mut bytes = Vec::with_capacity(want as usize);
            (&mut file).take(want).read_to_end(&mut bytes)?;
            if bytes.len() as u64 != want {
                break; // It has become shorter
            }
            sum.update(&bytes);
            if at >= received {
                self.passing(&shown, true, at, stamp.size)?;
                match self.api.append(&id, at, &bytes, &self.line, &self.halt) {
                    Ok(s) => received = s.received,
                    Err(e) => return Err(Trouble::Server(e)),
                }
                point("during-upload");
            }
            at += want;
        }
        let unchanged =
            look_at(&file)?.stamp == stamp && look(path).is_ok_and(|m| m.stamp == stamp);
        if !unchanged || at != stamp.size {
            let _ = self.api.cancel_upload(&id);
            self.journal.end_upload(place)?;
            return Ok(None);
        }
        let sha256 = hex(&sum.finalize());
        point("before-complete");
        match self.api.complete(&id, &sha256) {
            Ok(item) => Ok(Some((item, sha256, before))),
            Err(e) => {
                if matches!(e, api::Error::Refused { .. }) {
                    let _ = self.api.cancel_upload(&id);
                    self.journal.end_upload(place)?;
                }
                Err(Trouble::Server(e))
            }
        }
    }

    /// Forgets which files were deleted here, so that they are fetched again.
    pub fn bring_back(&mut self) -> Res<usize> {
        let view = self.look()?;
        let mut back = 0;
        for (id, at) in &view.at {
            if *at == At::Missing {
                self.journal.forget_base(id)?;
                back += 1;
            }
        }
        Ok(back)
    }

    pub fn counts(&self) -> (usize, usize) {
        let files = self
            .journal
            .base
            .values()
            .filter(|b| b.kind == Kind::File)
            .count();
        (files, self.journal.base.len() - files)
    }
}

/// A new folder in the trash, called by the time. It is emptied after 30 days.
pub fn new_trash(root: &Path) -> io::Result<PathBuf> {
    let when = disk::day_and_time(disk::now_millis());
    for n in 1.. {
        let more = if n > 1 {
            format!(" {n}")
        } else {
            String::new()
        };
        let dir = root
            .join(HIDDEN)
            .join("trash")
            .join(format!("{when}{more}"));
        match fs::create_dir(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            other => return other.map(|()| dir),
        }
    }
    unreachable!()
}

enum Trouble {
    /// It is large, and the line costs money by now.
    Later,
    Disk(io::Error),
    Server(api::Error),
}
impl From<io::Error> for Trouble {
    fn from(e: io::Error) -> Trouble {
        Trouble::Disk(e)
    }
}
impl From<rusqlite::Error> for Trouble {
    fn from(e: rusqlite::Error) -> Trouble {
        Trouble::Disk(io::Error::other(e))
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// In the trash, a file whose content is on the server only would be nothing but a name.
fn drop_name(path: &Path) {
    if look(path).is_ok_and(|m| m.away) {
        let _ = fs::remove_file(path);
    }
}

fn only_the_name(r: &Remote, sha256: &str, part: &Path) -> io::Result<()> {
    match fs::remove_file(part) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let about = cloud::Known {
        id: r.id.clone(),
        sha256: sha256.into(),
        size: r.size,
    };
    let time = disk::from_iso(&r.modified_at).filter(|t| *t >= 0);
    cloud::create(part, time.unwrap_or_else(disk::now_millis), &about)
}

/// `None`: it is another file by now, or was changed while it was read.
fn hash_file(path: &Path, stamp: Stamp) -> io::Result<Option<String>> {
    let mut file = match open_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    if look_at(&file)?.stamp != stamp {
        return Ok(None);
    }
    let mut sum = Sha256::new();
    io::copy(&mut file, &mut sum)?;
    if look_at(&file)?.stamp != stamp {
        return Ok(None);
    }
    Ok(Some(hex(&sum.finalize())))
}

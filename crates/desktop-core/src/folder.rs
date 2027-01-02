//! One connected folder: the thread that keeps it in step, and what the pages show about it.

use crate::settings::Settings;
use crate::{held, text, Desktop};
use dainas_sync_engine::api::{Api, Kind};
use dainas_sync_engine::engine::{journal_file, Report, Round};
#[cfg(unix)]
use dainas_sync_engine::journal::Stamp;
use dainas_sync_engine::journal::{Base, Journal, Remote};
use dainas_sync_engine::line::Line;
use dainas_sync_engine::runner::{self, Control, How, News, State};
use dainas_sync_engine::scan::HIDDEN;
#[cfg(unix)]
use dainas_sync_engine::scan::{is_scratch, What};
use dainas_sync_engine::setup::open_journal;
use dainas_sync_engine::{choice, cloud, disk, os};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const RECENT: usize = 30;

/// What was written down when the folder was connected.
#[derive(Clone, Default)]
pub struct About {
    pub server: String,
    pub user: String,
    pub user_id: String,
    pub kind: String,
    pub space: String,
    pub place: String,
    pub device: String,
    pub since: String,
    pub on_demand: bool,
}

struct Passing {
    path: String,
    sending: bool,
    done: u64,
    total: u64,
    began: Instant,
    /// Where it began, because a transfer may go on from the middle.
    from: u64,
}

#[derive(Default)]
struct Live {
    state: Option<State>,
    /// It ended, and this is why.
    ended: Option<String>,
    problems: Vec<(String, String)>,
    waiting: usize,
    /// Large files that wait for another line.
    later: Vec<String>,
    passing: Option<Passing>,
    recent: VecDeque<Value>,
    last_change: Option<String>,
    paused_until: Option<String>,
    drawn: Option<Instant>,
}

struct Running {
    control: Arc<Control>,
    thread: JoinHandle<()>,
}

pub struct Folder {
    pub root: PathBuf,
    pub(crate) settings: Arc<Settings>,
    desktop: Arc<dyn Desktop>,
    line: Arc<Line>,
    about: Mutex<About>,
    /// Only on a computer without a keyring.
    key: Mutex<Option<String>>,
    running: Mutex<Option<Running>>,
    live: Mutex<Live>,
    /// Second versions that people were told about.
    told: Mutex<Option<HashSet<String>>>,
    #[cfg(unix)]
    index: Mutex<Option<Arc<Index>>>,
}

impl Folder {
    pub fn new(
        root: &Path,
        desktop: Arc<dyn Desktop>,
        settings: Arc<Settings>,
        line: Arc<Line>,
    ) -> Arc<Folder> {
        Arc::new(Folder {
            line,
            root: root.into(),
            settings,
            desktop,
            about: Mutex::default(),
            key: Mutex::new(None),
            running: Mutex::new(None),
            live: Mutex::default(),
            told: Mutex::new(None),
            #[cfg(unix)]
            index: Mutex::new(None),
        })
    }

    pub fn id(&self) -> &str {
        self.root.to_str().unwrap_or("")
    }

    /// From the notes in the folder, as long as its disk is there.
    pub fn about(&self) -> About {
        let mut about = held(&self.about);
        if about.server.is_empty() {
            if let Ok(j) = Journal::open_notes(&journal_file(&self.root)) {
                let note = |key: &str| j.get(key).ok().flatten().unwrap_or_default();
                *about = About {
                    server: note("server"),
                    user: note("user_name"),
                    user_id: note("user"),
                    kind: note("place"),
                    space: note("space"),
                    place: note("place_name"),
                    device: note("device"),
                    since: note("connected_at"),
                    on_demand: dainas_sync_engine::setup::is_on_demand(&j),
                };
            }
        }
        about.clone()
    }

    pub fn use_key(&self, key: Option<String>) {
        *held(&self.key) = key;
        *held(&self.about) = About::default(); // The address may be another one now
    }

    pub fn key(&self, server: &str) -> Option<String> {
        held(&self.key)
            .clone()
            .or_else(|| self.desktop.find_key(self.id(), server))
    }

    // ── Running ──

    pub fn start(self: &Arc<Self>) {
        self.start_with(None);
    }

    /// Somebody has said which folders are wanted here. Before that nothing may be fetched, whoever asks for it.
    fn chosen(&self) -> bool {
        let all = self.settings.get();
        all.folders.iter().any(|f| f.path == self.root && f.chosen)
    }

    fn start_with(self: &Arc<Self>, missing: Option<bool>) {
        if !self.chosen() {
            return;
        }
        let mut running = held(&self.running);
        if running.as_ref().is_some_and(|r| !r.thread.is_finished()) {
            return;
        }
        let recent = std::mem::take(&mut held(&self.live).recent);
        *held(&self.live) = Live {
            recent,
            ..Live::default()
        };
        let control = Arc::new(Control::default());
        let (folder, own) = (self.clone(), control.clone());
        let thread = std::thread::spawn(move || {
            let mut how = How {
                allow_deletes: missing == Some(true),
                bring_back: missing == Some(false),
                line: folder.line.clone(),
                ..How::default()
            };
            let mut control = own;
            loop {
                let seen = folder.clone();
                // Many deletions are allowed once, not from now on
                let once = how.allow_deletes.then(|| control.clone());
                let settled = Arc::new(std::sync::atomic::AtomicBool::new(false));
                let mark = settled.clone();
                let news = Arc::new(move |n: News| {
                    if let (Some(control), News::State(State::InStep | State::NeedsAttention, _)) =
                        (&once, &n)
                    {
                        mark.store(true, std::sync::atomic::Ordering::SeqCst);
                        control.end();
                    }
                    seen.hear(n);
                });
                let key = |server: &str| {
                    folder.key(server).ok_or_else(|| {
                        "SIGN_IN The key of this computer is not there. Sign in again.".to_string()
                    })
                };
                let done = catch_unwind(AssertUnwindSafe(|| {
                    runner::run(&folder.root, &how, &control, key, news)
                }));
                if settled.load(std::sync::atomic::Ordering::SeqCst) && folder.goes_on(&mut control)
                {
                    how = How {
                        line: folder.line.clone(),
                        ..How::default()
                    };
                    continue;
                }
                let why = match done {
                    Ok(Ok(_)) => return,
                    Ok(Err(why)) => why,
                    Err(_) => "The program made a mistake here and has stopped. Your files are as they were.".into(),
                };
                folder.ended(why);
                return;
            }
        });
        *running = Some(Running { control, thread });
        drop(running);
        self.desktop.changed();
    }

    /// A new control for the next run, unless somebody has ended this one meanwhile.
    fn goes_on(&self, control: &mut Arc<Control>) -> bool {
        let mut running = held(&self.running);
        match running.as_mut() {
            Some(r) if Arc::ptr_eq(&r.control, control) => {
                r.control = Arc::new(Control::default());
                *control = r.control.clone();
                true
            }
            _ => false,
        }
    }

    pub fn end(&self) {
        let running = held(&self.running).take();
        if let Some(r) = running {
            r.control.end();
            let _ = r.thread.join();
        }
    }

    /// `missing`: what is missing here is deleted on the server too, or fetched again.
    pub fn restart(self: &Arc<Self>, missing: Option<bool>) {
        self.end();
        self.start_with(missing);
    }

    pub fn pause(&self, time: Option<Duration>) {
        if let Some(r) = held(&self.running).as_ref() {
            held(&self.live).paused_until =
                time.map(|t| disk::iso(disk::now_millis() + t.as_millis() as i64));
            r.control.pause(time);
        }
    }

    /// It has reached the server, and nobody has signed it out.
    pub fn is_connected(&self) -> bool {
        matches!(
            held(&self.live).state,
            Some(State::Working | State::InStep | State::NeedsAttention)
        )
    }

    /// After a pause, or to look at once.
    pub fn go_on(self: &Arc<Self>) {
        let runs = match held(&self.running).as_ref() {
            Some(r) if !r.thread.is_finished() => {
                r.control.go_on();
                true
            }
            _ => false,
        };
        if !runs {
            self.restart(None);
        }
    }

    fn ended(&self, why: String) {
        {
            let mut live = held(&self.live);
            live.state = None;
            live.passing = None;
            live.ended = Some(why.clone());
        }
        let words = why.trim_start_matches("SIGN_IN ");
        self.desktop
            .notify(&format!("{} has stopped", self.called()), words);
        self.desktop.changed();
    }

    /// For messages: what people call this folder.
    fn called(&self) -> String {
        let name = self.root.file_name().unwrap_or_default();
        name.to_string_lossy().into_owned()
    }

    fn hear(&self, news: News) {
        let draw = match news {
            News::Line(_) => false,
            News::State(state, round) => self.hear_state(state, round),
            News::Report(Report::Passing {
                path,
                sending,
                done,
                total,
            }) => {
                let mut live = held(&self.live);
                let same = live.passing.as_ref().filter(|p| p.path == path);
                let (began, from) = same.map_or((Instant::now(), done), |p| (p.began, p.from));
                live.passing = Some(Passing {
                    path,
                    sending,
                    done,
                    total,
                    began,
                    from,
                });
                live.state = Some(State::Working);
                // Many small files in a second: not one drawing for each
                let late = live
                    .drawn
                    .is_none_or(|t| t.elapsed() > Duration::from_millis(300));
                if late {
                    live.drawn = Some(Instant::now());
                }
                late
            }
            News::Report(Report::Did { what, path }) => {
                let mut live = held(&self.live);
                live.passing = None;
                let at = disk::iso(disk::now_millis());
                live.last_change = Some(at.clone());
                if !path.is_empty() {
                    live.recent
                        .push_front(json!({ "what": what, "path": path, "at": at }));
                    live.recent.truncate(RECENT);
                }
                false // The state after this round comes at once
            }
        };
        if draw {
            self.desktop.changed();
        }
    }

    fn hear_state(&self, state: State, round: &Round) -> bool {
        let problems: Vec<(String, String)> = round
            .problems
            .iter()
            .map(|p| (p.path.clone(), p.text.clone()))
            .collect();
        let settled = !matches!(state, State::Working);
        let different = {
            let mut live = held(&self.live);
            let before = (live.state, live.waiting);
            let different = before != (Some(state), round.waiting)
                || live.later != round.later
                || live.problems != problems
                || round.changed > 0;
            live.state = Some(state);
            live.waiting = round.waiting;
            live.later = round.later.clone();
            // While it cannot look, the last known problems are still there
            if !matches!(state, State::Waiting | State::Paused) {
                live.problems = problems;
            }
            if state != State::Paused {
                live.paused_until = None;
            }
            if settled {
                live.passing = None;
            }
            different
        };
        if different && matches!(state, State::InStep | State::NeedsAttention) {
            self.tell_versions();
        }
        different
    }

    fn tell_versions(&self) {
        let Ok(all) = self.versions() else { return };
        let mut told = held(&self.told);
        let ids = |v: &Value| v["id"].as_str().unwrap_or("").to_string();
        let list = all.as_array().cloned().unwrap_or_default();
        let new: Vec<&Value> = match told.as_ref() {
            Some(old) => list.iter().filter(|v| !old.contains(&ids(v))).collect(),
            None => Vec::new(), // Those from before the start are on the page
        };
        match new[..] {
            [] => {}
            [one] => self.desktop.notify(
                &format!("Two versions of {}", one["name"].as_str().unwrap_or("")),
                "Changed here and on the server. Both are safe.",
            ),
            _ => self.desktop.notify(
                &format!("{} files have two versions", new.len()),
                "Changed here and on the server. All of them are safe.",
            ),
        }
        *told = Some(list.iter().map(ids).collect());
    }

    // ── For the pages ──

    pub fn state(&self) -> Value {
        let about = self.about();
        let live = held(&self.live);
        let chosen = self.chosen();
        let (state, why) = match (&live.ended, live.state) {
            _ if !chosen => ("new", None),
            (Some(why), _) => match why.strip_prefix("SIGN_IN ") {
                Some(why) => ("signedOut", Some(why.to_string())),
                None if why.contains("signed out") => ("signedOut", Some(why.clone())),
                None => ("stopped", Some(why.clone())),
            },
            (_, None) => ("working", None),
            (_, Some(State::Working)) => ("working", None),
            (_, Some(State::InStep)) => ("inStep", None),
            (_, Some(State::NeedsAttention)) => ("attention", None),
            (_, Some(State::Waiting)) => ("offline", None),
            (_, Some(State::Paused)) => ("paused", None),
        };
        json!({
            "id": self.id(),
            "called": self.called(),
            "server": about.server,
            "user": about.user,
            "kind": about.kind,
            "place": about.place,
            "device": about.device,
            "since": about.since,
            "onDemand": about.on_demand,
            "keyRemembered": held(&self.key).is_none(),
            "state": state,
            "why": why,
            "waiting": live.waiting,
            "later": live.later.len(),
            "problems": live.problems.iter().map(|(path, words)| {
                // Words for the terminal, which the page says with buttons
                let missing = words.contains("--allow-deletes");
                let words = match words.find("Was that on purpose?") {
                    Some(at) if missing => words[..at].trim_end(),
                    _ => words,
                };
                json!({ "path": path, "text": words, "missing": missing })
            }).collect::<Vec<_>>(),
            "passing": live.passing.as_ref().map(|p| {
                let time = p.began.elapsed().as_secs_f64();
                json!({
                    "path": p.path, "sending": p.sending, "done": p.done, "total": p.total,
                    "speed": if time > 1.0 { (p.done - p.from.min(p.done)) as f64 / time } else { 0.0 },
                })
            }),
            "recent": live.recent,
            "lastChange": live.last_change,
            "pausedUntil": live.paused_until,
        })
    }

    pub fn usage(&self) -> Result<Value, String> {
        let about = self.about();
        if about.kind == "share" {
            return Ok(Value::Null); // It counts for the person who shared it
        }
        let api = Api::new(&about.server, self.key(&about.server));
        let spaces = api.spaces().map_err(text)?;
        Ok(spaces.iter().find(|s| s.id == about.space).map_or(
            Value::Null,
            |s| json!({ "used": s.used_bytes, "limit": s.quota_bytes }),
        ))
    }

    /// The folders on the server, for choosing.
    pub fn tree(&self) -> Result<Value, String> {
        let journal = open_journal(&self.root)?;
        if journal.get("cursor").map_err(text)?.is_none() {
            let about = self.about();
            let key = self.key(&about.server).ok_or("Sign in again.")?;
            drop(journal);
            dainas_sync_engine::setup::learn(&self.root, &about.server, &key)?;
            return self.tree_of(&open_journal(&self.root)?);
        }
        self.tree_of(&journal)
    }

    fn tree_of(&self, journal: &Journal) -> Result<Value, String> {
        let all = choice::folders(journal).map_err(text)?;
        let loose: u64 = journal
            .remote
            .values()
            .filter(|r| r.kind == Kind::File && r.parent.is_none())
            .map(|r| r.size)
            .sum();
        let most = os::most_folders();
        Ok(json!({
            "folders": all.iter().map(|f| json!({
                "id": f.id,
                "parent": journal.remote.get(&f.id).and_then(|r| r.parent.clone()),
                "name": journal.remote.get(&f.id).map(|r| r.name.clone()),
                "files": f.files,
                "bytes": f.bytes,
                "here": f.here,
            })).collect::<Vec<_>>(),
            "looseBytes": loose,
            // Null: this system cannot do that
            "onDemand": cloud::POSSIBLE.then(|| dainas_sync_engine::setup::is_on_demand(journal)),
            "free": os::free_space(&self.root).map_err(text)?,
            "mostWatched": most,
        }))
    }

    /// Exactly these folders are to stay on the server only.
    pub fn choose(&self, out: &[String]) -> Result<(), String> {
        let journal = open_journal(&self.root)?;
        let known = |id: &String| {
            journal
                .remote
                .get(id)
                .is_some_and(|r| r.kind == Kind::Folder)
        };
        if let Some(odd) = out.iter().find(|id| !known(id)) {
            return Err(format!(
                "There is no such folder on the server any more: {odd}"
            ));
        }
        let mut before = journal.choices(choice::LEFT_OUT).map_err(text)?;
        before.extend(journal.choices(choice::WISH).map_err(text)?);
        // First what is new: if this ends in between, too much is left out for a moment, but nothing unwanted is fetched
        for id in out.iter().filter(|id| !before.contains(id)) {
            journal.choose(id, Some(choice::WISH)).map_err(text)?;
        }
        for id in before.iter().filter(|id| !out.contains(id)) {
            journal.choose(id, None).map_err(text)?;
        }
        self.look();
        Ok(())
    }

    /// Whether files come only when somebody opens them.
    pub fn on_demand(&self, on: bool) -> Result<(), String> {
        dainas_sync_engine::setup::on_demand(&self.root, on)?;
        held(&self.about).on_demand = on;
        Ok(())
    }

    /// Takes the content of files away from this computer that can be fetched again. What it says is for people.
    pub fn free(&self, path: &Path) -> Result<String, String> {
        if !self.is_connected() {
            return Err("This works only while the folder is kept in step. The server is asked first whether it has these files.".into());
        }
        let wait = held(&self.running).as_ref().map(|r| r.control.free(path));
        let done = match wait.map(|w| w.recv_timeout(Duration::from_secs(60))) {
            Some(Ok(done)) => done?,
            Some(Err(mpsc::RecvTimeoutError::Timeout)) => {
                return Ok("The app is still busy with other files. It follows by itself.".into())
            }
            _ => return Err("It was ended meanwhile.".into()),
        };
        self.look();
        let mut said = match done.files {
            0 => "Nothing could be freed.".into(),
            1 => "1 file is online only now.".to_string(),
            n => format!("{n} files are online only now."),
        };
        if let Some((first, why)) = done.kept.first() {
            let name = first.file_name().unwrap_or_default().to_string_lossy();
            said += &match done.kept.len() {
                1 => format!(" {name} stays: {why}."),
                n => format!(" {n} stay, for example {name}: {why}."),
            };
        }
        Ok(said)
    }

    /// Which of these are online only now. Asked again and again while somebody looks, so without the journal.
    pub fn away(&self, paths: &[String]) -> Vec<bool> {
        let away = |p: &String| os::look(&self.root.join(p)).is_ok_and(|m| m.away);
        paths.iter().map(away).collect()
    }

    /// At once, but not in the middle of a pause.
    pub(crate) fn look(&self) {
        if let Some(r) = held(&self.running).as_ref() {
            r.control.look();
        }
    }

    /// What is in one folder, on the server and here.
    pub fn files(&self, folder: Option<&str>) -> Result<Value, String> {
        let j = open_journal(&self.root)?;
        let mut way = Vec::new();
        let mut here = Some(self.root.clone());
        let mut at = folder;
        while let Some(id) = at {
            let r = j
                .remote
                .get(id)
                .filter(|r| r.kind == Kind::Folder && way.len() < 1000)
                .ok_or("This folder is not there any more.")?;
            way.push(json!({ "id": r.id, "name": r.name }));
            at = r.parent.as_deref();
        }
        way.reverse();
        for step in &way {
            let name = j.base.get(step["id"].as_str().unwrap_or(""));
            here = here.zip(name).map(|(h, b)| h.join(&b.local_name));
        }
        let mut sizes: HashMap<&str, u64> = HashMap::new();
        for r in j.remote.values().filter(|r| r.kind == Kind::File) {
            let mut up = r.parent.as_deref();
            while let Some(p) = up {
                *sizes.entry(p).or_default() += r.size;
                up = j.remote.get(p).and_then(|x| x.parent.as_deref());
            }
        }
        let out = choice::below(&j.remote, &left_out(&j)?);
        let two: HashSet<String> = self
            .versions_in(&j)
            .iter()
            .map(|v| v.original_id.clone())
            .collect();
        let busy = held(&self.live).passing.as_ref().map(|p| p.path.clone());
        let mut known: HashSet<String> = HashSet::new();
        let mut rows = Vec::new();
        for r in j.remote.values().filter(|r| r.parent.as_deref() == folder) {
            let b = j.base.get(&r.id);
            let local = b.map_or(r.name.clone(), |b| b.local_name.clone());
            let path = here.as_ref().map(|h| h.join(&local));
            let below = path
                .as_ref()
                .and_then(|p| p.strip_prefix(&self.root).ok())
                .map(os::shown);
            let passing = busy.as_ref().zip(below.as_ref()).is_some_and(|(busy, p)| {
                busy == p || (r.kind == Kind::Folder && Path::new(busy).starts_with(p))
            });
            let on_disk = path.as_ref().and_then(|p| os::look(p).ok());
            let status = if out.contains(&r.id) {
                "serverOnly"
            } else if passing {
                "passing"
            } else if two.contains(&r.id) {
                "two"
            } else if b.zip(on_disk.as_ref()).is_some_and(|(b, m)| {
                agreed(b, r) && (r.kind == Kind::Folder || m.away || m.stamp == b.stamp)
            }) {
                if on_disk.as_ref().is_some_and(|m| m.away) {
                    "away"
                } else {
                    "same"
                }
            } else {
                "waits"
            };
            known.insert(local);
            rows.push(json!({
                "id": r.id,
                "name": r.name,
                "folder": r.kind == Kind::Folder,
                "size": if r.kind == Kind::Folder { sizes.get(r.id.as_str()).copied().unwrap_or(0) } else { r.size },
                "changed": r.modified_at,
                "status": status,
                "path": on_disk.is_some().then_some(below).flatten(),
            }));
        }
        // What lies here and is not on the server, or not yet
        for e in here
            .iter()
            .flat_map(|h| fs::read_dir(h).ok())
            .flatten()
            .flatten()
        {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(m) = e.metadata() else { continue };
            if name == HIDDEN || known.contains(&name) {
                continue;
            }
            let millis = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
            rows.push(json!({
                "id": null,
                "name": name,
                "folder": m.is_dir(),
                "size": if m.is_dir() { 0 } else { m.len() },
                "changed": disk::iso(millis.map_or(0, |d| d.as_millis() as i64)),
                "status": "hereOnly",
                "path": e.path().strip_prefix(&self.root).ok().map(os::shown),
            }));
        }
        let key = |v: &Value| {
            let name = v["name"].as_str().unwrap_or("").to_lowercase();
            (v["folder"] != true, name)
        };
        rows.sort_by_key(key);
        Ok(json!({ "way": way, "rows": rows }))
    }

    pub fn holds(&self, path: &Path) -> bool {
        path.starts_with(&self.root)
    }

    /// The ID of what lies there. None: it is this folder itself.
    pub fn item_at(&self, path: &Path) -> Result<Option<String>, String> {
        let j = open_journal(&self.root)?;
        let below = path.strip_prefix(&self.root).map_err(text)?;
        if below.as_os_str().is_empty() {
            return Ok(None);
        }
        let known = Places::of(&j)
            .at(below)
            .filter(|b| j.remote.contains_key(&b.id));
        known
            .map(|b| Some(b.id.clone()))
            .ok_or_else(|| "This is not on the server yet.".into())
    }

    /// For the signs in file managers. They ask for whole folders at once.
    #[cfg(unix)]
    pub fn states(&self, paths: &[&Path]) -> Vec<Option<&'static str>> {
        if paths.is_empty() || !self.chosen() {
            return vec![None; paths.len()];
        }
        let (calm, working, busy, open) = {
            let live = held(&self.live);
            let problems = live.problems.iter().map(|(p, _)| p);
            (
                live.ended.is_none()
                    && matches!(live.state, Some(State::InStep | State::NeedsAttention)),
                live.state == Some(State::Working),
                live.passing.as_ref().map(|p| PathBuf::from(&p.path)),
                problems
                    .chain(&live.later)
                    .map(PathBuf::from)
                    .collect::<Vec<_>>(),
            )
        };
        let Some(index) = self.index(working) else {
            return vec![None; paths.len()];
        };
        // Something about the folder as a whole, for example that much is missing: then no folder in it is called synced
        let calm = calm && !open.iter().any(|p| p.as_os_str().is_empty());
        // What is never synced, such as links, is no reason to say that its folder waits
        let open: Vec<PathBuf> = open
            .into_iter()
            .filter(|p| !os::look(&self.root.join(p)).is_ok_and(|m| m.what == What::Other))
            .collect();
        let one = |path: &&Path| {
            let below = path.strip_prefix(&self.root).ok()?;
            let first = below.components().next()?;
            if first.as_os_str() == HIDDEN {
                return None;
            }
            let m = os::look(path).ok()?;
            let inside = |p: &PathBuf| p.starts_with(below);
            if busy.as_ref().is_some_and(inside) {
                return Some("passing");
            }
            let Some(known) = index.at(below) else {
                return (!index.view_only && self.may_be_sent(below, &m, index.device))
                    .then_some("waits");
            };
            if index.two.contains(&known.id) {
                return Some("two");
            }
            if !known.agreed || open.iter().any(inside) {
                return Some("waits");
            }
            match known.kind {
                Kind::Folder if index.open.contains(&known.id) => Some("waits"),
                // What was changed inside is only known after the next look at everything
                Kind::Folder => calm.then_some("same"),
                _ if m.stamp == known.stamp => Some("same"),
                _ => Some("waits"),
            }
        };
        paths.iter().map(one).collect()
    }

    /// Something that the server does not know: will it ever go there?
    #[cfg(unix)]
    fn may_be_sent(&self, below: &Path, m: &os::Meta, device: u64) -> bool {
        let scratch = m.what == What::File
            && below
                .file_name()
                .is_some_and(|n| is_scratch(&n.to_string_lossy()));
        let up = below.ancestors().skip(1);
        m.what != What::Other
            && m.device == device
            && !scratch
            && up
                .filter(|p| !p.as_os_str().is_empty())
                .all(|p| os::look(&self.root.join(p)).is_ok_and(|m| m.what == What::Folder))
    }

    /// Reading all notes takes a while with many files, and file managers ask often. So it is read again only when
    /// something was written. While much is written, what was read a moment ago is good enough: at the end the file
    /// managers hear of it once more.
    #[cfg(unix)]
    fn index(&self, working: bool) -> Option<Arc<Index>> {
        let mut kept = held(&self.index);
        let kept_both = self.settings.get().both_stay;
        let written = written(&self.root);
        if let Some(i) = kept.as_ref() {
            let same = i.written == written && i.both_stay == kept_both;
            let young = i.read_at.elapsed() < (i.took * 10).max(Duration::from_secs(1));
            if (same && i.settled) || (working && young) {
                return Some(i.clone());
            }
        }
        let began = Instant::now();
        // The time of a file changes only every few milliseconds: what was written just now may be written again with
        // the same time
        let settled = written.iter().all(|(time, _)| {
            time.is_none_or(|t| t.elapsed().is_ok_and(|e| e > Duration::from_millis(100)))
        });
        let j = open_journal(&self.root).ok()?;
        let mut open: HashSet<String> = HashSet::new();
        let out = choice::below(&j.remote, &left_out(&j).unwrap_or_default());
        for r in j.remote.values().filter(|r| !out.contains(&r.id)) {
            if !j.base.get(&r.id).is_some_and(|b| agreed(b, r)) {
                let mut up = r.parent.as_deref();
                while let Some(p) = up.filter(|p| open.insert(p.to_string())) {
                    up = j.remote.get(p).and_then(|x| x.parent.as_deref());
                }
            }
        }
        let known = j.base.values().map(|b| {
            let place = (
                b.parent.clone().unwrap_or_default(),
                os::place_key(&b.local_name),
            );
            let known = Known {
                id: b.id.clone(),
                kind: b.kind,
                stamp: b.stamp,
                agreed: j.remote.get(&b.id).is_some_and(|r| agreed(b, r)),
            };
            (place, known)
        });
        let two = self.versions_in(&j).into_iter().map(|v| v.original_id);
        let index = Arc::new(Index {
            known: known.collect(),
            two: two.collect(),
            open,
            view_only: j.get("rights").ok().flatten().as_deref() == Some("view"),
            device: os::look(&self.root).ok()?.device,
            written,
            both_stay: kept_both,
            settled,
            read_at: Instant::now(),
            took: began.elapsed(),
        });
        *kept = Some(index.clone());
        Some(index)
    }

    /// A path below this folder, for the programs of the desktop.
    pub fn inside(&self, path: &str, around: bool) -> Result<String, String> {
        let below = Path::new(path);
        let harmless = below
            .components()
            .all(|c| matches!(c, Component::Normal(n) if n != HIDDEN));
        let mut full = self.root.join(below);
        if around {
            // Something may be gone already
            while full != self.root && (!full.is_dir() || full == self.root.join(below)) {
                full.pop();
            }
        }
        // Not through links that lead somewhere else
        let real = os::real_path(&full).map_err(|_| "It is not there any more.")?;
        if !harmless || !real.starts_with(&self.root) {
            return Err("This lies outside of the folder.".into());
        }
        if os::is_program(&real).map_err(text)? {
            return Err(
                "This file is a program. Open it from the file manager if you trust it.".into(),
            );
        }
        real.to_str()
            .map(str::to_string)
            .ok_or_else(|| "The name is no valid text.".into())
    }

    /// After signing out. The files stay, and nothing is taken for deleted when somebody connects the folder again.
    pub fn put_notes_aside(&self) {
        let file = journal_file(&self.root);
        if let Ok(j) = open_journal(&self.root) {
            let _ = j.close();
        }
        let _ = fs::rename(&file, file.with_file_name("journal.old"));
        // Files that are online only could not be opened any more, so their names go. Nothing happens if this folder has
        // none, or if it belongs to another program
        let _ = cloud::unregister(&self.root);
    }
}

fn left_out(j: &Journal) -> Result<HashSet<String>, String> {
    let mut tops = HashSet::new();
    for state in [choice::LEFT_OUT, choice::WISH] {
        tops.extend(j.choices(state).map_err(text)?);
    }
    Ok(tops)
}

/// What this computer last had is what the server has now.
fn agreed(b: &Base, r: &Remote) -> bool {
    b.version == r.version && b.name == r.name && b.parent == r.parent
}

/// Items by where they lie on this disk.
struct Places<'a>(HashMap<(Option<&'a str>, String), &'a Base>);

impl<'a> Places<'a> {
    fn of(j: &'a Journal) -> Places<'a> {
        let key = |b: &'a Base| (b.parent.as_deref(), os::place_key(&b.local_name));
        Places(j.base.values().map(|b| (key(b), b)).collect())
    }

    fn at(&self, below: &Path) -> Option<&'a Base> {
        let mut found: Option<&Base> = None;
        for part in below.components() {
            let name = os::place_key(part.as_os_str().to_str()?);
            found = Some(self.0.get(&(found.map(|f| f.id.as_str()), name))?);
        }
        found
    }
}

/// What file managers ask for, from the notes of one moment.
#[cfg(unix)]
struct Index {
    /// By the folder (empty: the top) and the name here.
    known: HashMap<(String, String), Known>,
    /// Files that have a second version.
    two: HashSet<String>,
    /// Folders in which something has not arrived yet, or has to go.
    open: HashSet<String>,
    view_only: bool,
    device: u64,
    written: Written,
    both_stay: Vec<String>,
    /// Nothing else can have been written with the same time.
    settled: bool,
    read_at: Instant,
    took: Duration,
}

#[cfg(unix)]
struct Known {
    id: String,
    kind: Kind,
    stamp: Stamp,
    /// What this computer last had is what the server has now.
    agreed: bool,
}

#[cfg(unix)]
impl Index {
    fn at(&self, below: &Path) -> Option<&Known> {
        let mut found: Option<&Known> = None;
        for part in below.components() {
            let name = os::place_key(part.as_os_str().to_str()?);
            let up = found.map_or(String::new(), |f| f.id.clone());
            found = Some(self.known.get(&(up, name))?);
        }
        found
    }
}

/// When the notes were written the last time, and how long they are.
#[cfg(unix)]
type Written = [(Option<std::time::SystemTime>, u64); 2];

#[cfg(unix)]
fn written(root: &Path) -> Written {
    ["journal.db", "journal.db-wal"].map(|name| {
        let meta = fs::metadata(root.join(HIDDEN).join(name)).ok();
        let time = meta.as_ref().and_then(|m| m.modified().ok());
        (time, meta.map_or(0, |m| m.len()))
    })
}

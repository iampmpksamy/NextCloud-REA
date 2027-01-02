//! What stands behind the window and the tray: connected folders, each kept in step by a thread of its own, and the
//! calls of the pages. Nothing here knows about windows, so all of it can be tested without one.

#[cfg(unix)]
mod beside;
mod folder;
mod news;
mod settings;
#[cfg_attr(windows, path = "start_windows.rs")]
#[cfg_attr(unix, path = "start_linux.rs")]
mod start;
mod versions;

use dainas_sync_engine::api::{self, Api, Kind, Login};
use dainas_sync_engine::disk;
use dainas_sync_engine::line::{Line, SLOWEST};
use dainas_sync_engine::os;
use dainas_sync_engine::setup::{self, Connected, Files, NO_KEYRING};
use folder::Folder;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use settings::Settings;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

const REPOSITORY: &str = "https://github.com/iampmpksamy/NextCloud-REA";

/// What only the desktop can do.
pub trait Desktop: Send + Sync {
    /// A page in the browser, or a file or folder with the program that belongs to it.
    fn open(&self, what: &str) -> Result<(), String>;
    fn notify(&self, title: &str, text: &str);
    /// Something of `state` is different now.
    fn changed(&self);
    fn keep_key(&self, folder: &str, server: &str, key: &str) -> bool;
    fn find_key(&self, folder: &str, server: &str) -> Option<String>;
    fn forget_key(&self, folder: &str, server: &str);
}

pub(crate) fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// A device that is being signed in.
struct SignIn {
    /// Every try has its own number, so that an old one does not disturb a new one.
    number: u64,
    address: String,
    generation: String,
    login: Login,
    device: String,
    done: Option<Result<Approved, String>>,
    /// A folder is being connected with it. The keyring may ask for its password meanwhile, and nobody else waits.
    joining: bool,
}

#[derive(Clone)]
struct Approved {
    key: String,
    user: String,
    name: String,
    places: Vec<Value>,
}

pub struct Core {
    desktop: Arc<dyn Desktop>,
    settings: Arc<Settings>,
    folders: Mutex<Vec<Arc<Folder>>>,
    sign_in: Mutex<Option<SignIn>>,
    count: Mutex<u64>,
    line: Arc<Line>,
    metered: AtomicBool,
    #[cfg(unix)]
    beside: Arc<beside::Listeners>,
}

fn read<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("This call is not understood: {e}"))
}

#[derive(Deserialize)]
struct Which {
    id: String,
}

/// Of a folder with more files the others are asked for one by one.
#[cfg(unix)]
const MOST_IN_ONE: usize = 5000;

impl Core {
    /// `config`: the folder for the settings of this program. Starts what was running before.
    /// `metered`: whether the line costs money now. Known before anything starts, or large files would begin.
    pub fn new(config: &Path, desktop: Arc<dyn Desktop>, metered: bool) -> Arc<Core> {
        let settings = Arc::new(Settings::read(config));
        let line = Arc::new(Line::default());
        line.set_limit(
            settings
                .get()
                .upload_limit
                .map(|kb| kb.saturating_mul(1000)),
        );
        line.let_large_files_wait(metered && settings.get().spare_metered);
        #[cfg(unix)]
        let beside = Arc::new(beside::Listeners::default());
        let core = Arc::new_cyclic(|_me| {
            #[cfg(unix)]
            let desktop: Arc<dyn Desktop> = Arc::new(beside::Both {
                desktop,
                beside: beside.clone(),
                core: _me.clone(),
            });
            let folders = settings
                .get()
                .folders
                .iter()
                .map(|f| Folder::new(&f.path, desktop.clone(), settings.clone(), line.clone()))
                .collect();
            Core {
                desktop,
                settings,
                folders: Mutex::new(folders),
                sign_in: Mutex::new(None),
                count: Mutex::new(0),
                line,
                metered: AtomicBool::new(metered),
                #[cfg(unix)]
                beside,
            }
        });
        for (folder, known) in core.all().iter().zip(core.settings.get().folders) {
            if known.chosen {
                folder.start();
            }
        }
        core
    }

    /// For the file managers. `at`: another socket than the usual one.
    #[cfg(unix)]
    pub fn listen_beside(self: &Arc<Self>, at: Option<&Path>) -> Result<(), String> {
        let at = at.map(Path::to_path_buf).or_else(beside::place);
        beside::listen(self, &at.ok_or("There is no place for it.")?).map_err(text)
    }

    /// The connected folder that a file lies in. With folders inside each other: the inner one.
    fn around(&self, path: &Path) -> Option<Arc<Folder>> {
        let all = self.all().into_iter().filter(|f| f.holds(path));
        all.max_by_key(|f| f.root.components().count())
    }

    /// How these files and folders stand, by their whole paths. None: nothing to say about it.
    #[cfg(unix)]
    fn states(&self, paths: &[String]) -> Vec<Option<&'static str>> {
        let mut out = vec![None; paths.len()];
        for folder in self.all() {
            let mine: Vec<(usize, &Path)> = paths
                .iter()
                .enumerate()
                .map(|(i, p)| (i, Path::new(p)))
                .filter(|(_, p)| self.around(p).is_some_and(|f| f.root == folder.root))
                .collect();
            let asked: Vec<&Path> = mine.iter().map(|(_, p)| *p).collect();
            for ((i, _), state) in mine.iter().zip(folder.states(&asked)) {
                out[*i] = state;
            }
        }
        out
    }

    /// What lies in a folder, by its names. So a file manager that asks for one file after the other asks once.
    #[cfg(unix)]
    fn states_in(&self, folder: &Path) -> serde_json::Map<String, Value> {
        if self.around(folder).is_none() {
            return Default::default();
        }
        let names: Vec<String> = std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .take(MOST_IN_ONE)
            .collect();
        let paths: Vec<String> = names
            .iter()
            .map(|n| folder.join(n).to_string_lossy().into_owned())
            .collect();
        let states = self.states(&paths);
        names
            .into_iter()
            .zip(states.iter().map(|s| json!(s)))
            .collect()
    }

    /// The address of a file or folder on the web. `show`: `share`, `versions`, or nothing for the item itself.
    pub fn page_of(&self, path: &Path, show: &str) -> Result<String, String> {
        // Somebody may have come here through a link, or on Windows with other letters
        let real = path
            .parent()
            .zip(path.file_name())
            .and_then(|(up, name)| Some(os::real_path(up).ok()?.join(name)));
        let path = real.as_deref().unwrap_or(path);
        let folder = self
            .around(path)
            .ok_or("This lies in no connected folder.")?;
        let server = folder.about().server;
        Ok(match folder.item_at(path)? {
            None => match folder.about() {
                // The folder itself. One's own files, a workspace, or something that was shared
                a if a.kind == "share" => format!("{server}/item/{}{}", a.space, asks(show)),
                a if a.place.is_empty() => format!("{server}/files"),
                a => format!("{server}/w/{}/files", a.space),
            },
            Some(id) => format!("{server}/item/{id}{}", asks(show)),
        })
    }

    /// For the menu of a file manager.
    pub fn free(&self, path: &Path) -> Result<String, String> {
        let path = os::real_path(path).map_err(text)?;
        let folder = self.around(&path);
        folder
            .ok_or("This lies in no connected folder.")?
            .free(&path)
    }

    pub fn show_page_of(&self, path: &Path, show: &str) -> Result<(), String> {
        if !["open", "share", "versions"].contains(&show) {
            return Err("There is no such page.".into());
        }
        self.open_page(&self.page_of(path, show)?)
    }

    /// Asks the servers now and then for what others did, and tells it.
    pub fn listen(self: &Arc<Self>, every: Duration) {
        news::listen(self, every);
    }

    /// Whether the line that this computer uses now costs money, as far as its system knows.
    pub fn metered(&self, is: bool) {
        self.metered.store(is, Ordering::SeqCst);
        self.spare();
    }

    fn spare(&self) {
        let wait = self.metered.load(Ordering::SeqCst) && self.settings.get().spare_metered;
        if self.line.let_large_files_wait(wait) {
            self.all().iter().for_each(|f| f.look());
            self.desktop.changed();
        }
    }

    fn folder(&self, id: &str) -> Result<Arc<Folder>, String> {
        held(&self.folders)
            .iter()
            .find(|f| f.id() == id)
            .cloned()
            .ok_or_else(|| "This folder is not connected any more.".into())
    }

    fn all(&self) -> Vec<Arc<Folder>> {
        held(&self.folders).clone()
    }

    /// One call of a page. Some wait for the server, so never from the thread that draws the window.
    pub fn call(self: &Arc<Self>, name: &str, args: Value) -> Result<Value, String> {
        let nothing = Ok(Value::Null);
        match name {
            "state" => Ok(self.state()),
            "sign_in" => self.sign_in(args),
            "sign_in_again" => {
                let folder = self.folder(&read::<Which>(args)?.id)?;
                let server = folder.about().server;
                self.sign_in(json!({ "address": server, "plain": true, "again": folder.id() }))
            }
            "open_approval" => {
                let url = held(&self.sign_in)
                    .as_ref()
                    .map(|s| s.login.approve_url.clone());
                self.open_page(&url.ok_or("There is nothing to approve.")?)?;
                nothing
            }
            "cancel_sign_in" => {
                if !self.cancel() {
                    return Err("The folder is being connected already.".into());
                }
                nothing
            }
            "connect" => self.connect(args),
            "folders" => self.folder(&read::<Which>(args)?.id)?.tree(),
            "choose" => {
                #[derive(Deserialize)]
                struct Choice {
                    id: String,
                    /// Left away: as it is.
                    out: Option<Vec<String>>,
                    #[serde(rename = "onDemand")]
                    on_demand: Option<bool>,
                }
                let c: Choice = read(args)?;
                let folder = self.folder(&c.id)?;
                if let Some(on) = c.on_demand {
                    folder.on_demand(on)?; // First: otherwise everything would be fetched already
                }
                if let Some(out) = c.out {
                    folder.choose(&out)?;
                }
                self.settings.change(|s| {
                    s.folders
                        .iter_mut()
                        .filter(|f| f.path == folder.root)
                        .for_each(|f| f.chosen = true);
                })?;
                folder.start();
                self.desktop.changed();
                nothing
            }
            "files" => {
                #[derive(Deserialize)]
                struct In {
                    id: String,
                    folder: Option<String>,
                }
                let i: In = read(args)?;
                self.folder(&i.id)?.files(i.folder.as_deref())
            }
            "usage" => self.folder(&read::<Which>(args)?.id)?.usage(),
            "pause" => {
                #[derive(Deserialize)]
                struct Pause {
                    id: Option<String>,
                    minutes: Option<u64>,
                }
                let p: Pause = read(args)?;
                for f in self.some(p.id)? {
                    f.pause(p.minutes.map(|m| Duration::from_secs(m.min(10_000) * 60)));
                }
                nothing
            }
            "go_on" => {
                #[derive(Deserialize)]
                struct GoOn {
                    id: Option<String>,
                }
                for f in self.some(read::<GoOn>(args)?.id)? {
                    f.go_on();
                }
                nothing
            }
            "try_again" => {
                self.folder(&read::<Which>(args)?.id)?.restart(None);
                nothing
            }
            "missing" => {
                #[derive(Deserialize)]
                struct Missing {
                    id: String,
                    delete: bool,
                }
                let m: Missing = read(args)?;
                self.folder(&m.id)?.restart(Some(m.delete));
                nothing
            }
            "versions" => self.folder(&read::<Which>(args)?.id)?.versions(),
            "decide" => self
                .folder(&read::<Which>(args.clone())?.id)?
                .decide(read(args)?),
            "open" => {
                #[derive(Deserialize)]
                struct Open {
                    id: String,
                    #[serde(default)]
                    path: String,
                    /// The folder around it, and not the file itself.
                    #[serde(default)]
                    around: bool,
                }
                let o: Open = read(args)?;
                let path = self.folder(&o.id)?.inside(&o.path, o.around)?;
                self.desktop.open(&path)?;
                nothing
            }
            "away" => {
                #[derive(Deserialize)]
                struct Away {
                    id: String,
                    paths: Vec<String>,
                }
                let a: Away = read(args)?;
                Ok(self.folder(&a.id)?.away(&a.paths).into())
            }
            "free" => {
                #[derive(Deserialize)]
                struct Free {
                    id: String,
                    path: String,
                }
                let f: Free = read(args)?;
                let folder = self.folder(&f.id)?;
                let below = Path::new(&f.path);
                let inside = |c| matches!(c, std::path::Component::Normal(_));
                if !below.components().all(inside) {
                    return Err("This lies outside of the folder.".into());
                }
                Ok(folder.free(&folder.root.join(below))?.into())
            }
            "open_web" => {
                #[derive(Deserialize)]
                struct Web {
                    id: String,
                    search: Option<String>,
                }
                let w: Web = read(args)?;
                let mut page = self.folder(&w.id)?.about().server;
                if let Some(words) = w.search {
                    page += "/search?q=";
                    for b in words.bytes() {
                        match b {
                            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' => {
                                page.push(b as char)
                            }
                            _ => page += &format!("%{b:02X}"),
                        }
                    }
                }
                self.open_page(&page)?;
                nothing
            }
            "about" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "lowercase")]
                enum Show {
                    Source,
                    Licence,
                }
                #[derive(Deserialize)]
                struct About {
                    show: Show,
                }
                let a: About = read(args)?;
                // The licence asks for the source of exactly this version. One that is not released has no tag
                let version = env!("CARGO_PKG_VERSION");
                let at = if version.contains('-') { "HEAD".to_string() } else { format!("v{version}") };
                let page = match a.show {
                    Show::Source => format!("{REPOSITORY}/tree/{at}"),
                    Show::Licence => format!("{REPOSITORY}/blob/{at}/LICENSE"),
                };
                self.open_page(&page)?;
                nothing
            }
            "item_page" => {
                #[derive(Deserialize)]
                struct Page {
                    id: String,
                    item: String,
                    /// `link`: only say the address.
                    show: String,
                }
                let p: Page = read(args)?;
                let harmless = |t: &str| t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
                if !harmless(&p.item) || !harmless(&p.show) {
                    return Err("There is no such page.".into());
                }
                let page = format!("{}/item/{}", self.folder(&p.id)?.about().server, p.item);
                if p.show == "link" {
                    return Ok(page.into());
                }
                self.open_page(&(page + &asks(&p.show)))?;
                nothing
            }
            "sign_out" => self.sign_out(&read::<Which>(args)?.id),
            "set" => {
                #[derive(Deserialize)]
                struct Set {
                    theme: Option<String>,
                    #[serde(rename = "startsAlone")]
                    starts_alone: Option<bool>,
                    /// KB in a second. 0: as fast as it goes.
                    #[serde(rename = "uploadLimit")]
                    upload_limit: Option<u64>,
                    #[serde(rename = "spareMetered")]
                    spare_metered: Option<bool>,
                }
                let s: Set = read(args)?;
                if let Some(on) = s.starts_alone {
                    start::start_alone(on)?;
                }
                if let Some(theme) = s.theme {
                    if !["system", "light", "dark"].contains(&theme.as_str()) {
                        return Err("There is no such theme.".into());
                    }
                    self.settings.change(|all| all.theme = theme)?;
                }
                if let Some(kb) = s.upload_limit {
                    let limit = Some(kb).filter(|kb| *kb > 0);
                    if limit.is_some_and(|kb| !(SLOWEST / 1000..=10_000_000).contains(&kb)) {
                        return Err("This limit is too small or too large.".into());
                    }
                    self.settings.change(|all| all.upload_limit = limit)?;
                    self.line.set_limit(limit.map(|kb| kb.saturating_mul(1000)));
                }
                if let Some(on) = s.spare_metered {
                    self.settings.change(|all| all.spare_metered = on)?;
                    self.spare();
                }
                self.desktop.changed();
                nothing
            }
            "first_close" => {
                let first = !self.settings.get().told_background;
                if first {
                    self.settings.change(|s| s.told_background = true)?;
                }
                Ok(first.into())
            }
            _ => Err(format!("There is no call “{name}”.")),
        }
    }

    fn some(&self, id: Option<String>) -> Result<Vec<Arc<Folder>>, String> {
        Ok(match id {
            Some(id) => vec![self.folder(&id)?],
            None => self.all(),
        })
    }

    fn state(&self) -> Value {
        let sign_in = held(&self.sign_in).as_ref().map(|s| {
            let mut v = json!({
                "step": "approve",
                "code": s.login.user_code,
                "address": s.address,
            });
            match &s.done {
                Some(Ok(a)) => {
                    v["step"] = "choose".into();
                    v["name"] = a.name.clone().into();
                    v["places"] = a.places.clone().into();
                }
                Some(Err(why)) => {
                    v["step"] = "failed".into();
                    v["why"] = why.clone().into();
                }
                None => {}
            }
            v
        });
        json!({
            "folders": self.all().iter().map(|f| f.state()).collect::<Vec<_>>(),
            "signIn": sign_in,
            "theme": self.settings.get().theme,
            "startsAlone": start::starts_alone(),
            "uploadLimit": self.settings.get().upload_limit.unwrap_or(0),
            "spareMetered": self.settings.get().spare_metered,
            "metered": self.metered.load(Ordering::SeqCst),
            "version": env!("CARGO_PKG_VERSION"),
            "system": std::env::consts::OS,
            "home": os::home().unwrap_or_default().display().to_string(),
        })
    }

    /// Only pages. An address like `file:` from a server must not reach the desktop.
    fn open_page(&self, url: &str) -> Result<(), String> {
        let fine = (url.starts_with("https://") || url.starts_with("http://"))
            && !url.chars().any(|c| c.is_control() || c.is_whitespace());
        if !fine {
            return Err("The server named a page that cannot be opened.".into());
        }
        self.desktop.open(url)
    }

    // ── Signing in ──

    fn sign_in(self: &Arc<Self>, args: Value) -> Result<Value, String> {
        #[derive(Deserialize)]
        struct Server {
            address: String,
            #[serde(default)]
            plain: bool,
            /// A folder that is connected already and needs a new key.
            again: Option<String>,
        }
        let s: Server = read(args)?;
        let mut address = s.address.trim().trim_end_matches('/').to_string();
        if !address.contains("://") {
            address = format!("https://{address}");
        }
        if address == "https://" {
            return Err("Type the address of your server.".into());
        }
        if address.starts_with("http://") && setup::check_address(&address, false).is_err() {
            setup::check_address(&address, true)?;
            if !s.plain {
                return Ok(json!({ "plain": true }));
            }
        } else {
            setup::check_address(&address, false)?;
        }
        if !self.cancel() {
            return Err(
                "A folder is being connected. Is your keyring asking for its password?".into(),
            );
        }
        let api = Api::new(&address, None);
        let (_, generation) = api.server().map_err(text)?;
        let device = os::computer_name();
        let login = api.start_login(&device).map_err(text)?;
        let number = {
            let mut n = held(&self.count);
            *n += 1;
            *n
        };
        let (poll, url) = (login.poll_token.clone(), login.approve_url.clone());
        let pause = Duration::from_secs(login.poll_interval_seconds.clamp(1, 60));
        let at = address.clone();
        *held(&self.sign_in) = Some(SignIn {
            number,
            address,
            generation,
            login,
            device,
            done: None,
            joining: false,
        });
        let core = self.clone();
        let again = s.again;
        std::thread::spawn(move || {
            let done = loop {
                std::thread::sleep(pause);
                if !core.is_current(number) {
                    return;
                }
                match api.poll_login(&poll) {
                    Ok(Some(key)) => break core.approved(api, key),
                    Ok(None) | Err(api::Error::Later(_)) => {}
                    Err(e) => break Err(text(e)),
                }
            };
            let mut now = held(&core.sign_in);
            match now.as_mut().filter(|s| s.number == number) {
                Some(s) => s.done = Some(done),
                None => {
                    drop(now);
                    if let Ok(a) = done {
                        // Given up while the answer was on its way: no device stays behind on the server
                        let _ = Api::new(&at, Some(a.key)).sign_out();
                    }
                    return;
                }
            }
            drop(now);
            if let Some(id) = again {
                core.connected_again(&id);
            }
            core.desktop.changed();
        });
        self.desktop.changed();
        // Without a browser the page can still be opened by hand
        let opened = self.open_page(&url).is_ok();
        Ok(json!({ "opened": opened }))
    }

    fn is_current(&self, number: u64) -> bool {
        held(&self.sign_in)
            .as_ref()
            .is_some_and(|s| s.number == number)
    }

    fn approved(&self, mut api: Api, key: String) -> Result<Approved, String> {
        api.set_token(key.clone());
        let (user, name) = api.person().map_err(text)?;
        let taken = self.all();
        let is_here = |id: &str| taken.iter().any(|f| f.about().space == id);
        let mut places = Vec::new();
        for s in api.spaces().map_err(text)? {
            places.push(json!({
                "kind": "space", "id": s.id, "name": s.name, "own": s.kind == "personal", "here": is_here(&s.id),
            }));
        }
        for s in api.shared().map_err(text)? {
            if s.kind == Kind::Folder {
                places.push(json!({
                    "kind": "share", "id": s.id, "name": s.name, "own": false, "here": is_here(&s.id),
                    "by": s.by, "mayEdit": s.rights == "edit",
                }));
            }
        }
        Ok(Approved {
            key,
            user,
            name,
            places,
        })
    }

    /// The device that was approved but is not used is signed out on the server.
    /// False: a folder is being connected with it at this moment.
    fn cancel(&self) -> bool {
        let old = {
            let mut now = held(&self.sign_in);
            if now.as_ref().is_some_and(|s| s.joining) {
                return false;
            }
            now.take()
        };
        if let Some(SignIn {
            address,
            done: Some(Ok(a)),
            ..
        }) = old
        {
            std::thread::spawn(move || {
                let _ = Api::new(&address, Some(a.key)).sign_out();
            });
        }
        self.desktop.changed();
        true
    }

    fn connect(&self, args: Value) -> Result<Value, String> {
        #[derive(Deserialize)]
        struct To {
            folder: String,
            kind: String,
            place: String,
        }
        let to: To = read(args)?;
        let place = {
            let now = held(&self.sign_in);
            let Some(Ok(a)) = now.as_ref().and_then(|s| s.done.as_ref()) else {
                return Err("Sign in first.".into());
            };
            a.places
                .iter()
                .find(|p| p["id"] == to.place && p["kind"] == to.kind)
                .cloned()
                .ok_or("There is no such place on the server.")?
        };
        let root = PathBuf::from(&to.folder);
        if !root.is_absolute() {
            return Err("Choose a folder on this computer.".into());
        }
        // A Flatpak sees other places only through a window of the desktop, where changes are not noticed
        if lent(&root) {
            return Err("As a Flatpak, this app can only use folders in your home. Choose one there, or allow another place: see the guide.".into());
        }
        let made = !root.exists();
        fs::create_dir_all(&root).map_err(|e| format!("The folder cannot be used: {e}"))?;
        let done = os::real_path(&root).map_err(text).and_then(|root| {
            if os::home().is_some_and(|h| os::real_path(&h).unwrap_or(h).starts_with(&root)) {
                return Err("This folder holds your whole home. Choose one inside it.".into());
            }
            // One's own files need no name
            let name = place["name"].as_str().filter(|_| place["own"] != true);
            self.join(&root, &to.kind, &to.place, name.unwrap_or(""))
        });
        if done.is_err() && made {
            let _ = fs::remove_dir(&root); // Only if it is empty
        }
        done
    }

    fn join(&self, root: &Path, kind: &str, id: &str, name: &str) -> Result<Value, String> {
        let path = root.to_str().ok_or("The path is no valid text.")?;
        let (a, address, generation, device) = {
            let mut now = held(&self.sign_in);
            let s = now
                .as_mut()
                .filter(|s| !s.joining)
                .ok_or("Sign in first.")?;
            let Some(Ok(a)) = &s.done else {
                return Err("Sign in first.".into());
            };
            let a = a.clone();
            s.joining = true;
            (a, s.address.clone(), s.generation.clone(), s.device.clone())
        };
        let files = Files {
            address: &address,
            user: &a.user,
            generation: &generation,
            place: kind,
            id,
            device: &device,
            about: &[
                ("user_name", &a.name),
                ("place_name", name),
                ("connected_at", &disk::iso(disk::now_millis())),
            ],
        };
        let mut remembered = true;
        let done = setup::connect(root, &files, || {
            remembered = self.desktop.keep_key(path, &address, &a.key);
            Ok(())
        });
        let done = {
            let mut now = held(&self.sign_in);
            match done {
                Ok(done) => {
                    *now = None;
                    done
                }
                Err(why) => {
                    now.iter_mut().for_each(|s| s.joining = false);
                    return Err(why);
                }
            }
        };
        let key = a.key;
        self.settings.change(|all| {
            if !all.folders.iter().any(|f| f.path == root) {
                all.folders.push(settings::Known {
                    path: root.into(),
                    chosen: done == Connected::Again,
                });
            }
        })?;
        let known = self.folder(path);
        let folder = known.unwrap_or_else(|_| {
            let new = Folder::new(
                root,
                self.desktop.clone(),
                self.settings.clone(),
                self.line.clone(),
            );
            held(&self.folders).push(new.clone());
            new
        });
        folder.use_key((!remembered).then_some(key.clone()));
        let learned = if done == Connected::Again {
            folder.restart(None);
            Ok(())
        } else {
            setup::learn(root, &address, &key)
        };
        self.desktop.changed();
        Ok(json!({
            "id": folder.id(),
            "again": done == Connected::Again,
            "warning": (!remembered).then(|| format!("{NO_KEYRING} You will sign in again after each restart.")),
            "problem": learned.err(),
        }))
    }

    fn connected_again(&self, id: &str) {
        let done = self.folder(id).and_then(|f| {
            let a = f.about();
            self.join(&f.root, &a.kind, &a.space, &a.place)
        });
        let Err(why) = done else { return };
        let unused = held(&self.sign_in).as_mut().and_then(|s| {
            let old = s.done.take();
            s.done = Some(Err(why));
            Some((s.address.clone(), old?.ok()?.key))
        });
        if let Some((address, key)) = unused {
            // For example somebody else has signed in: no device stays behind on the server
            let _ = Api::new(&address, Some(key)).sign_out();
        }
    }

    /// The files here stay, and so does the trash. Whoever connects the folder again starts by comparing everything.
    fn sign_out(&self, id: &str) -> Result<Value, String> {
        let folder = self.folder(id)?;
        let about = folder.about();
        folder.end();
        let told = match folder.key(&about.server) {
            Some(key) => Api::new(&about.server, Some(key)).sign_out().map_err(text),
            None => Err("There is no key any more.".into()),
        };
        self.desktop.forget_key(id, &about.server);
        self.settings
            .change(|s| s.folders.retain(|f| f.path != folder.root))?;
        held(&self.folders).retain(|f| f.id() != id);
        folder.put_notes_aside();
        self.desktop.changed();
        // The device is still in the list of the server then, and somebody has to remove it there
        Ok(json!({ "stillKnown": told.is_err() }))
    }

    pub fn end(&self) {
        for f in self.all() {
            f.end();
        }
    }
}

/// The item itself needs no words in its address.
fn asks(show: &str) -> String {
    match show {
        "" | "open" => String::new(),
        show => format!("?show={show}"),
    }
}

/// The places where a desktop shows a program single folders of others: /run/user/1000/doc and /run/flatpak/doc.
fn lent(folder: &Path) -> bool {
    let mut parts = folder.components().skip(1).map(|c| c.as_os_str());
    parts.next().is_some_and(|p| p == "run")
        && match parts.next().and_then(|p| p.to_str()) {
            Some("user") => parts.nth(1).is_some_and(|p| p == "doc"),
            Some("flatpak") => parts.next().is_some_and(|p| p == "doc"),
            _ => false,
        }
}

#[test]
fn folders_that_are_only_lent_are_known() {
    for (folder, is) in [
        ("/run/user/1000/doc/1a2b/Files", true),
        ("/run/flatpak/doc/1a2b", true),
        ("/run/media/tom/disk", false),
        ("/run/user/1000/gvfs/x", false),
        ("/home/tom/run/user/1/doc", false),
    ] {
        assert_eq!(lent(Path::new(folder)), is, "{folder}");
    }
}

//! For the file managers of Linux: says how files stand, and where they are on the web. Over a socket that only the
//! same person can reach. Each question and each answer is one line of JSON; see docs/FILE-MANAGERS.md.

use crate::{held, text, Core, Desktop};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

/// More windows than anybody has open.
const MOST: usize = 32;
const LONGEST: u64 = 1_000_000;
/// While many files pass, the file managers ask again after each of these.
const PAUSE: Duration = Duration::from_secs(1);

#[derive(Default)]
pub struct Listeners {
    lines: Mutex<Vec<Arc<Mutex<UnixStream>>>>,
    asked: AtomicBool,
    /// Only one tells. Otherwise they would pile up behind somebody who does not read.
    telling: Mutex<()>,
    home: OnceLock<Option<(PathBuf, PathBuf)>>,
}

#[derive(Deserialize)]
struct Question {
    n: Value,
    #[serde(default)]
    look: Vec<String>,
    /// Everything that lies in there.
    folder: Option<String>,
    /// `share`, `versions`, `open`: the page in the browser. `link`: only its address.
    #[serde(rename = "do")]
    act: Option<String>,
    path: Option<String>,
}

fn say(line: &Mutex<UnixStream>, what: &Value) -> io::Result<()> {
    held(line).write_all(format!("{what}\n").as_bytes())
}

/// On some systems `/home` is a link to `/var/home`. Folders are known by their real place, and file managers show the
/// one that the person came from.
fn roots(core: &Core) -> Value {
    let mut all = Vec::new();
    for folder in core.all() {
        all.push(folder.id().to_string());
        let other = core.beside.home().as_ref().and_then(|(said, real)| {
            let below = folder.root.strip_prefix(real).ok()?;
            said.join(below).to_str().map(str::to_string)
        });
        all.extend(other);
    }
    json!({ "roots": all })
}

impl Listeners {
    /// What the person's folder is called, and where it really is, if that is different.
    fn home(&self) -> &Option<(PathBuf, PathBuf)> {
        self.home.get_or_init(|| {
            let said = dainas_sync_engine::os::home()?;
            let real = said.canonicalize().ok()?;
            (said != real).then_some((said, real))
        })
    }

    fn real(&self, path: String) -> String {
        let real = self.home().as_ref().and_then(|(said, real)| {
            let below = Path::new(&path).strip_prefix(said).ok()?;
            real.join(below).to_str().map(str::to_string)
        });
        real.unwrap_or(path)
    }

    /// Something is different. They ask again for what they show.
    pub fn tell(self: &Arc<Self>, core: &Weak<Core>) {
        if held(&self.lines).is_empty() || self.asked.swap(true, Ordering::SeqCst) {
            return;
        }
        let (all, core) = (self.clone(), core.clone());
        std::thread::spawn(move || {
            std::thread::sleep(PAUSE);
            let _one = held(&all.telling);
            all.asked.store(false, Ordering::SeqCst);
            let Some(core) = core.upgrade() else { return };
            let what = roots(&core);
            let lines = held(&all.lines).clone();
            for line in lines {
                if say(&line, &what).is_err() {
                    // Half a message may have arrived. Its thread ends with this, and takes it from the list
                    let _ = held(&line).shutdown(Shutdown::Both);
                }
            }
        });
    }
}

/// Where the file managers look for this program. Also inside a Flatpak, which shares this folder with the desktop.
pub fn place() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from)?;
    (base.is_absolute()).then(|| base.join("app/com.sixdainas.cloud/files.sock"))
}

/// From now on, until this program ends.
pub fn listen(core: &Arc<Core>, at: &Path) -> io::Result<()> {
    if let Some(dir) = at.parent() {
        std::fs::create_dir_all(dir)?;
        dainas_sync_engine::os::make_private(dir)?;
    }
    if UnixStream::connect(at).is_ok() {
        return Err(io::Error::new(
            ErrorKind::AddrInUse,
            "another one answers there",
        ));
    }
    match std::fs::remove_file(at) {
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
        _ => {} // It stayed behind when the last one was killed
    }
    let socket = UnixListener::bind(at)?;
    let core = Arc::downgrade(core);
    std::thread::spawn(move || {
        for line in socket.incoming() {
            let (Ok(line), Some(strong)) = (line, core.upgrade()) else {
                // For example too many open files. Not again at once
                std::thread::sleep(PAUSE);
                continue;
            };
            let all = strong.beside.clone();
            // Somebody who does not read must not hold up the others
            let _ = line.set_write_timeout(Some(Duration::from_secs(2)));
            let Ok(reader) = line.try_clone() else {
                continue;
            };
            let line = Arc::new(Mutex::new(line));
            {
                let mut lines = held(&all.lines);
                if lines.len() >= MOST {
                    continue;
                }
                lines.push(line.clone());
            }
            let core = core.clone();
            std::thread::spawn(move || {
                let _ = serve(&core, &line, BufReader::new(reader));
                held(&all.lines).retain(|l| !Arc::ptr_eq(l, &line));
            });
        }
    });
    Ok(())
}

fn serve(
    core: &Weak<Core>,
    line: &Mutex<UnixStream>,
    mut from: BufReader<UnixStream>,
) -> io::Result<()> {
    if let Some(core) = core.upgrade() {
        say(line, &roots(&core))?;
    }
    loop {
        let mut asked = Vec::new();
        let size = from.by_ref().take(LONGEST).read_until(b'\n', &mut asked)?;
        if size == 0 || asked.last() != Some(&b'\n') {
            return Ok(());
        }
        let q = match serde_json::from_slice::<Question>(&asked) {
            Ok(q) => q,
            Err(why) => {
                say(line, &json!({ "error": why.to_string() }))?;
                continue;
            }
        };
        let Some(core) = core.upgrade() else {
            return Ok(());
        };
        let mut a = match (&q.act, &q.path) {
            (Some(what), Some(path)) => match act(&core, what, Path::new(path)) {
                Ok(a) => a,
                Err(why) => {
                    // Somebody has chosen it in a menu, and the file manager has no place to say it
                    let name = Path::new(path).file_name().unwrap_or_default();
                    core.desktop
                        .notify(&format!("{}: not possible", name.to_string_lossy()), &why);
                    json!({ "error": why })
                }
            },
            _ => match q.folder {
                Some(f) => json!({ "states": core.states_in(Path::new(&core.beside.real(f))) }),
                None => {
                    let paths: Vec<String> =
                        q.look.into_iter().map(|p| core.beside.real(p)).collect();
                    json!({ "states": core.states(&paths) })
                }
            },
        };
        a["n"] = q.n;
        say(line, &a)?;
    }
}

fn act(core: &Core, what: &str, path: &Path) -> Result<Value, String> {
    if what == "link" {
        return Ok(json!({ "link": core.page_of(path, "")? }));
    }
    core.show_page_of(path, what).map_err(text)?;
    Ok(json!({ "done": true }))
}

/// Passes everything on, and tells the file managers as well when something changed.
pub struct Both {
    pub desktop: Arc<dyn Desktop>,
    pub beside: Arc<Listeners>,
    pub core: Weak<Core>,
}

impl Desktop for Both {
    fn open(&self, what: &str) -> Result<(), String> {
        self.desktop.open(what)
    }
    fn notify(&self, title: &str, text: &str) {
        self.desktop.notify(title, text);
    }
    fn changed(&self) {
        self.desktop.changed();
        self.beside.tell(&self.core);
    }
    fn keep_key(&self, folder: &str, server: &str, key: &str) -> bool {
        self.desktop.keep_key(folder, server, key)
    }
    fn find_key(&self, folder: &str, server: &str) -> Option<String> {
        self.desktop.find_key(folder, server)
    }
    fn forget_key(&self, folder: &str, server: &str) {
        self.desktop.forget_key(folder, server);
    }
}

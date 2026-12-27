use dainas_sync_engine::api::{Api, Kind, Shared};
use dainas_sync_engine::engine::{journal_file, Engine, Options, Round, Stop};
use dainas_sync_engine::journal::Journal;
use dainas_sync_engine::scan::HIDDEN;
use dainas_sync_engine::watch::Watch;
use dainas_sync_engine::{autostart, choice, disk, keyring, scan};
use std::fs::{self, File, TryLockError};
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::thread::sleep;
use std::time::Duration;

const USAGE: &str = "Keeps a folder in step with a 6DAiNAS Cloud server. A test version: keep another copy of your files.

  dainas-sync connect <address of the server> <folder>
      --name <text>         How this computer is called in the list of devices
      --workspace <name>    The files of a workspace instead of your own
      --shared <name>       A folder that somebody else has shared with you
      --by <person>         Who has shared it, if several have the same name
      --plain-http          Allow an address without encryption, at home only
  dainas-sync run <folder>
      --once                Compare once and end
      --interval <seconds>  How often to look, 10 if nothing is said
      --allow-deletes       Many files are missing here on purpose: delete them on the server too
      --bring-back          Fetch again what is missing here
      --verbose             Name every step
  dainas-sync status <folder>
  dainas-sync choose <folder>
      (nothing more)        Show the folders on the server, and which are on this computer
      --leave-out <path>    Keep this folder on the server only. The copy on this computer goes to its trash
      --take-in <path>      Fetch it again
      --yes                 Do not ask before
  dainas-sync autostart <folder>
      (nothing more)        Start with the sign-in to this computer, and now
      --off                 Not any more

Both `connect` and `run` take --token-stdin, for a computer without a keyring: the key of this device is then
written to the first output, or read from the input.
Deleted and replaced files lie in .dainas-sync/trash inside the folder for 30 days.";

struct Args {
    words: Vec<String>,
}

impl Args {
    fn flag(&mut self, name: &str) -> bool {
        let before = self.words.len();
        self.words.retain(|w| w != name);
        self.words.len() < before
    }

    fn value(&mut self, name: &str) -> Result<Option<String>, String> {
        let Some(at) = self.words.iter().position(|w| w == name) else {
            return Ok(None);
        };
        self.words.remove(at);
        if at < self.words.len() {
            Ok(Some(self.words.remove(at)))
        } else {
            Err(format!("Something is missing after {name}."))
        }
    }
}

fn main() -> ExitCode {
    let mut args = Args {
        words: std::env::args().skip(1).collect(),
    };
    let command = if args.words.is_empty() {
        String::new()
    } else {
        args.words.remove(0)
    };
    let done = match command.as_str() {
        "connect" => connect(args).map(|()| true),
        "run" => run(args),
        "status" => status(args).map(|()| true),
        "choose" => choose(args).map(|()| true),
        "autostart" => start_by_itself(args).map(|()| true),
        _ => {
            println!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(3), // Something is left for a person
        Err(text) => {
            eprintln!("{text}");
            ExitCode::FAILURE
        }
    }
}

fn folder(args: &Args, at: usize) -> Result<PathBuf, String> {
    let given = args.words.get(at).ok_or(USAGE)?;
    if args.words.len() > at + 1 {
        return Err(format!(
            "I do not understand “{}”.\n\n{USAGE}",
            args.words[at + 1]
        ));
    }
    fs::canonicalize(given).map_err(|e| format!("The folder {given} cannot be used: {e}"))
}

fn check_address(address: &str, plain_allowed: bool) -> Result<(), String> {
    if address.contains('@') {
        return Err("Leave out the name and password in the address.".into());
    }
    let host = address
        .strip_prefix("http://")
        .map(|rest| rest.split(['/', ':']).next().unwrap_or(""));
    match host {
        Some("localhost" | "127.0.0.1") => Ok(()),
        Some(_) if plain_allowed => Ok(()),
        Some(_) => Err("This address has no encryption: everybody on the way could read your files. Use https://, or --plain-http at home.".into()),
        None if address.starts_with("https://") => Ok(()),
        None => Err("Give the address as in the browser, for example https://cloud.example.com".into()),
    }
}

fn connect(mut args: Args) -> Result<(), String> {
    let name = args.value("--name")?;
    let workspace = args.value("--workspace")?;
    let shared = args.value("--shared")?;
    let by = args.value("--by")?;
    if workspace.is_some() && shared.is_some() {
        return Err("One folder can hold a workspace or a shared folder, not both.".into());
    }
    if by.is_some() && shared.is_none() {
        return Err(format!("--by belongs to --shared.\n\n{USAGE}"));
    }
    let plain = args.flag("--plain-http");
    let to_output = args.flag("--token-stdin");
    let given = args.flag("--token-given"); // For tests: an approved key comes from the input
    let address = args
        .words
        .first()
        .ok_or(USAGE)?
        .trim_end_matches('/')
        .to_string();
    let root = folder(&args, 1)?;
    check_address(&address, plain)?;
    let hidden = root.join(HIDDEN);
    // Connected already: then this only brings a new key, after the device was signed out or the folder was moved
    let known = if journal_file(&root).exists() {
        let held = lock(&root)?;
        Some((open_journal(&root)?, held))
    } else {
        not_nested(&root)?;
        None
    };
    let device = name
        .or_else(|| {
            fs::read_to_string("/proc/sys/kernel/hostname")
                .ok()
                .map(|n| n.trim().to_string())
        })
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Linux".into());

    let mut api = Api::new(&address, None);
    let say = |e: dainas_sync_engine::api::Error| e.to_string();
    let generation = api.generation().map_err(say)?;
    let token = if given {
        read_token()?
    } else {
        let login = api.start_login(&device).map_err(say)?;
        eprintln!(
            "Open this page, sign in, and compare the code:\n\n  {}\n\n  {}\n",
            login.approve_url, login.user_code
        );
        loop {
            sleep(Duration::from_secs(
                login.poll_interval_seconds.clamp(1, 60),
            ));
            match api.poll_login(&login.poll_token) {
                Ok(Some(token)) => break token,
                Ok(None) | Err(dainas_sync_engine::api::Error::Later(_)) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
    };
    api.set_token(token.clone());
    let user = api.account().map_err(say)?;
    let (place, space) = match &shared {
        Some(name) => {
            let all = api.shared().map_err(say)?;
            ("share", find_shared(&all, name, by.as_deref())?)
        }
        None => {
            let spaces = api.spaces().map_err(say)?;
            let space = match &workspace {
                None => spaces.iter().find(|s| s.kind == "personal"),
                Some(w) => spaces.iter().find(|s| s.kind != "personal" && s.name == *w),
            };
            let space = space.ok_or("There is no workspace with this name.")?;
            ("space", space.id.clone())
        }
    };
    let no_keyring = "This computer has no keyring that could hold the key of this device. Start again with --token-stdin and keep the printed key yourself.\nRemove the device that was just connected in the browser: Settings, Security and devices.";
    if let Some((journal, _held)) = known {
        let same =
            |key: &str, value: &str| journal.get(key).is_ok_and(|v| v.as_deref() == Some(value));
        if !same("user", &user) || !same("space", &space) {
            return Err("This folder is connected with other files already. Nothing was changed. Choose another folder.".into());
        }
        if to_output {
            println!("{token}");
        } else if !given && !keyring::store(&root.display().to_string(), &address, &token) {
            return Err(no_keyring.into());
        }
        journal.set("server", &address).map_err(|e| e.to_string())?;
        eprintln!(
            "Connected again. Now: dainas-sync run \"{}\"",
            root.display()
        );
        return Ok(());
    }

    let io = |e: std::io::Error| format!("The folder cannot be prepared: {e}");
    fs::create_dir_all(&hidden).map_err(io)?;
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o700)).map_err(io)?;
    // Under its name only when everything is in it
    let unfinished = hidden.join("journal.new");
    let _ = fs::remove_file(&unfinished);
    let db = |e: rusqlite::Error| format!("The folder cannot be prepared: {e}");
    let journal = Journal::open(&unfinished).map_err(db)?;
    for (key, value) in [
        ("server", &address),
        ("user", &user),
        ("place", &place.to_string()),
        ("space", &space),
        ("device", &device),
        ("generation", &generation),
    ] {
        journal.set(key, value).map_err(db)?;
    }
    journal.close().map_err(db)?;
    // What an earlier journal has left behind would be played into this one
    for old in ["journal.db-wal", "journal.db-shm"] {
        match fs::remove_file(hidden.join(old)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(e)),
            _ => {}
        }
    }
    fs::rename(&unfinished, journal_file(&root)).map_err(io)?;
    disk::sync_folder(&hidden).map_err(io)?;

    if to_output {
        println!("{token}");
    } else if !given && !keyring::store(&root.display().to_string(), &address, &token) {
        fs::remove_file(journal_file(&root)).map_err(io)?;
        return Err(no_keyring.into());
    }
    // What there is, so that somebody can choose before anything is fetched
    let learned = Journal::open(&journal_file(&root))
        .map_err(|e| e.to_string())
        .and_then(|journal| {
            let api = Api::new(&address, Some(token.clone()));
            let options = Options {
                settle: Duration::ZERO,
                allow_deletes: false,
                verbose: false,
            };
            Engine::new(&root, journal, api, options)
                .and_then(|mut e| e.learn())
                .map_err(|s| match s {
                    Stop::Offline(t) | Stop::Needs(t) => t,
                    Stop::Again => "the server changes at the moment".into(),
                })
        });
    match learned {
        Ok(()) => eprintln!(
            "Not everything has to be on this computer: dainas-sync choose \"{}\"",
            root.display()
        ),
        Err(why) => eprintln!("The list of folders could not be fetched yet: {why}"),
    }
    eprintln!("Connected. Now: dainas-sync run \"{}\"", root.display());
    Ok(())
}

fn find_shared(all: &[Shared], name: &str, by: Option<&str>) -> Result<String, String> {
    let fits: Vec<&Shared> = all
        .iter()
        .filter(|s| s.name == name && by.is_none_or(|by| s.by == by))
        .collect();
    let folders: Vec<&&Shared> = fits.iter().filter(|s| s.kind == Kind::Folder).collect();
    let list = |some: &mut dyn Iterator<Item = &Shared>| {
        some.filter(|s| s.kind == Kind::Folder)
            .map(|s| {
                let rights = if s.rights == "edit" {
                    ""
                } else {
                    ", for viewing only"
                };
                format!("\n  “{}” by {}{rights}", s.name, s.by)
            })
            .collect::<String>()
    };
    match folders[..] {
        [one] => Ok(one.id.clone()),
        [] if !fits.is_empty() => Err(format!(
            "“{name}” is a single file. Only folders can be connected."
        )),
        [] => {
            let there = list(&mut all.iter());
            Err(if there.is_empty() {
                "Nobody has shared a folder with you.".into()
            } else {
                format!("No folder with this name was shared with you. There are:{there}")
            })
        }
        _ if by.is_none() => Err(format!(
            "Several have this name. Add --by and the person:{}",
            list(&mut fits.iter().copied())
        )),
        _ => Err("This person has shared several folders with this name. One of them needs another name first.".into()),
    }
}

/// One synced folder inside another would be sent into itself without end.
fn not_nested(root: &Path) -> Result<(), String> {
    let other = |p: &Path| {
        Err(format!(
            "{} is connected already. A connected folder cannot lie inside another one.",
            p.display()
        ))
    };
    for above in root.ancestors().skip(1) {
        if journal_file(above).exists() {
            return other(above);
        }
    }
    let mut open = vec![root.to_path_buf()];
    while let Some(dir) = open.pop() {
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                if journal_file(&entry.path()).exists() {
                    return other(&entry.path());
                }
                open.push(entry.path());
            }
        }
    }
    Ok(())
}

fn read_token() -> Result<String, String> {
    let mut text = String::new();
    std::io::stdin()
        .take(1000)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    let token = text.trim().to_string();
    if token.is_empty() {
        return Err("There is no key in the input.".into());
    }
    Ok(token)
}

/// Only one program at a time in one folder. Ends with the program, also after a crash.
fn lock(root: &Path) -> Result<File, String> {
    let file = File::create(root.join(HIDDEN).join("lock")).map_err(|e| e.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => {
            Err("This folder is kept in step already by another dainas-sync.".into())
        }
        Err(TryLockError::Error(e)) => Err(format!("The folder cannot be locked: {e}")),
    }
}

fn open_journal(root: &Path) -> Result<Journal, String> {
    let file = journal_file(root);
    if !file.exists() {
        return Err(
            "This folder is not connected. Is its disk there? If it is new: dainas-sync connect"
                .into(),
        );
    }
    Journal::open(&file).map_err(|e| format!("The notes about this folder cannot be read: {e}"))
}

fn run(mut args: Args) -> Result<bool, String> {
    let once = args.flag("--once");
    let from_input = args.flag("--token-stdin");
    let bring_back = args.flag("--bring-back");
    let number = |v: Option<String>, or: u64| -> Result<u64, String> {
        v.map_or(Ok(or), |v| {
            v.parse().map_err(|_| format!("“{v}” is no number."))
        })
    };
    let interval = Duration::from_secs(number(args.value("--interval")?, 10)?.max(1));
    let settle = Duration::from_millis(number(args.value("--settle-ms")?, 2000)?);
    let allow_deletes = args.flag("--allow-deletes");
    let verbose = args.flag("--verbose");
    let root = folder(&args, 0)?;
    let journal = open_journal(&root)?;
    let _lock = lock(&root)?;
    let note = |key: &str| -> Result<String, String> {
        journal
            .get(key)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "This folder is not connected completely.".to_string())
    };
    let (server, user) = (note("server")?, note("user")?);
    let token = if from_input {
        read_token()?
    } else {
        keyring::find(&root.display().to_string(), &server).ok_or("There is no key for this folder in the keyring. Is the keyring locked? Was the folder moved? Then connect it again with: dainas-sync connect")?
    };
    let api = Api::new(&server, Some(token));
    let mut waited = Duration::from_secs(2);
    loop {
        match api.account() {
            Ok(id) if id == user => break,
            Ok(_) => return Err("This key belongs to another account. Nothing was changed.".into()),
            Err(dainas_sync_engine::api::Error::Later(why)) if !once => {
                println!("Waiting for the server: {why}");
                sleep(waited);
                waited = (waited * 2).min(Duration::from_secs(300));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let text = |s: Stop| match s {
        Stop::Again => "All files have to be compared again.".into(),
        Stop::Offline(t) | Stop::Needs(t) => t,
    };
    let mut engine = Engine::new(
        &root,
        journal,
        api,
        Options {
            settle,
            allow_deletes,
            verbose,
        },
    )
    .map_err(text)?;
    if bring_back {
        println!(
            "{} files and folders are fetched again.",
            engine.bring_back().map_err(text)?
        );
    }

    let mut watch = Watch::new();
    let mut warned = false;
    let mut said: Option<String> = None;
    let mut away = 0u32;
    let mut quiet = 0u32;
    loop {
        // What comes from now on may be too late for this look
        watch.forget();
        let wait = match engine.round() {
            Ok(round) => {
                away = 0;
                quiet = if round.changed > 0 { 0 } else { quiet + 1 };
                let busy = round.changed > 0 || round.waiting > 0;
                let line = describe(&round, engine.counts());
                if verbose {
                    println!("{} changed, {} waiting", round.changed, round.waiting);
                }
                let state = match (busy, round.problems.is_empty()) {
                    (true, _) => "working",
                    (_, true) => "in step",
                    _ => "needs attention",
                };
                write_status(&root, state, &round);
                if !busy && said.as_ref() != Some(&line) {
                    println!("{line}");
                    said = Some(line.clone());
                }
                // What still waits after a minute without any progress is left for the next time
                let patience = 60_000 / settle.as_millis().clamp(100, 2000) as u32;
                if once && (!busy || quiet > patience) {
                    if busy {
                        println!("{line}");
                    }
                    return Ok(!busy && round.problems.is_empty());
                }
                match (round.changed > 0, busy) {
                    (true, _) => Duration::ZERO,
                    (_, true) => settle.clamp(Duration::from_millis(100), Duration::from_secs(2)),
                    _ => interval,
                }
            }
            Err(Stop::Again) => Duration::from_millis(200),
            Err(Stop::Offline(why)) => {
                if once {
                    return Err(why);
                }
                away += 1;
                write_status(&root, "waiting for the server", &Round::default());
                if away == 1 {
                    println!("{why}");
                    said = None;
                }
                Duration::from_secs(2u64 << away.min(6)).min(Duration::from_secs(120))
            }
            Err(Stop::Needs(why)) => {
                write_status(&root, &why, &Round::default());
                return Err(why);
            }
        };
        if once || wait != interval {
            sleep(wait);
            continue;
        }
        watch.follow(&engine.folders);
        if watch.too_many && !warned {
            warned = true;
            println!("There are too many folders to be told about changes at once, so changes here are noticed every {} seconds. An administrator can raise fs.inotify.max_user_watches.", interval.as_secs());
        }
        watch.wait(wait);
    }
}

/// Which folders are on this computer. The program that runs reads the choice within seconds.
fn choose(mut args: Args) -> Result<(), String> {
    let out = args.value("--leave-out")?;
    let back = args.value("--take-in")?;
    let sure = args.flag("--yes");
    let root = folder(&args, 0)?;
    let journal = open_journal(&root)?;
    let db = |e: rusqlite::Error| format!("The notes about this folder cannot be used: {e}");
    if journal.get("cursor").map_err(db)?.is_none() {
        return Err(
            "It is not known yet which folders there are. Start once: dainas-sync run".into(),
        );
    }
    let all = choice::folders(&journal).map_err(db)?;
    let size = |b: u64| match b {
        0..=999_999 => format!("{} KB", b.div_ceil(1000)),
        1_000_000..=999_999_999 => format!("{} MB", b.div_ceil(1_000_000)),
        _ => format!("{:.1} GB", b as f64 / 1e9),
    };
    let find = |path: &str| {
        let path = path.trim_matches('/');
        all.iter()
            .find(|f| f.path == path)
            .ok_or_else(|| format!("There is no folder “{path}” on the server."))
    };
    match (out, back) {
        (Some(_), Some(_)) => return Err("One after the other, please.".into()),
        (Some(path), None) => {
            let f = find(&path)?;
            if !f.here {
                return Err("It is left out already.".into());
            }
            println!(
                "“{}” with {} files ({}) stays on the server, also for your other devices. Only the copy on this computer goes: it lies in .dainas-sync/trash for 30 days.",
                f.path,
                f.files,
                size(f.bytes)
            );
            let kept = never_sent(&root, &journal, &f.id);
            if kept > 0 {
                println!("{kept} files in it are never sent to the server, such as *.part and *.tmp. They go to that trash too, and are lost after the 30 days. Move them out first if you need them.");
            }
            if !sure && !asked("Leave it out? [y/N] ")? {
                return Err("Nothing was changed.".into());
            }
            journal.choose(&f.id, Some(choice::WISH)).map_err(db)?;
        }
        (None, Some(path)) => {
            let f = find(&path)?;
            if f.here {
                return Err("It is on this computer already.".into());
            }
            if let Some(above) = all
                .iter()
                .filter(|x| !x.here && f.path.starts_with(&format!("{}/", x.path)))
                .min_by_key(|x| x.path.len())
            {
                return Err(format!(
                    "“{}” above it is left out as well. Take that one in first.",
                    above.path
                ));
            }
            journal.choose(&f.id, None).map_err(db)?;
            println!(
                "“{}” with {} files ({}) is fetched again.",
                f.path,
                f.files,
                size(f.bytes)
            );
        }
        (None, None) => {
            if all.is_empty() {
                println!("There are no folders on the server yet.");
            }
            for f in &all {
                println!(
                    "[{}] {}  ({} files, {})",
                    if f.here { "x" } else { " " },
                    f.path,
                    f.files,
                    size(f.bytes)
                );
            }
            return Ok(());
        }
    }
    if lock(&root).is_ok() {
        println!("That happens the next time when dainas-sync runs.");
    }
    Ok(())
}

/// Files in a folder here that stay on this computer because of their names.
fn never_sent(root: &Path, journal: &Journal, id: &str) -> usize {
    let mut names = Vec::new();
    let mut at = Some(id);
    while let Some(b) = at.and_then(|id| journal.base.get(id)) {
        names.push(b.local_name.as_str());
        at = b.parent.as_deref();
    }
    if names.is_empty() {
        return 0;
    }
    let mut path = root.to_path_buf();
    path.extend(names.iter().rev());
    let known: std::collections::HashSet<u64> =
        journal.base.values().map(|b| b.stamp.inode).collect();
    let mut count = 0;
    let mut open = vec![path];
    while let Some(dir) = open.pop() {
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if meta.is_dir() {
                open.push(entry.path());
            } else if scan::is_scratch(&entry.file_name().to_string_lossy())
                && !known.contains(&scan::stamp(&meta).inode)
            {
                count += 1;
            }
        }
    }
    count
}

fn asked(question: &str) -> Result<bool, String> {
    use std::io::Write;
    print!("{question}");
    let _ = std::io::stdout().flush();
    let mut answer = String::new();
    std::io::stdin()
        .read_line(&mut answer)
        .map_err(|e| e.to_string())?;
    Ok(matches!(answer.trim(), "y" | "Y" | "yes"))
}

/// Without links and `..`, also if the last parts of it are not there any more.
fn real_path(path: &Path) -> Option<PathBuf> {
    fs::canonicalize(path)
        .ok()
        .or_else(|| Some(real_path(path.parent()?)?.join(path.file_name()?)))
}

fn start_by_itself(mut args: Args) -> Result<(), String> {
    let off = args.flag("--off");
    if off {
        // The folder may be gone, and its service must go all the same
        let given = args.words.first().ok_or(USAGE)?;
        let given = std::path::absolute(given).map_err(|e| e.to_string())?;
        let root = real_path(&given).unwrap_or(given);
        autostart::turn_off(&root)?;
        println!("It does not start by itself any more.");
        return Ok(());
    }
    let root = folder(&args, 0)?;
    let journal = open_journal(&root)?;
    match lock(&root) {
        Ok(lock) => drop(lock),
        Err(_) if autostart::is_on(&root) => {
            println!("It starts with your sign-in already, and runs now.");
            return Ok(());
        }
        Err(_) => return Err("It runs already in another place. End that first.".into()),
    }
    let server = journal.get("server").ok().flatten().unwrap_or_default();
    if keyring::find(&root.display().to_string(), &server).is_none() {
        return Err(
            "There is no key for this folder in the keyring, so it could not start by itself."
                .into(),
        );
    }
    autostart::turn_on(&root)?;
    println!(
        "It runs now, and starts with your sign-in. What it says: journalctl --user -u {}",
        autostart::name(&root)
    );
    Ok(())
}

fn describe(round: &Round, (files, folders): (usize, usize)) -> String {
    let mut text = if round.problems.is_empty() {
        format!("In step: {files} files, {folders} folders.")
    } else {
        format!("{files} files and {folders} folders are known. Something needs your attention:")
    };
    if round.waiting > 0 {
        text = format!(
            "Not finished: {} files or folders are waiting.",
            round.waiting
        );
    }
    for p in &round.problems {
        text += &if p.path.is_empty() {
            format!("\n  ! {}", p.text)
        } else {
            format!("\n  ! {}: {}", p.path, p.text)
        };
    }
    text
}

/// For `status`, and later for the window of the app. No secrets are in it.
fn write_status(root: &Path, state: &str, round: &Round) {
    let hidden = root.join(HIDDEN);
    if !journal_file(root).exists() {
        return; // The disk is away. Nothing is written into the empty place.
    }
    let about = serde_json::json!({
        "state": state,
        "at": disk::iso(disk::now_millis()),
        "waiting": round.waiting,
        "problems": round.problems.iter().map(|p| serde_json::json!({ "path": p.path, "text": p.text })).collect::<Vec<_>>(),
    });
    let new = hidden.join("status.new");
    if fs::write(&new, about.to_string()).is_ok() {
        let _ = fs::rename(&new, hidden.join("status.json"));
    }
}

fn status(args: Args) -> Result<(), String> {
    let root = folder(&args, 0)?;
    let journal = open_journal(&root)?;
    let server = journal.get("server").ok().flatten().unwrap_or_default();
    println!("Server: {server}");
    let file = root.join(HIDDEN).join("status.json");
    let said: serde_json::Value = fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let Some(state) = said["state"].as_str() else {
        println!("It has not run yet.");
        return Ok(());
    };
    let running = lock(&root).is_err();
    println!(
        "{}: {state}, at {}",
        if running {
            "Running"
        } else {
            "Not running. Last"
        },
        said["at"].as_str().unwrap_or("?")
    );
    for p in said["problems"].as_array().into_iter().flatten() {
        println!(
            "  ! {}: {}",
            p["path"].as_str().unwrap_or(""),
            p["text"].as_str().unwrap_or("")
        );
    }
    Ok(())
}

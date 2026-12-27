use dainas_sync_engine::api::Api;
use dainas_sync_engine::engine::{journal_file, Engine, Options, Round, Stop};
use dainas_sync_engine::journal::Journal;
use dainas_sync_engine::scan::HIDDEN;
use dainas_sync_engine::{disk, keyring};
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
      --plain-http          Allow an address without encryption, at home only
  dainas-sync run <folder>
      --once                Compare once and end
      --interval <seconds>  How often to look, 10 if nothing is said
      --allow-deletes       Many files are missing here on purpose: delete them on the server too
      --bring-back          Fetch again what is missing here
  dainas-sync status <folder>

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
    if journal_file(&root).exists() {
        return Err("This folder is connected already.".into());
    }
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
    let spaces = api.spaces().map_err(say)?;
    let space = match &workspace {
        None => spaces.iter().find(|s| s.kind == "personal"),
        Some(w) => spaces.iter().find(|s| s.kind != "personal" && s.name == *w),
    }
    .ok_or("There is no workspace with this name.")?;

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
        ("space", &space.id),
        ("device", &device),
        ("generation", &generation),
    ] {
        journal.set(key, value).map_err(db)?;
    }
    journal.close().map_err(db)?;
    fs::rename(&unfinished, journal_file(&root)).map_err(io)?;
    disk::sync_folder(&hidden).map_err(io)?;

    if to_output {
        println!("{token}");
    } else if !given && !keyring::store(&root.display().to_string(), &token) {
        fs::remove_file(journal_file(&root)).map_err(io)?;
        return Err("This computer has no keyring that could hold the key of this device. Start again with --token-stdin and keep the printed key yourself.\nRemove the device that was just connected in the browser: Settings, Security and devices.".into());
    }
    eprintln!("Connected. Now: dainas-sync run \"{}\"", root.display());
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
        keyring::find(&root.display().to_string())
            .ok_or("The keyring does not give out the key of this device. Is it locked?")?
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
        Stop::Offline(t) | Stop::Needs(t) => t,
    };
    let mut engine = Engine::new(
        &root,
        journal,
        api,
        Options {
            settle,
            allow_deletes,
        },
    )
    .map_err(text)?;
    if bring_back {
        println!(
            "{} files and folders are fetched again.",
            engine.bring_back().map_err(text)?
        );
    }

    let mut said: Option<String> = None;
    let mut away = 0u32;
    let mut quiet = 0u32;
    loop {
        let wait = match engine.round() {
            Ok(round) => {
                away = 0;
                quiet = if round.changed > 0 { 0 } else { quiet + 1 };
                let busy = round.changed > 0 || round.waiting > 0;
                let line = describe(&round, engine.counts());
                write_status(&root, if busy { "working" } else { "in step" }, &round);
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
        sleep(wait);
    }
}

fn describe(round: &Round, (files, folders): (usize, usize)) -> String {
    let mut text = format!("In step: {files} files, {folders} folders.");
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

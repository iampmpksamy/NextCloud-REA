//! Compares again and again, until somebody says stop. Used by the program for the terminal and by the window.

use crate::api::{self, Api};
use crate::disk;
use crate::engine::{journal_file, Engine, Options, Report, Round, Stop};
use crate::scan::HIDDEN;
use crate::setup::{lock, open_journal};
use crate::watch::Watch;
use rustix::event::{eventfd, EventfdFlags};
use std::fs;
use std::os::fd::OwnedFd;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Reaches a run from outside.
pub struct Control {
    bell: Option<OwnedFd>,
    /// The piece that is on its way still arrives, then the transfer rests. It goes on from there later.
    halt: Arc<AtomicBool>,
    wish: Mutex<Wish>,
}

#[derive(Default)]
struct Wish {
    end: bool,
    /// `Some(None)`: until somebody says go on.
    pause: Option<Option<Instant>>,
}

impl Default for Control {
    fn default() -> Control {
        Control {
            bell: eventfd(0, EventfdFlags::NONBLOCK | EventfdFlags::CLOEXEC).ok(),
            halt: Arc::default(),
            wish: Mutex::default(),
        }
    }
}

impl Control {
    fn change(&self, f: impl FnOnce(&mut Wish)) {
        {
            let mut wish = self.wish.lock().unwrap_or_else(|e| e.into_inner());
            f(&mut wish);
            self.halt
                .store(wish.end || wish.pause.is_some(), Ordering::SeqCst);
        }
        self.ring();
    }

    /// Ends the waiting for the next look. A pause goes on.
    pub fn look(&self) {
        self.ring();
    }

    fn ring(&self) {
        if let Some(bell) = &self.bell {
            let _ = rustix::io::write(bell, &1u64.to_ne_bytes());
        }
    }

    pub fn end(&self) {
        self.change(|w| w.end = true);
    }

    /// `None`: until `go_on`.
    pub fn pause(&self, time: Option<Duration>) {
        self.change(|w| w.pause = Some(time.map(|t| Instant::now() + t)));
    }

    /// Also ends any waiting: it looks at once.
    pub fn go_on(&self) {
        self.change(|w| w.pause = None);
    }

    /// Not longer than this, and only until something is wished.
    fn rest(&self, longest: Duration, watch: Option<&mut Watch>) {
        match watch {
            Some(watch) => watch.wait(longest, self.bell.as_ref()),
            None => Watch::none().wait(longest, self.bell.as_ref()),
        }
        if let Some(bell) = &self.bell {
            let _ = rustix::io::read(bell, &mut [0u8; 8][..]);
        }
    }

    /// Stands still while a pause lasts. False: it is to end.
    fn may_go_on(&self, paused: &mut dyn FnMut()) -> bool {
        let mut told = false;
        loop {
            let left = {
                let mut wish = self.wish.lock().unwrap_or_else(|e| e.into_inner());
                if wish.end {
                    return false;
                }
                let left = match wish.pause {
                    None => return true,
                    Some(None) => Duration::from_secs(3600),
                    Some(Some(until)) => until.saturating_duration_since(Instant::now()),
                };
                if left.is_zero() {
                    wish.pause = None;
                    self.halt.store(false, Ordering::SeqCst);
                    return true;
                }
                left
            };
            if !std::mem::replace(&mut told, true) {
                paused();
            }
            self.rest(left, None);
        }
    }
}

pub struct How {
    pub once: bool,
    pub interval: Duration,
    pub settle: Duration,
    pub allow_deletes: bool,
    pub bring_back: bool,
    pub verbose: bool,
}

impl Default for How {
    fn default() -> How {
        How {
            once: false,
            interval: Duration::from_secs(10),
            settle: Duration::from_secs(2),
            allow_deletes: false,
            bring_back: false,
            verbose: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Working,
    InStep,
    NeedsAttention,
    Waiting,
    Paused,
}

impl State {
    fn words(self) -> &'static str {
        match self {
            State::Working => "working",
            State::InStep => "in step",
            State::NeedsAttention => "needs attention",
            State::Waiting => "waiting for the server",
            State::Paused => "paused",
        }
    }
}

pub enum News<'a> {
    /// For the terminal.
    Line(String),
    /// After each look.
    State(State, &'a Round),
    Report(Report),
}

/// Until it is ended, or cannot go on. With `once`: true if both sides are in step.
/// `key` is asked for the key of this device for a server.
pub fn run(
    root: &Path,
    how: &How,
    control: &Control,
    key: impl FnOnce(&str) -> Result<String, String>,
    news: Arc<dyn Fn(News) + Send + Sync>,
) -> Result<bool, String> {
    let line = |text: String| news(News::Line(text));
    let journal = open_journal(root)?;
    let _lock = lock(root)?;
    let note = |key: &str| -> Result<String, String> {
        journal
            .get(key)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "This folder is not connected completely.".to_string())
    };
    let (server, user) = (note("server")?, note("user")?);
    let api = Api::new(&server, Some(key(&server)?));
    let nothing = Round::default();
    let state = |state: State, round: &Round| {
        write_status(root, state.words(), round);
        news(News::State(state, round));
    };
    let mut waited = Duration::from_secs(2);
    loop {
        if !control.may_go_on(&mut || state(State::Paused, &nothing)) {
            return Ok(false);
        }
        match api.account() {
            Ok(id) if id == user => break,
            Ok(_) => return Err("This key belongs to another account. Nothing was changed.".into()),
            Err(api::Error::Later(why)) if !how.once => {
                line(format!("Waiting for the server: {why}"));
                state(State::Waiting, &nothing);
                control.rest(waited, None);
                waited = (waited * 2).min(Duration::from_secs(300));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let text = |s: Stop| match s {
        Stop::Again => "All files have to be compared again.".into(),
        Stop::Offline(t) | Stop::Needs(t) => t,
    };
    let options = Options {
        settle: how.settle,
        allow_deletes: how.allow_deletes,
        verbose: how.verbose,
    };
    let mut engine = Engine::new(root, journal, api, options).map_err(text)?;
    engine.halt = control.halt.clone();
    let tell = news.clone();
    engine.tell = Some(Box::new(move |r| tell(News::Report(r))));
    if how.bring_back {
        let n = engine.bring_back().map_err(text)?;
        line(format!("{n} files and folders are fetched again."));
    }

    let mut watch = Watch::new();
    let mut warned = false;
    let mut said: Option<String> = None;
    let mut away = 0u32;
    let mut quiet = 0u32;
    loop {
        if !control.may_go_on(&mut || state(State::Paused, &nothing)) {
            return Ok(false);
        }
        // What comes from now on may be too late for this look
        watch.forget();
        let wait = match engine.round() {
            Ok(round) => {
                away = 0;
                quiet = if round.changed > 0 { 0 } else { quiet + 1 };
                let busy = round.changed > 0 || round.waiting > 0;
                let all = describe(&round, engine.counts());
                if how.verbose {
                    line(format!(
                        "{} changed, {} waiting",
                        round.changed, round.waiting
                    ));
                }
                let now = match (busy, round.problems.is_empty()) {
                    (true, _) => State::Working,
                    (_, true) => State::InStep,
                    _ => State::NeedsAttention,
                };
                state(now, &round);
                if !busy && said.as_ref() != Some(&all) {
                    line(all.clone());
                    said = Some(all.clone());
                }
                // What still waits after a minute without any progress is left for the next time
                let patience = 60_000 / how.settle.as_millis().clamp(100, 2000) as u32;
                if how.once && (!busy || quiet > patience) {
                    if busy {
                        line(all);
                    }
                    return Ok(!busy && round.problems.is_empty());
                }
                match (round.changed > 0, busy) {
                    (true, _) => Duration::ZERO,
                    (_, true) => how
                        .settle
                        .clamp(Duration::from_millis(100), Duration::from_secs(2)),
                    _ => how.interval,
                }
            }
            Err(Stop::Again) => Duration::from_millis(200),
            // Not the line: somebody wishes it to rest
            Err(Stop::Offline(_)) if control.halt.load(Ordering::SeqCst) => Duration::ZERO,
            Err(Stop::Offline(why)) => {
                if how.once {
                    return Err(why);
                }
                away += 1;
                state(State::Waiting, &nothing);
                if away == 1 {
                    line(why);
                    said = None;
                }
                Duration::from_secs(2u64 << away.min(6)).min(Duration::from_secs(120))
            }
            Err(Stop::Needs(why)) => {
                write_status(root, &why, &nothing);
                return Err(why);
            }
        };
        if how.once || wait != how.interval {
            if !wait.is_zero() {
                control.rest(wait, None);
            }
            continue;
        }
        watch.follow(&engine.folders);
        if watch.too_many && !warned {
            warned = true;
            line(format!("There are too many folders to be told about changes at once, so changes here are noticed every {} seconds. An administrator can raise fs.inotify.max_user_watches.", how.interval.as_secs()));
        }
        control.rest(wait, Some(&mut watch));
    }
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

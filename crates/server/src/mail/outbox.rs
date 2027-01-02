//! Mails on their way out. They wait for some seconds, in which the person can call them back.
//! Until a mail has left, it lies among the drafts, so a crash loses nothing.

use crate::error::{fail, Failure, Result};
use axum::http::StatusCode;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use uuid::Uuid;

pub const WAIT: Duration = Duration::from_secs(10);
const KEEP: Duration = Duration::from_secs(3600);
/// All waiting mails of everybody together
const MOST_BYTES: usize = 200 << 20;

#[derive(Clone, Serialize, Debug)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum State {
    /// Is being put together
    Preparing,
    Waiting {
        /// How long it can still be called back, in milliseconds
        left: u64,
    },
    Sending,
    Sent {
        /// Whether a copy lies in the folder for sent mail
        kept: bool,
    },
    Cancelled,
    Failed {
        code: String,
        message: String,
    },
    /// The connection broke off at the very end
    Unsure,
}

struct Entry {
    state: State,
    until: Instant,
    since: Instant,
    bytes: usize,
    /// What the person had written. Another text with the same number is another mail.
    print: [u8; 32],
    /// For the list: which mailbox, which draft
    about: serde_json::Value,
    wake: Arc<Notify>,
}

type Key = (Uuid, Uuid);

#[derive(Default)]
pub struct Outbox {
    entries: Mutex<HashMap<Key, Entry>>,
    stopping: std::sync::atomic::AtomicBool,
}

/// Takes the place free again if the mail could not be put together, also when the person goes away meanwhile.
pub struct Reserved {
    outbox: Arc<Outbox>,
    key: Key,
    done: bool,
}

impl Drop for Reserved {
    fn drop(&mut self) {
        if !self.done {
            self.outbox.entries.lock().expect("outbox").remove(&self.key);
        }
    }
}

pub enum Start {
    New(Reserved),
    /// This mail is on its way already
    Known(State),
    /// A mail with this number is on its way or has left, but it says something else
    Other,
}

impl Outbox {
    pub fn start(self: &Arc<Self>, user: Uuid, letter: Uuid, print: [u8; 32], about: serde_json::Value) -> Start {
        let mut entries = self.entries.lock().expect("outbox");
        if let Some(entry) = entries.get(&(user, letter)) {
            // After a doubtful end it is sent again only once the person has heard of the doubt
            let doubt = matches!(entry.state, State::Unsure) && !entry.about.is_null();
            if doubt || !matches!(entry.state, State::Cancelled | State::Failed { .. } | State::Unsure) {
                return if entry.print == print { Start::Known(entry.shown()) } else { Start::Other };
            }
        }
        let now = Instant::now();
        entries.insert((user, letter), Entry { state: State::Preparing, until: now, since: now, bytes: 0, print, about, wake: Arc::new(Notify::new()) });
        Start::New(Reserved { outbox: self.clone(), key: (user, letter), done: false })
    }

    /// A draft must not come back after the mail has left.
    pub fn is_leaving(&self, user: Uuid, letter: Uuid) -> bool {
        self.entries.lock().expect("outbox").get(&(user, letter)).is_some_and(|e| matches!(e.state, State::Waiting { .. } | State::Sending | State::Sent { .. }))
    }

    /// What a person should hear about after the page was loaded anew: everything that has not simply been sent.
    pub fn open(&self, user: Uuid) -> Vec<serde_json::Value> {
        let entries = self.entries.lock().expect("outbox");
        let own = entries.iter().filter(|(key, e)| key.0 == user && !e.about.is_null() && !matches!(e.state, State::Cancelled | State::Sent { kept: true }));
        own.map(|(key, e)| serde_json::json!({ "id": key.1, "about": e.about, "sending": e.shown() })).collect()
    }

    /// Where its draft lies, as far as that is known
    pub fn place(&self, user: Uuid, letter: Uuid) -> serde_json::Value {
        self.entries.lock().expect("outbox").get(&(user, letter)).map_or(serde_json::Value::Null, |e| e.about["place"].clone())
    }

    pub fn state(&self, user: Uuid, letter: Uuid) -> Option<State> {
        self.entries.lock().expect("outbox").get(&(user, letter)).map(Entry::shown)
    }

    /// Only as long as it waits. Otherwise the answer says what became of it.
    pub fn call_back(&self, user: Uuid, letter: Uuid) -> Option<State> {
        let mut entries = self.entries.lock().expect("outbox");
        let entry = entries.get_mut(&(user, letter))?;
        if matches!(entry.state, State::Waiting { .. }) {
            entry.state = State::Cancelled;
            entry.bytes = 0;
            entry.wake.notify_one();
        }
        Some(entry.shown())
    }

    /// The person has read how it ended. Never touches a mail that is still on its way.
    pub fn heard(&self, user: Uuid, letter: Uuid) {
        if let Some(entry) = self.entries.lock().expect("outbox").get_mut(&(user, letter)) {
            if !matches!(entry.state, State::Preparing | State::Waiting { .. } | State::Sending) {
                entry.about = serde_json::Value::Null;
            }
        }
    }

    fn set(&self, key: Key, state: State) {
        if let Some(entry) = self.entries.lock().expect("outbox").get_mut(&key) {
            entry.state = state;
            entry.since = Instant::now();
            entry.bytes = 0;
        }
    }

    pub fn tidy(&self) {
        self.entries.lock().expect("outbox").retain(|_, e| matches!(e.state, State::Preparing | State::Waiting { .. } | State::Sending) || e.since.elapsed() < KEEP);
    }

    /// From now on nothing waits any longer.
    pub fn hurry(&self) {
        self.stopping.store(true, std::sync::atomic::Ordering::SeqCst);
        for entry in self.entries.lock().expect("outbox").values() {
            entry.wake.notify_one();
        }
    }

    /// Returns when every mail has left, or after `most`.
    pub async fn finish(&self, most: Duration) {
        self.hurry();
        let until = Instant::now() + most;
        while Instant::now() < until && self.entries.lock().expect("outbox").values().any(|e| matches!(e.state, State::Preparing | State::Waiting { .. } | State::Sending)) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

impl Entry {
    fn shown(&self) -> State {
        match &self.state {
            State::Waiting { .. } => State::Waiting { left: u64::try_from(self.until.saturating_duration_since(Instant::now()).as_millis()).unwrap_or(0) },
            other => other.clone(),
        }
    }
}

impl Reserved {
    /// Lets the mail wait, and then runs `send`, which says what became of it.
    pub fn go<F>(mut self, bytes: usize, place: serde_json::Value, send: F) -> Result<State>
    where
        F: std::future::Future<Output = State> + Send + 'static,
    {
        let (outbox, key) = (self.outbox.clone(), self.key);
        let (wake, until) = {
            let mut entries = outbox.entries.lock().expect("outbox");
            let all: usize = entries.values().map(|e| e.bytes).sum();
            if all + bytes > MOST_BYTES {
                return Err(busy());
            }
            let entry = entries.get_mut(&key).ok_or_else(busy)?;
            entry.until = Instant::now() + WAIT;
            entry.bytes = bytes;
            entry.about["place"] = place;
            entry.state = State::Waiting { left: 0 };
            (entry.wake.clone(), entry.until)
        };
        self.done = true;
        tokio::spawn(async move {
            loop {
                let stopping = outbox.stopping.load(std::sync::atomic::Ordering::SeqCst);
                {
                    let mut entries = outbox.entries.lock().expect("outbox");
                    let Some(entry) = entries.get_mut(&key) else { return };
                    if !matches!(entry.state, State::Waiting { .. }) {
                        return;
                    }
                    if stopping || Instant::now() >= until {
                        entry.state = State::Sending;
                        break;
                    }
                }
                let _ = tokio::time::timeout_at(until.into(), wake.notified()).await;
            }
            // In a task of its own, so that a fault in it does not leave the mail as "sending" for ever
            let state = tokio::spawn(send).await.unwrap_or(State::Unsure);
            outbox.set(key, state);
        });
        Ok(State::Waiting { left: u64::try_from(WAIT.as_millis()).unwrap_or(0) })
    }
}

fn busy() -> Failure {
    fail(StatusCode::SERVICE_UNAVAILABLE, "BUSY", "Too many large mails are waiting. Try again in a minute.")
}

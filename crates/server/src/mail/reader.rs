//! Reads a mail in a process of its own. Whoever wrote the mail is a stranger, and there are texts that
//! take a reader for ever or fill all memory. Such a mail ends that process, and nothing else.

use super::letter::{self, Place};
use super::view;
use crate::error::{fail, internal, Failure, Result};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const ARGUMENT: &str = "read-mail";
const SECONDS: u64 = 8;
const MEMORY: u64 = 768 << 20;
const MOST_ENCLOSURES: usize = 1000;
const LONGEST_ANSWER: u64 = 64 << 20;

#[derive(Serialize, Deserialize, Clone)]
pub struct Order {
    pub what: What,
    /// Where the mailbox is found under the addresses of this service
    pub base: String,
    pub place: Place,
}

#[derive(Serialize, Deserialize, Clone, Copy)]
pub enum What {
    Mail {
        /// Show pictures of other servers
        images: bool,
        /// It lies among the drafts
        draft: bool,
        /// Without its formatting
        plain: bool,
        /// When it arrived, for mails without a date
        arrived: i64,
    },
    /// One attachment, byte for byte
    Part(usize),
    /// What is attached to a draft
    Attached,
}

pub fn encode(text: &str) -> String {
    text.bytes().fold(String::new(), |out, b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { out + &char::from(b).to_string() } else { out + &format!("%{b:02X}") })
}

/// The answer, and the bytes that belong to it.
fn read(order: &Order, raw: &[u8]) -> Option<(Value, Vec<u8>)> {
    let message = view::parse(raw)?;
    let place = &order.place;
    let (images, draft, plain, arrived) = match order.what {
        What::Mail { images, draft, plain, arrived } => (images, draft, plain, arrived),
        What::Part(n) => {
            let piece = view::piece(&message, n);
            return Some(piece.map_or((Value::Null, Vec::new()), |p| (json!({ "name": p.name, "kind": p.kind }), p.bytes)));
        }
        What::Attached => return Some((json!(letter::reopen(&message, place).attachments), Vec::new())),
    };
    let at = format!("folder={}&validity={}&uid={}", encode(&place.folder), place.validity, place.uid);
    let (own, outside) = (format!("{}/part?{at}&inline=1", order.base), format!("{}/picture?{at}", order.base));
    let (mut attached, mut inner) = view::enclosures(&message, !plain);
    // The answer is read outside this process, where many small things need much more room than they have here
    attached.truncate(MOST_ENCLOSURES);
    inner.truncate(MOST_ENCLOSURES);
    let shown = if plain {
        view::show_plain(&message)
    } else {
        view::show(&message, move |n| format!("{own}&part={n}"), move |n| images.then(|| format!("{outside}&part={n}")))
    };
    let answer = json!({
        "uid": place.uid,
        "from": view::parties(message.from()).into_iter().next(),
        "to": view::parties(message.to()),
        "cc": view::parties(message.cc()),
        "bcc": view::parties(message.bcc()),
        "replyTo": view::parties(message.reply_to()),
        "subject": message.subject().map(view::line).unwrap_or_default(),
        "date": super::date(Some(&message), arrived),
        "html": shown.html,
        "text": view::plain(&message),
        "simplified": plain,
        "remoteImages": shown.remote.len(),
        "attachments": attached,
        // Pictures that the text shows itself. They go along when the mail is forwarded.
        "pictures": inner,
        "messageId": message.message_id().and_then(letter::message_id),
        "references": letter::references(&message),
        "draft": draft.then(|| letter::reopen(&message, place)),
        // Only for this service, see `remote`
        "remote": shown.remote,
    });
    Some((answer, Vec::new()))
}

/// What the other process does: the order and the mail come in, the answer goes out.
pub fn work() -> std::result::Result<(), String> {
    use rustix::process::{setrlimit, Resource, Rlimit};
    let limit = |most: u64| Rlimit { current: Some(most), maximum: Some(most) };
    setrlimit(Resource::As, limit(MEMORY)).map_err(|e| e.to_string())?;
    setrlimit(Resource::Cpu, limit(SECONDS)).map_err(|e| e.to_string())?;
    setrlimit(Resource::Core, limit(0)).map_err(|e| e.to_string())?;
    // If memory gets short, this process goes first
    let _ = std::fs::write("/proc/self/oom_score_adj", "1000");
    let mut all = Vec::new();
    std::io::stdin().lock().read_to_end(&mut all).map_err(|e| e.to_string())?;
    let end = all.iter().position(|b| *b == b'\n').ok_or("No order")?;
    let order: Order = serde_json::from_slice(&all[..end]).map_err(|e| e.to_string())?;
    let (answer, bytes) = read(&order, &all[end + 1..]).ok_or("Not a mail")?;
    let mut text = serde_json::to_vec(&answer).map_err(|e| e.to_string())?;
    text.push(b'\n');
    let mut out = std::io::stdout().lock();
    out.write_all(&text).and_then(|()| out.write_all(&bytes)).and_then(|()| out.flush()).map_err(|e| e.to_string())
}

async fn ask(order: &Order, raw: &[u8]) -> Result<Option<(Value, Vec<u8>)>> {
    let program = std::env::current_exe().map_err(internal)?;
    let mut child = tokio::process::Command::new(program)
        .arg(ARGUMENT)
        // Neither the password of the database nor anything else that is set
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(internal)?;
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else { return Err(internal("No pipes")) };
    let mut head = serde_json::to_vec(order).map_err(internal)?;
    head.push(b'\n');
    let work = async {
        let mut text = Vec::new();
        let mut output = output.take(LONGEST_ANSWER);
        let write = async {
            // If it ends early, its exit code says so
            let _ = input.write_all(&head).await;
            let _ = input.write_all(raw).await;
            drop(input);
        };
        let (_, got) = tokio::join!(write, output.read_to_end(&mut text));
        got.ok()?;
        let status = child.wait().await.ok()?;
        if !status.success() {
            return None;
        }
        let end = text.iter().position(|b| *b == b'\n')?;
        let answer = serde_json::from_slice::<Value>(&text[..end]).ok()?;
        text.drain(..=end);
        Some((answer, text))
    };
    Ok(tokio::time::timeout(Duration::from_secs(SECONDS + 2), work).await.unwrap_or(None))
}

/// The mail as a page shows it. If it cannot be read with its formatting, then without.
pub async fn shown(mut order: Order, raw: &[u8]) -> Result<Value> {
    if let Some((found, _)) = ask(&order, raw).await? {
        return Ok(found);
    }
    eprintln!("A mail could not be read with its formatting.");
    if let What::Mail { plain, .. } = &mut order.what {
        *plain = true;
    }
    Ok(ask(&order, raw).await?.ok_or_else(unreadable)?.0)
}

/// One attachment: its name, its kind and its bytes. Nothing if the mail has no such part.
pub async fn part(place: Place, n: usize, raw: &[u8]) -> Result<Option<(String, String, Vec<u8>)>> {
    let (head, bytes) = ask(&Order { what: What::Part(n), base: String::new(), place }, raw).await?.ok_or_else(unreadable)?;
    let text = |name: &str| head[name].as_str().map(str::to_owned);
    Ok(text("name").zip(text("kind")).map(|(name, kind)| (name, kind, bytes)))
}

pub async fn attached(place: Place, raw: &[u8]) -> Result<Vec<letter::Attached>> {
    let (found, _) = ask(&Order { what: What::Attached, base: String::new(), place }, raw).await?.ok_or_else(unreadable)?;
    serde_json::from_value(found).map_err(internal)
}

fn unreadable() -> Failure {
    fail(StatusCode::UNPROCESSABLE_ENTITY, "MAIL_UNREADABLE", "This mail cannot be shown here. A mail program may be able to.")
}

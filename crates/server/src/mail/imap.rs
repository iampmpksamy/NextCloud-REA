//! Talks to the IMAP server of a mailbox. Nothing of a mailbox is kept here: what the person sees is what the server has.

use super::accounts::Account;
use crate::connect::{Dialer, Flow, Limited, Protocol, TOO_MUCH};
use crate::error::{fail, Failure, Result};
use async_imap::imap_proto::{AttributeValue, MailboxDatum, MessageSection, NameAttribute, Response, SectionPath, Status};
use async_imap::types::Mailbox;
use async_imap::{Authenticator, Client, Session};
use axum::http::StatusCode;
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

const PATIENCE: Duration = Duration::from_secs(30);
/// Idle connections are closed after this time.
const IDLE: Duration = Duration::from_secs(180);
/// Younger ones are used again without asking whether they still live.
const FRESH: Duration = Duration::from_secs(10);
/// Mail servers allow few connections for one person, and other programs of the person need some too.
const AT_ONCE: usize = 3;
const SMALL: u64 = 16 << 20;
/// Long lists of numbers are read anew with every piece that arrives, so they have to end earlier.
const NUMBERS: u64 = 4 << 20;
/// For a whole mail in one direction
const LONG: Duration = Duration::from_secs(600);
/// The largest mail that is opened here.
pub const LARGEST_MAIL: u32 = 40 << 20;

#[derive(Default, Clone)]
pub struct Abilities {
    moves: bool,
    uid_plus: bool,
    /// Puts sent mails into its folder by itself
    pub keeps_sent: bool,
}

struct Idle {
    session: Session<Limited>,
    flow: Arc<Flow>,
    abilities: Abilities,
    since: Instant,
}

type Key = (Uuid, String);

pub struct Pool {
    pub dialer: Arc<Dialer>,
    idle: Mutex<HashMap<Key, Vec<Idle>>>,
    turns: Mutex<HashMap<Uuid, Arc<Semaphore>>>,
}

/// A connection in use. It goes back to the others only if its last answer was read to the end,
/// also when the person closes the page in the middle.
pub struct Lease {
    session: Option<Session<Limited>>,
    flow: Arc<Flow>,
    pub abilities: Abilities,
    busy: bool,
    key: Key,
    pool: Arc<Pool>,
    _turn: OwnedSemaphorePermit,
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let (false, Some(session)) = (self.busy, self.session.take()) {
            let idle = Idle { session, flow: self.flow.clone(), abilities: self.abilities.clone(), since: Instant::now() };
            self.pool.idle.lock().expect("idle").entry(self.key.clone()).or_default().push(idle);
        }
    }
}

fn slow() -> Failure {
    fail(StatusCode::GATEWAY_TIMEOUT, "MAIL_TIMEOUT", "The mail server takes too long. Try again in a moment.")
}

fn lost() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "MAIL_CONNECTION_LOST", "The connection to the mail server broke off. Try again.")
}

fn refused() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "MAIL_REFUSED", "The mail server refused this.")
}

pub fn too_large() -> Failure {
    fail(StatusCode::PAYLOAD_TOO_LARGE, "MAIL_TOO_LARGE", "This mail is too large to open here. A mail program can open it.")
}

fn not_there() -> Failure {
    fail(StatusCode::NOT_FOUND, "FOLDER_GONE", "This folder is not there any more.")
}

pub fn gone() -> Failure {
    fail(StatusCode::NOT_FOUND, "MAIL_GONE", "This mail is not there any more.")
}

/// What the server said is never repeated: it is the text of a stranger, and may hold what was sent to it.
fn failure(err: &async_imap::error::Error) -> Failure {
    use async_imap::error::Error;
    match err {
        Error::No(_) | Error::Bad(_) => refused(),
        Error::Validate(_) => fail(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", "A name holds characters that are not possible."),
        Error::Io(err) if err.to_string() == TOO_MUCH => too_large(),
        _ => lost(),
    }
}

struct Plain<'a>(&'a str, &'a str);
impl Authenticator for Plain<'_> {
    type Response = String;
    fn process(&mut self, _challenge: &[u8]) -> String {
        format!("\0{}\0{}", self.0, self.1)
    }
}

/// Waits for one answer. Where much goes over the line, it may take longer as long as enough still moves.
async fn patient<T>(flow: &Flow, most: Duration, work: impl Future<Output = T>) -> Option<T> {
    let mut work = std::pin::pin!(work);
    let until = tokio::time::Instant::now() + most;
    loop {
        let before = flow.moved.load(Ordering::Relaxed);
        if let Ok(done) = tokio::time::timeout(PATIENCE, &mut work).await {
            return Some(done);
        }
        if tokio::time::Instant::now() >= until || flow.moved.load(Ordering::Relaxed) - before < 64 << 10 {
            return None;
        }
    }
}

/// Runs one command. The connection counts as busy until the answer is complete.
macro_rules! ask {
    ($lease:ident, $bytes:expr, $session:ident => $command:expr) => {
        ask!($lease, $bytes, PATIENCE, $session => $command)
    };
    ($lease:ident, $bytes:expr, $most:expr, $session:ident => $command:expr) => {{
        $lease.busy = true;
        let flow = $lease.flow.clone();
        flow.left.store($bytes, Ordering::Relaxed);
        let $session = $lease.session.as_mut().ok_or_else(lost)?;
        match patient(&flow, $most, async { $command }).await {
            None => Err(slow()),
            Some(Ok(value)) => {
                $lease.busy = false;
                Ok(value)
            }
            Some(Err(err)) => {
                let err: async_imap::error::Error = err;
                // An answer all the same, and complete
                $lease.busy = !matches!(err, async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_) | async_imap::error::Error::Validate(_));
                Err(failure(&err))
            }
        }
    }};
}

type Wire = async_imap::error::Error;

/// Sends one command and reads its whole answer. An answer that breaks off is an error, never a short list.
/// `data` follows the command as it is, whatever it holds.
async fn converse(s: &mut Session<Limited>, command: &str, data: Option<&str>, mut each: impl FnMut(&Response<'_>) + Send) -> std::result::Result<(), Wire> {
    let id = match data {
        None => s.run_command(command).await?,
        Some(text) => s.run_command(format!("{command} {{{}}}", text.len())).await?,
    };
    let mut waiting = data;
    loop {
        let answer = s.read_response().await?.ok_or(Wire::ConnectionLost)?;
        match answer.parsed() {
            Response::Continue { .. } => {
                if let Some(text) = waiting.take() {
                    s.run_command_untagged(text).await?;
                }
            }
            Response::Done { tag, status, .. } if *tag == id => {
                return if *status == Status::Ok && waiting.is_none() { Ok(()) } else { Err(Wire::No(String::new())) };
            }
            other => each(other),
        }
    }
}

/// What the server says about one mail.
#[derive(Default)]
struct Fetched {
    uid: Option<u32>,
    size: u32,
    flags: Vec<String>,
    arrived: i64,
    header: Vec<u8>,
    text: Vec<u8>,
    whole: Option<Vec<u8>>,
}

impl Fetched {
    fn has(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f.eq_ignore_ascii_case(flag))
    }
}

fn arrival(text: &str) -> i64 {
    // 17-Jul-1996 02:44:25 -0700
    mail_parser::DateTime::parse_rfc822(&text.trim().replacen('-', " ", 2)).map_or(0, |d| d.to_timestamp())
}

fn fetched(attributes: &[AttributeValue<'_>]) -> Fetched {
    let mut f = Fetched::default();
    for attribute in attributes {
        match attribute {
            AttributeValue::Uid(uid) => f.uid = Some(*uid),
            AttributeValue::Rfc822Size(size) => f.size = *size,
            AttributeValue::Flags(flags) => f.flags = flags.iter().map(ToString::to_string).collect(),
            AttributeValue::InternalDate(date) => f.arrived = arrival(date),
            AttributeValue::BodySection { section: None, data: Some(data), .. } => f.whole = Some(data.to_vec()),
            AttributeValue::BodySection { section: Some(SectionPath::Full(MessageSection::Header)), data: Some(data), .. } => f.header = data.to_vec(),
            AttributeValue::BodySection { section: Some(SectionPath::Full(MessageSection::Text)), data: Some(data), .. } => f.text = data.to_vec(),
            _ => {}
        }
    }
    f
}

async fn fetch(s: &mut Session<Limited>, command: &str) -> std::result::Result<Vec<Fetched>, Wire> {
    let mut out = Vec::new();
    converse(s, command, None, |answer| {
        if let Response::Fetch(_, attributes) = answer {
            if out.len() < 1000 {
                out.push(fetched(attributes));
            }
        }
    })
    .await?;
    Ok(out)
}

impl Pool {
    pub fn new(dialer: Arc<Dialer>) -> Arc<Self> {
        Arc::new(Self { dialer, idle: Mutex::default(), turns: Mutex::default() })
    }

    /// Closes connections that nobody has used for a while. Called regularly.
    pub fn tidy(&self) {
        self.idle.lock().expect("idle").retain(|_, all| {
            all.retain(|i| i.since.elapsed() < IDLE);
            !all.is_empty()
        });
        self.turns.lock().expect("turns").retain(|_, turn| Arc::strong_count(turn) > 1);
    }

    pub fn forget(&self, id: Uuid) {
        self.idle.lock().expect("idle").retain(|key, _| key.0 != id);
    }

    async fn sign_in(&self, account: &Account) -> Result<Idle> {
        let imap = &account.imap;
        let stream = self.dialer.dial(&imap.host, imap.port, Protocol::Imap, imap.start_tls()).await?;
        let flow = stream.flow();
        tokio::time::timeout(PATIENCE, async {
            let mut client = Client::new(stream);
            match client.read_response().await {
                Ok(Some(greeting)) if matches!(greeting.parsed(), Response::Data { status: Status::Ok, .. }) => {}
                _ => return Err(fail(StatusCode::BAD_GATEWAY, "MAIL_UNREACHABLE", "The mail server does not answer as a mail server. Check its name and port.")),
            }
            let signed_in = if account.username.is_ascii() && account.password.is_ascii() {
                client.login(&account.username, &account.password).await
            } else {
                client.authenticate("PLAIN", Plain(&account.username, &account.password)).await
            };
            let mut session = signed_in.map_err(|(err, _)| match err {
                async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_) => {
                    fail(StatusCode::UNPROCESSABLE_ENTITY, "MAIL_SIGN_IN_REFUSED", "The mail server did not accept the username and password. Some providers need an app password.")
                }
                other => failure(&other),
            })?;
            let found = session.capabilities().await.map_err(|err| failure(&err))?;
            let abilities = Abilities { moves: found.has_str("MOVE"), uid_plus: found.has_str("UIDPLUS"), keeps_sent: found.has_str("X-GM-EXT-1") };
            Ok(Idle { session, flow, abilities, since: Instant::now() })
        })
        .await
        .unwrap_or_else(|_| Err(slow()))
    }

    /// Whether the name and password are right, with a connection of its own.
    pub async fn test(&self, account: &Account) -> Result<()> {
        let mut idle = self.sign_in(account).await?;
        let _ = tokio::time::timeout(Duration::from_secs(3), idle.session.logout()).await;
        Ok(())
    }

    pub async fn take(self: &Arc<Self>, account: &Account) -> Result<Lease> {
        let turns = self.turns.lock().expect("turns").entry(account.id).or_insert_with(|| Arc::new(Semaphore::new(AT_ONCE))).clone();
        let turn = tokio::time::timeout(PATIENCE, turns.acquire_owned()).await.map_err(|_| slow())?.map_err(|_| lost())?;
        let key = (account.id, account.version.clone());
        loop {
            let found = self.idle.lock().expect("idle").get_mut(&key).and_then(Vec::pop);
            let Some(mut idle) = found else { break };
            if idle.since.elapsed() > FRESH {
                idle.flow.left.store(1 << 20, Ordering::Relaxed);
                if !matches!(tokio::time::timeout(Duration::from_secs(4), idle.session.noop()).await, Ok(Ok(()))) {
                    continue;
                }
            }
            return Ok(self.lease(idle, key, turn));
        }
        let idle = self.sign_in(account).await?;
        Ok(self.lease(idle, key, turn))
    }

    fn lease(self: &Arc<Self>, idle: Idle, key: Key, turn: OwnedSemaphorePermit) -> Lease {
        Lease { session: Some(idle.session), flow: idle.flow, abilities: idle.abilities, busy: false, key, pool: self.clone(), _turn: turn }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, serde::Serialize, serde::Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Inbox,
    Drafts,
    Sent,
    Archive,
    Junk,
    Trash,
}

#[derive(Clone, serde::Serialize, Debug)]
pub struct Folder {
    /// As the server writes it. It goes back to the server unchanged.
    pub id: String,
    pub name: String,
    pub role: Option<Role>,
}

/// Folder names are written in a form of UTF-7 (RFC 3501, 5.1.3).
fn readable(name: &str) -> String {
    use base64::{alphabet::Alphabet, engine::general_purpose::GeneralPurpose, engine::GeneralPurposeConfig, Engine};
    let alphabet = Alphabet::new("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,").expect("64 letters");
    let engine = GeneralPurpose::new(&alphabet, GeneralPurposeConfig::new().with_encode_padding(false).with_decode_allow_trailing_bits(true).with_decode_padding_mode(base64::engine::DecodePaddingMode::RequireNone));
    let mut out = String::new();
    let mut rest = name;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let Some(length) = rest[start..].find('-') else { return name.to_owned() };
        let coded = &rest[start + 1..start + length];
        if coded.is_empty() {
            out.push('&');
        } else {
            let Ok(bytes) = engine.decode(coded) else { return name.to_owned() };
            let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|p| u16::from_be_bytes(*p)).collect();
            out.push_str(&String::from_utf16_lossy(&units));
        }
        rest = &rest[start + length + 1..];
    }
    out + rest
}

/// For servers that do not say what a folder is for.
fn role_by_name(last: &str) -> Option<Role> {
    Some(match last.to_lowercase().as_str() {
        "drafts" | "draft" | "entwürfe" | "brouillons" | "borradores" => Role::Drafts,
        "sent" | "sent items" | "sent messages" | "sent mail" | "gesendet" | "gesendete elemente" | "envoyés" | "enviados" => Role::Sent,
        "archive" | "archives" | "archiv" => Role::Archive,
        "junk" | "spam" | "junk e-mail" | "junk email" | "bulk mail" => Role::Junk,
        "trash" | "deleted" | "deleted items" | "deleted messages" | "bin" | "papierkorb" | "corbeille" | "papelera" => Role::Trash,
        _ => return None,
    })
}

struct Listed {
    id: String,
    delimiter: Option<String>,
    role: Option<Role>,
    everything: bool,
}

/// For folders whose server does not say what they are for. The one that lies highest counts: "Trash", not "Clients/Trash".
fn guesses(listed: &[Listed]) -> HashMap<Role, usize> {
    let mut best: HashMap<Role, (usize, usize)> = HashMap::new();
    for (at, l) in listed.iter().enumerate() {
        if l.role.is_some() || l.id.eq_ignore_ascii_case("inbox") {
            continue;
        }
        let name = readable(&l.id);
        let pieces: Vec<&str> = match l.delimiter.as_deref().filter(|d| !d.is_empty()) {
            Some(d) => name.split(d).collect(),
            None => vec![&name],
        };
        let depth = pieces.len() - usize::from(pieces.len() > 1 && pieces[0].eq_ignore_ascii_case("inbox"));
        // At Gmail, a mail is archived by taking it out of the inbox: then it is only in "All Mail"
        let role = if l.everything { Some(Role::Archive) } else { pieces.last().and_then(|last| role_by_name(last)) };
        if let Some(role) = role.filter(|r| listed.iter().all(|o| o.role != Some(*r))) {
            let place = best.entry(role).or_insert((depth, at));
            if depth < place.0 {
                *place = (depth, at);
            }
        }
    }
    best.into_iter().map(|(role, (_, at))| (role, at)).collect()
}

fn arrange(listed: Vec<Listed>) -> Vec<Folder> {
    let guessed = guesses(&listed);
    let mut out: Vec<Folder> = Vec::new();
    for (at, l) in listed.into_iter().enumerate() {
        let name = readable(&l.id);
        let inbox = l.id.eq_ignore_ascii_case("inbox");
        let role = if inbox { Some(Role::Inbox) } else { l.role.or_else(|| guessed.iter().find(|(_, place)| **place == at).map(|(r, _)| *r)) };
        let name = match l.delimiter.as_deref().filter(|d| !d.is_empty()) {
            Some(d) => name.strip_prefix(&format!("INBOX{d}")).unwrap_or(&name).replace(d, " / "),
            None => name,
        };
        out.push(Folder { id: l.id, name, role });
    }
    out.sort_by_key(|f| (f.role.is_none(), f.role, f.name.to_lowercase()));
    out
}

pub struct Brief {
    pub uid: u32,
    pub seen: bool,
    pub flagged: bool,
    pub answered: bool,
    pub size: u32,
    /// Chosen header lines and the beginning of the text
    pub head: Vec<u8>,
    /// When it arrived, in seconds
    pub arrived: i64,
}

const BRIEF: &str = "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (DATE FROM TO CC SUBJECT CONTENT-TYPE CONTENT-TRANSFER-ENCODING)]<0.16384> BODY.PEEK[TEXT]<0.2000>)";

fn set(uids: &[u32]) -> String {
    uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

impl Lease {
    pub async fn folders(&mut self) -> Result<Vec<Folder>> {
        let listed = ask!(self, SMALL, s => {
            let mut out = Vec::new();
            converse(s, "LIST \"\" \"*\"", None, |answer| {
                let Response::MailboxData(MailboxDatum::List(data)) = answer else { return };
                let has = |a: NameAttribute<'static>| data.name_attributes.contains(&a);
                if has(NameAttribute::NoSelect) || out.len() >= 2000 {
                    return;
                }
                let roles = [(NameAttribute::Drafts, Role::Drafts), (NameAttribute::Sent, Role::Sent), (NameAttribute::Archive, Role::Archive), (NameAttribute::Junk, Role::Junk), (NameAttribute::Trash, Role::Trash)];
                out.push(Listed {
                    id: data.name.to_string(),
                    delimiter: data.delimiter.as_ref().map(ToString::to_string),
                    role: roles.into_iter().find(|(a, _)| has(a.clone())).map(|(_, r)| r),
                    everything: has(NameAttribute::All),
                });
            })
            .await?;
            Ok(out)
        })?;
        Ok(arrange(listed))
    }

    /// The folder for a purpose. It is made if the mailbox has none.
    pub async fn folder_for(&mut self, role: Role) -> Result<String> {
        let folders = self.folders().await?;
        if let Some(found) = folders.iter().find(|f| f.role == Some(role)) {
            return Ok(found.id.clone());
        }
        let name = match role {
            Role::Inbox => return Ok("INBOX".into()),
            Role::Drafts => "Drafts",
            Role::Sent => "Sent",
            Role::Archive => "Archive",
            Role::Junk => "Junk",
            Role::Trash => "Trash",
        };
        if ask!(self, SMALL, s => s.create(name).await).is_ok() {
            return Ok(name.into());
        }
        // Some servers keep every folder below the inbox
        let below = format!("INBOX.{name}");
        ask!(self, SMALL, s => s.create(&below).await)?;
        Ok(below)
    }

    /// Opens a folder. `validity` is what the page knows: if the server counts anew, its numbers mean other mails.
    pub async fn open(&mut self, folder: &str, write: bool, validity: Option<u32>) -> Result<Mailbox> {
        let opened = ask!(self, SMALL, s => if write { s.select(folder).await } else { s.examine(folder).await });
        let mailbox = opened.map_err(|err| if err.code == "MAIL_REFUSED" { not_there() } else { err })?;
        if validity.is_some_and(|known| mailbox.uid_validity != Some(known)) {
            return Err(fail(StatusCode::CONFLICT, "FOLDER_CHANGED", "This folder was built anew on the mail server. Reload the page."));
        }
        Ok(mailbox)
    }

    async fn briefs(&mut self, command: String) -> Result<Vec<Brief>> {
        let found = ask!(self, SMALL, s => fetch(s, &command).await)?;
        let mut out: Vec<Brief> = found
            .into_iter()
            // Marked for deletion by a server that cannot move: for the person it is gone
            .filter(|f| !f.has("\\Deleted"))
            .filter_map(|f| {
                let (seen, flagged, answered) = (f.has("\\Seen"), f.has("\\Flagged"), f.has("\\Answered"));
                let mut head = f.header;
                if !head.ends_with(b"\n\r\n") && !head.ends_with(b"\n\n") {
                    // Cut off in the middle of a line
                    head.extend_from_slice(if head.ends_with(b"\n") || head.is_empty() { b"\r\n" } else { b"\r\n\r\n" });
                }
                head.extend_from_slice(&f.text);
                Some(Brief { uid: f.uid?, seen, flagged, answered, size: f.size, head, arrived: f.arrived })
            })
            .collect();
        out.sort_by_key(|b| std::cmp::Reverse(b.uid));
        out.dedup_by_key(|b| b.uid);
        Ok(out)
    }

    /// The newest mails of the open folder.
    pub async fn newest(&mut self, exists: u32, count: u32) -> Result<Vec<Brief>> {
        if exists == 0 {
            return Ok(Vec::new());
        }
        self.briefs(format!("FETCH {}:{exists} {BRIEF}", exists.saturating_sub(count - 1).max(1))).await
    }

    pub async fn these(&mut self, uids: &[u32]) -> Result<Vec<Brief>> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        self.briefs(format!("UID FETCH {} {BRIEF}", set(uids))).await
    }

    async fn numbers(&mut self, command: &str, data: Option<&str>) -> Result<Vec<u32>> {
        ask!(self, NUMBERS, s => {
            let mut found = Vec::new();
            converse(s, command, data, |answer| {
                if let Response::MailboxData(MailboxDatum::Search(uids)) = answer {
                    found.extend_from_slice(uids);
                }
            })
            .await?;
            Ok(found)
        })
    }

    /// The numbers of the mails that fit, newest first. `text` may hold anything: it is sent as data, not as a part of the command.
    pub async fn search(&mut self, before: Option<u32>, text: &str) -> Result<Vec<u32>> {
        let range = before.map_or_else(String::new, |uid| format!("UID 1:{} ", uid.saturating_sub(1).max(1)));
        let mut found = self.numbers(&format!("UID SEARCH CHARSET UTF-8 {range}UNDELETED TEXT"), Some(text)).await?;
        found.retain(|uid| before.is_none_or(|b| *uid < b));
        found.sort_unstable_by(|a, b| b.cmp(a));
        found.dedup();
        Ok(found)
    }

    /// More than `count` numbers of mails below `before`, newest first, if there are as many.
    /// Asked for in pieces, because a folder can hold hundreds of thousands.
    pub async fn older(&mut self, before: u32, count: usize) -> Result<Vec<u32>> {
        let (mut found, mut high, mut span) = (Vec::new(), before.saturating_sub(1), 1000u32);
        while high > 0 && found.len() <= count {
            let low = high.saturating_sub(span).max(1);
            let mut part = self.numbers(&format!("UID SEARCH UID {low}:{high} UNDELETED"), None).await?;
            part.retain(|uid| (low..=high).contains(uid));
            part.sort_unstable_by(|a, b| b.cmp(a));
            part.dedup();
            found.extend(part);
            (high, span) = (low - 1, span.saturating_mul(8));
        }
        Ok(found)
    }

    /// Some lines of the head of a mail
    pub async fn lines(&mut self, uid: u32, name: &str) -> Result<Vec<u8>> {
        let found = ask!(self, SMALL, s => fetch(s, &format!("UID FETCH {uid} (UID BODY.PEEK[HEADER.FIELDS ({name})]<0.300000>)")).await)?;
        Ok(found.into_iter().find(|f| f.uid == Some(uid)).map(|f| f.header).unwrap_or_default())
    }

    /// By the number that whoever wrote it gave it. `id` holds only harmless characters, see `letter::message_id`.
    pub async fn by_message_id(&mut self, id: &str) -> Result<Vec<u32>> {
        let mut uids = self.numbers(&format!("UID SEARCH UNDELETED HEADER Message-ID \"{id}\""), None).await?;
        uids.sort_unstable();
        Ok(uids)
    }

    /// How large a mail is, if it is not too large to be opened here.
    pub async fn size(&mut self, uid: u32) -> Result<u32> {
        let sizes = ask!(self, SMALL, s => fetch(s, &format!("UID FETCH {uid} (UID RFC822.SIZE)")).await)?;
        let size = sizes.iter().find(|f| f.uid == Some(uid)).ok_or_else(gone)?.size;
        if size > LARGEST_MAIL {
            return Err(too_large());
        }
        Ok(size)
    }

    /// A whole mail. Reading it does not mark it as read.
    pub async fn whole(&mut self, uid: u32, size: u32) -> Result<Vec<u8>> {
        // Some servers say a little less than they send
        let bytes = u64::from(size) + u64::from(size) / 10 + (1 << 20);
        let found = ask!(self, bytes, LONG, s => fetch(s, &format!("UID FETCH {uid} (UID BODY.PEEK[])")).await)?;
        found.into_iter().find(|f| f.uid == Some(uid)).and_then(|f| f.whole).ok_or_else(gone)
    }

    /// Read, marked with a star, when it arrived
    pub async fn flags(&mut self, uid: u32) -> Result<(bool, bool, i64)> {
        let found = ask!(self, SMALL, s => fetch(s, &format!("UID FETCH {uid} (UID FLAGS INTERNALDATE)")).await)?;
        let found = found.iter().find(|f| f.uid == Some(uid)).ok_or_else(gone)?;
        Ok((found.has("\\Seen"), found.has("\\Flagged"), found.arrived))
    }

    /// Sets or takes away a flag of mails in the folder that is open for writing.
    pub async fn mark(&mut self, uids: &[u32], flag: &str, on: bool) -> Result<()> {
        let command = format!("UID STORE {} {}FLAGS.SILENT ({flag})", set(uids), if on { '+' } else { '-' });
        ask!(self, SMALL, s => s.run_command_and_check_ok(command).await)
    }

    /// Takes mails out of the open folder for good.
    pub async fn erase(&mut self, uids: &[u32]) -> Result<()> {
        self.mark(uids, "\\Deleted", true).await?;
        // Without this ability only everything that is marked can be removed, also by others. Then they stay marked, and are not shown.
        if self.abilities.uid_plus {
            let command = format!("UID EXPUNGE {}", set(uids));
            ask!(self, SMALL, s => s.run_command_and_check_ok(command).await)?;
        }
        Ok(())
    }

    pub async fn shift(&mut self, uids: &[u32], to: &str) -> Result<()> {
        if self.abilities.moves {
            return ask!(self, SMALL, s => s.uid_mv(set(uids), to).await);
        }
        ask!(self, SMALL, s => s.uid_copy(set(uids), to).await)?;
        self.erase(uids).await
    }

    pub async fn store(&mut self, folder: &str, flags: &str, mail: &[u8]) -> Result<()> {
        ask!(self, SMALL, LONG, s => s.append(folder, Some(flags), None, mail).await)
    }

    pub async fn unseen(&mut self, folder: &str) -> Result<u32> {
        // Opened anew, because STATUS can say something old about a folder that is open
        self.open(folder, false, None).await?;
        Ok(u32::try_from(self.numbers("UID SEARCH UNSEEN UNDELETED", None).await?.len()).unwrap_or(u32::MAX))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(id: &str, role: Option<Role>) -> Listed {
        Listed { id: id.into(), delimiter: Some("/".into()), role, everything: id.ends_with("All Mail") }
    }

    #[tokio::test(start_paused = true)]
    async fn waits_longer_only_while_enough_still_comes() {
        let flow = Arc::new(Flow { left: 0.into(), moved: 0.into() });
        let (moving, each) = (flow.clone(), Arc::new(std::sync::atomic::AtomicU64::new(100 << 10)));
        let step = each.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(20)).await;
                moving.moved.fetch_add(step.load(Ordering::Relaxed), Ordering::Relaxed);
            }
        });
        let take = |seconds| tokio::time::sleep(Duration::from_secs(seconds));
        assert!(patient(&flow, LONG, take(290)).await.is_some());
        assert!(patient(&flow, PATIENCE, take(40)).await.is_none());
        assert!(patient(&flow, LONG, take(2000)).await.is_none());
        each.store(100, Ordering::Relaxed);
        assert!(patient(&flow, LONG, take(100)).await.is_none());
    }

    #[test]
    fn reads_folder_names() {
        assert_eq!(readable("Entw&APw-rfe"), "Entwürfe");
        assert_eq!(readable("A &- B"), "A & B");
        assert_eq!(readable("&U,BTFw-"), "台北");
        assert_eq!(readable("&2D3eAA-"), "😀");
        assert_eq!(readable("broken & name"), "broken & name");
        assert_eq!(readable("&***-"), "&***-");
    }

    #[test]
    fn finds_what_folders_are_for() {
        let folders = arrange(vec![listed("Work/Plans", None), listed("Trash", None), listed("INBOX", None), listed("Sent", None), listed("Elsewhere", Some(Role::Sent))]);
        let found: Vec<_> = folders.iter().map(|f| (f.name.as_str(), f.role)).collect();
        // What the server says counts more than the name
        assert_eq!(found, [("INBOX", Some(Role::Inbox)), ("Elsewhere", Some(Role::Sent)), ("Trash", Some(Role::Trash)), ("Sent", None), ("Work / Plans", None)]);
        // The order in which the server names them does not matter
        let nested = arrange(vec![listed("Clients/Trash", None), listed("Clients/Drafts", None), listed("INBOX/Trash", None), listed("Old/Archive", None)]);
        let found: Vec<_> = nested.iter().filter_map(|f| f.role.map(|r| (f.id.as_str(), r))).collect();
        assert_eq!(found, [("Clients/Drafts", Role::Drafts), ("Old/Archive", Role::Archive), ("INBOX/Trash", Role::Trash)]);
        let gmail = arrange(vec![listed("INBOX", None), listed("[Gmail]/All Mail", None)]);
        assert_eq!(gmail[1].role, Some(Role::Archive));
    }
}

//! Mail: reads and writes the mailboxes that people have connected, over IMAP and SMTP.

mod accounts;
mod imap;
mod letter;
mod outbox;
mod pictures;
pub mod reader;
mod smtp;
mod view;

use crate::connect::Dialer;
use crate::error::{fail, invalid, Failure, Result};
use crate::guard::Guard;
use crate::key::ServerKey;
use crate::turns::Turns;
use crate::who::{shown, Api, Person};
use accounts::{Account, Accounts, Entered};
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use imap::{Lease, Pool, Role};
use letter::{Attached, Content, Letter, Place};
use outbox::{Outbox, Start};
use reader::{encode, Order, What};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

const PAGE: u32 = 50;
/// Mails that were read a moment ago, so that their pictures and attachments need not be fetched again
const CACHE: usize = 96 << 20;
const CACHE_AGE: Duration = Duration::from_secs(600);

type CacheKey = (Uuid, String, Place);

#[derive(Default)]
struct Cache {
    entries: Vec<(CacheKey, Arc<Vec<u8>>, Instant)>,
    /// The addresses of the pictures of other servers, for the mails above
    remote: HashMap<CacheKey, Arc<Vec<String>>>,
}

impl Cache {
    fn get(&mut self, key: &CacheKey) -> Option<Arc<Vec<u8>>> {
        let at = self.entries.iter().position(|e| e.0 == *key && e.2.elapsed() < CACHE_AGE)?;
        // The one used last stays longest
        let entry = self.entries.remove(at);
        let raw = entry.1.clone();
        self.entries.push(entry);
        Some(raw)
    }

    fn put(&mut self, key: CacheKey, raw: Arc<Vec<u8>>) {
        self.entries.retain(|e| e.0 != key && e.2.elapsed() < CACHE_AGE);
        self.entries.push((key, raw, Instant::now()));
        while self.entries.iter().map(|e| e.1.len()).sum::<usize>() > CACHE {
            self.entries.remove(0);
        }
        self.match_up();
    }

    fn keep(&mut self, which: impl Fn(&CacheKey) -> bool) {
        self.entries.retain(|e| which(&e.0) && e.2.elapsed() < CACHE_AGE);
        self.match_up();
    }

    fn match_up(&mut self) {
        let entries = &self.entries;
        self.remote.retain(|key, _| entries.iter().any(|e| e.0 == *key));
    }
}

/// Opened without waiting for a turn
const SMALL_MAIL: u32 = 1 << 20;

pub struct Mail {
    accounts: Accounts,
    api: Arc<Api>,
    pool: Arc<Pool>,
    pictures: pictures::Pictures,
    pub outbox: Arc<Outbox>,
    cache: Mutex<Cache>,
    /// Mails that are read at once. This takes some seconds at most.
    heavy: Turns,
    /// Large mails that are fetched at once. A slow mail server can take minutes for one.
    fetching: Turns,
    /// Mails with attachments that are put together at once
    packing: Turns,
    attempts: Mutex<HashMap<Uuid, Vec<Instant>>>,
}

/// The person who asks, and how the API recognises them again.
struct Who {
    person: Person,
    headers: HeaderMap,
}

impl FromRequestParts<Arc<Mail>> for Who {
    type Rejection = Failure;

    async fn from_request_parts(parts: &mut Parts, mail: &Arc<Mail>) -> Result<Self> {
        let person = mail.api.person(&parts.method, &parts.headers).await?;
        // A sync app or an app password opens the files. Mails can hold links that open everything else.
        if person.kind != "web" {
            return Err(fail(StatusCode::FORBIDDEN, "BROWSER_ONLY", "Do this in the browser."));
        }
        Ok(Self { person, headers: shown(&parts.headers) })
    }
}

type Mails = State<Arc<Mail>>;
type Id = std::result::Result<Path<Uuid>, PathRejection>;
type Body<T> = std::result::Result<Json<T>, JsonRejection>;
type Asked<T> = std::result::Result<Query<T>, QueryRejection>;

fn id(path: Id) -> Result<Uuid> {
    Ok(path.map_err(|_| accounts::not_found())?.0)
}
fn body<T>(body: Body<T>) -> Result<T> {
    // What the library says can repeat what was sent
    Ok(body.map_err(|err| if err.status() == StatusCode::PAYLOAD_TOO_LARGE { fail(StatusCode::PAYLOAD_TOO_LARGE, "TOO_LARGE", "This is too large.") } else { invalid("body: Not as expected") })?.0)
}
fn asked<T>(query: Asked<T>) -> Result<T> {
    Ok(query.map_err(|_| invalid("query: Not as expected"))?.0)
}

#[derive(Deserialize)]
struct ListAsked {
    folder: String,
    before: Option<u32>,
    validity: Option<u32>,
    #[serde(default)]
    search: String,
}

#[derive(Deserialize)]
struct MessageAsked {
    folder: String,
    validity: u32,
    uid: u32,
    #[serde(default)]
    images: u8,
}

#[derive(Deserialize)]
struct PartAsked {
    folder: String,
    validity: u32,
    uid: u32,
    part: usize,
    #[serde(default)]
    inline: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    folder: String,
    validity: u32,
    uids: Vec<u32>,
    action: Action,
    /// For `move`
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Dropped {
    id: Uuid,
    form: Option<Uuid>,
    known: Option<Place>,
}

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Action {
    Seen,
    Unseen,
    Flag,
    Unflag,
    Move,
    Archive,
    Delete,
}

pub fn routes(mail: Arc<Mail>) -> Router {
    Router::new()
        .route("/accounts", get(list_accounts).post(connect))
        .route("/accounts/test", post(test_new))
        .route("/accounts/{id}", put(change_account).delete(disconnect))
        .route("/accounts/{id}/test", post(test_known))
        .route("/accounts/{id}/folders", get(folders))
        .route("/accounts/{id}/messages", get(messages))
        .route("/accounts/{id}/message", get(message))
        .route("/accounts/{id}/part", get(part))
        .route("/accounts/{id}/picture", get(picture))
        .route("/accounts/{id}/change", post(change))
        .route("/accounts/{id}/drafts", post(draft))
        .route("/accounts/{id}/discard", post(discard))
        .route("/accounts/{id}/send", post(send))
        .route("/sending", get(open_sendings))
        .route("/sending/{id}", get(sending).delete(call_back))
        .route("/sending/{id}/heard", post(heard))
        .layer(axum::extract::DefaultBodyLimit::max(4 << 20))
        .with_state(mail)
}

impl Mail {
    pub fn new(db: deadpool_postgres::Pool, key: Arc<ServerKey>, api: Arc<Api>, dialer: Arc<Dialer>, picture_hosts: Guard) -> Arc<Self> {
        Arc::new(Self {
            accounts: Accounts { db, key },
            api,
            pool: Pool::new(dialer.clone()),
            pictures: pictures::Pictures::new(dialer, picture_hosts),
            outbox: Arc::default(),
            cache: Mutex::default(),
            heavy: Turns::new(6, 2, Duration::from_secs(25)),
            fetching: Turns::new(10, 2, Duration::from_secs(25)),
            packing: Turns::new(8, 1, Duration::from_secs(60)),
            attempts: Mutex::default(),
        })
    }

    pub fn tidy(&self) {
        self.pool.tidy();
        self.outbox.tidy();
        self.heavy.tidy();
        self.fetching.tidy();
        self.packing.tidy();
        self.pictures.turns.tidy();
        self.cache.lock().expect("cache").keep(|_| true);
        self.attempts.lock().expect("attempts").retain(|_, all| all.iter().any(|a| a.elapsed() < Duration::from_secs(600)));
    }

    /// This server must not be a way to try out passwords or addresses of others. Only what fails counts.
    fn may_try(&self, user: Uuid) -> Result<()> {
        let mut attempts = self.attempts.lock().expect("attempts");
        let own = attempts.entry(user).or_default();
        own.retain(|a| a.elapsed() < Duration::from_secs(600));
        if own.len() >= 20 {
            return Err(fail(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED", "Too many attempts. Try again in some minutes."));
        }
        own.push(Instant::now());
        Ok(())
    }

    /// Both servers are asked before anything is stored.
    async fn test(&self, user: Uuid, account: &Account) -> Result<()> {
        self.may_try(user)?;
        let (incoming, outgoing) = tokio::join!(self.pool.test(account), smtp::test(&self.pool.dialer, account));
        let side = |side: &str, err: Failure| Failure { message: format!("{side}: {}", err.message).into(), ..err };
        incoming.map_err(|err| side("Incoming mail (IMAP)", err))?;
        outgoing.map_err(|err| side("Outgoing mail (SMTP)", err))?;
        if let Some(own) = self.attempts.lock().expect("attempts").get_mut(&user) {
            own.pop();
        }
        Ok(())
    }

    async fn raw(&self, account: &Account, lease: Option<&mut Lease>, place: &Place) -> Result<Arc<Vec<u8>>> {
        let key = (account.id, account.version.clone(), place.clone());
        if let Some(raw) = self.cache.lock().expect("cache").get(&key) {
            return Ok(raw);
        }
        let mut own;
        let lease = match lease {
            Some(lease) => lease,
            None => {
                own = self.pool.take(account).await?;
                &mut own
            }
        };
        lease.open(&place.folder, false, Some(place.validity)).await?;
        let size = lease.size(place.uid).await?;
        // Small ones need none, so that they open also while others wait for slow mail servers
        let _turn = if size > SMALL_MAIL { Some(self.fetching.take(account.user).await?) } else { None };
        let raw = Arc::new(lease.whole(place.uid, size).await?);
        self.cache.lock().expect("cache").put(key, raw.clone());
        Ok(raw)
    }

    /// As the page shows it. Never with `view::parse` in this process: see `reader`.
    async fn read(&self, account: &Account, what: What, place: Place, raw: &[u8]) -> Result<Value> {
        let key = (account.id, account.version.clone(), place.clone());
        let _turn = self.heavy.take(account.user).await?;
        let mut shown = reader::shown(Order { what, base: base(account), place }, raw).await?;
        let remote = shown.as_object_mut().and_then(|fields| fields.remove("remote")).and_then(|r| serde_json::from_value(r).ok()).unwrap_or_default();
        self.cache.lock().expect("cache").remote.insert(key, Arc::new(remote));
        Ok(shown)
    }

    async fn piece(&self, account: &Account, place: &Place, n: usize) -> Result<Option<(String, String, Vec<u8>)>> {
        let raw = self.raw(account, None, place).await?;
        let _turn = self.heavy.take(account.user).await?;
        reader::part(place.clone(), n, &raw).await
    }

    /// Fetches what will be attached, with the rights of the person.
    async fn contents(&self, account: &Account, headers: &HeaderMap, attached: &[Attached]) -> Result<Vec<Content>> {
        let mut out: Vec<Content> = Vec::new();
        let mut room = letter::MOST_BYTES;
        let too_much = || fail(StatusCode::PAYLOAD_TOO_LARGE, "ATTACHMENTS_TOO_LARGE", "The attachments are larger than 25 MB together. Share a link to the files instead.");
        for a in attached {
            let missing = || fail(StatusCode::CONFLICT, "ATTACHMENT_GONE", format!("\"{}\" is not there any more. Take it off the mail, or attach it again.", a.name));
            let content = if let Some(file) = a.file {
                let gone = |err: Failure| if err.status == StatusCode::NOT_FOUND { missing() } else { err };
                let item: Value = self.api.get(&format!("/api/v1/files/{file}"), headers).await.map_err(gone)?.json().await.map_err(crate::error::internal)?;
                if item["kind"] != "file" {
                    return Err(missing());
                }
                if item["size"].as_u64().unwrap_or(u64::MAX) > room as u64 {
                    return Err(too_much());
                }
                let mut answer = self.api.get(&format!("/api/v1/files/{file}/content"), headers).await.map_err(gone)?;
                let mut bytes = Vec::new();
                while let Some(chunk) = answer.chunk().await.map_err(crate::error::internal)? {
                    bytes.extend_from_slice(&chunk);
                    if bytes.len() > room {
                        return Err(too_much());
                    }
                }
                Content { name: view::line(item["name"].as_str().unwrap_or(&a.name)), kind: item["mimeType"].as_str().unwrap_or("application/octet-stream").to_owned(), bytes }
            } else {
                let (Some(place), Some(part)) = (&a.mail, a.part) else { return Err(missing()) };
                let found = self.piece(account, place, part).await.map_err(|err| if matches!(&*err.code, "MAIL_GONE" | "FOLDER_GONE" | "FOLDER_CHANGED") { missing() } else { err })?;
                let (name, kind, bytes) = found.ok_or_else(missing)?;
                Content { name, kind, bytes }
            };
            room = room.checked_sub(content.bytes.len()).ok_or_else(too_much)?;
            out.push(content);
        }
        Ok(out)
    }

    /// Writes the draft anew and takes its older form away. Returns where it is, and its attachments as they are now.
    async fn save_draft(&self, account: &Account, headers: &HeaderMap, letter: &Letter) -> Result<(Place, Vec<Attached>)> {
        let mut lease = self.pool.take(account).await?;
        let folder = lease.folder_for(Role::Drafts).await?;
        // A draft is replaced with every change, so what lies in the old one has to move into the new one
        let (inside, rest): (Vec<_>, Vec<_>) = letter.attachments.iter().cloned().partition(|a| a.mail.as_ref().is_some_and(|p| p.folder == folder));
        let id = letter.message_id(&account.address);
        earlier(&mut lease, &folder, &id, letter, false).await?;
        drop(lease);
        let moved = !inside.is_empty();
        let contents = self.contents(account, headers, &inside).await?;
        let raw = letter.draft(&from(account), contents, rest.clone())?;
        let mut lease = self.pool.take(account).await?;
        // Once more, because fetching attachments can take long. Only what was there now is taken away afterwards.
        let mut same = earlier(&mut lease, &folder, &id, letter, true).await?;
        lease.store(&folder, "(\\Draft \\Seen)", &raw).await?;
        let opened = lease.open(&folder, true, None).await?;
        let mut added = lease.by_message_id(&id).await?;
        added.retain(|uid| !same.contains(uid));
        let mut uid = added.pop().ok_or_else(imap::gone)?;
        // Another window has stored one in the same moment. Both stay.
        while let Some(older) = added.pop() {
            if letter.form.is_some() && letter::written_by(&lease.lines(uid, letter::STATE).await?) == letter.form {
                break;
            }
            uid = older;
        }
        let place = Place { folder, validity: opened.uid_validity.unwrap_or(0), uid };
        if let Some(old) = letter.replaces.as_ref().filter(|r| r.folder == place.folder && r.validity == place.validity && r.uid != uid) {
            same.push(old.uid);
        }
        if !same.is_empty() {
            lease.erase(&same).await?;
        }
        drop(lease);
        let parts = if moved {
            let _turn = self.heavy.take(account.user).await?;
            reader::attached(place.clone(), &raw).await?
        } else {
            rest
        };
        Ok((place, parts))
    }

    /// After a mail has left. Whatever goes wrong here does not make it unsent.
    async fn file_away(&self, account: &Account, letter: &Letter, draft: &Place, copy: &[u8]) -> bool {
        let Ok(mut lease) = self.pool.take(account).await else { return false };
        let kept = lease.abilities.keeps_sent
            || match lease.folder_for(Role::Sent).await {
                Ok(folder) => lease.store(&folder, "(\\Seen)", copy).await.is_ok(),
                Err(_) => false,
            };
        // Without a copy the draft stays, so that the text is not lost
        if kept {
            let _ = async {
                lease.open(&draft.folder, true, Some(draft.validity)).await?;
                let mut drafts = lease.by_message_id(&letter.message_id(&account.address)).await?;
                // What another program has written since then was not sent
                drafts.retain(|uid| *uid <= draft.uid);
                if !drafts.is_empty() {
                    lease.erase(&drafts).await?;
                }
                Ok::<_, Failure>(())
            }
            .await;
        }
        if let Some(place) = &letter.answers {
            if lease.open(&place.folder, true, Some(place.validity)).await.is_ok() {
                let _ = lease.mark(&[place.uid], "\\Answered", true).await;
            }
        }
        kept
    }
}

/// The older forms of a draft that is about to be stored
async fn earlier(lease: &mut Lease, folder: &str, id: &str, letter: &Letter, write: bool) -> Result<Vec<u32>> {
    if letter.form.is_some() {
        return drafts_of(lease, folder, id, letter.form, letter.known.as_ref(), write).await;
    }
    lease.open(folder, write, None).await?;
    lease.by_message_id(id).await
}

/// The drafts of one mail, if nobody else has changed them since this form has seen them.
async fn drafts_of(lease: &mut Lease, folder: &str, id: &str, form: Option<Uuid>, known: Option<&Place>, write: bool) -> Result<Vec<u32>> {
    let opened = lease.open(folder, write, None).await?;
    let found = lease.by_message_id(id).await?;
    if let Some(&newest) = found.last() {
        let known = known.is_some_and(|k| k.folder == folder && Some(k.validity) == opened.uid_validity && k.uid == newest);
        // An answer that got lost on the way is not a change by somebody else
        if !known && (form.is_none() || letter::written_by(&lease.lines(newest, letter::STATE).await?) != form) {
            return Err(fail(StatusCode::CONFLICT, "DRAFT_CHANGED", "This draft was changed in another window or program meanwhile."));
        }
    }
    Ok(found)
}

fn from(account: &Account) -> letter::Person {
    ((!account.name.is_empty()).then(|| account.name.clone()), account.address.clone())
}

fn base(account: &Account) -> String {
    format!("/api/v1/mail/accounts/{}", account.id)
}

async fn list_accounts(State(mail): Mails, who: Who) -> Result<Json<Value>> {
    Ok(Json(json!(mail.accounts.list(&who.person).await?)))
}

async fn test_new(State(mail): Mails, who: Who, entered: Body<Entered>) -> Result<StatusCode> {
    let account = mail.accounts.prepare(who.person.user_id, None, body(entered)?).await?;
    mail.test(who.person.user_id, &account).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn test_known(State(mail): Mails, who: Who, path: Id, entered: Body<Entered>) -> Result<StatusCode> {
    let account = mail.accounts.prepare(who.person.user_id, Some(id(path)?), body(entered)?).await?;
    mail.test(who.person.user_id, &account).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn connect(State(mail): Mails, who: Who, entered: Body<Entered>) -> Result<(StatusCode, Json<Value>)> {
    let account = mail.accounts.prepare(who.person.user_id, None, body(entered)?).await?;
    mail.test(who.person.user_id, &account).await?;
    mail.accounts.save(&who.person, &account, true).await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": account.id }))))
}

async fn change_account(State(mail): Mails, who: Who, path: Id, entered: Body<Entered>) -> Result<StatusCode> {
    let account = mail.accounts.prepare(who.person.user_id, Some(id(path)?), body(entered)?).await?;
    mail.test(who.person.user_id, &account).await?;
    mail.accounts.save(&who.person, &account, false).await?;
    mail.pool.forget(account.id);
    Ok(StatusCode::NO_CONTENT)
}

async fn disconnect(State(mail): Mails, who: Who, path: Id) -> Result<StatusCode> {
    let id = id(path)?;
    mail.accounts.remove(&who.person, id).await?;
    mail.pool.forget(id);
    mail.cache.lock().expect("cache").keep(|key| key.0 != id);
    Ok(StatusCode::NO_CONTENT)
}

async fn folders(State(mail): Mails, who: Who, path: Id) -> Result<Json<Value>> {
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let mut lease = mail.pool.take(&account).await?;
    let folders = lease.folders().await?;
    let unseen = match folders.iter().find(|f| f.role == Some(Role::Inbox)) {
        Some(inbox) => lease.unseen(&inbox.id).await.unwrap_or(0),
        None => 0,
    };
    Ok(Json(json!({ "folders": folders, "unseen": unseen })))
}

async fn messages(State(mail): Mails, who: Who, path: Id, query: Asked<ListAsked>) -> Result<Json<Value>> {
    let asked = asked(query)?;
    let search = asked.search.trim();
    if search.chars().count() > 200 || search.chars().any(char::is_control) {
        return Err(invalid("search: Too long"));
    }
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let mut lease = mail.pool.take(&account).await?;
    let opened = lease.open(&asked.folder, false, asked.validity).await?;
    let newest = if asked.before.is_none() && search.is_empty() { lease.newest(opened.exists, PAGE).await? } else { Vec::new() };
    // Shorter than it should be if many are marked as deleted but still there
    let (found, more) = if asked.before.is_none() && search.is_empty() && newest.len() == opened.exists.min(PAGE) as usize {
        (newest, opened.exists > PAGE)
    } else {
        let uids = if search.is_empty() { lease.older(asked.before.or(opened.uid_next).unwrap_or(u32::MAX), PAGE as usize).await? } else { lease.search(asked.before, search).await? };
        let more = uids.len() > PAGE as usize;
        (lease.these(&uids[..uids.len().min(PAGE as usize)]).await?, more)
    };
    drop(lease);
    let messages: Vec<Value> = found
        .iter()
        .map(|b| {
            let parsed = view::parse(&b.head);
            let message = parsed.as_ref();
            json!({
                "uid": b.uid,
                "seen": b.seen,
                "flagged": b.flagged,
                "answered": b.answered,
                "size": b.size,
                "from": message.map(|m| view::parties(m.from())).and_then(|p| p.into_iter().next()),
                "to": message.map(|m| view::parties(m.to()).into_iter().take(5).collect::<Vec<_>>()).unwrap_or_default(),
                "subject": message.and_then(|m| m.subject()).map(view::line).unwrap_or_default(),
                "preview": message.map(view::beginning).unwrap_or_default(),
                "date": date(message, b.arrived),
            })
        })
        .collect();
    Ok(Json(json!({ "validity": opened.uid_validity.unwrap_or(0), "count": opened.exists, "messages": messages, "more": more })))
}

fn date(message: Option<&mail_parser::Message<'_>>, arrived: i64) -> String {
    // What a mail says about itself can be anything
    let said = message.and_then(|m| m.date()).filter(|d| d.is_valid()).map(mail_parser::DateTime::to_timestamp).filter(|t| (0..=crate::time::now() + 86_400).contains(t));
    crate::time::iso(said.unwrap_or(arrived))
}

async fn message(State(mail): Mails, who: Who, path: Id, query: Asked<MessageAsked>) -> Result<Json<Value>> {
    let asked = asked(query)?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let place = Place { folder: asked.folder, validity: asked.validity, uid: asked.uid };
    let mut lease = mail.pool.take(&account).await?;
    let raw = mail.raw(&account, Some(&mut lease), &place).await?;
    lease.open(&place.folder, false, Some(place.validity)).await?;
    let (seen, flagged, arrived) = lease.flags(place.uid).await?;
    let draft = lease.folders().await?.into_iter().any(|f| f.role == Some(Role::Drafts) && f.id == place.folder);
    drop(lease);
    let mut shown = mail.read(&account, What::Mail { images: asked.images == 1, draft, plain: false, arrived }, place, &raw).await?;
    shown["seen"] = json!(seen);
    shown["flagged"] = json!(flagged);
    Ok(Json(shown))
}

/// A file out of a mail. Its name and kind come from a stranger, so the browser gets told to do nothing with it but keep it.
fn file(name: &str, kind: &str, bytes: Vec<u8>, inline: bool) -> Response {
    let ascii: String = name.chars().map(|c| if c.is_ascii_graphic() && !matches!(c, '"' | '\\' | '%') || c == ' ' { c } else { '_' }).collect();
    let how = if inline { "inline".to_owned() } else { format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{}", encode(name)) };
    let mut headers = HeaderMap::new();
    let fallback = HeaderValue::from_static("application/octet-stream");
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_str(kind).unwrap_or(fallback));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&how).unwrap_or(HeaderValue::from_static("attachment")));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox; frame-ancestors 'none'"));
    (headers, bytes).into_response()
}

async fn part(State(mail): Mails, who: Who, path: Id, query: Asked<PartAsked>) -> Result<Response> {
    let asked = asked(query)?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let place = Place { folder: asked.folder, validity: asked.validity, uid: asked.uid };
    let (name, kind, bytes) = mail.piece(&account, &place, asked.part).await?.ok_or_else(imap::gone)?;
    let inline = asked.inline == 1 && view::is_picture(&kind);
    Ok(file(&name, &kind, bytes, inline))
}

/// A picture of another server. The page can only name its number in the mail, never an address.
async fn picture(State(mail): Mails, who: Who, path: Id, query: Asked<PartAsked>) -> Result<Response> {
    let asked = asked(query)?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let place = Place { folder: asked.folder, validity: asked.validity, uid: asked.uid };
    let key = (account.id, account.version.clone(), place.clone());
    let known = || mail.cache.lock().expect("cache").remote.get(&key).cloned();
    let remote = match known() {
        Some(found) => found,
        None => {
            let raw = mail.raw(&account, None, &place).await?;
            mail.read(&account, What::Mail { images: false, draft: false, plain: false, arrived: 0 }, place, &raw).await?;
            known().ok_or_else(imap::gone)?
        }
    };
    let (kind, bytes) = mail.pictures.load(account.user, remote.get(asked.part).ok_or_else(imap::gone)?).await?;
    Ok(file("", &kind, bytes, true))
}

async fn change(State(mail): Mails, who: Who, path: Id, change: Body<Change>) -> Result<Json<Value>> {
    let change = body(change)?;
    if change.uids.is_empty() || change.uids.len() > 200 || change.uids.contains(&0) {
        return Err(invalid("uids: Between 1 and 200"));
    }
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let mut lease = mail.pool.take(&account).await?;
    // Found before the folder is opened: making one is not possible everywhere while another is open
    let target = match change.action {
        Action::Move => Some(change.to.clone().ok_or_else(|| invalid("to: Required"))?),
        Action::Archive => Some(lease.folder_for(Role::Archive).await?),
        Action::Delete => {
            let folders = lease.folders().await?;
            let role = folders.iter().find(|f| f.id == change.folder).and_then(|f| f.role);
            // Out of the trash there is no way back. From everywhere else it goes there first.
            if matches!(role, Some(Role::Trash | Role::Junk | Role::Drafts)) { None } else { Some(lease.folder_for(Role::Trash).await?) }
        }
        _ => None,
    };
    lease.open(&change.folder, true, Some(change.validity)).await?;
    let mut erased = false;
    match (change.action, target) {
        (Action::Seen | Action::Unseen, _) => lease.mark(&change.uids, "\\Seen", change.action == Action::Seen).await?,
        (Action::Flag | Action::Unflag, _) => lease.mark(&change.uids, "\\Flagged", change.action == Action::Flag).await?,
        (_, Some(target)) if target != change.folder => lease.shift(&change.uids, &target).await?,
        (Action::Delete, None) => {
            lease.erase(&change.uids).await?;
            erased = true;
        }
        _ => {}
    }
    Ok(Json(json!({ "erased": erased })))
}

fn leaving() -> Failure {
    fail(StatusCode::CONFLICT, "MAIL_LEAVING", "This mail is on its way already.")
}

async fn draft(State(mail): Mails, who: Who, path: Id, letter: Body<Letter>) -> Result<Json<Value>> {
    let letter = body(letter)?.checked()?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    if mail.outbox.is_leaving(who.person.user_id, letter.id) {
        return Err(leaving());
    }
    let _turn = if letter.attachments.iter().any(|a| a.mail.is_some()) { Some(mail.packing.take(account.user).await?) } else { None };
    let (place, attachments) = mail.save_draft(&account, &who.headers, &letter).await?;
    Ok(Json(json!({ "place": place, "attachments": attachments, "savedAt": crate::time::now_iso() })))
}

/// By the number of the mail and not by its place: after a lost answer the page does not know where the draft lies.
async fn discard(State(mail): Mails, who: Who, path: Id, dropped: Body<Dropped>) -> Result<StatusCode> {
    let dropped = body(dropped)?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    if mail.outbox.is_leaving(who.person.user_id, dropped.id) {
        return Err(leaving());
    }
    let mut lease = mail.pool.take(&account).await?;
    let folder = lease.folder_for(Role::Drafts).await?;
    let number = Letter { id: dropped.id, ..Letter::default() }.message_id(&account.address);
    let found = drafts_of(&mut lease, &folder, &number, dropped.form, dropped.known.as_ref(), true).await?;
    if !found.is_empty() {
        lease.erase(&found).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn send(State(mail): Mails, who: Who, path: Id, letter: Body<Letter>) -> Result<Json<Value>> {
    let mut letter = body(letter)?.checked()?;
    let account = mail.accounts.get(who.person.user_id, id(path)?).await?;
    let about = json!({ "account": account.id, "place": null, "subject": letter.subject });
    let reserved = match mail.outbox.start(who.person.user_id, letter.id, letter.print(account.id), about) {
        Start::New(reserved) => reserved,
        Start::Known(state) => return Ok(Json(json!({ "sending": state, "place": mail.outbox.place(who.person.user_id, letter.id) }))),
        Start::Other => return Err(fail(StatusCode::CONFLICT, "MAIL_OTHER_TEXT", "An earlier form of this mail is on its way already, or has been sent.")),
    };
    let _turn = if letter.attachments.is_empty() { None } else { Some(mail.packing.take(account.user).await?) };
    // Put together first: what cannot be sent is said now, not in ten seconds
    let contents = mail.contents(&account, &who.headers, &letter.attachments).await?;
    let ready = letter.ready(&from(&account), contents)?;
    // Until it has left it lies among the drafts
    let (place, attachments) = mail.save_draft(&account, &who.headers, &letter).await?;
    letter.replaces = None;
    let bytes = ready.mail.len() + ready.copy.len();
    let later = mail.clone();
    let draft = place.clone();
    let state = reserved.go(bytes, json!(place), async move {
        match smtp::send(&later.pool.dialer, &account, &ready.envelope, &ready.mail).await {
            smtp::Outcome::Sent => outbox::State::Sent { kept: later.file_away(&account, &letter, &draft, &ready.copy).await },
            smtp::Outcome::Refused(err) => outbox::State::Failed { code: err.code.into_owned(), message: err.message.into_owned() },
            smtp::Outcome::Unsure => outbox::State::Unsure,
        }
    })?;
    Ok(Json(json!({ "sending": state, "place": place, "attachments": attachments })))
}

/// After a restart of this service nothing is known here any more. Then the folders of the mailbox say what became of it.
fn unknown() -> Failure {
    fail(StatusCode::NOT_FOUND, "SENDING_UNKNOWN", "The server does not know what became of this mail. Look among the sent mails and the drafts.")
}

async fn sending(State(mail): Mails, who: Who, path: Id) -> Result<Json<Value>> {
    let id = path.map_err(|_| unknown())?.0;
    Ok(Json(json!({ "sending": mail.outbox.state(who.person.user_id, id).ok_or_else(unknown)?, "place": mail.outbox.place(who.person.user_id, id) })))
}

async fn heard(State(mail): Mails, who: Who, path: Id) -> Result<StatusCode> {
    mail.outbox.heard(who.person.user_id, path.map_err(|_| unknown())?.0);
    Ok(StatusCode::NO_CONTENT)
}

async fn open_sendings(State(mail): Mails, who: Who) -> Json<Value> {
    Json(json!({ "sendings": mail.outbox.open(who.person.user_id) }))
}

async fn call_back(State(mail): Mails, who: Who, path: Id) -> Result<Json<Value>> {
    Ok(Json(json!({ "sending": mail.outbox.call_back(who.person.user_id, path.map_err(|_| unknown())?.0).ok_or_else(unknown)? })))
}

//! Documents, opened in an office server beside this one (Collabora Online, or another one that speaks WOPI).
//! The browser gets the address of the editor and a token for one file. The office server shows that token when it
//! reads and writes the file here, and this part does it at the API with the rights of the person. See docs/OFFICE.md.

pub mod socket;
pub mod wopi;

use crate::config;
use crate::error::{fail, internal, invalid, Result};
use crate::key::ServerKey;
use crate::who::{shown, Api, Person};
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

/// Long enough for a working day. Afterwards the page has to be opened again.
const LASTS: Duration = Duration::from_secs(12 * 3600);
/// What the office server can do is asked again after this time, because it may have been updated.
const KNOWN_FOR: Duration = Duration::from_secs(300);
/// It can open far more, such as pictures and PDF files. Those have a place of their own here.
const KINDS: [&str; 24] = [
    "csv", "doc", "docm", "docx", "dotx", "odg", "odp", "ods", "odt", "otp", "ots", "ott", "potx", "ppsx", "ppt", "pptm", "pptx", "rtf", "xls", "xlsb", "xlsm", "xlsx", "xltx", "fodt",
];

#[derive(Clone, Debug, PartialEq, Eq)]
struct Editor {
    path: String,
    writes: bool,
}
type Editors = BTreeMap<String, Editor>;

pub struct Offices {
    config: Option<config::Office>,
    db: deadpool_postgres::Pool,
    key: Arc<ServerKey>,
    api: Arc<Api>,
    client: reqwest::Client,
    /// For lines that stay open
    line: reqwest::Client,
    known: Mutex<Option<(Arc<Editors>, Instant)>>,
    /// How many documents somebody has open
    lines: Mutex<BTreeMap<Uuid, usize>>,
}

/// What the token says. It is sealed with the key of the server, so neither the browser nor the office server can read it.
#[derive(Serialize, Deserialize)]
struct Ticket {
    file: Uuid,
    until: u64,
    session: Uuid,
    user: Uuid,
    name: String,
    /// Where the person is, for the limits and the log of the API. Nothing that opens a session.
    headers: Vec<(String, String)>,
}

/// The only ones that go into a ticket
const KEPT: [&str; 6] = ["host", "origin", "sec-fetch-site", "user-agent", "x-forwarded-for", "x-forwarded-proto"];
/// One answer of the office server, also with a large file
const SESSION_LASTS: u64 = 1800;

impl Ticket {
    fn kept(&self) -> HeaderMap {
        let pair = |(name, value): &(String, String)| Some((HeaderName::from_bytes(name.as_bytes()).ok()?, HeaderValue::from_str(value).ok()?));
        self.headers.iter().filter_map(pair).collect()
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

pub struct Who(HeaderMap, Person);

impl FromRequestParts<Arc<Offices>> for Who {
    type Rejection = crate::error::Failure;

    async fn from_request_parts(parts: &mut Parts, offices: &Arc<Offices>) -> Result<Self> {
        let person: Person = offices.api.person(&parts.method, &parts.headers).await?;
        if person.kind != "web" {
            return Err(fail(StatusCode::FORBIDDEN, "BROWSER_ONLY", "Do this in the browser."));
        }
        let mut headers = shown(&parts.headers);
        // Work in the office server is no sign that nobody is there, and it goes on after a restart of the page
        headers.remove("x-quiet");
        Ok(Self(headers, person))
    }
}

pub fn routes(offices: Arc<Offices>) -> Router {
    Router::new().route("/", get(what)).route("/session", post(session)).with_state(offices)
}

impl Offices {
    pub fn new(config: Option<config::Office>, db: deadpool_postgres::Pool, key: Arc<ServerKey>, api: Arc<Api>) -> std::result::Result<Arc<Self>, String> {
        // Set by the administrator like the address of the database, so it is not checked as one that somebody has typed in
        let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(8)).build().map_err(|err| format!("FATAL: {err}"))?;
        let line = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).http1_only().connect_timeout(Duration::from_secs(8)).build().map_err(|err| format!("FATAL: {err}"))?;
        Ok(Arc::new(Self { config, db, key, api, client, line, known: Mutex::default(), lines: Mutex::default() }))
    }

    async fn editors(&self, config: &config::Office) -> Result<Arc<Editors>> {
        if let Some((editors, _)) = self.known.lock().expect("known").as_ref().filter(|(_, since)| since.elapsed() < KNOWN_FOR) {
            return Ok(editors.clone());
        }
        let away = |err: reqwest::Error| {
            eprintln!("The office server cannot be reached: {err}");
            fail(StatusCode::BAD_GATEWAY, "OFFICE_UNREACHABLE", "The office server does not answer. Try again in a moment, or download the file.")
        };
        let text = self.client.get(format!("{}/hosting/discovery", config.url)).send().await.and_then(reqwest::Response::error_for_status).map_err(away)?.text().await.map_err(away)?;
        let editors = Arc::new(discovery(&text));
        if editors.is_empty() {
            return Err(internal("The office server does not say what it can open."));
        }
        *self.known.lock().expect("known") = Some((editors.clone(), Instant::now()));
        Ok(editors)
    }

    async fn key_id(&self) -> Result<String> {
        Ok(self.db.get().await?.query_opt("SELECT value FROM settings WHERE key = 'server_key_id'", &[]).await?.map(|r| r.get(0)).unwrap_or_default())
    }

    async fn seal(&self, ticket: &Ticket) -> Result<String> {
        self.key.sealer(&self.key_id().await?).await?.seal("office", &serde_json::to_string(ticket).map_err(internal)?)
    }

    /// With which the API recognises the person, as long as the session lasts. Never leaves the server.
    async fn headers(&self, ticket: &Ticket) -> Result<HeaderMap> {
        let said = json!({ "session": ticket.session, "until": now() + SESSION_LASTS }).to_string();
        let sealed = self.key.sealer(&self.key_id().await?).await?.seal("office-session", &said)?;
        let mut headers = ticket.kept();
        headers.insert("x-office-session", HeaderValue::from_str(&sealed).map_err(internal)?);
        Ok(headers)
    }

    /// Nothing if it is not ours, for another file, or too old
    async fn open(&self, token: &str, file: Uuid) -> Result<Option<Ticket>> {
        let sealer = self.key.sealer(&self.key_id().await?).await?;
        let ticket = sealer.read("office", token).and_then(|text| serde_json::from_str::<Ticket>(&text).ok());
        Ok(ticket.filter(|t| t.file == file && t.until > now()))
    }
}

/// `<app name="writer"><action default="true" ext="odt" name="edit" urlsrc="http://office/browser/1a2b/cool.html?"/></app>`
fn discovery(text: &str) -> Editors {
    let value = |tag: &str, name: &str| {
        let from = tag.find(&format!(" {name}=\""))? + name.len() + 3;
        Some(tag[from..].split('"').next()?.replace("&amp;", "&"))
    };
    let mut out = Editors::new();
    for tag in text.split("<action").skip(1) {
        let tag = tag.split('>').next().unwrap_or_default();
        let (Some(ext), Some(name), Some(address)) = (value(tag, "ext"), value(tag, "name"), value(tag, "urlsrc")) else { continue };
        let ext = ext.to_lowercase();
        let writes = name == "edit";
        if !KINDS.contains(&ext.as_str()) || !(writes || name == "view") || out.get(&ext).is_some_and(|e| e.writes) {
            continue;
        }
        // Under which name this part has asked says nothing about the name that browsers use
        let Some(path) = address.split_once("://").and_then(|(_, rest)| rest.find('/').map(|at| rest[at..].split('?').next().unwrap_or_default().to_owned())) else { continue };
        out.insert(ext, Editor { path, writes });
    }
    out
}

fn ending(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default()
}

/// Which kinds of files can be opened, and whether they can be changed. Empty: this server has no office server.
async fn what(State(offices): State<Arc<Offices>>, _who: Who) -> Result<Json<Value>> {
    let Some(config) = &offices.config else { return Ok(Json(json!({ "kinds": {} }))) };
    let kinds: BTreeMap<_, _> = offices.editors(config).await?.iter().map(|(ext, e)| (ext.clone(), if e.writes { "edit" } else { "view" })).collect();
    Ok(Json(json!({ "kinds": kinds })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asked {
    file: Uuid,
}

async fn session(State(offices): State<Arc<Offices>>, Who(headers, person): Who, body: std::result::Result<Json<Asked>, axum::extract::rejection::JsonRejection>) -> Result<Json<Value>> {
    let Json(Asked { file }) = body.map_err(|_| invalid("file: Required"))?;
    let none = || fail(StatusCode::NOT_FOUND, "NO_OFFICE", "This server has no office server.");
    let config = offices.config.as_ref().ok_or_else(none)?;
    let item: Value = offices.api.get(&format!("/api/v1/files/{file}"), &headers).await?.json().await.map_err(internal)?;
    let known: Value = offices.api.get("/api/v1/auth/session", &headers).await?.json().await.map_err(internal)?;
    let editors = offices.editors(config).await?;
    let editor = editors.get(&ending(item["name"].as_str().unwrap_or_default())).filter(|_| item["kind"] == "file");
    let editor = editor.ok_or_else(|| fail(StatusCode::UNSUPPORTED_MEDIA_TYPE, "NO_EDITOR", "The office server cannot open this kind of file."))?;
    let until = now() + LASTS.as_secs();
    let headers = headers.iter().filter(|(n, _)| KEPT.contains(&n.as_str())).filter_map(|(n, v)| Some((n.to_string(), v.to_str().ok()?.to_owned()))).collect();
    let token = offices.seal(&Ticket { file, until, session: person.session_id, user: person.user_id, name: known["user"]["displayName"].as_str().unwrap_or_default().to_owned(), headers }).await?;
    let source = crate::mail::reader::encode(&format!("{}/wopi/files/{file}", config.callback));
    Ok(Json(json!({
        "address": config.address,
        "url": format!("{}{}?WOPISrc={source}&lang=en{}", config.address, editor.path, if editor.writes { "" } else { "&permission=readonly" }),
        "token": token,
        // In milliseconds, as WOPI wants it
        "until": until * 1000,
        "writes": editor.writes,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_the_office_server_can_open() {
        let found = discovery(
            r#"<wopi-discovery><net-zone name="external-http"><app name="writer">
            <action default="true" ext="odt" name="edit" urlsrc="http://office:9980/browser/1a2b/cool.html?"/>
            <action ext="DOC" name="view" urlsrc="https://office/browser/1a2b/cool.html?a=1&amp;b=2"/><action ext="doc" name="edit" urlsrc="https://office/x/cool.html?"/>
            <action ext="odt" name="view" urlsrc="https://office/other?"/><action ext="png" name="edit" urlsrc="https://office/browser/cool.html?"/>
            <action ext="rtf" name="getinfo" urlsrc="https://office/c?"/><action ext="csv" name="view" urlsrc="nowhere"/></app></net-zone></wopi-discovery>"#,
        );
        let editor = |path: &str| Editor { path: path.into(), writes: true };
        assert_eq!(found, Editors::from([("odt".into(), editor("/browser/1a2b/cool.html")), ("doc".into(), editor("/x/cool.html"))]));
        assert!(discovery("<html>").is_empty());
    }
}

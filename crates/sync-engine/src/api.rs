//! What the server offers to devices. No call follows a redirect: the token must not reach another address.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: Kind,
    #[serde(default)]
    pub size: u64,
    pub version_id: Option<String>,
    pub sha256: Option<String>,
    pub modified_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
}

#[derive(Debug, Deserialize)]
pub struct Change {
    pub id: String,
    pub item: Option<Item>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub changes: Vec<Change>,
    pub cursor: String,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upload {
    pub received: u64,
    pub size: u64,
    pub max_chunk_bytes: u64,
    /// Stored already. The answer to `complete` is that of the first time.
    #[serde(default)]
    pub finished: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Space {
    pub id: String,
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub poll_token: String,
    pub user_code: String,
    pub approve_url: String,
    pub poll_interval_seconds: u64,
}

#[derive(Debug, Clone)]
pub enum Error {
    /// No answer, or one that says "later". The same request may work in a moment.
    Later(String),
    /// An answer, but only an error. Perhaps only for this one item.
    Failed(String),
    /// The device was signed out.
    SignedOut,
    /// Ask from the beginning.
    StartOver,
    /// The server went back to a backup. Compare everything, delete nothing here.
    GenerationChanged,
    Refused {
        status: u16,
        code: String,
        message: String,
    },
    /// The content is not what was promised. Never used, only thrown away.
    Wrong(String),
}

impl Error {
    pub fn code(&self) -> &str {
        match self {
            Error::Refused { code, .. } => code,
            _ => "",
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Later(why) => write!(f, "The server cannot be reached: {why}"),
            Error::Failed(why) => write!(f, "The server has an error: {why}"),
            Error::SignedOut => write!(f, "This device was signed out. Connect it again."),
            Error::StartOver | Error::GenerationChanged => {
                write!(f, "All files have to be compared again.")
            }
            Error::Refused { message, .. } => write!(f, "{message}"),
            Error::Wrong(what) => write!(f, "{what}"),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// A piece of a file, for sending and fetching.
pub const PIECE: u64 = 8 * 1024 * 1024;

pub struct Api {
    agent: ureq::Agent,
    base: String,
    token: Option<String>,
    generation: RefCell<Option<String>>,
}

struct Answer {
    status: u16,
    etag: Option<String>,
    body: Vec<u8>,
}

impl Api {
    /// `address`: as the person typed it, for example https://cloud.example.com
    pub fn new(address: &str, token: Option<String>) -> Api {
        let tls = ureq::tls::TlsConfig::builder()
            // The authorities that this computer trusts, also an own one of the household
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build();
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .tls_config(tls)
            .user_agent("6dainas-sync")
            .timeout_connect(Some(Duration::from_secs(15)))
            // For one piece of a file, also over a slow line
            .timeout_send_body(Some(Duration::from_secs(600)))
            .timeout_recv_response(Some(Duration::from_secs(120)))
            .timeout_recv_body(Some(Duration::from_secs(600)))
            .build();
        Api {
            agent: ureq::Agent::new_with_config(config),
            base: format!("{}/api/v1", address.trim_end_matches('/')),
            token,
            generation: RefCell::new(None),
        }
    }

    pub fn set_token(&mut self, token: String) {
        self.token = Some(token);
    }

    /// From now on the server refuses requests that come from before it went back to a backup.
    pub fn expect_generation(&self, generation: Option<String>) {
        *self.generation.borrow_mut() = generation;
    }

    fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<(&str, &[u8])>,
        range: Option<(u64, u64)>,
    ) -> Result<Answer> {
        let mut request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.base))
            .header("Accept", "application/json");
        if let Some(token) = &self.token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        if let Some(generation) = &*self.generation.borrow() {
            request = request.header("X-Server-Generation", generation);
        }
        if let Some((first, last)) = range {
            request = request.header("Range", format!("bytes={first}-{last}"));
        }
        let bad = |e: ureq::http::Error| Error::Wrong(format!("This address cannot be used: {e}"));
        let sent = match body {
            Some((kind, bytes)) => self.agent.run(
                request
                    .header("Content-Type", kind)
                    .body(bytes)
                    .map_err(bad)?,
            ),
            None => self.agent.run(request.body(()).map_err(bad)?),
        };
        let mut response = sent.map_err(|e| Error::Later(e.to_string()))?;
        let status = response.status().as_u16();
        let etag = response
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body = response
            .body_mut()
            .with_config()
            .limit(64 * 1024 * 1024)
            .read_to_vec()
            .map_err(|e| Error::Later(e.to_string()))?;
        if (200..300).contains(&status) {
            return Ok(Answer { status, etag, body });
        }
        Err(Self::refusal(status, &body))
    }

    fn refusal(status: u16, body: &[u8]) -> Error {
        let said: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let code = said["code"].as_str().unwrap_or("").to_string();
        let message = said["message"].as_str().unwrap_or("").to_string();
        match (status, code.as_str()) {
            // Only if it is the server that says so, and not the page of a hotel in between
            (401, "SESSION_REQUIRED") => Error::SignedOut,
            (410, "GENERATION_CHANGED") => Error::GenerationChanged,
            (410, "START_OVER") => Error::StartOver,
            (507, _) => Error::Refused {
                status,
                code,
                message,
            },
            (429 | 502..=504, _) => Error::Later(format!("answer {status} {message}")),
            (500..=599, _) => Error::Failed(format!("answer {status}")),
            // Too large for something in between. The others may still fit.
            (413, _) => {
                Error::Failed("it is too large for the server or for something in between".into())
            }
            // Whoever answers here does not speak for the server
            _ if code.is_empty() => Error::Later(format!("unexpected answer {status}")),
            _ => Error::Refused {
                status,
                code,
                message,
            },
        }
    }

    fn json<T: for<'a> Deserialize<'a>>(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        let bytes = body.map(|b| b.to_string().into_bytes());
        let answer = self.send(
            method,
            path,
            bytes.as_deref().map(|b| ("application/json", b)),
            None,
        )?;
        serde_json::from_slice(&answer.body)
            .map_err(|_| Error::Later("the answer cannot be read".into()))
    }

    // ── Who and where ──

    pub fn generation(&self) -> Result<String> {
        let info: Value = self.json("GET", "/server-info", None)?;
        info["generation"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| Error::Later("this is no 6DAiNAS Cloud server".into()))
    }

    pub fn account(&self) -> Result<String> {
        let me: Value = self.json("GET", "/account", None)?;
        me["id"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| Error::Later("the answer cannot be read".into()))
    }

    pub fn spaces(&self) -> Result<Vec<Space>> {
        #[derive(Deserialize)]
        struct List {
            items: Vec<Space>,
        }
        Ok(self.json::<List>("GET", "/spaces", None)?.items)
    }

    pub fn start_login(&self, name: &str) -> Result<Login> {
        self.json(
            "POST",
            "/devices/login",
            Some(json!({ "kind": "linux", "name": name })),
        )
    }

    /// `None`: not approved yet.
    pub fn poll_login(&self, poll_token: &str) -> Result<Option<String>> {
        let said: Value = self.json(
            "POST",
            "/devices/login/poll",
            Some(json!({ "pollToken": poll_token })),
        )?;
        match said["status"].as_str() {
            Some("approved") => Ok(said["deviceToken"].as_str().map(str::to_string)),
            Some("pending") => Ok(None),
            Some("refused") => Err(Error::Wrong("The code was refused in the browser.".into())),
            _ => Err(Error::Wrong("The code has expired. Start again.".into())),
        }
    }

    // ── Files ──

    pub fn changes(&self, space: &str, cursor: Option<&str>) -> Result<Changes> {
        let more = cursor
            .map(|c| format!("&cursor={}", encode(c)))
            .unwrap_or_default();
        self.json("GET", &format!("/sync/changes?space={space}{more}"), None)
    }

    pub fn create_folder(&self, space: &str, parent: Option<&str>, name: &str) -> Result<Item> {
        self.json(
            "POST",
            "/files/folders",
            Some(json!({ "spaceId": space, "parentId": parent, "name": name })),
        )
    }

    /// Only if the item is still where this device believes it to be.
    pub fn move_item(
        &self,
        id: &str,
        to: (Option<&str>, &str),
        expected: (Option<&str>, &str),
    ) -> Result<Item> {
        let body = json!({ "parentId": to.0, "name": to.1, "expected": { "parentId": expected.0, "name": expected.1 } });
        self.json("PATCH", &format!("/files/{id}"), Some(body))
    }

    /// Into the trash of the server. A file only while it has this version.
    pub fn trash(&self, id: &str, version: Option<&str>) -> Result<()> {
        let only = version.map(|v| format!("?version={v}")).unwrap_or_default();
        match self.send("DELETE", &format!("/files/{id}{only}"), None, None)? {
            Answer { status: 204, .. } => Ok(()),
            // A page of something in between
            Answer { status, .. } => Err(Error::Later(format!("unexpected answer {status}"))),
        }
    }

    /// One piece of a file, and only if the file is still the one with this checksum.
    pub fn content(&self, id: &str, sha256: &str, from: u64, size: u64) -> Result<Vec<u8>> {
        let last = (from + PIECE).min(size) - 1;
        let answer = self.send(
            "GET",
            &format!("/files/{id}/content"),
            None,
            Some((from, last)),
        )?;
        if answer.etag.as_deref() != Some(&format!("\"{sha256}\"")) {
            return Err(Error::Later("the file has just changed".into()));
        }
        let whole = from == 0 && answer.body.len() as u64 == size;
        if (answer.status != 206 && !whole) || answer.body.len() as u64 != last + 1 - from {
            return Err(Error::Later("a part of the file is missing".into()));
        }
        Ok(answer.body)
    }

    pub fn start_upload(&self, body: &Value) -> Result<Upload> {
        self.json("POST", "/uploads", Some(body.clone()))
    }

    pub fn upload_state(&self, id: &str) -> Result<Upload> {
        self.json("GET", &format!("/uploads/{id}"), None)
    }

    pub fn append(&self, id: &str, offset: u64, bytes: &[u8]) -> Result<Upload> {
        let answer = self.send(
            "PUT",
            &format!("/uploads/{id}?offset={offset}"),
            Some(("application/octet-stream", bytes)),
            None,
        )?;
        serde_json::from_slice(&answer.body)
            .map_err(|_| Error::Later("the answer cannot be read".into()))
    }

    pub fn complete(&self, id: &str, sha256: &str) -> Result<Item> {
        self.json(
            "POST",
            &format!("/uploads/{id}/complete"),
            Some(json!({ "sha256": sha256 })),
        )
    }

    pub fn cancel_upload(&self, id: &str) -> Result<()> {
        self.send("DELETE", &format!("/uploads/{id}"), None, None)
            .map(|_| ())
    }
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

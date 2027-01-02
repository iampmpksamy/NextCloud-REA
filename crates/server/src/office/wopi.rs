//! The side that the office server sees: one file, as long as the token and the session of the person last.
//! https://learn.microsoft.com/microsoft-365/cloud-storage-partner-program/rest/

use super::{Offices, Ticket};
use crate::error::{internal, Failure};
use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

const LARGEST: u64 = 500 << 20;
/// The API takes up to 32 MB at once.
const PIECE: usize = 8 << 20;
/// The office server asks for the lock again every 15 minutes.
const LOCK_MINUTES: u32 = 30;

type Offs = State<Arc<Offices>>;
type Answer = Result<Response, Refused>;

#[derive(Deserialize)]
struct Token {
    #[serde(default)]
    access_token: String,
}

pub struct Refused(StatusCode, Option<Value>);

impl From<Failure> for Refused {
    fn from(err: Failure) -> Self {
        let status = match err.status {
            StatusCode::FORBIDDEN => StatusCode::NOT_FOUND,
            // Somebody else has the lock, or ours has ended
            StatusCode::LOCKED | StatusCode::PRECONDITION_FAILED => StatusCode::CONFLICT,
            // The office server then says that there is no room
            StatusCode::INSUFFICIENT_STORAGE => StatusCode::PAYLOAD_TOO_LARGE,
            other => other,
        };
        Self(status, (err.code == "VERSION_CONFLICT").then(|| json!({ "COOLStatusCode": 1010 })))
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        let mut response = self.1.map_or_else(|| self.0.into_response(), |body| (self.0, Json(body)).into_response());
        if self.0 == StatusCode::CONFLICT {
            // Required with this status. Who has it is not said, because it is not always an office server.
            response.headers_mut().insert("x-wopi-lock", HeaderValue::from_static(""));
        }
        response
    }
}

pub fn routes(offices: Arc<Offices>) -> Router {
    Router::new().route("/files/{id}", get(info).post(lock)).route("/files/{id}/contents", get(content).post(store)).with_state(offices)
}

async fn ticket(offices: &Offices, file: Uuid, token: &Token) -> Result<Ticket, Refused> {
    offices.open(&token.access_token, file).await?.ok_or(Refused(StatusCode::UNAUTHORIZED, None))
}

async fn item(offices: &Offices, file: Uuid, headers: &HeaderMap) -> Result<Value, Refused> {
    Ok(offices.api.get(&format!("/api/v1/files/{file}"), headers).await?.json().await.map_err(internal)?)
}

async fn info(State(offices): Offs, Path(file): Path<Uuid>, Query(token): Query<Token>) -> Answer {
    let ticket = ticket(&offices, file, &token).await?;
    let headers = offices.headers(&ticket).await?;
    let get = |path: String| {
        let (offices, headers) = (offices.clone(), headers.clone());
        async move { Ok::<Value, Refused>(offices.api.get(&path, &headers).await?.json().await.map_err(internal)?) }
    };
    let (item, details) = tokio::try_join!(item(&offices, file, &headers), get(format!("/api/v1/files/{file}/details")))?;
    Ok(Json(json!({
        "BaseFileName": item["name"],
        "Size": item["size"],
        "Version": item["versionId"],
        "LastModifiedTime": item["modifiedAt"],
        "OwnerId": details["owner"]["id"].as_str().or(details["space"]["id"].as_str()).unwrap_or("owner"),
        "UserId": ticket.user,
        "UserFriendlyName": ticket.name,
        "UserCanWrite": details["mayEdit"] == true,
        "SupportsLocks": true,
        "SupportsUpdate": true,
        // There is no "save as" here: copies are made in Files
        "UserCanNotWriteRelative": true,
        "PostMessageOrigin": headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()).unwrap_or_default(),
    }))
    .into_response())
}

async fn content(State(offices): Offs, Path(file): Path<Uuid>, Query(token): Query<Token>) -> Answer {
    let headers = offices.headers(&ticket(&offices, file, &token).await?).await?;
    let answer = offices.api.get(&format!("/api/v1/files/{file}/content"), &headers).await?;
    let length = answer.headers().get(header::CONTENT_LENGTH).cloned();
    let mut response = (StatusCode::OK, [(header::CONTENT_TYPE, "application/octet-stream")], Body::from_stream(answer.bytes_stream())).into_response();
    if let Some(length) = length {
        response.headers_mut().insert(header::CONTENT_LENGTH, length);
    }
    Ok(response)
}

fn said<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok()).filter(|v| !v.is_empty())
}

/// Adds the lock that the office server names. It is the same for everybody who edits the document.
fn holding(mut own: HeaderMap, asked: &HeaderMap) -> HeaderMap {
    if let Some(lock) = asked.get("x-wopi-lock").filter(|l| !l.is_empty()) {
        own.insert("x-office-lock", lock.clone());
    }
    own
}

async fn lock(State(offices): Offs, Path(file): Path<Uuid>, Query(token): Query<Token>, asked: HeaderMap) -> Answer {
    let own = offices.headers(&ticket(&offices, file, &token).await?).await?;
    let path = format!("/api/v1/files/{file}/lock");
    let what = said(&asked, "x-wopi-override").unwrap_or_default();
    if what == "GET_LOCK" {
        return Ok((StatusCode::OK, [("x-wopi-lock", "")]).into_response());
    }
    if said(&asked, "x-wopi-lock").is_none() {
        return Err(Refused(StatusCode::BAD_REQUEST, None));
    }
    match what {
        "LOCK" | "REFRESH_LOCK" => {
            // "Unlock and lock again" names the earlier one
            if let Some(old) = asked.get("x-wopi-oldlock").filter(|o| !o.is_empty()) {
                let mut before = own.clone();
                before.insert("x-office-lock", old.clone());
                offices.api.ask(Method::DELETE, &path, &before, |r| r).await?;
            }
            offices.api.ask(Method::PUT, &path, &holding(own, &asked), |r| r.json(&json!({ "minutes": LOCK_MINUTES }))).await?;
        }
        "UNLOCK" => {
            offices.api.ask(Method::DELETE, &path, &holding(own, &asked), |r| r).await?;
        }
        _ => return Err(Refused(StatusCode::NOT_IMPLEMENTED, None)),
    }
    Ok(StatusCode::OK.into_response())
}

async fn store(State(offices): Offs, Path(file): Path<Uuid>, Query(token): Query<Token>, asked: HeaderMap, body: Body) -> Answer {
    let headers = holding(offices.headers(&ticket(&offices, file, &token).await?).await?, &asked);
    if said(&asked, "x-wopi-override") != Some("PUT") {
        return Err(Refused(StatusCode::NOT_IMPLEMENTED, None));
    }
    let size: u64 = said(&asked, "content-length").and_then(|l| l.parse().ok()).ok_or(Refused(StatusCode::LENGTH_REQUIRED, None))?;
    if size > LARGEST {
        return Err(Refused(StatusCode::PAYLOAD_TOO_LARGE, None));
    }
    let item = item(&offices, file, &headers).await?;
    // The time of what the editor has opened. Without it the person has chosen to write over the newer one.
    let seen = said(&asked, "x-cool-wopi-timestamp").or_else(|| said(&asked, "x-lool-wopi-timestamp"));
    if seen.is_some_and(|seen| item["modifiedAt"] != seen) {
        return Err(Refused(StatusCode::CONFLICT, Some(json!({ "COOLStatusCode": 1010 }))));
    }
    let start = json!({ "fileId": file, "parentId": null, "name": item["name"], "size": size, "replaces": item["versionId"] });
    let upload: Value = offices.api.ask(Method::POST, "/api/v1/uploads", &headers, |r| r.json(&start)).await?.json().await.map_err(internal)?;
    let upload = format!("/api/v1/uploads/{}", upload["id"].as_str().unwrap_or_default());
    match send(&offices, &headers, &upload, size, body).await {
        Ok(done) => Ok(Json(json!({ "LastModifiedTime": done["modifiedAt"] })).into_response()),
        Err(err) => {
            // So that it does not take up room until it ends by itself
            let _ = offices.api.ask(Method::DELETE, &upload, &headers, |r| r).await;
            Err(err)
        }
    }
}

async fn send(offices: &Offices, headers: &HeaderMap, upload: &str, size: u64, body: Body) -> Result<Value, Refused> {
    let (mut sum, mut sent, mut piece) = (Sha256::new(), 0u64, Vec::with_capacity(PIECE.min(usize::try_from(size).unwrap_or(PIECE))));
    let mut stream = body.into_data_stream();
    loop {
        let next: Option<Bytes> = stream.next().await.transpose().map_err(|_| Refused(StatusCode::BAD_REQUEST, None))?;
        let last = next.is_none();
        if let Some(bytes) = next {
            sum.update(&bytes);
            piece.extend_from_slice(&bytes);
        }
        if piece.len() >= PIECE || (last && !piece.is_empty()) {
            let (length, bytes) = (piece.len() as u64, std::mem::take(&mut piece));
            offices.api.ask(Method::PUT, &format!("{upload}?offset={sent}"), headers, |r| r.header(header::CONTENT_TYPE, "application/octet-stream").body(bytes)).await?;
            sent += length;
        }
        if last {
            break;
        }
    }
    if sent != size {
        return Err(Refused(StatusCode::BAD_REQUEST, None));
    }
    let sum = sum.finalize().iter().fold(String::new(), |out, b| out + &format!("{b:02x}"));
    Ok(offices.api.ask(Method::POST, &format!("{upload}/complete"), headers, |r| r.json(&json!({ "sha256": sum }))).await?.json().await.map_err(internal)?)
}

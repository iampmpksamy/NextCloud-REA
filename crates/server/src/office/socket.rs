//! The line between the editor in a browser and the office server. It goes through this part, because the office server
//! asks only once who somebody is: without this, whoever has signed out or lost the file could go on reading what others
//! write, and writing with them, for as long as one of them has the document open.

use super::{now, Offices, Ticket};
use crate::error::{internal, Failure};
use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

/// Windows with a document, for one person
const MOST_LINES: usize = 30;
const HANDSHAKE: Duration = Duration::from_secs(15);

/// One open line, counted as long as it lives
struct Line {
    offices: Arc<Offices>,
    user: Uuid,
}

impl Line {
    fn take(offices: &Arc<Offices>, user: Uuid) -> Option<Self> {
        let mut lines = offices.lines.lock().expect("lines");
        let count = lines.entry(user).or_default();
        if *count >= MOST_LINES {
            return None;
        }
        *count += 1;
        Some(Self { offices: offices.clone(), user })
    }
}

impl Drop for Line {
    fn drop(&mut self) {
        let mut lines = self.offices.lines.lock().expect("lines");
        if let Some(count) = lines.get_mut(&self.user) {
            *count -= 1;
            if *count == 0 {
                lines.remove(&self.user);
            }
        }
    }
}

#[derive(Deserialize)]
pub struct Asked {
    #[serde(default, rename = "WOPISrc")]
    source: String,
    #[serde(default)]
    access_token: String,
}

/// Whether the person may change the file, or nothing if it is not theirs to see any more
async fn rights(offices: &Offices, ticket: &Ticket) -> Result<Option<bool>, Failure> {
    let headers = offices.headers(ticket).await?;
    match offices.api.get(&format!("/api/v1/files/{}/details", ticket.file), &headers).await {
        Ok(answer) => Ok(Some(answer.json::<Value>().await.map_err(internal)?["mayEdit"] == true)),
        Err(err) if matches!(err.status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) => Ok(None),
        Err(err) => Err(err),
    }
}

pub async fn open(State(offices): State<Arc<Offices>>, Query(asked): Query<Asked>, mut request: Request) -> Response {
    let none = || StatusCode::NOT_FOUND.into_response();
    let Some(config) = &offices.config else { return none() };
    let Some(file) = asked.source.strip_prefix(&format!("{}/wopi/files/", config.callback)).and_then(|f| f.parse::<Uuid>().ok()) else { return none() };
    let ticket = match offices.open(&asked.access_token, file).await {
        Ok(Some(ticket)) => ticket,
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(err) => return err.into_response(),
    };
    let Some(counted) = Line::take(&offices, ticket.user) else { return StatusCode::TOO_MANY_REQUESTS.into_response() };
    let writes = match rights(&offices, &ticket).await {
        Ok(Some(writes)) => writes,
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(err) => return err.into_response(),
    };
    let Some(browser) = request.extensions_mut().remove::<hyper::upgrade::OnUpgrade>() else { return StatusCode::UPGRADE_REQUIRED.into_response() };

    let mut headers: HeaderMap = request.headers().clone();
    headers.remove(header::COOKIE);
    let address = format!("{}/cool/ws?{}", config.url, request.uri().query().unwrap_or_default());
    let answer = match tokio::time::timeout(HANDSHAKE, offices.line.get(address).headers(headers).send()).await {
        Ok(Ok(answer)) => answer,
        Err(_) => return StatusCode::GATEWAY_TIMEOUT.into_response(),
        Ok(Err(err)) => {
            // Without the address, which holds the token
            eprintln!("The office server cannot be reached: {}", err.without_url());
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    let (status, headers) = (answer.status(), answer.headers().clone());
    if status != StatusCode::SWITCHING_PROTOCOLS {
        return if status.is_success() { StatusCode::BAD_GATEWAY } else { status }.into_response();
    }
    let check = config.check;
    tokio::spawn(async move {
        let _counted = counted;
        let (Ok(browser), Ok(mut office)) = tokio::join!(browser, answer.upgrade()) else { return };
        let mut browser = TokioIo::new(browser);
        // The editor then asks again by itself, and learns what is allowed now. If the API does not answer, nobody has lost anything.
        let watch = async {
            loop {
                tokio::time::sleep(check).await;
                // Nothing could be stored with it any more
                if ticket.until <= now() {
                    return;
                }
                if matches!(rights(&offices, &ticket).await, Ok(may) if may.is_none() || (writes && may == Some(false))) {
                    return;
                }
            }
        };
        tokio::select! {
            _ = tokio::io::copy_bidirectional(&mut browser, &mut office) => {}
            () = watch => {}
        }
    });
    let mut response = (status, Body::empty()).into_response();
    *response.headers_mut() = headers;
    response
}

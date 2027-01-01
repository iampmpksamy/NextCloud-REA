//! Who is asking. This service does not know sessions: it shows every request to the API, which answers
//! as it does for its own pages. So sign-in, CSRF protection, rate limits and roles have one home.

use crate::error::{fail, internal, Failure, Result};
use axum::http::{HeaderMap, HeaderName, Method, StatusCode};
use serde::Deserialize;
use std::time::Duration;
use uuid::Uuid;

/// What the API needs to decide. Nothing else of the request goes there.
const SHOWN: [&str; 12] =
    ["cookie", "authorization", "host", "origin", "sec-fetch-site", "user-agent", "x-account", "x-csrf-token", "x-forwarded-for", "x-forwarded-proto", "x-quiet", "x-server-generation"];

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub user_id: Uuid,
    pub kind: String,
    pub session_id: Uuid,
    /// For the audit log
    pub address: Option<String>,
}

pub struct Api {
    base: String,
    client: reqwest::Client,
}

/// The headers with which the API recognises the person again, for later questions within the same request.
pub fn shown(headers: &HeaderMap) -> HeaderMap {
    let mut out = HeaderMap::new();
    for name in SHOWN {
        for value in headers.get_all(name) {
            out.append(HeaderName::from_static(name), value.clone());
        }
    }
    out
}

impl Api {
    pub fn new(base: &str) -> std::result::Result<Self, String> {
        // Inside the same network, never through a proxy, and a redirect would be a mistake
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|err| format!("FATAL: {err}"))?;
        Ok(Self { base: base.to_owned(), client })
    }

    async fn refused(response: reqwest::Response) -> Failure {
        let status = response.status();
        match response.json::<serde_json::Value>().await {
            Ok(answer) if answer.get("code").is_some_and(serde_json::Value::is_string) => {
                let text = |name: &str| answer[name].as_str().unwrap_or_default().to_owned();
                Failure { status, code: text("code").into(), message: text("message").into(), answer: Some(answer) }
            }
            _ => internal(format!("The API answered {status}.")),
        }
    }

    fn unreachable(err: &reqwest::Error) -> Failure {
        eprintln!("The API cannot be reached: {err}");
        fail(StatusCode::SERVICE_UNAVAILABLE, "API_UNREACHABLE", "A part of the server does not answer. Try again in a moment.")
    }

    /// A write is asked about as a write, so that the protection against foreign pages applies.
    pub async fn person(&self, method: &Method, headers: &HeaderMap) -> Result<Person> {
        let method = if matches!(*method, Method::GET | Method::HEAD) { Method::GET } else { Method::POST };
        let response = self
            .client
            .request(method, format!("{}/api/v1/auth/check", self.base))
            .headers(shown(headers))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|err| Self::unreachable(&err))?;
        if !response.status().is_success() {
            return Err(Self::refused(response).await);
        }
        response.json().await.map_err(|err| internal(format!("The API answered something unknown: {err}")))
    }

    /// Reads from the API with the rights of the person, never with more.
    pub async fn get(&self, path: &str, headers: &HeaderMap) -> Result<reqwest::Response> {
        self.ask(Method::GET, path, headers, |r| r).await
    }

    /// Any other request, also with those rights.
    pub async fn ask(&self, method: Method, path: &str, headers: &HeaderMap, with: impl FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder) -> Result<reqwest::Response> {
        let request = with(self.client.request(method, format!("{}{path}", self.base)).headers(headers.clone()));
        let response = request.send().await.map_err(|err| Self::unreachable(&err))?;
        if !response.status().is_success() {
            return Err(Self::refused(response).await);
        }
        Ok(response)
    }
}

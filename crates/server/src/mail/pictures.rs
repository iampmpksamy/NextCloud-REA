//! Fetches pictures that lie on other servers, so that those never see who reads the mail, nor from where.

use super::view::is_picture;
use crate::connect::Dialer;
use crate::guard::Guard;
use crate::turns::Turns;
use crate::error::{fail, Failure, Result};
use axum::http::{header, StatusCode};
use futures::StreamExt;
use reqwest::Url;
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

const LARGEST: usize = 10 << 20;

pub struct Pictures {
    dialer: Arc<Dialer>,
    /// A mail of a stranger says what is called here. So nothing in the own network is, also not what
    /// `ALLOWED_PRIVATE_HOSTS` names for mail servers.
    guard: Guard,
    pub turns: Turns,
}

fn none() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "PICTURE_NOT_LOADED", "This picture could not be loaded.")
}

impl Pictures {
    pub fn new(dialer: Arc<Dialer>, guard: Guard) -> Self {
        Self { dialer, guard, turns: Turns::new(24, 6, Duration::from_secs(60)) }
    }

    pub async fn load(&self, user: Uuid, address: &str) -> Result<(String, Vec<u8>)> {
        let _turn = self.turns.take(user).await?;
        tokio::time::timeout(Duration::from_secs(20), self.follow(address)).await.map_err(|_| none())?
    }

    async fn follow(&self, address: &str) -> Result<(String, Vec<u8>)> {
        let mut url = Url::parse(address).map_err(|_| none())?;
        // Every step is checked like the first one
        for _ in 0..4 {
            let host = url.host_str().ok_or_else(none)?.to_owned();
            let port = url.port_or_known_default().unwrap_or(443);
            let named = self.guard.is_named(&host);
            if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || (port != 443 && !named) {
                return Err(none());
            }
            let addresses = self.guard.resolve(&host, port).await?;
            let client = reqwest::Client::builder()
                .use_preconfigured_tls(self.dialer.tls_config())
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .resolve_to_addrs(&host, &addresses)
                .connect_timeout(Duration::from_secs(5))
                .build()
                .map_err(|_| none())?;
            let answer = client.get(url.clone()).header(header::ACCEPT, "image/*").header(header::USER_AGENT, "Mozilla/5.0").send().await.map_err(|_| none())?;
            if answer.status().is_redirection() {
                let next = answer.headers().get(header::LOCATION).and_then(|l| l.to_str().ok()).ok_or_else(none)?;
                url = url.join(next).map_err(|_| none())?;
                if url.scheme() == "http" {
                    url.set_scheme("https").map_err(|()| none())?;
                }
                continue;
            }
            let kind = answer.headers().get(header::CONTENT_TYPE).and_then(|t| t.to_str().ok()).unwrap_or_default().split(';').next().unwrap_or_default().trim().to_lowercase();
            if !answer.status().is_success() || !is_picture(&kind) {
                return Err(none());
            }
            let mut bytes = Vec::new();
            let mut stream = answer.bytes_stream();
            while let Some(chunk) = stream.next().await {
                bytes.extend_from_slice(&chunk.map_err(|_| none())?);
                if bytes.len() > LARGEST {
                    return Err(none());
                }
            }
            return Ok((kind, bytes));
        }
        Err(none())
    }
}

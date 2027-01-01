//! Hands a mail over to the SMTP server of a mailbox.

use super::accounts::Account;
use crate::connect::{Dialer, Protocol};
use crate::error::{fail, Failure, Result};
use axum::http::StatusCode;
use lettre::address::Envelope;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::AsyncSmtpConnection;
use lettre::transport::smtp::extension::ClientId;
use std::time::Duration;

const PATIENCE: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub enum Outcome {
    Sent,
    /// Certainly not sent
    Refused(Failure),
    /// The connection broke off after the mail was handed over and before the answer came
    Unsure,
}

fn strange() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "MAIL_UNREACHABLE", "The server for outgoing mail does not answer as expected. Check its name, port and encryption.")
}

async fn sign_in(dialer: &Dialer, account: &Account) -> Result<AsyncSmtpConnection> {
    let smtp = &account.smtp;
    let stream = dialer.dial(&smtp.host, smtp.port, Protocol::Smtp, smtp.start_tls()).await?;
    tokio::time::timeout(PATIENCE, async {
        // The name of this server is nobody's business
        let hello = ClientId::Ipv4(std::net::Ipv4Addr::LOCALHOST);
        let mut connection = AsyncSmtpConnection::connect_with_transport(Box::new(stream), &hello).await.map_err(|_| strange())?;
        let credentials = Credentials::new(account.username.clone(), account.password.clone());
        connection.auth(&[Mechanism::Plain, Mechanism::Login], &credentials).await.map_err(|err| {
            if err.status().is_some() || err.is_client() {
                fail(StatusCode::UNPROCESSABLE_ENTITY, "MAIL_SIGN_IN_REFUSED", "The server for outgoing mail did not accept the username and password. Some providers need an app password.")
            } else {
                strange()
            }
        })?;
        Ok(connection)
    })
    .await
    .unwrap_or_else(|_| Err(strange()))
}

pub async fn test(dialer: &Dialer, account: &Account) -> Result<()> {
    let mut connection = sign_in(dialer, account).await?;
    let _ = tokio::time::timeout(Duration::from_secs(3), connection.quit()).await;
    Ok(())
}

pub async fn send(dialer: &Dialer, account: &Account, envelope: &Envelope, mail: &[u8]) -> Outcome {
    let mut connection = match sign_in(dialer, account).await {
        Ok(connection) => connection,
        Err(failure) => return Outcome::Refused(failure),
    };
    // Large mails over a slow line take their time
    match tokio::time::timeout(Duration::from_secs(600), connection.send(envelope, mail)).await {
        Ok(Ok(_)) => {
            let _ = tokio::time::timeout(Duration::from_secs(3), connection.quit()).await;
            Outcome::Sent
        }
        Ok(Err(err)) if err.status().is_some() || err.is_client() => Outcome::Refused(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "MAIL_NOT_ACCEPTED",
            "The mail server did not accept this mail. Check the addresses and the size of the attachments.",
        )),
        _ => Outcome::Unsure,
    }
}

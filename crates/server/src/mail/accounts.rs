//! The mailboxes that people have connected. The password is stored encrypted, and is never sent to a page.

use crate::error::{fail, invalid, Failure, Result};
use crate::key::ServerKey;
use crate::who::Person;
use axum::http::StatusCode;
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio_postgres::Row;
use uuid::Uuid;

const MOST: i64 = 5;

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Server {
    pub host: String,
    pub port: u16,
    /// `tls` from the first byte, or `starttls`. There is no way without encryption.
    pub security: String,
}

impl Server {
    pub fn start_tls(&self) -> bool {
        self.security == "starttls"
    }

    fn checked(mut self) -> Result<Self> {
        self.host = crate::guard::clean(&self.host);
        let fine = !self.host.is_empty() && self.host.len() <= 253 && self.host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'));
        if !fine {
            return Err(invalid("Enter the name of a mail server, for example imap.example.com."));
        }
        if self.port == 0 || !["tls", "starttls"].contains(&self.security.as_str()) {
            return Err(invalid("The port or the encryption is not possible."));
        }
        Ok(self)
    }
}

/// What a person enters.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entered {
    pub address: String,
    #[serde(default)]
    pub name: String,
    pub imap: Server,
    pub smtp: Server,
    pub username: String,
    /// Left out: the stored one stays, which is possible only as long as it goes to the same servers.
    pub password: Option<String>,
}

pub struct Account {
    /// Whose it is
    pub user: Uuid,
    pub id: Uuid,
    pub address: String,
    pub name: String,
    pub imap: Server,
    pub smtp: Server,
    pub username: String,
    pub password: String,
    /// Another one after every change
    pub version: String,
}

/// What a page sees.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: Uuid,
    address: String,
    name: String,
    imap: Server,
    smtp: Server,
    username: String,
    /// The password was lost together with the key of the server, and has to be entered again
    needs_password: bool,
}

fn server(row: &Row, kind: &str) -> Server {
    Server {
        host: row.get(format!("{kind}_host").as_str()),
        port: u16::try_from(row.get::<_, i32>(format!("{kind}_port").as_str())).unwrap_or(0),
        security: row.get(format!("{kind}_security").as_str()),
    }
}

/// The password opens only together with the servers it was entered for. Whoever can write into the
/// database, but has not the key, cannot have it sent elsewhere.
fn purpose(id: Uuid, imap: &Server, smtp: &Server) -> String {
    format!("mailbox:{id}:{}:{}:{}:{}:{}:{}", imap.host, imap.port, imap.security, smtp.host, smtp.port, smtp.security)
}

fn short(text: &str, most: usize, what: &str) -> Result<String> {
    let text = text.trim();
    if text.chars().count() > most || text.chars().any(char::is_control) {
        return Err(invalid(format!("{what} is too long or holds characters that are not possible.")));
    }
    Ok(text.to_owned())
}

impl Entered {
    fn checked(self) -> Result<Self> {
        let address = short(&self.address, 254, "The address")?;
        address.parse::<lettre::Address>().map_err(|_| invalid("Enter a valid email address."))?;
        let username = short(&self.username, 320, "The username")?;
        if username.is_empty() {
            return Err(invalid("Enter the username."));
        }
        if let Some(password) = &self.password {
            if password.is_empty() || password.len() > 1000 || password.chars().any(char::is_control) {
                return Err(invalid("Enter the password."));
            }
        }
        Ok(Self { address, name: short(&self.name, 100, "The name")?, imap: self.imap.checked()?, smtp: self.smtp.checked()?, username, password: self.password })
    }
}

pub fn not_found() -> Failure {
    fail(StatusCode::NOT_FOUND, "MAILBOX_NOT_FOUND", "This mailbox is not connected.")
}

pub struct Accounts {
    pub db: Pool,
    pub key: Arc<ServerKey>,
}

impl Accounts {
    pub async fn list(&self, person: &Person) -> Result<Vec<Shown>> {
        let rows = self.db.get().await?.query("SELECT *, password IS NULL AS lost FROM mailboxes WHERE user_id = $1 ORDER BY created_at, id", &[&person.user_id]).await?;
        Ok(rows
            .iter()
            .map(|r| Shown { id: r.get("id"), address: r.get("address"), name: r.get("name"), imap: server(r, "imap"), smtp: server(r, "smtp"), username: r.get("username"), needs_password: r.get("lost") })
            .collect())
    }

    /// Somebody else's mailbox does not exist, as far as this person can tell.
    pub async fn get(&self, user: Uuid, id: Uuid) -> Result<Account> {
        let row = self
            .db
            .get()
            .await?
            .query_opt("SELECT m.*, (SELECT value FROM settings WHERE key = 'server_key_id') AS key_id FROM mailboxes m WHERE m.id = $1 AND m.user_id = $2", &[&id, &user])
            .await?
            .ok_or_else(not_found)?;
        let Some(sealed) = row.get::<_, Option<String>>("password") else {
            return Err(fail(StatusCode::CONFLICT, "MAIL_PASSWORD_NEEDED", "Enter the password of this mailbox again, in the settings for mail."));
        };
        let (imap, smtp) = (server(&row, "imap"), server(&row, "smtp"));
        let key_id: Option<String> = row.get("key_id");
        let password = self.key.sealer(key_id.as_deref().unwrap_or_default()).await?.open(&purpose(id, &imap, &smtp), &sealed)?;
        Ok(Account { id, user, address: row.get("address"), name: row.get("name"), imap, smtp, username: row.get("username"), password, version: row.get::<_, Uuid>("version").to_string() })
    }

    /// What was entered, as an account that is not stored yet. `id`: it replaces this one.
    pub async fn prepare(&self, user: Uuid, id: Option<Uuid>, entered: Entered) -> Result<Account> {
        let entered = entered.checked()?;
        if let Some(id) = id {
            self.db.get().await?.query_opt("SELECT 1 FROM mailboxes WHERE id = $1 AND user_id = $2", &[&id, &user]).await?.ok_or_else(not_found)?;
        }
        let password = match (entered.password, id) {
            (Some(password), _) => password,
            (None, Some(id)) => {
                let known = self.get(user, id).await?;
                if known.imap != entered.imap || known.smtp != entered.smtp || known.username != entered.username {
                    return Err(fail(StatusCode::BAD_REQUEST, "MAIL_PASSWORD_NEEDED", "Enter the password again, because the servers or the username have changed."));
                }
                known.password
            }
            (None, None) => return Err(invalid("Enter the password.")),
        };
        Ok(Account { id: id.unwrap_or_else(Uuid::new_v4), user, address: entered.address, name: entered.name, imap: entered.imap, smtp: entered.smtp, username: entered.username, password, version: Uuid::new_v4().to_string() })
    }

    /// Together with its entry in the audit log, so that neither exists without the other.
    pub async fn save(&self, person: &Person, account: &Account, new: bool) -> Result<()> {
        let mut client = self.db.get().await?;
        let tx = crate::db::begin(&mut client).await?;
        // Held until the end: the key must not be given up in between
        let key_id: String = tx.query_opt("SELECT value FROM settings WHERE key = 'server_key_id' FOR SHARE", &[]).await?.map(|r| r.get(0)).unwrap_or_default();
        let sealed = self.key.sealer(&key_id).await?.seal(&purpose(account.id, &account.imap, &account.smtp), &account.password)?;
        let same = tx.query_opt("SELECT 1 FROM mailboxes WHERE user_id = $1 AND LOWER(address) = LOWER($2) AND id <> $3", &[&person.user_id, &account.address, &account.id]).await?;
        if same.is_some() {
            return Err(fail(StatusCode::CONFLICT, "MAILBOX_EXISTS", "This address is connected already."));
        }
        let (imap_port, smtp_port) = (i32::from(account.imap.port), i32::from(account.smtp.port));
        let version = Uuid::new_v4();
        if new {
            // One after the other, or two at once could pass the limit together
            tx.execute("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", &[&person.user_id]).await?;
            let count: i64 = tx.query_one("SELECT COUNT(*) FROM mailboxes WHERE user_id = $1", &[&person.user_id]).await?.get(0);
            if count >= MOST {
                return Err(fail(StatusCode::CONFLICT, "TOO_MANY_MAILBOXES", format!("You can connect up to {MOST} mailboxes.")));
            }
        }
        let changed = tx
            .execute(
                if new {
                    "INSERT INTO mailboxes (id, user_id, address, name, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, username, password, version)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)"
                } else {
                    "UPDATE mailboxes SET address = $3, name = $4, imap_host = $5, imap_port = $6, imap_security = $7, smtp_host = $8, smtp_port = $9, smtp_security = $10, username = $11, password = $12, version = $13
                     WHERE id = $1 AND user_id = $2"
                },
                &[&account.id, &person.user_id, &account.address, &account.name, &account.imap.host, &imap_port, &account.imap.security, &account.smtp.host, &smtp_port, &account.smtp.security, &account.username, &sealed, &version],
            )
            .await?;
        if changed == 0 {
            return Err(not_found());
        }
        Self::note(&tx, person, if new { "mailbox.connected" } else { "mailbox.changed" }, &account.address).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn remove(&self, person: &Person, id: Uuid) -> Result<()> {
        let mut client = self.db.get().await?;
        let tx = crate::db::begin(&mut client).await?;
        let row = tx.query_opt("DELETE FROM mailboxes WHERE id = $1 AND user_id = $2 RETURNING address", &[&id, &person.user_id]).await?.ok_or_else(not_found)?;
        Self::note(&tx, person, "mailbox.removed", row.get(0)).await?;
        tx.commit().await?;
        Ok(())
    }

    async fn note(tx: &deadpool_postgres::Transaction<'_>, person: &Person, action: &str, target: &str) -> Result<()> {
        tx.execute(
            "INSERT INTO audit_events (user_id, username, action, target, address) VALUES ($1, (SELECT username FROM users WHERE id = $1), $2, $3, $4)",
            &[&person.user_id, &action, &target, &person.address],
        )
        .await?;
        Ok(())
    }
}

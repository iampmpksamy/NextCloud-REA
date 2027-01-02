//! Everything that is set from outside. The names are those of the API, because both read the same settings.

use std::path::PathBuf;

pub struct Config {
    pub port: u16,
    /// Where the API answers. It decides who somebody is and what they may do.
    pub api: String,
    pub data_dir: PathBuf,
    pub allowed_private_hosts: Vec<String>,
    /// Only for tests: servers with pictures that lie in the own network. Otherwise a mail could call them.
    pub picture_hosts: Vec<String>,
    /// The office server, as this part reaches it. Without it there is no editing.
    pub office: Option<Office>,
    /// How often it is asked whether somebody with an open line in Talk is still signed in. Shorter only in tests.
    pub talk_check: std::time::Duration,
    /// How long a call rings. Shorter only in tests.
    pub talk_rings: std::time::Duration,
    /// So long a page in a call may be without its line before it counts as gone. Voices go on meanwhile.
    pub talk_away: std::time::Duration,
    /// Helps calls between two networks. Without it they work only inside one.
    pub turn: Option<Turn>,
    pub database: tokio_postgres::Config,
}

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn list(name: &str) -> Vec<String> {
    var(name).unwrap_or_default().split(',').map(|h| h.trim().to_owned()).filter(|h| !h.is_empty()).collect()
}

fn needed(name: &str) -> Result<String, String> {
    var(name).ok_or_else(|| format!("FATAL: {name} must be set."))
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let port = match var("SERVICES_PORT") {
            Some(text) => text.parse().map_err(|_| "FATAL: SERVICES_PORT must be a port.".to_owned())?,
            None => 3100,
        };
        Ok(Self {
            port,
            api: needed("API_URL")?.trim_end_matches('/').to_owned(),
            data_dir: needed("DATA_DIR")?.into(),
            allowed_private_hosts: list("ALLOWED_PRIVATE_HOSTS"),
            picture_hosts: list("TEST_PICTURE_HOSTS"),
            office: office()?,
            talk_check: std::time::Duration::from_millis(var("TEST_TALK_CHECK_MS").and_then(|t| t.parse().ok()).unwrap_or(30_000)),
            talk_rings: std::time::Duration::from_millis(var("TEST_TALK_RINGS_MS").and_then(|t| t.parse().ok()).unwrap_or(45_000)),
            talk_away: std::time::Duration::from_millis(var("TEST_TALK_AWAY_MS").and_then(|t| t.parse().ok()).unwrap_or(30_000)),
            turn: turn()?,
            database: database()?,
        })
    }
}

pub struct Turn {
    /// As browsers reach it
    pub urls: Vec<String>,
    /// The same as in the TURN server. It never goes to a browser.
    pub secret: String,
}

fn turn() -> Result<Option<Turn>, String> {
    let urls = list("TALK_TURN_URLS");
    if urls.is_empty() {
        return Ok(None);
    }
    if urls.iter().any(|u| !(u.starts_with("turn:") || u.starts_with("turns:")) || u.len() > 300 || u.contains(char::is_whitespace)) {
        return Err("FATAL: TALK_TURN_URLS must be like turn:talk.example.com:3478, several with commas.".into());
    }
    let secret = needed("TALK_TURN_SECRET")?;
    if secret.len() < 32 {
        return Err("FATAL: TALK_TURN_SECRET must have at least 32 characters.".into());
    }
    Ok(Some(Turn { urls, secret }))
}

pub struct Office {
    /// As this part reaches it
    pub url: String,
    /// As browsers reach it: only scheme, name and port
    pub address: String,
    /// This part, as the office server reaches it
    pub callback: String,
    /// How often it is asked whether somebody in a document may still be there. Shorter only in tests.
    pub check: std::time::Duration,
}

fn office() -> Result<Option<Office>, String> {
    let Some(url) = var("OFFICE_URL") else { return Ok(None) };
    // As browsers name an origin: small letters, and no port that goes without saying
    let address = needed("OFFICE_ADDRESS")?.to_lowercase();
    let usual = if address.starts_with("https:") { ":443" } else { ":80" };
    let address = address.strip_suffix(usual).unwrap_or(&address).to_owned();
    let bare = address.strip_prefix("https://").or_else(|| address.strip_prefix("http://")).unwrap_or_default();
    if bare.is_empty() || !bare.bytes().all(|b| b.is_ascii_alphanumeric() || b"-.:[]".contains(&b)) {
        return Err("FATAL: OFFICE_ADDRESS must be like https://office.example.com, without a path.".into());
    }
    let callback = var("OFFICE_CALLBACK").unwrap_or_else(|| "http://services:3100".into());
    let check = std::time::Duration::from_millis(var("TEST_OFFICE_CHECK_MS").and_then(|t| t.parse().ok()).unwrap_or(30_000));
    Ok(Some(Office { url: url.trim_end_matches('/').to_owned(), address, callback: callback.trim_end_matches('/').to_owned(), check }))
}

fn database() -> Result<tokio_postgres::Config, String> {
    let mut config = match var("PGHOST") {
        Some(host) => {
            let mut c = tokio_postgres::Config::new();
            c.host(&host).user(needed("PGUSER")?).dbname(needed("PGDATABASE")?);
            if let Ok(password) = std::env::var("PGPASSWORD") {
                c.password(password);
            }
            if let Some(port) = var("PGPORT") {
                c.port(port.parse().map_err(|_| "FATAL: PGPORT must be a port.".to_owned())?);
            }
            c
        }
        // The text may hold a password, so the error does not repeat it
        None => needed("DATABASE_URL")?.parse().map_err(|_| "FATAL: DATABASE_URL is not valid.".to_owned())?,
    };
    config.connect_timeout(std::time::Duration::from_secs(4)).application_name("dainas-services");
    // The same as `STILL_THERE` in apps/api/src/database/database.service.ts: the database notices when this program is gone
    if config.get_options().is_none() {
        config.options("-c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3");
    }
    Ok(config)
}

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
            database: database()?,
        })
    }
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

//! The key of the server, in the form that apps/api/src/common/server-key.ts writes and reads.

use crate::error::{fail, internal, Result};
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::http::StatusCode;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub struct Sealer {
    id: String,
    cipher: Aes256Gcm,
}

impl Sealer {
    fn new(key: &[u8]) -> Self {
        let digest = Sha256::new().chain_update(b"dainas-server-key-id").chain_update(key).finalize();
        let id = digest.iter().take(8).fold(String::new(), |id, b| id + &format!("{b:02x}"));
        let mut seal = [0u8; 32];
        // Only fails for lengths that are not asked for here
        hkdf::Hkdf::<Sha256>::new(Some(b""), key).expand(b"dainas:seal", &mut seal).expect("32 bytes");
        Self { id, cipher: Aes256Gcm::new(&seal.into()) }
    }

    /// `purpose` names what it is and whose it is. A value copied to another place cannot be opened there.
    pub fn seal(&self, purpose: &str, text: &str) -> Result<String> {
        let iv = Aes256Gcm::generate_nonce(&mut OsRng);
        let body = self.cipher.encrypt(&iv, Payload { msg: text.as_bytes(), aad: purpose.as_bytes() }).map_err(|_| internal("A secret could not be encrypted."))?;
        Ok(format!("v1.{}.{}", URL_SAFE_NO_PAD.encode(iv), URL_SAFE_NO_PAD.encode(body)))
    }

    /// For what comes from outside: nothing if it was not sealed here for this purpose.
    pub fn read(&self, purpose: &str, sealed: &str) -> Option<String> {
        let plain = || -> Option<String> {
            let mut parts = sealed.split('.');
            let (version, iv, body) = (parts.next()?, parts.next()?, parts.next()?);
            let iv: [u8; 12] = URL_SAFE_NO_PAD.decode(iv).ok()?.try_into().ok()?;
            let body = URL_SAFE_NO_PAD.decode(body).ok()?;
            if version != "v1" {
                return None;
            }
            String::from_utf8(self.cipher.decrypt(Nonce::from_slice(&iv), Payload { msg: &body, aad: purpose.as_bytes() }).ok()?).ok()
        };
        plain()
    }

    pub fn open(&self, purpose: &str, sealed: &str) -> Result<String> {
        self.read(purpose, sealed).ok_or_else(|| internal("A stored secret cannot be opened."))
    }
}

/// Reads the key again when the database names another one: after a restore, or after a lost key was given up.
pub struct ServerKey {
    file: PathBuf,
    current: Mutex<Option<Arc<Sealer>>>,
}

impl ServerKey {
    pub fn new(data_dir: &std::path::Path) -> Self {
        Self { file: data_dir.join("server-key"), current: Mutex::new(None) }
    }

    pub async fn sealer(&self, database_key_id: &str) -> Result<Arc<Sealer>> {
        if let Some(sealer) = self.current.lock().expect("key").as_ref().filter(|s| s.id == database_key_id) {
            return Ok(sealer.clone());
        }
        let text = tokio::fs::read_to_string(&self.file).await.map_err(|err| internal(format!("The server key cannot be read: {err}")))?;
        let key = parse(text.trim_end()).ok_or_else(|| internal("The server key is damaged."))?;
        let sealer = Arc::new(Sealer::new(&key));
        if sealer.id != database_key_id {
            return Err(fail(StatusCode::SERVICE_UNAVAILABLE, "RESTART_NEEDED", "The server key was replaced. The server has to be started again first."));
        }
        *self.current.lock().expect("key") = Some(sealer.clone());
        Ok(sealer)
    }
}

fn parse(text: &str) -> Option<Vec<u8>> {
    if text.len() != 64 || !text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    (0..32).map(|i| u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

    #[test]
    fn opens_what_the_api_has_sealed() {
        let sealer = Sealer::new(&parse(KEY).unwrap());
        // Made with server-key.ts from the same key
        assert_eq!(sealer.id, "ead46177390e4107");
        assert_eq!(sealer.open("mailbox:1", "v1.BQUFBQUFBQUFBQUF.5a7hMDu45n33kc-Ew6nzBLwwezqXARnSSSg").unwrap(), "pässwörd");
    }

    #[test]
    fn a_value_opens_only_where_it_belongs() {
        let sealer = Sealer::new(&parse(KEY).unwrap());
        let sealed = sealer.seal("mailbox:1", "secret").unwrap();
        assert_ne!(sealed, sealer.seal("mailbox:1", "secret").unwrap());
        assert_eq!(sealer.open("mailbox:1", &sealed).unwrap(), "secret");
        assert!(sealer.open("mailbox:2", &sealed).is_err());
        assert!(Sealer::new(&[7; 32]).open("mailbox:1", &sealed).is_err());
        assert!(sealer.open("mailbox:1", "v1.x").is_err());
        assert!(sealer.open("mailbox:1", "").is_err());
    }

    #[test]
    fn refuses_a_damaged_key() {
        assert!(parse(&KEY[1..]).is_none());
        assert!(parse(&KEY.to_uppercase()).is_none());
    }
}

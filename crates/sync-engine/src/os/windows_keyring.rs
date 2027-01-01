//! The Credential Manager. Programs of the same person can read it, as with the keyrings of Linux.

use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
    CRED_TYPE_GENERIC,
};

fn wide(text: &str) -> Vec<u16> {
    std::ffi::OsStr::new(text)
        .encode_wide()
        .filter(|c| *c != 0)
        .chain([0])
        .collect()
}

/// The address belongs to it: whoever changes the notes in the folder must not get the key sent somewhere else.
fn target(folder: &str, server: &str) -> Vec<u16> {
    wide(&format!("6DAiNAS Cloud: {folder} | {server}"))
}

/// False: Windows did not take it.
pub fn store(folder: &str, server: &str, token: &str) -> bool {
    let (mut target, mut person) = (target(folder, server), wide("6dainas-sync"));
    let mut secret = token.as_bytes().to_vec();
    // SAFETY: a plain structure for which zero is valid. All it points to lives until the call is over
    unsafe {
        let mut c: CREDENTIALW = std::mem::zeroed();
        c.Type = CRED_TYPE_GENERIC;
        c.TargetName = target.as_mut_ptr();
        c.UserName = person.as_mut_ptr();
        c.CredentialBlobSize = secret.len() as u32;
        c.CredentialBlob = secret.as_mut_ptr();
        // On this computer only: a key belongs to one device
        c.Persist = CRED_PERSIST_LOCAL_MACHINE;
        CredWriteW(&c, 0) != 0
    }
}

pub fn find(folder: &str, server: &str) -> Option<String> {
    let mut found: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: the name ends with a zero. What Windows gives is copied before it is freed
    let secret = unsafe {
        if CredReadW(
            target(folder, server).as_ptr(),
            CRED_TYPE_GENERIC,
            0,
            &mut found,
        ) == 0
        {
            return None;
        }
        let c = &*found;
        let secret = if c.CredentialBlob.is_null() {
            Vec::new()
        } else {
            std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec()
        };
        CredFree(found.cast());
        secret
    };
    String::from_utf8(secret).ok().filter(|t| !t.is_empty())
}

pub fn forget(folder: &str, server: &str) {
    // SAFETY: the name ends with a zero
    unsafe { CredDeleteW(target(folder, server).as_ptr(), CRED_TYPE_GENERIC, 0) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_belongs_to_one_folder_and_one_server() {
        let folder = format!("C:\\test {}", uuid::Uuid::new_v4());
        assert_eq!(find(&folder, "https://a"), None);
        assert!(store(&folder, "https://a", "secret"));
        assert!(store(&folder, "https://a", "newer"));
        assert_eq!(find(&folder, "https://a").as_deref(), Some("newer"));
        assert_eq!(find(&folder, "https://b"), None);
        forget(&folder, "https://a");
        assert_eq!(find(&folder, "https://a"), None);
    }
}

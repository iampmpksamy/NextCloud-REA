//! Starting with the sign-in to the computer: a line in the registry of this person.

use std::path::Path;
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ,
    RRF_RT_REG_BINARY, RRF_RT_REG_SZ,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Here Windows notes what people have turned off in its settings or in the task manager.
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const NAME: &str = "6DAiNAS Cloud";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn value(key: &str, name: &str, kind: u32) -> Option<Vec<u8>> {
    let mut found = vec![0u8; 4096];
    let mut size = found.len() as u32;
    // SAFETY: the texts end with a zero, and no more than `size` bytes are written
    let done = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            kind,
            std::ptr::null_mut(),
            found.as_mut_ptr().cast(),
            &mut size,
        )
    };
    found.truncate(size as usize);
    (done == ERROR_SUCCESS).then_some(found)
}

pub fn starts_alone() -> bool {
    is_on(NAME)
}

fn is_on(name: &str) -> bool {
    value(RUN, name, RRF_RT_REG_SZ).is_some()
        // An odd first number: turned off
        && value(APPROVED, name, RRF_RT_REG_BINARY)
            .is_none_or(|v| v.first().is_none_or(|b| b % 2 == 0))
}

pub fn start_alone(on: bool) -> Result<(), String> {
    let program = std::env::current_exe().map_err(|e| e.to_string())?;
    turn(NAME, on, &program)
}

fn turn(name: &str, on: bool, program: &Path) -> Result<(), String> {
    if on {
        let program = program
            .to_str()
            .ok_or("It is not known where this program lies.")?;
        let line = wide(&format!("\"{program}\" --background"));
        // SAFETY: the texts end with a zero, and the size is that of `line` in bytes
        told(unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                wide(RUN).as_ptr(),
                wide(name).as_ptr(),
                REG_SZ,
                line.as_ptr().cast(),
                (line.len() * 2) as u32,
            )
        })?;
    } else {
        forget(RUN, name)?;
    }
    // Whoever turns it on here wants it, also if it was turned off in Windows once
    forget(APPROVED, name)
}

fn forget(key: &str, name: &str) -> Result<(), String> {
    // SAFETY: the texts end with a zero
    match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr()) }
    {
        ERROR_FILE_NOT_FOUND => Ok(()),
        code => told(code),
    }
}

fn told(code: u32) -> Result<(), String> {
    if code == ERROR_SUCCESS {
        return Ok(());
    }
    let why = std::io::Error::from_raw_os_error(code as i32);
    Err(format!("That cannot be changed: {why}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::REG_BINARY;

    #[test]
    fn it_can_be_turned_on_and_off_and_windows_may_say_no() {
        let name = format!("dainas-test-{}", uuid::Uuid::new_v4());
        let program = Path::new(r"C:\a b\x.exe");
        assert!(!is_on(&name));
        turn(&name, true, program).unwrap();
        assert!(is_on(&name));
        let line = value(RUN, &name, RRF_RT_REG_SZ).unwrap();
        let wanted: Vec<u8> = wide("\"C:\\a b\\x.exe\" --background")
            .iter()
            .flat_map(|c| c.to_le_bytes())
            .collect();
        assert_eq!(line, wanted);
        let off = [3u8; 12];
        // SAFETY: as in `turn`
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                wide(APPROVED).as_ptr(),
                wide(&name).as_ptr(),
                REG_BINARY,
                off.as_ptr().cast(),
                12,
            )
        };
        assert!(!is_on(&name));
        turn(&name, true, program).unwrap();
        assert!(is_on(&name));
        turn(&name, false, program).unwrap();
        assert!(!is_on(&name));
        turn(&name, false, program).unwrap();
    }
}

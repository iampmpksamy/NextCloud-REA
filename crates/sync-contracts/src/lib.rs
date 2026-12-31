//! Rules for names that the server and all sync programs share (ADR-024).
//! The server has the same ones in TypeScript; both run the examples in `name-cases.json`.

use unicode_normalization::UnicodeNormalization;

/// The longest name on the server and on all systems, in bytes.
pub const LONGEST_NAME: usize = 255;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum System {
    Linux,
    Windows,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NameError {
    Empty,
    TooLong,
    Reserved,
    Forbidden(char),
}

impl std::fmt::Display for NameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NameError::Empty => write!(f, "it has no name"),
            NameError::TooLong => write!(f, "its name is longer than {LONGEST_NAME} bytes"),
            NameError::Reserved => write!(f, "its name is reserved"),
            NameError::Forbidden(c) => write!(f, "its name contains {}", c.escape_debug()),
        }
    }
}

/// Names with the same key are one name on Windows, so they cannot lie side by side on the server.
pub fn name_key(name: &str) -> String {
    let lower = name.to_lowercase();
    let short = lower.trim_end_matches(['.', ' ']);
    if short.is_empty() {
        lower
    } else {
        short.to_string()
    }
}

/// The name as the server stores it, or why it cannot store it. Also the check of a name that came from the server:
/// it must never lead out of its folder.
pub fn server_name(name: &str) -> Result<String, NameError> {
    let name: String = name.nfc().collect();
    if name.is_empty() {
        return Err(NameError::Empty);
    }
    if name.len() > LONGEST_NAME {
        return Err(NameError::TooLong);
    }
    if name == "." || name == ".." {
        return Err(NameError::Reserved);
    }
    match name
        .chars()
        .find(|c| matches!(c, '/' | '\\' | '\0'..='\u{1f}' | '\u{7f}'))
    {
        Some(c) => Err(NameError::Forbidden(c)),
        None => Ok(name),
    }
}

/// Names that Windows keeps for devices, also with an ending.
fn is_device(stem: &str) -> bool {
    let stem = stem.to_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    let mut chars = stem.chars();
    let port: String = chars.by_ref().take(3).collect();
    matches!(port.as_str(), "COM" | "LPT")
        && matches!(chars.next(), Some('1'..='9' | '¹' | '²' | '³'))
        && chars.next().is_none()
}

/// How a name from the server is written on this system. The journal remembers the real one.
pub fn local_name(name: &str, system: System) -> String {
    if system == System::Linux {
        return name.to_string();
    }
    let mut out: String = name
        .chars()
        .map(|c| {
            if matches!(
                c,
                ':' | '*' | '?' | '"' | '<' | '>' | '|' | '/' | '\\' | '\0'..='\u{1f}'
            ) {
                '_'
            } else {
                c
            }
        })
        .collect();
    if out.ends_with(['.', ' ']) {
        out.pop();
        out.push('_');
    }
    let stem = out.split('.').next().unwrap_or("").to_string();
    if is_device(stem.trim_end()) {
        out.insert(stem.len(), '_');
    }
    out
}

/// Splits off a short ending such as `.txt`.
fn split_ending(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 32 => name.split_at(at),
        _ => (name, ""),
    }
}

/// Puts something between a name and its ending, and shortens the name if it gets too long.
fn with_note(name: &str, note: &str) -> String {
    let (stem, ending) = split_ending(name);
    let room = LONGEST_NAME.saturating_sub(note.len() + ending.len());
    let mut cut = stem.len().min(room);
    while !stem.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}{note}{ending}", &stem[..cut])
}

/// Windows cannot write every name of the server, and two of them may become one there. Then the second gets a number.
pub fn numbered_name(name: &str, n: u32) -> String {
    with_note(name, &format!(" ({n})"))
}

/// The name for the second version when two people changed the same file.
/// `n`: 1 for the first try, more if that name is taken as well.
pub fn conflict_name(name: &str, device: &str, day_and_time: &str, n: u32) -> String {
    let device: String = device
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' '))
        .take(24)
        .collect();
    let device = match device.trim() {
        "" => "device",
        d => d,
    };
    let more = if n > 1 {
        format!(" {n}")
    } else {
        String::new()
    };
    with_note(
        name,
        &format!(" (conflicted copy {device} {day_and_time}{more})"),
    )
}

/// The name of the first version and the device, if this is the name of a second one.
pub fn split_conflict_name(name: &str) -> Option<(String, String)> {
    let (stem, ending) = split_ending(name);
    let (first, note) = stem.rsplit_once(" (conflicted copy ")?;
    let note = note.strip_suffix(')')?;
    // The day, the time, and perhaps a number behind the device
    let is_number = |t: &str, n: usize| t.len() == n && t.bytes().all(|b| b.is_ascii_digit());
    let is_day = |t: &str| {
        let parts: Vec<&str> = t.split('-').collect();
        parts.len() == 3 && parts.iter().zip([4, 2, 2]).all(|(p, n)| is_number(p, n))
    };
    let words: Vec<&str> = note.split(' ').collect();
    let at = words
        .windows(2)
        .rposition(|w| is_day(w[0]) && is_number(w[1], 6))?;
    let rest = &words[at + 2..];
    let ends = rest.is_empty()
        || (rest.len() == 1 && is_number(rest[0], rest[0].len()) && !rest[0].is_empty());
    (at > 0 && ends && !first.is_empty())
        .then(|| (format!("{first}{ending}"), words[..at].join(" ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_versions_are_recognised() {
        for (name, device, n) in [
            ("a.txt", "my laptop", 1),
            ("b", "x", 3),
            ("c (1).tar.gz", "y-1", 1),
        ] {
            let second = conflict_name(name, device, "2026-12-28 101500", n);
            assert_eq!(
                split_conflict_name(&second),
                Some((name.into(), device.into()))
            );
        }
        // The same ones as in the server
        let all: serde_json::Value =
            serde_json::from_str(include_str!("../name-cases.json")).unwrap();
        for case in all["secondVersion"].as_array().unwrap() {
            let name = case[0].as_str().unwrap();
            let parts = case[1].as_array().map(|p| {
                let text = |n: usize| p[n].as_str().unwrap().to_string();
                (text(0), text(1))
            });
            assert_eq!(split_conflict_name(name), parts, "{name}");
        }
    }

    fn cases(kind: &str) -> Vec<(String, String)> {
        let all: serde_json::Value =
            serde_json::from_str(include_str!("../name-cases.json")).unwrap();
        all[kind]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                (
                    p[0].as_str().unwrap().to_string(),
                    p[1].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }

    #[test]
    fn compares_names_as_the_server_does() {
        for (a, b) in cases("sameKey") {
            assert_eq!(name_key(&a), name_key(&b), "{a} | {b}");
        }
        for (a, b) in cases("otherKey") {
            assert_ne!(name_key(&a), name_key(&b), "{a} | {b}");
        }
    }

    #[test]
    fn finds_a_name_that_windows_can_write() {
        for (name, here) in cases("onWindows") {
            assert_eq!(local_name(&name, System::Windows), here, "{name}");
            assert_eq!(local_name(&name, System::Linux), name);
        }
    }

    #[test]
    fn refuses_names_that_lead_somewhere_else() {
        for bad in ["", ".", "..", "a/b", "a\\b", "a\0b", "new\nline"] {
            assert!(server_name(bad).is_err(), "{bad:?}");
        }
        assert_eq!(
            server_name(&"ä".repeat(128)),
            Err(NameError::TooLong),
            "256 bytes"
        );
        assert_eq!(server_name("u\u{308}bung").unwrap(), "übung");
    }

    #[test]
    fn names_the_second_version() {
        assert_eq!(
            conflict_name("budget.xlsx", "Laptop-01", "2026-11-28 103000", 1),
            "budget (conflicted copy Laptop-01 2026-11-28 103000).xlsx"
        );
        assert_eq!(
            conflict_name("README", "Linux/Box", "2026-11-28", 2),
            "README (conflicted copy LinuxBox 2026-11-28 2)"
        );
        assert_eq!(
            conflict_name(".profile", "/", "x", 1),
            ".profile (conflicted copy device x)"
        );
        let long = conflict_name(&format!("{}.txt", "அ".repeat(80)), "d", "x", 1);
        assert!(long.len() <= LONGEST_NAME && long.ends_with(".txt"));
    }
}

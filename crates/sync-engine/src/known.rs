//! What is known about a file whose content is on the server only. Windows keeps it with the file.

/// In the journal: whether new files are to come only when somebody opens them.
pub const WISH: &str = "on_demand";
/// In the journal: whether this folder may have such files. Empty: no.
pub const STATE: &str = "cloud";
pub const ON: &str = "on";
/// They are all here again, and Windows is to forget about this folder.
pub const ENDS: &str = "ends";

/// So that files of other programs are not taken for ours.
const MARK: &str = "6dainas";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Known {
    pub id: String,
    pub sha256: String,
    pub size: u64,
}

impl Known {
    pub fn text(&self) -> String {
        format!("{MARK}\n{}\n{}\n{}", self.id, self.sha256, self.size)
    }

    pub fn read(bytes: &[u8]) -> Option<Known> {
        let mut lines = std::str::from_utf8(bytes).ok()?.split('\n');
        (lines.next()? == MARK).then_some(())?;
        let (id, sha256) = (lines.next()?.to_string(), lines.next()?.to_string());
        let size = lines.next()?.parse().ok()?;
        lines.next().is_none().then_some(Known { id, sha256, size })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_read_as_it_was_written_and_nothing_else_is() {
        let k = Known {
            id: "a-b".into(),
            sha256: "00ff".into(),
            size: 7,
        };
        assert_eq!(Known::read(k.text().as_bytes()), Some(k.clone()));
        for other in ["", "6dainas", "other\na\nb\n7", "6dainas\na\nb\nx"] {
            assert_eq!(Known::read(other.as_bytes()), None);
        }
        assert_eq!(Known::read(format!("{}\nmore", k.text()).as_bytes()), None);
    }
}

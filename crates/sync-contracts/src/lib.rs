//! 6DAiNAS Cloud synchronization contracts (Milestone 01 foundation).
//! Full Tauri 2 + filesystem watcher + SQLite runtime arrives in Milestone 04.

/// SQLite DDL for the desktop synchronization journal (ADR-006).
pub const SYNC_JOURNAL_SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sync_accounts (
    account_id TEXT PRIMARY KEY,
    server_origin TEXT NOT NULL,
    login_name TEXT NOT NULL,
    local_root_path TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_journal (
    entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES sync_accounts(account_id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    is_directory INTEGER NOT NULL CHECK (is_directory IN (0, 1)),
    remote_file_id TEXT,
    etag TEXT,
    content_sha256 TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    mtime_unix_ms INTEGER NOT NULL DEFAULT 0,
    permissions TEXT NOT NULL DEFAULT '',
    sync_state TEXT NOT NULL CHECK (sync_state IN ('synced', 'pending_upload', 'pending_download', 'conflict', 'excluded')),
    updated_at_ms INTEGER NOT NULL,
    UNIQUE(account_id, relative_path)
);

CREATE INDEX IF NOT EXISTS idx_sync_journal_state ON sync_journal(account_id, sync_state);
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncState {
    Synced,
    PendingUpload,
    PendingDownload,
    Conflict,
    Excluded,
}

impl SyncState {
    pub fn as_str(&self) -> &'static str {
        match self {
            SyncState::Synced => "synced",
            SyncState::PendingUpload => "pending_upload",
            SyncState::PendingDownload => "pending_download",
            SyncState::Conflict => "conflict",
            SyncState::Excluded => "excluded",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncJournalEntry {
    pub account_id: String,
    pub relative_path: String,
    pub is_directory: bool,
    pub remote_file_id: Option<String>,
    pub etag: Option<String>,
    pub content_sha256: Option<String>,
    pub size_bytes: u64,
    pub mtime_unix_ms: i64,
    pub permissions: String,
    pub sync_state: SyncState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathValidationError {
    Empty,
    TraversalAttempt,
    NullByte,
    WindowsReservedName(String),
    TrailingDotOrSpace,
}

const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Validates and normalizes a WebDAV/sync relative path across Windows and Linux clients.
pub fn normalize_sync_relative_path(raw: &str) -> Result<String, PathValidationError> {
    if raw.contains('\0') {
        return Err(PathValidationError::NullByte);
    }

    let replaced = raw.replace('\\', "/");
    let trimmed = replaced.trim_matches('/');
    if trimmed.is_empty() {
        return Err(PathValidationError::Empty);
    }

    let mut segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(PathValidationError::TraversalAttempt);
        }
        if seg.ends_with('.') || seg.ends_with(' ') {
            return Err(PathValidationError::TrailingDotOrSpace);
        }
        let stem = seg.split('.').next().unwrap_or(seg).to_ascii_uppercase();
        if WINDOWS_RESERVED.contains(&stem.as_str()) {
            return Err(PathValidationError::WindowsReservedName(seg.to_string()));
        }
        segments.push(seg);
    }

    if segments.is_empty() {
        return Err(PathValidationError::Empty);
    }
    Ok(segments.join("/"))
}

/// Generates a non-destructive conflict filename preserving extension and device label.
pub fn build_conflict_filename(original_name: &str, device_label: &str, utc_stamp: &str) -> String {
    let clean_device: String = device_label
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let device = if clean_device.is_empty() {
        "device"
    } else {
        clean_device.as_str()
    };

    if let Some(dot_idx) = original_name.rfind('.') {
        if dot_idx > 0 {
            let (stem, ext) = original_name.split_at(dot_idx);
            return format!("{stem} (conflicted copy {device} {utc_stamp}){ext}");
        }
    }
    format!("{original_name} (conflicted copy {device} {utc_stamp})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_cross_platform_paths() {
        assert_eq!(
            normalize_sync_relative_path("/Documents\\Invoices/2026/inv.pdf").unwrap(),
            "Documents/Invoices/2026/inv.pdf"
        );
    }

    #[test]
    fn rejects_traversal_and_windows_reserved_names() {
        assert_eq!(
            normalize_sync_relative_path("../etc/passwd"),
            Err(PathValidationError::TraversalAttempt)
        );
        assert_eq!(
            normalize_sync_relative_path("folder/CON.txt"),
            Err(PathValidationError::WindowsReservedName("CON.txt".to_string()))
        );
        assert_eq!(
            normalize_sync_relative_path("folder/bad."),
            Err(PathValidationError::TrailingDotOrSpace)
        );
    }

    #[test]
    fn builds_non_destructive_conflict_names() {
        assert_eq!(
            build_conflict_filename("budget.xlsx", "Laptop-01", "2026-11-28 103000"),
            "budget (conflicted copy Laptop-01 2026-11-28 103000).xlsx"
        );
        assert_eq!(
            build_conflict_filename("README", "Linux/Box", "2026-11-28"),
            "README (conflicted copy LinuxBox 2026-11-28)"
        );
    }

    #[test]
    fn schema_contains_journal_table() {
        assert!(SYNC_JOURNAL_SCHEMA_SQL.contains("CREATE TABLE IF NOT EXISTS sync_journal"));
        assert!(SYNC_JOURNAL_SCHEMA_SQL.contains("PRAGMA journal_mode = WAL;"));
    }
}

//! Messages about what others did: the same that the bell in the browser shows.

use crate::Core;
use dainas_sync_engine::api::{Api, Error, Notice};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Weak};
use std::time::Duration;

/// What was there when this program asked last, for each account. So nothing is told twice, also after a restart.
pub type Seen = BTreeMap<String, Vec<String>>;

/// Asks now and then, as long as the program runs.
pub fn listen(core: &Arc<Core>, every: Duration) {
    let core = Arc::downgrade(core);
    std::thread::spawn(move || {
        let mut lines = HashMap::new();
        loop {
            match Weak::upgrade(&core) {
                Some(core) => ask(&core, &mut lines),
                None => return,
            }
            std::thread::sleep(every);
        }
    });
}

fn ask(core: &Core, lines: &mut HashMap<String, Api>) {
    let mut accounts: HashMap<String, _> = HashMap::new();
    for folder in core.all() {
        let about = folder.about();
        if folder.is_connected() && !about.user_id.is_empty() {
            accounts
                .entry(format!("{} {}", about.server, about.user_id))
                .or_insert((folder, about.server));
        }
    }
    lines.retain(|account, _| accounts.contains_key(account));
    for (account, (folder, server)) in accounts {
        if !lines.contains_key(&account) {
            // The keyring is asked once, and not every minute
            let Some(key) = folder.key(&server) else {
                continue;
            };
            lines.insert(account.clone(), Api::new(&server, Some(key)));
        }
        match lines[&account].notices() {
            Ok(all) => tell(core, &account, &all),
            Err(Error::SignedOut) => {
                lines.remove(&account);
            }
            Err(_) => {} // The next time
        }
    }
}

fn tell(core: &Core, account: &str, all: &[Notice]) {
    // Somebody who is added once more has a new notice with the old ID
    let mark = |n: &Notice| format!("{} {}", n.id, n.created_at);
    let marks: Vec<String> = all.iter().map(mark).collect();
    let before = core.settings.get().seen.get(account).cloned();
    if before.as_ref() == Some(&marks) {
        return;
    }
    let saved = core.settings.change(|s| {
        s.seen.insert(account.into(), marks);
    });
    // What was there before this program came is under the bell. And rather nothing than the same every minute
    let (Some(before), Ok(())) = (before, saved) else {
        return;
    };
    // The server names the newest hundred. If one of them goes, an old one comes back at the end
    let oldest = before.iter().filter_map(|m| m.split(' ').nth(1)).min();
    let new: Vec<(String, String)> = all
        .iter()
        .filter(|n| !n.read && !before.contains(&mark(n)))
        .filter(|n| oldest.is_none_or(|o| n.created_at.as_str() >= o))
        .filter_map(words)
        .collect();
    match &new[..] {
        [] => {}
        [(title, text)] => core.desktop.notify(title, text),
        more => core.desktop.notify(
            &format!("{} new messages", more.len()),
            "Look under the bell in the web app.",
        ),
    }
}

/// Others choose these names. In a message they are one short line.
fn plain(name: &Value, instead: &str) -> String {
    let clean: String = name
        .as_str()
        .unwrap_or("")
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(80)
        .collect();
    match clean.trim() {
        "" => instead.into(),
        name => name.into(),
    }
}

fn words(n: &Notice) -> Option<(String, String)> {
    let by = plain(&n.more["by"], "Somebody");
    let item = plain(&n.more["item"]["name"], "something");
    Some(match n.more["kind"].as_str()? {
        "share" if n.more["item"]["kind"] == "folder" => (
            format!("{by} shared “{item}” with you"),
            "To have it on this computer: Accounts, Add folder or account.".into(),
        ),
        "share" => (
            format!("{by} shared “{item}” with you"),
            "It is in the web app, under Shared.".into(),
        ),
        "workspace" => (
            format!(
                "{by} added you to {}",
                plain(&n.more["workspace"]["name"], "a workspace")
            ),
            "To have it on this computer: Accounts, Add folder or account.".into(),
        ),
        "lock" => (
            format!("{by} ended your lock on “{item}”"),
            "Others can change it now.".into(),
        ),
        "backup" => (
            plain(&n.more["title"], "A message about the backup"),
            "More in the web app: Administration, Backup.".into(),
        ),
        _ => return None, // From a newer server
    })
}

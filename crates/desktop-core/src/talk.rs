//! For tests: does what the window asks for, one line of JSON for each call. `{"n":1,"name":"state","args":{}}`

use dainas_desktop_core::{Core, Desktop};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::BufRead;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Keys lie in a file here, so that a test can start the program again.
struct Test {
    keys: Option<PathBuf>,
}

static OUT: Mutex<()> = Mutex::new(());
fn say(v: Value) {
    let _one = OUT.lock();
    println!("{v}");
}

impl Test {
    fn all(&self) -> HashMap<String, String> {
        let bytes = self.keys.as_ref().and_then(|f| std::fs::read(f).ok());
        bytes
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    fn write(&self, all: &HashMap<String, String>) -> bool {
        let Some(file) = &self.keys else { return false };
        std::fs::write(file, serde_json::to_vec(all).unwrap()).is_ok()
    }
}

impl Desktop for Test {
    fn open(&self, what: &str) -> Result<(), String> {
        say(json!({ "opened": what }));
        Ok(())
    }
    fn notify(&self, title: &str, text: &str) {
        say(json!({ "told": title, "text": text }));
    }
    fn changed(&self) {
        say(json!({ "changed": true }));
    }
    fn keep_key(&self, folder: &str, server: &str, key: &str) -> bool {
        // A keyring that asks for its password first, until somebody has typed it
        if let Some(question) = std::env::var_os("KEYRING_ASKS").map(PathBuf::from) {
            while question.exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
        let mut all = self.all();
        all.insert(format!("{folder} {server}"), key.into());
        self.write(&all)
    }
    fn find_key(&self, folder: &str, server: &str) -> Option<String> {
        self.all().remove(&format!("{folder} {server}"))
    }
    fn forget_key(&self, folder: &str, server: &str) {
        let mut all = self.all();
        all.remove(&format!("{folder} {server}"));
        self.write(&all);
    }
}

fn main() {
    let config = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("the folder for the settings"),
    );
    let keys = std::env::var_os("NO_KEYRING").is_none();
    let test = Test {
        keys: keys.then(|| config.join("keys.json")),
    };
    std::fs::create_dir_all(&config).unwrap();
    let core = Core::new(
        &config,
        Arc::new(test),
        std::env::var_os("METERED").is_some(),
    );
    let every = std::env::var("ASK_EVERY_MS")
        .ok()
        .and_then(|t| t.parse().ok());
    if let Some(ms) = every {
        core.listen(std::time::Duration::from_millis(ms));
    }
    #[cfg(unix)]
    if let Some(at) = std::env::var_os("BESIDE") {
        core.listen_beside(Some(&PathBuf::from(at))).unwrap();
    }
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let core = core.clone();
        std::thread::spawn(move || {
            let call: Value = serde_json::from_str(&line).unwrap();
            let name = call["name"].as_str().unwrap_or("");
            if name == "metered" {
                core.metered(call["args"]["is"] == true);
                return say(json!({ "n": call["n"], "ok": null }));
            }
            match core.call(name, call["args"].clone()) {
                Ok(v) => say(json!({ "n": call["n"], "ok": v })),
                Err(e) => say(json!({ "n": call["n"], "error": e })),
            }
        });
    }
    core.end();
}

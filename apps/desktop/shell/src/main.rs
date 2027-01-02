//! The window and the tray. What they show and do is decided in `dainas-desktop-core`.
// On Windows a window for text would open beside it otherwise
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg_attr(unix, path = "linux.rs")]
#[cfg_attr(windows, path = "windows.rs")]
mod system;

use dainas_desktop_core::{Core, Desktop};
use dainas_sync_engine::keyring;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

const NAME: &str = "6DAiNAS Cloud";
const ID: &str = "com.sixdainas.cloud";

struct Shell {
    app: OnceLock<AppHandle>,
    /// One redrawing of the tray at a time is enough.
    asked: AtomicBool,
}

impl Desktop for Shell {
    fn open(&self, what: &str) -> Result<(), String> {
        system::open(what)
    }

    fn notify(&self, title: &str, text: &str) {
        let (title, text) = (title.to_string(), text.to_string());
        // A desktop that does not answer must not hold up the files
        std::thread::spawn(move || system::notify(&title, &text));
    }

    fn changed(&self) {
        let Some(app) = self.app.get() else { return };
        let _ = app.emit("changed", ());
        if self.asked.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            let all = app.state::<All>();
            all.shell.asked.store(false, Ordering::SeqCst);
            system::offer_in_file_manager(&all.folders());
            let state = all.core().and_then(|c| c.call("state", Value::Null));
            if let Ok(state) = state {
                draw_tray(&all, &state);
            }
        });
    }

    fn keep_key(&self, folder: &str, server: &str, key: &str) -> bool {
        keyring::store(folder, server, key)
    }
    fn find_key(&self, folder: &str, server: &str) -> Option<String> {
        keyring::find(folder, server)
    }
    fn forget_key(&self, folder: &str, server: &str) {
        keyring::forget(folder, server);
    }
}

/// What the icon in the bar says, and what its menu offers.
#[derive(Clone)]
struct Bar {
    words: String,
    connected: bool,
    paused: bool,
}

impl Bar {
    /// Key, words, and whether it can be chosen. An empty line in between: `None`.
    fn menu(&self) -> [Option<(&'static str, &str, bool)>; 8] {
        let pause = if self.paused {
            "Go on"
        } else {
            "Pause for 1 hour"
        };
        [
            Some(("", &self.words, false)),
            None,
            Some(("folder", "Open folder", self.connected)),
            Some(("open", "Open 6DAiNAS Cloud", true)),
            Some(("pause", pause, self.connected)),
            Some(("settings", "Settings", true)),
            None,
            Some(("quit", "Quit", true)),
        ]
    }
}

struct All {
    shell: Arc<Shell>,
    core: OnceLock<Arc<Core>>,
    tray: Mutex<Option<system::Tray>>,
    ends: AtomicBool,
}

impl All {
    fn core(&self) -> Result<Arc<Core>, String> {
        self.core
            .get()
            .cloned()
            .ok_or_else(|| "The program is still starting.".into())
    }

    fn folders(&self) -> Vec<Value> {
        self.core()
            .and_then(|c| c.call("state", Value::Null))
            .ok()
            .and_then(|s| s["folders"].as_array().cloned())
            .unwrap_or_default()
    }
}

/// In words, for all folders together: what needs a person comes first.
fn summary(state: &Value) -> (String, bool) {
    let folders = state["folders"].as_array().cloned().unwrap_or_default();
    let has = |what: &str| folders.iter().any(|f| f["state"] == what);
    let problems: usize = folders
        .iter()
        .map(|f| f["problems"].as_array().map_or(0, Vec::len))
        .sum();
    let paused = !folders.is_empty()
        && folders.iter().all(|f| {
            ["paused", "stopped", "signedOut", "new"].contains(&f["state"].as_str().unwrap_or(""))
        })
        && has("paused");
    let words = if folders.is_empty() {
        "Not connected yet".into()
    } else if has("signedOut") {
        "Signed out. Open the window".into()
    } else if has("stopped") {
        "Stopped. Open the window".into()
    } else if paused {
        "Paused".into()
    } else if has("working") {
        "Syncing".into()
    } else if has("offline") {
        "Waiting for the server".into()
    } else if problems == 1 {
        "1 item needs you".into()
    } else if problems > 1 {
        format!("{problems} items need you")
    } else if has("new") {
        "Choose your folders".into()
    } else if folders.iter().any(|f| f["later"].as_u64().unwrap_or(0) > 0) {
        "Large files wait for Wi-Fi or cable".into()
    } else {
        "Up to date".into()
    };
    (words, paused)
}

fn draw_tray(all: &All, state: &Value) {
    let (words, paused) = summary(state);
    let connected = state["folders"].as_array().is_some_and(|f| !f.is_empty());
    let tray = all.tray.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(t) = tray.as_ref() {
        t.show(&Bar {
            words,
            connected,
            paused,
        });
    }
}

#[tauri::command]
async fn call(app: AppHandle, name: String, args: Value) -> Result<Value, String> {
    let core = app.state::<All>().core()?;
    tauri::async_runtime::spawn_blocking(move || core.call(&name, args))
        .await
        .map_err(|_| "The program made a mistake. Try again.".to_string())?
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    let (tell, hear) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Choose a folder")
        .pick_folder(move |f| {
            let _ = tell.send(f);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || hear.recv().ok().flatten())
        .await
        .ok()
        .flatten()?;
    picked.into_path().ok()?.to_str().map(str::to_string)
}

/// To the clipboard.
#[tauri::command]
fn copy(app: AppHandle, text: String) -> Result<(), String> {
    system::copy(&app, text)
}

/// What kind of desktop this is, as far as it matters for people.
#[tauri::command]
fn desktop() -> Value {
    system::desktop()
}

#[tauri::command]
fn quit(app: AppHandle) {
    end(&app);
}

fn show(app: &AppHandle, page: Option<&str>) {
    let window = match app.get_webview_window("main") {
        Some(w) => w,
        None => {
            let made = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title(NAME)
                .inner_size(1200.0, 760.0)
                .min_inner_size(640.0, 480.0)
                // Only the pages of this program, whatever a link says
                .on_navigation(|url| {
                    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
                })
                .build();
            match made {
                Ok(w) => w,
                Err(e) => {
                    system::no_window(&format!("The window cannot be opened: {e}"));
                    return;
                }
            }
        }
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    if let Some(page) = page {
        let _ = app.emit("page", page);
    }
}

/// Windows belong to the first thread, and the icon may have one of its own. Never at once: a window that is made while
/// another event is still being answered can hang on Windows.
fn show_soon(app: &AppHandle, page: Option<&'static str>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let inner = app.clone();
        let _ = app.run_on_main_thread(move || show(&inner, page));
    });
}

/// The piece of a file that is on its way may still arrive, but nobody waits long for it. A power cut would do no harm
/// either, so this is only for politeness.
fn end(app: &AppHandle) {
    let all = app.state::<All>();
    if all.ends.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    let (tell, hear) = std::sync::mpsc::channel();
    if let Ok(core) = all.core() {
        std::thread::spawn(move || {
            core.end();
            let _ = tell.send(());
        });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = hear.recv_timeout(Duration::from_secs(5));
        app.exit(0);
    });
}

fn chosen(app: &AppHandle, what: &str) {
    let all = app.state::<All>();
    let act = |name: &'static str, args: Value| {
        if let Ok(core) = all.core() {
            std::thread::spawn(move || core.call(name, args));
        }
    };
    match what {
        "open" | "settings" => {
            let page = (what == "settings").then_some("settings");
            show_soon(app, page);
        }
        "folder" => {
            if let Some(f) = all.folders().first() {
                act("open", json!({ "id": f["id"] }));
            }
        }
        "pause" => {
            let (_, paused) = summary(&json!({ "folders": all.folders() }));
            if paused {
                act("go_on", json!({}));
            } else {
                act("pause", json!({ "minutes": 60 }));
            }
        }
        "quit" => end(app),
        _ => {}
    }
}

/// `--item share C:\…\plan.txt`, as the menu of a file manager says it.
fn item(args: &[String]) -> Option<(String, String)> {
    let at = args.iter().skip(1).position(|a| a == "--item")? + 1;
    Some((args.get(at + 1)?.clone(), args.get(at + 2)?.clone()))
}

/// Without the window. Whoever chose it sees the page in the browser, or why there is none.
fn do_item(app: &AppHandle, (what, path): (String, String)) {
    let app = app.clone();
    std::thread::spawn(move || {
        let path = std::path::Path::new(&path);
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let done = app.state::<All>().core().and_then(|core| {
            if what == "free" {
                system::notify(&name, &core.free(path)?);
                return Ok(());
            }
            if what == "link" {
                system::copy(&app, core.page_of(path, "")?)
            } else {
                core.show_page_of(path, &what)
            }
        });
        match done {
            Ok(()) if what == "link" => system::notify("The link is copied", &name),
            Ok(()) => {}
            Err(why) => system::notify(NAME, &format!("{name}: {why}")),
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let asked = |what: &str| args.iter().any(|a| a == what);
    let wanted = item(&args);
    let ends = wanted.is_none() && asked("--quit");
    let hidden = wanted.is_some() || asked("--background");
    let shell = Arc::new(Shell {
        app: OnceLock::new(),
        asked: AtomicBool::new(false),
    });
    system::begin();
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            let asked = |what: &str| args.iter().any(|a| a == what);
            if let Some(wanted) = item(&args) {
                do_item(app, wanted);
            } else if asked("--quit") {
                end(app); // The installer wants to replace the program
            } else if !asked("--background") {
                show_soon(app, None);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(All {
            shell: shell.clone(),
            core: OnceLock::new(),
            tray: Mutex::new(None),
            ends: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            call,
            copy,
            pick_folder,
            desktop,
            quit
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let all = app.state::<All>();
                if all.folders().is_empty() {
                    end(app); // Nothing goes on in the background
                    return;
                }
                api.prevent_close();
                let _ = window.hide();
                let first = all
                    .core()
                    .and_then(|c| c.call("first_close", Value::Null))
                    .is_ok_and(|v| v == true);
                if first {
                    all.shell
                        .notify("Still syncing in the background", system::where_to_find());
                }
            }
        })
        .setup(move |app| {
            let app = app.handle();
            if ends {
                std::process::exit(0); // None is running that could be ended
            }
            let _ = shell.app.set(app.clone());
            let all = app.state::<All>();
            let bar = Bar {
                words: "Starting".into(),
                connected: false,
                paused: false,
            };
            match system::Tray::new(app, &bar) {
                Ok(t) => *all.tray.lock().unwrap_or_else(|e| e.into_inner()) = Some(t),
                Err(e) => eprintln!("There is no icon in the bar: {e}"),
            }
            let config = app.path().app_config_dir()?;
            let core = Core::new(&config, shell.clone(), system::is_metered());
            core.listen(Duration::from_secs(60));
            let inner = core.clone();
            system::watch_line(move |metered| inner.metered(metered));
            #[cfg(unix)]
            if let Err(e) = core.listen_beside(None) {
                eprintln!("File managers cannot show how files stand: {e}");
            }
            let _ = all.core.set(core);
            shell.changed();
            if let Some(wanted) = wanted {
                do_item(app, wanted);
            }
            if !hidden {
                show(app, None);
            }
            Ok(())
        })
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|_, _| {}),
        Err(e) => {
            let why = format!("The program cannot start: {e}");
            if ends {
                eprintln!("{why}"); // Nobody waits for an answer, only the installer
            } else {
                system::complain(&why);
            }
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_of_a_file_manager_names_one_item() {
        let all = |words: &[&str]| item(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>());
        assert_eq!(
            all(&["app", "--item", "share", "/a b"]),
            Some(("share".into(), "/a b".into()))
        );
        assert_eq!(all(&["app", "--item", "share"]), None);
        assert_eq!(all(&["--item", "--background"]), None);
    }

    #[test]
    fn the_tray_names_what_needs_a_person_first() {
        let say = |states: &[(&str, usize)]| {
            let folders: Vec<Value> = states
                .iter()
                .map(|(s, n)| json!({ "state": s, "problems": vec![json!({}); *n] }))
                .collect();
            summary(&json!({ "folders": folders })).0
        };
        assert_eq!(say(&[]), "Not connected yet");
        assert_eq!(say(&[("inStep", 0)]), "Up to date");
        assert_eq!(
            say(&[("inStep", 0), ("signedOut", 0)]),
            "Signed out. Open the window"
        );
        assert_eq!(say(&[("paused", 0), ("working", 0)]), "Syncing");
        assert_eq!(say(&[("paused", 0), ("paused", 0)]), "Paused");
        assert_eq!(say(&[("attention", 2), ("inStep", 0)]), "2 items need you");
    }
}

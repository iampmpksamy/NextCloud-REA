//! The window and the tray. What they show and do is decided in `dainas-desktop-core`.

use dainas_desktop_core::{Core, Desktop};
use dainas_sync_engine::keyring;
use gtk::gio;
use gtk::prelude::*;
use serde_json::{json, Value};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_dialog::DialogExt;

const NAME: &str = "6DAiNAS Cloud";
const ID: &str = "com.sixdainas.cloud";

struct Linux {
    app: OnceLock<AppHandle>,
    /// One redrawing of the tray at a time is enough.
    asked: AtomicBool,
}

impl Desktop for Linux {
    fn open(&self, what: &str) -> Result<(), String> {
        let child = Command::new("xdg-open")
            .arg(what)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        let mut child = child.map_err(|e| format!("Nothing could be opened: {e}"))?;
        std::thread::spawn(move || child.wait());
        Ok(())
    }

    fn notify(&self, title: &str, text: &str) {
        let (title, text) = (title.to_string(), escaped(text));
        // A desktop that does not answer must not hold up the files
        std::thread::spawn(move || {
            let _ = notify_rust::Notification::new()
                .appname(NAME)
                .summary(&title)
                .body(&text)
                .icon(ID)
                .hint(notify_rust::Hint::DesktopEntry(ID.into()))
                .show();
        });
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
            all.linux.asked.store(false, Ordering::SeqCst);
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

/// Messages may contain marks like those of web pages, and names of files must not be taken for them.
fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

struct Tray {
    state: MenuItem<Wry>,
    folder: MenuItem<Wry>,
    pause: MenuItem<Wry>,
}

struct All {
    linux: Arc<Linux>,
    core: OnceLock<Arc<Core>>,
    tray: Mutex<Option<Tray>>,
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
        let _ = t.state.set_text(words);
        let _ = t.folder.set_enabled(connected);
        let _ = t.pause.set_enabled(connected);
        let _ = t
            .pause
            .set_text(if paused { "Go on" } else { "Pause for 1 hour" });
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

/// What kind of desktop this is, as far as it matters for people.
#[tauri::command]
fn desktop() -> Value {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let package = if var("FLATPAK_ID").is_some() {
        "Flatpak"
    } else if var("APPIMAGE").is_some() {
        "AppImage"
    } else {
        ""
    };
    // Each package says itself what it is
    let program = std::env::current_exe().unwrap_or_default();
    let named = std::fs::read_to_string("/usr/share/6dainas-cloud/package").ok();
    let package = match named {
        _ if !package.is_empty() => package.to_string(),
        Some(name) if program.starts_with("/usr/bin") => name.trim().to_string(),
        _ => "Program".into(),
    };
    json!({
        "tray": has_tray(),
        "display": if var("WAYLAND_DISPLAY").is_some() { "Wayland" } else { "X11" },
        "name": var("XDG_CURRENT_DESKTOP"),
        "package": package,
        // The file that this program was started from is not there any more: a package put a newer one in its place
        "updated": program
            .to_str()
            .and_then(|p| p.strip_suffix(" (deleted)"))
            .is_some_and(|p| std::path::Path::new(p).exists()),
    })
}

#[tauri::command]
fn quit(app: AppHandle) {
    end(&app);
}

/// GNOME shows no such icons without an extension. Then nobody has announced that it would.
fn has_tray() -> bool {
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    bus.call_sync(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "NameHasOwner",
        Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        1000,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|v| v.get::<(bool,)>())
    .is_some_and(|(there,)| there)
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
                    eprintln!("The window cannot be opened: {e}");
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
        "open" => show(app, None),
        "settings" => show(app, Some("settings")),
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

fn make_tray(app: &AppHandle) -> tauri::Result<Tray> {
    let item = |id: &str, text: &str, on: bool| MenuItem::with_id(app, id, text, on, None::<&str>);
    let state = item("state", "Starting", false)?;
    let folder = item("folder", "Open folder", false)?;
    let pause = item("pause", "Pause for 1 hour", false)?;
    let menu = Menu::with_items(
        app,
        &[
            &state,
            &PredefinedMenuItem::separator(app)?,
            &folder,
            &item("open", "Open 6DAiNAS Cloud", true)?,
            &pause,
            &item("settings", "Settings", true)?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Quit", true)?,
        ],
    )?;
    TrayIconBuilder::with_id("main")
        .icon(tauri::image::Image::from_bytes(include_bytes!(
            "../icons/tray.png"
        ))?)
        .title(NAME)
        .menu(&menu)
        .on_menu_event(|app, event| chosen(app, event.id().as_ref()))
        .build(app)?;
    Ok(Tray {
        state,
        folder,
        pause,
    })
}

fn main() {
    let hidden = std::env::args().any(|a| a == "--background");
    let linux = Arc::new(Linux {
        app: OnceLock::new(),
        asked: AtomicBool::new(false),
    });
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == "--background") {
                show(app, None);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(All {
            linux: linux.clone(),
            core: OnceLock::new(),
            tray: Mutex::new(None),
            ends: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![call, pick_folder, desktop, quit])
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
                    let how = if has_tray() {
                        "Its icon is in the bar of your desktop. Quit from its menu."
                    } else {
                        "Open 6DAiNAS Cloud from your apps to see it. You can quit in its settings."
                    };
                    all.linux.notify("Still syncing in the background", how);
                }
            }
        })
        .setup(move |app| {
            let app = app.handle();
            let _ = linux.app.set(app.clone());
            let all = app.state::<All>();
            match make_tray(app) {
                Ok(t) => *all.tray.lock().unwrap_or_else(|e| e.into_inner()) = Some(t),
                Err(e) => eprintln!("There is no icon in the bar: {e}"),
            }
            let config = app.path().app_config_dir()?;
            let core = Core::new(&config, linux.clone());
            let _ = all.core.set(core);
            linux.changed();
            if !hidden {
                show(app, None);
            }
            Ok(())
        })
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|_, _| {}),
        Err(e) => {
            eprintln!("The program cannot start: {e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

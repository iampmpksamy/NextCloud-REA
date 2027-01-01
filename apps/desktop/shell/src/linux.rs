//! What only the desktops of Linux need: messages and the icon over D-Bus.

use crate::{chosen, Bar, ID, NAME};
use dainas_sync_engine::os::{appimage, program};
use gtk::prelude::*;
use gtk::{gio, glib};
use ksni::blocking::TrayMethods;
use ksni::menu::StandardItem;
use serde_json::{json, Value};
use std::process::Stdio;
use tauri::AppHandle;

pub fn begin() {}

pub fn complain(text: &str) {
    eprintln!("{text}");
}

pub fn no_window(text: &str) {
    complain(text);
}

pub fn open(what: &str) -> Result<(), String> {
    let child = program("xdg-open")
        .arg(what)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let mut child = child.map_err(|e| format!("Nothing could be opened: {e}"))?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// The file managers ask by themselves, over a socket.
pub fn offer_in_file_manager(_: &[Value]) {}

/// The text is there as long as this program runs.
pub fn copy(app: &AppHandle, text: String) -> Result<(), String> {
    app.run_on_main_thread(move || {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(&text);
    })
    .map_err(|e| e.to_string())
}

pub fn notify(title: &str, text: &str) {
    let text = escaped(text);
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return;
    };
    let hints = glib::VariantDict::new(None);
    hints.insert("desktop-entry", ID);
    let nothing: [&str; 0] = [];
    let message = glib::Variant::tuple_from_iter([
        NAME.to_variant(),
        0u32.to_variant(),
        ID.to_variant(),
        title.to_variant(),
        text.to_variant(),
        nothing.to_variant(),
        hints.end(),
        (-1i32).to_variant(),
    ]);
    let _ = bus.call_sync(
        Some("org.freedesktop.Notifications"),
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "Notify",
        Some(&message),
        None,
        gio::DBusCallFlags::NONE,
        5000,
        gio::Cancellable::NONE,
    );
}

/// Says at once, and whenever it changes, whether the line costs money. NetworkManager knows it, for a Flatpak the portal.
/// Call it on the first thread.
pub fn is_metered() -> bool {
    gio::NetworkMonitor::default().is_network_metered()
}

pub fn watch_line(tell: impl Fn(bool) + 'static) {
    let line = gio::NetworkMonitor::default();
    tell(line.is_network_metered());
    line.connect_network_metered_notify(move |l| tell(l.is_network_metered()));
    // It lives as long as the program
    std::mem::forget(line);
}

pub fn where_to_find() -> &'static str {
    if has_tray() {
        "Its icon is in the bar of your desktop. Quit from its menu."
    } else {
        "Open 6DAiNAS Cloud from your apps to see it. You can quit in its settings."
    }
}

/// Messages may contain marks like those of web pages, and names of files must not be taken for them.
fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn desktop() -> Value {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let package = if var("FLATPAK_ID").is_some() {
        "Flatpak"
    } else if appimage().is_some() {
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
        "updated": if package == "Flatpak" {
            // Flatpak says it with a file of its own
            std::path::Path::new("/app/.updated").exists()
        } else {
            program
                .to_str()
                .and_then(|p| p.strip_suffix(" (deleted)"))
                .is_some_and(|p| std::path::Path::new(p).exists())
        },
    })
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

/// How it looks is up to the desktop.
struct Icon {
    app: AppHandle,
    icon: Vec<ksni::Icon>,
    bar: Bar,
}

impl ksni::Tray for Icon {
    fn id(&self) -> String {
        ID.into()
    }
    fn title(&self) -> String {
        NAME.into()
    }
    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        self.icon.clone()
    }
    fn tool_tip(&self) -> ksni::ToolTip {
        ksni::ToolTip {
            title: NAME.into(),
            description: self.bar.words.clone(),
            ..Default::default()
        }
    }
    fn activate(&mut self, _x: i32, _y: i32) {
        chosen(&self.app, "open");
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        let item = |line: Option<(&'static str, &str, bool)>| match line {
            None => ksni::MenuItem::Separator,
            Some((what, text, on)) => ksni::MenuItem::from(StandardItem {
                // An underscore would mark the letter for the keyboard
                label: text.replace('_', "__"),
                enabled: on,
                activate: Box::new(move |t: &mut Self| chosen(&t.app, what)),
                ..Default::default()
            }),
        };
        self.bar.menu().into_iter().map(item).collect()
    }
}

pub struct Tray(ksni::blocking::Handle<Icon>);

impl Tray {
    pub fn new(app: &AppHandle, bar: &Bar) -> Result<Tray, String> {
        let picture = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))
            .map_err(|e| e.to_string())?;
        let icon = ksni::Icon {
            width: picture.width() as i32,
            height: picture.height() as i32,
            // From red, green, blue, alpha to alpha, red, green, blue
            data: picture
                .rgba()
                .as_chunks::<4>()
                .0
                .iter()
                .flat_map(|p| [p[3], p[0], p[1], p[2]])
                .collect(),
        };
        Icon {
            app: app.clone(),
            icon: vec![icon],
            bar: bar.clone(),
        }
        // The bar may start later than this program. In a sandbox no name can be taken, and none is needed
        .assume_sni_available(true)
        .disable_dbus_name(std::env::var_os("FLATPAK_ID").is_some())
        .spawn()
        .map(Tray)
        .map_err(|e| e.to_string())
    }

    pub fn show(&self, bar: &Bar) {
        self.0.update(|t| t.bar = bar.clone());
    }
}

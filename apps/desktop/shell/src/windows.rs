//! What only Windows needs: messages, the icon beside the clock, and how to open things.

use crate::{chosen, Bar, ID, NAME};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};
use tauri_winrt_notification::Toast;
use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
use windows_sys::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows_sys::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, MB_ICONERROR, MB_OK, SW_SHOWNORMAL,
};

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().filter(|c| *c != 0).chain([0]).collect()
}

/// Messages carry the name that Windows finds under this ID. Without it, it shows none.
pub fn begin() {
    let (key, name, words) = (
        wide(&format!("Software\\Classes\\AppUserModelId\\{ID}")),
        wide("DisplayName"),
        wide(NAME),
    );
    // SAFETY: the texts end with a zero, and the size is that of `words` in bytes
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            REG_SZ,
            words.as_ptr().cast(),
            (words.len() * 2) as u32,
        );
    }
}

/// The most likely reason is said as well.
pub fn no_window(text: &str) {
    complain(&format!(
        "{text}\n\nThe window needs WebView2 from Microsoft. It is part of Windows 11, and can be fetched for Windows 10."
    ));
}

/// There is no window for text where it could be read.
pub fn complain(text: &str) {
    let text = wide(text);
    // SAFETY: the texts end with a zero
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            wide(NAME).as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

/// What may be opened is decided before: web pages, and files in the folder that are no programs.
pub fn open(what: &str) -> Result<(), String> {
    let path = Path::new(what);
    // Windows also tries names with an ending: "Report" could start a "Report.exe" beside it
    let what = if path.is_dir() {
        wide(&format!("{}\\", what.trim_end_matches('\\')))
    } else if path.is_file() && path.extension().is_none() {
        return Err("No program is known that opens it.".into());
    } else {
        wide(what)
    };
    let opened = std::thread::spawn(move || {
        // SAFETY: what helps Windows to open it wants this first. The texts end with a zero
        unsafe {
            let ready = CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            );
            let done = ShellExecuteW(
                std::ptr::null_mut(),
                wide("open").as_ptr(),
                what.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            ) as usize;
            if ready >= 0 {
                CoUninitialize();
            }
            done
        }
    });
    match opened.join() {
        Ok(more) if more > 32 => Ok(()),
        Ok(31) => Err("No program is known that opens it.".into()),
        _ => Err("Nothing could be opened.".into()),
    }
}

pub fn notify(title: &str, text: &str) {
    let _ = Toast::new(ID).title(title).text1(text).show();
}

/// Says at once, and whenever it changes, whether the line costs money, as it is set in Windows.
pub fn watch_line(tell: impl Fn(bool) + Send + 'static) {
    std::thread::spawn(move || {
        let mut before = None;
        loop {
            // Without a line there is nothing to spare
            let is = metered().unwrap_or(false);
            if before.replace(is) != Some(is) {
                tell(is);
            }
            std::thread::sleep(Duration::from_secs(20));
        }
    });
}

fn metered() -> windows::core::Result<bool> {
    let cost = NetworkInformation::GetInternetConnectionProfile()?.GetConnectionCost()?;
    let kind = cost.NetworkCostType()?;
    Ok(kind == NetworkCostType::Fixed || kind == NetworkCostType::Variable || cost.Roaming()?)
}

pub fn where_to_find() -> &'static str {
    "Its icon is beside the clock, perhaps behind the small arrow. Quit from its menu."
}

pub fn desktop() -> Value {
    // The installer puts this file beside it
    let installed =
        std::env::current_exe().is_ok_and(|p| p.with_file_name("uninstall.exe").exists());
    json!({
        "tray": true,
        "display": "Windows",
        "name": null,
        "package": if installed { "Installed" } else { "Program" },
        // The installer ends the running program first
        "updated": false,
    })
}

pub struct Tray {
    icon: TrayIcon,
    lines: Vec<(usize, MenuItem<Wry>)>,
    shown: Mutex<Vec<(String, bool)>>,
}

/// An `&` would mark the letter for the keyboard.
fn plain(text: &str) -> String {
    text.replace('&', "&&")
}

impl Tray {
    pub fn new(app: &AppHandle, bar: &Bar) -> Result<Tray, String> {
        let said = |e: tauri::Error| e.to_string();
        let menu = Menu::new(app).map_err(said)?;
        let mut lines = Vec::new();
        for (at, line) in bar.menu().into_iter().enumerate() {
            match line {
                None => menu.append(&PredefinedMenuItem::separator(app).map_err(said)?),
                Some((what, text, on)) => {
                    let item = MenuItem::with_id(app, what, plain(text), on, None::<&str>)
                        .map_err(said)?;
                    let done = menu.append(&item);
                    lines.push((at, item));
                    done
                }
            }
            .map_err(said)?;
        }
        let picture =
            tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")).map_err(said)?;
        let icon = TrayIconBuilder::with_id("main")
            .icon(picture)
            .tooltip(format!("{NAME}: {}", bar.words))
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, e| chosen(app, e.id().as_ref()))
            .on_tray_icon_event(|icon, e| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = e
                {
                    chosen(icon.app_handle(), "open");
                }
            })
            .build(app)
            .map_err(said)?;
        Ok(Tray {
            icon,
            lines,
            shown: Mutex::default(),
        })
    }

    pub fn show(&self, bar: &Bar) {
        let now: Vec<(String, bool)> = bar
            .menu()
            .into_iter()
            .map(|l| l.map_or_else(Default::default, |(_, text, on)| (plain(text), on)))
            .collect();
        let mut before = self.shown.lock().unwrap_or_else(|e| e.into_inner());
        if *before == now {
            return;
        }
        for (at, item) in &self.lines {
            let (text, on) = &now[*at];
            let _ = item.set_text(text);
            let _ = item.set_enabled(*on);
        }
        let _ = self
            .icon
            .set_tooltip(Some(format!("{NAME}: {}", bar.words)));
        *before = now;
    }
}

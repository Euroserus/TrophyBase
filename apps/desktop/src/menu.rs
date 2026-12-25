//! The menu bar. The tray menu uses the same names, so `act` answers both.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::json;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::{main_window, quit, show, update, Hub, Place};

const GUIDE: &str = "https://github.com/Euroserus/TrophyBase/blob/main/docs/event-guide.md";
/// Per cent.
static ZOOM: AtomicU32 = AtomicU32::new(100);

const KEYS: [(&str, &str); 9] = [
    ("new", "CmdOrCtrl+N"),
    ("print", "CmdOrCtrl+P"),
    ("backup", "CmdOrCtrl+Shift+B"),
    ("quit", "CmdOrCtrl+Q"),
    ("home", "CmdOrCtrl+Shift+H"),
    ("reload", "CmdOrCtrl+R"),
    ("larger", "CmdOrCtrl+="),
    ("smaller", "CmdOrCtrl+-"),
    ("normal", "CmdOrCtrl+0"),
];
const FULL_SCREEN: (&str, &str) = ("full", if cfg!(target_os = "macos") { "Ctrl+Cmd+F" } else { "F11" });

/// On Windows the page has the keyboard and the menu never hears of these keys, so the page passes
/// them on. Not when Alt is down: AltGr types letters on many keyboards.
pub fn keys_script() -> String {
    if !cfg!(windows) {
        return String::new();
    }
    let keys: serde_json::Map<_, _> = KEYS.iter().chain([&FULL_SCREEN]).map(|(id, keys)| (keys.to_string(), json!(id))).collect();
    format!(
        "addEventListener('keydown', (e) => {{
            const id = {}[(e.ctrlKey ? 'CmdOrCtrl+' : '') + (e.shiftKey ? 'Shift+' : '') + e.key.toUpperCase()];
            if (!id || e.altKey || e.metaKey) return;
            e.preventDefault();
            if (!e.repeat) fetch('/hub/menu', {{ method: 'POST', headers: {{ 'x-trophybase': '1' }}, body: JSON.stringify({{ id: id }}) }}).catch(() => {{}});
        }}, true);",
        serde_json::Value::Object(keys)
    )
}

pub fn build(app: &tauri::App) -> tauri::Result<()> {
    let item = |id: &str, text: &str| {
        let keys = KEYS.iter().chain([&FULL_SCREEN]).find(|k| k.0 == id).map_or("", |k| k.1);
        MenuItemBuilder::with_id(id, text).accelerator(keys).build(app)
    };

    let file = SubmenuBuilder::new(app, "File")
        .item(&item("new", "New competition")?)
        .item(&item("print", "Print…")?)
        .separator()
        .item(&item("backup", "Back up now")?)
        .text("backups", "Show the backups")
        .text("folder", "Show the data folder")
        .separator()
        .item(&item("quit", "Quit TrophyBase")?)
        .build()?;
    // Copy and paste only work on a Mac when they are in the menu.
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("home", "Start page")?)
        .item(&item("reload", "Reload")?)
        .text("browser", "Open in a web browser")
        .separator()
        .item(&item("larger", "Larger")?)
        .item(&item("smaller", "Smaller")?)
        .item(&item("normal", "Normal size")?)
        .separator()
        .item(&item("full", "Full screen")?)
        .build()?;
    let help = SubmenuBuilder::new(app, "Help").text("guide", "Event guide").text("update", "Check for updates…").build()?;
    app.set_menu(MenuBuilder::new(app).items(&[&file, &edit, &view, &help]).build()?)?;
    app.on_menu_event(|app, event| act(app, event.id().as_ref()));
    Ok(())
}

pub fn act(app: &AppHandle, id: &str) {
    let place = app.state::<Place>();
    let open = |folder: PathBuf| {
        let _ = std::fs::create_dir_all(&folder); // there are no backups before the first competition
        let _ = app.opener().open_path(folder.to_string_lossy(), None::<&str>);
    };
    match id {
        "show" => show(app),
        "quit" => quit(app),
        "backup" => back_up(app),
        "backups" => open(place.data.join("backups")),
        "folder" => open(place.data.clone()),
        "browser" => drop(app.opener().open_url(place.address.as_str(), None::<&str>)),
        "guide" => drop(app.opener().open_url(GUIDE, None::<&str>)),
        "update" => update::check(app, true),
        _ => in_window(app, id, &place),
    }
}

fn in_window(app: &AppHandle, id: &str, place: &Place) {
    let Some(w) = main_window(app) else { return };
    let go = |path: &str| {
        if let Ok(url) = place.address.join(path) {
            let _ = w.navigate(url);
        }
    };
    match id {
        "home" => go("/app"),
        "new" => go("/new"),
        "print" => drop(w.print()),
        "reload" => drop(w.reload()),
        "larger" | "smaller" | "normal" => {
            let old = ZOOM.load(Ordering::SeqCst);
            let new = match id {
                "larger" => (old + 10).min(200),
                "smaller" => (old - 10).max(50),
                _ => 100,
            };
            ZOOM.store(new, Ordering::SeqCst);
            let _ = w.set_zoom(f64::from(new) / 100.0);
        }
        "full" => drop(w.set_fullscreen(!w.is_fullscreen().unwrap_or(false))),
        _ => {}
    }
}

/// The start page shows when the last backup was, and any trouble with it.
fn back_up(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(hub) = app.state::<Hub>().0.lock().unwrap().as_ref() {
            hub.back_up_now();
        }
    });
}

//! The scoring PC as an app. The window shows the same pages phones get, served by the hub inside
//! this program; everything of substance is in crates/hub.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod update;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{MenuBuilder, SubmenuBuilder};
use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use trophybase_hub::Running;

struct Hub(Mutex<Option<Running>>);
static MAY_CLOSE: AtomicBool = AtomicBool::new(false);

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data = match std::env::var_os("TROPHYBASE_DATA") {
                Some(folder) => folder.into(),
                None => app.path().app_local_data_dir()?,
            };
            let hub = tauri::async_runtime::block_on(trophybase_hub::start(data.clone(), trophybase_hub::DEFAULT_PORT))?;
            let address: Url = format!("http://localhost:{}/", hub.port).parse()?;
            app.manage(Hub(Mutex::new(Some(hub))));

            // Phones lose their connection when the PC dozes off.
            if let Ok(awake) = keepawake::Builder::default().idle(true).reason("Scoring").app_name("TrophyBase").create() {
                app.manage(Mutex::new(awake));
            }
            build_menu(app, address.clone(), data)?;
            open_window(app.handle(), address)?;
            if !cfg!(debug_assertions) {
                update::check(app.handle(), false);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| {
            // There is no console to read this from, so leave a note where the data is.
            let note = std::env::temp_dir().join("trophybase-error.txt");
            let _ = std::fs::write(note, format!("TrophyBase could not start: {e}"));
            std::process::exit(1);
        });
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            if let Some(hub) = app.state::<Hub>().0.lock().unwrap().take() {
                hub.back_up_now();
            }
        }
    });
}

fn build_menu(app: &tauri::App, address: Url, data: std::path::PathBuf) -> tauri::Result<()> {
    let file = SubmenuBuilder::new(app, "File")
        .text("browser", "Open in a web browser")
        .text("folder", "Show the data folder")
        .text("update", "Check for updates…")
        .separator()
        .text("print", "Print…")
        .separator()
        .quit()
        .build()?;
    // Copy and paste only work on a Mac when they are in the menu.
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    app.set_menu(MenuBuilder::new(app).items(&[&file, &edit]).build()?)?;
    app.on_menu_event(move |app, event| match event.id().as_ref() {
        "browser" => drop(app.opener().open_url(address.as_str(), None::<&str>)),
        "folder" => drop(app.opener().open_path(data.to_string_lossy(), None::<&str>)),
        "update" => update::check(app, true),
        "print" => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.print();
            }
        }
        _ => {}
    });
    Ok(())
}

fn open_window(app: &AppHandle, address: Url) -> tauri::Result<()> {
    let handle = app.clone();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(address))
        .title("TrophyBase")
        .inner_size(1280.0, 860.0)
        .min_inner_size(420.0, 500.0)
        .on_download(move |_, event| {
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    if let (Ok(folder), Some(name)) = (handle.path().download_dir(), destination.file_name()) {
                        *destination = unused(folder.join(name));
                    }
                }
                DownloadEvent::Finished { path, success, .. } => {
                    let place = path.map(|p| p.display().to_string()).unwrap_or_else(|| "your Downloads folder".into());
                    let text = if success { format!("Saved as {place}") } else { format!("Could not save {place}") };
                    handle.dialog().message(text).title("TrophyBase").show(|_| {});
                }
                _ => {}
            }
            true
        })
        .build()?;

    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if MAY_CLOSE.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_close();
            let app = handle.clone();
            handle
                .dialog()
                .message("Phones cannot send marks to this PC while TrophyBase is closed. They keep them until it opens again.")
                .title("Close TrophyBase?")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Close".into(), "Keep running".into()))
                .show(move |close| {
                    if close {
                        MAY_CLOSE.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                });
        }
    });
    Ok(())
}

/// "marks.csv", or "marks (2).csv" when that exists already.
fn unused(path: std::path::PathBuf) -> std::path::PathBuf {
    if !path.exists() {
        return path;
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (stem, end) = name.split_once('.').map_or((name.as_str(), String::new()), |(s, e)| (s, format!(".{e}")));
    (2..).map(|n| path.with_file_name(format!("{stem} ({n}){end}"))).find(|p| !p.exists()).unwrap_or(path)
}

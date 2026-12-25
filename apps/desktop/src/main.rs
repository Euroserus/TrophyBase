//! The scoring PC as an app. The window shows the same pages phones get, served by the hub inside
//! this program; everything of substance is in crates/hub.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod menu;
mod projector;
mod tray;
mod update;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_window_state::StateFlags;
use trophybase_hub::{Running, Shell};

struct Hub(Mutex<Option<Running>>);

/// Where the pages are, and where the data is.
struct Place {
    address: Url,
    data: PathBuf,
}

/// Lets a page know that it is in the app and not in a browser on the same PC. See lib/place.ts.
const IN_APP: &str = "Object.defineProperty(window, 'trophybaseApp', { value: true });";

fn main() {
    let other_data = std::env::var_os("TROPHYBASE_DATA").map(PathBuf::from);
    let mut builder = tauri::Builder::default();
    // Tests bring their own data folder, and must not end up in the window of the real app.
    if other_data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let data = match other_data {
                Some(folder) => std::path::absolute(folder)?,
                None => app.path().app_local_data_dir()?,
            };
            let shell = Arc::new(Windows(app.handle().clone()));
            let hub = tauri::async_runtime::block_on(trophybase_hub::start(data.clone(), trophybase_hub::DEFAULT_PORT, Some(shell)))?;
            let address: Url = format!("http://localhost:{}/", hub.port).parse()?;
            app.manage(Hub(Mutex::new(Some(hub))));
            // The window comes back where it was, but always visible and never stuck in full screen.
            app.handle().plugin(
                tauri_plugin_window_state::Builder::new()
                    .with_filename(data.join("window.json").to_string_lossy())
                    .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                    .with_denylist(&[projector::LABEL])
                    .build(),
            )?;
            app.manage(Place { address, data });

            // Phones lose their connection when the PC dozes off.
            if let Ok(awake) = keepawake::Builder::default().idle(true).reason("Scoring").app_name("TrophyBase").create() {
                app.manage(Mutex::new(awake));
            }
            menu::build(app)?;
            open_window(app.handle())?;
            tray::build(app)?;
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
    app.run(|app, event| match event {
        RunEvent::Exit => {
            if let Some(hub) = app.state::<Hub>().0.lock().unwrap().take() {
                hub.back_up_now();
            }
        }
        // A click on the icon in the Dock.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show(app),
        _ => {}
    });
}

/// What the pages may ask of this program.
struct Windows(AppHandle);

impl Shell for Windows {
    fn pick_folder(&self) -> Option<PathBuf> {
        let mut dialog = self.0.dialog().file().set_title("Choose a folder for backups");
        if let Some(w) = main_window(&self.0) {
            dialog = dialog.set_parent(&w);
        }
        dialog.blocking_pick_folder()?.into_path().ok()
    }

    fn projector(&self, open: bool) {
        if open {
            projector::open(&self.0);
        } else {
            projector::close(&self.0);
        }
    }

    fn menu(&self, id: &str) {
        menu::act(&self.0, id);
    }
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

/// Bring the window back, from the tray or from behind everything else.
fn show(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Stop altogether, but only after a yes: phones depend on this PC.
fn quit(app: &AppHandle) {
    static ASKING: AtomicBool = AtomicBool::new(false);
    if ASKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    app.dialog()
        .message("Phones cannot send marks to this PC while TrophyBase is closed. They keep them until it opens again.")
        .title("Quit TrophyBase?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Keep running".into()))
        .show(move |yes| {
            ASKING.store(false, Ordering::SeqCst);
            if yes {
                handle.exit(0);
            }
        });
}

/// Put the window away and carry on. The first time, say so, or people think it has stopped.
fn hide(app: &AppHandle) {
    static TOLD: AtomicBool = AtomicBool::new(false);
    if let Some(w) = main_window(app) {
        let _ = w.hide();
    }
    projector::close(app);
    if !TOLD.swap(true, Ordering::SeqCst) {
        app.dialog()
            .message("Phones can still send marks. Open the window again with the TrophyBase icon near the clock. To stop altogether, right-click that icon and choose Quit.")
            .title("TrophyBase keeps running")
            .show(|_| {});
    }
}

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let handle = app.clone();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(app.state::<Place>().address.clone()))
        .title("TrophyBase")
        .inner_size(1280.0, 860.0)
        .min_inner_size(420.0, 500.0)
        .initialization_script(IN_APP)
        .initialization_script(menu::keys_script())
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
            api.prevent_close();
            hide(&handle);
        }
    });
    Ok(())
}

/// "marks.csv", or "marks (2).csv" when that exists already.
fn unused(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (stem, end) = name.split_once('.').map_or((name.as_str(), String::new()), |(s, e)| (s, format!(".{e}")));
    (2..).map(|n| path.with_file_name(format!("{stem} ({n}){end}"))).find(|p| !p.exists()).unwrap_or(path)
}

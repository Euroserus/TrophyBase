//! The icon near the clock. The hub keeps serving phones while the window is closed, and this is how
//! people see that and get the window back.

use std::time::Duration;

use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

use crate::{show, Hub};

pub fn build(app: &tauri::App) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text("show", "Open TrophyBase")
        .text("backup", "Back up now")
        .separator()
        .text("quit", "Quit TrophyBase")
        .build()?;
    // On a Mac a click opens the menu, as with every other icon up there.
    let mac = cfg!(target_os = "macos");
    let mut icon = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(mac)
        .tooltip(tooltip(0))
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                if !mac {
                    show(tray.app_handle());
                }
            }
        });
    if let Some(image) = app.default_window_icon() {
        icon = icon.icon(image.clone());
    }
    let icon = icon.build(app)?;

    let app = app.handle().clone();
    std::thread::spawn(move || {
        let mut shown = 0;
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let Some(now) = app.state::<Hub>().0.lock().unwrap().as_ref().map(|hub| hub.devices()) else { return };
            if now != shown {
                let _ = icon.set_tooltip(Some(tooltip(now)));
                shown = now;
            }
        }
    });
    Ok(())
}

fn tooltip(devices: usize) -> String {
    match devices {
        0 => "TrophyBase is running".into(),
        1 => "TrophyBase: 1 device connected".into(),
        n => format!("TrophyBase: {n} devices connected"),
    }
}

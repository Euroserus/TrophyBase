//! The second window for prize-giving. It shows the page /projector, which only repeats what the
//! main window tells it to, so the audience never sees anything else.

use tauri::{AppHandle, Manager, Monitor, WebviewUrl, WebviewWindowBuilder};

use crate::{main_window, Place, IN_APP};

pub const LABEL: &str = "projector";

pub fn open(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.unminimize();
        return;
    }
    let Ok(url) = app.state::<Place>().address.join("/projector") else { return };
    // The main window keeps the keyboard: that is where the next place is revealed.
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Prize-giving")
        .inner_size(1120.0, 630.0)
        .initialization_script(IN_APP)
        .focused(false)
        .visible(false)
        .build();
    let Ok(window) = window else { return };
    #[cfg(not(target_os = "macos"))]
    let _ = window.remove_menu();
    let other = other_screen(app);
    if let Some(screen) = &other {
        let _ = window.set_position(*screen.position());
    }
    let _ = window.show();
    // With one screen it stays an ordinary window, or it would cover the controls.
    if other.is_some() {
        let _ = window.set_fullscreen(true);
    }
}

pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
}

fn other_screen(app: &AppHandle) -> Option<Monitor> {
    let main = main_window(app)?;
    let here = main.current_monitor().ok()??;
    main.available_monitors().ok()?.into_iter().find(|m| m.position() != here.position())
}

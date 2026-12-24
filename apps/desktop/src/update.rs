//! Offers new versions from GitHub releases. Nothing is installed without a yes: an update restarts
//! the scoring PC, and only the people running the competition know when that is fine.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::Hub;

static BUSY: AtomicBool = AtomicBool::new(false);

/// Look for a newer version. `asked` also reports when there is none, or no internet.
pub fn check(app: &AppHandle, asked: bool) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let found = match app.updater() {
            Ok(updater) => updater.check().await,
            Err(e) => Err(e),
        };
        match found {
            Ok(Some(update)) => offer(app, update),
            Ok(None) if asked => say(&app, "This is the newest version.", MessageDialogKind::Info),
            Err(_) if asked => say(
                &app,
                "Could not look for updates. TrophyBase works without them; try again when there is internet.",
                MessageDialogKind::Warning,
            ),
            _ => BUSY.store(false, Ordering::SeqCst),
        }
    });
}

fn say(app: &AppHandle, text: &str, kind: MessageDialogKind) {
    app.dialog().message(text).title("TrophyBase").kind(kind).show(|_| BUSY.store(false, Ordering::SeqCst));
}

fn offer(app: AppHandle, update: Update) {
    let text = format!(
        "TrophyBase {} is ready. You have {}.\n\nUpdating restarts the app, which takes about a minute. \
         Competitions stay as they are, and phones keep their marks until it is back. \
         In the middle of a busy session, choose Later.",
        update.version, update.current_version
    );
    app.clone()
        .dialog()
        .message(text)
        .title("Update TrophyBase?")
        .buttons(MessageDialogButtons::OkCancelCustom("Update and restart".into(), "Later".into()))
        .show(move |yes| {
            if !yes {
                BUSY.store(false, Ordering::SeqCst);
                return;
            }
            tauri::async_runtime::spawn(async move {
                match install(&app, update).await {
                    Ok(()) => app.restart(),
                    Err(e) => say(&app, &format!("The update did not work, and nothing was changed. {e}"), MessageDialogKind::Error),
                }
            });
        });
}

async fn install(app: &AppHandle, update: Update) -> tauri_plugin_updater::Result<()> {
    // Checked against the public key in tauri.conf.json before anything runs.
    let package = update.download(|_, _| {}, || {}).await?;
    // On Windows the installer ends this program, so this is the last chance to write a backup.
    if let Some(hub) = app.state::<Hub>().0.lock().unwrap().as_ref() {
        hub.back_up_now();
    }
    update.install(package)
}

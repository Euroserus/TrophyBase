//! Complete copies of every competition as plain files, made while people are scoring.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;

use time::macros::format_description;
use time::OffsetDateTime;

use crate::store::now;
use crate::{Comp, Hub};

const EVERY: Duration = Duration::from_secs(120);
/// Keep this many of the newest files, then one per hour.
const KEEP_ALL: usize = 30;

pub async fn keep_backed_up(hub: Weak<Hub>) {
    loop {
        tokio::time::sleep(EVERY).await;
        let Some(hub) = hub.upgrade() else { return };
        let _ = tokio::task::spawn_blocking(move || all(&hub)).await;
    }
}

/// Back up whatever changed since last time. Problems are shown in the app.
pub fn all(hub: &Arc<Hub>) {
    let extra = hub.setting("extraBackupDir").filter(|d| !d.is_empty()).map(PathBuf::from);
    let mut problem = String::new();
    for comp in hub.all() {
        for dir in [Some(hub.data.join("backups")), extra.clone()].into_iter().flatten() {
            if let Err(e) = one(&comp, &dir) {
                problem = format!("{}: {e}", dir.display());
            }
        }
        if problem.is_empty() {
            let seq = comp.store().max_seq().unwrap_or(0);
            *comp.backed_up.lock().unwrap() = seq;
        }
    }
    let _ = hub.set_setting("backupError", &problem);
    if problem.is_empty() {
        let _ = hub.set_setting("lastBackup", &now().to_string());
    }
}

fn one(comp: &Comp, dir: &Path) -> io::Result<()> {
    let dir = dir.join(&comp.code);
    let done = *comp.backed_up.lock().unwrap();
    if comp.store().max_seq().map_err(io::Error::other)? == done && newest_exists(&dir) {
        return Ok(());
    }
    fs::create_dir_all(&dir)?;
    let copy = comp.store().backup(true).map_err(io::Error::other)?.to_string();
    let stamp = OffsetDateTime::now_utc()
        .format(format_description!("[year]-[month]-[day]_[hour]-[minute]-[second]"))
        .map_err(io::Error::other)?;
    let path = dir.join(format!("{}_{stamp}Z.trophybase.json", comp.code));
    // Written under another name first, so a half-written file is never mistaken for a backup.
    let partial = path.with_extension("partial");
    let mut file = fs::File::create(&partial)?;
    file.write_all(copy.as_bytes())?;
    file.sync_all()?;
    fs::rename(&partial, &path)?;
    thin_out(&dir)
}

fn backups(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|f| f.path())
        .filter(|p| p.to_string_lossy().ends_with(".trophybase.json"))
        .collect();
    files.sort();
    files.reverse();
    files
}

fn newest_exists(dir: &Path) -> bool {
    !backups(dir).is_empty()
}

fn thin_out(dir: &Path) -> io::Result<()> {
    let mut last_hour = String::new();
    for path in backups(dir).into_iter().skip(KEEP_ALL) {
        // KT27_2027-04-17_14-05-00Z.trophybase.json: the hour is everything before the minutes.
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let hour = name.rsplitn(3, '-').last().unwrap_or("").to_owned();
        if hour == last_hour {
            fs::remove_file(&path)?;
        }
        last_hour = hour;
    }
    Ok(())
}

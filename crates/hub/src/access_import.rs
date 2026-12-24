//! Reads a competition out of the old Access scoring system (CompDat.accdb and its descendants).

use std::io;
use std::time::Duration;

use serde_json::Value;

const SCRIPT: &str = include_str!("../../../tools/access-export.ps1");

/// Export an .accdb to JSON using the database engine that comes with Microsoft Office.
pub async fn export(file: &[u8]) -> Result<Value, String> {
    let failed = |e: io::Error| format!("The file could not be read: {e}");
    let dir = std::env::temp_dir().join(format!("trophybase-{}", crate::secrets::random_id(12)));
    std::fs::create_dir(&dir).map_err(failed)?;
    let result = run(&dir, file).await;
    let _ = std::fs::remove_dir_all(&dir);
    result
}

async fn run(dir: &std::path::Path, file: &[u8]) -> Result<Value, String> {
    let failed = |e: io::Error| format!("The file could not be read: {e}");
    let (script, input, output) = (dir.join("export.ps1"), dir.join("input.accdb"), dir.join("output.json"));
    std::fs::write(&script, SCRIPT).map_err(failed)?;
    std::fs::write(&input, file).map_err(failed)?;
    let mut command = tokio::process::Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .arg(&input)
        .arg(&output)
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no console window
    let done = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "Reading the file took too long.".to_owned())?
        .map_err(|_| "Access files can only be read on a Windows PC with Microsoft Office.".to_owned())?;
    let text = std::fs::read_to_string(&output).map_err(|_| {
        let why = String::from_utf8_lossy(&done.stderr);
        if why.contains("DAO.DBEngine") || why.contains("80040154") {
            "Reading Access files needs Microsoft Office or the free Access Database Engine (64-bit) on this PC.".to_owned()
        } else {
            "That does not look like a scoring database from the old Access system.".to_owned()
        }
    })?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "The export could not be read.".to_owned())
}

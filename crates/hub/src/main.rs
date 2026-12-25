//! The scoring PC without a window: `trophybase-hub [--data <folder>] [--port <number>]`.

use std::path::PathBuf;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let mut data = PathBuf::from("trophybase-data");
    let mut port = trophybase_hub::DEFAULT_PORT;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match (arg.as_str(), args.next()) {
            ("--data", Some(v)) => data = v.into(),
            ("--port", Some(v)) if v.parse::<u16>().is_ok() => port = v.parse().unwrap(),
            _ => {
                eprintln!("usage: trophybase-hub [--data <folder>] [--port <number>]");
                std::process::exit(2);
            }
        }
    }
    let running = trophybase_hub::start(data, port, None).await?;
    println!("TrophyBase is running at http://localhost:{}", running.port);
    tokio::signal::ctrl_c().await?;
    running.back_up_now();
    Ok(())
}

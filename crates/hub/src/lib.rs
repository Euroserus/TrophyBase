//! The scoring PC at the venue. Serves the app to phones on the local network, keeps every
//! competition in its own SQLite file, writes backups, and swaps history with the cloud whenever
//! there is a connection.

mod access_import;
mod account;
mod api;
mod backup;
mod cloud;
mod devices;
mod local;
mod permissions;
mod secrets;
mod store;
mod web;

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, Notify};

use store::Store;

pub const DEFAULT_PORT: u16 = 4780;

/// A competition open on this PC.
pub(crate) struct Comp {
    pub id: String,
    pub code: String,
    store: Mutex<Store>,
    /// Tells connected phones to fetch.
    pub changed: broadcast::Sender<()>,
    /// Wakes the cloud link.
    pub push: Notify,
    pub link: Mutex<Option<cloud::Link>>,
    pub devices: devices::Devices,
    /// Sequence number covered by the newest backup file.
    pub backed_up: Mutex<i64>,
}

impl Comp {
    pub fn store(&self) -> MutexGuard<'_, Store> {
        // A panic while holding the lock leaves SQLite itself consistent, so carry on.
        self.store.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn announce(&self) {
        let _ = self.changed.send(());
        self.push.notify_one();
    }
}

/// What only a program with windows of its own can do for the pages. The hub also runs without one.
pub trait Shell: Send + Sync {
    /// Waits until the person has chosen.
    fn pick_folder(&self) -> Option<PathBuf>;
    /// Show the page /projector on another screen, or put it away.
    fn projector(&self, open: bool);
    /// Do what the menu item with this name does.
    fn menu(&self, id: &str);
}

pub(crate) struct Hub {
    pub shell: Option<Arc<dyn Shell>>,
    pub data: PathBuf,
    pub port: u16,
    pub http: reqwest::Client,
    /// Who may put competitions on the website from here.
    pub account: Mutex<account::AccountLink>,
    comps: RwLock<HashMap<String, Arc<Comp>>>,
    /// Codes, cloud links and settings.
    db: Mutex<Connection>,
}

impl Hub {
    fn open(data: PathBuf, port: u16, shell: Option<Arc<dyn Shell>>) -> io::Result<Arc<Hub>> {
        std::fs::create_dir_all(data.join("competitions"))?;
        let db = Connection::open(data.join("hub.db")).map_err(io::Error::other)?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             CREATE TABLE IF NOT EXISTS comps (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;",
        )
        .map_err(io::Error::other)?;
        let hub = Arc::new(Hub {
            shell,
            data,
            port,
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .user_agent("TrophyBase-PC")
                .build()
                .map_err(io::Error::other)?,
            account: Mutex::default(),
            comps: RwLock::default(),
            db: Mutex::new(db),
        });
        *hub.account.lock().unwrap() = account::AccountLink::load(hub.setting("account"));
        let known: Vec<(String, String)> = {
            let db = hub.db();
            let mut q = db.prepare("SELECT id, code FROM comps").map_err(io::Error::other)?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(io::Error::other)?;
            rows.collect::<Result<_, _>>().map_err(io::Error::other)?
        };
        for (id, code) in known {
            hub.load(&id, &code).map_err(io::Error::other)?;
        }
        Ok(hub)
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn file(&self, id: &str) -> PathBuf {
        self.data.join("competitions").join(format!("{id}.db"))
    }

    fn load(self: &Arc<Hub>, id: &str, code: &str) -> store::Result<Arc<Comp>> {
        let comp = Arc::new(Comp {
            id: id.to_owned(),
            code: code.to_owned(),
            store: Mutex::new(Store::open(&self.file(id))?),
            changed: broadcast::channel(16).0,
            push: Notify::new(),
            link: Mutex::new(None),
            devices: devices::Devices::default(),
            backed_up: Mutex::new(0),
        });
        *comp.link.lock().unwrap() = cloud::Link::load(&comp.store())?;
        self.comps.write().unwrap().insert(id.to_owned(), comp.clone());
        tokio::spawn(cloud::keep_linked(Arc::downgrade(&comp), self.http.clone()));
        Ok(comp)
    }

    /// Reserve a code and make an empty competition. None when the code or id is already taken.
    pub fn add(self: &Arc<Hub>, id: &str, code: &str) -> store::Result<Option<Arc<Comp>>> {
        let added = self
            .db()
            .execute("INSERT INTO comps (id, code) VALUES (?1, ?2) ON CONFLICT DO NOTHING", [id, code])?;
        if added == 0 {
            return Ok(None);
        }
        let comp = self.load(id, code)?;
        comp.store().init(id, code)?;
        Ok(Some(comp))
    }

    /// Undo `add` when filling the competition failed. Never used on one that holds marks.
    pub fn discard(&self, comp: &Comp) {
        self.comps.write().unwrap().remove(&comp.id);
        let _ = self.db().execute("DELETE FROM comps WHERE id = ?1", [&comp.id]);
        let file = self.file(&comp.id);
        let _ = std::fs::rename(&file, file.with_extension("discarded"));
    }

    pub fn comp(&self, id: &str) -> Option<Arc<Comp>> {
        self.comps.read().unwrap().get(id).cloned()
    }

    pub fn by_code(&self, code: &str) -> Option<Arc<Comp>> {
        self.comps.read().unwrap().values().find(|c| c.code.eq_ignore_ascii_case(code)).cloned()
    }

    pub fn all(&self) -> Vec<Arc<Comp>> {
        let mut out: Vec<_> = self.comps.read().unwrap().values().cloned().collect();
        out.sort_by(|a, b| a.code.cmp(&b.code));
        out
    }

    pub fn setting(&self, k: &str) -> Option<String> {
        self.db().query_row("SELECT v FROM settings WHERE k = ?1", [k], |r| r.get(0)).optional().ok().flatten()
    }

    pub fn set_setting(&self, k: &str, v: &str) -> store::Result<()> {
        self.db()
            .execute("INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [k, v])?;
        Ok(())
    }

    /// Addresses phones can use to reach this PC.
    pub fn addresses(&self) -> Vec<String> {
        let mut out: Vec<std::net::Ipv4Addr> = if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|i| match i.ip() {
                std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local() => Some(ip),
                _ => None,
            })
            .collect();
        // Home and hotspot routers use 192.168; virtual adapters mostly do not.
        out.sort_by_key(|ip| (ip.octets()[0] != 192, *ip));
        out.dedup();
        out.into_iter().map(|ip| format!("http://{ip}:{}", self.port)).collect()
    }

    pub fn describe(&self) -> Value {
        json!({
            "addresses": self.addresses(),
            "dataDir": self.data.display().to_string(),
            "backupDir": self.data.join("backups").display().to_string(),
            "extraBackupDir": self.setting("extraBackupDir"),
            "backupError": self.setting("backupError").filter(|e| !e.is_empty()),
            "lastBackup": self.setting("lastBackup").and_then(|t| t.parse::<i64>().ok()),
            "comps": self.all().iter().map(|c| {
                let (name, seq, devices) = {
                    let s = c.store();
                    (s.name().unwrap_or_default(), s.max_seq().unwrap_or(0), c.devices.describe(&s))
                };
                json!({
                    "id": c.id,
                    "code": c.code,
                    "name": name,
                    "cloud": c.link.lock().unwrap().as_ref().map(|l| l.describe(seq)),
                    "devices": devices,
                })
            }).collect::<Vec<_>>(),
        })
    }
}

pub struct Running {
    pub port: u16,
    hub: Arc<Hub>,
    server: tokio::task::JoinHandle<io::Result<()>>,
}

impl Running {
    pub async fn wait(self) -> io::Result<()> {
        self.server.await.map_err(io::Error::other)?
    }

    /// Write a last backup before the app closes.
    pub fn back_up_now(&self) {
        backup::all(&self.hub);
    }

    /// Phones and other computers connected at this moment.
    pub fn devices(&self) -> usize {
        self.hub.all().iter().map(|c| c.devices.others_online()).sum()
    }
}

/// Start serving on every network interface. Tries the next few ports if the first is taken.
pub async fn start(data: PathBuf, port: u16, shell: Option<Arc<dyn Shell>>) -> io::Result<Running> {
    let mut listener = Err(io::Error::other("no port tried"));
    for p in port..port.saturating_add(10) {
        listener = TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], p))).await;
        if listener.is_ok() {
            break;
        }
    }
    let listener = listener?;
    let port = listener.local_addr()?.port();
    let hub = Hub::open(data, port, shell)?;
    tokio::spawn(backup::keep_backed_up(Arc::downgrade(&hub)));
    let app = api::router(hub.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let server = tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(Running { port, hub, server })
}

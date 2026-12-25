//! Which phones and computers have been in touch since the program started. Only for showing on the
//! scoring PC, so it is kept in memory and nothing depends on it.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Mutex, MutexGuard};

use axum::http::{header, HeaderMap};
use serde_json::{json, Value};

use crate::store::{now, Session, Store};

/// Open pages say something every 45 seconds. A phone that walked away never says goodbye.
const SILENT: i64 = 100_000;

struct Device {
    kind: &'static str,
    /// On this PC itself.
    here: bool,
    /// Open connections: the same sign-in can be open in two windows.
    open: usize,
    seen: i64,
}

impl Device {
    fn online(&self) -> bool {
        self.open > 0 && now() - self.seen < SILENT
    }
}

/// By session, so one person with two phones counts as two.
#[derive(Default)]
pub struct Devices(Mutex<HashMap<String, Device>>);

impl Devices {
    fn list(&self) -> MutexGuard<'_, HashMap<String, Device>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn met(&self, session: &str, peer: &SocketAddr, headers: &HeaderMap) {
        let agent = headers.get(header::USER_AGENT).and_then(|h| h.to_str().ok()).unwrap_or("");
        let fresh = Device { kind: kind(agent), here: peer.ip().is_loopback(), open: 0, seen: now() };
        self.list().entry(session.to_owned()).or_insert(fresh).seen = now();
    }

    pub fn opened(&self, session: &str) {
        if let Some(d) = self.list().get_mut(session) {
            d.open += 1;
            d.seen = now();
        }
    }

    pub fn alive(&self, session: &str) {
        if let Some(d) = self.list().get_mut(session) {
            d.seen = now();
        }
    }

    pub fn closed(&self, session: &str) {
        if let Some(d) = self.list().get_mut(session) {
            d.open = d.open.saturating_sub(1);
        }
    }

    /// How many are connected now, without this PC itself.
    pub fn others_online(&self) -> usize {
        self.list().values().filter(|d| !d.here && d.online()).count()
    }

    /// Connected ones first, then whoever was here last. Leaves out sessions that have ended.
    pub fn describe(&self, store: &Store) -> Vec<Value> {
        let list = self.list();
        let mut all: Vec<_> = list.iter().collect();
        all.sort_by_key(|(_, d)| (!d.online(), -d.seen));
        all.into_iter()
            .filter_map(|(session, d)| {
                let Ok(Some(Session::Member(member))) = store.session(session) else { return None };
                let person = store.data("member", &member).ok()?;
                Some(json!({ "name": person["name"], "kind": d.kind, "here": d.here, "online": d.online(), "seen": d.seen }))
            })
            .collect()
    }
}

fn kind(agent: &str) -> &'static str {
    // In this order: Android phones also say Linux, and iPhones also say Mac OS.
    const KINDS: [(&str, &str); 7] = [
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("Windows", "Windows PC"),
        ("Macintosh", "Mac"),
        ("CrOS", "Chromebook"),
        ("Linux", "Linux PC"),
    ];
    KINDS.iter().find(|(part, _)| agent.contains(part)).map_or("Other device", |(_, name)| name)
}

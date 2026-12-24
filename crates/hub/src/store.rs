//! One competition's log and everything derived from it, in one SQLite file.
//! The tables and answers are the same as packages/core/src/server/store.ts.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::permissions::{can_read, refuse, Role, WriteContext, SECRET};
use crate::secrets::random_id;

pub const PULL_LIMIT: usize = 1000;
pub const PUSH_LIMIT: usize = 200;
const EVENT_SIZE_LIMIT: usize = 256 * 1024;
/// Marks events that came from the cloud, so they are not sent straight back.
const FROM_CLOUD: &str = "@cloud";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  hlc TEXT NOT NULL UNIQUE,
  entity TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,
  parents TEXT NOT NULL,
  actor TEXT NOT NULL,
  device TEXT NOT NULL,
  at INTEGER NOT NULL,
  via TEXT,
  received INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_key ON events (entity, key);
CREATE TABLE IF NOT EXISTS docs (
  entity TEXT NOT NULL,
  key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  doc TEXT NOT NULL,
  PRIMARY KEY (entity, key)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS docs_seq ON docs (seq);
CREATE TABLE IF NOT EXISTS hubs (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS attempts (who TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS quarantine (
  hlc TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  reason TEXT NOT NULL,
  received INTEGER NOT NULL) WITHOUT ROWID;
";

pub type Result<T> = std::result::Result<T, rusqlite::Error>;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub hlc: String,
    pub entity: String,
    pub key: String,
    #[serde(default)]
    pub data: Value,
    pub parents: Vec<String>,
    pub actor: String,
    pub device: String,
    pub at: i64,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn hlc_ok(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 25
        && b.len() <= 43
        && b[..13].iter().all(u8::is_ascii_digit)
        && b[13] == b'-'
        && b[14..18].iter().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
        && b[18] == b'-'
        && b[19..].iter().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'z'))
}

/// Read an event sent by a client, or say what is wrong with it.
pub fn parse_event(raw: &Value) -> std::result::Result<Event, &'static str> {
    if !raw.is_object() || !raw["parents"].is_array() {
        return Err("bad-event");
    }
    let e: Event = serde_json::from_value(raw.clone()).map_err(|_| "bad-event")?;
    // A parent must be older, which also rules out cycles.
    if !hlc_ok(&e.hlc) || e.parents.len() > 64 || e.parents.iter().any(|p| *p >= e.hlc) {
        return Err("bad-event");
    }
    if e.data.to_string().len() > EVENT_SIZE_LIMIT {
        return Err("too-big");
    }
    Ok(e)
}

/// Hybrid logical clock; see packages/core/src/hlc.ts.
struct Clock {
    ms: i64,
    counter: u32,
    node: String,
}

impl Clock {
    fn next(&mut self) -> String {
        let wall = now();
        if wall > self.ms {
            self.ms = wall;
            self.counter = 0;
        } else {
            self.counter += 1;
            if self.counter > 0xffff {
                self.ms += 1;
                self.counter = 0;
            }
        }
        format!("{:013}-{:04x}-{}", self.ms, self.counter, self.node)
    }

    fn observe(&mut self, hlc: &str) {
        let (Some(ms), Some(counter)) = (
            hlc.get(..13).and_then(|s| s.parse::<i64>().ok()),
            hlc.get(14..18).and_then(|s| u32::from_str_radix(s, 16).ok()),
        ) else {
            return;
        };
        if (ms, counter) > (self.ms, self.counter) {
            self.ms = ms;
            self.counter = counter;
        }
    }
}

/// Equal in meaning: key order and 1 versus 1.0 do not matter.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

struct Version {
    hlc: String,
    data: Value,
    parents: Vec<String>,
    actor: String,
    at: i64,
}

/// See foldKey in packages/core/src/fold.ts.
fn fold(entity: &str, key: &str, mut versions: Vec<Version>) -> Value {
    versions.sort_by(|a, b| b.hlc.cmp(&a.hlc));
    let replaced: HashSet<&str> = versions.iter().flat_map(|v| v.parents.iter().map(String::as_str)).collect();
    let mut heads: Vec<&Version> = versions.iter().filter(|v| !replaced.contains(v.hlc.as_str())).collect();
    if heads.is_empty() {
        heads.push(&versions[0]);
    }
    let winner = heads[0];
    let mut agree = Vec::new();
    let mut alts = Vec::new();
    for v in &heads[1..] {
        if same(&v.data, &winner.data) {
            agree.push(json!(v.hlc));
        } else {
            alts.push(json!({ "hlc": v.hlc, "data": v.data, "actor": v.actor, "at": v.at }));
        }
    }
    let mut doc = json!({
        "entity": entity, "key": key, "hlc": winner.hlc, "data": winner.data, "actor": winner.actor, "at": winner.at,
    });
    if !agree.is_empty() {
        doc["same"] = Value::Array(agree);
    }
    if !alts.is_empty() {
        doc["alts"] = Value::Array(alts);
    }
    doc
}

pub struct Access {
    /// The member document with its id.
    pub me: Value,
    pub id: String,
    pub role: Role,
    pub scope: HashSet<String>,
    pub frozen: bool,
    pub judges_see_results: bool,
}

pub enum Session {
    Member(String),
    /// Another copy of this competition.
    Hub,
}

pub struct Store {
    db: Connection,
    clock: Clock,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        let db = Connection::open(path)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        // FULL: a mark that was acknowledged survives the plug being pulled.
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(SCHEMA)?;
        let last: Option<String> = db.query_row("SELECT MAX(hlc) FROM events", [], |r| r.get(0))?;
        let mut clock = Clock { ms: 0, counter: 0, node: format!("srv{}", random_id(9)) };
        if let Some(last) = last {
            clock.observe(&last);
        }
        Ok(Store { db, clock })
    }

    pub fn init(&mut self, id: &str, code: &str) -> Result<()> {
        self.set_meta("id", id)?;
        self.set_meta("code", code)?;
        if self.meta("epoch")?.is_none() {
            self.set_meta("epoch", &random_id(8))?;
        }
        Ok(())
    }

    pub fn meta(&self, k: &str) -> Result<Option<String>> {
        self.db.query_row("SELECT v FROM meta WHERE k = ?1", [k], |r| r.get(0)).optional()
    }

    pub fn set_meta(&self, k: &str, v: &str) -> Result<()> {
        self.db.execute("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [k, v])?;
        Ok(())
    }

    /// Run several changes as one: all of them happen or none do.
    pub fn atomically<T, E: From<rusqlite::Error>>(
        &mut self,
        f: impl FnOnce(&mut Store) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        match f(self) {
            Ok(v) => {
                self.db.execute_batch("COMMIT")?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.db.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    fn doc(&self, entity: &str, key: &str) -> Result<Option<Value>> {
        let text: Option<String> = self
            .db
            .prepare_cached("SELECT doc FROM docs WHERE entity = ?1 AND key = ?2")?
            .query_row([entity, key], |r| r.get(0))
            .optional()?;
        Ok(text.map(|t| parse(&t)))
    }

    /// Current data for one thing. Null when it was deleted or never existed.
    pub fn data(&self, entity: &str, key: &str) -> Result<Value> {
        Ok(self.doc(entity, key)?.map(|mut d| d["data"].take()).unwrap_or(Value::Null))
    }

    /// (key, data) of everything of one kind that still exists.
    pub fn all_of(&self, entity: &str) -> Result<Vec<(String, Value)>> {
        let mut q = self.db.prepare_cached("SELECT key, doc FROM docs WHERE entity = ?1")?;
        let rows = q.query_map([entity], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (key, doc) = row?;
            let data = parse(&doc)["data"].take();
            if !data.is_null() {
                out.push((key, data));
            }
        }
        Ok(out)
    }

    pub fn name(&self) -> Result<String> {
        Ok(self.data("comp", "main")?["name"].as_str().unwrap_or("Competition").to_owned())
    }

    pub fn max_seq(&self) -> Result<i64> {
        Ok(self.db.query_row("SELECT MAX(seq) FROM events", [], |r| r.get::<_, Option<i64>>(0))?.unwrap_or(0))
    }

    pub fn access(&self, id: &str) -> Result<Option<Access>> {
        let mut me = self.data("member", id)?;
        let Some(role) = me["role"].as_str().and_then(Role::parse) else { return Ok(None) };
        if me["active"] != json!(true) {
            return Ok(None);
        }
        let mut scope = HashSet::new();
        if role.is_scoped() {
            let grants: HashSet<&str> =
                me["activities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            for (key, a) in self.all_of("activity")? {
                let section = a["sectionId"].as_str().is_some_and(|s| grants.contains(format!("s:{s}").as_str()));
                if section || grants.contains("*") || grants.contains(key.as_str()) {
                    scope.insert(key);
                }
            }
        }
        let settings = self.data("comp", "main")?;
        me["id"] = json!(id);
        Ok(Some(Access {
            me,
            id: id.to_owned(),
            role,
            scope,
            frozen: settings["frozen"] == json!(true),
            judges_see_results: settings["judgesSeeResults"] == json!(true),
        }))
    }

    pub fn has(&self, hlc: &str) -> Result<bool> {
        self.db.prepare_cached("SELECT 1 FROM events WHERE hlc = ?1")?.exists([hlc])
    }

    /// Add an event to the log. False when it was already there.
    pub fn append(&mut self, e: &Event, via: Option<&str>) -> Result<bool> {
        if self.has(&e.hlc)? {
            return Ok(false);
        }
        self.db
            .prepare_cached(
                "INSERT INTO events (hlc, entity, key, data, parents, actor, device, at, via, received)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?
            .execute(params![
                e.hlc,
                e.entity,
                e.key,
                e.data.to_string(),
                json!(e.parents).to_string(),
                e.actor,
                e.device,
                e.at,
                via,
                now()
            ])?;
        let seq = self.db.last_insert_rowid();
        self.clock.observe(&e.hlc);
        let versions = {
            let mut q = self
                .db
                .prepare_cached("SELECT hlc, data, parents, actor, at FROM events WHERE entity = ?1 AND key = ?2")?;
            let rows = q.query_map([&e.entity, &e.key], |r| {
                Ok(Version {
                    hlc: r.get(0)?,
                    data: parse(&r.get::<_, String>(1)?),
                    parents: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
                    actor: r.get(3)?,
                    at: r.get(4)?,
                })
            })?;
            rows.collect::<Result<Vec<_>>>()?
        };
        self.db
            .prepare_cached(
                "INSERT INTO docs (entity, key, seq, doc) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (entity, key) DO UPDATE SET seq = excluded.seq, doc = excluded.doc",
            )?
            .execute(params![e.entity, e.key, seq, fold(&e.entity, &e.key, versions).to_string()])?;
        Ok(true)
    }

    /// Make a change on this PC itself, for example adding a judge.
    pub fn write(&mut self, entity: &str, key: &str, data: Value, actor: &str) -> Result<()> {
        let mut parents = Vec::new();
        if let Some(doc) = self.doc(entity, key)? {
            parents.push(doc["hlc"].as_str().unwrap_or("").to_owned());
            parents.extend(doc["same"].as_array().into_iter().flatten().filter_map(|h| h.as_str().map(str::to_owned)));
            self.clock.observe(&parents[0]);
        }
        let e = Event {
            hlc: self.clock.next(),
            entity: entity.to_owned(),
            key: key.to_owned(),
            data,
            parents,
            actor: actor.to_owned(),
            device: "server".to_owned(),
            at: now(),
        };
        self.append(&e, None)?;
        Ok(())
    }

    /// Take in a batch from a phone, then answer with everything it has not seen.
    /// None when the member may no longer sign in.
    pub fn sync(&mut self, member: &str, cursor: &str, events: &[Value]) -> Result<Option<Value>> {
        let (acked, rejected) = self.atomically(|s| s.push(member, events))?;
        let Some(access) = self.access(member)? else { return Ok(None) };

        let epoch = self.meta("epoch")?.unwrap_or_default();
        let max = self.max_seq()?;
        let view = fingerprint(&access);
        let mut parts = cursor.split('.');
        let (c_epoch, c_view) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let c_seq: i64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        // A cursor ahead of the log means this server was restored from an older copy.
        let resend = !cursor.is_empty() && (c_epoch != epoch || c_seq > max);
        let reset = cursor.is_empty() || resend || c_view != view;

        let mut q = self
            .db
            .prepare_cached("SELECT entity, key, seq, doc FROM docs WHERE seq > ?1 ORDER BY seq LIMIT ?2")?;
        let rows = q
            .query_map(params![if reset { 0 } else { c_seq }, PULL_LIMIT as i64], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?))
            })?
            .collect::<Result<Vec<_>>>()?;
        let more = rows.len() == PULL_LIMIT;
        let to = if more { rows[rows.len() - 1].2 } else { max };
        let docs: Vec<Value> = rows
            .iter()
            .filter(|(entity, key, ..)| {
                can_read(access.role, &access.scope, access.judges_see_results, entity, key)
            })
            .map(|(.., doc)| parse(doc))
            .collect();
        Ok(Some(json!({
            "cursor": format!("{epoch}.{view}.{to}"),
            "reset": reset,
            "resend": resend,
            "more": more,
            "docs": docs,
            "acked": acked,
            "rejected": rejected,
            "me": access.me,
            "time": now(),
        })))
    }

    fn push(&mut self, member: &str, events: &[Value]) -> Result<(Vec<String>, Vec<Value>)> {
        let mut acked = Vec::new();
        let mut rejected = Vec::new();
        let mut access = self.access(member)?;
        for raw in events {
            let e = match parse_event(raw) {
                Ok(e) => e,
                Err(reason) => {
                    rejected.push(json!({ "hlc": raw["hlc"].as_str().unwrap_or(""), "reason": reason }));
                    continue;
                }
            };
            if self.has(&e.hlc)? {
                acked.push(e.hlc);
                continue;
            }
            let reason = match &access {
                None => Some("not-allowed"),
                Some(a) => refuse(
                    &WriteContext {
                        role: a.role,
                        id: member,
                        scope: &a.scope,
                        frozen: a.frozen,
                        activity_status: &|id| {
                            self.data("activity", id).ok().and_then(|d| d["status"].as_str().map(str::to_owned))
                        },
                        sheet_verified: &|key| {
                            self.data("sheet", key).is_ok_and(|d| d["status"].as_str() == Some("verified"))
                        },
                    },
                    &e,
                ),
            };
            if let Some(reason) = reason {
                // Refused is not the same as lost: an admin can look at it and let it in.
                self.db.execute(
                    "INSERT INTO quarantine (hlc, event, reason, received) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (hlc) DO NOTHING",
                    params![e.hlc, json!(e).to_string(), reason, now()],
                )?;
                rejected.push(json!({ "hlc": e.hlc, "reason": reason }));
                continue;
            }
            self.append(&e, (e.actor != member).then_some(member))?;
            if e.entity == "activity" || e.entity == "comp" {
                access = self.access(member)?;
            }
            acked.push(e.hlc);
        }
        Ok((acked, rejected))
    }

    /// Exchange raw history with another trusted copy of this competition.
    pub fn replicate(&mut self, cursor: &str, events: &[Value]) -> Result<Value> {
        let acked = self.atomically(|s| -> Result<Vec<String>> {
            let mut ok = Vec::new();
            for raw in events {
                if let Ok(e) = parse_event(raw) {
                    s.append(&e, None)?;
                    ok.push(e.hlc);
                }
            }
            Ok(ok)
        })?;
        let epoch = self.meta("epoch")?.unwrap_or_default();
        let max = self.max_seq()?;
        let (c_epoch, c_seq) = cursor.split_once('.').unwrap_or((cursor, "0"));
        let c_seq: i64 = c_seq.parse().unwrap_or(0);
        let resend = !cursor.is_empty() && (c_epoch != epoch || c_seq > max);
        let from = if cursor.is_empty() || resend { 0 } else { c_seq };
        let rows = self.events_after(from, PULL_LIMIT, true)?;
        let more = rows.len() == PULL_LIMIT;
        let to = if more { rows[rows.len() - 1].0 } else { max };
        let sent: HashSet<&String> = acked.iter().collect();
        let out: Vec<&Event> = rows.iter().map(|(_, e)| e).filter(|e| !sent.contains(&e.hlc)).collect();
        Ok(json!({
            "cursor": format!("{epoch}.{to}"),
            "resend": resend,
            "more": more,
            "events": out,
            "acked": acked,
            "time": now(),
        }))
    }

    /// Apply history received from the cloud. Returns how many events were new.
    pub fn apply_from_cloud(&mut self, events: &[Value]) -> Result<usize> {
        self.atomically(|s| {
            let mut new = 0;
            for raw in events {
                if let Ok(e) = parse_event(raw) {
                    new += s.append(&e, Some(FROM_CLOUD))? as usize;
                }
            }
            Ok(new)
        })
    }

    /// Events in the order this PC received them. `all` includes those that came from the cloud.
    pub fn events_after(&self, seq: i64, limit: usize, all: bool) -> Result<Vec<(i64, Event)>> {
        let mut q = self.db.prepare_cached(
            "SELECT * FROM events WHERE seq > ?1 AND (?2 OR via IS NULL OR via <> ?3) ORDER BY seq LIMIT ?4",
        )?;
        let rows = q.query_map(params![seq, all, FROM_CLOUD, limit as i64], |r| Ok((r.get("seq")?, to_event(r)?)))?;
        rows.collect()
    }

    pub fn history(&self, entity: &str, key: &str) -> Result<Vec<Value>> {
        let mut q = self.db.prepare_cached("SELECT * FROM events WHERE entity = ?1 AND key = ?2 ORDER BY hlc DESC")?;
        let rows = q.query_map([entity, key], to_entry)?;
        rows.collect()
    }

    /// Latest marks captured, newest first. With `scope`, only those for these activities.
    pub fn recent(&self, limit: usize, scope: Option<&HashSet<String>>) -> Result<Vec<Value>> {
        let mut q = self.db.prepare_cached(
            "SELECT * FROM events WHERE entity IN ('score', 'sheet', 'match', 'penalty')
             AND (?1 IS NULL OR substr(key, 1, instr(key, '/') - 1) IN (SELECT value FROM json_each(?1))) ORDER BY seq DESC LIMIT ?2",
        )?;
        let rows = q.query_map(params![scope.map(|s| json!(s).to_string()), limit as i64], to_entry)?;
        rows.collect()
    }

    pub fn quarantined(&self) -> Result<Vec<Value>> {
        let mut q = self.db.prepare_cached("SELECT event, reason, received FROM quarantine ORDER BY received")?;
        let rows = q.query_map([], |r| {
            Ok(json!({
                "event": parse(&r.get::<_, String>(0)?),
                "reason": r.get::<_, String>(1)?,
                "receivedAt": r.get::<_, i64>(2)?,
            }))
        })?;
        rows.collect()
    }

    pub fn settle_quarantine(&mut self, hlc: &str, accept: bool, by: &str) -> Result<bool> {
        self.atomically(|s| {
            let text: Option<String> =
                s.db.query_row("SELECT event FROM quarantine WHERE hlc = ?1", [hlc], |r| r.get(0)).optional()?;
            let Some(text) = text else { return Ok(false) };
            if let (true, Ok(e)) = (accept, parse_event(&parse(&text))) {
                if e.entity != "member" && !SECRET.contains(&e.entity.as_str()) {
                    s.append(&e, Some(by))?;
                }
            }
            s.db.execute("DELETE FROM quarantine WHERE hlc = ?1", [hlc])?;
            Ok(true)
        })
    }

    pub fn add_session(&mut self, hash: &str, member: &str, label: &str) -> Result<()> {
        let label: String = label.chars().take(80).collect();
        self.write("session", hash, json!({ "member": member, "label": label }), member)
    }

    /// A link to another copy is only good here, so it stays out of the shared log.
    pub fn add_hub(&self, hash: &str, label: &str) -> Result<()> {
        let label: String = label.chars().take(80).collect();
        self.db.execute("INSERT INTO hubs (hash, label, created) VALUES (?1, ?2, ?3)", params![hash, label, now()])?;
        Ok(())
    }

    pub fn session(&self, hash: &str) -> Result<Option<Session>> {
        if self.db.prepare_cached("SELECT 1 FROM hubs WHERE hash = ?1")?.exists([hash])? {
            return Ok(Some(Session::Hub));
        }
        Ok(self.data("session", hash)?["member"].as_str().map(|m| Session::Member(m.to_owned())))
    }

    pub fn end_session(&mut self, hash: &str, by: &str) -> Result<()> {
        if !self.data("session", hash)?.is_null() {
            self.write("session", hash, Value::Null, by)?;
        }
        Ok(())
    }

    /// Sign a person out everywhere.
    pub fn end_sessions_of(&mut self, member: &str, by: &str) -> Result<()> {
        for (hash, s) in self.all_of("session")? {
            if s["member"].as_str() == Some(member) {
                self.write("session", &hash, Value::Null, by)?;
            }
        }
        Ok(())
    }

    /// Milliseconds until this name may try again.
    pub fn locked_for(&self, who: &str) -> Result<i64> {
        let until: Option<i64> =
            self.db.query_row("SELECT until FROM attempts WHERE who = ?1", [who], |r| r.get(0)).optional()?;
        Ok((until.unwrap_or(0) - now()).max(0))
    }

    pub fn login_failed(&self, who: &str) -> Result<()> {
        let fails: i64 = self
            .db
            .query_row("SELECT fails FROM attempts WHERE who = ?1", [who], |r| r.get(0))
            .optional()?
            .unwrap_or(0)
            + 1;
        // Five free tries, then 30 s doubling to at most 15 min.
        let wait = if fails < 5 { 0 } else { (30_000 << (fails - 5).min(10)).min(15 * 60_000) };
        self.db.execute(
            "INSERT INTO attempts (who, fails, until) VALUES (?1, ?2, ?3)
             ON CONFLICT (who) DO UPDATE SET fails = excluded.fails, until = excluded.until",
            params![who, fails, now() + wait],
        )?;
        Ok(())
    }

    pub fn login_worked(&self, who: &str) -> Result<()> {
        self.db.execute("DELETE FROM attempts WHERE who = ?1", [who])?;
        Ok(())
    }

    /// Complete history in the portable backup format.
    pub fn backup(&self, with_sign_ins: bool) -> Result<Value> {
        let events: Vec<Event> = self
            .events_after(0, i64::MAX as usize, true)?
            .into_iter()
            .map(|(_, e)| e)
            .filter(|e| with_sign_ins || !SECRET.contains(&e.entity.as_str()))
            .collect();
        Ok(json!({
            "format": "trophybase.backup/1",
            "compId": self.meta("id")?,
            "code": self.meta("code")?,
            "name": self.name()?,
            "exportedAt": now(),
            "events": events,
        }))
    }
}

/// Changes whenever what this member may see changes, which makes their phone start afresh.
fn fingerprint(a: &Access) -> String {
    let scope: BTreeSet<&String> = a.scope.iter().collect();
    let text = format!("{:?}|{}|{:?}", a.role, a.judges_see_results, scope);
    crate::secrets::sha256(&text)[..10].to_owned()
}

fn parse(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

fn to_event(r: &Row) -> Result<Event> {
    Ok(Event {
        hlc: r.get("hlc")?,
        entity: r.get("entity")?,
        key: r.get("key")?,
        data: parse(&r.get::<_, String>("data")?),
        parents: serde_json::from_str(&r.get::<_, String>("parents")?).unwrap_or_default(),
        actor: r.get("actor")?,
        device: r.get("device")?,
        at: r.get("at")?,
    })
}

fn to_entry(r: &Row) -> Result<Value> {
    let mut entry: Map<String, Value> = match json!(to_event(r)?) {
        Value::Object(o) => o,
        _ => Map::new(),
    };
    entry.insert("receivedAt".into(), json!(r.get::<_, i64>("received")?));
    if let Some(via) = r.get::<_, Option<String>>("via")?.filter(|v| v != FROM_CLOUD) {
        entry.insert("via".into(), json!(via));
    }
    Ok(Value::Object(entry))
}

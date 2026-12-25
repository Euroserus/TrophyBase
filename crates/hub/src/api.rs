//! The same web API as the Cloudflare Worker (apps/cloud and packages/core/src/server/handler.ts).

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use tokio::sync::broadcast::error::RecvError;

use crate::local::{self, is_local, is_ours};
use crate::permissions::{beyond_head, can_read, Role, CONFIG, SECRET};
use crate::secrets::{check_password, hash_password, hex, new_token, random_bytes, random_id, same_text, sha256};
use crate::store::{now, Access, Session, PULL_LIMIT, PUSH_LIMIT};
use crate::{web, Comp, Hub};

pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> ApiError {
        ApiError { status, code, message: message.into() }
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> ApiError {
        eprintln!("database: {e}");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "server", format!("The scoring PC could not save or read its data: {e}"))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.code, "message": self.message }))).into_response()
    }
}

pub type Answer = Result<Json<Value>, ApiError>;

pub fn router(hub: Arc<Hub>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/comps", post(create))
        .route("/api/login", post(login))
        .route("/api/public/{code}", get(public))
        .route("/api/templates", get(|| async { Json(json!([])) }))
        .route("/api/c/{id}/ws", get(subscribe))
        .route("/api/c/{id}/{action}", any(comp_action))
        .route("/api/{*rest}", any(|| async { not_found() }))
        .nest("/hub", local::router(hub.clone()))
        .fallback(web::serve)
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(hub)
}

fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not-found", "Nothing here.")
}

fn bad(code: &'static str, message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, code, message)
}

fn no_comp() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "no-comp", "No competition here uses that code.")
}

pub fn body(raw: &Bytes) -> Result<Value, ApiError> {
    serde_json::from_slice(raw).map_err(|_| bad("bad-json", "The request could not be read."))
}

pub fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or("").to_owned()
}

pub fn code_ok(code: &str) -> bool {
    (3..=12).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn check_username(name: &str) -> Result<(), ApiError> {
    let b = name.as_bytes();
    let plain = |c: &u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    let ok = (2..=32).contains(&b.len()) && plain(&b[0]) && b.iter().all(|c| plain(c) || matches!(c, b'.' | b'_' | b'-'));
    if ok {
        Ok(())
    } else {
        Err(bad("bad-username", "Usernames are 2 to 32 lower-case letters, digits, dots or dashes."))
    }
}

fn check_new_password(p: &str) -> Result<(), ApiError> {
    if (6..=200).contains(&p.chars().count()) {
        Ok(())
    } else {
        Err(bad("bad-password", "The password needs at least 6 characters."))
    }
}

/// Hashing takes a noticeable moment, so keep it off the threads that serve everyone else.
async fn hash(password: String) -> Value {
    tokio::task::spawn_blocking(move || hash_password(&password)).await.expect("hashing does not panic")
}

async fn health(State(hub): State<Arc<Hub>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Json<Value> {
    let comps: Vec<Value> = hub
        .all()
        .iter()
        .map(|c| json!({ "code": c.code, "name": c.store().name().unwrap_or_default() }))
        .collect();
    Json(json!({
        "ok": true,
        "kind": "hub",
        "version": env!("CARGO_PKG_VERSION"),
        "time": now(),
        "accountNeeded": false,
        "local": is_local(&peer, &headers),
        "comps": comps,
    }))
}

async fn create(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, ApiError> {
    if !is_ours(&peer, &headers) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "not-local", "New competitions are made on the scoring PC itself."));
    }
    let r = body(&raw)?;
    let (name, code, owner) = (text(&r, "name").trim().to_owned(), text(&r, "code"), &r["owner"]);
    if name.is_empty() {
        return Err(bad("bad-name", "Give the competition a name."));
    }
    if !code_ok(&code) {
        return Err(bad("bad-code", "The competition code must be 3 to 12 letters and digits."));
    }
    let docs = r["docs"].as_array().filter(|docs| {
        docs.iter().all(|d| d["entity"].as_str().is_some_and(|e| CONFIG.contains(&e)) && d["key"].is_string())
    });
    let docs = docs.ok_or_else(|| bad("bad-docs", "The template could not be read."))?;
    if text(owner, "name").trim().is_empty() {
        return Err(bad("bad-name", "Enter your own name."));
    }
    check_username(&text(owner, "username"))?;
    check_new_password(&text(owner, "password"))?;
    let mut cred = hash(text(owner, "password")).await;
    cred["badge"] = Value::Null;

    let comp = hub.add(&random_id(16), &code)?.ok_or_else(|| {
        ApiError::new(StatusCode::CONFLICT, "code-taken", format!("The code {code} is already in use. Choose another."))
    })?;
    let owner_id = random_id(12);
    let filled = comp.store().atomically(|s| -> Result<(), ApiError> {
        let member = json!({ "name": text(owner, "name").trim(), "username": owner["username"], "role": "owner", "active": true });
        s.write("member", &owner_id, member, &owner_id)?;
        s.write("cred", &owner_id, cred, &owner_id)?;
        let mut named = false;
        for d in docs {
            let entity = d["entity"].as_str().unwrap_or("");
            let mut data = d["data"].clone();
            if entity == "comp" {
                data["name"] = json!(name);
                named = true;
            }
            s.write(entity, d["key"].as_str().unwrap_or(""), data, &owner_id)?;
        }
        if !named {
            let settings = json!({ "name": name, "ties": "standard", "decimals": 0, "judgesSeeResults": false, "frozen": false });
            s.write("comp", "main", settings, &owner_id)?;
        }
        Ok(())
    });
    if let Err(e) = filled {
        hub.discard(&comp);
        return Err(e);
    }
    comp.announce();
    Ok((StatusCode::CREATED, start_session(&comp, &owner_id, "Created here")?).into_response())
}

fn start_session(comp: &Comp, member: &str, label: &str) -> Answer {
    let mut store = comp.store();
    let access = store.access(member)?.ok_or_else(signed_out)?;
    let token = new_token();
    store.add_session(&sha256(&token), member, label)?;
    Ok(Json(json!({
        "token": token, "compId": comp.id, "code": comp.code, "name": store.name()?, "me": access.me,
    })))
}

fn signed_out() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "signed-out", "Sign in again to continue.")
}

async fn login(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let r = body(&raw)?;
    let comp = hub.by_code(&text(&r, "code")).ok_or_else(no_comp)?;
    let wrong = |message: &str| ApiError::new(StatusCode::UNAUTHORIZED, "wrong-login", message);

    if r["secret"].is_string() {
        let member = text(&r, "memberId");
        let ok = {
            let store = comp.store();
            let badge = store.data("cred", &member)?["badge"].as_str().unwrap_or("").to_owned();
            !badge.is_empty() && same_text(&badge, &sha256(&text(&r, "secret"))) && store.access(&member)?.is_some()
        };
        if !ok {
            return Err(wrong("This badge no longer works. Ask for a new one."));
        }
        return start_session(&comp, &member, &text(&r, "label"));
    }

    let username = text(&r, "username").trim().to_lowercase();
    let password = text(&r, "password");
    let creds: Vec<(String, Value)> = {
        let store = comp.store();
        let mut out = Vec::new();
        for (id, m) in store.all_of("member")? {
            if m["active"] == json!(true) && m["username"] == json!(username) {
                out.push((id.clone(), store.data("cred", &id)?));
            }
        }
        if !out.is_empty() {
            let wait = store.locked_for(&username)?;
            if wait > 0 {
                return Err(ApiError::new(
                    StatusCode::TOO_MANY_REQUESTS,
                    "locked-out",
                    format!("Too many tries. Wait {} seconds, or use a QR badge.", (wait + 999) / 1000),
                ));
            }
            store.login_failed(&username)?; // counted before checking, so parallel guesses gain nothing
        }
        out
    };
    if creds.is_empty() {
        hash(password).await; // same delay, so names cannot be guessed by timing
        return Err(wrong("That name and password do not match."));
    }
    let found = tokio::task::spawn_blocking(move || creds.into_iter().find(|(_, c)| check_password(&password, c)).map(|(id, _)| id))
        .await
        .expect("hashing does not panic");
    match found {
        Some(id) => {
            comp.store().login_worked(&username)?;
            start_session(&comp, &id, &text(&r, "label"))
        }
        None => Err(wrong("That name and password do not match.")),
    }
}

async fn public(State(hub): State<Arc<Hub>>, Path(code): Path<String>) -> Answer {
    let comp = hub.by_code(&code).ok_or_else(no_comp)?;
    let store = comp.store();
    Ok(Json(json!({ "name": store.name()?, "results": store.data("published", "results")? })))
}

fn bearer(headers: &HeaderMap) -> String {
    let get = |name| headers.get(name).and_then(|h| h.to_str().ok()).unwrap_or("");
    if let Some(token) = get(header::AUTHORIZATION).strip_prefix("Bearer ") {
        return token.to_owned();
    }
    // Browsers cannot set headers on a WebSocket, so the token travels as a sub-protocol.
    let mut protocols = get(header::SEC_WEBSOCKET_PROTOCOL).split(',').map(str::trim);
    if protocols.next() == Some("trophybase") {
        return protocols.next().unwrap_or("").to_owned();
    }
    String::new()
}

async fn subscribe(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let comp = hub.comp(&id).ok_or_else(no_comp)?;
    let token = sha256(&bearer(&headers));
    let allowed = {
        let store = comp.store();
        match store.session(&token)? {
            Some(Session::Hub) => true,
            Some(Session::Member(member)) => store.access(&member)?.is_some(),
            None => false,
        }
    };
    if !allowed {
        return Err(signed_out());
    }
    comp.devices.met(&token, &peer, &headers);
    Ok(ws.protocols(["trophybase"]).on_upgrade(move |socket| async move {
        comp.devices.opened(&token);
        stream(socket, &comp, &token).await;
        comp.devices.closed(&token);
    }))
}

/// Tell one phone whenever there is something new to fetch.
async fn stream(mut socket: WebSocket, comp: &Comp, token: &str) {
    let mut changes = comp.changed.subscribe();
    loop {
        tokio::select! {
            change = changes.recv() => match change {
                Ok(()) | Err(RecvError::Lagged(_)) => {
                    // Several marks often land together; one nudge covers them all.
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    changes = changes.resubscribe();
                    if socket.send(Message::Text("poke".into())).await.is_err() { return }
                }
                Err(RecvError::Closed) => return,
            },
            message = socket.recv() => match message {
                Some(Ok(Message::Text(t))) if t.as_str() == "ping" => {
                    comp.devices.alive(token);
                    if socket.send(Message::Text("pong".into())).await.is_err() { return }
                }
                Some(Ok(_)) => {}
                _ => return,
            },
        }
    }
}

async fn comp_action(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((id, action)): Path<(String, String)>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
    raw: Bytes,
) -> Answer {
    let comp = hub.comp(&id).ok_or_else(no_comp)?;
    let token = sha256(&bearer(&headers));
    let session = comp.store().session(&token)?.ok_or_else(signed_out)?;
    let member = match session {
        Session::Member(m) => m,
        Session::Hub => {
            if action != "replicate" || method != Method::POST {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "not-allowed", "Not allowed."));
            }
            let r = body(&raw)?;
            let events = batch(&r, PULL_LIMIT)?;
            return changing(&comp, |s| Ok(s.replicate(r["cursor"].as_str().unwrap_or(""), events)?));
        }
    };

    let Some(access) = comp.store().access(&member)? else {
        comp.store().end_session(&token, &member)?;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "signed-out", "This account is no longer active."));
    };
    let need = |role: Role| {
        if access.role >= role {
            Ok(())
        } else {
            Err(ApiError::new(StatusCode::FORBIDDEN, "not-allowed", "Your role does not allow this."))
        }
    };

    match (method.as_str(), action.as_str()) {
        ("POST", "sync") => {
            comp.devices.met(&token, &peer, &headers);
            let r = body(&raw)?;
            let events = batch(&r, PUSH_LIMIT)?;
            changing(&comp, |s| s.sync(&member, r["cursor"].as_str().unwrap_or(""), events)?.ok_or_else(signed_out))
        }
        ("GET", "history") => {
            let entity = query.get("entity").map_or("", String::as_str);
            let key = query.get("key").map_or("", String::as_str);
            need(if entity == "member" { Role::Admin } else { Role::Head })?;
            if SECRET.contains(&entity) {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "not-allowed", "Not allowed."));
            }
            if !can_read(access.role, &access.scope, access.judges_see_results, entity, key) {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "not-allowed", "This belongs to another department."));
            }
            Ok(Json(json!(comp.store().history(entity, key)?)))
        }
        ("GET", "recent") => {
            need(Role::Head)?;
            let limit = query.get("limit").and_then(|l| l.parse().ok()).filter(|l| *l > 0).unwrap_or(100);
            let scope = (access.role.is_scoped() && !access.judges_see_results).then_some(&access.scope);
            Ok(Json(json!(comp.store().recent(limit.min(500), scope)?)))
        }
        ("GET", "quarantine") => {
            need(Role::Admin)?;
            Ok(Json(json!(comp.store().quarantined()?)))
        }
        ("POST", "quarantine") => {
            need(Role::Admin)?;
            let r = body(&raw)?;
            if !comp.store().settle_quarantine(&text(&r, "hlc"), r["accept"] == json!(true), &member)? {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "gone", "Somebody already dealt with this one."));
            }
            comp.announce();
            Ok(Json(json!({ "ok": true })))
        }
        ("POST", "members") => {
            need(Role::Head)?;
            let answer = save_member(&comp, &access, &body(&raw)?).await?;
            comp.announce();
            Ok(answer)
        }
        ("POST", "password") => {
            if access.me["site"] == json!(true) {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "site-admin", "You came in with your account on the website, so you have no password here."));
            }
            let password = text(&body(&raw)?, "password");
            check_new_password(&password)?;
            let secret = hash(password).await;
            let mut store = comp.store();
            let cred = merge(store.data("cred", &member)?, secret);
            store.write("cred", &member, cred, &member)?;
            drop(store);
            comp.announce();
            Ok(Json(json!({ "ok": true })))
        }
        ("POST", "logout") => {
            comp.store().end_session(&token, &member)?;
            Ok(Json(json!({ "ok": true })))
        }
        ("POST", "hubs") => {
            need(Role::Owner)?;
            let label = body(&raw)?["label"].as_str().unwrap_or("Scoring PC").to_owned();
            let key = new_token();
            comp.store().add_hub(&sha256(&key), &label)?;
            Ok(Json(json!({ "token": key })))
        }
        ("GET", "backup") => {
            need(Role::Admin)?;
            Ok(Json(comp.store().backup(access.role == Role::Owner)?))
        }
        _ => Err(not_found()),
    }
}

/// Do something to the store, and tell everyone if it added anything.
fn changing(comp: &Comp, f: impl FnOnce(&mut crate::store::Store) -> Result<Value, ApiError>) -> Answer {
    let mut store = comp.store();
    let before = store.max_seq()?;
    let answer = f(&mut store);
    let after = store.max_seq()?;
    drop(store);
    if before != after {
        comp.announce();
    }
    answer.map(Json)
}

fn batch(r: &Value, limit: usize) -> Result<&[Value], ApiError> {
    match r["events"].as_array() {
        Some(events) if events.len() <= limit => Ok(events),
        _ => Err(bad("bad-batch", "Too many changes at once.")),
    }
}

/// `new` on top of `old`, for password documents.
fn merge(old: Value, new: Value) -> Value {
    let mut out = match old {
        Value::Object(o) => o,
        _ => Map::from_iter([("salt", json!("")), ("iterations", json!(0)), ("hash", json!("")), ("badge", Value::Null)].map(|(k, v)| (k.to_owned(), v))),
    };
    if let Value::Object(n) = new {
        out.extend(n);
    }
    Value::Object(out)
}

async fn save_member(comp: &Comp, by: &Access, r: &Value) -> Answer {
    let username = text(r, "username").trim().to_lowercase();
    let name = text(r, "name").trim().to_owned();
    if name.is_empty() {
        return Err(bad("bad-name", "Enter a name."));
    }
    check_username(&username)?;
    let role = Role::parse(&text(r, "role")).ok_or_else(|| bad("bad-role", "Choose a role."))?;
    let password = r["password"].as_str().map(str::to_owned);
    if let Some(p) = &password {
        check_new_password(p)?;
    }
    let secret = match password {
        Some(p) => Some(hash(p).await),
        None => None,
    };

    let mut store = comp.store();
    let given_id = r["id"].as_str().map(str::to_owned);
    let existing = match &given_id {
        Some(id) => {
            let m = store.data("member", id)?;
            if m.is_null() {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "no-member", "That person no longer exists."));
            }
            Some(m)
        }
        None => None,
    };
    let old_role = existing.as_ref().and_then(|m| m["role"].as_str()).and_then(Role::parse);
    if existing.as_ref().is_some_and(|m| m["site"] == json!(true)) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "site-admin", "This is an administrator of the website. Only the website can remove them."));
    }
    if !by.role.can_manage(role) || old_role.is_some_and(|o| !by.role.can_manage(o)) {
        let message = if by.role == Role::Head { "A department head can only change judges." } else { "Only an owner can change owners and admins." };
        return Err(ApiError::new(StatusCode::FORBIDDEN, "not-allowed", message));
    }
    let active = r["active"] != json!(false);
    let elsewhere = existing.as_ref().map(|m| beyond_head(by, &m["activities"])).unwrap_or_default();
    if beyond_head(by, &r["activities"]) != elsewhere {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "not-your-department", "You can only assign judges to your own departments."));
    }
    if let Some(old) = existing.as_ref().filter(|_| !elsewhere.is_empty()) {
        let same = old["name"] == json!(name) && old["username"] == json!(username) && old["active"] == json!(active);
        if !same || secret.is_some() || r["badge"] == json!(true) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "not-your-department",
                "This judge also marks for another department, so only an admin can change more than your own activities.",
            ));
        }
    }
    let others: Vec<Value> = store
        .all_of("member")?
        .into_iter()
        .filter(|(id, m)| Some(id) != given_id.as_ref() && m["active"] == json!(true))
        .map(|(_, m)| m)
        .collect();
    if others.iter().any(|m| m["username"] == json!(username)) {
        return Err(ApiError::new(StatusCode::CONFLICT, "username-taken", format!("The username \"{username}\" is already in use.")));
    }
    if old_role == Some(Role::Owner) && (role != Role::Owner || !active) && !others.iter().any(|m| m["role"] == json!("owner") && m["site"] != json!(true)) {
        return Err(ApiError::new(StatusCode::CONFLICT, "last-owner", "Make somebody else an owner first."));
    }

    let id = given_id.unwrap_or_else(|| random_id(12));
    let mut member = json!({ "name": name, "username": username, "role": r["role"], "active": active });
    if role.is_scoped() {
        member["activities"] = json!(r["activities"].as_array().cloned().unwrap_or_default());
    }
    if existing.as_ref() != Some(&member) {
        store.write("member", &id, member, &by.id)?;
    }
    let badge = (r["badge"] == json!(true)).then(|| hex(&random_bytes::<16>()));
    let reset = secret.is_some();
    if reset || badge.is_some() {
        let mut cred = merge(store.data("cred", &id)?, secret.unwrap_or(Value::Null));
        if let Some(b) = &badge {
            cred["badge"] = json!(sha256(b));
        }
        store.write("cred", &id, cred, &by.id)?;
    }
    if existing.is_some() && (reset || !active) {
        store.end_sessions_of(&id, &by.id)?;
    }
    let mut answer = json!({ "id": id });
    if let Some(b) = badge {
        answer["badgeSecret"] = json!(b);
    }
    Ok(Json(answer))
}

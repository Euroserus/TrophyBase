//! Things only the person sitting at this PC may do: cloud links, backups and imports.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use reqwest::Url;
use serde_json::{json, Value};

use crate::api::{body, code_ok, text, ApiError, Answer};
use crate::cloud::{self, Link};
use crate::permissions::Role;
use crate::store::parse_event;
use crate::{access_import, account, backup, Comp, Hub};

pub fn router(hub: Arc<Hub>) -> Router<Arc<Hub>> {
    Router::new()
        .route("/info", get(info))
        .route("/link", post(link))
        .route("/upload", post(upload))
        .route("/unlink", post(unlink))
        .route("/settings", post(settings))
        .route("/backup", post(back_up))
        .route("/restore", post(restore))
        .route("/access", post(access))
        .route("/folder", post(folder))
        .route("/projector", post(projector))
        .route("/menu", post(menu))
        .nest("/account", account::router())
        .layer(DefaultBodyLimit::max(256 * 1024 * 1024))
        .route_layer(middleware::from_fn_with_state(hub, only_this_pc))
}

/// True for requests made on this PC itself.
pub fn is_local(peer: &SocketAddr, headers: &HeaderMap) -> bool {
    // The name matters too: a website could otherwise point its own domain at 127.0.0.1.
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |(n, _)| n);
    peer.ip().is_loopback() && (name == "localhost" || name == "127.0.0.1")
}

/// Asked for by our own page on this PC. Browsers will not let another website send this header
/// without asking us first.
pub fn is_ours(peer: &SocketAddr, headers: &HeaderMap) -> bool {
    is_local(peer, headers) && headers.contains_key("x-trophybase")
}

async fn only_this_pc(ConnectInfo(peer): ConnectInfo<SocketAddr>, request: Request, next: Next) -> Result<Response, ApiError> {
    if !is_ours(&peer, request.headers()) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "not-local", "This can only be done on the scoring PC itself."));
    }
    Ok(next.run(request).await)
}

async fn info(State(hub): State<Arc<Hub>>) -> Json<Value> {
    Json(hub.describe())
}

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "failed", message)
}

/// The site's own address, without any path. Only this PC itself may be asked without encryption.
pub fn cloud_url(r: &Value) -> Result<String, ApiError> {
    let url = Url::parse(text(r, "url").trim()).ok();
    let safe = url.filter(|u| u.scheme() == "https" || (u.scheme() == "http" && matches!(u.host_str(), Some("localhost" | "127.0.0.1"))));
    safe.map(|u| u.origin().ascii_serialization()).ok_or_else(|| bad("The cloud address must start with https://"))
}

fn connect(comp: &Comp, mut link: Link) -> Result<(), ApiError> {
    {
        let store = comp.store();
        // The other side may be brand new, so offer it everything we have, wherever it came from.
        link.resend_to = store.max_seq()?;
        link.save(&store)?;
    }
    *comp.link.lock().unwrap() = Some(link);
    comp.push.notify_one();
    Ok(())
}

/// Bring a competition that lives in the cloud onto this PC, or reconnect one that is here already.
async fn link(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let r = body(&raw)?;
    let url = cloud_url(&r)?;
    let code = text(&r, "code").to_uppercase();
    let session = cloud::post(
        &hub.http,
        &format!("{url}/api/login"),
        None,
        &json!({ "code": code, "username": text(&r, "username"), "password": text(&r, "password"), "label": "Scoring PC" }),
    )
    .await
    .map_err(bad)?;
    let (id, token) = (text(&session, "compId"), text(&session, "token"));
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) || !code_ok(&code) {
        return Err(bad("The server's answer could not be read."));
    }
    let key = cloud::post(&hub.http, &format!("{url}/api/c/{id}/hubs"), Some(&token), &json!({ "label": "Scoring PC" })).await;
    let _ = cloud::post(&hub.http, &format!("{url}/api/c/{id}/logout"), Some(&token), &json!({})).await;
    let key = key.map_err(|e| bad(format!("{e} Only an owner can link a scoring PC.")))?;
    let comp = match hub.comp(&id) {
        Some(c) => c,
        None => hub
            .add(&id, &code)?
            .ok_or_else(|| bad(format!("Another competition on this PC already uses the code {code}.")))?,
    };
    connect(&comp, Link::new(&url, &text(&key, "token")))?;
    Ok(Json(json!({ "compId": id })))
}

/// Copy a competition that was started here to the cloud for the first time.
async fn upload(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let r = body(&raw)?;
    let url = cloud_url(&r)?;
    let comp = hub.comp(&text(&r, "compId")).ok_or_else(|| bad("That competition is not on this PC."))?;
    let (owner, name) = (text(&r, "owner"), comp.store().name()?);
    // Whoever this is may later open the competition from the account page, without a password.
    if comp.store().access(&owner)?.is_none_or(|a| a.role != Role::Owner) {
        return Err(bad("Only an owner of the competition can copy it to the cloud. Sign in to it as an owner first."));
    }
    let ask = json!({ "compId": comp.id, "code": comp.code, "name": name, "owner": owner, "label": "Scoring PC" });
    let key = account::call(&hub, &url, "/api/adopt", &ask).await?;
    connect(&comp, Link::new(&url, &text(&key, "token")))?;
    Ok(Json(json!({ "ok": true })))
}

async fn unlink(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let comp = hub.comp(&text(&body(&raw)?, "compId")).ok_or_else(|| bad("That competition is not on this PC."))?;
    *comp.link.lock().unwrap() = None;
    comp.store().set_meta("cloud", "null")?;
    Ok(Json(json!({ "ok": true })))
}

async fn settings(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let dir = text(&body(&raw)?, "extraBackupDir").trim().to_owned();
    if !dir.is_empty() && !std::path::Path::new(&dir).is_dir() {
        return Err(bad("That folder does not exist. Create it first, or check that the drive is plugged in."));
    }
    hub.set_setting("extraBackupDir", &dir)?;
    // The new folder needs a first copy even if nothing has changed.
    for c in hub.all() {
        *c.backed_up.lock().unwrap() = -1;
    }
    back_up(State(hub)).await
}

async fn back_up(State(hub): State<Arc<Hub>>) -> Answer {
    let h = hub.clone();
    let _ = tokio::task::spawn_blocking(move || backup::all(&h)).await;
    Ok(Json(hub.describe()))
}

/// Load a backup file. Merges when the competition is already here: history is only ever added.
async fn restore(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let r = body(&raw)?;
    let (id, code) = (text(&r, "compId"), text(&r, "code"));
    let events = r["events"].as_array().ok_or_else(|| bad("That is not a TrophyBase backup."))?;
    if r["format"] != json!("trophybase.backup/1")
        || !code_ok(&code)
        || id.len() < 8
        || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        return Err(bad("That is not a TrophyBase backup."));
    }
    let unreadable = events.iter().filter(|e| parse_event(e).is_err()).count();
    let comp = match hub.comp(&id) {
        Some(c) => c,
        None => hub
            .add(&id, &code)?
            .ok_or_else(|| bad(format!("Another competition on this PC already uses the code {code}.")))?,
    };
    comp.store().replicate("", events)?;
    comp.announce();
    Ok(Json(json!({ "compId": id, "code": comp.code, "events": events.len() - unreadable, "unreadable": unreadable })))
}

fn no_window() -> ApiError {
    bad("This only works in the TrophyBase app itself.")
}

/// Let the person choose a folder in the usual window for that. Null when they changed their mind.
async fn folder(State(hub): State<Arc<Hub>>) -> Answer {
    let shell = hub.shell.clone().ok_or_else(no_window)?;
    let chosen = tokio::task::spawn_blocking(move || shell.pick_folder()).await.unwrap_or(None);
    Ok(Json(json!({ "folder": chosen.map(|p| p.display().to_string()) })))
}

/// The second window for prize-giving.
async fn projector(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let open = body(&raw)?["open"] == json!(true);
    let shell = hub.shell.clone().ok_or_else(no_window)?;
    let _ = tokio::task::spawn_blocking(move || shell.projector(open)).await;
    Ok(Json(json!({ "ok": true })))
}

/// A key press that belongs to the menu of the program.
async fn menu(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let id = text(&body(&raw)?, "id");
    let shell = hub.shell.clone().ok_or_else(no_window)?;
    let _ = tokio::task::spawn_blocking(move || shell.menu(&id)).await;
    Ok(Json(json!({ "ok": true })))
}

async fn access(raw: Bytes) -> Answer {
    access_import::export(&raw).await.map(Json).map_err(bad)
}

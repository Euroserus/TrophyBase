//! The organiser's account on the website that this PC may use to put a competition there. It is
//! linked like a TV: a short code here, confirmed in a browser. See docs/accounts.md.

use std::sync::{Arc, MutexGuard, Weak};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::api::{body, Answer, ApiError};
use crate::cloud::{self, Refusal};
use crate::local::cloud_url;
use crate::{store, Hub};

/// Codes last ten minutes. The server says when one ran out; this is for when it cannot be reached.
const LONGEST_WAIT: Duration = Duration::from_secs(11 * 60);

#[derive(Default)]
pub struct AccountLink {
    linked: Option<Linked>,
    waiting: Option<Waiting>,
    error: Option<String>,
    /// Grows whenever somebody starts, cancels or signs out, so that older work stops.
    turn: u64,
}

#[derive(Clone)]
struct Linked {
    url: String,
    token: String,
    /// Name, email and status, as last heard.
    person: Value,
}

struct Waiting {
    site: String,
    code: String,
    page: String,
    expires: i64,
}

impl AccountLink {
    pub fn load(saved: Option<String>) -> AccountLink {
        let v: Value = saved.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        let linked = match (v["url"].as_str(), v["token"].as_str()) {
            (Some(url), Some(token)) => Some(Linked { url: url.to_owned(), token: token.to_owned(), person: person(&v["person"]) }),
            _ => None,
        };
        AccountLink { linked, ..AccountLink::default() }
    }

    fn describe(&self) -> Value {
        let url = self.linked.as_ref().map(|l| &l.url).or(self.waiting.as_ref().map(|w| &w.site));
        json!({
            "url": url,
            "account": self.linked.as_ref().map(|l| &l.person),
            "waiting": self.waiting.as_ref().map(|w| json!({ "userCode": w.code, "url": w.page, "expiresAt": w.expires })),
            "error": self.error,
        })
    }
}

fn person(v: &Value) -> Value {
    json!({ "name": v["name"], "email": v["email"], "status": v["status"] })
}

fn save(hub: &Hub, linked: Option<&Linked>) -> store::Result<()> {
    let text = linked.map(|l| json!({ "url": l.url, "token": l.token, "person": l.person }).to_string());
    hub.set_setting("account", &text.unwrap_or_default())
}

fn lock(hub: &Hub) -> MutexGuard<'_, AccountLink> {
    hub.account.lock().unwrap_or_else(|p| p.into_inner())
}

pub fn router() -> Router<Arc<Hub>> {
    Router::new().route("/", get(show)).route("/start", post(start)).route("/signout", post(sign_out))
}

async fn show(State(hub): State<Arc<Hub>>) -> Answer {
    refresh(&hub).await?;
    Ok(Json(lock(&hub).describe()))
}

/// Ask the website whether the account is approved by now. Keeps what is known when it cannot say.
async fn refresh(hub: &Hub) -> Result<(), ApiError> {
    let linked = {
        let link = lock(hub);
        match &link.linked {
            Some(l) if link.waiting.is_none() => l.clone(),
            _ => return Ok(()),
        }
    };
    let answer = cloud::get(&hub.http, &format!("{}/api/account", linked.url), &linked.token).await;
    let mut link = lock(hub);
    let Some(current) = link.linked.as_mut().filter(|l| l.token == linked.token) else { return Ok(()) };
    match answer {
        Ok(v) if v["account"].is_object() => {
            let now = person(&v["account"]);
            if current.person != now {
                current.person = now;
                save(hub, link.linked.as_ref())?;
            }
            link.error = None;
        }
        Ok(v) if v["methods"].is_object() => forget(hub, &mut link)?,
        // An approved account has nothing to wait for, and a venue without internet is normal.
        _ if current.person["status"] == json!("approved") => link.error = None,
        Ok(_) => link.error = Some("The website sent an answer that could not be read.".to_owned()),
        Err(e) => link.error = Some(e.message),
    }
    Ok(())
}

/// The website does not know this PC any more: removed there, blocked, or the account is gone.
fn forget(hub: &Hub, link: &mut AccountLink) -> store::Result<()> {
    link.linked = None;
    link.error = Some("This PC was signed out on the website. Sign in again to copy a competition there.".to_owned());
    save(hub, None)
}

fn failed(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "failed", message)
}

async fn start(State(hub): State<Arc<Hub>>, raw: Bytes) -> Answer {
    let site = cloud_url(&body(&raw)?)?;
    let turn = {
        let mut link = lock(&hub);
        link.turn += 1;
        link.waiting = None;
        link.error = None;
        link.turn
    };
    let name = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
    let label = if name.is_empty() { "Scoring PC".to_owned() } else { name };
    let asked = cloud::send(&hub.http, &format!("{site}/api/account/device/start"), None, &json!({ "label": label })).await;
    let v = asked.map_err(|e| failed(if e.status == 404 { "That server does not have accounts.".to_owned() } else { e.message }))?;
    let (device, code) = (v["deviceCode"].as_str().unwrap_or(""), v["userCode"].as_str().unwrap_or(""));
    if device.is_empty() || code.len() != 9 || !code.bytes().all(|b| b.is_ascii_uppercase() || b == b'-') {
        return Err(failed("The website sent an answer that could not be read."));
    }
    // Put together here instead of taken from the answer: this only ever opens the site that was asked for.
    // Without the code, which somebody has to type: that shows they are looking at this screen.
    let page = format!("{site}/link");
    let mut link = lock(&hub);
    if link.turn != turn {
        return Ok(Json(link.describe())); // somebody pressed the button twice
    }
    link.waiting = Some(Waiting { site: site.clone(), code: code.to_owned(), page: page.clone(), expires: v["expiresAt"].as_i64().unwrap_or(0) });
    let pause = Duration::from_secs(v["interval"].as_u64().unwrap_or(3).clamp(1, 30));
    tokio::spawn(wait(Arc::downgrade(&hub), site, device.to_owned(), pause, turn));
    if std::env::var_os("TROPHYBASE_NO_BROWSER").is_none() {
        // The address is on the screen as well, in case this does not work.
        let _ = open::that_detached(&page);
    }
    Ok(Json(link.describe()))
}

/// Ask again and again until somebody has answered in the browser.
async fn wait(hub: Weak<Hub>, site: String, device: String, pause: Duration, turn: u64) {
    let began = Instant::now();
    loop {
        tokio::time::sleep(pause).await;
        let Some(hub) = hub.upgrade() else { return };
        if lock(&hub).turn != turn {
            return;
        }
        let answer = cloud::send(&hub.http, &format!("{site}/api/account/device/poll"), None, &json!({ "deviceCode": device })).await;
        let status = answer.as_ref().ok().and_then(|v| v["status"].as_str()).unwrap_or("").to_owned();
        let mut link = lock(&hub);
        if link.turn != turn {
            // Cancelled just as it was allowed: do not leave a key behind that nobody uses.
            if let Some(token) = answer.ok().and_then(|v| v["token"].as_str().map(str::to_owned)) {
                revoke(&hub, site, token);
            }
            return;
        }
        let ended = match (status.as_str(), answer) {
            ("ready", Ok(v)) if v["token"].is_string() => {
                let new = Linked { url: site, token: v["token"].as_str().unwrap_or("").to_owned(), person: person(&v["account"]) };
                let saved = save(&hub, Some(&new));
                if let Some(old) = link.linked.replace(new) {
                    revoke(&hub, old.url, old.token);
                }
                saved.err().map(|e| format!("The sign-in could not be saved, and lasts until TrophyBase closes: {e}"))
            }
            ("denied", _) => Some("This was not allowed on the website.".to_owned()),
            ("expired", _) => Some("The code ran out. Start again.".to_owned()),
            _ if began.elapsed() > LONGEST_WAIT => Some("The code ran out. Start again.".to_owned()),
            (_, Err(e)) => {
                link.error = Some(e.message);
                continue;
            }
            _ => {
                link.error = None;
                continue;
            }
        };
        link.waiting = None;
        link.error = ended;
        return;
    }
}

async fn sign_out(State(hub): State<Arc<Hub>>) -> Answer {
    let mut link = lock(&hub);
    link.turn += 1;
    link.waiting = None;
    link.error = None;
    if let Some(old) = link.linked.take() {
        save(&hub, None)?;
        revoke(&hub, old.url, old.token);
    }
    Ok(Json(link.describe()))
}

/// Tell the website, if it can be reached. Otherwise the PC stays in the account's list there.
fn revoke(hub: &Hub, site: String, token: String) {
    let http = hub.http.clone();
    tokio::spawn(async move {
        let _ = cloud::send(&http, &format!("{site}/api/account/signout"), Some(&token), &json!({})).await;
    });
}

/// Ask the website for something in the name of the linked account.
pub async fn call(hub: &Hub, site: &str, path: &str, ask: &Value) -> Result<Value, ApiError> {
    let needed = |message: &str| ApiError::new(StatusCode::UNAUTHORIZED, "account-needed", message);
    // The token is only good at, and must only be shown to, the site it came from.
    let token = lock(hub).linked.as_ref().filter(|l| l.url == site).map(|l| l.token.clone());
    let token = token.ok_or_else(|| needed("Sign in to the website first, on the Backup page."))?;
    let Refusal { status, code, message } = match cloud::send(&hub.http, &format!("{site}{path}"), Some(&token), ask).await {
        Ok(v) => return Ok(v),
        Err(e) => e,
    };
    let mut link = lock(hub);
    let current = link.linked.as_mut().filter(|l| l.token == token);
    match (status, code.as_str(), current) {
        (401, _, current) => {
            if current.is_some() {
                forget(hub, &mut link)?;
            }
            Err(needed("This PC was signed out on the website. Sign in again, then copy the competition."))
        }
        (403, "not-approved" | "blocked", current) => {
            let pending = code == "not-approved";
            if let Some(l) = current {
                l.person["status"] = json!(if pending { "pending" } else { "blocked" });
                save(hub, link.linked.as_ref())?;
            }
            Err(if pending {
                ApiError::new(StatusCode::FORBIDDEN, "not-approved", "An administrator still has to approve your account. Until then the competition stays on this PC only.")
            } else {
                ApiError::new(StatusCode::FORBIDDEN, "blocked", "Your account on the website is blocked. The competition on this PC is not affected.")
            })
        }
        _ => Err(failed(message)),
    }
}

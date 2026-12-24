//! The link between one competition on this PC and its copy in the cloud. Both directions only ever
//! add events, so it does not matter how often the connection drops half-way.

use std::sync::Weak;
use std::time::Duration;

use reqwest::Client;
use serde_json::{json, Value};

use crate::store::{now, Result, Store};
use crate::Comp;

const IDLE: Duration = Duration::from_secs(10);
const SLOWEST: Duration = Duration::from_secs(60);
const BATCH: usize = 500;

#[derive(Clone)]
pub struct Link {
    pub url: String,
    token: String,
    /// Where we are in the cloud's log.
    pulled: String,
    /// Where the cloud is in ours.
    pushed: i64,
    /// Up to here, send events that came from the cloud too: it lost them.
    pub resend_to: i64,
    last_ok: Option<i64>,
    error: Option<String>,
}

impl Link {
    pub fn new(url: &str, token: &str) -> Link {
        Link {
            url: url.trim_end_matches('/').to_owned(),
            token: token.to_owned(),
            pulled: String::new(),
            pushed: 0,
            resend_to: 0,
            last_ok: None,
            error: None,
        }
    }

    pub fn load(store: &Store) -> Result<Option<Link>> {
        let Some(text) = store.meta("cloud")? else { return Ok(None) };
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let (Some(url), Some(token)) = (v["url"].as_str(), v["token"].as_str()) else { return Ok(None) };
        Ok(Some(Link {
            pulled: v["pulled"].as_str().unwrap_or("").to_owned(),
            pushed: v["pushed"].as_i64().unwrap_or(0),
            resend_to: v["resendTo"].as_i64().unwrap_or(0),
            last_ok: v["lastOk"].as_i64(),
            ..Link::new(url, token)
        }))
    }

    pub fn save(&self, store: &Store) -> Result<()> {
        store.set_meta(
            "cloud",
            &json!({
                "url": self.url,
                "token": self.token,
                "pulled": self.pulled,
                "pushed": self.pushed,
                "resendTo": self.resend_to,
                "lastOk": self.last_ok,
            })
            .to_string(),
        )
    }

    pub fn describe(&self, max_seq: i64) -> Value {
        json!({
            "url": self.url,
            "lastOk": self.last_ok,
            "error": self.error,
            "upToDate": self.error.is_none() && self.last_ok.is_some() && self.pushed >= max_seq,
        })
    }
}

/// Runs for as long as the competition is open.
pub async fn keep_linked(comp: Weak<Comp>, http: Client) {
    let mut pause = Duration::ZERO;
    loop {
        {
            let Some(c) = comp.upgrade() else { return };
            // New marks cut an idle wait short, but not the wait after a failure.
            if pause <= IDLE {
                let _ = tokio::time::timeout(pause, c.push.notified()).await;
            } else {
                drop(c);
                tokio::time::sleep(pause).await;
            }
        }
        let Some(c) = comp.upgrade() else { return };
        let Some(link) = c.link.lock().unwrap().clone() else {
            pause = IDLE;
            continue;
        };
        let outcome = exchange(&c, link.clone(), &http).await;
        let mut slot = c.link.lock().unwrap();
        // Somebody may have unlinked or linked elsewhere while we were busy.
        let Some(current) = slot.as_mut().filter(|l| l.token == link.token) else { continue };
        match outcome {
            Ok(done) => {
                *current = Link { last_ok: Some(now()), error: None, ..done };
                let _ = current.save(&c.store());
                pause = IDLE;
            }
            Err(e) => {
                current.error = Some(e);
                pause = (pause * 2).clamp(IDLE + Duration::from_secs(1), SLOWEST);
            }
        }
    }
}

/// Swap batches until neither side has anything new.
async fn exchange(comp: &Comp, mut link: Link, http: &Client) -> std::result::Result<Link, String> {
    loop {
        let (events, sent_to, last) = {
            let store = comp.store();
            let all = link.pushed < link.resend_to;
            let rows = store.events_after(link.pushed, BATCH, all).map_err(|e| e.to_string())?;
            let last = rows.len() < BATCH;
            let sent_to = match rows.last() {
                Some((seq, _)) if !last || all => *seq,
                _ => store.max_seq().map_err(|e| e.to_string())?,
            };
            (rows.into_iter().map(|(_, e)| e).collect::<Vec<_>>(), sent_to, last)
        };
        let answer = http
            .post(format!("{}/api/c/{}/replicate", link.url, comp.id))
            .bearer_auth(&link.token)
            .json(&json!({ "cursor": link.pulled, "events": events }))
            .send()
            .await
            .map_err(|_| "Cannot reach the cloud. Scoring carries on here.".to_owned())?;
        let status = answer.status();
        let body: Value = answer.json().await.map_err(|_| "The cloud sent an answer that could not be read.".to_owned())?;
        if !status.is_success() {
            return Err(body["message"].as_str().unwrap_or("The cloud refused the connection.").to_owned());
        }
        let received = body["events"].as_array().cloned().unwrap_or_default();
        let new = comp.store().apply_from_cloud(&received).map_err(|e| e.to_string())?;
        if new > 0 {
            let _ = comp.changed.send(());
        }
        link.pulled = body["cursor"].as_str().unwrap_or("").to_owned();
        let resend = body["resend"] == json!(true);
        if resend {
            link.pushed = 0;
            link.resend_to = comp.store().max_seq().map_err(|e| e.to_string())?;
        } else {
            link.pushed = sent_to;
        }
        link.save(&comp.store()).map_err(|e| e.to_string())?;
        if last && !resend && body["more"] != json!(true) {
            return Ok(link);
        }
    }
}

/// Post JSON to a cloud server and explain failures in words.
pub async fn post(http: &Client, url: &str, token: Option<&str>, body: &Value) -> std::result::Result<Value, String> {
    let mut request = http.post(url).json(body);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let answer = request.send().await.map_err(|_| "Cannot reach that address. Check it and the internet connection.".to_owned())?;
    let ok = answer.status().is_success();
    let body: Value = answer.json().await.map_err(|_| "That address is not a TrophyBase server.".to_owned())?;
    if ok {
        Ok(body)
    } else {
        Err(body["message"].as_str().unwrap_or("The server refused.").to_owned())
    }
}

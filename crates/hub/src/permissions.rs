//! The same rules as packages/core/src/permissions.ts. tests/conformance.ts runs one set of cases
//! against both servers, so change them together.

use std::collections::HashSet;

use serde_json::Value;

use crate::store::{Access, Event};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Role {
    Viewer,
    Judge,
    Head,
    Scorer,
    Admin,
    Owner,
}

impl Role {
    pub fn parse(s: &str) -> Option<Role> {
        Some(match s {
            "owner" => Role::Owner,
            "admin" => Role::Admin,
            "scorer" => Role::Scorer,
            "head" => Role::Head,
            "judge" => Role::Judge,
            "viewer" => Role::Viewer,
            _ => return None,
        })
    }

    pub fn can_manage(self, other: Role) -> bool {
        match self {
            Role::Owner => true,
            Role::Admin => other < Role::Admin,
            Role::Head => other == Role::Judge,
            _ => false,
        }
    }

    /// Roles that only reach the activities they were given.
    pub fn is_scoped(self) -> bool {
        matches!(self, Role::Head | Role::Judge)
    }
}

pub const CONFIG: [&str; 6] = ["comp", "division", "team", "section", "activity", "trophy"];

/// Never leaves the servers, not even for an owner.
pub const SECRET: [&str; 2] = ["cred", "session"];

pub struct WriteContext<'a> {
    pub role: Role,
    pub id: &'a str,
    pub scope: &'a HashSet<String>,
    pub frozen: bool,
    pub activity_status: &'a dyn Fn(&str) -> Option<String>,
    pub sheet_verified: &'a dyn Fn(&str) -> bool,
}

fn word(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn key_ok(entity: &str, key: &str) -> bool {
    let parts: Vec<&str> = key.split('/').collect();
    let words = parts.iter().all(|p| word(p));
    match entity {
        "comp" => key == "main",
        "published" => key == "results",
        "score" => words && (parts.len() == 3 || parts.len() == 4),
        "sheet" | "match" => words && parts.len() == 2,
        _ => word(key) && key.len() <= 64,
    }
}

/// Why a change is refused, or None when it is allowed.
pub fn refuse(ctx: &WriteContext, e: &Event) -> Option<&'static str> {
    if e.key.len() > 256 || !key_ok(&e.entity, &e.key) {
        return Some("bad-key");
    }
    match e.entity.as_str() {
        "member" | "cred" | "session" => Some("use-members-api"),
        "comp" | "division" | "team" | "section" | "activity" | "trophy" | "published" => {
            (ctx.role < Role::Admin).then_some("not-allowed")
        }
        "penalty" => {
            if ctx.role < Role::Scorer {
                Some("not-allowed")
            } else {
                (ctx.frozen && ctx.role < Role::Admin).then_some("frozen")
            }
        }
        "score" | "sheet" | "match" => {
            if ctx.role < Role::Judge {
                return Some("not-allowed");
            }
            if ctx.role >= Role::Admin {
                return None;
            }
            if ctx.frozen {
                return Some("frozen");
            }
            let parts: Vec<&str> = e.key.split('/').collect();
            let status = (ctx.activity_status)(parts[0]);
            match status.as_deref() {
                None => return Some("unknown-activity"),
                Some("locked") => return Some("locked"),
                _ => {}
            }
            if ctx.role == Role::Scorer {
                return None;
            }
            if ctx.role == Role::Head {
                return (!ctx.scope.contains(parts[0])).then_some("not-assigned");
            }
            if e.actor != ctx.id {
                return Some("not-yours");
            }
            if !ctx.scope.contains(parts[0]) {
                return Some("not-assigned");
            }
            if parts.get(3).is_some_and(|judge| *judge != ctx.id) {
                return Some("not-yours");
            }
            if e.entity != "match" && (ctx.sheet_verified)(&format!("{}/{}", parts[0], parts[1])) {
                return Some("verified");
            }
            if e.entity == "sheet" && e.data.get("status").and_then(Value::as_str) == Some("verified") {
                return Some("not-allowed");
            }
            None
        }
        _ => Some("bad-entity"),
    }
}

/// Which of these assignments a department head has no say over, sorted. A judge who also marks elsewhere
/// stays assigned there, and only an admin may change their name or how they sign in.
pub fn beyond_head(head: &Access, given: &Value) -> Vec<String> {
    let own: Vec<&str> = head.me["activities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if head.role != Role::Head || own.contains(&"*") {
        return Vec::new();
    }
    let mut out: Vec<String> =
        given.as_array().into_iter().flatten().filter_map(Value::as_str).filter(|g| !own.contains(g) && !head.scope.contains(*g)).map(str::to_owned).collect();
    out.sort();
    out
}

pub fn can_read(role: Role, scope: &HashSet<String>, judges_see_results: bool, entity: &str, key: &str) -> bool {
    if SECRET.contains(&entity) {
        return false;
    }
    if !role.is_scoped() || judges_see_results {
        return true;
    }
    match entity {
        "score" | "sheet" | "match" => scope.contains(key.split('/').next().unwrap_or("")),
        _ => entity != "penalty" && entity != "published",
    }
}

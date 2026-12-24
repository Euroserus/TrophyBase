//! The app itself, built into the program so that nothing has to be downloaded at the venue.

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::Response;
use rust_embed::RustEmbed;

use crate::local::is_local;

/// The same rules as apps/cloud/src/web.ts.
fn policy(headers: &HeaderMap) -> String {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let plain = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'));
    let socket = if plain { format!(" ws://{host}") } else { String::new() };
    format!(
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
         connect-src 'self'{socket}; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"
    )
}

#[derive(RustEmbed)]
#[folder = "../../apps/web/dist"]
struct App;

pub async fn serve(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let (name, file) = match App::get(path) {
        Some(f) if !path.is_empty() => (path, f),
        // Any other address is a page inside the app.
        _ => match App::get("index.html") {
            Some(f) => ("index.html", f),
            None => {
                return Response::builder()
                    .status(StatusCode::NOT_FOUND)
                    .body(Body::from("The app was not built. Run `npm run build` first."))
                    .unwrap()
            }
        },
    };
    // Files under assets/ have a hash in their name, so they never change.
    let cache = if name.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else if is_local(&peer, &headers) {
        "no-cache"
    } else {
        // Browsers only keep a true offline copy of https sites. This is the next best thing for a
        // phone on the venue Wi-Fi that wanders out of range and reopens the page.
        "private, max-age=43200"
    };
    let mut answer = Response::builder()
        .header(header::CONTENT_TYPE, mime_guess::from_path(name).first_or_octet_stream().as_ref())
        .header(header::CACHE_CONTROL, cache)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if name == "index.html" {
        answer = answer
            .header(header::CONTENT_SECURITY_POLICY, policy(&headers))
            .header(header::X_FRAME_OPTIONS, "DENY")
            .header(header::REFERRER_POLICY, "strict-origin-when-cross-origin");
    }
    // Tells the page at once, even offline later, that this is a scoring PC and not the website.
    let body = if name == "index.html" {
        let page = String::from_utf8_lossy(&file.data);
        Body::from(page.replacen("</head>", "<meta name=\"tb-server\" content=\"hub\"></head>", 1))
    } else {
        Body::from(file.data.into_owned())
    };
    answer.body(body).unwrap()
}

//! The app itself, built into the program so that nothing has to be downloaded at the venue.

use axum::body::Body;
use axum::http::{header, StatusCode, Uri};
use axum::response::Response;
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../apps/web/dist"]
struct App;

pub async fn serve(uri: Uri) -> Response {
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
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    Response::builder()
        .header(header::CONTENT_TYPE, mime_guess::from_path(name).first_or_octet_stream().as_ref())
        .header(header::CACHE_CONTROL, cache)
        .body(Body::from(file.data.into_owned()))
        .unwrap()
}

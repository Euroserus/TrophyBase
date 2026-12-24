//! Must match packages/core/src/server/secrets.ts: password hashes travel between the cloud and
//! this PC, so that anyone can sign in on either.

use pbkdf2::pbkdf2_hmac;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

const ITERATIONS: u32 = 100_000;

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2)
        .filter_map(|i| s.get(i * 2..i * 2 + 2).and_then(|h| u8::from_str_radix(h, 16).ok()))
        .collect()
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).expect("the operating system provides randomness");
    out
}

/// Lower-case letters and digits, each equally likely.
pub fn random_id(length: usize) -> String {
    const ALPHABET: &[u8; 36] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut out = String::with_capacity(length);
    while out.len() < length {
        for b in random_bytes::<32>() {
            if b < 252 && out.len() < length {
                out.push(ALPHABET[(b % 36) as usize] as char);
            }
        }
    }
    out
}

pub fn new_token() -> String {
    hex(&random_bytes::<32>())
}

pub fn sha256(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

fn derive(password: &str, salt: &str, iterations: u32) -> String {
    let normal: String = password.nfkc().collect();
    let mut out = [0u8; 32];
    pbkdf2_hmac::<Sha256>(normal.as_bytes(), &unhex(salt), iterations, &mut out);
    hex(&out)
}

/// Salt, iterations and hash, ready to merge into a `cred` document.
pub fn hash_password(password: &str) -> Value {
    let salt = hex(&random_bytes::<16>());
    json!({ "salt": salt, "iterations": ITERATIONS, "hash": derive(password, &salt, ITERATIONS) })
}

pub fn check_password(password: &str, cred: &Value) -> bool {
    let hash = cred["hash"].as_str().unwrap_or("");
    let iterations = cred["iterations"].as_u64().unwrap_or(0).min(10_000_000) as u32;
    if hash.is_empty() || iterations == 0 {
        return false;
    }
    same_text(&derive(password, cred["salt"].as_str().unwrap_or(""), iterations), hash)
}

/// Constant-time comparison.
pub fn same_text(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

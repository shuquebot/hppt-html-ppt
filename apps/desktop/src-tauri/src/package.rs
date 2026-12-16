//! Writing `hppt/1` packages and reading and writing encrypted packages
//! (`hppt-encrypted/1`, spec §4.7).

use std::io::{Cursor, Read, Write};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

use crate::deck::{hex, DeckError, MAX_HTML, MAX_PACKAGE};

pub const FORMAT: &str = "hppt/1";
pub const ENCRYPTED_FORMAT: &str = "hppt-encrypted/1";
const AAD: &[u8] = ENCRYPTED_FORMAT.as_bytes();
const TAG_LEN: u64 = 16;
const MAX_WRAPPER_MANIFEST: u64 = 16 * 1024;

// Key derivation parameters for new exports, and the most a reader accepts.
const KDF_MEMORY_KIB: u32 = 65536;
const KDF_ITERATIONS: u32 = 3;
const KDF_PARALLELISM: u32 = 1;
const MAX_MEMORY_KIB: u32 = 262_144;
const MAX_ITERATIONS: u32 = 10;
const MAX_PARALLELISM: u32 = 4;

/// Returns the `format` of a package without verifying it, or `None` when the bytes
/// are not a ZIP archive whose first entry is a readable `manifest.json`.
pub fn peek_format(bytes: &[u8]) -> Option<String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let entry = archive.by_index(0).ok()?;
    if entry.name().ok()? != "manifest.json" {
        return None;
    }
    let mut data = Vec::new();
    entry.take(256 * 1024).read_to_end(&mut data).ok()?;
    let manifest: Value = serde_json::from_slice(&data).ok()?;
    manifest.get("format")?.as_str().map(str::to_owned)
}

/// Builds a manifest for a bare HTML deck from what its markup states.
pub fn manifest_for_html(html: &[u8], fallback_title: &str) -> Value {
    let text = String::from_utf8_lossy(html);
    let title = tag_text(&text, "title")
        .map(|t| decode_entities(t.trim()))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| fallback_title.to_owned());
    let mut manifest = json!({
        "format": FORMAT,
        "protocol": 1,
        "title": title.chars().take(120).collect::<String>(),
        "entry": "index.html",
        "generator": { "name": "hppt-player", "version": env!("CARGO_PKG_VERSION") },
    });
    if let Some(lang) = html_lang(&text) {
        manifest["lang"] = Value::String(lang);
    }
    if let Some((width, height)) = declared_viewport(&text) {
        manifest["viewport"] = json!({ "width": width, "height": height });
    }
    manifest
}

/// Writes an `hppt/1` package. `manifest` supplies the descriptive fields; `format`,
/// `entry` and `files` are always set here so the package is internally consistent.
#[cfg(test)]
pub fn write_package(html: &[u8], manifest: &Value) -> Result<Vec<u8>, DeckError> {
    write_with_cover(html, manifest, None)
}

pub(crate) fn write_with_cover(html: &[u8], manifest: &Value, cover: Option<&[u8]>) -> Result<Vec<u8>, DeckError> {
    if html.len() as u64 > MAX_HTML {
        return Err(DeckError::new("too_large", format!("{} bytes", html.len())));
    }
    let mut manifest: Map<String, Value> = manifest.as_object().cloned().unwrap_or_default();
    manifest.insert("format".into(), FORMAT.into());
    manifest.insert("entry".into(), "index.html".into());
    manifest.entry("protocol").or_insert(json!(1));
    manifest.insert("files".into(), json!({ "index.html": file_entry(html) }));

    if let Some(png) = cover {
        manifest["files"]["cover.png"] = file_entry(png);
    }
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let deflated = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let manifest = serde_json::to_vec_pretty(&Value::Object(manifest)).map_err(internal)?;
    zip.start_file("manifest.json", deflated).map_err(internal)?;
    zip.write_all(&manifest).map_err(internal)?;
    zip.start_file("index.html", deflated).map_err(internal)?;
    zip.write_all(html).map_err(internal)?;
    if let Some(png) = cover {
        zip.start_file("cover.png", deflated).map_err(internal)?;
        zip.write_all(png).map_err(internal)?;
    }
    let bytes = zip.finish().map_err(internal)?.into_inner();
    if bytes.len() as u64 > MAX_PACKAGE {
        return Err(DeckError::new("too_large", format!("{} bytes", bytes.len())));
    }
    Ok(bytes)
}

/// Encrypts a complete `hppt/1` package with a password.
pub fn encrypt(package: &[u8], password: &str) -> Result<Vec<u8>, DeckError> {
    if password.is_empty() {
        return Err(DeckError::new("password_required", ""));
    }
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut salt).map_err(internal)?;
    getrandom::fill(&mut nonce).map_err(internal)?;

    let mut key = derive_key(password, &salt, KDF_MEMORY_KIB, KDF_ITERATIONS, KDF_PARALLELISM)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(internal);
    key.zeroize();
    let payload = cipher?.encrypt(Nonce::from_slice(&nonce), Payload { msg: package, aad: AAD }).map_err(internal)?;

    let manifest = json!({
        "format": ENCRYPTED_FORMAT,
        "encryption": {
            "cipher": "AES-256-GCM",
            "nonce": hex(&nonce),
            "kdf": {
                "name": "argon2id",
                "memory_kib": KDF_MEMORY_KIB,
                "iterations": KDF_ITERATIONS,
                "parallelism": KDF_PARALLELISM,
                "salt": hex(&salt),
            },
        },
        "files": { "payload.bin": file_entry(&payload) },
    });
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("manifest.json", stored).map_err(internal)?;
    zip.write_all(&serde_json::to_vec_pretty(&manifest).map_err(internal)?).map_err(internal)?;
    // Ciphertext does not compress, so it is stored as is.
    zip.start_file("payload.bin", stored).map_err(internal)?;
    zip.write_all(&payload).map_err(internal)?;
    Ok(zip.finish().map_err(internal)?.into_inner())
}

/// Verifies and decrypts an encrypted package, returning the inner `hppt/1` package bytes.
/// A failed authentication check is reported as `wrong_password`.
pub fn decrypt(bytes: &[u8], password: &str) -> Result<Vec<u8>, DeckError> {
    let damaged = |detail: &str| DeckError::new("damaged", detail.to_string());
    if password.is_empty() {
        return Err(DeckError::new("password_required", ""));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| DeckError::new("not_a_package", ""))?;
    if archive.len() != 2 {
        return Err(damaged("unexpected number of entries"));
    }
    for (i, expected) in ["manifest.json", "payload.bin"].iter().enumerate() {
        let entry = archive.by_index_raw(i).map_err(|_| damaged("unreadable entry"))?;
        if entry.name().map_err(|_| damaged("unreadable name"))? != *expected || entry.is_dir() {
            return Err(damaged("unexpected entry"));
        }
        if !matches!(entry.compression(), zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated) {
            return Err(damaged("unsupported compression method"));
        }
    }

    let manifest: Value = serde_json::from_slice(&read_bounded(&mut archive, 0, MAX_WRAPPER_MANIFEST)?)
        .map_err(|_| damaged("manifest.json is not valid JSON"))?;
    if manifest.get("format").and_then(Value::as_str) != Some(ENCRYPTED_FORMAT) {
        return Err(damaged("not an encrypted package"));
    }
    let enc = &manifest["encryption"];
    let kdf = &enc["kdf"];
    if enc["cipher"].as_str() != Some("AES-256-GCM") || kdf["name"].as_str() != Some("argon2id") {
        return Err(DeckError::new("unsupported_format", "cipher or key derivation"));
    }
    let nonce = unhex(enc["nonce"].as_str().unwrap_or("")).filter(|n| n.len() == 12).ok_or_else(|| damaged("nonce"))?;
    let salt = unhex(kdf["salt"].as_str().unwrap_or(""))
        .filter(|s| (16..=64).contains(&s.len()))
        .ok_or_else(|| damaged("salt"))?;
    let param = |name: &str, max: u32| -> Result<u32, DeckError> {
        kdf[name]
            .as_u64()
            .filter(|v| *v >= 1 && *v <= max as u64)
            .map(|v| v as u32)
            .ok_or_else(|| DeckError::new("unsupported_format", format!("kdf {name}")))
    };
    let memory = param("memory_kib", MAX_MEMORY_KIB)?;
    let iterations = param("iterations", MAX_ITERATIONS)?;
    let parallelism = param("parallelism", MAX_PARALLELISM)?;

    let declared = &manifest["files"]["payload.bin"];
    let size = declared["bytes"].as_u64().ok_or_else(|| damaged("payload size missing"))?;
    let sha = declared["sha256"].as_str().ok_or_else(|| damaged("payload checksum missing"))?;
    if size > MAX_PACKAGE + TAG_LEN {
        return Err(DeckError::new("too_large", format!("{size} bytes")));
    }
    let payload = read_bounded(&mut archive, 1, size)?;
    if payload.len() as u64 != size || hex(&Sha256::digest(&payload)) != sha.to_ascii_lowercase() {
        return Err(damaged("size or checksum mismatch"));
    }

    let mut key = derive_key(password, &salt, memory, iterations, parallelism)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(internal);
    key.zeroize();
    cipher?
        .decrypt(Nonce::from_slice(&nonce), Payload { msg: &payload, aad: AAD })
        .map_err(|_| DeckError::new("wrong_password", ""))
}

fn derive_key(
    password: &str,
    salt: &[u8],
    memory: u32,
    iterations: u32,
    parallelism: u32,
) -> Result<[u8; 32], DeckError> {
    let params = Params::new(memory, iterations, parallelism, Some(32))
        .map_err(|_| DeckError::new("unsupported_format", "kdf parameters"))?;
    let mut key = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(internal)?;
    Ok(key)
}

fn read_bounded(archive: &mut zip::ZipArchive<Cursor<&[u8]>>, index: usize, limit: u64) -> Result<Vec<u8>, DeckError> {
    let entry = archive.by_index(index).map_err(|_| DeckError::new("damaged", "unreadable entry"))?;
    let mut data = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| DeckError::new("damaged", "entry cannot be decompressed"))?;
    if data.len() as u64 > limit {
        return Err(DeckError::new("damaged", "entry is larger than declared"));
    }
    Ok(data)
}

pub(crate) fn file_entry(bytes: &[u8]) -> Value {
    json!({ "bytes": bytes.len(), "sha256": hex(&Sha256::digest(bytes)) })
}

fn internal<E: std::fmt::Display>(error: E) -> DeckError {
    DeckError::new("unknown", error.to_string())
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok()).collect()
}

/// The text inside the first `<name>…</name>` element, matched case-insensitively.
fn tag_text<'a>(html: &'a str, name: &str) -> Option<&'a str> {
    let lower = html.to_ascii_lowercase();
    let open = lower.find(&format!("<{name}"))?;
    let start = open + lower[open..].find('>')? + 1;
    let end = start + lower[start..].find(&format!("</{name}"))?;
    html.get(start..end)
}

/// The value of an attribute within the first start tag of an element.
fn start_tag_attr(html: &str, tag: &str, attr: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    loop {
        let open = from + lower[from..].find(&format!("<{tag}"))?;
        let after = lower.as_bytes().get(open + tag.len() + 1).copied();
        let end = open + lower[open..].find('>')?;
        if matches!(after, Some(b' ' | b'\t' | b'\n' | b'\r' | b'/' | b'>')) {
            return attr_value(&html[open..end], &lower[open..end], attr);
        }
        from = end;
    }
}

fn attr_value(tag: &str, lower: &str, attr: &str) -> Option<String> {
    let mut from = 0;
    while let Some(found) = lower[from..].find(attr) {
        let at = from + found;
        from = at + attr.len();
        let boundary = lower.as_bytes().get(at.wrapping_sub(1)).is_some_and(|c| c.is_ascii_whitespace());
        let rest = lower[from..].trim_start();
        if !boundary || !rest.starts_with('=') {
            continue;
        }
        let value_start = tag.len() - rest.len() + 1;
        let value = tag[value_start..].trim_start();
        return Some(match value.chars().next()? {
            q @ ('"' | '\'') => value[1..].split(q).next()?.to_owned(),
            _ => value.split(|c: char| c.is_whitespace() || c == '>').next()?.to_owned(),
        });
    }
    None
}

fn html_lang(html: &str) -> Option<String> {
    let lang = start_tag_attr(html, "html", "lang")?;
    let ok = !lang.is_empty() && lang.len() <= 35 && lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    ok.then_some(lang)
}

/// The fixed canvas a deck declares with `<meta name="hppt-viewport">`, if any.
fn declared_viewport(html: &str) -> Option<(u32, u32)> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find("<meta") {
        let open = from + found;
        let end = open + lower[open..].find('>')?;
        from = end;
        let (tag, tag_lower) = (&html[open..end], &lower[open..end]);
        if attr_value(tag, tag_lower, "name").as_deref() != Some("hppt-viewport") {
            continue;
        }
        let content = attr_value(tag, tag_lower, "content")?.to_ascii_lowercase();
        let number = |key: &str| -> Option<u32> {
            let at = content.find(key)? + key.len();
            let digits: String =
                content[at..].trim_start_matches([' ', '=']).chars().take_while(char::is_ascii_digit).collect();
            digits.parse().ok()
        };
        let (width, height) = (number("width")?, number("height")?);
        return ((320..=7680).contains(&width) && (240..=4320).contains(&height)).then_some((width, height));
    }
    None
}

fn decode_entities(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deck::read_package;

    const HTML: &[u8] = b"<!doctype html><html lang=\"zh-CN\"><head><title>Why &amp; now</title>\
<meta name=\"hppt-viewport\" content=\"width=1280, height=720\"></head><body>hi</body></html>";

    #[test]
    fn reads_title_language_and_viewport_from_markup() {
        let manifest = manifest_for_html(HTML, "file");
        assert_eq!(manifest["title"], "Why & now");
        assert_eq!(manifest["lang"], "zh-CN");
        assert_eq!(manifest["viewport"], json!({ "width": 1280, "height": 720 }));
        let bare = manifest_for_html(b"<p>no head</p>", "fallback");
        assert_eq!(bare["title"], "fallback");
        assert!(bare.get("lang").is_none() && bare.get("viewport").is_none());
    }

    #[test]
    fn written_packages_pass_verification() {
        let package = write_package(HTML, &manifest_for_html(HTML, "file")).unwrap();
        assert_eq!(peek_format(&package).as_deref(), Some(FORMAT));
        let (html, manifest) = read_package(Cursor::new(&package), package.len() as u64).unwrap();
        assert_eq!(html, HTML);
        assert_eq!(manifest["title"], "Why & now");
    }

    #[test]
    fn encrypts_and_decrypts_with_the_right_password_only() {
        let package = write_package(HTML, &manifest_for_html(HTML, "file")).unwrap();
        let sealed = encrypt(&package, "correct horse").unwrap();
        assert_eq!(peek_format(&sealed).as_deref(), Some(ENCRYPTED_FORMAT));
        assert!(!String::from_utf8_lossy(&sealed).contains("Why"), "title must not leak");
        assert_eq!(decrypt(&sealed, "correct horse").unwrap(), package);
        assert_eq!(decrypt(&sealed, "wrong").unwrap_err().code, "wrong_password");
        assert_eq!(decrypt(&sealed, "").unwrap_err().code, "password_required");
        // Every export uses a fresh salt and nonce.
        assert_ne!(encrypt(&package, "correct horse").unwrap(), sealed);
    }

    #[test]
    fn rejects_tampered_encrypted_packages() {
        let package = write_package(HTML, &manifest_for_html(HTML, "file")).unwrap();
        let mut sealed = encrypt(&package, "pw").unwrap();
        let last = sealed.len() - 200;
        sealed[last] ^= 1;
        assert!(matches!(decrypt(&sealed, "pw").unwrap_err().code, "damaged" | "not_a_package"));
    }
}

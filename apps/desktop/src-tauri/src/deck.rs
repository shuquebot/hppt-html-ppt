//! Loading decks from disk and serving them to the sandboxed presentation frame.
//!
//! HTML stays in memory. Both HTML and file-backed media use `hpptdeck` with the content
//! security policy from spec §6. The HPPT bridge script is injected into every deck.

use crate::media::{self, Assets};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::http::{Request, Response, StatusCode};

use crate::DeckKind;

pub const SCHEME: &str = "hpptdeck";

const MIB: u64 = 1024 * 1024;
pub(crate) const MAX_HTML: u64 = 16 * MIB;
pub(crate) const MAX_PACKAGE: u64 = 24 * MIB;
const MAX_ZIP: u64 = 4 * 1024 * MIB;
const MAX_UNCOMPRESSED: u64 = 24 * MIB;
const MAX_MANIFEST: u64 = 256 * 1024;
const MAX_RATIO: u64 = 100;
const ALLOWED_ENTRIES: [&str; 3] = ["manifest.json", "index.html", "cover.png"];

/// Content security policy applied to every deck document (spec §6).
pub const DECK_CSP: &str = "default-src 'none'; \
script-src 'unsafe-inline' 'unsafe-eval' blob: data:; \
style-src 'unsafe-inline' data: blob:; \
img-src data: blob:; media-src data: blob:; font-src data: blob:; \
connect-src data: blob:; worker-src blob: data:; \
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const BRIDGE: &str = include_str!("bridge.js");

/// Why a deck could not be opened. `code` is stable and maps to a translated message.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct DeckError {
    pub code: &'static str,
    pub detail: String,
}

impl DeckError {
    pub(crate) fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }
}

#[derive(Serialize, Clone)]
pub struct DeckInfo {
    pub id: String,
    pub kind: DeckKind,
    /// The parsed manifest of a `.hppt` package; `None` for a bare HTML file.
    pub manifest: Option<serde_json::Value>,
    /// Whether the package was password protected.
    pub encrypted: bool,
    /// Files a ZIP folder deck refers to but does not contain.
    pub missing: Vec<String>,
}

/// A deck read from disk, ready to be served or exported.
pub struct LoadedDeck {
    pub kind: DeckKind,
    pub html: Vec<u8>,
    pub manifest: Option<serde_json::Value>,
    pub encrypted: bool,
    pub missing: Vec<String>,
    /// The optional `cover.png` of a package, verified like every other entry.
    pub cover: Option<Vec<u8>>,
    pub assets: Assets,
}

struct Slot {
    html: Arc<Vec<u8>>,
    assets: Assets,
}
#[derive(Default)]
pub struct DeckStore {
    decks: Mutex<HashMap<String, Slot>>,
}
impl DeckStore {
    #[cfg(test)]
    pub fn insert(&self, html: Vec<u8>) -> String {
        self.insert_prepared(inject_bridge(&html))
    }
    #[cfg(test)]
    pub fn insert_prepared(&self, html: Vec<u8>) -> String {
        self.put(html, Assets::new())
    }
    pub fn put(&self, html: Vec<u8>, assets: Assets) -> String {
        let mut token = [0; 16];
        getrandom::fill(&mut token).expect("session entropy unavailable");
        let id = format!("d{}", hex(&token));
        self.decks.lock().unwrap().insert(id.clone(), Slot { html: Arc::new(html), assets });
        id
    }
    pub fn get(&self, id: &str) -> Option<Arc<Vec<u8>>> {
        self.decks.lock().unwrap().get(id).map(|s| s.html.clone())
    }
    pub fn assets(&self, id: &str) -> Result<Assets, DeckError> {
        self.decks
            .lock()
            .unwrap()
            .get(id)
            .map(|s| s.assets.clone())
            .ok_or_else(|| DeckError::new("not_found", "closed session"))
    }
    pub fn add(&self, id: &str, assets: Assets) -> Result<(), DeckError> {
        let mut all = self.decks.lock().unwrap();
        let slot = all.get_mut(id).ok_or_else(|| DeckError::new("not_found", "closed session"))?;
        slot.assets.extend(assets);
        Ok(())
    }
    pub fn remove(&self, id: &str) {
        self.decks.lock().unwrap().remove(id);
    }
}

/// Reads a deck file and returns its HTML and, for packages, the manifest.
/// Encrypted packages need `password`; without it the error code is `password_required`.
pub fn read_deck(path: &Path, password: Option<&str>) -> Result<LoadedDeck, DeckError> {
    let kind = crate::deck_kind(path).ok_or_else(|| DeckError::new("unsupported_kind", path.display().to_string()))?;
    let meta = std::fs::metadata(path).map_err(|e| DeckError::new("not_found", e.to_string()))?;
    if !meta.is_file() {
        return Err(DeckError::new("not_found", "not a file"));
    }
    match kind {
        DeckKind::Html => {
            if meta.len() > 256 * MIB {
                return Err(DeckError::new("too_large", format!("{} bytes", meta.len())));
            }
            let html = std::fs::read(path).map_err(|e| DeckError::new("not_found", e.to_string()))?;
            let mut assets = Assets::new();
            let html = if meta.len() > MAX_HTML { media::separate(html, &mut assets)? } else { html };
            if html.len() as u64 > MAX_HTML {
                return Err(DeckError::new("too_large", "document exceeds 16 MiB"));
            }
            Ok(LoadedDeck { kind, html, manifest: None, encrypted: false, missing: Vec::new(), cover: None, assets })
        }
        DeckKind::Hppt => {
            if media::peek(path).as_deref() == Some(media::FORMAT) {
                return media::read(path);
            }
            // Room for the encryption wrapper around a package of the maximum size.
            if meta.len() > MAX_PACKAGE + 64 * 1024 {
                return Err(DeckError::new("too_large", format!("{} bytes", meta.len())));
            }
            let bytes = std::fs::read(path).map_err(|e| DeckError::new("not_found", e.to_string()))?;
            let encrypted = crate::package::peek_format(&bytes).as_deref() == Some(crate::package::ENCRYPTED_FORMAT);
            let bytes = if encrypted {
                crate::package::decrypt(&bytes, password.unwrap_or(""))?
            } else if bytes.len() as u64 > MAX_PACKAGE {
                return Err(DeckError::new("too_large", format!("{} bytes", bytes.len())));
            } else {
                bytes
            };
            let len = bytes.len() as u64;
            let (html, manifest, cover) = read_package_with_cover(std::io::Cursor::new(bytes), len)?;
            Ok(LoadedDeck {
                kind,
                html,
                manifest: Some(manifest),
                encrypted,
                missing: Vec::new(),
                cover,
                assets: Assets::new(),
            })
        }
        // A folder packed as .zip: its resources are inlined into one document.
        DeckKind::Zip => {
            if meta.len() > MAX_ZIP {
                return Err(DeckError::new("too_large", format!("{} bytes", meta.len())));
            }
            let file = std::fs::File::open(path).map_err(|e| DeckError::new("not_found", e.to_string()))?;
            let deck = crate::zipdeck::load(file, meta.len(), true)?;
            Ok(LoadedDeck {
                kind,
                html: deck.html,
                manifest: None,
                encrypted: false,
                missing: deck.missing,
                assets: deck.assets,
                cover: None,
            })
        }
    }
}

/// Reads and verifies an `hppt/1` package (spec §4).
#[cfg_attr(not(test), allow(dead_code))]
pub fn read_package<R: Read + std::io::Seek>(
    reader: R,
    file_len: u64,
) -> Result<(Vec<u8>, serde_json::Value), DeckError> {
    read_package_with_cover(reader, file_len).map(|(html, manifest, _)| (html, manifest))
}

/// The verified `index.html`, manifest and optional `cover.png` of a package.
pub type PackageContents = (Vec<u8>, serde_json::Value, Option<Vec<u8>>);

/// Like [`read_package`], also returning the verified `cover.png` bytes when present.
/// The cover's content is not interpreted here; see `thumbs::is_png`.
pub fn read_package_with_cover<R: Read + std::io::Seek>(
    reader: R,
    file_len: u64,
) -> Result<PackageContents, DeckError> {
    use zip::CompressionMethod;

    let damaged = |detail: &str| DeckError::new("damaged", detail.to_string());
    let mut archive = zip::ZipArchive::new(reader).map_err(|_| DeckError::new("not_a_package", "not a zip archive"))?;
    if archive.is_empty() || archive.len() > ALLOWED_ENTRIES.len() {
        return Err(damaged("unexpected number of entries"));
    }

    // Check the central directory before decompressing anything.
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i).map_err(|_| damaged("unreadable entry"))?;
        let name = entry.name().map_err(|_| damaged("unreadable name"))?;
        if !ALLOWED_ENTRIES.contains(&name.as_ref()) {
            return Err(damaged("unexpected entry name"));
        }
        if i == 0 && name != "manifest.json" {
            return Err(damaged("manifest.json must be the first entry"));
        }
        if entry.is_dir() || entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            return Err(damaged("directories and links are not allowed"));
        }
        if !matches!(entry.compression(), CompressionMethod::Stored | CompressionMethod::Deflated) {
            return Err(damaged("unsupported compression method"));
        }
        total = total.saturating_add(entry.size());
    }
    if total > MAX_UNCOMPRESSED || total > file_len.max(1).saturating_mul(MAX_RATIO) {
        return Err(DeckError::new("too_large", "uncompressed size or ratio over the limit"));
    }

    let manifest_bytes = read_entry(&mut archive, "manifest.json", MAX_MANIFEST)?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&manifest_bytes).map_err(|_| damaged("manifest.json is not valid JSON"))?;
    match manifest.get("format").and_then(|v| v.as_str()) {
        Some("hppt/1") => {}
        Some(other) => return Err(DeckError::new("unsupported_format", other.chars().take(40).collect::<String>())),
        None => return Err(damaged("manifest has no format")),
    }
    if manifest.get("entry").and_then(|v| v.as_str()) != Some("index.html") {
        return Err(damaged("entry must be index.html"));
    }
    let files = manifest.get("files").and_then(|v| v.as_object()).ok_or_else(|| damaged("manifest has no files"))?;

    let mut html = None;
    let mut cover = None;
    for i in 1..archive.len() {
        let name = archive
            .by_index_raw(i)
            .map_err(|_| damaged("unreadable entry"))?
            .name()
            .map_err(|_| damaged("unreadable name"))?
            .into_owned();
        let declared = files.get(&name).ok_or_else(|| damaged("file missing from manifest"))?;
        let bytes = declared.get("bytes").and_then(|v| v.as_u64()).ok_or_else(|| damaged("file size missing"))?;
        let sha = declared.get("sha256").and_then(|v| v.as_str()).ok_or_else(|| damaged("checksum missing"))?;
        let limit = if name == "index.html" { MAX_HTML } else { MAX_UNCOMPRESSED };
        if bytes > limit {
            return Err(DeckError::new("too_large", name));
        }
        let data = read_entry(&mut archive, &name, bytes)?;
        if data.len() as u64 != bytes || hex(&Sha256::digest(&data)) != sha.to_ascii_lowercase() {
            return Err(damaged("size or checksum mismatch"));
        }
        if name == "index.html" {
            html = Some(data);
        } else if name == "cover.png" {
            cover = Some(data);
        }
    }
    for name in files.keys() {
        if archive.by_name(name).is_err() {
            return Err(damaged("manifest lists a file that is not in the package"));
        }
    }
    let html = html.ok_or_else(|| damaged("index.html is missing"))?;
    Ok((html, manifest, cover))
}

/// Reads one entry, refusing to inflate more than `limit` bytes.
fn read_entry<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    name: &str,
    limit: u64,
) -> Result<Vec<u8>, DeckError> {
    let entry = archive.by_name(name).map_err(|_| DeckError::new("damaged", format!("{name} is missing")))?;
    let mut data = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| DeckError::new("damaged", format!("{name} cannot be decompressed")))?;
    if data.len() as u64 > limit {
        return Err(DeckError::new("damaged", format!("{name} is larger than declared")));
    }
    Ok(data)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Inserts the bridge script as early as possible without changing the document mode:
/// right after `<head ...>`, else after `<html ...>`, else after the doctype, else at the start.
pub fn inject_bridge(html: &[u8]) -> Vec<u8> {
    inject(html, &format!("<script>{BRIDGE}</script>"))
}

/// Inserts markup at the same early point as the bridge.
pub fn inject(html: &[u8], tag: &str) -> Vec<u8> {
    let at = insertion_point(html);
    let mut out = Vec::with_capacity(html.len() + tag.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(tag.as_bytes());
    out.extend_from_slice(&html[at..]);
    out
}

fn insertion_point(html: &[u8]) -> usize {
    let scan = &html[..html.len().min(64 * 1024)];
    let lower: Vec<u8> = scan.iter().map(|b| b.to_ascii_lowercase()).collect();
    let after_tag = |name: &[u8]| -> Option<usize> {
        let mut from = 0;
        while let Some(pos) = find(&lower[from..], name) {
            let start = from + pos;
            // Require a tag boundary so "<header" does not match "<head".
            let next = lower.get(start + name.len()).copied();
            if matches!(next, Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r') | Some(b'/')) {
                return find(&lower[start..], b">").map(|end| start + end + 1);
            }
            from = start + name.len();
        }
        None
    };
    if let Some(at) = after_tag(b"<head") {
        return at;
    }
    if let Some(at) = after_tag(b"<html") {
        return at;
    }
    let body = if lower.starts_with(&[0xef, 0xbb, 0xbf]) { 3 } else { 0 };
    let trimmed = lower[body..].iter().position(|b| !b.is_ascii_whitespace()).map_or(body, |p| body + p);
    if lower[trimmed..].starts_with(b"<!doctype") {
        if let Some(end) = find(&lower[trimmed..], b">") {
            return trimmed + end + 1;
        }
    }
    body
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Handles `hpptdeck://localhost/<id>` (and `http://hpptdeck.localhost/<id>` on Windows).
pub fn serve(store: &DeckStore, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path().trim_start_matches('/');
    let (id, resource) = path.split_once('/').unwrap_or((path, "index.html"));
    if resource != "index.html" {
        let asset = store.decks.lock().unwrap().get(id).and_then(|s| s.assets.get(resource)).cloned();
        return asset
            .and_then(|a| media::serve(request, resource, a))
            .unwrap_or_else(|| Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap());
    }
    #[cfg(windows)]
    let origin = "http://hpptdeck.localhost";
    #[cfg(not(windows))]
    let origin = "hpptdeck://localhost";
    let allowed = format!("{origin}/{id}/assets/");
    let csp = DECK_CSP
        .replace("img-src data:", &format!("img-src {allowed} data:"))
        .replace("media-src data:", &format!("media-src {allowed} data:"));
    match store.get(id) {
        Some(html) => Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Content-Security-Policy", csp)
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .body(Cow::Owned(html.as_ref().clone()))
            .unwrap(),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("Content-Type", "text/plain")
            .body(Cow::Borrowed(&b"deck not found"[..]))
            .unwrap(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn package(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut buf);
        for (name, data) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        buf.into_inner()
    }

    fn manifest_for(html: &[u8], format: &str) -> Vec<u8> {
        serde_json::json!({
            "format": format, "protocol": 1, "title": "T", "entry": "index.html",
            "files": { "index.html": { "bytes": html.len(), "sha256": hex(&Sha256::digest(html)) } }
        })
        .to_string()
        .into_bytes()
    }

    fn open(bytes: Vec<u8>) -> Result<(Vec<u8>, serde_json::Value), DeckError> {
        let len = bytes.len() as u64;
        read_package(Cursor::new(bytes), len)
    }

    #[test]
    fn reads_a_valid_package() {
        let html = b"<!doctype html><title>T</title>";
        let (out, manifest) =
            open(package(&[("manifest.json", &manifest_for(html, "hppt/1")), ("index.html", html)])).unwrap();
        assert_eq!(out, html);
        assert_eq!(manifest["title"], "T");
    }

    #[test]
    fn returns_a_verified_cover() {
        let html = b"<!doctype html><title>T</title>";
        let cover = b"\x89PNG\r\n\x1a\nnot really";
        let manifest = serde_json::json!({
            "format": "hppt/1", "entry": "index.html",
            "files": {
                "index.html": { "bytes": html.len(), "sha256": hex(&Sha256::digest(html)) },
                "cover.png": { "bytes": cover.len(), "sha256": hex(&Sha256::digest(cover)) },
            }
        })
        .to_string();
        let bytes = package(&[("manifest.json", manifest.as_bytes()), ("index.html", html), ("cover.png", cover)]);
        let len = bytes.len() as u64;
        let (_, _, found) = read_package_with_cover(Cursor::new(bytes), len).unwrap();
        assert_eq!(found.as_deref(), Some(&cover[..]));
        let plain = package(&[("manifest.json", &manifest_for(html, "hppt/1")), ("index.html", html)]);
        let len = plain.len() as u64;
        assert!(read_package_with_cover(Cursor::new(plain), len).unwrap().2.is_none());
    }

    #[test]
    fn rejects_tampered_content() {
        let html = b"<!doctype html><title>T</title>";
        let err =
            open(package(&[("manifest.json", &manifest_for(html, "hppt/1")), ("index.html", b"<!doctype html>EVIL")]))
                .unwrap_err();
        assert_eq!(err.code, "damaged");
    }

    #[test]
    fn rejects_other_formats_and_layouts() {
        let html = b"<p>x</p>";
        let other = open(package(&[("manifest.json", &manifest_for(html, "huique.show/1")), ("index.html", html)]))
            .unwrap_err();
        assert_eq!(other.code, "unsupported_format");
        let order =
            open(package(&[("index.html", html), ("manifest.json", &manifest_for(html, "hppt/1"))])).unwrap_err();
        assert_eq!(order.code, "damaged");
        let extra =
            open(package(&[("manifest.json", &manifest_for(html, "hppt/1")), ("index.html", html), ("../x", b"")]))
                .unwrap_err();
        assert_eq!(extra.code, "damaged");
        assert_eq!(open(b"not a zip".to_vec()).unwrap_err().code, "not_a_package");
    }

    #[test]
    fn rejects_zip_bombs() {
        let html = vec![b' '; 2 * 1024 * 1024];
        let bytes = package(&[("manifest.json", &manifest_for(&html, "hppt/1")), ("index.html", &html)]);
        // Two megabytes of spaces compress far better than 100:1.
        assert_eq!(open(bytes).unwrap_err().code, "too_large");
    }

    #[test]
    fn injects_bridge_without_changing_document_mode() {
        let s = |b: &[u8]| String::from_utf8(inject_bridge(b)).unwrap();
        assert!(s(b"<!doctype html><html><head><title>x</title>").starts_with("<!doctype html><html><head><script>"));
        assert!(s(b"<!DOCTYPE html>\n<HTML lang=en><HEAD data-x=1>").contains("<HEAD data-x=1><script>"));
        assert!(s(b"<!doctype html><header></header>").starts_with("<!doctype html><script>"));
        assert!(s(b"<p>bare</p>").starts_with("<script>"));
    }
}

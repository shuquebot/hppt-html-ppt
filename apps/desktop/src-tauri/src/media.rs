//! hppt/2 keeps media as seekable ZIP entries. HTML, never a whole movie,
//! crosses the WebView boundary. Files stay open for the lifetime of a deck.
use crate::deck::{hex, DeckError, LoadedDeck, MAX_HTML};
use crate::{package, DeckKind};
use regex::bytes::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::http::{Request, Response};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

pub const FORMAT: &str = "hppt/2";
const MAX_FILES: usize = 2000;
const MAX_IMAGE: u64 = 128 * 1024 * 1024;
const MAX_MANIFEST: u64 = 1024 * 1024;
const CHUNK: u64 = 2 * 1024 * 1024;
pub type Assets = BTreeMap<String, Asset>;
type Result<T> = std::result::Result<T, DeckError>;

#[derive(Clone, Debug)]
pub struct Asset {
    file: Arc<Mutex<File>>,
    offset: u64,
    pub size: u64,
    digest: String,
}

fn damaged(why: impl ToString) -> DeckError {
    DeckError::new("damaged", why.to_string())
}
pub fn failed(why: impl ToString) -> DeckError {
    DeckError::new("write_failed", why.to_string())
}
fn limit() -> DeckError {
    DeckError::new("too_large", "document or asset inventory too large")
}

const TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("mp4", "video/mp4"),
    ("webm", "video/webm"),
    ("mov", "video/quicktime"),
    ("ogv", "video/ogg"),
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("wav", "audio/wav"),
    ("oga", "audio/ogg"),
    ("weba", "audio/webm"),
    ("flac", "audio/flac"),
    ("opus", "audio/opus"),
];
pub fn extension(mime: &str) -> Option<&'static str> {
    let mime = match mime {
        "audio/x-wav" => "audio/wav",
        "audio/x-m4a" => "audio/mp4",
        "image/jpg" => "image/jpeg",
        other => other,
    };
    TYPES.iter().find(|(_, m)| *m == mime).map(|(e, _)| *e)
}
fn mime(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1;
    TYPES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}
fn key(hash: &str, ext: &str) -> String {
    format!("assets/{hash}.{ext}")
}

fn transfer(mut input: impl Read, mut output: impl Write) -> Result<(u64, String)> {
    let mut hash = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    let mut size = 0;
    loop {
        let n = input.read(&mut buf).map_err(damaged)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        output.write_all(&buf[..n]).map_err(failed)?;
        size += n as u64;
    }
    Ok((size, hex(&hash.finalize())))
}

// Compressed ZIP imports and editor selections are immutable snapshots.
// Anonymous temporary files disappear on the last handle closing, including undo.
pub fn stage(assets: &mut Assets, ext: &str, input: impl Read) -> Result<String> {
    let image = TYPES.iter().any(|(suffix, kind)| ext == *suffix && kind.starts_with("image/"));
    let mut file = tempfile::tempfile().map_err(failed)?;
    let (size, digest) = transfer(input.take(if image { MAX_IMAGE + 1 } else { u64::MAX }), &mut file)?;
    if image && size > MAX_IMAGE {
        return Err(limit());
    }
    let name = key(&digest, ext);
    if assets.len() >= MAX_FILES && !assets.contains_key(&name) {
        return Err(limit());
    }
    assets.entry(name.clone()).or_insert_with(|| Asset { file: Arc::new(Mutex::new(file)), offset: 0, size, digest });
    Ok(name)
}

impl Asset {
    fn copy(&self, out: impl Write) -> Result<()> {
        let mut file = self.file.lock().unwrap();
        file.seek(SeekFrom::Start(self.offset)).map_err(damaged)?;
        let (size, digest) = transfer((&mut *file).take(self.size), out)?;
        if self.size != size || self.digest != digest {
            return Err(damaged("media changed during save"));
        }
        Ok(())
    }
}

pub fn peek(path: &Path) -> Option<String> {
    let mut zip = ZipArchive::new(File::open(path).ok()?).ok()?;
    let entry = zip.by_index(0).ok()?;
    if entry.name_raw() != b"manifest.json" || entry.size() > MAX_MANIFEST {
        return None;
    }
    let mut bytes = Vec::new();
    entry.take(MAX_MANIFEST + 1).read_to_end(&mut bytes).ok()?;
    serde_json::from_slice::<Value>(&bytes).ok()?["format"].as_str().map(str::to_owned)
}

pub fn read(path: &Path) -> Result<LoadedDeck> {
    let file = File::open(path).map_err(damaged)?;
    let len = file.metadata().map_err(damaged)?.len();
    let mut zip = ZipArchive::new(file.try_clone().map_err(damaged)?).map_err(damaged)?;
    if !(3..=MAX_FILES + 3).contains(&zip.len()) {
        return Err(damaged("entry count"));
    }
    let manifest: Value = {
        let first = zip.by_index(0).map_err(damaged)?;
        if first.name_raw() != b"manifest.json" || first.size() > MAX_MANIFEST || first.is_dir() || first.is_symlink() {
            return Err(damaged("manifest"));
        }
        serde_json::from_reader(first.take(MAX_MANIFEST + 1)).map_err(damaged)?
    };
    if manifest["format"] != FORMAT || manifest["entry"] != "index.html" {
        return Err(damaged("invalid entry"));
    }
    let files = manifest["files"].as_object().ok_or_else(|| damaged("missing files"))?;
    if files.len() != zip.len() - 1 {
        return Err(damaged("inventory mismatch"));
    }
    let file = Arc::new(Mutex::new(file));
    let mut assets = Assets::new();
    let mut html = None;
    let mut cover = None;
    let mut remaining = len;
    for i in 1..zip.len() {
        let entry = zip.by_index(i).map_err(damaged)?;
        let name = std::str::from_utf8(entry.name_raw()).map_err(damaged)?.to_owned();
        let size = entry.size();
        if entry.is_dir()
            || entry.is_symlink()
            || entry.encrypted()
            || files.get(&name).and_then(|v| v["bytes"].as_u64()) != Some(size)
        {
            return Err(damaged("bad file metadata"));
        }
        let sha = files[&name]["sha256"].as_str().ok_or_else(|| damaged("missing digest"))?;
        if name == "index.html" || name == "cover.png" {
            let (slot, max) = if name == "index.html" { (&mut html, MAX_HTML) } else { (&mut cover, 1024 * 1024) };
            if slot.is_some() || size > max {
                return Err(limit());
            }
            let mut data = Vec::new();
            let (got, digest) = transfer(entry.take(size + 1), &mut data)?;
            if got != size || digest != sha {
                return Err(damaged("invalid document digest"));
            }
            *slot = Some(data)
        } else {
            let Some(kind) = mime(&name) else { return Err(damaged("unknown media")) };
            if entry.compression() != CompressionMethod::Stored
                || entry.compressed_size() != size
                || assets.len() >= MAX_FILES
            {
                return Err(damaged("invalid media storage"));
            }
            if kind.starts_with("image/") && size > MAX_IMAGE {
                return Err(limit());
            }
            remaining = remaining.checked_sub(size).ok_or_else(|| damaged("media exceeds package length"))?;
            let offset = entry.data_start().ok_or_else(|| damaged("missing media offset"))?;
            if offset > len || size > len - offset {
                return Err(damaged("invalid range"));
            }
            let (got, digest) = transfer(entry, std::io::sink())?;
            if got != size
                || digest != sha
                || name != key(&digest, extension(kind).unwrap())
                || assets.contains_key(&name)
            {
                return Err(damaged("bad media digest or name"));
            }
            assets.insert(name, Asset { offset, file: file.clone(), size, digest });
        }
    }
    let html = html.ok_or_else(|| damaged("missing index"))?;
    check_refs(&html, &assets)?;
    Ok(LoadedDeck {
        kind: DeckKind::Hppt,
        html,
        manifest: Some(manifest),
        encrypted: false,
        missing: vec![],
        cover,
        assets,
    })
}

static INLINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:(?:\bsrc|\bposter)\s*=\s*["']?|url\(\s*["']?|"src"\s*:\s*")(data:([a-z]+/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+))"#).unwrap()
});
static REFS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"assets/[0-9a-f]{64}\.[a-z0-9]+").unwrap());
fn check_refs(html: &[u8], assets: &Assets) -> Result<()> {
    for m in REFS.find_iter(html) {
        if !assets.contains_key(std::str::from_utf8(m.as_bytes()).unwrap()) {
            return Err(damaged("missing media"));
        }
    }
    Ok(())
}

pub fn separate(html: Vec<u8>, assets: &mut Assets) -> Result<Vec<u8>> {
    let mut result = vec![];
    let mut pos = 0;
    for cap in INLINE.captures_iter(&html) {
        let Some(ext) = extension(&String::from_utf8_lossy(&cap[2]).to_ascii_lowercase()) else { continue };
        let data = cap.get(1).unwrap();
        let reader = base64::read::DecoderReader::new(&cap[3], &base64::engine::general_purpose::STANDARD);
        let name = match stage(assets, ext, reader) {
            Ok(name) => name,
            Err(e) if e.code == "damaged" => continue,
            Err(e) => return Err(e),
        };
        result.extend_from_slice(&html[pos..data.start()]);
        result.extend_from_slice(name.as_bytes());
        pos = data.end();
    }
    if pos == 0 {
        return Ok(html);
    }
    result.extend_from_slice(&html[pos..]);
    Ok(result)
}

pub fn write_html(out: &mut impl Write, html: &[u8], assets: &Assets) -> Result<()> {
    let mut pos = 0;
    for m in REFS.find_iter(html) {
        let name = std::str::from_utf8(m.as_bytes()).unwrap();
        let asset = assets.get(name).ok_or_else(|| damaged("media missing"))?;
        out.write_all(&html[pos..m.start()]).map_err(failed)?;
        write!(out, "data:{};base64,", mime(name).unwrap()).map_err(failed)?;
        let mut encoded = base64::write::EncoderWriter::new(&mut *out, &base64::engine::general_purpose::STANDARD);
        asset.copy(&mut encoded)?;
        encoded.finish().map_err(failed)?;
        pos = m.end();
    }
    out.write_all(&html[pos..]).map_err(failed)
}

pub fn write_package(
    out: impl Write + Seek,
    html: &[u8],
    mut manifest: Value,
    cover: Option<&[u8]>,
    assets: &Assets,
) -> Result<()> {
    if html.len() as u64 > MAX_HTML {
        return Err(limit());
    }
    let mut used = BTreeMap::new();
    for m in REFS.find_iter(html) {
        let name = std::str::from_utf8(m.as_bytes()).unwrap();
        used.insert(name, assets.get(name).ok_or_else(|| damaged("missing media"))?);
    }
    let mut out = out;
    if used.len() > MAX_FILES || cover.is_some_and(|c| c.len() > 1024 * 1024) {
        return Err(limit());
    }
    if used.is_empty() {
        let bytes = package::write_with_cover(html, &manifest, cover)?;
        crate::deck::read_package(std::io::Cursor::new(&bytes), bytes.len() as u64)?;
        return out.write_all(&bytes).map_err(failed);
    }
    manifest["format"] = json!(FORMAT);
    manifest["entry"] = json!("index.html");
    manifest["protocol"] = json!(1);
    manifest["files"] = json!({"index.html":package::file_entry(html)});
    if let Some(c) = cover {
        manifest["files"]["cover.png"] = package::file_entry(c)
    }
    for (name, item) in &used {
        manifest["files"][*name] = json!({"bytes":item.size,"sha256":item.digest})
    }
    let info = serde_json::to_vec_pretty(&manifest).map_err(failed)?;
    if info.len() as u64 > MAX_MANIFEST {
        return Err(limit());
    }
    let mut zip = ZipWriter::new(out);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, data) in [("manifest.json", Some(info.as_slice())), ("index.html", Some(html)), ("cover.png", cover)] {
        if let Some(data) = data {
            zip.start_file(name, options).map_err(failed)?;
            zip.write_all(data).map_err(failed)?;
        }
    }
    for (name, item) in used {
        zip.start_file(name, options.large_file(item.size >= u32::MAX as u64)).map_err(failed)?;
        item.copy(&mut zip)?;
    }
    zip.finish().map_err(failed)?;
    Ok(())
}

fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (lo, hi) = value.strip_prefix("bytes=")?.split_once('-')?;
    if size == 0 {
        return None;
    }
    let start = if lo.is_empty() { size.saturating_sub(hi.parse().ok()?) } else { lo.parse().ok()? };
    let end = if lo.is_empty() || hi.is_empty() { size - 1 } else { hi.parse::<u64>().ok()?.min(size - 1) };
    if start > end {
        return None;
    }
    Some((start, end.min(start.saturating_add(CHUNK - 1))))
}

pub fn serve(request: &Request<Vec<u8>>, name: &str, asset: Asset) -> Option<Response<Cow<'static, [u8]>>> {
    let mime = mime(name)?;
    let size = asset.size;
    let mut response = Response::builder()
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
    let head = request.method() == "HEAD";
    let (start, count) = if let Some(raw) = request.headers().get("range") {
        match range(raw.to_str().ok()?, size) {
            Some((start, end)) => {
                response = response.status(206).header("Content-Range", format!("bytes {start}-{end}/{size}"));
                (start, end - start + 1)
            }
            None => {
                return response
                    .status(416)
                    .header("Content-Range", format!("bytes */{size}"))
                    .body(Cow::Owned(vec![]))
                    .ok()
            }
        }
    } else if !head && !mime.starts_with("image/") && size > CHUNK {
        response = response.status(206).header("Content-Range", format!("bytes 0-{}/{size}", CHUNK - 1));
        (0, CHUNK)
    } else {
        (0, size)
    };
    let mut data = vec![];
    if !head {
        if count > MAX_IMAGE {
            return None;
        }
        data.resize(count as usize, 0);
        let mut f = asset.file.lock().ok()?;
        f.seek(SeekFrom::Start(asset.offset + start)).ok()?;
        f.read_exact(&mut data).ok()?;
    }
    response.header("Content-Length", count).body(Cow::Owned(data)).ok()
}

// Encryption v1 authenticates one complete, bounded, self-contained package.
pub fn legacy_html(html: &[u8], assets: &Assets) -> Result<Vec<u8>> {
    let mut size = html.len() as u64;
    for m in REFS.find_iter(html) {
        let asset = assets.get(std::str::from_utf8(m.as_bytes()).unwrap()).ok_or_else(|| damaged("missing media"))?;
        size = size
            .saturating_sub(m.len() as u64)
            .saturating_add(asset.size.div_ceil(3).saturating_mul(4))
            .saturating_add(32);
        if size > MAX_HTML {
            return Err(DeckError::new("encrypted_size", "encrypted v1 size limit"));
        }
    }
    let mut data = Vec::new();
    write_html(&mut data, html, assets)?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deck::{read_deck, serve, DeckStore};
    #[test]
    fn embedded_media_become_deduplicated_relative_urls_and_export_inline() {
        let input=br#"<img src="data:image/png;base64,aGVsbG8="><style>.bg{background:url('data:image/png;base64,aGVsbG8=')}</style><script type="application/json">{"src":"data:audio/mpeg;base64,YXVk"}</script>"#;
        let mut assets = Assets::new();
        let html = separate(input.to_vec(), &mut assets).unwrap();
        assert_eq!(assets.len(), 2);
        assert_eq!(REFS.find_iter(&html).count(), 3);
        let mut output = vec![];
        write_html(&mut output, &html, &assets).unwrap();
        assert_eq!(output, input);
        assert!(separate(b"<img src='data:image/png;base64,broken'>".to_vec(), &mut assets).is_ok());
    }
    #[test]
    fn import_folder_zip_then_save_twice_without_embedding() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("show.zip");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("index.html", opts).unwrap();
        zip.write_all(br#"<video src="clip.mp4"></video><audio src="song.mp3"></audio><video src="clip.mp4"></video>"#)
            .unwrap();
        zip.start_file("clip.mp4", opts).unwrap();
        std::io::copy(&mut std::io::repeat(42).take(MAX_HTML + 1), &mut zip).unwrap();
        zip.start_file("song.mp3", opts).unwrap();
        zip.write_all(b"music").unwrap();
        drop(zip.finish().unwrap());
        let deck = read_deck(&path, None).unwrap();
        assert!(deck.html.len() < 512 && deck.missing.is_empty());
        assert_eq!(deck.assets.len(), 2);
        assert_eq!(REFS.find_iter(&deck.html).count(), 3);
        let html = String::from_utf8(deck.html).unwrap();
        let out = path.with_extension("hppt");
        let name = out.to_string_lossy().into_owned();
        crate::edits::save(
            path.to_string_lossy().into_owned(),
            String::new(),
            html.clone(),
            Some(name.clone()),
            &deck.assets,
        )
        .unwrap();
        let changed = format!("{html}<b>new</b>");
        let loaded = read_deck(&out, None).unwrap();
        crate::edits::save(name, html, changed.clone(), None, &loaded.assets).unwrap();
        let reopened = read_deck(&out, None).unwrap();
        assert_eq!(reopened.html, changed.as_bytes());
        assert_eq!(reopened.assets.len(), 2);
    }

    #[test]
    fn large_assets_can_seek_resave_and_detect_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("show.hppt");
        let size = 26 * 1024 * 1024;
        let mut assets = Assets::new();
        let video = stage(&mut assets, "mp4", std::io::repeat(123).take(size)).unwrap();
        stage(&mut assets, "png", &b"unused"[..]).unwrap();
        let source = format!("<video src='{video}'></video>");
        assert_eq!(legacy_html(source.as_bytes(), &assets).unwrap_err().code, "encrypted_size");
        let name = path.to_str().unwrap().to_owned();
        crate::edits::save("import.html".into(), "".into(), source.clone(), Some(name.clone()), &assets).unwrap();
        assert!(path.metadata().unwrap().len() > size);
        let loaded = read_deck(&path, None).unwrap();
        assert_eq!(loaded.assets.len(), 1);
        assert_eq!(loaded.html, source.as_bytes());
        assert_eq!(loaded.manifest.unwrap()["format"], FORMAT);
        let store = DeckStore::default();
        let offset = loaded.assets[&video].offset;
        let id = store.put(loaded.html, loaded.assets.clone());
        let chunk = |id: &str, name: &str, range: &str| {
            serve(&store, &Request::builder().uri(format!("/{id}/{name}")).header("Range", range).body(vec![]).unwrap())
        };
        let first = chunk(&id, &video, "bytes=0-1");
        assert_eq!(first.status(), 206);
        assert_eq!(first.body().as_ref(), &[123, 123]);
        assert_eq!(chunk(&id, &video, "bytes=0-").body().len(), CHUNK as usize);
        assert_eq!(chunk(&id, &video, "bytes=-9").body().len(), 9);
        assert_eq!(chunk(&id, &video, "bytes=50000000-").status(), 416);
        assert_eq!(chunk(&id, "assets/../index.html", "bytes=1-2").status(), 404);
        assert_eq!(chunk("foreign", &video, "bytes=0-1").status(), 404);
        store.remove(&id);
        assert_eq!(chunk(&id, &video, "bytes=1-2").status(), 404);
        let mut file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.seek(SeekFrom::Start(offset + 5)).unwrap();
        file.write_all(b"BAD").unwrap();
        drop(file);
        assert_eq!(read_deck(&path, None).err().unwrap().code, "damaged");
    }
}

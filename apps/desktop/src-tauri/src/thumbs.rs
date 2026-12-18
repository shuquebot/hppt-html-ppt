//! Shelf thumbnails: the package's `cover.png`, else a picture of the deck's first step.
//!
//! Decks are untrusted, so the first step is rendered the same way it is presented: in a
//! sandboxed frame, served over the `hpptdeck` scheme with the deck CSP. The frame lives in
//! a hidden window of its own whose page (`/thumb/<id>`) is ours; when the bridge reports
//! the deck ready, that page requests `/thumb-ready/<id>` and the window is captured with
//! the platform webview's own snapshot API. Nothing of the deck runs in the interface's
//! origin, and the frame is never read from script.
//!
//! Thumbnails are cached in the app cache folder, keyed by the deck's path, size and
//! modification time. Thumbnails of encrypted decks are kept in memory only.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use sha2::{Digest, Sha256};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::oneshot;

use crate::deck::{self, hex};

/// The size the first step is laid out at, as on a common projector.
const RENDER_WIDTH: f64 = 1280.0;
const RENDER_HEIGHT: f64 = 720.0;
/// Width of a shelf cover, in pixels.
const THUMB_WIDTH: f64 = 640.0;
/// Target size of a rendered thumbnail; JPEG quality is lowered until it fits.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const TARGET_BYTES: usize = 60 * 1024;
/// Largest rendered picture kept at all (Windows captures at full size).
const MAX_RENDER_BYTES: usize = 400 * 1024;
/// Largest `cover.png` shown on the shelf.
const MAX_COVER_BYTES: usize = 1024 * 1024;
const MAX_COVER_SIDE: u32 = 8192;
/// Everything from opening the hidden window to the finished picture.
const TOTAL_TIME: Duration = Duration::from_secs(6);
/// Bumped when the way thumbnails are made changes, so old cache entries are not reused.
const CACHE_VERSION: &str = "1";
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The page that hosts one deck for capture. Its script is constant (allowed by hash);
/// the deck id is read from the frame's attribute.
const HOST_SCRIPT: &str = r#"(function () {
  var frame = document.getElementById('deck')
  var step = Number(location.hash.slice(1)) || 0
  var started = false, done = false
  function capture() {
    if (done) return
    done = true
    // Keep the existing shelf delay; step previews already waited for goto.
    setTimeout(function () { new Image().src = '/thumb-ready/' + frame.getAttribute('data-id') }, location.hash ? 120 : 700)
  }
  function fit(w, h) {
    var s = Math.min(innerWidth / w, innerHeight / h)
    frame.style.width = w + 'px'
    frame.style.height = h + 'px'
    frame.style.transform = 'translate(-50%, -50%) scale(' + s + ')'
  }
  addEventListener('message', function (event) {
    if (event.source !== frame.contentWindow) return
    var d = event.data
    if (!d || typeof d !== 'object' || d.hppt !== 1) return
    if (d.type === 'audio-support' && location.hash) {
      frame.contentWindow.postMessage({ hppt: 1, type: 'step-preview' }, '*')
    } else if (d.type === 'viewport') {
      var w = Number(d.width), h = Number(d.height)
      if (w >= 320 && h >= 240 && w <= 7680 && h <= 4320) fit(w, h)
    } else if (d.type === 'ready' && !started) {
      started = true
      if (!step) return capture()
      frame.contentWindow.postMessage({ hppt: 1, type: 'goto', index: step, seq: 1 }, '*')
    } else if (started && d.type === 'shown' && d.index === step) {
      capture()
    }
  })
})()"#;

/// Added to a deck rendered for a thumbnail: finishes entrance animations at once (a hidden
/// page may not run them) and keeps media silent.
const GUARD: &str = "<style>*,*::before,*::after{animation-delay:-60s!important;animation-duration:1ms!important;\
animation-iteration-count:1!important;transition:none!important}</style>\
<script>document.addEventListener('play',function(e){try{e.target.muted=true;e.target.pause()}catch(_){}},true)</script>";

#[derive(Default)]
pub struct Thumbnails {
    /// One rendering at a time.
    render: tokio::sync::Mutex<()>,
    /// Thumbnails of encrypted decks, never written to disk.
    memory: Mutex<HashMap<String, String>>,
    /// Decks that could not be rendered this session.
    failed: Mutex<HashSet<String>>,
    /// Renderings waiting for their deck to report ready, by deck id.
    waiting: Mutex<HashMap<String, oneshot::Sender<()>>>,
    next: AtomicU64,
}

/// The cache key of a deck file in a given state: the same path, size and modification
/// time give the same key, so an edited deck gets a new thumbnail.
pub fn cache_key(path: &str, bytes: u64, modified_ms: u128) -> String {
    let mut hash = Sha256::new();
    hash.update(CACHE_VERSION.as_bytes());
    hash.update([0]);
    hash.update(path.as_bytes());
    hash.update([0]);
    hash.update(bytes.to_le_bytes());
    hash.update(modified_ms.to_le_bytes());
    hex(&hash.finalize())
}

/// Prefix shared by every cache file of one path, so older ones can be removed.
fn path_prefix(path: &str) -> String {
    hex(&Sha256::digest(path.as_bytes()))[..16].to_owned()
}

/// Whether `bytes` are a plausible PNG image: the signature, then an `IHDR` chunk with a
/// sensible size. The picture itself is decoded by the interface's image element.
pub fn is_png(bytes: &[u8]) -> bool {
    if bytes.len() < 33 || !bytes.starts_with(PNG_SIGNATURE) {
        return false;
    }
    let be = |at: usize| u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    let (width, height) = (be(16), be(20));
    be(8) == 13
        && &bytes[12..16] == b"IHDR"
        && (1..=MAX_COVER_SIDE).contains(&width)
        && (1..=MAX_COVER_SIDE).contains(&height)
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn cache_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("thumbnails"))
}

fn cached(dir: &Path, prefix: &str, key: &str) -> Option<String> {
    for (ext, mime) in [("jpg", "image/jpeg"), ("png", "image/png")] {
        if let Ok(bytes) = std::fs::read(dir.join(format!("{prefix}-{key}.{ext}"))) {
            return Some(data_url(mime, &bytes));
        }
    }
    None
}

/// Stores a thumbnail and removes the ones made for earlier versions of the same file.
fn store(dir: &Path, prefix: &str, key: &str, ext: &str, bytes: &[u8]) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let name = format!("{prefix}-{key}.{ext}");
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let other = entry.file_name().to_string_lossy().into_owned();
            if other.starts_with(&format!("{prefix}-")) && other != name {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    let temp = dir.join(format!(".{name}.tmp"));
    if std::fs::write(&temp, bytes).is_ok() && std::fs::rename(&temp, dir.join(&name)).is_err() {
        let _ = std::fs::remove_file(&temp);
    }
}

/// Returns a thumbnail for a deck on the shelf as a data URL, or `None` to keep the
/// placeholder. Encrypted decks need their password, known this session.
#[tauri::command]
pub async fn deck_thumbnail(app: tauri::AppHandle, path: String, password: Option<String>) -> Option<String> {
    let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file())?;
    crate::deck_kind(Path::new(&path))?;
    let modified =
        meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
    let key = cache_key(&path, meta.len(), modified);
    let prefix = path_prefix(&path);
    let dir = cache_dir(&app);
    let thumbs = app.state::<Thumbnails>();

    // A thumbnail on disk was made from this exact file, which was then not encrypted.
    if let Some(found) = dir.as_deref().and_then(|d| cached(d, &prefix, &key)) {
        return Some(found);
    }
    if thumbs.failed.lock().unwrap().contains(&key) {
        return None;
    }
    if password.is_some() {
        if let Some(found) = thumbs.memory.lock().unwrap().get(&key) {
            return Some(found.clone());
        }
    }

    let source = path.clone();
    let deck = tauri::async_runtime::spawn_blocking(move || deck::read_deck(Path::new(&source), password.as_deref()))
        .await
        .ok()?;
    let deck = match deck {
        Ok(deck) => deck,
        // Locked and no password yet: try again once it is known.
        Err(e) if matches!(e.code, "password_required" | "wrong_password") => return None,
        Err(_) => {
            thumbs.failed.lock().unwrap().insert(key);
            return None;
        }
    };

    let cover = deck.cover.filter(|c| c.len() <= MAX_COVER_BYTES && is_png(c));
    let (bytes, ext, mime) = match cover {
        Some(cover) => (cover, "png", "image/png"),
        None => {
            let _turn = thumbs.render.lock().await;
            match render(&app, &thumbs, &deck.html, None, deck.assets).await {
                Some(jpeg) => (jpeg, "jpg", "image/jpeg"),
                None => {
                    thumbs.failed.lock().unwrap().insert(key);
                    return None;
                }
            }
        }
    };
    let url = data_url(mime, &bytes);
    if deck.encrypted {
        thumbs.memory.lock().unwrap().insert(key, url.clone());
    } else if let Some(dir) = dir {
        tauri::async_runtime::spawn_blocking(move || store(&dir, &prefix, &key, ext, &bytes));
    }
    Some(url)
}

/// Step images use the open deck, including samples and unlocked packages. No disk cache.
#[tauri::command]
pub async fn step_thumbnail(app: tauri::AppHandle, id: String, index: u32) -> Option<String> {
    if index >= 2000 {
        return None;
    }
    let thumbs = app.state::<Thumbnails>();
    let _turn = thumbs.render.lock().await;
    let html = app.state::<deck::DeckStore>().get(&id)?;
    let jpeg = render(&app, &thumbs, &html, Some(index), app.state::<deck::DeckStore>().assets(&id).ok()?).await?;
    Some(data_url("image/jpeg", &jpeg))
}

/// A shelf source is raw HTML; a step source has already been prepared by DeckStore.
async fn render(
    app: &tauri::AppHandle,
    thumbs: &Thumbnails,
    html: &[u8],
    step: Option<u32>,
    assets: crate::media::Assets,
) -> Option<Vec<u8>> {
    let started = Instant::now();
    let decks = app.state::<deck::DeckStore>();
    let guarded = deck::inject(html, GUARD);
    let id = decks.put(if step.is_some() { guarded } else { deck::inject_bridge(&guarded) }, assets);
    let (ready_tx, ready_rx) = oneshot::channel();
    thumbs.waiting.lock().unwrap().insert(id.clone(), ready_tx);

    let label = format!("thumbnail-{}", thumbs.next.fetch_add(1, Ordering::Relaxed));
    let result = async {
        let mut url = scheme_url(&format!("thumb/{id}"))?;
        if let Some(index) = step {
            url.set_fragment(Some(&index.to_string()));
        }
        // Starts blank so media can be silenced before the deck loads.
        let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().ok()?))
            .title("HPPT thumbnail")
            .inner_size(RENDER_WIDTH, RENDER_HEIGHT)
            .visible(false)
            .focused(false)
            .focusable(false)
            .skip_taskbar(true)
            .decorations(false)
            .resizable(false)
            .shadow(false)
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .build()
            .ok()?;
        let shot = async {
            platform::prepare(&window);
            window.navigate(url).ok()?;
            tokio::time::timeout(TOTAL_TIME.saturating_sub(started.elapsed()), ready_rx).await.ok()?.ok()?;
            let (tx, rx) = oneshot::channel();
            // Strip pictures are much smaller than shelf covers, even on Retina.
            let width = if step.is_some() { 320.0 } else { THUMB_WIDTH };
            platform::capture(&window, tx, width);
            let remaining = TOTAL_TIME.saturating_sub(started.elapsed()).max(Duration::from_millis(500));
            tokio::time::timeout(remaining, rx).await.ok()?.ok()?
        }
        .await;
        let _ = window.destroy();
        shot
    }
    .await;

    thumbs.waiting.lock().unwrap().remove(&id);
    decks.remove(&id);
    result.filter(|bytes| !bytes.is_empty() && bytes.len() <= MAX_RENDER_BYTES)
}

/// The URL of a path on the deck scheme, as the platform webview addresses it.
fn scheme_url(path: &str) -> Option<tauri::Url> {
    #[cfg(windows)]
    let base = format!("http://{}.localhost/", deck::SCHEME);
    #[cfg(not(windows))]
    let base = format!("{}://localhost/", deck::SCHEME);
    format!("{base}{path}").parse().ok()
}

/// Serves `/thumb/<id>` (the capture page) and `/thumb-ready/<id>` (its signal).
/// Returns `None` for other paths, which are decks.
pub fn serve<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    path: &str,
) -> Option<tauri::http::Response<std::borrow::Cow<'static, [u8]>>> {
    use tauri::http::Response;
    let path = path.trim_start_matches('/');
    if let Some(id) = path.strip_prefix("thumb-ready/") {
        if let Some(tx) = app.state::<Thumbnails>().waiting.lock().unwrap().remove(id) {
            let _ = tx.send(());
        }
        return Some(Response::builder().status(204).body(std::borrow::Cow::Borrowed(&[][..])).unwrap());
    }
    let id = path.strip_prefix("thumb/")?;
    if !id.chars().all(|c| c.is_ascii_alphanumeric())
        || app.state::<Thumbnails>().waiting.lock().unwrap().get(id).is_none()
    {
        return None;
    }
    Some(
        Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Content-Security-Policy", host_csp())
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .body(std::borrow::Cow::Owned(host_page(id).into_bytes()))
            .unwrap(),
    )
}

fn host_csp() -> String {
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(HOST_SCRIPT.as_bytes()));
    let origins = format!("'self' {0}: http://{0}.localhost", deck::SCHEME);
    format!(
        "default-src 'none'; script-src 'sha256-{hash}'; style-src 'unsafe-inline'; \
         frame-src {origins}; img-src {origins}; base-uri 'none'; form-action 'none'"
    )
}

fn host_page(id: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><style>\
html,body{{margin:0;width:100%;height:100%;overflow:hidden;background:#000}}\
iframe{{position:absolute;left:50%;top:50%;width:100%;height:100%;border:0;transform:translate(-50%,-50%);transform-origin:50% 50%}}\
</style></head><body><iframe id=\"deck\" data-id=\"{id}\" src=\"/{id}/index.html?hppt-view=thumbnail\" sandbox=\"allow-scripts\" \
referrerpolicy=\"no-referrer\"></iframe><script>{HOST_SCRIPT}</script></body></html>"
    )
}

#[cfg(target_os = "macos")]
mod platform {
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObjectProtocol};
    use objc2::{sel, MainThreadMarker};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSImageCompressionFactor};
    use objc2_foundation::{NSDictionary, NSError, NSNumber};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use tokio::sync::oneshot;

    use super::TARGET_BYTES;

    /// Suspends media playback before the deck loads (macOS 12 and later).
    pub fn prepare(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|webview| {
            // SAFETY: Tauri passes its live WKWebView, on the main thread.
            let view = unsafe { &*(webview.inner() as *const WKWebView) };
            if view.respondsToSelector(sel!(setAllMediaPlaybackSuspended:completionHandler:)) {
                unsafe { view.setAllMediaPlaybackSuspended_completionHandler(true, None) };
            }
        });
    }

    pub fn capture(window: &tauri::WebviewWindow, done: oneshot::Sender<Option<Vec<u8>>>, width: f64) {
        let scale = window.scale_factor().unwrap_or(2.0).max(1.0);
        let done = Mutex::new(Some(done));
        let _ = window.with_webview(move |webview| {
            let Some(mtm) = MainThreadMarker::new() else { return };
            // SAFETY: Tauri passes its live WKWebView, on the main thread.
            let view = unsafe { &*(webview.inner() as *const WKWebView) };
            let config = unsafe { WKSnapshotConfiguration::new(mtm) };
            unsafe {
                // The window is hidden, so never wait for it to reach the screen.
                config.setAfterScreenUpdates(false);
                // In points; the picture comes back at the screen's scale.
                config.setSnapshotWidth(Some(&NSNumber::new_f64(width / scale)));
            }
            let handler = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
                // SAFETY: WebKit passes a valid image or null.
                let jpeg = unsafe { image.as_ref() }.and_then(encode);
                if let Some(done) = done.lock().unwrap().take() {
                    let _ = done.send(jpeg);
                }
            });
            unsafe { view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler) };
        });
    }

    /// Encodes as JPEG, lowering the quality until the picture is small enough.
    fn encode(image: &NSImage) -> Option<Vec<u8>> {
        let tiff = image.TIFFRepresentation()?;
        let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
        let mut last = None;
        for quality in [0.8, 0.7, 0.6, 0.5, 0.4] {
            let factor = NSNumber::new_f64(quality);
            // SAFETY: NSImageCompressionFactor is a constant key exported by AppKit.
            let key = unsafe { NSImageCompressionFactor };
            let props: Retained<NSDictionary<_, AnyObject>> =
                NSDictionary::from_slices(&[key], &[factor.as_ref() as &AnyObject]);
            // SAFETY: the properties dictionary holds the documented key and value types.
            let data = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::JPEG, &props) }?;
            let bytes = data.to_vec();
            if bytes.len() <= TARGET_BYTES {
                return Some(bytes);
            }
            last = Some(bytes);
        }
        last
    }
}

#[cfg(windows)]
mod platform {
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_8, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
    };
    use windows::core::Interface;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    use tokio::sync::oneshot;

    /// Mutes the webview and lets it render although its window stays hidden.
    pub fn prepare(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|webview| unsafe {
            let controller = webview.controller();
            let _ = controller.SetIsVisible(true);
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(core8) = core.cast::<ICoreWebView2_8>() {
                    let _ = core8.SetIsMuted(true);
                }
            }
        });
    }

    pub fn capture(window: &tauri::WebviewWindow, done: oneshot::Sender<Option<Vec<u8>>>, _width: f64) {
        let _ = window.with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                let _ = done.send(None);
                return;
            };
            let Some(stream) = SHCreateMemStream(None) else {
                let _ = done.send(None);
                return;
            };
            let target = stream.clone();
            let done = std::sync::Mutex::new(Some(done));
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let bytes = result.ok().and_then(|_| read_stream(&target));
                if let Some(done) = done.lock().unwrap().take() {
                    let _ = done.send(bytes);
                }
                Ok(())
            }));
            let _ = core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG, &stream, &handler);
        });
    }

    unsafe fn read_stream(stream: &IStream) -> Option<Vec<u8>> {
        stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
        let mut out = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            let mut read = 0u32;
            let hr = stream.Read(chunk.as_mut_ptr().cast(), chunk.len() as u32, Some(&mut read));
            if hr.is_err() {
                return None;
            }
            if read == 0 {
                break;
            }
            out.extend_from_slice(&chunk[..read as usize]);
            if out.len() > super::MAX_RENDER_BYTES {
                return None;
            }
        }
        Some(out)
    }
}

/// Other platforms keep the placeholder.
#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    pub fn prepare(_window: &tauri::WebviewWindow) {}
    pub fn capture(_window: &tauri::WebviewWindow, done: tokio::sync::oneshot::Sender<Option<Vec<u8>>>, _width: f64) {
        let _ = done.send(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        bytes
    }

    #[test]
    fn cache_keys_change_with_path_size_and_time() {
        let key = cache_key("/decks/a.hppt", 100, 1_700_000_000_000);
        assert_eq!(key.len(), 64);
        assert_eq!(key, cache_key("/decks/a.hppt", 100, 1_700_000_000_000));
        assert_ne!(key, cache_key("/decks/b.hppt", 100, 1_700_000_000_000));
        assert_ne!(key, cache_key("/decks/a.hppt", 101, 1_700_000_000_000));
        assert_ne!(key, cache_key("/decks/a.hppt", 100, 1_700_000_000_001));
        // Fields are separated, so moving digits between them does not collide.
        assert_ne!(cache_key("/a1", 0, 0), cache_key("/a", 1, 0));
    }

    #[test]
    fn checks_png_signature_and_header() {
        assert!(is_png(&png(1280, 720)));
        assert!(!is_png(&png(0, 720)));
        assert!(!is_png(&png(1280, 100_000)));
        assert!(!is_png(b"\xff\xd8\xff\xe0 a jpeg, not a png at all......"));
        assert!(!is_png(&PNG_SIGNATURE[..6]));
        let mut wrong_chunk = png(10, 10);
        wrong_chunk[12..16].copy_from_slice(b"IDAT");
        assert!(!is_png(&wrong_chunk));
    }

    #[test]
    fn stores_one_thumbnail_per_path() {
        let dir = std::env::temp_dir().join(format!("hppt-thumbs-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let prefix = path_prefix("/decks/a.hppt");
        store(&dir, &prefix, "old", "jpg", b"one");
        store(&dir, &path_prefix("/decks/b.hppt"), "other", "jpg", b"two");
        assert_eq!(cached(&dir, &prefix, "old").unwrap(), data_url("image/jpeg", b"one"));
        store(&dir, &prefix, "new", "png", b"three");
        assert!(cached(&dir, &prefix, "old").is_none(), "an edited deck replaces its thumbnail");
        assert_eq!(cached(&dir, &prefix, "new").unwrap(), data_url("image/png", b"three"));
        assert!(cached(&dir, &path_prefix("/decks/b.hppt"), "other").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn step_capture_keeps_one_bridge_and_does_not_modify_the_show() {
        let store = deck::DeckStore::default();
        let id = store.insert(b"<html><head></head></html>".to_vec());
        let source = store.get(&id).unwrap();
        let preview = store.insert_prepared(deck::inject(&source, GUARD));
        let copy = store.get(&preview).unwrap();
        let text = std::str::from_utf8(&copy).unwrap();
        assert_eq!(text.matches("/*! HPPT bridge.").count(), 1);
        assert!(text.contains(GUARD));
        store.remove(&preview);
        assert_eq!(store.get(&id).unwrap().len() + GUARD.len(), copy.len());
    }

    #[test]
    fn host_page_allows_only_its_own_script() {
        let csp = host_csp();
        let script = csp.split(';').find(|d| d.trim().starts_with("script-src")).unwrap();
        assert!(script.contains("'sha256-") && !script.contains("unsafe"));
        assert!(csp.starts_with("default-src 'none'"));
        assert!(host_page("d1ab").contains("sandbox=\"allow-scripts\""));
        let guarded = String::from_utf8(deck::inject(b"<!doctype html><head><title>x</title>", GUARD)).unwrap();
        assert!(guarded.starts_with("<!doctype html><head><style>"));
    }
}

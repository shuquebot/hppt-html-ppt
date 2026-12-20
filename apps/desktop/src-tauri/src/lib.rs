//! HPPT desktop player.

mod audio;
mod deck;
mod edits;
#[cfg(target_os = "macos")]
mod macos;
mod media;
mod package;
mod power;
mod remote;
mod screens;
mod thumbs;
mod zipdeck;

use std::path::Path;

use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// Only fixed HPPT destinations can be opened outside the player.
#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum WebsitePage {
    Home,
    Templates,
}

#[tauri::command]
async fn open_website(window: tauri::WebviewWindow, page: WebsitePage) -> Result<(), String> {
    if window.label() != "main" {
        return Err("main window only".into());
    }
    let url = match page {
        WebsitePage::Home => "https://hppt.dev",
        WebsitePage::Templates => "https://hppt.dev/template",
    };
    #[cfg(target_os = "macos")]
    let launcher = "/usr/bin/open";
    #[cfg(windows)]
    let launcher = "explorer.exe";
    #[cfg(not(any(target_os = "macos", windows)))]
    let launcher = "xdg-open";

    tauri::async_runtime::spawn_blocking(move || {
        let status = std::process::Command::new(launcher).arg(url).status().map_err(|e| e.to_string())?;
        // Explorer may return 1 even when the default browser opened successfully.
        if status.success() || cfg!(windows) && status.code() == Some(1) {
            Ok(())
        } else {
            Err(status.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// File kinds the player can open, decided by extension. Content is validated later
/// by the package reader; this only filters what the shelf accepts.
#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum DeckKind {
    Html,
    Hppt,
    Zip,
}

pub fn deck_kind(path: &Path) -> Option<DeckKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => Some(DeckKind::Html),
        "hppt" => Some(DeckKind::Hppt),
        "zip" => Some(DeckKind::Zip),
        _ => None,
    }
}

#[derive(serde::Serialize)]
pub struct DeckFile {
    path: String,
    name: String,
    kind: DeckKind,
    bytes: u64,
    modified_ms: Option<u64>,
    /// A password-protected package.
    locked: bool,
}

/// Inspects candidate paths (from drag and drop or the open dialog) and returns the
/// ones that are existing files of a supported kind. Unsupported paths are counted
/// so the interface can say how many were skipped.
#[tauri::command]
fn inspect_paths(paths: Vec<String>) -> (Vec<DeckFile>, usize) {
    let mut decks = Vec::new();
    let mut skipped = 0;
    for raw in paths {
        let path = Path::new(&raw);
        let meta = std::fs::metadata(path).ok().filter(|m| m.is_file());
        match (deck_kind(path), meta) {
            (Some(kind), Some(meta)) => {
                let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| raw.clone());
                let modified_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64);
                let locked = kind == DeckKind::Hppt && is_encrypted(path, meta.len());
                decks.push(DeckFile { path: raw, name, kind, bytes: meta.len(), modified_ms, locked });
            }
            _ => skipped += 1,
        }
    }
    (decks, skipped)
}

/// Whether a package is encrypted, judged from its manifest only.
fn is_encrypted(path: &Path, len: u64) -> bool {
    len <= deck::MAX_PACKAGE + 64 * 1024 && media::peek(path).as_deref() == Some(package::ENCRYPTED_FORMAT)
}

/// Loads the document and registers file-backed media for the presentation frame.
/// Runs off the main thread: verifying and decrypting can take a moment.
#[tauri::command(async)]
fn open_deck(
    path: String,
    password: Option<String>,
    store: tauri::State<'_, deck::DeckStore>,
) -> Result<deck::DeckInfo, deck::DeckError> {
    let deck = deck::read_deck(Path::new(&path), password.as_deref())?;
    let id = store.put(deck::inject_bridge(&deck.html), deck.assets);
    Ok(deck::DeckInfo {
        id,
        kind: deck.kind,
        manifest: deck.manifest,
        encrypted: deck.encrypted,
        missing: deck.missing,
    })
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ExportFormat {
    /// A media-aware package, or encrypted v1 when a password is given.
    Hppt,
    /// The deck's single HTML file.
    Html,
}

/// Exports a deck from the shelf (`path`) or supplied by the interface (`html`) to `dest`.
#[tauri::command(async)]
fn export_deck(
    path: Option<String>,
    html: Option<String>,
    source_password: Option<String>,
    dest: String,
    format: ExportFormat,
    password: Option<String>,
) -> Result<(), deck::DeckError> {
    let (html, manifest, mut assets, cover) = match (path, html) {
        (Some(path), _) => {
            let deck = deck::read_deck(Path::new(&path), source_password.as_deref())?;
            let stem = Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let manifest = deck.manifest.unwrap_or_else(|| package::manifest_for_html(&deck.html, &stem));
            (deck.html, manifest, deck.assets, deck.cover)
        }
        (None, Some(html)) => {
            let manifest = package::manifest_for_html(html.as_bytes(), "HPPT");
            (html.into_bytes(), manifest, media::Assets::new(), None)
        }
        (None, None) => return Err(deck::DeckError::new("not_found", "no source")),
    };
    let html = media::separate(html, &mut assets)?;
    edits::atomic(Path::new(&dest), |out| match format {
        ExportFormat::Html => media::write_html(out, &html, &assets),
        ExportFormat::Hppt => match password.as_deref().filter(|s| !s.is_empty()) {
            None => media::write_package(out, &html, manifest, cover.as_deref(), &assets),
            Some(password) => {
                use std::io::Write;
                let inline = media::legacy_html(&html, &assets)?;
                let package = package::write_with_cover(&inline, &manifest, cover.as_deref())?;
                let encrypted = package::encrypt(&package, password)?;
                out.write_all(&encrypted).map_err(media::failed)
            }
        },
    })
}

/// Loads deck HTML supplied by the interface itself, such as the bundled sample deck.
#[tauri::command]
fn open_deck_source(
    html: String,
    asset_id: Option<String>,
    store: tauri::State<'_, deck::DeckStore>,
) -> Result<deck::DeckInfo, deck::DeckError> {
    if html.len() as u64 > 16 * 1024 * 1024 {
        return Err(deck::DeckError { code: "too_large", detail: String::new() });
    }
    let assets = asset_id.map(|id| store.assets(&id)).transpose()?.unwrap_or_default();
    let id = store.put(deck::inject_bridge(html.as_bytes()), assets);
    Ok(deck::DeckInfo { id, kind: DeckKind::Html, manifest: None, encrypted: false, missing: Vec::new() })
}

/// Releases a deck that is no longer shown.
#[tauri::command]
fn close_deck(id: String, store: tauri::State<'_, deck::DeckStore>) {
    store.remove(&id);
}

/// Deck paths the app was asked to open before the interface was ready
/// (command-line arguments, or files opened from Finder at launch).
#[derive(Default)]
struct PendingOpen(Mutex<Vec<String>>);

/// Returns and clears the paths waiting to be opened. Called once by the interface at startup.
#[tauri::command]
fn take_launch_paths(pending: tauri::State<'_, PendingOpen>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

fn launch_args() -> Vec<String> {
    let args: Vec<_> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    deck_paths_from_args(&args, &std::env::current_dir().unwrap_or_default())
}

/// Extracts deck paths from the arguments of a second launch, as forwarded by the
/// single-instance plugin. The first argument is the executable and is skipped, as are
/// flags. Relative paths are resolved against the second process's working directory.
/// Only existing files of a supported kind are kept.
fn deck_paths_from_args(args: &[String], cwd: &Path) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| cwd.join(a))
        .filter(|p| deck_kind(p).is_some() && p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Queues paths for the interface and tells it to take them.
fn request_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    app.state::<PendingOpen>().0.lock().unwrap().extend(paths.iter().cloned());
    let _ = app.emit("open-paths", paths);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // On Windows and Linux a double-clicked deck starts a second process. The plugin
    // stops it and hands its arguments to this one. It must be the first plugin.
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        request_open(app, deck_paths_from_args(&argv, Path::new(&cwd)));
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        // Decks never get a WebView permission prompt: see audio.rs.
        .on_permission_request(|_, kind| audio::decide(kind))
        .manage(deck::DeckStore::default())
        .manage(PendingOpen(Mutex::new(launch_args())))
        .manage(remote::Remote::default())
        .manage(power::KeepAwake::default())
        .manage(screens::Placement::default())
        .manage(thumbs::Thumbnails::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                macos::install_video(&window);
                macos::place_traffic_lights(&window.as_ref().window());
            }
            let _ = app;
            Ok(())
        })
        .on_window_event(|window, event| {
            // The audience window never outlives the presenter, and neither does keep-awake.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                screens::close_audience(window.app_handle());
                window.state::<power::KeepAwake>().release();
            }
            #[cfg(target_os = "macos")]
            if matches!(
                event,
                tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::Focused(_)
                    | tauri::WindowEvent::ThemeChanged(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                macos::place_traffic_lights(window);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .register_uri_scheme_protocol(deck::SCHEME, |ctx, request| {
            let app = ctx.app_handle();
            thumbs::serve(app, request.uri().path())
                .unwrap_or_else(|| deck::serve(&app.state::<deck::DeckStore>(), &request))
        })
        .invoke_handler(tauri::generate_handler![
            open_website,
            inspect_paths,
            open_deck,
            open_deck_source,
            export_deck,
            edits::begin_edit,
            edits::add_media,
            edits::save_edit,
            close_deck,
            take_launch_paths,
            thumbs::deck_thumbnail,
            thumbs::step_thumbnail,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_status,
            remote::remote_publish,
            power::keep_awake,
            power::low_power,
            power::power_hint,
            audio::open_sound_settings,
            audio::audio_defaults,
            screens::screens,
            screens::screens_plan,
            screens::audience_open,
            screens::audience_close,
            screens::presenter_place,
            screens::presenter_restore
        ])
        .build(tauri::generate_context!())
        .expect("failed to start HPPT")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<power::KeepAwake>().release();
            }
            // macOS delivers double-clicked files as an event, both at launch and while running.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                request_open(app, paths);
            }
            #[cfg(not(any(target_os = "macos", target_os = "ios")))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_deck_extensions_case_insensitively() {
        assert_eq!(deck_kind(Path::new("talk.HTML")), Some(DeckKind::Html));
        assert_eq!(deck_kind(Path::new("talk.htm")), Some(DeckKind::Html));
        assert_eq!(deck_kind(Path::new("talk.hppt")), Some(DeckKind::Hppt));
        assert_eq!(deck_kind(Path::new("talk.Zip")), Some(DeckKind::Zip));
        assert_eq!(deck_kind(Path::new("talk.pdf")), None);
        assert_eq!(deck_kind(Path::new("README")), None);
    }

    #[test]
    fn skips_missing_and_unsupported_files() {
        let dir = std::env::temp_dir().join("hppt-inspect-test");
        std::fs::create_dir_all(&dir).unwrap();
        let deck = dir.join("deck.html");
        std::fs::write(&deck, "<!doctype html>").unwrap();
        let (decks, skipped) = inspect_paths(vec![
            deck.to_string_lossy().into_owned(),
            dir.join("missing.html").to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            "/tmp/notes.pdf".into(),
        ]);
        assert_eq!(decks.len(), 1);
        assert_eq!(decks[0].name, "deck");
        assert_eq!(skipped, 3);
    }

    #[test]
    fn resolves_unicode_paths_with_spaces_at_launch() {
        let dir = std::env::temp_dir().join("hppt test 演示");
        std::fs::create_dir_all(&dir).unwrap();
        let name = "嘉宾 01.HTML";
        let file = dir.join(name);
        std::fs::write(&file, b"<!doctype html>").unwrap();
        let found = deck_paths_from_args(&["HPPT.exe".into(), name.into()], &dir);
        assert_eq!(found, vec![file.to_string_lossy().into_owned()]);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn takes_deck_paths_from_a_second_launch() {
        let dir = std::env::temp_dir().join("hppt-argv-test");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("talk.hppt"), b"PK").unwrap();
        std::fs::write(dir.join("notes.txt"), b"").unwrap();
        let abs = dir.join("talk.hppt").to_string_lossy().into_owned();
        let args: Vec<String> = vec![
            dir.join("HPPT.exe").to_string_lossy().into_owned(),
            "--flag".into(),
            "talk.hppt".into(),
            abs.clone(),
            "notes.txt".into(),
            "missing.html".into(),
        ];
        let other = std::env::temp_dir().join("hppt-argv-elsewhere");
        let paths = deck_paths_from_args(&args, &dir);
        assert_eq!(paths, vec![abs.clone(), abs.clone()]);
        // Absolute paths do not depend on the working directory; relative ones do.
        assert_eq!(deck_paths_from_args(&args, &other), vec![abs]);
        assert!(deck_paths_from_args(&args[..1], &dir).is_empty());
    }
}

// Editing runs on the verified HTML. Never write the instrumented preview to disk.
use crate::deck::{read_deck, DeckError, MAX_HTML};
use crate::deck::{DeckStore, LoadedDeck};
use crate::{deck_kind, media, package, DeckKind};
#[cfg(test)]
use std::io::{Cursor, Write};
use std::path::Path;

fn load(path: &Path) -> Result<LoadedDeck, DeckError> {
    let mut loaded = read_deck(path, None)?;
    if !loaded.missing.is_empty() || loaded.encrypted || std::str::from_utf8(&loaded.html).is_err() {
        return Err(DeckError::new("unsupported_format", "incomplete, protected or non-UTF8"));
    }
    loaded.html = media::separate(loaded.html, &mut loaded.assets)?;
    Ok(loaded)
}
#[cfg(test)]
fn editable_source(path: String) -> Result<String, DeckError> {
    Ok(String::from_utf8(load(Path::new(&path))?.html).unwrap())
}

#[tauri::command(async)]
pub fn begin_edit(path: String, store: tauri::State<'_, DeckStore>) -> Result<(String, String), DeckError> {
    let deck = load(Path::new(&path))?;
    let id = store.put(Vec::new(), deck.assets);
    Ok((id, String::from_utf8(deck.html).unwrap()))
}

#[tauri::command(async)]
pub fn add_media(
    id: String,
    path: String,
    kind: String,
    store: tauri::State<'_, DeckStore>,
) -> Result<String, DeckError> {
    let mime = crate::zipdeck::mime_type(&path);
    let ext = media::extension(mime)
        .filter(|_| mime.split('/').next() == Some(&kind))
        .ok_or_else(|| DeckError::new("bad_media", "unsupported media type"))?;
    let file = std::fs::File::open(&path).map_err(failed)?;
    if !file.metadata().map_err(failed)?.is_file() {
        return Err(failed("not a regular file"));
    }
    let mut assets = media::Assets::new();
    let name = media::stage(&mut assets, ext, file)?;
    store.add(&id, assets)?;
    Ok(name)
}

#[tauri::command(async)]
pub fn save_edit(
    path: String,
    original: String,
    html: String,
    dest: Option<String>,
    id: String,
    store: tauri::State<'_, DeckStore>,
) -> Result<(), DeckError> {
    save(path, original, html, dest, &store.assets(&id)?)
}

#[cfg(test)]
fn save_edited_deck(path: String, original: String, html: String, dest: Option<String>) -> Result<(), DeckError> {
    save(path, original, html, dest, &media::Assets::new())
}

fn failed(e: impl std::fmt::Display) -> DeckError {
    DeckError::new("write_failed", e.to_string())
}

// The native Save As dialog confirms replacement. Never silently redirect an
// ordinary Save or overwrite a source that changed outside the editor.
pub fn save(
    path: String,
    original: String,
    html: String,
    dest: Option<String>,
    assets: &media::Assets,
) -> Result<(), DeckError> {
    if html.len() as u64 > MAX_HTML {
        return Err(DeckError::new("too_large", "HTML exceeds 16 MiB"));
    }
    let source = Path::new(&path);
    let target = dest.as_deref().map(Path::new).unwrap_or(source);
    let same = source == target || source.canonicalize().is_ok_and(|s| target.canonicalize().is_ok_and(|t| s == t));
    let before = if same {
        let loaded = load(source)?;
        if loaded.html != original.as_bytes() || loaded.encrypted || !loaded.missing.is_empty() {
            return Err(DeckError::new("conflict", "original changed"));
        }
        Some(loaded)
    } else if deck_kind(source) == Some(DeckKind::Hppt) && deck_kind(target) == Some(DeckKind::Hppt) {
        load(source).ok().filter(|d| d.html == original.as_bytes())
    } else {
        None
    };
    atomic(target, |out| match deck_kind(target) {
        Some(DeckKind::Html) => media::write_html(out, html.as_bytes(), assets),
        Some(DeckKind::Hppt) => {
            let manifest = before.as_ref().and_then(|b| b.manifest.clone()).unwrap_or_else(|| {
                package::manifest_for_html(
                    html.as_bytes(),
                    target.file_stem().and_then(|s| s.to_str()).unwrap_or("HPPT"),
                )
            });
            let cover = before.as_ref().and_then(|b| b.cover.as_deref());
            media::write_package(out, html.as_bytes(), manifest, cover, assets)
        }
        _ => Err(DeckError::new("unsupported_kind", "expected HTML or HPPT")),
    })
}
pub fn atomic(target: &Path, write: impl FnOnce(&mut std::fs::File) -> Result<(), DeckError>) -> Result<(), DeckError> {
    let meta = if target.try_exists().map_err(failed)? {
        let meta = std::fs::symlink_metadata(target).map_err(failed)?;
        if !meta.is_file() || meta.permissions().readonly() {
            return Err(failed("not a writable file"));
        }
        Some(meta)
    } else {
        None
    };
    let mut id = [0; 12];
    getrandom::fill(&mut id).map_err(failed)?;
    let temp = target.with_file_name(format!(".hppt-{}.tmp", crate::deck::hex(&id)));
    let mut file = std::fs::File::create_new(&temp).map_err(failed)?;
    let result = (|| {
        if let Some(meta) = meta {
            file.set_permissions(meta.permissions()).map_err(failed)?;
        }
        write(&mut file)?;
        file.sync_all().map_err(failed)?;
        drop(file);
        std::fs::rename(&temp, target).map_err(failed)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_as_switch_save_and_revert() {
        let mut current = String::new();
        for ext in ["html", "hppt"] {
            let p = std::env::temp_dir().join(format!("hppt-as-{}.{ext}", std::process::id()));
            let name = p.to_string_lossy().to_string();
            save_edited_deck(current.clone(), "old".into(), "new".into(), Some(name.clone())).unwrap();
            if !current.is_empty() {
                assert_eq!(editable_source(current.clone()).unwrap(), "old");
                std::fs::remove_file(&current).unwrap();
            }
            assert_eq!(editable_source(name.clone()).unwrap(), "new");
            save_edited_deck(name.clone(), "new".into(), "old".into(), None).unwrap();
            assert_eq!(
                save_edited_deck(name.clone(), "new".into(), "other".into(), None).unwrap_err().code,
                "conflict"
            );
            assert_eq!(editable_source(name.clone()).unwrap(), "old");
            current = name;
        }
        std::fs::remove_file(current).unwrap();
        assert!(save_edited_deck("".into(), "".into(), "".into(), Some("slides.exe".into())).is_err());
    }
    #[test]
    fn import_html_and_zip_without_changing_either_source() {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("index.html", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(b"<p>before</p>").unwrap();
        for (ext, data) in [("html", b"<p>before</p>".to_vec()), ("zip", zip.finish().unwrap().into_inner())] {
            let path = std::env::temp_dir().join(format!("hppt-import-{}.{ext}", std::process::id()));
            let dest = path.with_extension("hppt");
            std::fs::File::create_new(&path).unwrap().write_all(&data).unwrap();
            let source = path.to_string_lossy().to_string();
            let target = dest.to_string_lossy().to_string();
            let original = editable_source(source.clone()).unwrap();
            save_edited_deck(source, original, "<p>after</p>".into(), Some(target.clone())).unwrap();
            assert_eq!(editable_source(target.clone()).unwrap(), "<p>after</p>");
            save_edited_deck(target.clone(), "<p>after</p>".into(), "<p>late</p>".into(), None).unwrap();
            assert_eq!(editable_source(target).unwrap(), "<p>late</p>");
            assert_eq!(std::fs::read(&path).unwrap(), data);
            std::fs::remove_file(dest).unwrap();
            std::fs::remove_file(path).unwrap();
        }
    }
    #[test]
    fn refuse_zip_overwrite_and_retain_package_cover() {
        assert!(save_edited_deck("not-an-input".into(), "".into(), "".into(), Some("project.zip".into())).is_err());
        let p = std::env::temp_dir().join(format!("hppt-cover-{}.hppt", std::process::id()));
        let name = p.to_string_lossy().to_string();
        let bytes = package::write_with_cover(b"old", &serde_json::json!({"title":"Test"}), Some(b"cover")).unwrap();
        std::fs::File::create_new(&p).unwrap().write_all(&bytes).unwrap();
        save_edited_deck(name, "old".into(), "new".into(), None).unwrap();
        assert_eq!(read_deck(&p, None).unwrap().cover.unwrap(), b"cover");
        std::fs::remove_file(p).unwrap();
    }
}

//! Opening a `.zip` folder that holds an HTML deck plus relative assets (spec §5).
//! Scripts and styles are inlined. Supported media become file-backed assets.
//! Unresolved references are reported to the caller.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek};
use std::rc::Rc;

use base64::Engine as _;
use lol_html::html_content::{ContentType, Element, TextChunk};
use lol_html::{element, text, HandlerResult, HtmlRewriter, Settings};

use crate::deck::DeckError;
use crate::media::{self, Assets};

const MIB: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 2000;
const MAX_UNCOMPRESSED: u64 = 64 * MIB;
const MAX_RATIO: u64 = 100;
const MAX_HTML: usize = 16 * MIB as usize;
/// Upper bound on the bytes produced while inlining. Nested stylesheets are counted once per
/// level, so this is looser than `MAX_HTML`; it only protects memory from repeated references.
const WORK_BUDGET: usize = 64 * MIB as usize;
const MAX_CSS_DEPTH: usize = 16;
const MAX_CANDIDATES: usize = 10;

/// A deck assembled from a `.zip` folder.
#[derive(Debug)]
pub struct ZipDeck {
    /// The self-contained HTML document.
    pub html: Vec<u8>,
    pub assets: Assets,
    /// Path of the entry document inside the archive.
    #[allow(dead_code)]
    pub entry: String,
    /// Referenced files that are not in the archive or cannot be inlined, in order of first use.
    pub missing: Vec<String>,
    /// Number of references that were replaced by inlined content.
    #[allow(dead_code)]
    pub inlined: usize,
}

fn error(code: &'static str, detail: impl Into<String>) -> DeckError {
    DeckError { code, detail: detail.into() }
}

fn damaged(detail: impl Into<String>) -> DeckError {
    error("damaged", detail)
}

/// Reads a `.zip` folder, picks its entry document and inlines the resources it references.
#[cfg(test)]
pub fn read_zip_deck<R: Read + Seek>(reader: R, file_len: u64) -> Result<ZipDeck, DeckError> {
    load(reader, file_len, false)
}
pub fn load<R: Read + Seek>(reader: R, file_len: u64, external: bool) -> Result<ZipDeck, DeckError> {
    let mut archive = zip::ZipArchive::new(reader).map_err(|_| error("not_a_package", "not a zip archive"))?;
    if archive.len() > MAX_ENTRIES {
        return Err(error("too_large", format!("more than {MAX_ENTRIES} entries")));
    }

    // Check the central directory before decompressing anything.
    let mut files = Files::default();
    let mut total: u64 = 0;
    let mut document_bytes = 0u64;
    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i).map_err(|_| damaged("unreadable entry"))?;
        let raw = entry.name().map_err(|_| damaged("unreadable name"))?.into_owned();
        if entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            return Err(damaged(format!("symbolic links are not allowed: {raw}")));
        }
        let name = safe_name(&raw).ok_or_else(|| damaged(format!("unsafe entry name: {raw}")))?;
        total = total.saturating_add(entry.size());
        if entry.is_dir() || name.is_empty() || is_junk(&name) {
            continue;
        }
        if !external || media::extension(mime_type(&name)).is_none() {
            document_bytes = document_bytes.saturating_add(entry.size())
        }
        files.insert(name, i);
    }
    if document_bytes > MAX_UNCOMPRESSED || total > 4 * 1024 * MIB || total > file_len.max(1).saturating_mul(MAX_RATIO)
    {
        return Err(error("too_large", "uncompressed size or ratio over the limit"));
    }

    let entry = choose_entry(&files)?;
    let root = files.top_folder().map(|t| format!("{t}/")).unwrap_or_default();
    let mut ctx = Context {
        archive,
        external,
        assets: Assets::new(),
        files,
        root,
        base: parent_dir(&entry).to_string(),
        data: HashMap::new(),
        urls: HashMap::new(),
        missing: Vec::new(),
        seen_missing: HashSet::new(),
        inlined: 0,
        produced: 0,
        error: None,
    };
    let index = ctx.files.get(&entry).expect("entry exists");
    let source = ctx.read(index)?;
    if source.len() > MAX_HTML {
        return Err(error("too_large", format!("{entry} is {} bytes", source.len())));
    }
    // Valid UTF-8 is rewritten in place so untouched bytes are preserved exactly. Anything else
    // is decoded lossily, because the player serves every deck as UTF-8.
    let source = match std::str::from_utf8(&source) {
        Ok(_) => Source::Shared(source),
        Err(_) => Source::Owned(String::from_utf8_lossy(&source).into_owned().into_bytes()),
    };

    let cell = RefCell::new(ctx);
    let html = rewrite(&cell, source.as_bytes())?;
    let ctx = cell.into_inner();
    if html.len() > MAX_HTML {
        return Err(error("too_large", format!("inlined size {} bytes", html.len())));
    }
    Ok(ZipDeck { html, entry, assets: ctx.assets, missing: ctx.missing, inlined: ctx.inlined })
}

/// The entry document, either as stored or converted to UTF-8.
enum Source {
    Shared(Rc<Vec<u8>>),
    Owned(Vec<u8>),
}

impl Source {
    fn as_bytes(&self) -> &[u8] {
        match self {
            Source::Shared(data) => data,
            Source::Owned(data) => data,
        }
    }
}

/// Normalizes an entry name, or returns `None` if it is absolute or escapes the archive.
fn safe_name(raw: &str) -> Option<String> {
    let name = raw.replace('\\', "/");
    if name.starts_with('/') || name.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    for (i, part) in name.split('/').enumerate() {
        match part {
            "" | "." => {}
            ".." => return None,
            // A drive letter such as `C:` makes the name absolute on Windows.
            _ if i == 0 && part.len() == 2 && part.ends_with(':') => return None,
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// Metadata that archivers add and that never belongs to a deck.
fn is_junk(name: &str) -> bool {
    let file = name.rsplit('/').next().unwrap_or(name);
    name.starts_with("__MACOSX/") || file == ".DS_Store" || file == "Thumbs.db"
}

fn is_html(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

/// The files of an archive, by normalized path.
#[derive(Default)]
struct Files {
    exact: HashMap<String, usize>,
    folded: HashMap<String, usize>,
    names: Vec<String>,
}

impl Files {
    fn insert(&mut self, name: String, index: usize) {
        if self.exact.contains_key(&name) {
            return;
        }
        self.folded.entry(name.to_lowercase()).or_insert(index);
        self.exact.insert(name.clone(), index);
        self.names.push(name);
    }

    /// Looks a path up case-sensitively, then case-insensitively.
    fn get(&self, path: &str) -> Option<usize> {
        self.exact.get(path).or_else(|| self.folded.get(&path.to_lowercase())).copied()
    }

    /// Returns the path as stored in the archive.
    fn canonical(&self, path: &str) -> Option<&str> {
        let index = self.get(path)?;
        self.names.iter().find(|n| self.exact[*n] == index).map(String::as_str)
    }

    /// The folder that contains every file, when the archive was made from a single folder.
    fn top_folder(&self) -> Option<&str> {
        let mut top = None;
        for name in &self.names {
            let (first, _) = name.split_once('/')?;
            match top {
                None => top = Some(first),
                Some(t) if t == first => {}
                Some(_) => return None,
            }
        }
        top
    }
}

/// Picks `index.html` (at the root or in a single top-level folder), else the only HTML file.
fn choose_entry(files: &Files) -> Result<String, DeckError> {
    let mut preferred = vec!["index.html".to_string()];
    if let Some(top) = files.top_folder() {
        preferred.push(format!("{top}/index.html"));
    }
    for path in &preferred {
        if let Some(name) = files.canonical(path) {
            return Ok(name.to_string());
        }
    }
    let mut candidates: Vec<&String> = files.names.iter().filter(|n| is_html(n)).collect();
    match candidates.len() {
        0 => Err(error("zip_entry_missing", "no .html file in the archive")),
        1 => Ok(candidates[0].clone()),
        n => {
            candidates.sort();
            let mut detail: Vec<&str> = candidates.iter().take(MAX_CANDIDATES).map(|s| s.as_str()).collect();
            let more = n.saturating_sub(MAX_CANDIDATES);
            let tail = format!("… {more} more");
            if more > 0 {
                detail.push(&tail);
            }
            Err(error("zip_entry_ambiguous", detail.join("\n")))
        }
    }
}

/// Directory part of a path, with a trailing slash, or `""` at the root.
fn parent_dir(path: &str) -> &str {
    path.rfind('/').map_or("", |i| &path[..=i])
}

/// What a reference in the document points to.
#[derive(Debug, PartialEq, Eq)]
enum Target {
    /// Absolute URLs, `data:`, fragments and the like are left alone.
    Keep,
    /// A path inside the archive, plus the `#fragment` to keep after inlining.
    Local { path: String, fragment: String },
    /// A relative path that leaves the archive.
    Outside(String),
}

/// Resolves `reference` against the directory `base`; `root` is used for paths starting with `/`.
fn resolve(base: &str, root: &str, reference: &str) -> Target {
    let reference = reference.trim_matches(|c: char| c.is_ascii_whitespace());
    if reference.is_empty() || reference.starts_with('#') || reference.starts_with("//") || has_scheme(reference) {
        return Target::Keep;
    }
    let (rest, fragment) = match reference.find('#') {
        Some(i) => (&reference[..i], reference[i..].to_string()),
        None => (reference, String::new()),
    };
    let rest = rest.split('?').next().unwrap_or(rest);
    if rest.is_empty() {
        return Target::Keep;
    }
    let decoded = percent_encoding::percent_decode_str(rest).decode_utf8_lossy().replace('\\', "/");
    let (start, relative) = match decoded.strip_prefix('/') {
        Some(stripped) => (root, stripped.to_string()),
        None => (base, decoded),
    };
    let mut parts: Vec<&str> = start.split('/').filter(|p| !p.is_empty()).collect();
    for part in relative.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Target::Outside(reference.to_string());
                }
            }
            _ => parts.push(part),
        }
    }
    Target::Local { path: parts.join("/"), fragment }
}

/// True for `scheme:` prefixes such as `https:`, `data:`, `blob:` or `mailto:`.
fn has_scheme(reference: &str) -> bool {
    let Some(colon) = reference.find(':') else { return false };
    let scheme = &reference[..colon];
    let mut chars = scheme.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

pub(crate) fn mime_type(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "txt" => "text/plain",
        "vtt" => "text/vtt",
        "html" | "htm" => "text/html",
        "xml" => "application/xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "eot" => "application/vnd.ms-fontobject",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    let charset = if mime.starts_with("text/") && std::str::from_utf8(bytes).is_ok() { ";charset=utf-8" } else { "" };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime}{charset};base64,{encoded}")
}

/// State shared by the rewriting handlers.
struct Context<R> {
    external: bool,
    assets: Assets,
    archive: zip::ZipArchive<R>,
    files: Files,
    /// Directory that `/`-rooted paths resolve against.
    root: String,
    /// Directory that relative references in the document resolve against.
    base: String,
    data: HashMap<usize, Rc<Vec<u8>>>,
    urls: HashMap<usize, Rc<str>>,
    missing: Vec<String>,
    seen_missing: HashSet<String>,
    inlined: usize,
    produced: usize,
    error: Option<DeckError>,
}

impl<R: Read + Seek> Context<R> {
    /// Decompresses an entry, never reading more than its declared size.
    fn read(&mut self, index: usize) -> Result<Rc<Vec<u8>>, DeckError> {
        if let Some(data) = self.data.get(&index) {
            return Ok(data.clone());
        }
        let entry = self.archive.by_index(index).map_err(|e| damaged(format!("cannot read entry: {e}")))?;
        let name = entry.name().map_err(|_| damaged("unreadable name"))?.into_owned();
        let declared = entry.size();
        if declared > MAX_UNCOMPRESSED
            || self.data.values().map(|v| v.len() as u64).sum::<u64>() + declared > MAX_UNCOMPRESSED
        {
            return Err(error("too_large", "oversized non-media reference"));
        }
        let mut data = Vec::with_capacity(declared as usize);
        entry
            .take(declared + 1)
            .read_to_end(&mut data)
            .map_err(|_| damaged(format!("{name} cannot be decompressed")))?;
        if data.len() as u64 > declared {
            return Err(damaged(format!("{name} is larger than declared")));
        }
        let data = Rc::new(data);
        self.data.insert(index, data.clone());
        Ok(data)
    }

    fn report_missing(&mut self, label: String) {
        if self.seen_missing.insert(label.clone()) {
            self.missing.push(label);
        }
    }

    /// Accounts for inlined content and stops runaway growth early.
    fn produce(&mut self, bytes: usize) -> Result<(), DeckError> {
        self.produced = self.produced.saturating_add(bytes);
        self.inlined += 1;
        if self.produced > WORK_BUDGET {
            return Err(error("too_large", format!("inlined size over {} bytes", WORK_BUDGET)));
        }
        Ok(())
    }

    /// Finds the archive entry a reference points to, reporting it if it is missing.
    fn locate(&mut self, base: &str, reference: &str) -> Option<(usize, String, String)> {
        match resolve(base, &self.root, reference) {
            Target::Keep => None,
            Target::Outside(label) => {
                self.report_missing(label);
                None
            }
            Target::Local { path, fragment } => match self.files.get(&path) {
                Some(index) => Some((index, path, fragment)),
                None => {
                    self.report_missing(path);
                    None
                }
            },
        }
    }

    /// Returns a `data:` URL for a referenced file, or `None` to leave the reference as it is.
    fn inline_url(&mut self, base: &str, reference: &str) -> Result<Option<String>, DeckError> {
        let Some((index, path, fragment)) = self.locate(base, reference) else { return Ok(None) };
        let url = match self.urls.get(&index) {
            Some(url) => url.clone(),
            None => {
                let url: Rc<str> = if let Some(ext) = media::extension(mime_type(&path)).filter(|_| self.external) {
                    let entry = self.archive.by_index(index).map_err(|_| damaged("invalid media"))?;
                    let size = entry.size();
                    let name = media::stage(&mut self.assets, ext, entry.take(size + 1))?;
                    if self.assets[&name].size != size {
                        return Err(damaged("bad media size"));
                    }
                    name.into()
                } else {
                    let data = self.read(index)?;
                    data_url(mime_type(&path), &data).into()
                };
                self.urls.insert(index, url.clone());
                url
            }
        };
        let out = format!("{url}{fragment}");
        self.produce(out.len())?;
        Ok(Some(out))
    }

    /// Loads a stylesheet and inlines everything it references.
    fn load_css(&mut self, index: usize, path: &str, stack: &mut Vec<usize>) -> Result<String, DeckError> {
        let data = self.read(index)?;
        let css = String::from_utf8_lossy(&data).into_owned();
        stack.push(index);
        let out = self.rewrite_css(&css, parent_dir(path), stack);
        stack.pop();
        out
    }

    /// Inlines `url(...)` references and `@import` rules of a stylesheet. Imported stylesheets
    /// become `data:` URLs so their position, media queries and layers keep their meaning.
    fn rewrite_css(&mut self, css: &str, base: &str, stack: &mut Vec<usize>) -> Result<String, DeckError> {
        let mut out = String::with_capacity(css.len());
        let mut copied = 0;
        let mut i = 0;
        let bytes = css.as_bytes();
        while i < bytes.len() {
            match bytes[i] {
                b'/' if bytes.get(i + 1) == Some(&b'*') => {
                    i = css[i + 2..].find("*/").map_or(bytes.len(), |end| i + 2 + end + 2);
                }
                b'"' | b'\'' => i = skip_css_string(bytes, i),
                b'@' if starts_with_ci(&css[i..], "@import") && !is_ident_byte(bytes.get(i + 7).copied()) => {
                    let mut j = skip_css_space(bytes, i + 7);
                    let token = if starts_with_ci(&css[j..], "url(") {
                        parse_css_url(css, j)
                    } else if matches!(bytes.get(j), Some(b'"' | b'\'')) {
                        let end = skip_css_string(bytes, j);
                        (end > j + 1 && bytes[end - 1] == bytes[j]).then(|| (unescape_css(&css[j + 1..end - 1]), end))
                    } else {
                        None
                    };
                    if let Some((reference, end)) = token {
                        if let Some(url) = self.inline_import(base, &reference, stack)? {
                            out.push_str(&css[copied..i + 7]);
                            out.push_str(" url(\"");
                            out.push_str(&url);
                            out.push_str("\")");
                            copied = end;
                        }
                        j = end;
                    }
                    i = j.max(i + 7);
                }
                b'u' | b'U'
                    if starts_with_ci(&css[i..], "url(") && !is_ident_byte(i.checked_sub(1).map(|p| bytes[p])) =>
                {
                    match parse_css_url(css, i) {
                        Some((reference, end)) => {
                            if let Some(url) = self.inline_url(base, &reference)? {
                                out.push_str(&css[copied..i]);
                                out.push_str("url(\"");
                                out.push_str(&url);
                                out.push_str("\")");
                                copied = end;
                            }
                            i = end;
                        }
                        None => i += 4,
                    }
                }
                _ => i += 1,
            }
        }
        out.push_str(&css[copied..]);
        Ok(out)
    }

    fn inline_import(
        &mut self,
        base: &str,
        reference: &str,
        stack: &mut Vec<usize>,
    ) -> Result<Option<String>, DeckError> {
        let Some((index, path, _)) = self.locate(base, reference) else { return Ok(None) };
        // Cycles and very deep chains are left as they are; the browser cannot load them either.
        if stack.contains(&index) || stack.len() >= MAX_CSS_DEPTH {
            return Ok(None);
        }
        let css = self.load_css(index, &path, stack)?;
        let url = data_url("text/css", css.as_bytes());
        self.produce(url.len())?;
        Ok(Some(url))
    }

    /// Rewrites a `srcset` value, keeping each candidate's descriptors.
    fn rewrite_srcset(&mut self, base: &str, value: &str) -> Result<Option<String>, DeckError> {
        let mut changed = false;
        let mut parts = Vec::new();
        for (url, descriptor) in parse_srcset(value) {
            let url = match self.inline_url(base, url)? {
                Some(inlined) => {
                    changed = true;
                    inlined
                }
                None => url.to_string(),
            };
            parts.push(if descriptor.is_empty() { url } else { format!("{url} {descriptor}") });
        }
        Ok(changed.then(|| parts.join(", ")))
    }

    /// Reports relative imports of a module script; they cannot be resolved once it is inlined.
    fn report_module_imports(&mut self, base: &str, source: &str) {
        for specifier in module_imports(source) {
            if !(specifier.starts_with("./") || specifier.starts_with("../") || specifier.starts_with('/')) {
                continue;
            }
            match resolve(base, &self.root, &specifier) {
                Target::Keep => {}
                Target::Outside(label) => self.report_missing(label),
                Target::Local { path, .. } => self.report_missing(path),
            }
        }
    }
}

fn is_ident_byte(b: Option<u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b >= 0x80)
}

fn starts_with_ci(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

fn skip_css_space(bytes: &[u8], mut i: usize) -> usize {
    while bytes.get(i).is_some_and(|b| b.is_ascii_whitespace()) {
        i += 1;
    }
    i
}

/// Returns the index just past a quoted CSS string starting at `start`.
fn skip_css_string(bytes: &[u8], start: usize) -> usize {
    let quote = bytes[start];
    let mut i = start + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'\n' => return i,
            b if b == quote => return i + 1,
            _ => i += 1,
        }
    }
    bytes.len()
}

/// Parses `url(...)` at `start`, returning the URL and the index just past `)`.
fn parse_css_url(css: &str, start: usize) -> Option<(String, usize)> {
    let bytes = css.as_bytes();
    let mut i = skip_css_space(bytes, start + 4);
    let value;
    if matches!(bytes.get(i), Some(b'"' | b'\'')) {
        let end = skip_css_string(bytes, i);
        if end <= i + 1 || bytes[end - 1] != bytes[i] {
            return None;
        }
        value = unescape_css(&css[i + 1..end - 1]);
        i = skip_css_space(bytes, end);
    } else {
        let from = i;
        while i < bytes.len() && bytes[i] != b')' && !bytes[i].is_ascii_whitespace() {
            i += if bytes[i] == b'\\' { 2 } else { 1 };
        }
        value = unescape_css(&css[from..i.min(bytes.len())]);
        i = skip_css_space(bytes, i);
    }
    (bytes.get(i) == Some(&b')')).then_some((value, i + 1))
}

/// Removes simple backslash escapes; hexadecimal escapes are decoded to their characters.
fn unescape_css(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let mut hex = String::new();
        while hex.len() < 6 && chars.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
            hex.push(chars.next().unwrap());
        }
        if hex.is_empty() {
            match chars.next() {
                Some('\n') | None => {}
                Some(other) => out.push(other),
            }
        } else {
            if chars.peek().is_some_and(|c| c.is_ascii_whitespace()) {
                chars.next();
            }
            out.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
        }
    }
    out
}

/// Splits a `srcset` value into URLs and descriptors, following the HTML parsing rules.
fn parse_srcset(value: &str) -> Vec<(&str, &str)> {
    let bytes = value.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b',') {
            i += 1;
        }
        if i >= bytes.len() {
            return out;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut url = &value[start..i];
        if url.ends_with(',') {
            url = url.trim_end_matches(',');
            out.push((url, ""));
            continue;
        }
        let desc_start = i;
        let mut depth = 0usize;
        while i < bytes.len() {
            match bytes[i] {
                b'(' => depth += 1,
                b')' => depth = depth.saturating_sub(1),
                b',' if depth == 0 => break,
                _ => {}
            }
            i += 1;
        }
        out.push((url, value[desc_start..i].trim()));
    }
}

/// Finds module specifiers in `import ... from "x"`, `export ... from "x"`, `import "x"` and
/// `import("x")`. This is a lexical scan, good enough for reporting.
fn module_imports(source: &str) -> Vec<String> {
    let bytes = source.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i = source[i..].find('\n').map_or(bytes.len(), |n| i + n);
            continue;
        }
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i = source[i + 2..].find("*/").map_or(bytes.len(), |n| i + 2 + n + 2);
            continue;
        }
        let boundary = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || matches!(bytes[i - 1], b'_' | b'$' | b'.'));
        let keyword = ["import", "from"].into_iter().find(|k| boundary && source[i..].starts_with(k));
        let Some(keyword) = keyword else {
            i += 1;
            continue;
        };
        let mut j = i + keyword.len();
        if is_ident_byte(bytes.get(j).copied()) || bytes.get(j) == Some(&b'$') {
            i = j;
            continue;
        }
        j = skip_css_space(bytes, j);
        if keyword == "import" && bytes.get(j) == Some(&b'(') {
            j = skip_css_space(bytes, j + 1);
        }
        if let Some(&quote @ (b'"' | b'\'' | b'`')) = bytes.get(j) {
            if let Some(len) = source[j + 1..].find(quote as char) {
                out.push(source[j + 1..j + 1 + len].to_string());
            }
        }
        i = j.max(i + 1);
    }
    out
}

/// Escapes text so it cannot close the raw-text element it is placed in.
fn escape_raw_text(text: &str, tag: &str) -> String {
    let needle = format!("</{tag}");
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = find_ci(rest, &needle) {
        out.push_str(&rest[..pos]);
        out.push_str("<\\/");
        out.push_str(&rest[pos + 2..pos + needle.len()]);
        rest = &rest[pos + needle.len()..];
    }
    out.push_str(rest);
    out
}

fn find_ci(haystack: &str, needle: &str) -> Option<usize> {
    haystack.as_bytes().windows(needle.len()).position(|w| w.eq_ignore_ascii_case(needle.as_bytes()))
}

fn escape_attr(value: &str) -> String {
    value.replace('&', "&amp;").replace('"', "&quot;")
}

fn is_classic_script_type(ty: &str) -> bool {
    ty.is_empty()
        || matches!(
            ty,
            "text/javascript"
                | "application/javascript"
                | "application/x-javascript"
                | "application/ecmascript"
                | "text/ecmascript"
                | "text/jscript"
                | "text/livescript"
        )
}

/// Runs a handler step, stashing a `DeckError` so it survives the rewriter's error type.
fn guard<R: Read + Seek, T>(
    cell: &RefCell<Context<R>>,
    step: impl FnOnce(&mut Context<R>) -> Result<T, DeckError>,
) -> Result<T, Box<dyn std::error::Error + Send + Sync>> {
    let mut ctx = cell.borrow_mut();
    step(&mut ctx).map_err(|e| {
        let message = format!("{}: {}", e.code, e.detail);
        ctx.error = Some(e);
        message.into()
    })
}

/// Rewrites the entry document, inlining what it references.
fn rewrite<R: Read + Seek>(cell: &RefCell<Context<R>>, source: &[u8]) -> Result<Vec<u8>, DeckError> {
    let style_text = RefCell::new(String::new());
    let module_text = RefCell::new(String::new());
    let base_seen = RefCell::new(false);
    let base = || cell.borrow().base.clone();

    let on_base = |el: &mut Element| -> HandlerResult {
        if base_seen.replace(true) {
            return Ok(());
        }
        let href = el.get_attribute("href").unwrap_or_default();
        let path = href.trim().split(['?', '#']).next().unwrap_or("");
        let dir = if path.is_empty() || path.ends_with('/') { path } else { parent_dir(path) };
        // Resolving "<dir>." normalizes the directory; absolute base URLs are ignored.
        let mut ctx = cell.borrow_mut();
        if let Target::Local { path, .. } = resolve(&ctx.base, &ctx.root, &format!("{dir}.")) {
            ctx.base = if path.is_empty() { path } else { format!("{path}/") };
        }
        Ok(())
    };

    let on_link = |el: &mut Element| -> HandlerResult {
        let rel = el.get_attribute("rel").unwrap_or_default().to_ascii_lowercase();
        let tokens: Vec<&str> = rel.split_ascii_whitespace().collect();
        let href = el.get_attribute("href").unwrap_or_default();
        let base = base();
        if tokens.contains(&"stylesheet") {
            let Some(css) = guard(cell, |ctx| {
                let Some((index, path, _)) = ctx.locate(&base, &href) else { return Ok(None) };
                let css = ctx.load_css(index, &path, &mut Vec::new())?;
                ctx.produce(css.len())?;
                Ok(Some(css))
            })?
            else {
                return Ok(());
            };
            // Alternate or disabled sheets must stay links to keep their behavior.
            if tokens.contains(&"alternate") || el.has_attribute("disabled") {
                el.set_attribute("href", &data_url("text/css", css.as_bytes()))?;
                return Ok(());
            }
            let mut tag = String::from("<style");
            for name in ["media", "title", "id", "class"] {
                if let Some(value) = el.get_attribute(name) {
                    tag.push_str(&format!(" {name}=\"{}\"", escape_attr(&value)));
                }
            }
            tag.push('>');
            tag.push_str(&escape_raw_text(&css, "style"));
            tag.push_str("</style>");
            el.replace(&tag, ContentType::Html);
        } else if tokens.iter().any(|t| t.contains("icon")) {
            if let Some(url) = guard(cell, |ctx| ctx.inline_url(&base, &href))? {
                el.set_attribute("href", &url)?;
            }
        }
        Ok(())
    };

    let on_script = |el: &mut Element| -> HandlerResult {
        let ty = el.get_attribute("type").unwrap_or_default().trim().to_ascii_lowercase();
        let module = ty == "module";
        if !module && !is_classic_script_type(&ty) {
            return Ok(());
        }
        let src = el.get_attribute("src").unwrap_or_default();
        let base = base();
        let Some((bytes, dir)) = guard(cell, |ctx| {
            let Some((index, path, _)) = ctx.locate(&base, &src) else { return Ok(None) };
            let bytes = ctx.read(index)?;
            ctx.produce(bytes.len())?;
            Ok(Some((bytes, parent_dir(&path).to_string())))
        })?
        else {
            return Ok(());
        };
        let text = std::str::from_utf8(&bytes).ok();
        if module {
            cell.borrow_mut().report_module_imports(&dir, &String::from_utf8_lossy(&bytes));
        }
        // Inline classic scripts run immediately, so deferred or async ones keep a `data:` source,
        // as do scripts whose text could end the element early.
        let deferred = !module && (el.has_attribute("defer") || el.has_attribute("async"));
        match text {
            Some(text) if !deferred && find_ci(text, "</script").is_none() && !text.contains("<!--") => {
                el.remove_attribute("src");
                el.remove_attribute("integrity");
                el.set_inner_content(text, ContentType::Html);
            }
            _ => el.set_attribute("src", &data_url("text/javascript", &bytes))?,
        }
        Ok(())
    };

    let url_attrs = |names: &'static [&'static str]| {
        move |el: &mut Element| -> HandlerResult {
            let base = base();
            for name in names {
                let Some(value) = el.get_attribute(name) else { continue };
                if let Some(url) = guard(cell, |ctx| ctx.inline_url(&base, &value))? {
                    el.set_attribute(name, &url)?;
                }
            }
            Ok(())
        }
    };

    let on_srcset = |el: &mut Element| -> HandlerResult {
        let value = el.get_attribute("srcset").unwrap_or_default();
        let base = base();
        if let Some(rewritten) = guard(cell, |ctx| ctx.rewrite_srcset(&base, &value))? {
            el.set_attribute("srcset", &rewritten)?;
        }
        Ok(())
    };

    let on_style_attr = |el: &mut Element| -> HandlerResult {
        let value = el.get_attribute("style").unwrap_or_default();
        let base = base();
        let rewritten = guard(cell, |ctx| ctx.rewrite_css(&value, &base, &mut Vec::new()))?;
        if rewritten != value {
            el.set_attribute("style", &rewritten)?;
        }
        Ok(())
    };

    let on_style_text = |chunk: &mut TextChunk| -> HandlerResult {
        let mut buffer = style_text.borrow_mut();
        buffer.push_str(chunk.as_str());
        if !chunk.last_in_text_node() {
            chunk.remove();
            return Ok(());
        }
        let css = std::mem::take(&mut *buffer);
        let base = base();
        let rewritten = guard(cell, |ctx| ctx.rewrite_css(&css, &base, &mut Vec::new()))?;
        chunk.replace(&rewritten, ContentType::Html);
        Ok(())
    };

    let on_module_text = |chunk: &mut TextChunk| -> HandlerResult {
        let mut buffer = module_text.borrow_mut();
        buffer.push_str(chunk.as_str());
        if chunk.last_in_text_node() {
            let source = std::mem::take(&mut *buffer);
            let base = base();
            cell.borrow_mut().report_module_imports(&base, &source);
        }
        Ok(())
    };

    let mut output = Vec::with_capacity(source.len());
    let result = {
        let mut rewriter = HtmlRewriter::new(
            Settings {
                element_content_handlers: vec![
                    element!("base[href]", on_base),
                    element!("link[href]", on_link),
                    element!("script[src]", on_script),
                    element!("img[src], source[src], audio[src], track[src], input[src]", url_attrs(&["src"])),
                    element!("video", url_attrs(&["src", "poster"])),
                    element!("image", url_attrs(&["href", "xlink:href"])),
                    element!("img[srcset], source[srcset]", on_srcset),
                    element!("[style]", on_style_attr),
                    text!("style", on_style_text),
                    text!("script[type=module]:not([src])", on_module_text),
                ],
                ..Settings::new()
            },
            |chunk: &[u8]| output.extend_from_slice(chunk),
        );
        rewriter.write(source).and_then(|()| rewriter.end())
    };
    if let Err(e) = result {
        return Err(cell.borrow_mut().error.take().unwrap_or_else(|| damaged(format!("cannot process the HTML: {e}"))));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut buf);
        for (name, data) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        buf.into_inner()
    }

    fn open(entries: &[(&str, &[u8])]) -> Result<ZipDeck, DeckError> {
        let bytes = archive(entries);
        let len = bytes.len() as u64;
        read_zip_deck(Cursor::new(bytes), len)
    }

    fn html(deck: &ZipDeck) -> String {
        String::from_utf8(deck.html.clone()).unwrap()
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn prefers_index_html_at_the_root() {
        let deck = open(&[("other.html", b"<p>other"), ("index.html", b"<p>index")]).unwrap();
        assert_eq!(deck.entry, "index.html");
        assert_eq!(html(&deck), "<p>index");
    }

    #[test]
    fn finds_index_html_in_a_single_folder() {
        let deck = open(&[
            ("talk/index.html", b"<img src=\"img/a.png\"><img src=\"/img/a.png\">"),
            ("talk/other.html", b""),
            ("talk/img/a.png", b"PNG"),
            ("__MACOSX/talk/._index.html", b"junk"),
        ])
        .unwrap();
        assert_eq!(deck.entry, "talk/index.html");
        let url = format!("data:image/png;base64,{}", b64(b"PNG"));
        assert_eq!(html(&deck), format!("<img src=\"{url}\"><img src=\"{url}\">"));
        assert_eq!(deck.inlined, 2);
        assert!(deck.missing.is_empty());
    }

    #[test]
    fn falls_back_to_the_only_html_file() {
        let deck = open(&[("slides/deck.htm", b"<p>x"), ("readme.txt", b"")]).unwrap();
        assert_eq!(deck.entry, "slides/deck.htm");
    }

    #[test]
    fn reports_ambiguous_and_missing_entries() {
        let err = open(&[("a.html", b""), ("b.html", b""), ("c/d.htm", b"")]).unwrap_err();
        assert_eq!(err.code, "zip_entry_ambiguous");
        assert_eq!(err.detail, "a.html\nb.html\nc/d.htm");

        let many: Vec<(String, &[u8])> = (0..12).map(|i| (format!("p{i:02}.html"), &b""[..])).collect();
        let refs: Vec<(&str, &[u8])> = many.iter().map(|(n, d)| (n.as_str(), *d)).collect();
        let err = open(&refs).unwrap_err();
        assert_eq!(err.detail.lines().count(), 11);
        assert!(err.detail.ends_with("2 more"));

        assert_eq!(open(&[("a.txt", b"")]).unwrap_err().code, "zip_entry_missing");
        assert_eq!(read_zip_deck(Cursor::new(b"nope".to_vec()), 4).unwrap_err().code, "not_a_package");
    }

    #[test]
    fn inlines_stylesheets_with_urls_and_nested_imports() {
        let deck = open(&[
            ("index.html", b"<link rel=\"stylesheet\" href=\"css/main.css\" media=\"screen\"><p>x</p>"),
            ("css/main.css", b"@import \"parts/a.css\";\nbody { background: url( '../img/bg.png' ) }"),
            ("css/parts/a.css", b"@import url(b.css) print;\nh1 { background: url(\"../../img/bg.png\") }"),
            ("css/parts/b.css", b"/* url(ignored.png) */ p { cursor: url(cur.png), auto }"),
            ("css/parts/cur.png", b"CUR"),
            ("img/bg.png", b"BG"),
        ])
        .unwrap();
        let out = html(&deck);
        assert!(out.starts_with("<style media=\"screen\">@import url(\"data:text/css;charset=utf-8;base64,"));
        assert!(out.ends_with("</style><p>x</p>"));
        let bg = format!("url(\"data:image/png;base64,{}\")", b64(b"BG"));
        assert!(out.contains(&format!("body {{ background: {bg} }}")));

        // Decode the imported sheets to check that they were rewritten relative to themselves.
        let decode = |s: &str| {
            let start = s.find("base64,").unwrap() + 7;
            let end = start + s[start..].find('"').unwrap();
            String::from_utf8(base64::engine::general_purpose::STANDARD.decode(&s[start..end]).unwrap()).unwrap()
        };
        let a = decode(&out);
        assert!(a.starts_with("@import url(\"data:text/css;charset=utf-8;base64,"));
        assert!(a.contains(" print;"));
        assert!(a.contains(&format!("h1 {{ background: {bg} }}")));
        let b = decode(&a);
        assert!(b.contains("/* url(ignored.png) */"));
        assert!(b.contains(&format!("url(\"data:image/png;base64,{}\"), auto", b64(b"CUR"))));
        assert!(deck.missing.is_empty());
    }

    #[test]
    fn survives_import_cycles() {
        let deck = open(&[
            ("index.html", b"<link rel=stylesheet href=a.css>"),
            ("a.css", b"@import 'b.css';"),
            ("b.css", b"@import 'a.css';"),
        ])
        .unwrap();
        assert!(html(&deck).starts_with("<style>@import url(\"data:text/css"));
    }

    #[test]
    fn rewrites_style_blocks_and_attributes() {
        let deck = open(&[
            (
                "index.html",
                "<style>.a{background:url(i.svg#x)}</style><div style=\"background-image: URL(i.svg)\">é</div>"
                    .as_bytes(),
            ),
            ("i.svg", b"<svg/>"),
        ])
        .unwrap();
        let svg = format!("data:image/svg+xml;base64,{}", b64(b"<svg/>"));
        assert_eq!(
            html(&deck),
            format!("<style>.a{{background:url(\"{svg}#x\")}}</style><div style=\"background-image: url(&quot;{svg}&quot;)\">é</div>")
        );
    }

    #[test]
    fn rewrites_srcset_and_media() {
        let deck = open(&[
            (
                "index.html",
                b"<picture><source srcset=\"a.webp 1x, b.webp 2x\"><img src=a.png srcset=\"a.png, b.png 2x\"></picture>\
                  <video src=v.mp4 poster=p.jpg></video><audio src=\"s%20t.mp3\"></audio><link rel=icon href=fav.ico>",
            ),
            ("a.webp", b"A"),
            ("b.webp", b"B"),
            ("a.png", b"a"),
            ("b.png", b"b"),
            ("v.mp4", b"V"),
            ("p.jpg", b"P"),
            ("s t.mp3", b"S"),
            ("fav.ico", b"I"),
        ])
        .unwrap();
        let out = html(&deck);
        let d = |mime: &str, data: &[u8]| format!("data:{mime};base64,{}", b64(data));
        assert!(out.contains(&format!("srcset=\"{} 1x, {} 2x\"", d("image/webp", b"A"), d("image/webp", b"B"))));
        assert!(out.contains(&format!("srcset=\"{}, {} 2x\"", d("image/png", b"a"), d("image/png", b"b"))));
        assert!(out.contains(&format!(
            "<video src=\"{}\" poster=\"{}\">",
            d("video/mp4", b"V"),
            d("image/jpeg", b"P")
        )));
        assert!(out.contains(&d("audio/mpeg", b"S")));
        assert!(out.contains(&format!("href=\"{}\"", d("image/x-icon", b"I"))));
        assert!(deck.missing.is_empty());
    }

    #[test]
    fn parses_srcset_like_browsers() {
        assert_eq!(parse_srcset(" a.png 1x ,b.png  2x"), vec![("a.png", "1x"), ("b.png", "2x")]);
        // Without whitespace a comma belongs to the URL, as in browsers.
        assert_eq!(parse_srcset("a.png,b.png"), vec![("a.png,b.png", "")]);
        assert_eq!(parse_srcset("a.png, b.png"), vec![("a.png", ""), ("b.png", "")]);
        assert_eq!(parse_srcset("data:x,y 1x"), vec![("data:x,y", "1x")]);
    }

    #[test]
    fn inlines_scripts_preserving_their_semantics() {
        let deck = open(&[
            (
                "index.html",
                b"<script src=js/app.js></script><script defer src=js/app.js></script>\
                  <script src=js/tricky.js></script><script type=text/template src=t.html></script>\
                  <script type=module src=js/mod.js></script>\
                  <script type=module>import {x} from './inline.js';</script>",
            ),
            ("js/app.js", b"let a = 1;"),
            ("js/tricky.js", b"document.write('</script>')"),
            ("js/mod.js", b"import a from './dep.js';\nimport('../lazy.js');\nimport 'lib';"),
            ("js/dep.js", b""),
        ])
        .unwrap();
        let out = html(&deck);
        assert!(out.starts_with("<script>let a = 1;</script>"));
        assert!(out.contains(&format!(
            "<script defer src=\"data:text/javascript;charset=utf-8;base64,{}\">",
            b64(b"let a = 1;")
        )));
        assert!(out.contains(&format!(
            "src=\"data:text/javascript;charset=utf-8;base64,{}\"",
            b64(b"document.write('</script>')")
        )));
        assert!(out.contains("<script type=text/template src=t.html></script>"));
        assert!(out.contains("<script type=module>import a from './dep.js';"));
        assert_eq!(deck.missing, vec!["js/dep.js", "lazy.js", "inline.js"]);
    }

    #[test]
    fn leaves_absolute_urls_untouched() {
        let source = "<link rel=stylesheet href=\"https://cdn.example/x.css\"><img src=\"//cdn.example/a.png\">\
            <img src=\"data:image/png;base64,AA==\"><img src=\"blob:abc\"><a href=\"#top\">top</a>\
            <div style=\"background:url(http://x/y.png)\"></div><img src=\"\">";
        let deck = open(&[("index.html", source.as_bytes())]).unwrap();
        assert_eq!(html(&deck), source);
        assert_eq!(deck.inlined, 0);
        assert!(deck.missing.is_empty());
    }

    #[test]
    fn reports_missing_files_without_failing() {
        let deck = open(&[
            ("index.html", b"<img src=a.png><img src=a.png><img src=../up.png><link rel=stylesheet href=gone.css><img src=\"q.png?v=2\">"),
            ("q.png", b"Q"),
        ])
        .unwrap();
        assert_eq!(deck.missing, vec!["a.png", "../up.png", "gone.css"]);
        assert!(html(&deck)
            .starts_with("<img src=a.png><img src=a.png><img src=../up.png><link rel=stylesheet href=gone.css>"));
        assert_eq!(deck.inlined, 1);
    }

    #[test]
    fn matches_case_insensitively_as_a_fallback() {
        let deck =
            open(&[("index.html", b"<img src=Logo.PNG><img src=logo.png>"), ("logo.png", b"L"), ("Logo.PNG", b"U")])
                .unwrap();
        let out = html(&deck);
        assert!(out.contains(&b64(b"U")) && out.contains(&b64(b"L")));
        let deck = open(&[("index.html", b"<img src=IMG/A.png>"), ("img/a.png", b"L")]).unwrap();
        assert!(html(&deck).contains(&b64(b"L")));
    }

    #[test]
    fn honors_a_relative_base_element() {
        let deck = open(&[("index.html", b"<base href=\"assets/\"><img src=a.png>"), ("assets/a.png", b"A")]).unwrap();
        assert!(html(&deck).contains(&b64(b"A")));
    }

    #[test]
    fn rejects_unsafe_entry_names() {
        for name in ["../evil.html", "a/../../evil.html", "/etc/index.html", "C:/index.html", "..\\evil.html"] {
            let err = open(&[("index.html", b""), (name, b"")]).unwrap_err();
            assert_eq!(err.code, "damaged", "{name}");
        }
        assert_eq!(safe_name("./a//b/./c.html").as_deref(), Some("a/b/c.html"));
    }

    #[test]
    fn rejects_symbolic_links() {
        let mut buf = Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut buf);
        zip.start_file("index.html", SimpleFileOptions::default()).unwrap();
        zip.add_symlink("img.png", "/etc/passwd", SimpleFileOptions::default()).unwrap();
        zip.finish().unwrap();
        let bytes = buf.into_inner();
        let len = bytes.len() as u64;
        assert_eq!(read_zip_deck(Cursor::new(bytes), len).unwrap_err().code, "damaged");
    }

    #[test]
    fn enforces_size_limits() {
        // Highly compressible data trips the ratio limit before anything is inflated.
        let zeros = vec![0u8; 4 * MIB as usize];
        assert_eq!(open(&[("index.html", b""), ("big.bin", &zeros)]).unwrap_err().code, "too_large");

        // Too many entries.
        let names: Vec<String> = (0..=MAX_ENTRIES).map(|i| format!("f{i}")).collect();
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
        assert_eq!(open(&entries).unwrap_err().code, "too_large");

        // The inlined document exceeds 16 MiB: a 9 MiB incompressible image used twice.
        let mut noise = vec![0u8; 9 * MIB as usize];
        let mut state = 0x2545_f491_4f6c_dd1du64;
        for byte in noise.iter_mut() {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *byte = state as u8;
        }
        let err = open(&[("index.html", b"<img src=a.bin><img src=a.bin>"), ("a.bin", &noise)]).unwrap_err();
        assert_eq!(err.code, "too_large");
        assert!(err.detail.starts_with("inlined size"), "{}", err.detail);
    }

    #[test]
    fn preserves_bytes_and_tolerates_invalid_utf8() {
        let source = "<!doctype html>\u{feff}<p title='&amp;'>中文 <b>x</b></p><img src=a.png>";
        let deck = open(&[("index.html", source.as_bytes()), ("a.png", b"A")]).unwrap();
        assert!(html(&deck).starts_with("<!doctype html>\u{feff}<p title='&amp;'>中文 <b>x</b></p><img src=\"data:"));

        let latin1 = b"<p>caf\xe9</p><img src=a.png>";
        let deck = open(&[("index.html", latin1), ("a.png", b"A")]).unwrap();
        let out = html(&deck);
        assert!(out.starts_with("<p>caf\u{fffd}</p><img src=\"data:image/png;base64,"));
    }

    #[test]
    fn finds_module_imports() {
        let src = "import a from \"./a.js\"; export * from '../b.js'; // import 'c.js'\nconst y = await import('./d.js'); imported('x');";
        assert_eq!(module_imports(src), vec!["./a.js", "../b.js", "./d.js"]);
    }
}

#!/usr/bin/env python3
"""Static self-check for HPPT decks (.html) and packages (.hppt).

Usage:
    python3 check.py talk/
    python3 check.py deck.html
    python3 check.py talk.hppt --json

Exit code 0 when there are no errors, 1 when there is at least one error,
2 when the input cannot be read. Python 3.9+, standard library only.

The check is static: it never runs the deck. Whether goto() is truly
deterministic can only be verified by playing the deck; using the reference
runtime unmodified is the reliable way to get that right.
"""
import argparse
import hashlib
import io
import json
import re
import struct
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

VERSION = "1.0.0"
MIB = 1024 * 1024
LIMIT_HTML = 16 * MIB
LIMIT_PACKAGE = 24 * MIB
LIMIT_UNCOMPRESSED = 24 * MIB
LIMIT_MANIFEST = 256 * 1024
LIMIT_RATIO = 100
LIMIT_STEPS = 2000
LIMIT_TITLE = 120
ALLOWED_ENTRIES = ("manifest.json", "index.html", "cover.png")
KNOWN_PERMISSIONS = ("microphone",)
RUNTIME_MARKER = "hppt-runtime v1"
RUNTIME_ASSET = Path(__file__).resolve().parent.parent / "assets" / "hppt-runtime.js"

VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr",
}
# Attributes whose value the browser loads as a resource.
LOAD_ATTRS = {"src", "href", "srcset", "poster", "data", "background", "xlink:href", "manifest", "action", "formaction"}
NAV_TAGS = {"a", "area"}  # href on these is navigation, not loading
XML_NAMESPACES = (
    "http://www.w3.org/2000/svg", "http://www.w3.org/1999/xhtml",
    "http://www.w3.org/1999/xlink", "http://www.w3.org/1998/Math/MathML",
    "http://www.w3.org/XML/1998/namespace", "http://www.w3.org/2000/xmlns/",
)
SAFE_SCHEMES = ("data:", "blob:", "#", "about:", "javascript:", "mailto:", "tel:")

NET = r"(?:(?:https?|wss?):)?//"
JS_NETWORK_PATTERNS = [
    re.compile(r"\b(?:fetch|importScripts|sendBeacon|EventSource|WebSocket|Worker|SharedWorker)\s*\(\s*['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"\.open\s*\(\s*['\"][A-Za-z]+['\"]\s*,\s*['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"\bimport\s*\(?\s*['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"\bfrom\s+['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"\.(?:src|href|srcset|poster|data)\s*=\s*['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"setAttribute\s*\(\s*['\"](?:src|href|srcset|poster)['\"]\s*,\s*['\"`](" + NET + r"[^'\"`\s]*)"),
    re.compile(r"url\(\s*['\"]?(" + NET + r"[^'\")\s]*)"),
]
JS_ANY_URL = re.compile(r"['\"`]((?:https?|wss?)://[^'\"`\s]+)")
CSS_URL = re.compile(r"url\(\s*(['\"]?)\s*([^'\")]*?)\s*\1\s*\)", re.I)
CSS_IMPORT = re.compile(r"@import\s+(?:url\(\s*)?['\"]?([^'\")\s;]+)", re.I)
FONT_FACE = re.compile(r"@font-face\s*\{([^}]*)\}", re.I)


class Finding:
    def __init__(self, level, code, message, line=None):
        self.level = level  # "error" | "warning" | "info"
        self.code = code
        self.message = message
        self.line = line

    def as_dict(self):
        out = {"level": self.level, "code": self.code, "message": self.message}
        if self.line is not None:
            out["line"] = self.line
        return out


class Report:
    def __init__(self, path):
        self.path = str(path)
        self.findings = []
        self.summary = {}
        self._seen = set()

    def add(self, level, code, message, line=None):
        key = (level, code, message, line)
        if key in self._seen:
            return
        self._seen.add(key)
        self.findings.append(Finding(level, code, message, line))

    def count(self, level):
        return sum(1 for f in self.findings if f.level == level)

    @property
    def ok(self):
        return self.count("error") == 0

    def as_dict(self):
        return {
            "file": self.path,
            "ok": self.ok,
            "errors": self.count("error"),
            "warnings": self.count("warning"),
            "summary": self.summary,
            "findings": [f.as_dict() for f in self.findings],
            "checker": {"name": "hppt-skill check.py", "version": VERSION},
        }


class DeckScanner(HTMLParser):
    """Collects what the checks need in a single pass over the document."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []  # [tag, classes, slide_or_None, capture]
        self.elements = []  # (tag, attrs dict, line)
        self.scripts = []  # (text, start line, attrs)
        self.styles = []  # (text, start line)
        self.slides = []
        self.title = None
        self.lang = None
        self.metas = []
        self.has_stage = False
        self._raw = None
        self._title_buf = None

    # -- helpers ---------------------------------------------------------
    def _current_slide(self):
        for entry in reversed(self.stack):
            if entry[2] is not None:
                return entry[2]
        return None

    def handle_starttag(self, tag, attrs):
        a = {}
        for k, v in attrs:
            a[k.lower()] = v if v is not None else ""
        line = self.getpos()[0]
        self.elements.append((tag, a, line))
        classes = set((a.get("class") or "").split())
        if tag == "html" and a.get("lang"):
            self.lang = a["lang"].strip()
        if tag == "meta":
            self.metas.append((a, line))
        if "hppt-stage" in classes:
            self.has_stage = True
        slide = None
        capture = None
        parent_slide = self._current_slide()
        if "hppt-slide" in classes:
            slide = {
                "line": line, "data_title": a.get("data-title"), "heading": None,
                "groups": [], "keys": {}, "note": None, "auto": 0,
            }
            self.slides.append(slide)
        elif parent_slide is not None:
            if "hppt-step" in classes:
                key = a.get("data-step") or "auto%d" % parent_slide["auto"]
                parent_slide["auto"] += 1
                if key not in parent_slide["keys"]:
                    parent_slide["keys"][key] = len(parent_slide["groups"])
                    parent_slide["groups"].append(key)
            if tag in ("h1", "h2", "h3") and parent_slide["heading"] is None:
                parent_slide["heading"] = ""
                capture = (parent_slide, "heading")
            if "hppt-note" in classes and parent_slide["note"] is None:
                parent_slide["note"] = ""
                capture = (parent_slide, "note")
        if tag in ("script", "style"):
            self._raw = [tag, [], line, a]
        if tag == "title" and self.title is None:
            self._title_buf = []
        if tag not in VOID_TAGS:
            self.stack.append([tag, classes, slide, capture])

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID_TAGS and self.stack and self.stack[-1][0] == tag:
            self.stack.pop()

    def handle_endtag(self, tag):
        if self._raw is not None and tag == self._raw[0]:
            kind, parts, line, attrs = self._raw
            text = "".join(parts)
            if kind == "script":
                self.scripts.append((text, line, attrs))
            else:
                self.styles.append((text, line))
            self._raw = None
        if tag == "title" and self._title_buf is not None:
            self.title = " ".join("".join(self._title_buf).split())
            self._title_buf = None
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if self._raw is not None:
            self._raw[1].append(data)
            return
        if self._title_buf is not None:
            self._title_buf.append(data)
        for entry in self.stack:
            capture = entry[3]
            if capture is not None:
                slide, field = capture
                slide[field] += data


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def is_network(url):
    u = url.strip().lower()
    return u.startswith(("http://", "https://", "ws://", "wss://", "//", "ftp://"))


def is_relative_file(url):
    u = url.strip().lower()
    if not u or u.startswith(SAFE_SCHEMES) or is_network(u):
        return False
    return not re.match(r"^[a-z][a-z0-9+.-]*:", u)


def slide_title(slide):
    title = (slide["data_title"] or slide["heading"] or "").strip()
    return " ".join(title.split())


def deck_structure(scanner, scripts_text):
    """Static step plan. Mirrors how the reference runtime counts steps."""
    info = {"slides": len(scanner.slides), "steps": None, "pages": None, "outline": None, "protocol": None}
    uses_runtime = RUNTIME_MARKER in scripts_text or any(
        (attrs.get("src") or "").split("?")[0].endswith("hppt-runtime.js") for _, _, attrs in scanner.scripts
    )
    info["runtime"] = uses_runtime
    if uses_runtime and scanner.slides:
        info["steps"] = sum(1 + len(s["groups"]) for s in scanner.slides)
        info["pages"] = len(scanner.slides)
        info["outline"] = [slide_title(s) for s in scanner.slides]
        info["protocol"] = "hppt"
    elif re.search(r"\bwindow\.hppt\s*=|\bwindow\[\s*['\"]hppt['\"]\s*\]\s*=", scripts_text):
        info["protocol"] = "hppt"
        info["steps"] = static_step_count(scripts_text)
    elif re.search(r"\bwindow\.huique\s*=", scripts_text):
        info["protocol"] = "huique"
        info["steps"] = static_step_count(scripts_text)
    elif uses_runtime:
        info["protocol"] = "hppt"
    return info


def static_step_count(js):
    """Best effort for hand-written protocols: `steps: 12` or `steps: N` with `var N = 12`."""
    m = re.search(r"\bsteps\s*:\s*(\d+)\b", js)
    if m:
        return int(m.group(1))
    m = re.search(r"\bsteps\s*:\s*([A-Za-z_$][\w$]*)\s*[,}]", js)
    if m:
        v = re.search(r"\b(?:var|let|const)\s+%s\s*=\s*(\d+)\b" % re.escape(m.group(1)), js)
        if v:
            return int(v.group(1))
    return None


def parse_viewport(content):
    """Parse 'width=1920, height=1080'. Returns (w, h) or None."""
    w = re.search(r"\bwidth\s*=\s*(\d+)\b", content or "")
    h = re.search(r"\bheight\s*=\s*(\d+)\b", content or "")
    if not w or not h:
        return None
    return int(w.group(1)), int(h.group(1))


def viewport_in_range(w, h):
    return 320 <= w <= 7680 and 240 <= h <= 4320


JS_TOKENS = re.compile(r"'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/", re.S)


def strip_js(js):
    """Blank out string literals and comments, keeping offsets and line breaks."""
    return JS_TOKENS.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), js)


def find_call_end(text, start):
    """Index just past the parenthesised call that opens at or after start."""
    i = text.find("(", start)
    if i < 0:
        return start
    depth = 0
    for j in range(i, min(len(text), i + 4000)):
        c = text[j]
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return j + 1
    return min(len(text), i + 4000)


def project_file(report, root, base, url, line):
    """Validate static project references without opening media or following paths outside the project."""
    ref = unquote(url.strip().split("#", 1)[0].split("?", 1)[0])
    try:
        path = (base / ref).resolve()
        if (not Path(ref).is_absolute() and not re.match(r"^[a-z][a-z0-9+.-]*:", ref, re.I)
                and "\\" not in ref and path.is_relative_to(root) and path.is_file()):
            return path
    except (OSError, RuntimeError, ValueError):
        pass
    report.add("error", "project-file", "Missing or invalid project file %s (from %s)." %
               (url[:180], base.relative_to(root)), line)
    return None


def check_project_source(report, text, name):
    if re.search(r"data:(?:image|audio|video)/", text, re.I):
        report.add("error", "embedded-media", "%s contains embedded media. Extract it to assets/ and link it by path." % name)


def check_css(report, css, base_line, where, fonts, root=None, base=None):
    for m in CSS_IMPORT.finditer(css):
        url = m.group(1)
        if not url.lower().startswith("data:"):
            report.add("error", "network" if is_network(url) else "external-file",
                       "%s imports %s. Use a local <link rel=stylesheet> in a project or a <style> block." % (where, url),
                       base_line + css.count("\n", 0, m.start()))
    for m in FONT_FACE.finditer(css):
        body = m.group(1)
        line = base_line + css.count("\n", 0, m.start())
        fam = re.search(r"font-family\s*:\s*(['\"]?)([^;'\"]+)\1", body, re.I)
        family = fam.group(2).strip() if fam else "(unnamed)"
        urls = [u.group(2) for u in CSS_URL.finditer(body)]
        bad = [u for u in urls if not u.lower().startswith("data:")]
        if bad:
            report.add("error", "font-not-embedded",
                       "@font-face '%s' loads %s instead of an embedded data: URL. Use a system font stack, "
                       "or embed a subset of a font whose license allows redistribution (e.g. OFL)." % (family, bad[0]),
                       line)
        elif urls:
            fonts.append(family)
        elif re.search(r"local\(", body, re.I):
            report.add("warning", "font-local",
                       "@font-face '%s' uses only local(); it will fall back on machines without that font." % family,
                       line)
    for m in CSS_URL.finditer(css):
        url = m.group(2)
        line = base_line + css.count("\n", 0, m.start())
        if is_network(url):
            report.add("error", "network", "%s loads %s. Use a local asset or remove it." % (where, url), line)
        elif root and (is_relative_file(url) or url.lower().startswith("file:")):
            project_file(report, root, base, url, line)
        elif is_relative_file(url):
            report.add("error", "external-file",
                       "%s refers to %s. For projects, pass the directory to check.py instead of the HTML file." % (where, url), line)


def check_script(report, js, base_line, where):
    hits = set()
    for pattern in JS_NETWORK_PATTERNS:
        for m in pattern.finditer(js):
            url = m.group(1)
            line = base_line + js.count("\n", 0, m.start())
            hits.add(m.start(1))
            report.add("error", "network",
                       "%s requests %s. Hosts block the network; inline the resource or remove the request." % (where, url),
                       line)
    for m in JS_ANY_URL.finditer(js):
        url = m.group(1)
        if m.start(1) in hits or url.startswith(XML_NAMESPACES):
            continue
        report.add("warning", "network-string",
                   "%s contains the URL %s. If the deck loads it, the host will block it." % (where, url),
                   base_line + js.count("\n", 0, m.start()))


def check_html(text, path="deck.html", manifest=None, size=None, root=None):
    """Run every static check on a deck's HTML. Returns a Report."""
    report = Report(path)
    raw_size = size if size is not None else len(text.encode("utf-8"))
    if raw_size > LIMIT_HTML:
        report.add("error", "size", "The deck is %.1f MiB; the limit is 16 MiB. Compress images (long edge <= 2400 px, "
                                    "JPEG/WebP) and remove unused media." % (raw_size / MIB))
    elif raw_size > 12 * MIB:
        report.add("warning", "size", "The deck is %.1f MiB, close to the 16 MiB limit." % (raw_size / MIB))

    scanner = DeckScanner()
    try:
        scanner.feed(text)
        scanner.close()
    except Exception as exc:  # html.parser is lenient; this is a last resort
        report.add("error", "parse", "The HTML could not be parsed: %s" % exc)
        return report

    if root:
        check_project_source(report, text, "index.html")
        # Inspect linked source as well as inline scripts. Never evaluate a deck.
        remaining = max(0, LIMIT_HTML - raw_size)

        def source(url, line):
            nonlocal remaining
            if not is_relative_file(url):
                return None
            file = project_file(report, root, root, url, line)
            if not file:
                return None
            remaining -= file.stat().st_size
            if remaining < 0:
                report.add("error", "size", "HTML and linked source exceed 16 MiB.", line)
                return None
            try:
                body = file.read_text(encoding="utf-8-sig")
            except UnicodeDecodeError:
                report.add("error", "encoding", "%s is not UTF-8." % url, line)
                return None
            check_project_source(report, body, url)
            return file, body

        for i, (_, line, attrs) in enumerate(scanner.scripts):
            linked = source(attrs.get("src") or "", line)
            if linked:
                scanner.scripts[i] = (linked[1], line, attrs)

    scripts_text = "\n".join(s[0] for s in scanner.scripts)
    info = deck_structure(scanner, scripts_text)
    fonts = []

    # Document basics.
    if not scanner.title:
        report.add("warning", "title", "No <title>. Hosts and the package use it as the deck title.")
    elif len(scanner.title) > LIMIT_TITLE:
        report.add("warning", "title", "The <title> is %d characters; packages keep at most 120." % len(scanner.title))
    if not scanner.lang:
        report.add("warning", "lang", "No <html lang=\"...\">. Set it so CJK text uses the right glyphs and the package "
                                      "records the language.")
    if not any(m.get("charset") or (m.get("http-equiv", "").lower() == "content-type") for m, _ in scanner.metas):
        report.add("warning", "charset", "No <meta charset=\"utf-8\">.")

    # Viewport.
    viewport = None
    if not any(m.get("name", "").lower() == "viewport" for m, _ in scanner.metas):
        report.add("warning", "viewport-meta", "No <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">.")
    hv = [(m, line) for m, line in scanner.metas if m.get("name", "").lower() == "hppt-viewport"]
    if len(hv) > 1:
        report.add("warning", "hppt-viewport", "More than one hppt-viewport meta; hosts use the first.", hv[1][1])
    if hv:
        parsed = parse_viewport(hv[0][0].get("content"))
        if not parsed:
            report.add("error", "hppt-viewport", "hppt-viewport must look like content=\"width=1920, height=1080\".", hv[0][1])
        elif not viewport_in_range(*parsed):
            report.add("error", "hppt-viewport", "hppt-viewport %dx%d is outside 320x240 ... 7680x4320." % parsed, hv[0][1])
        else:
            viewport = {"width": parsed[0], "height": parsed[1]}
    if manifest and isinstance(manifest.get("viewport"), dict):
        viewport = manifest["viewport"]
    if viewport and scanner.has_stage and (viewport.get("width"), viewport.get("height")) != (1920, 1080):
        report.add("warning", "hppt-viewport", "The runtime's .hppt-stage is a 1920x1080 canvas, but the declared fixed "
                                               "canvas is %sx%s." % (viewport.get("width"), viewport.get("height")))

    # Protocol and steps.
    if info["protocol"] is None:
        report.add("error", "protocol", "No deck protocol found. Paste assets/hppt-runtime.js unmodified at the end of "
                                        "<body> and wrap each slide in <section class=\"hppt-slide\">, or define "
                                        "window.hppt = { steps, goto } yourself.")
    elif info["protocol"] == "huique":
        report.add("warning", "protocol", "Only window.huique is defined. It still works, but new decks should define "
                                          "window.hppt.")
    if info["runtime"] and not scanner.slides:
        report.add("error", "slides", "The runtime is present but there is no <section class=\"hppt-slide\">.")
    if info["steps"] is not None and info["steps"] > LIMIT_STEPS:
        report.add("error", "steps", "%d steps; the limit is 2000. Merge reveals or split the talk." % info["steps"])
    if info["runtime"] and scanner.slides:
        missing = [str(i + 1) for i, s in enumerate(scanner.slides) if not (s["note"] or "").strip()]
        if missing:
            report.add("warning", "notes", "Page(s) %s have no <aside class=\"hppt-note\"> speaker notes." % ", ".join(missing))
        untitled = [str(i + 1) for i, s in enumerate(scanner.slides) if not slide_title(s)]
        if untitled:
            report.add("warning", "slide-title", "Page(s) %s have no data-title and no h1-h3; the presenter list will "
                                                 "show them blank." % ", ".join(untitled))

    # Runtime integrity.
    for js, line, attrs in scanner.scripts:
        if RUNTIME_MARKER in js and RUNTIME_ASSET.exists():
            expected = RUNTIME_ASSET.read_text(encoding="utf-8").strip()
            if js.strip() != expected:
                report.add("warning", "runtime-modified", "The inlined hppt-runtime.js differs from assets/hppt-runtime.js. "
                                                          "Paste it unmodified unless the change is deliberate.", line)

    # Elements and attributes.
    for tag, attrs, line in scanner.elements:
        if tag in ("iframe", "frame", "frameset", "object", "embed", "applet", "portal"):
            report.add("error", "element", "<%s> is not allowed: hosts block frames and plugins." % tag, line)
        elif tag == "form" and attrs.get("action"):
            report.add("warning", "element", "<form action> cannot submit inside a host.", line)
        elif tag == "base":
            report.add("warning", "element", "<base> is ignored by hosts (base-uri 'none').", line)
        if tag in ("audio", "video") and "autoplay" in attrs and not (tag == "video" and "muted" in attrs):
            report.add("warning", "autoplay", "<%s autoplay> may make sound before step 0. Start playback from goto() "
                                              "for the step that needs it." % tag, line)
        if root and tag == "link" and "stylesheet" in (attrs.get("rel") or "").lower().split():
            linked = source(attrs.get("href") or "", line)
            if linked:
                file, css = linked
                check_css(report, css, 1, str(file.relative_to(root)), fonts, root, file.parent)
        for name, value in attrs.items():
            if name == "style":
                check_css(report, value, line, "A style attribute", fonts, root, root)
                continue
            if name.startswith("on") and value:
                check_script(report, value, line, "An inline %s handler" % name)
                continue
            if name not in LOAD_ATTRS or not value:
                continue
            urls = [value]
            if name == "srcset":
                urls = [part.strip().split(" ")[0] for part in value.split(",") if part.strip()]
            for url in urls:
                if tag in NAV_TAGS and name == "href":
                    if is_network(url):
                        report.add("info", "link", "Link to %s; links do not open inside a host." % url, line)
                    continue
                if not root and tag == "link" and "icon" in (attrs.get("rel") or "").lower() and not is_network(url):
                    continue
                if is_network(url):
                    report.add("error", "network", "<%s %s> loads %s. Use a local asset or remove it." % (tag, name, url), line)
                elif root and (is_relative_file(url) or url.lower().startswith("file:")):
                    project_file(report, root, root, url, line)
                elif is_relative_file(url):
                    report.add("error", "external-file", "<%s %s=\"%s\"> refers to a separate file. For projects, "
                                                         "pass the directory to check.py instead of the HTML file." % (tag, name, url), line)

    for css, line in scanner.styles:
        check_css(report, css, line, "A <style> block", fonts, root, root)
    for js, line, attrs in scanner.scripts:
        if js.strip() and RUNTIME_MARKER not in js:
            check_script(report, js, line, "A script")

    # Behaviour patterns in scripts (runtime excluded: it is known to be correct).
    authored = "\n".join(js for js, _, _ in scanner.scripts if RUNTIME_MARKER not in js)
    offsets = []
    pos = 0
    for js, line, _ in scanner.scripts:
        if RUNTIME_MARKER in js:
            continue
        offsets.append((pos, line))
        pos += len(js) + 1

    def authored_line(offset):
        base = 1
        start = 0
        for o, l in offsets:
            if o <= offset:
                start, base = o, l
        return base + authored.count("\n", start, offset)

    permissions = []
    if re.search(r"permissions['\"]?\s*[:=]\s*\[[^\]]*['\"]microphone['\"]", authored):
        permissions.append("microphone")
    if manifest and isinstance(manifest.get("permissions"), list) and "microphone" in manifest["permissions"]:
        if "microphone" not in permissions:
            permissions.append("microphone")
    for m in re.finditer(r"\bgetUserMedia\s*\(", authored):
        call = authored[m.start():find_call_end(authored, m.start())]
        if "microphone" not in permissions:
            report.add("error", "microphone-undeclared",
                       "getUserMedia is called but \"microphone\" is not declared. Add permissions: ['microphone'] to "
                       "window.hppt (or the manifest); hosts give no audio otherwise.", authored_line(m.start()))
        if re.search(r"\bvideo\s*:\s*(?!false)", call):
            report.add("warning", "camera", "getUserMedia asks for video. Hosts always reject the camera; request "
                                            "{ audio: true } only.", authored_line(m.start()))
    for name in ("setSinkId", "enumerateDevices", "selectAudioOutput"):
        for m in re.finditer(r"\b%s\s*\(" % name, strip_js(authored)):
            report.add("warning", "device-selection", "%s() chooses devices; the host chooses input and output "
                                                       "devices. Remove it." % name, authored_line(m.start()))
    for m in re.finditer(r"\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b", strip_js(authored)):
        report.add("warning", "storage", "%s is not persistent inside a host. The deck must work without it."
                   % m.group(1), authored_line(m.start()))
    code = strip_js(authored)
    advance = re.compile(r"\b(goto|next|advance)\s*\(|\b(current|index|step|slide|page)\w*\s*(\+\+|\+=|\+\s*1\b)", re.I)
    for m in re.finditer(r"\b(setTimeout|setInterval)\s*\(", code):
        call = code[m.start():find_call_end(code, m.start())]
        if advance.search(call):
            report.add("warning", "self-advance", "%s appears to change the step on its own. Decks must only change "
                                                  "step when goto() is called." % m.group(1), authored_line(m.start()))
    for m in re.finditer(r"addEventListener\s*\(\s*['\"](animationend|transitionend|ended)['\"]", authored):
        call = code[m.start():find_call_end(code, m.start())]
        if advance.search(call):
            report.add("warning", "self-advance", "A %s listener appears to change the step." % m.group(1),
                       authored_line(m.start()))
    for m in re.finditer(r"\b(alert|confirm|prompt)\s*\(|\bwindow\.open\s*\(|\b(top|parent)\.location\b", code):
        report.add("warning", "sandbox", "%s does nothing inside a host (dialogs, pop-ups and navigation are blocked)."
                   % m.group(0).rstrip("("), authored_line(m.start()))

    if manifest and isinstance(manifest.get("fonts"), list):
        declared = {str(f.get("family", "")).strip().lower() for f in manifest["fonts"] if isinstance(f, dict)}
        for fam in fonts:
            if fam.lower() not in declared:
                report.add("warning", "font-license", "Embedded font '%s' is not declared in the manifest's fonts." % fam)
    else:
        for fam in sorted(set(fonts)):
            report.add("warning", "font-license", "Embedded font '%s': make sure its license allows redistribution, "
                                                  "and declare it when packing (pack.py --font \"%s:OFL-1.1\")." % (fam, fam))

    media = {
        "audio": bool(re.search(r"<audio\b", text, re.I) or re.search(r"\bnew\s+Audio\s*\(|AudioContext", authored)),
        "video": bool(re.search(r"<video\b", text, re.I)),
    }
    report.summary = {
        "bytes": raw_size,
        "title": scanner.title or "",
        "lang": scanner.lang or "",
        "protocol": info["protocol"],
        "runtime": info["runtime"],
        "steps": info["steps"],
        "pages": info["pages"],
        "outline": info["outline"],
        "viewport": viewport,
        "media": media,
        "permissions": permissions,
        "fonts": sorted(set(fonts)),
    }
    return report


def png_size(data):
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


def check_package(data, path="talk.hppt"):
    """Check a .hppt package given its bytes. Returns a Report."""
    report = Report(path)
    if len(data) > LIMIT_PACKAGE:
        report.add("error", "size", "The package is %.1f MiB; the limit is 24 MiB." % (len(data) / MIB))
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        report.add("error", "zip", "Not a ZIP file, so not a .hppt package.")
        return report
    infos = zf.infolist()
    names = [i.filename for i in infos]
    if not infos or names[0] != "manifest.json":
        report.add("error", "zip", "manifest.json must be the first entry.")
    total = 0
    for i in infos:
        n = i.filename
        if n.startswith("/") or ".." in n.split("/") or "\\" in n or n.endswith("/"):
            report.add("error", "zip", "Unsafe entry name: %s" % n)
        if (i.external_attr >> 16) & 0o170000 == 0o120000:
            report.add("error", "zip", "Symbolic links are not allowed: %s" % n)
        if i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            report.add("error", "zip", "%s uses compression method %d; only Stored and Deflate are allowed."
                       % (n, i.compress_type))
        total += i.file_size
        if i.compress_size and i.file_size / max(1, i.compress_size) > LIMIT_RATIO:
            report.add("error", "zip", "%s has a compression ratio above 100:1." % n)
    if total > LIMIT_UNCOMPRESSED:
        report.add("error", "size", "Uncompressed contents are %.1f MiB; the limit is 24 MiB." % (total / MIB))
    if "manifest.json" not in names:
        report.add("error", "manifest", "manifest.json is missing.")
        return report
    minfo = zf.getinfo("manifest.json")
    if minfo.file_size > LIMIT_MANIFEST:
        report.add("error", "manifest", "manifest.json is larger than 256 KiB.")
        return report
    try:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert isinstance(manifest, dict)
    except Exception:
        report.add("error", "manifest", "manifest.json is not a valid JSON object.")
        return report

    fmt = manifest.get("format")
    if fmt == "hppt-encrypted/1":
        if sorted(names) != ["manifest.json", "payload.bin"]:
            report.add("error", "zip", "An encrypted package holds exactly manifest.json and payload.bin.")
        report.add("info", "encrypted", "Encrypted package: the deck inside cannot be checked without the password.")
        report.summary = {"bytes": len(data), "format": fmt}
        return report
    if fmt != "hppt/1":
        report.add("error", "format", "format is %r; this checker understands hppt/1." % fmt)
        return report
    if len(infos) > 3:
        report.add("error", "zip", "%d entries; hppt/1 allows at most 3." % len(infos))
    for n in names:
        if n not in ALLOWED_ENTRIES:
            report.add("error", "zip", "Entry %s is not allowed in hppt/1 (only manifest.json, index.html, cover.png)." % n)
    if manifest.get("entry") != "index.html":
        report.add("error", "manifest", "entry must be \"index.html\".")
    if manifest.get("protocol") not in (1,):
        report.add("error" if not isinstance(manifest.get("protocol"), int) else "warning", "manifest",
                   "protocol should be 1, found %r." % manifest.get("protocol"))
    title = manifest.get("title")
    if not isinstance(title, str) or not title.strip():
        report.add("error", "manifest", "title is required.")
    elif len(title) > LIMIT_TITLE:
        report.add("error", "manifest", "title is longer than 120 characters.")
    if not manifest.get("lang"):
        report.add("warning", "manifest", "lang is recommended (e.g. \"en\", \"zh-CN\").")
    perms = manifest.get("permissions", [])
    if not isinstance(perms, list) or any(p not in KNOWN_PERMISSIONS for p in perms):
        report.add("warning", "manifest", "permissions only defines \"microphone\" in version 1.")
    vp = manifest.get("viewport")
    if vp is not None:
        if not (isinstance(vp, dict) and isinstance(vp.get("width"), int) and isinstance(vp.get("height"), int)
                and viewport_in_range(vp["width"], vp["height"])):
            report.add("error", "manifest", "viewport must be {\"width\": int, \"height\": int} within 320x240 ... 7680x4320.")
    files = manifest.get("files")
    if not isinstance(files, dict):
        report.add("error", "manifest", "files is required.")
        files = {}
    for n in names:
        if n == "manifest.json":
            continue
        entry = files.get(n)
        if not isinstance(entry, dict):
            report.add("error", "integrity", "%s is not listed in files." % n)
            continue
        content = zf.read(n)
        if entry.get("bytes") != len(content) or entry.get("sha256") != hashlib.sha256(content).hexdigest():
            report.add("error", "integrity", "%s does not match its size or SHA-256: the file is damaged or was modified." % n)
    for n in files:
        if n not in names:
            report.add("error", "integrity", "files lists %s, which is not in the package." % n)
    if "cover.png" in names:
        size = png_size(zf.read("cover.png"))
        if size is None:
            report.add("error", "cover", "cover.png is not a PNG image.")
        elif size != (1280, 720):
            report.add("warning", "cover", "cover.png is %dx%d; 1280x720 is recommended." % size)
    if "index.html" not in names:
        report.add("error", "zip", "index.html is missing.")
        return report

    raw = zf.read("index.html")
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        report.add("error", "encoding", "index.html is not UTF-8.")
        return report
    inner = check_html(html, path + "!index.html", manifest=manifest, size=len(raw))
    for f in inner.findings:
        report.add(f.level, f.code, f.message, f.line)
    s = inner.summary
    for key in ("steps", "pages", "outline"):
        if key in manifest and s.get(key) is not None and manifest[key] != s[key]:
            report.add("warning", "manifest", "Manifest %s (%r) differs from the static count (%r); the run-time value "
                                              "wins." % (key, manifest[key], s[key]))
    if isinstance(manifest.get("steps"), int) and manifest["steps"] > LIMIT_STEPS:
        report.add("error", "steps", "Manifest declares %d steps; the limit is 2000." % manifest["steps"])
    report.summary = dict(s, bytes=len(data), format=fmt, manifest=manifest)
    return report


def check_path(path):
    path = Path(path)
    if path.is_dir():
        root = path.resolve()
        report = Report(root)
        entry = project_file(report, root, root, "index.html", 1)
        if not entry:
            return report
        if entry.stat().st_size > LIMIT_HTML:
            report.add("error", "size", "index.html exceeds 16 MiB.")
            return report
        try:
            return check_html(entry.read_text(encoding="utf-8-sig"), str(entry), root=root)
        except UnicodeDecodeError:
            report.add("error", "encoding", "index.html is not UTF-8.")
            return report
    data = path.read_bytes()
    if data[:2] == b"PK" or path.suffix.lower() == ".hppt":
        return check_package(data, str(path))
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        report = Report(path)
        report.add("error", "encoding", "The file is not UTF-8.")
        return report
    if text.startswith("﻿"):
        text = text[1:]
    return check_html(text, str(path), size=len(data))


def format_report(report):
    s = report.summary
    lines = ["HPPT check: %s" % report.path]
    if s:
        parts = []
        if s.get("steps") is not None:
            parts.append("%s steps" % s["steps"])
        if s.get("pages") is not None:
            parts.append("%s pages" % s["pages"])
        if s.get("protocol"):
            parts.append("window.%s%s" % (s["protocol"], " (runtime)" if s.get("runtime") else ""))
        vp = s.get("viewport")
        parts.append("fixed %sx%s" % (vp["width"], vp["height"]) if vp else "responsive")
        if s.get("bytes") is not None:
            parts.append("%.1f KiB" % (s["bytes"] / 1024))
        lines.append("  " + " | ".join(parts))
    order = {"error": 0, "warning": 1, "info": 2}
    for f in sorted(report.findings, key=lambda f: (order[f.level], f.line or 0)):
        where = " line %d" % f.line if f.line else ""
        lines.append("%-7s [%s]%s: %s" % (f.level.upper(), f.code, where, f.message))
    lines.append("Result: %d error(s), %d warning(s)%s" % (
        report.count("error"), report.count("warning"), "" if report.ok else " - fix the errors before packing"))
    lines.append("Note: this check is static; play every step (#hppt=N) to verify the picture.")
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check a project directory, standalone HTML or hppt/1 package.")
    parser.add_argument("files", nargs="+", help="project directories, .html or hppt/1 files")
    parser.add_argument("--json", action="store_true", help="print a JSON report")
    args = parser.parse_args(argv)
    reports = []
    for name in args.files:
        try:
            reports.append(check_path(name))
        except OSError as exc:
            print("Cannot read %s: %s" % (name, exc), file=sys.stderr)
            return 2
    if args.json:
        out = [r.as_dict() for r in reports]
        print(json.dumps(out[0] if len(out) == 1 else out, ensure_ascii=False, indent=2))
    else:
        print("\n\n".join(format_report(r) for r in reports))
    return 0 if all(r.ok for r in reports) else 1


if __name__ == "__main__":
    sys.exit(main())

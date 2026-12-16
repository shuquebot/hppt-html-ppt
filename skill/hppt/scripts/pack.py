#!/usr/bin/env python3
"""Build an hppt/1 package (.hppt) from a single HTML deck.

Usage:
    python3 pack.py deck.html [-o talk.hppt] [--minutes 12] [--cover cover.png]
                    [--viewport 1920x1080] [--font "Inter:OFL-1.1"] [--force]

Steps: inline local files referenced by the HTML (scripts, stylesheets,
images, media) -> run check.py -> write manifest.json (first entry),
index.html and the optional cover.png -> re-read and verify the result.
Python 3.9+, standard library only.
"""
import argparse
import base64
import datetime
import hashlib
import json
import mimetypes
import os
import re
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check  # noqa: E402

GENERATOR = {"name": "hppt-skill", "version": check.VERSION}
# Package-level problems that --force never overrides.
STRUCTURAL = {"zip", "manifest", "integrity", "format", "cover", "encoding"}
MIME_FALLBACK = {
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
    ".webp": "image/webp", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".wav": "audio/wav",
    ".vtt": "text/vtt", ".js": "text/javascript", ".css": "text/css",
}


def mime_of(path):
    ext = path.suffix.lower()
    return MIME_FALLBACK.get(ext) or mimetypes.guess_type(str(path))[0] or "application/octet-stream"


def local_file(base, ref):
    """Resolve a relative reference to an existing local file, else None."""
    ref = ref.strip()
    if not check.is_relative_file(ref):
        return None
    clean = ref.split("#")[0].split("?")[0]
    try:
        from urllib.parse import unquote
        clean = unquote(clean)
    except Exception:
        pass
    path = (base / clean).resolve()
    return path if path.is_file() else None


def data_url(path):
    return "data:%s;base64,%s" % (mime_of(path), base64.b64encode(path.read_bytes()).decode("ascii"))


def inline_css(css, base, inlined):
    def repl(m):
        quote, ref = m.group(1), m.group(2)
        path = local_file(base, ref)
        if not path:
            return m.group(0)
        inlined.append(str(path))
        return "url(%s%s%s)" % (quote, data_url(path), quote)
    return check.CSS_URL.sub(repl, css)


def inline_local(html, base):
    """Inline files next to the deck. Returns (html, list of inlined paths)."""
    inlined = []

    def script_repl(m):
        attrs = m.group(1) + m.group(4)
        path = local_file(base, m.group(3))
        if not path:
            return m.group(0)
        inlined.append(str(path))
        code = path.read_text(encoding="utf-8").replace("</script", "<\\/script")
        return "<script%s>%s</script>" % (attrs.rstrip(), code if code.endswith("\n") else code + "\n")

    html = re.sub(r"<script\b([^>]*?)\s+src\s*=\s*([\"'])([^\"']+)\2([^>]*)>\s*</script>", script_repl, html, flags=re.I)

    def link_repl(m):
        tag = m.group(0)
        if not re.search(r"rel\s*=\s*[\"']?[^\"'>]*stylesheet", tag, re.I):
            return tag
        href = re.search(r"href\s*=\s*([\"'])([^\"']+)\1", tag, re.I)
        path = local_file(base, href.group(2)) if href else None
        if not path:
            return tag
        inlined.append(str(path))
        css = inline_css(path.read_text(encoding="utf-8"), path.parent, inlined)
        return "<style>%s</style>" % css.replace("</style", "<\\/style")

    html = re.sub(r"<link\b[^>]*>", link_repl, html, flags=re.I)

    def attr_repl(m):
        path = local_file(base, m.group(3))
        if not path:
            return m.group(0)
        inlined.append(str(path))
        return "%s=%s%s%s" % (m.group(1), m.group(2), data_url(path), m.group(2))

    html = re.sub(r"\b(src|poster|href)\s*=\s*([\"'])([^\"']+)\2", lambda m: attr_repl(m)
                  if m.group(1).lower() != "href" or _is_icon_context(html, m.start()) else m.group(0), html)

    def style_repl(m):
        return m.group(1) + inline_css(m.group(2), base, inlined) + m.group(3)

    html = re.sub(r"(<style\b[^>]*>)(.*?)(</style>)", style_repl, html, flags=re.I | re.S)
    html = re.sub(r"(\bstyle\s*=\s*\")([^\"]*)(\")", style_repl, html)
    return html, inlined


def _is_icon_context(html, pos):
    start = html.rfind("<", 0, pos)
    tag = html[start:pos].lower()
    return tag.startswith("<link") and "icon" in tag


def parse_viewport_arg(value):
    m = re.fullmatch(r"\s*(\d+)\s*[x×,]\s*(\d+)\s*", value or "")
    if not m:
        raise argparse.ArgumentTypeError("use WIDTHxHEIGHT, e.g. 1920x1080")
    w, h = int(m.group(1)), int(m.group(2))
    if not check.viewport_in_range(w, h):
        raise argparse.ArgumentTypeError("viewport must be within 320x240 ... 7680x4320")
    return {"width": w, "height": h}


def parse_font_arg(value):
    family, sep, license_id = value.rpartition(":")
    if not sep or not family.strip() or not license_id.strip():
        raise argparse.ArgumentTypeError('use "Family:License", e.g. "Inter:OFL-1.1"')
    return {"family": family.strip(), "license": license_id.strip(), "embedded": True}


def aspect_of(w, h):
    from math import gcd
    g = gcd(w, h)
    return "%d:%d" % (w // g, h // g)


def build_manifest(summary, files, args):
    created = datetime.datetime.now(datetime.timezone.utc)
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch and epoch.isdigit():
        created = datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc)
    title = (args.title or summary.get("title") or Path(args.html).stem).strip()[: check.LIMIT_TITLE]
    manifest = {"format": "hppt/1", "protocol": 1, "title": title}
    lang = args.lang or summary.get("lang")
    if lang:
        manifest["lang"] = lang
    viewport = args.viewport or summary.get("viewport")
    if viewport:
        manifest["aspect"] = aspect_of(viewport["width"], viewport["height"])
    manifest["entry"] = "index.html"
    for key in ("steps", "pages", "outline"):
        if summary.get(key) is not None:
            manifest[key] = summary[key]
    if args.minutes:
        manifest["minutes"] = args.minutes
    manifest["media"] = summary.get("media", {"audio": False, "video": False})
    manifest["permissions"] = summary.get("permissions", [])
    if viewport:
        manifest["viewport"] = viewport
    if args.font:
        manifest["fonts"] = [dict(f, subset=bool(args.subset)) for f in args.font]
    if args.author:
        manifest["author"] = args.author
    manifest["created"] = created.strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest["generator"] = GENERATOR
    manifest["files"] = {
        name: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()} for name, data in files
    }
    return manifest, created


def write_package(out, manifest, files, created):
    stamp = created.timetuple()[:6]
    if stamp[0] < 1980:
        stamp = (1980, 1, 1, 0, 0, 0)
    fd, tmp = tempfile.mkstemp(prefix=".hppt-", suffix=".tmp", dir=str(out.parent))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp, "w") as zf:
            entries = [("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))] + files
            for name, data in entries:
                info = zipfile.ZipInfo(name, date_time=stamp)
                info.compress_type = zipfile.ZIP_STORED if name == "cover.png" else zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                zf.writestr(info, data)
        report = check.check_package(Path(tmp).read_bytes(), str(out))
        structural = [f for f in report.findings if f.level == "error" and f.code in STRUCTURAL]
        if structural:
            raise RuntimeError("the written package failed verification:\n" + check.format_report(report))
        os.replace(tmp, str(out))
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return report


def main(argv=None):
    p = argparse.ArgumentParser(description="Package a single-file HTML deck as an hppt/1 .hppt file.")
    p.add_argument("html", help="the deck (.html)")
    p.add_argument("-o", "--output", help="output path (default: next to the deck, .hppt)")
    p.add_argument("--cover", help="cover image, PNG, 1280x720 recommended")
    p.add_argument("--viewport", type=parse_viewport_arg, help="fixed canvas WIDTHxHEIGHT; omit for a responsive deck")
    p.add_argument("--minutes", type=int, help="suggested talk length in minutes")
    p.add_argument("--font", type=parse_font_arg, action="append", help='embedded font and license, "Family:License"')
    p.add_argument("--subset", action="store_true", help="mark declared fonts as subset")
    p.add_argument("--title", help="override the title from <title>")
    p.add_argument("--lang", help="override the language from <html lang>")
    p.add_argument("--author", help="author name to record in the manifest")
    p.add_argument("--no-inline", action="store_true", help="do not inline local files referenced by the deck")
    p.add_argument("--force", action="store_true", help="package even if the check reports errors")
    args = p.parse_args(argv)

    src = Path(args.html)
    try:
        html = src.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        print("Cannot read %s: %s" % (src, exc), file=sys.stderr)
        return 2
    if html.startswith("﻿"):
        html = html[1:]
    inlined = []
    if not args.no_inline:
        html, inlined = inline_local(html, src.resolve().parent)
    for path in inlined:
        print("Inlined %s" % path)
    data = html.encode("utf-8")

    report = check.check_html(html, str(src), size=len(data))
    if report.findings:
        print(check.format_report(report))
    if not report.ok and not args.force:
        print("\nNot packaged: fix the errors above, or pass --force.", file=sys.stderr)
        return 1

    files = [("index.html", data)]
    if args.cover:
        cover = Path(args.cover).read_bytes()
        if check.png_size(cover) is None:
            print("The cover must be a PNG image.", file=sys.stderr)
            return 1
        files.append(("cover.png", cover))

    manifest, created = build_manifest(report.summary, files, args)
    out = Path(args.output) if args.output else src.with_suffix(".hppt")
    try:
        final = write_package(out, manifest, files, created)
    except RuntimeError as exc:
        print("Not packaged: %s" % exc, file=sys.stderr)
        return 1
    if not report.ok:
        print("Packaged with --force despite errors.", file=sys.stderr)
    size = out.stat().st_size
    parts = ["%.1f KiB" % (size / 1024)]
    if manifest.get("pages") is not None:
        parts.append("%d pages" % manifest["pages"])
    if manifest.get("steps") is not None:
        parts.append("%d steps" % manifest["steps"])
    parts.append("fixed %(width)dx%(height)d" % manifest["viewport"] if "viewport" in manifest else "responsive")
    print("Wrote %s (%s). Open it in an HPPT player, or open the HTML in any browser." % (out, ", ".join(parts)))
    for f in final.findings:
        if f.level == "error":
            print(f.message, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

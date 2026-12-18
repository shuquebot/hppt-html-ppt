#!/usr/bin/env python3
"""Tests for check.py and pack.py. Run: python3 test_scripts.py (stdlib unittest)."""
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check  # noqa: E402
import pack  # noqa: E402

SKILL = HERE.parent
TEMPLATE = SKILL / "assets" / "template.html"
REPO = SKILL.parent.parent  # present only when run inside the HPPT repository
EXAMPLE = REPO / "runtime" / "example.html"
CONFORMANCE = REPO / "conformance" / "expected.json"

RUNTIME = (SKILL / "assets" / "hppt-runtime.js").read_text(encoding="utf-8")


def deck(body, head="", script=""):
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        "<title>T</title>%s</head><body>%s<script>%s</script>%s</body></html>"
        % (head, body, RUNTIME, "<script>%s</script>" % script if script else "")
    )


SLIDE = '<section class="hppt-slide" data-title="A"><h1>A</h1><aside class="hppt-note">n</aside></section>'


def codes(report, level=None):
    return {f.code for f in report.findings if level is None or f.level == level}


def quiet(fn, *args):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = fn(*args)
    return code, out.getvalue() + err.getvalue()


class CheckHtml(unittest.TestCase):
    def test_template_is_clean(self):
        r = check.check_path(TEMPLATE)
        self.assertEqual(r.count("error"), 0, check.format_report(r))
        self.assertEqual(r.count("warning"), 0, check.format_report(r))
        self.assertEqual(r.summary["steps"], 15)
        self.assertEqual(r.summary["pages"], 7)
        self.assertIsNone(r.summary["viewport"])

    def test_step_groups_follow_runtime_rules(self):
        body = ('<section class="hppt-slide"><h2>One</h2><p class="hppt-step">a</p><p class="hppt-step" data-step="x">b</p>'
                '<p class="hppt-step" data-step="x">c</p><aside class="hppt-note">n</aside></section>' + SLIDE)
        r = check.check_html(deck(body))
        self.assertEqual((r.summary["steps"], r.summary["pages"]), (4, 2))
        self.assertEqual(r.summary["outline"], ["One", "A"])

    def test_network_is_an_error(self):
        html = deck(SLIDE, head='<style>body{background:url(https://cdn.example/x.png)}</style>',
                    script="fetch('https://api.example/x')")
        html = html.replace("<h1>A</h1>", '<h1>A</h1><img src="//cdn.example/y.png">')
        r = check.check_html(html)
        nets = [f for f in r.findings if f.code == "network" and f.level == "error"]
        self.assertEqual(len(nets), 3, check.format_report(r))

    def test_svg_namespace_is_not_network(self):
        r = check.check_html(deck(SLIDE, script="document.createElementNS('http://www.w3.org/2000/svg', 'svg')"))
        self.assertNotIn("network", codes(r))
        self.assertNotIn("network-string", codes(r))

    def test_relative_file_is_an_error(self):
        r = check.check_html(deck(SLIDE.replace("<h1>A</h1>", '<h1>A</h1><img src="img/a.png">')))
        self.assertIn("external-file", codes(r, "error"))

    def test_missing_protocol(self):
        r = check.check_html('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>x</title></head>'
                             "<body><p>hi</p></body></html>")
        self.assertIn("protocol", codes(r, "error"))
        self.assertIn("viewport-meta", codes(r, "warning"))

    def test_microphone_must_be_declared(self):
        call = "navigator.mediaDevices.getUserMedia({ audio: true })"
        self.assertIn("microphone-undeclared", codes(check.check_html(deck(SLIDE, script=call)), "error"))
        ok = check.check_html(deck(SLIDE, script="window.hppt.permissions = ['microphone']\n" + call))
        self.assertNotIn("microphone-undeclared", codes(ok))
        self.assertEqual(ok.summary["permissions"], ["microphone"])

    def test_device_selection_and_camera_warn(self):
        js = ("window.hppt.permissions = ['microphone']\nnavigator.mediaDevices.getUserMedia({ audio: true, video: true })\n"
              "navigator.mediaDevices.enumerateDevices()\nnew Audio().setSinkId('x')")
        r = check.check_html(deck(SLIDE, script=js))
        self.assertTrue({"camera", "device-selection"} <= codes(r, "warning"))
        self.assertEqual(r.count("error"), 0)

    def test_font_face_must_be_embedded(self):
        bad = deck(SLIDE, head='<style>@font-face{font-family:X;src:url(x.woff2)}</style>')
        self.assertIn("font-not-embedded", codes(check.check_html(bad), "error"))
        good = deck(SLIDE, head='<style>@font-face{font-family:"X";src:url(data:font/woff2;base64,AAAA)}</style>')
        r = check.check_html(good)
        self.assertNotIn("font-not-embedded", codes(r))
        self.assertIn("font-license", codes(r, "warning"))

    def test_hppt_viewport(self):
        ok = check.check_html(deck(SLIDE, head='<meta name="hppt-viewport" content="width=1280, height=720">'))
        self.assertEqual(ok.summary["viewport"], {"width": 1280, "height": 720})
        self.assertIn("hppt-viewport", codes(check.check_html(
            deck(SLIDE, head='<meta name="hppt-viewport" content="width=100, height=100">')), "error"))
        self.assertIn("hppt-viewport", codes(check.check_html(
            deck(SLIDE, head='<meta name="hppt-viewport" content="1920x1080">')), "error"))

    def test_self_advance_warns(self):
        r = check.check_html(deck(SLIDE, script="setInterval(function () { window.hppt.goto(current + 1) }, 3000)"))
        self.assertIn("self-advance", codes(r, "warning"))

    def test_size_limit(self):
        big = deck(SLIDE)
        r = check.check_html(big, size=check.LIMIT_HTML + 1)
        self.assertIn("size", codes(r, "error"))

    def test_modified_runtime_warns(self):
        r = check.check_html(deck(SLIDE).replace("var W = 1920", "var W = 1280"))
        self.assertIn("runtime-modified", codes(r, "warning"))

    def test_cli_exit_codes_and_json(self):
        code, out = quiet(check.main, [str(TEMPLATE), "--json"])
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(out)["ok"])


class Project(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "talk"
        for name in ("css", "js", "assets/images"):
            (self.root / name).mkdir(parents=True)
        self.image = self.root / "assets/images/cover.webp"
        self.image.write_bytes(b"cover")
        self.css = self.root / "css/theme.css"
        self.css.write_text('.cover { background: url("../assets/images/cover.webp") }', encoding="utf-8")
        self.js = self.root / "js/scenes.js"
        self.js.write_text('window.addEventListener("hppt:step", () => {})', encoding="utf-8")
        self.entry = self.root / "index.html"
        self.entry.write_text(deck(SLIDE + '<img src="assets/images/cover.webp">',
                                   head='<link rel="stylesheet" href="css/theme.css"><script src="js/scenes.js"></script>'),
                              encoding="utf-8")

    def test_directory_allows_local_files_and_preserves_standalone_rules(self):
        code, output = quiet(check.main, [str(self.root), "--json"])
        self.assertEqual(code, 0, output)
        self.assertEqual(json.loads(output)["summary"]["steps"], 1)
        self.assertIn("external-file", codes(check.check_path(self.entry), "error"))

    def test_missing_and_outside_assets(self):
        self.image.unlink()
        self.assertIn("project-file", codes(check.check_path(self.root), "error"))
        self.image.write_bytes(b"cover")
        (self.root.parent / "private.jpg").write_bytes(b"outside")
        self.css.write_text('p {background:url(../../private.jpg)}', encoding="utf-8")
        self.assertIn("project-file", codes(check.check_path(self.root), "error"))

    def test_embedded_media_and_network_in_linked_sources(self):
        self.css.write_text('p {background:url(data:image/png;base64,AAAA)}', encoding="utf-8")
        self.js.write_text('fetch("https://example.org/image")', encoding="utf-8")
        self.assertEqual(codes(check.check_path(self.root), "error"), {"embedded-media", "network"})
        self.css.write_text("", encoding="utf-8")
        self.js.write_text('const clip = "data:video/mp4;base64,AAAA"', encoding="utf-8")
        self.assertIn("embedded-media", codes(check.check_path(self.root), "error"))


class Pack(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def pack(self, *args):
        return quiet(pack.main, [str(a) for a in args])

    def test_template_package(self):
        out = self.tmp / "t.hppt"
        code, log = self.pack(TEMPLATE, "-o", out, "--minutes", "10")
        self.assertEqual(code, 0, log)
        with zipfile.ZipFile(out) as zf:
            self.assertEqual(zf.namelist(), ["manifest.json", "index.html"])
            m = json.loads(zf.read("manifest.json"))
            html = zf.read("index.html")
        self.assertEqual(m["format"], "hppt/1")
        self.assertEqual(m["protocol"], 1)
        self.assertEqual(m["entry"], "index.html")
        self.assertEqual((m["steps"], m["pages"], m["minutes"]), (15, 7, 10))
        self.assertEqual(m["title"], "Deck title")
        self.assertEqual(m["lang"], "en")
        self.assertNotIn("viewport", m)
        self.assertEqual(m["files"]["index.html"], {"bytes": len(html), "sha256": hashlib.sha256(html).hexdigest()})
        self.assertTrue(check.check_path(out).ok)

    def test_cover_viewport_and_fonts(self):
        import struct
        import zlib
        raw = b"".join(b"\x00" + b"\x00\x00\x00" * 1280 for _ in range(720))

        def chunk(t, d):
            return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
        png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1280, 720, 8, 2, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
        cover = self.tmp / "cover.png"
        cover.write_bytes(png)
        out = self.tmp / "c.hppt"
        code, log = self.pack(TEMPLATE, "-o", out, "--cover", cover, "--viewport", "1920x1080",
                              "--font", "Inter:OFL-1.1", "--subset")
        self.assertEqual(code, 0, log)
        with zipfile.ZipFile(out) as zf:
            self.assertEqual(zf.namelist(), ["manifest.json", "index.html", "cover.png"])
            m = json.loads(zf.read("manifest.json"))
        self.assertEqual(m["viewport"], {"width": 1920, "height": 1080})
        self.assertEqual(m["aspect"], "16:9")
        self.assertEqual(m["fonts"], [{"family": "Inter", "license": "OFL-1.1", "embedded": True, "subset": True}])
        self.assertIn("cover.png", m["files"])
        self.assertTrue(check.check_path(out).ok, check.format_report(check.check_path(out)))

    def test_refuses_errors_unless_forced(self):
        src = self.tmp / "bad.html"
        src.write_text(deck(SLIDE, script="fetch('https://api.example/x')"), encoding="utf-8")
        code, _ = self.pack(src, "-o", self.tmp / "bad.hppt")
        self.assertEqual(code, 1)
        self.assertFalse((self.tmp / "bad.hppt").exists())
        code, log = self.pack(src, "-o", self.tmp / "bad.hppt", "--force")
        self.assertEqual(code, 0, log)
        self.assertTrue((self.tmp / "bad.hppt").exists())

    def test_inlines_local_files(self):
        (self.tmp / "hppt-runtime.js").write_text(RUNTIME, encoding="utf-8")
        (self.tmp / "dot.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', encoding="utf-8")
        src = self.tmp / "deck.html"
        src.write_text(deck(SLIDE.replace("<h1>A</h1>", '<h1>A</h1><img src="dot.svg" alt="">')).replace(
            "<script>" + RUNTIME + "</script>", '<script src="hppt-runtime.js"></script>'), encoding="utf-8")
        self.assertIn("external-file", codes(check.check_path(src), "error"))
        code, log = self.pack(src)
        self.assertEqual(code, 0, log)
        with zipfile.ZipFile(self.tmp / "deck.hppt") as zf:
            html = zf.read("index.html").decode("utf-8")
        self.assertIn("data:image/svg+xml;base64,", html)
        self.assertIn(check.RUNTIME_MARKER, html)

    def test_tampered_package_fails(self):
        out = self.tmp / "t.hppt"
        self.pack(TEMPLATE, "-o", out)
        with zipfile.ZipFile(out) as zf:
            entries = [(i.filename, zf.read(i.filename)) for i in zf.infolist()]
        tampered = self.tmp / "tampered.hppt"
        with zipfile.ZipFile(tampered, "w") as zf:
            for name, data in entries:
                zf.writestr(name, data.replace(b"Thank you", b"Thank YOU") if name == "index.html" else data)
        self.assertIn("integrity", codes(check.check_path(tampered), "error"))
        reordered = self.tmp / "reordered.hppt"
        with zipfile.ZipFile(reordered, "w") as zf:
            for name, data in reversed(entries):
                zf.writestr(name, data)
        self.assertIn("zip", codes(check.check_path(reordered), "error"))

    def test_rejects_extra_entries_and_unknown_format(self):
        out = self.tmp / "t.hppt"
        self.pack(TEMPLATE, "-o", out)
        with zipfile.ZipFile(out, "a") as zf:
            zf.writestr("extra.js", "x")
        self.assertIn("zip", codes(check.check_path(out), "error"))
        other = self.tmp / "o.hppt"
        with zipfile.ZipFile(other, "w") as zf:
            zf.writestr("manifest.json", json.dumps({"format": "hppt/2"}))
        self.assertIn("format", codes(check.check_path(other), "error"))


@unittest.skipUnless(EXAMPLE.exists(), "not inside the HPPT repository")
class RepositoryFiles(unittest.TestCase):
    def test_runtime_copy_is_identical(self):
        self.assertEqual((REPO / "runtime" / "hppt-runtime.js").read_bytes(),
                         (SKILL / "assets" / "hppt-runtime.js").read_bytes())

    def test_example_needs_inlining_then_packs_like_the_spec(self):
        r = check.check_path(EXAMPLE)
        self.assertIn("external-file", codes(r, "error"))
        tmp = Path(tempfile.mkdtemp())
        try:
            out = tmp / "example.hppt"
            code, log = quiet(pack.main, [str(EXAMPLE), "-o", str(out)])
            self.assertEqual(code, 0, log)
            with zipfile.ZipFile(out) as zf:
                m = json.loads(zf.read("manifest.json"))
            self.assertEqual((m["steps"], m["pages"]), (6, 3))
            self.assertEqual(m["outline"], ["Why now", "Two shifts", "Thank you"])
        finally:
            shutil.rmtree(tmp)


@unittest.skipUnless(CONFORMANCE.exists(), "conformance suite not present")
class ConformanceLint(unittest.TestCase):
    def test_decks_match_expected_lint(self):
        expected = json.loads(CONFORMANCE.read_text(encoding="utf-8"))
        for d in expected["decks"]:
            with self.subTest(deck=d["id"]):
                r = check.check_path(CONFORMANCE.parent / d["file"])
                level = "error" if r.count("error") else ("warning" if r.count("warning") else "ok")
                self.assertEqual(level, d["lint"], check.format_report(r))
                self.assertTrue(set(d.get("lintCodes", [])) <= codes(r), check.format_report(r))
                if isinstance(d.get("viewport"), dict):
                    self.assertEqual(r.summary["viewport"], d["viewport"])
                if r.summary.get("steps") is not None:
                    self.assertEqual(r.summary["steps"], d["steps"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

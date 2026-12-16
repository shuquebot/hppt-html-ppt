"""Collect license texts for the desktop distribution from pinned local dependencies."""
from pathlib import Path
import json
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "apps/desktop/src-tauri"
TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"]
texts = {}
inventory = []


def cargo(*args):
    return subprocess.check_output(["cargo", *args, "--locked"], cwd=TAURI, encoding="utf-8")


def collect(label, license_name, source, directory, extra=()):
    files = [f for f in directory.iterdir() if f.is_file() and
             re.match(r"^(copying|licen[sc]e|notice|copyright|unlicense)", f.name, re.I)]
    refs = []
    for f in sorted(files + list(extra), key=lambda f: f.name):
        text = f.read_text(encoding="utf-8-sig").strip()
        if text and text not in texts:
            texts[text] = len(texts) + 1
        if text:
            refs.append(str(texts[text]))
    if not refs or not license_name:
        raise ValueError(f"Missing license for {label}")
    inventory.append(f"{label}  ({license_name})  [{', '.join(refs)}]\n  {source}")


def main():
    deps = set()
    for target in TARGETS:
        lines = cargo("tree", "--target", target, "-e", "normal,build", "--prefix", "none",
                      "--format", "{p}").splitlines()
        deps.update(tuple(line.split()[:2]) for line in lines)
    crates = json.loads(cargo("metadata", "--format-version", "1"))["packages"]
    dirs = {p["name"]: Path(p["manifest_path"]).parent for p in crates}
    # Some workspace crates ship the license only at repository level.
    local = ROOT / "scripts/notices"
    for p in sorted(crates, key=lambda p: (p["name"], p["version"])):
        name, version = p["name"], p["version"]
        if not p["source"] or (name, "v" + version) not in deps:
            continue
        extra = []
        if name.startswith("objc2") or name in ("block2", "dispatch2"):
            extra = [local / "objc2.txt"]
        elif name.startswith("webview2-com"):
            extra = [local / "webview2-rs.txt"]
        elif name in ("selectors", "alloc-stdlib", "tauri-plugin"):
            relative = {"selectors": ("cssparser", "LICENSE"), "alloc-stdlib": ("alloc-no-stdlib", "LICENSE"),
                        "tauri-plugin": ("tauri", "LICENSE-MIT")}[name]
            extra = [dirs[relative[0]] / relative[1]]
        collect(f"cargo {name} {version}", p["license"],
                f"https://crates.io/api/v1/crates/{name}/{version}/download",
                Path(p["manifest_path"]).parent, extra)

    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    for path, pkg in sorted(packages.items()):
        if not path.startswith("node_modules/") or pkg.get("link") or pkg.get("dev"):
            continue
        name = pkg.get("name") or path.split("node_modules/")[-1]
        extra = [dirs["tauri-plugin-dialog"] / "LICENSE_MIT"] if name == "@tauri-apps/plugin-dialog" else []
        collect(f"npm {name} {pkg['version']}", pkg.get("license"), pkg["resolved"], ROOT / path, extra)

    header = """HPPT desktop
https://github.com/shuquebot/hppt-html-ppt

This inventory includes build dependencies and both desktop platforms.
Each third-party component retains its own license. Numbers refer to texts below.
The source links identify the exact unmodified crates, including MPL-2.0 components.
"""
    dest = TAURI / "target/HPPT-NOTICES.txt"
    dest.parent.mkdir(exist_ok=True)
    with dest.open("w", encoding="utf-8", newline="\n") as stream:
        stream.write(header + "\n" + (ROOT / "LICENSE").read_text(encoding="utf-8"))
        stream.write("\n" + "\n".join(inventory) + "\n")
        for text, index in texts.items():
            stream.write(f"\n----- [{index}] -----\n{text}\n")
    print(f"Collected {len(inventory)} components and {len(texts)} notices")


if __name__ == "__main__":
    main()

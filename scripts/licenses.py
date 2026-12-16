"""List registry packages and declared licenses across all targets in the lockfiles."""
import csv
import json
from pathlib import Path
import subprocess
import sys


def inventory():
    root = Path(__file__).resolve().parents[1]
    packages = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    for path, item in packages.items():
        if not path.startswith("node_modules/") or item.get("link"):
            continue
        name = item.get("name") or path.split("node_modules/")[-1]
        version = item["version"]
        yield "npm", name, version, item.get("license"), f"https://www.npmjs.com/package/{name}/v/{version}"
    command = ["cargo", "metadata", "--format-version", "1", "--locked"]
    metadata = json.loads(subprocess.check_output(command, cwd=root / "apps/desktop/src-tauri"))
    for crate in metadata["packages"]:
        if crate["source"] is None:
            continue
        name, version = crate["name"], crate["version"]
        yield "cargo", name, version, crate["license"], f"https://crates.io/crates/{name}/{version}"


if __name__ == "__main__":
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["registry", "name", "version", "declared_license", "source"])
    for record in sorted(set(inventory())):
        if not record[3]:
            raise SystemExit(f"Review missing license for {record[1]}")
        writer.writerow(record)

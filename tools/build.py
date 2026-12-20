"""Build the plugin ZIP, portable zipapp and PyInstaller Linux x86-64 collector."""
import argparse
import hashlib
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
PLUGIN = "komari-plugin-patchkit.zip"
COLLECTOR = "patchkit.pyz"
BINARY = "patchkit-linux-amd64"
NOTICES = "THIRD-PARTY-NOTICES.txt"


def freeze():
    with tempfile.TemporaryDirectory(dir=DIST) as temp:
        subprocess.run([
            "docker", "build", "--platform=linux/amd64", "-f", "tools/Dockerfile",
            "--output", "type=local,dest=" + Path(temp).relative_to(ROOT).as_posix(), "."
        ], cwd=ROOT, check=True)
        executable = Path(temp) / BINARY
        header = executable.read_bytes()[:20]
        if header[:6] != b"\x7fELF\x02\x01" or header[18:20] != b"\x3e\x00":
            raise SystemExit("Expected a Linux x86-64 ELF collector")
        executable.chmod(0o755)
        for name in (BINARY, NOTICES):
            (Path(temp) / name).replace(DIST / name)


def archive(folder, name, files):
    base = ROOT / folder
    with zipfile.ZipFile(DIST / name, "w") as out:
        for filename in sorted(files):
            info = zipfile.ZipInfo(filename)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            data = (base / filename).read_text(encoding="utf8").encode("utf8")
            # Stored entries are independent of the builder's zlib version and
            # can be imported by the system Python without optional modules.
            out.writestr(info, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--portable-only", action="store_true", help="Skip PyInstaller and Docker")
    args = parser.parse_args()
    DIST.mkdir(exist_ok=True)
    version = json.loads((ROOT / "plugin/komari-plugin.json").read_text(encoding="utf8"))["version"]
    if f'VERSION = "{version}"' not in (ROOT / "collector/protocol.py").read_text(encoding="utf8"):
        raise SystemExit("collector/plugin version mismatch")
    archive("plugin", PLUGIN, [
        "komari-plugin.json", "script.js", "lib/api.js", "lib/engine.js", "lib/identity.js",
        "lib/protocol.js", "lib/store.js", "pages/index.html", "pages/app.js", "pages/style.css",
    ])
    archive("collector", COLLECTOR, ["__main__.py", "packagekit_backend.py", "normalize.py", "protocol.py"])
    assets = [PLUGIN, COLLECTOR]
    if not args.portable_only:
        freeze()
        assets.extend([BINARY, NOTICES])
    release = {"version": version, "protocol": {"min": 1, "max": 1}, "actions": ["doctor", "scan"],
               "assets": assets}
    (DIST / "release.json").write_bytes((json.dumps(release, indent=2) + "\n").encode())
    lines = []
    for name in assets + ["release.json"]:
        checksum = hashlib.sha256((DIST / name).read_bytes()).hexdigest()
        lines.append(f"{checksum}  {name}\n")
    (DIST / "SHA256SUMS").write_bytes("".join(lines).encode("ascii"))
    print("".join(lines), end="")


if __name__ == "__main__":
    main()

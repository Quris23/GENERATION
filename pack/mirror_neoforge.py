#!/usr/bin/env python3
"""Keeps a copy of NeoForge's files from maven.neoforged.net in the "neoforge" release, for players whose network
reaches that server badly. The launcher asks for a library by its sha1 and for the installer by its file name.

Usage: mirror_neoforge.py <neoforge version>     uploads only what the release does not have yet
"""
import hashlib, io, json, subprocess, sys, tempfile, zipfile
from pathlib import Path

REPO = "Quris23/GENERATION"
RELEASE = "neoforge"
MAVEN = "https://maven.neoforged.net/"


def run(*cmd):
    return subprocess.run(cmd, check=True, capture_output=True).stdout


def fetch(url):
    return run("curl", "-sSfL", "--retry", "5", "--speed-limit", "1000", "--speed-time", "30", url)


def main(version):
    if subprocess.run(["gh", "release", "view", RELEASE, "-R", REPO], capture_output=True).returncode:
        run("gh", "release", "create", RELEASE, "-R", REPO, "--prerelease", "--title", "NeoForge mirror",
            "--notes", "Copies of NeoForge files from maven.neoforged.net, used by the launcher when that server does not answer.")
    have = set(run("gh", "release", "view", RELEASE, "-R", REPO, "--json", "assets", "-q", ".assets[].name").decode().split())

    name = f"neoforge-{version}-installer.jar"
    url = f"{MAVEN}releases/net/neoforged/neoforge/{version}/{name}"
    installer = fetch(url)
    if hashlib.sha1(installer).hexdigest() != fetch(url + ".sha1").decode().strip():
        sys.exit("installer checksum mismatch")
    wanted = {}  # asset name -> artifact
    with zipfile.ZipFile(io.BytesIO(installer)) as z:
        for part in ("install_profile.json", "version.json"):
            for lib in json.loads(z.read(part)).get("libraries", []):
                a = lib.get("downloads", {}).get("artifact") or {}
                if a.get("sha1") and a.get("url", "").startswith(MAVEN):
                    wanted[a["sha1"]] = a

    missing = [n for n in [name, *wanted] if n not in have]
    with tempfile.TemporaryDirectory() as tmp:
        for i, asset in enumerate(missing, 1):
            data = installer if asset == name else fetch(wanted[asset]["url"])
            if asset != name and hashlib.sha1(data).hexdigest() != asset:
                sys.exit(f"checksum mismatch: {wanted[asset]['url']}")
            path = Path(tmp) / asset
            path.write_bytes(data)
            print(f"mirror {i}/{len(missing)} {asset if asset == name else wanted[asset]['path']}", flush=True)
            run("gh", "release", "upload", RELEASE, str(path), "-R", REPO, "--clobber")
    print(f"NeoForge {version}: {len(wanted) + 1} files mirrored ({len(missing)} new)")


if __name__ == "__main__":
    main(sys.argv[1])

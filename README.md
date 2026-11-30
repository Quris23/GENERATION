# The Last New Year — launcher of the GENERATION modpack

Launcher for the GENERATION modpack (NeoForge 1.21.1) for macOS and Windows.

- `launcher/` — the app (Electron): offline nickname, skin, game folder, memory, install / update / play
- `pack/build_pack.py` — turns the modpack instance into `manifest.json` + files for GitHub Releases

Pack files: release `files` (by content hash). Current pack: `manifest.json` in the `pack` release (replaced on every pack update).
NeoForge mirror: release `neoforge`, filled by `pack/mirror_neoforge.py` (run by `publish.sh`).
Launcher builds: `.github/workflows/launcher.yml`, on a `launcher-v*` tag.

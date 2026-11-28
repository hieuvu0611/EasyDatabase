# EasyDatabase

A fast, cross-platform desktop database GUI for **PostgreSQL**, **MySQL**, **MongoDB**, and **Redis** — built with **Tauri**, **React**, and **Rust**.

[Website & Downloads](https://easydatabase.app) · [Releases](https://github.com/hieuvu0611/EasyDatabase/releases) · [Getting Started](guides/getting-started.md) · [Security & Privacy](guides/security-and-privacy.md) · [Contributing](CONTRIBUTING.md)

![EasyDatabase ER Diagram & AI Workspace](https://easydatabase.app/shots/er-ai.png)

## Features

- **Multi-engine connections:** PostgreSQL, MySQL, MongoDB, and Redis with SSH tunneling, TLS/SSL verification, read-only connection mode, and OS keychain secret storage. *(Redis TLS `rediss://` is not supported yet.)*
- **Fast Data Grid & Safe Editing:** Browse large tables and collections with virtualized scrolling, inspect/edit nested cells, stage edits safely, and review generated statements before applying changes.
- **SQL Console & MongoDB Filters:** CodeMirror 6 SQL editor with schema-aware autocompletion and formatting for PostgreSQL/MySQL, plus MongoDB JSON and shell-literal query filters (`ObjectId`, `NumberLong`).
- **Schema Tools & Visual Diff:** Interactive ER diagrams, schema structure inspection, index/FK views, and side-by-side schema/data comparison.
- **Backups, Checkpoints & Exports:** Local and Amazon S3 streaming backups, restore workflows, safety checkpoints, and CSV/JSON/SQL exports.
- **Signed In-App Auto-Updates:** Background update checks with cryptographically verified (minisign) in-app updates on macOS, Windows, and Linux `.AppImage`.
- **Optional AI & Local MCP Server:** Bring your own AI provider or local model, plus a loopback MCP server (`http://127.0.0.1:3456/mcp`) with read-only defaults and granular per-connection permissions.

<details>
<summary>More screenshots</summary>

![Database Explorer & Data Grid](https://easydatabase.app/shots/explorer.png)

![Schema & Data Compare](https://easydatabase.app/shots/compare.png)

</details>

## Install

Download installers directly from **[easydatabase.app](https://easydatabase.app/#download)** or **[GitHub Releases](https://github.com/hieuvu0611/EasyDatabase/releases)**:
`.dmg` (macOS Apple Silicon & Intel), `.msi` / `-setup.exe` (Windows x64), `.deb` / `.AppImage` (Linux x64).

### macOS and Linux (one line)

```bash
curl -fsSL https://easydatabase.app/install | sh
```

The installer detects your OS and CPU architecture, downloads the matching package, and installs it:

| System | Installed as |
|--------|--------------|
| macOS (Apple Silicon / Intel) | `/Applications/EasyDatabase.app` |
| Debian / Ubuntu (`x86_64`) | `.deb` package via `apt-get` (asks for `sudo`) |
| Other Linux (`x86_64`) | `~/.local/bin/easydatabase.AppImage` |

- Pin a specific version (fetched from GitHub Releases):
  ```bash
  curl -fsSL https://easydatabase.app/install | EASYDATABASE_VERSION=v0.1.0 sh
  ```
- On macOS, set `EASYDATABASE_MAC_INSTALL_DIR` to an existing writable directory (for example, `$HOME/Applications`) to install outside `/Applications`. The installer stages the replacement and restores the previous app if the final move fails.
- On Linux with `.AppImage`, run `~/.local/bin/easydatabase.AppImage`. On Ubuntu 22.04, Ubuntu 24.04, or systems without FUSE 2, install `libfuse2` (`libfuse2t64` on Ubuntu 24.04) or run `~/.local/bin/easydatabase.AppImage --appimage-extract-and-run`.

### Windows (PowerShell)

```powershell
irm https://easydatabase.app/install.ps1 | iex
```

- Pin a specific version (fetched from GitHub Releases):
  ```powershell
  $env:EASYDATABASE_VERSION = "v0.1.0"; irm https://easydatabase.app/install.ps1 | iex
  ```
- The PowerShell script ([`scripts/install.ps1`](scripts/install.ps1)) installs the latest x64 `.msi` per-machine and prompts for administrator permission. You can also download `.msi` (per-machine) or `-setup.exe` (per-user, no administrator permission required) from **[easydatabase.app](https://easydatabase.app/#download)** or [Releases](https://github.com/hieuvu0611/EasyDatabase/releases). Avoid installing both `.msi` and `-setup.exe` side by side.

### First launch & signing notes

- **OS code signing:** Release installers are **not OS code-signed or notarized** yet (no Apple Developer ID or Microsoft Authenticode certificate). Browser downloads may show a security prompt on first launch:
  - **macOS (Gatekeeper):** On **macOS 15 Sequoia and newer**, try to open `EasyDatabase.app`, dismiss the dialog, then go to **System Settings -> Privacy & Security -> Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/EasyDatabase.app`). On macOS 14 and earlier, right-click `EasyDatabase.app` -> **Open** also works. Note: the `curl` installer above downloads without setting the browser quarantine attribute.
  - **Windows (SmartScreen):** Click **More info → Run anyway** when opening a downloaded installer for the first time. Windows SmartScreen behavior for the scripted `.msi` install has not been verified.
- **Scripted installers:** The one-line install scripts do not verify checksums or signatures before installing; download only from sources you trust.
- **In-app auto-updates:** Updates fetched inside EasyDatabase **are cryptographically signed and verified** using the embedded minisign public key before installation (on macOS, Windows, and Linux `.AppImage`; `.deb` users upgrade by installing the newer `.deb`).

## Documentation

- [Getting Started](guides/getting-started.md) — connections, querying, MongoDB syntax, and known limitations.
- [Security & Privacy](guides/security-and-privacy.md) — keychain storage, local MCP trust boundaries, AI context controls, and known advisories.
- [Development & Testing](guides/development.md) — local setup, test suites, and live-database tests.
- [Release & Auto-Update Guide](guides/release-and-updates.md) — S3/CloudFront mirror, minisign keys, and maintainer release checklist.
- [Contributing](CONTRIBUTING.md) — contribution workflow and Contributor License Agreement (CLA).

## Build from source

Requirements: [Bun](https://bun.sh), [Node.js](https://nodejs.org/) 24, [Rust](https://rustup.rs) (stable), and the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

On Debian/Ubuntu, install the required system libraries:

```bash
sudo apt-get install -y build-essential curl wget file libwebkit2gtk-4.1-dev \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf libdbus-1-dev pkg-config
```

Clone and run locally:

```bash
git clone https://github.com/hieuvu0611/EasyDatabase.git
cd EasyDatabase
bun install

bun run tauri dev     # run desktop app with hot reload
bun run tauri build   # build production installer in src-tauri/target/release/bundle/
```

Other development commands:

```bash
bun run dev           # frontend only (Vite, port 1420)
bun run typecheck     # tsc --noEmit
bun run lint          # eslint
bun run test:run      # frontend unit tests
cd src-tauri && cargo test
```

> Maintainers cutting a release: see [guides/release-and-updates.md](guides/release-and-updates.md).

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for process details and the CLA.

Licensed under the [GNU AGPL-3.0](LICENSE).

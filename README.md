# EasyDatabase

EasyDatabase is a desktop database GUI built with Tauri, React and Rust. It supports PostgreSQL, MySQL, MongoDB and Redis, with a SQL editor, database explorer, data views, import/export, and optional AI and MCP integrations. Capabilities vary by engine; in particular, Redis TLS (`rediss://`) is not supported yet.

- [Getting started](guides/getting-started.md): connect to a database and work with data.
- [Security and privacy](guides/security-and-privacy.md): credentials, AI data sharing and the local MCP server.
- [Development and testing](guides/development.md): prerequisites, commands and live-database tests.
- [Contributing](CONTRIBUTING.md): contribution process and CLA.

## Install

> These links require access to this repository and a published release. While the repository is private, the unauthenticated one-line installers do not have access; clone with your authorized GitHub account and build from source. If no release exists yet, use the source-build instructions below.

### macOS and Linux (one line)

```bash
curl -fsSL https://raw.githubusercontent.com/hieuvu0611/EasyDatabase/main/scripts/install.sh | sh
```

The script detects your OS and CPU, downloads the matching installer from the latest [GitHub Release](https://github.com/hieuvu0611/EasyDatabase/releases/latest) and installs it:

| System | Installed as |
|--------|--------------|
| macOS (Apple Silicon / Intel) | `/Applications/EasyDatabase.app` |
| Debian / Ubuntu (x86_64) | `.deb` package via `apt-get` (asks for `sudo`) |
| Other Linux (x86_64) | `~/.local/bin/easydatabase.AppImage` |

Pin a version with `curl -fsSL https://raw.githubusercontent.com/hieuvu0611/EasyDatabase/main/scripts/install.sh | EASYDATABASE_VERSION=v0.1.0 sh`. You can read the script first by opening the link in a browser.

On macOS, set `EASYDATABASE_MAC_INSTALL_DIR` to an existing writable directory to install outside `/Applications`. The installer stages the replacement and restores the previous app if the final move fails.

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/hieuvu0611/EasyDatabase/main/scripts/install.ps1 | iex
```

This downloads and installs the latest `.msi` ([`scripts/install.ps1`](scripts/install.ps1)). You can also download the `.msi` yourself from the [Releases page](https://github.com/hieuvu0611/EasyDatabase/releases/latest).

### Manual download

Pick the file for your system from the [Releases page](https://github.com/hieuvu0611/EasyDatabase/releases/latest): `.dmg` (macOS), `.msi` (Windows), `.deb` or `.AppImage` (Linux).

### Unsigned builds

Release builds are **not code-signed or notarized** yet. Downloads through a browser may trigger macOS Gatekeeper or Windows SmartScreen warnings. The scripted installers do not verify checksums or signatures; the macOS script downloads with curl without setting quarantine, so Gatekeeper will not assess the app on first launch. Windows SmartScreen behavior for the scripted install has not been verified. Verify the source and your organization's software policy before running an unsigned build.

## Build from source

Requirements: [Bun](https://bun.sh), [Node.js](https://nodejs.org/) 24, [Rust](https://rustup.rs) (stable) and the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS. On Debian/Ubuntu, install the system packages required by Tauri and this project:

```bash
sudo apt-get install -y build-essential curl wget file libwebkit2gtk-4.1-dev \
  libxdo-dev libssl-dev libappindicator3-dev librsvg2-dev patchelf libdbus-1-dev pkg-config
```

```bash
git clone https://github.com/hieuvu0611/EasyDatabase.git
cd EasyDatabase
bun install

bun run tauri dev     # run with hot reload
bun run tauri build   # production installer, output in src-tauri/target/release/bundle/
```

Other useful commands:

```bash
bun run dev           # frontend only (Vite, port 1420)
bun run typecheck     # tsc --noEmit
bun run lint          # eslint
bun run test:run      # frontend tests
cd src-tauri && cargo test
```

## Publishing a release (maintainers)

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The [Release workflow](.github/workflows/release.yml) is configured to build macOS (Apple Silicon and Intel), Windows and Linux installers and attach them to a draft GitHub Release. Verify the workflow and installers on each platform before publishing the draft. Pushing a matching tag triggers the build; do not push one until the release is approved.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Contributions require agreeing to the CLA described there.

## License

Copyright © 2026 hieuvu0611 (the Maintainer) and EasyDatabase contributors.

EasyDatabase is free software licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). If you run a modified version as a network service, the AGPL requires you to offer its source to that service's users. Contributions are accepted under the [CLA in CONTRIBUTING.md](CONTRIBUTING.md); the Maintainer may also offer the software under separate commercial licenses. Third-party code keeps its own license (for example `src-tauri/vendor/sqlx-postgres`).

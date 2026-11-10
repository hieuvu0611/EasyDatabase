# Development and testing

## Prerequisites

Install [Bun](https://bun.sh), [Node.js](https://nodejs.org/) 24, stable [Rust](https://rustup.rs), and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system. The Linux packages and source-build commands are in the [README](../README.md#build-from-source). On Windows, Tauri requires the Microsoft C++ build tools and WebView2; macOS builds require the relevant Xcode tooling.

```bash
git clone https://github.com/hieuvu0611/EasyDatabase.git
cd EasyDatabase
bun install --frozen-lockfile
bun run tauri dev
```

The development frontend uses port 1420. `bun run dev` starts only Vite and cannot execute native Tauri commands by itself. Stop development servers after testing.

## Checks

```bash
bun run typecheck
bun run lint
bun run test:run
bun run build

cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Most Rust tests run without databases. Some are marked `#[ignore]` because they need a disposable database or external service. The PostgreSQL transfer and write suites can create and drop schemas and extensions: point them only at a disposable instance, never at a database with valuable data.

```bash
cd src-tauri
ED_TRANSFER_TEST_PG_URL='postgres://USER:PASSWORD@HOST:PORT/DATABASE' \
  cargo test transfer_live_tests -- --ignored --test-threads=1
ED_WRITE_TEST_PG_URL='postgres://USER:PASSWORD@HOST:PORT/DATABASE' \
  cargo test write_live_tests -- --ignored --test-threads=1
```

The transfer tests also require the PostgreSQL `ja_JP.utf8` and `vi_VN.utf8` locales and the `hstore` extension. The write tests require `hstore` and `citext`. Use isolated credentials, remove disposable databases and containers after testing, and never put real passwords in commits or test logs.

## Release builds

`bun run tauri build` creates a local bundle under `src-tauri/target/release/bundle/`. The tag-triggered [release workflow](../.github/workflows/release.yml) is intended to produce platform installers in a draft release; test each artifact and its installer before publishing the draft. Creating or pushing a `v*` tag triggers the build. Publishing the draft and changing repository visibility are separate owner decisions.

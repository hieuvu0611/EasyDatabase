# Release & Auto-Update Guide

This document explains how EasyDatabase builds multi-platform releases, mirrors installers to S3/CloudFront (`downloads.easydatabase.app`), and serves signed in-app updates via Tauri v2's updater plugin.

## Architecture overview

1. **GitHub Actions (`.github/workflows/release.yml`)** triggers on tags matching `v*`.
2. **`verify-version`** verifies that the tag (without the leading `v`) matches `version` in:
   - `package.json`
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml`
3. **`release`** builds signed installers and updater bundles for 4 targets:
   - `darwin-aarch64` (macOS Apple Silicon)
   - `darwin-x86_64` (macOS Intel)
   - `linux-x86_64` (Linux x64 `.deb` + `.AppImage`)
   - `windows-x86_64` (Windows x64 `.msi` + `-setup.exe`)
4. **`publish-downloads-manifest`** (when S3 variables are set):
   - Writes `s3://$DOWNLOADS_BUCKET/latest.json` for the `easydatabase.app` website.
   - Writes `s3://$DOWNLOADS_BUCKET/releases/updater-latest.json` for the in-app Tauri updater.
   - Publishes `s3://$DOWNLOADS_BUCKET/releases/install.sh` and `s3://$DOWNLOADS_BUCKET/releases/install.ps1` pre-configured with `DOWNLOADS_BASE_URL`.

> Updater files live under `releases/$TAG/updater/<platform>/` and `releases/updater-latest.json` so they match the existing IAM permissions in `webeasydatabase/infra/downloads.yaml` (`s3:PutObject` on `releases/*` and `latest.json`) and prevent `darwin-aarch64` and `darwin-x86_64` `.app.tar.gz` filenames from colliding.

---

## One-time setup (when activating S3 & Auto-Update)

### 1. Deploy the S3 + CloudFront downloads stack

Deploy `infra/downloads.yaml` from the `webeasydatabase` repository and attach a custom domain such as `downloads.easydatabase.app` (ACM certificate in `us-east-1` + CNAME/ALIAS record on `easydatabase.app`) to the CloudFront distribution.

Ensure CloudFront allows unauthenticated `GET`/`HEAD` requests to `/latest.json` and `/releases/*`.

### 2. Generate the Tauri updater signing keypair (minisign)

Run once on a trusted machine:

```bash
bun run tauri signer generate -w ~/.tauri/easydatabase.key
```

This creates:
- **Private key** (`~/.tauri/easydatabase.key`): keep secret, never commit to Git.
- **Public key** (printed in terminal and saved as `.pub`): safe to embed in builds.

### 3. Configure GitHub repository Variables & Secrets

In **GitHub -> EasyDatabase -> Settings -> Secrets and variables -> Actions**:

**Variables**
- `DOWNLOADS_BUCKET`: `BucketName` output from `downloads.yaml`
- `DOWNLOADS_ROLE_ARN`: `UploadRoleArn` output from `downloads.yaml`
- `DOWNLOADS_REGION`: AWS region of the bucket (e.g. `ap-southeast-1`)
- `DOWNLOADS_BASE_URL`: `https://downloads.easydatabase.app` (no trailing slash)
- `TAURI_UPDATER_PUBKEY`: the minisign public key string from step 2

**Secrets**
- `TAURI_SIGNING_PRIVATE_KEY`: contents of `~/.tauri/easydatabase.key`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: password used when generating the key (leave unset or empty if no password was set)

---

## Cutting a release & testing auto-update end-to-end

1. Bump `version` identically in:
   - `package.json`
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml`
2. Merge to `main`, then create and push the tag:
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```
3. Verify the `Release` GitHub Actions workflow passes on all 4 platforms and check:
   - `https://downloads.easydatabase.app/latest.json`
   - `https://downloads.easydatabase.app/releases/updater-latest.json`
4. **Publish the Draft GitHub Release:** Open the draft on GitHub Releases, verify the attached platform installers, and publish it. Pushing a tag updates `downloads.easydatabase.app/latest.json` and `updater-latest.json` immediately, whereas GitHub Releases stays a draft until published. Pinned version installs (`EASYDATABASE_VERSION=vX.Y.Z`) and the GitHub Releases page require the release to be published.
5. To test in-app auto-update end-to-end:
   - Install `v0.1.0` from `downloads.easydatabase.app`.
   - Bump to `0.1.1` and push tag `v0.1.1`.
   - Open `v0.1.0`: confirm the update notification appears in the status bar, download `v0.1.1`, click **Install & Restart**, and verify the app restarts into `v0.1.1` without being blocked by the exit confirmation dialog.

---

## Known platform notes

- **macOS & Windows OS code signing**: Builds are currently signed with the Tauri updater minisign key (for tamper-proof auto-updates), **not** with Apple Developer ID / Windows Authenticode certificates yet. First-time browser downloads may trigger Gatekeeper or SmartScreen prompts until OS certificates are added.
- **Linux**: In-app auto-update works for `.AppImage` builds. Users who install via `.deb` must upgrade by installing the newer `.deb` package (`updateLinuxDebHint` is shown if in-app install cannot replace a system package).

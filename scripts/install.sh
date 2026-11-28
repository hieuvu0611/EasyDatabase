#!/usr/bin/env sh
# Install EasyDatabase on macOS and Linux.
#   curl -fsSL https://easydatabase.app/install | sh
# Set EASYDATABASE_VERSION=v0.1.0 to pin a version.
set -eu

REPO="hieuvu0611/EasyDatabase"
API="https://api.github.com/repos/$REPO/releases"
VERSION="${EASYDATABASE_VERSION:-latest}"
EASYDATABASE_DOWNLOADS_BASE_URL="${EASYDATABASE_DOWNLOADS_BASE_URL:-}"

fail() { echo "error: $*" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || fail "curl is required"

if [ "$VERSION" = "latest" ] && [ -n "$EASYDATABASE_DOWNLOADS_BASE_URL" ]; then
  RELEASE_URL="${EASYDATABASE_DOWNLOADS_BASE_URL%/}/latest.json"
elif [ "$VERSION" = "latest" ]; then
  RELEASE_URL="$API/latest"
else
  RELEASE_URL="$API/tags/$VERSION"
fi

OS="$(uname -s)"
ARCH="$(uname -m)"
INSTALL_DIR=""

case "$OS" in
  Darwin)
    INSTALL_DIR="${EASYDATABASE_MAC_INSTALL_DIR:-/Applications}"
    [ -d "$INSTALL_DIR" ] || fail "macOS installation directory does not exist: $INSTALL_DIR (create it first, e.g. mkdir -p \"\$HOME/Applications\")"
    [ -w "$INSTALL_DIR" ] || fail "macOS installation directory is not writable: $INSTALL_DIR (run: mkdir -p \"\$HOME/Applications\" && export EASYDATABASE_MAC_INSTALL_DIR=\"\$HOME/Applications\" before retrying)"
    case "$ARCH" in
      arm64) PATTERN='aarch64\.dmg$' ;;
      x86_64) PATTERN='x64\.dmg$' ;;
      *) fail "unsupported macOS architecture: $ARCH" ;;
    esac ;;
  Linux)
    case "$ARCH" in
      x86_64) ;;
      *) fail "unsupported Linux architecture: $ARCH (only x86_64 is published)" ;;
    esac
    if command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then PATTERN='amd64\.deb$'; else PATTERN='amd64\.AppImage$'; fi ;;
  *) fail "unsupported OS: $OS (on Windows PowerShell, run: irm https://easydatabase.app/install.ps1 | iex)" ;;
esac

echo "Looking up release ($VERSION)..."
URL="$(curl -fsSL "$RELEASE_URL" \
  | grep -o '"browser_download_url": *"[^"]*"' \
  | sed 's/.*"\(https[^"]*\)"/\1/' \
  | grep -E "$PATTERN" | head -n 1)" || true
[ -n "$URL" ] || fail "no matching installer found for $OS/$ARCH in release '$VERSION'"

TMP="$(mktemp -d)"
MOUNT=""
INSTALL_STAGE=""
KEEP_STAGE=false
cleanup() {
  if [ -n "$MOUNT" ]; then hdiutil detach -quiet "$MOUNT" || true; fi
  if [ -n "$INSTALL_STAGE" ] && [ "$KEEP_STAGE" = false ]; then rm -rf "$INSTALL_STAGE"; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
FILE="$TMP/$(basename "$URL")"
echo "Downloading $URL"
curl -fL --progress-bar -o "$FILE" "$URL"

case "$FILE" in
  *.dmg)
    MOUNT="$TMP/mnt"
    mkdir -p "$MOUNT"
    hdiutil attach -nobrowse -quiet -mountpoint "$MOUNT" "$FILE" || { MOUNT=""; fail "could not mount installer"; }
    APP="$(find "$MOUNT" -maxdepth 1 -name '*.app' | head -n 1)"
    [ -n "$APP" ] || fail "no .app found in dmg"
    INSTALL_STAGE="$(mktemp -d "$INSTALL_DIR/.easydatabase-install.XXXXXX")"
    DEST="$INSTALL_DIR/$(basename "$APP")"
    cp -R "$APP" "$INSTALL_STAGE/new.app"
    if [ -e "$DEST" ] || [ -L "$DEST" ]; then mv "$DEST" "$INSTALL_STAGE/previous.app"; fi
    if ! mv "$INSTALL_STAGE/new.app" "$DEST"; then
      if [ -e "$INSTALL_STAGE/previous.app" ] || [ -L "$INSTALL_STAGE/previous.app" ]; then
        if ! mv "$INSTALL_STAGE/previous.app" "$DEST"; then
          KEEP_STAGE=true
          fail "install failed; the previous app remains at $INSTALL_STAGE/previous.app"
        fi
      fi
      fail "could not install the new app; the previous app was restored"
    fi
    echo "Installed to $DEST" ;;
  *.deb)
    command -v apt-get >/dev/null 2>&1 || fail "apt-get is required to install the Debian package"
    chmod 755 "$TMP"
    chmod 644 "$FILE"
    if [ "$(id -u)" -eq 0 ]; then
      apt-get install -y "$FILE"
    else
      command -v sudo >/dev/null 2>&1 || fail "sudo is required to install the Debian package"
      sudo apt-get install -y "$FILE"
    fi
    echo "Installed. Launch EasyDatabase from your app menu." ;;
  *.AppImage)
    DEST="${HOME}/.local/bin"
    mkdir -p "$DEST"
    cp "$FILE" "$DEST/easydatabase.AppImage"
    chmod +x "$DEST/easydatabase.AppImage"
    echo "Installed to $DEST/easydatabase.AppImage"
    echo "Run it with: $DEST/easydatabase.AppImage" ;;
esac

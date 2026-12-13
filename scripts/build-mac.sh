#!/usr/bin/env bash
# Builds the universal macOS bundle (.dmg and .app.tar.gz) from a source export.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: scripts/build-mac.sh must run on macOS." >&2
  exit 1
fi

if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

if ! xcode-select -p >/dev/null 2>&1; then
  echo "Error: Xcode Command Line Tools are missing. Run: xcode-select --install" >&2
  exit 1
fi

for cmd in node npm cargo rustup; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: '$cmd' is not installed or not in PATH." >&2
    exit 1
  fi
done

VERSION="$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json','utf8')).version")"
echo "Building HORMACHUELOS ${VERSION} (universal-apple-darwin)..."

rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci

# A fixed signing identity keeps the users' Accessibility and Screen Recording
# permissions across updates; an ad hoc signature changes with every build.
# scripts/make-mac-signing-identity.sh makes it once.
SIGNING_NAME="HORMACHUELOS Signing"
SIGNING="-"
if security find-identity -p codesigning | grep -q "\"$SIGNING_NAME\""; then
  SIGNING="$SIGNING_NAME"
  echo "Signing with \"$SIGNING_NAME\"."
else
  echo "Warning: \"$SIGNING_NAME\" is not in the keychain, so this build is signed ad hoc" >&2
  echo "and users must turn Accessibility and Screen Recording on again after updating." >&2
  echo "Run scripts/make-mac-signing-identity.sh once to fix that." >&2
fi

npx tauri build \
  --target universal-apple-darwin \
  --bundles dmg,app \
  --config "{\"bundle\":{\"createUpdaterArtifacts\":false,\"macOS\":{\"signingIdentity\":\"$SIGNING\"}}}"

BUNDLE_ROOT="src-tauri/target/universal-apple-darwin/release/bundle"
DMG_SRC="$(find "$BUNDLE_ROOT/dmg" -maxdepth 1 -name '*.dmg' -print -quit)"
APP_DIR="$BUNDLE_ROOT/macos/HORMACHUELOS.app"

if [[ -z "$DMG_SRC" || ! -f "$DMG_SRC" ]]; then
  echo "Error: no .dmg found under $BUNDLE_ROOT/dmg" >&2
  exit 1
fi
if [[ ! -d "$APP_DIR" ]]; then
  echo "Error: HORMACHUELOS.app not found under $BUNDLE_ROOT/macos" >&2
  exit 1
fi

OUT_DIR="$ROOT_DIR/release-mac"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

DMG_OUT="$OUT_DIR/HORMACHUELOS_${VERSION}_universal.dmg"
TAR_OUT="$OUT_DIR/HORMACHUELOS_${VERSION}_universal.app.tar.gz"

cp "$DMG_SRC" "$DMG_OUT"
COPYFILE_DISABLE=1 tar -czf "$TAR_OUT" -C "$BUNDLE_ROOT/macos" "HORMACHUELOS.app"

echo ""
echo "Done. Copy release-mac/ back to Windows and publish with publish-mac.ps1 -LocalDir:"
ls -lh "$DMG_OUT" "$TAR_OUT"

#!/bin/bash
# Build a native .app around a web app's files with a WKWebView window (no Electron, no downloads).
# Needs the Xcode Command Line Tools (xcode-select --install) for swiftc.
#   packaging/build-webview-app.sh <web dir with index.html> <App Name> <bundle.id> [version] [icon] [out-dir]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="${1:?usage: build-webview-app.sh <web-dir> <App Name> <bundle.id> [version] [icon] [out-dir]}"
NAME="${2:?app name}"
BUNDLE_ID="${3:?bundle id}"
VERSION="${4:-1.0.0}"
ICON="${5:-}"
OUT="${6:-build}"
[ -f "$WEB/index.html" ] || { echo "error: $WEB/index.html not found (build the web app first?)" >&2; exit 1; }
mkdir -p "$OUT"
echo "• Compiling the native window (swiftc)"
xcrun swiftc -O -target "$(uname -m)-apple-macos12.0" -framework Cocoa -framework WebKit "$HERE/webview/main.swift" -o "$OUT/.webview-shell"
"$HERE/make-app-bundle.sh" "$OUT/.webview-shell" "$NAME" "$BUNDLE_ID" "$VERSION" "$ICON" "$OUT"
rm -f "$OUT/.webview-shell"
mkdir -p "$OUT/$NAME.app/Contents/Resources/web"
cp -R "$WEB"/. "$OUT/$NAME.app/Contents/Resources/web/"
echo "✓ $OUT/$NAME.app (web files from $WEB)"

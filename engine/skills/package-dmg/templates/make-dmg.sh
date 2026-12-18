#!/bin/bash
# Make a drag-to-install .dmg from a macOS .app bundle.
#   packaging/make-dmg.sh <path/to/App.app> [volume name] [version] [output dir]
# Uses create-dmg (brew install create-dmg) for a styled window when it is installed and PLAIN_DMG is unset;
# otherwise plain hdiutil, which every Mac has. Set SIGN_IDENTITY="Developer ID Application: …" to sign for
# distribution (default: ad-hoc signing, fine for your own Macs).
set -euo pipefail
APP="${1:?usage: make-dmg.sh <App.app> [name] [version] [out-dir]}"
NAME="${2:-$(basename "$APP" .app)}"
VERSION="${3:-1.0.0}"
OUT="${4:-dist}"
[ -d "$APP" ] || { echo "error: no app bundle at $APP" >&2; exit 1; }
mkdir -p "$OUT"
BASE="$OUT/$(echo "$NAME" | tr ' ' '-')-$VERSION"
# never overwrite an earlier build: a rebuild of the same version becomes -build2, -build3, …
DMG="$BASE.dmg"
N=2
while [ -e "$DMG" ]; do DMG="$BASE-build$N.dmg"; N=$((N + 1)); done

echo "• Signing $(basename "$APP") (${SIGN_IDENTITY:-ad-hoc})"
if [ -n "${SIGN_IDENTITY:-}" ]; then
  codesign --force --deep --options runtime --timestamp --sign "$SIGN_IDENTITY" "$APP"
else
  codesign --force --deep --sign - "$APP"
fi

if command -v create-dmg >/dev/null 2>&1 && [ -z "${PLAIN_DMG:-}" ]; then
  echo "• Building a styled DMG with create-dmg"
  create-dmg --volname "$NAME" --window-size 560 380 --icon-size 112 \
    --icon "$(basename "$APP")" 150 180 --hide-extension "$(basename "$APP")" \
    --app-drop-link 410 180 --no-internet-enable "$DMG" "$APP"
else
  echo "• Building the DMG with hdiutil"
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
  cp -R "$APP" "$STAGE/"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "$NAME" -srcfolder "$STAGE" -ov -format UDZO -imagekey zlib-level=9 "$DMG" >/dev/null
fi
[ -n "${SIGN_IDENTITY:-}" ] && codesign --force --sign "$SIGN_IDENTITY" "$DMG"
echo "✓ $DMG ($(du -h "$DMG" | cut -f1))"
if [ -n "${SIGN_IDENTITY:-}" ] && [ -n "${NOTARY_PROFILE:-}" ]; then
  echo "• Notarizing (keychain profile $NOTARY_PROFILE)"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$DMG"
fi

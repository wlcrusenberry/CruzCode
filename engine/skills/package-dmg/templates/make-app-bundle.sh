#!/bin/bash
# Wrap an executable (a compiled binary, or a script) into a double-clickable macOS .app bundle.
#   packaging/make-app-bundle.sh <executable> <App Name> <bundle.id> [version] [icon.icns|icon.png] [out-dir]
set -euo pipefail
EXE="${1:?usage: make-app-bundle.sh <executable> <App Name> <bundle.id> [version] [icon] [out-dir]}"
NAME="${2:?app name}"
BUNDLE_ID="${3:?bundle id, e.g. com.example.myapp}"
VERSION="${4:-1.0.0}"
ICON="${5:-}"
OUT="${6:-build}"
APP="$OUT/$NAME.app"
EXE_NAME="$(echo "$NAME" | tr -cd '[:alnum:]')"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$EXE" "$APP/Contents/MacOS/$EXE_NAME"
chmod +x "$APP/Contents/MacOS/$EXE_NAME"
ICON_KEY=""
if [ -n "$ICON" ] && [ -f "$ICON" ]; then
  case "$ICON" in
    *.icns) cp "$ICON" "$APP/Contents/Resources/AppIcon.icns" ;;
    *) "$(dirname "$0")/make-icns.sh" "$ICON" "$APP/Contents/Resources/AppIcon.icns" ;;
  esac
  ICON_KEY="<key>CFBundleIconFile</key><string>AppIcon</string>"
fi
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>$EXE_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  $ICON_KEY
</dict></plist>
PLIST
echo "✓ $APP"

---
name: package-dmg
description: Package a project as an installable macOS app and .dmg (also .zip, .pkg, .app). Use whenever the user asks to package, bundle, ship, make an installer, or create a DMG.
---
# Packaging an app as a macOS .dmg

Goal: a working `packaging/build-dmg.sh` in the project that produces `dist/<Name>-<version>.dmg` (never overwriting an
earlier one: a rebuild of the same version is saved as `-build2`, `-build3`, …), then run it
and fix any errors until the DMG exists. Templates are in this skill's `templates/` folder (path above): copy
them into the project's `packaging/` folder rather than rewriting them.

If the project has no `packaging/` folder yet, the Cruz-Vibe app's **Package as DMG** button (or you, by copying
templates) creates it. If it already has `packaging/build-dmg.sh`, read it, then run it.

## 1. Identify the project type, then pick the route
| Project | Route |
|---|---|
| Static web app (index.html, no build) | `build-webview-app.sh <dir> …` → `make-dmg.sh` (native WKWebView shell, no downloads) |
| Web app with a build (Vite/React/Vue/Svelte) | `npm run build` → `build-webview-app.sh dist …` → `make-dmg.sh` (or Electron, below, if it needs Node APIs) |
| Electron app | `npx electron-builder --mac dmg zip` with `templates/electron/electron-builder.yml` |
| Tauri app | `npx tauri build --bundles dmg` (DMG lands in `src-tauri/target/release/bundle/dmg/`) |
| Python GUI (Tk, PyQt, PySide) | `pip install pyinstaller && pyinstaller --windowed --name "<Name>" main.py` → `dist/<Name>.app` → `make-dmg.sh` |
| SwiftPM / Swift executable | `swift build -c release` → `make-app-bundle.sh .build/release/<exe> …` → `make-dmg.sh` |
| Xcode project | `xcodebuild -scheme <S> -configuration Release -derivedDataPath build` → find the .app → `make-dmg.sh` |
| Go / Rust / Node CLI tool | build the binary; for a CLI prefer a `.pkg` (`pkgbuild --root <dir with usr/local/bin/tool> --identifier <id> --version <v> dist/<name>.pkg`) or a `.zip`; wrap with `make-app-bundle.sh` only if it has a GUI |
| Already have an .app | `make-dmg.sh path/to/App.app` |

## 2. The template scripts
- `make-dmg.sh <App.app> [name] [version] [out-dir]`: signs (ad-hoc, or `SIGN_IDENTITY`), builds the DMG with an Applications
  shortcut (styled with `create-dmg` when installed, else `hdiutil`), notarizes when `SIGN_IDENTITY` and `NOTARY_PROFILE` are set.
- `make-app-bundle.sh <executable> <Name> <bundle.id> [version] [icon] [out-dir]`: wraps any executable as `<Name>.app` with an Info.plist.
- `build-webview-app.sh <web-dir> <Name> <bundle.id> [version] [icon] [out-dir]`: native window around web files
  (needs `webview/main.swift` next to it and Xcode Command Line Tools).
- `make-icns.sh <icon.png|icon.svg> <out.icns>`: app icon from a 1024×1024 PNG or an SVG.
- `electron/main.cjs` and `electron/electron-builder.yml`: Electron route (`npm i -D electron electron-builder`).

## 3. Write packaging/build-dmg.sh
One script the user can rerun: `set -euo pipefail`, `cd "$(dirname "$0")/.."`, variables `APP_NAME`, `BUNDLE_ID`
(reverse-DNS, e.g. `com.yourname.app`), `VERSION` (from package.json/pyproject when there is one), the build
step, then `make-dmg.sh`. Make it executable (`chmod +x`). Add `build/` and `dist/` to .gitignore.

## 4. Run it and verify
Run `packaging/build-dmg.sh`. Read errors and fix them. Then check: `ls -lh dist/*.dmg`, and
`hdiutil attach -nobrowse -readonly dist/<file>.dmg` → the .app and Applications link are there →
`hdiutil detach <mount point>`. Optionally open the built .app once to confirm it launches.

## 5. Tell the user
Where the DMG is; that ad-hoc signed apps open on other Macs with right-click → Open the first time; and that
distribution to others needs an Apple Developer ID: `SIGN_IDENTITY="Developer ID Application: Name (TEAMID)"` and
`NOTARY_PROFILE` from `xcrun notarytool store-credentials`. Mention `brew install create-dmg` for a styled window.

## Other formats
- `.zip` of an app: `ditto -c -k --keepParent "build/<Name>.app" "dist/<Name>-<v>.zip"` (keeps signatures).
- `.pkg` installer for an .app: `pkgbuild --install-location /Applications --component "build/<Name>.app" dist/<Name>.pkg`.
- `.tar.gz` for CLIs: `tar -czf dist/<name>-<v>-macos-$(uname -m).tar.gz -C <bin dir> <binary>`.

---
name: package-windows
description: Package a project as a Windows installer (.exe setup, or a .zip). Use whenever the user asks on Windows to package, bundle, ship, or make an installer or setup.exe.
---
# Packaging an app for Windows

Goal: a working `packaging/build-installer.ps1` in the project that produces `dist\<Name>-<version>-setup.exe` (or a
`.zip` when no installer tool is available), never overwriting an earlier one (a rebuild of the same version gets
`-build2`, `-build3`, …). Run it with:

    powershell -NoProfile -ExecutionPolicy Bypass -File packaging\build-installer.ps1

and fix every error until the installer exists. Templates are in this skill's `templates/` folder: copy them into the
project's `packaging/` folder rather than rewriting them. The Cruz-Vibe app's **Package as App** button writes them for you.

## 1. Identify the project type, then pick the route
| Project | Route |
|---|---|
| Static web app, or a web app with a build (Vite/React/Vue/Svelte) | `npm run build` → Electron + electron-builder `--win nsis zip` (config in `packaging/electron/electron-builder.yml`) |
| Electron app | `npx electron-builder --win nsis zip` |
| Tauri app | `npx tauri build --bundles nsis` (setup.exe in `src-tauri\target\release\bundle\nsis\`) |
| Python GUI (Tk, PyQt, PySide) | `pip install pyinstaller` → `pyinstaller --noconfirm --windowed --name "<Name>" main.py` → `dist\<Name>\` → Inno Setup (`make-installer.iss`) or a .zip |
| Go / Rust / Node CLI tool | build the .exe → a .zip (a command-line tool needs no installer) |
| Swift / Xcode / an existing .app | macOS only: tell the user it has to be packaged on a Mac |

## 2. The template scripts
- `make-installer.ps1 -AppDir <folder> -Name <n> -Version <v> -Exe <main.exe> [-OutDir dist]`: builds a setup.exe with
  Inno Setup (`ISCC.exe`, from https://jrsoftware.org/isdl.php or `winget install JRSoftware.InnoSetup`) when it is
  installed, otherwise a .zip of the folder. Per-user install (no admin prompt), Start menu shortcut, uninstaller.
- `make-installer.iss`: the Inno Setup script it fills in.

## 3. Verify
- The setup.exe exists, starts with the bytes `MZ`, and is a reasonable size. For a zip: `Expand-Archive` it to a temp
  folder and check the .exe is inside.
- Optionally install silently into a temp folder and start the app:
  `Start-Process dist\<file>-setup.exe -ArgumentList '/VERYSILENT','/CURRENTUSER','/DIR=%TEMP%\cruz-test' -Wait`
  (Inno Setup), then run the .exe and confirm it stays up for a few seconds.

## 4. Signing
Unsigned installers make Windows SmartScreen warn ("More info → Run anyway"). To sign, set `SIGNTOOL_CMD` to a
command that signs `%1` (signtool with a certificate, or a cloud signing service); the scripts run it on the
installer when it is set.

## Rules
- Never delete or overwrite an earlier installer in dist\.
- Use PowerShell (the scripts are .ps1). Paths use backslashes; quote every path, because user folders contain spaces.
- If a tool is missing (Node, Python, Inno Setup), say exactly what to install; fall back to the .zip rather than stopping.

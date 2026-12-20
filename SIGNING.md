# Signing and updates

`node scripts/release.mjs` builds both installers. Everything below is optional: without it you get an
ad-hoc-signed Mac app, an unsigned Windows installer and no update feed.

## Updates

Cruz-Vibe updates itself from a feed you host. Only bundles signed with your update key are installed: the
public key is built into the app (`src-tauri/tauri.conf.json` → `plugins.updater.pubkey`).

1. The key pair is in `~/.cruz-release/updater.key` (private, never commit it) and `updater.key.pub`.
   Back up the private key: without it, installed copies of Cruz-Vibe can't be updated.
   To make a new one: `npx tauri signer generate -w ~/.cruz-release/updater.key`, then put the contents of
   `updater.key.pub` in `tauri.conf.json`. Copies built with the old key won't accept updates signed with the new one.
   A password-protected key: set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
2. Each release writes `dist/updates/<version>/` (the signed bundles) and `dist/updates/latest.json`.
3. Upload the whole `dist/updates` folder to any web server, S3 bucket or similar, keeping its layout.
   (Links in `latest.json` are relative to it.)
   The app reads the feed through its own local engine, so http addresses work too (a server on your
   network): what keeps updates safe is the signature check, which every download must pass. Prefer
   https for a feed on the internet.
4. In Cruz-Vibe: **Settings → About → Update feed**, enter the address of `latest.json`. Cruz-Vibe checks 20 seconds
   after it starts and every 6 hours after that. You can also use **Check for Updates…** in the menu.
   It asks before it installs.

## macOS: Developer ID and notarization

Without this, every Mac except the one that built Cruz-Vibe blocks it on first launch (*"Cruz-Vibe" Not Opened*), and
people have to allow it in System Settings → Privacy & Security. With it, Cruz-Vibe opens like any app.

One-time setup (needs an [Apple Developer](https://developer.apple.com/programs/) membership, $99/year):

1. In Xcode → Settings → Accounts, add your Apple ID, then **Manage Certificates… → + → Developer ID
   Application**. The certificate goes into your login keychain.
2. Make an app-specific password at [account.apple.com](https://account.apple.com) → Sign-In and Security, and
   save it for notarization (your Team ID is under Membership on developer.apple.com):

```bash
xcrun notarytool store-credentials cruz-notary --apple-id "you@example.com" --team-id "TEAMID"
```

That's all: `node scripts/release.mjs` finds the certificate and the `cruz-notary` profile by itself, signs,
notarizes, staples the ticket to the app and the DMG, and fails the release if Gatekeeper would still refuse it.

Other ways to give the same details (they take precedence):

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"   # a specific certificate
export CRUZ_NOTARY_PROFILE="my-profile"                                          # another notarytool profile
export APPLE_ID="you@example.com" APPLE_PASSWORD="app-specific-password" APPLE_TEAM_ID="TEAMID"   # or
export APPLE_API_ISSUER="…" APPLE_API_KEY="KEYID" APPLE_API_KEY_PATH="/path/AuthKey_KEYID.p8"
```

## Windows: Authenticode

Set `CRUZ_WIN_SIGN_COMMAND` to a command that signs the file `%1` in place. From a Mac, osslsigncode
(`brew install osslsigncode`) works with a .pfx certificate:

```bash
export CRUZ_WIN_SIGN_COMMAND='osslsigncode sign -pkcs12 /path/cert.pfx -pass "$PFX_PASSWORD" -n Cruz-Vibe -t http://timestamp.digicert.com -in %1 -out %1.signed && mv %1.signed %1'
```

Cloud signing services (Azure Trusted Signing, SignPath, a hardware token through jsign) work the same way:
any command that signs `%1`. Without it, Windows SmartScreen warns on first run ("More info → Run anyway").

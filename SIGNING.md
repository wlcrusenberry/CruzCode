# Signing and updates

`node scripts/release.mjs` builds both installers. Everything below is optional: without it you get an
ad-hoc-signed Mac app, an unsigned Windows installer and no update feed.

## Updates

Cruz updates itself from a feed you host. Only bundles signed with your update key are installed: the
public key is built into the app (`src-tauri/tauri.conf.json` → `plugins.updater.pubkey`).

1. The key pair is in `~/.cruz-release/updater.key` (private, never commit it) and `updater.key.pub`.
   Back up the private key: without it, installed copies of Cruz can't be updated.
   To make a new one: `npx tauri signer generate -w ~/.cruz-release/updater.key`, then put the contents of
   `updater.key.pub` in `tauri.conf.json`. Copies built with the old key won't accept updates signed with the new one.
   A password-protected key: set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
2. Each release writes `dist/updates/<version>/` (the signed bundles) and `dist/updates/latest.json`.
3. Upload the whole `dist/updates` folder to any web server, S3 bucket or similar, keeping its layout.
   (Links in `latest.json` are relative to it.)
   The app reads the feed through its own local engine, so http addresses work too (a server on your
   network): what keeps updates safe is the signature check, which every download must pass. Prefer
   https for a feed on the internet.
4. In Cruz: **Settings → About → Update feed**, enter the address of `latest.json`. Cruz checks 20 seconds
   after it starts and every 6 hours after that. You can also use **Check for Updates…** in the menu.
   It asks before it installs.

## macOS: Developer ID and notarization

You need an Apple Developer account and a "Developer ID Application" certificate in your keychain.

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
# notarize with an app-specific password…
export APPLE_ID="you@example.com" APPLE_PASSWORD="app-specific-password" APPLE_TEAM_ID="TEAMID"
# …or with an App Store Connect API key
export APPLE_API_ISSUER="…" APPLE_API_KEY="KEYID" APPLE_API_KEY_PATH="/path/AuthKey_KEYID.p8"
node scripts/release.mjs
```

The release checks the result with `spctl`. Without `APPLE_SIGNING_IDENTITY` the app is ad-hoc signed, and on
other Macs people right-click → Open the first time.

## Windows: Authenticode

Set `CRUZ_WIN_SIGN_COMMAND` to a command that signs the file `%1` in place. From a Mac, osslsigncode
(`brew install osslsigncode`) works with a .pfx certificate:

```bash
export CRUZ_WIN_SIGN_COMMAND='osslsigncode sign -pkcs12 /path/cert.pfx -pass "$PFX_PASSWORD" -n Cruz -t http://timestamp.digicert.com -in %1 -out %1.signed && mv %1.signed %1'
```

Cloud signing services (Azure Trusted Signing, SignPath, a hardware token through jsign) work the same way:
any command that signs `%1`. Without it, Windows SmartScreen warns on first run ("More info → Run anyway").

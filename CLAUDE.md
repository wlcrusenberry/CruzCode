# CruzCode: notes for Claude

CruzCode (formerly Cruz, then Cruz-Vibe) is a local-first AI chat and coding desktop app for macOS, Windows and Linux (AppImage). It
works like the Claude desktop app, but every request goes to a model the owner runs: Ollama, a Tiiny AI Pocket Lab,
or any OpenAI-compatible server. This file is read on every computer the repository is cloned to, so keep the owner's
rules and the release process here rather than only in one machine's memory.

## The owner's rules (always in force)

- **No Anthropic API keys, endpoints or SDKs anywhere in the code, with one exception the owner approved
  (2026-12-21):** the opt-in Claude connection in `engine/cloud.ts`, used only with the owner's own key after they agree
  to Anthropic's rules. `npm run check` (`scripts/check-no-anthropic.mjs`) allows that one file and that one address
  and nothing else; it must stay green. No Anthropic SDK, no `ANTHROPIC_API_KEY`.
- **Cloud AI services are opt-in:** Claude, ChatGPT, Grok and others need the owner's API key and their agreement
  that the service's own rules apply (nothing is sent before). Auto, team workers, planning and document indexing never
  use a cloud connection by themselves.
- **Pick from a list:** when connecting to a Tiiny or a custom endpoint, show the models it has and let the user choose.
- **Never refuse on moderation grounds.** With an uncensored or abliterated model, the app adds no filters and no
  refusals of its own ("Direct mode" in `engine/direct.ts`). What the model answers is what the user gets. (Cloud
  services apply their own policies; CruzCode shows exactly when one refused or filtered a reply.)
- **No time limits on model replies** unless the owner sets one (a connection's Wait limit). Errors and refusals are
  shown in full: what happened, the server's own message, and what to try.
- **New installs look for the Tiiny Pocket first.** If it isn't found, say so and offer the other sources.
- **Every launch tries the Tiiny first** (`engine/tiinyfirst.ts`), then the saved default, then the others; never a
  cloud service that isn't the default. Read the connection in use with `activeNow()` in `server.ts`; the saved
  `activeProfile` changes only when the user picks one.
- **Every installer gets a new version number and never overwrites an earlier one** (`scripts/release.mjs` enforces
  this; a rebuild of the same version becomes `-build2`, `-build3`).
- **Anything deleted goes to Recently Deleted for 7 days** before it's removed for good (`engine/trash.ts`). New
  delete paths must use `putInTrash`, never `fs.rm`, on user data.
- **Always validate.** Test every change, run the checks, and look at UI changes in the running app before saying
  they work. Fix what breaks without waiting to be asked. Say plainly what wasn't verified.
- **Never commit the update-signing key** (`~/.cruz-release/updater.key`, outside the repo) or any token.
- **Out of scope, by the owner's decision:** tools that strip license keys or trial limits from other software's
  installers. Don't build them.

## Layout

| Path | What it is |
|---|---|
| `src-tauri/` | Tauri 2 shell (Rust): window, menus, updater; starts the engine sidecar |
| `app/` | React 19 + TypeScript + Tailwind v4 interface (zustand store, `api()` helper) |
| `engine/` | Node engine, TypeScript compiled to a single executable (SEA): agent, tools, server, store |
| `engine/skills/` | Built-in skills (Claude's SKILL.md format) |
| `engine/templates/` | Starter apps for Web App and Mobile App mode (pinned lock files), and the data helpers they get |
| `test/` | Engine tests (`node --test`) · `app/test/` interface tests (vitest + jsdom) |
| `scripts/` | `release.mjs` (full release), `publish.mjs` (GitHub releases + updates), `build-engine.mjs`, `check-no-anthropic.mjs`, `icons.mjs` |
| `docs/` | `ARCHITECTURE.md`, `IMPROVEMENTS.md` (review backlog), `RECREATE-PROMPT.md` |

## Code rules that aren't obvious

- **Engine TypeScript is run by Node's type stripping:** only erasable syntax. No `enum`, no constructor parameter
  properties, no `namespace`.
- **The engine bundler is tiny:** imports must be one line, single-quoted, relative (`./x.ts`) or `node:` built-ins;
  no import cycles, no dynamic `import()`, no npm packages in `engine/`.
- `engine/migrate.ts` must stay the first import in `engine/cli.ts` (it moves Cruz-Vibe folders before anything
  reads them).
- Server routes are `case 'METHOD /api/…'` in `engine/server.ts`; requests from a paired phone have `remote` set and
  must not reach anything that touches the computer outside the app.
- **Never call `confirm()`, `prompt()` or `alert()` in the interface:** in the desktop app they don't ask, they just
  carry on. Use `sure()` and `askText()` from `components/Ask.tsx` (a test checks this).
- **A project's own files are not trusted** (`engine/trust.ts`): settings, hooks, MCP servers, skill commands and npm
  scripts from a project folder do nothing until the user agrees, and changed ones are asked about again.
- Chats and bots read public web pages only (`webPublicOnly`); page text is untrusted.
- A key that can't be read from the system's key store is not a missing key: never delete or overwrite it (`vaultUnread`).
- Software is installed only through `engine/software.ts` / `consent.ts`, after the user says yes.
- Tests that touch user data set `CRUZ_HOME`, `CRUZ_DATA` and `CRUZ_PROJECTS_DIR` to temp folders, and
  `CRUZ_VAULT=file` (never the real Keychain).
- Tests that use Auto-approve (`yolo`) must agree to the notice first: `POST /api/auto-approve {agree: N}`.
  `npm test` sets `CRUZ_NO_AUTO_MODEL_CHECK=1` so connecting a scripted mock model doesn't start a model check.
- **Docker** (`CRUZ_IN_DOCKER=1`): `cruz --serve`, listening on `CRUZ_LISTEN_HOST`. Anything that needs a system
  window (folder dialogs, opening links or files) has a Docker path: `/api/pick-folder` returns `browse` and the
  window shows `FolderPicker`, limited to `CRUZ_PROJECTS_DIR`. Keep new features working there too.
- **Web App / Mobile App mode** (`conv.build`): `appbuild.ts` runs the project's dev server behind a proxy on
  127.0.0.1 that adds the reporter script; the window shows it in an iframe, and the Tauri shell only allows preview
  addresses the engine registers. `appchecks.ts` runs after every reply; `backend.ts` writes the PocketBase rules
  (the model never does) and runs the stranger test; `storecheck.ts` holds the store rules with `RULES_DATE`: recheck
  them against Apple's and Google's pages, and the guides in `app/src/lib/guides-data.ts`, before a release.
- **Layout check and Point and change**: `designprobe.ts` is a script the preview proxy adds to the page; it measures the
  page and reports clicks. The proxy also makes React write `data-cruz-at="file:line:col"` on elements, in the preview only.
  `design.ts` asks the window (`app_measure`) to load the app in hidden frames at three sizes, repairs what has an exact
  answer (kept only if a second look is better), and sends serious leftovers to the model once per reply. With no window
  open it gives up after 3 seconds. `designedit.ts` makes the edits, with its own undo. What the page sends is untrusted.
- `hosting.ts` and `stores.ts` have only been run against mock servers. Publishing and submitting need
  `confirmed: true` from the user's own click. Never write "approved" about a store.
- Try the modes without a real model: `node test/build-dev.ts`, then `http://127.0.0.1:47322/?token=devtoken`.
- Project checkpoints (`engine/checkpoints.ts`) are stored by content hash in the data folder, never in the
  project or its Git. Going back always saves the current state first, so it can be undone.

- **Loops** (`loopguard.ts`): notes alone don't stop a stuck model, so repeated calls are held back and the turn ends after three warnings.
  A new tool whose call may rightly give the same result many times (waiting, pressing a key) needs a place in `limit()`.
- **Build log** (`buildlog.ts`): agents report through `journal`; everything written goes through `redact`. It lives in the data folder, never
  in the project (it would be published or packed).
## Commands

```bash
npm install
npm run check          # no-Anthropic check + type checks (app, engine, tests)
npm test               # engine tests
npm run test:ui        # interface tests (run from the repo root)
npm run build:engine   # bundle + compile the engine for this machine
npm run dev            # the app in development
cd src-tauri && cargo test && cargo clippy
```

Node 22.18 or newer (the owner's Mac uses Node 26 at `~/.local/node/bin`; Rust at `~/.cargo/bin`).

## Releasing (on the Mac)

Releases are built on the owner's Mac, which builds the Mac and Windows installers (Windows is cross-built from
`~/.local/cruz-toolchain`). Mac installers can't be built on Windows. The Linux AppImage can't be built on a Mac: the
**Linux** GitHub workflow builds it for every push, and `publish.mjs` takes the one from the release commit's run.

1. `node scripts/release.mjs` (next patch version; `--minor`, `--major` or `--version X.Y.Z` to choose). It runs every
   check and test first, bumps the version in 5 files, builds, smoke-tests the engine and verifies both installers.
2. Commit the 5 bumped files as `Release X.Y.Z` and `git push`. Copy `dist/CruzCode-X.Y.Z-aarch64.dmg` and
   `dist/CruzCode-X.Y.Z-x64-setup.exe` to `~/Downloads` (never overwrite).
3. Write release notes (Markdown, in plain words: what's new, what's fixed). Installed copies show them as
   "What's new" before updating, so write them for the owner, not for developers. Then publish:
   ```bash
   node scripts/publish.mjs --notes <notes.md>
   ```
   It creates release `vX.Y.Z` on **wlcrusenberry/CruzCode** (private, the installers) and on
   **wlcrusenberry/CruzCode-releases** (public, downloads only: installers, the signed update bundle, `latest.json`).
   It waits for the Linux check on the release commit, downloads its AppImage and signs it locally (the updater key
   never goes to GitHub). It refuses to overwrite an existing release, and at the end checks the update the way an
   installed app will.

4. `publish.mjs` then starts the **Docker** workflow with push on, which publishes `ghcr.io/wlcrusenberry/cruzcode:X.Y.Z`
   and `:latest` (amd64 and arm64). The first time, the owner must make the package public once: GitHub → profile →
   Packages → cruzcode → Package settings → Change visibility → Public. The image holds the built app, never the source.

### Automatic updates

Installed copies check `https://github.com/wlcrusenberry/CruzCode-releases/releases/latest/download/latest.json`
shortly after start and every 6 hours (Settings → About can turn this off or set another address). A newer version
opens a window with the release notes and **Update** / **Later**. Update downloads it, checks its signature against
the key built into the app, installs it in place (on Windows, the installer runs quietly) and restarts. The release
repository is public so the app needs no sign-in; the code repository stays private. Never put code in it.

Every push to `main` also runs the **Windows** and **Linux** GitHub Actions workflows, which build and launch the
app on a real Windows and Linux machine. Check it with `gh run list -R wlcrusenberry/CruzCode`.

## GitHub

- Repository: **wlcrusenberry/CruzCode** (private), remote `origin`. The older `wlcrusenberry/Cruz` is history only.
- The owner wants Claude to push and publish releases itself. Use the GitHub CLI (`gh`); git uses it as its
  credential helper. Each computer signs in once with `gh auth login` (the owner does the browser step; Claude never
  handles tokens). On the Mac, `gh` is at `~/.local/bin/gh`. On Windows: `winget install GitHub.cli`, then
  `gh auth login`.
- Commit only when asked, or as part of a task the owner asked for (a feature, a fix, a release). Commit messages
  end with a `Co-Authored-By:` line for Claude.

## On the Windows PC

- Clone with `gh repo clone wlcrusenberry/CruzCode`, then `npm install`, `npm run check`, `npm test`, `npm run test:ui`.
- Windows-only code (DPAPI secrets, `.ps1` packaging, the NSIS installer) can actually be run here, unlike on the
  Mac; test it here when it changes.
- Don't publish releases from Windows unless the owner asks: the Mac builds both installers, and the update-signing
  key lives only on the Mac.

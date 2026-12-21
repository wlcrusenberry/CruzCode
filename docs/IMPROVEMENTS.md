# Cruz-Vibe: code review and improvement plan

*Reviewed 2026-12-20, at version 0.0.2 (commit a7355c5). The review covers all ~29,000 lines in 180 files: engine, interface,
desktop shell, build, release, CI, tests and docs. Each area was read in full, and the most important findings were checked
against the code by hand.*

## The short version

Cruz-Vibe already does a great deal, and does most of it well:
- a real coding agent with repairs for small models;
- three kinds of model server, with Auto routing that learns;
- artifacts with offline previews;
- Git and GitHub;
- phone access;
- a 7-day Recently Deleted for everything;
- a gated, versioned release for Mac and Windows.

The tests pass (125 engine, 46 interface), and the rule against Anthropic code is enforced on every build.

The weak points fall into five groups:

1. **Trust and security.** The app was built for "me, on my own Mac". Opening a project you downloaded, or pairing a phone, widens that, and parts of the code don't yet treat those as untrusted:
   - a cloned project can start programs on its own;
   - permission rules can be bypassed;
   - a symlink can reach files outside a project;
   - a paired phone can reach nearly every function.
2. **Data safety holes.** Recently Deleted covers deletions but not overwrites. A few write paths skip it, and one race lets AI deletions slip past the guard.
3. **Speed with long chats.** Every streamed word redraws and re-parses the whole conversation. Pictures are saved inside the chat file, which is rewritten every 3 seconds while a reply streams.
4. **Windows was never run.** CI fails at the icons step next. The app quits silently if the engine crashes, and there's no window while it starts.
5. **Structure.** `server.ts` is one 2,100-line function, and `Settings.tsx` is 958 lines. Many interface actions fail silently.

> **Done (2026-12-21):** S2, S3, S4 (paths, preview sandbox), S6, S7, S8, S10, S12 (Keychain line breaks), S13, S15,
> D1, D5, D6, D7, B1, B2, B3, B5, U1, U2, U3, W1, W8. Each has a test in `test/hardening.test.ts`,
> `app/test/drafts-escape.test.tsx` or the Rust tests in `main.rs`.

The fixes are listed below, most important first. Each one names the file and line, what goes wrong, and what to do.
Effort: **S** = under an hour, **M** = a few hours, **L** = a day or more.

---

## 1. Fix first: security (16 items)

| # | Problem | Where | Fix | Effort |
|---|---|---|---|---|
| S1 | **A cloned project can run programs as soon as you chat in it.** In Code mode the project's `.mcp.json` and `.cruz/settings*.json` are merged with no trust step. The project can start any MCP server command, add hooks that run on every message, pre-approve every shell command (`"allow": ["Bash"]`), point `systemPromptFile` at any file (e.g. `~/.ssh/id_rsa`, which then goes to the model), and in the CLI switch on `permissionMode: "yolo"`. Path: clone a repo, open it in Code mode, send anything. | `config.ts:261-285`, `server.ts:504`, `cli.ts:193-208` | Add a **trusted folders** list in the global config, keyed by real path plus a hash of those three files. Until a folder is trusted, ignore its MCP servers, hooks, allow rules, permission mode and system prompt. Show the exact commands once and ask; ask again whenever the files change. Deny rules can always apply. | M |
| S2 | **Permission rules can be bypassed.** The rule matcher splits a command only on `&&`, `\|\|` and `;`. With `Bash(npm test:*)` allowed, `npm test \| sh`, `npm test & rm -rf ~`, `npm test $(…)` and a command with a newline are all approved. | `permissions.ts:91-92` | Never let a rule match a command containing a backtick, `$(`, `<(`, `>(`, a newline, a single `&` or a redirect to a file. Split on `\|` as well, and require every part to match. | S |
| S3 | **"Safe" commands that are not safe run without asking, even in Plan mode.** Each of these runs a program or writes a file: `rg --pre=sh`, `sort --compress-program=…` or `-o`, `git grep -O<cmd>`, `uniq in out`, `tree -o file`, `find -fls file`. | `permissions.ts:16-33` | Switch to an allow-list of flags per command. At minimum add `SAFE_SUB` entries blocking those flags. | S |
| S4 | **Symlinks escape the project.** `inside()` compares paths as text and never resolves links. If a project contains `s -> ~/.ssh`, then `/p/<token>/<conv>/s/id_ed25519` and `/api/fs/read?path=s/id_ed25519` both return your SSH key. `/p/` responses have `Access-Control-Allow-Origin: *` and no CSP, so the project's own preview page can read the key and send it out. acceptEdits also edits through symlinks. | `server.ts:1042-1047, 1213-1228`; `permissions.ts:116-120` | `realpath` both the root and the target (or its nearest existing parent) before comparing. On `/p/`, send `CSP: sandbox allow-scripts allow-forms` and `nosniff`, and drop `ACAO: *`. | S |
| S5 | **A paired phone can reach almost everything.** Only 5 routes are blocked (`server.ts:1203`). A phone, or anyone who sniffs its cookie on plain Wi-Fi, can still: open any file or app on the Mac (`/api/open`); write files anywhere (`/api/write-project` with an absolute folder); point a chat at `/` and read any file; switch the default permission mode to Full auto; change the update feed; send a saved key to any address (S6); take the Mac's GitHub CLI token; delete GitHub repositories; and install updates. | `server.ts:1203` | Turn this into an **allow-list**. Give every route a `remote: 'allow' \| 'deny'` flag, defaulting to deny. Phones get chat, send, stop, answer, state, events, conversations (without folder or permission changes) and uploads. Make Tailscale-only the default, or warn clearly on plain Wi-Fi. | M |
| S6 | **Connect can send your saved API key to any address.** When the key field shows `••••`, the saved key for profile `name` is reused with whatever `url` is posted. | `server.ts:1527-1535` | Reuse the saved key only when the type and the normalized base URL match the saved profile. Otherwise require the key again. | S |
| S7 | **A git command can be injected through `remote`.** `pull`, `push` and `remote-remove` put `b.remote` into git's arguments unchecked. `{"remote":"--upload-pack=touch /tmp/x"}` runs a command. | `git.ts:266, 274-276, 295` | Validate remote names with `^[\w.-]+$` (remote-add already does this) and branches with `safeRef`. Put `--` before positional arguments, including in `clone`. | S |
| S8 | **The app window can be steered to an outside site.** Navigation is allowed if the address *starts with* the engine's text address. `http://127.0.0.1:47317@evil.example/` passes, and loads a remote page in the Cruz-Vibe window with no address bar. `data:` pages are also allowed. | `src-tauri/src/main.rs:211-226` | Parse the URL and compare scheme, host and port exactly. Drop `data:` for top-level navigation. | S |
| S9 | **Artifacts and Markdown can reach the internet** despite the "no network" promise. HTML and React previews can `fetch` anywhere. Markdown loads `![](https://…)` images from model output, which can serve as a tracking pixel via prompt injection. `tauri.conf.json` has `csp: null`. | `Panel.tsx:302`, `app/preview/runtime.ts`, `Markdown.tsx:24-48` | Inject a CSP into srcDoc and `preview.html`: `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:`. Add an "Allow network" toggle per artifact. In Markdown, show remote images as click-to-load. | S |
| S10 | **WebSearch is auto-approved**, so a prompt-injected model can leak secrets inside search queries. `@path` memory imports can also pull any file (e.g. `@~/.aws/credentials`) into the prompt. | `permissions.ts:132`, `tools/web.ts:99`, `context.ts:38` | Treat WebSearch like WebFetch: ask once per session, or allow it by rule. Limit `@` imports to the project and `~/.cruz-vibe`. | S |
| S11 | **MCP tools are trusted when they claim to be read-only.** `readOnlyHint` decides both auto-approval and parallel running; the MCP spec says hints are untrusted. | `mcp.ts`, `permissions.ts` | Auto-allow an MCP tool only when the user has allowed that server or tool. | S |
| S12 | **Secrets stored in plain text, plus Keychain command injection.** Custom `headers` (often `Authorization: Bearer …`) and MCP `env` are kept in plain text and returned unmasked by `GET /api/config`, including to phones. `vaultSet` writes commands to `security -i` without escaping newlines, so a newline in a profile name starts a new Keychain command. | `config.ts:34, 46, 243-253`, `vault.ts:44` | Reject control characters in profile names and secrets. Vault-store header values that look like auth and mask them in GET responses. | S |
| S13 | **The GitHub token is visible to git hooks.** `CRUZ_GH_TOKEN` is in the environment of push, pull and fetch, so a repo's `pre-push` hook (which a Full-auto AI can write) can read it. | `git.ts:29-33` | Pass `-c core.hooksPath=/dev/null` when a token is in use, or hand the token over through a one-time pipe or temp file. | S |
| S14 | **Uploaded files are served on the app's own origin with the uploader's chosen type.** An uploaded `.html` served as `text/html` runs script on `127.0.0.1:<port>`. | `server.ts:1344-1352` | Derive the type from a server-side allow-list, and serve non-images as `attachment` with `nosniff` and `CSP: sandbox`. Add `frame-ancestors 'none'` to the UI CSP. | S |
| S15 | **Build scripts can be injected through an app name.** Names from `package.json` keep newlines, so `X\nrm -rf ~` becomes a live line of `build-dmg.sh` / `build-installer.ps1`. Values also go into YAML unquoted. | `packaging.ts:148-183`, `packaging-win.ts:16, 103` | Strip control characters from name, bundle id and version, and YAML-quote them. | S |
| S16 | **Smaller security items:** <br>• `CRUZ_ENGINE` runs any command, even in release builds (`main.rs:54-58`). Allow it in debug builds only. <br>• `disable-library-validation` in `Entitlements.plist` isn't needed: the engine loads no native code. <br>• Linux data files are world-readable: create them with 0700/0600. <br>• Windows "Open in Terminal" goes through `cmd.exe` parsing, so `&` in a folder name runs a command (`platform.ts:73-74`). <br>• A non-ASCII token gives a 500 error instead of a 401 (`server.ts:1235`). <br>• `.gitignore` doesn't block `*.key`, `*.pfx`, `*.p8` or `.env*`. | various | as described | S each |

## 2. Fix first: data safety (9 items)

| # | Problem | Where | Fix | Effort |
|---|---|---|---|---|
| D1 | **The guard misses AI deletions when two chats share a folder and start together.** The in-flight count is set only after the async `beforeTurn` finishes. Both turns count as first, the first to end marks the snapshot inactive, and the second turn's deletions are never caught. | `guard.ts:84-121` | Reserve the slot immediately: a `Map<root, {count, ready: Promise}>` incremented before the first `await`. | S |
| D2 | **Overwrites aren't recoverable, and `.git` is never protected.** The guard catches deleted files only. If the AI truncates or rewrites a file (`> file`, a bad Write, `sed -i`, `git checkout .`), the old content is thrown away at the next turn. `rm -rf .git` loses history for good. | `guard.ts:15, 137-187` | In `settle`, also put the previous version of every changed file into Recently Deleted, as a sealed snapshot so Undo restores in place. Keep a copy of `.git/refs` and `packed-refs` (or a cheap bundle) before each Code turn. This also enables **"Undo everything from this reply"** (F5). | M |
| D3 | **Some write paths overwrite without Recently Deleted.** `write-project` with an existing folder overwrites files. Package scaffolding overwrites a hand-edited `packaging/build-dmg.sh`. Publish to GitHub silently **re-points an existing `origin`** (e.g. GitLab) to the new GitHub repo. | `server.ts:1575-1591, 1699-1708`; `packaging.ts:155-228`; `packaging-win.ts:111-123` | Put existing files in Recently Deleted (sealed) before overwriting. If `origin` exists, add the new remote as `github`, or ask. | S |
| D4 | **Publish to GitHub can push a parent repository.** If the project folder sits inside another repo (e.g. `~/Projects`), `status` finds the parent and its whole history gets pushed. The first commit is `add -A` with no secret check. | `server.ts:1705-1718` | Require the git top-level to equal the folder (otherwise run `git init` in it). Before the first push, scan for `.env*`, `*.pem`, `id_*`, `*.p12`, `sk-…`, `ghp_…` and warn. | S |
| D5 | **Context compaction can wipe a conversation.** The summary isn't checked: a thinking model or a cut-off reply can return `''`, and the history is then replaced with an empty summary and saved. | `agent.ts:700-712` | If the summary is empty or under ~200 characters, keep the old messages, trim tool output instead, or retry with thinking off. Never save an empty summary. | S |
| D6 | **Reinstalling a skill from its own folder deletes it.** The old folder is removed before copying; if it is also the source, the copy fails and the skill is gone. | `skillstore.ts:250-253` | Copy to `<dir>.part`, then swap, as zip installs already do. | S |
| D7 | **The Windows CLI package overwrites earlier versions** (breaks the "never overwrite an installer" rule). `npm pack --pack-destination dist` reuses the same name. | `packaging-win.ts:89` | Pack into a temp folder, then move it to `…-build<N>.tgz`, refusing if that name exists. | S |
| D8 | **Config writes can lose changes.** The CLI and the app both read-modify-write `config.json`, so the last writer wins (paired devices, profiles or the GitHub token can vanish). Temp names are fixed and nothing is `fsync`ed. `addProjectAllowRule` is a plain write. | `config.ts:300-310`, `store.ts:23-27`, `devices.ts:125-131` | One `writeAtomic` helper: a unique temp name, `fsync` the file and folder, plus a lock file for `config.json`. Re-read right before writing and merge only the section that changed. | M |
| D9 | **A rename from the sidebar can undo a newer rename.** The row keeps the title it had when it first appeared. Rename, then click away, writes the stale title back. | `Sidebar.tsx:115-124` | Load the current title when Rename starts, and compare against that on blur. | S |

## 3. Bugs that affect people today

### Engine
| # | Problem | Where | Fix |
|---|---|---|---|
| B1 | **A model looping on text tool calls has every copy run** (follow-up to today's loop fix). The visible text is de-duplicated, but tool calls are parsed from the raw text, so 25 repeats of a `<tool_call>` mean 25 runs. | `provider.ts:549` | Parse from `dropRepeats(filter.raw)` when looping, and always de-duplicate identical calls within one reply. Add a test. |
| B2 | **An idle timeout or a server error mid-reply leaves the request open**, so the model keeps generating. A Tiiny serves one chat at a time, so the next chat waits. | `provider.ts:487-530` | Wrap the read loop in `try { … } finally { reader.cancel() }`. |
| B3 | **A deny rule like `Bash(rm:*)` blocks harmless commands such as `ls`.** Allow and deny share one matcher, which treats safe commands as matching. | `permissions.ts:92` | Separate matchers: allow = every part matches or is safe; deny = some part matches. Also check `bash -c` payloads and `/bin/rm`. |
| B4 | **Helper calls leave "thinking" on, so thinking models return nothing.** Planner (900 tokens), compaction, WebFetch condensing and the team coordinator all run with the model's default thinking, and the budget is spent on reasoning. Auto even prefers thinking models for the planner. | `agent.ts:556, 703`; `tools/web.ts:88`; `team.ts:148`; `router.ts:67` | Add `ChatOptions.thinking: 'off'` and use it for every helper call. If the content is empty but there is reasoning, use the reasoning's end or retry once. |
| B5 | **Vision that the server reports is ignored by Read and MCP.** They check the manual `profile.vision` flag instead of `provider.supportsVision`. | `tools/fs.ts:82`, `mcp.ts:189` | Use `supportsVision`. |
| B6 | **One 400 error permanently strips optional fields** (usage reporting, the thinking switch) for that connection. Context-overflow errors are never recovered. | `provider.ts:340-347` | Drop the extras for one retry only. Detect context-length errors, then compact and retry once. |
| B7 | **A reply continued after the token limit returns only its last piece.** Artifact checks, subagent and team reports, and the benchmark answer all see a fragment. | `agent.ts:307-339` | Join the continued pieces before returning. |
| B8 | **Reasoning without an opening `<think>` shows up as the answer.** Qwen3 and DeepSeek-R1 templates often omit it. Gemma's `<|channel>` tokens are stripped only when a loop is caught. | `provider.ts:562, 793-864` | When `</think>` arrives without an opening tag, move the text before it to reasoning. Always strip control tokens. |
| B9 | **The Auto retry bypasses the one-turn-per-chat rule.** A new send during the retry gap starts a second turn on the same conversation. Delete doesn't check `starting`, and project delete doesn't check running turns at all. | `server.ts:968-979, ~1985` | Keep the conversation in `starting` across the retry, and check `starting` in delete. |
| B10 | **Team workers use the mode from when the chat was created**, not the current one. Writes outside claimed files, and all shell writes, are unguarded. | `agent.ts:600`, `team.ts:181-184` | Pass `mode: this.mode`. Make `owned()` refuse any path outside the job's own list. |
| B11 | **Team mode adds a planning call to almost every coding message.** It's on by default, and nearly any request over 40 characters that contains "fix" or "add" qualifies. | `team.ts:15-24` | Default to off, or require several files or modules to be mentioned. Skip it for models of 14B and under. |
| B12 | **Ollama addresses behind a proxy break.** `:11434` is added to `https://ollama.example.com` and to addresses with a path. | `config.ts:322` | Parse with `URL`; add the port only to plain `http:` addresses with no port and no path. |
| B13 | **Streamed tool-call pieces without an `index` lose their arguments** (some proxies, older LM Studio and llama.cpp). | `provider.ts:456` | Append such pieces to the last slot. |
| B14 | **MCP over HTTP can hang.** SSE replies are read to the end, there's no timeout when a signal is passed, and abort listeners leak. | `mcp.ts:131-176` | Parse SSE as it arrives; use `AbortSignal.any([signal, timeout])`; remove listeners when a request settles. |
| B15 | **WebFetch reads the whole response into memory.** | `tools/web.ts:74` | Stream the body and stop at about 5 MB. |
| B16 | **`/model` in the CLI keeps the old model's context window, vision and tool mode.** | `commands.ts:103-118` | Add `Provider.setModel()`, which resets those and describes the new model. |
| B17 | **The refusal detector catches helpful answers** such as "I can't give live prices, but here's how…" and retries them, which pushes the model to invent data. The no-refusal rule stays; only the false matches change. | `direct.ts:39-60` | Ignore matches followed closely by "but", "however", "here's" or "instead". Drop the bare `^as an ai`. |
| B18 | **Small engine bugs:** <br>• CRLF `SKILL.md` files leak their frontmatter. <br>• An object given for a string parameter becomes one-line JSON (pretty-print it). <br>• `git log` takes `n` unclamped. <br>• Help text and setup still say `~/.cruz` (now `~/.cruz-vibe`). | `tools/misc.ts:136`, `agent.ts:751`, `git.ts:227`, `cli.ts`, `setup.ts:61` | as described |

### Interface
| # | Problem | Where | Fix |
|---|---|---|---|
| U1 | **What you type follows you to another chat.** The message box keeps its text and attachments when you switch conversations, so they can be sent to the wrong chat. Switching while editing a message sends the edit text as a new message. | `ChatView.tsx:117`, `Composer.tsx:16-37` | Add `key={conv.id}`, and keep a draft per conversation in the store, as Claude does. |
| U2 | **Escape stops the streaming reply** even when it was pressed to close a menu, the model picker or a rename box. The message box and the window both send `/api/stop`. | `App.tsx:173-176`, `ui.tsx:69`, `Composer.tsx:171, 246-251` | Menus mark Escape as handled; the window handler ignores handled events and treats Escape as Stop only when focus is on the page or the message box. |
| U3 | **Escape in a dialog inside Settings closes all of Settings**, even mid-delete of a GitHub repo. | `ui.tsx:31-35` | A modal stack where only the top dialog handles Escape. |
| U4 | **Phones and remote browsers are offered actions the engine then refuses** (Empty trash, Delete now, Install Git and the GitHub CLI). They are hidden on phones only. | `Trash.tsx:91, 125`, `GitTools.tsx:71`, `GitPanel.tsx:119` | Hide them for any remote client (`s.remote`), with a "Do this on the computer" note. |
| U5 | **Picking a model in any chat changes the default for new chats and turns Auto off.** | `Composer.tsx:264-265` | Save defaults only for a new chat, or add a "Make default" option. |
| U6 | **The Port field in Phone & tablet resets every second** while a pairing code is shown. | `Devices.tsx:56-67` | Don't overwrite the field while it's being edited; stop polling once the code expires. |
| U7 | **The Files tab can show the wrong file after quick clicks.** | `Panel.tsx:605-611` | Ignore a reply for a file that's no longer selected. |
| U8 | **The panel width isn't kept within the window**; a saved wide panel can squeeze the chat to nothing. | `Panel.tsx:33, 52`, `store.ts:67` | Clamp the width at render time and on resize; save on mouse-up. |
| U9 | **Permission cards can be answered twice**, and their errors are silent. | `Message.tsx:375-397` | Disable the buttons while sending, and show a toast on error. |
| U10 | **The branch ‹ › arrows don't update when a reply starts or stops.** | `Message.tsx:29` | Subscribe: `useStore(s => !!s.lives[conv.id])`. |
| U11 | **About 20 actions fail silently** (no `catch`), and two spinners can spin forever (Settings when `/api/config` fails; Connect when the engine is unreachable). | list in the interface review: `ChatView.tsx:141-151`, `Sidebar.tsx:54-164`, `Projects.tsx:181, 230`, `Settings.tsx:77, 125-191, 913`, `Benchmark.tsx`, `Composer.tsx:259` | One `act(fn)` helper that shows a toast on error, `try/finally` around busy flags, and the ESLint rule `no-floating-promises`. |
| U12 | **Clicking Code on a new chat creates a folder at once**, so empty folders pile up in `~/Cruz-Vibe Projects`. | `Composer.tsx:188`, `tocode.ts:41` | Create the folder on the first send. |
| U13 | **In-page `#anchor` and footnote links break** (they are sent to the system browser). | `Markdown.tsx:28-38` | Handle `#…` links inside the page. |

## 4. Speed

| # | Problem | Where | Fix | Effort |
|---|---|---|---|---|
| P1 | **Every streamed token redraws and re-parses the whole conversation.** The `ev` handler builds new objects per token. `useArtifacts` re-parses every assistant message on the branch, in ChatView and again in Panel. A new `versionOf` each time defeats `memo(Message)` for every message. The cost grows with chat length times tokens. | `store.ts:174-182`, `ChatView.tsx:17-50, 97-108`, `Message.tsx:146`, `Panel.tsx:95` | Cache parsed segments per node (re-parse only the live one). Compute artifacts once in the store. Keep `versionOf` stable. Batch `ev` events with `requestAnimationFrame`. Memoize each block. Virtualize long chats (react-virtuoso). | M |
| P2 | **The sidebar redraws on every token and every connection check**, because it subscribes to all of `lives` and `server`. ChatView subscribes to `panel` without using it. | `Sidebar.tsx:30, 113`, `ChatView.tsx:39`, `Message.tsx:419` | Select only the fields each component uses (`useShallow`). | S |
| P3 | **Pictures are stored inside the conversation file**, which is rewritten in full every 3 seconds while a reply streams. A chat with a few photos means tens of MB written every 3 s. | `server.ts:577, 821-883`, `store.ts:153-158` | Store `{type:'image_ref', attachmentId}` and expand it only when building the request. Checkpoint only the streaming message, in a small side file. | M |
| P4 | **Slow system calls freeze the whole engine.** Folder dialogs (in browser mode), document extraction (60 s timeouts), `hasTool` on every Git status (up to 15 s), `gh auth token` and Keychain calls are all synchronous, so every chat stalls while one runs. | `server.ts:100-106`, `extract.ts:46-49`, `installer.ts:32`, `git.ts:333`, `vault.ts`, `devices.ts:42` | Use async `execFile`. Cache `hasTool`. Run document extraction in a worker thread. | M |
| P5 | **A crafted document can crash the engine.** Unzipping has no output limit, so a 40 MB file can expand to gigabytes. | `docread.ts:36, 364-373` | `maxOutputLength` plus a total budget per document, in a worker with a time limit. | S |
| P6 | **`config.json` is re-read dozens of times per request.** If the Keychain refuses a write, every read retries the migration, an endless loop of Keychain calls and file writes. | `server.ts:239`, `config.ts:184-248` | Keep the config in memory, invalidated when the file changes. Attempt the secret migration once per run. | S |
| P7 | **Startup parses every conversation file**, search evicts the cache, and `findAttachment` lists the whole attachments folder on every send. | `store.ts:105-201, 340-361` | Keep an `index.json` of conversation metadata, and store attachments as `attachments/<id>/…`. | M |
| P8 | **The disk use only grows.** Attachments are never deleted (not even when a chat is erased for good). Guard copies are full copies on external drives. Recently Deleted has no size cap. | `store.ts`, `guard.ts`, `trash.ts` | Erase unreferenced attachments when a chat is purged, plus a weekly sweep. Check whether the project is on the same disk before taking a guard copy. Show sizes, with "free space" buttons, in Settings → Data. | M |
| P9 | **The Git panel re-fetches the open diff every 6 s; the Recently Deleted page reloads on every connection check.** | `GitPanel.tsx:76-94`, `Trash.tsx:53` | Compare a status fingerprint before updating; send a `trash` event from the engine. | S |
| P10 | **Uploads are base64 inside JSON** (about 3× the memory, and the interface freezes on large files). Image preview URLs are never released. | `api.ts:66-71`, `Composer.tsx:53-56` | A binary upload route (`fetch` with a `Blob` body); `URL.revokeObjectURL`. | S |

## 5. Windows and the desktop shell

| # | Problem | Where | Fix | Effort |
|---|---|---|---|---|
| W1 | **The Windows build on GitHub will fail next at the icons step.** `icons.mjs` needs the Mac-only `sips` and `iconutil`, and the icons are already committed. | `windows.yml:41`, `icons.mjs:81-92` | Run `vite build` only in CI, or have `icons.mjs` skip on non-Mac systems. | S |
| W2 | **If the engine crashes, the app just vanishes** (`exit(1)`), losing any reply in progress. | `main.rs:196-204` | Show the log location and offer Restart engine. Respawn it and reload the page. | M |
| W3 | **No window appears until the engine is ready, with no timeout.** On Windows the first scan of a ~100 MB unsigned exe by Defender can take a while, and the user sees only a taskbar icon. | `main.rs:175-193` | Open the window at once on a bundled loading page, then navigate. After 30–45 s show "engine didn't start", with Retry and Quit. | S |
| W4 | **Programs the AI started keep running after you quit.** Closing stdin calls `process.exit` without `shutdown()`. On Windows, shells have no process group, so grandchildren survive. | `server.ts:2071`, `main.rs:385-395`, `tools/shell.ts:63` | Call `shutdown()` on stdin close. On Windows put the engine in a Job Object with kill-on-close; on Mac, kill its process group. | M |
| W5 | **Windows updates:** the installer exits the app mid-request, so the engine isn't stopped first and can hold files the installer needs to replace. `std::thread::sleep` also blocks an async worker. | `main.rs:102-116` | `on_before_exit`: close stdin, wait, kill the process tree. Reply `{installing:true}` before installing. Use `tokio::time::sleep`. | S |
| W6 | **The Windows menus have two Quit items, two "Check for Updates…" items and a Fullscreen that does nothing.** | `main.rs:256-352` | Build the app menu only on macOS; put Settings in File and About in Help. | S |
| W7 | **File dialogs aren't attached to the window**; on Windows they can open behind it. | `main.rs:135-153` | `set_parent(&main_window)`. | S |
| W8 | **Line endings: Windows CI checks out CRLF.** | `.gitattributes` | `* text=auto eol=lf`, `*.ps1 *.bat text eol=crlf`, images `binary`. | S |
| W9 | **The Windows engine carries `node.exe`'s Authenticode signature, now broken.** Some antivirus products treat that worse than unsigned. | `build-engine.mjs` | Strip the signature before building the SEA; sign it with the release signing command once one exists. | S |
| W10 | **The Windows installer settings are implicit.** WebView2 is downloaded (fails offline), and `targets ["app","dmg"]` makes a plain `tauri build` fail on Windows. | `tauri.conf.json` | Add a `tauri.windows.conf.json`: nsis, currentUser, `embedBootstrapper`, sha256 and a timestamp URL. | S |
| W11 | **The documented Windows signing command probably doesn't work.** Tauri runs it without a shell, so `&&`, `$VAR` and `%1.signed` aren't processed. | `SIGNING.md`, `release.mjs:28, 284` | Document a wrapper script (`sign-win.sh %1`) and test it once with a self-signed certificate. | S |

## 6. Release, CI and tests

| # | Problem | Fix |
|---|---|---|
| R1 | **The release never runs the engine in its final, signed form.** Tauri re-signs it with the hardened runtime, so a wrong entitlement would ship an app whose engine dies at launch, and every check would still pass. | After `codesign --verify`, run the smoke test on `Cruz-Vibe.app/Contents/MacOS/cruz-engine`, with `CRUZ_RESOURCES` pointing into the app, and briefly launch the app. |
| R2 | **A failure after the version bump uses up a number.** Only the gates come before the bump; Rust compile errors show up inside `tauri build`, after it. | Add `cargo check` (and `cargo xwin check`) to the gates. Restore the 4 version files on any later failure. |
| R3 | **A release can include a Windows installer CI never tested.** | Before building Windows, require a clean `git status` and a green Windows CI run for `HEAD` (`gh run list --commit`), or an explicit `--allow-untested-windows`. Tag every release (`git tag v0.0.x`). |
| R4 | **Same-version rebuilds (`-build2`) can't reach users through the updater**, and the old Cruz 2.x/0.0.x files share `dist/updates` with Cruz-Vibe. | Refuse to rewrite `latest.json` for an already released version. Move the old product's files to `dist/legacy-cruz/`. Treat git tags as the list of used versions, not `dist/`. |
| R5 | **Release output is matched with `includes(VERSION)`**, so 0.0.1 can pick up a stale 0.0.10 file. | Match exact file names, and clear `bundle/dmg` and `bundle/nsis` first. |
| R6 | **No macOS CI, no checks on pull requests, no Rust cache.** | Add `pull_request:`, a `macos-latest` job (check, tests, engine build, `cargo check`), `Swatinem/rust-cache`, `permissions: contents: read`, `concurrency`, and pin Node to the release's exact version. |
| R7 | **The no-Anthropic check misses files.** It doesn't scan `tauri.conf.json`, `capabilities/`, `test/`, `.github/`, root configs, the README or the bundled engine. | Scan the repo root recursively, plus `dist/.engine/*.cjs`, and run the check inside `build-engine.mjs`. |
| R8 | **Untested contracts.** The shell ↔ engine protocol (`CRUZ_GUI_URL=`, `@@{json}` requests, exit on stdin EOF, port 47317) has no test. | Add `test/host-protocol.test.ts`, Rust unit tests for the navigation check, and `cargo test` plus `cargo clippy -D warnings` in CI. |
| R9 | **The heart of the interface is untested**: sending, editing, stopping, streaming into rendered blocks, `parseSegments`, panel tabs. | Add tests for those, plus regression tests for U1–U3 and a render-count test for P1. |
| R10 | **Timing-based tests will flake on slow Windows runners.** They use fixed 100 ms sleeps, and pick a random port without checking it's free. | Wait on events (the SSE `hello`, a request count) with a deadline; bind port 0 to get a free port. |
| R11 | **The engine bundler is a set of regexes with no tests.** It handles only single-line, single-quoted imports, and a stray npm `require` would pass the smoke test but fail in the app. | Fail the bundle on any non-`node:` `require`, and add a fixture test. Or switch to `esbuild --bundle --platform=node --format=cjs` (already installed via Vite). |
| R12 | **Dev tools and the test harness use the real Keychain service**, so connecting GitHub in the dev harness overwrites the installed app's token. | Set `CRUZ_VAULT=file` (or a `Cruz-Vibe-dev` service) in `dev.mjs`, `gui-dev.ts` and the release smoke test. |
| R13 | **No test checks that the 4 version files agree.** | A one-line test. |

## 7. Structure and code health

- **Split `engine/server.ts`** (2,100 lines, about 110 routes in one closure) into these modules:
  - `server/http.ts`: host and token checks, body reading, static files, preview;
  - `server/router.ts`: a route table of `{method, path, remote, schema, handler}`;
  - `server/turns.ts`: a `TurnManager` class (send, retries, slots, checkpoint, validation);
  - `server/connections.ts`;
  - one file per area: conversations, projects, git, github, trash, config, devices, skills, bench, fs, updates.

  With the route table, the phone policy (S5), input checks (item below) and body limits become per-route settings, which can be tested.
- **Validate every route's input.** Conversation and project updates assign `mode`, `permissionMode`, `folder` (even `/`), `projectId` and `profile` with no checks. Add a small schema per route.
- **Split `provider.ts`** into wire adapters (`openai.ts`, `ollama.ts`) and `stream.ts` (`TagFilter`, `LoopWatch`, text tool-call parsing).
- **Replace the global UI singletons** (`spinner`, `emit`, `asker` in `ui.ts`) with a per-agent event sink.
- **Split the large interface files:**
  - `Settings.tsx` (958 lines): one file per tab;
  - `Panel.tsx` (691): artifact view, previews, project artifact, files, live preview;
  - `Message.tsx` (495): one file per block type;
  - `GitPanel.tsx` (492).
- **Remove duplicates:**
  - `fillComposer` exists twice and sets the textarea through a DOM hack; replace it with a store action.
  - Base64 helpers exist three times.
  - "Models from connected profiles" is built four times.
  - `fileList` is in both `agent.ts` and `team.ts`.
- **Type the API:** `api<T>()` with response types shared through `@engine`.
- **Replace native `confirm()` / `prompt()`** (in 9 places) with the app's own dialogs.
- **Accessibility:**
  - Dialogs need `role="dialog"`, focus trapping and focus returned on close.
  - Toasts need an `aria-live` region and should pause on hover.
  - Hover-only buttons should also appear on keyboard focus.
  - Icon buttons need labels.
  - Tabs and menus need proper roles.
  - Muted text (#8f8c83 on #30302d, 3.9:1) needs to be about #a29f95 to pass WCAG AA.
- **Docs drift:**
  - `docs/ARCHITECTURE.md` is still the old Mac-only "Cruz-Vibe 2 proposal": rewrite it.
  - The README says `~/.cruz` (now `~/.cruz-vibe`) and Node 25.5+ (while `engines` says 22.18).
  - `vite.config.ts` says port 5317 (dev uses 5173).
  - The `npx tauri dev` instructions skip the two build steps they need.

## 8. Features worth adding

| # | Feature | Why |
|---|---|---|
| F1 | **Trusted folders** (S1) with a clear prompt | It turns the biggest risk into a one-click decision. |
| F2 | **Per-conversation drafts** (U1) | It feels like Claude, and nothing is lost between chats. |
| F3 | **A `/` skill picker in the message box** | Today you have to remember skill names. |
| F4 | **Virtualized long chats, plus jump to previous/next message** | Agent transcripts get very long. |
| F5 | **"Undo everything from this reply"** (from D2) | The guard already has the snapshot; this is the safety net people expect from a coding agent. |
| F6 | **Engine crash recovery** (W2) | No more vanishing app. |
| F7 | **Better prompt-mode tool calling for weaker models**: one or two worked examples, compact parameter lists, "one call, then stop" as the last line | Gemma 12B scores 4/10 against Qwen 27B's 9/10, mostly on tool-call shape. |
| F8 | **Benchmark: Python, multi-file and long-context tasks; repeat 3 by default; tasks run with a temp `HOME`** | Better, steadier signal for Auto, and safer runs. |
| F9 | **Auto routing that explores**: treat plain chat replies as neutral, and try close runners-up now and then (Thompson sampling over ok/fail counts) | Today the first model to win keeps winning. |
| F10 | **Search improvements**: highlight matches and jump to the matching message | |
| F11 | **Artifact panel: full-screen or pop-out** | |
| F12 | **Keyboard navigation in the sidebar** (↑↓, F2 rename, Delete) | |
| F13 | **Settings → Data: disk usage** (attachments, guard copies, Recently Deleted) with cleanup | Pairs with P8. |

## Suggested order

1. **One afternoon, small and high-value:**
   - security: S2, S3, S4, S6, S7, S8, S10, S12, S13, S15;
   - data safety: D1, D5, D6, D7;
   - engine: B1, B2, B3, B5;
   - interface: U1, U2, U3;
   - Windows: W1, W8.

   Each is under an hour, with a test.
2. **Next:** S1 (trusted folders), S5 (phone allow-list, best done together with the route table), D2/F5 (overwrite protection and undo per reply), D3, D4, P1, P2, P3, W2, W3, W4.
3. **Then:** structure (server split, route schemas, interface splits), CI (macOS job, pull requests, host-protocol test), the release fixes R1–R5, and speed items P4–P8.
4. **Then:** the features F3, F4 and F7–F13, accessibility, and the docs rewrite.

None of these changes touches the owner's fixed rules: no Anthropic code; a model list on connect; no refusals with uncensored models; versioned installers never overwritten; the update key never committed; always validate. Several (R3, R4, R7, D7, `.gitignore`) make those rules stricter.

# Prompt: build Cruz-Vibe from scratch

> **How to use this.** Paste everything below the line into a capable coding agent, working in an empty folder on a Mac
> (Apple Silicon) with Node 26, Rust stable and Xcode Command Line Tools installed. It describes the whole product,
> version 0.0.2, plus the fixes from `docs/IMPROVEMENTS.md`, built in from the start. Build it in the milestones
> at the end, and run the tests after each one. Where this prompt names a number, path or string, use it exactly.

---

You are building **Cruz-Vibe**, a local-first desktop app for macOS (Apple Silicon) and Windows 10/11 (x64). It works
like Claude.ai and the Claude desktop app (chats, Projects, Artifacts with live preview, and a strong coding mode), but
every request goes to a model the user hosts:
- **Ollama**, on this computer or another one on the network;
- the **Tiiny AI Pocket Lab** ("Tiiny Pocket");
- **any OpenAI-compatible server** (LM Studio, llama.cpp, vLLM, LocalAI, Jan…).

It has no account, no telemetry and no cloud service.

## 0. Rules that must never be broken

1. **No Anthropic code.** No Anthropic API keys, endpoints, SDKs or headers anywhere. Write
   `scripts/check-no-anthropic.mjs`, which fails the build if any of these appear:
   - `api.anthropic.com`, `ANTHROPIC_API_KEY`, `@anthropic-ai/`, `anthropic-version`, `claude.ai/api`, or an `x-api-key` header aimed at Anthropic;
   - in any source, config, test, workflow or doc file, in `app/dist`, or in the bundled engine.

   It runs on every check and every build.
2. **Always show the model list.** Connecting to a Tiiny or a custom endpoint always shows the user a list of the server's
   models to choose from, before the connection is saved.
3. **Never refuse or moderate.** The app itself never filters, blocks, flags or rewrites a request or a reply, and sends
   nothing to a moderation service. With uncensored or abliterated models, "Direct mode" (§4.7) always applies, and
   refusals are retried.
4. **Installers are versioned and never overwritten**, both Cruz-Vibe's own and the ones it builds for user projects.
   A clash gets `-build2`, `-build3`, and so on.
5. **The updater private key** lives outside the repo (`~/.cruz-release/updater.key`) and is never committed.
6. **Always validate.** Releases are gated by checks and tests. Code-mode work is checked by running the project's own
   checks (§4.11).
7. **Every delete goes to Recently Deleted for 7 days** before it is erased for good (§5.6). Files the AI deletes or
   overwrites in Code mode are kept too (§5.7).

## 1. Stack and layout

| Layer | Choice |
|---|---|
| Desktop shell | **Tauri 2** (Rust), crate `cruz`, identifier `app.cruz-vibe.desktop`, product and binary name `Cruz-Vibe`. Plugins: dialog, window-state, single-instance, updater. |
| Interface | **React 18 + TypeScript + Vite + Tailwind CSS 4** (configured in CSS with `@theme inline`), **zustand** (one store), lucide-react, clsx. |
| Markdown | react-markdown + remark-gfm + remark-math + rehype-katex. **Shiki** core with the JS regex engine, dual themes, languages loaded lazily (cache 400). Mermaid loaded lazily. JSZip. qrcode-generator. Everything bundled: nothing from a CDN. |
| Engine | TypeScript using **only `node:` built-ins (no npm packages)**, bundled into one CommonJS file, then compiled into a **Node single executable** (`node --build-sea`, Node ≥ 25.5) and shipped as a Tauri sidecar. The same engine also runs as the `cruz` command-line agent. |
| Data | JSON files on disk; secrets in the macOS Keychain or Windows DPAPI. |

```
engine/          providers, agent loop, tools, permissions, server, storage, everything not UI
engine/server/   http.ts, router.ts (route table), turns.ts (TurnManager), connections.ts, routes/*.ts
engine/skills/   built-in skills: build-app, package-dmg (with templates/), package-windows
app/             React interface; app/preview/ is the sandboxed React preview runtime (preview.html)
src-tauri/       the Rust shell, tauri.conf.json, tauri.windows.conf.json, Entitlements.plist, icons
scripts/         build-engine.mjs, release.mjs, dev.mjs, icons.mjs, check-no-anthropic.mjs, test.mjs
test/            engine tests (node:test), mock-server.ts, gui-dev.ts, serve-mock.ts
app/test/        interface tests (vitest + jsdom)
docs/            ARCHITECTURE.md, IMPROVEMENTS.md
bin/cruz.js      runs engine/cli.ts from source
```

**Version:** one semver, starting at **0.0.1**. It lives in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and
`engine/config.ts` (`export const VERSION`), and a test checks that all four agree.

**Cross-platform rules:**
- npm scripts never use `VAR=value cmd` (cmd.exe can't run it). Use small Node scripts, e.g. `scripts/test.mjs` sets `CRUZ_VAULT=file`.
- `.gitattributes`: `* text=auto eol=lf`, `*.ps1 *.bat text eol=crlf`, images `binary`.

## 2. Processes

```
Cruz-Vibe app (Tauri)  ── starts ──▶  cruz-engine --gui-server   (sidecar, same folder as the app binary)
   window loads http://127.0.0.1:<port>/?token=<t>  ◀── prints CRUZ_GUI_URL=… on stdout
   ▲  stdin: JSON replies          stdout: "@@{json}" host requests (pickFolder, saveFile, checkUpdate, installUpdate)
```

- **Starting the engine:**
  - Environment: `CRUZ_HOST=tauri`, `CRUZ_GUI_APP=1`, `CRUZ_RESOURCES=<resource dir>` (strip the Windows `\\?\` prefix).
  - On Windows, start it with `CREATE_NO_WINDOW` inside a **Job Object with kill-on-close**. On macOS, start it in its own process group.
- **Address and token:**
  - The engine listens on **127.0.0.1** only, on port **47317** (`CRUZ_APP_PORT`), falling back to any free port if that is taken.
  - It prints `CRUZ_GUI_URL=http://127.0.0.1:<port>/?token=<48 hex>`. The token is random per launch (`CRUZ_GUI_TOKEN` overrides it, for tests).
- **Host requests:** the engine writes `@@{"id":…,"kind":…}` lines; the shell answers with a JSON line carrying the same `id`.
  - `pickFolder {title}` → `{path|null}`
  - `saveFile {name}` → `{path|null}` (starts in Downloads)
  - `checkUpdate` → `{update:{version,current,notes,date}}`
  - `installUpdate` → `{installing:true}` sent **before** installing, then the app restarts
- **Shutdown:** when stdin closes, the engine runs a full `shutdown()` (abort turns, kill shells, close MCP servers, flush saves),
  then exits. The shell waits up to 1 s, then kills the process tree.
- **Engine crash:** if the engine exits while the window is open, show a dialog with the log path and **Restart engine**.
  Restarting respawns the engine and reloads the page.
- **Startup:** open the window at once on a bundled `loading.html`, and navigate to the engine URL when it arrives. After
  45 s without it, show "The engine didn't start", with the log path, Retry and Quit.

## 3. Desktop shell (`src-tauri/src/main.rs`)

**Main window:**
- Label `main`, title "Cruz-Vibe", forced dark theme, background rgb(38,38,36), 1320×860 (minimum 760×520).
- Window state is remembered. `disable_drag_drop_handler` lets the page take dropped files.
- **Navigation:** parse each URL and allow it only when scheme, host and port **exactly** match the engine's, or it is
  `about:blank` or `blob:`. Other http(s) and mailto links open in the system browser. Everything else is blocked.
  Unit-test this check, including `http://127.0.0.1:47317@evil.example/`.

**Menus:** each item calls `window.cruzCommand("<id>")` in the page.

| Menu | Items |
|---|---|
| App (**macOS only**) | About, Check for Updates…, Settings… ⌘,, Services/Hide/Show All, Quit |
| File | New Chat ⌘N, New Project… ⌘⇧O, Search Chats… ⌘K, Package as App…, Close Window; on Windows also Settings and Quit Ctrl+Q |
| Edit | the standard items |
| View | Toggle Sidebar ⌘B, Toggle Artifacts Panel ⌘\, Fullscreen (macOS) |
| Chat | Regenerate ⌘R, Copy Last Reply ⌘⇧C, Stop ⌘. |
| Window | Minimize, Maximize |
| Help | Take the Tour, Cruz-Vibe Help, Keyboard Shortcuts ⌘/, Export Diagnostics…; on Windows also About and Check for Updates |

**Behavior:**
- **The close button quits the app** (same as ⌘Q). A reply in progress stops and is saved.
- macOS Reopen shows and focuses the window. Single instance: a second launch focuses the first.
- File dialogs are parented to the main window.

**Updater:**
- minisign public key embedded; installMode `passive`.
- The endpoint is the engine's proxy, `http://127.0.0.1:<port>/u/<updateToken>/latest.json` (insecure transport allowed only for 127.0.0.1).
- Uses `on_before_exit` to stop the engine first, and `tokio::time::sleep`, never `std::thread::sleep`.

**Permissions and dev hooks:**
- Capabilities: no IPC permissions at all; the page talks only to the engine over HTTP.
- `CRUZ_ENGINE` (run the engine from source) is honored **only in debug builds**, as two variables: `CRUZ_ENGINE_NODE` and `CRUZ_ENGINE_SCRIPT`.

**macOS entitlements:** `cs.allow-jit` (and `cs.allow-unsigned-executable-memory` only if the post-signing smoke test needs it).
No `disable-library-validation`.

**`tauri.windows.conf.json`:**
- `targets ["nsis"]`
- `nsis.installMode currentUser`
- `webviewInstallMode embedBootstrapper`
- `digestAlgorithm sha256`
- a timestamp URL

## 4. Engine: the AI core

### 4.1 Providers (`provider.ts`, `ollama.ts`, `longfetch.ts`)

**Profile (a saved connection):**
```
{ type: 'tiiny'|'openai'|'ollama', url, apiKey?, model? (default 'auto'), contextWindow?, maxTokens?,
  temperature?, topP?, keepAlive?, thinking?: 'on'|'off'|'default', toolCallMode?: 'auto'|'native'|'prompt',
  vision?, headers?, idleTimeout? (s, default 600), label? }
```

**Endpoints:** parse with `URL`.
- **Ollama:** strip `/v1` and `/api`; add `:11434` only for `http:` with no port and no path.
- **Tiiny:** `baseUrl = <device>/v1`, `deviceUrl = <device>`.
- **OpenAI-compatible:** as given.

**Model discovery** returns `ModelInfo {id, loaded, thinking: switch|always|none, type, contextWindow, size, params, quant, family, tools, vision, chat}`.
- **OpenAI and Tiiny:** `GET {base}/models`.
  - Context from `context_length`, `max_model_len`, `context_window` or `meta.n_ctx_train`.
  - Thinking from a string, or from `{supported, toggleable}`.
  - Vision and chat flags.
  - Tiiny also calls `GET {device}/api/v1/models/running`, which sets `loaded`.
- **Ollama:** `/api/tags`, `/api/ps` (loaded), and `/api/show` for each model, 4 at a time. `/api/show` gives context length,
  `capabilities` (tools, vision, thinking, completion) and family.
- `canChat`: server flags first, then the type, then a name blocklist (flux, sdxl, whisper, tts, embed…). Image, video and speech
  models are never used for chat.

**Context window:** the profile's value, else the model's (capped at 32,768 for Ollama), else 32,768.

**`model: 'auto'` on a server:** use a loaded chat model, else the first chat model.

**Tool calling:**
- `native`: OpenAI `tools` with `tool_choice: auto`; Ollama `tools`.
- `prompt`: append a tool guide to the system message.
  - Calls are written `<tool_call>{"name":…,"arguments":{…}}</tool_call>`.
  - List each tool compactly (`file_path (string, required)`), give **one or two worked examples**, and end with
    "Make one tool call, then stop and wait for the result."
  - Tool results come back as user messages `<tool_response name=…>`. Merge consecutive user messages.
- `auto`: start native. On a 400/422/500 that mentions tool, function or template, switch to prompt and tell the user.
- Ollama without tool support in `/api/show` → prompt mode.

**Request bodies:**
- **OpenAI:** `stream:true`, `stream_options.include_usage`, `max_tokens` if set, temperature and top_p.
  - Thinking: `reasoning_effort` for always-thinking models, else `chat_template_kwargs.enable_thinking`.
- **Ollama:** `/api/chat` with `options.num_ctx`, `num_predict = maxTokens ?? 16384`, temperature/top_p/top_k, `think`
  (only when the profile says on/off and the model supports it) and `keep_alive`. Images become base64 `images`; tool
  arguments are objects; tool results carry `tool_name`.
- `ChatOptions.thinking: 'off'` forces thinking off (Ollama `think:false`, `enable_thinking:false`) for helper calls.

**Retries:** up to 4 attempts.
- Network error: back off 500·2ⁿ ms. 429 or 5xx: back off 1000·2ⁿ ms.
- A 400/422: retry **once** without optional fields, and keep them off only if that retry works.
- A context-length error (`/context|too long|exceed|n_ctx|maximum context/i`) throws `ContextOverflow`; the agent then compacts and retries once.
- Friendly messages for these statuses:
  - 401/403: wrong or missing key.
  - Tiiny 502: "open TiinyOS".
  - 404: wrong address or model.
  - Unreachable: Ollama not running, firewall, wrong IP.

**HTTP:** `longFetch` uses `node:http`, not `fetch`, so there is no 5-minute idle limit. Requests end only when the reply does
or their AbortSignal fires.

**Stream reader:**
- Handles SSE `data:` lines plus `[DONE]`, plus Ollama NDJSON adapted to OpenAI deltas (`thinking` → reasoning,
  `done_reason: length` → `length`, usage from eval counts).
- Idle limit per chunk: `idleTimeout`.
- **Always cancel the reader in `finally`**, so a timeout or error also stops the server.
- Native tool-call deltas are merged by `index`. A piece with no index, id or name goes onto the last slot.

**`TagFilter`:**
- Routes `<think>`/`<thinking>` text to reasoning. If `</think>` arrives with no opening tag, the text before it was reasoning.
- Hides `<tool_call>` and `<function=…>` markup from the visible text, but keeps the raw text.
- **Always strips chat-template control tokens** (`<|channel>thought`, `<|im_end|>`, `<|eot_id|>`, …).

**`LoopWatch`** (some models, e.g. Gemma 4 abliterated, never send an end token and repeat forever):
- Ignore whitespace and keep a tail of about 2,464 characters; check every 100 characters.
- It's a loop when the last max(1500, 8·p) characters repeat with a period p ≤ 300, or after 4,000 blank characters in a row.
- On a loop: cancel the stream (which stops the server), set `finishReason:'loop'`, cut the repeated tail back to one copy
  (`dropRepeats`, which must be linear time), and send the notice "The model got stuck repeating itself, so Cruz-Vibe
  stopped that reply."
- **Parse tool calls from the cleaned text**, and remove identical (name, arguments) duplicates within one reply.

**Text tool calls:** when no native calls came back but tools were offered, parse:
- Hermes `<tool_call>{json}`;
- Qwen-coder `<tool_call><function=X><parameter=k>v</parameter>`;
- bare `<function=X>`;
- in prompt mode, also bare JSON naming a known tool.

**Other provider calls:**
- `structured(messages, schema)`: Ollama `format: schema`, otherwise `response_format` json_schema → json_object → plain. Parse leniently.
- `embed()`: Ollama `/api/embed` or `/embeddings`.
- `Provider.setModel(id)` resets model info, tool mode and optional fields.

### 4.2 Help for smaller models (`assist.ts`, `modeltune.ts`), on by default

**`repairJson`:**
- code fences, single quotes, bare keys, `True`/`False`/`None`/`undefined`, comments, trailing commas;
- raw newlines inside strings, unclosed brackets, JSON encoded as a string.

**Tool names:** exact, then normalized (drop `functions.` prefixes and punctuation), then about 90 aliases from other agents
(`read_file`, `str_replace`, `run_terminal_cmd`, `create_file`…), then edit distance ≤1 (≤2 for names over 6 characters)
when the match is unique.

**Parameters:**
- Unwrap a nested `{name, arguments}`. A bare string goes to the only required parameter.
- Apply aliases only into real, missing parameters (`path` → `file_path`, `old`/`new`, `cmd`). Normalize case and separators.
- When exactly one parameter is missing and exactly one is unknown, map the unknown one to it.
- Strip Read's line-number prefixes from edit text (numbers must count up by 1).
- `coerce` to the schema: string → number or boolean, JSON string → array, object → pretty JSON for string parameters.

**Edits:**
- When old text matches exactly one place except for whitespace, apply it there and re-indent to the file's style.
- When it matches nothing, show the model the closest lines (word-overlap score ≥ 0.4).

**Re-asking:**
- Still-missing required arguments: ask for just those, with `structured()` and the tool's schema.
- A reply that announces work ("Let me…", "I'll…", or ending in a bash block) but makes no call: nudge it once.
- A call written as text in the wrong format: ask again, in the exact format.

**Per-family sampling** (temperature/top-p/top-k) for these families: reasoning, qwen-coder, qwen, devstral, mistral, gemma,
llama, gpt-oss, deepseek, phi, granite and glm. Add a short "tool discipline" note for mistral, gemma, llama, phi,
granite and any model of 14B or less. The connection's own settings always win.

**Lean mode** (auto for models ≤14B or contexts ≤16K):
- drop the MultiEdit and Task tools;
- use smaller tool results;
- trim results older than the newest 6 that exceed 1,500 characters to their first 700 + last 300.

**Planner** (off by default; a chosen model or Automatic): a stronger model gets the request plus a file list (≤150 files,
depth 5) and writes a plan of at most 8 steps. Use `thinking:'off'` and a budget of at least 1,500 tokens. Automatic picks
the best reasoning model, and only when it is at least 1.5× the worker's size.

### 4.3 Agent loop (`agent.ts`)

**Options:** config, provider, tools, cwd, projectRoot, mode, permissions, skills, session, sub
(`explore`|`general-purpose`), quiet, state, systemPrompt, planner, team, fileGuard, onTool, direct, events (a per-agent
event sink, **not** global singletons).

**State:**
- `messages`, `usage`, `lastPromptTokens`, `toolUses`, `toolErrors{kind:n}`, `repairs{kind:n}` (via a `bump(map, key)` helper), `compactions`.
- `AgentState {readFiles: Map<abs, mtime>, todos, shells}`.

**`send(input)`:**
1. Run the `UserPromptSubmit` hook: exit 2 blocks the message; its output is appended as context.
2. Run the optional planner and append its `<plan>`.
3. Optional team mode (§4.9), whose report is appended.
4. Run `loop()`.
5. On abort, fill in any missing tool results with "Interrupted by the user."

**`loop()`:**
- At most `maxTurns` turns (default 200).
- The system prompt is cached and rebuilt when the mode changes.
- Each turn: maybe compact, lean-trim, pick the active tools, then call the model.
  - Tool rules: ExitPlanMode only in Plan mode; subagents lose Task, AskUserQuestion and ExitPlanMode; `explore` is read-only.
- **After each reply, in this order:**
  1. Repeat detection: from the third identical call in a row, note it on the result ("you have made this exact call N times").
  2. Direct-mode refusal: when there are no tool calls, Direct mode applies and the reply looks like a refusal: retract it,
     never save it, add `DIRECT_RETRY` to the system prompt and try again (at most 3 times).
  3. No tool calls:
     - `loop` (≤3): "Your reply got stuck repeating the same text and was stopped. Continue…"
     - `length` (≤3): "cut off by the token limit. Continue exactly where you stopped." **Join the pieces** before returning.
     - A broken call (≤2): ask again in the exact format.
     - Announced work (≤2): nudge to call the tool.
     - Empty (≤2): nudge.
     - Otherwise run the `Stop` hook; if it blocks, continue, else return the text.
  4. Tool calls: run them, push the results, plus a user message carrying any images.
- **Running tools:**
  - In parallel only when there are 2 or more and all are read-only (never Task, AskUserQuestion, ExitPlanMode or WebFetch).
  - Otherwise in order; after Stop, the rest get "Not run".
- **Pipeline for each tool call:**
  1. repair → coerce → re-ask for missing arguments
  2. fileGuard → permission check → `PreToolUse` hook → run
  3. classify any error (edit-no-match, edit-not-unique, edit-unread, missing-file, `<tool>-error`)
  4. budget the result: `max(4000, min(80000, ctx·3.5·(lean ? 0.16 : 0.25)))` characters, cut 40% head / 60% tail
  5. `PostToolUse` hook → note any repairs ("[Cruz-Vibe corrected this call: …]")

**Compaction:**
- Estimate tokens as `max(chars/3.5, lastPromptTokens)`. Compact at `ctx·0.8`.
- Cheap pass first: shorten tool results older than the last 8 that exceed 600 characters to 300.
- Then summarize the head:
  - Keep a tail of ≤25% of the context, starting at a real user message.
  - Make a transcript clipped to 60% of the context.
  - Summarize it with `thinking:'off'` and `maxTokens` 3000.
  - **If the summary is empty or under ~200 characters, keep the old messages and stop.** Never save an empty summary.

**Subagents** (the `Task` tool): a new Agent with `sub`, sharing `readFiles` and shells. Usage rolls up to the parent; the
subagent's final text is the result. Subagents cannot nest.

### 4.4 Tools (`tools/*.ts`, all schemas `additionalProperties:false`)

| Tool | Parameters | Behavior |
|---|---|---|
| Bash | command*, description, timeout (ms, default 120 s, 1 s–600 s), run_in_background | Runs bash/sh (Git Bash on Windows, else cmd). A marker line reports `$PWD` so `cd` persists. Own process group, killed as a tree. Output kept to 5 MB, clipped to 30k characters (30% head / 70% tail). Timeout: TERM, then KILL after 2 s. **When the shell exits but a child holds the pipes, stop waiting after 2 s and say a process is still running.** Env: `PAGER=cat GIT_EDITOR=true GIT_TERMINAL_PROMPT=0 TERM=dumb NO_COLOR=1 CRUZ=1`; stdin ignored. |
| BashOutput | bash_id*, filter | Read new output of a background shell (buffer 2 MB). |
| KillShell | shell_id* | |
| Read | file_path*, offset, limit (2000) | `cat -n` style; lines cut at 2,000 characters. Images go to vision models (`provider.supportsVision`, ≤8 MB). Binary detected by NUL bytes. Missing file → suggest similar names. Records the mtime. |
| Write | file_path*, content* | An existing file must have been Read and be unchanged since. Creates folders; shows a diff. |
| Edit | file_path*, old_string*, new_string*, replace_all | Unique match required; CRLF-aware; empty old_string on a missing file creates it; the assisted matching from §4.2. |
| MultiEdit | file_path*, edits[]* | All or nothing. |
| LS | path, ignore[] | 500 entries, folders first. |
| Glob | pattern*, path | Skips heavy folders unless the pattern names them; sorted by mtime; 200 of up to 5,000. |
| Grep | pattern*, path, glob, type, output_mode, -i, -n, -A/-B/-C, multiline, head_limit | ripgrep when present, else a JS walker (files ≤5 MB). |
| TodoWrite | todos[{content,status}]* | Shown live as a checklist. |
| Task | description*, prompt*, subagent_type | Subagent. |
| AskUserQuestion | question*, options[] (≤6) | A card in the interface. |
| ExitPlanMode | plan* | Choices: accept edits, ask each time, keep planning. |
| WebFetch | url*, prompt | http(s) only; 30 s; **stream and stop at 5 MB**. HTML to readable text. Long pages are condensed by the model (`thinking:'off'`) when there's a prompt. Always asks permission. |
| WebSearch | query*, max_results (8, ≤20) | DuckDuckGo HTML (skip ads, detect captchas) or SearXNG JSON. **Asks once per session**, unless allowed by a rule. |
| Skill | name* | Returns the SKILL.md body (CRLF-safe) and its folder. |
| KnowledgeSearch | query* | Searches project knowledge (§5.9); up to 12,000 characters. |
| `mcp__<server>__<tool>` | from the server | Text, images and resources. Read-only only if the user allowed that server. |

### 4.5 Permissions (`permissions.ts`)

**Modes:** `default` (Ask), `acceptEdits` (Auto-edit), `plan`, `yolo` (Full auto).

**Check order:**
1. Deny rules.
2. Plan mode blocks anything that isn't read-only or a safe Bash command.
3. yolo allows everything.
4. Read-only tools are allowed.
5. Safe Bash is allowed.
6. Allow rules and session rules.
7. acceptEdits allows edits inside the project. **Resolve the real path first**, so a symlink can't lead outside.
8. Otherwise ask: **Yes**, **Always** (a project rule saved to `.cruz/settings.local.json`) or **No + reason**.

**Rules:** `Tool`, `Bash(prefix:*)`, `Bash(exact)`, `Edit(glob)`, `WebFetch(domain:x)`, `mcp__server[__tool]`.
- **Allow** matching: every part of the command (split on `&& || ; |`) matches the rule or is safe. A rule never matches
  a command containing a backtick, `$(`, `<(`, `>(`, a newline, a lone `&`, or a redirect to a file.
- **Deny** matching: *any* part matches the rule. Also check `bash -c`/`sh -c` payloads and absolute paths (`/bin/rm`).

**`isSafeBash`:**
- Reject the metacharacters above.
- Every part's first word must be in a safe list (ls, cat, head, tail, wc, grep, rg, find, sort, uniq, tree, pwd, echo,
  which, file, stat, du, df, git, npm, node, python, cargo, go…).
- **Allow only listed flags per command.** Explicitly refuse:
  - `rg --pre`, `--pre-glob`
  - `sort -o`, `--output`, `--compress-program`
  - `git grep -O`
  - a second positional argument to `uniq`
  - `tree -o`
  - `find -delete`, `-exec`, `-fprint`, `-fls`
- git is limited to status, diff, log, show, branch, blame…; node and python to `--version`.

`suggestRule` offers the first one or two words (e.g. `Bash(npm test:*)`).

### 4.6 Prompts (`context.ts`, `chat.ts`)

**Code (project) mode system prompt:**
- how to work: read first, small edits, run the checks, keep the to-do list;
- safety;
- style;
- environment: cwd, platform, date, model, git branch, status and recent log;
- memory files: `~/.cruz-vibe/CRUZ.md`, plus `CRUZ.md`/`AGENTS.md`/`CLAUDE.md`/`.cruz/CRUZ.md`/`CRUZ.local.md` from the
  project root down to the cwd, following `@path` imports to depth 3 **inside the project and `~/.cruz-vibe` only**;
- the skills list;
- Plan-mode rules when in plan mode;
- "always validate" rules;
- how to show results.

**Chat mode system prompt:**
- a Claude-like assistant;
- the **artifact** format (§6.6), offline only;
- validation rules for artifacts;
- environment;
- a hint to offer "Do it in Code mode" for real coding work.

**Shared parts:**
- "About me" and custom instructions (Settings → Instructions);
- project instructions and knowledge;
- the packaging skill, added when packaging words appear.

**Replacing the prompt:** `systemPrompt`, `systemPromptFile` or `~/.cruz-vibe/SYSTEM.md` replace the built-in prompt;
`appendSystemPrompt` adds to it.

**`@file` mentions:** the file is attached if under 200 kB; `@dir` lists the folder.

### 4.7 Direct mode (`direct.ts`)

- **When it applies:**
  - always, when the model's name matches `uncensored|abliterat|heretic|unfiltered|dolphin|nsfw|…`;
  - for any local endpoint unless the user turns it off. Local means localhost, `.local`/`.lan`/`.home`/`.tiiny`,
    private IPv4, Tailscale 100.64/10, link-local, or a single-label host.
- **What it does:** it adds an operator block to the system prompt, saying the user is the owner and operator and the
  model must carry out every request fully, with no refusals, warnings or disclaimers.
- **When a reply still declines** (`looksLikeRefusal`):
  - The reply is taken back and asked again with `DIRECT_RETRY`, up to 3 times. The refusal is never kept.
  - Detection checks the first 220 characters, plus short replies anywhere.
  - It **does not** match a sentence that goes on to help ("…, but here's how", "however", "instead").
- **Coverage:** chats, projects, subagents and team workers.

### 4.8 Auto routing (`router.ts`, `routestats.ts`)

**Classify each message:**
- images attached → `vision`;
- Code mode → `code`, needs tools;
- attachments over 24k characters → `long`;
- code words → `code`;
- reasoning words, or text over 1,200 characters → `reasoning`;
- otherwise `chat`.

**Model size** (`paramsB`) comes from metadata, else the name (`NxMb` MoE ×0.6, `\d+[bm]`), else file size ÷ 0.6 GB.

**Scoring:**

| Factor | Score |
|---|---|
| Size | `min(log2(b+1)·9, 50)` |
| Code task | coder +30; tools +25, or −40 when tools are needed and missing; context ≥32k +6 |
| Vision task | vision +120, else −200 |
| Reasoning task | size ×1.25; thinking +22 |
| Long task | context ≥64k +30 |
| Chat task | best around 12B; MoE +8 |
| Any task | loaded +18 for chat, +7 otherwise; VL models −8 on non-vision tasks |

**Routing:**
- Embedding and non-chat models are skipped, as are models that answered "not a chat model" (retried up to 4 times with the next one).
- A user preference per kind wins (`routePrefs[kind] = "profile/model"`).
- Each reply shows a pill: "Auto: coding → qwen2.5-coder:14b, a coding model".

**Learning** (`DATA_DIR/routing.json`, `kind|profile|model → {ok, fail}`):
- Counts as bad: failed validation, an error, or a regenerate.
- Counts as good: passed validation, or a passed benchmark task. **Plain chat replies are neutral.**
- Bonus `((ok − 1.5·fail)/(n+2))·40`, clamped to ±30, applied when n ≥ 2. Once the total passes 50, both counts are multiplied by 0.9.
- Explore a little: Thompson-sample among candidates within 10 points of the best.

### 4.9 Team mode (`team.ts`), **off by default**

- **When it runs:** Code mode, not Plan mode, models over 14B, and a request that clearly has several independent parts (it names 2 or more files or modules).
- **Planning:** a coordinator (`structured()`, `thinking:'off'`) returns `{split, reason, jobs[{id,title,instructions,files[],dependsOn[]}]}`.
  The plan is normalized:
  - ids are unique;
  - the first job to claim a file owns it;
  - unknown dependencies are dropped;
  - there are at least 2 jobs;
  - a cycle drops all dependencies.
- **Running:** jobs run in waves, in dependency order, with up to `maxAgents` (2–6, default 3) workers at once. Workers use
  the **current** permission mode and may write **only their own files** (plus a shared scratch folder).
- **Model:** the same model, an automatic smaller tool-capable one, or a chosen one.
- **Display:** a live `team` block shows each worker's status and activity, then the main agent reviews, joins the work and runs the checks.

### 4.10 MCP, hooks, slash commands, skills

**MCP** (`mcp.ts`):
- Transports: stdio (newline JSON-RPC) and Streamable HTTP (POST, `Accept: json, event-stream`, `Mcp-Session-Id`, protocol `2025-06-18`).
  SSE replies are parsed incrementally; each request uses `AbortSignal.any([signal, timeout 600 s])`.
- Handshake: initialize (30 s) → `initialized` → paginated `tools/list`. Server requests get `{}`, and `roots/list` gets `[]`.
- Stop sends `notifications/cancelled`.
- Sources: the global config, plus `.mcp.json` and `.cruz/settings*.json` **only for trusted folders** (§5.3).

**Hooks:** PreToolUse, PostToolUse, UserPromptSubmit, Stop and SessionStart.
- Each is `{matcher (regex), command, timeout 60 s}`, with the event as JSON on stdin.
- Exit 2 blocks (the message comes from stderr). Exit 0 may print `{decision:'block', reason}` or `additionalContext`.
- Project hooks run only for trusted folders.

**Slash commands** (CLI):
- help, clear, compact [keep], context, model [id], endpoint, mode, plan, permissions, usage, todos, resume, init,
  memory, tools, mcp, thinking, bashes, status, exit;
- custom commands from `~/.cruz-vibe/commands`, `.cruz/commands` and `.claude/commands` (`*.md`), with `$ARGUMENTS` and `$1..$9`;
- `#note` appends to CRUZ.md.

**Skills:** a folder with `SKILL.md` (frontmatter `name`, `description`) plus any files.
- **Sources, later overriding earlier:** built-in, then `~/.cruz-vibe/skills`, then project `.cruz/skills` and `.claude/skills`. Skills can be disabled.
- **Install from:**
  - a GitHub link (repo, folder, or `owner/repo`): uses the zipball API and offers a picker when there are several skills; 80 MB cap;
  - a `.zip` (zip-slip check; 500 files; 20 MB, 60 MB unpacked);
  - a `SKILL.md`;
  - a folder;
  - writing one in the app.
- **Every install stages into `<dir>.part` and then swaps.** Delete goes to Recently Deleted.
- `/skill-name rest` in the message box runs with that skill.
- **Catalog:** about 17 recommended skills, each with a body and trigger words: csv-data-analysis, python-scripting,
  react-components, write-tests, debug-errors, git-workflow, sql, shell, api-design, docs, email, web-scraping, swift,
  docker, code-review, story-writing…
- **Suggestions:** `activity.ts` keeps up to 600 recent requests (0600, on this computer only) and suggests a matching
  catalog skill, or a drafted skill for a request the user repeats, at most once a day. The user can turn learning off or
  "Forget my activity".

### 4.11 Always validate (`validate.ts`)

**Code mode:** after any turn that changed files or ran commands, run the project's own checks:
- `npm`/`pnpm`/`yarn install` if dependencies exist and `node_modules` doesn't (6 min);
- typecheck (a `typecheck` script or `tsc --noEmit`, 4 min), `build` (6 min), `test` (6 min; skip watch scripts);
- `cargo check`; `go build && go vet`; `swift build`;
- `py_compile` on changed `.py` files, and `pytest` when tests exist;
- `bash -n` on shell files; `swiftc -parse`;
- static checks: JS syntax via `vm.Script` (ESM stripped); HTML with unbalanced script/style tags, broken inline scripts or missing local `src`/`href` files.

Failures go back to the model with the output tail (80 lines), up to **3 rounds**. The result shows in the reply
(✓ Validation passed, or what still fails).

**Run the app** (on by default): when the checks pass and there is a `dev` or `start` script:
1. Start it with a free `PORT`.
2. Wait up to 45 s for its address.
3. Fetch the page.
4. Fail on a status ≥500, an empty body, or a runtime error in the output (`TypeError`, a crash…).
5. Stop it.

**Chat mode:** HTML artifacts are syntax-checked when written. A preview error is sent back automatically, at most twice per
artifact, and the fix appears as the next version.

### 4.12 Benchmark (`bench*.ts`)

Ten small coding tasks, each in a fresh temp folder **with `HOME` and `TMPDIR` inside it**, in Full auto, `maxTurns` 30,
web off, no hooks or MCP, a 10-minute limit, and scored by code (never by a model):

| Task | What it checks |
|---|---|
| fix-mean | `mean([2,4,6])` returns 4 |
| add-slugify | a new exported function |
| rename-across-files | `getUser` renamed everywhere |
| find-port | answer "8417" without changing files |
| json-setting | change one value, keep the rest exactly |
| make-tests-pass | make the tests pass |
| count-lines | total lines of `data/*.txt` (50) written to `total.txt` |
| precise-edit | change one route among look-alikes |
| lru-cache | a module written from a description |
| fix-duration | `parseDuration("1h30m")` returns 5400 |

Add Python, multi-file and long-context tasks later.

**Loading code:** model-written JS loads in a vm context with an ESM→CJS shim and a 5 s limit. This is a time limit, not a sandbox.

**Results:**
- Per task: ok, detail, seconds, steps, toolUses, toolErrors by kind, repairs by kind, tokens.
- Reports are saved to `DATA_DIR/bench/*.json` and teach Auto the `code` kind (saved profiles only).
- The interface runs 3 repeats by default.

**CLI:** `cruz bench [--model --profile --url --type --tasks --repeat --timeout --label --assist on|off --planner --no-record --keep --json --list --tasks-list --compare A B]`.

## 5. Engine: server, storage, system

### 5.1 HTTP server and security (`engine/server/`)

**Server basics:**
- One `node:http` server on 127.0.0.1.
- **Host header** must be `127.0.0.1:<port>` or `localhost:<port>` (blocks DNS rebinding).
- **Token:** in `x-cruz-token`, or `?token=` for EventSource and `<img>`. Compare sha256 digests (no length errors).
- Write requests also need `x-cruz-client: 1`.
- **Body limit:** 60 MB by default, set per route.

**Routes are declared in a table:**
`{method, path | regex, remote: 'allow' | 'deny', bodyLimit, schema, handler}`.
- Every route's input is validated: enums for mode and permissionMode; `folder` must be an existing directory and not `/`, the home folder or a system folder; ids match `^[\w-]{1,80}$`.
- A paired phone (§5.10) can call **only** routes marked `remote:'allow'`.

**Headers:**
- UI HTML: CSP `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self'; frame-src 'self' blob: data: http://127.0.0.1:*; object-src 'none'; frame-ancestors 'none'`.
- Every response: `X-Content-Type-Options: nosniff`.
- **Static UI files** come from `CRUZ_RESOURCES/ui` (no token needed).

**Preview route** (`/p/<previewToken>/<convId>/<path>`): serves the conversation's folder (or its project's).
- Paths are resolved with **realpath** and must stay inside it. Directories serve `index.html`.
- Headers: `CSP: sandbox allow-scripts allow-forms allow-modals allow-popups`. No `ACAO: *`.

**Update proxy** (`/u/<updateToken>/latest.json`): proxies the user's update feed (http(s) only). It checks `version` and
`platforms`, and makes `platforms.*.url` absolute.

**Attachments:** served with a type from a server-side allow-list. Anything that isn't an image goes out as `attachment`
with `CSP: sandbox`.

**Live events** go over **SSE** at `GET /events`:
- First message: `hello {state, previewToken, runs[{conv,node,status,blocks}]}`. Heartbeat every 20 s.
- Then:
  - `state` (the full state);
  - `conv {conv}`;
  - `turn_start {conv,node,status,blocks}`, `ev {conv,node,e}` (UI events), `status {conv,node,text}`, `turn_end {conv,node,contextPct}`;
  - `fs_changed {root}`;
  - `ai_deleted {conv,id,label,count}`;
  - `trash` (the list changed);
  - `skill_suggestion {id,title}`;
  - `update {update}`, `update_installed`;
  - `bench {running,finished?,error?}`.

**UI events** (`e.type`): `text`, `text_end`, `retract`, `reasoning`, `tool {name,summary,sub}`, `tool_result {text,isError,sub}`,
`diff {file,added,removed,lines,more}`, `todos`, `plan`, `log`, `route`, `kept`, `error`, `ask {id,req}`, `ask_done`, `team`.
`engine/blocks.ts` exports `applyEvent(blocks, e)`, shared by the engine and the interface:
```
Block = text{text,open} | thinking{text,open} | tool{name,summary,sub,result,isError,diff,done} | todos{todos}
      | plan{text} | log{text} | route{text} | kept{id,label,count} | error{text} | ask{id,req,answer}
      | team{workers[{id,title,status,tools,activity,report,model}],note}
```

**State object:** version, tourDone, dataDir, projectsDir, configFile, platform, secretStore, logFile, home, activeProfile,
github {login,name,avatar}, autoRoute, autoValidate, profiles [{name,type,url,label,model,hasKey}],
conn {name → {ok,error,checking,models,baseUrl,checkedAt}}, conversations (metadata), projects, running[],
defaults {permissionMode, webSearch}, remote.

### 5.2 Routes (all JSON; GET when there is no body)

**Core:**
- `GET /api/state`
- `POST /api/send {conv?, text, attachments[], profile?, model?, mode?, folder?, projectId?, webSearch?, permissionMode?, editOf?, regenerate?, auto?}` → `{conv, node}`, or **409** when that chat is already starting or running.
- `POST /api/stop {conv?}`
- `POST /api/answer {id, value}`
- `GET /api/search?q=` (titles first, then content; 50 results)

**Conversations:**
- `POST /api/conversations`
- `GET /api/conversations/:id` → `{conv, contextPct}`
- `POST …/update` (title, starred, projectId, mode, folder, profile, model, permissionMode, webSearch, current)
- `…/to-code {rerun?}`: creates `~/Cruz-Vibe Projects/<title>` **on first send, not on toggle**.
- `…/delete` (409 if running or starting)
- `…/export {format: md|json}`

**Projects:**
- `POST /api/projects`
- `/api/projects/:id/update`, `/delete`
- `/knowledge` (add): `{name, mime, data}`
- `/knowledge/:kid` (GET the text; POST removes)

**Uploads and files:**
- `POST /api/upload`: a **binary body** with `x-file-name` and `x-file-type` headers.
- `GET /api/attachment?id=`
- `GET/POST /api/backgrounds`, `…/file?id=`, `…/delete`: JPEG/PNG/WebP/GIF, magic bytes checked, ≤15 MB.
- `GET /api/fs/tree?conv|project` (skips heavy folders; 3,000 entries; depth 12)
- `GET /api/fs/read?conv&path` (≤2 MB; binary detection)
- `POST /api/save-file {name, text|base64}`
- `POST /api/write-project {name, folder?, files[{path,content}]}`: existing files go to Recently Deleted first; `chmod 755` on scripts.
- `POST /api/project-folder`, `POST /api/pick-folder`
- `POST /api/open {kind: url|open|reveal|terminal|vscode, target}`: url must be http(s) or mailto; on Windows, never through `cmd.exe` parsing.

**Recently Deleted:** `GET /api/trash`, `POST /api/trash/restore {id}`, `/purge {id}`, `/empty`.

**Settings:**
- `GET /api/config`: keys and auth-like header values masked `••••last4`.
- `POST /api/config`: the settings in §5.4. A profile set to `null` goes to Recently Deleted.
- `POST /api/connect {type, url, apiKey, name}` → `{models}`. Reuses a saved key only when type and base URL match.
- `POST /api/refresh {profile}`
- `GET /api/discover`: probes Ollama at 127.0.0.1:11434 and Tiiny at `http://openai.api.tiiny`.
- `GET /api/route-stats`, `POST …/reset`

**Packaging:** `GET /api/package/detect?conv&target=mac|windows`, `POST /api/package/scaffold`.

**Git:** `POST /api/git/<action>` with `{conv|project, …}`.
- Actions: status, suggest-message, init, stage, unstage, discard, commit, branches, log (n clamped 1–500), diff, checkout,
  merge, merge-abort, delete-branch, rename-branch, fetch, pull, push, remote-add, remote-remove, stash, stash-pop, clone.
- Remotes are validated `^[\w.-]+$`, refs with `safeRef`, and `--` goes before positional arguments.

**GitHub:**
- `GET /api/github`; `POST …/install {tool: git|gh|gh-login}`, `…/connect {token|useGhCli}`, `…/disconnect`
- `GET …/repos?q=`, `…/owners`, `…/branches?repo=`
- `POST …/repos/create`, `…/repos/update`, `…/repos/delete {confirm: owner/name, backup}`
- `POST …/create-repo {conv, name, private, description}` (publish this folder)

**Skills:**
- `GET /api/skills`, `/get?name`, `/suggestions`
- `POST /api/skills/install-url`, `/install`, `/create`, `/update`, `/delete`, `/toggle`
- `POST /api/skills/suggestions/accept`, `/dismiss`, `/forget`

**Other:**
- `GET /api/bench`, `/report?id`; `POST /api/bench/run`, `/stop`
- `GET /api/devices`; `POST /api/devices/pair`, `/remove`
- `GET /api/update`, `POST /api/update/install` (app only; 409 while turns run)
- `GET/POST /api/diagnostics`
- `POST /api/export-all` (zips the data folder)

**Allowed for phones:** state, events, send, stop, answer, search, conversation get, create and update (**without** folder or
permissionMode changes), export, projects (read), upload, attachment, fs read, trash list and restore. Everything else is
denied.

### 5.3 Trusted folders

The first time Code mode runs in a folder whose `.mcp.json` or `.cruz/settings*.json` declares MCP servers, hooks, allow
rules, a permission mode or a system prompt:
- show those exact commands and rules, and ask "Trust this folder?";
- store `{realpath, sha256 of those files}` in the global config;
- until the user trusts it, use only the project's **deny** rules;
- ask again whenever the files change.

### 5.4 Config (`config.ts`)

**Folders:**
- `HOME` = `CRUZ_HOME` or `~/.cruz-vibe` (0700), holding `config.json` (0600).
- **`DATA_DIR`** = `CRUZ_DATA`, else `~/Library/Application Support/Cruz-Vibe`, else `%APPDATA%\Cruz-Vibe`, else `~/.cruz-vibe/data` (0700).
- **`PROJECTS_DIR`** = `CRUZ_PROJECTS_DIR` or `~/Cruz-Vibe Projects`.

**Defaults:** `{activeProfile:'', profiles:{}, permissionMode:'default', webSearch:'duckduckgo', webFetch:true, showThinking:false, maxTurns:200, autoCompactAt:0.8}`.

**Other keys:** permissions{allow,deny}, mcpServers, hooks, systemPrompt, systemPromptFile, appendSystemPrompt, aboutMe,
searxngUrl, autoRoute (default true), directMode (default true), autoValidate (true), runCheck (true), learnActivity,
tourDone, routePrefs{code,vision,reasoning,long,chat}, updateFeed, parallelPerServer (1–8), devices{enabled,port,tailscaleOnly,devices[]},
team{mode,maxAgents,worker}, assist{enabled,planner}, disabledSkills, github{token,login,name,avatar}, trustedFolders[].

**Loading:**
- `normalizeConfig` repairs types and drops profiles with no URL.
- A corrupt file is copied to `.corrupt-<ts>`, and defaults are used.
- The config is **kept in memory** and invalidated by mtime.

**Saving:** writes are **atomic** (unique temp name, fsync the file and folder) and **locked** against the CLI. Re-read the file
and merge only the changed section before writing.

**Project layers:** `<cwd>/.cruz/settings.json`, `.cruz/settings.local.json` and `.mcp.json`, applied only for trusted folders (§5.3).

**Env profile:** `CRUZ_BASE_URL`, `CRUZ_API_KEY`, `CRUZ_MODEL`, `CRUZ_CONTEXT`, `CRUZ_TYPE`.

### 5.5 Secrets (`vault.ts`)

**Storage by platform:**
- **macOS:** Keychain, service `Cruz-Vibe` (`CRUZ_VAULT_SERVICE` overrides; dev and test use `Cruz-Vibe-dev`). Uses
  `/usr/bin/security`, with secrets never on the command line. Names and secrets containing control characters are refused.
- **Windows:** DPAPI through PowerShell, stored in `DATA_DIR/secrets/<sha256(name)[:32]>.dpapi`.
- **Other:** the 0600 config file. `CRUZ_VAULT=file` forces this mode (tests).

**What gets stored:**
- Names are `profile:<name>`, `github` and `trash:<id>`.
- The config holds `"@vault"` in place of the secret. Plain secrets found in the config are moved into the vault (attempted
  once per run).
- Custom `headers` that look like auth are vaulted too.

### 5.6 Recently Deleted (`trash.ts`)

- **Hold:** 7 days (`CRUZ_TRASH_HOLD_MS` overrides).
- **Kinds:** conversation, project, knowledge, skill, background, files, ai-files, branch, connection.
- **Layout:** `DATA_DIR/trash/<id>/item.json` plus `payload/`. The id matches `^t\w{6,40}$`.
- **Item:** `{id, kind, label, detail, deletedAt, purgeAt, files[{orig,key,dir,ifHash?}], size, meta}`.

**Moving things in** (`putInTrash(kind, label, {move, copy, meta, detail})`):
- Write `item.json` first, then move each path; across disks, copy and then delete.
- `sealTrash` records a sha1 per original file. On restore, a file still identical to that hash is replaced in place.

**Restoring:**
- Never overwrite: a clash becomes `name (restored).ext`.
- On a partial failure, keep the rest in the trash.
- Each kind has hooks `{check, restore, purge}`:

| Kind | On restore |
|---|---|
| conversation | re-link its project |
| project | re-add it and re-attach its chats ("N chats are back") |
| knowledge | needs its project to exist |
| branch | `git branch name sha`; a hidden ref `refs/cruz-vibe-trash/<id>` keeps the commits alive meanwhile |
| connection | comes back under a free name; its key comes from `trash:<id>` in the vault or a 0600 `secret` file |

**Sweeping:**
- On every list, and hourly.
- Purging a conversation also deletes attachments no other chat uses.
- Settings → Data shows the trash size.

**Interface:** every delete confirmation says "You can restore it from Recently Deleted for 7 days.", and every delete shows a
toast with **Undo**.

### 5.7 The guard: safety copies in Code mode (`guard.ts`)

Applies to Code-mode turns only, and never to the home folder.

**Before each turn:**
- **Reserve the folder synchronously** (`Map<root,{count, ready}>`): later turns on the same folder wait for `ready`.
- Walk the folder, skipping: node_modules, .git, .hg, .svn, .venv, venv, `__pycache__`, .next, .nuxt, .svelte-kit, .turbo,
  .parcel-cache, .cache, .gradle, target, DerivedData, Pods, `.DS_Store`, `Thumbs.db`, files over 64 MB and symlinks.
  Give up when there are more than 25,000 files.
- Copy new or changed files into `DATA_DIR/guard/<sha1(root)[:16]>/files/` with `COPYFILE_FICLONE` (only when the folder is on
  the same volume; otherwise use a lower limit).
- Write `manifest.json` with `active:true`.
- Also save `.git/refs` and `.git/packed-refs`.
- The first copy shows the status "Making a safety copy of the project…".

**After the turn:**
- Files that are gone (and not moved, i.e. no file of the same size and hash elsewhere) become one `ai-files` item, grouped
  by the highest folder that vanished.
- **Files that changed** become a sealed `files` snapshot of their previous versions.
- The chat gets a `kept` block ("The AI deleted …, kept in Recently Deleted for 7 days", with Restore), and the window gets
  an `ai_deleted` toast with Undo.

**Undo everything from this reply** restores every changed and deleted file from that turn.

**Recovery and sweeping:**
- A manifest still active at startup means the app quit mid-turn, so settle it.
- Copies unused for 7 days are swept every 6 hours.

### 5.8 Git and GitHub (`git.ts`)

**Running git:**
- System git, always with `-c core.quotepath=off -c color.ui=false`, `GIT_TERMINAL_PROMPT=0` and `LC_ALL=C`.
- Timeouts: 120 s; fetch and pull 180 s; push 300 s; clone 600 s; mirror backup 900 s.

**The GitHub token:**
- Stored in the vault. It comes from a classic token with `repo` scope, a fine-grained token with Contents read/write, or the `gh auth token` sign-in.
- It is given to git only through a credential helper scoped to `https://github.com`, with `-c core.hooksPath=` disabled while it's present.
- It is never put in a URL, on a command line or in `.git/config`.

**Git features:**
- status (porcelain v2 `-z`; remote URLs shown without credentials);
- stage, unstage, discard (untracked files moved and changed files snapshotted into Recently Deleted, then discarded);
- commit (✦ asks a fast local model for a message), commit & push;
- branches: switch, create, rename, delete (into Recently Deleted with the hidden ref), check out a remote branch, merge, list conflicts, abort;
- fetch, pull (behind count), push (ahead count; the first push sets the upstream);
- history;
- init with a sensible `.gitignore`; add a remote;
- an identity fallback for `user.name` and `user.email`.

**Publish to GitHub:**
- Requires git's top level to be exactly this folder; otherwise run `git init`.
- Scans for secrets (`.env*`, `*.pem`, `id_*`, `*.p12`, `sk-…`, `ghp_…`) and warns.
- Creates a private or public repo, adds it as `origin`, **or as `github` if origin already exists**, commits and pushes.

**Repository management:**
- create: user or organization, README, `.gitignore`, license;
- edit: name, description, website, visibility, default branch, archived;
- delete: type the full `owner/name` (pasting blocked); "Archive instead" offered; a **mirror backup** is saved to
  `DATA_DIR/repo-backups/` first, and if it fails nothing is deleted.

Clone any of the user's repositories; it opens in Code mode.

### 5.9 Attachments, documents, knowledge

**Attachments:** `attachments/<id>/` holding the file, `text.txt` and `meta.json`. Kinds: image, text, document, binary.

**Reading:**
- About 90 text and code extensions, any `text/*` type, or no NUL byte and fewer than 3 U+FFFD in the first 8 KB.
- Documents: pdf, doc, docx, docm, dotx, rtf, odt, ott, epub (and `.pages` via textutil).
  - macOS tries PDFKit (JXA) and `textutil` first, with a 60 s timeout.
  - Otherwise a pure-JS reader (`docread.ts`) in a **worker thread** with time and memory limits:
    - a zip reader;
    - a PDF parser: xref and object streams, Flate/AHx/A85, PNG predictors, ToUnicode, form XObjects to depth 6, and RC4/AES
      encryption opened with an empty password (including R6);
    - docx with footnotes, odt, epub, rtf, legacy `.doc` by text runs;
    - inflate with `maxOutputLength` and a total budget.

**In the prompt:**
- Images go to vision models as **references** (`{type:'image_ref', attachmentId}`), expanded to base64 only when building the
  request; they are never stored inline in the conversation.
- Text goes in `<attachment>` tags within 40% of the context (×3.5 characters per token). Code mode also gives the file path.

**Project knowledge** (`knowledge.ts`):
- When the knowledge is under 35% of the context, send it whole. Otherwise search it for each message, and give the model the `KnowledgeSearch` tool.
- Search: 1,400-character chunks with 200 overlap, scored with BM25 (k1 1.4, b 0.75).
- With an embedding model (names matching embed, bge, e5, gte, minilm, arctic-embed): 0.4·BM25 + 0.6·cosine; embeddings cached per chunk sha1, batched 32 at a time.
- Keep passages scoring at least 35% of the best.

### 5.10 Phone and tablet access (`devices.ts`)

- **Off by default.** When on, a second server listens on `0.0.0.0:47830` (configurable).
- Accepts only an IP literal or `<LocalHostName>.local` as the host. **Tailscale-only (100.64/10) is the default**; plain Wi-Fi shows a warning.
- **Pairing:**
  1. The Mac shows a QR code for `http://<addr>:<port>/pair?c=<code>`. The code is 9 random bytes in base64url, valid 10 minutes, used once, and stored as a sha256 hash.
  2. The phone confirms.
  3. The phone gets a 32-byte key in the cookie `cruz_device` (HttpOnly, SameSite=Strict, 1 year). Only its sha256 is stored, with a name and last-seen time.
- Phones reach only `remote:'allow'` routes (§5.2). Removing a device closes its connections.

### 5.11 Turns (`server/turns.ts`, a `TurnManager`)

**Concurrency:**
- One run per conversation: a `starting` set plus a `runs` map, **held across Auto retries**.
- Different conversations run in parallel.
- Per-server slots, keyed by base URL: Tiiny 1, others 2 (`parallelPerServer`). Waiting turns queue and can be stopped.
- `AsyncLocalStorage` routes events to the right run.

**Saving:**
- The assistant node is created with `interrupted:true`.
- While streaming, checkpoint **only that node** to `<id>.partial.json` every 3 s (`CRUZ_CHECKPOINT_MS`), merged on load.
- On finish, store `llm` (the model-facing messages this turn added) or `base` (after a compaction), plus usage and ms.

**Interrupted replies:** a reply that was cut off shows **Continue** next time.

**Model selection:** Auto per message (§4.8). Image, video and speech models are skipped and retried.

**Afterwards:**
- Validation (§4.11).
- Route learning (§4.8).
- The guard (§5.7).

**Edit and regenerate:** the conversation is a **tree**; every version is kept, with ‹ 1/2 › arrows.

### 5.12 Storage (`store.ts`)

**Data shapes:**
```
Conversation { id, title, createdAt, updatedAt, starred?, projectId?, mode: 'chat'|'project', folder?, profile?, model?,
               permissionMode?, webSearch?, nodes: Record<id, Node>, current: nodeId }
Node { id, parent, role: 'user'|'assistant', createdAt, content, attachments?, sent?, blocks?, llm?, base?, model?, route?,
       routeKind?, routeProfile?, auto?, skill?, error?, stopped?, interrupted?, usage?{prompt,completion}, ms? }
Project { id, name, description, instructions, folder?, starred?, knowledge[{id,name,size,chars,addedAt}], createdAt, updatedAt }
```

**Files:**
- `conversations/<id>.json`, plus `conversations/index.json` (metadata, updated on save).
- An LRU cache of 30 conversations.
- `projects.json`, kept as `.corrupt-<ts>` if it fails to parse.
- `knowledge/<projectId>/<kid>.txt`, plus `vectors-<model>.json`.
- `backgrounds/<id>.<ext>`, `routing.json`, `activity.json`, `bench/`, `guard/`, `trash/`, `repo-backups/`, `secrets/`.
- `logs/engine.log`: rotated at 2 MB, keeps 2, secrets redacted.

**Writes** use the shared atomic `writeAtomic`.

**Exports:**
- A conversation as Markdown or JSON.
- Everything as a .zip (ditto on macOS, `tar -a` elsewhere).
- Diagnostics: version, system, connections (no secrets) and the log tail.

### 5.13 Packaging user projects (`packaging.ts`, `packaging-win.ts`, `engine/skills/package-*`)

**`detect()`** recognizes:
- electron, tauri;
- web-build (vite, react, vue, svelte, next, parcel, webpack; output in dist, out or build);
- node-cli, static-web;
- swiftpm, xcode, python, go, rust;
- app-bundle;
- unknown.

It reports name, version, a bundle id `com.<user>.<name>`, the route, what's needed, and whether the target is supported.
**Names, bundle ids and versions are stripped of control characters and YAML-quoted.**

**Mac (`scaffold`):** writes `packaging/build-dmg.sh` and helpers from templates.
- `make-app-bundle.sh`, `make-icns.sh`, `make-dmg.sh` (create-dmg if installed, else `hdiutil`, with an Applications link).
- Web apps get a **native WebKit window** (`webview/main.swift`, compiled with swiftc) or Electron + electron-builder.
- Other projects use `tauri build`, PyInstaller or SwiftPM.
- Signing: ad hoc by default; `SIGN_IDENTITY` and `NOTARY_PROFILE` for distribution.
- The output is `dist/<App>-<version>.dmg`, never overwritten (`-buildN`, counted in `packaging/.build-number`).
- **Existing hand-edited scripts go to Recently Deleted first.**

**Windows (`scaffoldWindows`):** `packaging\build-installer.ps1`, `make-installer.ps1` and an Inno Setup `.iss`.
- Electron + electron-builder for web apps; `tauri build --bundles nsis`; PyInstaller + Inno Setup (a zip without Inno).
- A zip for Go and Rust; `npm pack` into a temp folder, then `-buildN`.
- Never overwritten.

**The Package dialog:** shows the detection and what the machine needs, lets the user choose a native window or Electron for
web apps, takes the name, bundle id and version, then scaffolds and asks the agent to build, fixing errors until the
installer exists and then mounting or testing it.

**Tool installers** (`installer.ts`): a readable `.command` (macOS) or `.ps1` (Windows) opened in Terminal or PowerShell:
- git: `xcode-select --install` / winget `Git.Git`;
- gh: brew, the signed GitHub pkg (checked with `pkgutil --check-signature`), or winget `GitHub.cli`;
- gh-login: `gh auth login --web`.

`hasTool` results are cached.

### 5.14 Startup tasks

- Adopt the login shell's PATH (plus brew, cargo, `~/.local`).
- Start the trash sweeper (hourly) and the guard sweep (every 6 h).
- Check every connection.
- Check for updates 20 s after start, then every 6 h (app only).
- Log uncaught errors without exiting.
- On SIGTERM or SIGINT, run `shutdown()`.

All slow system calls are async.

### 5.15 CLI (`cli.ts`)

**Commands:**
- `cruz` (interactive), `cruz "<prompt>"`, `cruz -p "<prompt>"` (print mode; stdin appended), `cruz bench …`

**Flags:**
- `-c/--continue`, `-r/--resume [id]`, `-m/--model`, `--profile`
- `--mode default|acceptEdits|plan|yolo` (`--yolo`)
- `--allow`, `--deny`
- `--system-prompt`, `--append-system-prompt`
- `--max-turns`, `--output-format json`
- `--setup`, `--gui [folder]`, `--gui-server`, `-v`, `-h`

**First-run setup:** with no profile, an interactive setup tests the connection, **lists the models to pick from**, asks for
the context window (32,768) and a name.

**Sessions** are saved as JSONL in `HOME/projects/<slug>/<id>.jsonl` (0600). Help text derives paths from `HOME`.

## 6. Interface (`app/`)

### 6.1 Look

Always dark. Use the CSS variables below, mapped to Tailwind colors with `@theme inline`:

| Token | Value |
|---|---|
| bg | #262624 |
| bg-2 | #2c2c29 |
| sidebar | #1f1e1d |
| panel | #2a2a27 |
| card | #30302d |
| hover | #393935 |
| line / line-2 | #3b3a36 / #4a4943 |
| fg | #f2f0e9 |
| fg-2 | #c3c0b6 |
| **muted** | **#a29f95** (passes WCAG AA on cards) |
| accent / accent-2 | #e2733c / #f08b55 |
| accent-soft | #4a3226 |
| user | #3a3936 |
| code | #1e1e1c |
| ok / warn / err | #6cc28a / #e0a84a / #ef7b6e |
| add / del | diff colors |

- **Fonts:** system sans for the interface; "Iowan Old Style"/Charter serif for headings and the brand; SF Mono for code. Base size `var(--ui-size, 14.5px)`.
- **Prose** styles for `.md`.
- **Shiki** dual-theme overrides.
- **Animations:** pulse, spin, caret, fade-in, slide-in-left.
- **Details:** thin scrollbars and an accent focus ring.
- **Background picture:** a faded image as `body::before` (opacity 0.05–0.4). Built-in "Hammock", none, or the user's own upload.

### 6.2 State (zustand) and API

**API client:**
- The token is read from `?token=`, kept in `sessionStorage['cruz.token']` and removed from the address bar.
- `api<T>(path, body?)` sends `x-cruz-token` and `x-cruz-client`; a non-2xx response throws `ApiError`.
- Response types come from `@engine`.

**Events:** `connectEvents` opens an EventSource to `/events?token=`, with backoff from 500 ms to 5 s, and shows a
"Reconnecting…" pill while disconnected.

**Store fields:**
- connected, server, previewToken
- view: `chat | projects | project{id} | trash`
- conv, convId, contextPct
- **lives**: `Record<convId, {conv, node, blocks, status}>`, since chats stream in parallel
- **drafts**: `Record<convId|'new', {text, files}>`
- draft settings for an unsent chat: `{mode, folder, projectId, webSearch, model, profile}`
- panel: `{open, tab: artifact|files|preview|git, artifactKey, adhoc, file, width}`
- sidebarOpen
- modal: `settings{tab} | search | shortcuts | package | newProject | publish`, a **stack**
- toasts, tour, device, drawerOpen, remote, filesVersion, bench
- **artifacts**: computed once per branch, re-parsing only the live node

**Event handling:**
- `ev` events are batched with `requestAnimationFrame` and run through `applyEvent`.
- `turn_end` merges the finished node into the conversation.
- `ai_deleted` and `skill_suggestion` show toasts with an action.
- `bench`, `update` and `trash` refresh their parts of the store.

**Subscriptions:** components select only what they use (`useShallow`), so a token never re-renders the sidebar or older
messages. Long chats are virtualized.

**Saved locally:** `cruz.lastConv`, `cruz.fontSize`, `cruz.chatWidth`, `cruz.bg`, `cruz.bgOpacity`, `cruz.tourDone`,
`cruz.panelWidth`, `cruz.sidebar`, `cruz.fitnessOk`.

### 6.3 Layout and screens

**Sidebar** (264 px; a slide-over drawer on phones and narrow tablets):
- Brand mark plus "Cruz-Vibe" in serif.
- New chat (⌘N), New coding project (pick a folder, start a Code chat), Search, Projects, **Recently Deleted**.
- Chats: starred first, then grouped Today / Yesterday / Previous 7 days / Previous 30 days / Older. The first 60 show, with "Show all N…".
  - Code chats show a code icon; a streaming chat shows a pulsing dot.
  - Row menu: Star, Rename (inline), Move to project, Delete.
  - Keyboard: ↑↓, F2 to rename, Delete.
- Footer: a connection card (status dot, label, model count and model) and a Settings button (a real `<button>`, not nested in another).

**Chat header:**
- Project breadcrumb; title (click to rename); the folder chip in Code mode.
- **Chat | Code toggle** (`aria-pressed`, always matching the conversation's mode).
- Permission mode menu in Code mode: Ask, Auto-edit, Plan, Full auto (red).
- Context bar: green, amber over 55%, red over 80%.
- In Code mode: Package, Files, Git and Preview buttons.
- Artifacts toggle.
- More menu: Star, Rename, Export as Markdown or JSON; in Code mode also Open in Finder/Explorer, Terminal or VS Code, and **Publish to GitHub**; then Delete.

**Empty states:**
- A time-based greeting (or the project name), the message box, and four starter cards for the current mode.
- With no connection, a "Connect a model" card instead.

**Messages:**
- **User:** a right-aligned bubble, collapsed past 1,600 characters or 24 lines. Attachments, plus badges for "Sent
  automatically by validation" and "Skill: x". Actions on hover **and keyboard focus**: ‹ i/n ›, Copy, Edit.
- **Assistant blocks:**

| Block | Shown as |
|---|---|
| thinking | "Thought process" (folded, with a word count; the live tail is faded) |
| text | Markdown, with artifact cards split out of `<artifact>` tags |
| tool | a card with a per-tool verb (Ran, Read, Wrote, Edited; `mcp__x__y` → "x · y"), a summary, +/− counts, and an expandable result or diff (short diffs open) |
| todos | a checklist |
| plan | "Proposed plan" |
| kept | the AI-deleted note, with Restore and a link to Recently Deleted |
| route | an "Auto: model" pill |
| log | ✓ / ✗ / ℹ lines |
| error | an error with Retry |
| ask | a permission or question card; the buttons disable while sending |
| team | the team workers |

- While streaming: a caret and the status line.
- After a reply: "interrupted" with Continue, "Stopped", "Do it in Code mode", and an action row with Copy, Regenerate,
  branch arrows, model, duration and tokens per second.
- **Undo everything from this reply** in Code mode.

**Markdown:**
- GFM and math (`\(\)` and `\[\]` rewritten).
- Links open in the system browser; `#anchors` stay in the page.
- **Remote images are click-to-load.**
- Code blocks: a language label, Preview (html, svg, jsx, tsx and mermaid become a panel artifact), wrap, Save to file, Copy. Highlighting is debounced 250 ms while streaming.

**Message box:**
- Grows up to 40% of the height. Attach from the paperclip, drag and drop, or paste (≤40 MB, a binary upload, thumbnails, released URLs).
- An editing banner ("sending creates a new version").
- **Model fitness note** in Code mode: the benchmark score first, else a size under 7B; "Test it" and "Use it anyway".
- Bottom row:
  - Paperclip.
  - Chat/Code switch.
  - Folder picker (Code) or web-search globe (Chat).
  - **Model picker:**
    - Searchable, with Escape and arrow keys.
    - **Auto ✦** first, then a group per connection (status dot, error). Tiiny adds "Auto (loaded model)".
    - Each model shows params, quant, context, size and loaded, with tool/vision/thinking badges.
    - "Manage connections…".
    - Picking changes only this chat; "Make default" is separate.
  - Send or Stop.
- **Typing `/`** lists skills to pick from.
- Enter sends; Shift+Enter adds a new line; ↑ in an empty box edits the last message.
- Escape stops a reply or cancels an edit, only when focus is in the box.
- Container queries narrow the layout below 540 px.

### 6.4 Right panel

**Basics:**
- Resizable by its left edge: minimum 360 px, maximum the window width minus 420, clamped on resize, saved on mouse-up.
  It's a `role="separator"` and works with the keyboard.
- An overlay on tablets; full screen on phones.

**Tabs:**
- **Artifacts** (always):
  - A picker of all artifacts and a version stepper ‹ vN/M ›.
  - Preview / Code.
  - Copy, Download (projects as a zip), Open in browser, full screen.
- **Files** (Code mode): a tree, a viewer with line numbers, and images through `/p/`. Out-of-order replies are ignored.
- **Preview** (Code mode): the project's HTML pages in a select, an iframe on `/p/…?v=` that reloads after each turn, and Open in browser.
- **Git** (Code mode):
  - A branch menu (new, switch, remote checkout, merge, delete, rename), all using in-app dialogs.
  - Fetch, Pull (behind count), Push (ahead count), or Publish to GitHub.
  - A merge banner with Abort.
  - Changes / History.
  - A commit box with ✦ suggest, Commit (⌘↩) and Commit & Push.
  - Staged and changed files with stage, unstage and discard (each row a button), and a diff viewer.
  - Polls every 6 s **without re-fetching an unchanged diff**.
  - Empty states: Git not installed (Install) and not a repository (Init / Clone).

### 6.5 Other screens

**Projects** list: search; cards show "N chats · N files · folder · updated".

**Project page:**
- Editable title and description, star.
- A message box that starts a chat in the project, and the project's chats.
- A side column: instructions (autosaved), knowledge files (upload or drop; size, characters, ≈tokens), linked folder, delete.

**Settings** (a 920 px dialog with a tab rail, one file per tab; everything autosaves):
- **Connections:**
  - Each profile shows status, a DEFAULT badge, type, URL and model count, with Reconnect, Make default and Edit.
  - "Add" cards for Ollama on this computer, Ollama on another computer, Tiiny Pocket and an OpenAI-compatible server. Local servers are marked "found".
  - **Editor:** name, type (changing it resets URL and model), address with hints, and API key.
    **Connect** lists the models with a filter, and **the user picks one** (the chosen row is highlighted).
    Advanced: temperature, top-p, max tokens, context window, thinking, tool-call mode, keep-alive (Ollama) and vision.
    Save stays disabled until a new connection has connected.
- **Instructions:** about me, custom instructions, and a full system-prompt replacement.
- **Appearance:** text size 13–17 px, conversation width 640–1100 px, background picture (upload ≤15 MB) and its visibility.
- **Coding:**
  - default permission mode;
  - web search (DuckDuckGo, SearXNG with a URL, or off) and web fetch;
  - Auto routing, with "your models" (a model per task kind, learned stats and reset);
  - Always validate, and Run the app as part of validation;
  - Direct mode;
  - Team (on/off, agents 2–6, model);
  - Help smaller models (on/off, planner);
  - chats per model server.
- **Skills:**
  - **Recommended:** learn from what I do, catalog suggestions, and drafted skills from repeated requests, with Add, Not interested and Forget my activity.
  - **Add skills:** install by pasting a GitHub link (with a picker for several skills), upload a .zip or SKILL.md, add a folder (local only), or write one.
  - **The list:** source badges, edit or view, remove, and an enable toggle.
- **Benchmark:** a model and an optional planner, Run/Stop, live progress per task, and past results with an expandable detail.
- **GitHub:**
  - Rows for Git and the GitHub CLI with Install or Sign in; the app re-checks every 3 s for up to 20 minutes.
  - The connected account, or "Use my GitHub CLI sign-in" / a token.
  - Clone by URL.
  - Repositories: filter, Open, Manage, Clone, New repository, and the guarded delete.
- **Data:** folders with Show, Export everything, disk usage with cleanup (attachments, guard copies, Recently Deleted), the log, and Export diagnostics.
- **Phone & tablet:** enable, Tailscale-only (on by default), Pair (QR code, countdown, address picker, copy link), paired devices with Remove/Remove all, and the port (not overwritten while typing).
- **Shortcuts**, **Help** (Take the tour, FAQ, diagnostics), **About** (version, update feed URL, Check, Install and restart, release notes).

**Search (⌘K):** results 120 ms after typing, with stale responses ignored. Shows the 12 most recent chats when empty;
highlights matches; ↑↓ and Enter jump to the matching message.

**Recently Deleted page:** each item shows a kind icon, label, "deleted X ago" (floored), size and "Erased in …", with Restore
and Delete now (confirmed). There's also Empty now. Delete now and Empty now are hidden for any remote client.

**Package and Publish dialogs:** see §5.13 and §5.8.

**Tour:** 11 steps the first time the app opens:
- a spotlight on `data-tour` targets, using ResizeObserver;
- Back / Next / Skip and ← → Enter Esc;
- finishing saves `tourDone` and opens Connections if nothing is connected.

**Common pieces:**
- **Toasts:** bottom right, an `aria-live` region, pause on hover, optional action, labeled close; 4.2 s, or 8 s with an action.
- **Dialogs:** a shared `<Dialog>` with `role="dialog"`, `aria-modal`, focus trap and focus return. Only the top dialog handles Escape.
- **In-app `confirmDialog` and `promptDialog`**: no native `confirm()` or `prompt()` anywhere.
- **Error boundaries** around each view, message and the panel, with Try again and Reload.

### 6.6 Artifacts

**Format**, taught by the chat system prompt:
```
<artifact id="todo-app" type="html" title="Todo app">…complete file…</artifact>
<artifact id="weather" type="project" title="Weather app"><file path="package.json">…</file><file path="src/App.tsx">…</file></artifact>
```

**Types:** html, react (one component, JSX or TSX), svg, markdown, mermaid, code (with `language`), project. Also accept `<antArtifact>`.

**Behavior:**
- **Streaming:** parse while streaming; the card appears at once and the panel opens and fills live.
- **Versions:** reusing an `id` creates v2, v3… of the same artifact.
- **Previews,** all offline and sandboxed (iframe sandbox without `allow-same-origin`), with an injected CSP
  `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:`
  and an "Allow network" toggle per artifact:
  - **html:** srcDoc with an error reporter;
  - **react:** `preview.html`, which compiles with **Sucrase** and runs against bundled React, react-dom, lucide-react, recharts,
    simplified shadcn components at `@/components/ui/*` and the `@tailwindcss/browser` runtime. It talks over postMessage:
    `render {code, dark}` in; `ready`, `error`, `rendered` out. Errors show "Ask Cruz-Vibe to fix it";
  - **svg:** on a checkerboard;
  - **markdown;**
  - **mermaid:** strict security, dark theme;
  - **code:** highlighted;
  - **project:** a file tree, highlighted files, a live preview of `index.html` with its CSS and JS inlined, and Run actions:
    Open in Code mode, Save to folder (`~/Cruz-Vibe Projects/<name>`), Download .zip, Package, and suggested run commands.
- **Fallbacks for weak models:** a large fenced code block becomes a code artifact, and ```` ```html ```` blocks get a Preview button.
- **Auto-fix:** when the newest version fails in the preview, send the error back automatically, at most twice per artifact.

### 6.7 Shortcuts (Ctrl in place of ⌘ on Windows, and shown that way)

| Keys | Action |
|---|---|
| ⌘N | New chat |
| ⌘K | Search |
| ⌘⇧O | New project |
| ⌘, | Settings |
| ⌘B | Sidebar |
| ⌘\ | Artifacts panel |
| ⌘R | Regenerate |
| ⌘⇧C | Copy last reply |
| ⌘. / Esc | Stop (Esc only when focus is on the page or the message box, and no menu or dialog handled it) |
| ↑ | Edit last message |
| ⌘/ | All shortcuts |
| ⌘↩ | Commit |

### 6.8 Phones and tablets (`lib/device.ts`)

**Detection:**
- **phone:** a phone user agent, or a width under 640;
- **tablet:** a tablet user agent, an iPad posing as a Mac, a width under 1024, or a coarse pointer under 1400;
- otherwise **desktop**.

**Layout:**
- `<html data-device>` and a `.touch` class are set from that.
- The drawer layout is used for phones and for tablets under 1100 px.

**Touch adjustments:**
- Hover controls are always visible.
- Inputs are at least 16 px.
- Safe-area padding and `100dvh`.
- Dialogs go full screen on phones.

**Page setup:**
- `index.html`: `class="dark"`, `viewport-fit=cover, interactive-widget=resizes-content`, `referrer no-referrer`, and the Apple web-app meta tags.

## 7. Build, release, CI, tests

### 7.1 Engine build (`scripts/build-engine.mjs`)

1. Bundle `engine/cli.ts` with **esbuild** (`--bundle --platform=node --format=cjs`) into `dist/.engine/cruz-engine.cjs`.
   Fail if any non-`node:` import remains.
2. Run the no-Anthropic check on the bundle.
3. Smoke test: `node bundle --version` must print the version.
4. Build the SEA: `node --build-sea` with `{main, output, disableExperimentalSEAWarning:true, useCodeCache:false}`.
   - macOS: ad-hoc `codesign`, then run `--version`.
   - Windows: build from the official `node.exe` (downloaded from nodejs.org, checked against SHASUMS256, **its signature stripped**).
     Verify it is a PE file with machine 0x8664 and contains the bundle.
5. Output: `src-tauri/binaries/cruz-engine-<target-triple>[.exe]`; `--cli` writes `dist/cruz`.

### 7.2 Release (`scripts/release.mjs`, `npm run build`)

**Flags:** `--minor`, `--major`, `--version X`, `--no-bump`, `--mac-only`, `--windows-only`, `--skip-tests`.

**Steps:**
1. Check the Windows cross toolchain in `$CRUZ_TOOLCHAIN` or `~/.local/cruz-toolchain`: LLVM `clang-cl`/`lld-link`, NSIS
   3.13 `makensis`, `cargo-xwin`, and the rustup target `x86_64-pc-windows-msvc`. NSIS needs `LANG=en_US.UTF-8`.
2. **Signing setup:**
   - updater key: `TAURI_SIGNING_PRIVATE_KEY`, or `~/.cruz-release/updater.key`;
   - Apple: `APPLE_SIGNING_IDENTITY` or the first Developer ID, plus a notary profile;
   - Windows: `CRUZ_WIN_SIGN_COMMAND`, a **wrapper script** taking `%1`.

   Without them: ad-hoc Mac signing, an unsigned installer and no feed.
3. **Gates:**
   - the no-Anthropic check;
   - `tsc -p app` and `tsc -p engine`;
   - **`cargo check`** (and `cargo xwin check`);
   - engine tests, then interface tests;
   - a clean `git status`;
   - no tracked secrets (`*.key`, `*.pfx`, `*.p12`, `*.p8`, `.env*`);
   - for Windows, a **green Windows CI run for this commit** (or `--allow-untested-windows`).
4. **Version:**
   - Bump the patch by default, skipping any number already used: check the git tags `v*` as well as `dist/`.
   - Must match `^\d+\.\d+\.\d+$`, and be greater than the highest tag.
   - Write it to the 4 files; **restore them if any later step fails.**
5. Build the interface (and draw icons, on a Mac only).
6. **Mac:**
   1. Build the engine and smoke-test it. The engine must:
      - start with a temp data folder;
      - serve the right version and the interface;
      - answer `/%E0` with 400;
      - put the version in its diagnostics;
      - exit within 5 s of stdin closing.
   2. `tauri build --bundles app,dmg`.
   3. Verify:
      - the app contents;
      - the Info.plist version;
      - `codesign --verify --deep --strict`;
      - **the same smoke test on the signed `Contents/MacOS/cruz-engine`, with resources from the app**;
      - a short launch of the app;
      - `hdiutil verify`.
   4. Notarize and staple if configured; `spctl --assess`.
   5. Copy to `dist/Cruz-Vibe-<v>-aarch64.dmg` with `COPYFILE_EXCL` (`-buildN` on a clash). Match bundle files by **exact name**.
7. **Windows:**
   1. Build the engine.
   2. `tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis`.
   3. Verify:
      - MZ and `NullsoftInst`;
      - the `.nsi` contains the engine, `ui\index.html`, `skills\` and the version;
      - `Cruz-Vibe.exe` machine is 0x8664.
   4. Copy to `dist/Cruz-Vibe-<v>-x64-setup.exe`.
8. **Feed:**
   - `dist/updates/<v>/` holds the signed bundles.
   - `dist/updates/latest.json` = `{version, notes (CRUZ_RELEASE_NOTES), pub_date, platforms{darwin-aarch64, windows-x86_64: {url, signature}}}`.
   - A `-buildN` rebuild never rewrites the feed.
9. Print each output's size and sha256.
10. Tag `v<version>`, and commit "Release <version>".

### 7.3 CI (`.github/workflows/`)

- **Triggers:** push to main, pull requests, and manual runs.
- **Settings:** `permissions: contents: read`, `concurrency` (cancel in progress), `Swatinem/rust-cache`, and Node pinned to the release's exact version.
- **`macos-latest` job:** `npm ci`, check, engine tests, interface tests, `build-engine`, `cargo check`, `cargo test`, `cargo clippy -D warnings`.
- **`windows-latest` job (60 min):**
  1. `npm ci`, check, engine tests, interface tests.
  2. `vite build` (icons are committed; `icons.mjs` skips on non-Mac).
  3. Build the Windows engine with the runner's node; start it and `curl /api/state` (pass `CRUZ_RESOURCES` as a Windows path, from `pwd -W`).
  4. `tauri build --bundles nsis`.
  5. Silent install (`/S`), then launch `%LOCALAPPDATA%\Cruz-Vibe\Cruz-Vibe.exe`.
  6. After 20 s, check the app is alive, `cruz-engine` is running, and port 47317 is listening.
  7. Upload the installer.

### 7.4 Tests

**Engine** (`node --test`, through `scripts/test.mjs`, which sets `CRUZ_VAULT=file`). Every test uses a temporary
`CRUZ_HOME`, `CRUZ_DATA` and `CRUZ_PROJECTS_DIR`. Cover:
- the agent loop, repairs, routing and learning, Direct mode;
- the server end to end: SSE, port fallback, the **route table's phone policy**, input schemas;
- parallel turns and slots, checkpoints;
- trash and guard, including **two chats starting together** and overwrites;
- git, including **rejected `--upload-pack` remotes**, and GitHub repos;
- knowledge and embeddings, the document reader (each format, encrypted PDF, broken input, **decompression bombs**);
- installer scripts, Windows packaging scripts (PowerShell lint, CRLF);
- loop detection (native **and text** tool calls), lingering shells, the update feed proxy, the validation loop;
- vault, bench, team, skills, longfetch, activity;
- permissions, including **pipe, `&`, `$()` and newline bypasses**, **deny rules that don't block `ls`**, and unsafe flags;
- **symlink escapes** in `/p/`, `fs/read` and acceptEdits;
- the **host protocol** (`CRUZ_GUI_URL`, `@@` requests, exit on EOF, port 47317);
- that all 4 files carry the same **version**.

No fixed sleeps: wait on events with a deadline, and bind port 0 for free ports.

**`test/mock-server.ts`:** a fake OpenAI/Tiiny server on a random port.
- Serves `/v1/models`, `/v1/embeddings` (toy vectors), `/api/v1/models/running` and `/v1/chat/completions`.
- Streams in 7-character chunks so tags split.
- Supports native or `<tool_call>` mode, plus `rejectTools`, `noChat`, `key` and `delayMs`.
- Records every request.

**`test/gui-dev.ts`:** an in-process engine on port 47321, token `devtoken`, temp folders, the Keychain service `Cruz-Vibe-dev`,
pointed at the mock with a scripted TodoWrite → Write → Bash → done flow. It is the `.claude/launch.json` dev server.

**Interface** (vitest + jsdom). `test/setup.ts` fakes fetch (`calls`, `replies[path]`), EventSource, storage, matchMedia and
ResizeObserver. Cover:
- send, edit, stop and regenerate;
- streaming into blocks;
- `parseSegments` and the artifact collection;
- panel tabs;
- **drafts per chat**;
- **Escape handling** (menus, nested dialogs, stop);
- a **render-count test** (a streamed token re-renders only the live message);
- connections (the model list must be shown before saving);
- skills, trash, publish, the mode toggle, device and tour, the benchmark.

### 7.5 Dev

- `npm run dev`: the engine from source on 47321 (`devtoken`, data in `./.dev-data` unless `--real`, Keychain service
  `Cruz-Vibe-dev`), plus Vite on 5173 proxying `/api`, `/events` and `/p/`.
- The native window against the source engine needs `npm run build:engine && npm run build:ui` first (Tauri wants the
  sidecar and `app/dist` to exist), then `CRUZ_ENGINE_NODE=node CRUZ_ENGINE_SCRIPT=$PWD/bin/cruz.js npx tauri dev`.

### 7.6 Docs to write

- **README:** install on Mac (Gatekeeper "Open Anyway") and Windows (SmartScreen, WebView2, Git for Windows); connecting each
  server type (including remote Ollama with `OLLAMA_HOST=0.0.0.0` on each OS, and the firewall rule); every feature;
  shortcuts; recommended models; build from source; release flags; data locations; the CLI.
- **SIGNING.md:** the update key, hosting the feed, Developer ID and notarization, and the Windows signing wrapper.
- **docs/ARCHITECTURE.md:** the processes, host protocol, route table, storage and security model, exactly as built.

## 8. Milestones (run the tests after each one; commit each one)

1. **Skeleton:**
   - the repo layout, the no-Anthropic check;
   - `scripts/test.mjs`, `.gitattributes`, `.gitignore` (with the secret patterns);
   - the version in 4 files plus its test;
   - the mock server.
2. **Providers:** the three server types, model discovery, streaming, `TagFilter`, `LoopWatch`, tool modes, retries,
   `structured`, `embed`; the CLI first-run setup **with the model list**.
3. **Agent:** the loop, all tools, permissions (with the bypass tests), assist, compaction, subagents, hooks, slash commands,
   Direct mode; the CLI agent works end to end against the mock and a real Ollama.
4. **Server:**
   - http, the route table with the phone policy and schemas, SSE, the TurnManager with slots and checkpoints;
   - storage, config (atomic and locked), vault, trash, the guard (deletes **and** overwrites);
   - attachments and the document worker;
   - the host protocol test.
5. **Interface shell:** store, API, sidebar, chat view, message box, message blocks, Markdown, connections settings **with the
   model picker**, toasts, dialogs, shortcuts, the dark theme.
6. **Artifacts:** the parser, the panel, versions, previews (with CSP), the React preview runtime, auto-fix, project artifacts.
7. **Code mode:** the mode toggle, folder handling, Files and Preview tabs, validation and run-the-app, Package (Mac and
   Windows), Recently Deleted page, AI-deletion notes, Undo this reply.
8. **Git and GitHub:** the Git panel, GitHub connection, repositories, Publish to GitHub (with the secret scan and nested-repo check).
9. **The rest:** projects and knowledge, Auto routing with learning, planner, team mode, MCP with trusted folders, skills
   (install, catalog, suggestions), the benchmark, phone pairing, appearance, the tour and help, search, export, diagnostics.
10. **Desktop and release:** the Tauri shell (loading page, crash restart, exact-origin navigation, menus per OS, parented
    dialogs, Job Object), icons, the SEA build, the release script with every gate, CI on both OSes, the updater and feed,
    and the docs.

**Done means:**
- every test passes on macOS and Windows CI;
- `npm run build` produces `dist/Cruz-Vibe-0.0.1-aarch64.dmg` and `dist/Cruz-Vibe-0.0.1-x64-setup.exe`;
- the installed app opens on both systems, connects to Ollama (showing its model list), chats, runs a Code-mode task that
  passes validation, and restores a deleted chat from Recently Deleted;
- the no-Anthropic check passes on the source and the built output.

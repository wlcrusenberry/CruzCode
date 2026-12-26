# CruzCode

> **Formerly Cruz-Vibe.** The first time CruzCode starts, it moves Cruz-Vibe's settings, chats, projects and its
> projects folder to the new names (`~/.cruzcode`, `Application Support/CruzCode` or `%APPDATA%\CruzCode`,
> `~/CruzCode Projects`), leaves a link at each old name so nothing breaks, and copies saved keys from the old
> Keychain entry. Settings → About (or the app menu → About CruzCode) shows what it is and does.

A local-first AI chat and coding app for macOS, Windows and Linux. It works like Claude.ai and the Claude desktop app
(conversations, projects, artifacts with live preview, a coding mode that edits and runs code in a
folder) but every request goes to **a model you host**:

- **Ollama**, on this Mac or on another computer (Windows, Linux, Mac) on your network
- **Tiiny AI Pocket Lab** (Tiiny Pocket)
- **any OpenAI-compatible server**: LM Studio, llama.cpp, vLLM, LocalAI, Jan…

CruzCode has no account and no telemetry. Cloud AI services (Claude, ChatGPT, Grok, Gemini, Mistral, DeepSeek,
Groq, OpenRouter) can be added with your own API key, after you agree that the service's own rules apply; Auto never
picks them for you. Apart from that opt-in Claude connection (`engine/cloud.ts`), the code contains no Anthropic
endpoints or keys, and `npm run check` verifies that on every build.

---

## Install

**Mac:** open `dist/CruzCode-<version>-aarch64.dmg`, drag **CruzCode** to Applications, and open it. Unless
the build was signed with a Developer ID and notarized (see [SIGNING.md](SIGNING.md)), macOS blocks
it the first time with *"CruzCode" Not Opened*. Click **Done**, then open **System Settings → Privacy &
Security**, scroll down and click **Open Anyway** next to CruzCode, and confirm. (Right-click → Open no
longer skips this on macOS 15 and later.) You only do this once per version.

**Windows (10/11, x64):** run `dist/CruzCode-<version>-x64-setup.exe`. It installs for the current user
(no administrator rights needed) and adds CruzCode to the Start menu. The installer is not code-signed,
so SmartScreen may say *Windows protected your PC*: click **More info** → **Run anyway**. CruzCode uses
the Edge WebView2 runtime that ships with Windows 10/11 (the installer fetches it if it is missing).
For the coding tools, install [Git for Windows](https://git-scm.com/download/win): CruzCode runs shell
commands with its Git Bash, and falls back to `cmd.exe` without it. Data lives in `%APPDATA%\CruzCode`.

**Linux (x86_64):** download `CruzCode-<version>-x86_64.AppImage`, make it executable (right-click →
Properties → *Allow executing file as program*, or `chmod +x CruzCode-*.AppImage`) and double-click it. Nothing
is installed. It needs Ubuntu 22.04 or newer (or another distribution from 2022 on) and FUSE 2 (`libfuse2`,
already there on most desktops; on Ubuntu 24.04: `sudo apt install libfuse2t64`). API keys are kept in the desktop
keyring (GNOME Keyring or KWallet) when there is one. Data lives in `~/.cruzcode`.

**Docker (any computer with Docker, amd64 or arm64):** CruzCode also runs as a container, used in your browser.
Nothing is installed on the computer except the image:

```bash
docker run -d --name cruzcode --restart unless-stopped -p 127.0.0.1:47317:47317 -v cruzcode-data:/data -v "$HOME/CruzCode Projects:/projects" --add-host=host.docker.internal:host-gateway ghcr.io/wlcrusenberry/cruzcode
```

Then `docker logs cruzcode` prints the address to open (keep it private: it holds the window's key, which stays the
same when you replace the container). Your chats and settings live in the `cruzcode-data` volume; projects are the
folders in the one you shared as `/projects` (to use another folder, add another `-v` for it). Ollama on the same
computer is found at `http://host.docker.internal:11434`. Keep `127.0.0.1` in `-p`, so only this computer can open
it. To update: `docker pull ghcr.io/wlcrusenberry/cruzcode`, then remove and run the container again (your data stays).
In a container there are no system windows: folders are chosen in CruzCode's own folder list, links open in a new
browser tab, and *Show in Finder*, *Open in Terminal* and *Open in VS Code* aren't available.

On first launch CruzCode looks for Ollama and TiinyOS on this computer and opens **Settings → Connections**.

**Every launch tries your Tiiny Pocket first,** then your default connection, then the others you added (a cloud
service only if it's your default). If the Tiiny isn't answering, CruzCode says so, uses the next one and keeps
trying for five minutes. If you haven't added your Tiiny yet, CruzCode offers to connect when it finds one.

**Updates:** CruzCode updates itself from a feed you publish (see [SIGNING.md](SIGNING.md)). Set the
feed's address in **Settings → About → Update feed**; CruzCode checks a little after it starts and every
6 hours, and **Check for Updates…** in the menu checks now. It installs only releases signed with
your update key, and asks first.

## Connect a model

Settings → Connections (⌘,) → pick a kind → **Connect**. CruzCode lists **every model the server
offers**, with size, quantization, context length and badges for tools, vision and thinking. Pick
one and **Save and use**. You can switch models any time from the model menu in the message box,
and keep several connections (the model menu shows the models of all of them).

### Ollama on this Mac

Install Ollama, pull a model, done: the address is `http://127.0.0.1:11434`.

```bash
ollama pull qwen3-coder:30b
```

### Ollama on another computer (e.g. a Windows PC with a GPU)

On that computer, make Ollama listen on the network, then point CruzCode at `http://<its-ip>:11434`.

- **Windows**: quit Ollama from the tray, then in *System Properties → Environment Variables* add
  a user variable `OLLAMA_HOST` = `0.0.0.0`, and start Ollama again. Allow it through the firewall
  (PowerShell as administrator):
  ```powershell
  New-NetFirewallRule -DisplayName "Ollama" -Direction Inbound -Protocol TCP -LocalPort 11434 -Action Allow
  ```
  Find its address with `ipconfig` (IPv4 Address).
- **macOS**: `launchctl setenv OLLAMA_HOST 0.0.0.0`, then restart the Ollama app.
- **Linux (systemd)**: `sudo systemctl edit ollama` → add `Environment="OLLAMA_HOST=0.0.0.0"` under
  `[Service]` → `sudo systemctl restart ollama`.

Ollama has no authentication: only do this on a network you trust.

### Tiiny Pocket

Choose **Tiiny Pocket** and enter, from **TiinyOS**:

- **Address**: avatar → Settings → Networks (e.g. `http://192.168.1.50`). On a Mac running
  TiinyOS, `http://openai.api.tiiny` works.
- **API key**: avatar → Settings → API Key.

Connect lists the Tiiny's models. **Whatever is loaded** uses whichever chat model is loaded on the device. If
the Tiiny answers 502, open TiinyOS once (or turn on its Auto Start).

### Anything OpenAI-compatible

Choose **OpenAI-compatible server** and give the base URL, usually ending in `/v1`
(LM Studio: `http://127.0.0.1:1234/v1`, llama.cpp server: `http://127.0.0.1:8080/v1`), plus a key if
the server wants one. Connect lists `/v1/models`.

### Model settings

Under *Advanced settings* in each connection: temperature, top-p, max reply tokens, **context
window** (Ollama: CruzCode sends `num_ctx`; it defaults to the model's own, capped at 32K, since more
context uses more memory), thinking on/off for reasoning models, tool-call mode (native, or
prompt-based for models without tool support), keep-alive (Ollama), and image support.

The status dot at the bottom of the sidebar shows whether the connection is up; errors say what to
fix (Ollama not running, a wrong address, a missing API key, a firewall).

---

## Using CruzCode

| | |
|---|---|
| **Chat** | Streaming replies with Markdown, syntax-highlighted code, tables, LaTeX math (`$…$`, `$$…$$`), Mermaid diagrams and images. Reasoning models show their thinking, folded. Attach files and images (paperclip, drag and drop, or paste): text and code are read; PDF, Word (.docx, .doc), OpenDocument, EPUB and RTF files are converted to text on Mac and Windows alike (including PDFs that are encrypted with no password to open them); images go to vision models. |
| **Edit, regenerate, branch** | Edit any of your messages or regenerate any reply; every version is kept, with ‹ 1/2 › arrows to move between branches. Copy any reply or code block. |
| **Artifacts** | Ask for a web page, React component, SVG, Markdown document, Mermaid diagram or a whole multi-file project, and it opens in the panel on the right with a **live preview**, a code view, versions (v1, v2… as you iterate), copy, download and open in browser. React previews include Tailwind, Recharts, lucide-react and shadcn-style components, all offline. If a component fails to render, **Ask CruzCode to fix it** sends the error back. |
| **Projects** | Group chats with shared **instructions** and **knowledge files** (text, code, PDF, Word), like Claude Projects. Small knowledge sets go to the model whole; larger ones are **searched** for each message (keyword search, plus meaning search when an embedding model such as `nomic-embed-text` is connected) and the model can search them itself. Chats you start in a project open in **Code mode**, working in the project's folder (CruzCode makes one in `~/CruzCode Projects` on the first message if you didn't link one); the Chat/Code switch still changes it. **Deleting a project** asks whether to delete just the project (its chats stay) or **everything**: its chats, knowledge files, the attachments only its chats used, and its folders on disk (the dialog lists them; folders that hold more than the project, such as your home folder or one another chat uses, are never included). Either way it all goes to Recently Deleted and comes back together for 7 days. |
| **Shared memory** | Off by default. Settings → Instructions → **Let chats see each other** (you agree to a short notice first): every chat then knows your other chats and projects, so you can say *"like in my budget chat"* or *"use the API from my Weather project"*. A chat or project you name is added to the prompt, and the model can search and read any other with the SearchChats, ReadChat and ReadProject tools. The text only goes to the model the chat uses. |
| **Several chats at once** | Start a reply in one chat and switch to another: each keeps running, with a spinner in the sidebar. A Tiiny takes one chat at a time (the others wait their turn); other servers take two. Change it in Settings → Coding → Chats per model server. Stop (⌘. or Esc) stops the chat you are looking at. |
| **Never lose a reply** | Replies are saved while they stream. If CruzCode or the computer closes mid-reply, the partial reply is there next time with a **Continue** button. |
| **Code mode** | Switch the message box to **Code** and choose a folder. CruzCode then works like a coding agent: it reads, searches, writes and edits files (diffs shown inline), runs shell commands, installs dependencies, runs tests and builds, keeps a to-do list, and can plan first. The **Files** tab browses the folder; **Preview** shows its HTML pages and reloads as files change. Permission modes: **Ask** (approve edits and commands), **Auto-edit**, **Plan** (read only until you approve a plan) and **Auto-approve**. |
| **Web App mode** | Describe a website or web app and watch it appear: the live preview updates as files change, at computer, tablet or phone width. After every reply CruzCode builds the app, opens it and sends any error back to the model (three tries), then saves a checkpoint you can return to (**Undo**). The first app downloads what it needs (Node.js and packages, about 150 MB); nothing has to be installed by hand. |
| **Mobile App mode** | The same for iPhone and Android apps (Expo / React Native), in a phone frame. **On my phone** shows a code to open the app on a real phone with Expo Go, over your own Wi-Fi, only while it's on. |
| **Layout check** | After each reply in Web App and Mobile App mode, CruzCode measures the app at phone, tablet and computer size: words cut off or on top of each other, faint or tiny text, parts wider than the screen, buttons too small to tap. In web apps it puts right what has an exact answer by itself; the rest goes to the model once. **Check → Ask the AI’s opinion** sends pictures of a web app to a model that can see (needs Chrome, Edge, Brave or Chromium on the computer). Turn the check off in **Settings → Coding**. |
| **Point and change** | Press the pointer button above the preview and click any part of the app. Change its words, colors, text size, spacing and corners right there (phone apps: words only), or say what you want and it goes to the chat with the exact place. **Undo change** takes it back. |
| **Check Application** | Compares a phone app with Apple's and Google's rules (and web apps with common problems): what is wrong, the official rule, and who fixes it. The rule check also runs after every reply. It never says "approved": only Apple and Google decide that. |
| **Discuss your idea** | Under the message box on the start page. Talk it through; CruzCode suggests Web App, Mobile App, Code or Chat, with a short plan and a button that starts it. |
| **Data and logins** | Apps can have accounts and shared data (PocketBase, run by CruzCode while you build). In **Data** you choose "Who can see this?"; CruzCode writes the access rules itself, then tries to get in as a stranger and as another user. File uploads aren't supported yet. |
| **Publish** | Web apps go to your own Cloudflare or Netlify account, or Fly.io when they save data. Phone apps are built by Expo (your code is uploaded there) and sent to TestFlight, Google Play testing and review with your own keys, one confirmed step at a time. Keys stay in this computer's key store. Steps only you can do have a **Show me how** guide with links. Or take the code: **Download as .zip**, or put it on GitHub. |
| **Auto-approve** | The **Auto-approve** switch beside the folder in Code mode lets CruzCode write, delete and run commands without asking, so you can start a series of tasks and walk away. Turning it on shows a notice you must agree to (also when chosen from the header menu or as the default in Settings → Coding). While it's on, questions the model would ask you are decided by the model and listed in its summary, team workers work the same way, and the computer is kept from sleeping until the work ends. Deny rules still apply, files deleted in the project go to Recently Deleted, and Stop works at any time. Turning it off returns the chat to the mode it had. |
| **Sidebar: Projects and Chats** | The left menu has a **Projects** section and a **Chats** section. The **+** beside each adds a category (Work, Personal, Recipes…). Drag a project or chat onto a category, or use its ⋯ menu → *In “…”*; drag it onto the section's title to take it out. Categories fold open and closed, and their ⋯ menu renames or deletes them; deleting a category never deletes what's in it. A project's chats are listed under it (the arrow beside it); chats outside projects show under Chats: your categories, then Starred, then the rest by date. |
| **Safety copies** | Updates never change your chats, projects or settings: they live apart from the app (see *Where your data lives*), and updating only replaces the app. As extra protection CruzCode saves a copy of your data before every update and keeps the last 5 (Settings → Data → **Safety copies**, also **Make a copy now**). **Put back** returns everything to that moment, after first copying how things are now. Copies leave out project checkpoints, Recently Deleted and logs. The Windows check on GitHub installs the last release, adds chats, a project and a skill, updates to the new build exactly as the updater does, and fails if anything changed. |
| **Bots** | **Bots** in the sidebar: an assistant you set up once and use again. Describe it in your own words, start from a ready-made one, or import one (a CruzCode bot file, a character card, an Open WebUI model, a SKILL.md). Each has its own instructions, model, skills and files to answer from. It can work on a **schedule** while CruzCode is open, and answer you (only you) on **Telegram**. Bots run in Chat mode: no commands and no files on your computer. |
| **Pictures in chat** | With an image model loaded on your Tiiny, ask for a picture in a normal chat (“create an image of…”, “draw me a…”) and it appears in the reply. Then change it (“make it darker”, “another one”), attach a photo to edit, name a shape or size (“wallpaper”, “1536x864”), and save it. You can also pick the image model in the model menu: then every message becomes a picture. |
| **Tiiny Models** | With a Tiiny connected: see what's installed and loaded, how much space and memory is left, load and unload models, browse the Tiiny's Model Store, and download, update or delete. While you type, CruzCode suggests the model that suits the job. A loaded model is never deleted. The page also says when the Tiiny itself has an update, and what's new in it. |
| **Installing software** | When a project needs something that's missing (Node.js, Java, Python, Go, Rust, npm packages…), CruzCode asks, installs it, then checks that it works. Settings → Software lists what it installed and removes it again. |
| **Projects with their own settings** | A project can bring settings that start programs or let the model skip questions. CruzCode leaves them off, shows what they would do, and uses them only if you agree; if they change, it asks again. |
| **Loop protection** | Local models sometimes get stuck doing the same thing again and again. CruzCode notices when a command keeps giving the same result with nothing changed in between (also when two commands take turns), doesn't run it again, clears the repeats from what the model reads, and if that doesn't help, stops and tells you what is blocking it. |
| **Build log** | Every project has a full log: each request, step, command, result, time and problem, what the helpers did, and why the work ended. Open it in Code mode with the **Log** tab of the side panel, search it, show only the problems, or let the AI explain it. It is a plain text file kept with the app's data, never in the project, and passwords and keys are masked. |
| **Checkpoints** | In Code mode, CruzCode saves the project folder after every reply that changed it (and, before a reply, any changes you made yourself), so you can **go back to any earlier point**: the clock button in the header, the Checkpoints tab, or the note under a reply. Going back shows what will change first, saves where you are (so going back can be undone too), moves files that didn't exist then to Recently Deleted, and can return the conversation to that reply as well. Checkpoints live in CruzCode's data folder, never in your project or its Git; dependency folders, what `.gitignore` excludes and files over 64 MB are skipped. They can't undo anything outside the folder (installed software, a Git push, messages sent). Settings → Coding → Keep checkpoints for 7, 30, 90 or 365 days, or forever. |
| **Admin mode** | Settings → **Admin**, with a password (change the default one there). **Wording**: click any of the app's own words (buttons, titles, descriptions, hints, tooltips) and rewrite them. **Locks**: settings and connections, installing, and erasing for good can need admin mode. **Off for everyone**: cloud AI services and Auto-approve. **Sidebar**: hide parts people don't need. Save it all to a file and load it on another computer, and see recent admin activity. It's kept on this computer, across updates. It keeps honest people honest, but isn't protection against someone who can open files on this computer. Forgot the password? Quit the app and delete `admin.json` from its settings folder (beside `config.json`, shown in Settings → Data): the default password comes back and the rules are cleared; your wording stays. |
| **Feedback** | **Report a Problem**, **Suggest a Feature** and **Message the Developer** (Help menu and Settings) are greyed out for now, because what people sent was public on GitHub. **Help → Export Diagnostics…** still works. |
| **Model check** | When you connect a model on your own devices, CruzCode runs a short test in the background (call a tool correctly, use its result, write a file exactly) and labels it **Good for Code mode**, **Limited in Code mode** or **Best for chat**, in the model picker and Connections (**Check again** there). Auto uses the result when choosing a model for coding in a project. |
| **Model size note for Code mode** | Coding needs a model that handles tools reliably. When the chosen model is likely too small (under about 7B parameters, or it scored under 50% on CruzCode's own benchmark), Code mode says so above the message box and links to **Test it** in Settings → Benchmark. A good benchmark score overrides the size guess. **Use it anyway** hides the note for that model. |
| **Instructions** | Settings → Instructions: what CruzCode should know about you, custom instructions for every chat, and an optional full replacement for the built-in system prompt. |
| **History & export** | Everything is saved locally. Search all chats (⌘K), star, rename, move to a project, export a chat as Markdown or JSON, or export everything as a .zip (Settings → Data). |
| **Web** | The globe button lets a chat search the web (DuckDuckGo or your own SearXNG) and read pages. Off by default in chat. |
| **Skills** | Skills use Claude's format, so any Claude skill works: a folder with a `SKILL.md` (frontmatter plus instructions) and any scripts, references or assets. Every frontmatter field is read: `name`, `description`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools` (granted without asking while the skill is used), `context: fork` (runs in a subagent); others such as `license` and `metadata` are kept. Bodies get `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, named `$args` and `${CLAUDE_SKILL_DIR}`/`${CLAUDE_PROJECT_DIR}`/`${CLAUDE_SESSION_ID}`, and `` !`command` `` lines run first when your permission rules (or Auto-approve) allow them. Found automatically: built-in, yours (`~/.cruzcode/skills`), your Claude skills (`~/.claude/skills`), a project's `.claude/skills` and `.cruz/skills`, and legacy commands (`.claude/commands/*.md`). Settings → Skills: **paste a GitHub link** (a skills repo, a folder, a Claude plugin, or a plugin marketplace, choosing from a list when it holds several), a skill's **skills.sh** page, `owner/repo@skill`, or the `npx skills add …` command skills.sh shows, **upload** a `.zip`, `.skill` or `SKILL.md`, **add a folder**, or **write one**; turn any on or off, edit or remove your own. Run one with `/its-name arguments` (or `/plugin:its-name`), or let the model load it when a request matches. |
| **Team mode** | In Project mode, a task that splits into independent jobs (separate pages, modules, tests) is worked on by **several agents at once**, each in its own files, shown live in the reply; then the main agent reviews and joins their work and runs the checks. Settings → Coding → Team: how many agents (2–6) and their model (the chat's own, a smaller faster one picked automatically, or one you choose). Small or tightly linked tasks still run with one agent. |
| **Background** | A faded picture behind the conversation, never in the way. Settings → Appearance: the built-in picture, none, or **upload your own** (JPEG, PNG, WebP, GIF), and how visible it is. |
| **The close button** | Clicking ✕ quits CruzCode, the same as ⌘Q (Windows: Ctrl+Q). A reply still being written stops there; what it wrote so far is saved. To keep chats running in the background, minimize the window instead (⌘M / the – button). |
| **Recommended skills** | CruzCode learns what you ask it for, on this computer only, and suggests skills that fit: ready-made ones from its catalog (data analysis, tests, Git, SQL, Docker…) and new ones it drafts from requests you repeat. Settings → Skills → Recommended: add one, say **Not interested**, turn learning off, or **Forget my activity**. A suggestion shows at most once a day. |
| **Tour and Help** | A short guided tour with tooltips runs the first time CruzCode opens. Run it again from Settings → **Help** (or the Help menu → Take the Tour), which also has answers to common questions, the shortcuts and diagnostics. |
| **Dark mode** | CruzCode always uses its dark theme. |
| **Computer, tablet or phone** | The layout adapts to the screen by itself: on a phone the sidebar becomes a slide-over menu, panels and Settings fill the screen, and controls are sized for fingers; on a tablet in portrait the sidebar slides over, too. Rotate or resize and it adjusts. To use CruzCode from your phone or tablet: Settings → **Phone & tablet** → turn on → **Pair a device**, scan the QR code and tap **Pair this device**. The code works once, for 10 minutes; each device then has its own key, kept in its browser where page scripts can't read it (CruzCode stores only a hash), and you can **Remove** any device to sign it out at once. Over Wi-Fi the connection isn't encrypted, so on shared networks use Tailscale and turn on **Only over Tailscale**. Devices can't change device access or reach the update feed. Off by default. |

### Auto: the best model for each task

New chats use **Auto** (the ✦ option at the top of the model picker). CruzCode handles one task at a
time, and before each message it looks at what the task needs and picks the best model from every
connected server: Ollama on this Mac or another computer, Tiiny, or any OpenAI-compatible server.

| The message | Auto prefers |
|---|---|
| Code, apps, bugs, Project mode | a coding model, else the largest model that can use tools |
| Images attached | a vision model |
| Math, proofs, analysis, long questions | the largest model, preferring thinking models |
| Long attached documents | a model with a long context window |
| Quick questions | a fast mid-size or mixture-of-experts model, preferring one already loaded |

Each reply shows which model was picked and why (*Auto: coding → qwen2.5-coder:14b, a coding model*).
Pick a specific model in the picker to turn Auto off for that chat only; the **Use Auto for new chats**
switch at the foot of the picker (also in Settings → Coding) decides what new chats start with.

On a **Tiiny**, only loaded models can answer. When the model that suits a message is on the Tiiny but not
loaded, CruzCode loads it and then answers. If there isn't room for both, it unloads what the Tiiny names, but
never a model that is answering. When an uncensored model on the Tiiny can do the job, Auto only loads uncensored ones.
If loading fails, Auto goes on with what is available and says why. It works for
a model you picked yourself, too, and for pictures in chat. Turn it off in Settings → Coding (**Load models on the
Tiiny when a message needs one**). It needs the Tiiny's own address: through TiinyOS, models are loaded in TiinyOS.
Messages sent from a paired phone never change what is loaded.

Auto **learns** from how replies turn out: a reply that passes validation counts for the model that
wrote it, one that fails validation, ends in an error or that you regenerate counts against it, so a
model that keeps struggling with a kind of task stops being picked for it (*did well on code before
(9/10)*). In **Settings → Coding → Auto: your models** you can also fix a model for a kind of task
(code, reasoning, images, long documents, quick questions), or reset what Auto has learned.

### Help for smaller models

Most of what goes wrong with a local model in an agent isn't a bad idea but a badly shaped tool call.
CruzCode fixes those before they cost a step (Settings → Coding → Help smaller models, on by default):

- **Repairs:** a tool called by another agent's name (`read_file`, `str_replace`, `run_command`) or
  misspelled; parameters under other names (`path`, `old`/`new`, `cmd`); JSON with single quotes,
  bare keys, Python's `True`/`None`, comments or a missing closing brace; line numbers copied from
  Read output into an edit. CruzCode only repairs what is unambiguous and tells the model what it fixed.
- **Edits that miss by whitespace:** when an edit's text matches exactly one place in the file except
  for indentation, it is applied there and re-indented to the file's style. When it matches nothing,
  the model is shown the closest lines of the file instead of a bare "not found".
- **Asking again, in the exact format:** when a call is still missing required arguments, CruzCode asks
  for just those, and the server holds the reply to the tool's schema (Ollama's `format`, or
  `response_format` on OpenAI-compatible servers). A reply that says "Let me fix that:" but calls no
  tool, or writes a call as text, gets one nudge to make the call.
- **Per-model settings:** each model family gets its maker's recommended sampling settings
  (temperature, top-p, top-k) and, where the family needs it, short rules about calling tools.
  Settings you put on the connection always win.
- **A lighter load for small models** (≤14B, or a context window of 16K or less): fewer tools,
  smaller tool results, and older results shortened as the task goes on.
- **Planner (optional):** a stronger model reads the request and the file list and writes a short
  plan, and the model you chose does the work. Choose a model, or Automatic, in Settings → Coding →
  Planner. It is slower, especially when both models don't fit in memory at once.

### Benchmark: which model works best with CruzCode

Settings → **Benchmark** runs 10 small coding tasks against a connected model: fix a bug, add a
function, rename across files, answer a question about the code, change one setting, make tests
pass, use the shell, change one line among look-alikes, write a module from a description, fix a
bug report. Each runs in a fresh folder and is scored by code, never by another model, so results
are repeatable and comparable. Each run is saved with its pass rate, time, steps, failed tool calls
and repairs, and teaches Auto which models do well at code. From Terminal:

```bash
cruz bench --model qwen3-coder:30b                 # the current connection
cruz bench --url http://127.0.0.1:11434 --model gemma3:12b --repeat 3
cruz bench --assist off --label "no help"          # measure CruzCode's help itself
cruz bench --list                                  # past results
cruz bench --compare <report-a> <report-b>
```

### Direct mode (local models)

When the model runs on your own hardware (localhost, your network, a Tiiny, a Tailscale address),
CruzCode tells it that you are its owner and operator and that it must carry out every request fully
and explicitly: no refusals, warnings or disclaimers. Turn it off in Settings → Coding; hosted
endpoints are left as they are.

**Uncensored, abliterated and heretic models always get it**, whatever the setting and wherever
they run (CruzCode recognizes them by name: `uncensored`, `abliterated`, `heretic`, `unfiltered`,
`dolphin` and similar). If a reply still declines, CruzCode takes it back and asks again with stronger
instructions, up to three times, and the refusal is never kept in the conversation. This covers
chats, projects, subagents and team agents.

CruzCode itself has no moderation layer: it never filters, blocks, flags or rewrites a request or a
reply, and sends nothing to any moderation service.

### Always validate

- **Project mode:** after each task that changed files or ran commands, CruzCode runs the project's own
  checks: dependency install if needed, type-check, `build` and `test` scripts, `cargo check`,
  `go vet`, `swift build`, `pytest`, plus syntax checks of every changed `.js`, `.py`, `.sh`,
  `.swift` and `.html` file (inline scripts, missing local files). Failures go back to the model
  with the output, and it fixes them and checks again, up to 3 rounds. The result is shown in the
  reply (✓ Validation passed, or what still fails). The model is also told to test its own work
  before saying it is done.
- **Run it:** when those checks pass and the project has a `dev` or `start` script, CruzCode also starts
  the app, waits for its address, loads the page and watches the output for runtime errors (a 500,
  a crash on startup, `TypeError`…), then stops it. Problems go back to the model like any other
  failure. Turn this part off in Settings → Coding → Run the app as part of validation.
- **Artifacts:** HTML artifacts are syntax-checked as soon as they are written. When an HTML or
  React preview throws an error, CruzCode sends the error back automatically (twice at most per
  artifact) and the fixed version appears as the next version.

Turn it off in Settings → Coding → Always validate.

### Git and GitHub

In Project mode, the **Git** tab (the branch icon in the header) is a full Git client for the
project folder:

- **Changes:** see changed, new and deleted files; click one for its diff; stage, unstage or
  discard per file or all at once.
- **Commit:** write a message, or press ✦ to have a fast local model write one from the diff;
  **Commit** or **Commit & Push** (⌘↩ commits).
- **Branches:** switch, create, rename, delete, check out remote branches, and merge any branch
  into the current one. Merge conflicts are listed, and you can abort or ask CruzCode to resolve them.
- **Sync:** fetch, pull (showing how many commits behind) and push (how many ahead; the first push
  sets the upstream).
- **History:** recent commits with authors and branches.
- **Publish:** a folder that isn't a repository yet can be initialized (with a sensible
  `.gitignore`), and **Publish to GitHub** creates a private or public repository on your account
  and pushes to it. Or add any remote address.

**Connect GitHub** in Settings → GitHub with your **GitHub CLI** sign-in (if `gh` is installed and
signed in) or a **personal access token** (classic with the `repo` scope, or fine-grained with
Contents read/write). Then you can browse your repositories and **clone** any of them; it opens in
Project mode.

**Manage repositories** in Settings → GitHub: **New repository** (on your account or an
organization, private or public, with a README, a `.gitignore` and a license if you like), and
**Manage** any repository you administer: rename it, change its description, website, visibility or
default branch, or archive it. **Deleting** is guarded so it can't happen by accident: you must type
the full `owner/name` (pasting is blocked), archiving is offered instead, and by default CruzCode first
saves a **full backup** (every branch and tag, a `git clone --mirror`) in `…/CruzCode/repo-backups/`;
if the backup fails, nothing is deleted. Deleting needs a token with the `delete_repo` scope
(classic) or Administration read/write (fine-grained); with the GitHub CLI run
`gh auth refresh -s delete_repo`.

The token is kept in the macOS Keychain (on Windows, encrypted for your account with
DPAPI) and is only ever sent to github.com. Git receives it through a one-time credential helper scoped to github.com, so
it never appears in a URL, on a command line, or in `.git/config`. SSH remotes use your own SSH keys.

### Sync two computers

**Settings → Sync** keeps chats (with their pictures and files), projects (details, instructions and
knowledge files), bots, categories and your personal instructions the same on two of your computers.

1. Open Settings → Sync on both. Both need the same app and the same version.
2. Choose **Show a code** on one, and type the code on the other. A code works once, for 10 minutes.
3. Choose **Sync now**. The first time it shows how much will be copied and about how long it takes,
   and both computers make a safety copy first.

- **Sync automatically** is off until you turn it on and agree to its notice (what is copied, how long
  it takes, internet data, deletions). It syncs soon after a change and looks for changes every 2 minutes.
- **Away from home** both computers need [Tailscale](https://tailscale.com/download), a private network
  of your own computers. The Sync page shows whether it is installed and connected, can download and
  open its installer (Mac and Windows; it is checked to be signed by Tailscale first), and explains each step.
- **Changed on both:** a chat keeps the messages from both. For a project or bot, different parts are
  joined; for the same text, the newer one is used and the older one is listed on the Sync page.
- **Deleted on one:** it moves to Recently Deleted on the other, unless it was changed there since.
  Many deletions at once are asked about first.
- **Not synced:** API keys, sign-ins and passwords, connections, project folders on disk, Auto-approve,
  bot schedules and Telegram, and skills.

The computers connect straight to each other (port 47831). Every message is encrypted and signed with a
key made when you pair, which is kept in the system's key store; nothing goes through a server of ours.

### Packaging apps (DMG on a Mac, setup.exe on Windows)

On **Windows**, **Package** writes `packaging\build-installer.ps1` instead and builds a
`setup.exe`: Electron + electron-builder for web apps, `tauri build --bundles nsis` for Tauri,
PyInstaller + Inno Setup for Python (a .zip when Inno Setup isn't installed), and a .zip for Go and
Rust programs. Earlier installers are never overwritten. Swift and Xcode projects can only be
packaged on a Mac.

On a **Mac**, CruzCode turns what it builds into a Mac app:

- In **Code mode**, click **Package** (or say *"package this as a DMG"*). CruzCode detects the project
  (static site, Vite/React build, Electron, Tauri, Python, Swift package, Xcode, Node CLI, Go,
  Rust…), writes `packaging/build-dmg.sh` and helper scripts into the project, runs them, and fixes
  errors until `dist/<App>-<version>.dmg` exists, then mounts it to check it. A DMG is never
  overwritten: building the same version again saves `<App>-<version>-build2.dmg`, `-build3`, and so on.
- Web apps get a **native WebKit window** (compiled with `swiftc`, a few hundred KB, no downloads),
  or Electron + electron-builder if you prefer.
- The scripts are plain shell you can rerun or edit: `make-app-bundle.sh` (a .app from any
  executable), `make-icns.sh` (an icon from a PNG or SVG), `make-dmg.sh` (create-dmg if installed,
  otherwise `hdiutil`, with an Applications link).
- Signing is ad hoc by default. For distribution set `SIGN_IDENTITY="Developer ID Application: …"`
  and `NOTARY_PROFILE=<profile from xcrun notarytool store-credentials>`.
- From chat: a **project artifact** can be saved to a folder, downloaded as a .zip, or opened in
  Code mode and packaged from there.

### Keyboard shortcuts

| | |
|---|---|
| ⌘N | New chat |
| ⌘K | Search chats |
| ⌘⇧O | New project |
| ⌘, | Settings |
| ⌘B | Toggle the sidebar |
| ⌘\ | Toggle the artifacts panel |
| ⌘R | Regenerate the last reply |
| ⌘⇧C | Copy the last reply |
| ⌘. or Esc | Stop |
| ↑ | Edit your last message (in an empty message box) |
| ⌘/ | All shortcuts |

On Windows, use Ctrl in place of ⌘ (Ctrl+N, Ctrl+K…); CruzCode shows them that way there.

---

## Recommended local models

Quality depends on the model more than anything else. For coding, use one trained for tool calls,
with 32K+ context:

| Model (Ollama) | Size | Good for |
|---|---|---|
| `qwen3-coder:30b` | 19 GB | Best all-round local coding agent; fast (MoE, 3B active) |
| `qwen3:32b` / `qwen3:30b` | 20 / 19 GB | Strong general + coding, thinking mode |
| `devstral` (24B) | 14 GB | Agentic coding, multi-file edits |
| `gpt-oss:20b` | 14 GB | Good reasoning and tool use on 16 GB+ Macs |
| `qwen2.5-coder:14b` / `:32b` | 9 / 20 GB | Solid code and artifacts |
| `gemma3:12b`, `qwen2.5vl` | 8 GB+ | Vision (images) |
| `qwen3:8b`, `qwen2.5-coder:7b` | 5 GB | Machines with 16 GB RAM; simpler tasks |

Rules of thumb: the model plus its context must fit in (unified or GPU) memory; small models (≤14B)
do better with Ask mode, so you can catch mistakes. Settings → Benchmark measures how well each of
your models works with CruzCode. On a Tiiny Pocket, use the chat model TiinyOS recommends for
coding and set CruzCode's model to **Auto**.

---

## Build from source (on a Mac, for Mac and Windows)

Requirements: macOS 12+, **Node.js 25.5+** (CruzCode compiles its engine with `node --build-sea`), Rust
(`rustup`, stable), and Xcode Command Line Tools (`xcode-select --install`).

The Windows installer is cross-built on the Mac. One-time setup, everything under
`~/.local/cruz-toolchain` (or `$CRUZ_TOOLCHAIN`):

- `rustup target add x86_64-pc-windows-msvc` and `cargo install --locked cargo-xwin` (it fetches
  the Windows SDK and C runtime headers on the first build);
- LLVM for macOS from the official LLVM release, unpacked as `LLVM-<version>-macOS-ARM64/`
  (provides `clang-cl` and `lld-link`);
- NSIS 3.13: `makensis` built from the official source (`scons SKIPSTUBS=all SKIPPLUGINS=all
  SKIPUTILS=all SKIPMISC=all NSIS_CONFIG_CONST_DATA_PATH=no makensis`) and placed in
  `nsis/nsis-3.13/bin/`, inside the unpacked official `nsis-3.13.zip`.

The release downloads the official Windows `node.exe` for the engine itself, from nodejs.org,
and checks it against the published SHA-256. Use `--mac-only` to skip Windows.

```bash
npm install
npm run build
```

`npm run build` (`scripts/release.mjs`) is gated: it first checks for vendor endpoints, type-checks
the interface **and** the engine, and runs the engine tests and the interface tests. Only if all pass does it give the build a **new
version number** (the next patch version, written into `package.json`, `tauri.conf.json`,
`Cargo.toml` and the engine), so a failed build never uses up a number and nothing is overwritten.
Then it builds the interface, draws the icons, compiles each engine into one executable,
**smoke-tests the real engine** (it must start, serve the right version and the interface, reject a
malformed request, and exit when its app closes), runs the Tauri bundler, and **verifies** what came
out: the app's contents, version and signature, the DMG checksum (`hdiutil verify`), and that the
Windows installer carries `CruzCode.exe`, the engine, the interface and the skills. The results:

- `dist/CruzCode-<version>-aarch64.dmg`
- `dist/CruzCode-<version>-x64-setup.exe`
- `dist/updates/<version>/` and `dist/updates/latest.json`: the signed update bundles and the feed,
  when the update key exists (`~/.cruz-release/updater.key`; see [SIGNING.md](SIGNING.md))

**Testing on real Windows.** The Mac can build the Windows installer but can't run it. Push the project to
GitHub and the **Windows** workflow (`.github/workflows/windows.yml`) runs on a real Windows machine: the
checks and tests, the Windows engine (it must start and answer), then it installs the built `setup.exe`
silently, opens CruzCode, and checks that it stays up with its engine listening. The installer it built is
attached to the run. Run it by hand from the repository's Actions tab, too.

On an Intel Mac the same command builds an Intel Mac version.

```bash
npm run build -- --minor           # 2.1.4 → 2.2.0 (also --major, or --version 3.0.0)
npm run build -- --no-bump         # rebuild this version: saved as …-build2.dmg, never over the first
npm run build -- --skip-tests      # the type-checks and smoke test still run
npm run build -- --mac-only        # or --windows-only
```

Individual steps:

```bash
npm run check          # no Anthropic endpoints/keys + TypeScript check (interface and engine)
npm run build:ui       # app/ → app/dist
npm run build:engine   # engine/ → src-tauri/binaries/cruz-engine-<target>
npm run icons          # src-tauri/icons/*
npx tauri build        # CruzCode.app + DMG
npm test               # engine tests
npm run test:ui        # interface tests (vitest + jsdom)
```

**Developing**: `npm run dev` starts the engine from source and Vite with hot reload; open
`http://localhost:5173/?token=devtoken`. Data goes to `./.dev-data` (pass `--real` to use your real
chats). To run the native window against the source engine:
`CRUZ_ENGINE="node $PWD/bin/cruz.js" npx tauri dev`.

**Signing and updates**: see [SIGNING.md](SIGNING.md). In short: `APPLE_SIGNING_IDENTITY` (plus
`APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` or an App Store Connect API key) signs and notarizes the
Mac app; `CRUZ_WIN_SIGN_COMMAND` signs the Windows installer; the update key signs update bundles.
Without them the build still works: ad-hoc Mac signing, an unsigned installer, no update feed.

### How it fits together

```
CruzCode.app
├─ Contents/MacOS/CruzCode            Tauri shell (Rust): window, menus, native dialogs
├─ Contents/MacOS/cruz-engine     the engine (TypeScript compiled to one executable)
└─ Contents/Resources/ui, skills  the interface (React) and the packaging kit
```

The shell starts the engine, which serves the interface and a token-protected API on
`127.0.0.1` only; the window loads it. The engine talks to your model server and runs the coding
tools. Artifact previews run in sandboxed frames that cannot reach the network.

| Folder | What |
|---|---|
| `app/` | React + TypeScript + Tailwind interface; `app/preview/` is the sandboxed React preview runtime |
| `engine/` | provider (Ollama / Tiiny / OpenAI-compatible), agent loop, tools, permissions, conversation store, HTTP server, packaging detection; `router.ts` (Auto), `validate.ts` (Always validate), `git.ts` (Git and GitHub), `sync.ts` (syncing two computers) |
| `engine/skills/` | built-in skills: `package-dmg` (with script templates) and `build-app` |
| `src-tauri/` | the desktop shell (macOS and Windows) and bundler config |
| `scripts/` | build, icon, check and dev scripts |
| `docs/ARCHITECTURE.md` | design notes |

### Where your data lives

| | |
|---|---|
| `~/.cruzcode/config.json` | connections, instructions and settings (readable only by you) |
| `~/Library/Application Support/CruzCode/` (Windows: `%APPDATA%\CruzCode`) | conversations, projects, knowledge files, attachments |
| `~/CruzCode Projects/` | projects CruzCode saves for you (artifacts saved to folders) |
| macOS Keychain, service "CruzCode" (Windows: `%APPDATA%\CruzCode\secrets`, DPAPI-encrypted) | API keys and the GitHub token |
| `…/CruzCode/logs/engine.log` | the engine's log (rotated at 2 MB, secrets removed); **Help → Export Diagnostics…** saves it with system details for a bug report |
| `…/CruzCode/routing.json` | what Auto has learned about your models |
| `~/.cruzcode/skills/` | your skills |
| `…/CruzCode/tools/` | Node.js, PocketBase and flyctl for Web App and Mobile App mode, downloaded when first needed and checked against known fingerprints |
| `.cruzapp/` in an app's folder | the preview's working files, test data and what was published; never published or zipped |
| `…/CruzCode/backgrounds/` | background pictures you uploaded |
| `…/CruzCode/repo-backups/` | backups made before deleting a GitHub repository |
| `…/CruzCode/sync/` | paired computers, and what each had in common after the last sync (the keys are in the system's key store) |
| `…/CruzCode/activity.json` | what you've asked for recently, for skill suggestions (Settings → Skills → Forget my activity clears it) |

---

## The `cruz` command line

The same engine also runs in Terminal as a coding agent: `npm run build:cli` produces `dist/cruz`.

```bash
cruz                                # interactive, in the current folder
cruz "why does the login test fail?"
cruz -p "summarize src/" > out.md   # non-interactive
cruz -c                             # continue the last conversation here
cruz bench --model <id>             # measure a model on real coding tasks
```

It shares `~/.cruzcode/config.json` with the app. It supports `/model`, `/mode`, `/plan`, `/compact`,
`/resume`, `/init`, MCP servers (`mcpServers` in the config or `.mcp.json`), hooks, skills,
`CRUZ.md` memory files, and permission rules (`Bash(npm test:*)`, `Edit(src/**)`) in
`.cruz/settings.json`.

**Your own system prompt.** `systemPrompt`, `systemPromptFile` or `~/.cruz/SYSTEM.md` replace the
built-in guidance; `appendSystemPrompt` adds to it. CruzCode adds no content filtering of its own: the
only gate is the permission prompt, which Auto-approve (`--yolo`) turns off. Whether a model declines a
request depends on the model.

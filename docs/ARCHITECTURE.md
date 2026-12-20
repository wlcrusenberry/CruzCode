# Cruz-Vibe 2: architecture proposal

Cruz-Vibe is a local-first Mac app for chatting and building software with your own models. The
interface and features follow Claude.ai and the Claude desktop app: chat, Projects, Artifacts and
a strong coding mode. All inference goes to endpoints you configure (Ollama on this Mac or another
machine, a Tiiny Pocket, or any OpenAI-compatible server). There are no Anthropic keys or endpoints
anywhere in the code, and a build check enforces that.

## 1. Tech stack

| Layer | Choice | Why |
|---|---|---|
| App shell | **Tauri 2** (Rust) | Native WKWebView window, small shell, and a bundler that produces `Cruz-Vibe.app` and the `.dmg`. Tauri 2 crates are already on this Mac (tiiny-studio uses them). |
| UI | **React 19 + TypeScript + Vite + Tailwind CSS 4** | The stack the brief asks for; fast to build a Claude-like interface. |
| Markdown | react-markdown + remark-gfm + remark-math + rehype-katex + **Shiki** | Tables, task lists, LaTeX and accurate syntax highlighting. KaTeX fonts and Shiki grammars are bundled, so nothing loads from a CDN. |
| Engine | The existing **Cruz-Vibe engine** (TypeScript), compiled with Node's `--build-sea` into a single binary and shipped as a Tauri **sidecar** | It already has the agent loop, tools, permissions, MCP, hooks, sessions, compaction and local-model hardening, all tested. The `cruz` CLI keeps sharing it. |
| State | Zustand (UI) · JSON files in `~/Library/Application Support/Cruz-Vibe` (data) | Simple, inspectable, easy to export; no native database module to rebuild. |
| Icons | lucide-react, plus a generated Cruz-Vibe icon (SVG source → `.icns`) | |

Why not Electron: the engine would run in-process, but Electron adds ~250 MB and its own
runtime. With Tauri the shell is a few MB and the engine sidecar (~150 MB, mostly the Node runtime)
is the only large piece. Electron stays relevant **as a packaging target** for apps Cruz-Vibe builds for
you (section 6).

## 2. Processes

```
┌──────────────────────── Cruz-Vibe.app ────────────────────────┐
│  Tauri shell (Rust)                                      │
│   • window, menus, shortcuts, window state               │
│   • native dialogs: open folder, save file, attach files │
│   • starts the engine sidecar, passes its URL + token    │
│   • "Reveal in Finder", "Open in Terminal / editor"      │
│                                                          │
│  WebView: React UI ──HTTP + SSE (127.0.0.1, token)──┐    │
│                                                     ▼    │
│  Sidecar: cruz-engine (Node SEA)                         │
│   • LLM providers: Ollama · OpenAI-compatible · Tiiny    │
│   • chat runner (Chat mode) · agent loop (Project mode)  │
│   • tools: files, shell, search, web, MCP, packaging     │
│   • storage: conversations, projects, artifacts         │
└──────────────────────────────────────────────────────────┘
        │ only these network destinations:
        ▼ your endpoint(s) · web pages/search when the agent uses them (optional, can be off)
```

The engine listens only on 127.0.0.1 with a one-time token, as it does today. Artifact previews
run in sandboxed iframes with **no network access**.

## 3. Model backends

A single `Provider` interface: `listModels()`, `chat(messages, tools, stream callbacks)`,
`modelInfo(id)`.

- **Ollama**: native API. `/api/tags` lists models (name, size, quantization, family).
  `/api/show` reads the real context length and whether the model supports tools or vision.
  `/api/chat` streams, with `options.num_ctx`, `temperature` and `keep_alive`, plus native tool
  calls and images.
  - *Remote Ollama (e.g. a Windows PC):* base URL `http://192.168.x.x:11434`. The README explains
    `OLLAMA_HOST=0.0.0.0` and the Windows firewall rule.
- **OpenAI-compatible** (vLLM, LM Studio, llama.cpp, LocalAI, …): `/v1/models` and
  `/v1/chat/completions` (SSE), with native tool calls and the prompt-based fallback Cruz-Vibe already
  has.
- **Tiiny Pocket**: the OpenAI-compatible provider plus the Tiiny's own routes. `/api/v1/models/running`
  marks which models are loaded on the NPU, and the thinking switch is supported.

**Model list on connect (required):** when you add or edit a connection and press *Connect*, Cruz-Vibe
lists every model the endpoint offers, with size, quantization, context length, whether it is
loaded (Tiiny) and whether it supports tools or vision. You pick one. The model picker in the
composer then shows the same list. The status dot shows *connected*, *connecting* or *error*, with
the plain-language reason (wrong key, unreachable, 502 = open TiinyOS, …) and a Retry button.

Per-connection settings: base URL, API key, default model, temperature, top-p, context window
(auto-filled from the model where the server reports it), max output tokens, thinking on/off and
tool-call mode.

## 4. The interface (Claude-like)

- **Sidebar**: New chat · search · **Projects** · recent **conversations**, grouped by date,
  with rename, delete and star · connection status · settings.
- **Chat pane**: centered column; user messages in bubbles; assistant replies rendered as rich
  Markdown (Shiki code blocks with copy, KaTeX, tables, images); streaming with a stop button;
  thinking folded away.
  - *Message actions:* copy · regenerate (with ‹ 1/2 › to switch between versions) · edit and
    resend (the conversation branches, like Claude) · continue.
- **Composer**: multi-line input that grows; attach files and images (paperclip, drag-drop, paste).
  Text and code files are included as context, images go to vision models, PDFs are converted to
  text. Model picker, mode switch (Chat / Project), and send/stop.
- **Artifacts panel** (right side, resizable): opens when a reply contains an artifact. It has
  **Preview** and **Code** tabs, a version switcher, and Copy / Download / Open in browser /
  Save to project actions.
- **Projects**: like Claude Projects. A project has a name, custom instructions, knowledge files and
  its own conversations. A project can also be **linked to a folder on disk**, which turns on
  Project (coding) mode.
- **Settings**: Connections · Models · Instructions (global system prompt, "what Cruz-Vibe should know
  about you") · Appearance (dark by default, light, system) · Coding (permission mode, allowed
  commands) · Data (export everything, storage location).
- **Shortcuts**:
  - ⌘N new chat · ⌘K search · ⌘⇧O new project · ⌘/ shortcut list · ⌘, settings
  - ⌘⇧C copy last reply · ⌘. stop · ⌘R regenerate · ⌘\ toggle artifacts · ⌘B toggle sidebar
  - ↑ edit your last message

## 5. Artifacts and multi-file projects

Local models need a simple, forgiving format. The system prompt teaches one tag:

```
<artifact id="todo-app" type="html" title="Todo app">
…complete file…
</artifact>
```

- **Types:** `html` · `react` (a single component; JSX/TSX) · `svg` · `markdown` · `mermaid` ·
  `code` (any language) · **`project`**, for multi-file work:

```
<artifact id="weather-app" type="project" title="Weather app">
<file path="package.json">…</file>
<file path="src/App.tsx">…</file>
<file path="README.md">…</file>
</artifact>
```

- **Streaming:** the parser splits a reply into text and artifacts while it streams. The card
  appears in the chat at once and the panel fills in live.
- **Versions:** reusing an `id` creates version 2, 3, … of the same artifact, with a diff
  against the previous version.
- **Previews, all offline, sandboxed, with no network:**
  - HTML and SVG render directly.
  - React is compiled in the browser with Sucrase and run against bundled copies of React and
    Tailwind.
  - Markdown renders like chat, and Mermaid renders as a diagram.
  - Projects show a file tree with highlighted files, plus a preview of `index.html` when the
    project has one.
- **Fallbacks for weaker models:** a large fenced code block automatically becomes a code artifact,
  and ```` ```html ```` blocks get a Preview button.
- **Actions:** copy, download a single file, **Download project as .zip**, **Save to disk**
  (`~/Cruz-Vibe Projects/<name>/`), and **Open as project**. The last one links the folder and switches
  to Project mode, so you can keep improving the code with the agent.

## 6. Coding mode and packaging (the critical part)

**Project mode** is the existing Cruz-Vibe agent working inside the project folder:
- **Tools:** read, write, edit and multi-edit files · glob and grep · shell (background jobs) ·
  web fetch and search · to-do list · subagents · MCP.
- **Approvals:** the same permission cards (Allow / Always / Deny) and modes (Ask, Auto-edit, Plan,
  YOLO).
- **Display:** edits show as diffs, commands as output cards, and a file-tree panel shows the
  project as it changes.

Iterating on multi-file code ("add dark mode", "the build fails, fix it") works because the agent
reads the real files, edits them, runs the build or tests, and repairs errors.

**Packaging kit** (built in, so it works even with modest models):
1. **Detect** the project type: static web, React/Vite, Node CLI, Electron, Tauri, Python
   (Tk/Qt/CLI), Swift/SwiftPM, or Go/Rust CLI.
2. **"Package as DMG"** button in the project panel, also triggered by asking *"package this as a
   DMG"*. It produces real files in the project and runs them with your approval:
   - `packaging/make-dmg.sh`: zero dependencies (uses macOS `hdiutil`). It builds a DMG with the
     app and an Applications shortcut, and uses `create-dmg` instead when installed (background
     image and icon layout).
   - **Web / React apps** → an Electron wrapper with **electron-builder** (`dmg`, `zip`), or a
     Tauri wrapper; you choose.
   - **Electron / Tauri apps** → their own bundlers (`electron-builder --mac dmg`,
     `tauri build --bundles dmg`).
   - **Python** → PyInstaller or py2app, then make-dmg. **Swift** → SwiftPM build, an `.app`
     bundle with Info.plist, then make-dmg. **CLIs** → a `.pkg` or zip.
   - App icon generation (`.icns` from an SVG/PNG), ad-hoc signing, and optional instructions for
     Developer ID signing and notarization.
3. **Other formats:** `.zip`, `.app` bundles, `.pkg`, `.tar.gz`.

These ship as built-in **skills**: step-by-step instructions plus template files the agent copies
and fills in. That keeps results reliable on 7–30B local models.

## 7. Storage and export

`~/Library/Application Support/Cruz-Vibe/` holds:
- `config.json` (0600, API keys)
- `conversations/<id>.json`, including message branches and artifact versions
- `projects/<id>.json`
- `attachments/`

Generated code lives in `~/Cruz-Vibe Projects/` (changeable).

Export options: a conversation as Markdown or JSON, a project as .zip, everything as one archive.

## 8. Build and packaging of Cruz-Vibe itself

```
npm install            # UI and build dependencies
npm run build:engine   # Cruz-Vibe engine → Node single executable (sidecar)
npm run tauri build    # Cruz-Vibe.app + Cruz_<version>_aarch64.dmg
```

Apple Silicon first. The icon comes from `assets/cruz-icon.svg`, generated by the build. The
README also covers signing and notarization if you get a Developer ID.

## 9. Repository layout

```
cruz/
  engine/            TypeScript engine (today's src/, extended): providers, agent, tools, server, storage
  engine/skills/     packaging + scaffolding skills and templates
  app/               React UI (Vite + Tailwind)
  src-tauri/         Tauri shell (Rust): sidecar, dialogs, menus, bundling config
  assets/            icon SVG and generated icon set
  scripts/           build-engine, check-no-anthropic, release
  docs/              README sections, ARCHITECTURE.md
```

## 10. Milestones

1. Engine: Ollama provider, model metadata, storage of conversations, projects and branches,
   Chat-mode runner with the artifact parser.
2. UI shell: sidebar, chat, Markdown, composer with attachments, settings and model list.
3. Artifacts panel with sandboxed previews, versions and project materialization.
4. Project mode UI (tool cards, diffs, file tree) on the existing agent.
5. Packaging kit: detection, templates, skills, the "Package as DMG" flow.
6. Tauri shell, icon, `tauri build` → DMG; README; tests against your local Ollama.

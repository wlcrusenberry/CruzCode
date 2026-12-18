---
name: build-app
description: Scaffold and build a complete multi-file application or project from a description (web, desktop, CLI, API). Use when the user asks to create, generate or scaffold an app or project.
---
# Building a complete application

1. **Decide the stack** from the request. Prefer the simplest stack that fully works and that the user can run
   with tools they have: a static HTML/CSS/JS app needs nothing; React + Vite + TypeScript for a richer web UI;
   Node or Python for servers and CLIs; Swift for a native Mac app. State the choice in one line.
2. **Plan the files** with TodoWrite: config (package.json / pyproject.toml), entry point, source modules, styles,
   tests when sensible, `README.md` (what it is, requirements, run, build, package), `.gitignore`.
3. **Write every file completely** with Write. No placeholders, no "rest of code here", no TODO stubs for
   features the user asked for. Keep modules small and focused.
4. **Install and run it**: `npm install` / `pip install -r requirements.txt` (ask first if it downloads a lot), then
   build, run the tests, or start it briefly (background shell) and check its output. Fix every error you see.
5. **Report**: what was built, how to run it, and what is not done. Offer to package it (the package-dmg skill on macOS, package-windows on Windows).

Conventions: modern syntax; no network resources at runtime unless the app needs them; sensible defaults; clear
error messages; accessible HTML (labels, contrast); responsive layout; dark-mode friendly CSS when it's a UI.

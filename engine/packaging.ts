// The "Package as App" feature: recognise what kind of project a folder holds, and copy the right packaging scripts
// into it. macOS (here): packaging/build-dmg.sh plus helpers, a .app in a .dmg. Windows: packaging-win.ts.
// The agent then runs and repairs them.
import fs from 'node:fs';
import path from 'node:path';
import { skillsDir } from './paths.ts';

export type Kind = 'static-web' | 'web-build' | 'electron' | 'tauri' | 'python' | 'swiftpm' | 'xcode' | 'node-cli' | 'go' | 'rust' | 'app-bundle' | 'unknown';

export type Detection = {
  kind: Kind;
  label: string;
  name: string;
  version: string;
  bundleId: string;
  /** Where the built web files end up (web kinds). */
  webDir?: string;
  route: string;
  hasPackaging: boolean;
  needs: string[];
  /** What it packages for: the system Cruz-Vibe runs on. */
  target: Target;
  /** False when this kind of project can't be packaged for the target (a Swift app on Windows). */
  supported: boolean;
};
export type Target = 'mac' | 'windows';
export const defaultTarget = (): Target => (process.platform === 'win32' ? 'windows' : 'mac');

const LABEL: Record<Kind, string> = {
  'static-web': 'Static web app',
  'web-build': 'Web app with a build step',
  electron: 'Electron app',
  tauri: 'Tauri app',
  python: 'Python app',
  swiftpm: 'Swift package',
  xcode: 'Xcode project',
  'node-cli': 'Node.js command-line tool',
  go: 'Go program',
  rust: 'Rust program',
  'app-bundle': 'Existing .app bundle',
  unknown: 'Unrecognized project',
};

const readJson = (f: string) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return undefined;
  }
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 30) || 'app';
const titleCase = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();

export function detect(root: string, target: Target = defaultTarget()): Detection {
  const has = (p: string) => fs.existsSync(path.join(root, p));
  const files = (() => {
    try {
      return fs.readdirSync(root);
    } catch {
      return [];
    }
  })();
  const pkg = readJson(path.join(root, 'package.json'));
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  let kind: Kind = 'unknown';
  let webDir: string | undefined;
  const needs: string[] = [];

  if (pkg && (deps.electron || deps['electron-builder'])) kind = 'electron';
  else if (has('src-tauri') || deps['@tauri-apps/cli']) kind = 'tauri';
  else if (pkg && (deps.vite || deps.react || deps.vue || deps.svelte || deps['react-scripts'] || deps.next || deps.parcel || deps.webpack)) {
    kind = 'web-build';
    webDir = deps.next ? 'out' : deps['react-scripts'] ? 'build' : 'dist';
  } else if (pkg?.bin) kind = 'node-cli';
  else if (has('index.html')) {
    kind = 'static-web';
    webDir = '.';
  } else if (has('public/index.html') && !pkg) {
    kind = 'static-web';
    webDir = 'public';
  } else if (has('Package.swift')) kind = 'swiftpm';
  else if (files.some((f) => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace'))) kind = 'xcode';
  else if (has('pyproject.toml') || has('requirements.txt') || files.some((f) => f.endsWith('.py'))) kind = 'python';
  else if (has('go.mod')) kind = 'go';
  else if (has('Cargo.toml')) kind = 'rust';
  else if (files.some((f) => f.endsWith('.app'))) kind = 'app-bundle';

  const rawName = pkg?.productName ?? pkg?.name ?? path.basename(root);
  const name = titleCase(String(rawName).replace(/^@[^/]+\//, '')) || 'App';
  let version = pkg?.version ?? '1.0.0';
  const py = (() => {
    try {
      return fs.readFileSync(path.join(root, 'pyproject.toml'), 'utf8');
    } catch {
      return '';
    }
  })();
  const pv = py.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (pv) version = pv;

  const win = target === 'windows';
  if (!win && ['static-web', 'web-build', 'swiftpm'].includes(kind)) needs.push('Xcode Command Line Tools (swiftc): xcode-select --install');
  if (kind === 'web-build' || kind === 'electron' || kind === 'tauri' || kind === 'node-cli' || (win && kind === 'static-web')) needs.push('Node.js and npm');
  if (kind === 'electron' || (win && (kind === 'static-web' || kind === 'web-build'))) needs.push('electron and electron-builder (npm, downloaded on first build)');
  if (kind === 'tauri') needs.push(win ? 'Rust (rustup), the Tauri CLI and the Visual Studio C++ build tools' : 'Rust (rustup) and the Tauri CLI');
  if (kind === 'python') needs.push('Python 3 and PyInstaller (pip, downloaded on first build)');
  if (win && kind === 'python') needs.push('Inno Setup for a setup.exe (winget install JRSoftware.InnoSetup); without it you get a .zip');
  if (win && kind === 'go') needs.push('Go');
  if (win && kind === 'rust') needs.push('Rust (rustup)');

  const route: Record<Kind, string> = {
    'static-web': 'Native window (WKWebView) around the web files → .app → .dmg. No downloads.',
    'web-build': `npm run build → native window around ${webDir}/ → .app → .dmg`,
    electron: 'electron-builder → .dmg and .zip',
    tauri: 'tauri build --bundles dmg',
    python: 'PyInstaller → .app → .dmg',
    swiftpm: 'swift build → .app bundle → .dmg',
    xcode: 'xcodebuild → .app → .dmg',
    'node-cli': 'Build and install script → .pkg / .zip (a CLI needs no .app)',
    go: 'go build → .pkg / .zip, or .app → .dmg if it has a GUI',
    rust: 'cargo build --release → .pkg / .zip, or .app → .dmg if it has a GUI',
    'app-bundle': 'Sign the existing .app → .dmg',
    unknown: 'Cruz-Vibe will inspect the project and choose a route',
  };

  const winRoute: Record<Kind, string> = {
    'static-web': 'Electron around the web files → setup.exe and .zip',
    'web-build': `npm run build → Electron around ${webDir}/ → setup.exe and .zip`,
    electron: 'electron-builder → setup.exe (NSIS) and .zip',
    tauri: 'tauri build --bundles nsis → setup.exe',
    python: 'PyInstaller → app folder → setup.exe (Inno Setup) or .zip',
    swiftpm: 'Swift apps can only be packaged on a Mac',
    xcode: 'Xcode projects can only be packaged on a Mac',
    'node-cli': 'npm pack → a .tgz to install with npm install -g (a command-line tool needs no installer)',
    go: 'go build → .exe → .zip',
    rust: 'cargo build --release → .exe → .zip',
    'app-bundle': 'A macOS .app can only be packaged on a Mac',
    unknown: 'Cruz-Vibe will inspect the project and choose a route',
  };
  const supported = !(win && (kind === 'swiftpm' || kind === 'xcode' || kind === 'app-bundle'));
  const user = process.env.USER ?? process.env.USERNAME ?? 'me';
  return { kind, label: LABEL[kind], name, version, bundleId: `com.${slug(user)}.${slug(name)}`, webDir, route: (win ? winRoute : route)[kind], hasPackaging: has(win ? 'packaging/build-installer.ps1' : 'packaging/build-dmg.sh'), needs, target, supported };
}

/** Copy the packaging scripts into <root>/packaging and write build-dmg.sh for the detected route. */
export function scaffold(root: string, o: { name?: string; bundleId?: string; version?: string; route?: 'webview' | 'electron' } = {}): { files: string[]; command: string; detection: Detection } {
  const d = detect(root, 'mac');
  const name = (o.name || d.name).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/["$`\\]/g, '').trim() || 'App';
  const bundleId = (o.bundleId || d.bundleId).replace(/[^\w.-]/g, '');
  const version = (o.version || d.version).replace(/[^\w.-]/g, '');
  const tpl = path.join(skillsDir(), 'package-dmg', 'templates');
  const out = path.join(root, 'packaging');
  fs.mkdirSync(out, { recursive: true });
  const written: string[] = [];
  const copy = (from: string, to: string, exec = false) => {
    const dest = path.join(out, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(tpl, from), dest);
    if (exec) fs.chmodSync(dest, 0o755);
    written.push(path.relative(root, dest));
  };
  copy('make-dmg.sh', 'make-dmg.sh', true);
  copy('make-app-bundle.sh', 'make-app-bundle.sh', true);
  copy('make-icns.sh', 'make-icns.sh', true);

  const useElectron = d.kind === 'electron' || (o.route === 'electron' && (d.kind === 'web-build' || d.kind === 'static-web'));
  const icon = ['packaging/icon.png', 'packaging/icon.svg', 'icon.png', 'public/icon.png', 'assets/icon.png'].find((p) => fs.existsSync(path.join(root, p))) ?? '';
  const head = `#!/bin/bash
# Builds ${name} as a macOS app and packs it into dist/${name.replace(/ /g, '-')}-<version>.dmg.
# Generated by Cruz-Vibe; edit freely. Rerun any time: packaging/build-dmg.sh
set -euo pipefail
cd "$(dirname "$0")/.."
APP_NAME="${name}"
BUNDLE_ID="${bundleId}"
VERSION="${version}"
ICON="${icon}"   # a 1024×1024 PNG or an SVG; leave empty for the default icon
# every run gets a build number, so earlier DMGs are never overwritten
BUILD=$(( $(cat packaging/.build-number 2>/dev/null || echo 0) + 1 )); echo "$BUILD" > packaging/.build-number
`;
  let body = '';
  if (useElectron) {
    copy('electron/main.cjs', 'electron/main.cjs');
    const yml = fs.readFileSync(path.join(tpl, 'electron', 'electron-builder.yml'), 'utf8').replaceAll('__BUNDLE_ID__', bundleId).replaceAll('__APP_NAME__', name).replaceAll('__WEB_DIR__', d.webDir ?? 'dist');
    fs.writeFileSync(path.join(out, 'electron', 'electron-builder.yml'), yml);
    written.push('packaging/electron/electron-builder.yml');
    body = d.kind === 'electron'
      ? `npm install\nnpx electron-builder --mac dmg zip -c.artifactName='\${productName}-\${version}-build'"$BUILD"'.\${ext}'\nls -lh dist*/*.dmg 2>/dev/null || true\n`
      : `npm install\n[ -f package.json ] && npm run build --if-present\nnpm install --no-save electron electron-builder\nWEB_DIR="${d.webDir ?? 'dist'}" npx electron-builder --config packaging/electron/electron-builder.yml --mac dmg zip -c.artifactName='\${productName}-\${version}-build'"$BUILD"'.\${ext}'\nls -lh dist-desktop/*.dmg\n`;
  } else if (d.kind === 'static-web' || d.kind === 'web-build') {
    copy('webview/build-webview-app.sh', 'build-webview-app.sh', true);
    copy('webview/main.swift', 'webview/main.swift');
    body = `${d.kind === 'web-build' ? `npm install\nnpm run build\n` : ''}WEB_DIR="${d.webDir}"
${d.webDir === '.' ? `# copy only the site's files (not packaging/, build/ or dist/)
STAGE="build/web"; rm -rf "$STAGE"; mkdir -p "$STAGE"
rsync -a --exclude packaging --exclude build --exclude dist --exclude .git --exclude node_modules ./ "$STAGE/"
WEB_DIR="$STAGE"
` : ''}packaging/build-webview-app.sh "$WEB_DIR" "$APP_NAME" "$BUNDLE_ID" "$VERSION" "$ICON" build
packaging/make-dmg.sh "build/$APP_NAME.app" "$APP_NAME" "$VERSION" dist
`;
  } else if (d.kind === 'tauri') {
    body = `npm install\nnpx tauri build --bundles dmg\nmkdir -p dist\nSRC="$(ls -t src-tauri/target/release/bundle/dmg/*.dmg | head -1)"\nDEST="dist/$(echo "$APP_NAME" | tr ' ' '-')-$VERSION-build$BUILD.dmg"\ncp -n "$SRC" "$DEST"\nls -lh "$DEST"\n`;
  } else if (d.kind === 'python') {
    const entry = ['main.py', 'app.py', '__main__.py', 'run.py'].find((f) => fs.existsSync(path.join(root, f))) ?? 'main.py';
    body = `python3 -m venv .venv-build
source .venv-build/bin/activate
[ -f requirements.txt ] && pip install -r requirements.txt
pip install pyinstaller
pyinstaller --noconfirm --windowed --name "$APP_NAME" --osx-bundle-identifier "$BUNDLE_ID" ${'${ICON:+--icon "$ICON"}'} ${entry}
packaging/make-dmg.sh "dist/$APP_NAME.app" "$APP_NAME" "$VERSION" dist
`;
  } else if (d.kind === 'swiftpm') {
    body = `swift build -c release
EXE="$(swift build -c release --show-bin-path)/$(swift package describe --type json | python3 -c 'import json,sys; print([p["name"] for p in json.load(sys.stdin)["products"] if "executable" in p["type"]][0])')"
packaging/make-app-bundle.sh "$EXE" "$APP_NAME" "$BUNDLE_ID" "$VERSION" "$ICON" build
packaging/make-dmg.sh "build/$APP_NAME.app" "$APP_NAME" "$VERSION" dist
`;
  } else if (d.kind === 'app-bundle') {
    body = `APP="$(ls -d *.app | head -1)"\npackaging/make-dmg.sh "$APP" "$APP_NAME" "$VERSION" dist\n`;
  } else {
    body = `# TODO(Cruz-Vibe): build the app for this project (${d.label}) into build/$APP_NAME.app, for example with
# packaging/make-app-bundle.sh <executable> "$APP_NAME" "$BUNDLE_ID" "$VERSION" "$ICON" build
packaging/make-dmg.sh "build/$APP_NAME.app" "$APP_NAME" "$VERSION" dist
`;
  }
  const script = path.join(out, 'build-dmg.sh');
  fs.writeFileSync(script, head + '\n' + body);
  fs.chmodSync(script, 0o755);
  written.push('packaging/build-dmg.sh');

  ignoreBuildOutput(root);
  return { files: written, command: 'packaging/build-dmg.sh', detection: d };
}

/** Keep build output out of git. */
export function ignoreBuildOutput(root: string) {
  const gi = path.join(root, '.gitignore');
  const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  const add = ['build/', 'dist/', 'dist-desktop/', '.venv-build/'].filter((l) => !cur.split(/\r?\n/).includes(l));
  if (add.length) fs.writeFileSync(gi, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + add.join('\n') + '\n');
}

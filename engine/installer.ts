// Installing Git and the GitHub CLI for people who don't have them: CruzCode writes a short, readable script and opens
// it in Terminal (Mac) or PowerShell (Windows), so the user watches every step and types their own password if the
// system asks. Settings checks again on its own until the tool shows up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export type InstallTool = 'git' | 'gh' | 'gh-login';

/** Where installers put git and gh, which an app opened from the Dock or Start menu may not have on its PATH. */
export function extraBinDirs(platform = process.platform): string[] {
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return [path.join(pf, 'GitHub CLI'), path.join(pf, 'Git', 'cmd'), path.join(local, 'Microsoft', 'WinGet', 'Links')];
  }
  return ['/opt/homebrew/bin', '/usr/local/bin'];
}

/** Adds those folders to this process's PATH, so a tool installed while CruzCode is open is found without a restart. */
export function widenPath(): void {
  const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  let changed = false;
  for (const d of extraBinDirs()) if (!parts.includes(d) && fs.existsSync(d)) (parts.push(d), (changed = true));
  if (changed) process.env.PATH = parts.join(path.delimiter);
}

/** Is this command installed and working? */
export function hasTool(cmd: 'git' | 'gh'): boolean {
  widenPath();
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  return r.status === 0;
}

const MAC_SIGN_IN = `
echo
echo "Next: sign in to GitHub so CruzCode can use your account."
echo "Choose HTTPS and 'Login with a web browser' if asked. Press Ctrl-C to skip."
echo
gh auth login --hostname github.com --git-protocol https --web || true`;

const MAC_DONE = `
echo
echo "All done. You can close this window and go back to CruzCode: it notices on its own."`;

/** The script shown to the user. Plain shell / PowerShell, nothing hidden. */
export function installScript(tool: InstallTool, platform = process.platform): { ext: string; text: string } {
  if (platform === 'win32') {
    const head = `$Host.UI.RawUI.WindowTitle = 'CruzCode'\n$env:Path += ';' + (@('${extraBinDirs('win32').join("','")}') -join ';')\n`;
    const winget = (id: string, name: string, url: string) => `
if (Get-Command winget -ErrorAction SilentlyContinue) {
  Write-Host 'Installing ${name} with winget (Windows Package Manager)...'
  winget install --id ${id} --exact --source winget
} else {
  Write-Host 'winget is not available on this PC. Opening the ${name} download page instead.'
  Start-Process '${url}'
}`;
    const signIn = `
Write-Host ''
Write-Host 'Next: sign in to GitHub so CruzCode can use your account. Press Ctrl-C to skip.'
gh auth login --hostname github.com --git-protocol https --web`;
    const done = `\nWrite-Host ''\nWrite-Host 'All done. You can close this window and go back to CruzCode: it notices on its own.'\n`;
    if (tool === 'git') return { ext: 'ps1', text: head + "Write-Host 'CruzCode: installing Git'\n" + winget('Git.Git', 'Git', 'https://git-scm.com/download/win') + done };
    if (tool === 'gh-login') return { ext: 'ps1', text: head + "Write-Host 'CruzCode: signing in to GitHub'\n" + signIn + done };
    return {
      ext: 'ps1',
      text:
        head +
        "Write-Host 'CruzCode: installing the GitHub CLI (gh)'\nif (Get-Command gh -ErrorAction SilentlyContinue) { Write-Host 'Already installed.' } else {" +
        winget('GitHub.cli', 'the GitHub CLI', 'https://cli.github.com') +
        `\n}\nif (Get-Command gh -ErrorAction SilentlyContinue) {${signIn}\n}` +
        done,
    };
  }
  if (platform === 'linux') return linuxScript(tool);
  const head = `#!/bin/bash
clear
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
`;
  if (tool === 'git')
    return {
      ext: 'command',
      text:
        head +
        `echo "CruzCode: installing Git"
echo
if git --version >/dev/null 2>&1; then
  echo "Git is already installed: $(git --version)"
else
  echo "macOS will show a window offering the Command Line Developer Tools, which include Git."
  echo "Click Install there and wait for it to finish (a few minutes)."
  xcode-select --install
fi` +
        MAC_DONE,
    };
  if (tool === 'gh-login') return { ext: 'command', text: head + 'echo "CruzCode: signing in to GitHub"' + MAC_SIGN_IN + MAC_DONE };
  return {
    ext: 'command',
    text:
      head +
      `echo "CruzCode: installing the GitHub CLI (gh)"
echo
if command -v gh >/dev/null 2>&1; then
  echo "Already installed: $(gh --version | head -1)"
elif command -v brew >/dev/null 2>&1; then
  echo "Installing with Homebrew..."
  brew install gh || exit 1
else
  echo "Downloading the official installer from github.com/cli/cli ..."
  url=$(curl -fsSL https://api.github.com/repos/cli/cli/releases/latest | grep -o 'https://[^"]*_macOS_universal\\.pkg' | head -1)
  if [ -z "$url" ]; then echo "Couldn't find the installer. Get it from https://cli.github.com"; open https://cli.github.com; exit 1; fi
  tmp=$(mktemp -d)
  curl -fL --progress-bar -o "$tmp/gh.pkg" "$url" || exit 1
  if ! pkgutil --check-signature "$tmp/gh.pkg" | grep -q "Developer ID Installer: GitHub"; then
    echo "The download isn't signed by GitHub, so it was not installed."; exit 1
  fi
  echo
  echo "The installer is signed by GitHub. macOS will now ask for your Mac password to install it."
  sudo installer -pkg "$tmp/gh.pkg" -target / || exit 1
  rm -rf "$tmp"
fi
command -v gh >/dev/null 2>&1 || exit 1` +
      MAC_SIGN_IN +
      MAC_DONE,
  };
}

// Linux: the distribution's own package manager (apt, dnf, pacman, zypper), asking for the password in the open
function linuxScript(tool: InstallTool): { ext: string; text: string } {
  const head = `#!/bin/bash
clear
`;
  if (tool === 'gh-login') return { ext: 'sh', text: head + 'echo "CruzCode: signing in to GitHub"' + MAC_SIGN_IN + MAC_DONE };
  const [name, cmd, pkg] = tool === 'git' ? ['Git', 'git', 'git'] : ['the GitHub CLI (gh)', 'gh', 'gh'];
  return {
    ext: 'sh',
    text:
      head +
      `echo "CruzCode: installing ${name}"
echo
if command -v ${cmd} >/dev/null 2>&1; then
  echo "Already installed: $(${cmd} --version | head -1)"
else
  echo "Installing with your system's package manager. It will ask for your password."
  echo
  if command -v apt-get >/dev/null 2>&1; then sudo apt-get update && sudo apt-get install -y ${pkg}
  elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y ${pkg}
  elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm ${tool === 'gh' ? 'github-cli' : 'git'}
  elif command -v zypper >/dev/null 2>&1; then sudo zypper install -y ${pkg}
  else echo "No supported package manager found. See ${tool === 'gh' ? 'https://cli.github.com' : 'https://git-scm.com/download/linux'}"; exit 1
  fi
fi
command -v ${cmd} >/dev/null 2>&1 || { echo; echo "${name} was not installed."; echo "Press Enter to close."; read -r _; exit 1; }` +
      (tool === 'gh' ? MAC_SIGN_IN : '') +
      MAC_DONE +
      `
echo "Press Enter to close."; read -r _`,
  };
}

/** Writes the script under `dir` and opens it in a terminal window the user can see. */
export function openInstaller(tool: InstallTool, dir: string): { file: string } {
  const { ext, text } = installScript(tool);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `cruz-install-${tool}.${ext}`);
  fs.writeFileSync(file, text, { mode: 0o755 });
  if (process.env.CRUZ_INSTALLER_DRY) return { file }; // tests: write the script, open nothing
  if (process.platform === 'darwin') {
    spawn('open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'linux') {
    const term = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'kitty', 'alacritty', 'xterm'].find((t) => spawnSync('/bin/sh', ['-c', `command -v ${t}`]).status === 0);
    if (!term) throw new Error(`No terminal app found. Run this in a terminal: bash ${file}`);
    // each terminal takes the program to run its own way
    const args = term === 'gnome-terminal' ? ['--', 'bash', file] : term === 'konsole' ? ['-e', 'bash', file] : term === 'xfce4-terminal' ? ['-x', 'bash', file] : term === 'kitty' ? ['bash', file] : ['-e', 'bash', file];
    spawn(term, args, { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('cmd.exe', ['/d', '/s', '/c', `start "CruzCode" powershell.exe -NoExit -ExecutionPolicy Bypass -File "${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  }
  return { file };
}

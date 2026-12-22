// The system the interface runs on: ⌘ and Finder on a Mac, Ctrl and Explorer on Windows and Linux.
const ua = typeof navigator === 'undefined' ? '' : `${(navigator as any).userAgentData?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
export const IS_MAC = /Mac|iPhone|iPad/i.test(ua);
export const IS_WIN = !IS_MAC && /Win/i.test(ua);

/** A shortcut written with Mac symbols ("⌘ ⇧ O"), as this system shows it ("Ctrl+Shift+O" off the Mac). */
export function kbd(mac: string): string {
  if (IS_MAC) return mac;
  return mac
    .replace(/⌘\s*/g, 'Ctrl+')
    .replace(/⇧\s*/g, 'Shift+')
    .replace(/⌥\s*/g, 'Alt+')
    .replace(/↩/g, 'Enter')
    .replace(/\+\s+/g, '+');
}

/** What packaging makes here. */
export const PACKAGE = IS_WIN
  ? { title: 'Package as a Windows app (setup.exe)', short: 'a Windows installer', file: 'setup.exe', script: 'packaging\\build-installer.ps1' }
  : { title: 'Package as a Mac app (.dmg)', short: 'a Mac app and DMG', file: '.dmg', script: 'packaging/build-dmg.sh' };

/** "this Mac" / "this PC"; "Finder" / "Explorer". */
export const THIS_COMPUTER = IS_MAC ? 'this Mac' : 'this PC';
export const FILE_MANAGER = IS_MAC ? 'Finder' : IS_WIN ? 'Explorer' : 'Files';

/** The last part of a folder or file path, on any system. */
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

// "Check Application": fixed rules read straight from the app's settings and code. No AI decides a result here, and
// nothing is ever called approved: Apple and Google make that decision, partly by hand. The same rules run after
// every change in Mobile App mode; the ones CruzCode can fix go back to the model.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { templatesDir } from './paths.ts';
import { ensureTool, runTool, toolEnv } from './toolchain.ts';
import { readNotes } from './appbuild.ts';
import type { BuildKind } from './appbuild.ts';
import { usesData } from './backend.ts';

export const RULES_DATE = '2026-12-21';
export type Finding = {
  id: string;
  /** block: would very likely be refused. warn: may be, or needs a look. todo: done by hand on the store's site. */
  level: 'block' | 'warn' | 'todo';
  store: 'Apple' | 'Google' | 'Both' | 'Web';
  title: string;
  detail: string;
  /** cruz: CruzCode can fix it in the code. you: it needs your decision or details. store: done on the store's site. */
  who: 'cruz' | 'you' | 'store';
  rule?: { name: string; url: string };
  /** what the button beside it opens: the app details form, the icon maker, or a step-by-step guide */
  open?: 'details' | 'icon' | string;
  done?: boolean;
};
export type CheckReport = { kind: BuildKind; version: string; at: number; rulesDate: string; findings: Finding[]; checked: number; verdict: string };

const apple = (n: string, name: string) => ({ name: `Apple rule ${n}: ${name}`, url: `https://developer.apple.com/app-store/review/guidelines/#${n}` });
const google = (id: number, name: string) => ({ name: `Google Play: ${name}`, url: `https://support.google.com/googleplay/android-developer/answer/${id}` });
const R = {
  complete: apple('2.1', 'finished apps only'),
  metadata: apple('2.3', 'accurate information'),
  minimum: apple('4.2', 'more than a website'),
  privacy: apple('5.1.1', 'privacy'),
  sharing: apple('5.1.2', 'sharing data'),
  pay: apple('3.1.1', 'in-app purchase'),
  login: apple('4.8', 'login choices'),
  security: apple('1.6', 'data security'),
  icon: { name: 'Apple: app icons', url: 'https://developer.apple.com/design/human-interface-guidelines/app-icons' },
  encryption: { name: 'Apple: encryption', url: 'https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations' },
  del: { name: 'Apple: account deletion', url: 'https://developer.apple.com/support/offering-account-deletion-in-your-app/' },
  gDel: google(13327111, 'account deletion'),
  gPrivacy: google(10144311, 'user data'),
  gTarget: google(11926878, 'Android version'),
  gPerm: google(9888170, 'sensitive permissions'),
  gSafety: google(10787469, 'data safety'),
  gRating: google(9859655, 'content rating'),
  gGraphics: google(9866151, 'pictures and screenshots'),
};

/** Permissions a package brings, and the iPhone sentence that must explain each. */
const ASKS: Record<string, { key: string; what: string }> = {
  'expo-camera': { key: 'NSCameraUsageDescription', what: 'the camera' },
  'expo-location': { key: 'NSLocationWhenInUseUsageDescription', what: 'location' },
  'expo-image-picker': { key: 'NSPhotoLibraryUsageDescription', what: 'photos' },
  'expo-media-library': { key: 'NSPhotoLibraryUsageDescription', what: 'photos' },
  'expo-contacts': { key: 'NSContactsUsageDescription', what: 'contacts' },
  'expo-calendar': { key: 'NSCalendarsFullAccessUsageDescription', what: 'the calendar' },
  'expo-local-authentication': { key: 'NSFaceIDUsageDescription', what: 'Face ID' },
  'expo-tracking-transparency': { key: 'NSUserTrackingUsageDescription', what: 'tracking' },
};
const SENSITIVE = new Set(['READ_SMS', 'SEND_SMS', 'RECEIVE_SMS', 'READ_CALL_LOG', 'ACCESS_BACKGROUND_LOCATION', 'MANAGE_EXTERNAL_STORAGE', 'QUERY_ALL_PACKAGES', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'USE_EXACT_ALARM', 'REQUEST_INSTALL_PACKAGES']);
/** Real-looking secrets, which anyone can read out of a published app. */
const SECRET = /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xox[bp]-[A-Za-z0-9-]{20,}|xai-[A-Za-z0-9]{30,})\b|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/;
const AI_HOSTS = /api\.openai\.com|generativelanguage\.googleapis\.com|api\.x\.ai|api\.mistral\.ai|openrouter\.ai|api\.deepseek\.com/;

/** A PNG's size, and whether any part of it is see-through. */
export function pngInfo(file: string): { w: number; h: number; transparent: boolean } | null {
  const b = fs.readFileSync(file);
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) return null;
  const [w, h, depth, type, interlaced] = [b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25], b[28]];
  const data: Buffer[] = [];
  let trns = false;
  for (let p = 8; p + 8 <= b.length; ) {
    const n = b.readUInt32BE(p);
    const t = b.toString('latin1', p + 4, p + 8);
    if (t === 'tRNS') trns = true;
    if (t === 'IDAT') data.push(b.subarray(p + 8, p + 8 + n));
    p += 12 + n;
  }
  if (trns || type === 4) return { w, h, transparent: true };
  if (type !== 6) return { w, h, transparent: false };
  if (depth !== 8 || interlaced) return { w, h, transparent: true }; // can't tell: ask for a plain one
  const raw = inflateSync(Buffer.concat(data));
  const s = w * 4;
  let prev = Buffer.alloc(s);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (s + 1)];
    const cur = Buffer.from(raw.subarray(y * (s + 1) + 1, (y + 1) * (s + 1)));
    for (let i = 0; i < s; i++) {
      const a = i >= 4 ? cur[i - 4] : 0;
      const u = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      let v = 0;
      if (filter === 1) v = a;
      else if (filter === 2) v = u;
      else if (filter === 3) v = (a + u) >> 1;
      else if (filter === 4) {
        const q = a + u - c;
        const [x, y2, z] = [Math.abs(q - a), Math.abs(q - u), Math.abs(q - c)];
        v = x <= y2 && x <= z ? a : y2 <= z ? u : c;
      }
      cur[i] = (cur[i] + v) & 255;
    }
    for (let i = 3; i < s; i += 4) if (cur[i] !== 255) return { w, h, transparent: true };
    prev = cur;
  }
  return { w, h, transparent: false };
}

const SKIP = new Set(['node_modules', 'dist', 'build', '.expo', '.cruzapp', '.cruz', '.git', 'public', 'scripts', 'data', 'ios', 'android']);
function sources(dir: string, root = dir): { file: string; text: string }[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const f = path.join(dir, e.name);
    if (e.isSymbolicLink() || SKIP.has(e.name)) return [];
    if (e.isDirectory()) return sources(f, root);
    if (!/\.(jsx?|tsx?|mjs)$/.test(e.name) || /\.config\.|\.test\./.test(e.name)) return [];
    // comments don't count: only what the app does
    return [{ file: path.relative(root, f), text: fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '') }];
  });
}
const json = (f: string): any => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const opens = (url: string) => fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0' } }).then((r) => r.ok, () => false);
const isStarter = (root: string, kind: BuildKind, rel: string) => {
  try {
    const h = (f: string) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
    return h(path.join(root, rel)) === h(path.join(templatesDir(), kind, rel));
  } catch {
    return false;
  }
};

/** Expo's own reading of the app: the exact iPhone and Android settings its builds will use. */
async function expoConfig(root: string): Promise<{ cfg: any; plist: any; manifest: any; error?: string }> {
  const cli = path.join(root, 'node_modules', 'expo', 'bin', 'cli');
  const fallback = json(path.join(root, 'app.json'))?.expo ?? {};
  if (!fs.existsSync(cli)) return { cfg: fallback, plist: fallback.ios?.infoPlist ?? {}, manifest: {} };
  const r = await runTool(await ensureTool('node'), [cli, 'config', '--type', 'introspect', '--json'], { cwd: root, timeoutMs: 60_000, env: toolEnv({ CI: '1' }) });
  try {
    const cfg = JSON.parse(r.output.slice(r.output.indexOf('{'), r.output.lastIndexOf('}') + 1));
    const m = cfg._internal?.modResults;
    return { cfg, plist: m?.ios?.infoPlist ?? {}, manifest: m?.android?.manifest?.manifest ?? {} };
  } catch {
    return { cfg: fallback, plist: fallback.ios?.infoPlist ?? {}, manifest: {}, error: r.output.split('\n').slice(0, 6).join('\n') };
  }
}

/** Every finding for an app. quick: only what can be read from the files (after each change); no internet used. */
export async function checkApplication(root: string, kind: BuildKind, quick = false): Promise<CheckReport> {
  const out: Finding[] = [];
  let checked = 0;
  const rule = (id: string, bad: unknown, f: Omit<Finding, 'id'>) => {
    checked++;
    if (bad) out.push({ id, ...f });
  };
  const files = sources(root);
  const src = files.map((f) => f.text).join('\n');
  const where = (re: RegExp) => files.filter((f) => re.test(f.text)).map((f) => f.file).slice(0, 3).join(', ');
  const pkg = json(path.join(root, 'package.json')) ?? {};
  const deps = Object.keys(pkg.dependencies ?? {});
  const has = (re: RegExp) => deps.some((d) => re.test(d));
  const both = kind === 'web' ? 'Web' : 'Both';
  const imports = (d: string) => new RegExp(`from\\s+['"]${d.replace(/[/\\-]/g, '\\$&')}['"/]|require\\(['"]${d.replace(/[/\\-]/g, '\\$&')}['"/]`).test(src);

  // ---- both kinds of app
  const starterApp = kind === 'web' ? isStarterApp(root, 'src/App.jsx') : isStarterApp(root, 'App.js');
  rule('starter', starterApp, { level: 'block', store: both, who: 'you', title: 'The app is still the empty starter', detail: 'Describe your app in the chat, and CruzCode builds it.', rule: kind === 'web' ? undefined : R.complete });
  const PLACE = /lorem ipsum|\bcoming soon\b|placeholder text|\bTODO\b|under construction/i;
  rule('placeholder', PLACE.test(src), { level: 'block', store: both, who: 'cruz', title: 'Unfinished or placeholder text', detail: `Found in ${where(PLACE)}. Replace it with real words, or take that part out.`, rule: kind === 'web' ? undefined : R.complete });
  rule('secret', SECRET.test(src), { level: 'block', store: both, who: 'cruz', title: 'A secret key is written in the app', detail: `Found in ${where(SECRET)}. Anyone can read it out of a published app and use it. Take it out of the code, and replace the key at the service it came from.`, rule: R.security });
  const HTTP = /['"`]http:\/\/(?!localhost|127\.|\$\{|www\.w3\.org)/;
  rule('insecure', HTTP.test(src), { level: 'warn', store: both, who: 'cruz', title: 'Uses an unprotected http:// address', detail: `Found in ${where(HTTP)}. Use https:// so nobody can read or change it on the way.`, rule: R.security });
  const accounts = /\bsignUp\s*\(|\b(createUser|createAccount|createUserWithEmail\w*)\s*\(/.test(src.replace(/export (async )?function signUp\([^]*?\n\}/, ''));
  const appSrc = files.filter((f) => !/lib\/data\.js$/.test(f.file)).map((f) => f.text).join('\n');
  rule('delete-account', accounts && !/deleteAccount|deleteUser|delete (my |your )?account/i.test(appSrc), { level: kind === 'web' ? 'warn' : 'block', store: both, who: 'cruz', title: 'People can sign up but can’t delete their account', detail: 'Add “Delete my account” in the app’s settings, with a confirmation. deleteAccount() from src/lib/data.js does it.', rule: R.del });
  const AI = AI_HOSTS.test(src);
  rule('ai-consent', AI && !/consent|agree|permission to (send|share)/i.test(appSrc), { level: 'warn', store: both, who: 'cruz', title: 'Sends what people type to an outside AI without asking', detail: 'Say which company receives it and get a yes first.', rule: R.sharing });

  if (kind === 'web') {
    const html = fs.existsSync(path.join(root, 'index.html')) ? fs.readFileSync(path.join(root, 'index.html'), 'utf8') : '';
    rule('title', !/<title>\s*(?!My app|Vite|__APP)[^<]{2,}<\/title>/i.test(html), { level: 'warn', store: 'Web', who: 'cruz', title: 'The page has no real title', detail: 'The title in index.html is what people see in the browser tab and in search results.' });
    rule('viewport', !/name=["']viewport["']/.test(html), { level: 'warn', store: 'Web', who: 'cruz', title: 'The page won’t fit phone screens', detail: 'index.html needs <meta name="viewport" content="width=device-width, initial-scale=1.0">.' });
    rule('language', !/<html[^>]+lang=/.test(html), { level: 'warn', store: 'Web', who: 'cruz', title: 'The page doesn’t say its language', detail: 'Screen readers need <html lang="en"> (or your language).' });
    const IMG = /<img(?![^>]*\balt=)[^>]*>/;
    rule('alt', IMG.test(src), { level: 'warn', store: 'Web', who: 'cruz', title: 'Pictures without a description', detail: `Found in ${where(IMG)}. Add alt="…" for people using a screen reader.` });
    rule('privacy', (accounts || usesData(root)) && !/privacy/i.test(appSrc), { level: 'warn', store: 'Web', who: 'cruz', title: 'Collects personal details without a privacy page', detail: 'Add a short privacy page that says what is kept, why, and how to have it deleted. Many countries require one.', open: 'privacy-policy' });
    return report(out, checked, kind, json(path.join(root, 'package.json'))?.version ?? '');
  }

  // ---- phone apps
  const { cfg, plist, manifest, error } = await expoConfig(root);
  rule('config', error, { level: 'block', store: 'Both', who: 'cruz', title: 'The app’s settings can’t be read', detail: `Expo refused app.json: ${error}` });
  const noId = (v: unknown) => !v || /placeholder|^com\.(example|yourcompany|anonymous|yourname)\./i.test(String(v));
  rule('ios-id', noId(cfg.ios?.bundleIdentifier), { level: 'block', store: 'Apple', who: 'you', open: 'details', title: 'No app ID for iPhone', detail: 'Choose a permanent ID such as com.yourname.appname. It can’t be changed once the app is out.', rule: R.metadata });
  rule('android-id', noId(cfg.android?.package), { level: 'block', store: 'Google', who: 'you', open: 'details', title: 'No app ID for Android', detail: 'Choose a permanent ID such as com.yourname.appname. It can’t be changed once the app is out.', rule: google(9859152, 'create your app') });
  rule('name', !cfg.name || String(cfg.name).length > 30 || /^(app|my app|my-app|test)$/i.test(cfg.name), { level: 'block', store: 'Both', who: 'you', open: 'details', title: 'The app needs its real name', detail: 'Up to 30 letters, and not “My app”.', rule: R.metadata });
  rule('version', !/^\d+\.\d+(\.\d+)?$/.test(cfg.version ?? ''), { level: 'block', store: 'Both', who: 'you', open: 'details', title: 'The version number isn’t valid', detail: 'Use numbers and dots, like 1.0.0.', rule: R.metadata });
  rule('encryption', plist.ITSAppUsesNonExemptEncryption === undefined, { level: 'warn', store: 'Apple', who: 'you', open: 'details', title: 'Encryption question not answered', detail: 'Apple asks this for every version. Most apps answer “no special encryption”.', rule: R.encryption });

  for (const [d, a] of Object.entries(ASKS)) {
    if (!deps.includes(d)) continue;
    const text = String(plist[a.key] ?? '');
    const vague = text.length < 25 || /\$\(PRODUCT_NAME\)|^(this app|the app|app|we) (needs|requires|uses|wants)( to)?( access| use)?[^.]{0,28}\.?$/i.test(text);
    rule(`reason-${a.key}`, !text, { level: 'block', store: 'Apple', who: 'cruz', title: `No reason given for using ${a.what}`, detail: `Set ${a.key} in app.json under ios.infoPlist: one sentence saying what the person gets from it.`, rule: R.privacy });
    rule(`vague-${a.key}`, text && vague, { level: 'warn', store: 'Apple', who: 'cruz', title: `The reason for using ${a.what} is too vague`, detail: `It says “${text}”. Say exactly what it’s for, with an example, in ${a.key}.`, rule: R.privacy });
    rule(`unused-${d}`, !imports(d), { level: 'warn', store: 'Both', who: 'cruz', title: `Asks for ${a.what} but never uses it`, detail: `${d} is installed but not used in the code. Remove it from package.json and app.json.`, rule: R.gPerm });
  }
  const perms = new Set<string>((manifest['uses-permission'] ?? []).filter((x: any) => x.$?.['tools:node'] !== 'remove').map((x: any) => String(x.$?.['android:name']).split('.').pop()));
  const sensitive = [...perms].filter((p) => SENSITIVE.has(p));
  rule('sensitive', sensitive.length, { level: 'warn', store: 'Google', who: 'you', open: 'google-declarations', title: 'Uses permissions Google reviews by hand', detail: `${sensitive.join(', ')}. You must explain each one to Google, and many apps are refused. Use it only if the app can’t work without it.`, rule: R.gPerm });
  rule('tracking', has(/google-mobile-ads|fbsdk|appsflyer|adjust/) && !plist.NSUserTrackingUsageDescription, { level: 'block', store: 'Apple', who: 'cruz', title: 'Ads or tracking without asking first', detail: 'Ask with expo-tracking-transparency before any ad or tracking starts, and set NSUserTrackingUsageDescription.', rule: R.sharing });
  rule('login-choice', has(/google-signin|fbsdk/) && !deps.includes('expo-apple-authentication'), { level: 'warn', store: 'Apple', who: 'cruz', title: 'Google or Facebook login needs a private alternative', detail: 'Add Sign in with Apple beside it (expo-apple-authentication), or offer only email and password.', rule: R.login });
  rule('website', /<WebView/.test(src) && (src.match(/<(Text|Pressable|TouchableOpacity|Button|TextInput|FlatList)\b/g) ?? []).length < 3, { level: 'block', store: 'Both', who: 'cruz', title: 'The app is mostly a website in a wrapper', detail: 'Apple refuses these. Build the screens in the app itself.', rule: R.minimum });
  rule('restore', has(/react-native-iap|expo-iap|purchases/) && !/restore\w*purchases/i.test(src.replace(/\s/g, '')), { level: 'block', store: 'Apple', who: 'cruz', title: 'Purchases without a “Restore purchases” button', detail: 'People who change phones must be able to get back what they paid for.', rule: R.pay });
  rule('outside-pay', has(/stripe|paypal/) || /checkout\.stripe\.com|paypal\.com/.test(src), { level: 'warn', store: 'Both', who: 'you', title: 'Takes payment outside the store', detail: 'Fine for real-world things (food, clothes, visits). Digital things (features, subscriptions, coins) must usually use the store’s own payments.', rule: R.pay });
  const target = Number((cfg.plugins ?? []).flat().find((p: any) => p?.android?.targetSdkVersion)?.android?.targetSdkVersion) || 0;
  rule('target', target && target < 36, { level: 'block', store: 'Google', who: 'cruz', title: `Made for an old Android version (${target})`, detail: 'Google needs 36 or newer. Remove targetSdkVersion from app.json; this Expo version sets it correctly by itself.', rule: R.gTarget });

  const icon = typeof cfg.ios?.icon === 'string' ? cfg.ios.icon : cfg.icon;
  const file = icon ? path.join(root, icon) : '';
  const info = file && fs.existsSync(file) ? pngInfo(file) : null;
  rule('icon', !info || info.w !== 1024 || info.h !== 1024, { level: 'block', store: 'Both', who: 'you', open: 'icon', title: 'The app icon isn’t right', detail: info ? `It is ${info.w} × ${info.h}. It must be 1024 × 1024.` : 'It must be a PNG picture, 1024 × 1024.', rule: R.icon });
  rule('icon-alpha', info?.transparent, { level: 'block', store: 'Apple', who: 'you', open: 'icon', title: 'The app icon has see-through parts', detail: 'Apple refuses these. Fill the whole square with color.', rule: R.icon });
  rule('icon-starter', icon && isStarter(root, 'mobile', path.normalize(icon)), { level: 'block', store: 'Both', who: 'you', open: 'icon', title: 'The app still has the starter icon', detail: 'Make your own: letters or a symbol on a color is enough.', rule: R.metadata });

  const notes = readNotes(root);
  const policy = String(cfg.extra?.privacyPolicyUrl ?? '');
  rule('privacy', !/^https:\/\//.test(policy), { level: 'block', store: 'Both', who: 'you', open: 'privacy-policy', title: 'No privacy policy link', detail: 'Both stores need one for every app, even one that collects nothing. Put its address in the app’s details.', rule: R.gPrivacy });
  if (/^https:\/\//.test(policy)) {
    if (!quick) rule('privacy-opens', !(await opens(policy)), { level: 'block', store: 'Both', who: 'you', open: 'details', title: 'The privacy policy link doesn’t open', detail: policy, rule: R.gPrivacy });
    rule('privacy-in-app', !/privacy/i.test(appSrc), { level: 'block', store: 'Apple', who: 'cruz', title: 'The privacy policy can’t be reached inside the app', detail: `Add a “Privacy policy” row in the app’s settings or about screen that opens ${policy} with Linking.openURL.`, rule: R.privacy });
  }
  rule('delete-web', accounts && !/^https:\/\//.test(cfg.extra?.accountDeletionUrl ?? ''), { level: 'block', store: 'Google', who: 'you', open: 'account-deletion', title: 'No web page for deleting an account', detail: 'Google also needs a web address where people can ask for deletion without the app.', rule: R.gDel });

  // ---- by hand, on the stores' sites (ticked off by the user)
  const done = new Set<string>(notes.storeDone ?? []);
  const todo = (id: string, store: 'Apple' | 'Google', title: string, detail: string, open: string, r?: Finding['rule']) => out.push({ id, level: 'todo', store, who: 'store', title, detail, open, rule: r, done: done.has(id) });
  if (!quick) {
    todo('t-apple-account', 'Apple', 'Join the Apple Developer Program', 'Needed once, for every app you make.', 'apple-account');
    todo('t-apple-agreements', 'Apple', 'Accept Apple’s agreements', 'Only you can agree to them.', 'apple-agreements');
    todo('t-apple-record', 'Apple', 'Create the app’s page on App Store Connect', 'Apple has no way for CruzCode to do this step.', 'apple-app-record');
    todo('t-apple-privacy', 'Apple', 'Answer Apple’s privacy questions', 'What the app collects and why.', 'apple-privacy', R.privacy);
    todo('t-google-account', 'Google', 'Open a Google Play developer account', 'Needed once, for every app you make.', 'google-account');
    todo('t-google-app', 'Google', 'Create the app in Play Console', 'Google has no way for CruzCode to do this step.', 'google-app');
    todo('t-google-forms', 'Google', 'Fill in Google’s app content forms', 'Data safety, content rating, audience, ads.', 'google-declarations', R.gSafety);
    todo('t-google-testing', 'Google', 'Run the 12-person test, if your account needs it', 'Personal accounts opened since November 2023 need 12 testers for 14 days.', 'google-testing');
  }
  return report(out, checked, kind, `${cfg.version ?? ''}`);
}

export const isStarterApp = (root: string, rel: string) => {
  try {
    return /The first screen\. CruzCode replaces this with your app\./.test(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return false;
  }
};

function report(findings: Finding[], checked: number, kind: BuildKind, version: string): CheckReport {
  const order = { block: 0, warn: 1, todo: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  const blocks = findings.filter((f) => f.level === 'block').length;
  const warns = findings.filter((f) => f.level === 'warn').length;
  // never "approved": that is Apple's and Google's word, not ours
  const verdict = blocks ? `${blocks} ${blocks === 1 ? 'thing' : 'things'} to fix` : warns ? `No known blocking issues found, ${warns} ${warns === 1 ? 'thing' : 'things'} to look at` : 'No known blocking issues found';
  return { kind, version, at: Date.now(), rulesDate: RULES_DATE, findings, checked, verdict };
}

/** The always-on part: blocking problems in the code that CruzCode can fix itself, as a check result for the model. */
export async function codeRules(root: string, kind: BuildKind): Promise<{ report: CheckReport; problems: string }> {
  const r = await checkApplication(root, kind, true);
  const mine = r.findings.filter((f) => f.who === 'cruz' && f.level === 'block');
  return { report: r, problems: mine.map((f) => `${f.title}. ${f.detail}${f.rule ? ` (${f.rule.name})` : ''}`).join('\n') };
}

/** The details the user fills in for a phone app, written to app.json. */
export type AppDetails = { name?: string; id?: string; version?: string; privacyPolicyUrl?: string; accountDeletionUrl?: string; supportUrl?: string; usesEncryption?: boolean };
export function readDetails(root: string): AppDetails & { slug: string } {
  const e = json(path.join(root, 'app.json'))?.expo ?? {};
  return { name: e.name ?? '', id: e.ios?.bundleIdentifier ?? e.android?.package ?? '', version: e.version ?? '1.0.0', privacyPolicyUrl: e.extra?.privacyPolicyUrl ?? '', accountDeletionUrl: e.extra?.accountDeletionUrl ?? '', supportUrl: e.extra?.supportUrl ?? '', usesEncryption: !!e.ios?.infoPlist?.ITSAppUsesNonExemptEncryption, slug: e.slug ?? '' };
}
export function saveDetails(root: string, d: AppDetails) {
  const f = path.join(root, 'app.json');
  const j = json(f);
  if (!j) throw new Error('app.json can’t be read. Ask CruzCode to repair it.');
  const e = (j.expo ??= {});
  if (d.name !== undefined) {
    if (!d.name.trim() || d.name.trim().length > 30) throw new Error('The name must have 1 to 30 letters.');
    e.name = d.name.trim();
  }
  if (d.id) {
    // Android's rules are the stricter ones: every part starts with a letter, no dashes
    if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){1,}$/.test(d.id)) throw new Error('The app ID must look like com.yourname.appname: letters and numbers only, with dots between the parts.');
    (e.ios ??= {}).bundleIdentifier = d.id;
    (e.android ??= {}).package = d.id;
  }
  if (d.version !== undefined) {
    if (!/^\d+\.\d+(\.\d+)?$/.test(d.version)) throw new Error('The version must look like 1.0.0.');
    e.version = d.version;
  }
  for (const k of ['privacyPolicyUrl', 'accountDeletionUrl', 'supportUrl'] as const) {
    const v = d[k]?.trim();
    if (v === undefined) continue;
    if (v && !/^https:\/\/[^\s.]+\.[^\s]+$/.test(v)) throw new Error('Web addresses must start with https://');
    e.extra ??= {};
    if (v) e.extra[k] = v;
    else delete e.extra[k];
  }
  if (d.usesEncryption !== undefined) ((e.ios ??= {}).infoPlist ??= {}).ITSAppUsesNonExemptEncryption = d.usesEncryption;
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
}
/** Use a picture as the app's icon everywhere. */
export function saveIcon(root: string, png: Buffer) {
  const dir = path.join(root, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.icon-${process.pid}.png`);
  fs.writeFileSync(tmp, png);
  const info = pngInfo(tmp);
  if (!info || info.w !== 1024 || info.h !== 1024 || info.transparent) {
    fs.rmSync(tmp, { force: true });
    throw new Error('The icon must be a 1024 × 1024 PNG with no see-through parts.');
  }
  fs.renameSync(tmp, path.join(dir, 'icon.png'));
  fs.copyFileSync(path.join(dir, 'icon.png'), path.join(dir, 'android-icon-foreground.png'));
  const f = path.join(root, 'app.json');
  const j = json(f);
  if (j?.expo) {
    j.expo.icon = './assets/icon.png';
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
  }
}

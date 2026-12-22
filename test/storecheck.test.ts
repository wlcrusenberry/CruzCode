// "Check Application": a clean app gives no findings, and each planted fault gives exactly its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-sc-'));
const S = await import('../engine/storecheck.ts');
const { scaffoldApp } = await import('../engine/appbuild.ts');
const { deflateSync, crc32 } = await import('node:zlib');

function png(size: number, alpha: number) {
  const chunk = (t: string, d: Buffer) => {
    const b = Buffer.concat([Buffer.from(t), d]);
    const n = Buffer.alloc(4);
    n.writeUInt32BE(d.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(b));
    return Buffer.concat([n, b, c]);
  };
  const h = Buffer.alloc(13);
  h.writeUInt32BE(size, 0);
  h.writeUInt32BE(size, 4);
  h.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 4, Buffer.from([10, 90, 80, alpha]))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', deflateSync(Buffer.concat(Array(size).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const good = png(1024, 255);
const APP = `import { Linking, Pressable, Text, View } from 'react-native';
export default function App() { return <View><Text>Hello</Text><Pressable onPress={() => Linking.openURL('https://example.test/privacy')}><Text>Privacy policy</Text></Pressable></View>; }`;
function mobile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-sc-app-'));
  scaffoldApp(root, 'mobile', 'Tea Timer');
  fs.writeFileSync(path.join(root, 'App.js'), APP);
  S.saveDetails(root, { id: 'com.warren.teatimer', privacyPolicyUrl: 'https://example.test/privacy' });
  S.saveIcon(root, good);
  return root;
}
const ids = async (root: string, kind: 'web' | 'mobile' = 'mobile') => (await S.checkApplication(root, kind, true)).findings.map((f) => f.id);
const edit = (root: string, f: string, fn: (s: string) => string) => fs.writeFileSync(path.join(root, f), fn(fs.readFileSync(path.join(root, f), 'utf8')));
const editJson = (root: string, f: string, fn: (j: any) => void) =>
  edit(root, f, (s) => {
    const j = JSON.parse(s);
    fn(j);
    return JSON.stringify(j);
  });

test('a finished phone app has no known issues, and is never called approved', async () => {
  const root = mobile();
  const r = await S.checkApplication(root, 'mobile', true);
  assert.deepEqual(r.findings, []);
  assert.equal(r.verdict, 'No known blocking issues found');
  assert.equal(r.version, '1.0.0');
  assert.ok(r.checked > 18);
  const src = fs.readFileSync(new URL('../engine/storecheck.ts', import.meta.url), 'utf8');
  assert.ok(!/verdict[^\n]*approved/i.test(src));
});

test('a fresh starter says what is missing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-sc-new-'));
  scaffoldApp(root, 'mobile', 'My app');
  const got = await ids(root);
  for (const want of ['starter', 'ios-id', 'android-id', 'name', 'icon-starter', 'privacy']) assert.ok(got.includes(want), `${want} in ${got}`);
});

test('each planted fault is found, and nothing else', async () => {
  const dep = (name: string) => (r: string) => editJson(r, 'package.json', (j) => (j.dependencies[name] = '1.0.0'));
  const plist = (k: string, v: string) => (r: string) => editJson(r, 'app.json', (j) => ((j.expo.ios.infoPlist ??= {})[k] = v));
  const code = (t: string) => (r: string) => edit(r, 'App.js', (s) => s + '\n' + t);
  const reason = 'Take a picture of a receipt so its total is added to your expenses.';
  const faults: [string[], ((r: string) => void)[]][] = [
    [['placeholder'], [code("export const a = 'Lorem ipsum dolor';")]],
    [['secret'], [code("export const k = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';")]],
    [['insecure'], [code("fetch('http://shop.example.test/x');")]],
    [['delete-account', 'delete-web'], [code("signUp('a', 'b');")]],
    [['reason-NSCameraUsageDescription'], [dep('expo-camera'), code("import { CameraView } from 'expo-camera';")]],
    [['vague-NSCameraUsageDescription'], [dep('expo-camera'), code("import { CameraView } from 'expo-camera';"), plist('NSCameraUsageDescription', 'This app needs access to camera')]],
    [['unused-expo-camera'], [dep('expo-camera'), plist('NSCameraUsageDescription', reason)]],
    [['tracking'], [dep('react-native-google-mobile-ads')]],
    [['login-choice'], [dep('@react-native-google-signin/google-signin')]],
    [['restore'], [dep('react-native-purchases')]],
    [['outside-pay'], [dep('@stripe/stripe-react-native')]],
    [['website'], [(r) => fs.writeFileSync(path.join(r, 'App.js'), "export default () => <WebView source={{ uri: 'https://example.test/privacy' }} />;")]],
    [['ai-consent'], [code("fetch('https://api.openai.com/v1/x');")]],
    [['encryption'], [(r) => editJson(r, 'app.json', (j) => delete j.expo.ios.infoPlist)]],
    [['version'], [(r) => editJson(r, 'app.json', (j) => (j.expo.version = 'beta'))]],
    [['privacy-in-app'], [(r) => edit(r, 'App.js', (s) => s.replaceAll('rivacy', 'x'))]],
    [['icon'], [(r) => fs.writeFileSync(path.join(r, 'assets/icon.png'), png(512, 255))]],
    [['icon-alpha'], [(r) => fs.writeFileSync(path.join(r, 'assets/icon.png'), png(1024, 200))]],
    [['target'], [(r) => editJson(r, 'app.json', (j) => (j.expo.plugins = [['expo-build-properties', { android: { targetSdkVersion: 34 } }]]))]],
  ];
  for (const [want, plant] of faults) {
    const root = mobile();
    plant.forEach((p) => p(root));
    assert.deepEqual((await ids(root)).sort(), [...want].sort());
  }
});

test('comments and the starter’s own files raise nothing; code problems go to the model, decisions do not', async () => {
  const root = mobile();
  edit(root, 'App.js', (s) => `// TODO: lorem ipsum\n${s}`);
  assert.deepEqual(await ids(root), []);
  edit(root, 'App.js', (s) => s + "\nexport const t = 'Coming soon';");
  editJson(root, 'app.json', (j) => delete j.expo.extra.privacyPolicyUrl);
  const { problems } = await S.codeRules(root, 'mobile');
  assert.match(problems, /placeholder/);
  assert.doesNotMatch(problems, /privacy/i);
});

test('web apps have their own rules', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-sc-web-'));
  scaffoldApp(root, 'web', 'Bakery');
  assert.deepEqual(await ids(root, 'web'), ['starter']);
  fs.writeFileSync(path.join(root, 'src/App.jsx'), 'export default () => <img src="/a.png" />;\nsignUp(1);');
  edit(root, 'index.html', (s) => s.replace(/<title>.*<\/title>/, '<title></title>').replace(/<meta name="viewport".*/, ''));
  assert.deepEqual((await ids(root, 'web')).sort(), ['alt', 'delete-account', 'privacy', 'title', 'viewport']);
});

test('app details are checked before they are saved; icons too', () => {
  const root = mobile();
  for (const bad of [{ id: 'teatimer' }, { id: 'com.my-name.app' }, { id: 'com.1st.app' }, { version: '1' }, { name: 'x'.repeat(31) }, { privacyPolicyUrl: 'http://a.test' }]) assert.throws(() => S.saveDetails(root, bad), JSON.stringify(bad));
  assert.equal(S.readDetails(root).id, 'com.warren.teatimer');
  assert.throws(() => S.saveIcon(root, png(64, 255)));
  assert.throws(() => S.saveIcon(root, png(1024, 0)));
  assert.deepEqual(S.pngInfo(path.join(root, 'assets/icon.png')), { w: 1024, h: 1024, transparent: false });
});

test('the full check opens the privacy link and lists the steps done on the stores’ sites', async () => {
  const root = mobile();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response('', { status: 404 })) as any;
  try {
    const r = await S.checkApplication(root, 'mobile');
    assert.deepEqual(r.findings.filter((f) => f.level !== 'todo').map((f) => f.id), ['privacy-opens']);
    assert.equal(r.findings.filter((f) => f.level === 'todo').length, 8);
  } finally {
    globalThis.fetch = real;
  }
});

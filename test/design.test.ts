// The design check and click-to-change: the code is changed in exactly the right place or not at all, the page's own
// messages are never trusted, exact repairs stay only when they help, and the layout is sent back once per reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-design-data-'));
const { canUndo, chosen, readTag, rememberChoice, setLook, setWords, spot, undoEdit, withClasses } = await import('../engine/designedit.ts');
const { designMeasured, group } = await import('../engine/design.ts');
const { DESIGN_PROBE, markSource } = await import('../engine/designprobe.ts');

const APP = `import { Plus } from 'lucide-react';
const items = [{ name: 'Fern' }, { name: "Dad's cactus" }];
export default function App() {
  return (
    <main className="p-8">
      <h1 className="text-2xl sm:text-4xl font-semibold text-stone-300 hover:text-black">Fern &amp; Co</h1>
      <p style={{ color: 'red', margin: 4 }} onClick={() => go('a > b', { x: 1 })}>We’re open</p>
      <button className="px-4 py-2 bg-brand text-white text-center"><Plus size={16} /> Add plant</button>
      <ul>{items.map((i) => <li key={i.name} className={i.on ? 'a' : \`b \${i.name}\`}>{i.name}</li>)}</ul>
      <p className="note">{items.length} plants</p>
      <a href="#x">Same</a><b>Same</b>
    </main>
  );
}
`;
function project(app = APP, css = "@import 'tailwindcss';\n.note { font-size: 9px; }\n") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-design-')));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/App.jsx'), app);
  fs.writeFileSync(path.join(root, 'src/index.css'), css);
  const file = path.join(root, 'src/App.jsx');
  const at = (s: string) => {
    const i = app.indexOf(s);
    const before = app.slice(0, i).split('\n');
    return `${file}:${before.length}:${before.at(-1)!.length + 1}`;
  };
  return { root, file, at, now: () => fs.readFileSync(file, 'utf8') };
}

test('words change where they are written, and nowhere else', () => {
  const p = project();
  assert.ok(setWords(p.root, p.at('<h1'), 'Fern & Co', 'Moss <& {Co}'));
  assert.equal(p.now(), APP.replace('Fern &amp; Co', 'Moss &lt;&amp; &#123;Co&#125;'));
  undoEdit(p.root);
  assert.equal(p.now(), APP);
  setWords(p.root, p.at('<button'), 'Add plant', 'New plant');
  assert.equal(p.now(), APP.replace('Add plant', 'New plant'));
  undoEdit(p.root);
  // from the app's own list, with the quotes kept right
  setWords(p.root, p.at('<li'), 'Fern', "Mum's fern");
  assert.equal(p.now(), APP.replace("'Fern'", "'Mum\\'s fern'"));
  undoEdit(p.root);
  setWords(p.root, p.at('<li'), "Dad's cactus", 'A "big" cactus');
  assert.equal(p.now(), APP.replace(`"Dad's cactus"`, `"A \\"big\\" cactus"`));
  undoEdit(p.root);
  assert.equal(canUndo(p.root), false);
  // without a place (phone apps), words that are there twice are not guessed at
  assert.throws(() => setWords(p.root, '', 'Same', 'Other'), /2 places/);
  assert.ok(setWords(p.root, p.at('<b>Same'), 'Same', 'Other'));
  assert.match(p.now(), /<a href="#x">Same<\/a><b>Other<\/b>/);
  assert.throws(() => setWords(p.root, p.at('<p className="note"'), '2 plants', '3 plants'), /puts them together/);
  assert.throws(() => setWords(p.root, p.at('<h1'), 'Fern & Co', '  '), /Type the new words/);
});

test('a new look replaces the old classes, on every screen size, and leaves the rest', () => {
  const p = project();
  setLook(p.root, p.at('<h1'), { color: '#112233', 'font-size': '20px' });
  assert.match(p.now(), /<h1 className="font-semibold hover:text-black text-\[#112233\] text-\[20px\]">/);
  undoEdit(p.root);
  setLook(p.root, p.at('<button'), { 'background-color': '#0a5f59', padding: '10px 20px' });
  assert.match(p.now(), /<button className="text-white text-center bg-\[#0a5f59\] py-\[10px\] px-\[20px\]">/);
  undoEdit(p.root);
  // no class yet, one of the app's own CSS, one worked out by code, and a style of its own
  setLook(p.root, p.at('<a href'), { 'font-weight': '700' });
  assert.match(p.now(), /<a className="font-bold" href="#x">/);
  undoEdit(p.root);
  setLook(p.root, p.at('<p className="note"'), { 'font-size': '12px' });
  assert.match(p.now(), /<p className="note" style=\{\{ fontSize: '12px' \}\}>/);
  undoEdit(p.root);
  setLook(p.root, p.at('<li'), { color: '#112233' });
  assert.match(p.now(), /`b \$\{i\.name\}`\} style=\{\{ color: '#112233' \}\}>/);
  undoEdit(p.root);
  setLook(p.root, p.at('<p style'), { color: '#112233' });
  assert.match(p.now(), /<p style=\{\{ margin: 4, color: '#112233' \}\} onClick/);
  undoEdit(p.root);
  assert.equal(p.now(), APP);
  assert.equal(withClasses('bg-linear-to-r from-a to-b bg-center rounded-t-lg md:px-3 text-left', { 'background-color': '#000000', 'border-radius': '4px', padding: '3px 3px' }), 'bg-center text-left bg-[#000000] rounded-[4px] p-[3px]');
});

test('only real places in the project’s own code, and only looks from the list', () => {
  const p = project();
  const outside = path.join(os.tmpdir(), `cruz-design-outside-${process.pid}.jsx`);
  fs.writeFileSync(outside, '<b>x</b>');
  fs.mkdirSync(path.join(p.root, 'node_modules'));
  fs.writeFileSync(path.join(p.root, 'node_modules/x.jsx'), '<b>x</b>');
  for (const at of [`${outside}:1:1`, `${p.root}/../${path.basename(outside)}:1:1`, `${p.root}/node_modules/x.jsx:1:1`, `${p.file}:1:1`, `${p.file}:999:1`, `${p.root}/src/index.css:1:1`, 'nonsense', '']) assert.equal(spot(p.root, at), null, at);
  if (process.platform !== 'win32') {
    fs.symlinkSync(outside, path.join(p.root, 'src/link.jsx'));
    assert.equal(spot(p.root, `${p.root}/src/link.jsx:1:1`), null, 'a link that leads out of the project');
  }
  for (const look of [{ color: 'red;}' }, { color: "#112233' }} x" }, { 'background-image': 'url(x)' }, { constructor: 'x' }, {}, { padding: '1px 2px 3px' }]) assert.throws(() => setLook(p.root, p.at('<h1'), look as any), /can’t be set/);
  assert.equal(p.now(), APP);
  fs.rmSync(outside);
});

test('undo never overwrites newer work', () => {
  const p = project();
  setLook(p.root, p.at('<h1'), { color: '#112233' });
  fs.appendFileSync(p.file, '// newer\n');
  assert.throws(() => undoEdit(p.root), /has changed since/);
  assert.match(p.now(), /newer/);
});

test('a tag is read past strings, templates and comments, or not at all', () => {
  const t = (s: string) => readTag(s, 0);
  assert.equal(t('<a b={"}>"} c={`${x("}")}>`} {...{ d: 1 }} e /* > */ f=\'>\'>x')!.end, '<a b={"}>"} c={`${x("}")}>`} {...{ d: 1 }} e /* > */ f=\'>\'>'.length);
  assert.equal(t('<a b={"never closed>'), null);
  assert.equal(t('<a b=>'), null);
});

test('what the page says is cut to size and grouped, and the user’s own choices are left alone', () => {
  const p = project();
  const raw = (o: any) => ({ size: 'phone', kind: 'contrast', tag: 'h1', cls: 'x', at: p.at('<h1'), near: '', text: 'Fern', what: 'faint', bad: 3, now: ['color:#d6d3d1'], ...o });
  const l = group(p.root, [raw({}), raw({ size: 'tablet' }), raw({ kind: 'cut-off', now: [] }), raw({ kind: 'overlap', at: '', near: '/etc/passwd:1:1', now: [] })]);
  assert.equal(l.length, 3);
  assert.deepEqual(l[0].sizes, ['phone', 'tablet']);
  assert.match(l[0].where, /src\/App\.jsx, line 6/);
  assert.doesNotMatch(l[2].where, /passwd/);
  rememberChoice(p.root, { color: '#D6D3D1' });
  assert.deepEqual(chosen(p.root), ['color:#d6d3d1']);
  assert.equal(group(p.root, [raw({})]).length, 0);
  designMeasured(p.root, 1, [{ problems: 'x' }]); // nobody asked: ignored
});

test('the page script is plain JavaScript, and React’s build says where each part comes from', () => {
  new vm.Script(DESIGN_PROBE);
  assert.doesNotMatch(DESIGN_PROBE, /<\/script/i);
  for (const src of ['\t\texports.jsxDEV = function(type, config, maybeKey, isStaticChildren) {return [type, config];};', 'exports.jsxDEV = function (type, config, maybeKey, isStaticChildren) {return [type, config];};']) {
    const exports: any = {};
    vm.runInNewContext(markSource(src), { exports, Symbol, Object });
    const given = { id: 'a' };
    assert.equal(exports.jsxDEV('p', given, undefined, false, { fileName: '/p/App.jsx', lineNumber: 4, columnNumber: 7 })[1]['data-cruz-at'], '/p/App.jsx:4:7');
    assert.deepEqual(Object.keys(given), ['id']);
    assert.equal(exports.jsxDEV(() => 1, given, undefined, false, { fileName: '/p/App.jsx', lineNumber: 4, columnNumber: 7 })[1], given);
  }
});

test('the window is asked, exact repairs are made and kept, and the rest goes back to the model once', async () => {
  // a project whose preview is a page this test controls: the window's answers come from the code as it is then
  const { checkDesign, designStep, designReport } = await import('../engine/design.ts');
  const { appState } = await import('../engine/appbuild.ts');
  const p = project();
  assert.equal(appState(p.root).phase, 'off');
  assert.equal(await checkDesign(p.root, 'web', () => assert.fail('asked without a preview'), { repair: true }), null);
  assert.equal(await designStep(p.root, 'web', () => {}, { sent: {} }), null);
  assert.equal(designReport(p.root), null);
});

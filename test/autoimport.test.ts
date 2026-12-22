import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { undeclared, addMissingImports } from '../engine/autoimport.ts';

test('only names that are really used and really missing count', () => {
  const N = ['useStored', 'money', 'useState', 'colors'];
  assert.deepEqual(undeclared('const [a] = useStored("a", 1); return money(2)', N), ['useStored', 'money']);
  assert.deepEqual(undeclared("import { useStored } from './x';\nimport React, { useState } from 'react';\nuseStored(); useState()", N), []);
  assert.deepEqual(undeclared("import {\n  useStored,\n  other,\n} from './x';\nuseStored()", N), []);
  assert.deepEqual(undeclared('// useStored()\n"money(1)"; props.money(3); const x = { money: 1 }', N), []);
  assert.deepEqual(undeclared('function money(n) { return n }\nconst colors = {}; money(1); colors.brand', N), []);
  assert.deepEqual(undeclared('function Row({ money, colors }) { return money(1) + colors.a }', N), []);
  assert.deepEqual(undeclared('color: colors.brand', N), ['colors']);
});

test('the missing lines are added with the right path, once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-imp-'));
  for (const [f, t] of [['src/lib/useStored.js', 'import { useState } from "react";\nexport function useStored() { return useState() }'], ['src/theme.js', 'export const colors = {}'], ['App.js', 'export default () => { const [a] = useStored("a"); return colors.x }'], ['src/screens/Home.js', 'export const H = () => useStored("b")']] as const) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
  assert.deepEqual(addMissingImports(root, 'mobile'), ['Added a missing import for useStored, colors']);
  assert.match(fs.readFileSync(path.join(root, 'App.js'), 'utf8'), /^import \{ useStored \} from '\.\/src\/lib\/useStored\.js';\nimport \{ colors \} from '\.\/src\/theme\.js';\n/);
  assert.match(fs.readFileSync(path.join(root, 'src/screens/Home.js'), 'utf8'), /from '\.\.\/lib\/useStored\.js'/);
  assert.deepEqual(addMissingImports(root, 'mobile'), []);
});

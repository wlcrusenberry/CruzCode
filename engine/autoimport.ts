// Small models often use the starter's helpers or React's hooks and forget the import line, then can't see why the app
// crashes. The missing line is certain, so CruzCode adds it instead of sending the error back.
import fs from 'node:fs';
import path from 'node:path';
import type { BuildKind } from './appbuild.ts';

const HOOKS = ['useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'useReducer', 'useContext', 'createContext'];
const SKIP = new Set(['node_modules', 'dist', '.cruzapp', '.expo', 'data', 'public', 'assets']);

/** Names used in the code but neither declared nor imported there. Text, comments and property names don't count. */
export function undeclared(code: string, names: string[]): string[] {
  const bare = code
    // in one pass, so "image/*" opens no comment and a comment's quote opens no text
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, (m) => (m[0] === '/' ? '' : '""'));
  return names.filter((n) => {
    if (!new RegExp(`(?<![\\w$.])${n}(?:\\(|\\??\\.\\w)`).test(bare)) return false;
    if (new RegExp(`\\b(?:function|const|let|var|class)\\s+${n}\\b`).test(bare)) return false;
    if (new RegExp(`,\\s*${n}\\s*=(?!=)`).test(bare)) return false; // const a = 1, money = …
    if (new RegExp(`\\bimport\\b[^;'"]*\\b${n}\\b`).test(bare)) return false;
    if (new RegExp(`\\b(?:const|let|var)\\s*[{[][^=;]*\\b${n}\\b[^=;]*[}\\]]\\s*=`).test(bare)) return false; // const { money } = …
    if (new RegExp(`\\bfunction\\b[^(]*\\([^)]*\\b${n}\\b|\\([^()]*\\b${n}\\b[^()]*\\)\\s*=>|(?<![\\w$.])${n}\\s*=>`).test(bare)) return false; // a parameter
    return true;
  });
}

function sources(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP.has(e.name) || out.length > 200) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 5) walk(f, depth + 1);
      else if (e.isFile() && /\.jsx?$/.test(e.name)) out.push(f);
    }
  };
  walk(root, 0);
  return out;
}

/** Adds the missing lines and says what was done, for the chat. */
export function addMissingImports(root: string, kind: BuildKind): string[] {
  const from: [string, string[]][] = [
    ['react', HOOKS],
    ['src/lib/useStored.js', ['useStored']],
    ['src/lib/numbers.js', ['toNumber', 'divide', 'money']],
    ...(kind === 'mobile' ? ([['src/theme.js', ['colors', 'space', 'tapSize']]] as [string, string[]][]) : []),
  ];
  const done: string[] = [];
  for (const f of sources(root)) {
    const code = fs.readFileSync(f, 'utf8');
    const lines: string[] = [];
    for (const [mod, names] of from) {
      const target = path.join(root, mod);
      if (mod !== 'react' && (f === target || !fs.existsSync(target))) continue;
      const missing = undeclared(code, names);
      if (!missing.length) continue;
      const rel = mod === 'react' ? mod : path.relative(path.dirname(f), target).split(path.sep).join('/');
      lines.push(`import { ${missing.join(', ')} } from '${mod === 'react' || rel.startsWith('.') ? rel : `./${rel}`}';`);
      done.push(...missing);
    }
    if (lines.length) fs.writeFileSync(f, `${lines.join('\n')}\n${code}`);
  }
  return done.length ? [`Added a missing import for ${[...new Set(done)].join(', ')}`] : [];
}

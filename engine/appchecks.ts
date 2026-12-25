// What happens after every reply in Web App and Mobile App mode: packages, data and its stranger test, a real build,
// the app opened in the preview, and (phone apps) the stores' rules. The first failure goes back to the model.
import { addMissingImports } from './autoimport.ts';
import { compileCheck, installApp, needsInstall, openApp, orStop, restartApp, runtimeCheck } from './appbuild.ts';
import type { BuildKind } from './appbuild.ts';
import { dataCheck } from './backend.ts';
import { designStep } from './design.ts';
import type { Ask } from './design.ts';
import { codeRules, isStarterApp } from './storecheck.ts';
import type { CheckReport } from './storecheck.ts';
import type { CheckResult } from './validate.ts';

export async function appChecks(root: string, kind: BuildKind, o: { say: (t: string) => void; reload: () => void; onReport: (r: CheckReport) => void; onFix?: (what: string) => void; design?: { ask: Ask; sent: { design?: boolean } }; signal?: AbortSignal }): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const first = kind === 'web' ? 'src/App.jsx' : 'App.js';
  if (isStarterApp(root, first)) return [{ label: 'the app is written', ok: false, output: `${first} is still the empty starter, so nothing is built yet. Write the app in it now, complete and working.`, ms: 0 }];
  /** true: go on */
  const add = (r: CheckResult | null) => (r && out.push(r), (!r || r.ok) && !o.signal?.aborted);
  for (const f of addMissingImports(root, kind)) o.onFix?.(f);
  if (needsInstall(root)) {
    o.say('Installing packages…');
    const r = await installApp(root, o.say, o.signal);
    // a package that couldn't be downloaded because there's no internet is not something the model can fix
    if (!r.ok && /no internet connection/.test(r.output)) throw new Error(r.output);
    if (!add(r)) return out;
    await orStop(restartApp(root, kind), o.signal);
  } else await orStop(openApp(root, kind), o.signal);
  o.say('Checking the data…');
  if (!add(await dataCheck(root))) return out;
  o.say('Building the app…');
  if (!add(await compileCheck(root, kind, o.signal))) return out;
  o.say('Trying the app…');
  if (!add(await runtimeCheck(root, o.reload, o.signal))) return out;
  if (o.design) {
    o.say('Looking at the layout…');
    if (!add(await designStep(root, kind, o.design.ask, { sent: o.design.sent, onFix: o.onFix, signal: o.signal }))) return out;
  }
  o.say(kind === 'mobile' ? 'Checking the stores’ rules…' : 'Checking the app…');
  const t0 = Date.now();
  const { report, problems } = await codeRules(root, kind);
  o.onReport(report);
  add({ label: kind === 'mobile' ? 'store rules' : 'app rules', ok: !problems, output: problems, ms: Date.now() - t0 });
  return out;
}

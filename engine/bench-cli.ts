// `cruz bench`: run the benchmark from the terminal, list past reports, or compare two of them.
import { loadConfig, activeProfile } from './config.ts';
import type { Config, Profile } from './config.ts';
import { runBench, listTasks, listReports, loadReport, formatReport, compareReports } from './bench.ts';

export const BENCH_HELP = `cruz bench: measure how well a model does real coding tasks with Cruz-Vibe

  cruz bench [options]            run every task with the current connection's model
  cruz bench --list               past reports
  cruz bench --tasks-list         the tasks
  cruz bench --compare A B        compare two reports (ids from --list)

Options:
  -m, --model <id>        the model to test (default: the connection's model)
      --profile <name>    which saved connection to use
      --url <url>         test a server that isn't saved, e.g. http://127.0.0.1:11434
      --type <type>       with --url: ollama, openai or tiiny (default ollama)
      --tasks <a,b,…>     only these tasks
      --repeat <n>        run each task n times (models vary; 3 gives steadier numbers)
      --timeout <sec>     per task (default 600)
      --label <text>      a note saved with the report
      --assist <on|off>   Cruz-Vibe's help for smaller models (default on)
      --planner <model>   a stronger model on the same server writes a plan first
      --no-record         don't let these results teach Auto routing
      --keep              keep each task's folder for inspection
      --json              print the report as JSON`;

export async function benchMain(argv: string[]): Promise<number> {
  const o: any = { tasks: [] as string[] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${x} needs a value`);
      return v;
    };
    switch (x) {
      case '-m': case '--model': o.model = val(); break;
      case '--profile': o.profile = val(); break;
      case '--url': o.url = val(); break;
      case '--type': o.type = val(); break;
      case '--tasks': o.tasks.push(...val().split(/[,\s]+/).filter(Boolean)); break;
      case '--repeat': o.repeat = Number(val()); break;
      case '--timeout': o.timeout = Number(val()); break;
      case '--label': o.label = val(); break;
      case '--assist': o.assist = val(); break;
      case '--planner': o.planner = val(); break;
      case '--no-record': o.record = false; break;
      case '--keep': o.keep = true; break;
      case '--json': o.json = true; break;
      case '--list': o.list = true; break;
      case '--tasks-list': o.tasksList = true; break;
      case '--compare': o.compare = [val(), val()]; break;
      case '-h': case '--help': console.log(BENCH_HELP); return 0;
      default: throw new Error(`Unknown option ${x}. See cruz bench --help.`);
    }
  }

  if (o.tasksList) {
    for (const t of listTasks()) console.log(`${t.id.padEnd(22)} ${t.skill.padEnd(9)} ${t.title}`);
    return 0;
  }
  if (o.list) {
    const rs = listReports();
    if (!rs.length) console.log('No reports yet. Run: cruz bench');
    for (const r of rs) console.log(`${r.id}  ${r.passed}/${r.total} (${r.passRate}%)  ${r.toolErrors} failed calls  ${r.seconds}s${r.label ? `  ${r.label}` : ''}`);
    return 0;
  }
  if (o.compare) {
    console.log(compareReports(loadReport(o.compare[0]), loadReport(o.compare[1])));
    return 0;
  }

  const cfg: Config = loadConfig(process.cwd());
  let profileName: string;
  let profile: Profile | undefined;
  if (o.url) {
    profileName = o.type ?? 'ollama';
    profile = { type: (o.type ?? 'ollama') as Profile['type'], url: o.url };
  } else {
    profileName = o.profile ?? cfg.activeProfile;
    profile = o.profile ? cfg.profiles[o.profile] : activeProfile(cfg);
    if (!profile) throw new Error(o.profile ? `No connection named "${o.profile}".` : 'No connection is set up. Use --url, or run cruz --setup.');
  }
  if (o.assist) (cfg as any).assist = { ...((cfg as any).assist ?? {}), enabled: o.assist !== 'off' };
  const model = o.model ?? profile.model;
  if (!model || model === 'auto') throw new Error('Name the model to test with --model.');

  const report = await runBench({
    config: cfg,
    profileName,
    profile,
    model,
    tasks: o.tasks,
    repeat: o.repeat,
    timeoutMs: o.timeout ? o.timeout * 1000 : undefined,
    label: o.label,
    planner: o.planner,
    record: o.record,
    keep: o.keep,
    onProgress: (p) => {
      if (o.json) return;
      if (p.type === 'start') process.stderr.write(`[${p.index + 1}/${p.of}] ${p.task.id} … `);
      else process.stderr.write(`${p.result.ok ? 'pass' : 'FAIL'} (${p.result.seconds}s)${p.result.ok ? '' : ` ${p.result.detail}`}\n`);
    },
  });
  if (o.json) console.log(JSON.stringify(report, null, 2));
  else console.log(`\n${formatReport(report)}\n\nSaved ${report.file}`);
  return 0;
}

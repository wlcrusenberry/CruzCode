// About CruzCode: what it is, what it does, and what it promises, with a few live numbers from this computer.
import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Boxes,
  Code2,
  Cpu,
  FolderKanban,
  Gauge,
  Github,
  MessageSquare,
  Package,
  Rocket,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Undo2,
  Users,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';

const ASKS = [
  'build me a Mac installer for this app',
  'turn this folder into a website and preview it',
  'fix the failing tests, then push to GitHub',
  'read these PDFs and tell me what changed',
  'make a skill that formats my invoices',
  'split this refactor across three agents',
];

const FEATURES: { icon: any; title: string; text: string }[] = [
  { icon: MessageSquare, title: 'Chat that makes things', text: 'Ask, attach files and images, and get documents, pages and diagrams back as live artifacts beside the conversation.' },
  { icon: Code2, title: 'Code mode', text: 'Flip one switch and it works in a folder like a coding agent: reads, writes, runs commands, tests and builds, with diffs inline.' },
  { icon: Zap, title: 'Auto-approve', text: 'Give it a list of jobs and walk away. It decides for itself, keeps the computer awake, and tells you what it chose.' },
  { icon: FolderKanban, title: 'Projects with memory', text: 'Chats, files and knowledge grouped by project. Turn on shared memory and every chat can see the others.' },
  { icon: Sparkles, title: 'Skills, Claude-compatible', text: 'Install any SKILL.md: from a zip, a .skill file, a folder, or a GitHub repo or plugin marketplace. Arguments and scripts included.' },
  { icon: Users, title: 'Team mode', text: 'Big jobs are split up: a coordinator hands pieces to several agents working at once, then checks the result.' },
  { icon: Package, title: 'Ships real apps', text: 'Packages what you build into a Mac DMG or a Windows installer, signed and versioned, from inside the chat.' },
  { icon: Github, title: 'GitHub built in', text: 'Clone, commit, branch, push and open repositories without leaving the conversation.' },
  { icon: Bot, title: 'Picks the right model', text: 'Sends each request to the model best suited to it, learns from how you work, and lets you benchmark them.' },
  { icon: Smartphone, title: 'From your phone', text: 'Pair a phone or tablet with a QR code and keep working from the couch. Everything still runs on your computer.' },
  { icon: Undo2, title: 'Recently Deleted', text: 'Chats, projects, skills, files and branches it removes wait 7 days before they are gone, so a mistake is never final.' },
  { icon: Gauge, title: 'Benchmarks', text: 'Run real tasks against your models and see which one actually codes best on your hardware.' },
];

const PROMISES: { title: string; text: string }[] = [
  { title: 'Your models, your rules.', text: 'CruzCode adds no filters and no refusals of its own. What your model answers is what you get.' },
  { title: 'Nothing leaves unless you say so.', text: 'No accounts, no telemetry. It talks to models you run, to sites and services you ask it to use, and to a cloud AI only if you add one with your own key. It also asks GitHub whether there is a newer version, which you can turn off.' },
  { title: 'Nothing is gone for 7 days.', text: 'What you delete in CruzCode waits in Recently Deleted first. Only “Delete for good” and things kept elsewhere, such as a repository on GitHub, go at once.' },
  { title: 'Every version is kept.', text: 'Each installer is numbered and never overwrites the last one.' },
];

/** Types out one request after another, like someone at the keyboard. */
function Typewriter() {
  const [i, setI] = useState(0);
  const [n, setN] = useState(0);
  const [erasing, setErasing] = useState(false);
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (still) return;
    const text = ASKS[i];
    const t = setTimeout(
      () => {
        if (!erasing && n < text.length) setN(n + 1);
        else if (!erasing) setErasing(true);
        else if (n > 0) setN(n - 1);
        else (setErasing(false), setI((i + 1) % ASKS.length));
      },
      !erasing && n === text.length ? 1800 : erasing ? 18 : 42,
    );
    return () => clearTimeout(t);
  }, [i, n, erasing, still]);
  return (
    <div className="flex h-9 items-center gap-2 rounded-lg border border-line bg-code px-3 font-mono text-[12.5px]">
      <span className="text-accent">›</span>
      <span className="truncate text-fg">{still ? ASKS[0] : ASKS[i].slice(0, n)}</span>
      <span className="about-caret h-4 w-[7px] shrink-0 bg-accent" />
    </div>
  );
}

/** You, CruzCode and your models in one closed loop, inside your computer; the cloud stays outside. */
function Loop({ turbo }: { turbo: boolean }) {
  const dur = turbo ? '1.1s' : '4.4s';
  const path = 'M80,95 C135,40 225,40 280,95 C335,150 425,150 480,95 C425,40 335,40 280,95 C225,150 135,150 80,95 Z';
  return (
    <div className="relative overflow-hidden rounded-xl border border-line bg-bg-2 p-3">
      <svg viewBox="0 0 640 200" className="w-full" role="img" aria-label="You, CruzCode and your models talk in a closed loop inside your computer. The cloud is outside it.">
        <defs>
          <linearGradient id="about-ring" x1="0" x2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.15" />
            <stop offset="0.5" stopColor="var(--accent)" stopOpacity="0.6" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <rect x="12" y="12" width="550" height="176" rx="22" fill="none" stroke="var(--border-2)" strokeDasharray="6 6" />
        <text x="30" y="34" fontSize="11" fill="var(--muted)" letterSpacing="1.5">YOUR COMPUTER</text>
        <path d={path} fill="none" stroke="url(#about-ring)" strokeWidth="2" />
        {[0, 0.33, 0.66].map((k) => (
          <circle key={k} r="4" fill="var(--accent)">
            <animateMotion dur={dur} repeatCount="indefinite" path={path} begin={`-${k * parseFloat(dur)}s`} />
          </circle>
        ))}
        {[
          { x: 80, label: 'You', sub: 'ask' },
          { x: 280, label: 'CruzCode', sub: 'plans, runs, builds' },
          { x: 480, label: 'Your models', sub: 'Ollama · Tiiny · any server' },
        ].map((n) => (
          <g key={n.label}>
            <circle cx={n.x} cy="95" r="30" fill="var(--card)" stroke={n.label === 'CruzCode' ? 'var(--accent)' : 'var(--border-2)'} strokeWidth="1.5" />
            <text x={n.x} y="99" textAnchor="middle" fontSize={n.label === 'CruzCode' ? 11 : 12} fontWeight="600" fill="var(--fg)">
              {n.label === 'Your models' ? 'Models' : n.label}
            </text>
            <text x={n.x} y="146" textAnchor="middle" fontSize="10.5" fill="var(--muted)">
              {n.sub}
            </text>
          </g>
        ))}
        <g opacity="0.6" transform="translate(586 72)">
          <path d="M-6,30 a14,14 0 0 1 4,-27 a18,18 0 0 1 33,4 a12,12 0 0 1 1,23 z" fill="none" stroke="var(--muted)" strokeWidth="1.5" />
          <line x1="-8" y1="38" x2="34" y2="-6" stroke="var(--err)" strokeWidth="2" />
          <text x="13" y="56" textAnchor="middle" fontSize="9.5" fill="var(--muted)">no cloud</text>
          <text x="13" y="68" textAnchor="middle" fontSize="8.5" fill="var(--muted)">unless you add one</text>
        </g>
      </svg>
      <p className="mt-1 text-center text-[12px] text-muted">Every request goes around this loop, and to a cloud AI only if you add one.</p>
    </div>
  );
}

/** Counts up to a number when it first appears. */
function Count({ to }: { to: number }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (still || to <= 0) return setV(to);
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const k = Math.min(1, (performance.now() - start) / 900);
      setV(Math.round(to * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{v}</>;
}

export function AboutPage({ children }: { children?: any }) {
  const server = useStore((s) => s.server);
  const [skills, setSkills] = useState<number | null>(null);
  const [taps, setTaps] = useState(0);
  const turbo = taps >= 7;
  const tapTimer = useRef<any>(null);
  useEffect(() => {
    api<{ skills: { enabled: boolean }[] }>('/api/skills')
      .then((r) => setSkills(r.skills.filter((s) => s.enabled).length))
      .catch(() => setSkills(null));
  }, []);
  const models = new Set(Object.values(server?.conn ?? {}).flatMap((c) => (c?.ok ? c.models.map((m) => m.id) : []))).size;
  const stats = [
    { n: models, label: models === 1 ? 'model ready' : 'models ready', icon: Cpu },
    { n: server?.conversations.length ?? 0, label: 'chats', icon: MessageSquare },
    { n: server?.projects.length ?? 0, label: 'projects', icon: Boxes },
    { n: skills ?? 0, label: 'skills on', icon: Sparkles },
  ];
  const tap = () => {
    clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => setTaps(0), 1500);
    setTaps((t) => {
      if (t + 1 === 7) useStore.getState().toast('Vibe mode: the old name is still in there somewhere.', 'info');
      return t + 1;
    });
  };

  return (
    <div className="space-y-7 pb-2">
      {/* hero */}
      <div className="about-hero relative overflow-hidden rounded-2xl border border-line p-6">
        <div className="flex items-center gap-4">
          <button onClick={tap} className="shrink-0 rounded-[22%] outline-none focus-visible:ring-2 focus-visible:ring-accent" title="CruzCode" aria-label="CruzCode logo">
            <svg viewBox="0 0 1024 1024" width={72} height={72} className={turbo ? 'about-spin' : ''}>
              <defs>
                <linearGradient id="about-bg" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#2a2421" />
                  <stop offset="1" stopColor="#14110f" />
                </linearGradient>
                <linearGradient id="about-o" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#f59a5f" />
                  <stop offset="1" stopColor="#d9622b" />
                </linearGradient>
              </defs>
              <rect x="64" y="64" width="896" height="896" rx="200" fill="url(#about-bg)" />
              <path className="about-arc" d="M676 352a224 224 0 1 0 0 320" fill="none" stroke="url(#about-o)" strokeWidth="112" strokeLinecap="round" pathLength={100} />
              <circle className="about-dot" cx="700" cy="512" r="44" fill="#f59a5f" />
            </svg>
          </button>
          <div className="min-w-0">
            <h1 className="text-[28px] leading-tight font-semibold tracking-tight">
              Cruz<span className="about-word">Code</span>
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted">
              <span className="rounded-full border border-line px-2 py-px">Version {server?.version ?? '—'}</span>
              <span>Mac · Windows · your phone</span>
            </div>
          </div>
        </div>
        <p className="mt-5 text-[15px] leading-relaxed text-fg">
          An AI that lives on your computer, answers to you, and builds what you describe.
        </p>
        <p className="mt-2 text-[13.5px] leading-relaxed text-fg-2">
          CruzCode is a chat and coding app for models you run yourself. Talk to it like an assistant, or switch to Code and it becomes a developer that works in your folders: it writes the code, runs it, fixes what breaks, and packages the result into an app you can hand to someone.
        </p>
        <div className="mt-4">
          <Typewriter />
        </div>
      </div>

      {/* the loop */}
      <section>
        <h2 className="mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">How it works</h2>
        <Loop turbo={turbo} />
      </section>

      {/* live numbers */}
      <section>
        <h2 className="mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">On this computer</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl border border-line bg-card px-3 py-3">
              <s.icon size={15} className="text-accent" />
              <div className="mt-1.5 text-[24px] leading-none font-semibold tabular-nums">
                <Count to={s.n} />
              </div>
              <div className="mt-1 text-[12px] text-muted">{s.label}</div>
            </div>
          ))}
        </div>
      </section>

      {/* features */}
      <section>
        <h2 className="mb-2 text-[13px] font-semibold tracking-wide text-muted uppercase">What it does</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {FEATURES.map((f, k) => (
            <div key={f.title} className="about-card group rounded-xl border border-line bg-card p-3.5" style={{ animationDelay: `${k * 45}ms` }}>
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-accent transition-transform group-hover:scale-110">
                  <f.icon size={15} />
                </span>
                <span className="text-[13.5px] font-medium">{f.title}</span>
              </div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* promises */}
      <section className="rounded-2xl border border-line bg-bg-2 p-5">
        <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold tracking-wide text-muted uppercase">
          <ShieldCheck size={15} className="text-accent" /> Four promises
        </div>
        <ol className="space-y-3">
          {PROMISES.map((p, k) => (
            <li key={p.title} className="flex gap-3">
              <span className="mt-0.5 font-mono text-[12px] text-accent">0{k + 1}</span>
              <div>
                <div className="text-[14px] font-semibold">{p.title}</div>
                <div className="text-[13px] text-fg-2">{p.text}</div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {children}

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-[12px] text-muted">
        <span className="flex items-center gap-1.5">
          <Rocket size={13} /> Formerly Cruz-Vibe. Built with Tauri, React and Node.
        </span>
        <span>
          The <code>cruz</code> command line uses the same engine.
        </span>
      </footer>
    </div>
  );
}

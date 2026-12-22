// The four ways to work (Chat, Code, Web App, Mobile App) and "Discuss your idea", which ends in a plan with a
// button that starts the right one.
import { useState } from 'react';
import clsx from 'clsx';
import { Code2, Globe, Lightbulb, MessageSquare, Smartphone } from 'lucide-react';
import { useStore } from '../store';
import { startApp } from '../lib/appstate';
import type { Plan } from '../lib/appstate';
import type { Conversation } from '../types';
import { Markdown } from './Markdown';
import { Button, Spinner } from './ui';

export const MODE_INFO = {
  chat: { label: 'Chat', icon: MessageSquare, hint: 'Questions, writing, documents and small previews' },
  code: { label: 'Code', icon: Code2, hint: 'CruzCode reads, writes and runs code in a folder' },
  web: { label: 'Web App', icon: Globe, hint: 'Build a website or web app with a live preview' },
  mobile: { label: 'Mobile App', icon: Smartphone, hint: 'Build an iPhone and Android app, checked against the stores’ rules' },
} as const;
export type ModeId = keyof typeof MODE_INFO;
export const modeOf = (c: { mode: 'chat' | 'project'; build?: string }): ModeId => (c.mode === 'chat' ? 'chat' : c.build === 'web' || c.build === 'mobile' ? c.build : 'code');

/** "Discuss your idea": shown on the start page. */
export function IdeaLink() {
  const on = useStore((s) => (s.draft as any).build === 'idea');
  const start = () => {
    const st = useStore.getState();
    useStore.setState({ draft: { ...st.draft, mode: 'chat', build: on ? undefined : 'idea' } });
    setTimeout(() => document.getElementById('composer')?.focus(), 20);
  };
  return (
    <button onClick={start} aria-pressed={on} className={clsx('mx-auto mt-3 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px]', on ? 'bg-accent-soft/40 text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg')}>
      <Lightbulb size={14} className="text-accent" /> {on ? 'Discussing your idea. Describe it above, in your own words.' : 'Not sure where to start? Discuss your idea'}
    </button>
  );
}

const planText = (p: Plan) => `Build this. It's the plan we agreed on:\n\n${p.name}\n\n${p.body}\n\nBuild the first version now, complete and working.`;

/** Models write the plan's headings and lists without blank lines between them, which Markdown runs together. */
export const planMarkdown = (t: string) =>
  t.replace(/^([A-Z][^:\n]{1,30}):[ \t]*(.*)$/gm, (_, h, rest) => `\n**${h}**${rest ? `: ${rest}` : ''}\n`).trim();

export function PlanCard({ plan, streaming }: { plan: Plan; streaming: boolean }) {
  const m = MODE_INFO[plan.mode];
  return (
    <div className="my-3 rounded-xl border border-accent/40 bg-accent-soft/20 px-4 py-3.5">
      <div className="mb-2 flex items-center gap-2">
        <m.icon size={16} className="shrink-0 text-accent" />
        <span className="font-semibold">{plan.name}</span>
        <span className="text-[12.5px] text-fg-2">Best as: {m.label}</span>
      </div>
      <Markdown text={planMarkdown(plan.body)} streaming={streaming} />
      {!streaming && <StartButtons plan={plan} />}
    </div>
  );
}

function StartButtons({ plan }: { plan: Plan }) {
  const [busy, setBusy] = useState<ModeId | null>(null);
  const go = async (id: ModeId) => {
    setBusy(id);
    await startApp(id, plan.name, id === 'chat' ? plan.body : planText(plan));
    setBusy(null);
  };
  const main = MODE_INFO[plan.mode];
  const others = (['web', 'mobile', 'code'] as const).filter((x) => x !== plan.mode);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button variant="primary" disabled={!!busy} onClick={() => go(plan.mode)}>
        {busy === plan.mode ? <Spinner size={13} /> : <main.icon size={14} />} {plan.mode === 'chat' ? 'Continue in Chat' : `Start building in ${main.label}`}
      </Button>
      {others.map((id) => (
        <Button key={id} variant="ghost" size="sm" disabled={!!busy} onClick={() => go(id)} title={MODE_INFO[id].hint}>
          {busy === id && <Spinner size={12} />} {MODE_INFO[id].label} instead
        </Button>
      ))}
    </div>
  );
}

/** Under the last reply when the model talked about building but wrote no plan block (small models forget). */
export function IdeaFallback({ conv, text }: { conv: Conversation; text: string }) {
  const n = Object.values(conv.nodes).filter((x) => x.role === 'user').length;
  if (n < 2) return null;
  const idea = Object.values(conv.nodes).filter((x) => x.role === 'user').sort((a, b) => a.createdAt - b.createdAt).map((x) => x.content).join('\n');
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg-2">
      Ready to start?
      <StartButtons plan={{ mode: /\b(phone|iphone|android|app store|google play|camera)\b/i.test(idea) ? 'mobile' : 'web', name: conv.title.slice(0, 30), body: `What I said:\n${idea}\n\nWhat we discussed last:\n${text}`.slice(0, 6000), done: true }} />
    </div>
  );
}

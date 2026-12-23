// The guided tour: a spotlight on each part of the app with a tooltip that explains it. It runs on first launch
// and any time from Help (Settings → Help, or the Help menu). Esc or Skip ends it; ← → move between steps.
import { kbd } from '../lib/platform';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { origAttr, ownWords } from '../lib/texts';
import { Button } from './ui';

type Step = { title: string; body: string; target?: () => Element | null; /** new in this version: also shown once to people who took the tour before */ news?: boolean };

/** Goes up when steps marked `news` are added, so everyone sees those once after an update. */
export const TOUR_NEWS = '0.1.0';

// by the app's own words, which admin mode may have changed on screen
const byAttr = (a: string, t: string) => [...document.querySelectorAll(`[${a}]`)].find((e) => origAttr(e, a) === t) ?? null;
const byTitle = (t: string) => () => byAttr('title', t) ?? byAttr('aria-label', t);
const byText = (sel: string, text: RegExp) => () => [...document.querySelectorAll(sel)].find((e) => text.test(ownWords(e))) ?? null;
const visible = (e: Element | null) => {
  if (!e) return null;
  const r = e.getBoundingClientRect();
  return r.width > 2 && r.height > 2 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth ? r : null;
};

export const TOUR_STEPS: Step[] = [
  {
    title: 'Welcome to CruzCode',
    body: 'CruzCode is an AI chat and coding app that runs on your own models: Ollama, a Tiiny Pocket or any compatible server. What you type goes to your own model, and nowhere else unless you turn on something that needs it: web search, a cloud AI service, GitHub, Telegram or publishing. This short tour shows you around; you can replay it any time from Help.',
  },
  {
    title: 'Connect your model',
    body: 'Your connection lives here. Click it to connect Ollama, a Tiiny or another server, and pick from the models it offers. The dot turns green when it’s connected.',
    target: () => document.querySelector('[data-tour="connection"]') ?? byText('button', /No model connected|Click to connect|models ·/)(),
  },
  { title: 'Start a chat', body: `A new conversation, any time (${kbd('⌘N')}). Every chat is saved on this computer.`, target: byText('button', /^New chat/) },
  {
    title: 'Ask anything',
    body: 'Type here and press Enter. Attach files and images with the paperclip, by dragging them in or by pasting. Start a message with /skill-name to run one of your skills.',
    target: () => document.querySelector('[data-tour="composer"]') ?? document.querySelector('textarea'),
  },
  {
    title: 'Four ways to work',
    body: 'Chat answers questions and makes documents. Code works inside a folder on your computer. Web App and Mobile App build an app with you from a plain description. Not sure what to make? Click “Discuss your idea” under the message box.',
    target: () => document.querySelector('[data-tour="mode"]') ?? byTitle('Code')(),
    news: true,
  },
  {
    title: 'Watch your app take shape',
    body: 'In Web App and Mobile App mode your app runs beside the chat and changes as you ask. After every change CruzCode opens it, tries it and fixes what broke. “Check application” compares it with Apple’s and Google’s rules, and “Publish” walks you through putting it online or in the stores.',
    news: true,
  },
  {
    title: 'Pick a model, or let Auto',
    body: 'Auto picks the best of your models for each task and learns from what works. Or choose one model for this chat.',
    target: () => document.querySelector('[data-tour="model"]'),
  },
  { title: 'Search the web', body: 'Turn this on to let a chat search the web and read pages. It’s off unless you turn it on.', target: () => byTitle('Web search is off')() ?? byTitle('Web search is on')() },
  {
    title: 'Projects',
    body: 'Group chats with shared instructions and knowledge files, or start a coding project in a folder. The + adds a category, here and under Chats; drag projects and chats into them.',
    target: () => document.querySelector('[data-tour="projects"]') ?? byText('button', /^Projects/)(),
  },
  { title: 'Find anything', body: `Search every conversation (${kbd('⌘K')}).`, target: byText('button', /^Search/) },
  {
    title: 'Bots',
    body: 'An assistant you set up once and use again: describe it in your own words, or start from a ready-made one. Give it files to answer from, have it work every morning on a schedule, or message it from your phone on Telegram.',
    target: byText('button', /^Bots/),
    news: true,
  },
  {
    title: 'Models on your Tiiny',
    body: 'See what is installed on your Tiiny Pocket, load a model, or browse its Model Store and download new ones. While you type, CruzCode suggests the model that suits the job.',
    target: byText('button', /^(Tiiny )?Models/),
    news: true,
  },
  {
    title: 'It installs what it needs',
    body: 'When a project needs software you don’t have, such as Node.js, Java or Python, CruzCode asks first, installs it for you, then checks that it works. See what was installed in Settings → Software.',
    news: true,
  },
  {
    title: 'Updates keep your data',
    body: 'CruzCode looks for a new version each time it starts and asks before installing it. Your chats, projects, bots and settings stay, and a safety copy is made first.',
    news: true,
  },
  {
    title: 'Settings and Help',
    body: 'Skills (add your own, from GitHub, or the ones CruzCode recommends), GitHub, appearance, team mode and more. The Help tab has this tour and tips.',
    target: () => document.querySelector('[data-tour="settings"]'),
  },
  { title: 'You’re all set', body: 'That’s the tour. Replay it any time from Settings → Help, or Help → Take the Tour in the menu bar.' },
];

/** Remembered by the engine too: the window's own storage belongs to its address, which can change. */
export const tourDone = () => localStorage.getItem('cruz.tourDone') === '1' || !!useStore.getState().server?.tourDone;

/** Took the tour before this version's new parts were added. */
export const hasNews = () => tourDone() && (localStorage.getItem('cruz.tourNews') ?? useStore.getState().server?.tourNews) !== TOUR_NEWS;

const hasTiiny = () => !!useStore.getState().server?.profiles.some((p) => p.type === 'tiiny');
/** The steps that apply here. `new`: only what this version added. */
export function tourSteps(which: true | 'new'): Step[] {
  const all = TOUR_STEPS.filter((s) => hasTiiny() || s.title !== 'Models on your Tiiny');
  if (which !== 'new') return all;
  const news = all.filter((s) => s.news);
  return [{ title: 'What’s new in CruzCode', body: `CruzCode was updated. Here are the ${news.length} main new things, in under a minute. The whole tour is always in Settings → Help.` }, ...news];
}

export function Tour() {
  const open = useStore((s) => s.tour);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const steps = useMemo(() => tourSteps(open || true), [open]);
  const step = steps[i] ?? steps[0];
  const last = i === steps.length - 1;
  const close = () => {
    localStorage.setItem('cruz.tourDone', '1');
    localStorage.setItem('cruz.tourNews', TOUR_NEWS);
    void api('/api/config', { tourDone: true, tourNews: TOUR_NEWS }).catch(() => {});
    useStore.setState({ tour: false });
    setI(0);
    // nothing connected yet: the next thing to do is connect a model
    if (useStore.getState().server && !useStore.getState().server!.profiles.length) useStore.getState().setModal({ kind: 'settings', tab: 'connections' });
  };
  const go = (d: number) => setI((k) => Math.max(0, Math.min(steps.length - 1, k + d)));

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = step.target?.() ?? null;
      const r = visible(el);
      if (r && el && (r.top < 0 || r.bottom > innerHeight)) el.scrollIntoView({ block: 'center' });
      setRect(r ? (el!.getBoundingClientRect() as DOMRect) : null);
    };
    measure();
    const t = setInterval(measure, 400); // follows layout changes (sidebar, resize, fonts)
    addEventListener('resize', measure);
    return () => {
      clearInterval(t);
      removeEventListener('resize', measure);
    };
  }, [open, i]);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close());
      else if (e.key === 'Enter' && document.activeElement?.closest('[data-tourbox] button')) return; // that button's own
      else if (e.key === 'ArrowRight' || e.key === 'Enter') (e.preventDefault(), e.stopPropagation(), last ? close() : go(1));
      else if (e.key === 'ArrowLeft') (e.preventDefault(), e.stopPropagation(), go(-1));
    };
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, [open, i]);

  if (!open) return null;
  const pad = 6;
  const W = Math.min(340, innerWidth - 24);
  // the tooltip goes below the target if there's room, else above, else beside; centered when there's no target
  let pos: React.CSSProperties = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' };
  if (rect) {
    const below = rect.bottom + pad + 12;
    const left = Math.max(12, Math.min(innerWidth - W - 12, rect.left + rect.width / 2 - W / 2));
    if (below + 190 < innerHeight) pos = { left, top: below };
    else if (rect.top - pad - 12 - 190 > 0) pos = { left, bottom: innerHeight - rect.top + pad + 12 };
    else pos = { left: Math.min(innerWidth - W - 12, rect.right + pad + 12), top: Math.max(12, Math.min(innerHeight - 220, rect.top)) };
  }
  return (
    <div className="fixed inset-0 z-[200]" role="dialog" aria-modal="true" aria-label="CruzCode tour">
      {rect ? (
        <div
          className="pointer-events-none fixed rounded-xl ring-2 ring-accent transition-all duration-200"
          style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: '0 0 0 9999px rgba(0,0,0,0.62)' }}
        />
      ) : (
        <div className="fixed inset-0 bg-black/60" />
      )}
      {/* clicks outside the tooltip don't reach the app while the tour runs */}
      <div className="fixed inset-0" onClick={(e) => e.stopPropagation()} />
      <div data-tourbox className="fixed rounded-xl border border-line-2 bg-card p-4 shadow-2xl" style={{ ...pos, width: W }}>
        <div className="flex items-start gap-2">
          <div className="flex-1 text-[14.5px] font-semibold">{step.title}</div>
          <button onClick={close} className="-mt-1 -mr-1 rounded p-1 text-muted hover:text-fg" aria-label="End the tour" title="End the tour">
            <X size={14} />
          </button>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-fg-2">{step.body}</p>
        <div className="mt-3 flex items-center gap-2">
          <div className="flex flex-1 gap-1" aria-label={`Step ${i + 1} of ${steps.length}`}>
            {steps.map((_, k) => (
              <span key={k} className={`h-1.5 rounded-full transition-all ${k === i ? 'w-4 bg-accent' : 'w-1.5 bg-line-2'}`} />
            ))}
          </div>
          {i === 0 ? (
            <Button size="sm" variant="ghost" onClick={close}>
              Skip
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => go(-1)}>
              Back
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => (last ? close() : go(1))}>
            {i === 0 ? 'Show me' : last ? 'Done' : 'Next'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function startTour(which: true | 'new' = true) {
  useStore.setState({ tour: which, modal: null });
}

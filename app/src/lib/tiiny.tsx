// The Tiiny's models from anywhere in the window (the Models page, the message box, a reply): one place that sends
// the change, asks what has to be asked, and says how it went.
import { create } from 'zustand';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Modal } from '../components/ui';
import { gb } from '@engine/tiinyview.ts';
import type { Row, TiinyUpdates } from '@engine/tiinyview.ts';

export type Ask = { id: string; name: string; unload: { id: string; name: string }[]; unloaded: number; npuRequired?: number; npuAvailable?: number };
type Confirm = { profile: string; kind: 'delete' | 'update'; row: Row };
type S = {
  /** goes up when something changed on a Tiiny: the page reads it again */
  tick: number;
  ask: { profile: string; ask: Ask } | null;
  confirm: Confirm | null;
  /** the last thing that went wrong, kept on the page until dismissed (a toast is gone too soon) */
  problem: string;
  /** a model whose details the page should open */
  show: string | null;
};
export const useTiiny = create<S>(() => ({ tick: 0, ask: null, confirm: null, problem: '', show: null }));
const set = useTiiny.setState;
const bump = () => set({ tick: useTiiny.getState().tick + 1 });

const failed = (text: string) => {
  set({ problem: text });
  useStore.getState().toast(text, 'err');
};

const count = (n: number) => `${n} model update${n === 1 ? '' : 's'}`;
/** "0.1.65 for the Tiiny and 2 model updates"; '' when nothing is waiting. */
export const updateWords = (u: TiinyUpdates) => [u.system?.available ? `version ${u.system.latest ?? ''}`.trim() : '', u.models.length ? count(u.models.length) : ''].filter(Boolean).join(' and ');
const TOLD = 'cruz.tiinyUpdatesTold';
/** What the automatic check found: said once for each version or model, not at every start. */
export function offerTiinyUpdates(all: TiinyUpdates[]) {
  if (useStore.getState().remote) return;
  let told: string[] = [];
  try {
    told = JSON.parse(localStorage.getItem(TOLD) ?? '[]');
  } catch {}
  const keys = (u: TiinyUpdates) => [...(u.system?.available ? [`${u.profile}|${u.system.latest}`] : []), ...u.models.map((m) => `${u.profile}|${m.id}`)];
  for (const u of all) if (keys(u).some((k) => !told.includes(k))) useStore.getState().toast(`${u.label} has updates: ${updateWords(u)}.`, 'info', { label: 'Show', run: () => openModels() });
  // only what still waits is remembered, so the next version of the same model is told again
  localStorage.setItem(TOLD, JSON.stringify(all.flatMap(keys)));
}

/** Engine events about a Tiiny. True when it was one. */
export function tiinyEvent(e: any): boolean {
  if (e.type === 'tiiny-updates') return offerTiinyUpdates(e.updates ?? []), true;
  if (e.type !== 'tiiny') return false;
  if (e.ask && e.profiles?.[0]) set({ ask: { profile: e.profiles[0], ask: e.ask } });
  if (e.note?.kind === 'err') failed(e.note.text);
  else if (e.note) useStore.getState().toast(e.note.text, e.note.kind);
  bump();
  return true;
}

/** Ask the engine to change something on the Tiiny. Resolves true if it was done, or is going on. */
export async function tiinyDo(profile: string, action: string, body: Record<string, unknown> = {}): Promise<boolean> {
  set({ problem: '' });
  try {
    const r = await api<any>(`/api/tiiny/${action}`, { profile, ...body });
    if (!r.ok) return failed(r.error ?? 'That didn’t work.'), false;
    if (r.ask) set({ ask: { profile, ask: r.ask } });
    else if (r.running) useStore.getState().toast('The Tiiny is still working on it. CruzCode will tell you when it’s done.', 'info');
    else if (r.message) useStore.getState().toast(r.message, 'ok');
    return true;
  } catch (e: any) {
    return failed(e?.message ?? String(e)), false;
  } finally {
    bump();
  }
}

export const openModels = (id?: string) => {
  set({ show: id ?? null });
  useStore.getState().setView({ kind: 'models' });
};

const names = (l: { name: string }[]) => (l.length < 2 ? (l[0]?.name ?? '') : `${l.slice(0, -1).map((x) => x.name).join(', ')} and ${l[l.length - 1].name}`);

/** Mounted once (in App): what has to be asked before a model is unloaded, deleted or updated. */
export function TiinyHost() {
  const { ask, confirm } = useTiiny();
  if (ask) {
    const a = ask.ask;
    const no = () => {
      set({ ask: null });
      void tiinyDo(ask.profile, 'load-cancel');
    };
    return (
      <Modal
        title={`Make room for ${a.name}?`}
        onClose={no}
        width={460}
        footer={
          <>
            <Button onClick={no}>Cancel</Button>
            <Button
              variant="primary"
              autoFocus
              onClick={() => {
                set({ ask: null });
                void tiinyDo(ask.profile, 'load', { id: a.id, unload: a.unload.map((x) => x.id) });
              }}
            >
              Unload and load
            </Button>
          </>
        }
      >
        <div className="space-y-2 p-5 text-[13.5px] text-fg-2">
          <p>
            To load <b className="font-medium text-fg">{a.name}</b>, the Tiiny {a.unloaded ? 'also ' : ''}has to unload <b className="font-medium text-fg">{names(a.unload)}</b>.
          </p>
          {a.npuRequired !== undefined && (
            <p>
              It needs {a.npuRequired}% of the NPU{a.npuAvailable !== undefined ? `, and ${a.npuAvailable}% is free` : ''}.
            </p>
          )}
          <p className="text-muted">Unloaded models stay on the Tiiny. {a.unloaded ? 'If you cancel, what was already unloaded is loaded again.' : 'If another app is using one, nothing is unloaded.'}</p>
        </div>
      </Modal>
    );
  }
  if (confirm) {
    const { row: m, kind, profile } = confirm;
    const close = () => set({ confirm: null });
    const size = m.onDevice ?? m.size;
    return (
      <Modal
        title={`${kind === 'delete' ? 'Delete' : 'Update'} ${m.name}?`}
        onClose={close}
        width={460}
        footer={
          <>
            <Button onClick={close} autoFocus>
              Cancel
            </Button>
            <Button
              variant={kind === 'delete' ? 'danger' : 'primary'}
              onClick={() => {
                close();
                void tiinyDo(profile, kind, { id: m.id, confirmed: true });
              }}
            >
              {kind === 'delete' ? 'Delete' : 'Update'}
            </Button>
          </>
        }
      >
        <div className="space-y-2 p-5 text-[13.5px] text-fg-2">
          {kind === 'delete' ? (
            <>
              <p>
                This deletes <b className="font-medium text-fg">{m.name}</b> from the Tiiny and frees {size ? gb(size) : 'the space it takes (the Tiiny doesn’t say how much)'}.
              </p>
              <p className="text-muted">{m.imported ? 'You added this model yourself and it isn’t in the store, so it can only come back if you import it again.' : 'It doesn’t go to Recently Deleted. To get it back, download it again from the store.'}</p>
            </>
          ) : (
            <>
              <p>
                The Tiiny deletes the old version of <b className="font-medium text-fg">{m.name}</b>, then downloads the new one{m.size ? ` (${gb(m.size)})` : ''}. You can’t use it until that’s done.
              </p>
              {(m.updateTitle || m.updateDesc) && (
                <div className="rounded-lg bg-bg-2 px-3 py-2 whitespace-pre-wrap">
                  {m.updateTitle && <div className="font-medium text-fg">{m.updateTitle}</div>}
                  {m.updateDesc}
                </div>
              )}
              <p className="text-muted">The Tiiny needs its own internet connection for this. If the download fails, the old version is already gone, and CruzCode offers to download it again.</p>
            </>
          )}
        </div>
      </Modal>
    );
  }
  return null;
}

// What happened when CruzCode tried the Tiiny Pocket at launch, said once per launch.
import type { ServerState } from '../types';

export type StartNote = { text: string; kind: 'ok' | 'info'; button?: string; tab?: string };

export function startNote(s: ServerState): StartNote | null {
  const v = s.tiinyStart;
  const label = (n?: string) => s.profiles.find((p) => p.name === n)?.label ?? n ?? '';
  if (!v) return null;
  const instead = v.using ? ` Using ${label(v.using)} for now.` : '';
  if (v.status === 'using') return v.late ? { text: `${label(v.name)} is ready. New chats use it now.`, kind: 'ok' } : null;
  if (v.status === 'found') return { text: `CruzCode found your Tiiny Pocket.${v.needsKey ? ' It needs its API key.' : ''}`, kind: 'ok', button: 'Connect', tab: 'tiiny' };
  if (v.status === 'fallback') return /API key/i.test(v.error ?? '') ? { text: `${label(v.name)} didn’t accept its API key.${instead}`, kind: 'info', button: 'Fix it', tab: 'connections' } : { text: `${label(v.name)} isn’t answering.${instead} Check that it’s on and TiinyOS is open; CruzCode keeps trying for a few minutes.`, kind: 'info', button: 'Connections', tab: 'connections' };
  if (v.status === 'missing') return { text: `CruzCode looked for your Tiiny Pocket and didn’t find it.${instead} Open TiinyOS and CruzCode will offer to connect.`, kind: 'info', button: 'Set it up', tab: 'tiiny' };
  return null;
}

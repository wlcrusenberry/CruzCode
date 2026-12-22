// Report a Problem, Suggest a Feature and Message the Developer: sent privately through Formspree, which emails them to
// the developer. The app holds only the form's ID, never an email address or a password. No Node code here: the window
// uses it too, so what it shows and what is sent are the same text.

/** The form's ID on formspree.io ("" = feedback is off, and its buttons and menu items are greyed out). It isn't a secret.
 *  FEEDBACK_ON in src-tauri/src/main.rs must match (a test checks). */
export const FEEDBACK_FORM: string = '';
export const FEEDBACK_SERVICE = 'Formspree';
export type FeedbackKind = 'problem' | 'idea' | 'message';
export type Feedback = { kind: FeedbackKind; first: string; second?: string; details?: string; email?: string };

const WHAT: Record<FeedbackKind, { subject: string; first: string; second: string }> = {
  problem: { subject: 'Problem', first: 'What happened?', second: 'What did you expect?' },
  idea: { subject: 'Suggestion', first: 'What would you like it to do?', second: 'How would it help you?' },
  message: { subject: 'Message', first: '', second: '' },
};
/** Longest message sent, far more than anyone types; the details keep their most recent lines. */
const MAX = 20_000;

/** The whole message as plain text: what Copy copies, and what the email says. */
export function feedbackText(f: Feedback): string {
  const w = WHAT[f.kind];
  const part = (title: string, t: string) => (t ? [title ? `${title}\n${t}` : t] : []);
  return [...part(w.first, f.first.trim()), ...part(w.second, (f.second ?? '').trim()), ...part('', (f.details ?? '').trim())].join('\n\n');
}

/** What's wrong with it, in words to show, or null when it can be sent. */
export function feedbackProblem(f: any): string | null {
  if (!f || !Object.hasOwn(WHAT, String(f.kind)) || typeof f.first !== 'string') return 'That message is incomplete.';
  if (!f.first.trim()) return 'Write something first.';
  for (const k of ['second', 'details', 'email']) if (f[k] !== undefined && typeof f[k] !== 'string') return 'That message is incomplete.';
  if (feedbackText(f).length > MAX) return 'That message is too long to send. Shorten it a little.';
  if (f.email?.trim() && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(f.email.trim())) return 'That email address doesn’t look right. Check it, or leave it empty.';
  return null;
}

/** Sends it once: no retries, so nothing arrives twice. Throws with a message to show; the window keeps the text. */
export async function sendFeedback(f: Feedback, o: { app: string; version: string; url: string }): Promise<void> {
  const bad = feedbackProblem(f);
  if (bad) throw new Error(bad);
  const email = f.email?.trim();
  const title = f.first.trim().split('\n')[0].slice(0, 80);
  let r: Response;
  try {
    r = await fetch(o.url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      // "email" is what the developer's Reply goes to
      body: JSON.stringify({ _subject: `${o.app} ${o.version} · ${WHAT[f.kind].subject}: ${title}`, ...(email ? { email } : {}), app: `${o.app} ${o.version}`, message: feedbackText(f) }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
  } catch {
    throw new Error('Couldn’t confirm it was sent. Check your internet connection and try again, or use Copy.');
  }
  if (r.ok) return void r.body?.cancel();
  const said = ((await r.json().catch(() => null)) as any)?.errors?.[0]?.message;
  if (r.status === 429 || r.status === 402) throw new Error('Too many messages have been sent for now. Try again later, or use Copy to keep yours.');
  if (r.status === 422 && typeof said === 'string') throw new Error(`It wasn’t accepted: ${said.slice(0, 200)}`);
  throw new Error(`It couldn’t be sent (the form service answered ${r.status}). Try again later, or use Copy to keep your message.`);
}

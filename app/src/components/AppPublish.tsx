// Data (what the app saves and who can see it) and Publish (web apps to the user's own hosting account, phone apps
// to the App Store and Google Play). Every step that sends something needs its own click.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Check, CircleX, Copy, Database, ExternalLink, FolderDown, KeyRound, Lock, Rocket, ShieldCheck, Smartphone, Square } from 'lucide-react';
import { useStore } from '../store';
import { api, openPath, openUrl } from '../api';
import { appCall, ask, refreshApp, tryCall, useApp } from '../lib/appstate';
import type { Job } from '../lib/appstate';
import { Button, Field, Spinner, copyText, inputCls } from './ui';
import { GuideLink } from './Guides';

// ---------- data ----------

type DataInfo = { who: Record<string, { label: string; hint: string }>; problems: string[]; collections: { name: string; who: string; fields: string[]; count: number }[] };

export function DataPanel() {
  const conv = useStore((s) => s.conv)!;
  const live = useStore((s) => s.live);
  const version = useStore((s) => s.filesVersion);
  const [d, setD] = useState<DataInfo | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [leaks, setLeaks] = useState<{ collection: string; problem: string }[] | null>(null);
  const [rows, setRows] = useState<{ name: string; list: any[] } | null>(null);
  const load = () => appCall<DataInfo>('data').then((r) => (setD(r), setErr('')), (e) => setErr(e.message));
  useEffect(() => {
    if (!live) void load();
  }, [conv.id, version, live]);
  // the published app's own data, read with the owner's login that publishing made
  const online = useApp((s) => !!s.info?.published?.fly);
  const [place, setPlace] = useState<'here' | 'online'>('here');
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  useEffect(() => (setPlace('here'), setRows(null), setLeaks(null)), [conv.id]);
  const show = async (p: 'here' | 'online') => {
    setPlace(p);
    setRows(null);
    if (p === 'here') return;
    setCounts(null);
    const r: any = await tryCall('live-data');
    if (useStore.getState().conv?.id !== conv.id) return;
    if (r) setCounts(Object.fromEntries(r.collections.map((c: any) => [c.name, c.count])));
    else setPlace('here');
  };
  const setWho = async (name: string, who: string) => {
    setBusy(name);
    const r = await tryCall('who', { name, who });
    if (r) setLeaks((r as any).leaks);
    await load();
    setBusy('');
  };
  if (err || d?.problems.length)
    return (
      <Empty icon={<AlertTriangle size={26} className="text-warn" />} title="The app’s data needs a fix">
        <pre className="mb-3 max-h-52 overflow-auto rounded-lg bg-bg-2 p-3 text-left text-[11.5px] whitespace-pre-wrap">{err || d!.problems.join('\n')}</pre>
        <Button size="sm" disabled={!!live} onClick={() => ask(`The app's data description has problems. Fix data/collections.json:\n\n${err || d!.problems.join('\n')}`)}>
          Ask CruzCode to fix it
        </Button>
      </Empty>
    );
  if (!d) return <Empty icon={<Spinner size={22} />} title="Reading the app’s data" />;
  if (!d.collections.length)
    return (
      <Empty icon={<Database size={26} />} title="This app keeps nothing online">
        <p>It works on one device, or saves only on the device itself. Ask for more when you need it, for example:</p>
        <div className="mt-3 flex flex-col items-center gap-2">
          {['Let people sign up and log in, and keep their data private', 'Add a contact form that only I can read'].map((t) => (
            <Button key={t} size="sm" disabled={!!live} onClick={() => ask(t)} className="h-auto py-1.5 whitespace-normal">
              {t}
            </Button>
          ))}
        </div>
      </Empty>
    );
  return (
    <div className="h-full overflow-y-auto px-4 py-4 text-[13.5px]">
      <div className="text-[15px] font-semibold">Who can see this?</div>
      <p className="mt-0.5 mb-3 text-[12.5px] text-fg-2">CruzCode turns your choice into the access rules itself, then tries to get in as a stranger and as another user.</p>
      {online && (
        <div className="mb-3 flex rounded-lg border border-line p-0.5" role="tablist" aria-label="Which data">
          {(['here', 'online'] as const).map((x) => (
            <button key={x} role="tab" aria-selected={place === x} onClick={() => void show(x)} className={clsx('flex-1 rounded-md px-3 py-1.5', place === x ? 'bg-hover font-medium' : 'text-muted hover:text-fg')}>
              {x === 'here' ? 'Test data' : 'Published app'}
            </button>
          ))}
        </div>
      )}
      <ul className="space-y-3">
        {d.collections.map((c) => (
          <li key={c.name} className="rounded-xl border border-line px-3.5 py-3">
            <div className="flex items-center gap-2">
              <Lock size={14} className="shrink-0 text-muted" />
              <span className="font-medium">{c.name}</span>
              <button className="ml-auto text-[12px] text-accent hover:underline" onClick={async () => setRows(rows?.name === c.name ? null : { name: c.name, list: ((await tryCall(place === 'online' ? 'live-rows' : 'rows', { name: c.name })) as any)?.rows ?? [] })}>
                {place === 'here' ? `${c.count} saved here` : counts ? `${counts[c.name] ?? 0} saved online` : 'Looking…'}
              </button>
            </div>
            <div className="mt-1 text-[12px] text-muted">{c.fields.join(', ')}</div>
            <select aria-label={`Who can see ${c.name}`} disabled={!!live || !!busy} value={c.who} onChange={(e) => void setWho(c.name, e.target.value)} className={clsx(inputCls, 'mt-2')}>
              {Object.entries(d.who).map(([k, w]) => (
                <option key={k} value={k}>
                  {w.label}
                </option>
              ))}
            </select>
            <div className="mt-1 text-[12px] text-fg-2">{busy === c.name ? 'Changing the rules and testing them…' : d.who[c.who]?.hint}</div>
            {rows?.name === c.name && (
              <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-bg-2 p-2 font-mono text-[11px]">{rows.list.length ? rows.list.map((r) => c.fields.map((f) => `${f}: ${JSON.stringify(r[f])}`).join('  ')).join('\n') : 'Nothing saved yet.'}</pre>
            )}
          </li>
        ))}
      </ul>
      {leaks && (
        <div role="status" className={clsx('mt-4 flex gap-2 rounded-xl px-3.5 py-2.5', leaks.length ? 'bg-err/10' : 'bg-ok/10')}>
          {leaks.length ? <CircleX size={16} className="mt-0.5 shrink-0 text-err" /> : <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok" />}
          <span>{leaks.length ? leaks.map((l) => `${l.collection}: ${l.problem}`).join('; ') : 'Tested: strangers and other users can only do what you chose.'}</span>
        </div>
      )}
      <p className="mt-4 text-[12px] text-muted">{place === 'here' ? 'What you see here is test data on this computer. Publishing the app starts with an empty database.' : 'This is what people saved or sent in your published app. A change to who can see it takes effect there when you publish again.'}</p>
    </div>
  );
}

function Empty({ icon, title, children }: { icon: any; title: string; children?: any }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-[13px] text-fg-2">
      <div className="text-muted">{icon}</div>
      <div className="text-[14px] font-medium text-fg">{title}</div>
      <div className="max-w-md">{children}</div>
    </div>
  );
}

// ---------- keys ----------

type Keys = Record<string, { hint: string; accounts?: { id: string; name: string }[] } | null>;
export function useKeys() {
  const [keys, setKeys] = useState<Keys | null>(null);
  useEffect(() => {
    void api<{ keys: Keys }>('/api/publish-keys').then((r) => setKeys(r.keys), () => setKeys({}));
  }, []);
  const save = async (body: any) => {
    const r = await api<{ keys: Keys; where?: string }>('/api/publish-keys', body);
    setKeys(r.keys);
    if (r.where === 'file') useStore.getState().toast('Saved in a private file: this computer has no system key store', 'info');
    return r.keys;
  };
  return { keys, save };
}
type KeysApi = ReturnType<typeof useKeys>;

/** Connect one account: a token to paste, or Apple's and Google's key files. */
function KeyBox({ name, label, guide, k, packageName }: { name: 'cloudflare' | 'netlify' | 'fly' | 'expo' | 'apple' | 'google'; label: string; guide: string; k: KeysApi; packageName?: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const have = k.keys?.[name];
  const go = async (body: any) => {
    setBusy(true);
    setErr('');
    try {
      await k.save({ name, ...body });
      setV({});
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy(false);
  };
  if (have)
    return (
      <div className="flex items-center gap-2 text-[12.5px] text-fg-2">
        <Check size={14} className="shrink-0 text-ok" /> <span className="min-w-0 truncate">{label} connected ({have.hint})</span>
        <button className="ml-auto shrink-0 text-muted hover:text-err" onClick={() => go({ remove: true })}>
          Disconnect
        </button>
      </div>
    );
  const file = (key: string, accept: string, text: string) => (
    <Field label={text}>
      <input type="file" accept={accept} onChange={async (e) => e.target.files?.[0] && setV({ ...v, [key]: await e.target.files[0].text() })} className="w-full text-[12.5px] file:mr-3 file:rounded-lg file:border-0 file:bg-hover file:px-3 file:py-1.5 file:text-fg" />
    </Field>
  );
  const input = (key: string, text: string, secret = false) => (
    <Field label={text}>
      <input type={secret ? 'password' : 'text'} autoComplete="off" value={v[key] ?? ''} onChange={(e) => setV({ ...v, [key]: e.target.value })} className={inputCls} />
    </Field>
  );
  return (
    <form
      className="space-y-2.5 rounded-xl border border-line px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void go({ ...v, packageName });
      }}
    >
      <div className="flex items-center gap-2">
        <KeyRound size={14} className="shrink-0 text-muted" /> <span className="font-medium">Connect {label}</span>
        <GuideLink id={guide} className="ml-auto" />
      </div>
      {name === 'apple' ? (
        <>
          {input('keyId', 'Key ID')}
          {input('issuerId', 'Issuer ID')}
          {file('p8', '.p8', 'The .p8 key file from Apple')}
        </>
      ) : name === 'google' ? (
        file('json', '.json,application/json', 'The .json key file from Google Cloud')
      ) : (
        input('token', 'Paste the token here', true)
      )}
      {err && (
        <div role="alert" className="text-[12.5px] text-err">
          {err}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button size="sm" variant="primary" type="submit" disabled={busy || !Object.values(v).some(Boolean)}>
          {busy && <Spinner size={12} />} Check and save
        </Button>
        <span className="text-[11.5px] text-muted">Kept in this computer’s key store. Never your password.</span>
      </div>
    </form>
  );
}

// ---------- a job's progress ----------

function JobView({ job }: { job: Job | null }) {
  if (!job) return null;
  return (
    <div className="rounded-xl border border-line px-3.5 py-3" role="status">
      <div className="flex items-center gap-2">
        {job.status === 'running' ? <Spinner size={14} /> : job.status === 'done' ? <Check size={15} className="text-ok" /> : <CircleX size={15} className="text-err" />}
        <span className="font-medium">{job.title}</span>
        {job.status === 'running' && (
          <Button size="sm" className="ml-auto" onClick={() => tryCall('job-stop')}>
            <Square size={11} fill="currentColor" /> Stop
          </Button>
        )}
      </div>
      {job.error && <div className="mt-2 text-[13px] whitespace-pre-wrap text-err">{job.error}</div>}
      {job.note && <div className="mt-2 text-[13px] text-fg-2">{job.note}</div>}
      {job.status === 'done' && job.url && <Address url={job.url} />}
      {!!job.log.length && <pre className="mt-2 max-h-44 overflow-auto rounded-lg bg-bg-2 p-2 font-mono text-[11px] whitespace-pre-wrap text-fg-2">{job.log.slice(-40).join('\n')}</pre>}
    </div>
  );
}
function Address({ url }: { url: string }) {
  return (
    <div className="mt-2 flex items-center gap-2">
      <button className="flex min-w-0 items-center gap-1.5 text-accent hover:underline" onClick={() => openUrl(url)}>
        <ExternalLink size={13} className="shrink-0" /> <span className="truncate">{url.replace(/^https:\/\//, '')}</span>
      </button>
      <Button size="iconSm" variant="ghost" title="Copy the address" onClick={() => void copyText(url).then(() => useStore.getState().toast('Copied', 'ok'))}>
        <Copy size={13} />
      </Button>
    </div>
  );
}

// ---------- web apps ----------

const HOSTS = {
  cloudflare: { label: 'Cloudflare', guide: 'cloudflare-account', text: 'A free start, quick everywhere. For apps without saved data.' },
  netlify: { label: 'Netlify', guide: 'netlify-account', text: 'A free start, with limits on how often you publish. For apps without saved data.' },
  fly: { label: 'Fly.io', guide: 'fly-account', text: 'Runs the app together with its database. Needs a payment card on your Fly.io account to stay online.' },
} as const;
type Host = keyof typeof HOSTS;

export function PublishPanel() {
  const conv = useStore((s) => s.conv)!;
  return conv.build === 'mobile' ? <StorePanel /> : <WebPublish />;
}

function WebPublish({ dataOnly }: { dataOnly?: boolean }) {
  const live = useStore((s) => s.live);
  const info = useApp((s) => s.info);
  const k = useKeys();
  const data = !!info?.data;
  const [host, setHost] = useState<Host>(data ? 'fly' : 'cloudflare');
  const before = info?.published[host];
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  useEffect(() => {
    if (data) setHost('fly');
  }, [data]);
  useEffect(() => {
    setName(before?.name ?? (info?.root.split(/[\\/]/).pop() ?? 'my-app').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40));
  }, [host, before?.name, info?.root]);
  const accounts = k.keys?.[host]?.accounts ?? [];
  const chosen = account || before?.account || accounts[0]?.id || '';
  const busy = info?.job?.status === 'running';
  const [sure, setSure] = useState(false);
  useEffect(() => setSure(false), [host, name, chosen]);
  const publish = (replace = false) => void tryCall('publish', { host, name, account: chosen, confirmed: true, replace });
  const taken = info?.job?.kind === 'publish' && info.job.status === 'failed' && /replace what's there/.test(info.job.error ?? '');
  const body = (
    <>
      {!dataOnly && (
        <div className="grid gap-2" role="radiogroup" aria-label="Where to publish">
          {(Object.keys(HOSTS) as Host[]).map((h) => {
            const off = data && h !== 'fly';
            return (
              <button key={h} role="radio" aria-checked={host === h} disabled={off} onClick={() => setHost(h)} className={clsx('rounded-xl border px-3.5 py-2.5 text-left disabled:opacity-45', host === h ? 'border-accent bg-accent-soft/30' : 'border-line hover:border-line-2')}>
                <div className="font-medium">{HOSTS[h].label}</div>
                <div className="text-[12.5px] text-fg-2">{off ? 'Can’t run this app’s database.' : HOSTS[h].text}</div>
              </button>
            );
          })}
        </div>
      )}
      {k.keys && <KeyBox key={host} name={host} label={HOSTS[host].label} guide={HOSTS[host].guide} k={k} />}
      {k.keys?.[host] && (
        <div className="space-y-3">
          <Field label="Name in the web address" hint="Lowercase letters, numbers and dashes.">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} />
          </Field>
          {accounts.length > 1 && (
            <Field label="Account">
              <select className={inputCls} value={chosen} onChange={(e) => setAccount(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Button variant="primary" disabled={busy || !!live || !name} onClick={() => publish()}>
            <Rocket size={14} /> {before ? 'Publish the changes' : dataOnly ? 'Put the data online' : `Publish to ${HOSTS[host].label}`}
          </Button>
          {taken && (
            <div className="rounded-xl bg-err/10 px-3.5 py-3">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                <span>Replace what is online as “{name}” in my {HOSTS[host].label} account. The app that is there now stops working{host === 'fly' && ', and this app uses its database'}.</span>
              </label>
              <Button variant="danger" size="sm" className="mt-2" disabled={busy || !!live || !name || !sure} onClick={() => (setSure(false), publish(true))}>
                Replace it
              </Button>
            </div>
          )}
          <p className="text-[12px] text-muted">{dataOnly ? 'This starts the app’s database on your own Fly.io account.' : 'This puts the app on the internet, in your own account, where anyone with the address can open it.'}{host === 'fly' && ' Fly.io charges your account for what it uses.'}</p>
        </div>
      )}
      {before && (
        <div className="rounded-xl bg-bg-2 px-3.5 py-3">
          <div className="text-[12.5px] text-muted">Online since {new Date(before.at).toLocaleDateString()}</div>
          <Address url={before.url} />
        </div>
      )}
    </>
  );
  if (dataOnly) return <div className="space-y-3">{body}</div>;
  return (
    <div className="h-full space-y-4 overflow-y-auto px-4 py-4 text-[13.5px]">
      <div>
        <div className="text-[15px] font-semibold">Publish</div>
        <p className="mt-0.5 text-[12.5px] text-fg-2">Your app, your account, your code. CruzCode checks it once more before it goes online.</p>
      </div>
      {body}
      <JobView job={info?.job?.kind === 'publish' ? info.job : null} />
      <TakeCode />
    </div>
  );
}

function TakeCode() {
  const save = async () => {
    const r: any = await tryCall('export');
    if (r?.path) useStore.getState().toast(`Saved ${r.path}`, 'ok');
  };
  return (
    <section className="border-t border-line pt-4">
      <h3 className="font-medium">Take the code with you</h3>
      <p className="mt-0.5 mb-2 text-[12.5px] text-fg-2">It’s an ordinary project that any developer or host can use. Keys and test data are left out.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={save}>
          <FolderDown size={13} /> Download as .zip
        </Button>
        <Button size="sm" onClick={() => useStore.getState().setModal({ kind: 'publish' })}>
          Put it on GitHub
        </Button>
      </div>
    </section>
  );
}

// ---------- phone apps ----------

const STORES = {
  ios: { label: 'App Store', short: 'Apple', keyLabel: 'your Apple key', guide: 'apple-api-key', name: 'apple' as const, record: 'apple-app-record', last: 'apple-submit' },
  android: { label: 'Google Play', short: 'Google', keyLabel: 'your Google key', guide: 'google-service-account', name: 'google' as const, record: 'google-app', last: 'google-testing' },
};

function StorePanel() {
  const conv = useStore((s) => s.conv)!;
  const live = useStore((s) => s.live);
  const info = useApp((s) => s.info);
  const k = useKeys();
  const [p, setP] = useState<'ios' | 'android'>('ios');
  const [listing, setListing] = useState<Record<string, string>>({});
  const [demoPassword, setDemo] = useState('');
  const [sure, setSure] = useState(false);
  const [expoAcc, setExpoAcc] = useState('');
  useEffect(() => {
    void appCall<{ listing: any }>('store-info').then((r) => setListing(r.listing), () => {});
  }, [conv.id]);
  useEffect(() => setSure(false), [p]);
  const s = STORES[p];
  const n = info?.store?.[p] ?? {};
  const busy = info?.job?.status === 'running';
  const block = busy || !!live;
  const step = async (action: string, extra: any = {}) => {
    await tryCall(action, { platform: p, ...extra });
    refreshApp();
  };
  const saveListing = () => void tryCall('store-listing', { listing });
  const f = (key: string, label: string, hint?: string, area = false) => (
    <Field label={label} hint={hint}>
      {area ? (
        <textarea rows={4} className={inputCls} value={listing[key] ?? ''} onChange={(e) => setListing({ ...listing, [key]: e.target.value })} onBlur={saveListing} />
      ) : (
        <input className={inputCls} value={listing[key] ?? ''} onChange={(e) => setListing({ ...listing, [key]: e.target.value })} onBlur={saveListing} />
      )}
    </Field>
  );
  const accounts = k.keys?.expo?.accounts ?? [];
  const ready = !!k.keys?.expo && !!k.keys?.[s.name];
  return (
    <div className="h-full space-y-5 overflow-y-auto px-4 py-4 text-[13.5px]">
      <div>
        <div className="text-[15px] font-semibold">Send to the stores</div>
        <p className="mt-0.5 text-[12.5px] text-fg-2">CruzCode builds, uploads and submits with your own accounts. Apple and Google decide whether to accept it, and nobody can promise that.</p>
      </div>
      <div className="flex rounded-lg border border-line p-0.5" role="tablist" aria-label="Store">
        {(['ios', 'android'] as const).map((x) => (
          <button key={x} role="tab" aria-selected={p === x} onClick={() => setP(x)} className={clsx('flex-1 rounded-md px-3 py-1.5', p === x ? 'bg-hover font-medium' : 'text-muted hover:text-fg')}>
            {STORES[x].label}
          </button>
        ))}
      </div>

      <Step n={1} title="Get ready" done={ready}>
        <p className="mb-2 text-[12.5px] text-fg-2">
          Set the name, ID and icon, and run Check Application. Then connect Expo (it builds the app; your project’s code is uploaded to Expo for that) and {s.short}.
        </p>
        <div className="mb-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => useStore.getState().setModal({ kind: 'appDetails' })}>
            App details
          </Button>
          <Button size="sm" onClick={() => useStore.getState().setModal({ kind: 'appIcon' })}>
            App icon
          </Button>
          <GuideLink id={s.record}>Create the app on {s.label}</GuideLink>
        </div>
        {k.keys && (
          <div className="space-y-2.5">
            <KeyBox name="expo" label="Expo" guide="expo-account" k={k} />
            <KeyBox key={p} name={s.name} label={s.keyLabel} guide={s.guide} k={k} packageName={info?.details?.id} />
          </div>
        )}
      </Step>

      {info?.data && (
        <Step n="+" title="Put the data online" done={!!info.published.fly}>
          <p className="mb-2 text-[12.5px] text-fg-2">This app saves data online. Its data service must be running before the store version is built.</p>
          <WebPublish dataOnly />
        </Step>
      )}

      <Step n={2} title="Build the store version" done={n.status === 'done'}>
        {accounts.length > 1 && (
          <Field label="Expo account">
            <select className={clsx(inputCls, 'mb-2')} value={expoAcc || accounts[0].id} onChange={(e) => setExpoAcc(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id}>{a.id}</option>
              ))}
            </select>
          </Field>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={n.status === 'done' ? 'outline' : 'primary'} disabled={block || !ready} onClick={() => step('store-build', { account: accounts.length > 1 ? expoAcc || accounts[0].id : undefined })}>
            <Smartphone size={13} /> {n.status === 'done' ? 'Build again' : 'Build'}
          </Button>
          {n.buildId && !busy && n.status !== 'done' && (
            <Button size="sm" onClick={() => step('store-refresh')}>
              Refresh
            </Button>
          )}
          {n.status && <span className="text-[12.5px] text-muted">{n.status === 'done' ? `Version ${n.version ?? ''} (${n.buildNumber ?? '–'}) is built` : n.status}</span>}
          {n.buildUrl && (
            <button className="text-[12.5px] text-accent hover:underline" onClick={() => openUrl(n.buildUrl)}>
              See it on Expo
            </button>
          )}
        </div>
        {n.terminal && (
          <div className="mt-3 rounded-xl border border-warn/40 bg-warn/5 px-3.5 py-3 text-[13px]">
            <div className="font-medium">First iPhone build: one step needs you</div>
            <p className="mt-1 text-fg-2">{n.terminal.reason}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-fg-2">
              <li>Press “Copy the command”, then “Open a terminal”.</li>
              <li>Paste it there and press Return.</li>
              <li>Answer the questions. Sign in only in that window; CruzCode never sees your password.</li>
              <li>When it says it’s finished, close the terminal and press Build again here.</li>
            </ol>
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => void copyText(n.terminal.command).then(() => useStore.getState().toast('Copied the command', 'ok'))}>
                <Copy size={13} /> Copy the command
              </Button>
              <Button size="sm" onClick={() => openPath(info!.root, 'terminal')}>
                Open a terminal
              </Button>
            </div>
          </div>
        )}
      </Step>

      <Step n={3} title={p === 'ios' ? 'Upload to TestFlight' : 'Upload to internal testing'} done={!!n.uploaded}>
        <p className="mb-2 text-[12.5px] text-fg-2">Only you and testers you invite can open it. Try it on a real phone before going further.</p>
        <Button size="sm" variant={n.status === 'done' && !n.uploaded ? 'primary' : 'outline'} disabled={block || n.status !== 'done'} onClick={() => step('store-upload', { confirmed: true })}>
          Upload to {s.short}
        </Button>
        {p === 'android' && <GuideLink id="google-first-upload" className="ml-3">If Google refuses the first one</GuideLink>}
      </Step>

      <Step n={4} title={p === 'ios' ? 'Write the store page' : 'Fill in the store page'} done={p === 'ios' && !!listing.description && !!listing.keywords}>
        {p === 'ios' ? (
          <div className="space-y-3">
            {f('description', 'Description', 'Up to 4,000 letters. Say only what the app really does.', true)}
            {f('keywords', 'Search words', 'Separated by commas, 100 letters in all.')}
            {f('whatsNew', 'What’s new', 'For updates only.', true)}
            {f('copyright', 'Copyright', 'For example: 2026 Your Name')}
            <div className="grid gap-3 sm:grid-cols-2">
              {f('firstName', 'First name')}
              {f('lastName', 'Last name')}
              {f('phone', 'Phone, with country code')}
              {f('email', 'Email')}
            </div>
            <p className="text-[12px] text-muted">Apple’s reviewers use these to reach you. They aren’t shown in the store.</p>
            {info?.data && (
              <div className="grid gap-3 sm:grid-cols-2">
                {f('demoUser', 'Test account email', 'Reviewers must be able to sign in.')}
                <Field label="Test account password" hint="Not saved. Use one made only for the reviewers.">
                  <input type="password" autoComplete="off" className={inputCls} value={demoPassword} onChange={(e) => setDemo(e.target.value)} />
                </Field>
              </div>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <GuideLink id="apple-privacy">Apple’s privacy questions</GuideLink>
              <GuideLink id="apple-submit">Screenshots, price and age rating</GuideLink>
            </div>
          </div>
        ) : (
          <>
            {f('whatsNew', 'What’s new', 'Shown with this version.', true)}
            <p className="mt-2 mb-2 text-[12.5px] text-fg-2">The description, pictures and forms are filled in on Google’s site.</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <GuideLink id="google-declarations">Google’s forms</GuideLink>
              <GuideLink id="google-testing">The 12-person test</GuideLink>
            </div>
          </>
        )}
      </Step>

      <Step n={5} title="Send for review" done={!!n.submitted}>
        <label className="mb-2 flex items-start gap-2 text-[12.5px] text-fg-2">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5" />
          <span>
            I tested this version on a real phone, the store page is true, and I want to send it to {s.short} now.
            {p === 'android' && ' Once Google approves it, everyone can get it.'}
          </span>
        </label>
        <Button size="sm" variant="primary" disabled={block || !sure || !n.uploaded} onClick={() => (setSure(false), void step('store-submit', { confirmed: true, demoPassword }))}>
          Send to {s.short}
        </Button>
        <GuideLink id={s.last} className="ml-3">
          Do it by hand instead
        </GuideLink>
        {n.submitted && <p className="mt-2 text-[12.5px] text-fg-2">Sent {new Date(n.submitted).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. The answer comes by email.</p>}
      </Step>
      <JobView job={info?.job ?? null} />
      <TakeCode />
    </div>
  );
}

function Step({ n, title, done, children }: { n: number | string; title: string; done?: boolean; children: any }) {
  return (
    <section className="flex gap-3">
      <span className={clsx('mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-medium', done ? 'bg-ok text-white' : 'bg-hover text-fg-2')}>{done ? <Check size={13} /> : n}</span>
      <div className="min-w-0 flex-1">
        <h3 className="mb-1 font-medium">{title}</h3>
        {children}
      </div>
    </section>
  );
}

// Accounts and saved data. Everything the app needs is here; don't call the server any other way.
//
//   const { user, ready, signUp, signIn, signOut, deleteAccount } = useAccount();
//   const { items, loading, error, add, change, remove } = useList('tasks');
//   await add({ title: 'Milk' });  await change(item.id, { done: true });  await remove(item.id);
//   await send('messages', { email, text });          // for "inbox" data: no sign-in needed
//
// Every function throws an Error with a message you can show to the user.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { baseUrl, load, save } from './dataPlace';

const KEY = 'account';
let account = { user: null, token: null, ready: false };
const watchers = new Set();
const lists = new Map(); // collection name → functions that reload the lists on screen
const set = (next) => {
  account = { ...account, ...next };
  watchers.forEach((w) => w());
};
const keep = async (user, token) => {
  set({ user, token, ready: true });
  await save(KEY, token ? JSON.stringify({ user, token }) : null);
};

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(baseUrl() + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(account.token ? { authorization: account.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('No connection. Check the internet and try again.');
  }
  if (res.status === 204) return null;
  const out = await res.json().catch(() => ({}));
  if (res.ok) return out;
  if (res.status === 401 && account.token) await keep(null, null);
  const field = Object.entries(out.data ?? {})[0];
  throw new Error(field ? `${field[0]}: ${field[1].message}` : out.message || 'Something went wrong. Try again.');
}

const starting = (async () => {
  try {
    const saved = JSON.parse((await load(KEY)) ?? 'null');
    if (!saved) return set({ ready: true });
    set({ user: saved.user, token: saved.token, ready: true });
    const r = await request('POST', '/api/collections/users/auth-refresh');
    await keep(r.record, r.token);
  } catch {
    set({ ready: true });
  }
})();

export async function signIn(email, password) {
  await starting;
  try {
    const r = await request('POST', '/api/collections/users/auth-with-password', { identity: email.trim(), password });
    await keep(r.record, r.token);
  } catch (e) {
    throw /authenticate/i.test(e.message) ? new Error('That email and password don’t match an account.') : e;
  }
}
export async function signUp(email, password) {
  await starting;
  await request('POST', '/api/collections/users/records', { email: email.trim(), password, passwordConfirm: password });
  await signIn(email, password);
}
export const signOut = () => keep(null, null);
/** Deletes the account and everything that belongs to it. Ask the user to confirm first. */
export async function deleteAccount() {
  if (!account.user) return;
  await request('DELETE', `/api/collections/users/records/${account.user.id}`);
  await keep(null, null);
}

export function useAccount() {
  const a = useSyncExternalStore((w) => (watchers.add(w), () => watchers.delete(w)), () => account, () => account);
  return { user: a.user, ready: a.ready, signUp, signIn, signOut, deleteAccount };
}

const records = (name) => `/api/collections/${name}/records`;
const refresh = (name) => lists.get(name)?.forEach((f) => f());
export async function addRecord(name, values) {
  if (!account.user) throw new Error('Sign in first.');
  const r = await request('POST', records(name), { ...values, owner: account.user.id });
  refresh(name);
  return r;
}
export async function changeRecord(name, id, values) {
  const r = await request('PATCH', `${records(name)}/${id}`, values);
  refresh(name);
  return r;
}
export async function removeRecord(name, id) {
  await request('DELETE', `${records(name)}/${id}`);
  refresh(name);
}
/** Send something without an account (contact forms): only the app's owner can read it. */
export const send = (name, values) => request('POST', records(name), values);

/** A live list of saved records, newest first. sort: 'title' or '-created'. filter: "done = false". */
export function useList(name, { sort = '-created', filter = '' } = {}) {
  const { user } = useAccount();
  const [state, setState] = useState({ items: [], loading: true, error: null });
  const reload = useCallback(async () => {
    await starting;
    try {
      const q = `?perPage=200&sort=${encodeURIComponent(sort)}${filter ? `&filter=${encodeURIComponent(filter)}` : ''}`;
      const r = await request('GET', records(name) + q);
      setState({ items: r.items, loading: false, error: null });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e.message }));
    }
  }, [name, sort, filter, user?.id]);
  useEffect(() => {
    if (!lists.has(name)) lists.set(name, new Set());
    lists.get(name).add(reload);
    void reload();
    return () => lists.get(name).delete(reload);
  }, [name, reload]);
  return { ...state, reload, add: (v) => addRecord(name, v), change: (id, v) => changeRecord(name, id, v), remove: (id) => removeRecord(name, id) };
}

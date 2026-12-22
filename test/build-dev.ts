// Try Web App, Mobile App and "Discuss your idea" in a browser with a scripted model: node test/build-dev.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const WEB = `import { useState } from 'react';
import { useAccount, useList } from './lib/data';

export default function App() {
  const { user, ready, signUp, signIn, signOut, deleteAccount } = useAccount();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const go = (fn) => fn(email, password).catch((e) => setMessage(e.message));
  if (!ready) return null;
  if (!user)
    return (
      <main className="mx-auto max-w-sm space-y-3 p-8">
        <h1 className="text-2xl font-semibold">Family list</h1>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go(signUp); }}>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" className="w-full rounded border p-2" value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="password">Password</label>
          <input id="password" type="password" className="w-full rounded border p-2" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="rounded bg-brand px-4 py-2 text-white">Sign up</button>{' '}
          <button type="button" className="rounded border px-4 py-2" onClick={() => go(signIn)}>Sign in</button>
        </form>
        <p role="alert">{message}</p>
      </main>
    );
  return <List user={user} signOut={signOut} deleteAccount={deleteAccount} />;
}
function List({ user, signOut, deleteAccount }) {
  const { items, add, change } = useList('groceries');
  const [name, setName] = useState('');
  const [sure, setSure] = useState(false);
  return (
    <main className="mx-auto max-w-md space-y-3 p-8">
      <h1 className="text-2xl font-semibold">Family list</h1>
      <p>{user.email}</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add({ name }).then(() => setName('')); }}>
        <label htmlFor="item" className="sr-only">Item</label>
        <input id="item" className="flex-1 rounded border p-2" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="rounded bg-brand px-4 py-2 text-white">Add</button>
      </form>
      <ul>{items.map((i) => <li key={i.id}><label><input type="checkbox" checked={!!i.got} onChange={() => change(i.id, { got: !i.got })} /> {i.name}</label></li>)}</ul>
      <button onClick={signOut} className="underline">Sign out</button>{' '}
      {sure ? <button onClick={deleteAccount} className="underline">Yes, delete my account</button> : <button onClick={() => setSure(true)} className="underline">Delete my account</button>}
    </main>
  );
}
`;
const MOBILE = `import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { colors, tapSize } from './src/theme';
import { useStored } from './src/lib/useStored';

export default function App() {
  const [plants, setPlants] = useStored('plants', [{ id: 1, name: 'Fern', days: 2 }, { id: 2, name: 'Cactus', days: 9 }]);
  const water = (id) => setPlants(plants.map((p) => (p.id === id ? { ...p, days: 7 } : p)));
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>Plants</Text>
        {plants.map((p) => (
          <View key={p.id} style={styles.row}>
            <Text style={styles.name}>{p.name}: water in {p.days} days</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={'Watered ' + p.name} style={styles.button} onPress={() => water(p.id)}>
              <Text style={styles.buttonText}>Watered</Text>
            </Pressable>
          </View>
        ))}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, backgroundColor: colors.background },
  title: { fontSize: 28, fontWeight: '700', color: colors.text, marginBottom: 16 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  name: { fontSize: 16, color: colors.text, flexShrink: 1 },
  button: { minHeight: tapSize, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 10, backgroundColor: colors.brand },
  buttonText: { color: colors.onBrand, fontWeight: '600' },
});
`;
const write = (file_path: string, content: string) => ({ name: 'Write', args: { file_path, content } });
const mock = await startMock({
  script: (msgs) => {
    const last = msgs.at(-1);
    if (last.role === 'tool' || String(last.content).includes('<tool_response')) return { text: 'Done. Try it in the preview, and tell me what to change.' };
    const sys = String(msgs[0]?.content ?? '');
    const user = String([...msgs].reverse().find((m: any) => m.role === 'user')?.content ?? '');
    if (sys.includes('# Discuss your idea'))
      return msgs.filter((m: any) => m.role === 'user').length < 2
        ? { text: 'A shared list sounds useful. Who will use it, and do they need their own logins?' }
        : { text: 'This fits a web app: everyone can open it from a link.\n\n<plan mode="web" name="Family List">\nWhy: everyone opens the same list from a link.\nWhat it does:\n- Add groceries\n- Tick them off\nScreens:\n- Sign in\n- The list\nSaved data: groceries, shared by signed-in people.\nLater: more than one list.\n</plan>' };
    if (user.includes('break it')) return { calls: [write(sys.includes('# Mobile') ? 'App.js' : 'src/App.jsx', "export default function App() {\n  return missing.thing;\n}\n")] };
    if (sys.includes('# Web App mode')) return { calls: [write('data/collections.json', JSON.stringify({ collections: [{ name: 'groceries', who: 'team', fields: [{ name: 'name', type: 'text', required: true }, { name: 'got', type: 'bool' }] }] }, null, 2)), write('src/App.jsx', WEB)] };
    if (sys.includes('# Mobile App mode')) return { calls: [write('App.js', MOBILE)] };
    return { text: 'Hello.' };
  },
});
process.env.CRUZ_HOME = tmp('cruz-bd-home-');
process.env.CRUZ_DATA = tmp('cruz-bd-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-bd-projects-');
process.env.CRUZ_TOOLS ??= path.join(os.tmpdir(), 'cruz-test-tools');
process.env.CRUZ_VAULT = 'file';
process.env.CRUZ_BASE_URL = mock.url;
process.env.CRUZ_TYPE = 'tiiny';
process.env.CRUZ_GUI_PORT ??= '47322';
process.env.CRUZ_GUI_TOKEN ??= 'devtoken';
const KEY = process.env.CRUZ_GUI_TOKEN!; // the engine takes it out of the environment
const { startGuiServer } = await import('../engine/server.ts');
await startGuiServer({});
const post = (p: string, b: any) => fetch(`http://127.0.0.1:${process.env.CRUZ_GUI_PORT}${p}`, { method: 'POST', headers: { 'x-cruz-token': KEY, 'content-type': 'application/json' }, body: JSON.stringify(b) });
await post('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url } }, activeProfile: 'Pocket' });
await post('/api/refresh', { profile: 'Pocket' });
console.log(`projects: ${process.env.CRUZ_PROJECTS_DIR}`);

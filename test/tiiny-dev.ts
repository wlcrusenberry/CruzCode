// Try the Models page in a browser against a fake Tiiny: node test/tiiny-dev.ts, then
// http://127.0.0.1:47323/?token=devtoken . Uses temporary folders and never a real device.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeTiiny } from './fake-tiiny.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const f = await startFakeTiiny({ port: Number(process.env.FAKE_TIINY_PORT) || 47390 });
f.sw.perSecond = 1;
f.sw.loadReads = 2;
f.install('Qwen/Qwen3-30B-A3B');
f.install('acme/tiny-chat', { need_update: true });
f.install('Qwen/Qwen3-VL-8B');
f.install('me/my-own-model', { display_name: 'My own model', type: 'Text Generation', npu_usage: 20 });
f.load('Qwen/Qwen3-30B-A3B');
f.sw.pictureMs = 4000;
if (process.env.FAKE_PICTURES) f.install('Qwen/Qwen-Image-2.1'), f.load('Qwen/Qwen-Image-2.1'); // makes 8x8 orange squares
Object.assign(process.env, { CRUZ_HOME: tmp('cruz-td-home-'), CRUZ_DATA: tmp('cruz-td-data-'), CRUZ_PROJECTS_DIR: tmp('cruz-td-projects-'), CRUZ_VAULT: 'file', CRUZ_NO_AUTO_MODEL_CHECK: '1' });
process.env.CRUZ_GUI_PORT ??= '47323';
process.env.CRUZ_GUI_TOKEN ??= 'devtoken';
const key = process.env.CRUZ_GUI_TOKEN!;
const { startGuiServer } = await import('../engine/server.ts');
const srv: any = await startGuiServer({});
await fetch(`http://127.0.0.1:${srv.port}/api/config`, { method: 'POST', headers: { 'x-cruz-token': key, 'content-type': 'application/json' }, body: JSON.stringify({ profiles: { 'Fake Tiiny': { type: 'tiiny', url: f.url, apiKey: f.key, model: 'auto' } }, activeProfile: 'Fake Tiiny', tourDone: true }) });

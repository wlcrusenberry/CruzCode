// A project's tool servers start in the chat where you said yes, and stop when their settings change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `cruz-ts-${p}-`)));
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: tmp('data'), CRUZ_PROJECTS_DIR: tmp('projects'), CRUZ_GUI_TOKEN: 'tok', CRUZ_GUI_PORT: '0' });

test('tool servers follow your answer', async () => {
  const { startMock } = await import('./mock-server.ts');
  const { startGuiServer } = await import('../engine/server.ts');
  const mock = await startMock({ script: () => ({ text: 'ok' }) });
  const srv = await startGuiServer({});
  const call = async (p: string, body?: any): Promise<any> => (await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  const d = tmp('project');
  const log = path.join(d, 'log');
  fs.writeFileSync(path.join(d, 'srv.cjs'), `const fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},'start ');process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(log)},'end ');process.exit()});require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.id===undefined)return;const r=m.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'e',version:'1'}}:m.method==='tools/list'?{tools:[{name:'hello',description:'h',inputSchema:{type:'object',properties:{}}}]}:{};console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r}))})`);
  const settings = (...args: string[]) => fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { e: { command: process.execPath, args: [path.join(d, 'srv.cjs'), ...args] } } }));
  const until = async (what: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 100 && !(await what()); i++) await new Promise((r) => setTimeout(r, 50));
  };
  settings();
  await call('/api/config', { profiles: { Mock: { type: 'openai', url: `${mock.url}/v1`, model: 'qwen3-30b' } }, activeProfile: 'Mock', autoValidate: false });
  const id = (await call('/api/conversations', { mode: 'project', folder: d })).conv.id;
  let n = 0;
  /** Send a message; was the project's tool offered to the model? */
  const offered = async () => {
    await call('/api/send', { conv: id, text: `message ${++n}` });
    const mine = () => mock.requests.filter((r: any) => JSON.stringify(r).includes(`message ${n}`) && JSON.stringify(r).includes('"tools"'));
    await until(() => mine().length > 0);
    await until(async () => !(await call('/api/state')).running?.includes(id));
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(mine().length, 'the model was asked');
    return JSON.stringify(mine().at(-1)).includes('mcp__e__hello');
  };
  const yes = async () => call('/api/trust', { conv: id, print: (await call(`/api/trust?conv=${id}`)).ask.print, yes: true });
  try {
    assert.equal(await offered(), false);
    assert.ok(!fs.existsSync(log), 'nothing ran before the answer');
    await yes();
    assert.equal(await offered(), true, 'the same chat has it after a yes');
    assert.equal(await offered(), true);
    assert.equal(fs.readFileSync(log, 'utf8'), 'start ', 'started once');
    settings('changed');
    assert.equal(await offered(), false, 'changed: off again');
    await yes();
    assert.equal(await offered(), true);
    assert.equal(fs.readFileSync(log, 'utf8').split('start').length, 3);
  } finally {
    srv.close();
    mock.close();
  }
});

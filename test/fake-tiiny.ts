// A fake Tiiny: the store, the device's models, loading, downloads and free space, with switches for what goes wrong.
// For tests, and for trying the Models page by hand:  node test/fake-tiiny.ts   (port 47390, key "fake-tiiny-key")
import http from 'node:http';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const GB = 1024 ** 3;
export const FAKE_KEY = 'fake-tiiny-key';
export type FakeRow = { id: string; status: string; progress?: number; need_update?: boolean; size?: number; display_name?: string; type?: string; npu_usage?: number; version?: string };
export type FakeRun = { active: number; npu: number; status?: string; progress?: number };

const now = Math.floor(Date.UTC(2026, 11, 1) / 1000);
const model = (id: string, name: string, type: string, size: number, npu: number, rank: number, more: any = {}) => ({
  model_id: id, name, type, npu_usage: npu, recommend_rank: rank, downloads: 1000 * (40 - rank), likes: 10 * rank, created_time: now - rank * 86400, udpate_time: now, load_time: '40 s', tags: [{ size: size / 2 }, { size, update_title: 'Version 2', update_desc: 'Faster & <b>safer</b> replies.' }], ...more,
});
export const CATALOG: any[] = [
  model('Qwen/Qwen3-30B-A3B', 'Qwen3 30B', 'Text Generation', 18 * GB, 60, 1, { params: '30B', desc: 'A fast general model for everyday questions.', supported: ['Tool Use', 'Thinking'], input: ['Text'], output: ['Text'], context_window: 131072 }),
  model('Qwen/Qwen3-Coder-30B', 'Qwen3 Coder 30B', 'Text Generation', 19 * GB, 60, 2, { params: '30B', desc: 'Writes and repairs code.', supported: ['Tool Use'], input: ['Text'], output: ['Text'], context_window: 262144 }),
  model('Qwen/Qwen3-VL-8B', 'Qwen3 VL 8B', 'Image-Text-to-Text', 6 * GB, 30, 3, { params: '8B', desc: 'Looks at pictures and answers questions about them.', supported: ['Vision'], input: ['Text', 'Image'], output: ['Text'], context_window: 65536 }),
  model('Qwen/Qwen-Image-2.1', 'Qwen Image 2.1', 'Text-to-Image', 12 * GB, 50, 4, { params: '20B', desc: 'Makes pictures from words. Good with lettering.', supported: ['Image Editing'], input: ['Text'], output: ['Image'] }),
  model('acme/edit-image', 'Edit Image', 'Image-to-Image', 7 * GB, 40, 9, { desc: 'Changes a picture you give it.' }),
  model('hexgrad/Kokoro-82M', 'Kokoro', 'Text-to-Speech', 0.4 * GB, 5, 5, { params: '82M', desc: 'Reads text aloud.' }),
  model('openai/whisper-large', 'Whisper Large', 'ASR', 3 * GB, 15, 6, { desc: 'Turns speech into text.' }),
  model('acme/tune-maker', 'Tune Maker', 'Music Generation', 5 * GB, 35, 7, { desc: 'Composes short pieces of music.' }),
  model('acme/mesh-maker', 'Mesh Maker', 'Image-to-3D', 8 * GB, 45, 8, { desc: 'Turns a picture into a 3D model.' }),
  model('acme/clip-maker', 'Clip Maker', 'Text-to-Video', 300 * GB, 90, 10, { desc: 'Makes short videos.' }),
  model('acme/tiny-chat', 'Tiny Chat', 'Text Generation', 1 * GB, 10, 11, { params: '1B', desc: 'Small and quick.' }),
  { model_id: 'acme/mystery', type: 'Weather Forecasting' }, // an unknown type and almost no fields
  { model_id: '../evil', name: 'Bad id' },
];

const PNG = (() => {
  // an 8x8 orange square, built here so the repository needs no picture
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const body = Buffer.concat([Buffer.from(t), d]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(d.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(8, 0); head.writeUInt32BE(8, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([226, 115, 60])))])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
})();

export type Fake = Awaited<ReturnType<typeof startFakeTiiny>>;

export async function startFakeTiiny(o: { port?: number; key?: string } = {}) {
  const key = o.key ?? FAKE_KEY;
  const requests: { method: string; path: string; auth?: string; body: string }[] = [];
  const rows = new Map<string, FakeRow>();
  const running = new Map<string, FakeRun>();
  const pending = new Map<string, number>(); // id → reads of /running left before it is loaded
  const sw = {
    locked: false,
    html: false,
    /** false: downloads answer 200, then the row turns to "error" */
    internet: true,
    storeDown: false,
    /** a version waiting for the Tiiny itself; 'old': one from before 0.1.60, which can't say */
    system: '' as string,
    updateServer: true,
    noStorage: false,
    total: 500 * GB,
    used: 100 * GB,
    /** percent a download gains each time the device list is read */
    perRead: 0,
    /** percent a download gains each second (trying it by hand) */
    perSecond: 0,
    /** a model needs this many reads of /running to load */
    loadReads: 0,
    /** launch answers 409 cleanup_failed this many times */
    launch409: 0,
    launchFails: new Set<string>(),
    deleteFails: false,
    /** DELETE reports an error although the model is gone */
    deleteLies: false,
    downloadFails: false,
    /** extra models to unload, asked for one round later than the first */
    secondRound: [] as string[],
    neverFits: false,
    /** hold a model as busy from the moment another one is stopped */
    onStop: undefined as ((id: string) => void) | undefined,
    /** what /v1/images/generations does */
    picture: 'b64' as 'b64' | 'url' | 'plain' | 'noSize' | 'fails',
    pictureMs: 0,
    onDelete: undefined as ((id: string) => void) | undefined,
  };
  const catalog = structuredClone(CATALOG);
  const sizeOf = (id: string) => Math.max(0, ...(catalog.find((m) => m.model_id === id)?.tags ?? []).map((t: any) => t.size));
  const npuOf = (id: string) => rows.get(id)?.npu_usage ?? catalog.find((m) => m.model_id === id)?.npu_usage ?? 10;
  const install = (id: string, more: Partial<FakeRow> = {}) => rows.set(id, { id, status: 'downloaded', progress: 100, size: sizeOf(id) || 2 * GB, need_update: false, version: '1.0', ...more });
  const load = (id: string, active = 0) => running.set(id, { active, npu: npuOf(id) });
  const advance = (pct: number) => {
    for (const r of rows.values())
      if (r.status === 'downloading') {
        if (!sw.internet) r.status = 'error';
        else if ((r.progress = Math.min(100, (r.progress ?? 0) + pct)) >= 100) r.status = 'downloaded';
      }
  };
  let last = Date.now();

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    requests.push({ method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization, body });
    const json = (code: number, j: any) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(j)));
    if (sw.html) return res.writeHead(200, { 'content-type': 'text/html' }), res.end('<html><title>Router sign-in</title></html>');
    const icon = p.match(/^\/api\/v1\/models\/online_models\/([^/]+\/[^/]+)\/icon$/);
    if (icon) {
      if (icon[1] === 'acme/tiny-chat') return res.writeHead(200, { 'content-type': 'image/png' }), res.end('<svg onload=alert(1)>');
      if (!catalog.some((m) => m.model_id === icon[1] && m.tags)) return json(404, { detail: 'no icon' });
      return res.writeHead(200, { 'content-type': 'image/png' }), res.end(PNG);
    }
    if (sw.locked) return json(502, { detail: 'Device is locked' });
    if (req.headers.authorization !== `Bearer ${key}`) return json(401, { error: { message: `Invalid API key: ${String(req.headers.authorization ?? '').replace('Bearer ', '')}` } });
    const secs = (Date.now() - last) / 1000;
    last = Date.now();
    if (sw.perSecond) advance(sw.perSecond * secs);

    if (p === '/v1/models') return json(200, { data: [...rows.values()].filter((r) => !['downloading', 'error', 'download_stop'].includes(r.status)).map((r) => ({ id: r.id, type: r.type ?? catalog.find((m) => m.model_id === r.id)?.type, supported: catalog.find((m) => m.model_id === r.id)?.supported })) });
    if (p === '/v1/chat/completions') {
      const j = JSON.parse(body || '{}');
      if (!running.has(j.model)) return json(404, { error: { message: `"${j.model}" is not loaded.` } });
      if (j.stream === false) return json(200, { choices: [{ message: { role: 'assistant', content: 'Hello from the fake Tiiny.' }, finish_reason: 'stop' }] });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello from the fake Tiiny.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    if (p === '/files/made.png') return res.writeHead(200, { 'content-type': 'image/png' }), res.end(PNG);
    if (p === '/v1/images/generations') {
      if (req.method !== 'POST') return json(405, { detail: 'Method Not Allowed' });
      const j = JSON.parse(body || '{}');
      if (!running.has(j.model)) return json(404, { error: { message: `"${j.model}" is not loaded.` } });
      if (sw.pictureMs) await new Promise((r) => setTimeout(r, sw.pictureMs));
      if (sw.picture === 'fails') return json(500, { error: { message: `out of memory for ${key}` } });
      if (sw.picture === 'noSize' && j.size) return json(400, { error: { message: 'size is not supported by this model' } });
      if (sw.picture === 'plain') return json(200, { data: [{ b64_json: Buffer.from('<html>').toString('base64') }] });
      if (sw.picture === 'url') return json(200, { data: [{ url: 'http://inside.device:9/files/made.png' }] });
      return json(200, { created: 1, data: [{ b64_json: PNG.toString('base64') }] });
    }
    if (/^\/(services\/hardware-upgrade|upgrade)\//.test(p) && req.method === 'GET' && sw.system !== 'old') {
      const latest = sw.system || '0.1.64';
      if (p.endsWith('/status')) return json(200, { error_code: '0', data: { current_version: '0.1.64', available_version: latest, update_available: !!sw.system, upgrade_process: { status: 'SUCCESS' } } });
      if (p.endsWith('/device')) return json(200, { code: 0, data: { versions: { current: '0.1.64' }, activity: { status: 'idle' }, network: { status: 'online' }, reboot_pending: false, backend_connectivity: [{ kind: 'index', reachable: sw.updateServer }] } });
      if (p.endsWith('/versions')) return json(200, { code: 0, data: { current_version: '0.1.64', latest, version_selection: { target_versions: sw.system ? [latest] : [] }, versions: [{ info: { version: latest, subtitle: `Service v${latest}`, description: '**Important:** see [Tiiny Help](https://help.tiiny.ai/#/updates).\n- **Faster:** <b>loads</b> models sooner.', required: false } }] } });
    }
    if (p === '/api/v1/sys/storage') return sw.noStorage ? json(500, { detail: 'disk service is off' }) : json(200, { data: { total_bytes: sw.total, used_bytes: sw.used, remaining_bytes: sw.total - sw.used } });
    if (p === '/api/v1/models/online_models') return sw.storeDown ? json(503, { error: 'The store is offline' }) : json(200, catalog);
    if (p === '/api/v1/models/' && req.method === 'GET') {
      if (sw.perRead || !sw.internet) advance(sw.perRead);
      return json(200, { data: [...rows.values()] });
    }
    if (p === '/api/v1/models/running') {
      for (const [id, n] of pending) if (n <= 0) (pending.delete(id), load(id));
      else pending.set(id, n - 1);
      return json(200, { instances: { running: [...running].map(([model_id, r]) => ({ model_id, port: 1234, npu_usage: r.npu, active_request_count: r.active, ...(r.status ? { status: r.status } : {}), ...(r.progress !== undefined ? { progress: r.progress } : {}) })), pending: [...pending.keys()].map((model_id) => ({ model_id })) }, pending: [...pending.keys()] });
    }
    if (p === '/api/v1/models/unload_all' && req.method === 'POST') return running.clear(), json(200, { ok: true });
    const act = p.match(/^\/api\/v1\/models\/([^/]+)\/(unload_candidate|launch|stop)$/);
    if (act) {
      const id = decodeURIComponent(act[1]);
      if (act[2] === 'unload_candidate') {
        const used = [...running.values()].reduce((n, r) => n + r.npu, 0);
        const need = npuOf(id);
        const free = 100 - used;
        if (sw.neverFits) return install('acme/tiny-chat'), load('acme/tiny-chat'), json(200, { unload_required: true, model_id: ['acme/tiny-chat'], npu_required: need, npu_available: 0 });
        if (need > free) return json(200, { unload_required: true, model_id: [[...running.keys()][0]], npu_required: need, npu_available: free });
        const extra = sw.secondRound.filter((x) => running.has(x));
        return json(200, extra.length ? { unload_required: true, model_id: extra, npu_required: need, npu_available: free } : { unload_required: false, model_id: [], npu_required: need, npu_available: free });
      }
      if (act[2] === 'stop') {
        running.delete(id);
        sw.onStop?.(id);
        return json(200, { ok: true });
      }
      if (sw.launch409 > 0) return sw.launch409--, json(409, { detail: 'cleanup_failed: must be retried' });
      if (sw.launchFails.has(id)) return json(500, { error: { message: 'NPU ran out of memory' } });
      pending.set(id, sw.loadReads);
      return json(200, { ok: true });
    }
    const dl = p.match(/^\/api\/v1\/models\/([^/]+\/[^/]+)\/(download|pause_download)$/);
    if (dl && req.method === 'POST') {
      const id = dl[1];
      const r = rows.get(id);
      if (dl[2] === 'pause_download') {
        if (r?.status === 'downloading') r.status = 'download_stop';
        return json(200, { ok: true });
      }
      if (sw.downloadFails) return json(500, { detail: 'could not start' });
      rows.set(id, { id, status: 'downloading', progress: r?.status === 'download_stop' ? Math.max(0, (r.progress ?? 0) - 1) : 0, size: sizeOf(id) });
      return json(200, { ok: true });
    }
    const del = p.match(/^\/api\/v1\/models\/([^/]+\/[^/]+)$/);
    if (del && req.method === 'DELETE') {
      if (sw.deleteFails) return json(500, { error: 'File is locked' });
      rows.delete(del[1]);
      sw.onDelete?.(del[1]);
      return sw.deleteLies ? json(500, { error: 'timed out' }) : json(200, { ok: true });
    }
    json(404, { detail: 'Not Found' });
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  return {
    url, key, sw, rows, running, pending, requests, catalog, install, load, advance,
    /** Calls that change something, as "POST /path". */
    changes: () => requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`),
    count: (part: string) => requests.filter((r) => r.path.includes(part)).length,
    close: () => (server.closeAllConnections(), server.close()),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const f = await startFakeTiiny({ port: Number(process.env.FAKE_TIINY_PORT) || 47390 });
  f.sw.perSecond = 2;
  f.sw.loadReads = 2;
  f.install('Qwen/Qwen3-30B-A3B');
  f.install('acme/tiny-chat', { need_update: true });
  f.install('Qwen/Qwen3-VL-8B');
  f.install('me/my-own-model', { display_name: 'My own model', type: 'Text Generation', npu_usage: 20 });
  f.load('Qwen/Qwen3-30B-A3B');
  process.stdout.write(`Fake Tiiny: ${f.url}   key: ${f.key}\n`);
}

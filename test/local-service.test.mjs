import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { WebSocket } from 'ws';

import { applyRankResult, createDefaultProfile, loadProfile, recordMatch, sanitizeNickname, saveProfile } from '../local/profile.mjs';
await import('../mock/proto.js');
const P = globalThis.__mj.proto;


test('local profile is written atomically and keeps settings and cumulative results', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-profile-'));
  try {
    const profile = createDefaultProfile();
    profile.settings.internalState[3] = true;
    const result = recordMatch(profile, {
      players: 4, matchLength: 'hanchan', scores: [31_000, 29_000, 22_000, 18_000],
      matchStats: { hands: 8, wins: 2, dealIns: 1, riichi: 3, calls: 2, tsumo: 1, ron: 1, winPoints: 12_000, winTurns: 19, maxRenchan: 2 },
    });
    await saveProfile(directory, profile);
    const loaded = await loadProfile(directory);
    assert.equal(result.placement, 1);
    assert.equal(result.coins, 100);
    assert.equal(result.rank.change, 300);
    assert.equal(loaded.coins, 1_000_099);
    assert.equal(loaded.stats.yonma.hanchanGames, 1);
    assert.equal(loaded.stats.yonma.placements[0], 1);
    assert.equal(loaded.stats.yonma.hands, 8);
    assert.equal(loaded.stats.yonma.wins, 2);
    assert.equal(loaded.stats.yonma.maxRenchan, 2);
    assert.equal(loaded.stats.yonma.byLength.hanchan.games, 1);
    assert.equal(loaded.stats.yonma.byLength.hanchan.hands, 8);
    assert.equal(loaded.stats.yonma.byLength.hanchan.placements[0], 1);
    assert.equal(loaded.settings.internalState[3], true);
    assert.equal(sanitizeNickname('  离线雀士  '), '离线雀士');
    assert.equal(sanitizeNickname(' \n '), null);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
test('a corrupted save keeps a backup and falls back to a new profile', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-corrupt-profile-'));
  try {
    await fs.writeFile(path.join(directory, 'profile.json'), '{broken', 'utf8');
    const profile = await loadProfile(directory);
    assert.equal(profile.nickname, 'player');
    const files = await fs.readdir(directory);
    assert.equal(files.includes('profile.json'), false);
    assert.equal(files.filter((name) => name.startsWith('profile.corrupt-')).length, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
test('old default-nickname saves migrate to player, and custom nicknames are kept', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-nickname-migrate-'));
  try {
    await fs.writeFile(path.join(directory, 'profile.json'), JSON.stringify({ nickname: '离线玩家' }), 'utf8');
    assert.equal((await loadProfile(directory)).nickname, 'player');
    await fs.writeFile(path.join(directory, 'profile.json'), JSON.stringify({ nickname: '阿明' }), 'utf8');
    assert.equal((await loadProfile(directory)).nickname, '阿明');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});



test('rank PT uses the resource table and correctly promotes and demotes ranks', () => {
  const profile = createDefaultProfile();
  profile.ranks.yonma = { level: 11, point: 390 };
  assert.deepEqual(applyRankResult(profile, { players: 4, matchLength: 'east', placement: 1 }), {
    oldLevel: 11, oldPoint: 390, level: 12, point: 400, change: 70, name: '2nd Dan',
  });
  profile.ranks.yonma = { level: 12, point: 5 };
  assert.deepEqual(applyRankResult(profile, { players: 4, matchLength: 'east', placement: 4 }), {
    oldLevel: 12, oldPoint: 5, level: 11, point: 200, change: -40, name: '1st Dan',
  });
  profile.ranks.sanma = { level: 20, point: 2_100 };
  assert.equal(applyRankResult(profile, { players: 3, matchLength: 'hanchan', placement: 3 }).change, -270);
});

// WHATWG Fetch "bad ports": Windows may hand these out for MJ_PORT=0, and fetch() then refuses them.
const FETCH_BLOCKED_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514,
  515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045,
  4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

async function startService(directory, env = {}) {
  for (;;) {
    const started = await startServiceOnce(directory, env);
    if (!FETCH_BLOCKED_PORTS.has(Number(new URL(started.url).port))) return started;
    started.child.kill('SIGTERM');
  }
}

async function startServiceOnce(directory, env) {
  const child = fork(new URL('../local/server.mjs', import.meta.url), {
    env: { ...process.env, MJ_PORT: '0', MJ_USERDATA_DIR: directory, ...env },
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('local service start timed out')), 10_000);
    child.once('error', reject);
    child.on('message', (message) => {
      if (message?.type !== 'ready') return;
      clearTimeout(timer);
      resolve(message.url);
    });
  });
  return { child, url };
}

async function stopService(child, directory) {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await fs.rm(directory, { recursive: true, force: true });
}

test('loopback service serves static files and WebSocket, and rejects a second active page', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-service-'));
  const { child, url } = await startService(directory);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  try {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Mahjong Dream/);

    const readme = await fs.readFile(new URL('../README.md', import.meta.url));
    const suffix = await fetch(`${url}README.md`, { headers: { Range: 'bytes=-12' } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), `bytes ${readme.length - 12}-${readme.length - 1}/${readme.length}`);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), readme.subarray(-12));
    const rangeHead = await fetch(`${url}README.md`, { method: 'HEAD', headers: { Range: 'bytes=0-9' } });
    assert.equal(rangeHead.status, 206);
    assert.equal(rangeHead.headers.get('content-length'), '10');
    assert.equal((await rangeHead.arrayBuffer()).byteLength, 0);
    assert.equal((await fetch(`${url}README.md`, { headers: { Range: 'bytes=-0' } })).status, 416);

    // The hash-pinned clock client is served as native Brotli WASM; the original Unity files keep loader-side decoding.
    const clockManifest = JSON.parse(await fs.readFile(new URL('../Build_intl/mj-h5.clock.json', import.meta.url), 'utf8'));
    const clockHead = await fetch(`${url}Build_intl/${clockManifest.codeFile}`, { method: 'HEAD' });
    assert.equal(clockHead.status, 200);
    assert.equal(clockHead.headers.get('content-encoding'), 'br');
    assert.equal(clockHead.headers.get('content-type'), 'application/wasm');
    const originalHead = await fetch(`${url}Build_intl/mj-h5.wasm.unityweb`, { method: 'HEAD' });
    assert.equal(originalHead.headers.get('content-encoding'), null);

    const first = new WebSocket(url.replace('http:', 'ws:') + 'ws');
    const initialClock = new Promise((resolve) => first.on('message', (data, isBinary) => {
      if (!isBinary) resolve(JSON.parse(data.toString()));
    }));
    await new Promise((resolve, reject) => {
      first.once('open', resolve);
      first.once('error', reject);
    });
    const reply = new Promise((resolve, reject) => {
      const onFrame = (data, isBinary) => {
        if (!isBinary) return;
        first.off('message', onFrame);
        resolve(new Uint8Array(data));
      };
      first.on('message', onFrame);
      first.once('error', reject);
    });
    first.send(P.W().v(2, 100141).v(11, 7).s(3, new Uint8Array(0)).bytes());
    assert.deepEqual(await initialClock, { mjClock: null }, 'host clock side-band is isolated from the Unity binary protocol');
    const responseFields = P.dict(await reply);
    assert.equal(responseFields[2], 100142);
    assert.equal(responseFields[11], 7);
    assert.ok(responseFields[3] instanceof Uint8Array && responseFields[3].length > 0);
    const burst = new Promise((resolve, reject) => {
      const received = new Set();
      const timer = setTimeout(() => { cleanup(); reject(new Error('profile query response timed out')); }, 5_000);
      const onClose = () => { cleanup(); reject(new Error('profile query closed the connection')); };
      const onMessage = (data) => {
        const fields = P.dict(new Uint8Array(data));
        if (fields[2] !== 100142 || fields[11] < 100 || fields[11] >= 120) return;
        received.add(fields[11]);
        if (received.size === 20) { cleanup(); resolve(); }
      };
      const cleanup = () => {
        clearTimeout(timer); first.off('close', onClose); first.off('message', onMessage);
      };
      first.on('close', onClose);
      first.on('message', onMessage);
    });
    const query = P.W().s(2, P.W().v(1, 39).bytes()).bytes();
    for (let i = 100; i < 120; i++) first.send(P.W().v(2, 100141).v(11, i).s(3, query).bytes());
    await burst;
    assert.equal(first.readyState, WebSocket.OPEN);
    const secondStatus = await new Promise((resolve) => {
      const second = new WebSocket(url.replace('http:', 'ws:') + 'ws');
      second.once('unexpected-response', (_request, response2) => resolve(response2.statusCode));
      second.once('error', () => resolve(0));
    });
    assert.equal(secondStatus, 409);
    const closeLogged = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.stdout.off('data', check); reject(new Error('connection close reason was not logged')); }, 5_000);
      const check = () => {
        if (!output.split('\n').slice(0, -1).some((line) => line.includes('WebSocket closed: ') && line.includes('"reason":"test-close"'))) return;
        clearTimeout(timer); child.stdout.off('data', check); resolve();
      };
      child.stdout.on('data', check);
    });
    first.close(1000, 'test-close');
    await closeLogged;
    const line = output.split('\n').find((line) => line.includes('WebSocket closed: '));
    const diagnostic = JSON.parse(line.slice(line.indexOf('{')));
    assert.equal(diagnostic.code, 1000);
    assert.equal(diagnostic.source, 'peer-or-transport');
    assert.deepEqual(diagnostic.recentRequests, Array(12).fill(100141));
  } finally {
    await stopService(child, directory);
  }
});

test('local diagnostics collect frontend errors, export and write them to disk directly, and reject cross-site and unbounded input', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-diagnostics-'));
  const logPath = path.join(directory, 'game.log');
  const { child, url } = await startService(directory, { MJ_LOG_FILE: logPath });
  child.stdout.resume(); child.stderr.resume();
  const post = (body, headers = { 'Content-Type': 'application/json' }) => fetch(url + 'api/diagnostics', {
    method: 'POST', headers, body: JSON.stringify(body)
  });
  try {
    assert.equal((await post({ lines: ['[frontend-error] timer-fixture', '[unhandledrejection] rejected-fixture'] })).status, 204);
    assert.equal((await post({ lines: ['secret'] }, { 'Content-Type': 'application/json', Origin: 'https://example.com' })).status, 403);
    assert.equal((await post({ lines: ['secret'] }, { 'Content-Type': 'text/plain' })).status, 403);
    assert.equal((await post({ lines: Array(101).fill('x') })).status, 400);
    assert.equal((await post({ lines: ['x'.repeat(2001)] })).status, 400);
    const exported = await (await fetch(url + 'api/diagnostics')).text();
    assert.match(exported, /\[frontend-error\] timer-fixture/);
    assert.match(exported, /\[unhandledrejection\] rejected-fixture/);
    assert.doesNotMatch(exported, /secret/);
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    const saved = await fs.readFile(logPath, 'utf8');
    assert.match(saved, /\d{4}-\d\d-\d\dT.*\[frontend\].*timer-fixture/);
    assert.match(saved, /rejected-fixture/);
  } finally {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('the local service declares the node host; the save-edit API writes to disk immediately and rejects cross-site or non-JSON requests', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-service-'));
  const { child, url } = await startService(directory);
  child.stdout.resume();
  const api = (body, headers = { 'Content-Type': 'application/json' }) =>
    fetch(`${url}api/profile`, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.match(await (await fetch(`${url}host-mode.js`)).text(), /__mjHostMode = 'node'/);
    assert.match(await fs.readFile(new URL('../host-mode.js', import.meta.url), 'utf8'), /__mjHostMode = 'browser'/);

    const state = await (await api({ action: 'state' })).json();
    assert.equal(state.ok, true);
    assert.equal(state.result.inMatch, false);
    const edited = await (await api({ action: 'edit', changes: { nickname: '雀士', ranks: { sanma: { level: 21, point: 8000 } }, items: { 60002: 123 } } })).json();
    assert.equal(edited.ok, true);
    assert.equal(edited.result.items.find((item) => item.id === 60002).count, 123);
    const saved = JSON.parse(await fs.readFile(path.join(directory, 'profile.json'), 'utf8'));
    assert.equal(saved.nickname, '雀士');
    assert.deepEqual(saved.ranks.sanma, { level: 21, point: 8000 });

    const rejected = await (await api({ action: 'edit', changes: { items: { 60002: -1 } } })).json();
    assert.equal(rejected.ok, false);
    assert.equal((await fetch(`${url}api/profile`)).status, 405);
    assert.equal((await api({ action: 'reset' }, { 'Content-Type': 'text/plain' })).status, 403);
    assert.equal((await api({ action: 'reset' }, { 'Content-Type': 'application/json', Origin: 'https://example.com' })).status, 403);
    const exported = await (await api({ action: 'export' })).json();
    assert.equal(exported.result.nickname, '雀士');
    assert.equal(typeof exported.result.lobbyData, 'string');
  } finally {
    await stopService(child, directory);
  }
});

test('a normal shutdown drains accepted game records, including those queued behind the last profile write', { timeout: 15_000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-shutdown-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  // Imports now wait for record durability. Put the next two (nonblocking)
  // live favourite writes behind the shutdown snapshot rather than making
  // shutdown depend on the import response that itself waits for shutdown.
  const hook = `
    import fs from 'node:fs/promises';
    import path from 'node:path';
    let release, closing = false, recordWrites = 0;
    const gate = new Promise(resolve => { release = resolve; });
    process.on('message', message => {
      if (message === 'stop') { closing = true; process.emit('SIGTERM'); }
    });
    const rename = fs.rename;
    fs.rename = async (src, dest) => {
      if (path.basename(path.dirname(dest)) === 'paipu' && ++recordWrites > 2) await gate;
      await rename(src, dest);
      if (closing && path.basename(dest) === 'profile.json') setImmediate(release);
    };
  `;
  const { child, url } = await startService(directory, {
    NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
    await exited;
  });
  const step = P.W().s(1, new Uint8Array()).v(101, 1001).v(102, 1).bytes();
  const record = Buffer.from(P.W().s(7, P.W().s(1, step).bytes()).bytes()).toString('base64');
  const paipu = [12, 13].map(id => ({ id, paipuId: 'record-' + id, record,
    summary: { gameType: 4001, subType: 1, roomType: 7, users: [{ seat: 0, uid: 1, rank: 1, score: 30000 }] } }));
  const response = await fetch(url + 'api/profile', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import', profile: { paipu } }) });
  assert.equal((await response.json()).ok, true);
  const ws = new WebSocket(url.replace('http:', 'ws:') + 'ws');
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  for (const { id, paipuId } of paipu) {
    const request = P.W().v(1, id).s(2, 'drain-' + id).s(3, paipuId).bytes();
    const reply = new Promise((resolve) => {
      function onMessage(data, binary) {
        if (!binary) return;
        const frame = P.dict(new Uint8Array(data));
        if (frame[11] !== id) return;
        ws.off('message', onMessage);
        resolve(frame);
      }
      ws.on('message', onMessage);
    });
    ws.send(P.W().v(2, 20803).v(11, id).s(3, request).bytes());
    const frame = await reply;
    assert.equal(frame[2], 20804);
    assert.equal(P.dict(frame[3])[1], 0);
    const before = JSON.parse(await fs.readFile(path.join(directory, 'paipu', id + '.json'), 'utf8'));
    assert.equal(before.collected, false);
  }
  child.send('stop');
  assert.equal(await exited, 0);
  for (const { id, paipuId, record } of paipu) {
    const saved = JSON.parse(await fs.readFile(path.join(directory, 'paipu', id + '.json'), 'utf8'));
    assert.equal(saved.paipuId, paipuId);
    assert.equal(saved.record, record);
    assert.equal(saved.collected, true);
    assert.equal(saved.collectName, 'drain-' + id);
  }
});

test('local service restricts the file surface', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-surface-'));
  const { child, url } = await startService(directory);
  t.after(() => stopService(child, directory));
  const status = async path => (await fetch(url + path, { method: 'HEAD' })).status;
  assert.equal(await status('game.html'), 200);
  assert.equal(await status('mock/empty.json'), 200);
  assert.equal(await status('package.json'), 404);
});

test('local service applies the same origin policy to game connections', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-origin-'));
  const { child, url } = await startService(directory);
  t.after(() => stopService(child, directory));
  const handshake = origin => new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace('http:', 'ws:') + 'ws', { origin });
    ws.once('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode); });
    ws.once('error', reject);
    ws.once('open', () => { ws.close(); resolve(101); });
  });
  assert.equal(await handshake('https://example.invalid'), 403);
  assert.equal(await handshake(new URL(url).origin), 101);
});

test('late close callback from the previous Node lease cannot suspend the replacement session', { timeout: 10_000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-lease-'));
  // Deliver the old close listener only after the new handoff. The sockets and Session are real.
  const hook = `
    import { WebSocketServer } from ${JSON.stringify(import.meta.resolve('ws'))};
    const emit = WebSocketServer.prototype.emit;
    let release;
    WebSocketServer.prototype.emit = function (event, ...args) {
      if (event !== 'connection') return emit.call(this, event, ...args);
      if (release) {
        const proto = globalThis.__mj.server.Session.prototype;
        const resume = proto.resume;
        proto.resume = function (socket) {
          resume.call(this, socket);
          release();
          process.send({ attached: this.socket === socket });
        };
        return emit.call(this, event, ...args);
      }
      const result = emit.call(this, event, ...args);
      const socket = args[0];
      const onClose = socket.listeners('close').at(-1);
      socket.off('close', onClose);
      socket.once('close', (...values) => {
        release = () => onClose(...values);
        process.send({ deferred: true });
      });
      return result;
    };
  `;
  const { child, url } = await startService(directory, {
    NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
  });
  t.after(() => stopService(child, directory));
  const connect = () => new Promise((resolve, reject) => {
    const socket = new WebSocket(url.replace('http:', 'ws:') + 'ws');
    socket.once('error', reject);
    socket.once('open', () => resolve(socket));
  });
  const deferred = new Promise(resolve => child.once('message', resolve));
  (await connect()).close();
  assert.equal((await deferred).deferred, true);
  const current = new Promise(resolve => child.once('message', resolve));
  const next = await connect();
  try { assert.equal((await current).attached, true); }
  finally { next.close(); }
});

test('a static stream read error after stat fails only the affected response', { timeout: 10_000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-read-'));
  const hook = `
    import fs from 'node:fs';
    import { Readable } from 'node:stream';
    const open = fs.createReadStream;
    fs.createReadStream = (file, options) => {
      if (!file.endsWith('README.md')) return open(file, options);
      return new Readable({ read() { this.destroy(new Error('injected read error')); } });
    };
  `;
  const { child, url } = await startService(directory, {
    NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM');
    await exited;
    await fs.rm(directory, { recursive: true, force: true });
  });
  for (const headers of [{}, { Range: 'bytes=0-9' }]) {
    await assert.rejects(async () => (await fetch(url + 'README.md', { headers })).arrayBuffer());
    assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
  }
});

test('the demo serves its injected page and browser backend, not unrelated repository files', async t => {
  const { serve } = await import('../tools/demo_settlement.mjs');
  const server = await serve(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = 'http://127.0.0.1:' + server.address().port;
  const page = await fetch(address + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /tools\/settlement-demo-page\.js/);
  for (const file of ['host-mode.js', 'mock/server.js', 'tools/settlement-demo-page.js', 'StreamingAssets/Bundles/versions.json']) {
    const asset = await fetch(address + '/' + file);
    assert.equal(asset.status, 200, file);
    await asset.arrayBuffer();
  }
  const other = await fetch(address + '/package.json');
  await other.arrayBuffer();
  assert.equal(other.status, 404);
});

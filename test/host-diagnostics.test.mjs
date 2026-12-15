import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../web-host.js', import.meta.url), 'utf8');
const PROFILE_KEY = 'mahjong-dream/profile';

function page(t, storage = new Map(), mode = 'node', search = '', setup) {
  t?.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  const listeners = new Map(), requests = [], downloads = [], alerts = [], notices = [];
  const host = { load: () => false, attach() {}, recoverMatch: async () => {}, snapshot: () => ({}), touch: () => false };
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Date, Promise, JSON, Error, Blob, URLSearchParams, setTimeout, clearTimeout,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    sessionStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key) },
    location: { search }, navigator: {}, alert: (message) => alerts.push(message),
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, click() { downloads.push(this.download); } }),
      body: { appendChild: (node) => notices.push(node.textContent) },
      head: { appendChild: (script) => script.onload() }
    },
    __mjHostMode: mode,
    __mj: { server: { quiet() {}, FakeWebSocket: function () {} },
      host: { normalizeProfile: (saved) => saved, createProfileHost: () => host, createPaipuStore: () => ({}) } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, text: async () => context.serverDiagnosticText || '[clock] server-fixture\n' };
    },
    addEventListener: (name, callback) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
  });
  context.window = context;
  context.__mj.server.FakeWebSocket.prototype.send = () => {};
  setup?.(context, host);
  vm.runInContext(source, context, { filename: 'web-host.js' });
  return { context, requests, downloads, storage, host, alerts, notices,
    emit: (name, event) => listeners.get(name)?.forEach((callback) => callback(event)) };
}

test('frontend errors enter the local log batch; the export includes server and page logs without expanding arbitrary objects', async (t) => {
  const { context, emit, requests, downloads, storage } = page(t);
  await context.__mjHost.ready;
  emit('error', { message: 'clock-fixture', filename: 'game.js', lineno: 17, error: new Error('clock-fixture') });
  emit('unhandledrejection', { reason: new Error('rejection-fixture') });
  context.console.log('[clock-bridge] safe-fixture', { fullSave: 'must-not-serialize' });
  t.mock.timers.tick(500);
  await Promise.resolve();
  const posted = JSON.parse(requests.find((request) => request.options?.method === 'POST').options.body);
  assert.equal(posted.lines.length, 3);
  assert.match(posted.lines.join('\n'), /frontend-error.*clock-fixture/);
  assert.match(posted.lines.join('\n'), /unhandledrejection.*rejection-fixture/);
  assert.doesNotMatch(posted.lines.join('\n'), /must-not-serialize/);
  assert.equal(JSON.parse(storage.get('mahjong-dream/diagnostics')).length, 3);
  const text = await context.__mjHost.downloadLogs();
  assert.match(text, /server-fixture/);
  assert.match(text, /clock-fixture/);
  assert.match(downloads[0], /^mahjong-diagnostics-\d+\.log$/);
});

test('by default, ordinary Unity/SDK output is not written, while key-path entries and unknown warnings and errors are still kept', async (t) => {
  const { context, emit, requests } = page(t);
  await context.__mjHost.ready;
  for (let i = 0; i < 100; i++) {
    context.console.log('Unloading unused assets ' + i);
    context.console.log('[PhysX] Initialized dispatcher');
    context.console.warn('warning: 2 FS.syncfs operations in flight at once, probably just doing extra work');
  }
  context.console.log('[clock-bridge] ready-fixture');
  context.console.warn('unknown-warning-fixture');
  context.console.error('unknown-error-fixture');
  emit('pagehide', {});
  const posted = JSON.parse(requests.find((request) => request.options?.method === 'POST').options.body);
  assert.equal(posted.lines.length, 3);
  assert.match(posted.lines.join('\n'), /ready-fixture/);
  assert.match(posted.lines.join('\n'), /unknown-warning-fixture/);
  assert.match(posted.lines.join('\n'), /unknown-error-fixture/);
  assert.doesNotMatch(context.__mjHost.diagnosticText(), /Unloading|PhysX|FS.syncfs/);
});

test('particle missing-mesh warnings keep only the first occurrence per mesh and do not flood recovery logs; unknown warnings and errors are not deduplicated', async (t) => {
  const { context } = page(t);
  await context.__mjHost.ready;
  const warning = (mesh, n) => 'No mesh data available for mesh ' + mesh + ' on particle system Particle System (' + n + '). Make sure Read/Write Enabled is set in the importer to work on the particle system renderer';
  for (let i = 0; i < 100; i++) context.console.warn(warning('Cylinder002', i));
  context.console.warn(warning('differentMesh', 1));
  for (let i = 0; i < 3; i++) { context.console.warn('unknown warning'); context.console.error(warning('Cylinder002', 0)); }
  const text = context.__mjHost.diagnosticText();
  assert.equal(text.split('[warn]').length - 1, 5);
  assert.equal(text.split('[error]').length - 1, 3);
  assert.match(text, /Cylinder002/);
  assert.match(text, /differentMesh/);
});

test('the Node export does not re-append page records already written to disk, while errors not yet uploaded can still be exported', async (t) => {
  const { context, requests } = page(t);
  await context.__mjHost.ready;
  context.console.log('[clock-bridge] uploaded-fixture');
  t.mock.timers.tick(500);
  const posted = JSON.parse(requests.find((request) => request.options?.method === 'POST').options.body);
  context.serverDiagnosticText = '[frontend] ' + JSON.stringify(posted.lines[0]);
  context.console.error('not-yet-uploaded-fixture');
  const text = await context.__mjHost.downloadLogs();
  assert.equal(text.split('uploaded-fixture').length - 1, 2, 'each appears once: the uploaded and the not-yet-uploaded entry');
  assert.equal(text.split('[clock-bridge]').length - 1, 1, 'page lines already written to disk are not copied again');
  assert.match(text, /not-yet-uploaded-fixture/);
});

test('mjDebug=1 keeps ordinary engine output and performance hints for on-demand troubleshooting', async (t) => {
  const { context } = page(t, new Map(), 'browser', '?mjDebug=1');
  await context.__mjHost.ready;
  context.console.log('Unloading debug-fixture');
  context.console.warn('warning: 2 FS.syncfs operations in flight at once, probably just doing extra work');
  assert.match(context.__mjHost.diagnosticText(), /Unloading debug-fixture/);
  assert.match(context.__mjHost.diagnosticText(), /FS.syncfs/);
});

test('the static host restores logs for this tab; the ring buffer is bounded and exported only locally', async (t) => {
  const storage = new Map([['mahjong-dream/diagnostics', JSON.stringify(['previous-page-fixture'])]]);
  const { context, requests, downloads, emit } = page(t, storage, 'browser');
  await context.__mjHost.ready;
  assert.match(context.__mjHost.diagnosticText(), /previous-page-fixture/);
  for (let i = 0; i < 5100; i++) context.console.log('[clock-bridge] line-' + i);
  emit('pagehide', {});
  assert.equal(context.__mjHost.diagnosticText().split('\n').length, 5000);
  assert.equal(JSON.parse(storage.get('mahjong-dream/diagnostics')).length, 1000);
  assert.equal(requests.length, 0);
  const text = await context.__mjHost.downloadLogs();
  assert.match(text, /host=browser/);
  assert.match(text, /line-5099/);
  assert.equal(downloads.length, 1);
});

const LEGACY_KEY = 'mahjong-dream-snapshot/profile';
const blocked = (name) => { throw new DOMException('fixture storage failure', name); };

for (const failure of ['getter denied', 'read denied', 'quota on first write', 'quota on legacy migration', 'quota on corrupt backup']) {
  test(`the static host remains playable and warns once when storage fails: ${failure}`, async (t) => {
    const storage = new Map();
    if (failure === 'quota on legacy migration') storage.set(LEGACY_KEY, '{"nickname":"old"}');
    if (failure === 'quota on corrupt backup') storage.set(PROFILE_KEY, '{not json');
    const before = new Map(storage);
    let loaded, messages = 0, writeAttempts = 0;
    const app = page(t, storage, 'browser', '', (context, host) => {
      if (failure === 'getter denied') Object.defineProperty(context, 'localStorage', { get: () => blocked('SecurityError') });
      else if (failure === 'read denied') context.localStorage.getItem = () => blocked('SecurityError');
      else context.localStorage.setItem = () => { writeAttempts++; blocked('QuotaExceededError'); };
      context.__mj.host.createProfileHost = (_server, profile, { persist }) => {
        loaded = profile;
        host.handle = async ({ action }) => action === 'export' ? host.snapshot() : persist(true);
        return host;
      };
      host.load = () => true;
      host.snapshot = () => ({ messages });
      host.touch = () => true;
      context.__mj.server.FakeWebSocket.prototype.send = () => { messages++; };
    });
    await app.context.__mjHost.ready;
    assert.equal(loaded?.nickname ?? null, failure === 'quota on legacy migration' ? 'old' : null);
    assert.deepEqual(app.alerts, [], 'the startup error dialog must not be shown');
    assert.equal(app.notices.length, 1);
    assert.match(app.notices[0], /progress will not be saved/i);
    app.context.__mj.server.FakeWebSocket.prototype.send();
    t.mock.timers.tick(300);
    app.emit('pagehide', {});
    assert.equal((await app.context.__mjHost.request({ action: 'export' })).messages, 1);
    await assert.rejects(app.context.__mjHost.request({ action: 'edit' }), /progress will not be saved/i);
    assert.equal(app.notices.length, 1);
    assert.equal(writeAttempts, failure.startsWith('quota') ? 1 : 0);
    const saves = new Map([...storage].filter(([key]) => key.startsWith(PROFILE_KEY) || key === LEGACY_KEY));
    assert.deepEqual(saves, before, 'temporary play cannot replace any existing save');
  });
}

test('an empty current save slot can still migrate a valid legacy save', async (t) => {
  const saved = '{"nickname":"legacy"}';
  const app = page(t, new Map([[PROFILE_KEY, ''], [LEGACY_KEY, saved]]), 'browser');
  await app.context.__mjHost.ready;
  assert.equal(app.storage.get(PROFILE_KEY), saved);
  assert.equal(app.storage.has(LEGACY_KEY), false);
  assert.deepEqual(app.notices, []);
});

test('the static host warns if its save stops working after it has loaded an existing profile', async (t) => {
  const saved = '{"nickname":"old"}';
  const app = page(t, new Map([[PROFILE_KEY, saved]]), 'browser');
  await app.context.__mjHost.ready;
  assert.deepEqual(app.notices, []);
  app.host.snapshot = () => ({ nickname: 'new' });
  app.context.localStorage.setItem = () => blocked('QuotaExceededError');
  app.context.__mj.server.FakeWebSocket.prototype.send();
  t.mock.timers.tick(300);
  assert.match(app.notices[0], /progress will not be saved/i);
  assert.equal(app.storage.get(PROFILE_KEY), saved);
});

test('leaving a static-host match saves the current clock even if no write is queued', async (t) => {
  const { context, emit, storage, host } = page(t, new Map(), 'browser');
  await context.__mjHost.ready;
  let lastSeen;
  host.touch = () => { lastSeen = context.Date.now(); return true; };
  host.snapshot = () => ({ activeMatch: { lastSeen, clock: { elapsedMs: 9284 } } });
  emit('pagehide', {});
  assert.deepEqual(JSON.parse(storage.get(PROFILE_KEY)), { activeMatch: { lastSeen: 100_000, clock: { elapsedMs: 9284 } } });
});

test('a stale static-host tab cannot resurrect a match already finished in another tab', async (t) => {
  const storage = new Map([[PROFILE_KEY, JSON.stringify({ activeMatch: { clock: { elapsedMs: 8000 } } })]]);
  const oldTab = page(t, storage, 'browser');
  const newTab = page(null, storage, 'browser');
  await Promise.all([oldTab.context.__mjHost.ready, newTab.context.__mjHost.ready]);
  oldTab.host.touch = () => true;
  oldTab.host.snapshot = () => ({ activeMatch: { clock: { elapsedMs: 10000 } } });
  newTab.host.snapshot = () => ({ activeMatch: null });
  const send = (tab) => tab.context.__mj.server.FakeWebSocket.prototype.send();
  send(newTab);
  newTab.emit('pagehide', {});
  assert.deepEqual(JSON.parse(storage.get(PROFILE_KEY)), { activeMatch: null });
  oldTab.emit('pagehide', {});
  assert.deepEqual(JSON.parse(storage.get(PROFILE_KEY)), { activeMatch: null });
  assert.equal(oldTab.notices.length, 1);
  assert.match(oldTab.notices[0], /another tab.*reload/i);
  send(oldTab);
  t.mock.timers.tick(300);
  assert.deepEqual(JSON.parse(storage.get(PROFILE_KEY)), { activeMatch: null });
  assert.equal(oldTab.notices.length, 1);
  assert.deepEqual(newTab.notices, []);
  newTab.host.snapshot = () => ({ activeMatch: null, nickname: 'new' });
  send(newTab);
  t.mock.timers.tick(300);
  assert.deepEqual(JSON.parse(storage.get(PROFILE_KEY)), { activeMatch: null, nickname: 'new' });
});

test('the static host boots without records when IndexedDB open is blocked, and closes a late connection', async (t) => {
  const request = {};
  let reads = 0, closed = 0, ready = false;
  const app = page(t, new Map(), 'browser', '', (context) => {
    context.indexedDB = { open: () => request };
  });
  app.context.__mjHost.ready.then(() => { ready = true; });
  await new Promise(setImmediate);
  request.onblocked?.();
  await new Promise(setImmediate);
  assert.equal(ready, true, 'a blocked record database must not block the entire game');
  assert.match(app.context.__mjHost.diagnosticText(), /Game records are unavailable/);

  request.result = {
    close() { closed++; },
    transaction() { reads++; throw new Error('must not use abandoned connection'); },
  };
  request.onsuccess();
  await new Promise(setImmediate);
  assert.equal(reads, 0);
  assert.equal(closed, 1);
});

test('exported browser diagnostics expand host placeholders without serializing object contents', async (t) => {
  const { context } = page(t, new Map(), 'browser');
  await context.__mjHost.ready;
  context.console.log('[mock] DT39 (%s): key=%s %s (v%d) %%', 'startup', 2, 'weekly', 21520);
  context.console.warn('fixture %s %s', { save: 'private' });
  context.console.log('[mock] plain %s');
  const text = context.__mjHost.diagnosticText();
  assert.match(text, /DT39 \(startup\): key=2 weekly \(v21520\) %/);
  assert.match(text, /fixture \[object Object\] %s/);
  assert.match(text, /plain %s/);
  assert.doesNotMatch(text, /private/);
});

test('continuous client traffic does not postpone the browser match checkpoint indefinitely', async (t) => {
  const storage = new Map([[PROFILE_KEY, JSON.stringify({ activeMatch: { decisions: 0 } })]]);
  const app = page(t, storage, 'browser');
  await app.context.__mjHost.ready;
  let decisions = 0;
  app.host.snapshot = () => ({ activeMatch: { decisions } });
  const send = () => app.context.__mj.server.FakeWebSocket.prototype.send();
  for (let i = 0; i < 50; i++) {
    if (i % 5 === 0) decisions++; // A new checkpoint followed by ordinary nonmutating requests.
    send();
    t.mock.timers.tick(100);
  }
  // Do not trigger pagehide or allow an idle window: a killed page loses pending timers.
  assert.equal(JSON.parse(storage.get(PROFILE_KEY)).activeMatch.decisions, decisions);
});

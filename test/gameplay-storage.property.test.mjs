import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { property } from './helpers/gameplay-property.mjs';

const bridgeSource = await fs.readFile(new URL('../clock-bridge.js', import.meta.url), 'utf8');
function clockPage() {
  let now = 0;
  let visibility;
  const context = vm.createContext({
    __mjHostMode: 'node',
    performance: { now: () => now },
    document: { hidden: false, addEventListener(_name, callback) { visibility = callback; } },
    console: { log() {} },
  });
  context.window = context;
  vm.runInContext(bridgeSource, context);
  return {
    clock: context.__mjClock,
    advance(ms) { now += ms; },
    background() { context.document.hidden = true; visibility(); },
  };
}

test('clock state from a prior Node socket cannot send a ready message on its replacement', async () => {
  await property({
    seed: 0xc10c2026,
    samples: 100,
    generate: (r) => ({ id: 1 + Math.floor(r() * 1000), baseMs: Math.floor(r() * 8001), extraMs: Math.floor(r() * 20001),
      elapsed: Math.floor(r() * 40000), closedFirst: r() < 0.5, running: r() < 0.5 }),
    check: ({ id, baseMs, extraMs, elapsed, closedFirst, running }) => {
      const page = clockPage();
      const sent = [];
      const first = { readyState: 1, send() {} };
      const next = { readyState: 1, send: (message) => sent.push(JSON.parse(message)) };
      page.clock.connect(first);
      page.clock.accept({ id, baseMs, extraMs, running });
      page.advance(elapsed);
      if (closedFirst) page.clock.disconnect(first);
      page.clock.connect(next);
      page.clock.disconnect(first); // A stale close must not detach the replacement.
      page.background();
      assert.deepEqual(sent, []);
      page.clock.accept({ id, baseMs, extraMs, running: false });
      assert.deepEqual(sent, [{ mjClockReady: id }]);
      page.background();
      assert.deepEqual(sent, [{ mjClockReady: id }]);
    },
  });
});

test('projected time consumes base then reserve and never charges frozen time', async () => {
  await property({
    seed: 0xc10cab1e, samples: 100,
    generate: (r) => ({
      baseMs: Math.floor(r() * 8001), extraMs: Math.floor(r() * 20001),
      elapsed: Math.floor(r() * 40001), paused: Math.floor(r() * 120001),
    }),
    check: ({ baseMs, extraMs, elapsed, paused }) => {
      const page = clockPage();
      page.clock.accept({ id: 1, baseMs, extraMs, running: true });
      page.advance(elapsed);
      const base = Math.max(0, baseMs - elapsed);
      const extra = Math.max(0, extraMs - Math.max(0, elapsed - baseMs));
      assert.equal(page.clock.current().baseMs, base);
      assert.equal(page.clock.current().extraMs, extra);
      page.clock.freeze();
      page.advance(paused);
      assert.equal(page.clock.current().baseMs, base);
      assert.equal(page.clock.current().extraMs, extra);
      assert.equal(page.clock.current().running, false);
    },
  });
});

const hostSource = await fs.readFile(new URL('../web-host.js', import.meta.url), 'utf8');
function savePage(shared) {
  let next;
  const events = new Map();
  const noop = () => {};
  const context = vm.createContext({
    location: { search: '' }, URLSearchParams, navigator: {},
    console: { log: noop, warn: noop, error: noop },
    setTimeout: () => 1, clearTimeout: noop,
    localStorage: { getItem: (key) => shared.get(key) ?? null, setItem: (key, value) => shared.set(key, value), removeItem: (key) => shared.delete(key) },
    sessionStorage: { getItem: () => null, setItem: noop },
    addEventListener: (name, callback) => events.set(name, [...(events.get(name) || []), callback]),
    document: { head: { appendChild: (script) => script.onload() }, body: { appendChild: noop },
      createElement: () => ({ style: {}, setAttribute: noop }) },
    __mj: { server: { quiet: noop, FakeWebSocket: function () {} }, host: {
      createPaipuStore: () => ({}), normalizeProfile: (value) => value,
      createProfileHost: () => ({ load: () => false, recoverMatch: async () => {}, touch: () => true, snapshot: () => next }),
    } },
  });
  context.__mj.server.FakeWebSocket.prototype.send = noop;
  context.window = context;
  vm.runInContext(hostSource, context);
  return {
    ready: context.__mjHost.ready,
    leave(state) { next = state; for (const callback of events.get('pagehide') || []) callback(); },
  };
}

test('the older tab cannot resurrect a finished match after any number of staggered close events', async () => {
  await property({
    seed: 0xba6d2026, samples: 100,
    generate: (r) => ({ id: Math.floor(r() * 10000), attempts: 1 + Math.floor(r() * 8) }),
    check: async ({ id, attempts }) => {
      const key = 'mahjong-dream/profile';
      const old = { activeMatch: { id } };
      const next = { activeMatch: null, played: id + 1 };
      const shared = new Map([[key, JSON.stringify(old)]]);
      const stale = savePage(shared);
      const fresh = savePage(shared);
      await Promise.all([stale.ready, fresh.ready]);
      fresh.leave(next);
      for (let i = 0; i < attempts; i++) stale.leave(old);
      assert.deepEqual(JSON.parse(shared.get(key)), next);
    },
  });
});

test('both host transports gate recovery on the correct batch, native idle and two foreground paints', async () => {
  await property({
    seed: 0x5a7c2026, samples: 100,
    generate: (r) => ({ counter: 2 + Math.floor(r() * 50000), noise: Math.floor(r() * 12) }),
    check: async ({ counter, noise }) => {
      for (const mode of ['browser', 'node']) {
        const { createHash, webcrypto } = await import('node:crypto');
        const binary = new Uint8Array([0]);
        const wasmHash = createHash('sha256').update(binary).digest('hex');
        const paints = [];
        const context = vm.createContext({
          __mjHostMode: mode, __mjHost: { humanClock: () => null },
          performance: { now: () => 0 }, crypto: webcrypto,
          document: { hidden: false, addEventListener() {} }, console: { log() {}, error() {} },
          requestAnimationFrame: (callback) => paints.push(callback),
          WebAssembly: { instantiate: async () => ({}) },
          fetch: async () => ({ ok: true, json: async () => ({
            v: 3, sourceHash: '730effb3ff74fb93975c29e48249f29c43d32b9c65d55805a03f765de260cab9',
            wasmHash, codeFile: 'mj-h5.clock-' + wasmHash.slice(0, 16) + '.wasm.unityweb',
          }) }),
        });
        context.window = context;
        vm.runInContext(bridgeSource, context);
        const config = {}, imports = {};
        await context.__mjClock.configure(config);
        await new Promise((resolve, reject) => config.instantiateWasm.call({ wasmBinary: binary, abortHandler: reject }, imports, resolve));
        const sent = [];
        const socket = { readyState: 1, send: (value) => sent.push(JSON.parse(value)) };
        const sync = (phase, id = 'new', n = counter) => context.__mjClock.synchronize({ phase, id, counter: n }, socket);
        const paint = () => { for (const callback of paints.splice(0)) callback(); };
        context.__mjClock.connect(socket);
        sync('start'); sync('end', 'old');
        for (let i = 0; i < noise; i++) {
          imports.mj.sync(1, counter - 1); imports.mj.sync(2, 1);
          paint(); paint();
        }
        sync('end');
        paint(); paint();
        assert.deepEqual(sent, []);
        imports.mj.sync(1, counter); paint(); paint();
        assert.deepEqual(sent, []);
        imports.mj.sync(2, 1); paint();
        assert.deepEqual(sent, []);
        paint(); paint();
        assert.deepEqual(sent, [{ mjSyncAck: { id: 'new', counter } }]);
      }
    },
  });
});

test('legacy record snapshots round trip replay byte identity and collection metadata', async () => {
  const { createPaipuStore } = await import('../mockjs/paipu.mjs');
  await property({
    seed: 0x5a7e2026, samples: 100,
    generate: (r) => ({ id: 1000 + Math.floor(r() * 50000), collected: r() < 0.5,
      bytes: Array.from({ length: 1 + Math.floor(r() * 64) }, () => Math.floor(r() * 256)) }),
    check: ({ id, collected, bytes }) => {
      const summary = { gameType: 4001, subType: 0, roomType: 7, users: [{ seat: 0, uid: 1, rank: 1, score: 30000 }] };
      const store = createPaipuStore({ entries: [{ id, paipuId: 'legacy', summary, collected,
        collectName: collected ? '收藏' : '', record: Buffer.from(bytes).toString('base64') }] });
      const exported = store.exportAll();
      const recovered = createPaipuStore({ entries: JSON.parse(JSON.stringify(exported)) }).get('legacy');
      assert.deepEqual([...recovered.record], bytes);
      assert.equal(recovered.id, id);
      assert.equal(recovered.collected, collected);
      assert.equal(recovered.collectName, collected ? '收藏' : '');
    },
  });
});

test('storage binary encoding remains byte-exact across chunk boundaries and views', async () => {
  const { base64ToBytes, bytesToBase64 } = await import('../mockjs/profile_host.mjs');
  const lengths = [0, 1, 2, 32767, 32768, 32769, 65537];
  await property({
    seed: 0x57ace026, samples: 28,
    generate: (r, i) => ({ length: lengths[i % lengths.length], offset: Math.floor(r() * 8), fill: Math.floor(r() * 256) }),
    check: ({ length, offset, fill }) => {
      const source = Uint8Array.from({ length: length + offset + 3 }, (_, i) => (fill + i * 37) & 255);
      const view = source.subarray(offset, offset + length);
      const encoded = bytesToBase64(view);
      assert.equal(encoded, Buffer.from(view).toString('base64'));
      assert.deepEqual(base64ToBytes(encoded), view);
    },
  });
  assert.deepEqual(base64ToBytes(' YQ \n'), Uint8Array.of(97), 'retain existing unpadded/whitespace handling');
  assert.throws(() => base64ToBytes('!'), { name: 'InvalidCharacterError' });
});

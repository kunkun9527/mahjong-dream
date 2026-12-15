import test from 'node:test';
import assert from 'node:assert/strict';
import { property } from './helpers/gameplay-property.mjs';

globalThis.__mj = {};
await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mock/server.js');
const { proto: P, server: mock } = globalThis.__mj;
mock.quiet(true);
const empty = new Uint8Array();
const request = (id, seq = 1, payload = empty) => P.W().v(2, id).v(11, seq).s(3, payload).bytes();
const int = (r, max) => Math.floor(r() * max);
const ws = () => ({
  readyState: 1, frames: [], controls: [], closes: 0,
  _deliver(value) { this.frames.push(P.dict(value)); },
  _sync(value) { this.controls.push(value); },
  close() { this.closes++; },
});
function live(session) {
  const engine = { setHumanPresent(value) { this.humanPresent = value; } };
  session.tableId = 1;
  session.table = { sanma: true, self: { uid: 1, nick: 'A', head: 0, frame: 0, title: 0, bang: 0, warrior: 0, skin: 0 },
    robots: [], logId: 'log', gameId: 'match' };
  session.riichi = { engine, matchOver: false, stop() {}, handleClient() {} };
  return engine;
}

test('property: leaving a live table retires old synchronization and running timers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x712c3e, samples: 64,
    generate: r => ({ age: int(r, 9999), exit: r() < 0.5 ? 20025 : 20102, started: r() < 0.5 }),
    shrink: sample => sample.age > 0 ? [{ ...sample, age: 0 }] : [],
    check({ age, exit, started }) {
      const s = mock.createSession(), current = ws();
      try {
        live(s); s.resume(current);
        t.mock.timers.tick(age);
        if (started) s.beginClientSync(false);
        mock.dispatch(s, request(exit));
        t.mock.timers.tick(31_000);
        assert.equal(current.closes, 0);
        assert.equal(s._clientSync, null);
        assert.equal(s._needsResync, false);
      } finally { s.destroy(); }
    },
  });
});

test('property: deferred restore replies belong to both the original connection and table generation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x93e4dd, samples: 72,
    generate: r => ({ seq: int(r, 50000) + 1, transition: int(r, 3) }),
    shrink: sample => sample.seq > 1 ? [{ ...sample, seq: 1 }] : [],
    async check({ seq, transition }) {
      const s = mock.createSession(), first = ws(), latest = transition === 1 ? ws() : first;
      try {
        s.resume(first);
        let finish;
        s.restoring = new Promise(resolve => { finish = resolve; });
        assert.deepEqual(mock.dispatch(s, request(20162, seq)), []);
        if (transition === 1) { first.readyState = 3; s.suspend(); s.resume(latest); }
        else if (transition === 2) mock.dispatch(s, request(20025));
        finish();
        await Promise.resolve();
        t.mock.timers.tick(1);
        assert.deepEqual(latest.frames.map(frame => [frame[2], frame[11]]), transition ? [] : [[20163, seq]]);
      } finally { s.destroy(); }
    },
  });
});

test('property: asynchronous sends drop stale socket frames without taking replacement sequence numbers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x7920be, samples: 64,
    generate: r => ({ oldCount: int(r, 8), newCount: int(r, 8), moves: int(r, 5) + 1 }),
    shrink: s => s.moves > 1 ? [{ ...s, moves: 1 }] : [],
    check({ oldCount, newCount, moves }) {
      const s = mock.createSession(), old = [];
      try {
        for (let i = 0; i < moves; i++) {
          const socket = ws(); old.push(socket); s.resume(socket);
          for (let j = 0; j < oldCount; j++) s.push(20018, empty, 1, null, null);
          socket.readyState = 3; s.suspend();
        }
        const latest = ws(); s.resume(latest);
        for (let i = 0; i < newCount; i++) s.push(20018, empty, 1, null, i + 1);
        t.mock.timers.tick(1);
        assert.ok(old.every(socket => socket.frames.length === 0));
        assert.deepEqual(latest.frames.map(f => [f[27], f[11]]), Array.from({ length: newCount }, (v, i) => [i + 1, i + 1]));
      } finally { s.destroy(); }
    },
  });
});

const events = socket => socket.frames.filter(frame => frame[2] === 20018).map(frame => P.get(frame[3], 1));
const advance = (t, steps) => { for (let i = 0; i < steps; i++) t.mock.timers.tick(1); };

test('property: replacement hand replay begins at index zero before its ACK can release the clock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x0192ec, samples: 64,
    generate: r => ({ older: int(r, 12) + 7, newer: int(r, 14) + 1 }),
    shrink: value => value.older !== 7 || value.newer !== 1 ? [{ older: 7, newer: 1 }] : [],
    check({ older, newer }) {
      const s = mock.createSession(), current = ws();
      const oldEvents = [1003, ...Array.from({ length: older - 1 }, (v, i) => 1010 + i)];
      const newEvents = [1003, ...Array.from({ length: newer - 1 }, (v, i) => 1040 + i)];
      const pairs = list => list.map(ev => [ev, empty]);
      try {
        const engine = live(s);
        s._tableClientId = 'same-page';
        s.handFrames = pairs(oldEvents);
        s.resume(current); s.clientControl({ mjClientId: 'same-page' }, current);
        mock.dispatch(s, request(20162));
        t.mock.timers.tick(150);
        s.handFrames = [[1001, empty], ...pairs(newEvents)];
        advance(t, 40);
        const first = current.controls.find(c => c.phase === 'end');
        assert.ok(first);
        assert.equal(s.ackClientSync(first, current), false);
        assert.equal(engine.humanPresent, false);
        advance(t, 40);
        const last = current.controls.filter(c => c.phase === 'end').at(-1);
        assert.notEqual(first.id, last.id);
        assert.deepEqual(events(current), [...oldEvents, ...newEvents]);
        assert.equal(s.ackClientSync(last, current), true);
        assert.equal(engine.humanPresent, true);
      } finally { s.destroy(); }
    },
  });
});

test('a delayed Prepare cannot launch cold-page replay before table entry or run the replay twice', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = mock.createSession(), current = ws();
  t.after(() => s.destroy());
  const engine = live(s);
  s.handFrames = [[1001, empty], [1003, empty], [1010, empty]];
  s.resume(current);
  s.clientControl({ mjClientId: 'fresh-page' }, current);
  mock.dispatch(s, request(20162));
  const prepare = seq => mock.dispatch(s, request(20018, seq, P.W().v(1, 1).bytes()));
  prepare(2);
  advance(t, 10);
  assert.deepEqual(events(current), [], 'no old gameplay before this page receives TableInfo');
  t.mock.timers.tick(150);
  advance(t, 5);
  assert.ok(current.frames.some(frame => frame[2] === 20408));
  assert.deepEqual(events(current), [1001]);
  prepare(3);
  advance(t, 20);
  assert.deepEqual(events(current), [1001, 1003, 1010]);
  const ends = current.controls.filter(c => c.phase === 'end');
  assert.equal(ends.length, 1);
  assert.equal(engine.humanPresent, false);
  assert.equal(s.ackClientSync(ends[0], current), true);
});

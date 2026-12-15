import test from 'node:test';
import assert from 'node:assert/strict';
import { property } from './helpers/gameplay-property.mjs';

import { buildRiichiReloadScene } from '../mockjs/riichi_reload.mjs';
import { encodeMsg } from '../mockjs/pb.mjs';
globalThis.__mj = {};
await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mockjs/browser_entry.mjs');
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

test('property: a delayed Prepare cannot launch cold-page replay before table entry or run the replay twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({
    seed: 0x204080, samples: 48,
    generate: random => ({ delay: int(random, 149) }),
    check({ delay }) {
      const s = mock.createSession(), current = ws();
      try {
        const engine = live(s);
        s.handFrames = [[1001, empty], [1003, empty], [1010, empty]];
        s.resume(current);
        s.clientControl({ mjClientId: 'fresh-page' }, current);
        mock.dispatch(s, request(20162));
        const prepare = seq => mock.dispatch(s, request(20018, seq, P.W().v(1, 1).bytes()));
        advance(t, delay);
        prepare(2);
        advance(t, 1);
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
      } finally { s.destroy(); }
    },
  });
});

test('property: a stale lobby close cannot evict the parked table (including pre-open lobby sockets)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x6b5c5d, samples: 64,
    generate: r => ({ count: int(r, 4) + 1, preOpen: r() < 0.5, lobbyFirst: r() < 0.5 }),
    shrink: s => s.count > 1 ? [{ ...s, count: 1 }] : [],
    check({ count, preOpen, lobbyFirst }) {
      const playing = new mock.FakeWebSocket('ws://local/ws');
      t.mock.timers.tick(1);
      const s = playing._session;
      const lobbies = Array.from({ length: count }, () => new mock.FakeWebSocket('ws://local/ws'));
      try {
        live(s);
        if (!preOpen) t.mock.timers.tick(1);
        if (!lobbyFirst) playing.close();
        lobbies.forEach(lobby => lobby.close());
        if (lobbyFirst) playing.close();
        advance(t, 3);
        const resumed = new mock.FakeWebSocket('ws://local/ws');
        assert.equal(resumed._session, s);
        t.mock.timers.tick(1);
      } finally {
        s.destroy();
        lobbies.forEach(lobby => lobby._session.destroy());
      }
    },
  });
});

test('property: each multi-frame virtual reply stops as soon as its callback leaves the socket', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0xacb1c1, samples: 64,
    generate: r => ({ seq: int(r, 5000) + 1, enter: r() < 0.5, closeAt: int(r, 3) + 1 }),
    shrink: s => s.seq > 1 ? [{ ...s, seq: 1 }] : [],
    check({ seq, enter, closeAt }) {
      const socket = new mock.FakeWebSocket('ws://local/ws');
      const seen = [];
      socket.binaryType = 'arraybuffer';
      socket.onmessage = ({ data }) => {
        seen.push(P.dict(new Uint8Array(data)));
        if (seen.length === closeAt) socket.close();
      };
      try {
        t.mock.timers.tick(1);
        socket.send(request(enter ? 20009 : 20012, seq));
        advance(t, 3);
        const expected = enter ? [20010, 20011] : [20013, 20014];
        assert.deepEqual(seen.map(frame => frame[2]), expected.slice(0, closeAt));
        assert.equal(seen[0][11], seq);
      } finally {
        socket.close();
        advance(t, 2);
        socket._session.destroy();
      }
    },
  });
});

test('property: cancel-match invalidates pending starts but cannot erase active tables', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x03a6d7, samples: 64,
    generate: r => ({ active: r() < 0.5, delay: int(r, 1500) + 1, seq: int(r, 1234) + 1 }),
    shrink: s => s.delay > 1 ? [{ ...s, delay: 1 }] : [],
    check({ active, delay, seq }) {
      const s = mock.createSession(), current = ws();
      try {
        s.resume(current);
        live(s);
        if (!active) s.riichi = null;
        const table = s.table, riichi = s.riichi;
        let starts = 0;
        s.engineStartTimer = setTimeout(() => { starts++; }, delay);
        const [reply] = mock.dispatch(s, request(20405, seq)).map(frame => P.dict(frame));
        assert.equal(reply[2], 20406);
        assert.equal(reply[11], seq);
        t.mock.timers.tick(delay);
        assert.equal(starts, active ? 1 : 0);
        assert.equal(s.table, active ? table : null);
        assert.equal(s.riichi, riichi);
      } finally { s.destroy(); }
    },
  });
});

test('property: malformed inner actions cannot acknowledge prepare, consume a decision, or start replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({
    seed: 0x204081, samples: 48,
    generate: random => ({ width: 1 + int(random, 8) }),
    shrink: ({ width }) => width > 1 ? [{ width: 1 }] : [],
    check({ width }) {
      const s = mock.createSession(), current = ws();
      try {
        const engine = live(s);
        const { RiichiSession, decodeMsg, MSG_NAME } = globalThis.__mj.riichi;
        const applied = [], replies = [];
        const game = new RiichiSession({ onFrame: (event, bytes) => replies.push([event, decodeMsg(MSG_NAME[event], bytes).result]) });
        Object.assign(engine, {
          submitPrepare() { applied.push('prepare'); },
          submitDraw() { applied.push('draw'); return 0; },
          submitClaim() { applied.push('claim'); return 0; },
          humanTime() { return {}; },
          setInternalState() {},
        });
        game.onSettingsChange = () => applied.push('settings');
        game.engine = engine;
        game.stop = () => {};
        s.riichi = game;
        s.handFrames = [[1001, empty], [1003, empty]];
        s.resume(current);
        mock.dispatch(s, request(20162));
        t.mock.timers.tick(150);
        advance(t, 4);
        for (const action of [1, 3, 5, 7]) {
          const broken = P.W().v(1, action).s(100, new Uint8Array(width).fill(0x80)).bytes();
          mock.dispatch(s, request(20018, action + 1, broken));
        }
        advance(t, 10);
        assert.deepEqual(applied, []);
        assert.deepEqual(replies, [[2, 2], [4, 2], [6, 2], [8, 2]]);
        assert.ok(!current.controls.some(control => control.phase === 'end'));
        assert.equal(s._clientSync.waitingTable, true);
      } finally { s.destroy(); }
    },
  });
});

test('property: snapshot requires exactly the authoritative visible hand, not merely its length', async () => {
  await property({ seed: 0xfc114e, samples: 72,
    generate: r => ({ seats: r() < 0.5 ? 3 : 4, changedAt: int(r, 14), change: r() < 0.5 }),
    shrink: s => s.changedAt ? [{ ...s, changedAt: 0 }] : [],
    check({ seats, changedAt, change }) {
      const hand = [111, 121, 131, 141, 151, 161, 171, 181, 191, 211, 221, 231, 241, 251];
      const start = encodeMsg('NtfGameStart', { zhuangSeat: 0, baoPreCard: 471, remainDuiCardNum: 50,
        userInfos: Array.from({ length: seats }, (_, seat) => ({ seat, initScore: 35000, handCards: seat ? [] : hand })) });
      const currentHand = [...hand].reverse();
      if (change) currentHand[changedAt]++;
      const engine = {
        players: Array.from({ length: seats }, (_, seat) => ({ hand: seat ? [] : currentHand, score: 35000, melds: [] })),
        humanTime: () => ({}), isFuriten: () => false, furitenTypes: () => [],
        buildTingInfos: () => [], riichiFutureAnkanKinds: () => [], internalState: {},
      };
      const snapshot = buildRiichiReloadScene([[1003, start]], engine);
      if (change) assert.equal(snapshot, null);
      else {
        assert.deepEqual(snapshot.offline2OnlineUserInfos[0].handCards, hand);
        assert.ok(snapshot.offline2OnlineUserInfos.slice(1).every(user => !user.handCards.length));
      }
    },
  });
});

test('property: cancellation at any point before table formation suppresses stale 20408', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0xfcac61, samples: 64,
    generate: r => ({ delay: int(r, 32) + 2, elapsed: int(r, 32), sanma: r() < 0.5 }),
    shrink: sample => sample.elapsed ? [{ ...sample, elapsed: 0 }] : [],
    check({ delay, elapsed, sanma }) {
      const s = mock.createSession(), current = ws(), previous = mock.config.matchDelay;
      const matchRequest = P.W().s(1, P.W().v(1, sanma ? 4002 : 4001).v(3, 7).v(4, 1).bytes()).bytes();
      try {
        mock.config.matchDelay = delay;
        s.resume(current);
        mock.dispatch(s, request(20403, 1, matchRequest));
        t.mock.timers.tick(Math.min(elapsed, delay - 1));
        mock.dispatch(s, request(20405, 2));
        advance(t, delay + 2);
        assert.ok(current.frames.every(frame => frame[2] !== 20408));
        assert.equal(s.table, null);
        assert.equal(s.tableId, 0);
        assert.equal(s.riichi, null);
      } finally {
        mock.config.matchDelay = previous;
        s.destroy();
      }
    },
  });
});

test('property: incomplete or ambiguous wrapper fields leave heartbeat sequence accounting untouched', async () => {
  await property({ seed: 0x1b40aa, samples: 72,
    generate: r => ({ seq: int(r, 4096) + 1, form: int(r, 4), pingCount: int(r, 4) + 1 }),
    shrink: sample => sample.pingCount > 1 ? [{ ...sample, pingCount: 1 }] : [],
    check({ seq, form, pingCount }) {
      const s = mock.createSession();
      try {
        for (let i = 0; i < pingCount; i++) assert.equal(mock.dispatch(s, request(20019, i + 1)).length, 1);
        const before = [s.lastSeq, s.counter, s.version];
        const bad = [P.W().v(11, seq), P.W().v(2, 20019).v(2, 20019).v(11, seq),
          P.W().v(2, 20019).s(11, empty), P.W().s(2, empty).v(11, seq)][form];
        assert.deepEqual(mock.dispatch(s, bad.bytes()), []);
        assert.deepEqual([s.lastSeq, s.counter, s.version], before);
        const [valid] = mock.dispatch(s, request(20019, seq)).map(bytes => P.dict(bytes));
        assert.equal(valid[11], seq);
        assert.equal(valid[27], before[1] + 1);
      } finally { s.destroy(); }
    },
  });
});

test('property: loosely interleaved heartbeat replies and queued pushes preserve downstream order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({ seed: 0x20019, samples: 64,
    generate: r => Array.from({ length: int(r, 15) + 1 }, () => int(r, 3)),
    check(schedule) {
      const s = mock.createSession(), current = ws();
      const pending = [], expected = [];
      let seq = 30;
      try {
        s.resume(current);
        for (const step of schedule) {
          if (step === 0) {
            for (const frame of mock.dispatch(s, request(20019, seq))) current._deliver(frame);
            expected.push([20019, seq++]);
          } else if (step === 1) {
            s.push(20018, empty, 1, null, null);
            pending.push([20018, undefined]);
          } else {
            expected.push(...pending.splice(0));
            t.mock.timers.tick(1);
          }
        }
        expected.push(...pending);
        t.mock.timers.tick(1);
        assert.deepEqual(current.frames.map(frame => [frame[2], frame[11]]), expected);
        assert.deepEqual(current.frames.map(frame => frame[27]), expected.map((_, index) => index + 1));
      } finally { s.destroy(); }
    },
  });
});

test('property: retry a timed-out position snapshot via complete hand replay, never by guessing completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await property({
    seed: 0x20163, samples: 48,
    generate: random => ({ count: 1 + int(random, 23), seq: 1 + int(random, 40) }),
    shrink: ({ count, seq }) => count > 1 || seq > 1 ? [{ count: 1, seq: 1 }] : [],
    check({ count, seq }) {
      const s = mock.createSession(), first = ws(), second = ws();
      const history = [1003, ...Array.from({ length: count }, (_, i) => 1004 + (i % 4))];
      try {
        const engine = live(s);
        s._tableClientId = 'same-page';
        s.riichi.reloadScene = () => Uint8Array.of(8, 1);
        s.handFrames = [[1001, empty], ...history.map(id => [id, empty])];
        const reconnect = socket => {
          s.resume(socket);
          s.clientControl({ mjClientId: 'same-page' }, socket);
          const [response] = mock.dispatch(s, request(20162, seq));
          return P.dict(P.dict(response)[3])[100];
        };
        assert.ok(reconnect(first));
        advance(t, 200);
        assert.deepEqual(events(first), []);
        const lost = first.controls.find(c => c.phase === 'end');
        assert.ok(lost);
        t.mock.timers.tick(29799);
        assert.equal(first.closes, 0);
        t.mock.timers.tick(1);
        assert.equal(first.closes, 1);
        assert.equal(engine.humanPresent, false);
        first.readyState = 3;
        s.suspend();
        assert.equal(reconnect(second), undefined, 'do not repeat an unconfirmed native Reload forever');
        advance(t, 220);
        assert.deepEqual(events(second), history);
        assert.equal(s.ackClientSync(lost, first), false);
        assert.equal(s.ackClientSync(lost, second), false);
        assert.equal(engine.humanPresent, false);
        const final = second.controls.find(c => c.phase === 'end');
        assert.ok(final && final.counter > 0);
        assert.equal(s.ackClientSync(final, second), true);
        assert.equal(engine.humanPresent, true);
        s.resetTableSync();
        assert.equal(s._retryWithoutSnapshot ?? false, false);
      } finally { s.destroy(); }
    },
  });
});

test('property: ambiguous inner routing must not turn a damaged payload into an empty valid action', async () => {
  await property({
    seed: 0x200180, samples: 64,
    generate: random => ({ kind: int(random, 4), pair: int(random, 4), width: int(random, 4) }),
    check({ kind, pair, width }) {
      const s = mock.createSession(), calls = [];
      try {
        live(s);
        s.riichi.handleClient = (type, bytes) => calls.push([type, bytes.length]);
        const action = 1 + 2 * pair;
        const frame = P.W().v(1, action);
        if (kind === 0) frame.v(100, width);
        if (kind === 1) frame.v(1, action);
        if (kind === 2) frame.s(100, empty).s(100, empty);
        if (kind === 3) frame.v(1, 1 + 2 * ((pair + 1) % 4)).s(100, new Uint8Array(width));
        mock.dispatch(s, request(20018, 1, frame.bytes()));
        assert.deepEqual(calls, []);
        mock.dispatch(s, request(20018, 2, P.W().v(1, action).bytes()));
        mock.dispatch(s, request(20018, 3, P.W().v(1, action).s(100, empty).bytes()));
        assert.deepEqual(calls, [[action, 0], [action, 0]]);
      } finally { s.destroy(); }
    },
  });
});

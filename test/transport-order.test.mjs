import test from 'node:test';
import assert from 'node:assert/strict';

await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mockjs/browser_entry.mjs');
await import('../mock/server.js');
const { proto: P, server: mock } = globalThis.__mj;
mock.quiet(true);

function connection(session, received) {
  return {
    readyState: 1,
    _deliver(bytes) { received.push(P.dict(bytes)); },
  };
}

function ping(session, socket, seq) {
  const request = P.W().v(2, 20019).v(11, seq).bytes();
  for (const frame of mock.dispatch(session, request)) socket._deliver(frame);
}

test('when async match notifications interleave with immediate heartbeats, downstream sequence numbers increase in actual send order', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  const received = [];
  session.socket = connection(session, received);
  const payload = mock.encodeKRiichi(1005, new Uint8Array());
  session.push(20018, payload, 1, null, null);
  ping(session, session.socket, 27);
  assert.equal(received.length, 1, 'match pushes must still be async, to avoid synchronous re-entry on the virtual connection');
  t.mock.timers.tick(1);
  assert.deepEqual(received.map((frame) => frame[2]), [20019, 20018]);
  assert.deepEqual(received.map((frame) => frame[27]), [1, 2]);
  assert.equal(received[0][11], 27, 'heartbeat echoes the original request sequence number');
  assert.equal(received[1][11], undefined, 'notifications must not carry an RPC sequence number');
  assert.deepEqual(received[1][3], payload);
});

test('multiple notifications and action replies keep queue order, and heartbeats do not take their downstream sequence numbers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  const received = [];
  session.socket = connection(session, received);
  for (const [event, seq] of [[4, 50], [1005, null], [1004, null]]) {
    session.push(20018, mock.encodeKRiichi(event, new Uint8Array()), 1, null, seq);
  }
  ping(session, session.socket, 51);
  t.mock.timers.tick(1);
  assert.deepEqual(received.map((frame) => frame[27]), [1, 2, 3, 4]);
  assert.deepEqual(received.slice(1).map((frame) => P.dict(frame[3])[1]), [4, 1005, 1004]);
  assert.deepEqual(received.map((frame) => frame[11]), [51, 50, undefined, undefined]);
});

test('old undelivered notifications after a disconnect consume no sequence number and do not leak into the new connection', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  const oldReceived = [], received = [];
  session.socket = connection(session, oldReceived);
  session.push(20018, mock.encodeKRiichi(1005, new Uint8Array()));
  session.suspend();
  session.resume(connection(session, received));
  t.mock.timers.tick(1);
  ping(session, session.socket, 1);
  assert.deepEqual(oldReceived, []);
  assert.deepEqual(received.map((frame) => frame[27]), [1]);
});

test('a late close from a lobby socket cannot replace a suspended match before reconnect', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const playing = new mock.FakeWebSocket('ws://local/ws');
  const lobby = new mock.FakeWebSocket('ws://local/ws');
  const session = playing._session;
  t.after(() => { session.destroy(); lobby._session.destroy(); });
  t.mock.timers.tick(1);
  session.tableId = 1;
  session.riichi = { matchOver: false, stop() {}, engine: { setHumanPresent() {} } };
  lobby.close();
  playing.close();
  t.mock.timers.tick(1);
  const resumed = new mock.FakeWebSocket('ws://local/ws');
  assert.equal(resumed._session, session, 'the disconnected active match is still eligible for recovery');
  t.mock.timers.tick(1);
});

test('virtual transport stops a multi-frame response if the first callback closes its socket', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ws = new mock.FakeWebSocket('ws://local/ws');
  t.after(() => ws._session.destroy());
  ws.binaryType = 'arraybuffer';
  const seen = [];
  ws.onmessage = ({ data }) => {
    seen.push(P.dict(new Uint8Array(data))[2]);
    ws.close();
  };
  t.mock.timers.tick(1);
  ws.send(P.W().v(2, 20009).v(11, 17).bytes());
  t.mock.timers.tick(1);
  assert.deepEqual(seen, [20010], 'no frame may be delivered after close begins in a previous callback');
});

test('wrapper shape is validated before dispatch, sequence accounting and logging', t => {
  const session = mock.createSession();
  const before = [session.lastSeq, session.version, session.counter];
  let decoded;
  const original = P.parse;
  const raw = new Uint8Array();
  t.mock.method(P, 'parse', input => input === raw ? decoded : original(input));
  for (decoded of [
    [], [[2, 0, 20019], [11, 0, 7n]], [[2, 0, 20019n]],
    [[2, 0, 20019], [2, 0, 20019]], [[2, 0, 20019], [3, 0, 0]],
    [[2, 0, 20019], [11, 2, new Uint8Array()]],
  ]) {
    assert.deepEqual(mock.dispatch(session, raw), []);
    assert.deepEqual([session.lastSeq, session.version, session.counter], before);
  }
  decoded = [[2, 0, 20019], [11, 0, 7]];
  assert.equal(P.dict(mock.dispatch(session, raw)[0])[11], 7);
});

test('diagnostics identify 20018 by its protocol channel even without a captured name', t => {
  const session = mock.createSession();
  const lines = [];
  t.mock.method(console, 'log', line => lines.push(line));
  const frame = P.W().v(2, 20018).v(11, 2).bytes();
  assert.deepEqual(mock.dispatch(session, frame), []);
  const logged = JSON.parse(lines.find(line => line.startsWith('[request] ')).slice(10));
  assert.equal(logged.name, 'kGameServerLogicData');
  assert.deepEqual(logged.replies, []);
});

test('shop RPC validation preserves the explicit failure reply without dispatching a refresh', t => {
  const session = mock.createSession();
  const before = mock.userdata.serialize();
  const original = P.parse, raw = new Uint8Array();
  t.mock.method(P, 'parse', input => input === raw ? [[2, 0, 100502], [3, 0, 0], [11, 0, 23]] : original(input));
  const replies = mock.dispatch(session, raw);
  assert.equal(replies.length, 1);
  const frame = P.dict(replies[0]);
  assert.equal(frame[2], 100503);
  assert.equal(frame[11], 23);
  assert.equal(P.get(frame[3], 1), 1);
  assert.equal(frame[24], undefined);
  assert.deepEqual(mock.userdata.serialize(), before);
});

test('the first virtual connection emits both demonstration-table frames in order with one table ID', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = mock;
  const socket = new server.FakeWebSocket('ws://local/ws');
  t.after(() => socket.close());
  socket.binaryType = 'arraybuffer';
  const seen = [];
  socket.onmessage = ({ data }) => seen.push(P.dict(new Uint8Array(data)));
  socket.onopen = () => socket.send(P.W().v(2, 20009).v(11, 87).bytes());
  for (let i = 0; i < 4; i++) t.mock.timers.tick(1);
  assert.deepEqual(seen.map(frame => [frame[2], frame[11], frame[27]]), [[20010, 87, 1], [20011, 87, 2]]);
  assert.equal(P.get(seen[0][3], 2), 100001);
  assert.equal(P.get(seen[1][3], 1), 100001);
});

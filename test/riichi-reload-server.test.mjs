import test from 'node:test';
import assert from 'node:assert/strict';
import { mockDecisionTimers } from './helpers/riichi-fixtures.mjs';

globalThis.__mj = {};
await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mockjs/browser_entry.mjs');
await import('../mock/server.js');
const { decodeMsg, encodeMsg } = await import('../mockjs/pb.mjs');
const { RiichiMsg, PlayAction } = await import('../mockjs/proto_enum.mjs');
const { GameEngine } = await import('../mockjs/engine.mjs');

const P = globalThis.__mj.proto;
const mock = globalThis.__mj.server;
mock.quiet(true);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function socket() {
  const frames = [], controls = [];
  return { frames, controls, readyState: 1,
    _deliver(bytes) { frames.push(P.dict(bytes)); },
    _sync(message) { controls.push(message); },
  };
}

async function until(predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await wait(5);
  }
}

const riichiEvents = (frames) => frames.filter((frame) => frame[2] === 20018).map((frame) => P.dict(frame[3])[1]);

test('riichi same-process reconnect: 20163.f100 carries the current position snapshot, and the client no longer receives the whole-hand replay from before the cut point', async (t) => {
  const old = { ...mock.config };
  Object.assign(mock.config, { seed: 777, matchDelay: 0, engineStartDelay: 0, speed: 0 });
  const session = mock.createSession();
  const clocks = [];
  session.onHumanClock = (clock) => clocks.push(clock);
  t.after(() => {
    session.destroy();
    for (const key of ['seed', 'matchDelay', 'engineStartDelay', 'speed']) mock.config[key] = old[key];
  });
  const ws = socket();
  session.resume(ws);
  session.clientControl({ mjClientId: 'original-page' }, ws);
  const match = P.W().v(1, 4001).v(3, 7).v(4, 1).v(6, 1).bytes();
  mock.dispatch(session, P.W().v(2, 20403).v(11, 1).s(3, P.W().s(1, match).bytes()).bytes());
  await until(() => session.riichi?.engine);
  const prepare = P.W().v(1, RiichiMsg.EReqPrepare).v(3, Date.now()).s(100, new Uint8Array()).bytes();
  mock.dispatch(session, P.W().v(2, 20018).v(11, 2).s(3, prepare).bytes());
  const engine = session.riichi.engine;
  await until(() => engine._pending && engine._expectedDraw);

  assert.equal(clocks.at(-1).running, false, "the tile has not been received yet, so no time is deducted early");
  assert.equal(session.clientControl({ mjClockReady: engine.humanClockState().id }, ws), true);
  assert.equal(clocks.at(-1).running, true, "the clock starts only after the client confirms it can act");
  ws.readyState = 3;
  session.suspend();
  const frozenClock = engine.humanClockState();
  assert.deepEqual(clocks.at(-1), frozenClock);
  assert.equal(frozenClock.running, false);
  const ws2 = socket();
  session.resume(ws2);
  session.clientControl({ mjClientId: 'original-page' }, ws2);
  assert.equal(session.clientControl({ mjClientId: 'stale-page' }, ws), false, 'a stale connection cannot change the recovery context');
  assert.equal(engine.humanPresent, false, "still frozen after reattaching the WebSocket");
  session.updateHumanPresence();
  assert.equal(engine.humanPresent, false, "an existing connection still cannot bypass the sync gate");
  const reply = mock.dispatch(session, P.W().v(2, 20162).v(11, 3).s(3, new Uint8Array()).bytes()).map((bytes) => P.dict(bytes));
  const body = P.dict(reply[0][3]);
  assert.ok(body[4], 'still carries the table');
  assert.ok(body[100] instanceof Uint8Array, 'the riichi snapshot is in business field f100');
  const scene = decodeMsg('Offline2OnlineGameScene', body[100]);
  const own = scene.offline2OnlineUserInfos[0];
  assert.deepEqual([...own.handCards].sort(), [...engine.players[0].hand].sort());
  assert.deepEqual(own.canPlayActions, engine._expectedDraw.actions);
  assert.ok(scene.offline2OnlineUserInfos.slice(1).every((user) => user.handCards.length === 0));
  await until(() => ws2.controls.some((message) => message.phase === 'end'));
  assert.equal(engine.humanPresent, false, 'the server has sent the whole snapshot, but still waits for Unity to finish consuming it');
  assert.equal(session.replaying, true);
  const marker = ws2.controls.find((message) => message.phase === 'end');
  assert.equal(session.ackClientSync({ id: marker.id, counter: marker.counter }, ws), false, 'a stale connection must not confirm');
  assert.equal(session.ackClientSync({ id: 'wrong', counter: marker.counter }, ws2), false);
  assert.equal(session.ackClientSync({ id: marker.id, counter: marker.counter + 1 }, ws2), false);
  assert.equal(engine.humanPresent, false);
  assert.equal(session.ackClientSync({ id: marker.id, counter: marker.counter }, ws2), true);
  assert.equal(session.ackClientSync({ id: marker.id, counter: marker.counter }, ws2), false, 'a confirmation cannot be reused');
  assert.equal(engine.humanPresent, true, "the remaining time resumes only after sync completes");
  assert.equal(clocks.at(-1).running, true);
  assert.equal(clocks.at(-1).id, frozenClock.id);
  assert.ok(clocks.at(-1).baseMs <= frozenClock.baseMs, "the Node side must not restore base time after sync");
  await wait(20);
  const events = riichiEvents(ws2.frames);
  assert.ok(!events.includes(RiichiMsg.ENtfGameStart) && !events.includes(RiichiMsg.ENtfToPrepare),
    `no opening frames are replayed after the snapshot: ${events}`);

  // A fresh page has no Unity table to reload. It must rebuild through the full-hand replay, even at a snapshot-capable cut.
  session.suspend(); ws2.readyState = 3;
  const ws3 = socket(), presenceAtDelivery = [];
  const deliver = ws3._deliver;
  ws3._deliver = (bytes) => { presenceAtDelivery.push(engine.humanPresent); deliver(bytes); };
  session.resume(ws3);
  session.clientControl({ mjClientId: 'new-page' }, ws3);
  const cold = mock.dispatch(session, P.W().v(2, 20162).v(11, 4).s(3, new Uint8Array()).bytes()).map(bytes => P.dict(bytes));
  assert.equal(P.dict(cold[0][3])[100], undefined, 'a new page cannot use the snapshot Reload that only applies to an already loaded table');
  await until(() => riichiEvents(ws3.frames).includes(RiichiMsg.ENtfToPrepare));
  assert.ok(ws3.frames.some(frame => frame[2] === 20408), 'a new page goes through the existing table-entry flow again');
  assert.ok(!riichiEvents(ws3.frames).includes(RiichiMsg.ENtfGameStart), 'historical game-start frames cannot be delivered before the client has entered the table');
  assert.equal(engine.humanPresent, false);
  mock.dispatch(session, P.W().v(2, 20018).v(11, 5).s(3, prepare).bytes());
  await until(() => ws3.controls.some((message) => message.phase === 'end'));
  assert.ok(presenceAtDelivery.length > 0);
  assert.ok(presenceAtDelivery.every((present) => !present), 'does not unfreeze early, before or after the replay final frame is delivered');
  assert.equal(engine.humanPresent, false);
  const replayMarker = ws3.controls.find((message) => message.phase === 'end');
  assert.equal(replayMarker.counter, ws3.frames.at(-1)[27], 'the confirmation is anchored to the final frame f27 actually delivered');
  assert.equal(session.ackClientSync({ id: replayMarker.id, counter: replayMarker.counter }, ws2), false);
  // Engine activity can append frames while Unity consumes the replay. Catch up again, never silently skip them.
  const last = session.handFrames.at(-1);
  session.riichi.onFrame(...last);
  session.riichi.onFrame(...last);
  assert.deepEqual(ws3.controls.filter(control => control.phase === 'tail'),
    [{ phase: 'tail', id: replayMarker.id, counter: replayMarker.counter }]);
  assert.equal(session.ackClientSync(replayMarker, ws3), false);
  assert.equal(engine.humanPresent, false);
  await until(() => ws3.controls.filter((message) => message.phase === 'end').length === 2);
  const tail = ws3.controls.filter((message) => message.phase === 'end').at(-1);
  assert.notEqual(tail.id, replayMarker.id);
  assert.equal(session.ackClientSync(replayMarker, ws3), false, 'a confirmation from an old batch cannot release the catch-up batch');
  assert.equal(session.ackClientSync(tail, ws3), true);
  assert.equal(engine.humanPresent, true);
});

test('only a real disconnect and incomplete sync can freeze the clock; a normal connection does not depend on page heartbeats', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  const engine = { humanPresent: true, setHumanPresent(value) { this.humanPresent = value; } };
  session.tableId = 123;
  session.riichi = { engine, matchOver: false, stop() {} };
  t.after(() => session.destroy());
  session.socket = socket();
  session.updateHumanPresence();
  t.mock.timers.tick(60_000);
  assert.equal(engine.humanPresent, true, 'continues without page heartbeats; must not misjudge a disconnect');
  assert.equal(session._needsResync, false);
  session.suspend();
  session.updateHumanPresence();
  assert.equal(engine.humanPresent, false, 'a real disconnect must still freeze');
  let closes = 0;
  session.resume({ ...socket(), close() { closes++; } });
  session.updateHumanPresence();
  assert.equal(engine.humanPresent, false);
  t.mock.timers.tick(10_000);
  assert.equal(closes, 1, 'without 20162, reconnect; the clock may not be restored with a stale screen');
  assert.equal(engine.humanPresent, false);
});

test('with the connection kept alive and no page heartbeats, the 25-second limit still runs out and triggers a timeout instead of entering recovery', async (t) => {
  mockDecisionTimers(t);
  const session = mock.createSession();
  const engine = new GameEngine({ players: 3, speed: 0 });
  engine.players = [0, 1, 2].map((seat) => ({ seat, isHuman: seat === 0, timeBank: 20,
    hand: seat === 0 ? [111] : [], drawnTile: seat === 0 ? 111 : null }));
  session.tableId = 123;
  session.socket = socket();
  session.riichi = { engine, matchOver: false, stop() { engine.finished = true; engine.cancelPending(); } };
  t.after(() => session.destroy());
  engine.expectDraw(0, true, [PlayAction.Normal]);
  const turn = engine.waitHuman('draw');
  t.mock.timers.tick(10_000);
  session.updateHumanPresence();
  assert.deepEqual(engine.humanClockState(), { id: 1, baseMs: 0, extraMs: 15000, running: true });
  assert.equal(session._needsResync, false);
  t.mock.timers.tick(15_000);
  assert.equal(engine.humanClockState().extraMs, 0);
  t.mock.timers.tick(3_000); // Server-only transport grace, never part of the visible countdown.
  const action = await turn;
  assert.deepEqual(action, { action: PlayAction.Normal, card: 111 });
  assert.equal(engine._timedOut.kind, 'draw');
  assert.deepEqual(engine._timedOut.payload, action);
  assert.equal(engine.players[0].timeBank, 0);
  assert.equal(session._clientSync, undefined);
  assert.equal(engine.humanPresent, true);
});

test('a recovery confirmation timeout only reconnects, and does not unfreeze because the wait expired', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  const engine = { humanPresent: false, setHumanPresent(value) { this.humanPresent = value; } };
  let closed = 0;
  const ws = { ...socket(), close() { closed++; } };
  session.socket = ws; session.tableId = 1;
  session.riichi = { engine, matchOver: false, stop() {} };
  session.replaying = true; session._needsResync = true;
  t.after(() => session.destroy());
  session.beginClientSync(false);
  t.mock.timers.tick(30000);
  assert.equal(closed, 1);
  assert.equal(engine.humanPresent, false);
  assert.equal(session.replaying, true);
});

test('control sidebands on the static host are intercepted before the Unity callback and never reach protobuf parsing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ws = new mock.FakeWebSocket('ws://local/ws');
  t.mock.timers.tick(1);
  t.after(() => ws._session.destroy());
  let received = 0, unity = 0;
  ws.addEventListener('message', (event) => {
    received++; assert.equal(JSON.parse(event.data).mjSync.id, 'batch');
    event.stopImmediatePropagation();
  });
  ws.onmessage = () => { unity++; };
  ws._sync({ phase: 'start', id: 'batch' });
  assert.equal(received, 1);
  assert.equal(unity, 0);
});

test('a virtual WebSocket disconnect on the static host also freezes the same human clock', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ws = new mock.FakeWebSocket('ws://local/ws');
  t.mock.timers.tick(1);
  const session = ws._session;
  const engine = { humanPresent: true, setHumanPresent(value) { this.humanPresent = value; } };
  session.tableId = 123;
  session.riichi = { engine, matchOver: false, stop() {} };
  t.after(() => session.destroy());
  session.updateHumanPresence();
  assert.equal(engine.humanPresent, true);
  ws.close();
  assert.equal(engine.humanPresent, false);
  const resumed = new mock.FakeWebSocket('ws://local/ws');
  assert.equal(resumed._session, session);
  t.mock.timers.tick(1);
  session.updateHumanPresence();
  assert.equal(engine.humanPresent, false);
});

test('leaving or finishing a table cancels both recovery deadlines before returning to the lobby', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const exit of [20025, 20102]) {
    for (const startedReplay of [false, true]) {
      const session = mock.createSession();
      t.after(() => session.destroy());
      let closes = 0;
      session.tableId = 1;
      session.riichi = { engine: { setHumanPresent() {} }, matchOver: false, stop() {} };
      session.resume({ ...socket(), close() { closes++; } });
      if (startedReplay) session.beginClientSync(false);
      mock.dispatch(session, P.W().v(2, exit).v(11, 1).bytes());
      t.mock.timers.tick(30_000);
      assert.equal(closes, 0, 'the previous table must not disconnect the lobby');
      assert.equal(session._needsResync, false, 'the next table must not inherit the old freeze');
      assert.equal(session._clientSync, null);
    }
  }
});

test('deferred restore answers 20162 only on the originating socket and match generation', async (t) => {
  for (const change of ['socket', 'match', 'none']) {
    const session = mock.createSession();
    t.after(() => session.destroy());
    const original = socket();
    session.resume(original);
    let finish;
    session.restoring = new Promise(resolve => { finish = resolve; });
    const request = P.W().v(2, 20162).v(11, 89).bytes();
    assert.deepEqual(mock.dispatch(session, request), []);
    const current = change === 'socket' ? socket() : original;
    if (change === 'socket') {
      original.readyState = 3;
      session.suspend();
      session.resume(current);
    }
    if (change === 'match') mock.dispatch(session, P.W().v(2, 20025).bytes());
    finish();
    await wait(15);
    assert.deepEqual(current.frames.map(frame => [frame[2], frame[11]]),
      change === 'none' ? [[20163, 89]] : [], change);
  }
});

test('replay cannot certify a new hand whose prefix replaced the cache between batches', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = mock.createSession();
  t.after(() => session.destroy());
  const ws = socket();
  session.tableId = 1;
  session.table = { sanma: true, self: { uid: 1, nick: 'A', head: 0, frame: 0, title: 0, bang: 0, warrior: 0, skin: 0 }, robots: [], logId: 'a', gameId: 'b' };
  session.riichi = { engine: { setHumanPresent() {} }, matchOver: false, stop() {} };
  session._tableClientId = 'same-page';
  session.handFrames = [1003, 1011, 1012, 1013, 1014, 1015, 1016, 1017].map(ev => [ev, new Uint8Array()]);
  session.resume(ws);
  session.clientControl({ mjClientId: 'same-page' }, ws);
  const out = mock.dispatch(session, P.W().v(2, 20162).v(11, 1).bytes());
  assert.equal(P.dict(out[0])[2], 20163);
  t.mock.timers.tick(150); // Queue the first batch, then advance to the next hand.
  session.handFrames = [1001, 1003, 1021, 1022, 1023, 1024, 1025, 1026].map(ev => [ev, new Uint8Array()]);
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1);
  const firstEnd = ws.controls.find(control => control.phase === 'end');
  assert.ok(firstEnd);
  assert.equal(session.ackClientSync(firstEnd, ws), false, 'the new hand has not been replayed yet');
  assert.equal(session._needsResync, true);
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1);
  const lastEnd = ws.controls.filter(control => control.phase === 'end').at(-1);
  assert.notEqual(lastEnd.id, firstEnd.id);
  assert.deepEqual(riichiEvents(ws.frames), [1003, 1011, 1012, 1013, 1014, 1015, 1016, 1017, 1003, 1021, 1022, 1023, 1024, 1025, 1026]);
  assert.equal(session.ackClientSync(lastEnd, ws), true);
  assert.equal(session._needsResync, false);
});

test('the same prepared Unity view reconnects before its first actionable-clock acknowledgment', async (t) => {
  const keys = ['seed', 'matchDelay', 'engineStartDelay', 'speed'];
  const old = keys.map((key) => [key, mock.config[key]]);
  Object.assign(mock.config, { seed: 777, matchDelay: 0, engineStartDelay: 0, speed: 0 });
  const session = mock.createSession();
  t.after(() => { session.destroy(); Object.assign(mock.config, Object.fromEntries(old)); });
  const ws = socket();
  session.resume(ws);
  assert.equal(session.clientControl({ mjClientId: 'original-page' }, ws), true);
  const match = P.W().v(1, 4001).v(3, 7).v(4, 1).v(6, 1).bytes();
  const rpc = (id, payload = new Uint8Array()) =>
    mock.dispatch(session, P.W().v(2, id).v(11, id).s(3, payload).bytes());
  rpc(20403, P.W().s(1, match).bytes());
  await until(() => session.riichi?.engine);
  rpc(20018, P.W().v(1, RiichiMsg.EReqPrepare).s(100, new Uint8Array()).bytes());
  const engine = session.riichi.engine;
  await until(() => engine.humanClockState());
  assert.equal(engine.humanClockState().running, false);
  ws.readyState = 3;
  session.suspend();
  const reconnect = socket();
  session.resume(reconnect);
  assert.equal(session.clientControl({ mjClientId: 'original-page' }, reconnect), true);
  const [reply] = rpc(20162);
  const body = P.dict(P.dict(reply)[3]);
  assert.ok(body[4], 'still in the original table');
  assert.equal(body[100], undefined, 'the still-animating original table cannot use native Reload before its first actionable HUD');
  await until(() => reconnect.frames.some((frame) => frame[2] === 20408) ||
    reconnect.controls.some((control) => control.phase === "end"));
  assert.equal(reconnect.frames.some((frame) => frame[2] === 20408), false,
    'a prepared same-page reconnect must not force the cold lobby table-entry handshake');
  assert.equal(session.riichi.engine, engine);
  assert.equal(engine.humanClockState().running, false, 'the UI still has not confirmed actionability');
  assert.ok(riichiEvents(reconnect.frames).includes(RiichiMsg.ENtfGameStart), 'the existing table receives a full-hand replay immediately');
  const end = reconnect.controls.find(control => control.phase === 'end');
  assert.ok(end);
  assert.equal(session.ackClientSync(end, reconnect), true);
  assert.equal(engine.humanClockState().running, false, 'consumption is not the first HUD-ready signal');
  assert.equal(session.clientControl({ mjClockReady: engine.humanClockState().id }, reconnect), true);
  assert.equal(engine.humanClockState().running, true);
});

test('the first native sanma Pon resumes on the same unopened HUD clock and commits once', async (t) => {
  const old = { ...mock.config };
  Object.assign(mock.config, { seed: 11, matchDelay: 0, engineStartDelay: 0, speed: 0 });
  const session = mock.createSession();
  t.after(() => {
    session.destroy();
    for (const key of Object.keys(mock.config)) if (!(key in old)) delete mock.config[key];
    Object.assign(mock.config, old);
  });
  const before = socket(), after = socket();
  const rpc = (id, payload = new Uint8Array()) =>
    mock.dispatch(session, P.W().v(2, id).v(11, id).s(3, payload).bytes());
  const inner = (type, bytes = new Uint8Array()) => P.W().v(1, type).s(100, bytes).bytes();
  session.resume(before);
  session.clientControl({ mjClientId: 'seed11-pon' }, before);
  rpc(20403, P.W().s(1, P.W().v(1, 4002).v(3, 7).v(4, 4).v(6, 1).bytes()).bytes());
  await until(() => session.riichi?.engine);
  rpc(20018, inner(RiichiMsg.EReqPrepare));
  const engine = session.riichi.engine;
  await until(() => engine._pending);
  const claim = engine._expectedClaim;
  assert.equal(claim?.card, 452);
  assert.ok(claim.actions.includes(PlayAction.Peng));
  assert.deepEqual(engine.humanClockState(), { id: 1, baseMs: 5000, extraMs: 20000, running: false });
  before.readyState = 3;
  session.suspend();
  session.resume(after);
  session.clientControl({ mjClientId: 'seed11-pon' }, after);
  const [reply] = rpc(20162);
  assert.ok(P.dict(P.dict(reply)[3])[4]);
  assert.equal(P.dict(P.dict(reply)[3])[100], undefined);
  await until(() => after.frames.some(frame => frame[2] === 20408) || after.controls.some(e => e.phase === 'end'));
  assert.equal(after.frames.some(frame => frame[2] === 20408), false, 'no cold entry notification for the still-visible table');
  assert.equal(engine.humanClockState().running, false);
  assert.equal(engine.humanClockState().extraMs, 20000);
  const marker = after.controls.find(e => e.phase === 'end');
  assert.ok(marker);
  assert.equal(session.ackClientSync(marker, after), true);
  assert.equal(session.clientControl({ mjClockReady: 1 }, after), true);
  rpc(20018, inner(RiichiMsg.EReqQiangCard,
    encodeMsg('ReqQiangCard', { action: PlayAction.Peng, otherCards: [451, 453] })));
  const actualPon = () => after.frames.filter(frame => {
    if (frame[2] !== 20018) return false;
    const data = P.dict(frame[3]);
    return data[1] === RiichiMsg.ENtfQiangCard &&
      decodeMsg('NtfQiangCard', data[100]).action === PlayAction.Peng;
  });
  await until(() => actualPon().length && engine.players[0].melds.some(m => m.type === "pon"));
  assert.equal(actualPon().length, 1);
  assert.deepEqual(engine.players[0].melds.filter(m => m.type === "pon").map(m => [...m.tiles].sort()), [[451, 452, 453]]);
});

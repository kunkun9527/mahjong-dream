// Capture one build per process: the native script API owns globalThis.__mj.
// Example: node tools/backend-trace.mjs ../clean-checkout --seeds=1,11,37 > trace.jsonl
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

const args = process.argv.slice(2);
const root = args.find(arg => !arg.startsWith('--')) ?? '.';
const seeds = (args.find(arg => arg.startsWith('--seeds='))?.slice(8) ?? '1,7,11,37,79,313,514,777,971,1201,2027,4009').split(',').map(Number);
assert.ok(seeds.length && seeds.every(s => Number.isInteger(s) && s >= 0 && s <= 0xffffffff));
const scenarios = [[3, false], [3, true], [4, false], [4, true]];
const traceMode = args.includes('--full');
const stdout = console.log.bind(console);
console.log = () => {};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = data => Buffer.from(data).toString('hex');

for (const file of ['mock/proto.js', 'mock/data.js', 'mock/userdata.js', 'mock/riichi.js', 'mock/server.js']) {
  await import(pathToFileURL(resolve(root, file)).href);
}
const { server, proto: P, host, riichi: R } = globalThis.__mj;
server.quiet(true);
const encode = (mid, body, seq) => P.W().v(2, mid).v(11, seq).s(3, body).bytes();
let aiDecisions;
for (const method of ['aiTurn', 'aiClaim']) {
  const original = R.GameEngine.prototype[method];
  R.GameEngine.prototype[method] = function (...args) {
    const result = original.apply(this, args);
    aiDecisions?.push([method, this.handIndex, this.xunNum, structuredClone(args), structuredClone(result ?? null)]);
    return result;
  };
}

async function clockWindows() {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1760000000000 });
  const zero = Date.now();
  Object.defineProperty(performance, 'now', { configurable: true, value: () => Date.now() - zero });
  const a = R.PlayAction;
  try {
    for (const players of [3, 4]) for (const kind of ['draw', 'claim']) {
      const clock = [], states = [], result = [];
      const e = new R.GameEngine({ players, speed: 0, deferHumanClock: true, onHumanClock: s => clock.push(s) });
      e.players = Array.from({ length: players }, (_, seat) =>
        ({ seat, isHuman: seat === 0, timeBank: 2, hand: seat ? [] : [451, 452], drawnTile: 452,
          discards: seat === 1 ? [453] : [], melds: [], score: 35000, waits: [], riichi: false }));
      const state = label => states.push([label, e.humanClockState(), e.players[0].timeBank]);
      try {
        if (kind === 'draw') e.expectDraw(0, true, [a.Normal]);
        else e.expectClaim(0, 1, 453, [a.Peng, a.Guo]);
        const wait = e.waitHuman(kind).then(action => result.push(action));
        const id = e.humanClockState().id;
        state('opened');
        mock.timers.tick(1000);
        state('before-client-ready');
        assert.equal(e.markHumanReady(id + 1), false);
        assert.equal(e.markHumanReady(id), true);
        mock.timers.tick(6000);
        e.setHumanPresent(false);
        state('frozen-while-spending-bank');
        mock.timers.tick(300000);
        assert.equal(e.players[0].timeBank, 2);
        e.setHumanPresent(true);
        state('resumed');
        mock.timers.tick(999);
        state('bank-not-yet-empty');
        mock.timers.tick(1);
        state('bank-empty-grace');
        assert.equal(result.length, 0);
        assert.equal(e.humanClockState().extraMs, 0);
        mock.timers.tick(3000);
        await wait;
        state('after-grace-timeout');
        assert.equal(result.length, 1);
        assert.equal(result[0].action, kind === 'draw' ? a.Normal : a.Guo);
        assert.equal(e.players[0].timeBank, 0);
        stdout(JSON.stringify({ players, kind, clock, states, result }));
      } finally {
        e.finished = true;
        e.cancelPending();
      }
    }
  } finally {
    Reflect.deleteProperty(performance, 'now');
    mock.timers.reset();
  }
}

async function reconnectClock(seed = 777, claimWindow = false) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const epoch = 1760000000000;
  let now = 1000, sequence = 0, rng = seed ^ 0x947a800d;
  const wallNow = Date.now, oldRandom = Math.random;
  let uuidSequence = 0;
  const randomUUID = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { configurable: true,
    value: () => `00000000-0000-4000-8000-${(++uuidSequence).toString(16).padStart(12, '0')}` });
  Date.now = () => epoch + now;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  Math.random = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 0x100000000);
  Object.assign(server.config, { seed, matchDelay: 0, engineStartDelay: 0, speed: 0,
    autoHuman: false, matchLengthExplicit: false });
  const session = server.createSession();
  const wire = [], clock = [], controls = [], steps = [];
  const socket = label => ({ readyState: 1,
    _deliver: frame => wire.push([label, 'down', hex(frame)]),
    _sync: message => controls.push([label, message]) });
  const old = socket('old'), again = socket('new');
  const rpc = (label, mid, body = new Uint8Array()) => {
    const bytes = encode(mid, body, ++sequence);
    wire.push([label, 'up', hex(bytes)]);
    const frames = server.dispatch(session, bytes);
    for (const frame of frames) wire.push([label, 'down', hex(frame)]);
    return frames;
  };
  const until = async predicate => {
    for (let n = 0; n < 2000 && !predicate(); n++) {
      mock.timers.tick(1);
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    assert.ok(predicate(), 'real session did not reach the expected phase');
  };
  const delivered = (label, type, predicate = () => true) => wire.some(([target, dir, payload]) => {
    if (target !== label || dir !== 'down') return false;
    const wrapper = P.dict(Buffer.from(payload, 'hex'));
    if (wrapper[2] !== 20018) return false;
    const body = P.dict(wrapper[3]);
    return body[1] === R.RiichiMsg['E' + type] && predicate(R.decodeMsg(type, body[100]));
  });
  try {
    session.onHumanClock = event => clock.push(event);
    session.resume(old);
    session.clientControl({ mjClientId: 'trace-page' }, old);
    rpc('old', 20403, P.W().s(1, P.W().v(1, claimWindow ? 4002 : 4001).v(3, 7).v(4, 1).v(6, 1).bytes()).bytes());
    await until(() => session.riichi?.engine && delivered('old', 'NtfToPrepare'));
    const e = session.riichi.engine;
    const step = label => steps.push([label, e.humanPresent, e.humanClockState()]);
    rpc('old', 20018, P.W().v(1, R.RiichiMsg.EReqPrepare).v(3, Date.now()).s(100, new Uint8Array()).bytes());
    await until(() => e.humanClockState() && !e.humanClockState().running);
    const request = (name, payload) => rpc('old', 20018, P.W().v(1, R.RiichiMsg['E' + name])
      .v(3, Date.now()).s(100, R.encodeMsg(name, payload)).bytes());
    let pon;
    if (claimWindow) {
      for (let i = 0; i < 120; i++) {
        await until(() => Boolean(e._pending && e.humanClockState()));
        const claim = e._expectedClaim;
        if (claim?.actions.includes(R.PlayAction.Peng)) {
          pon = { ...claim, cards: e.players[0].hand.filter(card => Math.floor(card / 10) === Math.floor(claim.card / 10)).slice(0, 2) };
          break;
        }
        const id = e.humanClockState().id;
        assert.equal(session.clientControl({ mjClockReady: id }, old), true);
        now += 1;
        if (claim) request('ReqQiangCard', { action: R.PlayAction.Guo });
        else {
          const actor = e.players[0];
          const draw = e._expectedDraw;
          assert.ok(draw, 'human decision must be actionable');
          const card = actor.drawnTile ?? actor.hand.find(c => !draw.cantPlays.includes(Math.floor(c / 10) * 10));
          request('ReqPlayCard', { action: R.PlayAction.Normal, card });
        }
        await until(() => e.humanClockState()?.id !== id);
      }
      assert.equal(pon?.cards.length, 2, 'fixed seed must reach real Pon window');
      await until(() => delivered('old', 'NtfPlayCard', frame => frame.card === pon.card
        && frame.userInfos.some(info => info.seat === 0 && info.canQiangActions.includes(R.PlayAction.Peng))));
    }
    assert.equal(session.clientControl({ mjClockReady: e.humanClockState().id }, old), true);
    now += 600;
    step('before-disconnect');
    old.readyState = 3;
    session.suspend();
    step('frozen');
    now += 3000;
    session.resume(again);
    session.clientControl({ mjClientId: 'trace-page' }, again);
    const [reply] = rpc('new', 20162);
    assert.equal(P.dict(reply)[2], 20163);
    const snapshot = P.dict(P.dict(reply)[3])[100];
    assert.ok(snapshot instanceof Uint8Array);
    if (pon) {
      const scene = R.decodeMsg('Offline2OnlineGameScene', snapshot);
      assert.ok(scene.canQiangActions.includes(R.PlayAction.Peng));
      assert.equal(scene.currentPlayCard, pon.card);
    }
    await until(() => controls.some(([label, event]) => label === 'new' && event.phase === 'end'));
    const [, marker] = controls.find(([label, event]) => label === 'new' && event.phase === 'end');
    const ack = { id: marker.id, counter: marker.counter };
    assert.equal(session.ackClientSync(ack, old), false);
    assert.equal(session.ackClientSync({ ...ack, counter: ack.counter + 1 }, again), false);
    step('waiting-consumer');
    assert.equal(e.humanPresent, false);
    assert.equal(session.ackClientSync(ack, again), true);
    assert.equal(session.ackClientSync(ack, again), false);
    step('resumed-on-ack');
    assert.equal(e.humanClockState().running, true);
    if (pon) {
      rpc('new', 20018, P.W().v(1, R.RiichiMsg.EReqQiangCard).v(3, Date.now())
        .s(100, R.encodeMsg('ReqQiangCard', { action: R.PlayAction.Peng, otherCards: pon.cards })).bytes());
      await until(() => e.players[0].melds.some(m => m.type === 'pon' && m.tiles.includes(pon.card))
        && delivered('new', 'NtfQiangCardEnd', frame => frame.action === R.PlayAction.Peng && frame.seats.includes(0)));
      step('pon-committed-once');
      assert.equal(e.players[0].melds.filter(m => m.type === 'pon' && m.tiles.includes(pon.card)).length, 1);
    }
    stdout(JSON.stringify({ scenario: pon ? 'real-pon-reconnect-20162' : 'real-reconnect-20162',
      seed, wire, clock, controls, steps }));
  } finally {
    session.destroy();
    Date.now = wallNow;
    Math.random = oldRandom;
    if (randomUUID) Object.defineProperty(crypto, 'randomUUID', randomUUID);
    else Reflect.deleteProperty(crypto, 'randomUUID');
    Reflect.deleteProperty(performance, 'now');
    mock.timers.reset();
  }
}
if (args.includes('--clock-only')) {
  await reconnectClock();
  await reconnectClock(11, true);
  await clockWindows();
}
else for (const [players, long] of scenarios) {
  for (const seed of seeds) {
    // Normalize only environmental inputs. Output envelopes and saved bytes
    // are compared exactly, including time-dependent IDs and protocol f27.
    Date.now = () => 1760000000000;
    const perf = globalThis.performance;
    Object.defineProperty(perf, 'now', { configurable: true, value: () => 1000 });
    let rng = seed ^ 0x947a800d;
    Math.random = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 0x100000000);
    Object.assign(server.config, { seed, matchDelay: 0, engineStartDelay: 0, speed: 0, autoHuman: true, matchLengthExplicit: false });
    const session = server.createSession();
    const wire = [], clock = [], checkpoint = [], actions = [];
    aiDecisions = [];
    const finished = Promise.withResolvers();
    let sequence = 0;
    let pendingWireStops = 0, reachedFinal = false;
    const capture = (dir, bytes) => {
      const wrapper = P.dict(bytes);
      const inner = wrapper[2] === 20018 ? P.dict(wrapper[3])[1] : null;
      wire.push([dir, wrapper[2], wrapper[11] ?? null, inner, hex(bytes)]);
      if (dir !== 'down') return;
      if (inner === 1003 || inner === 1005 || inner === 1006) actions.push([inner, hex(wrapper[3])]);
      if (inner === 1008) {
        pendingWireStops++;
        const stop = R.decodeMsg('NtfGameStop', P.dict(wrapper[3])[100]);
        if (stop.isFinal) reachedFinal = true;
      }
    };
    try {
      session.onHumanClock = event => clock.push(event);
      session.onMatchRecord = data => checkpoint.push(data ? structuredClone(data) : null);
      session.onMatchFinish = scores => finished.resolve(scores);
      session.paipu = host.createPaipuStore();
      session.resume({ readyState: 1, _deliver: bytes => capture('down', bytes) });
      const rpc = (mid, body) => {
        const uplink = encode(mid, body, ++sequence);
        capture('up', uplink);
        for (const reply of server.dispatch(session, uplink)) capture('down', reply);
      };
      rpc(20019, new Uint8Array(0));
      rpc(20403, P.W().s(1, P.W().v(1, players === 3 ? 4002 : 4001).v(2, long ? 1 : 0).v(3, 7).v(4, 1).v(6, 1).bytes()).bytes());
      const timer = new AbortController();
      const deadline = sleep(90000, undefined, { signal: timer.signal }).then(() => { throw new Error('match did not complete'); });
      let scores;
      try {
        scores = await Promise.race([finished.promise, deadline]);
        // The onFinish callback is ahead of the last asynchronous wire push.
        for (let i = 0; i < 100 && !reachedFinal; i++) await sleep(10);
      } finally { timer.abort(); }
      assert.equal(reachedFinal, true, 'the final score must reach the client');
      rpc(20801, new Uint8Array(0));
      assert.equal(session.paipu.size, 1);
      const [entry] = session.paipu.list({});
      rpc(20901, P.W().s(1, entry.paipuId).bytes());
      assert.equal(wire.at(-1)[1], 20902);
      const records = session.paipu.exportAll();
      const hands = P.parse(entry.record).filter(f => f[0] === 7).length;
      assert.equal(hands, pendingWireStops);
      assert.ok(hands > 0 && actions.length > 0);
      assert.deepEqual(entry.summary.users.map(u => u.score), scores);
      const counts = { players, length: long ? 'hanchan' : 'east', seed, hands, scores,
        frames: wire.length, decisions: actions.length, aiDecisionCount: aiDecisions.length, clockEvents: clock.length, records: checkpoint.length };
      assert.ok(aiDecisions.length > 0, 'a real match must exercise AI decisions');
      const payload = { wire, actions, clock, checkpoint, records, aiDecisions };
      stdout(JSON.stringify({ ...counts,
        ...Object.fromEntries(Object.entries(payload).map(([name, data]) => [name + 'Sha256', digest(data)])),
        ...(traceMode ? payload : {}) }));
    } finally {
      aiDecisions = undefined;
      session.destroy();
      Reflect.deleteProperty(perf, 'now');
    }
  }
}

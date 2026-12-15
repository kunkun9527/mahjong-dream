import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPaipuStore } from '../mockjs/paipu.mjs';

await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mockjs/browser_entry.mjs');
await import('../mock/server.js');
const { proto: P, server: mock } = globalThis.__mj;
mock.quiet(true);

function setup() {
  const session = mock.createSession();
  const users = Array.from({ length: 3 }, (_, seat) => ({ seat, uid: seat + 1, rank: seat + 1, score: 35000 }));
  const step = P.W().v(101, 1003).s(3, new Uint8Array()).bytes();
  const record = P.W().s(7, P.W().s(1, step).bytes()).bytes();
  session.paipu = createPaipuStore({ entries: [1, 2].map(id => ({
    id, paipuId: 'game' + id, summary: { gameType: 4002, subType: 0, roomType: 7, users }, record,
  })) });
  return { session, rpc(mid, payload) {
    const [frame] = mock.dispatch(session, P.W().v(2, mid).v(11, 1).s(3, payload).bytes());
    return P.dict(P.dict(frame)[3] ?? new Uint8Array());
  } };
}

test('favourites reject mismatched record identities without changing either record', () => {
  const { session, rpc } = setup();
  const put = (summary, id) => {
    const w = P.W().v(1, summary).s(2, '★');
    if (id != null) w.s(3, id);
    return rpc(20803, w.bytes())[1];
  };
  const drop = (summary, id) => rpc(20805, P.W().v(1, summary).s(2, id).bytes())[1];
  assert.equal(put(1, 'game2'), 1);
  assert.equal(put(1, null), 0, 'legacy summary-only requests still work');
  assert.equal(drop(1, 'game2'), 1);
  assert.deepEqual(session.paipu.list({ condition: -2 }).map(entry => entry.id), [1]);
  assert.equal(drop(1, 'game1'), 0);
});

test('share perspective must be an actual seat of the retrieved record', () => {
  const { rpc } = setup();
  const get = id => rpc(20901, P.W().s(1, id).bytes());
  for (const suffix of ['3', '99', '9999999999999999999999999999999999999999']) {
    const result = get('game1@' + suffix);
    assert.equal(result[1], 1);
    assert.equal(result[3], undefined);
  }
  assert.equal(get('game1@0')[4], 0);
  assert.equal(get('game1@2')[4], 2);
  assert.ok(get('game1')[3]);
});

const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');

for (const players of [3, 4]) {
  for (const long of [false, true]) {
    test(`local replay RPC transfers every ${players}-player ${long ? 'South' : 'East'} wall commitment and reveal`, { timeout: 90_000 }, async (t) => {
      const { session, rpc } = setup();
      session.paipu = createPaipuStore();
      const old = { ...mock.config };
      const R = globalThis.__mj.riichi;
      const startType = R.RiichiMsg.ENtfGameStart, stopType = R.RiichiMsg.ENtfGameStop;
      const live = [];
      const binary = bytes => P.parse(bytes).filter(([, wire]) => wire === 2);
      const decode = (kind, bytes) => R.decodeMsg(R.MSG_NAME[kind], bytes);
      Object.assign(mock.config, { seed: players === 3 ? 11 : 37, matchDelay: 0, engineStartDelay: 0,
        speed: 0, autoHuman: true });
      t.after(() => {
        session.destroy();
        for (const key of ['seed', 'matchDelay', 'engineStartDelay', 'speed', 'autoHuman']) mock.config[key] = old[key];
      });
      session.resume({ readyState: 1, _deliver(bytes) {
        const packet = P.dict(bytes);
        if (packet[2] !== 20018) return;
        const msg = P.dict(packet[3]);
        if (msg[1] === startType || msg[1] === stopType) live.push([msg[1], decode(msg[1], msg[100])]);
      } });
      rpc(20403, P.W().s(1, P.W().v(1, players === 3 ? 4002 : 4001).v(2, long ? 1 : 0)
        .v(3, 7).v(4, 1).v(6, 1).bytes()).bytes());
      const deadline = Date.now() + 80_000;
      while ((!session.paipu.size || live.at(-1)?.[0] !== stopType) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 8));
      }
      assert.equal(session.paipu.size, 1);
      const listRow = P.dict(rpc(20801, P.W().v(5, -1).bytes())[2]);
      assert.equal(listRow[3], long ? 1 : 0);
      const result = rpc(20901, P.W().s(1, P.fromUtf8(listRow[8])).bytes());
      const hands = binary(result[3]).filter(([field]) => field === 7);
      assert.ok(hands.length >= 1);
      assert.equal(live.length, hands.length * 2);
      hands.forEach(([, , hand], index) => {
        const steps = binary(hand).filter(([field]) => field === 1).map(([, , step]) => P.dict(step));
        const [startStep] = steps.filter(step => step[101] === startType);
        const [stopStep] = steps.filter(step => step[101] === stopType);
        const start = decode(startType, startStep[startType - 1000]);
        const stop = decode(stopType, stopStep[stopType - 1000]);
        assert.equal(start.duiCardsStrEncode, live[2 * index][1].duiCardsStrEncode);
        assert.equal(start.duiCardsStrSaltEncode, live[2 * index][1].duiCardsStrSaltEncode);
        assert.equal(stop.duiCardsStr, live[2 * index + 1][1].duiCardsStr);
        assert.equal(stop.duiCardsStrSalt, live[2 * index + 1][1].duiCardsStrSalt);
        assert.deepEqual(stop.duiCards, live[2 * index + 1][1].duiCards);
        assert.equal(stop.duiCards.length, players === 3 ? 108 : 136);
        assert.equal(new Set(stop.duiCards).size, stop.duiCards.length);
        assert.equal(hash(stop.duiCardsStr + stop.duiCardsStrSalt), start.duiCardsStrEncode);
        assert.equal(hash(stop.duiCardsStrSalt), start.duiCardsStrSaltEncode);
      });
    });
  }
}

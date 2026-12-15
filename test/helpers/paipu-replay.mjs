import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as R from '../../mockjs/browser_entry.mjs';
import { createPaipuStore } from '../../mockjs/paipu.mjs';
await import('../../mock/proto.js');
await import('../../mock/data.js');
await import('../../mock/userdata.js');
await import('../../mock/server.js');

const { proto: P, server } = globalThis.__mj;
server.quiet(true);
const fields = (bytes, n) => P.parse(bytes).filter(([f]) => f === n).map(([, , v]) => v);

const A = R.PlayAction;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const sort = (ids) => [...ids].sort((a, b) => a - b);
const kind = (id) => Math.floor(id / 10);
function checkHand(steps, authoritative, coverage) {
  let players, previous, special = null, startScores, start, wireDora, rinshanPending = null;
  const remove = (p, id) => {
    assert.ok(p.hand.includes(id), `seat ${p.seat} did not hold physical tile ${id}`);
    p.hand.splice(p.hand.indexOf(id), 1);
  };
  const completeSpecial = (robbed) => {
    if (!special) return;
    const { seat, card, action } = special;
    const p = players[seat];
    if (robbed) {
      remove(p, card);
      coverage.add(`rob-${action}`);
    } else if (action === A.AnGang) {
      const four = p.hand.filter((id) => kind(id) === kind(card));
      assert.equal(four.length, 4);
      four.forEach((id) => remove(p, id));
      p.melds.push({ type: 'ankan', tiles: four, from: undefined });
    } else if (action === A.PengGang) {
      const meld = p.melds.find((m) => m.type === 'pon' && kind(m.tiles[0]) === kind(card));
      assert.ok(meld);
      remove(p, card);
      meld.type = 'kan';
      meld.tiles.push(card);
    } else {
      assert.equal(action, A.BaBei);
      remove(p, card);
      p.melds.push({ type: 'babei', tiles: [card], from: undefined });
    }
    special = null;
  };
  const compare = (actual, { hands = true } = {}) => {
    assert.deepEqual(players.map((p) => p.discards), actual.players.map((p) => p.discards));
    assert.deepEqual(players.map((p) => p.melds.map((m) => ({ ...m, tiles: sort(m.tiles) }))),
      actual.players.map((p) => p.melds.map((m) => ({ type: m.type, from: m.from, tiles: sort(m.tiles) }))));
    if (hands) assert.deepEqual(players.map((p) => sort(p.hand)), actual.players.map((p) => sort(p.hand)));
  };
  steps.forEach((step, i) => {
    const type = step[101];
    const bytes = step[type - 1000];
    assert.ok(bytes instanceof Uint8Array);
    const m = R.decodeMsg(R.MSG_NAME[type], bytes);
    const observed = authoritative[i];
    assert.equal(type, observed.type, `notification order at frame ${i}`);
    assert.ok(step[102] > 0);
    if (i) assert.ok(step[102] >= steps[i - 1][102]);
    // Compare the complete engine event, then separately reconstruct state below.
    assert.deepEqual(bytes, observed.bytes);
    if (type === R.RiichiMsg.ENtfGameStart) {
      start = m;
      coverage.add('wind-' + m.changWind);
      players = m.userInfos.map((u) => ({ seat: u.seat, hand: [...u.handCards], discards: [], melds: [], riichiPending: false, score: Number(u.score) }));
      startScores = players.map((p) => p.score);
      assert.deepEqual(startScores, observed.players.map((p) => p.score));
      wireDora = [m.baoPreCard];
      compare(observed);
    } else if (type === R.RiichiMsg.ENtfSendCard) {
      assert.equal(rinshanPending == null || rinshanPending === m.seat, true);
      rinshanPending = null;
      const drawn = m.userInfos.find((u) => u.seat === m.seat).card;
      assert.ok(drawn);
      players[m.seat].hand.push(drawn);
      if (m.baoPreCard) wireDora.push(m.baoPreCard);
      assert.deepEqual(wireDora, observed.announced);
      compare(observed);
    } else if (type === R.RiichiMsg.ENtfPlayCard) {
      coverage.add(`play-${m.action}`);
      if (m.action === A.Normal || m.action === A.Riichi) {
        const p = players[m.seat];
        remove(p, m.card);
        p.discards.push(m.card);
        previous = { seat: m.seat, card: m.card };
        if (m.action === A.Riichi) {
          p.riichiPending = true;
          p.score -= 1000;
        }
      } else special = m;
      assert.deepEqual(players.map((p) => p.score), observed.players.map((p) => p.score));
      compare(observed);
    } else if (type === R.RiichiMsg.ENtfQiangCard) {
      coverage.add(`claim-${m.action}`);
      if ([A.Chi, A.Peng, A.MingGang].includes(m.action)) {
        const p = players[m.seat];
        for (const tile of m.otherCards) remove(p, tile);
        assert.equal(players[previous.seat].discards.pop(), previous.card);
        p.melds.push({ type: m.action === A.Chi ? 'chi' : m.action === A.Peng ? 'pon' : 'kan',
          from: previous.seat, tiles: [...m.otherCards, previous.card] });
        if (m.action === A.MingGang) rinshanPending = m.seat;
        compare(observed);
      } else if (m.action === A.Hu) {
        if (special) completeSpecial(true);
        else if (previous && players[previous.seat].riichiPending) {
          players[previous.seat].score += 1000;
          players[previous.seat].riichiPending = false;
        }
        compare(observed);
      }
    } else if (type === R.RiichiMsg.ENtfQiangCardEnd) {
      if (!special && previous) players[previous.seat].riichiPending = false;
      if (special && m.action === A.Guo) completeSpecial(false);
    } else if (type === R.RiichiMsg.ENtfGameStop) {
      compare(observed);
      assert.equal(special, null);
      assert.equal(rinshanPending, null);
      coverage.add(`stop-${m.stopType}-${m.liuJuType || 0}-${m.huSeats.length}`);
      assert.deepEqual(m.baoPreCards, observed.dora);
      assert.deepEqual(m.userInfos.map((p) => Number(p.score)), observed.settled);
      assert.deepEqual(m.userInfos.map((p) => Number(p.changeScore)), observed.settled.map((score, seat) => score - startScores[seat]));
      assert.deepEqual(m.userInfos.map((p) => sort(p.handCards)), players.map((p) => sort(p.hand)));
      assert.deepEqual(m.userInfos.map((p) => [...p.baBeiCards]), players.map((p) => p.melds.filter((meld) => meld.type === 'babei').map((meld) => meld.tiles[0])));
      assert.deepEqual(m.userInfos.map((p) => p.doorCardsInfos.map((d) => sort(d.cards))),
        players.map((p) => p.melds.filter((meld) => meld.type !== 'babei').map((meld) => sort(meld.tiles))));
      assert.equal(hash(m.duiCardsStrSalt), start.duiCardsStrSaltEncode);
      assert.equal(hash(m.duiCardsStr + m.duiCardsStrSalt), start.duiCardsStrEncode);
      assert.equal(new Set(m.duiCards).size, m.duiCards.length);
    }
  });
}

// Capture the authority at notification boundaries, not from the persisted
// bytes. GameStop precedes the commit of its scores in finishHand.
export async function replayMatch(t, { n = 4, seed, long = false, arrange }) {
  const saved = { ...server.config };
  Object.assign(server.config, { seed, matchDelay: 0, engineStartDelay: 0, speed: 0, autoHuman: true, matchLengthExplicit: false });
  const s = server.createSession();
  t.after(() => { s.destroy(); Object.assign(server.config, saved); });
  s.paipu = createPaipuStore();
  s.resume({ readyState: 1, _deliver() {} });
  const snapshots = [], done = Promise.withResolvers();
  const send = R.RiichiSession.prototype.send;
  t.mock.method(R.RiichiSession.prototype, 'send', function(type, payload, full) {
    const e = this.engine;
    if (type === 1001) snapshots.push([]);
    if (type >= 1001 && type <= 1008) snapshots.at(-1).push({
      type, bytes: Uint8Array.from(R.encodeMsg(R.MSG_NAME[type], full || payload)),
      dora: e.doraIndicators.slice(),
      announced: Array.from({ length: e._announcedDora }, (_, i) => i ? e.kanDoraIndicator(i) : e.doraIndicators[0]),
      players: e.players.map(p => ({
        score: p.score, hand: p.hand.slice(), melds: structuredClone(p.melds), discards: p.discards.slice()
      })),
    });
    return send.call(this, type, payload, full);
  });
  const finish = R.GameEngine.prototype.finishHand;
  t.mock.method(R.GameEngine.prototype, 'finishHand', async function(...args) {
    const stop = snapshots.at(-1).at(-1);
    assert.equal(stop.type, 1008);
    await finish.apply(this, args);
    stop.settled = this.scores.slice();
  });
  const start = R.GameEngine.prototype.start;
  t.mock.method(R.GameEngine.prototype, 'start', async function() {
    try {
      if (arrange) arrange.call(this);
      await start.call(this);
      done.resolve();
    } catch (error) {
      done.reject(error);
      throw error;
    }
  });
  const rpc = (id, payload) => server.dispatch(s, P.W().v(2, id).v(11, id).s(3, payload).bytes()).map(P.dict);
  const params = P.W().v(1, n === 3 ? 4002 : 4001).v(2, long ? 1 : 0).v(3, 7).v(4, 1).v(6, 1).bytes();
  rpc(20403, P.W().s(1, params).bytes());
  await done.promise;
  assert.equal(s.paipu.size, 1);
  const [entry] = s.paipu.list({});
  assert.equal(entry.summary.subType, long ? 1 : 0);
  const [response] = rpc(20901, P.W().s(1, entry.paipuId).bytes());
  assert.equal(response[2], 20902);
  const hands = fields(P.dict(response[3])[3], 7);
  assert.equal(hands.length, snapshots.length);
  const coverage = new Set();
  let last, frames = 0;
  hands.forEach((hand, i) => {
    const steps = fields(hand, 1).map(P.dict);
    assert.equal(steps.length, snapshots[i].length);
    frames += steps.length;
    checkHand(steps, snapshots[i], coverage);
    assert.equal(steps.at(-1)[101], 1008);
    last = R.decodeMsg('NtfGameStop', steps.at(-1)[8]);
    assert.equal(Boolean(last.isFinal), i === hands.length - 1);
  });
  assert.deepEqual(last.userInfos.map(p => Number(p.score)), entry.summary.users.map(u => u.score));
  if (long) assert.ok(coverage.has('wind-1'), 'the South fixture must reach the South round');
  t.diagnostic(n + 'p hands=' + hands.length + ' frames=' + frames + ' ' + [...coverage].sort().join(' '));
  return { stop: last, coverage };
}

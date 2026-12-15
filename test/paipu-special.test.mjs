// Deterministic, legal fixtures. Change the shuffler input and choose only
// offered actions; do not inject hands, melds, notifications or outcomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWall } from '../mockjs/tiles.mjs';
import { PlayAction as A, LiuJuType as L } from '../mockjs/browser_entry.mjs';
import { replayMatch } from './helpers/paipu-replay.mjs';

// Turn a requested prefix (kinds, not copies) into Fisher-Yates draws over
// the actual deck, reserving the first rinshan tile before filling gaps.
function programmedWall({ hands, draw, rinshan, n = 4 }) {
  const { tiles } = buildWall({ sanma: n === 3 });
  const pool = tiles.slice(), wall = Array(tiles.length);
  function reserve(index, kinds) {
    for (const k of kinds) {
      if (k == null) { index++; continue; }
      const at = pool.findIndex(id => Math.floor(id / 10) === k);
      assert.notEqual(at, -1, 'unavailable tile ' + k);
      wall[index++] = pool.splice(at, 1)[0];
    }
  }
  for (const [seat, hand] of Object.entries(hands)) {
    assert.equal(hand.length, 13);
    reserve(seat * 13, hand);
  }
  reserve(13 * n, draw);
  for (const [i, kind] of [rinshan].flat().filter(Boolean).entries()) reserve(tiles.length - 11 - i, [kind]);
  for (let i = 0; i < wall.length; ++i) wall[i] ??= pool.shift();
  let i = wall.length;
  return () => {
    const index = tiles.indexOf(wall[--i]);
    assert.ok(index >= 0 && index <= i);
    [tiles[index], tiles[i]] = [tiles[i], tiles[index]];
    return (index + 0.5) / (i + 1);
  };
}

const openWait = [45, 45, 45, 21, 22, 23, 24, 25, 26, 31];
const firstRon = [11, 12, 21, 22, 23, 24, 25, 26, 45, 45, 45, 31, 31];
const secondRon = [11, 12, 34, 35, 36, 37, 38, 39, 46, 46, 46, 32, 32];
const orphans = [19, 19, 21, 29, 31, 39, 41, 42, 43, 44, 45, 46, 47]; // waits only on 1m
const pon = [13, 13, ...openWait, 39];
const triple = [11, 12, 31, 32, 33, 34, 35, 36, 47, 47, 47, 23, 23];
const northWait = [21, 22, 23, 24, 25, 26, 31, 32, 33, 45, 45, 45, 44];
const quiet = [21, 22, 23, 24, 25, 26, 31, 32, 33, 34, 35, 36, 41];
const openTurns = [[0, A.Normal], [1, A.Normal, 39], [2, A.Normal], [3, A.Normal], [0, A.Normal], [1, A.PengGang]];
const closed = [22, 23, 24, 25, 26, 27, 28, 32, 33, 34, 35, 36, 37];
const allSeats = fn => Array.from({ length: 4 }, (_, i) => fn(i));
const longDraw = [12, 13, 14, 15];
const nagashi = [11, 19, 21, 29, 31, 39, 41, 42, 43, 44, 45, 46, 47, 11, 19, 21, 29, 31];
const cases = [
  { title: 'four first winds', hands: allSeats(() => quiet), draw: [42, 42, 42, 42],
    turns: allSeats(s => [s, A.Normal]), drawType: L.SiFengLianDa },
  { title: 'four declarations and final stick award', hands: allSeats(() => quiet), draw: [42, 43, 44, 45],
    turns: allSeats(s => [s, A.Riichi]), drawType: L.SiJiaLiZhi },
  { title: 'four separate closed kans, fourth replacement and unclaimed discard',
    hands: allSeats(s => [11 + s, 11 + s, 11 + s, ...closed.slice(0, 10)]), draw: [11, 12, 13, 14], rinshan: [47, 46, 45, 44],
    turns: allSeats(s => [[s, A.AnGang], [s, A.Normal]]).flat(), drawType: L.SiGang },
  { title: 'nine terminals on a non-dealer draw',
    hands: {0: quiet, 1: [19, 21, 29, 31, 39, 41, 42, 43, 22, 23, 24, 25, 26]}, draw: [47, 44],
    turns: [[0, A.Normal]], drawType: L.JiuZhongJiuPai },
  { title: 'wall exhausted', hands: allSeats(() => closed), draw: longDraw,
    turns: Array.from({ length: 70 }, (_, i) => [i % 4, A.Normal]), drawType: L.HuangPai, nagashi: [] },
  { title: 'nagashi mangan', hands: allSeats(() => closed),
    draw: Array.from({ length: 70 }, (_, i) => i % 4 === 0 ? nagashi[i / 4] : longDraw[i]),
    turns: Array.from({ length: 70 }, (_, i) => [i % 4, A.Normal]), drawType: L.HuangPai, nagashi: [0] },
  { title: 'chi, legal discard and a later tsumo', hands: {1: [11, 12, ...openWait, 39], 2: quiet, 3: quiet},
    draw: [13, 47, 42, 43, 31], turns: [[0, A.Normal], [1, A.Normal, 39], [2, A.Normal], [3, A.Normal], [0, A.Normal], [1, A.Hu]],
    winners: [1], call: A.Chi },
  { title: 'ron cancels the declaring discard and refunds its deposit',
    hands: {0: quiet, 1: firstRon}, draw: [13], turns: [[0, A.Riichi]], winners: [1], call: A.Hu },
  { title: 'double ron', hands: {1: firstRon, 2: secondRon}, draw: [13], turns: [[0, A.Normal]], winners: [1, 2], call: A.Hu },
  { title: 'triple ron', hands: {1: firstRon, 2: secondRon, 3: triple}, draw: [13], turns: [[0, A.Normal]], winners: [1, 2, 3], call: A.Hu },
  { title: 'kokushi robs a closed kan', hands: {0: [11, 11, 11, ...openWait], 1: orphans}, draw: [11],
    turns: [[0, A.AnGang]], winners: [1], rob: A.AnGang },
  { title: 'closed kan and rinshan', hands: {0: [11, 11, 11, ...openWait]}, draw: [11], rinshan: 31,
    turns: [[0, A.AnGang], [0, A.Hu]], winners: [0] },
  { title: 'open kan and rinshan', hands: {1: [13, 13, 13, ...openWait]}, draw: [13], rinshan: 31,
    turns: [[0, A.Normal], [1, A.Hu]], winners: [1], call: A.MingGang },
  { title: 'pon upgraded to added kan and rinshan', hands: {1: pon, 2: quiet, 3: quiet}, draw: [13, 47, 42, 43, 13], rinshan: 31,
    turns: [...openTurns, [1, A.Hu]], winners: [1], call: A.Peng },
  { title: 'ron after passing the pon tile, then clearing temp furiten', hands: {1: pon, 2: secondRon, 3: quiet},
    draw: [13, 47, 42, 43, 13], turns: openTurns, winners: [2], call: A.Peng, rob: A.PengGang },
  { title: 'North pull and replacement win', n: 3, hands: {0: quiet}, draw: [44], rinshan: 41,
    turns: [[0, A.BaBei], [0, A.Hu]], winners: [0] },
  { title: 'robbed North', n: 3, hands: {0: quiet, 1: northWait}, draw: [44], turns: [[0, A.BaBei]], winners: [1], rob: A.BaBei },
];

for (const spec of cases) test('replay through 20901: ' + spec.title, { timeout: 30000 }, async t => {
  const turns = spec.turns.slice();
  const log = [];
  function arrange() {
    this.log = message => log.push(message);
    this.maxHands = 1;
    this.startDealer = this.dealerSeat = 0;
    this.rng = programmedWall(spec);
    this.aiTurn = (seat, drew, can) => {
      assert.ok(turns.length, 'unexpected extra turn');
      const [expected, action, kind] = turns.shift();
      assert.equal(seat, expected);
      assert.ok(can.includes(action), 'not offered: ' + action);
      const p = this.players[seat];
      return { action, card: kind ? p.hand.find(id => Math.floor(id / 10) === kind) : p.drawnTile };
    };
    this.aiClaim = (seat, from, card, can) => {
      const action = spec.call;
      if (action == null || !can.includes(action) || from !== 0 || this.xunNum !== 1) return null;
      if (action === A.Hu && !spec.winners.includes(seat)) return null;
      if (action !== A.Hu && seat !== 1) return null;
      if (action === A.Chi) return { action, otherCards: this.chiTiles(this.players[seat], card) };
      const otherCards = this.players[seat].hand.filter(id => Math.floor(id / 10) === Math.floor(card / 10));
      return { action, otherCards: action === A.Hu ? [] : otherCards };
    };
  }
  const { stop, coverage } = await replayMatch(t, { n: spec.n, seed: 111, arrange });
  assert.equal(turns.length, 0);
  if (spec.rob) {
    assert.ok(coverage.has('rob-' + spec.rob));
    const event = log.find(line => line.includes('[win]'));
    assert.match(event, spec.rob === A.BaBei ? /\(robbed North\)/ : /\(chankan\)/);
  }
  assert.equal(stop.isFinal, true);
  assert.deepEqual(stop.huSeats, spec.winners || []);
  assert.equal(stop.liuJuType, spec.drawType || 0);
  assert.deepEqual(stop.liuJuManGuanSeats, spec.nagashi || []);
  if (spec.call != null) assert.ok(coverage.has('claim-' + spec.call));
});

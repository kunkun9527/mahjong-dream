import test from 'node:test';
import assert from 'node:assert/strict';
import { property } from './helpers/gameplay-property.mjs';
import { engineFixture, tiles } from './helpers/riichi-fixtures.mjs';
import { calcWin } from '../mockjs/ai.mjs';
import { RiichiMsg, LiuJuType } from '../mockjs/proto_enum.mjs';

const integer = (random, n) => Math.floor(random() * n);
const count = (random) => 3 + integer(random, 2);
const length = (random) => random() < 0.5 ? 'east' : 'hanchan';

test('property: exhaustive draw transfers the size-specific noten pool, preserves total, and publishes the authoritative scores', async () => {
  await property({ seed: 0x71A01, samples: 100,
    generate(random) {
      const n = count(random);
      return { n, mask: integer(random, 2 ** n), honor: integer(random, 5), matchLength: length(random) };
    },
    shrink: (s) => s.honor ? [{ ...s, honor: 0 }] : [],
    async check({ n, mask, honor, matchLength }) {
      const { engine, frames } = engineFixture({ players: n, maxHands: 1, matchLength });
      const before = engine.scores.slice();
      engine.honba = honor;
      const tenpai = before.map((_, s) => !!(mask & (1 << s)));
      const ready = tenpai.filter(Boolean).length;
      const pool = ready > 0 && ready < n ? (n === 3 ? 2000 : 3000) : 0;
      await engine.endHand({ type: 'draw', liuJuType: LiuJuType.HuangPai, tenpai });
      const after = before.map((v, s) => v + (pool ? tenpai[s] ? pool / ready : -pool / (n - ready) : 0));
      assert.deepEqual(engine.scores, after);
      assert.equal(after.reduce((a, b) => a + b), before.reduce((a, b) => a + b));
      assert.deepEqual(frames.find(({ event }) => event === RiichiMsg.ENtfGameStop).payload.userInfos.map(p => p.score), after);
      assert.equal(engine.honba, honor + 1);
      assert.equal(engine.dealerSeat, tenpai[0] ? 0 : 1);
    } });
});

test('property: multi-ron gives exactly one honba and riichi-stick award, ordered after discarder', async () => {
  await property({ seed: 0x71A02, samples: 100,
    generate(random) {
      const n = count(random);
      return { n, loser: integer(random, n), distance: 2 + integer(random, n - 2), honba: integer(random, 6), sticks: integer(random, 5) };
    },
    shrink: (s) => s.honba > 1 || s.sticks > 1 ? [{ ...s, honba: Math.min(1, s.honba), sticks: Math.min(1, s.sticks) }] : [],
    async check({ n, loser, distance, honba, sticks }) {
      const { engine } = engineFixture({ players: n, maxHands: 1 });
      engine.honba = honba;
      engine.riichiSticks = sticks;
      const winners = [(loser + 1) % n, (loser + distance) % n];
      const first = winners[0];
      const win = { isAgari: true, hasYaku: true, han: 1, fu: 30, ten: 1000, yakuman: 0, yaku: { '立直': '1飜' }, oya: [1500], ko: [1000] };
      const before = engine.scores.slice();
      const award = (n - 1) * honba * 100;
      await engine.endHand({ type: 'ron', loser, winners, card: 121, wins: new Map(winners.map(s => [s, win])) });
      assert.deepEqual(engine.scores, before.map((score, s) => score + (s === loser ? -2000 - award :
        s === first ? 1000 + award + sticks * 1000 : s === winners[1] ? 1000 : 0)));
      assert.equal(engine.riichiSticks, 0);
    } });
});

test('property: abortive draw neither pays tenpai nor advances the dealer; normal extension preserves dealer continuation', async () => {
  await property({ seed: 0x71A03, samples: 100,
    generate(random) {
      const n = count(random);
      return { n, matchLength: length(random), dealer: integer(random, n), ju: integer(random, n), honba: integer(random, 10), extension: random() < 0.5 };
    },
    shrink: (s) => s.honba ? [{ ...s, honba: 0 }] : [],
    async check({ n, matchLength, dealer, ju, honba, extension }) {
      const { engine } = engineFixture({ players: n, matchLength });
      const threshold = n === 3 ? 40000 : 30000;
      engine.dealerSeat = dealer;
      engine.roundWind = engine.regularWinds + Number(extension);
      engine.juNum = ju;
      engine.honba = honba;
      engine.players[dealer].score = threshold;
      const before = engine.players.map(p => p.score);
      if (extension) assert.equal(engine.decideGameOver(true, before, { multiRonDealerContinuation: true }), false);
      await engine.abortiveDraw(LiuJuType.JiuZhongJiuPai, dealer);
      assert.deepEqual(engine.scores, before);
      assert.equal(engine.dealerSeat, dealer);
      assert.equal(engine.juNum, ju);
      assert.equal(engine.honba, honba + 1);
      assert.equal(engine.matchOver, false);
    } });
});

test('property: open chi containing the ron tile never manufactures wait fu', async () => {
  await property({ seed: 0x71A04, samples: 18,
    generate(random) {
      const order = ['m', 'p', 's'];
      const offset = integer(random, 3);
      return { suits: order.map((_, i) => order[(i + offset) % 3]), mirror: random() < 0.5 };
    },
    shrink: () => [],
    check({ suits: [a, b, c], mirror }) {
      const [wait, chi] = mirror ? ['23', '345'] : ['56', '345'];
      const hand = tiles(`${wait}${a}111${b}678${c}55z`);
      const ronTile = tiles(`4${a}`)[0] + 1;
      const result = calcWin(hand, [{ type: 'chi', tiles: tiles(`${chi}${a}`) }], new Set(), { ronTile, haidi: true, roundWind: 1, seatWind: 2 });
      assert.equal(result.hasYaku, true);
      assert.equal(result.fu, 30);
      assert.equal(result.ten, 1000);
    } });
});

test('property: only a committed draw clears temporary furiten; riichi and river furiten survive either draw source', async () => {
  await property({ seed: 0x71A05, samples: 100,
    generate(random) {
      const n = count(random);
      return { n, seat: integer(random, n), mode: integer(random, 4), locked: random() < 0.5, river: random() < 0.5 };
    },
    shrink: (s) => s.seat ? [{ ...s, seat: 0 }] : [],
    async check({ n, seat, mode, locked, river }) {
      const { engine } = engineFixture({ players: n });
      const p = engine.players[seat];
      p.riichiFuriten = locked;
      p.tempFuriten = true;
      p.waits = [41, 45];
      p.discardKinds = new Set([river ? 45 : 46]);
      engine.wall = mode === 2 ? [] : [221];
      engine.remain = engine.wall.length;
      engine.replacements = mode === 3 ? [] : [222];
      let exhausted = 0;
      engine.exhaustiveDraw = async () => { exhausted++; };
      engine.awaitTurn = async () => {};
      if (mode === 0) {
        await engine.turnDraw(seat);
      } else {
        assert.equal(await engine.drawReplacement(seat), mode === 1);
      }
      assert.equal(exhausted, Number(mode >= 2));
      assert.equal(p.hand.length, Number(mode < 2));
      assert.deepEqual(engine.furitenTypes(p), [...(locked ? [0] : []), ...(mode >= 2 ? [1] : []), ...(river ? [2] : [])]);
    } });
});

test('property: formal tenpai rejects a fifth copy in one’s own tiles, not a wait exhausted by public opponents', async () => {
  await property({ seed: 0x71A06, samples: 100,
    generate(random) {
      const start = integer(random, 7);
      return { players: count(random), ranks: Array.from({ length: 5 }, (_, i) => 1 + (start + i) % 7), offset: integer(random, 4) };
    },
    shrink: (s) => s.offset ? [{ ...s, offset: 0 }] : [],
    check({ players, ranks, offset }) {
      const { engine } = engineFixture({ players });
      const melds = ranks.slice(0, 4).map(rank => ({ type: 'pon', tiles: [0, 1, 2].map(i => 400 + 10 * rank + 1 + ((offset + i) % 4)), from: 1 }));
      const exhaustedOwn = 400 + 10 * ranks[0] + 1 + ((offset + 3) % 4);
      const foreignKind = 400 + 10 * ranks[4];
      engine.players[1].discards = [foreignKind + 1, foreignKind + 2, foreignKind + 3];
      assert.equal(engine.isFormalTenpaiHand([exhaustedOwn], melds), false);
      assert.equal(engine.isFormalTenpaiHand([foreignKind + 4], melds), true);
    } });
});

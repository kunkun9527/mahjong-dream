import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, seatLayouts, ratioStat, pairedStat, routeAiMethods } from '../tools/ai_benchmark.mjs';

test('benchmark: 3p/4p layouts do not repeat, both groups are balanced across seats, and 3p covers both the majority and the minority', () => {
  for (const n of [3, 4]) {
    const layouts = seatLayouts(n);
    assert.equal(layouts.length, 6);
    assert.equal(new Set(layouts.map((l) => l.join(''))).size, 6);
    for (let seat = 0; seat < n; seat++) assert.equal(layouts.reduce((sum, l) => sum + l[seat], 0), 3);
    for (const l of layouts) assert.ok(Math.abs(l.reduce((sum, side) => sum + side, 0) * 2 - n) <= 1);
  }
  assert.throws(() => seatLayouts(2), /players/);
});

test('benchmark: the dynamic meld helper of the legacy entry also uses the old strategy and does not pollute new seats', () => {
  const engine = {
    marker: 17,
    aiTurn(seat) { return ['new-turn', this.marker, this.aiClaimByPolicy(seat)]; },
    aiClaim(seat) { return ['new-claim', this.aiClaimByPolicy(seat)]; },
    aiClaimByPolicy(seat) { return ['new-policy', seat]; },
  };
  const old = {
    aiTurn(seat) { return ['old-turn', this.marker, this.aiClaimByPolicy(seat)]; },
    aiClaim(seat) { return ['old-claim', this.aiClaimByPolicy(seat)]; },
    aiClaimByPolicy(seat) { return ['old-policy', seat]; },
  };
  routeAiMethods(engine, [{ old: false }, { old: true }], old);
  assert.deepEqual(engine.aiTurn(1), ['old-turn', 17, ['old-policy', 1]]);
  assert.deepEqual(engine.aiClaim(1), ['old-claim', ['old-policy', 1]]);
  assert.deepEqual(engine.aiTurn(0), ['new-turn', 17, ['new-policy', 0]]);
  assert.deepEqual(engine.aiClaim(0), ['new-claim', ['new-policy', 0]]);
});

test('benchmark: standard errors are clustered by seed, so copying the same position does not falsely shrink them', () => {
  const samples = [{ seed: 1, num: 10, den: 1 }, { seed: 2, num: 30, den: 1 }];
  const stat = ratioStat(samples);
  assert.equal(stat.value, 20);
  assert.equal(stat.se, 10);
  assert.equal(ratioStat([...samples, ...samples]).se, stat.se);
  assert.deepEqual(pairedStat([10, 30]), { mean: 20, se: 10, lo: 0.3999999999999986, hi: 39.6, k: 2 });
  assert.equal(ratioStat([samples[0]]).se, null);
  assert.equal(pairedStat([10]).lo, null);
});

import { rosterId, stylePairs, addHand } from '../tools/ai_benchmark.mjs';
import { npcById } from '../mockjs/npc_roster.mjs';

test('benchmark: four distinct warriors per layout, complement and shard invariant, uniform over 19 seeds', () => {
  for (const n of [3, 4]) {
    const games = [];
    for (let seed = 11; seed < 30; seed++) {
      for (const [rot, layout] of seatLayouts(n).entries()) {
        const seats = layout.map((side, seat) => {
          const npc = rosterId(seed, rot, seat);
          assert.equal(npc, rosterId(seed, 5 - rot, seat));
          return { seat, npc: side ? null : npc, label: side ? 'basic' : 'npc:basic',
            place: seat + 1, delta: seat * 500 + side * 100, hands: 1, wins: 0, dealIn: 0, riichi: 0, open: 0, points: 0 };
        });
        assert.equal(new Set(seats.map(({ seat }) => npcById(rosterId(seed, rot, seat)).warrior)).size, n);
        games.push({ seed, rot, seats });
      }
    }
    const pairs = stylePairs(games, 'npc:basic');
    assert.equal(Object.keys(pairs).length, 19);
    for (const row of Object.values(pairs)) {
      assert.equal(row.delta.n, n * 3);
      assert.equal(row.delta.value, -100);
      assert.equal(row.lossUpper95, 100);
      assert.equal(row.styled.points, null);
    }
    assert.throws(() => stylePairs(games.slice(1), 'npc:basic'), /incomplete/);
  }
});

test('benchmark: count double ron per winner but once for the loser, exclude closed kans and honba', () => {
  const tally = Array.from({ length: 3 }, () => ({ hands: 0, wins: 0, tsumo: 0, dealIn: 0, riichi: 0, open: 0, points: 0 }));
  const userInfos = tally.map((_, seat) => ({ seat, alreadyRiichi: seat === 1,
    doorCardsInfos: [{ qiangSeat: seat === 2 ? 0 : seat }], yiFanChangeDian: [-5000, 3000, 2000][seat], changeScore: -1000 }));
  addHand(tally, { userInfos, huSeats: [1, 2], huCardSeat: 0 });
  assert.deepEqual(tally[0], { hands: 1, wins: 0, tsumo: 0, dealIn: 1, riichi: 0, open: 0, points: 0 });
  assert.deepEqual(tally[1], { hands: 1, wins: 1, tsumo: 0, dealIn: 0, riichi: 1, open: 0, points: 3000 });
  assert.equal(tally[2].open, 1);
  assert.equal(tally[2].points, 2000);
});

test('benchmark: only the old styled seat sees the baseline roster, new and neutral seats are isolated', async () => {
  const { parseLabel, seatStyle } = await import('../tools/ai_benchmark.mjs');
  const getOld = id => ({ style: { id, source: 'prior' } });
  assert.deepEqual(seatStyle(parseLabel('old:npc:advanced'), 2, getOld), { id: 2, source: 'prior' });
  assert.equal(seatStyle(parseLabel('npc:advanced'), 2, getOld), npcById(2).style);
  assert.equal(seatStyle(parseLabel('old:advanced'), 2, getOld), null);
  assert.throws(() => seatStyle(parseLabel('old:npc:advanced'), 2, null));
  assert.throws(() => parseLabel('npc:old:advanced'));
});

test('benchmark: paired summaries keep encounter order, missing labels and legacy schemas', () => {
  const labels = ['intermediate', 'basic'];
  const seat = (label, delta, place) => ({ seat: 0, label, delta, place, dealIn: 0, hands: 1, wins: 0 });
  const games = [
    { seed: 3, seats: [seat(labels[0], 1e16, 1), seat(labels[1], -17, 2)] },
    { seed: 1, seats: [seat(labels[0], 9, 2), seat('ignored', 123, 1)] },
    { seed: 3, seats: [seat(labels[0], 1, 3), seat(labels[0], -1e16, 2)] },
    { seed: 2, seats: [] },
  ];
  const { out, samples } = summarize({ schema: 3, labels }, games, {});
  assert.equal(samples.length, 6);
  assert.deepEqual(out.paired, {
    delta: pairedStat([9, 0, 17]),
    place: pairedStat([2, 0, 0]),
    perSeedDelta: { 1: 9, 2: 0, 3: 17 },
  });
});

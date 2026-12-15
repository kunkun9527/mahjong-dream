// Search correctness and whole-decision budget of the advanced AI: a hypothetical draw deducts the remaining count, riichi legality, kokushi risk,
// deterministic fallback on budget exhaustion, and the hidden-field trap installed before the first evaluation.
import test from 'node:test';
import assert from 'node:assert/strict';

import { NPCS } from '../mockjs/npc_roster.mjs';
import { GameEngine } from '../mockjs/engine.mjs';
import { PlayAction } from '../mockjs/proto_enum.mjs';
import { tileId } from '../mockjs/tiles.mjs';
import { calcWin } from '../mockjs/ai.mjs';
import {
  chooseDiscardByPolicy, claimPolicy, createDecisionBudget, makeSearch, publicContext, readThreats, riichiPolicy,
} from '../mockjs/riichi_ai_policy.mjs';
import { kokushiModel } from '../mockjs/riichi_ai_read.mjs';

function makeTiles(groups) {
  const copies = new Map();
  return groups.flatMap(([suit, ranks]) => ranks.map((rank) => {
    const key = suit * 10 + rank;
    const copy = (copies.get(key) || 0) + 1;
    copies.set(key, copy);
    return tileId(suit, rank, copy);
  }));
}

function makePlayer(seat, hand = [], score = 25_000) {
  return {
    seat, isHuman: false, score, timeBank: 0,
    hand: hand.slice(), melds: [], discards: [], discardClaimed: false, discardKinds: new Set(),
    riichi: false, doubleRiichi: false, riichiTurn: -1, riichiPending: false, ippatsu: false, menzen: true,
    waits: [], waitTiles: [], tempFuriten: false, riichiFuriten: false,
    drawnTile: hand.at(-1) ?? null, rinshan: false, pao: {},
  };
}

function makeEngine(players, options = {}) {
  const engine = new GameEngine({ players: players.length, speed: 0, aiLevel: 'advanced', ...options });
  engine.players = players;
  engine.akaSet = new Set();
  engine.doraIndicators = [];
  engine.uraIndicators = [];
  engine.roundWind = 1;
  engine.juNum = 0;
  engine.dealerSeat = 0;
  engine.remain = 40;
  engine.xunNum = 8;
  engine.discardLog = [];
  return engine;
}

function discard(engine, seat, kind, { riichi = false } = {}) {
  const p = engine.players[seat];
  p.discards.push(tileId(Math.floor(kind / 10), kind % 10, 4));
  p.discardKinds.add(kind);
  engine.discardLog.push({ seat, kind, tsumogiri: false, riichi });
  if (riichi) p.riichi = true;
}

const kindOfId = (id) => Math.floor(id / 10);
const idx = (kind) => {
  const suit = Math.floor(kind / 10);
  const rank = kind % 10;
  return suit === 4 ? 27 + rank - 1 : (suit - 1) * 9 + rank - 1;
};

// 123m 456m 789p white tanki (13 tiles).
const WHITE_TANKI = [[1, [1, 2, 3, 4, 5, 6]], [2, [7, 8, 9]], [3, [2, 3, 4]], [4, [5]]];
// 123m 456m 789p 24s 99s: kanchan wait on 3s; menzen with no yaku (only riichi or tsumo wins).
const KANCHAN_NO_YAKU = [[1, [1, 2, 3, 4, 5, 6]], [2, [7, 8, 9]], [3, [2, 4, 9, 9]]];

test('search: hypothetically drawn tiles on the path are deducted from the remaining wait count; the cache key distinguishes drawn tiles', () => {
  const hand = makeTiles(WHITE_TANKI);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  const search = makeSearch(publicContext(engine, 0, null, 'advanced'), [], 900);
  const root = search.tenpaiProfile(hand);
  const after = search.tenpaiProfile(hand, [], [idx(45)]);
  assert.equal(root.ukeire, 3);
  assert.equal(after.ukeire, 2, 'one white has already been drawn');
  assert.equal(search.tenpaiProfile(hand).ukeire, 3, 'the same hand with a different drawn tile does not share the cache');
  // Counter-example: drawing a tile unrelated to the waits does not change the ukeire.
  assert.equal(search.tenpaiProfile(hand, [], [idx(11)]).ukeire, 3);
});

test('valuation: when riichi is illegal (insufficient points), ron ukeire is not counted as riichi; it is counted only when legal', () => {
  const hand = makeTiles(KANCHAN_NO_YAKU);
  const profileOf = (score) => {
    const engine = makeEngine([makePlayer(0, hand, score), makePlayer(1), makePlayer(2), makePlayer(3)]);
    const search = makeSearch(publicContext(engine, 0, null, 'advanced'), [], 900);
    return search.tenpaiProfile(hand);
  };
  const legal = profileOf(25_000);
  const illegal = profileOf(500);
  assert.ok(legal.ronUkeire > 0, 'legal riichi: kanchan no-yaku tenpai can ron');
  assert.equal(illegal.ronUkeire, 0, 'illegal riichi with no-yaku dama: only tsumo is left, ron is not counted');
  assert.ok(illegal.ukeire > 0, 'closed-hand tsumo can still win');
  assert.ok(legal.points > illegal.points, 'legal riichi scores higher');
});

test('read tells: kokushi distinguishes single-wait and 13-sided furiten; having discarded a terminal or nukidora does not mean kokushi is impossible', () => {
  const avail = new Array(34).fill(3);
  const furiten = new Set([idx(25)]);
  const model = kokushiModel({ riichi: true, melds: [], discardKinds: new Set([25]) }, furiten, avail);
  assert.ok(model && model.prior > 0);
  assert.ok(model.hit[idx(41)] > 0 && model.hit[idx(19)] > 0, 'unseen terminal tiles may be a deal-in risk');
  assert.equal(model.hit[idx(15)], 0, 'a middle tile cannot deal in kokushi');
  // An open or closed-kan hand truly cannot be kokushi; North pull is not a meld.
  assert.equal(kokushiModel({ riichi: true, melds: [{ type: 'chi', tiles: [] }], discardKinds: new Set() }, new Set(), avail), null);
  assert.equal(kokushiModel({ riichi: true, melds: [{ type: 'ankan', tiles: [] }], discardKinds: new Set() }, new Set(), avail), null);
  assert.ok(kokushiModel({ riichi: true, melds: [{ type: 'babei', tiles: [441] }], discardKinds: new Set() }, new Set(), avail));
  const two = new Set([idx(11), idx(41)]);
  const discarded = kokushiModel({ riichi: true, melds: [], discardKinds: new Set([11, 41]) }, two, avail);
  assert.ok(discarded.prior > 0 && discarded.prior < model.prior);
  assert.equal(discarded.hit[idx(11)], 0);
  assert.ok(discarded.hit[idx(19)] > 0 && discarded.hit[idx(19)] < model.hit[idx(19)], 'the 13-sided wait is excluded by furiten, but the single wait is still possible');
  // A tile with zero unseen count may still be in our own hand: the opponent lacks this kind, yet can still ron the last copy we discard.
  const none = avail.slice();
  none[idx(41)] = 0;
  assert.ok(kokushiModel({ riichi: true, melds: [], discardKinds: new Set() }, new Set(), none).hit[idx(41)] > 0);
  none[idx(11)] = 0;
  assert.equal(kokushiModel({ riichi: true, melds: [], discardKinds: new Set() }, new Set(), none), null);
  // Integration: a riichi player's deal-in loss on a tile includes the yakuman component, and genbutsu is still zero.
  const players = [makePlayer(0), makePlayer(1), makePlayer(2), makePlayer(3)];
  const engine = makeEngine(players);
  discard(engine, 1, 25, { riichi: true });
  const t = readThreats(engine, 0, () => 3).threats.find((x) => x.seat === 1);
  assert.ok(t.lossHit, 'riichi loss includes the kokushi component');
  assert.equal(t.hit[idx(25)], 0);
  assert.ok(t.hit[idx(41)] > 0);
});

test('budget: after exhaustion, falls back deterministically, still returns a legal discard from hand, and triggers no search', () => {
  const hand = makeTiles([[1, [1, 2, 3, 4, 6]], [2, [2, 3, 5, 7, 8]], [3, [3, 4, 5, 9]]]);
  const run = (budget) => {
    const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
    discard(engine, 1, 41);
    discard(engine, 1, 18, { riichi: true });
    return chooseDiscardByPolicy(engine, 0, { level: 'advanced', budget });
  };
  const a = run(createDecisionBudget({ calc: 0, work: 0 }));
  const b = run(createDecisionBudget({ calc: 0, work: 0 }));
  assert.equal(a.discardId, b.discardId);
  assert.ok(hand.includes(a.discardId));
  assert.equal(a.budget.exhausted, true);
  assert.equal(a.searched, 0);
  // Counter-example: under the normal budget it is not exhausted.
  const normal = run(createDecisionBudget());
  assert.equal(normal.budget.exhausted, false);
  assert.ok(hand.includes(normal.discardId));
});

test('budget: shared across the whole decision; riichi evaluation and each claim option do not exceed the budget; riichi evaluation returns null when exhausted', () => {
  const hand = makeTiles([...KANCHAN_NO_YAKU, [4, [5]]]);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  const kinds = engine.formalTenpaiDiscards(engine.players[0]);
  assert.ok(kinds.length > 0);
  const tiny = createDecisionBudget({ calc: 0, work: 100_000 });
  assert.equal(riichiPolicy(engine, 0, kinds, 'advanced', tiny), null, 'no candidate fully evaluated, so no riichi is declared');
  assert.equal(tiny.exhausted, true);
  const ok = riichiPolicy(engine, 0, kinds, 'advanced', createDecisionBudget());
  assert.equal(ok.action, 'riichi');

  const open = makeTiles([[4, [7, 7, 7]], [1, [2, 3, 4, 6, 7]], [3, [5, 5]]]);
  const p = makePlayer(1, open);
  p.melds = [{ type: 'pon', tiles: [tileId(2, 2, 1), tileId(2, 2, 2), tileId(2, 2, 3)], from: 0 }];
  p.menzen = false;
  const claimEngine = makeEngine([makePlayer(0), p, makePlayer(2), makePlayer(3)]);
  const card = tileId(1, 5, 4);
  const options = [
    { action: PlayAction.Chi, type: 'chi', used: [open[1], open[2]], forbiddenKinds: new Set() },
    { action: PlayAction.Chi, type: 'chi', used: [open[3], open[4]], forbiddenKinds: new Set() },
  ];
  const budget = createDecisionBudget({ calc: 20, work: 6_000 });
  const first = claimPolicy(claimEngine, 1, card, options, 'advanced', budget);
  assert.ok(budget.calcUsed <= 20, `calcWin count ${budget.calcUsed} does not exceed the whole-decision budget`);
  const again = claimPolicy(claimEngine, 1, card, options, 'advanced', createDecisionBudget({ calc: 20, work: 6_000 }));
  assert.deepEqual(again && { a: again.action, u: again.used }, first && { a: first.action, u: first.used });
});

test('budget: zero budget and claim slices never allow negative budget or overspend', () => {
  const hand = makeTiles([[1, [1, 2, 3, 4, 6]], [2, [2, 3, 5, 7, 8]], [3, [3, 4, 5, 9]]]);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  for (const work of [0, 35, 500]) {
    const budget = createDecisionBudget({ calc: 0, work });
    const result = chooseDiscardByPolicy(engine, 0, { level: 'advanced', budget });
    assert.ok(hand.includes(result.discardId));
    assert.ok(budget.workUsed <= work, `${budget.workUsed} exceeds ${work}`);
    assert.ok(budget.workUsed >= 0 && budget.calcUsed === 0);
  }
});

test('search: hands with the same tile kinds but different red-five retention cannot share the points cache', () => {
  const hand = makeTiles([[1, [1, 2, 3, 4, 5, 6]], [2, [7, 8, 9]], [3, [2, 3, 4]], [4, [5]]]);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.akaSet.add(tileId(1, 5, 1));
  const normal = hand.map((id) => id === tileId(1, 5, 1) ? tileId(1, 5, 2) : id);
  const search = makeSearch(publicContext(engine, 0, null, 'advanced'), [], 900);
  const red = search.tenpaiProfile(hand);
  const plain = search.tenpaiProfile(normal);
  assert.ok(red.points > plain.points, `${red.points} should be higher than ${plain.points}`);
});

test('search: riichi furiten cannot count ron, and with too few tiles left, a future riichi cannot be assumed', () => {
  const hand = makeTiles(KANCHAN_NO_YAKU);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.players[0].riichi = true;
  engine.players[0].riichiFuriten = true;
  assert.equal(makeSearch(publicContext(engine, 0, null, 'advanced'), []).tenpaiProfile(hand).ronUkeire, 0);
  engine.players[0].riichi = false;
  engine.players[0].riichiFuriten = false;
  engine.remain = 3;
  assert.equal(makeSearch(publicContext(engine, 0, null, 'advanced'), []).tenpaiProfile(hand).ronUkeire, 0);
});

test('sanma valuation: nukidora adds han per actual fu count; when north is also dora, each indicator stacks', () => {
  const hand = makeTiles([[2, [1, 2, 3, 4, 5, 6]], [3, [7, 8, 9, 2, 3, 4]], [4, [5]]]);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2)]);
  engine.players[0].melds = [{ type: 'babei', tiles: [tileId(4, 4, 1)] }];
  for (const indicators of [[], [431], [431, 432]]) {
    engine.doraIndicators = indicators;
    const ctx = publicContext(engine, 0, null, 'advanced');
    const profile = makeSearch(ctx, engine.players[0].melds).tenpaiProfile(hand);
    const raw = calcWin(hand, engine.players[0].melds, engine.akaSet, {
      ronTile: tileId(4, 5, 2), riichi: true, doraTiles: ctx.doraTiles, roundWind: 1, seatWind: engine.seatWindOf(0),
    });
    const expected = engine.applyExtraFan(raw, 1 + indicators.length, true).ten * 1.3;
    assert.equal(profile.points, expected, `nukidora with ${indicators.length} West dora indicator(s)`);
  }
});

test('sanma advanced: north is kept when it is a required kokushi tile or the only pair; an isolated north is still pulled', () => {
  const shapes = [
    [[1, [1, 9]], [2, [1, 9, 5]], [3, [1, 9]], [4, [1, 2, 3, 4, 5, 6, 7]]],
    [[2, [1, 2, 3, 4, 5, 6, 7, 8, 9]], [3, [2, 3, 4]], [4, [4, 4]]],
  ];
  for (const shape of shapes) {
    const hand = makeTiles(shape);
    const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2)]);
    const before = structuredClone(engine.players[0]);
    const result = engine.aiTurn(0, true, [PlayAction.Normal, PlayAction.BaBei]);
    assert.notEqual(result.action, PlayAction.BaBei);
    assert.deepEqual(engine.players[0], before, 'hypothetical nukidora does not change the real hand');
  }
  const hand = makeTiles([[2, [1, 2, 3, 4, 5, 6]], [3, [1, 2, 3, 5, 6, 8, 8]], [4, [4]]]);
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2)]);
  assert.equal(engine.aiTurn(0, true, [PlayAction.Normal, PlayAction.BaBei]).action, PlayAction.BaBei);
});

// Install the hidden-field trap before the first evaluation: opponents' hand / draw / tenpai, the wall / rinshan / ura dora.
function installTraps(engine, seat) {
  const reads = [];
  const deny = (object, key) => Object.defineProperty(object, key, {
    get() { reads.push(key); assert.fail(`AI read hidden field ${key}`); },
  });
  for (const q of engine.players) {
    if (q.seat === seat) continue;
    for (const key of ['hand', 'drawnTile', 'waits', 'waitTiles', 'shanten']) deny(q, key);
  }
  for (const key of ['wall', 'deadWall', 'wallRecord', 'replacements', 'uraIndicators']) deny(engine, key);
  return reads;
}

test('hidden information: traps are installed before the first evaluation; none are read in riichi, call, or budget-exhausted cases', () => {
  // Riichi
  const riichiHand = makeTiles([...KANCHAN_NO_YAKU, [4, [5]]]);
  const a = makeEngine([makePlayer(0, riichiHand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  a.doraIndicators = [tileId(2, 4, 4)];
  discard(a, 1, 41);
  const aReads = installTraps(a, 0);
  const turn = a.aiTurn(0, true, [PlayAction.Normal, PlayAction.Riichi]);
  assert.equal(turn.action, PlayAction.Riichi);
  assert.equal(kindOfId(turn.card), 45);
  assert.deepEqual(a.aiTurn(0, true, [PlayAction.Normal, PlayAction.Riichi]), turn);

  // Call
  const open = makeTiles([[4, [7, 7, 7]], [1, [2, 3, 4, 6, 7]], [3, [5, 5]]]);
  const p = makePlayer(1, open);
  p.melds = [{ type: 'pon', tiles: [tileId(2, 2, 1), tileId(2, 2, 2), tileId(2, 2, 3)], from: 0 }];
  p.menzen = false;
  const b = makeEngine([makePlayer(0), p, makePlayer(2), makePlayer(3)]);
  b.doraIndicators = [tileId(4, 6, 4)];
  const zhong = tileId(4, 7, 4);
  b.players[0].discards.push(zhong);
  const bReads = installTraps(b, 1);
  const can = [PlayAction.MingGang, PlayAction.Peng, PlayAction.Guo];
  const claim = b.aiClaim(1, 0, zhong, can);
  assert.deepEqual(b.aiClaim(1, 0, zhong, can), claim);
  assert.ok(claim === null || can.includes(claim.action));

  // Budget exhausted
  const hand = makeTiles([[1, [1, 2, 3, 4, 6]], [2, [2, 3, 5, 7, 8]], [3, [3, 4, 5, 9]]]);
  const c = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  discard(c, 1, 18, { riichi: true });
  const cReads = installTraps(c, 0);
  const exhausted = () => chooseDiscardByPolicy(c, 0, { level: 'advanced', budget: createDecisionBudget({ calc: 0, work: 0 }) });
  const first = exhausted();
  assert.equal(first.budget.exhausted, true);
  assert.equal(exhausted().discardId, first.discardId);
  // A policy may catch an evaluation error and fold/pass; a swallowed read still fails the boundary test.
  assert.deepEqual([...aReads, ...bReads, ...cReads], []);
});

test('riichi valuation: a red five already in a public river cannot price the remaining normal fives', () => {
  const hand = [311, 321, 331, 111, 121, 131, 112, 122, 132, 191, 192, 341, 361, 471];
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.remain = 24;
  const visibleFive = tileId(3, 5, 1);
  engine.players[1].discards.push(visibleFive);
  engine.players[1].discardKinds.add(35);
  const choices = engine.formalTenpaiDiscards(engine.players[0]);
  assert.deepEqual(choices, [47]);
  assert.deepEqual(riichiPolicy(engine, 0, choices, 'advanced'), { action: 'dama', card: 471 });
  engine.akaSet.add(visibleFive);
  assert.deepEqual(riichiPolicy(engine, 0, choices, 'advanced'), { action: 'dama', card: 471 });
});

test('riichi valuation: mixed red and normal waits are fully charged to the existing decision budget', () => {
  const hand = [311, 321, 331, 111, 121, 131, 112, 122, 132, 191, 192, 341, 361, 471];
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.players[1].discards.push(tileId(3, 5, 4));
  engine.akaSet.add(tileId(3, 5, 1));
  const small = createDecisionBudget({ calc: 3 });
  assert.equal(riichiPolicy(engine, 0, [47], 'advanced', small), null);
  assert.equal(small.exhausted, true);
  const exact = createDecisionBudget({ calc: 4 });
  assert.ok(riichiPolicy(engine, 0, [47], 'advanced', exact));
  assert.equal(exact.calcUsed, 4);
});

test('advanced search: a still unseen red wait is weighted once; public ordinary copies cannot replace it', () => {
  const hand = [311, 321, 331, 111, 121, 131, 112, 122, 132, 191, 192, 341, 361];
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  const profile = () => makeSearch(publicContext(engine, 0, null, 'advanced'), []).tenpaiProfile(hand);
  const ordinary = profile();
  engine.akaSet.add(351);
  const mixed = profile();
  assert.ok(mixed.points > ordinary.points, 'one red among the four waits');
  engine.players[1].discards = [352, 353, 354];
  const redOnly = profile();
  assert.equal(redOnly.ukeire, 1);
  assert.equal(mixed.points, (ordinary.points * 3 + redOnly.points) / 4);
  engine.players[1].discards = [351];
  assert.equal(profile().points, ordinary.points, 'no longer an unseen red five');
});

test('advanced search: no partially priced wait on exhaustion between red and plain buckets', () => {
  const hand = [311, 321, 331, 111, 121, 131, 112, 122, 132, 191, 192, 341, 361];
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.akaSet.add(351);
  const ctx = publicContext(engine, 0, null, 'advanced');
  const search = makeSearch(ctx, [], 1);
  assert.equal(search.tenpaiProfile(hand), null);
  assert.equal(search.state.exhausted, true);
});

test('riichi: a formal tenpai whose last wait is publicly exhausted cannot justify a stick', () => {
  // A closed 46s waits only on 5s. The engine can legally offer formal riichi;
  // public evidence is sufficient for a policy to keep its 1,000 points instead.
  const hand = [311, 321, 331, 111, 121, 131, 112, 122, 132, 191, 192, 341, 361, 471];
  const engine = makeEngine([makePlayer(0, hand), makePlayer(1), makePlayer(2), makePlayer(3)]);
  engine.players[1].discards = [351, 352, 353];
  engine.doraIndicators = [354];
  const choices = engine.formalTenpaiDiscards(engine.players[0]);
  assert.deepEqual(choices, [47]);
  for (const level of ['basic', 'intermediate', 'advanced']) {
    assert.equal(riichiPolicy(engine, 0, choices, level), null);
  }
  engine.doraIndicators = [454];
  assert.ok(riichiPolicy(engine, 0, choices, 'advanced'), 'last available physical copy still counts');
});

test('all roster seats, tiers and player counts share the visibility and legal action boundary', () => {
  function play(n, npc, level) {
    const p = makePlayer(1, [211, 221, 231, 261, 281, 291, 311, 321, 341, 371, 391, 471, 472]);
    const e = makeEngine(Array.from({ length: n }, (_, s) => s === 1 ? p : makePlayer(s)), {
      aiLevel: level, seed: 592, aiStyles: [null, npc.style],
    });
    e.doraIndicators = [451];
    discard(e, 0, 47, { riichi: true });
    const reads = installTraps(e, 1);
    assert.equal(e.aiLevelOf(1), level);
    assert.equal(e.aiStyles[1], npc.style);
    const claim = e.aiClaim(1, 0, 474, [PlayAction.Peng, PlayAction.Guo]);
    if (claim != null) {
      assert.equal(claim.action, PlayAction.Peng);
      assert.deepEqual(claim.otherCards.slice().sort(), [471, 472]);
    }
    // Independently examine the no-call continuation: do not apply the hypothetical pon.
    p.hand.push(361);
    p.drawnTile = 361;
    const turn = e.aiTurn(1, true, [PlayAction.Normal], [210]);
    assert.equal(turn.action, PlayAction.Normal);
    assert.ok(p.hand.includes(turn.card));
    assert.notEqual(kindOfId(turn.card), 21);
    assert.deepEqual(reads, [], npc.nick);
    return { turn, claim };
  }
  for (const n of [3, 4]) for (const level of ['basic', 'intermediate', 'advanced']) {
    for (const npc of NPCS) assert.deepEqual(play(n, npc, level), play(n, npc, level), npc.nick);
  }
});

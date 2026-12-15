import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../mockjs/engine.mjs';
import { PlayAction, Result } from '../mockjs/proto_enum.mjs';
import { tileId } from '../mockjs/tiles.mjs';
import { chooseDiscardByPolicy, createDecisionBudget } from '../mockjs/riichi_ai_policy.mjs';
import { property } from './helpers/gameplay-property.mjs';
import { observeCommits } from './helpers/invariants.mjs';

const levels = ['basic', 'intermediate', 'advanced'];

// The authoritative engine is allowed to read these outside the decision.
// Install traps only while the real policy runs; record before throwing so a
// caught error inside callPolicy cannot hide an information leak.
function publicOnly(engine, seat, choose) {
  const descriptors = [];
  const reads = [];
  const hide = (object, keys) => {
    for (const key of keys) {
      descriptors.push([object, key, Object.getOwnPropertyDescriptor(object, key)]);
      Object.defineProperty(object, key, { configurable: true, get() {
        reads.push(key);
        throw new Error(`AI attempted private read: ${key}`);
      } });
    }
  };
  try {
    for (const opponent of engine.players) {
      if (opponent.seat !== seat) hide(opponent, ['hand', 'drawnTile', 'waits', 'waitTiles', 'tempFuriten', 'riichiFuriten']);
    }
    hide(engine, ['wall', 'deadWall', 'wallRecord', 'replacements', 'uraIndicators']);
    return choose();
  } finally {
    for (const [object, key, descriptor] of descriptors.reverse()) {
      if (descriptor) Object.defineProperty(object, key, descriptor);
      else Reflect.deleteProperty(object, key);
    }
    assert.deepEqual(reads, [], 'private reads, including any caught by policy');
  }
}

for (const players of [3, 4]) for (const matchLength of ['east', 'hanchan']) {
  test(`AI property: ${players}p ${matchLength} completes without illegal actions or private reads`, async () => {
    await property({
      seed: 0x41fa2000 + players * 2 + Number(matchLength === 'hanchan'),
      samples: 2,
      generate: random => ({
        matchSeed: Math.floor(random() * 2 ** 32),
        dealer: Math.floor(random() * players),
        rotation: Math.floor(random() * levels.length),
        work: Math.floor(random() * 71),
        calc: Math.floor(random() * 7),
      }),
      async check({ matchSeed, dealer, rotation, work, calc }) {
        let finishes = 0, turns = 0, claims = 0;
        const seenLevels = new Set(), testedBudgets = new Set();
        const engine = new GameEngine({
          players, matchLength, startDealer: dealer, seed: matchSeed, speed: 0, autoHuman: true,
          startScore: players === 3 ? 35000 : 25000,
          aiLevels: Array.from({ length: players }, (_, seat) => levels[(seat + rotation) % levels.length]),
          onFinish: () => { finishes++; },
        });
        const commits = observeCommits(engine);
        const aiTurn = engine.aiTurn, aiClaim = engine.aiClaim;
        engine.aiTurn = function (seat, drew, actions, cantPlays) {
          assert.ok(++turns < 6000, 'a match must not loop indefinitely');
          const chosen = publicOnly(this, seat, () => aiTurn.call(this, seat, drew, actions, cantPlays));
          const level = this.aiLevelOf(seat);
          seenLevels.add(level);
          assert.equal(this.validateTurnPayload(chosen, { seat, drew, actions, cantPlays }), Result.Succ);
          if (!this.players[seat].riichi && !testedBudgets.has(level)) {
            const budget = createDecisionBudget({
              calc: level === 'basic' ? 0 : calc,
              work: level === 'basic' ? 0 : work,
            });
            const forbiddenKinds = new Set(cantPlays.map(tile => Math.floor(tile / 10)));
            const fallback = publicOnly(this, seat, () => chooseDiscardByPolicy(this, seat, { level, budget, forbiddenKinds }));
            assert.ok(budget.calcUsed <= budget.calcLimit && budget.workUsed <= budget.workLimit);
            assert.equal(this.validateTurnPayload({ action: PlayAction.Normal, card: fallback.discardId },
              { seat, drew, actions, cantPlays }), Result.Succ);
            testedBudgets.add(level);
          }
          return chosen;
        };
        engine.aiClaim = function (seat, discarderSeat, card, actions) {
          claims++;
          if (players === 3) assert.ok(!actions.includes(PlayAction.Chi));
          const chosen = publicOnly(this, seat, () => aiClaim.call(this, seat, discarderSeat, card, actions));
          if (chosen) assert.equal(this.validateClaimPayload(chosen, { seat, discarderSeat, card, actions }), Result.Succ);
          return chosen;
        };
        await engine.start();
        assert.equal(engine.matchOver, true);
        assert.equal(finishes, 1);
        assert.ok(turns > 0 && claims > 0);
        assert.deepEqual([...seenLevels].sort(), [...levels].sort());
        assert.deepEqual([...testedBudgets].sort(), [...levels].sort());
        assert.ok(commits.counts.get('deal commit') > 0);
      },
    });
  });
}

const integer = (random, max) => Math.floor(random() * max);
const syntheticPlayer = (seat, hand = []) => ({
  seat, hand, melds: [], discards: [], discardKinds: new Set(),
  score: 35000, menzen: true, riichi: false, waits: [], waitTiles: [],
});

test('AI property: sanma opening routes ignore public North pulls and consume the called pair once', async () => {
  await property({
    seed: 0x0a11ba8e, samples: 100,
    generate: random => ({
      swap: integer(random, 2), rank: 2 + integer(random, 7),
      norths: integer(random, 5), reverse: integer(random, 2), copy: 1 + integer(random, 4),
    }),
    *shrink(sample) {
      for (const [field, min] of Object.entries({ swap: 0, rank: 2, norths: 0, reverse: 0, copy: 1 })) {
        if (sample[field] > min) yield { ...sample, [field]: min };
      }
    },
    check({ swap, rank, norths, reverse, copy }) {
      const engine = new GameEngine({ players: 3 });
      const s = 2 + swap, t = 3 - swap;
      const pair = [1, 2, 3, 4].filter(n => n !== copy).slice(0, 2).map(n => tileId(s, rank, n));
      const called = tileId(s, rank, copy);
      const bare = syntheticPlayer(1, [
        ...pair, ...[2, 3, 4, 5, 6, 7, 8].filter(k => k !== rank).map(k => tileId(s, k, 1)),
        ...[2, 3, 4, 5, 6].map(k => tileId(t, k, 1)),
      ]);
      // Two pairs plus a proposed pon is not four distinct triplet routes:
      // the pair spent on pon cannot double as a third concealed pair.
      const noYaku = syntheticPlayer(1, [
        111, 112, tileId(s, rank, 1), tileId(s, rank, 2),
        tileId(t, 3, 1), tileId(t, 3, 2), 191,
        ...[2, 4, 6].map(k => tileId(t, k, 1)), 411, 421, 431,
      ]);
      for (const [p, card, expected] of [[bare, called, true], [noYaku, 113, false]]) {
        if (reverse) p.hand.reverse();
        p.melds = Array.from({ length: norths }, (_, n) => ({ type: 'babei', tiles: [tileId(4, 4, n + 1)] }));
        const before = structuredClone(p);
        assert.equal(engine.hasOpenYakuRoute(p, card, 'pon'), expected);
        assert.deepEqual(p, before);
      }
    },
  });
});

test('AI property: sequence ends prohibit only their suji alternate; middle calls have no alternate', async () => {
  await property({
    seed: 0x0a11c417, samples: 100,
    generate: random => ({ suit: 1 + integer(random, 3), low: 1 + integer(random, 7),
      at: integer(random, 3), copy: 1 + integer(random, 4), reverse: integer(random, 2) }),
    *shrink(sample) {
      for (const [field, min] of Object.entries({ suit: 1, low: 1, at: 0, copy: 1, reverse: 0 })) {
        if (sample[field] > min) yield { ...sample, [field]: min };
      }
    },
    check({ suit, low, at, copy, reverse }) {
      const engine = new GameEngine();
      const meld = [0, 1, 2].map(offset => tileId(suit, low + offset, copy));
      const called = meld[at];
      if (reverse) meld.reverse();
      const alternate = at === 0 && low < 7 ? low + 3 : at === 2 && low > 1 ? low - 1 : null;
      const kinds = [suit * 10 + low + at, ...(alternate ? [suit * 10 + alternate] : [])];
      assert.deepEqual([...engine.kuikaeKinds(PlayAction.Chi, meld, called)].sort(), kinds.sort());
    },
  });
});

test('AI property: sanma after riichi only the physical drawn North can be pulled', async () => {
  await property({
    seed: 0x0a11babe, samples: 100,
    generate: random => ({
      copy: 1 + integer(random, 4), oldCount: 1 + integer(random, 3),
      northDraw: integer(random, 2), rotation: integer(random, 3), reverse: integer(random, 2),
    }),
    *shrink(sample) {
      for (const [field, min] of Object.entries({ copy: 1, oldCount: 1, northDraw: 0, rotation: 0, reverse: 0 })) {
        if (sample[field] > min) yield { ...sample, [field]: min };
      }
    },
    check({ copy, oldCount, northDraw, rotation, reverse }) {
      const engine = new GameEngine({ players: 3, speed: 0, aiLevel: levels[rotation] });
      const p = syntheticPlayer(0, [211, 221, 231, 241, 251, 261, 311, 321, 331, 351, 352, 391, 392]);
      const oldNorths = [1, 2, 3, 4].filter(n => n !== copy).slice(0, oldCount);
      for (let n = 0; n < oldNorths.length; n++) p.hand[n] = tileId(4, 4, oldNorths[n]);
      p.riichi = true;
      p.riichiTurn = 0;
      p.drawnTile = northDraw ? tileId(4, 4, copy) : 291;
      p.hand.push(p.drawnTile);
      if (reverse) p.hand.reverse();
      engine.players = [p, syntheticPlayer(1), syntheticPlayer(2)];
      engine.replacements = [451];
      engine.akaSet = new Set();
      engine.doraIndicators = [471];
      engine.xunNum = 1;
      engine.remain = 20;
      const actions = [PlayAction.Normal, ...(northDraw ? [PlayAction.BaBei] : [])];
      assert.equal(engine.northInHand(p), northDraw ? p.drawnTile : null);
      const chosen = publicOnly(engine, 0, () => engine.aiTurn(0, true, actions, []));
      assert.equal(chosen.card, p.drawnTile);
      assert.equal(chosen.action, northDraw ? PlayAction.BaBei : PlayAction.Normal);
      assert.equal(engine.validateTurnPayload(chosen, { seat: 0, drew: true, actions, cantPlays: [] }), Result.Succ);
    },
  });
});

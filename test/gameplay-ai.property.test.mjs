import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../mockjs/engine.mjs';
import { PlayAction, Result } from '../mockjs/proto_enum.mjs';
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

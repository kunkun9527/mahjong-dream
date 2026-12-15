import test from 'node:test';
import assert from 'node:assert/strict';
import { property } from './helpers/gameplay-property.mjs';
import { engineFixture } from './helpers/riichi-fixtures.mjs';
import { PlayAction as A, Result as R, RiichiMsg } from '../mockjs/proto_enum.mjs';

test('property: a legal pon is advertised to the human and applied exactly once in either table size', async () => {
  await property({
    seed: 0x51a30239,
    samples: 100,
    generate: random => ({
      players: random() < 0.5 ? 3 : 4,
      from: random() < 0.5 ? 1 : 2,
      rank: 1 + Math.floor(random() * 7),
      early: random() < 0.5
    }),
    shrink: ({ players, from, rank, early }) => [
      ...(rank > 1 ? [{ players, from, rank: 1, early }] : []),
      ...(from > 1 ? [{ players, from: 1, rank, early }] : []),
      ...(early ? [{ players, from, rank, early: false }] : [])
    ],
    check: async ({ players, from, rank, early }) => {
      const { engine, frames } = engineFixture({ players });
      const base = 400 + 10 * rank;
      const donor = engine.players[from];
      const human = engine.players[0];
      human.hand = [base + 1, base + 2, 221, 231, 241, 251, 261, 271, 281, 291, 331, 341, 351];
      donor.discards = [base + 3];
      engine.aiClaim = () => null;
      engine.awaitTurn = async () => {};
      const payload = { action: A.Peng, otherCards: [base + 1, base + 2] };
      const emit = engine.emit;
      let advertised = false;
      engine.emit = (ev, data) => {
        emit(ev, data);
        if (ev !== RiichiMsg.ENtfPlayCard) return;
        advertised = true;
        assert.deepEqual(data.userInfos.find(u => u.seat === 0).canQiangActions, [A.Peng, A.Guo]);
        if (early) assert.equal(engine.submitClaim(payload), R.Succ);
      };
      const discard = engine.discard(from, base + 3, A.Normal);
      if (!early) {
        await Promise.resolve();
        assert.equal(engine._pending?.kind, 'claim');
        assert.equal(engine.submitClaim(payload), R.Succ);
      }
      assert.notEqual(engine.submitClaim(payload), R.Succ, 'duplicate must not claim again');
      assert.ok(!frames.some(f => f.event === RiichiMsg.ENtfQiangCardEnd), "duplicate must not close the accepted claim before commitment");
      await discard;
      assert.equal(advertised, true);
      assert.deepEqual(human.melds, [{ type: 'pon', from, tiles: [base + 1, base + 2, base + 3] }]);
      assert.equal(human.hand.length, 11);
      assert.deepEqual(donor.discards, []);
      assert.equal(frames.filter(f => f.event === RiichiMsg.ENtfQiangCard && f.payload.action === A.Peng).length, 1);
      assert.equal(engine._bufferedClaim, null);
    }
  });
});

test('property: a four-kan terminal window excludes non-wins but preserves ordinary pon opportunities otherwise', async () => {
  await property({
    seed: 0x41a0a401,
    samples: 120,
    generate: random => ({
      players: random() < 0.5 ? 3 : 4,
      rank: 1 + Math.floor(random() * 7),
      prior: Math.floor(random() * 4),
      split: random() < 0.5
    }),
    shrink: ({ players, rank, prior, split }) => rank > 1 ? [{ players, rank: 1, prior, split }] : [],
    check: ({ players, rank, prior, split }) => {
      const { engine } = engineFixture({ players });
      const base = 400 + 10 * rank;
      const fourth = prior === 3;
      engine.kanCount = fourth ? 4 : prior;
      for (let i = 0; i < engine.kanCount; i++) {
        const owner = split && i === 3 ? 2 : 1;
        engine.players[owner].melds.push({ type: 'ankan', tiles: [1, 2, 3, 4].map(copy => 210 + i * 10 + copy) });
      }
      engine.players[0].hand = [base + 1, base + 2, 221];
      assert.deepEqual(engine.claimActions(0, 1, base + 3), fourth && split ? [] : [A.Peng, A.Guo]);
    }
  });
});

test('property: passed ron persists until a draw or the whole riichi hand ends', async () => {
  await property({
    seed: 0x83f0a381,
    samples: 96,
    generate: random => ({ players: random() < 0.5 ? 3 : 4, riichi: random() < 0.5,
      replacement: random() < 0.5, rank: 1 + Math.floor(random() * 7) }),
    shrink: ({players, riichi, replacement, rank}) => rank > 1 ? [{ players, riichi, replacement, rank: 1 }] : [],
    check: async ({ players, riichi, replacement, rank }) => {
      const { engine } = engineFixture({ players });
      const p = engine.players[0];
      p.riichi = riichi;
      engine.markPassedRon(p);
      assert.equal(engine.isFuriten(p), true);
      const tile = 200 + rank * 10 + 1;
      engine.wall = [tile, 371];
      engine.remain = engine.wall.length;
      engine.replacements = [tile + 1];
      engine.awaitTurn = async () => {};
      // Drawing for another seat must not release this seat's restriction.
      await engine.turnDraw(1);
      assert.equal(engine.isFuriten(p), true);
      if (replacement) assert.equal(await engine.drawReplacement(0), true);
      else await engine.turnDraw(0);
      assert.equal(engine.isFuriten(p), riichi);
    }
  });
});

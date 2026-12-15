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

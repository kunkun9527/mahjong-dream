import test from 'node:test';
import assert from 'node:assert/strict';
import { property } from './helpers/gameplay-property.mjs';
import { RiichiSession } from '../mockjs/browser_entry.mjs';
import { engineFixture } from './helpers/riichi-fixtures.mjs';
import { PlayAction as A, Result as R, RiichiMsg, LiuJuType } from '../mockjs/proto_enum.mjs';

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

test('property: chi rejects mandatory kuikae, and a legal claim bans the exact forbidden discard', async () => {
  await property({
    seed: 0x6027e108, samples: 84,
    generate: random => ({ suit: random() < 0.5 ? 1 : 2, rank: 1 + Math.floor(random() * 6), spare: random() < 0.5 }),
    shrink: sample => sample.rank > 1 ? [{ ...sample, rank: 1 }] : [],
    check: async ({ suit, rank, spare }) => {
      const { engine } = engineFixture({});
      const card = suit * 100 + 10 * rank + 1;
      const used = [card + 10, card + 20];
      const p = engine.players[0];
      p.hand = [...used, card + 30, spare ? 441 : card + 31];
      p.melds = [
        { type: 'chi', from: 1, tiles: [311, 321, 331] },
        { type: 'chi', from: 1, tiles: [341, 351, 361] },
        { type: 'pon', from: 2, tiles: [451, 452, 453] }
      ];
      const donor = engine.players[3];
      donor.discards = [card];
      engine.lastDiscard = { seat: 3, card };
      const before = structuredClone(engine.players);
      assert.equal(engine.claimActions(0, 3, card).includes(A.Chi), spare);
      engine.awaitTurn = async () => {};
      const result = await engine.executeClaim(0, A.Chi, card, 3, used);
      if (!spare) {
        assert.notEqual(result, R.Succ);
        assert.deepEqual(engine.players, before);
      } else {
        assert.equal(result, R.Succ);
        assert.deepEqual(engine._expectedDraw.cantPlays, [card + 29]);
        assert.equal(engine.validateTurnPayload({ action: A.Normal, card: card + 30 }), R.Fail_CardInCantPlays);
        assert.equal(engine.validateTurnPayload({ action: A.Normal, card: 441 }), R.Succ);
      }
    }
  });
});

test('property: robbing a North pull or a kan commits just the exact robbed tile, never the meld/dora', async () => {
  await property({
    seed: 0xa5271203, samples: 54,
    generate: random => ({ kind: ['babei', 'ankan', 'kakan'][Math.floor(random() * 3)], copy: 1 + Math.floor(random() * 4), winner: random() < 0.5 ? 1 : 2 }),
    shrink: sample => sample.copy > 1 ? [{ ...sample, copy: 1 }] : [],
    check: async ({ kind, copy, winner }) => {
      const { engine, frames } = engineFixture({ players: kind === 'babei' ? 3 : 4 });
      const donor = engine.players[0];
      const p = engine.players[winner];
      const base = kind === 'babei' ? 440 : kind === 'ankan' ? 110 : 250;
      const card = base + copy;
      p.hand = kind === 'babei' ? [111, 191, 211, 291, 311, 391, 411, 421, 431, 451, 461, 471, 112]
        : kind === 'ankan' ? [191, 192, 211, 291, 311, 391, 411, 421, 431, 441, 451, 461, 471]
          : [111, 121, 131, 141, 151, 161, 311, 321, 331, 231, 241, 451, 452];
      donor.hand = kind === 'ankan' ? [111, 112, 113, 114] : [card, 281];
      if (kind === 'kakan') donor.melds = [{ type: 'pon', from: 3, tiles: [251, 252, 253, 254].filter(id => id !== card) }];
      engine.updateWaits(p);
      engine.finishHand = async () => {};
      const before = structuredClone(donor);
      if (kind === 'babei') await engine.doBaBei(0, card);
      else await engine.doKan(0, card, kind);
      const stop = frames.find(frame => frame.event === RiichiMsg.ENtfGameStop);
      assert.deepEqual(stop?.payload.huSeats, [winner]);
      assert.equal(stop.payload.huCard, card);
      assert.deepEqual(donor.hand, before.hand.filter(id => id !== card));
      assert.deepEqual(donor.melds, before.melds);
      assert.equal(engine.kanCount, 0);
      assert.deepEqual(engine.doraIndicators, []);
    }
  });
});

test('property: a matching late timeout receipt is idempotent and never applies an alternate move', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  await property({
    seed: 0x81b7f241, samples: 64,
    generate: random => ({ draw: random() < 0.5, repeats: 1 + Math.floor(random() * 9), rank: 1 + Math.floor(random() * 9) }),
    shrink: sample => sample.repeats > 1 ? [{ ...sample, repeats: 1 }] : [],
    check: async ({ draw, repeats, rank }) => {
      const monotonic = t.mock.method(performance, 'now', () => Date.now() - 100_000);
      try {
        const { engine } = engineFixture({});
        const p = engine.players[0];
        const card = 200 + rank * 10 + 1;
        p.hand = [card, 441];
        p.drawnTile = card;
        const kind = draw ? 'draw' : 'claim';
        const submit = draw ? engine.submitDraw.bind(engine) : engine.submitClaim.bind(engine);
        if (draw) engine.expectDraw(0, true, [A.Normal]);
        else engine.expectClaim(0, 1, card, [A.Guo, A.Peng]);
        const awaiting = engine.waitHuman(kind);
        t.mock.timers.tick(Math.ceil(engine.humanTime().timeoutMs));
        const result = await awaiting;
        assert.equal(result.action, draw ? A.Normal : A.Guo);
        const before = { p: structuredClone(p), log: engine.matchRecord() };
        for (let i = 0; i < repeats; i++) {
          assert.equal(submit(result), R.Succ);
          assert.notEqual(submit(draw ? { action: A.Normal, card: 441 } : { action: A.Peng, otherCards: [] }), R.Succ);
        }
        assert.deepEqual(p, before.p);
        assert.deepEqual(engine.matchRecord(), before.log);
      } finally { monotonic.mock.restore(); }
    }
  });
});

test('property: retiring a seeded table at Prepare or its first human wait cannot settle, charge or advance it', async () => {
  const drain = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  await property({
    seed: 0x278223e, samples: 64,
    generate: random => ({
      players: 3 + Math.floor(random() * 2), seed: Math.floor(random() * 2 ** 31),
      prepare: random() < .5, length: random() < .5 ? 'east' : 'hanchan', extra: Math.floor(random() * 4),
    }),
    shrink: value => [
      ...(value.seed ? [{ ...value, seed: 0 }] : []),
      ...(value.extra ? [{ ...value, extra: 0 }] : []),
    ],
    async check({ players, seed, prepare, length, extra }) {
      const frames = [], records = [], finish = [];
      const game = new RiichiSession({
        speed: 0, players, matchLength: length, seed, startDealer: 0, deferHumanClock: true,
        onFrame: type => frames.push(type), onRecord: record => records.push(record),
        onFinish: scores => finish.push(scores),
      });
      const engine = game.ensureEngine();
      try {
        await drain();
        assert.ok(engine._prepareWaiter);
        if (prepare) {
          engine.submitPrepare();
          await drain();
          assert.equal(engine._pending?.kind, 'draw');
        }
        const hand = [...engine.players[0].hand];
        const counts = [frames.length, records.length, engine.players[0].timeBank];
        game.stop();
        for (let i = 0; i < extra; i++) game.stop();
        await drain();
        assert.equal(engine._pending, null);
        assert.equal(engine.humanClockState(), null);
        assert.equal(engine.matchOver, false);
        assert.deepEqual(finish, []);
        assert.deepEqual(engine.players[0].hand, hand);
        assert.deepEqual([frames.length, records.length, engine.players[0].timeBank], counts);
      } finally { game.stop(); }
    },
  });
});

test('property: a split fourth-kan discard closes exactly once before abort, with or without a declined ron', async () => {
  await property({ seed: 0x41a0a402, samples: 64,
    generate: (r, i) => ({
      players: i % 2 ? 3 : 4, ron: Boolean(i & 2), card: 472 + Math.floor(r() * 3), from: 1 + Math.floor(r() * 2),
    }),
    shrink: s => s.card > 472 ? [{ ...s, card: 472 }] : [],
    async check({ players, ron, card, from }) {
      const { engine, frames } = engineFixture({ players, maxHands: 1 });
      engine.kanCount = 4;
      for (let i = 0; i < 4; i++) {
        engine.players[1 + i % 2].melds.push({ type: 'ankan', tiles: [1, 2, 3, 4].map(c => 210 + 10 * i + c) });
      }
      const me = engine.players[0];
      me.hand = [251, 261, 271, 311, 321, 331, 371, 381, 391, 451, 452, 453, ron ? 471 : 461];
      engine.updateWaits(me);
      engine.players[from].discards = [card];
      const done = engine.discard(from, card, A.Normal);
      const offer = frames.find(f => f.event === RiichiMsg.ENtfPlayCard).payload.userInfos[0];
      assert.deepEqual(offer.canQiangActions, ron ? [A.Hu, A.Guo] : []);
      if (ron) assert.equal(engine.submitClaim({ action: A.Guo }), R.Succ);
      await done;
      const events = frames.map(f => f.event);
      assert.deepEqual(events, [RiichiMsg.ENtfPlayCard, ...(ron ? [RiichiMsg.ENtfQiangCard] : []),
        RiichiMsg.ENtfQiangCardEnd, RiichiMsg.ENtfGameStop]);
      if (ron) assert.equal(frames[1].payload.action, A.Guo);
      assert.deepEqual(frames.at(-2).payload.seats, []);
      assert.equal(frames.at(-2).payload.action, A.Guo);
      assert.equal(frames.at(-1).payload.liuJuType, LiuJuType.SiGang);
    },
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { RiichiSession, encodeMsg, decodeMsg, MSG_NAME } from '../mockjs/browser_entry.mjs';
import { RiichiMsg as M, PlayAction as A, Result as R } from '../mockjs/proto_enum.mjs';
import { engineFixture, mockDecisionTimers, tiles } from './helpers/riichi-fixtures.mjs';
import { property } from './helpers/gameplay-property.mjs';
import { assertRejectedUnchanged } from './helpers/invariants.mjs';

function controls(players) {
  const events = [], saves = [];
  const session = new RiichiSession({
    players, internalState: { 2: 1, 3: 1 }, onSettingsChange: v => saves.push(v),
    onFrame: (type, bytes) => events.push([type, decodeMsg(MSG_NAME[type], bytes)]),
  });
  const { engine } = engineFixture({ players });
  session.engine = engine;
  const set = InternalState => session.handleClient(M.EReqSetInternalState, encodeMsg('ReqSetInternalState', { InternalState }));
  return { session, engine, events, saves, set };
}

test('internal state: an invalid int32 flag cannot authorize actions or partially change the other switches', async () => {
  await property({
    seed: 0xa12c, samples: 96,
    generate(random, i) {
      const invalid = [-1, 2, 0x7fffffff, -0x80000000][i % 4];
      return { slot: Math.floor(random() * 6), invalid, key: i % 3 ? 2 : 6 + Math.floor(random() * 56) };
    },
    shrink: ({ key, slot, invalid }) => slot > 0 ? [{ key, slot: 0, invalid }] : [],
    check({ slot, invalid, key }) {
      const { engine, set, session, saves, events } = controls(3);
      set({ [slot]: 0 });
      const before = structuredClone([engine.internalState, session.clientInternalState, session.opts.internalState]);
      set({ [slot]: 1, [key]: invalid });
      assert.deepEqual(events.at(-1), [M.ERspSetInternalState, { result: R.Fail_InvalidParam }]);
      assert.equal(saves.length, 1);
      assert.deepEqual([engine.internalState, session.clientInternalState, session.opts.internalState], before);
    },
  });
});

// The actual screenshot has no event timeline. Vary the timeline independently
// of the final 13 tiles: a pair acquired later cannot make a prior discard callable.
test('property: two dragons, timing of the pair, live switch and previous-page settings', async t => {
  mockDecisionTimers(t);
  await property({
    seed: 0xc05577, samples: 160,
    generate(random, i) {
      return {
        from: random() < .5 ? 1 : 2, kind: i % 2 ? 45 : 47, copy: random() < .5 ? 3 : 4,
        missing: Math.floor(i / 2) % 2 === 1, mode: Math.floor(i / 4) % 5,
        remain: 1 + Math.floor(random() * 19), selfFuriten: random() < .5,
      };
    },
    shrink: x => [
      ...(x.copy === 4 ? [{ ...x, copy: 3 }] : []), ...(x.from === 2 ? [{ ...x, from: 1 }] : []),
      ...(x.remain > 1 ? [{ ...x, remain: 1 }] : []), ...(x.selfFuriten ? [{ ...x, selfFuriten: false }] : []),
    ],
    async check({ from, kind, copy, missing, mode, remain, selfFuriten }) {
      const { session, engine, events, set } = controls(3);
      const player = engine.players[0], face = kind * 10, tile = face + copy;
      player.hand = tiles('234556789s5577z');
      if (missing) player.hand[player.hand.indexOf(face + 2)] = 111;
      player.tempFuriten = selfFuriten;
      engine.akaSet.add(351);
      engine.players[from].discards = [tile];
      engine.players[from].discardKinds.add(kind);
      engine.remain = remain;
      engine.aiClaim = () => null;
      engine.continueAfterNoClaim = async () => {};
      engine.emit = session.send.bind(session);
      engine.deferHumanClock = true;
      if (mode === 1) set({ 0: 1, 1: 1, 2: 0, 3: 0, 4: 0, 5: 0 });
      if (mode >= 2) set({ 0: 1, 1: 1, 2: 1, 3: 0, 4: 0, 5: 0 });
      if (mode === 3) session.resetClientSettings();
      const done = engine.discard(from, tile, A.Normal);
      try {
        const play = events.find(([type]) => type === M.ENtfPlayCard)[1];
        assert.deepEqual(play.userInfos[0].canQiangActions ?? [], missing ? [] : [A.Peng, A.Guo]);
        await Promise.resolve(); // waitHuman opens and may schedule its automatic microtask
        if (mode === 4) set({ 2: 0 });
        await Promise.resolve();
        if (!missing && mode !== 2) {
          assert.equal(engine._pending?.kind, 'claim');
          t.mock.timers.tick(35_000);
          assert.equal(engine.humanTime().elapsedMs, 0);
          assert.ok(engine.markHumanReady(engine.humanTime().id));
          t.mock.timers.tick(777);
          session.handleClient(M.EReqQiangCard, encodeMsg('ReqQiangCard', { action: A.Guo }));
          assert.equal(events.find(([type]) => type === M.ERspQiangCard)[1].result ?? 0, R.Succ);
        }
        assert.equal(engine._pending, null);
        await done;
        const passes = events.filter(([type, data]) => type === M.ENtfQiangCard && data.action === A.Guo);
        assert.equal(passes.length, missing ? 0 : 1);
        assert.equal(engine.humanClockState(), null);
        assert.equal(player.timeBank, 20);
      } finally { engine.cancelPending(); }
    },
  });
});

test('property: draw and claim share the bank but not deadlines, ready markers or disconnected time', async t => {
  mockDecisionTimers(t);
  await property({
    seed: 0xbadbe7, samples: 120,
    generate(random) {
      return {
        sanma: random() < .5,
        waits: Array.from({ length: 2 + Math.floor(random() * 4) }, () => ({
          first: Math.floor(random() * 5100), offline: Math.floor(random() * 125000), last: Math.floor(random() * 2700),
        })),
      };
    },
    async check({ sanma, waits }) {
      const { engine } = engineFixture({ players: sanma ? 3 : 4 });
      engine.deferHumanClock = true;
      const player = engine.players[0];
      let bank = 20000, prev = 0;
      try {
        for (const [i, { first, offline, last }] of waits.entries()) {
          const draw = i % 2 === 0, base = i === 0 ? 8 : 5;
          player.hand = tiles('234556789s5577z');
          if (draw) {
            player.hand.push(111);
            player.drawnTile = 111;
            engine.expectDraw(0, true, [A.Normal], [], base);
          } else engine.expectClaim(0, 1, 453, [A.Peng, A.Guo]);
          const done = engine.waitHuman(draw ? 'draw' : 'claim');
          const id = engine.humanClockState().id;
          assert.ok(id > prev);
          assert.equal(engine.markHumanReady(prev), false);
          assert.ok(engine.markHumanReady(id));
          t.mock.timers.tick(first);
          engine.setHumanPresent(false);
          t.mock.timers.tick(offline);
          assert.equal(engine.humanTime().elapsedMs, first);
          assert.equal(engine.submitClaim({ action: A.Guo }), R.Fail_InvalidSequence);
          engine.setHumanPresent(true);
          assert.equal(engine.markHumanReady(id), false);
          t.mock.timers.tick(last);
          const result = draw ? engine.submitDraw({ action: A.Normal, card: 111 }) : engine.submitClaim({ action: A.Guo });
          assert.equal(result, R.Succ);
          await done;
          bank -= Math.max(0, first + last - base * 1000);
          assert.ok(Math.abs(player.timeBank * 1000 - bank) < 1e-6);
          assert.equal(engine.humanClockState(), null);
          prev = id;
        }
      } finally { engine.cancelPending(); }
    },
  });
});

test('property: the 64 authorization masks belong only to this client and auto-win precedes no-call', async () => {
  await property({ seed: 0x51bffc, samples: 64,
    generate: (r, i) => ({ mask: i % 64, n: r() < .5 ? 3 : 4, seat: r() < .5 ? 1 : 2 }),
    shrink: s => s.seat === 2 ? [{ ...s, seat: 1 }] : [],
    check({ mask, n, seat }) {
      const { session, engine, set, saves } = controls(n);
      const flags = Object.fromEntries(Array.from({ length: 6 }, (_, k) => [k, (mask >> k) & 1]));
      set(flags);
      assert.deepEqual(saves, [flags]);
      engine.expectClaim(0, seat, 453, [A.Peng, A.Hu, A.Guo]);
      assert.equal(engine.automaticHumanAction('claim')?.action,
        flags[1] ? A.Hu : flags[2] ? A.Guo : undefined);
      engine.expectClaim(0, seat, 453, [A.Peng, A.Guo]);
      assert.equal(engine.automaticHumanAction('claim')?.action, flags[2] ? A.Guo : undefined);
      session.resetClientSettings();
      assert.equal(engine.automaticHumanAction('claim'), null);
      assert.deepEqual(session.clientInternalState, {});
      assert.deepEqual(session.opts.internalState, flags);
      assert.equal(saves.length, 1);
      for (let key = 1; key <= 5; key++) assert.equal(engine.internalState[key], false);
    } });
});

test('property: invalid physical draw and claim inputs leave the same window available for a legal submission', async () => {
  await property({ seed: 0x51bffd, samples: 100,
    generate: r => ({ n: r() < .5 ? 3 : 4, face: 1 + Math.floor(r() * 7), claim: r() < .5, offset: Math.floor(r() * 4) }),
    shrink: s => s.offset ? [{ ...s, offset: 0 }] : [],
    check({ n, face, claim, offset }) {
      const { engine } = engineFixture({ players: n });
      const [a, b, c, d] = Array.from({ length: 4 }, (_, i) => 400 + face * 10 + 1 + (offset + i) % 4);
      const p = engine.players[0];
      p.hand = [...tiles('123p456p789s23s'), a, b];
      if (claim) {
        engine.players[1].discards = [c];
        engine.expectClaim(0, 1, c, [A.Peng, A.Guo]);
        assertRejectedUnchanged(engine, 'submitClaim', { action: A.Peng, otherCards: [a, a] }, R.Fail_InvalidOtherCards);
        assertRejectedUnchanged(engine, 'submitClaim', { action: A.Peng, otherCards: [a, d] }, R.Fail_InvalidOtherCards);
        assert.equal(engine.submitClaim({ action: A.Peng, otherCards: [a, b] }), R.Succ);
      } else {
        p.hand.push(c);
        p.drawnTile = c;
        engine.expectDraw(0, true, [A.Normal]);
        assertRejectedUnchanged(engine, 'submitDraw', { action: A.Normal, card: d }, R.Fail_CardNotInHand);
        assert.equal(engine.submitDraw({ action: A.Normal, card: c }), R.Succ);
      }
    } });
});

test('property: a ready signal cannot restart an already accepted early action', async (t) => {
  mockDecisionTimers(t);
  await property({
    seed: 0x7da982ff, samples: 80,
    generate: (r, i) => ({
      claim: Boolean(i & 1), reconnect: Boolean(i & 2),
      pre: Math.floor(r() * 2000), elapsed: 5001 + Math.floor(r() * 24000),
    }),
    shrink: (x) => x.elapsed > 5001 ? [{ ...x, elapsed: 5001 }] : [],
    async check({ claim, reconnect, pre, elapsed }) {
      const { engine } = engineFixture({ players: 3 });
      engine.deferHumanClock = true;
      const p = engine.players[0];
      p.hand = [111, 112, 221];
      p.drawnTile = 221;
      if (claim) engine.expectClaim(0, 1, 113, [A.Peng, A.Guo]);
      else engine.expectDraw(0, true, [A.Normal]);
      const id = engine.humanClockState().id;
      const action = claim ? { action: A.Peng, otherCards: [111, 112] } : { action: A.Normal, card: 221 };
      assert.equal(claim ? engine.submitClaim(action) : engine.submitDraw(action), R.Succ);
      if (reconnect) engine.setHumanPresent(false);
      t.mock.timers.tick(pre);
      if (reconnect) engine.setHumanPresent(true);
      const ready = engine.markHumanReady(id);
      t.mock.timers.tick(elapsed);
      assert.deepEqual(await engine.waitHuman(claim ? 'claim' : 'draw'), action);
      assert.equal(p.timeBank, 20);
      assert.equal(ready, false);
    },
  });
});

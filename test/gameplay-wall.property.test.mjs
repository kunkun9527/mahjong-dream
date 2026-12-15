import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { buildWall, toRiichi } from '../mockjs/tiles.mjs';
import { RiichiSession, RiichiMsg } from '../mockjs/browser_entry.mjs';
import { engineFixture } from './helpers/riichi-fixtures.mjs';
import { property, rng } from './helpers/gameplay-property.mjs';

const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');

test('property: committed wall reconstructs all dealer rotations, dead wall and deferred kan notices', async () => {
  await property({
    seed: 0xca2e853, samples: 120,
    generate(random, i, caseSeed) {
      const n = 3 + (i % 2);
      return {
        n, caseSeed, dealer: Math.floor(random() * n), aka: i % 3 === 0 ? 0 : 1,
        closed: Array.from({ length: 4 }, () => random() < .5),
      };
    },
    shrink: x => [
      ...(x.dealer ? [{ ...x, dealer: 0 }] : []),
      ...(x.aka ? [{ ...x, aka: 0 }] : []),
      ...(x.caseSeed ? [{ ...x, caseSeed: 0 }] : []),
    ],
    check({ n, caseSeed, dealer, aka, closed }) {
      const { engine } = engineFixture({ players: n });
      const random = rng(caseSeed);
      const { tiles, akaSet } = buildWall({ sanma: n === 3, akaCount: aka });
      const pile = tiles.slice();
      for (let i = pile.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [pile[i], pile[j]] = [pile[j], pile[i]];
      }
      const dead = pile.splice(-(n === 3 ? 18 : 14));
      const dealt = pile.splice(0, 13 * n);
      engine.dealerSeat = dealer;
      engine.seed = caseSeed;
      engine.akaSet = akaSet;
      const record = engine.wallRecord = engine.buildWallRecord(dealt, pile, dead);
      const { duiCards: order, duiCardsStr: code, duiCardsStrSalt: salt } = engine.wallReveal();
      assert.deepEqual(order.slice().sort(), tiles.slice().sort());
      assert.equal(hash(code + salt), record.strEncode);
      assert.equal(hash(salt), record.saltEncode);
      assert.equal(order.map(id => toRiichi(id, akaSet.has(id))).join(''), code);
      const hands = Array.from({ length: n }, () => []);
      for (let i = 0; i < n * 13; i++) {
        const k = i < 12 * n ? Math.floor(i / 4) : i - 12 * n;
        hands[(dealer + k) % n].push(order[i]);
      }
      for (let i = 0; i < n; i++) assert.deepEqual(hands[i], dealt.slice(i * 13, i * 13 + 13));
      assert.deepEqual(order.slice(13 * n, -dead.length), pile);
      const base = n === 3 ? 8 : 4;
      // Display order lists the upper/lower tile of each rinshan stack in reverse draw order.
      assert.deepEqual(order.slice(-base), Array.from({ length: base }, (_, i) => dead[i ^ 1]));
      engine.deadWall = dead;
      engine.doraIndicators = [dead[base]];
      engine.uraIndicators = [dead[base + 1]];
      for (let i = 1; i <= 4; i++) {
        // The wire reveals at replacement; the rule reveals the open kan only after discard.
        if (closed[i - 1]) engine.revealKanDora();
        else engine._deferredKanDora++;
        assert.equal(engine.doraIndicators.length, i + Number(closed[i - 1]));
        const at = order.length - base - 2 * (i + 1);
        assert.equal(engine.takeDoraAnnouncement(), order[at]);
        assert.equal(engine.takeDoraAnnouncement(), 0);
        engine.flushDeferredKanDora();
        assert.equal(engine.doraIndicators[i], order[at]);
        assert.equal(engine.uraIndicators[i], order[at + 1]);
        assert.equal(engine.takeDoraAnnouncement(), 0);
      }
      order.length = 0;
      assert.equal(record.tiles.length, tiles.length, 'revealed array is a copy');
    },
  });
});

test('property: a bad concealed or live frame invalidates all hands, even after clock rollback', async t => {
  let time = 0;
  t.mock.method(Date, 'now', () => time);
  await property({
    seed: 0xa8abc4e, samples: 96,
    generate(random, i) {
      return {
        hands: 1 + Math.floor(random() * 4), live: i % 2 === 0,
        ticks: Array.from({ length: 8 }, () => Math.floor(random() * 9000)),
        fault: Math.floor(random() * 8), seat: 1 + Math.floor(random() * 2),
      };
    },
    shrink: value => [
      ...(value.hands > 1 ? [{ ...value, hands: 1 }] : []),
      ...(value.fault > 0 ? [{ ...value, fault: 0 }] : []),
      ...(value.seat > 1 ? [{ ...value, seat: 1 }] : []),
    ],
    check({ hands, ticks, live, fault, seat }) {
      const notices = [], s = new RiichiSession({ onFrame: id => notices.push(id) });
      const frame = card => ({ seat, userInfos: [{ seat, card }] });
      const expected = [];
      let latest = 0;
      for (let i = 0; i < hands; i++) {
        time = ticks[2 * i];
        s.send(RiichiMsg.ENtfToPrepare, {});
        latest = Math.max(latest, time);
        expected.push(latest);
        time = ticks[2 * i + 1];
        s.send(RiichiMsg.ENtfSendCard, frame(0), frame(451));
        latest = Math.max(latest, time);
        expected.push(latest);
      }
      assert.deepEqual(s.paipuHands.flat().map(frame => frame[2]), expected);
      const previous = notices.length;
      for (let i = 0; i < ticks.length; i++) {
        time = ticks[i];
        s.send(RiichiMsg.ENtfSendCard, frame(live && i === fault ? 'bad' : 0), frame(i === fault ? 'bad' : 452));
      }
      s.send(RiichiMsg.ENtfToPrepare, {});
      assert.equal(notices.length - previous, ticks.length + 1 - Number(live));
      assert.equal(s.paipuFailed, true);
      assert.deepEqual(s.paipuHands, []);
    },
  });
});

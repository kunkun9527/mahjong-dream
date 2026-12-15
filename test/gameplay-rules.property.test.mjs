import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GameEngine } from '../mockjs/engine.mjs';
import { property } from './helpers/gameplay-property.mjs';
import { engineFixture, tiles } from './helpers/riichi-fixtures.mjs';
import { calcWin, furoGroupStr } from '../mockjs/ai.mjs';
import { PlayAction } from '../mockjs/proto_enum.mjs';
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

test('property: closed kan preserves red dora independently of physical order without mutating the meld', async () => {
  await property({ seed: 0x71A07, samples: 60,
    generate(random) {
      const order = [251, 252, 253, 254];
      for (let i = order.length - 1; i > 0; i--) {
        const j = integer(random, i + 1);
        [order[i], order[j]] = [order[j], order[i]];
      }
      return { order, red: 251 + integer(random, 4) };
    },
    shrink: (s) => s.order[3] === s.red ? [] : [{ ...s, order: [...s.order.filter(x => x !== s.red), s.red] }],
    check({ order, red }) {
      const hand = [321, 331, 341, 361, 371, 381, 332, 342, 351, 221, 222];
      const aka = new Set([red]);
      const reference = { type: 'ankan', tiles: [red, ...order.filter(x => x !== red)] };
      const actual = { type: 'ankan', tiles: order.slice() };
      const opts = { roundWind: 1, seatWind: 2 };
      assert.equal(furoGroupStr(actual, aka), furoGroupStr(reference, aka));
      const result = calcWin(hand, [actual], aka, opts);
      assert.equal(result.yaku['赤ドラ'], '1飜');
      assert.deepEqual(result, calcWin(hand, [reference], aka, opts));
      assert.deepEqual(actual.tiles, order);
    } });
});

test('property: rinshan is awarded exactly once from kan or North pull, never together with haitei', async () => {
  await property({ seed: 0x71A08, samples: 64,
    generate: random => ({ northOnly: random() < 0.5, seat: 1 + integer(random, 2), remain: integer(random, 3), northCopy: 1 + integer(random, 4) }),
    shrink: (s) => s.remain ? [{ ...s, remain: 0 }] : [],
    check({ northOnly, seat, remain, northCopy }) {
      const { engine } = engineFixture({ players: 3 });
      const p = engine.players[seat];
      p.hand = [321, 331, 341, 332, 342, 351, 361, 371, 381, 292, 291];
      p.melds = [{ type: northOnly ? 'pon' : 'kan', tiles: northOnly ? [211, 212, 213] : [211, 212, 213, 214], from: 0 },
        { type: 'babei', tiles: [440 + northCopy] }];
      p.menzen = false;
      p.rinshan = true;
      p.drawnTile = p.hand.at(-1);
      engine.remain = remain;
      const opts = engine.winOpts(p, false);
      const result = calcWin(p.hand, p.melds, engine.akaSet, opts);
      assert.equal(opts.haidi, false);
      assert.equal(result.yaku['嶺上開花'], '1飜');
      assert.equal(result.yaku['海底摸月'], undefined);
      assert.equal(result.han, 1);
    } });
});

test('property: rejected ron does not roll back a pending riichi deposit or remove robbery tiles', async () => {
  await property({ seed: 0x71A09, samples: 64,
    generate(random) {
      const n = count(random);
      return { n, loser: integer(random, n), stickCount: integer(random, 4) + 1, robbed: random() < 0.5, copy: integer(random, 4) + 1 };
    },
    shrink: (s) => s.stickCount > 1 ? [{ ...s, stickCount: 1 }] : [],
    async check({ n, loser, stickCount, robbed, copy }) {
      const { engine, frames } = engineFixture({ players: n });
      const donor = engine.players[loser];
      const card = 410 + copy;
      engine.riichiSticks = stickCount;
      donor.riichi = true;
      donor.riichiPending = true;
      donor.score -= 1000;
      donor.hand = [card];
      donor.drawnTile = card;
      const score = donor.score;
      await assert.rejects(engine.winRons([(loser + 1) % n], loser, card, {}, { robbed }), /invalid ron/);
      assert.equal(engine.riichiSticks, stickCount);
      assert.equal(donor.riichiPending, true);
      assert.equal(donor.riichi, true);
      assert.equal(donor.score, score);
      assert.deepEqual(donor.hand, [card]);
      assert.equal(donor.drawnTile, card);
      assert.equal(frames.length, 0);
    } });
});

test('property: composite yakuman pao only splits the liable component and charges honba once', async () => {
  await property({ seed: 0x71A0A, samples: 80,
    generate(random) {
      const n = count(random);
      return { n, winner: 1 + integer(random, n - 1), other: random() < 0.5, honba: 1 + integer(random, 8), extra: random() < 0.5 };
    },
    shrink: (s) => s.honba > 1 ? [{ ...s, honba: 1 }] : [],
    async check({ n, winner, other, honba, extra }) {
      const { engine } = engineFixture({ players: n, maxHands: 1, scores: Array(n).fill(100_000) });
      const liable = other ? Array.from({ length: n }, (_, i) => i).find(i => i !== winner && i !== 0) : 0;
      engine.honba = honba;
      engine.players[winner].pao.daisangen = liable;
      const ten = extra ? 64000 : 32000;
      const win = { isAgari: true, hasYaku: true, han: 0, fu: 0, ten, yakuman: extra ? 2 : 1, yaku: { '大三元': '役満', ...(extra ? { '字一色': '役満' } : {}) } };
      await engine.endHand({ type: 'ron', loser: 0, winners: [winner], card: 411, wins: new Map([[winner, win]]) });
      const bonus = 100 * (n - 1) * honba;
      const expected = Array(n).fill(100000);
      expected[winner] += ten + bonus;
      expected[0] -= ten - (other ? 16000 : 0);
      expected[liable] -= bonus + (other ? 16000 : 0);
      assert.deepEqual(engine.scores, expected);
    } });
});

test('property: tied final scores and unclaimed deposits follow the original dealer, not the final dealer', async () => {
  await property({ seed: 0x71A0b, samples: 96,
    generate(random) {
      const n = count(random);
      return { n, matchLength: length(random), start: integer(random, n), dealer: integer(random, n), sticks: integer(random, 5) };
    },
    shrink: s => s.sticks > 1 ? [{ ...s, sticks: 1 }] : [],
    async check({ n, matchLength, start, dealer, sticks }) {
      const { engine, frames } = engineFixture({ players: n, matchLength, maxHands: 1 });
      engine.startDealer = start;
      engine.dealerSeat = dealer;
      engine.riichiSticks = sticks;
      const expected = engine.scores.slice();
      expected[start] += 1000 * sticks;
      await engine.endHand({ type: 'draw', liuJuType: LiuJuType.HuangPai, tenpai: expected.map(() => false) });
      const result = frames.find(f => f.event === RiichiMsg.ENtfGameStop).payload;
      assert.equal(result.isFinal, true);
      assert.deepEqual(result.userInfos.map(p => p.score), expected);
      assert.deepEqual(result.userInfos.map(p => p.rank), expected.map((_, s) => 1 + (s - start + n) % n));
      assert.equal(engine.riichiSticks, 0);
    } });
});

test('property: nagashi settles every eligible seat as mangan tsumo without noten or honba payments', async () => {
  await property({ seed: 0x71A0c, samples: 96,
    generate(random) {
      const n = count(random);
      return { n, dealer: integer(random, n), winners: 1 + integer(random, (1 << n) - 1),
        ready: integer(random, 1 << n), honba: integer(random, 8) };
    },
    shrink: s => s.honba ? [{ ...s, honba: 0 }] : [],
    async check({ n, dealer, winners, ready, honba }) {
      const { engine, frames } = engineFixture({ players: n, maxHands: 1 });
      engine.dealerSeat = dealer;
      engine.honba = honba;
      const seats = engine.scores.map((_, s) => s);
      const nagashiWinners = seats.filter(s => winners & (1 << s));
      const expected = [...engine.scores];
      // Net pairwise transfers: same-status seats cancel; otherwise the loser pays the winner.
      for (const a of seats) for (const b of seats) {
        if (!(winners & (1 << a)) || (winners & (1 << b))) continue;
        const amount = a === dealer || b === dealer ? 4000 : 2000;
        expected[a] += amount;
        expected[b] -= amount;
      }
      await engine.endHand({ type: 'draw', liuJuType: LiuJuType.HuangPai,
        tenpai: seats.map(s => !!(ready & (1 << s))), nagashiWinners });
      const result = frames.find(f => f.event === RiichiMsg.ENtfGameStop).payload;
      assert.deepEqual(result.liuJuManGuanSeats, nagashiWinners);
      assert.deepEqual(result.userInfos.map(p => p.score), expected);
      assert.deepEqual(engine.scores, expected);
    } });
});

test('property: furiten alone cannot disable riichi, but wall depth, open hand and balance can', async () => {
  await property({ seed: 0x71a0d, samples: 84,
    generate: r => ({ n: count(r), odd: integer(r, 7), delta: integer(r, 3) - 1, credit: integer(r, 3) - 1 }),
    shrink: s => s.odd ? [{ ...s, odd: 0 }] : [],
    check({ n, odd, delta, credit }) {
      const { engine } = engineFixture({ players: n });
      const p = engine.players[0];
      p.hand = [...tiles('123p456s789s888p'), 411 + 10 * odd, 411 + 10 * ((odd + 1) % 7)];
      p.discardKinds.add(41 + odd);
      p.tempFuriten = true;
      engine.remain = n + delta;
      p.score = 1000 + credit;
      assert.equal(engine.canRiichi(p), credit >= 0 && delta >= 0);
      p.menzen = false;
      assert.equal(engine.canRiichi(p), false);
    } });
});

test('property: riichi ankan must be the fresh draw and preserve the waits advertised before it', async () => {
  await property({ seed: 0x71a0e, samples: 64,
    generate: r => ({ n: count(r), suit: r() < .5 ? 's' : 'p', copy: 1 + integer(r, 4), honor: 1 + integer(r, 7) }),
    shrink: s => s.copy > 1 ? [{ ...s, copy: 1 }] : [],
    check({ n, suit, copy, honor }) {
      const { engine } = engineFixture({ players: n });
      const p = engine.players[0];
      p.riichi = true;
      const mismatched = tiles('1112345678999' + suit);
      const kind = suit === 's' ? 31 : 21;
      const replaceTriplet = (ids, k) => ids.filter(id => Math.floor(id / 10) !== k)
        .concat([1, 2, 3, 4].filter(i => i !== copy).map(i => k * 10 + i));
      for (const [base, k, allowed] of [[mismatched, kind, false], [tiles('123p456p789s2s'), 40 + honor, true]]) {
        p.hand = replaceTriplet(base, k);
        assert.equal(engine.riichiFutureAnkanKinds(p).includes(k * 10), allowed);
        p.drawnTile = k * 10 + copy;
        p.hand.push(p.drawnTile);
        assert.equal(engine.concealedQuadTiles(p).length, Number(allowed));
        p.drawnTile = p.hand[0];
        assert.deepEqual(engine.concealedQuadTiles(p), []);
      }
    } });
});

test('property: abort declaration counts distinct terminal and honor kinds and needs an uninterrupted first cycle', async () => {
  await property({ seed: 0x71a0f, samples: 72,
    generate: r => ({ n: count(r), shift: integer(r, 13), kinds: 7 + integer(r, 7) }),
    shrink: s => s.shift ? [{ ...s, shift: 0 }] : [],
    check({ n, shift, kinds }) {
      const { engine } = engineFixture({ players: n });
      const p = engine.players[0];
      const ring = [11, 19, 21, 29, 31, 39, 41, 42, 43, 44, 45, 46, 47];
      p.hand = Array.from({ length: 14 }, (_, i) => ring[(shift + i % kinds) % 13] * 10 + 1 + Math.floor(i / kinds));
      engine.firstGoAround = true;
      assert.equal(engine.canJiuZhongJiuPai(p), kinds >= 9);
      engine.firstGoAround = false;
      assert.equal(engine.canJiuZhongJiuPai(p), false);
    } });
});

test('property: wall commitment matches the initialized hand and is independent of earlier style RNG use', async () => {
  const hash = text => createHash('sha256').update(text).digest('hex');
  await property({ seed: 0x71a10, samples: 36,
    generate(random) {
      const n = count(random);
      return { n, seed: integer(random, 2 ** 32), hand: integer(random, 32),
        dealer: integer(random, n), akaCount: integer(random, 3), matchLength: length(random) };
    },
    shrink: s => s.hand ? [{ ...s, hand: 0 }] : [],
    async check({ n, seed, hand, dealer, akaCount, matchLength }) {
      async function setup(styled) {
        let start;
        const engine = new GameEngine({ players: n, seed, speed: 0, startDealer: dealer, autoHuman: true, akaCount, matchLength,
          aiStyles: styled ? [{ attack: 3, jitter: 'mid' }] : [],
          emit(ev, data) { if (ev === RiichiMsg.ENtfGameStart) start = data; } });
        engine.handIndex = hand;
        if (styled) for (let i = 0; i < 23; i++) engine.styleRngOf(0)();
        // Exercise actual hand setup; isolate it from UI acknowledgement and decision timing.
        engine.waitPrepare = async () => {};
        engine.awaitTurn = async () => {};
        await engine.runHand();
        return { engine, start, reveal: engine.wallReveal() };
      }
      const { engine, start, reveal } = await setup(true);
      assert.deepEqual(reveal, (await setup(false)).reveal);
      const { duiCards: ids, duiCardsStr: code, duiCardsStrSalt: salt } = reveal;
      const consumed = engine.players.flatMap(p => p.hand).concat(engine.wall, engine.deadWall);
      assert.equal(new Set(ids).size, n === 3 ? 108 : 136);
      assert.deepEqual([...ids].sort((a, b) => a - b), consumed.sort((a, b) => a - b));
      assert.deepEqual(ids.slice(13 * n + 1, 13 * n + 1 + engine.wall.length), engine.wall);
      assert.equal(ids[13 * n], engine.players[dealer].drawnTile);
      const rinLength = n === 3 ? 8 : 4;
      assert.equal(ids[ids.length - rinLength - 2], start.baoPreCard);
      assert.deepEqual(ids.slice(-rinLength), engine.replacements.map((_, i, cards) => cards[i ^ 1]));
      assert.equal(start.duiCardsStrEncode, hash(code + salt));
      assert.equal(start.duiCardsStrSaltEncode, hash(salt));
      // Verify these deterministic fixtures, not a general collision or secrecy guarantee.
      const alteredCode = (code[0] === '1' ? '2' : '1') + code.slice(1);
      assert.notEqual(start.duiCardsStrEncode, hash(alteredCode + salt));
    } });
});

test('property: a later invalid ron cannot commit a preceding valid winner’s liability or revoke riichi', async () => {
  await property({ seed: 0x71a11, samples: 48,
    generate(random) {
      const n = count(random);
      return { n, donorSeat: integer(random, n), sticks: 1 + integer(random, 4), robbed: random() < 0.5 };
    },
    shrink: s => s.sticks > 1 ? [{ ...s, sticks: 1 }] : [],
    async check({ n, donorSeat, sticks, robbed }) {
      const { engine, frames } = engineFixture({ players: n });
      const legal = (donorSeat + 1) % n;
      const illegal = (donorSeat + 2) % n;
      const donor = engine.players[donorSeat];
      const card = 473;
      engine.riichiSticks = sticks;
      engine.players[legal].hand = tiles('55566677z111p22s');
      Object.assign(donor, { riichi: true, riichiPending: true, hand: [card], drawnTile: card, score: donor.score - 1000 });
      const score = donor.score;
      assert.equal(engine.canRon({ ...engine.players[legal], waits: [47] }, card), true);
      await assert.rejects(engine.winRons([legal, illegal], donorSeat, card, {}, { robbed }), new RegExp(`invalid ron seat=${illegal}`));
      assert.deepEqual(engine.players[legal].pao, {});
      assert.equal(engine.riichiSticks, sticks);
      assert.equal(donor.riichiPending, true);
      assert.equal(donor.score, score);
      assert.deepEqual(donor.hand, [card]);
      assert.equal(donor.drawnTile, card);
      assert.deepEqual(frames, []);
    } });
});

test('property: stopping a sanma game during the unrobbed North claim close must not commit the pull', async () => {
  await property({ seed: 0x71a12, samples: 48,
    generate: r => ({ seat: integer(r, 3), copy: 1 + integer(r, 4), riichi: r() < 0.5 }),
    shrink: s => s.seat ? [{ ...s, seat: 0 }] : [],
    async check({ seat, copy, riichi }) {
      const { engine, frames } = engineFixture({ players: 3 });
      const p = engine.players[seat];
      const north = 440 + copy;
      p.hand = [...tiles('123p456p789s555z2s'), north];
      p.drawnTile = north;
      p.riichi = riichi;
      engine.wall = [111, 391, 471];
      engine.remain = engine.wall.length;
      engine.replacements = [222];
      assert.ok(engine.turnActions(seat, true).includes(PlayAction.BaBei));
      const blocked = Promise.withResolvers();
      const release = Promise.withResolvers();
      engine._d = async () => {
        if (!frames.some(f => f.event === RiichiMsg.ENtfQiangCardEnd)) return;
        blocked.resolve();
        await release.promise;
      };
      let laterTurns = 0;
      engine.awaitTurn = async () => { laterTurns++; };
      const action = engine.doBaBei(seat, north);
      await Promise.race([action.then(() => assert.fail('North pull did not reach the close boundary')), blocked.promise]);
      const before = structuredClone({ hand: p.hand, melds: p.melds, wall: engine.wall, replacements: engine.replacements, remain: engine.remain });
      engine.stop();
      release.resolve();
      await action;
      assert.deepEqual({ hand: p.hand, melds: p.melds, wall: engine.wall, replacements: engine.replacements, remain: engine.remain }, before);
      assert.equal(laterTurns, 0);
    } });
});

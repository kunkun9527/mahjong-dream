// Wall code (牌山代码): GameStart commits SHA-256(salt) and SHA-256(code + salt); GameStop reveals the wall, its code and
// the salt, which the replay's wall panel (MGWatchGameManager.GetDuiInfo/GetDuiStr/GetDuiPassword) shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildWall, toRiichi } from '../mockjs/tiles.mjs';
import { foldRiichiFrames } from '../mockjs/riichi_reload.mjs';

globalThis.__mj = {};
await import('../mockjs/browser_entry.mjs');
const R = globalThis.__mj.riichi;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

for (const players of [4, 3]) {
  test(`${players}-player: the wall code matches the deal, draws and dora, and GameStop reveals what GameStart committed`, async (t) => {
    const frames = [];
    const session = new R.RiichiSession({
      players, speed: 0, seed: 7, startDealer: 2, maxHands: 1, autoHuman: true,
      onFrame: (ev, bytes) => frames.push([ev, bytes]),
    });
    t.after(() => session.stop());
    session.ensureEngine();
    const end = Date.now() + 20_000;
    while (!session.paipuHands.flat().some(([ev]) => ev === R.RiichiMsg.ENtfGameStop)) {
      if (Date.now() > end) throw new Error('timed out waiting for the hand to end');
      if (frames.some(([ev]) => ev === R.RiichiMsg.ENtfToPrepare) && !frames.prepared) {
        frames.prepared = true;
        session.handleClient(R.RiichiMsg.EReqPrepare, new Uint8Array());
      }
      await wait(10);
    }
    const hand = session.paipuHands[0];
    const decode = (ev) => hand.filter((f) => f[0] === ev).map((f) => R.decodeMsg(R.MSG_NAME[ev], f[1]));
    const [start] = decode(R.RiichiMsg.ENtfGameStart);
    const [stop] = decode(R.RiichiMsg.ENtfGameStop);
    const tiles = stop.duiCards;
    const { tiles: all, akaSet } = buildWall({ sanma: players === 3, akaCount: 1 });

    assert.deepEqual([...tiles].sort((a, b) => a - b), [...all].sort((a, b) => a - b), 'one copy of every tile');
    assert.equal(stop.duiCardsStr, tiles.map((id) => toRiichi(id, akaSet.has(id))).join(''));
    assert.match(stop.duiCardsStr, /^(?:[0-9][mps]|[1-7]z)+$/);
    assert.match(stop.duiCardsStrSalt, /^[0-9A-Za-z]{32}$/);
    assert.equal(start.duiCardsStrEncode, sha256(stop.duiCardsStr + stop.duiCardsStrSalt));
    assert.equal(start.duiCardsStrSaltEncode, sha256(stop.duiCardsStrSalt));

    // Deal: dealer first, 4-4-4-1; the dealer's 14th tile is the first live tile.
    const n = players;
    const dealt = new Map(start.userInfos.map((u) => [u.seat, []]));
    let at = 0;
    for (let round = 0; round < 4; round++) {
      for (let k = 0; k < n; k++) {
        const take = round < 3 ? 4 : 1;
        dealt.get((start.zhuangSeat + k) % n).push(...tiles.slice(at, at + take));
        at += take;
      }
    }
    dealt.get(start.zhuangSeat).push(tiles[at]);
    for (const u of start.userInfos) {
      assert.deepEqual([...u.handCards].sort((a, b) => a - b), dealt.get(u.seat).sort((a, b) => a - b), `seat ${u.seat} deal`);
    }

    // Ordinary draws walk the live wall in order; the first dora indicator sits just in front of the rinshan stacks.
    const rinLen = players === 3 ? 8 : 4;
    const deadStart = tiles.length - (players === 3 ? 18 : 14);
    const draws = decode(R.RiichiMsg.ENtfSendCard).map((m) => m.userInfos.find((u) => u.seat === m.seat).card);
    const liveDraws = draws.filter((card) => tiles.indexOf(card) < deadStart);
    assert.ok(liveDraws.length > 0);
    assert.deepEqual(liveDraws, tiles.slice(at + 1, at + 1 + liveDraws.length));
    assert.equal(tiles[tiles.length - rinLen - 2], start.baoPreCard);

    // A reconnect mid-hand keeps the commitment (buildRiichiReloadScene copies these into fields 23/24).
    const state = foldRiichiFrames(hand.slice(0, hand.findIndex((f) => f[0] === R.RiichiMsg.ENtfGameStop)), 0);
    assert.equal(state.wallHash, start.duiCardsStrEncode);
    assert.equal(state.saltHash, start.duiCardsStrSaltEncode);
  });
}

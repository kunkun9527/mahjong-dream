import test from 'node:test';
import assert from 'node:assert/strict';

import { PlayAction as A, Result as R, RiichiMsg } from '../mockjs/proto_enum.mjs';
import { buildWall } from '../mockjs/tiles.mjs';
import { MSG_NAME, encodeMsg } from '../mockjs/browser_entry.mjs';
import { foldRiichiFrames } from '../mockjs/riichi_reload.mjs';
import { engineFixture, mockDecisionTimers, tiles } from './helpers/riichi-fixtures.mjs';

/**
 * Left-top dora HUD of the original client, as decompiled from Build_intl/mj-h5.wasm:
 * - MGSendCardState.ProcessMsg stores every NtfSendCard.baoPreCard (AddBaoCardByBaoPreCard) and does not show it yet when
 *   the drawer's last NtfPlayCard was an added kan (action 5) or the drawer just made an open kan (pre-qiang MingGang).
 * - MGPlayingCardState.ProcessMsg + PlayCardEndProcess: in those two cases the drawer's next NtfPlayCard shows the last
 *   stored indicator.
 * - UILefttopPanelCom.OnTryUpdateUIBaoCardInfo appends to a fixed array of 5 slots without a bounds check; a 6th entry
 *   crashes the WASM ("null function" in Image.set_sprite).
 */
function doraHud(firstIndicator) {
  const hud = { shown: [firstIndicator], stored: [firstIndicator], lastPlay: null, preQiang: [] };
  const show = (card) => {
    hud.shown.push(card);
    assert.ok(hud.shown.length <= 5, `HUD slot overflow: ${hud.shown}`);
    assert.equal(new Set(hud.shown).size, hud.shown.length, `HUD repeats an indicator: ${hud.shown}`);
  };
  const deferredFor = (seat) => (hud.lastPlay?.seat === seat && hud.lastPlay.action === A.PengGang)
    || hud.preQiang.some((q) => q.seat === seat && q.action === A.MingGang);
  hud.apply = (event, msg) => {
    if (event === RiichiMsg.ENtfSendCard && msg.baoPreCard) {
      hud.stored.push(msg.baoPreCard);
      if (!deferredFor(msg.seat)) show(msg.baoPreCard);
    } else if (event === RiichiMsg.ENtfPlayCard) {
      if (deferredFor(msg.seat)) show(hud.stored.at(-1));
      hud.lastPlay = { seat: msg.seat, action: msg.action };
      hud.preQiang = [];
    } else if (event === RiichiMsg.ENtfQiangCardEnd) {
      hud.preQiang = [{ seat: msg.seats[0], action: msg.action }];
    }
  };
  return hud;
}

/** P0 holds a 9p pon (or a concealed 999p for the open kan) and 2222s; everyone else holds disconnected singles. */
function kanTable(players, kind) {
  const fixture = engineFixture({ players, maxHands: 1 });
  const { engine } = fixture;
  const used = new Set();
  const take = (text) => tiles(text).map((tile) => {
    while (used.has(tile)) tile++;
    used.add(tile);
    return tile;
  });
  const p0 = engine.players[0];
  const pon = take('999p');
  const kanTile = take('9p')[0];
  if (kind === 'minkan') p0.hand = pon.slice();
  else p0.melds = [{ type: 'pon', tiles: pon, from: 2 }];
  p0.hand.push(...take('2222s678s55z7z'));
  p0.menzen = kind === 'minkan';
  for (let seat = 1; seat < players; seat++) engine.players[seat].hand = take('19m1478p149s1236z');
  const rest = buildWall({ sanma: players === 3 }).tiles.filter((tile) => !used.has(tile));
  const pick = (n) => rest.splice(0, n);
  const rinLen = players === 3 ? 8 : 4;
  engine.deadWall = [...pick(rinLen), ...pick(10)];
  engine.replacements = engine.deadWall.slice(0, rinLen);
  engine.doraIndicators = [engine.deadWall[rinLen]];
  engine.uraIndicators = [engine.deadWall[rinLen + 1]];
  engine.wall = pick(players + 2);
  engine.remain = engine.wall.length;
  const hud = doraHud(engine.doraIndicators[0]);
  const emit = engine.emit;
  engine.emit = (event, msg) => {
    hud.apply(event, msg);
    // Right after any discard the HUD shows exactly the indicators that count for the rules.
    if (event === RiichiMsg.ENtfPlayCard && (msg.action === A.Normal || msg.action === A.Riichi)) {
      assert.deepEqual(hud.shown, engine.doraIndicators);
    }
    emit(event, msg);
  };
  return { ...fixture, p0, kanTile, hud };
}

/** Answer P0's open turn; after the final discard the AI plays P0 so the hand runs to its end without the clock. */
async function humanTurn(engine, decide) {
  while (engine._pending?.kind !== 'draw') await new Promise((resolve) => setImmediate(resolve));
  const payload = decide(engine.players[0]);
  assert.equal(engine.submitDraw(payload), R.Succ);
  if (payload.action === A.Normal) engine.autoHuman = true;
}

const FOLDED = new Set([RiichiMsg.ENtfSendCard, RiichiMsg.ENtfPlayCard, RiichiMsg.ENtfQiangCardEnd]);
const sendCards = (frames) => frames.filter((f) => f.event === RiichiMsg.ENtfSendCard).map((f) => f.payload);

for (const players of [3, 4]) {
  test(`${players}-player added kan: the kan dora rides on the rinshan draw and is shown once, at the discard`, async (t) => {
    mockDecisionTimers(t);
    const { engine, frames, p0, kanTile, hud } = kanTable(players, 'kakan');
    p0.hand.push(kanTile);
    const hand = engine.doKan(0, kanTile, 'kakan');
    await humanTurn(engine, (p) => ({ action: A.Normal, card: p.drawnTile }));
    await hand;
    const [rinshan, next] = sendCards(frames);
    assert.equal(rinshan.seat, 0);
    assert.equal(rinshan.baoPreCard, engine.doraIndicators[1]);
    assert.equal(next.baoPreCard, 0);
    assert.deepEqual(hud.shown, engine.doraIndicators);
    assert.equal(hud.shown.length, 2);
  });

  test(`${players}-player open kan: the kan dora rides on the rinshan draw and is shown once, at the discard`, async (t) => {
    mockDecisionTimers(t);
    const { engine, frames, p0, kanTile, hud } = kanTable(players, 'minkan');
    engine.players[2].discards = [kanTile];
    const claimed = p0.hand.filter((tile) => Math.floor(tile / 10) === Math.floor(kanTile / 10));
    const hand = engine.executeClaim(0, A.MingGang, kanTile, 2, claimed);
    await humanTurn(engine, (p) => ({ action: A.Normal, card: p.drawnTile }));
    await hand;
    const [rinshan, next] = sendCards(frames);
    assert.equal(rinshan.baoPreCard, engine.doraIndicators[1]);
    assert.equal(next.baoPreCard, 0);
    assert.deepEqual(hud.shown, engine.doraIndicators);
  });

  test(`${players}-player added kan then closed kan before discarding: each kan dora appears once, in order`, async (t) => {
    mockDecisionTimers(t);
    const { engine, frames, p0, kanTile, hud } = kanTable(players, 'kakan');
    p0.hand.push(kanTile);
    const hand = engine.doKan(0, kanTile, 'kakan');
    await humanTurn(engine, (p) => ({ action: A.AnGang, card: p.hand.find((tile) => Math.floor(tile / 10) === 32) }));
    await humanTurn(engine, (p) => ({ action: A.Normal, card: p.drawnTile }));
    await hand;
    const bao = sendCards(frames).map((msg) => msg.baoPreCard);
    assert.deepEqual(bao.slice(0, 3), [engine.doraIndicators[1], engine.doraIndicators[2], 0]);
    assert.deepEqual(hud.shown, engine.doraIndicators);
    assert.equal(hud.shown.length, 3);
  });

  for (const kind of ['kakan', 'minkan']) {
    test(`${players}-player reconnect after ${kind} then closed kan: the restored HUD does not repeat the kan dora`, async (t) => {
      mockDecisionTimers(t);
      const { engine, frames, p0, kanTile, hud } = kanTable(players, kind);
      // Frames the human (seat 1 here, so P0's hidden hand is not folded) saw before the fixture: game start and the pon / discarded kan tile.
      const prefix = [[RiichiMsg.ENtfGameStart, 'NtfGameStart', {
        zhuangSeat: 0, baoPreCard: engine.doraIndicators[0], remainDuiCardNum: 60, gameID: 'kan-dora',
        userInfos: engine.players.map((p) => ({ seat: p.seat, initScore: p.score, handCards: p.seat === 1 ? p.hand.slice() : [] })),
      }]];
      let hand;
      if (kind === 'kakan') {
        const pon = p0.melds[0].tiles;
        prefix.push([RiichiMsg.ENtfPlayCard, 'NtfPlayCard', { seat: 2, card: pon[2], action: A.Normal }],
          [RiichiMsg.ENtfQiangCardEnd, 'NtfQiangCardEnd', { seats: [0], action: A.Peng, otherCards: pon.slice(0, 2) }]);
        p0.hand.push(kanTile);
        hand = engine.doKan(0, kanTile, 'kakan');
      } else {
        prefix.push([RiichiMsg.ENtfPlayCard, 'NtfPlayCard', { seat: 2, card: kanTile, action: A.Normal }]);
        engine.players[2].discards = [kanTile];
        const claimed = p0.hand.filter((tile) => Math.floor(tile / 10) === Math.floor(kanTile / 10));
        hand = engine.executeClaim(0, A.MingGang, kanTile, 2, claimed);
      }
      await humanTurn(engine, (p) => ({ action: A.AnGang, card: p.hand.find((tile) => Math.floor(tile / 10) === 32) }));
      // Reconnect while P0 holds the second rinshan tile: fold what was sent so far, restore the HUD from the snapshot.
      let state;
      let cut;
      await humanTurn(engine, (p) => {
        cut = frames.length;
        state = foldRiichiFrames([
          ...prefix.map(([event, name, payload]) => [event, encodeMsg(name, payload)]),
          ...frames.filter(({ event }) => FOLDED.has(event)).map(({ event, payload }) => [event, encodeMsg(MSG_NAME[event], payload)]),
        ], 1);
        return { action: A.Normal, card: p.drawnTile };
      });
      await hand;
      assert.deepEqual(state.dora, engine.doraIndicators.slice(0, 3));
      const restored = doraHud(state.dora[0]);
      Object.assign(restored, { shown: state.dora.slice(), stored: state.dora.slice(),
        lastPlay: { seat: state.pre.seat, action: state.pre.action }, preQiang: state.pre.qiang });
      for (const { event, payload } of frames.slice(cut)) restored.apply(event, payload);
      assert.deepEqual(restored.shown, hud.shown);
      assert.deepEqual(hud.shown, engine.doraIndicators);
    });
  }
}

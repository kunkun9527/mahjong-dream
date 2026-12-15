import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine } from '../mockjs/engine.mjs';
import { tileId } from '../mockjs/tiles.mjs';
import { readThreats } from '../mockjs/riichi_ai_read.mjs';

test('sanma open threat values stacked North dora without reading either opponent’s private state', () => {
  const engine = new GameEngine({ players: 3, speed: 0, startDealer: 2 });
  const reads = [];
  const guard = (object, fields) => {
    for (const field of fields) Object.defineProperty(object, field, {
      get() { reads.push(field); throw new Error(`private field: ${field}`); },
    });
  };
  const player = seat => ({ seat, hand: [], melds: [], discards: [], discardKinds: new Set() });
  engine.players = [0, 1, 2].map(player);
  engine.roundWind = 1;
  engine.remain = 24;
  engine.akaSet = new Set();
  engine.players[1].melds = [
    { type: 'pon', tiles: [1, 2, 3].map(copy => tileId(2, 3, copy)) },
    { type: 'babei', tiles: [tileId(4, 4, 1)] },
  ];
  engine.players[2].riichi = true;
  for (const q of engine.players.slice(1)) guard(q, ['hand', 'drawnTile', 'waitTiles', 'waits']);
  guard(engine, ['wall', 'wallRecord', 'deadWall', 'replacements', 'uraIndicators']);
  const values = () => new Map(readThreats(engine, 0, engine.remainOfFor(engine.players[0]))
    .threats.map(({ seat, value }) => [seat, value]));
  engine.doraIndicators = [tileId(4, 2, 1), tileId(4, 2, 2)];
  const noNorthDora = values();
  engine.doraIndicators = [tileId(4, 3, 1), tileId(4, 3, 2)];
  const bothNorthDora = values();
  assert.ok(bothNorthDora.get(1) > noNorthDora.get(1));
  assert.equal(bothNorthDora.get(2), noNorthDora.get(2), 'no North was pulled by the other player');
  engine.honba = 2;
  const withHonba = values();
  assert.equal(withHonba.get(1) - bothNorthDora.get(1), 400);
  assert.equal(withHonba.get(2) - bothNorthDora.get(2), 400);
  assert.deepEqual(reads, []);
});

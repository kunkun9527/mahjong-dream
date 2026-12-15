import test from 'node:test';
import assert from 'node:assert/strict';
import { RiichiSession, encodeMsg, decodeMsg, MSG_NAME } from '../mockjs/browser_entry.mjs';
import { RiichiMsg as M, PlayAction as A, Result as R } from '../mockjs/proto_enum.mjs';
import { engineFixture, mockDecisionTimers, tiles } from './helpers/riichi-fixtures.mjs';
import { property } from './helpers/gameplay-property.mjs';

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

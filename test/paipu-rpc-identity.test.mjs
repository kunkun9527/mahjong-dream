import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaipuStore } from '../mockjs/paipu.mjs';

await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mock/server.js');
const { proto: P, server: mock } = globalThis.__mj;
mock.quiet(true);

function setup() {
  const session = mock.createSession();
  const users = Array.from({ length: 3 }, (_, seat) => ({ seat }));
  session.paipu = createPaipuStore({ entries: [1, 2].map(id => ({
    id, paipuId: 'game' + id, summary: { users }, record: new Uint8Array([8, id]),
  })) });
  return { session, rpc(mid, payload) {
    const [frame] = mock.dispatch(session, P.W().v(2, mid).v(11, 1).s(3, payload).bytes());
    return P.dict(P.dict(frame)[3]);
  } };
}

test('favourites reject mismatched record identities without changing either record', () => {
  const { session, rpc } = setup();
  const put = (summary, id) => {
    const w = P.W().v(1, summary).s(2, '★');
    if (id != null) w.s(3, id);
    return rpc(20803, w.bytes())[1];
  };
  const drop = (summary, id) => rpc(20805, P.W().v(1, summary).s(2, id).bytes())[1];
  assert.equal(put(1, 'game2'), 1);
  assert.equal(put(1, null), 0, 'legacy summary-only requests still work');
  assert.equal(drop(1, 'game2'), 1);
  assert.deepEqual(session.paipu.list({ condition: -2 }).map(entry => entry.id), [1]);
  assert.equal(drop(1, 'game1'), 0);
});

test('share perspective must be an actual seat of the retrieved record', () => {
  const { rpc } = setup();
  const get = id => rpc(20901, P.W().s(1, id).bytes());
  for (const suffix of ['3', '99', '9999999999999999999999999999999999999999']) {
    const result = get('game1@' + suffix);
    assert.equal(result[1], 1);
    assert.equal(result[3], undefined);
  }
  assert.equal(get('game1@0')[4], 0);
  assert.equal(get('game1@2')[4], 2);
  assert.ok(get('game1')[3]);
});

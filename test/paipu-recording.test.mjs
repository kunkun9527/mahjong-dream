import assert from 'node:assert/strict';
import test from 'node:test';
import { RiichiSession, decodeMsg } from '../mockjs/browser_entry.mjs';

for (const broken of ['live', 'full']) {
  test('a bad ' + broken + ' frame invalidates recording without substituting a masked or incomplete replay', () => {
    const logs = [], frames = [];
    const s = new RiichiSession({ log: text => logs.push(text), onFrame: (id, bytes) => frames.push([id, bytes]) });
    const masked = { seat: 1, userInfos: [{ seat: 1, card: 0 }] };
    const invalid = { seat: 1, userInfos: [{ seat: 1, card: 'not a tile' }] };
    s.send(1001, {});
    s.send(1004, broken === 'live' ? invalid : masked, invalid);
    s.send(1008, {});
    s.send(1001, {});
    assert.match(logs.join(' '), /Encode failed NtfSendCard/);
    assert.deepEqual(frames.map(([id]) => id), broken === 'live' ? [1001, 1008, 1001] : [1001, 1004, 1008, 1001]);
    if (broken === 'full') assert.equal(decodeMsg('NtfSendCard', frames[1][1]).userInfos[0].card, 0);
    assert.deepEqual(s.paipuHands, []);
  });
}

test('recording timestamps remain monotone across a clock rollback and hand boundary', t => {
  const s = new RiichiSession();
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  s.send(1001, {});
  now = 500;
  s.send(1008, {});
  s.send(1001, {});
  now = 20000;
  s.send(1008, {});
  assert.deepEqual(s.paipuHands.map(hand => hand.map(step => step[2])), [[10000, 10000], [10000, 20000]]);
});

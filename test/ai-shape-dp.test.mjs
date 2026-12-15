import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { standardShantenOfCounts as standard } from '../mockjs/shanten.mjs';

test('standard shanten: 60000 pre-optimization hands, including one-suit and 0..4 open sets', () => {
  // Oracle: the reachable-state DP in 51f1ae5, not an expectation regenerated from the candidate.
  const digest = createHash('sha256');
  let state = 991;
  const rand = () => ((state = Math.imul(1664525, state) + 1013904223 >>> 0) / 2 ** 32);
  for (let k = 0; k < 60000; k++) {
    const hand = Array(34).fill(0), melds = k % 5;
    for (let i = 0; i < 13 + k % 2 - 3 * melds; i++) {
      let idx;
      do idx = Math.floor(rand() * (k % 7 === 0 ? 9 : 34)); while (hand[idx] === 4);
      hand[idx]++;
    }
    digest.update(String(standard(Object.freeze(hand), melds)) + ',');
  }
  assert.equal(digest.digest('hex'), '4d2a13e8dd8ad4f5fb22ef46043f26aedec0c9d785e21bd23ea61458089ebeb2');
});

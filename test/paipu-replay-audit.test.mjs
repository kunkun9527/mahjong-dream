import test from 'node:test';
import { replayMatch } from './helpers/paipu-replay.mjs';

for (const n of [3, 4]) for (const long of [false, true]) {
  test('all recorded steps reproduce authority: ' + n + 'p ' + (long ? 'South' : 'East'), { timeout: 90000 }, async t => {
    await replayMatch(t, { n, long, seed: n === 3 && long ? 37 : 11 });
  });
}

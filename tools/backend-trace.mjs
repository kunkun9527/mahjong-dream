// Capture one build per process: the native script API owns globalThis.__mj.
// Example: node tools/backend-trace.mjs ../clean-checkout --seeds=1,11,37 > trace.jsonl
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const root = args.find(arg => !arg.startsWith('--')) ?? '.';
const seeds = (args.find(arg => arg.startsWith('--seeds='))?.slice(8) ?? '1,7,11,37,79,313').split(',').map(Number);
assert.ok(seeds.length && seeds.every(s => Number.isInteger(s) && s >= 0 && s <= 0xffffffff));
const scenarios = [[3, false], [3, true], [4, false], [4, true]];
const traceMode = args.includes('--full');
const stdout = console.log.bind(console);
console.log = () => {};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = data => Buffer.from(data).toString('hex');

for (const file of ['mock/proto.js', 'mock/data.js', 'mock/userdata.js', 'mock/riichi.js', 'mock/server.js']) {
  await import(pathToFileURL(resolve(root, file)).href);
}
const { server, proto: P, host, riichi: R } = globalThis.__mj;
server.quiet(true);
const encode = (mid, body, seq) => P.W().v(2, mid).v(11, seq).s(3, body).bytes();
for (const [players, long] of scenarios) {
  for (const seed of seeds) {
    // Normalize only environmental inputs. Output envelopes and saved bytes
    // are compared exactly, including time-dependent IDs and protocol f27.
    Date.now = () => 1760000000000;
    const perf = globalThis.performance;
    Object.defineProperty(perf, 'now', { configurable: true, value: () => 1000 });
    let rng = seed ^ 0x947a800d;
    Math.random = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 0x100000000);
    Object.assign(server.config, { seed, matchDelay: 0, engineStartDelay: 0, speed: 0, autoHuman: true, matchLengthExplicit: false });
    const session = server.createSession();
    const wire = [], clock = [], checkpoint = [], actions = [];
    const finished = Promise.withResolvers();
    let sequence = 0;
    let pendingWireStops = 0, reachedFinal = false;
    const capture = (dir, bytes) => {
      const wrapper = P.dict(bytes);
      const inner = wrapper[2] === 20018 ? P.dict(wrapper[3])[1] : null;
      wire.push([dir, wrapper[2], wrapper[11] ?? null, inner, hex(bytes)]);
      if (dir !== 'down') return;
      if (inner === 1003 || inner === 1005 || inner === 1006) actions.push([inner, hex(wrapper[3])]);
      if (inner === 1008) {
        pendingWireStops++;
        const stop = R.decodeMsg('NtfGameStop', P.dict(wrapper[3])[100]);
        if (stop.isFinal) reachedFinal = true;
      }
    };
    try {
      session.onHumanClock = event => clock.push(event);
      session.onMatchRecord = data => checkpoint.push(data ? structuredClone(data) : null);
      session.onMatchFinish = scores => finished.resolve(scores);
      session.paipu = host.createPaipuStore();
      session.resume({ readyState: 1, _deliver: bytes => capture('down', bytes) });
      const rpc = (mid, body) => {
        const uplink = encode(mid, body, ++sequence);
        capture('up', uplink);
        for (const reply of server.dispatch(session, uplink)) capture('down', reply);
      };
      rpc(20019, new Uint8Array(0));
      rpc(20403, P.W().s(1, P.W().v(1, players === 3 ? 4002 : 4001).v(2, long ? 1 : 0).v(3, 7).v(4, 1).v(6, 1).bytes()).bytes());
      const timer = new AbortController();
      const deadline = sleep(90000, undefined, { signal: timer.signal }).then(() => { throw new Error('match did not complete'); });
      let scores;
      try {
        scores = await Promise.race([finished.promise, deadline]);
        // The onFinish callback is ahead of the last asynchronous wire push.
        for (let i = 0; i < 100 && !reachedFinal; i++) await sleep(10);
      } finally { timer.abort(); }
      assert.equal(reachedFinal, true, 'the final score must reach the client');
      rpc(20801, new Uint8Array(0));
      assert.equal(session.paipu.size, 1);
      const [entry] = session.paipu.list({});
      rpc(20901, P.W().s(1, entry.paipuId).bytes());
      assert.equal(wire.at(-1)[1], 20902);
      const records = session.paipu.exportAll();
      const hands = P.parse(entry.record).filter(f => f[0] === 7).length;
      assert.equal(hands, pendingWireStops);
      assert.ok(hands > 0 && actions.length > 0);
      assert.deepEqual(entry.summary.users.map(u => u.score), scores);
      const counts = { players, length: long ? 'hanchan' : 'east', seed, hands, scores,
        frames: wire.length, decisions: actions.length, clockEvents: clock.length, records: checkpoint.length };
      const payload = { wire, actions, clock, checkpoint, records };
      stdout(JSON.stringify({ ...counts,
        ...Object.fromEntries(Object.entries(payload).map(([name, data]) => [name + 'Sha256', digest(data)])),
        ...(traceMode ? payload : {}) }));
    } finally {
      session.destroy();
      Reflect.deleteProperty(perf, 'now');
    }
  }
}

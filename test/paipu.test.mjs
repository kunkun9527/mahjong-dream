// Game records (paipu): a finished match is stored with every tile face shown and served to the client's record list
// (20801), replay (20901) and favourites (20803/20805); records travel with exported saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaipuStore, normalizePaipuEntry } from '../mockjs/paipu.mjs';
import { createDefaultProfile } from '../mockjs/profile.mjs';
import { createProfileHost } from '../mockjs/profile_host.mjs';
import { loadPaipu, removePaipuEntry, savePaipuEntry } from '../local/profile.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

globalThis.__mj = {};
await import('../mock/proto.js');
await import('../mock/data.js');
await import('../mock/userdata.js');
await import('../mockjs/browser_entry.mjs');
await import('../mock/server.js');

const P = globalThis.__mj.proto;
const R = globalThis.__mj.riichi;
const mock = globalThis.__mj.server;
mock.quiet(true);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rpc(session, mid, seq, payload) {
  return mock.dispatch(session, P.W().v(2, mid).v(11, seq).s(3, payload).bytes()).map((bytes) => P.dict(bytes));
}

const users = [{ seat: 0, uid: 1, name: 'me', rank: 1, score: 30000 }];
const summary = (roomType = 7) => ({ gameType: 4001, subType: 1, roomType, users });
const entry = (id, extra = {}) => ({ id, paipuId: `p${id}`, summary: summary(), record: new Uint8Array([1, 2, 3]), ...extra });

test('store: newest first, pages by lastSummaryID, filters by tab and time', () => {
  const store = createPaipuStore();
  for (let i = 1; i <= 25; i++) {
    store.add({ now: i * 1000, record: new Uint8Array([i]), summary: summary(i % 2 ? 7 : 8) });
  }
  const first = store.list({});
  assert.equal(first.length, 20);
  assert.equal(first[0].id, 25_000);
  const next = store.list({ lastSummaryID: first.at(-1).id });
  assert.deepEqual(next.map((e) => e.id), [5000, 4000, 3000, 2000, 1000]);
  assert.equal(store.list({ lastSummaryID: 1000 }).length, 0);
  assert.ok(store.list({ condition: 8 }).every((e) => e.summary.roomType === 8));
  assert.deepEqual(store.list({ timeStart: 3, timeEnd: 4 }).map((e) => e.time), [4, 3]);
  // Two matches ending in the same millisecond still get distinct, increasing ids.
  const a = store.add({ now: 1, record: new Uint8Array([1]), summary: summary() });
  const b = store.add({ now: 1, record: new Uint8Array([1]), summary: summary() });
  assert.ok(b.id > a.id && a.id > 25_000);
});

test('store: keeps the newest uncollected records up to the limit; collected ones are never trimmed', () => {
  const saved = [];
  const removed = [];
  const store = createPaipuStore({ limit: 3, save: (e) => saved.push(e.id), remove: (id) => removed.push(id) });
  for (let i = 1; i <= 3; i++) store.add({ now: i, record: new Uint8Array([i]), summary: summary() });
  assert.equal(store.collect(1, true, 'best').collectName, 'best');
  for (let i = 4; i <= 6; i++) store.add({ now: i, record: new Uint8Array([i]), summary: summary() });
  assert.deepEqual(store.list({}).map((e) => e.id), [6, 5, 4, 1]);
  assert.deepEqual(removed, [2, 3]);
  assert.deepEqual(store.list({ condition: -2 }).map((e) => e.id), [1]);
  // Un-collecting puts it back under the limit, so the oldest uncollected one goes.
  store.collect(1, false);
  assert.deepEqual(store.list({}).map((e) => e.id), [6, 5, 4]);
  assert.deepEqual(removed, [2, 3, 1]);
  assert.equal(store.collect(99, true), null);
  assert.ok(saved.includes(6));
});

test('store: export/import round trip; invalid entries are dropped; persistence errors do not throw', () => {
  const logs = [];
  const store = createPaipuStore({ entries: [entry(2), entry(1, { collected: true })], save: () => { throw new Error('disk full'); }, log: (m) => logs.push(m) });
  const exported = JSON.parse(JSON.stringify(store.exportAll()));
  assert.equal(typeof exported[0].record, 'string');
  const removed = [];
  const other = createPaipuStore({ entries: [entry(3)], remove: (id) => removed.push(id) });
  other.replaceAll([...exported, { id: 'x' }, { ...entry(4), record: '' }, null]);
  assert.deepEqual(other.list({}).map((e) => [e.id, e.collected]), [[2, false], [1, true]]);
  assert.deepEqual([...other.get('p2').record], [1, 2, 3]);
  assert.deepEqual(removed, [3]);
  assert.equal(normalizePaipuEntry({ ...entry(5), summary: {} }), null);
  store.add({ now: 10, record: new Uint8Array([1]), summary: summary() });
  assert.match(logs.join('\n'), /disk full/);
});

test('local service: one file per record under userdata/paipu, read back into a store', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-paipu-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.deepEqual(await loadPaipu(directory), []);
  const store = createPaipuStore({ entries: [entry(1), entry(2, { collected: true, collectName: '役满' })] });
  for (const item of store.list({})) await savePaipuEntry(directory, item);
  await fs.writeFile(path.join(directory, 'paipu', '3.json'), '{broken');
  await removePaipuEntry(directory, 1);
  const back = createPaipuStore({ entries: await loadPaipu(directory) });
  assert.deepEqual(back.list({}).map((e) => [e.id, e.collectName, [...e.record]]), [[2, '役满', [1, 2, 3]]]);
});

test('profile host: export carries the records, import replaces them only when present, reset clears them', async () => {
  const paipu = createPaipuStore({ entries: [transferableEntry(1)] });
  const host = createProfileHost(mock, createDefaultProfile(), { persist: () => {}, paipu });
  host.load();
  const saved = await host.handle({ action: 'export' });
  assert.equal(saved.paipu.length, 1);
  paipu.replaceAll([entry(2)]);
  await host.handle({ action: 'import', profile: { ...saved, paipu: undefined } });
  assert.deepEqual(paipu.list({}).map((e) => e.id), [2]);
  await host.handle({ action: 'import', profile: saved });
  assert.deepEqual(paipu.list({}).map((e) => e.id), [1]);
  await host.handle({ action: 'reset' });
  assert.equal(paipu.size, 0);
});

test('the record shows every hand and draw while the live client only sees its own tiles', async (t) => {
  const live = [];
  const session = new R.RiichiSession({
    players: 4, speed: 0, seed: 3, startDealer: 1,
    onFrame: (ev, bytes) => live.push([ev, bytes]),
  });
  t.after(() => session.stop());
  session.ensureEngine();
  while (!live.some(([ev]) => ev === R.RiichiMsg.ENtfToPrepare)) await wait(5);
  session.handleClient(R.RiichiMsg.EReqPrepare, new Uint8Array());
  const robotDraw = ([ev, bytes]) => ev === R.RiichiMsg.ENtfSendCard && R.decodeMsg('NtfSendCard', bytes).seat !== 0;
  const end = Date.now() + 10_000;
  while (!session.paipuHands.flat().some(robotDraw)) {
    if (Date.now() > end) throw new Error('timed out waiting for a robot draw');
    await wait(10);
  }
  const decode = (frames, ev) => frames.filter((f) => f[0] === ev).map((f) => R.decodeMsg(R.MSG_NAME[ev], f[1]));
  const recorded = session.paipuHands.flat();
  const [start] = decode(recorded, R.RiichiMsg.ENtfGameStart);
  for (const u of start.userInfos) assert.ok(u.handCards.length >= 13, `seat ${u.seat} hand is recorded`);
  const [liveStart] = decode(live, R.RiichiMsg.ENtfGameStart);
  assert.ok(liveStart.userInfos.filter((u) => u.seat !== 0).every((u) => !u.handCards.length));
  const draw = (m) => m.userInfos.find((u) => u.seat === m.seat).card;
  const robotRecorded = decode(recorded, R.RiichiMsg.ENtfSendCard).filter((m) => m.seat !== 0);
  const robotLive = decode(live, R.RiichiMsg.ENtfSendCard).filter((m) => m.seat !== 0);
  assert.ok(robotRecorded.length && robotRecorded.every((m) => draw(m) > 0));
  assert.ok(robotLive.length && robotLive.every((m) => !draw(m)));
});

for (const [label, gameType] of [['4-player', 4001], ['3-player', 4002]]) {
  test(`a finished ${label} match shows up in the record list and replays with every hand visible`, async (t) => {
    const old = { ...mock.config };
    Object.assign(mock.config, { seed: 11, matchDelay: 0, engineStartDelay: 0, speed: 0, autoHuman: true });
    const session = mock.createSession();
    const store = createPaipuStore();
    session.paipu = store;
    const frames = [];
    session.resume({ readyState: 1, _deliver(bytes) { frames.push(P.dict(bytes)); } });
    t.after(() => {
      session.destroy();
      for (const key of ['seed', 'matchDelay', 'engineStartDelay', 'speed', 'autoHuman']) mock.config[key] = old[key];
    });

    rpc(session, 20403, 3, P.W().s(1, P.W().v(1, gameType).v(3, 7).v(4, 1).v(6, 1).bytes()).bytes());
    const end = Date.now() + 60_000;
    while (!store.size) {
      if (Date.now() > end) throw new Error('timed out waiting for the match to end');
      await wait(10);
    }
    const players = gameType === 4002 ? 3 : 4;
    assert.doesNotThrow(() => store.validateReplacement(store.exportAll()), 'actual generated records pass strict import');

    // 20801: one summary row with every player, ranks 1..n.
    const list = rpc(session, 20801, 4, P.W().v(5, -1).bytes());
    assert.equal(list[0][2], 20802);
    const summaries = P.parse(list[0][3]).filter(([f]) => f === 2).map(([, , b]) => b);
    assert.equal(summaries.length, 1);
    const rows = summaries.map((b) => P.dict(b));
    const userRows = P.parse(summaries[0]).filter(([f]) => f === 4).map(([, , kv]) => P.dict(P.dict(kv)[2]));
    assert.equal(userRows.length, players);
    assert.deepEqual(userRows.map((u) => u[3]).sort(), Array.from({ length: players }, (_, i) => i + 1));
    const paipuId = P.fromUtf8(rows[0][8]);
    assert.equal(paipuId, store.list({})[0].paipuId);

    // 20901: the record has one OneGameRecord per hand; every step's payload sits in field stepType - 1000.
    const reply = rpc(session, 20901, 5, P.W().s(1, paipuId).bytes());
    assert.equal(reply[0][2], 20902);
    const response = P.dict(reply[0][3]);
    assert.ok(!response[1], 'result is success');
    const hands = P.parse(response[3]).filter(([f]) => f === 7).map(([, , b]) => b);
    assert.ok(hands.length >= 1);
    let draws = 0;
    for (const hand of hands) {
      const steps = P.parse(hand).filter(([f]) => f === 1).map(([, , b]) => P.dict(b));
      assert.ok(steps.length > 0);
      let started = false;
      for (const step of steps) {
        const type = step[101];
        assert.ok(step[102] > 0, 'step time');
        const msg = R.decodeMsg(R.MSG_NAME[type], step[type - 1000] || new Uint8Array());
        if (type === R.RiichiMsg.ENtfGameStart) {
          started = true;
          assert.equal(msg.userInfos.length, players);
          for (const u of msg.userInfos) assert.ok(u.handCards.length >= 13, `seat ${u.seat} hand is recorded`);
        }
        if (type === R.RiichiMsg.ENtfSendCard) {
          draws += 1;
          assert.ok(msg.userInfos.find((u) => u.seat === msg.seat).card > 0, `seat ${msg.seat} draw is recorded`);
        }
      }
      assert.ok(started, 'each hand has its NtfGameStart');
    }
    assert.ok(draws > 0);

    // Favourites: 20803 / 20805 by summary id.
    const id = store.list({})[0].id;
    assert.equal(P.dict(rpc(session, 20803, 6, P.W().v(1, id).s(2, 'nice').bytes())[0][3])[1] || 0, 0);
    assert.deepEqual(store.list({ condition: -2 }).map((e) => e.collectName), ['nice']);
    assert.equal(P.dict(rpc(session, 20805, 7, P.W().v(1, id).bytes())[0][3])[1] || 0, 0);
    assert.equal(store.list({ condition: -2 }).length, 0);
    assert.equal(P.dict(rpc(session, 20901, 8, P.W().s(1, 'missing').bytes())[0][3])[1], 1);
    // A shared ID typed into the Other dialog carries the sharer's seat.
    const shared = P.dict(rpc(session, 20901, 9, P.W().s(1, `${paipuId}@2`).bytes())[0][3]);
    assert.ok(!shared[1] && shared[3] instanceof Uint8Array);
    assert.equal(shared[4], 2);
  });
}

for (const action of ['reset', 'import']) {
  test(`failed profile ${action} never deletes or overwrites existing game records`, async () => {
    let failSave = true;
    const jobs = [];
    const paipu = createPaipuStore({
      entries: [entry(1)],
      save: (row) => jobs.push(['save', row.id]),
      remove: (id) => jobs.push(['remove', id]),
    });
    const profile = createDefaultProfile();
    profile.nickname = 'Before replacement';
    const host = createProfileHost(mock, profile, {
      persist: async (urgent) => {
        if (urgent && failSave) throw new Error('fixture profile write denied');
      },
      paipu,
    });
    host.load();
    const request = { action, profile: { ...profile, nickname: 'After import', paipu: [transferableEntry(2)] } };
    await assert.rejects(host.handle(request), /profile write denied/);
    assert.deepEqual(jobs, [], 'do not launch destructive record persistence jobs');
    assert.deepEqual(paipu.list({}).map((row) => row.id), [1]);
    assert.equal(profile.nickname, 'Before replacement');

    failSave = false;
    await host.handle(request);
    assert.deepEqual(paipu.list({}).map((row) => row.id), action === 'import' ? [2] : []);
    assert.deepEqual(jobs, action === 'import' ? [['save', 2], ['remove', 1]] : [['remove', 1]]);
  });
}

test('a late failed reset does not roll back a later editor request or remove records', async () => {
  let rejectFirst;
  let writes = 0;
  const jobs = [];
  const paipu = createPaipuStore({ entries: [entry(1)], remove: (id) => jobs.push(id) });
  const profile = createDefaultProfile();
  const host = createProfileHost(mock, profile, {
    persist: () => ++writes === 1 ? new Promise((_resolve, reject) => { rejectFirst = reject; }) : undefined,
    paipu,
  });
  host.load();

  const reset = host.handle({ action: 'reset' });
  const failed = assert.rejects(reset, /late fixture failure/);
  await host.handle({ action: 'edit', changes: { nickname: 'Newer edit' } });
  rejectFirst(new Error('late fixture failure'));
  await failed;
  assert.equal(profile.nickname, 'Newer edit');
  assert.deepEqual(paipu.list({}).map((row) => row.id), [1]);
  assert.deepEqual(jobs, []);
});

test('a failed new record write does not delete the older durable record it would replace', async () => {
  const { promise, reject } = Promise.withResolvers();
  const removed = [];
  const store = createPaipuStore({
    limit: 1, entries: [entry(1)],
    save: (row) => row.id === 2 ? promise : undefined,
    remove: (id) => removed.push(id),
  });
  store.add({ now: 2, record: new Uint8Array([2]), summary: summary() });
  assert.deepEqual(removed, [], 'no durable deletion before the replacement save succeeds');
  reject(new Error('fixture disk full'));
  await new Promise(setImmediate);
  assert.deepEqual(removed, [], 'failed replacement must keep the older durable data');

  store.add({ now: 3, record: new Uint8Array([3]), summary: summary() });
  assert.deepEqual(removed, [2], 'a successful synchronous save still trims immediately');
});

test('a successful deferred replacement only deletes after its save, never deleting a reintroduced row', async () => {
  for (const reintroduced of [false, true]) {
    const { promise, resolve } = Promise.withResolvers();
    const removed = [];
    const store = createPaipuStore({
      limit: 1, entries: [entry(1)],
      save: () => promise,
      remove: (id) => removed.push(id),
    });
    store.add({ now: 2, record: new Uint8Array([2]), summary: summary() });
    assert.deepEqual(removed, []);
    if (reintroduced) store.replaceAll([entry(1)]);
    resolve();
    await new Promise(setImmediate);
    assert.ok(reintroduced ? !removed.includes(1) : removed.includes(1));
  }
});

const transferableEntry = (id, options = {}) => entry(id, {
  summary: summary(),
  record: P.W().s(7, P.W().s(1, P.W().s(1, new Uint8Array()).v(101, 1001).v(102, 1).bytes()).bytes()).bytes(),
  ...options,
});

test('explicit saved record lists are validated completely before replacing any profile or record', async () => {
  const previous = transferableEntry(1);
  const jobs = [];
  const paipu = createPaipuStore({
    entries: [previous],
    save: (row) => jobs.push(['save', row.id]),
    remove: (id) => jobs.push(['remove', id]),
  });
  const profile = createDefaultProfile();
  profile.nickname = 'Previous account';
  const host = createProfileHost(mock, profile, { persist: () => jobs.push(['profile']), paipu });
  host.load();
  const profileWith = (paipu) => ({ ...profile, nickname: 'Imported account', paipu });

  for (const malformed of [
    [transferableEntry(2), { ...transferableEntry(3), record: 'not base64!' }],
    [transferableEntry(2, { summary: { ...previous.summary, users: [null] } })],
    [transferableEntry(2, { record: 'AQID' })], // Base64 alone does not make this a replay record.
    [transferableEntry(2), transferableEntry(2, { paipuId: 'other' })],
    [transferableEntry(2), transferableEntry(3, { paipuId: 'p2' })],
    { damaged: true },
  ]) {
    await assert.rejects(host.handle({ action: 'import', profile: profileWith(malformed) }), /game record/i);
    assert.equal(profile.nickname, 'Previous account');
    assert.deepEqual(paipu.list({}).map((row) => row.id), [1]);
    assert.deepEqual(jobs, []);
  }
  await host.handle({ action: 'import', profile: profileWith([]) });
  assert.equal(profile.nickname, 'Imported account');
  assert.deepEqual(jobs, [['profile'], ['remove', 1]], 'an explicit valid empty list still clears the old records');
});

test('import keeps old durable rows until every replacement save succeeds, including shutdown cleanup', async () => {
  for (const success of [false, true]) {
    const pending = Promise.withResolvers();
    const removed = [];
    const store = createPaipuStore({
      entries: [entry(1)],
      save: row => row.id === 2 ? pending.promise : Promise.resolve(),
      remove: id => removed.push(id),
    });
    store.replaceAll([entry(2), entry(3)]);
    await new Promise(setImmediate);
    assert.deepEqual(removed, [], 'no deletion while any replacement is pending');
    if (success) pending.resolve();
    else pending.reject(new Error('fixture write failed'));
    await store.drainCleanup();
    assert.deepEqual(removed, success ? [1] : []);
  }
});

test('save editor waits for async record replacement and retirement before acknowledging import', async () => {
  const saveGate = Promise.withResolvers();
  const removeGate = Promise.withResolvers();
  const jobs = [];
  const store = createPaipuStore({
    entries: [transferableEntry(1)],
    save: (row) => { jobs.push(['save', row.id]); return saveGate.promise; },
    remove: (id) => { jobs.push(['remove', id]); return removeGate.promise; },
  });
  const host = createProfileHost(mock, createDefaultProfile(), { persist() {}, paipu: store });
  host.load();
  let acknowledged = false;
  const imported = await host.handle({ action: 'export' });
  imported.paipu = [{ ...imported.paipu[0], id: 2, paipuId: 'new' }];
  const result = host.handle({ action: 'import', profile: imported }).then(() => { acknowledged = true; });

  await new Promise(setImmediate);
  assert.deepEqual(jobs, [['save', 2]]);
  assert.equal(acknowledged, false);
  saveGate.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(jobs, [['save', 2], ['remove', 1]]);
  assert.equal(acknowledged, false);
  removeGate.resolve();
  await result;
  assert.equal(acknowledged, true);
});

test('an import with a committed profile but failed record write reports partial failure and keeps old durable records', async () => {
  for (const failure of ['rejected', 'unavailable']) {
    const jobs = [];
    const store = createPaipuStore({
      entries: [transferableEntry(1)],
      save: (row) => {
        jobs.push(['save', row.id]);
        if (failure === 'unavailable') return false;
        return Promise.reject(new Error('fixture record write denied'));
      },
      remove: (id) => jobs.push(['remove', id]),
    });
    const host = createProfileHost(mock, createDefaultProfile(), { persist: () => jobs.push(['profile']), paipu: store });
    host.load();
    const imported = await host.handle({ action: 'export' });
    imported.paipu = [{ ...imported.paipu[0], id: 2, paipuId: 'failed' }];
    await assert.rejects(host.handle({ action: 'import', profile: imported }), /profile.*saved.*game records/i);
    assert.deepEqual(jobs, [['profile'], ['save', 2]]);
    assert.deepEqual(store.exportAll().map((entry) => entry.id), [1]);
  }
});

test('old JSON exports still import with exact replay bytes and collection flags into Node storage', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-old-paipu-import-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const before = transferableEntry(1);
  await savePaipuEntry(directory, before);
  const paipu = createPaipuStore({
    entries: await loadPaipu(directory),
    save: (row) => savePaipuEntry(directory, row),
    remove: (id) => removePaipuEntry(directory, id),
  });
  const host = createProfileHost(mock, createDefaultProfile(), { persist() {}, paipu });
  host.load();
  const oldExport = await host.handle({ action: 'export' });
  const original = oldExport.paipu[0];
  const imported = { ...original, id: 2, paipuId: 'legacy', collected: true, collectName: '昔の対局' };
  await host.handle({ action: 'import', profile: JSON.parse(JSON.stringify({ ...oldExport, paipu: [imported] })) });
  assert.deepEqual(await loadPaipu(directory), [imported]);
});

test('a corrupt persisted row cannot poison the valid game-record list or its next export', async () => {
  const good = transferableEntry(1);
  const missingFields = { ...good.summary };
  delete missingFields.subType;
  const store = createPaipuStore({ entries: [
    transferableEntry(2, { summary: { ...good.summary, users: [null] } }),
    transferableEntry(3, { summary: missingFields }),
    good,
  ] });
  const session = mock.createSession();
  session.paipu = store;
  assert.deepEqual(store.list({}).map((row) => row.id), [1]);
  const [reply] = rpc(session, 20801, 1, P.W().v(5, -1).bytes());
  assert.equal(reply[2], 20802);
  assert.equal(P.parse(reply[3]).filter(([field, wire]) => field === 2 && wire === 2).length, 1);
  assert.doesNotThrow(() => store.validateReplacement(store.exportAll()));
  session.destroy();
});


test('ambiguous share IDs preserve both the newest link and each older record under a distinct link', () => {
  const older = transferableEntry(1, { paipuId: 'shared', collected: true, collectName: 'legacy' });
  const newer = transferableEntry(2, { paipuId: 'shared' });
  const independent = transferableEntry(3, { paipuId: 'mjrecovered1' });
  for (const values of [[older, newer, independent], [independent, newer, older]]) {
    const deleted = [];
    const store = createPaipuStore({ entries: values, remove: (id) => deleted.push(id) });
    assert.deepEqual(store.list({}).map((row) => row.id), [3, 2, 1]);
    assert.equal(store.get('shared').id, 2);
    assert.equal(store.get('mjrecovered1').id, 3);
    const archived = store.list({ condition: -2 })[0];
    assert.equal(store.get(archived.paipuId).collectName, 'legacy');
    assert.equal(store.get(archived.paipuId).id, 1);
    assert.equal(older.paipuId, 'shared');
    assert.deepEqual(createPaipuStore({ entries: store.exportAll() }).exportAll(), store.exportAll());
    assert.doesNotThrow(() => store.validateReplacement(store.exportAll()));
    assert.deepEqual(deleted, [], 'do not delete a historical duplicate from physical storage on read');
  }
});

test('newly finished matches cannot shadow a stored share ID or export unaddressable links', () => {
  const store = createPaipuStore({ entries: [transferableEntry(1, { paipuId: 'shared' })] });
  for (const bad of ['shared', 'bad@3', 'contains space']) {
    const added = store.add({ ...transferableEntry(2), now: 1, paipuId: bad });
    assert.doesNotMatch(added.paipuId, /[@\s]/);
    assert.notEqual(added.paipuId, bad);
    assert.equal(store.get(added.paipuId).id, added.id);
    assert.equal(store.get('shared').id, 1);
  }
  assert.doesNotThrow(() => store.validateReplacement(store.exportAll()));
});

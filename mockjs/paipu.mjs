// Finished-match game records (paipu) shared by both hosts. The store is synchronous and fully in memory so the
// message handlers in mock/server.js can answer at once; the host supplies persistence (IndexedDB or files).
//
// Entry: { id, paipuId, time, collected, collectName, summary, record }
//   id: summaryID (ms timestamp, unique, increasing); time: showTime in Unix seconds;
//   summary: { gameType, subType, roomType, roomId, gameId, users: [{ seat, uid, name, rank, score, isRobot, warrior, skin }] };
//   record: encoded game_logic.GameRecord bytes (Uint8Array).
// Up to `limit` uncollected records are kept (newest first); collected ones are never trimmed.

import { base64ToBytes, bytesToBase64 } from './storage-codec.mjs';

export const PAIPU_LIMIT = 100;
// Page size of 20801 (the client asks for the next page with lastSummaryID until it gets an empty list).
export const PAIPU_PAGE = 20;
// GetPaiPuSummaryListRequest.condition of the record tabs: all / collected; any other value is a roomType.
const CONDITION_ALL = -1;
const CONDITION_COLLECTED = -2;

// Legacy rows and newly imported rows must both be safe to encode as PaiPuSummaryData.
function validSummary(summary) {
  if (!summary || !Array.isArray(summary.users) || !summary.users.length || summary.users.length > 4
      || ![summary.gameType, summary.subType, summary.roomType].every(Number.isSafeInteger)
      || (summary.roomId != null && !Number.isSafeInteger(summary.roomId))
      || (summary.gameId != null && typeof summary.gameId !== 'string')) return false;
  const seats = new Set();
  for (const user of summary.users) {
    if (!user || ![user.seat, user.uid, user.rank, user.score].every(Number.isSafeInteger)
        || user.seat < 0 || user.seat > 3 || seats.has(user.seat)
        || (user.name != null && typeof user.name !== 'string')
        || (user.warrior != null && !Number.isSafeInteger(user.warrior))
        || (user.skin != null && !Number.isSafeInteger(user.skin))) return false;
    seats.add(user.seat);
  }
  return true;
}

/** Validate one entry from storage or an imported save; returns a clean copy or null. */
export function normalizePaipuEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const id = Number(value.id);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof value.paipuId !== 'string' || !value.paipuId) return null;
  const summary = value.summary;
  if (!validSummary(summary)) return null;
  let record = value.record;
  if (typeof record === 'string') {
    try { record = base64ToBytes(record); } catch { return null; }
  } else if (record instanceof ArrayBuffer) record = new Uint8Array(record);
  else if (ArrayBuffer.isView(record)) record = new Uint8Array(record.buffer, record.byteOffset, record.byteLength);
  if (!(record instanceof Uint8Array) || !record.length) return null;
  const time = Number(value.time);
  return {
    id,
    paipuId: value.paipuId,
    time: Number.isSafeInteger(time) && time > 0 ? time : Math.floor(id / 1000),
    collected: !!value.collected,
    collectName: typeof value.collectName === 'string' ? value.collectName : '',
    summary,
    record,
  };
}

/** Explicit imports are all-or-nothing; recovering an existing store may still skip damaged rows. */
function validateReplacement(values) {
  if (!Array.isArray(values)) throw new TypeError('Game records must be an array');
  const ids = new Set(), recordIds = new Set();
  const protocol = globalThis.__mj.proto;
  return values.map((value, index) => {
    const invalid = () => new TypeError(`Invalid game record at index ${index}`);
    const entry = normalizePaipuEntry(value);
    if (!entry || ids.has(entry.id) || recordIds.has(entry.paipuId)) throw invalid();
    // Confirm the actual replay envelope: at least one hand and protocol step, not just nonempty base64.
    try {
      const hands = protocol.parse(entry.record).filter(([field, wire]) => field === 7 && wire === 2);
      if (!hands.length) throw invalid();
      for (const [, , hand] of hands) {
        const steps = protocol.parse(hand).filter(([field, wire]) => field === 1 && wire === 2);
        if (!steps.length) throw invalid();
        for (const [, , step] of steps) {
          const fields = protocol.parse(step);
          const type = fields.find(([field, wire]) => field === 101 && wire === 0)?.[2];
          if (!Number.isSafeInteger(type) || type <= 1000
              || !fields.some(([field, wire]) => field === type - 1000 && wire === 2)) throw invalid();
        }
      }
    } catch { throw invalid(); }
    ids.add(entry.id);
    recordIds.add(entry.paipuId);
    return entry;
  });
}

/**
 * entries: stored entries (any order); save(entry) / remove(id): persistence callbacks, may be async (errors are logged).
 */
export function createPaipuStore({ entries = [], save = () => {}, remove = () => {}, limit = PAIPU_LIMIT, log = () => {} } = {}) {
  let list = [];
  let lastId = 0;
  let revision = 0;

  const persist = (task, what) => {
    const failed = (error) => {
      log(`[paipu] ${what} failed: ${error?.message || error}`);
      return false;
    };
    try {
      const result = task();
      return typeof result?.then === 'function' ? Promise.resolve(result).then((value) => value !== false, failed) : result !== false;
    } catch (error) {
      return failed(error);
    }
  };

  // Share strings are also user-entered as "id@seat". Preserve every valid
  // existing link, and make even an older colliding record independently
  // addressable without editing or deleting the source file during recovery.
  function recoverLink(entry, reserved) {
    const base = 'mjrecovered' + entry.id.toString(36);
    let candidate = base;
    for (let i = 1; reserved.has(candidate); i++) candidate = base + 'x' + i;
    entry.paipuId = candidate;
    reserved.add(candidate);
  }

  function setAll(next) {
    const byId = new Map();
    for (const value of next || []) {
      const entry = normalizePaipuEntry(value);
      if (entry) byId.set(entry.id, entry);
    }
    list = [...byId.values()].sort((a, b) => b.id - a.id);
    const reserved = new Set(list.map(entry => entry.paipuId));
    const seen = new Set();
    for (const entry of list) {
      if (seen.has(entry.paipuId) || /[@\s]/.test(entry.paipuId)) recoverLink(entry, reserved);
      seen.add(entry.paipuId);
    }
    lastId = list.reduce((max, entry) => Math.max(max, entry.id), lastId);
  }

  function allWrites(writes) {
    return writes.some((result) => typeof result?.then === 'function')
      ? Promise.all(writes).then((results) => results.every(Boolean))
      : writes.every(Boolean);
  }

  // Deletion may depend on several pending writes. Node drains these callbacks before
  // awaiting its final file queue; otherwise shutdown could miss the last removals.
  const cleanup = new Set();
  function trim(afterSave = true, dropped = []) {
    let kept = 0;
    list = list.filter((entry) => {
      if (entry.collected || ++kept <= limit) return true;
      dropped.push(entry.id);
      return false;
    });
    if (!dropped.length) return afterSave;
    const removeDropped = (saved) => {
      if (!saved) return false; // Keep older durable records if the replacement did not make it to storage.
      const writes = [];
      for (const id of dropped) {
        // An import can reintroduce an id while an asynchronous save was pending.
        if (!list.some((entry) => entry.id === id)) writes.push(persist(() => remove(id), `remove ${id}`));
      }
      return allWrites(writes);
    };
    const result = typeof afterSave?.then === 'function' ? afterSave.then(removeDropped) : removeDropped(afterSave);
    if (typeof result?.then === 'function') {
      cleanup.add(result);
      void result.then(() => cleanup.delete(result), () => cleanup.delete(result));
    }
    return result;
  }

  setAll(entries);

  return {
    /** Add a finished match; returns the stored entry. */
    add({ summary, record, paipuId, now = Date.now() }) {
      const id = Math.max(now, lastId + 1);
      lastId = id;
      const entry = normalizePaipuEntry({ id, paipuId: paipuId || `mj${id.toString(36)}`, time: Math.floor(id / 1000), summary, record });
      if (!entry) throw new TypeError('Invalid game record');
      if (/[@\s]/.test(entry.paipuId) || list.some(row => row.paipuId === entry.paipuId)) {
        recoverLink(entry, new Set(list.map(row => row.paipuId)));
      }
      revision++;
      list.unshift(entry);
      trim(persist(() => save(entry), `save ${id}`));
      return entry;
    },
    /** Newest first. condition -1 all / -2 collected / roomType; lastSummaryID pages; times are Unix seconds (0 = open). */
    list({ condition = CONDITION_ALL, lastSummaryID = 0, timeStart = 0, timeEnd = 0, page = PAIPU_PAGE } = {}) {
      return list.filter((entry) => {
        if (lastSummaryID > 0 && entry.id >= lastSummaryID) return false;
        if (timeStart > 0 && entry.time < timeStart) return false;
        if (timeEnd > 0 && entry.time > timeEnd) return false;
        if (condition === CONDITION_COLLECTED) return entry.collected;
        return condition === CONDITION_ALL || condition == null || entry.summary.roomType === condition;
      }).slice(0, page);
    },
    get(paipuId) {
      return list.find((entry) => entry.paipuId === paipuId) || null;
    },
    /** Mark a record as collected (or not); returns the entry, or null when it does not exist. */
    collect(id, collected, name = '') {
      const entry = list.find((item) => item.id === id);
      if (!entry) return null;
      revision++;
      entry.collected = !!collected;
      entry.collectName = collected ? String(name || '') : '';
      const saved = persist(() => save(entry), `save ${id}`);
      if (!collected) trim(saved);
      return entry;
    },
    get size() { return list.length; },
    /** Plain JSON for the save file: record bytes as base64, newest first. */
    exportAll() {
      return list.map((entry) => ({ ...entry, record: bytesToBase64(entry.record) }));
    },
    validateReplacement,
    drainCleanup() { return Promise.all(cleanup); },
    /** Replace every record (validated import, new account, and internal use); persistence is updated to match. */
    replaceAll(next) {
      const before = list;
      const replacing = ++revision;
      setAll(next);
      const keep = new Set(list.map((entry) => entry.id));
      const retired = before.filter(entry => !keep.has(entry.id)).map(entry => entry.id);
      const writes = list.map(entry => persist(() => save(entry), `save ${entry.id}`));
      const finish = (saved) => {
        // Keep the old rows available for export and retry; never overwrite intervening live edits.
        if (!saved && replacing === revision) list = before;
        return saved;
      };
      const result = trim(allWrites(writes), retired);
      return typeof result?.then === 'function' ? result.then(finish) : finish(result);
    },
  };
}

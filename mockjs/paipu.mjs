// Finished-match game records (paipu) shared by both hosts. The store is synchronous and fully in memory so the
// message handlers in mock/server.js can answer at once; the host supplies persistence (IndexedDB or files).
//
// Entry: { id, paipuId, time, collected, collectName, summary, record }
//   id: summaryID (ms timestamp, unique, increasing); time: showTime in Unix seconds;
//   summary: { gameType, subType, roomType, roomId, gameId, users: [{ seat, uid, name, rank, score, isRobot, warrior, skin }] };
//   record: encoded game_logic.GameRecord bytes (Uint8Array).
// Up to `limit` uncollected records are kept (newest first); collected ones are never trimmed.

import { base64ToBytes, bytesToBase64 } from './profile_host.mjs';

export const PAIPU_LIMIT = 100;
// Page size of 20801 (the client asks for the next page with lastSummaryID until it gets an empty list).
export const PAIPU_PAGE = 20;
// GetPaiPuSummaryListRequest.condition of the record tabs: all / collected; any other value is a roomType.
const CONDITION_ALL = -1;
const CONDITION_COLLECTED = -2;

/** Validate one entry from storage or an imported save; returns a clean copy or null. */
export function normalizePaipuEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const id = Number(value.id);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof value.paipuId !== 'string' || !value.paipuId) return null;
  const summary = value.summary;
  if (!summary || typeof summary !== 'object' || !Array.isArray(summary.users)) return null;
  let record = value.record;
  if (typeof record === 'string') {
    try { record = base64ToBytes(record); } catch { return null; }
  } else if (record instanceof ArrayBuffer) record = new Uint8Array(record);
  else if (ArrayBuffer.isView(record)) record = new Uint8Array(record.buffer, record.byteOffset, record.byteLength);
  if (!(record instanceof Uint8Array) || !record.length) return null;
  return {
    id,
    paipuId: value.paipuId,
    time: Number(value.time) || Math.floor(id / 1000),
    collected: !!value.collected,
    collectName: typeof value.collectName === 'string' ? value.collectName : '',
    summary,
    record,
  };
}

/**
 * entries: stored entries (any order); save(entry) / remove(id): persistence callbacks, may be async (errors are logged).
 */
export function createPaipuStore({ entries = [], save = () => {}, remove = () => {}, limit = PAIPU_LIMIT, log = () => {} } = {}) {
  let list = [];
  let lastId = 0;

  const persist = (task, what) => {
    const failed = (error) => {
      log(`[paipu] ${what} failed: ${error?.message || error}`);
      return false;
    };
    try {
      const result = task();
      return result && typeof result.then === 'function' ? Promise.resolve(result).then(() => true, failed) : true;
    } catch (error) {
      return failed(error);
    }
  };

  function setAll(next) {
    const byId = new Map();
    for (const value of next || []) {
      const entry = normalizePaipuEntry(value);
      if (entry) byId.set(entry.id, entry);
    }
    list = [...byId.values()].sort((a, b) => b.id - a.id);
    lastId = list.reduce((max, entry) => Math.max(max, entry.id), 0);
  }

  /** Drop the oldest uncollected records beyond the limit. */
  function trim(afterSave = true) {
    let kept = 0;
    const dropped = [];
    list = list.filter((entry) => {
      if (entry.collected || ++kept <= limit) return true;
      dropped.push(entry.id);
      return false;
    });
    if (!dropped.length) return;
    const removeDropped = (saved) => {
      if (!saved) return; // Keep older durable records if the replacement did not make it to storage.
      for (const id of dropped) {
        // An import can reintroduce an id while an asynchronous save was pending.
        if (!list.some((entry) => entry.id === id)) persist(() => remove(id), `remove ${id}`);
      }
    };
    if (typeof afterSave?.then === 'function') void afterSave.then(removeDropped);
    else removeDropped(afterSave);
  }

  setAll(entries);

  return {
    /** Add a finished match; returns the stored entry. */
    add({ summary, record, paipuId, now = Date.now() }) {
      const id = Math.max(now, lastId + 1);
      lastId = id;
      const entry = normalizePaipuEntry({ id, paipuId: paipuId || `mj${id.toString(36)}`, time: Math.floor(id / 1000), summary, record });
      if (!entry) throw new TypeError('Invalid game record');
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
    /** Replace every record (import, new account); persistence is updated to match. */
    replaceAll(next) {
      const before = list;
      setAll(next);
      const keep = new Set(list.map((entry) => entry.id));
      for (const entry of before) if (!keep.has(entry.id)) persist(() => remove(entry.id), `remove ${entry.id}`);
      for (const entry of list) persist(() => save(entry), `save ${entry.id}`);
      trim();
    },
  };
}
